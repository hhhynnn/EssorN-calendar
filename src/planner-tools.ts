import { setIcon } from 'obsidian';
import { chinese, language, t } from './labels.ts';
import { chineseMonthRange } from './month-date.ts';
import { statuses, type Completion } from './month-layout.ts';
import { statusNames } from './planner-month.ts';
import { paletteFor, type TimelineLabel } from './settings.ts';
import { openTaskMenu } from './task-menu.ts';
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
  private close?: () => void;
  status: Completion = 'all';
  category = '';

  constructor(parent: HTMLElement, actions: {
    switch: (mode: Mode) => void;
    step: (n: number) => void;
    filter: () => void;
    labels: () => TimelineLabel[];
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
      if (this.filter.getAttribute('aria-expanded') === 'true') { this.close?.(); return; }
      const labels = actions.labels();
      const categories = ['', ...labels.map(label => label.name), '#'];
      const colors = new Map(labels.map(label => [label.name, paletteFor(label)?.light.stripe ?? label.color]));
      this.close = openTaskMenu(parent.doc, this.filter, [
        statuses.map(status => ({ title: statusNames[status], checked: this.status === status, icon: this.status === status ? 'check' : undefined,
          run: () => { this.status = status; actions.filter(); } })),
        categories.map(category => ({ title: this.categoryName(category), checked: this.category === category, icon: this.category === category ? 'check' : undefined,
          color: colors.get(category),
          run: () => { this.category = category; actions.filter(); } })),
      ], { title: t('Filter tasks', '筛选任务'), headings: [t('Task status', '任务状态'), t('Category', '分类')] });
    }, 'list-filter');
    this.filter.addClass('ep-filter');
    this.filter.setAttribute('aria-haspopup', 'menu');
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

  private categoryName(name: string) {
    return name === '#' ? t('Uncategorized', '未分类') : name || t('All categories', '所有分类');
  }

  destroy() { this.close?.(); }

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
    const name = this.category ? this.categoryName(this.category) : '';
    const text = name && this.status === 'all' ? name : (name ? name + ' · ' : '') + statusNames[this.status];
    this.filterText.setText(text);
    this.filter.setAttribute('aria-label', t('Filter', '筛选') + ' · ' + text);
    this.filter.toggleClass('is-active', !!name || this.status !== 'all');
    this.week.setAttribute('aria-pressed', String(mode === 'week'));
    this.month.setAttribute('aria-pressed', String(month));
    this.timeline.setAttribute('aria-pressed', String(mode === 'timeline'));
  }
}
