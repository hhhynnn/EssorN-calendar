import { MarkdownView, TFile, TFolder, moment, normalizePath } from 'obsidian';
import type { App, Vault } from 'obsidian';
import { changeStatus, currentLine, insertTask, isDone, nextTaskLine, parseTasks, replaceLine, updateTask, validateDraft, writeNewTask } from './markdown.ts';
import type { Draft, Task } from './markdown.ts';
import { dateKey } from './time.ts';
import type { DateKey } from './time.ts';
import type { Entry } from './layout.ts';

interface DailyConfig { folder: string; format: string; template: string }

export class TaskStore {
  private files = new Map<string, Task[]>();
  private pending = new Map<string, symbol>();
  private creating = new Map<string, Promise<TFile>>();
  private stopped = false;

  constructor(private app: App, private changed: () => void) {}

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
    let changed = false;
    for (const key of this.pending.keys()) if (key === path || key.startsWith(`${path}/`)) this.pending.delete(key);
    for (const key of this.files.keys()) if (key === path || key.startsWith(`${path}/`)) changed = this.files.delete(key) || changed;
    if (changed) this.changed();
  }

  clear() {
    this.stopped = true;
    this.pending.clear();
    this.files.clear();
  }

  entries(): Entry[] {
    return [...this.files].flatMap(([path, tasks]) => tasks.map((task) => ({ path, task })));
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
    const leaf = workspace.getLeaf(false);
    await leaf.openFile(file, { active: true, eState: { line } });
    if (leaf.view instanceof MarkdownView && leaf.view.editor) {
      const editor = leaf.view.editor;
      const point = { line, ch: 0 };
      editor.setCursor(point);
      editor.scrollIntoView({ from: point, to: point }, true);
    }
  }

  async mutate(entry: Entry, operation: (task: Task) => string | null, complete = false) {
    const file = this.file(entry);
    await this.app.vault.process(file, (text) => {
      const line = operation(entry.task);
      const edited = complete && line ? parseTasks(line)[0] : null;
      return replaceLine(text, entry.task, line, edited ? nextTaskLine(edited, dateKey(new Date())) : null);
    });
    await this.refresh(file);
  }

  update(entry: Entry, draft: Draft) {
    if (!validateDraft(draft)) throw new Error('Enter a task description and a valid time range.');
    return this.mutate(entry, (task) => updateTask(task, draft, dateKey(new Date())), isDone(draft.status) && !isDone(entry.task.status));
  }

  status(entry: Entry, status: string) {
    return this.mutate(entry, (task) => changeStatus(task, status, dateKey(new Date())), isDone(status) && !isDone(entry.task.status));
  }

  delete(entry: Entry) { return this.mutate(entry, () => null); }

  async add(draft: Draft, heading: string) {
    if (!validateDraft(draft)) throw new Error('Enter a task description and a valid time range.');
    const file = await this.dailyNote(draft.start.date);
    const line = writeNewTask(draft, dateKey(new Date()));
    await this.app.vault.process(file, (text) => insertTask(text, line, heading));
    await this.refresh(file);
  }

  private async dailyNote(day: DateKey): Promise<TFile> {
    const { vault } = this.app;
    const config = await dailyConfig(vault);
    const selected = moment(day, 'YYYY-MM-DD', true);
    const name = selected.format(config.format);
    const path = notePath(config.folder, name);
    const existing = vault.getFileByPath(path);
    if (existing) return existing;
    const pending = this.creating.get(path);
    if (pending) return pending;
    const creation = createDaily(vault, path, config.template, day);
    this.creating.set(path, creation);
    try { return await creation; } finally { this.creating.delete(path); }
  }
}

async function dailyConfig(vault: Vault): Promise<DailyConfig> {
  const defaults = { folder: '', format: 'YYYY-MM-DD', template: '' };
  const path = normalizePath(`${vault.configDir}/daily-notes.json`);
  if (!await vault.adapter.exists(path)) return defaults;
  const options: unknown = JSON.parse(await vault.adapter.read(path));
  if (!options || typeof options !== 'object') return defaults;
  return Object.fromEntries(Object.entries(defaults).map(([key, fallback]) => {
    const value = (options as Record<string, unknown>)[key];
    return [key, typeof value === 'string' && value.trim() ? value.trim() : fallback];
  })) as unknown as DailyConfig;
}

function notePath(folder: string, name: string): string {
  const parts = [folder, name].join('/').split('/').filter(Boolean);
  if (!name || parts.some((part) => part === '.' || part === '..' || /[\\:*?"<>|\u0000-\u001F]/u.test(part))) {
    throw new Error('Daily notes settings produce an invalid Markdown path.');
  }
  if (!parts[0] || parts[0].startsWith('.')) throw new Error('Choose a daily notes location inside the vault.');
  return normalizePath(parts.join('/').replace(/\.md$/i, '') + '.md');
}

async function createDaily(vault: Vault, path: string, template: string, day: DateKey) {
  const folders = path.split('/').slice(0, -1);
  let current = '';
  for (const folder of folders) {
    current = current ? `${current}/${folder}` : folder;
    if (!vault.getFolderByPath(current)) {
      try { await vault.createFolder(current); }
      catch (error) { if (!(vault.getAbstractFileByPath(current) instanceof TFolder)) throw error; }
    }
  }
  let content = '';
  if (template) {
    const file = vault.getFileByPath(notePath('', template));
    if (!file) throw new Error('The daily note template configured in Obsidian could not be found.');
    const text = await vault.cachedRead(file);
    const title = path.split('/').at(-1)?.slice(0, -3) ?? '';
    const date = moment(day, 'YYYY-MM-DD', true);
    content = text.replace(/{{\s*(date|time|title)\s*(?::([^}]+))?}}/gi, (_match, key: string, pattern?: string) => {
      switch (key.toLowerCase()) {
        case 'date': return date.format(pattern?.trim() || 'YYYY-MM-DD');
        case 'time': return moment().format(pattern?.trim() || 'HH:mm');
        default: return title;
      }
    });
  }
  try { return await vault.create(path, content); }
  catch (error) {
    const concurrent = vault.getFileByPath(path);
    if (concurrent) return concurrent;
    throw error;
  }
}
