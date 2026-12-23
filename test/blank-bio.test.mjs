import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../blank-bio/model.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} got ${a}, wanted ${b} ± ${tol}`);
const base = { seats: 62, prev: 0.35, sens: 0.9, spec: 0.9, kappa: 0, price: 0.05 };
const winRate = (s, useTest, runs, from = 5000) => {
  let w = 0;
  for (let i = 0; i < runs; i++) w += M.runTrial(from + i, s, useTest).won;
  return w / runs;
};

test('t distribution matches printed critical values', () => {
  for (const [t, df, p] of [[12.706, 1, 0.05], [2.228, 10, 0.05], [3.169, 10, 0.01], [2.042, 30, 0.05], [2.75, 30, 0.01], [1.98, 120, 0.05], [1.671, 60, 0.1]])
    near(M.tTwoSidedP(t, df), p, 0.0002, `t=${t} df=${df}`);
  // closed forms: df=1 is Cauchy, df=2 is algebraic
  for (const t of [0.1, 1, 5]) {
    near(M.tTwoSidedP(t, 1), 1 - (2 / Math.PI) * Math.atan(t), 1e-10);
    near(M.tTwoSidedP(-t, 2), 1 - t / Math.sqrt(2 + t * t), 1e-10);
  }
  near(M.tTwoSidedP(0, 7), 1, 1e-12);
});

test('Welch test matches a textbook-style hand calculation', () => {
  const a = [1, 2, 3, 4, 5], b = [2, 4, 6, 8, 10];
  const s = (v) => [v.length, v.reduce((x, y) => x + y, 0), v.reduce((x, y) => x + y * y, 0)];
  const w = M.welch(...s(a), ...s(b));
  near(w.t, 3 / Math.sqrt(2.5), 1e-12); // variances 2.5 and 10, five each
  near(w.df, 6.25 / (0.25 / 4 + 4 / 4), 1e-12);
});

test('drug arm mean and variance match a direct simulation of the mixture', () => {
  const rng = M.mulberry32(3);
  for (const [resp, kappa] of [[0.35, 0], [0.6, 0.5]]) {
    let n = 400000, s = 0, q = 0;
    for (let i = 0; i < n; i++) {
      const y = Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng()) + M.DELTA * (rng() < resp ? 1 : kappa);
      s += y; q += y * y;
    }
    const arm = M.drugArm(resp, kappa);
    near(s / n, arm.mean, 0.008); near(q / n - (s / n) ** 2, arm.variance, 0.012);
  }
});

test('power formula agrees with simulated trials', () => {
  for (const s of [base, { ...base, seats: 346 }, { ...base, seats: 200, prev: 0.5 }, { ...base, kappa: 0.5, seats: 100 }]) {
    near(winRate(s, false, 4000), M.power(s.seats, s.prev, s.kappa), 0.03, JSON.stringify(s));
    near(winRate(s, true, 4000), M.power(s.seats, M.testAtDoor(s.prev, s.sens, s.spec).ppv, s.kappa), 0.03, JSON.stringify(s));
  }
});

test('a drug that does nothing wins about 2.5% of the time', () => {
  near(winRate({ ...base, delta: 0 }, false, 8000), 0.025, 0.007);
});

test('required size is the smallest even total reaching 80% power (direct search)', () => {
  for (const prev of [0.1, 0.35, 0.6, 0.9]) for (const kappa of [0, 0.5, 1]) {
    const b = M.bill({ ...base, prev, kappa });
    let n = 4;
    while (M.power(n, prev, kappa) < 0.8 - 1e-7) n += 2;
    assert.equal(b.all, n);
  }
  assert.equal(M.bill(base).all, 346);
});

test('test arithmetic matches counting people one by one', () => {
  for (const [prev, sens, spec] of [[0.35, 0.9, 0.9], [0.1, 0.6, 0.95], [0.8, 1, 0.5]]) {
    const d = M.testAtDoor(prev, sens, spec);
    const next = M.doorway(77);
    let tp = 0, fp = 0, fn = 0, tn = 0, N = 300000;
    for (let i = 0; i < N; i++) {
      const p = next(), r = p.type < prev, inn = r ? p.test < sens : p.test < 1 - spec;
      if (r) inn ? tp++ : fn++; else inn ? fp++ : tn++;
    }
    near(tp / N, d.truePos, 0.004); near(fp / N, d.falsePos, 0.004); near(fn / N, d.falseNeg, 0.004); near(tn / N, d.trueNeg, 0.004);
    near(tp / (tp + fp), d.ppv, 0.006); near(fn / (fn + tn), d.missedAmongNegative, 0.006);
  }
});

test('people tested to fill the seats average seats / share positive', () => {
  let s = 0;
  for (let i = 0; i < 2000; i++) s += M.runTrial(i, base, true).tested;
  near(s / 2000, 62 / M.testAtDoor(0.35, 0.9, 0.9).positive, 1.2);
});

test('reproduces FDA (2019) Table 1 / Simon and Maitournam ratios when the effect is small', () => {
  // perfect test, small effect so the mixture variance term vanishes
  for (const [prev, none, half] of [[1, 1, 1], [0.75, 1.8, 1.3], [0.5, 4, 1.8], [0.25, 16, 2.6]]) {
    const ratio = (k) => M.perArm(prev, k, 0.001) / M.perArm(1, k, 0.001);
    near(ratio(0), none, 0.051); near(ratio(0.5), half, 0.051);
  }
});

test('imperfect test: screened ratio equals sens squared over share positive', () => {
  // Simon: ScreenRat = positive * (PPV / prev)^2, which simplifies to sens^2 / positive. Their slide gives 4.5 at 10%.
  for (const prev of [0.1, 0.25, 0.5]) {
    const d = M.testAtDoor(prev, 0.9, 0.9);
    const ratio = d.positive * M.perArm(prev, 0, 0.001) / M.perArm(d.ppv, 0, 0.001);
    near(ratio, 0.81 / d.positive, 1e-5);
  }
  near(0.81 / M.testAtDoor(0.1, 0.9, 0.9).positive, 4.5, 1e-9);
});

test('at the break-even price the two bills match, and the verdict flips across it', () => {
  for (const s of [base, { ...base, prev: 0.8 }, { ...base, kappa: 0.5 }]) {
    const be = M.bill(s).breakEven;
    const at = M.bill({ ...s, price: be });
    near(at.costTest / at.costAll, 1, 0.05);
    assert.equal(M.verdict(M.bill({ ...s, price: be * 0.6 })), 'test');
    assert.equal(M.verdict(M.bill({ ...s, price: be * 1.6 })), 'skip');
  }
});

test('a useless test never pays', () => {
  const b = M.bill({ ...base, sens: 0.5, spec: 0.5, price: 0.005 });
  near(b.breakEven, 0, 1e-9);
  assert.notEqual(M.verdict(b), 'test');
  assert.equal(M.verdict(M.bill({ ...base, kappa: 1 })), 'skip');
});

test('finite and sane at every corner of the controls', () => {
  for (const prev of [0.1, 0.9]) for (const sens of [0.5, 1]) for (const spec of [0.5, 1]) for (const kappa of [0, 1]) for (const price of [0.005, 3]) {
    const s = { ...base, prev, sens, spec, kappa, price };
    const b = M.bill(s);
    for (const v of [b.all, b.enrolled, b.tested, b.costTest, b.breakEven]) assert.ok(Number.isFinite(v) && (v > 0 || v === b.breakEven), JSON.stringify({ s, b }));
    assert.ok(b.tested >= b.enrolled);
    for (const seats of [20, 500]) {
      const t = M.runTrial(1, { ...s, seats }, true, true);
      assert.equal(t.people.filter((p) => p.enters).length, seats);
      assert.ok(t.p >= 0 && t.p <= 1);
    }
  }
});

test('same seed, same trial; people keep their identity when controls move', () => {
  assert.equal(M.runTrial(9, base, true).p, M.runTrial(9, base, true).p);
  const a = M.runTrial(9, base, false, true).people, b = M.runTrial(9, base, true, true).people;
  a.forEach((p, i) => assert.equal(p.responder, b[i].responder));
});

test('the verdict never contradicts the break-even price', () => {
  for (let prev = 0.1; prev < 0.91; prev += 0.1) for (const sens of [0.5, 0.7, 0.9, 1]) for (const spec of [0.5, 0.55, 0.9, 1])
    for (const kappa of [0, 0.5, 0.95, 1]) for (const price of [0.005, 0.05, 0.25, 1, 5]) {
      const b = M.bill({ prev, sens, spec, kappa, price }), v = M.verdict(b);
      if (v === 'test') assert.ok(price < b.breakEven);
      if (v === 'skip') assert.ok(price >= b.breakEven);
    }
});
