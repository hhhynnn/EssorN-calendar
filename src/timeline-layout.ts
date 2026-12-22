import { resizeMonthSpan } from './month-layout.ts';
import type { DaySpan } from './parallel-layout.ts';
import { daysBetween } from './recurrence.ts';
import { clamp, plusDays, type DateKey } from './time.ts';

export type TimelineLayout = 'list' | 'lanes';
export type TimelineSort = 'multi' | 'start' | 'end';
export const minDayWidth = 60, maxDayWidth = 220, defaultDayWidth = 86;

export function dayWidth(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value)
    ? clamp(Math.round(value), minDayWidth, maxDayWidth) : defaultDayWidth;
}

// The origin can be partway through a day. Keep the same date and fraction
// under the pointer when scaling, including when crossing a month boundary.
export class TimelineAxis {
  readonly first: DateKey;
  readonly width: number;
  readonly skip: number;

  constructor(first: DateKey, width: number, skip = 0) {
    this.first = first;
    this.width = width;
    this.skip = skip;
  }

  pan(pixels: number) {
    const x = this.skip + pixels;
    const shift = Math.floor(x / this.width);
    return new TimelineAxis(plusDays(this.first, shift), this.width, x - shift * this.width);
  }

  zoom(value: number, anchor: number) {
    const width = dayWidth(value);
    return new TimelineAxis(this.first, width).pan((this.skip + anchor) / this.width * width - anchor);
  }

  date(x: number) { return plusDays(this.first, Math.floor((this.skip + x) / this.width)); }
  left(date: DateKey) { return daysBetween(this.first, date) * this.width - this.skip; }
  count(pixels: number) { return Math.max(1, Math.ceil((pixels + this.skip) / this.width)); }
}

export function sortSpans(spans: DaySpan[], order: TimelineSort) {
  if (order === 'start') return spans;
  // The task index already orders ties by start, end and source position.
  return spans.slice().sort((a, b) => order === 'end' ? a.last.localeCompare(b.last)
    : Number(a.first === a.last) - Number(b.first === b.last));
}

export function adjustSpan(span: DaySpan, edge: 'start' | 'end' | 'move', delta: number) {
  if (edge === 'move') return { first: plusDays(span.first, delta), last: plusDays(span.last, delta) };
  return resizeMonthSpan(span, edge, plusDays(edge === 'start' ? span.first : span.last, delta));
}
