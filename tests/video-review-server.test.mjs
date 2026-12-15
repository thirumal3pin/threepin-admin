// api/_video-review.js: the approvers' e-mail and My Day's list of drafts waiting.
// node tests/video-review-server.test.mjs — no database, no e-mail: a fake of each.
import assert from 'node:assert/strict';
import { videoReviewNotify, videosForApprover, __setMailer, __setTeam, reviewEmail } from '../api/_video-review.js';

const T = 't_test';
function fakeDb(docs) {
  const store = new Map(Object.entries(docs));
  return {
    store,
    collection: c => ({ doc: id => ({
      get: async () => { const v = store.get(c + '/' + id); return { exists: !!v, data: () => (v ? JSON.parse(JSON.stringify(v)) : undefined) }; },
      set: async v => { store.set(c + '/' + id, JSON.parse(JSON.stringify(v))); },
    }) }),
  };
}
const sent = [];
__setMailer(async (to, subject, text, html) => { sent.push({ to, subject, text, html }); return { ok: true }; });
__setTeam(async () => [{ email: 'swami@threepin.in' }, { email: 'thirumal@threepin.in' }, { email: 'rajesh@threepin.in' }]);
const body = async r => JSON.parse(await r.text());
const NOW = Date.now();
const listing = rounds => ({ tenantId: T, title: '2BHK Resale Apartment Loganathan Colony', propertyCode: 'MYLA0004',
  cuts: { igReel: { status: 'active', by: 'Rajesh', startedAt: NOW - 3600e3 } }, cutReview: { igReel: { rounds } } });
const settings = approvers => ({ trackConfig: { approvers } });
const APPROVERS = [{ name: 'Swami', email: 'swami@threepin.in' }, { name: 'Thirumal', email: '' }];
const rajesh = { tenantId: T, email: 'rajesh@threepin.in', role: 'staff' };
let n = 0;
const t = async (name, fn) => { await fn(); n++; };

await t('a draft sent: every approver gets one e-mail, with the draft and its review', async () => {
  sent.length = 0;
  const db = fakeDb({ ['listings/L1']: listing([{ link: 'https://drive.google.com/file/d/abc/view', note: 'New intro', at: NOW, by: 'Rajesh' }]), ['settings/' + T]: settings(APPROVERS) });
  const j = await body(await videoReviewNotify(db, rajesh, { listingId: 'L1', cut: 'igReel' }));
  assert.equal(j.ok, true); assert.equal(j.state, 'waiting');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'swami@threepin.in, thirumal@threepin.in', 'an approver kept by name only is found in the team');
  assert.match(sent[0].subject, /^Video to approve: Reel \+ FB — 2BHK Resale Apartment Loganathan Colony \(MYLA0004\)$/);
  assert.match(sent[0].text, /drive\.google\.com\/file\/d\/abc/);
  assert.match(sent[0].text, /propertytrack\.html\?listing=L1&review=igReel/);
  assert.match(sent[0].html, /New intro/);
  // Told once: the same draft again sends nothing.
  await videoReviewNotify(db, rajesh, { listingId: 'L1', cut: 'igReel' });
  assert.equal(sent.length, 1, 'not e-mailed twice for one round');
  // My Day: the approvers see it; the editor does not.
  const v = await videosForApprover(db, { tenantId: T, email: 'thirumal@threepin.in' });
  assert.equal(v.length, 1); assert.equal(v[0].what, 'Reel + FB'); assert.equal(v[0].code, 'MYLA0004'); assert.equal(v[0].by, 'Rajesh');
  assert.equal(v[0].reviewUrl, 'propertytrack.html?listing=L1&review=igReel');
  assert.deepEqual(await videosForApprover(db, { tenantId: T, email: 'rajesh@threepin.in' }), []);
});

await t('the approver who sends it is not e-mailed; a decision takes it off My Day', async () => {
  sent.length = 0;
  const db = fakeDb({ ['listings/L2']: listing([{ link: 'https://drive.google.com/x', at: NOW, by: 'Swami' }]), ['settings/' + T]: settings(APPROVERS) });
  await videoReviewNotify(db, { tenantId: T, email: 'swami@threepin.in', role: 'admin' }, { listingId: 'L2', cut: 'igReel' });
  assert.equal(sent[0].to, 'thirumal@threepin.in');
  const x = db.store.get('listings/L2');
  x.cutReview.igReel.rounds[0] = { ...x.cutReview.igReel.rounds[0], decision: 'changes', decidedAt: NOW + 1, decidedBy: 'Thirumal', reply: 'Music lower' };
  db.store.set('listings/L2', x);
  const j = await body(await videoReviewNotify(db, { tenantId: T, email: 'thirumal@threepin.in', role: 'admin' }, { listingId: 'L2', cut: 'igReel' }));
  assert.equal(j.state, 'changes'); assert.equal(sent.length, 1, 'a decision e-mails nobody');
  assert.deepEqual(await videosForApprover(db, { tenantId: T, email: 'thirumal@threepin.in' }), []);
});

await t('no approvers set: nothing sent, nothing listed; agents and other offices refused', async () => {
  sent.length = 0;
  const db = fakeDb({ ['listings/L3']: listing([{ link: 'https://drive.google.com/x', at: NOW, by: 'Rajesh' }]), ['settings/' + T]: settings([]) });
  const j = await body(await videoReviewNotify(db, rajesh, { listingId: 'L3', cut: 'igReel' }));
  assert.equal(j.ok, true); assert.equal(sent.length, 0);
  assert.equal((await videoReviewNotify(db, { ...rajesh, role: 'agent' }, { listingId: 'L3', cut: 'igReel' })).status, 403);
  assert.equal((await videoReviewNotify(db, { ...rajesh, tenantId: 'other' }, { listingId: 'L3', cut: 'igReel' })).status, 404);
  assert.equal((await videoReviewNotify(db, rajesh, { listingId: 'L3', cut: 'nope' })).status, 400);
});

await t('the e-mail escapes what people typed', async () => {
  const m = reviewEmail({ x: { id: 'L', title: '<b>x</b>', propertyCode: 'C1' }, k: 'yt', last: { link: 'https://drive.google.com/a', note: '<script>', by: 'R' }, round: 2 });
  assert.doesNotMatch(m.html, /<script>|<b>x<\/b>/);
  assert.match(m.subject, /^Video to approve: YouTube — <b>x<\/b> \(C1\)$/, 'the subject is plain text');
  assert.match(m.html, /round 2/);
});

console.log(`video review server: ${n} groups OK`);
