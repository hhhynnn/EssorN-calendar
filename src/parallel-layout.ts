import { cardCreationRange, dragPlacement, extendSlot, resizeRange, slotAt } from './gestures.ts';
import { allDayOn, allDaySizing, onDay, taskInterval, type Entry } from './layout.ts';
import { isCancelled, type Draft } from './markdown.ts';
import { daysBetween } from './recurrence.ts';
import { slotOn } from './slots.ts';
import { DAY_MINUTES, STEP, clamp, plusDays, type DateKey, type Range } from './time.ts';

export const minimumDayWidth = 180;

export function dayCount(available: number) {
  return clamp(Math.floor(available / minimumDayWidth), 1, 7);
}

// Give a busy day the space of two or three columns without narrowing its neighbours.
export class WeekColumns {
  readonly available: number;
  readonly width: number;
  readonly count: number;
  readonly focus?: number;
  readonly extra: number;

  constructor(available: number, focus?: number) {
    this.available = available;
    const full = dayCount(available);
    this.width = Math.max(minimumDayWidth, available / full);
    this.extra = focus === undefined || full < 2 ? 0 : full >= 6 ? 2 : 1;
    this.count = full - this.extra;
    if (focus !== undefined && this.extra) this.focus = clamp(focus, 0, this.count - 1);
  }

  // While panning past an edge, transfer the extra space gradually to the next day.
  left(index: number, offset = 0) {
    if (this.focus === undefined) return index * this.width;
    const focus = clamp(this.focus, offset, offset + this.count - 1);
    return (index + this.extra * clamp(index - focus, 0, 1)) * this.width;
  }

  dayAt(x: number) {
    for (let i = 1; i < this.count; i++) if (x < this.left(i)) return i - 1;
    return this.count - 1;
  }
}

export const weekBand = allDaySizing(26, 8, 6);
export const { row: bandRow, height: bandHeight, maxRows: maxBandRows, visibleRows: visibleBandRows } = weekBand;

export const minHour = 48;
export const maxHour = 128;
export const weekInset = 16;

// Allow the two outer labels to straddle their ticks without clipping.
export function weekZoom(hours: Range, viewport: number, available: number, saved?: number | 'fit') {
  const minimum = Math.max(1, (viewport - 2 * weekInset) * 60 / (hours.end - hours.start));
  const adaptive = clamp((available - 168) / 10.1, 54, 90);
  return { minimum, hour: saved === 'fit' ? minimum : Math.max(minimum, saved ?? adaptive) };
}

export function zoomHour(current: number, delta: number, mode: number, minimum = minHour) {
  const pixels = delta * (mode === 1 ? 16 : mode === 2 ? 120 : 1);
  // Chromium sends trackpad pinch as small Ctrl+wheel deltas. Limit discrete wheel steps.
  return clamp(current * Math.exp(-clamp(pixels * .01, -.22, .22)), minimum, Math.max(minimum, maxHour));
}

export function zoomScroll(top: number, pointer: number, before: number, after: number) {
  return (top + pointer) * after / before - pointer;
}

export interface GridPoint { date: DateKey; minute: number; onCard?: boolean; boundary?: number; anchor?: Range }

export function selectionDraft(from: GridPoint, to: GridPoint, hours: Range, allDay = false): Draft {
  const empty = { title: '', status: ' ' };
  if (allDay || from.date !== to.date) {
    const [first, last] = [from.date, to.date].sort();
    return { ...empty, start: { date: first, minute: null }, end: { date: last, minute: null } };
  }
  const { start, end } = from.onCard && !from.anchor
    ? cardCreationRange(from.minute, hours, from.boundary, to.minute)
    : extendSlot(from.anchor ?? slotAt(from.minute, hours), to.minute, hours);
  return { ...empty, start: { date: from.date, minute: start },
    end: end === DAY_MINUTES ? { date: plusDays(from.date, 1), minute: 0 } : { date: from.date, minute: end } };
}

export type CardAction = 'start' | 'end' | 'move' | 'span';
export type CardDrop =
  | { kind: 'time'; date: DateKey; range: Range }
  | { kind: 'all-day'; first: DateKey; last: DateKey }
  | { kind: 'blocked'; reason: 'outside' | 'occupied' };

// Week columns show hour lines and half-hour guides, including the two ends
// of a custom display range. Keep the opposite edge at its exact minute.
function resizeToGuide(edge: 'start' | 'end', to: number, hours: Range, original: Range): Range {
  const earliest = edge === 'end' ? Math.min(original.start + STEP, hours.end) : hours.start;
  const latest = edge === 'start' ? Math.max(original.end - STEP, hours.start) : hours.end;
  const target = clamp(to, earliest, latest);
  const before = clamp(Math.floor(target / 30) * 30, hours.start, hours.end);
  const after = clamp(Math.ceil(target / 30) * 30, hours.start, hours.end);
  const minute = after > latest || (before >= earliest && target - before < after - target) ? before : after;
  return { start: original.start, end: original.end, [edge]: minute };
}

export function cardDrop(action: CardAction, entry: Entry, from: GridPoint, to: GridPoint,
  hours: Range, inBand: boolean, fine: boolean): CardDrop | undefined {
  if (action === 'span') {
    if (entry.slot || from.date === to.date) return;
    const [first, last] = [from.date, to.date].sort();
    return { kind: 'all-day', first, last };
  }
  const interval = taskInterval(entry, from.date);
  const original = onDay(entry, from.date);
  if (!interval || !original) return;
  if (action === 'start' || action === 'end') {
    const range = fine ? resizeRange(action, to.minute, hours, original, true)
      : resizeToGuide(action, to.minute, hours, original);
    if (range[action] === original[action]) return;
    return { kind: 'time', date: from.date, range };
  }
  if (entry.slot && !allDayOn({ path: entry.path, task: entry.task }, to.date)) {
    return { kind: 'blocked', reason: 'outside' };
  }
  if (inBand) {
    const date = entry.slot?.date ?? to.date;
    return { kind: 'all-day', first: date, last: date };
  }
  if (entry.slot && from.date !== to.date && slotOn(entry.task, to.date)) {
    return { kind: 'blocked', reason: 'occupied' };
  }
  // A horizontal move must preserve minute-precise times, including both ends of overnight tasks.
  const { start, end } = Math.abs(to.minute - from.minute) < STEP / 2
    ? interval : dragPlacement(interval, original, from.minute, to.minute).placement;
  if (from.date === to.date && start === interval.start && end === interval.end) return;
  return { kind: 'time', date: to.date, range: { start, end } };
}

export interface DaySpan { entry: Entry; first: DateKey; last: DateKey }
export interface Bar extends DaySpan { lane: number; length: number }

// A bar outside the viewport can reserve a lower lane than every visible bar.
// Keep the first row populated even when the all-day section is collapsed.
export function visibleBarRows(bars: Bar[], first: DateKey, last: DateKey) {
  const shown = bars.filter(bar => bar.first <= last && bar.last >= first);
  const lanes = [...new Set(shown.map(bar => bar.lane))].sort((a, b) => a - b);
  const rows = new Map(lanes.map((lane, index) => [lane, index]));
  for (const bar of bars) {
    if (!rows.has(bar.lane)) rows.set(bar.lane, rows.size);
    bar.lane = rows.get(bar.lane)!;
  }
  return { count: shown.length, rows: Math.max(1, lanes.length) };
}

// Index only short timed tasks by day. A year-long deadline stays a single span.
export function indexTasks(entries: Entry[]) {
  const timed = new Map<DateKey, Entry[]>();
  const spans: DaySpan[] = [];
  const include = (date: DateKey, entry: Entry) => {
    const list = timed.get(date);
    if (list) list.push(entry);
    else timed.set(date, [entry]);
  };
  for (const entry of entries) {
    const { task } = entry;
    if (isCancelled(task)) continue;
    const base = task.start?.date ?? task.end?.date;
    if (!base) continue;
    const interval = taskInterval(entry, base);
    if (!interval) {
      if (task.endField === 'due' && task.end?.minute === null) {
        const last = task.end.date;
        spans.push({ entry, first: base <= last ? base : last, last });
      }
      continue;
    }
    const first = plusDays(base, Math.floor(interval.start / DAY_MINUTES));
    // Timed ends are exclusive at midnight, unlike a date-only deadline.
    const last = plusDays(base, Math.ceil(interval.end / DAY_MINUTES) - 1);
    if (interval.end - interval.start >= DAY_MINUTES) spans.push({ entry, first, last });
    else {
      include(first, entry);
      if (first !== last) include(last, entry);
    }
  }
  spans.sort((a, b) => a.first.localeCompare(b.first) || b.last.localeCompare(a.last) ||
    a.entry.path.localeCompare(b.entry.path) || a.entry.task.line - b.entry.task.line);
  return { timed, spans };
}

export function arrangeBars(spans: DaySpan[], first: DateKey, last: DateKey): Bar[] {
  const ends: DateKey[] = [];
  const bars: Bar[] = [];
  for (const span of spans) {
    if (span.first > last) break;
    if (span.last < first) continue;
    let lane = ends.findIndex(end => end < span.first);
    if (lane < 0) lane = ends.length;
    ends[lane] = span.last;
    bars.push({ ...span, lane, length: daysBetween(span.first, span.last) + 1 });
  }
  return bars;
}
