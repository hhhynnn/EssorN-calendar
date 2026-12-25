import assert from 'node:assert/strict';
import test from 'node:test';
import { allDayKeys, allDayOn, arrange, dropRange, orderedAllDay, onDay, sidebarBand, type Entry } from '../src/layout.ts';
import { editTaskFields, parseTask, validateDraft, validateNewTask, writeNewTask } from '../src/markdown.ts';
import { arrangeBars, bandHeight, cardDrop, dayCount, indexTasks, maxBandRows, selectionDraft, visibleBandRows,
  visibleBarRows, WeekColumns, weekInset, weekZoom, zoomHour, zoomScroll } from '../src/parallel-layout.ts';
import { allDay, defaultRange } from '../src/settings.ts';
import { plusDays, stampAt } from '../src/time.ts';
import { dateSpan, editTodo } from '../src/todos.ts';

function entry(raw: string, line = 0): Entry {
  const task = parseTask(raw, line);
  assert.ok(task, raw);
  return { path: 'daily.md', task };
}

test('a parallel pane never compresses a week into less than seven minimum widths', () => {
  assert.equal(dayCount(1260), 7);
  assert.equal(dayCount(1259.9), 6);
  assert.equal(dayCount(900), 5);
  assert.equal(dayCount(360), 2);
  assert.equal(dayCount(359.9), 1);
  assert.equal(dayCount(50), 1);
  assert.equal(dayCount(5000), 7);
});

test('focused date shares the same coordinates for headers, all-day spans, timed tasks and drops', () => {
  const layout = new WeekColumns(1260, 2);
  assert.equal(layout.count, 5);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(i => layout.left(i)), [0, 180, 360, 900, 1080, 1260]);
  assert.deepEqual([-1, 359, 360, 899, 900, 1260].map(x => layout.dayAt(x)), [0, 1, 2, 2, 3, 4]);
  for (const available of [100, 180, 360, 546.5, 899, 950, 1100, 1321.5, 1970]) {
    for (let day = 0; day < dayCount(available); day++) {
      const cols = new WeekColumns(available, day);
      assert.ok(Math.abs(cols.left(cols.count) - Math.max(180, available)) < .001);
      for (let i = 0; i < cols.count; i++) {
        assert.equal(cols.dayAt(cols.left(i)), i);
        assert.equal(cols.dayAt(cols.left(i + 1) - .01), i);
        assert.ok(cols.left(i + 1) - cols.left(i) >= 179.999);
      }
    }
  }
});

test('focused scrolling hands the width to a visible neighbour without jumping on a day boundary', () => {
  for (const focus of [0, 1, 3, 4]) {
    const layout = new WeekColumns(1260, focus);
    for (const step of [-2, -1, 1, 2]) {
      const next = new WeekColumns(1260, focus - step);
      for (let i = 0; i <= layout.count; i++) {
        assert.equal(layout.left(i + step, step) - step * layout.width, next.left(i));
      }
    }
  }
  const half = new WeekColumns(1260, 0);
  assert.equal(half.left(1, .5) - half.left(0, .5), 360);
  assert.equal(half.left(2, .5) - half.left(1, .5), 360);
});

test('all-day height uses complete rows up to the saved limit, available rows and 30 percent of the pane', () => {
  assert.equal(bandHeight(visibleBandRows(0, 800)), 34);
  assert.equal(visibleBandRows(25, 800), 6);
  assert.equal(visibleBandRows(25, 800, 3), 3);
  assert.equal(visibleBandRows(2, 800, 3), 2);
  assert.equal(visibleBandRows(25, 800, 1), 1);
  assert.equal(maxBandRows(40), 1);
  for (const height of [180, 500, 649, 1000, 1500]) {
    const n = visibleBandRows(25, height, 25);
    assert.ok(bandHeight(n) <= height * .3 && bandHeight(n + 1) > height * .3);
  }
});

test('sidebar all-day rows fit the card gaps, task count and pane without changing the saved limit', () => {
  assert.equal(sidebarBand.height(1), 35);
  assert.equal(sidebarBand.height(5), 147);
  assert.equal(sidebarBand.visibleRows(12, 900), 2);
  assert.equal(sidebarBand.visibleRows(12, 900, 9), 9);
  assert.equal(sidebarBand.visibleRows(12, 400, 9), 4);
  assert.equal(sidebarBand.visibleRows(2, 900, 9), 2);
  assert.equal(sidebarBand.visibleRows(12, 60, 9), 1);
  assert.equal(visibleBandRows(12, 900), 6);
});

test('wheel and pinch zoom preserve the pointed minute and stop at the zoom limits', () => {
  const start = 72, zoom = zoomHour(start, -10, 0);
  assert.ok(zoom > start);
  assert.ok(Math.abs(zoomHour(zoom, 10, 0) - start) < .001);
  assert.equal(zoomHour(start, 1, 1), zoomHour(start, 16, 0));
  assert.equal(zoomHour(127, -100, 0), 128);
  assert.equal(zoomHour(49, 1, 2), 48);
  const top = 201, y = 319;
  const scroll = zoomScroll(top, y, start, zoom);
  assert.ok(Math.abs((top + y) / start - (scroll + y) / zoom) < 1e-6);
  assert.ok(Math.abs(zoomScroll(scroll, y, zoom, start) - top) < 1e-6);
});

test('week zoom fills the actual viewport even with a smaller saved hour height', () => {
  const { hour, minimum } = weekZoom(defaultRange, 716, 777, 48);
  assert.equal(hour, minimum);
  assert.equal(hour * 13.5 + 2 * weekInset, 716);
  assert.equal(zoomHour(hour, 100, 0, minimum), minimum);
  assert.ok(zoomHour(hour, -1, 0, minimum) > minimum);
  assert.equal(weekZoom(defaultRange, 716, 777, 80).hour, 80);
  assert.ok(weekZoom(defaultRange, 716, 777).hour > minimum);
});

test('fit follows pane and all-day row changes even below the picker minimum or above the usual maximum', () => {
  for (const hours of [defaultRange, allDay, { start: 515, end: 575 }]) {
    for (const viewport of [742, 727.375, 716, 480, 962]) {
      const { hour, minimum } = weekZoom(hours, viewport, 1050, 'fit');
      assert.equal(hour, minimum);
      const height = (hours.end - hours.start) * hour / 60 + 2 * weekInset;
      assert.ok(Math.abs(height - viewport) < .0001);
      assert.equal(zoomHour(hour, 10, 0, minimum), hour);
      assert.ok(zoomHour(hour, -10, 0, minimum) >= hour);
    }
  }
  const { minimum } = weekZoom(allDay, 632, 700);
  assert.equal(zoomHour(26, 1, 2, minimum), 25);
  assert.equal(zoomHour(49, 1, 2), 48);
  assert.ok(weekZoom(allDay, 0, 0, 'fit').hour > 0);
});

test('empty-grid drag keeps the quarter hour previewed at pointer down', () => {
  const date = '2026-12-23';
  const press = { date, minute: 13 * 60 + 40 };
  const rangeAt = (minute: number) => {
    const draft = selectionDraft(press, { date, minute }, defaultRange);
    return [draft.start.minute, draft.end.minute];
  };
  const start = 13 * 60 + 30, end = 13 * 60 + 45;
  assert.deepEqual(rangeAt(press.minute), [start, end]);
  assert.deepEqual(rangeAt(13 * 60 + 50), [start, end]);
  assert.deepEqual(rangeAt(13 * 60 + 55), [start, 14 * 60]);
  assert.deepEqual(rangeAt(14 * 60 + 15), [start, 14 * 60 + 15]);
  assert.deepEqual(rangeAt(13 * 60 + 20), [13 * 60 + 15, end]);
});

test('creation over an existing card still snaps both edges to the nearest quarter hour', () => {
  const date = '2026-12-23';
  const a = { date, minute: 601, onCard: true }, b = { date, minute: 647, onCard: true };
  const draft = selectionDraft(a, b, defaultRange);
  assert.deepEqual(draft.start, { date, minute: 600 });
  assert.deepEqual(draft.end, { date, minute: 645 });
  assert.deepEqual(selectionDraft(b, a, defaultRange), draft);
  assert.equal(selectionDraft({ ...a, boundary: 601 }, b, defaultRange).start.minute, 601);
});

test('vertical handles resize only the chosen edge and stay on the original day', () => {
  const item = entry('- [ ] Test 🛫 2026-12-22 09:07 📅 2026-12-22 10:23');
  const date = '2026-12-22', from = { date, minute: 547 };
  const to = { date: '2026-12-23', minute: 559 };
  assert.deepEqual(cardDrop('start', item, from, to, allDay, false, false),
    { kind: 'time', date, range: { start: 570, end: 623 } });
  assert.deepEqual(cardDrop('start', item, from, to, allDay, false, true),
    { kind: 'time', date, range: { start: 560, end: 623 } });
  assert.deepEqual(cardDrop('end', item, from, { date, minute: 540 }, allDay, false, false),
    { kind: 'time', date, range: { start: 547, end: 570 } });
});

test('week handles choose the nearest valid guide, including custom display limits', () => {
  const date = '2026-12-22';
  const item = entry('- [ ] Test 🛫 2026-12-22 09:07 📅 2026-12-22 11:23');
  const hours = { start: 527, end: 701 };
  const resize = (edge: 'start' | 'end', minute: number) => {
    const from = { date, minute: edge === 'start' ? 547 : 683 };
    const drop = cardDrop(edge, item, from, { date, minute }, hours, false, false);
    assert.ok(drop?.kind === 'time');
    return drop.range[edge];
  };
  for (const edge of ['start', 'end'] as const) {
    assert.equal(resize(edge, 614.9), 600);
    assert.equal(resize(edge, 615), 630);
    assert.equal(resize(edge, 645.1), 660);
  }
  assert.equal(resize('start', 531), 527);
  assert.equal(resize('end', 698), 701);
  assert.equal(resize('start', 680), 660);
  assert.equal(resize('end', 550), 570);
});

test('moving a card retains minute precision across columns and duration on a diagonal', () => {
  const item = entry('- [ ] Test 🛫 2026-12-22 09:07 📅 2026-12-22 10:23');
  const from = { date: '2026-12-22', minute: 575 }, date = '2026-12-23';
  const move = (minute: number) => cardDrop('move', item, from, { date, minute }, allDay, false, false);
  assert.deepEqual(move(575), { kind: 'time', date, range: { start: 547, end: 623 } });
  assert.deepEqual(move(608), { kind: 'time', date, range: { start: 585, end: 661 } });
  assert.equal(cardDrop('move', item, from, from, allDay, false, false), undefined);
});

test('moving either segment of an overnight card keeps both timestamps', () => {
  const item = entry('- [ ] Overnight 🛫 2026-12-31 23:35 📅 2027-01-01 00:35');
  for (const [source, target] of [['2026-12-31', '2027-01-01'], ['2027-01-01', '2027-01-02']]) {
    const minute = source === '2026-12-31' ? 1435 : 15;
    const drop = cardDrop('move', item, { date: source, minute }, { date: target, minute }, allDay, false, false);
    assert.ok(drop?.kind === 'time');
    assert.deepEqual(stampAt(drop.date, drop.range.start), { date: '2027-01-01', minute: 1415 });
    assert.deepEqual(stampAt(drop.date, drop.range.end), { date: '2027-01-02', minute: 35 });
  }
});

test('side handles span inclusive dates, while a drop in the band takes just the destination', () => {
  const { task } = entry('- [x] Demo #tag 🛫 2026-12-23 10:00 📅 2026-12-23 11:00 ✅ 2026-12-23 ^id');
  const item = { task, path: 'demo.md' };
  const from = { date: '2026-12-23', minute: 638 }, to = { date: '2026-12-21', minute: 630 };
  const span = cardDrop('span', item, from, to, allDay, false, false);
  assert.ok(span?.kind === 'all-day');
  assert.deepEqual(span, { kind: 'all-day', first: to.date, last: from.date });
  assert.deepEqual(cardDrop('span', item, from, { ...to, date: '2026-12-25' }, allDay, false, false),
    { kind: 'all-day', first: from.date, last: '2026-12-25' });
  assert.equal(cardDrop('span', item, from, from, allDay, false, false), undefined);
  const line = editTaskFields(task, editTodo(task, undefined, dateSpan(span.first, span.last)), to.date);
  assert.equal(line, '- [x] Demo #tag 🛫 2026-12-21 📅 2026-12-23 ✅ 2026-12-23 ^id');
  assert.deepEqual(cardDrop('move', item, from, to, allDay, true, false),
    { kind: 'all-day', first: to.date, last: to.date });
});

test('a daily allocation can move beyond the parent dates but cannot overwrite another slot', () => {
  const item = entry('- [ ] Trip 🛫 2026-12-22 📅 2026-12-24 %%ecn-slot 2026-12-22 09:00-10:00%% %%ecn-slot 2026-12-24 09:00-10:00%%');
  const from = { date: '2026-12-22', minute: 565 };
  const [block] = arrange([item], from.date, allDay);
  const move = (date: string) => cardDrop('move', block, from, { date, minute: 565 }, allDay, false, false);
  assert.deepEqual(move('2026-12-21'), { kind: 'time', date: '2026-12-21', range: { start: 540, end: 600 } });
  assert.deepEqual(move('2026-12-24'), { kind: 'blocked', reason: 'occupied' });
  assert.deepEqual(move('2026-12-23'), { kind: 'time', date: '2026-12-23', range: { start: 540, end: 600 } });
  assert.deepEqual(cardDrop('move', block, from, from, allDay, true, false),
    { kind: 'all-day', first: from.date, last: from.date });
});

test('same-column selection preserves the pressed slot in reverse and handles midnight', () => {
  const date = '2026-12-31';
  const from = { date, minute: 601 }, to = { date, minute: 647 };
  const draft = selectionDraft(from, to, defaultRange);
  assert.deepEqual(draft.start, { date, minute: 600 });
  assert.deepEqual(draft.end, { date, minute: 645 });
  const reverse = selectionDraft(to, from, defaultRange);
  assert.deepEqual(reverse.start, draft.start);
  assert.deepEqual(reverse.end, { date, minute: 660 });
  assert.equal(selectionDraft(from, from, defaultRange).end.minute, 615);
  const midnight = selectionDraft({ date, minute: 1425 }, { date, minute: 1440 }, allDay);
  assert.deepEqual(midnight.end, { date: '2027-01-01', minute: 0 });
  assert.ok(validateDraft({ ...midnight, title: 'Last slot' }));
});

test('reverse cross-year drag writes one date-only task with both endpoint days included', () => {
  const first = { date: '2026-12-31', minute: 1220 }, last = { date: '2027-01-03', minute: 543 };
  const draft = selectionDraft(last, first, defaultRange);
  assert.deepEqual(draft, selectionDraft(first, last, defaultRange));
  draft.title = 'Release';
  assert.ok(validateNewTask(draft));
  assert.ok(!validateDraft(draft));
  const raw = writeNewTask(draft, first.date);
  assert.equal(raw, '- [ ] Release 🛫 2026-12-31 📅 2027-01-03');
  const task = entry(raw);
  const indexed = indexTasks([task]);
  assert.equal(indexed.timed.size, 0);
  const bars = arrangeBars(indexed.spans, '2027-01-01', '2027-01-04');
  assert.equal(bars.length, 1);
  assert.equal(bars[0].length, 4);
  assert.equal(bars[0].first, first.date);
  for (let i = -1; i <= 4; i++) {
    const day = plusDays(first.date, i);
    assert.equal(!!allDayOn(task, day), i >= 0 && i <= 3);
    assert.equal(onDay(task, day), null);
  }
});

test('the all-day strip keeps both endpoints date-only even within a single column', () => {
  const from = { date: '2026-12-22', minute: 620 };
  const sameDay = selectionDraft(from, { ...from, minute: 630 }, defaultRange, true);
  assert.deepEqual(sameDay.start, { date: from.date, minute: null });
  assert.deepEqual(sameDay.end, sameDay.start);
  assert.ok(validateNewTask({ ...sameDay, title: 'Errand' }));
  const earlier = { date: '2026-12-20', minute: 630 };
  assert.deepEqual(selectionDraft(from, earlier, defaultRange, true), selectionDraft(earlier, from, defaultRange));
});

test('date-only creation validates both dates without relaxing timed range validation', () => {
  const start = { date: '2026-10-21', minute: null };
  const task = { title: 'Test', start, end: start, status: ' ' };
  assert.ok(validateNewTask(task));
  assert.equal(validateNewTask({ ...task, start: null }), false);
  assert.equal(validateNewTask({ ...task, end: { ...start, minute: 10 } }), false);
  assert.equal(validateNewTask({ ...task, end: { ...start, date: '2026-10-20' } }), false);
  assert.equal(validateNewTask({ ...task, title: ' ' }), false);
});

test('parallel indexing mirrors the daily timeline for midnight, long tasks, points and due dates', () => {
  const entries = [
    '- [ ] Overnight 🛫 2026-12-20 22:00 📅 2026-12-21 00:15',
    '- [ ] Full day 🛫 2026-12-21 00:00 📅 2026-12-22 00:00',
    '- [ ] Long 🛫 2026-12-20 09:00 📅 2026-12-23 09:00',
    '- [ ] Point 📅 2026-12-21 00:00',
    '- [ ] Start only 🛫 2026-12-21 23:55',
    '- [ ] Deadline 📅 2026-12-22',
    '- [ ] Mixed 🛫 2026-12-21 09:00 📅 2026-12-22',
    '- [ ] Scheduled ⏳ 2026-12-22',
    '- [ ] No date',
    '- [x] Finished [start:: 2026-12-20] [due:: 2026-12-22]',
  ].map(entry);
  const { timed, spans } = indexTasks([...entries, entry('- [-] Cancelled 📅 2026-12-22')]);
  for (let i = 0; i < 6; i++) {
    const day = plusDays('2026-12-19', i);
    const ids = (list: Entry[]) => list.map(item => item.task.line).sort();
    assert.deepEqual(ids(timed.get(day) ?? []), ids(entries.filter(item => onDay(item, day))), day);
    const indexed = spans.filter(s => s.first <= day && day <= s.last);
    assert.deepEqual(ids(indexed.map(s => s.entry)), ids(entries.filter(item => allDayOn(item, day))), day);
  }
});

test('overlapping all-day bars stack and disjoint spans reuse the first row', () => {
  const { spans } = indexTasks([
    '- [ ] First 🛫 2026-12-19 📅 2026-12-21',
    '- [ ] Second 🛫 2026-12-21 📅 2026-12-23',
    '- [ ] Third 🛫 2026-12-22 📅 2026-12-24',
    '- [ ] Future 📅 2026-12-31',
  ].map(entry));
  const bars = arrangeBars(spans, '2026-12-20', '2026-12-26');
  assert.deepEqual(bars.map(b => b.lane), [0, 1, 0]);
});

test('hidden tasks in buffered columns cannot leave an empty first row when folded', () => {
  const { spans } = indexTasks([
    '- [ ] Earlier 🛫 2026-12-19 📅 2026-12-20',
    '- [ ] Continues 🛫 2026-12-20 📅 2026-12-23',
    '- [ ] Overlap 🛫 2026-12-20 📅 2026-12-21',
  ].map(entry));
  const bars = arrangeBars(spans, '2026-12-18', '2026-12-26');
  assert.deepEqual(visibleBarRows(bars, '2026-12-21', '2026-12-23'), { count: 2, rows: 2 });
  assert.deepEqual(bars.map(bar => bar.lane), [2, 0, 1]);
  assert.deepEqual(visibleBarRows(bars, '2026-12-24', '2026-12-25'), { count: 0, rows: 1 });
});

test('allocated blocks appear only on the assigned day, without incrementing the progress count', () => {
  const span = entry('- [ ] Trip 🛫 2026-12-21 📅 2026-12-24 %%ecn-slot 2026-12-22 09:07-10:23%%');
  const timed = entry('- [ ] Call 🛫 2026-12-22 10:00 📅 2026-12-22 11:00', 1);
  const index = indexTasks([span, timed]);
  const visible = (when: string) => [...index.timed.get(when) ?? [],
    ...arrangeBars(index.spans, when, when).map(bar => bar.entry)];
  const day = '2026-12-22';
  assert.equal(visible(day).length, 2);
  const blocks = arrange(visible(day), day, allDay);
  assert.deepEqual(blocks.map(block => [block.start, block.end, block.lanes]), [[547, 623, 2], [600, 660, 2]]);
  assert.equal(blocks[0].slot?.date, day);
  assert.equal(blocks[0].task, span.task);
  assert.equal(arrange(visible('2026-12-23'), '2026-12-23', allDay).length, 0);
  assert.deepEqual(dropRange(span, day, 675, allDay), { start: 675, end: 751 });
  assert.deepEqual(dropRange(span, '2026-12-23', 1440, allDay), { start: 1425, end: 1440 });
});

test('all-day sidebar order survives completion, allocation and changes to source line numbers', () => {
  const first = entry('- [ ] Alpha 📅 2026-12-21');
  const second = entry('- [ ] Beta 🛫 2026-12-21 📅 2026-12-23', 1);
  const saved = allDayKeys([second, first]);
  const updated = entry('- [x] Beta 🛫 2026-12-21 📅 2026-12-23 ✅ 2026-12-21 %%ecn-slot 2026-12-22 11:00-12:00%%', 6);
  const third = entry('- [ ] Gamma 📅 2026-12-21', 8);
  assert.deepEqual(orderedAllDay([first, updated, third], saved), [updated, first, third]);
  const [a, b] = allDayKeys([first, first]);
  assert.notEqual(a, b);
});
