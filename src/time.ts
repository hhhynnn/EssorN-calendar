export const DAY_MINUTES = 24 * 60;
export const STEP = 15;
export type DateKey = string;
export interface Range { start: number; end: number }
export interface Stamp { date: DateKey; minute: number | null }
export interface WeekRule { firstDay: number; januaryDay: number }
export const ISO_WEEK: WeekRule = { firstDay: 1, januaryDay: 4 };

const pad = (value: number) => String(value).padStart(2, '0');

export function dateKey(date: Date): DateKey {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function calendarDate(day: DateKey): Date {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year, month - 1, date, 12);
}

export function plusDays(day: DateKey, offset: number): DateKey {
  const result = calendarDate(day);
  result.setDate(result.getDate() + offset);
  return dateKey(result);
}

export function stampAt(day: DateKey, minute: number): Stamp {
  const days = Math.floor(minute / DAY_MINUTES);
  return { date: days ? plusDays(day, days) : day, minute: minute - days * DAY_MINUTES };
}

export function shiftMonth(day: DateKey, offset: number): DateKey {
  const date = calendarDate(day);
  date.setDate(1);
  date.setMonth(date.getMonth() + offset);
  return dateKey(date);
}

export function weekStart(day: DateKey, rule: WeekRule): DateKey {
  return plusDays(day, -((calendarDate(day).getDay() - rule.firstDay + 7) % 7));
}

export function weekDate(year: number, number: number, rule: WeekRule): DateKey {
  return plusDays(weekStart(plusDays(`${year}-01-01`, rule.januaryDay - 1), rule), (number - 1) * 7);
}

export function weekInfo(day: DateKey, rule: WeekRule): { year: number; number: number } {
  const start = weekStart(day, rule);
  let year = calendarDate(day).getFullYear();
  if (start < weekDate(year, 1, rule)) year--;
  else if (start >= weekDate(year + 1, 1, rule)) year++;
  const serial = (key: DateKey) => Date.parse(`${key}T00:00:00Z`) / 86_400_000;
  return { year, number: 1 + (serial(start) - serial(weekDate(year, 1, rule))) / 7 };
}

export function calendarWeeks(month: DateKey, rule: WeekRule = ISO_WEEK): Array<{ number: number; days: DateKey[] }> {
  const first = weekStart(shiftMonth(month, 0), rule);
  return Array.from({ length: 6 }, (_, week) => {
    const days = Array.from({ length: 7 }, (_, weekday) => plusDays(first, week * 7 + weekday));
    return { number: weekInfo(days[0], rule).number, days };
  });
}

export function parseTime(value: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (minute >= 60 || hour > 24 || (hour === 24 && minute !== 0)) return null;
  return hour * 60 + minute;
}

export function clock(minute: number): string {
  return `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;
}

export function parseStamp(value: string): Stamp | null {
  const match = /^(\d{4}-\d\d-\d\d)(?:[ T](\d\d:\d\d))?$/.exec(value.trim());
  if (!match || dateKey(calendarDate(match[1])) !== match[1]) return null;
  const minute = match[2] ? parseTime(match[2]) : null;
  if (match[2] && minute === null) return null;
  return { date: match[1], minute };
}

export function writeStamp(stamp: Stamp): string {
  return stamp.minute === null ? stamp.date : `${stamp.date} ${clock(stamp.minute)}`;
}

export function compareStamp(a: Stamp, b: Stamp): number {
  const normalize = (value: Stamp) => value.minute === DAY_MINUTES
    ? `${plusDays(value.date, 1)} 00:00`
    : `${value.date} ${clock(value.minute ?? 0)}`;
  return normalize(a).localeCompare(normalize(b));
}

export function snap(value: number): number {
  return Math.round(value / STEP) * STEP;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
