// Pitch to matching clients — homes-assets/pitch.js against real Inventory rows (tests/fixtures/
// pitch-rows.json: the sheet's own wording for nine listings, photo and brochure links removed).
// Set PITCH_ROWS=<rows.json> (header row + rows, as the sheet returns them) to also check every
// row of a full sheet export against the same rules. No network.
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { toListing, rowObject } from '../homes-assets/model.js';
import { pitchFor, pitchForProperty, rowFromProperty, toListingOf, ASK, PAGE } from '../homes-assets/pitch.js';

const rows = JSON.parse(readFileSync(new URL('./fixtures/pitch-rows.json', import.meta.url), 'utf8'));
const P = code => pitchFor(toListing(rows[code]));
let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error('✗', name); throw e; } };

// The rules every pitch keeps, whatever the listing.
function rules(code, p) {
  assert.ok(p.lines.length >= 2 && p.lines.length <= 4, `${code}: 2–4 lines, got ${p.lines.length}`);
  assert.ok(p.lines[0].startsWith('We have '), `${code}: opens with "We have"`);
  assert.ok(!/undefined|NaN|null|\[object/.test(p.text), `${code}: no programming leftovers`);
  assert.ok(!/(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}/.test(p.text), `${code}: no phone number`);
  assert.ok(!/\b6\d{2}\s?\d{3}\b/.test(p.text.replace(/₹[\d,.]+/g, '')), `${code}: no PIN code`);
  assert.ok(!/\b(?:door|flat|plot)\s*no\b|#\s*\d/i.test(p.text), `${code}: no door number`);
  assert.ok(!/\n/.test(p.oneLine), `${code}: one line has no line break`);
  assert.ok(!/\s{4,}|\t/.test(p.oneLine), `${code}: one line has no run of spaces (Meta refuses them in a template variable)`);
  assert.ok(p.text.includes('\n\n' + ASK), `${code}: the question after a blank line`);
  assert.ok(p.link ? p.text.endsWith(`Photos: ${p.link}`) : p.text.endsWith(ASK), `${code}: the link (when there is a page) after the question`);
  assert.ok(!/demolition|in progress|vegetarian|gross yield/i.test(p.text), `${code}: no drawback or yield of our own in a broadcast`);
  assert.ok(!p.lines.slice(1).some(l => /\bminimum\b|\bmust be\b/i.test(l)), `${code}: a deal condition only ever in line 1`);
  assert.ok(p.lines.every(l => /[.!?]$/.test(l)), `${code}: every line ends a sentence`);
  assert.ok(!/ ,|,,|\.\./.test(p.text.replace(/https?:\S+/g, '')), `${code}: clean punctuation`);
  assert.ok(p.lines.every(l => l.length <= 170), `${code}: no line runs on`);
}

t('every fixture keeps the rules', () => { for (const code of Object.keys(rows)) rules(code, P(code)); });

t('the owner\'s house style: what and where, size, price, why, link, question', () => {
  const p = P('ANNE002');
  assert.deepEqual(p.lines, [
    'We have a 3 BHK villament in Anna Nagar East.',
    'Built-up area is around 1,920 sq ft, east facing, semi-furnished, ready to move in.',
    'Price is ₹4 crore, negotiable.',
    'Private terrace with full access.'   // never the sheet's add-on line (owner, 7 Dec 2026: no solar panels)
  ]);
  assert.equal(p.link, PAGE + 'ANNE002');
  assert.equal(p.text, [...p.lines, '', ASK, `Photos: ${PAGE}ANNE002`].join('\n'));
  assert.equal(p.warn, '');
});

t('a building name, the street, the land share and the extras', () => {
  const p = P('NGMA001');
  assert.match(p.lines[0], /^We have a 3 BHK apartment in Radiance Maraikayar Manor, on KNK Road, Nungambakkam .*, on the 2nd floor\.$/);
  assert.match(p.lines[1], /with 1,200 sq ft UDS/);
  assert.equal(p.lines[2], 'Price is ₹5.50 crore, negotiable, plus registration.');
});

t('a leased investment leads its "why" with what it earns', () => {
  const p = P('SALC0001');
  assert.match(p.lines[0], /^We have a commercial building on Arcot Road, Saligramam \(3 minutes from Saligramam Metro\)\.$/);
  assert.equal(p.lines[3], 'Already leased at about ₹2 lakh a month.');
});

t('rent says rent, and the maintenance', () => {
  const p = P('KOTI0002');
  assert.match(p.lines[0], /for rent in Karpagambal Nagar, Kottivakkam, ECR\.$/);
  assert.equal(p.lines.find(l => /^Rent/.test(l)), 'Rent is ₹38,000 a month, plus ₹4,000 maintenance.');
});

t('a plotted layout, a project with many configurations', () => {
  assert.match(P('ADRM0003').lines[0], /^We have plots in a 223-plot layout in /);
  assert.match(P('ADRM0003').lines[2], /^Prices start from ₹78 lakh\.$/);
  const pr = P('PRPG0001');
  assert.match(pr.lines[0], /^We have 2, 3 & 4 BHK apartments in Prestige Pallavaram Gardens/);
  assert.match(pr.lines[1], /^Possession June 2029\.$/);
});

t('land that comes with a house is not "plots"', () => {
  assert.match(P('SHNL001').lines[0], /^We have [\d,]+ sq ft of land with an existing independent house in Shenoy Nagar\.$/);
});

t('a condition of the deal moves up into line 1, never disappears', () => {
  const L = toListing({ ...rows.KOTI0002, code: 'X1', highlights: 'Minimum 4 apartments must be leased together, 3 balconies' });
  const p = pitchFor(L);
  assert.match(p.lines[0], / — minimum 4 apartments must be leased together\.$/);
  assert.ok(!p.lines.slice(1).some(l => /minimum/i.test(l)));
});

t('the nearest named metro wins, within 2 km', () => {
  assert.match(P('ANR003').lines[0], /\(800 m from Thirumangalam Metro\)/);
});

t('sold or under offer is flagged, not hidden', () => {
  assert.match(P('MYLA001').warn, /sold/i);
});

t('a dashboard property gives the same pitch as its sheet row', () => {
  const r = rows.ANNE002;
  const property = {
    id: 'x', propertyCode: r.code, name: r.title, zone: r.zone, location: r.location, config: r.config,
    type: r.compound.split('|')[0].trim(), saleType: (r.compound.split('|')[1] || '').trim(),
    constructionStage: (r.compound.split('|')[2] || '').trim(), possession: (r.compound.split('|')[3] || '').trim().replace(/^-$/, ''),
    propertyAge: (r.compound.split('|')[4] || '').trim(), availability: r.availability, startingPrice: r.price, pricePerSqft: r.rate || '',
    totalLandArea: r.land || '', sqftRange: r.builtUp || '', superBuiltupArea: r.superBuiltUp || '', carpetArea: r.carpet || '', uds: r.uds || '',
    totalUnits: r.units || '', totalTowers: r.towers || '', totalFloors: r.floors || '', floorNo: r.floorNo || '', facing: r.facing || '',
    bathrooms: r.baths || '', parking: r.parkingNo || '', parkingType: r.parkingType || '', furnishing: r.furnishing || '',
    cornerUnit: r.corner || '', vastu: r.vastu || '', powerBackup: r.power || '', nearbyLandmark: r.landmarks || '', connectivity: r.metro || '',
    approval: r.approval || '', highlights: r.highlights || '', amenities: r.amenities || ''
  };
  assert.equal(rowFromProperty(property).code, 'ANNE002');
  assert.equal(pitchForProperty(property).text, P('ANNE002').text);
});

t('a Shoot-board card not in the inventory: no page link, never a name', () => {
  const p = pitchFor(toListingOf({ location: 'Anna Nagar West, Chennai', config: '3 BHK', price: '2.5 Cr', compound: 'Apartment', builtUp: '1450' }));
  assert.equal(p.link, '');
  assert.ok(!/Photos:/.test(p.text) && p.text.endsWith(ASK));
  assert.equal(p.lines[0], 'We have a 3 BHK apartment in Anna Nagar West.');
  assert.equal(p.lines[2], 'Price is ₹2.50 crore.');
  rules('card', p);
  const bare = pitchFor(toListingOf({ location: 'Velachery', price: '45,000 per month', availability: 'For rent' }));
  assert.equal(bare.lines.find(l => /^Rent/.test(l)), 'Rent is ₹45,000 a month.');
});

// Optional: a whole sheet export.
const all = process.env.PITCH_ROWS;
if (all && existsSync(all)) {
  t('every row of the full sheet keeps the rules', () => {
    const [h, ...rest] = JSON.parse(readFileSync(all, 'utf8'));
    let k = 0;
    for (const r of rest.map(x => rowObject(h, x)).filter(x => x.code)) { rules(r.code, pitchFor(toListing(r))); k++; }
    assert.ok(k > 50, `only ${k} rows`);
  });
}

console.log(`pitch: ${n} groups OK`);
