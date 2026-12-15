// ═══════ REFERENCE VIDEO — Shoot & Media, from a new property to its post live ═══════
//
//   node tests/guide-video.mjs [outDir]
//
// Owner, 15 Dec 2026: "show the simulation of how to work, with screenshots — a reference video on how
// to work from property addition to post live, and how to track them". The real Shoot & Media page,
// driven on made-up cards (nothing is saved anywhere): each step is a screenshot with a caption and the
// button to press ringed, then a spoken line (macOS `say`), joined into one MP4 with ffmpeg.
//
// Out: <outDir>/slides/NN.png, <outDir>/guide.mp4, <outDir>/steps.json (what each slide says).
// Needs: Chrome, ffmpeg (~/.local/bin/ffmpeg or on PATH), macOS `say`.
import { chromium } from 'playwright';
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { defaultStages } from '../track-assets/track-pipeline.js';

const OUT = process.argv[2] || 'tests/out/guide-video';
const SLIDES = join(OUT, 'slides'), AUDIO = join(OUT, 'audio'), SEG = join(OUT, 'seg');
for (const d of [SLIDES, AUDIO, SEG]) { rmSync(d, { recursive: true, force: true }); mkdirSync(d, { recursive: true }); }
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const FFMPEG = [join(homedir(), '.local/bin/ffmpeg'), '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg'].find(existsSync) || 'ffmpeg';
const FFPROBE = FFMPEG.replace(/ffmpeg$/, 'ffprobe');
const VOICE = process.env.GUIDE_VOICE || 'Aman';
const NOW = Date.now(), H = 3600000, D = 24 * H;
const T = 't_3pinrealty';
const day = ts => { const d = new Date(ts); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// ── The board before we start: a few cards already moving, so the columns are not empty ──
const stages = defaultStages();
const sid = key => stages.find(s => s.key === key).id;
const base = (id, title, code, key, extra) => ({ id, tenantId: T, title, propertyCode: code, location: title.split(',').pop().trim(),
  stageId: sid(key), media: {}, stageChangedAt: NOW - 2 * D, createdAt: NOW - 10 * D, updatedAt: NOW - H, ...extra });
const cut = (status, by, extra) => ({ status, by, planAt: NOW - D, dueAt: NOW + D, ...(status !== 'planned' ? { startedAt: NOW - 5 * H } : {}), ...(status === 'done' ? { doneAt: NOW - 2 * H } : {}), log: [], ...extra });
const LISTINGS = [
  base('e1', 'Sea-view 3BHK, Besant Nagar', 'BSNT0001', 'shoot_scheduled', { shootAt: NOW + 26 * H, shootAssignee: 'Pradeep', forPlan: { igReel: true, yt: true } }),
  base('e3', '2BHK resale, Loganathan Colony', 'MYLA0004', 'shoot_done', { shootAt: NOW - 3 * D, shootDoneAt: NOW - 3 * D, shootAssignee: 'Rajesh', photosLink: 'https://drive.google.com/x', forPlan: { igStory: true, igReel: true } }),
  base('e5', 'Commercial building, Anna Nagar', 'ANR005', 'shoot_done', { shootDoneAt: NOW - 5 * D, forPlan: { igStory: true },
    cuts: { igStory: cut('done', 'Pradeep') } }),
  base('e6', '2 & 3 BHK for rent, Alwarpet', 'ALWP0001', 'live', { shootDoneAt: NOW - 9 * D, forPlan: { igReel: true }, cuts: { igReel: cut('done', 'Rajesh', { doneAt: NOW - 6 * D }) } }),
];
const ch = (status, at, extra) => ({ status, at, ...extra });
const POSTS = [
  { id: 'p5', tenantId: T, propertyCode: 'ANR005', propertyId: 'e5', title: 'Commercial building, Anna Nagar', channels: { igStory: ch('scheduled', NOW + 20 * H), igReel: ch('na', 0), fbReel: ch('na', 0), yt: ch('na', 0) } },
  { id: 'p6', tenantId: T, propertyCode: 'ALWP0001', propertyId: 'e6', title: '2 & 3 BHK for rent, Alwarpet', channels: { igReel: ch('live', NOW - 2 * D, { liveAt: NOW - 2 * D, url: 'https://instagram.com/p/x' }), igStory: ch('na', 0), fbReel: ch('yet', 0), yt: ch('na', 0) } },
];
const CONFIG = { voiceBy: 'Swami', voiceByEmail: 'swami@threepin.in', editors: ['Rajesh', 'Pradeep'],
  approvers: [{ name: 'Swami', email: 'swami@threepin.in' }, { name: 'Thirumal', email: 'thirumal@threepin.in' }], approversSince: NOW - 30 * D };
const TEAM = { a: { email: 'rajesh@threepin.in' }, b: { email: 'swami@threepin.in' }, c: { email: 'pradeep@threepin.in' }, d: { email: 'thirumal@threepin.in' } };

const STUB = `
window.trackFirebase = {
  saveListing: async () => {}, deleteListing: async () => {}, savePipeline: async () => {}, patchLead: async () => {},
  getLeadConversation: async () => null, getInventory: async () => [], getListingHistory: async () => [],
  saveHistory: async () => {}, deleteHistory: async () => {}, savePosting: async () => {}, deletePosting: async () => {},
  saveTrackConfig: async () => {}
};
window.trackAuth = { login: async () => {}, logout: async () => {}, getTenantId: () => '${T}', getIdToken: async () => 'guide' };
setTimeout(() => {
  window.onTrackAuthChange({ email: window.__me || 'thirumal@threepin.in' }, '${T}');
  window.applyTrackTeamSnapshot(${JSON.stringify(TEAM)});
  window.applyTrackConfigSnapshot(${JSON.stringify(CONFIG)});
  window.applyTrackPipelineSnapshot(${JSON.stringify(stages)});
  window.applyListingsSnapshot(window.__listings || ${JSON.stringify(LISTINGS)});
  if (window.applyPostingSnapshot) window.applyPostingSnapshot(window.__posts || ${JSON.stringify(POSTS)});
  window.applyTrackLeadsSnapshot([]);
  window.__ready = true;
}, 0);
`;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png', '.jpg': 'image/jpeg', '.webmanifest': 'application/json' };

// ── The caption, the "who you are" tag and the ring round the next thing to press ──
const OVERLAY_CSS = `
#gCap,.gRing,.gTap{inset:auto;margin:0;overflow:visible;padding:0;background:transparent;border:0;color:inherit}
#gCap{position:fixed;inset:auto;left:50%;bottom:22px;transform:translateX(-50%);z-index:2147483646;width:min(980px,calc(100vw - 48px));background:rgba(20,20,22,.94)!important;color:#fff!important;border-radius:16px;padding:16px 22px 18px!important;font:500 17px/1.45 Inter,system-ui,sans-serif;box-shadow:0 12px 40px rgba(0,0,0,.35);pointer-events:none}
#gCap .k{display:inline-block;background:#F57C00;color:#fff;font:700 12px/1 Inter,system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase;padding:6px 10px;border-radius:99px;margin-right:10px;vertical-align:2px}
#gCap b.t{font-size:21px;font-weight:700}
#gCap p{margin:6px 0 0;color:#E6E6E6}
#gCap.top{bottom:auto;top:18px}
#gCap .who{float:right;font:600 13px/1 Inter,system-ui,sans-serif;color:#FFB74D;margin-top:6px}
.gRing{position:fixed;z-index:2147483645;border:4px solid #F57C00!important;border-radius:12px;box-shadow:0 0 0 6px rgba(245,124,0,.28);pointer-events:none}
.gTap{position:fixed;z-index:2147483646;width:34px;height:34px;margin:-6px 0 0 -6px;pointer-events:none;filter:drop-shadow(0 3px 6px rgba(0,0,0,.35))}
`;
async function overlay(page, { step, title, line, who, ring }) {
  await page.evaluate(({ css, step, title, line, who, ring }) => {
    if (!document.getElementById('gCss')) { const s = document.createElement('style'); s.id = 'gCss'; s.textContent = css; document.head.appendChild(s); }
    document.querySelectorAll('#gCap,#gWho,.gRing,.gTap').forEach(e => e.remove());
    // The page's own toasts would sit behind the caption: hidden while the picture is taken.
    document.querySelectorAll('#toast, .toast, #pgUndo').forEach(e => { e.style.visibility = 'hidden'; });
    const cap = document.createElement('div'); cap.id = 'gCap';
    cap.innerHTML = `${who ? '<span class="who"></span>' : ''}<span class="k">${step}</span><b class="t"></b><p></p>`;
    cap.querySelector('.t').textContent = title; cap.querySelector('p').textContent = line;
    if (who) cap.querySelector('.who').textContent = 'You are: ' + who;
    document.body.appendChild(cap);
    let low = 0;
    for (const sel of [].concat(ring || [])) {
      const el = [...document.querySelectorAll(sel.css || sel)].find(e => { const r = e.getBoundingClientRect(); return r.width && r.height && (!sel.text || e.textContent.includes(sel.text)); });
      if (!el) continue;
      el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const r = el.getBoundingClientRect(), pad = 6;
      low = Math.max(low, r.bottom);
      const g = document.createElement('div'); g.className = 'gRing';
      Object.assign(g.style, { left: r.left - pad + 'px', top: r.top - pad + 'px', width: r.width + 2 * pad + 'px', height: r.height + 2 * pad + 'px' });
      document.body.appendChild(g);
      if (!sel.noTap) {
        const t = document.createElement('div'); t.className = 'gTap';
        t.innerHTML = '<svg viewBox="0 0 24 24" width="34" height="34"><path d="M5 2l14 11-6 1 4 8-3 1-4-8-5 4z" fill="#fff" stroke="#212121" stroke-width="1.4" stroke-linejoin="round"/></svg>';
        Object.assign(t.style, { left: r.left + r.width * 0.62 + 'px', top: r.top + r.height * 0.55 + 'px' });
        document.body.appendChild(t);
      }
    }
    // The caption never hides what to press: below it is near the bottom, it goes to the top.
    if (low > innerHeight - 190) cap.classList.add('top');
    // Above a modal <dialog> too: the overlay goes in the top layer, after it.
    for (const e of document.querySelectorAll('.gRing,.gTap,#gCap')) { e.setAttribute('popover', 'manual'); try { e.showPopover(); } catch (x) {} }
  }, { css: OVERLAY_CSS, step, title, line, who, ring });
  await page.waitForTimeout(120);
}
const clearOverlay = page => page.evaluate(() => { document.querySelectorAll('#gCap,#gWho,.gRing,.gTap').forEach(e => e.remove()); document.querySelectorAll('#toast, .toast, #pgUndo').forEach(e => { e.style.visibility = ''; }); });

// ── Slides: each a screenshot and the words said over it ──
const slides = [];
async function shot(page, o) {
  await overlay(page, o);
  const n = String(slides.length + 1).padStart(2, '0');
  const png = join(SLIDES, n + '.png');
  await page.screenshot({ path: png, scale: o.device ? 'device' : 'css' });
  slides.push({ png, say: o.say || `${o.title}. ${o.line}`, step: o.step, title: o.title, line: o.line });
  await clearOverlay(page);
}

const browser = await chromium.launch({ channel: 'chrome' });
const errors = [];
async function open({ me, listings, posts }) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  await ctx.addInitScript(([me, l, p]) => {
    try { localStorage.clear(); localStorage.setItem('track.mode', 'board'); } catch (e) {}
    window.__me = me; if (l) window.__listings = l; if (p) window.__posts = p;
  }, [me, listings || null, posts || null]);
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(e.message));
  page.on('dialog', d => d.accept());
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'cdnjs.cloudflare.com') return route.continue();
    if (url.hostname !== 'track.local') return route.abort();
    if (url.pathname === '/api/agent') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, state: 'waiting', emailed: ['swami@threepin.in', 'thirumal@threepin.in'] }) });
    if (url.pathname === '/track-assets/firebase-sync.js') return route.fulfill({ contentType: 'text/javascript', body: STUB });
    const file = join(ROOT, decodeURIComponent(url.pathname));
    if (!existsSync(file)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType: TYPES[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
  });
  await page.goto('http://track.local/propertytrack.html');
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 15000 });
  await page.waitForTimeout(600);
  return page;
}
const setVal = (page, sel, v) => page.evaluate(([s, v]) => { const e = document.querySelector(s); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }, [sel, v]);
const NEWID = () => page.evaluate(() => window.trackApi.listings().find(l => l.title === '3BHK with garden, Kotturpuram').id);

// ════════ 1 · A new property ════════
let page = await open({ me: 'thirumal@threepin.in' });
const WHO_OFFICE = 'Thirumal (office)';
{
  const tp = await page.context().newPage();
  await tp.setViewportSize({ width: 1440, height: 900 });
  await tp.setContent(`<body style="margin:0;height:100vh;display:grid;place-items:center;background:#FAFAFA;font-family:Inter,system-ui,Arial,sans-serif;color:#212121">
    <div style="text-align:center;max-width:980px"><div style="color:#F57C00;font-weight:700;letter-spacing:.1em;font-size:16px;text-transform:uppercase">3 PIN Realty · Shoot &amp; Media</div>
    <h1 style="font-size:54px;line-height:1.15;margin:14px 0 18px">From a new property<br>to its post live</h1>
    <p style="font-size:21px;color:#555;margin:0 0 34px">How to work it, step by step — and how to track every property</p>
    <div style="display:inline-flex;gap:10px;flex-wrap:wrap;justify-content:center">${['Add', 'Shoot', 'Edit', 'Approve', 'Post', 'Track'].map((t, i) => `<span style="background:${i === 3 ? '#F57C00' : '#fff'};color:${i === 3 ? '#fff' : '#212121'};border:1px solid #E0E0E0;border-radius:99px;padding:10px 18px;font-weight:600;font-size:17px">${i + 1} · ${t}</span>`).join('<span style="align-self:center;color:#BBB">→</span>')}</div>
    <p style="font-size:14px;color:#999;margin-top:40px">Made-up properties · the real Shoot &amp; Media page</p></div></body>`);
  const n = '00';
  await tp.screenshot({ path: join(SLIDES, n + '.png'), scale: 'css' });
  slides.push({ png: join(SLIDES, n + '.png'), say: 'How we work in Shoot and Media: from a new property, to its post live. Step by step, and how to track every property.', step: 'Intro', title: 'From a new property to its post live', line: '' });
  await tp.close();
}
await shot(page, { step: 'Start', title: 'The Shoot & Media board', line: 'Every property we market moves left to right: New listing → Shoot → Edit → Approval → Posted.', who: WHO_OFFICE,
  ring: [{ css: '.tk-btn.primary', text: 'New listing' }], say: 'This is the Shoot and Media board. Every property we market moves from left to right: new listing, shoot, edit, approval, and posted. To add a property, press New listing.' });
await page.evaluate(() => openAddModal()); await page.waitForTimeout(300);
for (const [k, v] of [['title', '3BHK with garden, Kotturpuram'], ['propertyCode', 'KTPM0007'], ['location', 'Kotturpuram'], ['config', '3 BHK'], ['askingPrice', '₹3.4 Cr'], ['sqft', '1,850'], ['sellerName', 'Mr. Raghavan'], ['sellerPhone', '98400 11223']]) await setVal(page, '#mm_' + k, v);
await setVal(page, '#mm_deal', 'sale'); await setVal(page, '#mm_propType', 'apartment');
await page.evaluate(() => { const s = document.getElementById('mm_shootAssignee'); const o = [...s.options].find(o => /Rajesh/.test(o.textContent)); if (o) { s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); } });
await page.evaluate(() => document.getElementById('bpCodeSug') || document.querySelectorAll('.bp-sug').forEach(e => e.classList.remove('open')));
await shot(page, { step: 'Step 1', title: 'Add the property', line: 'Title, Property ID, location, price, owner — and who will shoot it. Then Save.', who: WHO_OFFICE,
  ring: [{ css: '#mModal .tk-btn.primary', text: 'Save' }], say: 'Step one. Fill in the title, the property ID, location, price and the owner. Pick who will shoot it, and press Save.' });
await page.evaluate(() => saveModal(true)); await page.waitForTimeout(500);
let id = await NEWID();
await page.evaluate(() => window.closeDetail && closeDetail()); await page.waitForTimeout(300);
await page.evaluate(id => { const c = document.querySelector(`.tk-card[data-id="${id}"]`); if (c) c.scrollIntoView({ block: 'center', inline: 'center' }); }, id);
await shot(page, { step: 'Step 1', title: 'It is on the board, in New listing', line: 'Next: book the shoot. Open the card, or use “Book →” on it.', who: WHO_OFFICE,
  ring: [{ css: `.tk-card[data-id="${id}"]`, noTap: true }], say: 'The property is now on the board, in New listing. Next, book the shoot.' });


// Who is at the keyboard (the same page, signed in as another person — nothing else changes).
const as = (email) => page.evaluate(([e, t]) => window.onTrackAuthChange({ email: e }, t), [email, T]).then(() => page.waitForTimeout(300));
const WHO_ED = 'Rajesh (editor)', WHO_APP = 'Thirumal (approver)';
const card = (k) => k ? `.ed-card[data-id="${id}"][data-cut="${k}"]` : `.tk-card[data-id="${id}"]`;
const centre = sel => page.evaluate(s => { window.scrollTo(0, 0); document.querySelectorAll('main, .tk-main, #boardView').forEach(e => { e.scrollTop = 0; }); const c = document.querySelector(s); if (c) c.scrollIntoView({ block: 'nearest', inline: 'center' }); }, sel).then(() => page.waitForTimeout(250));

// ════════ 2 · The shoot ════════
await page.evaluate(id => openShootModal(id), id); await page.waitForTimeout(300);
await setVal(page, '#shDate', day(NOW + D));
await page.evaluate(() => { const s = document.getElementById('shTime'); const o = [...s.options].find(o => /^(10:00|10:00 AM|10 AM)/i.test(o.textContent.trim()) || o.value === '10:00'); if (o) { s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); } });
await setVal(page, '#shContact', '98400 11223');
await shot(page, { step: 'Step 2', title: 'Book the shoot', line: 'Pick the date and time, who shoots, and who opens the door. Save moves it to Shoot scheduled.', who: WHO_OFFICE,
  ring: [{ css: '#shModal .tk-btn.primary', text: 'Save' }], say: 'Step two. Book the shoot: the date and time, who shoots, and the site contact. Saving moves the card to Shoot scheduled.' });
await page.evaluate(() => saveShoot()); await page.waitForTimeout(400);
await page.evaluate(() => window.closeDetail && closeDetail()); await page.waitForTimeout(200);
await centre(card());
await shot(page, { step: 'Step 2', title: 'Shoot scheduled', line: 'The card shows the day, the time and who is shooting. It turns red if the day passes without the shoot.', who: WHO_OFFICE,
  ring: [{ css: card(), noTap: true }], say: 'The card now shows the shoot day, the time, and who is shooting. If the day passes without the shoot, it turns red.' });
await page.evaluate(id => openWrapModal(id), id); await page.waitForTimeout(300);
await page.evaluate(() => document.querySelectorAll('#wrapList input[type=checkbox]').forEach((c, i) => { if (i < 3) c.checked = true; }));
await setVal(page, '#wrapPhotos', 'https://drive.google.com/drive/folders/KTPM0007-shoot');
await setVal(page, '#wrapNotes', 'Terrace shot at sunset. Kitchen redone — owner wants it shown.');
await shot(page, { step: 'Step 3', title: 'After the shoot: Shoot done', line: 'Tick what was shot, paste the Drive folder link, add a note. This is what the editor works from.', who: 'Rajesh (shoot)',
  ring: [{ css: '#wrapModal .tk-btn.primary' }], say: 'Step three. After the shoot, mark it done. Tick what was shot, paste the Google Drive folder link, and add a note. This is what the editor works from.' });
await page.evaluate(() => saveWrap()); await page.waitForTimeout(400);
await page.evaluate(() => window.closeDetail && closeDetail()); await page.waitForTimeout(200);

// ════════ 3 · The edit (the Editor view) ════════
await page.evaluate(() => setBoardMode('editor')); await page.waitForTimeout(500);
await centre(card());
const shootDoneCard = `.ed-card[data-id="${id}"]`;
await shot(page, { step: 'Step 4', title: 'The Editor view', line: 'Board → Editor. One column per step of the edit. New shoots wait in Shoot done for their edits to be planned.', who: WHO_OFFICE,
  ring: [{ css: '.tk-seg button, [onclick*="setBoardMode(\'editor\')"]', text: 'Editor', noTap: true }, { css: shootDoneCard + ' .ed-go' }],
  say: 'Now switch to the Editor view. Each column is a step of the edit. A new shoot waits in Shoot done until its edits are planned. Press Plan edits.' });
await page.evaluate(id => openEditPlan(id), id); await page.waitForTimeout(350);
await page.evaluate(() => { document.querySelectorAll('#edCuts input[type=checkbox]').forEach(c => { const l = c.closest('label'); const want = /Reel|Story/.test(l ? l.textContent : ''); if (c.checked !== want) c.click(); }); });
await page.evaluate(() => { const s = document.getElementById('edWho'); const o = [...s.options].find(o => /Rajesh/.test(o.textContent)); if (o) { s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); } });
await setVal(page, '#edDay', day(NOW + D)); await setVal(page, '#edDue', day(NOW + 2 * D));
await setVal(page, '#edNote', 'Open on the garden. Price card at the end.');
await shot(page, { step: 'Step 4', title: 'Plan the edits', line: 'Tick the outlets (each is its own video), pick the editor, the edit day and when it must be delivered.', who: WHO_OFFICE,
  ring: [{ css: '#edCuts', noTap: true }, { css: '#edModal .tk-btn.primary' }], say: 'Plan the edits. Tick the outlets, for example the Reel and the Story: each one is its own video. Pick the editor, the edit day, and the delivery date. Save.' });
await page.evaluate(() => saveEditPlan()); await page.waitForTimeout(450);
await as('rajesh@threepin.in');
await page.evaluate(() => setBoardMode('editor')); await page.waitForTimeout(400);
await centre(card('igReel'));
await shot(page, { step: 'Step 5', title: 'The editor starts', line: 'Each outlet is a card. When you start working on one, press Start editing — the office sees it is on.', who: WHO_ED,
  ring: [{ css: card('igReel') + ' .ed-go' }], say: 'Step five. Each outlet is now its own card. When the editor starts, press Start editing, so the office can see the work is on.' });
await page.evaluate(id => edStep(id, 'start', null, 'igReel'), id); await page.waitForTimeout(450);
await centre(card('igReel'));
await shot(page, { step: 'Step 6', title: 'Finished? Press Edit done', line: 'Upload the video to Google Drive first. Edit done asks for its link and sends it for approval.', who: WHO_ED,
  ring: [{ css: card('igReel') + ' .ed-go' }], say: 'Step six. When the video is ready, upload it to Google Drive. Then press Edit done.' });
await page.evaluate(id => openReview(id, 'igReel'), id); await page.waitForTimeout(350);
await setVal(page, '#rvLink', 'https://drive.google.com/file/d/KTPM0007-reel-v1/view');
await setVal(page, '#rvNote', 'Garden opening, price card at the end.');
await shot(page, { step: 'Step 6', title: 'Paste the Drive link, send for approval', line: 'In Drive: Share → anyone with the link. Swami and Thirumal get an e-mail, and it goes to the top of their My Day.', who: WHO_ED,
  ring: [{ css: '#rvLink', noTap: true }, { css: '#rvFtr .tk-btn.primary' }], say: 'Paste the video link. In Drive, share it so anyone with the link can open it. Add what to look at, and press Send for approval. Swami and Thirumal get an e-mail, and it goes to the top of their My Day.' });
await page.evaluate(() => rvSend()); await page.waitForTimeout(700);
await centre(card('igReel'));
await shot(page, { step: 'Step 6', title: 'Waiting for approval', line: 'The card says “In review” and who it is waiting for. Nothing to do until they answer.', who: WHO_ED,
  ring: [{ css: card('igReel') + ' .ed-rv', noTap: true }], say: 'The card now says In review, and who it is waiting for. Nothing more to do until they answer.' });


// ════════ 4 · Approval ════════
// The e-mail Swami and Thirumal get (the real template, api/_video-review.js).
{
  const { reviewEmail } = await import('../api/_video-review.js');
  const x = await page.evaluate(id => { const l = window.trackApi.listings().find(l => l.id === id); return { id: l.id, title: l.title, propertyCode: l.propertyCode }; }, id);
  const m = reviewEmail({ x, k: 'igReel', last: { link: 'https://drive.google.com/file/d/KTPM0007-reel-v1/view', note: 'Garden opening, price card at the end.', by: 'Rajesh' }, round: 1 });
  // Drawn at 960×600 and saved at 1.5× (1440×900): the e-mail is big enough to read in the video.
  const mctx = await browser.newContext({ viewport: { width: 960, height: 600 }, deviceScaleFactor: 1.5 });
  const mp = await mctx.newPage();
  await mp.setContent(`<div style="font:14px Arial;color:#555;padding:18px 0 0 calc(50% - 260px)"><b style="color:#212121">From:</b> 3 PIN Realty CRM &nbsp; <b style="color:#212121">To:</b> Swami, Thirumal<br><b style="color:#212121">Subject:</b> ${m.subject.replace(/</g, '&lt;')}</div>` + m.html.replace(/^<!doctype html><html><body[^>]*>/, '<div style="padding:14px 12px 160px;background:#F4F4F4;font-family:Arial,Helvetica,sans-serif;color:#212121">').replace('</body></html>', '</div>'));
  await mp.evaluate(() => { document.body.style.margin = '0'; document.body.style.fontFamily = 'Arial,Helvetica,sans-serif'; });
  await mp.waitForTimeout(200);
  await shot(mp, { step: 'Step 7', title: 'Swami and Thirumal get an e-mail', line: '“Watch the draft” opens the video. “Approve or ask for changes” opens it on the board, ready to decide.', who: WHO_APP,
    ring: [{ css: 'a', text: 'Approve or ask' }], device: true, say: 'Step seven. Swami and Thirumal get this e-mail. Watch the draft opens the video. Approve or ask for changes opens it on the board, ready to decide.' });
  await mctx.close();
}
// Their My Day: on the real CRM stack (database emulator) when Java is there — else this slide is left out.
if (process.env.JAVA_HOME) {
  try {
    const { startStack } = await import('./_agent-stack.mjs');
    const S = await startStack({ emuPort: 8496, webPort: 8597 });
    const l = await page.evaluate(id => window.trackApi.listings().find(l => l.id === id), id);
    await S.db.collection('listings').doc(id).set({ ...JSON.parse(JSON.stringify(l)), tenantId: S.T });
    await S.db.collection('settings').doc(S.T).set({ trackConfig: { approvers: CONFIG.approvers, approversSince: CONFIG.approversSince } }, { merge: true });
    await S.api('rajesh', 'video-review-notify', { listingId: id, cut: 'igReel' });
    const th = await S.as('thirumal', { viewport: { width: 1440, height: 900 } });
    await th.page.goto(S.BASE + '/myday.html');
    await S.until(() => th.page.evaluate(() => !!document.querySelector('#s-videos')), 30000);
    await th.page.waitForTimeout(500);
    await shot(th.page, { step: 'Step 7', title: 'And it is at the top of their My Day', line: 'Videos to approve comes first — above calls and requests — until it is decided. It is in My Tasks too.', who: WHO_APP,
      ring: [{ css: '#s-videos .btn.primary' }], say: 'It is also at the top of their My Day, above calls and requests, until it is decided. And it is in My Tasks.' });
    await S.stop();
  } catch (e) { console.log('My Day slide left out:', e.message); }
}
await as('thirumal@threepin.in');
await page.evaluate(id => openReview(id, 'igReel'), id); await page.waitForTimeout(350);
await setVal(page, '#rvReply', 'Show the garden longer at the start. Music a little lower.');
await shot(page, { step: 'Step 8', title: 'Watch it, then decide', line: 'Write what to change and press “Ask for changes” — or press Approve. The editor sees your comments either way.', who: WHO_APP,
  ring: [{ css: '#rvFtr .tk-btn', text: 'Ask for changes' }, { css: '#rvFtr .tk-btn.primary', noTap: true }], say: 'Step eight. Open the draft and watch it. Write what to change and press Ask for changes, or press Approve. The editor sees your comments either way.' });
await page.evaluate(() => rvDecide('changes')); await page.waitForTimeout(500);
await as('rajesh@threepin.in');
await centre(card('igReel'));
await shot(page, { step: 'Step 8', title: 'Changes asked: the editor fixes it', line: 'The card shows the comments. Make the changes, upload the new version to Drive, press “Send the new version”.', who: WHO_ED,
  ring: [{ css: card('igReel') + ' .ed-rv', noTap: true }, { css: card('igReel') + ' .ed-go' }], say: 'If changes are asked, the card shows the comments. The editor makes the changes, uploads the new version to Drive, and presses Send the new version. Every round is kept.' });
await page.evaluate(id => openReview(id, 'igReel'), id); await page.waitForTimeout(300);
await setVal(page, '#rvLink', 'https://drive.google.com/file/d/KTPM0007-reel-v2/view');
await setVal(page, '#rvNote', 'Garden longer, music lower.');
await page.evaluate(() => rvSend()); await page.waitForTimeout(700);
await as('thirumal@threepin.in');
await page.evaluate(id => openReview(id, 'igReel'), id); await page.waitForTimeout(350);
await setVal(page, '#rvReply', 'Looks great.');
await shot(page, { step: 'Step 9', title: 'Round 2: approve', line: 'Earlier rounds stay listed below. Approve finishes the edit and keeps this video as the final one.', who: WHO_APP,
  ring: [{ css: '#rvFtr .tk-btn.primary' }], say: 'Step nine. The new version comes back as round two, with round one listed below it. Press Approve. That finishes the edit and keeps this video as the final one.' });
await page.evaluate(() => rvDecide('approved')); await page.waitForTimeout(600);
await centre(card('igReel'));
await shot(page, { step: 'Step 9', title: 'Approved — ready to post', line: 'The card moves to Edit done and says who approved it. Next: “Schedule in Posting”.', who: WHO_OFFICE,
  ring: [{ css: card('igReel') + ' .ed-rv', noTap: true }, { css: card('igReel') + ' .ed-go' }], say: 'The card moves to Edit done, and says who approved it. Next, schedule it in Posting.' });

// ════════ 5 · Posting ════════
await page.evaluate(id => pgPlanPost(id, 'igReel'), id); await page.waitForTimeout(500);
await setVal(page, '#pgAt', day(NOW + D));
await page.evaluate(() => { const s = document.getElementById('pgAtTime'); const o = [...s.options].find(o => o.value === '19:00') || [...s.options].find(o => /7:00\s*PM|19:00/i.test(o.textContent)); if (o) { s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })); } });
await shot(page, { step: 'Step 10', title: 'Schedule the post', line: 'Pick the day and time it goes out on Instagram and Facebook. Save.', who: WHO_OFFICE,
  ring: [{ css: '#pgAt', noTap: true }, { css: '#pgSave' }], say: 'Step ten. Schedule the post: pick the day and the time it goes out. Save.' });
await page.evaluate(() => pgSave()); await page.waitForTimeout(600);
await page.evaluate(() => { if (window.pgClose) pgClose(); toggleView('editor'); }); await page.waitForTimeout(500);
await centre(card('igReel'));
await shot(page, { step: 'Step 10', title: 'Post scheduled', line: 'The card shows when it goes out. If that day passes and it is not marked live, it turns red: “Not posted”.', who: WHO_OFFICE,
  ring: [{ css: card('igReel'), noTap: true }], say: 'The card moves to Post scheduled, with the day and time. If that day passes and it is not marked live, the card turns red.' });
await page.evaluate(() => { toggleView('posting'); }); await page.waitForTimeout(500);
await page.evaluate(() => pgMode('week')); await page.waitForTimeout(600);
await page.evaluate(() => { window.scrollTo(0, 0); document.querySelectorAll('*').forEach(e => { if (e.scrollTop) e.scrollTop = 0; }); }); await page.waitForTimeout(200);
await shot(page, { step: 'Step 11', title: 'Posting: the week at a glance', line: 'Shoot & Media → Posting. Today, Week, Sheet — every post, its day, and what is still due.', who: WHO_OFFICE,
  ring: [], say: 'Step eleven. The Posting page shows every post: today, the week, or as a sheet. This is where the team works the posting schedule.' });
const rowId = await page.evaluate(id => { const l = window.trackApi.listings().find(l => l.id === id); return window.pgPostsFor(l, ['igReel']).rowId; }, id);
await page.evaluate(r => pgChannel(r, 'igReel', 'live'), rowId); await page.waitForTimeout(500);
await setVal(page, '#pgUrl', 'https://www.instagram.com/reel/KTPM0007/');
await shot(page, { step: 'Step 12', title: 'Posted? Mark it live', line: 'Once it is out, press Mark live and paste the post’s link. Only then does it count as posted.', who: WHO_OFFICE,
  ring: [{ css: '#pgUrl', noTap: true }, { css: '#pgSave' }], say: 'Step twelve. When the post is out, press Mark live, paste the link to the post, and confirm. Only then does it count as posted.' });
await page.evaluate(() => pgSave()); await page.waitForTimeout(600);
await page.evaluate(() => { if (window.pgClose) pgClose(); toggleView('editor'); }); await page.waitForTimeout(500);
await centre(card('igReel'));
await shot(page, { step: 'Done', title: 'Posted', line: 'The card sits in Posted for a week with “View post”. The Reel is done — the Story card goes through the same steps.', who: WHO_OFFICE,
  ring: [{ css: card('igReel'), noTap: true }, { css: card('igStory'), noTap: true }], say: 'The Reel is posted. Its card stays in Posted for a week, with a link to the post. The Story is its own card, and goes through the same steps.' });

// ════════ 6 · Tracking ════════
await page.evaluate(() => { window.scrollTo(0, 0); document.querySelectorAll('*').forEach(e => { if (e.scrollTop) e.scrollTop = 0; }); }); await page.waitForTimeout(200);
await shot(page, { step: 'Tracking', title: 'Who is on what', line: 'The editors strip: who is editing now and how much each has. Person and Checklist filter the board — “for you to review”, late, voice-over…', who: WHO_OFFICE,
  ring: [{ css: '.ed-track', noTap: true }, { css: '.ed-bar label.tk-dd', text: 'Person', noTap: true }, { css: '.ed-bar label.tk-dd', text: 'Checklist', noTap: true }],
  say: 'Now, tracking. At the top, the editors strip shows who is editing right now, and how much work each person has. The Person and Checklist filters narrow the board: for example, videos for you to review, or late ones.' });
await page.evaluate(id => openEdDetail(id), id); await page.waitForTimeout(600);
await page.evaluate(() => { const e = document.querySelector('#dpEdit'); if (e) e.scrollIntoView({ block: 'start' }); }); await page.waitForTimeout(250);
await shot(page, { step: 'Tracking', title: 'The card page: the whole story', line: 'Open any card: each outlet’s edit, who did it, every review round with the comments, and the post.', who: WHO_OFFICE,
  ring: [{ css: '#dpEdit', noTap: true }], say: 'Open any card to see its whole story: each outlet, who edited it, every review round with the comments, and the post.' });
await page.evaluate(() => window.closeDetail && closeDetail()); await page.waitForTimeout(250);
await page.evaluate(() => { toggleView('posting'); }); await page.waitForTimeout(400);
await page.evaluate(() => pgMode('sheet')); await page.waitForTimeout(600);
await page.evaluate(() => { window.scrollTo(0, 0); document.querySelectorAll('*').forEach(e => { if (e.scrollTop) e.scrollTop = 0; }); }); await page.waitForTimeout(200);
await shot(page, { step: 'Tracking', title: 'Posting → Sheet', line: 'One row per property, one column per outlet: live, scheduled, still to do — and approved or not.', who: WHO_OFFICE,
  ring: [], say: 'In Posting, the Sheet shows one row per property and one column per outlet: live, scheduled, still to do, and whether the video was approved.' });

// The end: the steps on one page.
{
  const ep = await page.context().newPage();
  await ep.setViewportSize({ width: 1440, height: 900 });
  const steps = [['1', 'Add the property', 'Board → + New listing', 'Office'], ['2', 'Book the shoot', 'Card → Book', 'Office'], ['3', 'Shoot done', 'Tick, Drive folder, note', 'Shoot'],
    ['4', 'Plan the edits', 'Editor → Plan edits', 'Office'], ['5', 'Start editing', 'Card → Start editing', 'Editor'], ['6', 'Edit done', 'Paste the Drive link → Send for approval', 'Editor'],
    ['7', 'E-mail + My Day', 'Swami and Thirumal are told', 'Automatic'], ['8', 'Approve or ask for changes', 'Changes → editor sends the new version', 'Approver'],
    ['9', 'Approved', 'Moves to Edit done', 'Automatic'], ['10', 'Schedule the post', 'Schedule in Posting', 'Office'], ['11', 'Mark live', 'Paste the post link', 'Office'], ['12', 'Track', 'Editor view · card page · Posting', 'Everyone']];
  await ep.setContent(`<body style="margin:0;background:#FAFAFA;font-family:Inter,system-ui,Arial,sans-serif;color:#212121">
    <div style="padding:46px 70px 0"><div style="color:#F57C00;font-weight:700;letter-spacing:.08em;font-size:14px;text-transform:uppercase">3 PIN Realty · Shoot &amp; Media</div>
    <h1 style="font-size:40px;margin:8px 0 26px">From a new property to its post live</h1>
    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:14px">${steps.map(([n, t, h, w]) => `<div style="background:#fff;border:1px solid #E6E6E6;border-radius:14px;padding:16px 18px;display:flex;gap:14px;align-items:flex-start">
      <b style="flex:none;width:34px;height:34px;border-radius:50%;background:${w === 'Automatic' ? '#E8F5E9' : '#F57C00'};color:${w === 'Automatic' ? '#2E7D32' : '#fff'};display:grid;place-items:center;font-size:15px">${n}</b>
      <div><div style="font-weight:700;font-size:17px">${t}</div><div style="color:#555;font-size:14px;margin-top:3px">${h}</div><div style="color:#B35900;font-size:12px;font-weight:700;margin-top:6px;text-transform:uppercase;letter-spacing:.05em">${w}</div></div></div>`).join('')}</div></div></body>`);
  await shot(ep, { step: 'Summary', title: 'Twelve steps, one board', line: 'Office books and plans · the editor edits and sends · Swami or Thirumal approve · the office posts and marks it live.',
    say: 'That is the whole flow. The office adds the property, books the shoot and plans the edits. The editor edits and sends it for approval. Swami or Thirumal approve it. The office schedules the post and marks it live. And everyone tracks it on the same board.' });
  await ep.close();
}

writeFileSync(join(OUT, 'steps.json'), JSON.stringify(slides.map(({ png, ...o }) => ({ png: png.split('/').pop(), ...o })), null, 1));
await browser.close();
if (errors.length) { console.log('page errors:', errors.join(' | ')); process.exit(1); }
console.log(slides.length, 'slides; now the voice and the video');

// ── The video: each slide held for its spoken line (+ a breath), faded in, then all joined ──
const probe = f => Number(execFileSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', f]).toString().trim());
const list = [];
slides.forEach((sl, i) => {
  const n = String(i).padStart(2, '0');
  const aiff = join(AUDIO, n + '.aiff'), seg = join(SEG, n + '.mp4');
  execFileSync('say', ['-v', VOICE, '-r', '168', '-o', aiff, sl.say]);
  const dur = probe(aiff) + 1.3;
  execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-loop', '1', '-framerate', '30', '-t', dur.toFixed(2), '-i', sl.png, '-i', aiff,
    '-filter_complex', `[0:v]scale=1440:900,fade=t=in:st=0:d=0.25,format=yuv420p[v];[1:a]adelay=350,apad,atrim=0:${dur.toFixed(2)},aresample=44100[a]`,
    '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-r', '30', '-c:a', 'aac', '-b:a', '128k', '-ac', '1', seg]);
  list.push(`file '${seg}'`);
  sl.seconds = dur;
});
writeFileSync(join(SEG, 'list.txt'), list.join('\n'));
const MP4 = join(OUT, 'guide.mp4');
execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', join(SEG, 'list.txt'), '-c', 'copy', '-movflags', '+faststart', MP4]);
const total = slides.reduce((a, s) => a + s.seconds, 0);
writeFileSync(join(OUT, 'steps.json'), JSON.stringify(slides.map(({ png, ...o }) => ({ png: png.split('/').pop(), ...o })), null, 1));
console.log(`video: ${MP4} — ${slides.length} slides, ${Math.floor(total / 60)} min ${Math.round(total % 60)} s`);
