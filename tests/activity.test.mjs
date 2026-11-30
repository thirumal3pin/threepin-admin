// activity-core.js: what an event is, and what a day of them adds up to. node tests/activity.test.mjs
import assert from 'node:assert/strict';
import * as C from '../shared-assets/activity-core.js';

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error('FAIL ' + name); throw e; } };
const MIN = 60000, H = 3600000;
// 10:00 am India on 25 Nov 2026 = 04:30 UTC.
const at = (h, m = 0) => Date.UTC(2026, 10, 25, h - 5, m - 30);

t('cleaning what a browser sends', () => {
  const now = at(18);
  assert.equal(C.cleanEvent(null, now), null);
  assert.equal(C.cleanEvent({ k: 'x', t: now }, now), null, 'unknown kind');
  assert.equal(C.cleanEvent({ k: 'c', t: now - 4 * 86400000, l: 'Save' }, now), null, 'older than 3 days');
  assert.equal(C.cleanEvent({ k: 'c', t: now + H, l: 'Save' }, now), null, 'from the future');
  const c = C.cleanEvent({ k: 'c', t: now, p: 'crm', v: 'kanban', l: 'x'.repeat(200), evil: 1 }, now);
  assert.equal(c.l.length, 50); assert.equal(c.evil, undefined);
  const s = C.cleanEvent({ k: 's', t: now - 10 * MIN, e: now, a: 20 * MIN, i: 5 * MIN, p: 'crm' }, now);
  assert.equal(s.a, 10 * MIN, 'active cannot exceed the stretch');
  assert.equal(s.i, 0, 'nor can active + idle');
  assert.equal(C.cleanEvent({ k: 'e', t: now }, now), null, 'an action needs a name');
  assert.equal(C.cleanEvent({ k: 'e', t: now, a: 'note<script>' }, now).a, 'notescript');
});

t('kinds of work', () => {
  assert.equal(C.catOf('crm', 'kanban'), 'Leads');
  assert.equal(C.catOf('crm', 'meta-leads'), 'Ad leads');
  assert.equal(C.catOf('crm', 'cmp-new'), 'Campaigns');
  assert.equal(C.catOf('property', 'all'), 'Properties');
  assert.equal(C.catOf('crm', 'kanban', 'property'), 'Properties', 'what is open wins');
  assert.equal(C.valueOf({ p: 'crm', v: 'kanban', ft: 'lead' }), 'customer');
  assert.equal(C.valueOf({ p: 'crm', v: 'kanban' }), 'support');
  assert.equal(C.valueOf({ p: 'team', v: 'team' }), 'admin');
  assert.equal(C.valueOf({ p: 'crm', v: 'ml-setup' }), 'admin');
});

// A realistic morning: signs in 9:30, starts 10:00 on the board, opens a lead, calls (away 8 min),
// writes a note, idles 20 minutes, comes back for ad leads, leaves for 40 minutes, a last lead.
const day = [
  { k: 'p', t: at(10), p: 'crm', d: 'phone' },
  { k: 's', t: at(10), e: at(10, 5), p: 'crm', v: 'kanban', vl: 'CRM · Board', a: 5 * MIN, i: 0 },
  { k: 'c', t: at(10, 5), p: 'crm', v: 'kanban', l: 'Ravi Kumar' },
  { k: 's', t: at(10, 5), e: at(10, 9), p: 'crm', v: 'kanban', vl: 'CRM · Board', ft: 'lead', fi: 'L1', fn: 'Ravi Kumar', a: 4 * MIN, i: 0 },
  { k: 'c', t: at(10, 9), p: 'crm', v: 'kanban', l: 'Call', x: 'tel' },
  { k: 'e', t: at(10, 9), a: 'call', ft: 'lead', fi: 'L1', fn: 'Ravi Kumar' },
  // away 10:09 → 10:17 (the call)
  { k: 's', t: at(10, 17), e: at(10, 20), p: 'crm', v: 'kanban', ft: 'lead', fi: 'L1', fn: 'Ravi Kumar', a: 3 * MIN, i: 0 },
  { k: 'e', t: at(10, 19), a: 'note', ft: 'lead', fi: 'L1', fn: 'Ravi Kumar', x: 'Wants 3 BHK' },
  { k: 'e', t: at(10, 20), a: 'h:followup', ft: 'lead', fi: 'L1', fn: 'Ravi Kumar', x: 'Next follow-up set for tomorrow' },
  { k: 's', t: at(10, 20), e: at(10, 40), p: 'crm', v: 'kanban', ft: 'lead', fi: 'L1', fn: 'Ravi Kumar', a: 0, i: 20 * MIN },
  { k: 's', t: at(10, 40), e: at(10, 55), p: 'crm', v: 'meta-leads', vl: 'Meta Ads Leads · Leads', a: 15 * MIN, i: 0 },
  { k: 'e', t: at(10, 50), a: 'ad-work', ft: 'ad', fi: 'p1', fn: 'Asha', x: 'note, rating' },
  { k: 'e', t: at(10, 52), a: 'ad-assign', ft: 'ad', fi: 'p2', fn: 'Babu', x: 'assigned' },
  // away 10:55 → 11:35 (40 min, no call before it)
  { k: 's', t: at(11, 35), e: at(11, 40), p: 'crm', v: 'list', ft: 'lead', fi: 'L2', fn: 'Meena', a: 5 * MIN, i: 0 },
];
const att = { firstIn: at(9, 30), lastOut: at(12), workedMs: 2.5 * H, open: false };

t('a day added up', () => {
  const R = C.analyseDay(day, { attendance: att, due: { followupsDue: 3, followupsOverdue: 6, visitsToday: [] }, now: at(18), day: '2026-11-25' });
  assert.equal(R.firstAt, at(10)); assert.equal(R.lastAt, at(11, 40));
  assert.equal(R.activeMs, 32 * MIN, '5 + 4 + 3 + 15 + 5');
  assert.equal(R.callMs, 17 * MIN, 'the 20 minutes after the Call tap that were not active: 8 away + 9 idle');
  assert.equal(R.idleMs, 11 * MIN, 'the rest of the idle stretch');
  assert.equal(R.awayMs, 40 * MIN, 'the 40 minutes with no call before it');
  assert.equal(R.accountedMs, 49 * MIN);
  assert.equal(R.value.customer, 4 * MIN + 3 * MIN + 15 * MIN + 5 * MIN, 'lead open + ad leads sheet');
  assert.equal(R.value.support, 5 * MIN);
  assert.equal(R.touches, 4, 'call, note, follow-up, ad lead worked — assigning is not a touch');
  assert.equal(R.k.leadsOpened, 2); assert.equal(R.k.leadsActed, 1);
  assert.equal(R.k.adWorked, 1, 'only the one actually worked');
  assert.equal(R.k.calls, 1); assert.equal(R.k.notes, 1); assert.equal(R.k.followupsSet, 1);
  assert.equal(R.leads[0].name, 'Ravi Kumar'); assert.equal(R.leads[0].opens, 1, 'one open across the split stretches');
  assert.equal(R.leads[0].ms, 7 * MIN, 'time on a lead is active time; idle is kept apart');
  assert.equal(R.leads[1].acted, false);
  assert.ok(Math.abs(R.utilisation - 49 / 150) < 1e-9, 'accounted ÷ signed-in time');
  assert.ok(Math.abs(R.touchesPerHour - 4 / 2.5) < 1e-9, 'touches per SIGNED-IN hour');
  assert.equal(R.firstTouchAt, at(10, 9)); assert.equal(R.startLagMs, 39 * MIN);
  assert.equal(R.callsOnLeads, 1); assert.equal(R.callsNoted, 1, 'a note on that lead within 15 minutes');
  assert.deepEqual(R.gaps.map(x => [x.kind, x.ms / MIN]), [['away', 40]]);
  assert.ok(R.strip.some(b => b.k === 'call') && R.strip.some(b => b.k === 'away'), 'the day strip has its blocks');
});

t('observations with a countermeasure', () => {
  const live = C.analyseDay(day, { attendance: att, due: { followupsDue: 3, followupsOverdue: 6, visitsToday: [] }, now: at(18), day: '2026-11-25' });
  assert.ok(live.flags.some(f => f.lvl === 'watch' && f.title === 'Follow-ups due not handled'), 'still the working day: coach');
  const R = C.analyseDay(day, { attendance: att, due: { followupsDue: 3, followupsOverdue: 6, visitsToday: [] }, now: at(19, 30), day: '2026-11-25' });
  const titles = R.flags.map(f => f.lvl + ': ' + f.title);
  assert.ok(!titles.some(x => /accounted|use of/i.test(x)), 'no fixed bands on time without a team to compare: ' + titles);
  assert.ok(titles.includes('watch: Slow start'), titles);
  assert.ok(titles.includes('watch: Follow-ups due not handled'), 'no 9 am list: an estimate, so coach only');
  assert.ok(R.flags.find(f => f.title === 'Follow-ups due not handled').detail.includes('estimate'), 'no 9 am list: said to be an estimate');
  assert.ok(titles.includes('risk: Overdue follow-up backlog'), titles);
  assert.ok(titles.some(x => /watch: 1 long gap/.test(x)), titles);
  assert.ok(R.flags.every(f => f.fix && f.detail), 'every observation says what to do');
  assert.equal(R.flags[0].lvl, 'risk', 'the ones to ask about first');
  // Against the team: far below its middle on accounted time.
  const vsTeam = C.analyseDay(day, { attendance: att, now: at(19, 30), day: '2026-11-25', team: { accounted: 0.8, touchesPerHour: 1 } });
  assert.ok(vsTeam.flags.some(f => f.title === 'Much less accounted time than the team'));
  // With the 9 am list: handled = a touch on that lead.
  const listed = C.analyseDay(day, { attendance: att, due: { followupsDue: 2, dueIds: ['L1', 'L2'], followupsOverdue: 0 }, now: at(19, 30), day: '2026-11-25' });
  assert.equal(listed.k.dueHandled, 1, 'L1 was called; L2 only opened');
  assert.match(listed.flags.find(f => f.title === 'Follow-ups due not handled').detail, /^1 of 2 due were worked\.$/);
  assert.equal(listed.flags.find(f => f.title === 'Follow-ups due not handled').lvl, 'risk', 'on the 9 am list, a finished day: ask about it');
});

t('a site visit and a call are not gaps; lunch carries an hour', () => {
  const visitDay = [
    { k: 's', t: at(10), e: at(11), p: 'crm', v: 'kanban', a: 60 * MIN, i: 0 },
    { k: 's', t: at(14), e: at(15), p: 'crm', v: 'kanban', a: 60 * MIN, i: 0 },
  ];
  const R = C.analyseDay(visitDay, { attendance: { firstIn: at(10), workedMs: 5 * H }, due: { visitsToday: [{ at: at(11, 30), status: 'done' }] }, now: at(20) });
  assert.equal(R.visitMs, 2 * H, '11:00 → 13:00 is the visit (30 min before, 90 after)');
  assert.equal(R.gaps.length, 1, 'only 13:00–14:00 remains');
  assert.equal(R.awayMs, H);
  assert.equal(R.gaps[0].lunch, H, 'an hour after noon: lunch');
  assert.ok(!R.flags.some(f => /gap/.test(f.title)), 'nothing to ask: lunch and a visit');
  assert.ok(Math.abs(R.utilisation - 4 / 5) < 1e-9, 'the visit counts as accounted time');
  const long = C.analyseDay([
    { k: 's', t: at(12), e: at(12, 30), p: 'crm', v: 'kanban', a: 30 * MIN, i: 0 },
    { k: 's', t: at(14, 30), e: at(15), p: 'crm', v: 'kanban', a: 30 * MIN, i: 0 },
  ], { now: at(20) });
  assert.equal(long.gaps[0].ms, 2 * H);
  assert.ok(long.flags.some(f => f.lvl === 'watch' && /gap/.test(f.title)), 'two hours at lunch: one hour to ask about');
  const E = C.analyseDay([], { attendance: { firstIn: at(9), workedMs: 4 * H } });
  assert.equal(E.flags[0].title, 'Signed in, but nothing in the app');
});

t('two devices at once are merged, and a laptop left open is not idle against phone work', () => {
  const both = [
    { k: 's', t: at(10), e: at(11), p: 'crm', v: 'kanban', a: 60 * MIN, i: 0 },             // laptop
    { k: 's', t: at(10, 30), e: at(11, 30), p: 'myday', v: 'myday', a: 60 * MIN, i: 0 },     // phone
    { k: 's', t: at(11), e: at(11, 30), p: 'crm', v: 'kanban', a: 0, i: 30 * MIN },          // laptop idle while on the phone
  ];
  const R = C.analyseDay(both, { now: at(20) });
  assert.equal(R.activeMs, 90 * MIN, 'not 120');
  assert.equal(R.idleMs, 0, 'idle on one device while active on the other is not idle');
  assert.equal(R.gaps.length, 0);
});

t('no sign-in is only flagged when attendance is kept for them', () => {
  const ev = [{ k: 's', t: at(10), e: at(10, 30), p: 'crm', v: 'kanban', a: 30 * MIN, i: 0 }];
  assert.ok(C.analyseDay(ev, { now: at(20) }).flags.some(f => f.title === 'Worked without signing in'));
  assert.ok(!C.analyseDay(ev, { now: at(20), attendanceKept: false }).flags.some(f => f.title === 'Worked without signing in'), 'an agent');
});

t('the team: staff set the middles; agents and the reviewer do not', () => {
  const busy = C.analyseDay(day, { attendance: att, now: at(18) });
  const T = C.teamOf([
    { name: 'A', role: 'staff', R: busy },
    { name: 'B', role: 'staff', R: C.analyseDay([], {}) },
    { name: 'Agent', role: 'agent', R: C.analyseDay(day.map(e => ({ ...e })), { now: at(18) }) },
    { name: 'Boss', role: 'admin', viewer: true, R: busy },
  ]);
  assert.equal(T.staff, 2); assert.equal(T.active, 1);
  assert.equal(T.touchesPerHour, busy.touchesPerHour);
  assert.deepEqual(T.quiet, ['B']);
});

t('speed to lead', () => {
  const d0 = Date.UTC(2026, 10, 24, 18, 30);   // India midnight, 25 Nov
  const next = (h, m = 0) => at(h, m) + 86400000;
  const first = new Map([['a', { t: at(10, 10), by: 'x' }], ['b', { t: at(12), by: 'y' }], ['e', { t: next(9, 40), by: 'x' }]]);
  const leads = [
    { id: 'a', createdAt: at(10), owner: 'x' },      // 10 minutes
    { id: 'b', createdAt: at(7), owner: 'y' },       // before 9:30: timed from 9:30 → 2h 30m
    { id: 'c', createdAt: at(15), owner: 'x' },      // no touch recorded
    { id: 'd', createdAt: at(21), owner: 'x' },      // after 6:30 pm: due next morning
    { id: 'e', createdAt: at(19), owner: 'x' },      // evening, answered 9:40 next morning → 10 minutes
  ];
  const S = C.speedOf(leads, first, d0, at(23));
  assert.equal(S.newLeads, 5); assert.equal(S.touched, 3); assert.equal(S.touched15, 2); assert.equal(S.untouched, 1, 'd is not due yet');
  assert.equal(S.rows.find(r => r.id === 'e').waitMs, 10 * MIN, 'timed from 9:30 next morning');
  assert.equal(S.medianMs, 10 * MIN);
  const S2 = C.speedOf(leads, first, d0, next(12));
  assert.equal(S2.untouched, 2, 'next noon: d has waited since 9:30 with nothing recorded');
  const R = C.analyseDay([{ k: 's', t: at(10), e: at(11), p: 'crm', v: 'kanban', a: 60 * MIN, i: 0 }], { now: next(12), day: '2026-11-25', speed: S2 });
  const f = R.flags.find(x => x.title === 'New enquiries with no contact recorded');
  assert.ok(f && f.lvl === 'watch', 'coach, not ask about: a personal phone or the bot may have answered');
});

t('a visit before the first app use still counts (attendance stretch)', () => {
  const R = C.analyseDay([{ k: 's', t: at(12), e: at(13), p: 'crm', v: 'kanban', a: 60 * MIN, i: 0 }],
    { attendance: { firstIn: at(9, 30), lastOut: at(13), workedMs: 3.5 * H }, due: { visitsToday: [{ at: at(10), status: 'done' }] }, now: at(20) });
  assert.equal(R.visitMs, 2 * H, '9:30 → 11:30');
  assert.ok(R.strip.some(b => b.k === 'visit'));
  const only = C.analyseDay([], { attendance: { firstIn: at(9, 30), lastOut: at(13), workedMs: 3.5 * H }, due: { visitsToday: [{ at: at(10), status: 'done' }] }, now: at(20) });
  assert.equal(only.flags[0].title, 'Only site visits, nothing in the app');
});

t('talking points: praise, a pattern, a question', () => {
  const R = C.analyseDay(day, { attendance: att, due: { followupsDue: 3, followupsOverdue: 6 }, now: at(19, 30), day: '2026-11-25' });
  const hist = [1, 2, 3].map(i => ({ day: 'd' + i, touches: 2, flags: [{ lvl: 'watch', title: 'Slow start' }] }));
  const P = C.talkingPoints(R, hist);
  assert.equal(P.find(p => p.k === 'praise').text.startsWith('More touches than their usual'), true);
  assert.equal(P.find(p => p.k === 'pattern').text, 'Slow start on 4 of the last 4 days.');
  assert.ok(/what got in the way\?$/.test(P.find(p => p.k === 'question').text));
});

t('the timeline joins split stretches and runs of taps', () => {
  const rows = C.timelineOf([
    { k: 's', t: at(10), e: at(10, 4), p: 'crm', v: 'kanban', a: 4 * MIN, i: 0 },
    { k: 's', t: at(10, 4), e: at(10, 8), p: 'crm', v: 'kanban', a: 4 * MIN, i: 0 },
    { k: 'c', t: at(10, 5), p: 'crm', v: 'kanban', l: 'Save' },
    { k: 'c', t: at(10, 6), p: 'crm', v: 'kanban', l: 'Save' },
    { k: 'c', t: at(10, 6), p: 'crm', v: 'kanban', l: 'Filter' },
  ]);
  assert.equal(rows.filter(r => r.kind === 'screen').length, 1);
  assert.equal(rows.find(r => r.kind === 'screen').a, 8 * MIN);
  assert.equal(C.clickWords(rows.find(r => r.kind === 'clicks').labels), 'Save ×2 · Filter');
});

t('the activity log reads like the owner’s example, one line per thing done', () => {
  const ev = [
    { k: 'p', t: at(10), p: 'crm', d: 'phone' },
    { k: 's', t: at(10), e: at(10, 1), p: 'crm', v: 'kanban', vl: 'CRM · Board', a: 60000, i: 0 },
    { k: 'c', t: at(10, 1), p: 'crm', v: 'kanban', l: 'Ravi Kumar 3 BHK', ft: 'lead', fi: 'L1', fn: 'Ravi Kumar' },
    { k: 's', t: at(10, 1), e: at(10, 3), p: 'crm', v: 'kanban', vl: 'CRM · Board', ft: 'lead', fi: 'L1', fn: 'Ravi Kumar', a: 120000, i: 0 },
    { k: 's', t: at(10, 3), e: at(10, 5), p: 'crm', v: 'kanban', vl: 'CRM · Board', ft: 'lead', fi: 'L1', fn: 'Ravi Kumar', a: 120000, i: 0 },
    { k: 'e', t: at(10, 2), a: 'note', ft: 'lead', fi: 'L1', fn: 'Ravi Kumar', x: 'Wants 3 BHK near the metro' },
    { k: 'c', t: at(10, 3), p: 'crm', v: 'kanban', l: 'Call · Ravi Kumar', x: 'tel', ft: 'lead', fi: 'L1', fn: 'Ravi Kumar' },
    { k: 'e', t: at(10, 3), a: 'call', ft: 'lead', fi: 'L1', fn: 'Ravi Kumar' },
    { k: 'e', t: at(10, 4), a: 'h:visit', ft: 'lead', fi: 'L1', fn: 'Ravi Kumar', x: 'Site visit scheduled — <b>Sat 30 Nov, 10:00 am</b>' },
    { k: 'e', t: at(10, 4, 30), a: 'visit-confirm-sent', x: 'sent to the client by WhatsApp · Ravi Kumar · ANN010' },
    { k: 's', t: at(10, 6), e: at(10, 8), p: 'crm', v: 'meta-leads', vl: 'Meta Ads Leads · Leads', a: 120000, i: 0 },
    { k: 'e', t: at(10, 7), a: 'ad-take', ft: 'ad', fi: 'k1', fn: 'Asha' },
    { k: 'e', t: at(10, 8), a: 'ad-work', ft: 'ad', fi: 'k1', fn: 'Asha', x: 'rating → 4, note: called, interested, next follow-up 2 Dec 2026' },
    { k: 'e', t: at(10, 9), a: 'h:followed-up', ft: 'lead', fi: 'L1', fn: 'Ravi Kumar', x: 'Handled: <b>call back</b>' },
  ];
  const L = C.logLines(ev).map(l => l.text + (l.detail ? ' | ' + l.detail : '') + (l.ms ? ' [' + Math.round(l.ms / 60000) + 'm]' : ''));
  assert.deepEqual(L, [
    'Opened CRM on the phone',
    'On CRM · Board [1m]',
    'Opened lead Ravi Kumar [4m]',
    'Updated notes · Ravi Kumar | “Wants 3 BHK near the metro”',
    'Clicked Call · Ravi Kumar',
    'Site visit scheduled — Sat 30 Nov, 10:00 am · Ravi Kumar',
    'Site visit confirmation sent to the client by WhatsApp · Ravi Kumar · ANN010',
    'On Meta Ads Leads · Leads [2m]',
    'Took a lead (Meta ads) · Asha',
    'Updated Meta lead · Asha | rating → 4, note: called, interested, next follow-up 2 Dec 2026',
    'Follow-up done · Ravi Kumar | Handled: call back',
  ], L.join('\n'));
});

t('Meta ad leads count as leads worked: opened and updated', () => {
  const ev = [
    { k: 's', t: at(10), e: at(10, 30), p: 'crm', v: 'meta-leads', vl: 'Meta Ads Leads · Leads', a: 30 * MIN, i: 0 },
    { k: 'e', t: at(10, 6), a: 'call', ft: 'ad', fi: 'k1', fn: 'Uma' },
    { k: 'e', t: at(10, 7), a: 'ad-work', ft: 'ad', fi: 'k1', fn: 'Uma', x: 'rating → 4' },
    { k: 'e', t: at(10, 8), a: 'call', ft: 'ad', fi: 'k2', fn: 'Swetha' },
    { k: 'e', t: at(10, 9), a: 'ad-take', ft: 'ad', fi: 'k3', fn: 'Yaasin' },
    { k: 's', t: at(10, 30), e: at(10, 32), p: 'crm', v: 'kanban', ft: 'lead', fi: 'L1', fn: 'Ravi', a: 2 * MIN, i: 0 },
  ];
  const R = C.analyseDay(ev, { now: at(18) });
  assert.equal(R.k.adOpened, 3, 'called, written to or taken');
  assert.equal(R.k.adUpdated, 2, 'a call or a write; taking is not an update');
  assert.equal(R.k.leadsOpened, 1); assert.equal(R.k.leadsActed, 0);
  assert.equal(R.k.allOpened, 4); assert.equal(R.k.allUpdated, 2);
});
t('a past day left signed in counts what was closed, not the days since', () => {
  const R = C.analyseDay([{ k: 's', t: at(10), e: at(11), p: 'crm', v: 'kanban', a: H, i: 0 }],
    { attendance: { firstIn: at(9), workedMs: 0, open: true, openSince: at(9) }, now: at(10) + 5 * 86400000, day: '2026-11-25' });
  assert.equal(R.attendance.workedMs, 0);
});

t('words', () => {
  assert.equal(C.actionWords('h:stage'), 'Moved the stage');
  assert.equal(C.actionWords('h:something-new'), 'Lead: something new');
  assert.equal(C.plain('Stage <b>New</b> &amp; more'), 'Stage New & more');
  assert.equal(C.istHours(at(13, 30)), 13.5);
  assert.deepEqual(C.DEFAULT_VIEWERS, ['thirumal@threepin.in']);
});
console.log(`activity: ${n} groups passed`);
