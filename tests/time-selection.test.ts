import assert from 'node:assert/strict';
import test from 'node:test';
import type { Entry } from '../src/layout.ts';
import { parseTask } from '../src/markdown.ts';
import { changeTime, dragTime, initialPickerTime, opensOnTimeline, pickerEndsNextDay, pickerMinute, presets, previewRange, readTime, scheduledBlocks } from '../src/time-selection.ts';
import { DAY_MINUTES } from '../src/time.ts';
import { timedSchedule } from '../src/todos.ts';

const initial = { start: 547, end: 592 };
const day = '2026-12-31';
const nextDay = '2027-01-01';
const at = (hour: number, minute: number) => new Date(2026, 11, 31, hour, minute);
const unscheduled = { start: null, end: null };

test('only timed tasks on the local day skip the calendar in task editors', () => {
  const now = at(12, 10);
  const today = { date: day, minute: null };
  assert.equal(opensOnTimeline(unscheduled, now), false);
  assert.equal(opensOnTimeline({ start: null, end: today }, now), false);
  assert.equal(opensOnTimeline({ start: today, end: today }, now), false);
  assert.equal(opensOnTimeline(timedSchedule(day, initial), now), true);
  assert.equal(opensOnTimeline(timedSchedule(nextDay, initial), now), false);
  assert.equal(opensOnTimeline(timedSchedule(day, initial), at(24, 0)), false);
  assert.equal(opensOnTimeline({ start: null, end: { date: day, minute: 0 } }, now), true);
  assert.equal(opensOnTimeline({ start: { date: day, minute: 0 }, end: null }, now), true);
  assert.equal(opensOnTimeline({ start: today, end: { date: nextDay, minute: 500 } }, now), false);
  for (const end of [1440, 1455]) {
    const night = timedSchedule(day, { start: 1425, end });
    assert.equal(opensOnTimeline(night, now), true);
    assert.equal(opensOnTimeline(night, at(24, 0)), false);
  }
});

test('unscheduled pickers start on the next quarter and default to thirty minutes', () => {
  for (const [hour, minute, start] of [[0, 0, 15], [9, 7, 555], [9, 15, 570], [9, 29, 570],
    [9, 30, 585], [9, 44, 585], [9, 45, 600], [9, 59, 600], [23, 29, 1410]]) {
    assert.deepEqual(initialPickerTime(day, unscheduled, at(hour, minute)),
      { day, range: { start, end: start + 30 } });
  }
  const allDay = { start: null, end: { date: nextDay, minute: null } };
  assert.deepEqual(initialPickerTime(nextDay, allDay, at(12, 35)), { day: nextDay, range: { start: 765, end: 795 } });
});

test('previously assigned times retain their minutes and duration, including a midnight finish', () => {
  for (const range of [initial, { start: 0, end: 20 }, { start: 1380, end: DAY_MINUTES }]) {
    assert.deepEqual(initialPickerTime(day, timedSchedule(day, range), at(23, 58)), { day, range });
  }
  assert.deepEqual(initialPickerTime(day, { start: null, end: { date: day, minute: 630 } }, at(18, 5)).range,
    { start: 600, end: 630 });
});

test('late defaults keep the full half hour and roll the date only when today has ended', () => {
  const range = { start: 1425, end: 1455 };
  assert.deepEqual(initialPickerTime(day, unscheduled, at(23, 38)), { day, range });
  const saved = timedSchedule(day, range);
  assert.deepEqual(saved, { start: { date: day, minute: 1425 }, end: { date: nextDay, minute: 15 } });
  assert.ok(pickerEndsNextDay(saved));
  assert.deepEqual(initialPickerTime(day, saved, at(8, 0)), { day, range });
  assert.deepEqual(previewRange(1426, 30, 5, 1500), range);
  assert.deepEqual(changeTime(range, 'start', 1426, 1500), { start: 1426, end: 1456 });
  assert.deepEqual(dragTime(range, 'end', 1455, 1465, 5, undefined, 1500), { start: 1425, end: 1465 });
  assert.deepEqual(previewRange(1438, 180, 5, 1500), { start: 1260, end: 1440 });
  assert.deepEqual(changeTime({ start: 1340, end: 1410 }, 'end', 1470, 1500), { start: 1340, end: 1440 });
  for (const date of [day, nextDay]) {
    assert.deepEqual(initialPickerTime(date, unscheduled, at(23, 45)), { day: nextDay, range: { start: 0, end: 30 } });
  }
});

test('the picker clock follows the local minute on the selected date only', () => {
  assert.equal(pickerMinute(day, at(0, 0)), 0);
  assert.equal(pickerMinute(day, at(9, 7)), 547);
  assert.equal(pickerMinute(day, at(23, 59)), 1439);
  assert.equal(pickerMinute(nextDay, at(23, 59)), null);
  assert.equal(pickerMinute(day, at(24, 0)), null);
  assert.equal(pickerMinute(nextDay, at(24, 0)), 0);
});

test('all shortcut previews preserve their exact length without modifying the selected time', () => {
  for (const length of presets) {
    assert.deepEqual(previewRange(813.7, length), { start: 810, end: 810 + length });
    assert.deepEqual(previewRange(-3, length), { start: 0, end: length });
    assert.deepEqual(previewRange(1438, length), { start: 1440 - length, end: 1440 });
  }
  assert.deepEqual(previewRange(813.7, 17, 1), { start: 813, end: 830 });
});

test('a picker drag uses the preview start across a five-minute edge and when clamped at midnight', () => {
  const shown = previewRange(814.9, 30);
  assert.deepEqual(dragTime(initial, 'draw', 815.2, 845, 5, shown.start), { start: 810, end: 845 });
  const late = previewRange(1438, 17);
  assert.deepEqual(dragTime(initial, 'draw', 1438, 1440, 5, late.start), late);
});

test('drawing in either direction includes the slot the pointer started in', () => {
  assert.deepEqual(dragTime(initial, 'draw', 814.8, 848), { start: 810, end: 850 });
  assert.deepEqual(dragTime(initial, 'draw', 814.8, 775), { start: 775, end: 815 });
  assert.deepEqual(dragTime(initial, 'draw', 0, 0), { start: 0, end: 5 });
  assert.deepEqual(dragTime(initial, 'draw', 1440, 1450), { start: 1435, end: 1440 });
  assert.deepEqual(dragTime(initial, 'draw', 813, 834.3, 1), { start: 813, end: 834 });
});

test('moving and resizing keep minute offsets and never cross or leave the day', () => {
  assert.deepEqual(dragTime(initial, 'move', 563, 594), { start: 577, end: 622 });
  assert.deepEqual(dragTime(initial, 'move', 563, 0), { start: 0, end: 45 });
  assert.deepEqual(dragTime(initial, 'move', 563, 1440), { start: 1395, end: 1440 });
  assert.deepEqual(dragTime(initial, 'start', 547, 610), { start: 591, end: 592 });
  assert.deepEqual(dragTime(initial, 'end', 590, 400), { start: 547, end: 548 });
  assert.deepEqual(dragTime(initial, 'end', 592, 602), { start: 547, end: 602 });
});

test('wheels keep duration on a start change and permit an exclusive midnight end', () => {
  assert.deepEqual(changeTime(initial, 'start', 608), { start: 608, end: 653 });
  assert.deepEqual(changeTime(initial, 'end', 590), { start: 547, end: 590 });
  const last = changeTime(initial, 'start', 1437);
  assert.deepEqual(last, { start: 1437, end: DAY_MINUTES });
  assert.deepEqual(timedSchedule('2026-12-31', last).end, { date: '2027-01-01', minute: 0 });
  assert.deepEqual(['0907', '907', '9:07', '09:07', '24:00', '24:01', '12:60', ''].map(readTime),
    [547, 547, 547, 547, 1440, null, null, null]);
});

function entry(line: number, raw: string): Entry {
  const task = parseTask(raw, line);
  assert.ok(task);
  return { path: 'schedule.md', task };
}

test('preview lays out overlaps, daily allocations and overnight tasks for the chosen date', () => {
  const editing = entry(0, '- [ ] Call 🛫 2026-12-23 09:00 📅 2026-12-23 09:30');
  const entries = [
    editing,
    { ...editing, path: 'other.md' },
    entry(1, '- [x] Call 🛫 2026-12-23 09:00 📅 2026-12-23 09:30'),
    entry(2, '- [-] Cancelled 🛫 2026-12-23 09:00 📅 2026-12-23 09:30'),
    entry(3, '- [ ] Trip 🛫 2026-12-21 📅 2026-12-24 %%ecn-slot 2026-12-23 11:07-11:45%%'),
    entry(4, '- [ ] All day 📅 2026-12-23'),
    entry(5, '- [ ] Night 🛫 2026-12-22 23:30 📅 2026-12-23 00:30'),
  ];
  const blocks = scheduledBlocks(entries, '2026-12-23', editing);
  assert.deepEqual(blocks.map(b => [b.start, b.end, b.lanes]),
    [[0, 30, 1], [540, 570, 2], [540, 570, 2], [667, 705, 1]]);
  assert.equal(blocks[1].path, 'other.md');
  assert.equal(blocks[3].slot?.date, '2026-12-23');
  assert.equal(scheduledBlocks(entries, '2026-12-24').length, 0);
  assert.equal(scheduledBlocks(entries, '2026-12-23', blocks[3]).some(b => b.task.line === 3), false);
});
