// Pure scheduling and parsing logic. No DOM in here, so it runs in the browser and in node --test.
//
// A test is { id, name, file, sec }. A unit is what a machine receives whole: one test, or one file.

export const MACHINE_LIMIT = 256; // jobs one GitHub Actions matrix can create per workflow run
const EPS = 1e-6;

// ---------------------------------------------------------------- scheduling

/** Cut a list of tests into k groups of roughly equal time (longest first, always onto the lightest group). */
function intoGroups(items, k) {
  const groups = Array.from({ length: k }, () => ({ sec: 0, items: [] }));
  for (const t of [...items].sort((a, b) => b.sec - a.sec)) {
    let g = groups[0];
    for (const c of groups) if (c.sec < g.sec - EPS || (Math.abs(c.sec - g.sec) <= EPS && c.items.length < g.items.length)) g = c;
    g.items.push(t);
    g.sec += t.sec;
  }
  return groups.filter((g) => g.items.length);
}

export const noCuts = () => ({ tests: {}, files: {} });

/** The indivisible pieces of work. `cuts` holds how many parts a test (by id) or a file (by name) was split into. */
export function buildUnits(tests, mode, cuts = noCuts()) {
  const pieces = [];
  for (const t of tests) {
    const k = cuts.tests[`t${t.id}`] || 1;
    for (let i = 0; i < k; i++) pieces.push({ ...t, sec: t.sec / k, part: i + 1, parts: k });
  }
  if (mode === 'test') {
    return pieces.map((p) => ({ key: `t${p.id}.${p.part}`, name: p.name, file: p.file, sec: p.sec, count: 1, part: p.part, parts: p.parts, testId: p.id, testParts: p.parts }));
  }
  const files = new Map();
  for (const p of pieces) (files.get(p.file) || files.set(p.file, []).get(p.file)).push(p);
  const units = [];
  let n = 0;
  for (const [file, items] of files) {
    const groups = intoGroups(items, cuts.files[`f:${file}`] || 1);
    groups.forEach((g, i) => units.push({
      key: `f${n}.${i + 1}`, name: file, file, sec: g.sec, count: g.items.length, part: i + 1, parts: groups.length,
      testId: g.items[0].id, testParts: g.items[0].parts, slowest: g.items[0],
    }));
    n++;
  }
  return units;
}

/** Split the longest unit into one more part. Returns new cuts, or null when there is nothing left to split. */
export function splitLongest(tests, mode, cuts = noCuts()) {
  const u = longest(buildUnits(tests, mode, cuts));
  if (!u || u.sec <= 0) return null;
  const next = { tests: { ...cuts.tests }, files: { ...cuts.files } };
  if (mode === 'test' || u.count === 1) next.tests[`t${u.testId}`] = u.testParts + 1;
  if (mode === 'file') next.files[`f:${u.file}`] = Math.max(u.parts, cuts.files[`f:${u.file}`] || 1) + 1;
  return next;
}

/** Longest unit by duration, never by position in the list. */
export function longest(units) {
  let best = null;
  for (const u of units) if (!best || u.sec > best.sec) best = u;
  return best;
}

export const byDuration = (units) => [...units].sort((a, b) => b.sec - a.sec);
export const totalSec = (units) => units.reduce((s, u) => s + u.sec, 0);

/** Binary heap of [load, lane]; ties go to the lowest lane so results are stable. */
function makeHeap(m) {
  const load = new Float64Array(m);
  const lane = Int32Array.from({ length: m }, (_, i) => i);
  const less = (a, b) => load[a] < load[b] || (load[a] === load[b] && a < b);
  return {
    load,
    top: () => lane[0],
    add(sec) {
      load[lane[0]] += sec;
      for (let i = 0; ;) {
        let c = 2 * i + 1;
        if (c >= m) break;
        if (c + 1 < m && less(lane[c + 1], lane[c])) c++;
        if (!less(lane[c], lane[i])) break;
        [lane[c], lane[i]] = [lane[i], lane[c]];
        i = c;
      }
    },
  };
}

/** Longest-processing-time-first. Every machine pays `startup` before its first unit. */
export function pack(units, m, startup) {
  const lanes = Array.from({ length: m }, () => ({ units: [], end: startup }));
  const heap = makeHeap(m);
  for (const u of byDuration(units)) {
    const i = heap.top();
    const start = startup + heap.load[i];
    heap.add(u.sec);
    lanes[i].end = startup + heap.load[i];
    lanes[i].units.push({ unit: u, start, end: lanes[i].end });
  }
  const wall = Math.max(...lanes.map((l) => l.end));
  return { lanes, wall, machineSec: m * startup + totalSec(units), billedMin: lanes.reduce((s, l) => s + Math.ceil(l.end / 60 - EPS), 0) };
}

/** Wall time only, for sweeps. `sorted` must already be longest first. */
function wallOf(sorted, m, startup) {
  const heap = makeHeap(m);
  for (const u of sorted) heap.add(u.sec);
  let w = 0;
  for (const l of heap.load) if (l > w) w = l;
  return w + startup;
}

/** Longest indivisible unit plus startup: no machine count gets below this. */
export const floorSec = (units, startup) => (longest(units)?.sec || 0) + startup;

/** No packing on m machines, however clever, can beat this. */
export const lowerBound = (units, m, startup) => Math.max(longest(units)?.sec || 0, totalSec(units) / m) + startup;

/** Graham's worst case for longest-first packing, as a multiple of the best possible packing (startup excluded). */
export const grahamBound = (m) => 4 / 3 - 1 / (3 * m);

/** Wall time for 1..limit machines, plus the two counts worth knowing. */
export function sweep(units, startup, limit = MACHINE_LIMIT) {
  const sorted = byDuration(units);
  const floor = floorSec(units, startup);
  const walls = [];
  let near = null;
  let last = null;
  for (let m = 1; m <= limit; m++) {
    const w = last ? walls[last - 1] : wallOf(sorted, m, startup);
    walls.push(w);
    if (near === null && w <= floor * 1.1 + EPS) near = m;
    if (last === null && w <= floor + EPS) last = m;
  }
  return { walls, floor, near, last }; // near or last is null when it takes more than `limit` machines
}

// ------------------------------------------------------------------- parsing

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
export function unescapeXml(s) {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|\w{1,6});/gi, (all, e) => {
    if (e[0] !== '#') return Object.hasOwn(ENT, e) ? ENT[e] : all;
    const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
  });
}

/** Names end up on screen as text. Drop control and bidirectional override characters and absurd lengths. */
function clean(s) {
  const t = s.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ').trim();
  return t.length > 300 ? `${t.slice(0, 299)}…` : t;
}

/** "12.5", "1.6e-05", "1,234.5" and "0,125" (decimal comma). Null when it is not a usable duration. */
export function parseNumber(raw) {
  let s = String(raw ?? '').trim();
  if (/^\d{1,3}(,\d{3})+\.\d+$/.test(s)) s = s.replace(/,/g, '');
  else if (/^\d+,\d+$/.test(s)) s = s.replace(',', '.');
  if (!/^\d*\.?\d+(e[+-]?\d+)?$/i.test(s) && !/^\d+\.$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) && n <= 1e7 ? n : null;
}

/** "75.5", "75.5s", "450ms", "2m 5s", "2 min", "1h2m", "2:05", "1:02:03". Null when it is not a duration. */
export function parseDuration(raw) {
  const s = raw.trim().toLowerCase();
  const plain = parseNumber(s);
  if (plain !== null) return plain;
  let m = /^(?:(\d+):)?(\d{1,3}):(\d{2}(?:\.\d+)?)$/.exec(s);
  if (m) return Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  const re = /\s*(\d+(?:[.,]\d+)?)\s*(ms|milliseconds?|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h)(?![a-z])/y;
  // "1h2m" has a digit after the unit, so the lookahead above only blocks letters.
  let sec = 0;
  let at = 0;
  while ((re.lastIndex = at, m = re.exec(s))) {
    const u = m[2];
    const f = u === 'ms' || u.startsWith('milli') ? 0.001 : u[0] === 's' ? 1 : u[0] === 'm' ? 60 : 3600;
    sec += parseNumber(m[1]) * f;
    at = re.lastIndex;
  }
  return at > 0 && at === s.length ? sec : null;
}

/** Python reports a class path instead of a file: tests.api.test_users.TestLogin belongs to tests.api.test_users. */
function moduleOf(classname) {
  const parts = classname.split('.');
  const i = parts.findIndex((p) => /^test_|_test$/.test(p));
  return i < 0 ? classname : parts.slice(0, i + 1).join('.');
}

function parseJUnit(text) {
  const tests = [];
  const warnings = [];
  const suites = [];
  let skipped = 0;
  const tag = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(\/?)([A-Za-z_][\w:.-]*)((?:[^<>"']|"[^"]*"|'[^']*')*?)(\/?)>/g;
  let m;
  let closed = false;
  while ((m = tag.exec(text))) {
    const el = m[2];
    if (el !== 'testsuite' && el !== 'testcase' && el !== 'testsuites') continue;
    if (m[1]) {
      if (el === 'testsuite') suites.pop();
      closed = suites.length === 0 && el !== 'testcase';
      continue;
    }
    if (el === 'testsuites') continue;
    const a = {};
    for (const x of m[3].matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) a[`$${x[1]}`] = unescapeXml(x[2] ?? x[3]);
    if (el === 'testsuite') {
      if (!m[4]) suites.push({ file: a.$file || suites.at(-1)?.file, name: a.$name });
      continue;
    }
    const sec = parseNumber(a.$time);
    if (sec === null) { skipped++; continue; }
    const suite = suites.at(-1) || {};
    const cls = a.$classname || '';
    const file = a.$file || suite.file || (cls && !/\s/.test(cls) ? moduleOf(cls) : suite.name || cls);
    tests.push({ name: a.$name || cls || 'unnamed test', file: file || '', sec });
  }
  if (!closed && tests.length) warnings.push('The XML stops before its closing tag, so tests after that point are missing.');
  if (skipped) warnings.push(`${skipped} test case${skipped === 1 ? ' has' : 's have'} no readable time and ${skipped === 1 ? 'was' : 'were'} left out.`);
  return { format: 'JUnit XML', tests, warnings, skipped };
}

const PYTEST = /(?:^|\s)(\d+(?:\.\d+)?)s\s+(call|setup|teardown)\s+(\S.*)$/;
function parsePytest(lines) {
  const byId = new Map();
  const warnings = [];
  let hidden = 0;
  let top = null;
  for (const line of lines) {
    const m = PYTEST.exec(line);
    if (m) {
      const id = m[3].trim();
      byId.set(id, (byId.get(id) || 0) + Number(m[1]));
      continue;
    }
    hidden += Number(/\((\d+) durations < [\d.e-]+s hidden/.exec(line)?.[1] || 0);
    top = /slowest (\d+) (?:test )?durations/.exec(line)?.[1] || top;
  }
  if (top) warnings.push(`This list only holds the slowest ${top} durations. The floor is right, but the total and the machine counts are too low. Run pytest with --durations=0 for all of them.`);
  if (hidden) warnings.push(`pytest hid ${hidden} very short durations. Add -vv to include them. They rarely matter here.`);
  const tests = [...byId].map(([id, sec]) => ({ name: id, file: id.split('::')[0], sec }));
  return { format: 'pytest durations', tests, warnings, skipped: 0 };
}

/** tests/test_a.py::test_b, src/a.test.ts > renders, cypress/e2e/a.cy.js: the part up to the file extension. */
const fileOf = (name) => /^(\S+?\.[A-Za-z]{1,5})(?=::|:\d|\s*[>›#]|\s|$)/.exec(name)?.[1] || '';

const TRAILING = /^(.*\S)(?:\s*[,;\t]\s*|\s+)(\(?(?:\d[\d.,:]*(?:e[+-]?\d+)?)\s*(?:ms|s|secs?|seconds?|m|mins?|minutes?|h)?(?:\s*\d+(?:\.\d+)?\s*(?:ms|s|m))*\)?)$/i;
const LEADING = /^(\d[\d.,:]*\s?(?:ms|s|secs?|mins?|m|h)?(?:\d+(?:\.\d+)?(?:ms|s|m))*)(?:\s*[,;\t]\s*|\s+)(\S.*)$/i;
// A comma inside the number, after a space: "slow test 1,234.5" or "slow test 0,125". Checked before comma-separated pairs.
const COMMA = /^(.*\S)\s+(\d{1,3}(?:,\d{3})+\.\d+|\d+,\d+)\s?s?$/i;
function parseLines(lines) {
  const tests = [];
  let skipped = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || /^(#|\/\/|=+|-+$)/.test(line)) continue;
    if (line.length > 2000) { skipped++; continue; }
    let name = null;
    let sec = null;
    // "name 2m 5s": let the duration take as many trailing pieces as it can.
    const bits = /^(.*?\S)[\s,;]+(\d+(?:\.\d+)?\s*h\s*)?(\d+(?:\.\d+)?\s*m(?:in)?)\s*(\d+(?:\.\d+)?\s*s(?:ec)?)$/i.exec(line);
    if (bits) { name = bits[1]; sec = parseDuration(`${bits[2] || ''}${bits[3]} ${bits[4]}`); }
    let m;
    if (sec === null && (m = COMMA.exec(line))) { name = m[1]; sec = parseNumber(m[2]); }
    if (sec === null && (m = TRAILING.exec(line))) { name = m[1]; sec = parseDuration(m[2].replace(/[()]/g, '')); }
    if (sec === null && (m = LEADING.exec(line))) { name = m[2]; sec = parseDuration(m[1]); }
    if (sec === null) { skipped++; continue; }
    name = name.replace(/[\s,;]+$/, '').replace(/^["']|["']$/g, '');
    tests.push({ name, file: fileOf(name), sec });
  }
  const warnings = skipped ? [`${skipped} line${skipped === 1 ? '' : 's'} had no name and duration, and ${skipped === 1 ? 'was' : 'were'} left out.`] : [];
  return { format: 'plain list', tests, warnings, skipped };
}

/** Reads any supported format. Always returns { format, tests, warnings, skipped, error }. */
export function parseTimings(input) {
  const text = String(input ?? '').replace(/^\ufeff/, '');
  const fail = (error, r = {}) => ({ format: null, tests: [], warnings: [], skipped: 0, ...r, error });
  if (!text.trim()) return fail('There is nothing here yet. Paste some timings first.');
  // eslint-disable-next-line no-control-regex
  const bare = text.replace(/\u001b\[[0-9;]*m/g, '');
  let r;
  if (/<testsuites?[\s>/]|<testcase[\s>/]/.test(bare)) r = parseJUnit(bare);
  else if (/^\s*\{/.test(bare)) {
    let o = null;
    try { o = JSON.parse(bare); } catch { return fail('This starts like JSON but does not parse. A .test_durations file from pytest-split works.'); }
    const all = Object.entries(o);
    const good = all.filter(([, v]) => typeof v === 'number' && v >= 0 && Number.isFinite(v));
    r = { format: 'pytest-split durations', tests: good.map(([id, sec]) => ({ name: id, file: id.split('::')[0], sec })), skipped: all.length - good.length, warnings: [] };
    if (r.skipped) r.warnings.push(`${r.skipped} entries were not durations and were left out.`);
  } else {
    const lines = bare.split(/\r?\n/);
    r = lines.some((l) => PYTEST.test(l)) ? parsePytest(lines) : parseLines(lines);
  }
  if (!r.tests.length) return fail('No test names with durations were found. Accepted: JUnit XML, pytest --durations output, or one "name seconds" pair per line.', r);
  if (!(r.tests.reduce((s, t) => s + t.sec, 0) > 0)) return fail('Every duration in here is zero, so there is nothing to pack.', r);
  const named = r.tests.some((t) => t.file && t.file !== t.name);
  if (!named && r.tests.length > 1) r.warnings.push('No file names were found, so splitting by file and by test give the same result.');
  r.tests = r.tests.map((t, id) => {
    const name = clean(t.name) || 'unnamed test';
    return { id, name, file: clean(t.file) || name, sec: t.sec };
  });
  return { error: null, ...r };
}

// -------------------------------------------------------------- sample suite

function rng(seed) { // mulberry32
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// file | relative weight | tests (a number after the name fixes that test's duration)
const SAMPLE = `
e2e/test_checkout.py|18|guest_pays_by_card 31.4,returning_customer_pays 26.8,card_declined_then_retry 38.2,coupon_applied_at_payment 22.6,split_shipment_order 34.9,gift_card_covers_part 24.3,address_changed_mid_checkout 28.7,out_of_stock_at_last_step 21.5,tax_shown_for_each_region 41.8,order_email_is_sent 19.6
search/test_reindex.py|6|full_reindex_keeps_old_results 158.6,partial_reindex_after_price_change,deleted_product_leaves_index,reindex_resumes_after_crash 14.2
e2e/test_returns.py|14|customer_starts_return,label_is_generated,refund_after_scan 23.1,late_return_is_refused,partial_return
e2e/test_signup.py|11|signup_with_email,signup_with_sso,email_already_taken,password_reset_link,verification_expires
e2e/test_admin_catalog.py|12|create_product,bulk_edit_prices,upload_images 27.5,archive_product 13.2
reports/test_monthly_export.py|9|export_matches_ledger 46.3,empty_month,export_in_two_currencies,large_export_is_streamed 33.8
imports/test_supplier_csv.py|7|ten_thousand_rows 52.1,bad_header_is_reported,duplicate_sku,utf8_names,missing_price
billing/test_invoices.py|4|invoice_pdf_renders,credit_note,rounding_per_line,overdue_notice,invoice_numbering,void_invoice
billing/test_subscriptions.py|5|upgrade_mid_cycle,downgrade_at_renewal,failed_payment_retries,cancel_keeps_access,trial_converts
billing/test_tax_rules.py|0.5|reduced_rate,exempt_customer,cross_border,rate_change_date,mixed_basket,zero_total
payments/test_gateway.py|5|authorize_then_capture,capture_twice_is_refused,webhook_out_of_order,refund_more_than_paid,timeout_is_retried
payments/test_reconciliation.py|8|daily_settlement 21.9,missing_transaction,duplicate_payout,fee_mismatch
warehouse/test_stock.py|2.5|reserve_on_order,release_on_cancel,negative_stock_blocked,transfer_between_sites,cycle_count
warehouse/test_picking.py|3|batch_by_aisle,short_pick,priority_order_first,split_batch,reprint_list
warehouse/test_migrations.py|10|upgrade_from_empty 29.4,downgrade_one_step,data_kept_on_rename
shipping/test_rates.py|1.2|by_weight,by_zone,free_over_threshold,oversize_item,no_carrier_available
shipping/test_labels.py|3|domestic_label,customs_form,void_label,label_reprint
shipping/test_tracking.py|2|status_mapping,late_event,unknown_carrier,delivered_twice
search/test_query.py|2.2|exact_match,typo_tolerance,filter_by_stock,sort_by_price,empty_query,synonyms
search/test_suggestions.py|1.5|prefix,recent_searches,blocked_terms,accents
accounts/test_login.py|1.1|good_password,bad_password,locked_after_five,remember_device,session_expiry
accounts/test_permissions.py|0.7|admin_sees_all,editor_cannot_refund,viewer_is_read_only,role_change_applies,api_token_scope
accounts/test_profile.py|0.6|change_email,change_language,delete_account,avatar_resize
api/test_orders.py|1.8|create_order,list_is_paginated,filter_by_date,cancel_order,idempotency_key,order_not_found
api/test_products.py|1.4|get_product,update_price,stale_version_refused,list_variants,search_by_sku
api/test_rate_limit.py|4|burst_is_limited 12.4,window_resets 16.7,limit_per_token
api/test_webhooks.py|2.4|signature_checked,retry_on_500,endpoint_disabled_after_failures,replay_event
notifications/test_email.py|1.3|template_renders,unsubscribe_link,bounce_marks_address,plain_text_part
notifications/test_sms.py|0.9|long_message_split,opt_out,invalid_number
jobs/test_scheduler.py|6|runs_at_local_midnight,skips_when_locked,retries_with_backoff 24.7,missed_run_is_caught_up
jobs/test_cleanup.py|3|old_carts_removed,uploads_removed,keeps_recent
pricing/test_discounts.py|0.3|percentage,fixed_amount,best_of_two,stacking_limit,expired_code,minimum_spend,first_order_only
pricing/test_currency.py|0.2|convert,round_half_even,missing_rate,rate_of_the_day
cart/test_cart.py|0.8|add_item,merge_after_login,quantity_limit,price_changed,remove_last_item
cart/test_cart_expiry.py|2|expires_after_two_days,reserved_stock_returns
utils/test_dates.py|0.04|business_days,leap_year,week_start,timezone_shift,parse_formats
utils/test_slugs.py|0.02|accents,collisions,max_length,empty_title
utils/test_money.py|0.03|add,allocate_remainder,compare_currencies,format_locale
`;

export function sampleSuite() {
  const rand = rng(2024);
  const tests = [];
  for (const row of SAMPLE.trim().split('\n')) {
    const [path, typical, list] = row.split('|');
    for (const item of list.split(',')) {
      const [name, fixed] = item.split(' ');
      const normal = Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());
      const sec = fixed ? Number(fixed) : Math.max(0.01, Math.round(typical * 1.9 * Math.exp(0.45 * normal) * 100) / 100);
      const file = `tests/${path}`;
      tests.push({ id: tests.length, name: `${file}::test_${name}`, file, sec });
    }
  }
  return tests;
}
