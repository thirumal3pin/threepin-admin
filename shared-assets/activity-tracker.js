// ═══════ TEAM ACTIVITY — the tracker on every page ═══════
//
// Started by shared-assets/access.js once the person is known (everyone: staff, admins, agents).
// It keeps, for the review page only Thirumal sees (activity.html):
//   · every screen and tab they were on, from when to when, how much of it active (touched in the
//     last 2 minutes) and how much open but untouched (idle) — and what was open on it (a lead, an
//     ad lead, a property)
//   · every tap on a control, by the control's own label (a button, a tab, a menu entry, a link) —
//     never anything typed, and long digit runs (phone numbers) masked
//   · Call and WhatsApp taps, and what the pages report as done (window.PinActivity.log: a note, a
//     stage move, a follow-up, a site visit, an ad lead worked)
//
// Light on the free database: events wait on the device and go to the server (/api/activity) at
// most every 4 minutes, from whichever tab of the site gets there first — one write per send. Moving
// between pages costs nothing: what a page had not sent yet is put aside on the device
// (localStorage) when it hides, and the next page sends it. A send that fails is put back.
//
// window.PinActivity = { focus(type, id, name), blur(type?), log(action, { ft, fi, fn, x }), flush(), peek() }
import {
  IDLE_MS as IDLE0, TICK_MS as TICK0, FLUSH_MS as FLUSH0, MAX_EVENTS_PER_POST, MAX_CLICKS_PER_DAY, dayOf, plain,
} from './activity-core.js';
// Tests speed the clock up (tests/activity-scenarios.mjs sets window.__pinActTest before the page loads).
const TEST = (typeof window !== 'undefined' && window.__pinActTest) || {};
const IDLE_MS = TEST.idleMs || IDLE0, TICK_MS = TEST.tickMs || TICK0, FLUSH_MS = TEST.flushMs != null ? TEST.flushMs : FLUSH0;

const LEFT = 'pin.act.left.';      // + uid + '.' + id → events put aside, not sent yet
const SENT = 'pin.act.sent.';      // + uid → when any tab last sent (one cadence for all tabs)
const OFF = 'pin.act.off';         // the server said tracking is off: { until }
const CLICKS = 'pin.act.clicks.';  // + uid + day → taps kept today on this device
const MAX_LEFT_BYTES = 600000;

const rd = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } };
const wr = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } };
const rm = k => { try { localStorage.removeItem(k); } catch (e) {} };
const keysWith = prefix => { try { return Object.keys(localStorage).filter(k => k.startsWith(prefix)); } catch (e) { return []; } };

let S = null;   // the running tracker

export function startTracker({ uid, email, user, page }) {
  if (S || !uid || !user) return;
  const off = rd(OFF);
  if (off && off.until > Date.now()) return;
  S = {
    uid, email, user, page: page || 'other',
    q: [], cur: null, focus: null, lastTick: Date.now(), lastInput: Date.now(),
    token: null, tokenExp: 0, sending: false,
  };
  refreshToken();
  const phone = matchMedia('(pointer: coarse)').matches && innerWidth < 900;
  push({ k: 'p', t: Date.now(), p: S.page, d: phone ? 'phone' : 'desktop' });

  const touch = () => {
    if (!S) return;
    const was = S.cur && S.cur.idle;
    S.lastInput = Date.now();
    if (was) tick();            // back from idle: close the idle stretch at the right moment
  };
  for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart']) addEventListener(ev, touch, { capture: true, passive: true });
  addEventListener('scroll', touch, { capture: true, passive: true });
  addEventListener('focus', () => { if (S) { S.lastInput = Date.now(); tick(); } });
  document.addEventListener('click', onClick, true);
  document.addEventListener('submit', onSubmit, true);
  document.addEventListener('change', onChange, true);
  wrapOutbound();
  document.addEventListener('visibilitychange', () => {
    tick();
    if (document.visibilityState === 'hidden') { putAside(); if (due()) flush('hidden'); }
    else if (S) S.lastInput = Date.now();
  });
  addEventListener('pagehide', () => { tick(); putAside(); });
  setInterval(() => { tick(); if (due()) flush('timer'); }, TICK_MS);
  // Left over from an earlier page (or yesterday): send soon.
  setTimeout(() => { if (due()) flush('start'); }, 8000);

  window.PinActivity = {
    focus(ft, fi, fn) { if (!S) return; tick(); S.focus = fi ? { ft: String(ft), fi: String(fi), fn: plain(fn || '').slice(0, 60) } : null; tick(); },
    blur(ft) { if (!S || !S.focus || (ft && S.focus.ft !== ft)) return; tick(); S.focus = null; tick(); },
    log(a, o = {}) {
      if (!S) return;
      const f = o.fi ? o : (S.focus || {});
      push({ k: 'e', t: Date.now(), a: String(a), ft: f.ft, fi: f.fi, fn: f.fn ? plain(f.fn).slice(0, 60) : undefined, x: o.x ? plain(o.x).slice(0, 120) : undefined });
    },
    // A tab or mode inside the page; view(null) when back on the page's main view.
    view(id, label) { if (!S) return; tick(); S.sub = id ? { id: String(id).replace(/[^\w-]/g, '').slice(0, 20), label: String(label || id).slice(0, 30) } : null; tick(); },
    flush: () => flush('manual'),
    // For the tap-coverage audit (tests/activity-taps-audit.mjs): would a tap here be kept, and as what?
    probe: el => {
      const hit = tapTarget(el);
      if (hit && hit.skip) { const c = el.closest('label').control; return { kept: true, label: labelOf(c, contextOf(c)), via: 'control' }; }
      const m = hit && hit.el;
      return { kept: !!m && !m.closest('[data-activity-skip]'), label: m ? labelOf(m, contextOf(m)) : '' };
    },
    peek: () => S && ({ queued: S.q.length, cur: S.cur, focus: S.focus, left: keysWith(LEFT + S.uid + '.').length }),
  };
  document.dispatchEvent(new CustomEvent('pin-activity'));
}

function push(e) {
  for (const k of Object.keys(e)) if (e[k] === undefined || e[k] === null || e[k] === '') delete e[k];
  S.q.push(e);
}

// ── Where am I ──
function screen() {
  const nav = window.AppNav && window.AppNav.current ? window.AppNav.current() : null;
  let v = (nav && nav.id) || location.pathname.replace(/^.*\//, '').replace(/\.html$/, '') || S.page;
  let vl = (nav && nav.label) || '';
  // A tab inside a page (My Day's History, Team's Requests, Match's Find clients): PinActivity.view().
  if (S.sub) { v += '/' + S.sub.id; vl = (vl || S.page) + ' · ' + S.sub.label; }
  return { p: S.page, v, vl };
}

// The clock: each tick adds the time since the last one to the current stretch, as active (the
// window has focus and was touched in the last 2 minutes) or idle (open, untouched). Hidden = not
// counted; a long jump (the phone slept) closes the stretch where it was.
function tick() {
  if (!S) return;
  const now = Date.now();
  let dt = now - S.lastTick;
  // A window on screen but not in use (behind another app, while the person works on the phone) is
  // not counted at all — counted as idle it would make gaps out of time spent on another device.
  const visible = document.visibilityState === 'visible' && document.hasFocus();
  if (!visible || dt > 3 * TICK_MS + 2000) { close(S.lastTick); S.lastTick = now; if (!visible) return; dt = 0; }
  const here = now - S.lastInput < IDLE_MS;
  const sc = screen(), f = S.focus || {};
  const key = `${sc.p}/${sc.v}|${f.ft || ''}:${f.fi || ''}|${here ? 'a' : 'i'}`;
  if (!S.cur || S.cur.key !== key) {
    close(now - dt);
    S.cur = { key, t: now - dt, e: now - dt, p: sc.p, v: sc.v, vl: sc.vl, ft: f.ft, fi: f.fi, fn: f.fn, a: 0, i: 0, idle: !here };
  }
  if (here) S.cur.a += dt; else S.cur.i += dt;
  S.cur.e = now;
  S.lastTick = now;
}
function close(at) {
  const c = S.cur;
  S.cur = null;
  if (!c) return;
  c.e = Math.max(c.t, Math.min(at, c.e || at));
  if (c.a + c.i < 1000) return;
  push({ k: 's', t: c.t, e: c.e, p: c.p, v: c.v, vl: c.vl, ft: c.ft, fi: c.fi, fn: c.fn, a: Math.round(c.a), i: Math.round(c.i) });
}
// Before a send: close the stretch so far and carry on with a fresh one on the same screen.
function cut() {
  if (!S.cur) return;
  const c = S.cur, now = Date.now();
  close(now);
  S.cur = { ...c, t: now, e: now, a: 0, i: 0 };
}

// ── Taps ──
const SEL = 'a[href],button,label,[role="button"],[role="tab"],[role="menuitem"],[role="option"],[role="switch"],[role="link"],[role="checkbox"],[role="radio"],summary,select,input[type="checkbox"],input[type="radio"],input[type="submit"],input[type="button"],[onclick],[data-item]';
const mask = s => String(s || '').replace(/\+?\d[\d\s-]{5,}\d/g, '•••').replace(/\s+/g, ' ').trim();
// The words a tap names: a button's two lines; a row's first line (its name, not its last message) —
// unless that line is only a number or a symbol ("3" / "to approve"), then the next one too.
const firstLines = el => {
  const lines = (el.innerText || el.textContent || '').split('\n').map(x => x.trim()).filter(Boolean);
  const two = (el.matches && el.matches('button,[role="button"],[role="tab"],summary,label')) || (lines[0] && lines[0].length <= 3);
  return lines.slice(0, two ? 2 : 1).join(' ');
};
// What a tap lands on: the nearest control; failing that, the nearest thing drawn as clickable (a pointer
// cursor) — a row, a card — so a new screen's taps are caught without anyone remembering to tag them.
// A <label> for a checkbox or radio is skipped: the browser clicks its control next, and that is logged.
function tapTarget(t) {
  if (!t || !t.closest) return null;
  let el = t.closest(SEL);
  if (el && el.tagName === 'LABEL') { if (el.control) return { skip: true }; }
  if (!el) {
    // The pointer cursor is inherited: climb to the outermost element that has it (the row, not its cell).
    for (let n = t, i = 0; n && n !== document.body && i < 6; n = n.parentElement, i++) {
      if (getComputedStyle(n).cursor === 'pointer') { el = n; break; }
    }
    for (let i = 0; el && el.parentElement && el.parentElement !== document.body && i < 6 && getComputedStyle(el.parentElement).cursor === 'pointer'; i++) el = el.parentElement;
  }
  return el ? { el } : null;
}
// A choice is named with its group: "Bedrooms: 2", not "2".
function groupOf(el) {
  const fs = el.closest('fieldset');
  const lg = fs && fs.querySelector('legend');
  const g = (lg && lg.textContent) || (el.closest('[role="group"],[role="radiogroup"]') || { getAttribute: () => '' }).getAttribute('aria-label') || el.name || '';
  return String(g).replace(/[_-]+/g, ' ').trim();
}
function labelOf(el, ctx) {
  const href = el.tagName === 'A' ? String(el.getAttribute('href') || '') : '';
  if (/^tel:/i.test(href)) return ('Call' + (ctx && ctx.fn ? ' · ' + ctx.fn : '')).slice(0, 50);
  if (/wa\.me|whatsapp:|api\.whatsapp/i.test(href)) return ('WhatsApp' + (ctx && ctx.fn ? ' · ' + ctx.fn : '')).slice(0, 50);
  let l = el.getAttribute('aria-label') || '';
  if (!l && (el.tagName === 'INPUT' && (el.type === 'submit' || el.type === 'button'))) l = el.value;
  if (!l && el.tagName === 'SELECT') l = (el.labels && el.labels[0] && el.labels[0].textContent) || el.name || 'a list';
  if (!l && (el.type === 'checkbox' || el.type === 'radio')) {
    let own = ((el.labels && el.labels[0] && firstLines(el.labels[0])) || el.value || el.type).trim();
    const g = groupOf(el);
    if (g && (own.length <= 4 || /^\d/.test(own)) && !own.toLowerCase().includes(g.toLowerCase())) own = g + ': ' + own;
    l = own + (el.type === 'checkbox' ? (el.checked ? ' (ticked)' : ' (unticked)') : '');
  }
  if (!l) l = firstLines(el);
  if (!l) l = el.getAttribute('title') || el.getAttribute('data-item') || '';
  if (!l) { const i = el.querySelector('i[class*="fa-"]'); if (i) l = ((i.className.match(/fa-([a-z-]+)(?!.*fa-)/) || [])[1] || '').replace(/-/g, ' '); }
  return mask(l).slice(0, 50);
}
// What a tap was about (a lead on a list, a property row): each page can register a resolver
// (window.__pinActivityResolvers.push(el => ({ ft, fi, fn }) | null)); failing that, what is open.
function contextOf(el) {
  for (const fn of (window.__pinActivityResolvers || [])) { try { const c = fn(el); if (c && c.fi) return c; } catch (e) { /* a resolver never breaks a tap */ } }
  return null;
}
function onClick(ev) {
  if (!S) return;
  const hit = tapTarget(ev.target);
  if (!hit || hit.skip) return;
  const el = hit.el;
  if (el.closest('[data-activity-skip]')) return;
  const href = el.tagName === 'A' ? String(el.getAttribute('href') || '') : '';
  const x = /^tel:/i.test(href) ? 'tel' : /wa\.me|whatsapp:|api\.whatsapp/i.test(href) ? 'wa'
    : el.getAttribute('role') === 'tab' ? 'tab' : el.closest('#appRail, #pinTabbar, .rl-item, .rl-sec, [data-rail]') ? 'nav' : href ? 'link' : '';
  S.lastInput = Date.now();
  tick();
  const ctx = contextOf(el) || (x === 'tel' || x === 'wa' ? S.focus : null);
  if (x === 'tel' || x === 'wa') window.PinActivity.log(x === 'tel' ? 'call' : 'wa', ctx && ctx.fi ? ctx : {});
  const ck = CLICKS + S.uid + '.' + dayOf();
  const n = Number(rd(ck)) || 0;
  if (n >= MAX_CLICKS_PER_DAY) return;
  wr(ck, n + 1);
  const sc = screen();
  push({ k: 'c', t: Date.now(), p: sc.p, v: sc.v, l: labelOf(el, ctx) || '(unnamed)', x, ft: ctx && ctx.ft, fi: ctx && ctx.fi, fn: ctx && ctx.fn });
}
// A pick from a list: what was picked, not only that the list was opened.
function onChange(ev) {
  if (!S) return;
  const el = ev.target;
  if (!el || el.tagName !== 'SELECT' || el.closest('[data-activity-skip]')) return;
  const opt = el.selectedOptions && el.selectedOptions[0];
  const sc = screen(), ctx = contextOf(el);
  push({ k: 'c', t: Date.now(), p: sc.p, v: sc.v, l: (labelOf(el) + ': ' + mask(opt ? opt.textContent : el.value)).slice(0, 50), x: 'pick', ft: ctx && ctx.ft, fi: ctx && ctx.fi, fn: ctx && ctx.fn });
}
// Things that leave the app without a link: WhatsApp opened from a button (window.open), text copied
// for a client, the share sheet. Wrapped once; the originals still do the work.
function wrapOutbound() {
  const open0 = window.open;
  if (open0 && !open0.__pinAct) {
    const w = function (url) {
      try {
        if (window.__pinActSkipWa) window.__pinActSkipWa = false;   // the page logged what this was already
        else if (S && /wa\.me|whatsapp:|api\.whatsapp/i.test(String(url || ''))) window.PinActivity.log('wa', S.focus || {});
      } catch (e) {}
      return open0.apply(this, arguments);
    };
    w.__pinAct = true; window.open = w;
  }
  const cb = navigator.clipboard;
  if (cb && cb.writeText && !cb.writeText.__pinAct) {
    const wt = cb.writeText.bind(cb);
    const w = text => { try { if (S) { const sc = screen(); push({ k: 'c', t: Date.now(), p: sc.p, v: sc.v, l: 'Copied text (' + String(text || '').length + ' characters)', x: 'copy', ft: S.focus && S.focus.ft, fi: S.focus && S.focus.fi, fn: S.focus && S.focus.fn }); } } catch (e) {} return wt(text); };
    w.__pinAct = true;
    try { cb.writeText = w; } catch (e) { /* read-only in this browser */ }
  }
  if (navigator.share && !navigator.share.__pinAct) {
    const sh = navigator.share.bind(navigator);
    const w = data => {
      try {
        if (window.__pinActSkipShare) window.__pinActSkipShare = false;
        else if (S) {
          // A PDF through the share sheet is a brochure going to someone.
          const pdf = data && data.files && [...data.files].find(f => /\.pdf$/i.test(f.name || ''));
          window.PinActivity.log(pdf ? 'brochure-sent' : 'share', { ...(S.focus || {}), x: pdf ? pdf.name : (data && (data.title || data.text || data.url)) || '' });
        }
      } catch (e) {}
      return sh(data);
    };
    w.__pinAct = true;
    try { navigator.share = w; } catch (e) {}
  }
}
// Typing Enter in a form submits it with no tap: a submit is logged by the form's button, or its name.
function onSubmit(ev) {
  if (!S) return;
  const f = ev.target;
  if (!f || f.tagName !== 'FORM' || f.closest('[data-activity-skip]')) return;
  if (ev.submitter) return;   // a button was tapped: already logged
  S.lastInput = Date.now();
  const b = f.querySelector('button[type="submit"],input[type="submit"],button:not([type])');
  const sc = screen();
  push({ k: 'c', t: Date.now(), p: sc.p, v: sc.v, l: ((b ? labelOf(b) : '') || f.getAttribute('aria-label') || f.name || 'Form') + ' (Enter)', x: 'key' });
}

// ── Sending ──
function refreshToken() {
  if (!S || !S.user) return Promise.resolve(null);
  if (S.token && S.tokenExp - Date.now() > 10 * 60000) return Promise.resolve(S.token);
  return S.user.getIdToken().then(t => {
    S.token = t;
    try { S.tokenExp = JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).exp * 1000; } catch (e) { S.tokenExp = Date.now() + 30 * 60000; }
    return t;
  }).catch(() => null);
}
const leftKeys = () => keysWith(LEFT + S.uid + '.');
function due() {
  if (!S || S.sending) return false;
  if (Date.now() - (Number(rd(SENT + S.uid)) || 0) < FLUSH_MS) return false;
  return S.q.length > 0 || leftKeys().length > 0;
}
// Put what this page has not sent on the device, for whichever page sends next.
function putAside() {
  if (!S || !S.q.length) return;
  const batch = S.q.splice(0);
  stash(batch);
}
function stash(batch) {
  if (!batch.length) return;
  let used = 0;
  for (const k of leftKeys()) used += (localStorage.getItem(k) || '').length;
  let list = batch;
  // Over the device budget (a long offline spell): keep screens and actions, drop taps.
  if (used + JSON.stringify(list).length > MAX_LEFT_BYTES) list = list.filter(e => e.k !== 'c');
  if (used + JSON.stringify(list).length > MAX_LEFT_BYTES) return;
  wr(LEFT + S.uid + '.' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), list);
}

async function flush(reason) {
  if (!S || S.sending) return;
  S.sending = true;
  const hidden = document.visibilityState === 'hidden';
  const run = async () => {
    cut();
    const keys = leftKeys();
    const batch = [];
    for (const k of keys) { const v = rd(k); if (Array.isArray(v)) batch.push(...v); }
    batch.push(...S.q.splice(0));
    if (!batch.length) { keys.forEach(rm); return; }
    keys.forEach(rm);               // taken; put back below if the send fails
    wr(SENT + S.uid, Date.now());
    const token = hidden ? S.token : await refreshToken();
    if (!token) { stash(batch); return; }
    batch.sort((a, b) => a.t - b.t);
    // keepalive bodies are capped near 64 KB: send in pieces under that.
    const pieces = [];
    let cur = [], size = 0;
    for (const e of batch) {
      const n = JSON.stringify(e).length + 1;
      if (cur.length && (size + n > 55000 || cur.length >= MAX_EVENTS_PER_POST)) { pieces.push(cur); cur = []; size = 0; }
      cur.push(e); size += n;
    }
    if (cur.length) pieces.push(cur);
    for (let i = 0; i < pieces.length; i++) {
      try {
        const r = await fetch('/api/activity', {
          method: 'POST', keepalive: true,
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
          body: JSON.stringify({ action: 'log', ev: pieces[i], why: reason }),
        });
        const j = await r.json().catch(() => ({}));
        if (j && j.off) { wr(OFF, { until: Date.now() + 3600000 }); leftKeys().forEach(rm); S = null; return; }
        // The day's record is full (a very heavy day): no more taps today; screens and actions still go.
        if (j && j.full) wr(CLICKS + S.uid + '.' + dayOf(), MAX_CLICKS_PER_DAY);
        if (!r.ok) throw new Error('activity ' + r.status);
      } catch (e) {
        stash(pieces.slice(i).flat());
        return;
      }
    }
  };
  try {
    // One sender at a time across the site's tabs (the put-aside events are shared).
    if (navigator.locks && navigator.locks.request) await navigator.locks.request('pin-activity-send', { ifAvailable: true }, lock => (lock ? run() : null));
    else await run();
  } catch (e) { /* the next tick tries again */ }
  if (S) S.sending = false;
}
