import { Platform, setIcon, setTooltip } from 'obsidian';
import { language, t } from './labels.ts';
import { normalizeMonthSettings } from './settings.ts';
import type { JournalDate, JournalMarks, JournalPeriod, MonthOptions } from './store.ts';
import { calendarDate, calendarWeeks, dateKey, shiftMonth } from './time.ts';
import type { DateKey } from './time.ts';

interface MonthActions {
  browse: (date: DateKey) => void;
  open: (date: DateKey, period: JournalPeriod, split: boolean) => void;
  menu: (date: DateKey, period: JournalPeriod, event: MouseEvent) => void;
  preview: (date: DateKey, period: JournalPeriod, event: PointerEvent, target: HTMLElement, hovering: () => boolean) => void;
}

export const monthModifier = Platform.isMacOS ? 'Meta' : 'Control';
export const withMonthModifier = (event: MouseEvent | KeyboardEvent) => monthModifier === 'Meta' ? event.metaKey : event.ctrlKey;
const emojiTag = /\p{Extended_Pictographic}|\p{Regional_Indicator}|[\u2190-\u21ff]|[0-9#*]\uFE0F?\u20e3/u;

export function selectMonthNote(panel: HTMLElement, selection?: JournalDate) {
  const key = selection && `${selection.period}-${selection.day}`;
  for (const button of panel.querySelectorAll<HTMLButtonElement>('[data-journal]')) {
    button.setAttribute('aria-pressed', String(button.dataset.journal === key));
  }
}

function journalIndicator(button: HTMLButtonElement, label: string) {
  const dots = button.createSpan({ cls: 'ecn-month-dots', attr: { 'aria-hidden': 'true' } });
  let previous: JournalMarks | undefined;
  return (note?: JournalMarks) => {
    if (!previous && !note) return;
    if (!!previous !== !!note) button.toggleClass('has-note', !!note);
    if (button.dataset.date !== undefined) {
      const tags = (note?.tags ?? []).map((tag) => tag.replace(/^#/, ''));
      const text = tags.filter((tag) => !emojiTag.test(tag)).join(' ');
      if (button.dataset.tags !== text) button.dataset.tags = text;
      const emoji = tags.find((tag) => emojiTag.test(tag));
      if (button.dataset.emojiTag !== emoji) {
        if (emoji) button.dataset.emojiTag = emoji;
        else delete button.dataset.emojiTag;
      }
    }
    if (!!previous?.hasTasks !== !!note?.hasTasks) {
      button.setAttribute('aria-label', note?.hasTasks ? t(`${label} · Open tasks`, `${label} · 有未完成任务`) : label);
    }
    if (previous?.words !== note?.words || previous?.hasTasks !== note?.hasTasks) {
      dots.empty();
      for (let index = 0; index < (note?.words ?? 0); index++) dots.createSpan({ cls: 'ecn-month-dot' });
      if (note?.hasTasks) dots.createSpan({ cls: 'ecn-month-dot is-task' });
    }
    previous = note;
  };
}

export function renderMonth(parent: HTMLElement, month: DateKey, selected: JournalDate | undefined, options: MonthOptions, actions: MonthActions) {
  const panel = parent.createDiv({ cls: 'ecn-month' });
  const header = panel.createDiv({ cls: 'ecn-month-heading' });
  const title = header.createEl('h2', { attr: { 'aria-live': 'polite' } });
  const locale = normalizeMonthSettings({ locale: options.locale })?.locale ?? language;
  const monthFormat = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short' });
  const displayedMonth = calendarDate(month);
  const today = dateKey(new Date());
  const reset = () => actions.browse(shiftMonth(today, 0));
  const resetLabel = t('Return to the current month', '回到本月');
  const nav = header.createEl('nav', { cls: 'ecn-nav ecn-month-nav', attr: { 'aria-label': t('Browse months', '切换月份') } });
  const arrow = (icon: string, label: string, step: number, key: string) => {
    const button = nav.createEl('button', { cls: 'ecn-icon clickable-icon',
      attr: { type: 'button', 'aria-label': label, 'data-ecn-focus': key } });
    setIcon(button, icon);
    setTooltip(button, label);
    button.addEventListener('click', () => actions.browse(shiftMonth(month, step)));
  };
  arrow('chevron-left', t('Previous month', '上个月'), -1, 'previous-month');
  const todayText = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(0, 'day');
  const home = nav.createEl('button', { cls: 'ecn-today', text: todayText,
    attr: { type: 'button', lang: locale, 'aria-label': resetLabel, 'data-ecn-focus': 'month-today' } });
  home.addEventListener('click', reset);
  arrow('chevron-right', t('Next month', '下个月'), 1, 'next-month');

  const weeks = calendarWeeks(month, options.rule);
  const indicators = new Map<string, ReturnType<typeof journalIndicator>>();
  const attach = (button: HTMLButtonElement, day: DateKey, period: JournalPeriod, label: string) => {
    button.dataset.journal = `${period}-${day}`;
    button.setAttribute('aria-label', label);
    if (period === 'day' || period === 'week') indicators.set(button.dataset.journal, journalIndicator(button, label));
    else setTooltip(button, label);
    button.addEventListener('click', (event) => actions.open(day, period, withMonthModifier(event)));
    button.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      actions.menu(day, period, event);
    });
    let hoverVisit = 0;
    button.addEventListener('pointerover', (event) => {
      const visit = ++hoverVisit;
      const target = event.target as HTMLElement;
      if (event.pointerType !== 'touch' && withMonthModifier(event) && button.contains(target)) {
        actions.preview(day, period, event, target, () => visit === hoverVisit && button.isConnected &&
          parent.contains(button) && button.contains(target) && button.getClientRects().length > 0);
      }
    });
    const cancelPreview = () => { hoverVisit++; };
    button.addEventListener('pointerleave', cancelPreview);
    button.addEventListener('pointercancel', cancelPreview);
    button.addEventListener('pointerdown', cancelPreview);
  };
  const parts = monthFormat.formatToParts(displayedMonth);
  for (let index = 0; index < parts.length; index++) {
    const { type, value } = parts[index];
    if (type !== 'year' && type !== 'month') {
      title.createSpan({ text: value });
      continue;
    }
    // Keep 年 and 月 inside their click targets, respecting locale-specific order and separators.
    const next = parts[index + 1];
    const suffix = next?.type === 'literal' && /^[年月년월]/u.test(next.value) ? next.value[0] : '';
    const year = type === 'year';
    const button = title.createEl('button', {
      cls: year ? 'ecn-month-year' : 'ecn-month-name', text: value + suffix,
      attr: { type: 'button', lang: locale, 'data-ecn-focus': year ? 'month-year' : 'month-name' },
    });
    const date = year ? month.slice(0, 4) + '-01-01' : shiftMonth(month, 0);
    const label = year ? t(`Open yearly note for ${value}`, `打开 ${value} 年的年记`)
      : t(`Open monthly note for ${monthFormat.format(displayedMonth)}`, `打开 ${monthFormat.format(displayedMonth)} 的月记`);
    attach(button, date, type, label);
    if (suffix) {
      index++;
      if (next.value.length > 1) title.createSpan({ text: next.value.slice(1) });
    }
  }
  const table = panel.createEl('table', { cls: 'ecn-month-table' });
  const columns = table.createEl('thead').createEl('tr');
  if (options.showWeeks) columns.createEl('th', { cls: 'ecn-month-week', text: 'W', attr: { scope: 'col', 'aria-label': t('Week', '周数') } });
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short' });
  for (const day of weeks[0].days) columns.createEl('th', { text: weekday.format(calendarDate(day)), attr: { scope: 'col' } });
  const body = table.createEl('tbody');
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'full' });
  for (const week of weeks) {
    const row = body.createEl('tr');
    if (options.showWeeks) {
      const weekCell = row.createEl('th', { cls: 'ecn-month-week', attr: { scope: 'row' } });
      const start = week.days[0];
      const weekDate = dateFormat.format(calendarDate(start));
      const weekLabel = t(`Open weekly note for week ${week.number}, starting ${weekDate}`, `打开第 ${week.number} 周周记（${weekDate}开始）`);
      const weekButton = weekCell.createEl('button', { cls: 'ecn-month-week-button', text: String(week.number), attr: {
        type: 'button', 'data-week': start, 'data-ecn-focus': `week-${start}`,
      } });
      attach(weekButton, start, 'week', weekLabel);
    }
    for (const day of week.days) {
      const cell = row.createEl('td');
      const date = calendarDate(day);
      const button = cell.createEl('button', { type: 'button', cls: 'ecn-month-day', text: String(date.getDate()), attr: {
        type: 'button',
        'data-date': day, 'data-tags': '',
        'data-ecn-focus': `day-${day}`,
      } });
      button.toggleClass('is-other-month', day.slice(0, 7) !== month.slice(0, 7));
      if (day === today) button.setAttribute('aria-current', 'date');
      attach(button, day, 'day', dateFormat.format(date));
    }
  }
  selectMonthNote(panel, selected);
  return {
    panel,
    days: weeks.flatMap((week) => week.days),
    weeks: options.showWeeks ? weeks.map((week) => week.days[0]) : [],
    updateMarks(marks: Map<string, JournalMarks>) {
      for (const [key, update] of indicators) update(marks.get(key));
    },
  };
}
