import { t, names, formatTotal } from './labels.ts';
import { ItemView, setIcon } from 'obsidian';
import type { WorkspaceLeaf } from 'obsidian';
import type { FocusController } from './controller.ts';
import { digit } from './digit.ts';
import { settingsDialog, restoreDefaultsDialog } from './dialogs.ts';
import { modes } from './timer.ts';
import type { Mode } from './timer.ts';
import { pomodoroIcon as ICON, viewTypes } from '../sidebar.ts';
import { focusHistory } from './history.ts';

export const VIEW = viewTypes.pomodoro;

function iconButton(parent: HTMLElement, title: string, icon: string, action: () => void) {
  const button = parent.createEl('button', { cls: 'pomo-icon', attr: { 'aria-label': title, title } });
  setIcon(button, icon);
  button.onclick = action;
  return button;
}

function setText(el: HTMLElement, text: string) {
  if (el.textContent !== text) el.setText(text);
}

function dial(parent: HTMLElement, plugin: FocusController) {
  const clock = parent.createDiv({ cls: 'pomo-dial' });
  const svg = clock.createSvg('svg', { cls: 'pomo-ring', attr: { viewBox: '0 0 240 240', 'aria-hidden': 'true' } });
  const circle = { cx: 120, cy: 120, r: 114, fill: 'none', 'stroke-width': 6 };
  svg.createSvg('circle', { cls: 'pomo-track', attr: circle });
  const ring = svg.createSvg('circle', { cls: 'pomo-arc', attr: {
    ...circle, transform: 'rotate(-90 120 120)', pathLength: 100, 'stroke-dasharray': '100 100', 'stroke-linecap': 'round'
  } });
  for (let i = 0; i < 60; i++) {
    svg.createSvg('line', { cls: i % 5 ? 'pomo-tick' : 'pomo-hour', attr: {
      x1: 120, x2: 120, y1: 17, y2: i % 5 ? 20 : 24, 'stroke-width': i % 5 ? 1 : 1.8,
      transform: 'rotate(' + i * 6 + ' 120 120)'
    } });
  }
  const time = clock.createDiv({ cls: 'pomo-time', attr: { role: 'timer', 'aria-live': 'off' } });
  const sign = time.createSpan({ text: '−' });
  const min = digit(time, plugin, 60);
  time.createSpan({ cls: 'pomo-colon', text: ':' });
  const sec = digit(time, plugin, 1);
  const status = clock.createDiv({ cls: 'pomo-state', attr: { role: 'status' } });
  const rounds = clock.createDiv({ cls: 'pomo-rounds', attr: { role: 'img' } });
  const dots = Array.from({ length: 4 }, () => rounds.createSpan());
  return () => {
    const timer = plugin.timer;
    const { minutes, seconds, negative } = timer.display();
    setText(min, String(minutes).padStart(2, '0'));
    setText(sec, String(seconds).padStart(2, '0'));
    sign.hidden = !negative;
    const extra = Math.max(0, String(minutes).length - 2) + Number(negative);
    time.style.setProperty('--pomo-scale', String(4.7 / (4.7 + extra)));
    time.ariaLabel = (negative ? t('Overtime ', '超时 ') : '') + minutes + t(' min ', ' 分 ') + seconds + t(' sec', ' 秒');
    const progress = timer.totalMs ? Math.min(1, Math.max(0, timer.remainingMs / timer.totalMs)) : 0;
    ring.setAttribute('stroke-dashoffset', String((1 - progress) * 100));
    clock.toggleClass('is-expired', timer.expired);
    const isFocus = timer.mode === 'focusTime';
    const count = plugin.day(plugin.today).count;
    const inCycle = count && count % 4 === 0 && (!isFocus || timer.roundCompleted) ? 4 : count % 4;
    const label = isFocus ? t('Round ', '第 ') + (count + (timer.roundCompleted ? 0 : 1)) + t('', ' 轮') : names[timer.mode];
    const active = isFocus ? t('Focusing', '专注中') : t('On break', '休息中');
    setText(status, timer.expired ? (negative ? t('Overtime', '已超时') : t('Time is up', '已到时')) :
      timer.status === 'idle' ? label : timer.status === 'running' ? active : t('Paused', '已暂停'));
    rounds.title = rounds.ariaLabel = t('Completed ', '本组已完成 ') + inCycle + t(' / 4 focus sessions', ' / 4 轮专注');
    rounds.hidden = !plugin.prefs.showRecords;
    dots.forEach((dot, i) => {
      dot.toggleClass('is-complete', i < inCycle);
      dot.toggleClass('is-current', i === inCycle && isFocus && !timer.roundCompleted);
    });
  };
}

export class PomodoroView extends ItemView {
  private root!: HTMLElement;
  private redraw?: () => void;

  constructor(leaf: WorkspaceLeaf, private plugin: FocusController) { super(leaf); }
  getViewType() { return VIEW; }
  getDisplayText() { return t('Pomodoro', '番茄钟'); }
  getIcon() { return ICON; }
  focusPanel() { this.root?.focus({ preventScroll: true }); }
  render() { this.redraw?.(); }

  async onOpen() {
    this.contentEl.empty();
    this.contentEl.addClass('pomodoro-content');
    this.root = this.contentEl.createDiv({ cls: 'ecn-pomodoro-panel', attr: { tabindex: -1 } });
    this.redraw = this.build();
    this.render();
  }

  async onClose() {
    this.redraw = undefined;
    for (const box of this.contentEl.querySelectorAll<HTMLDialogElement>('dialog[open]')) box.close();
    this.contentEl.empty();
    this.contentEl.removeClass('pomodoro-content');
  }

  private build() {
    const { root, plugin } = this;
    const { timer, prefs } = plugin;
    root.lang = t('en', 'zh');
    const main = root.createDiv({ cls: 'pomo-main' });
    const header = main.createDiv({ cls: 'pomo-header' });
    const logo = header.createSpan({ cls: 'pomo-logo' });
    setIcon(logo, ICON);
    const title = header.createSpan({ cls: 'pomo-title' });
    const unlink = iconButton(header, t('Unlink task', '解除任务关联'), 'x', () => plugin.link());
    unlink.addClass('pomo-unlink');
    const restore = t('Restore default settings', '恢复默认设置');
    const reset = header.createEl('button', { type: 'button', cls: 'pomo-reset', attr: { title: restore, 'aria-label': restore } });
    setIcon(reset.createSpan(), 'rotate-ccw');
    reset.createSpan({ text: t('Reset', '重置') });
    reset.onclick = () => restoreDefaultsDialog(root, plugin);
    iconButton(header, t('Settings', '设置'), 'settings', () => settingsDialog(root, plugin));

    const tabs = main.createDiv({ cls: 'pomo-tabs', attr: { role: 'tablist', 'aria-label': t('Timer mode', '计时模式') } });
    const select = (mode: Mode) => {
      if (mode !== timer.mode) plugin.change(clock => clock.switchMode(mode));
    };
    const buttons = modes.map(mode => {
      const tab = tabs.createEl('button', { text: names[mode], attr: { role: 'tab', 'data-mode': mode } });
      tab.onclick = () => select(mode);
      return tab;
    });
    const renderDial = dial(main, plugin);
    const controls = main.createDiv({ cls: 'pomo-controls' });
    const stop = controls.createEl('button', { text: t('End session', '结束本轮'), attr: { title: t('Stop the timer and alarm and keep your totals', '停止计时和铃声，保留专注记录') } });
    stop.onclick = () => plugin.change(clock => clock.reset());
    const start = controls.createEl('button', { cls: 'pomo-primary' });
    const play = start.createSpan();
    const startLabel = start.createSpan();
    start.onclick = () => plugin.toggle();
    const next = controls.createEl('button', { cls: 'pomo-primary' });
    next.onclick = () => plugin.change(clock => clock.switchMode(plugin.nextMode));

    const adjust = main.createDiv({ cls: 'pomo-adjust' });
    const caption = adjust.createDiv({ cls: 'pomo-row' });
    const duration = caption.createSpan({ cls: 'pomo-subtitle' });
    const plus = caption.createEl('button', { cls: 'pomo-extra', text: t('+1 min', '+1 分钟') });
    plus.onclick = () => plugin.change(clock => clock.adjust(60));
    const sliderRow = adjust.createDiv({ cls: 'pomo-slider' });
    iconButton(sliderRow, t('Subtract a minute', '减少一分钟'), 'minus', () => plugin.change(clock => clock.adjust(-60)));
    const slider = sliderRow.createEl('input', { type: 'range', attr: { min: 1, max: 120, step: 1, 'aria-label': t('Duration in minutes', '计时时长（分钟）') } });
    slider.oninput = () => plugin.change(clock => clock.setSeconds(slider.valueAsNumber * 60));
    iconButton(sliderRow, t('Add a minute', '增加一分钟'), 'plus', () => plugin.change(clock => clock.adjust(60)));
    const presets = adjust.createDiv({ cls: 'pomo-presets' });
    const quick = [5, 15, 25, 45, 60].map(value => {
      const button = presets.createEl('button', { text: value + t('m', ' 分'), attr: { 'aria-label': value + t(' minutes', ' 分钟') } });
      button.onclick = () => plugin.change(clock => clock.setSeconds(value * 60));
      return { value, button };
    });
    const records = main.createDiv({ cls: 'pomo-records', attr: {
      role: 'button', tabindex: '0', 'aria-label': t('View focus history', '查看专注历史'), 'aria-expanded': 'false',
    } });
    const stat = (label: string, icon: string) => {
      const col = records.createDiv();
      const line = col.createDiv();
      setIcon(line.createSpan(), icon);
      line.createSpan({ text: label });
      return col.createEl('strong');
    };
    const count = stat(t('Today’s sessions', '今日完成'), 'circle-check');
    const total = stat(t('Today’s focus', '今日专注'), 'clock');
    setIcon(records.createSpan({ cls: 'pomo-more' }), 'chevron-right');
    const history = focusHistory(this, root, records, plugin);
    const footer = main.createDiv({ cls: 'pomo-footer' });
    for (const [key, action] of [
      ['Shift + ←', t('Previous mode', '上一个模式')],
      ['Shift + →', t('Next mode', '下一个模式')]
    ]) {
      const row = footer.createDiv({ cls: 'pomo-shortcut' });
      row.createEl('kbd', { text: key });
      row.createSpan({ text: action });
    }

    root.onkeydown = e => {
      if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey ||
        (e.target as HTMLElement).closest('input, select, dialog, .pomo-records, .pomo-history, [contenteditable=true]')) return;
      const arrow = e.key === 'ArrowLeft' || e.key === 'ArrowRight';
      const onTab = tabs.contains(e.target as Node);
      if ((e.shiftKey && arrow) || (onTab && (arrow || e.key === 'Home' || e.key === 'End'))) {
        const index = e.key === 'Home' ? 0 : e.key === 'End' ? 2 :
          (modes.indexOf(timer.mode) + (e.key === 'ArrowRight' ? 1 : 2)) % 3;
        select(modes[index]);
        buttons[index].focus();
      } else if (e.code === 'Space' && !(e.target as HTMLElement).closest('button')) {
        if (!e.repeat) plugin.toggle();
      } else return;
      e.preventDefault();
      e.stopPropagation();
    };

    return () => {
      root.dataset.mode = timer.mode;
      buttons.forEach((button, index) => {
        const selected = timer.mode === modes[index];
        button.ariaSelected = String(selected);
        button.tabIndex = selected ? 0 : -1;
      });
      renderDial();
      stop.hidden = timer.status === 'idle';
      start.hidden = timer.expired;
      const action = timer.status === 'idle' ? (timer.mode === 'focusTime' ? t('Start focus', '开始专注') : t('Start break', '开始休息')) :
        timer.status === 'running' ? t('Pause', '暂停') : t('Resume', '继续');
      if (startLabel.textContent !== action) {
        setIcon(play, timer.status === 'running' ? 'pause' : 'play');
        startLabel.setText(action);
      }
      next.hidden = !timer.expired;
      setText(next, t(names[plugin.nextMode], '进入' + names[plugin.nextMode]));
      setText(duration, timer.expired ? t('Adjust duration', '调整时长') : timer.status !== 'idle' ? t('Time left', '剩余时长') :
        timer.mode === 'focusTime' ? t('Focus duration', '专注时长') : t('Break duration', '休息时长'));
      slider.valueAsNumber = Math.max(1, Math.floor(Math.ceil(timer.remainingMs / 1000) / 60));
      slider.style.setProperty('--pomo-position', (slider.valueAsNumber - 1) / 119 * 100 + '%');
      for (const { value, button } of quick) button.ariaPressed = String(Math.ceil(timer.remainingMs / 1000) === value * 60);
      records.hidden = !prefs.showRecords;
      const task = timer.log.task;
      setText(title, task?.title ?? this.getDisplayText());
      title.title = task ? task.title + ' · ' + task.path : '';
      unlink.hidden = !task;
      const today = plugin.day(plugin.today);
      setText(count, today.loading || today.error ? '—' : today.count + t('', ' 次'));
      setText(total, today.loading || today.error ? '—' : formatTotal(today.ms));
      history();
    };
  }
}
