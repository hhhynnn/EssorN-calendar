import { setIcon, type App } from 'obsidian';
import { DRAG_PIXELS } from './gestures.ts';
import { chinese, language, t } from './labels.ts';
import { activeSlots, entryDone, type Entry } from './layout.ts';
import { drawSlotMark } from './task-card.ts';
import { drawLunarDate } from './month-date.ts';
import { createTodoRows, type TodoRowActions } from './month-todos.ts';
import { dailyItem, dayItems, layoutWeek, matchesStatus, monthDensity, monthRows, resizeMonthSpan, statuses, weekSegment,
  type Completion, type MonthItem, type TaskIndex } from './month-layout.ts';
import type { DaySpan } from './parallel-layout.ts';
import { daysBetween } from './recurrence.ts';
import { taskMenuBlocksPointer } from './task-menu.ts';
import { todoStamp } from './todos.ts';
import { ISO_WEEK, calendarDate, clamp, clock, dateKey, plusDays, type DateKey, type Stamp } from './time.ts';

type Edge = 'start' | 'end';
interface BarDrag { span: DaySpan; edge: Edge; top: string }

interface MonthActions extends TodoRowActions {
  create: (from: DateKey, to: DateKey) => void;
  resize: (span: DaySpan, edge: Edge, stamp: Stamp) => void;
  week: (day: DateKey) => void;
  navigate: (day: DateKey) => void;
  step: (offset: number) => void;
}

const weekday = new Intl.DateTimeFormat(language, { weekday: 'short' });
const shortDate = new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric' });
const md = (date: string) => Number(date.slice(5, 7)) + '/' + Number(date.slice(8));
export const statusNames = { all: t('All tasks', '全部任务'), pending: t('Incomplete', '未完成'), done: t('Completed', '已完成') };

function control(parent: HTMLElement, title: string, run: () => void, icon?: string) {
  const el = parent.createEl('button', { type: 'button', attr: { 'aria-label': title } });
  if (icon) { setIcon(el, icon); el.title = title; }
  else el.setText(title);
  el.addEventListener('click', event => { event.stopPropagation(); run(); });
  return el;
}

function timeText(item: MonthItem, full: boolean) {
  if (item.span) return item.span.first === item.span.last ? t('All day', '全天') : md(item.span.first) + ' – ' + md(item.span.last);
  return clock(item.start!) + (full && item.end !== undefined ? '–' + clock(item.end) : '');
}

export class PlannerMonth {
  readonly el: HTMLElement;
  rule = ISO_WEEK;
  private weekdays: HTMLElement;
  private grid: HTMLElement;
  private popup: HTMLElement;
  private tip: HTMLElement;
  private days = new Map<DateKey, HTMLElement>();
  private weeks = new Map<HTMLElement, DateKey[]>();
  private bars = new Map<HTMLElement, DaySpan>();
  private index!: TaskIndex;
  private status: Completion = 'all';
  private detail?: DateKey;
  private highlight?: Entry;
  private rows: ReturnType<typeof createTodoRows>;
  private resize: ResizeObserver;
  private pendingDetail = false;
  private tab: Completion = 'all';
  private drag?: { id: number; first: DateKey; x: number; y: number; active: boolean; bar?: BarDrag; target?: DateKey };

  constructor(app: App, parent: HTMLElement, private actions: MonthActions) {
    this.el = parent.createDiv({ cls: 'ecn-parallel em-month', attr: { tabindex: '0' } });
    this.weekdays = this.el.createDiv({ cls: 'em-weekdays' });
    this.grid = this.el.createDiv({ cls: 'em-grid' });
    this.popup = this.el.createDiv({ cls: 'em-popup', attr: { role: 'dialog', tabindex: '-1' } });
    this.rows = createTodoRows(app, this.popup, actions, () => {
      if (!this.detail || !this.pendingDetail) return;
      this.el.win.requestAnimationFrame(() => {
        if (this.detail && this.pendingDetail) this.refreshDetail();
      });
    });
    this.resize = new ResizeObserver(() => this.positionDetail());
    this.resize.observe(this.popup);
    this.tip = this.el.createDiv({ cls: 'em-tip' });
    this.popup.hidden = this.tip.hidden = this.el.hidden = true;
    this.bind();
  }

  render(index: TaskIndex, month: DateKey, filter: Completion) {
    if (this.drag) this.cancelDrag();
    this.index = index;
    this.status = filter;
    const rows = monthRows(month, this.rule);
    this.weekdays.empty();
    for (const date of rows[0]) {
      const d = calendarDate(date);
      this.weekdays.createSpan({ text: weekday.format(d) }).toggleClass('is-weekend', d.getDay() % 6 === 0);
    }
    this.grid.empty();
    this.days.clear();
    this.weeks.clear();
    this.bars.clear();
    this.fillGrid(month, rows);
    if (this.detail) this.refreshDetail();
  }

  private fillGrid(month: DateKey, rows: DateKey[][]) {
    const { grid, days } = this;
    const today = dateKey(new Date());
    const { capacity, header, pitch } = monthDensity(grid.clientHeight / rows.length);
    grid.style.setProperty('--em-cap', header + 'px');
    grid.style.setProperty('--em-pitch', pitch + 'px');
    grid.style.gridTemplateRows = 'repeat(' + rows.length + ', minmax(0, 1fr))';
    for (const dates of rows) {
      const row = grid.createDiv({ cls: 'em-row' });
      this.weeks.set(row, dates);
      const { cells, bars } = layoutWeek(this.index, dates, this.status, capacity);
      for (const { date, picks, offset, extra } of cells) {
        const day = calendarDate(date);
        const cell = row.createDiv({ cls: 'em-cell', attr: { 'data-date': date, tabindex: '0',
          'aria-label': date } });
        days.set(date, cell);
        const other = date.slice(0, 7) !== month.slice(0, 7);
        cell.toggleClass('is-out', other);
        cell.toggleClass('is-today', date === today);
        cell.toggleClass('is-weekend', day.getDay() % 6 === 0);
        this.drawDate(cell, date, day, day.getDate() === 1 || (other && date === rows[0][0]));
        const pile = cell.createDiv({ cls: 'em-entries' });
        pile.style.paddingTop = offset * pitch + 'px';
        for (const item of picks) this.drawTask(pile, item, 'em-line', date);
        if (extra) {
          const more = control(pile, '+ ' + extra + t(' more', ' 项'), () => this.showDay(date));
          more.addClass('em-more');
        }
        cell.addEventListener('click', event => {
          if (this.detail && !(event.target as HTMLElement).closest('.em-date')) this.closeDetail();
          else this.showDay(date);
        });
        cell.addEventListener('keydown', event => {
          if (event.target === cell && (event.key === 'Enter' || event.key === ' ')) {
            event.preventDefault();
            this.showDay(date);
          }
        });
      }
      for (const { span, left, right, lane } of bars) {
        const bar = this.drawBar(row, dates, span, left, right, (header + lane * pitch + 1) + 'px');
        this.bars.set(bar, span);
        if (span.first === dates[left]) this.addGrip(bar, 'start');
        if (span.last === dates[right]) this.addGrip(bar, 'end');
      }
    }
  }

  private drawDate(cell: HTMLElement, date: DateKey, day: Date, showMonth: boolean) {
    const head = cell.createDiv({ cls: 'em-date' });
    const number = head.createSpan({ cls: 'em-number' });
    if (showMonth) {
      number.createSpan({ cls: 'em-full-date', text: shortDate.format(day) });
      number.createSpan({ cls: 'em-short-date', text: md(date) });
    } else number.setText(String(day.getDate()));
    if (!chinese) return;
    const detail = drawLunarDate(date, head);
    head.title = detail;
    cell.setAttribute('aria-label', date + ' · ' + detail);
  }

  private drawBar(row: HTMLElement, dates: DateKey[], span: DaySpan, left: number, right: number, top: string) {
    const bar = this.drawTask(row, { span, entry: span.entry }, 'em-bar', dates[left]);
    const before = span.first < dates[0], after = span.last > dates[6];
    bar.style.left = 'calc(' + left * 100 / 7 + '% + ' + (before ? 0 : 5) + 'px)';
    bar.style.right = 'calc(' + (6 - right) * 100 / 7 + '% + ' + (after ? 0 : 5) + 'px)';
    bar.style.top = top;
    if (!this.drag) {
      const count = right - left + 1;
      let first = count + 1;
      for (const slot of activeSlots(span.entry)) {
        const column = dates.indexOf(slot.date);
        if (column < left || column > right) continue;
        const mark = drawSlotMark(bar, slot, () => void this.actions.complete({ ...span.entry, slot }));
        const edge = column - left + 1;
        const inset = after && edge === count ? 24 : 14;
        mark.style.left = 'calc(' + edge / count * 100 + '% - ' + inset + 'px)';
        if (edge < first) {
          first = edge;
          bar.style.setProperty('--ecn-slot-title', 'calc(' + edge / count * 100 + '% - ' + (inset + 30) + 'px)');
        }
      }
    }
    if (before) {
      bar.addClass('is-before');
      const arrow = bar.createSpan();
      setIcon(arrow, 'chevron-left');
      bar.prepend(arrow);
    }
    if (after) {
      bar.addClass('is-after');
      setIcon(bar.createSpan(), 'chevron-right');
    }
    return bar;
  }

  private addGrip(bar: HTMLElement, edge: Edge) {
    const grip = bar.createSpan({ cls: 'em-grip', attr: { 'data-edge': edge, 'aria-hidden': 'true' } });
    grip.title = edge === 'start' ? t('Drag to change start date', '拖动调整开始日期') : t('Drag to change end date', '拖动调整结束日期');
  }

  private previewBar(source: BarDrag, first: DateKey, last: DateKey) {
    this.grid.querySelectorAll('.em-preview').forEach(el => el.remove());
    const span = { entry: source.span.entry, first, last };
    // Leave the surrounding tasks in place until the gesture is committed.
    const tops = new Map<HTMLElement, string>();
    for (const [bar, original] of this.bars) {
      if (original !== source.span) continue;
      bar.addClass('is-resizing');
      tops.set(bar.parentElement!, bar.style.top);
    }
    for (const [row, dates] of this.weeks) {
      if (first > dates[6] || last < dates[0]) continue;
      const { left, right } = weekSegment(span, dates);
      const bar = this.drawBar(row, dates, span, left, right, tops.get(row) ?? source.top);
      bar.addClass('em-preview');
      bar.inert = true;
    }
  }

  private drawTask(parent: HTMLElement, item: MonthItem, cls: string, date: DateKey) {
    const { entry } = item;
    const done = entryDone(entry);
    const row = parent.createDiv({ cls: 'em-task ' + cls });
    row.toggleClass('is-done', done);
    const title = this.actions.title(entry, row);
    row.title = title + ' · ' + timeText(item, true);
    const check = control(row, (done ? t('Undo completion', '取消完成') : t('Complete', '完成')) + ' ' + title,
      () => { this.closeDetail(); void this.actions.complete(entry); });
    check.empty();
    check.addClass('em-check');
    check.setAttribute('aria-pressed', String(done));
    if (done) setIcon(check, 'check');
    row.createSpan({ cls: 'em-name', text: title });
    if (cls !== 'em-bar') row.createEl('time', { text: timeText(item, false) });
    row.addEventListener('click', event => {
      event.stopPropagation();
      this.showDay(this.dateAt(event) ?? date, entry);
    });
    row.addEventListener('contextmenu', event => {
      event.preventDefault();
      event.stopPropagation();
      this.actions.menu(entry, event);
    });
    return row;
  }

  closeDetail() {
    if (!this.detail) return;
    this.days.get(this.detail)?.removeClass('is-selected');
    this.detail = undefined;
    this.highlight = undefined;
    this.pendingDetail = false;
    this.rows.flushDrafts();
    if (this.popup.contains(this.el.doc.activeElement)) this.el.focus({ preventScroll: true });
    this.rows.dispose();
    this.popup.hidden = true;
    this.popup.empty();
  }

  outside(target: Node) {
    // The grid click decides whether to dismiss, switch to another day, or start a drag.
    if (this.detail && !this.popup.contains(target) && !this.grid.contains(target)) this.closeDetail();
  }

  escape(event: KeyboardEvent) {
    const doc = this.el.doc;
    if ((!this.detail && !this.drag) || !this.el.isShown() || event.isComposing || event.repeat || event.defaultPrevented ||
        taskMenuBlocksPointer(doc)) return;
    // Obsidian can leave focus on the document after a checkbox or title is saved.
    const target = event.target as Node;
    if (target !== doc && target !== doc.body && !this.el.contains(target)) return;
    const picker = this.popup.querySelector<HTMLElement>('.ecn-todo-calendar:popover-open');
    if (picker?.querySelector('.ecn-picker-wheel:not([hidden]), .ecn-picker-scroll.is-selecting')) return;
    if (!picker && target.nodeName === 'TEXTAREA') return;
    event.preventDefault();
    event.stopPropagation();
    if (picker) picker.hidePopover();
    else this.reset();
  }

  dispose() {
    this.reset();
    this.resize.disconnect();
  }

  reset() {
    this.cancelDrag();
    this.closeDetail();
  }

  private isHighlighted(entry: Entry) {
    return entry.path === this.highlight?.path && entry.task.line === this.highlight.task.line;
  }

  private showDay(day: DateKey, focus?: Entry) {
    const same = day === this.detail && (!focus || this.isHighlighted(focus));
    this.closeDetail();
    if (same) return;
    this.detail = day;
    this.highlight = focus;
    this.tab = this.status;
    this.actions.navigate(day);
    this.drawDetail();
    this.popup.focus({ preventScroll: true });
  }

  private stepDay(amount: number) {
    const day = plusDays(this.detail!, amount);
    this.days.get(this.detail!)?.removeClass('is-selected');
    this.detail = day;
    this.highlight = undefined;
    this.actions.navigate(day);
    this.drawDetail();
  }

  private refreshDetail() {
    // The store publishes a refresh before the edit promise settles. Keep the live draft mounted.
    this.pendingDetail = !!this.popup.querySelector('.is-editing');
    if (this.pendingDetail) this.positionDetail();
    else this.drawDetail(true);
  }

  private drawItem(list: HTMLElement, item: MonthItem) {
    const { entry } = item;
    const row = this.rows.createRow(list, this.detail!, { entry, date: todoStamp(entry.task)?.date }, timeText(item, true));
    row.addClass('em-item');
    return row;
  }

  private drawDetail(keepScroll = false) {
    this.pendingDetail = false;
    const date = this.detail!;
    const cell = this.days.get(date);
    if (!cell) { this.closeDetail(); return; }
    cell.addClass('is-selected');
    const popup = this.popup;
    const restoreFocus = popup.contains(this.el.doc.activeElement);
    const top = keepScroll ? popup.querySelector('.em-list')?.scrollTop : 0;
    this.rows.flushDrafts();
    this.rows.dispose();
    popup.empty();
    const all = dayItems(this.index, date).map(item => dailyItem(item, date));
    const done = all.filter(item => entryDone(item.entry)).length;
    const header = popup.createDiv({ cls: 'em-heading' });
    const name = shortDate.format(calendarDate(date));
    popup.setAttribute('aria-label', name);
    header.createEl('strong', { text: name });
    header.createSpan({ text: weekday.format(calendarDate(date)) });
    control(header, t('Previous day', '前一天'), () => this.stepDay(-1), 'chevron-left');
    control(header, t('Next day', '后一天'), () => this.stepDay(1), 'chevron-right');
    const close = control(header, t('Close', '关闭'), () => this.closeDetail(), 'x');
    close.addClass('em-close');
    close.prepend(close.createSpan({ text: 'Esc', attr: { 'aria-hidden': 'true' } }));
    close.title = t('Close (Esc)', '关闭（Esc）');
    close.setAttribute('aria-keyshortcuts', 'Escape');
    const tabs = popup.createDiv({ cls: 'em-tabs' });
    for (const status of statuses) {
      const label = status === 'all' ? t('All', '全部') : statusNames[status];
      const count = status === 'all' ? all.length : status === 'done' ? done : all.length - done;
      const tab = control(tabs, label + ' ' + count, () => { this.tab = status; this.drawDetail(); });
      tab.setAttribute('aria-pressed', String(this.tab === status));
    }
    const list = popup.createDiv({ cls: 'em-list' });
    const grouped = [t('All day', '全天'), t('Morning', '上午'), t('Afternoon', '下午'), t('Evening', '晚上'), statusNames.done];
    const groups: MonthItem[][] = grouped.map(() => []);
    for (const item of all) {
      if (!matchesStatus(item.entry, this.tab)) continue;
      const finished = this.tab === 'all' && done < all.length && entryDone(item.entry);
      groups[finished ? 4 : item.start === undefined ? 0 : item.start < 720 ? 1 : item.start < 1080 ? 2 : 3].push(item);
    }
    let target: HTMLElement | undefined;
    for (const [i, items] of groups.entries()) {
      if (!items.length) continue;
      const group = list.createDiv({ cls: 'em-group' });
      setIcon(group.createSpan(), ['sun', 'sunrise', 'sun', 'moon', 'check'][i]);
      group.createSpan({ text: grouped[i] + ' ' + items.length });
      for (const item of items) {
        const row = this.drawItem(list, item);
        if (this.isHighlighted(item.entry)) { target = row; row.addClass('is-active'); }
      }
    }
    if (!list.childElementCount) list.createDiv({ cls: 'em-empty', text: t('No matching tasks', '暂无符合条件的任务') });
    const bottom = popup.createDiv({ cls: 'em-bottom' });
    const add = control(bottom, t('New all-day task', '新建全天任务'), () => this.actions.create(date, date));
    const plus = add.createSpan();
    setIcon(plus, 'plus');
    add.prepend(plus);
    const jump = control(bottom, t('View week', '查看所在周'), () => this.actions.week(date));
    setIcon(jump.createSpan(), 'chevron-right');
    popup.hidden = false;
    this.positionDetail();
    list.scrollTop = !keepScroll && target ? target.offsetTop - (list.clientHeight - target.offsetHeight) / 2 : top ?? 0;
    if (restoreFocus) popup.focus({ preventScroll: true });
  }

  private positionDetail() {
    if (!this.detail) return;
    const cell = this.days.get(this.detail);
    if (!cell) return;
    const popup = this.popup;
    const anchor = cell.getBoundingClientRect(), box = this.el.getBoundingClientRect();
    const x = anchor.right + popup.offsetWidth + 12 < box.right ? anchor.right - box.left + 6
      : anchor.left - box.left - popup.offsetWidth - 8;
    popup.style.left = clamp(x, 4, this.el.clientWidth - popup.offsetWidth - 4) + 'px';
    popup.style.top = clamp(anchor.top - box.top - 45, 4, this.el.clientHeight - popup.offsetHeight - 4) + 'px';
  }

  private dateAt(event: MouseEvent) {
    const box = this.grid.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX >= box.right || event.clientY < box.top || event.clientY >= box.bottom) return;
    const column = Math.floor(7 * (event.clientX - box.left) / box.width);
    const row = Math.floor(this.days.size / 7 * (event.clientY - box.top) / box.height);
    return Array.from(this.days.keys())[row * 7 + column];
  }

  cancelDrag() {
    const drag = this.drag;
    if (!drag) return;
    this.drag = undefined;
    if (this.grid.hasPointerCapture(drag.id)) this.grid.releasePointerCapture(drag.id);
    if (drag.bar) {
      this.grid.removeClass('is-resizing');
      this.grid.querySelectorAll('.em-preview').forEach(el => el.remove());
      for (const bar of this.bars.keys()) bar.removeClass('is-resizing');
    }
    this.tip.hidden = true;
    for (const el of this.days.values()) el.removeClass('is-picking');
  }

  private bind() {
    const grid = this.grid;
    let suppressClick = false;
    grid.addEventListener('click', event => {
      if (suppressClick && event.detail) { event.preventDefault(); event.stopImmediatePropagation(); }
    }, true);
    grid.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !event.isPrimary || this.drag) return;
      const target = event.target as HTMLElement;
      suppressClick = taskMenuBlocksPointer(grid.doc, event);
      if (suppressClick || target.closest('button')) return;
      const grip = target.closest<HTMLElement>('.em-grip');
      const bar = target.closest<HTMLElement>('.em-bar');
      // A near miss on a grip must not start a new all-day selection.
      if (bar && !grip) return;
      const day = this.dateAt(event);
      if (!day) return;
      this.el.focus({ preventScroll: true });
      this.drag = { id: event.pointerId, first: day, x: event.clientX, y: event.clientY, active: false };
      const span = bar && this.bars.get(bar);
      if (grip && bar && span) {
        event.preventDefault();
        suppressClick = true;
        this.drag.bar = { span, edge: grip.dataset.edge as Edge, top: bar.style.top };
        grid.setPointerCapture(event.pointerId);
      }
    });
    grid.addEventListener('pointermove', event => {
      const drag = this.drag;
      if (!drag || drag.id !== event.pointerId) return;
      const date = this.dateAt(event);
      if (!date) { this.tip.hidden = true; return; }
      if (!drag.active && !drag.bar && date === drag.first) return;
      if (!drag.active) {
        if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < DRAG_PIXELS) return;
        if (drag.bar) grid.addClass('is-resizing');
        else grid.setPointerCapture(drag.id);
        drag.active = suppressClick = true;
        this.closeDetail();
      }
      if (drag.target !== date) {
        drag.target = date;
        let [start, end] = [drag.first, date].sort();
        if (drag.bar) {
          const next = resizeMonthSpan(drag.bar.span, drag.bar.edge, date);
          start = next.first;
          end = next.last;
          this.previewBar(drag.bar, start, end);
        }
        for (const [day, el] of this.days) el.toggleClass('is-picking', day >= start && day <= end);
        const n = daysBetween(start, end) + 1;
        this.tip.setText(md(start) + ' – ' + md(end) + ' · ' + t(n + ' days', '全天 ' + n + ' 天'));
      }
      this.tip.hidden = false;
      const rect = this.el.getBoundingClientRect();
      this.tip.style.left = clamp(event.clientX - rect.left + 8, 0, this.el.clientWidth - this.tip.offsetWidth) + 'px';
      this.tip.style.top = clamp(event.clientY - rect.top + 12, 0, this.el.clientHeight - this.tip.offsetHeight) + 'px';
    });
    grid.addEventListener('pointerup', event => {
      const drag = this.drag;
      if (!drag || event.pointerId !== drag.id) return;
      const end = this.dateAt(event);
      this.cancelDrag();
      if (!drag.active || !end) return;
      if (!drag.bar) return this.actions.create(drag.first, end);
      const { span, edge } = drag.bar;
      const next = resizeMonthSpan(span, edge, end);
      if (next.first !== span.first || next.last !== span.last) this.actions.resize(span, edge, next.stamp);
    });
    grid.addEventListener('pointerleave', event => {
      if (this.drag?.id === event.pointerId && !grid.hasPointerCapture(event.pointerId)) this.cancelDrag();
    });
    grid.addEventListener('pointercancel', event => { if (this.drag?.id === event.pointerId) this.cancelDrag(); });
    grid.addEventListener('lostpointercapture', event => {
      if (event.target === grid && this.drag?.id === event.pointerId) this.cancelDrag();
    });
  }

  arrow(event: KeyboardEvent) {
    const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    if (!step || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey ||
        event.metaKey || event.shiftKey || this.drag || taskMenuBlocksPointer(this.el.doc)) return;
    const target = event.target as HTMLElement;
    if (target.isContentEditable || target.closest('input, textarea, select, .ecn-date-popover') ||
        this.popup.querySelector('.ecn-todo-calendar')) return;
    event.preventDefault();
    if (this.detail) this.stepDay(step);
    else this.actions.step(step);
  }
}
