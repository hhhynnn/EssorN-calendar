import { Modal, Notice, Scope, setIcon } from 'obsidian';
import type { App } from 'obsidian';
import { chinese, commandKey, language, t } from './labels.ts';
import { editorTaskDescription, fieldValue, taskTags, validateNewTask, validateExistingTaskEdit, withoutTaskTags } from './markdown.ts';
import type { Task, TaskEdit } from './markdown.ts';
import { allDay, applyLabelColor, defaultLabels, defaults, findLabel, paletteFor, saneRange } from './settings.ts';
import type { TimelineLabel } from './settings.ts';
import type { JournalPeriod } from './store.ts';
import { applyPalette, palettes } from './palettes.ts';
import { daysBetween } from './recurrence.ts';
import { endsAtMidnight, timedSchedule, type TodoSchedule } from './todos.ts';
import type { Entry } from './layout.ts';
import type { ScheduleSource } from './time-range-picker.ts';
import { spansDates, taskDay, TaskDayDialog, TaskRangeDialog } from './task-date-picker.ts';
import { taskLabelPicker } from './task-label.ts';
import { taskRepeatEditor } from './task-repeat-editor.ts';
import { DAY_MINUTES, STEP, calendarDate, clock } from './time.ts';
import type { Range } from './time.ts';

interface TaskControls extends ScheduleSource {
  entry?: Entry;
  setLabels: (labels: TimelineLabel[]) => Promise<void>;
}

export function taskControls(host: Pick<TaskControls, 'settings' | 'setLabels'> & { store: { entries: () => Entry[] } }, entry?: Entry): TaskControls {
  return { settings: host.settings, schedule: () => host.store.entries(), setLabels: labels => host.setLabels(labels), entry };
}

export class TaskDialog extends Modal {
  constructor(app: App, private initial: TaskEdit, private save: (draft: TaskEdit) => Promise<void>,
    private existing?: Task, private remove?: () => Promise<void>, private controls?: TaskControls) {
    super(app);
    this.scope = new Scope(this.scope);
  }

  onOpen() {
    const dateOnly = this.initial.start?.minute === null && this.initial.end?.minute === null;
    this.setTitle(this.existing ? t('Edit task', '编辑任务') :
      dateOnly ? t('New all-day task', '新建全天任务') : t('New task', '创建新任务'));
    this.modalEl.addClasses(['ecn-modal', 'ecn-task-modal']);
    const form = this.contentEl.createEl('form', { cls: 'ecn-task-form' });
    const hero = form.createDiv({ cls: 'ecn-edit-card' });
    const head = hero.createDiv({ cls: 'ecn-edit-heading' });
    setIcon(head.createSpan(), 'calendar-days');
    head.createSpan({ text: this.existing ? t('Edit task', '编辑任务') : t('New task', '创建任务') });
    const title = hero.createEl('textarea', { cls: 'ecn-edit-title', attr: {
      rows: '1', required: '', placeholder: t('Enter task description…', '输入任务描述…'), 'aria-label': t('Description', '任务描述'),
    } });
    title.value = this.existing ? editorTaskDescription(this.existing, this.controls?.settings.taskPrefix) : withoutTaskTags(this.initial.title);
    const times = hero.createDiv({ cls: 'ecn-edit-times' });
    const button = (cls: string, icon: string) => {
      const el = times.createEl('button', { cls, attr: { type: 'button' } });
      setIcon(el.createSpan(), icon);
      return { el, caption: el.createSpan() };
    };
    const date = button('ecn-date-trigger', 'calendar');
    const time = button('ecn-adjust-time', 'clock');
    const controls = this.controls;
    const initialLabels = controls?.settings.labels ?? defaultLabels(chinese);
    let selected: TimelineLabel | undefined;
    const tint = () => {
      const chosen = findLabel(taskTags(title.value), controls?.settings.labels ?? initialLabels) ?? selected;
      const p = chosen && paletteFor(chosen);
      applyPalette(hero, p ?? palettes[1]);
      hero.toggleClass('is-custom', !!chosen && !p);
      if (chosen && !p) applyLabelColor(hero, chosen);
    };
    title.addEventListener('input', tint);
    const readLabel = taskLabelPicker(form, initialLabels, taskTags(this.existing ?? this.initial.title),
      controls && { app: this.app, setLabels: controls.setLabels }, label => { selected = label; tint(); });
    this.scope.register(null, 'Escape', event => {
      if (!event.isComposing && !event.repeat && !readLabel.cancelInput()) this.close();
      return false;
    });
    const originalRepeat = this.existing ? fieldValue(this.existing, 'repeat').trim() : '';
    let schedule: TodoSchedule = { start: this.initial.start, end: this.initial.end };
    const repeat = taskRepeatEditor(form, this.app, originalRepeat, () => schedule.end?.date ?? taskDay(schedule));
    const refreshDates = (value: TodoSchedule) => {
      schedule = value;
      const { start, end } = value;
      const day = taskDay(value);
      const multiple = spansDates(value);
      const format = (s: string, weekday = false) => new Intl.DateTimeFormat(language, {
        year: s.slice(0, 4) === String(new Date().getFullYear()) ? undefined : 'numeric',
        month: 'short', day: 'numeric', weekday: weekday ? 'short' : undefined,
      }).format(calendarDate(s));
      date.caption.textContent = multiple ? format(day) + ' – ' + format(end!.date) :
        start || end ? format(day, true) : t('Set date', '选择日期');
      const a = start?.minute, b = endsAtMidnight(value) ? DAY_MINUTES : end?.minute;
      time.el.disabled = multiple;
      time.el.title = multiple ? t('Select a single day to edit time', '选回单日后可调整时段') : t('Adjust time', '调整时段');
      const days = multiple ? daysBetween(day, end!.date) + 1 : 1;
      time.caption.textContent = multiple ? t('All day · ' + days + ' days', '跨天 · 共 ' + days + ' 天') :
        a != null && b != null ? clock(a) + ' – ' + clock(b) : a != null ? t('Start ', '开始 ') + clock(a) :
          b != null ? t('Due ', '截止 ') + clock(b) : start || end ? t('All day', '全天') : t('Add time', '添加时段');
      repeat.refresh();
    };
    date.el.onclick = () => new TaskDayDialog(this.app, schedule, !!this.existing, refreshDates).open();
    time.el.onclick = () => {
      if (spansDates(schedule)) return;
      const day = taskDay(schedule);
      const b = endsAtMidnight(schedule) ? DAY_MINUTES : schedule.end?.minute;
      const start = Math.min(DAY_MINUTES - 1, schedule.start?.minute ?? (b ? Math.max(0, b - 30) : 540));
      const end = b != null && b > start ? b : Math.min(DAY_MINUTES, start + 30);
      new TaskRangeDialog(this.app, day, { start, end }, controls ?? { settings: defaults, schedule: () => [] },
        controls?.entry, range => refreshDates(timedSchedule(day, range))).open();
    };
    refreshDates(schedule);
    const error = form.createDiv({ cls: 'ecn-error', attr: { role: 'alert' } });
    const footer = form.createDiv({ cls: 'ecn-edit-actions' });
    if (this.remove) {
      const remove = footer.createEl('button', { cls: 'ecn-delete', attr: { type: 'button' } });
      setIcon(remove.createSpan(), 'trash-2');
      remove.createSpan({ text: t('Delete', '删除') });
      remove.addEventListener('click', () => new DeleteDialog(this.app, this.initial.title, async () => {
        await this.remove?.();
        this.close();
      }).open());
    }
    const cancel = footer.createEl('button', { text: t('Cancel', '取消'), cls: 'ecn-edit-cancel', attr: { type: 'button' } });
    cancel.addEventListener('click', () => this.close());
    const submit = footer.createEl('button', { cls: 'mod-cta', attr: { type: 'submit' } });
    submit.createSpan({ text: this.existing ? t('Save', '保存') : t('Add', '添加') });
    submit.createEl('kbd', { text: commandKey === 'Command' ? '⌘ ↵' : 'Ctrl ↵' });
    form.addEventListener('submit', (event) => { event.preventDefault(); void persist(); });
    form.addEventListener('keydown', (event) => {
      if (!event.isComposing && event.key === 'Enter' && (event.metaKey || event.altKey || event.ctrlKey)) {
        event.preventDefault();
        void persist();
      }
    });
    const persist = async () => {
      if (submit.disabled) return;
      error.textContent = '';
      const label = readLabel();
      const description = title.value.trim().replace(/\s*\n\s*/g, ' ');
      const typed = taskTags(description);
      if (!label || typed.length > 1 || (typed.length && label.changed && label.selected &&
          typed[0].toLowerCase() !== label.selected.toLowerCase())) {
        error.textContent = t('Choose or enter one valid label.', '请只选择或输入一个有效标签。');
        return;
      }
      const cleanTitle = typed.length ? withoutTaskTags(description) : description;
      const chosen = typed[0] ?? label.selected;
      // Unrelated edits leave legacy Markdown tags in their original locations.
      const tagsChanged = label.changed || typed.length > 0;
      const body = this.existing ? withoutTaskTags(this.initial.title) : cleanTitle;
      const draft: TaskEdit = {
        title: this.existing && !tagsChanged ? this.initial.title : [body, chosen && '#' + chosen].filter(Boolean).join(' '),
        editorDescription: this.existing ? cleanTitle : undefined,
        start: schedule.start, end: schedule.end,
        status: this.initial.status,
        replaceTagSuffixes: Boolean(this.existing && tagsChanged),
      };
      const valid = this.existing ? validateExistingTaskEdit({ ...draft, title: cleanTitle }) : validateNewTask(draft);
      if (!cleanTitle || !valid) {
        error.textContent = this.existing || dateOnly
          ? t('Enter a description and valid dates. The deadline must be on or after the start.', '请输入任务描述和有效日期。截止不得早于开始。')
          : t('Enter a description and an end time after the start.', '请输入任务描述，并让截止时间晚于开始时间。');
        return;
      }
      const extra: NonNullable<TaskEdit['extra']> = {};
      const recurrence = repeat.read();
      if (recurrence !== originalRepeat) extra.repeat = recurrence || null;
      submit.disabled = true;
      try {
        await readLabel.flush();
        await this.save({ ...draft, extra });
        this.close();
      } catch (failure) {
        error.textContent = failure instanceof Error ? failure.message : String(failure);
      } finally { submit.disabled = false; }
    };
    if (!this.existing) title.focus();
  }

  onClose() {
    this.contentEl.empty();
  }
}

export class CreateJournalDialog extends Modal {
  private accepted = false;

  constructor(app: App, private name: string, private period: JournalPeriod, private respond: (accepted: boolean) => void) {
    super(app);
  }

  onOpen() {
    const title = {
      day: t('New Daily Note', '创建日记？'),
      week: t('New Weekly Note', '创建周记？'),
      month: t('New Monthly Note', '创建月记？'),
      year: t('New Yearly Note', '创建年记？'),
    }[this.period];
    this.modalEl.setAttribute('aria-label', title);
    this.contentEl.createEl('h2', { text: title });
    this.contentEl.createEl('p', { text: t(`File ${this.name} does not exist. Would you like to create it?`, `「${this.name}」尚未创建。要创建这篇笔记吗？`) });
    const footer = this.contentEl.createDiv({ cls: 'modal-button-container' });
    footer.createEl('button', { type: 'button', text: t('Never mind', '取消') }).addEventListener('click', () => this.close());
    const create = footer.createEl('button', { type: 'button', text: t('Create', '创建'), cls: 'mod-cta' });
    create.addEventListener('click', () => {
      if (this.accepted) return;
      this.accepted = true;
      create.disabled = true;
      this.contentEl.setAttribute('aria-busy', 'true');
      this.respond(true);
    });
  }

  onClose() {
    this.contentEl.empty();
    if (!this.accepted) this.respond(false);
  }
}

export class DeleteDialog extends Modal {
  constructor(app: App, private taskTitle: string | string[], private confirm: () => Promise<void | boolean>) { super(app); }
  onOpen() {
    if (Array.isArray(this.taskTitle)) {
      const count = this.taskTitle.length;
      this.setTitle(t(`Delete ${count} tasks?`, `删除选中的 ${count} 项任务？`));
      const list = this.contentEl.createEl('ul');
      for (const title of this.taskTitle) list.createEl('li', { text: title });
      this.contentEl.createEl('p', { text: t('This removes these tasks from their Markdown notes.', '这会从 Markdown 笔记中删除以上任务。') });
    } else {
      this.setTitle(t('Delete task?', '删除任务？'));
      this.contentEl.createEl('p', { text: this.taskTitle });
      this.contentEl.createEl('p', { text: t('This removes the task line from its Markdown note.', '这会从 Markdown 笔记中删除这行任务。') });
    }
    const footer = this.contentEl.createDiv({ cls: 'modal-button-container' });
    footer.createEl('button', { text: t('Cancel', '取消') }).addEventListener('click', () => this.close());
    const button = footer.createEl('button', { text: t('Delete', '删除'), cls: 'mod-warning' });
    button.addEventListener('click', () => {
      button.disabled = true;
      void this.confirm().then(saved => { if (saved !== false) this.close(); }).catch((error: unknown) => {
        new Notice(error instanceof Error ? error.message : String(error));
      }).finally(() => { button.disabled = false; });
    });
  }
  onClose() { this.contentEl.empty(); }
}

export class TaskNoteNameDialog extends Modal {
  private name?: string;

  constructor(app: App, private respond: (name?: string) => void) { super(app); }

  onOpen() {
    this.setTitle(t('Enter Note Name', '输入笔记名称'));
    const form = this.contentEl.createEl('form');
    const input = form.createEl('input', { type: 'text', cls: 'ecn-dialog-input', attr: {
      required: '', placeholder: t('Task title is used as the alias', '请输入笔记名称(任务描述为笔记别名)'),
    } });
    const buttons = form.createDiv({ cls: 'modal-button-container' });
    buttons.createEl('button', { type: 'button', text: t('Cancel', '取消') }).addEventListener('click', () => this.close());
    buttons.createEl('button', { type: 'submit', cls: 'mod-cta', text: t('OK', '确定') });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      this.name = input.value.trim();
      if (this.name) this.close();
    });
    input.focus();
  }

  onClose() { this.contentEl.empty(); this.respond(this.name); }
}

let nextRangePopoverId = 0;

export class RangePopover {
  private form?: HTMLFormElement;
  private listeners?: AbortController;
  private saving = false;

  constructor(private anchor: HTMLElement, private range: Range, private usual: Range,
    private save: (range: Range, usual: Range) => Promise<void>, private dismissed: () => void) {}

  open(parent: HTMLElement, timeline: HTMLElement, openedWithMouse: boolean) {
    const title = t('Timeline display range', '时间线显示范围');
    const id = `ecn-range-${++nextRangePopoverId}`;
    const form = parent.createEl('form', { cls: 'ecn-range-popup', attr: {
      id, role: 'dialog', 'aria-labelledby': `${id}-title`, 'aria-busy': 'false',
    } });
    this.form = form;
    this.anchor.setAttribute('aria-expanded', 'true');
    this.anchor.setAttribute('aria-controls', id);
    const heading = form.createDiv({ cls: 'ecn-range-heading' });
    heading.createEl('h3', { text: title, attr: { id: `${id}-title` } });
    const closeLabel = t('Close settings', '关闭设置');
    const dismiss = heading.createEl('button', { cls: 'ecn-range-close clickable-icon', attr: { type: 'button', 'aria-label': closeLabel, title: closeLabel } });
    setIcon(dismiss, 'x');
    dismiss.addEventListener('click', () => this.close());

    const fields = form.createDiv({ cls: 'ecn-range-fields' });
    const select = (label: string, key: keyof Range, first: number) => {
      const field = fields.createEl('label', { text: label });
      const input = field.createEl('select', { attr: { name: key } });
      const regular = Array.from({ length: DAY_MINUTES / STEP }, (_, i) => first + i * STEP);
      const choices = [...new Set([...regular, this.range[key], this.usual[key]])].sort((a, b) => a - b);
      for (const minute of choices) input.createEl('option', { value: String(minute), text: clock(minute) });
      input.value = String(this.range[key]);
      return input;
    };
    const start = select(t('Start time', '开始时间'), 'start', 0);
    const end = select(t('End time', '结束时间'), 'end', STEP);
    const presets = form.createDiv({ cls: 'ecn-range-presets', attr: { role: 'group', 'aria-label': t('Time presets', '快捷时段') } });
    const actions = form.createDiv({ cls: 'ecn-range-actions' });
    const summary = actions.createDiv({ cls: 'ecn-range-summary' });
    const duration = summary.createEl('output');
    const error = summary.createEl('p', { cls: 'ecn-range-error', attr: { id: `${id}-error`, role: 'status' } });
    const button = actions.createEl('button', { cls: 'ecn-range-save', attr: { type: 'submit' } });
    const read = () => saneRange({ start: Number(start.value), end: Number(end.value) });
    const choices = [
      { range: this.usual, button: presets.createEl('button', { text: `${t('Usual', '常用')} ${clock(this.usual.start)}–${clock(this.usual.end)}`, attr: { type: 'button' } }) },
      { range: allDay, button: presets.createEl('button', { text: t('All day', '全天'), attr: { type: 'button' } }) },
    ];
    const update = (message = '') => {
      const range = read();
      const length = range ? range.end - range.start : 0;
      const hours = Math.floor(length / 60);
      const minutes = length % 60;
      const amount = [hours && t(`${hours}h`, `${hours} 小时`), minutes && t(`${minutes}m`, `${minutes} 分钟`)].filter(Boolean).join(' ');
      duration.value = t(`Shows ${amount}`, `显示 ${amount}`);
      error.textContent = message || (range ? '' : t('End time must be after start time', '结束时间需晚于开始时间'));
      error.hidden = !error.textContent;
      duration.hidden = !error.hidden;
      if (range) { end.removeAttribute('aria-invalid'); end.removeAttribute('aria-describedby'); }
      else { end.setAttribute('aria-invalid', 'true'); end.setAttribute('aria-describedby', error.id); }
      form.setAttribute('aria-busy', String(this.saving));
      button.textContent = this.saving ? t('Saving', '保存中') : t('Save', '保存');
      button.disabled = this.saving || !range;
      for (const control of [start, end, dismiss]) control.disabled = this.saving;
      for (const choice of choices) {
        choice.button.disabled = this.saving;
        choice.button.setAttribute('aria-pressed', String(choice.range.start === range?.start && choice.range.end === range.end));
      }
    };
    for (const field of [start, end]) field.addEventListener('change', () => update());
    for (const choice of choices) choice.button.addEventListener('click', () => {
      start.value = String(choice.range.start);
      end.value = String(choice.range.end);
      update();
    });
    const commit = async () => {
      const range = read();
      if (!range || this.saving) return;
      this.saving = true;
      update();
      try {
        await this.save(range, range.start === 0 && range.end === DAY_MINUTES ? this.usual : range);
      } catch (failure) {
        this.saving = false;
        update(t('Could not save. Try again.', '保存失败，请重试'));
        console.error('EssorN Calendar could not save the timeline display range.', failure);
        return;
      }
      this.saving = false;
      this.close();
    };
    form.addEventListener('submit', (event) => { event.preventDefault(); void commit(); });
    update();
    this.watchDismissal(form, parent, timeline, openedWithMouse);
    start.focus({ preventScroll: true });
  }

  private watchDismissal(form: HTMLFormElement, parent: HTMLElement, timeline: HTMLElement, openedWithMouse: boolean) {
    this.listeners = new AbortController();
    const { signal } = this.listeners;
    const { doc, win } = form;
    const capture = { signal, capture: true };
    let outsideTimer: number | undefined;
    const stopTimer = () => {
      win.clearTimeout(outsideTimer);
      outsideTimer = undefined;
    };
    const startTimer = () => {
      if (outsideTimer !== undefined || this.saving) return;
      outsideTimer = win.setTimeout(() => {
        outsideTimer = undefined;
        this.close(parent.contains(doc.activeElement));
      }, 3000);
    };
    signal.addEventListener('abort', stopTimer, { once: true });
    const track = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return;
      if (form.contains(event.target as Node)) stopTimer();
      else startTimer();
    };
    const dismiss = (event: MouseEvent) => {
      const target = event.target as Node;
      if (parent.contains(target)) {
        if (form.contains(target)) stopTimer();
        return;
      }
      if (event.button === 0 && timeline.contains(target)) {
        event.preventDefault();
        event.stopPropagation();
        if (event.type === 'pointerdown') return;
      }
      this.close(false);
    };
    doc.addEventListener('pointerdown', dismiss, capture);
    doc.addEventListener('click', dismiss, capture);
    doc.addEventListener('pointerover', track, capture);
    doc.addEventListener('pointermove', track, capture);
    doc.addEventListener('pointerout', (event) => {
      if (event.pointerType !== 'mouse' || event.relatedTarget) return;
      const { left, right, top, bottom } = form.getBoundingClientRect();
      if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) startTimer();
    }, capture);
    doc.addEventListener('focusin', (event) => { if (!parent.contains(event.target as Node)) this.close(false); }, { signal });
    parent.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      this.close();
    }, { signal });
    if (openedWithMouse && !form.matches(':hover')) startTimer();
  }

  close(focus = true, force = false) {
    const form = this.form;
    if (!form || (this.saving && !force)) return;
    this.form = undefined;
    this.listeners?.abort();
    this.listeners = undefined;
    form.remove();
    this.anchor.setAttribute('aria-expanded', 'false');
    this.anchor.removeAttribute('aria-controls');
    if (focus && this.anchor.isConnected) this.anchor.focus({ preventScroll: true });
    this.dismissed();
  }
}
