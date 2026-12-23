import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../graphide/model.js';

const units = (secs) => secs.map((sec, i) => ({ key: `u${i}`, name: `u${i}`, sec }));
const near = (a, b, msg, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} ${a} vs ${b}`);
const rand = (seed) => () => (seed = (seed * 48271) % 2147483647) / 2147483647;

/** Exhaustive optimum: try every assignment (first unit pinned, empty machines are interchangeable). */
function optimal(secs, m) {
  const load = new Array(m).fill(0);
  let best = Infinity;
  (function go(i) {
    if (i === secs.length) { best = Math.min(best, Math.max(...load)); return; }
    let triedEmpty = false;
    for (let k = 0; k < m; k++) {
      if (load[k] === 0) { if (triedEmpty) continue; triedEmpty = true; }
      load[k] += secs[i];
      if (load[k] < best) go(i + 1);
      load[k] -= secs[i];
      if (load[k] < 1e-12) load[k] = 0;
    }
  })(0);
  return best;
}

test('packing never beats brute force and stays inside Graham bound', () => {
  const r = rand(7);
  for (let k = 0; k < 400; k++) {
    const m = 1 + Math.floor(r() * 4);
    const secs = Array.from({ length: 1 + Math.floor(r() * 8) }, () => 1 + Math.floor(r() * 40));
    const opt = optimal(secs, m);
    const lpt = M.pack(units(secs), m, 0).wall;
    assert.ok(lpt >= opt - 1e-9, `${lpt} < ${opt}`);
    assert.ok(lpt <= opt * M.grahamBound(m) + 1e-9, `${secs} on ${m}: ${lpt} vs ${opt}`);
    assert.ok(M.lowerBound(units(secs), m, 0) <= opt + 1e-9);
  }
});

test('Graham worst case is reached: 3,3,2,2,2 on two machines gives 7, best is 6', () => {
  assert.equal(M.pack(units([3, 3, 2, 2, 2]), 2, 0).wall, 7);
  assert.equal(optimal([3, 3, 2, 2, 2], 2), 6);
  near(M.grahamBound(2), 7 / 6);
  for (const m of [4, 6, 10]) { // 2m-1,2m-1,...,m+1,m+1,m,m,m has optimum 3m and LPT 4m-1
    const s = [m];
    for (let v = m; v < 2 * m; v++) s.push(v, v);
    near(M.pack(units(s), m, 0).wall, 4 * m - 1);
  }
});

test('startup is paid once per machine and shifts the wall time', () => {
  const u = units([5, 4, 3, 2]);
  near(M.pack(u, 2, 10).wall, M.pack(u, 2, 0).wall + 10);
  near(M.pack(u, 2, 10).machineSec, 34);
  near(M.pack(u, 9, 10).machineSec, 104, 'empty machines still start');
  assert.equal(M.pack(units([50, 61]), 2, 0).billedMin, 3); // 1 + 2 whole minutes
  assert.equal(M.pack(units([60]), 1, 0).billedMin, 1);
});

test('lanes hold every unit once, without gaps or overlaps', () => {
  const s = M.buildUnits(M.sampleSuite(), 'test');
  for (const m of [1, 2, 7, 64, 256]) {
    const p = M.pack(s, m, 90);
    const seen = new Set();
    for (const l of p.lanes) {
      let t = 90;
      for (const b of l.units) { near(b.start, t); near(b.end - b.start, b.unit.sec); t = b.end; seen.add(b.unit.key); }
      near(l.end, t);
    }
    assert.equal(seen.size, s.length);
  }
});

test('more machines never slow it down, and the sweep agrees with the packing', () => {
  const r = rand(99);
  for (let k = 0; k < 60; k++) {
    const u = units(Array.from({ length: 1 + Math.floor(r() * 60) }, () => r() ** 4 * 100));
    const s = M.sweep(u, 12, 70);
    for (let m = 1; m <= 70; m++) {
      near(s.walls[m - 1], M.pack(u, m, 12).wall, `m=${m}`);
      if (m > 1) assert.ok(s.walls[m - 1] <= s.walls[m - 2] + 1e-9);
      assert.ok(s.walls[m - 1] >= M.lowerBound(u, m, 12) - 1e-9);
    }
    assert.ok(s.last <= u.length);
    near(s.walls[s.last - 1], s.floor);
    if (s.last > 1) assert.ok(s.walls[s.last - 2] > s.floor);
    assert.ok(s.walls[s.near - 1] <= s.floor * 1.1 + 1e-6);
    if (s.near > 1) assert.ok(s.walls[s.near - 2] > s.floor * 1.1);
  }
});

test('the longest unit is the longest by duration, not the first in the list', () => {
  const t = M.sampleSuite();
  const max = Math.max(...t.map((x) => x.sec));
  assert.equal(M.longest(M.buildUnits(t, 'test')).sec, max);
  assert.notEqual(M.longest(M.buildUnits(t, 'test')).testId, 0);
  assert.equal(M.pack(M.buildUnits(t, 'test'), 5, 0).lanes[0].units[0].unit.sec, max);
});

test('sample suite is reproducible and has one test per name', () => {
  const a = M.sampleSuite();
  assert.deepEqual(a, M.sampleSuite());
  assert.equal(new Set(a.map((t) => t.name)).size, a.length);
  assert.ok(a.every((t) => t.sec > 0 && t.name.startsWith(`${t.file}::test_`)));
});

test('splitting keeps the total, and enough splits always lower the floor', () => {
  const t = M.sampleSuite();
  for (const mode of ['file', 'test']) {
    let cuts = M.noCuts();
    const first = M.buildUnits(t, mode, cuts);
    for (let i = 0; i < 40; i++) {
      cuts = M.splitLongest(t, mode, cuts);
      const u = M.buildUnits(t, mode, cuts);
      near(M.totalSec(u), M.totalSec(first), mode, 1e-6);
      assert.equal(new Set(u.map((x) => x.key)).size, u.length);
    }
    assert.ok(M.longest(M.buildUnits(t, mode, cuts)).sec < M.longest(first).sec / 3);
  }
  assert.equal(M.splitLongest([{ id: 0, name: 'a', file: 'a', sec: 0 }], 'test'), null);
  // A file with a single test can only shrink by cutting the test itself.
  const one = [{ id: 0, name: 'a::x', file: 'a', sec: 10 }];
  assert.deepEqual(M.buildUnits(one, 'file', M.splitLongest(one, 'file')).map((u) => u.sec), [5, 5]);
});

test('one test only: machines never help', () => {
  const p = M.parseTimings('only_test 42');
  const s = M.sweep(M.buildUnits(p.tests, 'test'), 30);
  assert.deepEqual([s.floor, s.near, s.last], [72, 1, 1]);
});

test('a knee beyond the machine limit is reported as unknown', () => {
  const s = M.sweep(units(new Array(1000).fill(10)), 0);
  assert.equal(s.last, null);
  assert.equal(s.near, null);
});

// ----------------------------------------------------------------- parsers

test('JUnit: nested testsuites, escapes, CDATA, self-closing suites', () => {
  const r = M.parseTimings(`<?xml version="1.0" encoding="UTF-8"?>
<testsuites time="15.68">
  <!-- <testcase name="commented" time="99"/> -->
  <testsuite name="Tests.Registration" time="6.6" file="tests/registration.code">
    <testcase name="adds &lt;b&gt; &amp; &quot;quotes&quot; &#233;" classname="Tests.Registration" time="2.113871" />
    <testcase name='single > quoted' classname="Tests.Registration" time="1.051"><failure message="a > b"><![CDATA[<testcase name="fake" time="500"/>]]></failure></testcase>
  </testsuite>
  <testsuite name="Empty" tests="0"/>
  <testsuite name="Tests.Authentication" time="9.07">
    <testsuite name="Tests.Authentication.Login" time="4.3">
      <testcase name="testCase4" classname="Tests.Authentication.Login" time="2.244" />
    </testsuite>
    <testcase name="testCase7" classname="Tests.Authentication" time="2.508" />
  </testsuite>
</testsuites>`);
  assert.equal(r.error, null);
  assert.deepEqual(r.warnings, []);
  assert.deepEqual(r.tests.map((t) => [t.name, t.file, t.sec]), [
    ['adds <b> & "quotes" é', 'tests/registration.code', 2.113871],
    ['single > quoted', 'tests/registration.code', 1.051],
    ['testCase4', 'Tests.Authentication.Login', 2.244],
    ['testCase7', 'Tests.Authentication', 2.508],
  ]);
});

test('JUnit from pytest: the class path becomes a module, zero times are kept', () => {
  const r = M.parseTimings(`<?xml version="1.0" encoding="utf-8"?><testsuites><testsuite name="pytest" errors="0" failures="0" skipped="1" tests="3" time="0.9" timestamp="2024-05-01T10:00:00" hostname="ci"><testcase classname="tests.api.test_users.TestLogin" name="test_ok[a&gt;b]" time="0.512" /><testcase classname="tests.api.test_users" name="test_plain" time="1.6e-05" /><testcase classname="tests.api.test_users" name="test_skip" time="0.000"><skipped type="pytest.skip" message="no">x</skipped></testcase></testsuite></testsuites>`);
  assert.deepEqual([...new Set(r.tests.map((t) => t.file))], ['tests.api.test_users']);
  assert.deepEqual(r.tests.map((t) => t.sec), [0.512, 1.6e-5, 0]);
});

test('JUnit: bare testsuite, thousands separators, titles in classname', () => {
  const r = M.parseTimings('<testsuite name="LoginForm"><testcase classname="LoginForm shows an error" name="LoginForm shows an error" time="1,234.5"/></testsuite>');
  assert.deepEqual([r.tests[0].file, r.tests[0].sec], ['LoginForm', 1234.5]);
});

test('JUnit: truncated file and unreadable times are reported, not fatal', () => {
  const r = M.parseTimings('<testsuites><testsuite name="s"><testcase name="a" time="3"/><testcase name="b"/><testcase name="c" time="NaN"/><testcase name="d" time="-4"/><testcase name="e" ti');
  assert.equal(r.tests.length, 1);
  assert.equal(r.skipped, 3);
  assert.equal(r.warnings.length, 2);
  assert.ok(M.parseTimings('<testsuites></testsuites>').error);
});

test('pytest --durations: phases of one test add up, CI timestamps are ignored', () => {
  const r = M.parseTimings(`
2024-05-01T10:00:00.1234567Z ============================= slowest 5 durations ==============================
2024-05-01T10:00:00.1234567Z 12.34s call     tests/test_a.py::test_slow[x y]
2.00s setup    tests/test_a.py::test_slow[x y]
0.50s teardown tests/test_a.py::test_slow[x y]
\u001b[31m1.25s call     tests/sub/test_b.py::TestK::test_m\u001b[0m

(31 durations < 0.005s hidden.  Use -vv to show these durations.)
======================== 12 passed in 16.09s ========================`);
  assert.equal(r.format, 'pytest durations');
  assert.equal(r.tests.length, 2);
  near(r.tests[0].sec, 14.84);
  assert.equal(r.tests[0].name, 'tests/test_a.py::test_slow[x y]');
  assert.equal(r.tests[1].file, 'tests/sub/test_b.py');
  assert.equal(r.warnings.length, 2);
});

test('plain lines: units, order, separators and minutes', () => {
  const r = M.parseTimings([
    '# comment', 'login test 12.5', 'src/a.test.ts > renders 450ms', 'b, 3', 'c\t2m 5s', 'd 2:05', 'e 1.5 min',
    '7.5s f', '1m30s g', 'h (12 ms)', 'nonsense', 'step 2 of 3: go 4s', 'z 0', 'k 1h',
    'slow 1,234.5', 'half 0,125', 'test_1,12.5',
  ].join('\n'));
  assert.deepEqual(r.tests.map((t) => [t.name, Math.round(t.sec * 1000) / 1000]), [
    ['login test', 12.5], ['src/a.test.ts > renders', 0.45], ['b', 3], ['c', 125], ['d', 125], ['e', 90],
    ['f', 7.5], ['g', 90], ['h', 0.012], ['step 2 of 3: go', 4], ['z', 0], ['k', 3600],
    ['slow', 1234.5], ['half', 0.125], ['test_1', 12.5],
  ]);
  assert.equal(r.tests[1].file, 'src/a.test.ts');
  assert.equal(r.skipped, 1);
});

test('durations: formats and rejects', () => {
  for (const [s, v] of [['75.5', 75.5], ['1:02:03', 3723], ['0,125', 0.125], ['2 min', 120], ['1h2m', 3720], ['.5', 0.5], ['5.', 5]]) near(M.parseDuration(s), v, s);
  for (const s of ['', 'abc', '-3', 'Infinity', '1e999', '3 apples']) assert.equal(M.parseDuration(s), null, s);
});

test('pytest-split JSON, and bad JSON', () => {
  const r = M.parseTimings('{"tests/a.py::x": 1.5, "tests/a.py::y": 2, "__proto__": 3, "bad": "4"}');
  assert.equal(r.tests.length, 3);
  assert.equal(r.skipped, 1);
  assert.ok(M.parseTimings('{"a": 1').error);
});

test('empty, zero and junk input give an error instead of a chart', () => {
  for (const s of ['', '   \n', null, 'hello\nworld', 'a 0\nb 0', '<html><body>1</body></html>']) assert.ok(M.parseTimings(s).error, String(s));
});

test('hostile names stay plain text and lose control characters', () => {
  const r = M.parseTimings(`<img src=x onerror=alert(1)> 5\nevil\u202Etxt 3\n${'x'.repeat(900)} 2`);
  assert.equal(r.tests[0].name, '<img src=x onerror=alert(1)>');
  assert.ok(!/\u202e/.test(r.tests[1].name));
  assert.equal(r.tests[2].name.length, 300);
});

test('thousands of tests parse, pack and sweep quickly', () => {
  const r0 = rand(5);
  let xml = '<testsuites>';
  for (let i = 0; i < 20000; i++) xml += `<testsuite name="s${i % 400}"><testcase classname="s${i % 400}" name="t${i}" time="${(r0() ** 6 * 60).toFixed(3)}"/></testsuite>`;
  const t0 = performance.now();
  const r = M.parseTimings(`${xml}</testsuites>`);
  const u = M.buildUnits(r.tests, 'test');
  M.sweep(u, 30);
  M.pack(u, 256, 30);
  const ms = performance.now() - t0;
  assert.equal(r.tests.length, 20000);
  assert.ok(ms < 4000, `${ms} ms`);
});

test('pathological lines do not hang the parser', () => {
  const t0 = performance.now();
  M.parseTimings(['1 '.repeat(990), '1,'.repeat(990), '9'.repeat(1990), `a${' '.repeat(1900)}b`, `<testcase ${'a="b" '.repeat(50000)}`].join('\n'));
  M.parseTimings(['1 '.repeat(990), '1,'.repeat(990), '9'.repeat(1990), `a${' '.repeat(1900)}b`, `${'1m '.repeat(600)}x`].join('\n'));
  assert.ok(performance.now() - t0 < 1500, `${performance.now() - t0} ms`);
});
