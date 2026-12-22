import { HolidayUtil, Lunar, LunarMonth, Solar } from 'lunar-typescript';
import { calendarDate, dateKey, parseStamp, plusDays } from './time.ts';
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

function advance(rule: string, planned: DateKey, completed: DateKey): DateKey | null {
  const text = rule.toLowerCase().trim();
  const anchor = /\swhen\s+done$/.test(text) ? completed : planned;
  const schedule = parseRepeatSchedule(text);
  const weekday = calendarDate(anchor).getDay();
  if (text === 'every workday' || text === 'every holiday') {
    const work = text === 'every workday';
    for (let i = 1; i <= (work ? 35 : 366); i++) {
      const date = plusDays(anchor, i);
      const special = HolidayUtil.getHoliday(date);
      const dow = calendarDate(date).getDay();
      if (special ? special.isWork() === work : work && dow !== 0 && dow !== 6) return date;
    }
    return null;
  }
  if (/^every lunar (month|year) on /.test(text)) return nextLunar(text, anchor);
  if (text.startsWith('on dates ')) return pickedDates(text).find(date => date > anchor) ?? null;
  const step = reviewStep(text);
  if (step !== null) return plusDays(anchor, [1, 2, 3, 8, 15][step]);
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
    // A multi-day week can still have another occurrence before the next interval.
    const days = weekdays.map(day => (day + 6) % 7).sort((a, b) => a - b);
    const today = (weekday + 6) % 7;
    const next = days.find(day => day > today) ?? days[0] + interval * 7;
    return plusDays(anchor, next - today);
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

export interface RepeatRule {
  pattern: string;
  until?: DateKey;
  count?: number;
}

export function splitRule(value: string): RepeatRule {
  const until = /^(.*) until (\d{4}-\d{2}-\d{2})$/i.exec(value);
  if (until && parseStamp(until[2])) return { pattern: until[1], until: until[2] };
  const count = /^(.*) for ([1-9]\d{0,5}) times?$/i.exec(value);
  return count ? { pattern: count[1], count: Number(count[2]) } : { pattern: value };
}

export function joinRule({ pattern, until, count }: RepeatRule) {
  return pattern + (until ? ' until ' + until : count ? ' for ' + count + (count === 1 ? ' time' : ' times') : '');
}

export function pickedDates(pattern: string) {
  if (!pattern.startsWith('on dates ')) return [];
  const dates = pattern.slice(9).split(/,\s*/).filter(day => /^\d{4}-\d{2}-\d{2}$/.test(day) && parseStamp(day));
  return [...new Set(dates)].sort();
}

export function reviewStep(pattern: string) {
  const match = /^ebbinghaus ([0-4])$/.exec(pattern);
  return match ? Number(match[1]) : null;
}

function lunarDate(day: DateKey) {
  const [y, m, d] = day.split('-').map(Number);
  return Solar.fromYmd(y, m, d).getLunar();
}

export function lunarPattern(day: DateKey, yearly: boolean) {
  const lunar = lunarDate(day);
  return 'every lunar ' + (yearly ? 'year on ' + Math.abs(lunar.getMonth()) + '-' : 'month on ') + lunar.getDay();
}

function nextLunar(pattern: string, day: DateKey) {
  const rule = /^every lunar (?:month on |year on (\d{1,2})-)(\d{1,2})$/.exec(pattern);
  if (!rule || +rule[2] < 1 || +rule[2] > 30 || (rule[1] && (+rule[1] < 1 || +rule[1] > 12))) return null;
  const current = lunarDate(day);
  const period = rule[1] ? LunarMonth.fromYm(current.getYear() + 1, +rule[1])
    : LunarMonth.fromYm(current.getYear(), current.getMonth())?.next(1);
  if (!period) return null;
  return Lunar.fromYmd(period.getYear(), period.getMonth(), Math.min(+rule[2], period.getDayCount())).getSolar().toYmd();
}

// The current task counts as one occurrence. Only the new line advances the counter.
export function nextRepetition(rule: string, planned: DateKey, completed: DateKey) {
  const spec = splitRule(rule.trim());
  if (spec.count === 1) return null;
  const date = advance(spec.pattern, planned, completed);
  if (!date || (spec.until && date > spec.until)) return null;
  const step = reviewStep(spec.pattern);
  if (step !== null) spec.pattern = 'ebbinghaus ' + Math.min(4, step + 1);
  if (spec.count) spec.count--;
  return { date, rule: joinRule(spec) };
}

export function nextOccurrence(rule: string, planned: DateKey, completed: DateKey) {
  return nextRepetition(rule, planned, completed)?.date ?? null;
}
