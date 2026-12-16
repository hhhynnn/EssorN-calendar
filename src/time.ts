export const DAY_MINUTES = 24 * 60;
export const STEP = 15;
export type DateKey = string;
export interface Range { start: number; end: number }
export interface Stamp { date: DateKey; minute: number | null }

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
