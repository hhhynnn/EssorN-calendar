import { taskDates } from './arrange-tasks.ts';
import type { ArrangePanel } from './arrange-panel.ts';
import { captureMotion, isReplayTarget } from './schedule-motion.ts';
import { setIcon, type App } from 'obsidian';
import { DRAG_PIXELS } from './gestures.ts';
import { chinese, language, t } from './labels.ts';
import { activeSlots, countedEntries, entryDone, onDay, type Entry } from './layout.ts';
import { documentCount } from './task-document-ui.ts';
import { drawChildProgress, drawSlotMark } from './task-card.ts';
import { drawLunarDate } from './month-date.ts';
import { createTodoRows, type TodoRowActions } from './month-todos.ts';
import { dailyItem, dayItems, layoutWeek, matchesStatus, monthDensity, monthRows, statuses, weekSegment,
  type Completion, type MonthItem, type TaskIndex } from './month-layout.ts';
import type { DaySpan } from './parallel-layout.ts';
import { daysBetween } from './recurrence.ts';
import { planSpanResize, type SpanEdge, type SpanResize } from './span-resize.ts';
import { taskMenuBlocksPointer } from './task-menu.ts';
import { todoStamp } from './todos.ts';
import { ISO_WEEK, calendarDate, clamp, clock, dateKey, plusDays, type DateKey } from './time.ts';

interface BarDrag { span: DaySpan; edge: SpanEdge | 'move'; top: string; source: HTMLElement }

interface MonthActions extends TodoRowActions {
  move: (entry: Entry, delta: number) => void;
  panel?: ArrangePanel;
  openEditor: NonNullable<TodoRowActions['openEditor']>;
  create: (from: DateKey, to: DateKey) => void;
  resize: (entry: Entry, next: SpanResize) => void;
  week: (day: DateKey) => void;
  navigate: (day: DateKey) => void;
  step: (offset: number) => void;
}

const weekday = new Intl.DateTimeFormat(language, { weekday: 'short' });
const monthItems = new WeakMap<HTMLElement, MonthItem>();
const shortDate = new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric' });
const md = (date: string) => Number(date.slice(5, 7)) + '/' + Number(date.slice(8));

function positionBar(bar: HTMLElement, left: number, right: number, top: string) {
  bar.style.left = 'calc(' + left * 100 / 7 + '% + var(--em-start-gap))';
  bar.style.right = 'calc(' + (6 - right) * 100 / 7 + '% + var(--em-end-gap))';
  bar.style.top = top;
}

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
  get dragging() { return !!this.drag; }
  containsDate(date: DateKey) { return this.days.has(date); }
  rule = ISO_WEEK;
  private weekdays: HTMLElement;
  private grid: HTMLElement;
  private popup: HTMLElement;
  private tip: HTMLElement;
  private month?: DateKey;
  private reserved?: DateKey;
  private days = new Map<DateKey, HTMLElement>();
  private weeks = new Map<HTMLElement, DateKey[]>();
  private bars = new Map<HTMLElement, DaySpan>();
  private index!: TaskIndex;
  private status: Completion = 'all';
  private detail?: DateKey;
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
    this.actions.tooltip.clear();
    if (this.drag) this.cancelDrag();
    this.month = month;
    this.index = index;
    this.status = filter;
    const finish = captureMotion(this.grid);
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
    finish();
    if (this.detail) this.refreshDetail();
  }

  reserve(date?: DateKey) {
    if (this.reserved === date || !this.month) return;
    this.reserved = date;
    if (!date && !this.actions.panel?.busy) return;
    this.render(this.index,this.month,this.status);
  }

  private fillGrid(month: DateKey, rows: DateKey[][]) {
    const { grid, days } = this;
    const today = dateKey(new Date());
    const { capacity, header, pitch } = monthDensity(grid.clientHeight / rows.length);
    grid.style.setProperty('--em-cap', header + 'px');
    grid.style.setProperty('--em-pitch', pitch + 'px');
    grid.style.gridTemplateRows = 'repeat(' + rows.length + ', minmax(0, 1fr))';
    const rank = (entry: Entry) => isReplayTarget(grid.doc, entry) ? Number.MAX_SAFE_INTEGER :
      this.actions.panel?.open ? this.actions.panel.history.rank(entry) : 0;
    for (const dates of rows) {
      const row = grid.createDiv({ cls: 'em-row' });
      this.weeks.set(row, dates);
      const { cells, bars } = layoutWeek(this.index, dates, this.status, capacity, rank, this.reserved);
      for (const { date, picks, offset, extra } of cells) {
        const day = calendarDate(date);
        const cell = row.createDiv({ cls: 'em-cell', attr: { 'data-date': date } });
        days.set(date, cell);
        const other = date.slice(0, 7) !== month.slice(0, 7);
        cell.toggleClass('is-out', other);
        cell.toggleClass('is-today', date === today);
        cell.toggleClass('is-weekend', day.getDay() % 6 === 0);
        this.drawDate(cell, date, day, day.getDate() === 1 || (other && date === rows[0][0]));
        const pile = cell.createDiv({ cls: 'em-entries' });
        pile.style.paddingTop = offset * pitch + 'px';
        for (const item of picks) this.drawTask(pile, item, 'em-line');
        if (extra) {
          const more = control(pile, '+ ' + extra + t(' more', ' 项'), () => this.showDay(date));
          more.addClass('em-more');
          more.dataset.flowKey = 'more-' + date;
          if (offset + picks.length >= capacity) { cell.appendChild(more); cell.addClass('ea-has-more'); more.addClass('ea-cap-more'); }
        }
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
    const head = cell.createDiv({ cls: 'em-date', attr: { role: 'button', tabindex: '0', 'aria-label': date } });
    head.dataset.flowKey = 'day-' + date;
    head.addEventListener('click', () => this.showDay(date));
    head.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      if (!event.repeat) this.showDay(date);
    });
    const number = head.createSpan({ cls: 'em-number' });
    if (showMonth) {
      number.createSpan({ cls: 'em-full-date', text: shortDate.format(day) });
      number.createSpan({ cls: 'em-short-date', text: md(date) });
    } else number.setText(String(day.getDate()));
    if (!chinese) return;
    const detail = drawLunarDate(date, head);
    head.title = detail;
    head.setAttribute('aria-label', date + ' · ' + detail);
  }

  private drawBar(row: HTMLElement, dates: DateKey[], span: DaySpan, left: number, right: number, top: string) {
    const bar = this.drawTask(row, { span, entry: span.entry }, 'em-bar');
    const before = span.first < dates[0], after = span.last > dates[6];
    positionBar(bar, left, right, top);
    if (!this.drag) {
      let first = Infinity;
      for (const slot of activeSlots(span.entry)) {
        const column = dates.indexOf(slot.date);
        if (column < left || column > right) continue;
        const mark = drawSlotMark(bar, slot, () => void this.actions.complete({ ...span.entry, slot }));
        const edge = column - left + 1;
        mark.style.setProperty('--em-slot-day', String(edge));
        if (column === right) bar.addClass('has-end-slot');
        first = Math.min(first, edge);
      }
      if (Number.isFinite(first)) bar.style.setProperty('--em-first-slot', String(first));
    }
    if (before) {
      bar.addClass('is-before');
      const arrow = bar.createSpan();
      setIcon(arrow, 'chevron-left');
      bar.prepend(arrow);
    }
    if (after) {
      bar.addClass('is-after');
      setIcon(bar.createSpan({cls: 'em-next'}), 'chevron-right');
    }
    return bar;
  }

  private addGrip(bar: HTMLElement, edge: SpanEdge) {
    bar.createSpan({ cls: 'em-grip', attr: { 'data-edge': edge, 'aria-hidden': 'true' } });
  }

  private previewBar(source: BarDrag, first: DateKey, last: DateKey, resize?: SpanResize) {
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
      const top = tops.get(row) ?? source.top;
      const overflow = resize?.overflow;
      if (overflow && overflow.first <= dates[6] && overflow.last >= dates[0]) {
        const { left, right } = weekSegment(overflow, dates);
        const stripe = row.createDiv({ cls: 'em-preview em-resize-overflow' });
        positionBar(stripe, left, right, top);
        // Across a week break, show the total only on the segment nearest the grip.
        const anchor = source.edge === 'start' ? overflow.last : overflow.first;
        if (dates.includes(anchor)) {
          const count = resize.hits.length;
          const text = t(count + (count === 1 ? ' subtask outside' : ' subtasks outside'), count + ' 项子任务超出范围');
          stripe.setAttribute('role', 'status');
          stripe.createSpan({cls: 'em-overflow-full', text});
          stripe.createSpan({cls: 'em-overflow-short', text: t(count + ' outside', '超出 ' + count + ' 项')});
        }
      }
      if (first > dates[6] || last < dates[0]) continue;
      const { left, right } = weekSegment(span, dates);
      const bar = this.drawBar(row, dates, span, left, right, top);
      bar.addClass('em-preview');
      bar.toggleClass('is-conflict', !!overflow);
      bar.inert = true;
    }
  }

  private drawTask(parent: HTMLElement, item: MonthItem, cls: 'em-line' | 'em-bar') {
    const { entry } = item;
    const done = entryDone(entry);
    const row = parent.createDiv({ cls: 'em-task ' + cls });
    row.toggleClass('is-done', done);
    if (!this.drag) {
      monthItems.set(row, item);
      this.actions.panel?.decorate(row,entry);
    }
    const title = this.actions.title(entry, row);
    if (!this.drag) this.actions.tooltip?.bind(row, entry, title, '.em-grip, .ecn-slot-mark');
    const check = control(row, (done ? t('Undo completion', '取消完成') : t('Complete', '完成')) + ' ' + title,
      () => { this.closeDetail(); void this.actions.complete(entry); });
    check.empty();
    check.addClass('em-check');
    check.setAttribute('aria-pressed', String(done));
    if (done) setIcon(check, 'check');
    row.createSpan({ cls: 'em-name', text: title });
    documentCount(row, entry.task);
    const edit = () => {
      this.closeDetail();
      this.actions.openEditor(entry, row);
    };
    if (!entry.slot) drawChildProgress(row, entry.task, edit);
    if (cls === 'em-line') row.createEl('time', { text: timeText(item, false) });
    row.addEventListener('click', event => {
      event.stopPropagation();
      edit();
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

  private showDay(day: DateKey) {
    const same = day === this.detail;
    this.closeDetail();
    if (same) return;
    this.detail = day;
    this.tab = this.status;
    this.actions.navigate(day);
    this.drawDetail();
    this.popup.focus({ preventScroll: true });
  }

  private stepDay(amount: number) {
    const day = plusDays(this.detail!, amount);
    this.days.get(this.detail!)?.removeClass('is-selected');
    this.detail = day;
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
  }

  private drawDetail(keepScroll = false) {
    this.pendingDetail = false;
    const date = this.detail!;
    const cell = this.days.get(date);
    if (!cell) { this.closeDetail(); return; }
    cell.addClass('is-selected');
    const popup = this.popup;
    const finish = captureMotion(popup,popup.hidden);
    const restoreFocus = popup.contains(this.el.doc.activeElement);
    const top = keepScroll ? popup.querySelector('.em-list')?.scrollTop : 0;
    this.rows.flushDrafts();
    this.rows.dispose();
    popup.empty();
    const items = dayItems(this.index, date);
    const counted = new Set(countedEntries(items.map(item => item.entry), date));
    const all = items.filter(item => counted.has(item.entry))
      .map(item => dailyItem(item, date));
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
    for (const [i, items] of groups.entries()) {
      if (!items.length) continue;
      const group = list.createDiv({ cls: 'em-group' });
      setIcon(group.createSpan(), ['sun', 'sunrise', 'sun', 'moon', 'check'][i]);
      group.createSpan({ text: grouped[i] + ' ' + items.length });
      for (const item of items) this.drawItem(list, item);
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
    list.scrollTop = top ?? 0;
    finish();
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
    this.actions.panel?.clearParent();
    if (this.grid.hasPointerCapture(drag.id)) this.grid.releasePointerCapture(drag.id);
    if (drag.bar) {
      this.grid.removeClass('is-resizing', 'is-moving');
      drag.bar.source.removeClass('is-resizing');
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
      else if (this.detail && !(event.target as Element).closest('.em-date, .em-task, button')) this.closeDetail();
    }, true);
    grid.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !event.isPrimary || this.drag) return;
      const target = event.target as HTMLElement;
      suppressClick = taskMenuBlocksPointer(grid.doc, event);
      if (suppressClick || target.closest('button')) return;
      const grip = target.closest<HTMLElement>('.em-grip');
      const bar = target.closest<HTMLElement>('.em-task');
      const item = bar && monthItems.get(bar);
      if (bar && (!item || target.closest('.ecn-child-progress,.ecn-slot-mark,.ea-revert'))) return;
      const day = this.dateAt(event);
      if (!day) return;
      // Wait for a click or drag before flushing any active inline edit.
      if (!target.closest('.em-date')) event.preventDefault();
      this.drag = { id: event.pointerId, first: day, x: event.clientX, y: event.clientY, active: false };
      if (bar && item) {
        const span = item.span ?? { entry: item.entry, ...taskDates(item.entry.task)! };
        this.drag.bar = { span, source: bar, edge: grip ? grip.dataset.edge as SpanEdge : 'move',
          top: bar.style.top || 'calc(var(--em-cap) + 1px)' };
        if (grip) {
          this.actions.tooltip.clear();
          suppressClick = true;
          grid.setPointerCapture(event.pointerId);
        }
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
        if (drag.bar?.edge === 'move') {
          grid.addClass('is-moving');
          drag.bar.source.addClass('is-resizing');
          grid.setPointerCapture(drag.id);
        } else if (drag.bar) grid.addClass('is-resizing');
        else grid.setPointerCapture(drag.id);
        drag.active = suppressClick = true;
        this.el.focus({ preventScroll: true });
        this.closeDetail();
      }
      if (drag.target !== date) {
        drag.target = date;
        let [start, end] = [drag.first, date].sort();
        let resize: SpanResize | undefined;
        if (drag.bar) {
          const {span, edge} = drag.bar;
          if (edge === 'move') {
            const delta = daysBetween(drag.first, date);
            start = plusDays(span.first, delta);
            end = plusDays(span.last, delta);
          } else {
            resize = planSpanResize(span, edge, date);
            start = resize.first;
            end = resize.last;
          }
          this.previewBar(drag.bar, start, end, resize);
        }
        for (const [day, el] of this.days) el.toggleClass('is-picking', day >= start && day <= end);
        const hint = drag.bar && this.actions.panel?.highlight(drag.bar.span.entry,start,end);
        if (resize) return;
        const n = daysBetween(start, end) + 1;
        const segment = drag.bar?.edge === 'move' && onDay(drag.bar.span.entry, drag.first);
        const duration = segment ? clock(segment.start) + '–' + clock(segment.end) : t(n + ' days', '全天 ' + n + ' 天');
        this.tip.setText((start === end ? md(start) : md(start) + ' – ' + md(end)) + ' · ' + duration + (hint ? ' · '+hint : ''));
      }
      if (drag.bar && drag.bar.edge !== 'move') return;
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
      if (edge === 'move') {
        const delta = daysBetween(drag.first, end);
        if (delta) this.actions.move(span.entry, delta);
        return;
      }
      const next = planSpanResize(span, edge, end);
      if (next.changed && !next.hits.length) this.actions.resize(span.entry, next);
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
