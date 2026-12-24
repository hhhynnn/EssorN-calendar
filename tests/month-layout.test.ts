import assert from 'node:assert/strict';
import test from 'node:test';
import type { Entry } from '../src/layout.ts';
import { parseTask, resizeTask } from '../src/markdown.ts';
import { dayItems, layoutWeek, monthDensity, monthRows, moveMonth, resizeMonthSpan } from '../src/month-layout.ts';
import { indexTasks } from '../src/parallel-layout.ts';
import { ISO_WEEK, plusDays } from '../src/time.ts';

function entry(raw: string, line = 0): Entry {
  const task = parseTask(raw, line);
  assert.ok(task, raw);
  return { path: 'daily.md', task };
}

const december = monthRows('2026-12-22', ISO_WEEK);
const week = december[3];
const day = '2026-12-22';

test('a restored appointment stays visible in a full month cell with its overflow count', () => {
  const tasks = ['09:00','10:00','14:00','16:00'].map((time,i) => entry('- [ ] Task ' + i + ' 📅 ' + day + ' ' + time,i));
  const index = indexTasks(tasks);
  const cell = (capacity: number) => layoutWeek(index,week,'all',capacity,e => e.task.line === 3 ? 1 : 0).cells[1];
  assert.deepEqual(cell(1).picks.map(item => item.entry.task.line),[3]);
  assert.equal(cell(1).extra,3);
  assert.deepEqual(cell(3).picks.map(item => item.entry.task.line),[0,3]);
  assert.equal(cell(3).extra,2);
});

test('month rows follow the configured week start and fit only the weeks touching the month', () => {
  assert.equal(december.length, 5);
  assert.equal(december[0][0], '2026-11-30');
  assert.equal(december.at(-1)?.[6], '2027-01-03');
  assert.equal(monthRows('2021-02-01', ISO_WEEK).length, 4);
  assert.equal(monthRows('2026-03-01', ISO_WEEK).length, 6);
  const sunday = monthRows('2026-03-01', { firstDay: 0, januaryDay: 1 });
  assert.equal(sunday.length, 5);
  assert.deepEqual(sunday.flat(), Array.from({ length: 35 }, (_, i) => plusDays('2026-03-01', i)));
});

test('month navigation preserves the day when possible and clamps it at a shorter month', () => {
  assert.equal(moveMonth('2026-12-22', 1), '2027-01-22');
  assert.equal(moveMonth('2026-01-01', -1), '2025-12-01');
  assert.equal(moveMonth('2024-03-31', -1), '2024-02-29');
  assert.equal(moveMonth('2026-01-31', 1), '2026-02-28');
});

test('a dense day prioritizes unfinished appointments and counts hidden tasks exactly under each filter', () => {
  const tasks = Array.from({ length: 28 }, (_, n) =>
    entry('- [' + (n < 15 ? 'x' : ' ') + '] Item ' + n + ' 🛫 ' + day + ' 09:' + (10 + n) + ' 📅 ' + day + ' 10:00', n));
  const index = indexTasks([...tasks.reverse(), entry('- [-] Gone 📅 ' + day)]);
  assert.equal(dayItems(index, day).length, 28);
  for (const [status, count, line] of [['all', 28, 15], ['pending', 13, 15], ['done', 15, 0]] as const) {
    const { cells } = layoutWeek(index, week, status, 4);
    assert.equal(cells[1].done, 15);
    assert.equal(cells[1].total, 28);
    assert.equal(cells[1].extra, count - 3);
    assert.deepEqual(cells[1].picks.map(item => item.entry.task.line), [line, line + 1, line + 2]);
  }
});

test('cross-week bars continue at the next row and a scheduled slot does not duplicate its task', () => {
  const span = entry('- [ ] Visit 🛫 2026-12-19 📅 2026-12-23 %%ecn-slot 2026-12-22 10:07-10:23%%');
  const index = indexTasks([span]);
  const ranges = [december[2], week].map(dates =>
    layoutWeek(index, dates, 'all', 4).bars.map(bar => [bar.left, bar.right, bar.lane]));
  assert.deepEqual(ranges, [[[5, 6, 0]], [[0, 2, 0]]]);
  assert.deepEqual(dayItems(index, day).map(item => item.entry), [span]);
  assert.equal(dayItems(index, '2026-12-24').length, 0);
});

test('month bar handles pin the opposite edge, stop at one day and extend across weeks and years', () => {
  const [span] = indexTasks([entry('- [ ] Visit 🛫 2026-12-22 📅 2026-12-23')]).spans;
  const left = resizeMonthSpan(span, 'start', '2026-12-19');
  assert.deepEqual(left, { first: '2026-12-19', last: '2026-12-23', stamp: { date: '2026-12-19', minute: null } });
  const right = resizeMonthSpan(span, 'end', '2027-01-02');
  assert.deepEqual(right, { first: day, last: '2027-01-02', stamp: { date: '2027-01-02', minute: null } });
  const updated = entry(resizeTask(span.entry.task, 'end', right.stamp, day));
  const next = indexTasks([updated]);
  assert.deepEqual(december.slice(3).map(dates => layoutWeek(next, dates, 'all', 4).bars.map(b => [b.left, b.right])),
    [[[1, 6]], [[0, 5]]]);
  assert.equal(resizeMonthSpan(span, 'start', '2026-12-31').first, span.last);
  assert.equal(resizeMonthSpan(span, 'end', '2026-12-12').last, span.first);
  assert.equal(resizeMonthSpan(span, 'end', span.last).last, span.last);
  assert.equal(span.last, '2026-12-23');
});

test('resizing a completed bar preserves completion, recurrence, independent slots and block reference', () => {
  const raw = '- [x] Visit #work 🔁 every month 🛫 2026-12-21 📅 2026-12-26 ✅ 2026-12-22' +
    ' %%ecn-slot 2026-12-22 10:07-10:23%% %%ecn-slot 2026-12-25 15:00-16:15%% ^visit';
  const [span] = indexTasks([entry(raw)]).spans;
  const { stamp } = resizeMonthSpan(span, 'end', '2026-12-23');
  assert.equal(resizeTask(span.entry.task, 'end', stamp, day), raw.replace('12-26', '12-23'));
  const earlier = resizeMonthSpan(span, 'start', '2026-12-16');
  assert.equal(resizeTask(span.entry.task, 'start', earlier.stamp, day), raw.replace('12-21', '12-16'));
});

test('a timed bar matches its preview after saving, including exclusive midnight and scheduled ends', () => {
  for (const [raw, edge, target, first, last, stored] of [
    ['- [ ] Trip 🛫 2026-12-22 08:11 📅 2026-12-25 00:00', 'end', '2026-12-26', day, '2026-12-26', '📅 2026-12-27 00:00'],
    ['- [ ] Trip 🛫 2026-12-22 08:11 ⏳ 2026-12-25 08:10', 'end', day, day, '2026-12-24', '⏳ 2026-12-24 08:10'],
    ['- [ ] Trip 🛫 2026-12-21 24:00 📅 2026-12-25 00:00', 'start', '2026-12-26', '2026-12-24', '2026-12-24', '🛫 2026-12-23 24:00'],
    ['- [ ] Trip 🛫 2026-12-22 00:00 📅 2026-12-25', 'end', day, day, '2026-12-23', '📅 2026-12-23'],
  ] as const) {
    const [span] = indexTasks([entry(raw)]).spans;
    const next = resizeMonthSpan(span, edge, target);
    assert.deepEqual([next.first, next.last], [first, last]);
    const line = resizeTask(span.entry.task, edge, next.stamp, day);
    assert.ok(line.includes(stored), line);
    const [saved] = indexTasks([entry(line)]).spans;
    assert.deepEqual([saved.first, saved.last], [first, last]);
  }
});

test('overnight appointments appear on both days while midnight is exclusive', () => {
  const index = indexTasks([
    entry('- [ ] Call 🛫 2026-12-21 23:30 📅 2026-12-22 00:35'),
    entry('- [ ] Plan 🛫 2026-12-21 23:15 📅 2026-12-22 00:00', 1),
  ]);
  assert.equal(dayItems(index, '2026-12-21').length, 2);
  assert.deepEqual(dayItems(index, day).map(({ start, end }) => [start, end]), [[0, 35]]);
});

test('overflow stays accessible at every row height, including one available line', () => {
  const single = entry('- [ ] One 📅 ' + day);
  const one = layoutWeek(indexTasks([single]), week, 'all', 1);
  assert.equal(one.bars.length, 1);
  assert.equal(one.cells[1].extra, 0);
  const index = indexTasks([single,
    entry('- [ ] Two 🛫 2026-12-21 📅 2026-12-24', 1),
    entry('- [ ] Three 🛫 2026-12-22 📅 2026-12-26', 2),
    entry('- [ ] Four 🛫 2026-12-22 09:30 📅 2026-12-22 11:00', 3)]);
  for (const h of [52, 75, 90, 110, 135, 161, 190, 320]) {
    const { header, pitch, capacity } = monthDensity(h);
    assert.ok(header + pitch * capacity <= h);
    const { cells, bars } = layoutWeek(index, week, 'all', capacity);
    for (const [i, cell] of cells.entries()) {
      const visible = bars.filter(bar => bar.left <= i && i <= bar.right).length;
      assert.equal(visible + cell.picks.length + cell.extra, cell.total);
      assert.ok(cell.offset + cell.picks.length + Number(cell.extra > 0) <= capacity);
    }
  }
});
