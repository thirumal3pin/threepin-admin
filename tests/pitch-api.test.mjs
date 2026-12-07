// Pitch rewrite on instruction (api/_pitch.js) — the safety net around the AI, with the AI stubbed.
// No network.
import assert from 'node:assert/strict';
import { rewrite, cleanRewrite, __setAi, REWRITE_SYSTEM } from '../api/_pitch.js';

let n = 0;
const t = async (name, fn) => { try { await fn(); n++; } catch (e) { console.error('✗', name); throw e; } };

const MSG = [
  'We have a 3 BHK villament in Anna Nagar East.',
  'Built-up area is around 1,920 sq ft, east facing, semi-furnished, ready to move in.',
  'Price is ₹4 crore, negotiable.',
  'Private terrace with full access. Terrace provision for solar panel installation.',
  '',
  'Would you like to visit, or see more details? It matches your requirement.',
  'Photos: https://admin.threepin.in/p/ANNE002'
].join('\n');

await t('the owner\'s example: "remove the solar panel line"', async () => {
  let seen = null;
  __setAi(async (system, user) => { seen = { system, user }; return { text: MSG.replace(' Terrace provision for solar panel installation.', ''), note: '' }; });
  const out = await rewrite({ text: MSG, instruction: 'I don\'t want to mention solar panel installation', facts: ['Listing: Exclusive 3 BHK Villament', 'Price: ₹4 crore, Negotiable'] });
  assert.equal(out.ok, true);
  assert.ok(!/solar/i.test(out.text));
  assert.ok(out.text.endsWith('Photos: https://admin.threepin.in/p/ANNE002'));
  // What the AI is given: the message, the instruction and the public facts — nothing else.
  assert.match(seen.user, /^CURRENT MESSAGE:\n/);
  assert.match(seen.user, /INSTRUCTION:\nI don't want to mention solar panel installation/);
  assert.match(seen.user, /FACTS:\n- Listing: Exclusive 3 BHK Villament/);
  assert.match(REWRITE_SYSTEM, /Never add a fact that is not in the FACTS/);
});

await t('what comes back is cleaned: no phone, no email, no markdown, no invented link', () => {
  const out = cleanRewrite({ text: '**We have** a villament. Call 98848 83370 or a@b.com.\nSee https://evil.example/x and https://admin.threepin.in/p/ANNE002', note: 'x' }, MSG);
  assert.ok(!/98848|a@b\.com|\*\*|evil/.test(out.text), out.text);
  assert.ok(out.text.includes('https://admin.threepin.in/p/ANNE002'));
});

await t('nothing to change, or nothing said → a plain refusal, no AI call', async () => {
  let called = false;
  __setAi(async () => { called = true; return { text: 'x', note: '' }; });
  assert.equal((await rewrite({ text: MSG, instruction: '  ' })).ok, false);
  assert.equal((await rewrite({ text: '', instruction: 'shorter' })).ok, false);
  assert.equal(called, false);
});

await t('an AI that fails or returns nothing says so', async () => {
  __setAi(async () => { throw new Error('down'); });
  const a = await rewrite({ text: MSG, instruction: 'shorter' });
  assert.equal(a.ok, false); assert.match(a.error, /could not rewrite/i);
  __setAi(async () => ({ text: '', note: '' }));
  assert.equal((await rewrite({ text: MSG, instruction: 'shorter' })).ok, false);
});

await t('a phone number in the facts never reaches the AI', async () => {
  let user = '';
  __setAi(async (s, u) => { user = u; return { text: 'ok', note: '' }; });
  await rewrite({ text: MSG, instruction: 'shorter', facts: ['Contact: Swaminathan 98848 83370'] });
  assert.ok(!/98848/.test(user));
});

__setAi(null);
console.log(`pitch-api: ${n} groups OK`);
