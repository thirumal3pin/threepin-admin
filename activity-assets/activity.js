// ═══════ TEAM ACTIVITY (activity.html) — Thirumal's review ═══════
// Day: who needs a look (attention first), then everyone side by side — accounted time and where it
// went, touches, speed to new enquiries, follow-ups against the 9 am list, leads, notes, calls, ad
// leads, visits, the top observation. A person: talking points for a coaching chat, the day strip,
// observations with a countermeasure, their plan, new enquiries and how fast they were answered, leads
// worked, screens and tabs, and the timeline of every screen, tap and action. Week: days worked,
// hours, outcomes, what kept coming up, and enquiries by hour against people signed in.
// Everything comes from the server (api/_activity.js), which only answers the activity viewers.
//
// Modern Web Guidance applied: a real <table> in a scrolling region that turns into compact cards when
// its container is narrow (container query, labels from data-label), sorting moves the existing rows
// (moveBefore when there is one) and is announced once in a status line, state in the URL so Back
// works, 44px targets on touch screens, nothing reachable only by hover.
import { $, esc, whenSignedIn, toast, busy, auth } from '../shared-assets/agent-client.js';
import { dayOf, clock, hm as hmMin, pct, actionWords, clickWords, VALUE_LABEL, LEVEL_WORDS, istHours } from '../shared-assets/activity-core.js';
import { addDays, dayLabel } from '../shared-assets/attendance-core.js';

const me = await whenSignedIn();
window.AppNav.boot({ console: 'activity', select: () => {}, signOut: () => import('../shared-assets/agent-client.js').then(m => m.signOutHere()) });
window.AppNav.setUser(me.email);
window.AppNav.setActive('activity');

async function act(action, body = {}) {
  const token = await auth.currentUser.getIdToken();
  const r = await fetch('/api/activity', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ action, ...body }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ok === false) { const e = new Error(j.error || 'Something went wrong — try again'); e.status = r.status; throw e; }
  return j;
}

// Minutes and hours; a stretch under a minute in seconds (a quick look at a lead is still a look).
const hm = ms => { const v = Number(ms) || 0; return v > 0 && v < 60000 ? Math.max(1, Math.round(v / 1000)) + 's' : hmMin(v); };
const share = x => pct(Math.min(1, Number(x) || 0)) + ((Number(x) || 0) > 1.05 ? '+' : '');
const NOT_VIEWER = 'This page is for Thirumal only.';
const showErr = msg => {
  // Not a viewer (the server's answer): one plain line instead of the page.
  if (msg === NOT_VIEWER) { $('main').innerHTML = '<section class="card"><div class="pad"><h2>Team activity</h2><p>This page is for Thirumal only.</p></div></section>'; return; }
  if ($('err')) { $('err').hidden = !msg; $('err').textContent = msg || ''; }
};
const say = msg => { if ($('status')) $('status').textContent = msg; };
const fail = (e, el) => { showErr(e.status === 403 ? NOT_VIEWER : e.message); if (el && $(el)) $(el).innerHTML = ''; };
const ROLE = { admin: 'Admin', agent: 'Outside agent', staff: 'Staff', none: 'Staff' };
const lab = h => (h % 12 || 12) + (h < 12 ? 'a' : 'p');
const tile = (l, v, s, cls = '') => `<div class="card ac-tile ${cls}"><div class="ac-tlab">${esc(l)}</div><div class="ac-tv">${v}</div><div class="ac-ts">${esc(s)}</div></div>`;

// ── state, kept in the URL so Back and a refresh land in the same place ──
// With no day asked for: before 11 am the day to review is yesterday (today is still empty).
const url = new URL(location.href);
let mode = url.searchParams.get('mode') === 'week' ? 'week' : 'day';
let day = url.searchParams.get('day') || (mode === 'week' || istHours(Date.now()) < 11 ? addDays(dayOf(), -1) : dayOf());
let uid = url.searchParams.get('uid') || '';
let B = null, P = null, W = null;
const cache = new Map();

function pushUrl(replace = false) {
  const u = new URL(location.href);
  u.searchParams.set('day', day);
  if (mode === 'week') u.searchParams.set('mode', 'week'); else u.searchParams.delete('mode');
  if (uid && mode === 'day') u.searchParams.set('uid', uid); else u.searchParams.delete('uid');
  history[replace ? 'replaceState' : 'pushState']({ ac: 1 }, '', u.pathname + u.search);
}
addEventListener('popstate', () => {
  const u = new URL(location.href);
  mode = u.searchParams.get('mode') === 'week' ? 'week' : 'day';
  day = u.searchParams.get('day') || dayOf();
  uid = u.searchParams.get('uid') || '';
  show();
});

// ── where the time went, as one bar ──
const VAL_KEYS = ['customer', 'support', 'admin', 'call', 'visit', 'idle'];
const partsOf = R => ({ customer: R.value.customer, support: R.value.support, admin: R.value.admin, call: R.callMs, visit: R.visitMs || 0, idle: R.idleMs });
function valueBar(R, scaleMs) {
  const parts = partsOf(R), total = VAL_KEYS.reduce((s, k) => s + (parts[k] || 0), 0);
  if (!total) return '<div class="ac-vbar none"></div>';
  const w = Math.max(4, Math.round(total / (scaleMs || total) * 100));
  return `<div class="ac-vbar" style="width:${w}%" role="img" aria-label="${esc(VAL_KEYS.filter(k => parts[k]).map(k => VALUE_LABEL[k] + ' ' + hm(parts[k])).join(', '))}">`
    + VAL_KEYS.map(k => parts[k] ? `<span class="v-${k}" style="flex:${parts[k]}" title="${esc(VALUE_LABEL[k] + ': ' + hm(parts[k]))}"></span>` : '').join('') + '</div>';
}
const worst = flags => (flags || []).find(f => f.lvl === 'risk') || (flags || []).find(f => f.lvl === 'watch') || null;
function obsCell(flags) {
  const n = l => (flags || []).filter(f => f.lvl === l).length;
  const w = worst(flags), g = (flags || []).find(f => f.lvl === 'good');
  const top = w ? `<div class="ac-top ${w.lvl}">${esc(w.title)}</div>` : g ? `<div class="ac-top good">${esc(g.title)}</div>` : '<span class="ac-dim">Nothing stands out</span>';
  const more = [n('risk') ? `<span class="ac-chip risk">${n('risk')} ask about</span>` : '', n('watch') ? `<span class="ac-chip watch">${n('watch')} coach</span>` : '', n('good') ? `<span class="ac-chip good">${n('good')} good</span>` : ''].filter(Boolean).join(' ');
  return top + (more ? `<div class="ac-chips">${more}</div>` : '');
}

// ══════════ DAY: THE TEAM ══════════
async function loadBoard(force = false) {
  const key = 'board:' + day;
  if (!force && cache.has(key)) { B = cache.get(key); drawBoard(); return; }
  $('tiles').innerHTML = '<div class="sk"></div><div class="sk"></div><div class="sk"></div><div class="sk"></div>';
  $('peopleTable').querySelectorAll('tbody[data-group]').forEach(tb => tb.remove());
  try { B = await act('board', { day }); cache.set(key, B); showErr(''); drawBoard(); }
  catch (e) { fail(e, 'tiles'); }
}

function drawBoard() {
  const T = B.team, ppl = B.people, sp = T.speed || {};
  const looks = ppl.filter(p => worst(p.R.flags));
  const isToday = B.day === dayOf();
  $('dayWord').textContent = isToday ? '· today so far' : '· ' + dayLabel(B.day);
  $('tiles').innerHTML = [
    tile('Need a look', String(looks.length), looks.length ? looks.slice(0, 3).map(p => p.name).join(', ') + (looks.length > 3 ? ` +${looks.length - 3}` : '') : 'Nobody — a good day', looks.length ? 'warn' : ''),
    tile('New enquiries, no contact recorded', sp.newLeads ? `${sp.untouched} <small>of ${sp.newLeads}</small>` : '0', sp.newLeads ? (isToday ? 'Waiting now (working hours)' : 'Checked up to the next day') : 'No new CRM enquiries', sp.untouched ? 'warn' : ''),
    tile('First reply, middle', sp.touched ? hm(sp.medianMs) : '—', sp.newLeads ? `${sp.touched15} of ${sp.newLeads} within 15 min (working hours)` : ''),
    tile('Overdue follow-ups', String(T.overdue || 0), B.snapshot ? `As at ${clock(B.snapshot.at)}${B.snapshot.late ? ' (taken late)' : ''}` : 'As the leads stand now'),
    tile('Office team working', `${T.active} <small>of ${T.staff}</small>`, T.quiet.length ? T.quiet.join(', ') + ' — nothing in the app' : 'Everyone was in the app'),
    tile('Touches an hour, middle', T.touchesPerHour ? T.touchesPerHour.toFixed(1) : '—', T.accounted ? `Accounted share, middle: ${pct(T.accounted)}` : 'Per signed-in hour'),
  ].join('');
  const scale = Math.max(1, ...ppl.map(p => VAL_KEYS.reduce((s, k) => s + (partsOf(p.R)[k] || 0), 0)));
  const groups = [
    ['look', 'Need a look', p => p.role !== 'agent' && p.R.events && worst(p.R.flags)],
    ['ok', 'On track', p => p.role !== 'agent' && p.R.events && !worst(p.R.flags)],
    ['quiet', 'Nothing in the app', p => p.role !== 'agent' && !p.R.events],
    ['agents', 'Outside agents', p => p.role === 'agent'],
  ];
  const table = $('peopleTable');
  table.querySelectorAll('tbody[data-group]').forEach(tb => tb.remove());
  for (const [id, title, test] of groups) {
    const list = ppl.filter(test);
    if (!list.length) continue;
    const tb = document.createElement('tbody');
    tb.dataset.group = id;
    tb.innerHTML = `<tr class="ac-grp"><th colspan="10" scope="colgroup">${esc(title)} <span class="ac-dim">${list.length}</span></th></tr>` + list.map(p => personRow(p, scale)).join('');
    table.appendChild(tb);
  }
  sortPeople(false);
  setupWords(B.off);
  loadFeed();
}

// ── Everyone's activity log (the day's lines, each with who) ──
let F = null;
async function loadFeed(force = false) {
  const key = 'feed:' + day;
  if (!force && cache.has(key)) { F = cache.get(key); drawFeed(); return; }
  $('feed').innerHTML = '<li class="ac-empty">Loading…</li>';
  try { F = await act('feed', { day }); cache.set(key, F); drawFeed(); }
  catch (e) { $('feed').innerHTML = `<li class="ac-empty">${esc(e.message)}</li>`; }
}
function drawFeed() {
  const sel = $('feedWho'), was = sel.value;
  const withLines = new Set(F.lines.map(l => l.uid));
  sel.innerHTML = '<option value="">Everyone</option>' + F.people.filter(p => withLines.has(p.uid)).map(p => `<option value="${esc(p.uid)}">${esc(p.name)}${p.viewer ? ' (you)' : ''}</option>`).join('');
  if ([...sel.options].some(o => o.value === was)) sel.value = was;
  const lines = sel.value ? F.lines.filter(l => l.uid === sel.value) : F.lines;
  $('feedCount').textContent = `${lines.length} lines${F.cut ? ` · the earliest ${F.cut} left out` : ''}`;
  $('feed').innerHTML = logHtml(lines, [], { who: !sel.value });
  if (day === dayOf()) $('feed').scrollTop = $('feed').scrollHeight;
}
$('feedWho').addEventListener('change', () => { if (F) drawFeed(); });
wireLogFilters(document, 'feed');
$('feed').addEventListener('click', e => { const li = e.target.closest('li[data-uid]'); if (li) openPerson(li.dataset.uid); });

function personRow(p, scale) {
  const R = p.R, k = R.k || {}, a = R.attendance, due = R.due || {}, sp = R.speed || {};
  const none = !R.events;
  const devices = (R.devices || []).map(d => `<i class="fa-solid ${d === 'phone' ? 'fa-mobile-screen' : 'fa-laptop'}" title="${d === 'phone' ? 'Phone' : 'Computer'}" aria-label="${d}"></i>`).join(' ');
  const worstF = worst(R.flags);
  const dayCell = none ? `<span class="ac-dim">Nothing in the app</span>${a && a.workedMs ? `<div class="ac-sub risk-t">Signed in ${hm(a.workedMs)}</div>` : ''}`
    : `${clock(R.firstAt)} – ${clock(R.lastAt)}<div class="ac-sub">${a && a.firstIn ? 'Signed in ' + clock(a.firstIn) + ' · ' + hm(a.workedMs) : R.attendanceKept ? 'Not signed in' : 'Attendance not kept'}</div>`;
  const fu = due.followupsDue != null ? `${k.dueHandled != null ? k.dueHandled : '~' + Math.min(due.followupsDue, (k.followupsDone || 0) + (k.followupsSet || 0))} of ${due.followupsDue}` : '—';
  const speed = sp.newLeads ? `${sp.newLeads}${sp.untouched ? ` · <span class="watch-t">${sp.untouched} no contact</span>` : ''}<div class="ac-sub">${sp.touched ? 'first reply ' + hm(sp.medianMs) : 'none recorded yet'}</div>` : '<span class="ac-dim">—</span>';
  return `<tr data-uid="${esc(p.uid)}" data-name="${esc(p.name)}" data-lvl="${worstF ? worstF.lvl : 'ok'}"
      data-flags="${(R.flags || []).filter(f => f.lvl === 'risk').length * 10 + (R.flags || []).filter(f => f.lvl === 'watch').length}"
      data-touches="${R.touches || 0}" data-leads="${(R.k && R.k.allUpdated) || 0}" data-tph="${R.touchesPerHour || 0}" data-util="${R.utilBase === 'attendance' ? R.utilisation : -1}"
      data-speed="${sp.newLeads ? (sp.untouched ? 9e12 : sp.medianMs) : -1}" data-first="${R.firstAt || 9e15}" class="${none ? 'none' : ''}">
    <th scope="row" data-label="Person"><button type="button" class="ac-open" data-uid="${esc(p.uid)}">${esc(p.name)}</button>${p.viewer ? ' <span class="ac-dim">(you)</span>' : ''}<div class="ac-sub">${esc(ROLE[p.role] || p.role)} ${devices}</div><div class="ac-obs">${obsCell(R.flags)}</div></th>
    <td data-label="Day">${dayCell}</td>
    <td data-label="Accounted time" class="ac-num">${none ? '—' : hm(R.accountedMs)}${none ? '' : valueBar(R, scale)}</td>
    <td data-label="Share of signed-in" class="ac-num ac-key3">${R.utilBase === 'attendance' && !none ? `<b>${share(R.utilisation)}</b>` : '<span class="ac-dim">—</span>'}</td>
    <td data-label="Touches" class="ac-num ac-key3"><b>${R.touches || 0}</b>${R.touchesPerHour ? `<div class="ac-sub">${R.touchesPerHour.toFixed(1)}/hr</div>` : ''}</td>
    <td data-label="Leads worked" class="ac-num">${k.allOpened || 0} · ${k.allUpdated || 0}<div class="ac-sub">opened · updated${k.adOpened ? ` (Meta ${k.adOpened})` : ''}</div></td>
    <td data-label="New enquiries" class="ac-num">${speed}</td>
    <td data-label="Follow-ups" class="ac-num ac-key3">${fu}${due.followupsOverdue ? `<div class="ac-sub ${due.followupsOverdue >= 5 ? 'risk-t' : ''}">${due.followupsOverdue} overdue</div>` : ''}</td>
    <td data-label="Call taps · WA" class="ac-num">${k.calls || 0} · ${k.wa || 0}${R.callsOnLeads ? `<div class="ac-sub">${R.callsNoted} noted after</div>` : ''}</td>
    <td data-label="Visits" class="ac-num">${(due.visitsToday || []).length}${k.visits ? `<div class="ac-sub">${k.visits} updated</div>` : ''}</td>
  </tr>`;
}

const SORTS = {
  flags: (a, b) => b.dataset.flags - a.dataset.flags || b.dataset.touches - a.dataset.touches,
  touches: (a, b) => b.dataset.touches - a.dataset.touches, leads: (a, b) => b.dataset.leads - a.dataset.leads, tph: (a, b) => b.dataset.tph - a.dataset.tph,
  util: (a, b) => b.dataset.util - a.dataset.util, speed: (a, b) => b.dataset.speed - a.dataset.speed,
  first: (a, b) => a.dataset.first - b.dataset.first, name: (a, b) => a.dataset.name.localeCompare(b.dataset.name),
};
function sortPeople(announce = true) {
  const how = $('sort').value;
  let n = 0;
  $('peopleTable').querySelectorAll('tbody[data-group]').forEach(tb => {
    const rows = [...tb.querySelectorAll('tr[data-uid]')].sort(SORTS[how] || SORTS.flags);
    n += rows.length;
    for (const r of rows) (tb.moveBefore ? tb.moveBefore(r, null) : tb.appendChild(r));
  });
  if (announce) say(`Sorted by ${$('sort').selectedOptions[0].textContent.toLowerCase()}, ${n} people`);
}
$('sort').addEventListener('change', () => { try { localStorage.setItem('ac.sort', $('sort').value); } catch (e) {} sortPeople(); });
try { const s = localStorage.getItem('ac.sort'); if (s && SORTS[s]) $('sort').value = s; } catch (e) {}
$('peopleTable').addEventListener('click', e => {
  const tr = e.target.closest('tr[data-uid]');
  if (!tr || e.target.closest('a')) return;
  openPerson(tr.dataset.uid);
});

// ══════════ DAY: ONE PERSON ══════════
function openPerson(u) { uid = u; pushUrl(); show(); }
$('backTeam').addEventListener('click', () => { if (history.state && history.state.ac) history.back(); else { uid = ''; pushUrl(true); show(); } });

async function loadPerson() {
  $('pBody').innerHTML = '<div class="sk"></div><div class="sk"></div><div class="sk"></div>';
  const known = B && B.day === day ? B.people.find(p => p.uid === uid) : null;
  $('pName').textContent = known ? known.name : '';
  $('pSub').textContent = dayLabel(day);
  try {
    P = await act('person', { uid, day, team: B && B.day === day ? { touchesPerHour: B.team.touchesPerHour, accounted: B.team.accounted } : null });
    showErr(''); drawPerson();
  } catch (e) { fail(e, 'pBody'); }
}

const vsUsual = (now, usual, f = x => x) => {
  if (usual == null || !Number.isFinite(usual) || usual === 0) return '';
  const d = (now - usual) / usual;
  if (Math.abs(d) < 0.1) return ' · about their usual';
  return ` · ${d > 0 ? '▲' : '▼'} usual ${f(usual)}`;
};
function drawPerson() {
  const { person, R, timeline, usual, talk } = P;
  const k = R.k, a = R.attendance, due = R.due || {};
  $('pName').textContent = person.name + (person.viewer ? ' (you)' : '');
  $('pSub').textContent = `${ROLE[person.role] || person.role} · ${person.email} · ${dayLabel(P.day)}`;
  document.title = person.name + ' — Team activity';
  const talkHtml = talk && talk.length ? `<section class="card ac-card ac-talk" aria-labelledby="talkT"><div class="pad"><h3 id="talkT">For a chat with ${esc(person.name.split(' ')[0])}</h3><ul>${talk.map(t => `<li class="${t.k}"><span class="ac-chip ${t.k === 'praise' ? 'good' : t.k === 'pattern' ? 'watch' : ''}">${t.k === 'praise' ? 'Praise' : t.k === 'pattern' ? 'Pattern' : 'Ask'}</span> ${esc(t.text)}</li>`).join('')}</ul></div></section>` : '';
  if (!R.events) {
    $('pBody').innerHTML = `${talkHtml}<section class="card ac-card"><div class="pad"><p>Nothing in the app this day.${a && a.workedMs ? ` Attendance shows ${hm(a.workedMs)} signed in.` : ''}</p>${flagsHtml(R.flags)}${planHtml(due, k)}</div></section>`;
    return;
  }
  const u = usual || {};
  const tiles = [
    tile('Signed in', a && a.firstIn ? clock(a.firstIn) : '—', a ? `${hm(a.workedMs)}${a.lastOut ? ', out ' + clock(a.lastOut) : a.open ? ', still in' : ''}${vsUsual(a.workedMs, u.workedMs, hm)}` : R.attendanceKept ? 'Did not sign in' : 'Attendance not kept'),
    tile('Accounted time', hm(R.accountedMs), `${hm(R.activeMs)} app · ${hm(R.callMs)} calls · ${hm(R.visitMs)} visits${vsUsual(R.accountedMs, u.accountedMs, hm)}`),
    tile('Share of signed-in', R.utilBase === 'attendance' ? share(R.utilisation) : '—', R.utilBase === 'attendance' ? `team middle ${B && B.team.accounted ? pct(B.team.accounted) : '—'}${vsUsual(R.utilisation, u.utilisation, x => pct(x))}` : 'needs an attendance sign-in'),
    tile('Touches', String(R.touches), `${R.touchesPerHour ? R.touchesPerHour.toFixed(1) + ' an hour' : ''}${vsUsual(R.touches, u.touches, x => Math.round(x))}`),
    tile('Leads worked', `${k.allOpened} <small>opened · ${k.allUpdated} updated</small>`, `CRM ${k.leadsOpened} opened, ${k.leadsActed} updated · Meta ${k.adOpened} opened, ${k.adUpdated} updated`),
    tile('First customer action', R.firstTouchAt ? clock(R.firstTouchAt) : '—', R.startLagMs != null ? hm(R.startLagMs) + ' after signing in' : `First in the app ${clock(R.firstAt)}`),
  ].join('');
  const sp = R.speed;
  $('pBody').innerHTML = `
    ${talkHtml}
    <div class="ac-tiles">${tiles}</div>
    <section class="card ac-card" aria-labelledby="logT"><div class="pad"><div class="ac-h"><h3 id="logT">Activity log <span class="ac-dim">${P.log.length} lines · every screen, click and action, in order</span></h3>
      ${logFilters('plog')}</div>
      <ol class="ac-log" id="plog" data-show="all">${logHtml(P.log, R.gaps)}</ol>
    </div></section>
    <section class="card ac-card" aria-labelledby="stripT"><div class="pad"><h3 id="stripT">The day <span class="ac-dim">${clock(R.firstAt)} – ${clock(R.lastAt)}</span></h3>
      ${dayStrip(R)}
      ${spanLegend(R)}
    </div></section>
    <div class="ac-cols">
      <section class="card ac-card" aria-labelledby="obsT"><div class="pad"><h3 id="obsT">Observations and what to do</h3>${flagsHtml(R.flags)}</div></section>
      <section class="card ac-card" aria-labelledby="planT"><div class="pad"><h3 id="planT">Their day’s plan</h3>${planHtml(due, k)}</div></section>
    </div>
    ${sp && sp.newLeads ? `<section class="card ac-card" aria-labelledby="spT"><div class="pad"><h3 id="spT">New enquiries <span class="ac-dim">${sp.touched15} of ${sp.newLeads} within 15 min · ${sp.untouched} with no contact recorded</span></h3>
      <ul class="ac-visits">${sp.rows.map(r => `<li><b>${clock(r.createdAt)}</b> ${esc(r.name || r.id)} — ${r.firstAt ? `first contact ${clock(r.firstAt)} (${hm(r.waitMs)})${r.by && r.by !== person.email ? ' by ' + esc(r.by.split('@')[0]) : ''}` : (r.notYet ? '<span class="ac-dim">came in after 6:30 pm — due next morning</span>' : `<span class="watch-t">no contact recorded in the app${r.waitingMs ? ' · ' + hm(r.waitingMs) + ' since' : ''}</span>`)}</li>`).join('')}</ul></div></section>` : ''}
    <section class="card ac-card" aria-labelledby="leadsT"><div class="pad"><h3 id="leadsT">CRM leads worked <span class="ac-dim">${k.leadsOpened} opened · ${k.leadsActed} updated</span></h3>${itemsTable(R.leads, 'Lead', 'lead')}</div></section>
    ${R.ads.length ? `<section class="card ac-card" aria-labelledby="adsT"><div class="pad"><h3 id="adsT">Meta ad leads worked <span class="ac-dim">${k.adOpened} opened · ${k.adUpdated} updated</span></h3>${itemsTable(R.ads, 'Person', 'ad')}</div></section>` : ''}
    ${R.props.length ? `<section class="card ac-card" aria-labelledby="propsT"><div class="pad"><h3 id="propsT">Properties looked at</h3>${itemsTable(R.props, 'Property', 'property')}</div></section>` : ''}
    <details class="card ac-card ac-more"><summary class="pad"><span>Where the time went · screens and tabs used <span class="ac-dim">${R.clicks} taps</span></span><i class="fa-solid fa-chevron-down" aria-hidden="true"></i></summary><div class="pad">
      <div class="ac-cols"><div><h4>By kind of work</h4>${catList(R)}</div><div><h4>Gaps of 15 minutes or more</h4>${R.gaps.length ? `<ul class="ac-gaps">${R.gaps.map(g => `<li><b>${clock(g.from)} – ${clock(g.to)}</b> ${hm(g.ms)}${g.lunch ? ' (incl. ' + hm(g.lunch) + ' lunch)' : ''} · ${g.kind === 'idle' ? 'app open, untouched' : g.kind === 'away' ? 'out of the app' : 'untouched, then out of the app'}</li>`).join('')}</ul>` : '<p class="ac-dim">None.</p>'}</div></div>
      <div class="ac-tw" tabindex="0" role="region" aria-label="Screens and tabs used"><table class="ac-t ac-mini"><thead><tr><th scope="col">Screen</th><th scope="col">Kind</th><th scope="col">Active</th><th scope="col">Idle</th><th scope="col">Visits</th></tr></thead>
      <tbody>${R.screens.map(s => `<tr><th scope="row" data-label="Screen">${esc(s.label)}</th><td data-label="Kind">${esc(s.cat)}</td><td data-label="Active" class="ac-num">${hm(s.activeMs)}</td><td data-label="Idle" class="ac-num">${hm(s.idleMs)}</td><td data-label="Visits" class="ac-num">${s.visits}</td></tr>`).join('')}</tbody></table></div>
    </div></details>`;
  wireLogFilters($('pBody'), 'plog');
  if (P.day === dayOf()) { const ol = $('plog'); ol.scrollTop = ol.scrollHeight; }   // today: the latest at hand
}

// ── The activity log: one line per thing done ──
const LOG_ICON = { page: 'fa-solid fa-arrow-right-to-bracket', screen: 'fa-regular fa-window-maximize', open: 'fa-regular fa-folder-open', idle: 'fa-regular fa-hourglass-half',
  tap: 'fa-solid fa-hand-pointer', action: 'fa-solid fa-check', gap: 'fa-regular fa-circle-pause' };
const LOG_KIND = { page: 'screens', screen: 'screens', open: 'screens', idle: 'screens', tap: 'clicks', action: 'work', gap: 'screens' };
function logFilters(id) {
  return `<div class="ac-seg sm" role="group" aria-label="Show in the log" data-for="${id}">${[['all', 'Everything'], ['work', 'Work done'], ['screens', 'Screens'], ['clicks', 'Clicks']].map(([v, l], i) => `<button type="button" class="ac-segb" data-lf="${v}" aria-pressed="${i === 0}">${l}</button>`).join('')}</div>`;
}
function wireLogFilters(root, id) {
  root.querySelectorAll(`[data-for="${id}"] [data-lf]`).forEach(b => b.addEventListener('click', () => {
    root.querySelectorAll(`[data-for="${id}"] [data-lf]`).forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    $(id).dataset.show = b.dataset.lf;
    say('Activity log: ' + b.textContent);
  }));
}
// lines: from the server (activity-core.js logLines); gaps: stretches with nothing (shown in place).
function logHtml(lines, gaps = [], { who = false } = {}) {
  const all = lines.map(l => ({ ...l })).concat((gaps || []).map(g => ({ t: g.from, kind: 'gap', text: `Nothing for ${hm(g.ms)}${g.lunch ? ' (incl. ' + hm(g.lunch) + ' lunch)' : ''}${g.kind === 'idle' ? ' — app open, untouched' : g.kind === 'away' ? ' — out of the app' : ''}`, ms: null })));
  all.sort((a, b) => a.t - b.t);
  if (!all.length) return '<li class="ac-empty">Nothing yet. Pages send what was done every few minutes — tap Refresh.</li>';
  let lastHour = null;
  return all.map(l => {
    const h = new Date(l.t + 5.5 * 3600000).getUTCHours();
    const head = h !== lastHour ? `<li class="ac-hr" data-k="hr"><span>${(h % 12 || 12) + (h < 12 ? ' am' : ' pm')}</span></li>` : '';
    lastHour = h;
    return head + `<li class="lg-${l.kind}${l.touch ? ' touch' : ''}" data-k="${LOG_KIND[l.kind] || 'screens'}"${l.uid ? ` data-uid="${esc(l.uid)}"` : ''}>`
      + `<time>${clock(l.t)}</time><i class="${LOG_ICON[l.kind] || LOG_ICON.screen}" aria-hidden="true"></i>`
      + `<span class="ac-tx">${who ? `<b class="lg-who">${esc(l.who)}</b> ` : ''}${esc(l.text)}${l.detail ? `<span class="ac-sub">${esc(l.detail)}</span>` : ''}</span>`
      + (l.ms ? `<span class="ac-du">${hm(l.ms)}</span>` : '<span></span>') + `</li>`;
  }).join('');
}

// The day strip: 8 am – 9 pm (wider if the day was), a block for each kind of time, a tick for each touch.
function dayStrip(R) {
  const d0 = (() => { const x = R.firstAt + 5.5 * 3600000; return x - (x % 86400000) - 5.5 * 3600000; })();
  const from = Math.min(d0 + 8 * 3600000, R.firstAt), to = Math.max(d0 + 21 * 3600000, R.lastAt), w = to - from;
  const pos = t => ((t - from) / w * 100).toFixed(3);
  const hours = [];
  for (let t = Math.ceil((from - d0) / 3600000) * 3600000 + d0; t <= to; t += 3600000) hours.push(t);
  return `<div class="ac-strip" role="img" aria-label="${esc(`From ${clock(R.firstAt)} to ${clock(R.lastAt)}: ${hm(R.value.customer)} customer work, ${hm(R.value.support)} finding and planning, ${hm(R.value.admin)} admin, ${hm(R.callMs)} calls, ${hm(R.visitMs)} visits, ${hm(R.idleMs)} idle, ${hm(R.awayMs)} out of the app; ${R.touches} touches`)}">
    <div class="ac-strip-b">${(R.strip || []).map(b => `<span class="v-${esc(b.k)}" style="left:${pos(b.from)}%;width:${Math.max(0.15, (b.to - b.from) / w * 100).toFixed(3)}%" title="${esc(`${clock(b.from)}–${clock(b.to)} ${VALUE_LABEL[b.k] || b.k}`)}"></span>`).join('')}</div>
    <div class="ac-strip-t">${(R.ticks || []).map(t => `<span style="left:${pos(t)}%" title="${esc(clock(t))}"></span>`).join('')}</div>
    <div class="ac-strip-h" aria-hidden="true">${hours.map(t => `<span style="left:${pos(t)}%">${lab(new Date(t + 5.5 * 3600000).getUTCHours())}</span>`).join('')}</div>
  </div>`;
}
function spanLegend(R) {
  const parts = [['customer', R.value.customer], ['support', R.value.support], ['admin', R.value.admin], ['call', R.callMs], ['visit', R.visitMs], ['idle', R.idleMs], ['away', R.awayMs]].filter(x => x[1] > 0);
  const total = parts.reduce((s, x) => s + x[1], 0) || 1;
  return `<ul class="ac-legend2">${parts.map(([k, v]) => `<li><span class="ac-key v-${k}"></span>${VALUE_LABEL[k]} <b>${hm(v)}</b> <span class="ac-dim">${Math.round(v / total * 100)}%</span></li>`).join('')}<li><span class="ac-key tick"></span>a touch</li></ul>`;
}
function flagsHtml(flags) {
  if (!flags || !flags.length) return '<p class="ac-dim">Nothing stands out.</p>';
  return `<ul class="ac-flags">${flags.map(f => `<li class="${f.lvl}"><span class="ac-chip ${f.lvl}">${LEVEL_WORDS[f.lvl]}</span><b>${esc(f.title)}</b><p>${esc(f.detail)}</p><p class="ac-fix"><i class="fa-solid fa-wrench" aria-hidden="true"></i> ${esc(f.fix)}</p></li>`).join('')}</ul>`;
}
function planHtml(due, k) {
  const v = due.visitsToday || [];
  const handled = k.dueHandled != null ? `${k.dueHandled} worked` : `about ${Math.min(due.followupsDue || 0, (k.followupsDone || 0) + (k.followupsSet || 0))} handled`;
  return `<dl class="ac-plan">
    <div><dt>Follow-ups due${due.snapshot ? ' (9 am list)' : ''}</dt><dd>${due.followupsDue ?? '—'} <span class="ac-dim">· ${handled}</span></dd></div>
    <div><dt>Overdue (earlier days)</dt><dd class="${due.followupsOverdue >= 5 ? 'risk-t' : ''}">${due.followupsOverdue ?? '—'}</dd></div>
    <div><dt>Open leads they own</dt><dd>${due.myOpenLeads ?? '—'} <span class="ac-dim">· ${due.newAssigned || 0} new this day</span></dd></div>
    <div><dt>Site visits this day</dt><dd>${v.length}</dd></div>
  </dl>${v.length ? `<ul class="ac-visits">${v.map(x => `<li><b>${clock(x.at)}</b> ${esc(x.name)}${x.property ? ' · ' + esc(x.property) : ''} <span class="ac-chip">${esc(x.status)}</span></li>`).join('')}</ul>` : ''}
  ${!due.snapshot ? '<p class="note">No 9 am list for this day, so follow-ups are worked out from the leads as they are now.</p>' : ''}`;
}
function catList(R) {
  const list = Object.entries(R.cats).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const max = list.length ? list[0][1] : 1;
  return list.length ? `<ul class="ac-bars">${list.map(([c, v]) => `<li><span>${esc(c)}</span><span class="ac-bt"><span style="width:${Math.round(v / max * 100)}%"></span></span><b>${hm(v)}</b></li>`).join('')}</ul>` : '<p class="ac-dim">—</p>';
}
function itemsTable(items, label, ft) {
  if (!items.length) return '<p class="ac-dim">None.</p>';
  return `<div class="ac-tw" tabindex="0" role="region" aria-label="${esc(label)}s"><table class="ac-t ac-mini"><thead><tr><th scope="col">${label}</th><th scope="col">Time on it</th><th scope="col">Opened</th><th scope="col">What was done</th></tr></thead><tbody>
    ${items.map(it => {
      const acts = it.actions || [];
      const done = acts.length ? acts.map(x => `<span class="ac-chip${['call', 'wa', 'note', 'ad-work', 'h:followed-up', 'h:visit'].includes(x.a) ? ' good' : ''}" title="${esc(clock(x.t) + (x.x ? ' — ' + x.x : ''))}">${esc(actionWords(x.a))}</span>`).join(' ') : (ft === 'property' ? '<span class="ac-dim">Looked at</span>' : '<span class="watch-t">Opened, nothing done</span>');
      return `<tr><th scope="row" data-label="${label}">${esc(it.name || it.id)}<div class="ac-sub">from ${clock(it.firstAt)}</div></th><td data-label="Time on it" class="ac-num">${hm(it.ms)}${it.idle > 60000 ? `<div class="ac-sub">+${hm(it.idle)} idle</div>` : ''}</td><td data-label="Opened" class="ac-num">${it.opens || 0}×</td><td data-label="What was done">${done}</td></tr>`;
    }).join('')}</tbody></table></div>`;
}
const ICON = { screen: 'fa-regular fa-window-maximize', idle: 'fa-regular fa-hourglass-half', clicks: 'fa-solid fa-hand-pointer', action: 'fa-solid fa-check', page: 'fa-solid fa-arrow-right-to-bracket', gap: 'fa-regular fa-circle-pause' };
function timelineHtml(rows, R) {
  const all = rows.map(r => ({ ...r })).concat(R.gaps.map(g => ({ kind: 'gap', t: g.from, end: g.to, ms: g.ms, gk: g.kind, lunch: g.lunch })));
  all.sort((a, b) => a.t - b.t);
  let lastHour = null;
  return all.map(r => {
    const h = new Date(r.t + 5.5 * 3600000).getUTCHours();
    const head = h !== lastHour ? `<li class="ac-hr" data-k="hr"><span>${(h % 12 || 12) + (h < 12 ? ' am' : ' pm')}</span></li>` : '';
    lastHour = h;
    let k, text, dur = '', cls = '';
    if (r.kind === 'screen') {
      k = 'screens';
      const on = r.fn ? ` — <b>${esc(r.fn)}</b>` : '';
      text = r.idle ? `Open but untouched: ${esc(r.label)}${on}` : `${esc(r.label)}${on}`;
      dur = hm(r.idle ? r.i : r.a) + (r.idle ? '' : r.i > 60000 ? ` <span class="ac-dim">+${hm(r.i)} idle</span>` : '');
      cls = r.idle ? 'idle' : 'screen';
    } else if (r.kind === 'clicks') {
      k = 'taps'; cls = 'clicks';
      text = `${r.labels.length} tap${r.labels.length > 1 ? 's' : ''}: ${esc(clickWords(r.labels))}`;
    } else if (r.kind === 'action') {
      k = 'work'; cls = 'action' + (r.touch ? ' touch' : '');
      text = `<b>${esc(r.text)}</b>${r.fn ? ' · ' + esc(r.fn) : ''}${r.x ? `<div class="ac-sub">${esc(r.x)}</div>` : ''}`;
    } else if (r.kind === 'page') {
      k = 'screens'; cls = 'page'; text = `Opened ${esc(r.p)} on ${r.d === 'phone' ? 'the phone' : 'a computer'}`;
    } else {
      k = 'gap'; cls = 'gap';
      text = `Nothing recorded${r.gk === 'idle' ? ' (app open, untouched)' : r.gk === 'away' ? ' (out of the app)' : ''}${r.lunch ? ' — incl. ' + hm(r.lunch) + ' lunch' : ''}`;
      dur = `${clock(r.t)}–${clock(r.end)} · ${hm(r.ms)}`;
    }
    return head + `<li class="${cls}" data-k="${k}"><time>${clock(r.t)}</time><i class="${ICON[cls.split(' ')[0]] || ICON.screen}" aria-hidden="true"></i><span class="ac-tx">${text}</span>${dur ? `<span class="ac-du">${dur}</span>` : ''}</li>`;
  }).join('');
}

// ══════════ WEEK ══════════
async function loadWeek(force = false) {
  const key = 'week:' + day;
  if (!force && cache.has(key)) { W = cache.get(key); drawWeek(); return; }
  $('weekTable').innerHTML = '<tbody><tr><td><div class="sk"></div></td></tr></tbody>';
  try { W = await act('week', { day }); cache.set(key, W); showErr(''); drawWeek(); }
  catch (e) { fail(e, 'weekTable'); }
}
function drawWeek() {
  $('weekEnd').textContent = dayLabel(W.days[W.days.length - 1]);
  const maxT = Math.max(1, ...W.people.flatMap(p => p.days.map(d => d.touches)));
  const T = W.team;
  const order = [...W.people].sort((a, b) => (a.role === 'agent') - (b.role === 'agent') || b.present - a.present || a.name.localeCompare(b.name));
  const dots = p => `<div class="ac-dots">${p.days.map(d => d.events || d.workedMs
    ? `<button type="button" class="ac-dot" data-uid="${esc(p.uid)}" data-day="${d.day}" style="--h:${Math.max(8, Math.round(d.touches / maxT * 100))}%" title="${esc(dayLabel(d.day) + ': ' + d.touches + ' touches, ' + hm(d.accountedMs) + ' accounted')}" aria-label="${esc(dayLabel(d.day) + ': ' + d.touches + ' touches')}"><span></span></button>`
    : `<span class="ac-dot off" title="${esc(dayLabel(d.day) + ': not working')}"></span>`).join('')}</div>`;
  const trend = o => o.length >= 2 ? `${o[0]} → <b class="${o[o.length - 1] > o[0] ? 'risk-t' : o[o.length - 1] < o[0] ? 'good-t' : ''}">${o[o.length - 1]}</b>` : o.length ? String(o[0]) : '<span class="ac-dim">—</span>';
  $('weekTable').innerHTML = `<thead><tr><th scope="col">Person</th><th scope="col">Touches by day</th><th scope="col">Days</th><th scope="col">Signed in / day</th><th scope="col">Accounted share</th><th scope="col">Touches / day</th><th scope="col">Leads updated / day</th><th scope="col">New enquiries</th><th scope="col">Follow-ups worked</th><th scope="col">Overdue</th></tr></thead>
    <tbody>${order.map(p => `<tr>
      <th scope="row" data-label="Person">${esc(p.name)}${p.viewer ? ' <span class="ac-dim">(you)</span>' : ''}<div class="ac-sub">${esc(ROLE[p.role] || p.role)}</div>${p.recurring.length ? `<div class="ac-obs">${p.recurring.map(r => `<div class="ac-rec">${esc(r.title)} <span class="ac-chip ${r.n >= 3 ? 'watch' : ''}">${r.n}×</span></div>`).join('')}</div>` : ''}</th>
      <td data-label="Touches by day" class="ac-wide">${dots(p)}</td>
      <td data-label="Days" class="ac-num ac-key3">${p.present} <span class="ac-dim">of 7</span></td>
      <td data-label="Signed in / day" class="ac-num">${p.avgWorkedMs ? hm(p.avgWorkedMs) : '—'}</td>
      <td data-label="Accounted share" class="ac-num">${p.accounted ? pct(p.accounted) : '—'}${p.accounted && T.accounted ? `<div class="ac-sub">team ${pct(T.accounted)}</div>` : ''}</td>
      <td data-label="Touches / day" class="ac-num ac-key3"><b>${p.present ? p.touchesPerDay.toFixed(1) : '—'}</b>${p.present && T.touchesPerDay ? `<div class="ac-sub ${p.touchesPerDay < T.touchesPerDay * 0.6 ? 'risk-t' : ''}">team ${T.touchesPerDay.toFixed(1)}</div>` : ''}</td>
      <td data-label="Leads updated / day" class="ac-num">${p.present ? (p.leadsPerDay || 0).toFixed(1) : '—'}</td>
      <td data-label="New enquiries" class="ac-num">${p.speed ? `${p.speed.n}${p.speed.u ? ` · <span class="watch-t">${p.speed.u} no contact</span>` : ''}<div class="ac-sub">${p.speed.f} within 15 min${p.speed.m != null ? ' · middle ' + hm(p.speed.m) : ''}</div>` : '<span class="ac-dim">—</span>'}</td>
      <td data-label="Follow-ups worked" class="ac-num ac-key3">${p.followups ? (p.followups.handled != null ? `${p.followups.handled} of ${p.followups.due}` : `${p.followups.due} due`) : '<span class="ac-dim">—</span>'}</td>
      <td data-label="Overdue" class="ac-num">${trend(p.overdue)}</td>
    </tr>`).join('')}</tbody>`;
  drawCoverage(W.coverage);
}
function drawCoverage(c) {
  const hours = [];
  for (let h = 0; h < 24; h++) if ((h >= 8 && h <= 21) || c.enq[h] || (c.signed[h] || 0) >= 0.1) hours.push(h);
  const maxP = Math.max(1, ...hours.map(h => c.signed[h] || 0)), maxE = Math.max(1, ...hours.map(h => c.enq[h] || 0));
  $('coverage').innerHTML = `<ol class="ac-covl">${hours.map(h => {
    const p = c.signed[h] || 0, e = c.enq[h] || 0, gap = e && p < 0.5;
    return `<li class="${gap ? 'gap' : ''}" aria-label="${lab(h)}m: ${p.toFixed(1)} people signed in on an average day, ${e} enquiries in 7 days${gap ? ' — nobody signed in' : ''}">
      <div class="ac-cb"><span class="ppl" style="height:${Math.round(p / maxP * 100)}%"></span><span class="enq" style="height:${Math.round(e / maxE * 100)}%"></span></div>
      <span class="ac-cn" aria-hidden="true"><span class="p">${p >= 10 ? Math.round(p) : p.toFixed(1).replace(/\.0$/, '')}</span>${e ? `<span class="e">${e}</span>` : ''}</span><span class="ac-ch" aria-hidden="true">${lab(h)}</span></li>`;
  }).join('')}</ol>`;
  const gaps = hours.filter(h => c.enq[h] && (c.signed[h] || 0) < 0.5);
  $('covNote').textContent = !c.total ? 'No new CRM enquiries in these 7 days.'
    : gaps.length ? `${c.uncovered} of ${c.total} enquiries came in when nobody was signed in (${gaps.map(lab).map(x => x + 'm').join(', ')}). Consider a first-reply rota, a later shift, or the bot handing over at those hours.`
    : `All ${c.total} enquiries came in when someone was signed in.`;
}
$('weekTable').addEventListener('click', e => {
  const b = e.target.closest('.ac-dot[data-uid]');
  if (!b) return;
  mode = 'day'; day = b.dataset.day; uid = b.dataset.uid; pushUrl(); show();
});

// ══════════ controls ══════════
function setupWords(off) {
  $('setupNote').textContent = off ? 'Tracking is OFF — nothing is being kept.' : 'Tracking is on for everyone signed in — office team, admins and outside agents.';
  $('toggleOff').textContent = off ? 'Switch tracking on' : 'Switch tracking off for everyone';
}
function show() {
  document.querySelectorAll('[data-mode]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
  $('day').value = day;
  $('nextDay').disabled = day >= dayOf();
  $('teamView').hidden = !(mode === 'day' && !uid);
  $('personView').hidden = !(mode === 'day' && uid);
  $('weekView').hidden = mode !== 'week';
  if (mode === 'week') { document.title = 'Week — Team activity'; loadWeek(); }
  else if (uid) loadPerson();
  else { document.title = 'Team activity — 3 PIN Realty'; loadBoard(); }
}
document.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => { mode = b.dataset.mode; uid = ''; if (mode === 'week' && day === dayOf()) day = addDays(day, -1); pushUrl(); show(); }));
$('day').max = dayOf();
$('day').addEventListener('change', () => { if ($('day').value) { day = $('day').value; pushUrl(true); show(); } });
$('prevDay').addEventListener('click', () => { day = addDays(day, -1); pushUrl(true); show(); });
$('nextDay').addEventListener('click', () => { if (day < dayOf()) { day = addDays(day, 1); pushUrl(true); show(); } });
$('todayBtn').addEventListener('click', () => { day = dayOf(); pushUrl(true); show(); });
$('refresh').addEventListener('click', e => busy(e.currentTarget, async () => {
  if (window.PinActivity) await window.PinActivity.flush();   // my own last few minutes first
  cache.clear();
  if (mode === 'week') await loadWeek(true); else if (uid) await loadPerson(); else { await loadBoard(true); await loadFeed(true); }
  say('Refreshed');
}));
$('toggleOff').addEventListener('click', e => busy(e.currentTarget, async () => {
  const off = !(B && B.off);
  if (off && !confirm('Switch activity tracking off for everyone? Nothing will be kept until you switch it on again.')) return;
  const r = await act('settings', { off });
  if (B) B.off = r.off;
  cache.clear();
  toast(r.off ? 'Tracking switched off' : 'Tracking switched on');
  setupWords(r.off);
}));

pushUrl(true);
show();
