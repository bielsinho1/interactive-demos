import * as M from './model.js';

const $ = (id) => document.getElementById(id);
const SEED = 1;
const DAYS = 1000;
const OPEN = 9; // the counter opens at 9:00
const HOUR = 60;
const LOADS = [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1];
const NAMES = {
  refill: ['refill', 'refills'], call: ['status call', 'status calls'],
  pa: ['prior authorization', 'prior authorizations'], clinical: ['clinical question', 'clinical questions'],
};
const LIMITS = { refill: 400, call: 300, pa: 60, clinical: 150 };
const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five'];

const state = {
  base: structuredClone(M.DEFAULTS), // counts before the busy slider scales them
  volume: 1,
  pick: 'none',
  tried: new Set(['none']),
  extraFrom: 120,
  day: 0,
  question: null,
  main: null, // finished study for the current numbers
  sweep: null,
};

const cfg = () => M.scaleVolume(state.base, state.volume);
const clock = (m) => { const t = Math.floor(OPEN * 60 + m); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
const min1 = (x) => (Number.isFinite(x) ? x.toFixed(x >= 99.95 ? 0 : 1) : 'n/a');
const plural = (type, n) => NAMES[type][n === 1 ? 0 : 1];
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const el = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };

// --- moves -------------------------------------------------------------------

const MOVES = ['none', 'refill', 'call', 'pa', 'extra', 'first'];
const isRemoval = (k) => k === 'refill' || k === 'call' || k === 'pa';
const possible = (k) => !isRemoval(k) || hourOf(k).shown > 0;

function toMove(key, clinicalFirst = false) {
  if (isRemoval(key)) return { remove: { [key]: HOUR }, clinicalFirst };
  if (key === 'extra') return { extra: { from: state.extraFrom, to: state.extraFrom + HOUR }, clinicalFirst };
  return { clinicalFirst: clinicalFirst || key === 'first' };
}

/** What an hour of one type is: how many slips, and whether the day even holds that much. */
function hourOf(type) {
  const { perDay, mean } = cfg().jobs[type];
  const minutes = Math.min(HOUR, perDay * mean);
  const n = mean > 0 ? minutes / mean : 0;
  const shown = Math.max(minutes > 0 ? 1 : 0, Math.round(n));
  const exact = Math.abs(n - shown) < 0.02;
  return { minutes, n, shown, text: `${exact ? '' : 'about '}${shown} ${plural(type, shown)}`, whole: minutes < HOUR };
}

function moveName(key) {
  if (key === 'none') return 'Leave it as it is';
  if (key === 'extra') return 'Add one person at';
  if (key === 'first') return 'Clinical questions go first';
  const h = hourOf(key);
  return h.shown ? `Take ${h.text} off` : `Take ${NAMES[key][1]} off`;
}

function paper(key) {
  if (key === 'none') return '<span></span>';
  if (key === 'extra') return '<i class="slot"></i>';
  if (key === 'first') return '<span>No work comes off the counter</span>';
  const h = hourOf(key);
  if (!h.shown) return '<span>There are none to take off</span>';
  const pad = h.whole ? `<span style="flex:${HOUR - h.minutes} 1 0"></span>` : '';
  return `${`<i class="${key}" style="flex-grow:${h.minutes / h.shown}"></i>`.repeat(Math.min(h.shown, 120))}${pad}`;
}

function buildMoves() {
  const hours = M.DEFAULTS.profile.map((_, h) => `<option value="${h * 60}">${clock(h * 60)}</option>`).join('');
  for (const key of MOVES) {
    const row = el(`<div class="move" data-key="${key}">
      <div class="who"><label><input type="radio" name="move" value="${key}"${key === 'none' ? ' checked' : ''}><span></span></label></div>
      <div class="paper" aria-hidden="true"></div><div class="track"></div></div>`);
    if (key === 'extra') {
      const wrap = row.querySelector('.who');
      wrap.style.cssText = 'display:flex;align-items:center;gap:.5rem;flex-wrap:wrap';
      const sel = el(`<select aria-label="Hour the extra person starts">${hours}</select>`);
      sel.value = state.extraFrom;
      sel.addEventListener('change', () => {
        state.extraFrom = +sel.value;
        choose('extra');
        runMain();
      });
      wrap.append(sel);
    }
    $('moves').append(row);
  }
  $('moves').addEventListener('change', (e) => { if (e.target.name === 'move') choose(e.target.value); });
  $('moves').addEventListener('submit', (e) => e.preventDefault());
}

function choose(key) {
  state.pick = key;
  state.tried.add(key);
  document.querySelector(`input[name=move][value=${key}]`).checked = true;
  drawMoves(); placeSlips(); drawLanes(); drawAfterPick();
}

const resultOf = (key) => state.main?.[MOVES.indexOf(key)];

function axisMax(v) {
  const raw = Math.max(v, 1) / 5;
  const ten = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((k) => k * ten).find((s) => s >= raw * 0.999);
  return { max: Math.max(step, Math.ceil(v / step - 1e-9) * step), step };
}

function drawMoves() {
  const r = state.main;
  const { max, step } = axisMax(r ? Math.max(...r.slice(0, 6).map((x) => Math.max(x.dayHigh || 0, x.mean.clinical || 0))) : 20);
  const pc = (v) => `${Math.min(100, (v / max) * 100)}%`;
  for (const row of $('moves').children) {
    const key = row.dataset.key;
    row.classList.toggle('on', state.pick === key);
    row.querySelector('label span').textContent = moveName(key);
    row.querySelector('.paper').innerHTML = paper(key);
    const track = row.querySelector('.track');
    const res = resultOf(key);
    if (!res) { track.innerHTML = '<span class="no">Working it out</span>'; continue; }
    const base = `<span class="base" style="left:${pc(r[0].mean.clinical)}"></span>`;
    if (!Number.isFinite(res.mean.clinical)) { track.innerHTML = '<span class="no">No clinical questions today</span>'; continue; }
    track.innerHTML = state.tried.has(key)
      ? `${base}<span class="bar" style="left:${pc(res.dayLow)};width:calc(${pc(res.dayHigh)} - ${pc(res.dayLow)})"></span><span class="dot" style="left:${pc(res.mean.clinical)}"></span><b>${min1(res.mean.clinical)}<span class="sr"> minutes on average</span></b>`
      : base;
  }
  let ticks = '';
  for (let v = 0; v <= max + 1e-9; v += step) ticks += `<span style="left:${(v / max) * 100}%">${+v.toFixed(1)}${v === 0 ? ' min' : ''}</span>`;
  $('ticks').innerHTML = ticks;
  const left = MOVES.filter((k) => !state.tried.has(k)).length;
  $('all').hidden = left === 0;
  drawVerdict();
}

/** True once the visitor has committed to a move. Until then the page does not give the answer away. */
const hasPicked = () => state.tried.size > 1;

function drawAfterPick() {
  $('pay-sec').hidden = !hasPicked();
  if (state.main) { drawPay(); drawScenario(); }
  if (state.sweep) drawSweep();
}

/** What the strips of paper stand for, before a move is chosen. */
function intro() {
  const short = ['refill', 'call', 'pa'].filter((t) => hourOf(t).whole);
  const last = ' The last move removes no work at all.';
  if (!short.length) return `Each strip below is 60 minutes, whatever it is made of.${last}`;
  const list = short.map((t) => { const m = Math.round(hourOf(t).minutes); return m ? `only ${m} minutes of ${NAMES[t][1]}` : `no ${NAMES[t][1]}`; });
  return `A full strip below is 60 minutes. This day has ${list.join(' and ')} to take off.${last}`;
}

function drawVerdict() {
  if (state.pick === 'none') { $('verdict').textContent = intro(); return; }
  if (!state.main) { $('verdict').textContent = 'Working it out.'; return; }
  const [base] = state.main;
  const r = resultOf(state.pick);
  if (!Number.isFinite(base.mean.clinical)) { $('verdict').textContent = 'There are no clinical questions in this queue.'; return; }
  const gap = M.clinicalGap(base, r);
  const rest = M.restWait(r) - M.restWait(base);
  const verb = gap.minutes > 0 ? 'down' : 'up';
  const lead = Math.abs(gap.minutes) < 0.05
    ? `The average question still waits ${min1(r.mean.clinical)} minutes.`
    : `The average question now waits ${min1(r.mean.clinical)} minutes, ${verb} from ${min1(base.mean.clinical)}.`;
  const others = !Number.isFinite(rest) ? '' : Math.abs(rest) < 0.05
    ? ' Everything else waits about as long as before.'
    : ` Everything else waits ${min1(Math.abs(rest))} minutes ${rest > 0 ? 'longer' : 'less'}.`;
  // Another move counts as better or worse only when the paired days tell them apart.
  let better = 0; let tied = 0;
  for (const k of MOVES.slice(1)) {
    if (k === state.pick || !possible(k)) continue;
    const g = M.clinicalGap(r, resultOf(k));
    if (Math.abs(g.minutes) <= Math.max(2 * g.se, 0.05)) tied++; else if (g.minutes > 0) better++;
  }
  const rank = better ? ` ${WORDS[better]} of the other moves ${better === 1 ? 'does' : 'do'} better${tied ? ` and ${WORDS[tied].toLowerCase()} about the same` : ''}.`
    : tied ? ` No other move does clearly better, and ${WORDS[tied].toLowerCase()} ${tied === 1 ? 'does' : 'do'} about the same.` : ' No other move here does better.';
  $('verdict').textContent = lead + others + rank;
}

// --- the day as paper ----------------------------------------------------------

let geo = null;

/** A day whose average question wait sits near the long-run average, so the drawing is not a fluke. */
function typicalDay(c) {
  const target = M.study(c, [M.NO_MOVE], SEED, 300)[0].mean.clinical;
  let best = 0; let miss = Infinity;
  for (let d = 0; d < 60; d++) {
    const w = M.runDay(c, M.NO_MOVE, SEED, d).filter((x) => x.slip.type === 'clinical');
    if (w.length < 2) continue;
    const m = Math.abs(w.reduce((s, x) => s + x.wait, 0) / w.length - target);
    if (m < miss) { miss = m; best = d; }
  }
  return best;
}

function newDay() {
  const c = cfg();
  state.day = typicalDay(c);
  const before = M.runDay(c, M.NO_MOVE, SEED, state.day);
  const qs = before.filter((x) => x.slip.type === 'clinical');
  if (!qs.some((q) => q.slip.key === state.question)) {
    // Start on the question with the longest wait that still fits a short drawing.
    const sorted = [...qs].sort((a, b) => a.wait - b.wait);
    state.question = sorted[Math.floor(sorted.length * 0.8)]?.slip.key ?? null;
  }
  buildDay();
}

function buildDay() {
  const c = cfg();
  const box = $('day-svg');
  const W = box.clientWidth;
  if (!W) return;
  const phone = W < 600;
  const slips = M.makeDay(c, SEED, state.day);
  const rows = c.profile.length;
  const rh = phone ? 19 : 18;
  const left = phone ? 40 : 48;
  const top = 26;
  const perRow = Array.from({ length: rows }, () => []);
  for (const s of slips) perRow[Math.min(rows - 1, Math.floor(s.at / HOUR))].push(s);
  const longest = Math.max(...perRow.map((r) => r.reduce((a, s) => a + s.minutes, 0)), (c.staff + 1) * HOUR, 1);
  const k = (W - left - 2) / longest;
  geo = { k, left, top, rh, perRow, W };
  let out = '';
  perRow.forEach((row, h) => {
    out += `<text x="0" y="${top + h * rh + rh - 6}">${clock(h * HOUR)}</text>`;
    for (const s of row) {
      const w = Math.max(0.6, s.minutes * k - (phone ? 0.7 : 1.2));
      out += `<rect class="slip ${s.type}" data-id="${s.id}" y="${top + h * rh}" width="${w.toFixed(2)}" height="${rh - 4}"><title>${cap(NAMES[s.type][0])}, ${min1(s.minutes)} minutes, arrived ${clock(s.at)}</title></rect>`;
    }
  });
  const H = top + rows * rh;
  box.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${slips.length} slips in one simulated day, one row per hour, drawn to their handling time">${out}<path class="cap"/><text class="cap-t" y="12"></text></svg>`;
  geo.els = new Map([...box.querySelectorAll('.slip')].map((r) => [+r.dataset.id, r]));
  placeSlips();
  // Transitions should show a move, never the first layout.
  $('key').innerHTML = M.TYPES.map((t) => {
    const j = c.jobs[t];
    return `<li><i class="${t}" style="width:${Math.min(W / 2, Math.max(3, j.mean * k)).toFixed(1)}px"></i>${cap(NAMES[t][1])}, ${min1(j.mean).replace('.0', '')} min</li>`;
  }).join('');
}

function placeSlips() {
  if (!geo) return;
  const c = cfg();
  const move = toMove(state.pick);
  const share = M.removalShares(c, move);
  const { k, left, top, rh, perRow, els } = geo;
  perRow.forEach((row) => {
    let x = left;
    const order = move.clinicalFirst ? [...row].sort((a, b) => (b.type === 'clinical') - (a.type === 'clinical') || a.at - b.at) : row;
    for (const s of order) {
      const r = els.get(s.id);
      const gone = s.mark < share[s.type];
      r.classList.toggle('gone', gone);
      r.classList.toggle('sel', s.id === state.question);
      r.style.transform = `translateX(${x.toFixed(2)}px)`;
      if (!gone) x += s.minutes * k;
    }
  });
  // The staff's hour: a line the paper should not cross for long.
  let d = '';
  perRow.forEach((_, h) => {
    const people = c.staff + (move.extra && move.extra.from === h * HOUR ? 1 : 0);
    const x = left + people * HOUR * k;
    d += `${h ? 'L' : 'M'}${x} ${top + h * rh - 2}L${x} ${top + (h + 1) * rh - 2}`;
  });
  const svg = $('day-svg').firstElementChild;
  svg.querySelector('.cap').setAttribute('d', d);
  const t = svg.querySelector('.cap-t');
  const x = left + c.staff * HOUR * k;
  const phone = geo.W < 600;
  t.textContent = phone ? 'What they can finish in an hour' : `What ${people(c.staff)} can finish in an hour`;
  const roomRight = geo.W - x > 230;
  t.setAttribute('x', roomRight ? x - 1 : x + 1);
  t.setAttribute('text-anchor', roomRight ? 'start' : 'end');
}
const people = (n) => (n === 1 ? 'one person' : `${WORDS[n].toLowerCase()} people`);

// --- one question ----------------------------------------------------------------

function sceneFor(move) {
  const c = cfg();
  const done = M.runDay(c, move, SEED, state.day);
  const me = done.find((d) => d.slip.key === state.question);
  if (!me) return null;
  const from = me.slip.at;
  const servers = M.serversFor(c, move);
  const lanes = servers.map((s, i) => ({
    name: i < c.staff ? (c.pharmacistOnly && i === 0 ? 'Pharmacist' : `Person ${i + 1}`) : 'Extra person',
    slips: done.filter((d) => d.server === i && d !== me && d.start < me.start && d.start + d.slip.minutes > from && me.wait > 0),
    here: s.from < me.start || i < c.staff,
    index: i,
  })).filter((l) => l.here && (l.index < c.staff || l.slips.length || l.index === me.server));
  return { me, from, lanes };
}

function drawLanes() {
  const before = sceneFor(M.NO_MOVE);
  if (!before) { $('lanes').innerHTML = ''; $('one-text').textContent = 'There are no clinical questions on this day.'; return; }
  const picked = state.pick !== 'none';
  const after = picked ? sceneFor(toMove(state.pick)) : null;
  const span = Math.max(before.me.wait + before.me.slip.minutes, after ? after.me.wait + after.me.slip.minutes : 0, 10);
  const laneW = $('lanes').clientWidth - 95;
  const scene = (title, s) => {
    const lanes = s.lanes.map((l) => {
      const parts = l.slips.map((d) => {
        const a = Math.max(0, d.start - s.from);
        const b = Math.min(span, d.start + d.slip.minutes - s.from);
        const wide = ((b - a) / span) * laneW;
        const full = cap(NAMES[d.slip.type][0]);
        const label = wide > full.length * 7.5 + 16 ? full : wide > 52 ? { refill: 'Refill', call: 'Call', pa: 'PA', clinical: 'Q' }[d.slip.type] : '';
        return `<i class="${d.slip.type}${d.start < s.from ? ' torn' : ''}" style="left:${(a / span) * 100}%;width:${((b - a) / span) * 100}%" title="${cap(NAMES[d.slip.type][0])}">${label}</i>`;
      });
      if (l.index === s.me.server) {
        const w = s.me.slip.minutes / span;
        parts.push(`<i class="clinical me" style="left:${(s.me.wait / span) * 100}%;width:${w * 100}%">${w * laneW > 105 ? 'The question' : ''}</i>`);
      }
      return `<div class="lane"><span>${l.name}</span><div>${parts.join('')}</div></div>`;
    }).join('');
    return `<div class="scene"><h3>${title}: ${s.me.wait < 0.05 ? 'no wait' : `${min1(s.me.wait)} minutes`}</h3>${lanes}</div>`;
  };
  const name = isRemoval(state.pick) ? `With ${hourOf(state.pick).text} off` : { extra: 'With the extra person', first: 'With questions first' }[state.pick];
  $('lanes').innerHTML = scene('As it is', before) + (after ? scene(name, after) : '');
  const n = before.lanes.reduce((s, l) => s + l.slips.length, 0);
  const mix = M.TYPES.map((t) => [t, before.lanes.reduce((s, l) => s + l.slips.filter((d) => d.slip.type === t).length, 0)]).filter((x) => x[1]);
  const list = mix.map(([t, k]) => `${k} ${t === 'clinical' ? (k === 1 ? 'other question' : 'other questions') : plural(t, k)}`);
  const joined = list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0];
  let text = `This question arrived at ${clock(before.me.slip.at)}. ${n ? `Before anyone could take it, the counter had to work through ${joined}. Torn slips were already in someone’s hands.` : 'Somebody was free, so it was taken at once.'}`;
  if (after) {
    const gap = before.me.wait - after.me.wait;
    text += Math.abs(gap) < 0.05 ? ' Your move changes nothing for this one.' : ` Your move ${gap > 0 ? 'saves' : 'costs'} it ${min1(Math.abs(gap))} minutes.`;
  } else text += ' Pick a move above to see the same moment again.';
  $('one-text').textContent = text;
  const qs = questions();
  const i = qs.indexOf(state.question);
  $('prev').disabled = i <= 0;
  $('next').disabled = i >= qs.length - 1;
}

const questions = () => M.makeDay(cfg(), SEED, state.day).filter((s) => s.type === 'clinical').map((s) => s.id);
function stepQuestion(d) {
  const qs = questions();
  const next = qs[qs.indexOf(state.question) + d];
  if (next !== undefined) { state.question = next; placeSlips(); drawLanes(); }
}

// --- who pays ----------------------------------------------------------------------

function drawPay() {
  const r = state.main;
  const rows = [
    ['As it is', r[0]], ['Questions first', r[5]],
    ...['refill', 'call', 'pa'].map((t, i) => [`Questions first, ${hourOf(t).text} off`, r[6 + i], `taking ${hourOf(t).text} off`, t]),
    ['Questions first, an hour of help', r[9], `one more person at ${clock(state.extraFrom)}`],
  ].filter((x) => !x[3] || possible(x[3])).map(([name, x, hour]) => ({ name, hour, q: x.mean.clinical, o: M.restWait(x) }));
  const { max } = axisMax(Math.max(...rows.flatMap((x) => [x.q || 0, x.o || 0])));
  const pc = (v) => (v / max) * 100;
  $('pay').innerHTML = rows.map((x, i) => {
    if (!Number.isFinite(x.q) || !Number.isFinite(x.o)) {
      const v = Number.isFinite(x.q) ? x.q : x.o;
      return `<div class="row"><span>${x.name}</span><div class="pt">${min1(v)}</div></div>`;
    }
    const lo = Math.min(x.q, x.o); const hi = Math.max(x.q, x.o);
    const qLeft = x.q <= x.o;
    const close = pc(hi - lo) < 4;
    const at = (v, side) => (side === 'l' ? `right:calc(${100 - pc(v)}% + 14px)` : `left:calc(${pc(v)}% + 14px)`);
    // Label the left mark on its left only when there is room before the edge.
    const room = pc(lo) > 14;
    const same = min1(lo) === min1(hi);
    const labels = close || !room
      ? (same ? `<em style="${at(hi, 'r')}">${min1(hi)}</em>` : close ? `<em style="${at(hi, 'r')}">${min1(lo)} and ${min1(hi)}</em>` : `<em style="${at(lo, 'r')}">${min1(lo)}</em><em style="${at(hi, 'r')}">${min1(hi)}</em>`)
      : `<em style="${at(lo, 'l')}">${min1(lo)}</em><em style="${at(hi, 'r')}">${min1(hi)}</em>`;
    return `<div class="row${i === 0 ? ' sep' : ''}"><span>${x.name}</span><div class="pt"><span class="ln" style="left:${pc(lo)}%;width:${pc(hi - lo)}%"></span><span class="d r" style="left:${pc(x.o)}%${same ? ';transform:scale(1.35)' : ''}"></span><span class="d q" style="left:${pc(x.q)}%"></span>${labels}<span class="sr">Question ${min1(x.q)}, everything else ${min1(x.o)} minutes</span></div></div>`;
  }).join('');

  const [base, first] = rows;
  const hours = rows.slice(2);
  if (!Number.isFinite(base.q) || !Number.isFinite(base.o)) { $('pay-h').textContent = 'One kind of work has no queue to share'; $('pay-text').textContent = 'With no clinical questions, or nothing but clinical questions, the order rule has nothing to do.'; return; }
  const best = hours.reduce((a, b) => (b.o < a.o ? b : a));
  const close = hours.filter((h) => h !== best && h.o - best.o < 0.05 * (first.o - best.o));
  const saveRule = base.q - first.q;
  const saveHour = first.q - best.q;
  const cost = first.o - base.o;
  // The question's wait under the order rule against the best single hour, on the same days.
  const hourKey = MOVES.slice(1, 5).filter(possible).reduce((a, b) => (resultOf(b).mean.clinical < resultOf(a).mean.clinical ? b : a));
  const duel = M.clinicalGap(resultOf(hourKey), resultOf('first'));
  const tie = Math.abs(duel.minutes) <= Math.max(2 * duel.se, 0.05);
  $('pay-h').textContent = tie ? 'Here going first and the best hour do about the same for a question'
    : duel.minutes < 0 ? 'Here the best hour helps a question more than going first does'
      : first.o - best.o > saveHour ? 'Going first helps the question most, and the hour is worth more to everyone else'
        : 'Going first helps the question most';
  $('pay-text').textContent = `Letting questions go first ${saveRule >= 0 ? 'takes' : 'adds'} ${min1(Math.abs(saveRule))} minutes ${saveRule >= 0 ? 'off' : 'to'} their wait and ${Math.abs(cost) < 0.05 ? 'changes almost nothing for' : `${cost >= 0 ? 'adds' : 'takes'} ${min1(Math.abs(cost))} ${cost >= 0 ? 'to' : 'off'}`} everything else. Suppose you keep that rule and still have the hour. Its best use for the whole counter is ${best.hour}${close.length ? `, with ${close[0].hour} close behind` : ''}. That saves a question ${min1(saveHour)} more minutes and everything else ${min1(first.o - best.o)}.`;
}

// --- squares -------------------------------------------------------------------------

function drawSquares() {
  const c = cfg();
  const types = ['refill', 'call', 'pa'].filter((t) => c.jobs[t].perDay > 0);
  if (!$('sq').open) return; // no width to draw in until it is opened
  if (!types.length) { $('squares').innerHTML = ''; $('sq-text').textContent = ''; return; }
  const W = $('squares').clientWidth;
  const longest = Math.max(...types.map((t) => c.jobs[t].mean));
  const px = Math.min(8, Math.min(W, 420) / 2.1 / longest);
  $('squares').style.setProperty('--gap', W > 600 ? '2.6rem' : '1.6rem');
  const area = {};
  $('squares').innerHTML = types.map((t) => {
    const m = c.jobs[t].mean;
    const h = hourOf(t);
    const n = Math.min(120, h.shown);
    area[t] = h.minutes * m;
    const side = Math.max(1, m * px);
    const cols = Math.ceil(Math.sqrt(n));
    return `<div class="sqg"><div class="sqs" style="width:${Math.ceil(cols * (side + 2))}px" aria-hidden="true">${`<i class="${t}" style="width:${side}px;height:${side}px"></i>`.repeat(n)}</div><p><b>${cap(h.text)}</b><br>Area ${Math.round(area[t])}</p></div>`;
  }).join('');
}

function drawSquareText() {
  const r = state.main;
  const c = cfg();
  const [base] = r;
  const saves = ['refill', 'call', 'pa'].filter((t) => c.jobs[t].perDay * c.jobs[t].mean >= HOUR)
    .map((t) => ({ t, len: c.jobs[t].mean, s: M.clinicalGap(base, resultOf(t)).minutes }));
  if (saves.length < 2 || !Number.isFinite(base.mean.clinical)) { $('sq-text').textContent = 'With these numbers there are not two kinds of work with an hour to give, so there is nothing to compare.'; return; }
  const long = saves.reduce((a, b) => (b.len > a.len ? b : a));
  const short = saves.reduce((a, b) => (b.len < a.len ? b : a));
  const g = M.clinicalGap(resultOf(short.t), resultOf(long.t));
  let s;
  if (long.len === short.len) s = 'All the slips are now the same average length, so there is little left to choose between them.';
  else {
    const ratio = long.len / short.len;
    s = `The area is ${ratio.toFixed(1).replace('.0', '')} times larger for ${NAMES[long.t][1]} than for ${NAMES[short.t][1]}. The effect on the wait is smaller than that. `;
    s += g.minutes > 2 * g.se
      ? `An hour of ${NAMES[long.t][1]} saves the average question ${min1(long.s)} minutes and an hour of ${NAMES[short.t][1]} saves ${min1(short.s)}. ${short.s > long.s / 2 ? 'Most of the gain comes from freeing an hour at all.' : 'Here the kind of work matters more than the freed time.'}`
      : `Here the two hours save about the same, ${min1(long.s)} and ${min1(short.s)} minutes, because other delays outweigh it.`;
  }
  $('sq-text').textContent = s;
}

// --- how busy ------------------------------------------------------------------------

const loadNow = () => { const l = M.dayLoad(cfg()); return l.total / l.capacity; };

function drawSweep() {
  const sw = state.sweep;
  const box = $('sweep');
  const W = box.clientWidth;
  if (!sw || !W) { if (!sw) $('busy-text').textContent = 'Working out quieter and busier days.'; return; }
  const phone = window.matchMedia('(max-width: 640px)').matches;
  const m = phone ? { l: 32, r: 8, t: 14, b: 24 } : { l: 35, r: 120, t: 14, b: 24 };
  const H = phone ? 270 : 330;
  const series = [
    ['base', 'As it is', 0], ['pa', 'Prior auths off', 1], ['first', 'Questions first', 2],
  ].slice(0, hasPicked() ? 3 : 1).map(([k, name, i]) => ({ k, name, v: sw.map((r) => r[i].mean.clinical) }));
  const { max, step } = axisMax(Math.max(...series.flatMap((s) => s.v.map((v) => v || 0))));
  const x = (l) => m.l + ((l - LOADS[0]) / (LOADS.at(-1) - LOADS[0])) * (W - m.l - m.r);
  const y = (v) => H - m.b - (v / max) * (H - m.t - m.b);
  let g = '<path class="now" stroke="#0b3b2b" stroke-width="2"/>';
  for (let v = 0; v <= max + 1e-9; v += step) g += `<path d="M${m.l} ${y(v)}H${W - m.r}" stroke="#c3d3cc"/><text class="dim" x="${m.l - 7}" y="${y(v) + 4}" text-anchor="end">${+v.toFixed(1)}</text>`;
  LOADS.forEach((l, i) => { if (i % 2 === 1 || !phone || i === 0) if (!(phone && i === 0)) g += `<text class="dim" x="${x(l)}" y="${H - 5}" text-anchor="middle">${Math.round(l * 100)}%</text>`; });
  g += `<path d="M${x(1)} ${m.t}V${H - m.b}" stroke="#0b3b2b" stroke-dasharray="2 4"/><text x="${x(1) - 6}" y="${m.t + 10}" text-anchor="end">Everyone busy all day</text>`;
  const ends = series.map((s) => ({ s, y: y(s.v.at(-1)) })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) ends[i].y = Math.max(ends[i].y, ends[i - 1].y + 17);
  for (const s of series) g += `<path class="curve ln-${s.k}" d="M${s.v.map((v, i) => `${x(LOADS[i]).toFixed(1)} ${y(v).toFixed(1)}`).join('L')}"/>`;
  if (!phone) for (const e of ends) g += `<text x="${W - m.r + 9}" y="${e.y + 4}">${e.s.name}</text>`;
  box.innerHTML = `<p class="note" style="margin:0 0 .3rem">Average wait of a clinical question in minutes, by how much of the staff’s time the day’s work fills</p>
    ${phone ? `<ul class="key" style="margin:.2rem 0 .3rem">${series.map((s) => `<li><svg style="display:inline;width:26px;height:10px" aria-hidden="true"><path class="curve ln-${s.k}" d="M0 5H26"/></svg> ${s.name}</li>`).join('')}</ul>` : ''}
    <svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${series.map((s) => `${s.name}: ${LOADS.map((l, i) => `${Math.round(l * 100)}% busy ${min1(s.v[i])}`).join(', ')}`).join('. ')}">${g}</svg>`;
  box.dataset.x = JSON.stringify([m, W, H]);
  drawNow();

  const at = (l, i) => sw[LOADS.indexOf(l)][i].mean.clinical;
  if (!Number.isFinite(at(0.8, 0))) { $('busy-text').textContent = 'With no clinical questions there is no wait to plot.'; return; }
  let t = `Going from 60% to 90% busy multiplies the wait by ${(at(0.9, 0) / at(0.6, 0)).toFixed(0)} if nothing else changes. `;
  if (!hasPicked()) { $('busy-text').textContent = `${t}Pick a move above and it is added to this chart.`; return; }
  const wins = LOADS.map((l, i) => { const g2 = M.clinicalGap(sw[i][1], sw[i][2]); return g2.minutes > 2 * g2.se ? 1 : g2.minutes < -2 * g2.se ? -1 : 0; });
  const lose = LOADS.filter((_, i) => wins[i] < 0);
  if (!hourOf('pa').shown) t += 'There are no prior authorizations to take off in this mix.';
  else if (!lose.length) t += 'Letting questions go first is at least as good as taking prior authorizations off across this whole range.';
  else if (lose.length === LOADS.length) t += 'With this mix, taking prior authorizations off beats the order rule across this whole range.';
  else t += `Letting questions go first is not always the better move. At ${pct(lose.at(-1))} busy${lose.length > 1 ? ' and below' : ''}, most of the wait is the slip already in someone’s hands, and taking up to an hour of prior authorizations off gives the shorter wait.`;
  $('busy-text').textContent = t;
}
const pct = (l) => `${Math.round(l * 100)}%`;

function drawNow() {
  const l = loadNow();
  $('busy').value = Math.round(l * 100);
  $('busy').setAttribute('aria-valuetext', `${pct(l)} of staff time`);
  $('busy-out').textContent = `This page is set to ${pct(l)} busy. Drag to change it.`;
  const now = $('sweep').querySelector('.now');
  if (!now) return;
  const [m, W, H] = JSON.parse($('sweep').dataset.x);
  const cl = Math.min(LOADS.at(-1), Math.max(LOADS[0], l));
  const x = m.l + ((cl - LOADS[0]) / (LOADS.at(-1) - LOADS[0])) * (W - m.l - m.r);
  now.setAttribute('d', `M${x} ${m.t}V${H - m.b}`);
}

// --- numbers ----------------------------------------------------------------------------

function buildNumbers() {
  $('nums').innerHTML = M.TYPES.map((t) => `<tr><th scope="row"><i class="${t}"></i>${cap(NAMES[t][0])}</th>
    <td><input type="number" data-t="${t}" data-f="perDay" min="${t === 'clinical' ? 1 : 0}" max="${LIMITS[t]}" step="1" aria-label="${cap(NAMES[t][1])} a day"></td>
    <td><input type="number" data-t="${t}" data-f="mean" min="0.5" max="90" step="0.5" aria-label="Minutes for one ${NAMES[t][0]}"></td></tr>`).join('');
  $('nums').addEventListener('change', (e) => {
    const { t, f } = e.target.dataset;
    const lo = f === 'mean' ? 0.5 : t === 'clinical' ? 1 : 0;
    const hi = f === 'mean' ? 90 : LIMITS[t];
    const raw = parseFloat(e.target.value);
    if (!Number.isFinite(raw)) { fillNumbers(); return; }
    freeze();
    state.base.jobs[t][f] = Math.min(hi, Math.max(lo, raw));
    numbersChanged();
  });
  $('staff').addEventListener('change', (e) => {
    const n = Math.round(+e.target.value);
    if (n >= 1) state.base.staff = Math.min(4, n);
    numbersChanged();
  });
  $('rph').addEventListener('change', (e) => { state.base.pharmacistOnly = e.target.checked; numbersChanged(); });
  for (const b of document.querySelectorAll('[data-preset]')) b.addEventListener('click', () => {
    const p = b.dataset.preset;
    state.base = structuredClone(M.DEFAULTS);
    state.volume = 1;
    if (p === 'one') state.base.pharmacistOnly = true;
    // Same minutes of prior authorizations a day, in fewer and longer slips. Mean and spread from the cited study.
    if (p === 'pa64') state.base.jobs.pa = { perDay: 3, mean: 64, cv: 41.6 / 63.8 };
    if (p === 'same') for (const t of M.TYPES) state.base.jobs[t] = { perDay: state.base.jobs[t].perDay, mean: 3, cv: 0.5 };
    numbersChanged();
  });
}

/** Fold the busy slider into the counts, so an edited table row means what it says. */
function freeze() {
  for (const t of M.TYPES) state.base.jobs[t].perDay *= state.volume;
  state.volume = 1;
}

function fillNumbers() {
  const c = cfg();
  for (const i of $('nums').querySelectorAll('input')) i.value = +c.jobs[i.dataset.t][i.dataset.f].toFixed(1);
  $('staff').value = c.staff;
  $('rph').checked = c.pharmacistOnly;
  const l = M.dayLoad(c);
  $('load-text').textContent = `As set, about ${Math.round(l.total)} minutes of work arrive in a day for ${Math.round(l.capacity)} minutes of staff time, ${pct(l.total / l.capacity)} full.${l.total > l.capacity ? ' More arrives than can be done before closing, so people stay late.' : ''}`;
  $('who').textContent = c.staff === 1 ? 'One person works through' : `${cap(people(c.staff))} share`;
}

function drawScenario() {
  const r = state.main;
  if (!Number.isFinite(r[0].mean.clinical)) { $('scenario').textContent = 'There are no clinical questions in this mix.'; return; }
  const late = r[0].late > 30 ? ` People finish ${Math.round(r[0].late)} minutes after closing.` : '';
  const now = `With these numbers a question waits ${min1(r[0].mean.clinical)} minutes.`;
  if (!hasPicked()) { $('scenario').textContent = now + late; return; }
  const ranked = MOVES.slice(1).filter(possible).map((k) => ({ k, w: resultOf(k).mean.clinical })).sort((a, b) => a.w - b.w);
  const name = (k) => ({ extra: `one more person at ${clock(state.extraFrom)}`, first: 'questions first' }[k] ?? `${hourOf(k).text} off`);
  const [one, two] = ranked;
  const lead = M.clinicalGap(resultOf(two.k), resultOf(one.k));
  const level = lead.minutes <= Math.max(2 * lead.se, 0.05);
  $('scenario').textContent = `${now} ${level
    ? `No single move is clearly best. ${cap(name(one.k))} gives ${min1(one.w)} and ${name(two.k)} gives ${min1(two.w)}.`
    : `The best move is ${name(one.k)}, at ${min1(one.w)}. Next is ${name(two.k)}, at ${min1(two.w)}.`}${late}`;
}

// --- studies ---------------------------------------------------------------------------------

const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
const jobId = { main: 0, sweep: 0 };
worker.onmessage = ({ data }) => {
  if (data.id !== jobId[data.kind]) return;
  if (data.kind === 'main') {
    [state.main] = data.out;
    $('base-mean').textContent = min1(state.main[0].mean.clinical);
    $('base-p90').textContent = min1(state.main[0].p90.clinical).replace(/\.\d$/, '') === 'n/a' ? 'n/a' : state.main[0].p90.clinical.toFixed(0);
    drawMoves(); drawPay(); drawSquareText(); drawScenario();
    if (sweepDue) runSweep(); // one heavy job at a time, the visible one first
  } else {
    state.sweep = data.out;
    drawSweep();
  }
  busyMark(data.kind, false);
};
worker.onerror = () => { $('verdict').textContent = 'The simulation could not start in this browser. The drawing above still shows one simulated day.'; };

function busyMark(kind, on) {
  for (const id of kind === 'main' ? ['moves', 'pay', 'verdict', 'scenario'] : ['sweep']) $(id).classList.toggle('stale', on);
}
function runMain() {
  busyMark('main', true);
  const moves = [...MOVES.map((k) => toMove(k)), ...['refill', 'call', 'pa', 'extra'].map((k) => toMove(k, true))];
  worker.postMessage({ kind: 'main', id: ++jobId.main, seed: SEED, days: DAYS, parts: [{ cfg: cfg(), moves }] });
}
function runSweep() {
  sweepDue = false;
  busyMark('sweep', true);
  const l = M.dayLoad(state.base);
  const parts = LOADS.map((load) => ({
    cfg: M.scaleVolume(state.base, l.total ? (load * l.capacity) / l.total : 1),
    moves: [M.NO_MOVE, toMove('pa'), toMove('first')],
  }));
  worker.postMessage({ kind: 'sweep', id: ++jobId.sweep, seed: SEED, days: 400, parts });
}

let sweepDue = false;
function numbersChanged(sweepToo = true) {
  fillNumbers(); newDay(); drawMoves(); drawLanes(); drawSquares(); drawNow();
  if (sweepToo) { sweepDue = true; jobId.sweep++; busyMark('sweep', true); }
  runMain();
}

// --- start --------------------------------------------------------------------------------------

buildMoves(); buildNumbers();
numbersChanged();

$('all').addEventListener('click', () => { MOVES.forEach((k) => state.tried.add(k)); if (state.pick === 'none') choose('first'); else drawMoves(); });
$('prev').addEventListener('click', () => stepQuestion(-1));
$('next').addEventListener('click', () => stepQuestion(1));
$('day-svg').addEventListener('click', (e) => {
  const r = e.target.closest('.slip.clinical');
  if (r) { state.question = +r.dataset.id; placeSlips(); drawLanes(); }
});
$('sq').addEventListener('toggle', drawSquares);
let dragTimer;
$('busy').addEventListener('input', () => {
  const l = M.dayLoad(state.base);
  if (!l.total) return;
  state.volume = ((+$('busy').value / 100) * l.capacity) / l.total;
  drawNow();
  clearTimeout(dragTimer);
  dragTimer = setTimeout(() => numbersChanged(false), 140);
});
let width = innerWidth;
addEventListener('resize', () => {
  if (innerWidth === width) return;
  width = innerWidth;
  buildDay(); drawSquares(); drawSweep();
});
