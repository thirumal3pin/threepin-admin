// ═══════ BROCHURE PANEL — on a listing, below its notes ═══════
//
// Property code, title, photos link, description and internal notes — the five
// things the brochure pipeline needs — kept on the listing itself, so the brochure
// can be asked for from here instead of retyping it all on the Create brochure page.
//
//   • Linked to a dashboard property: its blanks fill from that property (recorded as fetched,
//     so unmapping takes back exactly that), and the panel locks once its brochure is delivered.
//   • "Brochure created" is information, never a box to tick: the status line says where the
//     brochure stands in the pipeline's queue.
//   • Not linked: fill it in and Generate. The request goes to the same Google Form
//     as the Create brochure page. When the property arrives in the dashboard, the
//     listing links to it on its own, pulls in the brochure, and ticks the box.
//   • Typing a code: existing codes are suggested; a code already in the dashboard
//     offers Preview and Link; a near-miss (THVA0001 for THVA001) says so.
//
// The rules live in brochure-flow.js. This file draws them and talks to the board
// through window.trackApi (set up by app.js).

import * as B from './brochure-flow.js';

const api = () => window.trackApi;
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// A value inside an inline handler (onclick="fn(…)"). esc() alone is not enough there: the browser
// decodes &#39; back to ' before running the handler, so a code like X');alert(1);// would run.
// A JSON string literal, then escaped for the attribute, stays a string. Used without quotes around it.
const jsq = v => esc(JSON.stringify(String(v == null ? '' : v)));
const $ = id => document.getElementById(id);
const inv = () => (api() && api().inventory()) || [];
const listingsNow = () => (api() && api().listings()) || [];
const byId = id => listingsNow().find(l => l.id === id) || null;
const fmt = ts => ts ? new Date(ts).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';
const STATE = {
  none: ['Brochure not created', 'muted'],
  requested: ['Requested — waiting for it to reach the dashboard', 'warn'],
  building: ['Built — waiting for delivery from the Mac', 'warn'],
  ready: ['Brochure created', 'ok']
};

// A code being typed is a draft, kept here until the box is left — not on the listing, where it
// would look already saved and the save on leaving the box would find nothing to do.
const drafts = new Map();
const withDraft = x => (x && drafts.has(x.id) && !B.isRealCode(x.propertyCode) ? { ...x, brochure: { ...(x.brochure || {}), code: drafts.get(x.id) } } : x);
// Listings whose brochure request is on its way to the form right now (one send per listing).
const sending = new Set();

// ── The panel ──
window.bpPanelHtml = x0 => {
  const x = withDraft(x0);
  // The header says what the tile says (one rule, in app.js): a brochure unlocked for a redo is
  // not "created" any more, even though its old link is still on the listing.
  const shared = api() && api().brochureOf ? api().brochureOf(x0) : null;
  const st = shared ? (shared === 'created' ? 'ready' : shared) : B.brochureState(x, inv());
  const mapped = B.isRealCode(x.propertyCode);
  const code = B.listingCode(x);
  const done = B.isLocked(x, inv());
  const p = mapped ? inv().find(q => B.codeKey(q.propertyCode) === B.codeKey(x.propertyCode)) : null;
  const link = B.isUrl(x.brochureLink) ? x.brochureLink : (p && B.isUrl(p.brochureLink) ? p.brochureLink : '');
  if (done) return frozenHtml(x, code, link);
  const id = jsq(x.id);
  return `<div class="tk-sec bp" id="bpSec">
    <div class="tk-sec-hdr bp-hdr">Brochure <span class="bp-state ${STATE[done ? 'ready' : st][1]}">${esc(STATE[done ? 'ready' : st][0])}</span></div>
    <div id="bpStatus" class="bp-status">${statusHtml(x0)}</div>
    ${x.brochure && x.brochure.requestedAt ? `<div class="tk-hint">Requested ${esc(fmt(x.brochure.requestedAt))}${x.brochure.by ? ' by ' + esc(String(x.brochure.by).split('@')[0]) : ''} as <b>${esc(x.brochure.title || B.brochureTitle(x))}</b>.${st === 'requested' && code ? ' This listing links to the property on its own once it is in the dashboard.' : ''}</div>` : ''}

    <label class="bp-l" for="bpCode">Property code</label>
    ${mapped
      ? `<div class="bp-mapped"><span class="tk-code">${esc(x.propertyCode)}</span><span class="bp-ok">✓ Linked to the Property dashboard</span>
           <button type="button" class="tk-link" onclick="bpPreview(${jsq(x.propertyCode)})">Preview</button>
           <button type="button" class="tk-link" onclick="openMapProperty(${id})">Change</button></div>`
      : `<div class="bp-codewrap">
           <input id="bpCode" class="tk-in bp-in" type="text" value="${esc(code)}" placeholder="e.g. TNAG0002" autocomplete="off" spellcheck="false"
             oninput="bpCodeInput(${id}, this.value)" onfocus="bpCodeInput(${id}, this.value)" onblur="setTimeout(() => bpSug(false), 150)" onchange="bpSaveCode(${id}, this.value)">
           <div id="bpSug" class="bp-sug" role="listbox"></div>
         </div>
         <div id="bpVerdict" class="bp-verdict">${verdictHtml(x.id, code)}</div>`}

    <label class="bp-l" for="bpTitle">Title <span class="tk-opt">sent as “code - title”</span></label>
    ${x.title && x.title !== 'New listing' ? `<div class="bp-sent"><span>Sent as <b>${esc(B.brochureTitle(x))}</b></span>
      <button type="button" class="tk-link bp-title-edit" onclick="this.parentNode.hidden = true; const i = document.getElementById('bpTitle'); i.hidden = false; i.focus()">Change the title</button></div>` : ''}
    <input id="bpTitle" class="tk-in bp-in" type="text"${x.title && x.title !== 'New listing' ? ' hidden' : ''} value="${esc(x.title === 'New listing' ? '' : x.title)}" placeholder="Premium 4BHK Apartments in Thiruvanmiyur" onchange="bpSave(${id}, 'title', this.value)">

    <label class="bp-l" for="bpPhotos">Photos link <span class="tk-opt">Google Drive folder</span></label>
    <input id="bpPhotos" class="tk-in bp-in" type="url" value="${esc(x.photosLink)}" placeholder="https://drive.google.com/drive/folders/…" onchange="bpSave(${id}, 'photosLink', this.value)">

    <details class="cp-fold bp-text"${x.description ? '' : ' open'}>
    <summary>Brochure text <span class="cp-sub">${x.description ? 'description' + (x.internalNotes ? ' and internal notes' : '') + ' filled' : 'the description is still to write'}</span></summary>
    <label class="bp-l" for="bpDesc">Description</label>
    <textarea id="bpDesc" class="tk-area bp-in" rows="7" placeholder="Title, specs, highlights, price, nearby landmarks — what goes in the brochure" onchange="bpSave(${id}, 'description', this.value)">${esc(x.description)}</textarea>

    <label class="bp-l" for="bpInternal">Internal notes <span class="tk-opt">team only — owner number, keys, anything not for buyers</span></label>
    <textarea id="bpInternal" class="tk-area bp-in" rows="3" onchange="bpSave(${id}, 'internalNotes', this.value)">${esc(x.internalNotes)}</textarea>
    </details>

    <div id="bpCheck">${checkHtml(x)}</div>
  </div>`;
};

// Once the brochure is created, what it was made from is a record: shown, copyable, not editable.
// "Redo brochure" (asked first) is the one way back, for a genuine re-do.
const FROZEN = [['code', 'Property code'], ['title', 'Title'], ['photosLink', 'Photos link'], ['description', 'Description'], ['internalNotes', 'Internal notes']];
let frozenText = {};
function frozenHtml(x, code, link) {
  const val = { code, title: x.title === 'New listing' ? '' : x.title, photosLink: x.photosLink, description: x.description, internalNotes: x.internalNotes };
  frozenText = { ...val, all: [`${B.normCode(code)} - ${val.title || ''}`, val.photosLink, val.description, val.internalNotes ? 'Internal notes:\n' + val.internalNotes : ''].filter(Boolean).join('\n\n') };
  const when = x.brochure && x.brochure.doneAt;
  return `<div class="tk-sec bp frozen" id="bpSec">
    <div class="tk-sec-hdr bp-hdr">Brochure <span class="bp-state ok">✓ Brochure created</span></div>
    <div id="bpStatus" class="bp-status">${statusHtml(x)}</div>
    <div class="tk-hint">Locked${when ? ' since ' + esc(fmt(when)) : ''} — this is what the brochure was made from. Copy anything you need. <button type="button" class="tk-link bp-redo" onclick="bpUnfreeze(${jsq(x.id)})">Redo brochure</button></div>
    ${FROZEN.map(([k, label]) => `<div class="bp-ro">
      <div class="bp-ro-h"><span class="bp-l">${esc(label)}</span>${val[k] ? `<button type="button" class="bp-copy" onclick="bpCopy(${jsq(k)}, this)">Copy</button>` : ''}</div>
      <div class="bp-ro-v${k === 'description' || k === 'internalNotes' ? ' long' : ''}">${val[k] ? (k === 'photosLink' && B.isUrl(val[k]) ? `<a href="${esc(val[k])}" target="_blank" rel="noopener">${esc(val[k])}</a>` : esc(val[k])) : '<span class="bp-muted">—</span>'}</div>
    </div>`).join('')}
    <button type="button" class="tk-btn bp-copyall" onclick="bpCopy(${jsq('all')}, this)">Copy all</button>
  </div>`;
}
window.bpCopy = (k, btn) => {
  const text = frozenText[k] || '';
  const ok = () => { if (btn) { const t = btn.textContent; btn.textContent = 'Copied ✓'; setTimeout(() => { btn.textContent = t; }, 1400); } };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(ok).catch(() => fallbackCopy(text, ok));
  else fallbackCopy(text, ok);
};
function fallbackCopy(text, ok) {
  const ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); ok(); } catch (e) { api().toast('Could not copy — select the text instead'); }
  ta.remove();
}
window.bpUnfreeze = id => {
  if (!confirm('Redo the brochure?\n\nThe details become editable so a new brochure can be generated. The delivered brochure itself is not deleted.')) return;
  const p = inv().find(q => B.codeKey(q.propertyCode) === B.codeKey(B.listingCode(byId(id))));
  const showing = (p && B.isUrl(p.brochureLink) && p.brochureLink) || (byId(id) || {}).brochureLink || '';
  api().mutate(id, l => { l.brochure = { ...(l.brochure || {}), doneAt: null, unlockedAt: Date.now(), unlockedLink: showing }; }, 'Brochure details unlocked for a redo');
  if (api().currentDetailId() === id) api().openDetail(id);
};

// ── Where the brochure stands: read from the pipeline, never ticked by hand ──
// The team's brochure log with the Queue sheet's status (the Create brochure page's "Recent
// brochures"), read at most once a minute and only while a listing's panel is open.
let qLog = null, qAt = 0, qBusy = false;
function loadQueue() {
  if (qBusy || window.__demoMode || Date.now() - qAt < 60000) return;
  qBusy = true; qAt = Date.now();
  Promise.resolve(window.trackAuth && window.trackAuth.getIdToken ? window.trackAuth.getIdToken() : null)
    .then(token => token ? fetch('/api/brochure?op=log', { headers: { Authorization: 'Bearer ' + token } }).then(r => r.json()) : null)
    .then(d => {
      if (!d || !d.ok || !Array.isArray(d.entries)) return;
      qLog = d.entries;
      const id = api() && api().currentDetailId(), el = $('bpStatus'), x = id ? byId(id) : null;
      if (el && x) el.innerHTML = statusHtml(x);
    })
    .catch(e => console.error('brochure queue read failed:', e))
    .finally(() => { qBusy = false; });
}
// Read the queue again now (just asked for one, so it should show without waiting a minute).
window.bpQueueRefresh = () => { qAt = 0; loadQueue(); };
const Q_CLASS = { queued: 'warn', generated: 'warn', delivered: 'ok', error: 'bad' };
function statusHtml(x) {
  loadQueue();
  const shared = api() && api().brochureOf ? api().brochureOf(x) : null;
  const created = shared === 'created' || B.isLocked(x, inv());
  const p = B.isRealCode(x.propertyCode) ? inv().find(q => B.codeKey(q.propertyCode) === B.codeKey(x.propertyCode)) : null;
  const link = B.isUrl(x.brochureLink) ? x.brochureLink : (p && B.isUrl(p.brochureLink) ? p.brochureLink : '');
  const e = B.queueEntryFor(x, qLog);
  const who = e && e.by ? ' by ' + esc(String(e.by).split('@')[0]) : '';
  const open = link ? ` — <a href="${esc(link)}" target="_blank" rel="noopener">open ↗</a>` : '';
  if (created) return `<span class="bp-q ok">✓ Brochure created${open}</span>${e && e.status && e.status.state === 'delivered' && e.status.at ? `<span class="bp-q-sub">Delivered ${esc(fmt(e.status.at))}</span>` : ''}`;
  if (e) {
    const st = e.status || { state: 'queued', label: 'In queue' };
    return `<span class="bp-q ${Q_CLASS[st.state] || 'warn'}">${esc(st.label || 'In queue')}${st.state === 'delivered' ? open : ''}</span><span class="bp-q-sub">Asked for ${esc(fmt(e.at))}${who}${st.detail ? ' — ' + esc(st.detail) : ''}</span>`;
  }
  if (x.brochure && x.brochure.requestedAt) return '<span class="bp-q warn">Requested — waiting for the queue</span>';
  return '<span class="bp-q muted">Brochure not created</span>';
}

// The checklist and the Generate button. Split in two so a save can repaint the list without
// replacing the button (see paintCheck).
function checkParts(x) {
  const c = B.brochureCheck(x, inv(), listingsNow());
  const asked = !!(x.brochure && x.brochure.requestedAt);
  const done = B.brochureState(x, inv()) === 'ready';
  const busy = sending.has(x.id);
  const lines = [
    ...c.missing.map(m => `<li class="no">${esc(m)}</li>`),
    ...c.warnings.map(w => `<li class="warn">${esc(w)}</li>`)
  ];
  return {
    info: `${c.ok ? `<div class="bp-sendas">Goes to the pipeline as <b>${esc(B.brochureTitle(x))}</b></div>` : ''}${lines.length ? `<ul class="bp-list">${lines.join('')}</ul>` : ''}`,
    disabled: busy || !c.ok,
    label: busy ? 'Sending…' : done ? 'Generate again' : asked ? 'Send again' : 'Generate brochure'
  };
}
function checkHtml(x) {
  const v = checkParts(x);
  // display:contents keeps the list a direct part of .bp-go's column layout.
  return `<div class="bp-go">
    <div class="bp-go-info" style="display:contents">${v.info}</div>
    <button type="button" id="bpGenBtn" class="tk-btn primary bp-gen" ${v.disabled ? 'disabled' : ''} onclick="bpGenerate(${jsq(x.id)})">${esc(v.label)}</button>
  </div>`;
}
// Repaints the checklist in place. The button element itself is kept: leaving a field by
// clicking Generate saves that field (blur → change) between the button's mousedown and click,
// and a replaced button would swallow that first click.
function paintCheck(id, given) {
  const x = given || withDraft(byId(id)), el = $('bpCheck');
  if (!x || !el || (api().currentDetailId && api().currentDetailId() !== id)) return;
  const info = el.querySelector('.bp-go-info'), btn = el.querySelector('.bp-gen');
  if (!info || !btn) { el.innerHTML = checkHtml(x); return; }
  const v = checkParts(x);
  info.innerHTML = v.info;
  btn.disabled = v.disabled;
  btn.textContent = v.label;
}

// ── Saving a field (no redraw, so the caret stays where it is) ──
window.bpSave = (id, field, value) => {
  const v = String(value || '').trim();
  const x = byId(id); if (!x) return;
  if ((x[field] || '') === v) return;
  api().mutate(id, l => { l[field] = v; }, null);
  paintCheck(id);
};
window.bpSaveCode = (id, value) => {
  const x = byId(id); if (!x || B.isRealCode(x.propertyCode)) return;
  const code = B.normCode(value);
  // Compared with what is saved — the draft typed so far is not the listing yet.
  drafts.delete(id);
  if (((x.brochure && x.brochure.code) || '') !== code) api().mutate(id, l => { l.brochure = { ...(l.brochure || {}), code }; }, null);
  paintCheck(id);
};

// ── Typing a code: suggestions and the verdict ──
function verdictHtml(id, code) {
  const c = String(code || '').trim();
  if (!c) return '<span class="bp-muted">Type the code for this property. Existing codes are suggested as you type.</span>';
  const f = B.findCode(c, inv(), listingsNow(), id);
  // Already on another listing: one property, one seller, one listing — never a second link.
  if (f.listing) {
    return `<div class="bp-v dup"><b>Already used on this board</b> by “${esc(f.listing.title || 'another listing')}”. One property has one seller, one listing — use a different code, or open that listing.
      <div class="bp-v-acts"><button type="button" class="tk-btn sm" onclick="openDetail(${jsq(f.listing.id)})">Open that listing</button></div></div>`;
  }
  if (f.inventory) {
    const p = f.inventory;
    return `<div class="bp-v dup"><b>Duplicate code found.</b> ${esc(p.propertyCode)} is already in the Property dashboard — ${esc(p.name || '')}${p.location ? ', ' + esc(p.location) : ''}.
      <div class="bp-v-acts"><button type="button" class="tk-btn sm" onclick="bpPreview(${jsq(p.propertyCode)})">Preview property</button>
      <button type="button" class="tk-btn sm primary" onclick="bpLink(${jsq(id)}, ${jsq(p.propertyCode)})">Link this listing to it</button></div>
      <div class="bp-muted">Linking brings its photos, brochure, description and internal notes here. If this is a different property, use a different code.</div></div>`;
  }
  if (!B.looksLikeCode(c)) return '<div class="bp-v warn">Codes look like <b>TNAG0002</b> — letters, then numbers.</div>';
  const sim = B.similarCodes(c, inv());
  if (sim.length) {
    return `<div class="bp-v warn"><b>Did you mean ${sim.map(p => esc(p.propertyCode)).join(' or ')}?</b> ${sim.length === 1 ? esc(sim[0].name || '') + ' is' : 'Those are'} already in the dashboard.
      <div class="bp-v-acts">${sim.map(p => `<button type="button" class="tk-btn sm" onclick="bpPreview(${jsq(p.propertyCode)})">Preview ${esc(p.propertyCode)}</button>
        <button type="button" class="tk-btn sm primary" onclick="bpLink(${jsq(id)}, ${jsq(p.propertyCode)})">Link to ${esc(p.propertyCode)}</button>`).join('')}</div>
      <div class="bp-muted">If ${esc(B.normCode(c))} really is a new property, carry on.</div></div>`;
  }
  return `<div class="bp-v ok">✓ ${esc(B.normCode(c))} is a new code — not in the dashboard yet. Generating the brochure creates it there.</div>`;
}
window.bpCodeInput = (id, value) => {
  const v = $('bpVerdict'); if (v) v.innerHTML = verdictHtml(id, value);
  const list = B.codeSuggestions(value, inv()).filter(p => B.codeKey(p.propertyCode) !== B.codeKey(value));
  const box = $('bpSug'); if (!box) return;
  box.innerHTML = list.map(p => `<button type="button" class="bp-opt" role="option" onmousedown="event.preventDefault()" onclick="bpPickSug(${jsq(id)}, ${jsq(p.propertyCode)})"><b>${esc(p.propertyCode)}</b><span>${esc([p.name, p.location].filter(Boolean).join(' · '))}</span></button>`).join('');
  box.classList.toggle('open', list.length > 0);
  // The draft code is kept as it is typed, so the checklist below follows along. Saved on leaving the box.
  const x = byId(id);
  if (x && !B.isRealCode(x.propertyCode)) { drafts.set(id, B.normCode(value)); paintCheck(id); }
};
window.bpSug = open => { const box = $('bpSug'); if (box && !open) box.classList.remove('open'); };
window.bpPickSug = (id, code) => {
  const inp = $('bpCode'); if (inp) inp.value = code;
  bpSug(false);
  bpCodeInput(id, code);
  bpSaveCode(id, code);
};

// What a listing carries from the property it was linked to: its delivered brochure (and the
// brochure's state), and its photos link if that is the property's. Dropped when the link goes or
// moves to another property — they belong to the old one.
// `cur` is what will be saved (an edit form's values over the listing), so a field changed in that
// same edit counts as typed and stays. The rule itself: B.unmapPatch.
function fromOldProperty(x, cur) {
  const old = x && String(x.propertyCode || '').trim() ? inv().find(q => B.codeKey(q.propertyCode) === B.codeKey(x.propertyCode)) : null;
  return B.unmapPatch({ ...x, ...(cur || {}) }, old);
}

// ── Link a listing to a dashboard property: the shared path (also used by "Map to a property") ──
// Resolves true once linked, false when it could not be or the person cancelled.
window.bpLink = async (id, code) => {
  const x = byId(id);
  const p = inv().find(q => B.codeKey(q.propertyCode) === B.codeKey(code));
  if (!x || !p) return false;
  const taken = B.findCode(p.propertyCode, inv(), listingsNow(), id).listing;
  if (taken) { api().toast(B.takenMessage(p.propertyCode, taken)); return false; }
  let notes = '';
  try { notes = window.trackFirebase && window.trackFirebase.getPropertyInternalNotes ? await window.trackFirebase.getPropertyInternalNotes(p.id) : ''; } catch (e) { console.error('internal notes read failed:', e); }
  // Moving from one property to another: start from what is the listing's own, not the old property's.
  const switching = String(x.propertyCode || '').trim() && B.codeKey(x.propertyCode) !== B.codeKey(p.propertyCode);
  const reset = switching ? fromOldProperty(x) : null;
  const before = reset ? { ...x, ...reset.patch } : x;
  const f = B.fillFromProperty(before, p, notes);
  drafts.delete(id);
  api().mutate(id, l => {
    if (reset) { Object.assign(l, reset.patch); l.brochure = { ...(l.brochure || {}), ...reset.brochure }; }
    l.propertyCode = p.propertyCode;
    // What this mapping filled in, so unmapping takes exactly that back.
    l.fetched = B.recordFetched(reset ? null : l.fetched, before, f.patch);
    Object.assign(l, f.patch);
    l.brochure = { ...(l.brochure || {}), code: p.propertyCode };
    // Unlocked for a redo and linked back to the same property: the brochure that was showing
    // then is not a new one, so it does not lock the panel again.
    if (B.isUrl(p.brochureLink) && String(p.brochureLink).trim() !== String(l.brochure.unlockedLink || '').trim()) l.brochure.doneAt = l.brochure.doneAt || Date.now();
  }, `Linked to <b>${esc(p.propertyCode)}</b> in the Property dashboard${f.filled.length ? ' — filled ' + esc(f.filled.join(', ').toLowerCase()) : ''}`);
  closePreview();
  api().toast(`Linked to ${p.propertyCode}${f.filled.length ? ' · ' + f.filled.length + ' field' + (f.filled.length === 1 ? '' : 's') + ' filled' : ''}`);
  if (api().currentDetailId() === id) api().openDetail(id);
  return true;
};

// ── A quick look at a dashboard property, without leaving the listing ──
window.bpPreview = code => {
  const p = inv().find(q => B.codeKey(q.propertyCode) === B.codeKey(code));
  const el = $('bpPrev'); if (!p || !el) return;
  const forId = api().currentDetailId();
  const forX = forId ? byId(forId) : null;
  const linked = forX && B.codeKey(forX.propertyCode) === B.codeKey(p.propertyCode);
  el.querySelector('.tk-prev-body').innerHTML = `
    <div class="bp-pv-code"><span class="tk-code">${esc(p.propertyCode)}</span>${p.soldOut ? '<span class="tk-pill muted">sold</span>' : ''}</div>
    <h3 class="bp-pv-name">${esc(p.name || p.propertyCode)}</h3>
    <div class="bp-pv-meta">${esc([p.location, p.config, p.type].filter(Boolean).join(' · '))}</div>
    ${p.startingPrice ? `<div class="bp-pv-price">${esc(p.startingPrice)}</div>` : ''}
    <div class="bp-pv-links">
      ${B.isUrl(p.photosLink) ? `<a class="tk-btn sm" href="${esc(p.photosLink)}" target="_blank" rel="noopener">📷 Photos ↗</a>` : '<span class="bp-muted">No photos link</span>'}
      ${B.isUrl(p.brochureLink) ? `<button type="button" class="tk-btn sm" data-brochure="${esc(p.brochureLink)}" data-brochure-name="${esc(p.propertyCode || p.name || '')}">📄 Brochure</button>` : `<span class="bp-muted">${p.brochureLink ? 'Brochure built, not delivered yet' : 'No brochure yet'}</span>`}
    </div>
    ${p.detailsText ? `<div class="bp-pv-desc">${esc(p.detailsText)}</div>` : '<div class="bp-muted">No description in the dashboard yet.</div>'}
    <div class="bp-pv-acts">
      <a class="tk-btn" href="dashboard.html?property=${encodeURIComponent(p.propertyCode)}" target="_blank" rel="noopener">Open in the dashboard ↗</a>
      ${forX && !linked ? (B.findCode(p.propertyCode, inv(), listingsNow(), forX.id).listing
        ? `<span class="bp-muted">${esc(B.takenMessage(p.propertyCode, B.findCode(p.propertyCode, inv(), listingsNow(), forX.id).listing))}</span>`
        : `<button type="button" class="tk-btn primary" onclick="bpLink(${jsq(forX.id)}, ${jsq(p.propertyCode)})">Link this listing to it</button>`) : ''}
    </div>`;
  el.classList.add('open');
};
function closePreview() { const el = $('bpPrev'); if (el) el.classList.remove('open'); }
window.bpClosePreview = closePreview;

// ── Generate: the same Google Form as the Create brochure page ──
// Returns what happened: 'sent' · 'refused' (something missing) · 'cancelled' (a confirm said no) ·
// 'busy' (a send for this listing is under way) · 'failed' (the form could not be reached) · 'gone'.
// opts.confirmed: the caller (the Posting tab) has already asked both questions below.
window.bpGenerate = async (id, opts) => {
  // One send per listing: a second click, or a fresh button from a redraw, waits for the first.
  if (sending.has(id)) return 'busy';
  const saved = byId(id); if (!saved) return 'gone';
  // Work on a copy with anything typed but not yet blurred: nothing on the listing changes
  // unless the request actually goes. Only from this listing's own panel, open right now — a panel
  // closed earlier stays in the page and must never be read for another listing.
  // From the Posting tab (opts.confirmed) the card as it was just saved is what goes — no panel boxes,
  // no half-typed draft from the board.
  const fromPosting = !!(opts && opts.confirmed);
  const x = fromPosting ? { ...saved } : { ...withDraft(saved) };
  const panelOpen = !fromPosting && api().currentDetailId && api().currentDetailId() === id && !!$('dp') && $('dp').classList.contains('open') && !!$('bpSec');
  if (panelOpen) {
    for (const [elId, f] of [['bpTitle', 'title'], ['bpPhotos', 'photosLink'], ['bpDesc', 'description'], ['bpInternal', 'internalNotes']]) {
      const el = $(elId); if (el) x[f] = el.value.trim();
    }
    const codeEl = $('bpCode'); if (codeEl && !B.isRealCode(x.propertyCode)) x.brochure = { ...(x.brochure || {}), code: B.normCode(codeEl.value) };
  }
  const c = B.brochureCheck(x, inv(), listingsNow());
  if (!c.ok) { paintCheck(id, x); api().toast('Fill in what is listed first'); return 'refused'; }
  const asked = !!(opts && opts.confirmed);
  if (!asked && c.warnings.length && !confirm(c.warnings.join('\n') + '\n\nGenerate anyway?')) return 'cancelled';
  if (!asked && x.brochure && x.brochure.requestedAt && !confirm(`A brochure was already requested ${fmt(x.brochure.requestedAt)}.\n\nSend it again? The pipeline builds a fresh one and emails it again.`)) return 'cancelled';
  if (sending.has(id)) return 'busy';   // a second click got through while a confirm was open
  const title = B.brochureTitle(x);
  const code = B.normCode(B.listingCode(x));
  sending.add(id); paintCheck(id, x);
  let sent = false;
  try {
    try {
      // Demo mode (localhost ?demo=1) must never reach the real form — that would start the real
      // pipeline and email a real brochure. It records the request locally instead.
      if (window.__demoMode) { console.info('[demo] brochure request not sent:', Object.fromEntries(B.formBody(x))); }
      // Google Forms sends no CORS headers: the request is delivered, the answer is opaque.
      else await fetch(B.FORM_ACTION, { method: 'POST', mode: 'no-cors', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: B.formBody(x).toString() });
    } catch (e) {
      console.error('brochure form submit failed:', e);
      api().toast('Could not send — check your connection. Nothing was lost.');
      return 'failed';
    }
    // Recorded the moment the form has it, before the log call below: from here a redraw shows
    // "Send again", which asks first.
    const now = Date.now();
    sent = true;
    drafts.delete(id);
    api().mutate(id, l => {
      l.title = x.title; l.photosLink = x.photosLink; l.description = x.description; l.internalNotes = x.internalNotes;
      l.brochure = { ...(l.brochure || {}), code, requestedCode: code, title, requestedAt: now, by: api().user() || '', doneAt: null };
    }, `Brochure requested as <b>${esc(title)}</b>`);
    // The team's brochure log (the Create brochure page's "Recent brochures") — best effort.
    if (!window.__demoMode) try {
      const token = window.trackAuth && window.trackAuth.getIdToken ? await window.trackAuth.getIdToken() : null;
      if (token) await fetch('/api/brochure?op=log', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ title }) });
    } catch (e) { /* the request went; the log line is a nicety */ }
    qAt = 0;   // the status line reads the queue afresh on the redraw below
    api().toast(window.__demoMode ? 'Demo: request recorded here only — nothing was sent' : '✓ Sent — the brochure is ready in about 30 minutes');
  } finally {
    sending.delete(id);
    // Not sent: only the button comes back, so whatever was typed stays in the boxes.
    if (!sent) paintCheck(id, x);
    else if (panelOpen) api().openDetail(id);   // its panel, redrawn — never opened over another page
  }
  return sent ? 'sent' : 'failed';
};

// ── Keep listings in step with the dashboard: link on arrival, tick on delivery ──
// The properties collection is re-read only while some brochure is actually on its way; linked
// listings are otherwise kept in step from the inventory already loaded.
let reconciling = false, lastRun = 0, lastLate = 0;
const LATE_EVERY = 30 * 60000, LATE_FOR = 14 * 86400000;
window.bpReconcile = force => {
  if (reconciling || !api()) return;
  if (!force && Date.now() - lastRun < 60000) return;
  const now = Date.now();
  const waiting = listingsNow().some(x => B.awaitingBrochure(x, now));
  // Asked for more than two days ago and still not in (the Mac was off, say): keep looking, but only
  // every half hour, and for two weeks — so a late brochure still links its listing on its own.
  const late = !waiting && now - lastLate > LATE_EVERY && listingsNow().some(x => {
    const b = x.brochure || {};
    if (!b.requestedAt || b.doneAt || now - b.requestedAt >= LATE_FOR) return false;
    // Not if that request was set aside since: unlocked after it, or re-coded without a link.
    if (b.unlockedAt && b.requestedAt < b.unlockedAt) return false;
    return !!String(x.propertyCode || '').trim() || B.codeKey(b.code) === B.codeKey(b.requestedCode);
  });
  // This device's saved copy of the inventory (the second before the server's arrives) never fills
  // cards: only the server's copy does.
  const cached = api().inventoryLive && !api().inventoryLive() ? null : api().inventory();
  if (!waiting && !late && !cached) return;
  reconciling = true; lastRun = now;
  if (late) lastLate = now;
  (waiting || late ? api().loadInventory(true) : Promise.resolve(cached)).then(list => {
    for (const u of B.reconcileBrochures(listingsNow(), list || [], Date.now())) {
      api().mutate(u.id, l => {
        const { brochure, ...rest } = u.patch;
        // Filled from the property it is (now) mapped to: recorded, so unmapping takes it back.
        // (Only when one of those fields was filled — a bare brochure-link update must not turn a
        // listing mapped before records began into an empty record, which would stop its fallback.)
        if ((rest.propertyCode || String(l.propertyCode || '').trim()) && B.FETCHED_FIELDS.some(f => f in rest)) l.fetched = B.recordFetched(l.fetched, l, rest);
        Object.assign(l, rest);
        if (brochure) l.brochure = { ...(l.brochure || {}), ...brochure };
      }, u.history);
    }
  }).catch(e => console.error('brochure reconcile failed:', e)).finally(() => { reconciling = false; });
};
setInterval(() => { if (document.visibilityState === 'visible') window.bpReconcile(); }, 5 * 60000);
// A tab coming back to the front catches up at once (hidden tabs skip the checks).
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') window.bpReconcile(); });

// ── The New listing / Edit form: same code check under its Property ID box ──
// The listing being edited, when the code in the box is the one it is already linked to.
const keptLink = (code, editId) => {
  const x = editId ? byId(editId) : null;
  return x && String(x.propertyCode || '').trim() && B.codeKey(code) === B.codeKey(x.propertyCode) ? x : null;
};
// As the Property ID is typed: the codes that already exist (pick one to map this listing to it),
// the next free code in the series, and a line under the box saying what saving will do.
window.bpModalCode = value => {
  const el = $('mmCodeHint'); if (!el) return;
  const editId = api().editingId();
  const c = String(value || '').trim();
  modalSug(c, editId);
  if (!c) { el.innerHTML = ''; return; }
  const kept = keptLink(c, editId);
  if (kept) { el.innerHTML = `<div class="bp-v ok">✓ Linked to ${esc(kept.propertyCode)} in the Property dashboard — saving keeps the link.</div>`; return; }
  const f = B.findCode(c, inv(), listingsNow(), editId);
  const g = B.seriesFor(c, inv()).find(s => /\d/.test(B.codeKey(c)));
  if (f.listing) el.innerHTML = `<div class="bp-v dup">${esc(B.takenMessage(B.normCode(c), f.listing))}${g ? ` For a new property use <b>${esc(g.next)}</b>.` : ''}</div>`;
  else if (f.inventory) el.innerHTML = `<div class="bp-v ok">✓ <b>${esc(f.inventory.propertyCode)} exists</b> — ${esc([f.inventory.name, f.inventory.location].filter(Boolean).join(', '))}. Saving maps this listing to it and brings its photos, brochure and details. <button type="button" class="tk-link" onclick="bpPreview(${jsq(f.inventory.propertyCode)})">Preview</button></div>`;
  else if (!B.looksLikeCode(c)) el.innerHTML = g || B.seriesFor(c, inv()).length ? `<div class="bp-v warn">Add the number — the next free code is <b>${esc((g || B.seriesFor(c, inv())[0]).next)}</b>.</div>` : '<div class="bp-v warn">Codes look like <b>TNAG0002</b> — letters, then numbers.</div>';
  else {
    const sim = B.similarCodes(c, inv());
    if (sim.length) el.innerHTML = `<div class="bp-v warn"><b>Did you mean ${sim.map(p => esc(p.propertyCode)).join(' or ')}?</b> ${sim.map(p => `${esc(p.name || '')} <button type="button" class="tk-link" onclick="bpModalUse(${jsq(p.propertyCode)})">Use ${esc(p.propertyCode)}</button>`).join(' · ')} — if ${esc(B.normCode(c))} really is a new property, carry on.</div>`;
    else if (g && B.codeKey(c) !== g.next) el.innerHTML = `<div class="bp-v warn">${esc(B.normCode(c))} is not in the dashboard, but the ${esc(g.letters)} series is at ${esc(g.last)} — the next free code is <b>${esc(g.next)}</b>. <button type="button" class="tk-link" onclick="bpModalUse(${jsq(g.next)})">Use ${esc(g.next)}</button></div>`;
    else el.innerHTML = `<div class="bp-v ok">✓ ${esc(B.normCode(c))} is a new code — not in the dashboard. The listing keeps it for its brochure.</div>`;
  }
};
// The list under the box. Codes on another listing are shown but cannot be picked: one property,
// one seller, one listing.
let mmSug = [];
function modalSug(c, editId) {
  const box = $('mmCodeSug'); if (!box) return;
  const inp = $('mm_propertyCode');
  if (!c || document.activeElement !== inp) { box.classList.remove('open'); box.innerHTML = ''; mmSug = []; return; }
  const k = B.codeKey(c);
  const next = B.seriesFor(c, inv()).slice(0, 3).filter(g => g.next !== k)
    .map(g => ({ code: g.next, main: g.next, sub: `Next free in ${g.letters} · ${g.count} propert${g.count === 1 ? 'y' : 'ies'}, latest ${g.last}`, tag: 'New', kind: 'new' }));
  const have = B.codeSuggestions(c, inv(), 12).map(p => {
    const on = B.findCode(p.propertyCode, inv(), listingsNow(), editId).listing;
    return { code: p.propertyCode, main: p.propertyCode, sub: on ? `${p.name || ''} — on “${on.title || 'another listing'}”` : [p.name, p.location].filter(Boolean).join(' · '), tag: on ? 'Taken' : 'Already exists', kind: on ? 'taken' : 'have' };
  });
  mmSug = [...next, ...have];
  box.innerHTML = mmSug.map((o, i) => o.kind === 'taken'
    ? `<div class="bp-opt row taken" aria-disabled="true"><span class="bp-opt-m"><b>${esc(o.main)}</b><span>${esc(o.sub)}</span></span><em class="bp-tag ${o.kind}">${esc(o.tag)}</em></div>`
    : `<button type="button" class="bp-opt row" role="option" data-i="${i}" onmousedown="event.preventDefault()" onclick="bpModalPick(${i})"><span class="bp-opt-m"><b>${esc(o.main)}</b><span>${esc(o.sub)}</span></span><em class="bp-tag ${o.kind}">${esc(o.tag)}</em></button>`).join('');
  box.classList.toggle('open', mmSug.length > 0);
}
window.bpModalPick = i => { const o = mmSug[i]; if (o) window.bpModalUse(o.code); };
window.bpModalSugClose = () => setTimeout(() => { const box = $('mmCodeSug'); if (box) box.classList.remove('open'); }, 150);
window.bpModalUse = code => {
  const el = $('mm_propertyCode'); if (!el) return;
  el.value = code; window.bpModalCode(code);
  const box = $('mmCodeSug'); if (box) box.classList.remove('open');
  // One name for the property everywhere: an empty title takes the reference Posting already has for it.
  const t = $('mm_title'), ref = window.pgReferenceFor ? window.pgReferenceFor(code) : '';
  if (t && !t.value.trim() && ref) t.value = ref;
};
// Called by saveModal: decides what a typed Property ID means. Returns { error } or the patch.
window.bpResolveFormCode = (form, editId) => {
  const code = B.normCode(form.propertyCode);
  const x = editId ? byId(editId) : null;
  if (!code) {
    // Box emptied on a linked listing: an unlink. Its code goes too, or the background check would
    // link it straight back to the property its brochure was requested for.
    // What came with the old property (its brochure, its photos link) goes with the link.
    if (x && String(x.propertyCode || '').trim()) { const r = fromOldProperty(x, formView(form)); return { propertyCode: '', brochure: { ...r.brochure, code: '' }, patch: r.patch }; }
    return { propertyCode: '', brochure: null };
  }
  // The code it is already linked to: kept exactly as it is. Older properties have a bare number
  // for an id (not a code findCode matches).
  if (keptLink(code, editId)) return { propertyCode: x.propertyCode };
  const f = B.findCode(code, inv(), listingsNow(), editId);
  // In the dashboard and not on another listing: link it. On another listing: refused — one
  // property has one seller, one listing.
  if (f.inventory && f.listing) return { error: B.takenMessage(f.inventory.propertyCode, f.listing) };
  if (f.inventory) return { propertyCode: f.inventory.propertyCode, link: f.inventory.propertyCode };
  const unchanged = x && x.brochure && B.codeKey(code) === B.codeKey(x.brochure.code);
  if (f.listing && !unchanged) return { error: `${code} is already used by “${f.listing.title || 'another listing'}” on this board.` };
  // Not in the dashboard yet: kept as the brochure's code, not as a dashboard link. A listing that
  // was linked to another property leaves that property's brochure and photos behind.
  if (x && String(x.propertyCode || '').trim()) { const r = fromOldProperty(x, formView(form)); return { propertyCode: '', brochure: { ...r.brochure, code }, patch: r.patch }; }
  return { propertyCode: '', brochure: { code } };
};
// The edit form's own values for the fields a mapping fills (pickProperty passes none).
const formView = form => Object.fromEntries(B.FETCHED_FIELDS.filter(f => form && f in form).map(f => [f, form[f]]));
