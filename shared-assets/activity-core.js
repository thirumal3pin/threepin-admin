// ═══════ TEAM ACTIVITY — what an event is, and what a day of them adds up to ═══════
//
// Pure rules shared by the browser tracker (shared-assets/activity-tracker.js), the server
// (api/_activity.js) and the review page (activity.html). Tested in tests/activity.test.mjs.
//
// One person's day is a list of small events, each with its time (t, ms):
//   { k:'p', t, p, d }                       a page opened (p = console, d = 'phone' | 'desktop')
//   { k:'s', t, e, p, v, vl, ft, fi, fn, a, i }
//                                            a stretch on one screen: from t to e, a ms of it active,
//                                            i ms of it on screen but untouched (idle). ft/fi/fn = what
//                                            was open on it (a lead, an ad lead, a property), if anything
//   { k:'c', t, p, v, l, x }                 a tap / click on a control, by its label (never typed text)
//   { k:'e', t, a, ft, fi, fn, x }           something done: a note, a stage move, a follow-up, a call…
//
// Built as an operations analyst would read it: where the hours went (customer work, finding the
// next job, admin, idle, away), what came out of them (touches), how fast (touches per hour, time per
// lead), the gaps, and plain observations with a countermeasure (Kaizen) for each.
import { dayOf, hourOf, clock, hm } from './attendance-core.js';
export { dayOf, hourOf, clock, hm };

export const IDLE_MS = 2 * 60 * 1000;         // no touch, key or scroll for 2 minutes = idle on screen
export const TICK_MS = 5 * 1000;              // the tracker's clock
export const FLUSH_MS = 4 * 60 * 1000;        // the tracker sends at most every 4 minutes
export const GAP_MS = 15 * 60 * 1000;         // a gap worth naming
export const CALL_WINDOW_MS = 20 * 60 * 1000; // time away right after a Call / WhatsApp tap is the call
export const MAX_EVENTS_PER_POST = 600;
export const MAX_CLICKS_PER_DAY = 2000;       // per device; past it only screens and actions are kept (a day's record is capped at 1 MB)
export const DEFAULT_VIEWERS = ['thirumal@threepin.in'];
export const KINDS = ['p', 's', 'c', 'e'];

// ── Where a screen belongs ──
export const CATS = ['Leads', 'Ad leads', 'Properties', 'Messages', 'My Day', 'Tasks & calendar', 'Campaigns', 'Reports', 'Shoots & media', 'Finance', 'Attendance', 'Admin', 'Other'];
export function catOf(p, v, ft) {
  if (ft === 'lead') return 'Leads';
  if (ft === 'ad') return 'Ad leads';
  if (ft === 'property') return 'Properties';
  if (ft === 'listing') return p === 'track' ? 'Shoots & media' : 'Properties';
  if (ft === 'thread') return 'Messages';
  v = String(v || '');
  switch (p) {
    case 'crm':
      if (v === 'meta-leads' || v.startsWith('ml-')) return 'Ad leads';
      if (v === 'campaigns' || v.startsWith('cmp')) return 'Campaigns';
      if (v === 'today' || v === 'tasks' || v === 'calendar') return 'Tasks & calendar';
      if (v === 'dashboard') return 'Reports';
      return 'Leads';
    case 'property': case 'myprops': case 'mylistings': case 'match': return 'Properties';
    case 'myday': return 'My Day';
    case 'messages': return 'Messages';
    case 'track': return 'Shoots & media';
    case 'finance': return 'Finance';
    case 'attendance': return 'Attendance';
    case 'team': case 'activity': return 'Admin';
    default: return 'Other';
  }
}
// Lean's three kinds of time: customer work (a lead, ad lead or property open, a conversation, an ad
// lead sheet being worked), support (lists, boards, search, matching, tasks — finding the next job),
// admin (attendance, team, finance, reports, set-up screens).
export function valueOf(s) {
  if (s.ft) return 'customer';
  const c = catOf(s.p, s.v, s.ft), v = String(s.v || '');
  if (c === 'Messages' || v === 'meta-leads' || v === 'cmp-new') return 'customer';
  if (c === 'Finance' || c === 'Attendance' || c === 'Admin' || c === 'Reports' || /setup|settings|sync|templates/.test(v)) return 'admin';
  return 'support';
}
export const VALUE_LABEL = { customer: 'Customer work', support: 'Finding & planning', admin: 'Admin', idle: 'App open, untouched', call: 'Calls / WhatsApp', visit: 'Site visit (booked)', away: 'Out of the app' };

// ── What an action is called ──
const ACTION_WORDS = {
  note: 'Added a note', call: 'Tapped Call', wa: 'Opened WhatsApp', 'ad-work': 'Worked an ad lead', 'ad-assign': 'Assigned an ad lead',
  'h:stage': 'Moved the stage', 'h:followup': 'Set a follow-up', 'h:followed-up': 'Marked a follow-up done',
  'h:followup-removed': 'Removed a follow-up', 'h:visit': 'Site visit', 'h:agent': 'Changed the agent',
  'h:field': 'Edited lead details', 'h:created': 'Added a lead', 'msg': 'Sent a message',
  'lead-create': 'Added a lead', 'lead-delete': 'Deleted a lead', 'note-delete': 'Deleted a note', 'mention-done': 'Marked a mention done',
  'ad-take': 'Took an ad lead', 'ad-bulk': 'Bulk-changed ad leads', 'ad-brief': 'Asked for an AI brief',
  approve: 'Approved a request', reject: 'Rejected a request', 'bulk-approve': 'Approved requests in bulk', 'bulk-reject': 'Rejected requests in bulk',
  'req-cancel': 'Cancelled a request', 'access-request': 'Asked for access', 'access-revoke': 'Ended someone’s access', 'access-hide': 'Hid an owner’s number',
  'access-extend': 'Gave more time', 'thread-new': 'Started a conversation', 'property-note': 'Added a property note', 'property-availability': 'Changed availability',
  'property-submit': 'Submitted a property', 'property-agents': 'Changed a property’s agents', 'property-add': 'Added a property', 'property-edit': 'Edited a property',
  'property-delete': 'Deleted a property', 'listing-add': 'Added a listing', 'listing-edit': 'Edited a listing', 'listing-move': 'Moved a listing',
  'listing-approve': 'Approved a listing', 'listing-reject': 'Sent a listing back', 'brochure-requested': 'Asked for a brochure', 'brochure-opened': 'Opened a brochure',
  'brochure-sent': 'Sent a brochure', 'details-shared': 'Copied property details for a client', 'visit-confirm-sent': 'Sent a site visit confirmation',
  'match-search': 'Searched matches', 'match-shared': 'Shared matches', 'submission-approve': 'Approved a submitted property', 'submission-reject': 'Turned down a submitted property',
  'task-create': 'Created a task', 'task-done': 'Finished a task', 'task-status': 'Changed a task’s status', 'task-reassign': 'Re-assigned a task', 'task-delete': 'Deleted a task',
  'meeting-book': 'Booked a meeting', 'meeting-cancel': 'Called off a meeting', 'meeting-move': 'Moved a meeting', 'meeting-rsvp': 'Answered a meeting',
  'campaign-sent': 'Sent a WhatsApp campaign', 'campaign-test': 'Sent a campaign test', export: 'Exported data', 'ai-summary': 'Asked for an AI summary',
  'easy-change': 'Applied an Eåsy change', 'attendance-in': 'Signed in', 'attendance-out': 'Signed out', copy: 'Copied text', share: 'Shared',
  'shoot-scheduled': 'Scheduled a shoot', 'shoot-done': 'Finished a shoot', 'finance-record': 'Recorded a finance entry',
};
// The agent layer's server calls (shared-assets/agent-client.js api()) that are a person's work, in
// activity terms. Reads (view, directory, me…) are not work and map to nothing.
export function serverActionOf(action, b = {}) {
  const dec = String(b.decision || '').toLowerCase() === 'reject' ? 'reject' : 'approve';
  const ids = Array.isArray(b.items) ? b.items.length : Array.isArray(b.ids) ? b.ids.length : 0;
  switch (action) {
    case 'decide': return { a: dec, ft: 'request', fi: b.id, x: b.note || '' };
    case 'decide-many': return { a: 'bulk-' + dec, x: `${ids} request${ids === 1 ? '' : 's'}` };
    case 'cancel': return { a: 'req-cancel', ft: 'request', fi: b.id };
    case 'request': return { a: 'access-request', ft: b.kind === 'property' ? 'property' : b.kind === 'lead' ? 'lead' : 'request', fi: b.targetId || b.clientLeadId || b.ref || '', x: [b.kind, b.reason].filter(Boolean).join(': ') };
    case 'revoke': return { a: 'access-revoke', fi: b.id, ft: 'request' };
    case 'hide-contact': return { a: 'access-hide', fi: b.id, ft: 'request' };
    case 'grant-extend': return { a: 'access-extend', fi: b.id, ft: 'request', x: b.days ? b.days + ' days' : '' };
    case 'thread-open': return { a: 'thread-new', x: b.title || b.type || '' };
    case 'property-note': return { a: 'property-note', ft: 'property', fi: b.id || b.propertyId, x: b.text || b.note || '' };
    case 'property-availability': return { a: 'property-availability', ft: 'property', fi: b.id || b.propertyId, x: b.availability || '' };
    case 'property-submit': return { a: 'property-submit', x: (b.fields && (b.fields.name || b.fields.zone)) || '' };
    case 'assign': return { a: 'property-agents', ft: 'property', fi: b.propertyId || b.id };
    case 'listing-save': return { a: b.id ? 'listing-edit' : 'listing-add', ft: 'listing', fi: b.id || '', x: (b.fields && b.fields.name) || '' };
    case 'listing-stage': return { a: 'listing-move', ft: 'listing', fi: b.id, x: b.key || '' };
    case 'listing-brochure': return { a: 'brochure-requested', ft: 'listing', fi: b.id };
    case 'listing-decide': return { a: 'listing-' + dec, ft: 'listing', fi: b.id };
    case 'submission-decide': return { a: 'submission-' + dec, fi: b.id };
    default: return null;
  }
}
export const actionWords = a => ACTION_WORDS[a] || (String(a).startsWith('h:') ? 'Lead: ' + String(a).slice(2).replace(/-/g, ' ')
  : String(a).startsWith('track:') ? 'Shoot & Media: ' + String(a).slice(6).replace(/-/g, ' ') : String(a));
// Which actions are a TOUCH — work that moves a customer forward. Opening something is not.
export const TOUCH = new Set(['note', 'call', 'wa', 'ad-work', 'h:stage', 'h:followup', 'h:followed-up', 'h:visit', 'h:created', 'msg',
  'lead-create', 'visit-confirm-sent', 'details-shared', 'brochure-sent', 'match-shared', 'campaign-sent']);
export const isTouch = a => TOUCH.has(a);

// ── Cleaning what a browser sends (the server's guard) ──
const str = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const num = (v, lo, hi) => { const x = Math.round(Number(v)); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : null; };
const tok = (v, n = 40) => str(v, n).replace(/[^\w:.\-\/]/g, '');
// Returns a clean event or null. now = the server's clock; events older than 3 days or from the
// future (a phone's clock 10 minutes fast is fine) are refused.
export function cleanEvent(e, now = Date.now()) {
  if (!e || typeof e !== 'object' || !KINDS.includes(e.k)) return null;
  const t = Math.round(Number(e.t));
  if (!Number.isFinite(t) || t < now - 3 * 86400000 || t > now + 10 * 60000) return null;
  const out = { k: e.k, t };
  const put = (key, v) => { if (v !== '' && v != null) out[key] = v; };
  if (e.k === 'p') { put('p', tok(e.p, 20)); put('d', e.d === 'phone' ? 'phone' : 'desktop'); }
  if (e.k === 's') {
    put('p', tok(e.p, 20)); put('v', tok(e.v, 30)); put('vl', str(e.vl, 40));
    put('ft', tok(e.ft, 12)); put('fi', tok(e.fi, 60)); put('fn', str(e.fn, 60));
    out.e = num(e.e, t, t + 6 * 3600000) ?? t;
    out.a = num(e.a, 0, out.e - t) || 0;
    out.i = num(e.i, 0, out.e - t - out.a) || 0;
  }
  if (e.k === 'c') { put('p', tok(e.p, 20)); put('v', tok(e.v, 30)); put('l', str(e.l, 50) || '(unnamed)'); put('x', tok(e.x, 8)); put('ft', tok(e.ft, 12)); put('fi', tok(e.fi, 60)); put('fn', str(e.fn, 60)); }
  if (e.k === 'e') {
    const a = tok(e.a, 30); if (!a) return null; out.a = a;
    put('ft', tok(e.ft, 12)); put('fi', tok(e.fi, 60)); put('fn', str(e.fn, 60)); put('x', str(e.x, 120));
  }
  return out;
}
// "<b>Contacted</b> to Site visit" → "Contacted to Site visit"
export const plain = html => String(html == null ? '' : html).replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();

// ── One day, added up ──
// India clock time as hours (13.5 = 1:30 pm). India has no daylight saving.
export const istHours = t => (((t + 5.5 * 3600000) % 86400000) + 86400000) % 86400000 / 3600000;
const median = xs => { const a = xs.filter(x => Number.isFinite(x)).sort((p, q) => p - q); if (!a.length) return 0; const m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
export { median };

// ── Interval arithmetic (ms ranges [from, to)) ──
const union = list => {
  const a = list.filter(([x, y]) => y > x).sort((p, q) => p[0] - q[0]), out = [];
  for (const [x, y] of a) { const l = out[out.length - 1]; if (l && x <= l[1]) l[1] = Math.max(l[1], y); else out.push([x, y]); }
  return out;
};
const len = list => list.reduce((s, [x, y]) => s + (y - x), 0);
const minus = (A, B) => {          // both unions
  const out = [];
  for (let [x, y] of A) {
    for (const [p, q] of B) { if (q <= x || p >= y) continue; if (p > x) out.push([x, p]); x = Math.max(x, q); if (x >= y) break; }
    if (x < y) out.push([x, y]);
  }
  return out;
};
const inter = (A, B) => minus(A, minus(A, B));
export const _iv = { union, len, minus, inter };

export const VISIT_BEFORE_MS = 30 * 60000, VISIT_AFTER_MS = 90 * 60000;   // travel there, the visit, travel back
export const LUNCH_MS = 60 * 60000;

// events: the day's events (any order, from every device). ctx:
//   attendance: { firstIn, lastOut, workedMs, open, openSince } | null   attendanceKept: is it kept for them
//   due: { followupsDue, followupsOverdue, dueIds?: [lead ids due that day, from the 9 am snapshot], snapshot, visitsToday: [{ at, status, … }] }
//   speed: { newLeads, touched15, touched60, untouched, medianMs }   (their new enquiries, worked out by the server)
//   team: { touchesPerHour, accounted }   now, day
export function analyseDay(events = [], ctx = {}) {
  const ev = events.filter(Boolean).slice().sort((a, b) => a.t - b.t);
  const segs = ev.filter(e => e.k === 's'), clicks = ev.filter(e => e.k === 'c'), acts = ev.filter(e => e.k === 'e');
  const R = {
    events: ev.length, clicks: clicks.length, pages: ev.filter(e => e.k === 'p').length,
    devices: [...new Set(ev.filter(e => e.k === 'p').map(e => e.d))],
    firstAt: null, lastAt: null, spanMs: 0, activeMs: 0, idleMs: 0, callMs: 0, visitMs: 0, awayMs: 0, lunchMs: 0,
    value: { customer: 0, support: 0, admin: 0 }, cats: {}, screens: [], hours: {}, strip: [],
    leads: [], ads: [], props: [], others: [], counts: {}, touches: 0, gaps: [], firstTouchAt: null, lastTouchAt: null,
    switches: 0, callsNoted: 0, callsOnLeads: 0,
  };
  // Booked site visits: measured against the whole signed-in stretch, not only the app's — someone who
  // goes straight to a 10 am visit and opens the app at noon still gets the visit counted.
  const att0 = ctx.attendance || null;
  const attSpan = att0 && att0.firstIn ? [[att0.firstIn, att0.lastOut && !att0.open ? att0.lastOut : Math.max(att0.firstIn, Math.min(ctx.now || Date.now(), att0.firstIn + 16 * 3600000))]] : [];
  const visits = ((ctx.due && ctx.due.visitsToday) || []).filter(v => v.at && v.status !== 'cancelled');
  const V0 = union(visits.map(v => [v.at - VISIT_BEFORE_MS, v.at + VISIT_AFTER_MS]));
  if (!ev.length) { R.visitMs = len(inter(V0, attSpan)); return finish(R, ctx); }
  R.firstAt = ev[0].t;
  R.lastAt = Math.max(...ev.map(e => e.e || e.t));
  R.spanMs = R.lastAt - R.firstAt;

  const screens = new Map(), leads = new Map(), ads = new Map(), props = new Map(), others = new Map();
  const mapOf = ft => (ft === 'lead' ? leads : ft === 'ad' ? ads : ft === 'property' ? props : others);
  const item = (ft, fi, fn, t) => { const m = mapOf(ft); const key = m === others ? ft + ':' + fi : fi; const it = m.get(key) || { id: fi, ft, name: fn || '', ms: 0, idle: 0, opens: 0, actions: [], firstAt: t }; if (fn) it.name = it.name || fn; m.set(key, it); return it; };
  let prevKey = null;
  for (const s of segs) {
    const val = valueOf(s); R.value[val] += s.a || 0;
    const cat = catOf(s.p, s.v, s.ft); R.cats[cat] = (R.cats[cat] || 0) + (s.a || 0);
    const h = hourOf(s.t); R.hours[h] = (R.hours[h] || 0) + (s.a || 0);
    const key = `${s.p}/${s.v || ''}`;
    const sc = screens.get(key) || { key, p: s.p, v: s.v || '', label: s.vl || s.v || s.p, cat: catOf(s.p, s.v), activeMs: 0, idleMs: 0, visits: 0 };
    const full = key + '|' + (s.fi || '');
    if (full !== prevKey) { sc.visits++; R.switches++; }
    sc.activeMs += s.a || 0; sc.idleMs += s.i || 0; screens.set(key, sc);
    if (s.ft && s.fi) { const it = item(s.ft, s.fi, s.fn, s.t); if (full !== prevKey) it.opens++; it.ms += s.a || 0; it.idle += s.i || 0; if (s.fn) it.name = s.fn; }
    prevKey = full;
  }
  for (const e of acts) {
    R.counts[e.a] = (R.counts[e.a] || 0) + 1;
    if (isTouch(e.a)) { R.touches++; R.firstTouchAt = R.firstTouchAt || e.t; R.lastTouchAt = e.t; }
    if (e.ft && e.fi) item(e.ft, e.fi, e.fn, e.t).actions.push({ t: e.t, a: e.a, x: e.x || '' });
  }

  // ── Where the day went, as intervals (two devices at once are merged, never added) ──
  //   A = active on any device · I = open but untouched (and not active elsewhere) · W = out of the app
  //   C = the 20 minutes after a Call / WhatsApp tap · V = a scheduled site visit (30 min before → 90 after)
  const span = [[R.firstAt, R.lastAt]];
  const A = union(segs.filter(s => s.a > 0).map(s => [s.t, Math.min(s.e || s.t, s.t + s.a)]));
  const I = minus(union(segs.filter(s => !s.a && s.i > 0).map(s => [s.t, s.e || s.t])), A);
  const W = minus(minus(span, A), I);
  const taps = ev.filter(e => (e.k === 'e' && (e.a === 'call' || e.a === 'wa')));
  const C = union(taps.map(e => [e.t, e.t + CALL_WINDOW_MS]));
  const V = minus(V0, C);
  const off = union(I.concat(W));
  R.activeMs = len(A);
  R.callMs = len(inter(off, C));
  // …plus visit time inside the signed-in stretch but outside the app's first-to-last.
  const outside = minus(inter(V, attSpan), span);
  R.visitMs = len(inter(minus(off, C), V)) + len(outside);
  const rest = minus(minus(off, C), V);
  R.idleMs = len(inter(rest, I));
  R.awayMs = len(inter(rest, W));
  // Gaps: stretches of 15+ minutes with nothing — not a call, not a visit. One midday gap carries an
  // hour of lunch (12:00–15:30): a 90-minute gap there is 30 minutes worth asking about.
  let lunchUsed = false;
  for (const [x, y] of rest) {
    if (y - x < GAP_MS) continue;
    const inI = len(inter([[x, y]], I)), kind = inI >= y - x - 1000 ? 'idle' : inI < 1000 ? 'away' : 'mixed';
    const g = { from: x, to: y, ms: y - x, kind, lunch: 0 };
    const h = istHours(x);
    if (!lunchUsed && h >= 12 && h <= 15.5) { lunchUsed = true; g.lunch = Math.min(LUNCH_MS, g.ms); R.lunchMs = g.lunch; }
    R.gaps.push(g);
  }
  // The day strip (person view): blocks of each kind, in order.
  const tag = (list, k) => list.map(([x, y]) => ({ from: x, to: y, k }));
  const segKind = s => (s.a > 0 ? valueOf(s) : null);
  R.strip = segs.filter(s => s.a > 0).map(s => ({ from: s.t, to: Math.min(s.e || s.t, s.t + s.a), k: segKind(s) }))
    .concat(tag(inter(off, C), 'call'), tag(inter(minus(off, C), V), 'visit'), tag(outside, 'visit'), tag(inter(rest, I), 'idle'), tag(inter(rest, W), 'away'))
    .filter(b => b.to - b.from >= 5000).sort((a, b) => a.from - b.from);
  R.ticks = acts.filter(e => isTouch(e.a)).map(e => e.t);

  // Calls followed by a note on the same lead within 15 minutes.
  for (const e of taps) {
    if (e.ft !== 'lead' || !e.fi) continue;
    R.callsOnLeads++;
    if (acts.some(n => n.a === 'note' && n.fi === e.fi && n.t >= e.t && n.t - e.t <= 15 * 60000)) R.callsNoted++;
  }

  R.screens = [...screens.values()].sort((a, b) => b.activeMs - a.activeMs);
  const acted = it => it.actions.some(x => isTouch(x.a));
  R.leads = [...leads.values()].map(it => ({ ...it, acted: acted(it) })).sort((a, b) => a.firstAt - b.firstAt);
  R.ads = [...ads.values()].map(it => ({ ...it, acted: acted(it) })).sort((a, b) => a.firstAt - b.firstAt);
  R.props = [...props.values()].map(it => ({ ...it, acted: acted(it) })).sort((a, b) => b.ms - a.ms);
  R.others = [...others.values()].sort((a, b) => a.firstAt - b.firstAt);
  return finish(R, ctx);
}

function finish(R, ctx) {
  const att = ctx.attendance || null, now = ctx.now || Date.now();
  // A session still open counts up to now only on the day itself; a past day left signed in (a
  // missed sign-out) counts what was closed, never the days since.
  const live = !ctx.day || ctx.day === dayOf(now);
  const worked = att ? (Number(att.workedMs) || 0) + (live && att.open && att.openSince ? Math.max(0, Math.min(now, att.openSince + 16 * 3600000) - att.openSince) : 0) : 0;
  R.attendance = att ? { firstIn: att.firstIn || null, lastOut: att.lastOut || null, workedMs: worked, open: !!att.open } : null;
  R.attendanceKept = ctx.attendanceKept !== false;
  const c = R.counts;
  // Follow-ups: against the 9 am list when there is one (handled = a touch on that lead that day).
  const due = ctx.due || null;
  const dueIds = due && Array.isArray(due.dueIds) ? due.dueIds : null;
  const touchedLeads = new Set(R.leads.filter(l => l.acted).map(l => l.id));
  R.k = {
    leadsOpened: R.leads.length,
    leadsActed: R.leads.filter(l => l.acted).length,
    // Meta ad leads count as leads too: one called, opened or written to is a lead worked; one with a
    // call, note, rating or follow-up written is a lead updated.
    adOpened: R.ads.length,
    adUpdated: R.ads.filter(a => a.actions.some(x => x.a === 'ad-work' || x.a === 'call' || x.a === 'wa')).length,
    allOpened: R.leads.length + R.ads.length,
    allUpdated: R.leads.filter(l => l.acted).length + R.ads.filter(a => a.actions.some(x => x.a === 'ad-work' || x.a === 'call' || x.a === 'wa')).length,
    notes: c.note || 0,
    stages: c['h:stage'] || 0,
    followupsSet: c['h:followup'] || 0,
    followupsDone: c['h:followed-up'] || 0,
    dueHandled: dueIds ? dueIds.filter(id => touchedLeads.has(id)).length : null,
    visits: c['h:visit'] || 0,
    calls: c.call || 0,
    wa: c.wa || 0,
    adWorked: R.ads.filter(a => a.actions.some(x => x.a === 'ad-work')).length,
    adActions: c['ad-work'] || 0,
    propsOpened: R.props.length,
    messages: c.msg || 0,
    created: c['h:created'] || 0,
  };
  // Accounted time: in the app, on a call, or at a scheduled site visit.
  R.workMs = R.activeMs + R.callMs;
  R.accountedMs = R.activeMs + R.callMs + R.visitMs;
  R.utilisation = worked > 0 ? R.accountedMs / worked : 0;
  R.utilBase = worked > 0 ? 'attendance' : 'none';
  // Touches an hour of the working day: signed-in hours when there are any, else accounted time.
  const base = worked >= 30 * 60000 ? worked : R.accountedMs;
  R.tphBase = worked >= 30 * 60000 ? 'signed-in' : 'accounted';
  R.touchesPerHour = base >= 15 * 60000 ? R.touches / (base / 3600000) : 0;
  R.avgLeadMs = R.leads.length ? R.leads.reduce((s, l) => s + l.ms, 0) / R.leads.length : 0;
  R.startLagMs = att && att.firstIn && R.firstTouchAt ? R.firstTouchAt - att.firstIn : null;
  R.due = due;
  R.speed = ctx.speed || null;
  R.flags = flagsOf(R, ctx);
  return R;
}

// ── Observations with a countermeasure (Kaizen) ──
// lvl: 'risk' (ask about it), 'watch' (a pattern to coach), 'good' (keep doing it — and teach it).
// The team has not been told about tracking: every observation is phrased as something to ASK about,
// and absolute "use of time" bands are not used — only the person against the team.
export function flagsOf(R, ctx = {}) {
  const F = [], add = (lvl, title, detail, fix) => F.push({ lvl, title, detail, fix });
  const att = R.attendance, team = ctx.team || null, k = R.k, now = ctx.now || Date.now();
  // A day still running is coached, not judged — until 7 pm India, when the working day is over.
  const isToday = (ctx.day ? ctx.day === dayOf(now) : true) && istHours(now) < 19;
  const due = R.due || {};
  if (!R.events) {
    if (att && att.workedMs > 0 && R.visitMs > 0) add('watch', 'Only site visits, nothing in the app', `Signed in ${hm(att.workedMs)}; ${hm(R.visitMs)} of booked site visits, and nothing opened in the app.`, 'Ask for each visit to be marked done with a line on how it went, the same day.');
    else if (att && att.workedMs > 0) add('risk', 'Signed in, but nothing in the app', `Attendance shows ${hm(att.workedMs)}, and nothing was opened in the app.`, 'Ask how the day went; if it was field work, have it booked as site visits so it shows.');
    // Only on the 9 am list: worked out from today's leads, a past day's "due" is not reliable.
    if (due.followupsDue > 0 && due.snapshot && !isToday) add('risk', 'Follow-ups due, none handled', `${due.followupsDue} were due this day (9 am list).`, 'Ask who covered them; re-assign if the person was away.');
    return F;
  }
  if (att && att.firstIn && R.firstTouchAt && R.startLagMs > 30 * 60000)
    add('watch', 'Slow start', `Signed in ${clock(att.firstIn)}; first customer action ${clock(R.firstTouchAt)} (${hm(R.startLagMs)} later).`, 'Start the day from My Day → follow-ups due, oldest first, before anything else.');
  if (!att && R.attendanceKept && R.firstAt) add('watch', 'Worked without signing in', `First activity ${clock(R.firstAt)} with no attendance sign-in.`, 'Sign in from the pop-up first, so hours and work line up.');
  // Speed to lead: the enquiries that came to them this day.
  const sp = R.speed;
  if (sp && sp.newLeads) {
    // Coach, not "ask about": a lead may have been answered on a personal phone or by the bot.
    if (sp.untouched && !isToday) add('watch', 'New enquiries with no contact recorded', `${sp.untouched} of ${sp.newLeads} new enquiries have no call, note or message recorded in the app.`, 'First contact within 15 minutes in working hours, logged in the app (a Call tap or a note) — even when the bot or a personal phone answered first.');
    else if (sp.medianMs > 60 * 60000) add('watch', 'Slow first reply to new enquiries', `Half of the new enquiries waited over ${hm(sp.medianMs)} for a first contact.`, 'Keep the new-enquiry list open and reply within 15 minutes; batch other work around it.');
    else if (sp.touched15 === sp.newLeads && sp.newLeads >= 2) add('good', 'Fast first replies', `All ${sp.newLeads} new enquiries contacted within 15 minutes.`, 'Ask them to show the others how they keep on top of new enquiries.');
  }
  // Accounted time against the team (no fixed bands until the team has a baseline).
  if (R.utilBase === 'attendance' && att.workedMs >= 2 * 3600000 && team && team.accounted > 0) {
    if (R.utilisation < team.accounted * 0.6) add('watch', 'Much less accounted time than the team', `${pct(Math.min(1, R.utilisation))} of signed-in time was in the app, on calls or at visits; the team’s middle is ${pct(team.accounted)}.`, 'Ask about the gaps below — field work not booked as visits, or waiting on something?');
  }
  const gaps = R.gaps.map(g => ({ ...g, ask: g.ms - g.lunch })).filter(g => g.ask >= 30 * 60000);
  if (gaps.length) add(gaps.some(g => g.ask >= 90 * 60000) ? 'risk' : 'watch', `${gaps.length} long gap${gaps.length > 1 ? 's' : ''} with nothing recorded`,
    gaps.map(g => `${clock(g.from)}–${clock(g.to)} (${hm(g.ms)}${g.lunch ? ', incl. 1h lunch' : ''}${g.kind === 'idle' ? ', app open but untouched' : ''})`).join(' · '),
    'Ask what happened in these slots. Field work → book it as a visit; waiting → give a standing task for spare time.');
  if (due.followupsDue > 0) {
    const handled = k.dueHandled != null ? k.dueHandled : Math.min(due.followupsDue, k.followupsDone + k.followupsSet);
    const est = k.dueHandled == null ? ' (estimate: no 9 am list for this day)' : '';
    if (handled < due.followupsDue) add(isToday || k.dueHandled == null ? 'watch' : 'risk', 'Follow-ups due not handled', `${handled} of ${due.followupsDue} due were worked${est}.`, 'Clear the due list before new work; every call ends with a note and the next date.');
    else add('good', 'Every follow-up handled', `${due.followupsDue} due, all worked${est}.`, 'Keep it up.');
  }
  if (due.followupsOverdue >= 5) add('risk', 'Overdue follow-up backlog', `${due.followupsOverdue} follow-ups past their date on this person’s leads.`, 'Book 30 minutes a day to clear the backlog oldest first, until it is zero.');
  if (k.allOpened >= 6 && k.allUpdated / k.allOpened < 0.4)
    add('watch', 'Opening leads without acting', `Opened ${k.allOpened} leads (CRM and Meta); called, noted, rated or moved ${k.allUpdated}.`, 'Work a list in order (Follow-ups → due today) and log something on every lead opened — even "no answer".');
  if (R.callsOnLeads >= 3 && R.callsNoted / R.callsOnLeads < 0.5)
    add('watch', 'Calls without a note after', `${R.callsNoted} of ${R.callsOnLeads} call taps were followed by a note within 15 minutes.`, 'One line after every call: what they said and the next step. It is what the team and the AI brief rely on.');
  const act = R.activeMs || 1;
  if (R.value.admin / act > 0.3 && R.activeMs > 45 * 60000) add('watch', 'A lot of admin time', `${Math.round(R.value.admin / act * 100)}% of active time on admin screens.`, 'Check whether this is this person\'s job; if not, move it off them.');
  if (R.idleMs > Math.max(45 * 60000, R.activeMs * 0.5)) add('watch', 'App open but untouched', `${hm(R.idleMs)} with the app open and untouched (calls and visits left out).`, 'Often a sign of waiting on someone; find out what blocks them.');
  const vOpen = ((due.visitsToday) || []).filter(v => v.status === 'scheduled' && v.at < now - 3 * 3600000);
  if (vOpen.length) add('watch', 'Site visit not updated', `${vOpen.length} visit${vOpen.length > 1 ? 's' : ''} still “scheduled” hours after the time.`, 'Mark each visit done (or moved) with a line on how it went, the same day.');
  if (team && team.touchesPerHour > 0 && R.touchesPerHour >= team.touchesPerHour * 1.3 && R.touches >= 8)
    add('good', 'Top output per hour', `${R.touchesPerHour.toFixed(1)} touches an hour against a team middle of ${team.touchesPerHour.toFixed(1)}.`, 'Use this person\'s way of working as the standard; have them show the others.');
  if (att && att.lastOut && R.lastAt > att.lastOut + 20 * 60000) add('watch', 'Worked after signing out', `Signed out ${clock(att.lastOut)}; still working until ${clock(R.lastAt)}.`, 'Either sign out later or protect their off time — both matter for planning hours.');
  const order = { risk: 0, watch: 1, good: 2 };
  return F.sort((a, b) => order[a.lvl] - order[b.lvl]);
}
export const LEVEL_WORDS = { risk: 'Ask about', watch: 'Coach', good: 'Keep doing' };

// ── Talking points for a coaching chat: one praise, one pattern, one question ──
// hist: earlier days of this person, newest last: [{ day, flags: [{ lvl, title }], touches, accountedMs }]
export function talkingPoints(R, hist = []) {
  const out = [];
  const good = (R.flags || []).find(f => f.lvl === 'good');
  const avgT = hist.length ? hist.reduce((s, d) => s + (d.touches || 0), 0) / hist.length : 0;
  if (good) out.push({ k: 'praise', text: good.title + ' — ' + good.detail });
  else if (avgT && R.touches > avgT * 1.2) out.push({ k: 'praise', text: `More touches than their usual (${R.touches} vs about ${Math.round(avgT)} a day).` });
  else if (R.k && R.k.notes) out.push({ k: 'praise', text: `${R.k.notes} note${R.k.notes > 1 ? 's' : ''} written — the team can see where each lead stands.` });
  const counts = new Map();
  for (const d of hist.concat([{ flags: R.flags || [] }])) for (const f of d.flags || []) if (f.lvl !== 'good') counts.set(f.title, (counts.get(f.title) || 0) + 1);
  const days = hist.length + 1;
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  if (top && top[1] >= 3) out.push({ k: 'pattern', text: `${top[0]} on ${top[1]} of the last ${days} days.` });
  const ask = (R.flags || []).find(f => f.lvl === 'risk') || (R.flags || []).find(f => f.lvl === 'watch');
  if (ask) out.push({ k: 'question', text: `${ask.title}: ${ask.detail} — what got in the way?` });
  return out;
}

// ── The team, side by side ──
// people: [{ email, name, role, viewer, R }]. The middles (medians) are the office team's only: outside
// agents and the person reviewing are shown but never set the bar.
export const isStaff = p => p.role !== 'agent' && !p.viewer;
export function teamOf(people, { speed = null } = {}) {
  const staff = people.filter(isStaff), on = staff.filter(p => p.R && p.R.events);
  return {
    people: people.length, staff: staff.length, active: on.length,
    touches: people.reduce((s, p) => s + ((p.R && p.R.touches) || 0), 0),
    touchesPerHour: median(on.filter(p => p.R.touchesPerHour > 0).map(p => p.R.touchesPerHour)),
    accounted: median(on.filter(p => p.R.utilBase === 'attendance' && p.R.attendance.workedMs >= 2 * 3600000).map(p => Math.min(1, p.R.utilisation))),
    overdue: people.reduce((s, p) => s + ((p.R && p.R.due && p.R.due.followupsOverdue) || 0), 0),
    ask: people.filter(p => p.R && (p.R.flags || []).some(f => f.lvl !== 'good')).length,
    quiet: staff.filter(p => !p.R || !p.R.events).map(p => p.name),
    speed,
  };
}

// ── Speed to lead ──
// The working day for first replies is 9:30 am – 6:30 pm India: an enquiry that comes in before 9:30 is
// timed from 9:30; one after 6:30 pm is timed from 9:30 the next morning (still counted on its own day).
// firstTouch holds the first touch found in the records given — the server passes the following days
// too, so a lead answered next morning is not "never". A lead with no touch found has "no contact
// recorded in the app" (it may have been answered on a personal phone, or by the bot).
export const REPLY_FROM_H = 9.5, REPLY_TO_H = 18.5;
// newLeads: [{ id, createdAt, owner }], firstTouch: Map(leadId → { t, by }), dayStartMs: India midnight.
export function speedOf(newLeads, firstTouch, dayStartMs, now = Date.now()) {
  const from = dayStartMs + REPLY_FROM_H * 3600000, late = dayStartMs + REPLY_TO_H * 3600000, end = dayStartMs + 86400000;
  const rows = [];
  for (const l of newLeads) {
    if (!l.createdAt || l.createdAt < dayStartMs || l.createdAt >= end) continue;
    const start = l.createdAt >= late ? end + REPLY_FROM_H * 3600000 : Math.max(l.createdAt, from);
    const ft = firstTouch.get(l.id);
    const touched = ft && ft.t >= l.createdAt - 60000 ? ft : null;
    rows.push({ id: l.id, name: l.name || '', owner: l.owner || '', createdAt: l.createdAt, start, firstAt: touched ? touched.t : null, by: touched ? touched.by : '',
      waitMs: touched ? Math.max(0, touched.t - start) : null, waitingMs: touched ? null : Math.max(0, now - start), notYet: !touched && now < start });
  }
  return summariseSpeed(rows);
}
export function summariseSpeed(rows) {
  const t = rows.filter(r => r.waitMs != null);
  return {
    newLeads: rows.length,
    touched: t.length,
    touched15: t.filter(r => r.waitMs <= 15 * 60000).length,
    touched60: t.filter(r => r.waitMs <= 60 * 60000).length,
    untouched: rows.filter(r => r.waitMs == null && !r.notYet).length,
    medianMs: t.length ? median(t.map(r => r.waitMs)) : 0,
    rows,
  };
}

// ── The activity log: one plain line per thing done, in order, nothing merged ──
// "10:42 Opened CRM on the phone" · "Opened lead Ravi Kumar (4m)" · "Updated notes · Ravi Kumar: …" ·
// "Clicked Call · Ravi Kumar" · "Site visit scheduled — Sat 30 Nov, 10:00" · "Took a lead (Meta ads) · Asha".
// Stretches on one screen are joined (the tracker cuts them every few minutes) and carry their length.
export const PAGE_NAMES = { crm: 'CRM', property: 'Properties', myprops: 'Properties', mylistings: 'My listings', match: 'Match', myday: 'My Day',
  messages: 'Messages', attendance: 'Attendance', team: 'Team & access', activity: 'Team activity', finance: 'Finance', track: 'Shoot & Media' };
const OPENED = { lead: 'Opened lead', property: 'Opened property', ad: 'Opened Meta ad lead', listing: 'Opened listing', thread: 'Opened conversation', task: 'Opened task' };
const strip = s => plain(s).replace(/\s+/g, ' ').trim();
function actionLine(e) {
  const on = e.fn ? ` · ${e.fn}` : '', x = strip(e.x || '');
  const withX = (head) => head + on + (x ? ` — ${x}` : '');
  switch (e.a) {
    case 'note': return { text: 'Updated notes' + on, detail: x ? `“${x}”` : '' };
    case 'call': return { text: 'Clicked Call' + on };
    case 'wa': return { text: 'Opened WhatsApp' + on };
    case 'h:visit': return { text: (x || 'Site visit') + on };
    case 'h:stage': return { text: 'Stage changed' + on, detail: x };
    case 'h:followup': return { text: 'Follow-up set' + on, detail: x };
    case 'h:followed-up': return { text: 'Follow-up done' + on, detail: x };
    case 'h:followup-removed': return { text: 'Follow-up removed' + on };
    case 'h:agent': return { text: 'Agent changed' + on, detail: x };
    case 'h:field': return { text: 'Lead details edited' + on, detail: x };
    case 'h:created': return { text: 'Lead added' + on, detail: x };
    case 'visit-confirm-sent': return { text: 'Site visit confirmation ' + (x || 'sent') };
    case 'ad-take': return { text: 'Took a lead (Meta ads)' + on };
    case 'ad-work': return { text: 'Updated Meta lead' + on, detail: x };
    case 'ad-assign': return { text: 'Assigned Meta lead' + on, detail: x };
    case 'ad-bulk': return { text: 'Bulk update of Meta leads', detail: x };
    case 'ad-brief': return { text: 'Asked for an AI brief' + on };
    default: return { text: withX(actionWords(e.a)) };
  }
}
export function logLines(events = []) {
  const ev = events.filter(Boolean).slice().sort((a, b) => a.t - b.t);
  const out = [];
  let last = null;            // the open screen line, to join split stretches into
  for (let i = 0; i < ev.length; i++) {
    const e = ev[i];
    if (e.k === 'p') { out.push({ t: e.t, kind: 'page', text: `Opened ${PAGE_NAMES[e.p] || e.p} on ${e.d === 'phone' ? 'the phone' : 'a computer'}` }); last = null; continue; }
    if (e.k === 's') {
      const key = `${e.p}/${e.v || ''}|${e.ft || ''}:${e.fi || ''}|${e.a ? 'a' : 'i'}`;
      if (last && last.key === key && e.t - last.end < 90000) { last.end = Math.max(last.end, e.e || e.t); last.ms += (e.a || 0) + (e.i || 0); continue; }
      const idle = !e.a;
      const prevFocus = last && last.fi;
      let text;
      if (idle) text = 'Left the screen untouched' + (e.fn ? ` · ${e.fn}` : '');
      else if (e.fi && e.fi !== prevFocus) text = `${OPENED[e.ft] || 'Opened'} ${e.fn || e.fi}`;
      else if (e.fi) text = `Back on ${e.fn || e.fi}`;
      else text = `On ${e.vl || PAGE_NAMES[e.p] || e.v || e.p}`;
      last = { kind: idle ? 'idle' : e.fi ? 'open' : 'screen', key, t: e.t, end: e.e || e.t, ms: (e.a || 0) + (e.i || 0), fi: e.fi || null, text, ft: e.ft, fn: e.fn };
      out.push(last);
      continue;
    }
    if (e.k === 'c') {
      // A Call/WhatsApp tap is said once, by the action that came with it.
      if ((e.x === 'tel' || e.x === 'wa') && ev.some(o => o.k === 'e' && (o.a === 'call' || o.a === 'wa') && Math.abs(o.t - e.t) < 3000)) continue;
      // A tap on a lead's row followed at once by that lead opening: the opening says it.
      const nxt = ev.slice(i + 1, i + 4).find(o => o.k === 's' && o.fi);
      if (nxt && nxt.t - e.t < 3000 && nxt.fn && String(e.l || '').startsWith(nxt.fn)) continue;
      const on = e.fn ? ` · ${e.fn}` : '';
      const text = e.x === 'pick' ? `Picked ${e.l}` : e.x === 'key' ? `Pressed Enter — ${String(e.l).replace(/ \(Enter\)$/, '')}`
        : e.x === 'copy' ? `${e.l}${on}` : e.x === 'nav' ? `Menu → ${e.l}` : e.x === 'tab' ? `Opened tab “${e.l}”${on}` : `Clicked “${e.l}”${on}`;
      out.push({ t: e.t, kind: 'tap', text });
      continue;
    }
    if (e.k === 'e') { const a = actionLine(e); out.push({ t: e.t, kind: 'action', touch: isTouch(e.a), a: e.a, text: a.text, detail: a.detail || '' }); }
  }
  return out.map(({ key, end, ...r }) => (r.ms != null ? { ...r, ms: r.ms } : r));
}

// ── The day as a story, for the person view ──
// Consecutive stretches on the same screen (the tracker splits them every few minutes) are joined;
// a run of taps on one screen is one line with the labels.
export function timelineOf(events = []) {
  const ev = events.filter(Boolean).slice().sort((a, b) => a.t - b.t);
  const rows = [];
  let last = null;
  for (const e of ev) {
    if (e.k === 's') {
      const key = `${e.p}/${e.v || ''}|${e.ft || ''}:${e.fi || ''}|${e.a ? 'a' : 'i'}`;
      if (last && last.kind === 'screen' && last.key === key && e.t - last.end < 90000) { last.end = Math.max(last.end, e.e); last.a += e.a || 0; last.i += e.i || 0; continue; }
      last = { kind: 'screen', key, t: e.t, end: e.e, a: e.a || 0, i: e.i || 0, p: e.p, v: e.v, label: e.vl || e.v || e.p, ft: e.ft, fi: e.fi, fn: e.fn, idle: !e.a, cat: catOf(e.p, e.v, e.ft) };
      rows.push(last);
    } else if (e.k === 'c') {
      if (last && last.kind === 'clicks' && last.p === e.p && last.v === e.v && e.t - last.end < 5 * 60000) { last.labels.push(e.l); last.end = e.t; continue; }
      last = { kind: 'clicks', t: e.t, end: e.t, p: e.p, v: e.v, labels: [e.l] };
      rows.push(last);
    } else if (e.k === 'e') {
      last = { kind: 'action', t: e.t, a: e.a, text: actionWords(e.a), x: e.x || '', fn: e.fn || '', ft: e.ft, touch: isTouch(e.a) };
      rows.push(last);
    } else if (e.k === 'p') {
      last = { kind: 'page', t: e.t, p: e.p, d: e.d };
      rows.push(last);
    }
  }
  return rows;
}

// The plain words of a click run: "Save · Filter · Save" → "Save ×2 · Filter"
export function clickWords(labels, max = 6) {
  const m = new Map();
  for (const l of labels) m.set(l, (m.get(l) || 0) + 1);
  const parts = [...m.entries()].map(([l, n]) => n > 1 ? `${l} ×${n}` : l);
  return parts.length > max ? parts.slice(0, max).join(' · ') + ` · +${parts.length - max} more` : parts.join(' · ');
}

export const pct = x => `${Math.round((Number(x) || 0) * 100)}%`;
export const docIdOf = (tenantId, uid, day) => `${tenantId}__${uid}__${day}`;
