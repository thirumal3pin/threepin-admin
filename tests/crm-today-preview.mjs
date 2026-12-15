// ═══════ THE DAY, AS SOMEBODY LEAVING THE OFFICE READS IT ═══════
//
//   node tests/crm-today-preview.mjs
//
// Daily task had no test at all, which is how a screen people open first thing
// every morning ends up showing "Site visit — TNAG0002" and nothing else: not
// which property that is, not who is going, not whether they have said yes.
//
// The three things this screen has to answer before somebody picks up their
// keys: which property, who is going, and is it actually settled.
//
// Since 30 Nov 2026 the screen is MY TASKS — the team's work for you (owner: "a clear distinction
// between My Day and My Tasks"). Site visits, calls and campaign replies moved to My Day; their rows
// (who is going, whether they said yes, phone-only visits) are checked in tests/myday-rows-preview.mjs.
// This test now checks they are NOT here, and everything that stays.

import { chromium } from 'playwright';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planPipelineMigration } from '../crm-assets/pipeline.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
mkdirSync(join(ROOT, 'tests/out'), { recursive: true });
const T = 't_3pinrealty';
const STAGES = planPipelineMigration([{ id: 'new', name: 'New' }, { id: 'site_visit', name: 'Site Visit' }], []).stages;
const sid = k => STAGES.find(s => s.key === k).id;
const NOW = Date.now();
const atHour = h => { const d = new Date(); d.setHours(h, 30, 0, 0); return d.getTime(); };

const INV = [
  { id: 'p1', propertyCode: 'TNAG0002', name: '2BHK Apartment for Sale in T. Nagar',
    location: 'T. Nagar', contactName: 'Mr Rajan', contactNumber: '9840099887' },
  { id: 'p2', propertyCode: 'VGN0004', name: 'VGN Stafford, Avadi', location: 'Avadi' }
];

const LEADS = [
  // Everybody has answered. Settled; nothing to chase.
  { id: 'L1', tenantId: T, name: 'Radhi Radhikha', phone: '919999000111', stageId: sid('visit_pending'),
    createdAt: NOW - 4 * 86400000, updatedAt: NOW - 86400000,
    siteVisitAt: atHour(14), siteVisitStatus: 'scheduled', siteVisitProperty: 'TNAG0002',
    siteVisitAgents: ['swami@threepin.in', 'thirumal@threepin.in'],
    siteVisitReplies: [{ email: 'swami@threepin.in', status: 'accepted', reason: null },
                       { email: 'thirumal@threepin.in', status: 'needsAction', reason: null }] },
  // Sent, not answered. This is the one to sort out this morning.
  { id: 'L2', tenantId: T, name: 'Vignesh R', phone: '919888000222', stageId: sid('visit_pending'),
    createdAt: NOW - 3 * 86400000, updatedAt: NOW - 86400000,
    siteVisitAt: atHour(17), siteVisitStatus: 'scheduled', siteVisitProperty: 'VGN0004',
    siteVisitAgents: ['pradeep@threepin.in', 'rajesh@threepin.in'],
    siteVisitReplies: [{ email: 'pradeep@threepin.in', status: 'needsAction', reason: null },
                       { email: 'rajesh@threepin.in', status: 'declined', reason: 'On another visit.' }] },
  // Booked, nobody on it.
  { id: 'L3', tenantId: T, name: 'Kirthika P', phone: '919777000333', stageId: sid('visit_pending'),
    createdAt: NOW - 2 * 86400000, updatedAt: NOW - 86400000,
    siteVisitAt: atHour(11), siteVisitStatus: 'scheduled', siteVisitProperty: 'TNAG0002',
    siteVisitAgents: [] },
  // No travel: the agent rings both sides and puts it together.
  { id: 'L4', tenantId: T, name: 'Arun S', phone: '919666000444', stageId: sid('visit_pending'),
    createdAt: NOW - 86400000, updatedAt: NOW - 86400000,
    siteVisitAt: atHour(10), siteVisitStatus: 'scheduled', siteVisitProperty: 'VGN0004',
    siteVisitMode: 'remote', siteVisitAgents: ['swami@threepin.in'],
    siteVisitReplies: [{ email: 'swami@threepin.in', status: 'accepted', reason: null }] }
];

const STUB = `
window.crmFirebase = {
  saveLead: async () => {}, deleteLead: async () => {}, getLeadNotes: async () => [], getLeadHistory: async () => [],
  saveNote: async () => {}, deleteNoteDoc: async () => {}, saveHistory: async () => {}, savePipeline: async () => {},
  getBotConfig: async () => null, saveBotConfig: async () => {}, saveEnquiryTypes: async () => {},
  saveProperties: async () => {}, saveFollowupDigestSettings: async () => {}, saveDashboardEmailSettings: async () => {},
  releaseLeadField: async () => {}, getLeadTailorTalk: async () => null, updateLeadAi: async () => {},
  saveAutomationSettings: async () => {}, saveView: async () => {}, deleteView: async () => {},
  getInventory: async () => (${JSON.stringify(INV)})
};
// Your open times kept in Firestore: the voice-over card was opened on another device five hours ago.
window.crmTodayOpens = {
  load: async () => ({ 'vo:l1': [${NOW - 5 * 3600000}] }),
  save: async (m) => { window.__savedOpens = m; }
};
window.crmAuth = { login: async () => {}, logout: async () => {}, getIdToken: async () => 'x', getTenantId: () => '${T}' };
window.onCrmAuthChange({ email: 'thirumal@threepin.in' });
window.applyPipelineSnapshot(${JSON.stringify(STAGES)});
window.applyEnquiryTypesSnapshot(['Property Enquiry']);
window.applyAutomationSettingsSnapshot({ enabled: true });
if (window.applyViewsSnapshot) window.applyViewsSnapshot({});
window.applyTeamSnapshot({
  swami: { email: 'swami@threepin.in' }, pradeep: { email: 'pradeep@threepin.in' },
  rajesh: { email: 'rajesh@threepin.in' }, thirumal: { email: 'thirumal@threepin.in' }
});
window.applyPropertiesSnapshot && window.applyPropertiesSnapshot(${JSON.stringify(INV)});
window.applyLeadsSnapshot(${JSON.stringify(LEADS)});
window.__ready = true;
`;

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg', '.json': 'application/json' };
const errors = [];
const ok = (label, cond, detail) => {
  if (cond) console.log('  ok   ' + label);
  else { console.log('  FAIL ' + label + (detail !== undefined ? ' — ' + detail : '')); errors.push(label); }
};

const browser = await chromium.launch();
for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  console.log('');
  console.log(viewport.width === 390 ? 'On a phone' : 'On a laptop');
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  // On this device, the Monday pipeline review was last opened two days ago.
  await page.addInitScript(([k, t]) => {
    try { localStorage.setItem('pinTodayOpens:thirumal@threepin.in', JSON.stringify({ [k]: [t] })); } catch (e) { /* no storage */ }
  }, ['meeting:m1', NOW - 2 * 86400000 - 3600000]);
  page.on('pageerror', e => errors.push(`${viewport.width}px pageerror: ${e.message}`));
  page.on('console', m => {
    if (m.type() !== 'error') return;
    if (/Failed to load resource|net::ERR/.test(m.text())) return;
    errors.push(`${viewport.width}px console: ${m.text()}`);
  });
  await page.route('**/*', route => {
    const u = new URL(route.request().url());
    if (u.hostname !== 'crm.local') return route.abort();
    if (u.pathname === '/crm-assets/firebase-sync.js') return route.fulfill({ contentType: 'text/javascript', body: STUB });
    if (u.searchParams.get('action') === 'calendar') {
      const b = JSON.parse(route.request().postData() || '{}');
      if (b.op === 'day') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, people: [
        { person: 'thirumal@threepin.in', events: [
          { id: 'm1', title: 'Monday pipeline review', start: new Date(atHour(9)).toISOString(),
            end: new Date(atHour(9) + 1800000).toISOString(), busy: true, allDay: false, meetingId: '1',
            where: 'Office', meet: 'https://meet.google.com/abc',
            about: ['Client: Mr Kumar · 98400 12345',
                    'Seller: Mr Rajan · 98400 99887', '',
                    'Notes from the office:', 'Gate code 4412.'].join(String.fromCharCode(10)),
            attendees: [{ email: 'thirumal@threepin.in', status: 'accepted' },
                        { email: 'swami@threepin.in', status: 'accepted' }] },
          { id: 'm3', title: 'Owner call with VGN', start: new Date(atHour(16)).toISOString(),
            end: new Date(atHour(16) + 1800000).toISOString(), busy: true, allDay: false, meetingId: '1',
            attendees: [{ email: 'thirumal@threepin.in', status: 'needsAction' },
                        { email: 'pradeep@threepin.in', status: 'accepted' }] },
          { id: 'm4', title: 'Site strategy with VGN', start: new Date(atHour(11) + 2 * 86400000).toISOString(),
            end: new Date(atHour(11) + 2 * 86400000 + 1800000).toISOString(), busy: true, allDay: false, meetingId: '1',
            attendees: [{ email: 'thirumal@threepin.in', status: 'needsAction' }] },
          // Not answered, and not today — this is what the bell must surface.
          { id: 'm2', title: 'Budget review', start: new Date(atHour(9) + 3 * 86400000).toISOString(),
            end: new Date(atHour(9) + 3 * 86400000 + 1800000).toISOString(), busy: true, allDay: false, meetingId: '1',
            attendees: [{ email: 'thirumal@threepin.in', status: 'needsAction' }] },
          // A site visit is NOT a meeting: it already has its own row, built
          // from the lead, which carries the client and the seller.
          { id: 'v1', title: 'Site visit: Radhi', start: new Date(atHour(14)).toISOString(),
            end: new Date(atHour(14) + 3600000).toISOString(), busy: true, allDay: false, leadId: 'L1',
            attendees: [{ email: 'thirumal@threepin.in', status: 'accepted' }] }
        ] } ] }) });
      return route.fulfill({ contentType: 'application/json', body: '{"ok":true}' });
    }
    if (u.pathname.startsWith('/api/')) return route.fulfill({ contentType: 'application/json', body: '{"ok":true}' });
    const f = join(ROOT, decodeURIComponent(u.pathname));
    if (!existsSync(f)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType: TYPES[extname(f)] || 'application/octet-stream', body: readFileSync(f) });
  });
  await page.goto('http://crm.local/crm.html');
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 15000 });
  // The inventory is what turns a code into a name, and it loads lazily.
  await page.evaluate(() => loadInventory());
  await page.evaluate(() => toggleView('today'));
  await page.waitForTimeout(1200);

  const day = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.td-row')];
    const visit = t => rows.find(r => r.textContent.includes(t));
    const read = r => r ? r.textContent.replace(/\s+/g, ' ').trim() : '';
    return {
      count: rows.length,
      radhi: read(visit('Radhi')), vignesh: read(visit('Vignesh')),
      kirthika: read(visit('Kirthika')), arun: read(visit('Arun')),
      titles: [...document.querySelectorAll('.td-prop')].map(e => e.textContent),
      agents: [...document.querySelectorAll('.td-agent')].map(e => e.className.replace('td-agent', '').trim() + ':' + e.textContent),
      unassigned: document.querySelectorAll('.td-unassigned').length,
      // The line reads action, then code, then name. If the name is set larger
      // than the line it sits in, it stops being part of a sentence and starts
      // being a headline with a caption stuck to it.
      sizes: (() => {
        const w = document.querySelector('.td-what');
        const t = w && w.querySelector('.td-prop');
        const c = w && w.querySelector('b');
        const px = e => e ? Math.round(parseFloat(getComputedStyle(e).fontSize)) : null;
        return { what: px(w), code: px(c), title: px(t) };
      })(),
      overflowX: Math.max(0, document.documentElement.scrollWidth - innerWidth)
    };
  });

  // Site visits are clients' work: on My Day, never also here.
  ok('My Tasks lists no site visits (they are on My Day)', !day.radhi && !day.vignesh && !day.kirthika && !day.arun && day.unassigned === 0, JSON.stringify([day.radhi, day.arun].map(x => x.slice(0, 60))));
  const head = await page.evaluate(() => ({ title: (document.querySelector('#todayView .td-title') || {}).textContent || '',
    tiles: [...document.querySelectorAll('#todayView .td-tile')].map(t => t.textContent.replace(/\s+/g, ' ').trim()),
    toDay: (document.querySelector('#todayView a.td-tile.day') || {}).getAttribute ? document.querySelector('#todayView a.td-tile.day').getAttribute('href') : '' }));
  ok('the page is called My Tasks', head.title === 'My Tasks', head.title);
  ok('...with count tiles: Late, Tasks, Meetings, Asked of me', ['Late', 'Tasks', 'Meetings', 'Asked of me'].every(w => head.tiles.some(t => new RegExp('^\\d+' + w).test(t))), JSON.stringify(head.tiles));
  ok('...and a tile that goes to My Day for the clients\' work', head.toDay === 'myday.html', head.toDay);
  const tapped = await page.evaluate(async () => {
    [...document.querySelectorAll('#todayView .td-tile')].find(t => /Meetings/.test(t.textContent)).click();
    await new Promise(r => setTimeout(r, 60));
    const secs = [...document.querySelectorAll('#todayView .td-sec-t')].map(x => x.textContent);
    const pressed = (document.querySelector('#todayView .td-tile[aria-pressed="true"]') || {}).textContent || '';
    const clear = !!document.querySelector('#todayView .td-clear');
    [...document.querySelectorAll('#todayView .td-tile')].find(t => /Meetings/.test(t.textContent)).click();
    await new Promise(r => setTimeout(r, 60));
    return { secs, pressed, clear, after: [...document.querySelectorAll('#todayView .td-sec-t')].length };
  });
  ok('tapping Meetings shows only the meetings', JSON.stringify(tapped.secs) === '["Meetings"]' && /Meetings/.test(tapped.pressed) && tapped.clear, JSON.stringify(tapped));
  ok('...and tapping it again shows everything', tapped.after >= 3, JSON.stringify(tapped));

  // ── WHICH OF THESE ARE MINE ──
  // The day is everybody's work. The rows that are yours have to be findable
  // without reading every line.
  const mine = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.td-row')];
    const read = r => r ? r.textContent.replace(/\s+/g, ' ').trim() : '';
    const find = t => rows.find(r => r.textContent.includes(t));
    return {
      radhi: { marked: !!(find('Radhi') && find('Radhi').classList.contains('is-mine')), text: read(find('Radhi')) },
      // Not on this one, so it must NOT be marked — a badge on everything is
      // a badge on nothing.
      vignesh: !!(find('Vignesh') && find('Vignesh').classList.contains('is-mine')),
      // Accepted already, so nothing is waiting on them: it must NOT be marked.
      meetingDone: !!(find('Monday pipeline') && find('Monday pipeline').classList.contains('is-mine')),
      meeting: { marked: !!(find('Owner call') && find('Owner call').classList.contains('is-mine')),
        text: read(find('Owner call')) },
      icons: document.querySelectorAll('.td-mine').length,
      marks: [...document.querySelectorAll('.td-mine')].map(e => Math.round(e.getBoundingClientRect().left)),
      sameColumn: (() => {
        const xs = [...document.querySelectorAll('.td-mine')].map(e => Math.round(e.getBoundingClientRect().left));
        return xs.length > 1 ? xs.every(x => x === xs[0]) : xs.length === 1;
      })(),
      sections: [...document.querySelectorAll('.td-sec-mine')].map(e => e.textContent.trim()),
      sectionCount: document.querySelectorAll('.td-sec-mine').length > 0
    };
  });
  ok('marks sit in the same place on every row that has one', mine.sameColumn, JSON.stringify(mine.marks));
  ok('...and a count beside the section heading', mine.sectionCount, JSON.stringify(mine.sections));
  ok('a meeting waiting on your answer is marked too', mine.meeting.marked, mine.meeting.text.slice(0, 100));
  // Every meeting on this screen is already yours — it came out of your own
  // calendar — so a mark on all of them marks nothing. Only the ones still
  // waiting on an answer carry it.
  ok('...and one you have already accepted is not', !mine.meetingDone);
  // Four meetings, three still waiting on an answer (one today, two invitations for later days).
  ok('...so the section counts what is waiting, not what exists',
    mine.sections.includes('3'), JSON.stringify(mine.sections));

  // Expanded, a meeting has to carry what the person who called it wrote down.
  const opened = await page.evaluate(async () => {
    const row = [...document.querySelectorAll('.td-row')].find(r => r.textContent.includes('Monday pipeline'));
    row.open = true;
    await new Promise(r => setTimeout(r, 120));
    return { text: row.textContent.replace(/\s+/g, ' ').trim() };
  });
  ok('opening a meeting shows the client and the number', /Mr Kumar/.test(opened.text) && /98400 12345/.test(opened.text), opened.text.slice(-160));
  ok('...the seller too', /Mr Rajan/.test(opened.text));
  ok('...and the notes kept on it', /Gate code 4412/.test(opened.text));

  // ── AN INVITATION YOU HAVE NOT ANSWERED IS TODAY'S JOB ──
  // Somebody booked a room and is waiting to hear. That does not become your
  // problem only on the morning it happens.
  const waiting = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.td-row')];
    const row = rows.find(r => r.textContent.includes('Site strategy'));
    return { there: !!row,
      // The time on the left would be a lie without the date beside it.
      saysWhen: !!(row && row.querySelector('.td-day')),
      open: !!(row && row.open),
      buttons: row ? [...row.querySelectorAll('.td-acts button')].map(b => b.textContent.trim()) : [],
      // One you have already accepted is not dragged forward from next week.
      futureAccepted: rows.some(r => /Budget review/.test(r.textContent)) };
  });
  ok('an unanswered invitation shows even when it is not today', waiting.there, JSON.stringify(waiting));
  ok('...saying which day it is for', waiting.saysWhen);
  ok('...already open, so the answer is in front of you', waiting.open);
  ok('...with both answers on the row itself',
    waiting.buttons.some(b => /can come/i.test(b)) && waiting.buttons.some(b => /make it/i.test(b)),
    JSON.stringify(waiting.buttons));

  const answered = await page.evaluate(async () => {
    PinToday.answer('m4', 'accepted');
    await new Promise(r => setTimeout(r, 500));
    const rows = [...document.querySelectorAll('.td-row')];
    const row = rows.find(r => r.textContent.includes('Site strategy'));
    return { gone: !row, text: row ? row.textContent.replace(/\s+/g, ' ').trim() : '' };
  });
  // Answered, it is no longer a job: it drops out of the day unless it is today.
  ok('accepting it there and then clears it from the day', answered.gone, answered.text.slice(0, 90));

  ok('the page does not scroll sideways', day.overflowX === 0, day.overflowX + 'px');

  // ── VIDEOS TO APPROVE (Shoot & Media → Settings → Video approval) ──
  const rv = await page.evaluate(async () => {
    window.applyTrackTaskStages([{ id: 's4', key: 'shoot_done', name: 'Shoot done' }]);
    window.applyTrackTaskListings([{ id: 'L9', title: 'Office floor, Mylapore', propertyCode: 'MYLA0005', stageId: 's4',
      cutReview: { igReel: { rounds: [{ link: 'https://drive.google.com/file/d/d1/view', note: 'New intro', at: Date.now() - 3600000, by: 'Rajesh' }] } } }]);
    window.applyTrackTaskConfig({ approvers: [{ name: 'Me', email: currentUserEmail }] });
    await new Promise(r => setTimeout(r, 200));
    const tiles = [...document.querySelectorAll('#todayView .td-tile')].map(t => t.textContent.replace(/\s+/g, ' ').trim());
    const row = [...document.querySelectorAll('#todayView .td-row')].find(r => /Approve the video/.test(r.textContent));
    const links = row ? [...row.querySelectorAll('a')].map(a => a.getAttribute('href')) : [];
    const out = { tiles, row: row ? row.textContent.replace(/\s+/g, ' ').trim() : '', links, mine: !!(row && row.querySelector('.td-mine')) };
    window.applyTrackTaskConfig({ approvers: [] });
    await new Promise(r => setTimeout(r, 150));
    out.gone = ![...document.querySelectorAll('#todayView .td-row')].some(r => /Approve the video/.test(r.textContent));
    window.applyTrackTaskListings([]);
    return out;
  });
  ok('a draft waiting for approval is in My Tasks, with a Videos tile', /Approve the video — Reel/.test(rv.row) && rv.tiles.some(t => /^1\s*Videos/.test(t)), JSON.stringify(rv));
  ok('...marked as the approver\'s, with the draft and its review one tap away', rv.mine && rv.links.includes('https://drive.google.com/file/d/d1/view') && rv.links.includes('propertytrack.html?listing=L9&review=igReel'), JSON.stringify(rv.links));
  ok('...and nothing about approvals with no approvers set', rv.gone);
  // Not an approver: only your own drafts — the changes asked on them are yours to do; others' are not listed.
  const ed = await page.evaluate(async () => {
    const me = currentUserEmail.split('@')[0];
    window.applyTrackTaskListings([
      { id: 'L1', title: 'Office floor, Mylapore', propertyCode: 'MYLA0005', stageId: 's4',
        cutReview: { igReel: { rounds: [{ link: 'https://drive.google.com/x', at: Date.now() - 7200000, by: me, decision: 'changes', decidedAt: Date.now() - 3600000, decidedBy: 'Swami', reply: 'Music lower' }] } } },
      { id: 'L2', title: 'Plot, Shenoy Nagar', propertyCode: 'SHNY0002', stageId: 's4',
        cutReview: { yt: { rounds: [{ link: 'https://drive.google.com/y', at: Date.now() - 3600000, by: 'Rajesh' }] } } }]);
    window.applyTrackTaskConfig({ approvers: [{ name: 'Swami', email: 'swami@threepin.in' }] });
    await new Promise(r => setTimeout(r, 200));
    const rows = [...document.querySelectorAll('#todayView .td-row')].map(r => ({ t: r.textContent.replace(/\s+/g, ' ').trim(), mine: !!r.querySelector('.td-mine') }));
    window.applyTrackTaskConfig({ approvers: [] }); window.applyTrackTaskListings([]);
    return rows.filter(r => /the video|for approval/i.test(r.t));
  });
  ok('an editor sees the changes asked on their own draft, as theirs', ed.length === 1 && /Changes asked on the video — Reel/.test(ed[0].t) && /Music lower/.test(ed[0].t) && ed[0].mine, JSON.stringify(ed));
  ok('...and not someone else\'s draft waiting', !ed.some(r => /Shenoy/.test(r.t)));
  // Someone else sent the draft for the editor: the changes still reach the cut's editor.
  const ed2 = await page.evaluate(async () => {
    const me = currentUserEmail.split('@')[0];
    window.applyTrackTaskListings([
      { id: 'L3', title: 'Villa, Adyar', propertyCode: 'ADYR0003', stageId: 's4',
        cuts: { yt: { status: 'active', by: me, startedAt: Date.now() - 9000000 } },
        cutReview: { yt: { rounds: [{ link: 'https://drive.google.com/z', at: Date.now() - 7200000, by: 'Swami', decision: 'changes', decidedAt: Date.now() - 3600000, decidedBy: 'Thirumal', reply: 'Brighter' }] } } }]);
    window.applyTrackTaskConfig({ approvers: [{ name: 'Thirumal', email: 'thirumal@threepin.in' }] });
    await new Promise(r => setTimeout(r, 200));
    const rows = [...document.querySelectorAll('#todayView .td-row')].map(r => ({ t: r.textContent.replace(/\s+/g, ' ').trim(), mine: !!r.querySelector('.td-mine') }));
    window.applyTrackTaskConfig({ approvers: [] }); window.applyTrackTaskListings([]);
    return rows.filter(r => /the video|for approval/i.test(r.t));
  });
  ok('...and the editor of the cut sees them when someone else sent the draft', ed2.length === 1 && /Brighter/.test(ed2[0].t) && ed2[0].mine, JSON.stringify(ed2));

  // ── MEETINGS ARE PART OF THE DAY TOO ──
  const mtg = await page.evaluate(() => {
    const secs = [...document.querySelectorAll('.td-sec, section')].map(s => s.textContent);
    const all = document.body.textContent;
    const rows = [...document.querySelectorAll('.td-row')].map(r => r.textContent.replace(/\s+/g, ' ').trim());
    return { has: /Monday pipeline review/.test(all),
      row: rows.find(r => /Monday pipeline review/.test(r)) || '',
      // A site visit must not be listed twice: once from the lead, once from
      // the calendar copy of itself.
      visitOnce: rows.filter(r => /Radhi/.test(r)).length,
      summary: (document.querySelector('.td-sub') || {}).textContent || '' };
  });
  ok('a meeting shows in the day', mtg.has, mtg.row.slice(0, 90));
  ok('...saying where you stand on it', /you are coming/i.test(mtg.row), mtg.row.slice(0, 120));
  ok('...and who else is on it', /Swami/.test(mtg.row), mtg.row.slice(0, 140));
  ok('...counted in the summary line', /meeting/i.test(mtg.summary), mtg.summary);
  ok('a site visit is not listed here at all, not even from its calendar copy (My Day has it)', mtg.visitOnce === 0, String(mtg.visitOnce));

  // ── THE BELL, GROUPED ──
  const bell = await page.evaluate(async () => {
    toggleAlerts();
    await new Promise(r => setTimeout(r, 200));
    const menu = document.getElementById('bellMenu');
    return { groups: [...menu.querySelectorAll('.bell-head')].map(h => h.textContent),
      text: menu.textContent, count: (document.getElementById('bellCount') || {}).textContent };
  });
  ok('the bell groups what it shows', bell.groups.length >= 2, JSON.stringify(bell.groups));
  // The thing somebody else is waiting on comes first.
  ok('...invitations to answer first', /invitation/i.test(bell.groups[0] || ''), JSON.stringify(bell.groups));
  ok('...naming the one not answered', /Budget review/.test(bell.text));
  ok('...then what is on today', bell.groups.some(g => /on today/i.test(g)), JSON.stringify(bell.groups));
  ok('...then the leads', bell.groups.some(g => /lead/i.test(g)), JSON.stringify(bell.groups));
  await page.evaluate(() => closeAlerts());

  // ── VOICE-OVERS TO MAKE (from Shoot & Media, read only) ──
  const vo = await page.evaluate(() => {
    window.applyTrackTaskStages([{ id: 's4', key: 'shoot_done', name: 'Shoot done' }, { id: 's9', key: 'closed', name: 'Sold / Rented' }]);
    window.applyTrackTaskConfig({ voiceBy: 'Thirumal', voiceByEmail: 'thirumal@threepin.in' });
    window.applyTrackTaskListings([
      { id: 'l1', title: '3BHK T Nagar', propertyCode: 'TNAG0003', stageId: 's4', shootDoneAt: Date.now() - 86400000, forPlan: { igReel: true, yt: true }, forVoice: { igReel: 'vo', yt: 'vo' }, forVo: { yt: true }, forVoAsk: { igReel: { at: Date.now() - 3600000, by: 'Rajesh', note: '30 sec' } } },
      { id: 'l4', title: 'Rough cut not ready', stageId: 's4', shootDoneAt: 1, forPlan: { yt: true }, forVoice: { yt: 'vo' } },
      { id: 'l2', title: 'Sold one', stageId: 's9', shootDoneAt: 1, forPlan: { yt: true }, forVoice: { yt: 'vo' } },
      { id: 'l3', title: 'Not shot yet', stageId: 's4x', forPlan: { yt: true }, forVoice: { yt: 'vo' } }
    ]);
    window.renderTodayView();
    const sec = [...document.querySelectorAll('#todayView .td-sec')].find(x => /Voice-overs to make/.test(x.textContent));
    const out = { sec: !!sec, rows: sec ? [...sec.querySelectorAll('.td-row')].map(r => r.textContent.replace(/\s+/g, ' ')) : [],
      mine: sec ? sec.querySelectorAll('.td-row.is-mine').length : 0, href: sec && sec.querySelector('a.td-act') ? sec.querySelector('a.td-act').getAttribute('href') : '',
      sub: document.querySelector('#todayView .td-sub').textContent };
    window.applyTrackTaskConfig({ voiceBy: 'Swami', voiceByEmail: 'swami@threepin.in' });
    window.renderTodayView();
    const sec2 = [...document.querySelectorAll('#todayView .td-sec')].find(x => /Voice-overs to make/.test(x.textContent));
    out.otherMine = sec2 ? sec2.querySelectorAll('.td-row.is-mine').length : -1;
    out.otherSub = document.querySelector('#todayView .td-sub').textContent;
    return out;
  });
  ok('Voice-overs to make: a section in My Tasks', vo.sec);
  ok('...only what the editor asked for: the Reel (YouTube made; not asked, sold and unshot left out), who asked and the note', vo.rows.length === 1 && /Voice-over — Reel/.test(vo.rows[0]) && /3BHK T Nagar/.test(vo.rows[0]) && /asked by Rajesh/.test(vo.rows[0]) && /30 sec/.test(vo.rows[0]), JSON.stringify(vo.rows));
  ok('...marked yours when you make the voice-overs, and counted in your day', vo.mine === 1 && /1 voice-over to make/.test(vo.sub), JSON.stringify(vo));
  ok('...it opens the card on Shoot & Media', vo.href === 'propertytrack.html?listing=l1', vo.href);
  ok('...someone else makes them: still listed, not marked yours, not in your count', vo.otherMine === 0 && !/voice-over/.test(vo.otherSub), JSON.stringify(vo));

  // ── WHEN YOU LAST OPENED IT ──
  // The same late call sits here day after day; the row has to say whether you already looked.
  const seen = await page.evaluate(async () => {
    window.applyTrackTaskConfig({ voiceBy: 'Thirumal', voiceByEmail: 'thirumal@threepin.in' });
    window.renderTodayView();
    const rowOf = t => [...document.querySelectorAll('#todayView details.td-row')].find(r => r.querySelector('summary') && r.querySelector('summary').textContent.includes(t));
    const chip = t => { const r = rowOf(t); const c = r && r.querySelector('summary .td-seen'); return c ? c.textContent.trim() : ''; };
    const out = { meeting: chip('Monday pipeline'), vo: chip('Voice-over') };
    const k = rowOf('Monday pipeline');
    const before = (JSON.parse(localStorage.getItem('pinTodayOpens:thirumal@threepin.in') || '{}')['meeting:m1'] || []).length;
    k.querySelector('summary').click();                       // open: counted
    await new Promise(r => setTimeout(r, 50));
    k.querySelector('summary').click();                       // shut
    k.querySelector('summary').click();                       // open again in the same sitting: not counted again
    await new Promise(r => setTimeout(r, 50));
    const store = JSON.parse(localStorage.getItem('pinTodayOpens:thirumal@threepin.in') || '{}');
    out.added = (store['meeting:m1'] || []).length - before;
    out.needsLogged = Object.keys(store).some(x => x === 'meeting:m3');
    window.renderTodayView();
    const k2 = rowOf('Monday pipeline');
    out.after = chip('Monday pipeline');
    out.field = [...k2.querySelectorAll('.td-f')].map(f => f.textContent.replace(/\s+/g, ' ')).find(t => /You opened it/i.test(t)) || '';
    await new Promise(r => setTimeout(r, 2300));
    out.saved = !!(window.__savedOpens && window.__savedOpens['meeting:m1'] && window.__savedOpens['vo:l1']);
    return out;
  });
  ok('a row you opened two days ago says so before you open it', /2d ago/.test(seen.meeting), seen.meeting);
  ok('...and one opened on another device counts too', /5h ago/.test(seen.vo), seen.vo);
  // While you are still in the same sitting, the chip keeps saying when you looked BEFORE this.
  ok('opening a row records it (the chip still shows the look before this one)', /2d ago/.test(seen.after) && seen.added === 1, JSON.stringify(seen));
  ok('...opening it again in the same sitting counts once', seen.added === 1, seen.added);
  ok('...the open row lists when you looked', /You opened it/i.test(seen.field) && /today/.test(seen.field), seen.field);
  ok('...a meeting drawn already open is not counted as opened', !seen.needsLogged);
  ok('...and the record is kept for your other devices', seen.saved, JSON.stringify(seen));

  await page.screenshot({ path: join(ROOT, 'tests/out/today-' + viewport.width + '.png') });
  await ctx.close();
}
await browser.close();
console.log('');
console.log('─'.repeat(64));
if (errors.length) { console.log(errors.length + ' problem(s):'); errors.forEach(e => console.log('  · ' + e)); process.exit(1); }
console.log('All good.');
