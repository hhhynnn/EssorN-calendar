import { Modal, Scope, setIcon } from 'obsidian';
import type { App } from 'obsidian';
import { hasSchedule } from './subtasks.ts';
import { language, t } from './labels.ts';
import { clickDate, dragDates, type DateSelection } from './date-selection.ts';
import { daysBetween } from './recurrence.ts';
import { initialPickerTime, opensOnTimeline, pickerEnd, pickerEndsNextDay } from './time-selection.ts';
import { DAY_MINUTES, calendarDate, calendarWeeks, clamp, clock, dateKey, parseStamp, plusDays, shiftMonth } from './time.ts';
import type { Entry } from './layout.ts';
import type { DaySlot } from './slots.ts';
import { timeFields, type ScheduleSource } from './time-range-picker.ts';
import { dateSpan, timedSchedule, withoutTaskTime, type TodoSchedule } from './todos.ts';
import type { DateKey, Range, Stamp } from './time.ts';

function relativeDays() {
  return [t('Today', '今天'), t('Tomorrow', '明天'), t('In 2 days', '后天')];
}

export function parseDateInput(text: string, today: DateKey, previous: Stamp | null): Stamp | null {
  const input = text.trim();
  const iso = parseStamp(input);
  if (iso?.minute != null) return iso;
  const time = /\s+(\d{1,2}):(\d{1,2})$/.exec(input);
  const day = time ? input.slice(0, time.index).trim() : input;
  const relative = relativeDays().findIndex((label) => label.toLowerCase() === day.toLowerCase());
  const numeric = /^(?:(\d{4})[-/.])?(\d{1,2})[-/.](\d{1,2})$/.exec(day);
  const pad = (number: string) => number.padStart(2, '0');
  const date = relative >= 0 ? plusDays(today, relative) : numeric
    ? (numeric[1] ?? today.slice(0, 4)) + '-' + pad(numeric[2]) + '-' + pad(numeric[3])
    : '';
  return date ? parseStamp(date + (time ? ' ' + pad(time[1]) + ':' + pad(time[2])
    : previous?.minute != null ? ' ' + clock(previous.minute) : '')) : null;
}


function dateIcon(parent: HTMLElement, icon: string, label: string, cls: string, callback: () => void) {
  const button = parent.createEl('button', { cls: 'ecn-date-icon ' + cls, attr: { type: 'button', 'aria-label': label } });
  setIcon(button, icon);
  button.addEventListener('click', callback);
  return button;
}

interface CalendarDrag {
  select: (range: DateSelection) => void;
  selection?: () => DateSelection | undefined;
  preview?: (range: DateSelection | undefined) => void;
}

export function renderDateCalendar(body: HTMLElement, selected: DateKey | undefined, pick: (day: DateKey) => void,
  span?: CalendarDrag, marks?: { active: (day: DateKey) => boolean; after?: DateKey }) {
  const today = dateKey(new Date());
  let month = shiftMonth(selected ?? today, 0);
  const calendar = body.createDiv({ cls: 'ecn-date-calendar' });
  const heading = calendar.createDiv({ cls: 'ecn-date-heading' });
  const monthTitle = heading.createSpan({ cls: 'ecn-date-month', attr: { 'aria-live': 'polite' } });
  const move = (amount: number, icon: string, label: string, before = false) => {
    const button = dateIcon(heading, icon, label, 'ecn-date-nav', () => { month = shiftMonth(month, amount); fillCalendar(); });
    if (before) heading.insertBefore(button, monthTitle);
  };
  move(-12, 'chevrons-left', t('Previous year', '上一年'), true);
  move(-1, 'chevron-left', t('Previous month', '上个月'), true);
  move(1, 'chevron-right', t('Next month', '下个月'));
  move(12, 'chevrons-right', t('Next year', '下一年'));

  const weekdays = calendar.createDiv({ cls: 'ecn-date-weekdays' });
  const weekday = new Intl.DateTimeFormat(language, { weekday: 'short' });
  for (const day of calendarWeeks(month)[0].days) {
    weekdays.createSpan({ text: weekday.format(calendarDate(day)).replace(/^周/u, '') });
  }
  const days = calendar.createDiv({ cls: 'ecn-date-days' });
  const highlight = (range?: DateSelection) => {
    const first = range?.first, last = range?.last;
    for (const cell of days.querySelectorAll<HTMLButtonElement>('button[data-date]')) {
      const date = cell.dataset.date!;
      cell.toggleClass('is-between', !!range && range.first < date && date < range.last);
      cell.toggleClass('is-endpoint', date === first || date === last);
      if (span?.selection) {
        cell.toggleClass('is-start', date === first);
        cell.toggleClass('is-end', date === last);
        cell.setAttribute('aria-pressed', String(!!range && range.first <= date && date <= range.last));
      }
    }
    span?.preview?.(range);
  };
  if (span) {
    let drag: { id: number; from: DateKey; original?: DateSelection; last: DateKey; moved: boolean } | undefined;
    const hit = (event: PointerEvent) => {
      const cell = days.doc.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLButtonElement>('button[data-date]');
      return cell && days.contains(cell) ? cell.dataset.date : undefined;
    };
    const finish = () => {
      drag = undefined;
      days.removeClass('is-dragging');
    };
    days.addEventListener('pointerdown', event => {
      if (drag || !event.isPrimary || event.button !== 0) return;
      const cell = (event.target as Element).closest<HTMLButtonElement>('button[data-date]');
      if (!cell) return;
      const from = cell.dataset.date!;
      drag = { id: event.pointerId, from, original: span.selection?.(), last: from, moved: false };
      cell.setPointerCapture(event.pointerId);
      days.addClass('is-dragging');
      if (!drag.original || drag.original.first === drag.original.last) highlight({ first: from, last: from });
    });
    days.addEventListener('pointermove', event => {
      if (drag?.id !== event.pointerId) return;
      const to = hit(event);
      if (!to || drag.last === to) return;
      drag.last = to;
      drag.moved = true;
      highlight(dragDates(drag.original, drag.from, to));
    });
    days.addEventListener('pointerup', event => {
      if (drag?.id !== event.pointerId) return;
      const { from, original, moved } = drag;
      const to = hit(event);
      finish();
      if (!to) return highlight(original);
      if (!span.selection) highlight();
      if (from === to && !(moved && span.selection)) pick(to);
      else span.select(dragDates(original, from, to));
    });
    const cancel = (event: PointerEvent) => {
      if (drag?.id !== event.pointerId) return;
      finish();
      highlight(span.selection?.());
    };
    days.addEventListener('pointercancel', cancel);
    days.addEventListener('lostpointercapture', cancel);
  }
  const markDay = (day?: DateKey, reveal = false) => {
    selected = day;
    if (reveal && day && shiftMonth(day, 0) !== month) {
      month = shiftMonth(day, 0);
      fillCalendar();
      return;
    }
    if (span?.selection) return highlight(span.selection());
    for (const button of days.querySelectorAll<HTMLButtonElement>('button')) {
      button.setAttribute('aria-pressed', String(marks ? marks.active(button.dataset.date!) : button.dataset.date === selected));
    }
  };
  const dateLabel = new Intl.DateTimeFormat(language, { dateStyle: 'full' });
  const fillCalendar = () => {
    const value = calendarDate(month);
    const year = value.getFullYear();
    const number = value.getMonth() + 1;
    monthTitle.textContent = t(number + '/' + year, year + '年' + number + '月');
    days.empty();
    for (const day of calendarWeeks(month).flatMap((week) => week.days)) {
      const label = calendarDate(day);
      // Obsidian turns aria-label into a floating tooltip that can cover the next row while dragging.
      const cell = days.createEl('button', { attr: {
        type: 'button', 'data-date': day, tabindex: '-1',
        [span?.selection ? 'aria-description' : 'aria-label']: dateLabel.format(label),
      } });
      if (span?.selection) {
        cell.createSpan({ text: String(label.getDate()) });
        cell.tabIndex = 0;
      } else cell.textContent = String(label.getDate());
      if (marks) {
        cell.tabIndex = 0;
        if (marks.after) cell.disabled = day <= marks.after;
      }
      cell.toggleClass('is-other-month', day.slice(0, 7) !== month.slice(0, 7));
      if (day === today) cell.setAttribute('aria-current', 'date');
      cell.addEventListener('click', event => { if (!span || !event.detail) pick(day); });
    }
    markDay(selected);
  };
  fillCalendar();
  return markDay;
}

export function positionPopover(panel: HTMLElement, anchor: HTMLElement, keepSide = false) {
  const { win } = anchor;
  const rect = anchor.getBoundingClientRect();
  const width = panel.offsetWidth;
  const height = panel.offsetHeight;
  const x = rect.left + width > win.innerWidth - 8 ? rect.right - width : rect.left;
  const below = rect.bottom + 4;
  const above = rect.top - height - 4;
  const stayAbove = keepSide && parseFloat(panel.style.top) < rect.top;
  const y = above >= 8 && (stayAbove || below + height > win.innerHeight - 8) ? above : below;
  panel.style.left = clamp(x, 8, Math.max(8, win.innerWidth - width - 8)) + 'px';
  panel.style.top = clamp(y, 8, Math.max(8, win.innerHeight - height - 8)) + 'px';
}

export function taskTimeCaption(schedule: TodoSchedule, separator = ' – ') {
  const a = schedule.start?.minute, b = pickerEnd(schedule);
  if (a == null) return b == null ? t('All day', '全天') : t('Due ', '截止 ') + clock(b);
  if (b == null) return t('Start ', '开始 ') + clock(a);
  const finish = b > DAY_MINUTES ? t('next day ', '次日') + clock(b - DAY_MINUTES) : clock(b);
  return clock(a) + separator + finish;
}

export function taskTimeControl(parent: HTMLElement, read: () => TodoSchedule, apply: (next: TodoSchedule) => void) {
  const group = parent.createDiv({ cls: 'ecn-time-chip' });
  const el = group.createEl('button', { cls: 'ecn-adjust-time', attr: { type: 'button' } });
  setIcon(el.createSpan({cls:'ecn-inline-icon'}), 'clock');
  const caption = el.createSpan();
  const label = 'ecn-clear-time-' + crypto.randomUUID();
  group.createSpan({ text: t('Clear time and keep the dates', '清除时间，保留日期并设为全天'), attr: { id: label, hidden: '' } });
  const clear = group.createEl('button', { cls: 'ecn-clear-time', attr: { type: 'button', 'aria-labelledby': label } });
  setIcon(clear, 'x');
  clear.onclick = () => {
    apply(withoutTaskTime(read()));
    if (!el.disabled) el.focus({ preventScroll: true });
  };
  const showClear = (visible: boolean) => {
    clear.hidden = !visible;
    group.toggleClass('ecn-can-clear', visible);
  };
  return { el, caption, clear, showClear };
}

type PickerPages = {
  mode: 'popover';
  startWithTime: boolean;
  choose: (value: TodoSchedule) => void;
  position: () => void;
} | {
  mode: 'dialog';
  confirm: (range: Range, day: DateKey) => void;
  cancel: () => void;
};

function dateTimePages(panel: HTMLElement, current: TodoSchedule, source: ScheduleSource,
  editing: Entry | undefined, options: PickerPages) {
  const popover = options.mode === 'popover';
  const day = pickerEndsNextDay(current) ? current.start!.date : current.end?.date ?? current.start?.date;
  const calendar = panel.createDiv(popover ? undefined : { cls: 'ecn-date-popover ecn-embedded-calendar' });
  const times = panel.createDiv(popover ? { cls: 'ecn-todo-times' } : undefined);
  let picker: ReturnType<typeof timeFields> | undefined;
  let draft: Range | undefined;
  times.hidden = true;
  const closeTimes = () => {
    picker?.destroy();
    picker = undefined;
    times.empty();
    times.hidden = true;
    panel.removeClass('ecn-show-times');
  };
  const openTimes = (selected: DateKey) => {
    if (popover && editing?.task.children?.some(hasSchedule)) return options.choose(dateSpan(selected, selected));
    calendar.hidden = true;
    times.hidden = false;
    panel.addClass('ecn-show-times');
    const { day: date, range } = draft ? { day: selected, range: draft } : initialPickerTime(selected, current);
    picker = timeFields(times, date, range, {
      source, editing,
      confirm: value => popover ? options.choose(timedSchedule(date, value)) : options.confirm(value, date),
      allDay: popover,
      secondary: popover ? t('All day', '全天') : t('Cancel', '取消'),
      other: popover ? () => options.choose(dateSpan(date, date)) : options.cancel,
      back: value => {
        draft = value;
        closeTimes();
        calendar.hidden = false;
        markDay(date, true);
        if (popover) options.position();
        calendar.querySelector<HTMLButtonElement>('button[aria-pressed=true]')?.focus({ preventScroll: true });
      },
    });
    if (popover) options.position();
  };
  const markDay = renderDateCalendar(calendar, day, openTimes, popover ? {
    select: ({ first, last }) => options.choose(dateSpan(first, last)),
  } : undefined);
  const footer = calendar.createDiv({ cls: 'ecn-date-footer' });
  const action = (text: string, run: () => void) => {
    footer.createEl('button', { cls: 'ecn-date-now', text, attr: { type: 'button' } }).onclick = run;
  };
  action(t('Today', '今天'), () => openTimes(dateKey(new Date())));
  if (!popover) action(t('Cancel', '取消'), options.cancel);
  else if (day) action(t('Clear date', '清除日期'), () => options.choose({ start: null, end: null }));

  // Set the popup height before the lane measures its viewport and scrolls to the selection.
  if (popover) options.position();
  const direct = popover ? options.startWithTime && !editing?.task.children?.some(hasSchedule) : opensOnTimeline(current);
  if (direct && day) openTimes(day);
  return { escape: () => picker?.escape() ?? false, destroy: closeTimes };
}

export class TaskRangeDialog extends Modal {
  private picker?: ReturnType<typeof timeFields>;

  constructor(app: App, private current: TodoSchedule | DaySlot, private source: ScheduleSource,
    private entry: Entry | undefined, private apply: (range: Range, day: DateKey) => void) {
    super(app);
    // Give the active wheel or drag first refusal before the modal handles Escape.
    this.scope = new Scope(this.scope);
  }

  onOpen() {
    this.modalEl.addClass('ecn-slot-modal');
    this.setTitle(t('Choose date and time', '选择日期和时间'));
    const current = this.current;
    const confirm = (range: Range, day: DateKey) => { this.close(); this.apply(range, day); };
    // A legacy note allocation is tied to a particular day on its parent.
    if ('date' in current) {
      this.picker = timeFields(this.contentEl, current.date, current, {
        source: this.source, editing: this.entry, confirm: range => confirm(range, current.date),
        secondary: t('Cancel', '取消'), other: () => this.close(),
      });
    } else {
      this.picker = dateTimePages(this.contentEl, current, this.source, this.entry,
        { mode: 'dialog', confirm, cancel: () => this.close() });
    }
    this.scope.register(null, 'Escape', event => {
      if (!event.isComposing && !event.repeat && !this.picker?.escape()) this.close();
      return false;
    });
  }

  onClose() {
    this.picker?.destroy();
  }
}

export function pickTodoDate(host: HTMLElement, anchor: HTMLButtonElement, current: TodoSchedule,
  source: ScheduleSource, editing: Entry | undefined, onClose: (choice: TodoSchedule | undefined) => void,
  startWithTime = false) {
  const panel = host.createDiv({ cls: 'ecn-date-popover ecn-todo-calendar', attr: {
    popover: 'auto', role: 'dialog', 'aria-label': t('Choose date', '选择日期'),
  } });
  let choice: TodoSchedule | undefined;
  const choose = (value: TodoSchedule) => {
    choice = value;
    panel.hidePopover();
  };
  const editor = anchor.closest<HTMLElement>('.ecn-task-modal');
  const position = () => {
    if (!editor) return positionPopover(panel, anchor, true);
    const { innerWidth, innerHeight } = anchor.win;
    const rect = anchor.getBoundingClientRect();
    const width = panel.offsetWidth;
    const edge = editor.getBoundingClientRect().right;
    const beside = innerWidth - rect.right >= width + 22;
    const below = innerHeight - rect.bottom - 14, above = rect.top - 14;
    const limit = beside ? innerHeight - 16 : Math.min(innerHeight - 16, Math.max(252, above, below));
    panel.style.setProperty('--ecn-child-picker-height', limit + 'px');
    const height = panel.offsetHeight;
    const x = beside ? edge + 14 : rect.right - width;
    const y = beside ? rect.top + (rect.height - height) / 2
      : below >= height || below >= above ? rect.bottom + 6 : rect.top - height - 6;
    panel.style.left = clamp(x, 8, Math.max(8, innerWidth - width - 8)) + 'px';
    panel.style.top = clamp(y, 8, Math.max(8, innerHeight - height - 8)) + 'px';
  };
  const onScroll = (event: Event) => { if (!panel.contains(event.target as Node)) position(); };
  const resize = new ResizeObserver(position);
  panel.addEventListener('beforetoggle', (event) => {
    if (event.newState !== 'closed') return;
    resize.disconnect();
    pages.destroy();
    host.removeEventListener('scroll', onScroll, true);
    anchor.popoverTargetElement = null;
    anchor.setAttribute('aria-expanded', 'false');
    queueMicrotask(() => {
      panel.remove();
      if (anchor.isConnected) onClose(choice);
    });
  });
  anchor.setAttribute('aria-expanded', 'true');
  anchor.popoverTargetElement = panel;
  panel.showPopover();
  const pages = dateTimePages(panel, current, source, editing, { mode: 'popover', choose, startWithTime, position });
  resize.observe(host);
  resize.observe(panel);
  host.addEventListener('scroll', onScroll, true);
  if (editor) resize.observe(editor.doc.documentElement);
  return () => {
    if (!pages.escape()) panel.hidePopover();
  };
}

export function taskDay(schedule: TodoSchedule) {
  return schedule.start?.date ?? schedule.end?.date ?? dateKey(new Date());
}

export function spansDates(schedule: TodoSchedule) {
  const { start, end } = schedule;
  return !!start && !!end && start.date !== end.date && !pickerEndsNextDay(schedule);
}

export function moveTaskDate(schedule: TodoSchedule, from: DateKey, to = from): TodoSchedule {
  if (from !== to) return dateSpan(from, to);
  const { start, end } = schedule;
  if (spansDates(schedule) || (!start && !end)) {
    return { start: { date: from, minute: null }, end: { date: from, minute: null } };
  }
  return {
    start: start && { ...start, date: from },
    end: end && { ...end, date: pickerEndsNextDay(schedule) ? plusDays(from, 1) : from },
  };
}

export class TaskDayDialog extends Modal {
  constructor(app: App, private current: TodoSchedule, private canClear: boolean,
    private apply: (schedule: TodoSchedule) => void) {
    super(app);
    this.scope = new Scope(this.scope);
  }

  onOpen() {
    this.setTitle(t('Task date', '任务日期'));
    this.modalEl.addClass('ecn-day-modal');
    const host = this.contentEl.createDiv({ cls: 'ecn-date-popover ecn-todo-calendar ecn-embedded-calendar' });
    let draft = this.current;
    const selection = (): DateSelection | undefined => {
      if (!draft.start && !draft.end) return;
      const first = taskDay(draft);
      return { first, last: spansDates(draft) ? draft.end!.date : first };
    };
    const summary = host.createDiv({ cls: 'ecn-date-summary', attr: { 'aria-live': 'polite' } });
    setIcon(summary.createSpan(), 'calendar-days');
    const dates = summary.createSpan();
    const count = summary.createSpan({ cls: 'ecn-date-count' });
    const format = new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric' });
    const preview = (range?: DateSelection) => {
      count.hidden = !range;
      if (!range) {
        dates.textContent = t('No date', '未设置日期');
        count.textContent = '';
        return;
      }
      const { first, last } = range;
      const length = daysBetween(first, last) + 1;
      dates.textContent = format.format(calendarDate(first)) + (length === 1 ? '' : ' – ' + format.format(calendarDate(last)));
      count.textContent = t(length === 1 ? '1 day' : length + ' days', '共 ' + length + ' 天');
    };
    const select = ({ first, last }: DateSelection, reveal?: DateKey) => {
      // Shrinking the draft to one day restores the original hours.
      draft = moveTaskDate(this.current, first, last);
      markDay(reveal ?? first, !!reveal);
    };
    const markDay = renderDateCalendar(host, taskDay(draft), day => select(clickDate(selection(), day), day),
      { selection, preview, select });
    host.append(summary);
    const footer = host.createDiv({ cls: 'ecn-date-footer ecn-dialog-actions' });
    const action = (text: string, run: () => void, cls = 'ecn-date-now') => {
      const button = footer.createEl('button', { cls, text, attr: { type: 'button' } });
      button.onclick = run;
    };
    action(t('Today', '今天'), () => {
      const today = dateKey(new Date());
      select({ first: today, last: today }, today);
    });
    if (this.canClear) action(t('Clear date', '清除日期'), () => {
      draft = { start: null, end: null };
      markDay();
    });
    const confirm = () => {
      if (host.querySelector('.is-dragging')) return;
      this.apply(draft);
      this.close();
    };
    action(t('Cancel', '取消'), () => this.close(), 'ecn-date-cancel');
    action(t('Confirm', '确定'), confirm, 'ecn-date-ok');
    this.scope.register([], 'Enter', event => {
      if (!event.isComposing && !event.repeat) {
        if ((event.target as Element)?.closest?.('.ecn-date-cancel')) this.close();
        else confirm();
      }
      return false;
    });
    this.scope.register(null, 'Escape', event => {
      if (!event.isComposing && !event.repeat) this.close();
      return false;
    });
  }
}
