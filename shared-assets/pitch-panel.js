// ═══════ PITCH TO MATCHING CLIENTS ═══════
// The box above a property's matching buyers: a short WhatsApp message about the property, ready to
// copy into a chat, a WhatsApp template or a broadcast — plus the best matches' numbers and a
// per-buyer "WhatsApp the pitch".
//
// Owner, 7 Dec 2026: "for every property I add, have, get — I need a 3 to 4 lines message to send to
// the matching clients … I need a copy enabled Pitch to matching clients section in each property."
// Then: "I can also regenerate or edit and save that for each property, or give instructions to
// modify the existing" (e.g. the villament: "I don't want to mention solar panel installation").
//
// The message starts as the one written from the property's details (homes-assets/pitch.js). The
// person can change it three ways — type in the box, tell the AI what to change, or write it fresh
// from the details — and Save it for the property (api/_pitch.js; everyone then sees the saved
// version, with who saved it). "Stop using the saved message" drops the saved one. Until saved,
// changes stay on this page only.
//
// PinPitch.render(el, { property, canSave, token })   an Inventory property
// PinPitch.render(el, { row })                        a Shoot-board card not in the inventory (no save)
// PinPitch.audience(el, matches)                      → "Copy the N best matches' numbers"
// PinPitch.whatsapp(el, lead, pct)                    one buyer's chat with the message
(function (root) {
  'use strict';

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let mod = null;
  const load = () => (mod = mod || import('/homes-assets/pitch.js?v=2').catch(e => { mod = null; throw e; }));
  const drafts = new Map();     // key → { text, how, instruction, note, typed, hist } — unsaved changes, this page only
  const unsaved = new Set();    // boxes holding a change that could be saved — asked about before leaving
  const states = new WeakMap(); // el → { key, auto, saved, property, facts, canSave, token }
  let lastMessage = '';
  let seq = 0;
  const BROADCAST_MIN = 70;

  // ── copying ────────────────────────────────────────────────────────────────
  function legacyCopy(text) {
    const field = Object.assign(document.createElement('textarea'), { value: text });
    field.setAttribute('readonly', '');
    field.style.cssText = 'position:fixed;inset-block-start:0;opacity:0';
    document.body.append(field);
    field.select();
    try { return document.execCommand('copy'); } finally { field.remove(); }
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch { try { return legacyCopy(text); } catch { return false; } }
  }
  const timers = new WeakMap();
  function report(box, button, message, ok) {
    const tip = box.querySelector('.pp-done');
    clearTimeout(timers.get(tip));
    box.querySelectorAll('[data-copied],[data-failed]').forEach(b => { b.removeAttribute('data-copied'); b.removeAttribute('data-failed'); });
    if (message === lastMessage) message += ' ';   // VoiceOver skips a repeat of the same words
    lastMessage = message;
    tip.textContent = '';
    if (button) button.setAttribute(ok ? 'data-copied' : 'data-failed', '');
    tip.classList.toggle('bad', !ok);
    requestAnimationFrame(() => { tip.textContent = message; });
    timers.set(tip, setTimeout(() => { if (button) { button.removeAttribute('data-copied'); button.removeAttribute('data-failed'); } tip.textContent = ''; }, 3200));
  }

  // "+91 98400 12345", "9840012345", "919840012345" → "+919840012345". Anything else as typed.
  function phoneOf(raw) {
    const d = String(raw || '').replace(/[^\d+]/g, '');
    const n = d.replace(/^\+/, '');
    if (/^[6-9]\d{9}$/.test(n)) return '+91' + n;
    if (/^91[6-9]\d{9}$/.test(n)) return '+' + n;
    if (/^0[6-9]\d{9}$/.test(n)) return '+91' + n.slice(1);
    return n.length >= 8 ? (d.startsWith('+') ? d : '+' + n) : '';
  }

  const when = t => { try { return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(t)); } catch { return ''; } };

  function shell(key) {
    return `
      <div class="pp-hdr">
        <h3 class="pp-title">Pitch to matching clients</h3>
        <span class="pp-sub">Ready for WhatsApp.</span>
      </div>
      <p class="pp-warn" hidden></p>
      <p class="pp-state" id="ppState${key}"></p>
      <label class="pp-lbl" for="ppText${key}">Message</label>
      <textarea class="pp-text" id="ppText${key}" rows="8" spellcheck="true" aria-describedby="ppState${key}"></textarea>
      <div class="pp-acts">
        <button type="button" class="pp-btn save" data-pp="save" hidden>Save for this property</button>
        <button type="button" class="pp-btn pri" data-pp="copy">Copy message</button>
        <button type="button" class="pp-btn" data-pp="line" aria-describedby="ppHint${key}">Copy as one line</button>
        <button type="button" class="pp-btn" data-pp="nums" hidden></button>
        <span class="pp-done" role="status"></span>
      </div>
      <div class="pp-change">
        <form class="pp-ask" data-pp-ask>
          <label class="pp-ask-lbl" for="ppAsk${key}">Change it</label>
          <input class="pp-ask-in" id="ppAsk${key}" name="ask" type="text" autocomplete="off" enterkeyhint="go" maxlength="400"
            placeholder="e.g. remove the solar panel line">
          <button type="submit" class="pp-btn">Rewrite</button>
        </form>
        <div class="pp-keep">
          <button type="button" class="pp-link" data-pp="undo" hidden>Undo</button>
          <button type="button" class="pp-link" data-pp="fresh" hidden>Start again from the details</button>
          <button type="button" class="pp-link" data-pp="auto" hidden>Stop using the saved message</button>
        </div>
      </div>
      <p class="pp-hint" id="ppHint${key}">“One line” is for a WhatsApp template’s {{1}} box — templates don’t allow line breaks there.<span class="pp-hint-nums"> “Best matches” are the buyers below scored 70% or more.</span></p>`;
  }

  // Everything that depends on where the text stands: the state line and which buttons show.
  function sync(el) {
    const st = states.get(el);
    if (!st) return;
    const ta = el.querySelector('.pp-text');
    const d = drafts.get(st.key);
    const base = st.saved ? st.saved.text : st.auto;
    const now = ta.value;
    const dirty = now.trim() !== String(base || '').trim();
    const q = s => el.querySelector(s);
    q('[data-pp="save"]').hidden = !(st.canSave && dirty && now.trim());
    q('[data-pp="undo"]').hidden = !dirty;
    q('[data-pp="fresh"]').hidden = !st.auto || !!st.saved || now.trim() === st.auto.trim();
    q('[data-pp="auto"]').hidden = !(st.canSave && st.saved);
    q('.pp-ask').hidden = !st.canRewrite;
    // A saved message made before the price or details changed may now be wrong: say so up top, loudly.
    const stale = !!(st.saved && st.saved.basis && st.auto && st.saved.basis.trim() !== st.auto.trim() && now.trim() !== st.auto.trim());
    const warn = q('.pp-warn');
    const warnText = [st.warn, stale ? (st.canSave
      ? 'The price or details changed after this message was saved — check it before sending, or tap “Stop using the saved message”.'
      : 'The price or details changed after this message was saved — check it before sending, or ask the office to update it.') : ''].filter(Boolean).join(' ');
    warn.hidden = !warnText;
    warn.textContent = warnText;
    q('[data-pp="copy"]').textContent = el.classList.contains('pp-stop') || stale ? 'Copy anyway' : 'Copy message';
    const s = q('.pp-state');
    let line = '';
    if (dirty) {
      // Say what was just done to the box, not where the version underneath came from.
      const by = d && d.typed ? ', then changed by hand' : '';
      line = d && d.how === 'ai' ? `Rewritten with the AI${d.instruction ? ` (“${d.instruction}”)` : ''}${by} — check it.${d.note ? ' ' + d.note : ''}`
        : d && d.how === 'regenerated' ? `Written fresh from the property’s details${by}.`
        : 'Changed here.';
      line += st.canSave ? ' Not saved yet.' : (st.property ? ' Not saved — only the office or this property’s agents can save it. You can still copy it.' : ' Only on this screen.');
    } else if (st.saved) {
      const how = st.saved.how === 'ai' ? ` (AI: “${st.saved.instruction || 'rewritten'}”)` : st.saved.how === 'regenerated' ? ' (written fresh)' : ' (edited by hand)';
      line = `Saved version — by ${st.saved.byName || st.saved.by || 'the team'}${st.saved.at ? ', ' + when(st.saved.at) : ''}${how}.`;
    } else line = st.auto ? 'Written from the property’s details.' : '';
    s.textContent = line.trim();
    if (dirty && st.canSave) unsaved.add(el); else unsaved.delete(el);
  }

  const snap = d => ({ text: d.text, how: d.how, instruction: d.instruction, note: d.note, typed: d.typed });
  function setText(el, text, how, extra) {
    const st = states.get(el), ta = el.querySelector('.pp-text');
    const d = drafts.get(st.key);
    ta.value = text;
    drafts.set(st.key, { text, how, instruction: (extra && extra.instruction) || '', note: (extra && extra.note) || '', typed: false, hist: d ? [...d.hist, snap(d)] : [] });
    sync(el);
  }

  async function call(st, body) {
    const token = st.token && await st.token();
    if (!token) throw new Error('You appear to be signed out — reload and sign in again.');
    const res = await fetch('/api/bot-test-message?op=pitch', { method: 'POST', headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    let data = {};
    try { data = await res.json(); } catch { /* not JSON */ }
    if (!res.ok || data.error) throw new Error(data.error || `The server said ${res.status} — try again.`);
    return data;
  }
  const log = (act, el) => { if (root.PinActivity && root.PinActivity.log) root.PinActivity.log('pitch:' + act, { fi: el.dataset.ppKey }); };

  function wire(el) {
    if (el.dataset.ppWired) return;
    el.dataset.ppWired = '1';
    el.addEventListener('input', e => {
      if (!e.target.matches('.pp-text')) return;
      const st = states.get(el), d = drafts.get(st.key);
      // The first keystroke after a rewrite keeps the rewrite as an Undo step of its own.
      const hist = d ? (d.typed ? d.hist : [...d.hist, snap(d)]) : [];
      drafts.set(st.key, { text: e.target.value, how: d ? d.how : 'edited', instruction: (d && d.instruction) || '', note: '', typed: true, hist });
      sync(el);
    });
    el.addEventListener('submit', async e => {
      const form = e.target.closest('[data-pp-ask]');
      if (!form) return;
      e.preventDefault();
      const st = states.get(el), input = form.querySelector('.pp-ask-in'), btn = form.querySelector('button');
      const instruction = input.value.trim();
      if (!instruction) { input.focus(); return; }
      if (form.getAttribute('aria-busy') === 'true') return;
      const ta = el.querySelector('.pp-text');
      form.setAttribute('aria-busy', 'true');
      ta.readOnly = true; ta.setAttribute('aria-busy', 'true');
      btn.textContent = 'Rewriting…';
      try {
        const out = await call(st, { action: 'rewrite', text: el.querySelector('.pp-text').value, instruction, facts: st.facts });
        setText(el, out.text, 'ai', { instruction, note: out.note || '' });
        input.value = '';
        report(el, null, st.canSave ? 'Rewritten — read it, then Save' : 'Rewritten — read it, then copy', true);
        log('rewrite', el);
      } catch (err) { report(el, btn, err.message || 'Could not rewrite it', false); }
      finally { form.removeAttribute('aria-busy'); ta.readOnly = false; ta.removeAttribute('aria-busy'); btn.textContent = 'Rewrite'; }
    });
    el.addEventListener('click', async e => {
      const b = e.target.closest('[data-pp]');
      if (!b) return;
      const st = states.get(el), ta = el.querySelector('.pp-text');
      const act = b.dataset.pp;
      if (act === 'undo') {
        // One step back at a time — typing, a rewrite, a fresh start — then to what is saved.
        const d = drafts.get(st.key), base = st.saved ? st.saved.text : st.auto;
        const last = d && d.hist.length ? d.hist[d.hist.length - 1] : null;
        if (last && last.text.trim() !== base.trim()) { ta.value = last.text; drafts.set(st.key, { ...last, hist: d.hist.slice(0, -1) }); }
        else { ta.value = base; drafts.delete(st.key); }
        sync(el); ta.focus(); return;
      }
      if (act === 'fresh') { setText(el, st.auto, 'regenerated'); ta.focus(); return; }
      if (act === 'save' || act === 'auto') {
        if (act === 'auto' && !confirm('Stop using the saved message? Everyone will see the one written from the property’s details again.')) return;
        const d = drafts.get(st.key) || {};
        b.setAttribute('aria-busy', 'true');
        try {
          const out = await call(st, act === 'save'
            ? { action: 'save', propertyId: st.property.id, text: ta.value, basis: st.auto, how: d.how || 'edited', instruction: d.instruction || '' }
            : { action: 'clear', propertyId: st.property.id });
          st.saved = out.pitch || null;
          st.property.pitch = st.saved;      // the page's own copy, until the live list catches up
          drafts.delete(st.key);
          ta.value = st.saved ? st.saved.text : st.auto;
          sync(el);
          report(el, null, act === 'save' ? 'Saved — everyone now sees this message for the property' : 'Saved message dropped — back to the one written from the details', true);
          log(act, el);
        } catch (err) { report(el, null, err.message || 'Could not save', false); }
        finally { b.removeAttribute('aria-busy'); }
        return;
      }
      let text = '', msg = '';
      if (act === 'copy') { text = ta.value.trim(); msg = 'Message copied'; }
      if (act === 'line') { text = ta.value.replace(/\s*\n+\s*/g, ' ').replace(/\s{2,}/g, ' ').trim(); msg = 'Copied as one line'; }
      if (act === 'nums') { text = el.dataset.ppNums || ''; const n = text ? text.split('\n').length : 0; msg = `${n} number${n === 1 ? '' : 's'} copied, one per line`; }
      if (!text) return;
      const ok = await copyText(text);
      report(el, b, ok ? msg : 'Could not copy — select the text and copy it by hand', ok);
      if (ok) log(act, el);
    });
  }

  /**
   * Write the pitch into `el`.
   * @param {HTMLElement} el
   * @param {{property?: object, row?: object, canSave?: boolean, token?: () => Promise<string>}} src
   */
  async function render(el, src) {
    if (!el) return;
    const my = ++seq;
    el.dataset.ppSeq = String(my);
    const p = src.property;
    const key = String((p && (p.id || p.propertyCode)) || (src.row && (src.row.key || src.row.code)) || 'x').replace(/[^\w-]/g, '');
    el.classList.add('pp');
    el.dataset.ppKey = key;
    if (!el.querySelector('.pp-text') || el.dataset.ppFor !== key) { el.innerHTML = shell(key); el.dataset.ppFor = key; delete el.dataset.ppNums; }
    wire(el);
    const ta = el.querySelector('.pp-text');
    ta.placeholder = 'Writing the message…';
    let out, facts = [];
    try {
      const m = await load();
      const L = p ? null : m.toListingOf(src.row);
      out = p ? m.pitchForProperty(p) : m.pitchFor(L);
      facts = p ? m.factsForProperty(p) : m.factsFor(L);
    } catch (e) {
      console.error('pitch failed:', e);
      if (el.dataset.ppSeq === String(my)) { ta.placeholder = ''; ta.value = ''; const w = el.querySelector('.pp-warn'); w.hidden = false; w.textContent = 'Could not write the message just now — reopen the property to try again.'; }
      return;
    }
    if (el.dataset.ppSeq !== String(my)) return;   // moved on to another property meanwhile
    const saved = p && p.pitch && p.pitch.text ? p.pitch : null;
    states.set(el, { key, auto: out.text, saved, warn: out.warn || '', property: p || null, facts, canSave: !!(p && src.canSave && src.token), canRewrite: !!src.token, token: src.token });
    const d = drafts.get(key);
    ta.value = d ? d.text : saved ? saved.text : out.text;
    ta.placeholder = '';
    el.classList.toggle('pp-stop', /sold|rented/i.test(out.warn));
    sync(el);
    showNums(el);
  }

  // A sold or rented property is never broadcast: no numbers button for it.
  function showNums(el) {
    const b = el.querySelector('[data-pp="nums"]');
    if (!b) return;
    const nums = el.dataset.ppNums ? el.dataset.ppNums.split('\n') : [];
    b.hidden = !nums.length || el.classList.contains('pp-stop');
    const hint = el.querySelector('.pp-hint-nums');
    if (hint) hint.hidden = b.hidden;
    b.textContent = nums.length === 1 ? 'Copy the best match’s number' : `Copy the ${nums.length} best matches’ numbers`;
  }

  // One buyer, one chat: WhatsApp opens with "Hi <first name>," and the message as it stands in the box.
  function whatsapp(el, lead, pct) {
    const ta = el && el.querySelector('.pp-text');
    const num = phoneOf(lead && lead.phone).replace(/^\+/, '');
    if (!ta || !num) return;
    if (el.classList.contains('pp-stop') && !confirm('This property is marked sold or rented out. Message them anyway?')) return;
    const first = String((lead && lead.name) || '').trim().split(/\s+/)[0].replace(/[^\p{L}.'-]/gu, '');
    const hi = first && first.length > 1 && !/^(mr|mrs|ms|dr)\.?$/i.test(first) ? `Hi ${first},\n\n` : 'Hi,\n\n';
    // A partial match or a long shot is not told "It matches your requirement".
    const text = pct != null && pct < BROADCAST_MIN ? ta.value.trim().replace(/\s*It matches your (preferred )?requirement\.?/i, '') : ta.value.trim();
    window.open(`https://wa.me/${num}?text=${encodeURIComponent(hi + text)}`, '_blank', 'noopener');
    log('wa', el);
  }

  // The broadcast list: strong matches and those worth a call (70%+, the engine's own bands) — a
  // partial match or a long shot is called, not broadcast to. Each number once.
  function audience(el, matches) {
    if (!el) return;
    const seen = new Set();
    const nums = (matches || []).filter(m => !m.vetoed && m.pct >= BROADCAST_MIN && m.lead && m.lead.phone).map(m => phoneOf(m.lead.phone)).filter(n => n && !seen.has(n) && seen.add(n));
    el.dataset.ppNums = nums.join('\n');
    showNums(el);
  }

  // A change that could be saved is not lost to a reload or a closed tab without asking.
  if (root.addEventListener) root.addEventListener('beforeunload', e => {
    for (const el of unsaved) if (!el.isConnected) unsaved.delete(el);
    if (unsaved.size) { e.preventDefault(); e.returnValue = ''; }
  });

  root.PinPitch = { render, audience, whatsapp, phoneOf, BROADCAST_MIN, esc };
})(typeof window !== 'undefined' ? window : globalThis);
