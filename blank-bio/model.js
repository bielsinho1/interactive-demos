// Pure model for "The drug works. The trial fails." No DOM in here.
// Outcomes are in standard deviations of an untreated patient.
// responder on the drug: N(delta, 1) | anyone else on the drug: N(kappa * delta, 1) | placebo: N(0, 1)

export const DELTA = 0.9;
const Z_ALPHA = 1.959963984540054; // two-sided 5%
const Z_POWER = 0.8416212335729143; // 80%

/* ---------- statistics ---------- */

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function normalCDF(x) {
  // Abramowitz and Stegun 7.1.26, absolute error below 1.5e-7
  const ax = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * ax);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
  return 0.5 * (1 + Math.sign(x) * y);
}

function logGamma(z) {
  const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  z -= 1;
  let x = c[0];
  for (let i = 1; i < 9; i++) x += c[i] / (z + i);
  const t = z + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
}

function betaFraction(a, b, x) {
  const tiny = 1e-30;
  let c = 1;
  let d = 1 - ((a + b) * x) / (a + 1);
  d = 1 / (Math.abs(d) < tiny ? tiny : d);
  let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((a - 1 + m2) * (a + m2));
    d = 1 + aa * d; d = 1 / (Math.abs(d) < tiny ? tiny : d);
    c = 1 + aa / c; if (Math.abs(c) < tiny) c = tiny;
    h *= d * c;
    aa = (-(a + m) * (a + b + m) * x) / ((a + m2) * (a + 1 + m2));
    d = 1 + aa * d; d = 1 / (Math.abs(d) < tiny ? tiny : d);
    c = 1 + aa / c; if (Math.abs(c) < tiny) c = tiny;
    const step = d * c;
    h *= step;
    if (Math.abs(step - 1) < 3e-13) break;
  }
  return h;
}

function incompleteBeta(a, b, x) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const front = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? (front * betaFraction(a, b, x)) / a : 1 - (front * betaFraction(b, a, 1 - x)) / b;
}

/** Two-sided p-value of Student's t. */
export const tTwoSidedP = (t, df) => incompleteBeta(df / 2, 0.5, df / (df + t * t));

/** Welch's t-test from running sums. */
export function welch(n0, sum0, sq0, n1, sum1, sq1) {
  const m0 = sum0 / n0, m1 = sum1 / n1;
  const a = (sq0 - n0 * m0 * m0) / (n0 - 1) / n0;
  const b = (sq1 - n1 * m1 * m1) / (n1 - 1) / n1;
  const diff = m1 - m0;
  const t = diff / Math.sqrt(a + b);
  const df = (a + b) ** 2 / ((a * a) / (n0 - 1) + (b * b) / (n1 - 1));
  const p = tTwoSidedP(t, df);
  return { m0, m1, diff, t, df, p, won: diff > 0 && p < 0.05 };
}

/* ---------- the test at the door ---------- */

/** sens: share of responders the test lets in. spec: share of the others it turns away. */
export function testAtDoor(prev, sens, spec) {
  const truePos = prev * sens;
  const falsePos = (1 - prev) * (1 - spec);
  const positive = truePos + falsePos;
  return {
    positive,
    truePos,
    falsePos,
    falseNeg: prev * (1 - sens),
    trueNeg: (1 - prev) * spec,
    ppv: positive > 0 ? truePos / positive : 0,
    missedAmongNegative: positive < 1 ? (prev * (1 - sens)) / (1 - positive) : 0,
  };
}

/* ---------- power and size ---------- */

/** Mean and variance of the drug arm when a share `resp` of it are responders. */
export function drugArm(resp, kappa = 0, delta = DELTA) {
  return {
    mean: delta * (resp + (1 - resp) * kappa),
    variance: 1 + resp * (1 - resp) * (delta * (1 - kappa)) ** 2,
  };
}

/** Normal approximation, two equal arms, `total` patients. */
export function power(total, resp, kappa = 0, delta = DELTA) {
  const { mean, variance } = drugArm(resp, kappa, delta);
  return normalCDF(mean / Math.sqrt((1 + variance) / (total / 2)) - Z_ALPHA);
}

/** Patients per arm for 80% power, not rounded. */
export function perArm(resp, kappa = 0, delta = DELTA) {
  const { mean, variance } = drugArm(resp, kappa, delta);
  return ((Z_ALPHA + Z_POWER) ** 2 * (1 + variance)) / (mean * mean);
}

/* ---------- the bill, in units of one enrolled patient ---------- */

export function bill({ prev, sens, spec, kappa, price, delta = DELTA }) {
  const door = testAtDoor(prev, sens, spec);
  const rawAll = 2 * perArm(prev, kappa, delta);
  const rawIn = 2 * perArm(door.ppv, kappa, delta);
  const all = 2 * Math.ceil(rawAll / 2);
  const enrolled = 2 * Math.ceil(rawIn / 2);
  const tested = Math.ceil(enrolled / door.positive - 1e-9);
  const costAll = all;
  const costTest = enrolled + tested * price;
  return {
    price, door, all, enrolled, tested, costAll, costTest,
    breakEven: door.positive * (rawAll / rawIn - 1),
    margin: costAll - costTest,
    missed: tested * door.falseNeg,
    cleared: tested * door.trueNeg,
  };
}

/** "test" | "skip" | "close": within 5% of each other, or rounding to whole patients tips it against the break-even price. */
export function verdict(b) {
  if (b.margin > 0 !== b.price < b.breakEven) return 'close';
  if (Math.abs(b.margin) <= 0.05 * Math.max(b.costAll, b.costTest)) return 'close';
  return b.margin > 0 ? 'test' : 'skip';
}

/* ---------- people ---------- */

/**
 * People walking up to the door, one by one, in a fixed order per seed.
 * Each person keeps the same private numbers whatever the settings are, so moving
 * a control changes what happens to them and never who they are.
 */
export function doorway(seed) {
  const rng = mulberry32((Math.imul(seed + 1, 2654435761) ^ 0x9e3779b9) >>> 0);
  return () => {
    const type = rng(), test = rng(), r = rng(), angle = rng(), coin = rng();
    return { type, test, r, angle, coin };
  };
}

// ordinary variation in this person's outcome, standard normal (Box and Muller)
const noise = (p) => Math.sqrt(-2 * Math.log(1 - p.r)) * Math.cos(2 * Math.PI * p.angle);

const MAX_WALKINS = 60000;

/** One trial. With `useTest` people are tested until `seats` are filled. */
export function runTrial(seed, { seats, prev, sens, spec, kappa, delta = DELTA }, useTest, keep = false) {
  const next = doorway(seed);
  const people = keep ? [] : null;
  const n = [0, 0], sum = [0, 0], sq = [0, 0];
  let filled = 0, tested = 0, blockArm = 0;
  while (filled < seats && tested < MAX_WALKINS) {
    const p = next();
    const responder = p.type < prev;
    const enters = !useTest || (responder ? p.test < sens : p.test < 1 - spec);
    let arm = -1, y = 0;
    if (enters) {
      // randomized in pairs: a coin for the first of each pair, the other arm for the second
      arm = filled % 2 === 0 ? (blockArm = p.coin < 0.5 ? 0 : 1) : 1 - blockArm;
      y = noise(p) + (arm === 1 ? delta * (responder ? 1 : kappa) : 0);
      n[arm]++; sum[arm] += y; sq[arm] += y * y;
      filled++;
    }
    if (keep) people.push({ id: tested, responder, enters, arm, y });
    tested++;
  }
  return { ...welch(n[0], sum[0], sq[0], n[1], sum[1], sq[1]), tested, people };
}
