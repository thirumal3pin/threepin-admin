// Photo rooms: the AI labels each new property photo once (api/_photo-rooms.js), and the landing page
// puts the exterior, the hall and the dining room first (api/_homes.js orderPhotos).
import assert from 'node:assert/strict';
import { roomOf, labelPhotos, labelOnce, __setAi, __resetTried } from '../api/_photo-rooms.js';
import { orderPhotos } from '../api/_homes.js';

let n = 0;
const t = async (name, fn) => { await fn(); n++; };
const F = names => names.map((name, i) => ({ id: 'f' + i, name, image: true }));

await t('a Room cell, as the AI or a person writes it', () => {
  for (const [cell, want] of [['exterior', 'exterior'], ['Front elevation', 'exterior'], ['Living room', 'hall'], ['HALL', 'hall'], ['dining', 'dining'],
    ['floor plan', 'floor_plan'], ['floor_plan', 'floor_plan'], ['Brochure page', 'document'], ['bedroom', 'bedroom'], ['pooja room', 'other'], ['corridor', 'other'], ['Hallway', 'other'], ['passage', 'other'], ['', '']]) assert.equal(roomOf(cell), want, cell);
});

await t('camera-named photos are ordered by what the AI saw', () => {
  const files = F(['IMG_1.HEIC', 'IMG_2.HEIC', 'IMG_3.HEIC', 'IMG_4.HEIC', 'IMG_5.HEIC', 'IMG_6.HEIC']);
  const rooms = new Map([['f0', 'bedroom'], ['f1', 'document'], ['f2', 'dining'], ['f3', 'exterior'], ['f4', 'hall'], ['f5', 'floor_plan']]);
  const r = orderPhotos(files, '', rooms);
  assert.deepEqual(r.photos.map(e => e.name), ['IMG_4.HEIC', 'IMG_5.HEIC', 'IMG_3.HEIC', 'IMG_1.HEIC', 'IMG_2.HEIC'], 'exterior, hall, dining, the rest, brochure pages last');
  assert.deepEqual(r.plans.map(e => e.name), ['IMG_6.HEIC'], 'a floor plan goes to the plans');
  assert.equal(r.chosen, true, 'a real exterior can be a card cover');
  // A person's file name beats the AI; Cover_Photo beats both.
  assert.equal(orderPhotos(F(['Hall.jpg', 'IMG_9.jpg']), '', new Map([['f1', 'exterior']])).photos[0].name, 'IMG_9.jpg');
  assert.equal(orderPhotos(F(['Bedroom.jpg', 'IMG_9.jpg']), '', new Map([['f0', 'exterior'], ['f1', 'hall']])).photos[0].name, 'IMG_9.jpg', 'the name says bedroom, so the AI label is not used');
  assert.equal(orderPhotos(F(['IMG_1.jpg', 'IMG_2.jpg']), '2', new Map([['f0', 'exterior']])).photos[0].name, 'IMG_2.jpg');
  // KOTI0001: the AI called "courtyard" a hall; "Open Living" (named by a person) still comes first.
  const k1 = orderPhotos(F(['courtyard.png', 'Dining.png', 'Front view.png', 'Open Living.png']), '', new Map([['f0', 'hall']]));
  assert.deepEqual(k1.photos.map(e => e.name), ['Front view.png', 'Open Living.png', 'courtyard.png', 'Dining.png']);
  // Nothing known: folder order, never a brochure page first.
  const none = orderPhotos(F(['IMG_1.jpg', 'IMG_2.jpg']), '', new Map([['f0', 'document']]));
  assert.equal(none.photos[0].name, 'IMG_2.jpg');
  assert.equal(none.chosen, false);
});

await t('labelPhotos: numbers map back to the right photo; one that cannot be fetched is skipped', async () => {
  __setAi(async pics => ({ photos: pics.map((p, i) => ({ n: i + 1, room: p.data === 'b' ? 'hall' : 'exterior' })) }),
    async id => { if (id === 'x') throw new Error('404'); return { mimeType: 'image/webp', data: id }; });
  const got = await labelPhotos([{ id: 'a' }, { id: 'x' }, { id: 'b' }]);
  assert.deepEqual([...got], [['a', 'exterior'], ['b', 'hall']]);
  __setAi(async () => { throw new Error('Gemini 503'); }, async id => ({ mimeType: 'image/webp', data: id }));
  assert.equal((await labelPhotos([{ id: 'a' }])).size, 0, 'an AI failure labels nothing and does not throw');
});

await t('once per property: only unlabelled photos, written once, not retried straight away', async () => {
  const calls = [];
  __setAi(async pics => { calls.push(pics.map(p => p.data)); return { photos: pics.map((p, i) => ({ n: i + 1, room: i ? 'bedroom' : 'floor_plan' })) }; }, async id => ({ mimeType: 'image/webp', data: id }));
  const written = [];
  let tabMade = 0;
  const deps = { token: 't', now: () => 1765100000000, ensureTab: async () => { tabMade++; },
    readRooms: async () => new Map([['a1', 'exterior']]),   // another server already did a1
    appendRows: async (tok, rows) => written.push(...rows) };
  const todo = [{ id: 'a1', name: 'IMG_1.HEIC' }, { id: 'a2', name: 'IMG_2.HEIC' }, { id: 'a3', name: 'IMG_3.HEIC' }];
  const got = await labelOnce('KOTI0009', 'FOLDER', todo, deps);
  assert.deepEqual(calls, [['a2', 'a3']], 'one AI call, a1 not sent again');
  assert.deepEqual(written, [['KOTI0009', 'a2', 'IMG_2.HEIC', 'floor plan', '2025-12-07'], ['KOTI0009', 'a3', 'IMG_3.HEIC', 'bedroom', '2025-12-07']]);
  assert.deepEqual([...got], [['a2', 'floor_plan'], ['a3', 'bedroom']]);
  // The next visit, minutes later: nothing happens.
  assert.equal((await labelOnce('KOTI0009', 'FOLDER', todo, deps)).size, 0);
  assert.equal(calls.length, 1);
  assert.equal(tabMade, 1);
  // Nothing to do: no Google calls at all.
  assert.equal((await labelOnce('X', 'OTHER', [], deps)).size, 0);
  assert.equal(tabMade, 1);
  // A sheet failure never escapes (the page has already gone out).
  __resetTried();
  assert.equal((await labelOnce('KOTI0009', 'FOLDER', todo, { ...deps, appendRows: async () => { throw new Error('403'); } })).size, 0);
  // A failure is tried again on a visit 10 minutes on, not 6 hours.
  let clock = 1765100000000;
  const d2 = { ...deps, now: () => clock, appendRows: async () => {} };
  __resetTried();
  __setAi(async () => { throw new Error('Gemini 503'); }, async id => ({ mimeType: 'image/webp', data: id }));
  await labelOnce('K', 'F2', todo, d2);
  __setAi(async pics => ({ photos: pics.map((p, i) => ({ n: i + 1, room: 'hall' })) }), async id => ({ mimeType: 'image/webp', data: id }));
  clock += 5 * 60e3;
  assert.equal((await labelOnce('K', 'F2', todo, d2)).size, 0, 'not within 10 minutes');
  clock += 6 * 60e3;
  assert.equal((await labelOnce('K', 'F2', todo, d2)).size, 2, 'again after 10 minutes');
  __setAi(); __resetTried();
});

console.log(`photo-rooms: ${n} groups OK`);
