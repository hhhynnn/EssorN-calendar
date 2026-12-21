import { setIcon } from 'obsidian';
import { t } from './labels.ts';
import { parseRepeatSchedule, recurrenceDays, writeRepeatSchedule } from './recurrence.ts';
import type { RepeatUnit } from './recurrence.ts';

const choices = [
  ['day', 'Day', '天', 'Daily', '每天'],
  ['week', 'Week', '周', 'Weekly', '每周'],
  ['month', 'Month', '月', 'Monthly', '每月'],
  ['year', 'Year', '年', 'Yearly', '每年'],
  ['custom', 'Custom', '自定义', 'Custom', '自定义'],
] as const;

let editorCount = 0;

function validCustomRule(value: string): boolean {
  if (parseRepeatSchedule(value)) return true;
  const base = value.toLowerCase().replace(/\s+when\s+done$/, '');
  return /^every (?:weekday|weekend)$/.test(base) ||
    recurrenceDays.some((day) => base === 'every ' + day.toLowerCase()) ||
    customCalendarPattern(base);
}

function customCalendarPattern(value: string): boolean {
  const match = /^every\s+(?:(?:[1-9]\d*\s+)?months?|january|february|march|april|may|june|july|august|september|october|november|december)\s+on\s+(?:the\s+)?(.+)$/.exec(value);
  if (!match) return false;
  return /^(?:[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?$/.test(match[1]) ||
    match[1].split(' ').length === 2 && recurrenceDays.some((day) => match[1].endsWith(' ' + day.toLowerCase())) &&
    /^(?:[1-5](?:st|nd|rd|th)?|first|second|third|fourth|fifth|last) /.test(match[1]);
}

export function taskRepeatEditor(form: HTMLElement, original: string) {
  const key = `ecn-repeat-${++editorCount}`;
  const parsed = parseRepeatSchedule(original);
  const preset = parsed && parsed.interval === 1 && parsed.weekdays.length <= 1 &&
    (parsed.monthDay === undefined || parsed.monthDay === 1);
  let expanded = Boolean(original);
  let edited = false;
  const pickedDays = new Set(parsed?.weekdays);
  const section = form.createDiv({ cls: 'ecn-repeat' });
  const header = section.createDiv({ cls: 'ecn-repeat-header' });
  const toggle = header.createEl('button', { cls: 'ecn-repeat-toggle', attr: { type: 'button', 'aria-controls': key } });
  const chevron = toggle.createSpan({ cls: 'ecn-repeat-chevron' });
  setIcon(chevron.createSpan(), 'chevron-right');
  toggle.createSpan({ cls: 'ecn-task-section-label', text: t('Recurrence', '重复设置') });
  const summary = toggle.createSpan({ cls: 'ecn-repeat-summary' });
  const clear = header.createEl('button', { cls: 'ecn-repeat-clear', text: t('× Clear', '× 清除'), attr: { type: 'button' } });

  const panel = section.createDiv({ cls: 'ecn-repeat-panel', attr: { id: key } });
  const frequency = panel.createDiv({ cls: 'ecn-repeat-frequency' });
  frequency.createSpan({ text: t('Every', '每') });
  const interval = frequency.createEl('input', { type: 'number', cls: 'ecn-repeat-interval', attr: {
    min: '1', max: '365', 'aria-label': t('Repeat interval', '重复间隔'),
  } });
  const unit = frequency.createEl('select', { attr: { 'aria-label': t('Frequency', '重复频率') } });
  const none = t('No repeat', '不重复');
  unit.createEl('option', { value: '', text: none });
  for (const [value, en, zh] of choices) unit.createEl('option', { value, text: t(en, zh) });
  const manual = frequency.createEl('input', { type: 'text', cls: 'ecn-repeat-manual', attr: {
    'aria-label': t('Custom recurrence rule', '自定义重复规则'),
    placeholder: t('e.g. every week on Monday when done', '如 every week on Monday when done'),
  } });
  const weekdays = frequency.createDiv({ cls: 'ecn-repeat-weekdays' });
  const dayButtons = recurrenceDays.map((name, day) =>
    weekdays.createEl('button', {
      text: t(name.slice(0, 3), '日一二三四五六'[day]),
      attr: { type: 'button', 'aria-label': t(name, `星期${'日一二三四五六'[day]}`) },
    }));
  const monthDay = frequency.createEl('input', { type: 'number', cls: 'ecn-repeat-month-day', attr: {
    min: '1', max: '31', placeholder: t('Day', '日期'), 'aria-label': t('Day of the month', '每月日期'),
  } });

  const mode = panel.createDiv({ cls: 'ecn-repeat-mode', attr: { role: 'group', 'aria-label': t('Repeat mode', '重复方式') } });
  mode.createSpan({ text: t('Repeat mode:', '重复方式：') });
  const radio = (label: string, value: string, tooltip?: string) => {
    const id = `${key}-${value}`;
    const input = mode.createEl('input', { type: 'radio', attr: { id, name: `${key}-mode` } });
    mode.createEl('label', { text: label, attr: { for: id, ...(tooltip ? { title: tooltip } : {}) } });
    return input;
  };
  const fixed = radio(t('Repeat on fixed date', '按固定日期重复'), 'fixed');
  const whenDone = radio(t('Recalculate after completion', '完成后重新计算'), 'done',
    t('The next task date is calculated from the completion date.', '下次任务的日期从完成当天算起。'));
  const preview = panel.createDiv({ cls: 'ecn-repeat-preview', attr: { role: 'status' } });
  const help = panel.createDiv({ cls: 'ecn-repeat-help' });
  help.createDiv({ text: t('Supported rules:', '支持的规则：') });
  help.createDiv({ text: 'every day · every weekday · every weekend\nevery 2 weeks on Monday, Friday\nevery month on the 15th · every month on the last\nevery year · every day when done' });
  const error = panel.createDiv({ cls: 'ecn-repeat-error', text: t('Invalid rule format', '规则格式不正确'), attr: { role: 'alert' } });

  interval.value = String(parsed?.interval ?? 1);
  unit.value = preset ? parsed.unit : original ? 'custom' : '';
  manual.value = original;
  monthDay.value = typeof parsed?.monthDay === 'number' ? String(parsed.monthDay) : '';
  whenDone.checked = parsed?.whenDone ?? /\swhen\s+done$/i.test(original);
  fixed.checked = !whenDone.checked;

  const read = () => {
    if (!edited) return { value: original, valid: true };
    if (!unit.value) return { value: '', valid: true };
    if (unit.value === 'custom') {
      const value = manual.value.trim();
      return { value, valid: !value || validCustomRule(value) };
    }
    const count = Number(interval.value || 1);
    const day = monthDay.value ? Number(monthDay.value) : undefined;
    const monthValid = day === undefined || (Number.isInteger(day) && day >= 1 && day <= 31);
    const valid = Number.isInteger(count) && count >= 1 && count <= 365 && (unit.value !== 'month' || monthValid);
    return { value: valid ? writeRepeatSchedule({
      unit: unit.value as RepeatUnit, interval: count, weekdays: [...pickedDays], monthDay: day, whenDone: whenDone.checked,
    }) : '', valid };
  };

  const render = () => {
    toggle.setAttribute('aria-expanded', String(expanded));
    header.setAttribute('data-expanded', String(expanded));
    panel.hidden = !expanded;
    clear.hidden = !unit.value;
    manual.hidden = unit.value !== 'custom';
    weekdays.hidden = unit.value !== 'week';
    monthDay.hidden = unit.value !== 'month';
    for (const [day, button] of dayButtons.entries()) button.setAttribute('aria-pressed', String(pickedDays.has(day)));
    const choice = choices.find(([value]) => value === unit.value);
    const count = Number(interval.value);
    summary.textContent = choice ? count > 1 ? t(`Every ${count} ${choice[1]}`, `每 ${count} ${choice[2]}`)
      : t(choice[3], choice[4]) : none;
    const { value, valid } = read();
    preview.textContent = valid && value ? value : 'No repeat';
    error.hidden = valid;
  };
  const change = () => { edited = true; render(); };

  toggle.addEventListener('click', () => { expanded = !expanded; render(); });
  clear.addEventListener('click', () => {
    unit.value = '';
    interval.value = '1';
    manual.value = '';
    monthDay.value = '';
    pickedDays.clear();
    fixed.checked = true;
    whenDone.checked = false;
    toggle.focus();
    change();
  });
  unit.addEventListener('change', () => {
    pickedDays.clear();
    monthDay.value = '';
    if (unit.value === 'custom') {
      const count = Number(interval.value || 1);
      manual.value = writeRepeatSchedule({ unit: 'week', interval: count, weekdays: [], whenDone: whenDone.checked });
    }
    change();
  });
  for (const input of [interval, monthDay, manual]) input.addEventListener('input', change);
  for (const [day, button] of dayButtons.entries()) button.addEventListener('click', () => {
    if (pickedDays.has(day)) pickedDays.delete(day);
    else pickedDays.add(day);
    change();
  });
  for (const input of [fixed, whenDone]) input.addEventListener('change', () => {
    if (unit.value === 'custom' && manual.value.trim()) {
      manual.value = manual.value.trim().replace(/\s+when\s+done$/i, '') + (whenDone.checked ? ' when done' : '');
    }
    change();
  });
  render();
  return { read };
}
