// ═══════ WHO IS LOOKING — role-aware menu and page gate (agent layer) ═══════
//
// One <script type="module" src="shared-assets/access.js"> on each console page (whose <html> says
// which console it is: data-console="crm" | "property" | "track" | "finance" | "team"). Once the
// person is signed in it reads their role claim and:
//   · admin  → shows the "Team & access" entry in the menu
//   · agent  → asks the server for the agent settings that apply to them and hides every menu
//              section they were not given; a page none of their tabs open is replaced by a short
//              note with the pages they do have and a sign-out
//   · anyone else → nothing changes
// Exposes window.PinAccess = { role, email, config } and fires a 'pin-access' event on document.
//
// The last answer is kept on the device (localStorage 'pin.access.last') so the menu is right from
// the first paint of the next page (appnav.js reads it), and so a failed check (a blip, offline)
// falls back to what was known instead of shutting an agent out of pages they are allowed.
//
// When a login becomes an agent, anything the browser saved for it while it had full access (the
// pages keep a copy of the data in IndexedDB) is wiped once, then the page reloads.
//
// Nothing here is security: what an agent can READ is enforced by firestore.rules and the server.
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-app.js";
import { getAuth, onAuthStateChanged, signOut } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";

const firebaseConfig = {
  apiKey: "AIzaSyCO5782HKI_ka5zx0tSBzohlvNB5rY_ZF0",
  authDomain: "pin-realty.firebaseapp.com",
  projectId: "pin-realty",
  storageBucket: "pin-realty.firebasestorage.app",
  messagingSenderId: "570586680667",
  appId: "1:570586680667:web:859a61bf99fe1824725e7e"
};

const app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
const auth = getAuth(app);

// Which console needs which tab. A page an agent has none of these tabs for is closed to them.
const PAGE_TABS = {
  crm: ['crm', 'tasks', 'ads', 'campaigns', 'calendar'],
  // The Property dashboard: an agent sees it from their own copy (dashboard-assets/agent-mode.js).
  property: ['properties'],
  myprops: ['properties'],
  mylistings: ['properties'],
  myday: ['myday'],
  messages: ['messages'],
  // Attendance is everyone's (anyone whose attendance is kept signs in there), so it has no tab.
  track: ['shoots'],
  // Matching (match.html): with Properties or the CRM; the server decides what each agent sees.
  match: ['properties', 'crm'],
  finance: ['finance'],
  team: [],
};
const page = document.documentElement.dataset.console || '';

const SESSION = 'pin.access';          // this tab's answer, re-checked every 10 minutes
const LAST = 'pin.access.last';        // the device's last answer (menu at first paint, offline fallback)
const REFRESH_MS = 10 * 60 * 1000;

const read = (store, key) => { try { return JSON.parse(store.getItem(key) || 'null'); } catch (e) { return null; } };
const write = (store, key, v) => { try { store.setItem(key, JSON.stringify(v)); } catch (e) { /* private window */ } };

async function agentSettings(user) {
  const token = await user.getIdToken();
  const r = await fetch('/api/agent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ action: 'me' }),
  });
  if (!r.ok) throw new Error('agent settings: ' + r.status);
  return r.json();
}

// Clear what the pages saved on this device: Firestore's copy in IndexedDB, and the data copies kept
// in localStorage (a property opened in full, the team calendar, Eåsy's chat, Daily task opens).
// Returns false when IndexedDB could not be cleared (another tab of the site still holds it), so the
// caller can try again on the next page load. Hygiene, not a control: what an agent can read is
// decided by the rules and the server, and a copy already taken cannot be taken back.
const DATA_KEYS = /^(pinProp:|pinCal:|pinTodayOpens:|easy\.)/;
async function forgetLocalCopy() {
  try {
    Object.keys(localStorage).filter(k => DATA_KEYS.test(k)).forEach(k => localStorage.removeItem(k));
  } catch (e) { /* private window */ }
  try {
    const fs = await import("./fs-metered.js");
    const db = fs.getFirestore(app);
    await fs.terminate(db);
    await fs.clearIndexedDbPersistence(db);
    return true;
  } catch (e) { return false; }
}

// ── What is waiting for me, on every page ──
// Push notifications are out of scope, so the menu's badges are how a request or a message gets
// noticed: approvals waiting on me (My Day), conversations with something new (Messages), and for
// admins what is waiting in Team & access. Plus a short message when one of my own requests is
// decided while I am elsewhere. A few small live queries, once per page.
let inboxOn = false;
async function startInbox(a) {
  if (inboxOn || !a || !a.uid || window.__pinGated) return;
  inboxOn = true;
  try {
    if (!a.tenantId) { const r = await auth.currentUser.getIdTokenResult(false); a = { ...a, tenantId: r.claims.tenantId || null }; }
    if (!a.tenantId) return;
    const fs = await import("./fs-metered.js");
    const db = fs.getFirestore(app);
    const me = String(a.email || '').toLowerCase();
    const key = me.replace(/[^a-z0-9]/g, '_');
    const T = a.tenantId;
    const badge = (k, n) => { if (window.AppNav && window.AppNav.setBadge) window.AppNav.setBadge(k, n); };
    const quiet = () => {};
    const req = fs.collection(db, 'accessRequests');
    // Anyone can be asked (staff who are a property's primary agent too).
    // My Day's badge = its Approvals tile: requests waiting on me, and (admins) properties agents sent.
    let nReq = 0, nSubs = 0;
    const setMyDay = () => badge('myday', nReq + nSubs);
    fs.onSnapshot(fs.query(req, fs.where('tenantId', '==', T), fs.where('approvers', 'array-contains', me), fs.where('status', '==', 'pending')),
      s => { nReq = s.docs.filter(d => d.data().requesterEmail !== me).length; setMyDay(); }, quiet);
    if (a.role === 'admin') fs.onSnapshot(fs.query(fs.collection(db, 'propertySubmissions'), fs.where('tenantId', '==', T), fs.where('status', '==', 'pending')),
      s => { nSubs = s.size; setMyDay(); }, quiet);
    let known = null;
    fs.onSnapshot(fs.query(req, fs.where('tenantId', '==', T), fs.where('requesterEmail', '==', me)), s => {
      const now = new Map(s.docs.map(d => [d.id, d.data()]));
      if (known && page !== 'myday') now.forEach((r, id) => {
        const was = known.get(id);
        if (was && was.status === 'pending' && (r.status === 'approved' || r.status === 'rejected'))
          inboxToast((r.status === 'approved' ? 'Approved by ' : 'Not approved by ') + (r.decidedByName || 'an admin') + ' — ' + (r.kind === 'lead' ? 'a matching buyer' : r.title),
            r.kind === 'property' && r.targetId ? (a.role === 'agent' ? 'dashboard.html?property=' : 'property.html?id=') + encodeURIComponent(r.targetId)
              : r.kind === 'lead' && r.status === 'approved' ? 'crm.html' : 'myday.html');
      });
      known = now;
    }, quiet);
    // The newest conversations only (an index keeps it a read per conversation shown); without the
    // index (not built yet) the plain query.
    const unreadOf = s => s.docs.filter(d => { const t = d.data(); return t.lastAt && t.lastBy !== me && t.lastAt > Number((t.reads || {})[key] || 0); }).length;
    const threadsQ = fs.query(fs.collection(db, 'threads'), fs.where('tenantId', '==', T), fs.where('members', 'array-contains', me));
    fs.onSnapshot(fs.query(fs.collection(db, 'threads'), fs.where('tenantId', '==', T), fs.where('members', 'array-contains', me), fs.orderBy('lastAt', 'desc'), fs.limit(40)),
      s => badge('messages', unreadOf(s)), err => { if (err && (err.code === 'failed-precondition' || /index/i.test(err.message || ''))) fs.onSnapshot(threadsQ, s => badge('messages', unreadOf(s)), quiet); });
    if (a.role === 'admin') {
      let pend = 0, subs = 0;
      fs.onSnapshot(fs.query(req, fs.where('tenantId', '==', T), fs.where('status', '==', 'pending')), s => { pend = s.size; badge('team', pend + subs); }, quiet);
      fs.onSnapshot(fs.query(fs.collection(db, 'propertySubmissions'), fs.where('tenantId', '==', T), fs.where('status', '==', 'pending')), s => { subs = s.size; badge('team', pend + subs); }, quiet);
    }
  } catch (e) { /* badges are a convenience: the pages themselves still show everything */ }
}
function inboxToast(text, href) {
  // Not over an open sheet: a tap on it would leave the page and throw away what is being typed there.
  if (document.querySelector('.sheet')) { setTimeout(() => inboxToast(text, href), 1500); return; }
  let el = document.getElementById('pinInboxToast');
  if (!el) {
    el = document.createElement('a');
    el.id = 'pinInboxToast';
    el.setAttribute('role', 'status');
    el.style.cssText = 'position:fixed;left:50%;bottom:calc(' + (document.body.classList.contains('has-tabbar') ? '78px' : '20px') + ' + env(safe-area-inset-bottom));translate:-50% 0;z-index:9999;max-width:calc(100vw - 32px);'
      + 'background:var(--ink,#171717);color:var(--bg,#fff);padding:12px 16px;border-radius:12px;font:600 14px/1.35 var(--sans,system-ui);'
      + 'box-shadow:0 8px 24px rgba(0,0,0,.25);text-decoration:none';
    document.body.appendChild(el);
  }
  el.textContent = text + ' · Open';
  el.href = href;
  el.hidden = false;
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.hidden = true; }, 7000);
}

function apply(a, { gatePage = true } = {}) {
  window.PinAccess = a;
  const nav = { role: a.role, tabs: a.config ? a.config.tabs : null, actions: a.config ? a.config.actions : null, email: String(a.email || '').toLowerCase() };
  if (window.AppNav && window.AppNav.setAccess) window.AppNav.setAccess(nav);
  else window.__pinAccess = nav;
  document.dispatchEvent(new CustomEvent('pin-access', { detail: a }));
  if (a.role === 'agent' && gatePage) gate(a);
  startInbox(a);
  // Attendance: the first page after 7 am offers today's sign-in (shared-assets/attendance-prompt.js;
  // at most one server call per person per day, remembered on the device).
  if (a.tenantId && !window.__pinGated && auth.currentUser) {
    import('./attendance-prompt.js').then(m => m.maybePrompt({ ...a, user: auth.currentUser }, { page })).catch(() => {});
  }
  // Team activity: every page keeps a light log of screens, taps and work done, for the review page
  // only Thirumal sees (shared-assets/activity-tracker.js, activity.html). Everyone, agents included.
  if (a.tenantId && !window.__pinGated && auth.currentUser) {
    import('./activity-tracker.js').then(m => m.startTracker({ uid: a.uid, email: a.email, user: auth.currentUser, page })).catch(() => {});
  }
}

// An agent on a page none of their tabs open: say so plainly, offer the pages they do have, and a
// way to sign out (a shared phone, the wrong account).
function gate(a) {
  const need = PAGE_TABS[page];
  if (!need) return;
  const tabs = (a.config && a.config.tabs) || [];
  if (need.some(t => tabs.includes(t))) return;
  window.__pinGated = true;
  const btn = 'display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 18px;border-radius:10px;'
    + 'font-weight:600;text-decoration:none;border:1px solid var(--border2,#D4D4D4);';
  const links = [];
  if (tabs.includes('myday')) links.push(['myday.html', 'Open My Day']);
  if (tabs.includes('properties')) links.push(['dashboard.html', 'Open Properties']);
  if (tabs.some(t => PAGE_TABS.crm.includes(t))) links.push(['crm.html', 'Open Leads']);
  if (tabs.includes('messages')) links.push(['messages.html', 'Open Messages']);
  document.body.className = '';
  document.body.style.cssText = 'margin:0;background:var(--bg,#F8F8F8);color:var(--ink,#171717);font:15px/1.5 var(--sans,system-ui)';
  document.body.innerHTML =
    '<main id="pinGate" style="box-sizing:border-box;max-width:440px;margin:0 auto;padding:18vh 16px 40px;text-align:center">'
    + '<img src="/logo.jpg" alt="" width="44" height="44" style="border-radius:10px;background:#fff;padding:3px;margin-bottom:16px">'
    + '<h1 style="font-size:20px;margin:0 0 8px">This page isn’t part of your access</h1>'
    + '<p style="color:var(--ink3,#5C5C5C);margin:0 0 22px">Ask an admin if you need it.</p>'
    + '<div style="display:flex;flex-direction:column;gap:10px">'
    + links.map(([href, label], i) => '<a href="' + href + '" style="' + btn + (i === 0
      ? 'background:var(--brand,#FF8A00);border-color:var(--brand,#FF8A00);color:var(--on-brand,#1A1206)'
      : 'background:var(--card,#fff);color:var(--ink,#171717)') + '">' + label + '</a>').join('')
    + '<button type="button" id="pinGateOut" style="' + btn + 'background:transparent;border-color:transparent;color:var(--ink3,#5C5C5C);font:inherit;font-weight:600;cursor:pointer">Sign out</button>'
    + '</div></main>';
  document.getElementById('pinGateOut').addEventListener('click', async () => {
    try { sessionStorage.removeItem(SESSION); localStorage.removeItem(LAST); } catch (e) {}
    await forgetLocalCopy();
    await signOut(auth);
    location.assign('index.html');
  });
}

onAuthStateChanged(auth, async user => {
  if (!user) {
    window.PinAccess = null;
    try { localStorage.removeItem(LAST); sessionStorage.removeItem(SESSION); } catch (e) {}
    if (window.AppNav && window.AppNav.setAccess) window.AppNav.setAccess(null);
    return;
  }
  const last0 = read(localStorage, LAST);
  if (last0 && last0.uid !== user.uid) { try { localStorage.removeItem(LAST); } catch (e) {} if (window.AppNav && window.AppNav.setAccess) window.AppNav.setAccess({ pending: true }); }
  const hit = read(sessionStorage, SESSION);
  if (hit && hit.uid === user.uid && Date.now() - hit.at < REFRESH_MS) { apply(hit); return; }
  try {
    const res = await user.getIdTokenResult(true);
    const role = res.claims.role || 'none';
    const a = { uid: user.uid, at: Date.now(), role, email: user.email || '', config: null, tenantId: res.claims.tenantId || null };
    if (role === 'agent') a.config = (await agentSettings(user)).config || { tabs: [] };
    write(sessionStorage, SESSION, a);
    write(localStorage, LAST, { uid: a.uid, role: a.role, tabs: a.config ? a.config.tabs : null, config: a.config, email: String(a.email || '').toLowerCase() });
    const WIPED = 'pin.agentWiped.' + user.uid;
    if (role !== 'agent') { try { localStorage.removeItem(WIPED); } catch (e) {} }   // a later spell as agent wipes again
    else if (!localStorage.getItem(WIPED) && !sessionStorage.getItem('pin.wipeTried')) {
      // Became an agent on this device: drop what was saved while this login had full access. Marked
      // done only once it worked; with another tab of the site open it fails and is tried again in the
      // next browser session. Either way the page reloads (the wipe shuts this page's database
      // connection) — once per tab session, so it can never loop.
      try { sessionStorage.setItem('pin.wipeTried', '1'); } catch (e) {}
      if (await forgetLocalCopy()) { try { localStorage.setItem(WIPED, String(Date.now())); } catch (e) {} }
      location.reload();
      return;
    }
    apply(a);
  } catch (e) {
    // Could not check (offline, the server waking up): use what this device last knew, and never
    // close a page on a guess — the rules still decide what can be read.
    const last = read(localStorage, LAST);
    const res = await user.getIdTokenResult(false).catch(() => null);
    const role = (res && res.claims.role) || (last && last.uid === user.uid && last.role) || 'none';
    const config = role === 'agent' ? ((last && last.uid === user.uid && last.config) || { tabs: [] }) : null;
    apply({ uid: user.uid, at: 0, role, email: user.email || '', config, tenantId: (res && res.claims.tenantId) || null }, { gatePage: false });
  }
});
