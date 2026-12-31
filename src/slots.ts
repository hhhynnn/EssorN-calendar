import { clock, DAY_MINUTES, parseTime, plusDays, type DateKey, type Range } from './time.ts';
import type { Task } from './markdown.ts';

export interface DaySlot extends Range { date: DateKey; done?: boolean }

// Unflagged slots inherit the checkbox, including allocations made by older versions.
// Only a difference from the checkbox needs a flag in the hidden comment.
const marker = / %%ecn-slot (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})-(\d{2}:\d{2})( done| open)?%%/g;
const parentDone = (task: Task) => task.status.toLowerCase() === 'x';
export function withoutSlots(tail: string, dates: Set<DateKey>) {
  return tail.replace(marker, (text, day: string) => dates.has(day) ? '' : text);
}
const flagFor = (task: Task, done: boolean) => done === parentDone(task) ? '' : done ? ' done' : ' open';

export function* slots(task: Task): Generator<DaySlot> {
  if (!task.tail.includes('%%ecn-slot ')) return;
  const seen = new Set<DateKey>();
  for (const [, date, from, to, flag] of task.tail.matchAll(marker)) {
    const start = parseTime(from), end = parseTime(to);
    if (seen.has(date) || start === null || end === null || start >= end) continue;
    seen.add(date);
    const done = flag ? flag === ' done' : parentDone(task);
    yield { date, start, end, ...(done ? { done: true } : {}) };
  }
}

export function slotOn(task: Task, date: DateKey): DaySlot | undefined {
  for (const slot of slots(task)) if (slot.date === date) return slot;
}

export function shiftSlots(tail: string, dayOffset: number, reset = false) {
  return tail.replace(marker, (text, day: DateKey) => {
    const shifted = text.replace(day, plusDays(day, dayOffset));
    return reset ? shifted.replace(/ (done|open)%%$/, '%%') : shifted;
  });
}

// Closing the parent completes every slot. Reopening it keeps only completed
// slots before local today, regardless of which week is currently visible.
export function syncSlots(tail: string, done: boolean, today: DateKey) {
  return tail.replace(marker, (_, day, from, to, flag) => {
    const keep = !done && day < today && flag !== ' open';
    return ' %%ecn-slot ' + day + ' ' + from + '-' + to + (keep ? ' done' : '') + '%%';
  });
}

export function markSlot(task: Task, day: DateKey, done: boolean, line = task.raw) {
  const tail = task.tail.replace(marker, (text, key, from, to) => key !== day ? text :
    ' %%ecn-slot ' + key + ' ' + from + '-' + to + flagFor(task, done) + '%%');
  return line.slice(0, line.length - task.tail.length) + tail;
}

export function setSlot(task: Task, day: DateKey, range: Range | null, previousDay = day) {
  const tail = task.tail.replace(marker, (text, key) => key === day || key === previousDay ? '' : text);
  const line = task.raw.slice(0, task.raw.length - task.tail.length);
  if (!range) return line + tail;
  const { start, end } = range;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= end || end > DAY_MINUTES) {
    throw new RangeError('Invalid time range');
  }
  const flag = flagFor(task, !!slotOn(task, previousDay)?.done);
  return line + ' %%ecn-slot ' + day + ' ' + clock(start) + '-' + clock(end) + flag + '%%' + tail;
}
