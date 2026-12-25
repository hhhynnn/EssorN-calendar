import { countedEntries, dayEntry, entryDone, onDay, taskInterval, type Entry } from './layout.ts';
import type { DaySpan, indexTasks } from './parallel-layout.ts';
import { daysBetween } from './recurrence.ts';
import { DAY_MINUTES, calendarWeeks, clamp, plusDays, shiftMonth, type DateKey, type WeekRule } from './time.ts';

export type TaskIndex = ReturnType<typeof indexTasks>;
export type Completion = 'all' | 'pending' | 'done';
export const statuses: Completion[] = ['all', 'pending', 'done'];

export function matchesStatus(entry: Entry, filter: Completion) {
  return filter === 'all' || entryDone(entry) === (filter === 'done');
}

export function monthRows(date: DateKey, rule: WeekRule) {
  const end = shiftMonth(date, 1);
  return calendarWeeks(date, rule).filter(week => week.days[0] < end).map(week => week.days);
}

export function moveMonth(date: DateKey, offset: number) {
  const first = shiftMonth(date, offset);
  const last = plusDays(shiftMonth(first, 1), -1);
  const candidate = first.slice(0, 8) + date.slice(8);
  return candidate <= last ? candidate : last;
}

export function monthDensity(rowHeight: number) {
  const header = rowHeight < 119 ? 27 : rowHeight < 143 ? 30 : 34;
  const capacity = clamp(Math.floor((rowHeight - header - 3) / 20), 1, 7);
  const pitch = clamp(Math.floor((rowHeight - header - 3) / capacity), 16, 24);
  return { header, capacity, pitch };
}

export function resizeMonthSpan(span: DaySpan, edge: 'start' | 'end', target: DateKey) {
  const { entry, first, last } = span;
  const from = edge === 'start' ? first : last;
  const interval = taskInterval(entry, first);
  // Keep timed bars at least 24 hours long so they remain all-day bars.
  const { start, end } = entry.task;
  let shrink = daysBetween(first, last);
  if (interval) {
    shrink = Math.floor((interval.end - interval.start) / DAY_MINUTES) - 1;
    // With just one explicit time, equal dates are parsed as a point appointment.
    if (start && end && (start.minute === null || end.minute === null)) {
      shrink = Math.min(shrink, daysBetween(start.date, end.date) - 1);
    }
  }
  const delta = daysBetween(from, target);
  const shift = edge === 'start' ? Math.min(delta, shrink) : Math.max(delta, -shrink);
  const date = plusDays(from, shift);
  // A midnight end can be one calendar day beyond the last painted cell.
  const old = entry.task[edge];
  const stamp = { date: old?.minute == null ? date : plusDays(old.date, shift), minute: old?.minute ?? null };
  return { first: edge === 'start' ? date : first, last: edge === 'end' ? date : last, stamp };
}

export function weekSegment(span: Pick<DaySpan, 'first' | 'last'>, dates: DateKey[]) {
  return { left: dates.findIndex(date => date >= span.first), right: dates.findLastIndex(date => date <= span.last) };
}

export interface MonthItem {
  entry: Entry;
  span?: DaySpan;
  start?: number;
  end?: number;
}

export function dayItems(index: TaskIndex, date: DateKey, spans = index.spans): MonthItem[] {
  const allDay = spans.filter(span => span.first <= date && span.last >= date)
    .map(span => ({ entry: span.entry, span }));
  const timed = (index.timed.get(date) ?? []).map(entry => {
    const segment = onDay(entry, date)!;
    return { entry, start: segment.point ?? segment.start, end: segment.point === undefined ? segment.end : undefined };
  }).sort((a, b) => a.start - b.start);
  return [...allDay, ...timed];
}

// In the daily list a scheduled block takes the place of its all-day bar.
export function dailyItem(item: MonthItem, date: DateKey): MonthItem {
  if (!item.span) return item;
  const entry = dayEntry(item.entry, date);
  return entry.slot ? { entry, start: entry.slot.start, end: entry.slot.end } : item;
}

export function layoutWeek(index: TaskIndex, dates: DateKey[], filter: Completion, capacity: number, rank: (entry: Entry) => number = () => 0, reserve?: DateKey) {
  const spans = index.spans.filter(span => span.first <= dates[6] && span.last >= dates[0]);
  const days = dates.map(date => {
    const all = dayItems(index, date, spans);
    const grouped = new Set(all.filter(item => item.span && item.entry.task.children && matchesStatus(item.entry, filter))
      .map(item => JSON.stringify([item.entry.path, item.entry.task.line])));
    const matches = all.map(item => matchesStatus(item.entry, filter) ? item : dailyItem(item, date))
      .filter(item => matchesStatus(item.entry, filter) &&
        (rank(item.entry) > 0 || item.entry.task.parentLine === undefined || !grouped.has(JSON.stringify([item.entry.path, item.entry.task.parentLine]))));
    return { all, matches };
  });
  const bars: { span: DaySpan; left: number; right: number; lane: number }[] = [];
  const reserved: number[] = dates.map(date => date === reserve ? 1 : 0), shown = dates.map(() => 0);
  // A bar can fill the last row only when every day it covers fits without a "more" button.
  const matched = new Set(days.flatMap(day => day.matches.map(item => item.span)));
  const visible = spans.filter(span => matched.has(span))
    .sort((a, b) => rank(b.entry) - rank(a.entry) || Number(entryDone(a.entry)) - Number(entryDone(b.entry))
      || Number(a.first === a.last) - Number(b.first === b.last));
  for (const span of visible) {
    const { left, right } = weekSegment(span, dates);
    const lane = Math.max(...reserved.slice(left, right + 1));
    if (lane >= capacity || (lane === capacity - 1 && !(lane === 0 && rank(span.entry)) && dates.some((_, i) =>
      i >= left && i <= right && days[i].matches.length - shown[i] > 1))) continue;
    bars.push({ span, left, right, lane });
    for (let i = left; i <= right; ++i) {
      reserved[i] = lane + 1;
      shown[i]++;
    }
  }
  const cells = dates.map((date, i) => {
    const { all, matches } = days[i];
    const timed = matches.filter(item => !item.span).sort((a, b) =>
      Number(entryDone(a.entry)) - Number(entryDone(b.entry)));
    const space = capacity - reserved[i];
    const remaining = matches.length - shown[i];
    const needsMore = remaining > space || timed.length < remaining;
    const picks = timed.slice(0, needsMore ? Math.max(0, space - 1) : space);
    // Keep a restored appointment visible even when the last row normally
    // holds the overflow count. Leave the other rows in chronological order.
    if (space && timed.length > picks.length) {
      const priority = timed.reduce((a,b) => rank(b.entry) > rank(a.entry) ? b : a);
      if (rank(priority.entry) && !picks.includes(priority)) picks[Math.max(0, picks.length - 1)] = priority;
    }
    const counted = countedEntries(all.map(item => item.entry), date);
    return { date, total: counted.length, done: counted.filter(entry => entryDone(dayEntry(entry, date))).length,
      picks, offset: reserved[i], extra: remaining - picks.length };
  });
  return { cells, bars };
}
