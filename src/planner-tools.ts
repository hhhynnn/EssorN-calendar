import { setIcon } from 'obsidian';
import { chinese, language, t } from './labels.ts';
import { chineseMonthRange } from './month-date.ts';
import { filterText, openPlannerFilter } from './planner-filter-menu.ts';
import type { PlannerFilter } from './planner-filter.ts';
import { calendarDate, type DateKey } from './time.ts';

const monthTitle = new Intl.DateTimeFormat(language, { year: 'numeric', month: 'long' });
const dayTitle = new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric' });
export type Mode = 'week' | 'month' | 'timeline';
export const viewName = (mode: Mode) => mode === 'week' ? t('Week view', '周视图') :
  mode === 'month' ? t('Month view', '月视图') : t('All-day timeline', '全天时间线');

export class PlannerTools {
  private title: HTMLElement;
  private prev: HTMLElement;
  private next: HTMLElement;
  private today: HTMLElement;
  private filter: HTMLElement;
  private filterText: HTMLElement;
  private week: HTMLElement;
  private month: HTMLElement;
  private timeline: HTMLElement;
  private menu?: ReturnType<typeof openPlannerFilter>;
  private first!: DateKey;
  private last!: DateKey;

  constructor(parent: HTMLElement, private filters: PlannerFilter, actions: {
    switch: (mode: Mode) => void;
    step: (n: number) => void;
    filter: () => void;
    counts: (first: DateKey, last: DateKey) => Map<string, number>;
  }) {
    const tools = parent.createDiv({ cls: 'ep-tools' });
    this.title = tools.createDiv({ cls: 'ep-period' });
    const button = (el: HTMLElement, action: () => void, icon?: string, title?: string) => {
      const btn = el.createEl('button', { type: 'button' });
      if (icon) setIcon(btn, icon);
      if (title) btn.createSpan({ text: title });
      btn.addEventListener('click', action);
      return btn;
    };
    this.prev = button(tools, () => actions.step(-1), 'chevron-left');
    this.next = button(tools, () => actions.step(1), 'chevron-right');
    this.today = button(tools, () => actions.step(0), undefined, t('Today', '今天'));
    this.today.addClass('ep-today-link');
    this.filter = button(tools, () => {
      if (this.filter.getAttribute('aria-expanded') === 'true') { this.menu?.close(); return; }
      this.menu = openPlannerFilter(this.filter, filters, () => actions.counts(this.first, this.last), actions.filter);
    }, 'list-filter');
    this.filter.addClass('ep-filter');
    this.filter.setAttribute('aria-haspopup', 'dialog');
    this.filter.setAttribute('aria-expanded', 'false');
    this.filterText = this.filter.createSpan();
    setIcon(this.filter.createSpan(), 'chevron-down');
    const modes = tools.createDiv({ cls: 'ep-modes' });
    this.week = button(modes, () => actions.switch('week'), 'columns-3', viewName('week'));
    this.month = button(modes, () => actions.switch('month'), 'calendar-days', viewName('month'));
    this.timeline = button(modes, () => actions.switch('timeline'), 'chart-no-axes-gantt', viewName('timeline'));
    for (const btn of [this.week, this.month, this.timeline]) {
      btn.title = btn.textContent ?? '';
      btn.setAttribute('aria-label', btn.title);
    }
  }

  destroy() { this.menu?.close(); }

  update(mode: Mode, first: DateKey, last: DateKey, today: DateKey) {
    const month = mode === 'month';
    const week = mode === 'week';
    let title: string;
    if (week) title = chinese ? chineseMonthRange(first, last) : monthTitle.formatRange(calendarDate(first), calendarDate(last));
    else if (month) title = monthTitle.format(calendarDate(first));
    else title = dayTitle.format(calendarDate(first)) + (first === last ? '' : ' – ' + dayTitle.format(calendarDate(last)));
    if (title !== this.title.title) {
      this.title.empty();
      if ((week || month) && chinese) {
        this.title.createSpan({ text: title.slice(0, 4) });
        this.title.appendText(title.slice(4));
      } else this.title.setText(title);
      this.title.title = title;
    }
    this.prev.hidden = this.next.hidden = week;
    this.prev.title = month ? t('Previous month', '上个月') : t('Previous day', '前一天');
    this.next.title = month ? t('Next month', '下个月') : t('Next day', '后一天');
    for (const btn of [this.prev, this.next]) btn.setAttribute('aria-label', btn.title);
    this.today.hidden = week || (month && first <= today && today <= last);
    this.first = first;
    this.last = last;
    const text = filterText(this.filters);
    this.filterText.setText(text);
    this.filter.setAttribute('aria-label', t('Filter', '筛选') + ' · ' + text);
    this.filter.toggleClass('is-active', this.filters.size !== undefined || this.filters.status !== 'all');
    this.menu?.refresh();
    this.week.setAttribute('aria-pressed', String(mode === 'week'));
    this.month.setAttribute('aria-pressed', String(month));
    this.timeline.setAttribute('aria-pressed', String(mode === 'timeline'));
  }
}
