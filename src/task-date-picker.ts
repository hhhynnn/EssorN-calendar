import { Scope, setIcon } from 'obsidian';
import type { App } from 'obsidian';
import { language, t } from './labels.ts';
import { calendarDate, calendarWeeks, clamp, clock, dateKey, parseStamp, plusDays, shiftMonth, writeStamp } from './time.ts';
import type { DateKey, Stamp } from './time.ts';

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

function dateCaption(value: Stamp | null): string {
  if (!value) return '';
  const today = dateKey(new Date());
  const relative = relativeDays().find((_label, offset) => plusDays(today, offset) === value.date);
  if (relative) return relative + (value.minute === null ? '' : ' ' + clock(value.minute));
  return writeStamp(value);
}

function dateIcon(parent: HTMLElement, icon: string, label: string, cls: string, callback: () => void) {
  const button = parent.createEl('button', { cls: 'ecn-date-icon ' + cls, attr: { type: 'button', 'aria-label': label } });
  setIcon(button, icon);
  button.addEventListener('click', callback);
  return button;
}

function renderDateCalendar(body: HTMLElement, selected: DateKey | undefined, pick: (day: DateKey) => void) {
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
  const markDay = (day?: DateKey) => {
    selected = day;
    for (const button of days.querySelectorAll<HTMLButtonElement>('button')) {
      button.setAttribute('aria-pressed', String(button.dataset.date === selected));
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
      const cell = days.createEl('button', { text: String(label.getDate()), attr: {
        type: 'button', 'aria-label': dateLabel.format(label), 'data-date': day, tabindex: '-1',
      } });
      cell.toggleClass('is-other-month', day.slice(0, 7) !== month.slice(0, 7));
      if (day === today) cell.setAttribute('aria-current', 'date');
      cell.addEventListener('click', () => pick(day));
    }
    markDay(selected);
  };
  fillCalendar();
  return markDay;
}

function positionDatePanel(panel: HTMLElement, anchor: HTMLElement) {
  const { win } = anchor;
  const rect = anchor.getBoundingClientRect();
  const width = panel.offsetWidth;
  const height = panel.offsetHeight;
  const x = rect.left + width > win.innerWidth - 8 ? rect.right - width : rect.left;
  const below = rect.bottom + 4;
  const y = below + height > win.innerHeight - 8 && rect.top - height - 4 >= 8 ? rect.top - height - 4 : below;
  panel.style.left = clamp(x, 8, Math.max(8, win.innerWidth - width - 8)) + 'px';
  panel.style.top = clamp(y, 8, Math.max(8, win.innerHeight - height - 8)) + 'px';
}

// The list needs just a day. Picking one applies it without opening the full task editor.
export function pickTodoDate(host: HTMLElement, anchor: HTMLButtonElement, day: DateKey | null,
  onClose: (choice: DateKey | null | undefined) => void) {
  const panel = host.createDiv({ cls: 'ecn-date-popover ecn-todo-calendar', attr: {
    popover: 'auto', role: 'dialog', 'aria-label': t('Choose date', '选择日期'),
  } });
  let choice: DateKey | null | undefined;
  const choose = (value: DateKey | null) => {
    choice = value;
    panel.hidePopover();
  };
  renderDateCalendar(panel, day ?? undefined, choose);
  const footer = panel.createDiv({ cls: 'ecn-date-footer' });
  footer.createEl('button', { cls: 'ecn-date-now', text: t('Today', '今天'), attr: { type: 'button' } })
    .addEventListener('click', () => choose(dateKey(new Date())));
  if (day) footer.createEl('button', { cls: 'ecn-date-now', text: t('Clear date', '清除日期'), attr: { type: 'button' } })
    .addEventListener('click', () => choose(null));

  const position = () => positionDatePanel(panel, anchor);
  const resize = new ResizeObserver(position);
  panel.addEventListener('beforetoggle', (event) => {
    if (event.newState !== 'closed') return;
    resize.disconnect();
    host.removeEventListener('scroll', position, true);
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
  position();
  resize.observe(host);
  host.addEventListener('scroll', position, true);
}

export class TaskDatePicker {
  private input: HTMLInputElement;
  private clearButton: HTMLButtonElement;
  private trigger: HTMLButtonElement;
  private panel?: HTMLElement;
  private events?: AbortController;
  private keyScope?: Scope;
  private display = '';
  private restoringFocus = false;

  constructor(private host: HTMLElement, private label: string, private value: Stamp | null,
    private app: App, private parentScope: Scope, private changed?: (value: Stamp | null) => void) {
    const row = host.createDiv({ cls: 'ecn-date-picker' });
    this.input = row.createEl('input', {
      type: 'text', cls: 'ecn-date-input',
      attr: { 'aria-label': label, placeholder: t('Choose date and time', '选择日期和时间'), spellcheck: 'false' },
    });
    this.clearButton = dateIcon(row, 'x', t('Clear date', '清除日期'), 'ecn-date-clear', () => { this.commit(null); this.close(true); });
    this.trigger = dateIcon(row, 'calendar', t('Open date picker', '打开日期选择器'), 'ecn-date-trigger',
      () => { if (this.panel) this.close(); else this.open(); });
    this.trigger.setAttribute('aria-haspopup', 'dialog');
    this.trigger.setAttribute('aria-expanded', 'false');
    this.input.addEventListener('focus', () => { if (!this.restoringFocus) this.open(); });
    this.input.addEventListener('blur', () => this.commitInput());
    this.input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.altKey || event.metaKey || event.ctrlKey) return;
      event.preventDefault();
      this.commitInput();
      if (!this.input.getAttribute('aria-invalid')) this.close();
    });
    this.setValue(value);
  }

  read(): { stamp: Stamp | null; valid: boolean } {
    const input = this.input.value.trim();
    if (this.input.value === this.display) return { stamp: this.value, valid: true };
    const stamp = parseDateInput(input, dateKey(new Date()), this.value);
    return { stamp, valid: !input || stamp !== null };
  }

  setValue(value: Stamp | null) {
    this.value = value;
    this.input.value = this.display = dateCaption(value);
    this.input.removeAttribute('aria-invalid');
    this.clearButton.hidden = value === null;
  }

  private commit(value: Stamp | null) {
    this.setValue(value);
    this.changed?.(value);
  }

  private commitInput() {
    if (this.input.value === this.display) return;
    const { stamp, valid } = this.read();
    if (valid) this.commit(stamp);
    else this.input.setAttribute('aria-invalid', 'true');
  }

  close(restoreFocus = false) {
    if (!this.panel) return;
    this.events?.abort();
    this.events = undefined;
    if (this.keyScope) this.app.keymap.popScope(this.keyScope);
    this.keyScope = undefined;
    this.panel.remove();
    this.panel = undefined;
    this.trigger.setAttribute('aria-expanded', 'false');
    if (restoreFocus) {
      this.restoringFocus = true;
      this.input.focus();
      this.restoringFocus = false;
    }
  }

  private open() {
    if (this.panel) return;
    const { doc, win } = this.host;
    const { stamp } = this.read();
    const today = dateKey(new Date());
    let draft = stamp;
    const panel = doc.body.createDiv({ cls: 'ecn-date-popover', attr: { role: 'dialog', 'aria-label': this.label } });
    this.panel = panel;
    this.trigger.setAttribute('aria-expanded', 'true');
    const body = panel.createDiv({ cls: 'ecn-date-body' });
    const markDay = renderDateCalendar(body, draft?.date, (day) => {
      draft = { date: day, minute: draft?.minute ?? null };
      updateSelection();
    });
    const hoursAndMinutes = body.createDiv({ cls: 'ecn-date-times' });
    const footer = panel.createDiv({ cls: 'ecn-date-footer' });
    footer.createEl('button', { attr: { type: 'button' }, text: t('Now', '此刻'), cls: 'ecn-date-now' }).addEventListener('click', () => {
      const now = new Date();
      this.commit({ date: dateKey(now), minute: now.getHours() * 60 + now.getMinutes() });
      this.close(true);
    });
    footer.createEl('button', { attr: { type: 'button' }, text: t('OK', '确定'), cls: 'ecn-date-ok' }).addEventListener('click', () => {
      this.commit(draft);
      this.close(true);
    });

    const updateSelection = () => {
      markDay(draft?.date);
      for (const column of Array.from(hoursAndMinutes.children) as HTMLElement[]) {
        const hours = column.dataset.unit === 'hour';
        const minute = draft ? draft.minute ?? 0 : -1;
        const selected = minute < 0 ? -1 : hours ? Math.floor(minute / 60) : minute % 60;
        for (const [index, button] of Array.from(column.children).entries()) {
          button.setAttribute('aria-pressed', String(index === selected));
          if (index === selected) {
            const target = button as HTMLElement;
            column.scrollTop = target.offsetTop + (target.offsetHeight - column.clientHeight) / 2;
          }
        }
      }
    };
    const timeColumn = (unit: 'hour' | 'minute', count: number) => {
      const label = unit === 'hour' ? t('Hour', '小时') : t('Minute', '分钟');
      const column = hoursAndMinutes.createDiv({ cls: 'ecn-date-column', attr: { 'aria-label': label, 'data-unit': unit } });
      for (let value = 0; value < count; value++) {
        const shown = String(value).padStart(2, '0');
        column.createEl('button', { text: shown, attr: { type: 'button', 'aria-label': label + ' ' + shown, tabindex: '-1' } })
          .addEventListener('click', () => {
            const minute = draft?.minute ?? (draft ? 0 : new Date().getHours() * 60);
            draft = { date: draft?.date ?? today, minute: unit === 'hour' ? value * 60 : Math.floor(minute / 60) * 60 + value };
            updateSelection();
          });
      }
    };
    timeColumn('hour', 24);
    timeColumn('minute', 60);
    updateSelection();

    const position = () => positionDatePanel(panel, this.input.parentElement!);
    position();
    this.events = new AbortController();
    const { signal } = this.events;
    doc.addEventListener('pointerdown', (event) => {
      const target = event.target as Node;
      if (!this.host.contains(target) && !panel.contains(target)) this.close();
    }, { capture: true, signal });
    const scope = this.keyScope = new Scope(this.parentScope);
    scope.register(null, 'Escape', () => {
      this.close(true);
      return false;
    });
    this.app.keymap.pushScope(scope);
    win.addEventListener('blur', () => this.close(), { signal });
    win.addEventListener('resize', position, { signal });
    win.addEventListener('scroll', position, { capture: true, signal });
  }
}
