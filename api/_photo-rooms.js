// ═══════ Photo rooms — what each property photo shows ═══════
// Owner, 7 Dec 2026: on the landing pages the exterior, the hall and the dining room come first —
// "for all upcoming props also … not daily, just a one time one prop". Most photo folders are
// straight off a phone (IMG_2322.HEIC, "WhatsApp Image …"), so the file name says nothing. The first
// time a property's page is opened, the AI looks at its photos once — after the page has gone out,
// so nobody waits — and writes what each shows into the "Photo rooms" tab of the Inventory sheet:
//
//   Property_ID | File_ID | File_Name | Room | Checked
//
// From then on the page reads that tab with the inventory rows — no Firestore, no AI on a page view.
// A photo added to the folder later is labelled the next time the page is opened. The team can
// correct a Room cell by hand; a labelled photo is never sent to the AI again.
//
// Rooms: exterior, hall, dining, kitchen, bedroom, bathroom, balcony, terrace, amenity, view,
// floor plan, document (a brochure page of text, a price sheet, a map), other.
// Gemini Flash-Lite only; a photo it misses is tried again on a later visit (not within 6 hours).

import { INVENTORY_SHEET_ID, getSheetsToken } from './_inventory-shared.js';

export const ROOM_TAB = 'Photo rooms';
export const ROOM_WORDS = ['exterior', 'hall', 'dining', 'kitchen', 'bedroom', 'bathroom', 'balcony', 'terrace', 'amenity', 'view', 'floor_plan', 'document', 'other'];
const HEADER = ['Property_ID', 'File_ID', 'File_Name', 'Room', 'Checked'];
const MODEL = 'gemini-3.5-flash-lite';
const BATCH = 10;          // photos per AI call

// A Room cell, as the AI or a person wrote it → one of ROOM_WORDS ('' if unknown).
export function roomOf(cell) {
  const s = String(cell || '').trim().toLowerCase().replace(/[_-]+/g, ' ');
  if (!s) return '';
  if (/plan|layout/.test(s)) return 'floor_plan';
  if (/exterior|outside|front|elevation|facade|façade|building|gate|entrance/.test(s)) return 'exterior';
  if (/corridor|passage|hallway|lobby|foyer/.test(s)) return 'other';
  if (/\bhall\b|living|lounge|drawing room/.test(s)) return 'hall';
  if (/dining/.test(s)) return 'dining';
  if (/document|brochure|text|price|map|screenshot/.test(s)) return 'document';
  return ROOM_WORDS.find(w => s.includes(w)) || 'other';
}

const tabRange = r => `'${ROOM_TAB}'!${r}`;
const valuesUrl = r => `https://sheets.googleapis.com/v4/spreadsheets/${INVENTORY_SHEET_ID}/values/${encodeURIComponent(tabRange(r))}`;

// fileId → room. A missing tab is simply no labels yet.
export async function readRooms(token) {
  const res = await fetch(valuesUrl('A2:D20000'), { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 400) return new Map();
  const data = await res.json();
  if (!res.ok) throw new Error(`Photo rooms read failed: ${res.status}`);
  const m = new Map();
  for (const r of data.values || []) { const room = roomOf(r[3]); if (r[1] && room) m.set(String(r[1]).trim(), room); }
  return m;
}

async function ensureTab(token) {
  const meta = await (await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${INVENTORY_SHEET_ID}?fields=sheets.properties.title`, { headers: { Authorization: `Bearer ${token}` } })).json();
  if ((meta.sheets || []).some(s => s.properties.title === ROOM_TAB)) return;
  const res = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${INVENTORY_SHEET_ID}:batchUpdate`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ requests: [{ addSheet: { properties: { title: ROOM_TAB, gridProperties: { frozenRowCount: 1 } } } }] })
  });
  if (!res.ok) throw new Error(`Could not add the "${ROOM_TAB}" tab: ${res.status}`);
  await fetch(`${valuesUrl('A1:E1')}?valueInputOption=RAW`, {
    method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ values: [HEADER] })
  });
}

async function appendRows(token, rows) {
  if (!rows.length) return;
  const res = await fetch(`${valuesUrl('A:E')}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ values: rows })
  });
  if (!res.ok) throw new Error(`Photo rooms write failed: ${res.status}`);
}

// ── the AI ─────────────────────────────────────────────────────────────────────
const SYSTEM = `You label photos of Indian property listings (apartments, villas, houses, offices, plots) for a website.
For each numbered photo say what it mainly shows, with exactly one of these words:
exterior — the building or house from outside: front, elevation (photo or 3D render), facade, gate, compound, entrance from outside
hall — the living room, drawing room, lounge or family room: a room with sofas, a TV, or open space to sit (in India "hall" means this room, NOT a corridor)
dining — dining room or dining table area
kitchen, bedroom, bathroom (incl. toilet, wash area), balcony (incl. utility balcony, sit-out), terrace (open roof)
amenity — pool, gym, clubhouse, garden, play area, lobby, corridor, lift, parking
view — the view from a window or balcony, the street, the neighbourhood
floor_plan — a floor plan, unit plan, site plan or master plan drawing
document — a page of mostly text or numbers: brochure page, price sheet, specifications, map, screenshot
other — anything else: a corridor or passage, a staircase, a pooja room, a store room, a wardrobe or door close-up, an empty room you cannot tell
If a photo shows an open living-and-dining space, say hall.`;
const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['photos'],
  properties: { photos: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['n', 'room'],
    properties: { n: { type: 'integer' }, room: { type: 'string', enum: ROOM_WORDS } } } } }
};

async function thumb(id) {
  const res = await fetch(`https://lh3.googleusercontent.com/d/${id}=w512-rw`, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error('photo ' + res.status);
  const type = (res.headers.get('content-type') || 'image/webp').split(';')[0];
  if (!/^image\//.test(type)) throw new Error('not an image');
  return { mimeType: type, data: Buffer.from(await res.arrayBuffer()).toString('base64') };
}

// Gemini answers 429 / 503 when busy: try again twice, a few seconds apart (as api/_lead-ai.js does).
async function geminiLabels(pics, tries = 3) {
  for (let i = 0; ; i++) {
    try { return await geminiOnce(pics); }
    catch (e) {
      if (i >= tries - 1 || !/Gemini (408|429|5\d\d)|abort|timeout/i.test(e.message)) throw e;
      await new Promise(r => setTimeout(r, 2500 * (i + 1)));
    }
  }
}
async function geminiOnce(pics) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error('GEMINI_API_KEY is not set');
  const parts = [];
  pics.forEach((p, i) => { parts.push({ text: `Photo ${i + 1}:` }, { inlineData: p }); });
  parts.push({ text: `Label photos 1 to ${pics.length}.` });
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
    method: 'POST', signal: AbortSignal.timeout(25000),
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ systemInstruction: { parts: [{ text: SYSTEM }] }, contents: [{ role: 'user', parts }],
      generationConfig: { responseMimeType: 'application/json', responseJsonSchema: SCHEMA, thinkingConfig: { thinkingLevel: 'minimal' }, maxOutputTokens: 800 } })   // thinking as the live lead AI calls it
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error('Gemini ' + res.status);
  const out = (((body.candidates || [])[0] || {}).content || {}).parts || [];
  return JSON.parse(out.map(p => p.text || '').join('') || '{}');
}
let labelImpl = geminiLabels;
let thumbImpl = thumb;
export const __setAi = (fn, th) => { labelImpl = fn || geminiLabels; thumbImpl = th || thumb; };

// [{id, name}] → Map id → room, for the photos the AI could see. Never throws.
export async function labelPhotos(files) {
  const got = new Map();
  got.failed = false;
  // A photo that can't be fetched (not shared, removed) is tried again tomorrow.
  const pics = (await Promise.allSettled(files.map(async f => ({ f, img: await thumbImpl(f.id) })))).filter(r => r.status === 'fulfilled').map(r => r.value);
  if (!pics.length) return got;
  try {
    const out = await labelImpl(pics.map(p => p.img));
    for (const r of (out && out.photos) || []) {
      const p = pics[Number(r.n) - 1];
      const room = roomOf(r.room);
      if (p && room) got.set(p.f.id, room);
    }
  } catch (e) { console.error('photo rooms: AI failed:', e.message); got.failed = true; }
  return got;
}

// ── once per property ─────────────────────────────────────────────────────────
const tried = new Map();   // folder → when this server last tried it
const RETRY_MS = 6 * 3600e3;      // after it worked: a photo added later waits this long
const RETRY_FAIL_MS = 10 * 60e3;   // after the AI or the sheet failed

// Label `todo` ([{id, name}] — the property's photos with no label and no room in the name), once.
// Returns Map id → room of what it wrote. Never throws. `deps` lets the tests run it without Google.
export async function labelOnce(code, folder, todo, deps = {}) {
  const got = new Map();
  const now = (deps.now || Date.now)();
  if (!folder || !todo || !todo.length) return got;
  if (tried.has(folder) && now - tried.get(folder) < RETRY_MS) return got;
  tried.set(folder, now);
  try {
    const token = deps.token || await getSheetsToken(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '{}'), 'https://www.googleapis.com/auth/spreadsheets');
    await (deps.ensureTab || ensureTab)(token);
    // Another server may have just done it: only what is still unlabelled in the sheet.
    const known = await (deps.readRooms || readRooms)(token);
    const left = todo.filter(f => !known.has(f.id)).slice(0, 60);
    const day = new Date(now).toISOString().slice(0, 10);
    const batches = [];
    for (let i = 0; i < left.length; i += BATCH) batches.push(left.slice(i, i + BATCH));
    let failed = false;
    for (const m of await Promise.all(batches.map(b => labelPhotos(b)))) { failed = failed || m.failed; for (const [id, room] of m) got.set(id, room); }
    if (failed) tried.set(folder, now - RETRY_MS + RETRY_FAIL_MS);   // what was missed: again on a visit 10 minutes on
    const rows = left.filter(f => got.has(f.id)).map(f => [code, f.id, f.name, got.get(f.id).replace('_', ' '), day]);
    await (deps.appendRows || appendRows)(token, rows);
    if (rows.length) console.log(`photo rooms: ${code} — ${rows.length} photo(s) labelled`);
  } catch (e) { console.error('photo rooms failed:', code, e.message); got.clear(); tried.set(folder, now - RETRY_MS + RETRY_FAIL_MS); }
  return got;
}
export const __resetTried = () => tried.clear();
