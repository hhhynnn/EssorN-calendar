import { DAY_MINUTES } from './time.ts';
import type { Range } from './time.ts';

export interface Settings {
  range: Range;
  usual: Range;
  heading: string;
  labels?: TimelineLabel[];
  weeklyNotes?: WeeklyNoteSettings;
  monthSettings?: MonthSettings;
  taskPrefix?: string;
  showTaskPrefix?: boolean;
}

export function normalizeTaskPrefix(value: unknown): string {
  return typeof value === 'string' && !/[\r\n]/.test(value) ? value.trim() : '';
}

export const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
export type WeekStart = 'locale' | typeof weekdays[number];

export interface MonthSettings {
  wordsPerDot?: number;
  weekStart?: WeekStart;
  locale?: string;
}

export function normalizeMonthSettings(value: unknown): MonthSettings | undefined {
  if (!value || typeof value !== 'object') return;
  const raw = value as Partial<MonthSettings>;
  const settings: MonthSettings = {};
  if (typeof raw.wordsPerDot === 'number' && Number.isFinite(raw.wordsPerDot) && raw.wordsPerDot >= 0) {
    settings.wordsPerDot = raw.wordsPerDot;
  }
  if (raw.weekStart === 'locale' || weekdays.some((day) => day === raw.weekStart)) settings.weekStart = raw.weekStart;
  if (typeof raw.locale === 'string' && raw.locale.trim()) {
    const locale = raw.locale.trim().toLowerCase();
    if (locale === 'system-default') settings.locale = locale;
    else {
      try { settings.locale = Intl.getCanonicalLocales(locale)[0]?.toLowerCase(); }
      catch (error) { if (!(error instanceof RangeError)) throw error; }
    }
  }
  return Object.values(settings).some((value) => value !== undefined) ? settings : undefined;
}

export interface WeeklyNoteSettings {
  folder: string;
  format: string;
  template: string;
  showWeeks: boolean;
}

export function normalizeWeeklyNotes(value: unknown): WeeklyNoteSettings | undefined {
  if (!value || typeof value !== 'object') return;
  const settings = value as Partial<WeeklyNoteSettings>;
  return {
    folder: typeof settings.folder === 'string' ? settings.folder.trim() : '',
    format: (typeof settings.format === 'string' && settings.format.trim()) || 'GGGG-[W]WW',
    template: typeof settings.template === 'string' ? settings.template.trim() : '',
    showWeeks: settings.showWeeks !== false,
  };
}

export interface TimelineLabel { name: string; color: string }
const labelPresets = [
  ['会议', 'meeting', '#8867B1', '#B29ADE'],
  ['任务', 'task', '#557FBA', '#83A8DF'],
  ['学习', 'study', '#3A9185', '#66B9AA'],
  ['日常', 'daily', '#B46A8A', '#CF91AA'],
] as const;

export function defaultLabels(chinese: boolean): TimelineLabel[] {
  return labelPresets.map(([zh, en, color]) => ({ name: chinese ? zh : en, color }));
}

export const tagName = /^[\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*$/u;
const labelColor = /^#[a-f\d]{6}$/i;

export function normalizeLabels(value: unknown): TimelineLabel[] | undefined {
  if (!Array.isArray(value)) return;
  const labels = new Map<string, TimelineLabel>();
  const entries: unknown[] = value;
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' ||
        !('name' in entry) || typeof entry.name !== 'string' ||
        !('color' in entry) || typeof entry.color !== 'string') return;
    const name = entry.name.trim().replace(/^#/, '');
    const color = entry.color.trim().toUpperCase();
    if (!tagName.test(name) || !labelColor.test(color)) return;
    if (!labels.has(name.toLowerCase())) labels.set(name.toLowerCase(), { name, color });
  }
  return [...labels.values()];
}

export const formatLabels = (labels: readonly TimelineLabel[]) => labels.map(({ name, color }) => `#${name} ${color}`).join('\n');

export function parseLabelText(text: string): TimelineLabel[] | undefined {
  const entries = text.trim().split(/\r?\n/u).map((line) => line.trim()).filter(Boolean)
    .map((line) => {
      const [name, color, ...rest] = line.split(/\s+/u);
      return rest.length ? null : { name, color };
    });
  return normalizeLabels(entries);
}

export function findLabel(tags: string[], labels: readonly TimelineLabel[]): TimelineLabel | undefined {
  for (const raw of tags) {
    const tag = raw.toLowerCase();
    const exact = labels.find(({ name }) => name.toLowerCase() === tag);
    if (exact) return exact;
    const preset = labelPresets.find(([zh, en]) => tag === zh || tag === en);
    const alias = preset && labels.find(({ name, color }) => color === preset[2] && (name === preset[0] || name === preset[1]));
    if (alias) return alias;
  }
}

export function applyLabelColor(element: HTMLElement, label: TimelineLabel) {
  element.style.setProperty('--ecn-label-light', label.color);
  const preset = labelPresets.find(([, , color]) => color === label.color);
  element.style.setProperty('--ecn-label-dark', preset?.[3] ?? `color-mix(in srgb, ${label.color} 70%, white)`);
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

export function usualRange(preferred: Partial<Range> | undefined, displayed: Range): Range {
  return [saneRange(preferred), displayed].find((range): range is Range =>
    range !== null && (range.start !== 0 || range.end !== DAY_MINUTES)) ?? defaultRange;
}
