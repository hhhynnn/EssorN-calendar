import { calendarDate, dateKey, plusDays } from './time.ts';
import type { DateKey } from './time.ts';

export const recurrenceDays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

export type RepeatUnit = 'day' | 'week' | 'month' | 'year';

export interface RepeatSchedule {
  unit: RepeatUnit;
  interval: number;
  weekdays: number[];
  monthDay?: number | 'last';
  whenDone: boolean;
}

const weekdayIndex = (name: string) => recurrenceDays.findIndex((day) => day.toLowerCase() === name);

export function parseRepeatSchedule(rule: string): RepeatSchedule | null {
  const match = /^every\s+(?:(\d+)\s+)?(day|week|month|year)s?(?:\s+on\s+([\w,\s]+?))?(?:\s+(when\s+done))?$/i.exec(rule.trim());
  if (!match) return null;
  const [, count, name, pattern, whenDone] = match;
  const interval = Number(count ?? 1);
  if (!Number.isSafeInteger(interval) || interval < 1 || interval > 365) return null;
  const unit = name.toLowerCase() as RepeatUnit;
  const schedule: RepeatSchedule = { unit, interval, weekdays: [], whenDone: Boolean(whenDone) };
  if (!pattern) return schedule;
  if (unit === 'week') {
    const weekdays = pattern.toLowerCase().split(/\s*,\s*|\s+and\s+/).map(weekdayIndex);
    if (weekdays.some((day) => day < 0)) return null;
    schedule.weekdays = [...new Set(weekdays)].sort((a, b) => a - b);
    return schedule;
  }
  if (unit !== 'month') return null;
  if (/^the\s+last$/i.test(pattern)) {
    schedule.monthDay = 'last';
  } else {
    const day = Number(/^the\s+(\d{1,2})(?:st|nd|rd|th)?$/i.exec(pattern)?.[1]);
    if (!(day >= 1 && day <= 31)) return null;
    schedule.monthDay = day;
  }
  return schedule;
}

export function writeRepeatSchedule({ unit, interval, weekdays, monthDay, whenDone }: RepeatSchedule): string {
  const frequency = interval === 1 ? unit : `${interval} ${unit}s`;
  let detail = '';
  if (unit === 'week' && weekdays.length) {
    detail = ' on ' + recurrenceDays.filter((_, index) => weekdays.includes(index)).join(', ');
  }
  if (unit === 'month' && monthDay) {
    const suffix = typeof monthDay === 'number' && (monthDay < 11 || monthDay > 13)
      ? ['th', 'st', 'nd', 'rd'][monthDay % 10] ?? 'th'
      : 'th';
    detail = ' on the ' + (monthDay === 'last' ? monthDay : `${monthDay}${suffix}`);
  }
  return 'every ' + frequency + detail + (whenDone ? ' when done' : '');
}

function addMonths(date: DateKey, months: number, monthDay?: RepeatSchedule['monthDay']): DateKey {
  const value = calendarDate(date);
  const wanted = monthDay ?? value.getDate();
  value.setDate(1);
  value.setMonth(value.getMonth() + months);
  const last = new Date(value.getFullYear(), value.getMonth() + 1, 0, 12).getDate();
  value.setDate(wanted === 'last' ? last : Math.min(wanted, last));
  return dateKey(value);
}

export function nextOccurrence(rule: string, planned: DateKey, completed: DateKey): DateKey | null {
  const text = rule.toLowerCase().trim();
  const anchor = /\swhen\s+done$/.test(text) ? completed : planned;
  const schedule = parseRepeatSchedule(text);
  const weekday = calendarDate(anchor).getDay();
  if (!schedule) {
    const named = /^every (\w+)(?:\s+when\s+done)?$/.exec(text)?.[1];
    if (!named) return null;
    if (named === 'weekday') return plusDays(anchor, weekday === 5 ? 3 : weekday === 6 ? 2 : 1);
    if (named === 'weekend') return plusDays(anchor, weekday === 6 ? 1 : 6 - weekday);
    const target = weekdayIndex(named);
    return target < 0 ? null : plusDays(anchor, (target - weekday + 6) % 7 + 1);
  }
  const { unit, interval, weekdays, monthDay } = schedule;
  if (unit === 'week' && weekdays.length) {
    const next = weekdays.find((day) => interval === 1 ? day > weekday : day >= weekday);
    const skippedWeeks = interval === 1 ? 0 : interval;
    const offset = next === undefined ? 7 - weekday + weekdays[0] : next - weekday;
    return plusDays(anchor, skippedWeeks * 7 + offset);
  }
  if (unit === 'day' || unit === 'week') return plusDays(anchor, interval * (unit === 'week' ? 7 : 1));
  return addMonths(anchor, interval * (unit === 'year' ? 12 : 1), monthDay);
}

export function daysBetween(from: DateKey, to: DateKey): number {
  const utc = (date: DateKey) => {
    const [year, month, day] = date.split('-').map(Number);
    return Date.UTC(year, month - 1, day);
  };
  return Math.round((utc(to) - utc(from)) / 86_400_000);
}
