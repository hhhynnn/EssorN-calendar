import { DAY_MINUTES, STEP, plusDays } from './time.ts';
import type { DateKey, Range, Stamp } from './time.ts';
import type { Task } from './markdown.ts';

export interface Entry { path: string; task: Task }
export interface Block extends Entry, Range { lane: number; lanes: number; span: number }

function relativeMinute(stamp: Stamp, day: DateKey): number {
  if (stamp.date === day) return stamp.minute ?? 0;
  if (stamp.date === plusDays(day, -1)) return (stamp.minute ?? 0) - DAY_MINUTES;
  return stamp.date < day ? -DAY_MINUTES : DAY_MINUTES;
}

export function onDay(entry: Entry, day: DateKey): Range | null {
  const { start, end } = entry.task;
  const first = start?.minute != null ? start : end?.minute != null ? end : null;
  if (!first) return null;
  const from = relativeMinute(first, day);
  const until = end?.minute != null && start?.minute != null ? relativeMinute(end, day) : from + 30;
  const minimum = from + STEP;
  const last = until > from ? until : minimum;
  if (last <= 0 || from >= DAY_MINUTES) return null;
  return { start: Math.max(from, 0), end: Math.min(last, DAY_MINUTES) };
}

export function arrange(entries: Entry[], day: DateKey, window: Range): Block[] {
  const intervals = entries.flatMap((entry) => {
    const interval = onDay(entry, day);
    if (!interval || interval.end <= window.start || interval.start >= window.end) return [];
    return [{ ...entry, start: Math.max(interval.start, window.start), end: Math.min(interval.end, window.end) }];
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
  return result.sort((a, b) => a.start - b.start || a.lane - b.lane);
}
