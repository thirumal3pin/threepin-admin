// The card page (the full record of one property on the Shoot & Media board) — laptop, phone and dark.
//
//   node tests/card-page-preview.mjs [outDir] [fixture.json]
//
// Opens a bare new listing, a card mid-way (shoot booked, terms set) and one that is shot, edited
// and posted. Saves a screen-sized shot and a tall one of each, and fails on a page error,
// sideways scroll on a phone, a tap target under 32px on a phone, or a section that went missing.
import { chromium } from 'playwright';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultStages } from '../track-assets/track-pipeline.js';

const OUT = process.argv[2] || 'tests/out/card-page';
mkdirSync(OUT, { recursive: true });
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NOW = Date.now();
const H = 3600000, D = 24 * H;
const T = 't_3pinrealty';

function madeUp() {
  const stages = defaultStages();
  const sid = key => stages.find(s => s.key === key).id;
  const base = (id, title, code, key, extra) => ({ id, tenantId: T, title, propertyCode: code, stageId: sid(key), media: {},
    stageChangedAt: NOW - D, createdAt: NOW - 2 * D, updatedAt: NOW - H, updatedBy: 'thirumal@threepin.in', ...extra });
  const cut = (status, by, extra) => ({ status, by, planAt: NOW - 4 * D, dueAt: NOW - D, startedAt: NOW - 3 * D, ...(status === 'done' ? { doneAt: NOW - 2 * D } : {}), log: [], ...extra });
  const listings = [
    // What the owner's screenshot showed: just added, nothing collected yet.
    base('c1', 'Guindy - VGN FAIRMONT', '', 'new_listing', { location: 'Guindy', askingPrice: '2.75 Cr expected price quoted for VGN Fairmont 3BHK',
      sellerName: 'Owner 1', sellerPhone: '919900000001', siteContact: '919900000001', config: '3 BHK', deal: 'sale', propertyType: 'apartment' }),
    // Booked: terms set, address, shoot booked, brief and outlets ticked.
    base('c2', 'Sea-view 3BHK, Besant Nagar', 'BSNT0001', 'shoot_scheduled', { location: 'Besant Nagar', config: '3 BHK', askingPrice: '3.2 Cr', deal: 'sale', propertyType: 'apartment', sqft: 1850,
      sellerName: 'Owner 2', sellerPhone: '919900000002', address: '12, 4th Main Road, Besant Nagar, Chennai 600090', siteContact: 'Watchman · 919900000003', occupancy: 'vacant', bestTime: 'After 10 am',
      accessNotes: 'Keys with the watchman. Lift to the 6th floor.', shootAt: NOW + 26 * H, shootAssignee: 'Rajesh', ownerInformed: true,
      listingType: 'exclusive', agreement: { status: 'signed', by: 'swami@threepin.in', at: NOW - D }, approval: { by: 'swami@threepin.in', at: NOW - D },
      docs: {}, need: { photos: true, video: true, drone: true }, forPlan: { igReel: true, igStory: true, yt: true }, forVoice: { igReel: 'vo', yt: 'live' }, tags: ['sea view'] }),
    // Done and posted.
    base('c3', '2 & 3 BHK for rent, Alwarpet', 'ALWP0001', 'live', { location: 'Alwarpet', config: '2 & 3 BHK', askingPrice: '85K / month', deal: 'rent', propertyType: 'apartment',
      sellerName: 'Owner 3', sellerPhone: '919900000004', address: 'Alwarpet, Chennai', shootAt: NOW - 9 * D, shootDoneAt: NOW - 9 * D, shootAssignee: 'Rajesh', shootNotes: 'All rooms shot, drone not allowed.',
      photosLink: 'https://drive.google.com/drive/folders/abcdefghijklmno', media: { photos: true, video: true }, need: { photos: true, video: true },
      listingType: 'normal', approval: { by: 'swami@threepin.in', at: NOW - 12 * D }, forPlan: { igReel: true }, cuts: { igReel: cut('done', 'Rajesh') } })
  ];
  const posts = [{ id: 'p3', tenantId: T, propertyCode: 'ALWP0001', propertyId: 'c3', title: '2 & 3 BHK for rent, Alwarpet',
    channels: { igReel: { status: 'live', at: NOW - 2 * D, liveAt: NOW - 2 * D, url: 'https://instagram.com/p/x' }, igStory: { status: 'na', at: 0 }, fbReel: { status: 'yet', at: 0 }, yt: { status: 'na', at: 0 } } }];
  return { stages, listings, posts, trackConfig: { editors: ['Rajesh', 'Pradeep'], docItems: ['Sale deed', 'Patta', 'EC', 'Property tax receipt', 'EB bill', 'Approved plan', 'Owner ID'] },
    team: { a: { email: 'rajesh@threepin.in' }, b: { email: 'swami@threepin.in' }, c: { email: 'thirumal@threepin.in' } } };
}
const FX = process.argv[3] ? JSON.parse(readFileSync(process.argv[3], 'utf8')) : madeUp();
const IDS = process.argv[3] ? FX.listings.slice(0, 3).map(l => l.id) : ['c1', 'c2', 'c3'];

const STUB = `
window.trackFirebase = {
  saveListing: async () => {}, deleteListing: async () => {}, savePipeline: async () => {}, patchLead: async () => {},
  getLeadConversation: async () => null, getInventory: async () => [], getListingHistory: async () => [],
  saveHistory: async () => {}, deleteHistory: async () => {}, savePosting: async () => {}, deletePosting: async () => {}
};
window.trackAuth = { login: async () => {}, logout: async () => {}, getTenantId: () => '${T}', getIdToken: async () => null };
setTimeout(() => {
  window.onTrackAuthChange({ email: 'thirumal@threepin.in' }, '${T}');
  window.applyTrackTeamSnapshot(${JSON.stringify(FX.team || {})});
  window.applyTrackConfigSnapshot(${JSON.stringify(FX.trackConfig || {})});
  window.applyTrackPipelineSnapshot(${JSON.stringify(FX.stages)});
  window.applyListingsSnapshot(${JSON.stringify(FX.listings)});
  if (window.applyPostingSnapshot) window.applyPostingSnapshot(${JSON.stringify(FX.posts || [])});
  window.applyTrackLeadsSnapshot([]);
  window.__ready = true;
}, 0);
`;

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png', '.jpg': 'image/jpeg', '.webmanifest': 'application/json' };
const browser = await chromium.launch({ channel: 'chrome' });
const errors = [];
const ok = (label, cond, detail) => { if (cond) console.log('  ok  ' + label); else errors.push(label + (detail !== undefined ? ' — ' + detail : '')); };

async function open(viewport, opts = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, hasTouch: !!opts.touch, isMobile: !!opts.touch });
  await ctx.addInitScript(dark => { try { localStorage.clear(); if (dark) localStorage.setItem('crmTheme', 'dark'); } catch (e) {} }, !!opts.dark);
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(`${viewport.width}px: ${e.message}`));
  page.on('dialog', d => d.dismiss());
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'cdnjs.cloudflare.com') return route.continue();
    if (url.hostname !== 'track.local') return route.abort();
    if (url.pathname === '/track-assets/firebase-sync.js') return route.fulfill({ contentType: 'text/javascript', body: STUB });
    const file = join(ROOT, decodeURIComponent(url.pathname));
    if (!existsSync(file)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType: TYPES[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
  });
  await page.goto('http://track.local/propertytrack.html');
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 15000 });
  await page.evaluate(() => setBoardMode('board'));
  await page.waitForTimeout(300);
  return page;
}

const audit = page => page.evaluate(() => {
  const vis = el => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const small = [...document.querySelectorAll('#dp button, #dp select, #dp a, #dp input, #dp summary')]
    .filter(vis).filter(el => el.getBoundingClientRect().height < 32 && el.type !== 'checkbox' && el.type !== 'radio' && !el.closest('.pm, .pp, .tk-tag-ed, #dpNotes, #dpHistory'))
    .map(el => (el.className || el.tagName) + ':' + (el.textContent || el.value || '').trim().slice(0, 24) + ':' + Math.round(el.getBoundingClientRect().height));
  const wide = [...document.querySelectorAll('#dp *')].filter(vis).filter(el => el.getBoundingClientRect().right > window.innerWidth + 1)
    .map(el => el.tagName + '.' + String(el.className).slice(0, 30)).slice(0, 6);
  return { small: [...new Set(small)].slice(0, 14), smallN: small.length, overflow: document.documentElement.scrollWidth - window.innerWidth, wide };
});

console.log('Card page — walk');
for (const [name, vp, opts] of [
  ['laptop', { width: 1440, height: 900 }, {}],
  ['small', { width: 1100, height: 760 }, {}],
  ['phone', { width: 390, height: 844 }, { touch: true }],
  ['dark', { width: 1440, height: 900 }, { dark: true }]
]) {
  const page = await open(vp, opts);
  for (const id of IDS) {
    await page.evaluate(i => openDetail(i, 'full'), id);
    await page.waitForTimeout(350);
    await page.screenshot({ path: `${OUT}/${name}-${id}.png` });
    const a = await audit(page);
    ok(`${name} ${id}: no sideways scroll`, a.overflow <= 0 && (!opts.touch || !a.wide.length), a.overflow + ' ' + a.wide.join(','));
    if (opts.touch) ok(`${name} ${id}: tap targets at least 32px`, a.smallN === 0, JSON.stringify(a.small));
    if (name !== 'dark') {
      // The whole page in one tall shot: the panel scrolls inside itself, so grow the window to fit it.
      const h = await page.evaluate(() => {
        const els = ['#dpBody', '#dp .tk-dp-main', '#dp .tk-dp-side', '#dp .cp-main', '#dp .cp-side'].map(s => document.querySelector(s)).filter(Boolean);
        return Math.max(...els.map(e => e.scrollHeight)) + 200;
      });
      await page.setViewportSize({ width: vp.width, height: Math.min(h, 9000) });
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${OUT}/${name}-${id}-tall.png` });
      await page.setViewportSize(vp);
    }
    await page.evaluate(() => closeDetail());
  }
  await page.context().close();
}
// ── Folds: a section opened by hand stays open when the card redraws (a tick, a save) ──
{
  console.log('Folds and the next step');
  const page = await open({ width: 1440, height: 900 });
  await page.evaluate(() => openDetail('c2', 'full'));
  await page.waitForTimeout(400);
  ok('a booked card opens Shoot, keeps Videos folded', await page.evaluate(() => document.getElementById('cpShoot').open && !document.getElementById('dpEdit').open));
  ok('the next step is the shoot', /Mark the shoot done/.test(await page.textContent('.cp-next')) && await page.$$eval('#dp .tk-btn.primary', bs => bs.filter(b => b.checkVisibility()).map(b => b.textContent.trim()).join('|')) === 'Shoot done', await page.$$eval('#dp .tk-btn.primary', bs => bs.filter(b => b.checkVisibility()).map(b => b.textContent.trim()).join('|')));
  await page.click('#cpMedia > summary'); await page.waitForTimeout(100);
  await page.evaluate(() => openDetail('c2')); await page.waitForTimeout(300);
  ok('opened by hand: still open after a redraw', await page.evaluate(() => document.getElementById('cpMedia').open));
  await page.click('#cpShoot > summary'); await page.waitForTimeout(100);
  await page.evaluate(() => openDetail('c2')); await page.waitForTimeout(300);
  ok('closed by hand: still closed after a redraw', await page.evaluate(() => !document.getElementById('cpShoot').open));
  await page.click('.cp-step:has-text("Videos") button'); await page.waitForTimeout(500);
  ok('a journey step opens its section', await page.evaluate(() => document.getElementById('dpEdit').open));
  // Each fact once: the code shows in the header only (the brochure's mapped-code row is hidden).
  const codes = await page.evaluate(() => [...document.querySelectorAll('#dp *')].filter(e => e.children.length === 0 && e.checkVisibility() && e.textContent.trim() === 'BSNT0001').length);
  ok('the property code shows once', codes <= 2, codes);   // the header chip, and the Property & owner row when opened
  ok('Edit details once', await page.$$eval('#dp button', bs => bs.filter(b => b.checkVisibility() && b.textContent.trim() === 'Edit details').length) === 1);
  await page.click('.cp-more-b'); await page.waitForTimeout(150);
  ok('⋯ holds Merge and Delete', await page.evaluate(() => document.getElementById('cpMore').matches(':popover-open') && /Merge/.test(document.getElementById('cpMore').textContent) && /Delete listing/.test(document.getElementById('cpMore').textContent)));
  await page.screenshot({ path: `${OUT}/menu.png` });
  await page.context().close();
}
await browser.close();
if (errors.length) { console.log('\nFAILED:\n  ' + errors.join('\n  ')); process.exit(1); }
console.log('\nAll card page checks passed — shots in ' + OUT);
