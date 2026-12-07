// ═══════ Property landing pages (/p/<CODE>) — walkthrough + screenshots ═══════
// Renders real listings of every kind with api/_homes.js inside this process (rows from a sheet
// snapshot, photos from the live Drive folders), opens them in Chrome on a phone and a laptop,
// and checks what a visitor would hit: nothing sideways-scrolling, nothing covering a button,
// no tiny text, the photo viewer, the WhatsApp enquiry, the phone dock, the price in a visitor's
// own currency. Screenshots land in tests/out/homes.
//   node tests/homes-preview.mjs <rows.json> [CODE,CODE…]
// <rows.json>: the Inventory sheet's values (header row first), public columns are enough.
import { chromium } from 'playwright';
import http from 'node:http';
import { readFileSync, existsSync, statSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as homes from '../api/_homes.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(ROOT, 'tests/out/homes');
mkdirSync(OUT, { recursive: true });
// last run's screenshots go first, so a reviewer never mixes old and new
for (const f of readdirSync(OUT)) if (f.endsWith('.png')) unlinkSync(join(OUT, f));
const rowsFile = process.argv[2];
if (!rowsFile) { console.error('usage: node tests/homes-preview.mjs <rows.json> [CODES]'); process.exit(2); }
homes.setRowsLoader(async () => JSON.parse(readFileSync(rowsFile, 'utf8')));
const CODES = (process.argv[3] || 'ANNE002,KOTI0002,SALC0001,ANR006,MYLA0006,GOPR0001,MYLA001').split(',');

const errors = [];
const ok = (label, cond, detail) => {
  if (cond) console.log('  ok   ' + label);
  else { console.log('  FAIL ' + label + (detail !== undefined ? ' — ' + detail : '')); errors.push(label); }
};

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg', '.png': 'image/png', '.woff2': 'font/woff2' };
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, `http://${req.headers.host}`);
  const m = u.pathname.match(/^\/p\/([^/]+)$/);
  if (m) {
    const q = new URLSearchParams(u.search); q.set('op', 'home'); q.set('id', m[1]);
    const r = await homes.homePage(new Request(`http://${req.headers.host}/api/public-config?${q}`, { headers: { host: req.headers.host } }));
    res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(await r.text()); return;
  }
  const file = normalize(join(ROOT, decodeURIComponent(u.pathname)));
  if (!file.startsWith(ROOT) || !existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' }); res.end(readFileSync(file));
});
await new Promise(r => server.listen(0, r));
const BASE = `http://localhost:${server.address().port}`;

const browser = await chromium.launch({ channel: 'chrome' });
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const LAPTOP = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 };

// Everything a visitor can read or tap: is it at least 13px, and is the thing on top at its
// centre the element itself (so no header, dock or badge covers it)?
async function audit(page, label) {
  const r = await page.evaluate(() => {
    const vis = el => { const s = getComputedStyle(el); const b = el.getBoundingClientRect(); return s.visibility !== 'hidden' && s.display !== 'none' && b.width > 0 && b.height > 0 && !el.closest('[hidden], dialog:not([open]), .sr'); };
    let small = [];
    for (const el of document.querySelectorAll('body *')) {
      if (!vis(el)) continue;
      const direct = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
      if (!direct) continue;
      const fs = parseFloat(getComputedStyle(el).fontSize);
      if (fs < 13) small.push(`${el.tagName.toLowerCase()}.${el.className} ${fs}px "${el.textContent.trim().slice(0, 30)}"`);
    }
    const overflowX = document.scrollingElement.scrollWidth - innerWidth;
    return { small: small.slice(0, 5), overflowX };
  });
  ok(`${label}: no sideways scroll`, r.overflowX <= 1, `${r.overflowX}px too wide`);
  ok(`${label}: no text under 13px`, !r.small.length, r.small.join(' | '));
}
async function covered(page, label) {
  // Scroll each tappable thing into view and ask what is on top at its centre.
  const hits = await page.evaluate(async () => {
    const out = [];
    const els = [...document.querySelectorAll('main a.btn, main button, main input, main select, main h1, main h2, .foot a')]
      .filter(el => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0 && !el.closest('[hidden], dialog, .hero .strip') && getComputedStyle(el).visibility !== 'hidden'; });
    for (const el of els) {
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const b = el.getBoundingClientRect();
      const x = b.left + Math.min(b.width / 2, 20), y = b.top + b.height / 2;
      const top = document.elementFromPoint(x, y);
      const radioWrap = el.matches('input[type=radio]') && top && top.closest('label') === el.closest('label');
      if (top && !(el === top || el.contains(top) || top.contains(el) || radioWrap)) out.push(`${el.tagName.toLowerCase()}"${(el.textContent || el.name || '').trim().slice(0, 24)}" under ${top.tagName.toLowerCase()}.${top.className}`);
    }
    return out;
  });
  ok(`${label}: nothing covers a button, field or heading`, !hits.length, hits.slice(0, 4).join(' | '));
}

for (const code of CODES) {
  console.log(`\n${code}`);
  for (const [dev, opts] of [['phone', PHONE], ['laptop', LAPTOP]]) {
    const ctx = await browser.newContext({ ...opts, timezoneId: 'Asia/Kolkata', locale: 'en-IN' });
    const page = await ctx.newPage();
    const logs = [];
    page.on('pageerror', e => logs.push(e.message));
    page.on('console', m => { if (m.type() === 'error' && !/maps|googleusercontent|favicon|ERR_|net::/.test(m.text())) logs.push(m.text()); });
    const t0 = Date.now();
    const resp = await page.goto(`${BASE}/p/${code}`, { waitUntil: 'load' });
    const loadMs = Date.now() - t0;
    ok(`${dev}: page answers 200`, resp.status() === 200, resp.status());
    await page.waitForTimeout(600);
    const heroOk = await page.evaluate(() => { const i = document.querySelector('.shot img'); return !i || (i.complete && i.naturalWidth > 0); });
    ok(`${dev}: first photo loaded (${loadMs} ms to load)`, heroOk);
    await audit(page, dev);
    await page.screenshot({ path: join(OUT, `${code}-${dev}-top.png`) });
    await page.screenshot({ path: join(OUT, `${code}-${dev}-full.png`), fullPage: true });
    await covered(page, dev);
    // TOUR=1: one screenshot per screenful, scrolled like a visitor (the reveals play as they would)
    if (process.env.TOUR) {
      const h = opts.viewport.height, total = await page.evaluate(() => document.scrollingElement.scrollHeight);
      for (let y = 0, n = 1; y < total && n <= 16; y += Math.round(h * 0.9), n++) {
        await page.evaluate(t => scrollTo({ top: t, behavior: 'instant' }), y); await page.waitForTimeout(450);
        await page.screenshot({ path: join(OUT, `${code}-${dev}-tour-${String(n).padStart(2, '0')}.png`) });
      }
    }

    if (dev === 'phone') {
      // the dock: there from the first screen, still there mid-page, out of the way at the form
      const dockOn = () => page.$eval('[data-dock]', d => !d.classList.contains('off'));
      await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' })); await page.waitForTimeout(400);
      const atTop = await dockOn();
      // the header steps away reading down, comes back on the way up
      await page.mouse.wheel(0, 600); await page.waitForTimeout(500);
      const away = await page.$eval('[data-top]', h => h.classList.contains('away'));
      await page.mouse.wheel(0, -200); await page.waitForTimeout(500);
      const back = await page.$eval('[data-top]', h => !h.classList.contains('away'));
      ok('phone: header hides reading down, returns scrolling up', away && back, `away=${away} back=${back}`);
      await page.evaluate(() => { const d = document.querySelector('#details') || document.querySelector('#location') || document.querySelector('#similar') || document.querySelector('.intro-meta'); d.scrollIntoView({ behavior: 'instant' }); }); await page.waitForTimeout(700);
      const mid = await dockOn();
      await page.screenshot({ path: join(OUT, `${code}-${dev}-dock.png`) });
      await page.evaluate(() => document.querySelector('#enquire').scrollIntoView({ behavior: 'instant' })); await page.waitForTimeout(700);
      const atForm = await dockOn();
      ok('phone: dock shown at top and mid-page, hidden at the form', atTop && mid && !atForm, `top=${atTop} mid=${mid} form=${atForm}`);
      // the end of the page is never under the dock
      await page.evaluate(() => scrollTo({ top: document.scrollingElement.scrollHeight, behavior: 'instant' })); await page.waitForTimeout(700);
      const end = await page.evaluate(() => { const f = document.querySelector('.foot-links').getBoundingClientRect(); const d = document.querySelector('[data-dock]'); const db = d.getBoundingClientRect(); return { fb: f.bottom, dt: d.classList.contains('off') ? innerHeight : db.top }; });
      ok('phone: footer ends above the dock', end.fb <= end.dt + 1, JSON.stringify(end));
    }

    // the photo viewer
    if (await page.$('[data-open]')) {
      await page.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }));
      await page.click('.hero [data-open="0"]', { position: { x: 30, y: 30 } }).catch(async () => page.click('[data-open]'));
      await page.waitForTimeout(700);
      const open = await page.$eval('#viewer', d => d.open);
      const n0 = await page.$eval('[data-v-index]', e => e.textContent);
      await page.keyboard.press('ArrowRight'); await page.waitForTimeout(900);
      const n1 = await page.$eval('[data-v-index]', e => e.textContent);
      const imgOk = await page.evaluate(() => { const i = document.querySelectorAll('#viewer figure img')[1]; return !!(i && i.src); });
      // the photo fills the space without cropping, and "Ask about this photo" names it
      const fit = await page.evaluate(() => { const i = document.querySelectorAll('#viewer figure img')[1] || document.querySelector('#viewer figure img'); return getComputedStyle(i).objectFit; });
      const askHref = await page.$eval('[data-v-ask]', a => decodeURIComponent(a.href));
      await page.screenshot({ path: join(OUT, `${code}-${dev}-viewer.png`) });
      await page.keyboard.press('Escape'); await page.waitForTimeout(300);
      const closed = await page.$eval('#viewer', d => !d.open);
      const total = await page.evaluate(() => JSON.parse(document.getElementById('page-data').textContent).photos);
      ok(`${dev}: viewer opens at 1, arrow moves on, Esc closes`, open && n0 === '1' && (total < 2 || n1 === '2') && imgOk && closed, `open=${open} ${n0}→${n1} img=${imgOk} closed=${closed}`);
      ok(`${dev}: viewer photo uncropped; "Ask about this photo" names it`, fit === 'contain' && askHref.includes(`photo ${total < 2 ? 1 : 2} of ${total}`), `${fit} ${askHref.slice(-90)}`);
    }

    // the map: loads on request, and the "exact address" note stays under it
    if (await page.$('[data-map-load]')) {
      await page.route('https://maps.google.com/**', r => r.fulfill({ contentType: 'text/html', body: '<p>map</p>' }));
      await page.evaluate(() => document.querySelector('[data-map-load]').click());
      const m = await page.evaluate(() => { const b = document.querySelector('[data-map]'); return { iframe: !!b.querySelector('iframe'), note: (b.querySelector('p') || {}).textContent || '' }; });
      await page.evaluate(() => document.querySelector('[data-map]').scrollIntoView({ block: 'center', behavior: 'instant' }));
      await page.screenshot({ path: join(OUT, `${code}-${dev}-map.png`) });
      ok(`${dev}: the map opens and still says the exact address comes with a booking`, m.iframe && /^The pin shows the area, not the .* exact address when you book/.test(m.note), JSON.stringify(m));
    }

    // the enquiry: empty send shows errors; a filled one opens WhatsApp with everything in it
    await page.evaluate(() => { window.__opened = []; HTMLAnchorElement.prototype.click = function () { window.__opened.push(this.href); }; });
    await page.evaluate(() => document.querySelector('#enquire').scrollIntoView({ behavior: 'instant' }));
    await page.screenshot({ path: join(OUT, `${code}-${dev}-form.png`) });
    await page.click('[data-form] button[type=submit]');
    const errs = await page.$$eval('.err', es => es.filter(e => getComputedStyle(e).display !== 'none').length);
    ok(`${dev}: empty form shows both errors`, errs === 2, errs);
    await page.screenshot({ path: join(OUT, `${code}-${dev}-form-errors.png`) });
    await page.fill('#f-name', 'Ravi Kumar'); await page.fill('#f-phone', '98400 12345');
    const gone = await page.evaluate(() => JSON.parse(document.getElementById('page-data').textContent).gone);
    // Simple (owner, 7 Dec): a name, a number, one button — and at most one quiet link.
    const ctl = await page.evaluate(() => { const f = document.querySelector('[data-fields]'); const vis = e => e.offsetParent !== null; return { inputs: [...f.querySelectorAll('input:not([type=hidden]), select')].filter(vis).length, buttons: [...f.querySelectorAll('button')].filter(vis).map(b => b.textContent.trim()) }; });
    ok(`${dev}: the form is a name, a number and one button`, ctl.inputs === 3 && ctl.buttons.length <= 2 && ctl.buttons[0] === 'Continue on WhatsApp', JSON.stringify(ctl));
    if (!gone) {
      await page.click('[data-switch]');
      const t = await page.$eval('[data-form-title]', h => h.textContent);
      const l = await page.$eval('[data-switch]', b => b.textContent);
      ok(`${dev}: "Prefer a live video tour?" switches the form`, t === 'Book a live video tour' && l === 'Prefer to visit in person?', `${t} / ${l}`);
    }
    await page.click('[data-form] button[type=submit]');
    const opened = await page.evaluate(() => window.__opened);
    const msg = opened[0] ? decodeURIComponent(new URL(opened[0]).searchParams.get('text') || '') : '';
    ok(`${dev}: WhatsApp to 919080895163 with name, number, ref and link`, /wa\.me\/919080895163/.test(opened[0] || '') && msg.includes('Ravi Kumar') && msg.includes('+91 9840012345') && msg.includes(`Ref ${code}`) && msg.includes(`/p/${code}`) && (gone ? /similar/.test(msg) : /video tour/.test(msg)), msg.replace(/\n/g, ' / '));
    await page.waitForTimeout(900);   // the confirmation glides into view
    const doneShown = await page.evaluate(() => { const d = document.querySelector('[data-done]'), b = d.getBoundingClientRect(); return !d.hidden && document.querySelector('[data-fields]').hidden && b.top >= 0 && b.bottom <= innerHeight; });
    ok(`${dev}: the fields give way to a confirmation, in view`, doneShown);
    await page.screenshot({ path: join(OUT, `${code}-${dev}-form-done.png`) });
    ok(`${dev}: no script errors`, !logs.length, logs.join(' | '));
    await ctx.close();
  }
}

// A visitor in Dubai sees the price in dirhams and the form starts at +971; ad tags reach the message.
{
  const ctx = await browser.newContext({ ...PHONE, timezoneId: 'Asia/Dubai', locale: 'en-AE' });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/p/ANNE002?utm_source=instagram&utm_campaign=anna-nagar-villament&fbclid=abc`, { waitUntil: 'load' });
  await page.waitForTimeout(500);
  const fx = await page.evaluate(() => ({ shown: !document.querySelector('[data-fx]')?.hidden, text: document.querySelector('[data-fx-value]')?.textContent || '', cc: document.querySelector('[data-cc]').value,
    intent: document.querySelector('[data-form]').elements.intent.value, title: document.querySelector('[data-form-title]').textContent }));
  ok('Dubai visitor: price shown in AED, short', fx.shown && /^≈ AED\s[\d.]+M$/.test(fx.text), JSON.stringify(fx));
  ok('Dubai visitor: dial code +971', fx.cc === '+971', fx.cc);
  ok('Dubai visitor: the form starts at a video tour', fx.intent === 'video' && fx.title === 'Book a live video tour', JSON.stringify(fx));
  ok('Dubai visitor: the phone button says "Book a video tour", like the form', (await page.$eval('[data-dock-book]', a => a.textContent)) === 'Book a video tour');
  const href = await page.$eval('a[data-wa]', a => decodeURIComponent(a.href));
  ok('ad tags ride along in the quick WhatsApp message', href.includes('Source: instagram · anna-nagar-villament'), href.slice(-80));
  await page.screenshot({ path: join(OUT, 'ANNE002-dubai.png') });
  await ctx.close();
}

// Unknown code → a friendly page with search, not an error.
{
  const ctx = await browser.newContext(PHONE); const page = await ctx.newPage();
  const r = await page.goto(`${BASE}/p/NOPE999`);
  ok('unknown listing → 404 page with search', r.status() === 404 && !!(await page.$('form.search')));
  await page.screenshot({ path: join(OUT, 'not-found.png') });
  await ctx.close();
}

await browser.close(); server.close();
console.log(errors.length ? `\n${errors.length} FAILED` : '\nall ok');
process.exit(errors.length ? 1 : 0);
