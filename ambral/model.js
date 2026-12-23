// Simulated customer accounts. Pure logic, no DOM. Everything is seeded.

export const WEEKS = 26;
export const ACCOUNTS = 60;
export const BASE_RATE = 0.10; // follows from the mix below, checked in the tests

// How common each hidden story is, before anyone looks at renewals.
export const MIX = { steady: 0.57, onboarding: 0.12, seasonal: 0.16, fading: 0.11, external: 0.04 };

// Chance of not renewing, given the hidden story. For fading accounts it grows with the depth of the fade.
export function leaveChance(state, depth) {
  if (state === 'external') return 1;
  if (state === 'fading') return 0.1 + 0.8 * ((depth - 0.15) / 0.5);
  if (state === 'seasonal') return 0.0125;
  if (state === 'onboarding') return 0.025;
  return 0;
}

// ---- seeded randomness ----
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// Separate streams for the visible wall, the training data and the other walls.
export function streamSeed(stream, n) {
  let h = 2166136261;
  for (const c of `${stream}:${n}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  h ^= h >>> 15; h = Math.imul(h, 2246822507); h ^= h >>> 13;
  return h >>> 0;
}
const normal = (r) => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
function poisson(r, mean) {
  const limit = Math.exp(-mean);
  let k = 0, p = r();
  while (p > limit) { k++; p *= r(); }
  return k;
}
const between = (r, a, b) => a + (b - a) * r();

// ---- one account ----
export function drawStory(r) {
  let u = r(), state = 'external';
  for (const [name, share] of Object.entries(MIX)) { if (u < share) { state = name; break; } u -= share; }
  const depth = state === 'fading' ? between(r, 0.15, 0.65) : 0;
  return { state, depth, leaves: r() < leaveChance(state, depth) };
}

export function drawSignals(r, story) {
  const { state, depth } = story;
  const level = Math.exp(between(r, Math.log(12), Math.log(160)));
  const usageNoise = between(r, 0.06, 0.2);
  const replyUsual = Math.exp(normal(r) * 0.4);
  const ticketRate = between(r, 0.15, 0.9);
  const start = Math.floor(between(r, 4, 17));       // fading: when it began
  const slower = Math.max(0, depth * 3 + normal(r) * 0.5); // fading: how much slower replies get
  const dipStart = Math.floor(between(r, 12, 24));   // seasonal
  const dipLength = Math.floor(between(r, 4, 8));
  const dipDepth = between(r, 0.25, 0.6);
  const settle = between(r, 5, 12);                  // onboarding
  const spike = between(r, 0.5, 1.4);
  const away = r() < 0.12 ? Math.floor(between(r, 4, 25)) : -9; // contact on leave, any account
  const usage = [], tickets = [], reply = [];
  for (let w = 0; w < WEEKS; w++) {
    let m = 1, t = ticketRate, d = replyUsual;
    if (state === 'fading') {
      const p = Math.max(0, (w - start) / (WEEKS - 1 - start));
      m = 1 - depth * p;
      d *= Math.exp(slower * 0.6 * p);
      t *= p > 0 && p < 0.6 ? 1.6 : p >= 0.6 ? 0.6 : 1;
    } else if (state === 'seasonal' && w >= dipStart && w < dipStart + dipLength) {
      m = 1 - dipDepth; t *= m;
    } else if (state === 'onboarding') {
      m = 1 + spike * Math.exp(-w / settle);
      t *= 1 + 3 * Math.exp(-w / 4);
    }
    if (w >= away && w < away + 4) d *= 2.6;
    usage.push(Math.max(0, Math.round(level * m * Math.exp(normal(r) * usageNoise))));
    tickets.push(poisson(r, t));
    reply.push(Math.round(10 * Math.min(14, d * Math.exp(normal(r) * 0.4))) / 10);
  }
  return { usage, tickets, reply };
}

const mean = (a, from, to) => { let s = 0; for (let i = from; i < to; i++) s += a[i]; return s / (to - from); };

// Plain summaries. The drawing, the text description and both scores use only these signals, never the story.
export function summary({ usage, tickets, reply }) {
  const n = WEEKS;
  return {
    usageBefore: mean(usage, 0, n - 4), usageNow: mean(usage, n - 4, n),
    replyBefore: mean(reply, 0, n - 6), replyNow: mean(reply, n - 6, n),
    ticketsNow: tickets.slice(n - 8).reduce((a, b) => a + b, 0),
    ticketsAll: tickets.reduce((a, b) => a + b, 0),
  };
}

// The simple rule: biggest fall in the last four weeks against the account's own earlier average.
export function usageChange(signals) {
  const s = summary(signals);
  return s.usageNow / Math.max(0.5, s.usageBefore) - 1;
}

// Features for the combined score.
// Logs of ratios, squashed so that one extreme week cannot dominate, plus one term for "usage fell and replies slowed".
export function features({ usage, tickets, reply }) {
  const lg = (a, b) => Math.log((a + 1) / (b + 1));
  const middle = mean(usage, 8, 16);
  const fall = -lg(mean(usage, 22, 26), middle);
  const before = -lg(mean(usage, 16, 22), middle);
  const early = lg(mean(usage, 0, 4), middle);
  const slower = Math.log((mean(reply, 18, 26) + 0.2) / (mean(reply, 0, 12) + 0.2));
  const tick = Math.sqrt(mean(tickets, 20, 26)) - Math.sqrt(mean(tickets, 0, 20));
  return [
    Math.tanh(1.5 * fall), Math.tanh(1.5 * before), early, Math.tanh(slower), tick,
    Math.tanh(2 * Math.max(0, fall) * Math.max(0, slower)),
    Math.max(0, Math.min(fall, 0.7) - 0.25),
  ];
}

// ---- logistic regression, Newton steps with a small ridge ----
export const logistic = (z) => 1 / (1 + Math.exp(-z));
function solve(A, b) {
  const n = b.length, M = A.map((row, i) => [...row, b[i]]);
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let j = i + 1; j < n; j++) if (Math.abs(M[j][i]) > Math.abs(M[p][i])) p = j;
    [M[i], M[p]] = [M[p], M[i]];
    for (let j = i + 1; j < n; j++) {
      const f = M[j][i] / M[i][i];
      for (let k = i; k <= n; k++) M[j][k] -= f * M[i][k];
    }
  }
  const x = Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let s = M[i][n];
    for (let k = i + 1; k < n; k++) s -= M[i][k] * x[k];
    x[i] = s / M[i][i];
  }
  return x;
}
export function fitLogistic(X, y, ridge = 1, steps = 12) {
  const n = X[0].length + 1;
  let w = Array(n).fill(0);
  for (let s = 0; s < steps; s++) {
    const H = Array.from({ length: n }, () => Array(n).fill(0)), g = Array(n).fill(0);
    for (let i = 0; i < X.length; i++) {
      const x = X[i];
      let z = w[0];
      for (let k = 1; k < n; k++) z += w[k] * x[k - 1];
      const p = logistic(z), v = p * (1 - p), e = y[i] - p;
      for (let a = 0; a < n; a++) {
        const xa = a ? x[a - 1] : 1;
        g[a] += e * xa;
        for (let b = 0; b <= a; b++) H[a][b] += v * xa * (b ? x[b - 1] : 1);
      }
    }
    for (let a = 0; a < n; a++) {
      for (let b = 0; b < a; b++) H[b][a] = H[a][b];
      if (a) { H[a][a] += ridge; g[a] -= ridge * w[a]; }
    }
    const d = solve(H, g);
    w = w.map((v, i) => v + d[i]);
    if (Math.max(...d.map(Math.abs)) < 1e-9) break;
  }
  return w;
}

export function drawAccounts(seed, count) {
  const r = rng(seed), out = [];
  for (let i = 0; i < count; i++) { const story = drawStory(r); out.push({ ...story, ...drawSignals(r, story) }); }
  return out;
}
export const TRAINING_SEED = streamSeed('training', 1);
export function trainScore(count = 8000, seed = TRAINING_SEED) {
  const data = drawAccounts(seed, count);
  return fitLogistic(data.map(features), data.map((a) => (a.leaves ? 1 : 0)));
}
// Probability of leaving. If the wall is known to lose a different share than the training data, shift the prior.
export function score(weights, signals, leavers = ACCOUNTS * BASE_RATE, total = ACCOUNTS) {
  const x = features(signals), odds = (p) => Math.log(p / (1 - p));
  let z = weights[0] + odds(leavers / total) - odds(BASE_RATE);
  for (let i = 0; i < x.length; i++) z += weights[i + 1] * x[i];
  return logistic(z);
}

// ---- a wall: exactly `leavers` of `total` will not renew ----
// Draw stories until both groups are full. This is the model conditioned on the count.
export function drawWall(seed, leavers = 6, total = ACCOUNTS) {
  const r = rng(seed), wall = [];
  let out = leavers, stay = total - leavers;
  while (out + stay > 0) {
    const story = drawStory(r);
    if (story.leaves ? out > 0 : stay > 0) {
      story.leaves ? out-- : stay--;
      wall.push({ ...story, ...drawSignals(r, story) });
    }
  }
  for (let i = wall.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [wall[i], wall[j]] = [wall[j], wall[i]]; }
  return wall;
}
export const visibleWall = (n, leavers) => drawWall(streamSeed('wall', n), leavers);

export function rankByScore(wall, weights, leavers) {
  const s = wall.map((a) => score(weights, a, leavers, wall.length));
  return { order: s.map((_, i) => i).sort((a, b) => s[b] - s[a] || a - b), values: s };
}
export function rankByRule(wall) {
  const s = wall.map(usageChange);
  return { order: s.map((_, i) => i).sort((a, b) => s[a] - s[b] || a - b), values: s };
}
// caught[n] = leavers among the first n accounts in the order, n from 0 to all.
export function caughtCurve(wall, order) {
  const c = [0];
  for (const i of order) c.push(c[c.length - 1] + (wall[i].leaves ? 1 : 0));
  return c;
}

// ---- picking at random: hypergeometric ----
export function choose(n, k) {
  if (k < 0 || k > n) return 0;
  let c = 1;
  for (let i = 1; i <= k; i++) c = (c * (n - k + i)) / i;
  return c;
}
export const randomExactly = (x, calls, leavers, total = ACCOUNTS) =>
  (choose(leavers, x) * choose(total - leavers, calls - x)) / choose(total, calls);
export function randomAtLeast(x, calls, leavers, total = ACCOUNTS) {
  let p = 0;
  for (let k = Math.max(0, x); k <= Math.min(calls, leavers); k++) p += randomExactly(k, calls, leavers, total);
  return Math.min(1, p);
}

// ---- many other walls ----
export function otherWalls(weights, leavers, from, to) {
  const out = [];
  for (let i = from; i < to; i++) {
    const wall = drawWall(streamSeed('other' + leavers, i), leavers);
    out.push({
      score: caughtCurve(wall, rankByScore(wall, weights, leavers).order),
      rule: caughtCurve(wall, rankByRule(wall).order),
      silent: wall.filter((a) => a.leaves && a.state === 'external').length,
    });
  }
  return out;
}
// Averages and shares over many walls, for every possible number of calls n.
export function digest(walls, leavers) {
  const N = walls[0].score.length, line = () => Array(N).fill(0);
  const table = () => Array.from({ length: N }, () => Array(leavers + 1).fill(0));
  const d = { walls: walls.length, leavers, score: line(), rule: line(), scoreSpread: table(), ruleSpread: table(), ruleWins: line(), ties: line(), silent: 0 };
  const one = 1 / walls.length;
  for (const w of walls) {
    d.silent += w.silent * one;
    for (let n = 0; n < N; n++) {
      d.score[n] += w.score[n] * one; d.rule[n] += w.rule[n] * one;
      d.scoreSpread[n][w.score[n]] += one; d.ruleSpread[n][w.rule[n]] += one;
      if (w.rule[n] > w.score[n]) d.ruleWins[n] += one;
      if (w.rule[n] === w.score[n]) d.ties[n] += one;
    }
  }
  return d;
}

// How far one wall is from the average wall: mean squared gap of both caught curves over every number of calls,
// plus the squared gap in leavers without warning. FIRST_WALL is the smallest among numbers 1 to 9999 (see the tests).
export function gapFromAverage(wall, weights, d) {
  const s = caughtCurve(wall, rankByScore(wall, weights, d.leavers).order), r = caughtCurve(wall, rankByRule(wall).order);
  let gap = 0;
  for (let n = 1; n < s.length; n++) gap += (s[n] - d.score[n]) ** 2 + (r[n] - d.rule[n]) ** 2;
  const silent = wall.filter((a) => a.leaves && a.state === 'external').length;
  return gap / (2 * (s.length - 1)) + (silent - d.silent) ** 2;
}
export const FIRST_WALL = 5011;

// ---- does calling pay ----
// caught may be an average. Every call costs, only calls to leavers can save anything.
export const net = (caught, calls, { save, worth, cost }) => caught * save * worth - calls * cost;
export function bestLine(curve, money) {
  let best = 0, value = 0;
  for (let n = 1; n < curve.length; n++) {
    const v = net(curve[n], n, money);
    if (v > value + 1e-6) { value = v; best = n; }
  }
  return { calls: best, value };
}
