import { MarkdownView, TFile, TFolder, getFrontMatterInfo, moment, normalizePath, parseFrontMatterTags, parseYaml } from 'obsidian';
import type { App, Vault } from 'obsidian';
import { language, t } from './labels.ts';
import { changeStatus, currentLine, editTaskFields, insertTask, isDone, linkTaskNote, nextTaskLine, parseTasks, replaceLine, replaceTaskLines, replaceTaskTimes, resizeTask, shiftDeadline, setTaskLabel, updateAllDayTask, updateTask, validateAllDayEdit, validateDraft, validateExistingTaskEdit, validateNewTask, withoutTaskComments, withoutTaskPrefix, writeNewTask } from './markdown.ts';
import type { Draft, Task, TaskEdit } from './markdown.ts';
import { ISO_WEEK, calendarDate, dateKey, plusDays, weekDate, weekInfo, weekStart } from './time.ts';
import type { DateKey, Range, Stamp, WeekRule } from './time.ts';
import { allDayOn, spansDays, taskKey } from './layout.ts';
import { setSlot, slotOn } from './slots.ts';
import { splitTodoText, timedSchedule, todoSchedule, type TodoDate } from './todos.ts';
import type { Entry } from './layout.ts';
import { taskNoteContent } from './task-note.ts';
import { displayTitle } from './task-title.ts';
import { normalizeTaskPrefix, weekdays } from './settings.ts';
import type { MonthSettings, Settings, WeeklyNoteSettings } from './settings.ts';

interface JournalConfig { folder: string; format: string; template: string; month?: MonthOptions }
interface JournalFoldManager {
  load?(file: TFile): unknown;
  save?(file: TFile, state: unknown): void;
}
export type JournalPeriod = 'day' | 'week';
interface JournalTarget { config: JournalConfig; day: DateKey; period: JournalPeriod; name: string; path: string }
export interface JournalDate { day: DateKey; period: JournalPeriod }
export interface JournalMarks { words: number; hasTasks: boolean; tags: string[] }
export interface MonthOptions { rule: WeekRule; showWeeks: boolean; locale?: string }
const formatParts = /\[[^\]]*\]|\\.|ggggg|gggg|gg|wo|ww?/g;
const hasLocalWeek = (format: string) => (format.match(formatParts) ?? []).some((token) => /^[gw]/.test(token));

function invalidPathCharacter(char: string): boolean {
  return char.charCodeAt(0) < 32 || '\\:*?"<>|'.includes(char);
}

export class TaskStore {
  private files = new Map<string, Task[]>();
  private pending = new Map<string, symbol>();
  private creating = new Map<string, Promise<TFile>>();
  private taskNoteWrites = new Map<string, Promise<void>>();
  private journalRequest = 0;
  private stopped = false;

  constructor(private app: App, private changed: () => void,
    private settings: () => Pick<Settings, 'weeklyNotes' | 'monthSettings' | 'taskPrefix'> = () => ({})) {}

  async load() {
    const files = this.app.vault.getMarkdownFiles();
    for (let index = 0; index < files.length && !this.stopped; index += 12) {
      await Promise.allSettled(files.slice(index, index + 12).map((file) => this.refresh(file, false)));
    }
    if (!this.stopped) this.changed();
  }

  async refresh(file: TFile, notify = true) {
    if (this.stopped || file.extension !== 'md') return;
    const path = file.path;
    const read = Symbol();
    this.pending.set(path, read);
    try {
      const text = await this.app.vault.cachedRead(file);
      if (this.pending.get(path) !== read) return;
      const tasks = parseTasks(text);
      if (tasks.length) this.files.set(path, tasks);
      else this.files.delete(path);
      if (notify) this.changed();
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

  async mutate(entry: Entry, operation: (task: Task, today: DateKey) => string | null, complete = false,
    continuation?: string[]) {
    const file = this.file(entry);
    const now = new Date();
    const stamp = { date: dateKey(now), minute: now.getHours() * 60 + now.getMinutes() };
    await this.app.vault.process(file, (text) => {
      const line = operation(entry.task, stamp.date);
      const edited = complete && line ? parseTasks(line)[0] : null;
      return replaceLine(text, entry.task, line, edited ? nextTaskLine(edited, stamp) : null, continuation);
    });
    await this.refresh(file);
  }

  update(entry: Entry, draft: TaskEdit) {
    if (!validateDraft(draft)) throw new Error('Enter a task description and a valid time range.');
    const marked = this.withTaskPrefix(draft);
    return this.mutate(entry, (task, today) => updateTask(task, marked, today), isDone(draft.status) && !isDone(entry.task.status));
  }

  async edit(entry: Entry, draft: TaskEdit) {
    if (!validateExistingTaskEdit({ ...draft, title: draft.editorDescription ?? draft.title })) {
      throw new Error(t('Enter a description and a valid date order.', '请输入任务描述并检查日期顺序。'));
    }
    const prefix = this.settings().taskPrefix;
    const marked = prefix && entry.task.title.startsWith(prefix) ? this.withTaskPrefix(draft) : draft;
    const line = editTaskFields(entry.task, marked, dateKey(new Date()), prefix);
    const changedLines = draft.continuation && draft.continuation.join('\n') !== (entry.task.continuation ?? []).join('\n');
    if (line !== entry.task.raw || changedLines) {
      await this.mutate(entry, () => line, isDone(draft.status) && !isDone(entry.task.status), draft.continuation);
    }
  }

  placeAllDay(entry: Entry, date: DateKey, range: Range | null) {
    const source = { path: entry.path, task: entry.task };
    if (spansDays(source)) {
      if (!allDayOn(source, date)) throw new Error(t('Outside the task dates.', '请放在任务覆盖的日期内。'));
      const previous = entry.slot?.date;
      if (previous && previous !== date && slotOn(entry.task, date)) {
        throw new Error(t('This task already has a time on that day.', '该任务在这一天已有时段。'));
      }
      return this.mutate(source, task => setSlot(task, date, range, previous));
    }
    if (!range) throw new Error(t('Missing time range.', '请选择时段。'));
    const { title, status } = entry.task;
    const edit = { title, status, ...timedSchedule(date, range) };
    if (!validateAllDayEdit(edit)) throw new Error(t('Invalid time range.', '请输入有效的时段。'));
    return this.mutate(source, (task, today) => updateAllDayTask(task, edit, today));
  }

  private withTaskPrefix<T extends TaskEdit>(draft: T): T {
    const { taskPrefix } = this.settings();
    const title = draft.title.trimStart();
    return taskPrefix && !title.startsWith(taskPrefix) ? { ...draft, title: `${taskPrefix} ${title}` } : draft;
  }

  async moveTogether(changes: Array<{ entry: Entry; draft: Draft }>): Promise<Map<string, string>> {
    if (changes.some(change => !validateDraft(change.draft))) throw new Error('A selected task has an invalid time range.');
    const today = dateKey(new Date());
    const keys = new Map<string, string>();
    const moves = changes.map(({ entry, draft }) => ({ ...entry, draft }));
    await this.editTogether(moves, (before, edits) => {
      const { text, moved } = replaceTaskTimes(before, edits, today);
      edits.forEach((entry, index) => keys.set(taskKey(entry), taskKey({ path: entry.path, task: moved[index] })));
      return text;
    });
    return keys;
  }

  async statusTogether(entries: Entry[], status: 'x' | ' ' | '-') {
    const targets = entries.filter(({ task }) => status === ' ' ? isDone(task.status) : !isDone(task.status));
    if (!targets.length) return 0;
    const now = new Date();
    const stamp = { date: dateKey(now), minute: now.getHours() * 60 + now.getMinutes() };
    await this.editTogether(targets, (before, edits) => replaceTaskLines(before, edits.map(({ task }) => ({
      task, replacement: changeStatus(task, status, stamp.date),
      successor: status === 'x' ? nextTaskLine(task, stamp) : null,
    }))));
    return targets.length;
  }

  deleteTogether(entries: Entry[]) {
    return this.editTogether(entries, (before, edits) =>
      replaceTaskLines(before, edits.map(({ task }) => ({ task, replacement: null }))));
  }

  private async editTogether<T extends Entry>(changes: T[], edit: (text: string, edits: T[]) => string) {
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
    try {
      for (const note of prepared) {
        await vault.process(note.file, (current) => {
          if (current !== note.before) throw new Error(t('A selected note changed. Try again.', '所选任务所在的笔记已变更，请重试。'));
          return note.text;
        });
        written.push(note);
      }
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
      await Promise.allSettled(prepared.map(({ file }) => this.refresh(file, false)));
      if (!this.stopped) this.changed();
    }
  }

  status(entry: Entry, status: string) {
    return this.mutate(entry, (task, today) => changeStatus(task, status, today), isDone(status) && !isDone(entry.task.status));
  }

  changeDeadline(entry: Entry, days: number, fromToday: boolean) {
    const now = new Date();
    const stamp = { date: dateKey(now), minute: now.getHours() * 60 + now.getMinutes() };
    return this.mutate(entry, (task) => shiftDeadline(task, days, stamp, fromToday));
  }

  resize(entry: Entry, edge: 'start' | 'end', stamp: Stamp) {
    return this.mutate(entry, (task, today) => resizeTask(task, edge, stamp, today));
  }

  setLabel(entry: Entry, tag: string | null) {
    return this.mutate(entry, (task, today) => setTaskLabel(task, tag, today, this.settings().taskPrefix));
  }

  delete(entry: Entry) { return this.mutate(entry, () => null); }

  async add(draft: TaskEdit, heading: string) {
    if (!validateNewTask(draft)) throw new Error('Enter a task description and a valid date or time range.');
    await this.insertInJournal(await this.journalTarget(draft.start.date, 'day'), draft, heading);
  }

  async addTodo(title: string, due: TodoDate, heading: string, confirm: (name: string) => Promise<boolean>) {
    const draft = { ...splitTodoText(title), status: ' ', ...todoSchedule(due) };
    if (!validateExistingTaskEdit(draft)) throw new Error(t('Enter a task description.', '请输入任务描述。'));
    const target = await this.journalTarget(draft.start?.date ?? draft.end?.date ?? dateKey(new Date()), 'day');
    if (this.stopped || (!this.availableJournal(target) && !await confirm(target.name))) return false;
    if (this.stopped) return false;
    await this.insertInJournal(target, draft, heading);
    return true;
  }

  private async insertInJournal(target: JournalTarget, draft: TaskEdit, heading: string) {
    const file = await this.ensureJournal(target);
    const line = writeNewTask(this.withTaskPrefix(draft), dateKey(new Date()));
    await this.app.vault.process(file, (text) => insertTask(text, line, heading, draft.continuation));
    await this.refresh(file);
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

  async monthOptions(): Promise<MonthOptions> {
    return (await this.journalConfig('week')).month!;
  }

  async weeklyNoteSettings(): Promise<WeeklyNoteSettings> {
    const { folder, format, template, month } = await this.journalConfig('week');
    return { folder, format, template, showWeeks: month!.showWeeks };
  }

  async journalDate(file: TFile): Promise<JournalDate | undefined> {
    const periods = ['day', 'week'] as const;
    const configs = await Promise.all(periods.map((period) => this.journalConfig(period)));
    for (const [index, period] of periods.entries()) {
      const config = configs[index];
      const folder = config.folder ? normalizePath(config.folder).replace(/^\/|\/$/g, '') : '';
      if (folder && !file.path.startsWith(folder + '/')) continue;
      if (config.template && file.path === notePath('', config.template)) continue;
      const relative = file.path.slice(folder ? folder.length + 1 : 0, -3);
      const tailFormat = config.format.split('/').at(-1)!;
      for (const [text, format] of [[relative, config.format], [file.basename, tailFormat]]) {
        if (!/[YyGg]/.test(format)) continue;
        const parsed = journalDates(text, format, config);
        for (const day of parsed) {
          if (this.existingJournal(this.targetFor(day, period, config)) === file) return { day, period };
        }
      }
    }
  }

  async monthMarks(days: DateKey[], weeks: DateKey[]) {
    const { vault } = this.app;
    const [daily, weekly, options] = await Promise.all([
      this.journalConfig('day'), this.journalConfig('week'), readJournalConfig(vault, 'plugins/calendar/data.json'),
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

  private journalConfig(period: JournalPeriod) {
    const { weeklyNotes, monthSettings } = this.settings();
    return journalConfig(this.app.vault, period, weeklyNotes, monthSettings);
  }

  private targetFor(day: DateKey, period: JournalPeriod, config: JournalConfig): JournalTarget {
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
    const { path, name, config, day, period } = target;
    const creation = createJournal(this.app, path, name, config, day, period);
    this.creating.set(path, creation);
    try { return await creation; } finally { this.creating.delete(path); }
  }
}

async function readJournalConfig(vault: Vault, filename: string): Promise<Record<string, unknown> | undefined> {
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

async function journalConfig(vault: Vault, period: JournalPeriod, weeklyNotes?: WeeklyNoteSettings, monthSettings?: MonthSettings): Promise<JournalConfig> {
  if (period === 'week' && weeklyNotes) {
    const calendar = await readJournalConfig(vault, 'plugins/calendar/data.json');
    const { folder, format, template, showWeeks } = weeklyNotes;
    return { folder, format, template, month: { ...monthOptions(calendar, format, monthSettings), showWeeks } };
  }
  const periodic = await readJournalConfig(vault, 'plugins/periodic-notes/data.json');
  const section = periodic?.[period === 'day' ? 'daily' : 'weekly'];
  const settings = section && typeof section === 'object' ? section as Record<string, unknown> : undefined;
  if (period === 'day') {
    const daily = settings?.enabled === true ? settings : await readJournalConfig(vault, 'daily-notes.json');
    return fromSettings(daily, 'YYYY-MM-DD');
  }
  const calendar = await readJournalConfig(vault, 'plugins/calendar/data.json');
  if (settings?.enabled === true) {
    const config = fromSettings(settings, 'gggg-[W]ww');
    return { ...config, month: monthOptions(calendar, config.format, monthSettings) };
  }
  if (calendar && (Object.hasOwn(calendar, 'weeklyNoteFormat') || Object.hasOwn(calendar, 'weeklyNoteFolder') ||
    Object.hasOwn(calendar, 'weeklyNoteTemplate'))) {
    const config = fromSettings({ folder: calendar.weeklyNoteFolder, format: calendar.weeklyNoteFormat, template: calendar.weeklyNoteTemplate }, 'gggg-[W]ww');
    return { ...config, month: monthOptions(calendar, config.format, monthSettings) };
  }
  const { folder } = await journalConfig(vault, 'day');
  return { folder, format: 'GGGG-[W]WW', template: '', month: monthOptions(calendar, 'GGGG-[W]WW', monthSettings) };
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

function journalName(day: DateKey, config: JournalConfig): string {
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

function notePath(folder: string, name: string): string {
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

async function createJournal(app: App, path: string, name: string, config: JournalConfig, day: DateKey, period: JournalPeriod) {
  const { vault, metadataCache } = app;
  const foldManager = (app as App & { foldManager?: JournalFoldManager }).foldManager;
  let content = '';
  let templateFolds: unknown;
  if (config.template) {
    const file = vault.getFileByPath(notePath('', config.template)) ??
      metadataCache.getFirstLinkpathDest(normalizePath(config.template), '');
    if (!file) throw new Error('The configured journal template could not be found.');
    const text = await vault.cachedRead(file);
    content = period === 'day'
      ? renderDailyTemplate(text, day, name, config.format)
      : renderWeeklyTemplate(text, day, name, config);
    try { templateFolds = foldManager?.load?.(file); }
    catch (error) { console.warn('EssorN Calendar could not read the journal template folding.', error); }
  }
  const folders = path.split('/').slice(0, -1);
  let current = '';
  for (const folder of folders) {
    current = current ? `${current}/${folder}` : folder;
    if (!vault.getFolderByPath(current)) {
      try { await vault.createFolder(current); }
      catch (error) { if (!(vault.getAbstractFileByPath(current) instanceof TFolder)) throw error; }
    }
  }
  let note: TFile;
  try { note = await vault.create(path, content); }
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

function templateTimestamp(day: DateKey, now: moment.Moment): moment.Moment {
  return moment(day, 'YYYY-MM-DD', now.locale(), true).set({
    hour: now.hour(), minute: now.minute(), second: now.second(),
  });
}

function renderDailyTemplate(text: string, day: DateKey, name: string, format: string): string {
  const now = moment();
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

function renderWeeklyTemplate(text: string, day: DateKey, name: string, { format, month }: JournalConfig): string {
  const now = moment();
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
