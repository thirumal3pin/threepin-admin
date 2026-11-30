// ═══════ TEAM ACTIVITY — server side ═══════
//
//   POST /api/activity   (vercel.json rewrites it to bot-test-message?op=activity: the Hobby plan
//                        allows 12 functions and all 12 are taken)
//   body { action, ... }, Authorization: Bearer <Firebase ID token>
//
// Actions — anyone signed in (staff, admins, agents): the pages' tracker
//   log      { ev: [events] } → appended to that person's day(s); one write per day touched.
//            Answers { off: true } when tracking is switched off, and the tracker stops.
// Actions — the activity viewers only (ACTIVITY_VIEWERS, default thirumal@threepin.in)
//   board    { day } → everyone on the team: their day added up (activity-core.js analyseDay), with
//            attendance and their follow-ups / site visits of that day; the team side by side;
//            enquiries by hour against people working by hour
//   person   { uid, day } → one person's day in full: the analysis, the timeline, leads worked
//   week     { day } → the 7 days ending that day, per person: hours, touches, use of time
//   settings { off? } → read, or switch tracking off / on for the whole team
//
// Records (the database rules never open them to a browser — default deny):
//   activity/{tenant}__{uid}__{day}   { tenantId, uid, email, role, day, ev: [events], n, updatedAt }
//   activityConfig/{tenant}           { off, updatedBy, updatedAt }
//   activitySnap/{tenant}__{day}      each person's follow-ups due as they stood at 9 am (takeSnapshot)
//
// Firestore budget (free plan): a log is one write per day it touches, and no read (the off switch
// is read at most every 10 minutes per server instance). The board is one read per person who
// worked + one per attendance record + the lead views (cached 10 minutes); a person is 2–3 reads;
// a week is about 14 reads per person.
import { getAuth } from 'firebase-admin/auth';
import { FieldValue } from 'firebase-admin/firestore';
import { getDb, verifyCrmUser } from './_bot-shared.js';
import { readLeads } from './_lead-views.js';
import { stageKindOf } from '../crm-assets/pipeline.js';
import { relabel } from './_usage.js';
import {
  cleanEvent, analyseDay, teamOf, timelineOf, logLines, talkingPoints, speedOf, summariseSpeed, isTouch, isStaff, median, istHours,
  dayOf, hourOf, DEFAULT_VIEWERS, MAX_EVENTS_PER_POST, docIdOf,
} from '../shared-assets/activity-core.js';
import { addDays, isDay, isTracked, docId as attendanceId } from '../shared-assets/attendance-core.js';

const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
const lc = s => String(s || '').trim().toLowerCase();
const COL = 'activity', CFG = 'activityConfig', SNAP = 'activitySnap';
const IST = 5.5 * 3600000, DAY = 86400000;
const dayStart = day => { const [y, m, d] = day.split('-').map(Number); return Date.UTC(y, m - 1, d) - IST; };

export const viewersOf = () => (process.env.ACTIVITY_VIEWERS ? process.env.ACTIVITY_VIEWERS.split(',').map(lc).filter(Boolean) : DEFAULT_VIEWERS);
export const isViewer = user => !!user && user.email_verified !== false && viewersOf().includes(lc(user.email));

// ── who is who (the tests hand in their own team) ──
let teamSource = null;
export const __setTeamSource = f => { teamSource = f; };
async function teamUsers(tenantId) {
  const all = [];
  if (teamSource) all.push(...await teamSource());
  else {
    const auth = getAuth();
    let token;
    do { const page = await auth.listUsers(1000, token); all.push(...page.users); token = page.pageToken; } while (token);
  }
  return all.filter(u => (u.customClaims || {}).tenantId === tenantId && u.email && !u.disabled);
}
const roleOf = u => (u.customClaims || {}).role || 'staff';
const nameOf = u => u.displayName || (() => { const n = lc(u.email).split('@')[0]; return n ? n[0].toUpperCase() + n.slice(1) : u.email; })();

// ── the off switch (cached: the log path must not read on every send) ──
const cfgCache = new Map();
async function loadConfig(db, tenantId, fresh = false) {
  const c = cfgCache.get(tenantId);
  if (!fresh && c && Date.now() - c.at < 10 * 60000) return c.v;
  const s = await db.collection(CFG).doc(tenantId).get();
  const v = s.exists ? s.data() : {};
  cfgCache.set(tenantId, { at: Date.now(), v });
  return v;
}
const isOff = cfg => process.env.ACTIVITY_DISABLED === '1' || !!(cfg && cfg.off);

// ── log ──
async function log(db, user, body) {
  const cfg = await loadConfig(db, user.tenantId);
  if (isOff(cfg)) return json({ ok: true, off: true });
  // When tracking started (once): enquiries from before it have no recorded work, so speed to lead
  // leaves them out.
  if (!cfg.startedAt) {
    cfg.startedAt = Date.now();
    await db.collection(CFG).doc(user.tenantId).set({ startedAt: cfg.startedAt }, { merge: true }).catch(() => {});
  }
  const now = Date.now();
  const raw = Array.isArray(body.ev) ? body.ev.slice(0, MAX_EVENTS_PER_POST) : [];
  const byDay = new Map();
  for (const e of raw) {
    const c = cleanEvent(e, now);
    if (!c) continue;
    const d = dayOf(c.t);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(c);
  }
  if (!byDay.size) return json({ ok: true, saved: 0 });
  const batch = db.batch();
  let saved = 0;
  for (const [day, list] of byDay) {
    // arrayUnion drops an element equal to one already there: the same event sent twice is kept once.
    batch.set(db.collection(COL).doc(docIdOf(user.tenantId, user.uid, day)), {
      tenantId: user.tenantId, uid: user.uid, email: lc(user.email), role: user.role || 'staff', day,
      ev: FieldValue.arrayUnion(...list), n: FieldValue.increment(list.length), updatedAt: now,
    }, { merge: true });
    saved += list.length;
  }
  try { await batch.commit(); }
  catch (e) {
    // A day's record is capped at 1 MB. A very heavy day can reach it: say so, and the tracker stops
    // sending taps for the day (screens and actions are small and keep going into the next send).
    if (e && (e.code === 3 || /exceeds the maximum|too large|INVALID_ARGUMENT/i.test(String(e.message || '')))) {
      console.error('activity: day record full for', lc(user.email), String(e.message || e).slice(0, 200));
      return json({ ok: true, saved: 0, full: true });
    }
    throw e;
  }
  return json({ ok: true, saved });
}

// ── the leads (from the lead views, cached 10 minutes) ──
const leadCache = new Map();
async function leadsOf(db, tenantId) {
  const c = leadCache.get(tenantId);
  if (c && Date.now() - c.at < 10 * 60000) return c.v;
  const [leads, stagesSnap] = await Promise.all([readLeads(db, tenantId), db.collection('pipelines').doc(tenantId).get()]);
  const stages = (stagesSnap.exists && stagesSnap.data().stages) || [];
  const v = { leads, stages };
  leadCache.set(tenantId, { at: Date.now(), v });
  return v;
}
const NO_LEADS = { leads: [], stages: [] };
const closedOf = stages => l => ['won', 'lost'].includes(stageKindOf((stages || []).find(s => s.id === l.stageId) || null));

// ── the 9 am follow-up list ──
// Taken by the morning job (api/followup-digest.js) — each person's follow-ups due that day and how
// many are overdue, as they stood at 9 am. Without it, a past day could only be judged on the leads as
// they are NOW, where a follow-up already re-scheduled no longer shows as due that day.
//   activitySnap/{tenant}__{day}  { tenantId, day, at, late, people: { email: { due: [ids], overdue, open } } }
export function snapshotOf({ leads, stages }, day) {
  const from = dayStart(day), to = from + DAY, closed = closedOf(stages), people = {};
  for (const l of leads) {
    const me = lc(l.assignedAgent);
    if (!me || closed(l)) continue;
    const p = people[me] || (people[me] = { due: [], overdue: 0, open: 0 });
    p.open++;
    const f = Number(l.followUpAt) || 0;
    if (f >= from && f < to) p.due.push(String(l.id));
    else if (f > 0 && f < from) p.overdue++;
  }
  return people;
}
export async function takeSnapshot(db, tenantId, day = dayOf(), { late = false, ifMissing = false } = {}) {
  if (ifMissing && (await db.collection(SNAP).doc(`${tenantId}__${day}`).get()).exists) return null;
  const L = await leadsOf(db, tenantId);
  const doc = { tenantId, day, at: Date.now(), late, people: snapshotOf(L, day) };
  await db.collection(SNAP).doc(`${tenantId}__${day}`).set(doc);
  return doc;
}
async function snapsOf(db, tenantId, days) {
  const snaps = await db.getAll(...days.map(d => db.collection(SNAP).doc(`${tenantId}__${d}`)));
  return new Map(snaps.filter(s => s.exists).map(s => [s.data().day, s.data()]));
}

export function dueFor(email, L, day, snap) {
  const { leads, stages } = L;
  const from = dayStart(day), to = from + DAY;
  const me = lc(email), closed = closedOf(stages);
  const mine = leads.filter(l => lc(l.assignedAgent) === me && !closed(l));
  const visitsToday = leads.filter(l => {
    const at = Number(l.siteVisitAt) || 0;
    if (at < from || at >= to || l.siteVisitStatus === 'cancelled') return false;
    const agents = Array.isArray(l.siteVisitAgents) ? l.siteVisitAgents.map(lc) : [];
    return agents.includes(me) || (!agents.length && lc(l.assignedAgent) === me);
  }).map(l => ({ id: l.id, name: l.name || '', at: Number(l.siteVisitAt), status: l.siteVisitStatus || 'scheduled', property: l.siteVisitProperty || '' }))
    .sort((a, b) => a.at - b.at);
  const sp = snap && snap.people ? snap.people[me] || { due: [], overdue: 0, open: 0 } : null;
  return {
    followupsDue: sp ? sp.due.length : mine.filter(l => { const f = Number(l.followUpAt) || 0; return f >= from && f < to; }).length,
    dueIds: sp ? sp.due : null,
    followupsOverdue: sp ? sp.overdue : mine.filter(l => { const f = Number(l.followUpAt) || 0; return f > 0 && f < from; }).length,
    snapshot: !!sp, snapshotLate: !!(snap && snap.late),
    newAssigned: mine.filter(l => { const c = Number(l.createdAt) || 0; return c >= from && c < to; }).length,
    myOpenLeads: sp ? sp.open : mine.length,
    visitsToday,
  };
}

// ── speed to lead: the first touch on each new enquiry, by anyone ──
function firstTouches(docsList, users) {
  const emailOf = new Map(users.map(u => [u.uid, lc(u.email)]));
  const first = new Map();
  for (const docs of docsList) for (const [uid, d] of docs) for (const e of (d.ev || [])) {
    if (e.k !== 'e' || e.ft !== 'lead' || !e.fi || !isTouch(e.a)) continue;
    const f = first.get(e.fi);
    if (!f || e.t < f.t) first.set(e.fi, { t: e.t, by: emailOf.get(uid) || '' });
  }
  return first;
}
// docsList: the day's records and the following days' (a lead answered next morning is not "never").
// Leads that came in before tracking started are left out — nobody's work on them was recorded.
function speedFor(L, day, docsList, users, now, startedAt = 0) {
  const from = dayStart(day), to = from + DAY;
  const fresh = L.leads.filter(l => { const c = Number(l.createdAt) || 0; return c >= from && c < to && c >= (startedAt || 0); })
    .map(l => ({ id: String(l.id), name: l.name || '', createdAt: Number(l.createdAt), owner: lc(l.assignedAgent) }));
  const all = speedOf(fresh, firstTouches(docsList, users), from, now);
  const byOwner = new Map();
  for (const r of all.rows) { if (!byOwner.has(r.owner)) byOwner.set(r.owner, []); byOwner.get(r.owner).push(r); }
  return { all, of: email => summariseSpeed(byOwner.get(lc(email)) || []) };
}
const leadsByHour = (L, days) => {
  const out = {};
  for (const day of days) {
    const from = dayStart(day), to = from + DAY;
    for (const l of L.leads) { const c = Number(l.createdAt) || 0; if (c >= from && c < to) { const h = hourOf(c); out[h] = (out[h] || 0) + 1; } }
  }
  return out;
};

async function dayDocs(db, tenantId, day) {
  const q = await db.collection(COL).where('tenantId', '==', tenantId).where('day', '==', day).get();
  return new Map(q.docs.map(d => [d.data().uid, d.data()]));
}
async function attendanceOf(db, tenantId, uids, day) {
  if (!uids.length) return new Map();
  const snaps = await db.getAll(...uids.map(u => db.collection('attendance').doc(attendanceId(tenantId, u, day))));
  return new Map(snaps.filter(s => s.exists).map(s => [s.data().uid || s.id.split('__')[1], s.data()]));
}
const att = a => a ? { firstIn: a.firstIn || null, lastOut: a.lastOut || null, workedMs: a.workedMs || 0, open: !!a.open, openSince: a.openSince || null, sessions: a.sessions || [] } : null;
async function attendanceCfg(db, tenantId) {
  const s = await db.collection('attendanceConfig').doc(tenantId).get().catch(() => null);
  return s && s.exists ? s.data() : {};
}

// The board's summary of one person: everything but the long lists.
const brief = R => ({
  events: R.events, clicks: R.clicks, firstAt: R.firstAt, lastAt: R.lastAt, spanMs: R.spanMs, activeMs: R.activeMs, idleMs: R.idleMs,
  callMs: R.callMs, visitMs: R.visitMs, awayMs: R.awayMs, workMs: R.workMs, accountedMs: R.accountedMs, value: R.value, cats: R.cats, k: R.k, touches: R.touches,
  touchesPerHour: R.touchesPerHour, tphBase: R.tphBase, utilisation: R.utilisation, utilBase: R.utilBase, avgLeadMs: R.avgLeadMs, startLagMs: R.startLagMs,
  firstTouchAt: R.firstTouchAt, attendance: R.attendance, attendanceKept: R.attendanceKept, due: R.due && { ...R.due, dueIds: undefined },
  speed: R.speed && { ...R.speed, rows: undefined }, flags: R.flags, devices: R.devices, callsOnLeads: R.callsOnLeads, callsNoted: R.callsNoted,
});

// Everyone's day, analysed twice: once alone, then against the team's middles.
async function teamDay(db, tenantId, day, { users, L, cfgAtt, now, viewers, docs: given, later = [], startedAt = 0 }) {
  const [docs, atts, snapMap] = await Promise.all([given ? Promise.resolve(given) : dayDocs(db, tenantId, day), attendanceOf(db, tenantId, users.map(u => u.uid), day), snapsOf(db, tenantId, [day])]);
  const snap = snapMap.get(day) || null;
  const speed = speedFor(L, day, [docs, ...later], users, now, startedAt);
  const base = users.map(u => {
    const ctx = { attendance: att(atts.get(u.uid)), attendanceKept: isTracked(cfgAtt, u.email, roleOf(u) === 'staff' ? 'none' : roleOf(u)),
      due: dueFor(u.email, L, day, snap), speed: speed.of(u.email), now, day };
    return { uid: u.uid, email: lc(u.email), name: nameOf(u), role: roleOf(u), viewer: viewers.includes(lc(u.email)), ctx, ev: docs.has(u.uid) ? docs.get(u.uid).ev || [] : [] };
  });
  const first = base.map(p => ({ ...p, R: analyseDay(p.ev, p.ctx) }));
  const team = teamOf(first, { speed: { ...speed.all, rows: undefined } });
  const people = base.map(p => ({ ...p, R: analyseDay(p.ev, { ...p.ctx, team }) }));
  return { people, team, speed, snap, atts };
}

async function board(db, user, body) {
  const day = isDay(body.day) ? body.day : dayOf();
  const now = Date.now();
  const [users, L, cfg, cfgAtt] = await Promise.all([teamUsers(user.tenantId), leadsOf(db, user.tenantId).catch(() => NO_LEADS), loadConfig(db, user.tenantId, true), attendanceCfg(db, user.tenantId)]);
  // Today with no 9 am list yet (the morning job missed it, or it is before 9): take it now, marked late.
  if (day === dayOf(now) && istHours(now) >= 9) {
    const have = await db.collection(SNAP).doc(`${user.tenantId}__${day}`).get();
    if (!have.exists) await takeSnapshot(db, user.tenantId, day, { late: true }).catch(e => console.error('activity snapshot', e));
  }
  const later = day < dayOf(now) ? [await dayDocs(db, user.tenantId, addDays(day, 1))] : [];
  const D = await teamDay(db, user.tenantId, day, { users, L, cfgAtt, now, viewers: viewersOf(), later, startedAt: cfg.startedAt || 0 });
  return json({ ok: true, day, now, off: isOff(cfg), team: D.team, snapshot: D.snap ? { at: D.snap.at, late: !!D.snap.late } : null,
    people: D.people.map(p => ({ uid: p.uid, email: p.email, name: p.name, role: p.role, viewer: p.viewer, R: brief(p.R) })) });
}

async function person(db, user, body) {
  const day = isDay(body.day) ? body.day : dayOf();
  const uid = String(body.uid || '');
  if (!uid) return json({ ok: false, error: 'Whose day?' }, 400);
  const now = Date.now();
  const [users, L, cfgAtt, cfg] = await Promise.all([teamUsers(user.tenantId), leadsOf(db, user.tenantId).catch(() => NO_LEADS), attendanceCfg(db, user.tenantId), loadConfig(db, user.tenantId)]);
  const u = users.find(x => x.uid === uid);
  if (!u) return json({ ok: false, error: 'No such person on this team' }, 404);
  // This day plus the 7 before it (their own usual, and patterns for the coaching chat).
  const days = Array.from({ length: 8 }, (_, i) => addDays(day, i - 7));
  const [snaps, atts, snapMap, dayDocsMap] = await Promise.all([
    db.getAll(...days.map(d => db.collection(COL).doc(docIdOf(user.tenantId, uid, d)))),
    Promise.all(days.map(d => attendanceOf(db, user.tenantId, [uid], d))),
    snapsOf(db, user.tenantId, days),
    dayDocs(db, user.tenantId, day),
  ]);
  const evOf = i => (snaps[i].exists && snaps[i].data().tenantId === user.tenantId ? snaps[i].data().ev || [] : []);
  const kept = isTracked(cfgAtt, u.email, roleOf(u) === 'staff' ? 'none' : roleOf(u));
  const team = body.team && typeof body.team === 'object' ? { touchesPerHour: Number(body.team.touchesPerHour) || 0, accounted: Number(body.team.accounted) || 0 } : null;
  const nextDocs = day < dayOf(now) ? await dayDocs(db, user.tenantId, addDays(day, 1)) : new Map();
  const speed = speedFor(L, day, [dayDocsMap, nextDocs], users, now, cfg.startedAt || 0);
  const hist = days.slice(0, 7).map((d, i) => {
    const r = analyseDay(evOf(i), { attendance: att(atts[i].get(uid)), attendanceKept: kept, due: dueFor(u.email, L, d, snapMap.get(d)), now, day: d });
    return { day: d, events: r.events, touches: r.touches, accountedMs: r.accountedMs, utilisation: r.utilBase === 'attendance' ? r.utilisation : null,
      workedMs: r.attendance ? r.attendance.workedMs : 0, flags: r.flags.map(f => ({ lvl: f.lvl, title: f.title })), firstAt: r.firstAt };
  }).filter(h => h.events || h.workedMs);
  const R = analyseDay(evOf(7), { attendance: att(atts[7].get(uid)), attendanceKept: kept, due: dueFor(u.email, L, day, snapMap.get(day)), speed: speed.of(u.email), now, day, team });
  const avg = f => { const xs = hist.map(f).filter(x => x != null); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null; };
  const usual = { days: hist.length, touches: avg(h => h.touches), accountedMs: avg(h => h.accountedMs), utilisation: avg(h => h.utilisation), workedMs: avg(h => h.workedMs || null) };
  return json({ ok: true, day, now, person: { uid, email: lc(u.email), name: nameOf(u), role: roleOf(u), viewer: viewersOf().includes(lc(u.email)) },
    R, timeline: timelineOf(evOf(7)), log: logLines(evOf(7)), usual, talk: talkingPoints(R, hist), hist: hist.map(h => ({ day: h.day, touches: h.touches, accountedMs: h.accountedMs })) });
}

async function week(db, user, body) {
  const end = isDay(body.day) ? body.day : addDays(dayOf(), -1);
  const days = Array.from({ length: 7 }, (_, i) => addDays(end, i - 6));
  const now = Date.now();
  const [users, L, cfgAtt, cfg] = await Promise.all([teamUsers(user.tenantId), leadsOf(db, user.tenantId).catch(() => NO_LEADS), attendanceCfg(db, user.tenantId), loadConfig(db, user.tenantId)]);
  const viewers = viewersOf();
  // Every day's records first, so each day's speed to lead can find first touches on later days.
  const after = addDays(end, 1);
  const allDocs = await Promise.all(days.concat(after <= dayOf(now) ? [after] : []).map(d => dayDocs(db, user.tenantId, d)));
  const perDay = [];
  for (let i = 0; i < days.length; i++) perDay.push({ d: days[i], ...(await teamDay(db, user.tenantId, days[i], { users, L, cfgAtt, now, viewers, docs: allDocs[i], later: allDocs.slice(i + 1), startedAt: cfg.startedAt || 0 })) });
  const people = users.map(u => {
    const rows = perDay.map(({ d, people: ps }) => {
      const p = ps.find(x => x.uid === u.uid), R = p.R;
      return { day: d, events: R.events, accountedMs: R.accountedMs, workMs: R.workMs, touches: R.touches, touchesPerHour: R.touchesPerHour,
        utilisation: R.utilBase === 'attendance' ? R.utilisation : null, workedMs: R.attendance ? R.attendance.workedMs : 0,
        firstAt: R.firstAt, overdue: R.due ? R.due.followupsOverdue : null, overdueKnown: !!(R.due && R.due.snapshot),
        leadsOpened: R.k.allOpened, leadsUpdated: R.k.allUpdated,
        due: R.due ? R.due.followupsDue : 0, dueHandled: R.k.dueHandled, speed: R.speed && R.speed.newLeads ? { n: R.speed.newLeads, m: R.speed.rows.some(r => r.waitMs != null) ? R.speed.medianMs : null, u: R.speed.untouched, f: R.speed.touched15 } : null,
        flags: R.flags.filter(f => f.lvl !== 'good').map(f => f.title) };
    });
    const present = rows.filter(r => r.events || r.workedMs);
    const sum = f => rows.reduce((s, r) => s + (f(r) || 0), 0);
    const counts = new Map();
    rows.forEach(r => r.flags.forEach(t => counts.set(t, (counts.get(t) || 0) + 1)));
    const sp = rows.filter(r => r.speed);
    const due = sum(r => r.due), handled = rows.filter(r => r.dueHandled != null).reduce((s, r) => s + r.dueHandled, 0);
    const known = rows.filter(r => r.dueHandled != null);
    return {
      uid: u.uid, email: lc(u.email), name: nameOf(u), role: roleOf(u), viewer: viewers.includes(lc(u.email)), days: rows,
      present: present.length,
      avgWorkedMs: present.length ? sum(r => r.workedMs) / present.length : 0,
      avgAccountedMs: present.length ? sum(r => r.accountedMs) / present.length : 0,
      accounted: median(present.filter(r => r.utilisation != null && r.workedMs >= 2 * 3600000).map(r => Math.min(1, r.utilisation))),
      touchesPerDay: present.length ? sum(r => r.touches) / present.length : 0,
      leadsPerDay: present.length ? sum(r => r.leadsUpdated) / present.length : 0,
      speed: sp.length ? { n: sp.reduce((s, r) => s + r.speed.n, 0), u: sp.reduce((s, r) => s + r.speed.u, 0), f: sp.reduce((s, r) => s + r.speed.f, 0), m: sp.some(r => r.speed.m != null) ? median(sp.filter(r => r.speed.m != null).map(r => r.speed.m)) : null } : null,
      followups: known.length ? { due: known.reduce((s, r) => s + r.due, 0), handled } : (due ? { due, handled: null } : null),
      overdue: rows.filter(r => r.overdueKnown).map(r => r.overdue),
      recurring: [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([title, n]) => ({ title, n })),
    };
  });
  const staff = people.filter(isStaff);
  const team = { touchesPerDay: median(staff.filter(p => p.present).map(p => p.touchesPerDay)), accounted: median(staff.filter(p => p.accounted).map(p => p.accounted)) };
  // Staff planning: enquiries by hour across the 7 days, against how many people were SIGNED IN in
  // each hour on an average day (attendance), not who happened to be in the app.
  const enq = leadsByHour(L, days), signed = {};
  for (const { d, atts } of perDay) {
    const from = dayStart(d);
    for (let h = 0; h < 24; h++) {
      const a = from + h * 3600000, b = a + 3600000;
      let n = 0;
      for (const [, rec] of atts) if ((rec.sessions || []).some(s => s.in < b && (s.out || (d === dayOf(now) ? now : s.in)) > a + 15 * 60000)) n++;
      signed[h] = (signed[h] || 0) + n / days.length;
    }
  }
  const total = Object.values(enq).reduce((s, n) => s + n, 0);
  const uncovered = Object.entries(enq).filter(([h]) => (signed[h] || 0) < 0.5).reduce((s, [, n]) => s + n, 0);
  return json({ ok: true, days, people, team, coverage: { enq, signed, total, uncovered } });
}

// Everyone's activity log for a day: one line per thing done, each with who did it, in time order.
async function feed(db, user, body) {
  const day = isDay(body.day) ? body.day : dayOf();
  const [users, docs] = await Promise.all([teamUsers(user.tenantId), dayDocs(db, user.tenantId, day)]);
  const viewers = viewersOf();
  const lines = [];
  for (const u of users) {
    const d = docs.get(u.uid);
    if (!d) continue;
    for (const l of logLines(d.ev || [])) lines.push({ ...l, uid: u.uid, who: nameOf(u) });
  }
  lines.sort((a, b) => a.t - b.t);
  const cap = 6000;
  return json({ ok: true, day, now: Date.now(), people: users.map(u => ({ uid: u.uid, name: nameOf(u), role: roleOf(u), viewer: viewers.includes(lc(u.email)) })),
    lines: lines.length > cap ? lines.slice(-cap) : lines, cut: lines.length > cap ? lines.length - cap : 0 });
}

async function settings(db, user, body) {
  if (typeof body.off === 'boolean') {
    await db.collection(CFG).doc(user.tenantId).set({ off: body.off, updatedBy: lc(user.email), updatedAt: Date.now() }, { merge: true });
    cfgCache.delete(user.tenantId);
  }
  const cfg = await loadConfig(db, user.tenantId, true);
  return json({ ok: true, off: isOff(cfg), envOff: process.env.ACTIVITY_DISABLED === '1', viewers: viewersOf() });
}

const VIEWER = { board: 1, person: 1, week: 1, feed: 1, settings: 1 };

export async function activityPost(request) {
  if (request.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405);
  const user = await verifyCrmUser(request, { allowAgent: true });
  if (!user || !user.tenantId || !user.email) return json({ ok: false, error: 'Sign in again' }, 401);
  let body = {};
  try { body = await request.json(); } catch (e) { body = {}; }
  return activityAct(user, body);
}

export async function activityAct(user, body = {}) {
  const db = getDb();
  const action = String(body.action || '');
  relabel('activity:' + action);
  try {
    if (action === 'log') return await log(db, user, body);
    if (VIEWER[action]) {
      if (!isViewer(user)) return json({ ok: false, error: 'Only Thirumal can see team activity' }, 403);
      if (action === 'board') return await board(db, user, body);
      if (action === 'person') return await person(db, user, body);
      if (action === 'week') return await week(db, user, body);
      if (action === 'feed') return await feed(db, user, body);
      if (action === 'settings') return await settings(db, user, body);
    }
    return json({ ok: false, error: 'Unknown action' }, 400);
  } catch (e) {
    console.error('activity', action, e);
    return json({ ok: false, error: 'Something went wrong — try again' }, 500);
  }
}
