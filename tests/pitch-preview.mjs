// ═══════ PITCH TO MATCHING CLIENTS — PREVIEW / SMOKE TEST ═══════
// Opens the REAL dashboard.html and propertytrack.html in Chromium (firebase-sync.js swapped for an
// in-memory stand-in) and walks the job the box is for: open a property → Matching Buyers → read the
// message → change a word → copy it (whole, and as one line for a template) → copy the buyers'
// numbers for a broadcast. Also: a sold property warns, a Shoot-board card not yet in the
// inventory gets a pitch without a page link, and nothing scrolls sideways on a phone.
//
//   node tests/pitch-preview.mjs [out-dir]
import { chromium } from 'playwright';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = process.argv[2] || 'tests/out/pitch';
mkdirSync(OUT, { recursive: true });
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const T = 't_3pinrealty', NOW = Date.now(), D = 864e5;
const J = v => JSON.stringify(v);

// Real Inventory rows → the dashboard's `properties` records (api/_inventory-shared.js field names).
const rows = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/pitch-rows.json'), 'utf8'));
const asProperty = (id, r) => {
  const c = String(r.compound || '').split('|').map(s => s.trim().replace(/^-$/, ''));
  return {
    id, tenantId: T, propertyCode: r.code, name: r.title, zone: r.zone, location: r.location, config: r.config,
    type: c[0] || '', saleType: c[1] || '', constructionStage: c[2] || '', status: /ready/i.test(c[2] || '') ? 'Ready to Move' : 'Under Construction',
    possession: c[3] || '', propertyAge: c[4] || '', availability: r.availability, startingPrice: r.price, pricePerSqft: r.rate || '',
    totalLandArea: r.land || '', sqftRange: r.builtUp || '', uds: r.uds || '', carpetArea: r.carpet || '', totalFloors: r.floors || '',
    floorNo: r.floorNo || '', facing: r.facing || '', furnishing: r.furnishing || '', connectivity: r.metro || '', nearbyLandmark: r.landmarks || '',
    highlights: r.highlights || '', amenities: r.amenities || '', parking: r.parkingNo || '', parkingType: r.parkingType || '',
    vastu: r.vastu || '', bathrooms: r.baths || '', contactName: 'Swaminathan', contactNumber: '9080895163', createdAt: NOW - 9 * D
  };
};
const PROPERTIES = [asProperty('p1', rows.ANNE002), asProperty('p2', rows.MYLA001), asProperty('p3', rows.SALC0001)];

const LEADS = [
  { id: 'l1', tenantId: T, name: 'Karthik R', phone: '98400 12345', enquiryType: 'Buyer', propertyInterest: '3 BHK in Anna Nagar East, villament or independent floor', budget: '4 Cr', stageId: 'new', createdAt: NOW - 20 * D, updatedAt: NOW - 3 * D },
  { id: 'l2', tenantId: T, name: 'Divya S', phone: '+91 97890 55555', enquiryType: 'Buyer', propertyInterest: '3 BHK Anna Nagar, terrace, semi furnished', budget: '3.8 Cr', stageId: 'options', createdAt: NOW - 40 * D, updatedAt: NOW - 8 * D },
  { id: 'l3', tenantId: T, name: 'Arun (NRI Dubai)', phone: '919884011111', enquiryType: 'Buyer', propertyInterest: '3 BHK Anna Nagar 4.2 Cr', budget: '4.2 Cr', stageId: 'new', createdAt: NOW - 70 * D, updatedAt: NOW - 30 * D },
  { id: 'l4', tenantId: T, name: 'Plot seeker', phone: '9000000004', enquiryType: 'Buyer', propertyInterest: 'plot in Anna Nagar only, no apartments', budget: '4 Cr', stageId: 'new', createdAt: NOW - 10 * D, updatedAt: NOW - 2 * D },
  { id: 'l5', tenantId: T, name: 'Same number twice', phone: '9840012345', enquiryType: 'Buyer', propertyInterest: '3 BHK Anna Nagar East', budget: '4 Cr', stageId: 'new', createdAt: NOW - 5 * D, updatedAt: NOW - D }
];

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };
const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
const errors = [];
const API_CALLS = [];
const ok = (label, cond, detail) => {
  if (cond) console.log('  ok   ' + label);
  else { console.log('  FAIL ' + label + (detail !== undefined ? ' — ' + detail : '')); errors.push(label + (detail !== undefined ? ' — ' + detail : '')); }
};

async function open(host, path, stubPath, stubBody, viewport) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2 });
  await ctx.addInitScript(() => {
    try { localStorage.clear(); } catch (e) {}
    // The harness is plain http, where the Async Clipboard API does not exist: record what is copied.
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async t => { window.__copied = t; } } });
    window.open = (u) => { window.__opened = u; return null; };
  });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(`${host} ${viewport.width}px pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|net::ERR|fonts\.googleapis|cdnjs/.test(m.text())) errors.push(`${host} ${viewport.width}px console: ${m.text()}`); });
  page.on('dialog', d => d.accept());
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname !== host) return route.abort();
    if (url.pathname === stubPath) return route.fulfill({ contentType: 'text/javascript', body: stubBody });
    // The server half (api/_pitch.js), stood in: rewrite drops any line the instruction names; save
    // and clear answer as the real one does.
    if (url.pathname === '/api/bot-test-message') {
      const body = JSON.parse(route.request().postData() || '{}');
      API_CALLS.push(body);
      const out = body.action === 'rewrite' ? { ok: true, text: body.text.split('\n').filter(l => !/terrace/i.test(l)).join('\n'), note: '' }
        : body.action === 'save' ? { ok: true, pitch: { text: body.text, basis: body.basis, how: body.how, instruction: body.instruction, by: 'office@example.com', byName: 'Office', at: Date.now(), rev: 1 } }
        : { ok: true, pitch: null };
      return route.fulfill({ contentType: 'application/json', body: JSON.stringify(out) });
    }
    const file = join(ROOT, decodeURIComponent(url.pathname));
    if (!existsSync(file)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType: TYPES[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
  });
  await page.goto(`http://${host}/${path}`);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 20000 });
  await page.waitForTimeout(300);
  return page;
}

const DASH_STUB = `
window.dashboardFirebase = {
  saveProperty: async () => {}, deleteProperty: async () => {},
  getPropertyNotes: async () => [], savePropertyNote: async () => {}, deletePropertyNote: async () => {},
  getInternalNotes: async () => [], saveInternalNote: async () => {}, deleteInternalNote: async () => {},
  saveChanges: async () => {}, getChanges: async () => [],
  getLeads: async () => ${J(LEADS)},
  subscribeToProperty: () => () => {}
};
window.dashboardAuth = { login: async () => {}, logout: async () => {}, getIdToken: async () => 'x', getTenantId: () => '${T}' };
setTimeout(() => {
  if (window.onDashboardAuthChange) window.onDashboardAuthChange({ email: 'office@example.com' });
  if (window.onPinTenantReady) window.onPinTenantReady('${T}');
  window.applyPropertiesSnapshot(${J(PROPERTIES)});
  window.__ready = true;
}, 0);
`;

async function toBuyers(page, id) {
  await page.evaluate(i => window.openDetail(i), id);
  await page.waitForTimeout(150);
  await page.evaluate(() => [...document.querySelectorAll('.dp-tab')].find(t => /Matching Buyers/.test(t.textContent)).click());
  await page.waitForFunction(() => { const t = document.querySelector('#dpPitch .pp-text'); return t && t.value.length > 20; }, null, { timeout: 10000 });
  await page.waitForFunction(() => /worth calling|No buyer/i.test(document.getElementById('dpMatches').textContent || ''), null, { timeout: 10000 });
  await page.waitForTimeout(250);
}

console.log('\nProperty dashboard — Matching Buyers → Pitch to matching clients');
for (const vp of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
  const tag = vp.width < 600 ? 'phone' : 'laptop';
  const page = await open('dash.local', 'dashboard.html', '/dashboard-assets/firebase-sync.js', DASH_STUB, vp);
  await toBuyers(page, 'p1');

  const s = await page.evaluate(() => {
    const box = document.getElementById('dpPitch'), m = document.getElementById('dpMatches');
    const r = box.getBoundingClientRect();
    return {
      title: box.querySelector('.pp-title').textContent, text: box.querySelector('.pp-text').value,
      // The broadcast list: strong and worth-a-call rows only, each number once.
      want: new Set([...m.querySelectorAll('.pm-row.strong:not(.out), .pm-row.good:not(.out)')].map(r => ((r.textContent.replace(/\s/g, '').match(/(\d{10})(?!\d)/) || [])[1])).filter(Boolean)).size,
      above: !!(box.compareDocumentPosition(m) & Node.DOCUMENT_POSITION_FOLLOWING),
      top: Math.round(r.top), vh: innerHeight, nums: box.querySelector('[data-pp="nums"]').textContent,
      numsHidden: box.querySelector('[data-pp="nums"]').hidden, warnHidden: box.querySelector('.pp-warn').hidden,
      scroll: box.querySelector('.pp-text').scrollHeight - box.querySelector('.pp-text').clientHeight,
      overX: Math.max(document.documentElement.scrollWidth - innerWidth, (d => d.scrollWidth - d.clientWidth)(document.getElementById('dp')))
    };
  });
  ok(`${tag}: the box is titled "Pitch to matching clients"`, s.title === 'Pitch to matching clients', s.title);
  ok(`${tag}: it sits above the buyers it is for`, s.above);
  ok(`${tag}: it starts on the first screen`, s.top < s.vh * 0.8, `${s.top} of ${s.vh}`);
  ok(`${tag}: the message is the property's own`, /^We have a 3 BHK villament in Anna Nagar East\.\n/.test(s.text) && /Price is ₹4 crore, negotiable\./.test(s.text), s.text.slice(0, 120));
  ok(`${tag}: the question, then the page link`, /\n\nWould you like to visit, or see more details\? It matches your requirement\.\nPhotos: https:\/\/admin\.threepin\.in\/p\/ANNE002$/.test(s.text), s.text.slice(-120));
  ok(`${tag}: the whole message shows without scrolling the box`, s.scroll <= 2, String(s.scroll));
  ok(`${tag}: a live property carries no warning`, s.warnHidden);
  // The same buyers the list below calls "worth calling", one number each (l5 repeats l1's number).
  ok(`${tag}: the buyers' numbers can be copied — strong and worth-a-call matches, each number once`, !s.numsHidden && s.want >= 2 && s.nums === `Copy the ${s.want} best matches’ numbers`, `${s.nums} / ${s.want} expected`);
  ok(`${tag}: nothing scrolls sideways`, s.overX <= 1, String(s.overX));
  await page.screenshot({ path: join(OUT, `dashboard-${tag}.png`) });

  // Copy as it is.
  await page.click('#dpPitch [data-pp="copy"]');
  await page.waitForTimeout(120);
  let copied = await page.evaluate(() => window.__copied);
  ok(`${tag}: Copy message copies the message`, copied === s.text.trim(), (copied || '').slice(0, 60));
  ok(`${tag}: and says so`, /Message copied/.test(await page.textContent('#dpPitch .pp-done')));

  // Change a word, copy again, then as one line.
  await page.fill('#dpPitch .pp-text', s.text.replace('Would you like', 'Shall I share photos? Would you like'));
  ok(`${tag}: an edit offers Undo`, await page.isVisible('#dpPitch [data-pp="undo"]'));
  await page.click('#dpPitch [data-pp="copy"]');
  await page.waitForTimeout(100);
  ok(`${tag}: the copy is the edited text`, /Shall I share photos\?/.test(await page.evaluate(() => window.__copied)));
  await page.click('#dpPitch [data-pp="line"]');
  await page.waitForTimeout(100);
  copied = await page.evaluate(() => window.__copied);
  ok(`${tag}: one line has no line breaks (template-safe)`, copied && !/\n/.test(copied) && !/\s{4,}/.test(copied) && /^We have .* It matches your requirement\. Photos: \S+$/.test(copied), (copied || '').slice(0, 80));
  await page.click('#dpPitch [data-pp="nums"]');
  await page.waitForTimeout(100);
  copied = await page.evaluate(() => window.__copied);
  ok(`${tag}: numbers are copied one per line, in +91 form`, copied && copied.split('\n').length === s.want && copied.split('\n').every(n => /^\+91[6-9]\d{9}$/.test(n)) && !/\+919840012345[\s\S]*\+919840012345/.test(copied), J(copied));
  ok(`${tag}: and it says how many`, new RegExp(`${s.want} numbers copied`).test(await page.textContent('#dpPitch .pp-done')));
  // One buyer, one chat: the WhatsApp button on a buyer opens their chat with the pitch and their name.
  await page.evaluate(() => { const b = document.querySelector('#dpMatches [data-pm-act="wa"]'); b.scrollIntoView(); b.click(); });
  const wa = await page.evaluate(() => window.__opened || '');
  const waText = decodeURIComponent((wa.split('?text=')[1] || ''));
  // A long shot is not told "It matches your requirement".
  const weak = await page.evaluate(() => { const r = document.querySelector('#dpMatches .pm-row.weak:not(.out) [data-pm-act="wa"], #dpMatches .pm-row.partial:not(.out) [data-pm-act="wa"]'); if (!r) return null; window.__opened = ''; r.click(); return decodeURIComponent((window.__opened.split('?text=')[1] || '')); });
  if (weak !== null) ok(`${tag}: a partial match or long shot is not told "It matches your requirement"`, /We have/.test(weak) && !/matches your requirement/.test(weak), weak.slice(-120));
  ok(`${tag}: "WhatsApp the pitch" opens that buyer's chat, greeted by name, with the message`, /^https:\/\/wa\.me\/91\d{10}\?text=/.test(wa) && /^Hi (Karthik|Divya|Arun|Same),\n\nWe have a 3 BHK villament/.test(waText), wa.slice(0, 90));
  if (tag === 'laptop') await page.screenshot({ path: join(OUT, `dashboard-${tag}-copied.png`) });

  // The edit stays while the page is open; Undo brings the original back.
  await page.evaluate(() => window.closeDetail && window.closeDetail());
  await toBuyers(page, 'p1');
  ok(`${tag}: an edit survives closing and reopening the property`, /Shall I share photos\?/.test(await page.inputValue('#dpPitch .pp-text')));
  await page.click('#dpPitch [data-pp="undo"]');
  ok(`${tag}: Undo brings the original back`, (await page.inputValue('#dpPitch .pp-text')) === s.text);

  // Another property: its own message, never the last one's edits.
  await toBuyers(page, 'p3');
  const t3 = await page.inputValue('#dpPitch .pp-text');
  ok(`${tag}: another property gets its own message`, /^We have a commercial building on Arcot Road, Saligramam/.test(t3) && /Already leased at about ₹2 lakh a month\./.test(t3), t3.slice(0, 90));

  // Sold: warned, not hidden.
  await toBuyers(page, 'p2');
  const w = await page.evaluate(() => ({ hidden: document.querySelector('#dpPitch .pp-warn').hidden, text: document.querySelector('#dpPitch .pp-warn').textContent, stop: document.getElementById('dpPitch').classList.contains('pp-stop'),
    nums: document.querySelector('#dpPitch [data-pp="nums"]').hidden, copy: document.querySelector('#dpPitch [data-pp="copy"]').textContent }));
  ok(`${tag}: a sold property says it is not one to pitch`, !w.hidden && /sold/i.test(w.text) && w.stop, J(w));
  ok(`${tag}: …offers no broadcast list, and copying says "anyway"`, w.nums && w.copy === 'Copy anyway', J(w));
  if (tag === 'phone') await page.screenshot({ path: join(OUT, `dashboard-${tag}-sold.png`) });
  await page.context().close();
}


// ═══════ CHANGE IT, SAVE IT ═══════
// Owner, 7 Dec 2026: "regenerate or edit and save that for each property, or give instructions to
// modify the existing" — e.g. "I don't want to mention solar panel installation".
console.log('\nProperty dashboard — change the pitch and save it');
for (const vp of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
  const tag = vp.width < 600 ? 'phone' : 'laptop';
  API_CALLS.length = 0;
  const page = await open('dash.local', 'dashboard.html', '/dashboard-assets/firebase-sync.js', DASH_STUB, vp);
  await toBuyers(page, 'p1');
  const st = () => page.evaluate(() => {
    const q = s => document.querySelector('#dpPitch ' + s);
    return { state: q('.pp-state').textContent, text: q('.pp-text').value, save: !q('[data-pp="save"]').hidden, undo: !q('[data-pp="undo"]').hidden,
      fresh: !q('[data-pp="fresh"]').hidden, auto: !q('[data-pp="auto"]').hidden, done: q('.pp-done').textContent,
      warn: q('.pp-warn').hidden ? '' : q('.pp-warn').textContent, copy: q('[data-pp="copy"]').textContent,
      saveFirst: !!q('.pp-acts > [data-pp="save"]:not([hidden])') && q('[data-pp="save"]').getBoundingClientRect().top < q('.pp-ask-in').getBoundingClientRect().top };
  });
  const auto = (await st()).text;
  let s = await st();
  ok(`${tag}: it says where the message comes from`, /Written from the property’s details/.test(s.state), s.state);
  ok(`${tag}: nothing to save or undo yet`, !s.save && !s.undo && !s.auto);

  // Tell it what to change.
  await page.fill('#dpPitch .pp-ask-in', 'remove the terrace line');
  await page.press('#dpPitch .pp-ask-in', 'Enter');
  await page.waitForFunction(() => !/terrace/i.test(document.querySelector('#dpPitch .pp-text').value), null, { timeout: 5000 });
  s = await st();
  const rw = API_CALLS.find(c => c.action === 'rewrite');
  ok(`${tag}: Rewrite sends the message, the instruction and the public facts`, rw && rw.text === auto && rw.instruction === 'remove the terrace line' && rw.facts.some(f => /^Price: ₹4 crore/.test(f)) && !rw.facts.some(f => /9080895163|Swaminathan/.test(f)), J(rw && rw.facts.slice(0, 4)));
  ok(`${tag}: the rewrite lands in the box, says what was asked, not saved yet`, /^Rewritten with the AI \(“remove the terrace line”\) — check it\. Not saved yet\.$/.test(s.state) && s.save && s.undo, J(s));
  ok(`${tag}: Save sits beside Copy, above the Change-it box (not below the fold on a phone)`, s.saveFirst);
  const rewritten = s.text;
  // Typing after a rewrite, then Undo: back to the rewrite, not past it.
  await page.fill('#dpPitch .pp-text', rewritten + '\nTyped line.');
  ok(`${tag}: a hand change after a rewrite says so`, /then changed by hand/.test((await st()).state));
  await page.click('#dpPitch [data-pp="undo"]');
  ok(`${tag}: Undo steps back one change at a time — to the rewrite, not before it`, (await st()).text === rewritten);
  await page.screenshot({ path: join(OUT, `change-${tag}-rewritten.png`) });

  // Save it.
  await page.click('#dpPitch [data-pp="save"]');
  await page.waitForFunction(() => /Saved version/.test(document.querySelector('#dpPitch .pp-state').textContent), null, { timeout: 5000 });
  s = await st();
  const sv = API_CALLS.find(c => c.action === 'save');
  ok(`${tag}: Save sends the text, the automatic version it was made from, and how`, sv && sv.propertyId === 'p1' && sv.basis === auto && sv.how === 'ai' && sv.instruction === 'remove the terrace line' && !/terrace/i.test(sv.text), J(sv && { ...sv, text: sv.text.slice(0, 40), basis: (sv.basis || '').slice(0, 20) }));
  ok(`${tag}: it then says who saved it and how`, /^Saved version — by Office, .*\(AI: “remove the terrace line”\)\.$/.test(s.state) && !s.save, s.state);
  ok(`${tag}: …and offers one way back, "Stop using the saved message"`, s.auto && !s.fresh);
  await page.screenshot({ path: join(OUT, `change-${tag}-saved.png`) });

  // Reopen: the saved one is what everyone sees.
  await page.evaluate(() => window.closeDetail && window.closeDetail());
  await toBuyers(page, 'p1');
  s = await st();
  ok(`${tag}: reopened, the property shows its saved message`, s.text === sv.text && /Saved version/.test(s.state), s.text.slice(0, 80));

  // Type a change, then Undo.
  await page.fill('#dpPitch .pp-text', s.text + '\nExtra line.');
  s = await st();
  ok(`${tag}: a typed change can be saved or undone`, s.save && s.undo && /Not saved yet/.test(s.state));
  await page.click('#dpPitch [data-pp="undo"]');
  s = await st();
  ok(`${tag}: Undo goes back to the saved message`, s.text === sv.text && !s.save, s.text.slice(-40));

  // Back to the automatic message (confirmed).
  await page.click('#dpPitch [data-pp="auto"]');
  await page.waitForFunction(() => /Written from/.test(document.querySelector('#dpPitch .pp-state').textContent), null, { timeout: 5000 });
  s = await st();
  ok(`${tag}: "Stop using the saved message" drops the saved one`, s.text === auto && !s.auto && API_CALLS.some(c => c.action === 'clear' && c.propertyId === 'p1'), J(s.state));

  // Someone who may not save (an agent on another agent's property): change it, copy it, no Save.
  await page.evaluate(p => window.PinPitch.render(document.getElementById('dpPitch'), { property: p, canSave: false, token: async () => 'x' }), PROPERTIES[2]);
  await page.waitForTimeout(150);
  await page.fill('#dpPitch .pp-text', 'Changed.');
  s = await st();
  ok(`${tag}: without the right to save, there is no Save — and it says so`, !s.save && /can save it/.test(s.state), s.state);

  // A saved message older than the property's details says so.
  await page.evaluate(p => window.PinPitch.render(document.getElementById('dpPitch'), { property: { ...p, pitch: { text: 'Old saved message.', basis: 'Price is ₹3.5 crore.', how: 'edited', byName: 'Office', at: Date.now() - 864e5 } }, canSave: true, token: async () => 'x' }), PROPERTIES[0]);
  await page.waitForTimeout(150);
  s = await st();
  ok(`${tag}: a saved message made before the details changed is flagged up top`, /price or details changed after this message was saved/.test(s.warn) && s.copy === 'Copy anyway', J({ warn: s.warn, copy: s.copy }));
  await page.screenshot({ path: join(OUT, `change-${tag}-stale.png`) });
  await page.context().close();
}

// ═══════ SHOOT BOARD ═══════
const LISTINGS = [
  { id: 'ls1', tenantId: T, title: 'Mr. Raghavan flat, door 14', propertyCode: '', sellerName: 'Raghavan', sellerPhone: '9444400000',
    location: 'Anna Nagar East', address: 'Door 14, 3rd Street, Anna Nagar East', config: '3 BHK', askingPrice: '4.1 Cr', propertyType: 'Apartment', sqft: 1850,
    stageId: 'details', media: {}, stageChangedAt: NOW - 2 * D, createdAt: NOW - 3 * D, updatedAt: NOW - D },
  { id: 'ls2', tenantId: T, title: 'Villament', propertyCode: 'ANNE002', sellerName: 'Owner', location: 'Anna Nagar East', config: '3 BHK', askingPrice: '4 Cr',
    stageId: 'details', media: {}, stageChangedAt: NOW - 2 * D, createdAt: NOW - 3 * D, updatedAt: NOW - D }
];
const STAGES = [{ id: 'details', key: 'details', name: 'Details', kind: 'open', color: '#0891B2' }, { id: 'won', key: 'won', name: 'Won', kind: 'won', color: '#15803D' }];
const TRACK_STUB = `
window.trackFirebase = {
  saveListing: async () => {}, deleteListing: async () => {}, savePipeline: async () => {},
  patchLead: async () => {}, getLeadConversation: async () => null,
  getInventory: async () => ${J(PROPERTIES)},
  getListingHistory: async () => [], saveHistory: async () => {}
};
window.trackAuth = { login: async () => {}, logout: async () => {}, getTenantId: () => '${T}' };
setTimeout(() => {
  window.onTrackAuthChange({ email: 'office@example.com' }, '${T}');
  window.applyTrackPipelineSnapshot(${J(STAGES)});
  window.applyListingsSnapshot(${J(LISTINGS)});
  window.applyTrackLeadsSnapshot(${J(LEADS)});
  window.__ready = true;
}, 0);
`;

console.log('\nShoot board — Who is already waiting → Pitch');
for (const vp of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
  const tag = vp.width < 600 ? 'phone' : 'laptop';
  const page = await open('track.local', 'propertytrack.html', '/track-assets/firebase-sync.js', TRACK_STUB, vp);
  for (const [id, label] of [['ls1', 'a card not in the inventory'], ['ls2', 'a card that is ANNE002']]) {
    await page.evaluate(i => window.openDetail(i), id);
    await page.waitForTimeout(150);
    await page.evaluate(() => { const d = document.getElementById('dpBuyers'); d.open = true; d.dispatchEvent(new Event('toggle')); });
    await page.waitForFunction(() => { const t = document.querySelector('#dpBoardPitch .pp-text'); return t && t.value.length > 20; }, null, { timeout: 10000 });
    await page.waitForFunction(() => /waiting|Nobody/i.test(document.getElementById('dpBuyersList').textContent || ''), null, { timeout: 10000 });
    await page.waitForTimeout(200);
    const b = await page.evaluate(() => ({ text: document.querySelector('#dpBoardPitch .pp-text').value, nums: document.querySelector('#dpBoardPitch [data-pp="nums"]').textContent,
      overX: document.documentElement.scrollWidth - innerWidth }));
    if (id === 'ls1') {
      ok(`${tag}: ${label} — pitched from the card`, /^We have a 3 BHK apartment in Anna Nagar East\.\n/.test(b.text) && /Price is ₹4\.10 crore\./.test(b.text), b.text.slice(0, 100));
      ok(`${tag}: ${label} — no page link (there is no page yet)`, !/Photos:/.test(b.text));
      ok(`${tag}: ${label} — never the owner's name or door number`, !/Raghavan|door|Door 14|3rd Street/.test(b.text), b.text);
    } else {
      ok(`${tag}: ${label} — the Inventory message with its page link`, /villament/.test(b.text) && /\/p\/ANNE002/.test(b.text), b.text.slice(0, 100));
    }
    ok(`${tag}: ${label} — numbers ready for the broadcast`, /^Copy the (\d+ )?best match/.test(b.nums), b.nums);
    ok(`${tag}: ${label} — nothing scrolls sideways`, b.overX <= 1, String(b.overX));
    await page.screenshot({ path: join(OUT, `board-${tag}-${id}.png`) });
  }
  await page.context().close();
}

await browser.close();
console.log('\n' + '─'.repeat(64));
console.log(`screenshots → ${OUT}`);
if (errors.length) { console.log(`\n${errors.length} problem(s):`); errors.forEach(e => console.log('  ✗ ' + e)); process.exit(1); }
console.log('All good.');
