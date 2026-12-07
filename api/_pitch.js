// ═══════ Pitch to matching clients — save, and rewrite on instruction ═══════
// POST /api/bot-test-message?op=pitch (the project is at Vercel's 12-function limit, so this rides
// on an existing function, like op=match).
//
// Owner, 7 Dec 2026: "I can also regenerate or edit and save that for each property, or give
// instructions to modify the existing to change that" — e.g. on the villament, "I don't want to
// mention solar panel installation in this pitch".
//
//   action 'rewrite' { text, instruction, facts[] }        → { ok, text, note, model }
//       The AI applies the instruction to the message. It sees only the message and the property's
//       public facts (what the /p/<CODE> page shows — homes-assets/pitch.js factsFor), never the
//       owner, the address or a client. It is told never to add a fact that is not in front of it.
//       Gemini Flash-Lite first (the owner's low-cost choice), Claude Haiku as the fallback.
//   action 'save'    { propertyId, text, basis, how, instruction? } → { ok, pitch }
//       Saved on the property as `pitch` (a field no sheet column maps to, so Sync from Sheet's merge
//       write leaves it alone), every version kept in properties/{id}/pitchRevisions.
//   action 'clear'   { propertyId }                         → { ok }   back to the automatic message
//
// Who may save: the office team; an agent only on their own property (primary or co-agent) when
// their settings allow "Edit notes and availability on their properties".
import Anthropic from '@anthropic-ai/sdk';
import { getDb, verifyCrmUser } from './_bot-shared.js';
import * as AA from '../shared-assets/agent-access.js';
import { effectiveConfig } from '../shared-assets/agent-config.js';
import { teamOf, nameIn, loadConfig } from './_agent-work.js';
import { relabel } from './_usage.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
const lc = s => String(s == null ? '' : s).trim().toLowerCase();
const MAX_TEXT = 1500, MAX_INSTRUCTION = 400, MAX_FACTS = 60;

const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['text', 'note'],
  properties: {
    text: { type: 'string', description: 'The whole rewritten WhatsApp message.' },
    note: { type: 'string', description: 'Empty, or one short sentence to the agent: what could not be done and why (e.g. a fact that is not in the details).' }
  }
};

export const REWRITE_SYSTEM = [
  'You are the senior copywriter in the marketing team of 3 PIN Realty, a Chennai real-estate brokerage. The team sends short WhatsApp messages to past enquirers when a property matching what they wanted comes up.',
  'You are given the CURRENT MESSAGE for one property, the agent\'s INSTRUCTION, and the property\'s FACTS. Rewrite the message so it follows the instruction, and change nothing else that the instruction does not touch.',
  'Rules:',
  '- Never add a fact that is not in the FACTS or the CURRENT MESSAGE: no amenity, view, distance, price, size, discount, offer or date of your own. If the instruction asks for something the facts do not support, leave it out and say so in `note`.',
  '- Removing something means removing every mention of it, cleanly, so the sentence around it still reads well.',
  '- Keep figures exactly as written (₹4 crore, 1,920 sq ft). Keep a "Photos: https://…" line exactly as it is, unless the instruction is to drop it.',
  '- Plain WhatsApp text: short lines, no markdown, no bullet symbols, no hashtags, no emoji unless asked. Usually 3–4 lines about the property, then the closing question; keep the closing question unless asked to change it.',
  '- Warm, confident, factual — written by a person at an agency to a client they already know. Indian English. Never pushy, never "Dear Sir/Madam", never invented urgency ("only today", "last unit") unless it is in the facts.',
  '- Never include a phone number, an email, a door or flat number, or anyone\'s name.',
  '- If asked for another language (e.g. Tamil), write the whole message in it, keeping figures and the link as they are.',
  'Answer only with the JSON object.'
].join('\n');

let aiImpl = null;      // tests: async (system, user) => { text, note }
export const __setAi = fn => { aiImpl = fn; };
let _anthropic = null;

async function askGemini(system, user) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new Error('no Gemini key');
  const model = 'gemini-3.5-flash-lite';
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15000);
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: { responseMimeType: 'application/json', responseJsonSchema: SCHEMA, thinkingConfig: { thinkingLevel: 'low' }, maxOutputTokens: 1500 } })
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error('Gemini ' + res.status);
    const cand = (body.candidates || [])[0];
    const out = ((cand && cand.content && cand.content.parts) || []).map(p => p.text || '').join('');
    return { raw: JSON.parse(out), model };
  } finally { clearTimeout(timer); }
}
async function askClaude(system, user) {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('no Claude key');
  if (!_anthropic) _anthropic = new Anthropic();
  const model = 'claude-haiku-5-5';
  const msg = await _anthropic.messages.create({
    model, max_tokens: 1500, system, messages: [{ role: 'user', content: user }],
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } }
  }, { timeout: 20000 });
  if (msg.stop_reason === 'refusal' || msg.stop_reason === 'max_tokens') throw new Error('Claude ' + msg.stop_reason);
  const t = (msg.content || []).find(b => b.type === 'text');
  return { raw: JSON.parse(t ? t.text : '{}'), model: msg.model || model };
}

// Belt and braces on what comes back: no contact details, no markdown, the link kept.
const PHONE = /(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}\b/g;
export function cleanRewrite(out, before) {
  let text = String((out && out.text) || '').replace(/\r/g, '').replace(/\*\*?|__|`/g, '').replace(PHONE, '').replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const link = (String(before || '').match(/https:\/\/admin\.threepin\.in\/p\/[\w-]+/) || [])[0];
  // A link the AI dropped without being asked comes back; one it invented is removed.
  text = text.replace(/https?:\/\/\S+/g, u => (link && u.replace(/[.,)]+$/, '') === link ? u : ''));
  return { text: text.slice(0, MAX_TEXT), note: String((out && out.note) || '').slice(0, 240) };
}

export async function rewrite({ text, instruction, facts }) {
  const t = String(text || '').slice(0, MAX_TEXT).trim(), ins = String(instruction || '').slice(0, MAX_INSTRUCTION).trim();
  if (!t) return { ok: false, error: 'There is no message to change' };
  if (!ins) return { ok: false, error: 'Say what to change' };
  const f = (Array.isArray(facts) ? facts : []).map(x => String(x).replace(PHONE, '').slice(0, 300)).filter(Boolean).slice(0, MAX_FACTS);
  const user = `CURRENT MESSAGE:\n${t}\n\nINSTRUCTION:\n${ins}\n\nFACTS:\n${f.map(x => '- ' + x).join('\n') || '(only what the message says)'}`;
  const tries = aiImpl ? [() => aiImpl(REWRITE_SYSTEM, user).then(raw => ({ raw, model: 'test' }))] : [() => askGemini(REWRITE_SYSTEM, user), () => askClaude(REWRITE_SYSTEM, user)];
  let got = null, error = null;
  for (const go of tries) { try { got = await go(); if (got && got.raw && got.raw.text) break; got = null; } catch (e) { error = e.message; } }
  if (!got) { console.error('pitch rewrite failed:', error); return { ok: false, error: 'The AI could not rewrite it just now — try again, or edit it by hand' }; }
  const out = cleanRewrite(got.raw, t);
  if (!out.text) return { ok: false, error: 'The AI returned nothing usable — try different words' };
  return { ok: true, ...out, model: got.model };
}

export async function pitchPost(request) {
  let body;
  try { body = await request.clone().json(); } catch { return json({ error: 'Bad request' }, 400); }
  const user = await verifyCrmUser(request, { allowAgent: true });
  if (!user || !user.tenantId) return json({ error: 'Unauthorized' }, 401);
  const action = body && body.action;
  relabel('pitch:' + action);
  try {
    if (action === 'rewrite') {
      const out = await rewrite(body);
      return json(out, out.ok ? 200 : 502);
    }
    if (action !== 'save' && action !== 'clear') return json({ error: 'Unknown action' }, 400);

    const id = String(body.propertyId || '');
    if (!id || id.includes('/')) return json({ error: 'Which property?' }, 400);
    const db = getDb();
    const ref = db.collection('properties').doc(id);
    const snap = await ref.get();
    if (!snap.exists || snap.data().tenantId !== user.tenantId) return json({ error: 'That property is not here' }, 404);
    const p = { ...snap.data(), id };
    const me = lc(user.email);
    const team = await teamOf(db, user.tenantId).catch(() => []);
    if (user.role === 'agent') {
      const cfg = effectiveConfig(await loadConfig(db, user.tenantId), me);
      if (!AA.roleOn(p, me) || !(cfg.actions && cfg.actions.editOwnProperties)) return json({ error: 'Only the office or this property’s agents can save its pitch' }, 403);
    }
    const now = Date.now();
    const byName = nameIn(team, me) || me;
    const was = (p.pitch && p.pitch.text) || null;
    const rev = ((p.pitch && p.pitch.rev) || 0) + 1;
    if (action === 'clear') {
      await ref.set({ pitch: null }, { merge: true });
      await ref.collection('pitchRevisions').doc('r' + String(rev).padStart(4, '0') + '_' + now).set({ at: now, by: me, byName, how: 'cleared', text: null, was, rev });
      return json({ ok: true, pitch: null });
    }
    const text = String(body.text || '').replace(/\r/g, '').trim().slice(0, MAX_TEXT);
    if (!text) return json({ error: 'The message is empty' }, 400);
    const how = ['edited', 'ai', 'regenerated'].includes(body.how) ? body.how : 'edited';
    const pitch = { text, basis: String(body.basis || '').slice(0, MAX_TEXT), at: now, by: me, byName, how, rev,
      instruction: how === 'ai' ? String(body.instruction || '').slice(0, MAX_INSTRUCTION) : '' };
    await ref.set({ pitch }, { merge: true });
    await ref.collection('pitchRevisions').doc('r' + String(rev).padStart(4, '0') + '_' + now).set({ ...pitch, was });
    return json({ ok: true, pitch });
  } catch (e) {
    console.error('pitch error:', e);
    return json({ error: 'Could not do that just now — try again' }, 500);
  }
}
