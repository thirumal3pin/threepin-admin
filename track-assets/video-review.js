// ═══════════════════════════════════════════════════════════════════════
// VIDEO REVIEW — a draft sent for approval before it is posted, round by round.
//
// Pure, dependency-free apart from the stage list. Owner, 15 Dec 2026: a video is reviewed while it is
// being edited, the reviewer asks for changes or approves it, every round is kept, and an unapproved
// video can still be scheduled — with a warning. Anyone on the approvers list (Settings →
// Configurations → Video approval) can decide; with nobody on it, none of this shows.
//
// On a card: x.cutReview = { <cut>: { rounds: [round, …] } }, a round being
//   { link, note, at, by,                       — sent: the draft's Drive link, what to look at
//     decision: '' | 'approved' | 'changes',     — '' while it waits
//     decidedAt, decidedBy, reply }             — who decided, and the changes asked (or a word on approval)
// The draft itself stays in Drive, wherever the editor put it: only its link is kept here.
// ═══════════════════════════════════════════════════════════════════════

import { stageKindOf } from './track-pipeline.js';

export const MAX_ROUNDS = 40;
const s = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
const txt = (v, n) => String(v == null ? '' : v).replace(/\r\n?/g, '\n').trim().slice(0, n);
export const isWebLink = u => /^https?:\/\/\S+$/i.test(String(u || '').trim());

function round(r) {
  if (!r || typeof r !== 'object' || !Number(r.at)) return null;
  const decision = r.decision === 'approved' || r.decision === 'changes' ? r.decision : '';
  return {
    link: isWebLink(r.link) ? String(r.link).trim().slice(0, 600) : '',
    note: txt(r.note, 500), at: Number(r.at), by: s(r.by, 60),
    decision, decidedAt: decision ? Number(r.decidedAt) || 0 : 0, decidedBy: decision ? s(r.decidedBy, 60) : '',
    reply: decision ? txt(r.reply, 1000) : ''
  };
}
// Every round of a cut, oldest first.
export function roundsOf(x, k) {
  const r = x && x.cutReview && x.cutReview[k];
  return (r && Array.isArray(r.rounds) ? r.rounds : []).map(round).filter(Boolean).sort((a, b) => a.at - b.at);
}

// Where a cut's review stands:
//   ''        nothing sent yet
//   waiting   the latest draft is with the approvers
//   changes   changes asked — the editor sends it again
//   approved  approved, and not edited since
//   stale     approved, then edited again ("Edit again") — to be sent again
// edit: the cut's edit ({ status, startedAt }) — a fresh start after the approval makes it stale.
export function reviewState(x, k, edit) {
  const rounds = roundsOf(x, k), last = rounds[rounds.length - 1] || null;
  let state = !last ? '' : !last.decision ? 'waiting' : last.decision;
  if (state === 'approved' && edit && edit.status === 'active' && Number(edit.startedAt) > last.decidedAt) state = 'stale';
  const approved = [...rounds].reverse().find(r => r.decision === 'approved') || null;
  return { state, round: rounds.length, last, rounds, approved };
}
export const STATE_LABEL = { '': 'Not sent for review', waiting: 'In review', changes: 'Changes asked', approved: 'Approved', stale: 'Edited again since approval' };

// Should a finished video that was never sent be flagged as not reviewed? Not when it was finished
// before approvals were switched on (Settings → Video approval: since), and not once it is posted —
// the flag is about going live, so day one does not turn every old video red.
export function flagUnsent(edit, since, live) {
  if (!edit || edit.status !== 'done') return false;
  if (live) return false;
  // With approvals on, only a cut finished since then is flagged; one with no finish date is older.
  return !since || Number(edit.doneAt) >= since;
}

// The patch for a card: a draft sent (a new round).
export function sendPatch(x, k, link, note, at, by) {
  if (!isWebLink(link)) return { ok: false, error: 'Paste the draft’s link (Google Drive or another web link)' };
  const cur = reviewState(x, k);
  if (cur.state === 'waiting' && cur.last.link === String(link).trim()) return { ok: false, error: 'This draft is already waiting for review' };
  const rounds = [...cur.rounds, { link: String(link).trim(), note: txt(note, 500), at, by: s(by, 60), decision: '', decidedAt: 0, decidedBy: '', reply: '' }].slice(-MAX_ROUNDS);
  return { ok: true, patch: { cutReview: { ...((x && x.cutReview) || {}), [k]: { rounds } } }, round: rounds.length };
}
// The patch for a decision on the draft waiting: 'approved' or 'changes' (changes need the changes said).
export function decidePatch(x, k, decision, reply, at, by) {
  if (decision !== 'approved' && decision !== 'changes') return { ok: false, error: 'Approve or ask for changes' };
  const cur = reviewState(x, k);
  if (cur.state !== 'waiting') return { ok: false, error: 'There is no draft waiting for review' };
  if (decision === 'changes' && !txt(reply, 1000)) return { ok: false, error: 'Say what to change' };
  const rounds = cur.rounds.slice();
  rounds[rounds.length - 1] = { ...cur.last, decision, decidedAt: at, decidedBy: s(by, 60), reply: txt(reply, 1000) };
  return { ok: true, patch: { cutReview: { ...((x && x.cutReview) || {}), [k]: { rounds } } }, link: cur.last.link };
}

// ── Who approves ──
const norm = v => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().toLowerCase();
const first = v => norm(v).split(' ')[0];
// Is this person (a name, or an email) one of the approvers? approvers: [{ name, email }].
// By email when it is known; otherwise by name, as typed or its first name ("swami.k@…" is Swami).
export function isApprover(approvers, who, email) {
  const w = norm(who), e = norm(email);
  return (approvers || []).some(a => {
    if (!a) return false;
    const an = norm(a.name), ae = norm(a.email);
    if (ae && e) return ae === e;
    if (ae && w.includes('@')) return ae === w;
    const probe = w || e;
    if (!an || !probe) return false;
    if (probe.includes('@')) { const local = probe.split('@')[0].split(/[._\-+]+/).filter(Boolean); return an === local.join(' ') || first(an) === local[0]; }
    return an === probe || first(an) === first(probe);
  });
}

// Every draft waiting for review across the board, oldest first: [{ x, k, last, round, state }] — for the
// approvers' My Tasks. Closed cards (sold, on hold, dropped) are left out. opts.changes: the drafts
// sent back with changes instead (for whoever sent them).
export function reviewTasks(listings, stages, opts) {
  const want = opts && opts.changes ? 'changes' : 'waiting';
  const out = [];
  for (const x of listings || []) {
    if (!x || !x.cutReview) continue;
    const st = (stages || []).find(t => t && t.id === x.stageId);
    const kind = st ? stageKindOf(st) : 'open';
    if (kind && kind !== 'open') continue;
    for (const k of Object.keys(x.cutReview)) {
      const r = reviewState(x, k);
      if (r.state === want) out.push({ x, k, last: r.last, round: r.round, state: r.state, at: want === 'changes' ? r.last.decidedAt : r.last.at });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}
