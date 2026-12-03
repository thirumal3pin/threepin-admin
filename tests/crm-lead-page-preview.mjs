// ═══════ THE LEAD PAGE, AS BUSY AS IT GETS ═══════
//
//   node tests/crm-lead-page-preview.mjs [out-dir]
//
// One TailorTalk lead with everything on it at once — a follow-up tomorrow, a key moment, an AI
// suggestion, a site visit to schedule, a linked property, notes — on a laptop (with and without the
// conversation beside it) and a phone, light and dark. Invented people only.

import { chromium } from 'playwright';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planPipelineMigration } from '../crm-assets/pipeline.js';

const OUT = process.argv[2] || 'tests/out/crm-lead-page';
mkdirSync(OUT, { recursive: true });
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NOW = new Date(new Date().setHours(11, 0, 0, 0)).getTime(), H = 3600000, D = 24 * H;
const T = 't_3pinrealty';
const STAGES = planPipelineMigration([{ id: 'new', name: 'New' }, { id: 'site_visit', name: 'Site Visit' }, { id: 'negotiation', name: 'in Negotiation' }], []).stages;
const sid = k => STAGES.find(s => s.key === k).id;
const INV = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/properties-snapshot.json'), 'utf8'));
const code = INV[0].propertyCode || INV[0].id;
const tomorrow10 = new Date(NOW + D).setHours(10, 0, 0, 0);

const lead = (id, extra = {}) => ({
  id, tenantId: T, name: 'Sample Buyer Enterprises', phone: '9000000001', source: 'tailortalk', channel: 'whatsapp',
  enquiryType: 'Property Enquiry', propertyInterest: '4 BHK in Anna Nagar', budget: '3 Cr', stageId: sid('visit_pending'),
  assignedAgent: 'admin@threepin.in', agentsSetBy: 'default', agentsSetAt: NOW - 5 * D, detailsSent: true,
  propertyCodes: [INV[0].id], createdAt: NOW - 5 * D, updatedAt: NOW - 3 * H, contactAt: NOW - 5 * D,
  reached: { new: NOW - 5 * D, send_details: NOW - 4 * D, visit_pending: NOW - H }, stageChangedAt: NOW - H,
  followUpAt: tomorrow10, noteCount: 2,
  siteVisitProperty: code,
  tt: { id: 'agent_x', status: 'warm', lastEventAt: NOW - 2 * H, lastMessageAt: NOW - 2 * H, leadSource: 'whatsapp',
    signals: { moment: { at: NOW - 2 * H, quote: 'There is no update', reply: 'We will check and confirm.' } } },
  ai: { at: NOW - H, confidence: 'medium', stage: 'visit_pending',
    next: { owner: 'team', action: `Clarify the project status and confirm if a ${code} viewing is of interest`, dueAt: tomorrow10, setAt: NOW - H },
    suggestion: { stage: 'lost', evidence: '"Not interested this flat" (Thu, 3 Dec, 5:22 PM); earlier "I am not satisfied" with the 4 BHK shown.', why: 'loss not certain', at: NOW - H } },
  ...extra
});
const LEADS = [
  lead('L1'),
  lead('L2', { name: 'Quiet Buyer', source: 'manual', tt: undefined, ai: undefined, followUpAt: null, siteVisitProperty: null, propertyCodes: [], noteCount: 0, detailsSent: false, stageId: sid('new'), phone: '9000000002' }),
  lead('L3', { name: 'Overdue Buyer', ai: undefined, followUpAt: NOW - 2 * D, aiSummaryAt: NOW - D, aiSummary: 'Wants a ready 4 BHK in Anna Nagar around 3 Cr. Unhappy with the last property shown; asked twice for an update. Prefers calls after 6 pm.', phone: '9000000003' })
];
const STATE = { chat: [
  ['user', 'Is the 4 BHK still available?'], ['assistant', 'Yes, it is. Would you like to visit this weekend?'],
  ['user', 'There is no update'], ['assistant', 'We will check and confirm.'], ['user', 'Not interested this flat']
].map(([role, content], i) => ({ role, content, at: NOW - (6 - i) * H })), profile: {} };

const STUB = `
window.__saved = []; window.__notes = [];
window.crmFirebase = {
  saveLead: async l => { window.__saved.push(JSON.parse(JSON.stringify(l))); }, deleteLead: async () => {},
  getLeadNotes: async id => id === 'L2' ? [] : [{ id:'n1', text:'Called twice, no answer. Will try again tomorrow.', createdAt: ${NOW - D}, by:'swami@threepin.in' }, { id:'n0', text:'Sent the brochure and floor plan on WhatsApp.', createdAt: ${NOW - 4 * D}, by:'swami@threepin.in' }],
  getLeadHistory: async () => [{ id:'h1', type:'stage', text:'Moved to <b>Visit planned</b>', at: ${NOW - H}, by:'AI' }],
  saveNote: async (id, n) => { window.__notes.push({ id, n }); }, deleteNoteDoc: async () => {}, saveHistory: async () => {}, savePipeline: async () => {},
  getBotConfig: async () => null, saveBotConfig: async () => {}, saveEnquiryTypes: async () => {}, saveProperties: async () => {},
  saveFollowupDigestSettings: async () => {}, saveDashboardEmailSettings: async () => {}, releaseLeadField: async () => {},
  updateLeadAi: async () => {}, saveAutomationSettings: async () => {}, saveView: async () => {}, deleteView: async () => {},
  getLeadTailorTalk: async () => (${JSON.stringify(STATE)}), getInventory: async () => (${JSON.stringify(INV)})
};
window.applyTeamSnapshot({ swami: { email: 'swami@threepin.in' }, pradeep: { email: 'pradeep@threepin.in' }, admin: { email: 'admin@threepin.in' } });
window.crmAuth = { login: async () => {}, logout: async () => {}, getIdToken: async () => 'x', getTenantId: () => '${T}' };
window.onCrmAuthChange({ email: 'admin@threepin.in' });
window.applyPipelineSnapshot(${JSON.stringify(STAGES)});
window.applyEnquiryTypesSnapshot(['Property Enquiry','Seller Listing','General']);
window.applyAutomationSettingsSnapshot({ enabled: true });
if (window.applyViewsSnapshot) window.applyViewsSnapshot({});
window.applyLeadsSnapshot(${JSON.stringify(LEADS)});
window.__ready = true;
`;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg', '.json': 'application/json', '.woff2': 'font/woff2' };
const errors = [];
const ok = (label, cond, detail) => { if (cond) console.log('  ok   ' + label); else { console.log('  FAIL ' + label + (detail !== undefined ? ' — ' + detail : '')); errors.push(label); } };

const browser = await chromium.launch();
async function open(viewport, theme, touch) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, colorScheme: theme, hasTouch: !!touch, isMobile: !!touch });
  await ctx.clock.setFixedTime(NOW);
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(`${viewport.width}px pageerror: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/.test(m.text())) errors.push(`${viewport.width}px console: ${m.text()}`); });
  page.on('dialog', d => d.accept());
  await page.route('**/*', route => {
    const u = new URL(route.request().url());
    // The icon font comes from a CDN: let it through so the screenshots show what people see.
    if (/cdnjs|jsdelivr/.test(u.hostname)) return route.continue();
    if (u.hostname !== 'crm.local') return route.abort();
    if (u.pathname === '/crm-assets/firebase-sync.js') return route.fulfill({ contentType: 'text/javascript', body: STUB });
    if (u.pathname.startsWith('/api/')) return route.fulfill({ contentType: 'application/json', body: '{"ok":true,"replies":[]}' });
    const f = join(ROOT, decodeURIComponent(u.pathname));
    if (!existsSync(f)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType: TYPES[extname(f)] || 'application/octet-stream', body: readFileSync(f) });
  });
  await page.goto('http://crm.local/crm.html');
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 15000 });
  return page;
}
const shoot = async (page, name) => { await page.screenshot({ path: join(OUT, name + '.png') }); };

for (const [name, viewport, theme, touch] of [['laptop', { width: 1408, height: 800 }, 'light'], ['laptop-dark', { width: 1408, height: 800 }, 'dark'], ['small-laptop', { width: 1280, height: 720 }, 'light'],
  ['full-hd', { width: 1920, height: 1080 }, 'light'], ['wide', { width: 2560, height: 1080 }, 'light'], ['ultrawide', { width: 3440, height: 1440 }, 'light'],
  ['tablet', { width: 820, height: 1180 }, 'light', true], ['small-phone', { width: 320, height: 640 }, 'light', true], ['narrow-phone', { width: 360, height: 740 }, 'light', true], ['phone', { width: 390, height: 844 }, 'light', true], ['phone-dark', { width: 390, height: 844 }, 'dark', true]]) {
  console.log('\n' + name);
  const page = await open(viewport, theme, touch);
  for (const id of ['L1', 'L2', 'L3']) {
    await page.evaluate(i => openDetail(i), id);
    await page.waitForTimeout(1200);
    await shoot(page, `${name}-${id}`);
    const over = await page.evaluate(() => { const b = document.querySelector('#dp .dp-body'); return Math.max(b.scrollWidth - b.clientWidth, document.getElementById('dp').scrollWidth - innerWidth, document.documentElement.scrollWidth - innerWidth, Math.round(document.getElementById('dpMoreBtn').getBoundingClientRect().right) - innerWidth); });
    const wide = over <= 1 ? '' : await page.evaluate(() => { const b = document.querySelector('#dp .dp-body').getBoundingClientRect().right; return [...document.querySelectorAll('#dp .dp-body *')].filter(e => e.getBoundingClientRect().right > b + 1).map(e => e.tagName + '.' + e.className).slice(0, 4).join(' | '); });
    ok(`${id}: nothing runs off the side`, over <= 1, over + 'px ' + wide);
    const at = await page.evaluate(() => { const b = document.querySelector('#dp .dp-body'); return Math.round(document.querySelector('#noteInput').getBoundingClientRect().top - b.getBoundingClientRect().top + b.scrollTop); });
    const small = await page.evaluate(() => [...document.querySelectorAll('#dp button,#dp a,#dp select,#dp input')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.height && (r.height < 24 || r.width < 24); }).map(e => (e.className || e.id || e.parentElement.className + '>' + e.tagName) + ' ' + Math.round(e.getBoundingClientRect().width) + 'x' + Math.round(e.getBoundingClientRect().height)).slice(0, 5));
    console.log(`  note box ${at}px down; targets under 24px: ${small.join(', ') || 'none'}`);
    if (id === 'L1') {
      await page.evaluate(() => { const b = document.querySelector('#dp .dp-body'); b.scrollTop = 600; });
      await page.waitForTimeout(200);
      await shoot(page, `${name}-${id}-scrolled`);
      if (!touch) {
        await page.evaluate(() => { document.querySelector('#dp .dp-body').scrollTop = 0; toggleConversationPane(); });
        await page.waitForTimeout(400);
        await shoot(page, `${name}-${id}-alone`);
        await page.evaluate(() => toggleConversationPane());
      }
    }
  }
  await page.evaluate(() => { openDetail('L1'); document.querySelector('#dp .dp-body').scrollTop = 0; });
  ok('the lead covers the screen to its right edge (scroll bars shown or not)', await page.evaluate(() => Math.round(document.getElementById('dp').getBoundingClientRect().right) === innerWidth));
  await page.waitForTimeout(900);
  const n = Number(await page.evaluate(() => document.getElementById('dpCols').dataset.cols));
  ok('columns fit the screen', n === (viewport.width >= 2400 ? 3 : viewport.width >= 1900 ? 2 : 1), String(n));
  if (n < 3) for (const [tab, sec] of [['match', 'dpMatchSec'], ['tt', 'dpTtSec'], ['timeline', 'dpTimelineSec']]) {
    await page.click('#dpTab-' + tab);
    const up = await page.evaluate(() => ['dpMatchSec', 'dpTtSec', 'dpTimelineSec'].filter(i => document.getElementById(i).getBoundingClientRect().height > 0));
    ok(`tab ${tab} shows its section and only that`, up.join() === sec, up.join());
    if (tab !== 'timeline') await shoot(page, `${name}-tab-${tab}`);
  }
  // A follow-up moved with no note, and what Save says it will do.
  await page.click('.note-fu-quick button:nth-child(4)');
  const said = await page.evaluate(() => [document.getElementById('noteSaveBtn').textContent, document.getElementById('noteFuHint').textContent]);
  ok('a new day alone: the button saves the follow-up', said[0] === 'Save follow-up' && /^Follow-up will be/.test(said[1]), said.join(' | '));
  const before = await page.evaluate(() => [window.__notes.length, leads.find(l => l.id === 'L1').followUpAt]);
  await page.click('#noteSaveBtn');
  const after = await page.evaluate(() => [window.__notes.length, leads.find(l => l.id === 'L1').followUpAt, window.__saved[window.__saved.length - 1].followUpAt]);
  ok('...and it is saved without a note', after[0] === before[0] && after[1] > before[1] && after[2] === after[1], JSON.stringify([before, after]));
  await page.fill('#noteInput', 'Line one'); await page.press('#noteInput', 'Shift+Enter'); await page.type('#noteInput', 'line two'); await page.press('#noteInput', 'Enter');
  if (touch) { ok('on a touch keyboard Enter is a new line, not Save', await page.inputValue('#noteInput') === 'Line one\nline two\n'); await page.click('#noteSaveBtn'); }
  ok('the note saves with both its lines', await page.evaluate(() => (window.__notes.at(-1) || { n: {} }).n.text === 'Line one\nline two' && document.getElementById('noteInput').value === ''));
  // The ⋯ menu: opens on screen, Escape closes it and not the lead.
  await page.click('#dpMoreBtn');
  await shoot(page, `${name}-menu`);
  const menu = await page.evaluate(() => { const r = document.getElementById('dpMenu').getBoundingClientRect(); return { on: r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, items: [...document.querySelectorAll('#dpMenu .dp-act')].filter(b => b.offsetWidth).length }; });
  ok('the ⋯ menu opens on screen with its four actions', menu.on && menu.items === 4, JSON.stringify(menu));
  await page.keyboard.press('Escape');
  ok('Escape closes the menu and leaves the lead open', await page.evaluate(() => !document.querySelector('#dpMenu:popover-open') && document.getElementById('dp').classList.contains('open')));
  // An agent never gets Delete: the button is one agentChrome() hides, and deleteLead refuses by itself.
  const chrome = readFileSync(join(ROOT, 'crm-assets/firebase-sync.js'), 'utf8');
  ok('agents: Delete is hidden and refused', /\.agent-mode #dpDeleteBtn/.test(chrome) && await page.evaluate(() => {
    const b = document.getElementById('dpDeleteBtn'); if (!b || !b.getAttribute('onclick').startsWith('deleteLead')) return false;
    const was = window.crmFirebase.isAgent; window.crmFirebase.isAgent = () => true; const n = leads.length;
    deleteLead('L2'); window.crmFirebase.isAgent = was;
    return leads.length === n && document.getElementById('dp').classList.contains('open');
  }));
  // A missing detail is added from its own row.
  if (n === 1) await page.click('#dpTab-details');
  await page.click('.info-edit[aria-label="Add email"]');
  await page.waitForTimeout(250);
  ok('"Add" on a missing detail opens Edit on that field', await page.evaluate(() => document.activeElement.id) === 'lmEmail');
  await page.evaluate(() => closeLeadModal());
  await page.waitForTimeout(100);
  ok('closing Edit gives focus back to the lead', await page.evaluate(() => document.activeElement !== document.body && document.getElementById('dp').contains(document.activeElement)));
  if (n === 1) await page.click('#dpTab-timeline');
  // The budget, put right from the top: one tap, type, Enter (on a phone: Save).
  await page.click('#dpWant button[onclick*="lmBudget"]');
  await page.waitForTimeout(250);
  await page.fill('#lmBudget', '3.5 Cr'); await page.press('#lmBudget', 'Enter');
  ok('the budget chip edits the budget, Enter saves', await page.evaluate(() => leads.find(l => l.id === 'L1').budget === '3.5 Cr' && !document.getElementById('lModal').classList.contains('open') && /3\.5 Cr/.test(document.getElementById('dpWant').textContent)));
  // Logging a call must not delete a follow-up on a later day; "No follow-up" does; an overdue one closes.
  const at = () => page.evaluate(() => leads.find(l => l.id === 'L1').followUpAt);
  const was = await at();
  await page.evaluate(() => openFollowUpLogModal('L1'));
  await page.fill('#fuLogNote', 'Spoke to them');
  ok('the log box says the follow-up stays', /stays/.test(await page.textContent('#fuLogHint')), await page.textContent('#fuLogHint'));
  await page.evaluate(() => saveFollowUpLog());
  ok('...and it does', was && (await at()) === was, `${was} → ${await at()}`);
  await page.evaluate(() => { openFollowUpLogModal('L1'); setFuLogPreset(null); });
  const gone = await page.textContent('#fuLogHint');
  await page.evaluate(() => saveFollowUpLog());
  ok('"No follow-up" removes it, and says so first', /removed/.test(gone) && (await at()) === null, gone);
  await page.evaluate(() => openFollowUpLogModal('L3'));
  const closes = await page.textContent('#fuLogHint');
  await page.evaluate(() => saveFollowUpLog());
  ok('an overdue follow-up is closed by its log, and says so first', /closed/.test(closes) && await page.evaluate(() => leads.find(l => l.id === 'L3').followUpAt) === null, closes);
  // A half-typed date is not "no date".
  if (!touch) {
    await page.evaluate(() => { const l = leads.find(x => x.id === 'L1'); l.followUpAt = Date.now() + 2 * 86400000; openDetail('L1'); });
    const keep = await at();
    await page.focus('#noteFollowUpDate'); await page.keyboard.press('Backspace');
    const bad = await page.evaluate(() => document.getElementById('noteFollowUpDate').validity.badInput);
    await page.click('#noteSaveBtn');
    ok('a half-typed date never removes the follow-up', bad && (await at()) === keep, `bad ${bad}, ${keep} → ${await at()}`);
    await page.evaluate(() => renderNoteFollowUpFields(leads.find(x => x.id === 'L1')));
  }
  // A picked day stays when the stage is changed before saving.
  const kept = await page.evaluate(() => { openDetail('L1'); setNoteFuPreset(3); const d = document.getElementById('noteFollowUpDate').value; const l = leads.find(x => x.id === 'L1'), was = l.stageId;
    const other = stages.find(s => s.id !== was && !['lost', 'hold', 'won'].includes(stageKindOfId(s.id))); changeStage('L1', other.id); const ok = document.getElementById('noteFollowUpDate').value === d; changeStage('L1', was); renderNoteFollowUpFields(l); return ok; });
  ok('a picked day stays through a stage change', kept);
  // An agent on a lead they can only read: no Note button, no Link, and a refused link is never called linked.
  const ro = await page.evaluate(async () => { const F = window.crmFirebase, was = F.isReadOnly; F.isReadOnly = () => true; openDetail('L2'); await new Promise(r => setTimeout(r, 1200));
    const out = { note: document.getElementById('dpNoteBtn').offsetWidth, chips: document.querySelectorAll('#dpWant button').length, link: document.querySelectorAll('#dpMatch [data-pm-act="link"]').length }; F.isReadOnly = was; openDetail('L1'); await new Promise(r => setTimeout(r, 50)); return out; });
  ok('read only: no Note button, chips to read, nothing to link', !ro.note && !ro.chips && !ro.link, JSON.stringify(ro));
  // A day picked and not saved comes back with the lead.
  await page.evaluate(() => { openDetail('L1'); setNoteFuPreset(3); });
  const day = await page.inputValue('#noteFollowUpDate');
  await page.evaluate(() => { closeDetail(); openDetail('L2'); });
  const other = await page.inputValue('#noteFollowUpDate');
  await page.evaluate(() => openDetail('L1'));
  ok('a picked day waits for its own lead', day && await page.inputValue('#noteFollowUpDate') === day && other !== day, day + ' / ' + other);
  // ...also through an edit of the lead; not once a teammate has moved the follow-up.
  await page.evaluate(() => { openEditLeadModal('L1'); document.getElementById('lmBudget').value = '3.2 Cr'; saveLeadModal(); });
  ok('a picked day stays through an edit', await page.inputValue('#noteFollowUpDate') === day, await page.inputValue('#noteFollowUpDate'));
  const theirs = await page.evaluate(() => { const l = leads.find(x => x.id === 'L1'); closeDetail(); l.followUpAt = Date.now() + 10 * 86400000; openDetail('L1'); return toDateInputValue(new Date(l.followUpAt)); });
  ok('...but never over a teammate\'s newer date', await page.inputValue('#noteFollowUpDate') === theirs && await page.evaluate(() => !noteFuChanged()));
  await page.evaluate(() => { const l = leads.find(x => x.id === 'L1'); l.followUpAt = Date.now() + 3600000; openFollowUpLogModal('L1', 'What happened on the call?'); });
  const soon = await at(); const hintAt = await page.evaluate(() => { const h = document.getElementById('fuLogHint').getBoundingClientRect(); return h.height > 0 && h.bottom <= innerHeight; });
  await page.evaluate(() => saveFollowUpLog());
  ok('a follow-up later today is kept too, with the line in sight', hintAt && (await at()) === soon);
  await page.waitForTimeout(900);
  if (n < 3) await page.click('#dpTab-match');
  const btn = page.locator('[data-pm-act="link"]').first();
  const key = await btn.getAttribute('data-pm-key');
  await btn.click();
  ok('linking a property says so', await page.evaluate(k => /Linked/.test(document.getElementById('toast').textContent) && leads.find(l => l.id === 'L1').propertyCodes.includes(k) && !!document.querySelector('#dpMatch [data-pm-act="link"][aria-disabled="true"]'), key));
  await shoot(page, `${name}-linked`);
  await page.context().close();
}
await browser.close();
console.log('\nscreenshots → ' + OUT);
if (errors.length) { console.log(errors.length + ' problem(s):\n  · ' + errors.join('\n  · ')); process.exit(1); }
console.log('All good.');
