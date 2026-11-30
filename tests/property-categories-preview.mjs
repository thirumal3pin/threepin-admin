// ═══════ INVENTORY — THE CATEGORY ROWS (counts that filter) ═══════
//
//   node tests/property-categories-preview.mjs [output-dir]     (serves the repo itself; no server needed)
//
// The owner, 30 Nov 2026: "property categorisation, counts of each categorisation" — Residential buy ·
// Residential rent · Commercial buy · Commercial rent, land and plots under buy, sold and rented kept
// out of the counts with their own button, first two rows with counts that filter, as on Meta Ads
// Leads, and mobile friendly. Drives the REAL dashboard.html with the inventory snapshot plus a few
// rentals and sold ones; every count is checked against shared-assets/property-category.js run over
// the same list, every tap must show exactly that many cards, and the page never scrolls sideways.
import { chromium } from '@playwright/test';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };

const OUT = (process.argv[2] || 'tests/out/categories') + '/';
mkdirSync(OUT, { recursive: true });
const SNAP = JSON.parse(readFileSync('tests/fixtures/properties-snapshot.json', 'utf8'));
const EXTRA = [
  { id: 'R1', propertyCode: 'RENT001', name: '3BHK for rent in Anna Nagar', type: 'Apartment', availability: 'Available for Rent', startingPrice: '₹65,000 / month', status: 'Ready to Move', location: 'Anna Nagar' },
  { id: 'R2', propertyCode: 'KDBMC001', name: 'Commercial Building for Rent', type: 'Commercial Building', availability: 'Available for Rent', startingPrice: '₹4,50,000 per month', status: 'Ready to Move', location: 'Kodambakkam' },
  { id: 'R3', propertyCode: 'OFF001', name: 'Office space, Nungambakkam', type: 'Commercial Office', saleType: 'Rental', startingPrice: '₹1,80,000/month', status: 'Ready to Move', location: 'Nungambakkam' },
  { id: 'S1', propertyCode: 'SHOP01', name: 'Showroom on Usman Road', type: 'Commercial Space', saleType: 'Resale', startingPrice: '₹6 Cr', status: 'Ready to Move', location: 'T Nagar' },
  { id: 'X1', propertyCode: 'RNTD01', name: '2BHK, Porur', type: 'Apartment', availability: 'Rented out', startingPrice: '₹30,000 / month', status: 'Ready to Move', location: 'Porur' },
  { id: 'X2', propertyCode: 'SOLD01', name: 'Villa, ECR', type: 'Villa', availability: 'Sold', soldOut: true, startingPrice: '₹4 Cr', status: 'Ready to Move', location: 'ECR' },
  { id: 'U1', propertyCode: 'UNK001', name: 'Something in Adyar', type: 'Residential', startingPrice: '₹2 Cr', status: 'Ready to Move', location: 'Adyar' },
];
const DATA = SNAP.concat(EXTRA);
new Function(readFileSync('shared-assets/property-category.js', 'utf8'))();
const C = globalThis.PinCategory;
const want = C.counts(DATA, 'all');

const errors = [];
const ok = (label, cond, detail) => { if (cond) console.log('  ok   ' + label); else { console.log('  FAIL ' + label + (detail !== undefined ? ' — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : '')); errors.push(label); } };

const b = await chromium.launch();
for (const [name, vp, dark] of [['laptop', { width: 1366, height: 900 }, false], ['phone', { width: 390, height: 844 }, false], ['phone-dark', { width: 390, height: 844 }, true]]) {
  console.log('\n' + name);
  const ctx = await b.newContext({ viewport: vp, deviceScaleFactor: 1, colorScheme: dark ? 'dark' : 'light' });
  const p = await ctx.newPage();
  p.on('pageerror', e => errors.push(`${name}: ${String(e).slice(0, 300)}`));
  // The repo is served straight from disk (no server to start); Firebase is never reached.
  await p.route('**/*', r => {
    const u = new URL(r.request().url());
    if (u.hostname !== 'inv.local') return /fonts\.googleapis|cdnjs/.test(u.hostname) ? r.continue() : r.abort();
    if (u.pathname === '/dashboard-assets/firebase-sync.js') return r.abort();
    const f = join(ROOT, decodeURIComponent(u.pathname));
    if (!existsSync(f)) return r.fulfill({ status: 404, body: '' });
    return r.fulfill({ contentType: TYPES[extname(f)] || 'application/octet-stream', body: readFileSync(f) });
  });
  await p.goto('http://inv.local/dashboard.html', { waitUntil: 'domcontentloaded' });
  await p.waitForFunction(() => typeof window.init === 'function' && !!window.PinCategory);
  await p.evaluate(data => {
    window.dashboardFirebase = { saveProperty: () => Promise.resolve(), deleteProperty: () => Promise.resolve(), getPropertyNotes: () => Promise.resolve([]), savePropertyNote: () => Promise.resolve(),
      deletePropertyNote: () => Promise.resolve(), getInternalNotes: () => Promise.resolve([]), saveInternalNote: () => Promise.resolve(), deleteInternalNote: () => Promise.resolve(),
      saveChanges: () => Promise.resolve(), getChanges: () => Promise.resolve([]), setChangeApplied: () => Promise.resolve(), sellerQueue: () => Promise.resolve([]) };
    window.dashboardAuth = { getTenantId: () => 't_test', getUserEmail: () => 'test@example.com', getIdToken: () => Promise.resolve(null), logout: () => {} };
    window.onDashboardAuthChange({ uid: 'test' });
    window.applyPropertiesSnapshot(data);
  }, DATA);
  await p.waitForSelector('#catRows .cat-tile');
  await p.waitForTimeout(300);
  const shown = () => p.$eval('#rCnt', el => (el.textContent.match(/Showing (\d+)|(\d+) properties/) || []).slice(1).find(Boolean)).then(Number);
  const tileN = k => p.$eval(`#catRows [data-cat="${k}"] b`, el => Number(el.textContent));
  const chipN = k => p.$eval(`#catRows [data-chip="${k}"] span`, el => Number(el.textContent)).catch(() => null);

  ok('Row 1: All available and the four categories, in order', JSON.stringify(await p.$$eval('#catRows .cat-tile .cat-l', e => e.map(x => x.textContent))) === JSON.stringify(['All available', 'Residential buy', 'Residential rent', 'Commercial buy', 'Commercial rent']));
  ok(`…counts as the rules give them (${JSON.stringify(want.byCat)})`, (await tileN('all')) === want.byCat.all && (await tileN('res-buy')) === want.byCat['res-buy'] && (await tileN('res-rent')) === want.byCat['res-rent'] && (await tileN('com-buy')) === want.byCat['com-buy'] && (await tileN('com-rent')) === want.byCat['com-rent']);
  ok('…the four categories add up to All available', want.byCat['res-buy'] + want.byCat['res-rent'] + want.byCat['com-buy'] + want.byCat['com-rent'] === want.byCat.all);
  ok('…sold and rented are not counted, and the All tile says so', new RegExp(want.sold + ' sold / rented not counted').test(await p.textContent('#catRows [data-cat="all"]')), await p.textContent('#catRows [data-cat="all"]'));
  ok('…by default the grid shows only what is available', (await shown()) === want.byCat.all, String(await shown()));
  ok('Row 2: types, readiness, new / resale, sold / rented, needs details — each with a count', (await chipN('type:Apartment')) > 0 && (await chipN('ready')) > 0 && (await chipN('sold')) === want.sold && (await chipN('needs')) >= 1);
  // Each category: the tap shows exactly its count, and row 2 follows it.
  for (const k of ['res-buy', 'res-rent', 'com-buy', 'com-rent']) {
    await p.click(`#catRows [data-cat="${k}"]`);
    await p.waitForTimeout(150);
    ok(`tap ${k}: the grid shows exactly ${want.byCat[k]}`, (await shown()) === want.byCat[k], String(await shown()));
    ok('…the tile is on, and "All" in row 2 is that category', (await p.$eval(`#catRows [data-cat="${k}"]`, e => e.getAttribute('aria-pressed'))) === 'true' && (await chipN('all')) === want.byCat[k]);
  }
  // Commercial rent holds the rentals: KDBMC001 and the office.
  await p.click('#catRows [data-cat="com-rent"]');   // on already → off
  await p.click('#catRows [data-cat="com-rent"]');
  await p.waitForTimeout(150);
  const crCards = await p.evaluate(() => document.getElementById('main').textContent);
  ok('Commercial rent lists the commercial building and the office for rent', /KDBMC001|Commercial Building for Rent/.test(crCards) && /Office space, Nungambakkam/.test(crCards));
  // Tap again → back to everything.
  await p.click('#catRows [data-cat="com-rent"]');
  await p.waitForTimeout(150);
  ok('tapping the tile that is on goes back to All available', (await shown()) === want.byCat.all && (await p.$eval('#catRows [data-cat="all"]', e => e.getAttribute('aria-pressed'))) === 'true');
  // Sold / rented, and Needs details.
  await p.click('#catRows [data-chip="sold"]');
  await p.waitForTimeout(150);
  ok(`“Sold / rented” shows only those (${want.sold})`, (await shown()) === want.sold, String(await shown()));
  ok('…and a “Show everything” chip appears', await p.isVisible('#catRows .cat-chip.clear'));
  await p.click('#catRows .cat-chip.clear');
  await p.waitForTimeout(150);
  await p.click('#catRows [data-chip="needs"]');
  await p.waitForTimeout(150);
  ok('“Needs details” lists what the rules could not place (the one typed only “Residential”)', /Something in Adyar/.test(await p.evaluate(() => document.getElementById('main').textContent)));
  await p.click('#catRows .cat-chip.clear');
  await p.waitForTimeout(150);
  // A type inside a category, with the search still working on top.
  await p.click('#catRows [data-cat="res-buy"]');
  await p.click('#catRows [data-chip="type:Villa"]');
  await p.waitForTimeout(150);
  ok('Residential buy → Villa shows only villas for sale', (await shown()) === (await chipN('type:Villa')) && (await shown()) > 0, String(await shown()));
  await p.screenshot({ path: `${OUT}${name}-villa.png` });
  ok('…the chip that is on and “Show everything” are both on screen', await p.evaluate(() => { const r = e => e.getBoundingClientRect(); const on = r(document.querySelector('#catRows .cat-chip[aria-pressed="true"]:not([data-chip="all"])')), cl = r(document.querySelector('#catRows .cat-chip.clear')); return on.left >= 0 && on.left < innerWidth - 20 && cl.left >= 0 && cl.right <= innerWidth; }));
  await p.click('#catRows .cat-chip.clear');
  await p.waitForTimeout(150);
  ok('the header no longer repeats Ready / Upcoming (the chips say them); only the total', !(await p.$('#cR')) && !(await p.$('#cU')) && (await p.$eval('#cT', e => Number(e.textContent))) === DATA.length);
  await p.click('#catRows [data-cat="res-buy"]');
  await p.waitForTimeout(150);
  const sum = await p.$$eval('#catRows .cat-chip[data-chip^="type:"] span, #catRows .cat-chip[data-chip="needs"] span', e => e.reduce((a, x) => a + Number(x.textContent), 0));
  ok('Residential buy: the type chips (with “Type not set”) add up to the tile', sum === want.byCat['res-buy'], `${sum} vs ${want.byCat['res-buy']}`);
  ok('…the closed chip says “Sold” in a buy category, after a divider', /^Sold /.test((await p.textContent('#catRows [data-chip="sold"]')).trim()) && !!(await p.$('#catRows .cat-div')));
  await p.click('#catRows .cat-chip.clear');
  await p.waitForTimeout(150);
  ok('the old Ready / Upcoming / type / Hide Sold Out buttons are gone', !(await p.$('#statusFilters')) && !(await p.$('#typeFilters')) && !(await p.$('#soldOutToggle')));
  ok('tiles and chips are big enough to tap (≥ 36 px; 44 on touch)', await p.evaluate(() => [...document.querySelectorAll('#catRows .cat-tile, #catRows .cat-chip')].every(e => e.getBoundingClientRect().height >= 36)));
  ok('the page never scrolls sideways', await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  if (vp.width < 600) ok('phone: three tiles a row, every count on screen', await p.evaluate(() => { const t = [...document.querySelectorAll('#catRows .cat-tile')].map(e => e.getBoundingClientRect()); return t[0].top === t[2].top && t[3].top > t[0].top && t.every(r => r.right <= innerWidth); }));
  else ok('laptop: all five tiles in one row', await p.evaluate(() => { const t = [...document.querySelectorAll('#catRows .cat-tile')].map(e => e.getBoundingClientRect().top); return t.every(x => x === t[0]); }));
  await p.evaluate(() => document.getElementById('catRows').scrollIntoView({ block: 'start' }));
  await p.screenshot({ path: `${OUT}${name}.png` });
  await ctx.close();
}
await b.close();
console.log(errors.length ? `\n${errors.length} problem(s):\n  ` + errors.join('\n  ') : '\nAll good');
process.exit(errors.length ? 1 : 0);
