import * as M from './model.js';
import { NAMES } from './names.js';

const $ = (id) => document.getElementById(id);
const CALLS = 8;
const WORDS = ['none', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const word = (n) => WORDS[n] ?? String(n);
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const dollars = (v) => { const a = Math.round(Math.abs(v)); return `${v < 0 && a ? '−' : ''}$${a.toLocaleString('en-US')}`; };
const short = (v) => { // axis labels
  const a = Math.abs(v), big = a >= 1e6;
  if (a < 1e5) return dollars(v);
  return `${v < 0 ? '−' : ''}$${(a / (big ? 1e6 : 1e3)).toLocaleString('en-US', { maximumFractionDigits: 1 })}${big ? 'M' : 'k'}`;
};
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const narrow = matchMedia('(max-width: 620px)');

let seed, leavers, accounts, cells, picks, revealed, looking, scoreRank, ruleRank, scoreCurve, line, used;
let weights = null;
const digests = {};

// ---- background work: fit the score, then try it on other walls ----
let ready;
const weightsReady = new Promise((r) => { ready = r; });
function receive(data) {
  if (data.weights) { weights = data.weights; ready(); }
  if (data.digest) { digests[data.digest.leavers] = data.digest; if (revealed) { drawPay(); drawMany(); } }
}
function work(order) {
  const slow = () => { // no module workers: same work on this thread, in small pieces
    if (!weights) receive({ weights: M.trainScore() });
    let walls = [], todo = [...order];
    const step = () => {
      walls.push(...M.otherWalls(weights, todo[0], walls.length, walls.length + 25));
      if (walls.length === 2000) { receive({ digest: M.digest(walls, todo.shift()) }); walls = []; }
      if (todo.length) setTimeout(step, 8);
    };
    setTimeout(step, 8);
  };
  try {
    const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    w.onmessage = (e) => receive(e.data);
    w.onerror = () => { w.terminate(); slow(); };
    w.postMessage({ order });
  } catch { slow(); }
}

// ---- drawings ----
const at = (w, width = 100) => 1.5 + (w / (M.WEEKS - 1)) * (width - 3);
const f1 = (n) => n.toFixed(1);
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];
function paths(a, box) {
  const top = Math.max(...a.usage) || 1, usual = Math.max(0.3, median(a.reply));
  const usage = a.usage.map((u, w) => `${f1(at(w))} ${f1(box.u1 - (u / top) * (box.u1 - box.u0))}`).join('L');
  return {
    usage: 'M' + usage, area: `M${f1(at(0))} ${box.u1}L${usage}L${f1(at(M.WEEKS - 1))} ${box.u1}Z`,
    ground: `M0 ${box.u1}H100`,
    tickets: a.tickets.map((t, w) => Array.from({ length: Math.min(t, box.maxT) }, (_, k) => `M${f1(at(w))} ${f1(box.t + k * box.tStep)}h0`).join('')).join(''),
    reply: a.reply.map((d, w) => `M${f1(at(w))} ${box.r0}v${f1(Math.min(1, d / usual / 5) * (box.r1 - box.r0))}`).join(''),
  };
}
const CELL = { u0: 2, u1: 34, t: 39, tStep: 4, maxT: 2, r0: 47, r1: 66 };
function ringPath(k) { // a loose hand-drawn loop that overshoots its start, seeded so it does not change
  const r = M.rng(k * 977 + 13), pts = [], from = -2.3 + r() * 0.8, n = 15;
  for (let i = 0; i <= n; i++) {
    const t = from + (i / n) * (Math.PI * 2 + 0.55), drift = 1 - 0.04 * (i / n);
    const sq = (v) => Math.sign(v) * Math.abs(v) ** 0.62; // squarer than an ellipse, to clear the drawing
    pts.push([50 + sq(Math.cos(t)) * (47 + r() * 2.4) * drift, 50 + sq(Math.sin(t)) * (46 + r() * 2.6) * drift]);
  }
  let d = `M${f1(pts[0][0])} ${f1(pts[0][1])}`;
  for (let i = 1; i < pts.length - 1; i++) d += `Q${f1(pts[i][0])} ${f1(pts[i][1])} ${f1((pts[i][0] + pts[i + 1][0]) / 2)} ${f1((pts[i][1] + pts[i + 1][1]) / 2)}`;
  return d;
}
const marks = (hits, total, colour) => `<svg style="--n:${total}" viewBox="0 0 ${total * 20} 18" aria-hidden="true">${Array.from({ length: total }, (_, i) =>
  `<circle cx="${i * 20 + 9}" cy="9" r="${i < hits ? 7 : 5.5}" fill="${i < hits ? colour : 'none'}" stroke="${colour}" stroke-width="1.5"/>`).join('')}</svg>`;

function describe(a) {
  const s = M.summary(a), ch = Math.round(M.usageChange(a) * 100);
  const usage = Math.abs(ch) < 5 ? 'usage level' : `usage ${ch < 0 ? 'down' : 'up'} ${Math.abs(ch)}%`;
  return `${usage}, replies in ${s.replyNow.toFixed(1)} days, was ${s.replyBefore.toFixed(1)}, ${s.ticketsNow} ${s.ticketsNow === 1 ? 'ticket' : 'tickets'} in eight weeks`;
}
const STORY = {
  steady: () => 'Nothing was going on.',
  onboarding: () => 'It was new and settling down after a busy start.',
  seasonal: () => 'The fall in usage was a seasonal dip.',
  fading: () => 'It was slowly losing interest.',
  external: () => 'It was lost for an outside reason that this data cannot show.',
};

// ---- the wall ----
function build() {
  const r = M.rng(M.streamSeed('names', seed)), names = [...NAMES];
  for (let i = names.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [names[i], names[j]] = [names[j], names[i]]; }
  accounts = M.visibleWall(seed, leavers).map((a, i) => ({ ...a, name: names[i] }));
  picks = new Set(); revealed = false; line = CALLS;
  $('wall').replaceChildren(); $('wall').classList.remove('revealed');
  cells = accounts.map((a, i) => {
    const b = document.createElement('button'), p = paths(a, CELL);
    b.type = 'button'; b.className = 'cell'; b.tabIndex = i ? -1 : 0; b.dataset.i = i;
    b.innerHTML = `<span></span><svg class="plot" viewBox="0 0 100 66" preserveAspectRatio="none" aria-hidden="true"><path class="area" d="${p.area}"/><path class="ground" d="${p.ground}"/><path class="usage" d="${p.usage}"/><path class="tickets" d="${p.tickets}"/><path class="reply" d="${p.reply}"/></svg>`;
    b.firstChild.textContent = a.name;
    $('wall').append(b);
    return b;
  });
  for (const id of ['tally', 'who', 'pay', 'many', 'linelab', 'lineout', 'knob']) $(id).hidden = true;
  $('line').replaceChildren(); $('count').hidden = $('show').hidden = $('keys').hidden = false;
  $('show').textContent = 'Show who left';
  $('title').textContent = `${cap(word(leavers))} of these 60 customers are about to leave`;
  document.title = $('title').textContent;
  $('intro').textContent = `Mark the ones you would call this week. You have time for ${word(CALLS)} calls.`;
  $('wallno').textContent = `Random set ${seed}`;
  $('leaving').value = leavers;
  history.replaceState(null, '', `?wall=${seed}&leaving=${leavers}`);
  cells.forEach((_, i) => label(i)); look(0); count(); $('detail').classList.remove('away');
}
function label(i) {
  const a = accounts[i], b = cells[i];
  if (!revealed) { b.setAttribute('aria-pressed', picks.has(i)); b.setAttribute('aria-label', `${a.name}. ${cap(describe(a))}.`); return; }
  b.removeAttribute('aria-pressed');
  b.setAttribute('aria-label', `${scoreRank.order.indexOf(i) + 1}. ${a.name}. ${a.leaves ? 'Left' : 'Renewed'}.${picks.has(i) ? ' You called.' : ''} ${cap(describe(a))}.`);
}
function count(note = '') {
  const n = CALLS - picks.size;
  $('count').textContent = note || (n === CALLS ? `${CALLS} calls to make` : n ? `${n} ${n === 1 ? 'call' : 'calls'} left` : 'No calls left');
}
function toggle(i) {
  if (picks.has(i)) { picks.delete(i); cells[i].querySelector('.ring').remove(); }
  else if (picks.size === CALLS) return count('No calls left. Unmark one first.');
  else {
    picks.add(i);
    cells[i].insertAdjacentHTML('beforeend', `<svg class="ring" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true"><path pathLength="1" d="${ringPath(i + seed)}"/></svg>`);
  }
  label(i); count();
}
function look(i) {
  if (looking !== undefined) cells[looking]?.classList.remove('looking');
  looking = i; cells[i].classList.add('looking');
  const a = accounts[i], s = M.summary(a), p1 = paths(a, { u0: 3, u1: 58, t: 4, tStep: 6, maxT: 3, r0: 1, r1: 30 });
  $('dname').textContent = a.name;
  $('dusage').textContent = `${Math.round(s.usageNow)} now, ${Math.round(s.usageBefore)} before`;
  $('dtickets').textContent = `${s.ticketsNow} in the last 8 weeks`;
  $('dreply').textContent = `${s.replyNow.toFixed(1)} now, ${s.replyBefore.toFixed(1)} before`;
  $('tusage').innerHTML = `<path class="area" d="${p1.area}"/><path class="ground" d="M0 58H100"/><path class="usage" d="${p1.usage}"/>`;
  $('ttickets').innerHTML = `<path class="tickets" d="${p1.tickets}"/>`;
  $('treply').innerHTML = `<path class="reply" d="${p1.reply}"/>`;
  $('dstory').textContent = revealed ? `${a.leaves ? 'Left.' : 'Renewed.'} ${STORY[a.state]()} The score gave it a ${Math.round(scoreRank.values[i] * 100)}% chance of leaving.` : '';
}
const cellOf = (e) => { const b = e.target.closest?.('.cell'); return b ? +b.dataset.i : -1; };
$('wall').addEventListener('click', (e) => { const i = cellOf(e); if (i < 0) return; look(i); $('detail').classList.remove('away'); if (!revealed) toggle(i); });
$('wall').addEventListener('pointerover', (e) => { const i = cellOf(e); if (i >= 0 && e.pointerType === 'mouse' && i !== looking) look(i); });
$('wall').addEventListener('focusin', (e) => { const i = cellOf(e); if (i < 0) return; cells.forEach((c, k) => { c.tabIndex = k === i ? 0 : -1; }); look(i); });
$('wall').addEventListener('keydown', (e) => {
  const all = [...$('wall').children], i = all.indexOf(document.activeElement), c = columns();
  const go = { ArrowRight: i + 1, ArrowLeft: i - 1, ArrowDown: i + c, ArrowUp: i - c, Home: 0, End: all.length - 1 }[e.key];
  if (go === undefined || i < 0) return;
  e.preventDefault(); all[go]?.focus();
});
$('dclose').onclick = () => $('detail').classList.add('away');
const columns = () => getComputedStyle($('wall')).gridTemplateColumns.split(' ').length;

// ---- reveal ----
async function reveal() {
  if (revealed) return;
  $('show').disabled = true; if (!weights) count('Working out the score'); await weightsReady; $('show').disabled = false;
  scoreRank = M.rankByScore(accounts, weights, leavers); ruleRank = M.rankByRule(accounts);
  scoreCurve = M.caughtCurve(accounts, scoreRank.order);
  revealed = true; used = picks.size || CALLS; line = used;
  const before = cells.map((c) => c.getBoundingClientRect());
  $('wall').classList.add('revealed');
  $('wall').append(...scoreRank.order.map((i) => cells[i]));
  accounts.forEach((a, i) => { if (a.leaves) cells[i].classList.add('left'); label(i); });
  for (const id of ['tally', 'who', 'pay', 'many', 'linelab', 'lineout', 'knob']) $(id).hidden = false;
  $('count').hidden = $('show').hidden = $('keys').hidden = true;
  if (narrow.matches) $('detail').classList.add('away');
  look(scoreRank.order[0]); cells.forEach((c, k) => { c.tabIndex = k === scoreRank.order[0] ? 0 : -1; });
  verdict(); setLine(line); drawPay(); drawMany();
  $('title').focus({ preventScroll: true });
  scrollTo({ top: 0, behavior: 'instant' });
  if (!calm.matches) cells.forEach((c, i) => {
    const now = c.getBoundingClientRect(), rank = scoreRank.order.indexOf(i);
    // Everyone dims at once, then lights up in rank order as it lands, so the wall fills like a list.
    c.animate([
      { transform: `translate(${before[i].left - now.left}px,${before[i].top - now.top}px)`, opacity: 0.12, easing: 'cubic-bezier(.4,0,.1,1)' },
      { transform: 'none', opacity: 0.12, offset: 0.7 }, { transform: 'none', opacity: 1 },
    ], { duration: 360, delay: rank * 11, fill: 'backwards' });
  });
}
function verdict() {
  const mine = [...picks].filter((i) => accounts[i].leaves).length, picked = picks.size;
  const rule = M.caughtCurve(accounts, ruleRank.order)[used], sc = scoreCurve[used];
  const silent = accounts.filter((a) => a.leaves && a.state === 'external').length;
  $('title').textContent = picked ? `You caught ${word(mine)} of the ${word(leavers)} who left` : `Here are the ${word(leavers)} who left`;
  const quiet = silent ? `${cap(word(silent))} of the ${word(leavers)} left for outside reasons that this data cannot show.` : `None of the ${word(leavers)} left for a hidden outside reason this time, though some signs are too faint to spot.`;
  const wrong = picked - mine;
  $('intro').textContent = `${picked ? (wrong ? `${wrong < picked ? `${cap(word(wrong))} of your ${word(picked)} calls` : picked === 1 ? 'Your one call' : `All ${word(picked)} of your calls`} went to ${wrong === 1 ? 'a customer who was' : 'customers who were'} staying. ` : 'Every call reached someone who was leaving. ') : ''}${quiet} The 60 are now in the order of a combined score, riskiest first, with leavers in white.`;
  const chance = M.randomAtLeast(mine, used, leavers), oneIn = 1 / chance;
  const odds = !mine || chance > 0.995 ? '' : chance > 0.4 ? `Random picks catch ${mine} or more ${Math.round(chance * 100)}% of the time.` : `Random picks catch ${mine} or more about 1 time in ${oneIn < 1e4 ? Math.round(oneIn).toLocaleString('en-US') : 'over 10,000'}.`;
  const luck = (used * leavers) / M.ACCOUNTS;
  const row = (name, hits, colour) => `<span>${name}</span>${marks(hits, used, colour)}<span class="n">${hits} of ${leavers}</span>`;
  $('tally').innerHTML = `${picked ? row('You', mine, 'var(--wax)') : ''}${row('Usage rule', rule, 'var(--pale)')}${row('Combined score', sc, 'var(--pale)')}<span>Random average</span>${marks(0, used, 'var(--rule)')}<span class="n">${luck.toFixed(1)} of ${leavers}</span>`;
  $('odds').textContent = odds;
}

// ---- the alert line ----
function geometry() {
  const kids = [...$('wall').children], c = columns(), W = $('wall').clientWidth;
  const rows = [];
  for (let i = 0; i < kids.length; i += c) rows.push([kids[i].offsetTop, kids[i].offsetTop + kids[i].offsetHeight]);
  const colW = c > 1 ? kids[1].offsetLeft - kids[0].offsetLeft : W;
  return { c, rows, W, colW, gapX: colW - kids[0].offsetWidth, gapY: rows.length > 1 ? rows[1][0] - rows[0][1] : 0 };
}
function setLine(n) {
  line = Math.max(0, Math.min(M.ACCOUNTS, n));
  const { c, rows, W, colW, gapX, gapY } = geometry();
  let row = Math.floor(line / c), k = line % c;
  if (row >= rows.length || (line === M.ACCOUNTS)) { row = rows.length - 1; k = ((line - 1) % c) + 1; }
  const x = Math.max(-4, k * colW - gapX / 2), y0 = rows[row][0] - gapY / 2, y1 = rows[row][1] + gapY / 2;
  const right = Math.min(W + 4, c * colW);
  $('line').innerHTML = `<path d="M-6 ${y1 + 1}L${k ? `${x * 0.5} ${y1 - 1}L${x} ${y1}` : `-5 ${y1}`}L${x + 0.8} ${(y0 + y1) / 2}L${x} ${y0}${k < c ? `L${(x + right) / 2} ${y0 + 1.2}L${right} ${y0 - 0.6}` : ''}"/>`;
  $('knob').style.left = `${x}px`; $('knob').style.top = `${(y0 + y1) / 2}px`;
  const hit = scoreCurve[line], money = readMoney();
  $('linen').textContent = line; $('range').value = line;
  $('range').setAttribute('aria-valuetext', `Call the top ${line}. Reaches ${hit} of ${leavers} leavers.`);
  $('lineout').textContent = line
    ? `Reaches ${hit} of the ${leavers} leavers, misses ${leavers - hit}, and spends ${line - hit} ${line - hit === 1 ? 'call' : 'calls'} on customers who were staying. ${verb(M.net(hit, line, money))} in this set.`
    : `Nobody gets a call and all ${leavers} leave.`;
  drawCurve();
}
const verb = (v) => (Math.round(v) === 0 ? 'Breaks even' : v > 0 ? `Gains ${dollars(v)}` : `Loses ${dollars(-v)}`);
$('range').oninput = (e) => setLine(+e.target.value);
$('knob').onpointerdown = (e) => {
  e.preventDefault(); $('knob').setPointerCapture(e.pointerId);
  let px = e.clientX, py = e.clientY, timer = 0;
  const place = () => {
    const box = $('wall').getBoundingClientRect(), { c, rows, colW, gapY } = geometry(), y = py - box.top;
    let row = rows.findIndex(([, b]) => y < b + gapY / 2); if (row < 0) row = rows.length - 1;
    const k = Math.max(0, Math.min(c, Math.round((px - box.left) / colW)));
    const n = Math.min(M.ACCOUNTS, row * c + k);
    if (n !== line) setLine(n);
  };
  const edge = () => { // keep scrolling while the knob is held near an edge
    const low = innerHeight - $('bar').offsetHeight - 50, dy = py > low ? 9 : py < 50 && scrollY > 0 ? -9 : 0;
    const wallBox = $('wall').getBoundingClientRect();
    if (dy && (dy > 0 ? wallBox.bottom > low : wallBox.top < 50)) { scrollBy(0, dy); place(); timer = requestAnimationFrame(edge); } else timer = 0;
  };
  $('knob').onpointermove = (m) => { px = m.clientX; py = m.clientY; place(); if (!timer) timer = requestAnimationFrame(edge); };
  $('knob').onpointerup = $('knob').onpointercancel = () => { $('knob').onpointermove = null; cancelAnimationFrame(timer); };
};

// ---- does calling pay ----
const LIMITS = { save: [0, 100, 20], worth: [0, 1e6, 6000], cost: [0, 1e5, 200] };
const good = { save: 20, worth: 6000, cost: 200 };
function readMoney() { return { save: good.save / 100, worth: good.worth, cost: good.cost }; }
for (const id of Object.keys(LIMITS)) {
  const box = $(id), [lo, hi] = LIMITS[id];
  const parse = () => { const t = box.value.replace(/[\s,$%]/g, ''); return t === '' ? NaN : Number(t); };
  box.oninput = () => { const v = parse(), ok = v >= lo && v <= hi; box.setAttribute('aria-invalid', !ok); if (ok) { good[id] = v; setLine(line); drawPay(); } };
  box.onblur = () => { const v = parse(); if (!Number.isNaN(v)) good[id] = Math.max(lo, Math.min(hi, v)); box.value = good[id]; box.removeAttribute('aria-invalid'); setLine(line); drawPay(); };
  box.onkeydown = (e) => {
    const step = { save: 1, worth: 500, cost: 25 }[id], d = { ArrowUp: step, ArrowDown: -step }[e.key];
    if (d) { e.preventDefault(); good[id] = Math.max(lo, Math.min(hi, good[id] + d)); box.value = good[id]; box.removeAttribute('aria-invalid'); setLine(line); drawPay(); }
  };
}
function drawPay() {
  const d = digests[leavers], money = readMoney();
  if (!d) { $('payhead').textContent = 'How many calls are worth making'; $('paytext').textContent = 'Trying the score on 2,000 other sets of 60.'; $('worthit').textContent = ''; return; }
  const a = M.bestLine(d.score, money), b = M.bestLine(d.rule, money), extra = a.value - b.value;
  $('payhead').textContent = !a.calls ? 'At these numbers no call pays for itself'
    : a.calls >= 45 ? 'Calls are so cheap here that you can skip the ranking and call almost everyone'
      : a.calls === CALLS ? `You had time for ${word(CALLS)} calls, and on average that is where calling stops paying`
        : a.calls < CALLS ? `You had time for ${word(CALLS)} calls, but on average only the first ${a.calls === 1 ? 'one pays for itself' : `${word(a.calls)} pay for themselves`}`
          : `You had time for ${word(CALLS)} calls, and on average the first ${word(a.calls)} would pay for themselves`;
  const need = money.save * money.worth > 0 ? money.cost / (money.save * money.worth) : Infinity;
  const needs = need === Infinity ? 'A call saves nothing here, so there is nothing to earn back.'
    : need > 1 ? `Even a call to a certain leaver earns back only ${dollars(money.save * money.worth)}, less than it costs.`
      : need === 0 ? 'A free call is worth making to anyone.'
        : `To break even, a call needs at least a ${need < 0.01 ? 'less than 1' : Math.round(need * 100)}% chance that the customer is leaving.`.replace('at least a less than 1%', 'under a 1%');
  $('paytext').textContent = `${needs}${a.calls ? ` Working down the score, the best stopping point averages a gain of ${dollars(a.value)} for a set of 60.` : ''}`;
  $('worthit').textContent = !a.calls && !b.calls ? 'The score and the usage rule are worth the same here, which is nothing.'
    : extra > 1 ? `The plain usage rule averages ${b.calls ? dollars(b.value) : 'nothing'}. So the score adds ${dollars(extra)} for these 60 customers, and building and running it has to cost less than that.`
      : 'The plain usage rule does just as well, so the score adds nothing you would pay for.';
  drawCurve();
}
let chart = null;
function drawCurve() {
  const d = digests[leavers], svg = $('curve'), W = svg.clientWidth, H = svg.clientHeight;
  if (!d || !W) return;
  const money = readMoney(), L = 58, R = 14, T = 16, B = 40, N = M.ACCOUNTS;
  const s = d.score.map((c, n) => M.net(c, n, money)), r = d.rule.map((c, n) => M.net(c, n, money));
  let hi = Math.max(0, ...s, ...r), lo = Math.min(0, ...s, ...r);
  if (hi - lo < 1) { hi = 1; lo = -1; }
  if (hi > 0) lo = Math.max(lo, -2.2 * Math.max(hi, (hi - lo) * 0.12)); // keep the useful part readable, the lines run off the bottom
  const pad = (hi - lo) * 0.08; hi += pad;
  const x = (n) => L + (n / N) * (W - L - R), y = (v) => T + ((hi - v) / (hi - lo)) * (H - T - B);
  const raw = (hi - lo) / 4, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].find((m) => m * mag >= raw) * mag;
  let ticks = '';
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) { const z = Math.abs(v) < step / 1e3;
    ticks += `<path d="M${L} ${f1(y(v))}H${W - R}" stroke="${z ? 'var(--soft)' : 'var(--rule)'}" stroke-width="${z ? 1.2 : 0.7}"/><text x="${L - 8}" y="${f1(y(v) + 4)}" text-anchor="end">${step < 1 && !z ? '' : short(z ? 0 : v)}</text>`; }
  for (const n of [0, 10, 20, 30, 40, 50, 60]) ticks += `<text x="${x(n)}" y="${H - B + 20}" text-anchor="middle">${n}</text>`;
  const path = (v) => 'M' + v.map((q, n) => `${f1(x(n))} ${f1(y(q))}`).join('L');
  const flip = x(line) > W * 0.6, now = s[line], ny = Math.max(T, Math.min(H - B, y(now)));
  svg.innerHTML = `<defs><clipPath id="plot"><rect x="${L}" y="0" width="${W - L}" height="${H - B}"/></clipPath></defs>${ticks}
    <text x="${W - R}" y="${H - 4}" text-anchor="end">calls made</text>
    <g clip-path="url(#plot)" fill="none" stroke-linejoin="round"><path d="${path(r)}" stroke="var(--soft)" stroke-width="2" stroke-dasharray="3 5"/><path d="${path(s)}" stroke="var(--pale)" stroke-width="2.6"/></g>
    <path d="M${x(line)} ${T - 6}V${H - B}" stroke="var(--wax)" stroke-width="2.5"/><circle cx="${x(line)}" cy="${f1(ny)}" r="5" fill="var(--wax)" stroke="var(--ink)" stroke-width="2"/>
    <g transform="translate(${L + 8} ${H - 4})"><path d="M0 -4h22" stroke="var(--pale)" stroke-width="2.6"/><text x="28" class="strong">Score</text><path d="M78 -4h22" stroke="var(--soft)" stroke-width="2" stroke-dasharray="3 5"/><text x="106" class="strong">Usage rule</text></g>
    <text class="strong" x="${x(line) + (flip ? -10 : 10)}" y="${T + 4}" text-anchor="${flip ? 'end' : 'start'}" paint-order="stroke" stroke="var(--ink)" stroke-width="5">${line} ${line === 1 ? 'call' : 'calls'}, ${dollars(now)}</text>`;
  svg.setAttribute('aria-label', `With ${line} calls down the score, the average set ${verb(now).toLowerCase()}. The usage rule ${verb(r[line]).toLowerCase()}.`);
  chart = { L, R, W, N };
}
const fromChart = (e) => { if (!chart) return; const b = $('curve').getBoundingClientRect(); setLine(Math.round(((e.clientX - b.left - chart.L) / (chart.W - chart.L - chart.R)) * chart.N)); };
$('curve').onpointerdown = (e) => { $('curve').setPointerCapture(e.pointerId); fromChart(e); $('curve').onpointermove = fromChart; };
$('curve').onpointerup = $('curve').onpointercancel = () => { $('curve').onpointermove = null; };

// ---- many walls ----
function drawMany() {
  const d = digests[leavers];
  $('hist').hidden = !d;
  if (!d) { $('manytext').textContent = 'Trying the score on them now.'; return; }
  const n = used, a = d.score[n], rule = d.rule[n], calls = `${n} ${n === 1 ? 'call' : 'calls'}`;
  $('manytext').textContent = `With ${calls} each time, the score reaches ${a.toFixed(1)} leavers on average, so ${n === 1 ? `${Math.round((1 - a) * 100)}% of its calls` : `${(n - a).toFixed(1)} of its ${calls}`} go to customers who were staying. The usage rule averages ${rule.toFixed(1)}. In ${Math.round((d.ruleWins[n] + d.ties[n]) * 100)}% of the sets the rule does as well as the score or better.`;
  const chance = Array.from({ length: leavers + 1 }, (_, k) => M.randomExactly(k, n, leavers));
  const sets = [['At random', chance], ['Usage rule', d.ruleSpread[n]], ['Combined score', d.scoreSpread[n]]];
  const W = Math.min(980, $('many').clientWidth - 2 * parseFloat(getComputedStyle($('many')).paddingLeft)), small = W < 560;
  const L = small ? 0 : 110, bandH = small ? 96 : 84, T = 30, top = Math.max(...sets.flatMap((s) => s[1])), cw = (W - L) / (leavers + 1);
  const H = T + bandH * 3 + 44, mine = [...picks].filter((i) => accounts[i].leaves).length;
  let out = '';
  sets.forEach(([name, v], row) => {
    const base = T + bandH * (row + 1);
    out += `<path d="M${L} ${base}H${W}" stroke="var(--rule)"/><text class="strong" x="${small ? W : 0}" y="${small ? base - bandH + 26 : base - 6}"${small ? ' text-anchor="end"' : ''}>${name}</text>`;
    v.forEach((p, k) => {
      const h = (p / top) * (bandH - (small ? 48 : 30)), bx = L + k * cw + cw * 0.14;
      if (p > 0) out += `<rect x="${f1(bx)}" y="${f1(base - h)}" width="${f1(cw * 0.72)}" height="${f1(h)}" fill="${row === 2 ? 'var(--pale)' : '#8593c0'}"/>`;
      if (p >= 0.005 && (cw > 30 || p > 0.1)) out += `<text x="${f1(L + (k + 0.5) * cw)}" y="${f1(base - h - 5)}" text-anchor="middle">${Math.round(p * 100)}%</text>`;
    });
  });
  const base = T + bandH * 3;
  for (let k = 0; k <= leavers; k++) out += `<text class="strong" x="${f1(L + (k + 0.5) * cw)}" y="${base + 19}" text-anchor="middle">${k}</text>`;
  out += `<text x="${W}" y="${base + 38}" text-anchor="end">leavers reached, with ${calls}</text>`;
  if (picks.size) { const x0 = L + mine * cw + 3, x1 = L + (mine + 1) * cw - 3;
    out += `<path d="M${x0} ${base + 26}L${x0 - 1} ${T - 4}L${x1} ${T - 5}L${x1 + 1} ${base + 25}Z" fill="none" stroke="var(--wax)" stroke-width="3" stroke-linejoin="round" filter="url(#wax)"/><text class="strong" x="${mine === leavers ? x1 : x0}" text-anchor="${mine === leavers ? 'end' : 'start'}" y="${T - 12}">You, with this set</text>`; }
  $('hist').innerHTML = `<svg viewBox="0 0 ${W} ${H}" style="height:${H}px" role="img" aria-label="Share of sets by leavers reached. ${sets.map(([s, v]) => `${s}: ${v.map((p, k) => `${k} reached, ${Math.round(p * 100)}%`).join('; ')}`).join('. ')}.">${out}</svg>`;
  const three = [3, 6, 12].filter((k) => digests[k]);
  $('basetext').textContent = 'When fewer customers are leaving, more of the calls are wasted, even though the score has not changed. The share of leavers sets that before anyone tunes a model.';
  $('base').innerHTML = `<thead><tr><th scope="col">Leaving, of 60</th><th scope="col">Reached with ${calls}</th><th scope="col">Calls to customers staying</th></tr></thead><tbody>${three.map((k) => { const s = digests[k].score[n]; return `<tr><th scope="row">${k}</th><td>${s.toFixed(1)}</td><td>${(n - s).toFixed(1)}, or ${Math.round((1 - s / n) * 100)}% of them</td></tr>`; }).join('')}</tbody>`;
}

// ---- start ----
const fresh = () => 1 + Math.floor(Math.random() * 9999);
$('new').onclick = () => { let n = fresh(); while (n === seed) n = fresh(); seed = n; build(); scrollTo(0, 0); };
$('leaving').onchange = (e) => { leavers = +e.target.value; seed = fresh(); build(); };
$('copy').onclick = async (e) => {
  const b = e.currentTarget;
  try { await navigator.clipboard.writeText(location.href); b.textContent = 'Link copied'; } catch { b.textContent = 'Copy the address bar'; }
  setTimeout(() => { b.textContent = 'Copy link'; }, 2000);
};
$('show').onclick = reveal;
const q = new URLSearchParams(location.search), asked = q.get('wall');
seed = /^\d{1,9}$/.test(asked ?? '') ? +asked : fresh();
leavers = [3, 6, 12].includes(+q.get('leaving')) ? +q.get('leaving') : 6;
build();
work([leavers, ...[3, 6, 12].filter((k) => k !== leavers)]);
let lastW = 0;
new ResizeObserver(() => {
  document.documentElement.style.setProperty('--bar', `${$('bar').offsetHeight}px`);
  if (innerWidth !== lastW) { lastW = innerWidth; if (revealed) { setLine(line); drawMany(); } }
}).observe(document.body);
new ResizeObserver(() => document.documentElement.style.setProperty('--bar', `${$('bar').offsetHeight}px`)).observe($('bar'));
new IntersectionObserver(([e]) => { $('detail').style.visibility = e.isIntersecting || !narrow.matches ? '' : 'hidden'; }, { rootMargin: '-120px 0px -260px 0px' }).observe($('wall'));
document.fonts?.ready.then(() => revealed && setLine(line));
