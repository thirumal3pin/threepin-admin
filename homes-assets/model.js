// ═══════ Property landing pages — the listing model ═══════
// One Inventory-sheet row → everything a landing page shows, for every kind of listing the
// office has (residential / commercial / land × sale / rent, resales and new launches).
//
// Pure functions, no I/O: the server (api/_homes.js) renders pages from them and the unit test
// (tests/homes.test.mjs) checks them against the sheet's real wording. The sheet is written by
// people, so the rules here are forgiving: a value that can't be read cleanly is left out of the
// page, never shown half-parsed and never shown blank (owner, 6 Dec 2026: "don't keep it blank,
// skip it if anything is missing").
//
// Privacy: only the columns listed in COLS are ever read. Owner_Builder_Contact and Notes are not,
// and any phone number typed into a public column is removed (one price cell carries the CEO's
// number: "For Price Please contact Mr. Swaminathan - 98…").

export const COLS = {
  code: 'Property_ID', title: 'Property_Name_Project', zone: 'Zone', location: 'Location_Area',
  config: 'Configuration_BHK', compound: 'Property_Type_New_Resale_Construction_Status_Possession_Date_Age',
  availability: 'Availability_Status', price: 'Price', rate: 'Rate_per_Sqft_INR',
  land: 'Total_Land_Area_in_sq_ft', builtUp: 'Built-up_Area_in_sq_ft', superBuiltUp: 'Super_Built-up_Area_in_sq_ft',
  carpet: 'Carpet_Area_in_sq_ft', uds: 'UDS_in_sq_ft', units: 'Total_Units', towers: 'Total_Towers',
  floors: 'Total_Floors', floorNo: 'Floor_No', facing: 'Facing', baths: 'Bathrooms',
  parkingNo: 'Car_Parking_as_No', parkingType: 'Car_Parking_Type', furnishing: 'Furnishing',
  corner: 'Corner_Unit', vastu: 'Vastu_Compliant', power: 'Power_Backup_as_EB_Generator',
  landmarks: 'Nearby_Landmarks', metro: 'Connectivity_Metro', approval: 'Approval_as_CMDA_DTCP',
  highlights: 'Highlights', amenities: 'Amenities', photos: 'Images_URL', brochure: 'Brochure_Link',
  instagram: 'Instagram_URL',
  cover: 'Cover_Photo'   // optional column: the hero photo's number in the folder (1 = first) or part of its file name
};

// ── text hygiene ──────────────────────────────────────────────────────────────
const BLANK = /^(?:[-–—.\s]*|n\/?a|nil|none|na|tbd|tba|to be (?:updated|confirmed)|not applicable|0 ?sq\.?ft)$/i;
const PHONE = /(?<![\d,.])(?:\+?91[\s-]?)?(?:\d[\s-]?){9}\d(?![\d,.])/g;

export function clean(v) {
  const s = String(v ?? '').replace(/[ \s]+/g, ' ').trim();
  return BLANK.test(s) ? '' : s;
}
// Remove phone numbers (and a dangling "contact Mr. X -" before them) from public text.
export function scrub(v) {
  let s = clean(v);
  if (!PHONE.test(s)) return s;
  PHONE.lastIndex = 0;
  s = s.replace(PHONE, '').replace(/(?:please\s+)?(?:contact|call)\s+(?:mr\.?|mrs\.?|ms\.?)?\s*[a-z.]*\s*[-:–]?\s*$/i, '');
  return clean(s.replace(/[\s,;:–-]+$/, ''));
}
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : s;
// "L BLock" → "L Block", "ANNA NAGAR" stays (short all-caps words are names/abbreviations).
const fixCase = s => s.replace(/\b([A-Z])([A-Z])([a-z]{2,})\b/g, (m, a, b, c) => a + b.toLowerCase() + c);
// "800 mts" → "800 m", "1.5 KMs" → "1.5 km".
const units = s => s.replace(/\bsq\.?\s*ft\b\.?/gi, 'sq ft').replace(/(\d)(BHK)\b/gi, '$1 BHK').replace(/ - /g, ' – ').replace(/(\d)\s*(?:mtrs?|mts?|meters?|metres?)\b\.?/gi, '$1 m').replace(/(\d)\s*kms?\b\.?/gi, '$1 km');
const tidy = s => units(fixCase(clean(s))).replace(/\s+([,.;:])/g, '$1').replace(/\s{2,}/g, ' ');
// "Semi-Furnished" → "Semi-furnished", "YES (Common Areas)" → "Yes (common areas)"; acronyms stay.
export const sentence = v => {
  const s = tidy(v).replace(/^(YES|NO)\b/, w => cap(w.toLowerCase()));
  if (!s) return '';
  if (/^[A-Z\s()&-]+$/.test(s) && s.length <= 30) return cap(s.toLowerCase());
  return s.replace(/(^|[\s(-])([A-Z])([a-z]+)/g, (m, a, b, c, i) => i === 0 ? m : a + b.toLowerCase() + c);
};

// Split a free-text list on commas / pipes / semicolons / new lines — but never inside brackets.
export function splitList(v) {
  const s = scrub(v);
  if (!s) return [];
  const out = []; let depth = 0, cur = '';
  // A comma splits only when the next word starts with a capital or a figure ("…balcony, Private
  // terrace"), never inside a number ("1,920") or a phrase ("like-minded, well-established residents").
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '(' || ch === '[') depth++;
    if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    if (depth === 0 && /[|;\n•]/.test(ch)) { out.push(cur); cur = ''; continue; }
    if (depth === 0 && ch === ',') {
      const next = s.slice(i + 1).match(/^\s*(.)/);
      const inNumber = /\d/.test(s[i - 1] || '') && /\d/.test(s[i + 1] || '');
      if (!inNumber && next && /[A-Z0-9₹]/.test(next[1])) { out.push(cur); cur = ''; continue; }
    }
    cur += ch;
  }
  out.push(cur);
  return out.map(x => cap(tidy(x.replace(/^[\s\-–•*]+/, '')))).filter(x => x && x.length > 1);
}

const yesish = v => /^(yes|y|true|available|100%)/i.test(clean(v));
const num = v => { const m = clean(v).replace(/^approx\.?\s*/i, '').match(/^(\d{1,3}(?:,\d{2,3})+|\d+(?:\.\d+)?)\s*(?:sq\.?\s*ft\.?|sft|sq\.?\s*feet)?$/i); return m ? Number(m[1].replace(/,/g, '')) : 0; };
export const grouped = n => Math.round(n).toLocaleString('en-IN');

// "1,920" → "1,920 sq ft"; "Approx. 2,334" → "Approx. 2,334 sq ft"; "8,400 (3.5 Grounds)" →
// "8,400 sq ft (3.5 grounds)"; "Approx. 5.70 Grounds" stays as written.
export function area(v) {
  let s = scrub(v);
  if (!s || /^-+$/.test(s)) return '';
  s = s.replace(/\bsq\.?\s*ft\.?|\bsq\.?\s*feet\b|\bsft\b|\bsqft\b/gi, 'sq ft').replace(/\bGrounds?\b/g, m => m.toLowerCase());
  if (/^(approx\.?\s*)?\d[\d,.]*\+?$/i.test(s)) return `${s} sq ft`;
  if (/^(approx\.?\s*)?\d[\d,.]*\+?\s*\(/i.test(s) && !/sq ft/i.test(s)) return s.replace(/(\d[\d,.]*\+?)/, '$1 sq ft');
  return s;
}

// ── price ─────────────────────────────────────────────────────────────────────
const AMT = /(?<![A-Za-z\d.])(₹|rs\.?\s*|inr\s*)?(\d{1,3}(?:,\d{2,3})+|\d+(?:\.\d+)?)\s*(crores?|cr\b|lakhs?\b|lacs?\b|l\b|k\b)?\*?/gi;
const UNIT = { cr: 1e7, crore: 1e7, crores: 1e7, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, l: 1e5, k: 1e3 };

function amounts(s) {
  const out = [];
  for (const m of s.matchAll(AMT)) {
    const [, cur, digits, unitRaw] = m;
    const unit = unitRaw ? unitRaw.toLowerCase() : '';
    const n = Number(digits.replace(/,/g, ''));
    // A money figure needs a ₹/Rs, a crore/lakh word, or Indian comma grouping — so floor numbers,
    // sq ft figures and codes like "ADRM0003" are never read as prices.
    if (!cur && !unit && !/,/.test(digits)) continue;
    out.push({ n: n * (UNIT[unit] || 1), unit: unit ? (UNIT[unit] >= 1e7 ? 'cr' : UNIT[unit] >= 1e5 ? 'l' : 'k') : '', index: m.index, end: m.index + m[0].length });
  }
  return out;
}

const trimDec = (x, d = 2) => { const s = x.toFixed(d); return /\.0+$/.test(s) ? String(Math.round(x)) : s; };
// ₹4 crore · ₹1.60 crore · ₹75 lakh · ₹2.5 lakh · ₹60,000. Words when the sheet used words (or
// the figure is ≥ 1 crore), Indian digit grouping otherwise.
export function inr(n, style = 'auto') {
  if (!n) return '';
  if (n >= 1e7) return `₹${trimDec(n / 1e7)} crore`;
  if (n >= 1e5 && style !== 'digits') { const l = n / 1e5; return `₹${trimDec(l, 2).replace(/(\.\d)0$/, '$1')} lakh`; }
  return `₹${grouped(n)}`;
}
// "₹5.17 – 5.33 crore" when both ends share a unit, else "₹44 lakh – ₹1.04 crore".
function inrRange(a, b, style) {
  const A = inr(a, style), B = inr(b, style);
  const ua = A.split(' ')[1], ub = B.split(' ')[1];
  if (ua && ua === ub) return `${A.split(' ')[0]} – ${B.split(' ')[0].replace('₹', '')} ${ua}`;
  return `${A} – ${B}`;
}

function priceNotes(s, deal) {
  const n = [];
  if (/slightly\s+negotiable/i.test(s)) n.push('Slightly negotiable');
  else if (/negotiable/i.test(s)) n.push('Negotiable');
  if (/(?<!not\s+)all[\s-]*inclusive/i.test(s)) n.push('All inclusive');   // never "Not All Inclusive"
  else if (/(registration|regn)\.?\s*(included|incl)|incl\.?\s*(of\s*)?(regn|registration)|including\s+registration|includes\s+registration/i.test(s)) n.push('Registration included');
  else if (/\+\s*(regn|registration)|(registration|regn)\.?\s*(extra|excluded|separately|additional)|excludes?\s+registration|registration\s+excluded/i.test(s)) n.push('+ Registration');
  if (/\+\s*gst|gst\s*(\d+%\s*)?extra|exclusive of gst|excl\.?\s*gst/i.test(s)) n.push('+ GST');
  if (/includes?\s+gst/i.test(s)) n.push('GST included');
  if (/pre[\s-]*launch/i.test(s)) n.push('Pre-launch price');
  if (deal === 'rent' || /maintenance/i.test(s)) {
    const m = s.match(/\+\s*(₹|rs\.?\s*)?\s*([\d,]+)\s*maintenance/i);
    if (m) n.push(`+ ₹${grouped(Number(m[2].replace(/,/g, '')))} maintenance`);
    else if (/maintenance/i.test(s)) n.push('+ Maintenance');
  }
  return n;
}

// The cell's own wording, tidied for display in a variant list ("2 BHK – ₹99 Lakhs + Registration (Onwards)").
function prettyVariant(s) {
  return tidy(s.replace(/\bcrores?\b|\bcr\b/gi, 'crore').replace(/\blakhs?\b|\blacs?\b/gi, 'lakh')
    .replace(/\brs\.?\s*/gi, '₹').replace(/\/\s*sq\.?\s*ft\.?/gi, ' per sq ft').replace(/per\s*sq\.?\s*ft\.?/gi, 'per sq ft')
    .replace(/\/\s*month/gi, ' a month').replace(/\s*\*\s*/g, ' ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')'));
}

function headlineOf(s, deal) {
  const a = amounts(s);
  if (!a.length) return null;
  // "per sq ft" / "per ground" count only right after the figure (or after a range's second end),
  // so "₹31.2 Lakhs onwards (₹3,900/Sq.ft)" stays a total price.
  const after = x => s.slice(x.end, x.end + 16);
  const isRange = !!a[1] && /^\s*(?:-|–|—|to)\s*$/i.test(s.slice(a[0].end, a[1].index));
  const tails = [after(a[0]), isRange ? after(a[1]) : ''];
  const perSqft = tails.some(t => /^\s*(?:\/|per)\s*(?:sq\.?\s*f(?:ee)?t|sft)/i.test(t));
  const perUnit = (tails.map(t => t.match(/^\s*per\s+(ground|acre|cent)\b/i)).find(Boolean) || [])[1];
  const perMonth = deal === 'rent' || /\/\s*month|per\s*month|a\s+month|monthly|\/\s*mo\b/i.test(s.replace(/\([^)]*\)/g, ''));
  const style = a[0].unit ? 'auto' : 'digits';
  const onwards = /onwards|starting|\bfrom\b|\+\s*onwards|\bupwards\b/i.test(s);
  let text, inrValue = a[0].n, kind = perSqft ? 'sqft' : perUnit ? 'unit' : perMonth ? 'month' : 'total';
  // a range "X – Y", "X to Y", "X-Y Cr" — the first end borrows the second's unit when it has none
  const between = s.slice(a[0].end, a[1] ? a[1].index : a[0].end);
  if (a[1] && /^\s*(?:-|–|—|to)\s*$/i.test(between)) {
    let lo = a[0], hi = a[1];
    if (!lo.unit && hi.unit) lo = { ...lo, n: Number(String(s.slice(lo.index, lo.end)).replace(/[^\d.]/g, '')) * (hi.unit === 'cr' ? 1e7 : hi.unit === 'l' ? 1e5 : 1e3) };
    text = inrRange(lo.n, hi.n, style); inrValue = lo.n; kind = kind === 'total' ? 'range' : kind;
  } else {
    text = inr(a[0].n, kind === 'sqft' || kind === 'unit' ? 'digits' : style);
    if (onwards) { text = `From ${text}`; kind = kind === 'total' ? 'from' : kind; }
  }
  if (kind === 'sqft' || (perSqft && kind === 'range')) text += ' per sq ft';
  if (perUnit) text += ` per ${perUnit.toLowerCase()}`;
  if (perMonth) text += ' a month';
  return { text, inr: inrValue, kind };
}

export function parsePrice(raw, deal = 'sale') {
  const s = scrub(raw);
  const onRequest = { onRequest: true, headline: 'Price on request', notes: [], variants: [], inr: 0, kind: 'request' };
  if (!s || /\b(dm|contact|on request|call us|enquire|ask)\b/i.test(s)) return onRequest;
  const notes = priceNotes(s, deal);
  const parts = s.split('|').map(x => x.trim()).filter(Boolean);
  if (parts.length > 1) {
    const heads = parts.map(p => headlineOf(p, deal)).filter(Boolean);
    if (!heads.length) return onRequest;
    const sameKind = heads.every(h => h.kind.replace(/range|from/, 'total') === heads[0].kind.replace(/range|from/, 'total'));
    const min = heads.reduce((m, h) => (h.inr < m.inr ? h : m), heads[0]);
    let headline = heads[0].text;
    if (sameKind && heads.length > 1) {
      const base = min.text.replace(/^From\s+/, '').split(' – ')[0];
      const unitWord = (min.text.match(/ (crore|lakh)\b/) || [])[1];
      headline = `From ${base}${unitWord && !base.includes(unitWord) ? ' ' + unitWord : ''}${/per sq ft/.test(min.text) && !/per sq ft/.test(base) ? ' per sq ft' : ''}${/a month/.test(min.text) && !/a month/.test(base) ? ' a month' : ''}`;
    }
    return { onRequest: false, headline, notes, variants: parts.map(prettyVariant), inr: sameKind ? min.inr : 0, kind: sameKind ? 'from' : 'mixed' };
  }
  const h = headlineOf(s, deal);
  if (!h) return onRequest;
  return { onRequest: false, headline: h.text, notes, variants: [], inr: h.inr, kind: h.kind };
}

// ── what kind of listing ──────────────────────────────────────────────────────
export function parseCompound(raw) {
  const p = String(raw || '').split('|').map(clean);
  return { type: p[0] || '', saleType: p[1] || '', stage: p[2] || '', possession: p[3] || '', age: p[4] || '' };
}

export function kindOf(r, c) {
  const blob = `${r.title} ${c.type} ${/^commercial$/i.test(clean(r.config)) ? 'commercial' : ''}`;
  const deal = /rent|lease/i.test(`${r.availability} ${c.saleType}`) || /\/\s*month|per\s*month|a month/i.test(r.price) || /\bfor\s+(rent|lease)\b|corporate lease/i.test(r.title) ? 'rent' : 'sale';
  const category = /^(land|plots?)\b/i.test(c.type) || /^plots?\b/i.test(clean(r.config)) ? 'land'
    : /\b(commercial|offices?|retail|shops?|showroom|warehouse|pre-?leased|godown)\b/i.test(blob) && !/residential\s*\/\s*commercial/i.test(blob) ? 'commercial' : 'residential';
  return { deal, category };
}

function availabilityOf(v) {
  const s = clean(v);
  if (/sold/i.test(s)) return { state: 'sold', label: 'Sold' };
  if (/rented|not available|leased out/i.test(s)) return { state: 'rented', label: 'Rented out' };
  if (/hold|under offer|booked/i.test(s)) return { state: 'hold', label: 'Under offer' };
  return { state: 'available', label: 'Available' };
}

// "Exclusive 3 BHK Villament for Sale - Anna Nagar East" → "Exclusive 3 BHK Villament".
export function headlineOfTitle(title, areaShort) {
  let t = tidy(title).replace(/\s*\(\s*veg only\s*\)\s*/i, ' ');
  t = t.replace(/\s+for\s+(sale|rent|lease)\b.*$/i, '').replace(/\s+[-–]\s+.*$/, '').trim();
  if (areaShort) t = t.replace(new RegExp(`[,\\s]+(in\\s+)?${areaShort.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), '').trim();
  return t || tidy(title);
}

// Never the door: plot / door / flat / house numbers, "#14", street numbers and PIN codes are
// dropped from anything shown as an address (owner's rule for brochures; the exact address is
// shared when a visit is booked).
const DOOR = /\b(plot|door|flat|house|villa|apt|apartment|unit|no|old\s*no|new\s*no)\b\.?\s*(no\.?|number|#)?\s*[:\-]?\s*\d+[a-z]?\b|#\s*\d+[a-z]?\b/i;
export function safeAddress(v) {
  return tidy(v).replace(/[-–,\s]*\b6\d{5}\b/g, '').split(',').map(x => x.trim())
    .filter(x => x && !DOOR.test(x) && !/^\d+[a-z]?(\/\d+)?\s*(st|nd|rd|th)?\s*$/i.test(x) && !/^\d+[a-z]?(\/\d+)?\s+\w/i.test(x.replace(/^\d+(st|nd|rd|th)\b/i, '')))
    .join(', ');
}
function shortArea(location) {
  const s = safeAddress(location).replace(/,?\s*chennai\.?$/i, '').replace(/\s*\([^)]*\)\s*/g, ' ').trim();
  return s.replace(/\s{2,}/g, ' ').replace(/^,\s*|,\s*$/g, '');
}

const AGE_NEW = /^(brand\s*)?new$/i;
function ageText(age) {
  const a = clean(age);
  if (!a || AGE_NEW.test(a)) return '';
  return a.replace(/\bYears?\b/g, m => m.toLowerCase()).replace(/\s*\(existing[^)]*\)/i, '');
}

// "Land Area - 3.5 Grounds" / "Frontage: 80 Ft" style highlight → { label, value }.
function labelled(item) {
  const m = item.match(/^([A-Za-z][A-Za-z &/]{2,32}?)\s*(?:-|–|:)\s+(.+)$/);
  if (!m || m[1].split(/\s+/).length > 4) return null;
  return { label: cap(m[1].trim().toLowerCase()), value: m[2].trim() };
}

// ── the whole listing ─────────────────────────────────────────────────────────
export function rowObject(headers, row) {
  const o = {};
  for (const [k, col] of Object.entries(COLS)) {
    const i = headers.indexOf(col);
    o[k] = i >= 0 ? String(row[i] ?? '') : '';
  }
  return o;
}

export const driveId = url => (String(url || '').match(/(?:folders\/|[?&]id=|\/d\/)([\w-]{15,})/) || [])[1] || '';
const httpsUrl = u => /^https:\/\/[^\s"'<>]+$/i.test(clean(u)) ? clean(u) : '';

export function toListing(r) {
  const code = clean(r.code).toUpperCase();
  const c = parseCompound(r.compound);
  const { deal, category } = kindOf(r, c);
  const areaShort = shortArea(r.location);
  const price = parsePrice(r.price, deal);
  const config = clean(r.config) && !/^commercial$|^-+$/i.test(clean(r.config)) ? tidy(r.config).replace(/(\d(?:\.\d)?)\s*BHK/gi, '$1 BHK') : '';
  const typeLabel = cap(tidy(c.type).replace(/^Plots$/i, 'Plots')) || (category === 'commercial' ? 'Commercial' : category === 'land' ? 'Land' : 'Home');
  const isNew = /^new$/i.test(c.saleType) || AGE_NEW.test(c.age);
  const ready = /ready\s*to\s*move/i.test(c.stage);
  const stage = c.stage && !/^ready\s*to\s*move(\s*in)?$/i.test(c.stage) ? cap(tidy(c.stage)) : '';
  const age = ageText(c.age);
  const builtUpN = num(r.builtUp), udsN = num(r.uds), landN = num(r.land);

  const facts = [];
  const add = (k, label, value) => { value = tidy(value); if (value) facts.push({ k, label, value }); };
  if (category !== 'land') add('config', category === 'commercial' ? 'Layout' : 'Configuration', config);
  add('builtUp', 'Built-up area', area(r.builtUp));
  add('superBuiltUp', 'Super built-up area', area(r.superBuiltUp));
  add('carpet', 'Carpet area', area(r.carpet));
  add('uds', 'Land share (UDS)', area(r.uds));
  add('land', 'Land area', area(r.land));
  add('facing', 'Facing', clean(r.facing).replace(/\s*facing$/i, ''));
  add('floorNo', 'Floor', r.floorNo);
  add('floors', category === 'residential' ? 'Floors in building' : 'Structure', r.floors);
  add('units', category === 'land' ? 'Plots in layout' : 'Homes in community', /^\d+$/.test(clean(r.units)) ? r.units : '');
  add('towers', 'Towers', /^\d+$/.test(clean(r.towers)) && Number(r.towers) > 1 ? r.towers : '');
  add('baths', 'Bathrooms', r.baths);
  const pNo = clean(r.parkingNo), pType = scrub(r.parkingType);
  const pKind = /^none$/i.test(pType) ? '' : sentence(pType);
  add('parking', 'Car parking', pNo && pNo !== '0' ? [pNo, pKind].filter(Boolean).join(' · ') : pKind);
  add('furnishing', 'Furnishing', sentence(r.furnishing));
  add('status', /construct|launch|progress|plaster|structure/i.test(stage) ? 'Stage' : 'Status', ready ? 'Ready to move in' : stage);
  add('possession', 'Possession', c.possession && !/^immediate/i.test(c.possession) ? c.possession : '');
  add('age', 'Age of building', age);
  if (yesish(r.corner)) add('corner', 'Corner unit', 'Yes');
  if (clean(r.vastu) && !/^no/i.test(clean(r.vastu))) add('vastu', 'Vastu', yesish(r.vastu) ? clean(r.vastu).replace(/^yes\s*[-–]?\s*/i, '') || 'Compliant' : r.vastu);
  if (yesish(r.power)) add('power', 'Power backup', sentence(r.power));
  add('approval', 'Approval', r.approval);
  if (clean(r.rate) && !price.onRequest) add('rate', 'Rate', area(r.rate).replace(/sq ft$/, 'per sq ft'));

  // Highlights: drop what the facts already say; "Label - value" items become facts.
  const have = new Set(facts.map(f => f.k));
  const dupTests = [
    builtUpN && new RegExp(grouped(builtUpN).replace(/,/g, ',?')), udsN && new RegExp(grouped(udsN).replace(/,/g, ',?')),
    landN && new RegExp(grouped(landN).replace(/,/g, ',?')),
    have.has('facing') && /\b(east|west|north|south)[\s-]*(east|west)?[\s-]*facing\b|\bfacing\s+(east|west|north|south)/i,
    have.has('furnishing') && /\b(semi[\s-]*|fully[\s-]*|un)?furnished\b/i,
    have.has('parking') && /car\s*park|parking/i,
    have.has('age') && /\byears?\s*old\b|building age|age of/i,
    have.has('floorNo') && /^\d+(st|nd|rd|th)\s+floor$/i,
    config && new RegExp(`^${config.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s+${typeLabel})?$`, 'i'),
    /^(brand new|ready to move( in)?|resale)$/i,
  ].filter(Boolean);
  // An item that only repeats a fact, the headline or the price ("Stilt + 5 Floors", "Configuration
  // 3 BHK + 4T", "Monthly rent ₹38,000 + maintenance ₹4,000") adds nothing.
  const norm = x => x.toLowerCase().replace(/[^a-z0-9+]+/g, ' ').trim();
  const factValues = facts.map(f => norm(f.value)).filter(v => v.length >= 6 || /\d/.test(v));
  const head = norm(headlineOfTitle(r.title, areaShort));
  const priceDigits = price.inr && price.inr < 1e7 ? grouped(price.inr) : '';
  const saysAFact = item => { const n = norm(item); return factValues.some(v => n.includes(v)) || (head.length > 8 && n.includes(head))
    || (priceDigits && item.includes(priceDigits)) || /^(monthly rent|asking price|price)\b/i.test(item); };
  const highlights = [], extraFacts = [];
  let income = 0;
  for (const item of splitList(r.highlights)) {
    const lab = labelled(item);
    if (lab) {
      if (/rental income|rent(al)? yield|current rent/i.test(lab.label)) { income = (amounts(lab.value)[0] || {}).n || 0; }
      const covered = dupTests.some(t => t.test(item)) || facts.some(f => f.label.toLowerCase() === lab.label.toLowerCase()) || extraFacts.some(f => f.label === lab.label);
      if (!covered) extraFacts.push({ k: 'x', label: lab.label, value: tidy(lab.value) });
      continue;
    }
    if (dupTests.some(t => t.test(item)) || saysAFact(item)) continue;
    if (/rental income/i.test(item)) income = (amounts(item)[0] || {}).n || income;
    if (!highlights.some(h => h.toLowerCase() === item.toLowerCase())) highlights.push(item);
  }
  facts.push(...extraFacts.slice(0, 6));

  // A few true, data-backed reasons it stands out (shown only when there are at least two).
  const points = [];
  if (category === 'residential' && deal === 'sale' && udsN > builtUpN && builtUpN > 0)
    points.push({ title: 'More land than floor', body: `A ${grouped(udsN)} sq ft share of the land for a ${grouped(builtUpN)} sq ft home — rare at a city address.` });
  if (income && deal === 'sale' && price.kind === 'total' && price.inr) {
    const y = (income * 12 / price.inr) * 100;
    points.push({ title: 'Income from day one', body: `Leased at about ${inr(income)} a month — roughly a ${y.toFixed(1)}% gross yield at the asking price.` });
  }
  // A private terrace / garden / pool: the point says it, and folds in the other line about the same
  // space ("Terrace provision for solar panels") so neither repeats below.
  const priv = highlights.find(h => /private\s+(terrace|garden|pool|lift)|terrace\s+with\s+full/i.test(h));
  let privMate = '';
  if (priv) {
    const noun = ((priv.match(/(terrace|garden|pool|lift)/i) || [])[1] || 'terrace').toLowerCase();
    privMate = highlights.find(h => h !== priv && new RegExp(`\\b${noun}\\b`, 'i').test(h)) || '';
    points.push({ title: `Your own ${noun}`, body: [priv, privMate].filter(Boolean).map(x => x.replace(/\.$/, '')).join('. ') + '.' });
  }
  const metro = units(scrub(r.metro));
  if (/metro/i.test(metro) && /\d/.test(metro)) points.push({ title: 'Metro close by', body: cap(metro) });
  if (isNew && ready && points.length < 3) points.push({ title: 'Brand new, ready to move in', body: 'Never lived in — move in as soon as the paperwork is done.' });
  if (/^(east|north)/i.test(clean(r.facing)) && yesish(r.vastu) && points.length < 3) points.push({ title: `${cap(clean(r.facing).toLowerCase().replace(/\s*facing$/, ''))} facing, Vastu compliant`, body: 'Laid out to Vastu, with the entrance to the ' + clean(r.facing).toLowerCase().replace(/\s*facing$/, '') + '.' });

  const status = availabilityOf(r.availability);
  const headline = headlineOfTitle(r.title, areaShort).replace(DOOR, '').replace(/\s{2,}/g, ' ').trim();
  const kindWord = deal === 'rent' ? (category === 'commercial' ? 'For lease' : 'For rent') : 'For sale';
  const stats = [];
  const st = (label, value) => { if (value && stats.length < 4) stats.push({ label, value }); };
  // A leased investment leads with what it earns.
  if (income && deal === 'sale') st('Leased at', `${inr(income)} a month`);
  if (category === 'residential') { st('Configuration', config); st('Built-up', builtUpN ? `${grouped(builtUpN)} sq ft` : ''); }
  if (category === 'commercial') { st('Built-up', builtUpN ? `${grouped(builtUpN)} sq ft` : area(r.builtUp)); st('Land', landN ? `${grouped(landN)} sq ft` : ''); }
  if (category === 'land') { st('Land area', area(r.land) || area(r.builtUp)); }
  st('Facing', clean(r.facing).replace(/\s*facing$/i, ''));
  st(ready ? 'Status' : c.possession ? 'Possession' : 'Stage', ready ? (isNew ? 'Brand new' : 'Ready to move in') : c.possession || stage);
  if (category !== 'residential') st('Configuration', config);

  // Amenities that the facts, the highlights or the points already say are dropped; two or fewer
  // left are not worth a section of their own.
  const said = [...facts.map(f => `${f.label} ${f.value}`), ...highlights, ...points.map(p => `${p.title} ${p.body}`)].map(norm).join(' | ');
  const stem = w => w.replace(/(ing|s)$/, '');
  const amenityList = splitList(r.amenities).map(a => cap(tidy(a))).filter(a => {
    const words = norm(a).split(' ').filter(w => w.length > 3 && !/^(full|fully|with|access|available|facility|area|common)$/.test(w));
    return words.length && !words.every(w => said.includes(stem(w)));
  });
  const amenities = amenityList.length >= 3 ? amenityList.slice(0, 16) : [];

  const perSqft = deal === 'sale' && price.kind === 'total' && price.inr && builtUpN ? Math.round(price.inr / builtUpN) : 0;
  const overview = (() => {
    if (!areaShort) return '';
    const bits = [];
    const withPart = (typeLabel.match(/\bwith\s+(.+)$/i) || [])[1];
    const what = category === 'land'
      ? (area(r.land) ? `${area(r.land)} of land` : 'land') + (withPart ? ` with ${/^[aeiou]/i.test(withPart) ? 'an' : 'a'} ${withPart.toLowerCase().replace(/^(an?|existing)\s+/, '')}` : '')
      : `${/^[aeiou8]/i.test(config || typeLabel) ? 'An' : 'A'} ${config ? config + ' ' : ''}${typeLabel.toLowerCase()}${builtUpN ? ` of ${grouped(builtUpN)} sq ft` : ''}`;
    bits.push(`${category === 'land' ? cap(what) : what} in ${areaShort}`);
    const furn = clean(r.furnishing);
    const tail = [clean(r.facing) && `${clean(r.facing).toLowerCase().replace(/\s*facing$/, '')} facing`, furn && furn.length <= 20 && !/[|(]/.test(furn) && furn.toLowerCase(),
      ready ? (isNew ? 'brand new and ready to move in' : 'ready to move in') : c.possession ? `with possession ${c.possession}` : ''].filter(Boolean);
    return `${bits[0]}${tail.length ? ', ' + tail.join(', ').replace(/, ([^,]*)$/, ' and $1') : ''}.`;
  })();

  return {
    code, headline, title: tidy(r.title), area: areaShort, location: safeAddress(r.location), zone: tidy(r.zone),
    typeLabel, category, deal, kindWord, isNew, ready, status, price, perSqft, config, builtUp: builtUpN,
    stats, facts, highlights: highlights.filter(h => h !== priv && h !== privMate).slice(0, 8), points: points.length >= 2 ? points.slice(0, 3) : [],
    amenities, landmarks: splitList(r.landmarks).filter(x => !DOOR.test(x) && !/\b6\d{5}\b/.test(x)).map(x => x.replace(/^backside of\b/i, 'Behind')),
    metro: /\d|metro/i.test(metro) ? cap(metro) : '', overview,
    photosFolder: driveId(r.photos), coverHint: clean(r.cover), brochure: httpsUrl(r.brochure), instagram: /instagram\.com/i.test(r.instagram) ? httpsUrl(r.instagram) : ''
  };
}

// Similar listings: same deal and category, still available, with photos, priced within ±30%
// (or, when this one is on request, in the same zone); closest by area, zone and type.
export function similar(all, me, n = 3) {
  const words = new Set(me.area.toLowerCase().split(/[\s,]+/).filter(w => w.length > 3));
  const MONEY = /total|from|range/;
  const close = o => me.price.inr && !me.price.onRequest
    ? !o.price.onRequest && o.price.inr && (MONEY.test(me.price.kind) ? MONEY.test(o.price.kind) : o.price.kind === me.price.kind)
      && Math.abs(o.price.inr - me.price.inr) / me.price.inr <= 0.3
    : (o.zone && o.zone === me.zone);
  return all.filter(o => o.code !== me.code && o.deal === me.deal && o.category === me.category && o.status.state === 'available' && o.photosFolder && close(o))
    .map(o => {
      let s = 0;
      if (o.area.toLowerCase().split(/[\s,]+/).some(w => words.has(w))) s += 3;
      if (o.zone && o.zone === me.zone) s += 2;
      if (me.price.inr && o.price.inr && Math.abs(o.price.inr - me.price.inr) / me.price.inr < 0.15) s += 1;
      if (o.typeLabel === me.typeLabel) s += 1;
      return { o, s };
    }).sort((a, b) => b.s - a.s).slice(0, n).map(x => x.o);
}
