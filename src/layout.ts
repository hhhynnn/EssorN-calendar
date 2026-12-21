import { daysBetween } from './recurrence.ts';
import { fieldValue } from './markdown.ts';
import { DAY_MINUTES, STEP, clock, parseStamp, plusDays } from './time.ts';
import type { DateKey, Range, Stamp } from './time.ts';
import type { Task, TaskEdit } from './markdown.ts';

export interface Entry { path: string; task: Task }
export interface Block extends Entry, Range { lane: number; lanes: number; span: number }
export interface DaySegment extends Range { continuesBefore: boolean; continuesAfter: boolean; point?: number }
export interface DayNoteTask extends Entry { timeLabel?: string }
export type TaskInterval = Range & { point?: number };

export function taskKey({ path, task }: { path: string; task: Pick<Task, 'line' | 'raw' | 'continuation'> }): string {
  return JSON.stringify([path, task.line, task.raw, ...task.continuation ?? []]);
}

export function timelineTicks({ start, end }: Range, height: number): number[] {
  const ticks = [start];
  const span = end - start;
  if (height > 0 && span > 0) {
    const step = 60 * Math.max(1, Math.ceil(16 * span / (60 * height)));
    for (let minute = (Math.floor(start / step) + 1) * step; minute < end; minute += step) {
      if (Math.min(minute - start, end - minute) * height >= 14 * span) ticks.push(minute);
    }
  }
  ticks.push(end);
  return ticks;
}

export function laneGeometry({ lane, lanes, span }: Pick<Block, 'lane' | 'lanes' | 'span'>) {
  return { left: lane * 100 / lanes, width: span * 100 / lanes, shift: lane * 2 / lanes, gap: 2 * (1 - span / lanes) };
}

function relativeMinute(stamp: Stamp, day: DateKey): number {
  if (stamp.date === day) return stamp.minute ?? 0;
  return daysBetween(day, stamp.date) * DAY_MINUTES + (stamp.minute ?? 0);
}

export function taskInterval(entry: Entry, day: DateKey): TaskInterval | null {
  const { end, endField, tokens } = entry.task;
  const start = endField === 'scheduled' && !tokens.some(({ field }) => field === 'start') ? null : entry.task.start;
  let first: number;
  let last: number;
  let point: number | undefined;
  if (start?.minute != null) {
    first = relativeMinute(start, day);
    if (end?.minute != null) last = relativeMinute(end, day);
    else if (end && end.date > start.date) last = relativeMinute({ date: plusDays(end.date, 1), minute: 0 }, day);
    else last = first - 1;
    if (last < first) {
      point = first;
      last = Math.min(first + STEP, (Math.floor(first / DAY_MINUTES) + 1) * DAY_MINUTES);
    }
  } else if (end?.minute != null) {
    last = relativeMinute(end, day);
    if (start && start.date < end.date) first = relativeMinute(start, day);
    else {
      point = last;
      const dayStart = relativeMinute({ date: end.date, minute: 0 }, day);
      first = Math.max(dayStart, last - STEP);
    }
  } else return null;
  if (point === undefined && first === last) last++;
  return last > first ? { start: first, end: last, ...(point === undefined ? {} : { point }) } : null;
}

export function onDay(entry: Entry, day: DateKey): DaySegment | null {
  const interval = taskInterval(entry, day);
  if (!interval || interval.end <= 0 || interval.start >= DAY_MINUTES || interval.end - interval.start >= DAY_MINUTES) return null;
  return { ...interval, start: Math.max(interval.start, 0), end: Math.min(interval.end, DAY_MINUTES),
    continuesBefore: interval.start < 0, continuesAfter: interval.end > DAY_MINUTES };
}

export function allDayOn(entry: Entry, day: DateKey): DayNoteTask | null {
  const { start, end, endField } = entry.task;
  const interval = taskInterval(entry, day);
  if (interval) {
    if (interval.end - interval.start < DAY_MINUTES || interval.start >= DAY_MINUTES || interval.end <= 0) return null;
    const from = start?.minute == null ? '' : clock(start.minute);
    const to = end?.minute == null ? '' : clock(end.minute);
    return { ...entry, timeLabel: [from, '→', to].filter(Boolean).join(' ') };
  }
  if (endField !== 'due' || end?.minute !== null) return null;
  const first = start && start.date <= end.date ? start.date : end.date;
  return first <= day && day <= end.date ? entry : null;
}

export function placeAllDay(entry: Entry, day: DateKey, minute: number | null): TaskEdit {
  const { title, status, end } = entry.task;
  const start = parseStamp(fieldValue(entry.task, 'start'));
  const interval = start && taskInterval(entry, day);
  if (!interval) return { title, status, start, end: { date: start && start.date > day ? start.date : day, minute } };
  if (minute === null) {
    const dateOnly = { date: day, minute: null };
    return { title, status, start: dateOnly, end: dateOnly };
  }

  const shift = minute - interval.start;
  const translate = (stamp: Stamp | null): Stamp | null => {
    if (!stamp) return null;
    const offset = relativeMinute(stamp, day) + shift;
    const dates = Math.floor(offset / DAY_MINUTES);
    return { date: plusDays(day, dates), minute: stamp.minute === null ? null : offset - dates * DAY_MINUTES };
  };
  return { title, status, start: translate(start), end: translate(end) };
}

export function arrange(entries: Entry[], day: DateKey, window: Range): Block[] {
  const intervals = entries.flatMap((entry) => {
    const interval = onDay(entry, day);
    return interval ? [{ ...entry, start: interval.start, end: interval.end }] : [];
  }).sort((a, b) => a.start - b.start || b.end - a.end || a.path.localeCompare(b.path) || a.task.line - b.task.line);

  const result: Block[] = [];
  let lanes: Block[][] = [];
  let groupEnd = 0;
  const flush = () => {
    for (const lane of lanes) {
      for (const block of lane) {
        block.lanes = lanes.length;
        for (const other of lanes.slice(block.lane + 1)) {
          if (other.some((next) => next.start < block.end && next.end > block.start)) break;
          block.span++;
        }
        result.push(block);
      }
    }
    lanes = [];
  };
  for (const interval of intervals) {
    if (interval.start >= groupEnd) flush();
    groupEnd = Math.max(interval.end, groupEnd);
    let lane = lanes.findIndex((blocks) => (blocks.at(-1)?.end ?? 0) <= interval.start);
    if (lane < 0) lane = lanes.push([]) - 1;
    lanes[lane].push({ ...interval, lane, lanes: 0, span: 1 });
  }
  flush();
  return result
    .filter(({ start, end }) => end > window.start && start < window.end)
    .map((block) => ({ ...block, start: Math.max(block.start, window.start), end: Math.min(block.end, window.end) }))
    .sort((a, b) => a.start - b.start || a.lane - b.lane);
}
