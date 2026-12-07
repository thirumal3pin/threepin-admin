// ═══════ Pitch to matching clients ═══════
// A short WhatsApp message about one property, for the clients it matches (owner, 7 Dec 2026:
// "for every property I add, have, get — a 3 to 4 line message to send to the matching clients …
// work like a marketing team who wants to retarget the old leads when a matching property is found").
//
// The owner's own example is the house style:
//   We have two 4 BHK apartments in the same brand new building, on the 5th floor of 5 floors, in
//   Anna Nagar (5 minutes from Thirumangalam Metro).
//   Built-up area is around 3050 sq ft.
//   Price is 6.1 crores plus other charges and registration.
//
//   Would you like to see the details? It matches your preferred requirement.
//
// So: what and where → size and the facts a buyer filters on → price → one reason it stands out →
// the page link → a question that asks for a reply (a reply opens WhatsApp's 24-hour window).
//
// Pure: built on the landing-page listing model (homes-assets/model.js), so it gets the same
// hygiene for free — no door numbers, no phone numbers, tidy units — and says what the /p/<CODE>
// page says. Checked against every Inventory row by tests/pitch.test.mjs.

import { toListing, grouped, clean } from './model.js';

export const PAGE = 'https://admin.threepin.in/p/';
export const ASK = 'Would you like to visit, or see more details? It matches your requirement.';

const an = w => (/^(?:[aeiou]|8|11\b|18\b)/i.test(String(w).trim()) ? 'an' : 'a');
const cap = s => (s ? s[0].toUpperCase() + s.slice(1) : s);
const end = s => String(s).trim().replace(/[\s,;:–-]+$/, '').replace(/([^.!?])$/, '$1.');
const fact = (L, k) => (L.facts.find(f => f.k === k) || {}).value || '';
const words = s => String(s).trim().split(/\s+/).filter(Boolean);
const titleWords = s => String(s).replace(/\b([a-z])([a-z]+)\b/g, (m, a, b) => (m.length > 2 && !/^(and|of|the|to|on|in)$/.test(m) ? a.toUpperCase() + b : m));
const MONTHS = /^(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t(ember)?)?|oct(ober)?|nov(ember)?|dec(ember)?)$/i;

// The sheet's highlights are often Title Case ("Premium Gated Community"). In a chat message that
// reads like a brochure, so everyday words go lower case; names stay as written ("Kohler", "TIDEL
// Park", "Bay of Bengal") because only the words on this list are touched.
const COMMON = new Set(('a about above access across air all along amenities an and apartment apartments approx area areas at available ' +
  'balcony balconies bath bathroom bathrooms be bedroom bedrooms between big biggest both building buildings by car ceiling centre ' +
  'centres close clubhouse community complete completely connectivity connecting construction convenient corner corporate covered currently ' +
  'daily dedicated design development direct double duplex each early easy elevated elevator entrance every excellent exclusive expansive ' +
  'facing family features fittings floor floors flooring for from front full fully furnished garden gated grand great ground gym ' +
  'height high home homes house ideal in independent individual into is it its kitchen lake land large last layout layouts left level ' +
  'lift lifestyle light living loft low luxury main maintained master modern modular multi natural near nearby new next north of offices ' +
  'old on one only open or outdoor over panoramic parking per plot plots pool power premium prime private privacy property quiet rare ' +
  'ready residential residences retail road roads room rooms rooftop row secure secured separate servant shops showrooms side single ' +
  'sky south space spacious storage street structure suitable suite swimming terrace terraces the theatre thoughtfully to top total tower ' +
  'towers unit units utility view views villa villas wall walls wardrobes well west east wide wing with wood wooden ' +
  'rise density style convenience timeline contractor conditioners conditioner sides boutiques bridge plotted cut brick ' +
  'architecture potential rental income office healthcare practice consulting firms establishments professional commercial use ' +
  'refurbished restaurants cafes tenants vegetarian vegetarians soul coastal sea backwater backwaters acres acre extent themed first second ' +
  'third development launch benefits selection preferred early bird signature located inside location peaceful marble handcrafted ' +
  'boutique wire setting surrounded greenery green spaces roof doors door windows window hall halls dining puja pooja prayer study ' +
  'family families children kids play senior citizens jogging track walking court courts badminton tennis gated villament cctv security ' +
  'surveillance hour hours backup generator water supply borewell near designed clinic clinics ' +
  'walkable distance minutes mins away road frontage facing opens directly leased lease leasing ready move plates floorplates frontage ' +
  'ventilation small comfort destinations destination fine developing investment zone management solar rainwater site clear title ' +
  'connected hubs malls feet businesses services large shopping dining opportunity opportunities joint furniture interiors including').split(' '));
function soften(s) {
  const ws = words(s).filter(w => /^[A-Za-z]{3,}/.test(w));
  const caps = ws.filter(w => /^[A-Z][a-z]/.test(w)).length;
  if (!ws.length || caps / ws.length < 0.6) return s;
  return s.replace(/(^|[\s(/-])([A-Z])([a-z]+)\b/g, (m, a, b, c, i) => (i === 0 || !COMMON.has((b + c).toLowerCase()) ? m : a + b.toLowerCase() + c))
    .replace(/^([A-Z][a-z]+)-([A-Z])([a-z]+)/, (m, a, b, c) => (COMMON.has((b + c).toLowerCase()) ? `${a}-${b.toLowerCase()}${c}` : m));
}
const lowerWords = s => String(s).replace(/(^|[\s(/-])([A-Z])([a-z]+)/g, (m, a, b, c) => a + b.toLowerCase() + c);

// ── where ────────────────────────────────────────────────────────────────────
const STREET = /\b(road|rd|street|st|avenue|salai|lane|high road|main road|cross street|link road|nagar main road)\.?$/i;
const NEAR = /^(near|next to|close to|opp(?:osite)?\.?|behind|adjacent to|beside|off|bang on)\b\s*/i;

// "Anna Nagar East", "on KNK Road, Nungambakkam", "near Luz Corner, Mylapore" — never a long
// address line or a PIN code.
function placeOf(L) {
  const seen = new Set();
  let parts = String(L.area || L.zone || '').replace(/[-–,\s]*\b6\d{2}\s?\d{3}\b/g, '').replace(/\s*\([^)]*\)/g, '')
    .split(',').map(s => s.trim()).filter(s => s && !/^chennai$/i.test(s) && !seen.has(s.toLowerCase()) && seen.add(s.toLowerCase()));
  if (parts.join(', ').length > 38) {
    const locality = [...parts].reverse().find(p => !STREET.test(p) && !NEAR.test(p) && p.length <= 30);
    parts = [locality || parts[parts.length - 1]];
  }
  const place = parts.join(', ').replace(/\s*\/\s*/g, ' / ').replace(/,\s*bang on\b/i, ', right on')
    .replace(/,\s*(Near|Next to|Close to|Opposite)\b/g, (m, w) => ', ' + w.toLowerCase());
  if (!place) return '';
  const near = place.match(NEAR);
  if (near) return /^bang on/i.test(near[0]) ? place.replace(NEAR, 'on ') : place.replace(NEAR, m => m.toLowerCase().replace(/^opp\.?\s*/, 'opposite ').replace(/^close to\s*/, 'near ').replace(/\s*$/, ' '));
  return `${STREET.test(parts[0]) && parts.length > 1 ? 'on' : 'in'} ${place}`;
}

// Metro: "Thirumangalam metro station in 1.5 km" → "1.5 km from Thirumangalam Metro"; "3 minutes
// from Saligramam Metro Station" → "3 minutes from Saligramam Metro"; "Near Thirumangalam Metro
// Station" → "near Thirumangalam Metro". Only a named station within about 2 km earns the bracket.
function metroNote(L) {
  const best = [];
  for (const clause of String(L.metro || '').split(/[;,]|\.\s/)) {
    const c = clause.trim();
    const mm = c.match(/^(.*?)\bmetro\b/i);
    if (!mm) continue;
    let name = mm[1].replace(/^.*\b(?:from|to|near|close to|between|access to|walkable distance to|walking distance to)\s+/i, '')
      .replace(/\b(?:\d+(?:\.\d+)?\s*(?:m|km|mins?|minutes))\b/gi, '').trim();
    const up = /\b(upcoming|upcming|proposed|coming)\b/i.test(c);
    name = name.replace(/\b(the|upcoming|upcming|proposed)\b/gi, '').replace(/\s{2,}/g, ' ').trim();
    if (!name || !/^[A-Za-z][A-Za-z.' ]{1,30}$/.test(name) || words(name).length > 4 || /^(near|close|and|the)$/i.test(name)) continue;
    const station = titleWords(name).replace(/\bAgdms\b/, 'AGDMS');
    const d = c.match(/(\d+(?:\.\d+)?)\s*(km|m|mins?|minutes)\b/i);
    let metres, text;
    if (d) {
      const n = Number(d[1]), u = d[2].toLowerCase();
      metres = u === 'km' ? n * 1000 : u === 'm' ? n : n * 250;
      const dist = /^min/.test(u) ? `${d[1]} minute${n === 1 ? '' : 's'}` : `${d[1]} ${u}`;
      text = `${dist} from ${up ? 'the upcoming ' : ''}${station} Metro`;
    } else if (/walk/i.test(c)) { metres = 400; text = `walking distance to ${up ? 'the upcoming ' : ''}${station} Metro`; }
    else if (/\b(near|close to)\b/i.test(c)) { metres = 900; text = `near ${up ? 'the upcoming ' : ''}${station} Metro`; }
    else continue;
    best.push({ metres, text });
  }
  const pick = best.filter(b => b.metres <= 2000).sort((a, b) => a.metres - b.metres)[0];
  return pick ? pick.text : '';
}

// "2nd Floor" → "on the 2nd floor"; with "5" floors in the building → "on the 2nd floor of 5".
function floorPhrase(L) {
  const f = fact(L, 'floorNo');
  if (!f || L.category === 'land') return '';
  const m = f.match(/^(ground|\d{1,2}(?:st|nd|rd|th))(?:\s+floor)?$/i);
  if (!m) return '';
  const total = fact(L, 'floors').match(/^(\d{1,2})(?:\s+floors?)?$/i);
  const which = m[1].toLowerCase();
  return `on the ${which} floor${total && which !== 'ground' && Number(total[1]) > 1 ? ` of ${total[1]}` : ''}`;
}

// ── what ─────────────────────────────────────────────────────────────────────
// Several configurations ("2, 3 & 4 BHK", "3 BHK / 4 BHK") read as a project, in the plural.
const isMulti = config => /\d[^,&/|]*(?:,|&|\/|\||\band\b)\s*\d/.test(config) || /\bBHK\b.*\bBHK\b/.test(config) || /options/i.test(config);
const landN = L => Number((fact(L, 'land').match(/^[\d,]+/) || ['0'])[0].replace(/,/g, ''));
const isPlots = L => L.category === 'land' && !/\bwith\b/i.test(L.typeLabel) && (/\bplots\b|^plot$/i.test(`${L.typeLabel} ${L.config}`) || L.price.kind === 'sqft' || landN(L) > 43560);

function whatPhrase(L) {
  const type = lowerWords(L.typeLabel || '').replace(/\s*\(.*?\)\s*/g, ' ').trim() || 'property';
  let config = String(L.config || '').replace(/\s*\((?![^)]*BHK)[^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
  const aside = (config.match(/\s*\(([^)]*BHK[^)]*)\)/) || [])[1] || '';
  config = lowerWords(config.replace(/\s*\([^)]*\)/, '')).replace(/\bbhk\b/gi, 'BHK').replace(/\s*\|\s*/g, ' / ');
  const baths = (config.match(/\s*\+\s*(\d)\s*t\b/i) || [])[1];
  if (baths) config = config.replace(/\s*\+\s*\d\s*t\b/i, '');
  const withBaths = baths ? ` with ${baths} bathrooms` : '';
  const fresh = L.isNew && L.ready ? 'brand new ' : '';
  if (L.category === 'land') {
    const land = fact(L, 'land').replace(/\s*\(.*\)$/, '');
    const plots = (String(L.config).match(/^(\d+)\s+plots?$/i) || [])[1];
    if (plots === '2') return `a double plot${land ? ` of ${land}` : ''}`;
    if (isPlots(L)) return plots && Number(plots) > 2 ? `plots in a ${plots}-plot layout` : 'plots';
    // "Land with Building": when line 2 says "It comes with an existing building of …", line 1 just says land.
    if (/\bwith\b/i.test(type) && !fact(L, 'builtUp')) return `${land ? `${land} of ` : ''}${type.replace(/^land\s*\/\s*plot/, 'land').replace(/\bwith (?!an? )(\w+)/, (m, w) => `with ${an(w)} ${w}`)}`;
    return land ? `${land} of land` : 'land';
  }
  if (L.category === 'commercial') {
    const t = /^commercial$/i.test(type) ? 'commercial property' : type;
    return `${an(fresh || t)} ${fresh}${t}`;
  }
  if (isMulti(config)) return `${config} ${type}s${aside ? ` (${aside})` : ''}`.replace(/(house|villa)ss$/, '$1s');
  const what = `${config ? config + ' ' : ''}${type}`;
  return `${an(fresh || what)} ${fresh}${what}${withBaths}${aside ? ` (${aside})` : ''}`;
}

// The name a buyer would recognise ("Radiance Maraikayar Manor", "Brigade Icon"), but never a
// title that is really a description ("Exclusive 3 BHK Villament for Sale", "AP Plots") or a
// builder's company name ("BSR Builders").
function projectName(L) {
  const t = clean(L.title).replace(/\s+by\s+.*$/i, '').split(/,|\s+[-–]\s+/)[0].trim();
  if (!t || t.length > 36 || /[|/]/.test(t) || /\d|\bbhk\b|\bfor\s+(sale|rent|lease)\b|plots?|villa|apartment|house|flat|land|commercial|office|space|building|premium|exclusive|luxury|duplex|penthouse|builders?|developers?|constructions?|promoters?|housing|ventures|realty|estates?|properties|homes|bungalows?|lease|corporate|\b(sale|rent|resale|new|ready|individual|independent)\b/i.test(t)) return '';
  if (L.area && L.area.toLowerCase().includes(t.toLowerCase())) return '';
  return t;
}

// A condition of the deal ("Minimum 4 apartments must be leased together") is kept out of the
// "why" line — and so it must go into line 1, or a family wanting one flat replies for nothing.
const CONDITION = /\bminimum\b|\bmust be\b|\bat least\b/i;
const conditionOf = L => { const c = L.highlights.find(h => CONDITION.test(h)); return c ? c.trim().replace(/\.$/, '').replace(/^(\w)/, m => m.toLowerCase()) : ''; };

function lineOne(L) {
  const metro = metroNote(L);
  const floor = floorPhrase(L);
  const deal = L.deal === 'rent' ? (L.category === 'commercial' ? ' for lease' : ' for rent') : '';
  const name = projectName(L);
  let place = placeOf(L);
  if (name && place) place = place.replace(new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')},?\\s*`, 'i'), '').replace(/^(in|on|near)\s*$/, '');
  const where = name ? ` in ${name}${place ? `, ${place.replace(/^in\s+/, '')}` : ''}` : place ? ` ${place}` : '';
  const cond = conditionOf(L);
  return end(`We have ${whatPhrase(L)}${deal}${where}${metro ? ` (${metro})` : ''}${floor ? `, ${floor}` : ''}${cond ? ` — ${cond}` : ''}`);
}

// ── size and facts ───────────────────────────────────────────────────────────
// "1250 to 2200" → "1,250 to 2,200 sq ft"; "2 BHK – 1,015 | 3 BHK – 1,320" → "2 BHK 1,015 sq ft,
// 3 BHK 1,320 sq ft"; a single figure → "around 2,074 sq ft".
function sizeText(v) {
  let s = String(v).replace(/\s*\([^)]*\)/g, '').replace(/^approx\.?\s*/i, '').trim();
  s = s.replace(/\b(\d{4,})(?:\.\d+)?\b/g, (m, d) => grouped(Number(d))).replace(/\b(\d{1,3}(?:,\d{3})*)\.\d+\b/g, '$1');
  s = s.replace(/\s*\|\s*/g, ', ').replace(/(BHK)\s*[-–:]\s*/g, '$1 ');
  const single = /^[\d,]+\+?(?:\s*sq ft)?$/.test(s);
  if (/BHK/.test(s)) s = s.replace(/([\d,]+)(?!\s*sq ft)(?=,|$)/g, '$1 sq ft');
  else if (!/sq ft|grounds?|acres?|cents?/i.test(s)) s += ' sq ft';
  return { text: s.replace(/\s*–\s*/g, ' to ').replace(/\s+sq ft(\s+to\s+[\d,]+\s+sq ft)/, '$1'), single };
}

function lineTwo(L) {
  const bits = [];
  const builtUp = fact(L, 'builtUp'), land = fact(L, 'land'), uds = fact(L, 'uds'), carpet = fact(L, 'carpet');
  const say = (label, v) => { const z = sizeText(v); return /BHK/.test(z.text) ? `${label}: ${z.text}` : `${label} is ${z.single ? (/\+/.test(z.text) ? 'over ' : 'around ') : ''}${z.text.replace(/\+(?= sq ft)/, '')}`; };
  if (L.category === 'land') {
    if (builtUp && /existing|house|building/i.test(`${builtUp} ${L.typeLabel}`)) bits.push(say('It comes with an existing building of', builtUp).replace(' of is ', ' of ').replace('of: ', 'of '));
  } else if (builtUp) {
    bits.push(say('Built-up area', builtUp));
    if (L.category === 'commercial' && land) bits.push(`on ${sizeText(land).single ? 'around ' : ''}${sizeText(land).text} of land`);
  } else if (carpet) bits.push(say('Carpet area', carpet));
  // The land share is worth saying — unless the "more land than floor" line below says it already.
  if (L.category === 'residential' && uds && L.deal === 'sale' && bits.length && !L.points.some(p => /share of the land/.test(p.body)))
    bits.push(`with ${sizeText(uds).text} UDS`);
  const extras = [];
  const facing = fact(L, 'facing');
  if (/^(north|south|east|west)(?:[\s-]?(?:east|west))?$/i.test(facing)) extras.push(`${facing.toLowerCase()} facing`);
  const furn = fact(L, 'furnishing').toLowerCase();
  if (L.category !== 'land' && furn && furn.length <= 20 && (furn !== 'unfurnished' || L.deal === 'rent')) extras.push(furn);
  if (L.category === 'land') {
    const stage = fact(L, 'status');
    if (/ready (to|for) construct/i.test(stage)) extras.push('ready for construction');
  } else if (L.ready) {
    if (!(L.isNew && L.ready)) extras.push(L.deal === 'rent' ? 'ready to move in' : 'ready to move in');
  } else {
    const poss = fact(L, 'possession');
    if (poss) {
      let p = poss.replace(/\b([A-Za-z]+)\b/g, w => (MONTHS.test(w) ? cap(w.toLowerCase()) : w.toLowerCase())).replace(/\s*handover\s*/i, ' ').trim();
      if (/^\d/.test(p) && /month/.test(p)) p = `in ${p}`;
      extras.push(`${L.deal === 'rent' ? 'available' : 'possession'} ${p}`);
    } else {
      const stage = fact(L, 'status').toLowerCase();
      if (stage && stage.length <= 24 && !/demolition/.test(stage)) extras.push(stage);
    }
  }
  const uniq = [...new Set(extras)];
  if (!bits.length && !uniq.length) return '';
  const head = bits.join(' ');
  return end(head ? `${head}${uniq.length ? ', ' + uniq.join(', ') : ''}` : cap(uniq.join(', ')));
}

// ── price ────────────────────────────────────────────────────────────────────
function lineThree(L) {
  const p = L.price;
  const word = L.deal === 'rent' ? 'Rent' : 'Price';
  if (p.onRequest) return `${word} on request — happy to share it on a call.`;
  const figure = p.headline.replace(/^From /, 'from ');
  const notes = p.notes.map(n => n.toLowerCase()
    .replace(/^\+ registration$/, 'plus registration').replace(/^\+ gst$/, 'plus GST').replace(/^\+ maintenance$/, 'plus maintenance')
    .replace(/^\+ (₹[\d,]+) maintenance$/, 'plus $1 maintenance').replace(/^registration included$/, 'including registration')
    .replace(/^gst included$/, 'including GST').replace(/^pre-launch price$/, 'a pre-launch price'));
  const lead = /^from /.test(figure) ? (isMulti(String(L.config || '')) || L.category === 'land' ? `${word}s start ${figure}` : `${word} starts ${figure}`) : `${word} is ${figure}`;
  return end(`${lead}${notes.length ? ', ' + notes.join(', ') : ''}`);
}

// ── one reason it stands out ─────────────────────────────────────────────────
// In the sheet's own words, and only when it says something the other lines don't.
const SKIP = /metro|ready to move|brand new|facing|vastu|sq\.? ?ft|pric|\brate\b|rera|brochure|\bhold\b|maintenance|^land area|^uds\b|percent|^\d+\s+bedrooms?$|^option\b|units? available on|corpus/i;
// A broadcast leads with a reason to buy — never a condition, a works-in-progress note or a drawback.
const NEGATIVE = /demolition|in progress|plastering|under construction|passage|timeline|minimum|\bmust\b|vegetarian|non-veg|\bonly\b.*\b(preferred|allowed)\b|tenants? only|bachelors?|\bno\s+(pets|bachelors)|\bF\d\b|existing furniture|as shown/i;
const MONEY = /₹|\brs\.?\s?\d|\b\d+(\.\d+)?\s*(cr|crores?|lakhs?|lacs?)\b/i;
function lineFour(L, said) {
  const s = said.toLowerCase();
  const fresh = x => x && x.length <= 110 && !words(x).filter(w => w.length > 4).every(w => s.includes(w.toLowerCase().replace(/[^a-z0-9]/g, '')));
  const income = L.points.find(p => /income/i.test(p.title));
  // What it earns, in rupees — never a yield of our own working out.
  if (income) { const m = income.body.match(/Leased at about (₹[\d.,]+ (?:crore|lakh)?\s*a month|₹[\d,]+ a month)/); return m ? `Already leased at about ${m[1].replace(/\s+/g, ' ')}.` : ''; }
  // "Your own terrace": the line itself only — not the sheet's add-on about the same space
  // ("Terrace provision for solar panel installation"; owner, 7 Dec 2026: not in the pitch).
  const own = L.points.find(p => /^your own/i.test(p.title));
  const ownLine = own ? own.body.split(/\.\s+/)[0] : '';
  if (ownLine && fresh(ownLine) && ownLine.length <= 120) return end(soften(ownLine));
  for (const p of L.points) if (!/metro|brand new|facing|income/i.test(p.title) && fresh(p.body) && !NEGATIVE.test(p.body)) return end(p.body);
  const forHome = L.category === 'residential' && L.deal === 'sale';
  const hs = L.highlights.map(h => soften(h.trim())).filter(h => words(h).length >= 3 && !SKIP.test(h) && !NEGATIVE.test(h)
    && !(forHome && /^(ideal|suitable)\b/i.test(h)) && (!MONEY.test(h) || /income/i.test(h)) && fresh(h)
    && (words(h).some(w => /^[a-z]{4,}/.test(w)) || /^(close to|near|next to|opposite|walking distance)\b/i.test(h)) && !/\bside\s+\d+\s*ft\b/i.test(h));
  if (!hs.length) return '';
  // One reason, whole: two sheet fragments side by side read like a list, not a sentence.
  // The first with some substance wins (four words or more) — the sheet lists its best first.
  const pick = hs.find(h => words(h).length >= 4) || hs[0];
  return end(cap(pick));
}

/**
 * The pitch for one listing.
 * @param {object} L   a listing from toListing()
 * @returns {{ text: string, oneLine: string, lines: string[], link: string, warn: string }}
 *   text: the WhatsApp message (line breaks kept); oneLine: the same with no line breaks, for a
 *   WhatsApp template variable (Meta refuses a variable with a new line in it); warn: why this
 *   property should not be pitched right now ('' when it can be).
 */
export function pitchFor(L) {
  const one = lineOne(L), two = lineTwo(L), three = lineThree(L);
  const four = lineFour(L, [one, two, three].join(' ').replace(/[^\w\s]/g, ''));
  const body = [one, two, three, four].filter(Boolean);
  const link = L.code ? PAGE + encodeURIComponent(L.code) : '';
  const tail = link ? [`Photos: ${link}`] : [];
  const text = [...body, '', ASK, ...tail].join('\n');
  const oneLine = [...body, ASK, ...tail].join(' ');
  const warn = L.status.state === 'sold' ? 'Marked sold in the Inventory sheet — not one to pitch.'
    : L.status.state === 'rented' ? 'Marked rented out in the Inventory sheet — not one to pitch.'
    : L.status.state === 'hold' ? 'Under offer — check with the office before you pitch it.' : '';
  return { text, oneLine, lines: body, link, warn };
}

// From a dashboard `properties` record (the fields api/_inventory-shared.js writes) back to the
// sheet row the model reads, so the dashboard pitches exactly what the landing page shows.
export function rowFromProperty(p) {
  const x = p.sheetExtras || {};
  const v = k => (p[k] == null ? '' : String(p[k]));
  const stage = v('constructionStage') || (p.status === 'Ready to Move' ? 'Ready to Move' : '');
  return {
    code: v('propertyCode'), title: v('name'), zone: v('zone'), location: v('location'), config: v('config'),
    compound: [v('type'), v('saleType'), stage, v('possession'), v('propertyAge')].join(' | '),
    availability: v('availability'), price: v('startingPrice'), rate: v('pricePerSqft'),
    land: v('totalLandArea'), builtUp: v('sqftRange'), superBuiltUp: v('superBuiltupArea'), carpet: v('carpetArea'), uds: v('uds'),
    units: v('totalUnits'), towers: v('totalTowers'), floors: v('totalFloors'), floorNo: v('floorNo'), facing: v('facing'),
    baths: v('bathrooms'), parkingNo: v('parking'), parkingType: v('parkingType'), furnishing: v('furnishing'),
    corner: v('cornerUnit'), vastu: v('vastu'), power: v('powerBackup'), landmarks: v('nearbyLandmark'), metro: v('connectivity'),
    approval: v('approval'), highlights: v('highlights'), amenities: v('amenities'), photos: v('photosLink'), brochure: v('brochureLink'),
    instagram: String(x.Instagram_URL || ''), cover: String(x.Cover_Photo || '')
  };
}

export const pitchForProperty = p => pitchFor(toListing(rowFromProperty(p)));
// A sheet-shaped row that is not (yet) an Inventory property — a Shoot-board card. No code, no page link.
export const toListingOf = row => toListing({ ...Object.fromEntries(Object.keys(rowFromProperty({})).map(k => [k, ''])), ...row });

// The property's public facts, one per line, for the AI rewrite (api/_pitch.js): exactly what the
// /p/<CODE> page may show — no owner, no address beyond the area, no phone numbers.
export function factsFor(L) {
  const out = [];
  const add = (k, v) => { v = String(v || '').trim(); if (v) out.push(`${k}: ${v}`); };
  add('Listing', L.headline);
  add('Type', `${L.typeLabel} (${L.category}), ${L.deal === 'rent' ? 'for rent / lease' : 'for sale'}`);
  add('Area', L.area);
  add('Price', L.price.onRequest ? 'on request' : [L.price.headline, ...L.price.notes].join(', '));
  if (L.price.variants && L.price.variants.length) add('Price by unit', L.price.variants.join(' | '));
  for (const f of L.facts) add(f.label, f.value);
  add('Metro', L.metro);
  (L.landmarks || []).slice(0, 4).forEach(x => add('Nearby', x));
  (L.points || []).forEach(p => add(p.title, p.body));
  (L.highlights || []).forEach(h => add('Highlight', h));
  if (L.amenities && L.amenities.length) add('Amenities', L.amenities.join(', '));
  add('Status', L.status && L.status.label);
  return out;
}
export const factsForProperty = p => factsFor(toListing(rowFromProperty(p)));
