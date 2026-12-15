// The Editor view, as an editor and as the office see it — laptop and phone, columns and list.
//
//   node tests/editor-ui-preview.mjs [outDir] [fixture.json]
//
// With no fixture it uses a small made-up set that puts a card in every Editor column. A fixture
// ({ stages, listings, posts, trackConfig, team }) lets the same walk run on a masked copy of real
// cards. Saves screenshots and fails on any page error, horizontal overflow on a phone, or a
// tap target under 32px tall.
import { chromium } from 'playwright';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultStages } from '../track-assets/track-pipeline.js';

const OUT = process.argv[2] || 'tests/out/editor-ui';
mkdirSync(OUT, { recursive: true });
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NOW = Date.now();
const H = 3600000, D = 24 * H;
const T = 't_3pinrealty';

function madeUp() {
  const stages = defaultStages();
  const sid = key => stages.find(s => s.key === key).id;
  const base = (id, title, code, key, extra) => ({ id, tenantId: T, title, propertyCode: code, location: title.split(',').pop().trim(),
    stageId: sid(key), media: {}, stageChangedAt: NOW - 2 * D, createdAt: NOW - 10 * D, updatedAt: NOW - H, ...extra });
  const cut = (status, by, extra) => ({ status, by, planAt: NOW - D, dueAt: NOW + D, ...(status !== 'planned' ? { startedAt: NOW - 5 * H } : {}), ...(status === 'done' ? { doneAt: NOW - 2 * H } : {}), log: [], ...extra });
  const listings = [
    base('e1', 'Sea-view 3BHK, Besant Nagar', 'BSNT0001', 'shoot_scheduled', { shootAt: NOW + 26 * H, shootAssignee: 'Rajesh', forPlan: { igReel: true, yt: true } }),
    base('e2', 'Plot with house, Shenoy Nagar', 'SHNY0002', 'shoot_scheduled', { shootAt: NOW - 2 * D, shootAssignee: 'Rajesh' }),
    base('e3', '2BHK resale, Loganathan Colony', 'MYLA0004', 'shoot_done', { shootAt: NOW - 3 * D, shootDoneAt: NOW - 3 * D, shootAssignee: 'Rajesh', photosLink: 'https://drive.google.com/x', forPlan: { igStory: true, igReel: true }, forVoice: { igReel: 'vo' } }),
    base('e4', 'Office floor, Mylapore', 'MYLA0005', 'shoot_done', { shootDoneAt: NOW - 2 * D, shootAssignee: 'Rajesh', forPlan: { igStory: true, igReel: true, yt: true },
      cuts: { igReel: cut('active', 'Rajesh', { startedAt: NOW - 3 * H }), igStory: cut('planned', 'Pradeep'), yt: cut('planned', 'Rajesh', { dueAt: NOW - D }) } }),
    base('e5', 'Commercial building, Anna Nagar', 'ANR005', 'shoot_done', { shootDoneAt: NOW - 5 * D, forPlan: { igStory: true, igReel: true },
      cuts: { igStory: cut('done', 'Rajesh'), igReel: cut('done', 'Rajesh') } }),
    base('e6', '2 & 3 BHK for rent, Alwarpet', 'ALWP0001', 'live', { shootDoneAt: NOW - 9 * D, forPlan: { igReel: true }, cuts: { igReel: cut('done', 'Rajesh', { doneAt: NOW - 6 * D }) } })
  ];
  const ch = (status, at, extra) => ({ status, at, ...extra });
  const posts = [
    { id: 'p5', tenantId: T, propertyCode: 'ANR005', propertyId: 'e5', title: 'Commercial building, Anna Nagar', channels: { igStory: ch('scheduled', NOW + 20 * H), igReel: ch('yet', 0), fbReel: ch('yet', 0), yt: ch('na', 0) } },
    { id: 'p6', tenantId: T, propertyCode: 'ALWP0001', propertyId: 'e6', title: '2 & 3 BHK for rent, Alwarpet', channels: { igReel: ch('live', NOW - 2 * D, { liveAt: NOW - 2 * D, url: 'https://instagram.com/p/x' }), igStory: ch('na', 0), fbReel: ch('yet', 0), yt: ch('na', 0) } }
  ];
  return { stages, listings, posts, trackConfig: { voiceBy: 'Swami', voiceByEmail: 'swami@threepin.in', editors: ['Rajesh', 'Pradeep'] },
    team: { a: { email: 'rajesh@threepin.in' }, b: { email: 'swami@threepin.in' }, c: { email: 'pradeep@threepin.in' } } };
}
const FX = process.argv[3] ? JSON.parse(readFileSync(process.argv[3], 'utf8')) : madeUp();

const STUB = `
window.trackFirebase = {
  saveListing: async () => {}, deleteListing: async () => {}, savePipeline: async () => {}, patchLead: async () => {},
  getLeadConversation: async () => null, getInventory: async () => [], getListingHistory: async () => [],
  saveHistory: async () => {}, deleteHistory: async () => {}, savePosting: async () => {}, deletePosting: async () => {}
};
window.trackAuth = { login: async () => {}, logout: async () => {}, getTenantId: () => '${T}', getIdToken: async () => (window.__apiOn ? 'tok' : null) };
setTimeout(() => {
  window.onTrackAuthChange({ email: 'thirumal@threepin.in' }, '${T}');
  window.applyTrackTeamSnapshot(${JSON.stringify(FX.team || {})});
  window.applyTrackConfigSnapshot(window.__cfg || ${JSON.stringify(FX.trackConfig || {})});
  window.applyTrackPipelineSnapshot(${JSON.stringify(FX.stages)});
  window.applyListingsSnapshot(window.__listings || ${JSON.stringify(FX.listings)});
  if (window.applyPostingSnapshot) window.applyPostingSnapshot(${JSON.stringify(FX.posts || [])});
  window.applyTrackLeadsSnapshot([]);
  window.__ready = true;
}, 0);
`;

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png', '.jpg': 'image/jpeg', '.webmanifest': 'application/json' };
const browser = await chromium.launch({ channel: 'chrome' });
const errors = [];
const apiCalls = [];   // what the page asked the server (/api/agent), in a page opened with { api: true }
const ok = (label, cond, detail) => { if (cond) console.log('  ok  ' + label); else errors.push(label + (detail !== undefined ? ' — ' + detail : '')); };

async function open(viewport, opts = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, hasTouch: !!opts.touch, isMobile: !!opts.touch });
  await ctx.addInitScript(([layout, dark]) => {
    try { localStorage.clear(); localStorage.setItem('track.mode', 'editor'); localStorage.setItem('track.edLayout', layout); if (dark) localStorage.setItem('crmTheme', 'dark'); } catch (e) {}
  }, [opts.layout || 'board', !!opts.dark]);
  // A page opened with its own settings or cards (the video review's link test).
  if (opts.cfg || opts.listings) await ctx.addInitScript(([c, l]) => { if (c) window.__cfg = c; if (l) window.__listings = l; }, [opts.cfg || null, opts.listings || null]);
  if (opts.api) await ctx.addInitScript(() => { window.__apiOn = true; });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(`${viewport.width}px: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|net::ERR|Firestore|firebase/i.test(m.text())) errors.push(`${viewport.width}px console: ${m.text()}`); });
  page.on('dialog', d => d.dismiss());
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'cdnjs.cloudflare.com') return route.continue();   // Font Awesome: the icons, as on the site
    if (url.hostname !== 'track.local') return route.abort();
    if (url.pathname === '/api/agent') { try { apiCalls.push(JSON.parse(route.request().postData() || '{}')); } catch (e) {} return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, state: 'waiting', emailed: ['swami@threepin.in'] }) }); }
    if (url.pathname === '/track-assets/firebase-sync.js') return route.fulfill({ contentType: 'text/javascript', body: STUB });
    const file = join(ROOT, decodeURIComponent(url.pathname));
    if (!existsSync(file)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType: TYPES[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
  });
  await page.goto('http://track.local/propertytrack.html' + (opts.query || ''));
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 15000 });
  await page.evaluate(() => setBoardMode('editor'));
  await page.waitForTimeout(400);
  return page;
}

// Small tap targets and overflow, measured on what is on screen.
const audit = page => page.evaluate(() => {
  const vis = el => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const small = [...document.querySelectorAll('#boardView button, #boardView select, #boardView a, #boardView input')]
    .filter(vis).filter(el => el.getBoundingClientRect().height < 32 && !el.closest('.tk-cutlog'))
    .map(el => (el.className || el.tagName) + ':' + (el.textContent || el.value || '').trim().slice(0, 20) + ':' + Math.round(el.getBoundingClientRect().height));
  return { small: [...new Set(small)].slice(0, 12), smallN: small.length, overflow: document.documentElement.scrollWidth - window.innerWidth };
});

console.log('Editor view — UI walk');
for (const [name, vp, opts] of [
  ['desk', { width: 1440, height: 900 }, {}],
  ['laptop', { width: 1280, height: 760 }, {}],
  ['phone', { width: 390, height: 844 }, { touch: true }],
  ['dark', { width: 1440, height: 900 }, { dark: true }]
]) {
  for (const layout of ['board', 'list']) {
    const page = await open(vp, { ...opts, layout });
    await page.screenshot({ path: `${OUT}/${name}-${layout}.png` });
    if (name === 'desk' && layout === 'board') await page.screenshot({ path: `${OUT}/${name}-${layout}-full.png`, fullPage: true });
    const a = await audit(page);
    ok(`${name} ${layout}: no sideways page scroll`, a.overflow <= 0, a.overflow);
    if (opts.touch) ok(`${name} ${layout}: tap targets at least 32px tall`, a.smallN === 0, JSON.stringify(a.small));
    const cards = await page.$$eval('.ed-card, .ed-lrow', els => els.length);
    ok(`${name} ${layout}: cards drawn`, cards > 0, cards);
    if (name === 'desk' && layout === 'board') {
      // Open a card's panel from the Editor.
      const first = await page.$('.ed-card');
      if (first) { await first.click(); await page.waitForTimeout(400); await page.screenshot({ path: `${OUT}/${name}-panel.png` }); }
    }
    if (name === 'phone' && layout === 'board') await page.screenshot({ path: `${OUT}/${name}-${layout}-full.png`, fullPage: true });
    await page.context().close();
  }
}
// ── The tasks, with the made-up set (it has a card in every column) ──
if (!process.argv[3]) {
  console.log('Tasks');
  // Laptop: Start editing from the card — one button, then the card is shown where it went.
  let page = await open({ width: 1440, height: 900 });
  const startBtn = page.locator('.ed-planned .ed-card[data-id="e4"][data-cut="yt"] .ed-go');
  ok('a planned cut shows one next step: Start editing', (await startBtn.textContent()).trim() === 'Start editing');
  ok('…one row of buttons: the step and "⋯"', await page.$$eval('.ed-planned .ed-card[data-id="e4"][data-cut="yt"] .ed-acts > *', els => els.length) === 2);
  await startBtn.click();
  await page.waitForTimeout(300);
  ok('…the cut moves to Editing', !!(await page.$('.ed-active .ed-card[data-id="e4"][data-cut="yt"]')));
  ok('…and is marked where it went', !!(await page.$('.ed-active .ed-card[data-id="e4"][data-cut="yt"].ed-flash')));
  // The "⋯" menu: the card's own steps, then the columns.
  await page.click('.ed-active .ed-card[data-id="e4"][data-cut="yt"] .ed-more');
  await page.waitForTimeout(150);
  const menu = await page.$$eval('#tkMoveMenu .tk-move-i', els => els.map(e => e.textContent.replace(/\s+/g, ' ').trim()));
  ok('"⋯" holds Plan, then the columns to move to', /Plan this edit/.test(menu[0] || '') && menu.some(t => /Edit done/.test(t)), JSON.stringify(menu));
  await page.screenshot({ path: `${OUT}/task-menu.png` });
  await page.keyboard.press('Escape');
  ok('…Escape closes it', !(await page.$('#tkMoveMenu')));
  // Edit done from the card.
  await page.click('.ed-active .ed-card[data-id="e4"][data-cut="yt"] .ed-go');
  await page.waitForTimeout(300);
  ok('Edit done: the cut moves to Edit done', !!(await page.$('.ed-done .ed-card[data-id="e4"][data-cut="yt"]')));
  const chip = await page.$eval('.ed-shoot_planned .ed-card[data-id="e2"] .ed-due', el => ({ text: el.textContent.trim(), bad: el.classList.contains('bad'), title: el.title }));
  ok('a missed shoot says so: red, "late" for screen readers and on hover', chip.bad && /^Shoot .* — late$/.test(chip.text) && /late/.test(chip.title), JSON.stringify(chip));
  const solid = await page.$$eval('.ed-board .ed-go.primary', els => els.map(e => e.textContent.trim()));
  ok('solid orange only for Start editing / Edit done', solid.every(t => /Start editing|Edit done/.test(t)), JSON.stringify(solid));
  await page.context().close();
  // Phone: the column strip takes you to a column and marks it.
  page = await open({ width: 390, height: 844 }, { touch: true });
  ok('phone: a strip of the columns', (await page.$$('.ed-jump .ed-jb')).length === 7);
  await page.click('.ed-jump .ed-jb[data-col="active"]');
  await page.waitForTimeout(700);
  const inView = await page.evaluate(() => { const b = document.querySelector('.ed-board'), c = document.getElementById('edc-active'); const r = c.getBoundingClientRect(), rb = b.getBoundingClientRect(); return r.left >= rb.left - 2 && r.left < rb.left + 40; });
  ok('…a tap brings that column into view', inView);
  ok('…and marks it in the strip', await page.$eval('.ed-jump .ed-jb[data-col="active"]', b => b.classList.contains('on')));
  await page.screenshot({ path: `${OUT}/task-phone-jump.png` });
  // A long column: the page scrolls past the strip, which stays at the top.
  await page.evaluate(() => { document.body.style.paddingBottom = '1600px'; const s = document.querySelector('.ed-jump'); scrollTo(0, s.getBoundingClientRect().top + scrollY + 300); });
  await page.waitForTimeout(200);
  const stripTop = await page.$eval('.ed-jump', el => Math.round(el.getBoundingClientRect().top));
  ok('…the strip stays at the top while scrolling', stripTop === 0, stripTop);
  await page.evaluate(() => { document.body.style.paddingBottom = ''; scrollTo(0, 0); });
  const firstCard = await page.$eval('.ed-card', c => Math.round(c.getBoundingClientRect().top + scrollY));
  ok('phone: the first card starts within 560px of the top', firstCard <= 560, firstCard);
  await page.context().close();
}
// ── Nothing lost: every step the Editor offered before the redesign is still on screen or one ⋯ away,
//    and works. Made-up cards only (it changes them). ──
if (!process.argv[3]) {
  console.log('Every action still there');
  const page = await open({ width: 1440, height: 900 });
  page.removeAllListeners('dialog');
  page.on('dialog', d => (d.type() === 'prompt' ? d.accept('') : d.dismiss()));
  // e4's Reel (being edited) needs a voice-over: the card's Ask / Made buttons.
  await page.evaluate(ls => window.applyListingsSnapshot(ls), FX.listings.map(l => (l.id === 'e4' ? { ...l, forVoice: { igReel: 'vo' } } : l)));
  await page.waitForTimeout(250);
  // Every inline handler on the Editor names a function that exists.
  const missing = sel => page.$$eval(sel, els => {
    const skip = new Set(['if', 'for', 'while', 'switch', 'function', 'return', 'typeof']);
    const names = new Set();
    for (const e of els) for (const a of ['onclick', 'onchange', 'oninput', 'ondrop', 'ondragover', 'ondragstart', 'onkeydown'])
      for (const m of (e.getAttribute(a) || '').matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g)) if (!skip.has(m[1])) names.add(m[1]);
    return [...names].filter(n => typeof window[n] !== 'function');
  });
  const m1 = await missing('.ed-wrap *');
  ok('every handler on the Editor exists', !m1.length, m1.join(', '));
  // The main step on each column's cards.
  const goes = await page.$$eval('.ed-card', cs => cs.map(c => ({ col: c.closest('.tk-col').id.slice(4), id: c.dataset.id, cut: c.dataset.cut || '',
    go: (c.querySelector('.ed-go') || {}).textContent?.trim() || '', js: (c.querySelector('.ed-go') || { getAttribute: () => '' }).getAttribute('onclick') || '',
    href: (c.querySelector('.ed-go') || { getAttribute: () => '' }).getAttribute('href') || '', drag: c.getAttribute('draggable') })));
  const has = (col, text, fn) => goes.some(g => g.col === col && g.go === text && (!fn || g.js.includes(fn) || (fn === 'href' && g.href)));
  ok('Shoot planned → Shoot done', has('shoot_planned', 'Shoot done', 'openWrapModal'));
  ok('Shoot done → Plan edits', has('shoot_done', 'Plan edits', 'openEditPlan'));
  ok('Planned → Start editing', has('planned', 'Start editing', 'edStep'));
  ok('Editing → Edit done', has('active', 'Edit done', 'edStep'));
  ok('Edit done → Schedule in Posting', has('done', 'Schedule in Posting', 'edPosting'));
  ok('Post scheduled → Open in Posting', has('scheduled', 'Open in Posting', 'edPosting') || has('scheduled', 'Open in Posting', 'href'));
  ok('Posted → View post', has('posted', 'View post', 'href'));
  ok('every card can be dragged', goes.every(g => g.drag === 'true'), goes.filter(g => g.drag !== 'true').map(g => g.id).join(','));
  ok('every column takes a drop', await page.$$eval('.ed-board .tk-col', cs => cs.every(c => /edColDrop/.test(c.getAttribute('ondrop') || ''))));
  // The ⋯ menu on every card: the columns to move to, and Plan / Open in Posting where they were.
  const menus = [];
  for (const g of goes) {
    await page.click(`.ed-card[data-id="${g.id}"]${g.cut ? `[data-cut="${g.cut}"]` : ':not([data-cut])'} .ed-more`);
    await page.waitForTimeout(80);
    menus.push({ ...g, items: await page.$$eval('#tkMoveMenu .tk-move-i', bs => bs.map(b => b.querySelector('.tk-move-l').firstChild.textContent.trim())) });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(40);
  }
  const moveSet = ['Shoot done', 'Planned to edit / post', 'Editing', 'Edit done'];
  ok('⋯ lists the columns to move to, on every card', menus.every(mn => moveSet.every(l => mn.items.includes(l))), menus.filter(mn => !moveSet.every(l => mn.items.includes(l))).map(mn => mn.id + '/' + mn.cut).join(','));
  ok('⋯ has "Plan this edit…" on Planned and Editing cards', menus.filter(mn => ['planned', 'active'].includes(mn.col)).every(mn => mn.items.includes('Plan this edit…')));
  ok('⋯ has "Open in Posting" on a posted card', menus.filter(mn => mn.col === 'posted').every(mn => mn.items.includes('Open in Posting')));
  // They work: ⋯ → Plan this edit… opens the plan; ⋯ → Editing moves the cut; a drop moves it back.
  await page.click('.ed-planned .ed-card[data-cut="igStory"] .ed-more');
  await page.click('#tkMoveMenu .tk-move-a');
  await page.waitForTimeout(150);
  ok('⋯ → Plan this edit… opens the plan', await page.$eval('#edModal', m => m.classList.contains('open')));
  await page.evaluate(() => closeEditPlan());
  await page.click('.ed-planned .ed-card[data-cut="igStory"] .ed-more');
  await page.evaluate(() => [...document.querySelectorAll('#tkMoveMenu .tk-move-i')].find(b => b.textContent.trim().startsWith('Editing')).click());
  await page.waitForTimeout(250);
  ok('⋯ → Editing moves the cut', !!await page.$('.ed-active .ed-card[data-id="e4"][data-cut="igStory"]'));
  await page.evaluate(() => {
    const card = document.querySelector('.ed-active .ed-card[data-id="e4"][data-cut="igStory"]'), col = document.getElementById('edc-done'), dt = new DataTransfer();
    card.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    col.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    col.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    card.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
  });
  await page.waitForTimeout(250);
  ok('dragging a cut to Edit done moves it', !!await page.$('.ed-done .ed-card[data-id="e4"][data-cut="igStory"]'));
  // Voice-over: ask, then made, from the card.
  const ask = await page.$('.ed-card[data-id="e4"][data-cut="igReel"] .tk-vo-ask');
  ok('V/O: "Ask for V/O" on the cut being edited', !!ask);
  if (ask) { await ask.click(); await page.waitForTimeout(250); }
  const made = await page.$('.ed-card[data-id="e4"][data-cut="igReel"] .tk-vo-done');
  ok('V/O: asked, then "V/O made"', !!made);
  if (made) { await made.click(); await page.waitForTimeout(250); }
  ok('V/O: made clears it from the card', !await page.$('.ed-card[data-id="e4"][data-cut="igReel"] .tk-vo'));
  // Filters: Person, Checklist, the V/O chip, the layout switch, a person's tile.
  await page.selectOption('.ed-bar select[aria-label="Show the work of"]', 'Pradeep');
  await page.waitForTimeout(150);
  ok('Person filter narrows the cards', await page.$$eval('.ed-card', cs => cs.length) < goes.length);
  await page.selectOption('.ed-bar select[aria-label="Show the work of"]', '');
  await page.selectOption('.ed-bar select[aria-label="Checklist"]', 'post');
  await page.waitForTimeout(150);
  ok('Checklist filter applies', await page.$eval('.ed-bar select[aria-label="Checklist"]', s => s.value === 'post'));
  await page.selectOption('.ed-bar select[aria-label="Checklist"]', '');
  await page.waitForTimeout(150);
  await page.click('.ed-layout .tk-sbtn:nth-child(2)');
  await page.waitForTimeout(150);
  ok('List layout', !!await page.$('.ed-wrap .ed-list, .ed-wrap .ed-lrow, .ed-wrap [class*="ed-l"]'));
  await page.click('.ed-layout .tk-sbtn:nth-child(1)');
  await page.waitForTimeout(150);
  ok('Columns layout', !!await page.$('.ed-board'));
  // The card page: open from a card, every handler exists, the per-outlet steps are all there.
  await page.click('.ed-card[data-id="e4"][data-cut="yt"]');
  await page.waitForTimeout(400);
  ok('a card opens its page', await page.$eval('#dp', d => d.classList.contains('open')));
  const m2 = await missing('#dpBody *');
  ok('every handler on the card page exists', !m2.length, m2.join(', '));
  const rowBtns = await page.$$eval('#dpEdit .tk-cutrow', rs => rs.map(r => [...r.querySelectorAll('.tk-cut-a .tk-btn')].map(b => b.textContent.trim())));
  const flat = rowBtns.flat();
  for (const want of ['Plan…', 'Start editing', 'Plan post', 'Clear']) ok(`card page: "${want}"`, flat.includes(want), JSON.stringify(rowBtns));
  ok('card page: "Edit done" or "Edit again"', flat.includes('Edit done') || flat.includes('Edit again'), JSON.stringify(rowBtns));
  ok('card page: "Plan edits…"', await page.$$eval('#dpEdit .tk-btn', bs => bs.some(b => b.textContent.trim() === 'Plan edits…')));
  ok('card page: FB Reel own-cut switch', !!await page.$('#dpEdit input[onchange*="setFbOwnCut"]'));
  ok('card page: V/O select per planned outlet', await page.$$eval('#dpBody select[onchange*="setForVoice"]', s => s.length) >= 1);
  await page.evaluate(() => closeDetail && closeDetail());
  await page.waitForTimeout(150);
  // A finished edit: its final-video link line.
  await page.click('.ed-card[data-id="e5"][data-cut="igReel"]');
  await page.waitForTimeout(400);
  ok('card page: final video link on a finished edit', await page.$$eval('#dpEdit [onclick*="edFinalLink"]', b => b.length) >= 1);
  await page.context().close();
}

// ── Video review (Settings → Video approval): send a draft, ask for changes, send again, approve.
//    Made-up cards only. Signed in as Thirumal: first not an approver, then one. ──
if (!process.argv[3]) {
  console.log('Video review');
  for (const [name, vp, opts] of [['desk', { width: 1440, height: 900 }, {}], ['phone', { width: 390, height: 844 }, { touch: true }]]) {
    const page = await open(vp, opts);
    const cfg = ap => page.evaluate(c => window.applyTrackConfigSnapshot(c), { ...FX.trackConfig, approvers: ap });
    const card = '.ed-card[data-id="e4"][data-cut="igReel"]';
    const goText = () => page.$eval(`${card} .ed-go`, b => b.textContent.trim()).catch(() => '');
    ok(`${name}: no approvers — no review anywhere`, !await page.$('.ed-rv') && await goText() === 'Edit done');
    await page.evaluate(c => window.applyTrackConfigSnapshot(c), { ...FX.trackConfig, approvers: [{ name: 'Swami', email: 'swami@threepin.in' }], approversSince: Date.now() - 3600000 });
    await page.waitForTimeout(250);
    ok(`${name}: switched on today — a video finished before is not flagged`, !await page.$('.ed-card[data-id="e5"] .ed-rv'));
    await cfg([{ name: 'Swami', email: 'swami@threepin.in' }]);
    await page.waitForTimeout(250);
    ok(`${name}: approvers set — the cut being edited still says "Edit done" (it sends it for approval)`, await goText() === 'Edit done', await goText());
    ok(`${name}: …a finished video never sent says "Not sent for review"`, (await page.$eval('.ed-card[data-id="e5"] .ed-rv.no', b => b.textContent).catch(() => '')).includes('Not sent for review'));
    await page.click(`${card} .ed-more`); await page.waitForTimeout(80);
    ok(`${name}: …done without approval is still under ⋯`, await page.$$eval('#tkMoveMenu .tk-move-a', bs => bs.some(b => b.textContent.trim() === 'Mark done without approval')));
    await page.keyboard.press('Escape');
    await page.click(`${card} .ed-go`); await page.waitForTimeout(200);
    ok(`${name}: Send opens the review dialog`, await page.$eval('#rvModal', m => m.open && m.matches(':modal')));
    await page.screenshot({ path: `${OUT}/rv-${name}-send.png` });
    await page.click('#rvFtr .tk-btn.primary'); await page.waitForTimeout(80);
    ok(`${name}: …a link is needed`, (await page.$eval('#rvErr', e => e.textContent)).length > 0);
    await page.fill('#rvLink', 'https://drive.google.com/file/d/draft1/view');
    await page.fill('#rvNote', 'New intro');
    await page.click('#rvFtr .tk-btn.primary'); await page.waitForTimeout(300);
    ok(`${name}: sent — the card says In review`, !!await page.$(`${card} .ed-rv.wait`));
    ok(`${name}: …not an approver: no Review button, "Waiting for approval"`, await goText() === '' && !!await page.$(`${card} .ed-note`));
    await cfg([{ name: 'Swami', email: 'swami@threepin.in' }, { name: 'Thirumal', email: 'thirumal@threepin.in' }]);
    await page.waitForTimeout(250);
    ok(`${name}: as an approver — "Review" on the card`, await goText() === 'Review', await goText());
    ok(`${name}: …and "1 for you to review" in the summary`, (await page.$eval('.ed-rv-n', b => b.textContent).catch(() => '')).includes('1 for you to review'));
    await page.click(`${card} .ed-go`); await page.waitForTimeout(200);
    ok(`${name}: deciding on your own draft says so`, !!await page.$('#rvBody .rv-self'));
    await page.screenshot({ path: `${OUT}/rv-${name}-decide.png` });
    ok(`${name}: the review dialog sits in the middle of the screen`, await page.evaluate(() => { const r = document.getElementById('rvModal').getBoundingClientRect(); return Math.abs(r.top - (innerHeight - r.bottom)) < 4; }));
    await page.click('#rvFtr .tk-btn:not(.primary):not(.ghost)'); await page.waitForTimeout(80);
    ok(`${name}: asking for changes needs the changes`, (await page.$eval('#rvErr', e => e.textContent)).length > 0);
    await page.fill('#rvReply', 'Music lower. Cut the corridor shot at 0:12.');
    await page.click('#rvFtr .tk-btn:not(.primary):not(.ghost)'); await page.waitForTimeout(300);
    ok(`${name}: changes asked — on the card, and "Send the new version"`, !!await page.$(`${card} .ed-rv.chg`) && await goText() === 'Send the new version', await goText());
    await page.screenshot({ path: `${OUT}/rv-${name}-changes.png` });
    await page.click(`${card} .ed-go`); await page.waitForTimeout(200);
    ok(`${name}: …the changes show when sending again`, (await page.$eval('#rvBody', b => b.textContent)).includes('Music lower'));
    await page.fill('#rvLink', 'https://drive.google.com/file/d/draft2/view');
    await page.click('#rvFtr .tk-btn.primary'); await page.waitForTimeout(300);
    await page.click(`${card} .ed-go`); await page.waitForTimeout(200);
    ok(`${name}: round 2 — the earlier round listed`, (await page.$eval('#rvBody', b => b.textContent)).includes('Round 1'));
    await page.click('#rvFtr .tk-btn.primary'); await page.waitForTimeout(350);
    ok(`${name}: approved — the cut is Edit done, and says Approved`, !!await page.$(`.ed-done ${card} .ed-rv.ok`));
    ok(`${name}: …the approved draft is its final video`, await page.evaluate(() => window.trackApi.finalLinkOf(window.trackApi.listings().find(l => l.id === 'e4'), 'igReel')?.url) === 'https://drive.google.com/file/d/draft2/view');
    ok(`${name}: Posting reads it: approved, and the unapproved Story flagged`, await page.evaluate(() => { const A = window.trackApi, L = id => A.listings().find(l => l.id === id); return A.reviewOf(L('e4'), 'igReel').state === 'approved' && A.reviewOf(L('e5'), 'igStory').state === ''; }));
    await page.screenshot({ path: `${OUT}/rv-${name}-approved.png`, fullPage: name === 'phone' });
    // The card page: the line and the rounds.
    await page.click(`${card} .ed-rv.ok`); await page.waitForTimeout(200);
    ok(`${name}: the Approved line opens the rounds, nothing to send`, (await page.$eval('#rvTitle', e => e.textContent)).startsWith('Approved') && !await page.$('#rvLink'));
    await page.evaluate(() => closeReview());
    await page.evaluate(() => openEdDetail('e4')); await page.waitForTimeout(400);
    ok(`${name}: card page shows the review`, !!await page.$('#dpEdit .ed-rv.ok'));
    await page.screenshot({ path: `${OUT}/rv-${name}-cardpage.png` });
    await page.click('#dpEdit .ed-rv.ok'); await page.waitForTimeout(150);
    ok(`${name}: the review opens over the card page, focus inside it`, await page.$eval('#rvModal', d => d.open && d.contains(document.activeElement)));
    await page.keyboard.press('Escape'); await page.waitForTimeout(200);
    ok(`${name}: Escape closes the review, not the card page under it`, !await page.$eval('#rvModal', d => d.open) && await page.$eval('#dp', d => d.classList.contains('open')));
    ok(`${name}: …and focus goes back to the line that opened it`, await page.evaluate(() => !!document.activeElement && document.activeElement.classList.contains('ed-rv')));
    await page.evaluate(() => closeDetail()); await page.waitForTimeout(150);
    // Posting, with the flags.
    await page.evaluate(() => toggleView('posting')); await page.waitForTimeout(500);
    for (const m of ['cards', 'sheet']) {
      await page.evaluate(m => pgMode(m), m); await page.waitForTimeout(400);
      ok(`${name}: Posting (${m}) flags "Not sent for review" — only on edited videos not live anywhere`, await page.$$eval('.pg-rv.no', bs => bs.length) === 3, await page.$$eval('.pg-rv.no', bs => bs.map(b => b.textContent).join('|')));
      await page.screenshot({ path: `${OUT}/rv-${name}-posting-${m}.png`, fullPage: true });
    }
    await page.evaluate(() => pgPlanPost('e5', 'igStory')); await page.waitForTimeout(400);
    ok(`${name}: scheduling an unapproved video warns, and does not block`, !!await page.$('.pg-rv-warn'));
    await page.screenshot({ path: `${OUT}/rv-${name}-posting-dialog.png` });
    await page.keyboard.press('Escape'); await page.waitForTimeout(150);
    // Settings.
    await page.evaluate(() => toggleView('settings')); await page.waitForTimeout(300);
    const sec = await page.$$eval('.cf-wrap section, .cf-wrap .cf-sec', ss => ss.map(s => s.textContent).find(t => t.includes('Video approval')) || '');
    ok(`${name}: Settings lists the approvers`, sec.includes('Swami') && sec.includes('Thirumal'));
    await page.evaluate(() => { const h = [...document.querySelectorAll('.cf-wrap *')].find(e => e.children.length === 0 && e.textContent.trim() === 'Video approval'); if (h) h.scrollIntoView(); });
    await page.screenshot({ path: `${OUT}/rv-${name}-settings.png` });
    await page.context().close();
  }
}

// The link from My Tasks ("Review it"): the card opens with its review over it.
if (!process.argv[3]) {
  const ls = FX.listings.map(l => (l.id === 'e4' ? { ...l, cutReview: { igReel: { rounds: [{ link: 'https://drive.google.com/file/d/d9/view', at: Date.now() - 3600000, by: 'Rajesh' }] } } } : l));
  const page = await open({ width: 390, height: 844 }, { touch: true, query: '?listing=e4&review=igReel', listings: ls,
    cfg: { ...FX.trackConfig, approvers: [{ name: 'Thirumal', email: 'thirumal@threepin.in' }] } });
  await page.waitForTimeout(900);
  ok('My Tasks link: the card opens with "Review the draft" over it', await page.$eval('#rvModal', d => d.open).catch(() => false)
    && (await page.$eval('#rvTitle', e => e.textContent)).startsWith('Review the draft') && await page.$eval('#dp', d => d.classList.contains('open')));
  await page.screenshot({ path: `${OUT}/rv-link.png` });
  await page.context().close();
}

// "Edit done" with approvals on (owner, 15 Dec 2026 — "not clear about using it"): the editor's one
// button asks for the video's link and sends it; the approvers are e-mailed; an approver finishing a
// video can approve it themselves.
if (!process.argv[3]) {
  console.log('Edit done → approval');
  const cfgOn = { ...FX.trackConfig, approvers: [{ name: 'Swami', email: 'swami@threepin.in' }, { name: 'Thirumal', email: 'thirumal@threepin.in' }], approversSince: Date.now() };
  const card = '.ed-card[data-id="e4"][data-cut="igReel"]';
  for (const how of ['send', 'self']) {
    apiCalls.length = 0;
    const page = await open({ width: 390, height: 844 }, { touch: true, api: true, cfg: cfgOn });
    const goText = () => page.$eval(`${card} .ed-go`, b => b.textContent.trim()).catch(() => '');
    if (how === 'send') {
      ok('the card being edited still says "Edit done"', await goText() === 'Edit done', await goText());
      await page.click(`${card} .ed-more`); await page.waitForTimeout(80);
      ok('…"Mark done without approval" is under ⋯', await page.$$eval('#tkMoveMenu .tk-move-a', bs => bs.some(b => b.textContent.trim() === 'Mark done without approval')));
      await page.keyboard.press('Escape');
    }
    await page.click(`${card} .ed-go`); await page.waitForTimeout(250);
    if (how === 'send') {
      ok('Edit done opens "Edit done — Reel + FB, …" with the approval steps', (await page.$eval('#rvTitle', e => e.textContent)).startsWith('Edit done — Reel + FB'));
      ok('…with the three steps, step 1 on', await page.$$eval('#rvBody .rv-steps li', ls => ls.length === 3 && ls[0].classList.contains('on')));
      ok('…and says who gets the e-mail', (await page.$eval('#rvBody', b => b.textContent)).includes('Swami and Thirumal get an e-mail'));
      ok('…an approver can approve it themselves', (await page.$$eval('#rvFtr .tk-btn', bs => bs.map(b => b.textContent.trim()))).includes('Approve it myself'));
      await page.screenshot({ path: `${OUT}/rv-editdone.png` });
      await page.fill('#rvLink', 'https://drive.google.com/file/d/new1/view');
      await page.click('#rvFtr .tk-btn.primary'); await page.waitForTimeout(700);
      ok('sent — the server is told, to e-mail the approvers', apiCalls.some(c => c.action === 'video-review-notify' && c.listingId === 'e4' && c.cut === 'igReel'), JSON.stringify(apiCalls));
      ok('…and the toast says they were e-mailed', (await page.$eval('#toast', t => t.textContent)).includes('e-mailed to Swami and Thirumal'), await page.$eval('#toast', t => t.textContent));
      ok('…the card waits, in Editing, with "Review" for an approver', !!await page.$(`.ed-active ${card} .ed-rv.wait`) && await goText() === 'Review', await goText());
    } else {
      await page.fill('#rvLink', 'https://drive.google.com/file/d/new2/view');
      await page.click('#rvFtr .tk-btn:not(.primary):not(.ghost)'); await page.waitForTimeout(700);
      ok('"Approve it myself": the edit is done and approved, at once', !!await page.$(`.ed-done ${card} .ed-rv.ok`));
      ok('…the approved video is its final link', await page.evaluate(() => window.trackApi.finalLinkOf(window.trackApi.listings().find(l => l.id === 'e4'), 'igReel')?.url) === 'https://drive.google.com/file/d/new2/view');
      ok('…and My Day\'s list is told', apiCalls.some(c => c.action === 'video-review-notify' && c.listingId === 'e4'));
    }
    await page.context().close();
  }
}

// ── Every other state of the Editor, for review: dialogs, the sheet, one editor's work, the card page ──
if (!process.argv[3] || process.env.ED_STATES) {
  console.log('States');
  for (const [name, vp, opts] of [['desk', { width: 1440, height: 900 }, {}], ['phone', { width: 390, height: 844 }, { touch: true }]]) {
    const page = await open(vp, opts);
    const anyId = await page.$eval('.ed-card', c => c.dataset.id);
    // Plan the edit.
    await page.evaluate(id => openEditPlan(id), anyId);
    await page.waitForTimeout(200);
    ok(`${name}: Plan the edit opens`, await page.$eval('#edModal', m => m.classList.contains('open')));
    await page.screenshot({ path: `${OUT}/state-${name}-plan.png` });
    await page.evaluate(() => closeEditPlan());
    // Shoot done (the shooter's dialog).
    const shootId = await page.$$eval('.ed-shoot_planned .ed-card', cs => (cs[0] || {}).dataset ? cs[0].dataset.id : '');
    if (shootId) {
      await page.evaluate(id => openWrapModal(id), shootId);
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${OUT}/state-${name}-wrap.png` });
      await page.evaluate(() => closeWrapModal());
    }
    // "⋯" on a card.
    const more = await page.$('.ed-card .ed-more');
    if (more) { await more.click(); await page.waitForTimeout(150); await page.screenshot({ path: `${OUT}/state-${name}-menu.png` }); await page.keyboard.press('Escape'); }
    // One editor's work: tap their tile.
    const tile = await page.$('.ed-tile');
    if (tile) { await tile.click(); await page.waitForTimeout(250); await page.screenshot({ path: `${OUT}/state-${name}-person.png`, fullPage: true }); await page.click('.ed-tile.on'); await page.waitForTimeout(150); }
    // The property sheet, open.
    await page.evaluate(() => { const d = document.querySelector('.sh-wrap'); if (d && !d.open) { d.open = true; d.dispatchEvent(new Event('toggle')); } });
    await page.waitForTimeout(300);
    const sheet = await page.$('.sh-wrap');
    if (sheet) { await sheet.scrollIntoViewIfNeeded(); await page.screenshot({ path: `${OUT}/state-${name}-sheet.png` }); }
    await page.evaluate(() => { try { localStorage.removeItem('track.sheetOpen'); } catch (e) {} });
    // The card page, whole.
    const cutCard = await page.$('.ed-card[data-cut]') || await page.$('.ed-card');
    await cutCard.click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${OUT}/state-${name}-cardpage.png`, fullPage: false });
    const body = await page.$('#dpBody');
    if (body) {
      const h = await body.evaluate(b => b.scrollHeight);
      for (let y = 0, i = 1; y < h && i <= 4; y += vp.height - 160, i++) {
        await body.evaluate((b, y) => { b.scrollTop = y; }, y);
        await page.waitForTimeout(100);
        await page.screenshot({ path: `${OUT}/state-${name}-cardpage-${i}.png` });
      }
    }
    await page.context().close();
  }
  // Nothing at all: the Editor's empty state.
  const page = await open({ width: 1440, height: 900 });
  await page.evaluate(() => window.applyListingsSnapshot([]));
  await page.waitForTimeout(200);
  await page.screenshot({ path: `${OUT}/state-desk-empty.png` });
  await page.context().close();
}
await browser.close();
if (errors.length) { console.error('\nFAILED:\n  ' + errors.join('\n  ')); process.exit(1); }
console.log('\nAll good. Screenshots in ' + OUT);
