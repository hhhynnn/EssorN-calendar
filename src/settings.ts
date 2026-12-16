import { DAY_MINUTES } from './time.ts';
import type { Range } from './time.ts';

export interface Settings {
  range: Range;
  usual: Range;
  heading: string;
}

export const allDay: Range = { start: 0, end: DAY_MINUTES };
export const defaultRange: Range = { start: 510, end: 1320 };
export const defaults: Settings = { range: defaultRange, usual: defaultRange, heading: '' };

export function saneRange(value: Partial<Range> | null | undefined): Range | null {
  if (!value || typeof value.start !== 'number' || typeof value.end !== 'number' ||
    !Number.isInteger(value.start) || !Number.isInteger(value.end) ||
    value.start < 0 || value.end > DAY_MINUTES || value.end - value.start < 15) return null;
  return { start: value.start, end: value.end };
}
