import { setIcon, type Component } from 'obsidian';
import { chinese, language, t } from '../labels.ts';
import { calendarDate, plusDays } from '../time.ts';
import type { FocusController } from './controller.ts';
import { formatTotal } from './labels.ts';
import { interval, result } from './journal.ts';
import { pomodoroIcon as ICON } from '../sidebar.ts';

const weekday = new Intl.DateTimeFormat(language, { weekday: 'narrow' });
const fullDate = new Intl.DateTimeFormat(language, { year: 'numeric', month: 'short', day: 'numeric' });

export function focusHistory(view: Component, root: HTMLElement, trigger: HTMLElement, focus: FocusController) {
  const label = t('Focus history', '专注历史');
  const popup = root.createDiv({ cls: 'pomo-history', attr: { popover: 'auto', role: 'dialog', 'aria-label': label } });
  const head = popup.createDiv({ cls: 'pomo-row' });
  setIcon(head.createSpan(), ICON);
  head.createEl('strong', { text: label });
  let end = focus.today, selected = end, version = '';
  const move = (offset: number) => {
    end = plusDays(end, offset);
    selected = plusDays(selected, offset);
    if (end > focus.today) end = selected = focus.today;
    load();
  };
  const control = (title: string, icon: string, action: () => void) => {
    const button = head.createEl('button', { type: 'button', attr: { 'aria-label': title, title } });
    setIcon(button, icon);
    button.onclick = action;
    return button;
  };
  control(t('Previous 7 days', '前 7 天'), 'chevron-left', () => move(-7));
  const next = control(t('Next 7 days', '后 7 天'), 'chevron-right', () => move(7));
  control(t('Close', '关闭'), 'x', () => popup.hidePopover());
  const strip = popup.createDiv({ cls: 'pomo-days' });
  const days = Array.from({ length: 7 }, (_, i) => {
    const button = strip.createEl('button', { type: 'button' });
    button.onclick = () => { selected = plusDays(end, i - 6); render(); };
    return { button, weekday: button.createSpan(), date: button.createEl('b'), bar: button.createEl('i') };
  });
  const summary = popup.createDiv({ cls: 'pomo-row pomo-summary' });
  const dayLabel = summary.createEl('strong');
  const total = summary.createSpan();
  const list = popup.createDiv({ cls: 'pomo-session-list' });
  const open = popup.createEl('button', { type: 'button', cls: 'pomo-daily' });
  setIcon(open.createSpan(), 'notebook');
  open.createSpan({ text: t('Open daily note', '查看当天日记') });
  open.onclick = () => { popup.hidePopover(); void focus.openDay(selected); };

  function position() {
    if (!popup.matches(':popover-open')) return;
    const anchor = trigger.getBoundingClientRect();
    const { innerWidth: w, innerHeight: h } = root.win;
    popup.style.width = Math.max(0, Math.min(w - 16, 355, Math.max(282, root.clientWidth - 4))) + 'px';
    const { width, height } = popup.getBoundingClientRect();
    popup.style.left = Math.max(8, Math.min(w - width - 8, (anchor.left + anchor.right - width) / 2)) + 'px';
    popup.style.top = Math.max(8, Math.min(anchor.top - height - 6, h - height - 8)) + 'px';
  }

  function render() {
    if (!popup.matches(':popover-open')) return;
    const key = [selected, end, focus.version, Math.floor((focus.timer.log.current?.ms ?? 0) / 1000)].join('/');
    if (version === key) return;
    version = key;
    next.disabled = end >= focus.today;
    const dates = days.map((_, i) => plusDays(end, i - 6));
    const week = dates.map(day => focus.day(day));
    const max = Math.max(1, ...week.map(day => day.ms));
    days.forEach((item, i) => {
      const day = dates[i], date = calendarDate(day);
      item.weekday.setText(weekday.format(date));
      item.date.setText(String(date.getDate()));
      item.button.ariaPressed = String(day === selected);
      item.button.title = item.button.ariaLabel = fullDate.format(date) + ' · ' + formatTotal(week[i].ms);
      item.bar.style.setProperty('--fill', (week[i].ms / max * 100) + '%');
    });
    const current = focus.day(selected);
    dayLabel.setText(fullDate.format(calendarDate(selected)));
    total.setText(current.loading || current.error ? '—' : current.count + t(' sessions · ', ' 次 · ') + formatTotal(current.ms));
    const scroll = list.scrollTop;
    list.empty();
    if (current.issues.length && !current.error) {
      const warning = list.createDiv({ cls: 'pomo-warning',
        text: current.issues.length + t(' entries need review', ' 条专注记录待核对') });
      warning.title = t('Check fields and numbers on lines ', '请检查日记中以下行的字段和编号　') + current.issues.join(', ');
    } else if (current.error || current.loading || !current.rows.length) {
      list.createDiv({ cls: 'pomo-empty', text: current.error ? t('Cannot read daily note', '日记读取失败') :
        current.loading ? t('Loading…', '正在读取…') : t('No sessions this day', '这一天没有专注记录') });
    }
    for (const row of current.rows) {
      const item = list.createDiv({ cls: 'pomo-session' });
      item.createSpan({ text: interval(row) });
      const body = item.createDiv();
      const task = row.task?.title || t('No task', '未关联任务');
      body.createDiv({ text: task, attr: { title: row.task?.path ? task + ' · ' + row.task.path : task } });
      const active = row === focus.timer.log.current && !row.completed && !row.overtime;
      if (active || !row.completed || row.overtime) body.createEl('small', { text: active ?
        (focus.timer.status === 'paused' ? t('Paused', '已暂停') : t('Focusing', '专注中')) : result(row, chinese) });
      item.createEl('b', { text: formatTotal(row.ms) });
    }
    list.scrollTop = scroll;
    position();
  }

  function load() {
    focus.loadDays(days.map((_, i) => plusDays(end, i - 6)));
    list.scrollTop = 0;
    version = '';
    render();
  }
  trigger.title = label;
  let wasOpen = false;
  trigger.onpointerdown = () => { wasOpen = popup.matches(':popover-open'); };
  trigger.onclick = e => {
    if (popup.matches(':popover-open')) { popup.hidePopover(); return; }
    if (e.detail && wasOpen) return;
    end = selected = focus.today;
    popup.showPopover();
    load();
    days[6].button.focus({ preventScroll: true });
  };
  trigger.onkeydown = e => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); trigger.click(); }
  };
  popup.ontoggle = () => trigger.setAttribute('aria-expanded', String(popup.matches(':popover-open')));
  view.registerDomEvent(root.win, 'resize', position);
  view.registerDomEvent(root, 'scroll', position);
  const observer = new ResizeObserver(() => {
    if (!trigger.getClientRects().length && popup.matches(':popover-open')) popup.hidePopover();
    else position();
  });
  observer.observe(trigger);
  view.register(() => observer.disconnect());
  return render;
}
