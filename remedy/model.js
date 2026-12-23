// Discrete-event model of one shared pharmacy work queue. Pure logic, no DOM.
//
// A day opens empty at minute 0. Slips arrive until closing time, following an
// hourly profile. Staff take the next slip whenever they are free, finish it
// without interruption, and stay after closing until the counter is clear.
// Because every day is run until the last slip is done, every slip that arrives
// has a wait and every wait is counted.

export const TYPES = ['refill', 'call', 'pa', 'clinical'];

export const DEFAULTS = Object.freeze({
  staff: 2,
  dayMinutes: 540, // 9:00 to 18:00
  // Relative arrivals in each hour of the day. Rescaled to average 1.
  profile: [0.8, 1.1, 1.25, 1.15, 0.85, 0.9, 1.1, 1.2, 0.65],
  pharmacistOnly: false, // true: one person at the counter may answer clinical questions, the rest may not
  jobs: {
    refill: { perDay: 180, mean: 2, cv: 0.5 },
    call: { perDay: 90, mean: 3, cv: 0.7 },
    pa: { perDay: 12, mean: 15, cv: 0.37 },
    clinical: { perDay: 18, mean: 5, cv: 1 },
  },
});

export const NO_MOVE = Object.freeze({ remove: {}, clinicalFirst: false, extra: null });

// --- randomness ------------------------------------------------------------

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const daySeed = (seed, day) => (Math.imul(seed + 1, 0x9e3779b1) ^ Math.imul(day + 1, 0x85ebca6b)) >>> 0;

function normal(rand) {
  return Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
}

/** Lognormal handling time with the given mean and coefficient of variation. */
export function drawMinutes(mean, cv, rand) {
  const s2 = Math.log(1 + cv * cv);
  return mean * Math.exp(Math.sqrt(s2) * normal(rand) - s2 / 2);
}

// --- one day of slips ------------------------------------------------------

/**
 * Every slip that arrives on one day, in order of arrival.
 * `mark` is a fixed random number per slip. A move that removes 30% of refills
 * removes the refills with mark < 0.3, so all moves face the same day.
 */
export function makeDay(cfg, seed, day) {
  const rand = mulberry32(daySeed(seed, day));
  const { profile, dayMinutes, jobs } = cfg;
  const slot = dayMinutes / profile.length;
  const weight = profile.reduce((a, b) => a + b, 0);
  const slips = [];
  for (const type of TYPES) {
    const { perDay, mean, cv } = jobs[type];
    if (!(perDay > 0) || !(mean > 0)) continue;
    for (let h = 0; h < profile.length; h++) {
      const rate = (perDay * profile[h]) / weight / slot;
      if (!(rate > 0)) continue;
      let t = -Math.log(1 - rand()) / rate;
      while (t < slot) {
        slips.push({ type, at: h * slot + t, minutes: drawMinutes(mean, cv, rand), mark: rand() });
        t += -Math.log(1 - rand()) / rate;
      }
    }
  }
  slips.sort((a, b) => a.at - b.at);
  slips.forEach((s, i) => { s.id = i; });
  return slips;
}

/** Share of each type's slips that a move takes off the counter (0 to 1). */
export function removalShares(cfg, move) {
  const out = {};
  for (const type of TYPES) {
    const { perDay, mean } = cfg.jobs[type];
    const load = perDay * mean;
    const minutes = move.remove?.[type] ?? 0;
    out[type] = load > 0 ? Math.min(1, minutes / load) : 0;
  }
  return out;
}

// --- the event-driven queue ------------------------------------------------

/**
 * Work through one list of slips.
 * servers: [{ from, to, clinical }]. A server starts no new slip after `to`.
 * order: 'arrival' or 'clinical' (clinical questions ahead of everything else).
 * Returns one record per slip: { slip, start, wait, server }.
 */
export function runQueue(slips, servers, order = 'arrival') {
  const first = []; // clinical questions
  const rest = []; // everything else
  let fHead = 0;
  let rHead = 0;
  const free = servers.map((s) => s.from); // next moment each server can start
  const done = new Array(slips.length);
  let next = 0;
  let served = 0;

  while (served < slips.length) {
    // Earliest possible start over all servers, given what is waiting or next to arrive.
    let best = -1;
    let bestAt = Infinity;
    let bestQueue = 0;
    for (let i = 0; i < servers.length; i++) {
      const s = servers[i];
      const can = s.clinical !== false;
      const f = can && fHead < first.length ? first[fHead] : null;
      const r = rHead < rest.length ? rest[rHead] : null;
      if (!f && !r) continue;
      let pickFirst;
      if (f && r) {
        // Among slips already on the counter when this server is free.
        const at = free[i];
        pickFirst = order === 'clinical' ? f.at <= at || f.at < r.at : f.at < r.at;
      } else pickFirst = !!f;
      const at = Math.max(free[i], (pickFirst ? f : r).at);
      if (at > s.to) continue;
      // When several people are free, work goes to whoever cannot answer questions.
      const tieToHelper = at === bestAt && !can && servers[best].clinical !== false;
      if (at < bestAt || tieToHelper) { best = i; bestAt = at; bestQueue = pickFirst ? 1 : 0; }
    }
    // Any slip arriving at or before that start must be on the counter first.
    if (next < slips.length && (best < 0 || slips[next].at <= bestAt)) {
      const s = slips[next++];
      (s.type === 'clinical' ? first : rest).push(s);
      continue;
    }
    if (best < 0) throw new Error('No server left to finish the queue');
    const slip = bestQueue ? first[fHead++] : rest[rHead++];
    free[best] = bestAt + slip.minutes;
    done[slip.id] = { slip, start: bestAt, wait: bestAt - slip.at, server: best };
    served++;
  }
  return done;
}

export function serversFor(cfg, move) {
  const list = Array.from({ length: cfg.staff }, (_, i) => ({
    from: 0, to: Infinity, clinical: cfg.pharmacistOnly ? i === 0 : true,
  }));
  // An extra pair of hands follows the same rule as the last person hired.
  if (move.extra) list.push({ from: move.extra.from, to: move.extra.to, clinical: !cfg.pharmacistOnly });
  return list;
}

/** Run one day under one move. Slips are re-numbered after removal; `slip.key` is the original id. */
export function runDay(cfg, move, seed, day, slips = makeDay(cfg, seed, day)) {
  const share = removalShares(cfg, move);
  const kept = [];
  for (const s of slips) {
    if (s.mark < share[s.type]) continue;
    kept.push({ ...s, key: s.id, id: kept.length });
  }
  return runQueue(kept, serversFor(cfg, move), move.clinicalFirst ? 'clinical' : 'arrival');
}

// --- many days -------------------------------------------------------------

export function quantile(sorted, q) {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  return sorted[lo] + (sorted[Math.min(lo + 1, sorted.length - 1)] - sorted[lo]) * (pos - lo);
}

/** Collects days one at a time so a page can spread the work over several frames. */
export function createStudy(cfg, moves, seed) {
  const acc = moves.map(() => ({
    waits: Object.fromEntries(TYPES.map((t) => [t, []])),
    dayMeans: [], sums: [], counts: [], closes: [],
  }));
  let day = 0;
  return {
    get days() { return day; },
    step() {
      const slips = makeDay(cfg, seed, day);
      moves.forEach((move, m) => {
        const a = acc[m];
        let sum = 0;
        let n = 0;
        let last = 0;
        for (const r of runDay(cfg, move, seed, day, slips)) {
          a.waits[r.slip.type].push(r.wait);
          if (r.slip.type === 'clinical') { sum += r.wait; n++; }
          last = Math.max(last, r.start + r.slip.minutes);
        }
        a.sums.push(sum);
        a.counts.push(n);
        if (n) a.dayMeans.push(sum / n);
        a.closes.push(Math.max(0, last - cfg.dayMinutes));
      });
      day++;
    },
    result() { return acc.map(summarise); },
  };
}

function summarise(a) {
  const mean = {};
  const p90 = {};
  const n = {};
  for (const t of TYPES) {
    const w = Float64Array.from(a.waits[t]).sort();
    n[t] = w.length;
    mean[t] = w.length ? w.reduce((x, y) => x + y, 0) / w.length : NaN;
    p90[t] = quantile(w, 0.9);
  }
  const days = Float64Array.from(a.dayMeans).sort();
  // Standard error of the ratio (total wait / total questions), days as the unit.
  const N = a.sums.length;
  const nBar = n.clinical / N;
  let ss = 0;
  for (let i = 0; i < N; i++) ss += (a.sums[i] - mean.clinical * a.counts[i]) ** 2;
  const se = N > 1 && nBar > 0 ? Math.sqrt(ss / (N - 1) / N) / nBar : NaN;
  return {
    mean, p90, n, se, days: N,
    dayLow: quantile(days, 0.1), dayHigh: quantile(days, 0.9),
    sums: a.sums, counts: a.counts,
    late: a.closes.reduce((x, y) => x + y, 0) / N,
  };
}

/**
 * How much shorter the clinical wait is under `b` than under `a`, with its standard
 * error. Both ran on the same days, so the days are compared in pairs.
 */
export function clinicalGap(a, b) {
  const N = a.sums.length;
  const questions = a.counts.reduce((x, y) => x + y, 0);
  if (!questions) return { minutes: NaN, se: NaN };
  const minutes = a.mean.clinical - b.mean.clinical;
  let ss = 0;
  for (let i = 0; i < N; i++) ss += (a.sums[i] - b.sums[i] - minutes * a.counts[i]) ** 2;
  return { minutes, se: Math.sqrt((ss * N) / (N - 1)) / questions };
}

/** Mean wait of every slip that is not a clinical question. */
export function restWait(r) {
  const types = TYPES.filter((t) => t !== 'clinical' && r.n[t] > 0);
  const n = types.reduce((s, t) => s + r.n[t], 0);
  return n ? types.reduce((s, t) => s + r.mean[t] * r.n[t], 0) / n : NaN;
}

/** The same mix of work at another volume. */
export function scaleVolume(cfg, factor) {
  const jobs = Object.fromEntries(TYPES.map((t) => [t, { ...cfg.jobs[t], perDay: cfg.jobs[t].perDay * factor }]));
  return { ...cfg, jobs };
}

export function study(cfg, moves, seed, days) {
  const s = createStudy(cfg, moves, seed);
  for (let i = 0; i < days; i++) s.step();
  return s.result();
}

// --- arithmetic used in the explanation ------------------------------------

/** Minutes of work arriving in an average day, by type and in total. */
export function dayLoad(cfg) {
  const by = Object.fromEntries(TYPES.map((t) => [t, cfg.jobs[t].perDay * cfg.jobs[t].mean]));
  return { by, total: TYPES.reduce((s, t) => s + by[t], 0), capacity: cfg.staff * cfg.dayMinutes };
}

/** Sum of squared handling times per day, by type: count x E[S^2]. */
export function squaredMinutes(cfg) {
  return Object.fromEntries(TYPES.map((t) => {
    const { perDay, mean, cv } = cfg.jobs[t];
    return [t, perDay * mean * mean * (1 + cv * cv)];
  }));
}

// --- closed forms, used by the tests ---------------------------------------

/** Erlang C mean wait for M/M/c. */
export function erlangCWait(lambda, mean, c) {
  const a = lambda * mean;
  let b = 1;
  for (let k = 1; k <= c; k++) b = (a * b) / (k + a * b);
  const rho = a / c;
  const pWait = b / (1 - rho + rho * b);
  return (pWait * mean) / (c - a);
}

/** Pollaczek-Khinchine mean wait for M/G/1 over a mix of classes [{ lambda, mean, cv }]. */
export function pkWait(classes) {
  const rho = classes.reduce((s, k) => s + k.lambda * k.mean, 0);
  return residual(classes) / (1 - rho);
}

/** Mean waits for a non-preemptive priority M/G/1, classes listed from first to last. */
export function priorityWaits(classes) {
  const r = residual(classes);
  let before = 0;
  return classes.map((k) => {
    const after = before + k.lambda * k.mean;
    const w = r / ((1 - before) * (1 - after));
    before = after;
    return w;
  });
}

const residual = (classes) => classes.reduce((s, k) => s + k.lambda * k.mean ** 2 * (1 + k.cv ** 2), 0) / 2;
