import { calendarDate, dateKey, plusDays } from './time.ts';
import type { DateKey } from './time.ts';

const days = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

function addMonths(date: DateKey, months: number): DateKey {
  const value = calendarDate(date);
  const wanted = value.getDate();
  value.setDate(1);
  value.setMonth(value.getMonth() + months);
  const last = new Date(value.getFullYear(), value.getMonth() + 1, 0, 12).getDate();
  value.setDate(Math.min(wanted, last));
  return dateKey(value);
}

export function nextOccurrence(rule: string, planned: DateKey, completed: DateKey): DateKey | null {
  const text = rule.toLowerCase().trim();
  const anchor = text.endsWith(' when done') && completed > planned ? completed : planned;
  const match = /^every\s+(?:(\d+)\s+)?(days?|weeks?|months?|years?)(?:\s+on\s+([\w,\s]+?))?(?:\s+when done)?$/.exec(text);
  if (!match) {
    const named = /^every (weekday|sunday|monday|tuesday|wednesday|thursday|friday|saturday)(?: when done)?$/.exec(text)?.[1];
    if (!named) return null;
    const weekday = calendarDate(anchor).getDay();
    if (named === 'weekday') return plusDays(anchor, weekday === 5 ? 3 : weekday === 6 ? 2 : 1);
    return plusDays(anchor, (days.indexOf(named) - weekday + 6) % 7 + 1);
  }
  const frequency = Number(match[1] ?? 1);
  if (frequency < 1 || frequency > 365) return null;
  const unit = match[2].replace(/s$/, '');
  const on = match[3];
  if (on) {
    if (unit !== 'week') return null;
    const order = on.split(/\s*,\s*|\s+and\s+/).map((value) => days.indexOf(value));
    if (order.some((value) => value < 0)) return null;
    const mondayRank = (value: number) => (value + 6) % 7;
    const weekday = mondayRank(calendarDate(anchor).getDay());
    const targets = order.map(mondayRank).sort((a, b) => a - b);
    const next = targets.find((candidate) => candidate > weekday) ?? targets[0] + frequency * 7;
    return plusDays(anchor, next - weekday);
  }
  if (unit === 'day' || unit === 'week') return plusDays(anchor, frequency * (unit === 'week' ? 7 : 1));
  return addMonths(anchor, frequency * (unit === 'year' ? 12 : 1));
}

export function daysBetween(from: DateKey, to: DateKey): number {
  const utc = (date: DateKey) => {
    const [year, month, day] = date.split('-').map(Number);
    return Date.UTC(year, month - 1, day);
  };
  return Math.round((utc(to) - utc(from)) / 86_400_000);
}
