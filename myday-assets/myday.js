// ═══════ MY DAY (myday.html) ═══════
// Everything a person needs to act on today, live:
//   Approvals waiting on me · My requests · Site visits today (with visits other agents booked on my
//   properties) · Follow-ups due and overdue · New enquiries on my properties since my last visit
// and a History tab of requests decided (given and received). An agent's home page; admins can
// switch to any agent's day. Full-access staff see their own.
//
// What it reads, all allowed by firestore.rules: access requests where the person is an approver or
// the asker, visit alerts addressed to them, their leads (three queries, as the CRM's agent mode),
// and, for an agent, their own copy of the properties.
import { $, esc, lc, api, db, auth, isShutdown, whenSignedIn, watchMyView, directory, nameOf, when, ago, untilWords, toast, decideSheet, busy, approvalDefaults, codeLine } from '../shared-assets/agent-client.js';
import { collection, query, where, onSnapshot, orderBy, limit, doc } from "../shared-assets/fs-metered.js";
import { leadViews } from '../shared-assets/lead-views-client.js';
import { canWorkLead, codeKey } from '../shared-assets/agent-access.js';
import { renderMatches, matchCounts } from '../shared-assets/agent-matches.js';
import { openCampaignReply, replyNeedsPerson, campaignReplyMeta, replyCallAt, callAtText, computeAttention, SEVERITY_RANK } from '../crm-assets/leadAttention.js';
import { visKey, assigneesOf, dueBucket } from '../shared-assets/task-model.js';

const me = await whenSignedIn();
const isAdmin = me.role === 'admin';
const isAgent = me.role === 'agent';
window.AppNav.boot({ console: 'myday', select: () => {}, signOut: () => import('../shared-assets/agent-client.js').then(m => m.signOutHere()) });
window.AppNav.setUser(me.email);
window.AppNav.setActive('myday');

let people = [];
let subject = me.email;              // whose day
let unsubs = [];
const S = { asked: new Map(), approve: new Map(), pendingAll: new Map(), leads: new Map(), alerts: [], props: [], subs: [], grants: [], matches: [], listings: null, queue: null };
let reqFilter = 'all';
// What the two rows show below (owner, 30 Nov 2026): 'all', a tile (calls · visits · new · approve ·
// messages) or a chip (overdue · today · replies · stale · fresh · soon · requests · ending · listings
// · buyers · sent). Tapping the one already on goes back to everything.
let view = 'all';
let moreOpen = false;   // the "Not urgent today" group, open or closed (kept across redraws)
// Several approvals at once (owner, 26 Nov 2026): "Select" on Approvals waiting on me, tick, then
// Approve or Reject them together. The ticks survive the page redrawing as new requests come in.
let selMode = false;
const sel = new Set();
// The bar sticks just under the page's own header (its height changes with the screen).
{ const top = document.querySelector('header.top');
  if (top && window.ResizeObserver) new ResizeObserver(() => document.documentElement.style.setProperty('--top-h', top.offsetHeight + 'px')).observe(top); }
let tab = 'today';
let histRange = 7, histKind = 'all';
const SEEN_KEY = () => 'pin.myday.seen.' + subject;
let seenBefore = 0;
let shownAt = 0;          // when this page first had the person's leads on screen

const DAY = 86400000;
const startOfDay = (t = Date.now()) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
const endOfDay = (t = Date.now()) => startOfDay(t) + DAY - 1;
const CLOSED = /won|lost|closed|dead|junk|spam|not.?interested|booked/i;
const leadLink = id => 'crm.html?lead=' + encodeURIComponent(id);

directory().then(p => {
  people = p;
  if (isAdmin) {
    const agents = p.filter(x => x.role === 'agent');
    $('who').innerHTML = `<option value="${esc(me.email)}">Me (${esc(nameOf(p, me.email))})</option>` + agents.map(a => `<option value="${esc(a.email)}">${esc(a.name)} · agent</option>`).join('');
    $('whoSel').hidden = !agents.length;
    const want = lc(new URLSearchParams(location.search).get('who'));
    if (want && agents.some(a => a.email === want)) { $('who').value = want; setSubject(want); }
  }
  render();
});
$('who').addEventListener('change', e => setSubject(e.target.value));
// Team activity: a tap on a row (its Call button above all) is about that row's lead.
(window.__pinActivityResolvers = window.__pinActivityResolvers || []).push(el => {
  const row = el.closest && el.closest('#sections [data-lead]');
  return row ? { ft: 'lead', fi: row.dataset.lead, fn: row.dataset.leadName || '' } : null;
});
// The two rows and "Show everything": tap one to see only its items; tap it again (or Clear all) for all.
['stats', 'chips', 'sections'].forEach(id => $(id).addEventListener('click', e => {
  const b = e.target.closest('button[data-view]'); if (!b) return;
  const next = b.dataset.view;
  // Tapping the tile that is on (directly or through one of its chips) goes back to everything.
  const onTile = b.closest('#stats') && b.getAttribute('aria-pressed') === 'true';
  view = next === 'all' || next === view || onTile ? 'all' : next;
  render();
  if (id === 'sections') $('stats').scrollIntoView({ block: 'nearest' });
}));

$('tabs').addEventListener('click', e => {
  const b = e.target.closest('[data-tab]'); if (!b) return;
  tab = b.dataset.tab;
  document.querySelectorAll('#tabs [data-tab]').forEach(x => x.setAttribute('aria-selected', String(x === b)));
  $('tab-today').hidden = tab !== 'today'; $('tab-history').hidden = tab !== 'history';
  if (window.PinActivity) window.PinActivity.view(tab === 'history' ? 'history' : null, 'History');   // team activity: which tab
  render();
});
$('histRange').addEventListener('click', e => { const b = e.target.closest('[data-r]'); if (!b) return; histRange = Number(b.dataset.r); document.querySelectorAll('#histRange .chip').forEach(x => x.setAttribute('aria-pressed', String(x === b))); render(); });
$('histKind').addEventListener('click', e => { const b = e.target.closest('[data-k]'); if (!b) return; histKind = b.dataset.k; document.querySelectorAll('#histKind .chip').forEach(x => x.setAttribute('aria-pressed', String(x === b))); render(); });

function setSubject(email) {
  subject = lc(email) || me.email;
  try { const u = new URL(location.href); if (subject === me.email) u.searchParams.delete('who'); else u.searchParams.set('who', subject); history.replaceState(null, '', u); } catch (e) { /* fine */ }
  watchAll();
}

function watchAll() {
  unsubs.forEach(u => { try { u(); } catch (e) { /* gone */ } });
  unsubs = [];
  Object.assign(S, { asked: new Map(), approve: new Map(), pendingAll: new Map(), leads: new Map(), alerts: [], props: [], subs: [], subsAll: [], grants: [], names: new Map(), matches: [], listings: null, queue: null, threads: [], tasks: [], ads: [], loaded: {} });
  if (subject === me.email) loadAds();
  // "New since my last visit": what arrived after the last time they LEFT this page (marked on the
  // way out, so a reload or a switch of person does not hide what they have not looked at yet).
  try { seenBefore = Number(localStorage.getItem(SEEN_KEY()) || 0); } catch (e) { seenBefore = 0; }
  const T = me.tenantId;
  const req = collection(db, 'accessRequests');
  const live = (q, key, fn) => unsubs.push(onSnapshot(q, s => { fn(s); S.loaded[key] = true; render(); }, err => { if (isShutdown(err)) return; console.error('My Day ' + key + ':', err); S.loaded[key] = 'error'; render(); }));
  const toMap = (m, s) => { m.clear(); s.docs.forEach(d => m.set(d.id, { ...d.data(), id: d.id })); };
  live(query(req, where('tenantId', '==', T), where('approvers', 'array-contains', subject)), 'approve', s => toMap(S.approve, s));
  live(query(req, where('tenantId', '==', T), where('requesterEmail', '==', subject)), 'asked', s => toMap(S.asked, s));
  if (isAdmin && subject === me.email) live(query(req, where('tenantId', '==', T), where('status', '==', 'pending')), 'pendingAll', s => toMap(S.pendingAll, s));
  live(query(collection(db, 'visitAlerts'), where('tenantId', '==', T), where('to', 'array-contains', subject)), 'alerts', s => { S.alerts = s.docs.map(d => ({ ...d.data(), id: d.id })); });
  // The person's leads: assigned to them, as the secondary agent, or reached through the agent layer.
  // An agent reads exactly those (three queries — all the rules allow). Admins and staff read the
  // packed lead views (a read per ~20 leads, the CRM's own way) and keep that person's: someone who
  // holds hundreds of leads (the default agent) costs ~75 reads here, not hundreds.
  if (isAgent) {
    const leadsCol = collection(db, 'leads');
    const parts = { a: [], b: [], c: [] };
    const mergeLeads = () => { S.leads.clear(); [...parts.a, ...parts.b, ...parts.c].forEach(l => S.leads.set(l.id, l)); };
    [['a', where('assignedAgent', '==', subject)], ['b', where('secondaryAgent', '==', subject)], ['c', where('agentAccess', 'array-contains', subject)]].forEach(([k, w]) =>
      live(query(leadsCol, where('tenantId', '==', T), w), 'leads' + k, s => { parts[k] = s.docs.map(d => ({ ...d.data(), id: d.id })); mergeLeads(); }));
  } else {
    const stop = leadViews(db).watch(T, list => {
      S.leads.clear();
      list.forEach(l => { if (lc(l.assignedAgent) === subject || lc(l.secondaryAgent) === subject || (l.agentAccess || []).map(lc).includes(subject)) S.leads.set(l.id, l); });
      ['leadsa', 'leadsb', 'leadsc'].forEach(k => { S.loaded[k] = true; });
      render();
    }, err => { if (!isShutdown(err)) console.error('My Day leads:', err); });
    unsubs.push(stop);
  }
  // My own day only: chats waiting for my reply, and the tasks the team gave me (both read only for
  // the person signed in — nobody reads another's chats). The 20 newest chats (an unread one is
  // nearly always among them): ~20 reads an open. Tasks: the office has ~10 in all.
  if (subject === me.email) {
    const tq = (plain) => plain ? query(collection(db, 'threads'), where('tenantId', '==', T), where('members', 'array-contains', me.email))
      : query(collection(db, 'threads'), where('tenantId', '==', T), where('members', 'array-contains', me.email), orderBy('lastAt', 'desc'), limit(20));
    const watchThreads = plain => unsubs.push(onSnapshot(tq(plain), s => { S.threads = s.docs.map(d => ({ ...d.data(), id: d.id })).filter(t => !t.foldedInto); S.loaded.threads = true; render(); },
      err => { if (isShutdown(err)) return; if (!plain && err.code === 'failed-precondition') return watchThreads(true); console.error('My Day threads:', err); S.loaded.threads = 'error'; render(); }));
    watchThreads(false);
    const taskQ = isAgent ? query(collection(db, 'tasks'), where('tenantId', '==', T), where('assignees', 'array-contains', me.email))
      : query(collection(db, 'tasks'), where('visibleTo', 'array-contains', visKey(T, me.email)));
    live(taskQ, 'tasks', s => { S.tasks = s.docs.map(d => ({ ...d.data(), id: d.id })).filter(t => assigneesOf(t).includes(lc(me.email))); });
  } else { S.loaded.threads = true; S.loaded.tasks = true; }
  // The pipeline's columns — the attention rules (crm-assets/leadAttention.js) read a lead's stage
  // through them. One document, live.
  if (!S.stagesWatch) { S.stagesWatch = true; onSnapshot(doc(db, 'pipelines', T), snap => { S.stages = (snap.exists() && snap.data().stages) || []; render(); }, err => { if (!isShutdown(err)) console.error('My Day pipeline:', err); S.stages = []; render(); }); }
  // Access shared with them, for "Ending soon".
  live(query(collection(db, 'grants'), where('tenantId', '==', T), where('agentEmail', '==', subject)), 'grants', s => { S.grants = s.docs.map(d => ({ ...d.data(), id: d.id })); });
  // Their properties' codes (for "new enquiries on my properties").
  if (isAgent) {
    const w = watchMyView(me, v => { if (v) {
      S.props = (v.props || []).filter(p => p._access === 'own' || p._access === 'co').map(p => ({ id: p.id, code: p._code, name: p.name, access: p._access }));
      S.names = new Map((v.props || []).flatMap(p => [[String(p._code || '').toLowerCase(), p.name], [String(p.id).toLowerCase(), p.name]]));
      S.propById = new Map((v.props || []).map(p => [String(p.id), p]));
      S.matches = v.matches || [];
      S.loaded.matches = true;
      render();
    } });
    unsubs.push(() => w.stop());
    live(query(collection(db, 'propertySubmissions'), where('tenantId', '==', T), where('byEmail', '==', me.email)), 'subs', s => { S.subs = s.docs.map(d => ({ ...d.data(), id: d.id })); });
    // My listings that need me: sent back by an admin, approved (mark them Live), or waiting.
    loadMine();
  } else {
    if (isAdmin) live(query(collection(db, 'propertySubmissions'), where('tenantId', '==', T), where('status', '==', 'pending')), 'subsAll', s => { S.subsAll = s.docs.map(d => ({ ...d.data(), id: d.id })); });
    if (isAdmin && subject === me.email) loadQueue();
    const pc = collection(db, 'properties');
    const pp = { a: [], b: [] };
    const mergeP = () => { const m = new Map(); [...pp.a, ...pp.b].forEach(p => m.set(p.id, p)); S.props = [...m.values()]; };
    [['a', where('assignedAgent', '==', subject)], ['b', where('secondaryAgents', 'array-contains', subject)]].forEach(([k, w]) =>
      live(query(pc, where('tenantId', '==', T), w), 'props' + k, s => { pp[k] = s.docs.map(d => ({ id: d.id, code: d.data().propertyCode || d.id, name: d.data().name })); mergeP(); }));
  }
}

// Admins: the listings waiting for a decision (an agent sent them for approval). Agents: their own
// listings that need them. Asked when the page opens and again on coming back to it (at most once a
// minute — a few reads each).
function loadQueue() { S.queueAt = Date.now(); api('listing-queue').then(j => { S.queue = j.listings || []; S.videos = j.videos || []; render(); }).catch(() => { S.queue = S.queue || []; S.videos = S.videos || []; }); }
function loadMine() { S.mineAt = Date.now(); api('listings').then(j => { S.listings = j.listings || []; S.stages = j.stages || []; render(); }).catch(() => { S.listings = S.listings || []; }); }
// My Meta ad leads that are due or not yet contacted (api/_meta-leads.js my-day: the sheets are read
// at most every 10 minutes for the whole office; this costs one database read). No access to Meta
// Ads Leads, or the sheets unreadable: none are counted.
async function loadAds() {
  S.adsAt = Date.now();
  try {
    const tok = await auth.currentUser.getIdToken();
    const r = await fetch('/api/meta-leads', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok }, body: JSON.stringify({ action: 'my-day' }) });
    const j = await r.json().catch(() => ({}));
    S.ads = j && j.ok && Array.isArray(j.items) ? j.items : [];
  } catch (e) { S.ads = []; }
  render();
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || subject !== me.email) return;
  if (Date.now() - (S.adsAt || 0) > 10 * 60000) loadAds();
  if (isAdmin && Date.now() - (S.queueAt || 0) > 60000) loadQueue();
  if (isAgent && Date.now() - (S.mineAt || 0) > 60000) loadMine();
});
const isAgentSubject = () => isAgent || (people.find(p => p.email === subject) || {}).role === 'agent';
// A colleague's visit on my property: who, for which client (first name only), when — and the
// property one tap away.
function collabHtml(a) {
  const words = { booked: 'booked a visit', moved: 'moved a visit', cancelled: 'called off a visit', done: 'finished a visit' }[a.kind] || 'booked a visit';
  const href = (isAgent ? 'dashboard.html?property=' : 'property.html?id=') + encodeURIComponent(a.propertyId);
  return `<a class="bd" href="${href}"><b><span class="tag brand">Collaboration visit</span> ${esc(a.propertyTitle)}</b><small>${esc(a.byName)} (agent) ${words} for their client ${esc(a.clientName)}${a.at ? ' · ' + esc(when(a.at)) : ''}</small></a>`;
}

// ── Drawing ──
const allRequests = () => { const m = new Map([...S.pendingAll, ...S.approve, ...S.asked]); return [...m.values()]; };
const canDecide = r => r.status === 'pending' && r.requesterEmail !== me.email && (isAdmin || (r.approvers || []).includes(me.email));
const statusTag = r => (r.status === 'approved' && !liveAccess(r) ? '<span class="tag">Approved</span>' : '') || ({ pending: '<span class="tag wait">Waiting</span>', approved: '<span class="tag green">Approved</span>', rejected: '<span class="tag red">Rejected</span>',
  cancelled: '<span class="tag">Cancelled</span>', expired: '<span class="tag">Expired</span>' }[r.status] || '');
const reqTitle = r => r.kind === 'lead' ? 'A matching buyer' + (r.title ? ' — ' + esc(String(r.title).replace(/^Lead:\s*/, '')) : '’s details') : r.need === 'time' ? 'More time on ' + esc(r.title) : r.need === 'number' ? 'The owner’s number for ' + esc(r.title) : esc(r.title);
// Approved and still running — a hidden owner's number leaves the details shared, so it counts.
const liveAccess = r => r.status === 'approved' && (!r.grantState || r.grantState === 'contact-hidden') && !(r.terms && r.terms.until && r.terms.until < Date.now());
const terms = r => {
  const t = r.terms || {};
  if (r.status !== 'approved') return '';
  if (r.grantState === 'revoked') return 'access taken back' + (r.grantChangedByName ? ' by ' + r.grantChangedByName : '');
  if (r.grantState === 'expired') return 'access ended';
  if (r.grantState === 'contact-hidden') return (t.until ? 'details ' + untilWords(t.until) : 'details with no time limit') + ' · owner’s number hidden';
  if (t.coAgent) return 'now a co-agent';
  return (t.until ? 'details ' + untilWords(t.until) : 'details with no time limit') + (t.contact ? ' · owner’s number ' + (t.contactUntil ? untilWords(t.contactUntil) : 'shared') : '');
};

function requestItem(r, mode) {
  const ic = r.kind === 'lead' ? 'fa-user-lock' : 'fa-building-lock';
  const decider = r.decidedBy === me.email ? 'you' : r.decidedBy === 'system' ? 'the system' : (r.decidedByName || nameOf(people, r.decidedBy));
  const decided = r.status !== 'pending' ? `${statusTag(r)} by ${esc(decider)} ${esc(ago(r.decidedAt))}${terms(r) ? ' · ' + esc(terms(r)) : ''}` : statusTag(r) + ' asked ' + esc(ago(r.createdAt));
  const head = mode === 'approve'
    ? `<b>${esc(r.requesterName)} asks for ${reqTitle(r).replace(/^(More|The|A) /, m => m.toLowerCase())}</b><small>${r.clientName ? 'For their client ' + esc(r.clientName) + ' · ' : ''}${r.kind === 'lead' && r.aboutCode ? 'for their property <span class="code">' + esc(r.aboutCode) + '</span>' + (r.aboutTitle ? ' ' + esc(r.aboutTitle) : '') + ' · ' : ''}${esc(ago(r.createdAt))}${r.visitAt ? ' · visit wanted ' + esc(when(r.visitAt)) : ''}</small>${r.kind === 'lead' ? `<small class="yourlead" data-yourlead="${esc(r.id)}">${esc(yourLead.get(r.id) || '')}</small>` : ''}`
    : `<b>${reqTitle(r)}</b><small>${decided}</small>`;
  const pick = mode === 'approve' && selMode && canDecide(r);
  return `<div class="item${pick && sel.has(r.id) ? ' picked' : ''}">${pick
    ? `<label class="pick"><input type="checkbox" data-pick="${esc(r.id)}"${sel.has(r.id) ? ' checked' : ''} aria-label="Select: ${esc(r.requesterName)} — ${esc(String(r.title || ''))}"></label>`
    : `<div class="ic ${mode === 'approve' ? 'brand' : r.status === 'approved' ? 'green' : r.status === 'rejected' ? 'red' : ''}"><i class="fa-solid ${ic}"></i></div>`}
    <div class="bd">${head}${codeLine(r, me.role, { link: r.requesterEmail !== me.email })}${r.reason && mode === 'approve' ? `<div class="q">“${esc(r.reason)}”</div>` : ''}${r.note && r.status !== 'pending' ? `<div class="q">${esc(r.note)}</div>` : ''}
      <div class="acts">
        ${canDecide(r) ? `<button type="button" class="btn sm primary" data-quick="${esc(r.id)}" aria-describedby="qa-${esc(r.id)}"${QD ? '' : ' disabled'}><i class="fa-solid fa-check" aria-hidden="true"></i> Approve</button><button type="button" class="btn sm" data-reject="${esc(r.id)}">Reject</button><button type="button" class="btn sm quiet" data-decide="${esc(r.id)}">More options</button>` : ''}
        ${r.threadId ? `<a class="btn sm" href="messages.html?t=${encodeURIComponent(r.threadId)}&r=${encodeURIComponent(r.id)}"><i class="fa-regular fa-comments"></i> Message</a>` : ''}
        ${r.status === 'pending' && r.requesterEmail === me.email ? `<button type="button" class="btn sm danger" data-cancel="${esc(r.id)}">Cancel</button>` : ''}
        ${liveAccess(r) && r.kind === 'property' && r.requesterEmail === me.email ? `<a class="btn sm" href="dashboard.html?property=${encodeURIComponent(r.targetId)}">Open property</a>` : ''}
        ${liveAccess(r) && r.grantId && r.decidedBy === me.email && r.requesterEmail !== me.email ? `${r.terms && r.terms.contact ? `<button type="button" class="btn sm" data-hide="${esc(r.grantId)}">Hide number</button>` : ''}<button type="button" class="btn sm danger" data-end="${esc(r.grantId)}">End access</button>` : ''}
      </div>
      ${canDecide(r) ? `<p class="qa-terms" id="qa-${esc(r.id)}">${esc(quickTerms(r))}</p>
      <div class="rj" data-rj="${esc(r.id)}" hidden><label for="rj-${esc(r.id)}">Why (they see this)</label><textarea id="rj-${esc(r.id)}" maxlength="500" rows="2" placeholder="e.g. The owner has given this to us exclusively for now"></textarea><p class="rj-err" role="alert"></p>
        <div class="acts"><button type="button" class="btn sm danger" data-rjsend="${esc(r.id)}">Send rejection</button><button type="button" class="btn sm quiet" data-rjback="${esc(r.id)}">Not now</button></div></div>` : ''}
      ${r.kind === 'lead' && r.requesterEmail === me.email && liveAccess(r) && leadOfRequest(r) ? `<div class="acts"><a class="btn sm primary" href="${leadLink(leadOfRequest(r))}">Open in Leads</a></div>` : ''}
      </div></div>`;
}
// The lead an approved lead request opened (the grant carries it; the request never does).
const leadOfRequest = r => { const g = S.grants.find(x => x.kind === 'lead' && x.requestId === r.id && x.active); return g ? g.targetId : null; };
// What one tap on Approve gives: the admin's defaults (team.html → What agents see → Approvals).
let QD = null;
approvalDefaults(me).then(d => { QD = d || {}; render(); });
function quickBody(r) {
  if (!QD) throw new Error('Still loading the approval settings — try again in a moment');
  const d = QD, need = r.need || 'details';
  const body = { id: r.id, decision: 'approve' };
  // One tap never hands out access with no end: 7 days unless the admin set another default.
  if (need !== 'number') body.days = Number(d.days) > 0 ? Number(d.days) : 7;
  if (r.kind === 'property' && (need === 'number' || (need === 'details' && d.shareContact))) { body.shareContact = true; body.hours = Number(d.hours || 24); }
  return body;
}
function quickTerms(r) {
  if (!QD) return 'Loading what Approve gives…';
  const b = quickBody(r);
  const parts = [];
  if ((r.need || 'details') !== 'number') parts.push(b.days ? `details for ${b.days} day${b.days === 1 ? '' : 's'}` : 'details with no time limit');
  if (b.shareContact) parts.push(`owner’s number for ${b.hours >= 48 ? Math.round(b.hours / 24) + ' days' : b.hours + ' hours'}`);
  else if (r.kind === 'property') parts.push('without the owner’s number');
  return 'Approve gives ' + parts.join(', ') + '. More options to change it.';
}

// The bar over the list while selecting: select all, how many, Approve / Reject them together.
// Approve gives each one exactly what its own Approve button gives (its line under it says what).
function bulkBar(list) {
  const n = sel.size, all = list.length && list.every(r => sel.has(r.id));
  const same = new Set(list.filter(r => sel.has(r.id)).map(quickTerms)).size <= 1;
  const terms = n ? (same ? quickTerms(list.find(r => sel.has(r.id))).replace(/\. More options.*$/, '') + ' — each.' : 'Each gets what its own Approve gives (written under it).') : 'Tick the requests to decide together.';
  return `<div class="bulk" role="region" aria-label="Decide several">
    <label class="bulk-all"><input type="checkbox" data-pickall${all ? ' checked' : ''}> ${n ? `<b>${n} selected</b>` : 'Select all ' + list.length}</label>
    <div class="acts">
      <button type="button" class="btn sm primary" data-bulkok${n ? '' : ' disabled'}${QD ? '' : ' disabled'}><i class="fa-solid fa-check-double" aria-hidden="true"></i> Approve${n ? ' ' + n : ''}</button>
      <button type="button" class="btn sm" data-bulkrj${n ? '' : ' disabled'}>Reject${n ? ' ' + n : ''}</button>
    </div>
    <p class="qa-terms">${esc(terms)}</p>
    <div class="rj" data-rj="__bulk" hidden><label for="rj-__bulk">Why (each of them sees this)</label><textarea id="rj-__bulk" maxlength="500" rows="2" placeholder="e.g. The owner has given these to us exclusively for now"></textarea><p class="rj-err" role="alert"></p>
      <div class="acts"><button type="button" class="btn sm danger" data-bulkrjsend>Send rejection to ${n}</button><button type="button" class="btn sm quiet" data-rjback="__bulk">Not now</button></div></div>
  </div>`;
}
function bulkDone(r, verb) {
  const failed = (r.results || []).filter(x => !x.ok);
  (r.results || []).filter(x => x.ok).forEach(x => sel.delete(x.id));
  toast(`${verb} ${r.done}` + (failed.length ? ` · ${failed.length} not: ${failed[0].error}` : ' — they’ve been told'));
  if (!sel.size) selMode = false;
  render();
}

// The lead's own agent (and admins) may see WHICH of their clients a buyer request is about
// (requestPrivate; never the asker). Read once per request.
const yourLead = new Map();
function fillYourLeads(reqs) {
  reqs.filter(r => r.kind === 'lead' && canDecide(r) && !yourLead.has(r.id)).forEach(r => {
    yourLead.set(r.id, '');
    import("../shared-assets/fs-metered.js").then(fs => fs.getDoc(fs.doc(db, 'requestPrivate', r.id))).then(snap => {
      const n = snap.exists() ? snap.data().leadName : '';
      if (!n) return;
      const words = (isAdmin ? 'The client: ' : 'Your client: ') + n;
      yourLead.set(r.id, words);
      const el = document.querySelector(`[data-yourlead="${CSS.escape(r.id)}"]`); if (el) el.textContent = words;
    }).catch(() => {});
  });
}
function section(title, n, body, { hot = false, more = '' } = {}) {
  return `<div class="sec-h">${title} <span class="n${hot && n ? ' hot' : ''}">${n}</span>${more}</div><div class="card">${body}</div>`;
}
const empty = (icon, text) => `<div class="empty"><i class="${icon}"></i>${text}</div>`;
const loading = () => '<div class="sk"></div>';

// A reason half-typed (Reject, Send back) is never wiped by a redraw: every open box, its text and the
// cursor are carried over to the fresh page (the buyers list is carried over whole, below).
function keepOpenBoxes() {
  const open = [...document.querySelectorAll('#sections [data-rj]:not([hidden]), #sections [data-lrj]:not([hidden])')]
    .map(b => ({ sel: b.hasAttribute('data-rj') ? `[data-rj="${CSS.escape(b.dataset.rj)}"]` : `[data-lrj="${CSS.escape(b.dataset.lrj)}"]`, text: (b.querySelector('textarea') || {}).value || '' }));
  const a = document.activeElement;
  const focus = a && a.id && a.closest && a.closest('#sections') ? { id: a.id, start: a.selectionStart, end: a.selectionEnd } : null;
  return () => {
    open.forEach(o => { const b = document.querySelector('#sections ' + o.sel); if (!b) return; b.hidden = false; const t = b.querySelector('textarea'); if (t) t.value = o.text; });
    if (focus) { const el = document.getElementById(focus.id); if (el) { el.focus({ preventScroll: true }); try { if (focus.start != null) el.setSelectionRange(focus.start, focus.end); } catch (e) { /* not a text box */ } } }
  };
}
function render() {
  if (!S.loaded) return;
  const restoreBoxes = keepOpenBoxes();
  const now = Date.now(), sod = startOfDay(now), eod = endOfDay(now);
  const reqs = allRequests();
  const toDecide = reqs.filter(canDecide).sort((a, b) => a.createdAt - b.createdAt);
  // Waiting, and everything decided in the last week (a rejection read on Monday is still there on Friday).
  const mineAll = reqs.filter(r => r.requesterEmail === subject && (r.status === 'pending' || (r.decidedAt || 0) >= now - 7 * DAY)).sort((a, b) => (b.status === 'pending') - (a.status === 'pending') || b.createdAt - a.createdAt);
  const reqKey = r => r.status === 'pending' ? 'pending' : r.status === 'approved' && liveAccess(r) ? 'approved' : r.status === 'rejected' ? 'rejected' : 'ended';
  const reqCounts = mineAll.reduce((c, r) => { c[reqKey(r)] = (c[reqKey(r)] || 0) + 1; return c; }, {});
  if (reqFilter !== 'all' && (!reqCounts[reqFilter] || mineAll.length <= 2)) reqFilter = 'all';
  const mine = mineAll.filter(r => reqFilter === 'all' || reqKey(r) === reqFilter);
  const leads = [...S.leads.values()];
  const workable = leads.filter(l => !isAgentSubject() || canWorkLead(l, subject));
  // A visit row (moved here from Daily task, 30 Nov 2026): when, which property (code and name), by
  // phone or on site, who is going and whether each has said yes — and the client one tap away.
  const ANSWER = { accepted: 'accepted', declined: 'can’t make it', tentative: 'maybe', needsAction: 'not accepted yet' };
  const visitHtml = l => {
    const code = l.siteVisitProperty ? String(l.siteVisitProperty) : '';
    const title = code ? (S.names.get(code.toLowerCase()) || '') : '';
    const going = (Array.isArray(l.siteVisitAgents) ? l.siteVisitAgents : []).map(e => {
      const r = (Array.isArray(l.siteVisitReplies) ? l.siteVisitReplies : []).find(x => lc(x.email) === lc(e));
      const st = (r && r.status) || 'needsAction';
      return `<span class="tag${st === 'accepted' ? ' green' : st === 'declined' ? ' red' : ' wait'}">${esc(lc(e) === lc(me.email) ? 'You' : nameOf(people, e).split(' ')[0])}: ${esc(ANSWER[st] || st)}</span>`;
    });
    return `<a class="bd" href="${leadLink(l.id)}"><b>${esc(l.name || 'Client')}</b><small>${esc(when(l.siteVisitAt))} · ${l.siteVisitMode === 'remote' ? 'coordinate by phone' : 'site visit'}${code ? ' · <span class="code">' + esc(code) + '</span>' + (title ? ' ' + esc(title) : '') : ''}${l.siteVisitStatus === 'done' ? ' · done' : ''}</small>`
      + `<small class="going">${l.siteVisitAt < Date.now() && l.siteVisitStatus !== 'done' ? '<span class="tag wait">Time passed — say how it went</span> ' : ''}${going.length ? going.join(' ') : '<span class="tag red">Nobody assigned yet</span>'}</small></a>`
      + (l.siteVisitAt < Date.now() && l.siteVisitStatus !== 'done' ? `<a class="btn sm primary callbtn" href="${leadLink(l.id)}" aria-label="Update the visit with ${esc(l.name || 'the client')}">Update</a>` : '')
      + (l.phone && l.siteVisitStatus !== 'done' && l.siteVisitAt >= Date.now() ? `<a class="btn sm callbtn" href="tel:${esc(String(l.phone).replace(/[^0-9+]/g, ''))}" aria-label="Call ${esc(l.name || 'the client')}"><i class="fa-solid fa-phone" aria-hidden="true"></i> Call</a>` : '');
  };
  const visits = workable.filter(l => l.siteVisitAt >= sod && l.siteVisitAt <= eod && l.siteVisitStatus !== 'cancelled')
    .map(l => ({ at: l.siteVisitAt, html: visitHtml(l), ic: 'blue', done: l.siteVisitStatus === 'done', lead: l }));
  // A colleague's visit on my property counts when the visit itself is today (moved or called off
  // ones show what happened to it).
  const alerts = S.alerts.filter(a => a.at >= sod && a.at <= eod).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const seenAlert = new Set();
  alerts.forEach(a => {
    const key = a.propertyId + '|' + a.byEmail + '|' + a.clientName;
    if (seenAlert.has(key)) return; seenAlert.add(key);
    visits.push({ at: a.at || a.createdAt, ic: a.kind === 'cancelled' ? 'red' : 'brand', html: collabHtml(a), done: a.kind === 'done' || a.kind === 'cancelled' });
  });
  visits.sort((a, b) => (a.at || 0) - (b.at || 0));
  // Coming up (the next 30 days): visits of mine, and colleagues' visits on my properties — a visit
  // booked for tomorrow is seen today, not tomorrow morning.
  const soon = [
    ...workable.filter(l => l.siteVisitAt > eod && l.siteVisitAt <= eod + 30 * DAY && l.siteVisitStatus !== 'cancelled')
      .map(l => ({ at: l.siteVisitAt, ic: 'blue', html: `<a class="bd" href="${leadLink(l.id)}"><b>${esc(l.name || 'Client')}</b><small>${esc(when(l.siteVisitAt))}${l.siteVisitProperty ? ' · ' + esc(S.names.get(String(l.siteVisitProperty).toLowerCase()) || l.siteVisitProperty) : ''}</small></a>` })),
    ...S.alerts.filter(a => a.at > eod && a.at <= eod + 30 * DAY && a.kind !== 'cancelled').map(a => ({ at: a.at, ic: 'brand', html: collabHtml(a) })),
  ].sort((a, b) => a.at - b.at);
  // ── The clients and deals waiting on me (owner, 30 Nov 2026: My Day is client work; the team's
  // tasks, meetings and @asks are My Tasks). Every item has ONE row here, never two. ──
  const closed = l => CLOSED.test(String(l.stageId || ''));
  // A lead with a visit today is that visit's row, not also a call.
  const visitIds = new Set(workable.filter(l => l.siteVisitAt >= sod && l.siteVisitAt <= eod && l.siteVisitStatus !== 'cancelled').map(l => l.id));
  // Campaign replies that need a person (leadAttention.js — the bell's and the board's own rule).
  // A reply that names a time ("after 6") waits below the rest until then.
  const replies = workable.filter(l => !closed(l) && replyNeedsPerson(l)).map(l => { const r = openCampaignReply(l); return { l, r, meta: campaignReplyMeta(r.action, {}) }; })
    .filter(x => !x.meta.silent).sort((a, b) => (!!replyCallAt(a.r, now) - !!replyCallAt(b.r, now)) || (b.r.at - a.r.at));
  const replyIds = new Set(replies.map(x => x.l.id));
  // Calls due: only leads the person works (not ones they can merely read). Overdue as the CRM counts
  // it: past its time, not past midnight. The follow-up a campaign reply set is that reply's row.
  const follow = workable.filter(l => l.followUpAt && l.followUpAt <= eod + DAY && l.followUpAt >= sod - 30 * DAY && !closed(l) && !visitIds.has(l.id) && !(l.followUpBy === 'campaign' && replyIds.has(l.id))).sort((a, b) => a.followUpAt - b.followUpAt);
  // Meta ad leads waiting on me (the ad sheets, worked out on the server — api/_meta-leads.js my-day):
  // a follow-up due today or overdue is a call, one nobody has contacted is a new lead. Someone who is
  // already one of my CRM leads is that lead's row, not a second one (matched by phone).
  const myPhones = new Set(workable.map(l => String(l.phone || '').replace(/\D/g, '').slice(-10)).filter(x => x.length === 10));
  const ads = (subject === me.email ? S.ads || [] : []).filter(x => !myPhones.has(String(x.pk || x.ph || '').replace(/\D/g, '').slice(-10)));
  const adLead = x => ({ id: 'ad:' + x.k, _ad: true, name: x.n || 'Meta ad lead', phone: x.ph });
  const adWhat = x => 'Meta ad lead' + (x.c ? ' · ' + x.c : '');
  ads.filter(x => x.kind === 'due').forEach(x => follow.push({ ...adLead(x), followUpAt: x.at || (x.st === 'overdue' ? sod - 1 : eod - 1), followUpNote: adWhat(x) }));
  follow.sort((a, b) => a.followUpAt - b.followUpAt);
  // ── What needs me, and in what order (owner, 30 Nov 2026) ──
  // "Today, yesterday and tomorrow are important — I cannot miss my current clients … first focus on
  // whom I should do immediately, so there are no future backlogs", then "make it 30: overall, which
  // needs attention, escalations, site visits pending, who expects a call from us, send more details,
  // etc.; the last will be old leads which are overdue and worth a call".
  // When (by the follow-up date):
  //   y   missed yesterday — about to turn into backlog      t   due today
  //   n   no date due, but it needs a person now (the CRM's attention rules, last 30 days)
  //   tm  due tomorrow — one line, to get ahead               old overdue 2–30 days — the backlog, last
  // What (the group, in the owner's order):
  //   1 escalations  2 site visits pending  3 expecting our call  4 send more details  5 everything else
  const winOf = at => at < sod - DAY ? 'old' : at < sod ? 'y' : at <= eod ? 't' : 'tm';
  // Needs a person: the rule book the bell and the board use (crm-assets/leadAttention.js) — only the
  // reasons the owner named (escalations, visits, a call they expect, details owed, deals going quiet),
  // each dated, none older than 30 days. Not the follow-up itself (its date places it), not a campaign
  // reply (its own row). A reason from yesterday or today is DO NOW; an older one is backlog — on live
  // data (30 Nov) the office's default login had 832 reasons, most weeks old: counted all as "now",
  // nothing would be.
  const ESC = new Set(['escalated', 'flagged', 'waiting_for_team', 'window_closing', 'promise_overdue', 'visit_declined', 'signal:needs_human']);
  const VISITK = new Set(['visit_outcome', 'visit_unscheduled', 'signal:site_visit']);
  const KEEP = new Set([...ESC, ...VISITK, 'team_owes', 'details_owed', 'feedback_due', 'negotiation_stalled', 'sourcing_stale', 'hold_due',
    'signal:wants_contact', 'signal:details_request', 'signal:ready_to_close', 'signal:team_promise']);
  const attOf = new Map(), freshAtt = new Set();
  if (S.stages) workable.forEach(l => {
    if (closed(l) || visitIds.has(l.id) || replyIds.has(l.id)) return;
    let list = [];
    try { list = computeAttention(l, { now, stages: S.stages }); } catch (e) { list = []; }
    list = list.filter(a => !a.info && KEEP.has(a.key) && a.at != null && a.at >= sod - 30 * DAY);
    if (!list.length) return;
    attOf.set(l.id, list);
    if (list.some(a => a.at >= sod - DAY)) freshAtt.add(l.id);
  });
  const CALLBACK = /\b(?:call\s*(?:me\s*)?back|get\s*back|call\s*me|callback|ring\s*back|contact\s*(?:me|him|her|them)|asked\s*(?:to|for\s*a)\s*call|wants?\s*a\s*call)\b/i;
  const groupOf = l => {
    if (l._ad) return 3;
    const att = attOf.get(l.id) || [];
    const has = set => att.some(a => set.has(a.key));
    const st = String(l.stageId || '').toLowerCase();
    if (has(ESC)) return 1;
    if (has(VISITK) || /visit_pending|site_visit|visit[\s_-]*plan/.test(st) || (l.siteVisitAt > now && l.siteVisitStatus !== 'cancelled' && l.siteVisitStatus !== 'done')) return 2;
    if (att.some(a => a.key === 'team_owes') || l.followUpBy === 'campaign' || CALLBACK.test(String(l.followUpNote || '') + ' ' + String((l.lastNote || {}).text || '') + ' ' + (l.tt && typeof l.tt.latestAsk === 'string' ? l.tt.latestAsk : ''))) return 3;
    if (att.some(a => a.key === 'details_owed') || /send_details|send[\s_-]*more|more[\s_-]*details/.test(st)) return 4;
    return 5;
  };
  const GROUPS = { 1: 'Escalations — needs a person now', 2: 'Site visits — confirm, fix a time, record it', 3: 'Expecting our call', 4: 'Send more details', 5: 'Other follow-ups and check-ins' };
  // One row per lead: by its follow-up date — but anything that needs a person is done now, whatever
  // the date says (an escalated lead with a follow-up next week is not next week's).
  const followIds = new Set(follow.map(l => l.id));
  const items = [
    ...follow.map(l => { const w0 = winOf(l.followUpAt); return { l, g: groupOf(l), w: freshAtt.has(l.id) && (w0 === 'tm' || w0 === 'old') ? 'n' : w0, at: l.followUpAt }; }),
    ...workable.filter(l => attOf.has(l.id) && !followIds.has(l.id)).map(l => ({ l, g: groupOf(l), w: freshAtt.has(l.id) ? 'n' : 'old', at: attOf.get(l.id)[0].at || now })),
  ];
  const rItems = replies.map(x => ({ ...x, reply: true, g: 3, w: 't', at: replyCallAt(x.r, now) || x.r.at }));
  const nWin = w => items.filter(i => i.w === w).length;
  const nY = nWin('y'), nT = nWin('t'), nN = nWin('n'), nTm = nWin('tm'), nOld = nWin('old');
  const overdue = nY;   // what makes the Calls tile red: yesterday's misses
  // New leads to contact: still in New, nobody on the team has done anything with them yet (the
  // dashboard's rule — an assignment or the bot moving them does not count as a call), in the last
  // 30 days (owner: "make it 30"). Older ones are the Leads board's backlog.
  const callIds = new Set(items.map(i => i.l.id));
  const untouched = l => l.lastActionType ? l.lastActionType === 'created' : (l.updatedAt || 0) <= (l.createdAt || 0);
  const newLeads = workable.filter(l => /^new$/i.test(String(l.stageId || '')) && untouched(l) && (l.createdAt || 0) >= now - 30 * DAY
    && !callIds.has(l.id) && !visitIds.has(l.id) && !replyIds.has(l.id));
  ads.filter(x => x.kind === 'new').forEach(x => newLeads.push({ ...adLead(x), createdAt: x.at || now, propertyInterest: adWhat(x) }));
  newLeads.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  const stale = newLeads.filter(l => (l.createdAt || 0) < now - DAY).length;
  const codes = new Set(S.props.flatMap(p => [codeKey(p.code), codeKey(p.id)]).filter(Boolean));
  // Every enquiry on my properties — including ones the default agent holds (read-only to me).
  // (One that is already a "new lead to contact" is listed there, not twice.)
  const newIds = new Set(newLeads.map(l => l.id));
  const fresh = leads.filter(l => !newIds.has(l.id) && (l.createdAt || 0) > (seenBefore || now - 3 * DAY) && (l.propertyCodes || []).some(c => codes.has(codeKey(c)))).sort((a, b) => b.createdAt - a.createdAt);
  // Chats waiting for my reply (Messages' own rule: the last line is newer than my read mark, not mine).
  const myKey = String(me.email).toLowerCase().replace(/[^a-z0-9]/g, '_');
  const unread = S.threads.filter(t => t.lastAt && t.lastBy !== me.email && (t.members || []).includes(me.email) && t.lastAt > Number((t.reads || {})[myKey] || 0)).sort((a, b) => b.lastAt - a.lastAt);
  // The team's work for me today (My Tasks has the list): open tasks late or due today.
  const tasksToday = S.tasks.filter(t => ['overdue', 'today'].includes(dueBucket(t, now)));
  const tasksLate = tasksToday.filter(t => dueBucket(t, now) === 'overdue').length;

  // Full-access staff are never asked to approve and never need to ask: those two sections are for
  // agents and admins.
  const asksAndApproves = isAgent || isAdmin || isAgentSubject() || toDecide.length > 0 || mine.length > 0;
  const own = subject === me.email;
  const h = new Date().getHours();
  const name = nameOf(people, subject).split(' ')[0];
  $('hello').innerHTML = `<b>${own ? (h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening') + (name ? ', ' + esc(name) : '') : esc(nameOf(people, subject)) + '’s day'}</b><small>${new Date().toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })} · waiting on ${own ? 'you' : 'them'}</small>`;
  const ld = k => S.loaded[k];
  const leadsLoaded = ld('leadsa') && ld('leadsb') && ld('leadsc');
  if (leadsLoaded && !shownAt) shownAt = Date.now();
  // Approvals: requests, plus (an admin's own day) listings and properties agents sent.
  const listingQ = isAdmin && own && S.queue ? S.queue : [];
  const propsAdded = isAdmin && own ? S.subsAll : [];
  // Video drafts waiting for my approval (Shoot & Media — owner, 15 Dec 2026: top of the day).
  const videosQ = isAdmin && own && S.videos ? S.videos : [];
  const approveN = toDecide.length + listingQ.length + propsAdded.length + videosQ.length;
  const oldestAsk = [...toDecide.map(r => r.createdAt), ...listingQ.map(x => x.sentAt), ...propsAdded.map(x => x.createdAt), ...videosQ.map(v => v.at)].filter(Boolean).sort((a, b) => a - b)[0];
  const ending = asksAndApproves ? S.grants.filter(g => g.active && g.expiresAt && g.expiresAt > now && g.expiresAt < now + 2 * DAY).sort((a, b) => a.expiresAt - b.expiresAt) : [];
  const myListings = isAgent && own && S.listings ? S.listings.filter(x => !x.virtual && (x.stageKey === 'for_approval' || x.stageKey === 'approved' || (x.approval && x.approval.decision === 'returned' && x.stageKey === 'details'))) : [];
  const subs = S.subs.filter(s => s.status === 'pending' || (s.decidedAt || 0) >= now - 3 * DAY);
  const nextVisit = visits.find(v => v.at >= now && !v.done);
  // A visit whose time has passed with no outcome logged is work: say how it went (advisor, 30 Nov).
  const toUpdate = visits.filter(v => v.lead && v.at < now && !v.done).length;

  // ── Row 1: the counts, in the order money is at risk (owner + advisor, 30 Nov 2026). A count only
  // once its data is in (a 0 that later turns into 3 is a small lie); a 0 is greyed, so the eye goes
  // to what is waiting. Each tile's small line adds up to its number. ──
  // Which tile a chip belongs to: with a tile on, row 2 is that tile's own slices.
  const PARENT = { yday: 'calls', today: 'calls', attn: 'calls', tmrw: 'calls', older: 'calls', replies: 'calls', stale: 'new', newtoday: 'new', soon: 'visits', reqs: 'approve', listq: 'approve' };
  const tileOn = PARENT[view] || view;
  const short = t => { const m = Math.max(1, Math.round((now - t) / 60000)); return m < 60 ? m + ' min' : m < 1440 ? Math.round(m / 60) + ' h' : Math.round(m / 1440) + ' d'; };
  const T = (key, n, label, sub, ready, cls = '') => `<button type="button" class="tile ${cls}${ready && !n ? ' zero' : ''}" data-view="${key}" aria-pressed="${tileOn === key}"><b>${ready ? n : '–'}</b><span class="l">${label}</span><small>${ready ? sub : 'Loading…'}</small></button>`;
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
  const doNow = nY + nT + nN + replies.length;
  const tiles = [
    T('calls', doNow, 'Calls due', [nY ? nY + ' yesterday' : '', nT ? nT + ' today' : '', nN ? nN + ' urgent' : '', replies.length ? plural(replies.length, 'reply', 'replies') : ''].filter(Boolean).join(' · ') || (nTm ? nTm + ' tomorrow' : 'none due'), leadsLoaded, nY ? 'hot' : ''),
    T('new', newLeads.length, 'New leads to contact', stale ? `${stale} over a day` : newLeads.length ? 'all from today' : 'all contacted', leadsLoaded, stale ? 'warn' : ''),
    T('visits', visits.length, 'Site visits today', [toUpdate ? toUpdate + ' to update' : '', nextVisit ? 'next ' + esc(new Date(nextVisit.at).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }).replace(':00', '')) : ''].filter(Boolean).join(' · ') || (visits.length ? 'all done' : soon.length ? `${soon.length} in 30 days` : 'none booked'), leadsLoaded, toUpdate ? 'warn' : ''),
    asksAndApproves ? T('approve', approveN, 'Approvals waiting', oldestAsk ? 'oldest ' + short(oldestAsk) : 'nothing waiting', !!ld('approve'), approveN ? 'warn' : '') : '',
    own ? T('messages', unread.length, 'Messages to answer', unread.length ? 'from ' + plural(new Set(unread.map(t => t.lastBy)).size, 'person', 'people') : 'all read', ld('threads') === true || ld('threads') === 'error') : '',
    // The bridge to My Tasks: the team's work, counted here but listed there (a link, not a filter).
    own ? `<a class="tile team" href="crm.html?nav=today"><b>${ld('tasks') ? tasksToday.length : '–'}</b><span class="l">My Tasks →</span><small>${!ld('tasks') ? 'Loading…' : tasksLate ? tasksLate + ' late' : 'from the team'}</small></a>` : '',
  ].join('');

  // ── Row 2: under All, only the slices that are on me; with a tile on, that tile's own slices (its
  // first chip is the whole tile). A chip shows only while it has something (or while it is on). ──
  const allN = doNow + visits.length + newLeads.length + (asksAndApproves ? approveN : 0) + (own ? unread.length : 0);
  const CHIPS = {
    all: [['all', 'All', allN], ['yday', 'Missed yesterday', nY], ['attn', 'Needs attention', nN], ['replies', 'Campaign replies', replies.length], ['stale', 'Not contacted 1 day+', stale], ['tmrw', 'Due tomorrow', nTm], ['older', 'Older overdue', nOld]],
    calls: [['calls', 'Do now', doNow], ['yday', 'Yesterday', nY], ['today', 'Today', nT], ['attn', 'Needs attention', nN], ['replies', 'Campaign replies', replies.length], ['tmrw', 'Tomorrow', nTm], ['older', 'Older overdue', nOld]],
    new: [['new', 'All new', newLeads.length], ['stale', 'Waiting 1 day+', stale], ['newtoday', 'Came in today', newLeads.length - stale]],
    visits: [['visits', 'Today', visits.length], ['soon', 'Next 30 days', soon.length]],
    approve: [['approve', 'All', approveN], ...(toDecide.length && listingQ.length + propsAdded.length ? [['reqs', 'Access requests', toDecide.length], ['listq', 'New listings', listingQ.length + propsAdded.length]] : [])],
    messages: [['messages', 'All', unread.length]],
  }[tileOn] || [];
  const chips = `<div class="mx-chips" role="group" aria-label="Narrow it down">`
    + CHIPS.filter(([k, , n], i) => i === 0 || n > 0 || view === k).map(([k, l, n]) => `<button type="button" class="mx-chip" data-view="${k}" aria-pressed="${view === k}">${l} <span>${leadsLoaded ? n : '–'}</span></button>`).join('')
    + (view !== 'all' ? '<button type="button" class="mx-chip clear" data-view="all"><span aria-hidden="true">✕</span> Show everything</button>' : '') + '</div>';
  // Keep the focus on the tile or chip just tapped (the rows are drawn again).
  const focusView = document.activeElement && document.activeElement.closest && document.activeElement.closest('#stats, #chips') ? document.activeElement.dataset.view : null;
  $('stats').innerHTML = tiles;
  $('chips').innerHTML = chips;
  if (focusView) { const el = document.querySelector(`#chips [data-view="${CSS.escape(focusView)}"], #stats [data-view="${CSS.escape(focusView)}"]`); if (el) el.focus({ preventScroll: true }); }

  // ── The list below: one block per kind of work, most urgent first. A tile or chip shows only its own. ──
  const B = [];   // [id, views that show it (besides 'all'), html]
  // A Meta ad lead's row opens the Meta Ads page (it lives in the ad sheet, not the CRM).
  const leadRow = (l, ic, icon, line, call) => `<div class="item"${l._ad ? ' data-ad="1"' : ` data-lead="${esc(l.id)}" data-lead-name="${esc(l.name || '')}"`}><div class="ic ${ic}"><i class="${l._ad ? 'fa-brands fa-meta' : icon}" aria-hidden="true"></i></div><a class="bd" href="${l._ad ? '/ads' : leadLink(l.id)}"><b>${esc(l.name || 'Lead')}</b><small>${line}</small></a>${call && l.phone ? `<a class="btn sm callbtn" href="tel:${esc(String(l.phone).replace(/[^0-9+]/g, ''))}" aria-label="Call ${esc(l.name || 'the lead')}"><i class="fa-solid fa-phone" aria-hidden="true"></i> Call</a>` : ''}</div>`;
  // Calls due, in the order a broker works them (owner, 30 Nov 2026 — "follow-up calls priority: site
  // visits planned > send more details > others who asked to get back or to contact > and others"):
  //   1 a site visit is planned — confirm it (closest to money)
  //   2 waiting on us for more details
  //   3 asked us to call back / get in touch: campaign replies, "call me back" in the note, ad leads due
  //   4 every other follow-up
  // Late before on time inside each group, then by time. Campaign replies are rows of group 3, not a
  // list of their own — one list, worked top to bottom. A chip narrows it (yesterday, today, tomorrow…).
  const WRANK = { y: 0, n: 1, t: 2 };
  const byPriority = (a, b) => (a.g - b.g) || ((WRANK[a.w] ?? 3) - (WRANK[b.w] ?? 3)) || ((a.at || 0) - (b.at || 0));
  const pick = { calls: ['y', 't', 'n', 'r'], all: ['y', 't', 'n', 'r'], yday: ['y'], today: ['t', 'r'], attn: ['n'], tmrw: ['tm'], older: ['old'], replies: ['r'] }[view] || ['y', 't', 'n', 'r'];
  const nowItems = [...items.filter(i => pick.includes(i.w) && ['y', 't', 'n'].includes(i.w)), ...(pick.includes('r') ? rItems : [])].sort(byPriority);
  const tmItems = view === 'tmrw' ? items.filter(i => i.w === 'tm').sort(byPriority) : [];
  const oldItems = view === 'older' ? items.filter(i => i.w === 'old').sort((a, b) => b.at - a.at) : [];
  const calls = view === 'tmrw' ? tmItems : view === 'older' ? oldItems : nowItems;
  const daysAgo = at => Math.max(1, Math.round((sod - startOfDay(at)) / DAY));
  const callRow = it => it.reply
    ? (() => { const at = replyCallAt(it.r, now); return leadRow(it.l, 'brand', 'fa-brands fa-whatsapp', `<span class="tag brand">Campaign reply</span> ${esc(it.meta.label(it.r))}${it.r.text ? ' · “' + esc(String(it.r.text).slice(0, 90)) + '”' : ''} · ${at ? '<span class="tag wait">Call at ' + esc(callAtText(at, now)) + '</span>' : esc(ago(it.r.at))}</small><small class="next">Next: ${esc(it.meta.next)}`, true); })()
    : (() => {
      const a = (attOf.get(it.l.id) || [])[0];
      const why = a ? `<span class="tag ${SEVERITY_RANK[a.severity] >= 2 ? 'red' : 'wait'}">${esc(a.label)}</span>${a.detail ? ' ' + esc(a.detail) : ''}` : '';
      const due = it.l.followUpAt ? `${it.w === 'y' ? '<span class="tag red">Missed yesterday</span> ' : it.w === 'old' ? `<span class="tag red">${daysAgo(it.at)} days overdue</span> ` : it.w === 't' && it.at < now ? '<span class="tag wait">Late</span> ' : it.w === 'tm' ? '<span class="tag blue">Tomorrow</span> ' : ''}${esc(when(it.l.followUpAt))}${it.l.followUpNote ? ' · ' + esc(it.l.followUpNote) : ''}` : '';
      return leadRow(it.l, it.w === 'y' || it.w === 'old' || (a && SEVERITY_RANK[a.severity] >= 3) ? 'red' : '', a && it.g === 1 ? 'fa-solid fa-triangle-exclamation' : 'fa-regular fa-bell',
        [why, due].filter(Boolean).join(it.l.followUpAt && why ? '</small><small>' : ''), true);
    })();
  const grouped = list => list.slice(0, 40).map((it, i, arr) => (i === 0 || arr[i - 1].g !== it.g ? `<div class="grp-h">${GROUPS[it.g]} <span>${list.filter(x => x.g === it.g).length}</span></div>` : '') + callRow(it)).join('')
    + (list.length > 40 ? `<div class="empty"><a href="crm.html?nav=followups">All ${list.length} in Follow-ups</a></div>` : '');
  // Under All / Do now: the next two windows are one line each, a tap away (their chips).
  const after = view === 'all' || view === 'calls'
    ? (nTm ? `<button type="button" class="win-line" data-view="tmrw"><i class="fa-regular fa-calendar" aria-hidden="true"></i> <b>${nTm}</b> due tomorrow — get ahead <span aria-hidden="true">›</span></button>` : '')
      + (nOld ? `<button type="button" class="win-line old" data-view="older"><i class="fa-regular fa-clock" aria-hidden="true"></i> <b>${nOld}</b> older overdue (30 days) — worth a call <span aria-hidden="true">›</span></button>` : '')
    : '';
  const title = { yday: 'Missed yesterday', today: 'Due today', attn: 'Needs attention', tmrw: 'Due tomorrow — get ahead', older: 'Older overdue — worth a call', replies: 'Campaign replies' }[view] || 'Calls due — do now';
  B.push(['s-follow', ['calls', 'yday', 'today', 'attn', 'tmrw', 'older', 'replies'], section(title, calls.length,
    !leadsLoaded ? loading() : (calls.length ? (view === 'older' ? calls.slice(0, 60).map(callRow).join('') + (calls.length > 60 ? `<div class="empty"><a href="crm.html?nav=followups">All ${calls.length} in Follow-ups</a></div>` : '') : grouped(calls))
      : empty('fa-regular fa-face-smile', view === 'replies' ? 'No campaign replies waiting.' : view === 'tmrw' ? 'Nothing due tomorrow.' : view === 'older' ? 'No backlog. Well done.' : 'Nothing to call right now.')) + after,
    { hot: nY > 0 || replies.length > 0, more: '<a class="more" href="crm.html?nav=followups">All follow-ups</a>' })]);
  const nl = view === 'stale' ? newLeads.filter(l => (l.createdAt || 0) < now - DAY) : view === 'newtoday' ? newLeads.filter(l => (l.createdAt || 0) >= now - DAY) : newLeads;
  B.push(['s-newleads', ['new', 'stale', 'newtoday'], section(view === 'stale' ? 'Not contacted for over a day' : view === 'newtoday' ? 'New leads that came in today' : 'New leads to contact', nl.length,
    !leadsLoaded ? loading() : nl.length ? nl.slice(0, 40).map(l => leadRow(l, (l.createdAt || 0) < now - DAY ? 'red' : 'green', 'fa-solid fa-user-plus', `${(l.createdAt || 0) < now - DAY ? '<span class="tag red">Waiting ' + esc(short(l.createdAt)) + '</span> ' : 'Came in ' + esc(ago(l.createdAt)) + ' · '}${esc(l.propertyInterest || l.source || '')}`, true)).join('')
      : empty('fa-regular fa-circle-check', 'Every new lead from the last 30 days has been contacted.'), { hot: stale > 0, more: '<span class="more">last 30 days</span>' })]);
  B.push(['s-visits', ['visits'], section('Site visits today', visits.length,
    !leadsLoaded ? loading() : visits.length ? visits.map(v => `<div class="item"${v.lead ? ` data-lead="${esc(v.lead.id)}" data-lead-name="${esc(v.lead.name || '')}"` : ''}><div class="ic ${v.ic}"><i class="fa-solid fa-location-dot"></i></div>${v.html}</div>`).join('') : empty('fa-regular fa-calendar', 'No site visits today.'))]);
  if (soon.length || view === 'soon') B.push(['s-soon', ['soon', 'more'], section('Coming up (next 30 days)', soon.length, soon.length ? soon.map(v => `<div class="item"><div class="ic ${v.ic}"><i class="fa-regular fa-calendar"></i></div>${v.html}</div>`).join('') : empty('fa-regular fa-calendar', 'Nothing booked in the next 30 days.'))]);
  // Videos to approve: first on the page, above everything (owner, 15 Dec 2026).
  if (videosQ.length) B.unshift(['s-videos', ['approve', 'videos'], section('Videos to approve', videosQ.length, videosQ.map(videoItem).join(''), { hot: true, more: '<a class="more" href="propertytrack.html">Shoot &amp; Media board</a>' })]);
  // Approvals: properties agents added and listings sent (an admin's own day), then requests.
  [...sel].forEach(id => { if (!toDecide.some(r => r.id === id)) sel.delete(id); });
  if (toDecide.length < 2 && !sel.size) selMode = false;
  const selLink = toDecide.length >= 2 && ld('approve') ? `<button type="button" class="more linkbtn" data-selmode aria-pressed="${selMode}">${selMode ? 'Done' : '<i class="fa-regular fa-square-check" aria-hidden="true"></i> Select'}</button>` : '';
  // A property an agent added (an admin's own day) sits with the requests, oldest first.
  const addedRows = (view === 'reqs' ? [] : propsAdded).map(x => ({ at: x.createdAt || 0, html: `<div class="item"><div class="ic brand"><i class="fa-regular fa-building" aria-hidden="true"></i></div><div class="bd"><b>New listing to approve: ${esc((x.fields || {}).name || 'a property')}</b><small>Added by ${esc(x.byName || nameOf(people, x.byEmail) || 'an agent')}${x.createdAt ? ' · ' + esc(ago(x.createdAt)) : ''}</small><div class="acts"><a class="btn sm primary" href="team.html?tab=requests">Review</a></div></div></div>` }));
  const reqRows = view === 'listq' ? [] : toDecide.map(r => ({ at: r.createdAt || 0, html: requestItem(r, 'approve') }));
  const apRows = [...addedRows, ...reqRows].sort((a, b) => a.at - b.at);
  if (asksAndApproves && view !== 'listq' || addedRows.length) B.push(['s-approve', ['approve', 'reqs', 'listq'], `<div${selMode ? ' class="selecting"' : ''}>${section('Approvals waiting on ' + (own ? 'me' : esc(name)), apRows.length,
    !ld('approve') ? loading() : apRows.length ? (selMode ? bulkBar(toDecide) : '') + apRows.map(x => x.html).join('') : empty('fa-regular fa-circle-check', 'Nothing waiting for a decision.'), { hot: true, more: selLink })}</div>`]);
  if (listingQ.length) B.push(['s-lq', ['approve', 'listq'], section('Listings waiting for approval', listingQ.length, listingQ.map(listingQueueItem).join(''), { hot: true, more: '<a class="more" href="propertytrack.html">Shoot &amp; Media board</a>' })]);
  if (own) B.push(['s-messages', ['messages'], section('Messages to answer', unread.length,
    ld('threads') !== true && ld('threads') !== 'error' ? loading() : unread.length ? unread.map(t => {
      const others = (t.members || []).filter(e => e !== me.email).map(e => nameOf(people, e)).filter(Boolean);
      return `<div class="item"><div class="ic blue"><i class="fa-regular fa-comments" aria-hidden="true"></i></div><a class="bd" href="messages.html?t=${encodeURIComponent(t.id)}"><b>${esc(t.title || others.join(', ') || 'Chat')}</b><small>${esc(nameOf(people, t.lastBy) ? nameOf(people, t.lastBy).split(' ')[0] + ': ' : '')}${esc(String(t.lastText || '').slice(0, 110))} · ${esc(ago(t.lastAt))}</small></a><a class="btn sm callbtn" href="messages.html?t=${encodeURIComponent(t.id)}">Reply</a></div>`;
    }).join('') : empty('fa-regular fa-comments', 'No message is waiting for your reply.'), { hot: unread.length > 0, more: '<a class="more" href="messages.html">All messages</a>' })]);
  // Agents: their listings that need them (sent back, approved — mark Live, waiting).
  if (myListings.length) B.push(['s-ml', ['more'], section('My listings', myListings.length, myListings.map(myListingItem).join(''), { hot: myListings.some(x => x.stageKey !== 'for_approval'), more: '<a class="more" href="mylistings.html">All my listings</a>' })]);
  if (ending.length) B.push(['s-ending', ['more'], section('Access ending soon', ending.length, ending.map(g => `<div class="item"><div class="ic blue"><i class="fa-regular fa-hourglass-half"></i></div>
    <div class="bd"><b>${g.kind === 'lead' ? 'A buyer’s details' : esc(g.title)}</b><small>Details ${esc(untilWords(g.expiresAt))}${g.includeContact && g.contactExpiresAt > now ? ' · owner’s number ' + esc(untilWords(g.contactExpiresAt)) : ''}</small>
      ${own && g.kind === 'property' ? `<div class="acts"><button type="button" class="btn sm" data-more="${esc(g.targetId)}">Ask for more time</button><a class="btn sm" href="dashboard.html?property=${encodeURIComponent(g.targetId)}">Open property</a></div>` : ''}</div></div>`).join(''), { hot: true })]);
  if (asksAndApproves) {
    const reqChips = mineAll.length > 2 ? `<div class="mx-chips" role="group" aria-label="Show requests" id="reqChips">${[['all', 'All'], ['pending', 'Waiting'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['ended', 'Ended']]
      .filter(([k]) => k === 'all' || reqCounts[k]).map(([k, l]) => `<button type="button" class="mx-chip" data-rf="${k}" aria-pressed="${k === reqFilter}">${l} <span>${k === 'all' ? mineAll.length : reqCounts[k]}</span></button>`).join('')}</div>` : '';
    B.push(['s-mine', ['more'], section(own ? 'My requests' : 'Their requests', mineAll.length,
      !ld('asked') ? loading() : (reqChips ? `<div class="pad">${reqChips}</div>` : '') + (mine.length ? mine.map(r => requestItem(r, 'mine')).join('') : empty('fa-solid fa-lock-open', isAgent ? 'No requests this week. Ask from a property, or from Buyers for my properties below.' : 'No requests this week.')),
      { more: '<span class="more">last 7 days · older in History</span>' })]);
  }
  // Buyers with other agents who fit my properties: request, see the answer, call — on the row.
  if (isAgent && own && S.matches.length) {
    const c = matchCounts(S.matches);
    B.push(['s-buyers', ['more'], section('Buyers for my properties', S.matches.length, '<div class="pad" id="buyersBox"></div>', { hot: c.approved > 0, more: `<span class="more">${[c.approved ? c.approved + ' approved' : '', c.new ? c.new + ' not asked' : ''].filter(Boolean).join(' · ')}</span>` })]);
  }
  B.push(['s-new', ['more'], section('New enquiries on ' + (own ? 'my' : 'their') + ' properties', fresh.length,
    !leadsLoaded ? loading() : fresh.length ? fresh.slice(0, 30).map(l => `<div class="item"><div class="ic green"><i class="fa-solid fa-user-plus"></i></div><a class="bd" href="${leadLink(l.id)}"><b>${esc(l.name || 'New lead')}</b><small>${esc(ago(l.createdAt))}${l.propertyInterest ? ' · ' + esc(l.propertyInterest) : ''}${isAgentSubject() && !canWorkLead(l, subject) ? ' · <span class="tag">with ' + esc(nameOf(people, l.assignedAgent)) + ' — read only</span>' : ''}</small></a></div>`).join('')
      : empty('fa-regular fa-envelope-open', S.props.length ? 'Nothing new since your last visit.' : 'No properties are assigned yet.'))]);
  if (subs.length) B.push(['s-sent', ['more'], section('Properties I sent for approval', subs.length, subs.map(s => `<div class="item"><div class="ic"><i class="fa-regular fa-building"></i></div><div class="bd"><b>${esc((s.fields || {}).name)}</b><small>${s.status === 'pending' ? '<span class="tag wait">Waiting for an admin</span>' : s.status === 'approved' ? '<span class="tag green">Approved</span> — now in your properties' : '<span class="tag red">Not approved</span>' + (s.note ? ' — ' + esc(s.note) : '')}</small></div></div>`).join(''))]);
  // Under All: the blocks of work on me, each only when it has something (its tile already says 0);
  // then everything not urgent today (my requests, listings, buyers, enquiries for information, the
  // week's visits) in ONE closed group at the bottom, so "All N" is what is open on screen.
  // Tapping a tile still shows its "nothing here" line. Not yet loaded = shown.
  const nOf = { 's-follow': leadsLoaded ? calls.length + (view === 'all' ? nTm + nOld : 0) : 1, 's-visits': leadsLoaded ? visits.length : 1, 's-newleads': leadsLoaded ? nl.length : 1, 's-new': leadsLoaded ? fresh.length : 1,
    's-approve': ld('approve') ? apRows.length : 1, 's-messages': ld('threads') ? unread.length : 1, 's-mine': ld('asked') ? mineAll.length : 1 };
  const isMore = ([, views]) => views.includes('more');
  const shownB = view === 'all' ? B.filter(x => !isMore(x) && nOf[x[0]] !== 0) : B.filter(([, views]) => views.includes(view));
  const moreB = view === 'all' ? B.filter(x => isMore(x) && nOf[x[0]] !== 0) : [];
  const block = ([id, , body]) => `<div id="${id}">${body}</div>`;
  let html = shownB.map(block).join('');
  if (view === 'all' && !shownB.length) html = `<div class="card" style="margin-top:14px">${empty('fa-regular fa-sun', 'Nothing is waiting on you right now. A good time to work the Leads board.')}</div>`;
  if (moreB.length) {
    const nMore = (soon.length) + myListings.length + ending.length + (asksAndApproves ? mineAll.length : 0) + (isAgent && own ? S.matches.length : 0) + fresh.length + subs.length;
    const what = [myListings.length && 'my listings', ending.length && 'access ending', asksAndApproves && mineAll.length && (own ? 'my requests' : 'their requests'), isAgent && own && S.matches.length && 'buyers', fresh.length && 'new enquiries', soon.length && 'visits in 30 days', subs.length && 'properties sent'].filter(Boolean);
    html += `<details class="more-box" id="s-more"${moreOpen ? ' open' : ''}><summary><span class="t">Not urgent today</span> <span class="n">${nMore}</span><small>${esc(what.join(' · '))}</small></summary>${moreB.map(block).join('')}</details>`;
  }
  if (view !== 'all') html += (shownB.length ? '' : `<div class="card" style="margin-top:14px">${empty('fa-regular fa-circle-check', 'Nothing left here.')}</div>`)
    + `<div class="filtered-empty"><button type="button" class="btn sm quiet" data-view="all">Show everything</button></div>`;
  // The buyers list keeps what the agent was doing (a note half-typed) across redraws: it is moved
  // into the fresh page, not drawn again, unless its matches changed.
  const keepBuyers = $('buyersBox');
  $('sections').innerHTML = html;
  const box = $('buyersBox');
  if (box) {
    const sig = JSON.stringify(S.matches.map(m => [m.ref, m.propertyId, m.requested, m.granted && m.granted.until]));
    if (keepBuyers && keepBuyers.dataset.sig === sig) box.replaceWith(keepBuyers);
    else {
      box.dataset.sig = sig;
      renderMatches(box, S.matches, { api, toast, showProperty: true, limit: 5,
        propName: id => { const p = S.propById && S.propById.get(String(id)); return p ? (p._code ? p._code + ' · ' : '') + (p.name || '') : ''; },
        propHref: id => 'dashboard.html?property=' + encodeURIComponent(id) });
    }
  }
  const mb = $('s-more');
  if (mb) mb.addEventListener('toggle', () => { moreOpen = mb.open; });
  bindActions($('sections'));
  restoreBoxes();
  // The badge is the Approvals tile's number (on every page), never the whole day.
  // (Requests + properties agents sent, as access.js counts it on every page; the listing queue is
  // counted on the tile here only — it comes from the server, not a live read.)
  if (window.AppNav && window.AppNav.setBadge && subject === me.email) window.AppNav.setBadge('myday', toDecide.length + propsAdded.length + videosQ.length);
  renderHistory(reqs);
  openWanted(reqs);
  fillYourLeads(reqs);
}

// A video draft waiting for my approval: watch it, then approve or ask for changes on the board.
function videoItem(v) {
  return `<div class="item"><div class="ic brand"><i class="fa-solid fa-film" aria-hidden="true"></i></div>
    <div class="bd"><b>Approve the video — ${esc(v.what || 'Video')}</b><small>${esc([v.code, v.title].filter(Boolean).join(' · '))} · sent by ${esc(v.by || 'the editor')} ${esc(ago(v.at))}${v.round > 1 ? ' · round ' + esc(String(v.round)) : ''}</small>
      ${v.note ? `<div class="q">“${esc(v.note)}”</div>` : ''}
      <div class="acts">
        <a class="btn sm" href="${esc(v.link)}" target="_blank" rel="noopener noreferrer"><i class="fa-solid fa-play" aria-hidden="true"></i> Watch the draft ↗</a>
        <a class="btn sm primary" href="${esc(v.reviewUrl)}">Approve or ask for changes</a>
      </div>
    </div></div>`;
}
function listingQueueItem(x) {
  return `<div class="item"><div class="ic brand"><i class="fa-regular fa-building" aria-hidden="true"></i></div>
    <div class="bd"><b>${esc(x.title || 'Untitled listing')}</b><small>${esc([x.location, x.config, x.askingPrice].filter(Boolean).join(' · '))} · sent by ${esc(x.agentName || nameOf(people, x.agentEmail) || 'the office')} ${esc(ago(x.sentAt))}</small>
      ${x.note ? `<div class="q">“${esc(x.note)}”</div>` : ''}
      <small>${x.deal ? (x.deal === 'rent' ? 'For rent' : 'For sale') + ' · ' : ''}${x.ownerInformed ? '✓ owner agreed' : 'owner’s agreement not ticked'}${x.ownerApproved ? ' · ✓ owner approved the photos' : ''}${x.brochure === 'created' ? ' · brochure ready' : x.brochure === 'requested' ? ' · brochure asked for' : ''}</small>
      ${x.duplicateOf && x.duplicateOf.length ? `<div class="callout warn">Possible duplicate — the same owner or title is already with us: ${esc(x.duplicateOf.join(', '))}. Check before approving.</div>` : ''}
      <div class="acts">
        <button type="button" class="btn sm primary" data-lapprove="${esc(x.id)}"><i class="fa-solid fa-check" aria-hidden="true"></i> Approve</button>
        <button type="button" class="btn sm" data-lreturn="${esc(x.id)}">Send back</button>
        ${x.photosLink ? `<a class="btn sm quiet" href="${esc(x.photosLink)}" target="_blank" rel="noopener">Photos</a>` : ''}
      </div>
      <div class="rj" data-lrj="${esc(x.id)}" hidden><label for="lrj-${esc(x.id)}">What to fix (the agent sees this)</label><textarea id="lrj-${esc(x.id)}" maxlength="500" rows="2" placeholder="e.g. Add the floor plan and the exact price"></textarea><p class="rj-err" role="alert"></p>
        <div class="acts"><button type="button" class="btn sm" data-lrjsend="${esc(x.id)}">Send back</button><button type="button" class="btn sm quiet" data-lrjback="${esc(x.id)}">Not now</button></div></div>
      <p class="qa-terms">Approving adds it to the inventory with ${esc(x.agentName || 'its agent')} as the agent; other agents see it once it goes Live.</p>
    </div></div>`;
}
function myListingItem(x) {
  const a = x.approval || {};
  const back = x.stageKey === 'details' && a.decision === 'returned';
  const tag = back ? '<span class="tag red">Sent back</span>' : x.stageKey === 'approved' ? '<span class="tag green">Approved</span>' : '<span class="tag wait">Waiting for approval</span>';
  const line = back ? `by ${esc(a.decidedByName || 'an admin')} ${esc(ago(a.decidedAt))}` : x.stageKey === 'approved' ? `by ${esc(a.decidedByName || 'an admin')} — mark it Live when marketing starts` : `sent ${esc(ago(a.sentAt || x.stageChangedAt))}`;
  return `<div class="item"><div class="ic ${back ? 'red' : x.stageKey === 'approved' ? 'green' : ''}"><i class="fa-solid fa-table-columns" aria-hidden="true"></i></div>
    <a class="bd" href="mylistings.html?id=${encodeURIComponent(x.id)}"><b>${esc(x.title || 'Untitled listing')}</b><small>${tag} ${line}</small>${back && a.note ? `<div class="q">“${esc(a.note)}”</div>` : ''}</a></div>`;
}

function renderHistory(reqs) {
  const now = Date.now();
  let list = reqs.filter(r => r.status !== 'pending');
  if (histRange) list = list.filter(r => (r.decidedAt || r.createdAt) >= now - histRange * DAY);
  if (histKind === 'given') list = list.filter(r => r.decidedBy === subject);
  if (histKind === 'mine') list = list.filter(r => r.requesterEmail === subject);
  list.sort((a, b) => (b.decidedAt || 0) - (a.decidedAt || 0));
  $('history').innerHTML = list.length ? list.map(r => requestItem(r, 'mine').replace('<b>', `<b>${r.requesterEmail === subject ? '' : esc(r.requesterName) + ' — '}`)).join('') : empty('fa-solid fa-clock-rotate-left', 'Nothing decided in this period.');
  bindActions($('history'));
}

// Making the asker a co-agent is for an admin or the property's primary agent.
const canCo = r => r.kind === 'property' && (isAdmin || S.props.some(p => String(p.id) === String(r.targetId) && p.access === 'own'));

function bindActions(root) {
  const chips = root.querySelector('#reqChips');
  if (chips) chips.addEventListener('click', e => { const b = e.target.closest('[data-rf]'); if (!b) return; reqFilter = b.dataset.rf; render(); });
  // Several at once.
  const sm = root.querySelector('[data-selmode]');
  if (sm) sm.addEventListener('click', () => { selMode = !selMode; if (!selMode) sel.clear(); render(); });
  root.querySelectorAll('[data-pick]').forEach(c => c.addEventListener('change', () => { if (c.checked) sel.add(c.dataset.pick); else sel.delete(c.dataset.pick); render(); root.querySelector(`[data-pick="${CSS.escape(c.dataset.pick)}"]`)?.focus(); }));
  const pa = root.querySelector('[data-pickall]');
  if (pa) pa.addEventListener('change', () => { const ids = [...root.querySelectorAll('[data-pick]')].map(x => x.dataset.pick); if (pa.checked) ids.forEach(id => sel.add(id)); else sel.clear(); render(); root.querySelector('[data-pickall]')?.focus(); });
  const bok = root.querySelector('[data-bulkok]');
  if (bok) bok.addEventListener('click', () => {
    const list = allRequests().filter(r => sel.has(r.id) && canDecide(r));
    if (!list.length) return;
    busy(bok, () => Promise.resolve().then(() => api('decide-many', { decision: 'approve', items: list.map(quickBody) })).then(r => bulkDone(r, 'Approved')).catch(e => toast('✗ ' + e.message)));
  });
  const brj = root.querySelector('[data-bulkrj]');
  if (brj) brj.addEventListener('click', () => { const box = root.querySelector('[data-rj="__bulk"]'); if (!box) return; box.hidden = false; box.querySelector('textarea').focus(); });
  const brs = root.querySelector('[data-bulkrjsend]');
  if (brs) brs.addEventListener('click', () => {
    const box = root.querySelector('[data-rj="__bulk"]'), note = box.querySelector('textarea').value.trim(), err = box.querySelector('.rj-err');
    if (!note) { err.textContent = 'Say why — they see it'; box.querySelector('textarea').focus(); return; }
    const ids = [...sel].filter(id => allRequests().some(r => r.id === id && canDecide(r)));
    busy(brs, () => api('decide-many', { decision: 'reject', note, items: ids.map(id => ({ id })) }).then(r => bulkDone(r, 'Rejected')).catch(e => { err.textContent = e.message; }));
  });
  // One tap: approved with the admin's defaults.
  root.querySelectorAll('[data-quick]').forEach(b => b.addEventListener('click', () => {
    const r = allRequests().find(x => x.id === b.dataset.quick);
    if (!r) return;
    busy(b, () => Promise.resolve().then(() => api('decide', quickBody(r))).then(() => toast('Approved — ' + quickTerms(r).replace(/^Approve gives /, '').replace(/\. More options.*$/, ''))).catch(e => toast('✗ ' + e.message)));
  }));
  // Reject: the reason is typed right under the request (no pop-up).
  const rjOf = id => root.querySelector(`[data-rj="${CSS.escape(id)}"]`);
  root.querySelectorAll('[data-reject]').forEach(b => b.addEventListener('click', () => { const box = rjOf(b.dataset.reject); if (!box) return; box.hidden = false; box.querySelector('textarea').focus(); }));
  root.querySelectorAll('[data-rjback]').forEach(b => b.addEventListener('click', () => { const box = rjOf(b.dataset.rjback); if (box) box.hidden = true; }));
  root.querySelectorAll('[data-rjsend]').forEach(b => b.addEventListener('click', () => {
    const box = rjOf(b.dataset.rjsend), note = box.querySelector('textarea').value.trim(), err = box.querySelector('.rj-err');
    if (!note) { err.textContent = 'Say why — they see it'; box.querySelector('textarea').focus(); return; }
    busy(b, () => api('decide', { id: b.dataset.rjsend, decision: 'reject', note }).then(() => toast('Rejected — they’ve been told')).catch(e => { err.textContent = e.message; }));
  }));
  // Listings waiting for approval (admins).
  const lrjOf = id => root.querySelector(`[data-lrj="${CSS.escape(id)}"]`);
  root.querySelectorAll('[data-lapprove]').forEach(b => b.addEventListener('click', () => busy(b, () => api('listing-decide', { id: b.dataset.lapprove, decision: 'approve' })
    .then(j => { toast(j.created ? `Approved — added to the inventory as ${j.propertyCode}` : 'Approved'); loadQueue(); }).catch(e => toast('✗ ' + e.message)))));
  root.querySelectorAll('[data-lreturn]').forEach(b => b.addEventListener('click', () => { const box = lrjOf(b.dataset.lreturn); if (!box) return; box.hidden = false; box.querySelector('textarea').focus(); }));
  root.querySelectorAll('[data-lrjback]').forEach(b => b.addEventListener('click', () => { const box = lrjOf(b.dataset.lrjback); if (box) box.hidden = true; }));
  root.querySelectorAll('[data-lrjsend]').forEach(b => b.addEventListener('click', () => {
    const box = lrjOf(b.dataset.lrjsend), note = box.querySelector('textarea').value.trim(), err = box.querySelector('.rj-err');
    if (!note) { err.textContent = 'Say what to fix — the agent sees it'; box.querySelector('textarea').focus(); return; }
    busy(b, () => api('listing-decide', { id: b.dataset.lrjsend, decision: 'return', note }).then(() => { toast('Sent back to the agent'); loadQueue(); }).catch(e => { err.textContent = e.message; }));
  }));
  root.querySelectorAll('[data-decide]').forEach(b => b.addEventListener('click', async () => {
    const r = allRequests().find(x => x.id === b.dataset.decide);
    if (!r) return;
    await decideSheet(r, { canCoAgent: canCo(r), defaults: { ...(await approvalDefaults(me)), isAdmin }, role: me.role });
  }));
  root.querySelectorAll('[data-more]').forEach(b => b.addEventListener('click', () => {
    busy(b, () => api('request', { kind: 'property', targetId: b.dataset.more, need: 'time', reason: 'Asking for more time' })
      .then(() => toast('Asked for more time')).catch(e => toast('✗ ' + e.message)));
  }));
  root.querySelectorAll('[data-end]').forEach(b => b.addEventListener('click', () => {
    if (!confirm('End this access now? They are told in Messages.')) return;
    busy(b, () => api('revoke', { grantId: b.dataset.end }).then(() => toast('Access ended')).catch(e => toast('✗ ' + e.message)));
  }));
  root.querySelectorAll('[data-hide]').forEach(b => b.addEventListener('click', () => {
    if (!confirm('Stop sharing the owner’s number? They keep the other details.')) return;
    busy(b, () => api('hide-contact', { grantId: b.dataset.hide }).then(() => toast('Owner’s number hidden')).catch(e => toast('✗ ' + e.message)));
  }));
  root.querySelectorAll('[data-cancel]').forEach(b => b.addEventListener('click', () => {
    if (!confirm('Cancel this request?')) return;
    busy(b, () => api('cancel', { id: b.dataset.cancel }).then(() => toast('Request cancelled')).catch(e => toast('✗ ' + e.message)));
  }));
}

// myday.html?req=<id> (from the dashboard or a message): open that request's decision at once.
let wantedDone = false;
function openWanted(reqs) {
  const id = new URLSearchParams(location.search).get('req');
  if (!id || wantedDone) return;
  const r = reqs.find(x => x.id === id);
  if (!r) {
    if (S.loaded.approve && S.loaded.asked && !wantedDone) { wantedDone = true; toast('That request is not one of yours, or it is no longer there'); }
    return;
  }
  wantedDone = true;
  if (canDecide(r)) approvalDefaults(me).then(d => decideSheet(r, { canCoAgent: canCo(r), defaults: { ...d, isAdmin }, role: me.role }));
  else toast(r.status === 'pending' ? 'This request is waiting on someone else' : 'Already ' + r.status + (r.decidedByName ? ' by ' + r.decidedByName : ''));
}

watchAll();
// Marked seen only once the page has really been looked at (open, with its leads, for a few seconds) —
// not by a reload a moment after opening.
const markSeen = () => {
  if (!shownAt || Date.now() - shownAt < 6000 || subject !== me.email) return;
  try { localStorage.setItem(SEEN_KEY(), String(Date.now())); } catch (e) { /* private window */ }
};
window.addEventListener('pagehide', markSeen);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') markSeen(); });
