// ═══════ TEAM ACTIVITY — does every tappable thing on every page get logged, with a sensible name? ═══════
//
//   node tests/activity-taps-audit.mjs            (needs JAVA_HOME, like the other stack tests)
//
// On the local stack, as an admin on a computer and as an agent on a phone, every page (and the main
// panels: a lead, a property, an ad lead) is opened and every visible thing a finger or mouse can tap
// is listed: anything with a pointer cursor, a button/link role, or a tab stop. For each, the tracker is
// asked (PinActivity.probe) whether a tap there would be kept and under what label.
// Fails on: a tappable thing the tracker would not log; a label that names nothing ('(unnamed)', an icon
// class, a lone symbol, a bare number); a label carrying a phone number.
import { startStack } from './_agent-stack.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(fileURLToPath(new URL('..', import.meta.url)), 'tests/out');
mkdirSync(OUT, { recursive: true });
const S = await startStack({ emuPort: 8498, webPort: 8599, rich: true });
const problems = [];
const report = [];
const wait = ms => new Promise(r => setTimeout(r, ms));

// What to open on each page so its panels are on screen too.
const PLAN = {
  thirumal: { vp: { width: 1440, height: 1000 }, pages: [
    ['/crm.html', null], ['/crm.html', 'lead'], ['/crm.html?nav=followups', null], ['/crm.html?nav=today', null], ['/crm.html?nav=tasks', null],
    ['/crm.html?nav=meta-leads', null], ['/crm.html?nav=campaigns', null], ['/dashboard.html', null], ['/dashboard.html', 'property'],
    ['/property.html?id=ANN010', null], ['/myday.html', null], ['/messages.html', null], ['/match.html', null], ['/attendance.html', null],
    ['/team.html', null], ['/activity.html', null],
  ] },
  rameez: { vp: { width: 390, height: 844 }, touch: true, pages: [
    ['/myday.html', null], ['/crm.html', null], ['/crm.html', 'lead'], ['/dashboard.html', null], ['/dashboard.html', 'property'],
    ['/messages.html', null], ['/mylistings.html', null], ['/match.html', null], ['/attendance.html', null],
  ] },
};

const AUDIT = () => {
  const P = window.PinActivity;
  if (!P || !P.probe) return { error: 'no tracker' };
  const vis = el => { const r = el.getBoundingClientRect(); if (r.width < 4 || r.height < 4) return false; const s = getComputedStyle(el); return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05; };
  const all = [...document.querySelectorAll('body *')].filter(el => !el.closest('[hidden],[aria-hidden="true"]') && vis(el));
  const tappable = all.filter(el => {
    const s = getComputedStyle(el);
    if (el.matches('input[type="text"],input[type="search"],input[type="email"],input[type="tel"],input[type="number"],input[type="date"],input[type="time"],input[type="datetime-local"],textarea,input:not([type])')) return false;   // typing, not tapping
    const role = el.getAttribute('role');
    return s.cursor === 'pointer' || el.matches('a[href],button,select,summary,input,[onclick]') || ['button', 'tab', 'link', 'menuitem', 'option', 'switch', 'checkbox', 'radio'].includes(role);
  });
  // Keep the outermost tappable thing (a button's icon is the same tap as the button).
  const top = tappable.filter(el => !tappable.some(o => o !== el && o.contains(el) && (o.matches('a[href],button,[role="button"],[role="tab"],summary,[onclick],[data-item],label') )));
  const BAD = /^(\(unnamed\)|[a-z]+-[a-z-]+|.|\d+|[•·×✕✖︎→←›‹+\-]+)$/;
  const rows = top.map(el => {
    const r = P.probe(el);
    const desc = el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : '');
    const text = (el.getAttribute('aria-label') || el.innerText || el.title || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    return { desc, text, kept: r.kept, label: r.label, bad: r.kept && (BAD.test(r.label) || r.label.length < 2), phone: /\d{6,}/.test(r.label.replace(/\s/g, '')) };
  });
  return { n: rows.length, missed: rows.filter(r => !r.kept), bad: rows.filter(r => r.bad), phone: rows.filter(r => r.phone), sample: rows.slice(0, 400) };
};

try {
  for (const [who, plan] of Object.entries(PLAN)) {
    const { page, ctx } = await S.as(who, { viewport: plan.vp, touch: !!plan.touch });
    for (const [path, open] of plan.pages) {
      await page.goto(S.BASE + path);
      await S.until(() => page.evaluate(() => !!(window.PinActivity && window.PinActivity.probe)), 20000);
      await wait(3500);
      if (open === 'lead') await page.evaluate(() => { const l = (window.leads || []).find(x => x && x.name); if (l && typeof openDetail === 'function') openDetail(l.id); });
      if (open === 'property') await page.evaluate(() => { const p = (window.properties || []).find(x => x && x.id); if (p && typeof openDetail === 'function') openDetail(p.id); });
      if (open) await wait(2000);
      // Open every <details> and the menu drawer on phones, so what is inside is seen too.
      await page.evaluate(() => { document.querySelectorAll('details').forEach(d => { d.open = true; }); });
      const r = await page.evaluate(AUDIT);
      const tag = `${who} ${path}${open ? ' + ' + open : ''}`;
      if (r.error) { console.log(`FAIL ${tag}: ${r.error}`); problems.push(`${tag}: ${r.error}`); continue; }
      report.push({ tag, ...r });
      const uniq = list => [...new Map(list.map(x => [x.desc + '|' + x.text + '|' + x.label, x])).values()];
      const missed = uniq(r.missed), bad = uniq(r.bad), phone = uniq(r.phone);
      console.log(`${missed.length || bad.length || phone.length ? 'FAIL' : 'ok  '} ${tag}: ${r.n} tappable · ${missed.length} not logged · ${bad.length} badly named · ${phone.length} with a number`);
      for (const m of missed.slice(0, 12)) console.log(`       not logged: ${m.desc} “${m.text}”`);
      for (const b of bad.slice(0, 12)) console.log(`       badly named: ${b.desc} “${b.text}” → “${b.label}”`);
      for (const p of phone.slice(0, 5)) console.log(`       number in label: ${p.desc} → “${p.label}”`);
      if (missed.length || bad.length || phone.length) problems.push(tag);
    }
    await ctx.close();
  }
} catch (e) { console.log('FAIL crashed: ' + e.message); problems.push('crashed: ' + e.message); }
finally { await S.stop(); }
writeFileSync(join(OUT, 'activity-taps-audit.json'), JSON.stringify(report, null, 1));
console.log(problems.length ? `\n${problems.length} page(s) with problems — details above and in tests/out/activity-taps-audit.json` : '\nEvery tappable thing is logged with a sensible name.');
process.exit(problems.length ? 1 : 0);
