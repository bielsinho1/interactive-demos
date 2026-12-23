// The front desk as a state machine, plus a simulated clerk. No DOM in here.
// Time is minutes after 8:00. The morning ends at CUTOFF.

export const CUTOFF = 180;
export const ACTIONS = ['book', 'call', 'nurse', 'return', 'merge'];
export const KINDS = ['read', 'type', 'slot', 'chase', 'pass'];
export const PROCESSES = ['paper', 'form', 'box', 'reader'];

// Every one of these is an assumption. None was measured. The page lets the visitor edit them.
export const DEFAULTS = {
  read: 3,          // read a fax for the first time
  type: 3,          // type it into the schedule
  slot: 3,          // find a visit and tell the patient
  call: 10,         // call the referring office
  callback: 2,      // take the call back and amend the fax
  nurse: 3,         // walk it to the nurse
  back: 3,          // return a fax that is not ours
  merge: 2,         // look for an earlier copy and staple them
  waitMin: 25,      // soonest an office calls back
  waitMax: 95,      // latest an office calls back
  noReply: 0.15,    // offices that do not call back this morning
  kick: 30,         // an incomplete booking bounces after this long; so does a nurse query
  missUrgent: 0.15, // a person reads past an urgent line
  missOther: 0.05,  // a person reads past anything else
  // process changes
  formFix: 0.8,     // share of gaps the online form prevents (blank fields, smudges, lost pages)
  boxTick: 0.7,     // share of urgent faxes where the sender ticks the box
  boxFalse: 0.1,    // share of routine faxes ticked anyway
  boxSort: 2,       // sort the ticked ones to the top, once
  readerErr: 0.1,   // each judgment the machine gets wrong, misses and false alarms alike
  readerRead: 1,    // glance at a fax the machine has summarized
  readerType: 1,    // check what the machine typed
  readerCatch: 0.3, // a glancing person catches what the machine missed
};

// Deterministic uniform in [0,1) from any key. Keyed draws mean the same fax gets the
// same luck under every process, so comparisons are paired.
export function draw(...key) {
  const s = key.join('|');
  let h = 1779033703 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    h = Math.imul(h ^ s.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function shuffled(list, seed) {
  return list.map((x, i) => [draw(seed, 'order', x.id ?? i), x]).sort((a, b) => a[0] - b[0]).map((p) => p[1]);
}

// A fax, as the model sees it:
// { id, person, name, missing: null|'member ID'|..., urgent, hiddenUrgent, wrong }
export function applyProcess(faxes, process, p, seed) {
  let list = faxes.map((f) => ({ ...f }));
  if (process === 'form') {
    for (const f of list) if (f.missing && draw(seed, f.id, 'form') < p.formFix) supply(f);
  }
  if (process === 'box') {
    for (const f of list) {
      const truly = f.urgent || f.hiddenUrgent;
      f.ticked = draw(seed, f.id, 'box') < (truly ? p.boxTick : p.boxFalse);
      if (f.ticked && truly) f.urgent = true;
    }
    list = [...list.filter((f) => f.ticked), ...list.filter((f) => !f.ticked)];
  }
  if (process === 'reader') {
    for (const f of list) {
      const wrongCall = draw(seed, f.id, 'machine-urgent') < p.readerErr;
      f.flagged = f.urgent ? !wrongCall : wrongCall;
    }
    list = [...list.filter((f) => f.flagged), ...list.filter((f) => !f.flagged)];
  }
  return list;
}

function supply(f) {
  f.missing = null;
  if (f.hiddenUrgent) { f.urgent = true; f.hiddenUrgent = false; }
}

export function start(faxes, { params = {}, seed = 1, process = 'paper' } = {}) {
  const p = { ...DEFAULTS, ...params };
  const list = applyProcess(faxes, process, p, seed);
  const s = {
    t: 0, p, seed, process, ended: false, desk: null, pending: [], ledger: [], log: [], mistakes: [],
    pile: list.map((f) => f.id),
    order: list.map((f) => f.id),
    faxes: Object.fromEntries(list.map((f) => [f.id, {
      ...f, status: 'pile', seen: false, notes: [], spans: [], resolvedAt: null, tries: 0, calls: 0,
    }])),
  };
  if (process === 'box') spend(s, null, 'read', p.boxSort);
  return s;
}

function spend(s, id, kind, minutes) {
  if (minutes <= 0) return;
  s.ledger.push({ t: s.t, dur: minutes, kind, id });
  if (id !== null) s.faxes[id].spans.push({ t0: s.t, t1: s.t + minutes, kind });
  s.t += minutes;
}

// Put the next fax on the desk. Calls that have come back go first.
export function next(s) {
  if (s.ended || s.desk !== null) return s;
  for (;;) {
    if (s.t >= CUTOFF) return end(s);
    const due = s.pending.filter((q) => q.at <= s.t).sort((a, b) => a.at - b.at);
    if (due.length) {
      const q = due[0];
      s.pending.splice(s.pending.indexOf(q), 1);
      const f = s.faxes[q.id];
      land(s, f, q);
      s.desk = f.id; f.status = 'desk';
      spend(s, f.id, q.why === 'nurse' ? 'pass' : 'chase', s.p.callback);
      return s;
    }
    if (s.pile.length) {
      const f = s.faxes[s.pile.shift()];
      s.desk = f.id; f.status = 'desk';
      const again = f.seen; f.seen = true;
      if (again) spend(s, f.id, 'chase', s.p.callback);
      else spend(s, f.id, 'read', s.process === 'reader' && !f.flagged ? s.p.readerRead : s.p.read);
      return s;
    }
    const at = Math.min(Infinity, ...s.pending.map((q) => q.at));
    if (at >= CUTOFF) return end(s);
    s.ledger.push({ t: s.t, dur: at - s.t, kind: 'idle', id: null });
    s.t = at;
  }
}

function land(s, f, q) {
  if (q.why === 'call') {
    const had = f.missing;
    if (had) { supply(f); f.supplied = had; f.notes.push({ at: q.at, type: 'supplied', what: had }); }
    else f.notes.push({ at: q.at, type: 'nothing-missing' });
  } else if (q.why === 'bounce') f.notes.push({ at: q.at, type: 'bounced', what: f.missing });
  else f.notes.push({ at: q.at, type: 'nurse-back' });
}

function end(s) {
  s.ended = true;
  return s;
}

function done(s, f, status) { f.status = status; f.resolvedAt = s.t; }
function err(s, f, type) { s.mistakes.push({ id: f.id, type, t: s.t, by: s.by }); }
function wait(s, f, why, at) { f.status = why; s.pending.push({ id: f.id, why, at }); }

// The earlier fax a search by patient name would turn up.
export function earlierCopy(s, f) {
  const hits = s.order.map((id) => s.faxes[id]).filter((g) => g.id !== f.id && g.seen && g.name === f.name && g.status !== 'merged');
  return hits.find((g) => g.person === f.person) ?? hits[0] ?? null;
}

const partnerIn = (s, f, statuses) => s.order.some((id) => {
  const g = s.faxes[id];
  return g.id !== f.id && g.person === f.person && statuses.includes(g.status);
});

export function act(s, action, by = 'you') {
  if (s.ended || s.desk === null) return s;
  if (!ACTIONS.includes(action)) throw new Error(`unknown action ${action}`);
  const f = s.faxes[s.desk];
  const p = s.p;
  const t0 = s.t;
  let result = 'done';
  f.tries += 1;
  s.by = by;

  if (action === 'book') {
    const bounce = !!f.missing;
    const typing = s.process === 'reader' ? p.readerType : p.type;
    // A booking that is going to bounce is part of the price of the missing item.
    spend(s, f.id, bounce ? 'chase' : 'type', typing);
    spend(s, f.id, bounce ? 'chase' : 'slot', p.slot);
    if (bounce) { wait(s, f, 'bounce', s.t + p.kick); result = 'will-bounce'; }
    else {
      if (f.urgent) err(s, f, 'urgent-as-routine');
      if (f.wrong) err(s, f, 'booked-not-ours');
      if (partnerIn(s, f, ['booked', 'nurse'])) err(s, f, 'double-booked');
      done(s, f, 'booked');
    }
  } else if (action === 'call') {
    spend(s, f.id, 'chase', p.call);
    f.calls += 1;
    const silent = draw(s.seed, f.id, 'silent', f.calls) < p.noReply;
    const span = Math.max(0, p.waitMax - p.waitMin);
    wait(s, f, 'call', silent ? Infinity : s.t + Math.round(p.waitMin + span * draw(s.seed, f.id, 'wait', f.calls)));
    result = f.missing ? 'called' : 'called-for-nothing';
    if (!f.missing) err(s, f, 'needless-call');
  } else if (action === 'nurse') {
    spend(s, f.id, 'pass', p.nurse);
    if (f.urgent) done(s, f, 'nurse');
    else { wait(s, f, 'nurse-query', s.t + p.kick); s.pending.at(-1).why = 'nurse'; err(s, f, 'nurse-not-needed'); result = 'nurse-will-return'; }
  } else if (action === 'return') {
    spend(s, f.id, 'pass', p.back);
    if (!f.wrong) err(s, f, 'sent-away');
    if (f.urgent) err(s, f, 'urgent-sent-away');
    done(s, f, 'returned');
  } else {
    spend(s, f.id, 'pass', p.merge);
    const g = earlierCopy(s, f);
    if (!g) result = 'no-copy'; // stays on the desk
    else {
      f.into = g.id;
      if (g.person !== f.person) err(s, f, 'merged-strangers');
      else if (g.missing && !f.missing) {
        g.supplied = g.missing; supply(g);
        g.notes.push({ at: s.t, type: 'completed-by-copy' });
        const i = s.pending.findIndex((q) => q.id === g.id);
        if (i >= 0) { s.pending.splice(i, 1); g.status = 'pile'; s.pile.unshift(g.id); }
      }
      done(s, f, 'merged');
    }
  }
  s.log.push({ t: t0, end: s.t, id: f.id, action, by, result });
  if (result !== 'no-copy') s.desk = null;
  return s;
}

// What a careful person who overlooks nothing on the page would do.
export function right(s, f = s.faxes[s.desk]) {
  return decide(s, f, { urgent: f.urgent, wrong: f.wrong, missing: !!f.missing, copy: true });
}

function decide(s, f, see) {
  if (see.urgent) return 'nurse';
  if (see.wrong) return 'return';
  const g = earlierCopy(s, f);
  if (see.copy && g && g.person === f.person) return 'merge';
  if (see.missing) return 'call';
  return 'book';
}

// What the simulated clerk notices. The luck is fixed per fax, so a second look
// at the same page does not help. Notes read out over the phone are new, so a person takes those in.
export function notices(s, f) {
  const { p, seed } = s;
  const byHand = (what, miss) => draw(seed, f.id, 'person', what) >= miss;
  const fromSummary = (what) => draw(seed, f.id, 'machine', what) >= p.readerErr || draw(seed, f.id, 'glance', what) < p.readerCatch;
  const glanced = s.process === 'reader' && !f.flagged;
  const told = f.notes.some((n) => n.type === 'bounced');
  return {
    urgent: f.urgent && (f.ticked || (s.process === 'reader' && f.flagged) || (
      glanced && f.supplied !== 'clinical notes' ? draw(seed, f.id, 'glance', 'urgent') < p.readerCatch : byHand('urgent', p.missUrgent))),
    wrong: f.wrong && (glanced ? fromSummary('wrong') : byHand('wrong', p.missOther)),
    missing: !!f.missing && (told || (glanced ? fromSummary('missing') : byHand('missing', p.missOther))),
    copy: glanced ? fromSummary('copy') : byHand('copy', p.missOther),
  };
}

export const clerk = (s) => decide(s, s.faxes[s.desk], notices(s, s.faxes[s.desk]));

export function finish(s, policy = clerk, by = 'clerk') {
  next(s);
  while (!s.ended) { act(s, policy(s), by); next(s); }
  return s;
}

export function minutesByKind(s) {
  const out = { read: 0, type: 0, slot: 0, chase: 0, pass: 0, idle: 0 };
  for (const l of s.ledger) out[l.kind] += l.dur;
  out.work = KINDS.reduce((a, k) => a + out[k], 0);
  return out;
}

const SETTLED = ['booked', 'nurse', 'returned', 'merged'];
export const isSettled = (f) => SETTLED.includes(f.status);

// Patients, not sheets: a second copy never counts as a second patient.
export function openPatients(s) {
  const people = new Map();
  for (const id of s.order) {
    const f = s.faxes[id];
    const o = people.get(f.person) ?? { person: f.person, open: false, safe: false, faxes: [] };
    o.faxes.push(f);
    if (!isSettled(f)) o.open = true;
    if (f.status === 'booked' || f.status === 'nurse') o.safe = true;
    people.set(f.person, o);
  }
  return [...people.values()].filter((o) => o.open && !o.safe);
}

// For each truly urgent patient: minute reached, 'missed' (filed as routine) or 'open'.
export function urgentOutcomes(s) {
  return s.order.map((id) => s.faxes[id]).filter((f) => f.urgent || f.hiddenUrgent)
    .map((f) => (f.status === 'nurse' ? f.resolvedAt : isSettled(f) ? 'missed' : 'open'));
}

export function longestWait(s) {
  const waits = s.order.map((id) => s.faxes[id]).filter((f) => f.status !== 'merged')
    .map((f) => ({ f, wait: isSettled(f) ? f.resolvedAt : s.t, open: !isSettled(f) }));
  const held = (w) => w.f.spans.length ? w.f.spans[0].t0 : Infinity;
  // Everyone still open has waited equally long. Name the one the desk first touched earliest.
  return waits.sort((a, b) => b.wait - a.wait || b.open - a.open || held(a) - held(b))[0] ?? null;
}

// A different Monday: same clinic, another mix of faxes.
export function randomPile(seed, n = 14, mix = { incomplete: 0.36, urgent: 0.2, wrong: 0.14, copy: 0.07 }) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const u = (k) => draw('monday', seed, i, k);
    const base = { id: i + 1, person: `p${i}`, name: `p${i}`, missing: null, urgent: false, hiddenUrgent: false, wrong: false };
    if (i > 0 && u('copy') < mix.copy) {
      const g = out[Math.floor(u('of') * out.length)];
      if (!g.urgent && !g.hiddenUrgent && !g.wrong) { out.push({ ...base, person: g.person, name: g.name }); continue; }
    }
    if (u('wrong') < mix.wrong) { out.push({ ...base, wrong: true }); continue; }
    const urgent = u('urgent') < mix.urgent;
    const gap = u('gap') < mix.incomplete;
    const noNotes = gap && u('notes') < 1 / 3;
    out.push({ ...base, missing: gap ? (noNotes ? 'clinical notes' : 'member ID') : null, urgent: urgent && !noNotes, hiddenUrgent: urgent && noNotes });
  }
  return out;
}

export const calledBy = (s, id) => s.log.find((l) => l.id === id)?.by ?? null;

export function emptyTally() {
  return { runs: 0, kinds: { read: 0, type: 0, slot: 0, chase: 0, pass: 0, idle: 0 }, work: [], open: [], urgent: [], calls: 0, returns: 0 };
}

export function runOnce(tally, faxes, process, params, i, mondays = false) {
  const pile = mondays ? randomPile(i) : shuffled(faxes, i);
  const s = finish(start(pile, { params, seed: i, process }));
  const m = minutesByKind(s);
  for (const k of Object.keys(tally.kinds)) tally.kinds[k] += m[k];
  tally.work.push(m.work);
  tally.open.push(openPatients(s).length);
  tally.urgent.push(...urgentOutcomes(s));
  tally.calls += s.log.filter((l) => l.action === 'call').length;
  tally.runs += 1;
  return s;
}

export const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
export const quantile = (a, q) => {
  if (!a.length) return 0;
  const b = [...a].sort((x, y) => x - y);
  return b[Math.min(b.length - 1, Math.floor(q * b.length))];
};
export const stderr = (a) => {
  const m = mean(a);
  return a.length > 1 ? Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1) / a.length) : 0;
};

export function summary(t) {
  const n = t.urgent.length || 1;
  const reached = t.urgent.filter((x) => typeof x === 'number');
  return {
    runs: t.runs,
    kinds: Object.fromEntries(Object.entries(t.kinds).map(([k, v]) => [k, v / t.runs])),
    work: mean(t.work), workLo: quantile(t.work, 0.1), workHi: quantile(t.work, 0.9), workSe: stderr(t.work),
    open: mean(t.open), openSe: stderr(t.open),
    missed: t.urgent.filter((x) => x === 'missed').length / n,
    urgentOpen: t.urgent.filter((x) => x === 'open').length / n,
    reached: reached.length / n, medianReach: quantile(reached, 0.5),
    // 100 equally likely urgent patients, for the dot plot
    hundred: Array.from({ length: 100 }, (_, i) => {
      const order = [...reached].sort((a, b) => a - b);
      const all = [...order, ...t.urgent.filter((x) => x === 'open'), ...t.urgent.filter((x) => x === 'missed')];
      return all[Math.floor(((i + 0.5) / 100) * all.length)];
    }),
    calls: t.calls / t.runs,
  };
}

export function simulate(faxes, process, params = {}, runs = 400, mondays = false) {
  const t = emptyTally();
  for (let i = 1; i <= runs; i++) runOnce(t, faxes, process, params, i, mondays);
  return summary(t);
}

// The machine misses e of the urgent notes and a glancing person catches some of those.
// It ties with a person reading the page when e * (1 - catch) = missUrgent.
export const readerBreakEven = (p) => (p.readerCatch >= 1 ? Infinity : p.missUrgent / (1 - p.readerCatch));
