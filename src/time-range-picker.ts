import { setIcon } from 'obsidian';
import { language, t } from './labels.ts';
import type { Settings } from './settings.ts';
import type { Entry } from './layout.ts';
import { calendarDate, clock, DAY_MINUTES, plusDays, type DateKey, type Range } from './time.ts';
import { timeLane } from './time-lane.ts';
import { changeTime, endLimit, overnightLimit, presets, readTime, scheduledBlocks, type TimeEdge } from './time-selection.ts';

export interface ScheduleSource {
  schedule: () => Entry[];
  settings: Settings;
}

interface PickerOptions {
  source: ScheduleSource;
  editing?: Entry;
  back?: (draft: Range) => void;
  allDay?: boolean;
  confirm: (value: Range) => void;
  secondary: string;
  other: () => void;
}

export function wheelSteps(el: HTMLElement, apply: (count: number, event: WheelEvent) => void) {
  let accumulated = 0, last = 0;
  el.addEventListener('wheel', event => {
    event.preventDefault();
    event.stopPropagation();
    if (!event.deltaY || event.ctrlKey) return;
    if (event.timeStamp - last > 170 || accumulated * event.deltaY < 0) accumulated = 0;
    last = event.timeStamp;
    accumulated += event.deltaY * (event.deltaMode ? 32 : 1);
    if (Math.abs(accumulated) >= 24) {
      apply(Math.sign(accumulated), event);
      accumulated = 0;
    }
  }, { passive: false });
}

function fieldMinute(value: number) {
  return value > DAY_MINUTES ? value - DAY_MINUTES : value;
}

function wheelColumn(parent: HTMLElement, label: string, unit: number, adjust: (delta: number) => void) {
  const column = parent.createDiv();
  column.createSpan({ text: label });
  const list = column.createDiv({ cls: 'ecn-picker-dial', attr: {
    role: 'spinbutton', 'aria-label': label, tabindex: '0',
  } });
  const rows = [-2, -1, 0, 1, 2].map(offset => ({
    offset, row: list.createDiv({ attr: { 'data-offset': String(offset) } }),
  }));
  const increment = (count: number) => adjust(count * unit);
  wheelSteps(list, increment);
  list.addEventListener('keydown', event => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    increment(event.key === 'ArrowUp' ? -1 : 1);
  });
  list.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    list.focus({ preventScroll: true });
    list.setPointerCapture(event.pointerId);
    const item = event.target as HTMLElement;
    const offset = item.textContent ? Number(item.dataset.offset || 0) : 0;
    let last = 0, moved = false;
    list.onpointermove = e => {
      if (e.pointerId !== event.pointerId) return;
      const count = Math.round((event.clientY - e.clientY) / rows[0].row.offsetHeight);
      if (count === last) return;
      moved = true;
      increment(count - last);
      last = count;
    };
    const clear = () => {
      list.onpointermove = list.onpointerup = list.onpointercancel = list.onlostpointercapture = null;
    };
    list.onpointerup = () => {
      clear();
      if (!moved && offset) increment(offset);
    };
    list.onpointercancel = list.onlostpointercapture = clear;
  });
  return (time: number, min: number, max: number) => {
    const part = (n: number) => unit === 60 ? Math.floor(fieldMinute(n) / 60) : n % 60;
    for (const { offset, row } of rows) {
      const n = time + offset * unit;
      row.setText(n >= min && n <= max ? String(part(n)).padStart(2, '0') : '');
    }
    list.setAttribute('aria-valuenow', String(part(time)));
    list.setAttribute('aria-valuetext', clock(fieldMinute(time)));
  };
}

export function timeFields(parent: HTMLElement, date: DateKey, initial: Range, options: PickerOptions) {
  const { source, editing, back, confirm, secondary, other } = options;
  const root = parent.createDiv({ cls: 'ecn-time-picker' });
  const header = root.createDiv({ cls: 'ecn-time-day' });
  const day = calendarDate(date);
  const caption = new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric' }).format(day);
  const weekday = new Intl.DateTimeFormat(language, { weekday: 'short' }).format(day);
  const heading = back ? header.createEl('button', { cls: 'ecn-time-date', attr: {
    type: 'button', 'aria-label': t(`Change date, ${caption} ${weekday}`, `返回日期选择，${caption} ${weekday}`),
  } }) : header.createSpan({ cls: 'ecn-time-date' });
  if (back) heading.onclick = () => back(range);
  setIcon(heading.createSpan({ cls: 'ecn-time-date-icon' }), 'calendar');
  heading.createSpan({ text: caption });
  heading.createEl('small', { text: weekday });
  const reset = header.createEl('button', { cls: 'ecn-date-icon',
    attr: { type: 'button', 'aria-label': t('Reset time', '恢复初始时间') } });
  setIcon(reset, 'rotate-ccw');

  const limit = initial.end > DAY_MINUTES ? overnightLimit : DAY_MINUTES;
  let range = initial;
  let active: TimeEdge | undefined;
  const fields = root.createDiv({ cls: 'ecn-time-fields' });
  function field(edge: TimeEdge, caption: string) {
    const label = fields.createEl('label', { text: caption });
    if (edge === 'end') label.appendChild(nextDay);
    const input = label.createEl('input', { type: 'text', attr: {
      'aria-label': caption, inputmode: 'numeric', placeholder: 'HH:mm', maxlength: '5', autocomplete: 'off',
      'aria-expanded': 'false', title: t('Click for wheels or scroll over hours and minutes', '点击打开滚轮，悬停小时或分钟滚动微调'),
    } });
    input.addEventListener('focus', () => input.select());
    input.addEventListener('click', () => {
      if (active === edge) closeWheel();
      else {
        active = edge;
        wheel.hidden = false;
        wheel.dataset.edge = edge;
        updateWheel();
      }
      input.select();
    });
    wheelSteps(input, (count, event) => {
      const bounds = input.getBoundingClientRect();
      adjust(edge, count * (event.clientX < bounds.left + bounds.width / 2 ? 60 : 1));
    });
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); save(); }
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      event.preventDefault();
      adjust(edge, (event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 15 : 1));
      input.select();
    });
    input.addEventListener('input', () => {
      closeWheel();
      const n = readTime(input.value);
      if (edge === 'start' && n !== null && n < DAY_MINUTES) {
        end.value = clock(fieldMinute(changeTime(range, 'start', n, limit).end));
      }
      validate();
    });
    input.addEventListener('blur', () => {
      const n = readTime(input.value);
      if (n !== null) input.value = clock(n);
    });
    return input;
  }
  const nextDay = createSpan({ text: t(' (next day)', '（次日）') });
  const start = field('start', t('Start', '开始'));
  setIcon(fields.createSpan(), 'arrow-right');
  const end = field('end', t('End', '结束'));
  const entries = source.schedule();
  const blocks = scheduledBlocks(entries, date, editing);
  const following = limit > DAY_MINUTES ? scheduledBlocks(entries, plusDays(date, 1), editing) : [];
  const lane = timeLane(root, blocks, date, source.settings, initial, value => set(value, false), limit, following);

  const wheel = root.createDiv({ cls: 'ecn-picker-wheel ecn-dialog-actions' });
  wheel.hidden = true;
  const inc = (delta: number) => { if (active) adjust(active, delta); };
  const hours = wheelColumn(wheel, t('Hour', '小时'), 60, inc);
  const minutes = wheelColumn(wheel, t('Minute', '分钟'), 1, inc);
  const done = wheel.createEl('button', { attr: { type: 'button' }, cls: 'mod-cta', text: t('Done', '完成') });
  done.onclick = () => closeWheel(true);
  function updateWheel() {
    start.setAttribute('aria-expanded', String(active === 'start'));
    end.setAttribute('aria-expanded', String(active === 'end'));
    if (!active) return;
    const min = active === 'start' ? 0 : range.start + 1;
    const max = active === 'start' ? DAY_MINUTES - 1 : endLimit(range.start, limit);
    hours(range[active], min, max);
    minutes(range[active], min, max);
  }
  function closeWheel(focus = false) {
    if (!active) return;
    const input = active === 'start' ? start : end;
    active = undefined;
    wheel.hidden = true;
    updateWheel();
    if (focus) input.focus({ preventScroll: true });
  }
  root.addEventListener('pointerdown', event => {
    const target = event.target as Node;
    if (!wheel.contains(target) && !fields.contains(target)) closeWheel();
  }, true);
  function escape() {
    if (active) closeWheel(true);
    else if (root.querySelector('.is-selecting')) lane.cancel();
    else return false;
    return true;
  }
  root.addEventListener('keydown', event => {
    if (event.key === 'Escape' && escape()) {
      event.preventDefault();
      event.stopPropagation();
    }
  });

  const duration = root.createDiv({ cls: 'ecn-duration-caption', text: t('Duration', '快捷时长') });
  const length = duration.createSpan({ attr: { 'aria-live': 'polite' } });
  const shortcuts = root.createDiv({ cls: 'ecn-durations' });
  const buttons = presets.map(minutes => {
    const button = shortcuts.createEl('button', { text: String(minutes),
      attr: { type: 'button', 'aria-label': t(minutes + ' minutes', minutes + ' 分钟') } });
    button.onclick = () => {
      const n = readTime(start.value);
      if (n !== null && n + minutes <= endLimit(n, limit)) set({ start: n, end: n + minutes });
    };
    return button;
  });
  const error = root.createDiv({ cls: 'ecn-time-error', attr: { role: 'alert' } });
  const footer = root.createDiv({ cls: 'ecn-date-footer ecn-dialog-actions' });
  const alt = footer.createEl('button', { attr: { type: 'button' }, cls: 'ecn-date-now' });
  setIcon(alt.createSpan(), options.allDay ? 'sun' : 'x');
  alt.createSpan({ text: secondary });
  alt.onclick = other;
  const ok = footer.createEl('button', { attr: { type: 'button' }, cls: 'ecn-date-ok', text: t('Apply', '确定') });
  function adjust(edge: TimeEdge, delta: number) {
    set(changeTime(range, edge, range[edge] + delta, limit));
  }
  function set(next: Range, reveal = true) {
    start.value = clock(next.start);
    end.value = clock(fieldMinute(next.end));
    validate(reveal);
  }
  function validate(reveal = true) {
    const a = readTime(start.value), finish = readTime(end.value);
    const overnight = a !== null && endLimit(a, limit) > DAY_MINUTES && finish !== null && finish <= limit - DAY_MINUTES;
    const b = overnight ? DAY_MINUTES + finish : finish;
    nextDay.hidden = !overnight;
    const message = a === null || b === null || a >= DAY_MINUTES ? t('Enter HH:mm', '请按 HH:mm 输入时间')
      : a >= b ? t('End must be later than start', '结束时间要晚于开始时间') : '';
    error.setText(message);
    ok.disabled = !!message;
    const total = a !== null && b !== null && !message ? b - a : 0;
    length.setText(total ? t(total + ' min', total + ' 分钟') : '');
    buttons.forEach((button, index) => {
      button.disabled = a === null || a >= DAY_MINUTES || a + presets[index] > endLimit(a, limit);
      button.setAttribute('aria-pressed', String(total === presets[index]));
    });
    if (!message && a !== null && b !== null) {
      range = { start: a, end: b };
      lane.render(range, reveal);
      updateWheel();
    }
  }
  function save() {
    validate();
    if (!ok.disabled) confirm(range);
  }
  reset.onclick = () => { closeWheel(); lane.reset(); set(initial); };
  ok.onclick = save;
  set(initial);
  start.focus({ preventScroll: true });
  return { escape, destroy: lane.destroy };
}
