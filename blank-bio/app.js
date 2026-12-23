import { runTrial, bill, verdict, testAtDoor, DELTA } from './model.js';

const $ = (id) => document.getElementById(id);
const piece = $('piece'), floor = $('floor'), canvas = $('people'), ctx = canvas.getContext('2d');
const css = getComputedStyle(document.documentElement);
const RED = css.getPropertyValue('--red').trim(), BLUE = css.getPropertyValue('--blue').trim(), INK = css.getPropertyValue('--ink').trim(), SKY = css.getPropertyValue('--sky').trim();
const RUNS = 400;
const PATIENT_COST = 41413; // Moore et al. 2020, median per patient, US$
const still = matchMedia('(prefers-reduced-motion: reduce)');

// price slider runs on a log scale from 0.5% to 5 patients
const PRICE_LO = 0.005, PRICE_HI = 5;
const toPrice = (v) => { const p = PRICE_LO * (PRICE_HI / PRICE_LO) ** (v / 100); return p < 0.1 ? Math.round(p * 200) / 200 : p < 1 ? Math.round(p * 100) / 100 : Math.round(p * 20) / 20; };
const fromPrice = (p) => (100 * Math.log(p / PRICE_LO)) / Math.log(PRICE_HI / PRICE_LO);

const state = { act: 'trial', run: 0, seats: 60, prev: 0.35, sens: 0.9, spec: 0.9, kappa: 0, price: 0.05 };
const spread = { trial: null, test: null, key: '' };

/* ---------- words ---------- */
const pct = (x) => `${Math.round(x * 100)}%`;
const num = (x) => Math.round(x).toLocaleString('en-US');
const pval = (p) => (p < 0.001 ? 'p < 0.001' : `p = ${p.toFixed(p < 0.0995 ? 3 : 2)}`);
const priceText = (p) => (p >= 0.995 ? `${+p.toFixed(2)} ${p.toFixed(2) === '1.00' ? 'patient' : 'patients'}` : `${+(p * 100).toFixed(1)}%`);
const priceLong = (p) => (p >= 0.995 ? priceText(p) : `${priceText(p)} of a patient`);
const beText = (v) => (v >= 0.995 ? `${v.toFixed(1)} patients` : `${v < 0.1 ? +(Math.max(0, v) * 100).toFixed(1) : Math.round(v * 100)}% of a patient`);
const plural = (n, one, many) => `${num(n)} ${Math.round(n) === 1 ? one : many}`;

/* ---------- people on the floor ---------- */
const rowOf = (s) => (s < 9 ? s : s * 0.88); // rows of large figures overlap, like a crowd
let W = 0, H = 0, marks = new Map(), frame = 0, tween = null;

function person(path, x, y, s, responder) {
  // x is the centre, y is the ground under their feet, s the width of one standing place
  if (s < 9) {
    const r = s * 0.42;
    if (responder) { path.moveTo(x + r, y - s / 2); path.arc(x, y - s / 2, r, 0, 7); }
    else path.rect(x - r * 0.88, y - s / 2 - r * 0.88, r * 1.76, r * 1.76);
    return;
  }
  const head = s * 0.19, half = s * 0.39, top = y - s * 0.55;
  path.moveTo(x + head, y - s * 0.78); path.arc(x, y - s * 0.78, head, 0, 7);
  if (responder) { path.moveTo(x - half, y - s * 0.04); path.arc(x, top + half, half, Math.PI, 0); path.lineTo(x + half, y - s * 0.04); path.closePath(); }
  else path.rect(x - half * 0.9, top, half * 1.8, s * 0.51);
}

function paint() {
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = INK;
  for (const r of rules) ctx.fillRect(...r);
  const small = [new Path2D(), new Path2D()], big = [];
  for (const m of marks.values()) m.s < 9 ? person(small[m.responder ? 0 : 1], m.x, m.y, m.s, m.responder) : big.push(m);
  ctx.fillStyle = BLUE; ctx.fill(small[1]);
  ctx.fillStyle = RED; ctx.fill(small[0]);
  // people in the back rows first; a thin outline keeps the front row apart from them
  big.sort((a, b) => a.y - b.y);
  ctx.strokeStyle = SKY; ctx.lineJoin = 'round';
  for (const m of big) {
    const p = new Path2D();
    person(p, m.x, m.y, m.s, m.responder);
    ctx.lineWidth = Math.min(3, m.s * 0.1); ctx.stroke(p);
    ctx.fillStyle = m.responder ? RED : BLUE; ctx.fill(p);
  }
  ctx.fillStyle = INK;
  for (const r of overRules) ctx.fillRect(...r);
}

let rules = [], overRules = [];

function moveTo(targets, instant) {
  cancelAnimationFrame(frame);
  const next = new Map();
  for (const t of targets) {
    const old = marks.get(t.id);
    next.set(t.id, { ...t, x: old ? old.x : -20, y: old ? old.y : t.y, s: old ? old.s : t.s, x0: old ? old.x : -20 - (t.x % 90), y0: old ? old.y : t.y, s0: old ? old.s : t.s, x1: t.x, y1: t.y, s1: t.s });
  }
  const finish = () => { for (const m of next.values()) { m.x = m.x1; m.y = m.y1; m.s = m.s1; } marks = next; paint(); };
  if (instant || still.matches || document.hidden || next.size > 5000) return finish();
  marks = next;
  const start = performance.now(), span = 520;
  const step = (now) => {
    const k = Math.min(1, Math.max(0, (now - start) / span)), e = 1 - (1 - k) ** 3;
    if (k >= 1) return finish();
    for (const m of next.values()) { m.x = m.x0 + (m.x1 - m.x0) * e; m.y = m.y0 + (m.y1 - m.y0) * e; m.s = m.s0 + (m.s1 - m.s0) * e; }
    paint();
    frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
}

const label = (x, y, html, cls = '', extra = '') => `<span class="${cls}" style="left:${x.toFixed(1)}px;top:${y.toFixed(1)}px;${extra}">${html}</span>`;

/* Act 1: everybody stands where their outcome landed. */
function layTrial(t) {
  const laneH = (H - 26) / 2, lo = -2.9, hi = 3.7;
  const X = (v) => ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * W;
  const arms = [0, 1].map((a) => t.people.filter((p) => p.arm === a));
  const room = laneH - 30;
  let s = Math.min(40, W / 13), stacks;
  for (; s > 2; s *= 0.94) {
    stacks = arms.map((arm) => { const b = new Map(); for (const p of arm) { const k = Math.round(X(p.y) / s); b.set(k, (b.get(k) ?? 0) + 1); } return Math.max(...b.values()); });
    if ((Math.max(...stacks) - 1) * rowOf(s) + s <= room) break;
  }
  const out = [];
  rules = []; overRules = [];
  let html = '';
  arms.forEach((arm, a) => {
    const ground = (a + 1) * laneH - (a ? 0 : 4), bins = new Map();
    const sorted = [...arm].sort((p, q) => q.responder - p.responder);
    for (const p of sorted) {
      const k = Math.round(X(p.y) / s), h = bins.get(k) ?? 0;
      bins.set(k, h + 1);
      out.push({ id: `${state.run}:${p.id}`, responder: p.responder, x: Math.min(W - s / 2, Math.max(s / 2, k * s)), y: ground - h * rowOf(s), s });
    }
    rules.push([0, ground, W, 2]);
    const m = X(a ? t.m1 : t.m0), v = a ? t.m1 : t.m0;
    overRules.push([m - 1.5, ground - laneH + 12, 3, laneH - 12]);
    html += label(0, ground - laneH + 8, a ? 'On the drug' : 'On placebo', 'big');
    html += label(m + 5, ground - laneH + 8, `average ${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(2)}`, 'mean');
  });
  html += label(0, H - 20, 'Worse outcome') + label(W, H - 20, 'Better outcome', '', 'transform:translateX(-100%)');
  $('labels').innerHTML = html;
  return out;
}

/* Fill a room with standing people, from the wall outwards. */
function pack(group, box, s, up, out) {
  const cols = Math.max(1, Math.floor(box.w / s));
  group.forEach((p, i) => {
    const c = i % cols, r = Math.floor(i / cols);
    out.push({ id: `${state.run}:${p.id}`, responder: p.responder, x: box.x + (c + 0.5) * s, y: up ? box.y + box.h - r * rowOf(s) : box.y + s + r * rowOf(s), s });
  });
}

/* Act 2: the same people, sorted by the test. Above the wall is the trial. */
function layTest(t) {
  const wallH = $('wall').offsetHeight || 58, narrow = W < 560;
  const cap = narrow ? 40 : 24;
  const g = { in1: [], in0: [], out1: [], out0: [] };
  for (const p of t.people) g[(p.enters ? 'in' : 'out') + (p.responder ? 1 : 0)].push(p);
  const split = narrow ? 0.5 : 0.46, wL = W * split - 14, wR = W * (1 - split) - 14;
  const free = H - wallH - cap * 2 - 6;
  const need = (s, n, w) => (n ? (Math.ceil(n / Math.max(1, Math.floor(w / s))) - 1) * rowOf(s) + s : 0);
  let s = 40, top, bottom;
  for (; s > 1.2; s *= 0.95) {
    top = Math.max(need(s, g.in1.length, wL), need(s, g.in0.length, wR));
    bottom = Math.max(need(s, g.out1.length, wL), need(s, g.out0.length, wR));
    if (top + bottom <= free) break;
  }
  const slack = Math.max(0, free - top - bottom);
  const hTop = top + slack * 0.5, wallY = cap + hTop;
  const xR = W * split + 14, yOut = wallY + wallH + 6;
  const out = [];
  pack(g.in1, { x: 0, y: cap, w: wL, h: hTop }, s, true, out);
  pack(g.in0, { x: xR, y: cap, w: wR, h: hTop }, s, true, out);
  pack(g.out1, { x: 0, y: yOut, w: wL }, s, false, out);
  pack(g.out0, { x: xR, y: yOut, w: wR }, s, false, out);
  rules = []; overRules = [];
  const wall = $('wall');
  wall.style.top = `${wallY}px`;
  wall.style.gridTemplateColumns = `${W * split}px 1fr`;
  const wd = (w) => `width:${w}px`;
  const botY = (n, w) => yOut + need(s, n, w) + 4;
  $('labels').innerHTML =
    label(0, wallY - need(s, g.in1.length, wL) - cap, `${plural(g.in1.length, 'responder', 'responders')} in the trial`, 'big wrap', wd(wL) + (narrow ? ';display:flex;align-items:end;height:38px' : '')) +
    label(xR, wallY - need(s, g.in0.length, wR) - cap, `${plural(g.in0.length, 'other', 'others')} let in by mistake`, 'big wrap', wd(wR) + (narrow ? ';display:flex;align-items:end;height:38px' : '')) +
    label(0, botY(g.out1.length, wL), `${plural(g.out1.length, 'responder', 'responders')} wrongly turned away`, 'big wrap', wd(wL)) +
    label(xR, botY(g.out0.length, wR), `${plural(g.out0.length, 'other', 'others')} turned away`, 'big wrap', wd(wR));
  return out;
}

/* Act 3: ink is money. An enrolled person covers one patient's worth of floor (plus a test,
   if tested). A person turned away covers only the price of the test. */
function layBill(b) {
  const head = 28, gap = 14, barH = (H - head * 2 - gap - 6) / 2;
  const per = (W * barH) / Math.max(b.costAll, b.costTest) * 0.985; // floor per patient's worth
  const out = [];
  const bar = (groups, y0) => {
    let x = 0;
    for (const { area: worth, who } of groups) {
      const n = who.length;
      if (!n) continue;
      // each group gets exactly the floor it costs; whole columns, so groups never overlap
      const area = worth * per, width = (n * area) / barH;
      const rows = Math.min(n, Math.max(1, Math.round(barH / Math.sqrt(area)))), cols = Math.ceil(n / rows);
      const pw = width / cols, ph = barH / rows, s = Math.min(Math.sqrt(area), pw * 1.1, ph * 1.1);
      who.forEach((p, i) => out.push({ id: p.id, responder: p.responder, x: x + (Math.floor(i / rows) + 0.5) * pw, y: y0 + barH - (i % rows) * ph, s }));
      x += width;
    }
    return x;
  };
  const crowd = (n, k, responder) => Array.from({ length: n }, (_, i) => ({ id: ids(k, i), responder }));
  const q = queue(Math.max(b.all, 1));
  const y1 = head, y2 = head * 2 + gap + barH;
  const end1 = bar([{ area: 1, who: q.slice(0, b.all).map((responder, i) => ({ id: `all:${i}`, responder })) }], y1);
  const inR = Math.round(b.enrolled * b.door.ppv), outN = b.tested - b.enrolled, outR = Math.min(outN, Math.round(b.missed));
  const ids = groupIds();
  const end2 = bar([
    { area: 1 + state.price, who: [...crowd(inR, 'in1', true), ...crowd(b.enrolled - inR, 'in0', false)] },
    { area: state.price, who: [...crowd(outR, 'out1', true), ...crowd(outN - outR, 'out0', false)] },
  ], y2);
  rules = [[0, y1 + barH + 1, W, 2], [0, y2 + barH + 1, W, 2]]; overRules = [];
  const total = (end, y, cost, detail) => (W - end > 215
    ? label(end + 14, y + barH / 2 - 24, `<b>${num(cost)} patients’ worth</b><br>${detail}`, 'total')
    : W < 520 ? '' : label(W, y - 25, `${num(cost)} patients’ worth`, 'big', 'transform:translateX(-100%)'));
  $('labels').innerHTML =
    label(0, y1 - 25, `Take everyone: enrol ${num(b.all)}`, 'big') + total(end1, y1, b.costAll, 'and no tests') +
    label(0, y2 - 25, `Test first: enrol ${num(b.enrolled)}, test ${num(b.tested)}`, 'big') +
    total(end2, y2, b.costTest, `${num(b.enrolled)} enrolled, plus ${num(b.costTest - b.enrolled)} in tests`);
  return out;
}

// types of the first people in the queue of the current run, for the untested bar
function queue(n) {
  const t = runTrial(state.run, { ...state, seats: n }, false, true);
  return t.people.map((p) => p.responder);
}
// reuse the people already on the floor in act 2, so they are the ones who walk into the bill
function groupIds() {
  const t = runTrial(state.run, state, true, true), g = { in1: [], in0: [], out1: [], out0: [] };
  for (const p of t.people) g[(p.enters ? 'in' : 'out') + (p.responder ? 1 : 0)].push(p.id);
  return (k, i) => (i < g[k].length ? `${state.run}:${g[k][i]}` : `${k}:${i}`);
}

/* ---------- 400 trials ---------- */
let job = 0;
function simulateSpread() {
  const { seats, prev, sens, spec, kappa } = state;
  const key = [seats, prev, sens, spec, kappa].join();
  if (spread.key === key) return;
  spread.key = key;
  spread.stale = true;
  $('plot').style.opacity = 0.35;
  const mine = ++job, s = { seats, prev, sens, spec, kappa }, a = [], b = [];
  const chunk = () => {
    if (mine !== job) return;
    const stop = performance.now() + 9;
    while (a.length < RUNS && performance.now() < stop) {
      const i = a.length, x = runTrial(i, s, false), y = runTrial(i, s, true);
      a.push({ diff: x.diff, won: x.won, i }); b.push({ diff: y.diff, won: y.won, i });
    }
    if (a.length < RUNS) return setTimeout(chunk, 0);
    spread.trial = a; spread.test = b; spread.stale = false; $('plot').style.opacity = 1;
    if (state.act !== 'bill') { drawSpread(); words(); }
  };
  chunk();
}

let spots = [];
function drawSpread() {
  const box = $('plot'), w = box.clientWidth, h = box.clientHeight, data = spread[state.act];
  if (!data || !w) return;
  const other = state.act === 'test' ? spread.trial : null;
  const se = Math.sqrt(4.4 / state.seats), lo = Math.min(-0.25, -2.6 * se + 0.1), hi = Math.max(1.3, DELTA + 2.6 * se);
  const floorY = h - 40, X = (v) => ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * (w - 12) + 6;
  // one bin width for both spreads, so the two shapes can be compared
  let s = 13, bins;
  const count = (d) => { const m = new Map(); for (const t of d) { const k = Math.floor(X(t.diff) / s); m.set(k, (m.get(k) ?? 0) + 1); } return m; };
  for (; s > 2.5; s -= 0.25) { bins = count(data); const o = other ? count(other) : bins; if (Math.max(...bins.values(), ...o.values()) * s <= floorY - 26) break; }
  const seen = new Map(), order = [...data].sort((a, b) => a.won - b.won || a.diff - b.diff);
  let lost = '', won = ''; spots = [];
  const q = s - 1.6;
  for (const t of order) {
    const k = Math.floor(X(t.diff) / s), n = seen.get(k) ?? 0; seen.set(k, n + 1);
    const x = k * s, y = floorY - (n + 1) * s;
    spots.push({ x: x + s / 2, y: y + s / 2, run: t.i, won: t.won, diff: t.diff });
    if (t.won) won += `M${x.toFixed(1)} ${y.toFixed(1)}h${q}v${q}h-${q}z`;
    else lost += `M${(x + 0.6).toFixed(1)} ${(y + 0.6).toFixed(1)}h${q - 1.2}v${q - 1.2}h-${q - 1.2}z`;
  }
  let ghost = '';
  if (other) {
    const c = count(other), ks = [...c.keys()], a = Math.min(...ks), z = Math.max(...ks);
    let d = `M${a * s} ${floorY}`;
    for (let k = a; k <= z; k++) d += `V${floorY - (c.get(k) ?? 0) * s}H${(k + 1) * s}`;
    ghost = `<path d="${d}V${floorY}" fill="none" stroke="var(--ink)" stroke-width="1.5" stroke-dasharray="4 3"/>`;
  }
  const me = spots.find((p) => p.run === state.run);
  const x0 = X(0);
  const right = me.x > w - 90;
  box.innerHTML = `<svg class="trials" viewBox="0 0 ${w} ${h}" tabindex="0" role="slider" aria-label="Pick one of the 400 trials, from worst result to best" aria-valuemin="1" aria-valuemax="${RUNS}">
    <path d="${lost}" fill="var(--light)" stroke="var(--ink)" stroke-width="1"/><path d="${won}" fill="var(--ink)"/>${ghost}
    <rect x="0" y="${floorY}" width="${w}" height="2" fill="var(--ink)"/>
    <rect x="${x0 - 1}" y="${floorY}" width="2" height="8" fill="var(--ink)"/>
    <path d="M${me.x} ${me.y - 7}V${Math.max(16, me.y - 7 - 0)}" stroke="var(--ink)"/>
    <rect x="${me.x - 7}" y="${me.y - 7}" width="14" height="14" fill="var(--sun)" stroke="var(--ink)" stroke-width="2.5"/>
    <text x="${right ? w : Math.max(0, x0 - 34)}" y="${floorY + 23}" ${right ? 'visibility="hidden"' : ''}>no difference</text>
    <text x="${w}" y="${floorY + 23}" text-anchor="end">drug looks better</text>
  </svg>`;
  const svg = box.firstChild, ranked = [...spots].sort((a, b) => a.diff - b.diff);
  const place = ranked.findIndex((p) => p.run === state.run);
  svg.setAttribute('aria-valuenow', place + 1);
  svg.setAttribute('aria-valuetext', `Drug arm ${me.diff.toFixed(2)} better, ${me.won ? 'succeeds' : 'fails'}`);
  const jump = (i) => { state.run = ranked[Math.min(RUNS - 1, Math.max(0, i))].run; render(); box.firstChild.focus({ preventScroll: true }); };
  svg.onkeydown = (e) => {
    const d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 20, PageDown: -20, Home: -RUNS, End: RUNS }[e.key];
    if (d) { e.preventDefault(); jump(place + d); }
  };
  svg.onclick = (e) => {
    const r = svg.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    const near = spots.reduce((a, p) => ((p.x - x) ** 2 + (p.y - y) ** 2 < (a.x - x) ** 2 + (a.y - y) ** 2 ? p : a));
    state.run = near.run; render();
  };
}

/* ---------- the map: where testing pays ---------- */
function drawMap(b) {
  const box = $('plot'), w = box.clientWidth, h = box.clientHeight;
  const L = 46, T = 24, B = h - 42, R = w - 8;
  const X = (p) => L + ((p - 0.1) / 0.8) * (R - L), Y = (v) => B - (fromPrice(Math.min(PRICE_HI, Math.max(PRICE_LO, v))) / 100) * (B - T);
  let d = '', best = [0, 0];
  for (let i = 0; i <= 80; i++) {
    const p = 0.1 + i / 100, be = bill({ ...state, prev: p }).breakEven;
    d += `${i ? 'L' : 'M'}${X(p).toFixed(1)} ${Y(Math.max(be, PRICE_LO)).toFixed(1)}`;
    if (be > best[1]) best = [p, be];
  }
  const px = X(state.prev), py = Y(state.price);
  const yTicks = [[0.01, '1%'], [0.1, '10%'], [1, '100%']], xTicks = [0.1, 0.3, 0.5, 0.7, 0.9];
  const roomBelow = B - Y(best[1]), roomAbove = Y(bill({ ...state, prev: 0.85 }).breakEven) - T;
  box.innerHTML = `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="Map of test price against share of responders. Testing first is cheaper below the break-even line. At ${pct(state.prev)} responders the line sits at ${beText(b.breakEven)}.">
    <rect x="${L}" y="${T}" width="${R - L}" height="${B - T}" fill="var(--blue)"/>
    <path d="${d}L${R} ${B}L${L} ${B}Z" fill="var(--light)"/>
    <path d="${d}" fill="none" stroke="var(--ink)" stroke-width="3"/>
    ${yTicks.map(([v, t]) => `<text x="${L - 7}" y="${Y(v) + 5}" text-anchor="end">${t}</text><path d="M${L - 4} ${Y(v)}h4" stroke="var(--ink)"/>`).join('')}
    ${xTicks.map((v) => `<text x="${X(v)}" y="${B + 18}" text-anchor="${v === 0.9 ? 'end' : v === 0.1 ? 'start' : 'middle'}">${pct(v)}</text>`).join('')}
    <text x="${(L + R) / 2}" y="${B + 36}" text-anchor="middle">responders among everyone</text>
    <text x="0" y="14">test price, % of a patient</text>
    ${roomAbove > 30 ? `<text class="strong" x="${R - 10}" y="${T + 23}" text-anchor="end" style="fill:#fff">Take everyone</text>` : ''}
    ${roomBelow > 40 ? `<text class="strong" x="${L + 12}" y="${B - 12}">Test first</text>` : ''}
    <g class="handle"><circle cx="${px}" cy="${py}" r="24" fill="transparent"/><circle cx="${px}" cy="${py}" r="10" fill="var(--sun)" stroke="var(--ink)" stroke-width="3"/></g>
  </svg>`;
  mapInv = (cx, cy) => {
    const r = box.getBoundingClientRect(), p = 0.1 + ((cx - r.left - L) / (R - L)) * 0.8, v = ((B - (cy - r.top)) / (B - T)) * 100;
    $('prev').value = Math.round(p * 100); $('price').value = Math.round(v);
    read();
  };
}
let mapInv = null, dragging = false;
$('plot').addEventListener('pointerdown', (e) => {
  if (state.act !== 'bill') return;
  if (e.pointerType !== 'mouse' && !e.target.closest('.handle')) return;
  dragging = true; $('plot').setPointerCapture(e.pointerId); e.preventDefault();
  if (!e.target.closest('.handle')) mapInv(e.clientX, e.clientY);
});
// a finger on the point drags it; anywhere else on the map still scrolls the page
$('plot').addEventListener('touchstart', (e) => { if (state.act === 'bill' && e.target.closest('.handle')) e.preventDefault(); }, { passive: false });
$('plot').addEventListener('pointermove', (e) => dragging && mapInv(e.clientX, e.clientY));
for (const ev of ['pointerup', 'pointercancel']) $('plot').addEventListener(ev, () => { dragging = false; });

/* ---------- sentences ---------- */
let current = null;
function words() {
  const s = state, say = $('say'), after = $('after');
  const helps = s.kappa === 0 ? 'nothing' : `${pct(s.kappa)} of that`;
  if (s.act !== 'bill') {
    const t = current, count = (d) => (spread.stale ? '…' : d.filter((x) => x.won).length), base = count(spread.trial), tested = count(spread.test);
    const gap = `${Math.abs(t.diff).toFixed(2)}`;
    const result = t.won ? `<span class="out won">This trial succeeds</span>` : `<span class="out">This trial fails</span>`;
    if (s.act === 'trial') {
      const why = t.won ? `Luck alone rarely does that (${pval(t.p)}).` : t.diff <= 0 ? `The drug looks no better at all.` : `Luck alone could do that (${pval(t.p)}).`;
      say.innerHTML = `<p><b>${s.seats}</b> patients, half of them on the drug. They ended up <b>${gap}</b> ${t.diff >= 0 ? 'better' : 'worse'} than the placebo group. ${why} ${result}</p>
        <p>Same drug, same plan, new patients each time. It succeeds in <b>${base}</b> of 400 trials.</p>`;
      after.innerHTML = `<p>Every trial here tests a drug that works. ${pct(s.prev)} of the people who walk in are responders, and the drug adds 0.9 standard deviations to their outcome. The others gain ${helps}, so the average benefit shrinks to ${(DELTA * (s.prev + (1 - s.prev) * s.kappa)).toFixed(2)} and gets lost in ordinary variation between patients.</p>
        <p>More patients would show it. At these settings a trial open to everyone needs ${num(bill(s).all)} of them to succeed four times in five.</p>`;
    } else {
      const d = testAtDoor(s.prev, s.sens, s.spec);
      say.innerHTML = `<p>A test at the door. It took <b>${num(t.tested)}</b> people to fill <b>${s.seats}</b> places, and ${pct(t.people.filter((p) => p.enters && p.responder).length / s.seats)} of those let in are responders. ${result}</p>
        <p>With the test, <b>${tested}</b> of 400 trials succeed. Without it, <b>${base}</b> did.</p>`;
      after.innerHTML = `<p>A positive result means less when responders are rare. At ${pct(s.prev)} responders, ${pct(d.ppv)} of positives are responders on average. If only 10% responded, that would be ${pct(testAtDoor(0.1, s.sens, s.spec).ppv)}.</p>
        <p>Each place filled takes about ${(1 / d.positive).toFixed(1)} people tested. The extra people are easy to miss, because the published trial reports the ones who got in.</p>`;
    }
  } else {
    const b = current, v = verdict(b), be = b.breakEven;
    const head = { test: 'Test first.', skip: 'Do not bother testing.', close: 'Too close to call.' }[v];
    const price = beText(be).replace(/^\S+/, '<b>$&</b>');
    const line = be <= 0.0005 ? 'No price would make this test worth buying.'
      : v === 'test' ? `The test could cost up to ${price} each before that changed.`
      : v === 'skip' ? `It would pay only below ${price} per test.`
      : `The break-even price is ${price}.`;
    say.innerHTML = `<p><span class="out ${v === 'skip' ? 'won' : ''}">${head}</span> The tested trial costs as much as <b>${num(b.costTest)}</b> patients. Taking everyone costs <b>${num(b.costAll)}</b>, for the same 80% chance of success.</p><p>${line}</p>`;
    const speed = b.tested / b.all;
    const wait = Math.abs(speed - 1) < 0.05 ? 'about the same number of people at the door' : speed < 1 ? `${pct(1 - speed)} fewer people at the door, so it fills sooner` : `${speed >= 2 ? `${speed.toFixed(1)} times as many` : `${pct(speed - 1)} more`} people at the door, so it takes longer to fill`;
    const alt = s.kappa === 0 ? 0.5 : 0, altBe = bill({ ...s, kappa: alt }).breakEven;
    after.innerHTML = `<p>If people arrive at the same rate, testing first needs ${wait}. ${b.margin > 0 ? `It saves ${num(b.margin)} patients’ worth, and that has to cover developing and validating the test, which this bill leaves out.` : `It costs ${num(-b.margin)} patients’ worth more, before anyone pays to develop the test.`}</p>
      <p>${be <= 0.0005 ? (s.kappa > 0.99 ? 'Everyone benefits equally here, so there is nobody to filter out.' : 'This test does no better than a coin toss, so it filters nobody out.')
        : s.kappa === 0 ? `Drag the point left. Rarer responders mean more tests per patient, yet a decent test pays better, because the trial open to everyone grows even faster. Then give the others half the benefit. That pattern breaks, and the break-even price at ${pct(s.prev)} responders falls to ${beText(altBe)}.`
        : `The others gain something too, so turning them away wastes some of what the drug does. If they gained nothing, the break-even price here would be ${beText(altBe)}.`}</p>
      <p>The tested trial says nothing about the ${pct(1 - b.door.positive)} of people who test negative. ${b.missed >= 0.5 ? `About ${num(b.missed)} of the ${num(b.tested - b.enrolled)} turned away were responders.` : 'This test misses almost no responders.'} ${s.kappa > 0 ? 'The others would have gained too, and nobody would know.' : 'If the others gained something too, nobody would know.'} FDA guidance says such trials should generally be limited to situations where information about these people is not needed or not feasible to get.</p>`;
  }
}

/* ---------- putting it together ---------- */
const NEXT = { trial: ['test', 'Put a test at the door'], test: ['bill', 'See the bill'], bill: ['trial', 'Back to the trial'] };

function render(instant = false) {
  const s = state;
  piece.dataset.act = s.act;
  for (const el of piece.querySelectorAll('[data-show]')) el.hidden = !el.dataset.show.split(' ').includes(s.act);
  for (const el of piece.querySelectorAll('[data-go]')) el.dataset.go === s.act ? el.setAttribute('aria-current', 'step') : el.removeAttribute('aria-current');
  $('next').textContent = NEXT[s.act][1];
  $('seatsOut').textContent = s.seats; $('prevOut').textContent = pct(s.prev); $('sensOut').textContent = pct(s.sens); $('specOut').textContent = pct(s.spec);
  $('kappaOut').textContent = s.kappa ? pct(s.kappa) : 'none'; $('priceOut').textContent = priceText(s.price);
  $('priceNote').textContent = `${s.price < 0.995 ? 'Of the cost of one enrolled patient. ' : ''}About US$${num(Math.round(s.price * PATIENT_COST / (s.price < 0.05 ? 10 : 100)) * (s.price < 0.05 ? 10 : 100))} at the 2020 median estimate.`;
  $('prev').setAttribute('aria-valuetext', pct(s.prev)); $('price').setAttribute('aria-valuetext', priceLong(s.price));
  $('kappa').setAttribute('aria-valuetext', `${pct(s.kappa)} of the responders' benefit`);
  $('othersKey').textContent = s.kappa ? `Everyone else, ${pct(s.kappa)} of that benefit` : 'Everyone else, it does nothing';
  $('scale').textContent = s.act === 'bill' ? 'Size shows cost. Those on the right only took a test.' : '';
  $('sidehead').textContent = { trial: '400 trials of this drug. Dark ones succeed. Pick any to see its patients.', test: 'The same 400 trials with the test. The dashed line is without it.', bill: 'Drag the point. The line is where both cost the same.' }[s.act];

  W = floor.clientWidth; H = floor.clientHeight;
  const dpr = Math.min(3, devicePixelRatio || 1);
  if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) { canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  let targets;
  if (s.act === 'bill') { $('plot').style.opacity = 1; current = bill(s); targets = layBill(current); drawMap(current); }
  else {
    current = runTrial(s.run, s, s.act === 'test', true);
    targets = s.act === 'trial' ? layTrial(current) : layTest(current);
    simulateSpread();
    if (spread.trial) drawSpread();
  }
  moveTo(targets, instant);
  if (s.act === 'bill' || spread.trial) words();
}

let queued = 0, quick = false;
function schedule(instant) { quick = instant; if (!queued) queued = requestAnimationFrame(() => { queued = 0; render(quick); }); }

function read() {
  state.seats = +$('seats').value; state.prev = $('prev').value / 100; state.sens = $('sens').value / 100; state.spec = $('spec').value / 100;
  state.kappa = $('kappa').value / 100; state.price = toPrice(+$('price').value);
  schedule(state.act === 'bill');
}
for (const id of ['seats', 'prev', 'sens', 'spec', 'kappa', 'price']) $(id).addEventListener('input', read);
$('again').addEventListener('click', () => { state.run = (state.run + 1) % RUNS; render(); });

function go(act, push = true) {
  if (!NEXT[act]) return;
  state.act = act;
  if (push) history.replaceState(null, '', `#${act}`);
  render();
}
for (const el of piece.querySelectorAll('[data-go]')) el.addEventListener('click', () => go(el.dataset.go));
$('next').addEventListener('click', () => {
  go(NEXT[state.act][0]);
  if (piece.getBoundingClientRect().top < 0) piece.scrollIntoView({ behavior: still.matches ? 'auto' : 'smooth' });
});
addEventListener('hashchange', () => go(location.hash.slice(1), false));
let lastW = 0;
new ResizeObserver(() => { if (floor.clientWidth !== lastW) { lastW = floor.clientWidth; schedule(true); } }).observe(floor);

read();
if (NEXT[location.hash.slice(1)]) state.act = location.hash.slice(1);
render(true);
