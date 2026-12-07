// ═══════ STATE ═══════
let properties = sampleData.map(p=>({...p}));
let filteredProperties = [...properties];
let selectedProperties = new Set();
// Favourites stay per-browser on purpose — they're a personal shortlist,
// not shared business data. Notes, events and interest level are the
// opposite: they moved into Firestore so the whole team sees the same
// history on every device (see the NOTES & EVENTS section below).
let favorites = JSON.parse(localStorage.getItem('pinFavorites')) || [];
let notes = {};        // property id -> [entry], filled on demand from Firestore
let notesLoaded = {};  // property id -> true once its subcollection was fetched
let internalNotes = {};       // property id -> [entry], same on-demand pattern
let internalNotesLoaded = {};
let editingInternalNoteId = null; // id of the entry currently open for editing
let currentStatus = 'all';
let currentType = 'all';
let currentSort = 'newest';
let showFavOnly = false;
let hideSoldOut = false;
let currentSearch = '';
let currentDetailId = null;

// An agent's login (dashboard-assets/agent-mode.js sets window.PinAgent): the same dashboard from their
// own copy of the inventory. The office's actions refuse here too, so a stray button or an old link
// cannot reach them (the server and firestore.rules refuse them anyway).
function officeOnly(){
  const agent = !!window.PinAgent || document.documentElement.classList.contains('as-agent')
    || (window.dashboardAuth && window.dashboardAuth.getRole && window.dashboardAuth.getRole() === 'agent')
    || (window.PinAccess && window.PinAccess.role === 'agent');
  if(!agent) return false;
  showToast('That’s for the office — ask an admin');
  return true;
}
let agentAccessFilter = (() => { try { return sessionStorage.getItem('pin.props.tab') || ''; } catch (e) { return ''; } })();
const agentAccessOf = p => (p._access === 'own' || p._access === 'co') ? 'mine' : p._access === 'granted' ? 'granted' : 'all';
const currentAgentAccess = () => agentAccessFilter || (properties.some(p => agentAccessOf(p) === 'mine') ? 'mine' : 'all');
// A search looks through everything an agent can see — not only the list they happen to be on.
const agentQuerying = () => !!(currentSearch || '').trim() || !!(window.PinAdvanced && PinAdvanced.isActive());
window.onPinAgentChange = () => { renderAgentFilter(); applyFilters(); refreshOpenDetail(); };

// ═══════ HELPERS ═══════
const isReady = p => p.status === 'Ready to Move';
const splitList = s => s ? s.split(',').map(x => x.trim()).filter(Boolean) : [];
// esc()/escapeHtml() live in property-view.js (loaded before this file) —
// property.html needs them too and doesn't load this file at all, so they
// can't be defined here.
// crude numeric price extraction for sorting (₹, L, Cr, Crores)
function priceValue(p){
  const s = (p.startingPrice||'').replace(/,/g,'');
  const m = s.match(/([\d.]+)\s*(Cr|Crore|Crores|L|Lakh)?/i);
  if(!m) return Number.MAX_SAFE_INTEGER; // 'Price on Request' sinks to bottom
  let n = parseFloat(m[1]);
  const unit = (m[2]||'').toLowerCase();
  if(unit.startsWith('cr')) n *= 10000000;
  else if(unit.startsWith('l')) n *= 100000;
  else if(s.includes('/Sqft')) n = n; // per-sqft plots — keep small
  return n;
}
// When a property was added, for the "time of insert" sort. New properties
// get an explicit createdAt (see savePModal); older ones fall back to the
// timestamp baked into their id ('p'+Date.now(), see savePModal's add path),
// and anything with neither (the original seeded sample data) sorts as
// oldest, which is the correct place for it.
function insertValue(p){
  if(p.createdAt) return Number(p.createdAt);
  const m = /^p(\d+)$/.exec(p.id || '');
  return m ? Number(m[1]) : 0;
}

// ═══════ INIT ═══════
function init(){
  setupSearch();
  rebuildSearchIndex();
  applyFilters();
  updateStats();
}

function updateStats(){
  // Counted with the category rules (shared-assets/property-category.js), over what is available —
  // so "Ready" here is the same number as the "Ready to move" chip under it. Total is everything.
  const C = window.PinCategory;
  const live = C ? properties.map(p => C.classify(p)).filter(c => c.status !== 'sold' && c.status !== 'rented') : null;
  // (Ready and Upcoming left the header on 30 Nov 2026 — the chips under the categories say them.)
  const set = (id, n) => { const el = document.getElementById(id); if(el) el.textContent = n; };
  set('cR', live ? live.filter(c => c.readiness === 'ready').length : properties.filter(isReady).length);
  set('cU', live ? live.filter(c => c.readiness === 'upcoming').length : properties.filter(p => p.status === 'Under Construction').length);
  set('cT', properties.length);
}

// ═══════ FILTERS / SORT / SEARCH ═══════
function setupStatusFilters(){
  document.getElementById('statusFilters').innerHTML = `
    <button class="fbtn at" data-s="all" onclick="setStatus('all',this)">All</button>
    <button class="fbtn srtm" data-s="ready" onclick="setStatus('ready',this)">✓ Ready</button>
    <button class="fbtn suc" data-s="upcoming" onclick="setStatus('upcoming',this)">⏳ Upcoming</button>`;
}
function setupTypeFilters(){
  const norm = {'Apartment':'Apartments','Apartments':'Apartments','Plot':'Plots','Plots':'Plots','Villa':'Villa','Residential':'Residential','Townhouse':'Townhouse','Independent House':'House'};
  // filter(Boolean) keeps a property with no type from producing an
  // "undefined" filter button — the pipeline can write one at any time.
  const groups = [...new Set(properties.map(p => norm[p.type]||p.type).filter(Boolean))].sort();
  let html = `<button class="fbtn at" data-t="all" onclick="setType('all',this)">All Types</button>`;
  groups.forEach(t => html += `<button class="fbtn" data-t="${t}" onclick="setType('${t}',this)">${t}</button>`);
  document.getElementById('typeFilters').innerHTML = html;
}
function setupSoldOutFilter(){
  const html = `<button class="fbtn" id="soldOutToggle" onclick="toggleSoldOutFilter(this)">👁️ Hide Sold Out</button>`;
  let container = document.querySelector('.controls');
  let divider = document.querySelector('.fdiv');
  if(divider) divider.insertAdjacentHTML('afterend', html);
}
function toggleSoldOutFilter(btn){
  hideSoldOut = !hideSoldOut;
  btn.classList.toggle('at', hideSoldOut);
  btn.textContent = hideSoldOut ? '✓ Only Active' : '👁️ Hide Sold Out';
  applyFilters();
}
// ═══════ CATEGORIES (owner, 30 Nov 2026) ═══════
// Row 1: All available · Residential buy · Residential rent · Commercial buy · Commercial rent.
// Row 2: inside the one picked — the types, Ready / Under construction, New / Resale, On hold, Sold /
// rented (never in the counts above), Needs details (what the rules could not place). One tap filters;
// tapping the one that is on, or "Show everything", goes back. Rules: shared-assets/property-category.js.
let catSel = { cat: 'all', chip: 'all' };
function renderCatRows(pool){
  const host = document.getElementById('catRows');
  if(!host || !window.PinCategory) return;
  const C = PinCategory, k = C.counts(pool, catSel.cat);
  const tile = (key, n, label, sub) => `<button type="button" class="cat-tile${n ? '' : ' zero'}" data-cat="${key}" aria-pressed="${catSel.cat === key}"><b>${n}</b><span class="cat-l">${label}</span>${sub ? `<small>${escapeHtml(sub)}</small>` : ''}</button>`;
  const topTypes = key => (k.typesOf[key] || []).slice().sort((a, b) => b[1] - a[1]).slice(0, 3).map(([t, n]) => t.replace('Independent house', 'House').replace('Plot / land', 'Plot').replace('Commercial building', 'Building').replace('Shop / space', 'Shop').replace('Land with building', 'Land + building') + ' ' + n).join(' · ');
  const tiles = tile('all', k.byCat.all, 'All available', k.sold ? `${k.sold} sold / rented not counted` : '')
    + C.CATS.map(c => tile(c.key, k.byCat[c.key], c.label, topTypes(c.key))).join('');
  const chip = (key, label, n) => `<button type="button" class="cat-chip${key === 'needs' ? ' warn' : ''}" data-chip="${key}" aria-pressed="${catSel.chip === key}">${escapeHtml(label)} <span>${n}</span></button>`;
  const ch = k.chips;
  const shows = ([key, , n]) => n > 0 || catSel.chip === key;
  // What kind (the types, adding up to the tile — "Type not set" is the clean-up list), then a divider,
  // then where it stands. Closed is "Sold" for a buy category, "Rented" for a rent one.
  const deal = catSel.cat === 'all' ? null : catSel.cat.split('-')[1];
  const kinds = [['all', catSel.cat === 'all' ? 'All' : 'All ' + (C.CATS.find(c => c.key === catSel.cat) || {}).label, ch.all]]
    .concat(C.TYPES.map(t => ['type:' + t, t, ch['type:' + t]]).filter(shows))
    .concat([['needs', 'Type not set', ch.needs]].filter(shows));
  const states = [['ready', 'Ready to move', ch.ready], ['upcoming', 'Under construction', ch.upcoming], ['new', 'New', ch.new], ['resale', 'Resale', ch.resale], ['hold', 'On hold', ch.hold],
    ['sold', deal === 'buy' ? 'Sold' : deal === 'rent' ? 'Rented' : 'Sold / rented', ch.sold]].filter(shows);
  const on = catSel.cat !== 'all' || catSel.chip !== 'all';
  // The reset comes FIRST, so a phone (one line, scrolled sideways) always shows it.
  host.innerHTML = `<div class="cat-tiles" role="group" aria-label="Categories">${tiles}</div>`
    + `<div class="cat-chips" role="group" aria-label="Narrow it down">${on ? '<button type="button" class="cat-chip clear"><span aria-hidden="true">✕</span> Show everything</button>' : ''}`
    + kinds.map(([key, l, n]) => chip(key, l, n)).join('') + (states.length ? '<span class="cat-div" aria-hidden="true"></span>' : '')
    + states.map(([key, l, n]) => chip(key, l, n)).join('') + '</div>';
  // The chip that is on, scrolled into view (a phone's row scrolls sideways).
  const onChip = host.querySelector('.cat-chip[aria-pressed="true"]:not([data-chip="all"])');
  if(onChip && onChip.scrollIntoView) onChip.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  // The seller-board suggestions and the old type filter read these two; keep them in step.
  currentStatus = catSel.chip === 'ready' ? 'ready' : 'all';
  const OLD_TYPE = { 'type:Apartment': 'Apartments', 'type:Villa': 'Villa', 'type:Independent house': 'House', 'type:Plot / land': 'Plots' };
  currentType = OLD_TYPE[catSel.chip] || 'all';
  if(!host.dataset.wired){
    host.dataset.wired = '1';
    host.addEventListener('click', e => {
      const b = e.target.closest('button'); if(!b) return;
      if(b.classList.contains('clear')) catSel = { cat: 'all', chip: 'all' };
      else if(b.dataset.cat) catSel = { cat: catSel.cat === b.dataset.cat && b.dataset.cat !== 'all' ? 'all' : b.dataset.cat, chip: 'all' };
      else if(b.dataset.chip) catSel = { ...catSel, chip: catSel.chip === b.dataset.chip ? 'all' : b.dataset.chip };
      const focusKey = b.classList.contains('clear') ? null : (b.dataset.cat ? '[data-cat="' + b.dataset.cat + '"]' : '[data-chip="' + CSS.escape(b.dataset.chip) + '"]');
      applyFilters();
      if(focusKey){ const n = host.querySelector(focusKey); if(n) n.focus({ preventScroll: true }); }
    });
  }
}
function setStatus(s,btn){currentStatus=s;document.querySelectorAll('#statusFilters .fbtn').forEach(b=>b.classList.remove('at'));btn.classList.add('at');applyFilters();}
function setType(t,btn){currentType=t;document.querySelectorAll('#typeFilters .fbtn').forEach(b=>b.classList.remove('at'));btn.classList.add('at');applyFilters();}
function applySort(){currentSort=document.getElementById('sortSel').value;applyFilters();}
function toggleFavView(){showFavOnly=!showFavOnly;document.getElementById('favToggle').classList.toggle('at',showFavOnly);applyFilters();}

// ═══════ MOBILE FILTER TOGGLE ═══════
// The header menu that used to hide the stats behind ☰ is gone with the
// buttons it existed to hold — the three counts now sit in the bar itself at
// every width, and ☰ belongs to the app rail.
function toggleMobileFilters(){
  document.getElementById('controlsPanel').classList.toggle('mobile-open');
}

// ═══════ SEARCH ═══════
// The matching itself lives in search-engine.js — parsing, numeric ranges,
// synonyms, fuzzy names, the OR/AND rules and the scoring are all there, with
// tests/property-search.test.mjs driving it over the real inventory. This file
// only wires it to the page: what was typed, what the Advanced panel picked,
// and what the grid does with the answer.
//
// The engine is given the RAW query string. The old code normalised the query
// before storing it, which is why every multi-word search failed: spaces were
// stripped from the query and from the haystack, so two words only matched if
// they happened to be adjacent in one long concatenation.
let searchResults = null;   // id → { score, reasons }, only while a query is live
let searchGaz = null;       // gazetteer of localities/builders/names, rebuilt on data change

function rebuildSearchIndex(){
  searchGaz = PinSearch.buildGazetteer(properties);
  if(window.PinAdvanced) PinAdvanced.build(properties, { onChange: applyFilters });
}

// Everything the page needs to answer "how many would this filter return",
// without the panel reaching into this file's state.
window.pinAllProperties = () => properties;

function setupSearch(){
  const inp = document.getElementById('searchInput');
  let timer = null;
  inp.addEventListener('input', e => {
    currentSearch = e.target.value;
    document.getElementById('srchClear').classList.toggle('show', !!currentSearch.trim());
    // Debounced because every keystroke re-scores the whole inventory. 90ms is
    // below the threshold where typing feels laggy and well above the cost of
    // a pass over a few hundred properties.
    clearTimeout(timer);
    timer = setTimeout(()=>{ applyFilters(); renderSuggestions(); }, 90);
  });
  inp.addEventListener('keydown', e => {
    if(e.key === 'Escape'){ hideSuggestions(); inp.blur(); }
    if(e.key === 'Enter'){ hideSuggestions(); }
  });
  inp.addEventListener('focus', renderSuggestions);
  document.addEventListener('click', e => {
    const wrap = document.querySelector('.srch-wrap');
    if(wrap && !wrap.contains(e.target)) hideSuggestions();
  });
}

// ── Type-ahead ──
// Only ever suggests something that exists in THIS inventory — a locality, a
// builder or a project — so a suggestion can never lead to an empty grid.
function renderSuggestions(){
  const box = document.getElementById('srchSug');
  if(!box) return;
  const q = (document.getElementById('searchInput').value || '');
  const last = q.split(/[\s,]+/).pop();
  const items = last && last.length >= 2 ? PinSearch.suggest(properties, last, searchGaz, 6) : [];
  if(!items.length){ hideSuggestions(); return; }
  box.innerHTML = items.map((s,i)=>
    `<button type="button" class="srch-sug-item" onmousedown="event.preventDefault()" onclick="applySuggestion(${i})">
       <span class="srch-sug-i">${s.icon}</span>
       <span class="srch-sug-t">${escapeHtml(s.text)}</span>
       <span class="srch-sug-k">${escapeHtml(s.kind)}</span>
     </button>`).join('');
  box.dataset.items = JSON.stringify(items.map(s=>s.text));
  box.classList.add('show');
}
function hideSuggestions(){
  const box = document.getElementById('srchSug');
  if(box) box.classList.remove('show');
}
function applySuggestion(i){
  const box = document.getElementById('srchSug');
  const items = JSON.parse(box.dataset.items || '[]');
  const pick = items[i];
  if(!pick) return;
  const inp = document.getElementById('searchInput');
  // Replaces only the fragment being typed, so "3bhk ady" becomes
  // "3bhk Adyar " and the rest of the query survives.
  const parts = inp.value.split(/([\s,]+)/);
  for(let k = parts.length - 1; k >= 0; k--){
    if(/^[\s,]+$/.test(parts[k]) || parts[k] === '') continue;
    parts[k] = pick; break;
  }
  inp.value = parts.join('') + ' ';
  currentSearch = inp.value;
  document.getElementById('srchClear').classList.add('show');
  hideSuggestions();
  inp.focus();
  applyFilters();
}

function clearSearch(){
  const inp = document.getElementById('searchInput');
  inp.value=''; currentSearch='';
  document.getElementById('srchClear').classList.remove('show');
  hideSuggestions();
  applyFilters();
  inp.focus();
}

function openAdvanced(){ PinAdvanced.open(); }
function closeAdvanced(){ PinAdvanced.close(); }

// ── Property agent ──
// Each property can have an agent and a secondary, picked by a person on the property page —
// never assigned automatically. Unassigned until someone picks. Separate from site-visit agents.
let propTeam = [];
let agentFilters = [];
try {
  const saved = localStorage.getItem('propAgentFilter') || '';
  agentFilters = saved.startsWith('[') ? JSON.parse(saved) : (saved ? [saved] : []);
} catch(e) { agentFilters = []; }
const agentNameOf = e => e ? String(e).split('@')[0].split(/[._-]+/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1)).join(' ') : '';
const propAgents = p => [...new Set([p.assignedAgent, p.secondaryAgent, ...(Array.isArray(p.secondaryAgents) ? p.secondaryAgents : [])].filter(Boolean).map(e => String(e).toLowerCase()))];
const myEmail = () => String((window.dashboardAuth && window.dashboardAuth.getUserEmail && window.dashboardAuth.getUserEmail()) || '').toLowerCase();
function agentMatches(p, f){
  const a = propAgents(p);
  if(f === 'none') return !a.length;
  if(f === 'me') return !!myEmail() && a.includes(myEmail());
  return a.includes(f);
}
// Several at once (any of them); empty = everyone.
function agentFilterPasses(p){ return !agentFilters.length || agentFilters.some(f => agentMatches(p, f)); }
let propTeamTried = false;   // asked once per visit: an empty team (or a failed read) is not re-read in a loop
async function loadPropTeam(){
  if(propTeam.length || propTeamTried || !window.dashboardFirebase || !window.dashboardFirebase.getTeam) return;
  propTeamTried = true;
  try { propTeam = (await window.dashboardFirebase.getTeam()).sort(); } catch(e) { propTeam = []; }
  // Every active login too: an agent must be assignable whether or not they are on the team list
  // (the server checks the same: anyone with an active login).
  try { const d = await agentApi('directory', {}); propTeam = [...new Set([...propTeam, ...(d.people || []).map(x => x.email)])].sort(); } catch(e) { /* the team list alone */ }
  renderAgentFilter();
  if(currentDetailId) renderPropAgents(properties.find(x => x.id === currentDetailId));
}
let agentPopOpen = false;
function renderAgentFilter(){
  const box = document.getElementById('agentFilt');
  if(!box) return;
  if(window.PinAgent){
    const mine = properties.filter(p => agentAccessOf(p) === 'mine').length, shared = properties.filter(p => p._access === 'granted').length, cur = agentQuerying() ? 'all' : currentAgentAccess();
    const b = (v, l, n) => `<button type="button" aria-pressed="${cur === v}" onclick="setAgentAccessFilter('${v}')">${l}<span class="n">${n}</span></button>`;
    const seg = `<div class="ag-seg" role="group" aria-label="Which properties">${b('mine', 'Mine', mine)}${b('granted', 'Shared', shared)}${b('all', 'All', properties.length)}</div>`;
    const top = document.getElementById('agentSeg');
    if(top){ top.innerHTML = seg; box.innerHTML = ''; } else box.innerHTML = seg;
    return;
  }
  const n = f => properties.filter(p => agentMatches(p, f)).length;
  const nameOf = f => f === 'none' ? 'Unassigned' : f === 'me' ? 'Mine' : agentNameOf(f);
  const label = !agentFilters.length ? 'All agents' : agentFilters.length <= 2 ? agentFilters.map(nameOf).join(', ') : `${nameOf(agentFilters[0])} +${agentFilters.length - 1}`;
  const row = (v, l) => `<label class="agf-row"><input type="checkbox" ${agentFilters.includes(v) ? 'checked' : ''} onchange="toggleAgentFilter('${escapeHtml(v)}')"><span>${escapeHtml(l)}</span><span class="agf-n">${n(v)}</span></label>`;
  box.innerHTML = `<details class="agf-d${agentFilters.length ? ' on' : ''}"${agentPopOpen ? ' open' : ''} ontoggle="agentPopOpen=this.open">
    <summary>👤 ${escapeHtml(label)} ▾</summary>
    <div class="agf-pop" role="group" aria-label="Show properties assigned to">
      ${row('none', 'Unassigned')}${myEmail() ? row('me', 'Mine') : ''}
      <div class="agf-sep"></div>
      ${propTeam.map(e => row(e, agentNameOf(e))).join('')}
      <div class="agf-foot"><button type="button" onclick="setAgentFilters([])"${agentFilters.length ? '' : ' disabled'}>Show all</button></div>
    </div></details>`;
}
function setAgentFilters(list){
  agentFilters = [...new Set((list || []).filter(Boolean))];
  try { localStorage.setItem('propAgentFilter', JSON.stringify(agentFilters)); } catch(e) {}
  renderAgentFilter();
  applyFilters();
}
function setAgentFilter(v){ setAgentFilters(v ? [v] : []); }
function setAgentAccessFilter(v){ agentAccessFilter = v; try { sessionStorage.setItem('pin.props.tab', v); } catch(e) {} renderAgentFilter(); applyFilters(); }
function toggleAgentFilter(v){ setAgentFilters(agentFilters.includes(v) ? agentFilters.filter(x => x !== v) : [...agentFilters, v]); }
document.addEventListener('click', e => {
  const open = document.querySelector('details.agf-d[open]');
  if(open && !open.contains(e.target)){ open.open = false; agentPopOpen = false; }
});
// The property's agents (agent layer): ONE primary agent and any number of co-agents, saved by the
// server (/api/agent "assign"), which keeps the history, moves the property's enquiries to its new
// agents and rebuilds their copies. Below them, who else was given this property's details through
// an approved request — with Hide number / Take back for admins.
const coAgentsOfProp = p => [...new Set([...(Array.isArray(p.secondaryAgents) ? p.secondaryAgents : []), p.secondaryAgent].filter(Boolean).map(e => String(e).toLowerCase()))].filter(e => e !== String(p.assignedAgent || '').toLowerCase());
async function agentApi(action, body){
  const token = window.dashboardAuth && await window.dashboardAuth.getIdToken();
  const r = await fetch('/api/agent', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ action, ...body }) });
  const j = await r.json().catch(() => ({}));
  if(!r.ok || j.ok === false) throw new Error(j.error || ('HTTP ' + r.status));
  return j;
}
let propAccess = { id: null, data: null, busy: false };
function renderPropAgents(p){
  const el = document.getElementById('dpAgents');
  if(!el || !p) return;
  if(window.PinAgent){ el.innerHTML = window.PinAgent.agentsLine(p); return; }
  if(!propTeam.length) loadPropTeam();
  const primary = String(p.assignedAgent || '').toLowerCase();
  const co = coAgentsOfProp(p);
  const withCurrent = list => [...new Set([...list.filter(Boolean), ...propTeam])];
  const opts = (list, value) => list.map(e => `<option value="${escapeHtml(e)}"${value === e ? ' selected' : ''}>${escapeHtml(agentNameOf(e))}</option>`).join('');
  const addable = withCurrent([]).filter(e => e !== primary && !co.includes(e));
  const isAdmin = !!(window.PinAccess && window.PinAccess.role === 'admin');
  el.innerHTML = `
    <div class="dp-agent"><span class="dp-agent-l">Primary agent</span><select class="dp-agent-sel${primary ? '' : ' empty'}" onchange="assignPropertyAgents(this.value, null)" aria-label="Primary agent">
      <option value="">Unassigned</option>${opts(withCurrent([primary]), primary)}</select></div>
    <div class="dp-agent dp-coagents"><span class="dp-agent-l">Co-agents</span>
      ${co.map(e => `<span class="dp-chip">${escapeHtml(agentNameOf(e))}<button type="button" aria-label="Remove ${escapeHtml(agentNameOf(e))}" onclick="assignPropertyAgents(null, ${escapeHtml(JSON.stringify(co.filter(x => x !== e)))})">✕</button></span>`).join('')}
      ${primary ? `<select class="dp-agent-sel empty dp-add" onchange="if(this.value) assignPropertyAgents(null, ${escapeHtml(JSON.stringify(co))}.concat(this.value))" aria-label="Add a co-agent"><option value="">+ Add co-agent</option>${opts(addable, '')}</select>` : '<span class="dp-agent-by">Pick the primary agent first</span>'}
    </div>
    ${p.agentsSetBy ? `<span class="dp-agent-by">set by ${escapeHtml(agentNameOf(p.agentsSetBy))}</span>` : ''}
    <div class="dp-access" id="dpAccess">${renderPropAccess(p, isAdmin)}</div>`;
  if(propAccess.id !== p.id){ propAccess = { id: p.id, data: null, busy: false }; loadPropAccess(p.id); }
}
function renderPropAccess(p, isAdmin){
  const d = propAccess.id === p.id ? propAccess.data : null;
  if(!d) return '';
  const fmt = t => t ? new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';
  // A partial answer (an older server, an error page) shows nothing rather than breaking the panel.
  const live = (d.grants || []).filter(g => g.live);
  const pend = (d.requests || []).filter(r => r.status === 'pending');
  if(!live.length && !pend.length && !(d.log || []).length) return '';
  const grantRow = g => `<li><b>${escapeHtml(g.agentName || agentNameOf(g.agentEmail))}</b> — details ${g.expiresAt ? 'until ' + fmt(g.expiresAt) : 'with no time limit'}${g.contactLive ? `; owner’s number ${g.contactExpiresAt ? 'until ' + fmt(g.contactExpiresAt) : 'shared'}` : ''}
    <span class="dp-agent-by">approved by ${escapeHtml(g.grantedByName || agentNameOf(g.grantedBy))}</span>
    ${isAdmin ? `<button type="button" class="dp-mini" onclick="changePropGrant('grant-extend','${escapeHtml(g.id)}')">Extend</button>${g.contactLive ? `<button type="button" class="dp-mini" onclick="changePropGrant('hide-contact','${escapeHtml(g.id)}')">Hide number</button>` : ''}<button type="button" class="dp-mini danger" onclick="changePropGrant('revoke','${escapeHtml(g.id)}')">Take back</button>` : ''}</li>`;
  return `<details class="dp-access-d"${live.length || pend.length ? ' open' : ''}><summary>Who else has access${live.length ? ` · ${live.length}` : ''}${pend.length ? ` · ${pend.length} waiting` : ''}</summary>
    ${live.length ? `<ul class="dp-access-l">${live.map(grantRow).join('')}</ul>` : '<p class="dp-agent-by">Nobody outside its agents.</p>'}
    ${pend.length ? `<p class="dp-agent-l" style="margin-top:8px">Waiting for a decision</p><ul class="dp-access-l">${pend.map(r => `<li><b>${escapeHtml(r.requesterName)}</b> asked ${fmt(r.createdAt)}${r.reason ? ' — “' + escapeHtml(r.reason) + '”' : ''}${isAdmin ? ` <a class="dp-mini" href="myday.html?req=${encodeURIComponent(r.id)}">Decide</a>` : ''}</li>`).join('')}</ul>` : ''}
    ${(d.log || []).length ? `<p class="dp-agent-l" style="margin-top:8px">Agent history</p><ul class="dp-access-l">${d.log.slice(0, 8).map(x => `<li>${fmt(x.at)} — ${escapeHtml(agentHistoryLine(x))}${x.why ? ' <span class="dp-agent-by">(' + escapeHtml(x.why) + ')</span>' : ''}</li>`).join('')}</ul>` : ''}
  </details>`;
}
// "Swami made Rameez the primary agent and added Kavya as a co-agent" — not "Swami: Rameez".
function agentHistoryLine(x){
  const by = agentNameOf(x.by) || 'Someone';
  const from = x.from || { co: [] }, to = x.to || { co: [] };
  const parts = [];
  if((from.primary || null) !== (to.primary || null)) parts.push(to.primary ? (String(to.primary).toLowerCase() === String(x.by || '').toLowerCase() ? 'made themselves the primary agent' : `made ${agentNameOf(to.primary)} the primary agent`) : 'removed the primary agent');
  const added = (to.co || []).filter(e => !(from.co || []).includes(e)), gone = (from.co || []).filter(e => !(to.co || []).includes(e));
  if(added.length) parts.push('added ' + added.map(agentNameOf).join(', ') + ' as co-agent' + (added.length > 1 ? 's' : ''));
  if(gone.length) parts.push('took ' + gone.map(agentNameOf).join(', ') + ' off as co-agent' + (gone.length > 1 ? 's' : ''));
  return by + ' ' + (parts.length ? parts.join(' and ') : 'changed the agents');
}
async function loadPropAccess(id){
  try {
    const d = await agentApi('property-access', { id });
    if(propAccess.id !== id) return;
    propAccess.data = d;
    const p = properties.find(x => x.id === id);
    const box = document.getElementById('dpAccess');
    if(p && box) box.innerHTML = renderPropAccess(p, !!(window.PinAccess && window.PinAccess.role === 'admin'));
  } catch(e) { /* the panel is extra: the agents above still work */ }
}
async function changePropGrant(action, grantId){
  if(action === 'revoke' && !confirm('Take back this agent’s access to the property? They are told in Messages.')) return;
  if(action === 'hide-contact' && !confirm('Stop sharing the owner’s number with this agent? They keep the other details.')) return;
  let extra = {};
  if(action === 'grant-extend'){
    const v = prompt('Extend the details from now for how many days? (1, 3 or 7 — leave empty for no limit)', '3');
    if(v === null) return;
    if(String(v).trim()) { const n = Number(v); if(![1, 3, 7].includes(n)) { showToast('Pick 1, 3 or 7 days'); return; } extra = { days: n }; }
  }
  try { await agentApi(action, { grantId, ...extra }); showToast(action === 'revoke' ? 'Access taken back' : action === 'grant-extend' ? 'Access extended' : 'Owner’s number hidden'); }
  catch(e) { showToast('✗ ' + e.message); }
  propAccess.id = null;
  renderPropAgents(properties.find(x => x.id === currentDetailId));
}
// primary: a new primary (or '' to clear), null = unchanged. co: the new co-agent list, null = unchanged.
async function assignPropertyAgents(primary, co){
  const p = properties.find(x => x.id === currentDetailId);
  if(!p) return;
  const before = { a: p.assignedAgent || null, co: coAgentsOfProp(p), s: p.secondaryAgent || null };
  // Changing who works a property moves its enquiries too: said before it happens.
  const curPrimary = String(p.assignedAgent || '').toLowerCase();
  if(primary !== null && String(primary || '').toLowerCase() !== curPrimary){
    const msg = !primary
      ? `Remove ${agentNameOf(curPrimary)} as the primary agent${before.co.length ? ' (' + (before.co.length === 1 ? 'the co-agent ' : 'the co-agents ') + before.co.map(agentNameOf).join(', ') + (before.co.length === 1 ? ' goes' : ' go') + ' too)' : ''}? The property's enquiries stop reaching them.`
      : curPrimary ? `Make ${agentNameOf(primary)} the primary agent instead of ${agentNameOf(curPrimary)}? The property's enquiries move with it.` : null;
    if(msg && !confirm(msg)){ renderPropAgents(p); return; }
  }
  if(co !== null){
    const gone = before.co.filter(e => !co.map(x => String(x).toLowerCase()).includes(e));
    if(gone.length && !confirm(`Take ${gone.map(agentNameOf).join(', ')} off this property? They stop seeing it in full, and its enquiries.`)){ renderPropAgents(p); return; }
  }
  const nextPrimary = primary === null ? String(p.assignedAgent || '').toLowerCase() : String(primary || '').toLowerCase();
  let nextCo = co === null ? before.co : co.map(e => String(e).toLowerCase());
  nextCo = [...new Set(nextCo)].filter(e => e && e !== nextPrimary);
  if(!nextPrimary) nextCo = [];
  p.assignedAgent = nextPrimary || null; p.secondaryAgents = nextCo; p.secondaryAgent = nextCo[0] || null;
  p.agentsSetAt = Date.now(); p.agentsSetBy = myEmail() || null;
  renderPropAgents(p);
  try {
    await agentApi('assign', { propertyId: p.id, primary: nextPrimary, coAgents: nextCo });
    showToast(p.assignedAgent ? `Agents: ${agentNameOf(p.assignedAgent)}${nextCo.length ? ' + ' + nextCo.map(agentNameOf).join(', ') : ''}` : 'Agents cleared');
  } catch(e) {
    p.assignedAgent = before.a; p.secondaryAgents = before.co; p.secondaryAgent = before.s;
    renderPropAgents(p);
    showToast('✗ Could not save the agents — ' + e.message);
  }
  propAccess.id = null;
  renderAgentFilter();
  applyFilters();
}
// Kept for anything that still calls the old one-at-a-time picker.
function setPropertyAgent(which, value){
  const p = properties.find(x => x.id === currentDetailId);
  if(!p) return;
  if(which === 'primary') return assignPropertyAgents(value || '', null);
  return assignPropertyAgents(null, value ? [value] : []);
}

function applyFilters(){
  // The quick bar at the top of the page still filters first — it is faster
  // to read than any panel and people use it constantly.
  // What else narrows the page (favourites, an agent's Mine / Shared / All, the agent filter) — the
  // category counts are counted over exactly this, so a number always matches what a tap shows.
  const pool = properties.filter(p => {
    if(showFavOnly && !favorites.includes(p.id)) return false;
    if(window.PinAgent){ const f = agentQuerying() ? 'all' : currentAgentAccess(); if(f !== 'all' && agentAccessOf(p) !== f) return false; }
    else if(!agentFilterPasses(p)) return false;
    return true;
  });
  renderCatRows(pool);
  let base = window.PinCategory ? pool.filter(p => PinCategory.passes(PinCategory.classify(p), catSel)) : pool;

  const text = (currentSearch || '').trim();
  const advanced = window.PinAdvanced ? PinAdvanced.query() : null;
  let res;
  if(text || advanced){
    if(!searchGaz) searchGaz = PinSearch.buildGazetteer(properties);
    let hits = PinSearch.search(base, { text, advanced, gazetteer: searchGaz });
    // ── The hybrid layer ──
    //
    // PinSearch decides WHICH properties answer the query and its contract is
    // untouched: every clause must still hold, so a filter an agent set is
    // never quietly widened. What it cannot do is order what it has already
    // decided to keep by how well the property reads against the whole
    // sentence. PinMatch.fuse re-ranks that same set by Reciprocal Rank
    // Fusion of the lexical order with a concept-vector order — which
    // combines two rankings without needing their scores on one scale, and
    // is why no magic multiplier appears here.
    //
    // Recall is handled separately and visibly, by renderNearMisses below.
    if(text && window.PinMatch){
      try { hits = PinMatch.fuse(hits, base, text); } catch(e) { /* ranking is a bonus, never a blocker */ }
    }
    searchResults = new Map(hits.map(h => [h.p.id, h]));
    res = hits.map(h => h.p);
  } else {
    searchResults = null;
    res = base;
  }

  // Best match is the default the moment there is something to rank by, and
  // reverts to the person's chosen sort as soon as the query is cleared.
  const sortSel = document.getElementById('sortSel');
  const relevanceOption = sortSel && sortSel.querySelector('option[value="relevance"]');
  if(relevanceOption) relevanceOption.disabled = !text;
  let sort = currentSort;
  if(text && (sort === 'newest' || sort === 'relevance')) sort = 'relevance';
  if(!text && sort === 'relevance') sort = 'newest';

  if(sort==='relevance'){ /* already ordered by score */ }
  else if(sort==='price-low') res = res.slice().sort((a,b)=>priceValue(a)-priceValue(b));
  else if(sort==='price-high') res = res.slice().sort((a,b)=>priceValue(b)-priceValue(a));
  // String()-wrapped because the brochure pipeline only guarantees the fields
  // it computes itself — name comes through from the source JSON and can be
  // absent, which used to throw here and take the entire grid down with it.
  else if(sort==='name') res = res.slice().sort((a,b)=>String(a.name||'').localeCompare(String(b.name||'')));
  else if(sort==='newest') res = res.slice().sort((a,b)=>insertValue(b)-insertValue(a));
  else if(sort==='oldest') res = res.slice().sort((a,b)=>insertValue(a)-insertValue(b));

  if(sortSel && sortSel.value !== sort) sortSel.value = sort;
  filteredProperties = res;
  if(window.PinAgent) renderAgentFilter();   // a search shows All as the list it looked through
  if(window.PinAdvanced){ PinAdvanced.renderChipsOnly(); PinAdvanced.updateCount(); }
  renderGrid();
  renderNearMisses(base, text, res);
  renderMatchHint(text);
  // The map shows exactly what the grid shows — one filter state, two
  // renderings of it. A map with its own idea of which properties count
  // would be a second source of truth on the same screen.
  if(window.PinMapView && PinMapView.state.booted) PinMapView.refresh();
}

// ═══════ MAP VIEW ═══════
//
// The page's side of map-assets/map-view.js: it owns the data and the
// persistence, the view owns the drawing. Booted once, after the first
// snapshot lands, because a map of nothing is a map nobody can read.
let mapViewBooted = false;

// Who placed a pin is worth recording, and the only place the email arrives
// is the auth callback. auth.js defines it, nav-boot.js wraps it after this
// file loads, so chaining here is safe and both wrappers still run.
let signedInEmail = null;
(function captureUser(){
  const prior = window.onDashboardAuthChange;
  window.onDashboardAuthChange = function(user){
    signedInEmail = (user && user.email) || null;
    return typeof prior === 'function' ? prior.apply(this, arguments) : undefined;
  };
})();

function bootMapView(){
  if(mapViewBooted || !window.PinMapView || !properties.length) return;
  mapViewBooted = true;
  PinMapView.boot({
    properties: () => properties,
    filtered: () => filteredProperties,
    user: () => signedInEmail,
    // Whatever price ceiling the agent already set in Advanced Search, so
    // "what else is near here under 3 crore" does not have to be eyeballed
    // off the list.
    priceCap: () => {
      try {
        const q = window.PinAdvanced && PinAdvanced.query();
        const rule = q && (q.rules || []).find(r => r.field === 'price' && r.max !== '' && r.max != null);
        const v = rule ? Number(rule.max) : NaN;
        return isFinite(v) && v > 0 ? v : null;
      } catch (e) { return null; }
    },
    onOpenProperty: id => openDetail(id),
    // A dropped pin is a normal property edit: the same merge-save every
    // other field uses, so it lands in the change log and cannot be undone
    // by a Sync from Sheet (the sheet has no column for `geo`).
    savePatch: (id, patch) => {
      const p = properties.find(x => x.id === id);
      if(!p) return;
      Object.assign(p, patch);
      if(window.dashboardFirebase && window.dashboardFirebase.saveProperty){
        window.dashboardFirebase.saveProperty(Object.assign({ id }, patch), { partial: true })
          .catch(e => { console.error('pin save failed:', e); showToast && showToast('Could not save the pin — it is on screen but not stored.'); });
      }
    }
  });
  PinMapView.initResizer();
  PinMapView.applyMode();
  PinMapView.refresh();
}

// ═══════ CLOSE MATCHES ═══════
//
// The honest answer to "nothing found", and the more useful answer to "six
// found": a property that satisfies four of a client's five conditions is
// exactly the one an agent wants to see, with the fifth named so they know
// what they are conceding before they pick up the phone.
//
// Deliberately BELOW the grid and never mixed into it. A near-miss is a
// different claim from a hit, and a search that silently relaxes a filter
// somebody set is a search people stop believing.
// The seller board's cards, read once on the first search and again if the last read is old: they
// are suggestions beside the results, never part of them.
let sellerQueue = null, sellerQueueAt = 0, sellerQueueLoading = false, sellerQueueFailedAt = 0, lastNearArgs = null;
// Whether the quick bar leaves room for a card at all: Ready only and Favourites never hold one.
const queueAllowed = () => currentStatus !== 'ready' && !showFavOnly;
function ensureSellerQueue(){
  const fresh = sellerQueue && Date.now() - sellerQueueAt < 3 * 60 * 1000;
  // A failed read (offline, not signed in yet) is tried again after 30 s, not kept as "nothing".
  const cooling = Date.now() - sellerQueueFailedAt < 30 * 1000;
  if(fresh || cooling || sellerQueueLoading || !queueAllowed() || !window.dashboardFirebase || !window.dashboardFirebase.sellerQueue) return;
  sellerQueueLoading = true;
  window.dashboardFirebase.sellerQueue()
    .then(list => { sellerQueue = list || []; sellerQueueAt = Date.now(); sellerQueueFailedAt = 0; return true; })
    .catch(e => {
      sellerQueueFailedAt = Date.now();
      if(!e || e.message !== 'not-ready') console.warn('Seller board suggestions could not be read:', e);
      return false;
    })
    .then(got => {
      sellerQueueLoading = false;
      if(got && lastNearArgs && !briefOn) renderNearMisses(lastNearArgs[0], lastNearArgs[1], lastNearArgs[2]);
    });
}

// The seller board's cards that answer this search, as upcoming suggestions.
function queuedFor(text){
  if(!window.PinQueue || !sellerQueue || !queueAllowed()) return [];
  try {
    return PinQueue.search(sellerQueue, properties, {
      text, advanced: window.PinAdvanced ? PinAdvanced.query() : null, gazetteer: searchGaz, type: currentType
    }).filter(h => agentFilterPasses(h.p));
  } catch(e) { return []; }
}

// The search box searches this inventory. A sentence that asks for CLIENTS, or reads as a whole
// requirement, is better answered by the Match page — which also looks at the Shoot board, seller
// enquiries and agent submissions, and at every client in the CRM — so it says so, with the query
// carried over. Read by the same parser the Match page uses (PinSources.parseSmartQuery).
function renderMatchHint(text){
  const el = document.getElementById('matchHint');
  if(!el) return;
  if(!text || briefOn || !window.PinSources || !window.PinMatch){ el.hidden = true; el.innerHTML = ''; return; }
  let q, facts = 0;
  try {
    q = PinSources.parseSmartQuery(text);
    const r = PinMatch.briefProfile(q.text, {});
    facts = [r.deal, r.budget, r.localities, r.bhk, r.types, r.size].filter(Boolean).length;
  } catch(e) { el.hidden = true; return; }
  const href = 'match.html?q=' + encodeURIComponent(text);
  const msg = q.direction === 'clients' ? 'Looking for <b>clients</b>? This box searches properties.'
    : q.direction === 'demand' ? 'That is a question about <b>seller enquiries with matching buyers</b>.'
    : facts >= 2 ? 'Also check the <b>Shoot board, seller enquiries and agent submissions</b> for this requirement.' : '';
  if(!msg){ el.hidden = true; el.innerHTML = ''; return; }
  el.innerHTML = `<span>${msg}</span><a href="${href}" target="_blank" rel="noopener">Search it in Match →</a>`;
  el.hidden = false;
}

function renderNearMisses(base, text, shown){
  const el = document.getElementById('nearMisses');
  if(!el) return;
  lastNearArgs = [base, text, shown];
  if(!text || briefOn){ el.hidden = true; el.innerHTML = ''; return; }
  ensureSellerQueue();
  // Properties still on the seller board, not in this dashboard yet: offered as upcoming. Worked out
  // before anything else, so a small dashboard (or a narrow Type pick) still shows them.
  const queuedAll = queuedFor(text);
  const queued = queuedAll.filter(h => !h.p.newSeller).slice(0, 8);
  const sellersNew = queuedAll.filter(h => h.p.newSeller).slice(0, 8);
  // Three groups, each under the exact hits and each saying why it is there:
  //   nearby areas — the area is relaxed to places a few km away; everything else still holds
  //   almost match — meets most of the clauses, the missing ones named
  //   reads like   — same idea in other words (concept match), facets still holding
  let nearby = [], near = [], similar = [];
  const taken = shown.slice();
  const canMatch = !!window.PinMatch && base.length >= 2;
  if(canMatch){
  try { nearby = PinMatch.nearbyAreas(base, text, { gazetteer: searchGaz, exclude: taken, limit: 8 }); } catch(e) { nearby = []; }
  nearby.forEach(n => taken.push(n.p));
  try { near = PinMatch.nearMisses(base, text, { gazetteer: searchGaz, exclude: taken, limit: 8, skipAreaOnly: true }); } catch(e) { near = []; }
  near.forEach(n => taken.push(n.p));
  try { similar = PinMatch.similarTo(base, text, { gazetteer: searchGaz, exclude: taken, floor: 0.15, limit: 6 }); } catch(e) { similar = []; }
  }
  if(!queued.length && !sellersNew.length && !nearby.length && !near.length && !similar.length){ el.hidden = true; el.innerHTML = ''; return; }

  const name = p => { const e = esc(p); return (e.propertyCode ? e.propertyCode + ' — ' : '') + e.name; };
  const km = k => k < 1 ? 'under 1 km' : (Math.round(k * 10) / 10) + ' km';
  const row = (p, pill, mid, tail, tailCls) => `
      <button type="button" class="nm-row" onclick="openDetail(${escapeHtml(JSON.stringify(String(p.id)))})">
        <span class="nm-met">${pill}</span>
        <span class="nm-nm">${name(p)}</span>
        <span class="${tailCls || 'nm-why'}">${tail}</span>
      </button>`;
  // When the grid is empty, the first group says so — once.
  let noneLeft = !shown.length;
  const none = () => { if(!noneLeft) return ''; noneLeft = false; return 'Nothing matches exactly. '; };
  const parts = [];
  if(queued.length){
    parts.push(`<div class="nm-grp">
      <div class="nm-hd">${escapeHtml(none())}${queued.length} still on the seller board</div>
      <div class="nm-sub">Not in the Property Dashboard yet — the shoot, edit or brochure is still to finish — so they can be suggested as upcoming. Open the card to see where it stands.</div>
      <div class="nm-list">${queued.map(h => {
        const p = h.p, e = esc(p);
        const shoot = p.shootAt && Number(p.shootAt) > Date.now() - 86400000
          ? 'shoot ' + new Date(Number(p.shootAt)).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '';
        const away = h.km != null ? `${h.where} · ${km(h.km)} from ${h.from}` : '';
        const bits = [p.stageName, shoot, away || p.location, p.config, p.startingPrice].filter(Boolean).map(escapeHtml).join(' · ');
        return `<a class="nm-row nm-q" href="propertytrack.html?listing=${encodeURIComponent(p.listingId)}" target="_blank" rel="noopener">
          <span class="nm-up">Upcoming : not in Property Dashboard</span>
          <span class="nm-nm">${e.propertyCode ? e.propertyCode + ' — ' : ''}${e.name}</span>
          <span class="nm-why">${bits} · Open seller board →</span>
        </a>`; }).join('')}</div>
    </div>`);
  }
  if(sellersNew.length){
    const intentOf = i => i === 'sell' ? 'Selling' : i === 'rent_out' ? 'Renting out' : '';
    parts.push(`<div class="nm-grp">
      <div class="nm-hd">${escapeHtml(none())}${sellersNew.length} new seller${sellersNew.length === 1 ? '' : 's'}, not yet on the board</div>
      <div class="nm-sub">Owners who have called in about a property like this and have no card on the seller board yet. Only what they told us so far — confirm before offering it.</div>
      <div class="nm-list">${sellersNew.map(h => {
        const p = h.p;
        const away = h.km != null ? `${h.where} · ${km(h.km)} from ${h.from}` : '';
        const bits = [intentOf(p.intent), away, p.startingPrice, p.createdAt ? 'called ' + new Date(Number(p.createdAt)).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '']
          .filter(Boolean).map(escapeHtml).join(' · ');
        return `<a class="nm-row nm-q nm-s" href="propertytrack.html?nav=sellers" target="_blank" rel="noopener">
          <span class="nm-up nm-up-new">New seller · not yet on the board</span>
          <span class="nm-nm">${escapeHtml(p.name)}</span>
          <span class="nm-why">${bits ? bits + ' · ' : ''}Open the sellers list →</span>
        </a>`; }).join('')}</div>
    </div>`);
  }
  if(nearby.length){
    const from = [...new Set(nearby.map(n => n.from))].slice(0, 3).join(', ');
    parts.push(`<div class="nm-grp">
      <div class="nm-hd">${escapeHtml(none())}${nearby.length} in nearby areas</div>
      <div class="nm-sub">Close to ${escapeHtml(from)} (straight-line distance). Everything else you typed still holds; only the area is wider.</div>
      <div class="nm-list">${nearby.map(n => row(n.p, escapeHtml(km(n.km)), '',
        `${escapeHtml(n.where)} · ${escapeHtml(km(n.km))} from ${escapeHtml(n.from)}`)).join('')}</div>
    </div>`);
  }
  if(near.length){
    parts.push(`<div class="nm-grp">
      <div class="nm-hd">${escapeHtml(noneLeft ? (noneLeft = false, `Nothing has all of that — but ${near.length} come close`) : `${near.length} more almost match`)}</div>
      <div class="nm-sub">Each of these meets most of what you typed. What it is missing is named against it.</div>
      <div class="nm-list">${near.map(n => row(n.p, `${n.met}/${n.of}`, '',
        `missing <b>${escapeHtml(n.missing.join(' · '))}</b>`, 'nm-miss')).join('')}</div>
    </div>`);
  }
  if(similar.length){
    parts.push(`<div class="nm-grp">
      <div class="nm-hd">${similar.length} that read like your search</div>
      <div class="nm-sub">They do not contain your words, but their description points the same way. Rent/sale, type and status still hold; area and size are not checked.</div>
      <div class="nm-list">${similar.map(n => row(n.p, 'related', '',
        n.why.length ? escapeHtml(n.why.join(' · ')) : escapeHtml(esc(n.p).location || ''))).join('')}</div>
    </div>`);
  }
  el.hidden = false;
  el.innerHTML = `<div class="nm">${parts.join('')}</div>`;
}

// ═══════ CLIENT BRIEF ═══════
//
// The search box takes what an agent can say in one line. Advanced Search
// takes a brief with several parts. This takes what the CLIENT said, in the
// client's words, and ranks the whole inventory against it — the same engine,
// the same weights and the same explanations as the lead panel in the CRM,
// so a brief typed here and a lead stored there cannot disagree about a
// property.
//
// It is a ranking, not a filter: nothing is excluded for missing one thing,
// it just scores lower and says why. That is the difference between "no
// results" and "here are the four nearest, and what each one costs you".
let briefOn = false;

function openBrief(){
  const bar = document.getElementById('briefBar');
  if(!bar) return;
  const wasOpen = !bar.hidden;
  bar.hidden = false;
  briefSay('');
  // The button is in a sticky header that stays put however far down the
  // page you are, but the box it opens is in the content — so pressing it
  // after scrolling opened a panel somewhere above the viewport and looked
  // like nothing had happened. Bring it to where the agent is looking.
  bar.scrollIntoView({ block: 'center', behavior: wasOpen ? 'auto' : 'smooth' });
  const t = document.getElementById('briefText');
  if(t) t.focus({ preventScroll: true });
}
function closeBrief(){
  const bar = document.getElementById('briefBar');
  if(bar) bar.hidden = true;
  clearBrief();
}
// Whatever view the brief interrupted, put it back.
let briefRestoreMode = null;
function clearBrief(){
  briefOn = false;
  briefSay('');
  const r = document.getElementById('briefResults');
  if(r){ r.hidden = true; r.innerHTML = ''; }
  const meta = document.querySelector('.gmeta');
  if(meta) meta.style.display = '';
  // The map view owns whether the card grid is shown — setting pgrid's
  // display straight from here put the grid back UNDERNEATH a map that was
  // still open, which is the same two-result-sets problem in reverse.
  if(briefRestoreMode && window.PinMapView && typeof PinMapView.setMode === 'function'){
    const back = briefRestoreMode; briefRestoreMode = null;
    PinMapView.setMode(back);
  } else {
    document.getElementById('pgrid').style.display = '';
  }
  applyFilters();
}

// Nothing happening when a button is pressed is the worst outcome available:
// the agent cannot tell an empty box from a broken feature, and both used to
// return silently from here.
function briefSay(msg){
  const m = document.getElementById('briefMsg');
  if(!m) return;
  m.hidden = !msg;
  m.textContent = msg || '';
}

function runBrief(){
  const t = document.getElementById('briefText');
  const text = t ? t.value.trim() : '';
  if(!text){
    briefSay('Type what the client asked for first — an area, a budget or "3BHK" is enough to rank the whole inventory.');
    if(t) t.focus();
    return;
  }
  if(!window.PinMatch || !window.PinMatchPanel){
    briefSay('The matching engine has not loaded. Reload the page and try again.');
    return;
  }
  const el = document.getElementById('briefResults');
  if(!el) return;
  briefSay('');

  // One set of results on screen, not two.
  //
  // This hid the card grid and said so in a comment — "two result sets on one
  // screen, ordered differently, is a way to misread both" — but it never
  // hid the MAP. Run a brief with Split or Map open and the map stayed put
  // with the ranked list stacked underneath it, each showing a different set
  // in a different order. The brief is a ranked list, so it switches to the
  // list view and the map goes away until it is cleared.
  if(window.PinMapView && typeof PinMapView.setMode === 'function'){
    const shell = document.getElementById('mapShell');
    if(shell && !shell.hidden){ briefRestoreMode = (window.PinMapView.mode && PinMapView.mode()) || 'split'; PinMapView.setMode('list'); }
  }

  briefOn = true;
  // The ranked list replaces the grid rather than sitting beside it: two
  // result sets on one screen, ordered differently, is a way to misread both.
  document.getElementById('pgrid').style.display = 'none';
  document.getElementById('noRes').style.display = 'none';
  const nm = document.getElementById('nearMisses');
  if(nm){ nm.hidden = true; nm.innerHTML = ''; }
  const meta = document.querySelector('.gmeta');
  if(meta) meta.style.display = 'none';
  el.hidden = false;

  const req = PinMatch.briefProfile(text, { inventory: properties });
  const matches = PinMatch.propertiesFor(req, properties, {
    includeVetoed: true, minPct: 35, limit: 40
  });
  const live = matches.filter(m => !m.vetoed).length;

  el.innerHTML = `<div class="brief-on">
      <span class="brief-on-l">Matching</span>
      <span class="brief-on-t">${escapeHtml(text)}</span>
      <button type="button" class="pm-link" onclick="clearBrief()">Clear</button>
    </div><div id="briefList"></div>`;

  PinMatchPanel.render(document.getElementById('briefList'), matches, {
    fold: true,
    title: live === 1 ? '1 property worth sending' : `${live} properties worth sending`,
    subtitle: `out of ${properties.length} in the inventory`,
    empty: 'Nothing in the inventory answers this brief. The ruled-out list below says why for each one'
      + ' — which is the brief to go sourcing against.',
    shape: m => ({
      code: m.property.code || '',
      name: m.p.name || m.p.id,
      sub: [m.p.location, m.p.config,
        m.property.priceLo != null ? PinMatch.priceLabel(m.property) : m.p.startingPrice
      ].filter(Boolean).join(' · '),
      actions: [{ id:'open', key:m.p.id, label:'Open property →', primary:true }]
    }),
    onAction: (act, key) => { if(act === 'open') openDetail(key); }
  });
}

// ═══════ GRID ═══════
// Areas arrive from the sheet both ways — "2505 Sq.Ft" and a bare "1161-2960"
// — so the column disagreed with itself. A value that is nothing but digits,
// separators and a range dash gets the unit; anything else (already has one,
// or says "GF-5275") is left exactly as the sheet has it, because guessing at
// those would be inventing a unit for data that means something else.
function withSqft(v) {
  const t = String(v == null ? '' : v).trim();
  if (!t) return '—';
  return /^[\d.,]+(?:\s*[-–—to]+\s*[\d.,]+)?$/i.test(t) ? t + ' Sq.Ft.' : t;
}
function renderGrid(){
  const grid = document.getElementById('pgrid');
  const noRes = document.getElementById('noRes');
  const rCnt = document.getElementById('rCnt');
  if(filteredProperties.length===0){
    grid.innerHTML=''; noRes.style.display='block';
    const sub = document.querySelector('.nores-s');
    const title = document.querySelector('.nores-t');
    // An agent's own list (or what is shared with them) being empty is not a search that missed.
    const agentEmpty = window.PinAgent && !(currentSearch || '').trim() && !(window.PinAdvanced && PinAdvanced.isActive()) && currentAgentAccess() !== 'all';
    if(title) title.textContent = agentEmpty ? (currentAgentAccess() === 'mine' ? 'No properties are assigned to you yet' : 'Nothing is shared with you right now') : 'No properties match your search';
    if(sub && agentEmpty){
      sub.innerHTML = currentAgentAccess() === 'mine'
        ? 'An admin makes you a property’s agent on its page. Meanwhile, <b>All</b> shows every property — open a locked one to ask for its details.'
        : 'Open a locked property in <b>All</b> and ask for its details — once approved, it shows here.';
    } else if(sub){
      const advOn = window.PinAdvanced && PinAdvanced.isActive();
      sub.innerHTML = advOn
        ? 'Try removing a filter — or switch the panel to <b>ANY filter</b> to widen the search.'
        : 'Try fewer words, or open <b>Advanced</b> to pick from what the inventory actually has.';
    }
    rCnt.innerHTML='<b>0</b> properties'; return;
  }
  noRes.style.display='none';
  const q = (currentSearch||'').trim();
  const advOn = window.PinAdvanced && PinAdvanced.isActive();
  const dupN = window.PinAgent ? 0 : duplicateRecords.length;
  rCnt.innerHTML = `Showing <b>${filteredProperties.length}</b> of ${properties.length} properties`
    + (dupN ? ` <button type="button" class="dup-note" onclick="showDuplicates()" title="Records that look like the same property entered twice. Nothing has been hidden — open this to check them.">${dupN} possible duplicate${dupN > 1 ? 's' : ''}</button>` : '')
    + (q ? ` for <b>${escapeHtml(q)}</b>` : '')
    + (advOn ? ` with <b>${PinAdvanced.chips().length}</b> filter${PinAdvanced.chips().length===1?'':'s'}` : '');
  grid.innerHTML = filteredProperties.map(p => {
    const e = esc(p);
    const fav = favorites.includes(p.id);
    const sel = selectedProperties.has(p.id);
    const isSoldOut = !!p.soldOut;
    const priceLong = String(p.startingPrice || '').length > 28;
    const pType = p.type||'';
    const typeBadge = pType.includes('Plot')?'bs':pType.includes('Villa')||pType.includes('House')?'bp':'bb';
    const locked = !!window.PinAgent && p._access === 'summary';
    const agentName = p._primaryName || (p.assignedAgent ? agentNameOf(p.assignedAgent) : '');
    return `
    <div class="card ${isSoldOut?'sold-out':''}${locked?' ag-locked':''}">
      <div class="card-bar ${isReady(p)?'rtm':'uc'}"></div>
      ${isSoldOut?'<div class="sold-out-overlay"><div class="sold-out-overlay-text">SOLD OUT</div></div>':''}
      <div class="card-body" onclick="openDetail('${e.id}')">
        <div class="card-r1">
          <div>
            <div class="card-name" title="${e.name}">${e.propertyCode?`<span class="card-code-inline">${e.propertyCode}</span> — `:''}${e.name}</div>
            <div class="card-loc" title="${e.location || e.zone}">📍 ${e.location || e.zone}</div>
            <div class="card-agent${agentName ? '' : ' none'}">👤 ${agentName ? escapeHtml(agentName) + (coAgentsOfProp(p).length ? ' <span class="card-agent2">+ ' + coAgentsOfProp(p).map(e => escapeHtml(agentNameOf(e))).join(', ') + '</span>' : '') : 'Unassigned'}</div>
          </div>
          <div class="card-actions" onclick="event.stopPropagation()">
            <button class="card-action-btn card-share" onclick="sharePropertyLink('${e.id}',event)" title="Share internal link" aria-label="Share internal link">${PinPropertyView.SHARE_ICON}</button>
            <button class="card-action-btn card-star ${fav?'active':''}" onclick="toggleFavorite('${e.id}',event)" title="Save">★</button>
          </div>
        </div>
        <div class="badges">
          ${window.PinAgent ? agentBadge(p) : ''}
          ${isReady(p) || e.possession ? `<span class="badge ${isReady(p)?'bg':'ba'}">${isReady(p)?'✓ Ready to Move':'⏳ '+e.possession}</span>` : ''}
          ${e.config ? `<span class="badge ${typeBadge}" title="${e.config}">${e.config}</span>` : ''}
        </div>
        <div class="price-row">
          <div class="price-main-wrap">
            <div class="price-lbl">Starting Price</div>
            <div class="price-main${priceLong?' long':''}"${priceLong?` title="${e.startingPrice}"`:''}>${e.startingPrice}</div>
          </div>
          ${e.pricePerSqft?`<div class="price-psf"><div class="price-lbl">Per SqFt</div>${e.pricePerSqft}</div>`:''}
        </div>
        <div class="card-stats">
          <div class="cst"><div class="cst-l">Area</div><div class="cst-v">${withSqft(e.sqftRange)}</div></div>
          <div class="cst"><div class="cst-l">Type</div><div class="cst-v">${e.type}</div></div>
        </div>
        ${matchWhy(p)}
        <div class="card-foot">
          <div class="card-bldr">${e.builder}</div>
          <div class="card-res" title="Brochure · Photos · Map Pin · Details">${PinPropertyView.resourceChips(p, true)}</div>
          <label class="card-cmp" onclick="event.stopPropagation()">
            <input type="checkbox" ${sel?'checked':''} onchange="toggleSelection('${e.id}',this)"> Compare
          </label>
        </div>
      </div>
      <div class="card-cta">
        ${p.contactNumber ? `<a href="tel:${encodeURIComponent(p.contactNumber)}" class="cta-btn cta-call" onclick="event.stopPropagation()">📞 Call</a>` : ''}
        <div class="cta-btn cta-view${locked ? ' cta-ask' : ''}" onclick="openDetail('${e.id}')">${locked ? '🔒 See summary →' : 'View Details →'}</div>
      </div>
    </div>`;
  }).join('');
}

// An agent's card says whose it is to them: theirs, shared with them (and until when), or locked.
function agentBadge(p){
  if(p._access === 'summary') return p._pending ? '<span class="badge ag-asked">⏳ Details requested</span>' : p._refused ? '<span class="badge ag-lock">🔒 Not approved — ask again</span>' : '<span class="badge ag-lock">🔒 Locked</span>';
  if(p._access === 'granted') return `<span class="badge ag-shared">Shared${p._grant && p._grant.until && window.PinAgent.until ? ' · ' + escapeHtml(window.PinAgent.until(p._grant.until)) : ''}</span>${p._pending ? '<span class="badge ag-asked">⏳ Asked for more</span>' : ''}`;
  // Their own: and how many buyers with other agents fit it (the Matches tab lists them).
  return `<span class="badge ag-mine">${p._access === 'co' ? 'Co-agent' : 'Mine'}</span>${p._matchN ? `<span class="badge ag-matchn" title="Buyers with other agents whose requirement fits this property — see the Matches tab">🎯 ${p._matchN} buyer${p._matchN === 1 ? '' : 's'} match</span>` : ''}`;
}

// One muted line per card while a query is live, naming the field that
// matched. It is the answer to "why is this one here" — which matters most
// for exactly the matches that are hardest to guess: a client's 1,518 sqft
// landing inside a project's 1,250–2,000 range, a locality found in the
// connectivity line rather than the address.
function matchWhy(p){
  if(!searchResults) return '';
  const hit = searchResults.get(p.id);
  if(!hit || !hit.reasons || !hit.reasons.length) return '';
  return `<div class="card-why">${escapeHtml(hit.reasons.join(' · '))}</div>`;
}

// ═══════ FAVORITES ═══════
function toggleFavorite(id,event){
  event.stopPropagation();
  const i = favorites.indexOf(id);
  if(i===-1){favorites.push(id);showToast('★ Added to favorites');}
  else{favorites.splice(i,1);showToast('Removed from favorites');}
  localStorage.setItem('pinFavorites',JSON.stringify(favorites));
  applyFilters();
}
function toggleFavFromDetail(){
  const id = currentDetailId;
  const i = favorites.indexOf(id);
  if(i===-1){favorites.push(id);showToast('★ Added to favorites');}
  else{favorites.splice(i,1);showToast('Removed from favorites');}
  localStorage.setItem('pinFavorites',JSON.stringify(favorites));
  document.getElementById('dpFav').classList.toggle('active',favorites.includes(id));
  document.getElementById('dpFav').textContent = favorites.includes(id)?'★ Saved':'★ Save';
}

// ═══════ MARKETING — read only, from the Shoot & Media board and Posting ═══════
// Where the property stands in marketing, without leaving it: its card on the board (the column it
// is in, the shoot), the seller's lead, and every post with its link. Read when the block is opened
// (a few reads), never on a page load; changed only on the board and in Posting.
const MK_CHANNELS = [['igStory','Insta Story'],['igReel','Insta Reel'],['fbReel','FB Reel'],['yt','YouTube']];
const MK_STATUS = { posted:'Posted', live:'Live', scheduled:'Scheduled', due:'Due', pending:'Pending', yet:'Yet to schedule', na:'N/A' };
const mkUrl = u => /^https?:\/\//i.test(String(u || '')) ? String(u) : '';
async function loadMarketing(id){
  const el = document.getElementById('dpMarketingBody');
  const p = properties.find(x => x.id === id);
  if(!el || !p) return;
  if(!window.dashboardFirebase || !window.dashboardFirebase.propertyMarketing){ el.innerHTML = '<div class="mk-none">Not available here.</div>'; return; }
  el.innerHTML = '<div class="mk-none">Loading…</div>';
  let m;
  try{ m = await window.dashboardFirebase.propertyMarketing(p.id, p.propertyCode); }
  catch(e){
    console.warn('marketing read failed', e);
    if(currentDetailId === id) el.innerHTML = `<div class="mk-none">Could not read it just now. <button type="button" class="mk-retry" onclick="loadMarketing('${escapeHtml(id)}')">Try again</button></div>`;
    return;
  }
  if(currentDetailId !== id) return;   // moved on to another property meanwhile
  const when = t => t ? new Date(t).toLocaleDateString('en-IN', { day:'numeric', month:'short' }) : '';
  const cards = m.cards.map(c => `<div class="mk-row">
      <div class="mk-main"><b>${escapeHtml(c.title || 'Card')}</b>${c.listingType && c.listingType !== 'normal' ? ` <span class="mk-tag">${escapeHtml(c.listingType === 'collab' ? 'Collab' : 'Exclusive')}</span>` : ''}
        <div class="mk-sub">${[c.stage ? 'In ' + escapeHtml(c.stage) : '', c.shootDoneAt ? 'Shot ' + when(c.shootDoneAt) : c.shootAt ? 'Shoot ' + when(c.shootAt) : 'No shoot booked'].filter(Boolean).join(' · ')}</div></div>
      <div class="mk-acts"><a href="propertytrack.html?listing=${encodeURIComponent(c.id)}" target="_blank" rel="noopener">Open card →</a>${c.leadId ? `<a href="crm.html?lead=${encodeURIComponent(c.leadId)}" target="_blank" rel="noopener">Seller lead →</a>` : ''}</div>
    </div>`).join('');
  const posts = m.posts.flatMap(r => [
    ...MK_CHANNELS.map(([k, label]) => { const c = (r.channels || {})[k]; return c && c.status && c.status !== 'na' ? { label, status: c.status === 'scheduled' && c.at && c.at <= Date.now() ? 'due' : c.status, url: mkUrl(c.url), at: c.liveAt || c.at } : null; }),
    ...[['acres99','99 Acres'],['website','Website']].map(([k, label]) => { const c = r[k]; return c && c.status && c.status !== 'na' ? { label, status: c.status, url: mkUrl(c.url), at: c.at } : null; })
  ].filter(Boolean).map(x => ({ ...x, round: r.repostOf ? 'repost' : '' })));
  const postRows = posts.map(x => `<div class="mk-post"><span>${escapeHtml(x.label)}${x.round ? ' <em>repost</em>' : ''}</span><span class="mk-st ${escapeHtml(x.status)}">${escapeHtml(MK_STATUS[x.status] || x.status)}${x.at ? ' · ' + when(x.at) : ''}</span>${x.url ? `<a href="${escapeHtml(x.url)}" target="_blank" rel="noopener noreferrer">Link →</a>` : '<span class="mk-nolink">no link</span>'}</div>`).join('');
  el.innerHTML = (cards || '<div class="mk-none">No card on the Shoot &amp; Media board for this property.</div>')
    + `<div class="mk-h">Posts</div>` + (postRows || '<div class="mk-none">Nothing in Posting for it yet.</div>');
}
window.loadMarketing = loadMarketing;

// ═══════ LEAD CRM ═══════
function openLeadCrm(id){
  const p = properties.find(x=>x.id===id);
  if(!p) return;
  window.location.href = 'crm.html?propertyId=' + id;
}

// ═══════ SOLD OUT ═══════
async function toggleSoldOut(id){
  if(officeOnly()) return;
  const p = properties.find(x=>x.id===id);
  if(!p) return;
  const prev = p.soldOut;
  // The opposite of what the button SHOWS — not of the record, which a sync or a colleague may have
  // changed since it was drawn (flipping that silently un-marked a property just marked sold).
  const btn = document.getElementById('dpSoldOut');
  p.soldOut = btn ? !btn.classList.contains('sold-out') : !p.soldOut;
  if(p.soldOut){
    document.getElementById('dpSoldOut').classList.add('sold-out');
    document.getElementById('dpSoldOut').textContent = '✓ Marked Sold Out';
  } else {
    document.getElementById('dpSoldOut').classList.remove('sold-out');
    document.getElementById('dpSoldOut').textContent = '🏷️ Mark Sold Out';
  }
  applyFilters();
  try{
    await window.dashboardFirebase.saveProperty(p);
    showToast(p.soldOut ? '✓ Property marked as Sold Out' : 'Property unmarked — Back to Active');
    recordChanges(p, 'update', [{
      field:'soldOut', label:'Sold Out',
      from: prev ? 'Yes' : 'No', to: p.soldOut ? 'Yes' : 'No'
    }]);
  }catch(e){
    p.soldOut = prev;
    document.getElementById('dpSoldOut').classList.toggle('sold-out', p.soldOut);
    document.getElementById('dpSoldOut').textContent = p.soldOut ? '✓ Marked Sold Out' : '🏷️ Mark Sold Out';
    applyFilters();
    showToast('✗ Update failed — check your connection and try again');
  }
}

// ═══════ SELECTION / COMPARE ═══════
function toggleSelection(id,cb){
  if(cb.checked) selectedProperties.add(id); else selectedProperties.delete(id);
  const t=document.getElementById('msToolbar');
  document.getElementById('msCount').textContent=selectedProperties.size;
  t.classList.toggle('active',selectedProperties.size>0);
}
function clearSelection(){
  selectedProperties.clear();
  document.querySelectorAll('.card-cmp input').forEach(c=>c.checked=false);
  document.getElementById('msToolbar').classList.remove('active');
}
function compareSelected(){
  if(selectedProperties.size<2){showToast('Select at least 2 properties to compare');return;}
  const comp = Array.from(selectedProperties).map(id=>properties.find(p=>p.id===id)).filter(Boolean).map(esc);
  if(comp.length<2){showToast('Select at least 2 properties to compare');return;}
  const rows = [
    ['Starting Price','startingPrice'],['Price/SqFt','pricePerSqft'],['Configuration','config'],
    ['Area Range','sqftRange'],['Status','status'],['Possession','possession'],
    ['Builder','builder'],['Location','location'],['Total Units','totalUnits'],['Vastu','vastu']
  ];
  const html = `
    <div class="sec">
      <div class="sec-title">📊 Property Comparison</div>
      <div class="cmp-wrap"><table class="cmp-t">
        <thead><tr><th>Feature</th>${comp.map(p=>`<th>${p.name}</th>`).join('')}</tr></thead>
        <tbody>${rows.map(([lbl,key])=>`<tr><td>${lbl}</td>${comp.map(p=>`<td>${p[key]||'—'}</td>`).join('')}</tr>`).join('')}</tbody>
      </table></div>
    </div>`;
  currentDetailId=null;
  if(window.PinActivity) window.PinActivity.blur('property');   // comparing is not one property open
  document.getElementById('dpHero').innerHTML='<div><div class="dp-builder-tag">Comparison Mode</div><h1 class="dp-title">Comparing '+comp.length+' Properties</h1></div>';
  document.querySelector('.dp-tabs').style.display='none';
  document.querySelector('.dp-hdr-actions').style.display='none';
  document.getElementById('dpBody').innerHTML=html;
  // Nothing of the last property opened stays: its agents, its tabs, its Call bar.
  document.getElementById('dp').classList.add('comparing');
  const ag = document.getElementById('dpAgents'); if(ag) ag.innerHTML = '';
  document.getElementById('dp').classList.remove('ag-locked');
  document.getElementById('dp').classList.add('open');
  // A step of its own in the history: Back closes the comparison, it does not leave the dashboard.
  if(!detailUrlPushed){ history.pushState({ pinCompare: 1 }, '', location.href); detailUrlPushed = true; }
}

// ═══════ DETAIL PANEL ═══════
// openDetail = render + put the property's own URL in the address bar, so
// whatever you're looking at is always the link you can paste into chat.
// renderDetail is the plain render, used on its own when the Back button
// (popstate) restores a panel that's already in the history stack.
function openDetail(id){
  if(!renderDetail(id)) return;
  pushDetailUrl(id);
}

// Team activity: which property a tap on the list was about.
(window.__pinActivityResolvers = window.__pinActivityResolvers || []).push(el => {
  let id = (el.closest('[data-id]') || {}).dataset?.id || (el.closest('[data-property]') || {}).dataset?.property || '';
  if(!id){
    const box = el.closest('tr, li, article, .pcard, .card, .q-row');
    const html = (el.getAttribute('onclick') || '') + ' ' + (box && box.outerHTML.length < 20000 ? box.outerHTML : '');
    id = (html.match(/openDetail\(\s*'([^']+)'/) || [])[1] || '';
  }
  const p = id && properties.find(x => x.id === id);
  return p ? { ft: 'property', fi: p.id, fn: (p.propertyCode ? p.propertyCode + ' · ' : '') + (p.name || '') } : null;
});
function renderDetail(id){
  const p = properties.find(x=>x.id===id);
  if(!p) return false;
  currentDetailId = id;
  if(window.PinActivity) window.PinActivity.focus('property', id, (p.propertyCode ? p.propertyCode + ' · ' : '') + (p.name || ''));   // team activity
  const ag = window.PinAgent, locked = !!ag && p._access === 'summary';
  dpAgentSig = ag ? agentSigOf(p) : null;
  dpMatchSig = ag ? agentMatchSig(p) : null;
  document.getElementById('dp').classList.remove('comparing');
  document.getElementById('dp').classList.toggle('ag-locked', locked);
  // (Not for an agent: the copy kept for a fast shared-link page would outlive their access to it.)
  if(!ag) PinPropertyView.cacheProperty(p);
  document.querySelector('.dp-tabs').style.display='';   // the stylesheet decides: a row, or a 3 × 2 grid on a phone
  document.querySelector('.dp-hdr-actions').style.display='flex';
  const fav = favorites.includes(id);
  const isSoldOut = !!p.soldOut;
  document.getElementById('dpFav').classList.toggle('active',fav);
  document.getElementById('dpFav').textContent = fav?'★ Saved':'★ Save';
  document.getElementById('dpSoldOut').classList.toggle('sold-out',isSoldOut);
  document.getElementById('dpSoldOut').textContent = isSoldOut?'✓ Marked Sold Out':'🏷️ Mark Sold Out';

  document.getElementById('dpHero').innerHTML = PinPropertyView.hero(p);
  renderPropAgents(p);
  // The sticky mobile bar carries Call; CSS decides whether it is visible — and no number, no Call.
  document.getElementById('dpMabCall').href = 'tel:' + (p.contactNumber || '');
  document.getElementById('dpMabCall').style.display = p.contactNumber ? '' : 'none';

  const overview = PinPropertyView.overviewTab(p);
  const specs = PinPropertyView.specsTab(p);
  const pitch = PinPropertyView.pitchTab(p);

  const lvl = p.interestLevel || '';
  const crm = `
    <div class="tab-panel">
      <div class="sec interest-sec">
        <div class="sec-title">👤 Client Interest Level</div>
        <div class="interest-buttons">
          <button class="interest-btn hot ${lvl==='hot'?'active':''}" data-lvl="hot" onclick="setInterest('${id}','hot')">🔥 Hot Lead</button>
          <button class="interest-btn warm ${lvl==='warm'?'active':''}" data-lvl="warm" onclick="setInterest('${id}','warm')">🌡️ Warm</button>
          <button class="interest-btn cold ${lvl==='cold'?'active':''}" data-lvl="cold" onclick="setInterest('${id}','cold')">❄️ Cold</button>
        </div>
      </div>
      <details class="sec mk-sec" id="dpMarketing" ontoggle="if(this.open) loadMarketing('${id}')">
        <summary class="sec-title">📣 Shoot &amp; Media and posts <span class="mk-hint">Show</span></summary>
        <div id="dpMarketingBody" class="mk-body"></div>
      </details>
      <div class="sec">
        <div class="sec-title">📝 Notes & Events</div>
        <div id="notesPanel">${renderNotes(id)}</div>
        ${ag && !ag.canEdit(p) ? '' : `<div class="note-add">
          <div class="note-add-row">
            <select class="note-kind-sel" id="noteKind" onchange="onNoteKindChange()">
              ${Object.entries(NOTE_KINDS).map(([k,v])=>`<option value="${k}">${v.icon} ${escapeHtml(v.label)}</option>`).join('')}
            </select>
            <span class="note-date-wrap" id="noteDateWrap" style="display:none;">
              <input type="date" class="note-date" id="noteDate" title="Date this happened / is due">
            </span>
          </div>
          <div class="note-add-row">
            <input class="note-input" id="noteInput" placeholder="What happened? (e.g. client budget, site visit outcome, revised price)…" onkeydown="if(event.key==='Enter')addNoteInline('${id}')">
            <button class="note-btn" onclick="addNoteInline('${id}')">Add</button>
          </div>
        </div>`}
      </div>
    </div>`;

  const internal = `
    <div class="tab-panel">
      <div class="sec">
        <div class="sec-title">🔒 Internal Notes &amp; Instructions</div>
        ${ag ? '<div class="int-warn">The office’s notes on this property, shared with you as its agent — to read.</div>' : `<div class="int-warn">Team-only. Seen by the team on the property's page and its link — never in the client copy (WhatsApp details, brochure, print), never written to the Inventory sheet, and never touched by Sync from Sheet.</div>`}
        <div id="internalNotesPanel">${renderInternalNotes(id)}</div>
        ${ag ? '' : `<div class="note-add int-add">
          <textarea class="int-input" id="intInput" rows="3" onkeydown="if(event.key==='Enter'&&(event.ctrlKey||event.metaKey)){event.preventDefault();addInternalNote('${id}');}" placeholder="Add a pointer or a paragraph — owner's number, negotiation floor, access instructions, anything the team needs but the client must not see…"></textarea>
          <div class="note-add-row int-add-actions">
            <span class="int-hint">Enter for a new line · Ctrl+Enter to add</span>
            <button class="note-btn" onclick="addInternalNote('${id}')">Add</button>
          </div>
        </div>`}
      </div>
    </div>`;

  // Order MUST match DETAIL_TABS — showTab() looks the panel up by index.
  // The pitch sits above the buyers it is for (owner, 7 Dec 2026: a copy-ready message per property).
  const matches = `<div class="tab-panel"><div class="sec">${ag ? '<div id="dpAgJump"></div>' : ''}<section id="dpPitch" aria-label="Pitch to matching clients"></section><div id="dpMatches"></div>${ag ? '<div id="dpAgMatches"></div>' : ''}</div></div>`;
  // An agent's access line (and what they can ask for) sits above every tab — never a tab of its own.
  document.getElementById('dpBody').innerHTML = (ag ? ag.accessPanel(p) : '') + overview + matches + specs + pitch + crm + internal;
  document.getElementById('dp').classList.add('open');
  // reset tabs — an agent sees only the tabs their access to this property opens
  const tabOn = { overview: true, matches: !locked, specs: !locked, pitch: !locked, notes: !ag || ag.allows(p, 'notes'), internal: !ag || ag.allows(p, 'internal') };
  document.querySelectorAll('.dp-tab').forEach((t,i)=>{ t.classList.toggle('active',i===0); t.style.display = tabOn[DETAIL_TABS[i]] ? '' : 'none'; });
  if(ag) ag.wire(p, document.getElementById('dpBody'));
  if(!locked){
    // Saving: the office, or an agent on their own property (the server checks again).
    if(window.PinPitch) window.PinPitch.render(document.getElementById('dpPitch'), {
      property: p, canSave: !ag || ag.canEdit(p),
      token: window.dashboardAuth && window.dashboardAuth.getIdToken ? () => window.dashboardAuth.getIdToken() : null
    });
    renderMatchingBuyers(id);
  }
  // Notes live in a subcollection, so they arrive after the panel paints —
  // repaintNotes() checks currentDetailId before writing, so a slow response
  // for a property the user already navigated away from is discarded.
  if(tabOn.notes) loadPropertyNotes(id);
  // Internal notes are a second on-demand subcollection, loaded the same way
  // and for the same reason. editingInternalNoteId is per-panel state, so a
  // half-finished edit must not follow the user to the next property.
  editingInternalNoteId = null;
  if(tabOn.internal) loadInternalNotes(id);
  return true;
}
// What an agent's open property must be redrawn for: their access to it, a request on it, its timers,
// and their settings arriving. Not its availability: they set that here (the menu already shows it),
// and a redraw would take them off the tab they went on to, typing and all.
let dpAgentSig = null, dpMatchSig = null;
// The buyers with other agents on an agent's own property, and where each request stands: redrawn in
// their tab alone when that changes (the tab being read stays).
const agentMatchSig = p => window.PinAgent ? window.PinAgent.matchesFor(p.id).map(m => m.ref + ':' + (m.requested || '')).join('|') : '';
const agentSigOf = p => [p._access, p._pending || '', p._refused ? 1 : 0, p._grant ? (p._grant.until || '') + '/' + (p._grant.contactUntil || '') : '',
  window.PinAgent && window.PinAgent.cfg ? 1 : 0].join('|');

// ═══════ AREA MAP ═══════
//
// The model's own working, on screen. It exists because the alternative to
// showing it is asking the team to trust a geography nobody can see — and
// because a coordinate table for Chennai's 144 location segments is not
// something anybody can maintain by hand, which is the whole reason the model
// is derived rather than typed.
//
// Three things are worth reading here, and the third is the useful one:
//
//   1. What it knows        every area, its parent, how many properties.
//   2. What it cannot place an honest list, not a silent gap. An area here is
//                           treated as UNKNOWN in matching, never as far.
//   3. What disagrees       claims in the sheet that the anchors contradict.
//                           Each is either an ambiguous name or a real data
//                           error, and each is a cell worth a human's minute.
let amSearch = '';

function openAreaMap(){
  if(officeOnly()) return;
  document.getElementById('areaMapPanel').classList.add('open');
  renderAreaMap();
}
function closeAreaMap(){
  document.getElementById('areaMapPanel').classList.remove('open');
}
function onAreaMapSearch(v){ amSearch = v.toLowerCase().trim(); renderAreaMap(); }

function areaModel(){
  if(!window.PinAreaModel || !properties.length) return null;
  try { return PinAreaModel.forList(properties); } catch(e){ return null; }
}

function renderAreaMap(){
  const body = document.getElementById('amBody');
  const panel = document.getElementById('areaMapPanel');
  if(!body || !panel || !panel.classList.contains('open')) return;
  const m = areaModel();
  if(!m){
    body.innerHTML = '<div class="am-empty">The inventory has not loaded yet.</div>';
    return;
  }
  const s = m.stats;
  document.getElementById('amCount').innerHTML =
    `<b>${s.areas}</b> areas · <b>${s.placed}</b> placed`;

  const rows = m.areaMap().filter(a => !amSearch
    || a.label.toLowerCase().includes(amSearch)
    || (a.parent || '').toLowerCase().includes(amSearch));

  const unplaced = m.areaMap().filter(a => !a.placed);

  // How it knows what it knows — counted from the graph, not asserted.
  const basis = s.byBasis || {};
  const bRow = (k, label, why) => basis[k]
    ? `<div class="am-b"><b>${basis[k]}</b><span>${escapeHtml(label)}</span><i>${escapeHtml(why)}</i></div>` : '';

  body.innerHTML = `
    <div class="am-top">
      <div class="am-stats">
        <div class="am-s"><b>${s.localities}</b><span>localities</span></div>
        <div class="am-s"><b>${s.subAreas}</b><span>streets &amp; blocks</span></div>
        <div class="am-s"><b>${s.anchored}</b><span>known outright</span></div>
        <div class="am-s"><b>${s.estimated}</b><span>worked out</span></div>
        <div class="am-s ${s.unplaced ? 'warn' : ''}"><b>${s.unplaced}</b><span>cannot place</span></div>
      </div>
      <div class="am-ev">
        <div class="am-ev-t">What it learned this from</div>
        ${bRow('contains', 'containment', 'a block written inside its locality')}
        ${bRow('measured', 'stated distances', 'a distance in the landmark column')}
        ${bRow('timed', 'quoted drive times', 'weaker — a brochure’s claim, not a measurement')}
        ${bRow('adjacent', 'adjacency', '“Next to Neelankarai” in the Location column')}
        ${bRow('nearby', 'nearby mentions', 'an area listed as nearby, with no distance')}
        ${bRow('cocell', 'two areas in one cell', '“Gerugambakkam / Porur”')}
        ${bRow('landmark', 'shared landmarks', 'two properties citing the same school or hospital')}
        ${bRow('corridor', 'corridors', 'both on OMR, ECR or GST')}
        ${bRow('zone', 'zones', 'the weakest — same side of the city, nothing more')}
      </div>
    </div>

    ${m.warnings.length ? `<div class="am-warn">
      <div class="am-warn-t">⚠ ${m.warnings.length} thing${m.warnings.length === 1 ? '' : 's'} in the sheet disagree with the map</div>
      <div class="am-warn-s">The model checked every claim it could against the areas it already knows, and these did not hold.
        It has stopped trusting them — each one is either a name that means two places, or a Location cell worth correcting.</div>
      ${m.warnings.map(w => `<div class="am-warn-r"><b>${escapeHtml(w.from)} ↔ ${escapeHtml(w.to)}</b><span>${escapeHtml(w.why)}</span></div>`).join('')}
    </div>` : ''}

    ${unplaced.length && !amSearch ? `<div class="am-un">
      <div class="am-un-t">${unplaced.length} area${unplaced.length === 1 ? '' : 's'} it cannot place</div>
      <div class="am-un-s">Treated as <b>unknown</b> when matching — never as far away, which would quietly hide these properties
        from the buyers who want them. Naming one of these in a Location cell alongside a known area, or in a landmark with a
        distance, is all it takes to place it.</div>
      <div class="am-un-l">${unplaced.map(a => `<span class="am-chip">${escapeHtml(a.label)}</span>`).join('')}</div>
    </div>` : ''}

    <div class="am-list">
      ${rows.length ? rows.map(a => `
        <div class="am-row${a.placed ? '' : ' unplaced'}">
          <div class="am-nm">${escapeHtml(a.label)}
            ${a.kind === 'street' ? '<i class="am-k">street</i>' : a.kind === 'sub' ? '<i class="am-k">colony</i>' : ''}
          </div>
          <div class="am-pa">${a.parent ? 'inside ' + escapeHtml(a.parent) : '<span class="am-dim">—</span>'}</div>
          <div class="am-pr">${a.properties ? a.properties + (a.properties === 1 ? ' property' : ' properties') : '<span class="am-dim">—</span>'}</div>
          <div class="am-st">${a.anchored
            ? '<span class="am-ok">known</span>'
            : a.placed
              ? `<span class="am-est">worked out${a.placedVia ? ' via ' + escapeHtml(a.placedVia) : ''}${a.confidence ? ' · ' + Math.round(a.confidence * 100) + '%' : ''}</span>`
              : '<span class="am-no">not placed</span>'}</div>
        </div>`).join('')
        : '<div class="am-empty">No area matches that.</div>'}
    </div>`;
}

// ═══════ MATCHING BUYERS ═══════
//
// "Who wants this?" — asked of a property, answered from the lead database.
// The scoring is all in shared-assets/match-engine.js; this file only fetches
// the leads, calls it, and hands the result to the shared panel.
//
// ── Why the leads are cached for the session ──
// The grid already keeps a live listener on every property. Adding a second
// live listener on every lead would double this page's standing read cost to
// keep a panel fresh that is open for seconds at a time. So leads are read
// ONCE, on the first property anyone opens, and reused after that: opening
// ten properties in a row costs one collection read, not ten. A stale-by-
// minutes lead list is the right trade for a matching panel — it changes the
// score by nothing an agent would notice, and the CRM is one click away for
// the live record.
let matchLeads = null;         // null = never fetched, [] = fetched and empty
let matchLeadsPromise = null;
let matchLeadsFailed = false;

function loadMatchLeads(){
  if(matchLeads) return Promise.resolve(matchLeads);
  if(matchLeadsPromise) return matchLeadsPromise;
  if(!window.dashboardFirebase || !window.dashboardFirebase.getLeads){
    // No Firebase on this page (the sample-data path). Not an error state —
    // there is simply nobody to match against yet.
    matchLeads = [];
    return Promise.resolve(matchLeads);
  }
  matchLeadsPromise = window.dashboardFirebase.getLeads()
    .then(list => { matchLeads = list || []; matchLeadsFailed = false; return matchLeads; })
    // A failed read is not "no leads": say so, and let the next open try again.
    .catch(() => { matchLeads = null; matchLeadsPromise = null; matchLeadsFailed = true; return []; });
  return matchLeadsPromise;
}

// The CRM's own stage keys, so a Won or Lost lead is not offered as a live
// buyer. Read off the lead rather than the pipeline document, because this
// page does not load the pipeline and does not need to: a lead that has
// reached either of those carries the key on its milestone record.
function matchStageKeyOf(lead){
  if(!lead) return null;
  if(lead.lostReason || /closed_lost|^lost$/.test(String(lead.stageId||''))) return 'lost';
  if(/closed_won|^won$/.test(String(lead.stageId||''))) return 'won';
  return null;
}

// Do not call someone who asked not to be called (shared-assets/contact-policy.js, when loaded).
const callBlocked = l => !!(window.PinContact && window.PinContact.contactBlock && window.PinContact.contactBlock(l, 'calls'));

function renderMatchingBuyers(id){
  const el = document.getElementById('dpMatches');
  if(!el || !window.PinMatch || !window.PinMatchPanel) return;
  const p = properties.find(x => x.id === id);
  if(!p) return;
  PinMatchPanel.busy(el, 'Reading the lead database…');
  loadMatchLeads().then(leads => {
    // The panel may have been closed, or moved on to another property,
    // while the read was in flight.
    if(currentDetailId !== id) return;
    const matches = PinMatch.buyersFor(p, leads, {
      inventory: properties,
      stageKeyOf: matchStageKeyOf,
      includeVetoed: true,
      minPct: 40,
      limit: 40
    });
    const live = matches.filter(m => !m.vetoed).length;
    if(window.PinPitch) window.PinPitch.audience(document.getElementById('dpPitch'), matches);
    PinMatchPanel.render(el, matches, {
      // Each buyer on two lines — score, chips, Open in CRM / Call — and the reasons behind "Show why"
      // (owner, 7 Dec 2026: every buyer's full breakdown open at once was far too long).
      fold: true,
      title: live === 1 ? '1 buyer worth calling' : `${live} buyers worth calling`,
      subtitle: window.PinAgent ? `out of your ${leads.length} lead${leads.length === 1 ? '' : 's'}` : `out of ${leads.length} in the CRM`,
      empty: matchLeadsFailed
        ? 'Could not read the CRM leads just now — close and reopen this property to try again.'
        : leads.length
        ? 'No buyer on the CRM is looking for anything like this yet. The ruled-out list below says why for each one.'
        : 'No leads in the CRM yet — once buyers are in, they will be matched here automatically.',
      shape: m => ({
        name: m.lead.name || '(no name)',
        sub: [
          m.lead.propertyInterest,
          m.lead.budget ? 'budget ' + m.lead.budget : '',
          m.lead.phone
        ].filter(Boolean).join(' · '),
        actions: [
          { id:'crm', key:m.lead.id, label:'Open in CRM →', primary:true },
          m.lead.phone && !callBlocked(m.lead) ? { id:'call', key:m.lead.id, label:'Call', href:'tel:'+m.lead.phone } : null,
          // The pitch above, to this buyer alone, with their name (shared-assets/pitch-panel.js).
          m.lead.phone && window.PinPitch ? { id:'wa', key:m.lead.id, label:'WhatsApp the pitch' } : null
        ].filter(Boolean)
      }),
      onAction: (act, key, m) => {
        if(act === 'wa') window.PinPitch.whatsapp(document.getElementById('dpPitch'), (m && m.lead) || leads.find(l => l.id === key), m && m.pct);
        if(act === 'crm') window.open('crm.html?lead=' + encodeURIComponent(key), '_blank', 'noopener');
      }
    });
    // Every buyer — agents included, redacted on the server — with filters and full reasons.
    el.insertAdjacentHTML('beforeend', `<div class="pm-acts"><a class="pm-btn" href="match.html?property=${encodeURIComponent(id)}" target="_blank" rel="noopener">Open in Match →</a></div>`);
    if(window.PinAgent) window.PinAgent.otherMatches(document.getElementById('dpAgMatches'), p, document.getElementById('dpAgJump'));
  });
}

// Panel order here must match the .tab-panel order built in renderDetail —
// the lookup is positional, so appending a tab means appending its name.
const DETAIL_TABS = ['overview','matches','specs','pitch','notes','internal'];
function showTab(name,btn){
  document.querySelectorAll('.dp-tab').forEach(t=>t.classList.remove('active'));
  document.querySelectorAll('.tab-panel').forEach(p=>p.classList.remove('active'));
  btn.classList.add('active');
  const idx=DETAIL_TABS.indexOf(name);
  document.querySelectorAll('.tab-panel')[idx].classList.add('active');
}

// ═══════ DETAIL URL / HISTORY ═══════
// The panel owns exactly ONE history entry while it's open: opening pushes
// it, re-rendering a different property replaces it, and closing pops it.
// Without that single-entry rule, browsing five properties would bury the
// list under five Back presses.
let detailUrlPushed = false;
function pushDetailUrl(id){
  const url = PinPropertyView.propertyUrl(id);
  if(detailUrlPushed){ history.replaceState({pinDetail:id},'',url); }
  else { history.pushState({pinDetail:id},'',url); detailUrlPushed = true; }
}
function hideDetailPanel(){
  document.getElementById('dp').classList.remove('open');
  if(window.PinActivity) window.PinActivity.blur('property');
  currentDetailId = null;
}
// Close routes through the history stack so the Back button and the
// "All Properties" button land in exactly the same state.
function closeDetail(){
  // Closed once: a second close before Back lands (a live update finding the property gone, a
  // double click) must not go back a second time — that would leave the dashboard.
  if(detailUrlPushed){ detailUrlPushed = false; hideDetailPanel(); history.back(); return; }
  hideDetailPanel();
}
window.addEventListener('popstate', e => {
  const id = e.state && e.state.pinDetail;
  if(id && properties.some(p=>p.id===id)){
    detailUrlPushed = true;
    // Already open on it (a sheet over it was closed with Back): left as it is, tab and scroll included.
    const dpEl = document.getElementById('dp');
    if(!(currentDetailId === id && dpEl && dpEl.classList.contains('open'))) renderDetail(id);
  } else {
    detailUrlPushed = false;
    hideDetailPanel();
  }
});

// ═══════ NOTES & EVENTS ═══════
// Stored in Firestore under properties/{id}/notes so every teammate on the
// tenant sees the same history — the previous localStorage version was
// per-browser, invisible to anyone else and lost whenever site data was
// cleared. Each entry is either a free-text note or a dated event; both
// share one collection so the panel can show a single chronological log.
const NOTE_KINDS = {
  note:    { label:'Note',          icon:'📝' },
  visit:   { label:'Site Visit',    icon:'🏠' },
  call:    { label:'Client Call',   icon:'📞' },
  price:   { label:'Price Update',  icon:'💰' },
  status:  { label:'Status Change', icon:'🔔' },
  booking: { label:'Booking',       icon:'🤝' }
};

// Newest first, using the event date when one was given and the creation
// timestamp otherwise, so a back-dated site visit files itself correctly.
function noteSortValue(n){
  if(n.eventDate){ const t = Date.parse(n.eventDate); if(!isNaN(t)) return t; }
  return Number(n.createdAt) || 0;
}
function sortedNotes(id){
  return [...(notes[id]||[])].sort((a,b)=>noteSortValue(b)-noteSortValue(a));
}

function formatNoteWhen(n){
  if(n.eventDate){
    const d = new Date(n.eventDate);
    if(!isNaN(d)) return d.toLocaleDateString(undefined,{day:'numeric',month:'short',year:'numeric'});
  }
  if(n.createdAt) return new Date(Number(n.createdAt)).toLocaleString();
  return '';
}

function renderNotes(id){
  if(!notesLoaded[id]) return `<div class="empty-mini">Loading notes…</div>`;
  const list = sortedNotes(id);
  if(!list.length) return `<div class="empty-mini">${canAddNotesTo(id) ? 'Nothing logged yet. Add the first note or event below.' : 'Nothing logged yet.'}</div>`;
  return list.map(n=>{
    const kind = NOTE_KINDS[n.kind] || NOTE_KINDS.note;
    return `
    <div class="note-item">
      <div class="note-meta">
        <span class="note-kind note-kind-${escapeHtml(n.kind||'note')}">${kind.icon} ${escapeHtml(kind.label)}</span>
        <span class="note-time">${escapeHtml(formatNoteWhen(n))}</span>
        ${n.author?`<span class="note-author">${escapeHtml(n.author)}</span>`:''}
        <button class="note-delete" onclick="deleteNote('${escapeHtml(id)}','${escapeHtml(n.id)}')" title="Delete">×</button>
      </div>
      <div class="note-text">${escapeHtml(n.text)}</div>
    </div>`;
  }).join('');
}

// An agent adds notes only on their own properties (the server checks too): the empty line says so.
function canAddNotesTo(id){ if(!window.PinAgent) return true; const p = properties.find(x => x.id === id); return !!p && window.PinAgent.canEdit(p); }
function repaintNotes(id){
  const panel = document.getElementById('notesPanel');
  // Guard against a slow fetch landing after the user moved to another
  // property — otherwise it would paint one property's log into another's.
  if(panel && currentDetailId===id) panel.innerHTML = renderNotes(id);
}

// One-time lift of the old per-browser notes into Firestore, so nothing
// anyone typed before this change is lost. Runs only when the property has
// no server-side notes at all, so it can never duplicate an existing log.
async function migrateLegacyNotes(id){
  if(window.PinAgent) return [];
  let legacy;
  try{ legacy = JSON.parse(localStorage.getItem('pinNotes')) || {}; }catch(e){ return []; }
  const list = legacy[id];
  if(!Array.isArray(list) || !list.length) return [];
  const migrated = list.map((n,i)=>({
    id: 'legacy_'+(n.id||Date.now()+i),
    text: String(n.text||''),
    kind: 'note',
    eventDate: '',
    createdAt: Number(n.id) || Date.now(),
    author: '(imported)'
  })).filter(n=>n.text);
  for(const n of migrated){
    try{ await window.dashboardFirebase.savePropertyNote(id, n); }catch(e){ return []; }
  }
  return migrated;
}

async function loadPropertyNotes(id){
  if(notesLoaded[id]){ repaintNotes(id); return; }
  try{
    let list = await window.dashboardFirebase.getPropertyNotes(id);
    if(!list.length) list = await migrateLegacyNotes(id);
    notes[id] = list;
    notesLoaded[id] = true;
  }catch(e){
    notes[id] = [];
    notesLoaded[id] = true;
    showToast('✗ Could not load notes — check your connection');
  }
  repaintNotes(id);
}

function onNoteKindChange(){
  const kind = document.getElementById('noteKind').value;
  document.getElementById('noteDateWrap').style.display = kind==='note' ? 'none' : '';
}

async function addNoteInline(id){
  const inp = document.getElementById('noteInput');
  const txt = inp.value.trim();
  if(!txt){ inp.focus(); return; }
  const kind = document.getElementById('noteKind').value || 'note';
  const eventDate = kind==='note' ? '' : (document.getElementById('noteDate').value || '');
  const entry = {
    id: 'n'+Date.now(),
    text: txt,
    kind,
    eventDate,
    createdAt: Date.now(),
    author: (window.dashboardAuth && window.dashboardAuth.getUserEmail()) || ''
  };
  if(!notes[id]) notes[id] = [];
  notes[id].push(entry);
  inp.value = '';
  document.getElementById('noteDate').value = '';
  repaintNotes(id);
  try{
    await window.dashboardFirebase.savePropertyNote(id, entry);
    if(window.PinActivity){ const pp = properties.find(x => x.id === id); window.PinActivity.log('property-note', { ft: 'property', fi: id, fn: pp ? (pp.propertyCode ? pp.propertyCode + ' · ' : '') + (pp.name || '') : '', x: (kind === 'note' ? '' : NOTE_KINDS[kind].label + ': ') + txt.slice(0, 90) }); }
    showToast(kind==='note' ? 'Note added' : `${NOTE_KINDS[kind].label} logged`);
  }catch(e){
    notes[id] = notes[id].filter(n=>n.id!==entry.id);
    repaintNotes(id);
    showToast('✗ Could not save — check your connection and try again');
  }
}

async function deleteNote(id,noteId){
  if(officeOnly()) return;
  const list = notes[id]||[];
  const removed = list.find(n=>n.id===noteId);
  if(!removed) return;
  notes[id] = list.filter(n=>n.id!==noteId);
  repaintNotes(id);
  try{
    await window.dashboardFirebase.deletePropertyNote(id, noteId);
    showToast('Entry deleted');
  }catch(e){
    notes[id].push(removed);
    repaintNotes(id);
    showToast('✗ Could not delete — check your connection and try again');
  }
}

// ═══════ INTERNAL NOTES & INSTRUCTIONS ═══════
// A list of independently editable entries, each of which may be a one-line
// pointer or a multi-line paragraph (newlines are preserved on render). Kept
// deliberately separate from Notes & Events above: that log is a dated
// history of what happened, this is standing instructions for the team.
//
// Three writers reach this list — a person here, the brochure scheduler
// importing the Queue sheet's "Internal TEAM Instructions and Notes" column,
// and the same scheduler importing Cowork's own generation-QA notes from the
// brochure JSON (scripts/deliver-brochures.js). They are kept apart by
// `source`: an imported entry has a fixed document id derived from its
// origin, so a re-delivery updates that one entry and can never duplicate it
// or touch anything typed here by hand.
const INTERNAL_SOURCES = {
  'queue-sheet': { label: 'From Queue sheet', cls: 'src-sheet' },
  'cowork-generation': { label: 'Cowork — review before publishing', cls: 'src-cowork' }
};

function sortedInternalNotes(id){
  // Oldest first: these read as a standing list of instructions, so a stable
  // order people can scan beats newest-first churn.
  return [...(internalNotes[id]||[])].sort((a,b)=>(Number(a.createdAt)||0)-(Number(b.createdAt)||0));
}

function renderInternalNotes(id){
  if(!internalNotesLoaded[id]) return `<div class="empty-mini">Loading internal notes…</div>`;
  const list = sortedInternalNotes(id);
  if(!list.length) return `<div class="empty-mini">${window.PinAgent ? 'No office notes on this property.' : 'No internal notes yet. Add the first pointer or paragraph below.'}</div>`;
  return list.map(n=>{
    if(editingInternalNoteId===n.id){
      return `
      <div class="int-item editing">
        <textarea class="int-input" id="intEdit_${escapeHtml(n.id)}" rows="4">${escapeHtml(n.text)}</textarea>
        <div class="int-edit-actions">
          <button class="int-btn-cancel" onclick="cancelEditInternalNote('${escapeHtml(id)}')">Cancel</button>
          <button class="note-btn" onclick="saveInternalNoteEdit('${escapeHtml(id)}','${escapeHtml(n.id)}')">Save</button>
        </div>
      </div>`;
    }
    const src = INTERNAL_SOURCES[n.source];
    const when = n.updatedAt && n.updatedAt !== n.createdAt
      ? 'edited ' + new Date(Number(n.updatedAt)).toLocaleDateString(undefined,{day:'numeric',month:'short'})
      : (n.createdAt ? new Date(Number(n.createdAt)).toLocaleDateString(undefined,{day:'numeric',month:'short',year:'numeric'}) : '');
    return `
    <div class="int-item">
      <div class="int-text">${escapeHtml(n.text)}</div>
      <div class="int-meta">
        ${src?`<span class="int-src ${src.cls}">${escapeHtml(src.label)}</span>`:''}
        ${n.author?`<span class="int-author">${escapeHtml(n.author)}</span>`:''}
        <span class="int-time">${escapeHtml(when)}</span>
        <button class="int-act" onclick="startEditInternalNote('${escapeHtml(id)}','${escapeHtml(n.id)}')" title="Edit">✏️</button>
        <button class="int-act int-del" onclick="deleteInternalNote('${escapeHtml(id)}','${escapeHtml(n.id)}')" title="Delete">×</button>
      </div>
    </div>`;
  }).join('');
}

function repaintInternalNotes(id){
  const panel = document.getElementById('internalNotesPanel');
  // Same stale-response guard as repaintNotes.
  if(panel && currentDetailId===id) panel.innerHTML = renderInternalNotes(id);
}

async function loadInternalNotes(id){
  if(internalNotesLoaded[id]){ repaintInternalNotes(id); return; }
  try{
    internalNotes[id] = await window.dashboardFirebase.getInternalNotes(id);
    internalNotesLoaded[id] = true;
  }catch(e){
    internalNotes[id] = [];
    internalNotesLoaded[id] = true;
    showToast('✗ Could not load internal notes — check your connection');
  }
  repaintInternalNotes(id);
}

async function addInternalNote(id){
  if(officeOnly()) return;
  const inp = document.getElementById('intInput');
  const txt = inp.value.trim();
  if(!txt){ inp.focus(); return; }
  const entry = {
    id: 'i'+Date.now(),
    text: txt,
    source: 'manual',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    author: (window.dashboardAuth && window.dashboardAuth.getUserEmail()) || ''
  };
  if(!internalNotes[id]) internalNotes[id] = [];
  internalNotes[id].push(entry);
  inp.value = '';
  repaintInternalNotes(id);
  try{
    await window.dashboardFirebase.saveInternalNote(id, entry);
    showToast('Internal note added');
  }catch(e){
    internalNotes[id] = internalNotes[id].filter(n=>n.id!==entry.id);
    repaintInternalNotes(id);
    showToast('✗ Could not save — check your connection and try again');
  }
}

function startEditInternalNote(id,noteId){
  if(officeOnly()) return;
  editingInternalNoteId = noteId;
  repaintInternalNotes(id);
  const ta = document.getElementById('intEdit_'+noteId);
  if(ta){ ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
}

function cancelEditInternalNote(id){
  editingInternalNoteId = null;
  repaintInternalNotes(id);
}

async function saveInternalNoteEdit(id,noteId){
  if(officeOnly()) return;
  const ta = document.getElementById('intEdit_'+noteId);
  if(!ta) return;
  const txt = ta.value.trim();
  if(!txt){ ta.focus(); return; }
  const entry = (internalNotes[id]||[]).find(n=>n.id===noteId);
  if(!entry) return;
  const prevText = entry.text, prevAuthor = entry.author, prevUpdated = entry.updatedAt;
  entry.text = txt;
  entry.updatedAt = Date.now();
  // An edited import stops being the sheet's copy — it's now the team's, so
  // the next scheduler run must not silently revert it. See the ownership
  // note in scripts/deliver-brochures.js.
  entry.source = 'manual';
  entry.author = (window.dashboardAuth && window.dashboardAuth.getUserEmail()) || entry.author || '';
  editingInternalNoteId = null;
  repaintInternalNotes(id);
  try{
    await window.dashboardFirebase.saveInternalNote(id, entry);
    showToast('Internal note updated');
  }catch(e){
    entry.text = prevText; entry.author = prevAuthor; entry.updatedAt = prevUpdated;
    repaintInternalNotes(id);
    showToast('✗ Could not save — check your connection and try again');
  }
}

async function deleteInternalNote(id,noteId){
  if(officeOnly()) return;
  const list = internalNotes[id]||[];
  const removed = list.find(n=>n.id===noteId);
  if(!removed) return;
  if(!confirm('Delete this internal note? This cannot be undone.')) return;
  internalNotes[id] = list.filter(n=>n.id!==noteId);
  if(editingInternalNoteId===noteId) editingInternalNoteId = null;
  repaintInternalNotes(id);
  try{
    await window.dashboardFirebase.deleteInternalNote(id, noteId);
    showToast('Internal note deleted');
  }catch(e){
    internalNotes[id].push(removed);
    repaintInternalNotes(id);
    showToast('✗ Could not delete — check your connection and try again');
  }
}

// Interest level lives on the property document (not localStorage) so it
// shows up for the whole team and survives a browser reset.
async function setInterest(id,lvl){
  if(officeOnly()) return;
  const p = properties.find(x=>x.id===id);
  if(!p) return;
  const prev = p.interestLevel || '';
  // Toggled against what is shown, as above.
  const shownBtn = document.querySelector('.interest-btn.active');
  const shown = shownBtn ? shownBtn.dataset.lvl || '' : prev;
  const next = shown===lvl ? '' : lvl;
  p.interestLevel = next;
  document.querySelectorAll('.interest-btn').forEach(b=>b.classList.toggle('active', b.dataset.lvl===next));
  try{
    await window.dashboardFirebase.saveProperty(p);
    showToast(next ? `Marked as ${lvl} lead` : 'Interest level cleared');
    recordChanges(p, 'update', [{
      field:'interestLevel', label:'Interest Level',
      from: prev || '', to: next || ''
    }]);
  }catch(e){
    p.interestLevel = prev;
    document.querySelectorAll('.interest-btn').forEach(b=>b.classList.toggle('active', b.dataset.lvl===prev));
    showToast('✗ Update failed — check your connection and try again');
  }
}

// ═══════ ADD / EDIT / DELETE PROPERTY ═══════
let pModalMode = 'add'; // 'add' | 'edit'
let pModalEditId = null;
let pModalOriginalFull = null; // full original property object, when editing
let pModalOriginalStr = {};    // key -> snapshot string value, for diffing

// Drives the on-screen edit form: which fields exist, how they're grouped,
// and how each renders.
const PROPERTY_FIELDS = [
  { key:'propertyCode', label:'Property Code', group:'Basic Info', placeholder:'MYLA002', example:'MYLA002' },
  { key:'name', label:'Property Name', group:'Basic Info', required:true, example:'Green Meadows' },
  { key:'builder', label:'Builder', group:'Basic Info', example:'ABC Builders' },
  { key:'location', label:'Location', group:'Basic Info', required:true, example:'Velachery, Chennai' },
  { key:'type', label:'Type', group:'Basic Info', datalist:true, example:'Apartments' },
  { key:'config', label:'Configuration', group:'Basic Info', placeholder:'2BHK / 3BHK', example:'2BHK / 3BHK' },
  { key:'status', label:'Status', group:'Pricing & Status', options:['Under Construction','Ready to Move'], example:'Under Construction' },
  { key:'possession', label:'Possession', group:'Pricing & Status', example:'Dec 2027' },
  { key:'startingPrice', label:'Starting Price', group:'Pricing & Status', example:'₹65L+' },
  { key:'pricePerSqft', label:'Price / Sqft', group:'Pricing & Status', example:'₹5500/Sqft' },
  { key:'availability', label:'Availability', group:'Pricing & Status', example:'Available' },
  { key:'totalUnits', label:'Total Units', group:'Specifications', example:'100' },
  { key:'sqftRange', label:'Sqft Range', group:'Specifications', example:'900-1800 Sq.Ft' },
  { key:'totalLandArea', label:'Total Land Area', group:'Specifications', example:'5 Acres' },
  { key:'uds', label:'UDS (Undivided Share)', group:'Specifications', example:'600 Sqft UDS' },
  { key:'totalFloors', label:'Total Floors', group:'Specifications', example:'G+5' },
  { key:'parking', label:'Parking', group:'Specifications', example:'1' },
  { key:'parkingType', label:'Parking Type', group:'Specifications', example:'Covered' },
  { key:'vastu', label:'Vastu', group:'Specifications', example:'Yes' },
  { key:'highlights', label:'Highlights', group:'Description', textarea:true, wide:true, hint:'Comma-separated', example:'Highlight One,Highlight Two,Highlight Three' },
  { key:'amenities', label:'Amenities', group:'Description', textarea:true, wide:true, hint:'Comma-separated', example:'Swimming Pool,Gym,Clubhouse' },
  { key:'nearby', label:'Nearby', group:'Description', example:'Nearby area' },
  { key:'nearbyLandmark', label:'Nearby Landmark', group:'Description', example:'Landmark name' },
  { key:'connectivity', label:'Connectivity', group:'Description', wide:true, example:'Metro / Road connectivity details' },
  // The text Share Details copies for WhatsApp. It has no Inventory column — the brochure pipeline
  // writes it once, and "Sync from Sheet" never replaces it — so this is the place to correct it.
  { key:'detailsText', label:'WhatsApp copy text (Share Details)', group:'Description', textarea:true, wide:true, rows:10, sheetless:true, hint:'What Share Details copies for WhatsApp', example:'' },
  { key:'contactName', label:'Contact Name', group:'Contact', example:'Swaminathan' },
  { key:'contactNumber', label:'Contact Number', group:'Contact', example:'98848 83370' },
];

function ensurePModalFormBuilt(){
  const container = document.getElementById('pmForm');
  if(container.dataset.built) return;
  container.dataset.built = '1';
  const groups = [];
  const byGroup = {};
  PROPERTY_FIELDS.forEach(f=>{
    if(!byGroup[f.group]){ byGroup[f.group]=[]; groups.push(f.group); }
    byGroup[f.group].push(f);
  });
  let html = '';
  groups.forEach(g=>{
    html += `<div class="pf-group"><div class="pf-group-title">${escapeHtml(g)}</div><div class="pf-grid">`;
    byGroup[g].forEach(f=>{
      html += `<div class="pf-field${f.wide?' pf-wide':''}" id="pfw_${f.key}">
        <label for="pf_${f.key}">${escapeHtml(f.label)}${f.required?' *':''}</label>`;
      if(f.options){
        html += `<select id="pf_${f.key}" oninput="onPModalFieldInput('${f.key}')">` +
          f.options.map(o=>`<option value="${escapeHtml(o)}">${escapeHtml(o)}</option>`).join('') + `</select>`;
      } else if(f.textarea){
        html += `<textarea id="pf_${f.key}" rows="${f.rows||2}" placeholder="${escapeHtml(f.hint||'')}" oninput="onPModalFieldInput('${f.key}')"></textarea>`;
      } else {
        const listAttr = f.datalist ? ` list="pf_${f.key}_list"` : '';
        html += `<input type="text" id="pf_${f.key}"${listAttr} placeholder="${escapeHtml(f.placeholder||'')}" oninput="onPModalFieldInput('${f.key}')">`;
        if(f.datalist) html += `<datalist id="pf_${f.key}_list"></datalist>`;
      }
      html += `<div class="pf-diff" id="pfd_${f.key}"></div></div>`;
    });
    html += `</div></div>`;
  });
  container.innerHTML = html;
}

function refreshPModalTypeDatalist(){
  const list = document.getElementById('pf_type_list');
  if(!list) return;
  const types = [...new Set(properties.map(p=>p.type).filter(Boolean))].sort();
  list.innerHTML = types.map(t=>`<option value="${escapeHtml(t)}"></option>`).join('');
}

function populatePModalForm(data){
  data = data || {};
  PROPERTY_FIELDS.forEach(f=>{
    const val = data[f.key]!=null ? String(data[f.key]) : '';
    pModalOriginalStr[f.key] = val;
    const el = document.getElementById('pf_'+f.key);
    el.value = val;
    updateFieldDiff(f.key);
  });
  updateJsonPreview();
}

function onPModalFieldInput(key){
  updateFieldDiff(key);
  updateJsonPreview();
}

function updateFieldDiff(key){
  const el = document.getElementById('pf_'+key);
  const diffEl = document.getElementById('pfd_'+key);
  const wrap = document.getElementById('pfw_'+key);
  if(!el || !diffEl || !wrap) return;
  const cur = el.value;
  const orig = pModalOriginalStr[key] || '';
  if(pModalMode==='edit' && cur !== orig){
    wrap.classList.add('pf-changed');
    const oldTxt = orig ? `<s class="pf-old">${escapeHtml(orig)}</s>` : `<s class="pf-old pf-empty">empty</s>`;
    const newTxt = cur ? `<span class="pf-new">${escapeHtml(cur)}</span>` : `<span class="pf-new pf-empty">empty</span>`;
    diffEl.innerHTML = `${oldTxt} → ${newTxt}`;
    diffEl.classList.add('show');
  } else {
    wrap.classList.remove('pf-changed');
    diffEl.classList.remove('show');
    diffEl.innerHTML = '';
  }
}

function buildDataFromForm(){
  const base = pModalMode==='edit' && pModalOriginalFull ? {...pModalOriginalFull} : {};
  PROPERTY_FIELDS.forEach(f=>{
    base[f.key] = document.getElementById('pf_'+f.key).value.trim();
  });
  return base;
}

function updateJsonPreview(){
  const jsonEl = document.getElementById('pmJson');
  if(jsonEl) jsonEl.value = JSON.stringify(buildDataFromForm(), null, 2);
}

function discardPModalChanges(){
  populatePModalForm(pModalOriginalFull || {});
  document.getElementById('pmErr').classList.remove('show');
  showToast('Changes discarded');
}

// Accepts either the dashboard's own schema or the alternate flat schema
// (propertyType/price/priceInCr/readyToMove/builtupArea/...) used by some
// listing sources, and fills in the fields the grid/detail view rely on.
function normalizeProperty(data){
  // Raw source fields always win over a previously-derived value, so
  // re-editing price/type/status/etc. on an already-saved alt-schema
  // property actually changes what's displayed instead of being masked
  // by whatever got baked in on the first save.
  const propertyCode = data.propertyCode || data.propertyId || '';
  const type = data.type || data.propertyType || 'Property';
  const builder = data.builder || 'Individual Owner';
  let startingPrice;
  if(data.startingPrice) startingPrice = data.startingPrice;
  else if(data.price) startingPrice = data.price;
  else if(data.priceInCr) startingPrice = `₹${data.priceInCr} Cr`;
  else startingPrice = 'Price on Request';
  let status;
  if(data.status){
    status = data.status;
  } else if(data.readyToMove !== undefined || data.newOrResale !== undefined){
    status = (data.readyToMove==='Yes' || data.newOrResale==='Resale') ? 'Ready to Move' : 'Under Construction';
  } else {
    status = 'Under Construction';
  }
  const possession = data.possession || data.possessionDate || 'Contact for details';
  const sqftRange = data.sqftRange || data.builtupArea || data.superBuiltupArea || data.carpetArea || '';
  return { ...data, propertyCode, type, builder, startingPrice, status, possession, sqftRange };
}

function openAddModal(){
  if(window.PinAgent){ window.PinAgent.addProperty(); return; }
  pModalMode = 'add'; pModalEditId = null; pModalOriginalFull = null;
  document.getElementById('pmTitle').textContent = 'Add New Property';
  document.getElementById('pmErr').classList.remove('show');
  ensurePModalFormBuilt();
  refreshPModalTypeDatalist();
  populatePModalForm({ status:'Under Construction' });
  const jsonEl = document.getElementById('pmJson');
  jsonEl.readOnly = false;
  jsonEl.value = '';
  document.getElementById('pmJsonSummary').textContent = 'Paste JSON to fill in the form (optional)';
  document.getElementById('pmJsonActions').classList.add('show');
  document.getElementById('pModal').classList.add('open');
}

function openEditModal(id){
  if(officeOnly()) return;
  const p = properties.find(x=>x.id===id);
  if(!p) return;
  pModalMode = 'edit'; pModalEditId = id; pModalOriginalFull = {...p};
  document.getElementById('pmTitle').textContent = 'Edit Property';
  document.getElementById('pmErr').classList.remove('show');
  ensurePModalFormBuilt();
  refreshPModalTypeDatalist();
  populatePModalForm(p);
  document.getElementById('pmJson').readOnly = true;
  document.getElementById('pmJsonSummary').textContent = 'View JSON (live preview, read-only)';
  document.getElementById('pmJsonActions').classList.remove('show');
  document.getElementById('pModal').classList.add('open');
}

// Add-mode only: lets someone paste a full property JSON (e.g. from
// exportProperty on another listing, or hand-written) and have it fill
// in the form fields in one shot, instead of retyping every field.
function loadPModalJson(){
  const errBox = document.getElementById('pmErr');
  const raw = document.getElementById('pmJson').value.trim();
  if(!raw){ errBox.textContent = 'Paste a property JSON above first.'; errBox.classList.add('show'); return; }
  let data;
  try{ data = JSON.parse(raw); }
  catch(e){ errBox.textContent = 'Invalid JSON — check for missing commas or quotes. ('+e.message+')'; errBox.classList.add('show'); return; }
  errBox.classList.remove('show');
  // Runs the same alt-schema mapping used at save time (propertyType/price/
  // priceInCr/readyToMove/builtupArea/...) so JSON from other listing
  // sources still lands in the right form fields, not just this app's own shape.
  populatePModalForm(normalizeProperty(data));
  showToast('JSON loaded — review the form below and Save');
}

// Add-mode only: fills the JSON box with a blank template (every field
// PROPERTY_FIELDS knows about, with an example value) so it can be copied
// out, filled in elsewhere, and pasted back — or edited right there and
// loaded with loadPModalJson().
function insertPModalJsonTemplate(){
  const tmpl = {};
  PROPERTY_FIELDS.forEach(f => { tmpl[f.key] = f.example || ''; });
  const jsonEl = document.getElementById('pmJson');
  jsonEl.value = JSON.stringify(tmpl, null, 2);
  document.getElementById('pmJsonWrap').open = true;
  jsonEl.focus();
  showToast('Template inserted — edit the values, then Load into form or paste elsewhere');
}

function closePModal(){
  document.getElementById('pModal').classList.remove('open');
}

async function savePModal(){
  const errBox = document.getElementById('pmErr');
  // Not saved from this device's old copy (see saveProperty): said here, with the form still open and
  // everything typed kept.
  if(window.dashboardFirebase && window.dashboardFirebase.isLive && !window.dashboardFirebase.isLive()){
    errBox.textContent = 'Still connecting — your changes are kept here. Press Save again in a moment.';
    errBox.classList.add('show');
    return;
  }

  // Add mode: if the form's still empty but JSON was pasted (and never
  // explicitly "Load"ed), apply it now — otherwise Save silently fails
  // the name/location check even though the pasted JSON has both.
  if(pModalMode === 'add'){
    const formSoFar = buildDataFromForm();
    const rawJson = document.getElementById('pmJson').value.trim();
    if((!formSoFar.name || !formSoFar.location) && rawJson){
      let parsed;
      try{ parsed = JSON.parse(rawJson); }
      catch(e){ errBox.textContent='Invalid JSON — check for missing commas or quotes. ('+e.message+')'; errBox.classList.add('show'); return; }
      populatePModalForm(normalizeProperty(parsed));
    }
  }

  let data = buildDataFromForm();
  if(!data.name || !data.location){ errBox.textContent='Property must have at least a "name" and "location".'; errBox.classList.add('show'); return; }
  errBox.classList.remove('show');

  data = normalizeProperty(data);

  const mode = pModalMode;
  let previousEntry = null;
  // Diff before the array is mutated — afterwards pModalOriginalFull and the
  // stored entry are the same object and every field compares equal.
  const diffs = mode==='edit' ? diffPropertyFields(pModalOriginalFull, data) : [];
  data.updatedAt = Date.now();
  if(mode==='add'){
    data.id = 'p'+Date.now();
    data.createdAt = Date.now();
    properties.unshift(data);
  } else {
    data.id = pModalEditId;
    const idx = properties.findIndex(p=>p.id===pModalEditId);
    previousEntry = idx>-1 ? properties[idx] : null;
    if(idx>-1) properties[idx] = data;
  }
  closePModal();
  refreshAfterDataChange();
  if(mode==='edit') openDetail(data.id);

  try{
    await window.dashboardFirebase.saveProperty(data);
    showToast(mode==='add' ? '✓ Property added successfully' : '✓ Property updated successfully');
    if(mode==='edit'){
      recordChanges(data, 'update', diffs);
    } else {
      recordChanges(data, 'create', [{
        field:'(property)', label:'New property added', from:'',
        to:`${data.name} — ${data.location}`
      }]);
    }
  }catch(e){
    if(mode==='add'){
      properties = properties.filter(p=>p.id!==data.id);
    } else if(previousEntry){
      const idx = properties.findIndex(p=>p.id===data.id);
      if(idx>-1) properties[idx] = previousEntry;
    }
    refreshAfterDataChange();
    showToast('✗ Save failed — check your connection and try again');
  }
}

async function deleteProperty(id){
  if(officeOnly()) return;
  const p = properties.find(x=>x.id===id);
  if(!p) return;
  // A property still in use leaves the board's cards and the CRM's leads pointing at nothing: say
  // who before asking. Best-effort — if the question cannot be asked, the plain warning stands.
  let inUse = '';
  try{
    const u = window.dashboardFirebase && window.dashboardFirebase.propertyUsage
      ? await window.dashboardFirebase.propertyUsage(p.id, p.propertyCode) : null;
    if(u && (u.cards.length || u.leads)){
      const parts = [];
      if(u.cards.length) parts.push(`${u.cards.length} Shoot & Media card${u.cards.length>1?'s':''} (${u.cards.slice(0,3).join(', ')}${u.cards.length>3?', …':''})`);
      if(u.leads) parts.push(`${u.leads} CRM lead${u.leads>1?'s':''}`);
      inUse = `\n\nStill linked to it: ${parts.join(' and ')}. They will keep its code but no longer find the property.`;
    }
  }catch(e){ console.warn('property usage check failed', e); }
  if(!confirm(`Delete "${p.name}"? This cannot be undone.${inUse}`)) return;
  // The full document goes into the change log (append-only) FIRST — it is the only copy left once
  // the property is gone. No safety copy, no delete.
  let logged = null;
  try{
    logged = await recordChanges(p, 'delete', [{
      field:'(property)', label:'Property deleted',
      from:`${p.name} — ${p.location}`, to:''
    }], { snapshot: JSON.stringify(p) }, true);
  }catch(e){
    showToast('✗ Not deleted — its safety copy could not be saved. Check your connection and try again.');
    return;
  }
  properties = properties.filter(x=>x.id!==id);
  closeDetail();
  refreshAfterDataChange();
  try{
    await window.dashboardFirebase.deleteProperty(id);
    showToast('Property deleted');
  }catch(e){
    properties.unshift(p);
    refreshAfterDataChange();
    // The log already says "Property deleted": it must not stay as a step to take in the sheet.
    // That entry is set aside (marked done) and a line says the delete did not go through.
    (logged || []).forEach(c => {
      c.appliedToSheet = true;
      window.dashboardFirebase.setChangeApplied(c.id, true).catch(err => console.error(err));
    });
    recordChanges(p, 'update', [{ field:'(property)', label:'Delete did not go through — property kept (ignore the delete above)',
      from:'', to:`${p.name} — ${p.location}` }]).catch(err => console.error(err));
    renderChangesIfOpen();
    showToast('✗ Delete failed — check your connection and try again');
  }
}

// ═══════ CHANGE LOG ═══════
// The inventory sheet stays the place data is typed, and nothing writes back
// to it automatically. This log is the bridge: every edit made here is
// recorded with its before/after value so it can be found later and applied
// to the sheet by hand, then ticked off. It doubles as the only surviving
// copy of a deleted property, which is why delete records carry a full
// snapshot and why nothing in this collection is ever removed.
let changeLog = [];
let changeLogLoaded = false;
let changeFilter = 'pending'; // 'pending' | 'applied' | 'all'
let changeSearch = '';

const SHEETLESS_FIELDS = new Set(PROPERTY_FIELDS.filter(f => f.sheetless).map(f => f.key));

function newChangeId(){
  return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2,8);
}

// Compares only the fields the edit form can actually change, so a value
// rewritten identically by normalizeProperty never shows up as a false edit.
function diffPropertyFields(before, after){
  const out = [];
  PROPERTY_FIELDS.forEach(f=>{
    const from = before && before[f.key]!=null ? String(before[f.key]) : '';
    const to   = after  && after[f.key]!=null  ? String(after[f.key])  : '';
    if(from !== to) out.push({ field:f.key, label:f.label, from, to });
  });
  return out;
}

function changeStamp(p){
  return {
    propertyId: p.id || '',
    propertyCode: p.propertyCode || '',
    propertyName: p.name || '',
    propertyLocation: p.location || '',
    propertyType: p.type || ''
  };
}

// Fire-and-forget on purpose: a failure to write the audit trail must never
// roll back or block the property edit the user actually asked for. It warns
// instead, so a silent gap in the log can't go unnoticed.
// mustSave: the entry has to land before the change it records goes ahead (a delete — the log is
// the only copy left afterwards); a failure is passed on instead of only noted.
async function recordChanges(property, kind, diffs, extra, mustSave){
  if(!diffs.length) return;
  // Team activity: every office change to a property passes here (add, edit, sold out, interest,
  // missing data, map pin, delete) — one line each, with what changed.
  if(window.PinActivity && property) window.PinActivity.log(kind === 'create' ? 'property-add' : kind === 'delete' ? 'property-delete' : 'property-edit',
    { ft: 'property', fi: property.id, fn: (property.propertyCode ? property.propertyCode + ' · ' : '') + (property.name || ''), x: diffs.map(d => d.label || d.field).filter(Boolean).join(', ').slice(0, 110) });
  const at = Date.now();
  const by = (window.dashboardAuth && window.dashboardAuth.getUserEmail()) || '';
  const stamp = changeStamp(property);
  const entries = diffs.map(d => ({
    id: newChangeId(),
    ...stamp, ...d,
    kind, at, by,
    // A field with no Inventory column (Share Details) has nothing to copy to the sheet.
    appliedToSheet: SHEETLESS_FIELDS.has(d.field),
    ...(extra||{})
  }));
  changeLog = entries.concat(changeLog);
  renderChangesIfOpen();
  try{
    await window.dashboardFirebase.saveChanges(entries);
  }catch(e){
    changeLog = changeLog.filter(c => !entries.some(x => x.id === c.id));
    renderChangesIfOpen();
    if(mustSave) throw e;
    showToast('⚠ Saved, but the change log entry failed to record');
    return null;
  }
  return entries;
}

function refreshAfterDataChange(){
  rebuildSearchIndex();
  updateStats();
  renderAgentFilter();
  loadPropTeam();
  applyFilters();
  updateMissingCount();
  renderMissing();
  // After applyFilters, so the map's first render has a filtered list to
  // draw rather than an empty one.
  bootMapView();
}

// Duplicates are REPORTED, never hidden.
//
// The same property is in the inventory twice — a sheet-synced record with a
// code, and an earlier import or a manually added one without. On the map
// that showed as two pins at one place with one price, which is how it was
// spotted.
//
// An earlier version of this filtered them out of every view automatically.
// That was wrong: it is a standing rule applied to the owner's data for the
// life of the product, and the day it judges wrongly it hides a real property
// and costs a sale, silently. Clearing out duplicate records is a one-time
// job on the data itself.
//
// So every record stays visible, the detector only points at pairs worth
// looking at, and the owner deletes the spare one — which goes to the
// append-only change log and stays recoverable.
let duplicateRecords = [];
window.applyPropertiesSnapshot = function(list){
  properties = list || [];
  duplicateRecords = window.PinDedupe ? window.PinDedupe.findDuplicates(properties).pairs : [];
  refreshAfterDataChange();
  migrateLegacyInterests();
  openLinkedProperty();
  refreshOpenDetail();
};
// An open property follows the live data: its header, Sold Out and favourite state, agents and Call
// — the tab being read is left alone. Deleted elsewhere: the panel closes and says so.
function refreshOpenDetail(){
  const dp = document.getElementById('dp');
  if(!currentDetailId || !dp || !dp.classList.contains('open')) return;
  const p = properties.find(x=>x.id===currentDetailId);
  if(!p){ closeDetail(); showToast(window.PinAgent ? 'That property is no longer shared with you' : 'That property was removed'); return; }
  if(window.PinAgent && dpAgentSig !== agentSigOf(p)){ renderDetail(p.id); return; }
  if(window.PinAgent && dpMatchSig !== agentMatchSig(p)){ dpMatchSig = agentMatchSig(p); if(document.getElementById('dpMatches')) renderMatchingBuyers(p.id); }
  const isSoldOut = !!p.soldOut, fav = favorites.includes(p.id);
  document.getElementById('dpFav').classList.toggle('active', fav);
  document.getElementById('dpFav').textContent = fav ? '★ Saved' : '★ Save';
  document.getElementById('dpSoldOut').classList.toggle('sold-out', isSoldOut);
  document.getElementById('dpSoldOut').textContent = isSoldOut ? '✓ Marked Sold Out' : '🏷️ Mark Sold Out';
  document.getElementById('dpHero').innerHTML = PinPropertyView.hero(p);
  document.getElementById('dpMabCall').href = 'tel:' + (p.contactNumber || '');
  document.getElementById('dpMabCall').style.display = p.contactNumber ? '' : 'none';
  document.querySelectorAll('.interest-btn').forEach(b => b.classList.toggle('active', b.dataset.lvl === (p.interestLevel || '')));
  if(document.activeElement && document.activeElement.classList && document.activeElement.classList.contains('dp-agent-sel')) return;
  renderPropAgents(p);
}
window.getDuplicateRecords = () => duplicateRecords;

// dashboard.html?property=ID opens that property's full record — every tab, Internal Notes and
// Notes & CRM included. The Property & Media board, the CRM and every shared property link come
// here (property.html forwards its links). Matched by document id or Property_ID, opened once.
let linkedProperty = null, linkedMissTimer = null;
try { linkedProperty = new URLSearchParams(location.search).get('property'); } catch (e) {}
function openLinkedProperty(){
  if(!linkedProperty || !properties.length) return;
  const want = String(linkedProperty).toLowerCase();
  const p = properties.find(x => String(x.id).toLowerCase() === want) || properties.find(x => String(x.propertyCode || '').toLowerCase() === want);
  // A first snapshot from the local cache may not have it yet; the next one is tried too.
  if(p){
    linkedProperty = null;
    // Out of the address FIRST: openDetail adds its own history entry, which the clean-up would
    // otherwise rewrite — leaving ?property= in place for a refresh to reopen.
    try { const u = new URL(location.href); u.searchParams.delete('property'); history.replaceState(null, '', u.pathname + u.search + u.hash); } catch (e) {}
    openDetail(p.id);
  } else if(!linkedMissTimer){
    // The first list may be this device's saved copy; the server's follows. Give it a moment, then
    // say the link found nothing rather than leave the person on the grid wondering.
    linkedMissTimer = setTimeout(() => {
      if(linkedProperty && typeof showToast === 'function') showToast(`No property “${linkedProperty}” here — it may have been deleted or renamed.`);
      linkedProperty = null;
    }, 8000);
  }
}

// What was merged, and on what evidence. Hiding a record without being able
// to say which one and why would be worse than showing the duplicate: the
// owner has to be able to check the call and remove the loser at source.
window.showDuplicates = function(){
  if(officeOnly()) return;
  const pairs = duplicateRecords;
  if(!pairs.length) return;
  const rows = pairs.map(x => `
    <div class="dup-row">
      <div class="dup-keep"><span class="dup-tag keep">From the sheet</span>
        <b>${escapeHtml(x.keep.propertyCode || x.keep.id)}</b> ${escapeHtml(x.keep.name || '')}
        <i>${escapeHtml(x.keep.location || '')}</i></div>
      <div class="dup-drop"><span class="dup-tag drop">The spare</span>
        <b>${escapeHtml(x.drop.propertyCode || x.drop.id)}</b> ${escapeHtml(x.drop.name || '')}
        <i>${escapeHtml(x.drop.location || '')}</i></div>
      <div class="dup-why">These look like one property: ${escapeHtml(x.why)}.</div>
      <div class="dup-act">
        <button type="button" class="dup-del" data-del="${escapeHtml(String(x.drop.id))}">Delete the spare record</button>
        <span class="dup-hint">The sheet record is kept. A delete is logged and can be undone from Changes.</span>
      </div>
    </div>`).join('');
  const el = document.createElement('div');
  el.className = 'dup-sheet';
  el.innerHTML = `
    <div class="dup-box" role="dialog" aria-label="Duplicate records">
      <div class="dup-hd">
        <div><b>${pairs.length} propert${pairs.length > 1 ? 'ies look like they are' : 'y looks like it is'} in the inventory twice</b>
          <div class="dup-sub">Everything is still showing — nothing has been hidden or changed. Check each pair,
            and delete the spare record where you agree. This is a one-off tidy-up of the data, not a rule that
            keeps running.</div></div>
        <button type="button" class="dup-x" aria-label="Close">✕</button>
      </div>
      <div class="dup-body">${rows}</div>
    </div>`;
  const close = () => el.remove();
  el.addEventListener('click', async ev => {
    if(ev.target === el || ev.target.closest('.dup-x')) return close();
    const del = ev.target.closest('.dup-del');
    if(!del) return;
    const id = del.getAttribute('data-del');
    del.disabled = true;
    // deleteProperty asks for confirmation itself and writes the whole
    // document to the append-only change log on its way out.
    await deleteProperty(id);
    const row = del.closest('.dup-row');
    if(row && !properties.some(p => p.id === id)) row.remove();
    else del.disabled = false;
    if(!el.querySelector('.dup-row')) close();
  });
  document.addEventListener('keydown', function esc(ev){
    if(ev.key === 'Escape'){ close(); document.removeEventListener('keydown', esc); }
  });
  document.body.appendChild(el);
};

// One-time lift of interest levels out of the old per-browser store and onto
// the property documents. Never overwrites a level already set on the server,
// and never clears localStorage — the original stays put as a fallback copy
// in case anything about the upload goes wrong.
let interestMigrationRan = false;
async function migrateLegacyInterests(){
  if(interestMigrationRan || !properties.length || window.PinAgent) return;
  interestMigrationRan = true;
  let legacy;
  try{ legacy = JSON.parse(localStorage.getItem('pinInterests')) || {}; }catch(e){ return; }
  let moved = 0;
  for(const [id,lvl] of Object.entries(legacy)){
    if(!lvl) continue;
    const p = properties.find(x=>x.id===id);
    if(!p || p.interestLevel) continue;
    p.interestLevel = lvl;
    try{ await window.dashboardFirebase.saveProperty(p); moved++; }
    catch(e){ p.interestLevel = ''; interestMigrationRan = false; return; }
  }
  if(moved) refreshAfterDataChange();
}

// ═══════ SYNC FROM INVENTORY SHEET ═══════
// Pulls the Inventory master sheet into the dashboard on demand, via
// api/sync-inventory.js. Always previews first: the button runs a dry run,
// shows exactly what would change, and only writes after confirmation — a
// sheet sync touches every property, so it should never be one careless click.
let syncBusy = false;

// `only` is the list of property ids the person ticked. Absent means the whole
// plan, which is what the Apply-all button still sends.
// On an apply, the "Keep old in Notes" ticks go with it — for every property applied, the fields whose
// old value is kept (none ticked: just the update).
async function callSync(dryRun, only){
  const body = only && only.length ? { dryRun, only } : { dryRun };
  if(!dryRun){
    const ids = only && only.length ? only : syncPendingChanges().map(c => c.id);
    body.keep = Object.fromEntries(ids.map(id => [id, [...(syncKeep.get(id) || [])]]));
  }
  return postSync(body);
}
async function postSync(body){
  const token = window.dashboardAuth && await window.dashboardAuth.getIdToken();
  if(!token) throw new Error('You appear to be signed out. Reload and sign in again.');
  const res = await fetch('/api/sync-inventory', {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  let data;
  try{ data = await res.json(); }
  catch{ throw new Error(`Server returned ${res.status}. Try again in a moment.`); }
  if(!res.ok || data.error) throw new Error(data.error || `Sync failed (${res.status}).`);
  return data;
}

// Which properties are ticked, and which have already been written this
// session. Kept in module state rather than read back off the DOM so a
// re-render cannot silently lose the selection.
let syncPlanData = null;
let syncSelected = new Set();
let syncApplied = new Set();
// Per property, the fields whose old value is kept in Notes when it is applied (the person's ticks;
// pre-ticked where the sheet's value has less than the dashboard's).
let syncKeep = new Map();
function toggleSyncKeep(cb){
  const id = cb.dataset.id, field = cb.dataset.field;
  const set = syncKeep.get(id) || new Set();
  if(cb.checked) set.add(field); else set.delete(field);
  syncKeep.set(id, set);
  cb.closest('.sync-keep-t').classList.toggle('on', cb.checked);
}
// Detail earlier syncs replaced: the person ticks what to keep in Notes; the rest is "just an update".
let syncRecover = [];
async function saveSyncRecover(btn){
  const boxes = [...document.querySelectorAll('#syncBody .sync-rec-cb')];
  const pick = cb => { const [p, i] = cb.dataset.k.split('.').map(Number); const r = syncRecover[p], it = r && r.items[i]; return it ? { id: r.id, field: it.field, from: it.from } : null; };
  const recover = boxes.filter(cb => cb.checked).map(pick).filter(Boolean);
  const decline = boxes.filter(cb => !cb.checked).map(pick).filter(Boolean);
  if(!recover.length && !decline.length) return;
  const original = btn.textContent;
  btn.disabled = true; btn.textContent = 'Saving…';
  try{
    const d = await postSync({ recover, decline });
    const box = document.getElementById('syncRecover');
    if(box) box.outerHTML = `<div class="sync-recover" id="syncRecover"><div class="sync-rec-done">✓ ${d.recovered ? `Old values saved in the Notes of ${d.recovered} propert${d.recovered===1?'y':'ies'}` : 'Nothing added to Notes'}${decline.length ? ` · ${decline.length} left as just an update` : ''}.</div></div>`;
    showToast(d.recovered ? `✓ Kept in Notes for ${d.recovered} propert${d.recovered===1?'y':'ies'}` : '✓ Saved');
  }catch(e){
    btn.disabled = false; btn.textContent = original;
    showToast(e.message);
  }
}
function syncRecoverHtml(list){
  syncRecover = list || [];
  if(!syncRecover.length) return '';
  const n = syncRecover.reduce((a, p) => a + p.items.length, 0);
  const day = t => { const d = new Date(t); return isNaN(d) ? '' : d.toLocaleDateString('en-IN', { day:'numeric', month:'short' }); };
  return `<details class="sync-recover" id="syncRecover"${(syncPlanData && (syncPlanData.created + syncPlanData.updated) === 0) ? ' open' : ''}>
    <summary><b>📝 Detail earlier syncs replaced</b><span>${syncRecover.length} propert${syncRecover.length===1?'y':'ies'} · ${n} old value${n===1?'':'s'} — pick what to keep in Notes</span></summary>
    <div class="sync-rec-hint"><b>Ticked:</b> the old value is saved in that property's Notes. <b>Unticked:</b> just an update — left as the sheet has it, and not asked again. The property itself is not changed either way.</div>
    ${syncRecover.map((p, pi) => `<div class="sync-rec-p">
      <div class="sync-rec-h"><span class="chg-code">${escapeHtml(p.id)}</span><span class="chg-name">${escapeHtml(p.name || '')}</span></div>
      ${p.items.map((it, ii) => `<label class="sync-rec-i"><input type="checkbox" class="sync-rec-cb" data-k="${pi}.${ii}" checked>
        <span class="sync-rec-t"><span class="chg-field">${escapeHtml(it.field)}</span>
          <span class="sync-rec-old">${escapeHtml(it.from)}</span>
          <span class="chg-arrow">→</span> <span class="chg-to">${escapeHtml(it.to || '—')}</span>
          ${it.takenAt ? `<span class="sync-rec-when">until ${escapeHtml(day(it.takenAt))}</span>` : ''}</span></label>`).join('')}
    </div>`).join('')}
    <div class="sync-rec-bar"><button type="button" class="sync-rec-btn" onclick="saveSyncRecover(this)">Save choices</button></div>
  </details>`;
}

function syncPendingChanges(){
  return ((syncPlanData && syncPlanData.changes) || []).filter(c => !syncApplied.has(c.id));
}
function toggleSyncOne(id, on){
  if(on) syncSelected.add(id); else syncSelected.delete(id);
  updateSyncFooter();
}
function toggleSyncAll(on){
  syncSelected = on ? new Set(syncPendingChanges().map(c => c.id)) : new Set();
  document.querySelectorAll('#syncBody .sync-pick:not(:disabled)').forEach(cb => { cb.checked = on; });
  updateSyncFooter();
}
function markSyncRowApplied(id){
  syncApplied.add(id);
  syncSelected.delete(id);
  const row = document.querySelector('#syncBody .sync-row[data-sync-id="' + CSS.escape(id) + '"]');
  if(!row) return;
  row.classList.add('applied');
  const pick = row.querySelector('.sync-pick');
  if(pick){ pick.checked = false; pick.disabled = true; }
  row.querySelectorAll('.sync-keep-t input').forEach(cb => { cb.disabled = true; });   // decided with the write
  const one = row.querySelector('.sync-one-btn');
  if(one){ one.textContent = 'Updated'; one.disabled = true; }
}
function updateSyncFooter(){
  const n = syncSelected.size;
  const pending = syncPendingChanges().length;
  const selBtn = document.getElementById('syncApplySelBtn');
  const allBtn = document.getElementById('syncApplyBtn');
  if(selBtn){
    selBtn.style.display = n ? '' : 'none';
    selBtn.textContent = '\u2713 Apply ' + n + ' selected';
  }
  if(allBtn){
    allBtn.style.display = pending ? '' : 'none';
    allBtn.textContent = '\u2713 Apply all ' + pending;
  }
  const all = document.getElementById('syncPickAll');
  if(all){
    all.checked = pending > 0 && n === pending;
    all.indeterminate = n > 0 && n < pending;
  }
}

function renderSyncPreview(d){
  syncPlanData = d;
  syncSelected = new Set();
  syncApplied = new Set();
  // Pre-ticked: where the sheet's value has less than the dashboard's.
  syncKeep = new Map((d.changes || []).map(c => [c.id, new Set((c.fields || []).filter(f => f.keep).map(f => f.field))]));
  const rows = (d.changes || []).map(c => {
    const sid = escapeHtml(c.id);
    // Every line with an old value can keep it in Notes — the person decides; the sheet's value applies either way.
    const keepT = f => c.kind === 'update' && String(f.from || '').trim()
      ? `<label class="sync-keep-t${f.keep ? ' on' : ''}" title="Save the old value in this property's Notes — the sheet's value is applied either way">
          <input type="checkbox" data-id="${sid}" data-field="${escapeHtml(f.field)}"${f.keep ? ' checked' : ''} onchange="toggleSyncKeep(this)"> 📝 Keep old in Notes</label>` : '';
    const fields = (c.fields || []).map(f =>
      `<div class="sync-f"><span class="chg-field">${escapeHtml(f.field)}</span>
        <span class="chg-from">${escapeHtml(f.from || '—')}</span>
        <span class="chg-arrow">→</span>
        <span class="chg-to">${escapeHtml(f.to || '—')}</span>${keepT(f)}</div>`).join('');
    return `<div class="sync-row ${c.kind==='create'?'new':''}" data-sync-id="${sid}">
      <div class="sync-head">
        <label class="sync-pick-l"><input type="checkbox" class="sync-pick" aria-label="Select ${sid}"
               onchange="toggleSyncOne('${sid}', this.checked)"></label>
        <span class="chg-code">${sid}</span>
        <span class="chg-name">${escapeHtml(c.name || '')}</span>
        <span class="sync-kind">${c.kind === 'create' ? 'NEW' : 'UPDATE'}</span>
        <button type="button" class="sync-one-btn" onclick="applySyncOne('${sid}', this)">Update</button>
      </div>
      ${fields}
      ${c.moreFields ? `<div class="sync-more">…and ${c.moreFields} more field${c.moreFields===1?'':'s'}</div>` : ''}
    </div>`;
  }).join('');

  const prot = d.protectedFields || [];
  const protBlock = (prot.length || (d.skippedDeleted||[]).length) ? `
    <div class="sync-protected">
      <div class="sync-prot-title">🛡 Your dashboard edits are kept</div>
      ${prot.map(p=>`<div class="sync-prot-row"><span class="chg-code">${escapeHtml(p.id)}</span> ${p.fields.map(escapeHtml).join(', ')}</div>`).join('')}
      ${(d.skippedDeleted||[]).map(id=>`<div class="sync-prot-row"><span class="chg-code">${escapeHtml(id)}</span> not recreated (deleted here)</div>`).join('')}
      <div class="sync-prot-hint">These stay as edited in the dashboard because they're still Pending in 🕒 Changes. Tick an edit off there once the sheet has it — from then on the sheet governs that field again.</div>
    </div>` : '';
  return `
    <div class="sync-stats">
      <div class="sync-stat"><b>${d.created}</b><span>to add</span></div>
      <div class="sync-stat"><b>${d.updated}</b><span>to update</span></div>
      <div class="sync-stat"><b>${d.unchanged}</b><span>already current</span></div>
      <div class="sync-stat quiet"><b>${d.untouched}</b><span>not in sheet — untouched</span></div>
    </div>
    ${protBlock}
    ${(d.created + d.updated) === 0
      ? `<div class="empty-mini">Everything already matches the sheet. Nothing to do.</div>`
      : `<div class="sync-pickbar">
           <label class="sync-pick-l"><input type="checkbox" id="syncPickAll" onchange="toggleSyncAll(this.checked)"> Select all</label>
           <span class="sync-pickbar-hint">Tick the ones you want, or press Update on a single property.</span>
         </div>
         ${(d.changes || []).some(c => c.kind === 'update')
            ? `<div class="sync-keep-hint">📝 On each line: tick <b>Keep old in Notes</b> to save the dashboard's old value in that property's Notes, or leave it as <b>just an update</b>. The sheet's value is applied either way. Ticked for you where the sheet has less (a count in place of “3 cars per floor…”).</div>` : ''}
         ${(d.changesTotal || 0) > (d.changes || []).length
            ? `<div class="sync-more">Showing ${(d.changes||[]).length} of ${d.changesTotal} changed properties &mdash; Apply all still writes every one.</div>` : ''}
         <div class="sync-list">${rows}</div>`}
    ${syncRecoverHtml(d.recover)}`;
}

async function openSyncModal(){
  if(officeOnly()) return;
  if(syncBusy) return;
  syncBusy = true;
  const modal = document.getElementById('syncModal');
  const body = document.getElementById('syncBody');
  const btn = document.getElementById('syncApplyBtn');
  modal.classList.add('open');
  btn.style.display = 'none';
  body.innerHTML = '<div class="empty-mini">Reading the inventory sheet…</div>';
  try{
    const d = await callSync(true);
    body.innerHTML = renderSyncPreview(d);
    if((d.created + d.updated) > 0) btn.style.display = '';
    updateSyncFooter();
  }catch(e){
    body.innerHTML = `<div class="pmodal-err show">${escapeHtml(e.message)}</div>`;
  }finally{
    syncBusy = false;
  }
}

// One property, from its own row. The usual case is "that one looks right,
// take it" rather than committing to the whole sheet in a single click.
async function applySyncOne(id, btn){
  if(syncBusy) return;
  const original = btn.textContent;
  syncBusy = true;
  btn.disabled = true;
  btn.textContent = 'Updating...';
  try{
    const d = await callSync(false, [id]);
    (d.appliedIds || [id]).forEach(markSyncRowApplied);
    updateSyncFooter();
    showToast('\u2713 ' + id + ' updated from the sheet');
  }catch(e){
    btn.textContent = original;
    btn.disabled = false;
    showToast(e.message);
  }finally{
    syncBusy = false;
  }
}

// Everything ticked, in one write.
async function applySyncSelected(){
  const ids = [...syncSelected];
  if(!ids.length) return;
  const btn = document.getElementById('syncApplySelBtn');
  if(syncBusy) return;
  const original = btn.textContent;
  syncBusy = true;
  btn.disabled = true;
  btn.textContent = 'Syncing...';
  try{
    const d = await callSync(false, ids);
    (d.appliedIds || ids).forEach(markSyncRowApplied);
    updateSyncFooter();
    showToast('\u2713 Synced ' + d.written + ' propert' + (d.written===1?'y':'ies'));
  }catch(e){
    showToast(e.message);
  }finally{
    btn.textContent = original;
    btn.disabled = false;
    syncBusy = false;
  }
}

async function applySync(){
  if(syncBusy) return;
  syncBusy = true;
  const body = document.getElementById('syncBody');
  const btn = document.getElementById('syncApplyBtn');
  btn.disabled = true;
  btn.textContent = 'Syncing…';
  try{
    const d = await callSync(false);
    body.innerHTML = `<div class="sync-done">✓ Synced ${d.written} propert${d.written===1?'y':'ies'} from the sheet.
      <div class="sync-done-sub">${d.untouched} propert${d.untouched===1?'y':'ies'} not in the sheet were left untouched.</div></div>`;
    btn.style.display = 'none';
    showToast(`✓ Synced ${d.written} propert${d.written===1?'y':'ies'}`);
    // The grid updates itself — the Firestore listener fires on every write.
  }catch(e){
    body.innerHTML = `<div class="pmodal-err show">${escapeHtml(e.message)}</div>`;
  }finally{
    btn.disabled = false;
    btn.textContent = '✓ Apply to dashboard';
    syncBusy = false;
  }
}

function closeSyncModal(){
  document.getElementById('syncModal').classList.remove('open');
}

// ═══════ MISSING DATA ═══════
// The agent's data-quality worklist: every property listed with the fields it
// still lacks, so gaps surface BEFORE a client call instead of during one.
// Each gap can be fixed in place (saved to the property + change log, ready
// to copy into the sheet later) or marked "Not required" for that property —
// stored on the doc as naFields, so a plot stops nagging about floor numbers.
const MISSING_FIELDS = [
  { key:'config',        label:'Configuration',   group:'Core' },
  { key:'sqftRange',     label:'Built-up Area',   group:'Core' },
  { key:'startingPrice', label:'Price',           group:'Core', empty:['Price on Request'] },
  { key:'pricePerSqft',  label:'Rate / Sqft',     group:'Core' },
  { key:'possession',    label:'Possession',      group:'Core', empty:['Contact for details'] },
  { key:'availability',  label:'Availability',    group:'Core' },
  { key:'totalLandArea', label:'Land Area',       group:'Specs' },
  { key:'uds',           label:'UDS',             group:'Specs' },
  { key:'totalUnits',    label:'Total Units',     group:'Specs' },
  { key:'totalFloors',   label:'Total Floors',    group:'Specs' },
  { key:'floorNo',       label:'Floor No',        group:'Specs' },
  { key:'facing',        label:'Facing',          group:'Specs' },
  { key:'bathrooms',     label:'Bathrooms',       group:'Specs' },
  { key:'parking',       label:'Parking',         group:'Specs' },
  { key:'furnishing',    label:'Furnishing',      group:'Specs' },
  { key:'vastu',         label:'Vastu',           group:'Specs' },
  { key:'powerBackup',   label:'Power Backup',    group:'Specs' },
  { key:'approval',      label:'Approval',        group:'Specs' },
  { key:'propertyAge',   label:'Property Age',    group:'Specs' },
  { key:'zone',          label:'Zone',            group:'Location' },
  { key:'mapLink',       label:'Location Pin',    group:'Location' },
  { key:'nearbyLandmark',label:'Landmark',        group:'Location' },
  { key:'connectivity',  label:'Connectivity',    group:'Location' },
  { key:'highlights',    label:'Highlights',      group:'Marketing' },
  { key:'amenities',     label:'Amenities',       group:'Marketing' },
  { key:'photosLink',    label:'Photos Link',     group:'Marketing' },
  { key:'brochureLink',  label:'Brochure',        group:'Marketing' },
  { key:'detailsText',   label:'Share Details',   group:'Marketing' },
  { key:'contactName',   label:'Contact Name',    group:'Contact' },
  { key:'contactNumber', label:'Contact Number',  group:'Contact' }
];

function fieldIsMissing(p, f){
  if(Array.isArray(p.naFields) && p.naFields.includes(f.key)) return false;
  const v = p[f.key];
  if(v == null || String(v).trim() === '') return true;
  // Placeholder defaults count as missing — "Price on Request" on the card
  // usually means "nobody entered the price", and the agent should know that.
  return Array.isArray(f.empty) && f.empty.includes(String(v).trim());
}
function missingFieldsOf(p){ return MISSING_FIELDS.filter(f => fieldIsMissing(p, f)); }

let missingSearch = '';
let missingOpenEditor = null; // `${propId}|${fieldKey}` of the expanded editor

function updateMissingCount(){
  const n = properties.filter(p => missingFieldsOf(p).length).length;
  // The count lives on the rail now, beside the entry it belongs to.
  if(window.AppNav) window.AppNav.setBadge('missing', n);
  const btn = document.getElementById('missingCountBadge');
  if(!btn) return;
  btn.textContent = n;
  btn.style.display = n ? '' : 'none';
}

function openMissing(){
  if(officeOnly()) return;
  document.getElementById('missingPanel').classList.add('open');
  renderMissing();
}
function closeMissing(){
  document.getElementById('missingPanel').classList.remove('open');
  missingOpenEditor = null;
}
function onMissingSearch(v){ missingSearch = v.toLowerCase(); renderMissing(); }

function renderMissing(){
  const body = document.getElementById('missingBody');
  if(!body || !document.getElementById('missingPanel').classList.contains('open')) return;

  const list = properties
    .map(p => ({ p, miss: missingFieldsOf(p) }))
    .filter(x => x.miss.length)
    .filter(x => !missingSearch ||
      [x.p.propertyCode, x.p.name, x.p.location].join(' ').toLowerCase().includes(missingSearch))
    .sort((a,b) => b.miss.length - a.miss.length);

  const total = MISSING_FIELDS.length;
  document.getElementById('missingCount2').textContent =
    `${list.length} propert${list.length===1?'y':'ies'} with gaps`;

  if(!list.length){
    body.innerHTML = '<div class="empty-mini">🎉 Every property has all its agent-facing fields filled (or marked not required).</div>';
    return;
  }

  body.innerHTML = list.map(({p, miss}) => {
    const e = esc(p);
    const filled = total - miss.length;
    return `
    <div class="md-prop">
      <div class="md-head" onclick="openDetail('${e.id}')" title="Open property">
        <span class="chg-code">${e.propertyCode||e.id}</span>
        <span class="md-name">${e.name||'(unnamed)'}</span>
        <span class="md-loc">${e.location||''}</span>
        <span class="md-progress"><b>${filled}</b>/${total} filled</span>
      </div>
      <div class="md-chips">
        ${miss.map(f => {
          const ek = `${p.id}|${f.key}`;
          const open = missingOpenEditor === ek;
          return `<div class="md-chip-wrap${open?' open':''}">
            <button class="md-chip${open?' at':''}" onclick="toggleMissingEditor('${e.id}','${f.key}')">${escapeHtml(f.label)}</button>
            ${open?`<div class="md-editor">
              <input class="md-input" id="mdInput" placeholder="${escapeHtml(f.label)}…"
                onkeydown="if(event.key==='Enter')saveMissingField('${e.id}','${f.key}')">
              <button class="md-save" onclick="saveMissingField('${e.id}','${f.key}')">✓ Save</button>
              <button class="md-na" onclick="markFieldNA('${e.id}','${f.key}')" title="This field doesn't apply to this property">Not required</button>
            </div>`:''}
          </div>`;
        }).join('')}
      </div>
    </div>`;
  }).join('');

  const inp = document.getElementById('mdInput');
  if(inp) inp.focus();
}

function toggleMissingEditor(propId, fieldKey){
  const ek = `${propId}|${fieldKey}`;
  missingOpenEditor = missingOpenEditor === ek ? null : ek;
  renderMissing();
}

async function saveMissingField(propId, fieldKey){
  if(officeOnly()) return;
  const inp = document.getElementById('mdInput');
  const val = inp ? inp.value.trim() : '';
  if(!val){ if(inp) inp.focus(); return; }
  const p = properties.find(x => x.id === propId);
  if(!p) return;
  const f = MISSING_FIELDS.find(x => x.key === fieldKey);
  const prev = p[fieldKey] != null ? String(p[fieldKey]) : '';
  p[fieldKey] = val;
  p.updatedAt = Date.now();
  missingOpenEditor = null;
  renderMissing();
  updateMissingCount();
  try{
    await window.dashboardFirebase.saveProperty(p);
    showToast(`✓ ${f ? f.label : fieldKey} saved`);
    recordChanges(p, 'update', [{ field: fieldKey, label: (f?f.label:fieldKey), from: prev, to: val }]);
    refreshAfterDataChange();
  }catch(e){
    p[fieldKey] = prev;
    renderMissing();
    updateMissingCount();
    showToast('✗ Save failed — check your connection and try again');
  }
}

async function markFieldNA(propId, fieldKey){
  if(officeOnly()) return;
  const p = properties.find(x => x.id === propId);
  if(!p) return;
  const f = MISSING_FIELDS.find(x => x.key === fieldKey);
  const prevNA = Array.isArray(p.naFields) ? [...p.naFields] : [];
  // Stored as an array (not a map) deliberately: Firestore's merge deep-merges
  // maps, so a removed key would silently come back — arrays replace whole.
  p.naFields = [...new Set([...prevNA, fieldKey])];
  missingOpenEditor = null;
  renderMissing();
  updateMissingCount();
  try{
    await window.dashboardFirebase.saveProperty(p);
    showToast(`${f ? f.label : fieldKey} marked not required for this property`);
    recordChanges(p, 'update', [{ field: fieldKey, label: (f?f.label:fieldKey)+' (not required)', from: '(missing)', to: 'N/A for this property' }]);
  }catch(e){
    p.naFields = prevNA;
    renderMissing();
    updateMissingCount();
    showToast('✗ Update failed — check your connection and try again');
  }
}

// ═══════ CHANGE LOG VIEW ═══════
function dayKey(ms){
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}
function dayLabel(key){
  const [y,m,d] = key.split('-').map(Number);
  const date = new Date(y, m-1, d);
  const today = new Date(); today.setHours(0,0,0,0);
  const diff = Math.round((today - date) / 86400000);
  const long = date.toLocaleDateString(undefined,{weekday:'long',day:'numeric',month:'long',year:'numeric'});
  if(diff===0) return `Today · ${long}`;
  if(diff===1) return `Yesterday · ${long}`;
  return long;
}

async function openChanges(){
  if(officeOnly()) return;
  document.getElementById('changesPanel').classList.add('open');
  if(!changeLogLoaded){
    document.getElementById('changesBody').innerHTML = '<div class="empty-mini">Loading change history…</div>';
    try{
      changeLog = await window.dashboardFirebase.getChanges();
      changeLogLoaded = true;
    }catch(e){
      document.getElementById('changesBody').innerHTML =
        '<div class="empty-mini">Could not load the change history — check your connection and reopen.</div>';
      return;
    }
  }
  renderChanges();
}
function closeChanges(){
  document.getElementById('changesPanel').classList.remove('open');
}
function renderChangesIfOpen(){
  const panel = document.getElementById('changesPanel');
  if(panel && panel.classList.contains('open') && changeLogLoaded) renderChanges();
}
function setChangeFilter(f, btn){
  changeFilter = f;
  document.querySelectorAll('#changesFilters .fbtn').forEach(b=>b.classList.remove('at'));
  btn.classList.add('at');
  renderChanges();
}
function onChangeSearch(v){
  changeSearch = v.toLowerCase();
  renderChanges();
}

function visibleChanges(){
  return changeLog.filter(c=>{
    if(changeFilter==='pending' && c.appliedToSheet) return false;
    if(changeFilter==='applied' && !c.appliedToSheet) return false;
    if(changeSearch){
      const hay = [c.propertyCode,c.propertyName,c.propertyLocation,c.label,c.from,c.to,c.by]
        .join(' ').toLowerCase();
      if(!hay.includes(changeSearch)) return false;
    }
    return true;
  }).sort((a,b)=>(b.at||0)-(a.at||0));
}

function renderChanges(){
  const body = document.getElementById('changesBody');
  const list = visibleChanges();
  const pending = changeLog.filter(c=>!c.appliedToSheet).length;
  document.getElementById('changesCount').textContent =
    `${pending} pending · ${changeLog.length} total`;

  if(!list.length){
    body.innerHTML = `<div class="empty-mini">${
      changeLog.length ? 'No changes match this filter.'
                       : 'No changes recorded yet. Every edit you make here will be listed for you to carry across to the sheet.'
    }</div>`;
    return;
  }

  // Grouped by day, newest first — this is the view used to work through
  // the sheet, so the date heading is the unit of work, not decoration.
  const groups = [];
  const byDay = {};
  list.forEach(c=>{
    const k = dayKey(c.at||0);
    if(!byDay[k]){ byDay[k]=[]; groups.push(k); }
    byDay[k].push(c);
  });

  body.innerHTML = groups.map(k=>`
    <div class="chg-day">
      <div class="chg-day-hdr">${escapeHtml(dayLabel(k))}<span class="chg-day-n">${byDay[k].length}</span></div>
      ${byDay[k].map(c=>renderChangeRow(c)).join('')}
    </div>`).join('');
}

function renderChangeRow(c){
  const time = c.at ? new Date(c.at).toLocaleTimeString(undefined,{hour:'2-digit',minute:'2-digit'}) : '';
  const code = c.propertyCode || c.propertyId || '';
  const line = [c.propertyName, c.propertyLocation].filter(Boolean).join(' · ');
  const kindCls = c.kind==='delete' ? 'del' : c.kind==='create' ? 'new' : '';
  return `
    <div class="chg-row ${c.appliedToSheet?'applied':''} ${kindCls}">
      <label class="chg-tick" title="${c.appliedToSheet?'Applied to the sheet':'Mark once you have updated the sheet'}">
        <input type="checkbox" ${c.appliedToSheet?'checked':''} onchange="toggleChangeApplied('${escapeHtml(c.id)}',this)">
      </label>
      <div class="chg-main">
        <div class="chg-prop">
          ${code?`<span class="chg-code">${escapeHtml(code)}</span>`:''}
          <span class="chg-name">${escapeHtml(line||'(unnamed property)')}</span>
        </div>
        <div class="chg-delta">
          <span class="chg-field">${escapeHtml(c.label||c.field||'')}</span>
          <span class="chg-from">${escapeHtml(c.from||'—')}</span>
          <span class="chg-arrow">→</span>
          <span class="chg-to">${escapeHtml(c.to||'—')}</span>
        </div>
      </div>
      <div class="chg-meta">
        <span>${escapeHtml(time)}</span>
        ${c.by?`<span class="chg-by">${escapeHtml(c.by)}</span>`:''}
      </div>
    </div>`;
}

async function toggleChangeApplied(changeId, cb){
  const c = changeLog.find(x=>x.id===changeId);
  if(!c) return;
  const prev = !!c.appliedToSheet;
  c.appliedToSheet = cb.checked;
  renderChanges();
  try{
    await window.dashboardFirebase.setChangeApplied(changeId, c.appliedToSheet);
  }catch(e){
    c.appliedToSheet = prev;
    renderChanges();
    showToast('✗ Could not update — check your connection and try again');
  }
}

// Exports what is currently on screen, so filtering to "pending" and
// exporting gives exactly the list of edits still to be made in the sheet.
function exportChangesCsv(){
  const list = visibleChanges();
  if(!list.length){ showToast('Nothing to export in this view'); return; }
  const headers = ['Date','Time','Property Code','Property','Location','Field','From','To','Changed By','Applied To Sheet'];
  const rows = list.map(c=>{
    const d = new Date(c.at||0);
    return [
      d.toLocaleDateString(), d.toLocaleTimeString(),
      c.propertyCode||c.propertyId||'', c.propertyName||'', c.propertyLocation||'',
      c.label||c.field||'', c.from||'', c.to||'', c.by||'',
      c.appliedToSheet?'Yes':'No'
    ];
  });
  const csv = [headers,...rows]
    .map(r=>r.map(v=>`"${String(v==null?'':v).replace(/"/g,'""')}"`).join(','))
    .join('\n');
  downloadFile('﻿'+csv, `3pin_changes_${Date.now()}.csv`, 'text/csv;charset=utf-8');
  showToast(`${list.length} change${list.length===1?'':'s'} exported`);
}

// ═══════ EXPORT / SHARE ═══════
// Single-property export/share/print actions (and showToast/downloadFile)
// live in property-view.js, shared with property.html. Only the
// multi-select export below is dashboard-only.
function exportSelected(format){
  if(window.PinAgent && !window.PinAgent.can('exportOwn')){ showToast('Downloading lists isn’t part of your access'); return; }
  const sel=Array.from(selectedProperties).map(id=>properties.find(p=>p.id===id));
  if(!sel.length){showToast('No properties selected');return;}
  if(format==='csv'){
    const headers=['Name','Builder','Location','Type','Config','Starting Price','Price/SqFt','Area','Status','Possession'];
    const rows=sel.map(p=>[p.name,p.builder,p.location,p.type,p.config,p.startingPrice,p.pricePerSqft,p.sqftRange,p.status,p.possession]);
    const csv=[headers,...rows].map(r=>r.map(c=>`"${(c||'').replace(/"/g,'""')}"`).join(',')).join('\n');
    downloadFile(csv,`3pin_properties_${Date.now()}.csv`,'text/csv');
  }
  showToast('Export downloaded');
}

// Look properties up out of this page's in-memory list for the shared
// export/share/print actions in property-view.js.
PinPropertyView.setResolver(id => properties.find(x => x.id === id));

// keyboard: ESC closes detail
// Escape closes the topmost open layer only. It used to close the edit form AND the property
// behind it at once (losing the place), and did nothing for the full-page panels.
const DASH_LAYERS = [
  ['pModal', () => closePModal()], ['shareDetailsModal', () => closeShareDetailsModal()],
  ['syncModal', () => closeSyncModal()], ['advPanel', () => PinAdvanced.close()],
  ['dp', () => closeDetail()], ['brochurePanel', () => closeBrochurePage()],
  ['changesPanel', () => closeChanges()], ['missingPanel', () => closeMissing()],
  ['areaMapPanel', () => closeAreaMap()]
];
document.addEventListener('keydown', e => {
  if(e.key !== 'Escape') return;
  // A sheet on top (an agent's request) answers its own Escape — the property behind it stays open.
  if(document.body.classList.contains('sheet-open') || document.querySelector('.sheet')) return;
  const hit = DASH_LAYERS.find(([id]) => { const el = document.getElementById(id); return el && el.classList.contains('open'); });
  if(hit){ e.preventDefault(); try { hit[1](); } catch(err) { document.getElementById(hit[0]).classList.remove('open'); } }
});
// A click on the dimmed area around a dialog closes it — not the edit form, where a stray click
// would throw away typing.
document.addEventListener('mousedown', e => {
  const id = e.target && e.target.id;
  if(id === 'shareDetailsModal') closeShareDetailsModal();
  else if(id === 'syncModal') closeSyncModal();
});

// ═══════ SITE VISIT CONFIRMATION ═══════
// The WhatsApp confirmation for a visit to this property (shared-assets/site-visit.js writes it from the
// property): asked only the client's name and the time. Who meets them: the team by name — the
// property's own agent first.
const SITE_VISIT_SKIP = /^(sales|admin|info|office|accounts|support|hello|team|contact)$/i;
function siteVisitTeam(){
  return propTeam.filter(e => !SITE_VISIT_SKIP.test(String(e).split('@')[0])).map(e => ({ email: e, name: agentNameOf(e) }));
}
async function openSiteVisit(id){
  const p = properties.find(x => x.id === id);
  if(!p) return showToast('Property not found');
  if(!window.openSiteVisitDialog) return showToast('Still loading — try again in a moment');
  await loadPropTeam();
  const a = Array.isArray(p.assignedAgent) ? p.assignedAgent[0] : p.assignedAgent;
  window.openSiteVisitDialog({ property: p, team: siteVisitTeam(), host: a ? agentNameOf(a) : '', toast: showToast, onSaveMap: saveSiteVisitMap });
}
// ═══════ THE MAP PIN — one value, wherever it is given ═══════
// Given in the site visit dialog or changed in the Map Pin row of Location & Connectivity: saved on
// the property (so the header link, the Map Pin row, the map view and the next site visit message all
// read it), logged in the property's Notes, and kept as a dashboard edit (propertyChanges) so the
// Inventory sync does not put the sheet's old pin back before the sheet is updated.
async function setPropertyMap(id, url, via){
  if(officeOnly()) return;
  const p = properties.find(x => x.id === id);
  if(!p) return false;
  const prev = String(p.mapLink || '').trim(), next = String(url || '').trim();
  if(prev === next) return true;
  p.mapLink = next;
  refreshMapSpots(p);
  try{
    await window.dashboardFirebase.saveProperty(p);
  }catch(e){
    p.mapLink = prev;
    refreshMapSpots(p);
    showToast('✗ Could not save the map pin — check your connection and try again');
    return false;
  }
  recordChanges(p, 'update', [{ field:'mapLink', label:'Map Pin', from: prev, to: next }]);
  const text = !next ? `📍 Map pin removed (was ${prev})`
    : prev ? `📍 Map pin changed${via ? ' — ' + via : ''}: ${next} (was ${prev})`
    : `📍 Map pin added${via ? ' — ' + via : ''}: ${next}`;
  const entry = { id: 'n' + Date.now(), text, kind: 'note', eventDate: '', createdAt: Date.now(),
    author: (window.dashboardAuth && window.dashboardAuth.getUserEmail && window.dashboardAuth.getUserEmail()) || '' };
  if(notesLoaded[id]){ (notes[id] = notes[id] || []).push(entry); repaintNotes(id); }
  try{ await window.dashboardFirebase.savePropertyNote(id, entry); }catch(e){ /* the pin is saved; the log line is the extra */ }
  showToast(next ? 'Map pin saved — on the property and in its Notes' : 'Map pin removed');
  return true;
}
// Where the open property page shows the pin: the header link and the Map Pin row.
function refreshMapSpots(p){
  if(currentDetailId !== p.id) return;
  const hero = document.getElementById('dpHero');
  if(hero) hero.innerHTML = PinPropertyView.hero(p);
  const row = document.getElementById('dpMapRow');
  if(row) row.innerHTML = PinPropertyView.mapRowInner(p);
}
// Change / Add in the Map Pin row: paste the link, Save (Enter) or Cancel (Escape). Empty removes it.
function editMapPin(id){
  const p = properties.find(x => x.id === id);
  const row = document.getElementById('dpMapRow');
  if(!p || !row) return;
  const cur = /^https?:\/\//i.test(String(p.mapLink || '').trim()) ? String(p.mapLink).trim() : '';
  row.querySelector('.conn-v').innerHTML = `<div class="conn-mapform">
    <input type="url" id="dpMapIn" value="${escapeHtml(cur)}" placeholder="Paste the Google Maps link — https://maps.app.goo.gl/…"
      onkeydown="if(event.key==='Enter'){event.preventDefault();saveMapPin('${escapeHtml(id)}')}else if(event.key==='Escape'){event.stopPropagation();refreshMapSpots(properties.find(x=>x.id==='${escapeHtml(id)}'))}">
    <button type="button" class="conn-mapedit" onclick="saveMapPin('${escapeHtml(id)}')">Save</button>
    <button type="button" class="conn-mapedit" onclick="refreshMapSpots(properties.find(x=>x.id==='${escapeHtml(id)}'))">Cancel</button>
    <span class="conn-maperr" id="dpMapErr"></span></div>`;
  const inp = document.getElementById('dpMapIn');
  inp.focus(); inp.select();
}
async function saveMapPin(id){
  const p = properties.find(x => x.id === id);
  const v = (document.getElementById('dpMapIn') || {}).value || '';
  const url = v.trim();
  if(url && !/^https?:\/\/\S+$/i.test(url)){
    const e = document.getElementById('dpMapErr');
    if(e) e.textContent = 'That is not a link — open the place in Google Maps, Share → Copy link, and paste it here.';
    return;
  }
  if(url === '' && p && p.mapLink && !confirm('Remove the map pin from this property?')) return;
  const done = await setPropertyMap(id, url, 'on the property page');
  if(done && p) refreshMapSpots(p);
}
Object.assign(window, { editMapPin, saveMapPin, refreshMapSpots });
// The Maps link pasted in the site visit dialog.
function saveSiteVisitMap(p0, url){ return setPropertyMap(p0.id, url, 'for a site visit'); }
