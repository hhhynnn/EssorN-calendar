import assert from 'node:assert/strict';
import test from 'node:test';
import { moveAllDayTask, parseTask } from '../src/markdown.ts';
import { indexTasks } from '../src/parallel-layout.ts';
import { adjustSpan, dayWidth, defaultDayWidth, maxDayWidth, minDayWidth, sortSpans, TimelineAxis } from '../src/timeline-layout.ts';

const today = '2026-12-22';
function task(line: string) {
  const parsed = parseTask(line, 0);
  assert.ok(parsed);
  return parsed;
}

test('day width is bounded, not a preset duration, and partial edge days are visible', () => {
  assert.equal(dayWidth(Infinity), defaultDayWidth);
  assert.equal(dayWidth(-1), minDayWidth);
  assert.equal(dayWidth(42), 60);
  assert.equal(dayWidth(59), 60);
  assert.equal(new TimelineAxis(today, 86).zoom(1, 55).width, 60);
  assert.equal(dayWidth(9999), maxDayWidth);
  assert.equal(dayWidth(105.6), 106);
  const a = new TimelineAxis(today, 80);
  assert.equal(a.count(800), 10);
  assert.equal(a.count(801), 11);
  assert.equal(a.pan(1).count(800), 11);
  assert.equal(a.zoom(160, 0).count(800), 5);
  assert.equal(a.pan(-1).left(today), 1);
  assert.equal(a.pan(-81).first, '2026-12-20');
});

test('pinch zoom keeps the same fraction of the day at the pointer across New Year', () => {
  const a = new TimelineAxis('2026-12-29', 84).pan(-21.75);
  for (const x of [0, 101, 420, 763.25]) {
    const focus = a.date(x);
    for (const w of [42, 60, 87, 165, 220]) {
      const next = a.zoom(w, x);
      assert.equal(next.date(x), focus);
      assert.ok(Math.abs((x - next.left(focus)) / next.width - (x - a.left(focus)) / a.width) < 1e-8);
    }
  }
});

test('all-day drag moves an existing checkbox and allocations without changing annotations or completion', () => {
  const original = '- [x] [[Plan]] #任务 🛫 2026-12-30 📅 2027-01-02 ✅ 2026-12-22 🔁 every week %%ecn-slot 2026-12-31 09:07-10:04%% ^plan';
  const moved = moveAllDayTask(task(original), 2, today);
  assert.equal(moved, '- [x] [[Plan]] #任务 🛫 2027-01-01 📅 2027-01-04 ✅ 2026-12-22 🔁 every week %%ecn-slot 2027-01-02 09:07-10:04%% ^plan');
  assert.equal(moveAllDayTask(task(moved), -2, today), original);
  assert.equal(moveAllDayTask(task(original), 0, today), original);
});

test('moving a due-only or scheduled span does not synthesize an absent field or erase times', () => {
  for (const [before, after] of [
    ['📅 2026-12-22', '📅 2026-12-20'],
    ['⏳ 2026-12-21 📅 2026-12-25', '⏳ 2026-12-19 📅 2026-12-23'],
    ['[start:: 2026-12-21 14:33] [due:: 2026-12-24 00:00]', '[start:: 2026-12-19 14:33] [due:: 2026-12-22 00:00]'],
  ]) {
    assert.equal(moveAllDayTask(task('- [ ] A ' + before), -2, today), '- [ ] A ' + after);
  }
});

test('list sorting leaves the lane index intact and resize respects midnight and the 24-hour minimum', () => {
  const { spans } = indexTasks(['📅 2026-12-19', '🛫 2026-12-20 12:00 📅 2026-12-25 00:00', '📅 2026-12-23',
    '🛫 2026-12-20 14:00 📅 2026-12-20 14:30', '', '⏳ 2026-12-20'].map((s, i) =>
      ({ path: 'day.md', task: task('- [ ] ' + i + ' ' + s) })));
  assert.deepEqual(sortSpans(spans, 'multi').map(s => s.entry.task.title), ['1', '0', '2']);
  assert.deepEqual(sortSpans(spans, 'end').map(s => s.entry.task.title), ['0', '2', '1']);
  assert.deepEqual(sortSpans(spans, 'start').map(s => s.entry.task.title), ['0', '1', '2']);
  assert.deepEqual(adjustSpan(spans[1], 'move', -1), { first: '2026-12-19', last: '2026-12-23' });
  assert.deepEqual(adjustSpan(spans[1], 'end', -5), {
    first: '2026-12-20', last: '2026-12-21', stamp: { date: '2026-12-22', minute: 0 },
  });
});
