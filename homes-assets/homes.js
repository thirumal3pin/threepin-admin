// ═══════ Property landing pages — behaviour ═══════
// The page is complete without this file (drawn on the server); this adds the photo viewer, the
// WhatsApp enquiry, the visitor's own currency, "send to family", the map on request and the phone
// dock. No libraries, no cookies, nothing stored.

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const D = JSON.parse(($('#page-data') || {}).textContent || '{}');
const fine = matchMedia('(pointer: fine)').matches;
const track = (ev, extra) => { try { window.fbq && window.fbq('track', ev, { content_ids: [D.code], ...extra }); } catch { /* analytics never breaks the page */ } };

// ── where the visitor came from (ad tags ride along in the WhatsApp text so the team knows) ──
const qs = new URLSearchParams(location.search);
const source = (() => {
  const s = qs.get('utm_source'), c = qs.get('utm_campaign');
  if (s) return [s, c].filter(Boolean).join(' · ');
  if (qs.get('fbclid')) return 'Facebook / Instagram';
  if (qs.get('gclid')) return 'Google';
  return '';
})();
const tag = source ? `\n(Source: ${source})` : '';
const wa = text => `https://wa.me/${D.wa}?text=${encodeURIComponent(text)}`;
if (source) for (const a of $$('a[data-wa]')) {
  // encodeURIComponent, not URLSearchParams: WhatsApp shows a "+" for a space literally.
  a.href = wa((new URL(a.href).searchParams.get('text') || '') + tag);
}
for (const a of $$('a[data-wa]')) a.addEventListener('click', () => track('Contact', { method: 'whatsapp' }));
for (const a of $$('a[data-call]')) a.addEventListener('click', () => track('Contact', { method: 'call' }));

// ── the visitor's region, from their clock (no location lookup) ──
const tz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } })();
const REGION = [
  [/^Asia\/(Kolkata|Calcutta)/, 'INR', '+91'], [/^Asia\/Dubai/, 'AED', '+971'], [/^Asia\/Muscat/, 'OMR', '+968'],
  [/^Asia\/Qatar/, 'QAR', '+974'], [/^Asia\/Riyadh/, 'SAR', '+966'], [/^Asia\/Kuwait/, 'KWD', '+965'], [/^Asia\/Bahrain/, 'BHD', '+973'],
  [/^Asia\/Singapore/, 'SGD', '+65'], [/^Asia\/Kuala_Lumpur/, 'MYR', '+60'], [/^Asia\/Hong_Kong/, 'HKD', '+852'], [/^Asia\/Tokyo/, 'JPY', '+81'],
  [/^Europe\/London/, 'GBP', '+44'], [/^Europe\/Dublin/, 'EUR', '+353'], [/^Europe\/Zurich/, 'CHF', '+41'], [/^Europe\/Berlin/, 'EUR', '+49'],
  [/^Europe\/Paris/, 'EUR', '+33'], [/^Europe\/Amsterdam/, 'EUR', '+31'], [/^Europe\//, 'EUR', ''],
  [/^America\/(Toronto|Vancouver|Edmonton|Winnipeg|Halifax|Regina|St_Johns)/, 'CAD', '+1'], [/^America\//, 'USD', '+1'], [/^US\//, 'USD', '+1'],
  [/^Australia\//, 'AUD', '+61'], [/^Pacific\/Auckland/, 'NZD', '+64']
];
const region = REGION.find(([re]) => re.test(tz)) || [null, 'USD', ''];
const [, homeCurrency, homeDial] = region;
const inIndia = homeCurrency === 'INR';
const placeName = tz.split('/').pop()?.replace(/_/g, ' ') || '';
const offset = (() => { const m = -new Date().getTimezoneOffset(); const s = m >= 0 ? '+' : '-'; const a = Math.abs(m); return `GMT${s}${Math.floor(a / 60)}${a % 60 ? ':' + String(a % 60).padStart(2, '0') : ''}`; })();

// ── price in the visitor's currency (phone: under the price; wide screens: in the side card) ──
(() => {
  const P = D.price || {}, R = D.rates || {};
  const boxes = $$('[data-fx]'), shows = $$('[data-fx-show]');
  if (!boxes.length || !P.inr || !['total', 'from', 'range', 'month'].includes(P.kind) || !Object.keys(R).length) return;
  // "≈ AED 1.58M", "≈ $432K": short, and a symbol only where it can't be mistaken.
  const fmt = cur => {
    const v = P.inr * R[cur];
    let s;
    try {
      s = new Intl.NumberFormat('en', { style: 'currency', currency: cur, notation: 'compact', maximumSignificantDigits: 3,
        currencyDisplay: ['USD', 'GBP', 'EUR', 'JPY'].includes(cur) ? 'narrowSymbol' : 'code' }).format(v);
    } catch { s = `${cur} ${Math.round(v).toLocaleString('en')}`; }
    return `${P.kind === 'from' || P.kind === 'range' ? 'From ' : ''}≈ ${s}${P.kind === 'month' ? ' a month' : ''}`;
  };
  const set = cur => {
    if (!R[cur]) return;
    for (const box of boxes) { $('[data-fx-select]', box).value = cur; $('[data-fx-value]', box).textContent = fmt(cur); }
  };
  const reveal = cur => { for (const b of shows) b.hidden = true; for (const box of boxes) box.hidden = false; set(cur); };
  for (const box of boxes) $('[data-fx-select]', box).addEventListener('change', e => set(e.target.value));
  if (!inIndia && R[homeCurrency]) reveal(homeCurrency);
  else for (const b of shows) {
    b.hidden = false;
    b.addEventListener('click', () => { reveal(R.USD ? 'USD' : Object.keys(R)[0]); $('[data-fx-select]', b.previousElementSibling)?.focus(); });
  }
})();

// ── hero strip counter (phones) ──
(() => {
  const strip = $('.strip'), idx = $('[data-strip-index]'), btn = $('[data-strip-open]');
  if (!strip || !idx) return;
  // the counter opens the viewer at the photo on screen
  const sync = () => { const i = Math.round(strip.scrollLeft / Math.max(1, strip.clientWidth)); idx.textContent = String(i + 1); if (btn) btn.dataset.open = String(i); };
  if ('onscrollend' in window) strip.addEventListener('scrollend', sync);
  else { let t; strip.addEventListener('scroll', () => { clearTimeout(t); t = setTimeout(sync, 120); }, { passive: true }); }
})();

// ── photo viewer ──
(() => {
  const dlg = $('#viewer');
  if (!dlg || !D.photos) return;
  const track_ = $('[data-v-track]', dlg), figs = $$('figure', track_), num = $('[data-v-index]', dlg);
  const ask = $('[data-v-ask]', dlg), book = $('[data-v-book]', dlg);
  const askText = i => `Hello ${D.brand}, a question about photo ${i + 1} of ${figs.length} of ${D.headline}, ${D.area} (Ref ${D.code}): ${tag}`;
  const label = i => { num.textContent = String(i + 1); if (ask) ask.href = wa(askText(i)); };
  const load = i => { const img = figs[i] && $('img', figs[i]); if (img && !img.src) { img.srcset = img.dataset.srcset; img.src = img.dataset.src; } };
  const near = i => { for (const j of [i, i + 1, i - 1, i + 2]) if (j >= 0 && j < figs.length) load(j); };
  const current = () => Math.round(track_.scrollLeft / Math.max(1, track_.clientWidth));
  const go = i => { i = (i + figs.length) % figs.length; near(i); track_.scrollTo({ left: i * track_.clientWidth, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' }); };
  const sync = () => { const i = current(); label(i); near(i); };
  if ('onscrollend' in window) track_.addEventListener('scrollend', sync);
  else { let t; track_.addEventListener('scroll', () => { clearTimeout(t); t = setTimeout(sync, 120); }, { passive: true }); }
  const open = i => {
    near(i);
    dlg.showModal();
    track_.scrollTo({ left: i * track_.clientWidth, behavior: 'instant' });
    label(i);
  };
  // "Book a viewing" from a photo: close the viewer, then go to the form
  if (book) book.addEventListener('click', () => dlg.close());
  for (const b of $$('[data-open]')) b.addEventListener('click', () => open(Number(b.dataset.open) || 0));
  $('[data-v-close]', dlg).addEventListener('click', () => dlg.close());
  $('[data-v-prev]', dlg).addEventListener('click', () => go(current() - 1));
  $('[data-v-next]', dlg).addEventListener('click', () => go(current() + 1));
  dlg.addEventListener('keydown', e => {
    if (e.key === 'ArrowRight') { e.preventDefault(); go(current() + 1); }
    if (e.key === 'ArrowLeft') { e.preventDefault(); go(current() - 1); }
  });
  addEventListener('resize', () => { if (dlg.open) track_.scrollTo({ left: Number(num.textContent - 1) * track_.clientWidth, behavior: 'instant' }); });
})();

// ── enquiry → WhatsApp ──
(() => {
  const form = $('[data-form]');
  if (!form) return;
  const fields = $('[data-fields]', form), done = $('[data-done]', form), cc = $('[data-cc]', form);
  const title = $('[data-form-title]'), lede = $('[data-form-lede]'), sw = $('[data-switch]', form);
  if (homeDial) { const o = $$('option', cc).find(x => x.value === homeDial); if (o) cc.value = o.value; }
  const intentOf = () => (form.elements.intent.value || 'visit');
  // The heading and the line under it say what the visitor asked for; one link offers the other way.
  const SWITCH = { visit: ['video', 'Prefer a live video tour?'], video: ['visit', 'Prefer to visit in person?'] };
  const sync = () => {
    const i = intentOf();
    if (title && D.titles[i]) title.textContent = D.titles[i];
    if (lede && D.ledes && D.ledes[i]) lede.textContent = D.ledes[i];
    if (sw) { const s = SWITCH[i]; sw.hidden = !s; if (s) { sw.dataset.to = s[0]; sw.textContent = s[1]; } }
  };
  const pick = v => { if (D.titles[v] && !D.gone) { form.elements.intent.value = v; sync(); } };
  if (sw) sw.addEventListener('click', () => { pick(sw.dataset.to); $('#f-name').focus({ preventScroll: true }); });
  // From abroad, a live video tour is the likelier first step.
  if (!inIndia && !D.gone) {
    pick('video');
    // …and the phone's one button says so.
    const b = $('[data-dock-book]'); if (b) b.textContent = 'Book a video tour';
  }
  sync();

  // Buttons elsewhere ("Book a viewing", "Get the brochure") pick the matching option on the way
  // (a visitor abroad keeps the video tour unless they choose otherwise in the form).
  for (const a of $$('a[data-intent]')) a.addEventListener('click', () => {
    if (a.dataset.intent !== 'visit' || inIndia) pick(a.dataset.intent);
    if (!done.hidden) return;
    if (fine) setTimeout(() => $('#f-name').focus({ preventScroll: true }), 450);
  });

  form.addEventListener('submit', e => {
    e.preventDefault();
    const name = form.elements.name.value.trim(), phone = form.elements.phone.value.trim();
    const digits = phone.replace(/\D/g, '');
    const bad = [!name || name.length < 2 ? form.elements.name : null, digits.length < 6 || digits.length > 14 ? form.elements.phone : null].filter(Boolean);
    for (const el of [form.elements.name, form.elements.phone]) {
      const err = $(`#${el.dataset.error}`);
      el.setAttribute('aria-invalid', bad.includes(el) ? 'true' : 'false');
      if (bad.includes(el)) el.setAttribute('aria-describedby', err.id); else el.removeAttribute('aria-describedby');
    }
    if (bad.length) { bad[0].focus(); return; }
    const intent = intentOf();
    const what = `${D.headline}, ${D.area} (Ref ${D.code})`;
    const abroad = !inIndia && placeName ? ` I'm in ${placeName} (${offset}).` : '';
    const line = {
      visit: `I'd like to arrange a ${D.visit} of ${what}. When can I come?`,
      video: `I'd like a live video tour of ${what}.${abroad}`,
      brochure: `Please send me the brochure for ${what}.`,
      call: `Please call me about ${what}.${abroad}`,
      similar: `I saw ${what}, which is no longer available. Please send me similar ${D.category === 'residential' ? 'homes' : 'properties'}.${abroad}`
    }[intent];
    const text = `Hello ${D.brand}, I'm ${name}. ${line}\nMy number: ${cc.value} ${digits}\n${D.url}${tag}`;
    const link = wa(text);
    const a = Object.assign(document.createElement('a'), { href: link, target: '_blank', rel: 'noopener' });
    document.body.append(a); a.click(); a.remove();
    track('Lead', { intent });
    // the fields give way to a confirmation, in view
    fields.hidden = true; done.hidden = false;
    $('[data-done-wa]', done).href = link;
    const b = $('[data-brochure]', done); if (b) b.hidden = intent !== 'brochure';
    done.focus({ preventScroll: true });
    done.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  });
  $('[data-edit]', done).addEventListener('click', () => { done.hidden = true; fields.hidden = false; form.elements.name.focus(); });
  // Clear an error as soon as the field is corrected.
  form.addEventListener('input', e => { if (e.target.getAttribute('aria-invalid') === 'true') { e.target.setAttribute('aria-invalid', 'false'); e.target.removeAttribute('aria-describedby'); } });
})();

// ── send to family ──
for (const b of $$('[data-share]')) b.addEventListener('click', async () => {
  const text = `${D.headline}, ${D.area} — have a look:`;
  if (navigator.share) { try { await navigator.share({ title: `${D.headline} · ${D.area}`, text, url: D.url }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  open(`https://wa.me/?text=${encodeURIComponent(`${text} ${D.url}`)}`, '_blank', 'noopener');
});

// ── map, only when asked for (saves data and keeps Google off the page until then) ──
for (const b of $$('[data-map-load]')) b.addEventListener('click', () => {
  const box = b.closest('[data-map]');
  const f = Object.assign(document.createElement('iframe'), {
    src: `https://maps.google.com/maps?q=${encodeURIComponent(box.dataset.map)}&z=14&output=embed`,
    title: `Map of ${D.area}`, loading: 'lazy', referrerPolicy: 'no-referrer-when-downgrade'
  });
  // The note stays, under the map (owner, 7 Dec): the pin is the area, not the house.
  const note = box.querySelector('p');
  box.replaceChildren(f, ...(note ? [note] : []));
});

// ── search: drop empty boxes so the link on threepin.in stays clean ──
for (const f of $$('[data-search]')) f.addEventListener('submit', () => { for (const i of $$('input', f)) if (!i.value.trim()) i.disabled = true; setTimeout(() => $$('input', f).forEach(i => { i.disabled = false; }), 0); });

// ── phones: the dock is there from the start and steps aside while the form is on screen; the
// header slides away while reading down and returns on the way up. Measured once a frame on scroll.
(() => {
  const dock = $('[data-dock]'), top = $('[data-top]'), form = $('#enquire');
  const wide = matchMedia('(min-width: 64rem)');
  let queued = false, lastY = scrollY;
  const sync = () => {
    queued = false;
    const y = scrollY;
    if (dock) {
      const f = form && form.getBoundingClientRect();
      // Out of the way as soon as any of the form is on screen: its own button is the one to press.
      dock.classList.toggle('off', !!f && f.top < innerHeight && f.bottom > 0);
    }
    if (top && !wide.matches) {
      if (y < 80 || y < lastY - 6) top.classList.toggle('away', false);
      else if (y > lastY + 6) top.classList.toggle('away', true);
    }
    if (Math.abs(y - lastY) > 6) lastY = y;
  };
  addEventListener('scroll', () => { if (!queued) { queued = true; requestAnimationFrame(sync); } }, { passive: true });
  addEventListener('resize', sync);
  sync();
})();

// ── photos: if Google's image server refuses one, fall back to Drive's own thumbnail ──
(() => {
  const fallback = img => {
    if (img.dataset.fell || !img.dataset.id) return;
    img.dataset.fell = '1';
    img.removeAttribute('srcset');
    img.src = `https://drive.google.com/thumbnail?id=${img.dataset.id}&sz=w${img.closest('#viewer') ? 2000 : 1600}`;
  };
  document.addEventListener('error', e => { if (e.target.tagName === 'IMG') fallback(e.target); }, true);
  for (const img of $$('img[data-id]')) if (img.complete && img.getAttribute('src') && !img.naturalWidth) fallback(img);
})();
