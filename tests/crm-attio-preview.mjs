// ═══════ CRM PREVIEW — MILESTONES, VIEWS, PROPERTIES, BULK, TIMELINE, MENTIONS ═══════
//
// Opens the real crm.html in Chromium with firebase-sync.js swapped for an in-memory stand-in and
// checks the features borrowed from Attio: milestone dates (days-in-stage chip, lead page trail,
// the dashboard funnel), saved team views, lead ↔ property links, bulk actions in the list, the
// one filterable timeline and @mentions. Screenshots each.
//
//   node tests/crm-attio-preview.mjs <out-dir>

import { chromium } from 'playwright';
import { readFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planPipelineMigration } from '../crm-assets/pipeline.js';

const OUT = process.argv[2] || 'attio-preview';
mkdirSync(OUT, { recursive: true });
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const NOW = Date.now();
const H = 3600000, D = 24 * H;
const T = 't_3pinrealty';
const STAGES = planPipelineMigration([
  { id: 'new', name: 'New' }, { id: 'site_visit', name: 'Site Visit' }, { id: 'stage_done', name: 'Site Visit Done' },
  { id: 'negotiation', name: 'in Negotiation' }, { id: 'closed_won', name: 'Closed' }, { id: 'closed_lost', name: 'Not interested' }
], []).stages;
const sid = key => STAGES.find(s => s.key === key).id;
const tt = (over = {}) => ({ id: 'x' + Math.random().toString(36).slice(2, 7), category: 'sales', integration: 'whatsapp', status: 'warm', lastMessageAt: NOW - 2 * H, lastReplyAt: NOW - 2 * H + 60000, ...over });

const LEADS = [
  { id: 'A1', tenantId: T, name: 'Rajesh Kumar', phone: '9840012345', source: 'tailortalk', stageId: sid('visit_pending'), propertyInterest: 'Velachery VLCA002', budget: '3.3 Cr',
    createdAt: NOW - 9 * D, updatedAt: NOW - D, stageChangedAt: NOW - 6 * D, reached: { new: NOW - 9 * D, options: NOW - 8 * D, visit_pending: NOW - 6 * D },
    propertyCodes: ['VLCA002'], tt: tt({ status: 'hot' }) },
  { id: 'A2', tenantId: T, name: 'Priya S', source: 'tailortalk', stageId: sid('options'), propertyInterest: 'Anna Nagar 2 BHK', budget: '1.2 Cr',
    createdAt: NOW - 20 * D, updatedAt: NOW - 16 * D, stageChangedAt: NOW - 16 * D, reached: { new: NOW - 20 * D, options: NOW - 16 * D }, tt: tt() },
  { id: 'A3', tenantId: T, name: 'Arun Prakash', phone: '98765 43211', source: 'manual', stageId: sid('new'), propertyInterest: 'Kilpauk villa', createdAt: NOW - 3 * H, updatedAt: NOW - 3 * H, reached: { new: NOW - 3 * H } },
  { id: 'A4', tenantId: T, name: 'Meena R', phone: '98765 43212', source: 'manual', stageId: sid('negotiation'), propertyInterest: 'Nanganallur', budget: '85 L',
    createdAt: NOW - 30 * D, updatedAt: NOW - 2 * D, updatedBy: 'agent.a@example.com', stageChangedAt: NOW - 3 * D, reached: { new: NOW - 30 * D, visit_done: NOW - 10 * D, negotiation: NOW - 3 * D },
    mentions: { agent_b_example_com: { email: 'agent.b@example.com', by: 'agent.a@example.com', at: NOW - 2 * D, noteId: 'n0', text: '@agent.b she wants 82 L — can the owner do it?', doneAt: null } } },
  { id: 'A5', tenantId: T, name: 'Won Deal', source: 'manual', stageId: sid('won'), propertyInterest: 'T Nagar', createdAt: NOW - 60 * D, updatedAt: NOW - 10 * D, reached: { new: NOW - 60 * D, won: NOW - 12 * D } },
  { id: 'A6', tenantId: T, name: 'Divya Sundaram', phone: '98765 43216', source: 'manual', stageId: sid('lost'), lostReason: 'not_interested', createdAt: NOW - 40 * D, updatedAt: NOW - 5 * D, reached: { new: NOW - 40 * D, options: NOW - 35 * D } },
  // Escalated the way the live ones are: the flag set, no escalatedAt, so it
  // is a standing job rather than a fresh alarm. 198 of 405 look like this,
  // and the card was showing none of them.
  { id: 'A7', tenantId: T, name: 'Escalated Ravi', phone: '98765 43217', source: 'tailortalk', stageId: sid('options'),
    propertyInterest: 'Adyar 3 BHK', createdAt: NOW - 4 * D, updatedAt: NOW - D, reached: { new: NOW - 4 * D },
    tt: tt({ status: 'warm', escalated: true, escalatedTo: 'Swaminathan' }) }
];

const STUB = `
const LEADS = ${JSON.stringify(LEADS)};
const STAGES = ${JSON.stringify(STAGES)};
window.__saved = []; window.__aiUpdates = []; window.__settings = []; window.__history = []; window.__notes = [];
window.crmFirebase = {
  saveLead: async l => { window.__saved.push(JSON.parse(JSON.stringify(l))); },
  deleteLead: async () => {}, getLeadNotes: async () => [], getLeadHistory: async () => [],
  saveNote: async (id, n) => { window.__notes.push({ id, n }); }, deleteNoteDoc: async () => {}, saveHistory: async (id, h) => { window.__history.push({ id, h }); }, savePipeline: async () => {},
  getBotConfig: async () => null, saveBotConfig: async () => {}, saveEnquiryTypes: async () => {}, saveProperties: async () => {},
  saveFollowupDigestSettings: async () => {}, saveDashboardEmailSettings: async () => {},
  releaseLeadField: async () => {}, getLeadTailorTalk: async () => null,
  updateLeadAi: async (id, f) => { window.__aiUpdates.push({ id, f }); }, saveAutomationSettings: async () => {},
  saveView: async v => { window.__settings.push({ view: v }); }, deleteView: async id => { window.__settings.push({ deleted: id }); },
  getInventory: async () => [
    { id: 'VLCA002', propertyCode: 'VLCA002', name: 'Casagrand Velachery', location: 'Velachery', startingPrice: '₹1.2 Cr' },
    { id: 'ANR003', propertyCode: 'ANR003', name: 'Firm Srivaruni', location: 'Anna Nagar West', startingPrice: '₹3.25 Cr' }
  ]
};
window.crmAuth = { login: async () => {}, logout: async () => {}, getIdToken: async () => 'x', getTenantId: () => 't_3pinrealty' };
window.onCrmAuthChange({ email: 'agent.a@example.com' });
window.applyPipelineSnapshot(STAGES);
window.applyEnquiryTypesSnapshot(['Property Enquiry','Seller Listing','General']);
window.applyAutomationSettingsSnapshot({ enabled: true });
if (window.applyViewsSnapshot) window.applyViewsSnapshot({});
if (window.applyTeamSnapshot) window.applyTeamSnapshot({ 'agent.a@example.com': { email: 'agent.a@example.com' }, 'agent.b@example.com': { email: 'agent.b@example.com' } });
window.applyLeadsSnapshot(JSON.parse(JSON.stringify(LEADS)));
window.__ready = true;
`;

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg', '.json': 'application/json' };
const browser = await chromium.launch();
const errors = [];
const ok = (label, cond, detail) => { if (cond) console.log('  ok  ' + label); else errors.push(label + (detail !== undefined ? ' — ' + detail : '')); };

async function openPage(viewport, { theme = null, search = '', user = 'agent.a@example.com' } = {}) {
  const stub = STUB.replace("window.onCrmAuthChange({ email: 'agent.a@example.com' });", `window.onCrmAuthChange({ email: '${user}' });`);
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  await ctx.addInitScript(t => { try { localStorage.clear(); if (t) localStorage.setItem('crmTheme', t); } catch (e) {} }, theme);
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push(`${viewport.width}px: ${e.message}`));
  page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/.test(m.text())) errors.push(`${viewport.width}px console: ${m.text()}`); });
  page.on('dialog', d => d.accept());
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'crm.local') return route.abort();
    if (url.pathname === '/crm-assets/firebase-sync.js') return route.fulfill({ contentType: 'text/javascript', body: stub });
    if (url.pathname.startsWith('/api/')) return route.fulfill({ contentType: 'application/json', body: '{"ok":true}' });
    const file = join(ROOT, decodeURIComponent(url.pathname));
    if (!existsSync(file)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType: TYPES[extname(file)] || 'application/octet-stream', body: readFileSync(file) });
  });
  await page.goto('http://crm.local/crm.html' + search);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 15000 });
  await page.waitForTimeout(400);
  return page;
}
const text = (page, sel) => page.evaluate(s => [...document.querySelectorAll(s)].map(e => e.textContent.replace(/\s+/g, ' ').trim()), sel);
const cardText = (page, name) => page.evaluate(n => { const c = [...document.querySelectorAll('.lcard')].find(x => x.querySelector('.lcard-name').textContent === n); return c ? c.textContent.replace(/\s+/g, ' ') : null; }, name);

// ── A lead opened from the board's link: Back closes it, and a reload does not open it again ──
{
  const page = await openPage({ width: 1280, height: 860 }, { search: '?lead=A1&from=track&listing=lst_9' });
  const opened = await page.evaluate(() => ({ lead: document.getElementById('dp').classList.contains('open'), back: !!document.querySelector('.dp-track-link') }));
  ok('Arriving from the board: the lead opens, with the way back to its card', opened.lead && opened.back, JSON.stringify(opened));
  await page.evaluate(() => history.back());
  await page.waitForTimeout(300);
  const after = await page.evaluate(() => ({ lead: document.getElementById('dp').classList.contains('open'), url: location.search, path: location.pathname }));
  ok('…Back closes it, and the address no longer names it (a reload stays on the CRM)', !after.lead && !/lead=/.test(after.url) && /crm/.test(after.path), JSON.stringify(after));
  await page.context().close();
}

// ── 3. Milestones ──
{
  const page = await openPage({ width: 1440, height: 900 });
  ok('A lead stuck past its column\'s usual time shows it on the card', /16d in stage/.test(await cardText(page, 'Priya S') || ''));
  ok('…a lead within it does not', !/in stage/.test(await cardText(page, 'Arun Prakash') || 'in stage'));
  await page.screenshot({ path: join(OUT, '01-board-age.png') });
  await page.evaluate(() => openDetail('A1'));
  await page.waitForTimeout(300);
  const stand = (await text(page, '#dpStand')).join(' ');
  ok('Lead page says how long it has been in the column', /Visit planned\s*for 6 days/.test(stand), stand.slice(0, 160));
  ok('…and the milestones it reached with dates', /New — reached\s*\d+ \w+.*Options sent — reached\s*\d+ \w+.*Visit planned — now here/.test(stand), stand.slice(0, 300));
  await page.locator('#dpStandSec').screenshot({ path: join(OUT, '02-lead-trail.png') });
  await page.evaluate(() => { closeDetail(); changeStage('A3', 'options_shared'); });
  const moved = await page.evaluate(() => leads.find(l => l.id === 'A3').reached);
  ok('Moving a lead records the milestone date', moved && moved.options > 0 && moved.new > 0, JSON.stringify(moved));
  await page.evaluate(() => toggleView('dashboard'));
  await page.waitForTimeout(400);
  const funnel = (await text(page, '.dash-funnel')).join(' ');
  // Arun was just moved to Options sent; the lost lead had reached it; Won and
  // Negotiating skipped past it. Seven enquiries since the escalated lead was
  // added to the fixture below.
  ok('The dashboard funnel counts milestones ever reached', /Enquiries\s*7.*Options sent\s*7.*Visit planned\s*3.*Visited\s*2.*Negotiating\s*2.*Won\s*1/.test(funnel), funnel.slice(0, 400));
  await page.screenshot({ path: join(OUT, '03-dashboard-funnel.png'), fullPage: false });
  await page.close();
}

// ── 4. Saved team views ──
{
  const page = await openPage({ width: 1440, height: 900 });
  ok('The views chip starts empty', (await text(page, '#viewsCtlBtn'))[0].startsWith('☆ Views'));
  await page.evaluate(() => { setLeadScope('tt'); setLeadFocus('action'); toggleView('list'); toggleListSort('name'); });
  await page.evaluate(() => { const i = document.getElementById('searchInput'); i.value = 'raj'; i.dispatchEvent(new Event('input')); });
  await page.click('#viewsCtlBtn');
  ok('Opening the menu offers to save what is on screen', await page.isVisible('#viewNameInput'));
  await page.fill('#viewNameInput', 'Hot TailorTalk to call');
  await page.evaluate(() => { renderLeadFilterBar(); applyFilters(); });
  ok('…and a redraw while typing keeps the name', await page.inputValue('#viewNameInput') === 'Hot TailorTalk to call');
  await page.screenshot({ path: join(OUT, '20-views-menu.png') });
  await page.press('#viewNameInput', 'Enter');
  await page.waitForTimeout(100);
  const saved = await page.evaluate(() => window.__settings.map(s => s.view).filter(Boolean)[0]);
  ok('Saving writes the view for the team', saved && saved.name === 'Hot TailorTalk to call' && saved.scope === 'tt' && saved.focus === 'action' && saved.view === 'list' && saved.search === 'raj' && saved.sortCol === 'name', JSON.stringify(saved));
  ok('…and the chip shows it is active', (await text(page, '#viewsCtlBtn'))[0].startsWith('★ Hot TailorTalk to call'));
  await page.evaluate(() => { clearSearch(); setLeadScope('all'); toggleView('kanban'); });
  ok('Changing the filters clears the active name', (await text(page, '#viewsCtlBtn'))[0].startsWith('☆ Views'));
  await page.evaluate(id => applySavedView(id), saved.id);
  const restored = await page.evaluate(() => ({ f: leadFilter, s: document.getElementById('searchInput').value, v: currentView, sort: listSortCol }));
  ok('Picking the view restores scope, focus, search, list and sort', restored.f.scope === 'tt' && restored.f.focus === 'action' && restored.s === 'raj' && restored.v === 'list' && restored.sort === 'name', JSON.stringify(restored));
  ok('…and names it again', (await text(page, '#viewsCtlBtn'))[0].startsWith('★ Hot TailorTalk to call'));
  await page.evaluate(() => window.applyViewsSnapshot({ vx: { id: 'vx', name: 'Visits this week', scope: 'all', status: null, focus: 'overdue', search: '', view: 'kanban', sortCol: null, sortDir: null, colFilters: {} } }));
  await page.click('#viewsCtlBtn');
  ok('Views saved by someone else appear from the live settings', /Visits this week.*Sales leads · Overdue · Board/.test((await text(page, '.lf-views-menu')).join(' ')));
  await page.evaluate(() => deleteSavedView('vx'));
  ok('Deleting a view removes it for everyone', await page.evaluate(() => !savedViews.vx && window.__settings.some(s => s.deleted === 'vx')));
  await page.close();
}
{
  const page = await openPage({ width: 390, height: 844 });
  await page.click('#viewsCtlBtn');
  const box = await page.evaluate(() => { const r = document.querySelector('.lf-views-menu').getBoundingClientRect(); return { left: r.left, right: r.right, w: window.innerWidth }; });
  ok('On a phone the views menu stays on screen', box.left >= 0 && box.right <= box.w, JSON.stringify(box));
  await page.screenshot({ path: join(OUT, '21-views-phone.png') });
  await page.close();
}

// ── 5. Lead ↔ property links ──
{
  const page = await openPage({ width: 1440, height: 900 });
  await page.evaluate(() => openDetail('A1'));
  await page.waitForTimeout(400);
  ok('A linked property shows by code and name', /VLCA002\s*Casagrand Velachery/.test((await text(page, '#dpPropLinks')).join(' ')), (await text(page, '#dpPropLinks')).join(' '));
  await page.evaluate(() => { setLeadTab('details'); openPropertyLink('A1'); });
  await page.fill('#plInput', 'anna');
  await page.waitForTimeout(150);
  const results = (await text(page, '#plResults button')).join(' | ');
  ok('Searching the inventory by area finds the property', /ANR003 Firm Srivaruni/.test(results) && !/VLCA002/.test(results), results);
  await page.locator('#dpInfo').screenshot({ path: join(OUT, '30-property-link.png') });
  await page.evaluate(() => linkProperty('A1', 'ANR003'));
  const linked = await page.evaluate(() => { const l = leads.find(x => x.id === 'A1'); return { codes: l.propertyCodes, hist: window.__history.some(h => h.id === 'A1' && /Linked to property <b>ANR003 · Firm Srivaruni<\/b>/.test(h.h.text)) }; });
  ok('Linking adds it with a history line', JSON.stringify(linked.codes) === '["VLCA002","ANR003"]' && linked.hist, JSON.stringify(linked));
  await page.evaluate(() => unlinkProperty('A1', 'VLCA002'));
  const unl = await page.evaluate(() => { const l = leads.find(x => x.id === 'A1'); return { codes: l.propertyCodes, un: l.unlinkedPropertyIds }; });
  ok('Unlinking removes it and remembers not to re-add it', JSON.stringify(unl.codes) === '["ANR003"]' && JSON.stringify(unl.un) === '["VLCA002"]', JSON.stringify(unl));
  await page.close();
}
{
  const page = await openPage({ width: 1440, height: 900 }, { search: '?propertyId=VLCA002' });
  await page.waitForTimeout(300);
  const chip = (await text(page, '#leadFilterBar')).join(' ');
  ok('Opening the CRM from a property page shows only that property\'s leads', /Leads for VLCA002 · Casagrand Velachery\s*1/.test(chip) && JSON.stringify(await text(page, '.lcard .lcard-name')) === '["Rajesh Kumar"]', chip);
  await page.evaluate(() => clearPropertyFilter());
  ok('…until the chip is cleared', (await text(page, '.lcard .lcard-name')).length > 1);
  await page.close();
}

// ── 7. One timeline ──
{
  const page = await openPage({ width: 1440, height: 900 });
  await page.evaluate(() => {
    const l = leads.find(x => x.id === 'A4');
    l.notes = [{ id: 'n1', text: 'Called — wants 82 L final', createdAt: Date.now() - 2 * 3600000, by: 'agent.b@example.com' }];
    l.history = [
      { id: 'h1', type: 'created', text: 'Lead added via <b>Phone</b>', at: Date.now() - 30 * 86400000, by: 'agent.a@example.com' },
      { id: 'h2', type: 'stage', text: '🤖 Moved from <b>Visited</b> to <b>Negotiating</b> — "82 L is my final"', at: Date.now() - 3 * 86400000, by: 'AI' },
      { id: 'h3', type: 'followup', text: 'Next follow-up set for <b>Sep 16</b>', at: Date.now() - 86400000, by: 'agent.a@example.com' },
      { id: 'h4', type: 'field', text: 'Budget changed from <b>80 L</b> to <b>85 L</b>', at: Date.now() - 5 * 86400000, by: 'agent.a@example.com' }
    ];
    window.crmFirebase.getLeadNotes = async () => l.notes; window.crmFirebase.getLeadHistory = async () => l.history;
    openDetail('A4');
  });
  await page.waitForTimeout(400);
  const chips = (await text(page, '#tlFilters .tl-f')).join(' | ');
  ok('The timeline offers a filter per kind with counts', /All\s*5 \| Notes\s*1 \| Stage\s*1 \| Follow-ups\s*1 \| AI\s*1 \| Edits\s*2/.test(chips), chips);
  const all = (await text(page, '#timelinePanel .tl-text')).join(' | ');
  ok('Newest first: the note, the follow-up, the AI move, the edit, the creation', /Called — wants 82 L final.*follow-up set.*Moved from Visited.*Budget changed.*Lead added/.test(all), all);
  ok('…grouped under day headings', (await text(page, '#timelinePanel .tl-day')).length >= 3);
  await page.evaluate(() => setLeadTab('timeline'));
  await page.locator('#dpTimelineSec').screenshot({ path: join(OUT, '40-timeline.png') });
  await page.evaluate(() => setTimelineFilter('stage'));
  ok('The Stage filter includes the AI\'s stage move', JSON.stringify(await text(page, '#timelinePanel .tl-text')) === JSON.stringify(['🤖 Moved from Visited to Negotiating — "82 L is my final"']));
  await page.evaluate(() => setTimelineFilter('notes'));
  ok('The Notes filter shows notes with who wrote them', /Called — wants 82 L final/.test((await text(page, '#timelinePanel')).join(' ')) && /agent\.b/.test((await text(page, '#timelinePanel .tl-meta')).join(' ')));
  await page.evaluate(() => { document.getElementById('noteInput').value = 'Sent the agreement draft'; addNote(); });
  ok('Adding a note shows it at the top straight away', (await text(page, '#timelinePanel .tl-text'))[0] === 'Sent the agreement draft');
  await page.evaluate(() => setTimelineFilter('all'));
  await page.close();
}

// ── 8. @mentions ──
{
  const page = await openPage({ width: 1440, height: 900 });
  ok('No "Mentioned me" chip for someone nobody mentioned', !(await text(page, '#leadFilterBar .lf-chip')).some(c => /Mentioned me/.test(c)));
  await page.evaluate(() => openDetail('A3'));
  await page.waitForTimeout(300);
  await page.click('#noteInput');
  await page.keyboard.type('Please call @agent');
  await page.waitForTimeout(100);
  ok('Typing @ suggests teammates', /Agent B\s*@agent\.b/.test((await text(page, '#mentionMenu button')).join(' ')), (await text(page, '#mentionMenu')).join(' '));
  // The note box moved out of the timeline and up to the top of the panel:
  // below the matching properties it sat thousands of pixels down the page
  // and was reported as missing. The timeline still holds the history.
  await page.locator('.note-sec .note-add').screenshot({ path: join(OUT, '50-mention-picker.png') });
  await page.keyboard.press('Enter');
  ok('Enter picks the teammate instead of saving the note', await page.inputValue('#noteInput') === 'Please call @agent.b ' && await page.evaluate(() => !(leads.find(l => l.id === 'A3').notes || []).length));
  await page.keyboard.type('today about the Kilpauk villa');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  const saved = await page.evaluate(() => { const l = leads.find(x => x.id === 'A3'); const n = window.__notes.find(x => x.id === 'A3'); return { m: l.mentions && l.mentions.agent_b_example_com, noteMentions: n && n.n.mentions }; });
  ok('Saving records the mention on the note and the lead', saved.m && saved.m.email === 'agent.b@example.com' && saved.m.by === 'agent.a@example.com' && !saved.m.doneAt && JSON.stringify(saved.noteMentions) === '["agent.b@example.com"]', JSON.stringify(saved));
  ok('…and the timeline highlights the name', /@Agent B/.test((await text(page, '#timelinePanel .mention')).join(' ')));
  await page.close();
}
{
  const page = await openPage({ width: 1440, height: 900 }, { user: 'agent.b@example.com' });
  // The focus filters live behind the bar's Filters button (the bar never scrolls sideways).
  await page.evaluate(() => toggleFilterPanel(true));
  const chip = (await text(page, '#leadFilterPanel .lf-chip')).find(c => /Mentioned me/.test(c)) || '';
  ok('The person mentioned gets a "Mentioned me" filter with the count', /@ Mentioned me\s*1/.test(chip), chip);
  await page.evaluate(() => toggleFilterPanel(false));
  ok('…the card says "@ you"', /@ you/.test(await cardText(page, 'Meena R') || ''));
  await page.evaluate(() => setLeadFocus('mentions'));
  ok('…the filter shows just that lead', JSON.stringify(await text(page, '.lcard .lcard-name')) === '["Meena R"]');
  await page.screenshot({ path: join(OUT, '51-mentioned-me.png') });
  await page.evaluate(() => openDetail('A4'));
  await page.waitForTimeout(300);
  ok('…and the lead page says who mentioned them and what about', /@ Agent A mentioned you.*she wants 82 L/.test((await text(page, '#dpStand')).join(' ')));
  await page.locator('#dpStandSec').screenshot({ path: join(OUT, '52-mention-stand.png') });
  await page.evaluate(() => markMentionDone('A4'));
  ok('Done clears it everywhere', await page.evaluate(() => !myOpenMention(leads.find(l => l.id === 'A4'))) && !/@ you/.test(await cardText(page, 'Meena R') || ''));
  await page.close();
}

// ── 6. Bulk actions ──
{
  const page = await openPage({ width: 1440, height: 900 });
  await page.evaluate(() => toggleView('list'));
  await page.waitForTimeout(200);
  ok('No toolbar until a row is ticked', (await page.$('.bulk-bar')) === null);
  await page.evaluate(() => { toggleBulkLead('A2', true); toggleBulkLead('A3', true); });
  ok('Ticking rows shows the toolbar with the count', /2 selected/.test((await text(page, '.bulk-bar')).join(' ')));
  ok('…and highlights the rows', (await page.$$('.list-view tbody tr.sel')).length === 2);
  await page.screenshot({ path: join(OUT, '10-bulk-bar.png') });
  await page.evaluate(() => bulkMoveTo('closed_lost'));
  ok('Moving several to Lost asks one reason for all', await page.evaluate(() => document.getElementById('stageReasonModal').classList.contains('open') && document.getElementById('srTitle').textContent === 'Why are 2 leads lost?'));
  await page.evaluate(() => { document.getElementById('srReason').value = 'unreachable'; saveStageReason(); });
  const lost = await page.evaluate(() => ['A2', 'A3'].map(id => { const l = leads.find(x => x.id === id); return [l.stageId, l.lostReason, l.stageChangedBy]; }));
  ok('…and moves each with that reason, as a person\'s decision', JSON.stringify(lost) === JSON.stringify([['closed_lost', 'unreachable', 'agent.a@example.com'], ['closed_lost', 'unreachable', 'agent.a@example.com']]), JSON.stringify(lost));
  ok('…logging a history line on each', await page.evaluate(() => ['A2', 'A3'].every(id => window.__history.some(h => h.id === id && /to <b>Lost<\/b> \(Unreachable\)/.test(h.h.text)))));
  ok('…and clears the selection', await page.evaluate(() => bulkSelected.size === 0) && (await page.$('.bulk-bar')) === null);
  await page.evaluate(() => { toggleBulkAll(true); bulkFuOpen = true; renderList(); });
  const n = await page.evaluate(() => bulkSelected.size);
  ok('Select all ticks every row on screen', n === await page.evaluate(() => listVisibleIds.length) && n > 0, n);
  await page.evaluate(() => { const d = new Date(Date.now() + 2 * 86400000); document.getElementById('bulkFuDate').value = d.toISOString().slice(0, 10); document.getElementById('bulkFuTime').value = '11:00'; bulkSetFollowUp(); });
  const fus = await page.evaluate(() => leads.filter(l => l.followUpAt && l.followUpBy === 'agent.a@example.com').length);
  ok('Setting a follow-up in bulk sets it on each selected lead', fus === n, `${fus} of ${n}`);
  await page.evaluate(() => { toggleBulkLead('A1', true); setLeadScope('other'); });
  ok('A filter that hides a ticked lead also unticks it', await page.evaluate(() => !bulkSelected.has('A1')));
  await page.close();
}

// ── Sorting the WHOLE board ──
// Each column has always had its own sort. What was missing was the question
// you ask when you are working down every column the same way — newest first
// thing in the morning, follow-up due before a calling session — which took
// eight separate menus to express.
{
  const page = await openPage({ width: 1440, height: 900 });
  // The fixture above puts one lead in each column, and one lead cannot be in
  // the wrong order. Two columns of three, deliberately not alphabetical.
  await page.evaluate(seed => { window.applyLeadsSnapshot(seed); }, [
    ...LEADS,
    { id: 'S1', tenantId: T, name: 'Zara Q', stageId: sid('new'), createdAt: NOW - 5 * D, updatedAt: NOW - D, reached: { new: NOW - 5 * D } },
    { id: 'S2', tenantId: T, name: 'Arun B', stageId: sid('new'), createdAt: NOW - 1 * D, updatedAt: NOW - D, reached: { new: NOW - D } },
    { id: 'S3', tenantId: T, name: 'Meena C', stageId: sid('new'), createdAt: NOW - 3 * D, updatedAt: NOW - D, reached: { new: NOW - 3 * D } },
    { id: 'S4', tenantId: T, name: 'Yusuf D', stageId: sid('options'), createdAt: NOW - 6 * D, updatedAt: NOW - D, reached: { new: NOW - 6 * D } },
    { id: 'S5', tenantId: T, name: 'Bala E', stageId: sid('options'), createdAt: NOW - 2 * D, updatedAt: NOW - D, reached: { new: NOW - 2 * D } }
  ]);
  await page.waitForTimeout(300);
  const names = () => page.evaluate(() => [...document.querySelectorAll('.kcol')]
    .map(c => [...c.querySelectorAll('.lcard-name')].map(n => n.textContent.trim()))
    .filter(a => a.length > 1));

  ok('The board has a sort of its own, beside the filters',
    await page.evaluate(() => !!document.querySelector('.lf-bsort-btn')));
  // Being in the DOM is not the same as being on screen. Appended to the
  // filter bar it landed at x=1772 inside a 1035px sideways scroller —
  // present, and invisible at every width.
  ok('…and it is actually on screen, not off the end of the filter strip',
    await page.evaluate(() => {
      const r = document.querySelector('.lf-bsort-btn').getBoundingClientRect();
      return r.width > 0 && r.left >= -1 && r.right <= innerWidth + 1;
    }));

  await page.evaluate(() => setBoardSortAll('name'));
  await page.waitForTimeout(250);
  const sorted = await names();
  ok('Sorting the board sorts EVERY column, not just one',
    sorted.length > 0 && sorted.every(col => JSON.stringify(col) === JSON.stringify([...col].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())))),
    JSON.stringify(sorted));
  ok('…and the control says which order it is in',
    /Name/.test(await page.$eval('.lf-bsort-btn', e => e.textContent)));

  // A column may still disagree with the board, and must say so rather than
  // looking identical to one that is simply following it.
  const stage = await page.evaluate(() => document.querySelector('.kcol').getAttribute('data-stage'));
  await page.evaluate(s => setBoardSort(s, 'created'), stage);
  await page.waitForTimeout(200);
  ok('A single column can still overrule the board',
    await page.evaluate(s => columnOverridesBoard(s), stage));
  await page.evaluate(s => { openSortCol = s; renderBoard(); }, stage);
  await page.waitForTimeout(150);
  ok('…and its menu offers a way back to the board order',
    await page.evaluate(() => /Match the board/.test(document.querySelector('.kcol-sort-pop').textContent)));

  // Choosing a board order clears the overrides, so "Name A-Z" cannot mean
  // "Name A-Z except those two columns, silently".
  // The same choices as the Sellers page: oldest first, last updated, and budget both ways.
  const opts = await page.evaluate(() => BOARD_SORTS.map(s => s.label));
  ok('The board sort offers Oldest first, Last updated and Budget both ways',
    ['Oldest first', 'Last updated', 'Budget: high to low', 'Budget: low to high'].every(l => opts.includes(l)), JSON.stringify(opts));
  const byBudget = await page.evaluate(() => {
    const v = l => window.parseBudgetToINR(l.budget);
    const fake = [{ name: 'a', budget: '85 L' }, { name: 'b', budget: '2 Cr' }, { name: 'c' }, { name: 'd', budget: '1.2 Cr' }];
    const s = BOARD_SORTS.find(x => x.key === 'budgetHigh');
    return fake.slice().sort((a, b) => { const x = s.val(a), y = s.val(b); return !isFinite(x) ? 1 : !isFinite(y) ? -1 : x - y; }).map(l => l.name).join('');
  });
  ok('…and budget high to low puts the biggest first and no budget last', byBudget === 'bdac', byBudget);

  await page.evaluate(() => setBoardSortAll('created'));
  await page.waitForTimeout(200);
  ok('Choosing a board order clears the per-column overrides',
    await page.evaluate(s => !columnOverridesBoard(s), stage));

  await page.evaluate(() => toggleView('list'));
  await page.waitForTimeout(250);
  ok('The board sort is not offered on the list, which sorts by column',
    await page.evaluate(() => !document.querySelector('.lf-bsort-btn')));
  await page.evaluate(() => toggleView('kanban'));
  await page.waitForTimeout(250);
  ok('…and comes back with the board',
    await page.evaluate(() => !!document.querySelector('.lf-bsort-btn')));

  await page.evaluate(() => resetAllBoardSorts());
  await page.waitForTimeout(200);
  ok('Reset puts the whole board back to Most urgent', await page.evaluate(() =>
    !localStorage.getItem('crmBoardSortAll') && !localStorage.getItem('crmBoardSort')));

  await page.screenshot({ path: join(OUT, '60-board-sort.png') });
  await page.context().close();
}

// ── Escalated, on the card and as a filter ──
// The board built its own chip list inline and left Escalated out, while a
// fuller builder that had it sat unused. On this account that hid the tag on
// 198 of 405 leads — the tag the owner follows up from.
{
  const page = await openPage({ width: 1440, height: 900 });
  const card = await page.evaluate(() => {
    const c = [...document.querySelectorAll('.lcard')].find(x => /Escalated Ravi/.test(x.textContent));
    if (!c) return { missing: true };
    const chips = [...c.querySelectorAll('.tt-chip')].map(x => x.textContent.trim());
    const esc = c.querySelector('.tt-chip.esc');
    return { chips, hasEsc: !!esc, escText: esc ? esc.textContent.trim() : null,
      escTitle: esc ? esc.getAttribute('title') : null,
      phone: (c.querySelector('.lcard-phone a') || {}).textContent || null,
      tel: (c.querySelector('.lcard-phone a') || {}).getAttribute ? c.querySelector('.lcard-phone a').getAttribute('href') : null };
  });
  ok('An escalated lead says so on its card', card.hasEsc, JSON.stringify(card));
  ok('…and names who it went to', /Swaminathan/.test(card.escTitle || ''), card.escTitle);
  ok('…and survives the card trimming its chips', (card.chips || []).some(c => /Escalated/.test(c)), JSON.stringify(card.chips));

  // The number, so ringing a lead does not mean opening it first.
  ok('The card carries the phone number', /98765 43217/.test(card.phone || ''), card.phone);
  ok('…as something you can actually dial', /^tel:/.test(card.tel || ''), card.tel);

  // The filter, which never existed.
  // It lives in the Filters panel (the bar itself never scrolls sideways).
  await page.evaluate(() => toggleFilterPanel(true));
  await page.waitForTimeout(100);
  const filters = await page.evaluate(() => [...document.querySelectorAll('#leadFilterPanel .lf-chip')].map(c => c.textContent.replace(/\s*\d+\s*$/, '').trim()));
  ok('There is an Escalated filter', filters.some(f => /^Escalated$/.test(f)), JSON.stringify(filters));
  // Off screen at the end of a sideways strip was the same as not having it: it must be in view
  // once the panel is open, without scrolling anything.
  ok('…and it is on screen without scrolling', await page.evaluate(() => {
    const c = [...document.querySelectorAll('#leadFilterPanel .lf-chip')].find(x => /^Escalated/.test(x.textContent.trim()));
    if(!c) return false;
    const r = c.getBoundingClientRect();
    return r.width > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
  }));
  await page.evaluate(() => toggleFilterPanel(false));
  await page.evaluate(() => setLeadFocus('escalated'));
  await page.waitForTimeout(300);
  const filtered = await page.evaluate(() => [...document.querySelectorAll('.lcard-name')].map(n => n.textContent.trim()));
  ok('…and it shows the escalated lead', filtered.includes('Escalated Ravi'), JSON.stringify(filtered));
  ok('…and only that one', filtered.length === 1, JSON.stringify(filtered));

  await page.screenshot({ path: join(OUT, '70-escalated.png') });

  // ══════ ALERTS ══════
  // Everything needing a person, gathered instead of found by scrolling. It reads
  // the same computeAttention() the board does, so the bell can never claim
  // something the lead itself denies.
  {
    const bell = await page.evaluate(() => {
      const c = document.getElementById('bellCount');
      return { there: !!document.getElementById('bellBtn'), hidden: c ? c.hidden : null,
        count: c ? c.textContent : null, urgent: c ? c.className.includes('urgent') : null,
        // What the board itself says needs a person, by the same rule.
        board: leads.filter(l => !isBusinessLead(l))
          .reduce((n, l) => n + attentionFor(l).filter(a => a.key !== 'ai_suggestion' && a.severity !== 'low').length, 0),
        anyUrgent: leads.filter(l => !isBusinessLead(l))
          .some(l => attentionFor(l).some(a => a.key !== 'ai_suggestion' && a.severity === 'high')) };
    });
    ok('There is an alerts bell in the header', bell.there);
    ok('…carrying a count', !bell.hidden && Number(bell.count) > 0, JSON.stringify(bell));
    // A bell that disagrees with the board is worse than no bell.
    ok('…that agrees with the board', Number(bell.count) === bell.board, `bell ${bell.count}, board ${bell.board}`);
    // Red has to MEAN urgent. A badge that is always red stops being read, and
    // one that is never red when something is on fire is worse.
    ok('…and goes red exactly when something is urgent', bell.urgent === bell.anyUrgent, JSON.stringify(bell));

    const menu = await page.evaluate(() => {
      toggleAlerts();
      const m = document.getElementById('bellMenu');
      const r = m.getBoundingClientRect();
      // A class and some innerHTML are not a menu somebody can see. This
      // asked whether the element existed, and a display:none element with
      // twelve rows in it answers yes — which is exactly how a bell that
      // opened nothing passed its own test.
      const hit = r.width ? document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + 20)) : null;
      return { open: m.classList.contains('open'),
        painted: !!(hit && m.contains(hit)),
        shown: getComputedStyle(m).display !== 'none',
        items: m.querySelectorAll('.bell-item').length,
        first: (m.querySelector('.bell-item-t') || {}).textContent || '',
        named: (m.querySelector('.bell-item-w') || {}).textContent || '',
        // A menu hanging off the right edge is a menu half of which cannot be read.
        onScreen: r.right <= innerWidth + 2 && r.left >= -2 };
    });
    ok('…which opens a list', menu.open && menu.items > 0, JSON.stringify(menu));
    ok('…that is actually on the screen', menu.shown && menu.painted, JSON.stringify(menu));
    ok('…saying what needs doing', menu.first.length > 3, menu.first);
    ok('…and on which lead', menu.named.length > 2, menu.named);
    ok('…without hanging off the edge of the screen', menu.onScreen, JSON.stringify(menu));

    const jumped = await page.evaluate(() => {
      const id = leads.find(l => !isBusinessLead(l) && attentionFor(l).some(a => a.severity !== 'low')).id;
      openAlert(id);
      return { closed: !document.getElementById('bellMenu').classList.contains('open'),
        opened: document.getElementById('dp').classList.contains('open') };
    });
    ok('…and picking one opens that lead', jumped.opened && jumped.closed, JSON.stringify(jumped));
    await page.evaluate(() => closeDetail());
  }

  // ══════ BACK WITH A DIALOG OVER THE LEAD ══════
  // Back closes the dialog on top, and the lead stays; Back again closes the lead — never the page.
  {
    const r = await page.evaluate(async () => {
      const wait = ms => new Promise(res => setTimeout(res, ms));
      const page0 = location.pathname;
      openDetail('A3'); await wait(150);
      openEditLeadModal('A3'); await wait(100);
      history.back(); await wait(300);
      const first = { modal: document.getElementById('lModal').classList.contains('open'), lead: document.getElementById('dp').classList.contains('open') };
      history.back(); await wait(300);
      const second = { lead: document.getElementById('dp').classList.contains('open'), samePage: location.pathname === page0 };
      return { first, second };
    });
    ok('Back with the Edit dialog over a lead closes the dialog, not the lead', !r.first.modal && r.first.lead, JSON.stringify(r));
    ok('…and Back again closes the lead, staying on the CRM', !r.second.lead && r.second.samePage, JSON.stringify(r));
  }

  // ══════ FILTERS ON VIEWS THAT IGNORE THEM ══════
  // Daily task and Analytics are not filtered lists: the Filters panel and its "Showing N of M"
  // line used to stay up over them, describing a list that was not there.
  {
    await page.evaluate(() => { toggleView('kanban'); if (leadFilter.focus !== 'escalated') setLeadFocus('escalated'); toggleFilterPanel(true); });
    await page.waitForTimeout(150);
    const shownOn = () => page.evaluate(() => {
      const vis = id => { const el = document.getElementById(id); return !!el && !el.hidden && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().height > 0; };
      return { panel: vis('leadFilterPanel'), active: vis('leadFilterActive'), open: filterPanelOpen };
    });
    const onBoard = await shownOn();
    ok('Board: the Filters panel and the "Showing" line are up', onBoard.panel && onBoard.active, JSON.stringify(onBoard));
    for (const v of ['dashboard', 'today']) {
      await page.evaluate(v => toggleView(v), v);
      await page.waitForTimeout(150);
      const s = await shownOn();
      ok(`${v}: neither the Filters panel nor the "Showing" line is left over it`, !s.panel && !s.active, JSON.stringify(s));
    }
    await page.evaluate(() => toggleView('kanban'));
    await page.waitForTimeout(150);
    const back = await shownOn();
    ok('Back on the Board: the "Showing" line returns, the panel stays closed', back.active && !back.panel && !back.open, JSON.stringify(back));
    await page.evaluate(() => setLeadFocus(null));
  }

  // ══════ "LEADS FOR THIS PROPERTY" BY ID OR BY CODE ══════
  // The board's sync links a seller by the CODE on its card; the property page asks by id. Either
  // is the same property.
  {
    const r = await page.evaluate(async () => {
      await loadInventory();
      const a2 = leads.find(l => l.id === 'A2');
      const before = a2.propertyCodes;
      a2.propertyCodes = ['anr-003'];
      const res = { code: leadHasProperty(a2, 'ANR003'), other: leadHasProperty(a2, 'VLCA002'),
        none: leadHasProperty(leads.find(l => l.id === 'A3'), 'ANR003') };
      a2.propertyCodes = before;
      return res;
    });
    ok('A lead linked by the property’s code counts as that property’s lead', r.code, JSON.stringify(r));
    ok('…and not as another property’s', !r.other && !r.none, JSON.stringify(r));
  }

  // ══════ THE SELLER'S LISTING ROW OPENS ITS OWN CARD ══════
  {
    const r = await page.evaluate(async () => {
      const a3 = leads.find(l => l.id === 'A3');
      const keep = { ...a3 };
      Object.assign(a3, { enquiryType: 'Seller Listing', listingId: 'lst_42', listingCode: 'ANR003' });
      openDetail('A3');
      await new Promise(res => setTimeout(res, 150));
      const row = [...document.querySelectorAll('#dpInfo .pl-row')].find(x => /Listing/.test(x.textContent));
      const href = row && row.querySelector('a') ? row.querySelector('a').getAttribute('href') : null;
      const label = row ? row.textContent.replace(/\s+/g, ' ').trim() : '';
      closeDetail();
      Object.keys(a3).forEach(k => delete a3[k]); Object.assign(a3, keep);
      return { href, label };
    });
    ok('A seller already on the board: "Listing" opens that exact card', r.href === 'propertytrack.html?listing=lst_42', JSON.stringify(r));
    ok('…and shows the code the board recorded', /ANR003/.test(r.label), r.label);
  }

  await page.context().close();
}

await browser.close();
if (errors.length) { console.log('ERRORS:\n' + errors.join('\n')); process.exit(1); }
console.log('No page errors');
