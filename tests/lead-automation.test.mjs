// ═══════ LEAD AUTOMATION — pipeline, attention, AI verdict, policy, runs ═══════
//
// The human rules under test: move forward only on evidence, never declare Won, respect a
// person's choice until the lead says something new, never repeat what a person undid, turn the
// team's due step into a follow-up, and surface everything that needs a person.
//
//   node tests/lead-automation.test.mjs

import {
  planPipelineMigration, stageKeyOf, stageKindOf, hasKeyedPipeline, stageForKey, STAGE_DEFS,
  reachedUpdate, furthestStep, stageAge, visitOf, LADDER
} from '../crm-assets/pipeline.js';
import { computeDashboardMetrics } from '../crm-assets/dashboardMetrics.js';
import { codesIn, linksToAdd } from '../crm-assets/propertyLinks.js';
import { teamKey, handleOf, displayName, mentionedEmails, openMentionFor, openMentionsFor } from '../crm-assets/mentions.js';
import { computeAttention, needsAction, teamOwes } from '../crm-assets/leadAttention.js';
import { buildCaseFile, normaliseVerdict, classifyLead, LEAD_AI_SCHEMA } from '../api/_lead-ai.js';
import { decideLeadChanges, withinWorkingHours } from '../api/_lead-policy.js';
import { defaultAgentsFor, PROPERTY_AGENTS_FROM } from '../shared-assets/agent-access.js';
import { firstMentioned, runLeadAutomation, queueLeadAutomation, claimQueued, finishQueued, drainQueue, CLAUDE_DAILY_CAP, CLAUDE_LIMITS } from '../api/_lead-automation.js';
import { createFakeDb } from './_fake-firestore.mjs';

let passed = 0, failed = 0;
function check(label, condition, detail) {
  if (condition) { passed++; return true; }
  failed++;
  console.log(`  FAIL  ${label}${detail !== undefined ? ' — ' + detail : ''}`);
  return false;
}
const eq = (label, actual, expected) => check(label, JSON.stringify(actual) === JSON.stringify(expected), `got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
const section = name => console.log(`\n── ${name}`);

const HOUR = 3600000, DAY = 24 * HOUR;
const NOW = Date.parse('2026-09-14T07:00:00Z'); // 12:30 PM IST, Monday
const T = 't_3pinrealty';

// The live pipeline as it was before the rework.
const LEGACY = [
  { id: 'new', name: 'New', color: '#1D4ED8' },
  { id: 'contacted', name: 'Contacted', color: '#B45309' },
  { id: 'site_visit', name: 'Site Visit', color: '#6D28D9' },
  { id: 'stage_1785076967037rpfq', name: 'Site Visit Done', color: '#6D28D9' },
  { id: 'negotiation', name: 'in Negotiation', color: '#B45309' },
  { id: 'closed_won', name: 'Closed', color: '#15803D' },
  { id: 'closed_lost', name: 'Not interested ', color: '#B91C1C' },
  { id: 'stage_1784965862574gi7k', name: 'Spam', color: '#DB2777' },
  { id: 'stage_17850144150550e6w', name: 'General', color: '#1D4ED8' },
  { id: 'stage_17850176740280xc3', name: 'Missed Calls', color: '#B45309' }
];

console.log('3 PIN Realty — lead automation');

// ───────────────────────────────────────────────────────────────────────────
section('Pipeline: migrating the live 10 columns');
const legacyLeads = [
  { id: 'a', stageId: 'contacted', detailsSent: true },
  { id: 'b', stageId: 'contacted', lastNote: { text: 'Coming for Site visit tomorrow. Timings yet to confirm.' } },
  { id: 'c', stageId: 'contacted', lastNote: { text: 'Tried calling her, Switched off' } },
  { id: 'd', stageId: 'site_visit', lastNote: { text: 'Visited the site wants to get feed back' } },
  { id: 'e', stageId: 'site_visit', lastNote: { text: 'Wants to view Kilpauk Orchids by 4pm on Sunday' } },
  { id: 'f', stageId: 'stage_1784965862574gi7k' },
  { id: 'g', stageId: 'stage_17850144150550e6w' },
  { id: 'h', stageId: 'stage_17850176740280xc3' },
  { id: 'i', stageId: 'closed_lost' },
  { id: 'j', stageId: 'closed_won' },
  { id: 'k', stageId: 'new' },
  { id: 'l', stageId: 'contacted', lastNote: { text: 'Location sent. Need to call her' } },
  { id: 'm', stageId: 'gone_stage' }
];
const plan = planPipelineMigration(LEGACY, legacyLeads);
eq('Eight columns in the reworked board', plan.stages.map(s => s.name), STAGE_DEFS.map(d => d.name));
check('Every stage carries its key and kind', plan.stages.every(s => s.key && s.kind));
check('Stage ids that already meant something are kept', ['new', 'site_visit', 'stage_1785076967037rpfq', 'negotiation', 'closed_won', 'closed_lost'].every(id => plan.stages.some(s => s.id === id)));
eq('Missing columns get new ids', [stageForKey(plan.stages, 'options').id, stageForKey(plan.stages, 'on_hold').id], ['options_shared', 'on_hold']);
eq('Non-stage columns are removed', plan.removed.map(r => r.name), ['Contacted', 'Spam', 'General', 'Missed Calls']);
check('The migrated pipeline is fully keyed', hasKeyedPipeline(plan.stages));
const moveOf = id => plan.moves.find(m => m.id === id);
eq('Contacted + details sent → Options shared', moveOf('a').toKey, 'options');
eq('Contacted + "site visit tomorrow" → Site visit pending', moveOf('b').toKey, 'visit_pending');
eq('Contacted + no evidence → New enquiry', moveOf('c').toKey, 'new');
eq('Site Visit + "Visited the site" → Site visit done', moveOf('d').toKey, 'visit_done');
check('Site Visit with a future visit stays (no move)', !moveOf('e'));
eq('Spam → Lost with reason spam', [moveOf('f').toKey, moveOf('f').lostReason], ['lost', 'spam']);
eq('General → New enquiry', moveOf('g').toKey, 'new');
eq('Missed Calls → New enquiry', moveOf('h').toKey, 'new');
eq('Not interested keeps its column and gains a reason', [moveOf('i').toStageId, moveOf('i').lostReason], ['closed_lost', 'not_interested']);
check('Won and New leads are not touched', !moveOf('j') && !moveOf('k'));
eq('Contacted + "Location sent" → Options shared', moveOf('l').toKey, 'options');
eq('A lead in a column that no longer exists → New enquiry', moveOf('m').toKey, 'new');
check('Every move says why', plan.moves.filter(m => m.fromStageId !== m.toStageId).every(m => m.reason));
const again = planPipelineMigration(plan.stages, legacyLeads.map(l => { const m = moveOf(l.id); return m ? { ...l, stageId: m.toStageId, lostReason: m.lostReason } : l; }));
eq('Migrating twice changes nothing', again.moves.length, 0);
eq('Legacy names resolve to keys', [stageKeyOf({ name: 'Closed' }), stageKeyOf({ name: 'Site Visit' }), stageKeyOf({ name: 'in Negotiation' }), stageKeyOf({ name: 'Custom' })], ['won', 'visit_pending', 'negotiation', null]);
eq('Spam reads as a lost kind even unkeyed', stageKindOf({ name: 'Spam' }), 'lost');
const STAGES = plan.stages;
const sid = key => stageForKey(STAGES, key).id;

section('Milestone dates, days in a column, the funnel');
{
  eq('Entering a milestone for the first time records it', reachedUpdate({ reached: { new: 1 } }, 'options', 5), { 'reached.options': 5 });
  eq('…but never overwrites the first date', reachedUpdate({ reached: { options: 2 } }, 'options', 5), null);
  eq('On hold and Lost are not milestones', [reachedUpdate({}, 'on_hold', 5), reachedUpdate({}, 'lost', 5)], [null, null]);
  eq('The furthest step counts a lead that later went Lost', furthestStep({ stageId: sid('lost'), reached: { new: 1, visit_done: 3 } }, STAGES), LADDER.indexOf('visit_done'));
  eq('…and a lead from before milestone dates by its column', furthestStep({ stageId: sid('negotiation') }, STAGES), LADDER.indexOf('negotiation'));
  const age = stageAge({ stageId: sid('options'), stageChangedAt: NOW - 8.5 * DAY }, STAGES, NOW);
  eq('Days in the column, against its target', [age.days, age.target, age.over, age.farOver], [8, 7, true, false]);
  eq('Closed columns have no target', stageAge({ stageId: sid('won'), stageChangedAt: NOW - 40 * DAY }, STAGES, NOW).target, null);

  const funnelLeads = [
    { id: 'f1', stageId: sid('new'), createdAt: NOW - 10 * DAY, reached: { new: NOW - 10 * DAY } },
    { id: 'f2', stageId: sid('options'), createdAt: NOW - 10 * DAY, reached: { new: NOW - 10 * DAY, options: NOW - 9 * DAY } },
    { id: 'f3', stageId: sid('lost'), lostReason: 'not_interested', createdAt: NOW - 10 * DAY, reached: { new: NOW - 10 * DAY, options: NOW - 8 * DAY, visit_pending: NOW - 6 * DAY } },
    { id: 'f4', stageId: sid('won'), createdAt: NOW - 30 * DAY, reached: { new: NOW - 30 * DAY, negotiation: NOW - 10 * DAY, won: NOW - 2 * DAY } },
    { id: 'f5', stageId: sid('lost'), lostReason: 'spam', createdAt: NOW - DAY },
    { id: 'f6', stageId: sid('visit_done'), enquiryType: 'Vendor / Collaboration', createdAt: NOW - DAY }
  ];
  const j = computeDashboardMetrics(funnelLeads, STAGES, NOW).journey;
  // Indexed by key, not by position: adding a rung to the ladder must not
  // silently re-point these assertions at the wrong column, as it just did.
  const at = key => j.find(s => s.key === key);
  eq('Funnel counts every milestone a sales lead ever reached (spam and vendors out)',
    [at('new').count, at('options').count, at('visit_pending').count, at('won').count], [4, 3, 2, 1]);
  eq('…labelled by the tenant\'s column names', j.map(s => s.label),
    ['Enquiries', 'Options sent', 'Send more details', 'Visit planned', 'Visited', 'Negotiating', 'Won']);
  eq('…with the typical days from enquiry', [at('options').medianDays, at('won').medianDays], [2, 28]);
  eq('A lead past Send more details counts towards it', at('send_details').count, 2);
}

// ───────────────────────────────────────────────────────────────────────────
section('AI verdict validation');
const good = {
  intent: 'buy', stage: 'visit_pending', confidence: 'high', evidence: '13 Sep: "Can we see TNAG0001 on Saturday?"',
  next_owner: 'team', next_action: 'Call to confirm Saturday visit to TNAG0001', next_kind: 'confirm_visit', next_due: '2026-09-14T17:00:00+05:30',
  visit_status: 'requested', visit_at: '2026-09-19T11:00:00+05:30', visit_property: 'TNAG0001',
  hold_reason: null, hold_until: null, lost_reason: null, urgency: 'high', status_line: 'Wants to see TNAG0001 Sat; confirm time'
};
const v = normaliseVerdict(good, NOW);
eq('Stage and confidence read', [v.stage, v.confidence], ['visit_pending', 'high']);
eq('Due time parsed from IST', v.next.dueAt, Date.parse('2026-09-14T17:00:00+05:30'));
eq('Visit time parsed', v.visit.at, Date.parse('2026-09-19T11:00:00+05:30'));
check('An unknown stage is rejected', normaliseVerdict({ ...good, stage: 'contacted' }, NOW) === null);
eq('A date years away is dropped', normaliseVerdict({ ...good, next_due: '2031-01-01T10:00:00+05:30' }, NOW).next.dueAt, null);
eq('No action means no owner', normaliseVerdict({ ...good, next_action: '' }, NOW).next.owner, 'none');
eq('A hold reason only survives on hold', normaliseVerdict({ ...good, hold_reason: 'postponed' }, NOW).holdReason, null);
eq('A visit asked for lifts Options to Visit planned', normaliseVerdict({ ...good, stage: 'options', visit_status: 'requested' }, NOW).stage, 'visit_pending');
eq('A visit done lifts Visit planned to Visited', normaliseVerdict({ ...good, stage: 'visit_pending', visit_status: 'done' }, NOW).stage, 'visit_done');
eq('A later milestone is not pulled back by the visit', normaliseVerdict({ ...good, stage: 'negotiation', visit_status: 'requested' }, NOW).stage, 'negotiation');
eq('Visit planned always has a visit status', normaliseVerdict({ ...good, visit_status: 'none', visit_at: null }, NOW).visit.status, 'requested');
{
  const fb = normaliseVerdict({ ...good, stage: 'visit_done', visit_status: 'done', next_owner: 'none', next_action: null, next_kind: 'none', next_due: null }, NOW).next;
  eq('After a visit with nothing pending, the team calls for feedback', [fb.owner, fb.kind, fb.action], ['team', 'collect_feedback', 'Call for feedback on the visit to TNAG0001']);
}
check('Schema lists every stage key', JSON.stringify(LEAD_AI_SCHEMA.properties.stage.enum) === JSON.stringify(STAGE_DEFS.map(d => d.key)));
check('Schema is strict', LEAD_AI_SCHEMA.additionalProperties === false && LEAD_AI_SCHEMA.required.length === Object.keys(LEAD_AI_SCHEMA.properties).length);

const caseLead = { name: 'Rajesh Kumar', stageId: 'new', channel: 'whatsapp', enquiryType: 'Property Enquiry', propertyInterest: 'T Nagar', budget: '3 Cr', tt: { status: 'hot', integration: 'whatsapp' } };
const caseState = {
  profile: { stage_and_next_action: 'Actively looking. Next action: team to confirm visit.', activity_so_far: 'Brochure sent for TNAG0001.' },
  chat: [
    { role: 'user', content: 'Hi, is TNAG0001 available?', at: NOW - 2 * DAY },
    { role: 'assistant', content: 'Yes! Sharing the brochure.', at: NOW - 2 * DAY + 60000 },
    { role: 'user', content: 'Can we see it on Saturday?', at: NOW - DAY },
    { role: 'assistant', content: '<No response from agent>', at: NOW - DAY + 60000, meta: { type: 'no_response' } }
  ]
};
const cf = buildCaseFile({ lead: caseLead, state: caseState, notes: [{ text: 'Called, busy. Try evening.', createdAt: NOW - 3 * HOUR, by: 'agent.a@example.com' }], stages: STAGES, now: NOW });
check('Case file states the time in IST', /Now: .*IST/.test(cf));
check('Case file names the CRM stage', /CRM stage now: New/.test(cf));
check('Case file includes team notes with author', /\[.*agent\.a\] Called, busy\. Try evening\./.test(cf));
check('Case file includes TailorTalk\'s own stage text', /Stage and next action \(TailorTalk's own AI\): Actively looking/.test(cf));
check('Case file marks a message the AI left for the team', /\(AI did not reply — left for the team\)/.test(cf));
check('Case file speaks the lead by first name', /Lead \(Rajesh\): Can we see it on Saturday\?/.test(cf));

// A fake Claude client that records the request.
function fakeClient(answer, { failBeta = false, stop = 'end_turn' } = {}) {
  const calls = [];
  const respond = params => {
    calls.push(params);
    return { model: params.model, stop_reason: stop, usage: { input_tokens: 1800, output_tokens: 240 }, content: [{ type: 'text', text: typeof answer === 'string' ? answer : JSON.stringify(answer) }] };
  };
  return {
    calls,
    beta: { messages: { create: async p => { if (failBeta) { const e = new Error('fallbacks not allowed'); e.status = 400; throw e; } return respond(p); } } },
    messages: { create: async p => respond(p) }
  };
}

{
  const c = fakeClient(good);
  const r = await classifyLead({ client: c, model: 'claude-opus-5', caseFile: cf, now: NOW });
  check('Classification succeeds', r.ok, JSON.stringify(r));
  const p = c.calls[0];
  // The owner's rule: on Claude, lead automation runs on Haiku and nothing else.
  eq('Any Claude model in settings is read as Haiku 4.5', p.model, 'claude-haiku-4-5');
  eq('...with a strict JSON schema and a capped answer', [p.output_config.format.type, p.max_tokens], ['json_schema', 1024]);
  eq('No key for lead automation is reported clearly, not sent with another key', (await classifyLead({ client: null, model: 'claude-haiku-4-5', caseFile: cf, now: NOW })).error, 'LEAD_AI_ANTHROPIC_API_KEY is not set');
  {
    const sent = [];
    const fakeFetch = async (url, init) => {
      sent.push({ url, init: { ...init, body: JSON.parse(init.body) } });
      return { ok: true, status: 200, json: async () => ({ modelVersion: 'gemini-3.5-flash-lite', usageMetadata: { promptTokenCount: 1381, candidatesTokenCount: 250 }, candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(good) }] } }] }) };
    };
    const g = await classifyLead({ model: 'gemini-3.5-flash-lite', caseFile: cf, now: NOW, gemini: { apiKey: 'test-key', fetchImpl: fakeFetch } });
    check('Gemini classification succeeds', g.ok && g.verdict.stage === 'visit_pending', JSON.stringify(g));
    check('Gemini gets the key in a header, never the URL', sent[0].init.headers['x-goog-api-key'] === 'test-key' && !/test-key/.test(sent[0].url));
    {
      const gc = sent[0].init.body.generationConfig;
      check('Gemini 3.5: no deprecated sampling settings', !('temperature' in gc) && !('topP' in gc) && !('topK' in gc), JSON.stringify(gc));
      eq('Gemini 3.5: minimal thinking, a capped answer', [gc.thinkingConfig, gc.maxOutputTokens], [{ thinkingLevel: 'minimal' }, 2048]);
      const jitter = [];
      await classifyLead({ model: 'gemini-3.5-flash-lite', caseFile: cf, now: NOW, gemini: { apiKey: 'k', random: () => 0.5, fetchImpl: (() => { let i = 0; return async () => (i++ < 2 ? { ok: false, status: 503, json: async () => ({}) } : fakeFetch()); })(), sleepImpl: async ms => { jitter.push(ms); } } }).catch(() => null);
      eq('Without a hint, retries back off exponentially (1 s, 2 s, with jitter)', jitter, [1000, 2000]);
    }
    check('Gemini is asked for JSON in our schema with the same instructions',sent[0].init.body.generationConfig.responseMimeType === 'application/json' && JSON.stringify(sent[0].init.body.generationConfig.responseJsonSchema) === JSON.stringify(LEAD_AI_SCHEMA) && /sales coordinator at 3 PIN Realty/.test(sent[0].init.body.systemInstruction.parts[0].text));
    eq('Gemini usage is recorded', g.usage.input_tokens, 1381);
    const blocked = await classifyLead({ model: 'gemini-3.5-flash-lite', caseFile: cf, now: NOW, gemini: { apiKey: 'k', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ candidates: [{ finishReason: 'SAFETY' }] }) }) } });
    eq('A Gemini safety block is reported, not applied', blocked.error, 'refused');
    eq('No Gemini key is reported clearly', (await classifyLead({ model: 'gemini-3.5-flash-lite', caseFile: cf, now: NOW, gemini: { apiKey: '' } })).error, 'GEMINI_API_KEY is not set');
    // Rate limits: wait what Google asks (when short) and try again; otherwise hand the lead back.
    const limited = (retryDelay) => ({ ok: false, status: 429, json: async () => ({ error: { code: 429, message: 'You exceeded your current quota', details: retryDelay ? [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay }] : [] } }) });
    const answered = { ok: true, status: 200, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(good) }] } }] }) };
    const seq = list => { let i = 0; return async () => list[Math.min(i++, list.length - 1)]; };
    const waits = [];
    const recovered = await classifyLead({ model: 'gemini-3.5-flash-lite', caseFile: cf, now: NOW, gemini: { apiKey: 'k', fetchImpl: seq([limited('3s'), answered]), sleepImpl: async ms => { waits.push(ms); } } });
    check('A short rate limit is waited out and retried', recovered.ok && JSON.stringify(waits) === '[3000]', JSON.stringify({ recovered, waits }));
    const longWait = await classifyLead({ model: 'gemini-3.5-flash-lite', caseFile: cf, now: NOW, gemini: { apiKey: 'k', fetchImpl: seq([limited('37s')]), sleepImpl: async () => { throw new Error('must not wait'); } } });
    eq('A long rate limit is handed back with Google\'s delay', [longWait.ok, longWait.retryable, longWait.retryAfterMs, longWait.error], [false, true, 37000, 'rate limited']);
    const stuck = await classifyLead({ model: 'gemini-3.5-flash-lite', caseFile: cf, now: NOW, gemini: { apiKey: 'k', fetchImpl: seq([limited(null)]), sleepImpl: async () => {} } });
    check('Still limited after the retries → handed back, not failed', !stuck.ok && stuck.retryable === true);
    const denied = await classifyLead({ model: 'gemini-3.5-flash-lite', caseFile: cf, now: NOW, gemini: { apiKey: 'k', fetchImpl: async () => ({ ok: false, status: 403, json: async () => ({ error: { message: 'API key not valid' } }) }) } }).catch(e => ({ thrown: e.message }));
    check('A bad key is a real error, not retried', /403/.test(denied.thrown || ''), JSON.stringify(denied));
  }
  const h = fakeClient(good);
  await classifyLead({ client: h, model: 'claude-haiku-4-5', caseFile: cf, now: NOW });
  check('Haiku is asked without effort or fallbacks (it rejects them)', !('effort' in h.calls[0].output_config) && !('fallbacks' in h.calls[0]) && h.calls[0].output_config.format.type === 'json_schema');
  const c2 = fakeClient(good, { failBeta: true });
  const r2 = await classifyLead({ client: c2, model: 'claude-opus-5', caseFile: cf, now: NOW });
  check('A larger model named in settings still goes out as Haiku', r2.ok && c2.calls[0].model === 'claude-haiku-4-5' && !('fallbacks' in c2.calls[0]));
  eq('A refusal is reported, not applied', (await classifyLead({ client: fakeClient(good, { stop: 'refusal' }), model: 'claude-haiku-4-5', caseFile: cf, now: NOW })).error, 'refused');
  eq('Garbage is reported, not applied', (await classifyLead({ client: fakeClient('not json'), model: 'claude-haiku-4-5', caseFile: cf, now: NOW })).error, 'unreadable answer');
}

// ───────────────────────────────────────────────────────────────────────────
section('Policy: the guardrails');
const verdict = (over = {}) => ({ ...normaliseVerdict(good, NOW), ...over, next: { ...normaliseVerdict(good, NOW).next, ...(over.next || {}) }, visit: { ...normaliseVerdict(good, NOW).visit, ...(over.visit || {}) } });
const ttLead = (over = {}) => ({
  id: 'L1', tenantId: T, name: 'Rajesh', stageId: sid('new'), source: 'tailortalk', createdAt: NOW - 3 * DAY, updatedAt: NOW - 3 * DAY, createdBy: 'TailorTalk',
  tt: { id: 'x1', category: 'sales', integration: 'whatsapp', lastMessageAt: NOW - HOUR, lastReplyAt: NOW - HOUR + 60000 }, ...over
});
const decide = (lead, vd, now = NOW) => decideLeadChanges({ lead, verdict: vd, stages: STAGES, now, run: { model: 'claude-opus-5', chatLen: 10 } });

{
  const d = decide(ttLead(), verdict());
  eq('Forward on high confidence: New → Site visit pending', d.moved, { from: 'new', to: 'visit_pending' });
  eq('Stage written', d.patch.stageId, sid('visit_pending'));
  eq('Moved by the AI, not a person', d.patch.stageChangedBy, 'ai');
  check('updatedAt is never touched', !('updatedAt' in d.patch) && !('updatedBy' in d.patch));
  check('History explains the move with its evidence', /🤖 Moved from <b>New<\/b> to <b>Visit planned<\/b> — 13 Sep: &quot;Can we see TNAG0001 on Saturday\?&quot;/.test(d.history[0].text), d.history[0] && d.history[0].text);
  eq('Details sent is kept in step', d.patch.detailsSent, true);
  eq('The due step becomes the follow-up', d.patch.followUpAt, Date.parse('2026-09-14T17:00:00+05:30'));
  eq('…marked as set by the AI with the action', [d.patch.followUpBy, d.patch.followUpNote], ['ai', 'Call to confirm Saturday visit to TNAG0001']);
  eq('Last move is remembered for Undo', [d.patch.ai.lastMove.from, d.patch.ai.lastMove.to], ['new', 'visit_pending']);
  eq('The AI\'s move records the milestone date', d.patch['reached.visit_pending'], NOW);
}
{
  const d = decide(ttLead(), verdict({ stage: 'negotiation', confidence: 'medium' }));
  check('Medium confidence may not skip three stages', !d.moved && d.suggested === 'negotiation');
  const d2 = decide(ttLead(), verdict({ stage: 'options', confidence: 'medium' }));
  eq('Medium confidence may take one step', d2.moved, { from: 'new', to: 'options' });
  const d3 = decide(ttLead(), verdict({ stage: 'options', confidence: 'low' }));
  check('Low confidence does nothing, not even a suggestion', !d3.moved && !d3.suggested);
  // "When is it possible to visit the site?" straight after the first property card.
  const asked = decide(ttLead(), verdict({ stage: 'visit_pending', confidence: 'medium', visit: { status: 'requested', at: null } }));
  eq('A visit the lead asked for moves New → Visit planned on medium', asked.moved, { from: 'new', to: 'visit_pending' });
  eq('…and the column agrees with the visit field', [asked.patch.stageId, asked.patch.siteVisitStatus], [sid('visit_pending'), 'requested']);
  const went = decide(ttLead({ stageId: sid('options') }), verdict({ stage: 'visit_done', confidence: 'medium', visit: { status: 'done', at: null } }));
  eq('A visit that happened moves Options → Visited on medium', went.moved, { from: 'options', to: 'visit_done' });
  const lowAsk = decide(ttLead(), verdict({ stage: 'visit_pending', confidence: 'low', visit: { status: 'requested', at: null } }));
  check('…but never on low confidence', !lowAsk.moved);
}
{
  const d = decide(ttLead({ stageId: sid('visit_done') }), verdict({ stage: 'options', confidence: 'high' }));
  check('Never moves backwards on its own', !d.moved);
  eq('…a confident backward read becomes a suggestion', d.suggested, 'options');
}
{
  const d = decide(ttLead({ stageId: sid('negotiation') }), verdict({ stage: 'won', confidence: 'high' }));
  check('Never declares Won', !d.moved && d.suggested === 'won');
}
{
  const personMoved = ttLead({ stageId: sid('options'), stageChangedAt: NOW - 30 * 60000, stageChangedBy: 'agent.a@example.com' });
  const d = decide(personMoved, verdict());
  check('A person\'s choice after the last message stands', !d.moved && d.suggested === 'visit_pending');
  const newsSince = ttLead({ stageId: sid('options'), stageChangedAt: NOW - 3 * HOUR, stageChangedBy: 'agent.a@example.com' });
  eq('…until the lead says something new', decide(newsSince, verdict()).moved, { from: 'options', to: 'visit_pending' });
}
{
  const undone = ttLead({ stageId: sid('new'), ai: { dismissed: { visit_pending: NOW - 30 * 60000 } } });
  const d = decide(undone, verdict());
  check('What a person undid is not repeated without news', !d.moved && !d.suggested);
  const withNews = ttLead({ stageId: sid('new'), ai: { dismissed: { visit_pending: NOW - 2 * HOUR } } });
  eq('…but is when the lead writes again', decide(withNews, verdict()).moved, { from: 'new', to: 'visit_pending' });
}
{
  const lostV = verdict({ stage: 'lost', confidence: 'high', lostReason: 'bought_elsewhere', next: { owner: 'none', action: null, dueAt: null } });
  const d = decide(ttLead({ stageId: sid('options') }), lostV);
  eq('Clear loss moves to Lost', [d.moved && d.moved.to, d.patch.lostReason], ['lost', 'bought_elsewhere']);
  check('No follow-up on a lost lead', !('followUpAt' in d.patch));
  const unsure = decide(ttLead({ stageId: sid('options') }), verdict({ stage: 'lost', confidence: 'high', lostReason: 'unreachable' }));
  check('Unreachable is only a suggestion', !unsure.moved && unsure.suggested === 'lost');
  const notAFit = decide(ttLead({ stageId: sid('options') }), verdict({ stage: 'lost', confidence: 'high', lostReason: 'not_a_fit', next: { owner: 'none', action: null, dueAt: null } }));
  check('"Not a fit" is a judgement call — only a suggestion', !notAFit.moved && notAFit.suggested === 'lost');
  const angry = decide(ttLead({ stageId: sid('options') }), verdict({ stage: 'lost', confidence: 'high', lostReason: 'not_interested', next: { owner: 'team', action: 'Call back — missed three callbacks', kind: 'call', dueAt: null } }));
  check('A lead the team still owes is never closed', !angry.moved && angry.suggested === 'lost' && angry.patch.ai.suggestion.why === 'the team still owes this lead a reply');
  const noMatchYet = decide(ttLead({ stageId: sid('visit_done') }), verdict({ stage: 'on_hold', confidence: 'high', holdReason: 'no_match', next: { owner: 'team', action: 'Find matching land in Gummidipondi', kind: 'find_property', dueAt: null }, visit: { status: 'none', at: null } }));
  check('"No match yet, team will look" is not parked On hold', !noMatchYet.moved && noMatchYet.suggested === 'on_hold');
}
{
  const holdV = verdict({ stage: 'on_hold', confidence: 'high', holdReason: 'postponed', holdUntil: Date.parse('2026-09-30T10:00:00+05:30'), next: { owner: 'none', action: null, dueAt: null }, visit: { status: 'none', at: null } });
  const d = decide(ttLead({ stageId: sid('options') }), holdV);
  eq('Postponed → On hold with the date', [d.moved && d.moved.to, d.patch.holdUntil], ['on_hold', Date.parse('2026-09-30T10:00:00+05:30')]);
  eq('…and the revisit date becomes the follow-up', d.patch.followUpAt, Date.parse('2026-09-30T10:00:00+05:30'));
  const parked = ttLead({ stageId: sid('on_hold'), stageChangedAt: NOW - 5 * DAY, stageChangedBy: 'ai', holdUntil: Date.parse('2026-09-30T10:00:00+05:30'), tt: { id: 'x1', category: 'sales', lastMessageAt: NOW - HOUR } });
  const back = decide(parked, verdict({ stage: 'visit_pending', confidence: 'medium' }));
  eq('A parked lead who writes again is re-opened', back.moved, { from: 'on_hold', to: 'visit_pending' });
  check('…and the hold date is cleared', back.patch.holdUntil === null);
  const quiet = decide({ ...parked, tt: { id: 'x1', category: 'sales', lastMessageAt: NOW - 6 * DAY } }, verdict({ stage: 'visit_pending', confidence: 'high' }));
  check('…but not without a new message', !quiet.moved);
}
{
  const manual = { id: 'M1', tenantId: T, stageId: sid('visit_pending'), stageChangedAt: NOW - 10 * DAY, updatedBy: 'agent.a@example.com', createdAt: NOW - 20 * DAY, updatedAt: NOW - 2 * DAY, lastNote: { text: 'Visited the site, wants to think', createdAt: NOW - 2 * DAY } };
  const visitedV = verdict({ stage: 'visit_done', confidence: 'high', next: { owner: 'team', action: 'Call for feedback', kind: 'collect_feedback', dueAt: null }, visit: { status: 'done', at: null } });
  eq('A manual lead moves on a team note written after the stage was set', decide(manual, visitedV).moved, { from: 'visit_pending', to: 'visit_done' });
  const oldNote = { ...manual, lastNote: { text: 'Visited', createdAt: NOW - 12 * DAY } };
  check('…but not on a note older than the person\'s stage choice', !decide(oldNote, visitedV).moved);
}
{
  // ── The Kiran Sooryaa case, from production ──
  // A coordinator set Visited at 02:41 pm and wrote "visited, need the
  // feedback" at 02:42 pm. The note counted as new evidence, which unlocked
  // overriding the column they had just chosen by hand — and the AI then put
  // the lead in Negotiating, on a conversation where the only mention of price
  // in 83 messages was a property card the assistant itself had sent.
  const justSet = ttLead({
    stageId: sid('visit_done'),
    stageChangedAt: NOW - 61 * 60000,          // person set the column an hour ago
    stageChangedBy: 'thirumal@threepin.in',
    lastNote: { text: 'visited , need the feedback', createdAt: NOW - 60 * 60000 },
    updatedAt: NOW - 60 * 60000, updatedBy: 'thirumal@threepin.in',
    tt: { id: 'x1', category: 'sales', integration: 'whatsapp', lastMessageAt: NOW - 25 * HOUR, lastReplyAt: NOW - 25 * HOUR },
  });
  const negV = verdict({ stage: 'negotiation', confidence: 'high', visit: { status: 'done', at: null } });
  const d = decide(justSet, negV);
  check('A team note does not unlock overriding the column that team member just set',
    !d.moved && d.suggested === 'negotiation', JSON.stringify({ moved: d.moved, suggested: d.suggested }));
  eq('…and the reason says so', d.patch.ai.suggestion.why, 'a person chose this column after the last message');

  // The lead speaking again is still news, and still moves it.
  const leadSpoke = { ...justSet, tt: { ...justSet.tt, lastMessageAt: NOW - 60000 } };
  eq('…but the lead writing again does move it', decide(leadSpoke, negV).moved, { from: 'visit_done', to: 'negotiation' });

  // A hand-typed lead has no chat, so its notes remain the only evidence.
  const manualNote = { id: 'M9', tenantId: T, stageId: sid('visit_pending'), stageChangedAt: NOW - 10 * DAY,
    updatedBy: 'agent.a@example.com', createdAt: NOW - 20 * DAY, updatedAt: NOW - 2 * DAY,
    lastNote: { text: 'Visited the site', createdAt: NOW - 2 * DAY } };
  eq('A hand-typed lead still moves on its notes',
    decide(manualNote, verdict({ stage: 'visit_done', confidence: 'high', next: { owner: 'team', action: 'Call for feedback', kind: 'collect_feedback', dueAt: null }, visit: { status: 'done', at: null } })).moved,
    { from: 'visit_pending', to: 'visit_done' });

  // And a follow-up the same person set is not restated by their own note.
  const fuSet = ttLead({ stageId: sid('visit_done'), followUpAt: NOW + 2 * HOUR, followUpBy: 'thirumal@threepin.in',
    followUpSetAt: NOW - 61 * 60000, lastNote: { text: 'called, will revert', createdAt: NOW - 60 * 60000 },
    tt: { id: 'x1', category: 'sales', lastMessageAt: NOW - 25 * HOUR } });
  check('A person’s follow-up is not overwritten because they also left a note',
    !('followUpAt' in decide(fuSet, verdict({ stage: 'visit_done' })).patch));
}
{
  // A board that has been reworked but has not yet gained a column added to
  // STAGE_DEFS since. It must keep working: the automation runs, and the new
  // column is a suggestion until the pipeline document has it. Requiring every
  // current key here would stop automation for a whole tenant on deploy day.
  const without = STAGES.filter(s => s.key !== 'send_details');
  check('A reworked board missing a newly added column is still workable', hasKeyedPipeline(without));
  const d = decideLeadChanges({ lead: ttLead({ stageId: sid('options') }),
    verdict: verdict({ stage: 'send_details', confidence: 'high' }), stages: without, now: NOW, run: {} });
  check('…and that column is suggested, never written', !d.moved && d.suggested === 'send_details', JSON.stringify({ moved: d.moved, suggested: d.suggested }));
  eq('…saying why', d.patch.ai.suggestion.why, 'this board has no such column yet');
  check('A legacy board is still rejected', !hasKeyedPipeline(LEGACY));
}
{
  // Reaching "Send more details" means we have NOT sent them.
  const d = decide(ttLead({ stageId: sid('options'), detailsSent: false }), verdict({ stage: 'send_details', confidence: 'high' }));
  eq('Moves forward into Send more details', d.moved, { from: 'options', to: 'send_details' });
  check('…without ticking "details sent"', !('detailsSent' in d.patch), JSON.stringify(d.patch.detailsSent));
  const onward = decide(ttLead({ stageId: sid('send_details') }), verdict({ stage: 'visit_pending', confidence: 'high' }));
  eq('…and a visit still carries it onward', onward.moved, { from: 'send_details', to: 'visit_pending' });
  eq('…which does tick details sent', onward.patch.detailsSent, true);
}
{
  // ── Sourcing: a live lead we cannot serve yet ──
  const findV = over => verdict({ stage: 'sourcing', confidence: 'high',
    next: { owner: 'team', action: 'Find a 2BHK in Porur under 1.5 Cr', kind: 'find_property', dueAt: null },
    visit: { status: 'none', at: null }, ...over });

  const d = decide(ttLead({ stageId: sid('new') }), findV());
  eq('A qualified lead with nothing to show goes to Sourcing', d.moved, { from: 'new', to: 'sourcing' });
  check('…and it is not a milestone', !Object.keys(d.patch).some(k => k.startsWith('reached.')), JSON.stringify(Object.keys(d.patch)));
  check('…nor does it tick details sent', !('detailsSent' in d.patch));

  // The round trip that made this belong off the ladder: options we sent were
  // rejected, so we are searching again — and that must not need approval.
  const rejected = decide(ttLead({ stageId: sid('options'), reached: { new: NOW - 5 * DAY, options: NOW - 3 * DAY } }), findV());
  eq('Options that did not fit send it back to Sourcing', rejected.moved, { from: 'options', to: 'sourcing' });
  check('…keeping the milestones it already earned', !('reached.options' in rejected.patch));

  // Out again, the moment we have something. No need for the lead to speak
  // first — unlike On hold, the stall was ours.
  const found = decide(ttLead({ stageId: sid('sourcing'), stageChangedAt: NOW - 2 * DAY,
    tt: { id: 'x1', category: 'sales', lastMessageAt: NOW - 3 * DAY } }), verdict({ stage: 'options', confidence: 'high' }));
  eq('Sending a property takes it out of Sourcing', found.moved, { from: 'sourcing', to: 'options' });

  // It is for what WE owe. A lead simply weighing up what we sent is not it.
  const undecided = decide(ttLead({ stageId: sid('options') }), findV({ next: { owner: 'lead', action: null, kind: 'other', dueAt: null } }));
  check('A lead still deciding is not parked in Sourcing', !undecided.moved && undecided.suggested === 'sourcing', JSON.stringify(undecided.moved));
  eq('…and it says why', undecided.patch.ai.suggestion.why, 'not certain there is nothing to show');

  // And it cannot become a graveyard.
  const stale = computeAttention({ ...ttLead({ stageId: sid('sourcing') }), stageChangedAt: NOW - 4 * DAY }, { stages: STAGES, now: NOW });
  check('A lead left in Sourcing raises it', stale.some(a => a.key === 'sourcing_stale'), JSON.stringify(stale.map(a => a.key)));
  const fresh = computeAttention({ ...ttLead({ stageId: sid('sourcing') }), stageChangedAt: NOW - HOUR }, { stages: STAGES, now: NOW });
  check('…but not on the first day', !fresh.some(a => a.key === 'sourcing_stale'));
}
{
  const d = decide(ttLead({ stageId: sid('won') }), verdict({ stage: 'lost', confidence: 'high', lostReason: 'not_interested' }));
  check('A won deal is never moved automatically', !d.moved);
  const vendor = decide(ttLead({ tt: { id: 'v', category: 'others', lastMessageAt: NOW - HOUR } }), verdict());
  check('Vendors and collaborations are never moved', !vendor.moved && vendor.skipped === 'vendor or collaboration');
  const legacy = decideLeadChanges({ lead: ttLead({ stageId: 'contacted' }), verdict: verdict(), stages: LEGACY, now: NOW });
  check('Nothing moves before the pipeline is reworked', !legacy.moved && legacy.skipped === 'pipeline not reworked yet');
}
{
  const personFu = ttLead({ followUpAt: NOW + 30 * 60000, followUpBy: 'agent.a@example.com', followUpSetAt: NOW - 2 * HOUR });
  const d = decide(personFu, verdict());
  check('An earlier follow-up a person set is kept', !('followUpAt' in d.patch));
  const laterPerson = ttLead({ followUpAt: NOW + 3 * DAY, followUpBy: 'agent.a@example.com', followUpSetAt: NOW - 30 * 60000 });
  check('A person\'s later follow-up set after the last message is kept', !('followUpAt' in decide(laterPerson, verdict()).patch));
  const laterStale = ttLead({ followUpAt: NOW + 3 * DAY, followUpBy: 'agent.a@example.com', followUpSetAt: NOW - 2 * DAY });
  eq('…but an earlier due step from newer messages replaces it', decide(laterStale, verdict()).patch.followUpAt, Date.parse('2026-09-14T17:00:00+05:30'));
  const noDue = decide(ttLead(), verdict({ next: { owner: 'team', action: 'Send TNAG0001 photos', kind: 'send_details', dueAt: null }, visit: { status: 'none', at: null } }));
  eq('No stated time → two working hours from now', noDue.patch.followUpAt, NOW + 2 * HOUR);
  const night = Date.parse('2026-09-14T17:00:00Z'); // 10:30 PM IST
  eq('Default due times respect working hours', new Date(withinWorkingHours(night + 2 * HOUR)).toISOString(), '2026-09-15T04:00:00.000Z');
  const visitSoon = decide(ttLead(), verdict({ next: { owner: 'lead', action: 'Confirm the time', kind: 'other', dueAt: null }, visit: { status: 'scheduled', at: NOW + 6 * HOUR } }));
  eq('A scheduled visit sets a confirmation two hours before', visitSoon.patch.followUpAt, NOW + 4 * HOUR);

  // ── A FOLLOW-UP WHOSE HOUR HAS PASSED IS MISSED, NOT "EARLIER" ──
  //
  // The live case. Sriram had a follow-up on 19 Sept to confirm a site visit,
  // then wrote "Really sorry. Forgot to inform you that I am travelling to
  // Kerala. Will be back by the 5 th." He was parked until 5 Oct correctly —
  // and the follow-up stayed on the 19th, a week overdue, still noted as the
  // visit he had just cancelled. The guard that kept it there was reading a
  // date in the PAST as "we are already chasing them sooner".
  const BACK = Date.parse('2026-10-05T10:00:00+05:30');
  const MISSED = Date.parse('2026-09-07T11:00:00+05:30');
  const postponed = verdict({ stage: 'on_hold', confidence: 'high', holdReason: 'postponed', holdUntil: BACK,
    next: { owner: 'none', action: null, dueAt: null }, visit: { status: 'cancelled', at: null } });
  const stranded = decide(ttLead({ stageId: sid('visit_pending'), followUpAt: MISSED, followUpBy: 'ai',
    followUpSetAt: MISSED, followUpNote: 'Confirm property and schedule visit for TNAG0001' }), postponed);
  eq('A lead who postpones moves the follow-up to the day they said they are back', stranded.patch.followUpAt, BACK);
  eq('…and the note stops chasing the visit they just cancelled', stranded.patch.followUpNote, 'Revisit — the lead asked to be contacted around now');
  check('…and the timeline says it replaced a missed one, so the queue emptying is explained',
    /Follow-up set for .*5 Oct.*\(was .*7 Sep.*, missed\)/.test(stranded.history.map(h => h.text).join(' ')),
    stranded.history.map(h => h.text).join(' | '));

  // The same for a date a PERSON set and let slip: overtaken by the lead's own words.
  const personMissed = decide(ttLead({ followUpAt: MISSED, followUpBy: 'agent.a@example.com', followUpSetAt: MISSED }), verdict());
  eq('A follow-up a person missed is re-dated by newer messages too', personMissed.patch.followUpAt, Date.parse('2026-09-14T17:00:00+05:30'));

  // ── THE SITE VISIT IS NOT THE FOLLOW-UP ──
  //
  // Two dates. The follow-up is when WE ring; the visit is when everyone stands
  // on the property. In the live data 17 of the 24 leads carrying both have them
  // on DIFFERENT days, and not one pair falls within an hour of the other — so
  // one field could never have held both.
  //
  // The viewing used to live inside the AI's verdict, where no person could edit
  // it and every run rewrote it whole. The result, on the live board: 76 leads
  // carry a visit, 22 have a day that has already passed and is still open, and
  // NOT ONE visit anywhere is in the future. A date nobody can move is a date
  // that rots where the AI last left it.
  const VISIT = Date.parse('2026-09-19T11:00:00+05:30');
  const visitV = verdict({ next: { owner: 'none', action: null, dueAt: null },
    visit: { status: 'scheduled', at: VISIT, property: 'TNAG0001' } });
  const booked = decide(ttLead(), visitV);
  eq('The visit gets its own date on the lead', booked.patch.siteVisitAt, VISIT);
  eq('…with where it stands and which property', [booked.patch.siteVisitStatus, booked.patch.siteVisitProperty], ['scheduled', 'TNAG0001']);
  eq('…recorded as the AI\u2019s, so a person can still take it over', booked.patch.siteVisitBy, 'ai');
  // The call to confirm it is a DIFFERENT time on a different day, derived from it.
  eq('…and the call to confirm it is two hours before, not the same moment', booked.patch.followUpAt, VISIT - 2 * HOUR);
  check('…so the two dates are never the same field', booked.patch.followUpAt !== booked.patch.siteVisitAt);
  check('…and the timeline gets a line of its own',
    /Site visit agreed — <b>[^<]*19 Sep/.test(booked.history.map(h => h.text).join(' ')),
    booked.history.map(h => h.text).join(' | '));

  // ── RESCHEDULED BY HAND ──
  // An agent takes a call and types in Saturday. The next reading of a chat that
  // never mentioned Saturday must not quietly undo them.
  const SAT = Date.parse('2026-09-26T11:00:00+05:30');
  const byHand = ttLead({ siteVisitAt: SAT, siteVisitStatus: 'scheduled', siteVisitProperty: 'TNAG0001',
    siteVisitBy: 'agent.a@example.com', siteVisitSetAt: NOW - 10 * 60000 });
  check('A visit an agent fixed by hand survives the next AI read',
    !('siteVisitAt' in decide(byHand, visitV).patch), JSON.stringify(decide(byHand, visitV).patch.siteVisitAt));
  eq('…and it is that date the confirming call is built from', decide(byHand, visitV).patch.followUpAt, SAT - 2 * HOUR);

  // …until the lead themselves says something newer.
  const spokeSince = { ...byHand, siteVisitSetAt: NOW - 3 * HOUR, tt: { ...byHand.tt, lastMessageAt: NOW - HOUR } };
  eq('…but the lead saying something new moves it again', decide(spokeSince, visitV).patch.siteVisitAt, VISIT);

  // ── SILENCE IS NOT A CANCELLATION ──
  // The AI often reports a visit still "requested" without repeating a time it
  // has already given us. 34 of the 76 live visits are exactly that shape. If a
  // missing time wiped the day, the date would vanish on the next message.
  const quietV = verdict({ next: { owner: 'none', action: null, dueAt: null },
    visit: { status: 'requested', at: null, property: null } });
  const held = decide(ttLead({ siteVisitAt: VISIT, siteVisitStatus: 'scheduled', siteVisitBy: 'ai', siteVisitSetAt: NOW - 2 * DAY }), quietV);
  eq('A reading that repeats no time keeps the day it already had', held.patch.siteVisitAt, VISIT);
  // A cancellation is the one thing that does clear it.
  const killV = verdict({ next: { owner: 'none', action: null, dueAt: null },
    visit: { status: 'cancelled', at: null, property: null } });
  const killed = decide(ttLead({ siteVisitAt: VISIT, siteVisitStatus: 'scheduled', siteVisitBy: 'ai', siteVisitSetAt: NOW - 2 * DAY }), killV);
  eq('A cancelled visit clears the day', [killed.patch.siteVisitAt, killed.patch.siteVisitStatus], [null, 'cancelled']);
  check('…and no confirming call is left booked for it',
    killed.patch.followUpAt !== VISIT - 2 * HOUR);

  // ── THE LEADS THE AI HAD ALREADY READ ──
  // 76 leads carry a visit under the old shape. They must keep working until the
  // AI next reads them, or the board loses every viewing it knows about.
  const legacy = { id: 'LG', tenantId: T, stageId: sid('visit_pending'),
    ai: { at: NOW - DAY, visit: { status: 'scheduled', at: VISIT, property: 'ANRL001' } } };
  eq('A visit stored the old way is still read', [visitOf(legacy).at, visitOf(legacy).property], [VISIT, 'ANRL001']);
  eq('…and the new field wins once it exists', visitOf({ ...legacy, siteVisitAt: SAT }).at, SAT);

  // ...and the guard still does its job while the time is genuinely ahead.
  const aiSooner = decide(ttLead({ followUpAt: NOW + 30 * 60000, followUpBy: 'ai', followUpSetAt: NOW - 2 * HOUR }), postponed);
  check('A follow-up still ahead of us is left alone, even the AI’s own', !('followUpAt' in aiSooner.patch), JSON.stringify(aiSooner.patch.followUpAt));
}
{
  const first = decide(ttLead(), verdict());
  const acted = { ...ttLead(), ...first.patch, updatedAt: NOW + 10 * 60000 };
  const reread = decide(acted, verdict(), NOW + 20 * 60000);
  eq('The same step keeps its original time', reread.patch.ai.next.setAt, first.patch.ai.next.setAt);
  check('…so a person who already acted is not asked again', teamOwes({ ...acted, ai: reread.patch.ai }) === null);
  const changed = decide(acted, verdict({ next: { owner: 'team', action: 'Send the sale agreement draft', kind: 'paperwork', dueAt: null } }), NOW + 20 * 60000);
  check('A different step asks again', teamOwes({ ...acted, ai: changed.patch.ai }) !== null);
}
{
  // ── Seller/owner leads re-tagged from the AI's read of the whole conversation, not just
  // TailorTalk's one-line intent guess (see the comment above the code this tests). ──
  const ENQ = ['Property Enquiry', 'Seller Listing', 'General'];
  const decideEnq = (lead, vd) => decideLeadChanges({ lead, verdict: vd, stages: STAGES, now: NOW, run: {}, enquiryTypes: ENQ });

  const wantsToRentOut = decideEnq(ttLead({ enquiryType: 'Property Enquiry' }), verdict({ intent: 'rent_out' }));
  eq('An owner wanting to rent out is re-tagged Seller Listing', wantsToRentOut.patch.enquiryType, 'Seller Listing');
  check('…with a history line naming the evidence', /Marked as a <b>Seller Listing<\/b>/.test(wantsToRentOut.history.find(h => h.type === 'field')?.text || ''));

  const wantsToSell = decideEnq(ttLead({ enquiryType: null }), verdict({ intent: 'sell' }));
  eq('An owner wanting to sell is re-tagged the same way, even with no prior type', wantsToSell.patch.enquiryType, 'Seller Listing');

  const alreadyTagged = decideEnq(ttLead({ enquiryType: 'Seller Listing' }), verdict({ intent: 'sell' }));
  check('Already Seller Listing is left alone (no redundant patch)', !('enquiryType' in alreadyTagged.patch));

  const buyer = decideEnq(ttLead({ enquiryType: 'Property Enquiry' }), verdict({ intent: 'buy' }));
  check('A buyer is never re-tagged', !('enquiryType' in buyer.patch));

  const held = decideEnq(ttLead({ enquiryType: 'Property Enquiry', ttHold: { enquiryType: true } }), verdict({ intent: 'rent_out' }));
  check('A type a person deliberately set in the CRM is never overridden, even when the AI disagrees', !('enquiryType' in held.patch));

  const noSellerColumn = decideLeadChanges({ lead: ttLead({ enquiryType: 'Property Enquiry' }), verdict: verdict({ intent: 'sell' }), stages: STAGES, now: NOW, run: {}, enquiryTypes: ['Property Enquiry', 'General'] });
  check('A tenant with no Seller Listing type configured is left alone rather than inventing one', !('enquiryType' in noSellerColumn.patch));

  const vendorLead = decideLeadChanges({ lead: { ...ttLead({ enquiryType: 'Property Enquiry' }), tt: { id: 'v', category: 'others', lastMessageAt: NOW - HOUR } }, verdict: verdict({ intent: 'sell' }), stages: STAGES, now: NOW, run: {}, enquiryTypes: ENQ });
  check('A vendor/collaboration lead is never re-tagged as a seller listing', !('enquiryType' in vendorLead.patch));
}

// ───────────────────────────────────────────────────────────────────────────
section('Attention: what needs a person');
const att = (lead, now = NOW) => computeAttention(lead, { stages: STAGES, now });
const keys = list => list.map(a => a.key);
{
  const owed = { ...ttLead({ stageId: sid('visit_pending') }), ai: { next: { owner: 'team', action: 'Call to confirm visit', dueAt: NOW - 2 * HOUR, setAt: NOW - 5 * HOUR } } };
  const list = att(owed);
  eq('An overdue promise is critical and first', [list[0].key, list[0].severity], ['promise_overdue', 'critical']);
  check('…and cleared once a person touches the lead', !keys(att({ ...owed, updatedAt: NOW - HOUR })).includes('promise_overdue'));
  const windowLead = { ...owed, ai: { next: { owner: 'team', action: 'Reply', dueAt: null, setAt: NOW - HOUR } }, tt: { ...owed.tt, lastMessageAt: NOW - 22 * HOUR } };
  check('Reply window closing is flagged', keys(att(windowLead)).includes('window_closing'));
  const visitPast = { ...ttLead({ stageId: sid('visit_pending'), updatedAt: NOW - 2 * DAY }), ai: { visit: { status: 'scheduled', at: NOW - 5 * HOUR } } };
  check('A visit time that passed asks for the outcome', keys(att(visitPast)).includes('visit_outcome'));
  const noTime = ttLead({ stageId: sid('visit_pending'), stageChangedAt: NOW - 2 * DAY });
  check('A pending visit with no time asks to fix one', keys(att(noTime)).includes('visit_unscheduled'));
  const doneQuiet = ttLead({ stageId: sid('visit_done'), stageChangedAt: NOW - 4 * DAY, updatedAt: NOW - 4 * DAY, tt: { id: 'x', category: 'sales', lastMessageAt: NOW - 4 * DAY, lastReplyAt: NOW - 4 * DAY } });
  check('A quiet visit-done lead asks for feedback', keys(att(doneQuiet)).includes('feedback_due'));
  const doneOwed = { ...doneQuiet, ai: { next: { owner: 'team', action: 'Call for feedback on the visit', kind: 'collect_feedback', dueAt: NOW + HOUR, setAt: NOW - HOUR } } };
  check('…once, not twice, when the feedback call is already the to-do', keys(att(doneOwed)).includes('team_owes') && !keys(att(doneOwed)).includes('feedback_due'));
  const negQuiet = ttLead({ stageId: sid('negotiation'), stageChangedAt: NOW - 6 * DAY, updatedAt: NOW - 6 * DAY, tt: { id: 'x', category: 'sales', lastMessageAt: NOW - 5 * DAY, lastReplyAt: NOW - 5 * DAY } });
  check('A stalled negotiation is flagged', keys(att(negQuiet)).includes('negotiation_stalled'));
  const holdDue = ttLead({ stageId: sid('on_hold'), holdUntil: NOW - HOUR, updatedAt: NOW - 10 * DAY });
  check('A hold that has come due is flagged', keys(att(holdDue)).includes('hold_due'));
  const silent = { ...ttLead({ stageId: sid('options'), updatedAt: NOW - 5 * DAY, tt: { id: 'x', category: 'sales', lastMessageAt: NOW - 4 * DAY, lastReplyAt: NOW - 4 * DAY + HOUR } }), ai: { next: { owner: 'lead', action: 'Reply on brochure' } } };
  eq('A lead gone silent is a low-priority nudge', att(silent).find(a => a.key === 'lead_silent').severity, 'low');
  const manualStale = { id: 'm', stageId: sid('options'), createdAt: NOW - 60 * DAY, updatedAt: NOW - 50 * DAY };
  check('A manual lead untouched for weeks is flagged stale', keys(att(manualStale)).includes('stale'));
  check('…which alone is not "needs action"', !needsAction(manualStale, { stages: STAGES, now: NOW }));
  const lost = { ...owed, stageId: sid('lost') };
  check('Closed leads raise nothing', att(lost).length === 0);
  const waiting = ttLead({ tt: { id: 'x', category: 'sales', awaitingTeamAt: NOW - HOUR, lastMessageAt: NOW - HOUR } });
  check('A message the AI left for the team is flagged', keys(att(waiting)).includes('waiting_for_team'));
  const signal = ttLead({ tt: { id: 'x', category: 'sales', signals: { moment: { at: NOW - HOUR, quote: 'Call me at 5' } } } });
  check('An open key-moment signal is flagged with its words', att(signal).some(a => a.key === 'signal:moment' && a.detail === 'Call me at 5'));
  const suggestion = { ...ttLead(), ai: { suggestion: { stage: 'won', evidence: 'Token paid' } } };
  check('An AI suggestion is surfaced', att(suggestion).some(a => a.key === 'ai_suggestion' && /Won/.test(a.label)));
  const vendor = { ...ttLead({ followUpAt: NOW - HOUR }), tt: { id: 'v', category: 'others', awaitingTeamAt: NOW - HOUR } };
  eq('Vendors only raise their own follow-ups', keys(att(vendor)), ['followup_overdue']);
}

// ───────────────────────────────────────────────────────────────────────────
section('Runs on Firestore: apply, audit, debounce');
{
  const db = createFakeDb();
  db._store.set(`pipelines/${T}`, { stages: STAGES });
  db._store.set('leads/L1', ttLead());
  db._store.set('leads/L1/tailortalk/state', caseState);
  const client = fakeClient(good);

  const preview = await runLeadAutomation(db, T, 'L1', { client, model: 'claude-haiku-4-5', now: NOW, apply: false });
  check('Preview returns the decision', preview.preview && preview.moved && preview.moved.to === 'visit_pending');
  eq('…and writes nothing', db._get('leads/L1').stageId, sid('new'));

  const r = await runLeadAutomation(db, T, 'L1', { client, model: 'claude-haiku-4-5', now: NOW, trigger: 'test' });
  check('Apply moves the lead', r.ok && db._get('leads/L1').stageId === sid('visit_pending'));
  check('The AI verdict is stored on the lead', db._get('leads/L1').ai.line === 'Wants to see TNAG0001 Sat; confirm time');
  eq('History entries by the AI', db._list('leads/L1/history').map(p => db._get(p).by), ['AI', 'AI', 'AI']);
  // The move, the site visit and the follow-up are three separate lines because they are three
  // separate facts: where the lead is, when everyone stands on the property, and when we ring.
  eq('…one each for the move, the visit and the call',
    db._list('leads/L1/history').map(p => db._get(p).type).sort(), ['followup', 'stage', 'visit']);
  const runs = db._list('leads/L1/aiRuns');
  eq('One run logged', runs.length, 1);
  const run = db._get(runs[0]);
  check('The run log records input size, verdict, change and cost', run.input.messages === 4 && run.verdict.stage === 'visit_pending' && run.moved.to === 'visit_pending' && run.usage.input === 1800 && run.trigger === 'test', JSON.stringify(run));

  db._store.set('leads/V1', { ...ttLead({ id: 'V1' }), tt: { id: 'v', category: 'others' } });
  eq('Vendors are skipped before any AI call', (await runLeadAutomation(db, T, 'V1', { client, model: 'claude-haiku-4-5', now: NOW })).skipped, 'vendor or collaboration');
  db._store.set('leads/M0', { id: 'M0', tenantId: T, stageId: sid('new') });
  eq('A lead with nothing to read is skipped', (await runLeadAutomation(db, T, 'M0', { client, model: 'claude-haiku-4-5', now: NOW })).skipped, 'nothing to read');

  const bad = await runLeadAutomation(db, T, 'L1', { client: fakeClient('nope'), model: 'claude-haiku-4-5', now: NOW + HOUR, force: true });
  check('A failed read records the error without changing the stage', !bad.ok && db._get('leads/L1').ai.error === 'unreadable answer' && db._get('leads/L1').stageId === sid('visit_pending'));

  // Claude credit is scarce: reads are counted per IST day and stop at the cap.
  {
    const istDay = t => new Date(t + 5.5 * 3600000).toISOString().slice(0, 10);
    const st = db._get(`aiState/${T}`) || {};
    check('Each Claude read is counted for the day', st.claudeDay === istDay(NOW + HOUR) && st.claudeReads >= 1, JSON.stringify(st));
    const deny = { beta: { messages: { create: async () => { const e = new Error('401 invalid x-api-key'); e.status = 401; throw e; } } }, messages: { create: async () => { const e = new Error('401 invalid x-api-key'); e.status = 401; throw e; } } };
    const before = (db._get(`aiState/${T}`) || {}).claudeReads;
    const denied = await runLeadAutomation(db, T, 'L1', { client: deny, model: 'claude-haiku-4-5', now: NOW + HOUR, force: true });
    check('A refused call (bad key) is not counted toward the day\'s cap', !denied.ok && (db._get(`aiState/${T}`) || {}).claudeReads === before, JSON.stringify(db._get(`aiState/${T}`)));
    db._store.set(`aiState/${T}`, { ...st, claudeDay: istDay(NOW + HOUR), claudeReads: CLAUDE_DAILY_CAP });
    const calls = [];
    const counting = { beta: { messages: { create: async p => { calls.push(p); return fakeClient(good).messages.create(p); } } }, messages: { create: async p => { calls.push(p); return fakeClient(good).messages.create(p); } } };
    const capped = await runLeadAutomation(db, T, 'L1', { client: counting, model: 'claude-haiku-4-5', now: NOW + HOUR, force: true });
    check('Over the daily cap: no Claude call, and the lead stays queued for later', !capped.ok && capped.retry && calls.length === 0 && capped.error === 'daily Claude cap reached', JSON.stringify(capped));
    const gem = await runLeadAutomation(db, T, 'L1', { model: 'gemini-3.5-flash-lite', now: NOW + HOUR, force: true, gemini: { apiKey: 'k', fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(good) }] } }] }) }) } });
    check('...but Gemini is not capped', gem.ok, JSON.stringify(gem));
    db._store.set(`aiState/${T}`, { ...st, claudeDay: '2000-01-01', claudeReads: CLAUDE_DAILY_CAP });
    // Never more than half the account's per-minute limits.
    const minute = Math.floor((NOW + 2 * HOUR) / 60000);
    const busy = (use) => { db._store.set(`aiState/${T}`, { claudeMin: minute, claudeMinUse: use }); calls.length = 0; return runLeadAutomation(db, T, 'L1', { client: counting, model: 'claude-haiku-4-5', now: NOW + 2 * HOUR, force: true }); };
    const r1 = await busy({ requests: CLAUDE_LIMITS.requests / 2, inputTokens: 0, outputTokens: 0 });
    check('Half the requests per minute used: the read waits a minute, no call', r1.retry && r1.retryAfterMs === 60000 && calls.length === 0, JSON.stringify(r1));
    const r2 = await busy({ requests: 1, inputTokens: CLAUDE_LIMITS.inputTokens / 2 - 100, outputTokens: 0 });
    check('...the same for input tokens', r2.retry && calls.length === 0);
    const r3 = await busy({ requests: 1, inputTokens: 0, outputTokens: CLAUDE_LIMITS.outputTokens / 2 - 100 });
    check('...and for output tokens', r3.retry && calls.length === 0);
    const r4 = await busy({ requests: 10, inputTokens: 50000, outputTokens: 2000 });
    const after = db._get(`aiState/${T}`);
    check('Under half: the read goes ahead and the minute is counted', r4.ok && calls.length === 1 && after.claudeMinUse.requests === 11 && after.claudeMinUse.inputTokens > 50000, JSON.stringify(after.claudeMinUse));
    check('...and the busiest minute is kept for monitoring', after.claudePeak && after.claudePeak.share > 0 && after.claudePeak.share < 0.5, JSON.stringify(after.claudePeak));
    db._store.set(`aiState/${T}`, { claudeDay: '2000-01-01' });
  }

  // A person moves the lead while the AI is reading — the write-time decision respects it.
  db._store.set('leads/L2', ttLead({ id: 'L2' }));
  db._store.set('leads/L2/tailortalk/state', caseState);
  const personMovesDuringRead = async p => { db._store.set('leads/L2', { ...db._get('leads/L2'), stageId: sid('options'), stageChangedAt: NOW + 1000, stageChangedBy: 'agent.a@example.com' }); return fakeClient(good).messages.create(p); };
  const racing = { beta: { messages: { create: personMovesDuringRead } }, messages: { create: personMovesDuringRead } };
  await runLeadAutomation(db, T, 'L2', { client: racing, model: 'claude-haiku-4-5', now: NOW + 2000 });
  eq('A person\'s move during the AI read is kept', db._get('leads/L2').stageId, sid('options'));

  // Debounce.
  await queueLeadAutomation(db, T, 'L1', { now: NOW, quietMs: 30000 });
  check('Not claimable before the quiet period ends', (await claimQueued(db, 'L1', NOW + 10000)) === null);
  await queueLeadAutomation(db, T, 'L1', { now: NOW + 20000, quietMs: 30000 });
  check('A newer message pushes the run back', (await claimQueued(db, 'L1', NOW + 35000)) === null);
  const claimed = await claimQueued(db, 'L1', NOW + 51000);
  eq('Claimable once quiet', claimed, NOW + 50000);
  check('Only one worker can claim it', (await claimQueued(db, 'L1', NOW + 52000)) === null);
  await queueLeadAutomation(db, T, 'L1', { now: NOW + 53000, quietMs: 30000 });
  eq('A message during the run restarts the wait from that message', db._get('aiQueue/L1').firstQueuedAt, NOW + 53000);
  await finishQueued(db, 'L1', claimed);
  check('A message during the run keeps the lead queued', !!db._get('aiQueue/L1'));
  const drained = await drainQueue(db, T, { client, model: 'claude-haiku-4-5', now: NOW + 90000 });
  check('The queue drains what is due', drained.ran === 1 && !db._get('aiQueue/L1'), JSON.stringify(drained));
  {
    // A chat that never goes quiet is still read within the maximum wait.
    const Q = 2 * 60000, MAXW = 10 * 60000;
    let due;
    for (let m = 0; m <= 14; m++) due = await queueLeadAutomation(db, T, 'BUSY', { now: NOW + m * 60000, quietMs: Q, maxWaitMs: MAXW });
    eq('A busy chat is read no later than 10 minutes after its first unread message', due, NOW + 14 * 60000);
    const early = await queueLeadAutomation(db, T, 'BUSY2', { now: NOW, quietMs: Q, maxWaitMs: MAXW });
    eq('…and a single message waits for the quiet period', early, NOW + Q);
    db._store.delete('aiQueue/BUSY'); db._store.delete('aiQueue/BUSY2');
  }

  // Rate limited while draining: nothing recorded on the lead, the entry stays for later, the
  // drain stops instead of hammering the model.
  const aiBefore = JSON.stringify(db._get('leads/L1').ai);
  const runsBefore = db._list('leads/L1/aiRuns').length;
  await queueLeadAutomation(db, T, 'L1', { now: NOW + 100000, quietMs: 0 });
  await queueLeadAutomation(db, T, 'L2', { now: NOW + 100001, quietMs: 0 });
  const gem = { apiKey: 'k', fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({ error: { details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '40s' }] } }) }) };
  const limitedDrain = await drainQueue(db, T, { model: 'gemini-3.5-flash-lite', now: NOW + 110000, gemini: gem });
  check('A rate-limited drain stops at the first limit', limitedDrain.rateLimited && limitedDrain.ran === 1, JSON.stringify(limitedDrain));
  check('…records nothing on the lead', JSON.stringify(db._get('leads/L1').ai) === aiBefore && db._list('leads/L1/aiRuns').length === runsBefore);
  const q1 = db._get('aiQueue/L1');
  check('…and keeps it queued for a couple of minutes later', q1 && q1.claimedDueAt === null && q1.dueAt > Date.now() + 90000 && q1.retries === 1, JSON.stringify(q1));
  check('…with the others still waiting their turn', !!db._get('aiQueue/L2') && db._get('aiQueue/L2').claimedDueAt === null);
}

// ───────────────────────────────────────────────────────────────────────────
section('Requests that cannot change anything are not made');
{
  const longAi = { role: 'assistant', content: 'Here are our villa options: ' + 'x'.repeat(400) + ' - Radiance NOL002 and Firm ANR003', at: NOW - HOUR };
  const cf2 = buildCaseFile({ lead: caseLead, state: { profile: { activity_so_far: 'Chatted about TNAG0001', requirement_details: '3BHK' }, chat: [...caseState.chat, longAi] }, notes: [], stages: STAGES, now: NOW });
  check('A long assistant listing is clipped but keeps its property codes', /3 PIN AI: Here are our villa options: x+… \[also: NOL002, ANR003\]/.test(cf2), cf2.split('\n').find(l => /villa options/.test(l)));
  check('"Activity so far" is left out while the whole chat is shown', !/Activity so far/.test(cf2) && /Requirement: 3BHK/.test(cf2));
  {
    const pii = buildCaseFile({
      lead: { ...caseLead, name: 'Dr Kiruthika Raman' },
      state: { chat: [
        { role: 'user', content: 'Call me on +91 98848 83370 or 9790820750, mail kiru.r@gmail.com', at: NOW - HOUR },
        { role: 'human_agent', email: 'swami@threepin.in', content: 'Owner number 044-2615 1234. Budget ₹1,00,00,000 for ANR003, 1937 sqft, 2026', at: NOW - 30 * 60000 }
      ] },
      notes: [{ text: 'Spoke on 919884883370', createdAt: NOW - HOUR, by: 'agent.a@example.com' }], stages: STAGES, now: NOW
    });
    check('Phone numbers never reach the model', !/98848|9790820750|2615|919884883370/.test(pii) && (pii.match(/\[phone\]/g) || []).length === 4, pii);
    check('…nor email addresses', !/kiru\.r@gmail\.com/.test(pii) && /\[email\]/.test(pii));
    check('…while prices, sizes, years and property codes stay', /₹1,00,00,000 for ANR003, 1937 sqft, 2026/.test(pii));
    check('The lead is named by first name (with a title kept)', /Name: Dr Kiruthika\n/.test(pii) && /Lead \(Dr Kiruthika\):/.test(pii) && !/Raman/.test(pii));
  }
  const leadLong = buildCaseFile({ lead: caseLead, state: { chat: [{ role: 'user', content: 'y'.repeat(500), at: NOW }] }, notes: [], stages: STAGES, now: NOW });
  check('The lead\'s own words are not clipped at the listing length', /Lead \(Rajesh\): y{500}$/m.test(leadLong));

  const db = createFakeDb();
  db._store.set(`pipelines/${T}`, { stages: STAGES });
  db._store.set('leads/E1', ttLead({ id: 'E1' }));
  db._store.set('leads/E1/tailortalk/state', caseState);
  let calls = 0;
  const inner = fakeClient(good);
  const counting = { beta: inner.beta, messages: { create: async p => { calls++; return inner.messages.create(p); } } };
  const opts = { client: counting, model: 'claude-haiku-4-5' };

  await runLeadAutomation(db, T, 'E1', { ...opts, now: NOW });
  eq('The first read asks the model', calls, 1);
  check('…and the AI moved the lead and set a follow-up', db._get('leads/E1').stageId === sid('visit_pending') && !!db._get('leads/E1').followUpAt);
  const again = await runLeadAutomation(db, T, 'E1', { ...opts, now: NOW + HOUR });
  check('Same evidence → no request, even though the AI\'s own writes changed the lead', calls === 1 && again.skipped === 'nothing new since the last read', JSON.stringify(again));
  const forced = await runLeadAutomation(db, T, 'E1', { ...opts, now: NOW + HOUR, force: true });
  check('Re-check forces a read', calls === 2 && !forced.skipped);
  db._store.set('leads/E1/tailortalk/state', { ...caseState, chat: [...caseState.chat, { role: 'user', content: 'Saturday 11 works', at: NOW + 2 * HOUR }] });
  await runLeadAutomation(db, T, 'E1', { ...opts, now: NOW + 3 * HOUR });
  eq('A new message → a new request', calls, 3);
  db._store.set('leads/E1/notes/n1', { text: 'Owner confirmed Saturday', createdAt: NOW + 3 * HOUR, by: 'agent.a@example.com' });
  await runLeadAutomation(db, T, 'E1', { ...opts, now: NOW + 4 * HOUR });
  eq('A new team note → a new request', calls, 4);
  await runLeadAutomation(db, T, 'E1', { ...opts, model: 'claude-sonnet-5', now: NOW + 4 * HOUR });
  eq('Another model reads again', calls, 5);

  db._store.set('leads/C1', ttLead({ id: 'C1', stageId: sid('lost'), stageChangedAt: NOW - HOUR, stageChangedBy: 'agent.a@example.com', lostReason: 'not_interested', tt: { id: 'c1', category: 'sales', lastMessageAt: NOW - 2 * HOUR } }));
  db._store.set('leads/C1/tailortalk/state', caseState);
  const closed = await runLeadAutomation(db, T, 'C1', { ...opts, now: NOW });
  check('A lost lead who has not written since is not read', closed.skipped === 'closed or parked, and the lead has not written since' && calls === 5);
  db._store.set('leads/C1', { ...db._get('leads/C1'), tt: { id: 'c1', category: 'sales', lastMessageAt: NOW - 10 * 60000 } });
  await runLeadAutomation(db, T, 'C1', { ...opts, now: NOW });
  eq('…but is once the lead writes again', calls, 6);

  db._store.set(`aiState/${T}`, { blockedUntil: NOW + 60000 });
  db._store.set('leads/E2', ttLead({ id: 'E2' }));
  db._store.set('leads/E2/tailortalk/state', caseState);
  const blocked = await runLeadAutomation(db, T, 'E2', { ...opts, now: NOW });
  check('While rate limited nothing is asked — the lead is handed back', blocked.retry && blocked.retryAfterMs === 60000 && calls === 6, JSON.stringify(blocked));
  await queueLeadAutomation(db, T, 'E2', { now: NOW - 5 * 60000, quietMs: 0 });
  const heldDrain = await drainQueue(db, T, { ...opts, now: NOW });
  check('…and a drain does not even claim queued leads', heldDrain.rateLimited && heldDrain.ran === 0 && db._get('aiQueue/E2').claimedDueAt === null);
}

// ───────────────────────────────────────────────────────────────────────────
section('Lead ↔ property links');
{
  eq('Codes are read from free text, once each, upper-cased', codesIn('Shown anr003 and TNAG0001', 'TNAG0001 again; RERA no. TN/29/2021', null), ['ANR003', 'TNAG0001']);
  const known = new Set(['ANR003', 'TNAG0001', '12']);
  eq('Only inventory codes that are not linked and were not removed by a person', linksToAdd({ propertyCodes: ['ANR003'], unlinkedPropertyIds: ['TNAG0001'] }, ['ANR003', 'TNAG0001', 'XYZ999'], known), []);
  eq('…a new known code is added', linksToAdd({}, ['TNAG0001', 'XYZ999', 'TNAG0001'], known), ['TNAG0001']);

  const db = createFakeDb();
  db._store.set(`pipelines/${T}`, { stages: STAGES });
  db._store.set('properties/TNAG0001', { tenantId: T, propertyCode: 'TNAG0001', name: 'T Nagar plot' });
  db._store.set('properties/VLCA002', { tenantId: T, propertyCode: 'VLCA002', name: 'Velachery' });
  db._store.set('properties/OTHER1', { tenantId: 'someone_else', propertyCode: 'ANR003' });
  db._store.set('leads/P1', ttLead({ id: 'P1', propertyInterest: 'T Nagar', unlinkedPropertyIds: ['VLCA002'] }));
  db._store.set('leads/P1/tailortalk/state', { ...caseState, profile: { ...caseState.profile, properties_discussed: 'TNAG0001 (liked), VLCA002 (too far), ANR003' } });
  const r = await runLeadAutomation(db, T, 'P1', { client: fakeClient(good), model: 'claude-haiku-4-5', now: NOW });
  eq('An AI read links the inventory codes the lead talked about (not removed ones, not other tenants\')', [r.links, db._get('leads/P1').propertyCodes], [['TNAG0001'], ['TNAG0001']]);
}

// ───────────────────────────────────────────────────────────────────────────
section('A lead starts with the agents of the first property it asked about');
{
  const office = { assignedAgent: 'office@x.in', secondaryAgent: null, agentsSetAt: PROPERTY_AGENTS_FROM, agentsSetBy: 'default' };
  const two = { assignedAgent: 'Prim@x.in', secondaryAgents: ['co@x.in'] };
  const pair = a => a && [a.assignedAgent, a.secondaryAgent, a.agentsSetBy];
  eq('Primary and co-agent', pair(defaultAgentsFor(office, two, NOW)), ['prim@x.in', 'co@x.in', 'property']);
  eq('Only a co-agent: the office keeps it, the co-agent is on it', pair(defaultAgentsFor(office, { secondaryAgents: ['co@x.in'] }, NOW)), ['office@x.in', 'co@x.in', 'property']);
  eq('A property with no agents changes nothing', defaultAgentsFor(office, {}, NOW), null);
  eq('Agents a person chose are kept', defaultAgentsFor({ ...office, agentsSetBy: 'boss@x.in' }, two, NOW), null);
  eq('An agent set before agentsSetBy existed is kept', defaultAgentsFor({ assignedAgent: 'x@x.in' }, two, NOW), null);
  eq('A lead assigned before the rule keeps its agents', defaultAgentsFor({ ...office, agentsSetAt: PROPERTY_AGENTS_FROM - 1 }, two, NOW), null);
  eq('…and so does one whose assignment has no date', defaultAgentsFor({ ...office, agentsSetAt: undefined }, two, NOW), null);
  eq('Only the first property counts', defaultAgentsFor({ ...office, propertyCodes: ['ANR003'] }, two, NOW), null);
  eq('The one the chat named first', firstMentioned(['AAA001', 'BBB002'], [{ content: 'Hi' }, { content: 'is bbb002 there?' }, { content: 'or AAA001' }]), 'BBB002');
  eq('…or the first linked', firstMentioned(['AAA001', 'BBB002'], null), 'AAA001');

  const db = createFakeDb();
  db._store.set(`pipelines/${T}`, { stages: STAGES });
  db._store.set('properties/TNAG0001', { tenantId: T, propertyCode: 'TNAG0001', ...two });
  db._store.set('properties/VLCA002', { tenantId: T, propertyCode: 'VLCA002', assignedAgent: 'other@x.in' });
  const put = (id, extra, discussed) => {
    db._store.set('leads/' + id, ttLead({ id, propertyInterest: 'T Nagar', ...extra }));
    db._store.set(`leads/${id}/tailortalk/state`, { ...caseState, profile: { ...caseState.profile, properties_discussed: discussed } });
  };
  const run = id => runLeadAutomation(db, T, id, { client: fakeClient(good), model: 'claude-haiku-4-5', now: NOW });
  const got = id => { const l = db._get('leads/' + id); return [l.assignedAgent, l.secondaryAgent, l.agentsSetBy]; };
  put('D1', office, 'TNAG0001'); await run('D1');
  eq('The office’s new lead goes to the property’s agents when it is linked', got('D1'), ['prim@x.in', 'co@x.in', 'property']);
  check('…and its history says why', [...db._store.entries()].some(([k, v]) => k.startsWith('leads/D1/history/') && v.type === 'agent' && /TNAG0001/.test(v.text)));
  put('D2', { ...office, agentsSetBy: 'boss@x.in' }, 'TNAG0001'); await run('D2');
  eq('One a person assigned stays', got('D2'), ['office@x.in', null, 'boss@x.in']);
  put('D4', { ...office, agentsSetAt: PROPERTY_AGENTS_FROM - 1 }, 'TNAG0001'); await run('D4');
  eq('An older office lead is linked but not moved', [db._get('leads/D4').propertyCodes, got('D4')], [['TNAG0001'], ['office@x.in', null, 'default']]);
  put('D3', { ...office, propertyCodes: ['TNAG0001'] }, 'TNAG0001, VLCA002'); await run('D3');
  eq('A second property does not move it', [db._get('leads/D3').propertyCodes, got('D3')], [['TNAG0001', 'VLCA002'], ['office@x.in', null, 'default']]);
}

// ───────────────────────────────────────────────────────────────────────────
section('@mentions');
{
  const roster = ['agent.a@example.com', 'agent.b@example.com', 'agent.c@example.com'];
  eq('Keys, handles and names from an email', [teamKey('Agent.C@example.com'), handleOf('Agent.C@example.com'), displayName('agent.c@example.com')], ['agent_c_example_com', 'agent.c', 'Agent C']);
  eq('Mentions are read from a note, once each, not the writer, not strangers or emails',
    mentionedEmails('@Agent.B take Saturday. cc @agent.c, @nobody — mail agent.a@example.com; @agent.b again @agent.a', roster, 'agent.a@example.com'),
    ['agent.b@example.com', 'agent.c@example.com']);
  const lead = { id: 'm1', updatedBy: 'agent.a@example.com', updatedAt: NOW, mentions: { agent_b_example_com: { email: 'agent.b@example.com', by: 'agent.a@example.com', at: NOW, text: 'take Saturday', doneAt: null } } };
  check('A mention is open for the person mentioned', !!openMentionFor(lead, 'Agent.B@example.com') && !openMentionFor(lead, 'agent.c@example.com'));
  check('…until they press Done', !openMentionFor({ ...lead, mentions: { agent_b_example_com: { ...lead.mentions.agent_b_example_com, doneAt: NOW + 1 } } }, 'agent.b@example.com'));
  check('…or do anything on the lead afterwards', !openMentionFor({ ...lead, updatedBy: 'agent.b@example.com', updatedAt: NOW + 60000 }, 'agent.b@example.com'));
  eq('Open mentions for a person across leads, newest first', openMentionsFor([lead, { id: 'm2', mentions: { agent_b_example_com: { email: 'agent.b@example.com', at: NOW + 5, doneAt: null } } }], 'agent.b@example.com').map(x => x.lead.id), ['m2', 'm1']);
}

// ───────────────────────────────────────────────────────────────────────────
section('What a buyer wants (ai.want) — read with the verdict, checked before it is kept');
{
  const v = normaliseVerdict({ ...good, intent: 'buy', want: { deal: 'buy', budget_min: 12000000, budget_max: 9000000, budget_unit: 'total', areas: ['Velachery', 'OMR'], bhk: [3, 42], types: ['apartment', 'castle'], ready_by: '2027-03', size_sqft_min: 50, must_have: ['pooja room', 'covered car parking'], deal_breakers: ['main road'] } }, NOW);
  eq('Kept, with min and max put the right way round, junk dropped', [v.want.budget_min, v.want.budget_max, v.want.bhk, v.want.types, v.want.ready_by, v.want.size_sqft_min],
    [9000000, 12000000, [3], ['apartment'], '2027-03', null]);
  eq('An owner has no want', normaliseVerdict({ ...good, intent: 'sell', want: { deal: 'buy', budget_max: 1, areas: ['x'], bhk: [], types: [], must_have: [], deal_breakers: [] } }, NOW).want, null);
  eq('Nothing said is no want', normaliseVerdict({ ...good, intent: 'buy', want: { deal: 'unknown', budget_min: null, budget_max: null, budget_unit: 'unknown', areas: [], bhk: [], types: [], ready_by: null, size_sqft_min: null, must_have: [], deal_breakers: [] } }, NOW).want, null);
  check('The schema asks for it', LEAD_AI_SCHEMA.required.includes('want') && !!LEAD_AI_SCHEMA.properties.want);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
