import { daysBetween } from './recurrence.ts';
import { plusDays, type DateKey } from './time.ts';

export interface DateSelection { first: DateKey; last: DateKey }

function ordered(a: DateKey, b: DateKey): DateSelection {
  return a <= b ? { first: a, last: b } : { first: b, last: a };
}

// Always use the selection at pointerdown, even if an edge crosses the other one.
export function dragDates(original: DateSelection | undefined, anchor: DateKey, target: DateKey): DateSelection {
  if (!original || anchor < original.first || anchor > original.last) return ordered(anchor, target);
  const { first, last } = original;
  if (anchor === first) return ordered(target, last);
  if (anchor === last) return ordered(first, target);
  const offset = daysBetween(anchor, target);
  return { first: plusDays(first, offset), last: plusDays(last, offset) };
}

export function clickDate(original: DateSelection | undefined, day: DateKey): DateSelection {
  if (!original || original.first === original.last) return { first: day, last: day };
  const { first, last } = original;
  return daysBetween(first, day) < daysBetween(day, last) ? { first: day, last } : { first, last: day };
}
