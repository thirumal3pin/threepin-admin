// ═══════ PROPERTY CATEGORIES — the rule book (shared-assets/property-category.js) ═══════
//
//   node tests/property-category.test.mjs
//
// The owner's four categories (30 Nov 2026): Residential buy · Residential rent · Commercial buy ·
// Commercial rent; land and plots under buy; sold and rented out of the counts. The spellings below
// are the ones the real inventory sheet uses (19 for "type", 9 for "availability").
import fs from 'node:fs';
new Function(fs.readFileSync(new URL('../shared-assets/property-category.js', import.meta.url), 'utf8'))();
const C = globalThis.PinCategory;
let passed = 0, failed = 0;
const fails = [];
const eq = (label, got, want) => { if (JSON.stringify(got) === JSON.stringify(want)) passed++; else { failed++; fails.push(`${label} — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); } };
const c = p => C.classify(p);

// Types, however the sheet spells them.
for (const [type, want] of [['Apartment', 'Apartment'], ['Apartments', 'Apartment'], ['Villa', 'Villa'], ['Independent Villa', 'Villa'], ['Townhouse', 'Villa'],
  ['Independent House', 'Independent house'], ['Individual House', 'Independent house'], ['Individual Building (First Floor)', 'Independent house'],
  ['Land', 'Plot / land'], ['Plots', 'Plot / land'], ['Plot', 'Plot / land'], ['Land + Building', 'Land with building'], ['Land with House', 'Land with building'],
  ['Land/Plot with Existing Independent House', 'Land with building'], ['Commercial Office', 'Office'], ['Commercial Building', 'Commercial building'], ['Commercial Space', 'Shop / space']]) {
  eq(`type "${type}" → ${want}`, c({ type }).type, want);
}
// Segment and deal → the four categories.
eq('a flat for sale is Residential buy', c({ type: 'Apartment', saleType: 'New', startingPrice: '₹1.2 Cr' }).cat, 'res-buy');
eq('land is bought: Residential buy', c({ type: 'Land', startingPrice: '₹68 L' }).cat, 'res-buy');
eq('"Available for Rent" is Residential rent', c({ type: 'Apartment', availability: 'Available for Rent' }).cat, 'res-rent');
eq('a monthly price is a rent', c({ type: 'Villa', startingPrice: '₹1,20,000 / month' }).cat, 'res-rent');
eq('saleType Rental is a rent', c({ type: 'Commercial Office', saleType: 'Rental' }).cat, 'com-rent');
eq('"Commercial Building for Rent" is Commercial rent', c({ type: 'Commercial Building', name: 'Commercial Building for Rent' }).cat, 'com-rent');
eq('a showroom for sale is Commercial buy', c({ type: 'Commercial Space', saleType: 'Resale', startingPrice: '₹6 Cr' }).cat, 'com-buy');
eq('"Commercial" alone reads the name for the type', c({ type: 'Commercial', name: 'Office space for rent, Nungambakkam' }).type, 'Office');
// Availability.
eq('Sold', c({ type: 'Villa', availability: 'Sold' }).status, 'sold');
eq('soldOut flag', c({ type: 'Villa', soldOut: true }).status, 'sold');
eq('Rented out', c({ type: 'Apartment', availability: 'Rented out and not available' }).status, 'rented');
eq('On Hold', c({ type: 'Apartment', availability: 'On Hold' }).status, 'hold');
eq('blank availability is available', c({ type: 'Apartment', availability: '' }).status, 'available');
// Readiness and new / resale.
eq('Ready to Move', c({ type: 'Apartment', status: 'Ready to Move' }).readiness, 'ready');
eq('Under Construction', c({ type: 'Apartment', status: 'Under Construction' }).readiness, 'upcoming');
eq('Resale (newOrResale)', c({ type: 'Apartment', newOrResale: 'Resale' }).kind, 'resale');
// Needs details: no clear type.
eq('"Residential" alone needs details', c({ type: 'Residential', name: 'Something in Adyar' }).needsDetails, true);
eq('a clear type does not', c({ type: 'Apartments' }).needsDetails, false);
// Counts and the filter agree.
const list = [{ type: 'Apartment' }, { type: 'Villa', availability: 'Sold' }, { type: 'Apartment', availability: 'Available for Rent' }, { type: 'Commercial Office', saleType: 'Rental' }, { type: 'Land' }];
const k = C.counts(list, 'all');
eq('counts: sold left out of All available', k.byCat, { all: 4, 'res-buy': 2, 'res-rent': 1, 'com-buy': 0, 'com-rent': 1 });
eq('counts: the sold one under its own chip', k.chips.sold, 1);
eq('passes: Residential buy shows the flat and the land', list.filter(p => C.passes(c(p), { cat: 'res-buy', chip: 'all' })).length, 2);
eq('passes: Sold / rented shows only the sold villa', list.filter(p => C.passes(c(p), { cat: 'all', chip: 'sold' })).length, 1);
eq('passes: a type chip', list.filter(p => C.passes(c(p), { cat: 'all', chip: 'type:Plot / land' })).length, 1);

console.log(`${passed} passed, ${failed} failed`);
if (failed) { fails.forEach(f => console.log('  ✗ ' + f)); process.exit(1); }
console.log('All good.');
