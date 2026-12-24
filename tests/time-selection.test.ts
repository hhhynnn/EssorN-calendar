import assert from 'node:assert/strict';
import test from 'node:test';
import type { Entry } from '../src/layout.ts';
import { parseTask } from '../src/markdown.ts';
import { changeTime, dragTime, presets, previewRange, readTime, scheduledBlocks } from '../src/time-selection.ts';
import { DAY_MINUTES } from '../src/time.ts';
import { timedSchedule } from '../src/todos.ts';

const initial = { start: 547, end: 592 };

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
