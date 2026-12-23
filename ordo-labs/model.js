// Pure logic for the traced bioanalytical run. No DOM.
// Synthetic LC-MS/MS traces -> numerical integration -> weighted calibration -> back-calculation
// -> ICH M10 (2022) section 3.3.2 acceptance -> hash-chained audit trail.

/* ---------- seeded randomness ---------- */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function normals(seed) {
  const u = rng(seed);
  let spare = null;
  return () => {
    if (spare !== null) { const s = spare; spare = null; return s; }
    const r = Math.sqrt(-2 * Math.log(1 - u())), a = 2 * Math.PI * u();
    spare = r * Math.sin(a);
    return r * Math.cos(a);
  };
}

/* ---------- peak shape ---------- */
// Complementary error function, relative error below 1.2e-7 (rational Chebyshev fit).
function erfc(x) {
  const z = Math.abs(x), t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 +
    t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
}
/** Exponentially modified Gaussian with unit area. */
export function emg(t, mu, sigma, tau) {
  const k = sigma / tau, d = t - mu;
  return Math.exp(0.5 * k * k - d / tau) * erfc((k - d / sigma) / Math.SQRT2) / (2 * tau);
}
export function gaussian(t, mu, sigma) {
  const z = (t - mu) / sigma;
  return Math.exp(-0.5 * z * z) / (sigma * Math.sqrt(2 * Math.PI));
}

/* ---------- the run ---------- */
export const GRID = { start: 1.8, step: 0.005, n: 161 }; // minutes; one point every 0.3 s
export const TIMES = Array.from({ length: GRID.n }, (_, i) => +(GRID.start + i * GRID.step).toFixed(3));
export const AUTO = [2.02, 2.42]; // limits the method applies to every injection
export const SHAPE = { sigma: 0.022, tau: 0.018, rtAnalyte: 2.12, rtIS: 2.105, rtOther: 2.285 };
const COUNTS_PER_NG = 6000; // analyte peak area, counts x s, per ng/mL
const IS_AREA = 300000;

const CALS = [1, 2, 5, 10, 25, 50, 80, 100];
const QCS = { low: 3, mid: 40, high: 75 };

export const SEQUENCE = [
  { id: 'B1', kind: 'blank', name: 'Blank, start of run', nominal: 0 },
  { id: 'Z', kind: 'zero', name: 'Zero sample', nominal: 0 },
  ...CALS.map((c, i) => ({ id: 'C' + (i + 1), kind: 'cal', name: `Calibrator ${c} ng/mL`, nominal: c })),
  { id: 'B2', kind: 'blank', name: 'Blank after the 100 ng/mL calibrator', nominal: 0 },
  { id: 'L1', kind: 'qc', level: 'low', name: 'QC low 1', nominal: QCS.low },
  { id: 'M1', kind: 'qc', level: 'mid', name: 'QC mid 1', nominal: QCS.mid },
  { id: 'H1', kind: 'qc', level: 'high', name: 'QC high 1', nominal: QCS.high },
  { id: 'S1', kind: 'sample', name: 'Subject 014, 4 h', nominal: null },
  { id: 'M2', kind: 'qc', level: 'mid', name: 'QC mid 2', nominal: QCS.mid },
  { id: 'H2', kind: 'qc', level: 'high', name: 'QC high 2', nominal: QCS.high },
  { id: 'L2', kind: 'qc', level: 'low', name: 'QC low 2', nominal: QCS.low },
];
export const BY_ID = Object.fromEntries(SEQUENCE.map((s) => [s.id, s]));

/** Chemistry of one run: what was really in each vial. Depends on the seed only. */
export function drawVials(seed) {
  const g = normals(seed);
  return SEQUENCE.map((s) => {
    const prep = g(), is = g(), rec = g(), other = g();
    const base = s.kind === 'sample' ? 20 * Math.exp(0.1 * prep)
      : s.kind === 'cal' ? s.nominal * (1 + 0.035 * prep)
      : s.kind === 'qc' ? s.nominal * (1 + 0.08 * prep) : 0;
    const dirty = s.kind === 'qc' || s.kind === 'sample'; // QC and study plasma come from other lots
    return {
      id: s.id,
      analyte: base,
      is: s.kind === 'blank' ? 0 : 1 + 0.02 * is,
      recovery: 1 + 0.08 * rec, // hits analyte and IS alike, so the ratio cancels it
      other: (dirty ? 0.15 : 0.02) * Math.exp(0.6 * other), // co-extracted compound, ng/mL equivalent
    };
  });
}

/**
 * Raw traces, integer counts, for every injection.
 * lab.carry  fraction of the previous injection that stays in the system (0.001 = 0.1%)
 * lab.spike  {id: relative preparation error added to that vial}
 */
export function acquire(seed, lab = {}) {
  const carry = lab.carry || 0, spike = lab.spike || {};
  const { sigma, tau, rtAnalyte, rtIS, rtOther } = SHAPE;
  let prevA = 0, prevIS = 0;
  return drawVials(seed).map((v, k) => {
    const a = v.analyte * (1 + (spike[v.id] || 0)) * v.recovery + carry * prevA;
    const s = v.is * v.recovery + carry * prevIS;
    prevA = a; prevIS = s;
    const o = v.other * v.recovery, noise = normals(seed * 1000 + k);
    const analyte = new Array(GRID.n), is = new Array(GRID.n);
    for (let i = 0; i < GRID.n; i++) {
      const t = TIMES[i];
      // unit-area shapes are per minute; divide by 60 so that areas come out in counts x s
      const pa = (COUNTS_PER_NG / 60) * (a * emg(t, rtAnalyte - tau, sigma, tau) + o * emg(t, rtOther - tau, sigma, tau));
      const ps = (IS_AREA / 60) * s * emg(t, rtIS - tau, sigma, tau);
      analyte[i] = Math.max(0, Math.round(180 + pa + noise() * Math.sqrt(25 * 25 + pa * 0.6)));
      is[i] = Math.max(0, Math.round(260 + ps + noise() * Math.sqrt(40 * 40 + ps * 0.6)));
    }
    return { id: v.id, analyte, is };
  });
}

/** The raw file as text. This exact string is what gets hashed and what the visitor can download. */
export function rawFile(traces) {
  const out = ['injection,time_min,analyte_counts,is_counts'];
  for (const tr of traces) for (let i = 0; i < GRID.n; i++) out.push(`${tr.id},${TIMES[i].toFixed(3)},${tr.analyte[i]},${tr.is[i]}`);
  return out.join('\n') + '\n';
}

/* ---------- integration ---------- */
export const indexAt = (t) => Math.max(0, Math.min(GRID.n - 1, Math.round((t - GRID.start) / GRID.step)));
const around = (y, i) => { // mean of up to five points centered on i
  let s = 0, n = 0;
  for (let j = Math.max(0, i - 2); j <= Math.min(y.length - 1, i + 2); j++) { s += y[j]; n++; }
  return s / n;
};
/** Trapezoidal area above a straight baseline drawn between the two limits. Counts x s. */
export function integrate(y, [t0, t1]) {
  const i0 = indexAt(t0), i1 = indexAt(t1);
  const b0 = around(y, i0), b1 = around(y, i1);
  let area = 0;
  for (let i = i0; i < i1; i++) {
    const f = (i - i0) / (i1 - i0), g = (i + 1 - i0) / (i1 - i0);
    area += ((y[i] - (b0 + f * (b1 - b0))) + (y[i + 1] - (b0 + g * (b1 - b0)))) / 2;
  }
  return { area: area * GRID.step * 60, b0, b1 };
}
/** Lowest smoothed point between the peak and the late shoulder: where an analyst would cut. */
export function valley(y) {
  const a = indexAt(SHAPE.rtAnalyte + 0.05), b = indexAt(SHAPE.rtOther - 0.005);
  let best = a;
  for (let i = a; i <= b; i++) if (around(y, i) < around(y, best)) best = i;
  return TIMES[best];
}

/* ---------- calibration ---------- */
/** Weighted least squares, weight 1/x^2, y = slope x + intercept. */
export function fitWeighted(points) {
  let w = 0, wx = 0, wy = 0, wxx = 0, wxy = 0;
  for (const { x, y } of points) {
    const q = 1 / (x * x);
    w += q; wx += q * x; wy += q * y; wxx += q * x * x; wxy += q * x * y;
  }
  const d = w * wxx - wx * wx;
  if (points.length < 2 || !(Math.abs(d) > 1e-12)) return null;
  const slope = (w * wxy - wx * wy) / d, intercept = (wy - slope * wx) / w;
  const my = wy / w;
  let ss = 0, st = 0;
  for (const { x, y } of points) { const q = 1 / (x * x); ss += q * (y - slope * x - intercept) ** 2; st += q * (y - my) ** 2; }
  return { slope, intercept, r2: 1 - ss / st };
}

/* ---------- ICH M10 acceptance, section 3.3.2 ---------- */
const EPS = 1e-9;
export const within = (bias, limit) => bias !== null && Math.abs(bias) <= limit + EPS;
/**
 * cals: [{nominal, bias, excluded}]  qcs: [{level, nominal, bias}]  bias in per cent, unrounded.
 */
export function judge(cals, qcs) {
  const lowest = Math.min(...cals.map((c) => c.nominal));
  const calRows = cals.map((c) => {
    const limit = c.nominal === lowest ? 20 : 15; // a promoted LLOQ keeps its original 15%
    return { ...c, limit, ok: !c.excluded && within(c.bias, limit) };
  });
  const good = calRows.filter((c) => c.ok), used = calRows.filter((c) => !c.excluded);
  const levels = new Set(good.map((c) => c.nominal)).size;
  const range = used.length ? [Math.min(...used.map((c) => c.nominal)), Math.max(...used.map((c) => c.nominal))] : null;
  const qcRows = qcs.map((q) => ({ ...q, ok: within(q.bias, 15) }));
  const byLevel = {};
  for (const q of qcRows) {
    const l = (byLevel[q.level] ||= { pass: 0, total: 0, nominal: q.nominal });
    l.total++; if (q.ok) l.pass++;
  }
  const pass = qcRows.filter((q) => q.ok).length, total = qcRows.length;
  const covered = range ? Object.values(byLevel).filter((l) => l.nominal >= range[0] && l.nominal <= range[1]).length : 0;
  const failing = Object.keys(byLevel).filter((k) => 2 * byLevel[k].pass < byLevel[k].total);
  const rules = {
    cals: { ok: 4 * good.length >= 3 * cals.length && levels >= 6, pass: good.length, total: cals.length, levels },
    range: { ok: covered >= 3, covered, range },
    total: { ok: total > 0 && 3 * pass >= 2 * total, pass, total },
    levels: { ok: total > 0 && failing.length === 0, byLevel, failing },
  };
  return { calRows, qcRows, rules, accepted: Object.values(rules).every((r) => r.ok) };
}

/* ---------- the record: everything a person can change without touching the raw file ---------- */
export function newRecord() { return { limits: {}, excluded: [], lab: { carry: 0, spike: {} } }; }
export const limitsOf = (rec, id, ch) => rec.limits[id + '.' + ch] || AUTO;
export const cloneRecord = (r) => JSON.parse(JSON.stringify(r));

/** Every number on the page, from raw traces plus the record. */
export function evaluate(traces, rec) {
  const inj = {};
  for (const tr of traces) {
    const meta = BY_ID[tr.id];
    const a = integrate(tr.analyte, limitsOf(rec, tr.id, 'a')), s = integrate(tr.is, limitsOf(rec, tr.id, 's'));
    inj[tr.id] = { ...meta, a, s, ratio: meta.kind === 'blank' || s.area <= 0 ? null : a.area / s.area };
  }
  const cals = SEQUENCE.filter((s) => s.kind === 'cal').map((s) => inj[s.id]);
  const used = cals.filter((c) => !rec.excluded.includes(c.id) && c.ratio !== null);
  const fit = fitWeighted(used.map((c) => ({ x: c.nominal, y: c.ratio })));
  for (const k in inj) {
    const r = inj[k];
    r.conc = fit && fit.slope > 0 && r.ratio !== null ? (r.ratio - fit.intercept) / fit.slope : null;
    r.bias = r.nominal && r.conc !== null ? (r.conc / r.nominal - 1) * 100 : null;
  }
  const verdict = judge(
    cals.map((c) => ({ id: c.id, nominal: c.nominal, conc: c.conc, bias: c.bias, excluded: rec.excluded.includes(c.id) })),
    SEQUENCE.filter((s) => s.kind === 'qc').map((s) => ({ id: s.id, name: s.name, level: s.level, nominal: s.nominal, conc: inj[s.id].conc, bias: inj[s.id].bias })),
  );
  // M10 3.2.6 compares responses: blank after the ULOQ against the LLOQ calibrator.
  const carryover = {
    analyte: (100 * inj.B2.a.area) / inj.C1.a.area,
    is: (100 * inj.B2.s.area) / inj.C1.s.area,
  };
  carryover.ok = carryover.analyte <= 20 && carryover.is <= 5;
  return { inj, fit, used: used.length, carryover, sample: inj.S1, ...verdict };
}

/** For every possible position of one limit: would the run be accepted? */
export function sweep(traces, rec, id, ch, side) {
  const [l, r] = limitsOf(rec, id, ch), out = [];
  const step = GRID.step;
  const from = side === 1 ? indexAt(l) + 6 : 2, to = side === 1 ? GRID.n - 3 : indexAt(r) - 6;
  const probe = cloneRecord(rec);
  for (let i = from; i <= to; i++) {
    probe.limits[id + '.' + ch] = side === 1 ? [l, TIMES[i]] : [TIMES[i], r];
    out.push({ t: TIMES[i], ok: evaluate(traces, probe).accepted });
  }
  return { out, step };
}

/** One other run from the same generator: verdict with the method's limits, and with QC low 2 cut at the valley. */
export function compareCut(seed) {
  const traces = acquire(seed), rec = newRecord();
  // Follow M10: a calibrator that misses its limit is rejected and the curve refitted.
  let ev = evaluate(traces, rec);
  for (let k = 0; k < 2; k++) {
    const bad = ev.calRows.filter((c) => !c.ok && !c.excluded).sort((a, b) => Math.abs(b.bias) - Math.abs(a.bias))[0];
    if (!bad) break;
    rec.excluded.push(bad.id);
    ev = evaluate(traces, rec);
  }
  const auto = ev.accepted;
  const cutRec = cloneRecord(rec);
  cutRec.limits['L2.a'] = [AUTO[0], valley(traces.at(-1).analyte)];
  const cut = evaluate(traces, cutRec);
  return { auto, cut: cut.accepted, sampleSame: cut.sample.conc === ev.sample.conc };
}

/* ---------- differences between two records, as audit fields ---------- */
const lim = ([a, b]) => `${a.toFixed(3)} to ${b.toFixed(3)} min`;
const pct = (v, d) => (v * 100).toFixed(d) + '%';
export function diff(before, after) {
  const out = [];
  for (const [ch, label] of [['a', 'Analyte'], ['s', 'Internal standard']]) {
    const moved = SEQUENCE.filter((s) => lim(limitsOf(before, s.id, ch)) !== lim(limitsOf(after, s.id, ch)));
    if (moved.length > 2) {
      out.push({
        kind: 'limits', field: `${label} limits, ${moved.length} injections`,
        old: moved.map((s) => `${s.id} ${lim(limitsOf(before, s.id, ch))}`).join('; '),
        new: moved.map((s) => `${s.id} ${lim(limitsOf(after, s.id, ch))}`).join('; '),
      });
    } else {
      for (const s of moved) out.push({ kind: 'limits', field: `${label} limits, ${s.name}`, old: lim(limitsOf(before, s.id, ch)), new: lim(limitsOf(after, s.id, ch)) });
    }
  }
  for (const s of SEQUENCE.filter((x) => x.kind === 'cal')) {
    const b = before.excluded.includes(s.id), a = after.excluded.includes(s.id);
    if (a !== b) out.push({ kind: 'cal', field: s.name, old: b ? 'left out of the fit' : 'in the fit', new: a ? 'left out of the fit' : 'in the fit' });
  }
  if (before.lab.carry !== after.lab.carry) out.push({ kind: 'raw', field: 'Raw file: carryover between injections', old: pct(before.lab.carry, 2), new: pct(after.lab.carry, 2) });
  for (const s of SEQUENCE.filter((x) => x.kind === 'qc')) {
    const b = before.lab.spike[s.id] || 0, a = after.lab.spike[s.id] || 0;
    if (a !== b) out.push({ kind: 'raw', field: `Raw file: extra analyte in ${s.name}`, old: pct(b, 0), new: pct(a, 0) });
  }
  return out;
}

/* ---------- hashing, the audit chain and what a signature covers ---------- */
export const canHash = () => !!(globalThis.crypto && globalThis.crypto.subtle);
export async function sha256(text) {
  const d = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const FIELDS = ['n', 'at', 'who', 'field', 'old', 'new', 'reason', 'raw', 'prev'];
const canonical = (e) => JSON.stringify(FIELDS.map((k) => e[k]));
/** Append an entry. Its hash covers its own content and the hash of the entry before it. */
export async function append(chain, entry) {
  if (!entry.reason || !entry.reason.trim()) throw new Error('A change needs a reason');
  const e = { ...entry, n: chain.length + 1, prev: chain.length ? chain.at(-1).hash : '0'.repeat(64) };
  e.hash = canHash() ? await sha256(canonical(e)) : null;
  return [...chain, e];
}
/**
 * What a signature is tied to: the recorded state only (raw file, choices, results, trail).
 * Edits still waiting for a reason are no part of it, so putting them back restores the signed version.
 */
export async function recordDigest(record, traces, chain) {
  const ev = evaluate(traces, record);
  return sha256(JSON.stringify([record.limits, record.excluded, record.lab, ev.sample.conc, ev.accepted, chain, await sha256(rawFile(traces))]));
}
/** Wrap an async function so that only the latest call delivers its result. */
export function latest(work, deliver) {
  let job = 0;
  return async (...args) => {
    const mine = ++job, out = await work(...args);
    if (mine !== job) return false;
    deliver(out);
    return true;
  };
}
/** Recompute every hash. Returns the number of the first entry that does not check out, or 0. */
export async function firstBroken(chain) {
  let prev = '0'.repeat(64);
  for (let i = 0; i < chain.length; i++) {
    const e = chain[i];
    if (e.n !== i + 1 || e.prev !== prev || e.hash !== (await sha256(canonical(e)))) return i + 1;
    prev = e.hash;
  }
  return 0;
}
