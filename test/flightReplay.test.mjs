import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normTs, buildReplay, toRealTime, toProgress, windowIndexAt, frameAt,
  trailUpTo, fullTrail, boundsOf, fmtElapsed, autoSpeedIndex,
  clipReplay, dayBuckets, presetRange, fmtSpan, fmtClock12,
  MERGE_GAP_MS, MIN_WINDOW_MS, HOLD_GAP_MS,
} from '../src/services/flightReplay.ts';

// Run with: node --test test/*.test.mjs   (not a package.json script — see fmtAgl.test.mjs).

const T0 = Date.parse('2026-11-01T15:00:00Z');
const sec = (s) => T0 + s * 1000;

// A drone flying north from (49, -123), one point per `step` seconds.
function row(uas, startS, n, step = 1, extra = {}) {
  return {
    uas_id: uas,
    path: Array.from({ length: n }, (_, i) => ({
      lat: 49 + i * 0.0001, lon: -123, ts: new Date(sec(startS + i * step)).toISOString(),
    })),
    ...extra,
  };
}

test('normTs accepts epoch ms, epoch seconds, numeric strings, ISO and Date', () => {
  assert.equal(normTs(T0), T0);
  assert.equal(normTs(T0 / 1000), T0);
  assert.equal(normTs(String(T0)), T0);
  assert.equal(normTs(String(T0 / 1000)), T0);
  assert.equal(normTs('2026-11-01T15:00:00Z'), T0);
  assert.equal(normTs('2026-11-01T15:00:00.000+00:00'), T0);
  assert.equal(normTs(new Date(T0)), T0);
  assert.equal(normTs(1762009200.5), 1762009200500); // fractional seconds
  for (const bad of [null, undefined, '', 'not a date', 0, -5, NaN, {}]) {
    assert.equal(normTs(bad), null, `normTs(${String(bad)})`);
  }
});

test('buildReplay drops bad points, coerces strings and sorts by time', () => {
  const r = buildReplay([{
    uas_id: 'A',
    path: [
      { lat: '49.0002', lon: '-123', ts: sec(2) },          // strings + epoch ms
      { lat: 49.0001, lon: -123, ts: (sec(1)) / 1000 },     // epoch seconds
      { lat: 0, lon: 0, ts: sec(3) },                       // no-fix
      { lat: 95, lon: -123, ts: sec(4) },                   // out of range
      { lat: 49, lon: 181, ts: sec(5) },                    // out of range
      { lat: 49, lon: -123, ts: 'garbage' },                // bad ts
      { lat: null, lon: -123, ts: sec(6) },                 // missing
      { lat: 49.0000, lon: -123, ts: new Date(sec(0)).toISOString() },
    ],
  }, null, 'junk', { uas_id: 'EMPTY', path: [] }]);
  assert.equal(r.drones.length, 1);
  const d = r.drones[0];
  assert.deepEqual(d.points.map(p => p.t), [sec(0), sec(1), sec(2)]);
  assert.equal(d.points[2].lat, 49.0002);
  assert.equal(d.start, sec(0));
  assert.equal(d.end, sec(2));
});

test('no path falls back to last_lat/last_lon/last_seen as one point', () => {
  const r = buildReplay([{
    uas_id: 'B', path: null, last_lat: '49.5', last_lon: '-123.5', last_seen: new Date(sec(10)).toISOString(),
    alt_agl_m: '30', op_lat: '49.4', op_lon: '-123.4', nickname: 'Bravo', model: 'Mavic 3',
  }]);
  assert.equal(r.drones.length, 1);
  const d = r.drones[0];
  assert.deepEqual(d.points, [{ t: sec(10), lat: 49.5, lon: -123.5, agl: 30, spd: null }]);
  assert.equal(d.name, 'Bravo');
  assert.equal(d.model, 'Mavic 3');
  assert.deepEqual(d.pilot, [-123.4, 49.4]);
  // Single point still gets a minimum-length window.
  assert.equal(r.activeMs, MIN_WINDOW_MS);
});

test('nickname map wins over row nickname; op 0,0 is not a pilot', () => {
  const r = buildReplay([row('C', 0, 2, 1, { nickname: 'Row', op_lat: 0, op_lon: 0 })], { C: 'Map' });
  assert.equal(r.drones[0].name, 'Map');
  assert.equal(r.drones[0].pilot, null);
});

test('rows with the same uas_id merge into one drone', () => {
  const r = buildReplay([row('D', 0, 3), row('D', 3, 3)]);
  assert.equal(r.drones.length, 1);
  assert.equal(r.drones[0].points.length, 6);
});

test('window merge: gap at the threshold merges, just over splits', () => {
  const gapS = MERGE_GAP_MS / 1000;
  // A: 0..10 s. B starts exactly 90 s after A ends → one window.
  let r = buildReplay([row('A', 0, 11), row('B', 10 + gapS, 11)]);
  assert.equal(r.windows.length, 1);
  assert.equal(r.activeMs, (20 + gapS) * 1000);
  // 91 s gap → two windows; idle time is skipped.
  r = buildReplay([row('A', 0, 11), row('B', 11 + gapS, 11)]);
  assert.equal(r.windows.length, 2);
  assert.equal(r.activeMs, 20_000);
  assert.equal(r.windows[1].offset, 10_000);
  assert.equal(r.start, sec(0));
  assert.equal(r.end, sec(21 + gapS));
});

test("one drone's own long gap splits it into two windows", () => {
  const r = buildReplay([{
    uas_id: 'E',
    path: [...row('E', 0, 11).path, ...row('E', 3 * 3600, 11).path],
  }]);
  assert.equal(r.windows.length, 2);
  assert.equal(r.activeMs, 20_000);
});

test('progress ↔ real time round trip and gap handling', () => {
  const r = buildReplay([row('A', 0, 11), row('B', 1000, 21)]);
  const w = r.windows;
  assert.equal(w.length, 2);
  assert.equal(r.activeMs, 30_000);
  for (const p of [0, 1, 5_000, 9_999, 10_000, 15_000, 29_999, 30_000]) {
    assert.equal(toProgress(w, toRealTime(w, p)), p, `progress ${p}`);
  }
  assert.equal(toRealTime(w, 10_000), sec(1000));     // second window start
  assert.equal(toRealTime(w, 99_999), sec(1020));     // clamped to end
  assert.equal(toRealTime(w, -5), sec(0));            // clamped to start
  assert.equal(toProgress(w, sec(500)), 10_000);      // inside gap → next window
  assert.equal(toProgress(w, sec(-50)), 0);
  assert.equal(toProgress(w, sec(5000)), 30_000);
  assert.equal(windowIndexAt(w, 0), 0);
  assert.equal(windowIndexAt(w, 9_999), 0);
  assert.equal(windowIndexAt(w, 10_000), 1);
  assert.equal(windowIndexAt([], 0), -1);
});

test('frameAt interpolates position, speed, bearing and AGL', () => {
  const r = buildReplay([{
    uas_id: 'F', alt_agl_m: 50, last_altitude: 150,
    path: [
      { lat: 49, lon: -123, alt: 100, ts: sec(0) },
      { lat: 49.001, lon: -123, alt: 150, ts: sec(10) },
    ],
  }]);
  const d = r.drones[0];
  assert.equal(frameAt(d, sec(-1)).state, 'pending');
  const f = frameAt(d, sec(5));
  assert.equal(f.state, 'flying');
  assert.equal(f.holding, false);
  assert.ok(Math.abs(f.lat - 49.0005) < 1e-9);
  assert.equal(f.lon, -123);
  assert.ok(Math.abs(f.bearing) < 1e-6 || Math.abs(f.bearing - 360) < 1e-6, `north, got ${f.bearing}`);
  // 0.001° lat ≈ 111.2 m in 10 s.
  assert.ok(Math.abs(f.speed - 11.12) < 0.05, `speed ${f.speed}`);
  // Point AGL = alt + (alt_agl_m - last_altitude): 0 m then 50 m.
  assert.equal(d.points[0].agl, 0);
  assert.equal(d.points[1].agl, 50);
  assert.equal(f.agl, 25);
  const done = frameAt(d, sec(11));
  assert.equal(done.state, 'done');
  assert.equal(done.lat, 49.001);
});

test('per-point alt_agl_m and spd win when present', () => {
  const d = buildReplay([{
    uas_id: 'G',
    path: [
      { lat: 49, lon: -123, ts: sec(0), alt_agl_m: 10, spd: 4 },
      { lat: 49.001, lon: -123, ts: sec(10), alt_agl_m: 30, spd: 8 },
    ],
  }]).drones[0];
  const f = frameAt(d, sec(5));
  assert.equal(f.agl, 20);
  assert.equal(f.speed, 6);
});

test('frameAt holds position across gaps longer than HOLD_GAP_MS', () => {
  const holdS = HOLD_GAP_MS / 1000;
  const d = buildReplay([{
    uas_id: 'H',
    path: [
      { lat: 49, lon: -123, ts: sec(0) },
      { lat: 49.01, lon: -123, ts: sec(holdS + 1) },
    ],
  }]).drones[0];
  const f = frameAt(d, sec(60));
  assert.equal(f.holding, true);
  assert.equal(f.lat, 49);
  // At exactly the threshold it still interpolates.
  const d2 = buildReplay([{
    uas_id: 'H2',
    path: [
      { lat: 49, lon: -123, ts: sec(0) },
      { lat: 49.01, lon: -123, ts: sec(holdS) },
    ],
  }]).drones[0];
  const f2 = frameAt(d2, sec(holdS / 2));
  assert.equal(f2.holding, false);
  assert.ok(Math.abs(f2.lat - 49.005) < 1e-9);
});

test('trails: progress trail ends at the playhead; long gaps break the line', () => {
  const holdS = HOLD_GAP_MS / 1000;
  const d = buildReplay([{
    uas_id: 'T',
    path: [
      { lat: 49, lon: -123, ts: sec(0) },
      { lat: 49.001, lon: -123, ts: sec(10) },
      { lat: 49.002, lon: -123, ts: sec(20) },
      { lat: 49.1, lon: -123, ts: sec(20 + holdS + 1) },
      { lat: 49.101, lon: -123, ts: sec(30 + holdS + 1) },
    ],
  }]).drones[0];
  assert.equal(fullTrail(d).length, 2);
  assert.deepEqual(trailUpTo(d, sec(-1)), []);
  const t = trailUpTo(d, sec(15));
  assert.equal(t.length, 1);
  assert.equal(t[0].length, 3);
  assert.ok(Math.abs(t[0][2][1] - 49.0015) < 1e-9);
  // While holding in the gap no line is drawn toward the next fix.
  const hold = trailUpTo(d, sec(60));
  assert.equal(hold.length, 1);
  assert.deepEqual(hold[0][hold[0].length - 1], [-123, 49.002]);
});

test('boundsOf includes pilot positions; single point gives zero-size bounds', () => {
  const r = buildReplay([
    row('A', 0, 3, 1, { op_lat: 48.9, op_lon: -123.2 }),
    { uas_id: 'S', last_lat: 49.3, last_lon: -122.9, last_seen: sec(1) },
  ]);
  assert.deepEqual(boundsOf(r.drones), { minLat: 48.9, maxLat: 49.3, minLon: -123.2, maxLon: -122.9 });
  const one = buildReplay([{ uas_id: 'S', last_lat: 49.3, last_lon: -122.9, last_seen: sec(1) }]);
  assert.deepEqual(boundsOf(one.drones), { minLat: 49.3, maxLat: 49.3, minLon: -122.9, maxLon: -122.9 });
  assert.equal(boundsOf([]), null);
});

test('empty input', () => {
  const r = buildReplay([]);
  assert.deepEqual(r, { drones: [], windows: [], start: 0, end: 0, activeMs: 0 });
  assert.equal(toRealTime(r.windows, 100), 0);
  assert.equal(toProgress(r.windows, 100), 0);
});

test('fmtElapsed', () => {
  assert.equal(fmtElapsed(0), '0:00');
  assert.equal(fmtElapsed(999), '0:00');
  assert.equal(fmtElapsed(61_000), '1:01');
  assert.equal(fmtElapsed(59 * 60_000 + 59_999), '59:59');
  assert.equal(fmtElapsed(3_600_000), '1:00:00');
  assert.equal(fmtElapsed(3 * 3_600_000 + 5 * 60_000 + 7_000), '3:05:07');
  assert.equal(fmtElapsed(-5), '0:00');
  assert.equal(fmtElapsed(NaN), '0:00');
});

test('autoSpeedIndex picks the slowest speed fitting ~40 s', () => {
  assert.equal(autoSpeedIndex(30_000), 0);          // 1x
  assert.equal(autoSpeedIndex(40_000), 0);
  assert.equal(autoSpeedIndex(5 * 60_000), 2);      // 300 s / 10 = 30 s
  assert.equal(autoSpeedIndex(20 * 60_000), 3);     // 1200 s / 30 = 40 s
  assert.equal(autoSpeedIndex(10 * 3_600_000), 6);  // capped at 300x
});

// ---------------------------------------------------------------- ranges

const H = 3_600_000;

test('clipReplay keeps from <= t <= to inclusively and rebuilds windows', () => {
  // A: 0..10 s, B: 1000..1020 s (two windows).
  const r = buildReplay([row('A', 0, 11), row('B', 1000, 21)]);
  const c = clipReplay(r, sec(5), sec(1010));
  assert.deepEqual(c.drones.map(d => d.id), ['A', 'B']);
  const [a, b] = c.drones;
  assert.equal(a.points[0].t, sec(5));                 // from inclusive
  assert.equal(a.points.length, 6);                    // 5..10
  assert.equal(b.points[b.points.length - 1].t, sec(1010)); // to inclusive
  assert.equal(b.points.length, 11);                   // 1000..1010
  assert.equal(a.start, sec(5));
  assert.equal(b.end, sec(1010));
  assert.equal(c.windows.length, 2);
  assert.deepEqual(c.windows[0], { start: sec(5), end: sec(10), offset: 0 });
  assert.deepEqual(c.windows[1], { start: sec(1000), end: sec(1010), offset: 5_000 });
  assert.equal(c.activeMs, 15_000);
  assert.equal(c.start, sec(5));
  assert.equal(c.end, sec(1010));
  // Just past a point excludes it.
  const ex = clipReplay(r, sec(5) + 1, sec(10) - 1);
  assert.deepEqual(ex.drones[0].points.map(p => p.t), [6, 7, 8, 9].map(sec));
});

test('clipReplay drops drones entirely outside and keeps ids, names, pilots', () => {
  const r = buildReplay([
    row('A', 0, 11, 1, { nickname: 'Alpha', op_lat: 48.9, op_lon: -123.2 }),
    row('B', 1000, 21),
  ]);
  const c = clipReplay(r, sec(-100), sec(500));
  assert.deepEqual(c.drones.map(d => d.id), ['A']);
  assert.equal(c.drones[0].name, 'Alpha');
  assert.deepEqual(c.drones[0].pilot, [-123.2, 48.9]);
  assert.equal(c.windows.length, 1);
  assert.equal(c.activeMs, 10_000);
  // A range in the gap between points has nothing.
  assert.equal(clipReplay(r, sec(10.5), sec(10.9)).drones.length, 0);
});

test('clipReplay does not mutate its input', () => {
  const r = buildReplay([row('A', 0, 11), row('B', 1000, 21)]);
  const snapshot = JSON.stringify(r);
  const c = clipReplay(r, sec(3), sec(1005));
  assert.equal(JSON.stringify(r), snapshot);
  assert.notEqual(c.drones[0], r.drones[0]);
  assert.notEqual(c.drones[0].points, r.drones[0].points);
});

test('clipReplay empty results are safe', () => {
  const r = buildReplay([row('A', 0, 11)]);
  const empty = { drones: [], windows: [], start: 0, end: 0, activeMs: 0 };
  assert.deepEqual(clipReplay(r, sec(100), sec(200)), empty);
  assert.deepEqual(clipReplay(r, sec(10), sec(0)), empty);   // inverted range
  assert.deepEqual(clipReplay(buildReplay([]), 0, Date.now()), empty);
  assert.equal(toRealTime(empty.windows, 5), 0);
});

test('round trip: clipping to the full span reproduces the original', () => {
  const r = buildReplay([
    row('A', 0, 11), row('B', 1000, 21),
    { uas_id: 'S', last_lat: 49.3, last_lon: -122.9, last_seen: sec(5000) }, // single point, min window
  ]);
  const all = presetRange(r, 'all');
  const c = clipReplay(r, all.from, all.to);
  assert.deepEqual(c.windows, r.windows);
  assert.equal(c.activeMs, r.activeMs);
  assert.equal(c.start, r.start);
  assert.equal(c.end, r.end);
  assert.deepEqual(c.drones, r.drones);
});

test('presetRange is relative to data.end; all is the full span', () => {
  const r = buildReplay([row('A', 0, 11), row('B', 30 * 3600, 11)]);
  assert.equal(r.end, sec(30 * 3600 + 10));
  for (const [p, h] of [['1h', 1], ['6h', 6], ['12h', 12], ['24h', 24]]) {
    assert.deepEqual(presetRange(r, p), { from: r.end - h * H, to: r.end }, p);
  }
  assert.deepEqual(presetRange(r, 'all'), { from: r.start, to: r.end });
  // 24h relative to the newest point drops the flight 30 h earlier.
  const last24 = presetRange(r, '24h');
  assert.deepEqual(clipReplay(r, last24.from, last24.to).drones.map(d => d.id), ['B']);
});

// Local-time helpers so the day tests hold in any TZ the suite runs in.
const local = (y, mo, d, h = 0, mi = 0) => new Date(y, mo, d, h, mi).getTime();
function pathRow(uas, startMs, n, stepMs = 1000) {
  return {
    uas_id: uas,
    path: Array.from({ length: n }, (_, i) => ({ lat: 49 + i * 0.0001, lon: -123, ts: startMs + i * stepMs })),
  };
}

test('dayBuckets groups flight windows by local day with flight and drone counts', () => {
  const r = buildReplay([
    pathRow('A', local(2026, 10, 27, 9), 60),            // Nov 27 flight 1
    pathRow('B', local(2026, 10, 27, 9, 0) + 5000, 30),  // same window as A
    pathRow('A', local(2026, 10, 27, 15), 60),           // Nov 27 flight 2
    pathRow('C', local(2026, 10, 28, 10), 60),           // Nov 28
  ]);
  const b = dayBuckets(r);
  assert.deepEqual(b.map(x => x.label), ['Nov 27', 'Nov 28']);
  assert.equal(b[0].dayStart, local(2026, 10, 27));
  assert.equal(b[0].flights, 2);
  assert.equal(b[0].drones, 2);
  assert.equal(b[0].dayEnd, local(2026, 10, 28) - 1);
  assert.equal(b[1].flights, 1);
  assert.equal(b[1].drones, 1);
  assert.deepEqual(dayBuckets(buildReplay([])), []);
});

test('dayBuckets: a window crossing midnight counts once, toward its start day', () => {
  // 23:58 → 00:03, one point every 10 s: one continuous window.
  const start = local(2026, 10, 28, 23, 58);
  const r = buildReplay([pathRow('M', start, 31, 10_000), pathRow('N', local(2026, 10, 29, 12), 10)]);
  assert.equal(r.windows.length, 2);
  const b = dayBuckets(r);
  assert.deepEqual(b.map(x => [x.label, x.flights, x.drones]), [['Nov 28', 1, 1], ['Nov 29', 1, 1]]);
  // The day chip's range reaches the end of the flight past midnight.
  assert.equal(b[0].dayEnd, start + 300_000);
  const c = clipReplay(r, b[0].dayStart, b[0].dayEnd);
  assert.deepEqual(c.drones.map(d => d.id), ['M']);
  assert.equal(c.drones[0].points.length, 31);
});

test('range labels', () => {
  assert.equal(fmtClock12(local(2026, 10, 28, 0, 5)), '12:05 AM');
  assert.equal(fmtClock12(local(2026, 10, 28, 14, 0)), '2:00 PM');
  assert.equal(fmtSpan(local(2026, 10, 28, 14), local(2026, 10, 28, 18)), 'Nov 28 2:00 PM → 6:00 PM');
  assert.equal(fmtSpan(local(2026, 10, 28, 22), local(2026, 10, 29, 2)), 'Nov 28 10:00 PM → Nov 29 2:00 AM');
});
