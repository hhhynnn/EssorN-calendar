import { daysBetween } from './recurrence.ts';
import { slotOn, slots, type DaySlot } from './slots.ts';
import { DAY_MINUTES, STEP, clamp, clock, plusDays, snap } from './time.ts';
import type { DateKey, Range, Stamp } from './time.ts';
import { isCancelled, isDone, type Task } from './markdown.ts';

export interface Entry { path: string; task: Task; slot?: DaySlot }
export interface Block extends Entry, Range { lane: number; lanes: number; span: number }
export interface DaySegment extends Range { continuesBefore: boolean; continuesAfter: boolean; point?: number }
export interface DayNoteTask extends Entry { timeLabel?: string }
export type TaskInterval = Range & { point?: number };

export function taskKey({ path, task }: { path: string; task: Pick<Task, 'line' | 'raw' | 'continuation'> }): string {
  return JSON.stringify([path, task.line, task.raw, ...task.continuation ?? []]);
}

export function allDaySizing(row: number, padding: number, automatic: number) {
  const height = (rows: number) => padding + rows * row;
  const maxRows = (panel: number) => Math.max(1, Math.floor((panel * .3 - padding) / row));
  const visibleRows = (total: number, panel: number, limit = automatic) =>
    Math.max(1, Math.min(total, maxRows(panel), limit));
  return { row, height, maxRows, visibleRows };
}

// Sidebar buttons are 24px tall with 4px gaps and 5px / 6px outer margins.
export const sidebarBand = allDaySizing(24 + 4, 5 + 6 - 4, 2);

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
  if (entry.slot) return entry.slot.date === day ? { start: entry.slot.start, end: entry.slot.end } : null;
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
  if (!interval || interval.end <= 0 || interval.start >= DAY_MINUTES || (!entry.slot && interval.end - interval.start >= DAY_MINUTES)) return null;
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

function hasSlotRange({ task }: Entry) {
  // Shrinking a legacy span to the slot's own day must keep that slot visible.
  return task.start && task.end && task.start.date <= task.end.date && task.tail.includes('%%ecn-slot ');
}

export function entryDone(entry: Entry) {
  return entry.slot ? !!entry.slot.done : isDone(entry.task.status);
}

// Count the day's allocation in place of its parent. A shortened span may
// still have hidden dates in the note that should not contribute to progress.
export function dayEntry(entry: Entry, day: DateKey): Entry {
  if (entry.slot || !hasSlotRange(entry)) return entry;
  const slot = slotOn(entry.task, day);
  return slot && allDayOn(entry, day) ? { ...entry, slot } : entry;
}

export function childrenOn(task: Task, day: DateKey) {
  return task.children?.filter(child => {
    if (isCancelled(child)) return false;
    const item = {task: child, path: ''};
    return onDay(item, day) || allDayOn(item, day);
  }) ?? [];
}

export function allDayLevel(entry: Entry, day: DateKey): 1 | 2 | 3 {
  if (isDone(entry.task.status)) return 3;
  const children = childrenOn(entry.task, day);
  if (children.length) return children.every(child => isDone(child.status)) ? 2 : 1;
  return dayEntry(entry, day).slot?.done ? 2 : 1;
}

// Count a scheduled child once. Its all-day parent remains a separate visual summary.
export function countedEntries(entries: Entry[], day: DateKey) {
  const parents = new Set<string>();
  for (const item of entries) {
    const line = item.task.parentLine;
    if (line !== undefined && (onDay(item, day) || allDayOn(item, day))) parents.add(JSON.stringify([item.path, line]));
  }
  return entries.filter(entry => !entry.task.children || !parents.has(JSON.stringify([entry.path, entry.task.line])));
}

export function activeSlots(entry: Entry): DaySlot[] {
  if (entry.slot || !hasSlotRange(entry)) return [];
  return [...slots(entry.task)].filter(slot => allDayOn(entry, slot.date));
}

export function dropRange(entry: Entry, day: DateKey, minute: number, hours: Range): Range {
  const previous = slotOn(entry.task, day);
  return placementRange(minute, hours, previous ? previous.end - previous.start : 30);
}

export function placementRange(minute: number, hours: Range, length: number): Range {
  const start = clamp(snap(minute), hours.start, Math.max(hours.start, hours.end - STEP));
  return { start, end: Math.min(start + length, hours.end) };
}

export function allDayKeys(entries: Entry[]) {
  const seen = new Map<string, number>();
  return entries.map(({ path, task }) => {
    const base = JSON.stringify([path, task.title, task.start?.date, task.end?.date]);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return base + n;
  });
}

export function orderedAllDay(entries: DayNoteTask[], order?: string[]) {
  if (!Array.isArray(order)) return entries;
  const ranks = new Map(order.map((key, i) => [key, i]));
  return allDayKeys(entries).map((key, i) => ({ entry: entries[i], rank: ranks.get(key) ?? Infinity }))
    .sort((a, b) => a.rank - b.rank).map(item => item.entry);
}

export function arrange(entries: Entry[], day: DateKey, window: Range, resize?: { task: Task; range: Range }): Block[] {
  const intervals = entries.flatMap((entry) => {
    entry = dayEntry(entry, day);
    const interval = resize?.task === entry.task ? resize.range : onDay(entry, day);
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
