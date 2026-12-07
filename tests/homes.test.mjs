// Property landing pages — the listing model (homes-assets/model.js) against the sheet's real
// wording, and the page renderer's privacy and WhatsApp rules. No network.
import assert from 'node:assert/strict';
import { parsePrice, toListing, safeAddress, splitList, scrub, area, inr, similar } from '../homes-assets/model.js';
import { renderPage, orderPhotos, roomRank } from '../api/_homes.js';

let n = 0;
const t = (name, fn) => { fn(); n++; };

t('prices: the forms the sheet uses', () => {
  const h = (raw, deal) => parsePrice(raw, deal).headline;
  assert.equal(h('₹4 Cr (Negotiable)'), '₹4 crore');
  assert.equal(h('₹5.5 Crores + Registration (Negotiable)'), '₹5.50 crore');
  assert.equal(h('₹75 Lakhs + Registration (Negotiable)'), '₹75 lakh');
  assert.equal(h('3,25,00,000 (Negotiable)'), '₹3.25 crore');
  assert.equal(h('Rs.3.90 Cr (Negotiable)'), '₹3.90 crore');
  assert.equal(h('4.2 Cr'), '₹4.20 crore');
  assert.equal(h('₹5.17 Cr - ₹5.33 Cr (All Inclusive)'), '₹5.17 – 5.33 crore');
  assert.equal(h('₹4.25 to ₹4.5 Cr (All Inclusive)'), '₹4.25 – 4.50 crore');
  assert.equal(h('₹44 Lakhs to ₹1.04 Cr'), '₹44 lakh – ₹1.04 crore');
  assert.equal(h('Rs.2.20 Cr Onwards (Registration Excluded)'), 'From ₹2.20 crore');
  assert.equal(h('Rs.31.2 Lakhs onwards (Rs.3,900/Sq.ft)'), 'From ₹31.2 lakh');
  assert.equal(h('₹5,299/Sq.ft (Plot rate)'), '₹5,299 per sq ft');
  assert.equal(h('₹11 Cr per Ground (Negotiable)'), '₹11 crore per ground');
  assert.equal(h('₹60,000/month + Maintenance', 'rent'), '₹60,000 a month');
  assert.equal(h('₹2.5 Lakhs/month', 'rent'), '₹2.5 lakh a month');
  assert.equal(h('Rent - ₹110 per Sq.ft + Maintenance / Per month', 'rent'), '₹110 per sq ft a month');
  assert.equal(h('2 BHK – ₹1.35 Cr onwards | 3 BHK – ₹1.50 Cr onwards'), 'From ₹1.35 crore');
});

t('prices: on request, never a phone number, never a code', () => {
  for (const raw of ['DM us to know price details and to site visit', 'For Price Please contact Mr. Swaminathan - 9884883370',
    'On Request : Contact Mr.Swaminathan 9884883370', 'ADRM0003', '', '----']) {
    const p = parsePrice(raw);
    assert.equal(p.onRequest, true, raw);
    assert.equal(p.headline, 'Price on request');
  }
});

t('price notes', () => {
  assert.deepEqual(parsePrice('₹6.85 Cr (Slightly Negotiable) + Registration').notes, ['Slightly negotiable', '+ Registration']);
  assert.deepEqual(parsePrice('Rs.6.30 Cr ( Incl. regn )').notes, ['Registration included']);
  assert.deepEqual(parsePrice('₹38,000/month + ₹4,000 Maintenance', 'rent').notes, ['+ ₹4,000 maintenance']);
  assert.deepEqual(parsePrice('₹2.35 Cr (All Inclusive)').notes, ['All inclusive']);
});

t('privacy: phone numbers and door numbers never reach a page', () => {
  assert.equal(scrub('Call 98848 83370 for keys'), 'Call for keys');
  assert.equal(safeAddress('Plot No. 1309, 13th Main Road, Anna Nagar, Chennai - 600040'), '13th Main Road, Anna Nagar, Chennai');
  assert.equal(safeAddress('Door No 5/2, 3rd Cross Street, Besant Nagar'), '3rd Cross Street, Besant Nagar');
  assert.equal(safeAddress('No. 14, College Road, Nungambakkam, Chennai 600006'), 'College Road, Nungambakkam, Chennai');
});

t('lists: split on items, not inside numbers or phrases', () => {
  assert.deepEqual(splitList('3 BHK Villament, 1,920 Sq.Ft. built-up, Spacious balcony, Exclusive community of like-minded, well-established residents'),
    ['3 BHK Villament', '1,920 sq ft built-up', 'Spacious balcony', 'Exclusive community of like-minded, well-established residents']);
  assert.deepEqual(splitList('Gym | Pool; Clubhouse (indoor, outdoor)'), ['Gym', 'Pool', 'Clubhouse (indoor, outdoor)']);
});

t('areas and money words', () => {
  assert.equal(area('1,920'), '1,920 sq ft');
  assert.equal(area('8,400 (3.5 Grounds)'), '8,400 sq ft (3.5 grounds)');
  assert.equal(area('Approx. 5.70 Grounds'), 'Approx. 5.70 grounds');
  assert.equal(area('----'), '');
  assert.equal(inr(16000000), '₹1.60 crore');
  assert.equal(inr(250000), '₹2.5 lakh');
});

const ROW = {
  code: 'ANNE002', title: 'Exclusive 3 BHK Villament for Sale - Anna Nagar East', zone: 'Chennai Central', location: 'Anna Nagar East, Chennai',
  config: '3 BHK', compound: 'Villament | Resale | Ready to Move | - | 16 Years', availability: 'Available', price: '₹4 Cr (Negotiable)',
  builtUp: '1,920', uds: '1,960', facing: 'East', parkingNo: '1', parkingType: 'Covered', furnishing: 'Semi-Furnished',
  landmarks: 'L BLock Anna Nagar East , Backside of Cafe Manana ',
  highlights: '3 BHK Villament, 1,920 Sq.Ft. built-up, 1,960 Sq.Ft. UDS, East-facing entrance, Spacious balcony, Private terrace with full access, Terrace provision for solar panel installation, Dedicated service area, 1 covered car park, Semi-furnished, Exclusive villament community of like-minded, well-established residents',
  amenities: 'Private Terrace, Balcony, Service Area, Covered Car Parking',
  photos: 'https://drive.google.com/drive/folders/13Ht_wLS5K_EOpj3_9G7eOEs_eercp4Cr?usp=sharing',
  brochure: 'https://drive.google.com/file/d/1mMsMQdbr7uREuRzYisep6l-vrxDehCeA/view?usp=sharing'
};

t('ANNE002: the villament reads right', () => {
  const L = toListing(ROW);
  assert.equal(L.headline, 'Exclusive 3 BHK Villament');
  assert.equal(L.area, 'Anna Nagar East');
  assert.equal(L.deal, 'sale'); assert.equal(L.category, 'residential');
  assert.equal(L.price.headline, '₹4 crore'); assert.deepEqual(L.price.notes, ['Negotiable']);
  assert.equal(L.perSqft, 20833);
  assert.deepEqual(L.points.map(p => p.title), ['More land than floor', 'Your own terrace']);
  // the facts already say BHK, sizes, facing, parking and furnishing — the list doesn't repeat them
  assert.deepEqual(L.highlights, ['Spacious balcony', 'Dedicated service area', 'Exclusive villament community of like-minded, well-established residents']);
  assert.deepEqual(L.landmarks, ['L Block Anna Nagar East', 'Behind Cafe Manana']);
  // every amenity is already said (terrace, balcony, service area, covered parking) — no section
  assert.deepEqual(L.amenities, []);
  assert.equal(L.facts.find(f => f.k === 'furnishing').value, 'Semi-furnished');
  assert.equal(L.stats.find(s => s.label === 'Status').value, 'Ready to move in');
  assert.ok(!L.facts.some(f => !f.value), 'no blank facts');
  assert.equal(L.photosFolder, '13Ht_wLS5K_EOpj3_9G7eOEs_eercp4Cr');
});

t('kinds: rent, commercial, land, sold', () => {
  const rent = toListing({ code: 'KOTI0002', title: '3 BHK Apartment for Rent - Karpagambal Nagar, Kottivakkam', location: 'Kottivakkam, Chennai', config: '3 BHK', compound: 'Apartment | Rental | Ready to Move | - | 20 Years', availability: 'Available for Rent', price: '₹38,000/month + ₹4,000 Maintenance' });
  assert.equal(rent.deal, 'rent'); assert.equal(rent.kindWord, 'For rent'); assert.equal(rent.price.headline, '₹38,000 a month');
  const com = toListing({ code: 'SALC0001', title: 'Pre-Leased Commercial Building for Sale - Arcot Road, Saligramam', location: 'Arcot Road, Saligramam, Chennai', config: 'Commercial', compound: 'Commercial Building | Resale | Pre-Leased | - | 12 Years', price: '₹6.50 Cr (Slightly Negotiable)', builtUp: '3,921', land: '1,664', metro: '3 minutes from Saligramam Metro Station', highlights: 'Current Rental Income - Approx. ₹2 Lakhs/month, Investment opportunity with existing rental income' });
  assert.equal(com.category, 'commercial');
  assert.ok(com.points.some(p => /3\.7% gross yield/.test(p.body)), 'yield from the stated rent');
  assert.deepEqual(com.stats[0], { label: 'Leased at', value: '₹2 lakh a month' });
  assert.equal(toListing({ code: 'X0', title: 'x', metro: '2 KMs from AGDMS Metro', landmarks: '800 mts to beach, 50mts from Luz' }).metro, '2 km from AGDMS Metro');
  assert.deepEqual(toListing({ code: 'X0', title: 'x', landmarks: '800 mts to beach, 50mts from Luz' }).landmarks, ['800 m to beach', '50 m from Luz']);
  const lease = toListing({ code: 'ANR006', title: 'Commercial Space for Rent - Anna Nagar 2nd Avenue', location: '2nd Avenue, Anna Nagar, Chennai', config: 'Commercial', compound: 'Commercial Space | - | - | - | -', availability: 'Available for Rent', price: '₹2.5 Lakhs/month' });
  assert.equal(lease.deal, 'rent'); assert.equal(lease.kindWord, 'For lease');
  const land = toListing({ code: 'CITN0001', title: 'Land with Building for Sale - CIT Nagar', location: 'CIT Nagar, Chennai', compound: 'Land with Building | Resale | Ready to Move | - | 20+ Years', price: '₹5.50 Cr', land: '1,440' });
  assert.equal(land.category, 'land');
  assert.match(land.overview, /^1,440 sq ft of land with a building in CIT Nagar/);
  // "Home Office" in a layout and "Officers Colony" in a name are not commercial
  assert.equal(toListing({ code: 'X1', title: 'Brigade Altius', config: '3 BHK / 4 BHK + Home Office-Maid Room', compound: 'Apartment | New' }).category, 'residential');
  assert.equal(toListing({ code: 'X2', title: 'Officers Colony Property', compound: 'House | Resale' }).category, 'residential');
  assert.equal(toListing({ code: 'X3', title: 'x', availability: 'Sold', compound: 'Apartment' }).status.state, 'sold');
});

t('similar: same deal and kind, available, with photos, within ±30% of the price', () => {
  const me = toListing(ROW);
  const all = [me,
    toListing({ ...ROW, code: 'A', availability: 'Sold' }),
    toListing({ ...ROW, code: 'B', price: '₹60,000/month', availability: 'Available for Rent' }),
    toListing({ ...ROW, code: 'C', photos: '' }),
    toListing({ ...ROW, code: 'D', location: 'Mylapore, Chennai', price: '₹9 Cr' }),
    toListing({ ...ROW, code: 'E', location: 'Anna Nagar West, Chennai', price: '₹3.8 Cr' })];
  assert.deepEqual(similar(all, me).map(x => x.code), ['E']);
});

t('page: WhatsApp number, no private data, no blanks, escaping', () => {
  const L = toListing({ ...ROW, highlights: ROW.highlights + ', <script>alert(1)</script> view' });
  const html = renderPage(L, { photos: ['p1', 'p2', 'p3'], plans: [], pdf: '' }, [], { USD: 0.012 }, { origin: 'https://admin.threepin.in' });
  assert.match(html, /wa\.me\/919080895163\?text=/);
  assert.ok(!html.includes('<script>alert(1)'), 'sheet text is escaped');
  assert.ok(!/98848\s?83370|9884883370/.test(html), 'no other phone numbers');
  assert.match(html, /<link rel="canonical" href="https:\/\/admin\.threepin\.in\/p\/ANNE002">/);
  assert.match(html, /og:image" content="https:\/\/lh3\.googleusercontent\.com\/d\/p1=w1200-h630-c-rw"/);
  assert.match(html, /fetchpriority="high"/);
  assert.ok(!/<dd>\s*<\/dd>/.test(html), 'no empty facts');
  assert.ok(!html.includes('class="ph"'), 'placeholders only with ?placeholders=1');
  const withPh = renderPage(L, { photos: [], plans: [], pdf: '' }, [], {}, { origin: 'https://x', placeholders: true });
  assert.ok(withPh.includes('class="ph"'));
  // one label per action; no amenity section that repeats the facts; "3 BHK" kept together
  assert.ok(!/Book a private viewing|Schedule a/.test(html));
  assert.ok(!html.includes('id="amenities"') && !html.includes('>Amenities<'));
  assert.match(html, /3&nbsp;BHK/);
  // no photos: the designed band and a way to ask for them; no viewer
  assert.match(withPh, /class="hero-none"/); assert.match(withPh, /Photos on request/); assert.ok(!withPh.includes('<dialog'));
});

t('page: sold listings point to what is available', () => {
  const L = toListing({ ...ROW, availability: 'Sold' });
  const more = [{ ...toListing({ ...ROW, code: 'E', location: 'Anna Nagar West, Chennai' }), cover: '' }];
  const html = renderPage(L, { photos: ['p1'], plans: [], pdf: '' }, more, { USD: 0.012 }, { origin: 'https://x' });
  assert.match(html, /<p class="eyebrow">Sold<\/p>/);
  assert.ok(!html.includes('class="price"'), 'no price on a sold page');
  assert.ok(html.indexOf('id="similar"') < html.indexOf('id="enquire"'), 'similar homes come before the form');
  assert.ok(!html.includes('id="details"') && !html.includes('id="location"'));
  assert.match(html, /Tell us what you’re looking for/);
  assert.match(html, /class="card-img card-art"/, 'no chosen cover → a typographic card');
});

t('page: price on request asks on WhatsApp', () => {
  const html = renderPage(toListing({ ...ROW, price: 'DM us to know price details' }), { photos: [], plans: [], pdf: '' }, [], {}, { origin: 'https://x' });
  assert.match(html, /Ask for the price on WhatsApp/);
  assert.ok(!html.includes('data-fx'));
});

t('photos: exterior, then hall, then dining come first (owner, 7 Dec)', () => {
  const F = names => names.map((name, i) => ({ id: 'f' + i, name }));
  const nm = r => r.photos.map(e => e.name);
  // KOTI0001's real folder, as Drive lists it.
  const koti = orderPhotos(F(['courtyard.png', 'Dining.png', 'FLOOR_PLAN First Level.png', 'FLOOR_PLAN Ground Level.png', 'Front view.png', 'kitchen.png', 'l.png', 'Master bed.png', 'Open Living.png']));
  assert.deepEqual(nm(koti).slice(0, 3), ['Front view.png', 'Open Living.png', 'Dining.png']);
  assert.deepEqual(nm(koti).slice(3), ['courtyard.png', 'kitchen.png', 'l.png', 'Master bed.png'], 'the rest keep folder order');
  assert.equal(koti.plans.length, 2, 'floor plans stay apart');
  assert.equal(koti.chosen, true, 'a named exterior is a real cover');
  const numbered = orderPhotos(F(['01-Front-elevation.jpg', '02-Car-parking.jpg', '03-Main-entrance.jpg', '04-Hall.jpg', '05-Bedroom-1.jpg', '10-Kitchen.jpg', '12-Terrace.jpg', '13_Dining_Area.jpg']));
  assert.deepEqual(nm(numbered).slice(0, 4), ['01-Front-elevation.jpg', '03-Main-entrance.jpg', '04-Hall.jpg', '13_Dining_Area.jpg']);
  // The sheet's Cover_Photo still wins, counted in the folder's own order.
  assert.equal(orderPhotos(F(['a.jpg', 'Dining.jpg', 'Hall.jpg']), '1').photos[0].name, 'a.jpg');
  assert.equal(orderPhotos(F(['Bedroom.jpg', 'Hall.jpg', 'cover.jpg']), '').photos[0].name, 'cover.jpg');
  // Camera names say nothing: folder order, a page of text never first, and not "chosen".
  const cam = orderPhotos(F(['IMG_2322.HEIC', 'IMG_2323.HEIC']));
  assert.deepEqual(nm(cam), ['IMG_2322.HEIC', 'IMG_2323.HEIC']);
  assert.equal(cam.chosen, false);
  assert.equal(orderPhotos(F(['Page_03 price details.jpg', 'IMG_1.jpg'])).photos[0].name, 'IMG_1.jpg');
  // Not rooms: a hallway, a drawing, an elevation drawing.
  for (const n of ['Hallway.jpg', 'Elevation drawing.jpg', 'Bedroom 2.jpg', 'drawing plan.jpg']) assert.equal(roomRank(n), 3, n);
  for (const [n, r] of [['Exterior.jpg', 0], ['FACADE.png', 0], ['Living room.jpg', 1], ['Drawing room.jpg', 1], ['dining-hall.jpg', 1]]) assert.equal(roomRank(n), r, n);
});

console.log(`homes: ${n} groups ok`);
