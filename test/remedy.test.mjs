import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as M from '../remedy/model.js';

const near = (got, want, rel, what) =>
  assert.ok(Math.abs(got - want) <= rel * want, `${what}: got ${got.toFixed(4)}, expected ${want.toFixed(4)} within ${rel * 100}%`);

const avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const anyone = (n) => Array.from({ length: n }, () => ({ from: 0, to: Infinity }));

// One very long day with a flat profile stands in for the steady state of the closed forms.
const steady = (jobs, staff = 1, dayMinutes = 3e6) => ({
  staff, dayMinutes, profile: [1], pharmacistOnly: false,
  jobs: Object.fromEntries(M.TYPES.map((t) => {
    const j = jobs[t] ?? { lambda: 0, mean: 1, cv: 0 };
    return [t, { perDay: j.lambda * dayMinutes, mean: j.mean, cv: j.cv }];
  })),
});

function exponentialSlips(lambda, mean, n, seed) {
  const r = M.mulberry32(seed);
  let t = 0;
  return Array.from({ length: n }, (_, id) => {
    t += -Math.log(1 - r()) / lambda;
    return { id, type: 'refill', at: t, minutes: -Math.log(1 - r()) * mean };
  });
}

test('M/M/c wait matches Erlang C', () => {
  // Worked value: M/M/1, lambda 0.5, mean 1 gives W = rho / (1 - rho) = 1.
  near(M.erlangCWait(0.5, 1, 1), 1, 1e-12, 'Erlang C, one server');
  // Worked value: M/M/2 at rho 0.5 gives C = 1/3, W = 1/3 of a service time.
  near(M.erlangCWait(1, 1, 2), 1 / 3, 1e-12, 'Erlang C, two servers');
  for (const [lambda, c] of [[0.7, 1], [1.5, 2], [2.4, 3]]) {
    // Average of six independent runs: waits near capacity are strongly correlated within one run.
    const runs = [1, 2, 3, 4, 5, 6].map((s) => avg(M.runQueue(exponentialSlips(lambda, 1, 400_000, s), anyone(c)).map((d) => d.wait)));
    near(avg(runs), M.erlangCWait(lambda, 1, c), 0.025, `M/M/${c}`);
  }
});

const mix = {
  refill: { lambda: 0.1, mean: 2, cv: 0.5 },
  call: { lambda: 0.05, mean: 3, cv: 0.7 },
  pa: { lambda: 0.02, mean: 15, cv: 0.37 },
  clinical: { lambda: 0.02, mean: 5, cv: 1 },
};

test('M/G/1 wait matches Pollaczek-Khinchine for the page mix', () => {
  const done = M.runQueue(M.makeDay(steady(mix), 5, 0), anyone(1));
  near(avg(done.map((d) => d.wait)), M.pkWait(Object.values(mix)), 0.04, 'M/G/1');
});

test('questions-first waits match the non-preemptive priority formula', () => {
  const done = M.runQueue(M.makeDay(steady(mix), 6, 0), anyone(1), 'clinical');
  const others = ['refill', 'call', 'pa'].map((t) => mix[t]);
  const lambda = others.reduce((s, k) => s + k.lambda, 0);
  const mean = others.reduce((s, k) => s + k.lambda * k.mean, 0) / lambda;
  const second = others.reduce((s, k) => s + k.lambda * k.mean ** 2 * (1 + k.cv ** 2), 0) / lambda;
  const [wQ, wRest] = M.priorityWaits([mix.clinical, { lambda, mean, cv: Math.sqrt(second / mean ** 2 - 1) }]);
  near(avg(done.filter((d) => d.slip.type === 'clinical').map((d) => d.wait)), wQ, 0.03, 'questions');
  near(avg(done.filter((d) => d.slip.type !== 'clinical').map((d) => d.wait)), wRest, 0.04, 'everything else');
});

test("Little's law: slips waiting, counted by walking the clock, equals arrival rate x wait", () => {
  const cfg = steady(mix, 1, 20000);
  const done = M.runQueue(M.makeDay(cfg, 7, 0), anyone(1), 'clinical');
  const end = Math.max(...done.map((d) => d.start));
  // Left side built from the queue length at events, never from the recorded waits.
  const events = done.flatMap((d) => [[d.slip.at, 1], [d.start, -1]]).sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let q = 0, last = 0, area = 0;
  for (const [t, step] of events) { area += q * (t - last); last = t; q += step; assert.ok(q >= 0); }
  near(area / end, (done.length / end) * avg(done.map((d) => d.wait)), 1e-9, 'L = lambda W');
});

// A slow reference written another way: at every instant when something changes, scan everything.
function reference(slips, servers, order) {
  const busyUntil = servers.map((s) => s.from);
  const starts = new Map();
  const times = new Set([...slips.map((s) => s.at), ...servers.map((s) => s.from)]);
  while (starts.size < slips.length) {
    const now = Math.min(...times);
    times.delete(now);
    for (;;) {
      const waiting = slips.filter((s) => s.at <= now && !starts.has(s.id))
        .sort((a, b) => (order === 'clinical' ? (b.type === 'clinical') - (a.type === 'clinical') : 0) || a.at - b.at);
      const idle = servers.map((s, i) => i).filter((i) => busyUntil[i] <= now && now <= servers[i].to)
        .sort((a, b) => (servers[a].clinical !== false) - (servers[b].clinical !== false) || a - b);
      const pair = idle.flatMap((i) => {
        const s = waiting.find((w) => servers[i].clinical !== false || w.type !== 'clinical');
        return s ? [[i, s]] : [];
      })[0];
      if (!pair) break;
      const [i, s] = pair;
      starts.set(s.id, now);
      busyUntil[i] = now + s.minutes;
      times.add(busyUntil[i]);
    }
  }
  return slips.map((s) => starts.get(s.id));
}

test('event engine agrees with a brute-force reference on 400 random small days', () => {
  for (let k = 0; k < 400; k++) {
    const cfg = {
      ...M.DEFAULTS, staff: 1 + (k % 3), dayMinutes: 90, profile: [1, 2, 1], pharmacistOnly: k % 2 === 1,
      jobs: { refill: { perDay: 12, mean: 3, cv: 0.5 }, call: { perDay: 8, mean: 4, cv: 0.7 }, pa: { perDay: 3, mean: 15, cv: 0.4 }, clinical: { perDay: 9, mean: 6, cv: 1 } },
    };
    const move = { remove: {}, extra: k % 4 > 1 ? { from: 20, to: 50 } : null };
    const order = k % 5 > 2 ? 'clinical' : 'arrival';
    const slips = M.makeDay(cfg, 3, k);
    const servers = M.serversFor(cfg, move);
    const got = M.runQueue(slips, servers, order).map((d) => d.start);
    const want = reference(slips, servers, order);
    got.forEach((g, i) => assert.ok(Math.abs(g - want[i]) < 1e-9, `case ${k}, slip ${i}: ${g} vs ${want[i]}`));
  }
});

test('nobody is left out, nobody does two slips at once, nobody starts before arrival', () => {
  const moves = [{}, { clinicalFirst: true }, { extra: { from: 120, to: 180 } }, { remove: { pa: 60 } }];
  for (const move of moves) {
    for (let day = 0; day < 40; day++) {
      const slips = M.makeDay(M.DEFAULTS, 1, day);
      const done = M.runDay(M.DEFAULTS, move, 1, day);
      const removed = slips.filter((s) => s.mark < M.removalShares(M.DEFAULTS, move)[s.type]).length;
      assert.equal(done.length, slips.length - removed);
      const byServer = {};
      for (const d of done) { assert.ok(d.wait >= 0); (byServer[d.server] ??= []).push(d); }
      for (const list of Object.values(byServer)) {
        list.sort((a, b) => a.start - b.start);
        for (let i = 1; i < list.length; i++) assert.ok(list[i].start >= list[i - 1].start + list[i - 1].slip.minutes - 1e-9);
      }
      for (const d of done) if (d.server === 2) assert.ok(d.start >= 120 && d.start <= 180);
    }
  }
});

test('handling times and arrivals follow the stated averages', () => {
  const r = M.mulberry32(9);
  const xs = Array.from({ length: 400000 }, () => M.drawMinutes(5, 1, r));
  near(avg(xs), 5, 0.01, 'mean minutes');
  near(Math.sqrt(avg(xs.map((x) => (x - avg5) ** 2))), 5, 0.04, 'standard deviation');
  // The page says two thirds of clinical questions take under five minutes (67% in the cited survey).
  near(xs.filter((x) => x < 5).length / xs.length, 0.67, 0.02, 'share under 5 minutes');
  let n = 0, inHour3 = 0;
  for (let d = 0; d < 2000; d++) for (const s of M.makeDay(M.DEFAULTS, 2, d)) { n++; if (s.at >= 120 && s.at < 180) inHour3++; }
  near(n / 2000, 300, 0.01, 'slips per day');
  const p = M.DEFAULTS.profile;
  near(inHour3 / n, p[2] / p.reduce((a, b) => a + b, 0), 0.01, 'share arriving in the third hour');
});
const avg5 = 5;

test('every removal takes the same minutes off the day', () => {
  for (const t of ['refill', 'call', 'pa']) {
    let gone = 0;
    const share = M.removalShares(M.DEFAULTS, { remove: { [t]: 60 } })[t];
    for (let d = 0; d < 3000; d++) for (const s of M.makeDay(M.DEFAULTS, 4, d)) if (s.type === t && s.mark < share) gone += s.minutes;
    near(gone / 3000, 60, 0.03, t);
  }
});

test('equal minutes are not equal: the finding on the page, and the case that removes it', () => {
  const R = (t) => ({ remove: { [t]: 60 } });
  const moves = [{}, R('refill'), R('pa'), { clinicalFirst: true }];
  const [base, refill, pa, first] = M.study(M.DEFAULTS, moves, 21, 1500); // a seed the page does not use
  const g = M.clinicalGap(refill, pa);
  assert.ok(g.minutes > 4 * g.se, 'removing prior authorizations beats removing refills');
  assert.ok(first.mean.clinical < pa.mean.clinical / 3, 'going first beats both');
  assert.ok(M.restWait(first) > M.restWait(base), 'and the others pay for it');
  // Make prior authorizations as short and as regular as refills: the difference must vanish.
  const same = { ...M.DEFAULTS, jobs: { ...M.DEFAULTS.jobs, pa: { perDay: 90, mean: 2, cv: 0.5 } } };
  const [a, b] = M.study(same, [R('refill'), R('pa')], 21, 1500);
  const tie = M.clinicalGap(a, b);
  assert.ok(Math.abs(tie.minutes) < 3 * tie.se + 0.05, `tie: ${tie.minutes} (se ${tie.se})`);
  // On a quiet day (30% busy) the queue is short and the slip in hand is the whole wait: removing long slips wins.
  const quiet = M.scaleVolume(M.DEFAULTS, 0.36);
  const [f, h] = M.study(quiet, [{ clinicalFirst: true }, R('pa')], 21, 1500);
  assert.ok(h.mean.clinical < f.mean.clinical, 'the rule can lose');
});

test('extremes of every control stay finite', () => {
  const ranges = { refill: [0, 400], call: [0, 300], pa: [0, 60], clinical: [0, 150] };
  for (const staff of [1, 4]) for (const end of [0, 1]) for (const mean of [0.5, 90]) for (const pharmacistOnly of [false, true]) {
    const jobs = Object.fromEntries(M.TYPES.map((t) => [t, { perDay: ranges[t][end], mean, cv: M.DEFAULTS.jobs[t].cv }]));
    const cfg = { ...M.DEFAULTS, staff, pharmacistOnly, jobs };
    const out = M.study(cfg, [{}, { clinicalFirst: true, remove: { pa: 60 } }, { extra: { from: 480, to: 540 } }], 1, 3);
    for (const r of out) for (const t of M.TYPES) {
      if (end) assert.ok(Number.isFinite(r.mean[t]) || r.n[t] === 0); else assert.equal(r.n[t], 0);
    }
  }
});

test('same seed, same answer', () => {
  assert.deepEqual(M.study(M.DEFAULTS, [{}], 1, 20), M.study(M.DEFAULTS, [{}], 1, 20));
});

test('the wait printed in the HTML before the script runs is the model output', () => {
  const html = readFileSync(new URL('../remedy/index.html', import.meta.url), 'utf8');
  const [r] = M.study(M.DEFAULTS, [{}], 1, 1000);
  assert.equal(html.match(/id="base-mean">([^<]+)</)[1], r.mean.clinical.toFixed(1));
  assert.equal(html.match(/id="base-p90">([^<]+)</)[1], r.p90.clinical.toFixed(0));
});
