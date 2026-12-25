import assert from 'node:assert/strict';
import test from 'node:test';
import { restoreSchedule, writeSchedule } from '../src/arrange-tasks.ts';
import { dayEntry } from '../src/layout.ts';
import { parseTasks } from '../src/markdown.ts';
import { weekSegment } from '../src/month-layout.ts';
import { indexTasks } from '../src/parallel-layout.ts';
import { calendarChecklist } from '../src/subtasks.ts';
import { planSpanResize, spanResizeEdit, type SpanEdge } from '../src/span-resize.ts';
import { plusDays } from '../src/time.ts';

const now = { date: '2026-12-25', minute: 540 };
const span = (text: string) => indexTasks([{ task: parseTasks(text)[0], path: 'Daily/2026-12-20.md' }]).spans[0];
const drag = (text: string, edge: SpanEdge, day: string) => {
  const bar = span(text);
  const edit = spanResizeEdit(planSpanResize(bar, edge, day), 'conflict');
  return writeSchedule(text, bar.entry, edit, now, false);
};
const note = [
  '- [ ] Publish 🛫 2026-12-20 📅 2026-12-29 %%ecn-tree%% ^pub',
  '    - [-] Dropped 📅 2026-12-20',
  '    - [ ] Backlog',
  '    - [ ] Prepare 🛫 2026-12-21 23:30 📅 2026-12-22 00:00',
  '    - [ ] Check 🛫 2026-12-22 📅 2026-12-23',
  '    - [x] Sent 📅 2026-12-25 ✅ 2026-12-24',
].join('\r\n');

test('week grips can extend either edge of a single date, including across a year', () => {
  const one = '- [ ] Test 📅 2026-12-31 ^test';
  const right = drag(one, 'end', '2027-01-02');
  assert.equal(right.updated, '- [ ] Test 🛫 2026-12-31 📅 2027-01-02 ^test');
  assert.equal(restoreSchedule(right.updated, right.change, false), one);
  assert.equal(restoreSchedule(one, right.change, true), right.updated);
  assert.equal(drag(one, 'start', '2026-12-30').updated, '- [ ] Test 🛫 2026-12-30 📅 2026-12-31 ^test');
  assert.equal(planSpanResize(span(one), 'start', '2027-01-01').changed, false);
});

test('conflicts include completed and multi-day children, in limiting-edge order', () => {
  const bar = span(note);
  const left = planSpanResize(bar, 'start', '2026-12-23');
  assert.deepEqual(left.hits.map(hit => hit.task.title), ['Prepare','Check']);
  assert.equal(left.hits[0].last, '2026-12-21');
  const right = planSpanResize(bar, 'end', '2026-12-21');
  assert.deepEqual(right.hits.map(hit => hit.task.title), ['Sent','Check']);
  assert.throws(() => drag(note, 'end', '2026-12-24'), /conflict/);
  assert.throws(() => drag(note, 'start', '2026-12-22'), /conflict/);
});

test('retaining child boundaries allows shrinking without touching children or moving their file', () => {
  const left = drag(note, 'start', '2026-12-21');
  assert.equal(left.updated, note.replace('2026-12-20', '2026-12-21'));
  const right = drag(left.updated, 'end', '2026-12-25');
  assert.equal(right.updated, left.updated.replace('2026-12-29', '2026-12-25'));
  assert.equal(restoreSchedule(right.updated, right.change, false), left.updated);
});

test('month stripes stop at the limiting child on either side and disappear at a valid boundary', () => {
  const bar = span(note);
  assert.deepEqual(planSpanResize(bar, 'start', '2026-12-24').overflow,
    { first: '2026-12-21', last: '2026-12-23' });
  assert.deepEqual(planSpanResize(bar, 'end', '2026-12-24').overflow,
    { first: '2026-12-25', last: '2026-12-25' });
  assert.equal(planSpanResize(bar, 'start', '2026-12-21').overflow, undefined);
  assert.equal(planSpanResize(bar, 'end', '2026-12-25').overflow, undefined);
});

test('month stripes split at the actual week boundary and count a multi-day child only once', () => {
  const bar = span([
    '- [ ] Publish 🛫 2026-12-22 📅 2027-01-05 %%ecn-tree%%',
    '    - [ ] Review 🛫 2026-12-26 📅 2026-12-30',
  ].join('\n'));
  const next = planSpanResize(bar, 'end', '2026-12-25');
  const week = (first: string) => Array.from({ length: 7 }, (_, i) => plusDays(first, i));
  assert.equal(next.hits.length, 1);
  assert.deepEqual(weekSegment(next.overflow!, week('2026-12-21')), { left: 5, right: 6 });
  assert.deepEqual(weekSegment(next.overflow!, week('2026-12-28')), { left: 0, right: 2 });
  assert.deepEqual(weekSegment(next.overflow!, week('2026-12-27')), { left: 0, right: 3 });
});

test('old per-day time slots remain protected and long timed bars keep midnight exclusive', () => {
  const text = '- [x] Release 🛫 2026-12-21 10:00 📅 2026-12-26 00:00 ✅ 2026-12-24 %%ecn-slot 2026-12-23 08:30-09:00%%';
  const bar = span(text);
  assert.equal(bar.last, '2026-12-25');
  assert.equal(planSpanResize(bar, 'start', '2026-12-24').hits[0].slot?.date, '2026-12-23');
  assert.throws(() => drag(text, 'end', '2026-12-22'), /conflict/);
  assert.equal(drag(text, 'end', '2026-12-23').updated, text.replace('2026-12-26', '2026-12-24'));
});

test('a newly scheduled child invalidates an otherwise valid drop before writing', () => {
  const bar = span(note);
  const next = planSpanResize(bar, 'end', '2026-12-26');
  assert.equal(next.hits.length, 0);
  const after = note.replace('Backlog', 'Backlog 📅 2026-12-27');
  assert.throws(() => writeSchedule(after, bar.entry, spanResizeEdit(next, 'conflict'), now, false), /conflict/);
});

test('shrinking to the single day of a legacy slot keeps its time block and progress', () => {
  const text = '- [ ] Plan 🛫 2026-12-21 📅 2026-12-24 %%ecn-slot 2026-12-21 09:00-10:00 done%%';
  const result = drag(text, 'end', '2026-12-21');
  const { entry } = span(result.updated);
  assert.equal(dayEntry(entry, '2026-12-21').slot?.start, 540);
  assert.equal(calendarChecklist(entry.task).done, 1);
  assert.equal(restoreSchedule(result.updated, result.change, false), text);
});
