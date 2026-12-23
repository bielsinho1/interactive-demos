import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../ordo-labs/model.js';

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} got ${a}, wanted ${b} within ${tol}`);
const grid = (f) => M.TIMES.map(f);

/* ---------- integration ---------- */
test('Gaussian of known area on a sloping baseline integrates to that area', () => {
  const A = 18000; // counts x s
  const y = grid((t) => 200 + 300 * (t - 1.8) + (A / 60) * M.gaussian(t, 2.2, 0.025));
  near(M.integrate(y, [2.0, 2.4]).area, A, A * 1e-4);
});
test('Truncated Gaussian matches the closed form, baseline wedge included', () => {
  // limits at +-2 sigma: area between = erf(sqrt 2) A, minus the rectangle under the chord at height f(2 sigma)
  const A = 60000, s = 0.04, y = grid((t) => (A / 60) * M.gaussian(t, 2.2, s));
  const inside = 0.954499736 * A, r = M.integrate(y, [2.12, 2.28]);
  const chord = ((r.b0 + r.b1) / 2) * 0.16 * 60;
  near(r.area, inside - chord, A * 1e-3);
});
test('EMG has unit area, mean mu + tau, and tends to a Gaussian', () => {
  let sum = 0, mean = 0; const h = 0.0005;
  for (let t = 1.5; t < 3.5; t += h) { const v = M.emg(t, 2.1, 0.022, 0.018) * h; sum += v; mean += t * v; }
  near(sum, 1, 1e-5); near(mean, 2.118, 1e-4);
  near(M.emg(2.12, 2.1, 0.03, 0.001), M.gaussian(2.119, 2.1, 0.03), 0.05);
});

/* ---------- regression ---------- */
test('Weighted 1/x^2 line matches a hand-worked example', () => {
  // points (1,3) (2,4) (4,9); weights 1, 1/4, 1/16
  // Sw=21/16  Swx=7/4  Swy=73/16  Swxx=3  Swxy=29/4
  // D = 63/16-49/16 = 7/8 ; slope=(609/64 - 511/64)/D = (98/64)/(7/8) = 7/4 ; intercept=(73/16-49/16)/(21/16)=8/7
  const f = M.fitWeighted([{ x: 1, y: 3 }, { x: 2, y: 4 }, { x: 4, y: 9 }]);
  near(f.slope, 7 / 4, 1e-12); near(f.intercept, 8 / 7, 1e-12);
});
test('Fit is a minimum of the weighted squares (brute force)', () => {
  const p = [[1, 0.021], [2, 0.043], [5, 0.098], [10, 0.21], [50, 1.02], [100, 1.95]].map(([x, y]) => ({ x, y }));
  const f = M.fitWeighted(p), sse = (a, b) => p.reduce((s, { x, y }) => s + ((y - a * x - b) / x) ** 2, 0), best = sse(f.slope, f.intercept);
  for (const da of [-1e-4, 0, 1e-4]) for (const db of [-1e-4, 0, 1e-4]) assert.ok(sse(f.slope + da, f.intercept + db) >= best - 1e-15);
});
test('One point, or repeated x, gives no line', () => {
  assert.equal(M.fitWeighted([]), null);
  assert.equal(M.fitWeighted([{ x: 5, y: 1 }]), null);
  assert.equal(M.fitWeighted([{ x: 5, y: 1 }, { x: 5, y: 2 }]), null);
});

/* ---------- ICH M10 3.3.2 on constructed runs ---------- */
const NOM = [1, 2, 5, 10, 25, 50, 80, 100];
const cals = (bias = {}, out = []) => NOM.map((n) => ({ nominal: n, bias: bias[n] || 0, excluded: out.includes(n) }));
const qcs = (l, m, h) => [...l.map((b) => ({ level: 'low', nominal: 3, bias: b })), ...m.map((b) => ({ level: 'mid', nominal: 40, bias: b })), ...h.map((b) => ({ level: 'high', nominal: 75, bias: b }))];
const run = (c, q) => M.judge(c, q).accepted;
test('One QC of six outside 15% does not reject the run', () => assert.equal(run(cals(), qcs([40, 2], [0, 0], [0, 0])), true));
test('Two QCs out at different levels still pass (4 of 6)', () => assert.equal(run(cals(), qcs([40, 2], [-30, 0], [0, 0])), true));
test('Two QCs out at the same level reject, although 4 of 6 pass', () => {
  const r = M.judge(cals(), qcs([16, 16], [0, 0], [0, 0]));
  assert.equal(r.rules.total.ok, true); assert.deepEqual(r.rules.levels.failing, ['low']); assert.equal(r.accepted, false);
});
test('Three out, one per level, reject on the two-thirds rule alone', () => {
  const r = M.judge(cals(), qcs([16, 0], [16, 0], [16, 0]));
  assert.equal(r.rules.levels.ok, true); assert.equal(r.rules.total.ok, false); assert.equal(r.accepted, false);
});
test('15% exactly passes, just above fails', () => {
  assert.equal(run(cals(), qcs([15, 20], [0, 0], [0, 0])), true);
  assert.equal(run(cals(), qcs([15.01, 20], [0, 0], [0, 0])), false);
  assert.equal(run(cals(), qcs([-15, 20], [0, 0], [0, 0])), true);
});
test('Calibrators: 20% at the LLOQ, 15% elsewhere, 75% must hold', () => {
  const g = qcs([0, 0], [0, 0], [0, 0]);
  assert.equal(M.judge(cals({ 1: 19 }), g).rules.cals.pass, 8);
  assert.equal(M.judge(cals({ 2: 19 }), g).rules.cals.pass, 7);
  assert.equal(run(cals({ 2: 19, 5: 19 }), g), true);
  assert.equal(run(cals({ 2: 19, 5: 19, 10: 19 }), g), false);
});
test('Six levels are the minimum even at 100%', () => {
  const five = cals().slice(0, 5).concat(cals().slice(7)).slice(1); // 5 levels
  assert.equal(five.length, 5); assert.equal(M.judge(five, qcs([0, 0], [0, 0], [0, 0])).rules.cals.ok, false);
});
test('A promoted LLOQ keeps 15%, and the range must still cover three QC levels', () => {
  const g = qcs([0, 0], [0, 0], [0, 0]);
  assert.equal(M.judge(cals({ 2: 18 }, [1]), g).calRows[1].ok, false);
  assert.equal(M.judge(cals({}, [1]), g).accepted, true);
  assert.equal(M.judge(cals({}, [1, 2]), g).rules.range.ok, false); // range starts at 5, low QC is 3
  assert.equal(M.judge(cals({}, [100]), g).accepted, true);
  assert.equal(M.judge(cals({}, [80, 100]), g).rules.range.ok, false); // high QC is 75
});
test('No calibrators and missing values reject without crashing', () => {
  assert.equal(run(cals({}, NOM), qcs([0, 0], [0, 0], [0, 0])), false);
  assert.equal(run(cals(), qcs([null, null], [0, 0], [0, 0])), false);
});

/* ---------- the run on the page ---------- */
const SEED = 1240, T = M.acquire(SEED), base = M.newRecord();
base.limits['L2.a'] = [M.AUTO[0], M.valley(T.at(-1).analyte)];
test('Page run: one cut flips the verdict and leaves the reported number identical', () => {
  const auto = M.evaluate(T, M.newRecord()), cut = M.evaluate(T, base);
  assert.equal(auto.accepted, false); assert.equal(cut.accepted, true);
  assert.equal(auto.sample.conc, cut.sample.conc);
  assert.ok(auto.calRows.every((c) => c.ok));
});
test('Moving study sample limits moves its number and never the verdict', () => {
  const ref = M.evaluate(T, base);
  for (const side of [0, 1]) assert.ok(M.sweep(T, base, 'S1', 'a', side).out.every((o) => o.ok));
  const r = M.cloneRecord(base); r.limits['S1.a'] = [2.02, 2.2];
  assert.notEqual(M.evaluate(T, r).sample.conc, ref.sample.conc);
});
test('Recovered concentrations agree with what was put in the vials (many runs)', () => {
  let sum = 0, n = 0;
  for (let s = 1; s <= 200; s++) {
    const truth = Object.fromEntries(M.drawVials(s).map((v) => [v.id, v])), ev = M.evaluate(M.acquire(s), M.newRecord());
    for (const id of ['M1', 'H1', 'M2', 'H2', 'S1']) { sum += ev.inj[id].conc / (truth[id].analyte / truth[id].is) - 1; n++; }
  }
  near(sum / n, 0, 0.01, 'mean relative error');
});
test('Carryover adds to the next injection and is judged by response', () => {
  const none = M.evaluate(T, base), some = M.evaluate(M.acquire(SEED, { carry: 0.002 }), base);
  assert.ok(none.carryover.ok);
  // 0.2% of a 100 ng/mL injection is 0.2 ng/mL against a 1 ng/mL LLOQ: about 20 points
  near(some.carryover.analyte - none.carryover.analyte, 20, 4);
  assert.ok(some.inj.L2.bias > none.inj.L2.bias);
});
test('Spiking changes only that vial', () => {
  const t2 = M.acquire(SEED, { spike: { M1: 0.2 } });
  T.forEach((tr, i) => (tr.id === 'M1' ? assert.notDeepEqual(tr, t2[i]) : assert.deepEqual(tr, t2[i])));
  near(M.evaluate(t2, base).inj.M1.conc / M.evaluate(T, base).inj.M1.conc, 1.2, 0.01);
});
test('Every extreme of every control gives finite numbers or an explicit null', () => {
  const first = M.TIMES[2], last = M.TIMES[M.GRID.n - 3], step = M.GRID.step;
  for (const lab of [{}, { carry: 0.003 }, { spike: { L2: -0.2 } }, { spike: { H2: 0.2 }, carry: 0.003 }])
    for (const lim of [[first, last], [first, first + 6 * step], [last - 6 * step, last]])
      for (const ch of ['a', 's']) for (const id of ['L2', 'C1', 'S1', 'B2', 'Z']) {
        const r = M.cloneRecord(base); r.limits[id + '.' + ch] = lim;
        const ev = M.evaluate(M.acquire(SEED, lab), r);
        for (const k in ev.inj) assert.ok(ev.inj[k].conc === null || Number.isFinite(ev.inj[k].conc), `${id} ${ch} ${k}`);
        assert.equal(typeof ev.accepted, 'boolean');
      }
});

/* ---------- hashes and trail ---------- */
test('SHA-256 matches the FIPS 180 "abc" vector', async () => {
  assert.equal(await M.sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});
test('Raw file is reproducible and any lab change alters its hash', async () => {
  const h = await M.sha256(M.rawFile(M.acquire(SEED)));
  assert.equal(h, await M.sha256(M.rawFile(M.acquire(SEED))));
  assert.notEqual(h, await M.sha256(M.rawFile(M.acquire(SEED, { carry: 0.0001 }))));
});
test('Chain detects edits, deletions, reordering, and an entry rehashed on its own', async () => {
  let c = [];
  for (let i = 0; i < 4; i++) c = await M.append(c, { at: '2026-01-01T00:00:0' + i + 'Z', who: 'x', field: 'f', old: '' + i, new: 'n', reason: 'r', raw: 'h' });
  assert.equal(await M.firstBroken(c), 0);
  for (const k of ['at', 'who', 'field', 'old', 'new', 'reason', 'raw']) {
    const t = c.map((e) => ({ ...e })); t[1][k] += '!'; assert.equal(await M.firstBroken(t), 2, k);
  }
  assert.equal(await M.firstBroken([c[0], c[2], c[3]]), 2);
  assert.equal(await M.firstBroken([c[0], c[2], c[1], c[3]]), 2);
  const again = (await M.append([c[0]], { ...c[1], reason: 'other' }))[1];
  assert.equal(await M.firstBroken([c[0], again, c[2], c[3]]), 3);
  assert.equal(await M.firstBroken([]), 0);
});
test('A change without a reason is refused', async () => { await assert.rejects(M.append([], { reason: '  ' })); });
test('Diff lists old and new values, and nothing for an identical record', () => {
  assert.deepEqual(M.diff(base, M.cloneRecord(base)), []);
  const r = M.cloneRecord(base); r.limits['L2.a'] = [2.02, 2.3]; r.excluded = ['C3']; r.lab.carry = 0.001;
  const d = M.diff(base, r);
  assert.equal(d.length, 3); assert.match(d[0].new, /2\.300/); assert.equal(d[1].old, 'in the fit'); assert.equal(d[2].new, '0.10%');
  const all = M.cloneRecord(base); for (const s of M.SEQUENCE) all.limits[s.id + '.a'] = [2.02, 2.25];
  assert.equal(M.diff(base, all).length, 1);
});

/* ---------- signature ---------- */
test('Digest: same recorded state gives the same digest, any recorded change gives another', async () => {
  const chain = await M.append([], { at: 'a', who: 'w', field: 'f', old: 'o', new: 'n', reason: 'r', raw: 'h' });
  const d = await M.recordDigest(base, T, chain);
  assert.equal(await M.recordDigest(M.cloneRecord(base), M.acquire(SEED), chain), d);
  const lim = M.cloneRecord(base); lim.limits['S1.a'] = [2.02, 2.3];
  assert.notEqual(await M.recordDigest(lim, T, chain), d);
  const lab = M.cloneRecord(base); lab.lab.carry = 0.001;
  assert.notEqual(await M.recordDigest(lab, M.acquire(SEED, lab.lab), chain), d);
  assert.notEqual(await M.recordDigest(base, T, [{ ...chain[0], reason: 'x' }]), d);
});
test('Only the latest of several overlapping jobs delivers, whatever order they finish in', async () => {
  const got = [], run = M.latest((v, ms) => new Promise((r) => setTimeout(() => r(v), ms)), (v) => got.push(v));
  assert.deepEqual(await Promise.all([run('old', 30), run('older', 5), run('new', 15)]), [false, false, true]);
  assert.deepEqual(got, ['new']);
});
