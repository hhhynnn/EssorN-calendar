import { MarkdownView, TFile, TFolder, getFrontMatterInfo, moment as obsidianMoment, normalizePath, parseFrontMatterTags, parseYaml } from 'obsidian';
import type { App, Vault, WorkspaceLeaf } from 'obsidian';
import { ArrangementHistory, extendAllDay, groupChanges, writeSchedule, restoreSchedules, type Allocation, type ScheduleChange, type ScheduleEdit } from './arrange-tasks.ts';
import { chinese, language, t } from './labels.ts';
import { convertLegacyFocus, focusData, writeFocus, type FocusRefs } from './pomodoro/journal.ts';
import type { FocusRecord } from './pomodoro/records.ts';
import { changeStatus, currentLine, editTaskFields, editorTaskDescription, fieldValue, inheritedTitle, insertTask, isDone, linkTaskNote, nextTaskLine, parseTask, parseTasks, replaceLine, replaceTaskLines, replaceTaskTimes, resizeTask, revertTaskChange, shiftDeadline, setTaskLabel, taskTags, updateAllDayTask, updateTask, validateAllDayEdit, validateDraft, validateExistingTaskEdit, validateNewTask, withoutTaskComments, withoutTaskPrefix, writeNewTask } from './markdown.ts';
import type { ChildEdit, Draft, Task, TaskChange, TaskEdit } from './markdown.ts';
import { childTitle, legacyChildren, renameChild, writeTreeChanges, syncTreeCheckboxes } from './subtasks.ts';
import { DAY_MINUTES, ISO_WEEK, calendarDate, dateKey, plusDays, weekDate, weekInfo, weekStart } from './time.ts';
import type { DateKey, Range, Stamp, WeekRule } from './time.ts';
import { entryDone, taskKey } from './layout.ts';
import { markSlot, setSlot, slotOn } from './slots.ts';
import { editTodo, splitTodoText, timedSchedule, todoSchedule, todoStamp, type TodoDate, type TodoSchedule } from './todos.ts';
import type { Entry } from './layout.ts';
import { addDocument, removeDocuments, taskDocuments } from './task-documents.ts';
import { taskNoteContent } from './task-note.ts';
import { TodoCompletionTimes } from './todo-completion-times.ts';
import { displayTitle } from './task-title.ts';
import { journalPeriods, labelAliases, normalizeTaskPrefix, weekdays, type TimelineLabel } from './settings.ts';
import type { JournalFields, JournalPeriod, MonthSettings, Settings, WeeklyNoteSettings } from './settings.ts';

const moment: typeof import('moment') = obsidianMoment;

export interface JournalConfig extends JournalFields { month?: MonthOptions }
interface JournalFoldManager {
  load?(file: TFile): unknown;
  save?(file: TFile, state: unknown): void;
}
export type { JournalPeriod };
interface JournalTarget { config: JournalConfig; day: DateKey; period: JournalPeriod; name: string; path: string }
export interface JournalDate { day: DateKey; period: JournalPeriod }
export interface JournalMarks { words: number; hasTasks: boolean; tags: string[] }
export interface TodoCompletion { task: Task; today: DateKey; next: Task | null; undo: () => Promise<void> }
type ReportCompletion = (result: TodoCompletion) => void;
export type OnTaskSaved = (entry: Entry) => void;

// A continuing editor needs the exact revision it wrote, even for identical task names.
function savedEntry(path: string, text: string, line: number): Entry {
  const task = parseTasks(text).find(item => item.line === line);
  if (!task) throw new Error(t('Unable to locate the edited task.', '无法定位编辑后的任务。'));
  return { path, task };
}
export interface MonthOptions { rule: WeekRule; showWeeks: boolean; locale?: string }
const formatParts = /\[[^\]]*\]|\\.|ggggg|gggg|gg|wo|ww?/g;
const hasLocalWeek = (format: string) => (format.match(formatParts) ?? []).some((token) => /^[gw]/.test(token));

function invalidPathCharacter(char: string): boolean {
  return char.charCodeAt(0) < 32 || '\\:*?"<>|'.includes(char);
}

export class TaskStore {
  readonly completionTimes = new TodoCompletionTimes();
  readonly history = new ArrangementHistory();
  private scheduleQueue?: Promise<void>;
  private scheduleBatch?: Set<TFile>;
  private files = new Map<string, Task[]>();
  private pending = new Map<string, symbol>();
  private creating = new Map<string, Promise<TFile>>();
  private taskNoteWrites = new Map<string, Promise<void>>();
  private journalRequest = 0;
  private stopped = false;

  constructor(private app: App, private changed: () => void,
    private settings: () => Pick<Settings, 'weeklyNotes' | 'monthSettings' | 'taskPrefix' | 'journalOverrides' | 'allDayOrder'> = () => ({}),
    private saveOrder?: (date: DateKey, keys?: string[]) => Promise<void>) {}

  async load() {
    const files = this.app.vault.getMarkdownFiles();
    for (let index = 0; index < files.length && !this.stopped; index += 12) {
      await Promise.allSettled(files.slice(index, index + 12).map((file) => this.refresh(file, 'silent')));
    }
    if (!this.stopped) this.changed();
  }

  async refresh(file: TFile, mode: 'change' | 'create' | 'silent' = 'change') {
    if (this.stopped || file.extension !== 'md') return;
    // Each vault.process emits a modify event. Publish the whole group once,
    // after every file is committed or rolled back, for a single animation.
    if (mode === 'change' && this.scheduleBatch?.has(file)) return;
    const path = file.path;
    const read = Symbol();
    this.pending.set(path, read);
    try {
      let text = await this.app.vault.cachedRead(file);
      // The core Daily Notes plugin can also create a journal from the same template.
      // Only finish an opt-in template on creation, never during indexing or edits.
      if (mode === 'create' && !this.creating.has(path) && hasCreatedToken(text)) {
        const target = await this.journalForFile(file);
        if (target?.path === path && target.config.template && this.pending.get(path) === read) {
          text = await this.app.vault.process(file, current => current === text
            ? renderJournalTemplate(current, target, moment(file.stat.ctime)) : current);
        }
      }
      if (this.pending.get(path) !== read) return;
      let tasks = parseTasks(text);
      const before = mode === 'change' && this.files.get(path);
      if (before && tasks.some(task => task.children?.length)) {
        const now = new Date();
        const synced = syncTreeCheckboxes(text, before, tasks, { date: dateKey(now), minute: now.getHours() * 60 + now.getMinutes() });
        if (synced !== text) {
          await this.app.vault.process(file, current => current === text ? synced : current);
          if (this.pending.get(path) !== read) return;
          tasks = parseTasks(await this.app.vault.cachedRead(file));
          if (this.pending.get(path) !== read) return;
        }
      }
      this.completionTimes.update(this.app, path, this.files.get(path), tasks);
      if (tasks.length) this.files.set(path, tasks);
      else this.files.delete(path);
      if (mode !== 'silent') this.changed();
    } finally {
      if (this.pending.get(path) === read) this.pending.delete(path);
    }
  }

  remove(path: string) {
    for (const key of this.pending.keys()) if (key === path || key.startsWith(`${path}/`)) this.pending.delete(key);
    for (const key of this.files.keys()) if (key === path || key.startsWith(`${path}/`)) this.files.delete(key);
    this.changed();
  }

  clear() {
    this.stopped = true;
    this.pending.clear();
    this.files.clear();
  }

  *vaultEntries(): Iterable<Entry> {
    for (const [path, tasks] of this.files) {
      for (const task of tasks) yield { path, task };
    }
  }

  labelUsage(labels: readonly TimelineLabel[]) {
    // A partial index cannot rule out references in other notes.
    if (this.pending.size) return undefined;
    const names = new Set(labels.flatMap(label => [label.name, ...labelAliases(label)]).map(name => name.toLowerCase()));
    const { taskPrefix } = this.settings();
    let count = 0;
    for (const { task } of this.vaultEntries()) {
      if (taskTags(task, taskPrefix).some(tag => names.has(tag.toLowerCase()))) count++;
    }
    return count;
  }

  entries(): Entry[] {
    const { taskPrefix } = this.settings();
    return [...this.files].flatMap(([path, tasks]) => tasks
      .filter((task) => !taskPrefix || task.raw.slice(task.prefix.length + task.status.length + task.gap.length).startsWith(taskPrefix))
      .map((task) => ({ path, task })));
  }

  private file(entry: Entry): TFile {
    const file = this.app.vault.getFileByPath(entry.path);
    if (!file) throw new Error('The task note was moved or deleted.');
    return file;
  }

  // An immediate undo must wait for the preceding drop, even in a different leaf.
  get scheduling() { return !!this.scheduleQueue; }
  private scheduleWrite<T>(run: () => Promise<T>) {
    const result = this.scheduleQueue ? this.scheduleQueue.then(run) : run();
    const finish = () => { if (this.scheduleQueue === tail) this.scheduleQueue = undefined; };
    const tail = this.scheduleQueue = result.then(finish, finish);
    return result;
  }

  arrangeTask(entry: Entry, edit: ScheduleEdit, placed = false, allocation?: Allocation) {
    return this.scheduleWrite(() => this.writeArrangement(entry, edit, placed, allocation));
  }

  private async writeArrangement(entry: Entry, edit: ScheduleEdit, placed: boolean, allocation?: Allocation) {
    const file = this.file(entry);
    let saved: ScheduleChange | undefined;
    await this.app.vault.process(file, text => {
      const now = new Date();
      const { updated, change } = writeSchedule(text, entry, edit,
        { date: dateKey(now), minute: now.getHours() * 60 + now.getMinutes() }, placed, this.settings().taskPrefix, allocation);
      if (updated !== text) saved = change;
      return updated;
    });
    if (saved) this.history.record(saved);
    await this.refresh(file);
  }

  reorder(entry: Entry, date: DateKey, after: string[]) {
    return this.scheduleWrite(async () => {
      if (!this.saveOrder) return;
      const before = this.settings().allDayOrder?.[date];
      await this.saveOrder(date, after);
      const { path, task } = entry;
      this.history.record({path, before: task, after: task, placed: false, order: {date, before, after},
        block: {line: task.line, before: task.raw, after: task.raw}});
      this.changed();
    });
  }

  replaySchedule(redo: boolean, prepare?: (change: ScheduleChange, redo: boolean) => Promise<void>) {
    return this.scheduleWrite(async () => {
      const change = redo ? this.history.redo : this.history.undo;
      if (!change || this.stopped) return;
      await prepare?.(change, redo);
      if (this.stopped) return;
      const commit = () => this.history.step(redo);
      const conflict = () => new Error(t('Task changed. Cannot restore the schedule safely.', '相关任务已被修改，无法安全恢复排期。'));
      if (change.order) {
        const { date, before, after } = change.order;
        if (!this.saveOrder || JSON.stringify(this.settings().allDayOrder?.[date]) !== JSON.stringify(redo ? before : after))
          throw conflict();
        await this.saveOrder(date, redo ? after : before);
        commit();
        this.changed();
        return;
      }
      const restore = (text: string, edits: ScheduleChange[]) => {
        try { return restoreSchedules(text, edits, redo); }
        catch { throw conflict(); }
      };
      if (change.related?.length) {
        const entries = [change, ...change.related].map(item => ({path: item.path, task: item.before, item}));
        return this.editTogether(entries, (text, edits) => restore(text, edits.map(e => e.item)), commit);
      }
      const file = this.file({ path: change.path, task: change.before });
      await this.app.vault.process(file, text => restore(text, [change]));
      commit();
      await this.refresh(file);
    });
  }

  async open(entry: Entry) {
    const { workspace, vault } = this.app;
    const file = this.file(entry);
    const line = currentLine(await vault.cachedRead(file), entry.task);
    const existing = workspace.getLeavesOfType('markdown').find((leaf) => leaf.getViewState().state?.file === file.path);
    const leaf = existing ?? workspace.getLeaf('tab');
    if (existing) {
      if (leaf.isDeferred) await leaf.loadIfDeferred();
      workspace.setActiveLeaf(leaf, { focus: true });
    } else {
      await leaf.openFile(file, { active: true, eState: { line } });
    }
    if (leaf.view instanceof MarkdownView && leaf.view.file?.path === file.path && leaf.view.editor) {
      const editor = leaf.view.editor;
      const point = { line, ch: 0 };
      editor.setCursor(point);
      editor.scrollIntoView({ from: point, to: point }, true);
    }
    await workspace.revealLeaf(leaf);
  }

  documentFile(entry: Entry, link: string) {
    const { vault, metadataCache } = this.app;
    // Prefer the saved vault path. Obsidian may shorten a link on rename.
    return vault.getFileByPath(link) ?? vault.getFileByPath(link + '.md') ??
      (link.includes('/') && !link.startsWith('.') ? null : metadataCache.getFirstLinkpathDest(link, entry.path));
  }

  hasDocument(entry: Entry, file: TFile) {
    return taskDocuments(entry.task).some(link => this.documentFile(entry, link)?.path === file.path);
  }

  async linkDocument(entry: Entry, target: TFile) {
    const { vault } = this.app;
    const source = this.file(entry);
    if (vault.getFileByPath(target.path) !== target) throw new Error(t('Document not found.', '找不到这篇文档。'));
    if (this.hasDocument(entry, target)) return;
    let saved: TaskChange | undefined;
    await vault.process(source, text => replaceTaskLines(text, [{
      task: entry.task, replacement: addDocument(entry.task, target.path), capture: change => { saved = change; },
    }]));
    await this.refresh(source);
    const change = saved;
    if (change) return () => this.undoTaskChange(source, change);
  }

  async openDocument(entry: Entry, link: string) {
    const file = this.documentFile(entry, link);
    if (!file) throw new Error(t(`Document “${link}” not found.`, `找不到文档「${link}」。`));
    const { workspace } = this.app;
    let existing: WorkspaceLeaf | undefined;
    workspace.iterateAllLeaves(leaf => {
      if (leaf.getViewState().state?.file === file.path && (!existing || leaf.view.containerEl.isShown())) existing = leaf;
    });
    const leaf = existing ?? workspace.getLeaf('tab');
    if (!existing) await leaf.openFile(file, { active: true });
    await workspace.revealLeaf(leaf);
    workspace.setActiveLeaf(leaf, { focus: true });
  }

  async openTaskNote(entry: Entry, askName?: () => Promise<string | undefined>) {
    const { metadataCache, workspace } = this.app;
    const source = this.file(entry);
    const wiki = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]+)?\]\]/.exec(withoutTaskComments(entry.task.title));
    const existingLink = wiki && metadataCache.getFirstLinkpathDest(wiki[1], entry.path);
    if (existingLink) {
      await workspace.getLeaf(false).openFile(existingLink);
      return;
    }

    const { taskPrefix } = this.settings();
    const description = displayTitle(withoutTaskPrefix(entry.task.title, taskPrefix)).replace(/^🎯\s*/u, '');
    const requested = askName ? await askName() : description.replace(/https?:\/\/\S+/g, '').trim();
    if (requested === undefined) return;
    const name = Array.from(requested, (char) => invalidPathCharacter(char) || '/[]#^'.includes(char) ? '-' : char)
      .join('').trim().replace(/^\.+|\.+$/g, '').slice(0, 200);
    if (!name) throw new Error(t('Enter a valid note name.', '请输入有效的笔记名称。'));
    const alias = askName ? description.replace(/[|[\]]/g, '') : undefined;
    const key = name.toLowerCase();
    const previous = this.taskNoteWrites.get(key);
    const save = (previous?.catch(() => {}) ?? Promise.resolve()).then(() => this.saveTaskNote(entry, source, name, alias, taskPrefix));
    this.taskNoteWrites.set(key, save);
    try { await save; }
    finally { if (this.taskNoteWrites.get(key) === save) this.taskNoteWrites.delete(key); }
  }

  private async saveTaskNote(entry: Entry, source: TFile, name: string, alias?: string, taskPrefix?: string) {
    const { metadataCache, vault, workspace } = this.app;
    const line = currentLine(await vault.read(source), entry.task);
    const folder = 'Tasks';
    const path = notePath(folder, name);
    const link = alias ? `[[${name}|${alias}]]` : `[[${name}]]`;
    const body = taskNoteContent({ ...entry.task, line, title: withoutTaskPrefix(entry.task.title, taskPrefix) }, source.basename, name, alias);
    let note = metadataCache.getFirstLinkpathDest(name, entry.path) ?? vault.getFileByPath(path);
    let created = false;
    if (!note) {
      if (!vault.getFolderByPath(folder)) {
        try { await vault.createFolder(folder); }
        catch (error) { if (!vault.getFolderByPath(folder)) throw error; }
      }
      try { note = await vault.create(path, body); created = true; }
      catch (error) {
        note = vault.getFileByPath(path);
        if (!note) throw error;
      }
    }
    try {
      const updated = linkTaskNote(entry.task, link, dateKey(new Date()), taskPrefix);
      await vault.process(source, (text) => replaceLine(text, entry.task, updated));
    } catch (error) {
      if (created && vault.getFileByPath(path) === note && await vault.read(note) === body) {
        await this.app.fileManager.trashFile(note);
      }
      throw error;
    }
    await this.refresh(source);
    await workspace.getLeaf(false).openFile(note);
  }

  private async undoTaskChange(file: TFile, change: TaskChange) {
    await this.app.vault.process(file, current => {
      const restored = revertTaskChange(current, change);
      if (restored === null) throw new Error(t('The task changed. Unable to undo safely.', '任务已变更，无法撤销。'));
      return restored;
    });
    await this.refresh(file);
  }

  async mutate(entry: Entry, operation: (task: Task, today: DateKey) => string | null, complete = false,
    continuation?: string[], report?: ReportCompletion, children?: ChildEdit[], onSaved?: OnTaskSaved) {
    const file = this.file(entry);
    const now = new Date();
    const stamp = { date: dateKey(now), minute: now.getHours() * 60 + now.getMinutes() };
    let result: TodoCompletion | undefined;
    let saved: Entry | undefined;
    await this.app.vault.process(file, (text) => {
      const line = operation(entry.task, stamp.date);
      const edited = complete && line ? parseTask(line, entry.task.line) : null;
      const successor = edited ? nextTaskLine(edited, stamp) : null;
      const capture = report && edited && fieldValue(edited, 'repeat') ? (change: TaskChange) => {
        result = { task: edited, today: stamp.date, next: successor ? parseTask(successor, -1) : null,
          undo: () => this.undoTaskChange(file, change) };
      } : undefined;
      let offset = 0;
      const updated = writeTreeChanges(text, [{ task: entry.task, replacement: line, successor, continuation, capture }],
        stamp, children, this.settings().taskPrefix, delta => { offset = delta; });
      if (onSaved) saved = savedEntry(file.path, updated, currentLine(text, entry.task) + offset);
      return updated;
    });
    await this.refresh(file);
    if (saved) onSaved?.(saved);
    if (result && !this.stopped) report?.(result);
  }

  update(entry: Entry, draft: TaskEdit, drag = false) {
    if (!validateDraft(draft)) throw new Error('Enter a task description and a valid time range.');
    const marked = this.withTaskPrefix(draft);
    if (drag) return this.arrangeTask(entry, (task, today) => updateTask(task, marked, today));
    return this.mutate(entry, (task, today) => updateTask(task, marked, today), isDone(draft.status) && !isDone(entry.task.status));
  }

  async edit(entry: Entry, draft: TaskEdit, toggleSlot = false, report?: ReportCompletion, onSaved?: OnTaskSaved) {
    if (!validateExistingTaskEdit({ ...draft, title: draft.editorDescription ?? draft.title })) {
      throw new Error(t('Enter a description and a valid date order.', '请输入任务描述并检查日期顺序。'));
    }
    const prefix = this.settings().taskPrefix;
    const marked = prefix && entry.task.title.startsWith(prefix) ? this.withTaskPrefix(draft) : draft;
    let line = editTaskFields(entry.task, marked, dateKey(new Date()), prefix);
    if (entry.slot && toggleSlot) {
      line = markSlot(entry.task, entry.slot.date, !entry.slot.done, line);
    }
    const changedLines = draft.continuation && draft.continuation.join('\n') !== (entry.task.continuation ?? []).join('\n');
    if (line !== entry.task.raw || changedLines || draft.children?.length) {
      const children = draft.children?.map(child => child.source ? child : this.withTaskPrefix(child));
      await this.mutate(entry, () => line, isDone(draft.status) && !isDone(entry.task.status), draft.continuation, report, children, onSaved);
    } else onSaved?.(entry);
  }

  parentOf(entry: Entry) {
    return entry.slot ? entry.task : this.files.get(entry.path)?.find(t => t.line === entry.task.parentLine);
  }

  async editSubtask(entry: Entry, name: string, schedule?: TodoSchedule, onSaved?: OnTaskSaved, removedDocuments: string[] = []) {
    const { task, slot } = entry;
    const prefix = this.settings().taskPrefix;
    const slotName = slot ? editorTaskDescription(task, prefix, true) : '';
    if (/[\r\n]/.test(name) || (!name.trim() && !slotName && !inheritedTitle(task, this.parentOf(entry), prefix))) {
      throw new Error(t('Enter a subtask title.', '请输入子任务标题。'));
    }
    if (!slot) {
      if (task.parentLine === undefined) throw new Error(t('Not a subtask.', '该任务不是子任务。'));
      const draft = editTodo(task, undefined, schedule ?? todoStamp(task)?.date ?? null);
      return this.edit(entry, { ...draft, editorDescription: name.trim() || undefined, removedDocuments }, false, undefined, onSaved);
    }
    if (!schedule && (!name.trim() || name === slotName)) {
      if (!removedDocuments.length) {
        onSaved?.(entry);
        return;
      }
      // A legacy slot shares the parent line. Unlinking alone must not convert it into a checklist.
      return this.mutate(entry, parent => removeDocuments(parent, removedDocuments), false, undefined, undefined, undefined,
        onSaved && (saved => onSaved({ ...saved, slot })));
    }
    // Old time blocks have no independent name. Convert the active blocks in
    // the original note, retaining their checks, tags and the parent's title.
    const children = legacyChildren(task, prefix);
    const target = children.find(child => child.legacyDate === slot.date);
    if (!target) throw new Error(t('Time block not found.', '未找到对应时段。'));
    if (name.trim()) renameChild(target, name, prefix);
    if (schedule) Object.assign(target, schedule);
    return this.mutate(entry, parent => removeDocuments(parent, removedDocuments), false, undefined, undefined, children.map(c => this.withTaskPrefix(c)),
      onSaved && (parent => {
        // Converted time blocks follow any existing children in the source note.
        const task = parent.task.children?.at(children.indexOf(target) - children.length);
        if (!task) throw new Error(t('Time block not found.', '未找到对应时段。'));
        onSaved({ path: parent.path, task });
      }));
  }

  placeAllDay(entry: Entry, date: DateKey, range: Range | null, drag = false) {
    if (range && (!Number.isInteger(range.start) || !Number.isInteger(range.end) || range.start < 0 ||
        range.start >= range.end || range.end > DAY_MINUTES)) throw new RangeError(t('Invalid time range.', '请输入有效的时段。'));
    const source = { path: entry.path, task: entry.task };
    if (entry.slot || !range) {
      const previous = entry.slot?.date;
      if (previous && previous !== date && slotOn(entry.task, date)) {
        throw new Error(t('This task already has a time on that day.', '该任务在这一天已有时段。'));
      }
      const edit = (task: Task, today: DateKey) => {
        const raw = range ? extendAllDay(date)(task, today) : task.raw;
        return setSlot({ ...task, raw }, date, range, previous);
      };
      return drag ? this.arrangeTask(entry, edit, false, {slot: range && {date,...range}}) : this.mutate(source, edit);
    }
    if (entry.task.parentLine === undefined) {
      // writeTreeChanges widens the parent and appends the child in the same edit.
      const prefix = this.settings().taskPrefix;
      const additions = legacyChildren(entry.task, prefix);
      additions.push({title: childTitle(entry.task, prefix), status: ' ', ...timedSchedule(date, range)});
      if (drag) return this.arrangeTask(source, task => task.raw, false, { children: additions });
      return this.mutate(source, task => task.raw, false, undefined, undefined, additions);
    }
    const { title, status } = entry.task;
    const edit = { title, status, ...timedSchedule(date, range) };
    if (!validateAllDayEdit(edit)) throw new Error(t('Invalid time range.', '请输入有效的时段。'));
    const write = (task: Task, today: DateKey) => updateAllDayTask(task, edit, today);
    return drag ? this.arrangeTask(source, write) : this.mutate(source, write);
  }

  private withTaskPrefix<T extends TaskEdit>(draft: T): T {
    const { taskPrefix } = this.settings();
    const title = draft.title.trimStart();
    return taskPrefix && !title.startsWith(taskPrefix) ? { ...draft, title: `${taskPrefix} ${title}` } : draft;
  }

  moveTogether(changes: Array<{ entry: Entry; draft: Draft }>) {
    return this.scheduleWrite(() => this.writeGroup(changes));
  }

  private async writeGroup(changes: Array<{ entry: Entry; draft: Draft }>): Promise<Map<string, string>> {
    if (changes.some(change => !validateDraft(change.draft))) throw new Error('A selected task has an invalid time range.');
    const today = dateKey(new Date());
    const keys = new Map<string, string>();
    const moves = changes.map(({ entry, draft }) => ({ ...entry, draft }));
    const batch: ScheduleChange[] = [];
    await this.editTogether(moves, (before, edits) => {
      const { text, moved } = replaceTaskTimes(before, edits, today);
      batch.push(...groupChanges(edits[0].path, before, text, moved.map(item => item.line)));
      edits.forEach((entry, index) => keys.set(taskKey(entry), taskKey({ path: entry.path, task: moved[index] })));
      return text;
    }, () => {
      const [first, ...related] = batch.sort((a,b) => a.path.localeCompare(b.path) || a.before.line - b.before.line);
      if (first) this.history.record({ ...first, related });
    });
    return keys;
  }

  async statusTogether(entries: Entry[], status: 'x' | ' ' | '-') {
    const targets = entries.filter(entry => status === ' ' ? entryDone(entry) : !entryDone(entry));
    if (!targets.length) return 0;
    const now = new Date();
    const stamp = { date: dateKey(now), minute: now.getHours() * 60 + now.getMinutes() };
    await this.editTogether(targets, (before, edits) => writeTreeChanges(before, edits.map(({ task, slot }) => {
      if (slot) {
        const replacement = status === '-' ? setSlot(task, slot.date, null) : markSlot(task, slot.date, status === 'x');
        return { task, replacement, successor: null };
      }
      return { task, replacement: changeStatus(task, status, stamp.date),
        successor: status === 'x' ? nextTaskLine(task, stamp) : null };
    }), stamp));
    return targets.length;
  }

  deleteTogether(entries: Entry[], scope: 'selected' | 'main' = 'selected') {
    return this.editTogether(entries, (before, edits) =>
      writeTreeChanges(before, edits.map(({ task, slot }) => ({
        task, replacement: slot && scope === 'selected' ? setSlot(task, slot.date, null) : null,
      })), { date: dateKey(new Date()), minute: null }));
  }

  private async editTogether<T extends Entry>(changes: T[], edit: (text: string, edits: T[]) => string, commit?: () => void) {
    const vault = this.app.vault;
    const byFile = new Map<TFile, typeof changes>();
    for (const change of changes) {
      const file = this.file(change);
      const existing = byFile.get(file);
      if (existing) existing.push(change);
      else byFile.set(file, [change]);
    }
    const prepared = await Promise.all([...byFile].map(async ([file, edits]) => {
      const before = await vault.read(file);
      return { file, before, text: edit(before, edits) };
    }));
    const written: typeof prepared = [];
    if (commit) this.scheduleBatch = new Set(byFile.keys());
    try {
      for (const note of prepared) {
        await vault.process(note.file, (current) => {
          if (current !== note.before) throw new Error(t('A selected note changed. Try again.', '所选任务所在的笔记已变更，请重试。'));
          return note.text;
        });
        written.push(note);
      }
      commit?.();
    } catch (error) {
      const restored = await Promise.allSettled(written.map((note) => vault.process(note.file, (current) => {
        if (current !== note.text) throw new Error('A note was edited again.');
        return note.before;
      })));
      const remaining = written.filter((_, index) => restored[index].status === 'rejected');
      if (remaining.length) {
        const paths = remaining.map(({ file }) => file.path).join(', ');
        throw new Error(t(`Some changes could not be rolled back. Check ${paths}.`, `部分更改无法撤销，请检查笔记 ${paths}。`));
      }
      throw error;
    } finally {
      if (commit) this.scheduleBatch = undefined;
      await Promise.allSettled(prepared.map(({ file }) => this.refresh(file, 'silent')));
      if (!this.stopped) this.changed();
    }
  }

  status(entry: Entry, status: string, report?: ReportCompletion) {
    const slot = entry.slot;
    if (slot) {
      if (status !== ' ' && !isDone(status)) throw new Error(t('Change this status on the main task.', '请在主任务上修改此状态。'));
      return this.mutate(entry, task => markSlot(task, slot.date, isDone(status)));
    }
    return this.mutate(entry, (task, today) => changeStatus(task, status, today), isDone(status) && !isDone(entry.task.status),
      undefined, report);
  }

  changeDeadline(entry: Entry, days: number, fromToday: boolean) {
    const now = new Date();
    const stamp = { date: dateKey(now), minute: now.getHours() * 60 + now.getMinutes() };
    return this.mutate(entry, (task) => shiftDeadline(task, days, stamp, fromToday));
  }

  resize(entry: Entry, edge: 'start' | 'end', stamp: Stamp) {
    return this.arrangeTask(entry, (task, today) => resizeTask(task, edge, stamp, today));
  }

  setLabel(entry: Entry, tag: string | null) {
    return this.mutate(entry, (task, today) => setTaskLabel(task, tag, today, this.settings().taskPrefix));
  }

  delete(entry: Entry) { return this.mutate(entry, () => null); }

  async add(draft: TaskEdit, heading: string, onSaved?: OnTaskSaved) {
    if (!validateNewTask(draft)) throw new Error('Enter a task description and a valid date or time range.');
    await this.insertInJournal(await this.journalTarget(draft.start.date, 'day'), draft, heading, onSaved);
  }

  async addTodo(title: string, due: TodoDate, heading: string, confirm: (name: string) => Promise<boolean>, onSaved?: OnTaskSaved) {
    return this.addTodoDraft({ ...splitTodoText(title), status: ' ', ...todoSchedule(due) }, heading, confirm, onSaved);
  }

  async addTodoDraft(draft: TaskEdit, heading: string, confirm: (name: string) => Promise<boolean>, onSaved?: OnTaskSaved) {
    if (!validateExistingTaskEdit(draft)) throw new Error(t('Enter a task description.', '请输入任务描述。'));
    const target = await this.journalTarget(draft.start?.date ?? draft.end?.date ?? dateKey(new Date()), 'day');
    if (this.stopped || (!this.availableJournal(target) && !await confirm(target.name))) return false;
    if (this.stopped) return false;
    await this.insertInJournal(target, draft, heading, onSaved);
    return true;
  }

  private async insertInJournal(target: JournalTarget, draft: TaskEdit, heading: string, onSaved?: OnTaskSaved) {
    const file = await this.ensureJournal(target);
    const today = dateKey(new Date());
    let line = writeNewTask(this.withTaskPrefix(draft), today);
    if (draft.children?.length) {
      line = writeTreeChanges(line, [{task: parseTask(line, 0)!, replacement: line, continuation: draft.continuation}], { date: today, minute: null },
        draft.children.map(child => this.withTaskPrefix(child)));
    }
    let saved: Entry | undefined;
    await this.app.vault.process(file, text => {
      let index = -1;
      const updated = insertTask(text, line.replace(/\n/g, text.includes('\r\n') ? '\r\n' : '\n'),
        heading, draft.children?.length ? undefined : draft.continuation, t('EssorN Schedule', 'EssorN 日程'),
        onSaved && (at => { index = at; }));
      if (onSaved) saved = savedEntry(file.path, updated, index);
      return updated;
    });
    await this.refresh(file);
    if (saved) onSaved?.(saved);
  }

  cancelJournalOpen() { this.journalRequest++; }

  async openJournal(day: DateKey, period: JournalPeriod, confirm: (name: string) => Promise<boolean>, split = false,
    navigationCurrent = () => true) {
    const request = ++this.journalRequest;
    const current = () => request === this.journalRequest && !this.stopped && navigationCurrent();
    const target = await this.journalTarget(day, period);
    if (!current()) return false;
    let file = await this.availableJournal(target);
    if (!current()) return false;
    if (!file) {
      if (!await confirm(target.name) || !current()) return false;
      file = await this.ensureJournal(target);
    }
    if (!current()) return false;
    await this.app.workspace.getLeaf(split ? 'split' : false).openFile(file, { active: true });
    return current();
  }

  async findJournal(day: DateKey, period: JournalPeriod) {
    return this.availableJournal(await this.journalTarget(day, period));
  }

  private focusLinks = new Map<DateKey, FocusRefs>();

  private focusRefs(day: DateKey): FocusRefs {
    const cached = this.focusLinks.get(day);
    if (cached) return cached;
    try {
      const saved: unknown = this.app.loadLocalStorage?.('essorn-calendar:focus-links:v1:' + day);
      const refs: FocusRefs = {};
      if (!saved || typeof saved !== 'object') return refs;
      for (const [key, value] of Object.entries(saved)) {
        if (!value || typeof value !== 'object') continue;
        const { id, start, end, path, line } = value as Partial<FocusRefs[number]>;
        if (typeof id !== 'string' || typeof start !== 'number' || typeof end !== 'number') continue;
        refs[Number(key)] = { id, start, end, path: typeof path === 'string' ? path : undefined,
          line: typeof line === 'number' ? line : undefined };
      }
      return refs;
    }
    catch { return {}; }
  }

  async focusHistory(day: DateKey) {
    const file = await this.findJournal(day, 'day');
    const text = file ? await this.app.vault.cachedRead(file) : '';
    return { path: file?.path, ...focusData(text, day, this.focusRefs(day)) };
  }

  private async updateFocus(file: TFile, day: DateKey, edit: (text: string, refs: FocusRefs) => string) {
    const refs = { ...this.focusRefs(day) };
    const text = await this.app.vault.process(file, current => edit(current, refs));
    this.focusLinks.set(day, refs);
    try { this.app.saveLocalStorage?.('essorn-calendar:focus-links:v1:' + day, refs); }
    catch (error) { console.warn('Cannot persist local focus links', error); }
    return { path: file.path, ...focusData(text, day, refs) };
  }

  async convertFocusHistory(day: DateKey) {
    const file = await this.findJournal(day, 'day');
    if (!file) throw new Error(t('Daily note not found', '未找到日记'));
    return this.updateFocus(file, day, (text, refs) => convertLegacyFocus(text, day, chinese, refs));
  }

  async saveFocus(row: FocusRecord) {
    const file = await this.ensureJournal(await this.journalTarget(row.day, 'day'));
    return this.updateFocus(file, row.day, (text, refs) => writeFocus(text, row, chinese, refs));
  }

  async monthOptions(): Promise<MonthOptions> {
    return (await this.journalConfig('week')).month!;
  }

  async weeklyNoteSettings(): Promise<WeeklyNoteSettings> {
    const { folder, format, template, month } = await this.journalConfig('week');
    return { folder, format, template, showWeeks: month!.showWeeks };
  }

  async journalDate(file: TFile): Promise<JournalDate | undefined> {
    const target = await this.journalForFile(file);
    if (target) return { day: target.day, period: target.period };
  }

  private async journalForFile(file: TFile) {
    const configs = await this.journalSettings();
    for (const period of journalPeriods) {
      const config = configs[period];
      const folder = config.folder ? normalizePath(config.folder).replace(/^\/|\/$/g, '') : '';
      if (folder && !file.path.startsWith(folder + '/')) continue;
      if (config.template && file.path === notePath('', config.template)) continue;
      const relative = file.path.slice(folder ? folder.length + 1 : 0, -3);
      const tailFormat = config.format.split('/').at(-1)!;
      for (const [text, format] of [[relative, config.format], [file.basename, tailFormat]]) {
        if (!/[YyGg]/.test(format)) continue;
        const parsed = journalDates(text, format, config);
        for (const day of parsed) {
          const target = this.targetFor(day, period, config);
          if (this.existingJournal(target) === file) return target;
        }
      }
    }
  }

  async monthMarks(days: DateKey[], weeks: DateKey[]) {
    const { vault } = this.app;
    const read = journalReader(vault);
    const [daily, weekly, options] = await Promise.all([
      this.journalConfig('day', read), this.journalConfig('week', read), read('plugins/calendar/data.json'),
    ]);
    const wordsPerDot = this.settings().monthSettings?.wordsPerDot ?? (typeof options?.wordsPerDot === 'number' ? options.wordsPerDot : 250);
    const filesByName = new Map<string, TFile[]>();
    for (const file of vault.getMarkdownFiles()) {
      const names = filesByName.get(file.name);
      if (names) names.push(file);
      else filesByName.set(file.name, [file]);
    }
    const targets = [
      ...days.map((day) => this.targetFor(day, 'day', daily)),
      ...weeks.map((day) => this.targetFor(day, 'week', weekly)),
    ];
    const marks = new Map<string, JournalMarks>();
    await Promise.allSettled(targets.map(async ({ day, period, config, path }) => {
      const names = filesByName.get(path.split('/').at(-1)!) ?? [];
      const file = vault.getFileByPath(path) ?? findArchivedJournal(vault, path, config.template, names);
      if (!file) return;
      const text = await vault.cachedRead(file);
      const words = monthWordDots(text, wordsPerDot);
      const hasTasks = text.includes('- [ ]') || text.includes('* [ ]');
      // The metadata cache can still describe the previous revision of this note.
      const tags = monthTags(text);
      marks.set(`${period}-${day}`, { words, hasTasks, tags });
    }));
    return marks;
  }

  private async journalTarget(day: DateKey, period: JournalPeriod): Promise<JournalTarget> {
    return this.targetFor(day, period, await this.journalConfig(period));
  }

  async journalSettings() {
    const read = journalReader(this.app.vault);
    const entries = await Promise.all(journalPeriods.map(async period =>
      [period, await this.journalConfig(period, read)] as const));
    return Object.fromEntries(entries) as Record<JournalPeriod, JournalConfig>;
  }

  private async journalConfig(period: JournalPeriod, read = journalReader(this.app.vault)): Promise<JournalConfig> {
    const { weeklyNotes, monthSettings, journalOverrides } = this.settings();
    const own = journalOverrides?.[period];
    const config: JournalConfig = own?.format && own.folder !== undefined && own.template !== undefined
      ? { folder: own.folder, format: own.format, template: own.template }
      : { ...await journalDefaults(read, period, weeklyNotes, journalOverrides?.day?.folder), ...own };
    if (period === 'week') {
      config.month = monthOptions(await read('plugins/calendar/data.json'), config.format, monthSettings);
      config.month.showWeeks = monthSettings?.showWeeks ?? weeklyNotes?.showWeeks ?? config.month.showWeeks;
    }
    return config;
  }

  private targetFor(day: DateKey, period: JournalPeriod, config: JournalConfig): JournalTarget {
    if (period === 'month') day = day.slice(0, 7) + '-01';
    if (period === 'year') day = day.slice(0, 4) + '-01-01';
    const name = journalName(day, config);
    return { config, day, period, name, path: notePath(config.folder, name) };
  }

  private existingJournal({ path, config }: JournalTarget) {
    const { vault } = this.app;
    return vault.getFileByPath(path) ?? findArchivedJournal(vault, path, config.template);
  }

  private availableJournal(target: JournalTarget) {
    // The vault can index the file before its template state is ready.
    return this.creating.get(target.path) ?? this.existingJournal(target);
  }

  private async ensureJournal(target: JournalTarget): Promise<TFile> {
    const existing = this.availableJournal(target);
    if (existing) return existing;
    const { path } = target;
    const creation = createJournal(this.app, target);
    this.creating.set(path, creation);
    try { return await creation; } finally { this.creating.delete(path); }
  }
}

export async function readJournalConfig(vault: Vault, filename: string): Promise<Record<string, unknown> | undefined> {
  const path = normalizePath(`${vault.configDir}/${filename}`);
  if (!await vault.adapter.exists(path)) return;
  const options: unknown = JSON.parse(await vault.adapter.read(path));
  if (options && typeof options === 'object' && !Array.isArray(options)) return options as Record<string, unknown>;
}

export async function legacyTaskMarker(vault: Vault): Promise<Pick<Settings, 'taskPrefix' | 'showTaskPrefix'>> {
  const folder = 'plugins/wunderland-calendar';
  try {
    const config = await readJournalConfig(vault, `${folder}/data.json`);
    if (!config && !await vault.adapter.exists(normalizePath(`${vault.configDir}/${folder}/manifest.json`))) return {};
    const setting = config && Object.hasOwn(config, 'globalTaskFilter') ? config.globalTaskFilter : '🎯';
    return { taskPrefix: normalizeTaskPrefix(setting), showTaskPrefix: config?.showGlobalFilterInTaskText !== false };
  } catch {
    return {};
  }
}

const textSetting = (value: unknown) => typeof value === 'string' ? value.trim() : '';

function fromSettings(settings: Record<string, unknown> | undefined, defaultFormat: string): JournalConfig {
  return {
    folder: textSetting(settings?.folder),
    format: textSetting(settings?.format) || defaultFormat,
    template: textSetting(settings?.template),
  };
}

// Share reads within one lookup only. A subsequent click must see any settings changes.
function journalReader(vault: Vault) {
  const reads = new Map<string, ReturnType<typeof readJournalConfig>>();
  return (path: string) => {
    const pending = reads.get(path) ?? readJournalConfig(vault, path);
    reads.set(path, pending);
    return pending;
  };
}

async function journalDefaults(read: ReturnType<typeof journalReader>, period: JournalPeriod,
  weeklyNotes?: WeeklyNoteSettings, dayFolder?: string): Promise<JournalFields> {
  if (period === 'day') return fromSettings(await read('daily-notes.json'), 'YYYY-MM-DD');
  if (period === 'week' && weeklyNotes) {
    const { folder, format, template } = weeklyNotes;
    return { folder, format, template };
  }
  if (period === 'week') {
    const calendar = await read('plugins/calendar/data.json');
    if (calendar && (Object.hasOwn(calendar, 'weeklyNoteFormat') || Object.hasOwn(calendar, 'weeklyNoteFolder') ||
      Object.hasOwn(calendar, 'weeklyNoteTemplate'))) {
      return fromSettings({ folder: calendar.weeklyNoteFolder, format: calendar.weeklyNoteFormat, template: calendar.weeklyNoteTemplate }, 'gggg-[W]ww');
    }
  }
  const folder = dayFolder ?? textSetting((await read('daily-notes.json'))?.folder);
  const format = { week: 'GGGG-[W]WW', month: 'YYYY-MM', year: 'YYYY' }[period];
  return { folder, format, template: '' };
}

function monthOptions(calendar: Record<string, unknown> | undefined, format: string, monthSettings?: MonthSettings): MonthOptions {
  if (!calendar && !hasLocalWeek(format) && !monthSettings?.weekStart && !monthSettings?.locale) {
    return { rule: ISO_WEEK, showWeeks: true };
  }
  const override = monthSettings?.locale ?? textSetting(calendar?.localeOverride);
  const locale = override === 'system-default' && monthSettings?.locale ? obsidianMomentLocale()
    : override && override !== 'system-default' ? moment().locale(override).locale() : undefined;
  const data = moment.localeData(locale);
  const selected = monthSettings?.weekStart ?? textSetting(calendar?.weekStart);
  const chosen = weekdays.findIndex((weekday) => weekday === selected);
  const firstDay = chosen < 0 ? data.firstDayOfWeek() : chosen;
  return { locale, showWeeks: calendar?.showWeeklyNote !== false, rule: { firstDay, januaryDay: 7 + firstDay - data.firstDayOfYear() } };
}

function obsidianMomentLocale(): string {
  const local = new Intl.Locale(language).maximize();
  const locales = moment.locales();
  return [language, `${local.language}-${local.region}`, local.language].map((id) => id.toLowerCase())
    .find((id) => locales.includes(id)) ?? moment.locale();
}

function monthTags(text: string): string[] {
  const { exists, frontmatter } = getFrontMatterInfo(text);
  if (!exists) return [];
  try {
    return parseFrontMatterTags(parseYaml(frontmatter)) ?? [];
  } catch {
    return [];
  }
}

function monthWordDots(text: string, wordsPerDot: number): number {
  if (wordsPerDot <= 0) return 0;
  // Calendar counts runs of letters, hyphens and numbers. Basic Han and kana break those runs.
  const separated = text.replace(/[\u3040-\u30ff\u4e00-\u9fff\u{10000}-\u{10ffff}]/gu, ' ');
  const count = separated.match(/(?:\d+(?:[.,]\d+)*|[\p{L}-])+/gu)?.length ?? 0;
  return Math.min(5, Math.max(1, Math.floor(count / wordsPerDot)));
}

export function journalName(day: DateKey, config: JournalConfig): string {
  const value = moment(day, 'YYYY-MM-DD', config.month?.locale, true);
  return formatJournalDate(value, config.format, config.month);
}

function formatJournalDate(value: moment.Moment, format: string, month?: MonthOptions): string {
  if (!month || !hasLocalWeek(format)) return value.format(format);
  const { year, number } = weekInfo(dateKey(value.toDate()), month.rule);
  const localized = format.replace(formatParts, (part) => {
    if (part[0] === 'g') return `[${String(part === 'gg' ? year % 100 : year).padStart(part.length, '0')}]`;
    if (part === 'wo') return `[${value.localeData().ordinal(number)}]`;
    if (part[0] === 'w') return `[${String(number).padStart(part.length, '0')}]`;
    return part;
  });
  return value.format(localized);
}

function journalDates(name: string, format: string, config: JournalConfig): DateKey[] {
  const parsed = moment(name, format, config.month?.locale, true);
  if (!config.month) return parsed.isValid() ? [dateKey(parsed.toDate())] : [];
  const { rule } = config.month;
  if (hasLocalWeek(format)) {
    // The configured grid may have a week 53 that the base locale cannot parse.
    const dates = parsed.isValid() ? [parsed] : moment.locales().map((locale) => moment(name, format, locale, true))
      .filter((date) => date.isValid());
    return [...new Set(dates.map((date) => weekDate(date.weekYear(), date.week(), rule)))];
  }
  if (!parsed.isValid()) return [];
  const row = weekStart(dateKey(parsed.toDate()), rule);
  return [row, plusDays(row, 7)];
}

export function notePath(folder: string, name: string): string {
  const parts = [folder, name].join('/').split('/').filter(Boolean);
  if (!name || parts.some((part) => part === '.' || part === '..' || [...part].some(invalidPathCharacter))) {
    throw new Error('Journal settings produce an invalid Markdown path.');
  }
  if (!parts[0] || parts[0].startsWith('.')) throw new Error('Choose a journal location inside the vault.');
  return normalizePath(parts.join('/').replace(/\.md$/i, '') + '.md');
}

function findArchivedJournal(vault: Vault, path: string, template: string, files = vault.getMarkdownFiles()): TFile | undefined {
  const separator = path.lastIndexOf('/') + 1;
  const directory = path.slice(0, separator);
  const filename = path.slice(separator);
  const templatePath = template ? normalizePath(template.replace(/\.md$/i, '') + '.md') : '';
  const matches = files.filter((file) =>
    file.name === filename && file.path.startsWith(directory) && file.path !== templatePath);
  if (matches.length > 1) {
    throw new Error(t(`More than one journal is named ${filename}. Open the intended note from the file explorer.`,
      `有多个同名笔记 ${filename}，请从文件列表打开需要的那一篇。`));
  }
  return matches[0];
}

export function journalTemplateFile(app: App, template: string) {
  if (!template) return null;
  return app.vault.getFileByPath(notePath('', template)) ??
    app.metadataCache.getFirstLinkpathDest(normalizePath(template), '');
}

export async function ensureJournalFolder(vault: Vault, folder: string) {
  let current = '';
  for (const part of folder.split('/').filter(Boolean)) {
    current = current ? current + '/' + part : part;
    if (!vault.getFolderByPath(current)) {
      try { await vault.createFolder(current); }
      catch (error) { if (!(vault.getAbstractFileByPath(current) instanceof TFolder)) throw error; }
    }
  }
}

async function createJournal(app: App, target: JournalTarget) {
  const { path, config } = target;
  const { vault } = app;
  const foldManager = (app as App & { foldManager?: JournalFoldManager }).foldManager;
  let content = '';
  let templateFolds: unknown;
  if (config.template) {
    const file = journalTemplateFile(app, config.template);
    if (!file) throw new Error('The configured journal template could not be found.');
    content = await vault.cachedRead(file);
    try { templateFolds = foldManager?.load?.(file); }
    catch (error) { console.warn('EssorN Calendar could not read the journal template folding.', error); }
  }
  await ensureJournalFolder(vault, path.slice(0, path.lastIndexOf('/') + 1));
  let note: TFile;
  const created = moment();
  const rendered = renderJournalTemplate(content, target, created);
  try { note = await vault.create(path, rendered, hasCreatedToken(content) ? { ctime: created.valueOf() } : undefined); }
  catch (error) {
    const concurrent = vault.getFileByPath(path);
    if (concurrent) return concurrent;
    throw error;
  }
  if (templateFolds != null) {
    try { foldManager?.save?.(note, templateFolds); }
    catch (error) { console.warn('EssorN Calendar could not apply the journal template folding.', error); }
  }
  return note;
}

const hasCreatedToken = (text: string) => /{{\s*created\s*(?::[^}\n]+)?}}/i.test(text);

function renderJournalTemplate(text: string, { day, name, config, period }: JournalTarget, created: moment.Moment) {
  const source = text.replace(/{{\s*created\s*(?::([^}\n]+))?}}/gi,
    (_, pattern?: string) => created.format(pattern?.trim() || 'YYYY-MM-DD HH:mm'));
  return period === 'week'
    ? renderWeeklyTemplate(source, day, name, config, created)
    : renderDateTemplate(source, day, name, config.format, created);
}

function templateTimestamp(day: DateKey, now: moment.Moment): moment.Moment {
  return moment(day, 'YYYY-MM-DD', now.locale(), true).set({
    hour: now.hour(), minute: now.minute(), second: now.second(),
  });
}

function renderDateTemplate(text: string, day: DateKey, name: string, format: string, now: moment.Moment): string {
  const selected = templateTimestamp(day, now);
  return text.replace(/{{\s*(title|yesterday|tomorrow)\s*}}|{{\s*(date|time)\s*(?:([+-]\d+)([yqmwdhs]))?\s*(?::([^}\n]+))?}}/gi,
    (_match, shortcut: string | undefined, field: string | undefined, offset: string | undefined,
      unit: moment.unitOfTime.DurationConstructor | undefined, pattern: string | undefined) => {
      switch (shortcut?.toLowerCase()) {
        case 'title': return name;
        case 'yesterday': return selected.clone().subtract(1, 'day').format(format);
        case 'tomorrow': return selected.clone().add(1, 'day').format(format);
      }
      if (!offset && !pattern) return field?.toLowerCase() === 'time' ? now.format('HH:mm') : name;
      const date = selected.clone();
      if (offset && unit) date.add(Number(offset), unit);
      return date.format(pattern?.trim() || format);
    });
}

function renderWeeklyTemplate(text: string, day: DateKey, name: string, { format, month }: JournalConfig, now: moment.Moment): string {
  if (month?.locale) now.locale(month.locale);
  const selected = templateTimestamp(day, now);
  return text
    .replace(/{{\s*(?:date|time)\s*(?:([+-]\d+)([yqmwdhs]))?\s*(?::([^}\n]+))?}}/gi,
      (_match, offset: string | undefined, unit: moment.unitOfTime.DurationConstructor | undefined, pattern: string | undefined) => {
        const date = selected.clone();
        if (offset && unit) date.add(Number(offset), unit);
        return formatJournalDate(date, pattern?.trim() ?? format, month);
      })
    .replace(/{{\s*title\s*}}/gi, () => name)
    .replace(/{{\s*(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s*:([^}]+)}}/gi,
      (_match, weekday: string, pattern: string) => {
        const weekdayNumber = weekdays.findIndex((day) => day === weekday.toLowerCase());
        const offset = (weekdayNumber - calendarDate(day).getDay() + 7) % 7;
        return formatJournalDate(moment(plusDays(day, offset), 'YYYY-MM-DD', month?.locale, true), pattern.trim(), month);
      });
}
