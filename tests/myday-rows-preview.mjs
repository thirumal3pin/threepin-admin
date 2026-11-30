// ═══════ MY DAY — THE TWO ROWS (counts that filter) ═══════
//
//   node tests/myday-rows-preview.mjs
//
// The owner, 30 Nov 2026: "where a user opens his day, he should see the pending leads to follow up
// due today, the number of site visits, the number of requests to approve, his actions required for a
// message — like the Meta Ads page: click to filter, total counts, first 2 rows for clear filters with
// counts", "a clear distinction between My Day and My Tasks", and "it should be mobile friendly".
//
// The whole local stack (tests/_agent-stack.mjs, rich seed). Rameez (agent) on a phone and Swami
// (admin) on a laptop open My Day; every count is checked against the seed, each tile and chip is
// tapped and must show only its own items, Clear all brings everything back, and the page never
// scrolls sideways at 360 px. Screenshots land in tests/out/myday-rows-*.png.
import { startStack } from './_agent-stack.mjs';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(fileURLToPath(new URL('..', import.meta.url)), 'tests/out');
mkdirSync(OUT, { recursive: true });
const errors = [];
const ok = (label, cond, detail) => {
  if (cond) console.log('  ok   ' + label);
  else { console.log('  FAIL ' + label + (detail !== undefined ? ' — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : '')); errors.push(label); }
};

const S = await startStack({ emuPort: 8486, webPort: 8587, rich: true });
const now = Date.now(), H = 3600000;
console.log('My Day — the two rows');
try {
  // On top of the rich seed: a new lead nobody has called (30 h old), a fresh one (1 h), a campaign
  // reply asking for a call, an old untouched lead (outside the 7 days), and a task for Rameez due today.
  const L = (id, o) => S.db.collection('leads').doc(id).set({ tenantId: S.T, id, stageId: 'new', assignedAgent: 'rameez@threepin.in', ...o });
  await L('lead_n1', { name: 'Naveen Untouched', phone: '9500000021', createdAt: now - 30 * H, updatedAt: now - 30 * H, lastActionType: 'created', propertyInterest: '2 BHK Anna Nagar' });
  await L('lead_n2', { name: 'Nisha Fresh', phone: '9500000022', createdAt: now - 1 * H, updatedAt: now - 1 * H + 5000, lastActionType: 'created', propertyInterest: 'Villa ECR' });
  await L('lead_n3', { name: 'Old Backlog', phone: '9500000023', createdAt: now - 20 * 24 * H, updatedAt: now - 20 * 24 * H, lastActionType: 'created' });
  await L('lead_c1', { name: 'Charan Campaign', phone: '9500000024', stageId: 'options_shared', createdAt: now - 9 * 24 * H, updatedAt: now - 3 * 24 * H, lastActionType: 'note',
    campaignReply: { at: now - 2 * H, action: 'call', text: 'Please call me', campaignName: 'November offers' } });
  const today = new Date(now + 5.5 * H).toISOString().slice(0, 10);
  await S.db.collection('tasks').doc('task_r1').set({ id: 'task_r1', tenantId: S.T, title: 'Collect the KK Nagar keys', status: 'todo', due: today, primary: 'rameez@threepin.in', secondary: [],
    assignees: ['rameez@threepin.in'], visibleTo: [S.T + '|rameez@threepin.in'], createdBy: 'swami@threepin.in', createdAt: now });
  // The new leads must be in Rameez's own copy too (agents read leads directly — nothing to rebuild).

  // ── Rameez, on a phone ──
  const { page } = await S.as('rameez', { viewport: { width: 390, height: 844 }, touch: true });
  await page.goto(S.BASE + '/myday.html');
  await page.waitForSelector('#stats .tile[data-view="calls"]');
  await S.until(() => page.evaluate(() => !/–/.test(document.querySelector('#stats').textContent)), 30000);
  const tileN = k => page.$eval(`#stats [data-view="${k}"] b`, b => b.textContent.trim()).catch(() => null);
  const tileSub = k => page.$eval(`#stats [data-view="${k}"] small`, b => b.textContent.trim()).catch(() => null);
  const counts = { calls: await tileN('calls'), visits: await tileN('visits'), new: await tileN('new'), approve: await tileN('approve'), messages: await tileN('messages') };
  console.log('    counts', JSON.stringify(counts));
  // Calls: Priya (yesterday), Arjun (9 am), Sangeetha (6 pm) + Charan's campaign reply = 4; Mohammed's visit is not a call.
  const arjunLate = Date.now() > S.todayAt(9), sangLate = Date.now() > S.todayAt(18), late = 1 + arjunLate + sangLate;
  ok('Calls due = 3 follow-ups + 1 campaign reply', counts.calls === '4', counts.calls);
  ok(`…its line says ${late} overdue`, new RegExp(late + ' overdue').test(await tileSub('calls')), await tileSub('calls'));
  ok('Site visits today = Mohammed + Kavya’s collaboration visit', counts.visits === '2', counts.visits);
  ok('New leads to contact = Naveen, Nisha + Harish’s enquiry on his villa (not the 20-day-old one)', counts.new === '3', counts.new);
  ok('…its line says 1 over a day', /^1 over a day$/.test(await tileSub('new')), await tileSub('new'));
  ok('Calls line adds up to its number (overdue · later · reply)', await tileSub('calls') === [late + ' overdue', (3 - late) ? (3 - late) + ' later' : '', '1 reply'].filter(Boolean).join(' · '), await tileSub('calls'));
  ok('Tiles run in money-at-risk order: calls, new leads, visits, approvals, messages', JSON.stringify(await page.$$eval('#stats [data-view]', b => b.map(x => x.dataset.view))) === '["calls","new","visits","approve","messages"]');
  ok('Header: greeting and date on one line, and what the page is', /Good \w+, Rameez/.test(await page.textContent('#hello')) && /· waiting on you/.test(await page.textContent('#hello')));
  ok('Approvals waiting = Kavya’s request on his villa', counts.approve === '1', counts.approve);
  ok('Messages to answer = the weekend-visits chat + Kavya’s request chat', counts.messages === '2', counts.messages);
  ok('…a chat shows its title', /Weekend site visits/.test(await page.textContent('#s-messages')));
  ok('The sixth tile is My Tasks (a link, 1 task today)', await page.$eval('#stats a.tile.team', a => a.getAttribute('href') === 'crm.html?nav=today' && /^1/.test(a.textContent.trim())).catch(() => false));
  ok('Phone: three tiles a row — every count seen without scrolling', await page.evaluate(() => {
    const t = [...document.querySelectorAll('#stats .tile')].map(e => e.getBoundingClientRect());
    return t.length === 6 && t[0].top === t[2].top && t[3].top > t[0].top && t.every(r => r.right <= innerWidth && r.bottom < innerHeight);
  }));
  ok('Tiles are big enough to tap (≥ 44 px)', await page.evaluate(() => [...document.querySelectorAll('#stats .tile, #chips .mx-chip')].every(e => e.getBoundingClientRect().height >= 44)));
  ok('The page never scrolls sideways', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const chips = await page.$$eval('#chips .mx-chip', b => b.map(x => x.textContent.replace(/\s+/g, ' ').trim()));
  console.log('    chips', JSON.stringify(chips));
  ok('Row 2 has All with the total (4+2+3+1+2 = 12)', chips[0] === 'All 12', chips[0]);
  ok('…and chips only for what has something in it', chips.some(c => c === 'Overdue calls ' + late) && chips.some(c => /^Campaign replies 1$/.test(c)) && chips.some(c => /^Not contacted 1 day\+ 1$/.test(c)) && !chips.some(c => / 0$/.test(c)), chips);
  ok('Not-urgent items are folded into one closed group at the bottom', await page.evaluate(() => { const d = document.querySelector('#sections details#s-more'); return !!d && !d.open && !!d.querySelector('#s-mine') && !!d.querySelector('#s-buyers') && !document.querySelector('#sections > #s-mine'); }));
  ok('…All counts only the open work (12 = rows in the open blocks)', await page.evaluate(() => [...document.querySelectorAll('#sections > div[id] .item')].length) === 12, await page.evaluate(() => [...document.querySelectorAll('#sections > div[id] .item')].length));
  await page.screenshot({ path: join(OUT, 'myday-rows-phone.png') });
  await page.screenshot({ path: join(OUT, 'myday-rows-phone-full.png'), fullPage: true });

  const shown = () => page.$$eval('#sections > div[id]', d => d.map(x => x.id));
  // Tap Calls due → only the calls and the campaign replies.
  await page.click('#stats [data-view="calls"]');
  ok('Tap “Calls due” → only the calls list (campaign replies are rows in it)', JSON.stringify(await shown()) === JSON.stringify(['s-follow']), await shown());
  ok('…the tile shows it is on', await page.$eval('#stats [data-view="calls"]', b => b.getAttribute('aria-pressed') === 'true'));
  ok('…Priya, Arjun, Sangeetha and Charan’s reply are listed, each with a Call button', await page.$eval('#s-follow', s => /Priya Venkatesh/.test(s.textContent) && /Arjun Mehta/.test(s.textContent) && /Sangeetha R/.test(s.textContent) && s.querySelectorAll('a[href^="tel:"]').length === 4));   // + Charan's campaign reply, a row of this list
  ok('…Charan’s reply says the next step (moved from Daily task)', /Next: Call them/.test(await page.textContent('#s-follow')), await page.textContent('#s-follow'));
  ok('…a tap on a row’s Call is counted on that lead (team activity)', await page.evaluate(() => { const a = document.querySelector('#s-follow [data-lead] a.callbtn'); const r = (window.__pinActivityResolvers || []).map(f => f(a)).find(Boolean); return !!(r && /^lead_/.test(r.fi)); }));
  ok('…Charan’s reply says what he asked', /Asked for a call after “November offers”/.test(await page.textContent('#s-follow')), await page.textContent('#s-follow'));
  // Priority (owner, 30 Nov): asked to call back (Priya's note "Call back…", Charan's reply) before other follow-ups.
  const order = await page.$$eval('#s-follow .grp-h, #s-follow .item b', els => els.map(e => e.textContent.replace(/\s+\d+$/, '').trim()));
  ok('…in priority groups: “Asked us to call back” (Priya, Charan) before “Other follow-ups” (Arjun, Sangeetha)', order.indexOf('Asked us to call back') === 0 && order.indexOf('Other follow-ups') > order.indexOf('Charan Campaign') && order.indexOf('Priya Venkatesh') < order.indexOf('Other follow-ups') && order.indexOf('Arjun Mehta') > order.indexOf('Other follow-ups'), JSON.stringify(order));
  ok('…a “Show everything” chip appears', await page.isVisible('#chips .mx-chip.clear') && /Show everything/.test(await page.textContent('#chips .mx-chip.clear')));
  ok('…and row 2 becomes the calls’ own slices', JSON.stringify(await page.$$eval('#chips .mx-chip:not(.clear)', b => b.map(x => x.textContent.replace(/\s+\d+$/, '').trim()))) === JSON.stringify(['All calls', 'Overdue', ...(sangLate ? [] : ['Later today']), 'Campaign replies']), await page.$$eval('#chips .mx-chip', b => b.map(x => x.textContent.trim())));
  await page.screenshot({ path: join(OUT, 'myday-rows-phone-calls.png') });
  // Tap the same tile again → everything.
  await page.click('#stats [data-view="calls"]');
  ok('Tap it again → everything is back', (await shown()).length >= 5 && !(await page.isVisible('#chips .mx-chip.clear')), await shown());
  // A chip: Overdue calls → only Priya.
  await page.click('#chips [data-view="overdue"]');
  ok('Chip “Overdue calls” → only the late ones', await page.$eval('#s-follow', (s, sl) => /Priya Venkatesh/.test(s.textContent) && /Sangeetha/.test(s.textContent) === sl, sangLate) && JSON.stringify(await shown()) === '["s-follow"]', await shown());
  await page.click('#chips .mx-chip.clear');
  ok('Clear all → back to everything', (await page.$eval('#chips [data-view="all"]', b => b.getAttribute('aria-pressed'))) === 'true');
  // Site visits, New leads, Approvals, Messages — each only its own.
  for (const [k, want, name] of [['visits', ['s-visits'], 'Mohammed Irfan'], ['new', ['s-newleads'], 'Naveen Untouched'], ['approve', ['s-approve'], 'Kavya'], ['messages', ['s-messages'], 'Weekend|Swami|Kavya']]) {
    await page.click(`#stats [data-view="${k}"]`);
    const ids = await shown();
    ok(`Tap “${k}” → ${want.join(', ')}`, want.every(w => ids.includes(w)) && ids.length <= want.length + 1, ids);
    ok(`…shows ${name}`, new RegExp(name).test(await page.textContent('#sections')));
    if (k === 'visits' && Date.now() > S.todayAt(16)) ok('…a visit past its time with no outcome says “to update”, with an Update button to the lead', /to update/.test(await tileSub('visits')) && /Time passed — say how it went/.test(await page.textContent('#s-visits')) && await page.$$eval('#s-visits a.btn', b => b.some(x => /Update/.test(x.textContent) && /lead=lead_r2/.test(x.getAttribute('href')))));
    if (k === 'visits') ok('…a visit says site visit or by phone, and who is going (nobody yet on Mohammed’s)', /site visit/.test(await page.textContent('#s-visits')) && /Nobody assigned yet/.test(await page.textContent('#s-visits')));
    await page.click(`#stats [data-view="${k}"]`);
  }
  ok('Old Backlog (20 days) is not a “new lead to contact”', !/Old Backlog/.test(await page.textContent('#sections')));
  ok('Nothing on My Day is listed twice', await page.evaluate(() => { const n = [...document.querySelectorAll('#sections .item a.bd[href*="lead="]')].map(a => a.getAttribute('href')); return n.length === new Set(n).size; }));
  // Narrow phone: still no sideways scroll.
  await page.setViewportSize({ width: 360, height: 760 });
  ok('360 px: still no sideways scroll', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.screenshot({ path: join(OUT, 'myday-rows-phone-360.png') });
  // Dark.
  const dk = await S.as('rameez', { viewport: { width: 390, height: 844 }, dark: true });
  await dk.page.goto(S.BASE + '/myday.html');
  await dk.page.waitForSelector('#stats .tile[data-view="calls"]');
  await S.until(() => dk.page.evaluate(() => !/–/.test(document.querySelector('#stats').textContent)), 30000);
  await dk.page.click('#stats [data-view="calls"]');
  await dk.page.screenshot({ path: join(OUT, 'myday-rows-phone-dark.png') });

  // ── Swami (admin), on a laptop ──
  const sw = await S.as('swami', { viewport: { width: 1280, height: 900 } });
  await sw.page.goto(S.BASE + '/myday.html');
  await sw.page.waitForSelector('#stats .tile[data-view="approve"]');
  await S.until(() => sw.page.evaluate(() => !/–/.test(document.querySelector('#stats').textContent)), 30000);
  ok('Laptop: all six tiles in one row', await sw.page.evaluate(() => { const t = [...document.querySelectorAll('#stats .tile')].map(e => e.getBoundingClientRect().top); return t.length === 6 && t.every(x => x === t[0]); }));
  const sApprove = Number(await sw.page.$eval('#stats [data-view="approve"] b', b => b.textContent));
  ok('Swami’s Approvals counts the office’s waiting requests and the property Rameez sent', sApprove >= 2, sApprove);
  await sw.page.click('#stats [data-view="approve"]');
  const sIds = await sw.page.$$eval('#sections > div[id]', d => d.map(x => x.id));
  ok('…tap → one Approvals section with the property Rameez added in it', sIds.includes('s-approve') && /New listing to approve: 1 BHK, Velachery/.test(await sw.page.textContent('#s-approve')), sIds);
  ok('Swami’s zero tiles are greyed', await sw.page.$eval('#stats [data-view="calls"]', b => b.classList.contains('zero')));
  await sw.page.screenshot({ path: join(OUT, 'myday-rows-laptop-approve.png') });
  await sw.page.click('#stats [data-view="approve"]');
  await sw.page.screenshot({ path: join(OUT, 'myday-rows-laptop.png') });
  // Swami opens Rameez's day: no Messages / My Tasks tiles (nobody reads another's chats).
  await sw.page.goto(S.BASE + '/myday.html?who=rameez@threepin.in');
  await S.until(() => sw.page.evaluate(() => /Rameez/.test(document.querySelector('#hello').textContent) && !/–/.test(document.querySelector('#stats').textContent)), 30000);
  ok('An admin viewing Rameez’s day: no Messages or My Tasks tile', await sw.page.evaluate(() => !document.querySelector('#stats [data-view="messages"]') && !document.querySelector('#stats a.tile.team')));
  ok('…but his calls count the same (4)', (await sw.page.$eval('#stats [data-view="calls"] b', b => b.textContent)) === '4');

  // ── Meta ad leads in My Day's counts (api/_meta-leads.js my-day; answered here by a stand-in) ──
  await S.db.collection('leads').doc('lead_p1').set({ tenantId: S.T, id: 'lead_p1', name: 'Visit Planned', phone: '9500000031', assignedAgent: 'rameez@threepin.in', stageId: 'site_visit', createdAt: now - 9 * 24 * H, updatedAt: now - 2 * 24 * H, lastActionType: 'stage', siteVisitAt: now + 2 * 24 * H, siteVisitStatus: 'scheduled', followUpAt: now + 2 * H, followUpNote: 'Confirm Saturday visit' });
  await S.db.collection('leads').doc('lead_p2').set({ tenantId: S.T, id: 'lead_p2', name: 'Wants Details', phone: '9500000032', assignedAgent: 'rameez@threepin.in', stageId: 'send_details', createdAt: now - 9 * 24 * H, updatedAt: now - 2 * 24 * H, lastActionType: 'stage', followUpAt: now - 3 * H, followUpNote: 'Send floor plan' });
  const ad = await S.as('rameez', { viewport: { width: 390, height: 844 } });
  await ad.ctx.route('**/api/meta-leads', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, at: Date.now(), items: [
    { a: 'rameez@threepin.in', k: 'p:919811100001', n: 'Ad Overdue', ph: '+91 98111 00001', pk: '919811100001', c: 'KDBMC001', kind: 'due', st: 'overdue', at: Date.now() - 26 * 3600000 },
    { a: 'rameez@threepin.in', k: 'p:919811100002', n: 'Ad Never Called', ph: '+91 98111 00002', pk: '919811100002', c: 'SHR0001', kind: 'new', at: Date.now() - 30 * 3600000, late: true },
    // Already Priya, his CRM lead (same number): her CRM row, not a second one.
    { a: 'rameez@threepin.in', k: 'p:919500000001', n: 'Priya V (ad)', ph: '9500000001', pk: '919500000001', c: 'KDBMC001', kind: 'due', st: 'today', at: Date.now() },
  ] }) }));
  await ad.page.goto(S.BASE + '/myday.html');
  await ad.page.waitForSelector('#stats .tile[data-view="calls"]');
  await S.until(() => ad.page.evaluate(() => !/–/.test(document.querySelector('#stats').textContent) && /Ad Overdue/.test(document.body.textContent)), 30000);
  const adN = k => ad.page.$eval(`#stats [data-view="${k}"] b`, b => b.textContent.trim());
  ok('Ad leads: a due ad follow-up is counted in Calls due (4 + 2 more leads + 1 ad)', (await adN('calls')) === '7', await adN('calls'));
  const groups = await ad.page.$$eval('#s-follow .grp-h', els => els.map(e => e.textContent.replace(/\s+\d+$/, '').trim()));
  ok('Calls in the broker’s order: visit planned › send more details › asked to call back › others', JSON.stringify(groups) === JSON.stringify(['Site visit planned — confirm it', 'Send more details', 'Asked us to call back', 'Other follow-ups']), JSON.stringify(groups));
  const firstTwo = await ad.page.$$eval('#s-follow .item b', els => els.slice(0, 2).map(e => e.textContent.trim()));
  ok('…the visit to confirm first, the details next', JSON.stringify(firstTwo) === JSON.stringify(['Visit Planned', 'Wants Details']), JSON.stringify(firstTwo));
  ok('…the ad lead due is with “Asked us to call back”', await ad.page.evaluate(() => { const els = [...document.querySelectorAll('#s-follow .grp-h, #s-follow .item b')].map(e => e.textContent.trim()); const g3 = els.findIndex(t => /^Asked us to call back/.test(t)), g4 = els.findIndex(t => /^Other follow-ups/.test(t)), a = els.indexOf('Ad Overdue'); return a > g3 && a < g4; }));
  ok('…a never-contacted ad lead in New leads to contact (3 + 1)', (await adN('new')) === '4', await adN('new'));
  ok('…its row says Meta ad lead and the property, with a Call button, and opens the Meta Ads page', await ad.page.evaluate(() => {
    const row = [...document.querySelectorAll('#s-follow .item')].find(i => /Ad Overdue/.test(i.textContent));
    return !!row && /Meta ad lead · KDBMC001/.test(row.textContent) && row.querySelector('a.bd').getAttribute('href') === '/ads' && !!row.querySelector('a[href^="tel:"]');
  }));
  ok('…someone who is already one of his CRM leads is not listed twice', !/Priya V \(ad\)/.test(await ad.page.textContent('#sections')));
  ok('…the late one counts in “Not contacted 1 day+”', /Not contacted 1 day\+ 2/.test(await ad.page.textContent('#chips')), await ad.page.textContent('#chips'));
  await ad.page.screenshot({ path: join(OUT, 'myday-rows-phone-ads.png') });
  for (const e of ad.page.__errors) errors.push(e);
  for (const p of [page, dk.page, sw.page]) for (const e of p.__errors) errors.push(e);
  if (page.__errors.length + dk.page.__errors.length + sw.page.__errors.length) console.log('    page errors:', [...page.__errors, ...dk.page.__errors, ...sw.page.__errors]);
} catch (e) {
  console.error(e); errors.push(String(e.message || e));
} finally {
  await S.stop();
}
console.log(errors.length ? `\n${errors.length} problem(s)` : '\nAll good');
process.exit(errors.length ? 1 : 0);
