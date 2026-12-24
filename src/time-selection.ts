import { arrange, type Entry } from './layout.ts';
import { isCancelled } from './markdown.ts';
import { clamp, DAY_MINUTES, parseTime, type DateKey, type Range } from './time.ts';

export const presets = [15, 30, 45, 60, 90];
export type TimeEdge = 'start' | 'end';
export type TimeDrag = 'draw' | 'move' | TimeEdge;

export function scheduledBlocks(entries: Entry[], day: DateKey, editing?: Entry) {
  const others = entries.filter(({ path, task }) => {
    if (editing?.path === path && editing.task.line === task.line) return false;
    // Skip unrelated days before calculating intervals for the whole vault.
    const first = task.start?.date ?? task.end?.date;
    const last = task.end?.date ?? first;
    return first && last && ((first <= day && day <= last) || day === first || day === last) && !isCancelled(task);
  });
  return arrange(others, day, { start: 0, end: DAY_MINUTES });
}

export function readTime(value: string) {
  return parseTime(value.trim().replace(/^(\d{1,2})(\d\d)$/, '$1:$2').replace(/^(\d):/, '0$1:'));
}

export function changeTime(range: Range, edge: TimeEdge, minute: number): Range {
  if (edge === 'end') return { start: range.start, end: clamp(minute, range.start + 1, DAY_MINUTES) };
  const start = clamp(minute, 0, DAY_MINUTES - 1);
  return { start, end: Math.min(DAY_MINUTES, start + range.end - range.start) };
}

function place(start: number, length: number): Range {
  start = clamp(start, 0, DAY_MINUTES - length);
  return { start, end: start + length };
}

// Hover and click always use the same containing slot and the entire chosen duration.
export function previewRange(minute: number, length: number, step = 5): Range {
  return place(Math.floor(minute / step) * step, length);
}

export function dragTime(range: Range, action: TimeDrag, anchor: number, minute: number, step = 5, previewStart?: number): Range {
  const delta = Math.round((minute - anchor) / step) * step;
  if (action === 'move') return place(range.start + delta, range.end - range.start);
  if (action === 'start') return { start: clamp(range.start + delta, 0, range.end - 1), end: range.end };
  if (action === 'end') return changeTime(range, 'end', range.end + delta);
  const start = previewStart ?? previewRange(anchor, step, step).start;
  const edge = clamp(Math.round(minute / step) * step, 0, DAY_MINUTES);
  return { start: Math.min(start, edge), end: Math.max(Math.min(DAY_MINUTES, start + step), edge) };
}
