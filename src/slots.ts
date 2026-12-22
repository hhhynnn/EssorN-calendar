import { clock, DAY_MINUTES, parseTime, plusDays, type DateKey, type Range } from './time.ts';
import type { Task } from './markdown.ts';

export interface DaySlot extends Range { date: DateKey }

// Keep allocations on the same checkbox, ahead of any trailing block reference.
const marker = / %%ecn-slot (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})-(\d{2}:\d{2})%%/g;

export function slotOn(task: Task, date: DateKey): DaySlot | undefined {
  if (!task.tail.includes('%%ecn-slot ')) return;
  for (const [, day, from, to] of task.tail.matchAll(marker)) {
    if (date !== day) continue;
    const start = parseTime(from), end = parseTime(to);
    if (start !== null && end !== null && start < end) return { date, start, end };
  }
}

export function shiftSlots(tail: string, dayOffset: number) {
  return tail.replace(marker, (text, day: DateKey) => text.replace(day, plusDays(day, dayOffset)));
}

export function setSlot(task: Task, day: DateKey, range: Range | null, previousDay = day) {
  const tail = task.tail.replace(marker, (text, key) => key === day || key === previousDay ? '' : text);
  const line = task.raw.slice(0, task.raw.length - task.tail.length);
  if (!range) return line + tail;
  const { start, end } = range;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= end || end > DAY_MINUTES) {
    throw new RangeError('Invalid time range');
  }
  return line + ' %%ecn-slot ' + day + ' ' + clock(start) + '-' + clock(end) + '%%' + tail;
}
