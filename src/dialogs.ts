import { Modal, Notice, Setting } from 'obsidian';
import type { App, ButtonComponent } from 'obsidian';
import { commandKey, t } from './labels.ts';
import { fieldValue, validateDraft } from './markdown.ts';
import type { Draft, ExtraField, Task } from './markdown.ts';
import { allDay, saneRange } from './settings.ts';
import { clock, parseStamp, writeStamp } from './time.ts';
import type { Range, Stamp } from './time.ts';

export const statuses = [
  [' ', 'To do', '待办'], ['x', 'Done', '已完成'], ['/', 'In progress', '进行中'],
  ['!', 'Important', '重要'], ['?', 'Question', '有疑问'], ['-', 'Cancelled', '已取消'], ['n', 'Started', '已开始'],
] as const;

export class TaskDialog extends Modal {
  constructor(app: App, private initial: Draft, private save: (draft: Draft) => Promise<void>,
    private existing?: Task, private remove?: () => Promise<void>) { super(app); }

  onOpen() {
    this.setTitle(this.existing ? t('Edit task', '编辑任务') : t('New task', '添加任务'));
    this.modalEl.addClass('ecn-modal');
    const form = this.contentEl.createEl('form', { cls: 'ecn-task-form' });
    const titleLabel = form.createEl('label', { cls: 'ecn-field', text: t('Task description', '任务描述') });
    const title = titleLabel.createEl('textarea', { attr: { rows: '2', required: '', placeholder: t('What are you planning?', '要安排什么？') } });
    const tagLabel = form.createEl('label', { cls: 'ecn-field', text: t('Tags', '任务标签') });
    const tags = tagLabel.createEl('input', { type: 'text', attr: { placeholder: '#work #meeting' } });
    const tagPattern = /(^|\s)(#[\p{L}\p{N}_/-]+)/gu;
    tags.value = [...this.initial.title.matchAll(tagPattern)].map((match) => match[2]).join(' ');
    title.value = this.initial.title.replace(tagPattern, (_, lead: string) => lead).replace(/[ \t]{2,}/g, ' ').trim();

    const when = form.createDiv({ cls: 'ecn-when' });
    const start = this.stampInputs(when, t('Start', '开始'), this.initial.start);
    const end = this.stampInputs(when, t('End', '截止'), this.initial.end);
    start.date.addEventListener('change', () => {
      if (this.initial.start.date === this.initial.end.date || end.date.value < start.date.value) end.date.value = start.date.value;
    });

    const statusLabel = form.createEl('label', { cls: 'ecn-field', text: t('Status', '状态') });
    const status = statusLabel.createEl('select');
    for (const [value, en, zh] of statuses) status.createEl('option', { value, text: t(en, zh) });
    const initialStatus = this.initial.status === 'X' ? 'x' : this.initial.status;
    if (!statuses.some(([value]) => value === initialStatus)) status.createEl('option', { value: initialStatus, text: `[${initialStatus}]` });
    status.value = initialStatus;

    const details = form.createEl('details', { cls: 'ecn-task-extras' });
    details.createEl('summary', { text: t('More task fields', '更多任务字段') });
    const extras = new Map<ExtraField, { input: HTMLInputElement; initial: string }>();
    const definitions = [
      ['created', 'Created', '创建'], ['scheduled', 'Scheduled', '计划'], ['completion', 'Completed', '完成'],
      ['cancelled', 'Cancelled', '取消'], ['repeat', 'Recurrence rule', '重复规则'],
    ] as const;
    for (const [field, en, zh] of definitions) {
      const label = details.createEl('label', { cls: 'ecn-field', text: t(en, zh) });
      const input = label.createEl('input', { type: 'text', attr: { placeholder: field === 'repeat' ? 'every week' : 'YYYY-MM-DD HH:mm' } });
      input.value = this.existing ? fieldValue(this.existing, field) : '';
      extras.set(field, { input, initial: input.value });
    }
    const error = form.createDiv({ cls: 'ecn-error', attr: { role: 'alert' } });
    const footer = form.createDiv({ cls: 'modal-button-container' });
    if (this.remove) {
      const remove = footer.createEl('button', { text: t('Delete', '删除'), type: 'button', cls: 'mod-warning ecn-delete' });
      remove.addEventListener('click', () => new DeleteDialog(this.app, this.initial.title, async () => {
        await this.remove?.();
        this.close();
      }).open());
    }
    const cancel = footer.createEl('button', { text: t('Cancel', '取消'), type: 'button' });
    cancel.addEventListener('click', () => this.close());
    const submit = footer.createEl('button', { text: this.existing ? t('Save', '保存') : t('Add', '添加'), type: 'submit', cls: 'mod-cta' });
    form.addEventListener('submit', (event) => { event.preventDefault(); void persist(); });
    form.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && (event.metaKey || event.altKey || event.ctrlKey)) {
        event.preventDefault();
        void persist();
      }
    });
    const persist = async () => {
      if (submit.disabled) return;
      error.textContent = '';
      const readStamp = ({ date, time }: typeof start) => parseStamp(`${date.value} ${time.value}`);
      const from = readStamp(start);
      const to = readStamp(end);
      const cleanTitle = title.value.trim().replace(/\s*\n\s*/g, ' ');
      const tagsText = [...new Set(tags.value.trim().split(/[\s,，]+/).filter(Boolean)
        .map((tag) => tag.startsWith('#') ? tag : `#${tag}`))].join(' ');
      const draft = from && to ? {
        title: [cleanTitle, tagsText].filter(Boolean).join(' '), start: from, end: to, status: status.value,
      } : null;
      if (!cleanTitle || !draft || !validateDraft(draft)) {
        error.textContent = t('Enter a description and an end time after the start.', '请输入任务描述，并让截止时间晚于开始时间。');
        return;
      }
      const extra: NonNullable<Draft['extra']> = {};
      for (const [field, { input, initial }] of extras) {
        const value = input.value.trim();
        if (value === initial) continue;
        const stamp = value && field !== 'repeat' ? parseStamp(value) : null;
        if (value && field !== 'repeat' && !stamp) {
          error.textContent = t('Use YYYY-MM-DD or YYYY-MM-DD HH:mm for the extra dates.', '其他日期请使用 YYYY-MM-DD 或 YYYY-MM-DD HH:mm。');
          details.open = true;
          input.focus();
          return;
        }
        extra[field] = stamp ? writeStamp(stamp) : value || null;
      }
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

  private stampInputs(parent: HTMLElement, title: string, value: Stamp) {
    const group = parent.createDiv({ cls: 'ecn-field' });
    group.createSpan({ text: title });
    const row = group.createDiv({ cls: 'ecn-stamp' });
    const date = row.createEl('input', { type: 'date', value: value.date, attr: { 'aria-label': title + ' ' + t('date', '日期') } });
    const time = row.createEl('input', { type: 'text', value: clock(value.minute ?? 0), attr: {
      'aria-label': title + ' ' + t('time', '时间'), placeholder: 'HH:mm', inputmode: 'numeric', maxlength: '5',
    } });
    return { date, time };
  }

  onClose() { this.contentEl.empty(); }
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

export class RangeDialog extends Modal {
  constructor(app: App, private range: Range, private usual: Range,
    private save: (range: Range, usual: Range) => Promise<void>, private updateView: () => void) { super(app); }
  onOpen() {
    this.modalEl.addClass('ecn-modal');
    this.setTitle(t('Timeline hours', '时间线显示范围'));
    const fields = this.contentEl.createDiv({ cls: 'ecn-when' });
    const choices = [...new Set([...Array.from({ length: 97 }, (_, i) => i * 15), this.range.start, this.range.end, this.usual.start, this.usual.end])].sort((a, b) => a - b);
    const select = (label: string, value: number) => {
      const field = fields.createEl('label', { cls: 'ecn-field', text: label });
      const input = field.createEl('select');
      for (const minute of choices) input.createEl('option', { value: String(minute), text: clock(minute) });
      input.value = String(value);
      return input;
    };
    const start = select(t('Start time', '开始时间'), this.range.start);
    const end = select(t('End time', '结束时间'), this.range.end);
    const use = ({ start: from, end: to }: Range) => { start.value = String(from); end.value = String(to); };
    const presets = this.contentEl.createDiv({ cls: 'ecn-presets' });
    const quick = (title: string, range: Range) => presets.createEl('button', { text: title }).addEventListener('click', () => use(range));
    quick(t('All day', '全天'), allDay);
    quick(`${t('Usual', '常用')} ${clock(this.usual.start)}–${clock(this.usual.end)}`, this.usual);
    const remember = this.contentEl.createEl('label', { cls: 'ecn-remember' });
    const checkbox = remember.createEl('input', { type: 'checkbox' });
    remember.appendText(t('Save as usual hours', '设为常用范围'));
    const error = this.contentEl.createDiv({ cls: 'ecn-error', attr: { role: 'alert' } });
    const commit = async (button: ButtonComponent) => {
      const range = saneRange({ start: Number(start.value), end: Number(end.value) });
      if (!range) { error.textContent = t('Choose at least 15 minutes.', '显示范围至少需要 15 分钟。'); return; }
      button.setDisabled(true);
      try {
        await this.save(range, checkbox.checked ? range : this.usual);
        this.close();
        this.updateView();
      } catch (failure) {
        error.textContent = failure instanceof Error ? failure.message : String(failure);
        button.setDisabled(false);
      }
    };
    new Setting(this.contentEl).addButton((button) => button.setButtonText(t('Cancel', '取消')).onClick(() => this.close()))
      .addButton((button) => button.setButtonText(t('Save', '保存')).setCta().onClick(() => { void commit(button); }));
    start.focus();
  }
  onClose() { this.contentEl.empty(); }
}

export function gestureHelp(done: boolean): string {
  return t(
    `${done ? 'Click to reopen' : 'Click to complete'} · Double-click to edit · ${commandKey}+double-click to open note\nDrag empty space to add · ${commandKey}+drag or hold Alt and drag to move · Drag an edge to resize`,
    `${done ? '单击取消完成' : '单击完成'} · 双击编辑 · ${commandKey}+双击跳转笔记\n拖动空白处新增 · ${commandKey}+拖动或 Alt+长按后拖动移动 · 拖动边缘调整时间`,
  );
}
