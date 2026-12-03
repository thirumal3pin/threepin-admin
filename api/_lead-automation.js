// Lead automation — reads a lead, asks the AI where it stands, applies the policy, keeps a log.
//
//   runLeadAutomation   one lead, now (a queue drain, "Re-check", backfill)
//   queue / claim / finish  a per-lead debounce: a burst of chat messages is read once, after
//                           the burst, not once per message
//   drainQueue          reads whatever has gone quiet — run by every webhook, every CRM refresh
//                       and the nightly sync, so no single trigger has to wait around
//
// Requests are only made when they can change something: an unchanged lead (same evidence key
// as the last read), a closed lead nobody has written to, and anything while the model is rate
// limited are all skipped without calling the model.
//
// Every run is written to leads/{id}/aiRuns/{runId}: what it read (sizes), what it concluded,
// what it changed, what it cost. Like a workflow run history — nothing the AI does is silent.
// Takes `db` and the Claude client as arguments, so tests run on the in-memory Firestore.

import { buildCaseFile, classifyLead, evidenceKey, LEAD_AI_MODEL } from './_lead-ai.js';
import { decideLeadChanges } from './_lead-policy.js';
import { isBusinessLead } from '../crm-assets/leadAttention.js';
import { stageKindOf } from '../crm-assets/pipeline.js';
import { codesIn, linksToAdd } from '../crm-assets/propertyLinks.js';
import { defaultAgentsFor } from '../shared-assets/agent-access.js';
import { viewMeta, rowWrites, applyRowWrites, writeLead, withRowFallback } from './_lead-views.js';

// A chat is read once it has been quiet for QUIET_MS — WhatsApp comes in bursts, and one read after
// the burst sees everything — but never later than MAX_WAIT_MS after its first unread message, so a
// long, busy conversation is still read while it is going on.
export const QUIET_MS = 2 * 60000;
export const MAX_WAIT_MS = 10 * 60000;

// Read once a minute per server instance — it is asked on every webhook and every refresh, and
// changes about never (a switch in Settings takes up to a minute to reach every instance).
const settingsCache = new Map();   // tenantId → { at, value }
export async function automationSettings(db, tenantId) {
  const c = settingsCache.get(tenantId);
  if (c && Date.now() - c.at < 60000) return c.value;
  const snap = await db.collection('settings').doc(tenantId).get();
  const s = (snap.exists && snap.data().leadAutomation) || {};
  const value = { enabled: s.enabled === true, model: s.model || LEAD_AI_MODEL };
  settingsCache.set(tenantId, { at: Date.now(), value });
  return value;
}

let runSeq = 0;
function runId(now) { runSeq = (runSeq + 1) % 1e6; return `r${now}${runSeq.toString(36)}${Math.random().toString(36).slice(2, 6)}`; }
let histSeq = 0;
function historyId(now) { histSeq = (histSeq + 1) % 1e6; return `h${now}ai${histSeq.toString(36)}${Math.random().toString(36).slice(2, 6)}`; }

// While the model is rate limited, nobody asks it anything: aiState/{tenant}.blockedUntil is
// shared by every function instance, so a webhook burst does not turn into a burst of 429s.
const aiStateRef = (db, tenantId) => db.collection('aiState').doc(tenantId);
// Haiku reads allowed per day. Measured 2 Oct 2026: ~5,000 tokens in and ~180 out, about $0.006 a
// read, so 100 is at most ~$0.60 a day. LEAD_AI_CLAUDE_DAILY_CAP overrides.
export const CLAUDE_DAILY_CAP = Number(process.env.LEAD_AI_CLAUDE_DAILY_CAP) || 100;
const istDay = t => new Date(t + 5.5 * 3600000).toISOString().slice(0, 10);
// The Anthropic account's Haiku 4.x rate limits (console, 2 Oct 2026), and the owner's rule that
// lead automation may use at most HALF of each in any minute. Counted per clock minute in
// aiState, which every function instance shares; a read that would cross half waits a minute.
export const CLAUDE_LIMITS = { requests: 10000, inputTokens: 10000000, outputTokens: 2000000 };
export const CLAUDE_SHARE = 0.5;
const minuteOf = t => Math.floor(t / 60000);
// Before the call only the case file is known: the system prompt is ~3,500 tokens, the case file
// ~1 token per 3 characters, and the answer is capped at 1,024.
const estimateInput = caseFile => 3500 + Math.ceil(caseFile.length / 3);

/**
 * @param {object} db
 * @param {string} tenantId
 * @param {string} leadId
 * @param {object} o { client, model, now, apply = true, trigger, force = false }
 *   force — read even when nothing new has been said (a person pressed Re-check, or a preview)
 * @returns summary { leadId, ok, skipped?, error?, retry?, verdict?, moved?, suggested?, followUp?, usage? }
 */
export async function runLeadAutomation(db, tenantId, leadId, { client, model = LEAD_AI_MODEL, now = Date.now(), apply = true, trigger = 'manual', force = false, gemini } = {}) {
  const ref = db.collection('leads').doc(leadId);
  const [leadSnap, stateSnap, notesSnap, pipeSnap, aiStateSnap, settingsSnap] = await Promise.all([
    ref.get(),
    ref.collection('tailortalk').doc('state').get(),
    ref.collection('notes').get(),
    db.collection('pipelines').doc(tenantId).get(),
    aiStateRef(db, tenantId).get(),
    db.collection('settings').doc(tenantId).get()
  ]);
  if (!leadSnap.exists) return { leadId, ok: false, skipped: 'no such lead' };
  const lead = leadSnap.data();
  if (lead.tenantId !== tenantId) return { leadId, ok: false, skipped: 'other tenant' };
  if (isBusinessLead(lead)) return { leadId, ok: true, skipped: 'vendor or collaboration' };

  const state = stateSnap.exists ? stateSnap.data() : null;
  const notes = notesSnap.docs.map(d => d.data()).filter(n => n.by !== 'TailorTalk');
  const chatLen = state && Array.isArray(state.chat) ? state.chat.length : 0;
  if (!chatLen && !notes.length) return { leadId, ok: true, skipped: 'nothing to read' };
  const stages = pipeSnap.exists ? (pipeSnap.data().stages || []) : [];
  // Same default list _tailortalk-sync.js falls back to when a tenant has never customised it.
  const enquiryTypes = (settingsSnap.exists && Array.isArray(settingsSnap.data().enquiryTypes))
    ? settingsSnap.data().enquiryTypes : ['Property Enquiry', 'Seller Listing', 'General'];

  // ── Requests that would not change anything are not made ──
  const inputKey = evidenceKey({ lead, state, notes, model });
  const prev = lead.ai || {};
  if (!force && prev.inputKey === inputKey && !prev.error) return { leadId, ok: true, skipped: 'nothing new since the last read' };
  const current = stages.find(s => s.id === lead.stageId);
  if (!force && current && stageKindOf(current) !== 'open') {
    // Won, Lost or On hold: only the lead writing again can change that.
    const lastLeadWord = lead.tt ? (lead.tt.lastMessageAt || 0) : ((lead.lastNote && lead.lastNote.createdAt) || 0);
    if (lastLeadWord <= (lead.stageChangedAt || 0)) return { leadId, ok: true, skipped: 'closed or parked, and the lead has not written since' };
  }
  const blockedUntil = (aiStateSnap.exists && aiStateSnap.data().blockedUntil) || 0;
  if (blockedUntil > now) return { leadId, ok: false, error: 'rate limited', retry: true, retryAfterMs: blockedUntil - now };
  // Claude credit is scarce, so its reads are capped per day (IST). Over the cap the lead stays
  // queued and is read tomorrow, exactly as a rate limit would leave it. Gemini is not capped.
  const onClaude = !/^gemini-/.test(model);
  const day = istDay(now);
  const used = onClaude && aiStateSnap.exists && aiStateSnap.data().claudeDay === day ? (aiStateSnap.data().claudeReads || 0) : 0;
  if (onClaude && used >= CLAUDE_DAILY_CAP) return { leadId, ok: false, error: 'daily Claude cap reached', retry: true, retryAfterMs: 30 * 60000 };

  const caseFile = buildCaseFile({ lead, state, notes, stages, now });
  const st = aiStateSnap.exists ? aiStateSnap.data() : {};
  const minute = minuteOf(now);
  const inMinute = onClaude && st.claudeMin === minute ? (st.claudeMinUse || {}) : {};
  if (onClaude) {
    const half = k => CLAUDE_LIMITS[k] * CLAUDE_SHARE;
    if ((inMinute.requests || 0) + 1 > half('requests')
      || (inMinute.inputTokens || 0) + estimateInput(caseFile) > half('inputTokens')
      || (inMinute.outputTokens || 0) + 1024 > half('outputTokens')) {
      return { leadId, ok: false, error: 'over half the Claude rate limit this minute', retry: true, retryAfterMs: 60000 };
    }
  }
  let answer;
  try {
    answer = await classifyLead({ client, model, caseFile, now, gemini });
  } catch (e) {
    answer = { ok: false, error: String((e && e.message) || e).slice(0, 300), model };
  }

  if (onClaude && apply) {
    const u = answer.usage || {};
    const use = {
      requests: (inMinute.requests || 0) + 1,
      inputTokens: (inMinute.inputTokens || 0) + (u.input_tokens || estimateInput(caseFile)),
      outputTokens: (inMinute.outputTokens || 0) + (u.output_tokens || 0)
    };
    // The busiest minute seen, as a share of the full limit — what the monitoring reads.
    const share = Math.max(use.requests / CLAUDE_LIMITS.requests, use.inputTokens / CLAUDE_LIMITS.inputTokens, use.outputTokens / CLAUDE_LIMITS.outputTokens);
    const peak = st.claudePeak && st.claudePeak.share >= share ? st.claudePeak : { share, at: now, ...use };
    // Only a read Claude answered counts toward the day's cap (9 Nov 2026): an expired key had
    // filled it with refused calls. `claudeReads` replaces `claudeRuns`, which counted every try.
    await aiStateRef(db, tenantId).set({ claudeDay: day, claudeReads: used + (answer.usage ? 1 : 0), claudeMin: minute, claudeMinUse: use, claudePeak: peak }, { merge: true });
  }

  const rid = runId(now);
  const runRecord = {
    id: rid, at: now, trigger, model: answer.model || model,
    input: { chars: caseFile.length, messages: chatLen, notes: notes.length },
    usage: answer.usage ? { input: answer.usage.input_tokens || 0, output: answer.usage.output_tokens || 0, thinking: answer.usage.thinking_tokens || 0, cacheRead: answer.usage.cache_read_input_tokens || 0 } : null
  };

  // A rate limit is not the lead's failure: nothing is recorded on it, the caller re-queues it,
  // and every instance holds off until Google's wait is over.
  if (!answer.ok && answer.retryable) {
    const wait = Math.min(Math.max(answer.retryAfterMs || 60000, 15000), 30 * 60000);
    await aiStateRef(db, tenantId).set({ blockedUntil: now + wait, lastLimitAt: now, lastLimitError: answer.error }, { merge: true });
    return { leadId, ok: false, error: answer.error, retry: true, retryAfterMs: wait };
  }
  if (!answer.ok) {
    if (apply) {
      await writeLead(db, tenantId, ref, { 'ai.error': answer.error, 'ai.errorAt': now }, 'update');
      await ref.collection('aiRuns').doc(rid).set({ ...runRecord, ok: false, error: answer.error });
    }
    return { leadId, ok: false, error: answer.error, usage: runRecord.usage };
  }

  const verdict = answer.verdict;
  // Properties the lead is about, as far as the inventory knows them (crm-assets/propertyLinks.js).
  const candidates = codesIn(verdict.visit && verdict.visit.property, state && state.profile && state.profile.properties_discussed, lead.propertyInterest);
  const known = candidates.length ? await knownInventory(db, tenantId, candidates) : new Set();
  if (!apply) {
    const d = decideLeadChanges({ lead, verdict, stages, now, run: { model: runRecord.model, chatLen }, enquiryTypes });
    const { ai, ...fields } = d.patch;
    return { leadId, ok: true, preview: true, verdict, moved: d.moved, suggested: d.suggested, followUp: d.followUp, siteVisit: d.siteVisit, skipped: d.skipped, fields, links: linksToAdd(lead, candidates, known), history: d.history.map(h => h.text), usage: runRecord.usage };
  }

  // Decide again against the lead as it is at write time: a person may have moved it while the
  // AI was reading, and the policy must respect that choice.
  const views = await viewMeta(db, tenantId);   // fails closed: no lead written without its row
  const summary = await withRowFallback(useRows => db.runTransaction(async t => {
    const fresh = await t.get(ref);
    if (!fresh.exists) return { leadId, ok: false, skipped: 'deleted while reading' };
    const current = fresh.data();
    const d = decideLeadChanges({ lead: current, verdict, stages, now, run: { model: runRecord.model, chatLen }, enquiryTypes });
    const patch = { ...d.patch, ai: { ...d.patch.ai, error: null, errorAt: null, inputKey } };
    const links = linksToAdd(current, candidates, known);
    if (links.length) patch.propertyCodes = [...(current.propertyCodes || []), ...links];
    // Its first property decides whose lead it is (one more read, and only on that first link).
    if (links.length && !(current.propertyCodes || []).length) {
      const first = firstMentioned(links, state && state.chat);
      const propSnap = await t.get(db.collection('properties').doc(first));
      const agents = defaultAgentsFor(current, propSnap.exists ? propSnap.data() : null, now);
      if (agents) {
        Object.assign(patch, agents);
        const who = [agents.assignedAgent, agents.secondaryAgent].filter(Boolean).map(e => e.split('@')[0]).join(' + ');
        d.history.push({ type: 'agent', text: `Assigned to <b>${who.replace(/[<>&]/g, '')}</b> — the agents of <b>${first}</b>, the first property they asked about` });
      }
    }
    t.update(ref, patch);
    if (useRows) applyRowWrites(t, rowWrites(db, tenantId, views, leadId, patch, 'update'));
    d.history.forEach((h, i) => {
      const id = historyId(now + i);
      t.set(ref.collection('history').doc(id), { id, type: h.type, text: h.text, at: now + i, by: 'AI' });
    });
    // The requirement as the AI read it is history too: when it changes, the change is kept (the
    // lead's own fields are never touched) — leads/{id}/reqRevisions, beside the reviewed ones.
    const wasWant = (current.ai && current.ai.want) || null;
    if (JSON.stringify(wasWant) !== JSON.stringify(verdict.want || null) && (verdict.want || wasWant)) {
      t.set(ref.collection('reqRevisions').doc('ai_' + rid), { at: now, by: 'AI', src: 'ai-auto', model: runRecord.model, want: verdict.want || null, was: wasWant });
    }
    t.set(ref.collection('aiRuns').doc(rid), {
      ...runRecord, ok: true,
      verdict: { stage: verdict.stage, confidence: verdict.confidence, intent: verdict.intent, evidence: verdict.evidence, next: verdict.next, visit: verdict.visit, line: verdict.line, want: verdict.want || null },
      moved: d.moved, suggested: d.suggested, followUp: d.followUp, siteVisit: d.siteVisit, skipped: d.skipped
    });
    return { leadId, ok: true, verdict, moved: d.moved, suggested: d.suggested, followUp: d.followUp, siteVisit: d.siteVisit, skipped: d.skipped, links, usage: runRecord.usage };
  }), 'AI verdict for ' + leadId);
  return summary;
}

// Of the properties just linked, the one the chat named first (else the first linked).
export function firstMentioned(ids, chat) {
  for (const m of Array.isArray(chat) ? chat : []) {
    const hit = codesIn(m && typeof m.content === 'string' ? m.content : '').find(c => ids.includes(c));
    if (hit) return hit;
  }
  return ids[0];
}

// Which of these codes are this tenant's properties: one read per code the chat mentioned (one to
// three, usually) — not the whole inventory, which cost a read per property on every AI run
// (130+ a run, thousands a day on the free plan's 50K; 28 Oct 2026). A property's id is its code.
export async function knownInventory(db, tenantId, codes) {
  const snaps = await Promise.all([...new Set(codes)].slice(0, 10).map(c => db.collection('properties').doc(String(c)).get().catch(() => null)));
  return new Set(snaps.filter(s => s && s.exists && (s.data() || {}).tenantId === tenantId).map(s => s.id));
}

// Inventory document ids for a tenant, cached per function instance for 10 minutes (ids only).
// Kept for callers that need the whole list; the AI run uses knownInventory.
const INVENTORY_TTL_MS = 10 * 60000;
const inventoryCache = new WeakMap(); // db → Map(tenantId → { at, ids })
export async function inventoryIds(db, tenantId, now = Date.now()) {
  if (!inventoryCache.has(db)) inventoryCache.set(db, new Map());
  const perDb = inventoryCache.get(db);
  const hit = perDb.get(tenantId);
  if (hit && now - hit.at < INVENTORY_TTL_MS) return hit.ids;
  const q = db.collection('properties').where('tenantId', '==', tenantId);
  const snap = await (typeof q.select === 'function' ? q.select() : q).get();
  const ids = new Set(snap.docs.map(d => d.id));
  perDb.set(tenantId, { at: now, ids });
  return ids;
}

// ── Debounce queue: aiQueue/{leadId} = { tenantId, dueAt, claimedDueAt } ───

export async function queueLeadAutomation(db, tenantId, leadId, { now = Date.now(), quietMs = QUIET_MS, maxWaitMs = MAX_WAIT_MS } = {}) {
  const ref = db.collection('aiQueue').doc(leadId);
  return db.runTransaction(async t => {
    const snap = await t.get(ref);
    const q = snap.exists ? snap.data() : null;
    // A run already under way covers everything before it; the wait restarts from this message.
    const waitingSince = q && q.firstQueuedAt && q.claimedDueAt !== q.dueAt ? q.firstQueuedAt : now;
    const dueAt = Math.max(now, Math.min(now + quietMs, waitingSince + maxWaitMs));
    t.set(ref, { tenantId, leadId, dueAt, firstQueuedAt: waitingSince, claimedDueAt: null }, { merge: true });
    return dueAt;
  });
}

// Claims the run if the lead has been quiet until its due time and nobody else took it.
export async function claimQueued(db, leadId, now = Date.now()) {
  const ref = db.collection('aiQueue').doc(leadId);
  return db.runTransaction(async t => {
    const snap = await t.get(ref);
    if (!snap.exists) return null;
    const q = snap.data();
    if (q.dueAt > now || q.claimedDueAt === q.dueAt) return null;
    t.set(ref, { claimedDueAt: q.dueAt }, { merge: true });
    return q.dueAt;
  });
}

// Clears the queue entry unless a newer message re-queued the lead while it was being read.
// With retryAt (the AI was rate limited) the entry stays, due again at that time.
export async function finishQueued(db, leadId, claimedDueAt, { retryAt = null } = {}) {
  const ref = db.collection('aiQueue').doc(leadId);
  await db.runTransaction(async t => {
    const snap = await t.get(ref);
    if (!snap.exists || snap.data().dueAt !== claimedDueAt) return;
    if (retryAt) t.set(ref, { dueAt: retryAt, claimedDueAt: null, retries: (snap.data().retries || 0) + 1 }, { merge: true });
    else t.delete(ref);
  });
}

export const retryAtFor = (result, now = Date.now()) =>
  result && result.retry ? now + Math.min(Math.max(result.retryAfterMs || 0, 2 * 60000), 30 * 60000) : null;

// Runs whatever is due, oldest first, within a time budget. Leftovers stay queued.
export async function drainQueue(db, tenantId, { client, model, now = Date.now(), budgetMs = 40000, maxRuns = Infinity, trigger = 'queue', gemini } = {}) {
  const started = Date.now();
  const [snap, aiState] = await Promise.all([
    db.collection('aiQueue').where('tenantId', '==', tenantId).get(),
    aiStateRef(db, tenantId).get()
  ]);
  const due = snap.docs.map(d => d.data()).filter(q => q.dueAt <= now && q.claimedDueAt !== q.dueAt).sort((a, b) => a.dueAt - b.dueAt);
  const blockedUntil = (aiState.exists && aiState.data().blockedUntil) || 0;
  if (blockedUntil > now) return { due: due.length, ran: 0, results: [], rateLimited: true };
  const results = [];
  for (const q of due) {
    if (Date.now() - started > budgetMs || results.length >= maxRuns) break;
    const claimed = await claimQueued(db, q.leadId, Math.max(now, Date.now()));
    if (!claimed) continue;
    let r;
    try {
      r = await runLeadAutomation(db, tenantId, q.leadId, { client, model, trigger, gemini });
    } catch (e) {
      r = { leadId: q.leadId, ok: false, error: String((e && e.message) || e).slice(0, 200) };
    } finally {
      await finishQueued(db, q.leadId, claimed, { retryAt: retryAtFor(r) });
    }
    results.push(r);
    if (r.retry) break; // the model is rate limited — the rest stay queued for the next drain
  }
  return { due: due.length, ran: results.length, results, rateLimited: results.some(r => r.retry) };
}
