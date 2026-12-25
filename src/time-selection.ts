import { arrange, type Entry } from './layout.ts';
import { isCancelled } from './markdown.ts';
import { clamp, dateKey, DAY_MINUTES, parseTime, plusDays, STEP, type DateKey, type Range } from './time.ts';
import { endsAtMidnight, type TodoSchedule } from './todos.ts';

export const presets = [15, 30, 45, 60, 90];
export type TimeEdge = 'start' | 'end';
export type TimeDrag = 'draw' | 'move' | TimeEdge;

const defaultDuration = 30;
const lastHour = DAY_MINUTES - 60;
export const overnightLimit = DAY_MINUTES + 60;

// Only overnight pickers extend the grid, and starts stay on the selected day.
export function endLimit(start: number, limit: number) {
  return start >= lastHour ? limit : DAY_MINUTES;
}

export function pickerMinute(day: DateKey, now: Date) {
  return day === dateKey(now) ? now.getHours() * 60 + now.getMinutes() : null;
}

// Keep a short slot straddling midnight editable from its start date.
export function pickerEndsNextDay(schedule: TodoSchedule) {
  const { start, end } = schedule;
  return endsAtMidnight(schedule) || (start?.minute != null && start.minute >= lastHour &&
    end?.minute != null && end.minute <= overnightLimit - DAY_MINUTES && end.date === plusDays(start.date, 1));
}

export function opensOnTimeline(schedule: TodoSchedule, now = new Date()) {
  const { start, end } = schedule;
  if (start?.minute == null && end?.minute == null) return false;
  if (start && end && start.date !== end.date && !pickerEndsNextDay(schedule)) return false;
  return (start?.date ?? end?.date) === dateKey(now);
}

export function pickerEnd(schedule: TodoSchedule) {
  const end = schedule.end?.minute;
  return end != null && pickerEndsNextDay(schedule) ? DAY_MINUTES + end : end;
}

export function initialPickerTime(day: DateKey, schedule: TodoSchedule, now = new Date()) {
  const from = schedule.start?.minute;
  const end = pickerEnd(schedule);
  if (from == null && end == null) {
    const minute = now.getHours() * 60 + now.getMinutes();
    const next = (Math.floor(minute / STEP) + 1) * STEP;
    const start = next % DAY_MINUTES;
    if (next === DAY_MINUTES && day === dateKey(now)) day = plusDays(day, 1);
    return { day, range: { start, end: start + defaultDuration } };
  }
  const start = clamp(from ?? (end ?? 0) - defaultDuration, 0, DAY_MINUTES - 1);
  return { day, range: { start, end: end != null && end > start ? end : Math.min(DAY_MINUTES, start + defaultDuration) } };
}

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

export function changeTime(range: Range, edge: TimeEdge, minute: number, limit = DAY_MINUTES): Range {
  if (edge === 'end') return { start: range.start, end: clamp(minute, range.start + 1, endLimit(range.start, limit)) };
  const start = clamp(minute, 0, DAY_MINUTES - 1);
  return { start, end: Math.min(endLimit(start, limit), start + range.end - range.start) };
}

function place(start: number, length: number, limit: number): Range {
  const end = length > limit - lastHour ? DAY_MINUTES : endLimit(start, limit);
  start = clamp(start, 0, Math.min(DAY_MINUTES - 1, end - length));
  return { start, end: start + length };
}

// Hover and click always use the same containing slot and the entire chosen duration.
export function previewRange(minute: number, length: number, step = 5, limit = DAY_MINUTES): Range {
  const start = Math.floor(minute / step) * step;
  return place(limit > DAY_MINUTES ? Math.min(DAY_MINUTES - step, start) : start, length, limit);
}

export function dragTime(range: Range, action: TimeDrag, anchor: number, minute: number, step = 5, previewStart?: number,
  limit = DAY_MINUTES): Range {
  const delta = Math.round((minute - anchor) / step) * step;
  if (action === 'move') return place(range.start + delta, range.end - range.start, limit);
  if (action === 'start') {
    const min = range.end > DAY_MINUTES ? lastHour : 0;
    return { start: clamp(range.start + delta, min, Math.min(DAY_MINUTES, range.end) - 1), end: range.end };
  }
  if (action === 'end') return changeTime(range, 'end', range.end + delta, limit);
  const start = previewStart ?? previewRange(anchor, step, step).start;
  const edge = clamp(Math.round(minute / step) * step, 0, endLimit(start, limit));
  return { start: Math.min(start, edge), end: Math.max(Math.min(DAY_MINUTES, start + step), edge) };
}
