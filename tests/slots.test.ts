import assert from 'node:assert/strict';
import test from 'node:test';
import { activeSlots, arrange, dayEntry, entryDone } from '../src/layout.ts';
import { changeStatus, moveAllDayTask, nextTaskLine, parseTask } from '../src/markdown.ts';
import { dailyItem, dayItems, layoutWeek, matchesStatus } from '../src/month-layout.ts';
import { indexTasks } from '../src/parallel-layout.ts';
import { markSlot, setSlot, slotOn, slots } from '../src/slots.ts';

const days = ['2026-12-31', '2027-01-01', '2027-01-02'];
const [past, today, future] = days;
const line = '- [ ] Plan 🛫 2026-12-30 📅 2027-01-03' +
  days.map(day => ' %%ecn-slot ' + day + ' 08:45-09:15%%').join('') + ' %%other%% ^ref';
const parse = (raw: string) => parseTask(raw, 0)!;
const states = (raw: string) => days.map(date => !!slotOn(parse(raw), date)?.done);

test('finishing each time block never finishes the parent and undo affects only that date', () => {
  let raw = markSlot(parse(line), today, true);
  assert.equal(raw, line.replace(today + ' 08:45-09:15', today + ' 08:45-09:15 done'));
  assert.equal(markSlot(parse(raw), today, false), line);
  for (const date of days) raw = markSlot(parse(raw), date, true);
  assert.deepEqual(states(raw), [true, true, true]);
  assert.equal(parse(raw).status, ' ');
  assert.doesNotMatch(raw, /✅/);
  assert.deepEqual(states(markSlot(parse(raw), past, false)), [false, true, true]);
});

test('closing the parent checks all dates, reopening clears today and future across a year boundary', () => {
  const closed = changeStatus(parse(markSlot(parse(line), future, true)), 'x', past);
  assert.deepEqual(states(closed), [true, true, true]);
  assert.match(closed, /✅ 2026-12-31/);
  const reopened = changeStatus(parse(closed), ' ', today);
  assert.deepEqual(states(reopened), [true, false, false]);
  assert.equal(reopened, markSlot(parse(line), past, true));
  assert.deepEqual(states(changeStatus(parse(closed), ' ', '2027-01-04')), [true, true, true]);
  assert.deepEqual(states(changeStatus(parse(closed), ' ', '2026-12-30')), [false, false, false]);
});

test('old checked tasks inherit completion and an explicitly reopened past slot stays open', () => {
  const legacy = parse(line.replace('[ ]', '[X]'));
  assert.deepEqual(states(legacy.raw), [true, true, true]);
  const exception = parse(markSlot(legacy, past, false));
  assert.equal(exception.status, 'X');
  assert.deepEqual(states(exception.raw), [false, true, true]);
  assert.deepEqual(states(changeStatus(exception, ' ', today)), [false, false, false]);
  assert.deepEqual(states(changeStatus(parse(changeStatus(exception, ' ', today)), 'x', today)), [true, true, true]);
});

test('rescheduling preserves slot state, removing it clears the state, repetitions start fresh', () => {
  const task = parse(markSlot(parse(line), today, true));
  const range = { start: 600, end: 630 };
  const moved = parse(setSlot(task, '2027-01-03', range, today));
  assert.deepEqual(slotOn(moved, '2027-01-03'), { ...range, date: '2027-01-03', done: true });
  assert.equal(slotOn(moved, today), undefined);
  const removed = parse(setSlot(moved, '2027-01-03', null));
  assert.equal(slotOn(parse(setSlot(removed, '2027-01-03', range)), '2027-01-03')?.done, undefined);
  assert.equal(slotOn(parse(moveAllDayTask(task, 1, today)), future)?.done, true);
  const repeat = parse(task.raw.replace('Plan', 'Plan 🔁 every week'));
  const next = parse(nextTaskLine(repeat, { date: today, minute: 540 })!);
  assert.equal(next.status, ' ');
  assert.equal([...slots(next)].length, 3);
  assert.equal([...slots(next)].some(slot => slot.done), false);
  assert.doesNotMatch(next.raw, /\^ref/);
});

test('week, month and day list count each allocation once and ignore dates outside a resized span', () => {
  const entry = { path: 'A.md', task: parse(markSlot(parse(line), today, true)) };
  const index = indexTasks([entry]);
  const dates = ['2026-12-28', '2026-12-29', '2026-12-30', ...days, '2027-01-03'];
  const { cells, bars } = layoutWeek(index, dates, 'all', 4);
  assert.equal(bars.length, 1);
  assert.equal(entryDone(bars[0].span.entry), false);
  assert.deepEqual(cells.map(c => c.total), [0, 0, 1, 1, 1, 1, 1]);
  assert.deepEqual(cells.map(c => c.done), [0, 0, 0, 0, 1, 0, 0]);
  assert.equal(layoutWeek(index, dates, 'done', 4).cells[4].picks[0].entry.slot?.date, today);
  const items = dayItems(index, today).map(item => dailyItem(item, today));
  assert.equal(items.length, 1);
  assert.equal(items[0].start, 525);
  assert.equal(matchesStatus(items[0].entry, 'done'), true);
  assert.equal(entryDone(arrange([entry], today, { start: 480, end: 960 })[0]), true);
  assert.equal(entryDone(dayEntry(entry, future)), false);
  const shorter = { ...entry, task: parse(entry.task.raw.replace('📅 2027-01-03', '📅 2026-12-31')) };
  assert.deepEqual(activeSlots(shorter).map(slot => slot.date), [past]);
  assert.equal(dayEntry(shorter, today).slot, undefined);
});
