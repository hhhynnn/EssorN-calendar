import { Modal, setIcon, type App } from 'obsidian';
import { language, t } from './labels.ts';
import { renderDateCalendar } from './task-date-picker.ts';
import { calendarDate, dateKey, parseStamp, plusDays, type DateKey } from './time.ts';
import { joinRule, lunarPattern, nextOccurrence, parseRepeatSchedule, pickedDates, recurrenceDays,
  reviewStep, splitRule, writeRepeatSchedule, type RepeatRule, type RepeatSchedule, type RepeatUnit } from './recurrence.ts';

const units = ['day', 'week', 'month', 'year'] as const;
const names = [t('Day', '天'), t('Week', '周'), t('Month', '月'), t('Year', '年')];
const weekdays = [1, 2, 3, 4, 5, 6, 0];
const weekName = (i: number) => t(recurrenceDays[i], '周' + '日一二三四五六'[i]);
const none = t('Does not repeat', '不重复');
const custom = t('Custom', '自定义重复');
const shortDate = (day: DateKey) => new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric' }).format(calendarDate(day));

function presets(day: DateKey) {
  const value = calendarDate(day);
  const monthly = writeRepeatSchedule({ unit: 'month', interval: 1, weekdays: [], monthDay: value.getDate(), whenDone: false });
  return [
    ['', none, ''],
    ['every day', t('Daily', '每天'), ''],
    ['every week', t('Weekly', '每周'), weekName(value.getDay())],
    [monthly, t('Monthly', '每月'), t('Day ', '') + value.getDate() + t('', ' 日')],
    ['every year', t('Yearly', '每年'), shortDate(day)],
    ['every weekday', t('Weekdays', '每周工作日'), t('Mon–Fri', '周一至周五')],
    ['every weekend', t('Weekends', '每周末'), t('Sat–Sun', '周六、周日')],
    ['every workday', t('Working days', '法定工作日'), t('China', '含调休上班日')],
    ['every holiday', t('Public holidays', '法定节假日'), t('China', '按放假安排')],
    [lunarPattern(day, false), t('Lunar monthly', '农历每月'), ''],
    [lunarPattern(day, true), t('Lunar yearly', '农历每年'), ''],
    ['ebbinghaus 0', t('Spaced review', '艾宾浩斯记忆法'), '1 · 2 · 4 · 7 · 15'],
  ];
}

function caption(pattern: string, day: DateKey) {
  if (!pattern) return none;
  const preset = presets(day).find(([rule]) => rule === pattern);
  if (preset) return [preset[1], preset[2]].filter(Boolean).join(' · ');
  if (reviewStep(pattern) !== null) return t('Spaced review', '艾宾浩斯记忆法');
  if (pattern.startsWith('every lunar ')) return pattern.includes('year') ? t('Lunar yearly', '农历每年') : t('Lunar monthly', '农历每月');
  const dates = pickedDates(pattern);
  if (dates.length) {
    const upcoming = dates.filter(d => d > day);
    return t('Selected dates', '自选日期') + ' · ' + (upcoming.length ?
      upcoming.map(d => d.slice(0, 4) === day.slice(0, 4) ? shortDate(d) : d).join('、') : t('Last occurrence', '最后一次'));
  }
  const schedule = parseRepeatSchedule(pattern);
  if (!schedule) {
    const name = recurrenceDays.findIndex(v => 'every ' + v.toLowerCase() === pattern.toLowerCase());
    return name < 0 ? pattern : t('Every ', '每') + weekName(name);
  }
  const { interval, unit, weekdays: picked, monthDay, whenDone } = schedule;
  const freq = interval === 1 ? t('Every ' + unit, '每' + names[units.indexOf(unit)]) :
    t('Every ' + interval + ' ' + unit + 's', '每 ' + interval + ' ' + names[units.indexOf(unit)]);
  const detail = unit === 'week' ? weekdays.filter(i => picked.includes(i)).map(weekName).join('、') :
    monthDay === 'last' ? t('Last day', '最后一天') : monthDay ? t('Day ' + monthDay, monthDay + ' 日') : '';
  return [whenDone ? t('After completion', '完成后') : '', freq, detail].filter(Boolean).join(' · ');
}

export function repeatSummary(rule: string, day: DateKey) {
  const { pattern, count, until } = splitRule(rule);
  const end = count ? t(count + ' occurrences', '共 ' + count + ' 次') : until ? t('Until ', '截至 ') + until : '';
  return [caption(pattern, day), end].filter(Boolean).join(' · ');
}

// Keep the full rule in the editor. A sidebar row only has room for the cadence.
export function repeatBadge(pattern: string, day: DateKey) {
  if (pattern.startsWith('on dates ')) return t('Custom', '自选日期');
  if (reviewStep(pattern) !== null) return t('Review', '间隔复习');
  const schedule = parseRepeatSchedule(pattern);
  if (!schedule) {
    const summary = caption(pattern, day);
    return summary === pattern ? t('Repeats', '重复') : summary.split(' · ')[0];
  }
  const { unit, interval, weekdays: picked, whenDone } = schedule;
  const unitName = names[units.indexOf(unit)];
  if (whenDone) return t(`After ${interval} ${unit}${interval > 1 ? 's' : ''}`, `完成后${interval}${unitName}`);
  if (interval > 1) return t(`Every ${interval} ${unit}s`, `每${interval}${unitName}`);
  if (unit === 'week' && picked.length <= 1) {
    const index = picked[0] ?? calendarDate(day).getDay();
    return t('Every ' + recurrenceDays[index].slice(0, 3), '每' + weekName(index));
  }
  return t('Every ' + unit, '每' + unitName);
}

function action(host: HTMLElement, text: string, cls: string, run: () => void, pressed?: boolean) {
  const button = host.createEl('button', { text, cls, attr: { type: 'button' } });
  if (pressed !== undefined) button.setAttribute('aria-pressed', String(pressed));
  button.onclick = run;
  return button;
}

export function taskRepeatEditor(form: HTMLElement, app: App, original: string, day: () => DateKey) {
  let rule = original;
  const row = form.createDiv({ cls: 'ecn-repeat' });
  const heading = row.createDiv({ cls: 'ecn-repeat-heading' });
  setIcon(heading.createSpan(), 'repeat-2');
  heading.createSpan({ text: t('Repeat', '重复') });
  const apply = (next: string) => { rule = next; refresh(); };
  const toggle = action(row, '', 'ecn-repeat-toggle', () => new RepeatDialog(app, rule, day(), apply).open());
  const text = toggle.createSpan({ cls: 'ecn-repeat-summary' });
  setIcon(toggle.createSpan(), 'chevron-right');
  const clear = action(row, '', 'ecn-repeat-clear', () => apply(''));
  clear.setAttribute('aria-label', t('Clear repeat', '清除重复'));
  setIcon(clear, 'x');
  const refresh = () => {
    text.textContent = toggle.title = repeatSummary(rule, day());
    clear.hidden = !rule;
    toggle.toggleClass('is-active', !!rule);
  };
  return { refresh, read: () => rule };
}

class RepeatDialog extends Modal {
  private spec: RepeatRule;
  private schedule: RepeatSchedule;
  private dates: Set<DateKey>;
  private editing: boolean;
  private mode: 'due' | 'done' | 'dates';
  private summary!: HTMLElement;
  private ok!: HTMLButtonElement;

  constructor(app: App, original: string, private day: DateKey, private apply: (rule: string) => void) {
    super(app);
    this.spec = splitRule(original);
    const { pattern } = this.spec;
    const parsed = parseRepeatSchedule(pattern);
    this.schedule = parsed ?? { unit: 'day', interval: 1, weekdays: [], whenDone: false };
    this.dates = new Set(pickedDates(pattern).filter(d => d > day));
    this.mode = pattern.startsWith('on dates ') ? 'dates' : parsed?.whenDone ? 'done' : 'due';
    this.editing = this.mode === 'dates' || (!!parsed && !presets(day).some(([rule]) => rule === pattern));
  }

  onOpen() {
    this.modalEl.addClass('ecn-repeat-modal');
    this.scope.register(['Mod'], 'Enter', () => { this.ok.click(); return false; });
    this.render();
  }

  private render() {
    this.setTitle(this.editing ? custom : t('Repeat', '重复'));
    const root = this.contentEl;
    root.empty();
    const body = root.createDiv({ cls: 'ecn-r-body' });
    if (this.editing) this.customize(body);
    else this.choices(body);
    if ((this.editing ? this.mode !== 'dates' : !!this.spec.pattern)) this.ends(body);
    this.summary = body.createDiv({ cls: 'ecn-r-preview', attr: { 'aria-live': 'polite' } });
    const footer = root.createDiv({ cls: 'ecn-edit-actions' });
    if (this.editing) action(footer, t('Presets', '返回预设'), 'ecn-r-back', () => {
      this.editing = false;
      this.render();
    });
    action(footer, t('Cancel', '取消'), 'ecn-edit-cancel', () => this.close());
    this.ok = action(footer, t('Done', '确定'), 'mod-cta', () => {
      this.apply(this.value());
      this.close();
    });
    this.preview();
  }

  private choices(body: HTMLElement) {
    const items = presets(this.day);
    const current = this.spec.pattern;
    const group = body.createDiv({ cls: 'ecn-r-choices' });
    for (const [rule, name, note] of items) {
      const active = current === rule || (rule === 'ebbinghaus 0' && reviewStep(current) !== null);
      const button = action(group, '', 'ecn-r-choice', () => {
        this.spec.pattern = active ? current : rule;
        const parsed = parseRepeatSchedule(rule);
        if (parsed) { this.schedule = parsed; this.mode = 'due'; }
        this.render();
      }, active);
      button.createSpan({ text: name });
      if (note) button.createEl('small', { text: note });
    }
    const more = action(body, custom, 'ecn-r-more', () => { this.editing = true; this.render(); });
    setIcon(more.createSpan(), 'chevron-right');
  }


  private customize(body: HTMLElement) {
    const tabs = body.createDiv({ cls: 'ecn-r-tabs' });
    for (const [id, title] of [['due', t('Due date', '到期重复')], ['done', t('Completion', '完成重复')],
      ['dates', t('Pick dates', '自选日期')]] as const) {
      action(tabs, title, '', () => { this.mode = id; this.render(); }, id === this.mode);
    }
    if (this.mode === 'dates') {
      const panel = body.createDiv({ cls: 'ecn-date-popover ecn-embedded-calendar' });
      const mark = renderDateCalendar(panel, [...this.dates][0] ?? this.day, date => {
        if (this.dates.has(date)) this.dates.delete(date);
        else this.dates.add(date);
        mark();
        this.preview();
      }, undefined, { active: date => this.dates.has(date), after: this.day });
      return;
    }

    const row = body.createDiv({ cls: 'ecn-r-frequency' });
    row.createSpan({ text: t('Every', '每') });
    const schedule = this.schedule;
    const interval = row.createEl('input', { type: 'number', cls: 'ecn-repeat-interval', attr: {
      min: '1', max: '365', 'aria-label': t('Interval', '重复间隔'),
    } });
    interval.value = String(schedule.interval);
    interval.oninput = () => { schedule.interval = interval.valueAsNumber; this.preview(); };
    const unit = row.createEl('select', { attr: { 'aria-label': t('Unit', '重复单位') } });
    units.forEach((id, i) => unit.createEl('option', { value: id, text: names[i] }));
    unit.value = schedule.unit;
    unit.onchange = () => { schedule.unit = unit.value as RepeatUnit; this.render(); };

    if (schedule.unit === 'week') {
      const picker = body.createDiv({ cls: 'ecn-repeat-weekdays' });
      for (const day of weekdays) {
        const picked = schedule.weekdays.includes(day);
        const button = action(picker, t(recurrenceDays[day].slice(0, 2), weekName(day).slice(1)), '', () => {
          if (schedule.weekdays.includes(day)) schedule.weekdays = schedule.weekdays.filter(value => value !== day);
          else schedule.weekdays.push(day);
          button.setAttribute('aria-pressed', String(schedule.weekdays.includes(day)));
          this.preview();
        }, picked);
        button.setAttribute('aria-label', weekName(day));
      }
    }
    if (schedule.unit === 'month') {
      const day = row.createEl('select', { attr: { 'aria-label': t('Day of month', '每月日期') } });
      day.createEl('option', { value: '', text: t('Same day', '同日') });
      for (let i = 1; i <= 31; i++) day.createEl('option', { value: String(i), text: t('Day ' + i, i + ' 日') });
      day.createEl('option', { value: 'last', text: t('Last day', '最后一天') });
      day.value = String(schedule.monthDay ?? '');
      day.onchange = () => {
        schedule.monthDay = day.value === 'last' ? 'last' : Number(day.value) || undefined;
        this.preview();
      };
    }
  }

  private ends(host: HTMLElement) {
    const row = host.createDiv({ cls: 'ecn-r-ends' });
    row.createSpan({ text: t('Ends', '结束重复') });
    const choice = row.createEl('select', { attr: { 'aria-label': t('Ends', '结束重复') } });
    choice.createEl('option', { value: '', text: t('Never', '永不') });
    choice.createEl('option', { value: 'day', text: t('On date', '按日期') });
    choice.createEl('option', { value: 'count', text: t('After', '按次数') });
    const spec = this.spec;
    choice.value = spec.until !== undefined ? 'day' : spec.count !== undefined ? 'count' : '';
    choice.onchange = () => {
      spec.until = choice.value === 'day' ? plusDays(this.day, 30) : undefined;
      spec.count = choice.value === 'count' ? 5 : undefined;
      this.render();
    };
    if (spec.until !== undefined) {
      const end = row.createEl('input', { type: 'date', attr: { min: this.day, 'aria-label': t('Last day', '结束日期') } });
      end.value = spec.until;
      end.oninput = () => { spec.until = end.value; this.preview(); };
    }
    if (spec.count !== undefined) {
      const count = row.createEl('input', { type: 'number', attr: {
        min: '1', max: '999999', 'aria-label': t('Occurrences including this task', '含本次在内的总次数'),
      } });
      count.value = String(spec.count);
      count.oninput = () => { spec.count = count.valueAsNumber; this.preview(); };
    }
  }

  private value() {
    if (!this.editing) return this.spec.pattern ? joinRule(this.spec) : '';
    if (this.mode === 'dates') return 'on dates ' + [...this.dates].sort().join(', ');
    return joinRule({ ...this.spec, pattern: writeRepeatSchedule({ ...this.schedule, whenDone: this.mode === 'done' }) });
  }

  private preview() {
    const { until, count } = this.spec;
    const isDates = this.editing && this.mode === 'dates';
    const n = this.schedule.interval;
    const value = this.value();
    let issue = '';
    if (isDates && !this.dates.size) issue = t('Pick future dates after ', '请选择晚于以下日期的重复日 · ') + this.day;
    else if (this.editing && !isDates && (!Number.isInteger(n) || n < 1 || n > 365)) issue = t('Use an interval of 1–365.', '重复间隔应为 1 到 365 的整数。');
    else if (!isDates && value && until !== undefined && (!parseStamp(until) || until < this.day)) issue = t('Enter a valid end date.', '结束日期不能早于本次任务。');
    else if (!isDates && value && count !== undefined && (!Number.isInteger(count) || count < 1 || count > 999999)) issue = t('Enter a positive count.', '请输入 1 至 999999 的整数次数。');
    this.ok.disabled = !!issue;
    this.summary.toggleClass('is-error', !!issue);
    this.summary.textContent = issue || repeatSummary(value, this.day);
    if (!value || issue) return;
    const next = nextOccurrence(value, this.day, this.day);
    const note = this.summary.createEl('small');
    if (/\swhen\s+done$/i.test(splitRule(value).pattern)) note.textContent = t('The next date is based on the completion date. The time of day stays the same.', '按实际完成日期推算下次日期，时段保持不变。');
    else if (next) note.textContent = t('Next · ', '下次 · ') + next + (count && !isDates ? t(' (count includes this task)', '（次数含本次）') : '');
    else if (count === 1 || until) note.textContent = t('Ends with this task', '本次任务后结束');
    else note.textContent = t('No next date available for this rule.', '暂时无法推算下一次日期。');
  }
}
