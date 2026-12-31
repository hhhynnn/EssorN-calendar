import { Modal, Scope, setIcon, type App } from 'obsidian';
import { language, t } from './labels.ts';
import type { Entry } from './layout.ts';
import { editorTaskDescription, inheritedTitle } from './markdown.ts';
import type { TaskStore } from './store.ts';
import { documentChips } from './task-document-ui.ts';
import { bindTaskSave, setTitleHint, titleDraft } from './task-editor-save.ts';
import { spansDates, taskDay, TaskDayDialog, TaskRangeDialog, taskTimeCaption, taskTimeControl } from './task-date-picker.ts';
import { calendarDate, clamp } from './time.ts';
import type { ScheduleSource } from './time-range-picker.ts';
import { sameSchedule, timedSchedule, type TodoSchedule } from './todos.ts';

export type EditAnchor = HTMLElement | MouseEvent;

function anchorRect(anchor?: EditAnchor) {
  if (!anchor) return;
  if ('getBoundingClientRect' in anchor) return anchor.getBoundingClientRect();
  const target = anchor.target as Element | null;
  return target?.closest?.('.ecn-card, .em-task, .ecn-todo-row, .etl-card')?.getBoundingClientRect()
    ?? new DOMRect(anchor.clientX, anchor.clientY);
}

/** Edit one scheduled child. All writes use the entry's original file. */
export class SubtaskDialog extends Modal {
  private rect?: DOMRect;
  private observer?: ResizeObserver;
  private blankClick?: ReturnType<typeof bindTaskSave>;

  constructor(app: App, private entry: Entry, private source: ScheduleSource, private store: TaskStore, anchor?: EditAnchor,
    private expand?: (name: string, schedule: TodoSchedule | undefined, entry: Entry, removedDocuments: string[]) => void) {
    super(app);
    this.scope = new Scope(this.scope);
    this.rect = anchorRect(anchor);
  }

  private position = () => {
    const rect = this.rect;
    if (!rect) return;
    const { win, offsetWidth: width, offsetHeight: height } = this.modalEl;
    const below = rect.bottom + 7, above = rect.top - height - 7;
    const y = below + height <= win.innerHeight - 8 || above < 8 ? below : above;
    this.modalEl.style.left = clamp(rect.left, 8, Math.max(8, win.innerWidth - width - 8)) + 'px';
    this.modalEl.style.top = clamp(y, 8, Math.max(8, win.innerHeight - height - 8)) + 'px';
  };

  override open() {
    super.open();
    // Obsidian may focus the expand button after onOpen.
    const title = this.contentEl.querySelector<HTMLInputElement>('.ecn-quick-title');
    title?.focus({ preventScroll: true });
    title?.select();
  }

  onOpen() {
    const { store, source } = this;
    let entry = this.entry;
    const { task, slot } = entry;
    const prefix = source.settings.taskPrefix;
    const parent = store.parentOf(entry);
    this.setTitle(t('Edit subtask', '编辑子任务'));
    this.containerEl.addClass('ecn-quick-layer');
    this.modalEl.addClasses(['ecn-modal', 'ecn-task-modal', 'ecn-quick-child']);
    const form = this.contentEl.createEl('form', { cls: 'ecn-task-form' });
    const ref = form.createDiv({ cls: 'ecn-parent-ref' });
    setIcon(ref.createSpan({cls:'ecn-inline-icon'}), 'corner-down-right');
    ref.createSpan({text: parent ? editorTaskDescription(parent, prefix, true) : t('Subtask', '子任务')});
    const title = form.createEl('input', { cls:'ecn-quick-title', attr: {
      type: 'text', 'aria-label': t('Subtask title', '子任务标题'),
    }});
    const titleBaseline = () => {
      const name = editorTaskDescription(entry.task, prefix, true);
      const hint = entry.slot ? name : inheritedTitle(entry.task, store.parentOf(entry), prefix);
      setTitleHint(title, hint, t('Task name', '任务名'));
      return hint ? '' : name;
    };
    let original = titleBaseline();
    title.value = original;
    const fields = form.createDiv({ cls: 'ecn-edit-times' });
    const date = fields.createEl('button', { attr: {type: 'button'} });
    setIcon(date.createSpan({cls:'ecn-inline-icon'}), 'calendar');
    const dateCaption = date.createSpan();
    let initial: TodoSchedule = slot ? timedSchedule(slot.date, slot) : { start: task.start, end: task.end };
    let schedule: TodoSchedule = initial;
    const time = taskTimeControl(fields, () => schedule, next => display(next));
    const format = new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric' });
    const display = (next: TodoSchedule) => {
      schedule = next;
      dateCaption.textContent = next.start || next.end ? format.format(calendarDate(taskDay(next))) +
        (spansDates(next) ? ' – ' + format.format(calendarDate(next.end!.date)) : '') : t('Set date', '选择日期');
      time.el.disabled = spansDates(next);
      time.showClear(next.start?.minute != null || next.end?.minute != null);
      time.caption.textContent = taskTimeCaption(next);
    };
    display(initial);
    date.onclick = () => new TaskDayDialog(this.app, schedule, true, display).open();
    time.el.onclick = () => {
      new TaskRangeDialog(this.app, schedule, source, entry, (range, day) => display(timedSchedule(day, range))).open();
    };
    const documents = documentChips(form, store, entry, open => this.blankClick?.navigate(open));
    if (this.expand) {
      const label = t('More options for this subtask', '编辑子任务标签和重复规则');
      const expand = ref.createEl('button', {cls:'ecn-quick-expand', attr:{type:'button', 'aria-label':label, title:label}});
      setIcon(expand, 'maximize-2');
      expand.onclick = () => {
        this.close();
        this.expand?.(title.value, sameSchedule(schedule, initial) ? undefined : schedule, entry, documents.removed);
      };
    }
    const error = form.createDiv({ cls: 'ecn-error', attr: {role:'alert'} });
    const footer = form.createDiv({cls:'ecn-edit-actions'});
    const remove = footer.createEl('button', {cls:'ecn-child-remove', attr:{type:'button'}});
    const name = remove.createSpan();
    const caption = remove.createSpan();
    let deleted = false;
    const showDelete = () => {
      setIcon(name, deleted ? 'undo-2' : 'trash-2');
      caption.textContent = deleted ? t('Undo removal', '撤销删除') : t('Delete this item', '删除此项');
      form.toggleClass('is-removed', deleted);
      title.disabled = date.disabled = time.clear.disabled = deleted;
      time.el.disabled = deleted || spansDates(schedule);
      error.empty();
    };
    showDelete();
    remove.onclick = () => {
      deleted = !deleted;
      showDelete();
      save.textContent = deleted ? t('Confirm deletion', '确认删除') : t('Save', '保存');
    };
    footer.createEl('button', {cls:'ecn-edit-cancel', text:t('Cancel', '取消'), attr:{type:'button'}}).onclick = () => this.close();
    const save = footer.createEl('button', {cls:'mod-cta', text:t('Save', '保存'), attr:{type:'submit'}});
    const changed = () => deleted || !!documents.removed.length || titleDraft(title) !== original || !sameSchedule(schedule, initial);
    const persist = async (keepOpen = false) => {
      if (save.disabled) return;
      save.disabled = remove.disabled = true;
      error.empty();
      try {
        if (deleted) {
          if (entry.slot) await store.placeAllDay(entry, entry.slot.date, null);
          else await store.delete(entry);
        } else if (changed()) {
          const name = titleDraft(title), submitted = schedule, input = title.value;
          await store.editSubtask(entry, name, sameSchedule(submitted, initial) ? undefined : submitted,
            keepOpen ? saved => { entry = this.entry = saved; documents.saved(saved); } : undefined, [...documents.removed]);
          if (keepOpen) {
            original = titleBaseline();
            if (title.value === input && name !== original) title.value = original;
          }
          initial = submitted;
        }
        if (!keepOpen || deleted) this.close();
        return true;
      } catch (e) {
        error.textContent = e instanceof Error ? e.message : String(e);
      } finally { save.disabled = remove.disabled = false; }
    };
    form.onsubmit = event => { event.preventDefault(); void persist(); };
    this.blankClick = bindTaskSave(this, form, save, { title, save: persist, changed, saving: () => save.disabled, removing: () => deleted });
    title.onkeydown = event => {
      if (event.defaultPrevented || event.key !== 'Enter' || event.isComposing || event.repeat) return;
      event.preventDefault();
      form.requestSubmit();
    };
    this.scope.register(null, 'Escape', event => {
      if (!event.isComposing && !event.repeat) this.close();
      return false;
    });
    if (this.rect) {
      this.modalEl.addClass('is-anchored');
      this.observer = new ResizeObserver(this.position);
      this.observer.observe(this.modalEl);
      this.modalEl.win.addEventListener('resize', this.position);
      this.position();
    }
  }

  onClose() {
    this.blankClick?.abort();
    this.observer?.disconnect();
    this.modalEl.win.removeEventListener('resize', this.position);
    this.contentEl.empty();
  }
}
