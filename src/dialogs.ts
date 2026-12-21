import { Modal, Notice, setIcon } from 'obsidian';
import type { App } from 'obsidian';
import { chinese, commandKey, t } from './labels.ts';
import { editorTaskDescription, fieldValue, taskTags, validateDraft, validateExistingTaskEdit, withoutTaskTags } from './markdown.ts';
import type { ExtraField, Task, TaskEdit } from './markdown.ts';
import { allDay, defaultLabels, formatLabels, parseLabelText, saneRange } from './settings.ts';
import type { TimelineLabel } from './settings.ts';
import type { JournalPeriod } from './store.ts';
import { TaskDatePicker } from './task-date-picker.ts';
import { taskLabelPicker } from './task-label.ts';
import { taskRepeatEditor } from './task-repeat-editor.ts';
import { DAY_MINUTES, STEP, clock, parseStamp, writeStamp } from './time.ts';
import type { Range, Stamp } from './time.ts';

export const statuses = [
  [' ', 'To do', '待办'], ['x', 'Done', '已完成'], ['/', 'In progress', '进行中'],
  ['!', 'Important', '重要'], ['?', 'Question', '有疑问'], ['-', 'Cancelled', '已取消'], ['n', 'Started', '已开始'],
] as const;

export class TaskDialog extends Modal {
  private datePickers: TaskDatePicker[] = [];

  constructor(app: App, private initial: TaskEdit, private save: (draft: TaskEdit) => Promise<void>,
    private existing?: Task, private remove?: () => Promise<void>, private labels: readonly TimelineLabel[] = defaultLabels(chinese)) { super(app); }

  onOpen() {
    this.setTitle(this.existing ? t('Edit task', '编辑任务') : t('New task', '创建新任务'));
    this.modalEl.addClasses(['ecn-modal', 'ecn-task-modal']);
    const form = this.contentEl.createEl('form', { cls: 'ecn-task-form' });
    const titleLabel = form.createEl('label', { cls: 'ecn-field' });
    const caption = titleLabel.createSpan({ cls: 'ecn-field-caption' });
    caption.createSpan({ text: t('Task description', '任务描述') });
    caption.createSpan({ cls: 'ecn-submit-hint', text: t(`${commandKey} + Enter to save`, `按 ${commandKey} + Enter 提交`) });
    const title = titleLabel.createEl('textarea', { attr: { rows: '2', required: '', placeholder: t('Enter task description…', '输入任务描述…') } });
    const readLabel = taskLabelPicker(form, this.labels, taskTags(this.existing ?? this.initial.title));
    title.value = this.existing ? editorTaskDescription(this.existing) : withoutTaskTags(this.initial.title);

    const dates = form.createEl('fieldset', { cls: 'ecn-dates' });
    dates.createEl('legend', { text: t('Dates', '日期设置') });
    const when = dates.createDiv({ cls: 'ecn-when' });
    const dateInput = (label: string, value: Stamp | null, changed?: (stamp: Stamp | null) => void) => {
      const field = when.createDiv({ cls: 'ecn-field' });
      field.createSpan({ text: label });
      const picker = new TaskDatePicker(field, label, value, this.app, this.scope, changed);
      this.datePickers.push(picker);
      return picker;
    };
    const extras = new Map<ExtraField, { picker: TaskDatePicker; initial: string | null }>();
    const optionalDate = (field: 'completion' | 'cancelled', label: string) => {
      const raw = this.existing ? fieldValue(this.existing, field) : '';
      const value = parseStamp(raw);
      extras.set(field, { picker: dateInput(label, value), initial: value && writeStamp(value) });
    };
    const start = dateInput(t('🛫 Start', '🛫 开始'), this.initial.start, (stamp) => {
      const due = end.read().stamp;
      if (!this.existing && stamp && due &&
          (this.initial.start?.date === this.initial.end?.date || due.date < stamp.date)) {
        end.setValue({ ...due, date: stamp.date });
      }
    });
    const end = dateInput(t('📅 End', '📅 截止'), this.initial.end);
    optionalDate('completion', t('✅ Completed', '✅ 完成'));
    optionalDate('cancelled', t('❌ Cancelled', '❌ 取消'));

    const originalRepeat = this.existing ? fieldValue(this.existing, 'repeat').trim() : '';
    const repeat = taskRepeatEditor(form, originalRepeat);
    const taskOptions = form.createDiv({ cls: 'ecn-when' });
    const statusLabel = taskOptions.createEl('label', { cls: 'ecn-field', text: t('Status', '状态') });
    const status = statusLabel.createEl('select');
    for (const [value, en, zh] of statuses) status.createEl('option', { value, text: t(en, zh) });
    const initialStatus = this.initial.status === 'X' ? 'x' : this.initial.status;
    if (!statuses.some(([value]) => value === initialStatus)) status.createEl('option', { value: initialStatus, text: `[${initialStatus}]` });
    status.value = initialStatus;

    const error = form.createDiv({ cls: 'ecn-error', attr: { role: 'alert' } });
    const footer = form.createDiv({ cls: 'modal-button-container' });
    if (this.remove) {
      const remove = footer.createEl('button', { text: t('Delete', '删除'), cls: 'mod-warning ecn-delete', attr: { type: 'button' } });
      remove.addEventListener('click', () => new DeleteDialog(this.app, this.initial.title, async () => {
        await this.remove?.();
        this.close();
      }).open());
    }
    const cancel = footer.createEl('button', { text: t('Cancel', '取消'), attr: { type: 'button' } });
    cancel.addEventListener('click', () => this.close());
    const submit = footer.createEl('button', { text: this.existing ? t('Save', '保存') : t('Add', '添加'), cls: 'mod-cta', attr: { type: 'submit' } });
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
      const from = start.read();
      const to = end.read();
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
        start: from.stamp, end: to.stamp,
        status: status.value === initialStatus ? this.initial.status : status.value,
        replaceTagSuffixes: Boolean(this.existing && tagsChanged),
      };
      const valid = this.existing ? validateExistingTaskEdit({ ...draft, title: cleanTitle }) : validateDraft(draft);
      if (!cleanTitle || !valid || !from.valid || !to.valid) {
        error.textContent = this.existing
          ? t('Enter a description and valid dates. The deadline must be on or after the start.', '请输入任务描述和有效日期。截止不得早于开始。')
          : t('Enter a description and an end time after the start.', '请输入任务描述，并让截止时间晚于开始时间。');
        return;
      }
      const extra: NonNullable<TaskEdit['extra']> = {};
      for (const [field, { picker, initial }] of extras) {
        const { stamp, valid } = picker.read();
        if (!valid) {
          error.textContent = t('Use YYYY-MM-DD or YYYY-MM-DD HH:mm for the extra dates.', '其他日期请使用 YYYY-MM-DD 或 YYYY-MM-DD HH:mm。');
          return;
        }
        const value = stamp && writeStamp(stamp);
        if (value !== initial) extra[field] = value;
      }
      const recurrence = repeat.read();
      if (!recurrence.valid) {
        error.textContent = t('Enter a valid recurrence rule.', '请输入有效的重复规则。');
        return;
      }
      if (recurrence.value !== originalRepeat) extra.repeat = recurrence.value || null;
      submit.disabled = true;
      try {
        await this.save({ ...draft, extra });
        this.close();
      } catch (failure) {
        error.textContent = failure instanceof Error ? failure.message : String(failure);
      } finally { submit.disabled = false; }
    };
    if (!this.existing) title.focus();
  }

  onClose() {
    for (const picker of this.datePickers) picker.close();
    this.datePickers.length = 0;
    this.contentEl.empty();
  }
}

export class CreateJournalDialog extends Modal {
  private accepted = false;

  constructor(app: App, private name: string, private period: JournalPeriod, private respond: (accepted: boolean) => void) {
    super(app);
  }

  onOpen() {
    const title = this.period === 'day' ? t('New Daily Note', '创建日记？') : t('New Weekly Note', '创建周记？');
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
  constructor(app: App, private taskTitle: string, private confirm: () => Promise<void>) { super(app); }
  onOpen() {
    this.setTitle(t('Delete task?', '删除任务？'));
    this.contentEl.createEl('p', { text: this.taskTitle });
    this.contentEl.createEl('p', { text: t('This removes the task line from its Markdown note.', '这会从 Markdown 笔记中删除这行任务。') });
    const footer = this.contentEl.createDiv({ cls: 'modal-button-container' });
    footer.createEl('button', { text: t('Cancel', '取消') }).addEventListener('click', () => this.close());
    const button = footer.createEl('button', { text: t('Delete', '删除'), cls: 'mod-warning' });
    button.addEventListener('click', () => {
      button.disabled = true;
      void this.confirm().then(() => this.close()).catch((error: unknown) => {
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

export class TimelineLabelsDialog extends Modal {
  constructor(app: App, private labels: readonly TimelineLabel[], private save: (labels: TimelineLabel[]) => Promise<void>) { super(app); }

  onOpen() {
    this.setTitle(t('Edit labels', '编辑标签'));
    const form = this.contentEl.createEl('form');
    const input = form.createEl('textarea', { cls: 'ecn-dialog-input', attr: {
      rows: '6', 'aria-label': t('Timeline labels', '时间线标签'), placeholder: '#task #557FBA',
    } });
    input.value = formatLabels(this.labels);
    const error = form.createDiv({ cls: 'ecn-error', attr: { role: 'alert' } });
    const buttons = form.createDiv({ cls: 'modal-button-container' });
    buttons.createEl('button', { type: 'button', text: t('Cancel', '取消') }).addEventListener('click', () => this.close());
    const submit = buttons.createEl('button', { type: 'submit', cls: 'mod-cta', text: t('Save', '保存') });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const labels = parseLabelText(input.value);
      if (!labels) { error.textContent = t('Enter a tag and a color such as #task #557FBA.', '请按「#任务 #557FBA」的格式每行填写一个标签。'); return; }
      submit.disabled = true;
      void this.save(labels).then(() => this.close()).catch((failure: unknown) => {
        error.textContent = failure instanceof Error ? failure.message : String(failure);
      }).finally(() => { submit.disabled = false; });
    });
  }

  onClose() { this.contentEl.empty(); }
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
