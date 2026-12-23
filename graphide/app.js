import {
  MACHINE_LIMIT, noCuts, buildUnits, splitLongest, longest, pack, sweep, lowerBound, totalSec, parseTimings, sampleSuite,
} from './model.js';

const $ = (id) => document.getElementById(id);
const NS = 'http://www.w3.org/2000/svg';
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const MAX_BYTES = 30e6;

const state = {
  tests: sampleSuite(), sample: true, format: null,
  m: 4, mode: 'file', boot: 'cold', secs: { cold: 90, cached: 25 },
  cuts: { file: noCuts(), test: noCuts() }, history: [], span: 32,
};
let v = {}; // everything derived from state

// ------------------------------------------------------------- small helpers

function fmt(sec) {
  if (sec < 0.95) return `${sec < 0.01 && sec > 0 ? '<0.01' : Number(sec.toFixed(2))} s`;
  if (sec < 9.95) return `${sec.toFixed(1)} s`;
  const s = Math.round(sec);
  if (s < 60) return `${s} s`;
  const h = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(mm).padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
}
const mins = (sec) => { const x = sec / 60; return x < 99.95 ? x.toFixed(1) : Math.round(x).toLocaleString('en'); };
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
/** The end of a path or test id is the part people recognize. */
function shortName(u, max = 60) {
  let s = u.name;
  if (s.includes('::')) s = s.slice(s.lastIndexOf('::') + 2);
  else if (/\s[>›]\s/.test(s)) s = s.split(/\s[>›]\s/).pop();
  else if (!/\s/.test(s)) s = s.slice(s.replace(/\/+$/, '').lastIndexOf('/') + 1);
  s = s || u.name;
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
const partOf = (u) => (u.parts > 1 ? `, part ${u.part} of ${u.parts}` : '');
const el = (tag, attrs = {}, text) => {
  const n = document.createElementNS(NS, tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  if (text != null) n.textContent = text;
  return n;
};
/** Fill a node with text and elements. Strings always become text nodes, never markup. */
const fill = (node, ...bits) => node.replaceChildren(...bits.filter((b) => b != null));
/** Let long identifiers wrap after _ / and . instead of mid-word. */
const breakable = (t) => t.split(/(?<=[_/.](?=\D))/).flatMap((s, i) => (i ? [document.createElement('wbr'), s] : [s]));
const strong = (t) => { const s = document.createElement('strong'); s.textContent = t; return s; };

// ------------------------------------------------------------------- derive

const startup = () => state.secs[state.boot];
const unitsNow = () => buildUnits(state.tests, state.mode, state.cuts[state.mode]);

function derive() {
  v.units = unitsNow();
  v.long = longest(v.units);
  v.boot = startup();
  v.sweep = sweep(v.units, v.boot);
  const need = Math.min(MACHINE_LIMIT, 2 * (v.sweep.last || MACHINE_LIMIT));
  state.span = clamp(Math.max(state.span, Math.ceil(need / 8) * 8), 24, MACHINE_LIMIT);
  if (!dragging) {
    const whole = buildUnits(state.tests, 'file');
    v.refWall = pack(whole, 4, Math.max(state.secs.cold, state.secs.cached)).wall;
  }
  repack();
}
function repack() {
  state.m = clamp(Math.round(state.m) || 1, 1, state.span);
  v.pack = pack(v.units, state.m, v.boot);
  v.domain = Math.max(v.refWall, v.pack.wall, v.sweep.floor) * 1.02;
}

// -------------------------------------------------------------- packing chart

const gantt = $('gantt');
const yard = $('yard');
const TOP = 62;
const LEFT = 26;
const layers = {};
for (const [name, tag, cls] of [['grid', 'path', 'grid'], ['ticks', 'g'], ['boot', 'path', 'boot'], ['work', 'path', 'work'], ['long', 'path', 'long'], ['nums', 'g'], ['name', 'text', 'name'], ['hot', 'path', 'hot'], ['floor', 'path', 'floor'], ['finish', 'path', 'finish'], ['flags', 'g']]) {
  gantt.append(layers[name] = el(tag, cls ? { class: cls } : {}));
}
let W = 800;
const narrow = () => W < 560;
const spanHeight = (m) => (narrow() ? 80 : 112) * m ** 0.42;
/** Lane heights shrink as lanes are added, except the first, which carries the longest piece and its name. */
function lanesOf(m) {
  const pitch = spanHeight(m) / m;
  const first = Math.max(32, pitch);
  return { pitch, first, y: (i) => (i ? first + (i - 1) * pitch : 0), h: (i) => (i ? pitch : first), total: first + (m - 1) * pitch };
}
const xOf = (sec) => LEFT + (sec / v.domain) * (W - LEFT - 6);

let boxes = new Map(); // key -> [x, y, w, h] as drawn right now
let goal = new Map();
let raf = 0;

const measure = document.createElement('canvas').getContext('2d');
function textWidth(s, font) { measure.font = `${font} "Barlow Semi Condensed", "Arial Narrow", sans-serif`; return measure.measureText(s).width; }

function layoutGantt(animate) {
  const L = lanesOf(state.m);
  v.lanesGeom = L;
  goal = new Map();
  const gap = L.pitch > 14 ? 3 : L.pitch > 8 ? 2 : 1;
  v.pack.lanes.forEach((lane, i) => {
    const y = TOP + L.y(i);
    const h = Math.max(1.5, L.h(i) - gap);
    if (v.boot > 0) goal.set(`s${i}`, [LEFT, y, xOf(v.boot) - LEFT, h]);
    for (const b of lane.units) goal.set(b.unit.key, [xOf(b.start), y, xOf(b.end) - xOf(b.start), h]);
  });
  goal.set('|floor', [xOf(v.sweep.floor), 0, 0, 0]);
  goal.set('|finish', [xOf(v.pack.wall), 0, 0, 0]);
  goal.set('|bottom', [0, TOP + L.total, 0, 0]);
  cancelAnimationFrame(raf);
  if (!animate || reduced.matches || goal.size > 2500 || !boxes.size) { boxes = goal; paintGantt(true); return; }
  const from = boxes;
  const t0 = performance.now();
  const step = (now) => {
    const t = clamp((now - t0) / 260, 0, 1);
    const e = 1 - (1 - t) ** 3;
    boxes = new Map();
    for (const [k, g] of goal) {
      const f = from.get(k) || (k[0] === 's' ? [g[0], from.get('|bottom')[1], g[2], 0] : g);
      boxes.set(k, t === 1 ? g : [f[0] + (g[0] - f[0]) * e, f[1] + (g[1] - f[1]) * e, f[2] + (g[2] - f[2]) * e, f[3] + (g[3] - f[3]) * e]);
    }
    paintGantt(t === 1);
    if (t < 1) raf = requestAnimationFrame(step);
  };
  raf = requestAnimationFrame(step);
}

const r1 = (n) => Math.round(n * 10) / 10;
const rect = ([x, y, w, h]) => `M${r1(x)} ${r1(y)}h${r1(w)}v${r1(h)}h${r1(-w)}z`;

/** Pieces under 4 px wide merge into one block, so dense suites stay legible and cheap to draw. */
function paintGantt(done) {
  const bottom = boxes.get('|bottom')[1];
  let boot = '';
  let work = '';
  for (let i = 0; i < state.m; i++) {
    const s = boxes.get(`s${i}`);
    if (s) boot += rect(s);
  }
  for (const lane of v.pack.lanes) {
    let run = null;
    for (const { unit } of lane.units) {
      if (unit === v.long) continue;
      const b = boxes.get(unit.key);
      if (b[2] >= 4) { if (run) work += rect(run); run = null; work += rect(b); continue; }
      if (run && Math.abs(run[1] - b[1]) < 0.5) run[2] = b[0] + b[2] - run[0];
      else { if (run) work += rect(run); run = [...b]; }
      if (run[2] >= 4) { work += rect(run); run = null; }
    }
    if (run && run[2] > 0.3) work += rect(run);
  }
  layers.boot.setAttribute('d', boot);
  layers.work.setAttribute('d', work);
  const lb = boxes.get(v.long.key);
  layers.long.setAttribute('d', rect(lb));
  layers.name.setAttribute('x', r1(lb[0] + 8));
  layers.name.setAttribute('y', r1(lb[1] + lb[3] / 2 + 5.5));
  const fx = r1(boxes.get('|floor')[0]);
  const wx = r1(boxes.get('|finish')[0]);
  layers.floor.setAttribute('d', `M${fx} 24V${bottom}`);
  layers.finish.setAttribute('d', `M${wx} 24V${bottom}`);
  $('edge').style.top = `${bottom - 6}px`;
  $('boot-grip').style.top = `${bottom + 8}px`;
  const height = bottom + 48;
  gantt.setAttribute('viewBox', `0 0 ${W} ${height}`);
  gantt.style.height = `${height}px`;
  if (done) paintLabels(bottom);
}

function niceStep(span, count) {
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 36000, 86400, 432000];
  return steps.find((s) => span / s <= count) || span;
}

function paintLabels(bottom) {
  const flagText = [];
  const floor = v.sweep.floor;
  const atFloor = v.pack.wall <= floor + 1e-6;
  const fx = xOf(floor);
  const wx = xOf(v.pack.wall);
  if (atFloor) flagText.push(['k', wx, `Finish ${fmt(v.pack.wall)}, on the floor`]);
  else flagText.push(['b', fx, `Floor ${fmt(floor)}`], ['k', wx, `Finish ${fmt(v.pack.wall)}`]);
  const placed = flagText.map(([c, x, t]) => { const w = textWidth(t, '700 15px') + 14; return { c, t, w, x: clamp(x - (c === 'b' ? w - 1.5 : w / 2), LEFT, W - w) }; });
  if (placed.length === 2 && placed[0].x + placed[0].w > placed[1].x - 4) {
    placed[1].x = Math.min(W - placed[1].w, wx - 2.5 > placed[0].x + placed[0].w + 4 ? wx - 2.5 : Math.max(placed[0].x + placed[0].w + 4, wx - 2.5));
    placed[0].x = Math.min(placed[0].x, placed[1].x - placed[0].w - 4);
  }
  layers.flags.replaceChildren(...placed.flatMap((p) => [
    el('rect', { class: `flag-${p.c}`, x: r1(p.x), y: 0, width: r1(p.w), height: 24 }),
    el('text', { class: 'flag', x: r1(p.x + 7), y: 17 }, p.t),
  ]));
  const step = niceStep(v.domain, narrow() ? 5 : 10);
  let grid = '';
  const ticks = [];
  for (let s = 0; s <= v.domain; s += step) {
    const x = r1(xOf(s));
    grid += `M${x} 24V${bottom}`;
    const t = s ? fmt(s) : '0';
    const w = textWidth(t, '500 14px') / 2 + 5;
    if (x + w < W && placed.every((p) => x + w < p.x || x - w > p.x + p.w)) ticks.push(el('text', { class: 'tick', x, y: 17, 'text-anchor': 'middle' }, t));
  }
  layers.grid.setAttribute('d', grid);
  layers.ticks.replaceChildren(...ticks);
  const L = v.lanesGeom;
  const every = L.pitch >= 13 ? 1 : L.pitch >= 7 ? 5 : 10;
  layers.nums.replaceChildren(...v.pack.lanes.flatMap((_, i) => (i === 0 || (i + 1) % every === 0
    ? [el('text', { class: 'num', x: LEFT - 6, y: r1(TOP + L.y(i) + L.h(i) / 2 + 3.5) }, i + 1)] : [])));

  // Name on the bar: the fullest version that fits.
  const room = xOf(v.boot + v.long.sec) - xOf(v.boot) - 14;
  const u = v.long;
  const base = shortName(u, 300);
  const time = fmt(u.sec);
  const options = [`${u.name}${partOf(u)}  ${time}`, `${base}${partOf(u)}  ${time}`, `${base}${partOf(u)}`, base];
  let label = options.find((t) => textWidth(t, '700 16px') <= room) || '';
  if (!label) { for (let n = base.length - 1; n >= 5; n--) { const t = `${base.slice(0, n)}…`; if (textWidth(t, '700 16px') <= room) { label = t; break; } } }
  layers.name.textContent = label;

  const btn = $('split');
  const next = splitLongest(state.tests, state.mode, state.cuts[state.mode]);
  btn.hidden = !next;
  btn.textContent = `Split this ${pieceWord(u)} in ${(state.mode === 'file' && u.count > 1 ? u.parts : u.testParts) + 1}`;
  btn.style.top = '28px';
  const bw = btn.offsetWidth;
  btn.style.left = `${clamp(xOf(v.boot), LEFT, W - bw)}px`;
  const grip = $('boot-grip');
  grip.firstElementChild.textContent = `Startup ${fmt(v.boot)}`;
  const gripMax = narrow() ? W - grip.offsetWidth - $('edge').firstElementChild.offsetWidth - 6 : W - 420;
  grip.style.left = `${clamp(xOf(v.boot) - grip.offsetWidth / 2, 0, Math.max(0, gripMax))}px`;
}
/** A file unit holding one piece can only shrink by cutting the test inside it. */
const pieceWord = (u) => (state.mode === 'file' && u.count > 1 ? 'file' : 'test');

// ------------------------------------------------------------- column charts

function columns(box, height, valueOf, stack, opts) {
  const svg = box.querySelector('svg');
  const w = box.clientWidth;
  const n = state.span;
  const L = 34;
  const B = height - 24;
  const T = 26;
  const col = (w - L - 4) / n;
  const top = Math.max(...Array.from({ length: n }, (_, i) => valueOf(i + 1))) || 1;
  const y = (s) => B - (s / top) * (B - T);
  const gap = col > 6 ? 2 : col > 3 ? 1 : 0;
  const parts = { boot: '', long: '', work: '' };
  let line = '';
  for (let m = 1; m <= n; m++) {
    let at = 0;
    const x = L + (m - 1) * col;
    for (const [k, sec] of stack(m)) {
      if (sec > 0) parts[k] += `M${r1(x)} ${r1(y(at))}V${r1(y(at + sec))}H${r1(x + col - gap)}V${r1(y(at))}z`;
      at += sec;
    }
    line += `${m === 1 ? 'M' : 'L'}${r1(x)} ${r1(y(at))}H${r1(x + col)}`;
  }
  const kids = [];
  const step = niceStep(top, 4);
  for (let s = step; s <= top; s += step) kids.push(el('path', { class: 'grid', d: `M${L} ${r1(y(s))}H${w}` }), el('text', { class: 'tick', x: L - 6, y: r1(y(s) + 5), 'text-anchor': 'end' }, `${Number((s / 60).toFixed(1))}`));
  kids.push(el('text', { class: 'tick', x: 0, y: 13 }, 'minutes'));
  for (const k in parts) kids.push(el('path', { class: k, d: parts[k] }));
  if (opts.line) kids.push(el('path', { class: 'line', d: line }));
  kids.push(el('path', { class: 'base', d: `M${L} ${B}H${r1(L + n * col)}` }));
  const xs = n <= 32 ? 8 : n <= 80 ? 16 : n <= 128 ? 32 : 64;
  for (let m = 1; m <= n; m = m === 1 ? xs : m + xs) kids.push(el('text', { class: 'tick', x: r1(L + (m - 0.5) * col), y: B + 18, 'text-anchor': 'middle' }, m));
  const nowX = r1(L + (state.m - 0.5) * col);
  const nowY = r1(y(valueOf(state.m)));
  kids.push(el('path', { class: 'now', d: `M${nowX} ${B}V${nowY}` }));
  kids.push(el('circle', { class: 'knob', cx: nowX, cy: nowY, r: opts.line ? 9 : 5 }));
  const t = opts.label;
  const tw = textWidth(t, '700 17px');
  const right = nowX + 16 + tw < w;
  kids.push(el('text', { class: 'val', x: right ? nowX + 14 : nowX - 14, y: Math.max(16, nowY - 9), 'text-anchor': right ? 'start' : 'end' }, t));
  svg.setAttribute('viewBox', `0 0 ${w} ${height}`);
  svg.style.height = `${height}px`;
  svg.replaceChildren(...kids);
  box.toMachines = (px) => clamp(Math.ceil((px - L) / col), 1, n);
}

function paintCurves() {
  const work = totalSec(v.units);
  columns($('curve'), 236, (m) => v.sweep.walls[m - 1], (m) => [['boot', v.boot], ['long', v.long.sec], ['work', Math.max(0, v.sweep.walls[m - 1] - v.sweep.floor)]],
    { line: true, label: `${state.m}: ${fmt(v.pack.wall)}` });
  columns($('bill'), 176, (m) => m * v.boot + work, (m) => [['boot', m * v.boot], ['work', work]],
    { label: `${state.m}: ${mins(v.pack.machineSec)} min` });
  $('bill-note').textContent = `The tests take ${mins(work)} minutes however they are shared out. Each machine adds another ${fmt(v.boot)} of startup. Machine minutes add up the time of every machine, which is what a cloud service charges for.`;
}

// --------------------------------------------------------------------- words

function verdict() {
  const { near, last, floor } = v.sweep;
  const m = state.m;
  const name = strong(shortName(v.long) + partOf(v.long));
  const only = v.units.length === 1;
  if (only) return m === 1 ? ['There is one piece of work here, ', name, ', so one machine is all it can use.'] : ['There is one piece of work here, ', name, `. The other ${plural(m - 1, 'machine')} started up and did nothing.`];
  if (last === null && (near === null || m < near)) return ['More machines still help. This suite keeps gaining past ', `${near ?? MACHINE_LIMIT} machines.`, ' The slowest piece, ', name, `, takes ${fmt(v.long.sec)}, so the floor is ${fmt(floor)}.`];
  if (last !== null && m > last) {
    const extra = m - last;
    return [extra === 1 ? `Machine ${m} saves nothing. ` : `Machines ${last + 1} ${extra === 2 ? 'and' : 'to'} ${m} save nothing. `, name, ` takes ${fmt(v.long.sec)} and stays on one machine, so nothing finishes before ${fmt(floor)}. ${extra === 1 ? 'The extra machine still costs' : 'The extra machines still cost'} ${fmt(extra * v.boot)} of startup.`];
  }
  if (m === last) return [`Machine ${m} is the last one that helps. `, name, ` takes ${fmt(v.long.sec)} and stays on one machine, so no number of machines finishes before ${fmt(floor)}.`];
  if (near !== null && m >= near) return ['Almost at the floor. ', last === null ? 'More machines' : plural(last - m, 'more machine'), ` would save only ${fmt(v.pack.wall - floor)} before everyone is waiting for `, name, '.'];
  return [`More machines still help. That ends at machine ${last}, when all the others are waiting for `, name, `, which takes ${fmt(v.long.sec)}.`];
}

function paintWords() {
  $('count').textContent = state.m;
  const one = state.m === 1;
  $('say-verb').textContent = one ? 'machine' : 'machines';
  $('say-finish').textContent = one ? 'finishes in' : 'finish in';
  $('say-use').textContent = one ? 'and uses' : 'and use';
  $('wall').textContent = fmt(v.pack.wall);
  $('cost').textContent = mins(v.pack.machineSec);
  fill($('verdict'), ...verdict());
  $('less').disabled = state.m <= 1;
  $('more').disabled = state.m >= state.span;
  $('key-long').textContent = `longest ${state.mode}`;
  if (document.activeElement !== $('secs')) $('secs').value = Math.round(v.boot);
  for (const id of ['edge', 'curve']) {
    $(id).setAttribute('aria-valuemax', state.span);
    $(id).setAttribute('aria-valuenow', state.m);
    $(id).setAttribute('aria-valuetext', `${plural(state.m, 'machine')}, finishes in ${fmt(v.pack.wall)}`);
  }
  $('boot-grip').setAttribute('aria-valuenow', Math.round(v.boot));
  $('boot-grip').setAttribute('aria-valuetext', fmt(v.boot));
  $('gantt-desc').textContent = `${plural(v.units.length, state.mode)} packed onto ${plural(state.m, 'machine')}. The longest is ${v.long.name}${partOf(v.long)}, ${fmt(v.long.sec)}. Finish ${fmt(v.pack.wall)}, floor ${fmt(v.sweep.floor)}.`;
  const h = state.history.filter((x) => x.mode === state.mode).length;
  $('undo-row').hidden = !h;
  $('undo-text').textContent = `${plural(h, 'split')} made. The work is the same, in smaller pieces.`;
  $('rounding').textContent = `This run would be billed as ${plural(v.pack.billedMin, 'minute')} for ${mins(v.pack.machineSec)} minutes of use.`;
  const best = lowerBound(v.units, state.m, v.boot);
  const over = (v.pack.wall / best - 1) * 100;
  $('gap').textContent = over < 0.05 ? `The packing on screen is as good as any packing can be.` : `The packing on screen is at most ${over < 1 ? over.toFixed(1) : Math.round(over)}% slower than the best possible one.`;
  if ($('lanes').open) paintLaneTable();
  clearTimeout(paintWords.t);
  paintWords.t = setTimeout(() => { $('live').textContent = `${plural(state.m, 'machine')}, ${fmt(v.pack.wall)}. ${$('verdict').textContent}`; }, 700);
}

function paintLaneTable() {
  $('lanes-body').replaceChildren(...v.pack.lanes.map((l, i) => {
    const tr = document.createElement('tr');
    const top = l.units[0]?.unit;
    for (const t of [i + 1, fmt(l.end), l.units.length, top ? `${top.name}${partOf(top)}, ${fmt(top.sec)}` : 'nothing, only startup']) tr.insertCell().textContent = t;
    return tr;
  }));
}

function paintMoves() {
  const now = v.pack;
  const { m, mode } = state;
  const other = state.boot === 'cold' ? 'cached' : 'cold';
  const dbl = Math.min(MACHINE_LIMIT, m * 2);
  const cuts = splitLongest(state.tests, mode, state.cuts[mode]);
  const u = v.long;
  const flip = mode === 'file' ? 'test' : 'file';
  const moves = [
    [m >= MACHINE_LIMIT ? 'Already at 256 machines' : `Double to ${dbl} machines`, dbl > m && (() => pack(v.units, dbl, v.boot)), () => { state.span = Math.max(state.span, Math.ceil(dbl / 8) * 8); state.m = dbl; }],
    [other === 'cached' ? 'Start from the cache' : 'Go back to a full startup', () => pack(v.units, m, state.secs[other]), () => { state.boot = other; }],
    [`Split ${shortName(u, 40)}${partOf(u)}`, cuts && (() => pack(buildUnits(state.tests, mode, cuts), m, v.boot)), doSplit],
    [`Share out by ${flip} instead`, () => pack(buildUnits(state.tests, flip, state.cuts[flip]), m, v.boot), () => { state.mode = flip; }],
  ];
  const rows = $('moves').children;
  moves.forEach(([label, calc, apply], i) => {
    let li = rows[i];
    if (!li) {
      li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      const g = document.createElement('div');
      g.className = 'gain';
      g.append(document.createElement('i'), document.createElement('span'));
      li.append(b, g);
      $('moves').append(li);
      b.addEventListener('click', () => { li.apply(); update(); });
    }
    li.apply = apply;
    const [btn, gain] = li.children;
    btn.textContent = label;
    btn.disabled = !calc;
    const [bar, text] = gain.children;
    if (!calc) { bar.className = 'none'; text.textContent = 'Nothing left to do here'; return; }
    const p = calc();
    const saved = now.wall - p.wall;
    const cost = p.machineSec - now.machineSec;
    const same = Math.abs(saved) < 0.05;
    bar.className = same ? 'none' : saved < 0 ? 'worse' : '';
    bar.style.width = `max(3px, ${r1(clamp(Math.abs(saved) / now.wall, 0, 1) * 50)}%)`;
    const money = Math.abs(cost) < 3 ? 'for the same machine minutes' : `and uses ${mins(Math.abs(cost))} ${cost > 0 ? 'more' : 'fewer'} machine minutes`;
    text.textContent = `${same ? 'saves nothing' : saved > 0 ? `saves ${fmt(saved)}` : `adds ${fmt(-saved)}`} ${money}`;
  });
}

function paintAnswer() {
  const col = ['file', 'test'].map((mode) => {
    const units = buildUnits(state.tests, mode);
    return { u: longest(units), s: sweep(units, v.boot) };
  });
  const count = (n) => (n === null ? `over ${MACHINE_LIMIT}` : n);
  const rows = [
    ['Machines to get within 10% of the floor', (c) => count(c.s.near), 'big'],
    ['Finish time with that many', (c) => (c.s.near ? fmt(c.s.walls[c.s.near - 1]) : 'not reached')],
    ['Floor, the fastest possible finish', (c) => fmt(c.s.floor)],
    ['Held up by', (c) => `${shortName(c.u)}, ${fmt(c.u.sec)}`],
    ['Last machine that helps', (c) => count(c.s.last)],
  ];
  $('answer').replaceChildren(...rows.map(([label, get, cls]) => {
    const tr = document.createElement('tr');
    const th = document.createElement('th');
    th.scope = 'row';
    th.textContent = label;
    tr.append(th);
    for (const c of col) { const td = tr.insertCell(); td.append(...breakable(String(get(c)))); if (cls) td.className = cls; }
    return tr;
  }));
  const [f, t] = col;
  $('answer-h').textContent = state.sample ? 'The answer for the sample suite' : 'The answer for your suite';
  const gain = f.s.floor - t.s.floor;
  $('answer-note').textContent = `With ${fmt(v.boot)} of startup per machine and no splits. ${gain > 0.05 ? `Sharing out by test lowers the floor by ${fmt(gain)}.` : 'Sharing out by test does not lower the floor here.'}`;
  const n = Math.max(1, t.s.near ?? MACHINE_LIMIT);
  const list = Array.from({ length: n }, (_, i) => i + 1);
  $('yaml-note').textContent = `${plural(n, 'shard')}, sharing out by test. ${t.s.near ? 'That is the count from the table above' : 'That is the most one matrix can start'}, for a pytest project that uses pytest-split.`;
  $('yaml').textContent = `jobs:
  test:
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix:
        group: [${list.join(', ').replace(/((?:\d+, ){10})(?=\d)/g, '$1\n          ')}]
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-python@v7
        with:
          python-version: "3.12"
          cache: pip
      - run: pip install -r requirements.txt pytest-split
      - run: >-
          pytest --splits ${n} --group \${{ matrix.group }}
          --splitting-algorithm least_duration`.replace(/ +\n/g, '\n');
}

// ------------------------------------------------------------------- update

/** Full recompute. `light` is for machine-count changes, which leave the sweep untouched. */
function update({ light = false, animate = true } = {}) {
  if (light) repack(); else derive();
  document.querySelector(`[name=mode][value=${state.mode}]`).checked = true;
  document.querySelector(`[name=boot][value=${state.boot}]`).checked = true;
  layers.hot.setAttribute('d', '');
  $('tip').hidden = true;
  paintWords();
  layoutGantt(animate);
  paintCurves();
  paintMoves();
  if (!light) paintAnswer();
}
let queued = 0;
let queuedLight = true;
/** Collapse pointer events to one update per frame. */
function soon(light) {
  queuedLight = queuedLight && light;
  if (queued) return;
  queued = requestAnimationFrame(() => { queued = 0; const l = queuedLight; queuedLight = true; update({ light: l, animate: l }); });
}
function setMachines(m) {
  m = clamp(m, 1, state.span);
  if (m === state.m) return;
  state.m = m;
  soon(true);
}
function doSplit() {
  const next = splitLongest(state.tests, state.mode, state.cuts[state.mode]);
  if (!next) return;
  state.history.push({ mode: state.mode, cuts: state.cuts[state.mode] });
  state.cuts[state.mode] = next;
}

// ------------------------------------------------------------------ controls

$('less').addEventListener('click', () => setMachines(state.m - 1));
$('more').addEventListener('click', () => setMachines(state.m + 1));
$('split').addEventListener('click', () => { doSplit(); update(); });
$('undo').addEventListener('click', () => {
  const i = state.history.findLastIndex((h) => h.mode === state.mode);
  if (i < 0) return;
  const [h] = state.history.splice(i, 1);
  state.cuts[state.mode] = h.cuts;
  update();
  if ($('undo-row').hidden) $('split').focus();
});
$('set').addEventListener('submit', (e) => e.preventDefault());
$('set').addEventListener('change', (e) => {
  if (e.target.name === 'mode') state.mode = e.target.value;
  else if (e.target.name === 'boot') state.boot = e.target.value;
  else return;
  update();
});
$('secs').addEventListener('input', (e) => {
  if (e.target.value === '') return;
  const n = Number(e.target.value);
  if (!Number.isFinite(n)) return;
  state.secs[state.boot] = clamp(n, 0, 900);
  update();
});
$('secs').addEventListener('blur', (e) => { e.target.value = Math.round(startup()); });

let dragging = null;
function draggable(node, onStart, onMove) {
  node.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    node.setPointerCapture(e.pointerId);
    dragging = node;
    node.focus({ preventScroll: true, focusVisible: false });
    onStart?.(e);
  });
  node.addEventListener('pointermove', (e) => { if (dragging === node) onMove(e); });
  const stop = () => { if (dragging === node) { dragging = null; soon(false); } };
  node.addEventListener('pointerup', stop);
  node.addEventListener('pointercancel', stop);
}

let grab = 0;
let lastY = 0;
/** Keep pulling past the bottom of the window: scroll while the pointer rests near an edge of it. */
function autoScroll() {
  if (dragging !== $('edge')) return;
  const d = lastY > innerHeight - 36 ? 4 : lastY < 36 ? -4 : 0;
  if (d) { scrollBy(0, d); pull(); }
  requestAnimationFrame(autoScroll);
}
draggable($('edge'), (e) => {
  lastY = e.clientY;
  grab = e.clientY - gantt.getBoundingClientRect().top - TOP - v.lanesGeom.total;
  requestAnimationFrame(autoScroll);
}, (e) => { lastY = e.clientY; pull(); });
function pull() {
  const y = lastY - gantt.getBoundingClientRect().top - TOP - grab;
  let best = 1;
  for (let m = 2; m <= state.span; m++) if (Math.abs(lanesOf(m).total - y) < Math.abs(lanesOf(best).total - y)) best = m;
  setMachines(best);
}
for (const id of ['curve', 'bill']) {
  const pick = (e) => setMachines($(id).toMachines(e.clientX - $(id).getBoundingClientRect().left));
  // A finger that lands here to scroll the page must not change anything: touch acts on a tap or a sideways drag.
  draggable($(id), (e) => { if (e.pointerType !== 'touch') pick(e); }, pick);
  $(id).addEventListener('click', pick);
}
let bootFrom = [0, 0];
draggable($('boot-grip'), (e) => { bootFrom = [e.clientX, startup()]; }, (e) => {
  const per = v.domain / (W - LEFT - 6);
  state.secs[state.boot] = clamp(Math.round(bootFrom[1] + (e.clientX - bootFrom[0]) * per), 0, 900);
  soon(false);
});

function keys(node, get, set, big, max) {
  node.addEventListener('keydown', (e) => {
    const d = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1, PageUp: big, PageDown: -big }[e.key];
    if (d) set(get() + d);
    else if (e.key === 'Home') set(0);
    else if (e.key === 'End') set(max());
    else return;
    e.preventDefault();
  });
}
keys($('edge'), () => state.m, setMachines, 4, () => state.span);
keys($('curve'), () => state.m, setMachines, 4, () => state.span);
keys($('boot-grip'), startup, (n) => { state.secs[state.boot] = clamp(Math.round(n), 0, 900); update({ animate: false }); }, 15, () => 900);

// Names on hover or tap.
function showTip(e) {
  if (dragging) return;
  const box = gantt.getBoundingClientRect();
  const x = e.clientX - box.left;
  const y = e.clientY - box.top - TOP;
  const L = v.lanesGeom;
  const i = y < 0 || y >= L.total ? -1 : y < L.first ? 0 : 1 + Math.floor((y - L.first) / L.pitch);
  const lane = v.pack.lanes[i];
  const sec = ((x - LEFT) / (W - LEFT - 6)) * v.domain;
  const tip = $('tip');
  if (!lane || sec < 0) { tip.hidden = true; layers.hot.setAttribute('d', ''); return; }
  const title = document.createElement('b');
  let rest;
  const hit = lane.units.find((b) => sec >= b.start && sec < b.end);
  if (hit) {
    title.textContent = `${hit.unit.name}${partOf(hit.unit)}`;
    rest = `${fmt(hit.unit.sec)} on machine ${i + 1}${state.mode === 'file' ? `, ${plural(hit.unit.count, 'test')}` : ''}`;
    layers.hot.setAttribute('d', rect(goal.get(hit.unit.key)));
  } else {
    title.textContent = `Machine ${i + 1}`;
    rest = sec < v.boot ? `starting up for ${fmt(v.boot)}` : `finished at ${fmt(lane.end)}, ${plural(lane.units.length, 'piece')}`;
    layers.hot.setAttribute('d', '');
  }
  fill(tip, title, rest);
  tip.hidden = false;
  tip.style.left = `${clamp(x + 14, 0, Math.max(0, W - tip.offsetWidth))}px`;
  tip.style.top = `${y + TOP + 18}px`;
}
gantt.addEventListener('pointermove', showTip);
gantt.addEventListener('pointerdown', showTip);
gantt.addEventListener('pointerleave', () => { $('tip').hidden = true; layers.hot.setAttribute('d', ''); });
$('lanes').addEventListener('toggle', () => { if ($('lanes').open) paintLaneTable(); });

// --------------------------------------------------------------- own timings

function loadSuite(tests, sample) {
  Object.assign(state, { tests, sample, cuts: { file: noCuts(), test: noCuts() }, history: [], span: 24, m: 4 });
  boxes = new Map();
  update({ animate: false });
  $('reset').hidden = sample;
  $('sample-note').hidden = !sample;
}
function read(text, from) {
  const out = $('read');
  const r = parseTimings(text);
  out.classList.toggle('bad', !!r.error);
  if (r.error) { out.textContent = r.error; return; }
  loadSuite(r.tests, false);
  const back = document.createElement('a');
  back.href = '#yard';
  back.textContent = 'See it packed';
  back.addEventListener('click', (e) => { e.preventDefault(); document.querySelector('.board').scrollIntoView({ behavior: reduced.matches ? 'auto' : 'smooth' }); $('edge').focus({ preventScroll: true }); });
  fill(out, `Read ${plural(r.tests.length, 'test')} from ${from} (${r.format}), ${mins(totalSec(r.tests))} minutes in total. ${r.warnings.join(' ')} `, back);
}
async function readFile(file) {
  if (!file) return;
  const out = $('read');
  if (file.size > MAX_BYTES) { out.classList.add('bad'); out.textContent = 'That file is over 30 MB. Try a single JUnit report.'; return; }
  try { read(await file.text(), file.name); } catch { out.classList.add('bad'); out.textContent = 'That file could not be read.'; }
}
$('use').addEventListener('click', () => read($('paste').value, 'the box'));
$('file').addEventListener('change', (e) => { readFile(e.target.files[0]); e.target.value = ''; });
$('reset').addEventListener('click', () => { loadSuite(sampleSuite(), true); $('read').textContent = ''; $('paste').value = ''; $('paste').focus(); });
const own = document.querySelector('.own');
// A file dropped anywhere on the page is read here instead of replacing the page.
addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); own.classList.add('drag'); } });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) own.classList.remove('drag'); });
addEventListener('drop', (e) => { if (e.dataTransfer?.files.length) { e.preventDefault(); own.classList.remove('drag'); readFile(e.dataTransfer.files[0]); own.scrollIntoView({ block: 'nearest' }); } });

$('copy').addEventListener('click', async () => {
  const b = $('copy');
  try { await navigator.clipboard.writeText($('yaml').textContent); b.textContent = 'Copied'; } catch { getSelection().selectAllChildren($('yaml')); b.textContent = 'Selected, now copy it'; }
  setTimeout(() => { b.textContent = 'Copy the workflow'; }, 2000);
});

// --------------------------------------------------------------------- start

new ResizeObserver(() => {
  const w = yard.clientWidth;
  if (w === W && boxes.size) return;
  W = w;
  boxes = new Map();
  update({ animate: false });
}).observe(yard);
document.fonts?.ready.then(() => { W = yard.clientWidth; update({ animate: false }); });
