// ═══════ PROPERTY CATEGORIES — one rule book for every screen that counts the stock ═══════
//
// The owner, 30 Nov 2026: "property categorisation, counts of each categorisation needs to be
// planned", and then the categories: Residential buy · Residential rent · Commercial buy · Commercial
// rent. Land and plots are bought, so they sit under buy. Sold and rented are kept out of the counts
// by default and have their own button.
//
// Read at READ time, never written back: 112 of the 162 properties come from the Google Sheet sync,
// which would put the old spellings straight back. The stock spells "type" 19 ways (Apartment,
// Apartments, Independent House, Individual House, Land + Building…) and "availability" 9 ways —
// this file reads them all into a short fixed list, and anything it cannot place is "Needs details",
// the clean-up list.
//
// Pure, dependency-free; a browser global (window.PinCategory) and a CommonJS export for the tests.
(function (root) {
  'use strict';

  const CATS = [
    { key: 'res-buy', label: 'Residential buy' },
    { key: 'res-rent', label: 'Residential rent' },
    { key: 'com-buy', label: 'Commercial buy' },
    { key: 'com-rent', label: 'Commercial rent' },
  ];
  // The types, in the order they are offered (residential first, then commercial).
  const TYPES = ['Apartment', 'Villa', 'Independent house', 'Plot / land', 'Land with building', 'Office', 'Commercial building', 'Shop / space'];

  const txt = v => String(v == null ? '' : v).toLowerCase();

  // Type, from the type fields first (what the sheet says it is); the name only when they say nothing
  // specific. Order matters: "Land + Building" is not a plot, "Commercial Office" is an office.
  const TYPE_RULES = [
    [/\bland\b.*\b(?:building|house)\b|\bplot\b.*\bhouse\b/, 'Land with building', 'res'],
    [/\boffice|\bit\s*space|co-?working/, 'Office', 'com'],
    [/\bcommercial\s*(?:building|complex)/, 'Commercial building', 'com'],
    [/\bshow\s*room|\bshops?\b|\bretail|\bwarehouse|\bgodown|\bindustrial|\bcommercial\s*space|\bbare\s*shell/, 'Shop / space', 'com'],
    [/\bvillas?\b|\btown\s*house|\brow\s*house|villament/, 'Villa', 'res'],
    [/\b(?:independent|individual)\s*(?:house|building|home)|\bstand\s*alone\s*house|\bduplex\s*house/, 'Independent house', 'res'],
    [/\bplots?\b|\bland\b|\bacres?\b|\bgrounds?\b/, 'Plot / land', 'res'],
    [/\bapartments?\b|\bflats?\b|\bcondo/, 'Apartment', 'res'],
  ];
  function typeOf(p) {
    const fields = txt(p.type) + ' ' + txt(p.propertyType);
    for (const [re, type, seg] of TYPE_RULES) if (re.test(fields)) return { type, seg, sure: true };
    // "Commercial" or "Residential" alone says the segment, not the type: read the name for the rest.
    const name = txt(p.name) + ' ' + txt(p.config);
    for (const [re, type, seg] of TYPE_RULES) if (re.test(name)) return { type, seg: /\bcommercial\b/.test(fields) ? 'com' : seg, sure: !!fields.trim() };
    if (/\bcommercial\b/.test(fields + ' ' + name)) return { type: null, seg: 'com', sure: false };
    // A BHK count is a home even when nobody said which kind.
    if (/\bresidential\b/.test(fields) || /\d\s*bhk/.test(name)) return { type: null, seg: 'res', sure: false };
    return { type: null, seg: 'res', sure: false };
  }

  const RENT_SAID = /\b(?:for\s*rent|rent(?:al)?|to[\s-]*let|lease|leasing|tenant)\b/;
  const MONTHLY_SAID = /(?:per\s*month|\/\s*month|\bp\.?\s*m\.?\b|monthly|\/\s*mo\b)/;
  function dealOf(p) {
    const said = [p.availability, p.saleType, p.dealType, p.deal, p.transactionType, p.listingFor].map(txt).join(' ');
    if (/\b(?:sale|resale|new)\b/.test(txt(p.saleType)) && !RENT_SAID.test(said)) return 'buy';
    if (RENT_SAID.test(said) || /\brented\b/.test(txt(p.availability))) return 'rent';
    if (MONTHLY_SAID.test(txt(p.startingPrice)) || RENT_SAID.test(txt(p.name))) return 'rent';
    return 'buy';
  }

  function statusOf(p) {
    const a = txt(p.availability);
    if (p.soldOut === true || /\bsold\b/.test(a)) return 'sold';
    if (/\brented\b|not\s*available/.test(a)) return 'rented';
    if (/\bhold\b/.test(a)) return 'hold';
    return 'available';
  }

  function classify(p) {
    const t = typeOf(p || {});
    const deal = dealOf(p || {});
    const status = statusOf(p || {});
    const st = txt(p.status) + ' ' + txt(p.constructionStage);
    const readiness = /under\s*construction|pre-?launch|structure|plaster|demolition/.test(st) ? 'upcoming' : /ready/.test(st) ? 'ready' : null;
    const sk = txt(p.saleType) + ' ' + txt(p.newOrResale);
    const kind = /\bresale\b/.test(sk) ? 'resale' : /\bnew\b/.test(sk) ? 'new' : null;
    return {
      cat: t.seg + '-' + deal, seg: t.seg, deal, type: t.type, status, readiness, kind,
      // The clean-up list: what these rules could not give a type ("Type not set") — so a category's
      // type chips always add up to its count.
      needsDetails: !t.type,
    };
  }

  // A selection is { cat: 'all' | CATS key, chip: 'all' | 'sold' | 'needs' | 'ready' | 'upcoming' |
  // 'new' | 'resale' | 'hold' | 'type:<Type>' }. Sold and rented show only under their own chip.
  function passes(c, sel) {
    const s = sel || {};
    const cat = s.cat || 'all', chip = s.chip || 'all';
    if (cat !== 'all' && c.cat !== cat) return false;
    const gone = c.status === 'sold' || c.status === 'rented';
    if (chip === 'sold') return gone;
    if (gone) return false;
    if (chip === 'all') return true;
    if (chip === 'needs') return c.needsDetails;
    if (chip === 'ready' || chip === 'upcoming') return c.readiness === chip;
    if (chip === 'new' || chip === 'resale') return c.kind === chip;
    if (chip === 'hold') return c.status === 'hold';
    if (chip.indexOf('type:') === 0) return c.type === chip.slice(5);
    return true;
  }

  // Every count both rows show, from one list (already narrowed by whatever else the page filters on).
  function counts(list, cat) {
    const cs = (list || []).map(p => classify(p));
    const live = cs.filter(c => c.status !== 'sold' && c.status !== 'rented');
    const byCat = { all: live.length };
    CATS.forEach(k => { byCat[k.key] = live.filter(c => c.cat === k.key).length; });
    const inCat = cs.filter(c => !cat || cat === 'all' || c.cat === cat);
    const liveIn = inCat.filter(c => c.status !== 'sold' && c.status !== 'rented');
    const chips = {
      all: liveIn.length,
      ready: liveIn.filter(c => c.readiness === 'ready').length,
      upcoming: liveIn.filter(c => c.readiness === 'upcoming').length,
      new: liveIn.filter(c => c.kind === 'new').length,
      resale: liveIn.filter(c => c.kind === 'resale').length,
      hold: liveIn.filter(c => c.status === 'hold').length,
      sold: inCat.length - liveIn.length,
      needs: liveIn.filter(c => c.needsDetails).length,
    };
    TYPES.forEach(t => { chips['type:' + t] = liveIn.filter(c => c.type === t).length; });
    // Each category's own types, for the small line under its tile ("Apartment 88 · Villa 14").
    const typesOf = {};
    CATS.forEach(k => { typesOf[k.key] = TYPES.map(t => [t, live.filter(c => c.cat === k.key && c.type === t).length]).filter(x => x[1]); });
    return { byCat, chips, typesOf, sold: cs.length - live.length, total: cs.length };
  }

  const api = { CATS, TYPES, classify, passes, counts };
  root.PinCategory = api;
  if (typeof module === 'object' && module && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
