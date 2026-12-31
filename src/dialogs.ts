import { Modal, Notice, Scope, setIcon } from 'obsidian';
import type { App } from 'obsidian';
import { chinese, language, saveAndCloseShortcut, saveShortcut, t } from './labels.ts';
import { editorTaskDescription, fieldValue, inheritedTitle, taskTags, validateNewTask, validateExistingTaskEdit, withoutTaskTags } from './markdown.ts';
import type { ChildEdit, Task, TaskEdit } from './markdown.ts';
import { isCancelled, isDone, withoutTaskPrefix } from './markdown.ts';
import { childName, childTitle, hasSchedule, legacyChildren, renameChild } from './subtasks.ts';
import { AllDayGesture } from './all-day-drag.ts';
import { allDay, defaultLabels, defaults, saneRange } from './settings.ts';
import type { Settings, TimelineLabel } from './settings.ts';
import { slots } from './slots.ts';
import { SubtaskDialog, type EditAnchor } from './subtask-dialog.ts';
import type { JournalPeriod, OnTaskSaved, TaskStore } from './store.ts';
import { daysBetween } from './recurrence.ts';
import { opensOnTimeline, pickerEnd } from './time-selection.ts';
import { sameSchedule, timedSchedule, type TodoSchedule } from './todos.ts';
import type { Entry } from './layout.ts';
import type { ScheduleSource } from './time-range-picker.ts';
import { pickTodoDate, spansDates, taskDay, TaskDayDialog, TaskRangeDialog, taskTimeCaption, taskTimeControl } from './task-date-picker.ts';
import { taskLabelPicker } from './task-label.ts';
import { documentChips } from './task-document-ui.ts';
import { bindTaskSave, setTitleHint, titleDraft } from './task-editor-save.ts';
import { taskRepeatEditor } from './task-repeat-editor.ts';
import { DAY_MINUTES, STEP, calendarDate, clock, parseStamp } from './time.ts';
import type { Range } from './time.ts';

export interface DeletionHost {
  settings: Settings;
  setConfirmTaskDeletion: (enabled: boolean) => Promise<void>;
}

interface TaskControls extends ScheduleSource, DeletionHost {
  entry?: Entry;
  store: TaskStore;
  setLabels: (labels: TimelineLabel[]) => Promise<void>;
}

type EditorHost = DeletionHost & Pick<TaskControls, 'setLabels'> & { store: TaskStore };

export function taskControls(host: EditorHost, entry?: Entry): TaskControls {
  return { settings: host.settings, store: host.store, schedule: () => host.store.entries(), setLabels: labels => host.setLabels(labels),
    setConfirmTaskDeletion: value => host.setConfirmTaskDeletion(value), entry };
}

function savedSchedule(task: Task) {
  return { start: parseStamp(fieldValue(task, 'start')), end: parseStamp(fieldValue(task, 'due')) };
}

export function openTaskEditor(app: App, host: EditorHost, entry: Entry, anchor?: EditAnchor, fullEditor = false) {
  const controls = taskControls(host, entry);
  const { store } = host;
  const full = (name?: string, schedule?: TodoSchedule, current = entry, removedDocuments?: string[]) => {
    controls.entry = current;
    const task = current.task;
    const initial: TaskEdit = {
      title: withoutTaskPrefix(task.title, host.settings.taskPrefix), status: task.status,
      editorDescription: name, removedDocuments, titleOnly: fullEditor || name !== undefined, ...(schedule ?? savedSchedule(task)),
    };
    new TaskDialog(app, initial, (draft, onSaved) => store.edit(current, draft, false, undefined, onSaved),
      task, () => store.delete(current), controls).open();
  };
  if (entry.slot || (!fullEditor && entry.task.parentLine !== undefined && !entry.task.children?.length)) {
    new SubtaskDialog(app, entry, controls, store, anchor, entry.slot ? undefined : full).open();
  } else full();
}

const subtaskPrefix = /^\s*-\s+\[([ xX])\]\s*(.*)$/;

function childEditor(box: HTMLElement, notes: HTMLTextAreaElement, controls: TaskControls, refresh: () => void, overlay: HTMLElement, drag: AllDayGesture) {
  let task = controls.entry?.task;
  const prefix = controls.settings.taskPrefix;
  const header = box.createDiv({cls: 'ecn-child-summary'});
  header.createSpan({text: t('Subtasks', '子任务')});
  const count = header.createSpan();
  const meter = header.createDiv({cls:'ecn-child-meter'}).createDiv();
  const list = box.createDiv({cls: 'ecn-child-list'});
  type Row = { item: ChildEdit; el: HTMLElement; check: HTMLInputElement; title: HTMLInputElement; show: () => void };
  const rows: Row[] = [];
  const removed: { row: Row; index: number }[] = [];
  const pending: TodoSchedule = { start: null, end: null };
  let changed = false;
  let dismissPicker: (() => void) | undefined;
  const childTime = (el: HTMLElement, title: HTMLInputElement, item: TodoSchedule & Pick<ChildEdit, 'source'>) => {
    const date = el.createEl('button', { cls: 'ecn-child-time', attr: {
      type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false',
    } });
    const show = () => {
      const stamp = item.start ?? item.end;
      date.toggleClass('is-scheduled', !!stamp);
      if (!stamp) {
        date.empty();
        setIcon(date.createSpan({cls:'ecn-inline-icon'}), 'clock');
        date.createSpan({ text: t('Select time', '选择时间') });
        return;
      }
      const caption = stamp.minute == null ? '' :
        item.start && item.end?.minute != null ? taskTimeCaption(item, '–') : clock(stamp.minute);
      date.setText(stamp.date.slice(5).replace('-', '/') + (caption ? '  ' + caption : ''));
    };
    show();
    // Keep the trigger in the layout between pointer down and the popover opening.
    date.onmousedown = event => event.preventDefault();
    date.onclick = event => {
      event.preventDefault();
      if (date.popoverTargetElement) { dismissPicker?.(); return; }
      const entry = item.source && controls.entry ? { path: controls.entry.path, task: item.source } : undefined;
      const dismiss = pickTodoDate(box.parentElement!, date, item, controls, entry, choice => {
        if (dismissPicker === dismiss) dismissPicker = undefined;
        if (!choice) return;
        if (item !== pending) changed = true;
        Object.assign(item, choice);
        show();
        refresh();
        title.focus({ preventScroll: true });
      }, opensOnTimeline(item));
      dismissPicker = dismiss;
    };
    el.addEventListener('click', event => { if (event.target === el) title.focus(); });
    // Enter keeps the caret ready without exposing a new time button until editing resumes.
    const resume = () => title.toggleClass('is-waiting', false);
    title.addEventListener('click', resume);
    title.addEventListener('input', resume);
    title.addEventListener('blur', resume);
    title.addEventListener('keydown', e => { if (e.key === 'Tab') resume(); });
    return { date, show };
  };
  const update = () => {
    const done = rows.filter(r => isDone(r.item.status)).length;
    header.hidden = !rows.length;
    count.setText(done + '/' + rows.length);
    meter.style.setProperty('width', (rows.length ? done / rows.length * 100 : 0) + '%');
  };
  const place = (row: Row, index: number) => {
    list.insertBefore(row.el, rows[index]?.el ?? null);
    rows.splice(index, 0, row);
  };
  const reorder = (row: Row, x: number, y: number) => {
    const bounds = list.getBoundingClientRect();
    if (x < bounds.left || x > bounds.right || y < bounds.top - 5 || y > bounds.bottom + 5) return;
    overlay.removeClass('ecn-placing-child');
    if (y < bounds.top + 12) list.scrollTop -= 8;
    else if (y > bounds.bottom - 12) list.scrollTop += 8;
    const before = rows.find(r => {
      const rect = r.el.getBoundingClientRect();
      return y < rect.top + rect.height / 2;
    });
    const target = before ?? rows[rows.length - 1];
    const mark = before ? 'is-drop-before' : 'is-drop-after';
    return {
      show: () => {
        target.el.addClass(mark);
        return () => target.el.removeClass(mark);
      },
      commit: () => {
        if (before === row) return;
        rows.splice(rows.indexOf(row), 1);
        place(row, before ? rows.indexOf(before) : rows.length);
        changed = true;
      },
    };
  };
  const hintFor = (item: ChildEdit) => item.source ? inheritedTitle(item.source, task, prefix) :
    item.legacyDate && task ? editorTaskDescription(task, prefix, true) : '';
  const setRowTitle = (input: HTMLInputElement, item: ChildEdit, edited = false) => {
    const hint = hintFor(item);
    setTitleHint(input, hint, t('Subtask title', '子任务标题'));
    if (!edited) input.value = hint ? '' : childName(item, prefix);
  };
  const changeName = (item: ChildEdit, value: string) => {
    if (value || !hintFor(item)) renameChild(item, value, prefix);
    else if (item.source) item.editorDescription = undefined;
    else if (task) item.title = childTitle(task, prefix);
  };
  const add = (item: ChildEdit) => {
    const el = list.createDiv({cls: 'ecn-child-row'});
    const check = el.createEl('input', { attr: {type: 'checkbox', 'aria-label': t('Complete subtask', '完成子任务')} });
    check.checked = isDone(item.status);
    check.addEventListener('change', () => {
      item.status = check.checked ? 'x' : ' ';
      changed = true;
      update();
    });
    const title = el.createEl('input', { attr: {type: 'text', enterkeyhint: 'next', placeholder: t('Subtask title', '子任务标题'), 'aria-label': t('Subtask title', '子任务标题')} });
    setRowTitle(title, item);
    title.oninput = () => {
      if (!item.source && /^\s/.test(title.value)) title.value = title.value.trimStart();
      changed = true;
      changeName(item, titleDraft(title));
    };
    title.onkeydown = e => {
      if (e.key !== 'Enter' || e.isComposing || e.metaKey || e.altKey || e.ctrlKey) return;
      e.preventDefault();
      if (dismissPicker) return;
      const next = rows[rows.indexOf(row) + 1];
      if (next) next.title.focus();
      else if (title.value.trim() || hintFor(item)) {
        const empty = addDraft().title;
        empty.addClass('is-waiting');
        empty.focus();
      }
    };
    const { date, show } = childTime(el, title, item);
    const row = {item, el, check, title, show};
    rows.push(row);
    const handle = t('Drag to reorder or schedule', '拖动排序或拖到日程中排期');
    const grip = el.createEl('button', {cls: 'ecn-child-grip', attr: { type: 'button', title: handle, 'aria-label': handle }});
    setIcon(grip, 'menu');
    const removeLabel = t('Delete this subtask', '删除此子任务');
    const remove = el.createEl('button', {cls:'ecn-child-remove', attr: {type:'button', title:removeLabel, 'aria-label':removeLabel}});
    setIcon(remove, 'trash-2');
    remove.hidden = true;
    const editing = (active: boolean) => { grip.hidden = active; remove.hidden = !active; };
    title.onfocus = () => editing(true);
    el.addEventListener('focusout', e => {
      if (e.relatedTarget !== remove && e.relatedTarget !== title && e.relatedTarget !== date) editing(false);
    });
    // Keep the caret until click has fired, including in themes where buttons do not take focus.
    remove.onmousedown = e => e.preventDefault();
    remove.onclick = () => {
      const index = rows.indexOf(row);
      if (index < 0) return;
      removed.push({ row, index });
      rows.splice(index, 1);
      el.remove();
      editing(false);
      undo.hidden = false;
      if (!rows.length) notes.focus();
      update();
      refresh();
    };
    drag.bind(grip, {
      duration: () => {
        const a = item.start?.minute, b = pickerEnd(item);
        return a != null && b != null && b > a ? b - a : 30;
      },
      listTarget: (x, y) => reorder(row, x, y),
      revealGrid: () => overlay.addClass('ecn-placing-child'),
      schedule: (day, range) => {
        Object.assign(item, timedSchedule(day, range));
        changed = true;
        show();
        refresh();
      },
    }, { start: () => true, toggle: () => date.click(), edit: () => date.click(), open: () => date.click() });
    return row;
  };
  const addDraft = (text = '', done = false, schedule?: TodoSchedule) => {
    const row = add({title: text, status: done ? 'x' : ' ', start: schedule?.start ?? null, end: schedule?.end ?? null});
    changed = true;
    list.scrollTop = list.scrollHeight;
    update();
    refresh();
    return row;
  };
  // Convert only lines with a Markdown checkbox at the beginning. During
  // composition an IME may still replace the prefix or the following text.
  const convert = () => {
    const lines = notes.value.split('\n');
    const caret = notes.selectionStart;
    const remainder: string[] = [];
    let target: Row | undefined;
    for (const line of lines) {
      const match = line.match(subtaskPrefix);
      if (match) target = addDraft(match[2], match[1] !== ' ');
      else remainder.push(line);
    }
    if (!target) return;
    const end = caret === notes.value.length;
    notes.value = remainder.join('\n');
    if (end && lines.at(-1)?.match(subtaskPrefix)) target.title.focus();
    else {
      const before = lines.join('\n').slice(0, caret).split('\n').filter(line => !subtaskPrefix.test(line)).join('\n');
      notes.setSelectionRange(before.length, before.length);
    }
  };
  notes.addEventListener('input', event => { if (!('isComposing' in event && event.isComposing)) convert(); });
  notes.addEventListener('compositionend', convert);
  const visible = (parent?: Task): ChildEdit[] => [
    ...(parent?.children ?? []).filter(source => !isCancelled(source)).map(source =>
      ({source, title: source.title, status: source.status, start: source.start, end: source.end})),
    ...(parent ? legacyChildren(parent, prefix) : []),
  ];
  visible(task).forEach(add);
  const baseline = (item: ChildEdit, saved: ChildEdit) =>
    ({item, name: hintFor(saved) ? '' : childName(saved, prefix), status: saved.status, start: saved.start, end: saved.end});
  let original = rows.map(({item}) => baseline(item, item));
  const existingChanged = () => {
    const savedRows = rows.filter(({ item }) => item.source || item.legacyDate);
    return savedRows.length !== original.length || savedRows.some(({ item, title }, index) => {
      const before = original[index];
      return item !== before.item || titleDraft(title) !== before.name || item.status !== before.status || !sameSchedule(item, before);
    });
  };
  update();
  const line = box.createDiv({cls: 'ecn-new-child'});
  const label = t('Add a subtask', '添加子任务');
  const plus = line.createEl('button', { cls: 'ecn-child-plus', attr: { type: 'button', 'aria-label': label } });
  setIcon(plus, 'plus');
  const input = line.createEl('input', {attr: {type: 'text', enterkeyhint: 'next',
    placeholder: t('Subtask title', '子任务标题'), 'aria-label': label}});
  const pendingTime = childTime(line, input, pending);
  const create = () => {
    const value = input.value.trim();
    if (!value) return;
    const match = value.match(subtaskPrefix);
    input.value = '';
    if (input.matches(':focus-within')) input.addClass('is-waiting');
    addDraft(match ? match[2] : value, match ? match[1] !== ' ' : false, pending);
    pending.start = pending.end = null;
    pendingTime.show();
  };
  plus.onclick = () => { input.focus(); create(); };
  input.onkeydown = e => {
    if (e.key !== 'Enter' || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    if (!dismissPicker) create();
  };
  const undo = box.createEl('button', {cls:'ecn-child-undo', attr:{type:'button'}});
  setIcon(undo.createSpan({cls:'ecn-inline-icon'}), 'undo-2');
  undo.createSpan({text:t('Undo removal', '撤销删除')});
  undo.hidden = true;
  undo.onclick = () => {
    const last = removed.pop();
    if (!last) return;
    place(last.row, last.index);
    undo.hidden = !removed.length;
    update();
    refresh();
    last.row.title.focus();
  };
  return {
    dismissPicker: () => {
      if (!dismissPicker) return false;
      dismissPicker();
      return true;
    },
    hasChildren: () => !!rows.length,
    scheduled: () => hasSchedule(pending) || rows.some(({item}) => hasSchedule(item)),
    changed: () => !!input.value.trim() || hasSchedule(pending) || existingChanged() ||
      rows.some(({ item, title }) => !item.source && !item.legacyDate && (title.value.trim() || hasSchedule(item))),
    read: () => {
      if (hasSchedule(pending) && !input.value.trim()) {
        input.focus();
        return;
      }
      create();
      for (const row of rows.slice()) {
        if (!row.item.source && !row.item.legacyDate && !hasSchedule(row.item) && !row.title.value.trim()) {
          rows.splice(rows.indexOf(row), 1);
          row.el.remove();
        }
      }
      update();
      const submitted = rows.map(row => ({ row, name: row.title.value, value: {...row.item} }));
      const removals = new Set(removed);
      const deleted = removed.flatMap(({row}) => row.item.source || row.item.legacyDate ? [{...row.item, removed: true}] : []);
      return {
        items: (changed && submitted.length) || deleted.length ? [...submitted.map(s => s.value), ...deleted] : undefined,
        saved(parent: Task) {
          task = parent;
          const stored = visible(parent);
          // Reuse the inputs to preserve focus, selection and edits made while writing.
          original = submitted.map(({row, name, value}, index) => {
            const actual = stored[index] ?? value;
            const {item, title, check} = row;
            const edited = title.value !== name;
            if (item.status === value.status) {
              item.status = actual.status;
              check.checked = isDone(item.status);
            }
            if (sameSchedule(item, value)) {
              item.start = actual.start;
              item.end = actual.end;
              row.show();
            }
            item.source = actual.source;
            item.legacyDate = actual.legacyDate;
            item.title = actual.title;
            item.editorDescription = undefined;
            setRowTitle(title, actual, edited);
            if (edited) changeName(item, titleDraft(title));
            return baseline(item, actual);
          });
          for (let i = removed.length - 1; i >= 0; i--) if (removals.has(removed[i])) removed.splice(i, 1);
          undo.hidden = !removed.length;
          changed = existingChanged() || rows.some(({item}) => !item.source && !item.legacyDate);
          update();
        },
      };
    },
  };
}

function taskLine(value: string) {
  return value.trim().replace(/\s*\n\s*/g, ' ');
}

function bindTaskWriting(title: HTMLTextAreaElement, notes: HTMLTextAreaElement) {
  const focusAt = (field: HTMLTextAreaElement, position: number) => {
    field.focus();
    field.setSelectionRange(position, position);
  };
  const modified = (e: KeyboardEvent) => e.isComposing || e.ctrlKey || e.metaKey || e.altKey;
  title.addEventListener('keydown', e => {
    if (modified(e)) return;
    if (e.key === 'Enter' || (e.key === 'ArrowDown' && !e.shiftKey && title.selectionStart === title.value.length)) {
      e.preventDefault();
      focusAt(notes, 0);
    }
  });
  // Mobile keyboards may send a line break without an Enter keydown.
  title.addEventListener('beforeinput', e => {
    if (e.isComposing || (e.inputType !== 'insertParagraph' && e.inputType !== 'insertLineBreak')) return;
    e.preventDefault();
    focusAt(notes, 0);
  });
  notes.addEventListener('keydown', e => {
    if (modified(e) || e.shiftKey) return;
    if ((e.key === 'Backspace' && !notes.value) || (e.key === 'ArrowUp' && !notes.selectionStart && !notes.selectionEnd)) {
      e.preventDefault();
      focusAt(title, title.value.length);
    }
  });
  title.addEventListener('paste', e => {
    const text = e.clipboardData?.getData('text/plain');
    if (!text || !/[\r\n]/.test(text)) return;
    e.preventDefault();
    const [first, ...rest] = text.split(/\r\n?|\n/);
    title.setRangeText(first, title.selectionStart, title.selectionEnd, 'end');
    title.dispatchEvent(new Event('input', { bubbles: true }));
    const extra = rest.join('\n');
    if (extra) notes.value = extra + (notes.value ? '\n' + notes.value : '');
    focusAt(notes, extra.length);
    // Use the same Markdown checklist conversion as direct description input.
    if (extra) notes.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function sizeTaskWriting(title: HTMLTextAreaElement, notes: HTMLTextAreaElement, area: HTMLElement, signal: AbortSignal) {
  if (typeof ResizeObserver === 'undefined') return;
  // Older WebViews need explicit rows for both hard breaks and wrapped text.
  if (!CSS.supports('field-sizing: content')) {
    for (const field of [title, notes]) {
      const fitRows = () => {
        const top = field.scrollTop;
        field.rows = 1;
        const line = parseFloat(field.win.getComputedStyle(field).lineHeight);
        field.rows = Math.max(1, Math.round(field.scrollHeight / line));
        field.scrollTop = top;
      };
      fitRows();
      field.addEventListener('input', fitRows, { signal });
      field.win.addEventListener('resize', fitRows, { signal });
    }
  }
  // Animate the container so the textarea can lay out the caret at its final height immediately.
  const size = new ResizeObserver(([entry]) => {
    const height = entry.contentRect.height;
    if (height > 0) area.style.setProperty('--ecn-description-height', height + 'px');
  });
  size.observe(notes);
  signal.addEventListener('abort', () => size.disconnect(), { once: true });
}

export class TaskDialog extends Modal {
  private readonly childDrag = new AllDayGesture(() => this.containerEl.removeClass('ecn-placing-child'));
  private blankClick?: ReturnType<typeof bindTaskSave>;
  constructor(app: App, private initial: TaskEdit, private save: (draft: TaskEdit, onSaved?: OnTaskSaved) => Promise<void>,
    private existing?: Task, private remove?: () => Promise<void>, private controls?: TaskControls, private allowUndated = false) {
    super(app);
    this.scope = new Scope(this.scope);
  }

  override open() {
    super.open();
    // Obsidian focuses the date button after onOpen. Finish synchronously before the first keystroke.
    const title = this.contentEl.querySelector<HTMLTextAreaElement>('.ecn-edit-title');
    if (title) {
      title.focus({ preventScroll: true });
      title.setSelectionRange(title.value.length, title.value.length);
    }
  }

  onOpen() {
    const dateOnly = this.initial.start?.minute === null && this.initial.end?.minute === null;
    this.setTitle(this.existing ? t('Edit task', '编辑任务') :
      dateOnly ? t('New all-day task', '新建全天任务') : t('New task', '创建新任务'));
    this.modalEl.addClasses(['ecn-modal', 'ecn-task-modal']);
    const form = this.contentEl.createEl('form', { cls: 'ecn-task-form' });
    const hero = form.createDiv({ cls: 'ecn-edit-card' });
    const times = hero.createDiv({ cls: 'ecn-edit-times' });
    const heading = hero.createDiv({ cls: 'ecn-edit-heading' });
    const controls = this.controls;
    let schedule: TodoSchedule = { start: this.initial.start, end: this.initial.end };
    const titleId = `ecn-title-${crypto.randomUUID()}`;
    heading.createSpan({ text: t('Title', '任务标题'), attr: { id: titleId, hidden: '' } });
    const title = heading.createEl('textarea', { cls: 'ecn-edit-title', attr: {
      rows: '1', enterkeyhint: 'next', required: '', placeholder: t('What needs doing?', '准备做什么？'), 'aria-labelledby': titleId,
    } });
    const descriptionId = `ecn-description-${crypto.randomUUID()}`;
    heading.createSpan({ text: t('Description', '任务描述'), attr: { id: descriptionId, hidden: '' } });
    const area = heading.createDiv({cls:'ecn-description-area'});
    const notes = area.createEl('textarea', { cls: 'ecn-edit-description', attr: {
      rows: '1', placeholder: t('Description', '描述'), 'aria-labelledby': descriptionId,
    } });
    let originalNotes = (this.existing?.continuation ?? this.initial.continuation ?? []).join('\n');
    notes.value = originalNotes;
    bindTaskWriting(title, notes);
    heading.addEventListener('click', event => {
      if (event.target === heading) title.focus();
      if (event.target === area) notes.focus();
    });
    const box = hero.createDiv({ cls: 'ecn-children' });
    const relation = hero.createDiv({cls:'ecn-task-relation'});
    const children = controls ? childEditor(box, notes, controls, () => {
      refreshDates(schedule);
      refreshRemove();
    }, this.containerEl, this.childDrag) : undefined;
    // Expanding the quick editor can bring unsaved text and dates into this card.
    let hint = '';
    const titleBaseline = (task: Task, titleOnly?: boolean) => {
      const parent = task.parentLine !== undefined && controls?.entry ? controls.store.parentOf(controls.entry) : undefined;
      hint = inheritedTitle(task, parent, controls?.settings.taskPrefix);
      setTitleHint(title, hint, t('What needs doing?', '准备做什么？'));
      title.required = !hint;
      return hint ? '' : editorTaskDescription(task, controls?.settings.taskPrefix, titleOnly);
    };
    let originalTitle = this.existing ? titleBaseline(this.existing, this.initial.titleOnly) : withoutTaskTags(this.initial.title);
    let originalSchedule = this.existing ? savedSchedule(this.existing) : this.initial;
    title.value = this.initial.editorDescription ?? originalTitle;
    const date = times.createEl('button', { cls: 'ecn-date-trigger', attr: { type: 'button' } });
    setIcon(date.createSpan({cls:'ecn-inline-icon'}), 'calendar');
    const dateCaption = date.createSpan();
    const time = taskTimeControl(times, () => {
      // A scheduled stamp can supply an implicit start. Keep its date but
      // override its time so the task doesn't stay on the hourly grid.
      if (!schedule.start && this.existing?.start && sameSchedule(schedule, originalSchedule)) return this.existing;
      return schedule;
    }, next => refreshDates(next));
    const readLabel = taskLabelPicker(form, controls?.settings.labels ?? defaultLabels(chinese),
      taskTags(this.existing ?? this.initial.title, controls?.settings.taskPrefix),
      controls && { app: this.app, store: controls.store, setLabels: controls.setLabels });
    const documents = controls?.entry ? documentChips(form, controls.store, controls.entry,
      open => this.blankClick?.navigate(open), this.initial.removedDocuments) : undefined;
    this.scope.register(null, 'Escape', event => {
      if (this.childDrag.active) { this.childDrag.cancel(); return false; }
      if (!event.isComposing && children?.dismissPicker()) return false;
      if (!event.isComposing && !event.repeat && !readLabel.cancelInput()) this.close();
      return false;
    });
    let originalRepeat = this.existing ? fieldValue(this.existing, 'repeat').trim() : '';
    const repeat = taskRepeatEditor(times, this.app, originalRepeat, () => schedule.end?.date ?? taskDay(schedule));
    const refreshDates = (value: TodoSchedule) => {
      schedule = value;
      const { start, end } = value;
      const day = taskDay(value);
      const multiple = spansDates(value);
      const format = (s: string, weekday = false) => new Intl.DateTimeFormat(language, {
        year: s.slice(0, 4) === String(new Date().getFullYear()) ? undefined : 'numeric',
        month: 'short', day: 'numeric', weekday: weekday ? 'short' : undefined,
      }).format(calendarDate(s));
      dateCaption.textContent = multiple ? format(day) + ' – ' + format(end!.date) :
        start || end ? format(day, true) : t('Set date', '选择日期');
      const a = start?.minute, b = end?.minute;
      const scheduled = children?.scheduled();
      const parent = this.existing?.parentLine !== undefined && controls?.entry && controls.store.parentOf(controls.entry);
      relation.hidden = !parent && !(scheduled && (a != null || b != null));
      if (parent) {
        const name = editorTaskDescription(parent, controls.settings.taskPrefix, true);
        relation.setText(scheduled ? t(`Saving will detach this task from “${name}” as an all-day task.`,
          `保存后将从「${name}」独立为全天任务。`) : t(`Part of “${name}”`, `属于「${name}」`));
      } else if (!relation.hidden) relation.setText(t('Saving will make this an all-day task.', '保存后将转为全天任务。'));
      time.el.disabled = multiple || !!scheduled;
      time.showClear(!scheduled && (a != null || b != null));
      time.el.title = multiple ? t('Select a single day to edit time', '选回单日后可调整时段') : t('Adjust time', '调整时段');
      const days = multiple ? daysBetween(day, end!.date) + 1 : 1;
      time.caption.textContent = multiple ? t('All day · ' + days + ' days', '跨天 · 共 ' + days + ' 天') :
        scheduled ? t('All day', '全天') : start || end ? taskTimeCaption(value) : t('Add time', '添加时段');
      repeat.refresh();
    };
    date.onclick = () => new TaskDayDialog(this.app, schedule, this.allowUndated || !!this.existing, refreshDates).open();
    time.el.onclick = () => {
      if (spansDates(schedule)) return;
      new TaskRangeDialog(this.app, schedule, controls ?? { settings: defaults, schedule: () => [] },
        controls?.entry, (range, day) => refreshDates(timedSchedule(day, range))).open();
    };
    refreshDates(schedule);
    const error = form.createDiv({ cls: 'ecn-error', attr: { role: 'alert' } });
    const footer = form.createDiv({ cls: 'ecn-edit-actions' });
    const remove = footer.createEl('button', { cls: 'ecn-delete', attr: { type: 'button' } });
    setIcon(remove.createSpan({cls:'ecn-inline-icon'}), 'trash-2');
    const removeCaption = remove.createSpan();
    const refreshRemove = () => {
      remove.hidden = !this.remove;
      removeCaption.textContent = children?.hasChildren() ? t('Delete parent', '删除主任务') : t('Delete', '删除');
    };
    refreshRemove();
    remove.addEventListener('click', () => DeleteDialog.single(this.app, controls, this.existing, async () => {
      remove.disabled = true;
      try {
        await this.remove?.();
        this.close();
      } finally { remove.disabled = false; }
    }, { title: this.initial.title, draftChildren: children?.hasChildren() }));
    const cancel = footer.createEl('button', { text: t('Cancel', '取消'), cls: 'ecn-edit-cancel', attr: { type: 'button' } });
    cancel.addEventListener('click', () => this.close());
    const submit = footer.createEl('button', { cls: 'mod-cta', attr: { type: 'submit' } });
    const submitCaption = submit.createSpan({ text: this.existing ? t('Save', '保存') : t('Add', '添加') });
    submit.createEl('kbd', { text: saveAndCloseShortcut });
    submit.title = t(`${saveAndCloseShortcut} to save and close · ${saveShortcut} to keep editing`,
      `${saveAndCloseShortcut} 保存并退出 · ${saveShortcut} 保存并继续编辑`);
    let saving = false;
    const refreshSubmit = () => { submit.disabled = saving || !withoutTaskTags(title.value.trim() || hint); };
    title.addEventListener('input', refreshSubmit);
    refreshSubmit();
    form.addEventListener('submit', (event) => { event.preventDefault(); void persist(); });
    form.addEventListener('keydown', (event) => {
      // Keep the alternate Enter shortcuts on platforms where they are not Mod+Enter.
      if (event.defaultPrevented || event.key !== 'Enter' || !(event.altKey || event.ctrlKey || event.metaKey)) return;
      if (event.isComposing) return;
      event.preventDefault();
      if (!event.repeat) void persist();
    });
    const changed = () => notes.value !== originalNotes || titleDraft(title) !== originalTitle || !sameSchedule(schedule, originalSchedule) ||
      repeat.read() !== originalRepeat || readLabel.changed() || !!children?.changed() || !!documents?.removed.length;
    const persist = async (keepOpen = false) => {
      if (submit.disabled) return;
      error.textContent = '';
      if (this.existing && !changed()) {
        if (!keepOpen) this.close();
        return;
      }
      const label = readLabel();
      const submitted = title.value;
      const submittedNotes = notes.value;
      const description = taskLine(titleDraft(title));
      const useParentTitle = !!hint && !description;
      const typed = taskTags(description);
      if (!label || typed.length > 1 || (typed.length && label.changed && label.selected &&
          typed[0].toLowerCase() !== label.selected.toLowerCase())) {
        error.textContent = t('Choose or enter one valid label.', '请只选择或输入一个有效标签。');
        return;
      }
      const cleanTitle = typed.length ? withoutTaskTags(description) : description || hint;
      const chosen = typed[0] ?? label.selected;
      // Unrelated edits leave legacy Markdown tags in their original locations.
      const tagsChanged = label.changed || typed.length > 0;
      const body = this.existing ? withoutTaskTags(this.initial.title) : cleanTitle;
      const draft: TaskEdit = {
        title: this.existing && !tagsChanged ? this.initial.title : [body, chosen && '#' + chosen].filter(Boolean).join(' '),
        editorDescription: this.existing && !useParentTitle ? cleanTitle : undefined,
        titleOnly: this.initial.titleOnly,
        continuation: submittedNotes.trim() ? submittedNotes.replace(/\n+$/, '').split('\n') : [],
        start: schedule.start, end: schedule.end,
        status: this.initial.status,
        replaceTagSuffixes: Boolean(this.existing && tagsChanged),
        ...(documents?.removed.length && {removedDocuments: [...documents.removed]}),
      };
      const valid = this.existing || this.allowUndated ? validateExistingTaskEdit({ ...draft, title: cleanTitle }) : validateNewTask(draft);
      if (!cleanTitle || !valid) {
        error.textContent = this.existing || dateOnly
          ? t('Enter a title and valid dates. The deadline must be on or after the start.', '请输入任务标题和有效日期。截止不得早于开始。')
          : t('Enter a title and an end time after the start.', '请输入任务标题，并让截止时间晚于开始时间。');
        return;
      }
      const extra: NonNullable<TaskEdit['extra']> = {};
      const recurrence = repeat.read();
      if (recurrence !== originalRepeat) extra.repeat = recurrence || null;
      saving = submit.disabled = remove.disabled = true;
      try {
        const childDraft = children?.read();
        const items = childDraft?.items;
        if ((children && !childDraft) || items?.some(item => !item.removed && !(item.editorDescription ?? childName(item, controls?.settings.taskPrefix)).trim())) {
          error.textContent = t('Enter a subtask title.', '请输入子任务标题。');
          return;
        }
        await readLabel.flush();
        let written: Entry | undefined;
        await this.save({ ...draft, extra, ...(items && {children: items}) }, keepOpen ? entry => { written = entry; } : undefined);
        if (!keepOpen) { this.close(); return true; }
        originalTitle = cleanTitle;
        originalNotes = submittedNotes;
        originalSchedule = draft;
        originalRepeat = recurrence;
        if (written && controls) {
          const entry = written;
          controls.entry = entry;
          this.existing = entry.task;
          originalSchedule = savedSchedule(entry.task);
          originalTitle = titleBaseline(entry.task, draft.titleOnly);
          this.initial = { ...originalSchedule, title: withoutTaskPrefix(entry.task.title, controls.settings.taskPrefix),
            status: entry.task.status, titleOnly: draft.titleOnly };
          this.save = (edit, onSaved) => controls.store.edit(entry, edit, false, undefined, onSaved);
          this.remove = () => controls.store.delete(entry);
          this.setTitle(t('Edit task', '编辑任务'));
          submitCaption.textContent = t('Save', '保存');
          childDraft?.saved(entry.task);
          documents?.saved(entry);
          refreshRemove();
          refreshDates(sameSchedule(schedule, draft) ? originalSchedule : schedule);
          readLabel.saved(taskTags(entry.task, controls.settings.taskPrefix), label.selected);
        }
        if (title.value === submitted && !useParentTitle && submitted.trim() !== originalTitle) title.value = originalTitle;
        return true;
      } catch (failure) {
        error.textContent = failure instanceof Error ? failure.message : String(failure);
      } finally {
        saving = remove.disabled = false;
        refreshSubmit();
      }
    };
    this.blankClick = bindTaskSave(this, form, submit, {
      title,
      save: persist,
      saving: () => saving,
      changed,
      dragging: () => this.childDrag.active,
    });
    sizeTaskWriting(title, notes, area, this.blankClick.signal);
  }

  onClose() {
    this.blankClick?.abort();
    this.childDrag.cancel();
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
    const footer = this.contentEl.createDiv({ cls: 'modal-button-container ecn-dialog-actions' });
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

type DeleteAction = () => Promise<void | boolean>;
type BatchScope = 'task' | 'main' | 'mixed' | 'blocks';

export class DeleteDialog extends Modal {
  private constructor(app: App, private taskTitle: string | string[], private confirm: DeleteAction,
    private scopeOfDeletion: BatchScope | 'parent' | 'both', private preference?: DeletionHost) { super(app); }

  static single(app: App, host: DeletionHost | undefined, task: Task | undefined, remove: DeleteAction,
    options: { title?: string; fromSlot?: boolean; draftChildren?: boolean } = {}) {
    // Inspect the saved task even if the editor has hidden or removed some children.
    const nested = !!task?.children?.length;
    const legacy = options.fromSlot || (task && !slots(task).next().done);
    const scope = legacy ? (nested ? 'both' : 'main') : nested ? 'parent' : 'task';
    const preference = task && scope === 'task' && !options.draftChildren ? host : undefined;
    if (preference?.settings.confirmTaskDeletion === false) {
      void remove().catch(error => DeleteDialog.reportError(error));
      return;
    }
    new DeleteDialog(app, options.title ?? task?.title ?? '', remove, scope, preference).open();
  }

  static batch(app: App, titles: string[], remove: DeleteAction, scope: BatchScope) {
    new DeleteDialog(app, titles, remove, scope).open();
  }

  private static reportError(error: unknown) {
    new Notice(error instanceof Error ? error.message : String(error));
  }

  onOpen() {
    const main = ['main', 'parent', 'both'].includes(this.scopeOfDeletion);
    const blocks = this.scopeOfDeletion === 'blocks';
    if (Array.isArray(this.taskTitle)) {
      const count = this.taskTitle.length;
      this.setTitle(blocks ? t(`Remove ${count} time blocks?`, `取消选中的 ${count} 个子任务？`)
        : main ? t(`Delete ${count} main tasks?`, `删除选中的 ${count} 项主任务？`)
        : t(`Delete ${count} tasks?`, `删除选中的 ${count} 项任务？`));
      const list = this.contentEl.createEl('ul');
      for (const title of this.taskTitle) list.createEl('li', { text: title });
    } else {
      this.setTitle(main ? t('Delete main task?', '删除主任务？') : t('Delete task?', '删除任务？'));
      this.contentEl.createEl('p', { text: this.taskTitle });
    }
    this.contentEl.createEl('p', { text: this.deletionMessage() });
    const footer = this.contentEl.createDiv({ cls: 'modal-button-container ecn-dialog-actions ecn-delete-footer' });
    let checkbox: HTMLInputElement | undefined;
    if (this.preference) {
      const label = footer.createEl('label', { cls: 'ecn-delete-skip', attr: {
        title: t('Restore in Settings → EssorN Calendar → Confirm before deleting a task',
          '可在「设置 → EssorN Calendar → 删除任务前确认」中恢复'),
      } });
      checkbox = label.createEl('input', { type: 'checkbox' });
      label.createSpan({ text: t("Don't ask again", '不再提示') });
    }
    footer.createEl('button', { text: t('Cancel', '取消') }).addEventListener('click', () => this.close());
    const button = footer.createEl('button', { text: blocks ? t('Remove blocks', '取消子任务') : t('Delete', '删除'), cls: 'mod-warning' });
    const submit = async () => {
      if (button.disabled) return;
      button.disabled = true;
      const remember = checkbox?.checked;
      if (checkbox) checkbox.disabled = true;
      try {
        if (await this.confirm() === false) return;
        this.close();
        if (remember && this.preference) {
          try { await this.preference.setConfirmTaskDeletion(false); }
          catch { new Notice(t('Task deleted. Could not save the confirmation setting.', '任务已删除，未能保存确认设置。')); }
        }
      } catch (error) { DeleteDialog.reportError(error); }
      finally {
        button.disabled = false;
        if (checkbox) checkbox.disabled = false;
      }
    };
    button.addEventListener('click', () => void submit());
  }
  private deletionMessage() {
    if (this.scopeOfDeletion === 'parent') {
      return t('The subtasks will remain in the note as independent tasks.', '删除主任务后，子任务会保留在笔记中，成为独立任务。');
    }
    if (this.scopeOfDeletion === 'both') {
      return t('Subtasks will become independent tasks. All legacy time blocks will be removed.',
        '删除主任务后，子任务会保留为独立任务，旧版时段会全部移除。');
    }
    if (this.scopeOfDeletion === 'blocks') {
      return t('Only the selected time blocks will be removed. Their main tasks will be kept.', '只移除选中的时段，保留主任务和其他时段。');
    }
    if (this.scopeOfDeletion === 'main') {
      return t('Deleting a main task removes all its time blocks across all dates.', '删除主任务会同时移除它在所有日期的时段。');
    }
    if (this.scopeOfDeletion === 'mixed') {
      return t('Only the selected time blocks will be removed. Other selected tasks will be deleted from their notes.',
        '标有【时段】的项目只移除当天时段，保留主任务。其余选中任务将从笔记中删除。');
    }
    return Array.isArray(this.taskTitle) ? t('This removes these tasks from their Markdown notes.', '这会从 Markdown 笔记中删除以上任务。')
      : t('This removes the task line from its Markdown note.', '这会从 Markdown 笔记中删除这行任务。');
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
    const buttons = form.createDiv({ cls: 'modal-button-container ecn-dialog-actions' });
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
    private save: (range: Range, usual: Range, level: 1 | 2 | 3) => Promise<void>, private dismissed: () => void,
    private level: 1 | 2 | 3 = 2) {}

  open(parent: HTMLElement, timeline: HTMLElement, openedWithMouse: boolean) {
    const title = t('Schedule settings', '日程设置');
    const id = `ecn-range-${++nextRangePopoverId}`;
    const form = parent.createEl('form', { cls: 'ecn-range-popup', attr: {
      id, role: 'dialog', 'aria-labelledby': `${id}-title`, 'aria-busy': 'false',
    } });
    this.form = form;
    parent.addClass('ecn-range-open');
    this.anchor.setAttribute('aria-expanded', 'true');
    this.anchor.setAttribute('aria-controls', id);
    const heading = form.createDiv({ cls: 'ecn-range-heading' });
    heading.createEl('h3', { text: title, attr: { id: `${id}-title` } });
    const closeLabel = t('Close settings', '关闭设置');
    const dismiss = heading.createEl('button', { cls: 'ecn-range-close clickable-icon', attr: { type: 'button', 'aria-label': closeLabel, title: closeLabel } });
    setIcon(dismiss, 'x');
    dismiss.addEventListener('click', () => this.close());

    const filter = form.createDiv({cls: 'ecn-band-filter'});
    const filterName = t('All-day tasks', '全天任务显示范围');
    filter.createEl('strong', {text: filterName});
    const track = filter.createDiv({cls:'ecn-band-track'});
    const slider = track.createEl('input', {attr: {type: 'range', min: '1', max: '3', step: '1', 'aria-label': filterName}});
    const dots = Array.from({length: 3}, () => track.createSpan({attr:{'aria-hidden':'true'}}));
    const stops = filter.createDiv({cls: 'ecn-band-stops'});
    const hint = filter.createDiv({cls: 'ecn-band-hint', attr: {'aria-live': 'polite'}});
    const options = [t('Pending', '仅待办'), t('+ Day done', '＋子项已完成'), t('+ All done', '＋父项已完成')];
    const detail = [t('Hide completed tasks and parents with all scheduled subtasks done today.', '隐藏已完成的父任务和当天子项已全部完成的任务。'),
      t('Keep open parents even when all subtasks for the day are done.', '当天子项已做完，仍保留未结束的父任务。'),
      t('Include completed parents as well.', '显示全部全天任务，包含已完成的父任务。')];
    const choose = (value: number) => {
      this.level = value === 1 || value === 3 ? value : 2;
      slider.value = String(this.level);
      track.style.setProperty('--ecn-fill', (this.level - 1) * 50 + '%');
      dots.forEach((dot, i) => {
        dot.toggleClass('is-past', i + 1 < this.level);
        dot.toggleClass('is-selected', i + 1 === this.level);
      });
      slider.setAttribute('aria-valuetext', detail[this.level - 1]);
      hint.setText(detail[this.level - 1]);
      Array.from(stops.children).forEach((el, i) => el.setAttribute('aria-pressed', String(i === this.level - 1)));
    };
    options.forEach((text, i) => {
      const stop = stops.createEl('button', { text, attr: {type: 'button'} });
      stop.onclick = () => choose(i + 1);
    });
    slider.oninput = () => choose(Number(slider.value));
    choose(this.level);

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
    const actions = form.createDiv({ cls: 'ecn-range-actions ecn-dialog-actions' });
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
        await this.save(range, range.start === 0 && range.end === DAY_MINUTES ? this.usual : range, this.level);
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
    form.parentElement?.removeClass('ecn-range-open');
    form.remove();
    this.anchor.setAttribute('aria-expanded', 'false');
    this.anchor.removeAttribute('aria-controls');
    if (focus && this.anchor.isConnected) this.anchor.focus({ preventScroll: true });
    this.dismissed();
  }
}
