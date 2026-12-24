import { DAY_MINUTES, STEP, clamp, snap } from './time.ts';
import type { Range } from './time.ts';
import type { TaskInterval } from './layout.ts';

export type Gesture = 'create' | 'move' | 'alt-move' | 'start' | 'end' | 'touch' | 'marquee';
export const HOLD_MS = 440;
export const TOUCH_HOLD_MS = 500;
export const DRAG_PIXELS = 5;

export function pickGesture(onCard: boolean, edge: string | undefined, keys: { metaKey: boolean; ctrlKey: boolean; altKey: boolean; pointerType: string }): Gesture | undefined {
  if (keys.altKey) {
    if (onCard) return 'alt-move';
    return keys.pointerType === 'touch' ? undefined : 'marquee';
  }
  if (!onCard) return keys.metaKey || keys.ctrlKey ? undefined : 'create';
  if (keys.metaKey || keys.ctrlKey) return 'move';
  if (edge === 'start' || edge === 'end') return edge;
  return keys.pointerType === 'touch' ? 'touch' : 'create';
}

export function slotAt(minute: number, hours: Range): Range {
  const last = Math.ceil(hours.end / STEP) * STEP - STEP;
  const slot = Math.min(Math.floor(minute / STEP) * STEP, last);
  return { start: Math.max(hours.start, slot), end: Math.min(hours.end, Math.max(slot + STEP, hours.start + 1)) };
}

// Pointerdown can land a few pixels past the last pointermove, especially
// at a fractional grid line. Never cross half a slot to reuse an old preview.
export function previewAtPress(range: Range | undefined, minute: number, minutesPerPixel: number) {
  if (!range) return;
  const slop = Math.min(DRAG_PIXELS * minutesPerPixel, (range.end - range.start) / 2);
  if (minute >= range.start - slop && minute <= range.end + slop) return range;
}

export function extendSlot(anchor: Range, to: number, hours: Range): Range {
  const edge = clamp(snap(to), hours.start, hours.end);
  return { start: Math.min(anchor.start, edge), end: Math.max(anchor.end, edge) };
}

export function cardCreationRange(at: number, hours: Range, edge?: number, cursor?: number): Range {
  if (cursor !== undefined) {
    const start = clamp(edge ?? snap(at), hours.start, hours.end);
    const end = clamp(snap(cursor), hours.start, hours.end);
    if (start !== end) return { start: Math.min(start, end), end: Math.max(start, end) };
  }
  if (edge === undefined) return slotAt(Math.min(at, cursor ?? at), hours);
  const start = clamp(edge, hours.start, Math.max(hours.start, hours.end - STEP));
  return { start, end: Math.min(hours.end, start + STEP) };
}

export function resizeRange(edge: 'start' | 'end', to: number, hours: Range, original: Range, fine = false): Range {
  const step = fine ? 5 : STEP;
  const minute = clamp(Math.round(to / step) * step, hours.start, hours.end);
  return edge === 'start'
    ? { start: Math.max(hours.start, Math.min(minute, original.end - STEP)), end: original.end }
    : { start: original.start, end: Math.min(hours.end, Math.max(minute, original.start + STEP)) };
}

export function placeTaskInterval(original: TaskInterval, target: number): Range {
  const length = original.end - original.start;
  const acrossMidnight = Math.floor(original.start / DAY_MINUTES) !== Math.floor(original.end / DAY_MINUTES);
  const start = acrossMidnight && original.point === undefined ? target : clamp(target, 0, DAY_MINUTES - length);
  return { start, end: start + length };
}

export function dragPlacement(interval: TaskInterval, segment: Range, from: number, to: number) {
  const target = Math.min(DAY_MINUTES - STEP, snap(segment.start + to - from));
  if (interval.start < segment.start) {
    const shift = target - segment.start;
    return {
      preview: { start: target, end: Math.min(DAY_MINUTES, segment.end + shift) },
      placement: { start: interval.start + shift, end: interval.end + shift },
    };
  }
  const placement = placeTaskInterval(interval, target);
  return { preview: { start: placement.start, end: Math.min(DAY_MINUTES, placement.end) }, placement };
}

export function creationRange(press: { block?: unknown; active: boolean; held?: boolean; anchor?: Range; range?: Range }): Range | undefined {
  if (press.block && !press.active && !press.held) return;
  return press.range ?? press.anchor;
}

export interface SelectionRect { left: number; top: number; right: number; bottom: number }

export function marqueeBounds(grid: SelectionRect, startX: number, startY: number, x: number, y: number): SelectionRect {
  return {
    left: clamp(Math.min(startX, x), grid.left, grid.right),
    right: clamp(Math.max(startX, x), grid.left, grid.right),
    top: clamp(Math.min(startY, y), grid.top, grid.bottom),
    bottom: clamp(Math.max(startY, y), grid.top, grid.bottom),
  };
}

export function touchesCard(area: SelectionRect, card: SelectionRect): boolean {
  return area.right > area.left && area.bottom > area.top &&
    card.left < area.right && card.right > area.left && card.top < area.bottom && card.bottom > area.top;
}

export function groupDelta(ranges: Range[], from: number, to: number, hours: Range): number {
  const first = Math.min(...ranges.map(({ start }) => start));
  const last = Math.max(...ranges.map(({ end }) => end));
  const earliest = Math.ceil(Math.min(0, hours.start - first) / STEP) * STEP;
  const latest = Math.floor(Math.max(0, hours.end - last) / STEP) * STEP;
  return clamp(snap(to - from), earliest, latest);
}

export type CardClickMode = 'plain' | 'command' | 'control' | 'alt';

export function cardClickMode(keys: { metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey?: boolean }, allowAltOpen: boolean): CardClickMode | undefined {
  if (keys.shiftKey) return;
  if (keys.altKey) return allowAltOpen ? 'alt' : undefined;
  if (keys.metaKey) return 'command';
  if (keys.ctrlKey) return 'control';
  return 'plain';
}
