// ═══════ STATE ═══════
let leads = [];
let stages = [];
let enquiryTypes = ['Property Enquiry', 'Seller Listing', 'General'];
let filteredLeads = [];
let currentView = 'kanban';
let lastBrowseView = 'kanban';
let currentSearch = '';
let currentDetailId = null;
let lModalMode = 'add';
let lModalEditId = null;
let lmModalContactAt = null;
let stageManagerDraft = [];
let toastTimer;
let currentUserEmail = null;
let digestSettings = { enabled:false, recipients:[], emailEnabled:false, emails:[] };
let digestSettingsDraft = { enabled:false, recipients:[], emailEnabled:false, emails:[] };
// null recipients = "never saved yet" so openDashboardEmailManager() knows to
// pre-fill from the Follow-up Digest's email list exactly once; after the
// first save it's an independent array and never re-defaults again.
let dashboardEmailSettings = { enabled:false, recipients:null };
let dashboardEmailSettingsDraft = { enabled:false, recipients:[] };

const CHANNEL_META = {
  call: { label: 'Direct Call', icon: '📞' },
  whatsapp: { label: 'WhatsApp', icon: '🟢' },
  instagram: { label: 'Instagram', icon: '📸' },
  // Only TailorTalk's website chat sets this; the Add Lead form doesn't offer it.
  website: { label: 'Website Chat', icon: '🌐' }
};
function channelLabel(c){
  const m = CHANNEL_META[c];
  return m ? `${m.icon} ${m.label}` : '—';
}

// wa.me needs digits only, no leading zeros, with country code. Most leads
// here are 10-digit Indian mobile numbers with no country code typed in, so
// default to +91 — the only assumption we can make without asking the user.
function waHref(phone){
  if(!phone) return null;
  let digits = String(phone).replace(/\D/g,'');
  if(!digits) return null;
  if(digits.length===10) digits = '91'+digits;
  else if(digits.length===11 && digits.startsWith('0')) digits = '91'+digits.slice(1);
  return `https://wa.me/${digits}`;
}

// Canonical form of a phone number, used ONLY for duplicate detection and
// never for display. Deliberately identical to normPhone() in
// dashboardMetrics.js so the CRM's "already exists" check and the Dashboard's
// "duplicate phone numbers" hygiene count can never disagree.
function phoneKey(raw){
  const digits = String(raw || '').replace(/\D/g, '');
  if(!digits) return '';
  if(digits.length===10) return '91'+digits;
  if(digits.length===11 && digits.startsWith('0')) return '91'+digits.slice(1);
  return digits;
}
function findLeadByPhone(phone, excludeId){
  const key = phoneKey(phone);
  if(!key) return null;
  return leads.find(l => l.id !== excludeId && phoneKey(l.phone) === key) || null;
}

// ═══════ SNAPSHOT HANDLERS (called by firebase-sync.js) ═══════
let docThreads = new Map();   // leadId → threads its document itself carries (kept by a full read)
let leadsFromServer = false;   // the server's own list has arrived (not only this browser's copy)
window.applyLeadsSnapshot = function(list, fromServer, info){
  if(fromServer !== false) leadsFromServer = true;
  // The server only confirmed the list already on screen (no lead changed): nothing to redraw.
  // Redrawing every lead for it cost a phone a second or more each time.
  const sameAsShown = !!(info && info.same) && leads.length > 0;
  // Notes + history live in per-lead subcollections, so they don't arrive in this snapshot. The
  // threads already loaded — for every lead opened this visit, not only the open one — move across
  // to the new lead objects, so a snapshot never blanks a panel and a lead opened again fetches
  // only what is new (loadLeadThreads).
  const kept = new Map();
  for(const x of leads) if(x && (x.notes !== undefined || x.history !== undefined)) kept.set(x.id, x);
  leads = list;
  // An opt-out switched on the lead page is shown at once; once the server's write is in the list,
  // the lead itself says it.
  for(const [id, o] of cmpOptShown){
    const x = leads.find(y => y && y.id === id);
    if(!x || Date.now() - o.at >= CMP_OPT_HOLD
       || ((!('all' in o) || !!x.waOptOut === o.all) && (!('marketing' in o) || !!x.waMarketingOptOut === o.marketing))) cmpOptShown.delete(id);
  }
  // Threads a lead's own document still carries (from before they moved to subcollections).
  docThreads = new Map(leads.filter(l => l && (Array.isArray(l.notes) || Array.isArray(l.history))).map(l => [l.id, { notes: l.notes, history: l.history }]));
  for(const cur of leads){
    const was = kept.get(cur.id);
    if(!was) continue;
    // The loaded threads (the document's own old ones merged with the subcollection's) always win
    // over the document's old arrays (docThreads keeps those for the next load).
    if(was.notes !== undefined) cur.notes = was.notes;
    if(was.history !== undefined) cur.history = was.history;
  }
  if(sameAsShown){
    // Only what depends on the list being the server's: a ?lead= that is not in it is now known missing.
    try{ openPendingLead(); }catch(e){}
    try{ notifyNewMentions(fromServer); }catch(e){}
    return;
  }
  cancelSoonRefresh();
  refreshAll();
  try{ notifyNewMentions(fromServer); }catch(e){}
  // The AI summary regenerates server-side (see api/_lead-summary-generate.js)
  // and TailorTalk updates arrive from api/tailortalk.js — both come back
  // through this same snapshot. Refresh just the blocks they touch if the
  // lead's detail page is open, without touching any in-progress form state
  // elsewhere in the panel.
  if(currentDetailId && document.getElementById('dp').classList.contains('open')){
    const l = leads.find(x=>x.id===currentDetailId);
    if(l){
      renderAiSummary(l);
      renderStandSection(l);
      renderDetailStageRow(l);
      renderDetailAgents(l);
      // Every lead, not only TailorTalk's: a follow-up, name or detail changed elsewhere (the AI, a
      // teammate) shows at once — and the note's follow-up fields follow it unless the agent is
      // editing them.
      renderDetailName(l);
      renderDetailPhone(l);
      renderDetailInfo(l);
      renderFollowUpSpotlight(l);
      renderCampaignSection(l);
      const fuD = document.getElementById('noteFollowUpDate'), fuT = document.getElementById('noteFollowUpTime');
      if(fuD && fuT && String(l.followUpAt || '') !== (fuD.dataset.shownFor || '')
         && String(parseFollowUpRaw(fuD.value, fuT.value) || '') === (fuD.dataset.shown || '')) renderNoteFollowUpFields(l);
      syncFuLog();   // a log box left open: its line about the follow-up stays true
      if(isTtLead(l)){
        renderTtSection(l);
        // A new TailorTalk event also wrote history/notes and a new profile.
        const cached = ttStateCache.get(l.id);
        // All of it again (not only since the last fetch): TailorTalk dates a message by when it
        // was sent, which can be before the last fetch.
        if(!cached || cached.at !== l.tt.lastEventAt){ loadTtState(l); loadLeadThreads(l, true); }
      }
    }
  }
};
window.applyPipelineSnapshot = function(list){
  stages = list.slice().sort((a,b)=> (a.order||0) - (b.order||0));
  // With leads on screen a redraw is the costly part: the columns, settings and leads all arrive
  // on open within a moment of each other — one redraw for all of them, not one each.
  if(leads.length) refreshSoon(); else refreshAll();
  // A lead opened before the stages arrived (a link straight to it): its stage picker gets them now.
  if(currentDetailId){ const l = leads.find(x => x.id === currentDetailId); if(l) renderDetailStageRow(l); }
};
// One redraw for changes that land together (the column list, the settings): the next frame,
// unless a leads snapshot redraws first (it cancels this one).
let soonRefresh = 0;
function refreshSoon(){
  if(soonRefresh) return;
  const run = () => { soonRefresh = 0; refreshAll(); };
  soonRefresh = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(run) : setTimeout(run, 16);
}
function cancelSoonRefresh(){
  if(!soonRefresh) return;
  if(typeof cancelAnimationFrame === 'function') cancelAnimationFrame(soonRefresh); else clearTimeout(soonRefresh);
  soonRefresh = 0;
}
window.applyEnquiryTypesSnapshot = function(list){
  enquiryTypes = (list && list.length) ? list : enquiryTypes;
  if(document.getElementById('lModal').classList.contains('open')){
    renderEnquiryTypeOptions(document.getElementById('lmEnquiryType').value);
  }
};
window.applyDigestSettingsSnapshot = function(settings){
  digestSettings = settings;
};
window.applyDashboardEmailSettingsSnapshot = function(settings){
  dashboardEmailSettings = settings;
};

// Rendering runs FIRST and the auxiliary passes are individually isolated:
// a throw in any of them (browser notification quirks, a bad metric) must
// never be able to leave the board/list showing stale-empty data. This was a
// real mobile bug — see checkFollowupNotify() for the specific case.
function refreshAll(){
  attnCache = new Map();
  try{ renderBell(); } catch(e){ console.error('renderBell failed:', e); }
  try{ loadMyEvents(false); } catch(e){}
  if(currentView==='dashboard'){ if(window.renderDashboardView) window.renderDashboardView(); }
  else applyFilters();
  try{ renderLeadFilterBar(); } catch(e){ console.error('renderLeadFilterBar failed:', e); }
  try{ updateStats(); } catch(e){ console.error('updateStats failed:', e); }
  try{ updateFollowupBadge(); } catch(e){ console.error('updateFollowupBadge failed:', e); }
  try{ checkFollowupNotify(false); } catch(e){ console.error('checkFollowupNotify failed:', e); }
  try{ openPendingLead(); } catch(e){ console.error('openPendingLead failed:', e); }
}

// ═══════ INIT ═══════
function init(){
  setupSearch();
  setupMentions();
  updateNavState();
  renderLeadFilterBar();
  applyFilters();
  updateStats();
  updateNotifyBtnLabel();
  setInterval(()=>checkFollowupNotify(false), 15*60*1000);
  // Time-based reasons (a due time passing, a reply window closing) change without any data
  // change — redraw every minute so an overdue step turns red on its own.
  setInterval(()=>{ if(document.visibilityState === 'visible') refreshAll(); }, 60*1000);
  startLiveRefresh();
}

// ═══════ LIVE REFRESH + LEAD AUTOMATION SWITCH ═══════
// While the CRM is open it asks the server every 5 minutes for the newest TailorTalk updates and
// lets due AI reads run (api/tailortalk.js ?action=refresh). New data arrives through the normal
// Firestore snapshot; this only nudges the server. The switch lives in settings/{tenant}.
let leadAutomation = { enabled:false, model:null };
window.applyAutomationSettingsSnapshot = function(s){
  leadAutomation = { enabled: !!(s && s.enabled), model: (s && s.model) || null };
  updateAutomationBtn();
};
function updateAutomationBtn(){
  const btn = document.getElementById('autoBtn');
  if(btn) btn.textContent = leadAutomation.enabled ? '🤖 Lead automation: On' : '🤖 Lead automation: Off';
}
function toggleLeadAutomation(){
  closeMoreMenu();
  const next = !leadAutomation.enabled;
  const msg = next
    ? 'Turn on lead automation?\n\nThe AI will read TailorTalk chats when they go quiet, move leads forward on clear evidence, set follow-ups for promised steps, and suggest when unsure. Every move is logged and can be undone.'
    : 'Turn off lead automation?\n\nLeads stay where they are. Nothing is read or moved until you turn it back on.';
  if(!confirm(msg)) return;
  leadAutomation = { ...leadAutomation, enabled: next };
  if(window.crmFirebase && window.crmFirebase.saveAutomationSettings) window.crmFirebase.saveAutomationSettings({ enabled: next });
  updateAutomationBtn();
  showToast(next ? '🤖 Lead automation on' : 'Lead automation off');
  if(next) liveRefresh(true);
}
let liveRefreshTimer = null, liveRefreshRunning = false, lastLiveRefresh = 0;
// One refresh every 5 minutes per browser, not per tab: each costs database reads on the server, and
// the tabs share what it brings (the Firestore snapshot). The tab in front asks; the others see the
// time the last one asked (localStorage) and wait.
const LIVE_REFRESH_MS = 5*60*1000, LIVE_REFRESH_KEY = 'crm.lastLiveRefresh';
function liveRefreshDue(){
  let last = lastLiveRefresh;
  try{ last = Math.max(last, Number(localStorage.getItem(LIVE_REFRESH_KEY)) || 0); }catch(e){}
  return Date.now() - last > LIVE_REFRESH_MS - 5000;
}
function sharedLiveRefresh(){
  if(document.visibilityState !== 'visible' || !liveRefreshDue()) return;
  try{ localStorage.setItem(LIVE_REFRESH_KEY, String(Date.now())); }catch(e){}
  liveRefresh(false);
}
function startLiveRefresh(){
  if(liveRefreshTimer) return;
  setTimeout(sharedLiveRefresh, 4000);
  liveRefreshTimer = setInterval(sharedLiveRefresh, 60*1000);   // a check; it asks at most every 5 minutes per browser
  document.addEventListener('visibilitychange', sharedLiveRefresh);
}
async function liveRefresh(loud){
  if(liveRefreshRunning || !window.crmAuth) return;
  // An agent's leads update live from the database; the whole-team TailorTalk refresh is the team's.
  if(window.crmAuth.getRole && window.crmAuth.getRole() === 'agent') return;
  liveRefreshRunning = true;
  lastLiveRefresh = Date.now();
  try{
    const idToken = await window.crmAuth.getIdToken();
    if(!idToken) return;
    const res = await fetch('/api/tailortalk?action=refresh', { method:'POST', headers:{ 'Authorization':'Bearer '+idToken } });
    const data = await res.json().catch(()=>({}));
    if(res.ok && data.ok){
      // The AI could not read the leads that were due: said once every half hour, not hidden.
      let lastIssue = 0;
      try{ lastIssue = Number(localStorage.getItem('crm.aiIssueAt')) || 0; }catch(e){}
      if(data.aiIssue && (loud || Date.now() - lastIssue > 30*60000)){
        try{ localStorage.setItem('crm.aiIssueAt', String(Date.now())); }catch(e){}
        showToast(`⚠️ Lead AI is not reading leads: ${data.aiIssue}`);
      } else if(data.moved) showToast(`🤖 ${data.moved} lead${data.moved===1?'':'s'} moved by the AI`);
      else if(loud) showToast(data.aiRan ? `🤖 Read ${data.aiRan} lead${data.aiRan===1?'':'s'} — no moves needed` : '✓ Up to date');
    } else if(loud){
      showToast(data.error ? `Refresh failed: ${data.error}` : 'Refresh failed');
    }
  } catch(e){
    if(loud) showToast('Refresh failed — check your connection');
  } finally {
    liveRefreshRunning = false;
  }
}

// ═══════ BROWSER FOLLOW-UP ALERTS ═══════
// Per-device preference (localStorage, not synced) — a native OS
// notification while this tab is open, independent of the WhatsApp digest.
const FU_NOTIFY_KEY = 'fuNotifyEnabled';
const FU_NOTIFY_INTERVAL_MS = 60*60*1000; // don't re-notify more than once/hour
let fuNotifyEnabled = localStorage.getItem(FU_NOTIFY_KEY) === '1';
let fuLastNotifiedAt = 0;
function updateNotifyBtnLabel(){
  const btn = document.getElementById('fuNotifyBtn');
  if(!btn) return;
  btn.textContent = fuNotifyEnabled ? '🔔 Browser Alerts: On' : '🔕 Browser Alerts: Off';
}
async function toggleBrowserNotify(){
  if(!('Notification' in window)){ showToast('Notifications not supported in this browser'); return; }
  if(!fuNotifyEnabled){
    const perm = await Notification.requestPermission();
    if(perm!=='granted'){ showToast('Notification permission denied'); return; }
    // Probe with a real (confirming) notification: permission can be 'granted'
    // on mobile Chrome while the constructor still throws, so granting alone
    // is not proof the device can show one.
    try{
      new Notification('🔔 Browser alerts on', { body:'You\'ll be reminded about overdue follow-ups.', tag:'crm-followups' });
    } catch(e){
      console.warn('Browser notifications unsupported on this device:', e);
      showToast('This device can\'t show browser alerts — use the Follow-ups tab or the daily digest');
      return;
    }
    fuNotifyEnabled = true;
    localStorage.setItem(FU_NOTIFY_KEY,'1');
    showToast('✓ Browser alerts enabled');
    checkFollowupNotify(true);
  } else {
    fuNotifyEnabled = false;
    localStorage.setItem(FU_NOTIFY_KEY,'0');
    showToast('Browser alerts turned off');
  }
  updateNotifyBtnLabel();
}
function checkFollowupNotify(force){
  if(!fuNotifyEnabled) return;
  if(!('Notification' in window) || Notification.permission!=='granted') return;
  // Same number as the Follow-ups badge: leads that need a person now.
  const urgent = leads.filter(l => !isBusinessLead(l) && isUrgentUi(l));
  const critical = urgent.filter(l => { const t = topAttentionUi(l); return t && t.severity === 'critical'; }).length;
  const count = urgent.length;
  if(count<=0) return;
  const now = Date.now();
  if(!force && now-fuLastNotifiedAt < FU_NOTIFY_INTERVAL_MS) return;
  fuLastNotifiedAt = now;
  const body = critical ? `${critical} overdue or closing now · ${count - critical} more today` : `${count} lead${count===1?'':'s'} need a person today`;
  const buckets = { overdue: { length: critical }, today: { length: count - critical } };
  // Mobile Chrome/Android throws "Illegal constructor" here — the Notification
  // constructor is desktop-only there, and permission can still be 'granted',
  // so there's no feature test that predicts it. An unhandled throw used to
  // abort refreshAll() mid-flight and leave the board rendered empty on phones;
  // now it degrades to an in-app toast and turns the preference back off.
  try{
    const n = new Notification('🔴 Leads need attention', {
      body,
      tag: 'crm-followups'
    });
    n.onclick = () => { window.focus(); toggleView('followups'); n.close(); };
  } catch(e){
    console.warn('Browser notifications unsupported on this device:', e);
    fuNotifyEnabled = false;
    localStorage.setItem(FU_NOTIFY_KEY,'0');
    updateNotifyBtnLabel();
    showToast(`📅 ${buckets.overdue.length} overdue, ${buckets.today.length} due today`);
  }
}

function updateStats(){
  document.getElementById('statTotal').textContent = leads.length;
}

// ═══════ SEARCH / FILTER ═══════
function setupSearch(){
  const inp = document.getElementById('searchInput');
  inp.addEventListener('input', e=>{
    currentSearch = e.target.value.toLowerCase();
    document.getElementById('srchClear').classList.toggle('show', !!currentSearch);
    applyFilters();
  });
}
function clearSearch(){
  document.getElementById('searchInput').value='';
  currentSearch='';
  document.getElementById('srchClear').classList.remove('show');
  applyFilters();
}

function applyFilters(){
  attnCache = new Map();
  try{ renderBell(); } catch(e){ console.error('renderBell failed:', e); }
  filteredLeads = leads.filter(l=>{
    if(!passesLeadFilter(l)) return false;
    if(currentSearch){
      const tt = isTtLead(l) ? [l.tt.status, l.tt.values && l.tt.values.propertyInterest, l.tt.values && l.tt.values.budget, l.tt.handle, l.tt.contact, l.tt.adTitle, l.ai && l.ai.line] : [];
      const hay = [l.name,l.phone,l.email,l.propertyInterest,l.enquiryType,l.budget,channelLabel(l.channel),...(l.propertyCodes||[]),...tt].join(' ').toLowerCase();
      if(!hay.includes(currentSearch)) return false;
    }
    return true;
  });
  if(currentView==='kanban') renderBoard();
  else if(currentView==='list') renderList();
  else if(currentView==='followups') renderFollowups();
  else if(currentView==='today' && window.renderTodayView) window.renderTodayView();
  else if(isCampaignView(currentView) && window.campaignsLeadsChanged) window.campaignsLeadsChanged();
  updateViewsChip();
  renderActiveFilters();
  if(filterPanelOpen) renderFilterPanel();
  // 'dashboard' renders itself (see dashboardView.js) — it reuses the same
  // in-memory `leads`/`filteredLeads` state but isn't a filtered list view.
}

// ═══════ TAILORTALK ═══════
// Leads that TailorTalk (the WhatsApp / Instagram / website AI agent) is talking to carry a
// small `tt` snapshot, written only by api/tailortalk.js — on every webhook and every pull. The
// AI profile, bookings and the whole conversation live in leads/{id}/tailortalk/state, read once
// when a lead is opened. Field ownership is explained at the top of api/_tailortalk-shared.js.
const TT_FOLLOW_FIELDS = ['name', 'propertyInterest', 'budget', 'enquiryType'];
const TT_FIELD_LABELS = { name:'Name', propertyInterest:'Property / Locality', budget:'Budget', enquiryType:'Enquiry type' };
const TT_STATUS = {
  hot:       { label:'Hot',       icon:'🔥' },
  warm:      { label:'Warm',      icon:'🌤️' },
  cold:      { label:'Cold',      icon:'❄️' },
  dead:      { label:'Dead',      icon:'⚫' },
  // TailorTalk's own milestone, kept under TailorTalk's own name. It has
  // marked completed site visits on this account, not sales — see the note on
  // the Converted tile in renderTtSection.
  converted: { label:'Converted in TailorTalk', icon:'✅' }
};
const TT_SOURCES = { whatsapp_ad:'WhatsApp ad', whatsapp_dm:'WhatsApp', whatsapp_campaign:'WhatsApp campaign', instagram_dm:'Instagram', instagram_ad:'Instagram ad', web_chat:'Website chat' };
const TT_PROFILE = [
  ['requirement_details','Requirement'], ['budget_and_finance','Budget & finance'],
  ['preferred_location','Preferred location'], ['intent_and_who','Intent & who'],
  ['properties_discussed','Properties discussed'], ['objections_and_blockers','Objections & blockers'],
  ['stage_and_next_action','Stage & next action'], ['activity_so_far','Activity so far'],
  ['chat_summary','Chat summary'], ['remarks','Remarks'], ['flag_details','Flag details']
];
// Same value as BUSINESS_ENQUIRY_TYPE in api/_tailortalk-shared.js.
const TT_BUSINESS_TYPE = 'Vendor / Collaboration';
const TT_CHAT_PAGE = 40;
const TT_WINDOW_MS = 24*60*60*1000;
const TT_FOLLOWUP_GAP_MS = 3*60*60*1000;
const TT_RETURN_GAP_MS = 24*60*60*1000;

// Custom-trigger signals (SIGNAL_DEFS in api/_tailortalk-shared.js — same keys).
//   tone     alert = money or trust is leaking now · action = someone should act · lost = closing out
//   quote    reply = show what 3 PIN said (the promise / the gap), else the lead's words
//   actions  followup · details · stage:<site_visit|negotiation|closed_lost>
const TT_SIGNALS = {
  moment:         { icon:'⚡', chip:'Key moment',        title:'Key moment — needs a look',        tone:'action', quote:'both',  actions:['followup'] },
  team_promise:   { icon:'🤝', chip:'Team promised',     title:'Team promised the lead something', tone:'alert',  quote:'reply', actions:['followup'] },
  needs_human:    { icon:'🙋', chip:'Needs a person',    title:'Needs a person now',               tone:'alert',  actions:['followup'] },
  site_visit:     { icon:'📅', chip:'Site visit',        title:'Site visit asked or agreed',       tone:'action', actions:['stage:site_visit','followup'] },
  ready_to_close: { icon:'💰', chip:'Ready to close',    title:'Negotiating or ready to book',     tone:'alert',  actions:['stage:negotiation','followup'] },
  no_match:       { icon:'🔍', chip:'No match',          title:'Nothing matched what they want',   tone:'action', quote:'reply', actions:['followup'] },
  owner_listing:  { icon:'🏷️', chip:'Owner listing',     title:'Owner wants to sell or rent out',  tone:'action', actions:['followup'] },
  revisit_later:  { icon:'⏰', chip:'Come back later',   title:'Postponed — come back later',      tone:'lost',   actions:['followup'] },
  lost_deal:      { icon:'💤', chip:'Stopped looking',   title:'Stopped looking',                  tone:'lost',   actions:['stage:closed_lost'] },
  loan_help:      { icon:'🏦', chip:'Needs a loan',      title:'Needs a home loan',                tone:'action', actions:['followup'] },
  shared_listing: { icon:'🔗', chip:'Asked about a post', title:'Asked about a specific post or listing', tone:'action', actions:['followup'] },
  ai_quality:     { icon:'⚠️', chip:'AI answer disputed', title:'AI answer disputed or stuck',     tone:'alert',  actions:['followup'] },
  // The first set, still understood if a webhook with these keys exists.
  wants_contact:   { icon:'🙋', chip:'Wants a call/visit', title:'Wants a call or visit',       tone:'action', actions:['followup'] },
  details_request: { icon:'📨', chip:'Wants details',      title:'Asked for property details',  tone:'action', actions:['details'] },
  seller_lead:     { icon:'🏷️', chip:'Seller',             title:'Owner wants to sell or list', tone:'action', actions:['followup'] },
  lost_signal:     { icon:'💤', chip:'Might be lost',      title:'Might be lost',               tone:'lost',   actions:['stage:closed_lost'] }
};
function ttSignalMeta(key){ return TT_SIGNALS[key] || { icon:'🔔', chip: prettyKey(key), title: prettyKey(key), tone:'action', actions:['followup'] }; }
function ttSignalQuote(key, s){
  const from = ttSignalMeta(key).quote;
  if(from==='both') return [s.quote, s.reply && `3 PIN: ${s.reply}`].filter(Boolean).join(' — ') || null;
  return from==='reply' ? (s.reply || s.quote) : (s.quote || s.reply);
}

function isTtLead(l){ return !!(l && l.tt && l.tt.id); }
// The separate CRM category: vendors, collaborations, influencers — anything TailorTalk files
// outside "sales", or a lead the team gave that enquiry type by hand.
function isBusinessLead(l){
  if(!l) return false;
  if(isTtLead(l) && l.tt.category && String(l.tt.category).toLowerCase() !== 'sales') return true;
  return l.enquiryType === TT_BUSINESS_TYPE;
}
function ttStatusLabel(s){ return TT_STATUS[s] ? TT_STATUS[s].label : (s ? s.charAt(0).toUpperCase()+s.slice(1) : ''); }
function ttSourceLabel(s){ return TT_SOURCES[s] || (s ? String(s).replace(/_/g,' ') : ''); }
function isNoReplyMarker(m){ return !!m && ((m.meta && m.meta.type==='no_response') || /^<no response from agent>$/i.test(String(m.content||'').trim())); }

// ── What needs a person ──
// Something is open only if it happened after BOTH the team's last touch on the lead (every CRM
// action moves updatedAt; TailorTalk's writes never do) and tt.attentionFrom (the import's
// 48-hour look-back, so weeks-old escalations don't flood the list).
function ttAttentionSince(l){ return Math.max(l.updatedAt || 0, (isTtLead(l) && l.tt.attentionFrom) || 0); }
function ttOpenSignals(l){
  if(!isTtLead(l) || !l.tt.signals) return [];
  const since = ttAttentionSince(l);
  return Object.entries(l.tt.signals).filter(([, s]) => s && s.at > since).sort((a, b) => b[1].at - a[1].at);
}
function ttOpenAlerts(l){
  if(!isTtLead(l)) return [];
  const t = l.tt, since = ttAttentionSince(l), out = [];
  if(t.escalated && t.escalatedAt && t.escalatedAt > since) out.push({ key:'escalated', at:t.escalatedAt });
  if(t.flagged && t.flaggedAt && t.flaggedAt > since) out.push({ key:'flagged', at:t.flaggedAt });
  if(t.awaitingTeamAt && t.awaitingTeamAt > since) out.push({ key:'waiting', at:t.awaitingTeamAt });
  return out;
}
function ttIsWaiting(l){ return ttOpenAlerts(l).some(a => a.key==='waiting'); }
function ttNeedsAttention(l){ return needsActionUi(l); }

// ── WhatsApp campaigns, as a lead sees them ──
// The server keeps lead.campaignLog (newest first), lead.campaignReply (the newest answer) and
// lead.waOptOut; what a reply means and whether it is still open live in leadAttention.js, so the
// board, the bell, Daily task and the morning digest can never read the same reply differently.
function cmpOpenReply(l){ return window.leadAttention && window.leadAttention.openCampaignReply ? window.leadAttention.openCampaignReply(l) : null; }
// The lead is passed so "found a property" can read as "says they booked" for a lead in Negotiating or Won.
function cmpReplyMeta(action, l){
  const A = window.leadAttention;
  return A && A.campaignReplyMeta ? A.campaignReplyMeta(action, { stageKey: l ? stageKeyOfId(l.stageId) : null })
    : { key:'other', means:'Replied', next:'Read the reply and answer it', severity:'high', info:false, aside:'', label: () => 'Replied to a campaign' };
}
// One rule for "this reply needs a person" (leadAttention.replyNeedsPerson): an opt-out, "not this
// one" and "ok, thanks" never do, so the bell, Daily task and the Campaigns dashboard count alike.
function cmpNeedsPerson(l){ return !!(window.leadAttention && window.leadAttention.replyNeedsPerson && window.leadAttention.replyNeedsPerson(l)); }
// Turned on or off from the lead page a moment ago: shown at once, until the snapshot carrying
// the server's write agrees. Never written onto the lead object — the server owns these fields,
// and the page's own saves would otherwise send them back.
//   leadId → { all?: true|false, marketing?: true|false, at }
const cmpOptShown = new Map();
const CMP_OPT_HOLD = 2 * 60000;   // a write the snapshot never confirms stops being shown after this
function cmpOptSaid(l, scope){
  const o = l && cmpOptShown.get(l.id);
  return o && scope in o && Date.now() - o.at < CMP_OPT_HOLD ? o[scope] : undefined;
}
// "No WhatsApp messages at all" — lead.waOptOut.
function waOptedOut(l){
  if(!l) return false;
  const said = cmpOptSaid(l, 'all');
  return said === undefined ? !!l.waOptOut : said;
}
// "No offers (Marketing)" — lead.waMarketingOptOut. Visit reminders and feedback (Utility) still go.
// No messages at all includes no offers.
function waNoOffers(l){
  if(!l) return false;
  if(waOptedOut(l)) return true;
  const said = cmpOptSaid(l, 'marketing');
  return said === undefined ? !!l.waMarketingOptOut : said;
}
// For every screen that is not this file — the Campaigns wizard, the journeys — which reads the lead
// object and so would miss a switch flipped a second ago: { all, marketing } as the page shows it.
window.crmLeadOptOut = function(leadId){
  const l = leads.find(x => x && x.id === leadId);
  return { all: waOptedOut(l), marketing: waNoOffers(l) };
};

// ═══════ PIPELINE, ATTENTION AND LEAD AUTOMATION (client side) ═══════
// What each column means lives in crm-assets/pipeline.js; what needs a person lives in
// crm-assets/leadAttention.js — both bridged onto window in crm.html and shared with the
// dashboard, the daily digest and the server-side AI. This block only draws them.
const SEV_RANK = { critical:3, high:2, medium:1, low:0 };
let attnCache = new Map();
// The reasons a lead needs a person are cached per lead and rebuilt on every
// snapshot. Anything that changes a lead WITHOUT a snapshot - an accept or a
// decline collected from Google, say - has to drop its entry, or the page goes
// on showing the reasons the lead had a moment ago.
function forgetAttention(id){ attnCache.delete(id); }
function attentionFor(l){
  if(!l) return [];
  if(attnCache.has(l.id)) return attnCache.get(l.id);
  const api = window.leadAttention;
  const list = api ? api.computeAttention(l, { stages, now: Date.now(), signalLabel: key => ttSignalMeta(key).title }) : [];
  attnCache.set(l.id, list);
  return list;
}
function topAttentionUi(l){ return attentionFor(l)[0] || null; }
// An info item (an opt-out, "not this one") is something to know, never "needs action".
function needsActionUi(l){ return attentionFor(l).some(a => !a.info && SEV_RANK[a.severity] >= SEV_RANK.medium); }
function isUrgentUi(l){ return attentionFor(l).some(a => SEV_RANK[a.severity] >= SEV_RANK.high); }

// ── What earns red ──
// Severity alone was too broad a test for colour: every TailorTalk signal is
// 'high', so nearly every chat lead carried an alert rail and the colour stopped
// meaning anything. Red on the board now means exactly one thing — something is
// past the time it was due — which is also precisely what the Overdue filter
// selects, so the board and the filter can never tell you different stories.
const OVERDUE_KEYS = new Set(['promise_overdue', 'followup_overdue', 'visit_outcome', 'window_closing']);
// A campaign reply that set the follow-up stands in for "Follow-up overdue" (leadAttention.js says
// the job once), so it is red, and in the Overdue filter, exactly when that follow-up would be —
// and not before a time they named ("call me after 6").
function isOverdueUi(l){
  return attentionFor(l).some(a => OVERDUE_KEYS.has(a.key)
    || (a.key === 'campaign_reply' && !a.info && l.followUpBy === 'campaign' && l.followUpAt && l.followUpAt < Date.now()
        && !(window.leadAttention.replyCallAt && window.leadAttention.replyCallAt(l.campaignReply))
        && stageKindOfId(l.stageId) !== 'won' && stageKindOfId(l.stageId) !== 'lost'));
}
function stageKeyOfId(stageId){
  const s = stageById(stageId);
  return s && window.crmPipeline ? window.crmPipeline.stageKeyOf(s) : null;
}
function stageKindOfId(stageId){
  const s = stageById(stageId);
  return s && window.crmPipeline ? window.crmPipeline.stageKindOf(s) : null;
}
function stageIdForKey(key){
  const s = window.crmPipeline ? window.crmPipeline.stageForKey(stages, key) : null;
  return s ? s.id : null;
}
// The first time a lead enters a milestone column (lead.reached, see crm-assets/pipeline.js).
// Never overwritten — the funnel and "days to a visit" read these.
function markReached(l, stageId, at){
  const P = window.crmPipeline;
  const key = stageKeyOfId(stageId);
  if(!P || !P.reachedUpdate(l, key, at)) return;
  l.reached = { ...(l.reached || {}), [key]: at };
}
// The milestones a lead has reached, with dates: "New 3 Sep → Options sent 4 Sep → Visit planned 9 Sep".
// The ladder as a bar: what they reached and when, where they are now, what is left. A lost or
// on-hold lead shows how far it got.
function milestoneTrailHtml(l){
  const P = window.crmPipeline;
  if(!P) return '';
  const reached = l.reached || {};
  const at = P.LADDER.indexOf(stageKeyOfId(l.stageId));
  const steps = P.LADDER.map((k, i) => ({ k, i, s: stageById(stageIdForKey(k)) })).filter(x => x.s);
  if(steps.length < 2) return '';
  const day = t => new Date(t).toLocaleDateString('en-IN', { day:'numeric', month:'short' });
  // A phone has no room for seven names under the bar: the dates go on one line below it.
  const line = steps.filter(x => reached[x.k]).map(x => `${escapeHtml(x.s.name)} <b>${day(reached[x.k])}</b>`).join(' → ');
  return `<ol class="st-trail" aria-label="Pipeline">${steps.map(({ k, i, s }) => {
    const cls = i === at ? 'now' : reached[k] ? 'done' : i < at ? 'skip' : '';
    const say = i === at ? 'now here' : reached[k] ? 'reached' : i < at ? 'skipped' : 'not yet';
    return `<li class="${cls}"${i === at ? ' aria-current="step"' : ''}><span class="st-trail-n">${escapeHtml(s.name)}<span class="sr-only"> — ${say}</span></span>${reached[k] ? `<i>${day(reached[k])}</i>` : ''}</li>`;
  }).join('')}</ol>${line ? `<div class="st-trail-line" aria-hidden="true">${line}</div>` : ''}`;
}
// On a card only when a lead is stuck: "9d in stage", amber past the column's usual time, red past
// twice it. The exact age is always on the lead page.
function stageAgeHtml(l){
  const P = window.crmPipeline;
  const age = P && P.stageAge(l, stages);
  if(!age || !age.over) return '';
  const st = stageById(l.stageId);
  const title = `${age.days} days in ${st ? st.name : 'this column'} — usually ${age.target} or fewer`;
  return `<span class="lcard-age${age.farOver ? ' farover' : ' over'}" title="${escapeHtml(title)}">${age.days}d in stage</span>`;
}
function stageRuleOf(stage){
  const key = window.crmPipeline ? window.crmPipeline.stageKeyOf(stage) : null;
  const def = key && window.crmPipeline.stageDef(key);
  return def ? def.rule : '';
}
// Formatters made once: toLocaleString() builds a new one on every call, and the board calls this
// for every card on every redraw.
const DUE_TIME_FMT = new Intl.DateTimeFormat([], { hour:'numeric', minute:'2-digit' });
const DUE_FULL_FMT = new Intl.DateTimeFormat([], { weekday:'short', day:'numeric', month:'short', hour:'numeric', minute:'2-digit' });
function fmtDue(ts){
  if(!ts) return '';
  const d = new Date(ts), now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const tomorrow = new Date(now.getTime() + 86400000).toDateString() === d.toDateString();
  if(sameDay) return `today ${DUE_TIME_FMT.format(d)}`;
  if(tomorrow) return `tomorrow ${DUE_TIME_FMT.format(d)}`;
  return DUE_FULL_FMT.format(d);
}

// The one line a card leads with: what happens next, and whose move it is.
function nextStepOf(l){
  const kind = stageKindOfId(l.stageId);
  if(kind === 'won') return { cls:'done', text:'Deal won' };
  if(kind === 'lost'){
    const r = window.crmPipeline && l.lostReason ? window.crmPipeline.LOST_REASONS[l.lostReason] : null;
    return { cls:'done', text: r ? `Lost — ${r}` : 'Lost' };
  }
  if(kind === 'hold' && l.holdUntil) return { cls:'wait', text:`Revisit ${fmtDue(l.holdUntil)}` };
  const ai = l.ai || {};
  const owes = window.leadAttention ? window.leadAttention.teamOwes(l) : null;
  if(owes) return { cls: owes.dueAt && owes.dueAt < Date.now() ? 'overdue' : 'team', text: owes.action, due: owes.dueAt };
  if(l.followUpAt) return { cls: l.followUpAt < Date.now() ? 'overdue' : 'team', text: l.followUpNote || 'Follow up', due: l.followUpAt };
  if(ai.next && ai.next.owner === 'lead') return { cls:'wait', text:`Waiting on lead: ${ai.next.action}` };
  if(ai.line) return { cls:'info', text: ai.line };
  return null;
}

// Reasons the next-step line itself already states — never repeated underneath it.
const STEP_KEYS = new Set(['team_owes', 'promise_overdue', 'followup_overdue']);

// ── Focus filters: the "what should I do now" views, available in every scope ──
// End of the working day in IST — "today" has to mean the team's today, not
// the browser's UTC day, or a 9 PM follow-up drops out of the list at 5:30.
function endOfTodayIst(now){
  const IST = 5.5 * 3600000, DAY = 86400000;
  return Math.floor(((now || Date.now()) + IST) / DAY) * DAY - IST + DAY - 1;
}
const FOCUS_FILTERS = [
  { key:'mentions', label:'@ Mentioned me', test: l => !!myOpenMention(l), tone:'warn', onlyWhenAny: true },
  { key:'action',   label:'Needs action',   test: l => needsActionUi(l), tone:'warn' },
  { key:'overdue',  label:'Overdue',        test: l => isOverdueUi(l), tone:'bad' },
  // Leads where the chat asked for a person. No onlyWhenAny on this one: the
  // owner follows up from it, and a filter that disappears on the days it is
  // empty is a filter you stop trusting.
  { key:'escalated', label:'Escalated', test: l => !!(isTtLead(l) && l.tt.escalated), tone:'warn' },
  // Everything a person has to get through before going home: anything due by
  // the end of today, overdue included, since an overdue one is still today's.
  { key:'today',    label:'Due today',      test: l => {
      const end = endOfTodayIst();
      if(l.followUpAt && l.followUpAt <= end) return true;
      const owes = window.leadAttention ? window.leadAttention.teamOwes(l) : null;
      if(owes && owes.dueAt && owes.dueAt <= end) return true;
      const v = visitAtOf(l);
      return !!(v && v <= end);
    }, tone:'warn' },
  // Visits booked from now on, in the order they happen — the day's run sheet.
  { key:'visits',   label:'Site visits',    test: l => { const v = visitAtOf(l); return !!v && v > Date.now() - 12*3600000; } },
  { key:'ai_moved', label:'Moved by AI today', test: l => !!(l.ai && l.ai.lastMove && Date.now() - l.ai.lastMove.at < 24*3600000) },
  { key:'review',   label:'AI suggestions', test: l => attentionFor(l).some(a => a.key==='ai_suggestion') },
  // Owners who want to sell or rent out THEIR property, not a buyer/tenant looking for one —
  // golden leads, worth erring toward showing rather than hiding. Two independent signals, either
  // one is enough: enquiryType (isSellerEnquiryType — TailorTalk's own classifier or a hand edit,
  // same source the List view's Type column filters on) OR the per-lead AI's read of the WHOLE
  // conversation (l.ai.intent, api/_lead-ai.js). api/_lead-policy.js already copies a confident AI
  // "sell"/"rent_out" verdict onto enquiryType, but never when a person locked that field to
  // something else (ttHold) — this chip still catches that lead instead of losing it silently.
  { key:'sellers',  label:'Sellers & owners', test: l => isSellerLead(l) }
];

// ── Filter: Sales / TailorTalk / Other / Vendors & collabs, and within TailorTalk a status ──
// Per device (localStorage), like the theme — one person's working view, not a team setting.
const LEAD_FILTER_KEY = 'crmLeadFilter';
const LEAD_SCOPES = ['all', 'tt', 'other', 'business'];
let leadFilter = { scope:'all', status:null, focus:null, agents:[], stages:[] };
try{
  const saved = JSON.parse(localStorage.getItem(LEAD_FILTER_KEY) || 'null');
  if(saved && LEAD_SCOPES.includes(saved.scope)) leadFilter = { scope: saved.scope, status: saved.scope==='tt' ? (saved.status || null) : null, focus: FOCUS_FILTERS.some(f=>f.key===saved.focus) ? saved.focus : null,
    agents: Array.isArray(saved.agents) ? saved.agents.filter(x => typeof x === 'string') : (typeof saved.agent === 'string' && saved.agent ? [saved.agent] : []),
    stages: Array.isArray(saved.stages) ? saved.stages.filter(x => typeof x === 'string') : [] };
}catch(e){}

const TT_STATUS_FILTERS = [
  { key:'hot',       label:'Hot',       test:l=>l.tt.status==='hot' },
  { key:'warm',      label:'Warm',      test:l=>l.tt.status==='warm' },
  { key:'cold',      label:'Cold',      test:l=>l.tt.status==='cold' },
  { key:'dead',      label:'Dead',      test:l=>l.tt.status==='dead' },
  { key:'paused',    label:'AI paused', test:l=>l.tt.locked===true },
  // TailorTalk's own milestone. See the note on the Converted tile in
  // renderTtSection: it has marked completed site visits, not sales.
  { key:'converted', label:'Converted in TailorTalk', test:l=>l.tt.converted===true }
];

function inScope(l, scope, status){
  const business = isBusinessLead(l);
  if(scope==='business') return business;
  if(business) return false;
  if(scope==='tt'){
    if(!isTtLead(l)) return false;
    const f = status && TT_STATUS_FILTERS.find(x=>x.key===status);
    return f ? f.test(l) : true;
  }
  if(scope==='other') return !isTtLead(l);
  return true;
}
function passesLeadFilter(l){
  if(propertyFilter) return leadHasProperty(l, propertyFilter);
  if(!inScope(l, leadFilter.scope, leadFilter.status)) return false;
  if(leadFilter.agents.length && !leadFilter.agents.some(f => matchesAgentFilter(l, f))) return false;
  if(leadFilter.stages.length && !leadFilter.stages.includes(l.stageId)) return false;
  const focus = leadFilter.focus && FOCUS_FILTERS.find(f => f.key===leadFilter.focus);
  return focus ? focus.test(l) : true;
}
// ── Lead agent ──
// Every lead has an agent (and optionally a secondary) picked by a person — never assigned
// automatically, and separate from the agents on a site visit. Unassigned until someone picks.
function agentsOf(l){ return [l.assignedAgent, l.secondaryAgent].filter(Boolean).map(e => String(e).toLowerCase()); }
function agentName(email){
  if(!email) return '';
  const M = window.crmMentions;
  return (M && M.displayName(email)) || String(email).split('@')[0];
}
function matchesAgentFilter(l, f){
  const a = agentsOf(l);
  if(f === 'none') return !a.length;
  if(f === 'me') return !!currentUserEmail && a.includes(String(currentUserEmail).toLowerCase());
  return a.includes(String(f).toLowerCase());
}
// Several at once: tick Swami and Pradeep and see everything either of them is on. Empty = everyone.
function setLeadAgents(list){
  leadFilter = { ...leadFilter, agents: [...new Set((list || []).filter(Boolean))] };
  saveLeadFilter();
  renderLeadFilterBar();
  applyFilters();
}
// Stages, several at once like agents: tick Visited and Negotiating to see both. Empty = every stage.
function setLeadStages(list){
  leadFilter = { ...leadFilter, stages: [...new Set((list || []).filter(Boolean))] };
  saveLeadFilter();
  renderLeadFilterBar();
  applyFilters();
}
function toggleLeadStageFilter(id){
  const cur = leadFilter.stages;
  setLeadStages(cur.includes(id) ? cur.filter(x => x !== id) : [...cur, id]);
}
function setLeadAgentFilter(v){ setLeadAgents(v ? [v] : []); }
function toggleLeadAgentFilter(v){
  const cur = leadFilter.agents;
  setLeadAgents(cur.includes(v) ? cur.filter(x => x !== v) : [...cur, v]);
}
let agentPopOpen = false;
function agentFilterHtml(){
  const scoped = leads.filter(l => inScope(l, leadFilter.scope, leadFilter.status));
  const n = f => scoped.filter(l => matchesAgentFilter(l, f)).length;
  const picked = leadFilter.agents;
  const nameOf = f => f === 'none' ? 'Unassigned' : f === 'me' ? 'Mine' : agentName(f);
  const label = !picked.length ? (document.documentElement.classList.contains('agent-mode') ? 'All my leads' : 'Everyone') : picked.length <= 2 ? picked.map(nameOf).join(', ') : `${nameOf(picked[0])} +${picked.length - 1}`;
  const row = (v, l) => `<label class="lf-pop-row"><input type="checkbox" ${picked.includes(v) ? 'checked' : ''} onchange="toggleLeadAgentFilter('${escapeHtml(v)}')"><span>${escapeHtml(l)}</span><span class="lf-n">${n(v)}</span></label>`;
  return `<details class="lf-agent${picked.length ? ' at' : ''}"${agentPopOpen ? ' open' : ''} ontoggle="agentPopOpen=this.open">
    <summary aria-label="Agent filter: ${escapeHtml(label)}" title="Show leads assigned to…"><span aria-hidden="true">👤</span> ${escapeHtml(label)} <span aria-hidden="true">▾</span></summary>
    <div class="lf-pop" role="group" aria-label="Show leads assigned to">
      ${row('none', 'Unassigned')}
      ${currentUserEmail ? row('me', 'Mine') : ''}
      <div class="lf-pop-sep"></div>
      ${teamRoster().map(e => row(e, agentName(e))).join('')}
      <div class="lf-pop-foot"><button type="button" onclick="setLeadAgents([])"${picked.length ? '' : ' disabled'}>Show everyone</button></div>
    </div>
  </details>`;
}
// A tick anywhere else closes the list.
document.addEventListener('click', e => {
  const open = document.querySelector('details.lf-agent[open]');
  if(open && !open.contains(e.target)){ open.open = false; agentPopOpen = false; }
});
function renderDetailAgents(l){
  const el = document.getElementById('dpAgents');
  if(!el || !l) return;
  const roster = teamRoster();
  // Someone set before they left the team list still shows, rather than silently reading "Unassigned".
  const withCurrent = e => e && !roster.includes(String(e).toLowerCase()) ? [String(e).toLowerCase(), ...roster] : roster;
  const sel = (which, value, list, empty) => `<select class="dp-agent-sel${value ? '' : ' empty'}" onchange="setLeadAgent('${which}', this.value)" aria-label="${which === 'primary' ? 'Lead agent' : 'Secondary agent'}">
      <option value="">${empty}</option>
      ${list.map(e => `<option value="${escapeHtml(e)}"${String(value || '').toLowerCase() === e ? ' selected' : ''}>${escapeHtml(agentName(e))}</option>`).join('')}
    </select>`;
  const primary = l.assignedAgent || '', secondary = l.secondaryAgent || '';
  el.innerHTML = `
    <div class="dp-agent"><span class="dp-agent-l">Lead agent</span>${sel('primary', primary, withCurrent(primary), 'Unassigned')}</div>
    <div class="dp-agent"><span class="dp-agent-l">Secondary</span>${sel('secondary', secondary, withCurrent(secondary).filter(e => e !== String(primary).toLowerCase()), primary ? 'None' : 'Pick a lead agent first')}</div>
    ${l.agentsSetBy ? `<span class="dp-agent-by">${l.agentsSetBy === 'default' ? 'assigned by default' : l.agentsSetBy === 'property' ? 'the property’s agents' : 'set by ' + escapeHtml(agentName(l.agentsSetBy))}${l.agentsSetAt ? ' · ' + escapeHtml(timeAgo(l.agentsSetAt)) : ''}</span>` : ''}`;
  const s2 = el.querySelectorAll('select')[1];
  if(s2 && !primary) s2.disabled = true;
}
function setLeadAgent(which, value){
  const l = leads.find(x => x.id === currentDetailId);
  if(!l) return;
  const v = value ? String(value).toLowerCase() : null;
  const before = { p: l.assignedAgent || null, s: l.secondaryAgent || null };
  if(which === 'primary'){
    l.assignedAgent = v;
    // The same person cannot be both; clearing the lead agent clears the second too.
    if(!v || l.secondaryAgent === v) l.secondaryAgent = null;
  } else {
    l.secondaryAgent = v && v !== l.assignedAgent ? v : null;
  }
  l.agentsSetAt = Date.now();
  l.agentsSetBy = currentUserEmail || null;
  const patch = { assignedAgent: l.assignedAgent || null, secondaryAgent: l.secondaryAgent || null, agentsSetAt: l.agentsSetAt, agentsSetBy: l.agentsSetBy };
  // Whoever is newly on the lead is told: it lands in their "Asked of you", the "@ you" chip on the
  // card and their morning digest — the same path an @mention takes. Not when you pick yourself.
  const me = String(currentUserEmail || '').toLowerCase();
  const M = window.crmMentions;
  [[l.assignedAgent, before.p, 'Assigned this lead to you'], [l.secondaryAgent, before.s, 'Added you as the secondary agent on this lead']].forEach(([now, was, text]) => {
    if(!now || now === was || now === me || !M) return;
    const key = M.teamKey(now);
    const m = { email: now, by: currentUserEmail || null, at: Date.now(), noteId: null, text, doneAt: null };
    l.mentions = { ...(l.mentions || {}), [key]: m };
    patch['mentions.' + key] = m;
  });
  if(window.crmFirebase && window.crmFirebase.setLeadAgents){
    window.crmFirebase.setLeadAgents(l.id, patch).catch(e => { console.error('Could not save the agent:', e); showToast('Could not save the agent — check your connection'); });
  }
  const name = e => e ? `<b>${escapeHtml(agentName(e))}</b>` : '<b>nobody</b>';
  if(before.p !== (l.assignedAgent || null)) addHistory(l, 'agent', `Lead agent ${before.p ? 'changed from ' + name(before.p) + ' to ' : 'set to '}${name(l.assignedAgent)}`);
  if(before.s !== (l.secondaryAgent || null)) addHistory(l, 'agent', `Secondary agent ${before.s ? 'changed from ' + name(before.s) + ' to ' : 'set to '}${name(l.secondaryAgent)}`);
  renderDetailAgents(l);
  applyFilters();
  renderLeadFilterBar();
}
function saveLeadFilter(){
  try{ localStorage.setItem(LEAD_FILTER_KEY, JSON.stringify(leadFilter)); }catch(e){}
}
function setLeadScope(scope){
  leadFilter = { scope: LEAD_SCOPES.includes(scope) ? scope : 'all', status:null, focus: leadFilter.focus, agents: leadFilter.agents || [], stages: leadFilter.stages || [] };
  saveLeadFilter();
  renderLeadFilterBar();
  applyFilters();
}
function setLeadStatusFilter(key){
  leadFilter = { scope:'tt', status: leadFilter.scope==='tt' && leadFilter.status===key ? null : key, focus: leadFilter.focus, agents: leadFilter.agents || [], stages: leadFilter.stages || [] };
  saveLeadFilter();
  renderLeadFilterBar();
  applyFilters();
}
function setLeadFocus(key){
  leadFilter = { ...leadFilter, focus: leadFilter.focus===key ? null : key };
  saveLeadFilter();
  renderLeadFilterBar();
  applyFilters();
}
function renderLeadFilterBar(){
  const el = document.getElementById('leadFilterBar');
  if(!el) return;
  const sales = leads.filter(l => !isBusinessLead(l));
  const ttSales = sales.filter(isTtLead);
  const business = leads.length - sales.length;
  // A picked filter reads as picked without comparing colours: a tick before it and a × after it.
  const chip = (cls, pressed, onclick, label, n, title) =>
    `<button type="button" class="lf-chip${cls}${pressed?' at':''}" aria-pressed="${pressed}" onclick="${onclick}"${title ? ` title="${title}"` : ''}>${pressed && cls.includes('sub') ? '<span class="lf-tick" aria-hidden="true">✓</span>' : ''}${label}<span class="lf-n">${n}</span>${pressed && cls.includes('sub') ? '<span class="lf-x" aria-hidden="true">×</span>' : ''}</button>`;
  if(propertyFilter){
    // Came from a property page: that property's leads, whatever their scope.
    if(!inventory) loadInventory().then(() => { if(!inventory) return; renderLeadFilterBar(); applyFilters(); });
    const n = leads.filter(l => leadHasProperty(l, propertyFilter)).length;
    el.innerHTML = `<button type="button" class="lf-chip prop at" onclick="clearPropertyFilter()" title="Show all leads again">🏠 Leads for ${escapeHtml(propertyShortLabel(propertyFilter))}<span class="lf-n">${n}</span><span aria-hidden="true">×</span></button>`;
    if(!document.getElementById('viewsCtlBtn')) renderViewsCtl();
    updateViewsChip();
    return;
  }
  // Which leads — one of four, never combined — so it is drawn as one switch, not as more chips.
  let html = '<span class="lf-seg" role="group" aria-label="Which leads">'
    + chip(' seg', leadFilter.scope==='all', "setLeadScope('all')", 'Sales leads', sales.length, 'Every buyer, tenant and seller lead, from any source')
    + chip(' seg tt', leadFilter.scope==='tt', "setLeadScope('tt')", 'TailorTalk', ttSales.length, 'Sales leads that came in through the TailorTalk chat (WhatsApp, Instagram, website)')
    + chip(' seg', leadFilter.scope==='other', "setLeadScope('other')", 'Other sources', sales.length - ttSales.length, 'Sales leads typed in by hand or from anywhere other than TailorTalk')
    + chip(' seg biz', leadFilter.scope==='business', "setLeadScope('business')", 'Vendors &amp; collabs', business, 'Businesses, suppliers and partners: kept out of the sales counts')
    + '</span>';
  // The focus and TailorTalk-status chips live in a panel behind one Filters button, like a shop's
  // filter page: the bar never scrolls, and the button says how many are on while the panel is shut.
  const nOn = (leadFilter.focus ? 1 : 0) + (leadFilter.status ? 1 : 0) + (leadFilter.stages.length ? 1 : 0);
  html += `<button type="button" class="lf-more${nOn ? ' on' : ''}" aria-expanded="${filterPanelOpen}" aria-controls="leadFilterPanel" onclick="toggleFilterPanel()">`
    + `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4"/></svg>`
    + `Filters${nOn ? `<span class="lf-badge">${nOn}</span>` : ''}<span class="lf-caret" aria-hidden="true">${filterPanelOpen ? '▴' : '▾'}</span></button>`;
  el.innerHTML = html;
  renderFilterPanel();
  const ag = document.getElementById('agentFilterCtl');
  if(ag) ag.innerHTML = agentFilterHtml();
  renderBoardSortCtl();
  if(!document.getElementById('viewsCtlBtn')) renderViewsCtl();
  updateViewsChip();
}
let filterPanelOpen = false;
function toggleFilterPanel(force){
  filterPanelOpen = typeof force === 'boolean' ? force : !filterPanelOpen;
  renderLeadFilterBar();
}
function renderFilterPanel(){
  const el = document.getElementById('leadFilterPanel');
  if(!el) return;
  if(!filterPanelOpen || propertyFilter){ el.hidden = true; el.innerHTML = ''; return; }
  const ttSales = leads.filter(l => !isBusinessLead(l) && isTtLead(l));
  const scoped = leads.filter(l => inScope(l, leadFilter.scope, leadFilter.status));
  const chip = (cls, pressed, onclick, label, n) =>
    `<button type="button" class="lf-chip sub${cls}${pressed?' at':''}" aria-pressed="${pressed}" onclick="${onclick}">${pressed ? '<span class="lf-tick" aria-hidden="true">✓</span>' : ''}${label}<span class="lf-n">${n}</span></button>`;
  const focus = FOCUS_FILTERS.map(f => {
    const n = scoped.filter(f.test).length;
    if(f.onlyWhenAny && !n && leadFilter.focus !== f.key) return '';
    return chip(' focus' + (f.tone && n ? ' ' + f.tone : ''), leadFilter.focus===f.key, `setLeadFocus('${f.key}')`, f.label, n);
  }).join('');
  const status = leadFilter.scope === 'tt'
    ? TT_STATUS_FILTERS.map(f => chip('', leadFilter.status===f.key, `setLeadStatusFilter('${f.key}')`, f.label, ttSales.filter(f.test).length)).join('')
    : '';
  const stageChips = stages.map(st => chip('', leadFilter.stages.includes(st.id), `toggleLeadStageFilter('${escapeHtml(st.id)}')`, escapeHtml(st.name), scoped.filter(l => l.stageId === st.id).length)).join('');
  const nOn = (leadFilter.focus ? 1 : 0) + (leadFilter.status ? 1 : 0) + (leadFilter.stages.length ? 1 : 0);
  el.hidden = false;
  el.innerHTML = `<div class="lfp-group"><div class="lfp-h">Show only <small>pick one</small></div><div class="lfp-chips">${focus}</div></div>`
    + (stageChips ? `<div class="lfp-group"><div class="lfp-h">Stage <small>pick any</small></div><div class="lfp-chips">${stageChips}</div></div>` : '')
    + (status ? `<div class="lfp-group"><div class="lfp-h">TailorTalk status <small>pick one</small></div><div class="lfp-chips">${status}</div></div>` : '')
    + (leadFilter.scope !== 'tt' ? `<div class="lfp-note">Hot, Warm, Cold and AI paused appear here when <b>TailorTalk</b> is picked above.</div>` : '')
    + `<div class="lfp-foot"><button type="button" class="lfp-reset" onclick="resetPanelFilters()"${nOn ? '' : ' disabled'}>Reset</button>`
    + `<button type="button" class="lfp-done" onclick="toggleFilterPanel(false)">Show ${filteredLeads.length} lead${filteredLeads.length===1?'':'s'}</button></div>`;
}
function resetPanelFilters(){
  leadFilter = { ...leadFilter, focus:null, status:null, stages:[] };
  saveLeadFilter();
  applyFilters();
  renderLeadFilterBar();
}

// ── Everything narrowing the leads, in one line under the bar ──
// The chips scroll, the agent pick is a dropdown, the list's column filters live in its header and
// the choice is remembered on the device — so a filter from yesterday could hide a lead with nothing
// on screen saying so. This line names each one, with its own × and a Clear all, whenever any is on.
function activeLeadFilters(){
  const out = [];
  if(propertyFilter) out.push({ label: `🏠 ${propertyShortLabel(propertyFilter)}`, clear: 'clearPropertyFilter()' });
  if(leadFilter.scope !== 'all') out.push({ label: { tt:'TailorTalk only', other:'Other sources only', business:'Vendors & collabs' }[leadFilter.scope], clear: "setLeadScope('all')" });
  const status = leadFilter.status && TT_STATUS_FILTERS.find(f => f.key === leadFilter.status);
  if(status) out.push({ label: status.label, clear: `setLeadStatusFilter('${status.key}')` });
  const focus = leadFilter.focus && FOCUS_FILTERS.find(f => f.key === leadFilter.focus);
  if(focus) out.push({ label: focus.label, clear: `setLeadFocus('${focus.key}')` });
  if(leadFilter.agents.length){
    const nameOf = f => f === 'none' ? 'Unassigned' : f === 'me' ? 'Mine' : agentName(f);
    out.push({ label: 'Agent: ' + leadFilter.agents.map(nameOf).join(', '), clear: 'setLeadAgents([])' });
  }
  if(leadFilter.stages.length){
    out.push({ label: 'Stage: ' + leadFilter.stages.map(id => { const st = stageById(id); return st ? st.name : id; }).join(', '), clear: 'setLeadStages([])' });
  }
  if(currentSearch) out.push({ label: `Search “${currentSearch}”`, clear: 'clearSearch()' });
  const cols = currentView === 'list' ? Object.keys(listColumnFilters) : [];
  if(cols.length){
    const names = cols.map(k => { const c = LIST_COLUMNS.find(x => x.key === k); return c ? c.label : k; });
    out.push({ label: `Column filter: ${names.join(', ')}`, clear: 'clearListColumnFilters()' });
  }
  return out;
}
function renderActiveFilters(){
  const el = document.getElementById('leadFilterActive');
  if(!el) return;
  const list = activeLeadFilters();
  if(!list.length || !['kanban','list'].includes(currentView)){ el.hidden = true; el.innerHTML = ''; return; }
  const shown = currentView === 'list' ? filteredLeads.filter(passesColumnFilters).length : filteredLeads.length;
  el.hidden = false;
  el.innerHTML = `<span class="lfa-count">Showing <b>${shown}</b> of ${leads.length}</span>`
    + list.map(f => `<button type="button" class="lfa-pill" onclick="${f.clear}" title="Remove this filter">${escapeHtml(f.label)}<span aria-hidden="true">×</span></button>`).join('')
    + `<button type="button" class="lfa-clear" onclick="clearAllLeadFilters()">Clear all</button>`;
}
function clearListColumnFilters(){
  listColumnFilters = {};
  if(currentView === 'list') renderList();
}
function clearAllLeadFilters(){
  leadFilter = { scope:'all', status:null, focus:null, agents:[], stages:[] };
  saveLeadFilter();
  listColumnFilters = {};
  const inp = document.getElementById('searchInput');
  if(inp) inp.value = '';
  currentSearch = '';
  const clr = document.getElementById('srchClear');
  if(clr) clr.classList.remove('show');
  if(propertyFilter) clearPropertyFilter();
  renderLeadFilterBar();
  applyFilters();
}

// ── Sort the whole board ──
// Only on the board: the list has its own column sorting, and Today and
// Follow-ups are already ordered by the thing they are about.
let openBoardSortAll = false;
function boardSortCtlHtml(){
  if(currentView !== 'kanban') return '';
  const active = boardSortAllActive();
  const set = !!boardSortAll;
  const overrides = Object.keys(boardSort).length;
  return `<div class="lf-bsort${set ? ' set' : ''}">
        <button type="button" class="lf-bsort-btn" aria-haspopup="true" aria-expanded="${openBoardSortAll}"
          title="Sort every column on the board" aria-label="Sort board: ${escapeHtml(active.label)}" onclick="toggleBoardSortAll(event)">
          ⇅<span class="lf-bsort-k"> Sort board</span><span class="lf-bsort-v">${escapeHtml(active.label)}</span></button>
        ${openBoardSortAll ? `<div class="kcol-sort-pop lf-bsort-pop" role="menu" onclick="event.stopPropagation()">
          ${BOARD_SORTS.map(o => `<button type="button" role="menuitemradio" aria-checked="${o.key===active.key}"
            class="kcol-sort-opt${o.key===active.key?' at':''}" onclick="setBoardSortAll('${o.key}')">${escapeHtml(o.label)}</button>`).join('')}
          ${overrides ? `<div class="dd-sep"></div><div class="lf-bsort-note">${overrides} column${overrides>1?'s have':' has'} its own sort — choosing here clears ${overrides>1?'them':'it'}.</div>` : ''}
        </div>` : ''}
      </div>`;
}
function renderBoardSortCtl(){
  const el = document.getElementById('boardSortCtl');
  if(!el) return;
  el.innerHTML = boardSortCtlHtml();
}
function toggleBoardSortAll(ev){
  if(ev) ev.stopPropagation();
  openBoardSortAll = !openBoardSortAll;
  renderBoardSortCtl();
}

// ═══════ SAVED TEAM VIEWS ═══════
// A named combination of scope, focus, TailorTalk status, search, board or list, and the list's
// sort and column filters — saved for the whole team in settings.views.{id}. Picking one restores
// all of it; the chip shows the view's name while nothing has been changed since.
let savedViews = {};
let viewsMenuOpen = false;
window.applyViewsSnapshot = function(map){
  savedViews = map && typeof map === 'object' ? map : {};
  renderViewsCtl();
};
function currentViewState(){
  const colFilters = {};
  Object.keys(listColumnFilters).sort().forEach(k => { colFilters[k] = [...listColumnFilters[k]].sort(); });
  const list = lastBrowseView === 'list';
  return {
    scope: leadFilter.scope, status: leadFilter.status || null, focus: leadFilter.focus || null,
    agents: [...(leadFilter.agents || [])].sort(), stages: [...(leadFilter.stages || [])].sort(),
    search: currentSearch || '', view: list ? 'list' : 'kanban',
    sortCol: list && listSortCol ? listSortCol : null, sortDir: list && listSortCol ? listSortDir : null,
    colFilters: list ? colFilters : {}
  };
}
const viewStateKey = s => JSON.stringify([s.scope, s.status || null, s.focus || null, [...(s.agents || [])].sort(), [...(s.stages || [])].sort(), (s.search || '').toLowerCase(), s.view, s.sortCol || null, s.sortDir || null, Object.keys(s.colFilters || {}).sort().map(k => [k, [...s.colFilters[k]].sort()])]);
function activeSavedView(){
  const key = viewStateKey(currentViewState());
  return Object.values(savedViews).find(v => v && viewStateKey(v) === key) || null;
}
function viewSummary(v){
  const scope = { all:'Sales leads', tt:'TailorTalk', other:'Other sources', business:'Vendors & collabs' }[v.scope] || 'Sales leads';
  const focus = v.focus && FOCUS_FILTERS.find(f => f.key === v.focus);
  const status = v.status && TT_STATUS_FILTERS.find(f => f.key === v.status);
  const cols = Object.keys(v.colFilters || {}).length;
  const ag = (v.agents || []).map(a => a === 'none' ? 'Unassigned' : a === 'me' ? 'Mine' : agentName(a)).join(' + ');
  const st = (v.stages || []).map(id => { const x = stageById(id); return x ? x.name : id; }).join(' + ');
  return [scope, status && status.label, focus && focus.label, ag && `Agent: ${ag}`, st && `Stage: ${st}`, v.search && `“${v.search}”`, v.view === 'list' ? 'List' : 'Board', cols && `${cols} column filter${cols === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
}
function renderViewsCtl(){
  const el = document.getElementById('viewsCtl');
  if(!el) return;
  const typing = document.activeElement && document.activeElement.id === 'viewNameInput' ? document.activeElement.value : null;
  const active = activeSavedView();
  const list = Object.values(savedViews).filter(Boolean).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const menu = viewsMenuOpen ? `<div class="lf-views-menu" onclick="event.stopPropagation()">
      ${list.length ? list.map(v => `<div class="lf-view-row${active && active.id === v.id ? ' at' : ''}">
          <button type="button" class="lf-view-go" onclick="applySavedView('${escapeHtml(v.id)}')">${escapeHtml(v.name)}<small>${escapeHtml(viewSummary(v))}</small></button>
          <button type="button" class="lf-view-x" title="Delete this view" aria-label="Delete ${escapeHtml(v.name)}" onclick="deleteSavedView('${escapeHtml(v.id)}')">×</button>
        </div>`).join('') : '<div class="lf-views-empty">No saved views yet.</div>'}
      <div class="lf-views-save">
        <input id="viewNameInput" maxlength="40" placeholder="Name what you see now…" onkeydown="if(event.key==='Enter')saveCurrentView()">
        <button type="button" onclick="saveCurrentView()">Save</button>
      </div>
      <div class="lf-views-hint">Saves the filters, search, board or list and the list's sort — shared with the whole team.</div>
    </div>` : '';
  el.innerHTML = `<button type="button" id="viewsCtlBtn" class="lf-chip views${active ? ' on' : ''}" aria-expanded="${viewsMenuOpen}" onclick="toggleViewsMenu(event)">${active ? '★ ' + escapeHtml(active.name) : '☆ Views'}<span class="dd-chevron">⌄</span></button>${menu}`;
  if(typing !== null){ const inp = document.getElementById('viewNameInput'); if(inp){ inp.value = typing; inp.focus(); } }
}
// Only the chip's label follows the filters — the open menu (and a name being typed) is left alone.
function updateViewsChip(){
  const btn = document.getElementById('viewsCtlBtn');
  if(!btn) return;
  const active = activeSavedView();
  btn.classList.toggle('on', !!active);
  btn.innerHTML = `${active ? '★ ' + escapeHtml(active.name) : '☆ Views'}<span class="dd-chevron">⌄</span>`;
}
function toggleViewsMenu(e){
  if(e) e.stopPropagation();
  viewsMenuOpen = !viewsMenuOpen;
  renderViewsCtl();
  if(viewsMenuOpen){ const inp = document.getElementById('viewNameInput'); if(inp) inp.focus(); }
}
document.addEventListener('click', () => { if(viewsMenuOpen){ viewsMenuOpen = false; renderViewsCtl(); } });
async function saveCurrentView(){
  const inp = document.getElementById('viewNameInput');
  const name = (inp ? inp.value : '').trim().slice(0, 40);
  if(!name){ showToast('Give the view a name'); if(inp) inp.focus(); return; }
  const existing = Object.values(savedViews).find(v => v && String(v.name).toLowerCase() === name.toLowerCase());
  if(existing && !confirm(`Replace the saved view "${existing.name}" with what you see now?`)) return;
  const id = existing ? existing.id : 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const view = { id, name, ...currentViewState(), createdBy: (existing && existing.createdBy) || currentUserEmail || null, createdAt: (existing && existing.createdAt) || Date.now(), updatedAt: Date.now() };
  savedViews = { ...savedViews, [id]: view };
  viewsMenuOpen = false;
  renderViewsCtl();
  try{ await window.crmFirebase.saveView(view); showToast(`✓ Saved view “${name}”`); }
  catch(e){ showToast('Could not save the view — check your connection'); }
}
async function deleteSavedView(id){
  const v = savedViews[id];
  if(!v || !confirm(`Delete the view "${v.name}" for everyone?`)) return;
  const { [id]: _gone, ...rest } = savedViews;
  savedViews = rest;
  renderViewsCtl();
  try{ await window.crmFirebase.deleteView(id); showToast('View deleted'); }
  catch(e){ showToast('Could not delete the view — check your connection'); }
}
function applySavedView(id){
  const v = savedViews[id];
  if(!v) return;
  leadFilter = {
    scope: LEAD_SCOPES.includes(v.scope) ? v.scope : 'all',
    status: v.scope === 'tt' && TT_STATUS_FILTERS.some(f => f.key === v.status) ? v.status : null,
    focus: FOCUS_FILTERS.some(f => f.key === v.focus) ? v.focus : null,
    agents: Array.isArray(v.agents) ? v.agents.slice() : [],
    stages: Array.isArray(v.stages) ? v.stages.slice() : []
  };
  saveLeadFilter();
  const inp = document.getElementById('searchInput');
  if(inp) inp.value = v.search || '';
  currentSearch = String(v.search || '').toLowerCase();
  const clr = document.getElementById('srchClear');
  if(clr) clr.classList.toggle('show', !!currentSearch);
  listSortCol = LIST_COLUMNS.some(c => c.key === v.sortCol) ? v.sortCol : null;
  listSortDir = v.sortDir === 'desc' ? 'desc' : 'asc';
  listColumnFilters = {};
  Object.entries(v.colFilters || {}).forEach(([k, vals]) => { if(LIST_COLUMNS.some(c => c.key === k && c.filterable) && Array.isArray(vals)) listColumnFilters[k] = new Set(vals); });
  bulkSelected = new Set();
  viewsMenuOpen = false;
  renderViewsCtl();
  renderLeadFilterBar();
  toggleView(v.view === 'list' ? 'list' : 'kanban');
}

// ── Board card ──
// ═══════ THE CHIPS ON A LEAD CARD ═══════
//
// There were two of these. This one carried Escalated, Flagged, Waiting for
// team and the custom signals, and nothing called it — the board built its
// own shorter list inline with only status, AI paused and last message, and
// showed the first two. So a lead escalated in TailorTalk looked exactly like
// one that was not, across 198 of the 405 TailorTalk leads, and the owner
// noticed the tag they follow up on had gone.
//
// One list now, in the order an agent needs to read it, so that when the card
// trims it the thing that survives is the thing that matters. Escalated ranks
// above status and above the clock: somebody asked for a person, which counts
// for more than knowing the chat is warm.
function ttChips(l){
  if(!isTtLead(l)) return [];
  const t = l.tt, alerts = ttOpenAlerts(l), bits = [];

  ttOpenSignals(l).forEach(([key, sig]) => {
    const m = ttSignalMeta(key);
    const q = ttSignalQuote(key, sig);
    bits.push(`<span class="tt-chip ${m.tone==='lost'?'lost':m.tone==='alert'?'alert':'action'}" title="${escapeHtml(m.title + (q ? ' — “' + q + '”' : ''))}">${m.icon} ${escapeHtml(m.chip)}</span>`);
  });
  if(alerts.some(a => a.key==='waiting')) bits.push('<span class="tt-chip action" title="The AI left the lead&#39;s latest message for the team">⏳ Waiting for team</span>');
  if(t.escalated){
    // `fresh` needs an escalatedAt inside the look-back window, and every
    // escalated lead on this account arrived without one — so they all read
    // as the quieter historical form, which is right, and still visible.
    const fresh = alerts.some(a => a.key==='escalated');
    bits.push(`<span class="tt-chip ${fresh?'alert':'esc'}" title="${escapeHtml(t.escalatedTo ? 'Escalated to '+t.escalatedTo+' in TailorTalk' : 'Escalated in TailorTalk — the chat asked for a person')}">${fresh?'🚨 ':'↗ '}Escalated</span>`);
  }
  if(t.flagged){
    const fresh = alerts.some(a => a.key==='flagged');
    bits.push(`<span class="tt-chip ${fresh?'alert':'muted'}" title="${escapeHtml(t.flagDetails || 'Flagged in TailorTalk')}">${fresh?'🚩 ':''}Flagged</span>`);
  }
  if(TT_STATUS[t.status]) bits.push(`<span class="tt-chip ${t.status}">${TT_STATUS[t.status].icon} ${TT_STATUS[t.status].label}</span>`);
  else if(t.status) bits.push(`<span class="tt-chip">${escapeHtml(ttStatusLabel(t.status))}</span>`);
  if(t.converted && t.status!=='converted') bits.push('<span class="tt-chip converted" title="TailorTalk marked this converted. On this account that has meant a completed site visit, not a sale.">✅ Converted in TailorTalk</span>');
  if(t.locked) bits.push('<span class="tt-chip paused" title="The AI is paused on this chat in TailorTalk">🔒 AI paused</span>');
  if(t.lastMessageAt) bits.push(`<span class="tt-chip time" title="Last message from the lead">💬 ${timeAgo(t.lastMessageAt)}</span>`);
  return bits;
}

// Two facts from WhatsApp campaigns worth a glance on the card: an answer nobody has acted on yet,
// and a lead the team must not message. Ahead of TailorTalk's chips, because the card shows three
// and "they asked us to stop" outranks "warm".
function campaignChips(l){
  const bits = [];
  const r = cmpOpenReply(l);
  if(r && cmpNeedsPerson(l)){
    const m = cmpReplyMeta(r.action, l);
    bits.push(`<span class="tt-chip action cmp-reply" title="${escapeHtml(m.label(r) + (r.text ? ' — “' + r.text + '”' : ''))}">↩ ${escapeHtml(m.means)}</span>`);
  }
  if(waOptedOut(l)) bits.push(`<span class="tt-chip muted cmp-optout" title="${escapeHtml(waOptOutWhy(l) || 'Asked not to be messaged on WhatsApp')}">🚫 No WhatsApp msgs</span>`);
  else if(waNoOffers(l)) bits.push(`<span class="tt-chip muted cmp-nooffers" title="${escapeHtml((waOptOutWhy(l, 'marketing') || 'Asked for no offers') + ' — visit reminders and feedback still go')}">🔕 No offers</span>`);
  return bits;
}
// Who turned it on and when, in words: "They replied asking to stop · 4 Nov" / "Set by Swami · 4 Nov".
// scope 'all' reads lead.waOptOut*, 'marketing' lead.waMarketingOptOut*.
function waOptOutWhy(l, scope = 'all'){
  const mk = scope === 'marketing';
  if(!(mk ? waNoOffers(l) : waOptedOut(l))) return '';
  const field = mk ? 'waMarketingOptOut' : 'waOptOut';
  if(cmpOptSaid(l, mk ? 'marketing' : 'all') === true && !l[field]) return `Set by ${agentName(currentUserEmail) || 'you'} · just now`;
  const why = String(l[field + 'Reason'] || '');
  const by = why.match(/^set by\s+(.+)$/i);
  const who = /^replied/i.test(why) ? (mk ? 'They replied asking to stop offers' : 'They replied asking to stop')
    : /131050/.test(why) ? 'They stopped offers from 3 PIN in WhatsApp'
    : by ? `Set by ${agentName(by[1].trim())}` : (why ? why.charAt(0).toUpperCase() + why.slice(1) : mk ? 'Asked for no offers' : 'Asked not to be messaged');
  return who + (l[field + 'At'] ? ` · ${fmtDay(l[field + 'At'])}` : '');
}

function sourceBadge(l){
  if(l.source==='tailortalk') return { cls:'tailortalk', text:'TailorTalk' };
  if(l.source==='meta') return { cls:'meta', text:'Meta' };
  if(l.source==='whatsapp_bot') return { cls:'meta', text:'WA Bot' };
  return { cls:'manual', text:'Manual' };
}

// ── Sync ──
// Walks every lead in TailorTalk one page per request (api/tailortalk.js ?action=sync) and
// applies each exactly like a webhook — new ones are added, changed ones updated, unchanged
// ones left untouched. The daily cron does the same for leads active since the last run.
let ttSyncRunning = false;
async function runTailorTalkSync(){
  if(ttSyncRunning) return;
  closeMoreMenu();
  ttSyncRunning = true;
  let startAfter = null, processed = 0, created = 0, updated = 0, failed = 0, guard = 0;
  showToast('Syncing TailorTalk…');
  try{
    while(guard++ < 200){
      const idToken = await window.crmAuth.getIdToken();
      if(!idToken){ showToast('Please log in again'); break; }
      const res = await fetch('/api/tailortalk?action=sync', {
        method: 'POST',
        headers: { 'Content-Type':'application/json', 'Authorization':'Bearer '+idToken },
        body: JSON.stringify(startAfter ? { startAfter } : {})
      });
      const data = await res.json().catch(()=>({}));
      if(!res.ok || !data.ok){ showToast(data.error ? 'Sync failed: '+data.error : 'Sync failed'); break; }
      processed += data.processed || 0; created += data.created || 0; updated += data.updated || 0; failed += data.failed || 0;
      if(data.done){
        showToast(`✓ TailorTalk synced — ${processed} checked${created?`, ${created} new`:''}${updated?`, ${updated} updated`:''}${failed?`, ${failed} failed`:''}`);
        break;
      }
      showToast(`Syncing TailorTalk… ${processed} checked${created?`, ${created} new`:''}`);
      startAfter = data.next;
    }
  } catch(e){
    console.error('runTailorTalkSync failed:', e);
    showToast('Sync failed — check your connection');
  } finally {
    ttSyncRunning = false;
  }
}

// ── Lead page ──
// leads/{id}/tailortalk/state, keyed by lead id and stamped with the tt.lastEventAt it was read
// at, so a newer TailorTalk event (seen through the leads snapshot) triggers one re-read.
const ttStateCache = new Map();
const ttStateLoading = new Set();
const ttChatExpanded = new Set();
const TT_TAB_KEY = 'crmTtTab';
let ttTab = 'overview';
// (The per-day Activity tab moved into the lead's Timeline.)
try{ const t = localStorage.getItem(TT_TAB_KEY); if(['overview','conversation'].includes(t)) ttTab = t; }catch(e){}

// ── Live conversation ──
// loadTtState below is a one-shot read, repeated only when tt.lastEventAt
// changes on the parent lead. Anything that wrote the chat without bumping
// that field — and the nightly bulk sync, which writes many messages at once —
// left the pane showing a stale conversation until the lead was reopened.
// While a lead is on screen we subscribe to its state document instead, so the
// write itself is what updates the view, whatever produced it.
let ttWatch = null;   // { id, stop }
function watchTtState(l){
  const F = window.crmFirebase;
  if(!l || !isTtLead(l) || !F || !F.watchLeadTailorTalk){ stopTtWatch(); return; }
  if(ttWatch && ttWatch.id === l.id) return;   // already on this lead
  stopTtWatch();
  const id = l.id;
  const stop = F.watchLeadTailorTalk(id, (state, err) => {
    // A lead can be closed between the subscribe and the first callback.
    if(!ttWatch || ttWatch.id !== id) return;
    const cur = leads.find(x => x.id === id);
    ttStateCache.set(id, {
      at: cur && cur.tt ? cur.tt.lastEventAt : null,
      state: state || null,
      error: err ? (err.code === 'permission-denied' ? 'rules' : 'load') : null
    });
    if(currentDetailId === id && document.getElementById('dp').classList.contains('open')){
      renderTtSection(cur || l);
      renderTimeline(cur || l);
    }
  });
  ttWatch = { id, stop: typeof stop === 'function' ? stop : null };
}
function stopTtWatch(){
  if(ttWatch && ttWatch.stop){ try{ ttWatch.stop(); }catch(e){} }
  ttWatch = null;
}

async function loadTtState(l){
  if(!isTtLead(l) || !window.crmFirebase || !window.crmFirebase.getLeadTailorTalk) return;
  if(ttStateLoading.has(l.id)) return;
  ttStateLoading.add(l.id);
  const at = l.tt.lastEventAt || null;
  try{
    const state = await window.crmFirebase.getLeadTailorTalk(l.id);
    ttStateCache.set(l.id, { at, state: state || null, error: null });
  } catch(e){
    console.error('loadTtState failed:', e);
    ttStateCache.set(l.id, { at, state: null, error: e && e.code==='permission-denied' ? 'rules' : 'load' });
  } finally {
    ttStateLoading.delete(l.id);
    const cur = leads.find(x=>x.id===l.id);
    if(cur && currentDetailId===l.id && document.getElementById('dp').classList.contains('open')){ renderTtSection(cur); renderTimeline(cur); }
  }
}

function setTtTab(tab){
  ttTab = tab === 'conversation' ? 'conversation' : 'overview';
  try{ localStorage.setItem(TT_TAB_KEY, tab); }catch(e){}
  const l = leads.find(x=>x.id===currentDetailId);
  if(l) renderTtSection(l);
}

function wonStage(){
  return stages.find(s=>s.id==='closed_won') || stages.find(s=>/won/i.test(s.name||'')) || null;
}
function lostStage(){
  return stages.find(s=>s.id==='closed_lost') || stages.find(s=>/lost/i.test(s.name||'')) || null;
}
// A signal's suggested stage, found by the default id first and then by name, so a renamed or
// re-created pipeline still resolves ("Site Visit", "Negotiation", "Closed Lost").
const TT_STAGE_FINDERS = {
  site_visit:  () => stages.find(s=>s.id==='site_visit') || stages.find(s=>/visit/i.test(s.name||'')) || null,
  negotiation: () => stages.find(s=>s.id==='negotiation') || stages.find(s=>/negotiat/i.test(s.name||'')) || null,
  closed_lost: () => lostStage()
};
function moveTtLeadToStage(id, stageId){
  const l = leads.find(x=>x.id===id);
  const stage = stageById(stageId);
  if(!l || !stage) return;
  if(!confirm(`Move ${l.name} to "${stage.name}"?`)) return;
  changeStage(id, stage.id);
  showToast(`Moved to ${stage.name}`);
  renderTtSection(l);
}
// (moveTtLeadToWon lived here. It offered one click from TailorTalk's
// "converted" flag straight to the Won stage, and that flag turns out to mark
// a completed site visit rather than a sale. Won is reached through the stage
// picker, which is where a decision that bills a client belongs.)
// Clears everything open on the lead (signals, a new escalation, a message waiting for the team)
// in one logged step, for when reading it was the whole job.
const TT_ALERT_TITLES = { escalated:'New escalation', flagged:'New flag', waiting:'Message waiting for the team' };
// (markTtHandled lived here: a second, unreferenced copy of markHandledUi that
// wrote the identical "Handled: <x>" line. One action must have exactly one
// place that records it, or the history stops being trustworthy.)
function markTtDetailsSent(id){
  if(currentDetailId!==id) openDetail(id);
  setDetailsSent(true);
  const l = leads.find(x=>x.id===id);
  if(l){ refreshAll(); renderTtSection(l); }
  showToast('✓ Details marked as sent');
}

// The team edited a field TailorTalk used to keep current; this hands it back.
async function useTailorTalkValue(id, field){
  const l = leads.find(x=>x.id===id);
  if(!isTtLead(l) || !l.tt.values || !l.tt.values[field]) return;
  const value = l.tt.values[field];
  const label = TT_FIELD_LABELS[field];
  if(!confirm(`Change ${label} to "${value}" and let TailorTalk keep it up to date from now on?`)) return;
  try{
    await window.crmFirebase.releaseLeadField(id, field, value);
  } catch(e){
    showToast('Could not update — check your connection');
    return;
  }
  addHistory(l, 'field', `${escapeHtml(label)} changed from <b>${escapeHtml(l[field]||'—')}</b> to <b>${escapeHtml(value)}</b> — TailorTalk keeps it up to date again`);
  l[field] = value;
  l.fieldAt = { ...(l.fieldAt||{}), [field]: Date.now() };
  l.ttHold = { ...(l.ttHold||{}), [field]: false };
  l.updatedAt = Date.now();
  l.updatedBy = currentUserEmail || l.updatedBy || null;
  l.lastActionType = 'field';
  persistLead(l);
  refreshAll();
  if(currentDetailId===id){ renderDetailInfo(l); renderTtSection(l); renderHistory(l); }
  showToast(`✓ ${label} now follows TailorTalk`);
}

function ttStat(label, value, sub, cls){
  return `<div class="tt-stat${cls?' '+cls:''}"><div class="tt-stat-l">${label}</div><div class="tt-stat-v">${value}</div>${sub?`<div class="tt-stat-s">${sub}</div>`:''}</div>`;
}
function fmtWhen(ts){
  return new Date(ts).toLocaleString([], { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' });
}
function fmtClock(ts){ return new Date(ts).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' }); }
function fmtDay(ts){ return new Date(ts).toLocaleDateString([], { weekday:'short', day:'numeric', month:'short' }); }
function dayKeyOf(ts){ const d = new Date(ts); return `${d.getFullYear()}-${pad2(d.getMonth()+1)}-${pad2(d.getDate())}`; }
function relDay(ts){
  const today = dayKeyOf(Date.now()), y = dayKeyOf(Date.now() - 86400000), k = dayKeyOf(ts);
  if(k===today) return 'Today';
  if(k===y) return 'Yesterday';
  return timeAgo(new Date(ts).setHours(12,0,0,0));
}
function gapWords(ms){
  const h = Math.round(ms/3600000);
  if(h < 48) return `${h} hours`;
  return `${Math.round(ms/86400000)} days`;
}
function prettyKey(k){
  return String(k).replace(/_/g,' ').replace(/\b\w/g, c=>c.toUpperCase());
}

// ── Chat days: one entry per day, from the stored conversation plus TailorTalk's history ──
// Nothing here is stored — it is recomputed from what the lead page already loaded, so it
// cannot drift from the conversation and costs no writes. The Timeline draws it (ttDayItems).
function ttActivityDays(l, st){
  const days = new Map();
  const dayFor = ts => {
    const k = dayKeyOf(ts);
    if(!days.has(k)) days.set(k, { key:k, first:ts, last:ts, lead:0, ai:0, team:0, followups:0, left:[], cameBackAfter:null, quote:null, events:[] });
    const d = days.get(k);
    d.first = Math.min(d.first, ts); d.last = Math.max(d.last, ts);
    return d;
  };
  let prev = null;
  ((st && st.chat) || []).forEach(m => {
    if(!m.at) return;
    const d = dayFor(m.at);
    if(isNoReplyMarker(m)){ d.left.push(m.at); return; }
    if(m.role==='user'){
      if(!d.lead && prev && m.at - prev.at > TT_RETURN_GAP_MS) d.cameBackAfter = m.at - prev.at;
      d.lead++;
      const said = m.meta && m.meta.type === 'reply' && m.meta.user_message ? m.meta.user_message : m.content;
      if(!d.quote && said) d.quote = said;
    } else if(m.role==='human_agent'){
      d.team++;
    } else {
      d.ai++;
      if(prev && prev.role!=='user' && m.at - prev.at > TT_FOLLOWUP_GAP_MS) d.followups++;
    }
    prev = m;
  });
  (l.history || []).filter(h => h.by==='TailorTalk' && h.at).forEach(h => dayFor(h.at).events.push(h));
  Object.entries((l.tt && l.tt.signals) || {}).forEach(([key, s]) => { if(s && s.at) dayFor(s.at).events.push({ at:s.at, signal:key, quote:ttSignalQuote(key, s) }); });
  return Array.from(days.values()).sort((a,b) => b.first - a.first);
}

function ttOverviewHtml(l, st){
  const t = l.tt;
  const cards = TT_PROFILE.filter(([k]) => st.profile && st.profile[k] && !(k==='flag_details' && t.flagged))
    .map(([k, label]) => `<div class="tt-card"><div class="tt-stat-l">${label}</div><div class="tt-card-v">${escapeHtml(st.profile[k])}</div></div>`);
  Object.entries(st.extra || {}).forEach(([k, v]) => {
    cards.push(`<div class="tt-card"><div class="tt-stat-l">${escapeHtml(prettyKey(k))}</div><div class="tt-card-v">${escapeHtml(String(v))}</div></div>`);
  });
  let html = cards.length ? `<div class="tt-profile">${cards.join('')}</div>` : '<div class="empty-mini">TailorTalk hasn\'t written a profile for this lead yet.</div>';
  const bookings = (st.bookings || []).slice().sort((a,b)=>(b.start||0)-(a.start||0));
  if(bookings.length){
    html += `<div class="tt-sub">Bookings</div><div class="tt-list">${bookings.map(b => `
      <div class="tt-item"><span><b>${escapeHtml(b.summary || 'Booking')}</b>${b.minutes?` · ${b.minutes} min`:''}${b.link?` · <a href="${escapeHtml(b.link)}" target="_blank" rel="noopener">Meeting link</a>`:''}</span><span class="tt-when">${b.start?fmtWhen(b.start):'—'}</span></div>`).join('')}</div>`;
  }
  const payments = (st.payments || []).slice().sort((a,b)=>(b.at||0)-(a.at||0));
  if(payments.length){
    html += `<div class="tt-sub">Payments</div><div class="tt-list">${payments.map(p => `
      <div class="tt-item"><span><b>${p.amount!=null ? (p.currency==='INR'?'₹':escapeHtml(p.currency)+' ')+Number(p.amount).toLocaleString('en-IN') : 'Payment'}</b> · ${escapeHtml(p.id)}</span><span class="tt-when">${p.at?fmtWhen(p.at):'—'}</span></div>`).join('')}</div>`;
  }
  return html;
}

// ═══════ WHAT IS ACTUALLY IN A MESSAGE ═══════
//
// This used to print `m.content`, falling back to "[image]" or "[audio]" —
// so a voice note the client left showed as the word audio, a brochure they
// sent showed as "[object Object]", and a pinned location showed as nothing
// useful. That is the reason to go and open TailorTalk: not to reply, but to
// SEE what was sent.
//
// All of it is already synced and sitting in the message. The media lives on
// public Google storage URLs (checked: an ogg voice note and a 2.2MB PDF both
// serve 200), TailorTalk transcribes voice notes, and a shared location
// arrives as real coordinates. Rendering what we hold is the difference
// between a summary of the chat and the chat.
const TT_SAFE_URL = u => /^https:\/\/[\w.-]+\//.test(String(u || '')) ? String(u) : '';

function ttMsgBody(m){
  const meta = m.meta || {};
  const type = meta.type || '';
  const url = TT_SAFE_URL(meta.url);
  const say = t => escapeHtml(String(t == null ? '' : t));

  if(type === 'audio'){
    // The transcription is the point — an agent scanning the chat needs to
    // read it, not play it. The player is there for tone and for the words
    // the transcriber got wrong, which with Tamil it often does.
    return (meta.transcription ? `<div class="tt-m-tr">${say(meta.transcription)}</div>` : '<i>Voice note</i>')
      + (url ? `<audio class="tt-m-audio" controls preload="none" src="${escapeHtml(url)}"></audio>` : '');
  }
  if(type === 'image'){
    // Media on their storage can expire or be pulled. A broken-image icon
    // tells an agent nothing; this falls back to a line that says so, and
    // the link still opens if the file is merely slow.
    return (url ? `<a class="tt-m-imgwrap" href="${escapeHtml(url)}" target="_blank" rel="noopener"><img class="tt-m-img" src="${escapeHtml(url)}" alt="Photo sent in the chat" loading="lazy" onerror="this.closest('.tt-m-imgwrap').classList.add('gone');this.remove();"><span class="tt-m-imggone">Photo — no longer on TailorTalk’s storage</span></a>` : '<i>Photo</i>')
      + (m.content && !/^\s*<|object Object/.test(m.content) ? `<div>${say(m.content)}</div>` : '');
  }
  if(type === 'video'){
    return url ? `<video class="tt-m-vid" controls preload="none" src="${escapeHtml(url)}"></video>` : '<i>Video</i>';
  }
  if(type === 'document'){
    // content is literally "[object Object]" on these — the filename is the
    // only readable thing TailorTalk gives us, and it is usually the property
    // code, which is exactly what an agent is looking for.
    const name = meta.filename || 'Document';
    return url
      ? `<a class="tt-m-file" href="${escapeHtml(url)}" target="_blank" rel="noopener">\u{1F4CE} ${say(name)}</a>`
      : `<i>\u{1F4CE} ${say(name)}</i>`;
  }
  if(type === 'location' && meta.latitude != null && meta.longitude != null){
    const q = `${meta.latitude},${meta.longitude}`;
    return `<a class="tt-m-loc" href="https://www.google.com/maps?q=${encodeURIComponent(q)}" target="_blank" rel="noopener">\u{1F4CD} Location they shared</a>`
      + `<div class="tt-m-sub">${say(q)}</div>`;
  }
  if(type === 'template'){
    // Which template went out, and what was filled into it — otherwise the
    // agent sees a message they did not write and cannot tell what it said.
    const params = meta.template_params && typeof meta.template_params === 'object'
      ? Object.entries(meta.template_params).filter(([, v]) => v && v !== '-').map(([k, v]) => `${k}: ${v}`).join(' \u00b7 ')
      : '';
    return `<div class="tt-m-tpl">Template sent \u2014 <b>${say(meta.template_name || 'unnamed')}</b></div>`
      + (params ? `<div class="tt-m-sub">${say(params)}</div>` : '');
  }

  // A WhatsApp reply to an earlier message, as every chat app shows it: what they replied to, quoted
  // small on top (meta.text), and what they wrote (meta.user_message) as the message. TailorTalk's
  // content runs the two together — "<the message replied to>:\n<the reply>" — so it is not used.
  const isReply = type === 'reply' && String(meta.user_message || '').trim();
  const q = isReply ? String(meta.text || '').trim() : '';
  const q1 = q.replace(/\s+/g, ' ');
  const quoted = q ? `<div class="tt-m-quote" title="${escapeHtml(q)}"><div class="tt-m-qt">${say(q1.length > 220 ? q1.slice(0, 219).trimEnd() + '…' : q1)}</div></div>` : '';
  const text = isReply ? meta.user_message : (m.content || meta.text || meta.message || '');
  // Some content arrives as TailorTalk's own angle-bracket narration
  // ("<User shared a video: video.mp4>"); when a typed type has already been
  // rendered above we never reach here, so what is left is worth showing.
  return quoted + say(text) || quoted + (type ? `<i>${say(type)}</i>` : '');
}

function ttConversationHtml(l, st){
  const chat = st.chat || [];
  if(!chat.length) return '<div class="empty-mini">No messages stored yet.</div>';
  const expanded = ttChatExpanded.has(l.id);
  const shown = expanded ? chat : chat.slice(-TT_CHAT_PAGE);
  const hiddenCount = chat.length - shown.length;
  const who = m => m.role==='user' ? escapeHtml(l.name || 'Lead') : m.role==='assistant' ? 'AI agent' : ('Team' + (m.email ? ' · '+escapeHtml(m.email.split('@')[0]) : ''));
  let lastDay = null;
  const body = shown.map(m => {
    let sep = '';
    const k = m.at ? dayKeyOf(m.at) : null;
    if(k && k!==lastDay){ sep = `<div class="tt-chat-day"><span>${fmtDay(m.at)}</span></div>`; lastDay = k; }
    if(isNoReplyMarker(m)) return `${sep}<div class="tt-chat-sys">AI didn’t reply — left for the team${m.at?' · '+fmtClock(m.at):''}</div>`;
    const cls = m.role==='user' ? 'user' : m.role==='assistant' ? 'assistant' : 'team';
    return `${sep}<div class="tt-msg ${cls}"><div class="tt-msg-meta">${who(m)}${m.at?' · '+fmtClock(m.at):''}</div><div class="tt-msg-text">${ttMsgBody(m)}</div></div>`;
  }).join('');
  const more = hiddenCount > 0
    ? `<button type="button" class="tt-btn tt-chat-more" onclick="ttChatExpanded.add('${l.id}');renderTtSection(leads.find(x=>x.id==='${l.id}'))">Show ${hiddenCount} earlier message${hiddenCount===1?'':'s'}</button>`
    : (st.chatTruncated ? '<div class="tt-foot tt-chat-more">Older messages were too long to keep.</div>' : '');
  return `<div class="tt-chat" id="dpTtChatScroll">${more}${body}</div>
    <div class="tt-foot">Reply from TailorTalk’s inbox — your reply appears here with TailorTalk’s next update.</div>`;
}

// ═══════ CONVERSATION PANE ═══════
// On a wide screen the chat belongs BESIDE the lead, not buried under a tab:
// reading what was said while editing the record is the whole job. Below
// DP_SPLIT_MIN there is no room for two columns, so it becomes a sheet that
// takes the screen instead — a toggle, not a squeeze.
const DP_SPLIT_MIN = 1100;
const DP_SIDE_KEY = 'crmDpSideW';
const DP_PANE_KEY = 'crmConvPane';
let convPaneOpen = true;       // wide-screen preference, remembered
let convSheetOpen = false;     // narrow-screen, this viewing only
try{ convPaneOpen = localStorage.getItem(DP_PANE_KEY) !== 'off'; }catch(e){}

function dpIsWide(){ return window.innerWidth >= DP_SPLIT_MIN; }
function conversationPaneActive(){
  const l = currentDetailId ? leads.find(x => x.id === currentDetailId) : null;
  if(!l || !isTtLead(l)) return false;
  return dpIsWide() ? convPaneOpen : convSheetOpen;
}
function toggleConversationPane(){
  if(dpIsWide()){
    convPaneOpen = !convPaneOpen;
    try{ localStorage.setItem(DP_PANE_KEY, convPaneOpen ? 'on' : 'off'); }catch(e){}
  } else {
    convSheetOpen = !convSheetOpen;
  }
  syncConversationPane();
  // Re-render so the inline tab set picks the conversation back up when the
  // pane gives it away, and drops it when the pane takes it.
  const l = currentDetailId ? leads.find(x => x.id === currentDetailId) : null;
  if(l) renderTtSection(l);
}
// The header's "⋯": Edit, Message team, TailorTalk and Delete, at every width. A popover opens and
// closes itself; this is for code that must (a new lead, an item picked).
function toggleDpMore(force){
  const m = document.getElementById('dpMenu');
  if(!m || !m.togglePopover) return;
  const open = m.matches(':popover-open');
  if((typeof force === 'boolean' ? force : !open) !== open) m.togglePopover();
}
{
  const m = document.getElementById('dpMenu'), btn = document.getElementById('dpMoreBtn');
  // Before it opens, so it is never painted anywhere else: under its button, right edges in line.
  if(m && btn) m.addEventListener('beforetoggle', e => {
    const open = e.newState === 'open';
    btn.setAttribute('aria-expanded', String(open));
    if(!open) return;
    const b = btn.getBoundingClientRect();
    m.style.top = (b.bottom + 6) + 'px';
    m.style.right = Math.max(8, document.documentElement.clientWidth - b.right) + 'px';
  });
}
// ── One column, two or three ──
// What is done (visit, note, details) on the left; what is read (where it stands, matches, timeline)
// beside it. The sections are MOVED rather than placed by CSS, so the Tab order is always the order on
// screen and no column leaves a hole beside a longer one. By the lead's own width: the side menu and
// the conversation take room that the screen's width knows nothing about.
const LEAD_COLUMNS = {
  1: [['dpVisitSec', 'note-sec', 'dpStandSec', 'dpTabs', 'dpInfoSec', 'dpCmpSec', 'dpMatchSec', 'dpTtSec', 'dpTimelineSec', 'dpRawSec']],
  2: [['dpVisitSec', 'note-sec', 'dpInfoSec', 'dpCmpSec'], ['dpStandSec', 'dpTabs', 'dpMatchSec', 'dpTtSec', 'dpTimelineSec', 'dpRawSec']],
  3: [['dpVisitSec', 'note-sec', 'dpInfoSec', 'dpCmpSec'], ['dpStandSec', 'dpTabs', 'dpTtSec', 'dpTimelineSec', 'dpRawSec'], ['dpMatchSec']]
};
function layoutLeadColumns(width){
  const box = document.getElementById('dpCols');
  if(!box || !width) return;
  const n = width >= 1440 ? 3 : width >= 860 ? 2 : 1;
  if(box.dataset.cols === String(n)) return;
  box.dataset.cols = n;
  const had = document.activeElement && box.contains(document.activeElement) ? document.activeElement : null;
  LEAD_COLUMNS[n].forEach((ids, c) => ids.forEach(id => {
    const sec = document.getElementById(id) || box.querySelector('.' + id);
    if(sec) box.children[c].append(sec);
  }));
  if(had && document.activeElement !== had) had.focus({ preventScroll:true });   // moving an element drops its focus
  renderLeadTabs();
}
// ── The long sections as tabs ──
// What is acted on is always on show; what is read (timeline, properties, TailorTalk — and on one
// column the details) takes turns. An ultrawide screen has room for all of it: no tabs. The tab a
// person last used is the one the next lead opens on, if that lead has it.
const LEAD_TABS = { timeline: ['dpTimelineSec', 'dpRawSec'], details: ['dpInfoSec', 'dpCmpSec'], match: ['dpMatchSec'], tt: ['dpTtSec'] };
const LEAD_TAB_KEY = 'crmLeadTab';
let leadTab = 'timeline';
try{ leadTab = LEAD_TABS[localStorage.getItem(LEAD_TAB_KEY)] ? localStorage.getItem(LEAD_TAB_KEY) : 'timeline'; }catch(e){}
function setLeadTab(key){
  if(!LEAD_TABS[key]) return;
  leadTab = key;
  try{ localStorage.setItem(LEAD_TAB_KEY, key); }catch(e){}
  renderLeadTabs();
}
function renderLeadTabs(){
  const bar = document.getElementById('dpTabs'), box = document.getElementById('dpCols');
  if(!bar || !box) return;
  const n = Number(box.dataset.cols) || 1;
  const usable = k => n < 3 && (k !== 'details' || n === 1) && !document.getElementById(LEAD_TABS[k][0]).hidden;
  const at = usable(leadTab) ? leadTab : 'timeline';
  bar.hidden = n === 3;
  Object.keys(LEAD_TABS).forEach(k => {
    const tab = document.getElementById('dpTab-' + k), on = k === at;
    tab.hidden = !usable(k);
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    const tabbed = n < 3 && (k !== 'details' || n === 1);
    LEAD_TABS[k].forEach((id, i) => {
      const sec = document.getElementById(id);
      if(!sec) return;
      sec.classList.toggle('tab-off', tabbed && !on);
      if(tabbed && !i){ sec.setAttribute('role', 'tabpanel'); sec.setAttribute('aria-labelledby', 'dpTab-' + k); }
      else { sec.removeAttribute('role'); sec.removeAttribute('aria-labelledby'); }
    });
  });
}
function setLeadTabCount(key, n){
  const b = document.querySelector('#dpTab-' + key + ' b');
  if(b){ b.hidden = !n; b.textContent = n || ''; }
}
// A section that appears or goes (no TailorTalk chat, a vendor with no matches) takes its tab with it.
['dpMatchSec', 'dpTtSec'].forEach(id => {
  const sec = document.getElementById(id);
  if(sec) new MutationObserver(renderLeadTabs).observe(sec, { attributes:true, attributeFilter:['hidden'] });
});
{
  const b = document.querySelector('#dp .dp-body');
  if(b && 'ResizeObserver' in window) new ResizeObserver(es => layoutLeadColumns(es[es.length - 1].contentRect.width)).observe(b);
}
// The client's name joins the header once their own card has scrolled away.
{
  const t = document.getElementById('dpName'), h = document.getElementById('dpHdrName');
  if(t && h && 'IntersectionObserver' in window) new IntersectionObserver(es => {
    h.classList.toggle('on', !es[es.length - 1].isIntersecting);
  }, { root: document.querySelector('#dp .dp-body') }).observe(t);
}
window.toggleDpMore = toggleDpMore;
function syncConversationPane(){
  const split = document.getElementById('dpSplit');
  const btn = document.getElementById('dpConvBtn');
  if(!split) return;
  const l = currentDetailId ? leads.find(x => x.id === currentDetailId) : null;
  const has = !!(l && isTtLead(l));
  if(btn){
    btn.hidden = !has;
    btn.setAttribute('aria-pressed', has && conversationPaneActive() ? 'true' : 'false');
  }
  const on = has && conversationPaneActive();
  split.classList.toggle('split', on && dpIsWide());
  split.classList.toggle('sheet', on && !dpIsWide());
  if(on) renderConversationPane(l);
  else { const b = document.getElementById('dpSideBody'); if(b) b.innerHTML = ''; }
}
function renderConversationPane(l){
  const box = document.getElementById('dpSideBody');
  if(!box) return;
  const cached = ttStateCache.get(l.id);
  const st = cached && cached.state;
  if(!cached) box.innerHTML = '<div class="empty-mini">Loading the conversation…</div>';
  else if(cached.error === 'rules') box.innerHTML = '<div class="empty-mini">The conversation can\'t be read — the Firestore rules need updating.</div>';
  else if(cached.error) box.innerHTML = '<div class="empty-mini">Couldn\'t load the conversation — check your connection.</div>';
  else if(!st) box.innerHTML = '<div class="empty-mini">No conversation yet — it arrives with the next update.</div>';
  else box.innerHTML = ttConversationHtml(l, st);
  renderConversationReply(l);
  scrollConversationToLatest(l);
}

// The reply bar. It does not send — see the note on ttChatUrl — so it says so
// and hands over in one click, carrying the lead id TailorTalk uses in its own
// URL. Every TailorTalk lead on this account has one, so it always works.
function renderConversationReply(l){
  const el = document.getElementById('dpSideReply');
  if(!el) return;
  const url = ttChatUrl(l);
  if(!url){ el.innerHTML = ''; return; }
  // The 24-hour window is WhatsApp's, and it governs TailorTalk too — worth
  // saying here, because it decides whether a free reply is even possible
  // once the agent gets there.
  const closed = l.tt && l.tt.lastMessageAt && (Date.now() - l.tt.lastMessageAt) > 24*3600000;
  el.innerHTML = `
    <a class="dp-reply-btn" href="${escapeHtml(url)}" target="${TT_TAB}" rel="noopener">↪ Reply in TailorTalk</a>
    <div class="dp-reply-note">${closed
      ? 'Opens in a tab, already on this chat. The 24-hour window has closed, so TailorTalk will need a template.'
      : 'Opens in a tab, already on this chat. TailorTalk does not allow its dashboard inside another page, so the reply is typed there.'}</div>`;
}

// In the side pane the pane itself scrolls; inline it is the chat box. Scroll
// whichever one actually has the overflow, or the newest message — the reason
// the panel is open — sits below the fold every time.
function scrollConversationToLatest(l){
  if(l && ttChatExpanded.has(l.id)) return;   // they went looking for history
  requestAnimationFrame(() => {
    const chat = document.getElementById('dpTtChatScroll');
    if(!chat) return;
    const pane = chat.closest('#dpSideBody');
    const sc = (pane && pane.scrollHeight > pane.clientHeight + 4) ? pane
             : (chat.scrollHeight > chat.clientHeight + 4) ? chat : null;
    if(sc) sc.scrollTop = sc.scrollHeight;
  });
}

// ── The draggable divider ──
function initDpResizer(){
  const rz = document.getElementById('dpResizer');
  const split = document.getElementById('dpSplit');
  if(!rz || !split || rz.dataset.wired) return;
  rz.dataset.wired = '1';

  let stored = null;
  try{ stored = parseFloat(localStorage.getItem(DP_SIDE_KEY)); }catch(e){}
  const apply = pct => {
    // Clamped so neither side can be dragged away to nothing.
    const v = Math.min(62, Math.max(22, pct));
    // The default third is a lot of empty chat on an ultrawide screen; a width they dragged is theirs.
    document.documentElement.style.setProperty('--dp-side-w', v === 34 ? 'min(34%, 640px)' : v + '%');
    rz.setAttribute('aria-valuenow', Math.round(v));
    try{ localStorage.setItem(DP_SIDE_KEY, String(v)); }catch(e){}
    return v;
  };
  apply(isFinite(stored) ? stored : 34);

  const pctFromX = x => {
    const r = split.getBoundingClientRect();
    return (1 - (x - r.left) / r.width) * 100;
  };
  const onMove = e => {
    const x = e.touches ? e.touches[0].clientX : e.clientX;
    apply(pctFromX(x));
  };
  const stop = () => {
    rz.classList.remove('dragging');
    document.body.classList.remove('dp-resizing');
    removeEventListener('mousemove', onMove);
    removeEventListener('touchmove', onMove);
    removeEventListener('mouseup', stop);
    removeEventListener('touchend', stop);
  };
  const start = e => {
    e.preventDefault();
    rz.classList.add('dragging');
    document.body.classList.add('dp-resizing');
    addEventListener('mousemove', onMove);
    addEventListener('touchmove', onMove, { passive:false });
    addEventListener('mouseup', stop);
    addEventListener('touchend', stop);
  };
  rz.addEventListener('mousedown', start);
  rz.addEventListener('touchstart', start, { passive:false });
  // A divider that can only be dragged is a divider a keyboard cannot move.
  rz.addEventListener('keydown', e => {
    const step = e.shiftKey ? 8 : 2;
    if(e.key === 'ArrowLeft'){ e.preventDefault(); apply(parseFloat(rz.getAttribute('aria-valuenow')) + step); }
    else if(e.key === 'ArrowRight'){ e.preventDefault(); apply(parseFloat(rz.getAttribute('aria-valuenow')) - step); }
    else if(e.key === 'Home'){ e.preventDefault(); apply(34); }
  });
  // Double-click restores the default split, the usual escape hatch from a
  // divider dragged somewhere unhelpful.
  rz.addEventListener('dblclick', () => apply(34));
}
// Crossing the breakpoint has to re-decide between split and sheet.
addEventListener('resize', () => { if(currentDetailId) syncConversationPane(); });

function renderTtSection(l){
  const sec = document.getElementById('dpTtSec');
  if(!sec) return;
  if(!isTtLead(l)){ sec.hidden = true; return; }
  sec.hidden = false;

  const t = l.tt;
  const cached = ttStateCache.get(l.id);
  const st = cached && cached.state;

  // What needs a person is listed once, in "Where this lead stands" above (renderStandSection).

  // 2. Fields the team took over, where TailorTalk has since heard something different.
  const says = TT_FOLLOW_FIELDS.filter(f => l.ttHold && l.ttHold[f] && t.values && t.values[f] && t.values[f] !== (l[f]||''))
    .map(f => `<div class="tt-says"><span>TailorTalk now says <b>${escapeHtml(TT_FIELD_LABELS[f].toLowerCase())}</b>: <b>${escapeHtml(t.values[f])}</b> · you have <b>${escapeHtml(l[f]||'—')}</b></span><button type="button" class="tt-btn" onclick="useTailorTalkValue('${l.id}','${f}')">Use TailorTalk's value</button></div>`)
    .join('');

  // 3. The lead at a glance.
  const stats = [];
  const s = TT_STATUS[t.status];
  stats.push(ttStat('Status', s ? `${s.icon} ${s.label}` : (t.status ? escapeHtml(ttStatusLabel(t.status)) : '—'), t.statusAt ? 'since '+timeAgo(t.statusAt) : ''));
  if(t.lastMessageAt){
    let windowNote = '';
    if(l.channel==='whatsapp' || t.integration==='whatsapp'){
      const left = t.lastMessageAt + TT_WINDOW_MS - Date.now();
      windowNote = left > 0 ? `Reply window open · ${relativeFollowUpText(Date.now()+left).replace(/^In /,'')} left` : 'Reply window closed — template needed';
    }
    stats.push(ttStat('Last message', timeAgo(t.lastMessageAt) + (t.lastSeen===false ? ' · <span class="tt-unread">unread</span>' : ''), windowNote));
  }
  stats.push(ttStat('AI', t.locked ? '🔒 Paused' : '🤖 Replying', t.followups ? `${t.followups} follow-up${t.followups===1?'':'s'} sent` : ''));
  const origin = ttSourceLabel(t.leadSource) || channelLabel(l.channel);
  const ad = t.adTitle ? (t.adUrl ? `<a href="${escapeHtml(t.adUrl)}" target="_blank" rel="noopener">${escapeHtml(t.adTitle)}</a>` : escapeHtml(t.adTitle)) : '';
  stats.push(ttStat('Came from', escapeHtml(origin || '—'), ad || (t.createdAt ? 'first message '+fmtDay(t.createdAt) : '')));
  if(t.converted){
    // "Converted" is TAILORTALK'S word, for TailorTalk's funnel, and it does
    // not mean a sale.
    //
    // Both leads carrying it on this account were marked converted minutes
    // after they turned up for a site visit — one on "I reached sir" — with no
    // booking and no payment recorded, and TailorTalk's OWN summary for both
    // still reading "Actively looking. Next step: feedback after site visit."
    //
    // This tile used to render a green "Converted - Yes" beside a "Move to
    // Won" button that asked "TailorTalk marked them as converted. Move this
    // lead to Won?" — which invites closing a deal that has not happened, on
    // a bot's funnel metric. Deals are billed per closed side in Finance, so
    // that is a wrong invoice waiting to be raised.
    //
    // The flag is still shown, because it is real and it is theirs. It is no
    // longer dressed up as our outcome, and the shortcut is gone: moving a
    // lead to Won goes through the stage picker like every other stage, where
    // it is a decision rather than a suggestion.
    stats.push(ttStat('Converted in TailorTalk', '✅ Yes',
      (t.convertedAt ? fmtWhen(t.convertedAt) + ' — ' : '')
      + 'their milestone, not a sale — on this account it has fired at the site visit. Read the chat before closing.',
      'note'));
  }
  if(t.escalated && !ttOpenAlerts(l).some(a=>a.key==='escalated')) stats.push(ttStat('Escalated', escapeHtml(t.escalatedTo || 'Yes'), t.escalatedAt ? fmtWhen(t.escalatedAt) : 'before it reached the CRM'));
  if(t.flagged && !ttOpenAlerts(l).some(a=>a.key==='flagged')) stats.push(ttStat('Flagged', escapeHtml(t.flagDetails || 'Yes')));
  if(t.owner) stats.push(ttStat('TailorTalk owner', escapeHtml(t.owner)));

  // 4. Overview · Conversation (the day-by-day summary is in the Timeline).
  // While the side pane owns the conversation, showing it here as well would
  // put the same chat on screen twice.
  const paneHasChat = conversationPaneActive();
  const tab2 = paneHasChat ? 'overview' : ttTab;
  let panel;
  if(!cached) panel = '<div class="empty-mini">Loading TailorTalk details…</div>';
  else if(cached.error==='rules') panel = '<div class="empty-mini">TailorTalk details can\'t be read — the Firestore rules need updating.</div>';
  else if(cached.error) panel = '<div class="empty-mini">Couldn\'t load TailorTalk details — check your connection.</div>';
  else if(!st) panel = '<div class="empty-mini">No TailorTalk details yet — they arrive with the next update.</div>';
  else panel = tab2==='conversation' ? ttConversationHtml(l, st) : ttOverviewHtml(l, st);

  const msgCount = st && st.chat ? st.chat.filter(m => !isNoReplyMarker(m)).length : null;
  const tab = (key, label, n) => `<button type="button" role="tab" class="tt-tab${tab2===key?' at':''}" aria-selected="${tab2===key}" onclick="setTtTab('${key}')">${label}${n!=null?`<span class="tt-tab-n">${n}</span>`:''}</button>`;
  const tabs = paneHasChat
    ? `<div class="tt-tabs" role="tablist">${tab('overview','Overview')}</div>`
    : `<div class="tt-tabs" role="tablist">${tab('overview','Overview')}${tab('conversation','Conversation', msgCount)}</div>`;

  document.getElementById('dpTt').innerHTML = `
    ${says}
    <div class="tt-strip">${stats.join('')}</div>
    ${tabs}
    <div class="tt-panel" role="tabpanel">${panel}</div>
    <div class="tt-foot">Last change from TailorTalk ${timeAgo(t.syncedAt || t.lastEventAt)}</div>`;
  if(tab2==='conversation') scrollConversationToLatest(l);
  // Data arrives async, so the pane is refreshed from the same place the
  // inline section is — never left showing "Loading…" after the chat lands.
  if(paneHasChat) renderConversationPane(l);
}

// ═══════ MY OWN BOOKINGS ═══════
//
// The signed-in person's 3 PIN bookings for the week ahead, fetched once and
// shared by the alerts bell and the Daily task screen. Both want the same
// question answered — what have I got on, and what have I not answered
// — and asking Google twice for it would be twice the wait for one list.
//
// Only this person's calendar, and only what the CRM booked: a meeting to
// answer, a visit to turn up to. Everything else in their diary is theirs.
let myEvents = [];
let myEventsAll = [];   // everything in my own diary, not only what the CRM booked
let myEventsAt = 0;
let myEventsLoading = false;
const MY_EVENTS_TTL = 120000;

function loadMyEvents(force){
  if(myEventsLoading) return;
  if(!force && Date.now() - myEventsAt < MY_EVENTS_TTL) return;
  if(!currentUserEmail || !window.crmAuth || !window.crmAuth.getIdToken) return;
  myEventsLoading = true;
  const from = Date.now() - 12 * 3600000;
  // A month ahead, because Daily task can be set to look that far. The server
  // refuses anything over 31 days, so this is exactly it: 32 made EVERY call fail.
  const to = from + 31 * 86400000;   // the most the server allows
  window.crmAuth.getIdToken().then(token => fetch('/api/tailortalk?action=calendar', {
    method:'POST', headers:{ 'Content-Type':'application/json', 'Authorization':'Bearer '+token },
    body: JSON.stringify({ op:'day', from: from, to: to, people: [currentUserEmail] })
  })).then(r => r.json()).then(d => {
    myEventsLoading = false;
    myEventsAt = Date.now();
    const mine = (d && d.ok && (d.people || [])[0]) || null;
    // A meeting or a visit the CRM made. Anything else is not ours to show.
    myEventsAll = mine ? (mine.events || []) : [];
    myEvents = myEventsAll.filter(e => e.meetingId || e.leadId);
    try{ if(window.PinCalendar) window.PinCalendar.myEventsChanged(); }catch(e){}
    try{ renderBell(); }catch(e){}
    if(currentView === 'today' && window.renderTodayView) window.renderTodayView();
  }).catch(() => {
    myEventsLoading = false;
    // A calendar that will not load must not empty the screen: the leads half
    // of Daily task is unaffected and still worth showing.
    myEventsAt = Date.now();
  });
}
window.getMyEvents = () => myEvents;
window.getMyEventsAll = () => myEventsAll;
window.refreshMyEvents = loadMyEvents;

/** My answer on one of them, from the attendee list. */
function myReply(e){
  const me = String(currentUserEmail || '').toLowerCase();
  const a = (e.attendees || []).find(x => String(x.email).toLowerCase() === me);
  return a ? (a.status || 'needsAction') : null;
}
window.myEventReply = myReply;

/** Bookings I have been invited to and not answered. */
// A real appointment in my diary, whoever made it: not a day off, a working-
// location marker or an all-day banner.
const realEvent = e => e.start && !e.allDay && e.status !== 'cancelled' && !e.away && !e.whereWorking
  && (!e.kind || e.kind === 'default');
function unansweredEvents(){
  const now = Date.now();
  // Invitations made in Google itself count as much as the CRM's own: somebody
  // is waiting on the answer either way.
  return myEventsAll.filter(realEvent).filter(e => e.start && Date.parse(e.start) > now && myReply(e) === 'needsAction');
}
/** What I have on today, minus anything I have turned down. */
function eventsToday(){
  const start = new Date(); start.setHours(0,0,0,0);
  const end = start.getTime() + 86400000;
  return myEvents.filter(e => e.start && Date.parse(e.start) >= start.getTime() && Date.parse(e.start) < end
    && myReply(e) !== 'declined')
    .sort((a,b) => Date.parse(a.start) - Date.parse(b.start));
}
// Daily task wants the MEETINGS on their own. A site visit is already a row
// there, built from the lead, which carries the client and the seller that a
// calendar entry does not.
// Today's meetings, PLUS anything still waiting on an answer whenever it is.
// An invitation for next Thursday is a job for today: somebody booked a room
// and is waiting to hear, and it does not become your problem only on the
// morning it happens.
window.myMeetingsToday = (until) => {
  const start = new Date(); start.setHours(0,0,0,0);
  // Today by default; a later end widens it to the week or the month.
  const end = Math.max(start.getTime() + 86400000, (until || 0) + 1);
  const seen = new Set();
  return myEventsAll
    .filter(e => realEvent(e) && !e.leadId)
    .filter(e => {
      const t = Date.parse(e.start);
      const today = t >= start.getTime() && t < end;   // within the window
      const waiting = t > Date.now() && myReply(e) === 'needsAction';
      if(today && myReply(e) === 'declined') return false;   // you said no
      return today || waiting;
    })
    .filter(e => !seen.has(e.id) && seen.add(e.id))
    .sort((a,b) => Date.parse(a.start) - Date.parse(b.start))
  .map(e => ({ id: e.id, title: e.title, at: Date.parse(e.start),
    end: e.end ? Date.parse(e.end) : null, where: e.where || '', meet: e.meet || null,
    // What whoever called it wrote down: on a booking made off a lead that is
    // the client, their number and the office's notes.
    about: e.about || '',
    attendees: e.attendees || [], mine: myReply(e),
    // Not today, so the row has to say which day it is.
    today: (() => { const d = new Date(); d.setHours(0,0,0,0);
      return Date.parse(e.start) >= d.getTime() && Date.parse(e.start) < d.getTime() + 86400000; })() }));
};

// Answering from anywhere that is not the calendar — the Daily task screen,
// for now. The same act on the same Google event, so the two cannot disagree.
window.answerMeeting = function(id, response, reason){
  return window.crmAuth.getIdToken().then(token => fetch('/api/tailortalk?action=calendar', {
    method:'POST', headers:{ 'Content-Type':'application/json', 'Authorization':'Bearer '+token },
    body: JSON.stringify({ op:'answer', eventId: id, response: response, reason: reason || '' })
  })).then(r => r.json()).then(d => {
    if(!d || !d.ok){ showToast((d && d.error) || 'Could not send your answer'); return false; }
    // Patch the copy in hand so the screen changes now rather than in two
    // minutes when the cache next expires.
    const me = String(currentUserEmail || '').toLowerCase();
    const ev = myEvents.find(e => e.id === id);
    if(ev) ev.attendees = (d.replies || []).length ? d.replies
      : (ev.attendees || []).map(a => String(a.email).toLowerCase() === me ? { ...a, status: response } : a);
    try{ renderBell(); }catch(e){}
    if(currentView === 'today' && window.renderTodayView) window.renderTodayView();
    showToast(response === 'accepted' ? '✓ You are coming — everyone has been told'
      : 'Everyone has been told you cannot make it');
    return true;
  }).catch(() => { showToast('Could not reach the calendar service'); return false; });
};

// ═══════ ALERTS ═══════
//
// Everything that needs a person, gathered from every lead instead of found by
// scrolling the board. Nothing new is stored: it is the same computeAttention()
// the board, the action queue and the daily digest all read from, so the bell
// can never claim something the lead itself denies.
//
// The count is what is OPEN. Any team action on a lead moves updatedAt, which
// closes its reasons, so the number comes down as work is done — a badge that
// only ever grows is one people stop looking at.
const ALERT_SEV = { high: 0, medium: 1, low: 2 };
// `info` = the lines that are only to know (an opt-out, "not this one"): listed under their own
// heading, never counted — the badge is what needs a person, and nothing else.
function alertItems(info){
  const out = [];
  for(const l of leads){
    if(isBusinessLead(l)) continue;
    for(const a of attentionFor(l)){
      if(a.key === 'ai_suggestion') continue;
      if(ALERT_SEV[a.severity] > 1) continue;   // low noise stays on the lead
      if(!!a.info !== !!info) continue;
      out.push({ lead: l, a });
    }
  }
  out.sort((x, y) => (ALERT_SEV[x.a.severity] - ALERT_SEV[y.a.severity]) || ((y.a.at || 0) - (x.a.at || 0)));
  return out;
}
// Two of them: the header's, and the lead panel's — the panel is a
// full-screen sheet over the header, so without its own copy the alerts
// disappear for as long as somebody is reading a lead. One list, drawn twice.
const BELLS = [
  { btn: 'bellBtn', count: 'bellCount', menu: 'bellMenu' },
  { btn: 'dpBellBtn', count: 'dpBellCount', menu: 'dpBellMenu' }
];
function renderBell(){
  BELLS.forEach(renderOneBell);
}
function renderOneBell(ids){
  const btn = document.getElementById(ids.btn);
  const count = document.getElementById(ids.count);
  if(!btn || !count) return;
  const items = alertItems();
  const waiting = unansweredEvents();
  const total = items.length + waiting.length;
  // An unanswered invitation is urgent in the way that matters here: somebody
  // is waiting to find out whether you are coming.
  const urgent = items.some(x => x.a.severity === 'high') || waiting.length > 0;
  count.hidden = total === 0;
  count.textContent = total > 99 ? '99+' : String(total);
  count.className = 'bell-count' + (urgent ? ' urgent' : '');
  btn.setAttribute('aria-label', total ? `Alerts — ${total} waiting` : 'Alerts — nothing waiting');
  const menu = document.getElementById(ids.menu);
  if(menu && menu.classList.contains('open')) renderAlertMenu(ids.menu);
}
// Grouped, because the three things in here are dealt with in three different
// places: an invitation is answered in the calendar, a lead is worked on the
// lead, and "what have I got on today" is not a job at all — it is a
// reminder, which is why it is not at the top.
function bellGroup(title, rows, more){
  if(!rows.length) return '';
  return `<div class="bell-grp"><div class="bell-head">${escapeHtml(title)}</div>${rows.join('')}${more || ''}</div>`;
}
function fmtEventTime(e){
  return e.allDay ? 'all day'
    : new Date(Date.parse(e.start)).toLocaleTimeString([], { hour:'numeric', minute:'2-digit' });
}
function renderAlertMenu(which){
  const menu = document.getElementById(which || 'bellMenu');
  if(!menu) return;

  const waiting = unansweredEvents();
  const today = eventsToday();
  const items = alertItems();

  const askRows = waiting.slice(0, 6).map(e => `<button type="button" class="bell-item high" onclick="openBellEvent('${escapeHtml(e.id)}')">
      <span class="bell-item-t">${escapeHtml(e.title)}</span>
      <span class="bell-item-w">${escapeHtml(new Date(Date.parse(e.start)).toLocaleDateString([], { weekday:'short', day:'numeric', month:'short' }))} · ${escapeHtml(fmtEventTime(e))} · you have not answered</span>
    </button>`);
  const todayRows = today.slice(0, 6).map(e => `<button type="button" class="bell-item" onclick="openBellEvent('${escapeHtml(e.id)}')">
      <span class="bell-item-t">${escapeHtml(e.title)}</span>
      <span class="bell-item-w">${escapeHtml(fmtEventTime(e))}${e.where ? ' · ' + escapeHtml(e.where) : ''}</span>
    </button>`);
  const leadRow = ({ lead: l, a }) => `<button type="button" class="bell-item ${a.info ? 'info' : a.severity}" onclick="openAlert('${l.id}')">
      <span class="bell-item-t">${escapeHtml(a.label)}</span>
      <span class="bell-item-w">${escapeHtml(l.name || 'Lead')}${a.detail ? ' · ' + escapeHtml(a.detail) : ''}</span>
    </button>`;
  const leadRows = items.slice(0, 8).map(leadRow);
  const known = alertItems(true);
  const knowRows = known.slice(0, 4).map(leadRow);

  const html = bellGroup(waiting.length === 1 ? '1 invitation to answer' : waiting.length + ' invitations to answer', askRows)
    + bellGroup(today.length === 1 ? '1 on today' : today.length + ' on today', todayRows)
    + bellGroup(items.length === 1 ? '1 lead needs a person' : items.length + ' leads need a person', leadRows,
        items.length > leadRows.length ? `<button type="button" class="bell-more" onclick="showAllAlerts()">See all ${items.length} on the board</button>` : '')
    + bellGroup('Good to know', knowRows);

  menu.innerHTML = html || '<div class="bell-empty">Nothing needs you right now.</div>';
}
// An invitation is answered where invitations are answered.
function openBellEvent(id){
  closeAlerts();
  toggleView('calendar');
  setTimeout(() => { if(window.PinCalendar) window.PinCalendar.openEvent(id); }, 350);
}
function toggleAlerts(e, where){
  if(e) e.stopPropagation();
  const ids = where === 'dp' ? BELLS[1] : BELLS[0];
  const menu = document.getElementById(ids.menu);
  const btn = document.getElementById(ids.btn);
  if(!menu) return;
  // Only ever one open, so pressing the other one swaps rather than leaving
  // two identical menus hanging off the same screen.
  closeAlerts();
  const open = menu.classList.toggle('open');
  if(btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
  if(open){
    renderAlertMenu(ids.menu);
    // The lead panel's header carries a backdrop-filter, which creates a
    // stacking context nothing inside it can paint out of — so the menu opened
    // UNDER the conversation pane beside it, whatever z-index it was given.
    // Moved to the body and positioned by hand, it is out of that context
    // entirely and cannot be covered by a sibling of the header.
    if(where === 'dp' && btn){
      if(menu.parentElement !== document.body) document.body.appendChild(menu);
      const r = btn.getBoundingClientRect();
      menu.style.position = 'fixed';
      menu.style.top = Math.round(r.bottom + 7) + 'px';
      menu.style.left = 'auto';
      menu.style.right = Math.round(window.innerWidth - r.right) + 'px';
      // The button sits on the LEFT of this header, and a 358px menu hung off
      // its right edge starts somewhere past the left edge of a phone. Measure
      // it and pull it back inside, keeping a gutter.
      const m = menu.getBoundingClientRect();
      if(m.left < 12){
        menu.style.right = 'auto';
        menu.style.left = '12px';
      }
    } else {
      // The header's bell sits mid-header on a phone, so the menu hung off its right edge started
      // past the left edge of the screen. Pulled back inside, keeping the same gutter.
      menu.style.right = '';
      const m = menu.getBoundingClientRect();
      if(m.left < 12) menu.style.right = Math.round(m.left - 12) + 'px';
    }
  }
}
function closeAlerts(){
  BELLS.forEach(ids => {
    const menu = document.getElementById(ids.menu);
    const btn = document.getElementById(ids.btn);
    if(menu) menu.classList.remove('open');
    if(btn) btn.setAttribute('aria-expanded', 'false');
  });
}
function openAlert(id){
  closeAlerts();
  openDetail(id);
}
function showAllAlerts(){
  closeAlerts();
  // The board already has a view for this; the bell should hand over to it
  // rather than grow into a second, slightly different one.
  // Set, not toggled, and with the focus key the board actually has ('action') — 'needs' matched
  // nothing, so this showed every lead.
  leadFilter = { ...leadFilter, focus: 'action' };
  saveLeadFilter(); renderLeadFilterBar();
  toggleView('kanban');
}

// ═══════ NAV: view switching, more menu ═══════
//
// Which view is showing is the rail's job to display — the four buttons and
// the Board/List dropdown that used to live in the header are entries in it
// now. toggleView only has to show the right pane and tell the rail.
const CRM_VIEWS = ['today', 'tasks', 'kanban', 'list', 'followups', 'dashboard', 'calendar', 'campaigns', 'metaLeads'];
// WhatsApp Campaigns is one pane (#campaignsView) with four screens, each its own rail entry.
const isCampaignView = v => v === 'campaigns' || /^cmp-/.test(String(v || ''));
// So is Meta Ads Leads (#metaLeadsView, crm-assets/metaLeads.js).
const isMetaLeadsView = v => v === 'meta-leads' || /^ml-/.test(String(v || ''));
function toggleView(view){
  currentView = view;
  if(view==='kanban' || view==='list') lastBrowseView = view;
  updateNavState();
  // The board-wide sort control belongs to the board, so the filter bar has
  // to be redrawn when the view changes. applyFilters() below does not touch
  // it, and the dashboard and Today paths do not reach applyFilters at all.
  try{ renderBoardSortCtl(); }catch(e){}
  CRM_VIEWS.forEach(v=>{
    const el = document.getElementById(v==='kanban' ? 'kanbanView' : v+'View');
    if(el) el.style.display = (v==='campaigns' ? isCampaignView(view) : v==='metaLeads' ? isMetaLeadsView(view) : view===v) ? '' : 'none';
  });
  if(isCampaignView(view)){ if(window.renderCampaignsView) window.renderCampaignsView(view); }
  else if(isMetaLeadsView(view)){ if(window.renderMetaLeadsView) window.renderMetaLeadsView(view); }
  // Leaving Meta Ads Leads (its own addresses, /ads…): the address is the CRM's again.
  if(!isMetaLeadsView(view) && window.metaLeadsPathView && window.metaLeadsPathView(location.pathname)){
    try{ history.pushState(null, '', '/crm.html'); }catch(e){}
    document.title = 'CRM — 3 PIN Realty';
  }
  else if(view==='dashboard'){ if(window.renderDashboardView) window.renderDashboardView(); }
  else if(view==='today'){ try{ loadMyEvents(false); }catch(e){} if(window.renderTodayView) window.renderTodayView(); }
  else if(view==='calendar'){ if(window.renderCalendarView) window.renderCalendarView(); }
  else if(view==='tasks'){ if(window.renderTasksView) window.renderTasksView(); }
  else applyFilters();
}
function updateNavState(){
  if(window.AppNav) window.AppNav.setActive(currentView);
  // Search and the filter chips act on a list of leads. Daily task is a list
  // of today and the calendar is a list of hours, so they have nothing to act
  // on there and only get in the way.
  // Analytics counts every lead, so the search and filters (which it ignores) go too — they said
  // "Showing 0 of 60 · TailorTalk only" over a chart of all 60.
  const isLeadList = currentView !== 'today' && currentView !== 'calendar' && currentView !== 'dashboard' && currentView !== 'tasks' && !isCampaignView(currentView) && !isMetaLeadsView(currentView);
  document.querySelector('.srch-wrap').style.display = isLeadList ? '' : 'none';
  document.querySelector('.lf-row').style.display = isLeadList ? '' : 'none';
  // The Filters panel and its "Showing N of M" line sit outside the chip row: they follow it.
  const panel = document.getElementById('leadFilterPanel'), active = document.getElementById('leadFilterActive');
  if(!isLeadList){
    if(typeof filterPanelOpen !== 'undefined' && filterPanelOpen){ filterPanelOpen = false; try{ renderLeadFilterBar(); }catch(e){} }
    if(panel) panel.hidden = true;
    if(active) active.style.display = 'none';
  } else if(active) active.style.display = '';
}
// A trigger that claims aria-expanded="false" while its menu is open is worse
// than one that says nothing, so every path that opens or closes a menu ends
// here rather than each setting the attribute itself.
function syncDropdownAria(){
  const dd = document.getElementById('moreDd');
  const btn = dd && dd.querySelector('.menu-btn');
  if(btn) btn.setAttribute('aria-expanded', dd.classList.contains('open') ? 'true' : 'false');
}
function toggleMoreMenu(e){
  if(e) e.stopPropagation();
  document.getElementById('moreDd').classList.toggle('open');
  syncDropdownAria();
}
function closeMoreMenu(){
  document.getElementById('moreDd').classList.remove('open');
  syncDropdownAria();
}
document.addEventListener('click', ()=>{ closeMoreMenu(); closePropertyPop(); closeAlerts(); });

// ═══════ HELPERS ═══════
function stageById(id){ return stages.find(s=>s.id===id); }
function nextStageId(id){
  const idx = stages.findIndex(s=>s.id===id);
  if(idx===-1 || idx===stages.length-1) return null;
  return stages[idx+1].id;
}
function timeAgo(ts){
  if(!ts) return '—';
  const diff = Date.now()-ts;
  const mins = Math.floor(diff/60000);
  if(mins<1) return 'just now';
  if(mins<60) return mins+'m ago';
  const hrs = Math.floor(mins/60);
  if(hrs<24) return hrs+'h ago';
  const days = Math.floor(hrs/24);
  return days+'d ago';
}
function pad2(n){ return String(n).padStart(2,'0'); }
function toDateInputValue(d){ return `${d.getFullYear()}-${pad2(d.getMonth()+1)}-${pad2(d.getDate())}`; }
function toTimeInputValue(d){ return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; }
function followUpBadge(l){
  if(!l.followUpAt) return '';
  const diff = l.followUpAt - Date.now();
  const cls = diff < 0 ? 'overdue' : (diff < 24*60*60*1000 ? 'soon' : '');
  const when = new Date(l.followUpAt).toLocaleString([], { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' });
  return `<div class="lcard-followup ${cls}">📅 ${diff<0?'Overdue: ':''}${when}</div>`;
}

// ═══════ PERSIST + AI SUMMARY ═══════
// Single choke point for every lead write — every call site that used to
// call window.crmFirebase.saveLead(l) directly now goes through here, so a
// summary regeneration can never be forgotten on some new call site later.
function persistLead(l){
  window.crmFirebase.saveLead(l);
  // Any team action closes the lead's open TailorTalk signals (see ttOpenSignals) — redraw
  // them now rather than when the snapshot comes back.
  if(currentDetailId===l.id && isTtLead(l) && document.getElementById('dp').classList.contains('open')) renderTtSection(l);
}

// Add a note to a lead: update the in-memory arrays + denormalized lastNote/
// noteCount (what the board & follow-ups render), and persist the note as its
// own doc in the lead's notes subcollection. Callers still call persistLead(l)
// afterwards to save the small parent (lastNote/noteCount/updatedAt/…).
// Assumes the parent lead doc already exists (true everywhere except the very
// first write of a brand-new lead, which creates the parent first — see the
// add-lead path in saveLeadModal).
function logNote(l, note){
  l.notes = l.notes || [];
  l.notes.push(note);
  if(window.PinActivity) window.PinActivity.log('note', { ft: 'lead', fi: l.id, fn: l.name, x: String(note.text || '').slice(0, 80) });
  l.noteCount = l.notes.length;
  l.lastNote = { text: note.text, createdAt: note.createdAt, by: note.by || null };
  // Returned so a caller can wait for the note to LAND before asking the AI to
  // re-read the lead: the server reads the notes subcollection, and a read that
  // overtook the write would look at the lead without the note in it.
  return (window.crmFirebase && window.crmFirebase.saveNote)
    ? Promise.resolve(window.crmFirebase.saveNote(l.id, note)) : Promise.resolve();
}
function recomputeNoteMeta(l){
  const notes = (l.notes || []).slice().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  const last = notes[notes.length - 1] || null;
  l.noteCount = notes.length;
  l.lastNote = last ? { text: last.text, createdAt: last.createdAt, by: last.by || null } : null;
}

// AI summaries are generated ON DEMAND only — the agent clicks "🔄 Regenerate"
// in the lead's summary box. Previously EVERY lead save auto-fired a debounced
// Claude call, so a single workflow (drag stage → add note → edit a field)
// silently cost 3 generations with no explicit intent. On-demand generation
// removes that cost leak entirely and also drops the extra summary write.
const summaryGeneratingIds = new Set();
function renderAiSummary(l){
  const el = document.getElementById('dpAiSummary');
  if(!el) return;
  const generating = summaryGeneratingIds.has(l.id);
  const btn = `<button class="dp-ai-regen" ${generating?'disabled':''} onclick="regenerateSummaryNow('${l.id}')">${generating?'Generating…':'Regenerate'}</button>`;
  if(!l.aiSummary && !l.aiSummaryError){
    // No summary: the line is worth more as the next step, which is otherwise a screen further down
    // in one column (style.css shows one or the other).
    const step = generating || isBusinessLead(l) ? null : nextStepOf(l);
    el.innerHTML = `<div class="dp-ai-summary-box empty${step ? ' has-step' : ''}"><div class="dp-ai-summary-meta"><span class="dp-ai-l">AI summary</span> <button class="dp-ai-regen" ${generating?'disabled':''} onclick="regenerateSummaryNow('${l.id}')">${generating?'Generating…':'Write summary'}</button></div>`
      + (step ? `<div class="dp-ai-step ${step.cls}"><b>Next step</b> ${escapeHtml(step.text)}${step.due ? ` · ${escapeHtml(fmtDue(step.due))}` : ''}</div>` : '')
      + `<div class="dp-ai-summary-text empty">${generating?'Generating summary…':'No AI summary yet.'}</div></div>`;
    return;
  }
  const metaHtml = `<div class="dp-ai-summary-meta">AI summary${l.aiSummaryAt?' · updated '+timeAgo(l.aiSummaryAt):''} ${btn}</div>`;
  const summaryHtml = l.aiSummary
    ? `<div class="dp-ai-summary-text">${escapeHtml(l.aiSummary)}</div>`
    : `<div class="dp-ai-summary-text empty">${generating?'Generating summary…':'No summary yet.'}</div>`;
  const errorHtml = l.aiSummaryError
    ? `<div class="dp-ai-summary-err">⚠ Couldn't refresh the summary — showing the last one. (${escapeHtml(l.aiSummaryError)})</div>`
    : '';
  el.innerHTML = `<div class="dp-ai-summary-box${l.aiSummaryError?' has-error':''}">${metaHtml}${summaryHtml}${errorHtml}</div>`;
}
// The new summary lands back through the normal Firestore onSnapshot listener
// (applyLeadsSnapshot), which re-renders this block — we only manage the
// transient "generating" spinner state here.
async function regenerateSummaryNow(leadId){
  if(summaryGeneratingIds.has(leadId)) return;
  summaryGeneratingIds.add(leadId);
  const l = leads.find(x=>x.id===leadId);
  if(l && currentDetailId===leadId) renderAiSummary(l);
  try{
    const idToken = await window.crmAuth.getIdToken();
    if(!idToken){ showToast('Please log in again'); return; }
    const res = await fetch('/api/lead-summary?op=generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer '+idToken },
      body: JSON.stringify({ leadId })
    });
    if(res.ok && l) if(window.PinActivity) window.PinActivity.log('ai-summary', { ft: 'lead', fi: l.id, fn: l.name });
    if(!res.ok){
      const e = await res.json().catch(()=>({}));
      showToast(e.error ? 'Summary failed: '+e.error : 'Summary failed');
    }
  } catch(e){
    console.error('regenerateSummaryNow failed:', e);
    showToast('Summary failed — check your connection');
  } finally {
    summaryGeneratingIds.delete(leadId);
    const cur = leads.find(x=>x.id===leadId);
    if(cur && currentDetailId===leadId) renderAiSummary(cur);
  }
}

// One-time (re-runnable) bulk fill for existing leads that don't have an AI
// summary yet. The server processes only a few leads per request (to stay
// well under the function time limit), returning a cursor + `done`; we loop
// here, walking the cursor until every lead is covered, so this scales to any
// number of leads without a timeout. Results land back through the usual
// Firestore listener.
let backfillRunning = false;
async function runBackfillSummaries(){
  if(backfillRunning) return;
  if(!confirm('Generate AI summaries for every existing lead that doesn\'t have one yet? This calls the Claude API once per lead.')) return;
  closeMoreMenu();
  backfillRunning = true;
  let cursor = null, generated = 0, failed = 0, safety = 0;
  const allErrors = [];
  try{
    while(safety++ < 1000){
      const idToken = await window.crmAuth.getIdToken();
      if(!idToken){ showToast('Please log in again'); break; }
      const res = await fetch('/api/lead-summary?op=backfill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer '+idToken },
        body: JSON.stringify(cursor ? { cursor } : {})
      });
      const data = await res.json().catch(()=>({}));
      if(!res.ok){ showToast(data.error || 'Backfill failed'); break; }
      generated += data.generated || 0;
      failed += data.failed || 0;
      if(data.errors && data.errors.length) allErrors.push(...data.errors);
      cursor = data.cursor;
      showToast(`Generating summaries… ${generated} done${data.remaining>0?`, ${data.remaining}+ to go`:''}`);
      if(data.done) break;
    }
    showToast(failed
      ? `✓ Generated ${generated}, ${failed} failed — check console`
      : (generated ? `✓ Generated summaries for ${generated} lead${generated===1?'':'s'}` : 'All leads already have a summary'));
    if(allErrors.length) console.error('Backfill errors:', allErrors);
  } catch(e){
    console.error('runBackfillSummaries failed:', e);
    showToast('Backfill failed — check console');
  } finally {
    backfillRunning = false;
  }
}

// ═══════ LEAD HISTORY LOG ═══════
// text may contain <b> tags around already-escaped values for emphasis —
// never pass raw user input directly, always escapeHtml() it first.
// Team activity: which lead a tap on a list was about (a Call link on Daily task, a row's button).
// The row's own lead id, or the id in one of its buttons (openDetail('…') and friends).
(window.__pinActivityResolvers = window.__pinActivityResolvers || []).push(el => {
  let id = (el.closest('[data-lead]') || {}).dataset?.lead || (el.closest('[data-lead-id]') || {}).dataset?.leadId || '';
  if(!id){
    const own = (el.getAttribute('onclick') || '') ;
    const box = el.closest('.lcard, details, li, tr, article, .td-row, .fu-row, .lead-row, .card');
    const html = own + ' ' + (box && box.outerHTML.length < 20000 ? box.outerHTML : '');
    id = (html.match(/(?:openDetail|openFollowUpLogModal|noteCallStarted|markHandledUi|markMentionDone|quickFollowUp|openVisitDialog)\(\s*'([^']+)'/) || [])[1] || '';
  }
  const l = id && leads.find(x => x.id === id);
  return l ? { ft: 'lead', fi: l.id, fn: l.name || '' } : null;
});
function addHistory(l, type, text){
  l.history = l.history || [];
  const now = Date.now();
  // A double tap writes the line twice. It is easy to do on a phone, and every
  // one of these buttons re-renders under the finger, so the second tap lands
  // on a freshly drawn button rather than being swallowed. The same event with
  // the same text moments apart is never two things that happened — it is one
  // thing recorded twice. Guarded here rather than per button so every path
  // into the timeline gets it: Handled, Followed up, stage moves, the lot.
  const recent = l.history.find(h => h && h.type === type && h.text === text && now - (h.at || 0) < 8000);
  if(recent) return recent;
  const event = {
    id: 'h'+now+Math.random().toString(36).slice(2,7),
    type, text,
    at: now,
    by: currentUserEmail || l.updatedBy || null
  };
  l.history.push(event);
  // Team activity (activity.html): who did what to which lead, and when. Not on a lead an agent may
  // only read (the change is put back, so nothing was done).
  if(window.PinActivity && !(window.crmFirebase && window.crmFirebase.isReadOnly && window.crmFirebase.isReadOnly(l.id))) window.PinActivity.log('h:' + type, { ft: 'lead', fi: l.id, fn: l.name, x: text });
  // Persist to the lead's history subcollection (instead of rewriting a
  // growing array on the parent). Assumes the parent lead doc exists — true
  // for every flow except the brand-new-lead path, which creates the parent
  // first and only then logs its 'created' event.
  if(window.crmFirebase && window.crmFirebase.saveHistory) window.crmFirebase.saveHistory(l.id, event);
  return event;
}
function historyIcon(type){
  return { created:'✨', stage:'🔀', field:'✏️', followup:'📅', visit:'📍', 'followup-removed':'🗑️', 'followed-up':'✓', 'details-sent':'📨', tailortalk:'💬', agent:'👤' }[type] || '•';
}

// ═══════ TIMELINE — everything that happened to a lead, in one feed ═══════
// Notes, stage moves, follow-ups, the AI's moves, TailorTalk (a one-line summary per chat day plus
// its updates) and edits, newest first, grouped by day, with a filter per kind. Nothing is stored
// for it: it is drawn from the notes, history and conversation the lead page already loaded.
const TL_FILTERS = [
  { key:'all', label:'All' }, { key:'notes', label:'Notes' }, { key:'stage', label:'Stage' },
  { key:'followups', label:'Follow-ups' }, { key:'ai', label:'AI' }, { key:'tailortalk', label:'TailorTalk' }, { key:'edits', label:'Edits' }
];
const TL_FILTER_KEY = 'crmTimelineFilter';
const TL_PAGE = 40;
let tlFilter = 'all';
try{ const f = localStorage.getItem(TL_FILTER_KEY); if(TL_FILTERS.some(x => x.key === f)) tlFilter = f; }catch(e){}
const tlExpanded = new Set();

// Every row says what kind of event it is, in words. Before this the only
// identification was a 12px emoji in a circle — and TailorTalk used the same
// 💬 for a stage change, a paused AI and a day's messages, so three different
// kinds of thing were indistinguishable until you read all of them.
// Order matters: an AI stage move is tagged both 'ai' and 'stage', and "AI" is
// the more useful of the two to lead with.
const TL_KIND_ORDER = ['notes', 'ai', 'tailortalk', 'stage', 'followups', 'edits'];
const TL_KIND_LABEL = { notes:'Note', ai:'AI', tailortalk:'TailorTalk', stage:'Stage', followups:'Follow-up', edits:'Edit' };
function timelineKind(item){
  const key = TL_KIND_ORDER.find(k => item.tags.includes(k));
  return { key: key || 'edits', label: TL_KIND_LABEL[key] || 'Event' };
}

function historyTags(h){
  const text = String(h.text || '');
  const tags = [];
  if(h.by === 'AI' || text.startsWith('🤖')) tags.push('ai');
  if(h.by === 'TailorTalk' || h.type === 'tailortalk') tags.push('tailortalk');
  if(h.type === 'stage') tags.push('stage');
  if(h.type === 'followup' || h.type === 'followup-removed' || h.type === 'followed-up' || h.type === 'visit') tags.push('followups');
  if(!tags.length) tags.push('edits');
  return tags;
}
// TailorTalk's conversation, one line per day (the chat itself stays in the Conversation tab).
function ttDayItems(l){
  const cached = ttStateCache.get(l.id);
  const st = cached && cached.state;
  if(!isTtLead(l) || !st) return [];
  const where = { whatsapp:'WhatsApp', instagram:'Instagram', web:'Website chat', website:'Website chat' }[(l.tt && l.tt.integration) || l.channel] || 'Chat';
  return ttActivityDays(l, st).map(d => {
    const parts = [];
    const msgs = d.lead + d.ai + d.team;
    if(msgs) parts.push(`<b>${msgs} message${msgs===1?'':'s'}</b> — ${d.lead} from the lead, ${d.ai} AI${d.team ? `, ${d.team} team` : ''} <span class="tl-t">${fmtClock(d.first)}${d.last!==d.first ? '–'+fmtClock(d.last) : ''}</span>`);
    if(d.cameBackAfter) parts.push(`<span class="tl-good">came back after ${gapWords(d.cameBackAfter)}</span>`);
    if(d.followups) parts.push(`${d.followups} AI follow-up${d.followups===1?'':'s'}`);
    if(d.left.length) parts.push(`<span class="tl-warn">${d.left.length} message${d.left.length===1?'':'s'} left for the team</span>`);
    d.events.filter(e => e.signal).forEach(e => { const m = ttSignalMeta(e.signal); parts.push(`<span class="tl-warn">${m.icon} ${escapeHtml(m.title)}${e.quote ? ` — “${escapeHtml(e.quote)}”` : ''}</span>`); });
    if(!parts.length) return null;
    const quote = d.quote ? `<div class="tl-quote">“${escapeHtml(d.quote.length > 160 ? d.quote.slice(0,159)+'…' : d.quote)}”</div>` : '';
    return { tags:['tailortalk'], at: d.last, icon:'💬', html: `${where}: ${parts.join(' · ')}${quote}`, by: null, summary: true };
  }).filter(Boolean);
}
function timelineItems(l){
  return [
    ...(l.notes || []).map(n => ({ tags:['notes'], at: n.createdAt || 0, icon:'📝', html: `<div class="tl-note">${noteTextHtml(n.text)}</div>`, by: n.by, noteId: n.id })),
    ...(l.history || []).map(h => ({ tags: historyTags(h), at: h.at || 0, icon: historyIcon(h.type), html: h.text || '', by: h.by })),
    ...ttDayItems(l)
  ].sort((a, b) => b.at - a.at);
}
function noteTextHtml(text){ return mentionifyHtml(escapeHtml(text || '')); }

// One action can still legitimately write more than one line — moving a lead
// to Lost records the move and the reason; an edit records each field. Drawn
// as separate rows they each repeat the same timestamp and the same name,
// which is what made the history read as a pile of unrelated events. Entries
// from the same person within the same minute are one moment, and are drawn
// as one row with one timestamp.
function groupTimelineItems(items){
  const MOMENT = 60000;
  const out = [];
  for(const i of items){
    const g = out[out.length - 1];
    // Day summaries (TailorTalk chat days) stand alone — they already are a
    // summary of many things and have no single author.
    const groupable = g && !i.summary && !g.summary
      && (g.by || null) === (i.by || null)
      && Math.abs(g.at - i.at) < MOMENT;
    if(groupable){ g.lines.push(i); g.at = Math.max(g.at, i.at); }
    else out.push({ at: i.at, by: i.by, summary: i.summary, lines: [i] });
  }
  return out;
}
function timelineDayLabel(ts){
  const r = relDay(ts);
  return r === 'Today' || r === 'Yesterday' ? `${r} · ${fmtDay(ts)}` : fmtDay(ts);
}
function renderTimeline(l){
  const list = document.getElementById('timelinePanel');
  const bar = document.getElementById('tlFilters');
  if(!list || !l) return;
  const items = timelineItems(l);
  const count = key => key === 'all' ? items.length : items.filter(i => i.tags.includes(key)).length;
  if(bar) bar.innerHTML = TL_FILTERS.filter(f => f.key === 'all' || f.key === tlFilter || count(f.key))
    .map(f => `<button type="button" class="tl-f${tlFilter===f.key?' at':''}" aria-pressed="${tlFilter===f.key}" onclick="setTimelineFilter('${f.key}')">${f.label}<span>${count(f.key)}</span></button>`).join('');
  const matching = tlFilter === 'all' ? items : items.filter(i => i.tags.includes(tlFilter));
  if(!matching.length){
    list.innerHTML = `<div class="empty-mini">${items.length ? 'Nothing of this kind yet.' : 'Nothing logged yet — add a note above.'}</div>`;
    return;
  }
  const groups = groupTimelineItems(matching);
  const shown = tlExpanded.has(l.id) ? groups : groups.slice(0, TL_PAGE);
  const byLabel = by => !by ? '' : by === 'AI' ? '🤖 AI' : ['TailorTalk', 'CRM rework'].includes(by) ? by : escapeHtml(String(by).split('@')[0]);
  let lastDay = null;
  list.innerHTML = shown.map(g => {
    const day = dayKeyOf(g.at);
    const head = day !== lastDay ? `<div class="tl-day">${timelineDayLabel(g.at)}</div>` : '';
    lastDay = day;
    // A note is the substance of a moment, so it sets the row's tone and its
    // icon whenever one is present.
    const lead = g.lines.find(i => i.tags.includes('notes')) || g.lines[0];
    const tags = lead.tags;
    const tone = tags.includes('notes') ? ' note' : tags.includes('ai') ? ' ai' : tags.includes('tailortalk') ? ' tt' : tags.includes('stage') ? ' stage' : '';
    const meta = [g.summary ? '' : fmtClock(g.at), byLabel(g.by)].filter(Boolean).join(' · ');
    // Notes first, then what was done — the substance before the bookkeeping.
    const ordered = [...g.lines].sort((a, b) =>
      (b.tags.includes('notes') ? 1 : 0) - (a.tags.includes('notes') ? 1 : 0));
    // The control is a sibling of the text, never inside it — otherwise the
    // note's own text reads "Sent the agreement draftDelete" to anything that
    // looks at it, tests and screen readers alike.
    const body = ordered.map(i => {
      const k = timelineKind(i);
      return `<div class="tl-line tl-k-${k.key}">
        <div class="tl-kind">${k.label}</div>
        <div class="tl-text">${i.html}</div>
        ${i.noteId ? `<button type="button" class="tl-del" onclick="deleteNote('${l.id}','${i.noteId}')">Delete</button>` : ''}
      </div>`;
    }).join('');
    return `${head}<div class="tl-item${tone}${g.lines.length > 1 ? ' tl-multi' : ''}">
      <div class="tl-ico" aria-hidden="true">${lead.icon}</div>
      <div class="tl-body">
        ${meta ? `<div class="tl-meta">${meta}</div>` : ''}
        ${body}
      </div>
    </div>`;
  }).join('') + (groups.length > shown.length ? `<button type="button" class="tt-btn tl-more" onclick="tlExpanded.add('${l.id}');renderTimeline(leads.find(x=>x.id==='${l.id}'))">Show all ${groups.length}</button>` : '');
}
function setTimelineFilter(key){
  tlFilter = TL_FILTERS.some(f => f.key === key) ? key : 'all';
  try{ localStorage.setItem(TL_FILTER_KEY, tlFilter); }catch(e){}
  const l = leads.find(x => x.id === currentDetailId);
  if(l) renderTimeline(l);
}
// Notes and history both draw into the one timeline.
function renderHistory(l){ renderTimeline(l); }

// ═══════ FOLLOW-UP SPOTLIGHT ═══════
function followUpUrgencyClass(ts){
  if(ts==null) return 'none';
  const diff = ts - Date.now();
  if(diff < 0) return 'overdue';
  if(diff < 24*60*60*1000) return 'today';
  return 'upcoming';
}
function relativeFollowUpText(ts){
  const diff = ts - Date.now();
  const abs = Math.abs(diff);
  const mins = Math.round(abs/60000);
  const hrs = Math.round(abs/3600000);
  const days = Math.round(abs/86400000);
  let phrase;
  if(mins<60) phrase = mins<=1 ? '1 minute' : mins+' minutes';
  else if(hrs<24) phrase = hrs===1 ? '1 hour' : hrs+' hours';
  else phrase = days===1 ? '1 day' : days+' days';
  return diff<0 ? `Overdue by ${phrase}` : `In ${phrase}`;
}
// The follow-up, once, on top of the note box: its day as a calendar leaf, how far off it is, and the
// two things done to it. By calendar day: 10:00 tomorrow is "tomorrow", not "due today", at 11:00.
// A next step that is only "the follow-up" (no words of its own): said once, on the note box.
function isBareFollowUp(l, step){ return !!(step && l.followUpAt && step.due === l.followUpAt && step.text === 'Follow up'); }
function renderFollowUpSpotlight(l){
  const el = document.getElementById('dpFuSpotlight');
  if(!el) return;
  // "Log follow-up" sits on the next step above when that is the team's; not twice.
  const step = nextStepOf(l);
  const above = !isBusinessLead(l) && step && (step.cls === 'team' || step.cls === 'overdue') && !isBareFollowUp(l, step);
  if(l.followUpAt){
    const d = new Date(l.followUpAt), k = dayKeyOf(l.followUpAt);
    const cls = l.followUpAt < Date.now() ? 'overdue' : k === dayKeyOf(Date.now()) ? 'today' : 'upcoming';
    const label = cls === 'overdue' ? 'Follow-up overdue' : cls === 'today' ? 'Follow-up due today' : 'Next follow-up';
    el.innerHTML = `
      <div class="fu-spotlight ${cls}">
        <div class="fu-leaf" aria-hidden="true"><span>${d.toLocaleDateString('en-IN', { month:'short' })}</span><b>${d.getDate()}</b></div>
        <div class="fu-spotlight-main">
          <div class="fu-spotlight-label">${label}</div>
          <div class="fu-spotlight-when">${d.toLocaleDateString('en-IN', { weekday:'short', day:'numeric', month:'short' })}, ${fmtClock(l.followUpAt)} <span class="fu-spotlight-rel">${relativeFollowUpText(l.followUpAt)}</span></div>
        </div>
        <div class="fu-spotlight-actions">
          ${above ? '' : `<button type="button" class="tt-btn done" onclick="openFollowUpLogModal('${l.id}')">Log follow-up</button>`}
          <button type="button" class="tt-btn quiet remove" onclick="removeFollowUp('${l.id}')">Remove</button>
        </div>
      </div>`;
  } else {
    el.innerHTML = `
      <div class="fu-spotlight none">
        <div class="fu-spotlight-main"><b class="fu-spotlight-label">No follow-up set</b><span class="fu-pick"> — pick a day below</span></div>
        ${above ? '' : `<div class="fu-spotlight-actions"><button type="button" class="tt-btn done" onclick="openFollowUpLogModal('${l.id}')">Log follow-up</button></div>`}
      </div>`;
  }
}

// ═══════ KANBAN BOARD ═══════

// ── Where a site visit sits in time ──
// Two different dates, and the difference matters: when the visit is BOOKED
// for, versus when the lead first asked for one. A visit asked for nine days
// ago and still unbooked is the thing that goes cold.
function visitAtOf(l){ return window.crmPipeline.visitOf(l).at; }
function visitAskedAtOf(l){
  if(!l) return null;
  const sig = l.tt && l.tt.signals && l.tt.signals.site_visit;
  if(sig && sig.at) return sig.at;
  // No chat signal: the moment it entered the visit column is the best record
  // we have of when a visit was first on the table.
  if(stageKeyOfId(l.stageId) === 'visit_pending') return l.stageChangedAt || l.createdAt || null;
  return null;
}

// ── Per-column sort ──
// The board's default order answers "what should I touch first". These are the
// other questions a person actually asks of one column: who moved in here
// recently, who has just messaged, whose visit is next. Each column remembers
// its own choice, because the question differs by column — "visit time" is the
// point of the Visit planned column and meaningless in New.
const BOARD_SORTS = [
  { key:'smart',   label:'Most urgent',      meta:null },
  { key:'moved',   label:'Recently moved',   meta:l => l.stageChangedAt ? 'moved ' + timeAgo(l.stageChangedAt) : null,
    val:l => -(l.stageChangedAt || l.createdAt || 0) },
  { key:'message', label:'Recent message',   meta:l => (l.tt && l.tt.lastMessageAt) ? '💬 ' + timeAgo(l.tt.lastMessageAt) : null,
    val:l => -((l.tt && l.tt.lastMessageAt) || 0) },
  { key:'visit',   label:'Visit time',       meta:l => visitAtOf(l) ? '📍 visit ' + fmtDue(visitAtOf(l)) : null,
    val:l => visitAtOf(l) || Infinity },
  { key:'asked',   label:'Visit asked',      meta:l => visitAskedAtOf(l) ? '📍 asked ' + timeAgo(visitAskedAtOf(l)) : null,
    val:l => -(visitAskedAtOf(l) || 0) },
  { key:'followup',label:'Follow-up due',    meta:l => l.followUpAt ? '📅 ' + fmtDue(l.followUpAt) : null,
    val:l => l.followUpAt || Infinity },
  { key:'created', label:'Newest first',     meta:l => l.createdAt ? 'added ' + timeAgo(l.createdAt) : null,
    val:l => -(l.createdAt || 0) },
  // The same choices as the Sellers page on the Property & Media board.
  { key:'oldest',  label:'Oldest first',     meta:l => l.createdAt ? 'added ' + timeAgo(l.createdAt) : null,
    val:l => l.createdAt || Infinity },
  { key:'updated', label:'Last updated',     meta:l => l.updatedAt ? 'updated ' + timeAgo(l.updatedAt) : null,
    val:l => -(l.updatedAt || 0) },
  // A lead with no readable budget goes to the end either way.
  { key:'budgetHigh', label:'Budget: high to low', meta:l => l.budget ? '₹ ' + l.budget : null,
    val:l => { const v = budgetValueOf(l); return v == null ? Infinity : -v; } },
  { key:'budgetLow',  label:'Budget: low to high', meta:l => l.budget ? '₹ ' + l.budget : null,
    val:l => { const v = budgetValueOf(l); return v == null ? Infinity : v; } },
  { key:'name',    label:'Name A–Z',         meta:null, val:l => (l.name || '').toLowerCase() }
];
function budgetValueOf(l){ return window.parseBudgetToINR ? window.parseBudgetToINR(l.budget) : null; }
const BOARD_SORT_KEY = 'crmBoardSort';
const BOARD_SORT_ALL_KEY = 'crmBoardSortAll';
let boardSort = {};
try{ boardSort = JSON.parse(localStorage.getItem(BOARD_SORT_KEY) || '{}') || {}; }catch(e){ boardSort = {}; }
// One sort for the whole board. The per-column menus answer "how do I want to
// read THIS column"; this answers "put the entire board in this order", which
// is the question you ask when you are working down every column the same way
// — newest first thing in the morning, follow-up due before a calling session.
// Setting it column by column meant opening eight menus to ask one question.
let boardSortAll = null;
try{ boardSortAll = localStorage.getItem(BOARD_SORT_ALL_KEY) || null; }catch(e){ boardSortAll = null; }
let openSortCol = null;

// A column's own choice wins, then the board-wide one, then Most urgent.
function boardSortOf(stageId){
  return BOARD_SORTS.find(s => s.key === boardSort[stageId])
    || BOARD_SORTS.find(s => s.key === boardSortAll)
    || BOARD_SORTS[0];
}
// Is this column following the board, or overriding it?
function columnOverridesBoard(stageId){ return !!boardSort[stageId]; }

function setBoardSort(stageId, key){
  // A stage id that is not on the board would write a key nothing ever reads
  // and leave a stale entry in the saved overrides.
  if(!stageId || !stages.some(st => st.id === stageId)) return;
  // "Match the board" — clear the override and follow whatever the board says.
  if(key === '__inherit') delete boardSort[stageId];
  else if(key === 'smart' && !boardSortAll) delete boardSort[stageId];
  else boardSort[stageId] = key;
  openSortCol = null;
  try{ localStorage.setItem(BOARD_SORT_KEY, JSON.stringify(boardSort)); }catch(e){}
  renderBoard();
}
// Sorting the whole board CLEARS the per-column overrides. Leaving them would
// mean picking "Name A-Z" for the board and watching two columns ignore it,
// with nothing on screen to explain why.
function setBoardSortAll(key){
  boardSortAll = key === 'smart' ? null : key;
  boardSort = {};
  openSortCol = null;
  try{
    if(boardSortAll) localStorage.setItem(BOARD_SORT_ALL_KEY, boardSortAll);
    else localStorage.removeItem(BOARD_SORT_ALL_KEY);
    localStorage.removeItem(BOARD_SORT_KEY);
  }catch(e){}
  renderBoard();
  renderBoardSortCtl();
}
function boardSortAllActive(){
  return BOARD_SORTS.find(s => s.key === boardSortAll) || BOARD_SORTS[0];
}
function toggleSortMenu(stageId, ev){
  if(ev) ev.stopPropagation();
  openSortCol = openSortCol === stageId ? null : stageId;
  renderBoard();
}
// Reset every column at once — eight menus is a lot to undo one at a time.
function resetAllBoardSorts(){
  boardSort = {};
  boardSortAll = null;
  openSortCol = null;
  try{ localStorage.removeItem(BOARD_SORT_KEY); localStorage.removeItem(BOARD_SORT_ALL_KEY); }catch(e){}
  renderBoard();
  renderBoardSortCtl();
  showToast('Whole board back to Most urgent');
}
document.addEventListener('click', () => {
  if(openSortCol){ openSortCol = null; renderBoard(); }
  if(openBoardSortAll){ openBoardSortAll = false; renderBoardSortCtl(); }
});

function sortColumnLeads(list, sort){
  if(sort.key === 'smart'){
    // Most urgent first, then the most recently active — what a person should look at first.
    return list.sort((a, b) => {
      const ra = topAttentionUi(a), rb = topAttentionUi(b);
      const sa = ra ? SEV_RANK[ra.severity] : -1, sb = rb ? SEV_RANK[rb.severity] : -1;
      if(sb !== sa) return sb - sa;
      const ta = Math.max(a.updatedAt||0, (a.tt && a.tt.lastMessageAt)||0), tb = Math.max(b.updatedAt||0, (b.tt && b.tt.lastMessageAt)||0);
      return tb - ta;
    });
  }
  return list.sort((a, b) => {
    const av = sort.val(a), bv = sort.val(b);
    // Leads with no value for this sort sink to the bottom rather than jumbling
    // through the middle — an empty date is not "the oldest date".
    if(typeof av === 'number' && typeof bv === 'number'){
      if(!isFinite(av) && !isFinite(bv)) return 0;
      if(!isFinite(av)) return 1;
      if(!isFinite(bv)) return -1;
      return av - bv;
    }
    return String(av).localeCompare(String(bv));
  });
}

function sortMenuHtml(stage, active){
  if(openSortCol !== stage.id) return '';
  const overriding = columnOverridesBoard(stage.id);
  // When the board has its own order, the first entry is "go back to it"
  // rather than a silent default — otherwise a column that is following the
  // board looks identical to one that chose the same sort by hand.
  const inherit = boardSortAll
    ? `<button type="button" role="menuitemradio" aria-checked="${!overriding}" class="kcol-sort-opt${!overriding?' at':''}"
        onclick="setBoardSort('${stage.id}','__inherit')">Match the board <i>(${escapeHtml(boardSortAllActive().label)})</i></button>
       <div class="dd-sep"></div>`
    : '';
  return `<div class="kcol-sort-pop" role="menu" onclick="event.stopPropagation()">
    ${inherit}
    ${BOARD_SORTS.map(s => {
      const on = overriding ? s.key === active.key : (!boardSortAll && s.key === active.key);
      return `<button type="button" role="menuitemradio" aria-checked="${on}" class="kcol-sort-opt${on?' at':''}" onclick="setBoardSort('${stage.id}','${s.key}')">${escapeHtml(s.label)}</button>`;
    }).join('')}
    ${(Object.keys(boardSort).length || boardSortAll) ? '<div class="dd-sep"></div><button type="button" role="menuitem" class="kcol-sort-opt reset" onclick="resetAllBoardSorts()">Reset the whole board</button>' : ''}
  </div>`;
}

function renderBoard(){
  const board = document.getElementById('kanbanView');
  if(!stages.length){
    board.innerHTML = '<div class="nores"><div class="nores-i">🗂️</div><div class="nores-t">No pipeline stages yet</div></div>';
    return;
  }
  board.innerHTML = `<div class="kanban">${stages.map(stage=>{
    const sort = boardSortOf(stage.id);
    const colLeads = sortColumnLeads(filteredLeads.filter(l=>l.stageId===stage.id), sort);
    // The badge counts what is actually past its time, so it agrees exactly with
    // the Overdue filter chip instead of offering a second, different number.
    const overdue = colLeads.filter(isOverdueUi).length;
    const rule = stageRuleOf(stage);
    const kind = window.crmPipeline ? window.crmPipeline.stageKindOf(stage) : null;
    return `
    <div class="kcol${kind==='lost'||kind==='won'||kind==='hold' ? ' kcol-side kcol-'+kind : ''}" data-stage="${escapeHtml(stage.id)}">
      <div class="kcol-hdr">
        <div class="kcol-head">
          <div class="kcol-title"><span class="kcol-dot" style="background:${stage.color}"></span>${escapeHtml(stage.name)}</div>
          ${rule ? `<div class="kcol-rule">${escapeHtml(rule)}</div>` : ''}
        </div>
        <div class="kcol-counts">
          ${overdue ? `<span class="kcol-urgent" title="${overdue} past due in this column">${overdue}</span>` : ''}
          <div class="kcol-count">${colLeads.length}</div>
          <div class="kcol-sort${sort.key!=='smart'?' set':''}">
            <button type="button" class="kcol-sort-btn" aria-haspopup="true" aria-expanded="${openSortCol===stage.id}"
                    aria-label="Sort ${escapeHtml(stage.name)} — currently ${escapeHtml(sort.label)}"
                    title="Sorted by ${escapeHtml(sort.label)}" onclick="toggleSortMenu('${stage.id}',event)">⇅</button>
            ${sortMenuHtml(stage, sort)}
          </div>
        </div>
      </div>
      ${sort.key!=='smart' ? `<button type="button" class="kcol-sort-tag" onclick="setBoardSort('${stage.id}','smart')" title="Back to Most urgent">${escapeHtml(sort.label)} <span aria-hidden="true">×</span></button>` : ''}
      <div class="kcol-body" ondragover="onColDragOver(event)" ondragleave="onColDragLeave(event)" ondrop="onColDrop(event,'${stage.id}')">
        ${colLeads.length ? colLeads.map(l=>leadCardHtml(l, sort)).join('') : '<div class="kcol-empty">No leads</div>'}
      </div>
    </div>`;
  }).join('')}</div>`;
  restoreCardFocus();
}

// ── Keyboard equivalent of dragging a card ──
// Dragging was the only way to move a lead anywhere except one step forward, so
// a keyboard user could not work the board at all. Alt + ←/→ walks the card
// through the columns; the board is re-rendered and focus follows the card so
// you can move it again straight away.
function onCardKeydown(e, id){
  if(e.key === 'Enter' || e.key === ' '){
    if(e.target !== e.currentTarget) return;   // let buttons inside the card act
    e.preventDefault();
    openDetail(id);
    return;
  }
  if(!e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
  e.preventDefault();
  const l = leads.find(x => x.id === id);
  if(!l) return;
  const i = stages.findIndex(s => s.id === l.stageId);
  const to = stages[i + (e.key === 'ArrowRight' ? 1 : -1)];
  if(!to){ showToast(e.key === 'ArrowRight' ? 'Already in the last column' : 'Already in the first column'); return; }
  pendingFocusLeadId = id;
  changeStage(id, to.id);
}
// changeStage re-renders the board, which throws away the focused element — this
// puts the caret back on the card wherever it landed.
let pendingFocusLeadId = null;
function restoreCardFocus(){
  if(!pendingFocusLeadId) return;
  const el = document.querySelector(`.lcard[data-lead="${pendingFocusLeadId}"]`);
  pendingFocusLeadId = null;
  if(el){ el.focus({ preventScroll:false }); }
}

let draggedLeadId = null;
function onCardDragStart(e, id){
  draggedLeadId = id;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', id);
  e.currentTarget.classList.add('dragging');
}
function onCardDragEnd(e){
  e.currentTarget.classList.remove('dragging');
  draggedLeadId = null;
  document.querySelectorAll('.kcol-body.drag-over').forEach(el=>el.classList.remove('drag-over'));
}
function onColDragOver(e){
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  e.currentTarget.classList.add('drag-over');
}
function onColDragLeave(e){
  e.currentTarget.classList.remove('drag-over');
}
function onColDrop(e, stageId){
  e.preventDefault();
  e.currentTarget.classList.remove('drag-over');
  const id = draggedLeadId || e.dataTransfer.getData('text/plain');
  if(id) changeStage(id, stageId);
}

// Leads created before the detailsSent field existed have it undefined, which
// reads as "No" everywhere (detail toggle, export, dashboard) — keep this the
// same strict === true test so the board never disagrees with them.
function detailsSentChip(l){
  const sent = l.detailsSent === true;
  return `<div class="lcard-flag ${sent?'sent':'not-sent'}">${sent?'📨 Details sent':'📭 Details not sent'}</div>`;
}

// The card's "→ next" button. Won is a person's decision about money that changed hands, so one tap
// asks first rather than closing the deal by a slip of the finger.
function nextFromCard(leadId, stageId){
  if(stageKindOfId(stageId) === 'won' && !confirm('Mark this lead Won — token paid, signed or rented?')) return;
  changeStage(leadId, stageId);
}
// The next column along the milestone path (never into Won/On hold/Lost by a one-tap button
// from somewhere unrelated). Falls back to plain column order on a pipeline without keys.
function nextLadderStageId(stageId){
  const P = window.crmPipeline;
  const key = stageKeyOfId(stageId);
  if(P && key){
    const i = P.LADDER.indexOf(key);
    if(i < 0 || i >= P.LADDER.length - 1) return null;
    return stageIdForKey(P.LADDER[i+1]);
  }
  return nextStageId(stageId);
}

// A card answers four questions at a glance, in this order: who, what are they after, what
// happens next, and is anything wrong. Everything else is one tap away on the lead page.
function leadCardHtml(l, sort){
  const next = nextLadderStageId(l.stageId);
  const nextStage = next ? stageById(next) : null;
  const src = sourceBadge(l);
  const top = topAttentionUi(l);
  const step = nextStepOf(l);
  const what = [l.propertyInterest, l.budget].filter(Boolean).map(s => escapeHtml(s)).join(' · ');
  const chips = [];
  // An agent's lead shared by another agent's approval: read only, and until when.
  const shared = window.crmFirebase && window.crmFirebase.sharedLead ? window.crmFirebase.sharedLead(l.id) : null;
  if(shared) chips.push(`<span class="tt-chip shared" title="Another agent’s client, opened to you to read">🔓 Shared${shared.until ? ' till ' + escapeHtml(new Date(shared.until).toLocaleDateString('en-IN', { day:'numeric', month:'short' })) : ''}</span>`);
  const mention = myOpenMention(l);
  if(mention) chips.push(`<span class="tt-chip mention" title="${escapeHtml((window.crmMentions.displayName(mention.by || '') || 'Someone') + ': ' + (mention.text || ''))}">@ you</span>`);
  chips.push(...campaignChips(l));
  chips.push(...ttChips(l));
  // The step line already says what the team owes; the alert line says the NEXT different thing.
  // A campaign reply that set the follow-up is that same step in other words.
  const attn = attentionFor(l);
  const coveredByStep = a => step && (STEP_KEYS.has(a.key) || (a.key === 'campaign_reply' && l.followUpBy === 'campaign' && step.due === l.followUpAt));
  const alertItem = attn.find(a => SEV_RANK[a.severity] >= SEV_RANK.medium && !coveredByStep(a));
  const extra = attn.filter(a => a !== alertItem && !coveredByStep(a)).length;
  const aiMoved = l.ai && l.ai.lastMove && Date.now() - l.ai.lastMove.at < 48*3600000 && l.stageId === stageIdForKey(l.ai.lastMove.to);
  // One class, one meaning. Everything else a card has to say, it says in words.
  const sevCls = isOverdueUi(l) ? ' is-overdue' : '';
  // Sorting by a value you cannot see is guesswork, so a non-default sort puts
  // the value it ordered on onto every card in that column.
  const sortMeta = sort && sort.meta ? sort.meta(l) : null;
  return `
  <div class="lcard${sevCls}" draggable="true" tabindex="0" role="link" aria-label="Open ${escapeHtml(l.name || 'lead')}" data-lead="${l.id}" ondragstart="onCardDragStart(event,'${l.id}')" ondragend="onCardDragEnd(event)" onclick="openDetail('${l.id}')" onkeydown="onCardKeydown(event,'${l.id}')">
    <div class="lcard-top">
      <div class="lcard-name">${escapeHtml(l.name)}</div>
      <div class="lcard-src ${src.cls}">${src.text}</div>
    </div>
    ${l.phone ? `<div class="lcard-phone">
      <a href="tel:${escapeHtml(String(l.phone).replace(/[^0-9+]/g,''))}" onclick="event.stopPropagation()"
         title="Call ${escapeHtml(l.name || '')}">${escapeHtml(l.phone)}</a>
      ${waHref(l.phone) ? `<a class="lcard-wa" href="${escapeHtml(waHref(l.phone))}" target="_blank" rel="noopener"
         onclick="event.stopPropagation()" title="WhatsApp from this device" aria-label="WhatsApp">●</a>` : ''}
    </div>` : ''}
    ${what ? `<div class="lcard-what">${what}</div>` : (l.enquiryType ? `<div class="lcard-what">${escapeHtml(l.enquiryType)}</div>` : '')}
    <div class="lcard-agent${l.assignedAgent ? '' : ' none'}">👤 ${l.assignedAgent ? escapeHtml(agentName(l.assignedAgent)) + (l.secondaryAgent ? ' <span class="lcard-agent2">+ ' + escapeHtml(agentName(l.secondaryAgent)) + '</span>' : '') : 'Unassigned'}</div>
    ${step ? `<div class="lcard-step ${step.cls}"><span class="lcard-step-t">${escapeHtml(step.text)}</span>${step.due ? `<span class="lcard-step-due">${escapeHtml(fmtDue(step.due))}</span>` : ''}</div>` : ''}
    ${alertItem ? `<div class="lcard-alert ${OVERDUE_KEYS.has(alertItem.key) ? 'overdue' : 'note'}">${escapeHtml(alertItem.label)}${extra > 0 ? ` <span class="lcard-alert-more">+${extra}</span>` : ''}</div>` : ''}
    ${sortMeta ? `<div class="lcard-sortmeta">${escapeHtml(sortMeta)}</div>` : ''}
    ${chips.length ? `<div class="lcard-tt">${chips.slice(0,3).join('')}${chips.length>3?`<span class="tt-chip more" title="${chips.length-3} more">+${chips.length-3}</span>`:''}</div>` : ''}
    <div class="lcard-foot">
      <div class="lcard-time">${stageAgeHtml(l)}${aiMoved ? `<span class="lcard-ai" title="${escapeHtml(l.ai.lastMove.evidence || '')}">🤖 moved ${timeAgo(l.ai.lastMove.at)}</span>` : `${timeAgo(l.updatedAt||l.createdAt)}${l.updatedBy?' · '+escapeHtml(l.updatedBy.split('@')[0]):''}`}</div>
      ${nextStage?`<button class="lcard-next" onclick="event.stopPropagation();nextFromCard('${l.id}','${next}')">→ ${escapeHtml(nextStage.name)}</button>`:''}
    </div>
  </div>`;
}

// ═══════ LIST VIEW (sortable + per-column filter, Excel-style) ═══════
function sourceLabel(s){ return s==='meta'?'📱 Meta':(s==='whatsapp_bot'?'🤖 WhatsApp Bot':(s==='tailortalk'?'💬 TailorTalk':'✍️ Manual')); }
const LIST_COLUMNS = [
  { key:'name', label:'Name', filterable:true, get:l=>l.name||'', sortVal:l=>(l.name||'').toLowerCase() },
  { key:'contact', label:'Contact', filterable:false, get:l=>l.phone||l.email||'—', sortVal:l=>(l.phone||l.email||'').toLowerCase() },
  { key:'channel', label:'Channel', filterable:true, get:l=>l.channel?channelLabel(l.channel):'—', sortVal:l=>l.channel?channelLabel(l.channel):'' },
  { key:'enquiryType', label:'Type', filterable:true, get:l=>l.enquiryType||'—', sortVal:l=>(l.enquiryType||'').toLowerCase() },
  { key:'propertyInterest', label:'Interest', filterable:true, get:l=>l.propertyInterest||'—', sortVal:l=>(l.propertyInterest||'').toLowerCase() },
  { key:'stage', label:'Stage', filterable:true, get:l=>{ const s=stageById(l.stageId); return s?s.name:'—'; }, sortVal:l=>{ const s=stageById(l.stageId); return s?s.name.toLowerCase():''; } },
  { key:'next', label:'Next step', filterable:false, get:l=>{ const s=nextStepOf(l); return s?s.text:'—'; }, sortVal:l=>{ const t=topAttentionUi(l); return t ? -SEV_RANK[t.severity]*1e13 + (t.at||0) : 9e15; } },
  { key:'source', label:'Source', filterable:true, get:l=>sourceLabel(l.source), sortVal:l=>sourceLabel(l.source).toLowerCase() },
  { key:'agent', label:'Agent', filterable:true, get:l=>l.assignedAgent ? agentName(l.assignedAgent) + (l.secondaryAgent ? ' + ' + agentName(l.secondaryAgent) : '') : 'Unassigned', sortVal:l=>l.assignedAgent ? agentName(l.assignedAgent).toLowerCase() : '\uffff' },
  { key:'ttStatus', label:'TailorTalk', filterable:true, get:l=>isTtLead(l)?(ttStatusLabel(l.tt.status)||'Linked'):'—', sortVal:l=>{ const order={hot:0,warm:1,cold:2,converted:3,dead:4}; return isTtLead(l)?(order[l.tt.status]??5):9; } },
  { key:'ttLastMessage', label:'Last message', filterable:false, get:l=>isTtLead(l)&&l.tt.lastMessageAt?timeAgo(l.tt.lastMessageAt):'—', sortVal:l=>isTtLead(l)?(l.tt.lastMessageAt||0):0 },
  { key:'followUpAt', label:'Follow-up', filterable:false, get:l=>l.followUpAt?new Date(l.followUpAt).toLocaleDateString():'—', sortVal:l=>l.followUpAt||0 },
  { key:'updatedAt', label:'Updated', filterable:false, get:l=>timeAgo(l.updatedAt||l.createdAt), sortVal:l=>l.updatedAt||l.createdAt||0 },
  { key:'updatedBy', label:'Updated By', filterable:true, get:l=>l.updatedBy||'—', sortVal:l=>(l.updatedBy||'').toLowerCase() }
];
let listSortCol = null;
let listSortDir = 'asc';
let listColumnFilters = {}; // key -> Set of allowed display values; absent = no filter
let openFilterCol = null;

// ═══════ BULK ACTIONS (list view) ═══════
// Tick rows, then move them, set or clear their follow-up in one go. Every lead still goes
// through the same path as a single change (changeStage / history / persistLead), so the log,
// milestone dates and the AI's "a person decided" rule are identical to doing it one by one.
let bulkSelected = new Set();
let listVisibleIds = [];
let bulkFuOpen = false;
function toggleBulkLead(id, on){ if(on) bulkSelected.add(id); else bulkSelected.delete(id); renderList(); }
function toggleBulkAll(on){ bulkSelected = on ? new Set(listVisibleIds) : new Set(); renderList(); }
function clearBulkSelection(){ bulkSelected = new Set(); bulkFuOpen = false; bulkFuPick = null; renderList(); }
// The date and time picked in the bulk bar: kept here, because the list redraws (a tick, a minute,
// a snapshot) rebuild the bar — drawn from these, a pick survives instead of resetting.
let bulkFuPick = null;
function bulkFuRemember(){
  const d = document.getElementById('bulkFuDate'), t = document.getElementById('bulkFuTime');
  if(d && t) bulkFuPick = { date: d.value, time: t.value };
}
function bulkBarHtml(){
  const n = bulkSelected.size;
  if(!n) return '';
  const opts = stages.map(s => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`).join('');
  const pick = bulkFuPick || { date: toDateInputValue(new Date(Date.now() + 86400000)), time: '10:00' };
  const fu = bulkFuOpen ? `<span class="bulk-fu">
      <input type="date" id="bulkFuDate" value="${escapeHtml(pick.date)}" oninput="bulkFuRemember()">
      <input type="time" id="bulkFuTime" step="1800" value="${escapeHtml(pick.time)}" oninput="bulkFuRemember()">
      <button class="primary" onclick="bulkSetFollowUp()">Set</button>
    </span>` : '';
  return `<div class="bulk-bar" role="toolbar" aria-label="Bulk actions">
    <b>${n} selected</b>
    <select aria-label="Move selected to" onchange="bulkMoveTo(this.value); this.value=''"><option value="">Move to…</option>${opts}</select>
    <button onclick="bulkFuOpen=!bulkFuOpen; renderList()">Set follow-up</button>${fu}
    <button onclick="bulkClearFollowUp()">Clear follow-up</button>
    <button class="quiet" onclick="clearBulkSelection()">Cancel</button>
  </div>`;
}
function bulkLeads(){ return [...bulkSelected].map(id => leads.find(l => l.id === id)).filter(Boolean); }
function bulkMoveTo(stageId){
  if(!stageId) return;
  const kind = stageKindOfId(stageId);
  const ids = bulkLeads().filter(l => l.stageId !== stageId).map(l => l.id);
  if(!ids.length){ showToast('Already in that column'); return; }
  if(kind === 'lost' || kind === 'hold'){ openStageReasonModal(null, stageId, { leadIds: ids }); return; }
  bulkApplyStage(ids, stageId, {});
}
function bulkApplyStage(ids, stageId, opts){
  ids.forEach(id => changeStage(id, stageId, { ...opts, silent: true }));
  const st = stageById(stageId);
  clearBulkSelection();
  applyFilters();
  showToast(`✓ Moved ${ids.length} lead${ids.length === 1 ? '' : 's'} to ${st ? st.name : 'the column'}`);
}
function bulkSetFollowUp(){
  const d = document.getElementById('bulkFuDate'), t = document.getElementById('bulkFuTime');
  const r = computeFollowUpAt(d ? d.value : '', t ? t.value : '');
  if(!d || !d.value){ showToast('Pick a date'); return; }
  if(r.error){ showToast(r.error); return; }
  const now = Date.now();
  const when = new Date(r.value).toLocaleString([], { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' });
  const list = bulkLeads();
  list.forEach(l => {
    if(l.followUpAt === r.value) return;
    addHistory(l, 'followup', `Next follow-up ${l.followUpAt ? 'changed to' : 'set for'} <b>${when}</b> (bulk)`);
    l.followUpAt = r.value; l.followUpBy = currentUserEmail || 'team'; l.followUpSetAt = now; l.followUpNote = null;
    l.updatedAt = now; l.updatedBy = currentUserEmail || l.updatedBy || null; l.lastActionType = 'followup';
    persistLead(l);
  });
  clearBulkSelection();
  refreshAll();
  showToast(`✓ Follow-up set for ${list.length} lead${list.length === 1 ? '' : 's'}`);
}
function bulkClearFollowUp(){
  const list = bulkLeads().filter(l => l.followUpAt);
  if(!list.length){ showToast('None of them has a follow-up'); return; }
  if(!confirm(`Remove the follow-up from ${list.length} lead${list.length === 1 ? '' : 's'}?`)) return;
  const now = Date.now();
  list.forEach(l => {
    addHistory(l, 'followup-removed', 'Follow-up removed (bulk)');
    l.followUpAt = null; l.followUpBy = currentUserEmail || 'team'; l.followUpSetAt = now; l.followUpNote = null;
    l.updatedAt = now; l.updatedBy = currentUserEmail || l.updatedBy || null; l.lastActionType = 'followup-removed';
    persistLead(l);
  });
  clearBulkSelection();
  refreshAll();
  showToast(`Follow-up removed from ${list.length} lead${list.length === 1 ? '' : 's'}`);
}

// Filter dropdowns list values from filteredLeads (the global search/source
// filter), not from other columns' filters — a lightweight approximation of
// Excel's cascading filters, good enough for this dataset's size.
function listFilterOptions(col){
  const counts = new Map();
  filteredLeads.forEach(l=>{
    const v = col.get(l);
    counts.set(v, (counts.get(v)||0)+1);
  });
  return Array.from(counts.entries()).sort((a,b)=>a[0].localeCompare(b[0]));
}
function passesColumnFilters(l){
  return LIST_COLUMNS.every(col=>{
    if(!col.filterable) return true;
    const set = listColumnFilters[col.key];
    if(!set) return true;
    return set.has(col.get(l));
  });
}
function toggleListSort(key){
  if(listSortCol===key){ listSortDir = listSortDir==='asc' ? 'desc' : 'asc'; }
  else { listSortCol = key; listSortDir = 'asc'; }
  renderList();
}
function toggleListFilter(key, ev){
  if(ev) ev.stopPropagation();
  openFilterCol = openFilterCol===key ? null : key;
  renderList();
}
function toggleListFilterValue(key, value){
  let set = listColumnFilters[key];
  if(!set){
    const col = LIST_COLUMNS.find(c=>c.key===key);
    set = new Set(listFilterOptions(col).map(([v])=>v));
    listColumnFilters[key] = set;
  }
  if(set.has(value)) set.delete(value); else set.add(value);
  renderList();
}
function selectAllListFilter(key){ delete listColumnFilters[key]; renderList(); }
function clearListFilterToNone(key){ listColumnFilters[key] = new Set(); renderList(); }
document.addEventListener('click', ()=>{
  if(openFilterCol){ openFilterCol = null; renderList(); }
});

function renderFilterDropdown(col){
  const options = listFilterOptions(col);
  const optsHtml = options.length ? options.map(([value,count])=>{
    const checked = isFilterValueChecked(col.key, value) ? 'checked' : '';
    return `<label class="lv-filter-opt">
      <input type="checkbox" ${checked} data-val="${escapeHtml(value)}" onclick="toggleListFilterValue('${col.key}', this.dataset.val)">
      <span>${escapeHtml(value)||'(blank)'}</span>
      <span class="lv-filter-count">${count}</span>
    </label>`;
  }).join('') : '<div class="lv-filter-empty">No values</div>';
  return `<div class="lv-filter-pop" onclick="event.stopPropagation()">
    <div class="lv-filter-actions">
      <button onclick="selectAllListFilter('${col.key}')">Select all</button>
      <button onclick="clearListFilterToNone('${col.key}')">Clear</button>
    </div>
    <div class="lv-filter-opts">${optsHtml}</div>
  </div>`;
}
function isFilterValueChecked(key, value){
  const set = listColumnFilters[key];
  return !set || set.has(value);
}

function renderList(){
  const wrap = document.getElementById('listView');
  renderActiveFilters();
  if(!filteredLeads.length){
    wrap.innerHTML = '<div class="nores"><div class="nores-i">🗂️</div><div class="nores-t">No leads match your filters</div>'
      + (activeLeadFilters().length ? '<button type="button" class="lfa-clear" onclick="clearAllLeadFilters()">Clear all filters</button>' : '') + '</div>';
    return;
  }

  let rows = filteredLeads.filter(passesColumnFilters);
  if(listSortCol){
    const col = LIST_COLUMNS.find(c=>c.key===listSortCol);
    rows = rows.slice().sort((a,b)=>{
      const av = col.sortVal(a), bv = col.sortVal(b);
      const cmp = (typeof av==='number' && typeof bv==='number') ? av-bv : String(av).localeCompare(String(bv));
      return listSortDir==='asc' ? cmp : -cmp;
    });
  }

  const theadHtml = `<tr>${LIST_COLUMNS.map(col=>{
    const sorted = listSortCol===col.key;
    const sortIcon = sorted ? (listSortDir==='asc'?'▲':'▼') : '↕';
    const filterActive = listColumnFilters[col.key] ? ' active' : '';
    const filterBtn = col.filterable ? `<button class="lv-filter-btn${filterActive}" aria-label="Filter by ${escapeHtml(col.label)}" aria-expanded="${openFilterCol===col.key}" onclick="toggleListFilter('${col.key}',event)">▾</button>` : '';
    const dropdown = (col.filterable && openFilterCol===col.key) ? renderFilterDropdown(col) : '';
    // aria-sort tells a screen reader what the ▲/▼ glyph tells everyone else.
    const ariaSort = sorted ? (listSortDir==='asc'?'ascending':'descending') : 'none';
    return `<th class="${col.key==='name'?'lv-name':''}" aria-sort="${ariaSort}">
      <div class="lv-th">
        <button type="button" class="lv-th-label" aria-label="Sort by ${escapeHtml(col.label)}" onclick="toggleListSort('${col.key}')">${col.label} <span class="lv-sort-ico" aria-hidden="true">${sortIcon}</span></button>
        ${filterBtn}
      </div>
      ${dropdown}
    </th>`;
  }).join('')}</tr>`;

  // Selection only ever covers rows on screen — a filter change drops leads that left the list,
  // so a bulk action can never touch a lead nobody can see.
  const visibleIds = new Set(rows.map(l => l.id));
  bulkSelected = new Set([...bulkSelected].filter(id => visibleIds.has(id)));
  listVisibleIds = rows.map(l => l.id);
  const allSel = rows.length > 0 && rows.every(l => bulkSelected.has(l.id));
  const selHead = `<th class="lv-sel"><input type="checkbox" aria-label="Select all" ${allSel ? 'checked' : ''} onclick="event.stopPropagation();toggleBulkAll(this.checked)"></th>`;

  if(!rows.length){
    wrap.innerHTML = `<div class="lv-scroll"><div class="list-view"><table><thead>${theadHtml.replace('<tr>', '<tr>' + selHead)}</thead></table></div></div>
      <div class="nores"><div class="nores-i">🔍</div><div class="nores-t">No leads match the current column filters</div></div>`;
    wireListScroll();
    return;
  }

  wrap.innerHTML = `${bulkBarHtml()}<div class="lv-scroll"><div class="list-view"><table>
    <thead>${theadHtml.replace('<tr>', '<tr>' + selHead)}</thead>
    <tbody>${rows.map(l=>{
      const stage = stageById(l.stageId);
      const sel = bulkSelected.has(l.id);
      // tabindex + Enter/Space make the row reachable without a mouse; the row is
      // the primary way into a lead, so it cannot be click-only.
      return `<tr class="${sel ? 'sel' : ''}" tabindex="0" role="link" aria-label="Open ${escapeHtml(l.name)}" onclick="openDetail('${l.id}')" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openDetail('${l.id}');}">
        <td class="lv-sel" onclick="event.stopPropagation()"><input type="checkbox" aria-label="Select ${escapeHtml(l.name)}" ${sel ? 'checked' : ''} onclick="toggleBulkLead('${l.id}', this.checked)"></td>
        <td class="lv-name"><b>${escapeHtml(l.name)}</b>${(c => c.length ? `<span class="lv-cmp">${c.join('')}</span>` : '')(campaignChips(l))}</td>
        <td>${escapeHtml(l.phone||l.email||'—')}</td>
        <td>${l.channel?channelLabel(l.channel):'—'}</td>
        <td>${escapeHtml(l.enquiryType||'—')}</td>
        <td>${escapeHtml(l.propertyInterest||'—')}</td>
        <td>${stage?`<span class="stage-pill" style="background:${stage.color}22;color:color-mix(in oklab, ${stage.color} 58%, var(--ink))">${escapeHtml(stage.name)}</span>`:'—'}</td>
        <td>${(() => { const s = nextStepOf(l); const t = topAttentionUi(l); return s || t ? `<span class="lv-next ${t ? t.severity : ''}">${escapeHtml(s ? s.text : t.label)}${s && s.due ? ` · ${escapeHtml(fmtDue(s.due))}` : ''}</span>` : '—'; })()}</td>
        <td>${sourceLabel(l.source)}</td>
        <td>${isTtLead(l)?`<span class="tt-chip ${escapeHtml(l.tt.status||'')}">${TT_STATUS[l.tt.status]?TT_STATUS[l.tt.status].icon+' ':''}${escapeHtml(ttStatusLabel(l.tt.status)||'Linked')}</span>${ttNeedsAttention(l)?' <span class="tt-chip alert" title="Escalated or flagged in TailorTalk">🚨</span>':''}`:'—'}</td>
        <td>${isTtLead(l)&&l.tt.lastMessageAt?timeAgo(l.tt.lastMessageAt):'—'}</td>
        <td>${l.followUpAt?new Date(l.followUpAt).toLocaleDateString():'—'}</td>
        <td>${timeAgo(l.updatedAt||l.createdAt)}</td>
        <td>${l.updatedBy?escapeHtml(l.updatedBy):'—'}</td>
      </tr>`;
    }).join('')}</tbody>
  </table></div></div>
    <div class="lv-scroll-hint" role="status"><span aria-hidden="true">↔</span> <span id="lvScrollHint"></span></div>`;
  wireListScroll();
  updateViewsChip();
}

// Board and List keep their place: they are rebuilt on every snapshot, every minute and after most
// actions, and each rebuild threw the view back to the first column / first row. The scroll of the
// board, each column and the list is kept across the rebuild.
function keepScrollAcross(render, rootId, selectors){
  return function(){
    const root = document.getElementById(rootId);
    const saved = root ? selectors.map(sel => [...root.querySelectorAll(sel)].map(e => [e.scrollLeft, e.scrollTop])) : null;
    const out = render.apply(this, arguments);
    if(root && saved) selectors.forEach((sel, i) => [...root.querySelectorAll(sel)].forEach((e, j) => {
      const p = saved[i][j];
      if(p && (p[0] || p[1])){ e.scrollLeft = p[0]; e.scrollTop = p[1]; }
    }));
    return out;
  };
}
renderBoard = keepScrollAcross(renderBoard, 'kanbanView', ['.kanban', '.kcol', '.kcol-body']);
renderList = keepScrollAcross(renderList, 'listView', ['.lv-scroll', '.list-view']);

// ═══════ BOARD SCROLL AXIS LOCK ═══════
// The board scrolls both ways in one box, so a trackpad swipe that is not
// perfectly straight drifted diagonally — scrolling down a column slid the
// board sideways, and reading across the stages crept down. A swipe now
// locks to the direction it starts in and keeps it until the fingers (and
// the momentum after them) stop. A wheel event already on one axis — every
// mouse wheel, and shift + wheel — is left to the browser untouched.
(function lockBoardScrollAxis(){
  const view = document.getElementById('kanbanView');
  if(!view) return;
  const IDLE_MS = 160;
  let axis = null, lastAt = 0;
  view.addEventListener('wheel', e => {
    if(e.ctrlKey) return; // pinch-zoom
    const board = e.target.closest && e.target.closest('.kanban');
    if(!board) return;
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? board.clientHeight : 1;
    const dx = e.deltaX * unit, dy = e.deltaY * unit;
    const now = e.timeStamp || performance.now();
    if(!axis || now - lastAt > IDLE_MS) axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    lastAt = now;
    if(!dx || !dy) return; // already straight: native scrolling, smoothing and chaining
    e.preventDefault();
    if(axis === 'x'){ board.scrollLeft += dx; return; }
    const before = board.scrollTop;
    board.scrollTop += dy;
    // Past the board's own bottom or top the page takes the rest, as it would natively.
    const left = dy - (board.scrollTop - before);
    if(Math.abs(left) >= 1) window.scrollBy(0, left);
  }, { passive:false });
})();

// ═══════ LIST VIEW SCROLL AFFORDANCE ═══════
// The table is wider than any screen. Without a visible edge on the side that
// still has content, the box looks finished and nobody thinks to scroll it —
// which is exactly how 14 columns end up feeling like 6.
function wireListScroll(){
  const box = document.querySelector('#listView .lv-scroll');
  const sc = box && box.querySelector('.list-view');
  if(!box || !sc) return;

  const sync = () => {
    const selTh = sc.querySelector('th.lv-sel');
    if(selTh) box.style.setProperty('--lv-sel-w', selTh.getBoundingClientRect().width + 'px');
    const hidden = sc.scrollWidth - sc.clientWidth;
    box.classList.toggle('can-scroll-x', hidden > 4);
    box.classList.toggle('has-more-x', hidden - sc.scrollLeft > 4);
    box.classList.toggle('is-scrolled-x', sc.scrollLeft > 2);
    const hint = document.getElementById('lvScrollHint');
    if(hint) hint.textContent = hidden > 4
      ? `${Math.round(hidden)}px more to the right — shift + scroll, or drag the bar`
      : '';
  };

  sc.addEventListener('scroll', () => { sync(); positionListFilterPop(); }, { passive:true });
  // A vertical wheel over a table that only scrolls sideways does nothing on a
  // mouse without a tilt wheel — the commonest way this reads as "broken".
  // Translate it, but only while there is somewhere left to go, so the page
  // still scrolls normally once the table hits its edge.
  sc.addEventListener('wheel', e => {
    if(e.deltaX || e.shiftKey) return;
    const hidden = sc.scrollWidth - sc.clientWidth;
    if(hidden <= 4) return;
    const room = e.deltaY > 0 ? hidden - sc.scrollLeft : sc.scrollLeft;
    // Only claim the gesture when the table itself cannot scroll vertically;
    // otherwise a tall table would refuse to scroll down at all.
    if(sc.scrollHeight - sc.clientHeight > 4) return;
    if(room <= 0) return;
    e.preventDefault();
    sc.scrollLeft += e.deltaY;
  }, { passive:false });

  if(window.ResizeObserver){
    const ro = new ResizeObserver(sync);
    ro.observe(sc);
    const t = sc.querySelector('table');
    if(t) ro.observe(t);
  }
  sync();
  positionListFilterPop();
}

// The filter dropdown lives inside a `th`, and the table is now a scroll
// container — an absolutely positioned pop would be clipped by it the moment
// it hung past the edge. Lifting it to `position:fixed` and placing it against
// the trigger's own rect lets it sit over the table, and clamps it into the
// viewport so a right-hand column's menu is never half off-screen.
function positionListFilterPop(){
  const pop = document.querySelector('#listView .lv-filter-pop');
  if(!pop) return;
  const th = pop.closest('th');
  const btn = th && th.querySelector('.lv-filter-btn');
  const sc = document.querySelector('#listView .list-view');
  if(!btn || !sc) return;

  const b = btn.getBoundingClientRect();
  const box = sc.getBoundingClientRect();
  // Scrolled out of the table's own viewport: nothing to anchor to.
  if(b.right < box.left - 1 || b.left > box.right + 1){ pop.style.visibility = 'hidden'; return; }
  pop.style.visibility = '';

  const w = pop.offsetWidth || 200, h = pop.offsetHeight || 260;
  const pad = 8;
  let left = Math.min(b.left, window.innerWidth - w - pad);
  let top = b.bottom + 4;
  // Flip above the trigger rather than run off the bottom of the window.
  if(top + h > window.innerHeight - pad) top = Math.max(pad, b.top - h - 4);
  pop.style.left = Math.max(pad, left) + 'px';
  pop.style.top = top + 'px';
}
addEventListener('resize', positionListFilterPop);
// Capture phase so it also fires for the page scroll that moves the whole table.
addEventListener('scroll', positionListFilterPop, true);

// ═══════ FOLLOW-UPS VIEW (date-grouped, calendar-style) ═══════
const FU_GROUP_DEFS = [
  { key:'overdue', label:'⚠️ Overdue' },
  { key:'today', label:'📅 Today' },
  { key:'tomorrow', label:'🌤️ Tomorrow' },
  { key:'week', label:'🗓️ This Week' },
  { key:'later', label:'📆 Later' }
];
// Which stages to show (empty = every stage — same "toggle into a Set" convention as the List
// view's column filters) and which end of each day-bucket to read first. The buckets themselves
// stay: they are already a coarse sort by urgency, and collapsing overdue/today/tomorrow into one
// flat list would bury "how overdue" under "how soon" for anything not yet due.
let fuStageFilter = new Set();
let fuSortDesc = false;
function passesFuStageFilter(l){ return !fuStageFilter.size || fuStageFilter.has(l.stageId); }
function toggleFuStage(stageId){
  if(fuStageFilter.has(stageId)) fuStageFilter.delete(stageId); else fuStageFilter.add(stageId);
  renderFollowups();
}
function setFuSort(desc){
  if(fuSortDesc === desc) return;
  fuSortDesc = desc;
  renderFollowups();
}
function followupBuckets(list){
  const now = Date.now();
  const startOfToday = new Date(new Date().setHours(0,0,0,0)).getTime();
  const startOfTomorrow = startOfToday + 86400000;
  const startOfDayAfter = startOfTomorrow + 86400000;
  const startOfNextWeek = startOfToday + 7*86400000;
  const buckets = { overdue:[], today:[], tomorrow:[], week:[], later:[] };
  list.forEach(l=>{
    const t = l.followUpAt;
    if(t < now) buckets.overdue.push(l);
    else if(t < startOfTomorrow) buckets.today.push(l);
    else if(t < startOfDayAfter) buckets.tomorrow.push(l);
    else if(t < startOfNextWeek) buckets.week.push(l);
    else buckets.later.push(l);
  });
  Object.values(buckets).forEach(arr=>arr.sort((a,b)=> fuSortDesc ? b.followUpAt-a.followUpAt : a.followUpAt-b.followUpAt));
  return buckets;
}
function fuControlsHtml(list){
  const inUse = stages.filter(s => list.some(l => l.stageId === s.id));
  if(!inUse.length) return '';
  const stageChips = inUse.map(s=>{
    const on = !fuStageFilter.size || fuStageFilter.has(s.id);
    const n = list.filter(l=>l.stageId===s.id).length;
    return `<button type="button" class="fu-fchip${on?' on':''}" style="--sc:${s.color}" onclick="toggleFuStage('${s.id}')">${escapeHtml(s.name)}<span class="fu-n">${n}</span></button>`;
  }).join('');
  return `<div class="fu-controls">
    <div class="fu-fchips">${stageChips}</div>
    <div class="fu-sortbar" role="group" aria-label="Sort follow-ups">
      <button type="button" class="fu-sbtn${fuSortDesc?'':' on'}" aria-pressed="${!fuSortDesc}" onclick="setFuSort(false)">Most overdue first</button>
      <button type="button" class="fu-sbtn${fuSortDesc?' on':''}" aria-pressed="${fuSortDesc}" onclick="setFuSort(true)">Least overdue first</button>
    </div>
  </div>`;
}
// The badge counts leads that need a person NOW (critical or high) — one number that means
// "open the queue", instead of every follow-up due at some point today.
function updateFollowupBadge(){
  const urgent = leads.filter(l => !isBusinessLead(l) && isUrgentUi(l));
  // The count sits on Follow-ups in the rail, so it is visible from every
  // console rather than only from this page's header.
  if(window.AppNav) window.AppNav.setBadge('followups', urgent.length);
}

// Reasons whose time is a due time (show it); the rest carry when something last happened.
const DUE_KEYS = new Set(['promise_overdue', 'team_owes', 'followup_overdue', 'visit_outcome', 'hold_due', 'window_closing']);
const QUEUE_GROUPS = [
  { key:'critical', label:'🔴 Do now', hint:'Promised and overdue, or the reply window is closing' },
  { key:'high',     label:'🟠 Today',  hint:'Waiting on the team' },
  { key:'medium',   label:'🟡 This week', hint:'Keep the deal moving' }
];
function queueRowHtml(l, a){
  const stage = stageById(l.stageId);
  const waUrl = waHref(l.phone);
  return `<div class="fu-row q-row ${a.severity}" onclick="openDetail('${l.id}')">
    <div class="fu-row-main">
      <div class="fu-name-row">
        <span class="fu-name">${escapeHtml(l.name)}</span>
        ${stage?`<span class="stage-pill sm" style="background:${stage.color}22;color:color-mix(in oklab, ${stage.color} 58%, var(--ink))">${escapeHtml(stage.name)}</span>`:''}
      </div>
      <div class="q-what">${escapeHtml(a.label)}</div>
      ${a.detail ? `<div class="fu-note">${escapeHtml(a.detail)}</div>` : ''}
    </div>
    <div class="fu-row-side">
      ${a.at && DUE_KEYS.has(a.key) ? `<div class="fu-time ${a.severity==='critical'?'overdue':'today'}">${escapeHtml(fmtDue(a.at))}</div>` : ''}
      <button class="fu-action-btn done" onclick="event.stopPropagation();openFollowUpLogModal('${l.id}')" title="Log what you did">✓</button>
      ${waUrl?`<a class="fu-wa-btn" href="${waUrl}" target="_blank" rel="noopener" onclick="event.stopPropagation()">💬</a>`:''}
    </div>
  </div>`;
}
function actionQueueHtml(list){
  const items = list.filter(l => !isBusinessLead(l)).map(l => ({ l, a: topAttentionUi(l) })).filter(x => x.a && SEV_RANK[x.a.severity] >= SEV_RANK.medium);
  if(!items.length) return '<div class="q-empty">✓ Nothing needs a person right now.</div>';
  return QUEUE_GROUPS.map(g => {
    const rows = items.filter(x => x.a.severity === g.key).sort((x, y) => (x.a.at || Infinity) - (y.a.at || Infinity));
    if(!rows.length) return '';
    return `<div class="fu-group">
      <div class="fu-group-hdr q-${g.key}">${g.label} <span class="fu-count">${rows.length}</span><span class="q-hint">${g.hint}</span></div>
      <div class="fu-rows">${rows.map(x => queueRowHtml(x.l, x.a)).join('')}</div>
    </div>`;
  }).join('');
}
function followupRowHtml(l, bucketKey){
  const stage = stageById(l.stageId);
  // Prefer the denormalized lastNote (on the parent) — the follow-ups view
  // renders leads whose full notes[] subcollection hasn't been loaded.
  const latest = l.lastNote || (l.notes||[]).slice().sort((a,b)=>b.createdAt-a.createdAt)[0] || null;
  const waUrl = waHref(l.phone);
  const fuDate = new Date(l.followUpAt);
  const timeLabel = (bucketKey==='today' || bucketKey==='overdue')
    ? fuDate.toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'})
    : fuDate.toLocaleString([], {month:'short', day:'numeric', hour:'2-digit', minute:'2-digit'});
  // "Overdue" on its own only ever said WHEN it was due, never how overdue it now is — the exact
  // complaint. relativeFollowUpText already exists for the lead-detail spotlight (line ~1667);
  // reused here rather than a second implementation of the same day/hour math.
  const rel = relativeFollowUpText(l.followUpAt);
  return `<div class="fu-row" onclick="openDetail('${l.id}')">
    <div class="fu-row-main">
      <div class="fu-name-row">
        <span class="fu-name">${escapeHtml(l.name)}</span>
        ${stage?`<span class="stage-pill sm" style="background:${stage.color}22;color:color-mix(in oklab, ${stage.color} 58%, var(--ink))">${escapeHtml(stage.name)}</span>`:''}
        ${isSellerLead(l)?`<span class="stage-pill sm fu-seller-pill">Seller</span>`:''}
      </div>
      <div class="fu-meta">
        ${l.phone?`<span>📞 ${escapeHtml(l.phone)}</span>`:''}
        ${l.propertyInterest?`<span>🏠 ${escapeHtml(l.propertyInterest)}</span>`:''}
        ${l.budget?`<span>💰 ${escapeHtml(l.budget)}</span>`:''}
      </div>
      <div class="fu-note ${latest?'':'empty'}">${latest ? `“${escapeHtml(latest.text)}” <span class="fu-note-time">— ${timeAgo(latest.createdAt)}</span>` : 'No notes yet'}</div>
    </div>
    <div class="fu-row-side">
      <div class="fu-time-wrap">
        <div class="fu-time ${bucketKey}">${escapeHtml(rel)}</div>
        <div class="fu-time-exact">${timeLabel}</div>
      </div>
      <button class="fu-action-btn done" onclick="event.stopPropagation();openFollowUpLogModal('${l.id}')" title="Log follow-up">✓</button>
      <button class="fu-action-btn remove" onclick="event.stopPropagation();removeFollowUp('${l.id}')" title="Remove follow-up">✕</button>
      ${waUrl?`<a class="fu-wa-btn" href="${waUrl}" target="_blank" rel="noopener" onclick="event.stopPropagation()">💬</a>`:''}
    </div>
  </div>`;
}
function renderFollowups(){
  const wrap = document.getElementById('followupsView');
  const queue = `<div class="q-wrap"><div class="q-title">Needs a person</div>${actionQueueHtml(filteredLeads)}</div>`;
  const openStages = l => { const k = stageKindOfId(l.stageId); return k !== 'won' && k !== 'lost'; };
  const withFollowup = filteredLeads.filter(l=>l.followUpAt && openStages(l));
  if(!withFollowup.length){
    wrap.innerHTML = `<div class="fu-wrap">${queue}<div class="nores"><div class="nores-i">📅</div><div class="nores-t">No follow-ups scheduled</div><div class="nores-sub">Set one from a lead\'s Notes &amp; Follow-ups section.</div></div></div>`;
    return;
  }
  // The stage filter is scoped to this view's own list, on top of whatever the page's own
  // scope/focus/search bar already narrowed filteredLeads to.
  const shown = withFollowup.filter(passesFuStageFilter);
  const controls = fuControlsHtml(withFollowup);
  if(!shown.length){
    wrap.innerHTML = `<div class="fu-wrap">${queue}<div class="q-title">Follow-up calendar</div>${controls}<div class="nores"><div class="nores-i">📅</div><div class="nores-t">No follow-ups in the selected stages</div></div></div>`;
    return;
  }
  const buckets = followupBuckets(shown);
  const groupsHtml = FU_GROUP_DEFS.map(g=>{
    const arr = buckets[g.key];
    if(!arr.length) return '';
    return `<div class="fu-group">
      <div class="fu-group-hdr ${g.key}">${g.label} <span class="fu-count">${arr.length}</span></div>
      <div class="fu-rows">${arr.map(l=>followupRowHtml(l, g.key)).join('')}</div>
    </div>`;
  }).join('');
  wrap.innerHTML = `<div class="fu-wrap">${queue}<div class="q-title">Follow-up calendar</div>${controls}${groupsHtml}</div>`;
}

// A person moving a lead. Lost and On hold ask why (and until when) first — that reason is
// what the dashboard, the AI and whoever picks the lead up next rely on.
function changeStage(id, stageId, opts = {}){
  const l = leads.find(x=>x.id===id);
  if(!l) return;
  const toKind = stageKindOfId(stageId);
  if(l.stageId !== stageId && (toKind === 'lost' || toKind === 'hold') && !opts.reason){
    openStageReasonModal(id, stageId, opts);
    applyFilters();
    if(currentDetailId===id) renderDetailStageRow(l);
    return;
  }
  const stageChanged = l.stageId !== stageId;
  const now = Date.now();
  if(stageChanged){
    const oldStage = stageById(l.stageId);
    const newStage = stageById(stageId);
    const P = window.crmPipeline;
    let why = '';
    if(toKind === 'lost' && opts.reason) why = ` (${escapeHtml((P && P.LOST_REASONS[opts.reason]) || opts.reason)})`;
    if(toKind === 'hold' && opts.reason) why = ` (${escapeHtml((P && P.HOLD_REASONS[opts.reason]) || opts.reason)}${opts.until ? ', revisit '+escapeHtml(fmtDue(opts.until)) : ''})`;
    if(oldStage && newStage){
      addHistory(l, 'stage', `Stage changed from <b>${escapeHtml(oldStage.name)}</b> to <b>${escapeHtml(newStage.name)}</b>${why}`);
    }
    // Denormalized onto the parent doc (same write, no extra read/write) so
    // the Dashboard's computeDashboardMetrics can tell "moved to stage X
    // today" apart from a note/follow-up update without reading history.
    l.prevStageId = l.stageId;
    l.stageChangedAt = now;
    // Who decided: the AI does not override a person's choice until the lead says something new.
    l.stageChangedBy = currentUserEmail || 'team';
    markReached(l, stageId, now);
    const fromKind = stageKindOfId(l.stageId);
    if(fromKind === 'lost' && toKind !== 'lost') l.lostReason = null;
    if(fromKind === 'hold' && toKind !== 'hold'){ l.holdReason = null; l.holdUntil = null; }
    if(toKind === 'lost'){ l.lostReason = opts.reason || l.lostReason || 'other'; }
    if(toKind === 'hold'){
      l.holdReason = opts.reason || 'other';
      l.holdUntil = opts.until || null;
      if(opts.until){ l.followUpAt = opts.until; l.followUpBy = currentUserEmail || 'team'; l.followUpSetAt = now; l.followUpNote = 'Revisit — the lead asked to be contacted around now'; }
    }
    if(toKind === 'lost' || toKind === 'won'){ l.followUpAt = null; }
  }
  l.stageId = stageId;
  l.updatedAt = now;
  l.updatedBy = currentUserEmail || l.updatedBy || null;
  if(stageChanged) l.lastActionType = 'stage';
  persistLead(l);
  // Bulk actions change many leads and redraw once at the end.
  if(opts.silent) return;
  applyFilters();
  if(currentDetailId===id){ renderDetailStageRow(l); renderHistory(l); renderStandSection(l); renderFollowUpSpotlight(l);
    // A day picked and not saved stays, unless the move itself changed the follow-up.
    if(!noteFuChanged() || String(l.followUpAt || '') !== document.getElementById('noteFollowUpDate').dataset.shownFor) renderNoteFollowUpFields(l); }
}

// ── Reason for Lost / On hold ──
let stageReasonDraft = null;
function openStageReasonModal(leadId, stageId, opts = {}){
  const P = window.crmPipeline;
  const kind = stageKindOfId(stageId);
  // Bulk: one reason for every selected lead.
  const bulk = Array.isArray(opts.leadIds) && opts.leadIds.length ? opts.leadIds : null;
  const l = bulk ? { name: `${bulk.length} lead${bulk.length === 1 ? '' : 's'}`, ai: null } : leads.find(x=>x.id===leadId);
  if(!P || !l) return;
  stageReasonDraft = { leadId, leadIds: bulk, stageId, kind };
  const reasons = kind === 'lost' ? P.LOST_REASONS : P.HOLD_REASONS;
  const pre = opts.reasonHint || (kind === 'lost' ? (l.ai && l.ai.lostReason) : (l.ai && l.ai.holdReason)) || '';
  const verb = bulk && bulk.length > 1 ? 'are' : 'is';
  document.getElementById('srTitle').textContent = kind === 'lost' ? `Why ${verb} ${l.name} lost?` : `Why ${verb} ${l.name} on hold?`;
  document.getElementById('srReason').innerHTML = Object.entries(reasons).map(([k, v]) => `<option value="${k}" ${k===pre?'selected':''}>${escapeHtml(v)}</option>`).join('');
  document.getElementById('srUntilRow').style.display = kind === 'hold' ? '' : 'none';
  const hint = opts.untilHint || (l.ai && l.ai.holdUntil) || null;
  document.getElementById('srUntil').value = hint ? toDateInputValue(new Date(hint)) : '';
  document.getElementById('srErr').classList.remove('show');
  document.getElementById('stageReasonModal').classList.add('open');
}
function closeStageReasonModal(){
  document.getElementById('stageReasonModal').classList.remove('open');
  stageReasonDraft = null;
}
function saveStageReason(){
  const d = stageReasonDraft;
  if(!d) return;
  const reason = document.getElementById('srReason').value;
  let until = null;
  if(d.kind === 'hold'){
    const v = document.getElementById('srUntil').value;
    if(v){
      until = new Date(`${v}T10:00:00`).getTime();
      if(until < Date.now()){ const e = document.getElementById('srErr'); e.textContent = 'Pick a revisit date in the future.'; e.classList.add('show'); return; }
    }
  }
  closeStageReasonModal();
  if(d.leadIds){ bulkApplyStage(d.leadIds, d.stageId, { reason, until }); return; }
  changeStage(d.leadId, d.stageId, { reason, until });
  showToast(d.kind === 'lost' ? 'Moved to Lost' : 'Moved to On hold');
}

// ── The AI's verdict on a lead: accept, dismiss, undo, re-check ──
function patchLeadAi(l, fields){
  // Local copy first so the page updates now; the snapshot confirms.
  l.ai = l.ai || {};
  Object.entries(fields).forEach(([path, value]) => {
    const parts = path.split('.').slice(1);
    let o = l.ai;
    parts.slice(0, -1).forEach(p => { o[p] = o[p] || {}; o = o[p]; });
    o[parts[parts.length-1]] = value;
  });
  if(window.crmFirebase && window.crmFirebase.updateLeadAi) window.crmFirebase.updateLeadAi(l.id, fields);
}
function acceptAiSuggestion(id){
  const l = leads.find(x=>x.id===id);
  const s = l && l.ai && l.ai.suggestion;
  if(!s) return;
  const stageId = stageIdForKey(s.stage);
  if(!stageId) return;
  patchLeadAi(l, { 'ai.suggestion': null });
  changeStage(id, stageId, { reasonHint: l.ai.lostReason || l.ai.holdReason, untilHint: l.ai.holdUntil });
}
function dismissAiSuggestion(id){
  const l = leads.find(x=>x.id===id);
  const s = l && l.ai && l.ai.suggestion;
  if(!s) return;
  patchLeadAi(l, { 'ai.suggestion': null, [`ai.dismissed.${s.stage}`]: Date.now() });
  addHistory(l, 'field', `Dismissed the AI's suggestion to move to <b>${escapeHtml((window.crmPipeline && window.crmPipeline.stageDef(s.stage) || {}).name || s.stage)}</b>`);
  refreshAll();
  if(currentDetailId===id){ renderStandSection(l); renderHistory(l); }
}
function undoAiMove(id){
  const l = leads.find(x=>x.id===id);
  const m = l && l.ai && l.ai.lastMove;
  if(!m) return;
  const back = m.fromStageId && stageById(m.fromStageId) ? m.fromStageId : stageIdForKey(m.from);
  if(!back) return;
  // Remember the undo so the AI does not make the same move again without a new message.
  patchLeadAi(l, { 'ai.lastMove': null, [`ai.dismissed.${m.to}`]: Date.now() });
  changeStage(id, back, { reason: l.lostReason || l.holdReason || 'other' });
  showToast('Move undone');
}
let recheckingIds = new Set();
async function recheckLead(id){
  if(recheckingIds.has(id)) return;
  recheckingIds.add(id);
  const l = leads.find(x=>x.id===id);
  if(l && currentDetailId===id) renderStandSection(l);
  try{
    const idToken = await window.crmAuth.getIdToken();
    const res = await fetch('/api/tailortalk?action=ai-lead', { method:'POST', headers:{ 'Content-Type':'application/json', 'Authorization':'Bearer '+idToken }, body: JSON.stringify({ leadId: id }) });
    const data = await res.json().catch(()=>({}));
    noteAiReadIssue(id, res, data);
    if(!res.ok || data.ok === false) showToast(data.error ? `Re-check failed: ${data.error}` : (data.skipped ? `Skipped: ${data.skipped}` : 'Re-check failed'));
    else if(data.skipped) showToast(`🤖 Not read: ${data.skipped}`);
    else showToast(data.moved ? `🤖 Moved to ${(window.crmPipeline.stageDef(data.moved.to)||{}).name}` : data.suggested ? '🤖 AI has a suggestion' : '🤖 Checked — no change');
  } catch(e){
    showToast('Re-check failed — check your connection');
  } finally {
    recheckingIds.delete(id);
    const cur = leads.find(x=>x.id===id);
    if(cur && currentDetailId===id) renderStandSection(cur);
  }
}
// ═══════ A NOTE IS EVIDENCE, SO IT GETS READ ═══════
//
// The AI's case file has always carried the team's last eight notes. Nothing
// ever ASKED it to look again. Every run was started by TailorTalk — a webhook,
// the nightly sync, or somebody pressing Re-check — so an agent who took a
// call and typed "he wants Saturday instead of Thursday" changed nothing at
// all until the lead happened to send a WhatsApp message. For a lead typed in
// by hand, that is never.
//
// Every note asks for a read now. Deliberately NOT forced: the evidence key in
// _lead-ai.js already covers the notes, so a note that says something new costs
// one read and a note that repeats what is known costs nothing.
async function nudgeAiAfterNote(leadId, from = ' from your note'){
  const l = leads.find(x => x.id === leadId);
  if(!l || isBusinessLead(l) || recheckingIds.has(leadId)) return;
  recheckingIds.add(leadId);
  if(currentDetailId === leadId) renderStandSection(l);
  try{
    const idToken = await window.crmAuth.getIdToken();
    const res = await fetch('/api/tailortalk?action=ai-lead', { method:'POST', headers:{ 'Content-Type':'application/json', 'Authorization':'Bearer '+idToken }, body: JSON.stringify({ leadId, force: false }) });
    const data = await res.json().catch(()=>({}));
    // Quiet by design: they asked to save a note, not to run the AI. Only a real
    // change to the lead is worth interrupting the work they were doing.
    if(res.ok && data.ok !== false){
      if(data.moved) showToast(`🤖 Moved to ${(window.crmPipeline.stageDef(data.moved.to)||{}).name}${from}`);
      else if(data.siteVisit) showToast(`🤖 Site visit updated${from}`);
      else if(data.followUp) showToast(`🤖 Follow-up updated${from}`);
    }
    noteAiReadIssue(leadId, res, data);
  } catch(e){
    // The note is saved either way. A read that did not happen is not worth an
    // error box over what they were actually doing.
  } finally {
    recheckingIds.delete(leadId);
    const cur = leads.find(x => x.id === leadId);
    if(cur && currentDetailId === leadId) renderStandSection(cur);
  }
}
// ═══════ A LEAD NOBODY HAS READ YET IS READ WHEN IT IS OPENED ═══════
//
// The AI reads a lead when something NEW arrives on it (a message, a note, Re-check). A lead whose
// chat came in before automation was switched on — or while the AI was blocked — had nothing new
// after that, so it sat at "Not read by the AI yet" for good, still in New though the lead had
// asked for a site visit (9 Nov 2026). Opening such a lead now asks for its first read: once per
// lead, only while automation is on, never for a lead the AI already read.
//
// Why a read did not happen (rate limit, daily cap, a closed lead…) is not always saved on the
// lead, so it is kept here for the card's footer instead of being lost.
const aiReadIssue = new Map();   // leadId → reason the last read from this page did not happen
const aiFirstReadAsked = new Set();
function noteAiReadIssue(id, res, data){
  if(!res.ok || (data && data.ok === false)) aiReadIssue.set(id, (data && (data.error || data.skipped)) || 'the read did not go through');
  else if(data && data.skipped && data.skipped !== 'nothing new since the last read') aiReadIssue.set(id, 'skipped: ' + data.skipped);
  else aiReadIssue.delete(id);
}
function firstAiReadOnOpen(l){
  if(!l || !leadAutomation.enabled || aiFirstReadAsked.has(l.id) || recheckingIds.has(l.id)) return;
  const ai = l.ai || {};
  if(ai.at || ai.error || isBusinessLead(l)) return;
  if(!(isTtLead(l) || (l.noteCount || 0) > 0)) return;
  aiFirstReadAsked.add(l.id);
  nudgeAiAfterNote(l.id, ' — first AI read');
}
function markHandledUi(id, what){
  const l = leads.find(x=>x.id===id);
  if(!l) return;
  addHistory(l, 'followed-up', `Handled: <b>${escapeHtml(what)}</b>`);
  l.updatedAt = Date.now();
  l.updatedBy = currentUserEmail || l.updatedBy || null;
  l.lastActionType = 'signal-handled';
  persistLead(l);
  refreshAll();
  if(currentDetailId===id){ renderStandSection(l); renderTtSection(l); renderHistory(l); }
  showToast('✓ Marked handled');
}
function markVisitedUi(id){
  const l = leads.find(x => x.id === id);
  const stageId = stageIdForKey('visit_done');
  if(stageId) changeStage(id, stageId);
  // Close the visit out as well. Moving the lead to Visit done while its visit
  // row still reads "Agreed - 20 Sept" is the CRM contradicting itself on the
  // same screen, and it leaves the attention rule asking "did the site visit
  // happen?" about a visit somebody has just said happened.
  if(l){
    const v = window.crmPipeline.visitOf(l);
    if(v.status !== 'done') writeVisit(l, v.at || Date.now(), 'done', v.property);
    // The most useful thing anyone learns that day is how the visit went — ask now, not two
    // days later when the feedback reminder fires.
    openFollowUpLogModal(id, 'How did the visit go?');
  }
}

// ═══════ THE SITE VISIT — ITS OWN DATE, AND RESCHEDULABLE ═══════
//
// The follow-up is when WE ring. The site visit is when everyone stands on the
// property. They are rarely the same day — you call on Thursday to confirm a
// Saturday viewing — and until now only the calling date could be edited: the
// viewing lived inside the AI's verdict, where no person could touch it and
// every AI run rewrote it whole.
//
// Both ends work now. The AI moves it from the conversation or from a team
// note, an agent moves it by hand here, and whoever moved it last is recorded,
// so the policy can leave a person's date alone until the lead says something
// new. "He rang and asked for Saturday instead" is one edit, not a note and a
// hope that somebody reads it.
//
// There is deliberately no future-date rule, unlike the follow-up: a visit is
// very often recorded AFTER it happened, which is the whole point of Done.
let visitEditId = null;
let svAvail = null;          // the team's day, for the date being scheduled

const RSVP_WORD = { accepted: 'coming', declined: 'cannot make it', tentative: 'maybe', needsAction: 'no reply yet' };

function visitAgentsOf(l){ return Array.isArray(l.siteVisitAgents) ? l.siteVisitAgents : []; }
function visitRepliesOf(l){ return Array.isArray(l.siteVisitReplies) ? l.siteVisitReplies : []; }
function replyOf(l, email){
  return visitRepliesOf(l).find(x => String(x.email).toLowerCase() === String(email).toLowerCase()) || null;
}
function replyFor(l, email){ const r = replyOf(l, email); return r ? r.status : 'needsAction'; }
function replyReason(l, email){ const r = replyOf(l, email); return (r && r.reason) || ''; }
/** Is the person signed in one of the agents sent on this visit? */
function iAmOnVisit(l){
  const me = String(currentUserEmail || '').toLowerCase();
  return !!me && visitAgentsOf(l).some(e => String(e).toLowerCase() === me);
}
/** Anyone sent on this visit who has turned it down. This is the message to the office. */
function visitDecliners(l){
  return visitAgentsOf(l).filter(e => replyFor(l, e) === 'declined');
}

function visitRowHtml(l){
  const P = window.crmPipeline;
  const v = P.visitOf(l);
  const said = [P.VISIT_STATUS[v.status] || '', l.siteVisitMode === 'remote' ? 'by phone' : '', v.property, v.at && fmtDue(v.at)]
    .filter(Boolean).join(' \u00b7 ');
  const agents = visitAgentsOf(l);
  const who = agents.map(e => {
    const st = replyFor(l, e);
    const why = replyReason(l, e);
    const name = escapeHtml(window.crmMentions.displayName(e) || e);
    // The reason is on the chip itself, because "Pradeep can't" without the
    // why makes somebody open Google to find out what to do about it.
    return `<span class="sv-who ${st}" title="${name} \u2014 ${RSVP_WORD[st]}${why ? ': ' + escapeHtml(why) : ''}">${name}</span>`;
  }).join('');
  const reasons = agents.map(e => ({ e, why: replyReason(l, e), st: replyFor(l, e) }))
    .filter(x => x.why && x.st === 'declined')
    .map(x => `<span class="sv-why">${escapeHtml(window.crmMentions.displayName(x.e) || x.e)}: \u201c${escapeHtml(x.why)}\u201d</span>`).join('');
  return `<div class="st-row sv"><span class="st-label">Site visit</span>
    <span class="sv-val${said ? '' : ' none'}">${said ? escapeHtml(said) : 'No date yet'}
      ${who ? `<span class="sv-team">${who}</span>` : ''}
      ${v.at && !agents.length ? '<span class="sv-by warn">nobody assigned yet</span>' : ''}
      ${visitConfirmedHtml(l, v)}
    </span>
    <span class="st-item-acts"><button type="button" class="tt-btn${v.at && !agents.length ? '' : ' quiet'}" onclick="openVisitEditor('${l.id}')">${!v.at ? 'Schedule' : agents.length ? 'Reschedule' : 'Assign agent'}</button>${v.at && v.status !== 'cancelled' && v.status !== 'done' ? `<button type="button" class="tt-btn" onclick="openVisitMessage('${l.id}')" title="The WhatsApp confirmation for the client, written from the property">💬 Confirmation</button><button type="button" class="tt-btn" onclick="openVisitMessage('${l.id}','team')" title="The visit for the team's site-visits WhatsApp group: client, number, property and time">👥 Team</button>` : ''}</span>
    ${reasons ? `<div class="sv-reasons">${reasons}</div>` : ''}
    ${myAnswerHtml(l, v)}
  </div>`;
}

// The client answered the visit reminder with "Confirmed" / "ok" (lead.siteVisitConfirmedAt, set by
// the server from the WhatsApp reply). Only for THIS visit: given after it was booked (or, with no
// booking time, in the week before it) — not one left over from a visit since moved.
function visitConfirmedHtml(l, v){
  const at = l.siteVisitConfirmedAt;
  if(!at || !v.at || v.status === 'cancelled' || at < (v.setAt || v.at - 7 * 86400000) || at > v.at + 86400000) return '';
  return `<span class="sv-by ok" title="${escapeHtml(fmtWhen(at))}">✓ Confirmed the visit by WhatsApp · ${escapeHtml(fmtDay(at))}</span>`;
}

// The agent's own answer, on the lead, for whoever is signed in. The same act
// as answering the invitation in Gmail \u2014 it writes to the same Google event,
// so the two can never disagree. Shown only to somebody actually sent on it:
// accepting on a colleague's behalf would put a yes on the board that nobody
// has agreed to.
function myAnswerHtml(l, v){
  if(!iAmOnVisit(l) || !v.at || v.status === 'cancelled' || v.status === 'done') return '';
  const mine = replyFor(l, currentUserEmail);
  const why = replyReason(l, currentUserEmail);
  const said = mine === 'accepted' ? 'You are going.'
    : mine === 'declined' ? `You said you cannot make it${why ? ': \u201c' + escapeHtml(why) + '\u201d' : '.'}`
    : 'You are on this visit \u2014 can you make it?';
  return `<div class="sv-mine ${mine}">
    <span>${said}</span>
    <span class="sv-mine-acts">
      ${mine !== 'accepted' ? `<button type="button" class="tt-btn" onclick="answerVisit('${l.id}','accepted')">${mine === 'declined' ? 'Actually, I can go' : 'I can go'}</button>` : ''}
      ${mine !== 'declined' ? `<button type="button" class="tt-btn quiet" onclick="declineVisit('${l.id}')">Can\u2019t make it</button>` : ''}
    </span>
  </div>`;
}

// The client's WhatsApp confirmation, from the booking: the client, the time, the property booked (or the
// lead's one linked property), the agent sent — shared-assets/site-visit.js writes it from the property.
const VISIT_HOST_SKIP = /^(sales|admin|info|office|accounts|support|hello|team|contact)$/i;
async function openVisitMessage(id, mode){
  const l = leads.find(x => x.id === id);
  if(!l) return;
  if(!window.openSiteVisitDialog) return showToast('Still loading — try again in a moment');
  const props = await loadInventory();
  const v = window.crmPipeline.visitOf(l);
  const linked = (l.propertyCodes || []).map(c => props.find(p => p.id === c || leadHasPropertyCode(p, c))).filter(Boolean);
  const key = v.property || (linked.length === 1 ? (propertyCodeOf(linked[0]) || linked[0].name) : '');
  const name = e => window.crmMentions.displayName(e) || e;
  const team = teamRoster().filter(e => !VISIT_HOST_SKIP.test(e.split('@')[0])).map(e => ({ email: e, name: name(e) }));
  const sent = visitAgentsOf(l).find(e => !VISIT_HOST_SKIP.test(String(e).split('@')[0]));
  window.openSiteVisitDialog({
    properties: props, propertyKey: key, name: l.name || '', phone: l.phone || '',
    at: v.at || 0, team, host: sent ? name(sent) : '', toast: showToast, mode: mode || 'client'
  });
}
const leadHasPropertyCode = (p, c) => { const k = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); return !!c && (k(p.propertyCode) === k(c) || k(p.id) === k(c)); };
window.openVisitMessage = openVisitMessage;

let answeringVisit = false;
function answerVisit(id, response, reason){
  if(answeringVisit) return;
  const l = leads.find(x => x.id === id);
  if(!l) return;
  answeringVisit = true;
  window.crmAuth.getIdToken().then(token => fetch('/api/tailortalk?action=calendar', {
    method:'POST', headers:{ 'Content-Type':'application/json', 'Authorization':'Bearer '+token },
    body: JSON.stringify({ op:'respond', leadId: id, response: response, reason: reason || '' })
  })).then(r => r.json()).then(d => {
    answeringVisit = false;
    if(!d || !d.ok){ showToast((d && d.error) || 'Could not send your answer'); return; }
    const cur = leads.find(x => x.id === id);
    if(!cur) return;
    cur.siteVisitReplies = d.replies || [];
    // The reasons this lead needs a person were worked out before this answer
    // existed, so they have to be thrown away rather than redrawn.
    forgetAttention(id);
    renderStandSection(cur);
    applyFilters();
    showToast(response === 'accepted' ? '\u2713 You are going \u2014 the office has been told' : 'The office has been told you cannot make it');
  }).catch(() => { answeringVisit = false; showToast('Could not reach the calendar service'); });
}

// A refusal without a reason leaves the office guessing whether to send
// somebody else or move the whole thing, so it asks \u2014 and takes a blank
// answer rather than trapping anybody who is in a hurry.
function declineVisit(id){
  const why = prompt('Why can\u2019t you make it? The office sees this on the lead.', '');
  if(why === null) return;
  answerVisit(id, 'declined', String(why).trim().slice(0, 300));
}

// ═══════ SCHEDULING A SITE VISIT ═══════
//
// Everything needed to send somebody to a property, on one screen, without
// leaving the lead: when, who goes, which property, and what the office wants
// them to know. The agents' calendars are shown while you pick, because the
// question "is Swami free at four" is the one that decides the time, and going
// to look it up somewhere else is how it stops being checked at all.
//
// What the agents get is a real Google invitation they can accept or decline
// from their phone \u2014 with the client's number, the seller's number, the
// address and the office's notes in it. Their answer comes back here.
function openVisitEditor(id){
  visitEditId = id;
  const l = leads.find(x => x.id === id);
  if(!l) return;
  closeVisitEditor(true);
  // Draw the form FIRST. It used to wait on the inventory, and an inventory
  // read that never settles — Firestore's daily quota runs out on this project
  // — meant the button produced nothing at all: no form, no spinner, no error.
  // The inventory only fills one dropdown, so it can arrive late.
  document.body.insertAdjacentHTML('beforeend', visitSchedulerHtml(l));
  // The property: typed for — its code, its title or anything in its details — not scrolled for.
  if(window.PinPropertyPicker) window.PinPropertyPicker.attach(document.getElementById('svProp'), {
    lookup: v => v && v !== '__free' ? (inventory || []).find(p => (propertyCodeOf(p) || p.name) === v) || null : null,
    placeholder: 'Type a code, a name, an area, BHK… or pick'
  });
  const d = document.getElementById('svDate');
  if(d) d.focus();
  loadVisitAvailability();
  if(!inventory) loadInventory().then(() => fillVisitProperties(l));
}

// The property list, once it turns up. Keeps whatever was already chosen.
function fillVisitProperties(l){
  const sel = document.getElementById('svProp');
  if(!sel || visitEditId !== l.id) return;
  const chosen = sel.value;
  const v = window.crmPipeline.visitOf(l);
  sel.innerHTML = visitPropertyOptions(v.property);
  if(chosen && chosen !== '__loading') sel.value = chosen;
  onVisitPropertyPicked();
}

function visitPropertyOptions(current){
  // Coded properties first: an agent quotes a code, not a row id.
  const props = (inventory || []).slice()
    .sort((a,b) => (propertyCodeOf(b) ? 1 : 0) - (propertyCodeOf(a) ? 1 : 0))
    .map(p => { const c = propertyCodeOf(p); const label = [c, p.name].filter(Boolean).join(' \u00b7 ');
      return `<option value="${escapeHtml(c || p.name || '')}"${(c || p.name) === current ? ' selected' : ''}>${escapeHtml(label)}</option>`; })
    .join('');
  const freeText = current && !(inventory || []).some(p => (propertyCodeOf(p) || p.name) === current);
  return `<option value="">${inventory ? '\u2014 pick from the inventory \u2014' : inventoryFailed ? '\u2014 could not read the inventory \u2014 reopen to retry' : '\u2014 loading the inventory\u2026 \u2014'}</option>`
    + props
    + `<option value="__free"${freeText ? ' selected' : ''}>Something not in the inventory\u2026</option>`;
}
function closeVisitEditor(keepId){
  const el = document.getElementById('svSheet');
  if(el) el.remove();
  if(!keepId) visitEditId = null;
  svAvail = null;
}

function visitSchedulerHtml(l){
  const P = window.crmPipeline;
  const v = P.visitOf(l);
  const d = v.at ? new Date(v.at) : (() => { const x = new Date(Date.now() + 86400000); x.setHours(11, 0, 0, 0); return x; })();
  const dv = `${d.getFullYear()}-${pad2(d.getMonth()+1)}-${pad2(d.getDate())}`;
  const tv = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const chosen = visitAgentsOf(l);
  const roster = teamRoster();
  const mins = l.siteVisitMinutes || 60;

  const opts = ['requested','scheduled','done','cancelled']
    .map(k => `<option value="${k}"${v.status === k ? ' selected' : ''}>${escapeHtml(P.VISIT_STATUS[k])}</option>`).join('');
  const freeText = v.property && !(inventory || []).some(p => (propertyCodeOf(p) || p.name) === v.property);

  return `<div class="cal-sheet" id="svSheet" role="dialog" aria-modal="true" aria-label="Schedule a site visit">
    <div class="cal-sheet-in sv-sheet">
      <h3>Site visit \u00b7 ${escapeHtml(l.name || 'Lead')}</h3>
      <div class="cm-when">
        <div><label for="svDate">Day</label><input id="svDate" type="date" value="${dv}" onchange="loadVisitAvailability()"></div>
        <div><label for="svTime">Time</label><input id="svTime" type="time" value="${tv}" onchange="renderVisitAvailability()"></div>
        <div><label for="svMins">Minutes</label><select id="svMins">
          ${[30,60,90,120].map(m => `<option value="${m}"${m === mins ? ' selected' : ''}>${m}</option>`).join('')}
        </select></div>
      </div>

      <label>What kind of visit</label>
      <div class="sv-mode">
        <label class="cm-p"><input type="radio" name="svMode" value="in_person" ${l.siteVisitMode === 'remote' ? '' : 'checked'}> Somebody goes there</label>
        <label class="cm-p"><input type="radio" name="svMode" value="remote" ${l.siteVisitMode === 'remote' ? 'checked' : ''}> By phone \u2014 call and coordinate</label>
      </div>

      <label>Who is going</label>
      <div class="sv-agents" id="svAgents">${roster.map(e => {
        const name = escapeHtml(window.crmMentions.displayName(e) || e);
        const on = chosen.some(x => String(x).toLowerCase() === e);
        return `<label class="cm-p sv-agent" data-email="${escapeHtml(e)}">
          <input type="checkbox" value="${escapeHtml(e)}"${on ? ' checked' : ''} onchange="renderVisitAvailability()">
          <span class="sv-agent-n">${name}</span><span class="sv-agent-free" data-for="${escapeHtml(e)}"></span></label>`;
      }).join('')}</div>
      <div class="sv-hint" id="svAvailNote">Checking the team\u2019s calendars\u2026</div>

      <label for="svProp">Property</label>
      <select id="svProp" onchange="onVisitPropertyPicked()">${visitPropertyOptions(v.property)}</select>
      <input id="svPropFree" type="text" placeholder="Where is it?" maxlength="120"
        value="${freeText ? escapeHtml(v.property) : ''}"${freeText ? '' : ' hidden'}>

      <label for="svNotes">Notes for the agent</label>
      <textarea id="svNotes" rows="2" maxlength="900" placeholder="Gate code, what to carry, what the client asked about\u2026">${escapeHtml(l.siteVisitNotes || '')}</textarea>

      <label for="svStatus">Where it stands</label>
      <select id="svStatus">${opts}</select>

      <div class="cal-sheet-err" id="svErr"></div>
      <div class="cal-sheet-acts">
        <button type="button" class="tt-btn" id="svGo" onclick="saveVisitEdit('${l.id}')">${v.at ? 'Update and re-invite' : 'Send the invitation'}</button>
        ${v.at ? `<button type="button" class="tt-btn quiet" onclick="cancelVisit('${l.id}')">Call it off</button>` : ''}
        <button type="button" class="tt-btn quiet" onclick="closeVisitEditor()">Close</button>
      </div>
    </div></div>`;
}

function onVisitPropertyPicked(){
  const sel = document.getElementById('svProp');
  const free = document.getElementById('svPropFree');
  free.hidden = sel.value !== '__free';
  if(sel.value === '__free') free.focus();
}

function chosenVisitAgents(){
  return [...document.querySelectorAll('#svAgents input:checked')].map(i => i.value);
}
function visitWhenChosen(){
  const d = document.getElementById('svDate'), t = document.getElementById('svTime');
  return d && t ? parseFollowUpRaw(d.value, t.value) : null;
}

// The team's day for the date being scheduled. One call, then the free/busy
// marks re-render as the time is nudged, without asking Google again.
function loadVisitAvailability(){
  const note = document.getElementById('svAvailNote');
  const day = document.getElementById('svDate');
  if(!note || !day || !day.value) return;
  svAvail = null;
  note.textContent = 'Checking the team\u2019s calendars\u2026';
  const from = new Date(day.value + 'T00:00:00').getTime();
  window.crmAuth.getIdToken().then(token => fetch('/api/tailortalk?action=calendar', {
    method:'POST', headers:{ 'Content-Type':'application/json', 'Authorization':'Bearer '+token },
    body: JSON.stringify({ op:'day', from: from, to: from + 86400000 })
  })).then(r => r.json()).then(d => {
    if(d && d.ok){ svAvail = d.people || []; }
    else { svAvail = 'unavailable'; note.textContent = d && d.hint ? d.hint : (d && d.error) || 'Could not read the calendars \u2014 you can still book.'; }
    renderVisitAvailability();
  }).catch(() => { svAvail = 'unavailable'; note.textContent = 'Could not reach the calendars \u2014 you can still book.'; renderVisitAvailability(); });
}

function renderVisitAvailability(){
  const note = document.getElementById('svAvailNote');
  if(!note) return;
  const at = visitWhenChosen();
  const mins = Number((document.getElementById('svMins') || {}).value || 60);
  document.querySelectorAll('.sv-agent-free').forEach(el => { el.textContent = ''; el.className = 'sv-agent-free'; });
  if(!Array.isArray(svAvail) || !at) return;

  let clashes = 0, onLeave = 0;
  document.querySelectorAll('.sv-agent').forEach(row => {
    const email = row.getAttribute('data-email');
    const person = svAvail.find(p => String(p.person).toLowerCase() === email);
    const mark = row.querySelector('.sv-agent-free');
    if(!person){ mark.textContent = '?'; mark.className = 'sv-agent-free unknown'; return; }
    if(person.error){ mark.textContent = 'calendar unreadable'; mark.className = 'sv-agent-free unknown'; return; }
    const covers = e => Date.parse(e.start) < at + mins*60000 && Date.parse(e.end) > at;
    // Leave first, and said as leave. Booking somebody who is away is not a
    // clash to shrug at: Google can be set to auto-decline invitations during
    // out-of-office, so it comes back as a refusal the agent never made.
    const away = (person.events || []).filter(e => e.away && covers(e))[0];
    if(away){
      mark.textContent = 'on leave';
      mark.className = 'sv-agent-free away';
      if(row.querySelector('input').checked) onLeave++;
      return;
    }
    const busy = (person.events || []).filter(e => e.busy && !e.allDay && covers(e));
    if(busy.length){
      mark.textContent = 'busy \u00b7 ' + busy[0].title.slice(0, 22);
      mark.className = 'sv-agent-free busy';
      if(row.querySelector('input').checked) clashes++;
    } else {
      const place = (person.events || []).filter(e => e.whereWorking && covers(e))[0];
      mark.textContent = place ? place.whereWorking : 'free';
      mark.className = 'sv-agent-free ok';
    }
  });
  // A clash is not refused \u2014 the office may know the other thing can move \u2014
  // but it is said plainly before the invitations go out.
  note.textContent = onLeave
    ? (onLeave === 1 ? 'Somebody you have picked is on leave then' : onLeave + ' of the people you have picked are on leave then')
      + ' \u2014 Google may refuse the invitation on their behalf.'
    : clashes
      ? clashes + (clashes === 1 ? ' person you have picked is' : ' people you have picked are') + ' busy then. You can still send it.'
      : 'Free/busy is from each agent\u2019s own calendar at the time you pick.';
  note.className = 'sv-hint' + (onLeave ? ' bad' : clashes ? ' warn' : '');
}

function writeVisit(l, at, status, property, agents, notes, minutes, mode){
  const P = window.crmPipeline;
  const before = P.visitOf(l);
  const beforeAgents = visitAgentsOf(l).join(',');
  const now = Date.now();
  // Every visit that HAPPENED is kept (visitsDone), not only the latest booking: a lead who saw
  // ANR003 on Monday and books MADA0001 for Friday has still visited ANR003 — the campaign lists
  // ("visited ANR003 in the last 7 days") read this. At most the last 20.
  const doneRec = v => v && v.status === 'done' && v.at ? { at: v.at, property: v.property || null } : null;
  const keepDone = x => {
    if (!x) return;
    const list = Array.isArray(l.visitsDone) ? l.visitsDone.slice() : [];
    if (!list.some(y => y.at === x.at && String(y.property || '') === String(x.property || ''))) list.push(x);
    l.visitsDone = list.sort((a, b) => a.at - b.at).slice(-20);
  };
  keepDone(doneRec(before));
  keepDone(doneRec({ at, status, property }));
  l.siteVisitAt = at;
  l.siteVisitStatus = status;
  l.siteVisitProperty = property || null;
  // A new invitation resets the answers, and so does moving the old one: a yes
  // to last Tuesday is not a yes to this Saturday. Google is told to re-ask
  // everybody at the same time (syncVisitEvent), so the two agree.
  const timeMoved = at !== before.at;
  if(agents !== undefined || timeMoved){
    if(agents !== undefined) l.siteVisitAgents = agents;
    l.siteVisitReplies = visitAgentsOf(l).map(e => ({ email: e, status: 'needsAction' }));
  }
  if(notes !== undefined) l.siteVisitNotes = notes || null;
  if(minutes !== undefined) l.siteVisitMinutes = minutes;
  if(mode !== undefined) l.siteVisitMode = mode;
  // Who moved it last is what tells the policy to leave this date alone until
  // the lead says something new \u2014 see the site-visit block in _lead-policy.js.
  l.siteVisitBy = currentUserEmail || 'team';
  l.siteVisitSetAt = now;
  l.updatedAt = now;
  l.updatedBy = currentUserEmail || l.updatedBy || null;
  const nowAgents = visitAgentsOf(l).join(',');
  forgetAttention(l.id);
  if(at !== before.at || status !== before.status || nowAgents !== beforeAgents){
    const said = (P.VISIT_STATUS[status] || 'not planned').toLowerCase();
    const when = at ? ` \u2014 <b>${escapeHtml(fmtDue(at))}</b>` : '';
    const was = before.at && at && before.at !== at ? ` (was ${escapeHtml(fmtDue(before.at))})` : '';
    const sent = visitAgentsOf(l).length
      ? ' \u00b7 ' + visitAgentsOf(l).map(e => escapeHtml(window.crmMentions.displayName(e) || e)).join(', ') : '';
    addHistory(l, 'visit', `Site visit ${escapeHtml(said)}${when}${was}${sent}`);
  }
  closeVisitEditor();
  renderStandSection(l);
  renderHistory(l);
  applyFilters();
  persistLead(l);
  pushVisitToCalendar(l.id);
}

function saveVisitEdit(id){
  const l = leads.find(x => x.id === id);
  if(!l) return;
  const err = document.getElementById('svErr');
  const status = document.getElementById('svStatus').value;
  const sel = document.getElementById('svProp');
  const property = sel.value === '__free' ? document.getElementById('svPropFree').value.trim() : sel.value;
  const notes = document.getElementById('svNotes').value.trim();
  const minutes = Number(document.getElementById('svMins').value) || 60;
  const agents = chosenVisitAgents();
  const at = visitWhenChosen();
  const mode = (document.querySelector('input[name=svMode]:checked') || {}).value === 'remote' ? 'remote' : 'in_person';

  const fail = m => { err.textContent = m; err.classList.add('show'); };
  // A viewing with no day is a viewing nobody turns up to. "Asked for" is the
  // one standing that legitimately has no date yet \u2014 they have said yes and the
  // time is still to be agreed \u2014 and a cancelled one needs no date at all.
  if(!at && status !== 'requested' && status !== 'cancelled'){
    return fail('Pick a day for the visit, or set it to "Asked for" until a time is agreed.');
  }
  if(at && status === 'scheduled' && !agents.length){
    return fail('Pick who is going. An invitation with nobody on it tells nobody anything.');
  }
  writeVisit(l, at, status, property, agents, notes, minutes, mode);
  // Said once the server has answered (pushVisitToCalendar), not before.
  showToast(agents.length
    ? `Visit saved \u2014 sending the invitation\u2026`
    : (at ? `Site visit ${fmtDue(at)}` : 'Site visit updated'));
}

// The invitation itself, sent by the server: it works out whose event it is,
// whether this is new, moved or called off, and pulls the seller's name and
// number off the property so the agent has them at the gate.
//
// Quiet on failure, and deliberately so: the visit is already saved in the
// CRM, which is the record that matters. A Workspace not set up yet must not
// produce an error box every time somebody books a viewing.
function pushVisitToCalendar(leadId){
  if(!window.crmAuth || !window.crmAuth.getIdToken) return;
  const l = leads.find(x => x.id === leadId);
  // The page already has the inventory loaded, so it sends the property with
  // the request rather than making the server look it up: this tenant runs
  // close to its daily Firestore read quota.
  const code = l && window.crmPipeline.visitOf(l).property;
  const prop = code ? (inventory || []).find(p => (propertyCodeOf(p) || p.name) === code) : null;
  const property = prop ? { contactName: prop.contactName || null, contactNumber: prop.contactNumber || null,
    location: prop.location || null, propertyCode: propertyCodeOf(prop) || null } : null;
  window.crmAuth.getIdToken().then(function(token){
    return fetch('/api/tailortalk?action=calendar', {
      method:'POST',
      headers:{ 'Content-Type':'application/json', 'Authorization':'Bearer '+token },
      // The visit just saved goes with the request — the server books from it, not from a copy the
      // save may not have reached yet.
      body: JSON.stringify({ op:'visit', leadId: leadId, property: property, visit: l ? {
        siteVisitAt: l.siteVisitAt || null, siteVisitStatus: l.siteVisitStatus || null, siteVisitProperty: l.siteVisitProperty || null,
        siteVisitAgents: visitAgentsOf(l), siteVisitNotes: l.siteVisitNotes || null,
        siteVisitMinutes: l.siteVisitMinutes || null, siteVisitMode: l.siteVisitMode || null } : null })
    });
  }).then(function(r){ return r.json(); }).then(function(d){
    const names = (l ? visitAgentsOf(l) : []).map(e => window.crmMentions.displayName(e) || e).join(', ');
    if(d && d.ok && d.eventId && Array.isArray(d.agents) && d.agents.length){
      const cur = leads.find(x => x.id === leadId);
      if(cur){ cur.calendarEventId = d.eventId; cur.calendarEventOwner = d.owner; }
      showToast(`\u2713 Invitation sent to ${names || d.agents.join(', ')}`);
    } else if(names && !(d && d.notReady)){
      showToast(`Visit saved, but the invitation did not go out \u2014 tell ${names} directly`);
    }
  }).catch(function(){
    const names = (l ? visitAgentsOf(l) : []).map(e => window.crmMentions.displayName(e) || e).join(', ');
    if(names) showToast(`Visit saved, but the invitation could not be sent \u2014 tell ${names} directly`);
  });
}

// Has anybody turned the visit down? Google does not push that to us \u2014 its
// channels need a public endpoint and renewal, and there is no serverless
// function left to give one \u2014 so the answers are collected when the lead is
// opened. That is the moment somebody is looking anyway.
function refreshVisitReplies(leadId){
  const l = leads.find(x => x.id === leadId);
  if(!l || !l.calendarEventId || !visitAgentsOf(l).length) return;
  if(!window.crmAuth || !window.crmAuth.getIdToken) return;
  window.crmAuth.getIdToken().then(function(token){
    return fetch('/api/tailortalk?action=calendar', {
      method:'POST', headers:{ 'Content-Type':'application/json', 'Authorization':'Bearer '+token },
      body: JSON.stringify({ op:'replies', leadId: leadId })
    });
  }).then(function(r){ return r.json(); }).then(function(d){
    if(!d || !d.ok || !Array.isArray(d.replies)) return;
    const cur = leads.find(x => x.id === leadId);
    if(!cur) return;
    const was = JSON.stringify(cur.siteVisitReplies || []);
    cur.siteVisitReplies = d.replies;
    if(JSON.stringify(d.replies) === was) return;
    // A refusal that arrived since this lead was last drawn is new information,
    // and the cached reasons predate it.
    forgetAttention(leadId);
    if(currentDetailId === leadId) renderStandSection(cur);
    applyFilters();
  }).catch(function(){ /* nothing to show is better than an error box */ });
}

function cancelVisit(id){
  const l = leads.find(x => x.id === id);
  if(!l) return;
  // It sits next to "Update and re-invite" on a phone, and it emails everyone invited.
  if(!confirm('Call off this visit? Everyone invited will be told.')) return;
  const v = window.crmPipeline.visitOf(l);
  writeVisit(l, null, 'cancelled', v.property, [], l.siteVisitNotes, l.siteVisitMinutes);
  showToast('Site visit called off \u2014 everyone invited has been told');
}

// The site visit has its own box at the top of the lead, not a row buried in
// the panel below. Closed leads do not get one: there is nothing to send
// anybody to.
function renderVisitSection(l){
  const sec = document.getElementById('dpVisitSec');
  const el = document.getElementById('dpVisit');
  if(!sec || !el) return;
  const kind = stageKindOfId(l.stageId);
  if(isBusinessLead(l) || kind === 'won' || kind === 'lost'){ sec.hidden = true; return; }
  sec.hidden = false;
  el.innerHTML = visitRowHtml(l);
}

// ── "Where this lead stands" on the lead page ──
const standMoreOpen = new Set();   // leads whose folded reasons are open: a redraw keeps them so
function renderStandSection(l){
  renderVisitSection(l);
  if(currentDetailId === l.id) renderFollowUpSpotlight(l);   // the two share the follow-up: never one without the other
  if(!l.aiSummary) renderAiSummary(l);   // its empty line shows the next step
  const sec = document.getElementById('dpStandSec');
  const el = document.getElementById('dpStand');
  if(!sec || !el) return;
  if(isBusinessLead(l)){ sec.hidden = true; return; }
  sec.hidden = false;
  const P = window.crmPipeline;
  const ai = l.ai || {};
  const stage = stageById(l.stageId);
  const kind = stageKindOfId(l.stageId);
  const parts = [];

  const rule = stage ? stageRuleOf(stage) : '';
  let why = '';
  if(kind === 'lost' && l.lostReason) why = P.LOST_REASONS[l.lostReason] || l.lostReason;
  if(kind === 'hold') why = [l.holdReason && P.HOLD_REASONS[l.holdReason], l.holdUntil && `revisit ${fmtDue(l.holdUntil)}`].filter(Boolean).join(' · ');
  const age = P.stageAge(l, stages);
  const ageText = age ? (age.days === 0 ? 'since today' : `for ${age.days} day${age.days === 1 ? '' : 's'}`) : '';
  const ageCls = age && age.over ? (age.farOver ? ' farover' : ' over') : '';
  parts.push(`<div class="st-head">
    <div class="st-stage"><span class="kcol-dot" style="background:${stage ? stage.color : '#999'}"></span><b>${escapeHtml(stage ? stage.name : 'No column')}</b>${ageText ? `<span class="st-age${ageCls}" title="${age && age.target != null ? escapeHtml('Usually ' + age.target + ' days or fewer') : ''}">${ageText}</span>` : ''}${rule ? `<span class="st-rule">${escapeHtml(rule)}</span>` : ''}</div>
    ${why ? `<div class="st-why">${escapeHtml(why)}</div>` : ''}
    ${milestoneTrailHtml(l)}
  </div>`);
  const mention = myOpenMention(l);
  if(mention){
    parts.push(`<div class="st-item mention">
      <div class="st-item-main"><div class="st-item-t">@ ${escapeHtml(window.crmMentions.displayName(mention.by || '') || 'Someone')} mentioned you</div><div class="st-item-d">“${escapeHtml(mention.text || '')}” · ${timeAgo(mention.at)}</div></div>
      <div class="st-item-acts"><button type="button" class="tt-btn" onclick="markMentionDone('${l.id}')">Done</button></div>
    </div>`);
  }

  const step = nextStepOf(l);
  const stepIsTeam = step && (step.cls === 'team' || step.cls === 'overdue');
  if(step && !isBareFollowUp(l, step)) parts.push(`<div class="st-step ${step.cls}${stepIsTeam ? ' with-acts' : ''}"><span class="st-label">Next step</span><span>${escapeHtml(step.text)}${step.due ? `<span class="st-due"> · ${escapeHtml(fmtDue(step.due))}</span>` : ''}</span>${stepIsTeam ? `<span class="st-item-acts"><button type="button" class="tt-btn" onclick="openFollowUpLogModal('${l.id}')">Log follow-up</button><button type="button" class="tt-btn quiet" onclick="markHandledUi('${l.id}', ${escapeHtml(JSON.stringify(step.text))})">Done</button></span>` : ''}</div>`);

  // Everything that needs a person, with the action that settles it.
  const attn = attentionFor(l).filter(a => a.key !== 'ai_suggestion' && !(stepIsTeam && STEP_KEYS.has(a.key)));
  if(attn.length){
    const rows = attn.map(a => {
      const btns = [];
      if(a.key === 'visit_outcome') btns.push(`<button type="button" class="tt-btn" onclick="markVisitedUi('${l.id}')">They visited</button>`);
      // A campaign reply is answered by talking to them. An opt-out, "stop offers" or "not this
      // one" is only acknowledged: the server has already acted on it.
      const r = a.key === 'campaign_reply' ? cmpOpenReply(l) : null;
      const rm = r ? cmpReplyMeta(r.action, l) : null;
      if(rm && rm.info){
        btns.push(`<button type="button" class="tt-btn quiet" onclick="markHandledUi('${l.id}', ${escapeHtml(JSON.stringify(a.label))})">Noted</button>`);
        return `<div class="st-item ${a.severity} info">
          <div class="st-item-main"><div class="st-item-t">${escapeHtml(a.label)}</div><div class="st-item-d">${a.detail ? escapeHtml(a.detail) + ' · ' : ''}${escapeHtml(rm.aside)}</div></div>
          <div class="st-item-acts">${btns.join('')}</div>
        </div>`;
      }
      if(r){
        const tel = String(l.phone || '').replace(/[^\d+]/g, ''), wa = waHref(l.phone);
        if(tel) btns.push(`<a class="tt-btn" href="tel:${escapeHtml(tel)}" onclick="noteCallStarted('${l.id}')">📞 Call</a>`);
        if(wa) btns.push(`<a class="tt-btn" href="${escapeHtml(wa)}" target="_blank" rel="noopener">💬 WhatsApp</a>`);
      }
      if(a.key.startsWith('signal:') || ['campaign_reply','waiting_for_team','escalated','flagged','promise_overdue','team_owes','window_closing','followup_overdue','visit_unscheduled','feedback_due','negotiation_stalled','hold_due','lead_silent','visit_outcome'].includes(a.key)) if(!stepIsTeam || a.key === 'campaign_reply') btns.push(`<button type="button" class="tt-btn" onclick="openFollowUpLogModal('${l.id}')">Log follow-up</button>`);
      if(a.key === 'stale') btns.push(`<button type="button" class="tt-btn" onclick="changeStage('${l.id}','${stageIdForKey('lost')}')">Close as lost</button>`);
      btns.push(`<button type="button" class="tt-btn quiet" onclick="markHandledUi('${l.id}', ${escapeHtml(JSON.stringify(a.label))})">Handled</button>`);
      return `<div class="st-item ${a.severity}">
        <div class="st-item-main"><div class="st-item-t">${escapeHtml(a.label)}</div>${a.detail ? `<div class="st-item-d">${escapeHtml(a.detail)}</div>` : ''}</div>
        <div class="st-item-acts">${btns.join('')}</div>
      </div>`;
    });
    // Most urgent first (computeAttention sorts): two on show, the rest one tap away.
    const rest = rows.length > 3 ? rows.splice(2) : [];
    parts.push(`<div class="st-attn">${rows.join('')}${rest.length ? `<details class="st-more"${standMoreOpen.has(l.id) ? ' open' : ''} ontoggle="standMoreOpen[this.open?'add':'delete']('${l.id}')"><summary>${rest.length} more to look at</summary>${rest.join('')}</details>` : ''}</div>`);
  }

  if(ai.suggestion && ai.suggestion.stage && stageKeyOfId(l.stageId) !== ai.suggestion.stage){
    const def = P.stageDef(ai.suggestion.stage);
    parts.push(`<div class="st-suggest">
      <div class="st-item-main"><div class="st-item-t"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> AI suggests: ${escapeHtml(def ? def.name : ai.suggestion.stage)}</div><div class="st-item-d">${escapeHtml(ai.suggestion.evidence || '')}${ai.suggestion.why ? ` · not moved automatically: ${escapeHtml(ai.suggestion.why)}` : ''}</div></div>
      <div class="st-item-acts"><button type="button" class="tt-btn" onclick="acceptAiSuggestion('${l.id}')">Move to ${escapeHtml(def ? def.name : ai.suggestion.stage)}</button><button type="button" class="tt-btn quiet" onclick="dismissAiSuggestion('${l.id}')">Keep ${escapeHtml(stage ? stage.name : 'as is')}</button></div>
    </div>`);
  }
  if(ai.lastMove && Date.now() - ai.lastMove.at < 7*86400000 && l.stageId === stageIdForKey(ai.lastMove.to)){
    const from = P.stageDef(ai.lastMove.from), to = P.stageDef(ai.lastMove.to);
    parts.push(`<div class="st-moved">
      <div>🤖 Moved from <b>${escapeHtml(from ? from.name : ai.lastMove.from)}</b> to <b>${escapeHtml(to ? to.name : ai.lastMove.to)}</b> ${timeAgo(ai.lastMove.at)}<div class="st-item-d">${escapeHtml(ai.lastMove.evidence || '')}</div></div>
      <div class="st-item-acts"><button type="button" class="tt-btn quiet" onclick="undoAiMove('${l.id}')">Undo</button></div>
    </div>`);
  }

  const checking = recheckingIds.has(l.id);
  const canRead = isTtLead(l) || (l.noteCount || 0) > 0;
  // A failed read is always shown — also when the AI has never read the lead successfully, which
  // used to say "Not read by the AI yet" and hide why (9 Nov 2026).
  const failed = ai.error ? `<b style="color:var(--danger,#c0392b)">⚠️ AI read failed${ai.errorAt ? ' ' + timeAgo(ai.errorAt) : ''}: ${escapeHtml(ai.error)}</b>` : '';
  const issue = !failed && aiReadIssue.has(l.id) ? `<b style="color:var(--danger,#c0392b)">⚠️ AI could not read it: ${escapeHtml(aiReadIssue.get(l.id))}</b>` : '';
  const aiWhy = failed || issue;
  const read = ai.at ? `AI read this lead ${timeAgo(ai.at)}${ai.confidence ? ' · ' + ai.confidence + ' confidence' : ''}${aiWhy ? ' · ' + aiWhy : ''}`
    : (aiWhy || (checking ? 'The AI is reading this lead…' : canRead ? (leadAutomation.enabled ? 'Not read by the AI yet' : 'Not read by the AI yet — lead automation is off (⋮ menu)') : 'No chat or notes for the AI to read'));
  parts.push(`<div class="st-foot"><span>${read}</span>${canRead ? `<button type="button" class="tt-btn quiet" ${checking?'disabled':''} onclick="recheckLead('${l.id}')">${checking ? 'Reading…' : 'Re-check'}</button>` : ''}</div>`);
  el.innerHTML = parts.join('');
}

// ═══════ WHATSAPP CAMPAIGNS ON THE LEAD PAGE ═══════
//
// Which campaigns reached this lead, what they said back and what that meant, and the two switches
// that keep them out: "No offers" (Marketing — new listings, price drops; visit reminders and
// feedback still go) and "No WhatsApp messages at all". The section is not in crm.html: it is placed
// here, after Lead Info, the first time a lead opens, so the Campaigns feature stays removable in
// one piece.
//
// A lead with no campaigns and no opt-out gets only the switches, on one quiet line — enough to
// honour "please don't message me" said on a call, without a heading over nothing.
const CMP_LOG_SHOWN = 4;
const cmpLogExpanded = new Set();
const cmpOptBusy = new Set();
const CMP_STATUS = { sent: 'Sent', failed: 'Failed', replied: 'Replied' };
function cmpSectionEl(){
  let sec = document.getElementById('dpCmpSec');
  if(sec) return sec;
  const before = document.getElementById('dpMatchSec') || document.getElementById('dpTtSec');
  if(!before || !before.parentNode) return null;
  sec = document.createElement('div');
  sec.className = 'sec cmpl-sec';
  sec.id = 'dpCmpSec';
  sec.hidden = true;
  before.parentNode.insertBefore(sec, before);
  // On a wide screen its place is under the lead's details, not beside the matches.
  const cols = document.getElementById('dpCols'), info = document.getElementById('dpInfoSec');
  if(cols && info) info.after(sec);
  renderLeadTabs();
  return sec;
}
// "No messages at all" includes no offers, so while it is on the offers switch shows on and rests.
function cmpSwitchesHtml(l, compact){
  const all = waOptedOut(l), mk = waNoOffers(l), busy = cmpOptBusy.has(l.id);
  const one = (scope, on, locked, title, hint) => `<label class="cmpl-switch${compact ? ' compact' : ''}" data-scope="${scope}">
    <input type="checkbox" role="switch" ${on ? 'checked' : ''} ${busy || locked ? 'disabled' : ''} onchange="setWaOptOut('${l.id}', this.checked, '${scope}')" aria-describedby="cmplHint-${scope}">
    <span class="cmpl-switch-t">${title}</span>
    <span class="cmpl-switch-s" id="cmplHint-${scope}">${busy ? 'Saving…' : escapeHtml(hint)}</span>
  </label>`;
  return `<div class="cmpl-switches${compact ? ' compact' : ''}">`
    + one('marketing', mk, all, 'No offers (Marketing)',
        all ? 'Covered by “no WhatsApp messages at all”' : mk ? waOptOutWhy(l, 'marketing') + ' · visit messages still go' : 'Offers and new listings leave this lead out; visit messages still go')
    + one('all', all, false, 'No WhatsApp messages at all',
        all ? waOptOutWhy(l) : 'Every campaign leaves this lead out, visit reminders too')
    + '</div>';
}
// A reply's meaning in the history. An "ok" to a visit reminder is the client confirming the visit.
function cmpMeansOf(e, m){
  return e.action === 'ack' && /visit|remind|confirm/i.test(`${e.template || ''} ${e.name || ''}`) ? 'Confirmed the visit' : m.means;
}
function renderCampaignSection(l){
  if(l && l.id === currentDetailId) renderLeadWant(l);
  const sec = cmpSectionEl();
  if(!sec) return;
  const log = (Array.isArray(l.campaignLog) ? l.campaignLog : []).filter(e => e && (e.name || e.template));
  const optedOut = waOptedOut(l), noOffers = waNoOffers(l);
  if(!log.length && !noOffers && !l.siteVisitConfirmedAt){
    // Nothing to message on, nothing to say.
    if(!l.phone){ sec.hidden = true; sec.innerHTML = ''; return; }
    sec.hidden = false;
    sec.classList.add('compact');
    sec.innerHTML = `<div class="cmpl-compact"><span class="cmpl-compact-l">📣 No WhatsApp campaigns yet</span>${cmpSwitchesHtml(l, true)}</div>`;
    return;
  }
  sec.hidden = false;
  sec.classList.remove('compact');
  const open = cmpOpenReply(l);
  const A = window.leadAttention;
  const callAt = open && A && A.replyCallAt ? A.replyCallAt(open) : null;
  const expanded = cmpLogExpanded.has(l.id);
  const shown = expanded ? log : log.slice(0, CMP_LOG_SHOWN);
  const rows = shown.map(e => {
    const st = CMP_STATUS[e.status] ? e.status : 'sent';
    const m = e.reply ? cmpReplyMeta(e.action, l) : null;
    const isOpen = !!(open && e.status === 'replied' && open.campaignId === e.id);
    const link = e.id
      ? `<button type="button" class="cmpl-name" onclick="openCampaignFromLead('${escapeHtml(e.id)}')" title="Open this campaign on the Campaigns screen">${escapeHtml(e.name || e.template)}</button>`
      : `<span class="cmpl-name">${escapeHtml(e.name || e.template)}</span>`;
    const flag = !isOpen ? '' : m.info ? ' · <b class="info">not noted yet</b>'
      : ` · <b>needs a person</b>${callAt ? ` · call at ${escapeHtml(A.callAtText(callAt))}` : ''}`;
    return `<li class="cmpl-row${isOpen ? (m.info ? ' open info' : ' open') : ''}">
      <div class="cmpl-top">${link}<span class="cmpl-st ${st}">${CMP_STATUS[st]}</span></div>
      <div class="cmpl-sub">${e.template ? `<code>${escapeHtml(e.template)}</code>` : ''}${e.at ? `<span title="${escapeHtml(fmtWhen(e.at))}">${escapeHtml(fmtDay(e.at))} · ${timeAgo(e.at)}</span>` : ''}</div>
      ${e.reply ? `<div class="cmpl-reply"><q>${escapeHtml(e.reply)}</q><span class="cmpl-means">${escapeHtml(cmpMeansOf(e, m))}${e.replyAt ? ' · ' + timeAgo(e.replyAt) : ''}${flag}</span></div>` : ''}
    </li>`;
  }).join('');
  const more = log.length > CMP_LOG_SHOWN
    ? `<button type="button" class="cmpl-more" onclick="toggleCampaignLog('${l.id}')">${expanded ? 'Show fewer' : `Show all ${log.length}`}</button>` : '';
  const sent = log.length, replied = log.filter(e => e.status === 'replied').length;
  sec.innerHTML = `<div class="sec-title"><span class="sec-ico t-green" aria-hidden="true"><i class="fa-solid fa-bullhorn"></i></span><span class="sec-t">WhatsApp campaigns</span></div>
    ${optedOut ? `<div class="cmpl-optout" role="note">🚫 <b>Not messaged on WhatsApp.</b> ${escapeHtml(waOptOutWhy(l))}. Campaigns leave this lead out.</div>`
      : noOffers ? `<div class="cmpl-optout mk" role="note">🔕 <b>No offers.</b> ${escapeHtml(waOptOutWhy(l, 'marketing'))}. Visit reminders and feedback messages still go.</div>` : ''}
    ${l.siteVisitConfirmedAt ? `<div class="cmpl-confirmed">✓ Confirmed the visit by WhatsApp · <span title="${escapeHtml(fmtWhen(l.siteVisitConfirmedAt))}">${escapeHtml(fmtDay(l.siteVisitConfirmedAt))}</span></div>` : ''}
    ${log.length ? `<div class="cmpl-count">${sent} campaign${sent === 1 ? '' : 's'}${replied ? ` · ${replied} replied` : ''}</div><ul class="cmpl-list">${rows}</ul>${more}` : ''}
    ${cmpSwitchesHtml(l, false)}`;
}
function toggleCampaignLog(id){
  if(cmpLogExpanded.has(id)) cmpLogExpanded.delete(id); else cmpLogExpanded.add(id);
  const l = leads.find(x => x.id === id);
  if(l) renderCampaignSection(l);
}
// The campaign, on the Campaigns screen — its delivery, its replies, everyone else it went to.
function openCampaignFromLead(id){
  const go = () => {
    toggleView('cmp-history');
    if(window.PinCampaigns && typeof window.PinCampaigns.openCampaign === 'function') window.PinCampaigns.openCampaign(id);
  };
  closeDetail();
  // Closing the lead steps back in history. Switch only once that step has landed, or the Campaigns
  // screen reads it as the person pressing Back and returns to the list (seen 30 Nov 2026).
  if(window.AppNav && typeof window.AppNav.afterBack === 'function') window.AppNav.afterBack(go); else go();
}
// The server keeps the lead and the campaign settings' opt-out lists in step, and notes it in the
// lead's history (op 'optout', scope 'all' | 'marketing').
async function setWaOptOut(id, on, scope){
  scope = scope === 'marketing' ? 'marketing' : 'all';
  const field = scope === 'marketing' ? 'waMarketingOptOut' : 'waOptOut';
  const l = leads.find(x => x.id === id);
  if(!l || cmpOptBusy.has(id)) return;
  // They asked, in writing, to stop. Starting again is a decision, not a slip of the thumb.
  if(!on && /^replied|131050/i.test(String(l[field + 'Reason'] || '')) && cmpOptSaid(l, scope) === undefined
     && !confirm(scope === 'marketing'
       ? `${l.name || 'This lead'} asked for no offers. Send them offers again anyway?`
       : `${l.name || 'This lead'} replied asking not to be messaged. Put them back into WhatsApp campaigns anyway?`)){
    renderCampaignSection(l);
    return;
  }
  cmpOptBusy.add(id);
  renderCampaignSection(l);
  try{
    const idToken = window.crmAuth && window.crmAuth.getIdToken ? await window.crmAuth.getIdToken() : null;
    if(!idToken) throw new Error('Please log in again');
    const res = await fetch('/api/tailortalk?action=campaign', {
      method: 'POST',
      headers: { 'Content-Type':'application/json', 'Authorization':'Bearer '+idToken },
      body: JSON.stringify({ op: 'optout', leadId: id, on: !!on, scope })
    });
    const data = await res.json().catch(() => ({}));
    if(!res.ok || data.ok === false) throw new Error(data.error || `Request failed (${res.status})`);
    // Shown at once — on the card, the list, the Campaigns wizard (window.crmLeadOptOut) — until the
    // snapshot carrying the server's write agrees. Not needed if that snapshot is already here.
    const cur = leads.find(x => x.id === id) || l;
    const o = { ...(cmpOptShown.get(id) || {}) };
    if(!!cur[field] !== !!on) o[scope] = !!on; else delete o[scope];
    if('all' in o || 'marketing' in o) cmpOptShown.set(id, { ...o, at: Date.now() }); else cmpOptShown.delete(id);
    forgetAttention(id);
    showToast(scope === 'marketing'
      ? (on ? '✓ No offers from now on — visit messages still go' : '✓ Offers can go to them again')
      : (on ? '✓ Not messaged on WhatsApp from now on' : '✓ Back in WhatsApp campaigns'));
  } catch(e){
    showToast(`Could not change it — ${e.message || 'check your connection'}`);
  } finally {
    cmpOptBusy.delete(id);
    const cur = leads.find(x => x.id === id) || l;
    if(currentDetailId === id){ renderCampaignSection(cur); renderVisitSection(cur); }
    applyFilters();
    if(isCampaignView(currentView) && window.campaignsLeadsChanged) window.campaignsLeadsChanged();
  }
}

// ═══════ ADD / EDIT LEAD MODAL ═══════
function renderEnquiryTypeOptions(selected){
  const sel = document.getElementById('lmEnquiryType');
  const opts = enquiryTypes.map(t=>`<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('');
  sel.innerHTML = `<option value="">Select type…</option>${opts}<option value="__add_new__">+ Add new type…</option>`;
  sel.value = selected && enquiryTypes.includes(selected) ? selected : '';
  updatePropertyFieldMode();
}
function renderStageOptions(selected){
  const sel = document.getElementById('lmStage');
  if(!stages.length){ sel.innerHTML = '<option value="">No stages yet</option>'; return; }
  sel.innerHTML = stages.map(s=>`<option value="${s.id}">${escapeHtml(s.name)}</option>`).join('');
  sel.value = (selected && stages.some(s=>s.id===selected)) ? selected : stages[0].id;
}
function hideNewTypeRow(){
  document.getElementById('lmNewTypeRow').style.display='none';
  document.getElementById('lmNewEnquiryType').value='';
}
function onEnquiryTypeSelectChange(){
  const sel = document.getElementById('lmEnquiryType');
  if(sel.value === '__add_new__'){
    document.getElementById('lmNewTypeRow').style.display='flex';
    document.getElementById('lmNewEnquiryType').focus();
  } else {
    hideNewTypeRow();
  }
  updatePropertyFieldMode();
}
function confirmAddEnquiryType(){
  const inp = document.getElementById('lmNewEnquiryType');
  const val = inp.value.trim();
  if(!val) return;
  const existing = enquiryTypes.find(t=>t.toLowerCase()===val.toLowerCase());
  if(!existing){
    enquiryTypes.push(val);
    window.crmFirebase.saveEnquiryTypes(enquiryTypes);
  }
  renderEnquiryTypeOptions(existing || val);
  hideNewTypeRow();
}

// Sent Details in the add/edit modal is a tri-state-free Yes/No pill mirroring
// the detail panel's toggle — held in this draft variable while the modal is
// open, and only written onto the lead on save.
let lmDetailsSent = false;
function renderLeadModalDetailsSent(){
  const wrap = document.getElementById('lmDetailsSentToggle');
  if(!wrap) return;
  wrap.querySelector('.yes').classList.toggle('active', lmDetailsSent);
  wrap.querySelector('.no').classList.toggle('active', !lmDetailsSent);
  wrap.classList.toggle('sent', lmDetailsSent);
  wrap.classList.toggle('not-sent', !lmDetailsSent);
}
function setLeadModalDetailsSent(value){
  lmDetailsSent = value === true;
  renderLeadModalDetailsSent();
}

// ═══════ PROPERTY COMBOBOX (Property Enquiry only) ═══════
// The property list is the union of two sources, so it's always complete
// without anyone having to curate it: every property already used by a
// Property Enquiry lead, plus the ones explicitly added here (persisted in
// settings/{tenant}.properties, which is what keeps a brand-new property
// selectable before its first lead has even been saved).
let savedProperties = [];
window.applyPropertiesSnapshot = function(list){
  savedProperties = Array.isArray(list) ? list : [];
};
function isPropertyEnquiryType(t){ return String(t || '').trim().toLowerCase() === 'property enquiry'; }
function isSellerEnquiryType(t){ return String(t || '').trim().toLowerCase() === 'seller listing'; }
// Either signal is enough — see the "Sellers & owners" focus filter above for why both exist.
// Same rule as the Property & Media board (track-assets/seller-sync.js): the enquiry type, or a
// confident AI read — never over a person who set the type themselves.
function isSellerLead(l){
  if(isSellerEnquiryType(l.enquiryType)) return true;
  if(l.ttHold && l.ttHold.enquiryType) return false;
  return !!(l.ai && (l.ai.intent==='sell' || l.ai.intent==='rent_out') && l.ai.confidence === 'high');
}
function knownProperties(){
  const byKey = new Map();
  const add = (v) => {
    const val = String(v || '').trim();
    const key = val.toLowerCase();
    if(key && !byKey.has(key)) byKey.set(key, val);
  };
  savedProperties.forEach(add);
  leads.forEach(l => { if(isPropertyEnquiryType(l.enquiryType)) add(l.propertyInterest); });
  return Array.from(byKey.values()).sort((a,b)=>a.localeCompare(b));
}
// Called on save so a property typed in via "add on the fly" is selectable
// from the dropdown next time, even before its lead syncs back.
function rememberProperty(enquiryType, value){
  if(!isPropertyEnquiryType(enquiryType)) return;
  const val = String(value || '').trim();
  if(!val || resolveInventoryProperty(val)) return; // inventory properties are listed from the inventory itself
  if(savedProperties.some(p => String(p).trim().toLowerCase() === val.toLowerCase())) return;
  savedProperties = savedProperties.concat([val]);
  if(window.crmFirebase && window.crmFirebase.saveProperties) window.crmFirebase.saveProperties(savedProperties);
}

let propertyPopOpen = false;
let propertyPopItems = [];
let propertyPopIndex = -1;

// What the field holds once an inventory property is picked: "TNAG0002 · Name", or just the
// name for older rows with no code. The code in the text is also what lets the server-side
// automation (propertyLinks.js) recognise it.
function inventoryLabel(p){
  return [propertyCodeOf(p), p.name].filter(Boolean).join(' · ') || p.id;
}
// The inventory row a typed/picked value names — its label, its code or its exact name.
function resolveInventoryProperty(text){
  const t = String(text || '').trim().toLowerCase();
  if(!t || !inventory) return null;
  return inventory.find(p => inventoryLabel(p).toLowerCase() === t)
    || inventory.find(p => propertyCodeOf(p).toLowerCase() === t)
    || inventory.find(p => String(p.name || '').trim().toLowerCase() === t)
    || null;
}
function updatePropertyFieldMode(){
  const isProp = isPropertyEnquiryType(document.getElementById('lmEnquiryType').value);
  const combo = document.getElementById('lmInterestCombo');
  const input = document.getElementById('lmInterest');
  const hint = document.getElementById('lmInterestHint');
  const label = document.getElementById('lmInterestLabel');
  if(!combo) return;
  combo.classList.toggle('is-combo', isProp);
  input.placeholder = isProp ? 'Search code, name or area, or type a new one…' : 'e.g. 3BHK in Nanganallur';
  label.textContent = isProp ? 'Property *' : 'Property / Locality *';
  hint.textContent = !isProp ? ''
    : inventory ? `${inventory.length} propert${inventory.length===1?'y':'ies'} in the inventory — pick one, or type a new name to add it.`
    : inventoryFailed ? 'Could not read the inventory — only names used before are listed. Reopen the form to retry.'
    : 'Loading the inventory…';
  if(isProp && !inventory){
    loadInventory().then(() => { updatePropertyFieldMode(); if(propertyPopOpen) renderPropertyPop(); });
  }
  if(!isProp) closePropertyPop();
}
// Inventory properties first (searchable by code, name, area and config), then any free-text
// names used before that aren't an inventory property.
function propertyMatches(query){
  const q = String(query || '').trim().toLowerCase();
  const inv = (inventory || []).slice()
    .sort((a,b) => (a.soldOut?1:0) - (b.soldOut?1:0) || inventoryLabel(a).localeCompare(inventoryLabel(b)))
    .filter(p => !q || [p.id, p.propertyCode, p.name, p.location, p.config].join(' ').toLowerCase().includes(q))
    .map(p => ({ kind:'pick', value: inventoryLabel(p), sub: [p.location, p.config, p.startingPrice, p.soldOut ? 'sold' : ''].filter(Boolean).join(' · ') }));
  const other = knownProperties()
    .filter(v => !resolveInventoryProperty(v) && (!q || v.toLowerCase().includes(q)))
    .map(v => ({ kind:'pick', value: v, sub: '', old: true }));
  return inv.concat(other);
}
function renderPropertyPop(){
  const pop = document.getElementById('lmInterestPop');
  const input = document.getElementById('lmInterest');
  const typed = input.value.trim();
  const matches = propertyMatches(typed).slice(0, 80);
  const exact = matches.some(p => p.value.toLowerCase() === typed.toLowerCase()) || !!resolveInventoryProperty(typed);

  propertyPopItems = matches;
  if(typed && !exact) propertyPopItems.unshift({ kind:'add', value:typed });

  if(!propertyPopItems.length){
    pop.innerHTML = `<div class="combo-empty">${inventory || inventoryFailed ? 'No properties yet — type a name to add the first one.' : 'Loading the inventory…'}</div>`;
    return;
  }
  let oldHeader = false;
  pop.innerHTML = propertyPopItems.map((it,i)=>{
    const active = i===propertyPopIndex ? ' at' : '';
    if(it.kind === 'add') return `<button type="button" class="combo-opt add${active}" role="option" onclick="pickProperty(${i})">＋ Add “${escapeHtml(it.value)}” as a new property</button>`;
    const head = it.old && !oldHeader && (oldHeader = true) ? '<div class="combo-group">Used before, not in the inventory</div>' : '';
    return `${head}<button type="button" class="combo-opt${active}" role="option" onclick="pickProperty(${i})">${escapeHtml(it.value)}${it.sub ? `<small>${escapeHtml(it.sub)}</small>` : ''}</button>`;
  }).join('');
  const activeEl = pop.querySelector('.combo-opt.at');
  if(activeEl) activeEl.scrollIntoView({ block:'nearest' });
  positionComboPop();
}
// The pop is `position:fixed` because .modal-body is a scrollport — as an
// absolutely positioned child it was clipped to whatever slice of the 238px
// list happened to fit below the field, which on the Add Lead form is usually
// one or two rows. Fixed means it has to be placed by hand, and flipped above
// the field when there is no room beneath it.
function positionComboPop(){
  const pop = document.getElementById('lmInterestPop');
  const combo = document.getElementById('lmInterestCombo');
  if(!pop || !combo || !propertyPopOpen) return;
  const r = combo.getBoundingClientRect();
  const pad = 8;
  pop.style.width = r.width + 'px';
  pop.style.left = Math.max(pad, Math.min(r.left, innerWidth - r.width - pad)) + 'px';
  const below = innerHeight - r.bottom - pad;
  const above = r.top - pad;
  if(below < 140 && above > below){
    pop.style.maxHeight = Math.min(238, above) + 'px';
    pop.style.top = Math.max(pad, r.top - Math.min(238, above) - 6) + 'px';
  } else {
    pop.style.maxHeight = Math.min(238, below) + 'px';
    pop.style.top = (r.bottom + 6) + 'px';
  }
}
addEventListener('resize', positionComboPop);
addEventListener('scroll', positionComboPop, true);
function openPropertyPop(){
  if(!isPropertyEnquiryType(document.getElementById('lmEnquiryType').value)) return;
  propertyPopOpen = true;
  document.getElementById('lmInterestCombo').classList.add('open');
  document.getElementById('lmInterest').setAttribute('aria-expanded','true');
  renderPropertyPop();
}
function closePropertyPop(){
  propertyPopOpen = false;
  propertyPopIndex = -1;
  const combo = document.getElementById('lmInterestCombo');
  if(combo) combo.classList.remove('open');
  const input = document.getElementById('lmInterest');
  if(input) input.setAttribute('aria-expanded','false');
}
function togglePropertyPop(){
  if(propertyPopOpen) closePropertyPop();
  else { document.getElementById('lmInterest').focus(); openPropertyPop(); }
}
function onPropertyFocus(){ openPropertyPop(); }
function onPropertyInput(){ propertyPopIndex = -1; openPropertyPop(); }
function pickProperty(i){
  const it = propertyPopItems[i];
  if(!it) return;
  document.getElementById('lmInterest').value = it.value;
  closePropertyPop();
  document.getElementById('lmInterest').focus();
}
function onPropertyKeydown(e){
  if(!isPropertyEnquiryType(document.getElementById('lmEnquiryType').value)) return;
  if(e.key === 'ArrowDown' || e.key === 'ArrowUp'){
    e.preventDefault();
    if(!propertyPopOpen){ openPropertyPop(); return; }
    if(!propertyPopItems.length) return;
    propertyPopIndex = e.key === 'ArrowDown'
      ? (propertyPopIndex + 1) % propertyPopItems.length
      : (propertyPopIndex - 1 + propertyPopItems.length) % propertyPopItems.length;
    renderPropertyPop();
  } else if(e.key === 'Enter'){
    if(propertyPopOpen && propertyPopIndex >= 0){ e.preventDefault(); pickProperty(propertyPopIndex); }
  } else if(e.key === 'Escape'){
    if(propertyPopOpen){ e.stopPropagation(); closePropertyPop(); }
  }
}

function openAddLeadModal(){
  lModalMode='add'; lModalEditId=null;
  document.getElementById('lmTitle').textContent='Add New Lead'; document.getElementById('lmSaveBtn').textContent='✓ Save Enquiry';
  document.getElementById('lmChannel').value='';
  renderStageOptions('');
  document.getElementById('lmName').value='';
  document.getElementById('lmPhone').value=''; document.getElementById('lmPhone').readOnly = false;
  document.getElementById('lmEmail').value='';
  renderEnquiryTypeOptions('');
  hideNewTypeRow();
  document.getElementById('lmInterest').value='';
  document.getElementById('lmBudget').value='';
  document.getElementById('lmFollowUpDate').value=''; delete document.getElementById('lmFollowUpDate').dataset.shown; delete document.getElementById('lmFollowUpDate').dataset.shownAt;
  document.getElementById('lmFollowUpTime').value='';
  document.getElementById('lmNotes').value='';
  setLeadModalDetailsSent(false);
  lmModalContactAt = Date.now();
  document.getElementById('lmContactTimeDisplay').textContent = new Date(lmModalContactAt).toLocaleString();
  document.getElementById('lmErr').classList.remove('show');
  document.getElementById('lModal').classList.add('open');
}
// Editing: Enter in a one-line field saves. (Adding a lead keeps its button: a half-typed lead is easy to make.)
function leadFieldKey(e){
  if(e.key !== 'Enter' || e.isComposing || lModalMode !== 'edit' || !['lmName','lmPhone','lmEmail','lmBudget'].includes(e.target.id)) return;
  e.preventDefault(); saveLeadModal();
}
function openEditLeadModal(id){
  const l = leads.find(x=>x.id===id);
  if(!l) return;
  lModalMode='edit'; lModalEditId=id;
  document.getElementById('lmTitle').textContent='Edit Lead'; document.getElementById('lmSaveBtn').textContent='✓ Save';
  document.getElementById('lmChannel').value=l.channel||'';
  renderStageOptions(l.stageId||'');
  document.getElementById('lmName').value=l.name||'';
  document.getElementById('lmPhone').value=l.phone||'';
  document.getElementById('lmPhone').readOnly = !!(window.crmFirebase && window.crmFirebase.isAgent && window.crmFirebase.isAgent());   // the server refuses it
  document.getElementById('lmEmail').value=l.email||'';
  renderEnquiryTypeOptions(l.enquiryType||'');
  hideNewTypeRow();
  document.getElementById('lmInterest').value=l.propertyInterest||'';
  document.getElementById('lmBudget').value=l.budget||'';
  const fu = l.followUpAt ? new Date(l.followUpAt) : null;
  document.getElementById('lmFollowUpDate').value = fu ? toDateInputValue(fu) : '';
  document.getElementById('lmFollowUpTime').value = fu ? toTimeInputValue(fu) : '';
  // What the fields showed: an overdue follow-up left as it is must not block saving the lead.
  document.getElementById('lmFollowUpDate').dataset.shown = String(parseFollowUpRaw(document.getElementById('lmFollowUpDate').value, document.getElementById('lmFollowUpTime').value) || '');
  document.getElementById('lmFollowUpDate').dataset.shownAt = String(l.followUpAt || '');
  document.getElementById('lmNotes').value='';
  setLeadModalDetailsSent(l.detailsSent === true);
  lmModalContactAt = l.contactAt || l.createdAt || Date.now();
  document.getElementById('lmContactTimeDisplay').textContent = new Date(lmModalContactAt).toLocaleString();
  document.getElementById('lmErr').classList.remove('show');
  lmOpenValues = { name: l.name||'', propertyInterest: l.propertyInterest||'', budget: l.budget||'', enquiryType: document.getElementById('lmEnquiryType').value||'' };
  document.getElementById('lModal').classList.add('open');
}
// What the TailorTalk-shared fields showed when Edit opened. TailorTalk may update the lead
// while the form sits open; a field the person didn't touch must take that newer value, not
// write the old one back (and take the field over) on save.
let lmOpenValues = null;
function closeLeadModal(){
  document.getElementById('lModal').classList.remove('open');
  hideNewTypeRow();
  closePropertyPop();
}
// Future-date rule: with a time given, the exact moment must be after now;
// with only a date given, it must be strictly after today (a bare "today"
// reads as already past since we can't know which part of today they meant).
function computeFollowUpAt(dateStr, timeStr){
  if(timeStr){
    const dt = new Date(`${dateStr}T${timeStr}:00`);
    if(isNaN(dt.getTime()) || dt.getTime() <= Date.now()){
      return { error: 'Follow-up date & time must be in the future.' };
    }
    return { value: dt.getTime() };
  }
  if(dateStr <= toDateInputValue(new Date())){
    return { error: 'Follow-up date must be a future date (add a time if you mean later today).' };
  }
  // A date with no time is due at 10 am, not midnight — at midnight it was "late" from 12 am and
  // led the morning digest's overdue list on the day it was due. 10:00 matches the On-hold
  // revisit and the bulk follow-up.
  return { value: new Date(`${dateStr}T10:00:00`).getTime() };
}
// Reads + validates the add/edit modal into one plain object. Returns null
// (after showing the inline error) when anything is missing, so every caller —
// save, and the duplicate-merge path — validates identically.
function readLeadForm(){
  const errBox = document.getElementById('lmErr');
  // The message is shown where the eye is: on a phone the form is taller than the screen, so the
  // box is scrolled into view (the Save button otherwise seemed to do nothing).
  const showErr = (msg) => { errBox.textContent = msg; errBox.classList.add('show'); errBox.setAttribute('role', 'alert'); try { errBox.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { /* old browser */ } };
  errBox.classList.remove('show');

  const form = {
    channel: document.getElementById('lmChannel').value,
    stageId: document.getElementById('lmStage').value || (stages.length ? stages[0].id : null),
    name: document.getElementById('lmName').value.trim(),
    phone: document.getElementById('lmPhone').value.trim(),
    email: document.getElementById('lmEmail').value.trim(),
    enquiryType: document.getElementById('lmEnquiryType').value,
    propertyInterest: document.getElementById('lmInterest').value.trim(),
    budget: document.getElementById('lmBudget').value.trim(),
    detailsSent: lmDetailsSent === true,
    noteText: document.getElementById('lmNotes').value.trim(),
    followUpAt: null
  };

  // Editing: what the lead never had (an Instagram lead's phone) must not block putting one field right.
  const was = lModalMode === 'edit' ? leads.find(x => x.id === lModalEditId) : null;
  const need = f => !form[f] && (!was || was[f]);
  if(need('channel')){ showErr('Please select a channel.'); return null; }
  if(!form.name){ showErr('Name is required.'); return null; }
  if(need('phone')){ showErr('Phone number is required.'); return null; }
  if(need('enquiryType') || form.enquiryType==='__add_new__'){ showErr('Please select an enquiry type.'); return null; }
  if(need('propertyInterest')){ showErr('Property / Locality is required.'); return null; }
  const invProp = isPropertyEnquiryType(form.enquiryType) ? resolveInventoryProperty(form.propertyInterest) : null;
  form.propertyId = invProp ? invProp.id : null;

  const followUpDate = document.getElementById('lmFollowUpDate').value;
  const followUpTime = document.getElementById('lmFollowUpTime').value;
  const fuEl = document.getElementById('lmFollowUpDate');
  if(followUpDate){
    // Editing a lead whose follow-up is overdue: unchanged, it is kept as it is (fixing a name must
    // not need a new date) — only a date or time the agent changed has to be in the future.
    const unchanged = fuEl.dataset.shown && String(parseFollowUpRaw(followUpDate, followUpTime) || '') === fuEl.dataset.shown;
    // Untouched: the lead's follow-up as it is NOW — the AI or a teammate may have set a new one while
    // this form was open, and saving a name must not put the old one back.
    if(unchanged && fuEl.dataset.shownAt){
      const cur = lModalEditId ? leads.find(x => x.id === lModalEditId) : null;
      form.followUpAt = cur ? (cur.followUpAt || null) : Number(fuEl.dataset.shownAt);
      return form;
    }
    const r = computeFollowUpAt(followUpDate, followUpTime);
    if(r.error){ showErr(r.error); return null; }
    form.followUpAt = r.value;
  }
  return form;
}

// Field-by-field difference between a lead and a submitted form. Each entry
// carries BOTH the escaped history sentence and the raw label/old/new, so the
// same diff drives the history log, the duplicate modal's preview, and the
// "what changed" note — they can never describe different things.
function leadFormDiffs(l, form){
  const diffs = [];
  const push = (type, label, oldVal, newVal) => {
    if((oldVal||'') === (newVal||'')) return;
    diffs.push({
      type, label, oldVal: oldVal||'', newVal: newVal||'',
      text: `${label} changed from <b>${escapeHtml(oldVal||'—')}</b> to <b>${escapeHtml(newVal||'—')}</b>`
    });
  };
  push('field', 'Channel', channelLabel(l.channel), channelLabel(form.channel));
  push('field', 'Name', l.name, form.name);
  push('field', 'Phone', l.phone, form.phone);
  push('field', 'Email', l.email, form.email);
  push('field', 'Enquiry type', l.enquiryType, form.enquiryType);
  push('field', 'Property / Locality', l.propertyInterest, form.propertyInterest);
  push('field', 'Budget', l.budget, form.budget);

  const oldStage = stageById(l.stageId), newStage = stageById(form.stageId);
  push('stage', 'Stage', oldStage ? oldStage.name : '', newStage ? newStage.name : '');

  const flag = v => v === true ? 'Yes' : 'No';
  push('details-sent', 'Sent details', flag(l.detailsSent), flag(form.detailsSent));

  const fmtFu = ts => ts ? new Date(ts).toLocaleString([], { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' }) : '';
  if((l.followUpAt||null) !== (form.followUpAt||null)){
    diffs.push(form.followUpAt
      ? { type:'followup', label:'Next follow-up', oldVal: fmtFu(l.followUpAt), newVal: fmtFu(form.followUpAt),
          text:`Next follow-up ${l.followUpAt?'changed to':'set for'} <b>${fmtFu(form.followUpAt)}</b>` }
      : { type:'followup-removed', label:'Next follow-up', oldVal: fmtFu(l.followUpAt), newVal: '',
          text:'Follow-up removed' });
  }
  return diffs;
}

// Writes a validated form onto an existing lead and logs every change to its
// history. Shared by the Edit modal and the duplicate-merge path.
function applyLeadForm(l, form, now){
  rememberProperty(form.enquiryType, form.propertyInterest);
  const diffs = leadFormDiffs(l, form);
  // A shared field someone changes here stops following TailorTalk (see TAILORTALK above).
  if(isTtLead(l)){
    const hold = { ...(l.ttHold||{}) };
    TT_FOLLOW_FIELDS.forEach(f => { if((l[f]||'') !== (form[f]||'')) hold[f] = true; });
    l.ttHold = hold;
  }
  const oldStageId = l.stageId;
  const stageChanged = oldStageId !== form.stageId;

  // When each requirement field was last edited (matching: the latest of a field, a brief note and
  // the AI's read of the chat wins — shared-assets/match-engine.js leadTexts).
  const fieldNow = {};
  ['enquiryType', 'propertyInterest', 'budget'].forEach(f => { if((l[f]||'') !== (form[f]||'')) fieldNow[f] = now; });
  if(Object.keys(fieldNow).length) l.fieldAt = { ...(l.fieldAt||{}), ...fieldNow };
  l.channel=form.channel; l.stageId=form.stageId; l.name=form.name; l.phone=form.phone;
  l.email=form.email; l.enquiryType=form.enquiryType; l.propertyInterest=form.propertyInterest;
  l.budget=form.budget; l.detailsSent=form.detailsSent;
  l.contactAt = l.contactAt || lmModalContactAt || now;
  if((l.followUpAt||null) !== (form.followUpAt||null)){ l.followUpBy = currentUserEmail || 'team'; l.followUpSetAt = now; l.followUpNote = null; }
  l.followUpAt = form.followUpAt;
  l.updatedAt = now;
  l.updatedBy = currentUserEmail || null;
  l.notes = l.notes || [];
  // See changeStage() for why these are stamped — same "today" bucketing need.
  if(stageChanged){
    l.prevStageId = oldStageId; l.stageChangedAt = now; l.stageChangedBy = currentUserEmail || 'team';
    markReached(l, form.stageId, now);
    const toKind = stageKindOfId(form.stageId);
    if(toKind === 'lost' && !l.lostReason) l.lostReason = 'other';
    if(toKind !== 'lost') l.lostReason = null;
    if(toKind !== 'hold'){ l.holdReason = null; l.holdUntil = null; }
    // A closed lead has no next call — the same as a move by drag, dropdown or bulk.
    if(toKind === 'won' || toKind === 'lost'){ l.followUpAt = null; l.followUpNote = null; }
  }
  l.lastActionType = stageChanged ? 'stage' : (form.noteText ? 'note' : 'field');
  diffs.forEach(d => addHistory(l, d.type, d.text));
  // Picking an inventory property links it — the same link "＋ Link" on the lead page makes.
  if(form.propertyId && !(l.propertyCodes || []).includes(form.propertyId)){
    l.propertyCodes = [...(l.propertyCodes || []), form.propertyId];
    l.unlinkedPropertyIds = (l.unlinkedPropertyIds || []).filter(x => x !== form.propertyId);
    addHistory(l, 'field', `Linked to property <b>${escapeHtml(propertyShortLabel(form.propertyId))}</b>`);
  }
  return diffs;
}

function saveLeadModal(){
  const form = readLeadForm();
  if(!form) return;

  if(lModalMode==='add'){
    // A second lead on the same phone number is never created silently — the
    // agent decides between abandoning the entry and folding it into the one
    // that already exists (see openDuplicateModal / confirmDuplicateUpdate).
    const existing = findLeadByPhone(form.phone, null);
    if(existing){ openDuplicateModal(existing, form); return; }
    createLeadFromForm(form);
  } else {
    const l = leads.find(x=>x.id===lModalEditId);
    if(l){
      const now = Date.now();
      if(isTtLead(l) && lmOpenValues){
        TT_FOLLOW_FIELDS.forEach(f => { if((form[f]||'') === (lmOpenValues[f]||'')) form[f] = l[f] || ''; });
      }
      // Lost and On hold need a reason, here as everywhere else: the other edits are saved now and
      // the move waits for the reason dialog (it used to file every such lead as "other").
      const toKind = form.stageId !== l.stageId ? stageKindOfId(form.stageId) : null;
      if(toKind === 'lost' || toKind === 'hold'){ reasonForStage = { leadId: l.id, stageId: form.stageId }; form.stageId = l.stageId; }
      applyLeadForm(l, form, now);
      if(form.noteText) logNote(l, { id:'n'+now, text: form.noteText, createdAt: now, by: currentUserEmail || null });
      showToast('✓ Enquiry updated');
      persistLead(l);
    }
  }
  closeLeadModal();
  refreshAll();
  if(lModalMode==='edit') openDetail(lModalEditId);
  if(reasonForStage){ const r = reasonForStage; reasonForStage = null; openStageReasonModal(r.leadId, r.stageId); }
}
let reasonForStage = null;   // a Lost / On hold move from the Edit dialog, waiting for its reason

function createLeadFromForm(form){
  const now = Date.now();
  const l = {
    id: 'lead_'+now,
    channel: form.channel, name: form.name, phone: form.phone, email: form.email,
    enquiryType: form.enquiryType, propertyInterest: form.propertyInterest, budget: form.budget,
    ...(form.propertyId ? { propertyCodes: [form.propertyId] } : {}),
    source: 'manual',
    stageId: form.stageId,
    notes: [],
    history: [],
    detailsSent: form.detailsSent,
    contactAt: lmModalContactAt || now,
    followUpAt: form.followUpAt,
    createdAt: now,
    updatedAt: now,
    createdBy: currentUserEmail || null,
    updatedBy: currentUserEmail || null,
    ...(defaultLeadAgent ? { assignedAgent: defaultLeadAgent, secondaryAgent: null, agentsSetAt: now, agentsSetBy: 'default' } : {}),
    // …unless it is about a property that has its own agents: then it is theirs.
    ...((form.propertyId && window.crmFirebase && window.crmFirebase.defaultAgentsFor && window.crmFirebase.defaultAgentsFor({ assignedAgent: defaultLeadAgent, agentsSetAt: now, agentsSetBy: 'default' }, inventoryById(form.propertyId), now)) || {}),
    // Denormalized for the Dashboard's "today" metrics (computeDashboardMetrics
    // in dashboardMetrics.js) — lets it tell an untouched brand-new lead apart
    // from one that already got a first note, with zero extra reads/writes.
    lastActionType: form.noteText ? 'note' : 'created'
  };
  markReached(l, stageIdForKey('new'), now);
  markReached(l, form.stageId, now);
  // Brand-new lead: the subcollection security rule checks the PARENT lead's
  // tenantId, so the parent doc must exist before we write its notes/history.
  // Create the parent first, then log the 'created' event + optional first
  // note, then re-save the parent so its lastNote/noteCount persist.
  const createdEvent = { id:'h'+now+Math.random().toString(36).slice(2,7), type:'created', text:`Lead added via <b>${escapeHtml(channelLabel(form.channel))}</b>`, at: now, by: currentUserEmail || null };
  l.history = [createdEvent];
  const firstNote = form.noteText ? { id:'n'+now, text: form.noteText, createdAt: now, by: currentUserEmail || null } : null;
  if(firstNote){ l.notes = [firstNote]; recomputeNoteMeta(l); }
  rememberProperty(form.enquiryType, form.propertyInterest);
  leads.unshift(l);
  // Team activity: a new lead, and its first note (both written straight to the database here).
  if(window.PinActivity) window.PinActivity.log('lead-create', { ft: 'lead', fi: l.id, fn: l.name, x: channelLabel(form.channel) });
  if(firstNote) if(window.PinActivity) window.PinActivity.log('note', { ft: 'lead', fi: l.id, fn: l.name, x: String(firstNote.text || '').slice(0, 80) });
  showToast('✓ Enquiry saved');
  Promise.resolve(window.crmFirebase.saveLead(l)).then(() => {
    window.crmFirebase.saveHistory(l.id, createdEvent);
    if(firstNote) window.crmFirebase.saveNote(l.id, firstNote);
    if(firstNote) window.crmFirebase.saveLead(l); // persist lastNote/noteCount
  });
}

// ═══════ DUPLICATE LEAD (same phone number) ═══════
let dupExistingId = null;
let dupPendingForm = null;

// Merging into an existing lead is a PATCH, not a replace. The Add form opens
// on defaults — first stage, Sent Details = No, no follow-up, blank optional
// fields — and leaving one of those alone means "I have no opinion", not
// "clear it". Applying them literally would drag a Site-Visit lead back to
// New and delete a scheduled follow-up, so untouched defaults defer to
// whatever the existing lead already has. A value the agent actually changed
// always wins.
function mergeFormOntoLead(l, form){
  const patched = { ...form };
  if(!patched.email) patched.email = l.email || '';
  if(!patched.budget) patched.budget = l.budget || '';
  const defaultStageId = stages.length ? stages[0].id : null;
  if(patched.stageId === defaultStageId && l.stageId) patched.stageId = l.stageId;
  if(patched.detailsSent === false && l.detailsSent === true) patched.detailsSent = true;
  if(patched.followUpAt === null && l.followUpAt) patched.followUpAt = l.followUpAt;
  return patched;
}

function openDuplicateModal(existing, form){
  dupExistingId = existing.id;
  dupPendingForm = mergeFormOntoLead(existing, form);
  form = dupPendingForm;

  const stage = stageById(existing.stageId);
  const rows = [
    ['Name', existing.name],
    ['Phone', existing.phone],
    ['Email', existing.email],
    ['Channel', existing.channel ? channelLabel(existing.channel) : ''],
    ['Enquiry type', existing.enquiryType],
    ['Property / Locality', existing.propertyInterest],
    ['Budget', existing.budget],
    ['Stage', stage ? stage.name : ''],
    ['Sent details', existing.detailsSent === true ? 'Yes' : 'No'],
    ['Added', existing.createdAt ? new Date(existing.createdAt).toLocaleString() : ''],
    ['Added by', existing.createdBy || ''],
    ['Last updated', existing.updatedAt ? new Date(existing.updatedAt).toLocaleString() : ''],
    ['Last updated by', existing.updatedBy || '']
  ];
  document.getElementById('dupExistingCard').innerHTML = rows
    .map(([k,v]) => `<div class="dup-kv"><span class="dup-k">${escapeHtml(k)}</span><span class="dup-v">${escapeHtml(v || '—')}</span></div>`)
    .join('');

  const diffs = leadFormDiffs(existing, form);
  document.getElementById('dupChangeList').innerHTML = diffs.length
    ? diffs.map(d => `<div class="dup-change">
        <span class="dup-change-label">${escapeHtml(d.label)}</span>
        <span class="dup-change-old">${escapeHtml(d.oldVal || '—')}</span>
        <span class="dup-change-arrow">→</span>
        <span class="dup-change-new">${escapeHtml(d.newVal || '—')}</span>
      </div>`).join('') + (form.noteText ? `<div class="dup-change-note">Plus a new note: “${escapeHtml(form.noteText)}”</div>` : '')
    : `<div class="dup-change-none">No field changes — the details you typed match the existing lead.${form.noteText ? ' Your note will still be added.' : ''}</div>`;

  document.getElementById('dupModal').classList.add('open');
}
function closeDupModal(){
  document.getElementById('dupModal').classList.remove('open');
  dupExistingId = null;
  dupPendingForm = null;
}
function openExistingDuplicate(){
  const id = dupExistingId;
  closeDupModal();
  closeLeadModal();
  if(id) openDetail(id);
}
// Merge: every changed field lands in the lead's history AND is summarised in
// one extra note appended alongside the existing ones, so the change is
// readable from the notes thread without opening the history log.
function confirmDuplicateUpdate(){
  const l = leads.find(x=>x.id===dupExistingId);
  const form = dupPendingForm;
  if(!l || !form){ closeDupModal(); return; }

  const now = Date.now();
  const diffs = applyLeadForm(l, form, now);
  const changeSummary = diffs.map(d => `${d.label}: ${d.oldVal || '—'} → ${d.newVal || '—'}`).join(', ');
  logNote(l, {
    id: 'n'+now,
    text: changeSummary
      ? `Lead details updated — Changes: ${changeSummary}`
      : 'Lead details updated — no field changes',
    createdAt: now,
    by: currentUserEmail || null
  });
  if(form.noteText){
    logNote(l, { id:'n'+(now+1), text: form.noteText, createdAt: now+1, by: currentUserEmail || null });
  }
  persistLead(l);

  const id = l.id;
  closeDupModal();
  closeLeadModal();
  refreshAll();
  showToast('✓ Existing lead updated');
  openDetail(id);
}

function deleteLead(id){
  const l = leads.find(x=>x.id===id);
  if(!l) return;
  if(window.crmFirebase && window.crmFirebase.isAgent && window.crmFirebase.isAgent()){ showToast('Ask an admin to delete a lead'); return; }
  if(!confirm(`Delete lead "${l.name}"? This cannot be undone.`)) return;
  if(window.PinActivity) window.PinActivity.log('lead-delete', { ft: 'lead', fi: l.id, fn: l.name });
  leads = leads.filter(x=>x.id!==id);
  closeDetail();
  refreshAll();
  showToast('Lead deleted');
  window.crmFirebase.deleteLead(id);
}

// ═══════ EXPORT ═══════
function isToday(ts){
  if(!ts) return false;
  const d = new Date(ts), now = new Date();
  return d.getFullYear()===now.getFullYear() && d.getMonth()===now.getMonth() && d.getDate()===now.getDate();
}
const EXPORT_SCOPE_LABELS = {
  all: 'all', created_today: 'created-today', movement_today: 'movement-today', date_range: 'date-range'
};
function openExportModal(){
  document.querySelector('input[name="exportScope"][value="all"]').checked = true;
  document.getElementById('exportDateFrom').value = '';
  document.getElementById('exportDateTo').value = '';
  document.getElementById('exportDateRangeRow').style.display = 'none';
  document.getElementById('exportErr').classList.remove('show');
  // The Excel library loads now, while the choices are made, so Export runs without a wait.
  if(window.loadLib) window.loadLib('xlsx').catch(() => {});
  updateExportCount();
  document.getElementById('exportModal').classList.add('open');
}
function closeExportModal(){
  document.getElementById('exportModal').classList.remove('open');
}
function onExportScopeChange(){
  const scope = document.querySelector('input[name="exportScope"]:checked').value;
  document.getElementById('exportDateRangeRow').style.display = scope==='date_range' ? 'flex' : 'none';
  updateExportCount();
}
// Returns the matching leads, or null when a date-range scope is missing a
// bound — the caller distinguishes "0 matches" from "filter incomplete."
function getExportLeads(){
  const scope = document.querySelector('input[name="exportScope"]:checked').value;
  if(scope==='created_today') return leads.filter(l=>isToday(l.createdAt));
  if(scope==='movement_today') return leads.filter(l=>isToday(l.updatedAt));
  if(scope==='date_range'){
    const fromStr = document.getElementById('exportDateFrom').value;
    const toStr = document.getElementById('exportDateTo').value;
    if(!fromStr || !toStr) return null;
    const from = new Date(`${fromStr}T00:00:00`).getTime();
    const to = new Date(`${toStr}T23:59:59.999`).getTime();
    return leads.filter(l=>l.createdAt>=from && l.createdAt<=to);
  }
  return leads;
}
function updateExportCount(){
  const countEl = document.getElementById('exportCount');
  const result = getExportLeads();
  countEl.textContent = result===null ? 'Pick both a from and to date.' : `${result.length} lead${result.length===1?'':'s'} will be exported.`;
}
async function runExport(){
  if(typeof XLSX === 'undefined' && window.loadLib){ try{ await window.loadLib('xlsx'); }catch(e){} }
  if(typeof XLSX === 'undefined'){ showToast('Export library failed to load — check your connection and retry'); return; }
  const errBox = document.getElementById('exportErr');
  errBox.classList.remove('show');

  const scope = document.querySelector('input[name="exportScope"]:checked').value;
  if(scope==='date_range'){
    const fromStr = document.getElementById('exportDateFrom').value;
    const toStr = document.getElementById('exportDateTo').value;
    if(!fromStr || !toStr){ errBox.textContent='Pick both a from and to date.'; errBox.classList.add('show'); return; }
    if(fromStr > toStr){ errBox.textContent='"From" date must be before "To" date.'; errBox.classList.add('show'); return; }
  }

  const rows = getExportLeads();
  if(!rows || !rows.length){ errBox.textContent='No leads match this filter.'; errBox.classList.add('show'); return; }

  // Notes live in subcollections now — fetch each exported lead's notes (in
  // parallel) so the export still includes the full note history.
  showToast('Preparing export…');
  const notesByLead = new Map();
  await Promise.all(rows.map(async l => {
    const n = (l.notes && l.notes.length) ? l.notes : await window.crmFirebase.getLeadNotes(l.id).catch(() => []);
    notesByLead.set(l.id, (n || []).slice().sort((a,b)=>(a.createdAt||0)-(b.createdAt||0)));
  }));

  const leadRows = rows.map(l=>{
    const stage = stageById(l.stageId);
    const notes = notesByLead.get(l.id) || [];
    const notesSummary = notes.map(n=>`[${new Date(n.createdAt).toLocaleString()}${n.by?' · '+n.by:''}] ${n.text}`).join('\n');
    return {
      'Name': l.name || '',
      'Phone': l.phone || '',
      'Email': l.email || '',
      'Channel': l.channel ? channelLabel(l.channel) : '',
      'Enquiry Type': l.enquiryType || '',
      'Property / Locality': l.propertyInterest || '',
      'Budget': l.budget || '',
      'Stage': stage ? stage.name : '',
      'Source': sourceLabel(l.source),
      'TailorTalk Status': isTtLead(l) ? ttStatusLabel(l.tt.status) : '',
      'TailorTalk Converted': isTtLead(l) ? (l.tt.converted ? 'Yes' : 'No') : '',
      'Last TailorTalk Message': isTtLead(l) && l.tt.lastMessageAt ? new Date(l.tt.lastMessageAt).toLocaleString() : '',
      'Sent Details': l.detailsSent === true ? 'Yes' : 'No',
      'Time of Contact': l.contactAt ? new Date(l.contactAt).toLocaleString() : '',
      'Follow-up': l.followUpAt ? new Date(l.followUpAt).toLocaleString() : '',
      'Added': l.createdAt ? new Date(l.createdAt).toLocaleString() : '',
      'Added By': l.createdBy || '',
      'Last Updated': l.updatedAt ? new Date(l.updatedAt).toLocaleString() : '',
      'Last Updated By': l.updatedBy || '',
      'Lead Agent': l.assignedAgent || '',
      'Secondary Agent': l.secondaryAgent || '',
      'Lost Reason': l.lostReason || '',
      'Site Visit': l.siteVisitAt ? new Date(l.siteVisitAt).toLocaleString() + (l.siteVisitStatus ? ' (' + l.siteVisitStatus + ')' : '') : '',
      'Notes Count': notes.length,
      'Notes': notesSummary
    };
  });

  const wb = XLSX.utils.book_new();
  const leadsSheet = XLSX.utils.json_to_sheet(leadRows);
  leadsSheet['!cols'] = [
    {wch:20},{wch:14},{wch:22},{wch:14},{wch:16},{wch:24},{wch:12},{wch:14},
    {wch:16},{wch:14},{wch:12},{wch:19},
    {wch:12},{wch:19},{wch:19},{wch:19},{wch:22},{wch:19},{wch:22},{wch:22},{wch:22},{wch:18},{wch:26},{wch:10},{wch:50}
  ];
  XLSX.utils.book_append_sheet(wb, leadsSheet, 'Leads');

  const stamp = new Date().toISOString().slice(0,10);
  const label = EXPORT_SCOPE_LABELS[scope] || 'all';
  XLSX.writeFile(wb, `3pin-leads-export-${label}-${stamp}.xlsx`);
  if(window.PinActivity) window.PinActivity.log('export', { x: `leads: ${label}` });
  closeExportModal();
  showToast('✓ Export downloaded');
}

// ═══════ DETAIL PANEL ═══════
// Self-healing lead views: opening a lead reads the lead itself (1 read) and, if its row in the lead
// views ever differs (a write that did not reach it), writes the row again — in one transaction
// with the read, so it can never put back an older copy. The list catches up at once, without
// waiting for the daily rebuild. Once per lead per visit.
const healed = new Set();
function healLeadRow(l){
  if(!l || healed.has(l.id) || !window.crmFirebase || !window.crmFirebase.healLead) return;
  healed.add(l.id);
  // What this page shows, without what only the page adds (threads, its own _ bookkeeping).
  const shown = Object.fromEntries(Object.entries(l).filter(([k]) => k !== 'notes' && k !== 'history' && !k.startsWith('_')));
  window.crmFirebase.healLead(l.id, shown).catch(() => {});
}
// An unsent note belongs to the lead it was typed on: switching leads keeps it with that lead
// (and brings it back on return) — never carried over to, and saved on, the next lead.
const noteDrafts = new Map();
let noteDraftBack = null;   // just opened: put its picked day back once the fields are drawn
function stashNoteDraft(){
  const inp = document.getElementById('noteInput');
  if(!inp || !currentDetailId) return;
  // A day picked and not saved yet is part of the draft.
  const when = noteFuChanged() ? [document.getElementById('noteFollowUpDate').value, document.getElementById('noteFollowUpTime').value] : null;
  if(inp.value.trim() || when) noteDrafts.set(currentDetailId, { text: inp.value, when, from: document.getElementById('noteFollowUpDate').dataset.shownFor || '' }); else noteDrafts.delete(currentDetailId);
}
// The lead's number under the name: tap to call (on a phone), or copy it.
function prettyPhone(raw){
  const s = String(raw || '').trim(), d = s.replace(/\D/g, '');
  if(d.length === 10) return '+91 ' + d.slice(0, 5) + ' ' + d.slice(5);
  if(d.length === 12 && d.startsWith('91')) return '+91 ' + d.slice(2, 7) + ' ' + d.slice(7);
  return s;
}
function renderDetailName(l){
  const name = String(l.name || '');
  document.getElementById('dpName').textContent = name;
  const h = document.getElementById('dpHdrName'); if(h) h.textContent = name;
  const a = document.getElementById('dpAvatar');
  if(a){
    const w = name.split(/\s+/).map(x => x.replace(/[^\p{L}]/gu, '')).filter(Boolean);
    a.textContent = w.length ? ([...w[0]][0] + (w.length > 1 ? [...w[w.length - 1]][0] : '')).toUpperCase() : '#';
  }
}
function renderDetailPhone(l){
  const box = document.getElementById('dpPhone');
  if(!box) return;
  const tel = String(l.phone || '').replace(/[^\d+]/g, '');
  box.hidden = !tel;
  if(!tel){ box.innerHTML = ''; return; }
  box.innerHTML = `<a class="dp-phone-num" href="tel:${escapeHtml(tel)}" aria-label="Call ${escapeHtml(prettyPhone(l.phone))}"><i class="fa-solid fa-phone" aria-hidden="true"></i> ${escapeHtml(prettyPhone(l.phone))}</a>`
    + `<button type="button" class="dp-phone-copy" aria-label="Copy the number" title="Copy the number"><i class="fa-regular fa-copy" aria-hidden="true"></i></button>`;
  box.querySelector('.dp-phone-copy').onclick = () => {
    const done = () => showToast('Number copied');
    if(navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(prettyPhone(l.phone)).then(done, () => showToast('Could not copy — select the number instead'));
  };
}
function openDetail(id){
  setTimeout(() => markReadOnlyLead(leads.find(x => x.id === id)), 0);
  const l = leads.find(x=>x.id===id);
  if(!l) return;
  if(currentDetailId !== id){
    stashNoteDraft();
    const inp = document.getElementById('noteInput');
    if(inp) inp.value = (noteDrafts.get(id) || {}).text || '';
    if(typeof hideMentionMenu === 'function') hideMentionMenu();
  } else stashNoteDraft();   // drawn again in place (an edit was saved): the picked day stays too
  noteDraftBack = id;
  currentDetailId = id;
  if(window.PinActivity) window.PinActivity.focus('lead', id, l.name);   // team activity: time on this lead
  // Collect any accept/decline that came in since this lead was last looked at.
  refreshVisitReplies(id);
  healLeadRow(l);
  renderDetailName(l);
  renderDetailPhone(l);
  const sub =
    l.source==='meta' ? 'Lead via Meta (Facebook/Instagram) Ads'
    : l.source==='tailortalk' ? `Lead via TailorTalk${l.tt && l.tt.leadSource ? ' · '+ttSourceLabel(l.tt.leadSource) : ''}`
    : isTtLead(l) ? 'Manually added lead · linked to a TailorTalk conversation'
    : 'Manually added lead';
  // A seller's lead carries its way over to the property card here, and back
  // again if that is where we came from — the two consoles are one workflow.
  document.getElementById('dpSub').innerHTML = escapeHtml(sub) + trackBackHtml(l);
  renderAiSummary(l);
  firstAiReadOnOpen(l);

  toggleDpMore(false);   // a lead opens with its rarer actions folded again
  const callBtn = document.getElementById('dpCallBtn');
  if(callBtn){
    const tel = String(l.phone || '').replace(/[^\d+]/g, '');
    callBtn.style.display = tel ? '' : 'none';
    if(tel) callBtn.href = 'tel:' + tel;
  }
  const waBtn = document.getElementById('dpWaBtn');
  const waUrl = waHref(l.phone);
  waBtn.style.display = waUrl ? '' : 'none';
  if(waUrl) waBtn.href = waUrl;
  // For a TailorTalk lead this opens the agent's OWN WhatsApp, not the business number the
  // lead has been chatting with — say so, because the message won't be in TailorTalk's chat.
  waBtn.innerHTML = '<i class="fa-brands fa-whatsapp" aria-hidden="true"></i><span class="dp-act-n">WhatsApp</span>' + (isTtLead(l) ? '<span class="dp-wa-mine"> from my phone</span>' : '');
  waBtn.setAttribute('aria-label', isTtLead(l) ? 'WhatsApp from my phone' : 'WhatsApp');
  // The business number's own thread, which the button above is NOT.
  const ttBtn = document.getElementById('dpTtBtn');
  if(ttBtn){
    const ttUrl = ttChatUrl(l);
    ttBtn.hidden = !ttUrl;
    if(ttUrl){ ttBtn.href = ttUrl; ttBtn.target = TT_TAB; }
  }
  waBtn.title = isTtLead(l) ? 'Opens WhatsApp on this device. It is not sent from the business number and will not appear in the TailorTalk chat.' : '';

  renderDetailStageRow(l);
  renderDetailAgents(l);
  renderStandSection(l);
  renderFollowUpSpotlight(l);
  renderDetailInfo(l);
  // Scored from the lead document straight away, then again in
  // loadLeadThreads() once the notes arrive — the notes carry the objections,
  // which move the answer more than any stored field does.
  renderMatchingProperties(l);
  renderCampaignSection(l);
  ttChatExpanded.delete(id);
  tlExpanded.delete(id);
  renderTtSection(l);
  if(isTtLead(l)){
    const cached = ttStateCache.get(l.id);
    if(!cached || cached.at !== l.tt.lastEventAt || cached.error) loadTtState(l);
  }

  const rawSec = document.getElementById('dpRawSec');
  if(l.source==='meta' && l.rawFieldData){
    rawSec.style.display='';
    document.getElementById('dpRaw').textContent = JSON.stringify(l.rawFieldData, null, 2);
  } else {
    rawSec.style.display='none';
  }

  renderNotes(l);
  renderNoteFollowUpFields(l);
  if(noteDraftBack === l.id){
    // Not when someone moved the follow-up meanwhile, or the day has passed: the note comes back without it.
    const d = noteDrafts.get(l.id) || {}, when = d.when;
    if(when && d.from === String(l.followUpAt || '') && !(when[0] && parseFollowUpRaw(when[0], when[1]) <= Date.now())){ document.getElementById('noteFollowUpDate').value = when[0]; document.getElementById('noteFollowUpTime').value = when[1]; syncNoteBar(); }
    noteDraftBack = null;
  }
  renderDetailsSentToggle(l);
  renderHistory(l);
  if(window.AppNav && window.AppNav.openLayer) window.AppNav.openLayer('dp', leadBack);   // Back closes the lead
  document.getElementById('dp').classList.add('open');
  // The lead pane scrolls, not #dp — and resetting the page scroll here used to
  // throw away the caller's place in a long list, which closeDetail() then
  // returned them to the top of.
  const dpb = document.querySelector('#dp .dp-body');
  if(dpb) dpb.scrollTop = 0;
  // A sheet is per-viewing: opening the next lead should not inherit the last
  // one's open conversation on a narrow screen.
  convSheetOpen = false;
  initDpResizer();
  syncConversationPane();
  // Live for as long as this lead is on screen.
  watchTtState(l);
  // Notes + history live in subcollections — load them on open (the board
  // never needs them). Renders again once they arrive.
  loadLeadThreads(l);
}

// Lead Info block — its own function so a TailorTalk update can refresh it on an open lead.
// What they want, beside their name — and, before anything else, that they asked not to be messaged:
// the switches for that are in the details, which can be behind a tab.
function renderLeadWant(l){
  const want = document.getElementById('dpWant');
  if(!want) return;
  const stop = waOptedOut(l) ? 'No WhatsApp messages' : waNoOffers(l) ? 'No WhatsApp offers' : '';
  // Each one opens Edit on itself: a wrong budget is put right where it is read.
  const ro = !!(window.crmFirebase && window.crmFirebase.isReadOnly && window.crmFirebase.isReadOnly(l.id));
  const asks = !ro && !isSellerLead(l) && !isBusinessLead(l);
  const chip = ([ico, v, field, cls]) => { const inner = `<i class="${ico}" aria-hidden="true"></i>${escapeHtml(v)}`;
    return ro ? `<span class="${cls}">${inner}</span>` : `<button type="button" class="${cls}" title="Change" onclick="editLeadField('${l.id}','${field}')">${inner}</button>`; };
  want.innerHTML = (stop ? `<span class="stop"><i class="fa-solid fa-ban" aria-hidden="true"></i>${stop}</span>` : '')
    + [['fa-solid fa-house', l.propertyInterest || (asks && 'Add what they want'), 'lmInterest', l.propertyInterest ? '' : 'add'],
       ['fa-solid fa-indian-rupee-sign', l.budget || (asks && 'Add budget'), 'lmBudget', l.budget ? '' : 'add'],
       ['fa-regular fa-circle-question', l.enquiryType, 'lmEnquiryType', 'type']]
      .filter(x => x[1]).map(chip).join('');
}
// Opens Edit on the one field that is wrong or missing.
function editLeadField(id, fieldId){
  openEditLeadModal(id);
  setTimeout(() => { const f = document.getElementById(fieldId); if(f){ f.focus(); f.scrollIntoView({ block:'center' }); } }, 60);
}
function renderDetailInfo(l){
  const agent = !!(window.crmFirebase && window.crmFirebase.isAgent && window.crmFirebase.isAgent());
  const row = (label, html, field) => `<div class="info-b"><div class="info-b-l">${label}</div><div class="info-b-v">${html || '<span class="info-none">Not given</span>'}</div>
    ${agent && field === 'lmPhone' ? '' : `<button type="button" class="info-edit" onclick="editLeadField('${l.id}','${field}')" aria-label="${html ? 'Edit' : 'Add'} ${label.toLowerCase()}">${html ? '<i class="fa-solid fa-pen" aria-hidden="true"></i>' : 'Add'}</button>`}</div>`;
  renderLeadWant(l);
  const infoHtml = `
    ${l.channel?`<div class="info-b"><div class="info-b-l">Channel</div><div class="info-b-v">${channelLabel(l.channel)}</div></div>`:''}
    ${row('Phone', l.phone && `<a href="tel:${encodeURIComponent(l.phone)}">${escapeHtml(l.phone)}</a>`, 'lmPhone')}
    ${row('Email', l.email && `<a href="mailto:${encodeURIComponent(l.email)}">${escapeHtml(l.email)}</a>`, 'lmEmail')}
    ${!l.phone && isTtLead(l) && l.tt.handle?`<div class="info-b"><div class="info-b-l">Instagram</div><div class="info-b-v"><a href="https://instagram.com/${encodeURIComponent(l.tt.handle)}" target="_blank" rel="noopener">@${escapeHtml(l.tt.handle)}</a></div></div>`:''}
    ${row('Enquiry type', escapeHtml(l.enquiryType || ''), 'lmEnquiryType')}
    ${row('Property / Locality', escapeHtml(l.propertyInterest || ''), 'lmInterest')}
    ${row('Budget', escapeHtml(l.budget || ''), 'lmBudget')}
    ${l.formId?`<div class="info-b"><div class="info-b-l">Meta Form ID</div><div class="info-b-v">${escapeHtml(l.formId)}</div></div>`:''}
    ${l.adId?`<div class="info-b"><div class="info-b-l">Meta Ad ID</div><div class="info-b-v">${escapeHtml(l.adId)}</div></div>`:''}
    <div class="info-b pl-row" id="dpPropLinks">${propertyLinksInner(l)}</div>
    ${isSellerLead(l) || l.listingId ? `<div class="info-b pl-row"><div class="info-b-l">Listing</div><div class="info-b-v pl-chips">
      ${l.listingId
        // Already on the board: straight to its card (with its code, when the board recorded one).
        ? `<span class="pl-chip"><a href="propertytrack.html?listing=${encodeURIComponent(l.listingId)}" title="Open this property's card on the Shoot &amp; Media board">${l.listingCode ? `<b>${escapeHtml(l.listingCode)}</b>` : ''}🏷️ Open its card →</a></span>`
        : `<span class="pl-chip"><a href="propertytrack.html?nav=sellers" title="Track this property's details, shoot and brochure on the Shoot &amp; Media board">🏷️ Track this listing →</a></span>`}
    </div></div>` : ''}
  `;
  // A snapshot redraw must not throw away a property search being typed.
  const plFocused = document.activeElement && document.activeElement.id === 'plInput';
  document.getElementById('dpInfo').innerHTML = infoHtml;
  if(plFocused){ const i = document.getElementById('plInput'); if(i){ i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }
  if((l.propertyCodes || []).length && !inventory) loadInventory().then(() => { if(currentDetailId === l.id) renderPropertyLinks(l.id); });

  const metaHtml = `
    <div class="dp-meta-item"><span class="dp-meta-l">Contacted</span><span class="dp-meta-v">${new Date(l.contactAt||l.createdAt).toLocaleString([], { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' })}</span></div>
    <div class="dp-meta-item"><span class="dp-meta-l">Added</span><span class="dp-meta-v">${new Date(l.createdAt).toLocaleString([], { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' })}</span></div>
    ${l.createdBy?`<div class="dp-meta-item"><span class="dp-meta-l">By</span><span class="dp-meta-v">${escapeHtml(l.createdBy.split('@')[0])}</span></div>`:''}
    ${l.updatedBy?`<div class="dp-meta-item"><span class="dp-meta-l">Updated by</span><span class="dp-meta-v">${escapeHtml(l.updatedBy.split('@')[0])}</span></div>`:''}
  `;
  document.getElementById('dpMeta').innerHTML = metaHtml;
}

// ═══════ PROPERTY LINKS (lead ↔ inventory, crm-assets/propertyLinks.js) ═══════
// lead.propertyCodes are inventory ids. Automation links codes a lead already talks about; a
// person links more from here, or unlinks one — which automation then never re-adds.
let inventory = null;
let inventoryLoading = null;
let propLinkOpenFor = null;
let propLinkQuery = '';
// Set when the last inventory read failed, so the pickers can say so (with a retry) instead of
// showing "Loading..." for ever.
let inventoryFailed = false;
function retryInventory(leadId){
  inventoryFailed = false;
  if(leadId) renderPropertyResults(leadId);
  loadInventory().then(() => { if(leadId && propLinkOpenFor === leadId) renderPropertyResults(leadId); });
}
function loadInventory(){
  if(inventory && inventory.length) return Promise.resolve(inventory);
  if(!inventoryLoading){
    inventoryLoading = Promise.resolve(window.crmFirebase && window.crmFirebase.getInventory ? window.crmFirebase.getInventory() : [])
      // An empty list is kept for what it says, but not trusted for good: it is what a read made
      // too early returns, so the next caller asks again.
      .then(list => { inventory = Array.isArray(list) ? list : []; if(!inventory.length) inventoryLoading = null; return inventory; })
      .catch(() => { inventoryLoading = null; inventoryFailed = true; return []; });
    inventoryFailed = false;
  }
  return inventoryLoading;
}
const inventoryById = id => (inventory || []).find(p => p.id === id) || null;
// "Leads for this property": a lead holds the property's id (linked here) or its code (linked by the
// board's sync, which goes by the code on the card) — either is the same property. Codes compare
// without case or punctuation ("tnag-0002" is TNAG0002), as the board does.
const propKey = c => String(c || '').toUpperCase().replace(/[^A-Z0-9]+/g, '');
function leadHasProperty(l, pid){
  const have = l.propertyCodes || [];
  if(have.includes(pid)) return true;
  const p = inventoryById(pid);
  const keys = new Set([propKey(pid), propKey(propertyCodeOf(p))].filter(Boolean));
  return have.some(c => keys.has(propKey(c)));
}
// A site visit stores a CODE, because that is what an agent quotes. "TNAG0002"
// is no help deciding which of today's two visits to leave for first, so
// anywhere a person reads it, it gets the name as well.
function propertyTitleOf(code){
  if(!code) return '';
  const p = (inventory || []).find(x => propertyCodeOf(x) === code || x.name === code);
  return p && p.name ? p.name : '';
}
// "ANR003" for coded rows; older inventory rows only have a number as their id, so they go by name.
const propertyCodeOf = p => p && p.propertyCode && !/^\d+$/.test(p.propertyCode) ? p.propertyCode : '';
function propertyShortLabel(id){
  const p = inventoryById(id);
  if(!p) return /^\d+$/.test(id) ? `Property ${id}` : id;
  return [propertyCodeOf(p), p.name].filter(Boolean).join(' · ') || id;
}
function propertyLinksInner(l){
  const ids = l.propertyCodes || [];
  const chips = ids.map(id => {
    const p = inventoryById(id);
    const code = p ? propertyCodeOf(p) : (/^\d+$/.test(id) ? '' : id);
    const title = p ? [p.name, p.location, p.config, p.startingPrice].filter(Boolean).join(' · ') : id;
    return `<span class="pl-chip${p && p.soldOut ? ' sold' : ''}"><a href="dashboard.html?property=${encodeURIComponent(id)}" target="_blank" rel="noopener" title="${escapeHtml(title)}">${code ? `<b>${escapeHtml(code)}</b>` : ''}${p && p.name ? `<span>${escapeHtml(p.name)}</span>` : (code ? '' : escapeHtml(propertyShortLabel(id)))}${p && p.soldOut ? '<i>sold</i>' : ''}</a><button type="button" aria-label="Unlink ${escapeHtml(propertyShortLabel(id))}" title="Unlink" onclick="unlinkProperty('${l.id}','${escapeHtml(id)}')">×</button></span>`;
  }).join('');
  const open = propLinkOpenFor === l.id;
  return `<div class="info-b-l">Properties</div>
    <div class="info-b-v">
      <div class="pl-chips">${chips || '<span class="pl-none">None linked</span>'}${open ? '' : `<button type="button" class="pl-add" onclick="openPropertyLink('${l.id}')">＋ Link</button>`}</div>
      ${open ? `<div class="pl-pick">
        <div class="pl-pick-row"><input id="plInput" autocomplete="off" placeholder="Search code, name or area…" value="${escapeHtml(propLinkQuery)}" oninput="propLinkQuery=this.value; renderPropertyResults('${l.id}')" onkeydown="if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closePropertyLink()}"><button type="button" class="pl-cancel" onclick="closePropertyLink()">Done</button></div>
        <div class="pl-results" id="plResults">${propertyResultsHtml(l)}</div>
      </div>` : ''}
    </div>`;
}
function propertyResultsHtml(l){
  if(!inventory) return inventoryFailed
    ? `<div class="pl-empty">Could not read the inventory. <button type="button" class="pl-retry" onclick="retryInventory('${escapeHtml(l.id)}')">Retry</button></div>`
    : '<div class="pl-empty">Loading inventory…</div>';
  const ids = new Set(l.propertyCodes || []);
  const q = propLinkQuery.trim().toLowerCase();
  const matches = inventory.filter(p => !ids.has(p.id) && (!q || [p.id, p.propertyCode, p.name, p.location, p.config].join(' ').toLowerCase().includes(q))).slice(0, 8);
  if(!matches.length) return '<div class="pl-empty">No matching property</div>';
  return matches.map(p => `<button type="button" onclick="linkProperty('${l.id}','${escapeHtml(p.id)}')">${propertyCodeOf(p) ? `<b>${escapeHtml(propertyCodeOf(p))}</b> ` : ''}${escapeHtml(p.name || p.id)}<small>${escapeHtml([p.location, p.config, p.startingPrice, p.soldOut ? 'sold' : ''].filter(Boolean).join(' · '))}</small></button>`).join('');
}
function renderPropertyLinks(leadId){
  const el = document.getElementById('dpPropLinks');
  const l = leads.find(x => x.id === leadId);
  if(!el || !l) return;
  el.innerHTML = propertyLinksInner(l);
}
function renderPropertyResults(leadId){
  const el = document.getElementById('plResults');
  const l = leads.find(x => x.id === leadId);
  if(el && l) el.innerHTML = propertyResultsHtml(l);
}
function openPropertyLink(leadId){
  propLinkOpenFor = leadId; propLinkQuery = '';
  renderPropertyLinks(leadId);
  const inp = document.getElementById('plInput'); if(inp) inp.focus();
  loadInventory().then(() => { if(propLinkOpenFor === leadId) renderPropertyResults(leadId); });
}
function closePropertyLink(){
  const id = propLinkOpenFor;
  propLinkOpenFor = null; propLinkQuery = '';
  if(id) renderPropertyLinks(id);
}
function linkProperty(leadId, propertyId){
  const l = leads.find(x => x.id === leadId);
  if(!l || (l.propertyCodes || []).includes(propertyId)) return;
  const now = Date.now();
  l.propertyCodes = [...(l.propertyCodes || []), propertyId];
  l.unlinkedPropertyIds = (l.unlinkedPropertyIds || []).filter(x => x !== propertyId);
  addHistory(l, 'field', `Linked to property <b>${escapeHtml(propertyShortLabel(propertyId))}</b>`);
  l.updatedAt = now; l.updatedBy = currentUserEmail || l.updatedBy || null; l.lastActionType = 'field';
  persistLead(l);
  propLinkQuery = '';
  renderPropertyLinks(leadId);
  const inp = document.getElementById('plInput'); if(inp) inp.focus();
  if(currentDetailId === leadId) renderHistory(l);
}
function unlinkProperty(leadId, propertyId){
  const l = leads.find(x => x.id === leadId);
  if(!l) return;
  const now = Date.now();
  l.propertyCodes = (l.propertyCodes || []).filter(x => x !== propertyId);
  if(!(l.unlinkedPropertyIds || []).includes(propertyId)) l.unlinkedPropertyIds = [...(l.unlinkedPropertyIds || []), propertyId];
  addHistory(l, 'field', `Unlinked property <b>${escapeHtml(propertyShortLabel(propertyId))}</b>`);
  l.updatedAt = now; l.updatedBy = currentUserEmail || l.updatedBy || null; l.lastActionType = 'field';
  persistLead(l);
  renderPropertyLinks(leadId);
  if(currentDetailId === leadId){ renderHistory(l); renderMatchingProperties(l); }   // it can be linked again
}
// crm.html?propertyId=ANR003 (from Property Intelligence and property pages): only the leads
// linked to that property, until the chip is cleared.
let propertyFilter = null;
try{ propertyFilter = new URLSearchParams(location.search).get('propertyId') || null; }catch(e){}
function clearPropertyFilter(){
  propertyFilter = null;
  try{ const u = new URL(location.href); u.searchParams.delete('propertyId'); history.replaceState(null, '', u.pathname + u.search + u.hash); }catch(e){}
  renderLeadFilterBar();
  applyFilters();
}

// ── crm.html?lead=<id> — open one lead straight away ──
// Arriving from the Property & Media board (&from=track&listing=<id>) also
// shows a way back to the exact card you came from, because a link that
// strands you somewhere is worse than no link. The lead may not have arrived
// from Firestore yet, so this retries until the snapshot lands.
let pendingLeadOpen = null, pendingLeadTries = 0;
let cameFromTrack = null;   // { leadId, listingId } when we arrived from the board — for that lead only
try{
  const q = new URLSearchParams(location.search);
  pendingLeadOpen = q.get('lead') || null;
  // From the Match page's "Follow-up": open the lead at its follow-up.
  if(q.get('followup') === '1') window.__openAtFollowup = true;
  if(q.get('from') === 'track') cameFromTrack = { leadId: q.get('lead') || null, listingId: q.get('listing') || null };
}catch(e){}
function openPendingLead(){
  if(!pendingLeadOpen) return;
  if(leads.some(l => l.id === pendingLeadOpen)){
    const id = pendingLeadOpen; pendingLeadOpen = null;
    // Keep ?lead= out of the URL once used, so a refresh does not fight the
    // user's own navigation — same rule AppNav.takeNav() follows. Taken out BEFORE the lead opens:
    // the lead's own history entry is pushed on top of this one, and Back (then a refresh) must land
    // on the plain CRM, not reopen the lead.
    try{ const u = new URL(location.href); ['lead', 'from', 'listing', 'followup'].forEach(k => u.searchParams.delete(k)); history.replaceState(history.state, '', u.pathname + u.search + u.hash); }catch(e){}
    openDetail(id);
    if(window.__openAtFollowup){
      window.__openAtFollowup = false;
      setTimeout(() => { const f = document.getElementById('dpFuSpotlight'); if(f){ f.scrollIntoView({ block:'center' }); const b = f.querySelector('.done') || document.querySelector('#dpStand .st-step button') || document.getElementById('noteInput'); if(b) b.focus({ preventScroll: true }); } }, 300);
    }
  } else if(leadsFromServer || ++pendingLeadTries > 40){
    // The server's own list has it or not: say so now, not after forty redraws (forty minutes).
    pendingLeadOpen = null;
    showToast('That lead could not be found — it may have been deleted');
  }
}
// The way back to the board, rendered into the lead panel's header.
function trackBackHtml(l){
  // "Back to the property card" only on the lead the board sent us to — not on every lead after.
  const from = cameFromTrack && cameFromTrack.leadId === l.id ? cameFromTrack : null;
  const listingId = (from && from.listingId) || l.listingId || null;
  if(!listingId && !isSellerLead(l)) return '';
  const href = listingId
    ? 'propertytrack.html?listing=' + encodeURIComponent(listingId)
    : 'propertytrack.html?nav=sellers';
  const label = from ? '← Back to the property card'
    : (listingId ? '🏷️ Open its property card' : '🏷️ Track this listing');
  return `<a class="dp-track-link" href="${href}" title="Shoot &amp; Media Track">${label}</a>`
    + `<button type="button" class="dp-track-link not" onclick="markNotSeller('${escapeHtml(l.id)}')" title="This person is a buyer or tenant, not the owner">Not a seller? Move back to leads</button>`;
}

// One click to undo a wrong "seller": the lead goes back to Property Enquiry and STAYS there
// (held, so neither TailorTalk nor the AI re-tags it), it is kept off the Property & Media board,
// and its card there is removed — but only while it is still the empty card made automatically.
// A card with a shoot, media or remarks on it is left for a person to delete on the board.
async function markNotSeller(leadId){
  const l = leads.find(x => x.id === leadId);
  if(!l) return;
  if(!confirm(`Move ${l.name || 'this lead'} back to leads as a buyer/tenant enquiry? It comes off the Shoot & Media board.`)) return;
  const enquiryType = (typeof enquiryTypes !== 'undefined' && enquiryTypes.find(t => /^property enquiry$/i.test(t))) || 'Property Enquiry';
  const listingId = l.listingId || null;
  let cardNote = '';
  if(listingId && window.crmFirebase.getListing){
    try{
      const card = await window.crmFirebase.getListing(listingId);
      // Only a card nobody worked on is removed — the board's own rule (track-assets/seller-sync.js):
      // planned cuts, tags, a description, an address, a requested brochure all count as work.
      const untouched = !!card && typeof window.isUntouchedCard === 'function' && window.isUntouchedCard(card);
      if(card && untouched){ await window.crmFirebase.deleteListing(listingId); cardNote = ' Its empty board card was removed.'; }
      else if(card){ cardNote = ' Its board card has work on it, so it was kept — delete it on the Shoot & Media board if it should go.'; }
    }catch(e){ cardNote = ' Its board card could not be checked — delete it on the Shoot & Media board if it is still there.'; }
  }
  l.enquiryType = enquiryType;
  l.ttHold = { ...(l.ttHold || {}), enquiryType: true };
  l.listingSkipped = true;
  if(cardNote.startsWith(' Its empty')) l.listingId = null;
  try{
    await window.crmFirebase.setLeadFields(l.id, { enquiryType, 'ttHold.enquiryType': true, listingSkipped: true,
      ...(l.listingId ? {} : { listingId: null }), updatedAt: Date.now(), updatedBy: currentUserEmail || null });
  }catch(e){ showToast('Could not save — check your connection and try again'); return; }
  addHistory(l, 'field', `Marked <b>not a seller</b> — moved back to leads as ${escapeHtml(enquiryType)}.${escapeHtml(cardNote)}`);
  showToast('✓ Moved back to leads.' + cardNote);
  if(currentDetailId === l.id) openDetail(l.id);
  applyFilters();
}

// Fetch a lead's notes + history subcollections into the in-memory object and
// re-render the panels. Merges with anything already on the object (e.g. a
// parent still carrying pre-migration arrays) and de-dupes by id, so nothing
// is ever dropped during the cutover window.
// A lead's notes and history: all of it the first time it is opened in this visit; after that only
// what was added since (with a 5-minute margin) — merged into what is already here.
// All of it (replacing what is here, so a note deleted elsewhere goes too) the first time, on a
// TailorTalk event (full), when the TailorTalk activity changed since, and when the last full read
// is over 10 minutes old. Otherwise only what was added since the last read — with an hour's margin
// for a device whose clock is off — merged in.
const threadsAt = new Map();   // leadId → { at, fullAt, tt }
const THREADS_FULL_EVERY = 10 * 60000;
async function loadLeadThreads(l, full){
  try{
    const have = Array.isArray(l.notes) && Array.isArray(l.history);
    const was = threadsAt.get(l.id);
    const tt = (l.tt && l.tt.lastEventAt) || 0;
    const whole = full || !have || !was || was.tt !== tt || Date.now() - was.fullAt > THREADS_FULL_EVERY;
    const since = whole ? 0 : was.at - 60 * 60000;
    const startedAt = Date.now();
    const [notes, history] = await Promise.all([
      window.crmFirebase.getLeadNotes(l.id, since),
      window.crmFirebase.getLeadHistory(l.id, since)
    ]);
    threadsAt.set(l.id, { at: startedAt, fullAt: whole ? startedAt : was.fullAt, tt });
    const byId = (arr) => { const m = new Map(); (arr||[]).forEach(x => { if(x && x.id) m.set(x.id, x); }); return m; };
    const own = docThreads.get(l.id) || {};
    const notesMap = byId(whole ? own.notes : l.notes); byId(notes).forEach((v,k)=>notesMap.set(k,v));
    const histMap = byId(whole ? own.history : l.history); byId(history).forEach((v,k)=>histMap.set(k,v));
    l.notes = Array.from(notesMap.values()).sort((a,b)=>(a.createdAt||0)-(b.createdAt||0));
    l.history = Array.from(histMap.values()).sort((a,b)=>(a.at||0)-(b.at||0));
    recomputeNoteMeta(l);
    if(currentDetailId === l.id && document.getElementById('dp').classList.contains('open')){
      renderNotes(l);
      renderHistory(l);
      renderFollowUpSpotlight(l);
      if(isTtLead(l)) renderTtSection(l);
      // The notes have only just arrived, and they are where the objections
      // live — "said the price is high", "too far from his office". Those
      // change the matching more than any field on the lead does, so the
      // match list is scored again now that they are here.
      renderMatchingProperties(l);
    }
  } catch(e){
    console.error('loadLeadThreads failed:', e);
  }
}

// ═══════ MATCHING PROPERTIES ═══════
//
// "What do we show them?" — the reverse of the Properties console's Matching
// Buyers tab, and deliberately the same engine and the same panel, so the two
// screens can never disagree about a pair.
//
// Sellers and vendors are skipped: this section answers a BUYER's question.
// A seller's own listing work belongs on the Property & Media board, which is
// where the Lead Info block already points them.
function renderMatchingProperties(l){
  const sec = document.getElementById('dpMatchSec');
  const el = document.getElementById('dpMatch');
  if(!sec || !el || !window.PinMatch || !window.PinMatchPanel) return;

  // A seller is never matched to properties — they are not buying one, and
  // every field on their record means the opposite of a buyer's. The useful
  // question runs the other way, so it is asked the other way: who is
  // already waiting for what this owner is selling? That is the sentence
  // that wins a listing.
  if(isSellerLead(l)){ renderWaitingBuyersForOwner(l); return; }
  // A vendor or a collaboration is neither, and gets no section at all.
  if(!window.PinMatch.isBuyerLead(l)){ sec.hidden = true; return; }
  sec.hidden = false;
  setMatchSectionTitle('Properties for this buyer');
  PinMatchPanel.busy(el, 'Scoring the inventory against this requirement…');

  loadInventory().then(list => {
    if(currentDetailId !== l.id) return;       // moved on while the read was in flight
    if(!list.length){
      el.classList.add('pm');
      el.innerHTML = '<div class="pm-empty">The inventory has not loaded yet.</div>';
      return;
    }
    const req = PinMatch.requirementProfile(l, { inventory: list, notes: l.notes });
    // Nothing to go on. Say which field would unlock it rather than showing
    // an empty list — the fix is thirty seconds of typing, and this is the
    // one moment the person who can do it is looking at the record.
    if(!req.budget && !req.localities && !req.bhk && !req.types){
      el.classList.add('pm');
      el.innerHTML = '<div class="pm-empty">Nothing to match on yet. Fill in <b>Property / Locality</b> or <b>Budget</b> above'
        + ' — an area, a budget or "3BHK" is enough to rank the whole inventory against this buyer.</div>';
      return;
    }
    const matches = PinMatch.propertiesFor(req, list, {
      includeVetoed: true, includeSeen: true, minPct: 40, limit: 40
    });
    const live = matches.filter(m => !m.vetoed).length;
    setLeadTabCount('match', live);
    // An agent: where they stand with each property — theirs, shared with them, asked for, refused,
    // or only a summary — and "Request details" right on the row, for this client.
    const asAgent = !!(window.crmFirebase && window.crmFirebase.isAgent && window.crmFirebase.isAgent());
    const agentState = p => {
      if(!asAgent || !p._access) return '';
      if(p._access === 'own' || p._access === 'co') return 'Your property';
      if(p._access === 'granted') return 'Shared with you' + (p._grant && p._grant.until ? ' until ' + new Date(p._grant.until).toLocaleDateString('en-IN', { day:'numeric', month:'short' }) : '');
      if(p._pending) return '⏳ Details requested — waiting';
      if(p._refused) return '✗ Not approved' + (p._refused.note ? ': “' + p._refused.note + '”' : '') + ' — you can ask again';
      return '🔒 Summary only';
    };
    PinMatchPanel.render(el, matches, {
      fold: true,
      title: live === 1 ? '1 property worth sending' : `${live} properties worth sending`,
      subtitle: `out of ${list.length} in the inventory`,
      empty: 'Nothing in the inventory fits this requirement yet. The ruled-out list below says why for each one'
        + ' — which is also the brief to go sourcing against.',
      shape: m => ({
        code: m.property.code || '',
        name: m.p.name || m.p.id,
        sub: [
          m.p.location, m.p.config,
          m.property.priceLo != null ? PinMatch.priceLabel(m.property) : m.p.startingPrice,
          m.alreadyShared ? '· already linked or shared' : '',
          agentState(m.p)
        ].filter(Boolean).join(' · '),
        actions: [
          { id:'open', key:m.p.id, label:'Open property →', href:'dashboard.html?property=' + encodeURIComponent(m.p.id), blank:true, primary:!(asAgent && m.p._access === 'summary' && !m.p._pending) },
          asAgent && m.p._access === 'summary' && !m.p._pending ? { id:'request', key:m.p.id, label: m.p._refused ? 'Ask again' : 'Request details', primary:true } : null,
          m.alreadyShared || (window.crmFirebase && window.crmFirebase.isReadOnly && window.crmFirebase.isReadOnly(l.id)) || (asAgent && m.p._access === 'summary') ? null : { id:'link', key:m.p.id, label:'Link to this lead' }
        ].filter(Boolean)
      }),
      onAction: (act, key) => {
        if(act === 'request' && asAgent){
          const btn = [...el.querySelectorAll('[data-pm-act="request"]')].find(b => b.getAttribute('data-pm-key') === String(key));
          const p = list.find(x => String(x.id) === String(key));
          const first = String(l.name || '').trim().split(/\s+/)[0];
          const want = [l.propertyInterest, l.budget ? 'budget ' + l.budget : ''].filter(Boolean).join(', ');
          const reason = `For my client${first ? ' ' + first : ''}${want ? ' (' + want + ')' : ''} — ${p && p.name ? p.name : 'this property'} fits what they want.`;
          if(btn){ btn.disabled = true; btn.textContent = 'Sending…'; }
          window.crmFirebase.agentAction('request', { kind:'property', targetId:String(key), reason:reason.slice(0, 480), clientLeadId:l.id })
            .then(() => {
              if(p) p._pending = 'sent';
              if(typeof showToast === 'function') showToast('Request sent — you’ll see the answer in My Day');
              renderMatchingProperties(l);
            })
            .catch(e => {
              if(btn){ btn.disabled = false; btn.textContent = 'Request details'; }
              if(typeof showToast === 'function') showToast('✗ ' + (e && e.message || 'Could not send the request'));
            });
          return;
        }
        // Reuses the existing link path, so a property linked from here is
        // indistinguishable from one linked by hand — same history entry,
        // same automation rules.
        if(act === 'link'){
          const btn = [...el.querySelectorAll('[data-pm-act="link"]')].find(b => b.getAttribute('data-pm-key') === String(key));
          if(btn && btn.getAttribute('aria-disabled') === 'true') return;
          linkProperty(l.id, key);
          const now = leads.find(x => x.id === l.id);
          if(!now || !(now.propertyCodes || []).includes(key)) return;   // refused (read only), and said so
          if(btn){ btn.setAttribute('aria-disabled', 'true'); btn.textContent = '✓ Linked'; }
          showToast('✓ Linked — see Details to remove it');
        }
      }
    });
    renderMatchMore(l, 'buyer');
  });
}

// The section heading changes with the question being answered, so the same
// box never says "Properties for this buyer" above a list of people.
function setMatchSectionTitle(text){
  const t = document.querySelector('#dpMatchSec .sec-t');
  if(t) t.textContent = text;
  const tab = document.querySelector('#dpTab-match span');
  if(tab) tab.textContent = /^Buyers/.test(text) ? 'Buyers' : 'Properties';
  setLeadTabCount('match', 0);   // until this lead's own matches are in
}

// ═══════ BUYERS WAITING FOR AN OWNER'S PROPERTY ═══════
//
// The seller half of matching, and the one with the clearest commercial
// value: before you pitch an owner for their listing, know how many buyers
// are already looking for exactly what they have.
//
// Scored from the owner's own description of their property — which for a
// TailorTalk seller is usually the only description that exists — against
// every buyer in the CRM, through the same engine and the same panel as
// everywhere else.
function renderWaitingBuyersForOwner(l){
  const sec = document.getElementById('dpMatchSec');
  const el = document.getElementById('dpMatch');
  if(!sec || !el) return;
  sec.hidden = false;
  setMatchSectionTitle('Buyers waiting for a property like this');

  const owner = PinMatch.ownerPropertyProfile(l);
  // Nothing usable about the property yet. Say what would unlock it — for a
  // seller that is the locality, the configuration and the asking price.
  if(!owner.localities.length && owner.priceLo == null && !owner.bhk.length){
    el.classList.add('pm');
    el.innerHTML = '<div class="pm-empty">Nothing about the property yet. Once <b>Property / Locality</b> says'
      + ' what they are selling and roughly where — "3BHK in Anna Nagar" is enough —'
      + ' every buyer in the CRM will be scored against it.</div>';
    return;
  }

  PinMatchPanel.busy(el, 'Scoring every buyer against this property…');
  loadInventory().then(list => {
    if(currentDetailId !== l.id) return;
    const matches = PinMatch.buyersFor(owner, leads, {
      inventory: list,
      stageKeyOf: crmStageKeyOf,
      includeVetoed: true, minPct: 40, limit: 30
    });
    const live = matches.filter(m => !m.vetoed).length;
    PinMatchPanel.render(el, matches, {
      fold: true,
      title: live === 0 ? 'No buyer is waiting for this yet'
        : live === 1 ? '1 buyer is already waiting' : `${live} buyers are already waiting`,
      subtitle: live ? 'worth saying out loud when you pitch for the listing' : '',
      empty: 'No buyer on the CRM is looking for anything like this yet — worth knowing before promising the owner a quick sale.',
      shape: m => ({
        name: m.lead.name || '(no name)',
        sub: [m.lead.propertyInterest, m.lead.budget ? 'budget ' + m.lead.budget : ''].filter(Boolean).join(' · '),
        actions: [{ id:'open', key:m.lead.id, label:'Open this buyer →', primary:true }]
      }),
      onAction: (act, key) => { if(act === 'open') openDetail(key); }
    });
    renderMatchMore(l, 'seller');
  });
}

// ═══════ BEYOND THE INVENTORY — and the requirement as it was reviewed ═══════
//
// The list above ranks the onboarded inventory, in the browser. Under it: what is NOT onboarded
// yet — Shoot board cards, seller leads nobody has processed, agent submissions — from
// /api/match (api/_match.js), the same engine and the same answers as the Match page and Eåsy,
// with an agent's view redacted on the server. And one line on the requirement itself: read from
// the CRM fields and the chat, or reviewed (by whom, when, and whether it changed since).
const matchMoreCache = new Map();   // leadId → { at, rows, error }
async function matchApi(body){
  const token = await window.crmAuth.getIdToken();
  const r = await fetch('/api/match', { method:'POST', headers:{ 'Content-Type':'application/json', Authorization:'Bearer ' + token }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if(!r.ok || j.ok === false) throw new Error(j.error || 'Matching is not available just now');
  return j;
}
function renderMatchMore(l, kind){
  const box = document.getElementById('dpMatchMore');
  if(!box) return;
  const id = encodeURIComponent(l.id);
  if(kind === 'seller'){
    box.innerHTML = `<div class="pm pm-more-box"><div class="pm-hdr"><span class="pm-hdr-sub">Every buyer, with filters and the full reasons:</span><span class="pm-hdr-sp"></span>`
      + `<a class="pm-btn" href="match.html?seller=${id}" target="_blank" rel="noopener">Open in Match →</a></div></div>`;
    return;
  }
  const r = l.reqs || null;
  const fp = window.PinMatch && PinMatch.reqFingerprint ? PinMatch.reqFingerprint(l) : null;
  const stale = !!(r && r.fp && fp && r.fp !== fp);
  const n = r && Array.isArray(r.items) ? r.items.filter(x => x && (x.status || 'active') === 'active').length : 0;
  const when = r && r.at ? new Date(r.at).toLocaleDateString('en-IN', { day:'numeric', month:'short' }) : '';
  const reqLine = !r ? 'Requirement read from the CRM fields, notes and chat.'
    : stale ? `⚠ Requirement reviewed ${when}${r.by ? ' by ' + r.by.split('@')[0] : ''}, but the CRM details changed since — the newer details are used. Review it again.`
    : `Requirement reviewed ${when}${r.by ? ' by ' + r.by.split('@')[0] : ''}${n > 1 ? ' · ' + n + ' requirements' : ''}.`;
  const head = `<div class="pm-hdr pm-req${stale ? ' stale' : ''}"><span class="pm-hdr-sub">${escapeHtml(reqLine)}</span><span class="pm-hdr-sp"></span>`
    + `<a class="pm-btn" href="match.html?lead=${id}#requirements" target="_blank" rel="noopener">${r ? 'Review' : 'Structure'} requirement →</a>`
    + `<a class="pm-btn" href="match.html?lead=${id}" target="_blank" rel="noopener">Open in Match →</a></div>`;
  const draw = state => {
    if(currentDetailId !== l.id) return;
    let body = '';
    if(state === 'busy') body = '<div class="pm-empty">Checking the Shoot board and seller enquiries…</div>';
    else if(state.error) body = `<div class="pm-empty">${escapeHtml(state.error)}</div>`;
    else if(!state.rows.length) body = '<div class="pm-empty">Nothing on the Shoot board or in the seller enquiries fits yet.</div>';
    else body = `<div class="pm-hdr"><span class="pm-hdr-n">Not yet onboarded</span><span class="pm-hdr-sub">${state.rows.length} that fit — seller-provided details, not yet verified</span></div>`
      + state.rows.map(x => {
        const band = (x.band && x.band.key) || 'weak';
        const open = x.link && x.link.type === 'listing' ? 'propertytrack.html?listing=' + encodeURIComponent(x.link.id)
          : x.link && x.link.type === 'lead' ? null : x.link && x.link.type === 'submission' ? 'myday.html' : null;
        const why = (x.for || []).slice(0, 2).map(f => f.why).join(' · ');
        const gap = (x.unknown || [])[0];
        return `<div class="pm-row ${escapeHtml(band)}"><div class="pm-r1"><div class="pm-sc"><div class="pm-sc-n">${x.pct}%</div><div class="pm-sc-b">${escapeHtml(x.band ? x.band.label : '')}</div></div>`
          + `<div class="pm-main"><div class="pm-name">${escapeHtml(x.name || '')}</div>`
          + `<div class="pm-sub"><span class="pm-src ${escapeHtml(x.source)}">${escapeHtml(x.sourceLabel)} · ${escapeHtml(x.status || '')}</span> ${escapeHtml([x.location, x.price, x.area].filter(Boolean).join(' · '))}</div>`
          + (why ? `<div class="pm-sub">${escapeHtml(why)}</div>` : '')
          + (gap ? `<div class="pm-sub">Not known yet: ${escapeHtml(gap.why)}</div>` : '')
          + `<div class="pm-sub pm-next">Next: ${escapeHtml(x.next || '')}</div>`
          + `<div class="pm-acts">${x.link && x.link.type === 'lead' ? `<button type="button" class="pm-btn primary" data-open-lead="${escapeHtml(x.link.id)}">Open the seller →</button>` : open ? `<a class="pm-btn primary" href="${open}" target="_blank" rel="noopener">Open →</a>` : ''}</div>`
          + `</div></div></div>`;
      }).join('');
    box.innerHTML = `<div class="pm pm-more-box">${head}${body}</div>`;
    box.querySelectorAll('[data-open-lead]').forEach(b => b.addEventListener('click', () => openDetail(b.getAttribute('data-open-lead'))));
  };
  // On a tap, not on every lead opened (owner, 27 Nov 2026 — the database quota): a check reads the
  // whole Shoot board and every seller enquiry on the server, and opening leads one after another
  // ran it each time. The answer is kept for 10 minutes.
  const hit = matchMoreCache.get(l.id);
  if(hit && Date.now() - hit.at < 600000){ draw(hit); return; }
  const run = () => {
    draw('busy');
    matchApi({ action:'search', mode:'properties', leadId:l.id, limit:8, filters:{ sources:['listing','seller','submission'], minPct:55 } })
      .then(j => { const st = { at: Date.now(), rows: j.rows || [] }; matchMoreCache.set(l.id, st); draw(st); })
      .catch(e => draw({ rows: [], error: e.message }));
  };
  box.innerHTML = `<div class="pm pm-more-box">${head}<div class="pm-empty"><button type="button" class="pm-btn primary" id="dpMatchRun">Check the Shoot board and seller enquiries</button></div></div>`;
  const b = document.getElementById('dpMatchRun');
  if(b) b.addEventListener('click', run);
}

// The pipeline's own stage key for a lead, so a Won or Lost buyer is not
// offered as somebody still waiting. Reuses stageKeyOfId() above rather than
// reading lead.stageId directly — the board's columns are tenant-configured,
// and only the pipeline knows which of them means "won".
const crmStageKeyOf = lead => stageKeyOfId(lead && lead.stageId);
function renderDetailStageRow(l){
  const sel = document.getElementById('dpStageSel');
  sel.innerHTML = stages.map(s=>`<option value="${s.id}" ${s.id===l.stageId?'selected':''}>${escapeHtml(s.name)}</option>`).join('');
  const stage = stageById(l.stageId);
  sel.style.borderColor = stage ? stage.color : '';
  sel.style.color = stage ? stage.color : '';
}
// Leads with no `detailsSent` field yet (everything created before this
// feature) read as "No" by default — same as an explicit false — so there's
// no migration needed and nothing forces an agent to set it.
function renderDetailsSentToggle(l){
  const wrap = document.getElementById('dpDetailsSentToggle');
  if(!wrap) return;
  const effective = l.detailsSent === true;
  wrap.querySelector('.yes').classList.toggle('active', effective);
  wrap.querySelector('.no').classList.toggle('active', !effective);
  // Colour alone told a screen-reader user nothing about which one is chosen.
  wrap.querySelector('.yes').setAttribute('aria-pressed', effective ? 'true' : 'false');
  wrap.querySelector('.no').setAttribute('aria-pressed', effective ? 'false' : 'true');
  wrap.classList.toggle('sent', effective);
  wrap.classList.toggle('not-sent', !effective);
}
function setDetailsSent(value){
  const l = leads.find(x=>x.id===currentDetailId);
  if(!l) return;
  const prevEffective = l.detailsSent === true;
  if(prevEffective === value) return;
  const label = v => v ? 'Yes' : 'No';
  addHistory(l, 'details-sent', `Sent details changed from <b>${label(prevEffective)}</b> to <b>${label(value)}</b>`);
  l.detailsSent = value;
  l.updatedAt = Date.now();
  l.updatedBy = currentUserEmail || l.updatedBy || null;
  l.lastActionType = 'details-sent';
  renderDetailsSentToggle(l);
  renderHistory(l);
  persistLead(l);
}
function onDetailStageChange(){
  const sel = document.getElementById('dpStageSel');
  changeStage(currentDetailId, sel.value);
}
// fromHistory: Back closed it (its history entry is already gone).
function closeDetail(fromHistory){
  stashNoteDraft();
  const wasOpen = document.getElementById('dp').classList.contains('open');
  document.getElementById('dp').classList.remove('open');
  if(window.PinActivity) window.PinActivity.blur('lead');
  if(wasOpen && fromHistory !== true && window.AppNav && window.AppNav.closeLayer) window.AppNav.closeLayer('dp');
  if(typeof closeAlerts === 'function') closeAlerts();   // the lead's bell menu lives on <body>
  currentDetailId = null;
  convSheetOpen = false;
  stopTtWatch();
  const split = document.getElementById('dpSplit');
  if(split) split.classList.remove('split', 'sheet');
}
function toggleRaw(){
  const shown = document.getElementById('dpRaw').classList.toggle('show');
  const btn = document.querySelector('.raw-toggle');
  if(btn) btn.setAttribute('aria-expanded', shown ? 'true' : 'false');
}

// ═══════ NOTES ═══════
function renderNotes(l){ renderTimeline(l); }
function renderNoteFollowUpFields(l){
  const fu = l.followUpAt ? new Date(l.followUpAt) : null;
  const d = document.getElementById('noteFollowUpDate'), t = document.getElementById('noteFollowUpTime');
  d.value = fu ? toDateInputValue(fu) : '';
  t.value = fu ? toTimeInputValue(fu) : '';
  // What the fields were drawn from: a note changes the follow-up only when the agent changed
  // these fields — not because the lead's follow-up moved meanwhile (the AI, a teammate).
  d.dataset.shown = String(parseFollowUpRaw(d.value, t.value) || '');
  d.dataset.shownFor = String(l.followUpAt || '');
  syncNoteBar();
}
// Enter saves; Shift+Enter is a new line. On a touch keyboard Enter is the only new line there is.
function noteKey(e){
  if(e.key !== 'Enter' || e.shiftKey || e.isComposing || mentionMenuOpen() || matchMedia('(pointer:coarse)').matches) return;
  e.preventDefault(); addNote();
}
// The header's Note button: the note box, from anywhere on the page.
function goToNote(){
  if(convSheetOpen) toggleConversationPane();
  const inp = document.getElementById('noteInput'); if(!inp) return;
  // A phone's keyboard takes half the screen: the text box at the top, so Add note stays in sight.
  (matchMedia('(pointer:coarse)').matches ? inp.closest('.note-add') : inp.closest('.note-sec')).scrollIntoView({ block:'start' });
  inp.focus({ preventScroll:true });
}
// What Save will do, said before it is pressed: the note, the follow-up, or both.
function noteFuChanged(){
  const d = document.getElementById('noteFollowUpDate'), t = document.getElementById('noteFollowUpTime');
  return !!d && String(parseFollowUpRaw(d.value, t.value) || '') !== (d.dataset.shown || '');
}
function syncNoteBar(){
  const inp = document.getElementById('noteInput'), btn = document.getElementById('noteSaveBtn'), hint = document.getElementById('noteFuHint');
  const d = document.getElementById('noteFollowUpDate'), t = document.getElementById('noteFollowUpTime');
  if(!inp || !btn || !hint || !d || !t) return;
  const text = !!inp.value.trim(), moved = noteFuChanged(), at = parseFollowUpRaw(d.value, t.value);
  btn.textContent = moved ? (text ? 'Add note + follow-up' : 'Save follow-up') : 'Add note';
  const say = halfDate('noteFollowUpDate','noteFollowUpTime') ? HALF_DATE : moved ? (at ? `Follow-up will be ${fmtDue(at)}` : 'The follow-up will be removed')
    : d.value ? 'Follow-up stays as it is' : '';
  if(hint.textContent !== say) hint.textContent = say;
  hint.classList.toggle('moved', moved);
}
function parseFollowUpRaw(dateStr, timeStr){
  if(!dateStr) return null;
  return timeStr ? new Date(`${dateStr}T${timeStr}:00`).getTime() : new Date(`${dateStr}T10:00:00`).getTime();
}
// Closes out a follow-up: log what happened AND set the next one in one
// step — a real estate agent almost always needs both ("called, still
// deciding on budget — check back in a week"), so this never silently
// wipes the date the way a bare "mark done" would. removeFollowUp() below
// stays fully separate for when a lead genuinely needs no more follow-up.
let fuLogLeadId = null;
let fuLogOpened = null;   // the follow-up when the box opened, and whether it was still ahead: typing must not outlast it
let fuLogNone = false;   // "No follow-up" was tapped
// What an untouched date means here: a follow-up still ahead stays — "confirmed our 5pm call" must not
// delete the 5pm call (until 3 Dec 2026 a blank date silently did). One already due is the one being
// logged: it closes.
function fuLogKeeps(l){
  if(!l || fuLogNone || !l.followUpAt) return false;
  return fuLogOpened && fuLogOpened.id === l.id && fuLogOpened.at === l.followUpAt ? fuLogOpened.ahead : l.followUpAt > Date.now();
}
// A date half typed ("__/12/2026") or impossible (31 Nov) reads as empty: never taken as "no date".
function halfDate(...ids){ return ids.some(id => { const e = document.getElementById(id); return !!(e && e.validity && e.validity.badInput); }); }
const HALF_DATE = 'Finish the date and time, or clear them';
function syncFuLog(){
  const l = leads.find(x=>x.id===fuLogLeadId), hint = document.getElementById('fuLogHint');
  if(!l || !hint) return;
  const at = parseFollowUpRaw(document.getElementById('fuLogDate').value, document.getElementById('fuLogTime').value);
  if(at) fuLogNone = false;
  hint.textContent = halfDate('fuLogDate','fuLogTime') ? HALF_DATE : at ? `Next follow-up will be ${fmtDue(at)}`
    : fuLogKeeps(l) ? `The follow-up (${fmtDue(l.followUpAt)}) stays.`
    : l.followUpAt ? (fuLogNone ? 'The follow-up will be removed.' : `The overdue follow-up will be closed, with no next one.`)
    : 'No follow-up will be set.';
}
function openFollowUpLogModal(leadId, title){
  const l = leads.find(x=>x.id===leadId);
  if(!l) return;
  fuLogLeadId = leadId;
  const t = document.getElementById('fuLogTitle');
  if(t) t.textContent = title || 'Log Follow-up';
  document.getElementById('fuLogLeadName').textContent = l.name;
  document.getElementById('fuLogNote').value = '';
  document.getElementById('fuLogDate').value = '';
  document.getElementById('fuLogTime').value = '';
  fuLogNone = false; fuLogOpened = { id: l.id, at: l.followUpAt || null, ahead: l.followUpAt > Date.now() }; syncFuLog();
  document.getElementById('fuLogErr').classList.remove('show');
  document.getElementById('fuLogModal').classList.add('open');
  document.getElementById('fuLogNote').focus();
}
function closeFollowUpLogModal(){
  document.getElementById('fuLogModal').classList.remove('open');
  fuLogLeadId = null;
}
// Real-estate follow-up cadence. The day presets cover "still deciding,"
// "post-site-visit" and "nurture"; the HOUR presets cover the commonest case
// of the lot, which the day presets could not express at all: "he is calling
// me back after lunch."
//
// Every preset here used to set a date and leave the time empty, and a date
// alone is rejected when it is today — so "later today" meant typing a time
// by hand, and the shortest follow-up the buttons could offer was tomorrow.
// An hour preset sets BOTH fields, which is what makes today reachable.
function setFuIn(dateId, timeId, spec){
  const dateInp = document.getElementById(dateId);
  const timeInp = document.getElementById(timeId);
  if(!dateInp || !timeInp) return;
  if(spec===null){ dateInp.value=''; timeInp.value=''; return; }
  const d = new Date();
  if(spec.hours){
    d.setTime(d.getTime() + spec.hours*3600000);
    // To the next half hour — the time fields step in 30 minutes, so "4:37" would be a time the
    // picker cannot show (and saves off the half hour): it reads "5:00".
    d.setMinutes(Math.ceil(d.getMinutes()/30)*30, 0, 0);
    dateInp.value = toDateInputValue(d);
    timeInp.value = toTimeInputValue(d);
    return;
  }
  d.setDate(d.getDate() + (spec.days||0));
  dateInp.value = toDateInputValue(d);
  // A day preset leaves the time alone: "next week" has no hour in it, and
  // overwriting a time the agent already chose would be rude.
}
function setFuLogPreset(days){ setFuIn('fuLogDate','fuLogTime', days===null ? null : { days }); fuLogNone = days===null; syncFuLog(); }
function setFuLogHours(hours){ setFuIn('fuLogDate','fuLogTime', { hours }); syncFuLog(); }
// The same presets on the note row, where most follow-ups are actually set.
function setNoteFuPreset(days){ setFuIn('noteFollowUpDate','noteFollowUpTime', days===null ? null : { days }); syncNoteBar(); }
function setNoteFuHours(hours){ setFuIn('noteFollowUpDate','noteFollowUpTime', { hours }); syncNoteBar(); }
function saveFollowUpLog(){
  const l = leads.find(x=>x.id===fuLogLeadId);
  if(!l) return;
  const errBox = document.getElementById('fuLogErr');
  errBox.classList.remove('show');

  if(halfDate('fuLogDate','fuLogTime')){ errBox.textContent = HALF_DATE; errBox.classList.add('show'); return; }
  const noteText = document.getElementById('fuLogNote').value.trim();
  const dateStr = document.getElementById('fuLogDate').value;
  const timeStr = document.getElementById('fuLogTime').value;

  let followUpAt = null;
  if(dateStr){
    const r = computeFollowUpAt(dateStr, timeStr);
    if(r.error){ errBox.textContent = r.error; errBox.classList.add('show'); return; }
    followUpAt = r.value;
  } else if(fuLogKeeps(l)) followUpAt = l.followUpAt;

  const now = Date.now();
  const prevFollowUpAt = l.followUpAt;
  const dateChanged = (prevFollowUpAt||null) !== (followUpAt||null);
  // The note carries what was said, so the event line must not repeat it — it
  // says what was DONE, and where that leaves the lead. One line, not three.
  const nextBit = !dateChanged ? ''
    : followUpAt
      ? ` · next <b>${new Date(followUpAt).toLocaleString([], { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' })}</b>`
      : ' · no follow-up from here';
  const landed = noteText ? logNote(l, { id:'n'+now, text: noteText, createdAt: now, by: currentUserEmail || null }) : null;
  addHistory(l, dateChanged && !followUpAt ? 'followup-removed' : 'followed-up',
    `Followed up${nextBit}`);
  if(dateChanged || !followUpAt){
    l.followUpAt = followUpAt;
    l.followUpBy = currentUserEmail || 'team'; l.followUpSetAt = now; l.followUpNote = null;
  }
  l.updatedAt = now;
  l.updatedBy = currentUserEmail || l.updatedBy || null;
  l.lastActionType = 'followed-up';
  persistLead(l);
  closeFollowUpLogModal();
  refreshAll();
  showToast(followUpAt ? (dateChanged ? '✓ Logged — next follow-up set' : '✓ Logged — the follow-up stays as it is') : '✓ Logged — no further follow-up');
  // What was said on the call is evidence too, so the AI reads it the same way
  // it reads a note typed into the lead.
  if(landed) landed.then(() => nudgeAiAfterNote(l.id));
  if(currentDetailId===l.id){ renderNotes(l); if(dateChanged || !noteFuChanged()) renderNoteFollowUpFields(l); renderFollowUpSpotlight(l); renderHistory(l); renderStandSection(l); }
}
function removeFollowUp(leadId){
  const l = leads.find(x=>x.id===leadId);
  if(!l) return;
  if(!confirm(`Remove the follow-up for "${l.name}"?`)) return;
  if(l.followUpAt) addHistory(l, 'followup-removed', 'Follow-up removed');
  l.followUpAt = null;
  l.followUpBy = currentUserEmail || 'team'; l.followUpSetAt = Date.now(); l.followUpNote = null;
  l.updatedAt = Date.now();
  l.updatedBy = currentUserEmail || l.updatedBy || null;
  l.lastActionType = 'followup-removed';
  persistLead(l);
  refreshAll();
  showToast('Follow-up removed');
  if(currentDetailId===leadId){ renderNoteFollowUpFields(l); renderStandSection(l); renderFollowUpSpotlight(l); renderHistory(l); }
}
function addNote(){
  const inp = document.getElementById('noteInput');
  const text = inp.value.trim();
  if(halfDate('noteFollowUpDate','noteFollowUpTime')){ showToast(HALF_DATE); return; }
  // A follow-up can be moved on its own: no note has to be made up to change a date.
  if(!text && !noteFuChanged()){ inp.focus(); return; }
  const l = leads.find(x=>x.id===currentDetailId);
  if(!l) return;

  const fuDateStr = document.getElementById('noteFollowUpDate').value;
  const fuTimeStr = document.getElementById('noteFollowUpTime').value;
  const currentAt = l.followUpAt || null;
  const candidateAt = parseFollowUpRaw(fuDateStr, fuTimeStr);
  // Did the agent change the fields? Compared with what they showed when drawn — not with the
  // lead's follow-up now, which the AI or a teammate may have moved since (that must stay).
  const shown = document.getElementById('noteFollowUpDate').dataset.shown;
  const shownAt = shown ? Number(shown) : null;
  let nextFollowUpAt = currentAt;
  // Only re-validate "must be future" when the agent actually changed the
  // date/time — leaving it as-is must never block saving a note, even if
  // that existing follow-up has since gone overdue.
  if(candidateAt !== shownAt && candidateAt !== currentAt){
    if(candidateAt === null){
      nextFollowUpAt = null;
    } else {
      const r = computeFollowUpAt(fuDateStr, fuTimeStr);
      if(r.error){ showToast(r.error); return; }
      nextFollowUpAt = r.value;
    }
  }

  const now = Date.now();
  const M = window.crmMentions;
  const mentioned = M ? M.mentionedEmails(text, teamRoster(), currentUserEmail) : [];
  if(!text && nextFollowUpAt === currentAt){ renderNoteFollowUpFields(l); return; }
  const note = { id:'n'+now, text, createdAt: now, by: currentUserEmail || null };
  if(mentioned.length) note.mentions = mentioned;
  const landed = text ? logNote(l, note) : null;
  if(mentioned.length){
    // The latest mention of each person, on the lead itself — what their filter, card and digest read.
    l.mentions = { ...(l.mentions || {}) };
    mentioned.forEach(email => { l.mentions[M.teamKey(email)] = { email, by: currentUserEmail || null, at: now, noteId: note.id, text: text.slice(0, 160), doneAt: null }; });
    showToast(`✓ Note added — ${mentioned.map(M.displayName).join(', ')} will see it`);
  }
  hideMentionMenu();
  if(nextFollowUpAt !== currentAt){
    if(nextFollowUpAt){
      const when = new Date(nextFollowUpAt).toLocaleString([], { month:'short', day:'numeric', hour:'2-digit', minute:'2-digit' });
      addHistory(l, 'followup', `Next follow-up ${currentAt?'changed to':'set for'} <b>${when}</b>`);
    } else {
      addHistory(l, 'followup-removed', 'Follow-up removed');
    }
  }
  if(nextFollowUpAt !== currentAt){ l.followUpBy = currentUserEmail || 'team'; l.followUpSetAt = now; l.followUpNote = null; }
  l.followUpAt = nextFollowUpAt;
  l.updatedAt = now;
  l.updatedBy = currentUserEmail || l.updatedBy || null;
  l.lastActionType = text ? 'note' : nextFollowUpAt ? 'followup' : 'followup-removed';
  if(!text) showToast(nextFollowUpAt ? '✓ Follow-up saved' : 'Follow-up removed');
  inp.value=''; noteDrafts.delete(l.id);
  renderNotes(l);
  renderNoteFollowUpFields(l);
  renderFollowUpSpotlight(l);
  renderHistory(l);
  applyFilters();
  persistLead(l);
  if(landed) landed.then(() => nudgeAiAfterNote(l.id));
  renderStandSection(l);
}
// ═══════ @MENTIONS (crm-assets/mentions.js) ═══════
// The team is the list in settings/{tenant}.team — set by the owner, never guessed from lead data
// and never added to on login.
let team = {};
// ═══════ OPENING THE CONVERSATION IN TAILORTALK ═══════
//
// Replying from here is not possible today, and saying so is more useful than
// a box that silently fails. The TailorTalk API this CRM uses is get_leads,
// which reads; there is no documented endpoint for sending a message. The
// other route, Meta's WhatsApp Cloud API, is connected in botConfigs but its
// stored token is dead — Graph answers "Application has been deleted" — and
// even with a live one, a message sent around TailorTalk would not appear in
// its chat log and its AI would carry on replying without knowing about it.
//
// So this does the reachable half: one click from the lead to that exact
// conversation, instead of opening the dashboard and hunting for the name.
// tt.id is the lead_id in their URL.
const TT_WORKSPACE_FALLBACK = 'iwriqpyzv';
let ttWorkspace = null;
window.applyTtWorkspaceSnapshot = function(slug){
  ttWorkspace = (slug && String(slug).trim()) || null;
  if(currentDetailId){
    const l = leads.find(x => x.id === currentDetailId);
    if(l) renderTtSection(l);
  }
};
// ═══════ WHY THIS IS NOT A PANEL IN THE PAGE ═══════
//
// The obvious build is to embed the TailorTalk page here. It cannot be done:
// every response from dashboard.tailortalk.ai carries
//
//     x-frame-options: DENY
//     content-security-policy: frame-ancestors 'none'
//
// which instructs the browser that no site may frame it, enforced before any
// of our code runs. Their session cookie is SameSite=lax too, so even a
// permitted frame would show a login screen. The only way round it is
// proxying their dashboard through our own domain and rewriting those
// headers, which would put their login through our server and break on each
// of their deploys.
//
// What the CRM does instead is hold the conversation itself — see ttMsgBody,
// which renders the photos, brochures, voice-note transcriptions and shared
// locations that used to be the reason to go and look. Only TYPING a reply
// needs their dashboard, because the free-form send endpoint wants a
// dashboard login rather than the API token this CRM holds.
//
// TT_TAB is a named target, so the handover opens a TAB and every later lead
// reuses that same tab instead of leaving a row of them behind.
const TT_TAB = 'tailortalkChat';

function ttChatUrl(l){
  if(!l || !l.tt || !l.tt.id) return '';
  const ws = ttWorkspace || TT_WORKSPACE_FALLBACK;
  return `https://dashboard.tailortalk.ai/${encodeURIComponent(ws)}/leads?lead_id=${encodeURIComponent(l.tt.id)}`;
}

window.applyTeamSnapshot = function(map){
  team = map && typeof map === 'object' ? map : {};
};
// Who a lead added here starts with (settings.defaultLeadAgent) — the same default TailorTalk
// leads get on the server. A person changes it on the lead page.
let defaultLeadAgent = null;
window.applyDefaultLeadAgent = function(email){ defaultLeadAgent = email ? String(email).toLowerCase() : null; };
function teamRoster(){
  const set = new Set();
  Object.values(team).forEach(m => { const e = m && m.email; if(e && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(e))) set.add(String(e).trim().toLowerCase()); });
  return [...set].sort();
}
function myOpenMention(l){ return window.crmMentions && currentUserEmail ? window.crmMentions.openMentionFor(l, currentUserEmail) : null; }
function markMentionDone(leadId){
  const l = leads.find(x => x.id === leadId);
  const M = window.crmMentions;
  if(!l || !M || !currentUserEmail) return;
  const key = M.teamKey(currentUserEmail);
  if(!l.mentions || !l.mentions[key]) return;
  l.mentions = { ...l.mentions, [key]: { ...l.mentions[key], doneAt: Date.now() } };
  if(window.PinActivity) window.PinActivity.log('mention-done', { ft: 'lead', fi: l.id, fn: l.name });
  persistLead(l);
  refreshAll();
  if(currentDetailId === leadId) renderStandSection(l);
  showToast('✓ Done');
}
// A note's @handles, highlighted when they are someone on the team.
function mentionifyHtml(escapedText){
  const M = window.crmMentions;
  if(!M) return escapedText;
  const handles = new Map(teamRoster().map(e => [M.handleOf(e), e]));
  return escapedText.replace(/(^|[^\w@])@([a-z0-9](?:[a-z0-9._-]*[a-z0-9])?)/gi, (all, pre, h) => {
    const email = handles.get(h.toLowerCase());
    return email ? `${pre}<span class="mention" title="${escapeHtml(email)}">@${escapeHtml(M.displayName(email))}</span>` : all;
  });
}
// New mentions of me while the CRM is open → one toast.
const mentionsSeen = new Set();
let mentionsPrimed = false;
// fromServer false: still this browser's local copy, perhaps hours old — not a baseline to compare
// the server's list against (every mention made since would pop up as new on each open).
function notifyNewMentions(fromServer){
  if(!currentUserEmail || !window.crmMentions) return;
  if(!mentionsPrimed && fromServer === false) return;
  const mine = leads.map(l => ({ l, m: myOpenMention(l) })).filter(x => x.m);
  const fresh = mine.filter(x => !mentionsSeen.has(`${x.l.id}:${x.m.at}`));
  fresh.forEach(x => mentionsSeen.add(`${x.l.id}:${x.m.at}`));
  if(!mentionsPrimed){ mentionsPrimed = true; return; }  // what was already open at load is on the filter chip
  if(fresh.length === 1) showToast(`@ ${window.crmMentions.displayName(fresh[0].m.by || '')} mentioned you on ${fresh[0].l.name}`);
  else if(fresh.length > 1) showToast(`@ You were mentioned on ${fresh.length} leads`);
}

// The @ picker under the note box.
let mentionState = null;
function setupMentions(){
  const inp = document.getElementById('noteInput');
  if(!inp || inp.dataset.mentions) return;
  inp.dataset.mentions = '1';
  inp.addEventListener('input', updateMentionMenu);
  inp.addEventListener('click', updateMentionMenu);
  inp.addEventListener('keydown', mentionKeydown);
  inp.addEventListener('blur', () => setTimeout(hideMentionMenu, 150));
}
function mentionMenuOpen(){ return !!mentionState; }
function updateMentionMenu(){
  const inp = document.getElementById('noteInput');
  const M = window.crmMentions;
  if(!inp || !M){ hideMentionMenu(); return; }
  const caret = inp.selectionStart == null ? inp.value.length : inp.selectionStart;
  const m = /(^|[^\w@])@([a-z0-9._-]*)$/i.exec(inp.value.slice(0, caret));
  if(!m){ hideMentionMenu(); return; }
  const q = m[2].toLowerCase();
  const me = String(currentUserEmail || '').toLowerCase();
  const items = teamRoster().filter(e => e !== me && (M.handleOf(e).startsWith(q) || M.displayName(e).toLowerCase().includes(q))).slice(0, 6);
  if(!items.length){ hideMentionMenu(); return; }
  const keep = mentionState && mentionState.items[mentionState.index];
  mentionState = { start: caret - m[2].length - 1, end: caret, items, index: Math.max(0, items.indexOf(keep)) };
  renderMentionMenu();
}
function renderMentionMenu(){
  const menu = document.getElementById('mentionMenu');
  const M = window.crmMentions;
  if(!menu || !mentionState || !M) return;
  menu.hidden = false;
  menu.innerHTML = mentionState.items.map((e, i) => `<button type="button" role="option" aria-selected="${i === mentionState.index}" class="${i === mentionState.index ? 'at' : ''}" onmousedown="event.preventDefault();pickMention(${i})"><b>${escapeHtml(M.displayName(e))}</b><small>@${escapeHtml(M.handleOf(e))}</small></button>`).join('');
}
function hideMentionMenu(){
  mentionState = null;
  const menu = document.getElementById('mentionMenu');
  if(menu){ menu.hidden = true; menu.innerHTML = ''; }
}
function mentionKeydown(e){
  if(!mentionState) return;
  const n = mentionState.items.length;
  if(e.key === 'ArrowDown'){ e.preventDefault(); mentionState.index = (mentionState.index + 1) % n; renderMentionMenu(); }
  else if(e.key === 'ArrowUp'){ e.preventDefault(); mentionState.index = (mentionState.index - 1 + n) % n; renderMentionMenu(); }
  else if(e.key === 'Enter' || e.key === 'Tab'){ e.preventDefault(); pickMention(mentionState.index); }
  else if(e.key === 'Escape'){ e.preventDefault(); e.stopPropagation(); hideMentionMenu(); }
}
function pickMention(i){
  const inp = document.getElementById('noteInput');
  const M = window.crmMentions;
  if(!inp || !mentionState || !M) return;
  const email = mentionState.items[i];
  const token = '@' + M.handleOf(email) + ' ';
  const { start, end } = mentionState;
  inp.value = inp.value.slice(0, start) + token + inp.value.slice(end);
  const caret = start + token.length;
  hideMentionMenu();
  inp.focus();
  inp.setSelectionRange(caret, caret);
}

function deleteNote(leadId, noteId){
  const l = leads.find(x=>x.id===leadId);
  if(!l) return;
  if(!confirm('Delete this note? It cannot be brought back.')) return;
  if(window.PinActivity) window.PinActivity.log('note-delete', { ft: 'lead', fi: l.id, fn: l.name });
  l.notes = (l.notes||[]).filter(n=>n.id!==noteId);
  recomputeNoteMeta(l);
  l.updatedAt = Date.now();
  l.updatedBy = currentUserEmail || l.updatedBy || null;
  renderNotes(l);
  if(window.crmFirebase.deleteNoteDoc) window.crmFirebase.deleteNoteDoc(leadId, noteId);
  persistLead(l);
}

// ═══════ STAGE MANAGER ═══════
const STAGE_COLORS = ['#1D4ED8','#B45309','#6D28D9','#15803D','#B91C1C','#0891B2','#DB2777'];
function openStageManager(){
  stageManagerDraft = stages.map(s=>({...s}));
  renderStageManagerRows();
  document.getElementById('stageModal').classList.add('open');
}
function closeStageManager(){
  document.getElementById('stageModal').classList.remove('open');
}
function renderStageManagerRows(){
  document.getElementById('stageRows').innerHTML = stageManagerDraft.map((s,i)=>`
    <div class="stage-row">
      <button class="stage-move" aria-label="Move ${escapeHtml(s.name)} up" onclick="moveStageDraft(${i},-1)" ${i===0?'disabled':''}>↑</button>
      <button class="stage-move" aria-label="Move ${escapeHtml(s.name)} down" onclick="moveStageDraft(${i},1)" ${i===stageManagerDraft.length-1?'disabled':''}>↓</button>
      <button type="button" class="stage-color" style="background:${s.color}" aria-label="Change colour of ${escapeHtml(s.name)}" onclick="cycleStageColor(${i})"></button>
      <input type="text" aria-label="Stage name" value="${escapeHtml(s.name)}" oninput="renameStageDraft(${i}, this.value)">
      <button class="stage-del" aria-label="Delete stage ${escapeHtml(s.name)}" onclick="deleteStageDraft(${i})">🗑️</button>
    </div>`).join('');
}
function renameStageDraft(i, val){ stageManagerDraft[i].name = val; }
function cycleStageColor(i){
  const cur = STAGE_COLORS.indexOf(stageManagerDraft[i].color);
  stageManagerDraft[i].color = STAGE_COLORS[(cur+1)%STAGE_COLORS.length];
  renderStageManagerRows();
}
function moveStageDraft(i, dir){
  const j = i+dir;
  if(j<0 || j>=stageManagerDraft.length) return;
  [stageManagerDraft[i], stageManagerDraft[j]] = [stageManagerDraft[j], stageManagerDraft[i]];
  renderStageManagerRows();
}
function deleteStageDraft(i){
  if(stageManagerDraft.length<=1){ showToast('Keep at least one stage'); return; }
  const keyed = stageManagerDraft[i].key;
  const warn = keyed ? `\n\nThis column is part of the lead pipeline ("${stageManagerDraft[i].key}"). Lead automation, the dashboard and the daily digest rely on it — without it, automation stops moving leads.` : '';
  if(!confirm(`Delete stage "${stageManagerDraft[i].name}"? Leads in it will move to the first stage.${warn}`)) return;
  stageManagerDraft.splice(i,1);
  renderStageManagerRows();
}
function addStageDraft(){
  const inp = document.getElementById('newStageName');
  const name = inp.value.trim();
  if(!name) return;
  stageManagerDraft.push({ id:'stage_'+Date.now()+Math.random().toString(36).slice(2,6), name, color: STAGE_COLORS[stageManagerDraft.length % STAGE_COLORS.length] });
  inp.value='';
  renderStageManagerRows();
}
function saveStageManager(){
  const validIds = new Set(stageManagerDraft.map(s=>s.id));
  const fallbackId = stageManagerDraft[0] ? stageManagerDraft[0].id : null;
  leads.forEach(l=>{
    if(!validIds.has(l.stageId)){
      l.stageId = fallbackId;
      markReached(l, fallbackId, Date.now());
      persistLead(l);
    }
  });
  // The order shown in the editor is the order saved: every column numbered afresh. The board sorts
  // columns by `order`, so keyed columns kept their old numbers (a reorder reverted on the next
  // load) and a new column with none jumped to second place.
  stages = stageManagerDraft.map((s, i) => ({ ...s, order: i }));
  window.crmFirebase.savePipeline(stages);
  closeStageManager();
  refreshAll();
  showToast('✓ Pipeline stages updated');
}

// ═══════ FOLLOW-UP WHATSAPP DIGEST MANAGER ═══════
function openDigestManager(){
  digestSettingsDraft = {
    enabled: digestSettings.enabled, recipients: digestSettings.recipients.slice(),
    emailEnabled: digestSettings.emailEnabled, emails: digestSettings.emails.slice()
  };
  document.getElementById('digestEnabled').checked = digestSettingsDraft.enabled;
  document.getElementById('digestEmailEnabled').checked = digestSettingsDraft.emailEnabled;
  renderDigestRecipientRows();
  renderDigestEmailRows();
  document.getElementById('digestModal').classList.add('open');
}
function closeDigestManager(){
  document.getElementById('digestModal').classList.remove('open');
}
function renderDigestRecipientRows(){
  document.getElementById('digestRecipientRows').innerHTML = digestSettingsDraft.recipients.map((r,i)=>`
    <div class="req-info-row">
      <input type="text" value="${escapeHtml(r)}" oninput="renameDigestRecipientDraft(${i}, this.value)">
      <button class="stage-del" aria-label="Remove recipient ${escapeHtml(r)}" onclick="removeDigestRecipientDraft(${i})">🗑️</button>
    </div>`).join('');
}
function renameDigestRecipientDraft(i, val){ digestSettingsDraft.recipients[i] = val; }
function removeDigestRecipientDraft(i){ digestSettingsDraft.recipients.splice(i,1); renderDigestRecipientRows(); }
function addDigestRecipientDraft(){
  const inp = document.getElementById('newDigestRecipient');
  const val = inp.value.trim();
  if(!val) return;
  digestSettingsDraft.recipients.push(val);
  inp.value='';
  renderDigestRecipientRows();
}
function renderDigestEmailRows(){
  document.getElementById('digestEmailRows').innerHTML = digestSettingsDraft.emails.map((r,i)=>`
    <div class="req-info-row">
      <input type="text" value="${escapeHtml(r)}" oninput="renameDigestEmailDraft(${i}, this.value)">
      <button class="stage-del" aria-label="Remove email ${escapeHtml(r)}" onclick="removeDigestEmailDraft(${i})">🗑️</button>
    </div>`).join('');
}
function renameDigestEmailDraft(i, val){ digestSettingsDraft.emails[i] = val; }
function removeDigestEmailDraft(i){ digestSettingsDraft.emails.splice(i,1); renderDigestEmailRows(); }
function addDigestEmailDraft(){
  const inp = document.getElementById('newDigestEmail');
  const val = inp.value.trim();
  if(!val) return;
  digestSettingsDraft.emails.push(val);
  inp.value='';
  renderDigestEmailRows();
}
function syncDigestDraftFromForm(){
  digestSettingsDraft.enabled = document.getElementById('digestEnabled').checked;
  digestSettingsDraft.emailEnabled = document.getElementById('digestEmailEnabled').checked;
}
function saveDigestManager(){
  syncDigestDraftFromForm();
  window.crmFirebase.saveFollowupDigestSettings(digestSettingsDraft.enabled, digestSettingsDraft.recipients, digestSettingsDraft.emailEnabled, digestSettingsDraft.emails);
  digestSettings = {
    enabled: digestSettingsDraft.enabled, recipients: digestSettingsDraft.recipients.slice(),
    emailEnabled: digestSettingsDraft.emailEnabled, emails: digestSettingsDraft.emails.slice()
  };
  closeDigestManager();
  showToast('✓ Digest settings saved');
}
async function sendDigestNow(){
  syncDigestDraftFromForm();
  if(!digestSettingsDraft.recipients.length && !digestSettingsDraft.emails.length){
    showToast('Add at least one WhatsApp number or email first');
    return;
  }
  saveDigestManager();
  showToast('Sending digest…');
  try{
    const idToken = await window.crmAuth.getIdToken();
    const res = await fetch('/api/followup-digest', {
      method:'POST',
      headers:{ 'Authorization':'Bearer '+idToken }
    });
    const data = await res.json().catch(()=>({}));
    if(!res.ok){ showToast(data.error || 'Send failed'); return; }
    const results = data.results || [];
    const okCount = results.filter(r=>r.ok).length;
    const failCount = results.length - okCount;
    if(!results.length) showToast('Nothing to send — no recipients configured');
    else if(!failCount) showToast(`✓ Digest sent to ${okCount} recipient${okCount===1?'':'s'}`);
    else showToast(`Sent to ${okCount}, ${failCount} failed — check console`);
    if(failCount) console.error('Digest send failures:', results.filter(r=>!r.ok));
  } catch(e){
    console.error('sendDigestNow error:', e);
    showToast('Send failed — see console');
  }
}

// ═══════ DASHBOARD SUMMARY EMAIL MANAGER ═══════
// Mirrors the Follow-up Digest manager above exactly (same modal pattern,
// same save/send plumbing) — see openDigestManager() for the reference.
function openDashboardEmailManager(){
  // First time this tenant ever opens it: default to whatever Follow-up
  // Digest's email list currently is. From then on it's fully independent.
  const startingRecipients = dashboardEmailSettings.recipients === null
    ? digestSettings.emails.slice()
    : dashboardEmailSettings.recipients.slice();
  dashboardEmailSettingsDraft = { enabled: dashboardEmailSettings.enabled, recipients: startingRecipients };
  document.getElementById('dashboardEmailEnabled').checked = dashboardEmailSettingsDraft.enabled;
  renderDashboardEmailRows();
  document.getElementById('dashboardEmailModal').classList.add('open');
}
function closeDashboardEmailManager(){
  document.getElementById('dashboardEmailModal').classList.remove('open');
}
function renderDashboardEmailRows(){
  document.getElementById('dashboardEmailRows').innerHTML = dashboardEmailSettingsDraft.recipients.map((r,i)=>`
    <div class="req-info-row">
      <input type="text" value="${escapeHtml(r)}" oninput="renameDashboardEmailDraft(${i}, this.value)">
      <button class="stage-del" aria-label="Remove email ${escapeHtml(r)}" onclick="removeDashboardEmailDraft(${i})">🗑️</button>
    </div>`).join('');
}
function renameDashboardEmailDraft(i, val){ dashboardEmailSettingsDraft.recipients[i] = val; }
function removeDashboardEmailDraft(i){ dashboardEmailSettingsDraft.recipients.splice(i,1); renderDashboardEmailRows(); }
function addDashboardEmailDraft(){
  const inp = document.getElementById('newDashboardEmail');
  const val = inp.value.trim();
  if(!val) return;
  dashboardEmailSettingsDraft.recipients.push(val);
  inp.value='';
  renderDashboardEmailRows();
}
function syncDashboardEmailDraftFromForm(){
  dashboardEmailSettingsDraft.enabled = document.getElementById('dashboardEmailEnabled').checked;
}
function saveDashboardEmailManager(){
  syncDashboardEmailDraftFromForm();
  window.crmFirebase.saveDashboardEmailSettings(dashboardEmailSettingsDraft.enabled, dashboardEmailSettingsDraft.recipients);
  dashboardEmailSettings = { enabled: dashboardEmailSettingsDraft.enabled, recipients: dashboardEmailSettingsDraft.recipients.slice() };
  closeDashboardEmailManager();
  showToast('✓ Dashboard email settings saved');
}
async function sendDashboardEmailNow(){
  syncDashboardEmailDraftFromForm();
  if(!dashboardEmailSettingsDraft.recipients.length){
    showToast('Add at least one email address first');
    return;
  }
  saveDashboardEmailManager();
  showToast('Sending dashboard summary…');
  try{
    const idToken = await window.crmAuth.getIdToken();
    const res = await fetch('/api/dashboard-summary', {
      method:'POST',
      headers:{ 'Authorization':'Bearer '+idToken }
    });
    const data = await res.json().catch(()=>({}));
    if(!res.ok){ showToast(data.error || 'Send failed'); return; }
    const results = data.results || [];
    const okCount = results.filter(r=>r.ok).length;
    const failCount = results.length - okCount;
    if(!results.length) showToast('Nothing to send — no recipients configured');
    else if(!failCount) showToast(`✓ Dashboard summary sent to ${okCount} recipient${okCount===1?'':'s'}`);
    else showToast(`Sent to ${okCount}, ${failCount} failed — check console`);
    if(failCount) console.error('Dashboard summary send failures:', results.filter(r=>!r.ok));
  } catch(e){
    console.error('sendDashboardEmailNow error:', e);
    showToast('Send failed — see console');
  }
}

// ═══════ AI BOT EDITOR ═══════
const DEFAULT_BOT_CONFIG_CLIENT = {
  role: 'You are a professional, friendly real estate assistant for 3 PIN Realty, a real estate brokerage in Chennai. You help potential buyers find properties by understanding their requirements through natural conversation.',
  welcomeMessage: "Hi! Thanks for reaching out to 3 PIN Realty 👋 What are you looking for in Chennai — an apartment, villa, or plot?",
  requiredInfo: [
    { id:'ri1', label:'Preferred area in Chennai' },
    { id:'ri2', label:'Budget' },
    { id:'ri3', label:'Property type and configuration (e.g. 2BHK apartment, villa)' },
    { id:'ri4', label:'Name' }
  ],
  steps: [
    { id:'s1', title:'Hook & Qualify', instructions:'Acknowledge the enquiry immediately. Ask only for what is missing — do not repeat questions already answered. Gather naturally, not like a form.' },
    { id:'s2', title:'Share Matching Options', instructions:'Once you have area, budget, and type, let them know a team member will follow up with matching properties. Do not invent specific listings, prices, or availability you were not given.' },
    { id:'s3', title:'Close & Handoff', instructions:'Once you have the required info, thank them and let them know a team member will follow up shortly.' }
  ],
  guardrails: [
    'Never invent specific property prices, availability, or details you have not been given.',
    'If asked for legal, financial, or loan advice, say a team member will follow up on that.',
    'If the user seems frustrated, confused, or explicitly asks for a human, stop qualifying and say a team member will take over.',
    'Keep replies short — 1-3 sentences, WhatsApp style, not long paragraphs.'
  ],
  tone: 'Warm, professional, concise. Natural conversation — never sound like filling out a form.',
  waPhoneNumber: '',
  waPhoneNumberId: ''
};
let botConfigDraft = null;
let botTestHistory = [];

async function openBotEditor(){
  document.getElementById('botEditorPanel').classList.add('open');
  // Meta's SDK (Connect via Meta) is needed only here: loaded now, not on every CRM open.
  if(window.loadLib) window.loadLib('fb').catch(() => {});
  // A failed read used to leave a blank form, and Save then threw on the empty draft.
  let saved = null;
  try { saved = await window.crmFirebase.getBotConfig(); }
  catch(e){ showToast('Could not load the saved workflow — showing the default. Saving will replace it.'); }
  botConfigDraft = saved ? JSON.parse(JSON.stringify(saved)) : JSON.parse(JSON.stringify(DEFAULT_BOT_CONFIG_CLIENT));
  renderBotEditorForm();
  botTestHistory = [];
  renderBotChat();
  loadKnowledge();
}
function closeBotEditor(){
  document.getElementById('botEditorPanel').classList.remove('open');
}

function renderBotEditorForm(){
  document.getElementById('botRole').value = botConfigDraft.role || '';
  document.getElementById('botWelcome').value = botConfigDraft.welcomeMessage || '';
  document.getElementById('botTone').value = botConfigDraft.tone || '';
  updateWaConnectionStatus();
  renderRequiredInfoRows();
  renderStepsRows();
  renderGuardrailsRows();
}

function updateWaConnectionStatus(){
  const connected = !!(botConfigDraft.waPhoneNumberId && botConfigDraft.waConnectedAt);
  const statusEl = document.getElementById('waConnectionStatus');
  const disconnectedBody = document.getElementById('waDisconnectedBody');
  const connectedBody = document.getElementById('waConnectedBody');
  const subEl = document.getElementById('waCardSub');

  statusEl.textContent = connected ? 'Verified' : 'Not connected';
  statusEl.className = 'connect-status ' + (connected ? 'connected' : 'disconnected');
  disconnectedBody.style.display = connected ? 'none' : 'block';
  connectedBody.style.display = connected ? 'block' : 'none';

  if(connected){
    const num = botConfigDraft.waPhoneNumber || botConfigDraft.waPhoneNumberId;
    subEl.textContent = botConfigDraft.waVerifiedName || 'Connected';
    document.getElementById('waVerifiedText').textContent = num;
    const meta = [];
    if(botConfigDraft.waVerifiedName) meta.push('Name: ' + botConfigDraft.waVerifiedName);
    if(botConfigDraft.waQualityRating) meta.push('Quality: ' + botConfigDraft.waQualityRating);
    meta.push('ID: ' + botConfigDraft.waPhoneNumberId);
    document.getElementById('waVerifiedMeta').innerHTML = meta.map(m=>`<span>${m}</span>`).join('');
  } else {
    subEl.textContent = 'Not connected';
  }
  renderWorkflowCanvas();
}

// ═══════ WORKFLOW CANVAS ═══════
function renderWorkflowCanvas(){
  const el = document.getElementById('wfCanvas');
  if(!el || !botConfigDraft) return;

  const sheets = knowledgeSources.filter(s => /sheet/i.test(s.type||''));
  const docs = knowledgeSources.filter(s => !/sheet/i.test(s.type||''));
  const waOn = !!(botConfigDraft.waPhoneNumberId && botConfigDraft.waConnectedAt);
  const agentOn = waOn && knowledgeSources.length > 0;

  const node = (opts) => {
    const cls = 'wf-node' + (opts.cls ? ' '+opts.cls : '');
    const click = opts.onclick ? ` onclick="${opts.onclick}"` : '';
    const pill = opts.pill ? `<span class="wf-pill ${opts.pill.k}">${opts.pill.t}</span>` : '';
    return `<div class="${cls}"${click}>
      <div class="wf-node-top"><span class="wf-ico">${opts.ico}</span>${pill}</div>
      <div class="wf-node-name">${opts.name}</div>
      <div class="wf-node-desc">${opts.desc}</div>
    </div>`;
  };

  const knowledgeNode = node({
    ico:'📚', name:'Knowledge',
    desc: docs.length ? `${docs.length} doc${docs.length>1?'s':''}/file${docs.length>1?'s':''}` : 'Add docs & PDFs',
    pill: docs.length ? {k:'on',t:'Connected'} : {k:'off',t:'Empty'},
    onclick:"openWfSection('secKnowledge')"
  });
  const sheetNode = node({
    ico:'📊', name:'Google Sheet',
    desc: sheets.length ? `${sheets.length} sheet${sheets.length>1?'s':''} linked` : 'Link a sheet',
    pill: sheets.length ? {k:'on',t:'Linked'} : {k:'off',t:'Empty'},
    onclick:"openWfSection('secKnowledge')"
  });
  const agentNode = node({
    cls:'agent', ico:'🤖', name:"3 PIN Agent",
    desc: agentOn ? 'Live & answering' : 'Connect a channel to go live',
    pill: agentOn ? {k:'on',t:'Active'} : {k:'warn',t:'Inactive'},
    onclick:"openWfSection('secPersona')"
  });
  const waNode = node({
    ico:'🟢', name:'WhatsApp',
    desc: waOn ? (botConfigDraft.waPhoneNumber||'Connected') : 'Click to connect',
    pill: waOn ? {k:'on',t:'Verified'} : {k:'off',t:'Connect'},
    onclick:"openWfSection('secChannels')"
  });
  const igNode = node({ cls:'soon', ico:'📸', name:'Instagram', desc:'Coming soon', pill:{k:'off',t:'Soon'} });
  const webNode = node({ cls:'soon', ico:'🌐', name:'Website', desc:'Coming soon', pill:{k:'off',t:'Soon'} });

  el.innerHTML =
    `<div class="wf-col">${knowledgeNode}${sheetNode}</div>` +
    `<div class="wf-rail"></div>` +
    `<div class="wf-col center">${agentNode}</div>` +
    `<div class="wf-rail"></div>` +
    `<div class="wf-col">${waNode}${igNode}${webNode}</div>`;
}

function openWfSection(id){
  const sec = document.getElementById(id);
  if(!sec) return;
  sec.scrollIntoView({ behavior:'smooth', block:'center' });
  sec.classList.add('wf-flash');
  setTimeout(()=>sec.classList.remove('wf-flash'), 1200);
}

// Meta Embedded Signup Configuration ID comes from /api/public-config (see
// crm.html), which serves it from the META_EMBEDDED_SIGNUP_CONFIG_ID Vercel
// env var — not hardcoded here, so it's set in exactly one place.
let waSignupSessionInfo = null;
let waSessionInfoResolvers = [];
let publicConfig = null;
(window.__publicConfigPromise || Promise.resolve({})).then(cfg => { publicConfig = cfg; });

// Exact allowlist, not endsWith — "evilfacebook.com" ends with "facebook.com"
// too, so a substring/suffix check here would let an attacker-controlled
// page inject a fake WA_EMBEDDED_SIGNUP message with a spoofed phone number.
const META_MESSAGE_ORIGINS = ['https://www.facebook.com', 'https://web.facebook.com', 'https://m.facebook.com'];
let waSignupAttemptId = 0;

window.addEventListener('message', (event) => {
  if (!META_MESSAGE_ORIGINS.includes(event.origin)) return;
  let data;
  try { data = JSON.parse(event.data); } catch { return; }
  if (data.type === 'WA_EMBEDDED_SIGNUP' && data.event === 'FINISH') {
    waSignupSessionInfo = data.data; // { phone_number_id, waba_id }
    waSessionInfoResolvers.forEach(r => r(data.data));
    waSessionInfoResolvers = [];
  }
});

// Tagged with the attempt id at call time so a message that arrives late
// from a cancelled/timed-out earlier attempt can't be mistaken for the
// current one's session info.
function waitForWaSessionInfo(timeoutMs, attemptId){
  if (waSignupSessionInfo && attemptId === waSignupAttemptId) return Promise.resolve(waSignupSessionInfo);
  return new Promise(resolve => {
    const wrapped = (info) => { if (attemptId === waSignupAttemptId) resolve(info); };
    waSessionInfoResolvers.push(wrapped);
    setTimeout(() => { if (attemptId === waSignupAttemptId) resolve(waSignupSessionInfo); }, timeoutMs);
  });
}

function connectWhatsApp(){
  // Must call FB.login() synchronously, in direct response to the click —
  // any `await` (even a resolved promise's microtask) before it makes
  // browsers treat the resulting window.open() as NOT user-initiated, and
  // they silently block the popup instead of opening it. That's why the
  // public config is pre-fetched into `publicConfig` at load time rather
  // than awaited here.
  const note = document.getElementById('waConnectNote');
  if (typeof FB === 'undefined' || !window.__fbReady){
    // Not loaded (offline?) or not set up yet: ask for it again so the next click works.
    note.textContent = typeof FB === 'undefined' ? 'Meta SDK failed to load — check your connection and try again.' : 'Meta is still getting ready — try again in a second.';
    note.style.color = 'var(--red)';
    if (window.loadLib) window.loadLib('fb').catch(() => {});
    return;
  }
  if (!publicConfig || !publicConfig.metaEmbeddedSignupConfigId){
    note.textContent = 'Meta config is still loading — wait a second and try again.';
    note.style.color = 'var(--red)';
    return;
  }
  const btn = document.getElementById('waConnectBtn');
  btn.disabled = true; btn.textContent = 'Connecting…';
  waSignupSessionInfo = null;
  const attemptId = ++waSignupAttemptId;
  FB.login((response) => handleFbLoginResponse(response, attemptId), {
    config_id: publicConfig.metaEmbeddedSignupConfigId,
    response_type: 'code',
    override_default_response_type: true,
    extras: { setup: {}, featureType: '', sessionInfoVersion: '2' }
  });
}

async function handleFbLoginResponse(response, attemptId){
  const btn = document.getElementById('waConnectBtn');
  const note = document.getElementById('waConnectNote');
  const resetBtn = () => { btn.disabled = false; btn.innerHTML = '<span class="wa-glyph">✆</span> Connect WhatsApp via Meta'; };

  if (!response.authResponse || !response.authResponse.code){
    note.textContent = 'Connection cancelled.';
    note.style.color = 'var(--red)';
    resetBtn();
    return;
  }

  try{
    const sessionInfo = await waitForWaSessionInfo(4000, attemptId);
    if (!sessionInfo || !sessionInfo.phone_number_id){
      note.textContent = 'Could not read the connected number from Meta — please try again.';
      note.style.color = 'var(--red)';
      return;
    }
    const idToken = await window.crmAuth.getIdToken();
    const res = await fetch('/api/whatsapp-embedded-signup', {
      method:'POST',
      headers:{ 'Content-Type':'application/json', 'Authorization':'Bearer '+idToken },
      body: JSON.stringify({
        code: response.authResponse.code,
        phoneNumberId: sessionInfo.phone_number_id,
        wabaId: sessionInfo.waba_id
      })
    });
    const data = await res.json().catch(()=>({}));
    if(!data.connected){
      note.textContent = data.error || 'Could not connect. Please try again.';
      note.style.color = 'var(--red)';
      return;
    }
    // Persist verified fields into the draft so a later "Save Workflow" won't wipe them.
    botConfigDraft.waPhoneNumberId = data.phoneNumberId;
    botConfigDraft.waPhoneNumber = data.displayPhoneNumber || '';
    botConfigDraft.waVerifiedName = data.verifiedName || '';
    botConfigDraft.waQualityRating = data.qualityRating || '';
    botConfigDraft.waConnectedAt = Date.now();
    updateWaConnectionStatus();
    showToast('✓ WhatsApp connected');
  } catch(e){
    console.error('connectWhatsApp error:', e);
    note.textContent = 'Connection failed — see console.';
    note.style.color = 'var(--red)';
  } finally {
    resetBtn();
  }
}

async function disconnectWhatsApp(){
  if(!confirm('Disconnect this WhatsApp number from the bot?')) return;
  try{
    const idToken = await window.crmAuth.getIdToken();
    await fetch('/api/whatsapp-embedded-signup', {
      method:'DELETE',
      headers:{ 'Authorization':'Bearer '+idToken }
    });
  } catch(e){ console.error('disconnectWhatsApp error:', e); }
  botConfigDraft.waPhoneNumberId = '';
  botConfigDraft.waPhoneNumber = '';
  botConfigDraft.waVerifiedName = '';
  botConfigDraft.waQualityRating = '';
  botConfigDraft.waConnectedAt = null;
  updateWaConnectionStatus();
  showToast('WhatsApp disconnected');
}

function syncBotDraftFromForm(){
  botConfigDraft.role = document.getElementById('botRole').value;
  botConfigDraft.welcomeMessage = document.getElementById('botWelcome').value;
  botConfigDraft.tone = document.getElementById('botTone').value;
  // WhatsApp fields are managed by the connect/disconnect flow, not this form.
}

function renderRequiredInfoRows(){
  document.getElementById('botRequiredInfoRows').innerHTML = botConfigDraft.requiredInfo.map((r,i)=>`
    <div class="req-info-row">
      <input type="text" aria-label="Required info" value="${escapeHtml(r.label)}" oninput="renameRequiredInfoDraft(${i}, this.value)">
      <button class="stage-del" aria-label="Remove ${escapeHtml(r.label)}" onclick="removeRequiredInfoDraft(${i})">🗑️</button>
    </div>`).join('');
}
function renameRequiredInfoDraft(i, val){ botConfigDraft.requiredInfo[i].label = val; }
function removeRequiredInfoDraft(i){ botConfigDraft.requiredInfo.splice(i,1); renderRequiredInfoRows(); }
function addRequiredInfoDraft(){
  const inp = document.getElementById('newRequiredInfo');
  const label = inp.value.trim();
  if(!label) return;
  botConfigDraft.requiredInfo.push({ id:'ri_'+Date.now(), label });
  inp.value='';
  renderRequiredInfoRows();
}

function renderStepsRows(){
  document.getElementById('botStepsRows').innerHTML = botConfigDraft.steps.map((s,i)=>`
    <div class="step-row">
      <div class="step-row-hdr">
        <button class="stage-move" aria-label="Move step up" onclick="moveStepDraft(${i},-1)" ${i===0?'disabled':''}>↑</button>
        <button class="stage-move" aria-label="Move step down" onclick="moveStepDraft(${i},1)" ${i===botConfigDraft.steps.length-1?'disabled':''}>↓</button>
        <input type="text" aria-label="Step title" value="${escapeHtml(s.title)}" oninput="renameStepTitleDraft(${i}, this.value)">
        <button class="stage-del" aria-label="Remove step ${escapeHtml(s.title)}" onclick="removeStepDraft(${i})">🗑️</button>
      </div>
      <textarea rows="2" aria-label="Step instructions" oninput="renameStepInstructionsDraft(${i}, this.value)">${escapeHtml(s.instructions)}</textarea>
    </div>`).join('');
}
function renameStepTitleDraft(i, val){ botConfigDraft.steps[i].title = val; }
function renameStepInstructionsDraft(i, val){ botConfigDraft.steps[i].instructions = val; }
function moveStepDraft(i, dir){
  const j = i+dir;
  if(j<0 || j>=botConfigDraft.steps.length) return;
  [botConfigDraft.steps[i], botConfigDraft.steps[j]] = [botConfigDraft.steps[j], botConfigDraft.steps[i]];
  renderStepsRows();
}
function removeStepDraft(i){ botConfigDraft.steps.splice(i,1); renderStepsRows(); }
function addStepDraft(){
  botConfigDraft.steps.push({ id:'s_'+Date.now(), title:'New Step', instructions:'' });
  renderStepsRows();
}

function renderGuardrailsRows(){
  document.getElementById('botGuardrailsRows').innerHTML = botConfigDraft.guardrails.map((g,i)=>`
    <div class="req-info-row">
      <input type="text" aria-label="Guardrail" value="${escapeHtml(g)}" oninput="renameGuardrailDraft(${i}, this.value)">
      <button class="stage-del" aria-label="Remove guardrail" onclick="removeGuardrailDraft(${i})">🗑️</button>
    </div>`).join('');
}
function renameGuardrailDraft(i, val){ botConfigDraft.guardrails[i] = val; }
function removeGuardrailDraft(i){ botConfigDraft.guardrails.splice(i,1); renderGuardrailsRows(); }
function addGuardrailDraft(){
  const inp = document.getElementById('newGuardrail');
  const val = inp.value.trim();
  if(!val) return;
  botConfigDraft.guardrails.push(val);
  inp.value='';
  renderGuardrailsRows();
}

async function saveBotConfig(){
  if(!botConfigDraft) botConfigDraft = JSON.parse(JSON.stringify(DEFAULT_BOT_CONFIG_CLIENT));
  syncBotDraftFromForm();
  updateWaConnectionStatus();
  // Said only once it is true — it used to say "saved" before the write had happened.
  try { await window.crmFirebase.saveBotConfig(botConfigDraft); showToast('✓ Workflow saved'); }
  catch(e){ showToast('Could not save the workflow — check your connection and try again'); }
}

function renderBotChat(){
  const win = document.getElementById('botChatWindow');
  if(!botTestHistory.length){
    win.innerHTML = '<div class="bot-chat-empty">Send a message to test the bot with your current draft workflow.</div>';
    return;
  }
  win.innerHTML = botTestHistory.map(m=>`<div class="bot-msg ${m.role}">${escapeHtml(m.content)}</div>`).join('');
  win.scrollTop = win.scrollHeight;
}

async function sendBotTestMessage(){
  const inp = document.getElementById('botTestInput');
  const text = inp.value.trim();
  if(!text) return;
  syncBotDraftFromForm();
  botTestHistory.push({ role:'user', content:text });
  inp.value='';
  renderBotChat();
  try{
    const idToken = await window.crmAuth.getIdToken();
    const res = await fetch('/api/bot-test-message', {
      method:'POST',
      headers:{ 'Content-Type':'application/json', 'Authorization':'Bearer '+idToken },
      body: JSON.stringify({ config: botConfigDraft, history: botTestHistory })
    });
    if(!res.ok){
      const err = await res.json().catch(()=>({}));
      throw new Error(err.error || ('HTTP '+res.status));
    }
    const data = await res.json();
    botTestHistory.push({ role:'assistant', content:data.reply || '(no reply)' });
    renderBotChat();
  } catch(e){
    console.error('Bot test message error:', e);
    // Unanswered — take it back out so the next try doesn't send it twice.
    if(botTestHistory.length && botTestHistory[botTestHistory.length-1].role === 'user') botTestHistory.pop();
    inp.value = text;
    renderBotChat();
    showToast(`Test message failed: ${e.message}`);
  }
}
function clearBotTestChat(){
  botTestHistory = [];
  renderBotChat();
}

// ═══════ KNOWLEDGE BASE ═══════
let knowledgeSources = [];

async function kbFetch(method, body){
  const idToken = await window.crmAuth.getIdToken();
  const opts = { method, headers:{ 'Authorization':'Bearer '+idToken } };
  if(body){ opts.headers['Content-Type']='application/json'; opts.body=JSON.stringify(body); }
  const res = await fetch('/api/knowledge-sync', opts);
  const data = await res.json().catch(()=>({}));
  if(data.error) throw new Error(data.error);
  return data;
}

async function loadKnowledge(){
  try{
    const data = await kbFetch('GET');
    knowledgeSources = data.sources || [];
  } catch(e){
    console.error('loadKnowledge error:', e);
    knowledgeSources = [];
  }
  renderKnowledgeList();
}

function renderKnowledgeList(){
  renderWorkflowCanvas();
  const el = document.getElementById('kbSourceList');
  if(!knowledgeSources.length){
    el.innerHTML = '<div class="kb-empty">No knowledge connected yet. Add a sheet, doc, or file above.</div>';
    return;
  }
  el.innerHTML = knowledgeSources.map(s=>{
    const when = s.syncedAt ? new Date(s.syncedAt).toLocaleDateString() : '';
    const chars = s.chars ? (s.chars>999 ? (s.chars/1000).toFixed(1)+'k' : s.chars) + ' chars' : '';
    const resync = s.url ? `<button class="kb-src-act" onclick="resyncKnowledge('${s.id}')">↻ Sync</button>` : '';
    return `<div class="kb-src">
      <div class="kb-src-icon">${s.url ? '🔗' : '📄'}</div>
      <div class="kb-src-body">
        <div class="kb-src-name">${escapeHtml(s.name||'Source')}</div>
        <div class="kb-src-meta">${escapeHtml(s.type||'')} · ${chars} · synced ${when}</div>
      </div>
      <div class="kb-src-acts">${resync}<button class="kb-src-act del" onclick="removeKnowledge('${s.id}')">🗑️</button></div>
    </div>`;
  }).join('');
}

function escapeHtml(str){
  return String(str).replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}

async function addKnowledgeLink(){
  const url = document.getElementById('kbLinkUrl').value.trim();
  const name = document.getElementById('kbLinkName').value.trim();
  if(!url){ showToast('Paste a Google Sheet or Doc link'); return; }
  showToast('Connecting link…');
  try{
    const data = await kbFetch('POST', { action:'addLink', url, name });
    knowledgeSources.push(data.source);
    document.getElementById('kbLinkUrl').value='';
    document.getElementById('kbLinkName').value='';
    renderKnowledgeList();
    showToast('✓ Knowledge added');
  } catch(e){
    console.error(e); showToast(e.message || 'Could not add link');
  }
}

function toggleKbPaste(){
  const box = document.getElementById('kbPasteBox');
  box.style.display = box.style.display==='none' ? 'block' : 'none';
}

async function addKnowledgePaste(){
  const name = document.getElementById('kbPasteName').value.trim();
  const content = document.getElementById('kbPasteContent').value.trim();
  if(!content){ showToast('Paste some text first'); return; }
  try{
    const data = await kbFetch('POST', { action:'addText', name: name||'Pasted text', sourceType:'Text', content });
    knowledgeSources.push(data.source);
    document.getElementById('kbPasteName').value='';
    document.getElementById('kbPasteContent').value='';
    document.getElementById('kbPasteBox').style.display='none';
    renderKnowledgeList();
    showToast('✓ Knowledge added');
  } catch(e){ console.error(e); showToast(e.message || 'Could not add text'); }
}

async function uploadKnowledgeFile(event){
  const file = event.target.files[0];
  event.target.value = '';
  if(!file) return;
  showToast('Reading ' + file.name + '…');
  try{
    let text = '';
    if(file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')){
      text = await extractPdfText(file);
    } else {
      text = await file.text();
    }
    if(!text.trim()){ showToast('No readable text found in that file'); return; }
    const data = await kbFetch('POST', { action:'addText', name:file.name, sourceType: file.name.split('.').pop().toUpperCase(), content:text });
    knowledgeSources.push(data.source);
    renderKnowledgeList();
    showToast('✓ ' + file.name + ' added');
  } catch(e){ console.error(e); showToast(e.message || 'Could not read file'); }
}

async function extractPdfText(file){
  if(!window.pdfjsLib && window.loadLib){ try{ await window.loadLib('pdf'); }catch(e){} }
  if(!window.pdfjsLib) throw new Error('PDF reader not loaded — try again');
  const buf = await file.arrayBuffer();
  // isEvalSupported:false disarms CVE-2024-4367 — a crafted PDF can otherwise
  // run arbitrary JS in this (logged-in) origin via pdf.js's font eval path.
  // Kept even after the version bump below, as defence-in-depth.
  const pdf = await window.pdfjsLib.getDocument({ data: buf, isEvalSupported: false }).promise;
  let out = '';
  const pages = Math.min(pdf.numPages, 50);
  for(let i=1;i<=pages;i++){
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    out += content.items.map(it=>it.str).join(' ') + '\n';
  }
  return out;
}

async function resyncKnowledge(id){
  showToast('Re-syncing…');
  try{
    const data = await kbFetch('POST', { action:'resync', id });
    const idx = knowledgeSources.findIndex(s=>s.id===id);
    if(idx>=0) knowledgeSources[idx] = data.source;
    renderKnowledgeList();
    showToast('✓ Synced');
  } catch(e){ console.error(e); showToast(e.message || 'Sync failed'); }
}

async function removeKnowledge(id){
  try{
    await kbFetch('POST', { action:'remove', id });
    knowledgeSources = knowledgeSources.filter(s=>s.id!==id);
    renderKnowledgeList();
    showToast('Removed');
  } catch(e){ console.error(e); showToast('Could not remove'); }
}

function connectGoogleDrive(){
  // Placeholder for the full OAuth Drive Picker (needs a one-time Google Cloud
  // OAuth client + Picker API key). Until that's configured, the paste-a-link
  // flow above already covers Sheets & Docs with no setup.
  showToast('Google Drive picker needs one-time OAuth setup — use "Connect" with a shared link for now');
}


// ═══════ TOAST ═══════
function showToast(msg){
  const t=document.getElementById('toast');t.textContent=msg;t.classList.add('show');
  // Cleared on hide as well as set on show: #toast is only faded to opacity:0,
  // so a node left holding stale text is still read out by a screen reader.
  clearTimeout(toastTimer);toastTimer=setTimeout(()=>{t.classList.remove('show');t.textContent='';},2400);
}

// ═══════ LAYERS: FOCUS, ESCAPE AND SCROLL LOCK ═══════
// Every overlay in this app opens the same way — a `.open` class on a fixed,
// full-viewport element — so one observer can give all of them the dialog
// behaviour they were each missing, without touching fifteen open/close
// functions and risking their individual logic.
const LAYER_SEL = '.modal-overlay, #dp, #botEditorPanel';
const LAYER_CLOSERS = {
  lModal: closeLeadModal, dupModal: closeDupModal, stageModal: closeStageManager,
  fuLogModal: closeFollowUpLogModal, digestModal: closeDigestManager,
  dashboardEmailModal: closeDashboardEmailManager, stageReasonModal: closeStageReasonModal,
  exportModal: closeExportModal, dp: closeDetail, botEditorPanel: closeBotEditor
};
const layerReturnFocus = new WeakMap();

function openLayers(){
  // Painted order, so the last entry is the one actually on top.
  return [...document.querySelectorAll(LAYER_SEL)]
    .filter(el => el.classList.contains('open'))
    .sort((a,b) => (parseInt(getComputedStyle(a).zIndex) || 0) - (parseInt(getComputedStyle(b).zIndex) || 0));
}
function topLayer(){ const l = openLayers(); return l[l.length - 1] || null; }
// Back (a phone's, or the browser's) with a dialog or a calendar sheet open over the lead: that
// closes and the lead stays, with Back armed for it again. Back used to close the lead underneath and
// leave the dialog sitting over the board.
function leadBack(){
  const again = () => { if(window.AppNav && window.AppNav.openLayer) window.AppNav.openLayer('dp', leadBack); };
  if(document.querySelector('.cal-sheet') && window.PinCalendar && window.PinCalendar.closeTopSheet){ window.PinCalendar.closeTopSheet(); again(); return; }
  const top = topLayer();
  if(top && top.id !== 'dp' && document.getElementById('dp').classList.contains('open')){
    const fn = LAYER_CLOSERS[top.id];
    fn ? fn() : top.classList.remove('open');
    again(); return;
  }
  closeDetail(true);
}

function focusablesIn(el){
  return [...el.querySelectorAll('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')]
    .filter(n => n.offsetParent !== null || n === document.activeElement);
}

function onLayerOpened(el){
  layerReturnFocus.set(el, document.activeElement);
  // The page behind is inert to assistive tech, matching what sighted users
  // see: a dimmed, unreachable board.
  const root = document.getElementById('appRoot');
  const f = focusablesIn(el);
  // Prefer the first real field over the close button, which is first in DOM.
  const target = (el.id === 'dp' && document.getElementById('dpName')) || el.querySelector('.modal-body input:not([type=hidden]),.modal-body select,.modal-body textarea') || f[0];
  if(target) try{ target.focus({ preventScroll:true }); }catch(e){ target.focus(); }
  syncLayerState(root);
}
function onLayerClosed(el){
  const prev = layerReturnFocus.get(el);
  layerReturnFocus.delete(el);
  syncLayerState(document.getElementById('appRoot'));
  // Only restore if nothing else took focus meanwhile, and the element is still
  // in the document — otherwise focus silently falls to <body> and the user is
  // dropped at the top of the page.
  const top = topLayer(), at = document.activeElement;
  if(top && at && at !== document.body && top.contains(at) && at !== top) return;
  // A dialog over the lead: back to what opened it, or (a save redraws it) to the lead's name — not
  // to <body>, from where Tab walks the page behind the lead.
  const to = prev && prev.isConnected && (!top || top.contains(prev)) && prev.getClientRects().length ? prev
    : top && top.id === 'dp' ? document.getElementById('dpName') : null;
  if(to){ try{ to.focus({ preventScroll:true }); }catch(e){} }
}
function syncLayerState(root){
  const any = openLayers().length > 0;
  // Scroll lock: without it a flick inside a modal scroll-chains to the board
  // behind it, so closing the modal lands somewhere else entirely.
  document.body.classList.toggle('layer-open', any);
  if(root) root.toggleAttribute('inert', any && !root.contains(topLayer()));
}

new MutationObserver(muts => {
  muts.forEach(m => {
    if(m.attributeName !== 'class') return;
    const el = m.target;
    if(!el.matches || !el.matches(LAYER_SEL)) return;
    const now = el.classList.contains('open');
    const was = el.dataset.layerOpen === '1';
    if(now === was) return;
    el.dataset.layerOpen = now ? '1' : '0';
    now ? onLayerOpened(el) : onLayerClosed(el);
  });
}).observe(document.documentElement, { attributes:true, subtree:true, attributeFilter:['class'] });

document.addEventListener('keydown', e => {
  // A calendar or site-visit sheet sits above everything else and handles its own Escape and
  // focus (calendar.js). Left to this handler, Escape also closed the lead behind it, and Tab
  // sent focus to the lead's controls underneath.
  if((e.key === 'Escape' || e.key === 'Tab') && document.querySelector('.cal-sheet')) return;
  // Escape already used by something smaller (the @mention list, a search box's popup) or by the
  // phone menu drawer: that is all it does — the lead behind stays open.
  if(e.key === 'Escape' && (e.defaultPrevented || document.body.classList.contains('rail-open'))) return;
  if(e.key === 'Escape' && document.querySelector('#dpMenu:popover-open')){ e.preventDefault(); toggleDpMore(false); document.getElementById('dpMoreBtn').focus(); return; }
  if(e.key === 'Escape'){
    // Close only the topmost layer. Closing all of them meant that pressing
    // Escape in the Edit modal also closed the lead behind it, dumping you back
    // on the board having lost your place.
    const top = topLayer();
    if(top){
      e.preventDefault();
      const fn = LAYER_CLOSERS[top.id];
      fn ? fn() : top.classList.remove('open');
      return;
    }
    // No layer open — fall through to the lightweight popups. The rail
    // handles its own Escape, in appnav.js.
    closeMoreMenu(); closePropertyPop();
    return;
  }
  if(e.key === 'Tab'){
    // Focus trap: Tab used to walk straight out of an open dialog into the
    // header buttons behind it.
    const top = topLayer();
    if(!top) return;
    const f = focusablesIn(top);
    if(!f.length) return;
    const first = f[0], last = f[f.length - 1];
    if(e.shiftKey && (document.activeElement === first || !top.contains(document.activeElement))){
      e.preventDefault(); last.focus();
    } else if(!e.shiftKey && document.activeElement === last){
      e.preventDefault(); first.focus();
    }
  }
});

// ═══════ ROVING FOCUS FOR TOOLBARS AND TABS ═══════
// The filter rows, the timeline filters, the bulk bar and the TailorTalk tabs
// all declare role="toolbar" / role="tablist". Those roles are a promise that
// arrow keys move between the items and that the group is ONE tab stop — a
// declared role that does nothing is worse than no role, because a screen
// reader announces the contract and then it isn't honoured. One delegated
// handler keeps that promise everywhere rather than per component.
const ROVING_SEL = '[role="toolbar"],[role="tablist"]';
function rovingItems(group){
  // <summary> too: the Agent filter is a <details> in the filter bar, and without it in this list
  // it was a second tab stop in a group that promises one.
  return [...group.querySelectorAll('button,a[href],select,input,summary')]
    .filter(el => !el.disabled && el.offsetParent !== null);
}
document.addEventListener('keydown', e => {
  const group = e.target.closest && e.target.closest(ROVING_SEL);
  if(!group) return;
  // Inside a text field the arrows belong to the caret.
  if(/^(INPUT|TEXTAREA)$/.test(e.target.tagName) && !/^(checkbox|radio|button)$/.test(e.target.type)) return;
  if(e.target.tagName === 'SELECT' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return;
  const keys = ['ArrowLeft','ArrowRight','Home','End'];
  if(!keys.includes(e.key)) return;
  const items = rovingItems(group);
  const i = items.indexOf(e.target);
  if(i < 0 || items.length < 2) return;
  e.preventDefault();
  const to = e.key === 'Home' ? 0
    : e.key === 'End' ? items.length - 1
    : e.key === 'ArrowRight' ? (i + 1) % items.length
    : (i - 1 + items.length) % items.length;
  items[to].focus();
});
// One tab stop per group: Tab enters at the active item and leaves the group,
// instead of walking through fifteen filter chips to reach the board.
function syncRovingTabstops(root){
  // Every group read first, then every change written. Reading visibility (offsetParent) right
  // after writing a tabIndex made the browser lay out the whole page again for each item — with
  // the board's hundreds of cards that was seconds of a phone's time on every redraw.
  const plan = [];
  (root || document).querySelectorAll(ROVING_SEL).forEach(group => {
    const items = rovingItems(group);
    if(items.length < 2) return;
    // The active ITEM — a container marked .at (the Agent filter's <details>) is not one.
    const active = items.find(el => el.matches('[aria-selected="true"],[aria-pressed="true"],.at')) || items[0];
    plan.push([items, active]);
  });
  plan.forEach(([items, active]) => items.forEach(el => {
    const want = el === active ? 0 : -1;
    if(el.tabIndex !== want) el.tabIndex = want;
  }));
}
// Re-applied after any render, since the chips are rebuilt wholesale each time.
// Coalesced to one pass per frame: the board re-renders every card on any
// change, and doing this per mutation would be hundreds of passes.
let rovingQueued = false;
new MutationObserver(() => {
  if(rovingQueued) return;
  rovingQueued = true;
  requestAnimationFrame(() => { rovingQueued = false; syncRovingTabstops(); });
}).observe(document.documentElement, { childList:true, subtree:true });

// Click the dim area to dismiss — expected of every dialog, and the only exit
// some modals had was their × button.
document.addEventListener('mousedown', e => {
  if(e.target.classList && e.target.classList.contains('modal-overlay') && e.target.classList.contains('open')){
    const fn = LAYER_CLOSERS[e.target.id];
    fn ? fn() : e.target.classList.remove('open');
  }
});

// ═══════ REAL AUTH (Firebase Authentication) ═══════
let crmInited = false;
function attemptCrmLogin(e){
  e.preventDefault();
  const email = document.getElementById('loginUser').value.trim();
  const password = document.getElementById('loginPass').value;
  const errBox = document.getElementById('loginErr');
  errBox.classList.remove('show');
  window.crmAuth.login(email, password).catch(()=>{
    errBox.textContent = 'Invalid email or password.';
    errBox.classList.add('show');
  });
}
function crmLogout(){
  window.crmAuth.logout();
}
function renderUserProfileBadge(){
  const el = document.getElementById('hdrUserEmail');
  if(el) el.textContent = currentUserEmail ? '👤 ' + currentUserEmail : '';
  if(window.AppNav) window.AppNav.setUser(currentUserEmail || '');
}
window.onCrmAuthChange = function(user){
  if(user){
    currentUserEmail = user.email || null;
    renderUserProfileBadge();
    document.getElementById('loginScreen').classList.remove('open');
    document.getElementById('appRoot').style.display = '';
    if(!crmInited){ crmInited = true; init(); }
  } else {
    currentUserEmail = null;
    document.getElementById('loginScreen').classList.add('open');
    document.getElementById('appRoot').style.display = 'none';
  }
};

// ═══════ AFTER A CALL ═══════
// Tapping Call or WhatsApp on a lead hands the phone to the dialler; coming back to the CRM a
// while later is the moment to write down what happened. The follow-up sheet opens then, so an
// overdue call does not stay red after the agent has actually made it.
let pendingCallLog = null;
function noteCallStarted(id){ if(id) pendingCallLog = { id, at: Date.now() }; }
document.addEventListener('visibilitychange', () => {
  if(document.visibilityState !== 'visible' || !pendingCallLog) return;
  const p = pendingCallLog; pendingCallLog = null;
  const away = Date.now() - p.at;
  if(away > 5000 && away < 30 * 60000 && !document.querySelector('.modal-overlay.open')) openFollowUpLogModal(p.id, 'What happened on the call?');
});


// ═══════ AGENT LAYER — the CRM's part ═══════
// "Message team" on a lead: opens (or makes) the Messages conversation linked to it, with its agents.
async function messageAboutLead(leadId){
  if(!leadId || !window.crmAuth) return;
  try {
    const token = await window.crmAuth.getIdToken();
    const r = await fetch('/api/agent', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ action: 'thread-open', type: 'lead', linkedId: leadId }) });
    const j = await r.json().catch(() => ({}));
    if(!r.ok || j.ok === false) throw new Error(j.error || 'Could not open the conversation');
    location.href = 'messages.html?t=' + encodeURIComponent(j.id);
  } catch(e) { showToast('✗ ' + e.message); }
}
// A lead an agent added that the server refused (the number is already with the team): taken off the
// board again, and said plainly — without saying whose it is.
window.agentLeadRefused = function(leadId, message, body){
  const i = leads.findIndex(l => l.id === leadId);
  const gone = i >= 0 ? leads.splice(i, 1)[0] : null;
  if(typeof refreshAll === 'function') refreshAll();
  if(body && body.mine && body.leadId){ showToast('You already have this client — opening them'); setTimeout(() => openDetail(body.leadId), 400); return; }
  // The form comes back as it was typed, with the reason in it — nothing typed is lost.
  try {
    openAddLeadModal();
    const set = (id, v) => { const el = document.getElementById(id); if(el && v != null) el.value = v; };
    if(gone){ set('lmName', gone.name); set('lmPhone', gone.phone); set('lmEmail', gone.email); set('lmBudget', gone.budget); set('lmInterest', gone.propertyInterest);
      set('lmNotes', (gone.notes && gone.notes[0] && gone.notes[0].text) || ''); if(gone.channel) set('lmChannel', gone.channel); }
    const err = document.getElementById('lmErr');
    if(err){ err.textContent = (message || 'This lead was not added.') + ' (Message team on any lead, or ask an admin.)'; err.classList.add('show'); err.setAttribute('role', 'alert'); err.scrollIntoView({ block: 'center' }); }
  } catch(e) { alert(message || 'This lead was not added.'); }
};
// A lead an agent can only read (another agent's client opened to them, or one given to someone):
// said at the top of the lead, so nothing on it looks like it can be changed.
function markReadOnlyLead(l){
  const box = document.getElementById('dpAgents');
  if(!box) return;
  let n = document.getElementById('dpReadOnly');
  const ro = !!(l && window.crmFirebase && window.crmFirebase.isReadOnly && window.crmFirebase.isReadOnly(l.id));
  if(!ro){ if(n) n.remove(); document.getElementById('dp') && document.getElementById('dp').classList.remove('lead-ro'); return; }
  if(!n){ n = document.createElement('div'); n.id = 'dpReadOnly'; n.setAttribute('role', 'note');
    n.style.cssText = 'margin:8px 28px 0;padding:10px 12px;border-radius:10px;background:var(--bg2);border:1px solid var(--border);font-size:13px;color:var(--ink2)';
    box.after(n); }
  const shared = window.crmFirebase.sharedLead ? window.crmFirebase.sharedLead(l.id) : null;
  n.textContent = shared
    ? '🔓 Shared with you to read — ' + (l.assignedAgent ? agentName(l.assignedAgent) + '’s client' : 'the team’s client') + (shared.until ? ', until ' + new Date(shared.until).toLocaleString('en-IN', { day:'numeric', month:'short', hour:'numeric', minute:'2-digit' }) : ', with no time limit') + '. Call or WhatsApp them from here; changes stay with their agent.'
    : '🔒 Read only — this lead is ' + (l.assignedAgent ? 'with ' + agentName(l.assignedAgent) : 'with the team') + '. Use “Message team” to talk to them about it.';
  document.getElementById('dp') && document.getElementById('dp').classList.add('lead-ro');
}
