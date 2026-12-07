// ═══════ Property landing pages — /p/<CODE> ═══════
// A public, ad-ready page for any property in the Inventory sheet (owner, 6 Dec 2026): details
// and photos, "book a visit / brochure / call back" that opens WhatsApp with the message already
// written (to +91 90808 95163), a search that continues on www.threepin.in, and similar listings.
//
// Plug-and-play: everything lives in this file, homes-assets/ and the one `op=home` line in
// api/public-config.js (+ the /p/:code rewrite in vercel.json). HOMES_OFF=1 in Vercel turns every
// page into a redirect to www.threepin.in.
//
// Cost: no Firestore at all. The sheet (and its "Photo rooms" tab — api/_photo-rooms.js) is read with the service account the inventory sync
// already uses (one Sheets call, kept 5 minutes per server instance), photos are listed from the
// property's link-shared Drive folder (Drive's public folder view, kept 30 minutes) and served by
// Google's image CDN (lh3) in the size each screen needs. Pages are cached at Vercel's edge.
//
// The page is drawn here, on the server, so the first photo starts loading with the HTML and a
// shared link shows its photo, title and price in WhatsApp / Facebook previews.

import { getSheetsToken, readInventoryRows } from './_inventory-shared.js';
import { waitUntil } from '@vercel/functions';
import { readRooms, labelOnce } from './_photo-rooms.js';
import { rowObject, toListing, similar, inr, grouped } from '../homes-assets/model.js';

// ── Site settings. Empty values are simply not shown (`?placeholders=1` marks where they go). ──
export const SITE = {
  brand: '3 PIN REALTY',
  brandShort: '3 PIN Realty',
  city: 'Chennai',
  whatsapp: '919080895163',            // owner, 6 Dec 2026
  phoneDisplay: '+91 90808 95163',
  advisor: 'Swaminathan',
  advisorRole: 'CEO, 3 PIN Realty',
  advisorPhoto: '',                     // PLACEHOLDER — a square photo URL
  reraNo: '',                           // PLACEHOLDER — TN RERA agent registration number
  googleRating: '',                     // PLACEHOLDER — e.g. '4.9'
  googleReviews: '',                    // PLACEHOLDER — e.g. '120'
  googleReviewsUrl: '',                 // PLACEHOLDER — link to the Google reviews
  officeAddress: '',                    // PLACEHOLDER — one line
  metaPixelId: '',                      // PLACEHOLDER — Meta Pixel ID; events: ViewContent, Contact, Lead
  searchUrl: 'https://www.threepin.in/listings',
  siteUrl: 'https://www.threepin.in',
  index: false                          // true once pages move to www.threepin.in (now on the admin domain)
};

const SHEET_TTL = 5 * 60e3, FOLDER_TTL = 30 * 60e3, RATES_TTL = 12 * 3600e3;
const cache = { rows: null, rowsAt: 0, rooms: new Map(), folders: new Map(), rates: null, ratesAt: 0 };

// ── data ──────────────────────────────────────────────────────────────────────
let rowsLoader = null;   // the dev server swaps this for a fixture
let roomsLoader = null;  // …and this, for the photo labels (fileId → room)
export function setRowsLoader(fn, rooms = null) { rowsLoader = fn; roomsLoader = rooms; cache.rows = null; cache.folders.clear(); }

async function loadRows() {
  if (cache.rows && Date.now() - cache.rowsAt < SHEET_TTL) return cache.rows;
  let rows;
  if (rowsLoader) { rows = await rowsLoader(); cache.rooms = roomsLoader ? await roomsLoader() : new Map(); }
  else {
    const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON not configured');
    const token = await getSheetsToken(JSON.parse(raw));
    // The photo labels come with the rows; without them the page still works, sorted by file name.
    [rows, cache.rooms] = await Promise.all([readInventoryRows(token), readRooms(token).catch(() => cache.rooms)]);
  }
  cache.rows = rows; cache.rowsAt = Date.now();
  return rows;
}

export async function listings() {
  const rows = await loadRows();
  const headers = rows[0] || [];
  return rows.slice(1).map(r => toListing(rowObject(headers, r))).filter(l => l.code);
}

const IMG = /\.(jpe?g|png|webp|heic|heif|avif)$/i;
const base = n => n.replace(/\.[a-z0-9]{2,5}$/i, '');
const naturally = (a, b) => base(a.name).localeCompare(base(b.name), 'en', { numeric: true, sensitivity: 'base' });
// Shots that are usually pages of text or drawings, never a good first photo.
const NOT_COVER = /detail|info|price|cost|brochure|spec|amenit|plan|layout|page|screenshot|whatsapp image|map|location|elevation drawing|document|table/i;

// Owner, 7 Dec 2026: the exterior, the hall and the dining room are the first photos — for every
// property, new ones too. A photo named for its room ("Front view", "04-Hall", "Open Living") is
// placed by its name; one named IMG_2322 or "WhatsApp Image …" by what the AI saw in it (the sheet's
// "Photo rooms" tab, filled once per property by api/_photo-rooms.js; the team can correct it there).
// Anything else keeps its folder order after them; brochure text pages go last.
const ROOMS = [
  /\b(exterior|elevation|front( view| side)?|fa[cç]ade|outside|outer|building|aerial|drone|gate|entrance|frontage)\b/,
  /\b(hall|living|lounge|drawing room|family room)\b/,
  /\b(dining)\b/
];
export function roomRank(name) {
  const n = base(String(name || '')).toLowerCase().replace(/[_\-.]+/g, ' ');
  if (/drawing (plan|sheet)|elevation drawing/.test(n)) return ROOMS.length;
  const i = ROOMS.findIndex(re => re.test(n));
  return i < 0 ? ROOMS.length : i;
}

// Photos in the order the page shows them, floor plans apart. The first is, in order: the one the
// sheet's Cover_Photo column names (its number in the folder, 1 = first, or part of its file name), a
// file named "cover" or "hero", a named exterior / hall / dining shot, else the first that isn't a page
// of text. `chosen`: someone named it, so similar-listing cards may show it (a guess can be a bathroom).
const LAST = 9;
// A name that says some other room ("Bedroom 2", "kitchen") is believed over the AI too.
const OTHER_ROOM = /bed ?room|master|kitchen|bath|toilet|wash|balcony|terrace|pooja|puja|store|utility|parking|lift|gym|pool|garden|study/;
const named = e => roomRank(e.name) < ROOMS.length || OTHER_ROOM.test(base(e.name).toLowerCase().replace(/[_\-.]+/g, ' '));
function rankOf(e, rooms) {
  const byName = roomRank(e.name);
  if (byName < ROOMS.length) return byName;
  if (OTHER_ROOM.test(base(e.name).toLowerCase().replace(/[_\-.]+/g, ' '))) return ROOMS.length;
  const r = rooms.get(e.id);
  return r === 'exterior' ? 0 : r === 'hall' ? 1 : r === 'dining' ? 2 : r === 'document' ? LAST : ROOMS.length;
}
export function orderPhotos(images, hint = '', rooms = new Map()) {
  const named = [...images].sort(naturally);
  // When a folder has both raw and "Edited" shots, show only the edited ones.
  const edited = named.filter(e => /edit/i.test(e.name));
  const pool = edited.length >= 3 ? edited : named;
  const plans = pool.filter(e => rooms.get(e.id) === 'floor_plan' || /floor[\s_-]*plan|layout|site[\s_-]*plan|(^|[\s_-])plan([\s_.-]|$)/i.test(e.name));   // "FLOOR_PLAN Ground Level" too
  // The cover hint counts photos in plain name order, as the folder shows them.
  const plain = pool.filter(e => !plans.includes(e));
  const h = String(hint || '').trim().toLowerCase();
  let pick = /^\d{1,3}$/.test(h) ? plain[Number(h) - 1] : h ? plain.find(e => e.name.toLowerCase().includes(h)) : null;
  if (!pick) pick = plain.find(e => /cover|hero/i.test(e.name));
  let photos = plain.map((e, i) => ({ e, i, r: rankOf(e, rooms) })).sort((a, b) => a.r - b.r || a.i - b.i).map(x => x.e);
  const chosen = !!pick || (photos.length > 0 && rankOf(photos[0], rooms) < ROOMS.length);
  if (!pick && !chosen) pick = photos.find(e => !NOT_COVER.test(e.name) && rankOf(e, rooms) !== LAST);
  if (pick) photos = [pick, ...photos.filter(e => e !== pick)];
  return { photos, plans, chosen };
}

// Drive's public folder view lists a link-shared folder without signing in. Entries carry the
// file id, its name and a type word (folders link to /drive/folders/).
async function fetchFolder(id) {
  const res = await fetch(`https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(4000) });
  if (!res.ok) return [];
  const html = await res.text();
  const out = [];
  for (const chunk of html.split('class="flip-entry"').slice(1)) {
    const fid = (chunk.match(/id="entry-([\w-]+)"/) || [])[1];
    const name = ((chunk.match(/flip-entry-title">([^<]*)</) || [])[1] || '').replace(/&amp;/g, '&').replace(/&#39;/g, "'").trim();
    if (!fid) continue;
    const folder = /\/drive\/folders\//.test(chunk);
    const alt = (chunk.match(/alt="([^"]*)"/) || [])[1] || '';
    out.push({ id: fid, name, folder, image: !folder && (IMG.test(name) || /image/i.test(alt)), pdf: /\.pdf$/i.test(name) || /^pdf$/i.test(alt) });
  }
  return out;
}

// A folder's files; with no photos at the top, one level down, preferring an "edited / final / web" folder.
export async function folderEntries(id) {
  try {
    let entries = await fetchFolder(id);
    if (!entries.some(e => e.image)) {
      const subs = entries.filter(e => e.folder).sort((a, b) => (/edit|final|web|select|best/i.test(b.name) ? 1 : 0) - (/edit|final|web|select|best/i.test(a.name) ? 1 : 0));
      for (const s of subs.slice(0, 3)) { const inner = await fetchFolder(s.id); if (inner.some(e => e.image)) { entries = entries.concat(inner); break; } }
    }
    return entries;
  } catch { return []; }
}

// Photos (in orderPhotos' order, floor plans apart), plus a brochure PDF if the folder holds one.
export async function folderMedia(id, hint = '') {
  if (!id) return { photos: [], plans: [], pdf: '', chosen: false };
  const key = `${id}|${hint}`;
  const hit = cache.folders.get(key);
  if (hit && Date.now() - hit.at < FOLDER_TTL) return hit.v;
  const entries = await folderEntries(id);
  const images = entries.filter(e => e.image);
  const { photos, plans, chosen } = orderPhotos(images, hint, cache.rooms);
  // Photos the AI hasn't seen and whose name says no room: labelled once, after the page goes out.
  const todo = images.filter(e => !cache.rooms.has(e.id) && !named(e)).map(e => ({ id: e.id, name: e.name }));
  const pdf = (entries.find(e => e.pdf && /brochure/i.test(e.name)) || {}).id || '';
  const v = { photos: photos.slice(0, 60).map(e => e.id), plans: plans.slice(0, 6).map(e => e.id), pdf, chosen, todo };
  cache.folders.set(key, { at: Date.now(), v });
  return v;
}

// Indicative rates for showing a price in a visitor's own currency (open.er-api.com, no key).
const CURRENCIES = ['USD', 'AED', 'GBP', 'EUR', 'SGD', 'CAD', 'AUD', 'SAR', 'QAR', 'KWD', 'OMR', 'BHD', 'MYR', 'CHF', 'NZD', 'HKD', 'JPY'];
async function rates() {
  if (cache.rates && Date.now() - cache.ratesAt < RATES_TTL) return cache.rates;
  try {
    const r = await fetch('https://open.er-api.com/v6/latest/INR', { signal: AbortSignal.timeout(1500) });
    const j = await r.json();
    if (j && j.rates) {
      cache.rates = Object.fromEntries(CURRENCIES.filter(c => j.rates[c]).map(c => [c, j.rates[c]]));
      cache.ratesAt = Date.now();
    }
  } catch { /* the page simply shows rupees */ }
  return cache.rates || {};
}

// ── helpers ───────────────────────────────────────────────────────────────────
const esc = v => String(v ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
const img = (id, w, h) => `https://lh3.googleusercontent.com/d/${id}=w${w}${h ? `-h${h}-c` : ''}-rw`;
const srcset = (id, widths = [480, 800, 1200, 1600, 2000]) => widths.map(w => `${img(id, w)} ${w}w`).join(', ');
const waLink = text => `https://wa.me/${SITE.whatsapp}?text=${encodeURIComponent(text)}`;

const ICON = {
  wa: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2c-1.5 0-3-.4-4.3-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2c0 1.3.9 2.5 1 2.7.1.2 1.8 2.8 4.4 3.9 1.6.7 2.3.8 3.1.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.3-.2-.5-.3Z"/></svg>',
  call: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" d="M5 4h3l2 5-2.5 1.5a11 11 0 0 0 6 6L15 14l5 2v3a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2Z"/></svg>',
  pin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.6" d="M12 21s-7-6.1-7-11.5A7 7 0 0 1 19 9.5C19 14.9 12 21 12 21Z"/><circle cx="12" cy="9.5" r="2.5" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>',
  grid: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.6" d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/></svg>',
  share: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" d="M12 3v12M7.5 7.5 12 3l4.5 4.5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6"/></svg>',
  doc: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" d="M7 3h7l5 5v13H7z"/><path fill="none" stroke="currentColor" stroke-width="1.6" d="M14 3v5h5M10 13h6M10 17h6"/></svg>',
  arrow: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" d="M5 12h14M13 6l6 6-6 6"/></svg>',
  prev: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M15 5l-7 7 7 7"/></svg>',
  next: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7"/></svg>',
  close: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" d="M6 6l12 12M18 6 6 18"/></svg>',
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M8 5.5v13l11-6.5z"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
  star: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/></svg>'
};

// One label per action, everywhere on the page; the words change with the kind of listing.
function copyFor(L) {
  const res = L.category === 'residential';
  const book = res ? 'Book a viewing' : 'Book a site visit';
  return {
    book, visitWord: res ? 'viewing' : 'site visit',
    titles: { visit: book, video: 'Book a live video tour', brochure: 'Get the brochure', call: 'Ask for a call back', similar: 'Tell us what you’re looking for' },
    priceLabel: L.deal === 'rent' ? (L.category === 'commercial' ? 'Lease rent' : 'Monthly rent') : 'Asking price',
    things: res ? 'homes' : 'properties', it: res ? 'the home' : 'the property',
    amenities: res ? 'Amenities' : 'Features'
  };
}
// Keep "3 BHK", "₹4 crore" and "1,920 sq ft" on one line.
const nb = s => esc(s).replace(/(\d) (?=(?:BHK|sq|crore|lakh|grounds?|acres?|cents?|m|km|a month)\b)/g, '$1&nbsp;').replace(/\bsq ft\b/g, 'sq&nbsp;ft');

// ── the page ──────────────────────────────────────────────────────────────────
export function renderPage(L, media, more, fx, { origin, placeholders = false } = {}) {
  const C = copyFor(L);
  const url = `${origin}/p/${encodeURIComponent(L.code)}`;
  const photos = media.photos;
  const cover = photos[0];
  const gone = L.status.state === 'sold' || L.status.state === 'rented';
  const brochure = L.brochure || (media.pdf ? `https://drive.google.com/file/d/${media.pdf}/view` : '');
  const what = `${L.headline}, ${L.area} (Ref ${L.code})`;
  const quickText = `Hello ${SITE.brandShort}, I'm interested in ${what}. ${url}`;
  const title = `${L.headline} · ${L.area} · ${L.price.headline} | ${SITE.brandShort}`;
  const desc = L.overview || `${L.typeLabel} ${L.kindWord.toLowerCase()} in ${L.area}. ${L.price.headline}.`;
  const ph = (label, html) => html || (placeholders ? `<span class="ph" title="Placeholder">${esc(label)}</span>` : '');
  const tel = SITE.phoneDisplay.replace(/\s/g, '');
  const waA = (text, cls, inner) => `<a class="${cls}" href="${esc(waLink(text))}" data-wa target="_blank" rel="noopener">${inner}</a>`;
  const bookLabel = gone ? 'Find me something similar' : C.book;

  const data = {
    code: L.code, headline: L.headline, area: L.area, url, wa: SITE.whatsapp, phone: SITE.phoneDisplay, brand: SITE.brandShort,
    deal: L.deal, category: L.category, visit: C.visitWord, titles: C.titles, gone, brochure, photos: photos.length,
    price: { inr: L.price.inr, kind: L.price.kind, deal: L.deal }, rates: fx, pixel: SITE.metaPixelId || ''
  };

  const jsonld = {
    '@context': 'https://schema.org', '@type': 'RealEstateListing', name: `${L.headline}, ${L.area}`, url, description: desc,
    image: photos.slice(0, 6).map(id => img(id, 1600)),
    ...(L.price.inr && !L.price.onRequest ? { offers: { '@type': 'Offer', price: L.price.inr, priceCurrency: 'INR', availability: gone ? 'https://schema.org/SoldOut' : 'https://schema.org/InStock' } } : {}),
    address: { '@type': 'PostalAddress', addressLocality: L.area, addressRegion: 'Tamil Nadu', addressCountry: 'IN' }
  };

  // Hero: a swipeable strip on phones, a five-photo mosaic on wide screens; without photos, a
  // designed band with the area's name and a way to ask for them.
  const hero = photos.length ? `
  <section class="hero" aria-label="Photos">
    <div class="strip" aria-label="Photos, swipe for more">
      ${photos.slice(0, 12).map((id, i) => `<button type="button" class="shot" data-open="${i}" aria-label="Open photo ${i + 1} of ${photos.length}">
        <img referrerpolicy="no-referrer" data-id="${id}" ${i === 0 ? `fetchpriority="high"` : `loading="lazy"`} src="${img(id, 1200)}" srcset="${srcset(id)}" sizes="${i === 0 ? '(min-width: 64rem) 58vw, 100vw' : '(min-width: 64rem) 21vw, 100vw'}" alt="${esc(`${L.headline}, ${L.area} — photo ${i + 1}`)}" width="1600" height="1067" decoding="${i === 0 ? 'sync' : 'async'}">
      </button>`).join('')}
    </div>
    <button type="button" class="count" data-open="0" data-strip-open aria-label="See all ${photos.length} photos"><span data-strip-index>1</span> / ${photos.length}</button>
    ${photos.length > 1 ? `<button type="button" class="pill-btn all-photos" data-open="0">${ICON.grid}<span>View all ${photos.length} photos</span></button>` : ''}
  </section>` : `
  <section class="hero-none" aria-label="${esc(L.area)}">
    <div class="wrap hero-none-in">
      <p class="hero-none-area">${nb(L.area)}</p>
      ${gone ? '' : waA(`Hello ${SITE.brandShort}, could you send me photos of ${what}? ${url}`, 'link-light', `${ICON.wa}<span>Photos on request — ask on WhatsApp</span>`)}
    </div>
  </section>`;

  const notes = L.price.notes.length ? `<p class="notes">${L.price.notes.map(n => `<span class="note">${esc(n)}</span>`).join('')}</p>` : '';
  const perSqft = L.perSqft ? `<p class="per-sqft">≈ ${nb(inr(L.perSqft, 'digits'))} per sq&nbsp;ft</p>` : '';
  const variants = L.price.variants.length ? `<ul class="variants">${L.price.variants.map(v => `<li>${nb(v)}</li>`).join('')}</ul>` : '';
  const fxRow = L.price.inr && !L.price.onRequest && Object.keys(fx).length ? `
      <div class="fx" data-fx hidden>
        <span class="fx-value" data-fx-value></span>
        <label class="fx-pick"><span class="sr">Show the price in</span>
          <select data-fx-select aria-label="Currency">${Object.keys(fx).map(c => `<option>${c}</option>`).join('')}</select>
        </label>
        <span class="fx-note">indicative</span>
      </div>
      <button type="button" class="link-btn" data-fx-show hidden>See this price in your currency</button>` : '';
  const askPrice = L.price.onRequest ? waA(`Hello ${SITE.brandShort}, what is the price of ${what}? ${url}`, 'link-btn ask-price', `<span>Ask for the price on WhatsApp</span>${ICON.arrow}`) : '';
  const priceBlock = gone ? '' : `
      <p class="price-label">${esc(C.priceLabel)}</p>
      <p class="price">${nb(L.price.headline)}</p>
      ${fxRow}${notes}${perSqft}${variants}${askPrice}`;

  const avatar = size => SITE.advisorPhoto ? `<img src="${esc(SITE.advisorPhoto)}" alt="" width="${size}" height="${size}" loading="lazy">`
    : (placeholders ? `<span class="avatar ph">Photo</span>` : `<span class="avatar" aria-hidden="true">${esc(SITE.advisor[0])}</span>`);
  const advisorStrip = `
      <div class="advisor">
        ${avatar(48)}
        <p><strong>${esc(SITE.advisor)}</strong><span>${esc(SITE.advisorRole)}</span></p>
        ${waA(quickText, 'icon-btn', ICON.wa).replace('data-wa', `data-wa aria-label="WhatsApp ${esc(SITE.advisor)}"`)}
        <a class="icon-btn" href="tel:${tel}" data-call aria-label="Call ${esc(SITE.advisor)}">${ICON.call}</a>
      </div>`;

  const stats = L.stats.length ? `<dl class="stats">${L.stats.map(s => `<div><dt>${esc(s.label)}</dt><dd>${nb(s.value)}</dd></div>`).join('')}</dl>` : '';
  const statusBanner = L.status.state === 'available' ? '' : `
    <p class="status" role="status">${esc(L.status.state === 'hold' ? 'Under offer — enquiries still welcome.' : `This ${C.it.replace('the ', '')} has been ${L.status.state === 'sold' ? 'sold' : 'let'}. Here are similar ${C.things} available now.`)}</p>`;

  const intro = `
  <section class="intro" aria-labelledby="h1">
    <p class="eyebrow">${esc(gone ? L.status.label : [L.typeLabel, L.kindWord, L.isNew && !/new/i.test(L.headline) ? 'Brand new' : ''].filter(Boolean).join(' · '))}</p>
    <h1 id="h1">${nb(L.headline)}</h1>
    <p class="where">${ICON.pin}<span>${esc(L.area)}${SITE.city && !/chennai/i.test(L.area) ? `, ${esc(SITE.city)}` : ''}</span></p>
    ${statusBanner}
    ${gone ? '' : `<div class="intro-buy">${priceBlock}${advisorStrip}</div>`}
    ${gone ? '' : stats}
    <p class="intro-meta"><span>Ref ${esc(L.code)}</span><button type="button" class="link-btn" data-share>${ICON.share}<span>Send to family</span></button></p>
  </section>`;

  const points = L.points.length ? `<ul class="points">${L.points.map((p, i) => `<li class="rv"><span class="pt-n">${String(i + 1).padStart(2, '0')}</span><h3>${esc(p.title)}</h3><p>${nb(p.body)}</p></li>`).join('')}</ul>` : '';
  const highlights = L.highlights.length ? `<ul class="hl">${L.highlights.map(h => `<li class="rv">${nb(h)}</li>`).join('')}</ul>` : '';
  const why = (points || highlights) ? `
  <section class="sec" id="overview" aria-labelledby="ov-h">
    <h2 id="ov-h">${esc(L.points.length ? 'Why it stands out' : 'At a glance')}</h2>
    ${points}${highlights}
  </section>` : '';

  const gallery = photos.length > 1 ? `
  <section class="sec" id="photos" aria-labelledby="ph-h">
    <h2 id="ph-h">Take a closer look</h2>
    <div class="grid">${photos.slice(0, 9).map((id, i) => `<button type="button" class="tile rv${i === 0 ? ' tile-wide' : ''}" data-open="${i}" aria-label="Open photo ${i + 1} of ${photos.length}"><img referrerpolicy="no-referrer" data-id="${id}" loading="lazy" src="${img(id, 800)}" srcset="${srcset(id, [480, 800, 1200])}" sizes="(min-width: 64rem) 30vw, (min-width: 40rem) 45vw, 92vw" alt="" width="1200" height="800"></button>`).join('')}</div>
    <div class="row-actions">
      ${photos.length > 9 ? `<button type="button" class="btn btn-ghost" data-open="9">${ICON.grid}<span>All ${photos.length} photos</span></button>` : ''}
      ${L.instagram ? `<a class="btn btn-ghost" href="${esc(L.instagram)}" target="_blank" rel="noopener">${ICON.play}<span>Watch the video tour</span></a>` : ''}
    </div>
  </section>` : (L.instagram ? `<section class="sec"><a class="btn btn-ghost" href="${esc(L.instagram)}" target="_blank" rel="noopener">${ICON.play}<span>Watch the video tour</span></a></section>` : '');

  const plans = media.plans.length ? `<h3 class="sub-h">Floor plan</h3>
    <div class="plans">${media.plans.map(id => `<a href="${img(id, 2400)}" target="_blank" rel="noopener" class="plan rv"><img referrerpolicy="no-referrer" data-id="${id}" loading="lazy" src="${img(id, 1200)}" alt="Floor plan" width="1200" height="900"></a>`).join('')}</div>` : '';
  const amenities = L.amenities.length ? `<h3 class="sub-h">${esc(C.amenities)}</h3>
    <ul class="chips">${L.amenities.map(a => `<li class="rv">${nb(a)}</li>`).join('')}</ul>` : '';
  const particulars = (L.facts.length || plans || amenities) ? `
  <section class="sec" id="details" aria-labelledby="dt-h">
    <h2 id="dt-h">The particulars</h2>
    ${L.facts.length ? `<dl class="facts">${L.facts.map(f => `<div class="rv"><dt>${esc(f.label)}</dt><dd>${nb(f.value)}</dd></div>`).join('')}</dl>` : ''}
    ${plans}${amenities}
  </section>` : '';

  // Approximate on purpose: a landmark that names the area ("L Block Anna Nagar East"), else the area.
  const lm = L.landmarks.find(x => x.toLowerCase().includes(L.area.toLowerCase().split(',')[0]));
  const mapQuery = `${lm || L.area}, ${SITE.city}`;
  const location = `
  <section class="sec" id="location" aria-labelledby="lo-h">
    <h2 id="lo-h">${nb(L.area)}</h2>
    ${(L.landmarks.length || L.metro) ? `<ul class="near">${L.landmarks.map(l => `<li class="rv">${ICON.pin}<span>${nb(l)}</span></li>`).join('')}${L.metro ? `<li class="rv"><span class="metro" aria-hidden="true">M</span><span>${nb(L.metro)}</span></li>` : ''}</ul>` : ''}
    <div class="map" data-map="${esc(mapQuery)}">
      <p>The exact address is shared when you book a ${esc(C.visitWord)}.</p>
      <button type="button" class="btn btn-ghost btn-sm" data-map-load>${ICON.pin}<span>Show the area on a map</span></button>
    </div>
  </section>`;

  // The enquiry, with what an overseas buyer needs to hear right above it.
  const seg = (name, legend, items) => `
        <fieldset class="seg"${name === 'when' ? ' data-when' : ''}>
          <legend>${legend}</legend>
          ${items.map(([v, t, on]) => `<label><input type="radio" name="${name}" value="${v}"${on ? ' checked' : ''}><span>${t}</span></label>`).join('')}
        </fieldset>`;
  const enquire = `
  <section class="sec enquire" id="enquire" aria-labelledby="en-h">
    <h2 id="en-h" data-form-title>${esc(gone ? C.titles.similar : C.titles.visit)}</h2>
    ${gone ? `<p class="lede">We’ll send you ${C.things} like this one that are available now.</p>` : `
    <p class="lede">In person or by live video — whichever suits you.</p>
    <ul class="assure">
      <li>${ICON.check}<span>Live video walkthroughs on WhatsApp, at a time that suits your time zone.</span></li>
      <li>${ICON.check}<span>Family in ${esc(SITE.city)}? We’ll show them ${C.it} on your behalf.</span></li>
      <li>${ICON.check}<span>One WhatsApp thread for questions, documents and visits.</span></li>
    </ul>`}
    <form class="form" data-form novalidate>
      <div class="form-fields" data-fields>
        ${gone ? '<input type="hidden" name="intent" value="similar">' : seg('intent', 'I’d like', [['visit', 'To visit in person', 1], ['video', 'A video tour'], ...(brochure ? [['brochure', 'The brochure']] : []), ['call', 'A call back']])}
        ${gone ? '' : seg('when', 'When suits you', [['today', 'Today'], ['tomorrow', 'Tomorrow', 1], ['weekend', 'This weekend'], ['later', 'Later']])}
        <div class="field">
          <label for="f-name">Your name</label>
          <input id="f-name" name="name" autocomplete="name" required minlength="2" maxlength="60" enterkeyhint="next" data-error="e-name">
          <p class="err" id="e-name">Please add your name.</p>
        </div>
        <div class="field">
          <label for="f-phone">Phone number</label>
          <div class="phone">
            <select name="cc" aria-label="Country code" data-cc autocomplete="tel-country-code">
              ${[['IN', '+91'], ['AE', '+971'], ['US', '+1'], ['GB', '+44'], ['SG', '+65'], ['AU', '+61'], ['CA', '+1'], ['QA', '+974'], ['SA', '+966'], ['KW', '+965'], ['OM', '+968'], ['BH', '+973'], ['MY', '+60'], ['DE', '+49'], ['FR', '+33'], ['NL', '+31'], ['CH', '+41'], ['IE', '+353'], ['NZ', '+64'], ['HK', '+852'], ['JP', '+81']]
                .map(([c, d]) => `<option value="${d}" data-country="${c}">${c} ${d}</option>`).join('')}
            </select>
            <input id="f-phone" name="phone" type="tel" inputmode="tel" autocomplete="tel-national" required pattern="[0-9 \\(\\)\\-]{6,16}" maxlength="16" enterkeyhint="send" data-error="e-phone">
          </div>
          <p class="err" id="e-phone">Please add a phone number we can call — digits only.</p>
        </div>
        <button class="btn btn-primary btn-wide" type="submit">${ICON.wa}<span>Continue on WhatsApp</span></button>
        <p class="fine">WhatsApp opens with your message written. Nothing is sent until you press Send.</p>
      </div>
      <div class="done" data-done hidden tabindex="-1">
        <span class="done-mark" aria-hidden="true">${ICON.check}</span>
        <p class="done-title">WhatsApp is open with your message — just press Send.</p>
        <p>Didn’t open? <a href="#" data-done-wa target="_blank" rel="noopener">Open WhatsApp again</a> or <a href="tel:${tel}" data-call>call ${esc(SITE.phoneDisplay)}</a>.</p>
        ${brochure ? `<a class="btn btn-ghost" href="${esc(brochure)}" target="_blank" rel="noopener" data-brochure>${ICON.doc}<span>Open the brochure now</span></a>` : ''}
        <button type="button" class="link-btn" data-edit>Change your details</button>
      </div>
    </form>
  </section>`;

  const side = `
  <aside class="side" aria-label="Price and contact">
    <div class="side-card">
      ${priceBlock}
      <a class="btn btn-primary btn-wide" href="#enquire" data-intent="${gone ? 'similar' : 'visit'}">${esc(bookLabel)}</a>
      ${waA(quickText, 'btn btn-ghost btn-wide', `${ICON.wa}<span>WhatsApp us</span>`)}
      ${brochure && !gone ? `<a class="btn btn-quiet btn-wide" href="#enquire" data-intent="brochure">${ICON.doc}<span>Get the brochure</span></a>` : ''}
      ${advisorStrip}
    </div>
  </aside>`;

  const cards = more.length ? `<ul class="cards">${more.map(m => `<li class="rv"><a class="card" href="/p/${encodeURIComponent(m.code)}">
      ${m.cover ? `<span class="card-img"><img referrerpolicy="no-referrer" data-id="${m.cover}" loading="lazy" src="${img(m.cover, 800)}" srcset="${srcset(m.cover, [480, 800, 1200])}" sizes="(min-width: 64rem) 30vw, 90vw" alt="" width="1200" height="800"></span>`
        : `<span class="card-img card-art" aria-hidden="true"><span>${nb(m.area)}</span></span>`}
      <span class="card-body"><span class="card-kind">${esc(m.typeLabel)} · ${esc(m.kindWord)}</span><span class="card-title">${nb(m.headline)}</span>${m.cover ? `<span class="card-area">${esc(m.area)}</span>` : ''}<span class="card-price">${nb(m.price.headline)}</span></span>
    </a></li>`).join('')}</ul>` : '';
  const similarSec = gone && cards ? `
  <section class="sec" id="similar" aria-labelledby="si-h">
    <h2 id="si-h">Available now</h2>
    ${cards}
  </section>` : '';
  const showCards = !gone && cards;
  const explore = `
  <section class="band explore" id="explore" aria-labelledby="ex-h">
    <div class="wrap">
      <h2 id="ex-h">${esc(showCards ? `Similar ${C.things}` : 'Not quite the one?')}</h2>
      ${showCards ? `${cards}<h3 class="sub">Or search everything we have</h3>` : ''}
      <form class="search" action="${esc(SITE.searchUrl)}" method="get" target="_blank" data-search>
        <label><span>Looking for</span><input name="q" placeholder="3 BHK, villa, office…" autocomplete="off" enterkeyhint="search"></label>
        <label><span>Where</span><input name="loc" placeholder="Anna Nagar, OMR, ECR…" autocomplete="off" enterkeyhint="search"></label>
        <button class="btn btn-primary" type="submit">Search ${esc(SITE.brandShort)}${ICON.arrow}</button>
      </form>
    </div>
  </section>`;

  const rating = SITE.googleRating ? `<a class="rating" href="${esc(SITE.googleReviewsUrl || '#')}" target="_blank" rel="noopener">${ICON.star}<span>${esc(SITE.googleRating)} on Google${SITE.googleReviews ? ` · ${esc(SITE.googleReviews)} reviews` : ''}</span></a>` : ph('Google rating', '');
  const about = `
  <section class="band about" id="about" aria-labelledby="abt-h">
    <div class="wrap about-grid">
      <div>
        <h2 id="abt-h">${esc(SITE.brand)}</h2>
        <p class="lede">Homes, land and commercial spaces across ${esc(SITE.city)} — shown personally and negotiated with care.</p>
        <p class="trust">${rating}${SITE.reraNo ? `<span>TN RERA ${esc(SITE.reraNo)}</span>` : ph('TN RERA no.', '')}${SITE.officeAddress ? `<span>${esc(SITE.officeAddress)}</span>` : ph('Office address', '')}</p>
      </div>
      <div class="person">
        ${SITE.advisorPhoto ? `<img src="${esc(SITE.advisorPhoto)}" alt="${esc(SITE.advisor)}" width="96" height="96" loading="lazy">` : (placeholders ? `<span class="avatar avatar-lg ph">Photo</span>` : `<span class="avatar avatar-lg" aria-hidden="true">${esc(SITE.advisor[0])}</span>`)}
        <p class="person-name">${esc(SITE.advisor)}</p>
        <p class="person-role">${esc(SITE.advisorRole)}</p>
        <div class="person-cta">
          ${waA(quickText, 'btn btn-light', `${ICON.wa}<span>WhatsApp</span>`)}
          <a class="btn btn-outline-light" href="tel:${tel}" data-call>${ICON.call}<span>${esc(SITE.phoneDisplay)}</span></a>
        </div>
      </div>
    </div>
  </section>`;

  const pixel = SITE.metaPixelId ? `<script>!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','${esc(SITE.metaPixelId)}');fbq('track','PageView');fbq('track','ViewContent',{content_ids:['${esc(L.code)}'],content_type:'product'});</script>` : '';

  const content = gone ? [intro, similarSec, enquire] : [intro, why, gallery, particulars, location, enquire];
  const nav = [photos.length > 1 && !gone && '<a href="#photos">Photos</a>', particulars && !gone && '<a href="#details">Details</a>', !gone && '<a href="#location">Location</a>'].filter(Boolean).join('');

  return `<!doctype html>
<html lang="en-IN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
${SITE.index ? '' : '<meta name="robots" content="noindex">'}
<link rel="canonical" href="${esc(url)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(SITE.brandShort)}">
<meta property="og:title" content="${esc(`${L.headline} · ${L.area}`)}">
<meta property="og:description" content="${esc(`${L.price.headline} · ${desc}`)}">
${cover ? `<meta property="og:image" content="${img(cover, 1200, 630)}"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">` : ''}
<meta property="og:url" content="${esc(url)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#f5f1e9">
<meta name="format-detection" content="telephone=no">
<link rel="icon" href="/apple-touch-icon.png">
<link rel="preconnect" href="https://lh3.googleusercontent.com">
${cover ? `<link rel="preload" as="image" referrerpolicy="no-referrer" href="${img(cover, 1200)}" imagesrcset="${srcset(cover)}" imagesizes="(min-width: 64rem) 58vw, 100vw" fetchpriority="high">` : ''}
<link rel="preload" as="font" type="font/woff2" href="/homes-assets/fonts/instrument-serif-latin.woff2" crossorigin>
<link rel="preload" as="font" type="font/woff2" href="/shared-assets/fonts/inter-latin-wght-normal.woff2" crossorigin>
<link rel="stylesheet" href="/homes-assets/homes.css?v=${ASSET_V}">
<script type="application/ld+json">${JSON.stringify(jsonld).replace(/</g, '\\u003c')}</script>
<script type="module" src="/homes-assets/homes.js?v=${ASSET_V}"></script>
${pixel}
</head>
<body class="deal-${L.deal} cat-${L.category}${photos.length ? '' : ' no-photos'}${gone ? ' is-gone' : ''}${placeholders ? ' show-ph' : ''}">
<a class="skip" href="#main">Skip to content</a>
<div class="progress" aria-hidden="true"></div>
<header class="top" data-top>
  <div class="top-in">
    <a class="brand" href="${esc(SITE.siteUrl)}" aria-label="${esc(SITE.brandShort)} — home"><img src="/homes-assets/logo-mark.png" alt="" width="40" height="38"><span>${esc(SITE.brand)}</span></a>
    ${nav ? `<nav class="top-nav" aria-label="On this page">${nav}</nav>` : ''}
    <div class="top-actions">
      <a class="icon-btn" href="tel:${tel}" aria-label="Call ${esc(SITE.phoneDisplay)}" data-call>${ICON.call}</a>
      ${waA(quickText, 'btn btn-primary btn-sm', `${ICON.wa}<span>WhatsApp</span>`)}
    </div>
  </div>
</header>
<main id="main">
  ${hero}
  <div class="wrap layout">
    <div class="content">
      ${content.join('\n')}
    </div>
    ${side}
  </div>
  ${explore}
  ${about}
</main>
<footer class="foot">
  <div class="wrap foot-in">
    <p class="foot-brand"><img src="/homes-assets/logo-mark.png" alt="" width="34" height="32">${esc(SITE.brand)} · ${esc(SITE.city)}</p>
    <p class="foot-fine">Details and prices are as shared by the owner or developer and may change. Photos are of the property unless marked otherwise. Ref ${esc(L.code)}.</p>
    <p class="foot-links"><a href="/privacy-policy.html">Privacy</a><a href="/terms.html">Terms</a><a href="${esc(SITE.siteUrl)}">threepin.in</a><span>© ${new Date().getFullYear()} ${esc(SITE.brandShort)}</span></p>
  </div>
</footer>
<nav class="dock" aria-label="Quick contact" data-dock>
  ${waA(quickText, 'btn btn-ghost', `${ICON.wa}<span>WhatsApp</span>`)}
  <a class="btn btn-primary" href="#enquire" data-intent="${gone ? 'similar' : 'visit'}">${esc(gone ? 'Find similar' : C.book)}</a>
</nav>
${photos.length ? `<dialog class="viewer" id="viewer" aria-label="Photos" closedby="any">
  <div class="viewer-bar">
    <p class="viewer-count" aria-live="polite"><span data-v-index>1</span> / ${photos.length}</p>
    <button type="button" class="icon-btn icon-light" data-v-close aria-label="Close photos" autofocus>${ICON.close}</button>
  </div>
  <div class="viewer-track" data-v-track aria-label="Photos, swipe or use the arrow keys">
    ${photos.map((id, i) => `<figure role="group" aria-roledescription="slide" aria-label="${i + 1} of ${photos.length}"><img referrerpolicy="no-referrer" data-id="${id}" data-src="${img(id, 2000)}" data-srcset="${srcset(id, [800, 1200, 1600, 2000, 2400])}" sizes="100vw" alt="${esc(`${L.headline} — photo ${i + 1}`)}" width="1600" height="1067"></figure>`).join('')}
  </div>
  <button type="button" class="v-nav v-prev icon-btn icon-light" data-v-prev aria-label="Previous photo">${ICON.prev}</button>
  <button type="button" class="v-nav v-next icon-btn icon-light" data-v-next aria-label="Next photo">${ICON.next}</button>
  <div class="viewer-foot">
    ${waA(`Hello ${SITE.brandShort}, a question about photo 1 of ${photos.length} of ${what}: `, 'btn btn-outline-light', `${ICON.wa}<span>Ask about this photo</span>`).replace('data-wa', 'data-wa data-v-ask')}
    ${gone ? '' : `<a class="btn btn-light" href="#enquire" data-intent="visit" data-v-book>${esc(C.book)}</a>`}
  </div>
</dialog>` : ''}
<script type="application/json" id="page-data">${JSON.stringify(data).replace(/</g, '\\u003c')}</script>
</body>
</html>`;
}

export const ASSET_V = '2';

function notFound(origin, code) {
  return `<!doctype html><html lang="en-IN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Listing not found | ${esc(SITE.brandShort)}</title><link rel="stylesheet" href="/homes-assets/homes.css?v=${ASSET_V}"></head>
<body class="nf"><main class="wrap nf-main"><img src="/homes-assets/logo-mark.png" alt="" width="64" height="60">
<h1>This listing has moved on</h1><p class="lede">${code ? `We couldn't find "${esc(code)}". ` : ''}Search everything we have across ${esc(SITE.city)}.</p>
<form class="search" action="${esc(SITE.searchUrl)}" method="get"><label><span>Looking for</span><input name="q" placeholder="3 BHK, villa, office…"></label><label><span>Where</span><input name="loc" placeholder="Anna Nagar, OMR, ECR…"></label><button class="btn btn-primary" type="submit">Search</button></form>
<p><a class="btn btn-ghost" href="https://wa.me/${SITE.whatsapp}?text=${encodeURIComponent(`Hello ${SITE.brandShort}, I'm looking for a property.`)}">WhatsApp ${esc(SITE.phoneDisplay)}</a></p></main></body></html>`;
}

// ── the request ───────────────────────────────────────────────────────────────
let later = p => { try { waitUntil(p); } catch { /* outside Vercel: it simply runs */ } };
export const __setLater = fn => { later = fn; };
export async function homePage(request) {
  const u = new URL(request.url);
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host') || u.host;
  const proto = request.headers.get('x-forwarded-proto') || (/^localhost|^127\./.test(host) ? 'http' : 'https');
  const origin = `${proto}://${host}`;
  if (process.env.HOMES_OFF === '1') return Response.redirect(SITE.siteUrl, 302);
  const code = String(u.searchParams.get('id') || '').trim().toUpperCase();
  const html = (body, status, cacheFor) => new Response(body, { status, headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': cacheFor ? `public, max-age=0, s-maxage=${cacheFor}, stale-while-revalidate=86400` : 'no-store'
  } });
  if (!/^[A-Z0-9_-]{2,24}$/.test(code)) return html(notFound(origin, ''), 404, 300);
  let all;
  try { all = await listings(); }
  catch (e) { console.error('homes: sheet read failed:', e.message); return html(notFound(origin, ''), 503, 0); }
  const L = all.find(l => l.code === code);
  if (!L) return html(notFound(origin, code), 404, 300);
  const sims = similar(all, L, 3);
  const [media, fx, simMedia] = await Promise.all([folderMedia(L.photosFolder, L.coverHint), rates(), Promise.all(sims.map(s => folderMedia(s.photosFolder, s.coverHint)))]);
  const more = sims.map((s, i) => ({ ...s, cover: simMedia[i].chosen ? simMedia[i].photos[0] : '' }));
  if (!rowsLoader && media.todo && media.todo.length) later(labelOnce(L.code, L.photosFolder, media.todo).then(got => {
    // This server shows the new order at once; the others when they next read the sheet (≤ 5 min).
    if (!got.size) return;
    for (const [id, room] of got) cache.rooms.set(id, room);
    for (const k of [...cache.folders.keys()]) if (k.startsWith(L.photosFolder + '|')) cache.folders.delete(k);
  }));
  const placeholders = u.searchParams.get('placeholders') === '1';
  return html(renderPage(L, media, more, fx, { origin, placeholders }), 200, placeholders ? 0 : 600);
}
