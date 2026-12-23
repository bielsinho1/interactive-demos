import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../ambral/model.js';
import { NAMES } from '../ambral/names.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b} (tolerance ${tol})`);
const weights = M.trainScore();
const stories = (n, seed) => { const r = M.rng(seed); return Array.from({ length: n }, () => M.drawStory(r)); };

test('base rate: exact from the mix, and reproduced by drawing', () => {
  const m = M.MIX;
  near(Object.values(m).reduce((a, b) => a + b), 1, 1e-12);
  let fading = 0; for (let i = 0; i < 1000; i++) fading += M.leaveChance('fading', 0.15 + 0.5 * (i + 0.5) / 1000) / 1000;
  near(m.external + m.fading * fading + m.seasonal * M.leaveChance('seasonal', 0) + m.onboarding * M.leaveChance('onboarding', 0), M.BASE_RATE, 1e-9);
  const n = 200000, s = stories(n, 7), left = s.filter((a) => a.leaves);
  near(left.length / n, M.BASE_RATE, 4 * Math.sqrt(0.09 / n));
  near(left.filter((a) => a.state === 'external').length / left.length, 0.4, 0.015, 'silent share quoted on the page');
});

test('a wall has exactly the promised leavers, and matches rejection of whole walls', () => {
  for (const k of [3, 6, 12]) for (let s = 0; s < 30; s++) {
    const w = M.visibleWall(s, k);
    assert.equal(w.length, 60); assert.equal(w.filter((a) => a.leaves).length, k);
  }
  const count = (walls) => { const c = {}; let t = 0; for (const w of walls) for (const a of w) { const key = a.state + a.leaves; c[key] = (c[key] ?? 0) + 1; t++; } return Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v / t])); };
  const r = M.rng(5), brute = [];
  while (brute.length < 2000) { const w = Array.from({ length: 60 }, () => M.drawStory(r)); if (w.filter((a) => a.leaves).length === 6) brute.push(w); }
  const a = count(brute), b = count(Array.from({ length: 600 }, (_, i) => M.drawWall(i + 1, 6)));
  for (const k of Object.keys(a)) near(a[k], b[k] ?? 0, 0.012, k);
});

test('leavers are not placed in telling positions', () => {
  const at = Array(60).fill(0);
  for (let s = 0; s < 3000; s++) M.drawWall(s, 6).forEach((a, i) => { at[i] += a.leaves; });
  const chi = at.reduce((x, o) => x + (o - 300) ** 2 / 300, 0);
  assert.ok(chi < 100, `chi-square ${chi}`); // 59 degrees of freedom, p about 0.0007
});

test('hypergeometric against full enumeration', () => {
  for (const [total, bad, calls] of [[10, 3, 4], [12, 5, 6], [9, 2, 8]]) {
    const c = {}; let all = 0;
    for (let m = 0; m < 1 << total; m++) {
      let size = 0, hit = 0;
      for (let i = 0; i < total; i++) if (m >> i & 1) { size++; if (i < bad) hit++; }
      if (size === calls) { all++; c[hit] = (c[hit] ?? 0) + 1; }
    }
    for (let x = 0; x <= bad; x++) {
      near(M.randomExactly(x, calls, bad, total), (c[x] ?? 0) / all, 1e-12);
      let tail = 0; for (let k = x; k <= bad; k++) tail += (c[k] ?? 0) / all;
      near(M.randomAtLeast(x, calls, bad, total), tail, 1e-12);
    }
  }
  near(M.randomAtLeast(0, 8, 6), 1, 1e-12); near(M.randomAtLeast(6, 60, 6), 1, 1e-9);
});

test('caught curves against brute force, for both rankings', () => {
  for (let s = 0; s < 20; s++) {
    const w = M.visibleWall(s, 6);
    for (const { order, values } of [M.rankByScore(w, weights, 6), M.rankByRule(w)]) {
      assert.deepEqual([...order].sort((a, b) => a - b), w.map((_, i) => i));
      const curve = M.caughtCurve(w, order), sign = values[order[0]] >= values[order[59]] ? 1 : -1;
      for (const n of [0, 1, 8, 31, 60]) {
        const called = w.filter((_, i) => values.filter((v, j) => sign * v > sign * values[i] || (v === values[i] && j < i)).length < n);
        assert.equal(curve[n], called.filter((a) => a.leaves).length);
      }
      assert.equal(curve[60], 6);
    }
  }
});

test('the fit recovers known coefficients and solves its own equations', () => {
  const r = M.rng(3), g = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
  const X = Array.from({ length: 40000 }, () => [g(), g()]), y = X.map((x) => +(r() < M.logistic(-1 + 0.8 * x[0] - 1.5 * x[1])));
  const w = M.fitLogistic(X, y, 0);
  [-1, 0.8, -1.5].forEach((t, i) => near(w[i], t, 0.05));
  near(X.reduce((s, x, i) => s + y[i] - M.logistic(w[0] + w[1] * x[0] + w[2] * x[1]), 0), 0, 1e-5);
});

test('training data is separate from every wall', () => {
  const seeds = new Set([M.TRAINING_SEED]);
  for (let i = 0; i < 9999; i++) { seeds.add(M.streamSeed('wall', i)); }
  for (const k of [3, 6, 12]) for (let i = 0; i < 2000; i++) seeds.add(M.streamSeed('other' + k, i));
  assert.equal(seeds.size, 1 + 9999 + 6000);
  const key = (a) => a.usage.join() + a.reply.join(), train = new Set(M.drawAccounts(M.TRAINING_SEED, 8000).map(key));
  for (let s = 1; s < 300; s++) for (const a of M.visibleWall(s, 6)) assert.ok(!train.has(key(a)));
});

test('the score reads the signals only, never the hidden story', () => {
  const a = M.visibleWall(1, 6)[0];
  assert.equal(M.score(weights, a), M.score(weights, { usage: a.usage, tickets: a.tickets, reply: a.reply }));
});

test('calibration on unseen accounts, by bins', () => {
  const bins = Array.from({ length: 5 }, () => [0, 0, 0]);
  for (const a of M.drawAccounts(4242, 30000)) { const p = M.score(weights, a), b = bins[Math.min(4, Math.floor(p * 5))]; b[0]++; b[1] += p; b[2] += a.leaves; }
  for (const [n, p, y] of bins) { assert.ok(n > 200); near(p / n, y / n, 0.07); }
});

test('external losses score like steady accounts', () => {
  const avg = (st) => { const v = M.drawAccounts(77, 30000).filter((a) => a.state === st).map((a) => M.score(weights, a)); return v.reduce((a, b) => a + b) / v.length; };
  near(avg('external'), avg('steady'), 0.01);
});

test('claims on the page: the score wins on average, loses on some walls, is mostly wrong at 8 calls', () => {
  const d = M.digest(M.otherWalls(weights, 6, 0, 1000), 6);
  assert.ok(d.score[8] > d.rule[8] && d.rule[8] > 0.8 * 2);
  assert.ok(d.ruleWins[8] > 0.03);
  assert.ok(d.score[8] / 8 < 0.5);
  for (const n of [0, 8, 60]) { near(d.scoreSpread[n].reduce((a, b) => a + b), 1, 1e-9); near(d.scoreSpread[n].reduce((s, p, k) => s + p * k, 0), d.score[n], 1e-9); }
  near(d.score[60], 6, 1e-9); assert.equal(d.score[0], 0);
});

test('money: hand example and control extremes', () => {
  near(M.net(3, 8, { save: 0.2, worth: 6000, cost: 200 }), 2000, 1e-9);
  const curve = Array.from({ length: 61 }, (_, n) => Math.min(6, n * 0.5));
  assert.deepEqual(M.bestLine(curve, { save: 0, worth: 6000, cost: 200 }), { calls: 0, value: 0 });
  assert.deepEqual(M.bestLine(curve, { save: 0, worth: 0, cost: 0 }), { calls: 0, value: 0 });
  assert.deepEqual(M.bestLine(curve, { save: 1, worth: 100, cost: 0 }), { calls: 12, value: 600 });
  assert.equal(M.bestLine(curve, { save: 0.1, worth: 1000, cost: 51 }).calls, 0);
  assert.equal(M.bestLine(curve, { save: 0.1, worth: 1000, cost: 49 }).calls, 12);
});

test('same seed, same wall; enough distinct names', () => {
  assert.deepEqual(M.visibleWall(4821, 6), M.visibleWall(4821, 6));
  assert.notDeepEqual(M.visibleWall(4821, 6), M.visibleWall(4822, 6));
  assert.ok(new Set(NAMES).size === NAMES.length && NAMES.length >= 60);
});

test('the first wall is the one closest to the average, by the stated criterion', () => {
  const d = M.digest(M.otherWalls(weights, 6, 0, 2000), 6);
  let best = 0, gap = Infinity;
  for (let n = 1; n <= 9999; n++) { const g = M.gapFromAverage(M.visibleWall(n, 6), weights, d); if (g < gap) { gap = g; best = n; } }
  assert.equal(best, M.FIRST_WALL);
  const w = M.visibleWall(best, 6), at8 = (r) => M.caughtCurve(w, r.order)[8];
  assert.ok(Math.abs(at8(M.rankByScore(w, weights, 6)) - d.score[8]) < 0.6 && Math.abs(at8(M.rankByRule(w)) - d.rule[8]) < 0.6);
  assert.ok(Math.abs(w.filter((a) => a.leaves && a.state === 'external').length - d.silent) < 0.6);
});
