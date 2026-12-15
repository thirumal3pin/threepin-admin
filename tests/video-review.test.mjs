// Video review (track-assets/video-review.js) — drafts sent for approval, round by round: the one
// reading the board, the Editor view, Posting and the CRM's Daily task share.
import { roundsOf, reviewState, sendPatch, decidePatch, isApprover, reviewTasks, isWebLink, flagUnsent } from '../track-assets/video-review.js';

let failed = 0;
const check = (label, cond, detail) => { if (!cond) { failed++; console.log('  FAIL  ' + label + (detail !== undefined ? ' — ' + detail : '')); } };
console.log('3 PIN Realty — video review\n');

const ST = [{ id: 's4', key: 'shoot_done', name: 'Shoot done' }, { id: 's7', key: 'closed', name: 'Sold / Rented' }];
const LINK = 'https://drive.google.com/file/d/abc/view', LINK2 = 'https://drive.google.com/file/d/def/view';
let x = { id: 'a', stageId: 's4' };
const apply = r => { if (r.ok) x = { ...x, ...r.patch }; return r; };

check('Nothing sent: no state', reviewState(x, 'igReel').state === '' && reviewState(x, 'igReel').round === 0);
check('A link is needed to send', !sendPatch(x, 'igReel', 'not a link', '', 1, 'Rajesh').ok && !sendPatch(x, 'igReel', '', '', 1, 'Rajesh').ok);
check('…an ordinary web link is a link', isWebLink(LINK) && !isWebLink('drive.google.com/x'));
apply(sendPatch(x, 'igReel', LINK, 'Check the music', 100, 'Rajesh'));
let r = reviewState(x, 'igReel');
check('Sent: waiting, round 1, the link and note kept', r.state === 'waiting' && r.round === 1 && r.last.link === LINK && r.last.note === 'Check the music' && r.last.by === 'Rajesh', JSON.stringify(r));
check('…the same draft again while waiting is refused', !sendPatch(x, 'igReel', LINK, '', 101, 'Rajesh').ok);
check('…other cuts untouched', reviewState(x, 'yt').state === '');
check('Changes need the changes said', !decidePatch(x, 'igReel', 'changes', '  ', 200, 'Swami').ok);
check('…a decision must be approve or changes', !decidePatch(x, 'igReel', 'maybe', 'x', 200, 'Swami').ok);
apply(decidePatch(x, 'igReel', 'changes', 'Shorter intro', 200, 'Swami'));
r = reviewState(x, 'igReel');
check('Changes asked: state, who, what', r.state === 'changes' && r.last.decidedBy === 'Swami' && r.last.reply === 'Shorter intro' && r.last.decidedAt === 200);
check('…no second decision without a new draft', !decidePatch(x, 'igReel', 'approved', '', 250, 'Swami').ok);
apply(sendPatch(x, 'igReel', LINK2, '', 300, 'Rajesh'));
check('Sent again: round 2, waiting', reviewState(x, 'igReel').state === 'waiting' && reviewState(x, 'igReel').round === 2);
const d = apply(decidePatch(x, 'igReel', 'approved', '', 400, 'Thirumal'));
r = reviewState(x, 'igReel');
check('Approved: state, the approved round, its link returned', r.state === 'approved' && r.approved.link === LINK2 && r.approved.decidedBy === 'Thirumal' && d.link === LINK2);
check('…every round kept, oldest first', roundsOf(x, 'igReel').map(o => o.decision).join(',') === 'changes,approved');
check('Edited again after approval: stale', reviewState(x, 'igReel', { status: 'active', startedAt: 500 }).state === 'stale');
check('…started before the approval: still approved', reviewState(x, 'igReel', { status: 'active', startedAt: 350 }).state === 'approved');
check('…done: still approved', reviewState(x, 'igReel', { status: 'done', startedAt: 500 }).state === 'approved');
check('Bad rounds are dropped, not thrown on', roundsOf({ cutReview: { yt: { rounds: [null, { at: 0 }, { at: 5, link: 'x', decision: 'odd' }] } } }, 'yt').length === 1
  && roundsOf({ cutReview: { yt: { rounds: [{ at: 5, link: 'x', decision: 'odd' }] } } }, 'yt')[0].decision === '');

const AP = [{ name: 'Swami', email: 'swami@threepin.in' }, { name: 'Thirumal R', email: '' }];
check('Approver by email', isApprover(AP, 'Someone', 'swami@threepin.in'));
check('…by email, a different person with the same first name is not', !isApprover([{ name: 'Swami', email: 'swami@threepin.in' }], 'Swami', 'swami.other@x.com'));
check('…by name when no email is kept', isApprover(AP, 'Thirumal', '') && isApprover(AP, '', 'thirumal@threepin.in'));
check('…not on the list', !isApprover(AP, 'Rajesh', 'rajesh@threepin.in'));
check('…an empty list approves nobody', !isApprover([], 'Swami', 'swami@threepin.in'));

const tasks = reviewTasks([
  { id: 'b', stageId: 's4', cutReview: { yt: { rounds: [{ link: LINK, at: 50 }] } } },
  x,
  { id: 'c', stageId: 's7', cutReview: { yt: { rounds: [{ link: LINK, at: 10 }] } } },
  { id: 'd', stageId: 's4', cutReview: { igStory: { rounds: [{ link: LINK, at: 20 }] }, yt: { rounds: [{ link: LINK, at: 30, decision: 'approved', decidedAt: 40 }] } } }
], ST);
check('Tasks: drafts waiting only, closed cards left out, oldest first', tasks.map(t => t.x.id + '/' + t.k).join(',') === 'd/igStory,b/yt', JSON.stringify(tasks.map(t => t.x.id + '/' + t.k)));

check('Changes tasks: the drafts sent back, for whoever sent them', JSON.stringify(reviewTasks([{ id: 'q', stageId: 's4', cutReview: { yt: { rounds: [{ link: LINK, at: 5, by: 'Rajesh', decision: 'changes', decidedAt: 9, reply: 'x' }] } } }], ST, { changes: true }).map(t => [t.x.id, t.k, t.at])) === '[["q","yt",9]]');

check('Unsent flag: a finished video, since approvals began, not posted', flagUnsent({ status: 'done', doneAt: 200 }, 100, false));
check('…not one finished before approvals began', !flagUnsent({ status: 'done', doneAt: 50 }, 100, false));
check('…not once posted', !flagUnsent({ status: 'done', doneAt: 200 }, 100, true));
check('…not one still being edited', !flagUnsent({ status: 'active' }, 0, false));
check('…no start date kept: every finished one', flagUnsent({ status: 'done', doneAt: 5 }, 0, false));
check('…not a finished one with no finish date once approvals began', !flagUnsent({ status: 'done' }, 100, false));

console.log(failed ? `\n${failed} failed` : 'video review: all OK');
process.exit(failed ? 1 : 0);
