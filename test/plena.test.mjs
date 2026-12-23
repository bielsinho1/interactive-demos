import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../plena/model.js';
import { FAXES } from '../plena/faxes.js';

const clone = (s) => structuredClone(s);
const one = (id, params = {}) => M.next(M.start(FAXES.filter((f) => f.id === id), { params: { noReply: 0, ...params } }));
const byId = (id) => FAXES.find((f) => f.id === id);

function invariants(s) {
  const all = Object.values(s.faxes);
  const inPile = new Set(s.pile), pending = new Set(s.pending.map((q) => q.id));
  assert.equal(inPile.size, s.pile.length); assert.equal(pending.size, s.pending.length);
  for (const f of all) {
    const places = +inPile.has(f.id) + +pending.has(f.id) + +(s.desk === f.id) + +M.isSettled(f);
    assert.equal(places, 1, `fax ${f.id} is in ${places} places (${f.status})`);
  }
  let t = 0;
  for (const l of s.ledger) { assert.equal(l.t, t); assert.ok(l.dur > 0); t += l.dur; }
  assert.equal(t, s.t, 'every minute on the clock is in the ledger');
}

test('printed faxes agree with what the model believes about them', () => {
  assert.equal(FAXES.length, 14);
  for (const f of FAXES) {
    if (f.missing === 'member ID') assert.ok(!/\d/.test(f.member));
    else assert.match(f.member, /\d/);
    assert.equal(f.missing === 'date of birth', !!f.smudge);
    assert.equal(f.missing === 'clinical notes', f.notes === '');
    assert.equal(!!f.supply, !!f.missing);
    assert.match(f.tel, /^555-01\d\d$/); assert.match(f.from.tel, /^555-01\d\d$/);
    if (f.urgent) assert.equal(f.priority, 'Routine', 'urgent faxes are not labelled as such');
  }
  const [a, b] = FAXES.filter((f) => f.name === 'Barnaby Quill');
  assert.notEqual(a.dob, b.dob); assert.notEqual(a.person, b.person);
  assert.equal(FAXES.filter((f) => f.person === 'odette').length, 2);
});

test('every fax against every action, alone on the desk', () => {
  for (const f of FAXES) for (const action of M.ACTIONS) {
    const s = one(f.id);
    assert.equal(s.t, 3);
    M.act(s, action); invariants(s);
    const g = s.faxes[f.id], types = s.mistakes.map((m) => m.type).sort();
    const cost = { book: 6, call: 10, nurse: 3, return: 3, merge: 2 }[action];
    assert.equal(s.t, 3 + cost, `${f.id} ${action}`);
    if (action === 'merge') { assert.equal(s.desk, f.id); assert.deepEqual(types, []); continue; }
    assert.equal(s.desk, null);
    if (action === 'book') {
      assert.equal(g.status, f.missing ? 'bounce' : 'booked');
      assert.deepEqual(types, f.missing ? [] : [...(f.wrong ? ['booked-not-ours'] : []), ...(f.urgent ? ['urgent-as-routine'] : [])]);
    }
    if (action === 'call') {
      assert.equal(g.status, 'call');
      const at = s.pending[0].at - s.t; assert.ok(at >= 25 && at <= 95);
      assert.deepEqual(types, f.missing ? [] : ['needless-call']);
      M.next(s); invariants(s);
      assert.equal(s.desk, f.id); assert.equal(s.faxes[f.id].missing, null);
      assert.equal(s.faxes[f.id].urgent, f.urgent || f.hiddenUrgent, 'the call reveals what the notes said');
    }
    if (action === 'nurse') { assert.equal(g.status, f.urgent ? 'nurse' : 'nurse-query'); assert.equal(types.length, f.urgent ? 0 : 1); }
    if (action === 'return') { assert.equal(g.status, 'returned'); assert.equal(types.includes('sent-away'), !f.wrong); assert.equal(types.includes('urgent-sent-away'), f.urgent); }
  }
});

test('every pair of faxes and every pair of actions keeps the books straight', () => {
  for (const a of FAXES) for (const b of FAXES) if (a.id !== b.id)
    for (const x of M.ACTIONS) for (const y of M.ACTIONS) {
      const s = M.next(M.start([a, b], { seed: 3 }));
      M.act(s, x); M.next(s); if (!s.ended) M.act(s, y); invariants(s);
      M.finish(s); invariants(s); assert.ok(s.ended);
    }
});

test('merging: the real copy completes a pending fax, the namesake is a mistake', () => {
  const s = M.next(M.start([byId(3), byId(10)], { params: { noReply: 1 } }));
  M.act(s, 'call'); M.next(s);
  assert.equal(M.right(s), 'merge');
  M.act(s, 'merge'); assert.equal(s.pending.length, 0); M.next(s);
  assert.equal(s.desk, 3); assert.equal(s.faxes[3].missing, null);
  M.act(s, 'book'); assert.equal(s.mistakes.length, 0); assert.equal(M.openPatients(s).length, 0);

  const n = M.next(M.start([byId(2), byId(9)])); M.act(n, 'book'); M.next(n);
  assert.equal(M.right(n), 'book'); M.act(n, 'merge');
  assert.deepEqual(n.mistakes.map((m) => m.type), ['merged-strangers']);

  const d = M.next(M.start([byId(10), byId(3)])); M.act(d, 'book'); M.next(d);
  assert.equal(M.right(d), 'merge', 'the incomplete one can also arrive second');
  const dd = M.next(M.start([byId(10), byId(10)].map((f, i) => ({ ...f, id: i }))));
  M.act(dd, 'book'); M.next(dd); M.act(dd, 'book');
  assert.deepEqual(dd.mistakes.map((m) => m.type), ['double-booked']);
});

test('an incomplete booking bounces, and a call that is never answered stays open', () => {
  const s = one(1); M.act(s, 'book'); assert.equal(s.t, 9); M.next(s);
  assert.equal(s.t, 9 + 30 + 2); assert.equal(s.faxes[1].notes[0].type, 'bounced');
  const q = M.next(M.start([byId(1)], { params: { noReply: 1 } })); M.act(q, 'call'); M.next(q);
  assert.ok(q.ended); assert.equal(M.openPatients(q).length, 1); assert.equal(M.longestWait(q).open, true);
});

test('10,000 random mornings end with nothing lost and no fax opened after 11:00', () => {
  for (let r = 0; r < 10000; r++) {
    const s = M.next(M.start(r % 2 ? FAXES : M.randomPile(r), { seed: r, process: M.PROCESSES[r % 4] }));
    let k = 0;
    while (!s.ended) {
      const a = M.ACTIONS[Math.floor(M.draw('walk', r, k++) * 5)];
      M.act(s, a); M.next(s); assert.ok(k < 400);
    }
    invariants(s);
    assert.ok(s.ledger.every((l) => l.t < M.CUTOFF + 15));
  }
});

// Exhaustive search over every sequence of actions, keeping the least work that settles everyone without a mistake.
function brute(s, best = { work: Infinity }) {
  M.next(s);
  const work = M.minutesByKind(s).work;
  if (work >= best.work || s.mistakes.length) return best;
  if (s.ended) { if (!M.openPatients(s).length) best.work = work; return best; }
  // A fruitless search for a copy changes nothing but the clock, so it can never help and is skipped.
  const f = s.faxes[s.desk], tries = M.ACTIONS.filter((x) => x !== M.right(s) && (x !== 'merge' || M.earlierCopy(s, f)));
  for (const a of [M.right(s), ...tries]) brute(M.act(clone(s), a), best);
  return best;
}

test('brute force: nothing beats the careful policy on any triple without the repeated patient', () => {
  let n = 0;
  const F = FAXES.filter((f) => f.id !== 10);
  for (let i = 0; i < F.length; i++) for (let j = i + 1; j < F.length; j++) for (let k = j + 1; k < F.length; k++) {
    const list = [F[i], F[j], F[k]], opt = { params: { noReply: 0, waitMax: 40 } };
    const careful = M.finish(M.start(list, opt), M.right);
    assert.equal(careful.mistakes.length, 0);
    assert.equal(brute(M.start(list, opt)).work, M.minutesByKind(careful).work, list.map((f) => f.id).join());
    n++;
  }
  assert.equal(n, 286);
});

test('brute force: with the repeated patient, hindsight saves only the wasted phone call', () => {
  const list = [byId(3), byId(4), byId(10)], opt = { params: { noReply: 0, waitMax: 40 } };
  const careful = M.minutesByKind(M.finish(M.start(list, opt), M.right)).work;
  const best = brute(M.start(list, opt)).work;
  assert.ok(best <= careful && careful - best <= M.DEFAULTS.call, `${best} vs ${careful}`);
});

test('careful morning on the page: worked by hand', () => {
  const s = M.finish(M.start(FAXES, { params: { noReply: 0, waitMin: 25, waitMax: 25 } }), M.right);
  assert.equal(s.mistakes.length, 0); assert.equal(M.openPatients(s).length, 0);
  const m = M.minutesByKind(s);
  assert.equal(m.read, 14 * 3);
  // Booked: 1 2 3 4 8 9 13 14. Nurse: 6 7 11. Returned: 5 12. Merged: 10.
  assert.equal(m.type, 8 * 3); assert.equal(m.slot, 8 * 3);
  assert.equal(m.chase, 4 * (10 + 2)); assert.equal(m.pass, 3 * 3 + 2 * 3 + 2);
});

test('no gaps and no slips: every process lands on its closed form', () => {
  const list = Array.from({ length: 10 }, (_, i) => ({ id: i, person: `p${i}`, name: `p${i}`, missing: null, urgent: false, hiddenUrgent: false, wrong: false }));
  const p = { missUrgent: 0, missOther: 0, readerErr: 0, boxFalse: 0 };
  const work = (process) => M.simulate(list, process, p, 20).work;
  assert.equal(work('paper'), 10 * 9); assert.equal(work('form'), 90); assert.equal(work('box'), 92); assert.equal(work('reader'), 10 * (1 + 1 + 3));
});

test('missed urgent notes match the closed form, and the reader ties the person at its break-even', () => {
  const list = Array.from({ length: 10 }, (_, i) => ({ id: i, person: `p${i}`, name: `p${i}`, missing: null, urgent: true, hiddenUrgent: false, wrong: false }));
  const missed = (process, params = {}) => M.simulate(list, process, params, 3000).missed;
  const near = (a, b) => assert.ok(Math.abs(a - b) < 0.012, `${a} vs ${b}`);
  near(missed('paper'), 0.15);
  near(missed('box'), 0.15 * (1 - 0.7));
  near(missed('reader'), 0.1 * 0.7);
  near(missed('reader', { readerErr: 1 }), 0.7);
  near(missed('reader', { readerErr: M.readerBreakEven(M.DEFAULTS) }), 0.15);
  assert.equal(missed('reader', { readerErr: 0 }), 0);
  // The same tie must hold on the printed pile, where the slider marks it.
  const onPile = (process, params) => M.simulate(FAXES, process, { noReply: 0, waitMax: 25, ...params }, 3000).missed;
  near(onPile('reader', { readerErr: M.readerBreakEven(M.DEFAULTS) }), onPile('paper'));
});

test('each change can fail, and the form does not find urgent notes', () => {
  const S = (process, params) => M.simulate(FAXES, process, params, 600);
  const paper = S('paper');
  assert.ok(S('reader', { readerErr: 0.5 }).missed > paper.missed);
  assert.ok(Math.abs(S('form', { formFix: 0 }).work - paper.work) < 1e-9);
  assert.ok(Math.abs(S('box', { boxTick: 0, boxFalse: 0, boxSort: 0 }).work - paper.work) < 1e-9);
  const form = S('form');
  assert.ok(form.kinds.chase < paper.kinds.chase / 3); assert.ok(form.missed >= paper.missed - 0.01);
  assert.ok(Math.abs(S('reader').kinds.chase - paper.kinds.chase) < 3);
});

test('every editable minute at 0 and at a silly maximum still ends', () => {
  for (const k of Object.keys(M.DEFAULTS)) for (const v of [0, M.DEFAULTS[k] <= 1 && !['readerRead', 'readerType'].includes(k) ? 1 : 180])
    for (const process of M.PROCESSES) {
      const s = M.finish(M.start(FAXES, { params: { [k]: v }, process }));
      invariants(s); assert.ok(s.ended);
    }
  const zero = Object.fromEntries(Object.keys(M.DEFAULTS).map((k) => [k, 0]));
  for (const process of M.PROCESSES) assert.ok(M.finish(M.start(FAXES, { params: zero, process })).ended);
});

test('same seed, same morning; the summary adds up', () => {
  assert.deepEqual(M.simulate(FAXES, 'reader', {}, 50), M.simulate(FAXES, 'reader', {}, 50));
  const r = M.simulate(FAXES, 'paper', {}, 200);
  assert.ok(Math.abs(r.missed + r.urgentOpen + r.reached - 1) < 1e-9); assert.equal(r.hundred.length, 100);
  assert.ok(Math.abs(M.KINDS.reduce((a, k) => a + r.kinds[k], 0) - r.work) < 1e-9);
});

test('online form: every extra missed urgent note was a patient still open on paper, never one the nurse saw', () => {
  let extra = 0;
  for (let i = 1; i <= 3000; i++) {
    const run = (process) => M.finish(M.start(M.shuffled(FAXES, i), { seed: i, process }));
    const a = run('paper'), b = run('form');
    for (const id of [6, 7, 11]) {
      if (b.faxes[id].status === 'booked' && a.faxes[id].status !== 'booked') { extra++; assert.ok(!M.isSettled(a.faxes[id])); }
      if (a.faxes[id].status === 'booked') assert.equal(b.faxes[id].status, 'booked');
    }
  }
  assert.ok(extra > 100);
});

test('stopping after three faxes keeps the visitor decisions and credits the rest to the clerk', () => {
  const s = M.next(M.start(FAXES, { seed: 233 }));
  for (const a of ['book', 'return', 'nurse']) { M.act(s, a); M.next(s); }
  M.finish(s); invariants(s);
  assert.deepEqual(s.log.filter((l) => l.by === 'you').map((l) => l.action), ['book', 'return', 'nurse']);
  assert.deepEqual(s.mistakes.filter((m) => m.by === 'you').map((m) => m.type), ['sent-away', 'nurse-not-needed']);
  assert.equal(M.calledBy(s, 1), 'you'); assert.equal(M.calledBy(s, 14), 'clerk');
});
