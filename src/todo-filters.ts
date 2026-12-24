import { setIcon } from 'obsidian';
import { t } from './labels.ts';
import { statuses, type Completion } from './month-layout.ts';
import { positionPopover } from './task-date-picker.ts';
import { wheelSteps } from './time-range-picker.ts';
import { calendarDate, type DateKey } from './time.ts';
import { completionPresets, completionStart, type CompletionFilter, type CompletionPreset } from './todos.ts';

type Count = (range: CompletionFilter) => number;
const names = { all: t('All', '全部'), pending: t('Incomplete', '未完成'), done: t('Completed', '已完成') };
const titles = { all: t('All tasks', '全部任务'), pending: t('Incomplete tasks', '未完成任务'),
  done: t('Completed tasks', '已完成任务') };
const presets: Record<CompletionPreset, string> = {
  all: t('All time', '全部时间'), 1: t('Today', '今天'), 2: t('Last 2 days', '近 2 天'),
  3: t('Last 3 days', '近 3 天'), 7: t('Last week', '近一周'), 30: t('Last 30 days', '近一个月'),
};
function rangeText({mode, days, limit}: CompletionFilter) {
  if (mode === 'days') return t(`Last ${days} day${days === 1 ? '' : 's'}`, `近 ${days} 天`);
  if (mode === 'limit') return t(`Latest ${limit}`, `最多 ${limit} 条`);
  return presets[mode];
}
function rangeDates(today: DateKey, days: number) {
  const start = new Date(completionStart(today, days)), end = calendarDate(today);
  const format = (date: Date) => (start.getFullYear() === end.getFullYear() ? '' : date.getFullYear() + '/') +
    (date.getMonth() + 1) + '/' + date.getDate();
  return days === 1 ? format(end) : format(start) + ' – ' + format(end);
}

function filterMenu(parent: HTMLElement, button: HTMLButtonElement, label: string) {
  button.setAttribute('aria-haspopup', 'menu');
  button.setAttribute('aria-expanded', 'false');
  const menu = parent.createDiv({ cls: 'ecn-todo-filter-menu', attr: {
    popover: 'auto', role: 'menu', 'aria-label': label,
  } });
  button.popoverTargetElement = menu;
  const position = () => positionPopover(menu, button);
  const resize = new ResizeObserver(position);
  const disconnect = () => {
    resize.disconnect();
    parent.win.removeEventListener('scroll', position, true);
    parent.win.removeEventListener('resize', position);
  };
  const close = () => {
    menu.hidePopover();
    button.focus({ preventScroll: true });
  };
  menu.addEventListener('beforetoggle', event => {
    const opening = event.newState === 'open';
    button.setAttribute('aria-expanded', String(opening));
    if (!opening) return disconnect();
    resize.observe(menu);
    resize.observe(button);
    resize.observe(parent);
    parent.win.addEventListener('scroll', position, true);
    parent.win.addEventListener('resize', position);
  });
  const focusMenu = () => {
    position();
    menu.querySelector<HTMLElement>('[aria-checked=true],.is-current')?.focus({ preventScroll: true });
  };
  menu.addEventListener('toggle', () => { if (menu.matches(':popover-open')) focusMenu(); });
  button.onkeydown = event => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      menu.showPopover();
    }
  };
  menu.onkeydown = event => {
    const custom = menu.getAttribute('role') === 'dialog';
    if (event.key === 'Escape' || (event.key === 'Tab' && !custom)) {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); }
      close();
      return;
    }
    if (custom) return;
    const options = [...menu.querySelectorAll<HTMLButtonElement>('button')];
    const at = options.findIndex(item => item === menu.doc.activeElement);
    const n = options.length;
    const next = { ArrowDown: (at + 1) % n, ArrowUp: (at + n - 1) % n, Home: 0, End: n - 1 };
    if (!Object.hasOwn(next, event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    options[next[event.key as keyof typeof next]].focus();
  };
  return { menu, close, focusMenu, dispose: disconnect };
}

function option(menu: HTMLElement, label: string, run: () => void) {
  const item = menu.createEl('button', { attr: { type: 'button', role: 'menuitemradio', tabindex: '-1' } });
  item.createSpan({ text: label });
  const count = item.createSpan({ cls: 'ecn-todo-option-count' });
  setIcon(item.createSpan({ cls: 'ecn-todo-option-check' }), 'check');
  item.onclick = run;
  return { item, count };
}

export function todoFilter(header: HTMLElement, change: (value: Completion) => void) {
  const button = header.createEl('h3').createEl('button', { cls: 'ecn-todo-filter', attr: { type: 'button' } });
  const title = button.createSpan();
  const total = button.createSpan({ cls: 'ecn-todo-total', attr: { 'aria-live': 'polite' } });
  setIcon(button.createSpan({ cls: 'ecn-todo-caret' }), 'chevron-down');
  const popup = filterMenu(header, button, t('Task status', '任务状态'));
  const options = statuses.map(status => ({ status, ...option(popup.menu, names[status], () => {
    popup.close();
    change(status);
  }) }));
  return { dispose: popup.dispose, update(filter: Completion, counts: Record<Completion, number>) {
    if (title.textContent !== titles[filter]) title.setText(titles[filter]);
    if (total.textContent !== String(counts[filter])) total.setText(String(counts[filter]));
    for (const { status, item, count } of options) {
      item.setAttribute('aria-checked', String(status === filter));
      count.setText(String(counts[status]));
    }
  } };
}

function numberField(parent: HTMLElement, label: string, initial: number, activate: () => void, preview: () => void) {
  const step = parent.createDiv({ cls: 'ecn-count-step' });
  const minus = step.createEl('button', {attr:{type:'button','aria-label': t('Decrease ', '减少') + label}});
  setIcon(minus, 'minus');
  const input = step.createEl('input', {type:'text', attr:{ inputmode:'numeric', role:'spinbutton',
    'aria-label': label, 'aria-valuemin':'1', autocomplete:'off',
    title: t('Type a number, scroll or drag up to increase, down to decrease', '输入数字，或向上滑增加、向下滑减少') }});
  const plus = step.createEl('button', {attr:{type:'button','aria-label': t('Increase ', '增加') + label}});
  setIcon(plus, 'plus');
  input.value = String(initial);
  const read = () => {
    const text = input.value.trim(), value = Number(text);
    return /^\d+$/.test(text) && Number.isSafeInteger(value) && value > 0 ? value : undefined;
  };
  const sync = () => {
    const value = read();
    minus.disabled = value === 1;
    plus.disabled = value === Number.MAX_SAFE_INTEGER;
    if (value) input.setAttribute('aria-valuenow', String(value));
    else input.removeAttribute('aria-valuenow');
  };
  const adjust = (delta: number) => {
    activate();
    const value = Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, (read() ?? 0) + delta));
    input.value = String(value);
    sync();
    preview();
  };
  sync();
  minus.onclick = () => adjust(-1);
  plus.onclick = () => adjust(1);
  input.oninput = () => { activate(); sync(); preview(); };
  input.onfocus = () => { activate(); input.select(); preview(); };
  input.onkeydown = event => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    event.stopPropagation();
    adjust(event.key === 'ArrowUp' ? 1 : -1);
  };
  wheelSteps(step, direction => adjust(-direction));
  input.onpointerdown = down => {
    if (!down.isPrimary || down.button !== 0) return;
    let y = down.clientY;
    input.setPointerCapture(down.pointerId);
    input.onpointermove = move => {
      if (move.pointerId !== down.pointerId) return;
      const steps = Math.trunc((y - move.clientY) / 12);
      if (!steps) return;
      y -= steps * 12;
      adjust(steps);
    };
    input.onlostpointercapture = input.onpointercancel = input.onpointerup = () => {
      input.onpointermove = input.onlostpointercapture = input.onpointercancel = input.onpointerup = null;
    };
  };
  return { input, read };
}

export function customFilter(menu: HTMLElement, range: CompletionFilter, back: () => void, cancel: () => void,
  apply: (next: CompletionFilter) => void) {
  const head = menu.createEl('button', { cls:'ecn-completion-back', attr:{type:'button'} });
  setIcon(head.createSpan(), 'chevron-left');
  head.createSpan({text:t('Custom filter','自定义筛选')});
  head.onclick = back;
  const form = menu.createEl('form');
  const group = form.createDiv({attr:{role:'radiogroup', 'aria-label':t('Filter by','筛选方式')}});
  const editors = (['days','limit'] as const).map(mode => {
    const days = mode === 'days';
    const row = group.createDiv({cls:'ecn-completion-choice'});
    const label = row.createEl('label');
    const radio = label.createEl('input', {type:'radio', attr:{name:'completion-mode',value:mode}});
    radio.checked = days ? range.mode !== 'limit' : range.mode === 'limit';
    label.createSpan({text:days ? t('Last','最近') : t('Show up to','最多显示')});
    const activate = () => { radio.checked = true; };
    const field = numberField(row, days ? t('days','天数') : t('tasks','条数'), range[mode], activate, () => preview());
    row.createSpan({text:days ? t('days','天') : t('tasks','条')});
    radio.onchange = () => preview();
    row.onclick = e => {
      if (!(e.target as Element).closest('button,input,label')) { activate(); preview(); }
    };
    return { mode, radio, ...field };
  });
  const summary = form.createDiv({cls:'ecn-completion-summary',attr:{role:'status'}});
  const note = summary.createSpan();
  const total = summary.createEl('strong');
  const actions = form.createDiv({cls:'ecn-completion-actions'});
  actions.createEl('button', {attr:{type:'button'},text:t('Cancel','取消')}).onclick = cancel;
  const save = actions.createEl('button',{attr:{type:'submit'},cls:'mod-cta',text:t('Apply','应用')});
  let today: DateKey, count: Count;
  function preview() {
    const active = editors.find(editor => editor.radio.checked)!;
    const value = active.read();
    save.disabled = !value;
    summary.toggleClass('is-invalid', !value);
    for (const field of editors) field.input.setAttribute('aria-invalid', String(active === field && !value));
    if (!value) {
      note.setText(t('Enter a positive whole number', '请输入大于 0 的整数'));
      total.empty();
      return;
    }
    const next = { mode: active.mode, days: editors[0].read() ?? range.days, limit: editors[1].read() ?? range.limit };
    const n = count(next);
    note.setText(next.mode === 'days' ? rangeDates(today, next.days) : t('Newest first','按完成时间从新到旧'));
    total.setText(t(n + (n === 1 ? ' task' : ' tasks'), n + ' 项'));
    return next;
  }
  form.onsubmit = event => {
    event.preventDefault();
    const next = preview();
    if (next) apply(next);
  };
  return (day: DateKey, matches: Count) => {
    today = day;
    count = matches;
    preview();
  };
}

export function completionFilter(section: HTMLElement, change: (range: CompletionFilter) => void) {
  const button = section.createEl('button', {attr:{type:'button'}, cls:'ecn-completion-filter'});
  const icon = button.createSpan();
  const title = button.createSpan();
  setIcon(button.createSpan({cls:'ecn-todo-caret'}), 'chevron-down');
  const label = t('Completion time', '完成时间');
  const { menu, close, focusMenu, dispose } = filterMenu(section,button,label);
  menu.addClass('ecn-completion-menu');
  let today: DateKey, count: Count, range: CompletionFilter;
  let preview: ReturnType<typeof customFilter> | undefined;
  function apply(next: CompletionFilter) {
    close();
    change(next);
  }
  function choices() {
    preview = undefined;
    menu.empty();
    menu.removeClass('is-custom');
    menu.setAttribute('role','menu');
    const head = menu.createDiv({cls:'ecn-completion-caption'});
    head.createSpan({text:label});
    head.createSpan({text:t('Tasks','任务数')});
    for (const mode of completionPresets) {
      const next = {...range, mode};
      const {item, count: amount} = option(menu, presets[mode], () => apply(next));
      item.setAttribute('aria-checked', String(range.mode === mode));
      if (mode !== 'all') amount.before(item.createEl('small',{text:rangeDates(today,mode)}));
      amount.setText(String(count(next)));
    }
    menu.createDiv({cls:'ecn-completion-separator'});
    const custom = menu.createEl('button', {attr:{type:'button',role:'menuitem','aria-haspopup':'dialog',tabindex:'-1'}});
    setIcon(custom.createSpan(), 'sliders-horizontal');
    custom.createSpan({text:t('Custom','自定义')});
    if (range.mode === 'limit' || range.mode === 'days') {
      custom.addClass('is-current');
      custom.createEl('small',{text:rangeText(range)});
    }
    setIcon(custom.createSpan({cls:'ecn-completion-next'}), 'chevron-right');
    custom.onclick = () => {
      menu.empty();
      menu.addClass('is-custom');
      menu.setAttribute('role','dialog');
      preview = customFilter(menu, range, () => { choices(); focusMenu(); }, close, apply);
      preview(today,count);
      positionPopover(menu,button,true);
      menu.querySelector<HTMLElement>('.ecn-completion-choice:has(:checked) .ecn-count-step input')?.focus({preventScroll:true});
    };
  }
  menu.addEventListener('beforetoggle', event => {
    if (event.newState === 'open') choices();
    else preview = undefined;
  });
  return { dispose, update(anchor: HTMLElement | null, day: DateKey, filter: CompletionFilter, matches: Count) {
    today = day;
    count = matches;
    range = filter;
    button.hidden = !anchor;
    if (anchor && button.parentElement !== anchor) anchor.appendChild(button);
    const text = rangeText(range);
    if (title.textContent !== text) {
      title.setText(text);
      button.setAttribute('aria-label', t('Filter completed tasks', '筛选已完成任务') + ' · ' + text);
      button.toggleClass('is-active', range.mode !== 'all');
      setIcon(icon, range.mode === 'limit' ? 'list' : 'calendar-days');
    }
    if (menu.matches(':popover-open')) {
      if (preview) preview(today, count);
      else {
        const options = menu.querySelectorAll('.ecn-todo-option-count');
        completionPresets.forEach((mode,i) => options[i].setText(String(count({...range,mode}))));
      }
    }
  } };
}
