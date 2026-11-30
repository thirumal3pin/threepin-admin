// ═══════ TEAM ACTIVITY — tracked on the real pages, reviewed by Thirumal ═══════
//
//   node tests/activity-preview.mjs
//
// The whole local stack (tests/_agent-stack.mjs): the real pages, rules and server, nothing live.
// An agent (Rameez, phone) works leads in the CRM — opens one, taps Call, writes a note, sets a
// follow-up; an admin (Swami, computer) opens a property. Their pages send what they did to
// /api/activity. Thirumal opens Team activity: the team board, Rameez's day, the week. Swami is
// refused the page and the menu entry. Screenshots in tests/out/activity-*.png.
import { startStack } from './_agent-stack.mjs';
import { activityAct } from '../api/_activity.js';
import { dayOf } from '../shared-assets/activity-core.js';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(fileURLToPath(new URL('..', import.meta.url)), 'tests/out');
mkdirSync(OUT, { recursive: true });
const errors = [];
const ok = (label, cond, detail) => {
  if (cond) console.log('  ok   ' + label);
  else { console.log('  FAIL ' + label + (detail !== undefined ? ' — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 600)) : '')); errors.push(label); }
};
const wait = ms => new Promise(r => setTimeout(r, ms));
const S = await startStack({ emuPort: 8496, webPort: 8597, rich: true });
const day = dayOf();
const docOf = uid => S.doc('activity', `${S.T}__${uid}__${day}`);
console.log('Team activity');
try {
  // ── the server's guard ──
  const fake = (key, extra = {}) => ({ uid: S.PEOPLE[key].uid, email: S.PEOPLE[key].email, email_verified: true, tenantId: S.T, role: S.PEOPLE[key].role === 'none' ? undefined : S.PEOPLE[key].role, ...extra });
  const res = async r => ({ status: r.status, body: await r.json() });
  let r = await res(await activityAct(fake('swami'), { action: 'board', day }));
  ok('An admin who is not Thirumal is refused the board', r.status === 403, r);
  r = await res(await activityAct(fake('rameez'), { action: 'person', uid: 'u_swami', day }));
  ok('…and so is an agent', r.status === 403, r);
  r = await res(await activityAct(fake('kavya'), { action: 'log', ev: [{ k: 'c', t: Date.now(), p: 'crm', v: 'kanban', l: 'Board' }, { k: 'c', t: 1, l: 'ancient' }, { k: 'zz', t: Date.now() }] }));
  ok('A log keeps only clean events', r.status === 200 && r.body.saved === 1, r);
  r = await res(await activityAct(fake('kavya'), { action: 'log', ev: [{ k: 'c', t: Date.now() - 5, p: 'crm', v: 'kanban', l: 'Board' }] }));
  const kd = await docOf('u_kavya');
  ok('…filed under the person and India day, one write per send', kd && kd.ev.length === 2 && kd.email === 'kavya@threepin.in' && kd.n === 2, kd);

  // ── Rameez works leads on his phone ──
  {
    const { page, ctx } = await S.as('rameez', { viewport: { width: 390, height: 844 }, touch: true });
    await page.goto(S.BASE + '/crm.html');
    ok('The tracker starts on the CRM for an agent', !!await S.until(() => page.evaluate(() => !!window.PinActivity), 20000));
    await S.until(() => page.evaluate(() => typeof openDetail === 'function' && typeof leads !== 'undefined' && leads.some(l => l.id === 'lead_r1')), 20000);
    await wait(6000);
    await page.evaluate(() => openDetail('lead_r1'));
    await wait(11000);
    ok('Opening a lead puts it in focus', (await page.evaluate(() => window.PinActivity.peek().focus)) ?.fi === 'lead_r1');
    // Call: the tel: link itself is not followed in the test.
    await page.evaluate(() => { addEventListener('click', e => { if (e.target.closest('a[href^="tel:"]')) e.preventDefault(); }); const b = document.getElementById('dpCallBtn'); if (b) b.click(); });
    await page.fill('#noteInput', 'Called, wants KK Nagar options by Friday');
    await page.evaluate(() => addNote());
    await wait(1500);
    await page.evaluate(() => { const l = leads.find(x => x.id === 'lead_r1'); addHistory(l, 'followup', 'Next follow-up set for <b>tomorrow</b>'); });
    await wait(6000);
    await page.evaluate(() => closeDetail());
    await wait(6000);
    await page.screenshot({ path: join(OUT, 'activity-rameez-crm.png') });
    await page.evaluate(() => window.PinActivity.flush());
    await wait(2000);
    if (page.__errors.length) errors.push(...page.__errors.map(e => 'rameez crm: ' + e));
    await ctx.close();
    const d = await docOf('u_rameez');
    const ev = (d && d.ev) || [];
    ok('Rameez’s day has his screens, with time on the lead', ev.some(e => e.k === 's' && e.fi === 'lead_r1' && e.a > 5000), ev.filter(e => e.k === 's'));
    ok('…the Call tap (as a tap and as a call)', ev.some(e => e.k === 'c' && e.x === 'tel') && ev.some(e => e.k === 'e' && e.a === 'call' && e.fi === 'lead_r1'), ev.filter(e => e.k !== 's'));
    ok('…the note, with the lead’s name', ev.some(e => e.k === 'e' && e.a === 'note' && e.fn === 'Priya Venkatesh'), ev.filter(e => e.k === 'e'));
    ok('…the follow-up', ev.some(e => e.k === 'e' && e.a === 'h:followup'));
    ok('…and nothing typed in a box', !JSON.stringify(ev).includes('KK Nagar options by Friday') || ev.filter(e => e.k === 'c').every(e => !/Friday/.test(e.l)), ev.filter(e => e.k === 'c').map(e => e.l));
  }

  // ── Swami opens a property on a computer, then moves page (no send in between) ──
  {
    const { page, ctx } = await S.as('swami', { viewport: { width: 1366, height: 900 } });
    await page.goto(S.BASE + '/dashboard.html');
    await S.until(() => page.evaluate(() => !!window.PinActivity), 30000);
    await S.until(() => page.evaluate(() => typeof openDetail === 'function' && typeof properties !== 'undefined' && properties.some(p => p.id === 'ANN010')), 20000);
    await wait(5000);
    await page.evaluate(() => openDetail('ANN010'));
    await wait(11000);
    ok('A property open is in focus', (await page.evaluate(() => window.PinActivity.peek().focus)) ?.ft === 'property');
    await page.goto(S.BASE + '/myday.html');
    ok('Moving page sends nothing yet: it is put aside on the device', await page.evaluate(() => Object.keys(localStorage).some(k => k.startsWith('pin.act.left.u_swami'))));
    const menu = await S.until(() => page.evaluate(() => document.querySelector('.rl-sec') && [...document.querySelectorAll('.rl-sec')].map(a => a.textContent.trim())), 15000);
    ok('Swami’s menu has no Team activity', menu && !menu.some(x => /Team activity/.test(x)), menu);
    await S.until(() => page.evaluate(() => !!window.PinActivity), 15000);
    await wait(6000);
    await page.evaluate(() => window.PinActivity.flush());
    await wait(2000);
    const d = await docOf('u_swami');
    ok('The next page sent what the last one put aside', d && d.ev.some(e => e.k === 's' && e.ft === 'property' && e.fi === 'ANN010'), d && d.ev.filter(e => e.k === 's'));
    await page.goto(S.BASE + '/activity.html');
    ok('Swami is told the page is not for him', !!await S.until(() => page.evaluate(() => /for Thirumal only/.test(document.body.textContent)), 15000));
    if (page.__errors.length) errors.push(...page.__errors.filter(e => !/403/.test(e)).map(e => 'swami: ' + e));
    await ctx.close();
  }

  // ── Thirumal reviews ──
  for (const [vp, tag] of [[{ width: 1440, height: 1000 }, 'desktop'], [{ width: 390, height: 844 }, 'phone']]) {
    const { page, ctx } = await S.as('thirumal', { viewport: vp, touch: tag === 'phone' });
    await page.goto(S.BASE + '/activity.html?day=' + day);   // before 11 am the page opens on yesterday
    const rows = await S.until(() => page.evaluate(() => document.querySelectorAll('#peopleTable tr[data-uid]').length), 20000);
    ok(`${tag}: the board lists the whole team`, rows === 5, rows);
    if (tag === 'desktop') {
      const menu = await page.evaluate(() => [...document.querySelectorAll('.rl-sec')].map(a => a.textContent.trim()));
      ok('Thirumal’s menu has Team activity', menu.some(x => /Team activity/.test(x)), menu);
      const rz = await page.evaluate(() => { const tr = document.querySelector('#peopleTable tr[data-uid="u_rameez"]'); return tr && { touches: Number(tr.dataset.touches), text: tr.textContent.replace(/\s+/g, ' ') }; });
      ok('Rameez’s row: touches, the call followed by a note', rz && rz.touches >= 3 && /1 noted after/.test(rz.text), rz);
      const tiles = await page.evaluate(() => document.getElementById('tiles').textContent.replace(/\s+/g, ' '));
      ok('Team tiles say who was not in the app, and who needs a look', /nothing in the app/.test(tiles) && /Need a look/.test(tiles), tiles);
      const groups = await page.evaluate(() => [...document.querySelectorAll('#peopleTable tbody[data-group]')].map(tb => tb.dataset.group + ':' + [...tb.querySelectorAll('tr[data-uid]')].map(r => r.dataset.uid).join(',')));
      ok('Rows are grouped; outside agents apart', groups.some(g => g.startsWith('agents:') && g.includes('u_rameez') && g.includes('u_kavya')), groups);
      await page.selectOption('#sort', 'touches');
      const first = await page.evaluate(() => document.querySelector('#peopleTable tbody[data-group="agents"] tr[data-uid]').dataset.uid);
      ok('Sorting by touches puts Rameez first among the agents, announced once', first === 'u_rameez' && /Sorted by touches/.test(await page.evaluate(() => document.getElementById('status').textContent)), first);
    }
    await page.screenshot({ path: join(OUT, `activity-board-${tag}.png`), fullPage: true });
    await page.click('#peopleTable tr[data-uid="u_rameez"] .ac-open');
    const tl = await S.until(() => page.evaluate(() => document.querySelectorAll('#plog li').length), 20000);
    ok(`${tag}: Rameez’s day opens with the activity log`, tl > 3, tl);
    const body = await page.evaluate(() => document.getElementById('pBody').textContent.replace(/\s+/g, ' '));
    ok(`${tag}: …the note and follow-up are in it, with the lead`, /Updated notes · Priya Venkatesh/.test(body) && /Follow-up set · Priya Venkatesh/.test(body), body.slice(0, 400));
    ok(`${tag}: …observations each say what to do`, /Observations and what to do/.test(body));
    ok(`${tag}: …his plan: follow-ups and today’s site visit`, /Site visits this day/.test(body) && /Mohammed Irfan/.test(body), body.match(/Their day’s plan.{0,300}/));
    ok(`${tag}: the URL holds the person`, new URL(page.url()).searchParams.get('uid') === 'u_rameez');
    await page.click('[data-for="plog"] [data-lf="work"]');
    const shown = await page.evaluate(() => [...document.querySelectorAll('#plog li')].filter(li => getComputedStyle(li).display !== 'none' && !li.classList.contains('ac-hr')).every(li => li.dataset.k === 'work'));
    ok(`${tag}: the log’s Work done filter shows only work done`, shown);
    await page.click('[data-for="plog"] [data-lf="all"]');
    ok(`${tag}: the day strip is drawn`, await page.evaluate(() => document.querySelectorAll('.ac-strip-b span').length > 0));
    await page.screenshot({ path: join(OUT, `activity-person-${tag}.png`), fullPage: true });
    await page.goBack();
    ok(`${tag}: Back returns to the team`, !!await S.until(() => page.evaluate(() => !document.getElementById('teamView').hidden && document.getElementById('personView').hidden), 8000));
    await page.click('[data-mode="week"]');
    await page.fill('#day', new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10));
    await page.dispatchEvent('#day', 'change');
    const wk = await S.until(() => page.evaluate(() => document.querySelectorAll('#weekTable .ac-dot[data-uid]').length), 20000);
    ok(`${tag}: the week shows days worked`, wk >= 2, wk);
    ok(`${tag}: …and the staffing chart`, await page.evaluate(() => document.querySelectorAll('#coverage li').length >= 10));
    await page.screenshot({ path: join(OUT, `activity-week-${tag}.png`), fullPage: true });
    if (page.__errors.length) errors.push(...page.__errors.map(e => `thirumal ${tag}: ` + e));
    await ctx.close();
  }

  // ── the off switch ──
  r = await res(await activityAct(fake('thirumal'), { action: 'settings', off: true }));
  ok('Thirumal can switch tracking off', r.body.off === true, r);
  r = await res(await activityAct(fake('kavya'), { action: 'log', ev: [{ k: 'c', t: Date.now(), l: 'x' }] }));
  ok('…and the pages are told to stop', r.body.off === true, r);
  await activityAct(fake('thirumal'), { action: 'settings', off: false });
} catch (e) {
  console.error(e);
  errors.push('crashed: ' + e.message);
} finally {
  await S.stop();
}
console.log(errors.length ? `\n${errors.length} problem(s):\n - ` + errors.join('\n - ') : '\nAll good.');
process.exit(errors.length ? 1 : 0);
