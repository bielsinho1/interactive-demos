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
const some = (n, one, many = `${one}s`) => (n === 0 ? `No ${many}` : plural(n, one, many));
const ofThem = (n) => (Math.round(n) ? `${Math.round(n)} of them chasing` : 'with no chasing');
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
let game, busy = false, handed = 0, stopped = null;
const STOP_AFTER = 3;

function newGame() {
  game = M.next(M.start(FAXES, { params, seed: SEED }));
  busy = false; handed = 0;
  stopped = null;
  $('replay').hidden = true;
  $('restart').hidden = true; $('finish').hidden = false;
  render(true); say(moves(0));
}

// Every minute the clock moved since ledger entry `from`, in words.
function moves(from) {
  const s = game, out = [];
  let act = null;
  for (const l of s.ledger.slice(from)) {
    const f = l.id === null ? null : s.faxes[l.id], n = l.id === null ? 0 : s.order.indexOf(l.id) + 1;
    const did = l.id === null ? null : s.log.find((x) => x.id === l.id && l.t >= x.t && l.t + l.dur <= x.end);
    if (did && did === act) { out.at(-1).to = l.t + l.dur; continue; }
    act = did;
    out.push({ from: l.t, to: l.t + l.dur, text: did ? told(did) : l.kind === 'idle' ? 'nothing to do but wait for the phone'
      : l.kind === 'read' ? `opened fax ${n}` : `${f.notes.at(-1)?.type === 'supplied' || f.notes.at(-1)?.type === 'nothing-missing' ? 'took a call back about' : 'picked up again'} fax ${n}, ${f.name}` });
  }
  return out;
}
function say(list) {
  $('status').innerHTML = list.map((m) => (typeof m === 'string' ? `<span>${esc(m)}</span>`
    : `<span><b>${hhmm(m.from)} to ${hhmm(m.to)}</b> ${esc(m.text)}, ${mins(m.to - m.from)}.</span>`)).join('');
}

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
  const f0 = s.faxes[s.desk], unopened = s.order.filter((id) => !s.faxes[id].seen).length;
  $('counts').innerHTML = s.ended ? `${some(M.openPatients(s).length, 'patient')} still without an answer.`
    : `<b>Fax ${s.order.indexOf(s.desk) + 1} of ${s.order.length}</b>${f0.notes.length ? ', back on the desk' : unopened ? '' : ', the last one'}.<br> ${waiting ? `Waiting for ${plural(waiting, 'office')} to call back.` : 'No calls out.'}`;
  $('readcost').textContent = mins(s.p.read);
  const enough = handed >= STOP_AFTER;
  $('finish').textContent = enough ? 'Stop here and see what you missed' : 'Let a clerk finish and show me the result';
  $('finish').classList.toggle('offer', enough);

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
  return open ? `It is ${hhmm(s.t)}. The pile is empty, and no more calls will come back before 11:00.` : `It is ${hhmm(s.t)}. Every fax has an answer.`;
}

function told(l) {
  const f = game.faxes[l.id], d = DATA[l.id];
  return {
    book: `entered ${f.name} in the schedule`,
    call: `left a message with ${d.from.name} about ${f.name}`,
    nurse: `took ${f.name}'s fax to the nurse`,
    return: `sent ${f.name}'s fax back to ${d.from.name}`,
    merge: l.result === 'no-copy' ? `looked for an earlier fax about ${f.name} and found none, so it is still on the desk` : `stapled ${f.name}'s fax to the earlier one with that name`,
  }[l.action];
}

function doAction(a) {
  if (busy || !game || game.ended) return;
  const from = game.ledger.length;
  M.act(game, a);
  const l = game.log.at(-1);
  handed = new Set(game.log.filter((x) => x.by === 'you' && x.result !== 'no-copy').map((x) => x.id)).size;
  say(moves(from));
  if (l.result === 'no-copy') { render(false); return; }
  const settle = () => {
    busy = false; M.next(game); render(true); say(moves(from));
    if (game.ended) buildReplay();
    if (innerWidth <= 700 && $('fax').getBoundingClientRect().top < 0) $('desk').scrollIntoView({ behavior: 'instant', block: 'start' });
  };
  if (calm.matches) return settle();
  busy = true;
  const st = document.createElement('div');
  st.className = 'bigstamp'; st.setAttribute('aria-hidden', 'true'); st.textContent = TRAYS[a].stamp;
  $('fax').append(st); $('fax').classList.remove('arrive'); $('fax').classList.add('leave');
  setTimeout(settle, 430);
}

function finishForMe() {
  if (busy || game.ended) return;
  stopped = handed ? structuredClone(game) : null;
  M.finish(game); render(true); buildReplay();
  say([handed ? 'The clerk finished the rest of the pile.' : 'The clerk worked the whole pile.']);
  $('replay').scrollIntoView();
  $('replay-h').tabIndex = -1; $('replay-h').focus({ preventScroll: true });
}

function resume() {
  game = stopped; stopped = null;
  $('replay').hidden = true;
  $('restart').hidden = true; $('finish').hidden = false;
  say(['You are back where you stopped.']); render(true);
  $('desk').scrollIntoView();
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
$('finish').onclick = finishForMe;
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
  if (w.wait === 0) return 'Nobody waited.';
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
  const byClerk = s.log.some((l) => l.by === 'clerk');
  const mine = s.order.filter((id) => M.calledBy(s, id) === 'you');
  const who = !byClerk ? 'You' : !mine.length ? 'The clerk' : 'You and the clerk';
  const slips = (by) => [
    ...s.mistakes.filter((m) => m.by === by && m.type !== 'urgent-sent-away').map((m) => SLIP[m.type](s.faxes[m.id])),
    ...s.log.filter((l) => l.by === by && l.result === 'will-bounce').map((l) => `${s.faxes[l.id].name} was booked with the ${DATA[l.id].missing} missing, so the schedule rejected the booking.`),
  ].filter((t, i, all) => all.indexOf(t) === i).map((t) => `<li>${esc(t)}</li>`).join('');
  const missed = (by, title, clean) => `<div><h3>${title}</h3>${slips(by) ? `<ul>${slips(by)}</ul>` : `<p>${clean}</p>`}</div>`;
  const urgent = s.order.map((id) => s.faxes[id]).filter((f) => f.urgent || f.hiddenUrgent);
  const over = urgent.filter((f) => M.isSettled(f) && f.status !== 'nurse').map((f) => f.name), late = urgent.filter((f) => !M.isSettled(f)).map((f) => f.name);
  const list = (a) => a.join(a.length > 2 ? ', ' : ' and ');
  const count = (a) => `${a.length === 1 ? 'one urgent patient' : `${a.length} urgent patients`}, ${list(a)}`;
  const fate = [over.length ? `overlooked ${count(over)}` : '', late.length ? `never got to ${count(late)}` : ''].filter(Boolean).join(', and ') || 'got every urgent patient to the nurse';
  const total = `${who} worked ${mins(k.work)}${Math.round(k.chase) ? `, ${Math.round(k.chase)} of them chasing missing information,` : ''} and ${fate}.`;
  const w = M.longestWait(s);
  const calls = s.log.filter((l) => l.action === 'call').length;

  const names = (f) => {
    const l = s.log.filter((x) => x.id === f.id && x.result !== 'no-copy'), set = [...new Set(l.map((x) => x.by))];
    return set.map((x) => (x === 'you' ? '<span class="pen">you</span>' : 'the clerk')).join(', then ');
  };
  const split = mine.length && byClerk;
  // Faxes the visitor handled always show. Of the rest, only those with something to tell.
  const others = split ? s.order.filter((id) => !mine.includes(id)) : s.order;
  const fine = (id) => M.isSettled(s.faxes[id]) && !s.mistakes.some((m) => m.id === id) && !s.log.some((l) => l.id === id && l.result === 'will-bounce');
  const rest = others.filter(fine).length > 1 ? others.filter(fine) : [], shown = others.filter((id) => !rest.includes(id));
  const heading = (t) => `<h3 class="jgroup">${t}</h3>`;
  const rows = (ids) => ids.map((id) => row(s.faxes[id])).join('');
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
    return `<div class="jrow ${bad ? 'bad' : ''}"><div class="who"><strong>${esc(f.name)}</strong><p>${esc(DATA[f.id].what)}</p></div><div class="line" aria-hidden="true">${html}</div><div class="out">${outcome(s, f)}${bad ? '. Filed wrongly' : ''}${mine.length && byClerk && f.spans.length ? `<br>${names(f)}` : ''}</div></div>`;
  };

  $('replay-body').innerHTML = `
  <div class="findings">
    <p class="big">${total}</p>
    ${mine.length ? missed('you', 'What you missed', byClerk ? `Nothing. You dealt with ${plural(mine.length, 'fax', 'faxes')} and every decision was right for what was on the page.` : 'Nothing. Every fax went where it belonged.') : ''}
    ${byClerk ? missed('clerk', 'What the clerk missed', 'Nothing in the part of the pile the clerk worked.') : ''}
    <div><h3>Who waited longest</h3><p>${esc(whyLongest(s, w))}</p></div>
  </div>
  <div class="journal">
    <div class="jhead"><span>Activity journal, Larkmoor Digestive Clinic</span><span>Mon 09 Mar, 8:00 to ${hhmm(end)}</span></div>
    <div class="legend">${legend()}</div>
    <div class="jrow all"><div class="who"><strong>The desk</strong><p>${plural(calls, 'call')} made, ${mins(k.chase)} of chasing</p></div><div class="line" role="img" aria-label="${M.KINDS.map((x) => `${KIND[x]} ${mins(k[x])}`).join(', ')}">${s.ledger.map((l) => `<i class="${l.kind}" style="left:${pc(l.t)}%;width:${pc(l.dur)}%"></i>`).join('')}</div><div class="out">${mins(k.work)}</div></div>
    <div class="jrow axis"><div class="who"></div><div class="line" aria-hidden="true">${[0, 60, 120, 180].map((t) => `<span style="left:${pc(t)}%">${8 + t / 60}:00</span>`).join('')}</div><div class="out"></div></div>
    ${split ? `${heading(`Faxes you dealt with (${mine.length})`)}${rows(mine)}${heading(`Faxes the clerk dealt with (${s.order.length - mine.length})`)}` : ''}${rows(shown)}
    ${rest.length ? `<details class="rest"><summary>${shown.length ? 'The other ' : ''}${rest.length} faxes, all filed correctly</summary>${rows(rest)}</details>` : ''}
    <p style="margin-top:14px">Plain lines are time in the pile, dotted lines are time waiting on somebody else.</p>
  </div>
  <div class="after"><p>A flawless clerk needs ${mins(ik.work)}. This morning was picked because one office never calls back and a clerk working alone slips once.</p>${stopped ? '<button type="button" class="plain" id="resume">Go back to where I stopped</button>' : ''}<button type="button" class="plain" id="again">Work the pile again</button></div>`;
  $('again').onclick = () => { newGame(); $('desk').scrollIntoView(); };
  if (stopped) $('resume').onclick = resume;
  $('replay').hidden = false;
}

/* the runs */
const ROWS = {
  paper: { name: 'As it is', short: 'the desk as it is', desc: 'Read from the top, with gaps chased by phone.' },
  form: { name: 'An online form in place of the fax', short: 'the online form', desc: 'It cannot be sent without ID, birth date and notes. The clerk still reads and types it.', knob: ['formFix', 'Gaps prevented'] },
  box: { name: 'An urgent box at the top', short: 'the urgent box', desc: 'Ticked faxes go first, including some routine ones.', knob: ['boxTick', 'Urgent faxes ticked'] },
  reader: { name: 'A machine reads them first', short: 'the machine', desc: 'It types, flags and summarizes. The clerk only glances.', knob: ['readerErr', 'Judgments it gets wrong'] },
};
const results = {};
let mondays = false, job = 0;
const pct = (x) => `${Math.round(x * 100)}%`;

$('legend').innerHTML = legend();
$('rows').innerHTML = M.PROCESSES.map((p) => {
  const r = ROWS[p];
  return `<article class="prow" id="row-${p}"><div><h3>${r.name}</h3><p class="desc">${r.desc}</p>${r.knob ? `<label class="knob ${p === 'reader' ? 'hastie' : ''}">${r.knob[1]} <b id="v-${p}"></b><span class="track"><input type="range" id="k-${p}" min="0" max="${p === 'reader' ? 50 : 100}" step="${p === 'reader' ? 1 : 5}">${p === 'reader' ? '<span class="tie" id="tie"></span>' : ''}</span></label>` : ''}</div>
  <div class="work"></div><div class="urgent"></div><p class="note" id="n-${p}" hidden></p></article>`;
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
  el.querySelector('.work').innerHTML = `<p class="colname"><b>${mins(r.work)}</b> at the desk, ${ofThem(r.kinds.chase)}</p>
    <div class="bar" role="img" aria-label="${M.KINDS.map((k) => `${KIND[k]} ${Math.round(r.kinds[k])}`).join(', ')} minutes">${M.KINDS.map((k) => `<i class="${k}" style="width:${(r.kinds[k] / top) * 100}%" title="${KIND[k]}, ${mins(r.kinds[k])}"></i>`).join('')}</div>
    <p class="barnote">${o === '0.0' ? 'Hardly any patient' : `${o} patients`} still open at 11:00</p>`;
  drawDots(el.querySelector('.urgent'), r);
  const k = ROWS[p].knob;
  if (k) { $(`k-${p}`).value = Math.round(params[k[0]] * 100); $(`v-${p}`).textContent = pct(params[k[0]]); }
  if (p === 'reader') {
    const be = M.readerBreakEven(params), tie = $('tie');
    tie.hidden = !(be <= 0.5 && be > 0.005);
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
  H = Math.max(H, 3);
  const base = H * g + 4;
  const mark = ([x, row, k]) => {
    const y = base - (row + 1) * g;
    if (k === 'missed') return `<path d="M${x} ${y}l${sz} ${sz}m0 ${-sz}l${-sz} ${sz}" stroke="#a01226" stroke-width="2.2"/>`;
    return `<rect x="${x + (k === 'open' ? 0.7 : 0)}" y="${y + (k === 'open' ? 0.7 : 0)}" width="${sz - (k === 'open' ? 1.4 : 0)}" height="${sz - (k === 'open' ? 1.4 : 0)}" ${k === 'open' ? 'fill="none" stroke="#2a0c12" stroke-width="1.4"' : 'fill="#2a0c12"'}/>`;
  };
  const tick = (t, anchor) => `<text x="${(t / 180) * plot}" y="${base + 18}" text-anchor="${anchor}">${8 + t / 60}:00</text>`;
  const m = r.hundred.filter((x) => x === 'missed').length, o = r.hundred.filter((x) => x === 'open').length;
  const n = 100 - m - o;
  const line = `<path d="M0 ${base + 1}H${plot}M${plot + 14} ${base + 1}h${lw - 8}M${plot + 14 + lw} ${base + 1}h${lw - 8}" stroke="#2a0c12" stroke-width="1.5"/>`;
  el.innerHTML = `<p class="colname">${n === 0 ? '<b>None</b> of 100 urgent patients reach the nurse' : n === 1 ? `<b>1</b> of 100 urgent patients reaches the nurse, at about ${hhmm(r.medianReach)}` : `<b>${n}</b> of 100 urgent patients reach the nurse, half of them by ${hhmm(r.medianReach)}`}</p>
  <svg class="dots" viewBox="0 0 ${W} ${base + 24}" height="${base + 24}" role="img" aria-label="Of 100 urgent patients, ${n || 'none'} reach the nurse before the morning ends, ${o} are still open and ${m} are filed as routine.">${line}${marks.map(mark).join('')}${tick(0, 'start')}${plot > 170 ? tick(60, 'middle') + tick(120, 'middle') : ''}${tick(180, 'end')}
  <text x="${plot + 14}" y="${base + 18}">${o} open</text><text x="${plot + 14 + lw}" y="${base + 18}">${m} missed</text></svg>`;
}

function drawVerdict() {
  const R = results, P = R.paper, others = ['form', 'box', 'reader'];
  const best = (get) => others.map((p) => [p, get(R[p])]).sort((a, b) => a[1] - b[1]);
  // One clause per measure, or null when the best change is within the noise.
  const lead = (get, noise, text) => {
    const [a, b] = best(get), base = get(P);
    if (base - a[1] <= noise) return null;
    const tie = b[1] - a[1] <= noise;
    return text(ROWS[a[0]].short + (tie ? ` and ${ROWS[b[0]].short}` : ''), a[1], base, tie);
  };
  const per = (x) => Math.round(x * 100);
  const s = [
    [lead((r) => r.work, 2, (n, a, b, two) => `${n} ${two ? 'save' : 'saves'} the most minutes (${Math.round(a)} against ${Math.round(b)} as it is)`), 'saves a meaningful number of minutes'],
    [lead((r) => r.open, 0.08, (n, a, b, two) => `${n} ${two ? 'leave' : 'leaves'} the fewest patients without an answer (${a.toFixed(1)} against ${b.toFixed(1)})`), 'leaves clearly fewer patients without an answer'],
    [lead((r) => r.missed, 0.02, (n, a, b, two) => `${n} ${two ? 'miss' : 'misses'} the fewest urgent notes (${per(a) || 'none'} in 100 against ${per(b)})`), 'clearly cuts missed urgent notes'],
  ];
  // Same winner twice in a row reads better as "it also".
  const names = s.map(([c]) => c && Object.values(ROWS).map((r) => r.short).find((n) => c.startsWith(`${n} `) && !c.startsWith(`${n} and `)));
  names.forEach((n, i) => { if (i && n && n === names[i - 1]) s[i][0] = s[i][0].replace(n, 'it also'); });
  const and = (a, w) => (a.length < 3 ? a.join(` ${w} `) : `${a.slice(0, -1).join(', ')}, ${w} ${a.at(-1)}`);
  const yes = s.map((x) => x[0]).filter(Boolean), no = s.filter((x) => !x[0]).map((x) => x[1]);
  const text = [yes.length ? and(yes, 'and') : '', no.length ? `none of the three ${and(no, 'or')}` : ''].filter(Boolean).join(', but ');
  const dc = R.reader.kinds.chase - P.kinds.chase;
  const chase = P.kinds.chase < 1 && R.reader.kinds.chase < 1 ? ''
    : Math.abs(dc) < 4 ? 'It can flag a missing member ID, but somebody still has to phone for it, so the chasing stays.'
      : dc > 0 ? 'Gaps it overlooks come back as rejected bookings, which adds chasing.' : '';
  // Checked run by run in the tests: the form never turns a patient the nurse would have seen into a missed one.
  const df = R.form.missed - P.missed, fewerOpen = P.urgentOpen - R.form.urgentOpen;
  const cost = df > 0.01 ? `Missed urgent notes go from ${per(P.missed)} to ${per(R.form.missed)} in 100${fewerOpen >= df - 0.01 ? ', because referrals that would still be waiting for a call back at 11:00 now reach the clerk, who reads past some' : ''}.` : '';
  const dm = R.reader.missed - P.missed;
  const risk = dm > 0.01 ? ` At this error rate it misses more urgent notes than the clerk alone, ${per(R.reader.missed)} in 100 against ${per(P.missed)}.` : '';
  $('verdict').innerHTML = `<p>${text[0].toUpperCase()}${text.slice(1)}.</p>`;
  for (const [p, t] of [['form', cost], ['reader', (chase + risk).trim()]]) { $(`n-${p}`).textContent = t; $(`n-${p}`).hidden = !t; }
  $('missU').textContent = per(params.missUrgent);

  const c = P.calls, even = params.call - (P.kinds.chase - P.kinds.read) / (c || 1);
  $('breakeven').textContent = P.kinds.chase < 0.5 && P.kinds.read < 0.5 ? 'With these settings neither chasing nor reading takes any time.' : c < 0.1 ? 'With these settings the clerk hardly calls anyone.'
    : even >= 1 && even <= 60 ? `The balance hangs on the phone. In the runs of the desk as it is, chasing takes ${Math.round(P.kinds.chase)} minutes and reading ${Math.round(P.kinds.read)}. They would be equal at about ${mins(even)} a call, and with shorter calls reading would be the bigger cost.`
      : `In the runs of the desk as it is, chasing takes ${Math.round(P.kinds.chase)} minutes against ${Math.round(P.kinds.read)} for reading.`;
  $('table').innerHTML = `<table><thead><tr><th>Average morning</th>${M.KINDS.map((k) => `<th>${KIND[k]}</th>`).join('')}<th>Total minutes</th><th>Eight mornings in ten</th><th>Patients open at 11:00</th><th>Urgent missed</th><th>Urgent still open</th></tr></thead><tbody>${M.PROCESSES.map((p) => `<tr><th>${ROWS[p].name}</th>${M.KINDS.map((k) => `<td>${R[p].kinds[k].toFixed(1)}</td>`).join('')}<td>${R[p].work.toFixed(1)}</td><td>${Math.round(R[p].workLo)} to ${Math.round(R[p].workHi)}</td><td>${R[p].open.toFixed(2)}</td><td>${(R[p].missed * 100).toFixed(1)}%</td><td>${(R[p].urgentOpen * 100).toFixed(1)}%</td></tr>`).join('')}</tbody></table>`;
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
