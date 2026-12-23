import * as M from './model.js';
import { FAXES } from './faxes.js';

const $ = (id) => document.getElementById(id);
const DATA = Object.fromEntries(FAXES.map((f) => [f.id, f]));
// This morning was picked: one office never calls back, and the simulated clerk reads past one urgent note.
const SEED = 233, RUNS = 400;
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const params = { ...M.DEFAULTS };

const hhmm = (t) => `${8 + Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const mins = (n) => { const r = Math.round(n); return `${r} ${r === 1 ? 'minute' : 'minutes'}`; };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const KIND = { read: 'Reading', type: 'Typing', slot: 'Finding a visit', chase: 'Chasing missing information', pass: 'Passing on' };

const TRAYS = {
  book: { key: 'B', long: 'Book the visit', short: 'Book', stamp: 'Booked', cost: () => game.p.type + game.p.slot, of: ['booked', 'bounce'] },
  call: { key: 'C', long: 'Call the office that sent it', short: 'Call', stamp: 'Called', cost: () => game.p.call, of: ['call'] },
  nurse: { key: 'N', long: 'To the nurse, urgent', short: 'Nurse', stamp: 'Nurse', cost: () => game.p.nurse, of: ['nurse', 'nurse-query'] },
  return: { key: 'R', long: 'Return, not ours', short: 'Not ours', stamp: 'Returned', cost: () => game.p.back, of: ['returned'] },
  merge: { key: 'M', long: 'Merge with earlier copy', short: 'Merge', stamp: 'Merged', cost: () => game.p.merge, of: ['merged'] },
};

/* the fax */
const SCRAWL = ['M6 30C16 4 24 6 20 26S36 8 42 18 48 30 58 16 72 34 84 20 110 26 144 12', 'M4 24C20 2 30 40 38 14S58 30 66 18 80 34 96 14 120 30 146 20M20 36L120 32',
  'M8 34C12 2 36 2 24 32 40 10 50 12 48 28 64 8 72 30 84 22S120 6 142 26', 'M6 18C30 40 32 2 44 20S70 34 76 12 94 38 104 20 128 28 146 10'];
const sign = (n) => `<svg viewBox="0 0 150 44" aria-hidden="true"><path d="${SCRAWL[n % 4]}" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>`;
const smudge = (d) => `<div class="smudge"><span aria-hidden="true">${esc(d.dob.slice(0, 4).replace('/', '-'))}</span><span class="sr">Smudged, cannot be read</span>
  <svg viewBox="0 0 110 38" aria-hidden="true"><g fill="none" stroke="#1d1a1d" stroke-linecap="square"><path d="M2 20L104 15" stroke-width="13"/><path d="M8 11L78 8M20 28L108 24M0 25L30 27M60 6L98 9" stroke-width="4"/><path d="M12 33L70 31M40 4L66 3" stroke-width="2"/></g><path d="M8 21L46 18M58 15L98 13M30 24L62 22" stroke="#f3f3f1" stroke-width="1.6"/></svg></div>`;

function printed(f) {
  const d = DATA[f.id];
  const pen = (t) => `<span class="pen">${esc(t)}</span>`;
  const got = f.supplied && !f.missing;
  const dob = d.smudge ? (got ? `<span class="strike">${esc(d.dob.slice(0, 2))}..</span> ${pen(d.supply.replaceAll('/', '-'))}` : null) : esc(d.hand ? d.dob.replaceAll('/', '-') : d.dob);
  const member = d.missing === 'member ID' && got ? `${d.member ? `<span class="strike">${esc(d.member)}</span> ` : ''}${pen(d.supply)}` : esc(d.member);
  const notes = d.missing === 'clinical notes' && got ? pen(d.supply) : esc(d.notes);
  return { d, dob: dob ?? smudge(d), member, notes, blank: '<span class="sr">Left blank</span>' };
}

function marginNote(f) {
  const d = DATA[f.id], n = f.notes.at(-1);
  if (!n) return '';
  const at = hhmm(n.at);
  const text = {
    supplied: () => `${d.from.name} called back ${at}. ${d.missing === 'clinical notes' ? 'Notes read out over the phone.' : `Got the ${d.missing}.`}`,
    'nothing-missing': () => `${d.from.name} called back ${at}: "It is all on the page."`,
    bounced: () => `Schedule rejected this ${at}. ${n.what === 'clinical notes' ? 'No clinical notes.' : `No valid ${n.what}.`}`,
    'nurse-back': () => (f.missing === 'clinical notes' ? `Nurse, ${at}: nothing here to judge from.` : `Nurse, ${at}: seen, this one is routine.`),
    'completed-by-copy': () => `The copy filled in the ${d.missing}, ${at}.`,
  }[n.type]();
  return `<span class="pen margin-note">${esc(text)}</span>`;
}

function faxHTML(f, t) {
  const { d, dob, member, notes, blank } = printed(f);
  const tick = `<div class="ticks"><span><i class="x"></i>Routine</span><span><i></i>Urgent</span></div>`;
  const cell = (cls, name, v) => `<div class="cell ${cls}"><span>${name}</span><div>${v || blank}</div></div>`;
  const head = `<div class="tx"><span>${d.sent}</span><span>${d.from.tel}</span><span>${esc(d.from.name.toUpperCase())}</span><span>P.${d.pages}</span></div>`;
  let body;
  if (d.layout === 'form') {
    body = `<div class="lh"><strong>${esc(d.from.name)}</strong><span>Referral form</span></div>
    <div class="boxes ${d.hand ? 'hand' : ''}">${cell('', 'Patient', esc(d.name))}${cell('', 'Date of birth', dob)}
    ${cell('w2', 'Phone', d.tel)}${cell('w2', 'Insurance plan', esc(d.plan))}${cell('w2', 'Member ID', member)}
    ${cell('refer', 'Refer to', esc(d.to))}${cell('', 'Priority', tick)}
    ${cell('w6 reason', 'Reason for referral', esc(d.reason))}${cell('w6 tall', 'Clinical notes', notes)}</div>
    <div class="sign"><div>${sign(d.id)}Referring clinician</div></div>${d.received ? `<p>${d.received}</p>` : ''}`;
  } else if (d.layout === 'letter') {
    body = `<div class="lh"><strong>${esc(d.from.name)}</strong><span>Tel ${d.from.tel}</span></div>
    <dl class="re"><dt>To</dt><dd>${esc(d.to)}</dd><dt>Re</dt><dd>${esc(d.name)}, born ${dob}</dd><dt>Phone</dt><dd>${d.tel}</dd><dt>Plan</dt><dd>${esc(d.plan)}, ${member}</dd><dt>For</dt><dd>${esc(d.reason)}</dd><dt>Priority</dt><dd>${d.priority}</dd></dl>
    <p>Dear colleague,</p><p>${notes}</p><p>With thanks,</p><div class="sign"><div>${sign(d.id)}A. Pell, MD</div></div>`;
  } else {
    body = `<h3>Referral order</h3><p>${esc(d.from.name)}, tel ${d.from.tel}</p><hr>
    <dl><dt>Patient</dt><dd>${esc(d.name)}</dd><dt>Born</dt><dd>${dob}</dd><dt>Phone</dt><dd>${d.tel}</dd><dt>Plan</dt><dd>${esc(d.plan)}</dd><dt>Member ID</dt><dd>${member || `<div class="void">${blank}</div>`}</dd></dl><hr>
    <dl><dt>Refer to</dt><dd>${esc(d.to)}</dd><dt>Priority</dt><dd>${d.priority}</dd><dt>Reason</dt><dd>${esc(d.reason)}</dd></dl><hr>
    <p>Visit note</p><p>${notes}</p><hr><p>Signed electronically</p><div class="sign"><div>${'&nbsp;'}</div></div>`;
  }
  return `<div class="ink">${head}</div>${marginNote(f)}<div class="ink ${d.layout}">${body}</div>
    ${d.stamp ? `<div class="second">${d.stamp}</div>` : ''}<div class="received">Received<br>MAR 9 ${hhmm(f.spans[0]?.t0 ?? t)}</div>`;
}

/* the desk */
let game, busy = false, handed = 0;

function newGame() {
  game = M.next(M.start(FAXES, { params, seed: SEED }));
  busy = false; handed = 0;
  $('replay-body').hidden = true; $('replay-empty').hidden = false;
  $('restart').hidden = true; $('finish').hidden = false;
  say(''); render(true);
}
const say = (t) => { $('status').textContent = t; };

function render(fresh) {
  const s = game;
  $('clock').textContent = hhmm(s.t);
  $('desk').className = `${s.log.length ? 'started' : ''} ${s.ended ? 'over' : ''}`;
  const end = Math.max(M.CUTOFF, s.t), pc = (t) => (t / end) * 100;
  $('strip').innerHTML = s.ledger.map((l) => `<i class="${l.kind}" style="left:${pc(l.t)}%;width:calc(${pc(l.dur)}% - 1px)"></i>`).join('')
    + [0, 60, 120, 180].map((t) => `<b style="left:${pc(t)}%">${8 + t / 60}:00</b>`).join('');
  const k = M.minutesByKind(s);
  $('strip').setAttribute('aria-label', `${Math.round(k.work)} minutes worked so far, ${Math.round(k.chase)} of them chasing missing information.`);
  const waiting = s.pending.filter((q) => q.why === 'call').length;
  $('counts').innerHTML = s.ended ? `${plural(M.openPatients(s).length, 'patient')} still open.`
    : `${plural(s.pile.length, 'fax', 'faxes')} left in the pile.<br> ${waiting ? `${plural(waiting, 'office')} due to call back.` : 'No calls out.'}`;

  for (const [a, t] of Object.entries(TRAYS)) {
    const b = $(`tray-${a}`), n = Object.values(s.faxes).filter((f) => t.of.includes(f.status)).length;
    b.querySelector('.papers').innerHTML = Array.from({ length: Math.min(n, 9) }, (_, i) => `<i style="--k:${i % 3}"></i>`).join('');
    b.querySelector('small').textContent = `${t.cost()} min`;
    b.setAttribute('aria-label', `${t.long}, ${t.cost()} minutes, ${n} in this tray. Key ${t.key}.`);
    b.setAttribute('aria-disabled', s.ended);
  }
  const fax = $('fax');
  if (s.ended) {
    fax.className = 'emptydesk'; fax.removeAttribute('style');
    fax.setAttribute('aria-label', 'Empty desk');
    fax.innerHTML = `<p>${closing(s)}</p><button type="button" class="plain" id="toreplay">See the morning played back</button>`;
    $('toreplay').onclick = () => $('replay').scrollIntoView();
    $('finish').hidden = true; $('restart').hidden = false;
    return;
  }
  if (!fresh) return;
  const f = s.faxes[s.desk];
  fax.className = `fax${calm.matches || s.log.length === 0 ? '' : ' arrive'}`;
  fax.style.setProperty('--tilt', `${[-0.7, 0.5, -0.3, 0.9, -0.9, 0.4][f.id % 6]}deg`);
  fax.setAttribute('aria-label', `Fax from ${DATA[f.id].from.name} about ${f.name}`);
  fax.innerHTML = faxHTML(f, s.t);
}

function closing(s) {
  const open = M.openPatients(s).length;
  if (s.t >= M.CUTOFF) return `It is ${hhmm(s.t)} and the waiting room is open. ${open ? `${plural(open, 'patient')} will have to wait.` : 'The pile is done.'}`;
  return open ? `It is ${hhmm(s.t)}. The pile is empty, and the calls still out will not come back before 11:00.` : `It is ${hhmm(s.t)}. Every fax has an answer.`;
}

function told(l) {
  const f = game.faxes[l.id], d = DATA[l.id];
  return {
    book: `${f.name} entered in the schedule.`,
    call: `Message left with ${d.from.name} about ${f.name}. They will call back when they can.`,
    nurse: `${f.name} handed to the nurse at ${hhmm(l.end)}.`,
    return: `${f.name} sent back to ${d.from.name}.`,
    merge: l.result === 'no-copy' ? `You looked for an earlier fax about ${f.name}. There is none. It is still on the desk.` : `${f.name} stapled to the earlier fax with the same name.`,
  }[l.action];
}

function doAction(a) {
  if (busy || !game || game.ended) return;
  const before = game.desk;
  M.act(game, a);
  const l = game.log.at(-1);
  handed += l.result !== 'no-copy';
  say(told(l));
  if (l.result === 'no-copy') { render(false); return; }
  const settle = () => {
    busy = false; M.next(game); render(true);
    const last = game.ledger.at(-1), prev = game.ledger.at(-2);
    if (!game.ended) {
      const f = game.faxes[game.desk];
      if (prev?.kind === 'idle') say(`${told(l)} Then ${mins(prev.dur)} with nothing to do but wait for the phone.`);
      else if (f.notes.length) say(`${told(l)} ${f.name} is back on the desk.`);
    } else { buildReplay(); if (last?.kind === 'idle') say(told(l)); }
    if (innerWidth <= 700 && $('fax').getBoundingClientRect().top < 0) $('fax').scrollIntoView({ behavior: 'instant', block: 'start' });
  };
  if (calm.matches || before === null) return settle();
  busy = true;
  const st = document.createElement('div');
  st.className = 'bigstamp'; st.setAttribute('aria-hidden', 'true'); st.textContent = TRAYS[a].stamp;
  $('fax').append(st); $('fax').classList.remove('arrive'); $('fax').classList.add('leave');
  setTimeout(settle, 430);
}

function finishForMe() {
  if (busy) return;
  M.finish(game); render(true); buildReplay();
  say('The clerk finished the pile.');
  $('replay').scrollIntoView();
  $('replay-h').tabIndex = -1; $('replay-h').focus({ preventScroll: true });
}

$('trays').innerHTML = Object.entries(TRAYS).map(([a, t]) => `<button type="button" class="tray" id="tray-${a}" data-a="${a}"><span class="papers"></span><span class="front"><span class="card"><kbd>${t.key}</kbd><span class="long">${t.long}</span><span class="short">${t.short}</span><small></small></span></span></button>`).join('');
$('trays').addEventListener('click', (e) => { const b = e.target.closest('.tray'); if (b) doAction(b.dataset.a); });
document.addEventListener('keydown', (e) => {
  if (!$('keys').checked || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
  if (e.target.matches('input:not([type=checkbox]):not([type=radio]),select,textarea')) return;
  const r = $('desk').getBoundingClientRect();
  if (r.bottom < innerHeight * 0.4) return;
  const hit = Object.entries(TRAYS).find(([, t]) => t.key.toLowerCase() === e.key.toLowerCase());
  if (hit) { e.preventDefault(); doAction(hit[0]); }
});
$('finish').onclick = $('finish2').onclick = finishForMe;
$('restart').onclick = () => { newGame(); $('desk').scrollIntoView(); };

/* the replay */
const SLIP = {
  'urgent-as-routine': (f) => `${f.name} was booked as routine. ${DATA[f.id].what}`,
  'booked-not-ours': (f) => `${f.name} was booked with the wrong clinic. ${DATA[f.id].what}`,
  'double-booked': (f) => `${f.name} was booked twice. ${DATA[f.id].person === 'odette' ? 'Two of the faxes were about her.' : ''}`,
  'sent-away': (f) => `${f.name} was returned, but belonged here. ${DATA[f.id].what}`,
  'merged-strangers': (f) => `Two patients named ${f.name} were merged into one chart. They were born 36 years apart.`,
  'needless-call': (f) => `The call about ${f.name} cost ${mins(game.p.call)} and nothing was missing.`,
  'nurse-not-needed': (f) => `${f.name} went to the nurse without anything urgent on the page.`,
};
const NICE = { booked: 'Booked', nurse: 'With the nurse', returned: 'Returned', merged: 'Merged' };

function outcome(s, f) {
  if (M.isSettled(f)) return `${NICE[f.status]} ${hhmm(f.resolvedAt)}`;
  return { call: 'Open, no call back', bounce: 'Open, booking bounced', 'nurse-query': 'Open, with the nurse to check', pile: 'Open, not reached' }[f.status] ?? 'Open';
}

function whyLongest(s, w) {
  const f = w.f, called = s.log.find((l) => l.id === f.id && l.action === 'call');
  const place = s.order.indexOf(f.id) + 1;
  if (w.open) {
    if (f.status === 'call') return `${f.name}. The desk called ${DATA[f.id].from.name} at ${hhmm(called.t)} about the ${f.missing ?? 'fax'} and heard nothing back before 11:00.`;
    if (f.status === 'pile') return `${f.name}. ${f.seen ? 'The fax was back in the pile' : 'Nobody had opened the fax'} when the waiting room opened.`;
    return `${f.name}. The fax was still going around the building at the end of the morning.`;
  }
  const gap = called ? f.spans.find((x) => x.t0 > called.t)?.t0 - called.end : 0;
  return gap > 0 ? `${f.name}, until ${hhmm(f.resolvedAt)}. Of that, ${mins(gap)} went by waiting for ${DATA[f.id].from.name} to call back.`
    : `${f.name}, until ${hhmm(f.resolvedAt)}. The fax was number ${place} in a pile that gets read from the top.`;
}

const legend = () => M.KINDS.map((k) => `<span><i class="sw ${k}"></i>${KIND[k]}</span>`).join('');

function buildReplay() {
  const s = game, k = M.minutesByKind(s), end = Math.max(M.CUTOFF, s.t), pc = (t) => (t / end) * 100;
  const ideal = M.finish(M.start(FAXES, { params: s.p, seed: s.seed }), M.right), ik = M.minutesByKind(ideal);
  const rank = M.KINDS.map((x) => [x, k[x]]).sort((a, b) => b[1] - a[1]);
  const lower = (x) => KIND[x].toLowerCase();
  const by = s.log.filter((l) => l.by === 'clerk').length;
  const who = by === 0 ? 'You' : handed === 0 ? 'The clerk' : 'You and the clerk';
  const slips = s.mistakes.filter((m) => m.type !== 'urgent-sent-away').map((m) => `<li>${esc(SLIP[m.type](s.faxes[m.id]))}</li>`);
  const bounced = Object.values(s.faxes).filter((f) => s.log.some((l) => l.id === f.id && l.result === 'will-bounce'));
  for (const f of bounced) slips.push(`<li>${esc(`${f.name} was booked with the ${DATA[f.id].missing} missing, so the booking bounced.`)}</li>`);
  const w = M.longestWait(s);
  const calls = s.log.filter((l) => l.action === 'call').length;
  const idle = k.idle >= 1 ? ` Another ${mins(k.idle)} went by with an empty pile, waiting for the phone.` : '';

  const row = (f) => {
    const stop = M.isSettled(f) ? f.resolvedAt : end;
    let html = '', at = 0;
    f.spans.forEach((x, i) => {
      if (x.t0 > at) html += `<${i ? 's' : 'u'} style="left:${pc(at)}%;width:${pc(x.t0 - at)}%"></${i ? 's' : 'u'}>`;
      html += `<i class="${x.kind}" style="left:${pc(x.t0)}%;width:${pc(x.t1 - x.t0)}%"></i>`; at = x.t1;
    });
    if (stop > at) html += `<${f.spans.length ? 's' : 'u'} style="left:${pc(at)}%;width:${pc(stop - at)}%"></${f.spans.length ? 's' : 'u'}>`;
    html += `<em class="${M.isSettled(f) ? '' : 'open'}" style="left:${pc(stop)}%"></em>`;
    const bad = s.mistakes.some((m) => m.id === f.id && !['needless-call', 'nurse-not-needed'].includes(m.type));
    return `<div class="jrow ${bad ? 'bad' : ''}"><div class="who"><strong>${esc(f.name)}</strong><p>${esc(DATA[f.id].what)}</p></div><div class="line" aria-hidden="true">${html}</div><div class="out">${outcome(s, f)}${bad ? '. Filed wrongly' : ''}</div></div>`;
  };

  $('replay-body').innerHTML = `
  <div class="findings">
    <p class="big">${who} worked ${mins(k.work)} and stopped at ${hhmm(s.t)}. The largest share, ${mins(rank[0][1])}, went on ${lower(rank[0][0])}. Then came ${lower(rank[1][0])} with ${Math.round(rank[1][1])} and ${lower(rank[2][0])} with ${Math.round(rank[2][1])}.${idle}</p>
    <div><h3>Who waited longest</h3><p>${esc(whyLongest(s, w))}</p></div>
    <div><h3>What was overlooked</h3>${slips.length ? `<ul>${slips.join('')}</ul>` : '<p>Nothing. Every fax opened went where it belonged.</p>'}</div>
  </div>
  <div class="journal">
    <div class="jhead"><span>Activity journal, Larkmoor Digestive Clinic</span><span>Mon 09 Mar, 8:00 to ${hhmm(end)}</span></div>
    <div class="legend">${legend()}</div>
    <div class="jrow all"><div class="who"><strong>The desk</strong><p>${plural(calls, 'call')} made, ${mins(k.chase)} of chasing</p></div><div class="line" role="img" aria-label="${M.KINDS.map((x) => `${KIND[x]} ${mins(k[x])}`).join(', ')}">${s.ledger.map((l) => `<i class="${l.kind}" style="left:${pc(l.t)}%;width:${pc(l.dur)}%"></i>`).join('')}</div><div class="out">${mins(k.work)}</div></div>
    <div class="jrow axis"><div class="who"></div><div class="line" aria-hidden="true">${[0, 60, 120, 180].map((t) => `<span style="left:${pc(t)}%">${8 + t / 60}:00</span>`).join('')}</div><div class="out"></div></div>
    ${s.order.map((id) => row(s.faxes[id])).join('')}
    <p style="margin-top:14px">Plain line: in the pile. Dotted line: waiting on somebody else.</p>
  </div>
  <div class="after"><p>Someone who overlooks nothing on the page needs ${mins(ik.work)} for this pile, ${Math.round(ik.chase)} of them chasing. I picked this morning because one office never calls back and the clerk slips once. The runs below are not picked.</p><button type="button" class="plain" id="again">Work the pile again</button></div>`;
  $('again').onclick = () => { newGame(); $('desk').scrollIntoView(); };
  $('replay-empty').hidden = true; $('replay-body').hidden = false;
}

/* the runs */
const ROWS = {
  paper: { name: 'As it is', short: 'the desk as it is', desc: 'Faxes are read from the top of the pile. What is missing gets chased by phone.' },
  form: { name: 'Required fields on the form', short: 'the required fields', desc: 'The referring office cannot send the form until ID, birth date and notes are in. Some still get around it.', knob: ['formFix', 'Gaps the form prevents'] },
  box: { name: 'An urgent box at the top', short: 'the urgent box', desc: 'Ticked faxes go to the top of the pile. Some routine ones get ticked as well.', knob: ['boxTick', 'Urgent faxes where the sender ticks it'] },
  reader: { name: 'A machine reads them first', short: 'the machine', desc: 'It types, flags and summarises. The clerk glances at the summary and trusts most of it.', knob: ['readerErr', 'Judgements it gets wrong'] },
};
const results = {};
let mondays = false, job = 0;
const pct = (x) => `${Math.round(x * 100)}%`;

$('legend').innerHTML = legend();
$('rows').innerHTML = M.PROCESSES.map((p) => {
  const r = ROWS[p];
  return `<article class="prow" id="row-${p}"><div><h3>${r.name}</h3><p class="desc">${r.desc}</p>${r.knob ? `<label class="knob ${p === 'reader' ? 'hastie' : ''}">${r.knob[1]}: <b id="v-${p}"></b><span class="track"><input type="range" id="k-${p}" min="0" max="${p === 'reader' ? 50 : 100}" step="${p === 'reader' ? 1 : 5}">${p === 'reader' ? '<span class="tie" id="tie"></span>' : ''}</span></label>` : ''}</div>
  <div class="work"></div><div class="urgent"></div></article>`;
}).join('');

// Work in slices so sliders and typing stay responsive.
function rerun(which = M.PROCESSES) {
  const id = ++job, queue = [...new Set([...(rerun.left ?? []), ...which])];
  rerun.left = new Set(queue);
  const step = () => {
    if (id !== job) return;
    const t0 = performance.now();
    while (queue.length && performance.now() - t0 < 12) {
      step.tally ??= M.emptyTally();
      for (let i = 0; i < 10 && step.tally.runs < RUNS; i++) M.runOnce(step.tally, FAXES, queue[0], params, step.tally.runs + 1, mondays);
      if (step.tally.runs >= RUNS) { const p = queue.shift(); results[p] = M.summary(step.tally); rerun.left.delete(p); step.tally = null; drawRow(p); }
    }
    if (queue.length) setTimeout(step); else { M.PROCESSES.forEach(drawRow); drawVerdict(); }
  };
  step();
}

function drawRow(p) {
  const r = results[p]; if (!r) return;
  const el = $(`row-${p}`), top = Math.max(M.CUTOFF, ...Object.values(results).map((x) => x.work));
  const o = r.open.toFixed(1);
  el.querySelector('.work').innerHTML = `<p class="colname"><b>${mins(r.work)}</b> at the desk, ${Math.round(r.kinds.chase)} of them chasing</p>
    <div class="bar" role="img" aria-label="${M.KINDS.map((k) => `${KIND[k]} ${Math.round(r.kinds[k])}`).join(', ')} minutes">${M.KINDS.map((k) => `<i class="${k}" style="width:${(r.kinds[k] / top) * 100}%" title="${KIND[k]}, ${mins(r.kinds[k])}"></i>`).join('')}</div>
    <p class="barnote">Eight mornings in ten fall between ${Math.round(r.workLo)} and ${Math.round(r.workHi)}. At 11:00, ${o} patients on average have no answer yet.</p>`;
  drawDots(el.querySelector('.urgent'), r);
  const k = ROWS[p].knob;
  if (k) { $(`k-${p}`).value = Math.round(params[k[0]] * 100); $(`v-${p}`).textContent = pct(params[k[0]]); }
  if (p === 'reader') {
    const be = M.readerBreakEven(params), tie = $('tie');
    tie.hidden = !(be <= 0.5);
    tie.style.left = `calc(9px + (100% - 18px) * ${be / 0.5})`;
    tie.textContent = `misses as much as the clerk, ${pct(be)}`;
  }
}

// 100 equally likely urgent patients, one mark each, placed by when the nurse got them.
function drawDots(el, r) {
  const W = Math.max(280, el.clientWidth), side = W < 420 ? 128 : 150, plot = W - side - 14;
  const bins = 12, bw = plot / bins, cols = Math.max(3, Math.floor(bw / 9)), g = Math.min(9, bw / (cols + 0.35)), sz = g - 2;
  const at = Array.from({ length: bins }, () => 0);
  const lanes = { open: 0, missed: 0 }, lw = side / 2, lc = Math.max(4, Math.floor((lw - 10) / g));
  let H = 0; const marks = [];
  for (const x of r.hundred) {
    let cx, i, c;
    if (typeof x === 'number') { const b = Math.min(bins - 1, Math.floor(x / 15)); i = at[b]++; c = cols; cx = b * bw; } 
    else { i = lanes[x]++; c = lc; cx = plot + 14 + (x === 'missed' ? lw : 0); }
    const row = Math.floor(i / c); H = Math.max(H, row + 1);
    marks.push([cx + (i % c) * g, row, x]);
  }
  H = Math.max(H, 8);
  const base = H * g + 4;
  const mark = ([x, row, k]) => {
    const y = base - (row + 1) * g;
    if (k === 'missed') return `<path d="M${x} ${y}l${sz} ${sz}m0 ${-sz}l${-sz} ${sz}" stroke="#a01226" stroke-width="2.2"/>`;
    return `<rect x="${x + (k === 'open' ? 0.7 : 0)}" y="${y + (k === 'open' ? 0.7 : 0)}" width="${sz - (k === 'open' ? 1.4 : 0)}" height="${sz - (k === 'open' ? 1.4 : 0)}" ${k === 'open' ? 'fill="none" stroke="#2a0c12" stroke-width="1.4"' : 'fill="#2a0c12"'}/>`;
  };
  const tick = (t, anchor) => `<text x="${(t / 180) * plot}" y="${base + 18}" text-anchor="${anchor}">${8 + t / 60}:00</text>`;
  const m = r.hundred.filter((x) => x === 'missed').length, o = r.hundred.filter((x) => x === 'open').length;
  const line = `<path d="M0 ${base + 1}H${plot}M${plot + 14} ${base + 1}h${lw - 8}M${plot + 14 + lw} ${base + 1}h${lw - 8}" stroke="#2a0c12" stroke-width="1.5"/>`;
  el.innerHTML = `<p class="colname">Of 100 urgent patients, <b>${100 - m - o}</b> reach the nurse, half of those by ${hhmm(r.medianReach)}</p>
  <svg class="dots" viewBox="0 0 ${W} ${base + 24}" height="${base + 24}" role="img" aria-label="Of 100 urgent patients, ${100 - m - o} reach the nurse before the morning ends, ${o} are still open and ${m} are filed as routine.">${line}${marks.map(mark).join('')}${tick(0, 'start')}${tick(60, 'middle')}${tick(120, 'middle')}${tick(180, 'end')}
  <text x="${plot + 14}" y="${base + 18}">${o} open</text><text x="${plot + 14 + lw}" y="${base + 18}">${m} missed</text></svg>`;
}

function drawVerdict() {
  const R = results, P = R.paper, others = ['form', 'box', 'reader'];
  const best = (get) => others.map((p) => [p, get(R[p])]).sort((a, b) => a[1] - b[1]);
  const lead = (get, noise, text, none) => {
    const [a, b] = best(get), base = get(P);
    if (base - a[1] <= noise) return none;
    const tie = b[1] - a[1] <= noise ? ` It is about the same with ${ROWS[b[0]].short}.` : '';
    return text(ROWS[a[0]].short, a[1], base) + tie;
  };
  const per = (x) => Math.round(x * 100);
  const s = [
    lead((r) => r.work, 2, (n, a, b) => `The fewest minutes come from ${n}, ${Math.round(a)} against ${Math.round(b)} today.`, 'None of the three saves a meaningful number of minutes.'),
    lead((r) => r.open, 0.08, (n, a, b) => `The fewest patients left without an answer come from ${n}, ${a.toFixed(1)} a morning against ${b.toFixed(1)}.`, 'None of them leaves clearly fewer patients without an answer.'),
    lead((r) => r.missed, 0.02, (n, a, b) => `The fewest missed urgent notes come from ${n}, ${per(a)} in 100 against ${per(b)}.`, 'None of them clearly cuts the number of missed urgent notes.'),
  ];
  const dc = R.reader.kinds.chase - P.kinds.chase;
  const chase = Math.abs(dc) < 4 ? `The machine leaves the chasing where it was, at about ${mins(R.reader.kinds.chase)} a morning. It can see that a member ID is missing. Somebody still has to phone for it.`
    : `With the machine, chasing takes ${Math.round(R.reader.kinds.chase)} minutes against ${Math.round(P.kinds.chase)}.${dc > 0 ? ' Gaps it overlooks come back as bounced bookings.' : ''}`;
  const dm = R.reader.missed - P.missed;
  const risk = dm > 0.01 ? ` At this error rate it also misses more urgent notes than the clerk working alone, ${per(R.reader.missed)} in 100 against ${per(P.missed)}, because a summary gets less of a second look.` : '';
  $('verdict').innerHTML = `<p>${s.join(' ')}</p><p>${chase}${risk}</p>`;
  $('missU').textContent = per(params.missUrgent);

  const c = P.calls, even = params.call - (P.kinds.chase - P.kinds.read) / (c || 1);
  $('breakeven').textContent = c < 0.1 ? 'With these settings the clerk hardly calls anyone.'
    : even >= 1 && even <= 60 ? `The balance hangs on the phone. In the runs of the desk as it is, chasing takes ${Math.round(P.kinds.chase)} minutes and reading ${Math.round(P.kinds.read)}. They would be equal at about ${Math.round(even)} minutes a call. Shorter calls than that make reading the bigger cost.`
      : `In the runs of the desk as it is, chasing takes ${Math.round(P.kinds.chase)} minutes against ${Math.round(P.kinds.read)} for reading.`;
  $('table').innerHTML = `<table><thead><tr><th>Average morning</th>${M.KINDS.map((k) => `<th>${KIND[k]}</th>`).join('')}<th>Total minutes</th><th>Patients open at 11:00</th><th>Urgent missed</th><th>Urgent still open</th></tr></thead><tbody>${M.PROCESSES.map((p) => `<tr><th>${ROWS[p].name}</th>${M.KINDS.map((k) => `<td>${R[p].kinds[k].toFixed(1)}</td>`).join('')}<td>${R[p].work.toFixed(1)}</td><td>${R[p].open.toFixed(2)}</td><td>${(R[p].missed * 100).toFixed(1)}%</td><td>${(R[p].urgentOpen * 100).toFixed(1)}%</td></tr>`).join('')}</tbody></table>`;
}

for (const p of ['form', 'box', 'reader']) $(`k-${p}`).addEventListener('input', (e) => {
  params[ROWS[p].knob[0]] = e.target.value / 100; $(`v-${p}`).textContent = `${e.target.value}%`; rerun([p]);
});
document.querySelectorAll('input[name=pile]').forEach((r) => r.addEventListener('change', () => { mondays = r.value === 'mondays' && r.checked; rerun(); }));

/* the assumptions */
const FIELDS = [
  ['What things cost', [['read', 'Read a fax'], ['type', 'Type it into the schedule'], ['slot', 'Find a visit, tell the patient'], ['call', 'Call the referring office'], ['callback', 'Take a call back, amend the fax'], ['nurse', 'Walk it to the nurse'], ['back', 'Return a fax'], ['merge', 'Find and staple a copy']]],
  ['The phone and the schedule', [['waitMin', 'Soonest an office calls back'], ['waitMax', 'Latest an office calls back'], ['noReply', 'Offices that never call back'], ['kick', 'Time for a bad booking to bounce']]],
  ['The clerk', [['missUrgent', 'Urgent notes read past'], ['missOther', 'Anything else read past']]],
  ['The urgent box', [['boxFalse', 'Routine faxes ticked anyway'], ['boxSort', 'Sort the ticked faxes, once']]],
  ['The machine', [['readerRead', 'Glance at its summary'], ['readerType', 'Check what it typed'], ['readerCatch', 'Its misses the clerk still catches']]],
];
const SHARE = new Set(['noReply', 'missUrgent', 'missOther', 'boxFalse', 'readerCatch']);
$('assume').innerHTML = FIELDS.map(([h, list]) => `<h3>${h}</h3>${list.map(([k, l]) => `<label><span>${l}</span><input type="number" inputmode="numeric" data-k="${k}" min="0" max="${SHARE.has(k) ? 100 : 180}" step="1"><span>${SHARE.has(k) ? '%' : 'min'}</span></label>`).join('')}`).join('') + '<button type="button" class="plain" id="reset">Put the assumptions back</button>';
const fill = () => $('assume').querySelectorAll('input').forEach((i) => { const k = i.dataset.k; i.value = SHARE.has(k) ? Math.round(params[k] * 100) : params[k]; });
let wait;
$('assume').addEventListener('input', (e) => {
  const i = e.target, k = i.dataset.k; if (!k || i.value === '' || !Number.isFinite(+i.value)) return;
  const v = Math.min(+i.max, Math.max(0, +i.value));
  params[k] = SHARE.has(k) ? v / 100 : v;
  clearTimeout(wait); wait = setTimeout(rerun, 180);
});
$('assume').addEventListener('change', fill);
$('assume').addEventListener('submit', (e) => e.preventDefault());
$('reset').onclick = () => { Object.assign(params, M.DEFAULTS); fill(); rerun(); };

let lastW = innerWidth;
addEventListener('resize', () => { if (innerWidth !== lastW) { lastW = innerWidth; M.PROCESSES.forEach(drawRow); } });

fill(); newGame(); rerun();
