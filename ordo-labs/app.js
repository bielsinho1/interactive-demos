import * as M from './model.js';

const SEED = 1240; // chosen because the verdict sits close to the limit; see "Is this run special?"
const $ = (id) => document.getElementById(id);
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const minus = (t) => String(t).replace(/^-/, '\u2212');
const n0 = (v) => minus(Math.round(v).toLocaleString('en-US'));
const fx = (d) => (v) => minus(v.toFixed(d).replace(/^-(0\.?0*)$/, '$1')); // no minus zero
const n1 = fx(1), n2 = fx(2), n4 = fx(4);
const words = ['none', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
const dev = (b) => (Math.abs(b) < 0.05 ? 'on target' : `${Math.abs(b).toFixed(1)}% ${b > 0 ? 'high' : 'low'}`);
const short = (id) => M.BY_ID[id].name;

/* ---------- state ---------- */
let seedChain, firstRecord, rawAtStart;
const S = {
  saved: null, draft: null,   // records: last recorded version, and what is on screen
  traces: null, savedTraces: null,
  before: null, now: null,    // evaluations: struck-through values come from `before`
  follow: 'L2', chain: [], broken: 0, tampered: null, sig: null, digest: null,
  zoom: false, moved: null, slipAfter: 'k-peaks', reason: '',
};
const pending = () => M.diff(S.saved, S.draft);

/* ---------- struck-through corrections ---------- */
function fix(get) {
  const a = get(S.now), b = S.before ? get(S.before) : a;
  return a === b ? esc(a) : `<s><span class="sr">crossed out: </span>${esc(b)}</s><span class="new"><span class="sr"> now </span>${esc(a)}</span>`;
}
const reported = (ev) => {
  const c = ev.sample.conc, r = ev.rules.range.range;
  if (c === null || !r) return 'not measurable';
  if (c < r[0]) return `below ${r[0]} ng/mL`;
  if (c > r[1]) return `above ${r[1]} ng/mL`;
  return n1(c) + ' ng/mL';
};
const verdict = (ev) => (ev.accepted ? 'accepted' : 'rejected');

function reasons(ev) {
  const r = ev.rules, out = [];
  if (!r.cals.ok) out.push(`only ${r.cals.pass} of ${r.cals.total} calibrators hold their limit`);
  if (!r.range.ok) out.push(`the calibrated range (${r.range.range ? r.range.range.join(' to ') : 'none'} ng/mL) no longer covers three QC levels`);
  for (const l of r.levels.failing) out.push(`both ${l} QCs are outside 15%`);
  if (!r.total.ok) out.push(`only ${r.total.pass} of 6 QCs are within 15%`);
  return out;
}
const list = (a) => (a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a.at(-1));
const cap = (t) => t[0].toUpperCase() + t.slice(1);

/* ---------- the finding, and the button that makes the move ---------- */
const atMethod = () => M.limitsOf(S.draft, 'L2', 'a')[1] === M.AUTO[1];
const shortcutLimits = () => (atMethod() ? S.back || firstRecord.limits['L2.a'] : [M.limitsOf(S.saved, 'L2', 'a')[0], M.AUTO[1]]);
function drawFinding() {
  const other = M.cloneRecord(S.draft), moved = atMethod(), to = shortcutLimits();
  other.limits['L2.a'] = to;
  const now = S.now, then = M.evaluate(S.traces, other), same = now.sample.conc === then.sample.conc, flips = now.accepted !== then.accepted;
  $('finding').innerHTML = !flips ? `The report is ${verdict(now)}, and the patient's result is ${reported(now)}.`
    : moved ? `One line moved, and this report went from ${verdict(then)} to <strong class="${now.accepted ? '' : 'bad'}">${verdict(now)}</strong>. The patient's result ${same ? 'is still' : 'is now'} ${reported(now)}.`
      : `Moving one line, where a peak ends, turns this report from ${verdict(now)} to ${verdict(then)}. The patient's result ${same ? 'stays' : 'becomes'} ${reported(then)}.`;
  $('shortcut').textContent = moved ? `Put the line back at ${to[1].toFixed(3)}` : `Move the line to ${to[1].toFixed(3)}`;
}
$('shortcut').addEventListener('click', async () => {
  if (recording) return;
  const moved = atMethod(), to = [...shortcutLimits()], was = [...M.limitsOf(S.saved, 'L2', 'a')];
  if (!moved && was[1] !== M.AUTO[1]) S.back = was;
  const record = M.cloneRecord(S.saved);
  record.limits['L2.a'] = to;
  const before = M.evaluate(S.savedTraces, S.saved), changes = M.diff(S.saved, record);
  if (changes.length) await commit(record, S.savedTraces, changes, moved ? 'Put back with the shortcut button on this page' : 'Moved to the method limit with the shortcut button on this page');
  S.draft.limits['L2.a'] = to; // other edits still waiting for a reason are left as they are
  S.before = pending().length ? M.evaluate(S.savedTraces, S.saved) : before;
  S.follow = 'L2'; $('follow').value = 'L2'; S.moved = null;
  refresh();
});

/* ---------- report page ---------- */
function drawSheet() {
  const num = $('go-number'), ver = $('go-verdict');
  num.innerHTML = fix(reported);
  ver.innerHTML = fix(verdict);
  ver.classList.toggle('bad', !S.now.accepted);
  ver.querySelector('.new')?.classList.toggle('bad', !S.now.accepted);
  num.setAttribute('aria-pressed', S.follow === 'S1');
  ver.setAttribute('aria-pressed', S.follow !== 'S1');
  const r = S.now.rules;
  $('basis').textContent = S.now.accepted
    ? `${cap(words[r.total.pass])} of six control samples are within 15%, at least one at each strength. That meets ICH M10, the international guideline (3.3.2).`
    : `${cap(list(reasons(S.now)))}. ICH M10, the international guideline, says to reject the run and test every sample again (3.3.2).`;
  $('qc').innerHTML = `<table><caption>Quality controls (QCs), samples of known strength. Up to 15% off is allowed.</caption>` + [['low', 'L'], ['mid', 'M'], ['high', 'H']].map(([lv, k]) => {
    const q = [1, 2].map((i) => S.now.qcRows.find((z) => z.id === k + i));
    return `<tr><td>${{ low: 'Low', mid: 'Medium', high: 'High' }[lv]}, ${q[0].nominal} ng/mL</td>${q.map((z) => `<td class="${z.ok ? '' : 'bad'}">${z.bias === null ? 'none' : (z.bias >= 0.05 ? '+' : '') + n1(z.bias) + '%'}${z.ok ? '' : '<span class="sr"> out</span>'}</td>`).join('')}<td class="dev">${devStrip(q.map((z) => z.bias).filter((v) => v !== null), 15)}</td></tr>`;
  }).join('') + '</table>';
  const p = pending().length, n = S.chain.length;
  $('trail-note').innerHTML = p
    ? `<strong>${p === 1 ? 'One change has' : p + ' changes have'} no recorded reason.</strong> This page cannot be signed until ${p === 1 ? 'it does' : 'they do'}.`
    : `<a href="#trail">${n} entries in the audit trail</a>${S.broken ? `, and <span class="bad">entry ${S.broken} has been altered</span>` : ''}.`;
  $('sign').querySelector('button').disabled = p > 0 || !M.canHash();
  $('echo').innerHTML = `<b>${esc(reported(S.now))}</b>, run <b class="${S.now.accepted ? '' : 'bad'}">${verdict(S.now)}</b>${p ? ', reason missing' : ''}`;
  drawSignature();
}
function drawSignature() {
  const g = S.sig, el = $('signature');
  $('sign-box').hidden = !!g;
  if (!g) { el.textContent = ''; return; }
  const waiting = S.digest === null, holds = !pending().length && (waiting || g.digest === S.digest);
  el.innerHTML = `${holds ? '' : '<s>'}Signed by ${esc(g.name)}, ${esc(stamp(g.at))}. Meaning: ${esc(g.meaning.toLowerCase())}.${holds ? '' : '</s>'} ` +
    (holds ? waiting ? 'Checking it against the record.' : `Linked to version <span class="hash">${g.digest.slice(0, 12)}</span>.`
      : '<span class="bad">The record has changed since, so this signature no longer covers it.</span>') +
    ' <button type="button" id="unsign">Clear the signature</button>';
  $('unsign').onclick = () => { S.sig = null; drawSignature(); $('sign-box').open = true; $('sign-name').focus(); };
}

/* ---------- deviation strip used in both tables ---------- */
function devStrip(bias, limit, off) {
  const span = 30, x = (v) => 50 + (Math.max(-span, Math.min(span, v)) / span) * 47;
  return `<svg viewBox="0 0 100 20" preserveAspectRatio="none" aria-hidden="true"><path d="M${x(-limit)} 3V17M${x(limit)} 3V17" stroke="#4a5561" stroke-width="1" vector-effect="non-scaling-stroke"/><path d="M${x(-limit)} 10H${x(limit)}" stroke="#c3ccd5" vector-effect="non-scaling-stroke"/>${[].concat(bias).map((b) => { const bad = Math.abs(b) > limit + 1e-9; return `<path d="M${x(b)} 10h.01" stroke="${bad ? '#b8152f' : off ? '#8b96a1' : '#12171d'}" stroke-width="9" stroke-linecap="${bad ? 'square' : 'round'}" vector-effect="non-scaling-stroke"/>`; }).join('')}</svg>`;
}

/* ---------- thread rows ---------- */
const setVal = (id, html) => { $(id).querySelector('.val').innerHTML = html; };
function drawRows() {
  const id = S.follow, meta = M.BY_ID[id], ev = S.now, me = ev.inj[id];
  const top = $('k-top');
  // 1. what the report rests on
  if (id === 'S1') {
    top.querySelector('.what').textContent = 'Reported result';
    setVal('k-top', `${fix((e) => (e.sample.conc === null ? 'no value' : n2(e.sample.conc) + ' ng/mL'))}, reported to one decimal`);
    top.querySelector('.open').innerHTML = `<p>A study sample takes no part in the acceptance rules. Its number can move and the run stays accepted, or the run can fail while its number stays put. To see the second case, follow <button type="button" data-follow="L2">${verdict(ev)}</button>.</p>`;
  } else {
    top.querySelector('.what').textContent = 'Verdict';
    setVal('k-top', `${fix((e) => `${e.rules.total.pass} of 6`)} controls within 15%`);
    const r = ev.rules, mark = (o) => (o.ok ? 'Met.' : '<strong class="bad">Not met.</strong>');
    top.querySelector('.open').innerHTML = `<p>Quality controls (QCs) are samples of known strength, run beside the patient's to check the lab.</p><table>
      <tr><th scope="col">Follow</th><th scope="col">Nominal</th><th scope="col">Found</th><th scope="col">Deviation</th><th scope="col"><span class="sr">Plot</span></th></tr>
      ${[...ev.qcRows].sort((a, b) => a.nominal - b.nominal).map((q) => `<tr><td><button type="button" data-follow="${q.id}" ${q.id === id ? 'aria-current="true" style="font-weight:600"' : ''}>${q.name}</button></td><td>${q.nominal}</td><td>${q.conc === null ? 'none' : n2(q.conc)}</td><td class="${q.ok ? '' : 'bad'}">${q.bias === null ? 'none' : dev(q.bias) + (q.ok ? '' : ', out')}</td><td class="dev">${q.bias === null ? '' : devStrip(q.bias, 15)}</td></tr>`).join('')}</table>
      <ul class="rules"><li>At least two thirds of all QCs within 15%: ${r.total.pass} of ${r.total.total}. ${mark(r.total)}</li>
      <li>At least half at each level: low ${r.levels.byLevel.low.pass} of 2, medium ${r.levels.byLevel.mid.pass} of 2, high ${r.levels.byLevel.high.pass} of 2. ${mark(r.levels)}</li>
      <li>At least 75% of calibrators within 15% (20% at the lowest), over six levels or more: ${r.cals.pass} of ${r.cals.total}. ${mark(r.cals)}</li>
      <li>Calibrated range covers all three QC levels: ${r.range.range ? r.range.range.join(' to ') + ' ng/mL' : 'no curve'}. ${mark(r.range)}</li></ul>
      <p>Compared before rounding, so 15.04% fails even though it prints as 15.0%.</p>`;
  }
  // 2. back-calculation
  const found = (e) => { const x = e.inj[id]; return x.conc === null ? 'no value' : n2(x.conc) + ' ng/mL'; };
  const off = (e) => { const x = e.inj[id]; return x.bias === null ? '' : dev(x.bias); };
  if (meta.kind === 'blank') {
    setVal('k-back', 'none for a blank');
    $('k-back').querySelector('.open').innerHTML = '<p>A blank has no internal standard, so there is no ratio to turn into a concentration. Its response is compared directly with the lowest calibrator.</p>';
  } else {
    setVal('k-back', fix(found) + (meta.nominal ? `, ${fix(off)}` : ''));
    const f = ev.fit;
    $('k-back').querySelector('.open').innerHTML = f ? `<p>Back-calculation turns the reading into a concentration: take the ratio, subtract the curve's intercept, divide by its slope.</p>
      <p class="eq">(${n4(me.ratio)} ${f.intercept < 0 ? '+' : '\u2212'} ${Math.abs(f.intercept).toFixed(5)}) / ${f.slope.toFixed(5)} = ${n2(me.conc)} ng/mL</p>` +
      (meta.nominal ? `<p>${esc(meta.name)} was prepared at ${meta.nominal} ng/mL, so it reads ${dev(me.bias)}.</p>` : '') : '<p>No curve can be fitted.</p>';
  }
  // 3. curve
  const line = (e) => (e.fit ? `ratio = ${e.fit.slope.toFixed(5)} \u00d7 conc ${e.fit.intercept < 0 ? '\u2212' : '+'} ${Math.abs(e.fit.intercept).toFixed(5)}` : 'no curve');
  setVal('k-curve', fix((e) => (e.fit ? 'slope ' + e.fit.slope.toFixed(5) : 'no curve')));
  $('k-curve').querySelector('.open').innerHTML = `<p>The line that links a reading to a concentration, fitted by least squares with each point weighted by 1/conc\u00b2 so the low end counts as much as the high end.</p><p class="eq">${line(ev)}</p><p>${ev.fit ? ` Weighted r\u00b2 ${ev.fit.r2.toFixed(4)}.` : ''}</p><div class="curve"></div>`;
  if ($('k-curve').open) drawCurve();
  // 4. calibrators
  const badCals = ev.calRows.filter((c) => !c.ok && !c.excluded), outCals = ev.calRows.filter((c) => c.excluded);
  setVal('k-cals', `${fix((e) => `${e.used} of 8`)} in the fit` + (badCals.length ? `, <span class="bad">${badCals.length} outside its limit</span>` : ''));
  const calNote = outCals.length
    ? outCals.map((c) => {
      const was = M.evaluate(S.traces, { ...S.draft, excluded: S.draft.excluded.filter((x) => x !== c.id) }).calRows.find((x) => x.id === c.id);
      return was.ok ? `With ${c.nominal} ng/mL in the fit it reads ${dev(was.bias)}, inside its limit, so M10 gives no ground for leaving it out.`
        : `With ${c.nominal} ng/mL in the fit it reads ${dev(was.bias)}, outside its limit. M10 says to reject it and fit again.`;
    }).join(' ')
    : badCals.length ? 'M10 says to reject a calibrator that misses its limit and fit again without it.' : 'M10 rejects a calibrator that misses its limit. All eight hold here, so leaving one out would need another reason.';
  const calBox = $('k-cals').querySelector('.open');
  const focused = document.activeElement?.dataset?.cal;
  calBox.innerHTML = `<p>Calibrators are samples of known strength used to draw the line. Untick one to leave it out. It still counts against the 75%.</p><table>
    <tr><th scope="col">In the fit</th><th scope="col">Ratio</th><th scope="col">Found</th><th scope="col">Deviation</th><th scope="col"><span class="sr">Plot</span></th></tr>
    ${ev.calRows.map((c) => `<tr><td><label><input type="checkbox" data-cal="${c.id}" ${c.excluded ? '' : 'checked'}> ${c.nominal} ng/mL</label></td><td>${n4(ev.inj[c.id].ratio)}</td><td>${c.conc === null ? 'none' : n2(c.conc)}</td><td class="${!c.ok && !c.excluded ? 'bad' : ''}">${c.bias === null ? 'none' : dev(c.bias)}</td><td class="dev">${c.bias === null ? '' : devStrip(c.bias, c.limit, c.excluded)}</td></tr>`).join('')}</table>
    <p style="margin-top:10px">${calNote}</p>`;
  if (focused) calBox.querySelector(`[data-cal="${focused}"]`)?.focus();
  // 5. ratio
  const ratio = (e) => { const x = e.inj[id]; return x.ratio === null ? `analyte area ${n0(x.a.area)}` : n4(x.ratio); };
  setVal('k-ratio', fix(ratio));
  $('k-ratio').querySelector('.open').innerHTML = `<p>The drug's peak area over that of the internal standard, a marker added in the same amount to every vial so that losses cancel out.</p>${me.ratio === null ? '' : `<p class="eq">${n0(me.a.area)} / ${n0(me.s.area)} = ${n4(me.ratio)}</p>`}<p> Each area is the sum of trapezoids between two limits, above a straight baseline drawn from one limit to the other.</p>`;
}

function drawCurve() {
  const box = $('k-curve').querySelector('.curve'), ev = S.now;
  if (!box || !ev.fit) return;
  const W = Math.min(640, box.clientWidth || 340), H = Math.round(Math.max(240, W * 0.5)), L = 52, R = 14, T = 12, B = 42;
  const lx = (c) => L + ((Math.log10(c) - Math.log10(0.7)) / (Math.log10(150) - Math.log10(0.7))) * (W - L - R);
  const ry = [0.01, 4], ly = (r) => T + (1 - (Math.log10(r) - Math.log10(ry[0])) / (Math.log10(ry[1]) - Math.log10(ry[0]))) * (H - T - B);
  let d = '';
  for (let i = 0; i <= 60; i++) { const c = 0.7 * (150 / 0.7) ** (i / 60), r = ev.fit.slope * c + ev.fit.intercept; if (r > ry[0] && r < ry[1]) d += `${d ? 'L' : 'M'}${lx(c).toFixed(1)} ${ly(r).toFixed(1)}`; }
  const me = ev.inj[S.follow], on = me.conc !== null && me.conc > 0.7 && me.conc < 150 && me.ratio > ry[0] && me.ratio < ry[1];
  const xt = [1, 2, 5, 10, 25, 50, 100], yt = [0.01, 0.1, 1];
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="Calibration curve on logarithmic axes. ${on ? `${short(S.follow)}: ratio ${n4(me.ratio)} reads as ${n2(me.conc)} ng/mL.` : ''}">
    ${xt.map((c) => `<path class="tick" d="M${lx(c)} ${T}V${H - B}"/><text x="${lx(c)}" y="${H - B + 17}" text-anchor="middle">${c}</text>`).join('')}
    ${yt.map((r) => `<path class="tick" d="M${L} ${ly(r)}H${W - R}"/><text x="${L - 7}" y="${ly(r) + 4}" text-anchor="end">${r}</text>`).join('')}
    <text class="plain" x="${W - R}" y="${H - 6}" text-anchor="end">ng/mL, log scale</text><text class="plain" x="${L + 6}" y="${T + 12}">area ratio, log scale</text>
    <path d="${d}" class="trace"/>
    ${ev.calRows.map((c) => `<circle cx="${lx(c.nominal)}" cy="${ly(ev.inj[c.id].ratio)}" r="4.5" fill="${c.excluded ? '#fdfeff' : '#12171d'}" stroke="${c.excluded ? '#4a5561' : '#fdfeff'}" stroke-width="1.5"><title>${c.nominal} ng/mL, ratio ${n4(ev.inj[c.id].ratio)}</title></circle>`).join('')}
    ${on ? `<path d="M${L} ${ly(me.ratio)}H${lx(me.conc)}V${H - B}" fill="none" stroke="#1c3fae" stroke-width="2"/><path d="M${lx(me.conc) - 4} ${H - B - 8}l4 8l4 -8" fill="none" stroke="#1c3fae" stroke-width="2"/>` : ''}</svg>`;
}

/* ---------- chromatogram ---------- */
const chart = { built: false };
const svgEl = (tag, at = {}, parent) => {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const k in at) e.setAttribute(k, at[k]);
  if (parent) parent.append(e);
  return e;
};
function buildChart() {
  const svg = svgEl('svg', { role: 'group', 'aria-label': 'Chromatogram with movable integration limits' }, $('chart'));
  svg.innerHTML = `<defs><pattern id="hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(38)"><path d="M0 0V5" stroke="#1c3fae" stroke-width="1.5"/></pattern><pattern id="hatch-bad" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)"><path d="M0 0V5" stroke="#b8152f" stroke-width="2.4"/></pattern><clipPath id="clip-a"><rect/></clipPath><clipPath id="clip-s"><rect/></clipPath></defs>`;
  chart.svg = svg;
  chart.back = svgEl('g', {}, svg);
  chart.panels = {};
  for (const ch of ['a', 's']) {
    const g = svgEl('g', {}, svg), c = svgEl('g', { 'clip-path': `url(#clip-${ch})` }, g);
    const p = { fill: svgEl('path', { class: 'fill' }, c), trace: svgEl('path', { class: 'trace' }, c), base: svgEl('path', { class: 'base' }, c), ghost: [svgEl('path', { class: 'ghost' }, g), svgEl('path', { class: 'ghost' }, g)], axis: svgEl('path', { class: 'axis' }, g), name: svgEl('text', { class: 'plain' }, g), scale: svgEl('text', {}, g), rt: svgEl('text', { 'text-anchor': 'middle' }, g), note: svgEl('text', { class: 'plain' }, g), h: [] };
    for (const side of [0, 1]) {
      const h = svgEl('g', { class: 'handle', tabindex: 0, role: 'slider', 'aria-orientation': 'horizontal', 'aria-valuemin': M.TIMES[2], 'aria-valuemax': M.TIMES[M.GRID.n - 3], 'aria-label': `${side ? 'Right' : 'Left'} limit, ${ch === 'a' ? 'analyte' : 'internal standard'}, minutes` }, g);
      h.parts = { hit: svgEl('rect', { class: 'hit' }, h), line: svgEl('line', {}, h), ring: svgEl('rect', { class: 'ring', rx: 3 }, h), grip: svgEl('path', { class: 'grip' }, h), text: svgEl('text', { 'text-anchor': side ? 'start' : 'end' }, h) };
      h.addEventListener('pointerdown', (e) => { e.preventDefault(); h.setPointerCapture(e.pointerId); h.focus({ preventScroll: true }); h.classList.add('on'); chart.grab = tAt(e) - M.limitsOf(S.draft, S.follow, ch)[side]; });
      h.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false }); // a finger on the limit drags it, elsewhere it scrolls
      h.addEventListener('pointermove', (e) => { if (h.hasPointerCapture(e.pointerId)) moveLimit(ch, side, tAt(e) - chart.grab); });
      for (const n of ['pointerup', 'pointercancel']) h.addEventListener(n, () => h.classList.remove('on'));
      h.addEventListener('keydown', (e) => {
        const v = M.limitsOf(S.draft, S.follow, ch)[side], st = M.GRID.step;
        const by = { ArrowLeft: -st, ArrowDown: -st, ArrowRight: st, ArrowUp: st, PageDown: -5 * st, PageUp: 5 * st, Home: -9, End: 9 }[e.key];
        if (by === undefined) return;
        e.preventDefault(); moveLimit(ch, side, v + (e.shiftKey ? 5 * by : by));
      });
      p.h.push(h);
    }
    chart.panels[ch] = p;
  }
  chart.sweep = svgEl('g', {}, svg);
}
const tAt = (e) => { const r = chart.svg.getBoundingClientRect(); return chart.t(e.clientX - r.left); };
function moveLimit(ch, side, t) {
  const lim = [...M.limitsOf(S.draft, S.follow, ch)], gap = 6;
  let i = M.indexAt(t);
  const o = M.indexAt(lim[1 - side]);
  i = side ? Math.max(o + gap, Math.min(M.GRID.n - 3, i)) : Math.min(o - gap, Math.max(2, i));
  if (M.TIMES[i] === lim[side]) return;
  lim[side] = M.TIMES[i];
  startEdit('k-peaks');
  S.draft.limits[S.follow + '.' + ch] = lim;
  S.moved = { ch, side, id: S.follow };
  refresh();
}
let sweepKey = '', sweepOut = [];
function drawChart() {
  if (!chart.svg) buildChart();
  const W = Math.max(280, $('chart').clientWidth), phone = W < 480;
  const Ha = phone ? 196 : Math.max(160, Math.min(300, innerHeight - 680)), Hs = phone ? 62 : 58;
  const T = 22, gapY = 40, yA = T + Ha, yS = yA + gapY + Hs, H = yS + 44;
  const L = 2, R = W - 2, x = (t) => L + ((t - 1.8) / 0.8) * (R - L);
  chart.t = (px) => 1.8 + ((px - L) / (R - L)) * 0.8;
  chart.svg.setAttribute('viewBox', `0 0 ${W} ${H}`); chart.svg.setAttribute('height', H);
  const id = S.follow, tr = S.traces.find((t) => t.id === id), me = S.now.inj[id], meta = M.BY_ID[id];
  chart.back.innerHTML = [1.8, 1.9, 2, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6].map((t, i) => {
    if (phone && i % 2) return '';
    const a = i === 0 ? 'start' : i === 8 ? 'end' : 'middle';
    return `<path class="tick" d="M${x(t)} ${T + 14}V${yA}M${x(t)} ${yS - Hs}V${yS + 24}"/><text x="${x(t)}" y="${yS + 37}" text-anchor="${a}">${t.toFixed(1)}${i === 8 ? ' min' : ''}</text>`;
  }).join('');
  const put = (ch, y0, h) => {
    const p = chart.panels[ch], y = ch === 'a' ? tr.analyte : tr.is, area = ch === 'a' ? me.a : me.s, lim = M.limitsOf(S.draft, id, ch);
    const peak = Math.max(...y), floor = Math.min(...y) * 0.6;
    const topOf = ch === 'a' ? Math.max(700, S.zoom ? floor + (peak - floor) * 0.16 : peak) : Math.max(3000, peak);
    const Y = (v) => y0 - ((v - floor) / (topOf - floor)) * (h - 16);
    const clip = chart.svg.querySelector(`#clip-${ch} rect`);
    for (const [k, v] of [['x', 0], ['y', y0 - h], ['width', W], ['height', h + 1]]) clip.setAttribute(k, v);
    const i0 = M.indexAt(lim[0]), i1 = M.indexAt(lim[1]);
    p.trace.setAttribute('d', y.map((v, i) => `${i ? 'L' : 'M'}${x(M.TIMES[i]).toFixed(1)} ${Y(v).toFixed(1)}`).join(''));
    let d = `M${x(lim[0])} ${Y(area.b0)}`;
    for (let i = i0; i <= i1; i++) d += `L${x(M.TIMES[i]).toFixed(1)} ${Y(y[i]).toFixed(1)}`;
    p.fill.setAttribute('d', d + `L${x(lim[1])} ${Y(area.b1)}Z`);
    p.base.setAttribute('d', `M${x(lim[0])} ${Y(area.b0)}L${x(lim[1])} ${Y(area.b1)}`);
    p.axis.setAttribute('d', `M${L} ${y0}H${R}`);
    const txt = (e, X, Yy, s) => { e.setAttribute('x', X); e.setAttribute('y', Yy); e.textContent = s; };
    txt(p.name, L, y0 - h + (ch === 'a' ? 2 : 6), ch === 'a' ? (phone ? 'The drug' : 'The drug (analyte), counts') : phone ? 'Marker' : 'Internal standard, counts');
    txt(p.scale, L, y0 - h + (ch === 'a' ? 19 : 22), (W < 330 ? '' : ch === 'a' && S.zoom ? 'top ' : 'peak ') + n0(ch === 'a' && S.zoom ? topOf : peak));
    let ap = i0; for (let i = i0; i <= i1; i++) if (y[i] > y[ap]) ap = i;
    const real = peak > floor + 600;
    txt(p.rt, x(M.TIMES[ap]), y0 - h + (ch === 'a' ? 2 : 6), real && !(phone && ch === 's') ? M.TIMES[ap].toFixed(2) : '');
    const showNote = ch === 'a' && (meta.kind === 'qc' || meta.kind === 'sample') && meta.nominal !== 40 && meta.nominal !== 75 && id !== 'S1';
    txt(p.note, x(2.262), Y(Math.min(topOf * 0.62, Math.max(...y.slice(90, 106)))) - (S.zoom ? 12 : 16), showNote ? (phone ? 'late shoulder' : 'late shoulder, another compound') : '');
    [0, 1].forEach((side) => {
      const h1 = p.h[side], q = h1.parts, X = x(lim[side]), saved = M.limitsOf(S.saved, id, ch)[side];
      const yt = y0 - h + (ch === 'a' ? 10 : 12);
      const set = (e, o) => { for (const k in o) e.setAttribute(k, o[k]); };
      set(q.line, { x1: X, x2: X, y1: yt, y2: y0 });
      set(q.hit, { x: side ? X - 10 : X - 26, y: yt - 6, width: 36, height: y0 - yt + 26 });
      set(q.ring, { x: X - 11, y: y0 - 3, width: 22, height: 24 });
      q.grip.setAttribute('d', `M${X} ${y0}l8 8v10h-16v-10z`);
      const flipIn = side ? X > W - 46 : X < 46;
      q.text.setAttribute('text-anchor', (side === 1) !== flipIn ? 'start' : 'end');
      txt(q.text, X + ((side === 1) !== flipIn ? 12 : -12), y0 + 17, lim[side].toFixed(3));
      set(h1, { 'aria-valuenow': lim[side], 'aria-valuetext': `${lim[side].toFixed(3)} minutes, run ${verdict(S.now)}` });
      p.ghost[side].setAttribute('d', saved !== lim[side] ? `M${x(saved)} ${yt}V${y0}` : '');
    });
    return y0;
  };
  put('a', yA, Ha); put('s', yS - 0, Hs);
  chart.foot = { x: x(M.limitsOf(S.draft, id, 'a')[1]), y: yA };
  // where, along the time axis, would the limit being moved change the verdict?
  const mv = S.moved && S.moved.id === id ? (S.moved.ch === 'a' ? S.moved : null) : { ch: 'a', side: 1, id };
  chart.sweep.innerHTML = '';
  chart.flip = null;
  if (mv) {
    const other = M.cloneRecord(S.draft), lim = M.limitsOf(S.draft, id, 'a');
    other.limits[id + '.a'] = [mv.side, lim[1 - mv.side]];
    const key = JSON.stringify([id, other]);
    if (key !== sweepKey) { sweepKey = key; sweepOut = M.sweep(S.traces, S.draft, id, 'a', mv.side).out; }
    const bad = sweepOut.filter((o) => !o.ok).length;
    if (bad && bad < sweepOut.length) {
      const w = (R - L) * (M.GRID.step / 0.8);
      let runs = [], cur = null;
      for (const o of sweepOut) { if (cur && cur.ok === o.ok) cur.b = o.t; else runs.push(cur = { ok: o.ok, a: o.t, b: o.t }); }
      const yy = T + 1;
      chart.sweep.innerHTML = runs.map((r) => (r.ok ? '' : `<rect class="verdict-bad" x="${x(r.a) - w / 2}" y="${yy + 18}" width="${x(r.b) - x(r.a) + w}" height="7"/>`)).join('');
      const wide = runs.filter((r) => !r.ok).sort((p, q) => q.b - q.a - (p.b - p.a))[0], mid = Math.max(44, Math.min(W - 44, (x(wide.a) + x(wide.b)) / 2));
      chart.sweep.innerHTML += `<text class="plain bandname" x="${mid}" y="${yy + 40}" text-anchor="middle">run rejected</text>`;
      chart.flip = { side: mv.side, bad: runs.filter((r) => !r.ok) };
    } else chart.flip = { side: mv.side, none: true };
  }
}

/* ---------- the sentence under the chromatogram ---------- */
function drawResult() {
  const id = S.follow, a = S.before, b = S.now, meta = M.BY_ID[id], me = b.inj[id];
  const out = [];
  const changed = a && (a.accepted !== b.accepted || Math.abs((a.inj[id].a.area) - me.a.area) > 1e-6 || a.sample.conc !== b.sample.conc || Math.abs(a.inj[id].s.area - me.s.area) > 1e-6 || a.inj[id].conc !== me.conc);
  if (!changed) {
    if (id === 'L2') {
      const lim = M.limitsOf(S.draft, 'L2', 'a');
      if (lim[1] !== M.AUTO[1] || lim[0] !== M.AUTO[0]) out.push(`${S.chain.length <= 2 ? 'Analyst 1 ended this peak' : 'This peak ends'} at ${lim[1].toFixed(3)} min. The method's own limit is ${M.AUTO[1].toFixed(3)}.`);
      out.push(`QC low 2 reads ${dev(me.bias)}, ${M.within(me.bias, 15) ? 'inside' : 'outside'} the 15% allowed. The other low QC reads ${dev(b.inj.L1.bias)}${M.within(b.inj.L1.bias, 15) ? '.' : ' and is already out, so the run hangs on this one.'}`);
    } else if (id === 'S1') out.push('This is the vial behind the reported number. Moving its limits changes the number and leaves the verdict alone.');
    else if (meta.kind === 'blank') out.push('Plasma with nothing added. What remains between the limits is noise, plasma background and any carryover.');
    else out.push(`${meta.name}${me.bias === null ? '.' : ` reads ${dev(me.bias)}.`} The run is ${verdict(b)}.`);
  } else {
    if (meta.nominal && me.bias !== null && Math.abs(a.inj[id].bias - me.bias) > 0.049) out.push(`${meta.name} went from ${dev(a.inj[id].bias)} to ${dev(me.bias)}.`);
    const w0 = M.limitsOf(S.saved, id, 'a'), w1 = M.limitsOf(S.draft, id, 'a');
    if (w1[0] <= w0[0] && w1[1] >= w0[1] && w1[1] - w1[0] > w0[1] - w0[0] && me.a.area < a.inj[id].a.area && S.traces === S.savedTraces) out.push('The cut got wider and the area got smaller, because the baseline is drawn from limit to limit and ending on higher ground tilts it up.');
    if (a.accepted !== b.accepted) out.push(b.accepted ? `<strong>The run is now accepted</strong>, with ${words[b.rules.total.pass]} of six QCs within 15%.${meta.kind === 'qc' && !M.within(me.bias, 15) ? ` This one is still out. The other ${{ low: 'low', mid: 'medium', high: 'high' }[meta.level]} QC now reads ${dev(b.qcRows.find((q) => q.level === meta.level && q.id !== id).bias)} and carries the level.` : ''}` : `${cap(list(reasons(b)))}, so <strong class="bad">the run is now rejected.</strong>`);
    else out.push(`The run is still ${verdict(b)}.`);
    if (a.sample.conc === b.sample.conc) out.push(`The reported ${reported(b)} is identical to the last digit${a.accepted !== b.accepted ? ', so nothing in the number would tell a reader' : ''}.`);
    else if (a.sample.conc !== null && b.sample.conc !== null) out.push(`The reported concentration went from ${n2(a.sample.conc)} to ${n2(b.sample.conc)} ng/mL.`);
    if (chart.flip) {
      const side = chart.flip.side ? 'right' : 'left';
      if (chart.flip.none) out.push(`No position of the ${side} limit would change the verdict.`);
      else out.push(`Anywhere under the red band, the ${side} limit gets the run rejected.`);
    }
  }
  const el = $('result'), html = out.join(' ');
  if (el.innerHTML !== html) el.innerHTML = html;
}

/* ---------- raw file ---------- */
function drawRaw() {
  const c = S.now.carryover, lab = S.draft.lab, v = c.analyte;
  const cutKey = (sid) => String(M.limitsOf(S.draft, sid, 'a'));
  $('cut-all').disabled = M.SEQUENCE.every((s) => cutKey(s.id) === cutKey(S.follow));
  $('carry-out').textContent = (lab.carry * 100).toFixed(2) + '%';
  $('carry').value = (lab.carry * 100).toFixed(2);
  const sid = $('spike-id').value, sp = Math.round((lab.spike[sid] || 0) * 100);
  $('spike').value = sp; $('spike-out').textContent = (sp > 0 ? '+' : '') + minus(sp) + '%';
  $('blank-note').innerHTML = `A blank, plasma with no drug, injected after the strongest calibrator responds at ${v < 0.5 ? 'under 1%' : v.toFixed(1) + '%'} of the weakest one. ` +
    (v <= 20 ? 'M10 allows up to 20% in validation (3.2.6).' : '<strong class="bad">M10 allows up to 20% in validation (3.2.6).</strong> In a study run it asks for the effect to be assessed, then reduced or justified (3.3.1), so this alone does not reject the run.') +
    ` QC low 2 follows a strong sample and reads ${S.now.inj.L2.bias === null ? 'no value' : dev(S.now.inj.L2.bias)}. <button type="button" data-follow="B2">Look at the blank</button>`;
}
const known = new WeakMap(); // raw traces already hashed, so putting a change back shows its hash at once
let hashTimer = 0, url = null, hashJob = 0;
function rehash() {
  clearTimeout(hashTimer);
  hashJob++; // whatever is still being hashed is already out of date
  if (known.has(S.traces)) { showHash(known.get(S.traces)); return; }
  hashTimer = setTimeout(async () => {
    const job = hashJob, traces = S.traces;
    if (!M.canHash()) {
      $('raw-hash').textContent = 'This browser only computes hashes on https or localhost, so none are shown here.';
      $('raw-dl-note').textContent = '';
      return;
    }
    const h = await M.sha256(M.rawFile(traces));
    known.set(traces, h);
    if (job === hashJob) showHash(h);
  }, 120);
}
function showHash(h) {
  $('raw-hash').innerHTML = h === rawAtStart
    ? `SHA-256 <span class="hash">${h}</span>. Same as at acquisition.`
    : `SHA-256 <s class="hash">${rawAtStart}</s> <span class="hash bad">${h}</span>. <strong class="bad">This is no longer the file that was acquired.</strong>`;
  $('raw-dl-note').textContent = 'and compute its SHA-256 yourself. It will match the line above.';
  placeLine();
}
// The file is built when asked for, so it is always the one on screen.
$('raw-dl').addEventListener('click', () => {
  if (url) URL.revokeObjectURL(url);
  url = URL.createObjectURL(new Blob([M.rawFile(S.traces)], { type: 'text/csv' }));
  $('raw-dl').href = url;
});

/* ---------- slip: reason for the change ---------- */
const slip = document.createElement('form');
slip.id = 'slip'; slip.autocomplete = 'off'; slip.setAttribute('aria-label', 'Change waiting for a reason');
slip.innerHTML = `<ul></ul><label>Reason for the change <input type="text" maxlength="160"></label><p class="hintline"></p><div class="acts"><button class="go" type="submit">Record the change</button><button type="button" class="undo">Put it back</button></div>`;
function drawSlip() {
  const d = pending();
  if (!d.length) { slip.remove(); return; }
  const host = $(S.slipAfter), anchor = S.slipAfter === 'k-peaks' ? $('result') : S.slipAfter === 'k-raw' ? $('blank-note') : S.slipAfter === 'cut-all' ? $('cut-all').parentNode : host.querySelector('.open');
  if (slip.previousElementSibling !== anchor) { anchor.after(slip); slip.querySelector('input').value = ''; slip.querySelector('.hintline').textContent = ''; }
  slip.querySelector('ul').innerHTML = d.map((e) => {
    const long = e.old.length > 60;
    return `<li>${esc(e.field)}: ` + (long ? `<span class="long">old and new limits will be listed in full</span>` : `<s>${esc(e.old)}</s><span class="new">${esc(e.new)}</span>`) + '</li>';
  }).join('');
}
let recording = false;
/** Append changes to the trail and make `record` the recorded version. Edits made meanwhile stay pending. */
async function commit(record, traces, changes, reason) {
  recording = true;
  let chain = S.chain;
  const raw = M.canHash() ? await M.sha256(M.rawFile(traces)) : 'not computed';
  if (M.canHash()) known.set(traces, raw);
  for (const c of changes) chain = await M.append(chain, { at: new Date().toISOString(), who: 'You, in this browser', field: c.field, old: c.old, new: c.new, reason, raw });
  S.chain = chain; S.saved = record; S.savedTraces = traces;
  recording = false;
  seal();
  await verify();
}
slip.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (recording) return;
  const input = slip.querySelector('input'), reason = input.value.trim();
  if (!reason) { slip.querySelector('.hintline').textContent = 'The trail will not take a change without a reason.'; input.focus(); return; }
  await commit(M.cloneRecord(S.draft), S.traces, pending(), reason);
  input.value = '';
  slip.remove();
  refresh();
  document.querySelector('#trail-note a')?.focus({ preventScroll: true });
});
slip.querySelector('.undo').addEventListener('click', () => {
  if (recording) return;
  S.draft = M.cloneRecord(S.saved); S.traces = S.savedTraces; S.before = null; S.moved = null;
  refresh(true);
  $('follow').focus({ preventScroll: true });
});

/** Called before any edit: freezes the last recorded evaluation as the one to strike through. */
function startEdit(where) {
  if (!pending().length) S.before = M.evaluate(S.savedTraces, S.saved);
  S.slipAfter = where;
}

/* ---------- audit trail ---------- */
const stamp = (iso) => iso.slice(0, 10) + ' ' + iso.slice(11, 19) + ' UTC';
async function verify() { S.broken = M.canHash() ? await M.firstBroken(S.chain) : 0; }
function drawTrail() {
  $('entries').innerHTML = S.chain.map((e) => `<li class="${S.broken && e.n >= S.broken ? 'broken' : ''}"><span class="n">${e.n}</span><div>
    <p>${esc(e.field)}: ${e.old === 'none' ? '' : `<s>${esc(e.old)}</s>`}${esc(e.new)}</p><p>Reason: ${esc(e.reason)}</p>
    <p class="meta">${esc(e.who)}, ${stamp(e.at)}</p>${e.hash ? `<p class="hash">${e.hash.slice(0, 24)} follows ${/^0+$/.test(e.prev) ? 'nothing' : e.prev.slice(0, 12)}</p>` : ''}</div></li>`).join('');
  const el = $('chain');
  el.className = S.broken ? 'bad' : '';
  el.textContent = !M.canHash() ? 'Entries are not hashed here, because this browser only allows it on https or localhost.'
    : S.broken ? `Entry ${S.broken} does not match its own hash. Someone changed it after it was written, and nothing from there on can be trusted.`
      : 'Each entry has a hash that covers it and the entry before. All match.';
  const t = $('tamper');
  t.hidden = !M.canHash();
  $('tamper-note').textContent = S.tampered ? el.textContent : '';
  $('trail-sum').textContent = `Audit trail, ${S.chain.length} entries${S.broken ? `. Entry ${S.broken} has been altered` : ''}`;
  t.textContent = S.tampered ? 'Undo the secret edit' : 'Rewrite the reason in entry 2 in secret';
}
$('tamper').addEventListener('click', async () => {
  if (recording) return;
  const c = S.chain.map((e) => ({ ...e }));
  if (S.tampered) { c[1].reason = S.tampered; S.tampered = null; } else { S.tampered = c[1].reason; c[1].reason = 'Routine correction'; }
  S.chain = c;
  const sealed = seal();
  await verify(); drawTrail(); await sealed; drawSheet(); placeLine();
});

/* ---------- signing: 11.50 name, time, meaning; 11.70 link to the record ---------- */
// Called only when the recorded state changes (a recorded change, a tampered entry, a restart).
// Trying things out, or putting them back, leaves the recorded state and therefore the digest alone.
const compute = M.latest((...a) => M.recordDigest(...a), (d) => { S.digest = d; drawSignature(); });
function seal() {
  S.digest = null;
  return M.canHash() ? compute(M.cloneRecord(S.saved), S.savedTraces, S.chain) : Promise.resolve();
}
$('sign').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('sign-name').value.trim();
  if (!name || pending().length) return;
  if (S.digest === null) await seal();
  if (S.digest === null || pending().length) return;
  S.sig = { name, meaning: $('sign-meaning').value, at: new Date().toISOString(), digest: S.digest };
  drawSignature(); $('unsign').focus();
});

/* ---------- other runs ---------- */
$('simulate').addEventListener('click', () => {
  const btn = $('simulate'), N = 1000, c = { up: 0, down: 0, pass: 0, same: 0 };
  btn.disabled = true;
  let s = 1;
  const work = () => {
    for (const end = performance.now() + 12; s <= N && performance.now() < end; s++) {
      const r = M.compareCut(s);
      if (r.auto) c.pass++;
      if (r.sampleSame) c.same++;
      if (!r.auto && r.cut) c.up++;
      if (r.auto && !r.cut) c.down++;
    }
    if (s <= N) { btn.textContent = `Drawing, ${s} of 1,000`; setTimeout(work); return; }
    btn.textContent = 'Drawn'; 
    const flips = c.up + c.down;
    $('simulated').innerHTML = `The one cut changed the verdict in <strong>${flips} of 1,000 runs</strong>: ${c.up} went from rejected to accepted and ${c.down} the other way. ${c.pass} pass with the method's limits. The reported concentration was the same in ${c.same === N ? 'all of them' : c.same + ' of them'}.`;
  };
  work();
});

/* ---------- following ---------- */
function follow(id, from) {
  S.follow = id; $('follow').value = id; S.moved = null;
  refresh();
  const l = $('line'); l.classList.remove('draw'); void l.getBoundingClientRect(); l.classList.add('draw');
  if (from === 'sheet' || from === 'inside') {
    const r = (from === 'sheet' ? $('thread') : $('k-peaks')).getBoundingClientRect();
    if (r.top < 0 || r.top > innerHeight * 0.6) (from === 'sheet' ? $('thread') : $('k-peaks')).scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  }
}
$('go-number').addEventListener('click', () => follow('S1', 'sheet'));
$('go-verdict').addEventListener('click', () => follow('L2', 'sheet'));
$('follow').addEventListener('change', (e) => follow(e.target.value));
document.addEventListener('click', (e) => { const b = e.target.closest('[data-follow]'); if (b) { follow(b.dataset.follow, 'inside'); $('follow').focus({ preventScroll: true }); } });
document.addEventListener('change', (e) => {
  const id = e.target.dataset?.cal;
  if (!id) return;
  startEdit('k-cals');
  S.draft.excluded = e.target.checked ? S.draft.excluded.filter((x) => x !== id) : [...S.draft.excluded, id].sort();
  refresh();
});
$('magnify').addEventListener('click', () => { S.zoom = !S.zoom; $('magnify').setAttribute('aria-pressed', S.zoom); drawChart(); });
$('cut-all').addEventListener('click', () => {
  startEdit('cut-all');
  const lim = [...M.limitsOf(S.draft, S.follow, 'a')];
  for (const s of M.SEQUENCE) S.draft.limits[s.id + '.a'] = [...lim];
  S.moved = null; refresh();
});
const labEdit = () => { S.traces = M.acquire(SEED, S.draft.lab); refresh(true); };
$('carry').addEventListener('input', (e) => { startEdit('k-raw'); S.draft.lab.carry = +(e.target.value / 100).toFixed(6); labEdit(); });
$('spike').addEventListener('input', (e) => {
  startEdit('k-raw');
  const id = $('spike-id').value, v = +e.target.value / 100;
  if (v) S.draft.lab.spike[id] = v; else delete S.draft.lab.spike[id];
  labEdit();
});
$('spike-id').addEventListener('change', drawRaw);
document.addEventListener('click', (e) => { if (e.target.closest('a[href="#trail"]')) $('trail').open = true; });
$('restart').addEventListener('click', async () => {
  if (recording) return; await reset(); $('sheet').scrollIntoView({ block: 'nearest' }); $('go-verdict').focus({ preventScroll: true }); });

/* ---------- the drawn thread ---------- */
function placeLine() {
  const desk = $('desk').getBoundingClientRect(), rel = (r) => ({ l: r.left - desk.left, r: r.right - desk.left, t: r.top - desk.top, b: r.bottom - desk.top });
  const link = (S.follow === 'S1' ? $('go-number') : $('go-verdict'));
  const rects = link.getClientRects(), a = rel(rects[rects.length - 1]), first = rel(rects[0]), sheet = rel($('sheet').getBoundingClientRect());
  const wide = innerWidth > 1000, col = rel($('k-top').getBoundingClientRect());
  const gx = Math.round(col.l - (wide ? 28 : 15));
  const knots = [...document.querySelectorAll('.knot')].map((k) => { const r = rel(k.getBoundingClientRect()); return r.t + (k.tagName === 'DETAILS' ? 20 : 26); });
  const last = rel($('chart').getBoundingClientRect()).t + chart.foot.y - 9; // the thread ends at the limit itself
  const wob = (y0, y1) => { // a pen line is never quite straight
    let d = ''; const n = Math.max(1, Math.round(Math.abs(y1 - y0) / 90));
    for (let i = 1; i <= n; i++) { const y = y0 + ((y1 - y0) * i) / n; d += `Q${(gx + (i % 2 ? 1.6 : -1.4)).toFixed(1)} ${(y - (y1 - y0) / n / 2).toFixed(1)} ${gx} ${y.toFixed(1)}`; }
    return d;
  };
  let d;
  if (wide) {
    const y = a.b - 1, k0 = Math.min(knots[0], y);
    // underline runs off the page, crosses to the printout, then turns down (and up, once the rows have scrolled past it)
    d = `M${a.l} ${y}L${sheet.r} ${y + 1}L${gx - 10} ${y}` + (y > last ? `Q${gx} ${y} ${gx} ${y - 10}` + wob(y - 10, last) : `Q${gx} ${y} ${gx} ${y + 10}` + wob(y + 10, last)) + (k0 < y && y <= last ? `M${gx} ${y + 10}` + wob(y + 10, k0) : '');
  } else {
    const y = first.b, sx = sheet.l + 12;
    d = `M${Math.min(first.r, first.l + 60)} ${y}L${sx + 8} ${y + 1}Q${sx} ${y + 1} ${sx} ${y + 9}L${sx} ${col.t - 14}Q${sx} ${col.t - 6} ${(sx + gx) / 2} ${col.t - 4}Q${gx} ${col.t - 2} ${gx} ${col.t + 8}` + wob(col.t + 8, last);
  }
  $('line-main').setAttribute('d', d); $('line-main').setAttribute('pathLength', 1);
  const c = rel($('chart').getBoundingClientRect());
  const fy = c.t + chart.foot.y, fx = c.l + chart.foot.x;
  $('line-foot').setAttribute('d', `M${gx} ${fy - 9}Q${gx} ${fy} ${gx + 10} ${fy}L${fx} ${fy}`);
  $('line-knots').innerHTML = knots.map((y) => `<circle cx="${gx}" cy="${y}" r="4.5"/>`).join('');
}
let tick = 0;
const later = () => { if (!tick) tick = requestAnimationFrame(() => { tick = 0; placeLine(); const r = $('sentence').getBoundingClientRect(); $('echo').classList.toggle('show', r.bottom < 0); }); };
addEventListener('scroll', later, { passive: true });
document.querySelectorAll('details').forEach((d) => d.addEventListener('toggle', () => { if (d.id === 'k-curve' && d.open) drawCurve(); later(); }));
let lastW = 0;
new ResizeObserver(() => { if (innerWidth !== lastW) { lastW = innerWidth; drawChart(); if ($('k-curve').open) drawCurve(); } later(); }).observe($('desk'));
document.fonts?.ready.then(later);

/* ---------- main loop: only on input ---------- */
function refresh(rawChanged = false) {
  S.now = M.evaluate(S.traces, S.draft);
  drawFinding(); drawSheet(); drawRows(); drawChart(); drawResult(); drawRaw(); drawSlip(); drawTrail(); placeLine();
  if (rawChanged) rehash();
}
async function reset() {
  S.saved = M.cloneRecord(firstRecord); S.draft = M.cloneRecord(firstRecord);
  S.traces = S.savedTraces = M.acquire(SEED);
  Object.assign(S, { before: null, follow: 'L2', chain: seedChain, broken: 0, tampered: null, sig: null, moved: null, zoom: false, back: null });
  $('magnify').setAttribute('aria-pressed', false); $('follow').value = 'L2'; $('spike-id').value = 'L2';
  slip.querySelector('input').value = ''; slip.querySelector('.hintline').textContent = ''; $('sign-name').value = '';
  $('simulated').textContent = ''; $('simulate').disabled = false; $('simulate').textContent = 'Draw 1,000 other runs';
  seal();
  refresh(true);
}
(async function start() {
  $('follow').innerHTML = M.SEQUENCE.map((s) => `<option value="${s.id}">${s.name}</option>`).join('');
  $('spike-id').innerHTML = M.SEQUENCE.filter((s) => s.kind === 'qc').map((s) => `<option value="${s.id}">${s.name}</option>`).join('');
  const traces = M.acquire(SEED);
  firstRecord = M.newRecord();
  firstRecord.limits['L2.a'] = [M.AUTO[0], M.valley(traces.at(-1).analyte)];
  const raw = M.canHash() ? await M.sha256(M.rawFile(traces)) : 'not computed';
  rawAtStart = raw;
  const [c] = M.diff(M.newRecord(), firstRecord);
  seedChain = await M.append([], { at: '2026-11-03T14:20:05Z', who: 'Instrument, part of the synthetic data', field: 'Raw file', old: 'none', new: `${M.SEQUENCE.length} injections acquired`, reason: 'Acquisition', raw });
  seedChain = await M.append(seedChain, { at: '2026-11-03T15:02:41Z', who: 'Analyst 1, part of the synthetic data', field: c.field, old: c.old, new: c.new, reason: 'Late shoulder belongs to another compound', raw });
  await reset();
})();
