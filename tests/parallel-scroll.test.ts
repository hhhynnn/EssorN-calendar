import assert from 'node:assert/strict';
import test from 'node:test';
import { DayScroll } from '../src/parallel-scroll.ts';

function timeline(width = 200, reduced = false) {
  let now = 0, id = 0, first = 0, settled = 0;
  const frames = new Map<number, FrameRequestCallback>();
  const shifts: number[] = [];
  const win = {
    performance: { now: () => now },
    matchMedia: () => ({ matches: reduced }),
    requestAnimationFrame(fn: FrameRequestCallback) { frames.set(++id, fn); return id; },
    cancelAnimationFrame(id: number) { frames.delete(id); },
  } as unknown as Window;
  const scroll = new DayScroll(win, () => width, days => { first += days; shifts.push(days); }, () => {}, () => settled++);
  const x = () => (first + scroll.position) * width;
  const steps: number[] = [];
  function frame(ms = 1000 / 60) {
    now += ms;
    const before = x();
    const callbacks = [...frames.values()];
    frames.clear();
    for (const callback of callbacks) callback(now);
    steps.push(x() - before);
  }
  function wheel(deltaX: number, options: Partial<WheelEvent> = {}) {
    let handled = false;
    scroll.wheel({ deltaX, deltaY: 0, deltaMode: 0, preventDefault: () => { handled = true; }, ...options } as WheelEvent);
    return handled;
  }
  function finish(ms = 1000 / 60) {
    for (let i = 0; i < 240 && frames.size; i++) frame(ms);
    assert.equal(scroll.moving, false);
    assert.equal(scroll.position, 0);
    return settled;
  }
  return { scroll, frame, wheel, x, steps, shifts, finish };
}

function assertBraking(distances: number[]) {
  for (let i = 1; i < distances.length; i++) {
    assert.ok(distances[i] > 0, 'no pause or reversal before the last frame');
    assert.ok(distances[i] <= distances[i - 1] + 1e-7, 'the final approach must never accelerate');
  }
}

test('a swipe lands at zero speed on one continuous constant-deceleration curve', () => {
  for (const direction of [1, -1]) {
    for (const hz of [60, 120]) {
      const t = timeline();
      const period = 1000 / hz;
      for (let i = 0; i < hz / 10; i++) {
        t.wheel(direction * period * 1.2);
        t.frame(period);
      }
      const start = t.steps.length - 1;
      assert.equal(t.finish(period), 1);
      const coast = t.steps.slice(start).map(x => direction * x);
      assertBraking(coast);
      // The first and last samples may cover a partial frame of deceleration.
      assert.ok(coast.length > 4);
      const dv = coast[1] - coast[2];
      assert.ok(dv > 0);
      for (let i = 3; i < coast.length - 1; i++) {
        assert.ok(Math.abs(coast[i - 1] - coast[i] - dv) < 1e-6);
      }
      assert.equal(t.x(), direction * 200);
    }
  }
});

test('a noisy trackpad tail cannot restart motion after the planned landing', () => {
  const t = timeline();
  for (const dx of [8, 22, 34, 25, 20, 17, 15, 16, 11, 12, 8, 5, 4, 2, 1, 5, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1]) {
    t.wheel(dx);
    t.frame();
  }
  assert.equal(t.finish(), 1);
  const peak = t.steps.indexOf(Math.max(...t.steps));
  const end = t.steps.indexOf(0, peak);
  assert.ok(end > peak);
  assertBraking(t.steps.slice(peak, end));
  assert.ok(t.steps.slice(end).every(dx => dx === 0));
  assert.equal(t.x(), 200);
  t.wheel(-55);
  t.frame();
  assert.ok(t.x() < 200, 'an intentional reversal takes effect immediately');
});

test('a sustained swipe never crosses its landing edge, even across buffer changes', () => {
  for (const direction of [1, -1]) {
    for (const [dx, frames, days] of [[10, 23, 1], [6, 37, 1], [12, 20, 1], [10, 45, 2], [10, 84, 4]]) {
      const t = timeline();
      for (let i = 0; i < frames; i++) {
        t.wheel(direction * dx);
        t.frame();
      }
      assert.equal(t.finish(), 1);
      assert.equal(t.x(), direction * days * 200);
      assert.ok(t.steps.every(step => direction * step >= -1e-7), 'no reverse frame on approach');
    }
  }
});

function assertGentleCorrection(steps: number[], incoming: number) {
  const turn = steps.findIndex(x => x < 0);
  assert.ok(turn > 0 && turn <= 6, 'braking and turning start immediately');
  assertBraking([incoming, ...steps.slice(0, turn)]);
  const returning = steps.slice(turn).map(x => -x);
  assert.ok(returning.length > 6 && returning.every(x => x > 0), 'one turn without a stop or rebound');
  const peak = Math.max(...returning);
  assert.ok(peak < incoming && returning[0] < peak / 2 && returning.at(-1)! < peak / 2);
  assertBraking(returning.slice(returning.indexOf(peak)));
}

test('a slow header drag follows the pointer and gently corrects a small overrun', () => {
  for (const direction of [1, -1]) {
    const t = timeline();
    for (let i = 0; i < 37; i++) {
      t.frame();
      t.scroll.pan(direction * 6);
      assert.ok(Math.abs(direction * t.x() - (i + 1) * 6) < 1e-6);
    }
    const release = t.steps.length;
    t.scroll.snap();
    assert.equal(t.finish(), 1);
    assert.equal(t.x(), direction * 200);
    assertGentleCorrection(t.steps.slice(release).map(x => x * direction), 6);
  }
});

test('slightly crossing an edge does not commit to another day, including after a rebase', () => {
  for (const direction of [1, -1]) {
    for (const hz of [60, 120]) {
      for (const days of [1, 3, 4]) {
        const t = timeline();
        const period = 1000 / hz;
        const dx = direction * .6 * period;
        for (let i = 0; i < (days * 20 + 7) * hz / 60; i++) {
          t.wheel(dx);
          t.frame(period);
        }
        const overrun = direction * t.x() - days * 200;
        assert.ok(overrun > 0 && overrun < 15);
        const release = t.steps.length;
        assert.equal(t.finish(period), 1);
        assert.equal(t.x(), direction * days * 200);
        assertGentleCorrection(t.steps.slice(release).map(x => direction * x), Math.abs(dx));
      }
    }
  }
});

test('a late wheel sample cannot interrupt a correction or restart it after settling', () => {
  const t = timeline();
  for (let i = 0; i < 27; i++) {
    t.wheel(10);
    t.frame();
  }
  for (let i = 0; i < 6; i++) t.frame();
  t.wheel(3);
  assert.equal(t.finish(), 1);
  assert.equal(t.x(), 200);
  t.wheel(-3);
  t.frame();
  assert.equal(t.finish(), 1);
  assert.equal(t.x(), 200);
});

test('a fading tail and late stray pixels cannot pull the week off an aligned edge', () => {
  for (const hz of [60, 120]) {
    const t = timeline(187.875);
    const period = 1000 / hz;
    for (let i = 0; i < hz / 3; i++) {
      t.wheel(.63 * period);
      t.frame(period);
    }
    const last = t.steps.length - 1;
    for (const rate of [.42, .36, .27, .12, .06]) {
      t.wheel(rate * period);
      t.frame(period);
    }
    assert.equal(t.finish(period), 1);
    assertBraking(t.steps.slice(last));
    assert.equal(t.x(), 187.875);
    t.frame(100);
    for (const dx of [2, 1, 1]) {
      t.wheel(dx);
      t.frame(period);
      assert.equal(t.x(), 187.875);
    }
    assert.equal(t.finish(period), 1);
  }
});

test('a short header pull never gains extra distance on release', () => {
  const t = timeline();
  t.scroll.pan(42);
  assert.equal(t.x(), 42);
  t.scroll.snap();
  t.finish();
  assert.ok(t.steps.every(step => step <= 0));
  assert.equal(t.x(), 0);
});

test('a three-day swipe consumes the entire rendered strip without a mid-glide rebuild', () => {
  const t = timeline();
  for (let i = 0; i < 10; i++) {
    t.wheel(40);
    t.frame();
  }
  t.finish();
  assert.deepEqual(t.shifts, [3]);
  assertBraking(t.steps.slice(9));
});

test('a long fast swipe rebases multiple times and saves only the aligned final edge', () => {
  const t = timeline(185.5);
  for (let i = 0; i < 18; i++) {
    t.wheel(45);
    t.frame();
  }
  assert.equal(t.finish(), 1);
  assert.ok(t.x() > 4 * 185.5);
  assertBraking(t.steps.slice(17));
  assert.equal(t.x() % 185.5, 0);
});

test('header and touch panning carry their release speed into the next frame', () => {
  const t = timeline();
  for (let i = 0; i < 6; i++) {
    t.frame(16);
    t.scroll.pan(19);
  }
  t.scroll.snap();
  const start = t.steps.length;
  assert.equal(t.finish(16), 1);
  assertBraking([19, ...t.steps.slice(start)]);
  assert.equal(t.x(), 200);
  t.scroll.pan(28);
  t.frame(150);
  t.scroll.snap();
  assert.equal(t.finish(), 2);
  assert.equal(t.x(), 200, 'holding still drops the earlier velocity');
});

test('reversal, reset, discrete navigation and vertical wheel handling stay independent', () => {
  const t = timeline();
  assert.ok(!t.wheel(0, { deltaY: 120 }));
  assert.ok(!t.wheel(120, { ctrlKey: true }));
  assert.ok(t.wheel(0, { shiftKey: true, deltaY: 100 }));
  t.frame();
  const before = t.x();
  t.wheel(-100);
  t.frame();
  assert.ok(t.x() < before);
  t.scroll.reset();
  assert.equal(t.finish(), 0);
  t.scroll.step(1);
  assert.equal(t.finish(), 1);
  assert.equal(t.x(), 200);
  t.scroll.travel(-7);
  assert.equal(t.finish(), 2);
  assert.equal(t.x(), -1200);
});

test('reduced motion accumulates small input without running an inertial animation', () => {
  const t = timeline(200, true);
  for (let i = 0; i < 10; i++) t.wheel(20);
  assert.equal(t.finish(), 1);
  assert.equal(t.x(), 200);
  assert.deepEqual(t.steps, []);
});
