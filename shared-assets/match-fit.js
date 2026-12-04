// ═══════════════════════════════════════════════════════════════════════════
// MATCH FIT — how a property fits a client, category by category
// ═══════════════════════════════════════════════════════════════════════════
//
// Owner, 4 Dec 2026: "in the matching it should say why it matches on each category — budget (%),
// area (%) etc — red where it deviates most, then yellow and green, so I can see what is missing for
// this property for this client". The engine already scores every category on its own (PinMatch
// score → breakdown: s from 0 to 1, a veto, or not known); this turns that into the same rows on
// every screen — the lead page and the property page (match-panel.js) and the Match page
// (match-assets/match.js) — so a category is never coloured two ways in two places.
//
//   PinFit.categories(match)  → [{ key, label, pct, state, why, quote, ask }]
//       state: good (fits, 75%+) · part (partly, 40–74%) · gap (under 40%) · out (rules it out)
//              · unknown (not on record — the row says what to ask)
//   PinFit.chips(match)       → HTML: one chip per category that matters, worst first
//   PinFit.table(match)       → HTML: every category with its bar, %, state and reason
//
// Colour is never the only signal (WCAG 1.4.1): every chip and row also carries ✓ / ~ / ✕ / ? and a
// word for screen readers. Styles: shared-assets/match-fit.css.

(function (root) {
  'use strict';

  const esc = s => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  // The six things every requirement has, always in this order so a column of cards reads down.
  const CORE = ['deal', 'budget', 'locality', 'type', 'bhk', 'size'];
  // The words a person uses for them.
  const NAME = {
    deal: 'Rent / buy', budget: 'Budget', locality: 'Area', type: 'Type', bhk: 'Bedrooms', size: 'Size',
    possession: 'Possession', specs: 'Must-haves', turned_down: 'Like one they refused', taste: 'Like one they liked',
    vastu: 'Vastu', approval: 'Approval', facing: 'Facing', saleType: 'New / resale', floor: 'Floor',
    roadWidth: 'Road', builder: 'Builder', loan: 'Loan', age: 'Age', lifestyle: 'Their wishes'
  };
  const STATE = {
    good: { mark: '✓', word: 'Fits' },
    part: { mark: '~', word: 'Partly' },
    gap: { mark: '✕', word: 'Gap' },
    out: { mark: '✕', word: 'Rules it out' },
    unknown: { mark: '?', word: 'Not known' }
  };
  const RANK = { out: 0, gap: 1, part: 2, unknown: 3, good: 4 };
  const stateOf = s => (s >= 0.75 ? 'good' : s >= 0.4 ? 'part' : 'gap');
  // Who can answer a "not known": the client (their budget, the size they need…) or the owner (the
  // handover date, an approval, a lift). It is what tells an agent whom to call — and why a property
  // card showing 2,050 sqft can still say "? Size": it is the CLIENT's need that is missing.
  const OWNER_ASK = /owner|builder|bank|approval|record the property|approach road|faces|check this one/i;
  const CLIENT_ASK = /\btheir\b|\bthey\b|how many bedrooms|flat, villa|which areas|renting or buying/i;
  const whoOf = ask => (!ask ? '' : OWNER_ASK.test(ask) ? 'owner' : CLIENT_ASK.test(ask) ? 'client' : '');

  function categories(m) {
    if (!m) return [];
    const bd = Array.isArray(m.breakdown) ? m.breakdown : [];
    const vetoed = new Set((m.vetoes || []).map(v => v.key));
    const out = [];
    const seen = new Set();
    for (const b of bd) {
      if (!b || !b.key || seen.has(b.key)) continue;
      seen.add(b.key);
      const s = typeof b.s === 'number' ? Math.max(0, Math.min(1, b.s)) : null;
      // Over budget is never green, however the score treats a small stretch: up to 15% over is
      // yellow, more is red (owner: "more deviation red, next yellow").
      const over = b.key === 'budget' && b.over > 0.005 ? b.over : 0;
      let state = b.veto || vetoed.has(b.key) ? 'out' : b.unknown ? 'unknown' : s == null ? 'unknown'
        : over ? (over <= 0.15 ? 'part' : 'gap') : stateOf(s);
      // Must-haves with any of them not on record are not a full tick: some are still to confirm.
      const open = (m.unknown || []).filter(u => String(u.key || '').startsWith(b.key + ':'));
      if (state === 'good' && open.length) state = 'part';
      const unk = state === 'unknown' ? (m.unknown || []).find(u => u.key === b.key) : null;
      const neg = (m.against || []).find(a => a.key === b.key);
      const veto = (m.vetoes || []).find(v => v.key === b.key);
      out.push({
        key: b.key, label: NAME[b.key] || b.label || b.key, core: CORE.includes(b.key), over,
        pct: state === 'unknown' ? null : Math.round((s == null ? 0 : s) * 100),
        state, why: (veto && veto.why) || b.why || (unk && unk.why) || '',
        quote: (neg && neg.quote) || b.quote || '',
        ask: unk && unk.ask ? unk.ask : open.length ? open.map(u => u.ask).filter(Boolean).slice(0, 2).join('; ') : '',
        who: state === 'unknown' ? whoOf(unk && unk.ask) : ''
      });
    }
    // Their own objections ("too old", "noisy road") are not categories of the table, but they cost
    // points and they are what the client will say on the call.
    for (const a of m.against || []) {
      if (!a || seen.has(a.key) || !(a.quote || a.lost)) continue;
      seen.add(a.key);
      const veto = (m.vetoes || []).find(v => v.key === a.key);
      out.push({ key: a.key, label: a.label || 'Their objection', core: false, pct: 0, state: veto ? 'out' : 'gap', why: (veto && veto.why) || a.why || '', quote: a.quote || '', ask: '', objection: true });
    }
    // Anything else that rules it out (sold out, an objection with no points left).
    for (const v of m.vetoes || []) {
      if (!v || seen.has(v.key)) continue;
      seen.add(v.key);
      out.push({ key: v.key, label: NAME[v.key] || v.label || 'Ruled out', core: false, pct: 0, state: 'out', why: v.why || '', quote: '', ask: '' });
    }
    // What is missing first (owner: "see what aspect is missing"): ruled out, gaps, partly, not
    // known, then what fits — each group in the usual order (budget, area, type…).
    const at = k => { const i = CORE.indexOf(k); return i < 0 ? 99 : i; };
    return out.sort((x, y) => (RANK[x.state] - RANK[y.state]) || (at(x.key) - at(y.key)));
  }

  const pctText = c => (c.state === 'unknown' ? (c.who ? 'ask ' + c.who : 'not known') : c.over ? Math.max(1, Math.round(c.over * 100)) + '% over' : c.pct + '%');

  // The chips: the core six (those this client has — no bedrooms for a shop), then any other
  // category that fits less than fully, then the extras that fit. At most `max`; the rest are in the
  // table.
  function chips(m, opts) {
    const o = opts || {};
    // Rent / buy is a filter: when it fits it says nothing, so it is only shown when it does not.
    // `skip`: categories said once above the list instead (the lead page: "Budget not known" on every card).
    const skip = o.skip || null;
    const all = categories(m).filter(c => !(c.key === 'deal' && c.state === 'good') && !(skip && skip.has(c.key)));
    if (!all.length) return '';
    const list = all.slice(0, o.max || 9);
    const more = all.length - list.length;
    return `<ul class="pf-chips" aria-label="How it fits, by category">${list.map(c => {
      const st = STATE[c.state];
      const tip = [c.why, c.quote && '“' + c.quote + '”', c.ask].filter(Boolean).join(' — ');
      // A button: a tap opens the reasons at this category (a phone has no hover for the title).
      return `<li><button type="button" class="pf-chip" data-s="${c.state}" data-pf-k="${esc(c.key)}"${tip ? ` title="${esc(tip)}"` : ''}><span class="pf-m" aria-hidden="true">${st.mark}</span>`
        + `<span class="pf-l">${esc(c.label)}</span>${c.state === 'unknown' ? ' ·' : ''} <b class="pf-p">${esc(pctText(c))}</b><span class="pf-sr"> — ${esc(st.word)}. Show why</span></button></li>`;
    }).join('')}${more > 0 ? `<li><button type="button" class="pf-chip pf-more" data-pf-k="">+${more} more</button></li>` : ''}</ul>`;
  }

  // The table: every category, its bar, its % and why — worst-fitting extras first after the core.
  function table(m) {
    const all = categories(m);
    if (!all.length) return '';
    return `<ul class="pf-table" aria-label="Fit by category">${all.map(c => {
      const st = STATE[c.state];
      const fill = c.state === 'unknown' ? 0 : c.pct;
      const why = c.why ? esc(c.why) : '';
      const quote = c.quote && !String(c.why || '').includes(c.quote) ? ` <q>${esc(c.quote)}</q>` : '';
      const ask = c.ask ? ` <b class="pf-ask">${esc(c.ask)}</b>` : '';
      return `<li class="pf-row" data-s="${c.state}" data-pf-k="${esc(c.key)}">
        <div class="pf-h"><span class="pf-m" aria-hidden="true">${st.mark}</span><b class="pf-l">${esc(c.label)}</b>`
        + `<span class="pf-st">${esc(st.word)}</span><b class="pf-p">${esc(pctText(c))}</b></div>
        <div class="pf-bar" aria-hidden="true"><i style="inline-size:${fill}%"></i></div>
        ${why || quote || ask ? `<p class="pf-why">${why}${quote}${ask}</p>` : ''}
      </li>`;
    }).join('')}</ul>`;
  }

  // The reasons' open / close bar (owner, 4 Dec 2026: the small grey "Why" line was not seen as
  // something to tap). One full-width bar with an arrow, the same on every screen; its words say what a
  // tap does ("Show why" / "Hide why"), and a second "Hide why" at the foot of the reasons closes them
  // without scrolling back up. Used inside <details class="pf-fold">.
  const CHEV = '<svg class="pf-chev" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  function summary(m) {
    const n = categories(m).length;
    return `<summary class="pf-tg"><span class="pf-tg-l"><span class="pf-tg-o">Show why</span><span class="pf-tg-c">Hide why</span>`
      + `<span class="pf-tg-n"> — ${n ? n + ' categor' + (n === 1 ? 'y' : 'ies') + ', one by one' : 'category by category'}</span></span>${CHEV}</summary>`;
  }
  const hide = () => `<button type="button" class="pf-hide">${CHEV}Hide why</button>`;

  // A chip tapped: open this match's reasons and bring that category's row into view. One listener for
  // the whole page; it finds the reasons inside the same card (lead page, property page or Match page).
  function onTap(ev) {
    const shut = ev.target && ev.target.closest && ev.target.closest('button.pf-hide');
    if (shut) {
      const d = shut.closest('details');
      if (!d) return;
      d.open = false;
      const s = d.querySelector(':scope > summary');
      if (s) { s.focus({ preventScroll: true }); s.scrollIntoView({ block: 'nearest' }); }
      return;
    }
    const chip = ev.target && ev.target.closest && ev.target.closest('button.pf-chip');
    if (!chip) return;
    const card = chip.closest('.pm-row, .mt-card');
    if (!card) return;
    const d = card.querySelector('details.pm-fold, details.mt-more');
    if (d && !d.open) d.open = true;
    const k = chip.getAttribute('data-pf-k');
    const rowEl = (k && card.querySelector('.pf-row[data-pf-k="' + (root.CSS && CSS.escape ? CSS.escape(k) : k) + '"]')) || card.querySelector('.pf-table');
    if (!rowEl) return;
    const still = root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches;
    rowEl.scrollIntoView({ block: 'nearest', behavior: still ? 'auto' : 'smooth' });
    rowEl.classList.remove('pf-hit'); void rowEl.offsetWidth; rowEl.classList.add('pf-hit');
  }
  if (root.document && !root.__pinFitWired) { root.__pinFitWired = true; root.document.addEventListener('click', onTap); }

  root.PinFit = { categories, chips, table, summary, hide, NAME, CORE };
  if (typeof module === 'object' && module && module.exports) module.exports = root.PinFit;
})(typeof globalThis !== 'undefined' ? globalThis : this);
