import { t } from './labels.ts';
import type { FocusController } from './controller.ts';
import { soundPicker, toneLabels } from './sound-picker.ts';
import { defaults, preferences } from './timer.ts';

function dialog(root: HTMLElement, title: string) {
  const box = root.createEl('dialog', { cls: 'pomodoro-dialog', attr: { 'aria-label': title } });
  const head = box.createDiv({ cls: 'pomo-row' });
  head.createEl('strong', { text: title });
  const close = head.createEl('button', { text: '×', cls: 'pomo-icon', attr: { 'aria-label': t('Close', '关闭') } });
  close.onclick = () => box.close();
  box.onclose = () => box.remove();
  box.onkeydown = e => e.stopPropagation();
  return box;
}

export function restoreDefaultsDialog(root: HTMLElement, plugin: FocusController) {
  const box = dialog(root, t('Restore default settings?', '恢复番茄钟默认设置？'));
  const { tone, volume, ringDuration } = preferences();
  const { focusTime, shortBreak, longBreak } = defaults;
  box.createEl('p', { text: t(
    `Focus, short break and long break will return to ${focusTime / 60}, ${shortBreak / 60} and ${longBreak / 60} minutes. The alarm will use ${toneLabels[tone]} at volume ${volume}/5 for ${ringDuration} seconds. Daily totals will be visible.`,
    `工作钟、短休息、长休息分别恢复为 ${focusTime / 60}、${shortBreak / 60}、${longBreak / 60} 分钟。提示音恢复为${toneLabels[tone]}，音量 ${volume}/5，响铃 ${ringDuration} 秒，并显示今日统计。`,
  ) });
  box.createEl('p', { text: t('Your current session, linked task, daily totals and history will be kept.',
    '当前计时、关联任务、今日统计和历史记录都会保留。') });
  const actions = box.createDiv({ cls: 'pomo-row' });
  actions.createEl('button', { type: 'button', text: t('Cancel', '取消') }).onclick = () => box.close();
  actions.createEl('button', { type: 'button', cls: 'pomo-primary', text: t('Restore defaults', '恢复默认设置') }).onclick = () => {
    plugin.restoreDefaults();
    box.close();
  };
  box.showModal();
}

export function settingsDialog(root: HTMLElement, plugin: FocusController) {
  const { prefs } = plugin;
  const box = dialog(root, t('Pomodoro settings', '番茄钟设置'));
  const form = box.createEl('form');
  function field(label: string) {
    const row = form.createEl('label', { cls: 'pomo-field' });
    row.createSpan({ text: label });
    return row;
  }
  const picker = field(t('Alarm sound', '提示音'));
  const volume = field(t('Alarm volume', '提示音音量')).createEl('input', {
    type: 'range', value: String(prefs.volume), attr: { min: 0, max: 5, step: 1 }
  });
  const selectedTone = soundPicker(box, picker, prefs.tone, volume);
  const ring = field(t('Alarm length (sec)', '响铃时间（秒）')).createEl('input', {
    type: 'number', value: String(prefs.ringDuration), attr: { min: 0, max: 60, step: 1 }
  });
  ring.required = true;
  const records = field(t('Show focus totals', '显示专注记录')).createEl('input', { type: 'checkbox' });
  records.checked = prefs.showRecords;
  form.createEl('p', { text: t('Set volume or alarm length to zero to mute.', '音量或响铃时间设为 0 即静音。') });
  const actions = form.createDiv({ cls: 'pomo-row pomo-save-row' });
  actions.createEl('button', { cls: 'pomo-primary', text: t('Save settings', '保存设置'), type: 'submit' });
  form.onsubmit = e => {
    e.preventDefault();
    if (box.querySelector('.pomo-sound-menu[open]')) return;
    prefs.tone = selectedTone();
    prefs.volume = volume.valueAsNumber;
    prefs.ringDuration = ring.valueAsNumber;
    prefs.showRecords = records.checked;
    plugin.savePreferences();
    box.close();
  };
  box.showModal();
}
