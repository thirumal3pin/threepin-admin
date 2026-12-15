// ═══════ VIDEO REVIEW — server side: tell the approvers, keep the list of drafts waiting ═══════
//
//   POST /api/agent { action: 'video-review-notify', listingId, cut }   (api/_agent-work.js routes it)
//
// Owner, 15 Dec 2026: "whenever a video is pasted for approval or review, Swami and Thirumal should get
// the notification / e-mail, and it should be at the top of their day and in their tasks."
//
// The board saves the round itself (track-assets/app.js rvSend / rvDecide — the listing is the record);
// then it calls this, which reads the card back and:
//   · a draft waiting that the approvers were not told about yet → one e-mail to every approver
//     (not to the one who sent it), with the draft's link and a link straight to its review;
//   · keeps videoReviews/{tenant} — the drafts waiting, one small document — up to date, so My Day can
//     put them at the top of an approver's day for one read (api/_agent-listings.js listing-queue),
//     instead of reading every listing.
// Called again after a decision (or a draft sent again), it takes the old entry out.
//
// Database: 3 reads + 1 write a call (the listing, the settings, the list). videoReviews is never open to
// a browser (firestore.rules: default deny).
import * as VR from '../track-assets/video-review.js';
import * as EF from '../track-assets/edit-flow.js';
import { sendEmail } from './_bot-shared.js';

const APP_URL = process.env.APP_URL || 'https://admin.threepin.in';
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
const lc = s => String(s || '').trim().toLowerCase();
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const COL = 'videoReviews';
const CUTS = new Set(EF.CUTS.map(c => c[0]).concat('all'));

// The tests hand in their own mailer and team (no real e-mail, no Auth).
let mailer = sendEmail, teamSource = null;
export const __setMailer = f => { mailer = f || sendEmail; };
export const __setTeam = f => { teamSource = f; };

// Who gets the e-mail: each approver's e-mail (Settings keeps one when they were picked from the team);
// one kept by name only is looked up in the team list.
async function approverEmails(db, tenantId, approvers) {
  const out = new Set(approvers.map(a => lc(a.email)).filter(e => e.includes('@')));
  const byName = approvers.filter(a => !lc(a.email));
  if (byName.length) {
    const team = teamSource ? await teamSource(tenantId) : await (await import('./_agent-work.js')).teamOf(db, tenantId).catch(() => []);
    for (const a of byName) {
      const u = (team || []).find(t => t.email && VR.isApprover([{ name: a.name, email: '' }], '', t.email));
      if (u) out.add(lc(u.email));
    }
  }
  return [...out];
}

export const cutName = (x, k) => (k === 'all' ? 'Video' : EF.cutLabel(x, k));
const placeOf = x => [x.propertyCode, x.title || x.location].filter(Boolean).join(' · ');
export const reviewLink = (id, k) => `${APP_URL}/propertytrack.html?listing=${encodeURIComponent(id)}&review=${encodeURIComponent(k)}`;

export function reviewEmail({ x, k, last, round }) {
  const what = cutName(x, k), place = x.title || x.location || 'a property';
  const subject = `Video to approve: ${what} — ${place}${x.propertyCode ? ' (' + x.propertyCode + ')' : ''}`;
  const href = reviewLink(x.id, k);
  const text = [
    `${last.by || 'The editor'} sent the ${what} of ${placeOf(x) || place} for your approval${round > 1 ? ' (round ' + round + ')' : ''}.`,
    last.note ? `What to look at: ${last.note}` : '',
    '', `Watch the draft: ${last.link}`,
    `Approve it or ask for changes: ${href}`,
    '', 'It is also at the top of your My Day and in My Tasks.',
  ].filter(s => s !== '').join('\n');
  const html = `<!doctype html><html><body style="margin:0;padding:24px 12px;background:#F4F4F4;font-family:Arial,Helvetica,sans-serif;color:#212121">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#FFFFFF;border-radius:12px;overflow:hidden;border:1px solid #E0E0E0">
<tr><td style="background:#F57C00;height:6px;line-height:6px;font-size:0">&nbsp;</td></tr>
<tr><td style="padding:22px 24px 6px">
  <div style="display:inline-block;background:#FFF3E0;color:#B35900;font-size:12px;font-weight:bold;letter-spacing:.06em;text-transform:uppercase;padding:4px 10px;border-radius:99px">Video to approve${round > 1 ? ' · round ' + round : ''}</div>
  <h1 style="font-size:20px;line-height:1.35;margin:14px 0 4px;color:#212121">${esc(what)} — ${esc(place)}</h1>
  <div style="font-size:14px;color:#666666">${esc(x.propertyCode || '')}${x.propertyCode ? ' · ' : ''}sent by ${esc(last.by || 'the editor')}</div>
</td></tr>
${last.note ? `<tr><td style="padding:12px 24px 0"><div style="background:#F7F7F7;border-radius:8px;padding:12px 14px;font-size:14px;line-height:1.5"><span style="color:#666666">What to look at:</span> ${esc(last.note)}</div></td></tr>` : ''}
<tr><td style="padding:18px 24px 6px">
  <a href="${esc(last.link)}" style="display:inline-block;background:#212121;color:#FFFFFF;text-decoration:none;font-weight:bold;font-size:14px;padding:11px 18px;border-radius:8px;margin:0 8px 8px 0">▶ Watch the draft</a>
  <a href="${esc(href)}" style="display:inline-block;background:#F57C00;color:#FFFFFF;text-decoration:none;font-weight:bold;font-size:14px;padding:11px 18px;border-radius:8px;margin:0 0 8px">Approve or ask for changes</a>
</td></tr>
<tr><td style="padding:4px 24px 22px;font-size:13px;color:#666666">It is also at the top of your My Day and in My Tasks.</td></tr>
<tr><td style="padding:12px 24px;background:#FAFAFA;border-top:1px solid #EEEEEE;font-size:12px;color:#888888">3 PIN Realty · Shoot &amp; Media · this goes to the video approvers (Settings → Video approval).</td></tr>
</table></td></tr></table></body></html>`;
  return { subject, text, html };
}

// The entry My Day shows for a draft waiting.
const entryOf = (x, k, rv) => ({
  listingId: x.id, cut: k, what: cutName(x, k), title: String(x.title || x.location || '').slice(0, 140), code: String(x.propertyCode || '').slice(0, 30),
  link: rv.last.link, note: rv.last.note, by: rv.last.by, at: rv.last.at, round: rv.round,
});

export async function videoReviewNotify(db, user, body) {
  if (user.role === 'agent') return json({ ok: false, error: 'For the team only' }, 403);
  const id = String((body && body.listingId) || ''), k = String((body && body.cut) || '');
  if (!id || !CUTS.has(k)) return json({ ok: false, error: 'Which video?' }, 400);
  const [ls, st, ix] = await Promise.all([
    db.collection('listings').doc(id).get(),
    db.collection('settings').doc(user.tenantId).get(),
    db.collection(COL).doc(user.tenantId).get(),
  ]);
  if (!ls.exists || ls.data().tenantId !== user.tenantId) return json({ ok: false, error: 'Not found' }, 404);
  const x = { ...ls.data(), id };
  const cfg = (st.exists && st.data().trackConfig) || {};
  const approvers = (Array.isArray(cfg.approvers) ? cfg.approvers : []).filter(a => a && a.name).map(a => ({ name: String(a.name), email: lc(a.email) }));
  const items = { ...((ix.exists && ix.data().items) || {}) };
  const key = `${id}__${k}`, prior = items[key];
  const rv = VR.reviewState(x, k, EF.cutEdit(x, k));
  let emailed = [], mail = null;
  if (rv.state === 'waiting' && approvers.length) {
    items[key] = entryOf(x, k, rv);
    // Told once per round: the same draft saved again sends nothing.
    if (!prior || prior.at !== rv.last.at) {
      const to = (await approverEmails(db, user.tenantId, approvers)).filter(e => e !== lc(user.email));
      if (to.length) {
        const m = reviewEmail({ x, k, last: rv.last, round: rv.round });
        mail = await mailer(to.join(', '), m.subject, m.text, m.html);
        console.log('video review e-mail', key, 'round', rv.round, '→', to.join(', '), mail && mail.ok ? 'sent' : 'FAILED ' + (mail && mail.error));
        if (mail && mail.ok) emailed = to;
      }
    }
  } else delete items[key];
  // Nothing waits forever on a card that is gone: entries older than 60 days fall off.
  const cutoff = Date.now() - 60 * 86400000;
  for (const [kk, v] of Object.entries(items)) if (!v || !(v.at > cutoff)) delete items[kk];
  await db.collection(COL).doc(user.tenantId).set({ tenantId: user.tenantId, items, approvers, updatedAt: Date.now() });
  return json({ ok: true, state: rv.state, emailed, mailError: mail && !mail.ok ? mail.error || 'not sent' : '' });
}

// For My Day (listing-queue): the drafts waiting for this person, oldest first — [] for anyone who
// does not approve videos.
export async function videosForApprover(db, user) {
  const ix = await db.collection(COL).doc(user.tenantId).get();
  if (!ix.exists) return [];
  const d = ix.data() || {};
  if (!VR.isApprover(d.approvers || [], '', user.email)) return [];
  return Object.values(d.items || {}).filter(v => v && v.listingId && v.link)
    .map(v => ({ ...v, reviewUrl: `propertytrack.html?listing=${encodeURIComponent(v.listingId)}&review=${encodeURIComponent(v.cut)}` }))
    .sort((a, b) => a.at - b.at);
}
