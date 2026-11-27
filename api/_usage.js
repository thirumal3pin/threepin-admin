// ═══════ DATABASE USAGE LOG — every read and write, by what it was for ═══════
//
// Owner, 27 Nov 2026: "track and maintain a log of all actions with their read and write count,
// aligned with Firebase, and why and for what — so I can find it next time."
//
// Server side: the Firestore library's few read and write points are counted (patched once, below)
// into the request that made them (AsyncLocalStorage), so nothing can read without being counted —
// whatever code path it takes. Each API entry runs inside track('<name>'); a handler may name itself
// more exactly with relabel('agent:decide'). When the request ends, ONE write adds its counts to
// usageLog/{day}.
// Pages count their own (shared-assets/fs-metered.js) and send them here (usage-log).
//
// usageLog/{day}   day = Firebase's quota day (US Pacific date: it starts 1:30 PM India time)
//   { day, at, tot: { r, w, n }, logW,               everything counted, and the log's own writes
//     srv: { '<name>': { r, w, n } },                server: per API action / job
//     cli: { '<page> › <what>': { r, w, n } },        pages: per page and collection
//     hours: { 'HH': { r, w } } }                     India hour (as the Firebase console's chart)
// team.html → Database usage reads it back (usage-read) and says in words what each line is
// (shared-assets/usage-catalog.js).
import { AsyncLocalStorage } from 'node:async_hooks';
import { Firestore, Query, Transaction, WriteBatch, DocumentReference, FieldValue } from 'firebase-admin/firestore';
import { getDb, sendEmail } from './_bot-shared.js';
import { describe } from '../shared-assets/usage-catalog.js';

const als = new AsyncLocalStorage();
const add = (r, w, d = 0) => { const s = als.getStore(); if (s && !s.off) { s.r += r; s.w += w; s.d += d; } };

// ── Counting at the library's read and write points (each read is counted once) ──
// DocumentReference.get and db.getAll both go through Firestore.getAll; a query (and a query in a
// transaction) through Query._get; a document in a transaction through Transaction.get/getAll; every
// write (set, update, delete, create, add, batches, transactions) through WriteBatch._commit.
let patched = false;
function patch() {
  if (patched) return;
  patched = true;
  const wrap = (proto, name, after) => {
    const orig = proto && proto[name];
    if (typeof orig !== 'function') return;
    proto[name] = function (...a) {
      const out = orig.apply(this, a);
      return out && typeof out.then === 'function' ? out.then(v => { try { after.call(this, v, a); } catch (e) { /* */ } return v; }) : out;
    };
  };
  wrap(Firestore.prototype, 'getAll', v => add(Array.isArray(v) ? v.length : 1, 0));
  wrap(Query.prototype, '_get', v => add(Math.max(1, (v && v.result && v.result.size) || 0), 0));
  wrap(Transaction.prototype, 'get', (v, a) => { if (a[0] instanceof DocumentReference) add(1, 0); });
  wrap(Transaction.prototype, 'getAll', v => add(Array.isArray(v) ? v.length : 1, 0));
  const commit = WriteBatch.prototype._commit;
  if (typeof commit === 'function') WriteBatch.prototype._commit = function (...a) {
    // Firebase bills a delete apart from a write: an op whose write is { delete } is a delete.
    const ops = Array.isArray(this._ops) ? this._ops : [];
    const dels = ops.filter(o => { try { const w = o.op(); return !!(w && w.delete); } catch (e) { return false; } }).length;
    return commit.apply(this, a).then(v => { add(0, ops.length - dels, dels); return v; });
  };
}
patch();

// Firebase's day: the US Pacific date (the free quota resets at midnight there, 1:30 PM India time).
export const usageDay = (t = Date.now()) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
const istHour = (t = Date.now()) => new Date(t).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hour12: false }).slice(0, 2);
// A name safe as a map key, short.
const keyOf = s => String(s || 'unknown').replace(/\./g, '·').replace(/`/g, "'").replace(/\s+/g, ' ').trim().slice(0, 140) || 'unknown';


// Run an API entry counted: track('agent', () => handler(request)).
export function track(name, fn) {
  const store = { name, r: 0, w: 0, d: 0, off: false };
  return als.run(store, async () => {
    try { return await fn(); }
    finally { await flush(store).catch(e => console.error('usage log:', e.message)); }
  });
}
// The request names itself more exactly once it knows its action ("agent" → "agent:decide").
export function relabel(name) { const s = als.getStore(); if (s && name) s.name = name; }
// Work that must not be counted as this request's (the log's own writes).
async function flush(s) {
  if (s.off || (!s.r && !s.w && !s.d)) return;
  s.off = true;
  const inc = FieldValue.increment, now = Date.now(), k = keyOf(s.name), h = istHour(now);
  await getDb().collection('usageLog').doc(usageDay(now)).set({
    day: usageDay(now), at: now, logW: inc(1),
    tot: { r: inc(s.r), w: inc(s.w), d: inc(s.d), n: inc(1) },
    srv: { [k]: { r: inc(s.r), w: inc(s.w), d: inc(s.d), n: inc(1) } },
    hours: { [h]: { r: inc(s.r), w: inc(s.w), d: inc(s.d) } },
  }, { merge: true });
  await maybeAlert(getDb(), now).catch(e => console.error('usage alert:', e.message));
}

// ── E-mails when a daily limit is getting used up (owner, 27 Nov 2026) ──
// "From 30,000 reads, then every 2,000 — and for every usage (writes etc.) from 60% of its daily
// limit." Each of reads (50,000), writes (20,000) and deletes (20,000): the first e-mail at 60% of
// its limit, then one at every 4% more (reads: 30,000, 32,000, 34,000 …; writes and deletes:
// 12,000, 12,800, 13,600 …). Checked at most every 2 minutes per server instance (one read), never
// counted as a request's own. The level e-mailed is kept on the day's document (alerts.{r,w,d}),
// claimed in a transaction, so two instances never send the same one. Based on what this log
// counted (Firebase's own figure also includes its console — usually a little higher).
export const LIMITS = { r: { name: 'reads', limit: 50000 }, w: { name: 'writes', limit: 20000 }, d: { name: 'deletes', limit: 20000 } };
const FROM = 0.6, STEP = 0.04;
export const alertLevel = (n, limit = 50000) => (n >= Math.round(limit * FROM) ? Math.floor((n - Math.round(limit * FROM)) / Math.round(limit * STEP)) : -1);
export const nextAt = (n, limit) => Math.round(limit * FROM) + (alertLevel(n, limit) + 1) * Math.round(limit * STEP);
// What Firebase counts for the day: reads; writes including this log's own; deletes.
export const usedOf = d => ({ r: ((d.tot || {}).r) || 0, w: (((d.tot || {}).w) || 0) + (d.logW || 0), d: ((d.tot || {}).d) || 0 });
const alertTo = () => process.env.USAGE_ALERT_TO || 'thirumal@threepin.in';
const SITE = () => process.env.APP_URL || 'https://admin.threepin.in';
let lastCheck = 0;
async function maybeAlert(db, now, { force = false } = {}) {
  if (!force && now - lastCheck < 120000) return null;
  lastCheck = now;
  const ref = db.collection('usageLog').doc(usageDay(now));
  const snap = await ref.get();
  const d = snap.exists ? snap.data() : {};
  const used = usedOf(d), had = d.alerts || {};
  const want = Object.keys(LIMITS).filter(k => alertLevel(used[k], LIMITS[k].limit) > (had[k] != null ? had[k] : -1));
  if (!want.length) return null;
  const claimed = await db.runTransaction(async t => {
    const x = await t.get(ref);
    const cur = (x.exists && x.data().alerts) || {};
    const mine = want.filter(k => alertLevel(used[k], LIMITS[k].limit) > (cur[k] != null ? cur[k] : -1));
    if (!mine.length) return [];
    const patch = {};
    mine.forEach(k => { patch[k] = alertLevel(used[k], LIMITS[k].limit); });
    t.set(ref, { alerts: patch, alertedAt: now }, { merge: true });
    return mine;
  });
  if (!claimed.length) return null;
  const mail = alertMail(d, claimed, now);
  const sent = await sendEmail(alertTo(), mail.subject, mail.text, mail.html);
  if (!sent.ok) console.error('usage alert e-mail:', sent.error);
  return { kinds: claimed, used, sent: sent.ok };
}
export { maybeAlert as checkUsageAlert };
const fmt = n => Number(n || 0).toLocaleString('en-IN');
const escH = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function resetIST(now) {
  for (let i = 1; i <= 48; i++) {
    const t = Math.floor(now / 3600e3) * 3600e3 + i * 1800e3;
    if (usageDay(t) !== usageDay(now)) return new Date(t).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' }).replace(/\b(am|pm)\b/g, x => x.toUpperCase());
  }
  return '1:30 PM';
}
export function alertMail(d, kinds, now) {
  const used = usedOf(d);
  const pctOf = k => Math.round(100 * used[k] / LIMITS[k].limit);
  const worst = [...kinds].sort((a, b) => pctOf(b) - pctOf(a))[0];
  const top = (k, n) => [
    ...Object.entries(d.srv || {}).map(([x, v]) => ({ side: 'Server', k: x, v: v[k] || 0, n: v.n || 0 })),
    ...Object.entries(d.cli || {}).map(([x, v]) => ({ side: 'Page', k: x, v: v[k] || 0, n: v.n || 0 })),
  ].filter(x => x.v > 0).sort((a, b) => b.v - a.v).slice(0, n);
  const subject = `Database ${LIMITS[worst].name} today: ${fmt(used[worst])} of the free ${fmt(LIMITS[worst].limit)} (${pctOf(worst)}%)`;
  const link = SITE() + '/team.html?tab=usage';
  const back = resetIST(now);
  const lines = Object.keys(LIMITS).map(k => `${LIMITS[k].name[0].toUpperCase() + LIMITS[k].name.slice(1)}: ${fmt(used[k])} of ${fmt(LIMITS[k].limit)} (${pctOf(k)}%)${kinds.includes(k) ? ' ← passed ' + fmt(nextAt(used[k], LIMITS[k].limit) - Math.round(LIMITS[k].limit * STEP)) : ''}`);
  const text = [
    `A daily database limit is getting used up. If any one reaches its limit the site stops until about ${back} India time.`,
    '', ...lines, '',
    ...kinds.flatMap(k => [`Using the most ${LIMITS[k].name} today:`, ...top(k, 8).map((x, i) => `${i + 1}. ${fmt(x.v)} — ${describe(x.k).what || x.k} (${x.side}: ${x.k}, ${fmt(x.n)} times)`), '']),
    `Full list: ${link}`,
    'Next e-mails at: ' + kinds.map(k => `${fmt(nextAt(used[k], LIMITS[k].limit))} ${LIMITS[k].name}`).join(', ') + '.',
  ].join('\n');
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#212121;max-width:640px">
  <p style="font-size:16px">A daily database limit is getting used up.</p>
  <p>If any one reaches its limit the site stops until about <b>${back}</b> India time.</p>
  <table cellpadding="6" style="border-collapse:collapse">${Object.keys(LIMITS).map(k => `<tr><td>${LIMITS[k].name[0].toUpperCase() + LIMITS[k].name.slice(1)}</td><td style="text-align:right"><b>${fmt(used[k])}</b> of ${fmt(LIMITS[k].limit)}</td><td style="color:${kinds.includes(k) ? '#B42318' : '#6B6B6B'}"><b>${pctOf(k)}%</b></td></tr>`).join('')}</table>
  ${kinds.map(k => `<p style="margin:18px 0 6px"><b>Using the most ${LIMITS[k].name} today</b></p>
  <table cellpadding="6" style="border-collapse:collapse;width:100%">${top(k, 8).map(x => `<tr style="border-top:1px solid #E5E5E5"><td style="text-align:right;white-space:nowrap"><b>${fmt(x.v)}</b></td><td>${escH(describe(x.k).what || x.k)}<br><span style="color:#6B6B6B;font-size:12px">${x.side}: ${escH(x.k)} · ${fmt(x.n)} times</span></td></tr>`).join('')}</table>`).join('')}
  <p style="margin-top:18px"><a href="${link}" style="display:inline-block;background:#212121;color:#FFFFFF;text-decoration:none;font-weight:bold;padding:11px 18px;border-radius:8px">Open Database usage</a></p>
  <p style="color:#6B6B6B;font-size:12px">Next e-mails at ${kinds.map(k => `${fmt(nextAt(used[k], LIMITS[k].limit))} ${LIMITS[k].name}`).join(', ')}. E-mails start at 60% of each daily limit and repeat every 4%. Counted by the site’s own usage log; Firebase’s figure also includes its console.</p></div>`;
  return { subject, text, html };
}

// ── /api/agent usage-log: a page's own counts (shared-assets/fs-metered.js) ──
export async function usageFromPage(db, user, body) {
  const counts = body && body.counts && typeof body.counts === 'object' ? body.counts : {};
  const inc = FieldValue.increment, now = Date.now(), h = istHour(now);
  const cli = {};
  let R = 0, W = 0, D = 0, N = 0;
  const num = x => Math.max(0, Math.min(1e6, Math.floor(Number(x) || 0)));
  for (const [label, c] of Object.entries(counts).slice(0, 80)) {
    const r = num(c && c.r), w = num(c && c.w), dl = num(c && c.d), n = num(c && c.n);
    if (!r && !w && !dl) continue;
    cli[keyOf(label)] = { r: inc(r), w: inc(w), d: inc(dl), n: inc(n) };
    R += r; W += w; D += dl; N += n;
  }
  if (!R && !W && !D) return { ok: true, empty: true };
  // This request's own reads (signing in) go into the same single write, under its own name.
  const s = als.getStore(), own = s ? { r: s.r, w: s.w, name: keyOf(s.name) } : null;
  if (s) s.off = true;
  await db.collection('usageLog').doc(usageDay(now)).set({
    day: usageDay(now), at: now, logW: inc(1),
    tot: { r: inc(R + (own ? own.r : 0)), w: inc(W + (own ? own.w : 0)), d: inc(D), n: inc(N + (own ? 1 : 0)) }, cli,
    ...(own && (own.r || own.w) ? { srv: { [own.name]: { r: inc(own.r), w: inc(own.w), n: inc(1) } } } : {}),
    hours: { [h]: { r: inc(R), w: inc(W), d: inc(D) } },
    pages: { [keyOf(String(body.page || 'page'))]: inc(1) },
  }, { merge: true });
  await maybeAlert(db, now).catch(e => console.error('usage alert:', e.message));
  return { ok: true };
}

// ── /api/agent usage-read (admins): the last days, as stored ──
export async function usageRead(db, user, body) {
  const days = Math.max(1, Math.min(14, Number(body && body.days) || 7));
  const ids = Array.from({ length: days }, (_, i) => usageDay(Date.now() - i * 86400000));
  const snaps = await db.getAll(...[...new Set(ids)].map(id => db.collection('usageLog').doc(id)));
  return { ok: true, days: snaps.filter(s => s.exists).map(s => ({ id: s.id, ...s.data() })) };
}

// An entry's name from its address: the ?op= / ?action= it was called with, else the file
// ("agent", "match", "meta-leads", "followup-digest (GET)").
export function nameFor(file, request, method) {
  let op = null;
  try { const u = new URL(request.url); op = u.searchParams.get('op') || u.searchParams.get('action'); } catch (e) { /* */ }
  return op ? (file === 'bot-test-message' || file === 'sync-inventory' || file === 'lead-summary' ? op : file + ':' + op) : file + (method === 'GET' ? ' (GET)' : '');
}
