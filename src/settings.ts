import type { TimelineLayout } from './timeline-layout.ts';
import type { Completion } from './month-layout.ts';
import type { CompletionFilter } from './todos.ts';
import { lookupPalette, type PaletteId } from './palettes.ts';
import { DAY_MINUTES } from './time.ts';
import type { Range } from './time.ts';

export interface Settings {
  allDayOrder?: Record<string, string[]>;
  parallelReturnTop?: number;
  weekHourHeight?: number | 'fit';
  weekAllDayRows?: number;
  sidebarAllDayRows?: number;
  sidebarAllDayLevel?: 1 | 2 | 3;
  sidebarTodoFilter?: Completion;
  sidebarCompletionFilter?: CompletionFilter;
  timelineLayout?: TimelineLayout;
  timelineDayWidth?: number;
  range: Range;
  usual: Range;
  heading: string;
  labels?: TimelineLabel[];
  weeklyNotes?: WeeklyNoteSettings;
  journalOverrides?: JournalOverrides;
  templateFolder?: string;
  templatePromptSeen?: boolean;
  monthSettings?: MonthSettings;
  taskPrefix?: string;
  showTaskPrefix?: boolean;
  confirmTaskDeletion?: boolean;
}

export function normalizeTaskPrefix(value: unknown): string {
  return typeof value === 'string' && !/[\r\n]/.test(value) ? value.trim() : '';
}

export const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
export type WeekStart = 'locale' | typeof weekdays[number];

export interface MonthSettings {
  wordsPerDot?: number;
  weekStart?: WeekStart;
  showWeeks?: boolean;
  locale?: string;
}

export function normalizeMonthSettings(value: unknown): MonthSettings | undefined {
  if (!value || typeof value !== 'object') return;
  const raw = value as Partial<MonthSettings>;
  const settings: MonthSettings = {};
  if (typeof raw.showWeeks === 'boolean') settings.showWeeks = raw.showWeeks;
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

export const journalPeriods = ['day', 'week', 'month', 'year'] as const;
export type JournalPeriod = typeof journalPeriods[number];
export interface JournalFields { folder: string; format: string; template: string }
export type JournalOverrides = Partial<Record<JournalPeriod, Partial<JournalFields>>>;

export function normalizeJournalOverrides(value: unknown): JournalOverrides {
  const result: JournalOverrides = {};
  if (!value || typeof value !== 'object') return result;
  for (const period of journalPeriods) {
    const item = (value as JournalOverrides)[period];
    if (!item || typeof item !== 'object') continue;
    const fields: Partial<JournalFields> = {};
    for (const field of ['folder', 'format', 'template'] as const) {
      const text = item[field];
      if (typeof text === 'string' && (field !== 'format' || text.trim())) fields[field] = text.trim();
    }
    if (Object.keys(fields).length) result[period] = fields;
  }
  return result;
}

export interface WeeklyNoteSettings extends JournalFields {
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

export interface TimelineLabel {
  name: string;
  color: string;
  palette?: PaletteId | 'custom';
  aliases?: string[];
}

// Match only the original name/color pairs when importing older settings.
const labelPresets = [
  ['会议', 'meeting', '#8867B1', 'violet'],
  ['任务', 'task', '#557FBA', 'blue'],
  ['学习', 'study', '#3A9185', 'teal'],
  ['日常', 'daily', '#B46A8A', 'apricot'],
] as const;

export function defaultLabels(chinese: boolean): TimelineLabel[] {
  return labelPresets.map(([zh, en, color]) => ({ name: chinese ? zh : en, color }));
}

function legacyPreset(label: TimelineLabel) {
  if (label.palette) return;
  const name = label.name.toLowerCase();
  return labelPresets.find(([zh, en, color]) => (name === zh || name === en) && label.color === color);
}

export function paletteFor(label: TimelineLabel) {
  return lookupPalette(label.palette ?? legacyPreset(label)?.[3]);
}

export function cardPalette(label?: TimelineLabel) {
  return !label ? 'task' : label.palette ?? legacyPreset(label)?.[1] ?? 'custom';
}

export function labelAliases(label: TimelineLabel) {
  const preset = legacyPreset(label);
  return preset ? [label.name === preset[0] ? preset[1] : preset[0]] : label.aliases ?? [];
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
    if (labels.has(name.toLowerCase())) continue;
    const label: TimelineLabel = { name, color };
    if ('palette' in entry) {
      const palette = lookupPalette(entry.palette);
      if (palette) {
        label.palette = palette.id;
        label.color = palette.light.stripe;
      } else label.palette = 'custom';
    }
    if ('aliases' in entry && Array.isArray(entry.aliases)) {
      label.aliases = entry.aliases.filter((alias): alias is string =>
        typeof alias === 'string' && tagName.test(alias) && alias.toLowerCase() !== name.toLowerCase());
    }
    labels.set(name.toLowerCase(), label);
  }
  return [...labels.values()];
}

export function findLabel(tags: string[], labels: readonly TimelineLabel[]): TimelineLabel | undefined {
  for (const raw of tags) {
    const tag = raw.toLowerCase();
    const exact = labels.find(({ name }) => name.toLowerCase() === tag);
    if (exact) return exact;
    const alias = labels.find(label => labelAliases(label).some(name => name.toLowerCase() === tag));
    if (alias) return alias;
  }
}

export function applyLabelColor(element: HTMLElement, label: TimelineLabel) {
  const palette = paletteFor(label);
  element.style.setProperty('--ecn-label-light', palette?.light.stripe ?? label.color);
  element.style.setProperty('--ecn-label-dark', palette?.dark.stripe ?? 'color-mix(in srgb, ' + label.color + ' 70%, white)');
}

export const allDay: Range = { start: 0, end: DAY_MINUTES };
export const defaultRange: Range = { start: 510, end: 1320 };
export const defaults: Settings = { range: defaultRange, usual: defaultRange, heading: '', confirmTaskDeletion: true };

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
