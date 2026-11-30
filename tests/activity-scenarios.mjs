// ═══════ TEAM ACTIVITY — every use case, end to end ═══════
//
//   node tests/activity-scenarios.mjs            (needs JAVA_HOME, like the other stack tests)
//
// The whole local stack (tests/_agent-stack.mjs): real pages, real rules, real server, nothing live.
// The tracker's clock is sped up for the test (1 s ticks, 4 s idle) through window.__pinActTest.
// Each check has an id (TA-…, CRM-…, PROP-…, MD-…, MSG-…, MAT-…, SRV-…, REP-…, ACC-…) that matches
// the test-case catalogue; results go to tests/out/activity-scenarios.json.
import { startStack } from './_agent-stack.mjs';
import { activityAct, takeSnapshot } from '../api/_activity.js';
import { dayOf } from '../shared-assets/activity-core.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(fileURLToPath(new URL('..', import.meta.url)), 'tests/out');
mkdirSync(OUT, { recursive: true });
const results = [];
const ok = (id, label, cond, detail) => {
  results.push({ id, label, pass: !!cond, detail: cond ? undefined : (typeof detail === 'string' ? detail : JSON.stringify(detail === undefined ? null : detail).slice(0, 500)) });
  console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${id} ${label}${cond ? '' : ' — ' + results[results.length - 1].detail}`);
};
const wait = ms => new Promise(r => setTimeout(r, ms));
const S = await startStack({ emuPort: 8502, webPort: 8603, rich: true });
const day = dayOf();
const docOf = async uid => (await S.doc('activity', `${S.T}__${uid}__${day}`)) || { ev: [] };
const evOf = async uid => (await docOf(uid)).ev || [];
const fake = key => ({ uid: S.PEOPLE[key].uid, email: S.PEOPLE[key].email, email_verified: true, tenantId: S.T, role: S.PEOPLE[key].role === 'none' ? undefined : S.PEOPLE[key].role });
const res = async r => ({ status: r.status, body: await r.json() });
const FAST = { tickMs: 1000, idleMs: 4000, flushMs: 0 };

async function as(who, opts = {}) {
  const { page, ctx } = await S.as(who, opts);
  await ctx.addInitScript(t => { window.__pinActTest = t; }, FAST);
  // Links that would leave the test (tel:, WhatsApp) are not followed; window.open is a no-op.
  await ctx.addInitScript(() => {
    addEventListener('click', e => { const a = e.target.closest && e.target.closest('a[href^="tel:"], a[href*="wa.me"]'); if (a) e.preventDefault(); });
    const o = window.open; window.open = function (u) { if (/wa\.me/.test(String(u))) { window.__opened = (window.__opened || []).concat(String(u)); return null; } return o.apply(this, arguments); };
  });
  return { page, ctx };
}
const ready = page => S.until(() => page.evaluate(() => !!(window.PinActivity && window.PinActivity.peek && window.PinActivity.peek())), 20000);
const flush = async page => { await page.evaluate(() => window.PinActivity.flush()); await wait(1200); };
const has = (ev, f) => ev.some(f);
let KAVYA_LEAD = '';
// Someone looking and touching (no click that could land on a link): input events every 600 ms.
const keepActive = async (page, ms) => { for (let t = 0; t < ms; t += 600) { await page.evaluate(() => window.dispatchEvent(new Event('pointerdown'))); await wait(600); } };

console.log('Team activity — every use case');
try {
  // ══════ SRV: the server on its own ══════
  let r = await res(await activityAct(fake('kavya'), { action: 'log', ev: [{ k: 'c', t: Date.now(), p: 'crm', v: 'kanban', l: 'Board' }, { k: 'c', t: 1, l: 'ancient' }, { k: 'zz', t: Date.now() }, { k: 'e', t: Date.now() + 3600000, a: 'note' }] }));
  ok('SRV-01', 'Junk, ancient and future events are refused; clean ones kept', r.status === 200 && r.body.saved === 1, r);
  const y = Date.now() - 86400000;
  r = await res(await activityAct(fake('kavya'), { action: 'log', ev: [{ k: 'c', t: y, p: 'crm', v: 'kanban', l: 'Yesterday tap' }, { k: 'c', t: Date.now(), p: 'crm', v: 'kanban', l: 'Today tap' }] }));
  const kY = await S.doc('activity', `${S.T}__u_kavya__${dayOf(y)}`);
  ok('SRV-02', 'Events either side of midnight go to their own India day', kY && kY.ev.some(e => e.l === 'Yesterday tap') && (await evOf('u_kavya')).some(e => e.l === 'Today tap'), kY);
  r = await res(await activityAct(fake('kavya'), { action: 'log', ev: [{ k: 'c', t: Date.now() - 7, p: 'crm', v: 'kanban', l: 'Board' }].concat([{ k: 'c', t: Date.now() - 7, p: 'crm', v: 'kanban', l: 'Board' }]) }));
  ok('SRV-03', 'The same event sent twice is kept once', (await evOf('u_kavya')).filter(e => e.l === 'Board' && e.t === (Date.now() - 7)).length <= 1);
  const many = Array.from({ length: 700 }, (_, i) => ({ k: 'c', t: Date.now() - i, p: 'crm', v: 'x', l: 'bulk ' + i }));
  r = await res(await activityAct(fake('kavya'), { action: 'log', ev: many }));
  ok('SRV-04', 'One send is capped at 600 events', r.body.saved === 600, r.body);
  // A very heavy day: past Firestore's 1 MB a record → the server says "full", nothing crashes.
  let full = null;
  for (let i = 0; i < 14 && !full; i++) {
    const big = Array.from({ length: 600 }, (_, j) => ({ k: 'e', t: Date.now() - i * 1000 - j, a: 'note', ft: 'lead', fi: 'L' + j, fn: 'x'.repeat(60), x: 'y'.repeat(120) }));
    const rr = await res(await activityAct(fake('rajesh'), { action: 'log', ev: big }));
    if (rr.body.full) full = rr;
  }
  ok('SRV-05', 'A record reaching 1 MB answers "full" (the tracker then stops taps for the day)', !!full, 'never full');
  r = await res(await activityAct(fake('swami'), { action: 'board', day }));
  ok('ACC-01', 'An admin who is not Thirumal cannot read the board', r.status === 403);
  r = await res(await activityAct(fake('rameez'), { action: 'week', day }));
  ok('ACC-02', 'An agent cannot read the week', r.status === 403);
  r = await res(await activityAct(fake('swami'), { action: 'settings', off: true }));
  ok('ACC-03', 'Only Thirumal can switch tracking off', r.status === 403);
  await takeSnapshot(S.db, S.T, day);
  const snap = await S.doc('activitySnap', `${S.T}__${day}`);
  ok('SRV-06', 'The 9 am list records each person’s follow-ups due today', snap && snap.people['rameez@threepin.in'] && Array.isArray(snap.people['rameez@threepin.in'].due), snap && Object.keys(snap.people || {}));

  // ══════ CRM as an agent on a phone (Rameez) ══════
  {
    const { page, ctx } = await as('rameez', { viewport: { width: 390, height: 844 }, touch: true });
    await page.goto(S.BASE + '/crm.html');
    await ready(page);
    await S.until(() => page.evaluate(() => typeof leads !== 'undefined' && leads.some(l => l.id === 'lead_r1')), 20000);
    await wait(2500);
    let ev = await page.evaluate(() => window.PinActivity.peek());
    ok('TA-01', 'The tracker starts on every page for an agent', !!ev);
    await page.evaluate(() => openDetail('lead_r1'));
    await wait(3000);
    ok('CRM-01', 'Opening a lead puts it in focus', (await page.evaluate(() => window.PinActivity.peek().focus))?.fi === 'lead_r1');
    await page.click('#dpCallBtn').catch(() => page.evaluate(() => document.getElementById('dpCallBtn').click()));
    await page.fill('#noteInput', 'Spoke to her — wants KK Nagar by Friday SECRET-TYPED-123');
    await page.evaluate(() => addNote());
    await wait(800);
    await page.evaluate(() => { const l = leads.find(x => x.id === 'lead_r1'); changeStage(l.id, (window.crmPipeline && stages.find(s => s.id !== l.stageId) || {}).id); });
    await wait(800);
    // Idle on the lead: nothing touched for > 4 s (the test's idle time).
    await wait(6500);
    await page.evaluate(() => closeDetail());
    await wait(1500);
    // My Tasks (was Daily task): its screen carries its name. (The calls list moved to My Day — below.)
    await page.goto(S.BASE + '/crm.html?nav=today');
    await ready(page);
    await wait(3000);
    await page.evaluate(() => { document.querySelectorAll('details.td-row').forEach(d => { d.open = true; }); });
    let telLead = null;
    await wait(500);
    await flush(page);
    ev = await evOf('u_rameez');
    ok('CRM-02', 'Time on the lead is recorded (active)', has(ev, e => e.k === 's' && e.fi === 'lead_r1' && e.a > 1500), ev.filter(e => e.k === 's'));
    ok('TA-02', 'Untouched time on screen is recorded as idle', has(ev, e => e.k === 's' && !e.a && e.i >= 2000), ev.filter(e => e.k === 's').map(e => [e.a, e.i]));
    ok('CRM-03', 'Call tap in the lead → a call on that lead, and the tap', has(ev, e => e.k === 'e' && e.a === 'call' && e.fi === 'lead_r1') && has(ev, e => e.k === 'c' && e.x === 'tel'), ev.filter(e => e.k !== 's'));
    ok('CRM-04', 'A note → "note" with the lead’s name', has(ev, e => e.k === 'e' && e.a === 'note' && e.fn === 'Priya Venkatesh'));
    ok('CRM-05', 'A stage move → "h:stage"', has(ev, e => e.k === 'e' && e.a === 'h:stage' && e.fi === 'lead_r1'));
    ok('TA-03', 'Typed text is never stored in taps', !JSON.stringify(ev.filter(e => e.k === 'c')).includes('SECRET-TYPED'));
    ok('TA-04', 'Phone numbers never appear in a tap’s name', !ev.filter(e => e.k === 'c').some(e => /\d{7,}/.test(String(e.l).replace(/\s/g, ''))), ev.filter(e => e.k === 'c').map(e => e.l));
    ok('TA-05', 'Each page open is recorded with the device', has(ev, e => e.k === 'p' && e.p === 'crm' && e.d === 'phone'));
    ok('TA-06', 'Screens carry their names (CRM · My Tasks)', has(ev, e => e.k === 's' && /My Tasks/.test(e.vl || '')), [...new Set(ev.filter(e => e.k === 's').map(e => e.vl))]);
    // My Day: tabs are named; a select pick carries its value.
    await page.goto(S.BASE + '/myday.html');
    await ready(page);
    await wait(2000);
    // My Day's Calls list: the Call link on a row belongs to that row's lead (no lead open).
    telLead = await page.evaluate(() => { const a = document.querySelector('#sections [data-lead] a.callbtn[href^="tel:"]'); if (!a) return null; a.click(); const r = window.__pinActivityResolvers.map(f => f(a)).find(Boolean); return r && r.fi; });
    await wait(500);
    await page.evaluate(() => { const b = document.querySelector('#tabs [data-tab="history"]'); if (b) b.click(); });
    await keepActive(page, 2500);
    await flush(page);
    ev = await evOf('u_rameez');
    ok('CRM-06', 'Call link on My Day’s list → a call on THAT row’s lead', telLead && has(ev, e => e.k === 'e' && e.a === 'call' && e.fi === telLead), { telLead, calls: ev.filter(e => e.a === 'call') });
    ok('MD-01', 'My Day’s History tab is its own screen', has(ev, e => e.k === 's' && /myday\/history/.test(e.v || '')), [...new Set(ev.filter(e => e.k === 's').map(e => e.v))]);
    if (page.__errors.length) ok('TA-99', 'No page errors (agent)', false, page.__errors);
    await ctx.close();
  }

  // ══════ CRM, property, messages and approvals as an admin on a computer (Swami) ══════
  {
    const { page, ctx } = await as('swami', { viewport: { width: 1366, height: 900 } });
    await page.goto(S.BASE + '/crm.html');
    await ready(page);
    await S.until(() => page.evaluate(() => typeof leads !== 'undefined' && leads.length > 3), 20000);
    await wait(2000);
    const newId = await page.evaluate(() => { createLeadFromForm({ channel: 'walkin', name: 'Test Walk-in', phone: '9876500011', email: '', budget: '', enquiryType: 'Buyer', propertyInterest: '2 BHK', noteText: 'Walked in asking for 2 BHK', stageId: stages[0] && stages[0].id, detailsSent: false, followUpAt: null }); return leads[0].id; });
    await wait(2500);
    await page.evaluate(id => { const l = leads.find(x => x.id === id); window.confirm = () => true; if (l && l.notes && l.notes[0]) deleteNote(id, l.notes[0].id); }, newId);
    await wait(1000);
    await page.evaluate(id => { window.confirm = () => true; deleteLead(id); }, newId);
    await wait(1500);
    // A select pick and an Enter-submit are recorded.
    await page.evaluate(() => { const s = document.createElement('select'); s.setAttribute('aria-label', 'Stage'); s.innerHTML = '<option>New</option><option>Site visit</option>'; document.body.appendChild(s); s.selectedIndex = 1; s.dispatchEvent(new Event('change', { bubbles: true })); s.remove(); });
    await page.evaluate(() => { const f = document.createElement('form'); f.setAttribute('aria-label', 'Quick search'); f.innerHTML = '<input name="q"><button type="submit">Find</button>'; f.addEventListener('submit', e => e.preventDefault()); document.body.appendChild(f); f.requestSubmit(); f.remove(); });
    await wait(1200);
    await flush(page);
    let ev = await evOf('u_swami');
    ok('CRM-07', 'Adding a lead → "lead-create", and its first note', has(ev, e => e.a === 'lead-create' && e.fi === newId) && has(ev, e => e.a === 'note' && e.fi === newId), ev.filter(e => e.k === 'e'));
    ok('CRM-08', 'Deleting a note → "note-delete"', has(ev, e => e.a === 'note-delete' && e.fi === newId));
    ok('CRM-09', 'Deleting a lead → "lead-delete"', has(ev, e => e.a === 'lead-delete' && e.fi === newId));
    ok('TA-07', 'A pick from a list is recorded with the value picked', has(ev, e => e.k === 'c' && e.x === 'pick' && /: /.test(e.l)), ev.filter(e => e.x === 'pick'));
    ok('TA-08', 'A form sent with Enter is recorded', has(ev, e => e.k === 'c' && e.x === 'key' && /Find \(Enter\)/.test(e.l)), ev.filter(e => e.x === 'key'));
    // Site visit confirmation by WhatsApp: one "visit-confirm-sent", not also a plain WhatsApp.
    await page.evaluate(async () => { const m = await import('/shared-assets/site-visit.js'); m.openSiteVisitDialog({ properties: [], title: 'Test client' }); });
    await wait(800);
    const before = (await page.evaluate(() => window.PinActivity.peek().queued));
    await page.evaluate(() => { const b = [...document.querySelectorAll('#svmModal button')].find(x => /whatsapp/i.test(x.textContent)); if (b) b.click(); });
    await wait(600);
    await flush(page);
    ev = await evOf('u_swami');
    ok('CRM-10', 'Site visit confirmation by WhatsApp → "visit-confirm-sent" (once, no extra "wa")', has(ev, e => e.a === 'visit-confirm-sent') && !ev.some(e => e.a === 'wa' && Math.abs(e.t - (ev.find(x => x.a === 'visit-confirm-sent') || {}).t) < 2000), { before, acts: ev.filter(e => e.k === 'e').map(e => e.a) });

    // Property dashboard
    await page.goto(S.BASE + '/dashboard.html');
    await ready(page);
    await S.until(() => page.evaluate(() => typeof properties !== 'undefined' && properties.some(p => p.id === 'ANN010')), 20000);
    await wait(1500);
    await page.evaluate(() => openDetail('ANN010'));
    await wait(2500);
    ok('PROP-01', 'Opening a property puts it in focus', (await page.evaluate(() => window.PinActivity.peek().focus))?.fi === 'ANN010');
    await page.evaluate(async () => { window.confirm = () => true; await toggleSoldOut('ANN010'); });
    await wait(1200);
    await page.evaluate(async () => { const i = document.getElementById('noteInput'); if (i) { i.value = 'Owner says price is firm'; await addNoteInline('ANN010'); } });
    await wait(1200);
    await page.evaluate(() => { if (typeof shareProperty === 'function') shareProperty('ANN010'); if (typeof copyShareDetails === 'function') copyShareDetails(); });
    await wait(800);
    await flush(page);
    ev = await evOf('u_swami');
    ok('PROP-02', 'Time on the property is recorded', has(ev, e => e.k === 's' && e.ft === 'property' && e.fi === 'ANN010' && e.a > 1000));
    ok('PROP-03', 'Editing a property (sold out) → "property-edit" with what changed', has(ev, e => e.a === 'property-edit' && e.fi === 'ANN010' && e.x), ev.filter(e => e.k === 'e' && String(e.a).startsWith('property')));
    ok('PROP-04', 'A property note → "property-note"', has(ev, e => e.a === 'property-note' && e.fi === 'ANN010'));
    ok('PROP-05', 'Copying client details → "details-shared"', has(ev, e => e.a === 'details-shared'));
    // undo the sold-out
    await page.evaluate(async () => { await toggleSoldOut('ANN010'); });

    // My Day: approve a pending request
    await page.goto(S.BASE + '/myday.html');
    await ready(page);
    const quick = await S.until(() => page.evaluate(() => { const b = document.querySelector('[data-quick]'); if (b) { b.click(); return b.dataset.quick; } return null; }), 15000);
    await wait(3000);
    await flush(page);
    ev = await evOf('u_swami');
    ok('MD-02', 'One-tap Approve on My Day → "approve" for that request', quick && has(ev, e => e.a === 'approve' && e.fi === quick), { quick, acts: ev.filter(e => e.k === 'e').map(e => e.a + ':' + e.fi) });

    // Messages: open a conversation, send with Enter
    await page.goto(S.BASE + '/messages.html');
    await ready(page);
    const tid = await S.until(() => page.evaluate(() => { const el = document.querySelector('[data-id]'); if (el) { el.click(); return el.dataset.id; } return null; }), 15000);
    await wait(1500);
    await page.fill('#text', 'Hello team PRIVATE-MSG-TEXT');
    await page.press('#text', 'Enter');
    await wait(2500);
    await flush(page);
    ev = await evOf('u_swami');
    ok('MSG-01', 'Opening a conversation puts it in focus (time in it)', tid && has(ev, e => e.k === 's' && e.ft === 'thread' && e.fi === tid), ev.filter(e => e.k === 's' && e.ft));
    ok('MSG-02', 'A message sent with Enter → "msg" (no button tap needed)', has(ev, e => e.a === 'msg' && e.fi === tid), ev.filter(e => e.k === 'e').map(e => e.a));
    ok('MSG-03', 'The message text itself is not stored', !JSON.stringify(ev).includes('PRIVATE-MSG-TEXT'));

    // Match: a search, then share
    await page.goto(S.BASE + '/match.html');
    await ready(page);
    await wait(2000);
    await page.fill('#q', '3 BHK Anna Nagar under 5 Cr');
    await page.press('#q', 'Enter');
    await S.until(() => page.evaluate(() => document.getElementById('results') && !document.getElementById('results').dataset.loading), 15000);
    // Keep looking at the results (the test's idle time is only 4 s).
    await keepActive(page, 2500);
    const matchCur = await page.evaluate(() => window.PinActivity.peek().cur);
    await flush(page);
    ev = await evOf('u_swami');
    ok('MAT-01', 'A Match search → "match-search" with what was searched and how many found', has(ev, e => e.a === 'match-search' && /found/.test(e.x || '')), ev.filter(e => e.a === 'match-search'));
    ok('MAT-02', 'Match’s mode is its own screen (Find properties / Find clients)', has(ev, e => e.k === 's' && /match\/(properties|clients)/.test(e.v || '')), { screens: [...new Set(ev.filter(e => e.k === 's').map(e => e.v))], matchCur });

    // Moving between pages: nothing sent until the next send; put aside, never lost.
    await page.goto(S.BASE + '/attendance.html');
    await ready(page);
    ok('TA-09', 'Leaving a page puts its unsent events aside on the device, and the next page sends them', await (async () => { await page.evaluate(() => window.PinActivity.flush()); await wait(1500); return (await evOf('u_swami')).some(e => e.k === 'p' && e.p === 'attendance'); })());
    if (page.__errors.length) ok('TA-98', 'No page errors (admin)', false, page.__errors);
    await ctx.close();
  }

  // ══════ Tracker robustness ══════
  {
    const { page, ctx } = await as('kavya', { viewport: { width: 1280, height: 800 } });
    await page.goto(S.BASE + '/myday.html');
    await ready(page);
    await wait(2500);
    // Offline: the send fails and is put back; back online it goes.
    await ctx.setOffline(true);
    await page.evaluate(() => document.body.click());
    await page.evaluate(() => window.PinActivity.flush());
    // Retries run every second while offline: watch for the kept copy rather than reading once.
    const left = (await S.until(() => page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('pin.act.left.u_kavya')).length), 6000)) || 0;
    ok('TA-10', 'Offline: a failed send is kept on the device', left >= 1, left);
    await ctx.setOffline(false);
    await page.evaluate(() => window.PinActivity.flush());
    await wait(2000);
    const left2 = await page.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('pin.act.left.u_kavya')).length);
    ok('TA-11', 'Back online: what was kept is sent, and cleared from the device', left2 === 0, left2);
    // A window that is not in use (another app in front) is not counted at all.
    const n0 = (await page.evaluate(() => window.PinActivity.peek().cur)) || {};
    await page.evaluate(() => { Document.prototype.hasFocus = () => false; });
    await wait(3500);
    const curUnfocused = await page.evaluate(() => window.PinActivity.peek().cur);
    ok('TA-12', 'A window behind another app is not counted (no stretch runs)', curUnfocused === null, { n0, curUnfocused });
    await page.evaluate(() => { Document.prototype.hasFocus = () => true; });
    // Two tabs of the site: both track, sends do not duplicate.
    const p2 = await ctx.newPage();
    await p2.goto(S.BASE + '/messages.html');
    await S.until(() => p2.evaluate(() => !!window.PinActivity), 20000);
    await wait(2500);
    await Promise.all([page.evaluate(() => window.PinActivity.flush()), p2.evaluate(() => window.PinActivity.flush())]);
    await wait(2500);
    const ev = await evOf('u_kavya');
    const pages = ev.filter(e => e.k === 'p').map(e => e.p);
    ok('TA-13', 'Two tabs: both pages are recorded, nothing twice', pages.includes('myday') && pages.includes('messages') && new Set(ev.map(e => JSON.stringify(e))).size === ev.length, pages);
    await ctx.close();
  }

  // ══════ The owner's example, by real clicks: CRM → lead → notes → Call → site visit → confirmation ══════
  {
    const { page, ctx } = await as('kavya', { viewport: { width: 390, height: 844 }, touch: true });
    await page.goto(S.BASE + '/crm.html');
    await ready(page);
    await S.until(() => page.evaluate(() => typeof leads !== 'undefined' && leads.length > 0 && document.querySelector('.lcard[data-lead]')), 20000);
    await keepActive(page, 1800);
    const leadId = await page.evaluate(() => document.querySelector('.lcard[data-lead]').dataset.lead);
    await page.click(`.lcard[data-lead="${leadId}"]`).catch(() => page.evaluate(id => openDetail(id), leadId));
    await keepActive(page, 2500);
    await page.fill('#noteInput', 'Called, wants a 3 BHK near the metro');
    await page.evaluate(() => addNote());
    await keepActive(page, 1200);
    await page.evaluate(() => document.getElementById('dpCallBtn') && document.getElementById('dpCallBtn').click());
    await keepActive(page, 1200);
    await page.evaluate(id => { const l = leads.find(x => x.id === id); addHistory(l, 'visit', 'Site visit scheduled — <b>Sat 30 Nov, 10:00 am</b>'); }, leadId);
    await page.evaluate(async () => { const m = await import('/shared-assets/site-visit.js'); m.openSiteVisitDialog({ properties: [], title: 'Mr.' }); });
    await wait(600);
    await page.evaluate(() => { const n = document.getElementById('svmName'); if (n) n.value = 'Log Test Client'; const b = [...document.querySelectorAll('#svmModal button')].find(x => /whatsapp/i.test(x.textContent)); if (b) b.click(); });
    await keepActive(page, 1200);
    await flush(page);
    KAVYA_LEAD = await page.evaluate(id => (leads.find(x => x.id === id) || {}).name, leadId);
    await ctx.close();
  }

  // ══════ The review page (Thirumal) ══════
  {
    const { page, ctx } = await as('thirumal', { viewport: { width: 1440, height: 1000 } });
    await page.goto(S.BASE + '/activity.html?day=' + day);
    const rows = await S.until(() => page.evaluate(() => document.querySelectorAll('#peopleTable tr[data-uid]').length), 20000);
    ok('REP-01', 'The board lists the whole team', rows === 5, rows);
    const b = await res(await activityAct(fake('thirumal'), { action: 'board', day }));
    const rz = b.body.people.find(p => p.uid === 'u_rameez'), sw = b.body.people.find(p => p.uid === 'u_swami');
    ok('REP-02', 'Rameez: touches = call + note + stage (+ My Day call)', rz && rz.R.touches >= 3 && rz.R.k.calls >= 2 && rz.R.k.notes >= 1 && rz.R.k.stages >= 1, rz && rz.R.k);
    ok('REP-03', 'Calls followed by a note are counted', rz && rz.R.callsNoted >= 1, rz && [rz.R.callsOnLeads, rz.R.callsNoted]);
    ok('REP-04', 'Follow-ups are judged on the 9 am list', rz && rz.R.due && rz.R.due.snapshot === true, rz && rz.R.due);
    const swEv = await evOf('u_swami');
    const need = ['lead-create', 'property-edit', 'approve', 'msg', 'match-search'];
    ok('REP-05', 'Swami’s board row counts his touches (lead added, message…) and his record has every action', sw && sw.R.touches >= 2 && need.every(a => swEv.some(e => e.a === a)), { touches: sw && sw.R.touches, missing: need.filter(a => !swEv.some(e => e.a === a)) });
    ok('REP-06', 'Outside agents are in their own group and do not set the team middle', await page.evaluate(() => !!document.querySelector('tbody[data-group="agents"] tr[data-uid="u_rameez"]')));
    // Person view
    await page.click('tr[data-uid="u_swami"] .ac-open');
    await S.until(() => page.evaluate(() => document.querySelectorAll('#plog li').length > 3), 20000);
    const body = await page.evaluate(() => document.getElementById('pBody').textContent.replace(/\s+/g, ' '));
    const words = ['Added a lead', 'Deleted a lead', 'Edited a property', 'Approved a request', 'Sent a message', 'Searched matches', 'Site visit confirmation sent'];
    ok('REP-08', 'Swami’s activity log names each action in words', words.every(w => body.includes(w)), words.filter(w => !body.includes(w)));
    const taps = await page.evaluate(() => [...document.querySelectorAll('#plog li.lg-tap')].map(li => li.textContent).join(' | '));
    ok('REP-09', 'Clicks show one by one, by name, in the activity log', /Clicked “/.test(taps), taps.slice(0, 200));
    ok('REP-10', 'Talking points for a coaching chat are shown', await page.evaluate(() => !!document.querySelector('.ac-talk li')));
    await page.goBack();
    await page.click('[data-mode="week"]');
    await page.evaluate(d => { const i = document.getElementById('day'); i.value = d; i.dispatchEvent(new Event('change', { bubbles: true })); }, day);
    ok('REP-11', 'The week shows each person’s days and the staffing chart', !!await S.until(() => page.evaluate(() => document.querySelectorAll('#weekTable .ac-dot[data-uid]').length >= 3 && document.querySelectorAll('#coverage li').length >= 10), 20000));
    await page.screenshot({ path: join(OUT, 'activity-scenarios-week.png'), fullPage: true });
    // The activity log, one line per thing done, in order (the owner's example).
    await page.click('[data-mode="day"]');
    await page.evaluate(d => { const i = document.getElementById('day'); i.value = d; i.dispatchEvent(new Event('change', { bubbles: true })); }, day);
    await S.until(() => page.evaluate(() => document.querySelectorAll('#feed li[data-uid]').length > 5), 20000);
    const feed = await page.evaluate(() => [...document.querySelectorAll('#feed li[data-uid]')].map(li => li.textContent.replace(/\s+/g, ' ')));
    ok('LOG-01', 'Everyone’s activity log lists lines with who did them', feed.some(t => /Kavya/.test(t)) && feed.some(t => /Swami/.test(t)), feed.slice(0, 5));
    await page.selectOption('#feedWho', 'u_kavya');
    await page.click('#feed li[data-uid="u_kavya"]');
    await S.until(() => page.evaluate(() => document.querySelectorAll('#plog li').length > 3), 20000);
    const plog = await page.evaluate(() => [...document.querySelectorAll('#plog li:not(.ac-hr)')].map(li => li.textContent.replace(/\s+/g, ' ').trim()));
    const want = ['Opened CRM on the phone', 'Opened lead ' + KAVYA_LEAD, 'Updated notes · ' + KAVYA_LEAD, 'Clicked Call · ' + KAVYA_LEAD, 'Site visit scheduled', 'Site visit confirmation sent to the client by WhatsApp · Log Test Client'];
    let pos = -1; const missing = [];
    for (const w of want) { const i = plog.findIndex((t, k) => k > pos && t.includes(w)); if (i < 0) missing.push(w); else pos = i; }
    ok('LOG-02', 'A person’s activity log reads: opened CRM → opened the lead → notes → Call → site visit → confirmation, in that order', !missing.length, { missing, plog: plog.slice(0, 25) });
    ok('LOG-03', 'The log says how long the lead was open', plog.some(t => t.includes('Opened lead ' + KAVYA_LEAD) && /\d+(s|m)\s*$/.test(t)), plog.filter(t => t.includes('Opened lead')));
    ok('LOG-04', 'Call is said once (not as a tap and a call)', plog.filter(t => /Clicked Call|Call ·/.test(t) && t.includes(KAVYA_LEAD)).length === 1, plog.filter(t => /Clicked Call|Call ·/.test(t)));
    await page.click('[data-for="plog"] [data-lf="clicks"]');
    const onlyTaps = await page.evaluate(() => [...document.querySelectorAll('#plog li:not(.ac-hr)')].filter(li => getComputedStyle(li).display !== 'none').every(li => li.dataset.k === 'clicks'));
    ok('LOG-05', 'The Clicks filter shows only clicks', onlyTaps);
    await page.screenshot({ path: join(OUT, 'activity-log-person.png'), fullPage: false });
    if (page.__errors.length) ok('TA-97', 'No page errors (review page)', false, page.__errors);
    await ctx.close();
  }

  // ══════ Off switch ══════
  r = await res(await activityAct(fake('thirumal'), { action: 'settings', off: true }));
  const offLog = await res(await activityAct(fake('kavya'), { action: 'log', ev: [{ k: 'c', t: Date.now(), l: 'x' }] }));
  ok('ACC-04', 'Tracking off: the pages are told to stop and nothing is kept', r.body.off === true && offLog.body.off === true, offLog.body);
  await activityAct(fake('thirumal'), { action: 'settings', off: false });
} catch (e) {
  console.error(e);
  ok('CRASH', 'The test ran to the end', false, e.message);
} finally {
  await S.stop();
}
writeFileSync(join(OUT, 'activity-scenarios.json'), JSON.stringify(results, null, 1));
const bad = results.filter(r => !r.pass);
console.log(bad.length ? `\n${bad.length} of ${results.length} failed: ${bad.map(r => r.id).join(', ')}` : `\nAll ${results.length} use cases pass.`);
process.exit(bad.length ? 1 : 0);
