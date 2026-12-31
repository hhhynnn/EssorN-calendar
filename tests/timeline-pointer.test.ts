import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { allDayOn, arrange, dayEntry, entryDone } from '../src/layout.ts';
import { scheduleKey, replayTarget, waitForNavigation } from '../src/schedule-replay.ts';
import { scheduleEdit } from '../src/arrange-tasks.ts';
import { dateSpan, groupTodos, timedSchedule } from '../src/todos.ts';
import { editTaskFields, linkTaskNote, parseTask, parseTasks, updateTask, writeNewTask } from '../src/markdown.ts';
import type { OnTaskSaved, TodoCompletion } from '../src/store.ts';
import type { Entry } from '../src/layout.ts';
import type { Draft } from '../src/markdown.ts';
import { defaultLabels, normalizeMonthSettings } from '../src/settings.ts';
import { TimelineAxis } from '../src/timeline-layout.ts';
import { WeekColumns } from '../src/parallel-layout.ts';
import type { JournalOverrides, MonthSettings, WeeklyNoteSettings } from '../src/settings.ts';
import { weekStart as startOfWeek } from '../src/time.ts';
import type { Range, Stamp } from '../src/time.ts';

const directory = fileURLToPath(new URL('../', import.meta.url));
const [bundle] = (await build({
  stdin: { contents: "export { MovePreview } from './src/move-preview.ts'; export { customFilter } from './src/todo-filters.ts'; export { createTodoRows } from './src/month-todos.ts'; export { todoRepeatHint, completionMessage, todoCompletionBubble } from './src/todo-repeat.ts'; export { PlannerTimeline } from './src/planner-timeline.ts'; export { PlannerMonth } from './src/planner-month.ts'; export { ParallelView } from './src/parallel.ts'; export { taskActions } from './src/task-menu.ts'; export { AllDayGesture, registerDrop } from './src/all-day-drag.ts'; export { CalendarView } from './src/timeline.ts'; export { CalendarSidebar, viewTypes } from './src/sidebar.ts'; export { legacyTaskMarker, TaskStore } from './src/store.ts'; export { CreateJournalDialog, DeleteDialog, TaskDialog } from './src/dialogs.ts'; export { renderMonth } from './src/month.ts'; export { parseDateInput, moveTaskDate, spansDates, TaskRangeDialog } from './src/task-date-picker.ts'; export { CardTooltip } from './src/task-tooltip.ts'; export { MarkdownView } from 'obsidian';", resolveDir: directory },
  bundle: true,
  format: 'esm',
  platform: 'node',
  write: false,
  logLevel: 'silent',
  plugins: [{
    name: 'obsidian-test-runtime',
    setup(builder) {
      builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian', namespace: 'test' }));
      builder.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ resolveDir: directory, contents: String.raw`
        export class ItemView { async setState() {} }
        export class Menu {
          addItem() {}
          showAtPosition(position) { this.position = position; }
        }
        export class Modal {
          constructor(app) { this.app = app; app?.initModal?.(this); }
          open() {
            this.onOpen();
            this.app?.focusFirstControl?.(this.contentEl);
          }
        }
        export class Notice {}
        export class Scope { register() {} }
        export class Setting {}
        export class MarkdownView {}
        export class TFile {}
        export class TFolder {}
        import moment from 'moment';
        import 'moment/locale/fr';
        moment.locale('en');
        export { moment };
        export const normalizePath = (path) => path;
        export const setIcon = () => {};
        export const setTooltip = (target, text) => { target.tooltip = text; };
        export const parseFrontMatterTags = (frontmatter) => frontmatter.tags;
        export function getFrontMatterInfo(content) {
          const match = /^---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)(?:\r?\n|$)/.exec(content);
          return { exists: Boolean(match), frontmatter: match?.[1] ?? '' };
        }
        export function parseYaml(frontmatter) {
          const tags = frontmatter.split('\n').find(line => line.startsWith('tags:'));
          return tags ? { tags: JSON.parse(tags.slice(5).trim()) } : {};
        }
        export const getLanguage = () => 'en';
        export const Platform = {isMacOS:true};
      ` }));
    },
  }],
})).outputFiles;
const { MovePreview, customFilter, createTodoRows, todoRepeatHint, completionMessage, todoCompletionBubble, PlannerTimeline, PlannerMonth, ParallelView, taskActions, AllDayGesture, registerDrop, CalendarView, CalendarSidebar, viewTypes, legacyTaskMarker, TaskStore, CreateJournalDialog, DeleteDialog, TaskDialog, renderMonth, parseDateInput, moveTaskDate, spansDates, TaskRangeDialog, CardTooltip, MarkdownView } = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`);

test('standalone and main tasks offer Delete task without a cancellation status', () => {
  const calls: string[] = [];
  const handlers = { status: (status: string) => calls.push(status), remove: () => calls.push('delete'), edit: () => calls.push('edit') };
  const items = taskActions(false, handlers);
  assert.deepEqual(items.map((item: { icon: string }) => item.icon), ['check', 'trash', 'pencil']);
  assert.equal(items[1].title, 'Delete task');
  for (const item of items) {
    assert.ok(item.title);
    item.run();
  }
  const done = taskActions(true, handlers);
  assert.equal(done[0].icon, 'rotate-ccw');
  done[1].run();
  done[0].run();
  assert.deepEqual(calls, ['x', 'delete', 'edit', 'delete', ' ']);
});

test('Cancel subtask on a child only removes that block, separate from Delete main task', () => {
  for (const done of [false, true]) {
    const calls: string[] = [];
    const items = taskActions(done, {
      status() {}, edit() {}, unassign: () => calls.push('block'), remove: () => calls.push('main'),
    });
    assert.equal(items[1].title, 'Cancel subtask');
    assert.equal(items[2].title, 'Delete main task');
    items[1].run();
    assert.deepEqual(calls, ['block']);
    items[2].run();
    assert.deepEqual(calls, ['block', 'main']);
  }
});

test('reads a saved legacy task marker, including an explicitly empty marker', async () => {
  const files = new Map<string, string>();
  const base = '.obsidian/plugins/wunderland-calendar/';
  const vault = { configDir: '.obsidian', adapter: {
    exists: async (path: string) => files.has(path),
    read: async (path: string) => files.get(path),
  } };
  assert.deepEqual(await legacyTaskMarker(vault), {});
  files.set(base + 'manifest.json', '{}');
  assert.deepEqual(await legacyTaskMarker(vault), { taskPrefix: '🎯', showTaskPrefix: true });
  files.set(base + 'data.json', JSON.stringify({ globalTaskFilter: '#plan ', showGlobalFilterInTaskText: false }));
  assert.deepEqual(await legacyTaskMarker(vault), { taskPrefix: '#plan', showTaskPrefix: false });
  files.set(base + 'data.json', JSON.stringify({ globalTaskFilter: '' }));
  assert.deepEqual(await legacyTaskMarker(vault), { taskPrefix: '', showTaskPrefix: true });
});

test('the month and timeline share journal settings and use Calendar-compatible templates', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 16, 14, 3) });
  const day = '2026-12-31';
  const path = 'Journal/2026/12-31.md';
  const raw = '# {{title}}\n{{date}} · {{yesterday}} · {{tomorrow}}\n' +
    '{{date+1d:YYYY-MM-DD}} / {{time:YYYY-MM-DD HH:mm}} / {{time}}\n' +
    '<% tp.file.title %>\n\n## Agenda\n';
  const template = { path: 'Templates/Daily.md', name: 'Daily.md', basename: 'Daily', text: raw, extension: 'md' };
  const files = new Map([[template.path, template]]);
  const folders = new Set<string>();
  const opened: string[] = [];
  const panes: Array<'split' | false> = [];
  const created: string[] = [];
  const prompted: string[] = [];
  const folds = { folds: [{ from: 0, to: 2 }], lines: raw.split('\n').length };
  const weeklyFolds = { folds: [{ from: 0, to: 1 }], lines: 3 };
  const savedFolds = new Map<string, typeof folds>();
  const journalOverrides: JournalOverrides = { day: { folder: 'Journal', format: 'YYYY/MM-DD', template: 'Daily' } };
  const configs = new Map([
    ['.obsidian/daily-notes.json', JSON.stringify({ folder: 'Core', template: template.path })],
  ]);
  let weeklyNotes: WeeklyNoteSettings | undefined;
  let monthSettings: MonthSettings | undefined;
  let taskPrefix: string | undefined;
  const store = new TaskStore({
    vault: {
      configDir: '.obsidian',
      adapter: { exists: async (path: string) => configs.has(path), read: async (path: string) => configs.get(path) },
      getFileByPath: (path: string) => files.get(path),
      getMarkdownFiles: () => [...files.values()],
      getFolderByPath: (path: string) => folders.has(path),
      createFolder: async (path: string) => folders.add(path),
      cachedRead: async (file: typeof template) => file.text,
      async create(path: string, text: string) {
        const name = path.split('/').at(-1)!;
        const file = { path, name, basename: name.slice(0, -3), text, extension: 'md' };
        created.push(path);
        files.set(path, file);
        return file;
      },
      async process(file: typeof template, change: (text: string) => string) { file.text = change(file.text); },
    },
    metadataCache: {
      getFirstLinkpathDest: (name: string) => name === 'Daily' ? template : null,
    },
    foldManager: {
      load(file: typeof template) { return file === template ? folds : weeklyFolds; },
      save(file: typeof template, state: typeof folds) { savedFolds.set(file.path, state); },
    },
    workspace: { getLeaf: (mode: 'split' | false) => {
      panes.push(mode);
      return { async openFile(file: typeof template) {
        assert.ok(savedFolds.has(file.path), 'The editor opened before its template folds were saved');
        opened.push(file.path);
      } };
    } },
  }, () => {}, () => ({ journalOverrides, weeklyNotes, monthSettings, taskPrefix }));

  const cancel = async (name: string) => { prompted.push(name); return false; };
  const confirm = async (name: string) => { prompted.push(name); return true; };
  assert.equal(await store.openJournal(day, 'day', cancel), false);
  assert.deepEqual(prompted, ['2026/12-31']);
  assert.equal(folders.size, 0);
  assert.deepEqual(created, []);
  assert.deepEqual(opened, []);
  assert.equal(savedFolds.size, 0);

  assert.equal(await store.openJournal(day, 'day', confirm), true);
  const daily = files.get(path);
  assert.ok(daily);
  assert.deepEqual(opened, [path]);
  assert.deepEqual(savedFolds.get(path), folds);
  assert.match(daily.text, /^# 2026\/12-31\n2026\/12-31 · 2026\/12-30 · 2027\/01-01\n2027-01-01 \/ 2026-12-31 (\d{2}:\d{2}) \/ \1\n<% tp.file.title %>\n\n## Agenda\n$/);

  daily.text = '---\ntags: ["#work"]\n---\n' + daily.text.replace('<% tp.file.title %>', 'A journal entry already written');
  assert.deepEqual(await store.journalDate(daily), { day, period: 'day' });
  assert.equal(await store.findJournal(day, 'day'), daily);
  assert.deepEqual(await store.monthMarks([day, '2026-12-30'], []), new Map([
    [`day-${day}`, { words: 1, hasTasks: false, tags: ['#work'] }],
  ]));
  await store.add({ title: 'Review notes', status: ' ', start: { date: day, minute: 540 }, end: { date: day, minute: 570 } }, '## Agenda');
  assert.equal(await store.openJournal(day, 'day', confirm, true), true);
  assert.deepEqual(created, [path]);
  assert.deepEqual(opened, [path, path]);
  assert.deepEqual(panes, [false, 'split']);
  assert.deepEqual(prompted, ['2026/12-31', '2026/12-31']);
  assert.match(daily.text, /A journal entry already written\n\n## Agenda\n\n- \[ \] Review notes/);
  assert.equal((await store.monthMarks([day], [])).get(`day-${day}`).hasTasks, true);
  assert.equal(template.text, raw);

  delete journalOverrides.day;
  assert.equal(await store.openJournal('2027-01-02', 'day', confirm), true);
  assert.equal(opened.at(-1), 'Core/2027-01-02.md');
  assert.match(files.get('Core/2027-01-02.md')!.text, /^# 2027-01-02\n2027-01-02 · 2027-01-01 · 2027-01-03\n/);

  const differentDay = '2027-01-02';
  const markerTask = { title: 'Timeline note', status: ' ', start: { date: differentDay, minute: 720 }, end: { date: differentDay, minute: 750 } };
  taskPrefix = '#plan';
  assert.deepEqual(store.entries(), []);
  await store.add(markerTask, '## Agenda');
  const [marked] = store.entries();
  assert.ok(marked);
  assert.match(marked.task.raw, /^- \[ \] #plan Timeline note /);
  await store.update(marked, { ...markerTask, title: 'Updated timeline note' });
  const [updated] = store.entries();
  assert.ok(updated);
  assert.match(updated.task.raw, /^- \[ \] #plan Updated timeline note /);
  assert.match(linkTaskNote(updated.task, '[[Details]]', differentDay, taskPrefix), /^- \[ \] #plan \[\[Details\]\] /);
  taskPrefix = '';
  assert.equal(store.entries().length, 2);

  const weeklyTemplate = { path: 'Templates/Week.md', name: 'Week.md', basename: 'Week', extension: 'md',
    text: '# {{title}}\n{{sunday:YYYY-MM-DD}} → {{monday:YYYY-MM-DD}}\n' };
  files.set(weeklyTemplate.path, weeklyTemplate);
  configs.set('.obsidian/plugins/calendar/data.json', JSON.stringify({
    localeOverride: 'en', weekStart: 'sunday', showWeeklyNote: true,
    weeklyNoteFolder: 'Weekly', weeklyNoteFormat: 'gggg/[W]ww', weeklyNoteTemplate: weeklyTemplate.path,
  }));
  assert.deepEqual(await store.monthOptions(), { locale: 'en', rule: { firstDay: 0, januaryDay: 1 }, showWeeks: true });
  const weekStart = '2026-12-27';
  const weekPath = 'Weekly/2027/W01.md';
  assert.equal(await store.openJournal(weekStart, 'week', confirm), true);
  assert.equal(opened.at(-1), weekPath);
  assert.deepEqual(savedFolds.get(weekPath), weeklyFolds);
  const weekly = files.get(weekPath);
  assert.ok(weekly);
  assert.equal(weekly.text, '# 2027/W01\n2026-12-27 → 2026-12-28\n');
  assert.deepEqual(await store.journalDate(weekly), { day: weekStart, period: 'week' });
  assert.equal(await store.openJournal(weekStart, 'week', cancel), true);
  assert.equal(created.filter((path) => path === weekPath).length, 1);

  const inherited = await store.weeklyNoteSettings();
  assert.deepEqual(inherited, { folder: 'Weekly', format: 'gggg/[W]ww', template: weeklyTemplate.path, showWeeks: true });
  weeklyNotes = { ...inherited, folder: 'Own weekly', showWeeks: false };
  assert.equal((await store.monthOptions()).showWeeks, false);
  assert.equal(await store.findJournal(weekStart, 'week'), undefined);
  assert.equal(await store.openJournal(weekStart, 'week', cancel), false);
  assert.equal(files.has('Own weekly/2027/W01.md'), false);
  assert.equal(await store.openJournal(weekStart, 'week', confirm, true), true);
  const owned = files.get('Own weekly/2027/W01.md');
  assert.ok(owned);
  assert.equal(owned.text, weekly.text);
  assert.deepEqual(await store.journalDate(owned), { day: weekStart, period: 'week' });
  assert.equal((await store.monthMarks([], [weekStart])).get(`week-${weekStart}`).words, 1);
  assert.equal(panes.at(-1), 'split');

  configs.delete('.obsidian/plugins/calendar/data.json');
  weeklyNotes = { folder: '', format: 'GGGG/[Week-]WW', template: weeklyTemplate.path, showWeeks: true };
  assert.equal(await store.openJournal('2026-12-28', 'week', confirm), true);
  assert.equal(opened.at(-1), '2026/Week-53.md');
  assert.equal(files.get('2026/Week-53.md')?.text, '# 2026/Week-53\n2027-01-03 → 2026-12-28\n');
  assert.deepEqual(await store.journalDate(files.get('2026/Week-53.md')), { day: '2026-12-28', period: 'week' });
  assert.equal((await store.weeklyNoteSettings()).showWeeks, true);
  assert.equal(await store.findJournal('2027-01-02', 'day'), files.get('Core/2027-01-02.md'));
  weeklyNotes = { folder: 'Localized', format: 'gggg/[Week-]ww', template: weeklyTemplate.path, showWeeks: true };
  weeklyTemplate.text = [
    '# {{title}}',
    '{{date}} / {{time}}',
    '{{date:gggg-[W]ww}} → {{date+1w:gggg-[W]ww}} / {{DATE+1w}}',
    '{{date-1d:YYYY-MM-DD}}',
    '{{time:YYYY-MM-DD HH:mm}} / {{time-2h:YYYY-MM-DD HH:mm}} / {{date:YYYY-MM-DD HH:mm}}',
    '{{sunday:dddd YYYY-MM-DD}} → {{monday:dddd YYYY-MM-DD}}',
    '<% tp.file.title %> {{custom}} {{title+1d}}',
    '',
  ].join('\n');
  monthSettings = { weekStart: 'sunday', locale: 'fr', wordsPerDot: 0 };
  const localized = await store.monthOptions();
  assert.deepEqual(localized, { locale: 'fr', rule: { firstDay: 0, januaryDay: 3 }, showWeeks: true });
  const selectedWeek = startOfWeek('2026-12-31', localized.rule);
  assert.equal(selectedWeek, '2026-12-27');
  assert.equal(await store.openJournal(selectedWeek, 'week', cancel), false);
  assert.equal(await store.openJournal(selectedWeek, 'week', confirm), true);
  const localizedNote = files.get('Localized/2026/Week-53.md');
  assert.ok(localizedNote);
  assert.equal(localizedNote.text, [
    '# 2026/Week-53',
    '2026/Week-53 / 2026/Week-53',
    '2026-W53 → 2027-W01 / 2027/Week-01',
    '2026-12-26',
    '2026-12-27 14:03 / 2026-12-27 12:03 / 2026-12-27 14:03',
    'dimanche 2026-12-27 → lundi 2026-12-28',
    '<% tp.file.title %> {{custom}} {{title+1d}}',
    '',
  ].join('\n'));
  assert.deepEqual(await store.journalDate(localizedNote), { day: selectedWeek, period: 'week' });
  assert.equal((await store.monthMarks([], [selectedWeek])).get('week-' + selectedWeek)?.words, 0);
  assert.equal(await store.findJournal('2027-01-02', 'day'), files.get('Core/2027-01-02.md'));
  monthSettings = undefined;
  weeklyNotes = undefined;
  assert.deepEqual(await store.weeklyNoteSettings(), { folder: 'Core', format: 'GGGG-[W]WW', template: '', showWeeks: true });
});

test('monthly and yearly journals use their own paths and templates and fall back to the daily folder', async () => {
  let journalOverrides: JournalOverrides = {
    month: { folder: 'Monthly', format: 'YYYY年MM月记录', template: 'Templates/Month' },
    year: { folder: 'Yearly', format: 'YYYY年规划', template: 'Templates/Year.md' },
  };
  const note = (path: string, text: string) => {
    const name = path.split('/').at(-1)!;
    return { path, name, basename: name.slice(0, -3), extension: 'md', text };
  };
  const files = new Map(['Month', 'Year'].map(type => {
    const item = note('Templates/' + type + '.md', type + ' {{title}} · {{date:YYYY-MM-DD}} · {{created:YYYY}}');
    return [item.path, item];
  }));
  const opened: [string, string | boolean][] = [];
  let reads = 0;
  const store = new TaskStore({
    vault: {
      configDir: '.obsidian',
      adapter: {
        exists: async (path: string) => path.endsWith('daily-notes.json'),
        read: async (path: string) => {
          assert.equal(path, '.obsidian/daily-notes.json');
          reads++;
          return JSON.stringify({ folder: 'Daily', template: 'Missing' });
        },
      },
      getFolderByPath: () => true,
      getFileByPath: (path: string) => files.get(path),
      getMarkdownFiles: () => [...files.values()],
      cachedRead: async (entry: { text: string }) => entry.text,
      create: async (path: string, text: string) => {
        assert.ok(!files.has(path));
        const item = note(path, text);
        files.set(path, item);
        return item;
      },
    },
    workspace: { getLeaf: (mode: string | boolean) => ({ openFile: async (item: { path: string }) => opened.push([item.path, mode]) }) },
  }, () => {}, () => ({ journalOverrides }));
  const accept = async () => true;
  assert.equal(await store.openJournal('2027-02-01', 'month', async () => false), false);
  assert.equal(files.size, 2);
  await store.openJournal('2027-02-20', 'month', accept);
  await store.openJournal('2027-02-20', 'year', accept, true);
  assert.deepEqual(opened, [['Monthly/2027年02月记录.md', false], ['Yearly/2027年规划.md', 'split']]);
  const monthly = files.get(opened[0][0])!, yearly = files.get(opened[1][0])!;
  assert.match(monthly.text, /^Month 2027年02月记录 · 2027-02-01 · \d{4}$/);
  assert.match(yearly.text, /^Year 2027年规划 · 2027-01-01 · \d{4}$/);
  reads = 0;
  assert.deepEqual(await store.journalDate(monthly), { day: '2027-02-01', period: 'month' });
  assert.equal(reads, 1);
  assert.deepEqual(await store.journalDate(yearly), { day: '2027-01-01', period: 'year' });
  yearly.text = 'User plans';
  await store.openJournal('2027-12-01', 'year', () => assert.fail('unexpected prompt'));
  assert.equal(yearly.text, 'User plans');
  assert.equal(files.size, 4);
  journalOverrides = {};
  await store.openJournal('2027-02-20', 'month', accept);
  await store.openJournal('2027-02-20', 'year', accept);
  assert.equal(files.get('Daily/2027-02.md')?.text, '');
  assert.equal(files.get('Daily/2027.md')?.text, '');
});

test('the daily template separates the selected day from creation time and keeps automatic entries at the bottom', async context => {
  const now = new Date(2026, 11, 16, 14, 3);
  context.mock.timers.enable({ apis: ['Date'], now });
  const raw = await readFile(new URL('../templates/daily.zh-CN.md', import.meta.url), 'utf8');
  const template = { path: 'Templates/Daily.md', name: 'Daily.md', basename: 'Daily', extension: 'md', text: raw, stat: { ctime: 0 } };
  const files = new Map([[template.path, template]]);
  const store = new TaskStore({
    vault: {
      configDir: '.obsidian',
      adapter: {
        exists: async (path: string) => path === '.obsidian/daily-notes.json',
        read: async () => JSON.stringify({ folder: 'Daily', format: 'YYYY年MM月DD日', template: template.path }),
      },
      getFileByPath: (path: string) => files.get(path),
      getMarkdownFiles: () => [...files.values()],
      getFolderByPath: () => true,
      cachedRead: async (file: typeof template) => file.text,
      async create(path: string, text: string, options?: { ctime: number }) {
        const name = path.split('/').at(-1)!;
        const file = { path, text, name, basename: name.slice(0, -3), extension: 'md', stat: { ctime: options?.ctime ?? Date.now() } };
        files.set(path, file);
        return file;
      },
      async process(file: typeof template, change: (text: string) => string) { return file.text = change(file.text); },
    },
    workspace: { getLeaf: () => ({ openFile: async () => {} }) },
  }, () => {});
  const day = '2027-01-01';
  await store.openJournal(day, 'day', async () => true);
  const daily = files.get('Daily/2027年01月01日.md')!;
  assert.doesNotMatch(daily.text, /<%|{{|打卡|健身|阅读|Gantt Calendar/);
  assert.match(daily.text, /week: "2026-53"/);
  assert.match(daily.text, /creation date: "2026-12-16 14:03"/);
  assert.equal(daily.stat.ctime, now.getTime());
  assert.ok(daily.text.includes('<< [[2026年12月31日]] | [[2027年01月02日]] >>'));
  daily.text = daily.text.replace('%% AI 生成日报 %%', '%% AI 生成日报 %%\n日报正文').replace('## 记忆', '## 记忆\n手写内容');
  const original = daily.text.split('## EssorN 日程')[0];
  const start = new Date(2027, 0, 1, 9).getTime(), ms = 25 * 60 * 1000;
  const record = { id: 'session-1', day, start, end: start + ms, ms, overtime: 0, completed: true };
  await store.saveFocus(record);
  await store.addTodo('First', day, '', async () => true);
  await store.add({ title: 'Second', status: ' ', start: { date: day, minute: 540 }, end: { date: day, minute: 570 } }, '');
  await store.saveFocus(record);
  assert.equal(daily.text.split('## EssorN 日程')[0], original);
  assert.match(daily.text, /## EssorN 日程\n\n- \[ \] First 📅 2027-01-01\n- \[ \] Second [^\n]+\n+## 专注记录\n\n- .*%%(?:专注|Focus)#01%%/);
  assert.deepEqual((await store.focusHistory(day)).rows, [record]);
  assert.equal(store.entries().length, 2);
  await store.addTodo('Manual', day, '今日待办', async () => true);
  assert.ok(daily.text.indexOf('Manual') < daily.text.indexOf('## 记忆'));
  assert.equal(template.text, raw);

  // An external creator can leave the creation token behind. Use the file's timestamp.
  const other = { ...daily, path: 'Daily/2026年12月08日.md', basename: '2026年12月08日', name: '2026年12月08日.md',
    text: raw, stat: { ctime: new Date(2026, 11, 22, 20, 36).getTime() } };
  files.set(other.path, other);
  await store.refresh(other);
  assert.equal(other.text, raw);
  await store.refresh(other, 'create');
  assert.match(other.text, /week: "2026-50"/);
  assert.match(other.text, /creation date: "2026-12-22 20:36"/);
  assert.ok(other.text.includes('<< [[2026年12月07日]] | [[2026年12月09日]] >>'));
  await store.refresh(template, 'create');
  assert.equal(template.text, raw);
});

test('month and timeline wait for the same journal to finish creating', async () => {
  const day = '2057-06-04';
  const path = `Journal/${day}.md`;
  const template = { path: 'Daily.md', name: 'Daily.md', extension: 'md', text: '# {{title}}\n\n## Agenda\n' };
  const draft = { title: 'A shared task', status: ' ', start: { date: day, minute: 540 }, end: { date: day, minute: 570 } };
  for (const monthFirst of [false, true]) {
    let entered!: () => void;
    let finishCreation!: () => void;
    const started = new Promise<void>((resolve) => { entered = resolve; });
    const inProgress = new Promise<void>((resolve) => { finishCreation = resolve; });
    const events: string[] = [];
    let note: typeof template | undefined;
    let creates = 0;
    let prompts = 0;
    const confirm = async () => { prompts++; return true; };
    const store = new TaskStore({
      vault: {
        configDir: '.obsidian',
        adapter: {
          exists: async (name: string) => name.endsWith('/daily-notes.json'),
          read: async () => JSON.stringify({ folder: 'Journal', template: template.path }),
        },
        getFileByPath: (name: string) => name === template.path ? template : name === path ? note : undefined,
        getMarkdownFiles: () => note ? [template, note] : [template],
        getFolderByPath: () => true,
        cachedRead: async (file: typeof template) => file.text,
        async create(name: string, text: string) {
          assert.equal(name, path);
          creates++;
          const file = { path: name, name: `${day}.md`, extension: 'md', text };
          if (monthFirst) note = file;
          entered();
          await inProgress;
          return note = file;
        },
        async process(file: typeof template, change: (text: string) => string) {
          events.push('write');
          file.text = change(file.text);
        },
      },
      workspace: { getLeaf: () => ({ async openFile() { events.push('open'); } }) },
      foldManager: { load: () => ({ folds: [] }), save() { events.push('folds'); } },
    }, () => {});
    const open = () => store.openJournal(day, 'day', confirm);
    const add = () => store.add(draft, '## Agenda');
    const first = monthFirst ? open() : add();
    await started;
    const second = monthFirst ? add() : open();
    let found = false;
    const preview = store.findJournal(day, 'day').then((file: typeof note) => { found = true; return file; });
    await new Promise<void>((resolve) => { setImmediate(resolve); });
    const whileCreating = { events: [...events], prompts, found };
    finishCreation();
    const [one, two, resolved] = await Promise.all([first, second, preview]);

    assert.deepEqual(whileCreating, { events: [], prompts: monthFirst ? 1 : 0, found: false });
    assert.equal(monthFirst ? one : two, true);
    assert.equal(creates, 1);
    assert.equal(resolved, note);
    assert.equal(events[0], 'folds');
    assert.deepEqual(events.slice(1).sort(), ['open', 'write']);
    assert.match(note!.text, /^# 2057-06-04\n\n## Agenda\n\n- \[ \] A shared task /);
  }
});

test('month settings distinguish inherited values, an explicit zero, and the system locale', () => {
  assert.equal(normalizeMonthSettings({ wordsPerDot: -1, weekStart: 'unknown', locale: '%' }), undefined);
  assert.deepEqual(normalizeMonthSettings({ wordsPerDot: 0, weekStart: 'locale', locale: 'system-default' }),
    { wordsPerDot: 0, weekStart: 'locale', locale: 'system-default' });
  assert.deepEqual(normalizeMonthSettings({ locale: 'FR' }), { locale: 'fr' });
});

test('month dots follow Calendar word groups and read checkbox markers from the latest journal text', async () => {
  const text = [
    'alpha.beta gamma,delta release-1.2',
    '学习计划和日记。'.repeat(20),
    '1. [ ] Numbered task\n+ [ ] Other list marker',
    '```md\n- [ ] Example inside code\n```',
    '* [ ] Open task',
  ];
  const days = text.map((_, index) => `2026-12-1${index}`);
  const files = new Map(days.map((day, index) => {
    const name = day + '.md';
    const path = 'Journal/' + name;
    return [path, { path, name, extension: 'md', text: text[index] }];
  }));
  let wordsPerDot = 2;
  const store = new TaskStore({
    vault: {
      configDir: '.obsidian',
      adapter: {
        exists: async (path: string) => path.endsWith('/calendar/data.json') || path.endsWith('/daily-notes.json'),
        read: async (path: string) => JSON.stringify(path.endsWith('/calendar/data.json') ? { wordsPerDot } : { folder: 'Journal' }),
      },
      getMarkdownFiles: () => [...files.values()],
      getFileByPath: (path: string) => files.get(path),
      cachedRead: async (file: { text: string }) => file.text,
    },
    metadataCache: { getFileCache: () => undefined },
  }, () => {});
  const pendingFile = files.get('Journal/' + days[4] + '.md')!;
  await store.refresh(pendingFile);
  pendingFile.text = '* [x] Completed task';
  const marks = await store.monthMarks(days, []);
  assert.deepEqual(days.map((day) => marks.get('day-' + day)?.hasTasks), [false, false, false, true, false]);
  assert.deepEqual(days.slice(0, 2).map((day) => marks.get('day-' + day)?.words), [2, 1]);
  wordsPerDot = 0;
  assert.deepEqual((await store.monthMarks([days[3]], [])).get('day-' + days[3]), { words: 0, hasTasks: true, tags: [] });
});

test('journal tags and task markers use the same Markdown even when cached metadata is older', async () => {
  const day = '2026-12-16';
  const path = day + '.md';
  const file = { path, name: path, extension: 'md', text: '---\ntags: ["#new", "🧭"]\n---\n- [x] Finished' };
  const store = new TaskStore({
    vault: {
      configDir: '.obsidian', adapter: { exists: async () => false },
      getMarkdownFiles: () => [file], getFileByPath: (target: string) => target === path ? file : undefined,
      cachedRead: async () => file.text,
    },
    metadataCache: { getFileCache: () => ({ frontmatter: { tags: ['#old'] } }) },
  }, () => {});
  const key = 'day-' + day;
  assert.deepEqual((await store.monthMarks([day], [])).get(key), { words: 1, hasTasks: false, tags: ['#new', '🧭'] });
  file.text = '---\ntags: [\n---\n- [ ] Still visible';
  assert.deepEqual((await store.monthMarks([day], [])).get(key), { words: 1, hasTasks: true, tags: [] });
  file.text = '- [ ] No properties';
  assert.deepEqual((await store.monthMarks([day], [])).get(key), { words: 1, hasTasks: true, tags: [] });
});

test('opening a task focuses its deferred source tab or creates a tab and jumps to the current line', async () => {
  const file = { path: 'Journal/2026-12-18.md' };
  const raw = '- [ ] Review 🛫 2026-12-18 09:00 📅 2026-12-18 10:00';
  const task = parseTask(raw, 0);
  assert.ok(task);
  const events: unknown[][] = [];
  const editor = {
    setCursor: (point: unknown) => events.push(['cursor', point]),
    scrollIntoView() {},
  };
  const existing = {
    id: 'source',
    isDeferred: true,
    view: undefined as unknown,
    getViewState: () => ({ state: { file: file.path } }),
    async loadIfDeferred() {
      events.push(['load', this.id]);
      this.view = Object.assign(new MarkdownView(), { file, editor });
    },
  };
  const other = { getViewState: () => ({ state: { file: 'Unrelated.md' } }) };
  const created = {
    id: 'new',
    view: Object.assign(new MarkdownView(), { file, editor }),
    async openFile(target: typeof file) { events.push(['open', target.path]); },
  };
  let leaves = [other, existing];
  const store = new TaskStore({
    vault: { getFileByPath: () => file, cachedRead: async () => '# Journal\n\n' + raw + '\n' },
    workspace: {
      getLeavesOfType: () => leaves,
      getLeaf: (mode: string) => { assert.equal(mode, 'tab'); return created; },
      setActiveLeaf: (leaf: typeof existing) => events.push(['focus', leaf.id]),
      async revealLeaf(leaf: typeof existing | typeof created) { events.push(['reveal', leaf.id]); },
    },
  }, () => {});
  await store.open({ path: file.path, task });
  assert.deepEqual(events, [['load', 'source'], ['focus', 'source'], ['cursor', { line: 2, ch: 0 }], ['reveal', 'source']]);
  leaves = [other];
  events.length = 0;
  await store.open({ path: file.path, task });
  assert.deepEqual(events, [['open', file.path], ['cursor', { line: 2, ch: 0 }], ['reveal', 'new']]);
});

test('journal paths reject control characters and unsafe segments before opening a note', async () => {
  const vault = { configDir: '.obsidian', adapter: { exists: async () => false } };
  for (const folder of ['weekly/\u0000notes', 'weekly/\u001fnotes', 'weekly/../notes', 'weekly\\notes', 'weekly:notes']) {
    const weeklyNotes = { folder, format: 'GGGG-[W]WW', template: '', showWeeks: true };
    const store = new TaskStore({ vault }, () => {}, () => ({ weeklyNotes }));
    await assert.rejects(() => store.openJournal('2026-12-17', 'week', async () => false), /invalid Markdown path/);
  }
});

test('creating a task note links the source once and cleans up a newly created note if the source write fails', async () => {
  const taskText = '- [ ] 🎯 Review #work %%[phase:: ready]%% 🛫 2026-12-18 12:45 📅 2026-12-18 13:30 ^keep';
  const noteFile = (path: string, text: string) => ({ path, basename: path.split('/').at(-1)!.slice(0, -3), extension: 'md', text });
  const source = noteFile('Diary.md', taskText + '\n');
  const files = new Map([[source.path, source]]);
  const opened: string[] = [];
  let folder = false;
  let fail = false;
  let editDuringWrite = false;
  const trashed: string[] = [];
  const store = new TaskStore({
    vault: {
      getFileByPath: (path: string) => files.get(path),
      getFolderByPath: () => folder ? {} : null,
      createFolder: async () => { folder = true; },
      read: async (file: typeof source) => file.text,
      cachedRead: async (file: typeof source) => file.text,
      create: async (path: string, body: string) => { const note = noteFile(path, body); files.set(path, note); return note; },
      process: async (file: typeof source, edit: (body: string) => string) => {
        if (editDuringWrite) files.get('Tasks/Review.md')!.text = 'User edits';
        if (fail) throw new Error('Source write failed');
        file.text = edit(file.text);
      },
    },
    fileManager: {
      trashFile: async (file: typeof source) => { trashed.push(file.path); files.delete(file.path); },
    },
    metadataCache: { getFirstLinkpathDest: (path: string) => files.get(`Tasks/${path}.md`) },
    workspace: { getLeaf: () => ({ openFile: async (file: typeof source) => { opened.push(file.path); } }) },
  }, () => {});
  const task = parseTask(taskText, 0);
  assert.ok(task);
  const entry = { path: source.path, task };
  await store.openTaskNote(entry, async () => undefined);
  assert.equal(files.size, 1);
  fail = true;
  await assert.rejects(() => store.openTaskNote(entry), /Source write failed/);
  assert.equal(files.size, 1);
  assert.equal(source.text, taskText + '\n');
  assert.deepEqual(trashed, ['Tasks/Review.md']);
  await assert.rejects(() => store.openTaskNote(entry, async () => '计划\u0000/\u001f[1]#^\\!'), /Source write failed/);
  assert.equal(trashed.at(-1), 'Tasks/计划----1----!.md');
  editDuringWrite = true;
  await assert.rejects(() => store.openTaskNote(entry), /Source write failed/);
  editDuringWrite = false;
  assert.equal(files.get('Tasks/Review.md')?.text, 'User edits');
  await assert.rejects(() => store.openTaskNote(entry), /Source write failed/);
  assert.equal(files.get('Tasks/Review.md')?.text, 'User edits');
  assert.equal(trashed.length, 2);
  fail = false;
  await store.openTaskNote(entry, async () => 'Meeting notes');
  const expected = taskText.replace('Review #work ', '#work [[Meeting notes|Review]] ') + '\n';
  assert.equal(source.text, expected);
  assert.match(files.get('Tasks/Meeting notes.md')!.text, /\*\*原任务\*\*: Review/);
  const updated = parseTask(source.text.trimEnd(), 0);
  assert.ok(updated);
  await store.openTaskNote({ path: source.path, task: updated }, async () => { throw new Error('Existing link should open without prompting'); });
  assert.deepEqual(opened, ['Tasks/Meeting notes.md', 'Tasks/Meeting notes.md']);
  assert.equal(source.text, expected);
});

function monthView(host: object = {}) {
  return new CalendarView({}, { syncDay() {}, ...host }, 'month');
}

test('native calendar tabs keep their identity when restoring a combined calendar state', async () => {
  const month = monthView();
  const timeline = new CalendarView({}, {}, 'timeline');
  const dates = { day: '2026-12-17', month: '2027-01-01' };
  await timeline.setState({ ...dates, tab: 'month' }, {});
  await month.setState({ ...dates, tab: 'timeline' }, {});
  assert.deepEqual([month.getViewType(), month.getIcon(), month.getDisplayText()], [viewTypes.month, 'calendar-days', 'Month']);
  assert.deepEqual([timeline.getViewType(), timeline.getIcon(), timeline.getDisplayText()], [viewTypes.timeline, 'timeline', 'Timeline']);
  assert.equal(timeline.legacyTab, 'month');
  assert.deepEqual(timeline.getState(), dates);
  assert.deepEqual(month.getState(), dates);
  await timeline.setState(timeline.getState(), {});
  assert.equal(timeline.legacyTab, undefined);
});

test('the single ribbon action restores only missing right sidebar tabs even with overlapping clicks', async () => {
  const rightSplit = {};
  type State = { type: string; state?: { day?: string; month?: string } };
  class Leaf {
    root = rightSplit;
    state: State = { type: 'empty' };
    view = { containerEl: { isShown: () => active === this } };
    getRoot() { return this.root; }
    getViewState() { return this.state; }
    async setViewState(state: State) { await Promise.resolve(); this.state = state; }
    detach() { leaves.splice(leaves.indexOf(this), 1); }
  }
  let active: Leaf | undefined;
  const leaves: Leaf[] = [];
  const sidebar = new CalendarSidebar({
    rightSplit,
    getLeavesOfType: (type: string) => leaves.filter(leaf => leaf.state.type === type),
    getRightLeaf(split: boolean) {
      assert.equal(split, false);
      const leaf = new Leaf();
      leaves.push(leaf);
      return leaf;
    },
    async revealLeaf(leaf: Leaf) { active = leaf; },
  });
  const repeat = () => Promise.all([sidebar.openTabs(), sidebar.openTabs(), sidebar.openTabs()]);
  await repeat();
  const [month, timeline, pomodoro] = leaves;
  assert.deepEqual(leaves.map(leaf => leaf.state.type), [viewTypes.month, viewTypes.timeline, viewTypes.pomodoro]);
  assert.equal(active, month);
  active = timeline;
  await repeat();
  assert.equal(active, timeline);
  assert.deepEqual(leaves, [month, timeline, pomodoro]);
  active = pomodoro;
  await repeat();
  assert.equal(active, pomodoro);
  active = timeline;

  const dates = { day: '2026-12-25', month: '2026-12-01' };
  timeline.state.state = dates;
  month.detach();
  await repeat();
  const restored = sidebar.right('month');
  assert.equal(active, restored);
  assert.deepEqual(restored.getViewState().state, dates);
  assert.deepEqual(leaves, [timeline, pomodoro, restored]);

  timeline.root = {}; // A view dragged to the editor does not fill the right sidebar slot.
  await repeat();
  assert.equal(leaves.length, 4);
  assert.equal(sidebar.right('month'), restored);
  assert.equal(sidebar.right('timeline'), leaves[3]);
  assert.equal(active, leaves[3]);
  assert.deepEqual(leaves[3].state, { type: viewTypes.timeline, state: dates });
  pomodoro.detach();
  await repeat();
  assert.equal(leaves.length, 4);
  assert.equal(sidebar.right('pomodoro'), leaves[3]);
});

test('opening a daily note syncs the timeline and browsing across a month updates the calendar', async () => {
  const app = { workspace: { requestSaveLayout() {} } };
  const timeline = new CalendarView({}, { syncDay: (day: string) => month.selectDay(day) }, 'timeline');
  const month = monthView({ store: { async openJournal() { return true; } }, syncDay: (day: string) => timeline.selectDay(day) });
  for (const view of [month, timeline]) {
    Object.assign(view, { app, loaded: true, root: { doc: {} }, day: '2026-12-20', month: '2026-12-01', render() {} });
  }
  await month.openJournal('2026-12-31', 'day', false);
  assert.equal(timeline.getState().day, '2026-12-31');
  timeline.switchDay('2027-01-01');
  assert.deepEqual(month.getState(), { day: '2027-01-01', month: '2027-01-01' });
  await month.openJournal('2027-01-11', 'week', false);
  await month.openJournal('2028-02-01', 'month', false);
  await month.openJournal('2028-01-01', 'year', false);
  assert.equal(timeline.getState().day, '2027-01-01');
});

test('the current weekly note command follows the configured week without navigating the sidebar', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: new Date(2027, 0, 2, 12) });
  const openings: Array<{ day: string; period: string; split: boolean }> = [];
  const view = monthView({ store: {
    monthOptions: async () => ({ rule: { firstDay: 0, januaryDay: 1 }, showWeeks: false }),
    async openJournal(day: string, period: string, _confirm: unknown, split: boolean) {
      openings.push({ day, period, split });
      return true;
    },
  } });
  Object.assign(view, { loaded: true, root: { doc: {} }, day: '2026-10-08', month: '2026-11-01' });
  const before = view.getState();
  await view.openCurrentWeek();
  assert.deepEqual(openings, [{ day: '2026-12-27', period: 'week', split: false }]);
  assert.deepEqual(view.getState(), before);
  assert.deepEqual(view.activeJournal, { day: '2026-12-27', period: 'week' });
});

test('journal settings changes stop an existing-note lookup before it can open the old path', async () => {
  let readSettings!: (value: string) => void;
  const oldSettings = new Promise<string>((resolve) => { readSettings = resolve; });
  const oldFile = { path: 'Old/2026-12-16.md' };
  const newFile = { path: 'New/2026-12-16.md' };
  const opened: string[] = [];
  let settings = oldSettings;
  const store = new TaskStore({
    vault: {
      configDir: '.obsidian',
      adapter: { exists: async () => true, read: () => settings },
      getFileByPath: (path: string) => [oldFile, newFile].find((file) => file.path === path),
    },
    workspace: { getLeaf: () => ({ async openFile(file: typeof oldFile) { opened.push(file.path); } }) },
  }, () => {});
  const confirm = async () => { assert.fail('Existing note triggered creation confirmation'); };
  const stale = store.openJournal('2026-12-16', 'day', confirm);
  await Promise.resolve();
  store.cancelJournalOpen();
  settings = Promise.resolve(JSON.stringify({ folder: 'New' }));
  readSettings(JSON.stringify({ folder: 'Old' }));
  assert.equal(await stale, false);
  assert.deepEqual(opened, []);
  assert.equal(await store.openJournal('2026-12-16', 'day', confirm), true);
  assert.deepEqual(opened, [newFile.path]);
});

test('changing journal settings drops pending weekly commands and refreshes selection', async () => {
  const requests: string[] = [];
  let readWeek!: (value: { rule: { firstDay: number; januaryDay: number }; showWeeks: boolean }) => void;
  const view = monthView({ store: {
    monthOptions: () => new Promise((resolve) => { readWeek = resolve; }),
    async openJournal() { requests.push('opened'); return true; },
    async journalDate() { return undefined; },
  } });
  Object.assign(view, {
    loaded: true,
    root: { doc: {} },
    app: { workspace: { getActiveFile: () => ({ path: 'Old/2026-12-16.md' }) } },
    activeJournal: { day: '2026-12-16', period: 'day' },
    journalDialog: { close() { requests.push('closed'); } },
    render() { requests.push('rendered'); },
  });
  const previousWeek = view.openCurrentWeek();
  view.refreshJournalSettings();
  readWeek({ rule: { firstDay: 1, januaryDay: 4 }, showWeeks: true });
  await previousWeek;
  assert.deepEqual(requests, ['closed', 'rendered']);
  assert.equal(view.activeJournal, undefined);
});

test('renaming the active journal or its folder updates the highlight without changing the sidebar dates', async () => {
  const file = { path: 'Journal/2026-12-17.md' };
  const reads: string[] = [];
  const view = monthView({ store: {
    async journalDate(active: typeof file) {
      reads.push(active.path);
      const match = /^Journal\/(2026-12-\d\d)\.md$/.exec(active.path);
      return match ? { day: match[1], period: 'day' } : undefined;
    },
  } });
  Object.assign(view, {
    loaded: true, day: '2026-12-10', month: '2026-12-01',
    activeJournal: { day: '2026-12-16', period: 'day' },
    app: { workspace: { getActiveFile: () => file } },
  });
  const previous = view.getState();
  await view.followRenamedFile({ path: 'Unrelated.md' }, 'Other.md');
  assert.deepEqual(reads, []);
  await view.followRenamedFile(file, 'Journal/2026-12-16.md');
  assert.deepEqual(view.activeJournal, { day: '2026-12-17', period: 'day' });

  file.path = 'Archive/2026-12-17.md';
  await view.followRenamedFile({ path: 'Archive' }, 'Journal');
  assert.equal(view.activeJournal, undefined);
  assert.deepEqual(view.getState(), previous);
  assert.deepEqual(reads, ['Journal/2026-12-17.md', 'Archive/2026-12-17.md']);
});

test('month navigation and switching to the timeline close an open journal preview', () => {
  const view = monthView();
  let closed = 0;
  Object.assign(view, {
    loaded: true, month: '2026-12-01',
    app: { workspace: { requestSaveLayout() {} } },
    hoverPopover: { hide() { closed++; } },
    render() {},
  });
  view.releaseModifier({ key: 'Meta' });
  assert.equal(closed, 0);
  view.showMonth('2027-01-01');
  assert.equal(closed, 1);
  view.hoverPopover = { unload() { closed++; } };
  view.onHidden();
  assert.equal(closed, 2);
});

test('a layout refresh closes the month preview before replacing calendar cells', () => {
  const view = monthView();
  const actions: string[] = [];
  Object.assign(view, {
    loaded: true, monthGrid: {},
    hoverPopover: { hide() { actions.push('hide'); } },
    render() { actions.push('render'); },
  });
  view.refresh('layout');
  assert.deepEqual(actions, ['hide', 'render']);
});

test('note refreshes keep month cells and previews and only apply the latest visible result', async () => {
  const reads: Array<(value: string) => void> = [];
  const actions: string[] = [];
  const view = monthView({ store: {
    monthMarks: () => new Promise((resolve) => reads.push(resolve)),
  } });
  const grid = { updateMarks: (value: string) => actions.push(value) };
  Object.assign(view, {
    loaded: true,
    hoverPopover: { hide() { actions.push('hide'); } },
    render() { actions.push('render'); },
  });
  view.refresh('notes'); // The first grid is still waiting for its preferences.
  assert.equal(reads.length, 0);
  view.monthGrid = grid;
  view.refresh('notes');
  view.refresh('notes');
  assert.equal(view.monthGrid, grid);
  reads[1]('latest');
  reads[0]('stale');
  await Promise.resolve();
  assert.deepEqual(actions, ['latest']);
  view.refresh('notes');
  view.monthGrid = undefined;
  reads[2]('hidden');
  await Promise.resolve();
  assert.deepEqual(actions, ['latest']);
});

test('a delayed reveal does not undo newer month navigation or a different active file', async () => {
  const daily = { path: 'Journal/2026-12-31.md' };
  const weekly = { path: 'Journal/2027-W01.md' };
  let active = daily;
  const reads: Array<(selection: { day: string; period: 'day' | 'week' }) => void> = [];
  const view = monthView({ store: {
    journalDate: () => new Promise((resolve) => reads.push(resolve)),
  } });
  Object.assign(view, {
    loaded: true,
    root: { doc: {} },
    day: '2026-12-15',
    month: '2026-12-01',
    render() {},
    app: { workspace: { getActiveFile: () => active, requestSaveLayout() {} } },
  });

  const afterMonthChange = view.revealActiveJournal();
  view.showMonth('2027-02-01');
  reads.shift()!({ day: '2026-12-31', period: 'day' });
  await afterMonthChange;
  assert.equal(view.getState().month, '2027-02-01');

  const afterFileChange = view.revealActiveJournal();
  active = weekly;
  reads.shift()!({ day: '2026-12-31', period: 'day' });
  await afterFileChange;
  assert.equal(view.getState().month, '2027-02-01');

  const revealWeek = view.revealActiveJournal();
  reads.shift()!({ day: '2027-01-04', period: 'week' });
  await revealWeek;
  assert.deepEqual(view.getState(), { day: '2026-12-15', month: '2027-01-01' });
  assert.deepEqual(view.activeJournal, { day: '2027-01-04', period: 'week' });
});

test('accepting journal creation keeps the confirmation open and submits only once', () => {
  const responses: boolean[] = [];
  const create = Object.assign(new EventTarget(), { disabled: false });
  const cancel = new EventTarget();
  const attributes = new Map<string, string>();
  let closed = false;
  const dialog = new CreateJournalDialog({}, '2026-W53', 'week', (accepted: boolean) => responses.push(accepted));
  Object.assign(dialog, {
    modalEl: { setAttribute() {} },
    contentEl: {
      createEl() {},
      createDiv: () => ({ createEl: (_tag: string, { cls }: { cls?: string }) => cls ? create : cancel }),
      setAttribute: (name: string, value: string) => attributes.set(name, value),
      empty() {},
    },
    close() { closed = true; dialog.onClose(); },
  });
  dialog.onOpen();
  create.dispatchEvent(new Event('click'));
  create.dispatchEvent(new Event('click'));
  assert.deepEqual(responses, [true]);
  assert.equal(closed, false);
  assert.equal(create.disabled, true);
  assert.equal(attributes.get('aria-busy'), 'true');
  dialog.close();
  assert.deepEqual(responses, [true]);
});

test('changing months cancels a journal creation prompt still resolving the note path', async () => {
  let resolvePath!: () => void;
  const findingPath = new Promise<void>((resolve) => { resolvePath = resolve; });
  let accepted: boolean | undefined;
  const view = monthView({ store: {
    async openJournal(_day: string, _period: string, confirm: (name: string) => Promise<boolean>) {
      await findingPath;
      accepted = await confirm('2026-12-16');
      return accepted;
    },
  } });
  Object.assign(view, {
    loaded: true,
    root: { doc: {} },
    render() {},
    app: { workspace: { requestSaveLayout() {} } },
  });
  const request = view.openJournal('2026-12-16', 'day', false);
  view.showMonth('2027-01-01');
  resolvePath();
  assert.equal(await request, true);
  assert.equal(accepted, false);
  assert.equal(view.getState().month, '2027-01-01');
});

test('changing months cancels a pending open of an existing journal', async () => {
  let releaseSettings!: () => void;
  const settings = new Promise<string>((resolve) => {
    releaseSettings = () => resolve(JSON.stringify({ folder: 'Journal' }));
  });
  const file = { path: 'Journal/2026-12-18.md' };
  const opened: string[] = [];
  const app = {
    vault: {
      configDir: '.obsidian',
      adapter: { exists: async () => true, read: () => settings },
      getFileByPath: (path: string) => path === file.path ? file : null,
    },
    workspace: {
      requestSaveLayout() {},
      getLeaf: () => ({ async openFile(note: typeof file) { opened.push(note.path); } }),
    },
  };
  const view = monthView({ store: new TaskStore(app, () => {}) });
  Object.assign(view, { app, loaded: true, root: { doc: {} }, day: '2026-12-17', render() {} });
  const delayed = view.openJournal('2026-12-18', 'day', false);
  view.showMonth('2027-01-01');
  releaseSettings();
  await delayed;
  assert.deepEqual(opened, []);
  assert.deepEqual(view.getState(), { day: '2026-12-17', month: '2027-01-01' });
  assert.equal(view.activeJournal, undefined);

  await view.openJournal('2026-12-18', 'day', false);
  assert.deepEqual(opened, [file.path]);
  assert.deepEqual(view.activeJournal, { day: '2026-12-18', period: 'day' });
});

test('a month file menu belongs to the latest click on a visible cell', async () => {
  const doc = Object.assign(new EventTarget(), { defaultView: new EventTarget() });
  const anchor = { ownerDocument: doc };
  const pending = new Map<string, (file: { path: string }) => void>();
  const menus: unknown[][] = [];
  const view = monthView({ store: {
    findJournal: (date: string) => new Promise((resolve) => pending.set(date, resolve)),
  } });
  Object.assign(view, {
    loaded: true,
    monthGrid: { panel: { contains: () => true } },
    app: { workspace: { trigger: (...args: unknown[]) => menus.push(args) } },
  });
  const click = (date: string, period: 'day' | 'week') =>
    view.journalMenu(date, period, { currentTarget: anchor, pageX: 75, pageY: 120 });
  const finish = (date: string) => pending.get(date)!({ path: date + '.md' });
  const day = click('2026-12-16', 'day');
  doc.dispatchEvent(new Event('contextmenu'));
  const week = click('2026-12-14', 'week');
  finish('2026-12-14');
  await week;
  finish('2026-12-16');
  await day;
  assert.deepEqual(menus.map(([event, menu, file, source, leaf]) =>
    [event, (menu as { position: unknown }).position, file, source, leaf]),
  [['file-menu', { x: 75, y: 120 }, { path: '2026-12-14.md' }, 'calendar-context-menu', null]]);

  const dismissed = click('2026-12-16', 'day');
  doc.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
  finish('2026-12-16');
  await dismissed;
  const navigated = click('2026-12-16', 'day');
  view.monthGrid = { panel: { contains: () => false } };
  finish('2026-12-16');
  await navigated;
  assert.equal(menus.length, 1);
});

interface MonthElementOptions { attr?: Record<string, string>; cls?: string; text?: string }
class MonthElement extends EventTarget {
  textContent = '';
  inert = false;
  scrollTop = 0;
  style = { setProperty: (name: string, value: string) => { this.attrs[name] = value; } };
  get childElementCount() { return this.children.length; }
  setText(value: string) { this.textContent = value; }
  findClass(name: string): MonthElement | undefined {
    if (this.classes.has(name)) return this;
    for (const child of this.children) {
      const match = child.findClass(name);
      if (match) return match;
    }
  }
  cells: Map<string, MonthElement> = new Map();
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  classes = new Set<string>();
  isConnected = true;
  children: MonthElement[] = [];
  createEl(_tag: string, options?: MonthElementOptions) {
    const element = new MonthElement();
    element.cells = this.cells;
    element.textContent = options?.text ?? '';
    this.children.push(element);
    element.attrs = { ...options?.attr };
    element.classes = new Set(options?.cls?.split(' '));
    if (element.attrs['data-date']) element.dataset.date = element.attrs['data-date'];
    const key = element.attrs['data-ecn-focus'];
    if (key) this.cells.set(key, element);
    return element;
  }
  createDiv(options?: MonthElementOptions) { return this.createEl('div', options); }
  createSpan(options?: MonthElementOptions) { return this.createEl('span', options); }
  addClass(name: string) { this.classes.add(name); }
  removeClass(name: string) { this.classes.delete(name); }
  prepend(item: MonthElement) { this.children = [item, ...this.children.filter(child => child !== item)]; }
  empty() { this.children = []; }
  contains(node: MonthElement): boolean { return this === node || this.children.some((child) => child.contains(node)); }
  getClientRects() { return this.isConnected ? [{}] : []; }
  setAttribute(key: string, value: string) { this.attrs[key] = value; }
  toggleClass(name: string, present: boolean) { if (present) this.classes.add(name); else this.classes.delete(name); }
  querySelectorAll() { return [...this.cells.values()].filter((cell) => cell.dataset.journal); }
}

function todoRow(fields: string, today = '2026-12-23', scheduleLabel?: string) {
  const panel = new MonthElement();
  const task = parseTask('- [ ] Sample ' + fields, 0)!;
  const [todo] = Object.values(groupTodos([{ path: 'Test.md', task }], today)).flat();
  const rows = createTodoRows({}, panel, { title: () => task.title }, () => {});
  return rows.createRow(panel, today, todo, scheduleLabel);
}

test('All tasks shows the inclusive span and switches from dates to deadline to last day', () => {
  const fields = '🛫 2026-12-30 📅 2027-01-02';
  const row = todoRow(fields);
  const badge = row.findClass('ecn-todo-span');
  assert.equal(badge.children[1].textContent, '4 days');
  assert.equal(badge.tooltip, 'Dec 30, 2026 – Jan 2, 2027 · 4 days');
  assert.equal(row.findClass('ecn-todo-date-label').textContent, '12/30–1/2');
  for (const today of ['2026-12-30', '2027-01-01']) {
    assert.equal(todoRow(fields, today).findClass('ecn-todo-date-label').textContent, 'Due 1/2');
  }
  const last = todoRow(fields, '2027-01-02');
  assert.equal(last.findClass('ecn-todo-date-label').textContent, 'Last day');
  assert.ok(last.findClass('ecn-todo-date').classes.has('is-last-day'));
  assert.equal(todoRow(fields, '2027-01-03').findClass('ecn-todo-date-label').textContent, 'Jan 2');
});

test('only today’s slot replaces the deadline, including a completed slot on the last day', () => {
  const fields = '🛫 2026-12-22 📅 2026-12-24 %%ecn-slot 2026-12-23 14:00-15:00%% %%ecn-slot 2026-12-24 23:30-24:00 done%%';
  const first = todoRow(fields, '2026-12-22');
  assert.equal(first.findClass('ecn-todo-date-label').textContent, 'Due 12/24');
  const active = todoRow(fields);
  assert.equal(active.findClass('ecn-todo-date-label').textContent, '14:00–15:00');
  assert.ok(active.findClass('ecn-todo-date').classes.has('is-allocated'));
  assert.match(active.findClass('ecn-todo-date').attrs['aria-label'], /2026-12-24/);
  const last = todoRow(fields, '2026-12-24');
  assert.equal(last.findClass('ecn-todo-date-label').textContent, '23:30–24:00');
  assert.ok(!last.classes.has('is-done'));
  assert.ok(!last.findClass('ecn-todo-date').classes.has('is-last-day'));
});

test('the span badge coexists with repeats and stays out of single-day and month popup rows', () => {
  const single = todoRow('📅 2026-12-23');
  assert.equal(single.findClass('ecn-todo-date-label').textContent, 'All day');
  assert.equal(single.findClass('ecn-todo-span'), undefined);
  assert.equal(todoRow('📅 2026-12-24').findClass('ecn-todo-date-label').textContent, 'Dec 24');
  const midnight = todoRow('🛫 2026-12-23 23:00 📅 2026-12-24 00:00');
  assert.equal(midnight.findClass('ecn-todo-date-label').textContent, '23:00');
  assert.equal(midnight.findClass('ecn-todo-span'), undefined);
  const fields = '🔁 every week 🛫 2026-12-22 📅 2026-12-24';
  const repeat = todoRow(fields);
  assert.ok(repeat.findClass('ecn-todo-repeat'));
  assert.equal(repeat.findClass('ecn-todo-span').children[1].textContent, '3 days');
  const popup = todoRow(fields, '2026-12-23', '12/22 – 12/24');
  assert.equal(popup.findClass('ecn-todo-span'), undefined);
  assert.equal(popup.findClass('ecn-todo-date').textContent, '12/22 – 12/24');
});

function sidebarDivider() {
  const saved: Array<number | undefined> = [];
  const root = Object.assign(new MonthElement(), { clientHeight: 900 });
  const view = new CalendarView({}, {
    settings: { weekAllDayRows: 2 }, setAllDayRows: async (rows?: number) => { saved.push(rows); },
  }, 'timeline');
  Object.assign(view, { root, clearHover() {}, clearClickMove() {}, drawAllDayRows() {} });
  view.drawAllDay(Array.from({length: 10}, (_, i) => ({path: 'A.md', task: parseTask('- [ ] Report 📅 2026-12-17', i)!})), 0);
  assert.equal(root.findClass('ecn-all-day-toggle'), undefined);
  const band = root.findClass('ecn-all-day')!;
  Object.defineProperty(band, 'clientHeight', { get: () => parseFloat(root.attrs['--ecn-band-height']) });
  const handle = Object.assign(root.findClass('ecn-all-day-divider')!, {
    win: new EventTarget(), setPointerCapture() {}, hasPointerCapture: () => false,
  });
  const fire = (type: string, y: number, id = 1) => {
    const target = type === 'pointerdown' || type === 'lostpointercapture' ? handle : handle.win;
    target.dispatchEvent(Object.assign(new Event(type), { button: 0, isPrimary: true, pointerId: id, clientY: y }));
  };
  const key = (key: string) => handle.dispatchEvent(Object.assign(new Event('keydown'), { key }));
  return { saved, root, view, handle, fire, key };
}

test('sidebar divider follows the drag, snaps on release and remembers its own limit independently', () => {
  const { saved, root, view, handle, fire, key } = sidebarDivider();
  assert.equal(handle.attrs['aria-valuenow'], '2');
  assert.equal(handle.attrs['aria-valuemax'], '9');
  fire('pointerdown', 200);
  fire('pointermove', 196);
  assert.equal(root.attrs['--ecn-band-height'], '59px');
  handle.dispatchEvent(Object.assign(new Event('lostpointercapture'), { pointerId: 1, pointerType: 'mouse', buttons: 1 }));
  fire('pointermove', 229);
  assert.equal(root.attrs['--ecn-band-height'], '92px');
  fire('pointerup', 229, 2);
  assert.deepEqual(saved, []);
  fire('pointerup', 229);
  assert.equal(root.attrs['--ecn-band-height'], '91px');
  assert.deepEqual(saved, [3]);
  assert.equal(handle.attrs['aria-valuenow'], '3');
  key('ArrowUp');
  key('ArrowDown');
  handle.dispatchEvent(new Event('dblclick'));
  assert.equal(handle.attrs['aria-valuenow'], '2');
  assert.deepEqual(saved, [3, 2, 3, undefined]);
  assert.equal(view.host.settings.weekAllDayRows, 2);
});

test('sidebar divider cancels without saving and retains pointer capture across a queued refresh', () => {
  const { saved, root, view, handle, fire, key } = sidebarDivider();
  for (const end of ['pointercancel', 'lostpointercapture', 'Escape']) {
    fire('pointerdown', 200);
    fire('pointermove', -10);
    assert.equal(root.attrs['--ecn-band-height'], '35px');
    if (end === 'Escape') view.cancelOnEscape({ key: end, preventDefault() {}, stopPropagation() {} });
    else fire(end, 50);
    fire('pointerup', 50);
    assert.equal(root.attrs['--ecn-band-height'], '63px');
    assert.equal(root.classes.has('ecn-band-sizing'), false);
  }
  assert.deepEqual(saved, []);
  let renders = 0;
  Object.assign(root, { win: { requestAnimationFrame: (fn: () => void) => fn() } });
  Object.assign(view, { loaded: true, render: () => { renders++; view.needsRefresh = false; } });
  fire('pointerdown', 200);
  view.refresh('notes');
  assert.equal(renders, 0);
  fire('pointermove', 550);
  fire('pointerup', 550);
  assert.equal(renders, 1);
  assert.equal(handle.attrs['aria-valuenow'], '9');
  key('Enter');
  assert.deepEqual(saved, [9, undefined]);
});

test('legacy parallel tabs restore as Week view and the same view can restore Month view', async () => {
  const view = new ParallelView({}, { settings: {} });
  const legacy = { first: '2026-12-20', expanded: false };
  await view.setState(legacy, {});
  assert.equal(view.getViewType(), 'essorn-calendar-parallel');
  assert.equal(view.getDisplayText(), 'Week view');
  assert.equal(view.getState().mode, 'week');
  const saved = { ...legacy, mode: 'month', selected: '2027-01-23', scrollTop: 121 };
  await view.setState(saved, {});
  assert.equal(view.getViewType(), 'essorn-calendar-parallel');
  assert.equal(view.getDisplayText(), 'Month view');
  assert.deepEqual(view.getState(), saved);
  await view.setState({ ...saved, mode: 'week' }, {});
  assert.equal(view.getDisplayText(), 'Week view');
  assert.deepEqual(view.getState(), { ...saved, mode: 'week' });
});

test('month task clicks close the day list and edit the exact task, while checks only toggle completion', () => {
  const calls: unknown[] = [];
  const view = Object.assign(Object.create(PlannerMonth.prototype), {
    actions: {
      title: () => 'Sample',
      openEditor: (entry: unknown, anchor: unknown) => calls.push([entry, anchor]),
      complete: (entry: unknown) => calls.push(entry),
    },
    closeDetail() { calls.push('close'); },
    showDay() { calls.push('day'); },
  });
  const first = '2026-12-22';
  for (const last of ['2026-12-30', first, undefined]) {
    const entry = { path: 'note.md', task: parseTask('- [ ] Sample 📅 ' + first, 17)! };
    const item = last ? { entry, span: {first, last, entry} } : { entry, start: 510, end: 540 };
    const row = view.drawTask(new MonthElement(), item, last ? 'em-bar' : 'em-line');
    row.dispatchEvent(new Event('click'));
    row.findClass('em-check').dispatchEvent(new Event('click'));
    assert.deepEqual(calls.splice(0), ['close', [entry, row], 'close', entry]);
  }
});

test('month time block marks use day columns and reserve room at the end of a bar', () => {
  const dates = [14, 15, 16, 17, 18, 19, 20].map(n => '2026-12-' + n);
  const view = Object.assign(Object.create(PlannerMonth.prototype), { actions: { title: () => 'Sample' } });
  for (const [first, last, left, right] of [
    ['2026-12-14', '2026-12-15', 0, 1],
    ['2026-12-08', '2026-12-24', 0, 6],
    ['2026-12-15', '2026-12-17', 1, 3],
  ] as const) {
    const task = parseTask(`- [ ] Sample 🛫 ${first} 📅 ${last} %%ecn-slot 2026-12-15 09:00-10:00 done%%`, 0)!;
    const bar = view.drawBar(new MonthElement(), dates, { entry: { task, path: 'note.md' }, first, last }, left, right, '0');
    const mark = bar.findClass('ecn-slot-mark');
    assert.equal(Number(mark.attrs['--em-slot-day']) + left, 2);
    assert.equal(bar.classes.has('has-end-slot'), right === 1);
    assert.equal(bar.attrs['--em-first-slot'], mark.attrs['--em-slot-day']);
    assert.ok(bar.findClass('ecn-child-progress'));
  }
});

test('blank month clicks only dismiss the day list and flush its draft once', () => {
  const date = '2026-12-18';
  const grid = Object.assign(new MonthElement(), { clientHeight: 140, closest: () => null });
  const popup = Object.assign(new MonthElement(), { hidden: true, focus() {} });
  let created = 0, flushed = 0, navigated = 0;
  const view = Object.assign(Object.create(PlannerMonth.prototype), {
    grid, popup, el: { doc: {} }, days: new Map(), weeks: new Map(),
    index: { spans: [], timed: new Map([[date, Array.from({length: 7}, (_, i) => ({
      path: 'note.md', task: parseTask('- [ ] Sample 🛫 2026-12-18 09:00 📅 2026-12-18 10:00', i)!,
    }))]]) }, status: 'all',
    actions: { title: () => 'Sample', navigate() { navigated++; }, create() { created++; } },
    rows: { flushDrafts() { flushed++; }, dispose() {} },
    drawDetail() { popup.hidden = false; }, dateAt: () => date,
  });
  view.bind();
  view.fillGrid('2026-12-01', [[14, 15, 16, 17, 18, 19, 20].map(n => '2026-12-' + n)]);
  const cell = view.days.get(date);
  for (const target of [cell.findClass('em-date'), cell.findClass('em-more')]) {
    const before = flushed;
    grid.dispatchEvent(new Event('click'));
    assert.equal(view.detail, undefined);
    target.dispatchEvent(Object.assign(new Event('click'), { detail: 1 }));
    assert.equal(view.detail, date);
    assert.equal(popup.hidden, false);
    grid.dispatchEvent(new Event('click'));
    assert.equal(popup.hidden, true);
    assert.equal(view.detail, undefined);
    grid.dispatchEvent(new Event('click'));
    assert.equal(flushed, before + 1);
    target.dispatchEvent(Object.assign(new Event('click'), { detail: 1 }));
    assert.equal(popup.hidden, false);
    target.dispatchEvent(Object.assign(new Event('click'), { detail: 2 }));
    assert.equal(popup.hidden, true);
    grid.dispatchEvent(Object.assign(new Event('dblclick'), { detail: 2 }));
    assert.equal(view.detail, undefined);
    assert.equal(created, 0);
  }
  assert.equal(navigated, 4);
});

test('month grid ignores horizontal and vertical wheel input without consuming list scrolling', () => {
  const steps: number[] = [];
  const view = Object.assign(Object.create(PlannerMonth.prototype), {
    el: new MonthElement(), grid: new MonthElement(), popup: new MonthElement(),
    actions: { step: (amount: number) => steps.push(amount) },
  });
  view.bind();
  for (const target of [view.grid, view.el]) {
    for (const delta of [-240, 240]) {
      for (const [deltaX, deltaY] of [[delta, 0], [0, delta], [delta, delta]]) {
        const event = Object.assign(new Event('wheel', { cancelable: true }), { deltaX, deltaY, deltaMode: 0 });
        assert.equal(target.dispatchEvent(event), true);
      }
    }
  }
  assert.deepEqual(steps, []);
});

test('month arrows navigate by month or open day and leave editing and modified keys alone', () => {
  const months: number[] = [], days: number[] = [];
  let picking = false;
  const view = Object.assign(Object.create(PlannerMonth.prototype), {
    el: { doc: {} }, popup: { querySelector: () => picking },
    actions: { step: (amount: number) => months.push(amount) },
    stepDay: (amount: number) => days.push(amount),
  });
  const press = (key: string, options = {}) => {
    let handled = false;
    view.arrow({ key, target: { closest: () => null }, preventDefault() { handled = true; }, ...options });
    return handled;
  };
  assert.equal(press('ArrowLeft'), true);
  assert.equal(press('ArrowRight'), true);
  assert.equal(press('ArrowDown'), false);
  assert.equal(press('ArrowUp'), false);
  for (const flag of ['altKey', 'metaKey', 'ctrlKey', 'shiftKey', 'isComposing', 'defaultPrevented']) {
    assert.equal(press('ArrowRight', { [flag]: true }), false);
  }
  view.detail = '2026-12-22';
  assert.equal(press('ArrowRight'), true);
  assert.equal(press('ArrowLeft', { target: { closest: (selector: string) => selector.includes('textarea') } }), false);
  assert.equal(press('ArrowRight', { target: { isContentEditable: true } }), false);
  picking = true;
  assert.equal(press('ArrowRight'), false);
  assert.deepEqual(months, [-1, 1]);
  assert.deepEqual(days, [1]);
});

test('month Escape leaves the inline editor, date picker and other panes in control', () => {
  const doc = { body: { nodeName: 'BODY' } };
  let picking = false, innerControl = false, closed = 0;
  const view = Object.assign(Object.create(PlannerMonth.prototype), {
    detail: '2026-12-22', el: { doc, isShown: () => true, contains: (node: { inside?: boolean }) => node.inside },
    popup: { querySelector: () => picking ? {
      querySelector: () => innerControl ? {} : null,
      hidePopover() { picking = false; },
    } : null }, reset() { closed++; },
  });
  const escape = (target: object) => view.escape({ target, preventDefault() {}, stopPropagation() {} });
  escape({ nodeName: 'TEXTAREA', inside: true });
  escape({ nodeName: 'BUTTON' });
  picking = true;
  innerControl = true;
  escape({ nodeName: 'INPUT', inside: true });
  assert.equal(picking, true, 'Escape first reaches the wheel or active drag');
  innerControl = false;
  escape(doc.body);
  assert.equal(closed, 0);
  assert.equal(picking, false);
  escape(doc.body);
  escape({ nodeName: 'BUTTON', inside: true });
  assert.equal(closed, 2);
});

test('Escape stays in the visible calendar and its sidebars without taking over other views', () => {
  const doc = { body: {} };
  const cell = {}, sidebarButton = {};
  let visible = true;
  const containerEl = { doc, isShown: () => visible, contains: (node: object) => node === cell };
  const leaf = { view: { containerEl, getViewType: () => 'essorn-calendar-parallel' } };
  let exits = 0;
  const view = Object.assign(Object.create(ParallelView.prototype), {
    app: {}, leaf, containerEl, mode: 'month', allDayDrag: { active: false },
    toggleFocus() { exits++; },
  });
  const workspace = { activeView: view, getActiveViewOfType: (): typeof leaf.view => workspace.activeView, getMostRecentLeaf: () => leaf };
  view.app.workspace = workspace;
  const press = (target: object, options = {}) => {
    let stopped = false, prevented = false;
    view.keepCalendarOnEscape({ key: 'Escape', target, ...options,
      stopPropagation() { stopped = true; }, preventDefault() { prevented = true; } });
    return [stopped, prevented];
  };

  assert.deepEqual(press(cell), [true, false]);
  assert.deepEqual(press(doc.body), [true, false]);
  assert.deepEqual(press({}), [false, false], 'a modal outside the view handles its own Escape');
  for (const options of [{ key: 'Enter' }, { isComposing: true }, { shiftKey: true }, { metaKey: true }]) {
    assert.deepEqual(press(cell, options), [false, false]);
  }
  visible = false;
  assert.deepEqual(press(doc.body), [false, false]);
  visible = true;
  view.mode = 'week';
  view.focusDay = { day: '2026-12-22' };
  assert.deepEqual(press(cell, { defaultPrevented: true }), [true, false]);
  assert.deepEqual(press(doc.body, { repeat: true }), [true, false]);
  assert.equal(exits, 0);
  assert.deepEqual(press(doc.body), [true, true]);
  assert.equal(exits, 1);
  view.focusDay = undefined;
  assert.deepEqual(press(cell), [true, false]);

  for (const type of ['essorn-calendar-month', 'essorn-calendar-timeline', 'markdown']) {
    workspace.activeView = { getViewType: () => type,
      containerEl: { ...containerEl, contains: (node: object) => node === sidebarButton } };
    assert.deepEqual(press(sidebarButton), [type !== 'markdown', false]);
    assert.deepEqual(press(doc.body), [type !== 'markdown', false]);
    workspace.getMostRecentLeaf = () => ({view: workspace.activeView});
    assert.deepEqual(press(doc.body), [false, false]);
    workspace.getMostRecentLeaf = () => leaf;
  }
});

function parallelSelectionView() {
  const view = new ParallelView({}, { settings: { range: { start: 510, end: 1320 } } });
  const grid = new MonthElement();
  Object.assign(grid.style, { removeProperty(key: string) { delete grid.attrs[key]; } });
  const create = grid.createDiv.bind(grid);
  grid.createDiv = options => {
    const el = create(options);
    el.dataset.span = el.attrs['data-span'];
    return Object.assign(el, { remove() { el.isConnected = false; } });
  };
  Object.assign(view, {
    first: '2026-12-21', columns: new WeekColumns(720), scale: .9, grid,
    clip: Object.assign(new MonthElement(), {
      getBoundingClientRect: () => ({ left: 0, right: 720, top: 100 }),
      setPointerCapture() {}, hasPointerCapture: () => false,
    }),
    preview: new MonthElement(), bandPreview: new MonthElement(), hint: new MonthElement(),
    autoScroll() {}, showHint() {},
  });
  return { view, grid };
}

test('double-click focus expands an edge day, keeps the ruler aligned and restores the original dates', () => {
  const { view } = parallelSelectionView();
  Object.assign(view, { scroll: { reset() {} }, root: { focus() {} }, render() {} });
  view.toggleFocus('2026-12-24');
  assert.equal(view.first, '2026-12-22');
  assert.equal(view.getState().first, '2026-12-21');
  assert.equal(view.count, 3);
  const from = view.point(700, 283);
  assert.equal(from.date, '2026-12-24');
  view.showSelection({ from, x: 361, y: 315, allDay: false });
  assert.equal(view.preview.style.left, '362px');
  assert.equal(view.preview.style.width, '356px');
  view.showSelection({ from, x: 359, y: 315, allDay: false });
  assert.equal(view.ruler.dataset.span, '2026-12-23/2026-12-24');
  assert.equal(view.ruler.style.width, '530px');
  view.clearSelection();
  view.toggleFocus('2026-12-24');
  assert.equal(view.first, '2026-12-21');
  assert.equal(view.count, 4);
  assert.equal(view.point(361, 283).date, '2026-12-23');
});

test('cross-day ruler stays at the unsnapped press height and clears on return or cancellation', () => {
  const { view, grid } = parallelSelectionView();
  const drag = { from: view.point(250, 283), x: 435, y: 410, allDay: false };
  view.showSelection(drag);
  const ruler = view.ruler;
  assert.equal(ruler.dataset.span, '2026-12-22/2026-12-23');
  assert.equal(grid.attrs['--ep-ruler-y'], '183px');
  assert.ok(view.hint.hidden && view.preview.hidden && view.bandPreview.hidden);
  view.showSelection({ ...drag, y: 140 });
  assert.equal(view.ruler, ruler);
  view.showSelection({ ...drag, x: 600, y: 620 });
  assert.equal(view.ruler.dataset.span, '2026-12-22/2026-12-24');
  assert.equal(grid.attrs['--ep-ruler-y'], '183px');
  view.showSelection({ ...drag, x: 250 });
  assert.equal(view.ruler, undefined);
  assert.equal(view.preview.hidden, false);
  view.showSelection({ ...drag, x: 90 });
  assert.ok(view.ruler.classes.has('is-reversed'));
  assert.equal(grid.attrs['--ep-ruler-y'], '183px');
  view.clearSelection();
  assert.equal(grid.attrs['--ep-ruler-y'], undefined);
  assert.equal(view.ruler, undefined);
});

function weekCreation() {
  const { view } = parallelSelectionView();
  const win = new EventTarget();
  const created: Draft[] = [];
  Object.assign(view, {
    root: { focus() {}, doc: {}, win }, tooltip: { clear() {} }, scroll: {}, hover: { preview: {} },
    scale: 1, createTask(draft: Draft) { created.push(draft); },
  });
  const clip = view.clip;
  clip.closest = () => null;
  view.bindSelection(clip, false);
  const fire = (target: EventTarget, type: string, minute: number, x = 250, id = 1) =>
    target.dispatchEvent(Object.assign(new Event(type), { isPrimary: true, button: 0, pointerType: 'mouse',
      buttons: type === 'pointerup' ? 0 : 1, pointerId: id, clientX: x,
      clientY: clip.getBoundingClientRect().top + view.y(minute) }));
  return { view, clip, win, created, fire };
}

test('week drag starts from the visible slot and commits the last preview across release jitter', () => {
  const { view, clip, win, created, fire } = weekCreation();
  view.hoveredSlot = { date: '2026-12-22', range: { start: 795, end: 810 } };
  fire(clip, 'pointerdown', 810.4);
  assert.equal(view.drag.previewDraft.start.minute, 795);
  fire(win, 'pointermove', 847.4);
  assert.equal(view.drag.previewDraft.end.minute, 840);
  fire(win, 'pointerup', 847.7);
  assert.equal(created[0].start.minute, 795);
  assert.equal(created[0].end.minute, 840);

  view.hoveredSlot = { date: '2026-12-21', range: { start: 795, end: 810 } };
  fire(clip, 'pointerdown', 810.4);
  fire(win, 'pointerup', 810.4);
  assert.equal(created[1].start.minute, 810);
});

test('week creation survives repeated reversals and lost capture, committing once on release', () => {
  const { view, clip, win, created, fire } = weekCreation();
  fire(clip, 'pointerdown', 820); // 13:40, inside the 13:30–13:45 slot
  fire(win, 'pointermove', 890);
  fire(win, 'pointermove', 760);
  fire(clip, 'lostpointercapture', 760);
  assert.equal(view.preview.hidden, false);
  for (const minute of [870, 755, 862, 785, 856]) fire(win, 'pointermove', minute);
  assert.equal(view.preview.style.height, '45px');
  fire(win, 'pointerup', 856, 250, 2);
  assert.equal(created.length, 0);
  fire(win, 'pointerup', 856);
  fire(clip, 'pointerup', 856);
  assert.equal(created.length, 1);
  assert.deepEqual(created[0].start, { date: '2026-12-22', minute: 810 });
  assert.deepEqual(created[0].end, { date: '2026-12-22', minute: 855 });
  assert.equal(view.drag, undefined);
  assert.equal(view.preview.hidden, true);
});

test('week creation uses the last visible cross-day ruler even if release lands across a column boundary', () => {
  const { view, clip, win, created, fire } = weekCreation();
  for (const [from, lastMove, up, first, last] of [
    [250, 362, 358, '2026-12-22', '2026-12-23'],
    [450, 358, 362, '2026-12-22', '2026-12-23'],
    [250, 542, 538, '2026-12-22', '2026-12-24'],
  ] as const) {
    fire(clip, 'pointerdown', 820, from);
    fire(win, 'pointermove', 824, lastMove);
    assert.equal(view.ruler.dataset.span, first + '/' + last);
    fire(win, 'pointerup', 825, up);
    assert.equal(created.length, 1);
    const draft = created.pop()!;
    assert.deepEqual(draft.start, { date: first, minute: null });
    assert.deepEqual(draft.end, { date: last, minute: null });
    assert.equal(view.ruler, undefined);
  }
});

test('a buttonless move just before release cannot discard a cross-day selection or open two dialogs', () => {
  const { view, clip, win, created, fire } = weekCreation();
  for (const ending of ['pointerup', 'mouseup', 'pointercancel', 'pointerdown']) {
    fire(clip, 'pointerdown', 820);
    fire(win, 'pointermove', 834, 615);
    fire(clip, 'lostpointercapture', 834, 615);
    win.dispatchEvent(Object.assign(new Event('pointermove'), {
      pointerId: 1, pointerType: 'mouse', buttons: 0, clientX: 250, clientY: 420,
    }));
    assert.equal(view.ruler?.dataset.span, '2026-12-22/2026-12-24');
    assert.equal(created.length, 0);
    if (ending !== 'mouseup') fire(win, ending, 835, 615);
    win.dispatchEvent(Object.assign(new Event('mouseup'), { button: 0, clientX: 615, clientY: 420 }));
    fire(clip, 'pointerup', 835, 615);
    assert.equal(created.length, ending === 'pointerup' || ending === 'mouseup' ? 1 : 0);
    if (created.length) assert.deepEqual(created.pop()!.end, { date: '2026-12-24', minute: null });
    assert.equal(view.drag, undefined);
    assert.equal(view.ruler, undefined);
  }
});

test('week creation cancels cleanly and can immediately drag back through the start slot', () => {
  const { view, clip, win, created, fire } = weekCreation();
  for (const cancel of [() => fire(win, 'pointercancel', 900), () => view.cancelSelection()]) {
    fire(clip, 'pointerdown', 820);
    fire(win, 'pointermove', 900);
    cancel();
    fire(win, 'pointerup', 900);
    assert.equal(view.drag, undefined);
    assert.equal(created.length, 0);
  }
  fire(clip, 'pointerdown', 820);
  fire(win, 'pointermove', 880, 435);
  assert.ok(view.ruler);
  for (const minute of [770, 890, 755, 820]) fire(win, 'pointermove', minute);
  assert.equal(view.ruler, undefined);
  fire(win, 'pointerup', 820);
  assert.equal(created.length, 1);
  assert.deepEqual(created[0].start, { date: '2026-12-22', minute: 810 });
  assert.deepEqual(created[0].end, { date: '2026-12-22', minute: 825 });
});

function parallelGripPress(edge: 'start' | 'end' | 'span' = 'span') {
  const { view, grid } = parallelSelectionView();
  const date = '2026-12-22';
  const task = parseTask('- [ ] Review 🛫 2026-12-22 10:00 📅 2026-12-22 11:00', 0);
  const saved: unknown[] = [];
  view.host.store = { resize: (_: unknown, edge: string, stamp: Stamp) => saved.push([edge, stamp]) };
  const card = Object.assign(new MonthElement(), {
    closest: () => Object.assign(grid, { dataset: { date } }),
    addClass(this: MonthElement, name: string) { this.classes.add(name); },
    removeClass(this: MonthElement, ...names: string[]) { names.forEach(name => this.classes.delete(name)); },
  });
  const entry = { task: task!, path: 'review.md' };
  view.cards.set(card, entry);
  const next = { task: parseTask('- [ ] Next 🛫 2026-12-22 11:00 📅 2026-12-22 12:00', 1)!, path: 'review.md' };
  const neighbor = new MonthElement();
  const moves = view.moves = new MovePreview(view.hours, grid, (el: HTMLElement, range: Range) => view.positionCard(el, range));
  const cards = moves.addDay(date, grid, [entry, next]);
  const time = { textContent: '10:00–11:00' };
  Object.assign(card, { querySelector: () => time });
  for (const block of arrange([entry, next], date, view.hours)) {
    const element = block.task === task ? card : neighbor;
    view.positionCard(element, block);
    cards.set(block.task, { element, block });
  }
  Object.assign(view, {
    root: { focus() {}, doc: {} }, tooltip: { clear() {} }, scroll: {}, hover: { preview: {} },
    head: { getBoundingClientRect: () => ({ top: 20 }) },
    scroller: { getBoundingClientRect: () => ({ top: 100, bottom: 800 }) },
    scale: 1,
    showHint(_: unknown, value: string) { view.hint.setText(value); view.hint.hidden = false; },
  });
  const clip = view.clip;
  clip.dataset.edge = edge;
  clip.closest = (selector: string) => selector === '.ep-event' ? card : null;
  view.bindSelection(clip, false);
  const y = clip.getBoundingClientRect().top + view.y({ start: 600, span: 630, end: 660 }[edge]);
  const fire = (type: string, x: number, dy: number, altKey = false) => clip.dispatchEvent(
    Object.assign(new Event(type), { isPrimary: true, button: 0, pointerId: 1, pointerType: 'mouse',
      clientX: x, clientY: y + dy, altKey }));
  fire('pointerdown', 350, 0);
  return { view, card, grid, clip, fire, saved, neighbor, time };
}

test('week handles preview and save the same nearest half-hour without creating a selection', () => {
  for (const edge of ['start', 'end'] as const) {
    const { view, fire, saved } = parallelGripPress(edge);
    const direction = edge === 'start' ? -1 : 1;
    fire('pointermove', 350, direction * 14);
    assert.equal(view.hint.textContent, '10:00 – 11:00');
    fire('pointermove', 350, direction * 16);
    assert.equal(view.hint.textContent, edge === 'start' ? '09:30 – 11:00' : '10:00 – 11:30');
    assert.ok(view.preview.hidden && view.bandPreview.hidden);
    assert.deepEqual(saved, []);
    fire('pointerup', 350, direction * 16);
    assert.deepEqual(saved, [[edge, { date: '2026-12-22', minute: edge === 'start' ? 570 : 690 }]]);
  }
});

test('week resizing splits the occupied time as it is dragged and restores it on cancel', () => {
  const { card, fire, saved, neighbor, time } = parallelGripPress('end');
  fire('pointermove', 350, 30);
  assert.equal(time.textContent, '10:00–11:30');
  assert.equal(card.attrs['--ecn-width'], '50%');
  assert.equal(neighbor.attrs['--ecn-left'], '50%');
  assert.equal(neighbor.attrs['--ecn-width'], '50%');
  fire('pointermove', 350, 4);
  assert.equal(card.attrs['--ecn-width'], '100%');
  assert.equal(neighbor.attrs['--ecn-left'], '0%');
  fire('pointermove', 350, 30);
  fire('pointercancel', 350, 30);
  assert.equal(time.textContent, '10:00–11:00');
  assert.equal(card.attrs['--ecn-width'], '100%');
  assert.equal(neighbor.attrs['--ecn-width'], '100%');
  assert.deepEqual(saved, []);
});

test('a side grip can turn vertically in a neighboring column and resize the original day on release', () => {
  const { view, card, clip, fire, saved } = parallelGripPress();
  fire('pointermove', 512, 2);
  const ruler = view.ruler;
  assert.ok(ruler && card.classes.has('is-move-source'));
  fire('pointermove', 515, 7);
  assert.equal(view.ruler, ruler);
  fire('pointermove', 515, 30);
  assert.equal(view.ruler, undefined);
  assert.equal(clip.dataset.cardPress, 'end');
  assert.ok(!card.classes.has('is-move-source') && card.classes.has('ep-resizing'));
  assert.equal(view.hint.textContent, '10:00 – 11:30');
  assert.deepEqual(saved, []);
  fire('pointerup', 515, 30);
  assert.deepEqual(saved, [['end', { date: '2026-12-22', minute: 690 }]]);
  assert.equal(clip.dataset.cardPress, undefined);
});

test('turning back to horizontal restores the original geometry and ruler, then returning allows fine resizing', () => {
  const { view, card, grid, clip, fire, saved } = parallelGripPress();
  fire('pointermove', 442, 0);
  fire('pointermove', 442, -32);
  assert.equal(clip.dataset.cardPress, 'start');
  assert.equal(card.attrs['--ecn-top'], 'calc(16px + var(--ep-hour) * 60 / 60)');
  fire('pointermove', 605, -31);
  assert.equal(view.ruler.dataset.span, '2026-12-22/2026-12-24');
  assert.equal(grid.attrs['--ep-ruler-y'], '136px');
  assert.equal(card.attrs['--ecn-top'], 'calc(16px + var(--ep-hour) * 90 / 60)');
  assert.ok(!card.classes.has('ep-resizing') && view.hint.hidden);
  fire('pointermove', 260, -21, true);
  assert.equal(view.ruler, undefined);
  assert.equal(view.hint.textContent, '09:40 – 11:00');
  fire('pointerup', 260, -21, true);
  assert.deepEqual(saved, [['start', { date: '2026-12-22', minute: 580 }]]);
});

test('cancelling a side resize clears both previews and leaves the task unchanged', () => {
  const { view, card, clip, fire, saved } = parallelGripPress();
  fire('pointermove', 305, 1);
  fire('pointermove', 305, 45);
  assert.equal(view.hint.textContent, '10:00 – 12:00');
  fire('pointercancel', 305, 45);
  assert.deepEqual(saved, []);
  assert.equal(card.attrs['--ecn-bottom'], 'calc(16px + var(--ep-hour) * 150 / 60)');
  assert.ok(!view.ruler && view.hint.hidden && !card.classes.has('ep-resizing'));
  assert.equal(clip.dataset.cardPress, undefined);
});

test('sidebar all-day tasks stay scrollable across refreshes without a collapse button', () => {
  const view = new CalendarView({}, { settings: { sidebarAllDayLevel: 3, range: { start: 510, end: 1320 } } }, 'timeline');
  const entries = ['- [ ] Report', '- [x] Review'].map((line, i) => ({
    path: 'Journal.md', task: parseTask(line + ' 📅 2026-12-17', i)!,
  }));
  const draw = (day: string, scrollTop = 0) => {
    const root = new MonthElement();
    Object.assign(view, { day, root });
    view.drawTimelineHeader(new Date(day + 'T12:00'), 4, 1, entries, scrollTop);
    return { root, toggle: root.cells.get('all-day')!, rows: root.findClass('ecn-all-day-rows')! };
  };
  const { root, toggle, rows } = draw('2026-12-17');
  assert.equal(root.findClass('ecn-progress-ring')!.attrs['--ecn-progress'], '25%');
  assert.equal(toggle, undefined);
  assert.equal(rows.childElementCount, 2);
  assert.ok(rows.children[1].classes.has('is-done'));
  assert.equal(draw('2026-12-17', 32).rows.scrollTop, 32);
  view.host.settings.sidebarAllDayLevel = 2;
  assert.equal(draw('2026-12-17').rows.childElementCount, 1);
  assert.equal(draw('2026-12-18').rows.scrollTop, 0);
});

test('the timeline omits the all-day toggle without entries and the progress ring without tasks', () => {
  const view = new CalendarView({}, { settings: { range: { start: 510, end: 1320 } } }, 'timeline');
  for (const count of [0, 3]) {
    const root = new MonthElement();
    view.root = Object.assign(root, { clientHeight: 900 });
    view.drawTimelineHeader(new Date(), count, 0, [], 0);
    assert.equal(root.findClass('ecn-stats')?.findClass('ecn-actions')?.children[0].dataset.ecnFocus, 'range');
    assert.equal(root.cells.has('all-day'), false);
    assert.ok(root.findClass('ecn-band-empty'));
    assert.equal(root.attrs['--ecn-band-height'], '35px');
    assert.equal(!!root.findClass('ecn-progress-ring'), count > 0);
  }
});

test('sidebar title splits localized year and month into journal buttons and preserves Today', () => {
  const frame = new MonthElement();
  const opened: [string, string, boolean][] = [];
  const browsed: string[] = [];
  renderMonth(frame, '2027-02-01', { day: '2027-01-01', period: 'year' },
    { locale: 'zh-CN', rule: { firstDay: 1, januaryDay: 4 }, showWeeks: false }, {
      open: (day: string, period: string, split: boolean) => opened.push([day, period, split]),
      browse: (day: string) => browsed.push(day),
    });
  const year = frame.cells.get('month-year')!, month = frame.cells.get('month-name')!;
  assert.equal(year.textContent, '2027年');
  assert.equal(month.textContent, '2月');
  assert.equal(year.attrs['aria-pressed'], 'true');
  assert.equal(month.attrs['aria-pressed'], 'false');
  assert.equal(year.children.length + month.children.length, 0);
  year.dispatchEvent(Object.assign(new Event('click'), { metaKey: false, ctrlKey: false }));
  month.dispatchEvent(Object.assign(new Event('click'), { metaKey: true, ctrlKey: true }));
  assert.deepEqual(opened, [['2027-01-01', 'year', false], ['2027-02-01', 'month', true]]);
  assert.equal(browsed.length, 0);
  frame.cells.get('month-today')!.dispatchEvent(new Event('click'));
  assert.equal(browsed.length, 1);
});

test('month marks are idempotent and remove stale journal flags without a panel tooltip', () => {
  const frame = new MonthElement();
  const grid = renderMonth(frame, '2026-12-01', { day: '2026-12-17', period: 'day' },
    { rule: { firstDay: 1, januaryDay: 4 }, showWeeks: true }, {});
  assert.equal(grid.panel.attrs['aria-label'], undefined);
  const day = frame.cells.get('day-2026-12-17')!;
  const week = frame.cells.get('week-2026-12-14')!;
  const label = day.attrs['aria-label'];
  assert.ok(label);
  const dots = day.children[0];
  const mark = { words: 1, hasTasks: true, tags: ['#home', '🌿'] };
  const marks = new Map([[day.dataset.journal, mark], [week.dataset.journal, mark]]);
  grid.updateMarks(marks);
  const dot = dots.children[0];
  const weekDot = week.children[0].children[0];
  grid.updateMarks(structuredClone(marks));
  assert.equal(dots.children.length, 2);
  assert.equal(dots.children[0], dot);
  assert.ok(dots.children[1].classes.has('is-task'));
  assert.equal(day.attrs['aria-label'], label + ' · Open tasks');
  assert.equal(day.dataset.tags, 'home');
  assert.equal(day.dataset.emojiTag, '🌿');
  assert.ok(day.classes.has('has-note'));
  marks.set(day.dataset.journal, { words: 1, hasTasks: false, tags: [] });
  grid.updateMarks(marks);
  assert.equal(week.children[0].children[0], weekDot);
  assert.equal(dots.children.length, 1);
  assert.equal(day.attrs['aria-label'], label);
  assert.equal(day.dataset.tags, '');
  assert.equal(day.dataset.emojiTag, undefined);
  grid.updateMarks(new Map());
  assert.equal(dots.children.length, 0);
  assert.equal(week.children[0].children.length, 0);
  assert.ok(!day.classes.has('has-note'));
  assert.equal(day.attrs['aria-pressed'], 'true');
});

test('a delayed month preview belongs to the pointer visit that requested it', async () => {
  const frame = new MonthElement();
  const cells = frame.cells;
  const lookups: Array<(value?: { path: string }) => void> = [];
  const previews: Array<{ linktext: string; targetEl: MonthElement }> = [];
  const view = monthView({ store: { findJournal: () => new Promise((resolve) => lookups.push(resolve)) } });
  Object.assign(view, { loaded: true, app: { workspace: { trigger(event: string, payload: (typeof previews)[number]) {
    assert.equal(event, 'hover-link');
    previews.push(payload);
  } } } });
  renderMonth(frame, '2026-12-01', undefined, { rule: { firstDay: 1, januaryDay: 4 }, showWeeks: true }, {
    browse() {}, open() {}, menu() {},
    preview: (day: string, period: string, event: PointerEvent, cell: MonthElement, active: () => boolean) =>
      view.previewJournal(day, period, event, cell, active),
  });
  const day = cells.get('day-2026-12-16')!;
  const week = cells.get('week-2026-12-14')!;
  const enter = (cell: MonthElement, metaKey: boolean, target = cell) => {
    const event = Object.assign(new Event('pointerover'), { pointerType: 'mouse', metaKey });
    Object.defineProperty(event, 'target', { value: target });
    cell.dispatchEvent(event);
  };
  enter(day, true);
  day.dispatchEvent(new Event('pointerleave'));
  enter(day, false);
  lookups.shift()!({ path: 'Journal/2026-12-16.md' });
  await Promise.resolve();
  assert.equal(previews.length, 0);

  const dots = week.children[0];
  enter(week, true);
  enter(week, true, dots);
  lookups.shift()!({ path: 'Weekly/2026-W51.md' });
  await Promise.resolve();
  assert.equal(previews.length, 0);
  lookups.shift()!({ path: 'Weekly/2026-W51.md' });
  await Promise.resolve();
  assert.equal(previews.length, 1);
  assert.equal(previews[0].linktext, 'Weekly/2026-W51.md');
  assert.equal(previews[0].targetEl, dots);

  enter(day, true);
  view.releaseModifier({ key: 'Meta' });
  lookups.shift()!({ path: 'Journal/2026-12-16.md' });
  await Promise.resolve();
  assert.equal(previews.length, 1);

  enter(day, true);
  day.isConnected = false;
  lookups.shift()!({ path: 'Journal/2026-12-16.md' });
  await Promise.resolve();
  assert.equal(previews.length, 1);
});

function previewTask(text: string, index = 0, slot?: Entry['slot']) {
  const tasks = parseTasks(text);
  const task = tasks[index];
  const body = new MonthElement();
  const card = {
    doc: { body }, win: { innerWidth: 1100, innerHeight: 750 },
    getBoundingClientRect: () => ({ left: 900, right: 1030, top: 100 }),
    closest: () => null,
  };
  const tooltip = new CardTooltip({
    settings: { taskPrefix: '🎯' },
    store: { parentOf: (entry: Entry) => tasks.find(t => t.line === entry.task.parentLine) },
  });
  tooltip.show(card, { task, path: 'Journal/Release.md', slot }, task.title);
  return body.findClass('ecn-card-tooltip')!;
}

test('calendar rings and hover previews count the same active children, including unscheduled work', () => {
  const text = [
    '- [ ] Release #project 📅 2026-12-24 %%ecn-tree%%  ',
    '  First line  ',
    '  Second line',
    '    - [x] 🎯 [[Review|Review copy]] #project 🛫 2026-12-24 09:00 📅 2026-12-24 09:30',
    '    - [-] Removed',
    '    - [ ] Publish',
  ].join('\n');
  const task = parseTasks(text)[0];
  const view = Object.assign(Object.create(PlannerMonth.prototype), { actions: { title: () => task.title } });
  const row = view.drawTask(new MonthElement(), { entry: { task, path: 'Release.md' }, start: 540 }, 'em-line');
  const popup = previewTask(text);
  for (const el of [row, popup]) assert.equal(el.findClass('ecn-progress-ring').attrs['--ecn-progress'], '50%');
  assert.equal(popup.findClass('ecn-tooltip-description')?.textContent, 'First line\nSecond line');
  assert.equal(popup.findClass('ecn-tooltip-tag')?.children[0].textContent, '#project');
  assert.equal(popup.findClass('ecn-tooltip-source')?.children[1].textContent, 'Release');
  const [, first, last] = popup.findClass('ecn-tooltip-checklist')!.children;
  assert.ok(first.classes.has('is-done'));
  assert.equal(first.findClass('ecn-tooltip-child-name')?.textContent, 'Review copy');
  assert.equal(first.findClass('ecn-tooltip-child-time')?.textContent, '09:00');
  assert.equal(last.findClass('ecn-tooltip-child-time')?.textContent, 'Unscheduled');
  assert.equal(popup.findClass('ecn-tooltip-checklist')?.childElementCount, 3);
});

test('child previews show the immediate parent and their own notes, without an empty checklist', () => {
  const text = '- [ ] 🎯 Release #work %%ecn-tree%%\n    - [ ] Notes  \n          Read carefully';
  const child = previewTask(text, 1);
  assert.equal(child.findClass('ecn-tooltip-parent')?.children[1].textContent, 'Release');
  assert.equal(child.findClass('ecn-tooltip-description')?.textContent, 'Read carefully');
  assert.equal(child.findClass('ecn-tooltip-checklist'), undefined);
  const ordinary = previewTask('- [ ] Meeting');
  for (const cls of ['parent', 'description', 'checklist']) assert.equal(ordinary.findClass('ecn-tooltip-' + cls), undefined);
  assert.equal(previewTask('- [ ] Empty %%ecn-tree%%\n    - [-] Removed').findClass('ecn-progress-ring'), undefined);
});

test('long previews prioritize open work and keep dates on multi-day parents', () => {
  const popup = previewTask([
    '- [ ] Trip 🛫 2026-12-23 📅 2026-12-26 %%ecn-tree%%',
    '    - [x] Done',
    '    - [ ] Book 🛫 2026-12-24 10:00 📅 2026-12-24 11:00',
    '    - [ ] Pack 📅 2026-12-25',
    '    - [ ] Open 3', '    - [ ] Open 4', '    - [ ] Open 5',
  ].join('\n'));
  const items = popup.findClass('ecn-tooltip-checklist')!.children.slice(1, -1);
  assert.equal(items.length, 4);
  assert.equal(items[0].findClass('ecn-tooltip-child-name')?.textContent, 'Book');
  assert.equal(items[0].findClass('ecn-tooltip-child-time')?.textContent, '12/24 10:00');
  assert.equal(items[1].findClass('ecn-tooltip-child-time')?.textContent, '12/25');
  assert.equal(popup.findClass('ecn-tooltip-more')?.textContent, '2 more');
});

test('legacy allocations appear on the summary only and ignore hidden dates', () => {
  const text = '- [ ] Release 🛫 2026-12-23 📅 2026-12-25 %%ecn-slot 2026-12-24 09:00-10:00 done%% %%ecn-slot 2026-12-26 10:00-11:00%%';
  const popup = previewTask(text);
  assert.equal(popup.findClass('ecn-progress-ring')?.attrs['--ecn-progress'], '100%');
  assert.equal(popup.findClass('ecn-tooltip-child-name')?.textContent, '09:00–10:00');
  const block = previewTask(text, 0, { date: '2026-12-24', start: 540, end: 600, done: true });
  assert.equal(block.findClass('ecn-tooltip-checklist'), undefined);
});

test('replacing the hovered card keeps its pending tooltip and does not restart the timer', () => {
  const timers = new Map<number, { callback: () => void; delay: number }>();
  let id = 0;
  const win = {
    setTimeout(callback: () => void, delay: number) { timers.set(++id, { callback, delay }); return id; },
    clearTimeout(timer: number) { timers.delete(timer); },
  };
  const first = { isConnected: true, win };
  const replacement = { isConnected: true, win };
  const entry = { path: 'Journal.md', task: parseTask('- [ ] Before refresh', 0) };
  const shown: Array<{ anchor: typeof first; label: string }> = [];
  const tooltip = new CardTooltip();
  tooltip.show = (anchor: typeof first, _entry: typeof entry, label: string) => shown.push({ anchor, label });

  tooltip.schedule(first, entry, 'Before refresh');
  first.isConnected = false;
  tooltip.retarget(replacement);
  tooltip.schedule(replacement, entry, 'After refresh');
  assert.deepEqual([...timers.keys()], [1]);
  const pending = timers.get(1)!;
  assert.equal(pending.delay, 400);
  pending.callback();
  assert.deepEqual(shown, [{ anchor: replacement, label: 'Before refresh' }]);
  tooltip.dismiss(win);
  assert.equal(tooltip.target, undefined);
});

test('task date input supports relative days, original time precision, and calendar bounds', () => {
  const today = '2026-12-31';
  assert.deepEqual(parseDateInput('Tomorrow', today, null), { date: '2027-01-01', minute: null });
  assert.deepEqual(parseDateInput('In 2 days 9:5', today, null), { date: '2027-01-02', minute: 545 });
  assert.deepEqual(parseDateInput('12/20', today, { date: today, minute: 495 }), { date: '2026-12-20', minute: 495 });
  assert.deepEqual(parseDateInput('2028.2.29 00:00', today, null), { date: '2028-02-29', minute: 0 });
  assert.deepEqual(parseDateInput('2026-12-30T24:00', today, null), { date: '2026-12-30', minute: 1440 });
  assert.equal(parseDateInput('2027.2.29', today, null), null);
  assert.equal(parseDateInput('Tomorrow 23:60', today, null), null);
});

test('task card dates support reverse drag, midnight and returning to a single day', () => {
  const a = '2026-12-30', b = '2027-01-02';
  const slot = timedSchedule(a, { start: 1380, end: 1440 });
  assert.equal(spansDates(slot), false);
  assert.deepEqual(moveTaskDate(slot, b), timedSchedule(b, { start: 1380, end: 1440 }));
  const late = timedSchedule(a, { start: 1425, end: 1455 });
  assert.equal(spansDates(late), false);
  assert.deepEqual(moveTaskDate(late, b), timedSchedule(b, { start: 1425, end: 1455 }));
  const span = moveTaskDate(slot, b, a);
  assert.equal(spansDates(span), true);
  assert.deepEqual(span, dateSpan(a, b));
  const single = moveTaskDate(span, b);
  assert.equal(spansDates(single), false);
  assert.deepEqual(single, { start: { date: b, minute: null }, end: { date: b, minute: null } });
});

class FormNode extends EventTarget {
  children: FormNode[] = [];
  append(node: FormNode) { this.children.push(node); }
  onclick?: () => void;
  click() { this.onclick?.(); }
  readonly tag: string;
  readonly options: { cls?: string; text?: string; value?: string; attr?: Record<string, string> };
  value: string;
  textContent: string;
  style = { setProperty() {} };
  dataset: Record<string, string> = {};
  disabled = false;
  hidden = false;
  picking = false;
  querySelector(selector: string): FormNode | null {
    if (selector === ':popover-open') return this.picking ? this : null;
    for (const child of this.children) {
      if (child.matches(selector)) return child;
      const match = child.querySelector(selector);
      if (match) return match;
    }
    return null;
  }
  setText(value: string) { this.textContent = value; }
  focus() {}
  selectionStart = 0;
  selectionEnd = 0;
  setSelectionRange(start: number, end: number) { this.selectionStart = start; this.selectionEnd = end; }
  setRangeText(text: string, start: number, end: number) {
    this.value = this.value.slice(0, start) + text + this.value.slice(end);
    this.setSelectionRange(start + text.length, start + text.length);
  }
  matches(selector: string) {
    return this.options.cls?.split(' ').some(cls => selector.split(', ').includes('.' + cls)) ?? false;
  }
  empty() { this.children = []; }
  addClass() {}
  toggleClass() {}
  setAttribute(name: string, value: string) { (this.options.attr ??= {})[name] = value; }
  removeAttribute(name: string) { delete this.options.attr?.[name]; }

  constructor(tag: string, options: FormNode['options'] = {}) {
    super();
    this.tag = tag;
    this.options = options;
    this.value = options.value ?? '';
    this.textContent = options.text ?? '';
  }

  createEl(tag: string, options?: FormNode['options']) {
    const node = new FormNode(tag, options);
    this.children.push(node);
    return node;
  }
  createDiv(options?: FormNode['options']) { return this.createEl('div', options); }
  createSpan(options?: FormNode['options']) { return this.createEl('span', options); }
}

test('custom completed-task controls scroll and drag up to increase, and only Apply submits', () => {
  const menu = new FormNode('div');
  const saved: unknown[] = [];
  let cancelled = false;
  const preview = customFilter(menu, {mode:'days',days:14,limit:20}, () => {}, () => { cancelled = true; },
    (range: unknown) => saved.push(range));
  preview('2026-12-24', ({days}: {days: number}) => days);
  const form = menu.children[1] as FormNode & {onsubmit: (e:Event) => void};
  const field = menu.querySelector('.ecn-count-step')!;
  const [minus, value, plus] = field.children;
  const [cancel, apply] = menu.querySelector('.ecn-completion-actions')!.children;
  assert.deepEqual([minus,plus,cancel,apply].map(node=>node.options.attr?.type),['button','button','button','submit']);
  const wheel = (deltaY:number) => {
    const event = Object.assign(new Event('wheel',{cancelable:true}), {deltaY,deltaMode:0});
    field.dispatchEvent(event);
    assert.ok(event.defaultPrevented);
  };
  wheel(-100);
  assert.equal(value.value,'15');
  wheel(100);
  assert.equal(value.value,'14');
  const input = Object.assign(value, {setPointerCapture() {}}) as unknown as HTMLInputElement;
  const pointer = (clientY: number) => ({pointerId:1,button:0,isPrimary:true,clientY}) as PointerEvent;
  input.onpointerdown!(pointer(90));
  input.onpointermove!(pointer(66));
  assert.equal(value.value,'16');
  input.onpointermove!(pointer(102));
  assert.equal(value.value,'13');
  input.onpointerup!(pointer(102));
  assert.equal(input.onpointermove,null);
  minus.click();
  plus.click();
  cancel.click();
  assert.equal(cancelled,true);
  assert.deepEqual(saved,[]);
  input.value='0';
  input.oninput!(new Event('input'));
  assert.ok(apply.disabled);
  input.value='1';
  input.oninput!(new Event('input'));
  wheel(100);
  assert.ok(minus.disabled);
  assert.equal(input.value,'1');
  form.onsubmit(new Event('submit'));
  assert.deepEqual(saved,[{mode:'days',days:1,limit:20}]);
});

function clickTaskEditor(container: FormNode, target: FormNode, start = target) {
  for (const [name, node] of [['pointerdown', start], ['click', target]] as const) {
    const event = Object.assign(new Event(name, { cancelable: true }), { button: 0, detail: 1 });
    Object.defineProperty(event, 'target', { value: node });
    container.dispatchEvent(event);
    if (name === 'click') return event.defaultPrevented;
  }
}

test('linked documents follow all task labels, precede the footer and hide after the last unlink', () => {
  const task = parseTask('- [ ] Plan %%ecn-doc%% [[Design.md]] %%ecn-doc%% [[Notes.md]]', 0)!;
  const root = new FormNode('div');
  const store = { documentFile: (_: Entry, path: string) => ({ path, name: path }) };
  const dialog = new TaskDialog({}, task, async () => {}, task, undefined,
    { settings: {}, store, entry: { task, path: 'Daily.md' }, schedule: () => [] });
  Object.assign(dialog, {containerEl: new FormNode('div'), contentEl: root, modalEl: {addClasses() {}}, setTitle() {}});
  dialog.onOpen();
  const form = root.querySelector('.ecn-task-form')!;
  const tags = form.querySelector('.ecn-task-tags')!;
  const links = form.querySelector('.ecn-documents')! as FormNode & { hidden: boolean };
  assert.ok(tags.querySelector('.ecn-tag-custom'));
  assert.equal(form.children[form.children.indexOf(tags) + 1], links);
  assert.ok(form.children.indexOf(links) < form.children.indexOf(form.querySelector('.ecn-edit-actions')!));
  for (const count of [2, 1]) {
    assert.equal(links.hidden, false);
    assert.equal(links.querySelector('.ecn-doc-list')!.children.length, count);
    links.querySelector('.ecn-doc-unlink')!.click();
  }
  assert.equal(links.hidden, true);
  dialog.onClose();
});

test('new and existing tasks share the writing area and preserve notes when pasting a title and checklist', async () => {
  const task = parseTasks('- [ ] Draft 🛫 2026-12-23 11:00 📅 2026-12-23 11:45  \n  Notes')[0];
  for (const existing of [undefined, task]) {
    const root = new FormNode('div'), container = new FormNode('div');
    const saved: import('../src/markdown.ts').TaskEdit[] = [];
    const day = { date: '2026-12-23', minute: null };
    const dialog = new TaskDialog({}, existing ?? { title:'', status:' ', start: day, end: day },
      async (edit: typeof saved[number]) => { saved.push(edit); }, existing, undefined,
      { settings:{}, entry: existing && { task, path:'Tasks.md' }, schedule:()=>[] });
    Object.assign(dialog, {containerEl:container,contentEl:root,modalEl:{addClasses() {}},setTitle() {},close() {}});
    dialog.onOpen();
    const heading = root.querySelector('.ecn-edit-heading')!;
    const title = heading.querySelector('.ecn-edit-title')!, notes = heading.querySelector('.ecn-edit-description')!;
    const submit = root.querySelector('.mod-cta')!;
    assert.equal(submit.disabled, !existing);
    assert.equal(notes.options.attr?.placeholder, 'Description');
    assert.equal(clickTaskEditor(container, new FormNode('div', {cls:'modal-bg'})), true);
    let focused: FormNode | undefined;
    title.focus = () => { focused = title; };
    notes.focus = () => { focused = notes; };
    const key = (key: string, extra = {}) => Object.assign(new Event('keydown',{cancelable:true}),{key,...extra});
    assert.equal(title.dispatchEvent(key('Enter', {isComposing:true})), true);
    assert.equal(title.dispatchEvent(key('Enter', {key:'Process'})), true);
    assert.equal(title.dispatchEvent(key('Enter', {metaKey:true})), true);
    assert.equal(focused, undefined);
    title.setSelectionRange(title.value.length, title.value.length);
    assert.equal(title.dispatchEvent(key('ArrowDown')), false);
    assert.equal(focused, notes);
    assert.equal(notes.dispatchEvent(key('Enter')), true);
    assert.equal(notes.dispatchEvent(key('Backspace')), !!existing);
    if (existing) assert.equal(notes.dispatchEvent(key('ArrowUp')), false);
    assert.equal(focused, title);
    assert.equal(title.selectionStart, title.value.length);
    assert.equal(title.dispatchEvent(Object.assign(new Event('beforeinput', {cancelable:true}), {inputType:'insertLineBreak'})), false);
    assert.equal(focused, notes);
    title.value = '  #Study ';
    title.dispatchEvent(new Event('input'));
    assert.equal(submit.disabled, true);
    title.setSelectionRange(0, title.value.length);
    const paste = Object.assign(new Event('paste', {cancelable:true}), {
      clipboardData: { getData: () => 'Plan\r\nDetails\r\n- [ ] Review' },
    });
    assert.equal(title.dispatchEvent(paste), false);
    assert.equal(title.value, 'Plan');
    assert.equal(submit.disabled, false);
    assert.equal(notes.value, existing ? 'Details\nNotes' : 'Details');
    assert.equal(clickTaskEditor(container, heading), false);
    assert.equal(clickTaskEditor(container, heading.querySelector('.ecn-description-area')!), false);
    root.children[0].dispatchEvent(new Event('submit',{cancelable:true}));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(saved.length, 1);
    assert.equal(existing ? saved[0].editorDescription : saved[0].title, 'Plan');
    assert.deepEqual(saved[0].continuation, existing ? ['Details','Notes'] : ['Details']);
    assert.equal(saved[0].children?.length, 1);
    dialog.onClose();
  }
});

test('the full editor keeps its title and each checklist item on one line, and only the description accepts line breaks', async () => {
  const root = new FormNode('div');
  const task = parseTasks('- [ ] Draft 🛫 2026-12-23 11:00 📅 2026-12-23 11:45  \n  Notes')[0];
  const saved: import('../src/markdown.ts').TaskEdit[] = [];
  const dialog = new TaskDialog({}, task, async (edit: typeof saved[number]) => {saved.push(edit);}, task, undefined,
    {settings:{}, entry:{task,path:'Tasks.md'}, schedule:()=>[]});
  Object.assign(dialog, {containerEl:new FormNode('div'),contentEl:root,modalEl:{addClasses() {}},setTitle() {},close() {}});
  dialog.onOpen();
  const title = root.querySelector('.ecn-edit-title')!, description = root.querySelector('.ecn-edit-description')!;
  assert.equal(title.tag,'textarea');
  assert.equal(title.value,'Draft');
  assert.equal(description.tag,'textarea');
  assert.equal(description.value,'Notes');
  let focused = '';
  description.focus = () => {focused='notes';};
  const enter = () => Object.assign(new Event('keydown',{cancelable:true}),{key:'Enter'});
  assert.equal(title.dispatchEvent(enter()),false);
  assert.equal(focused,'notes');
  const text = 'Notes\nSecond paragraph\n- [ ] First\n- [x] Second';
  description.value = text;
  Object.assign(description,{selectionStart:text.length});
  description.dispatchEvent(Object.assign(new Event('input'),{isComposing:true}));
  assert.equal(description.value,text);
  description.dispatchEvent(new Event('compositionend'));
  assert.equal(description.value,'Notes\nSecond paragraph');
  const list = root.querySelector('.ecn-child-list')!;
  const inputs = () => list.children.map(c => c.children.find(i=>i.options.attr?.type==='text')!);
  assert.deepEqual(inputs().map(i=>[i.tag,i.value]),[['input','First'],['input','Second']]);
  type ChildInput = FormNode & {onkeydown: (event: Event) => void; oninput: () => void};
  const [a,b] = inputs() as ChildInput[];
  b.focus = () => {focused='second';};
  a.onkeydown(enter());
  assert.equal(focused,'second');
  assert.equal(inputs().length,2);
  b.onkeydown(enter());
  const third = inputs()[2] as ChildInput;
  third.value='Third';
  third.oninput();
  root.children[0].dispatchEvent(new Event('submit',{cancelable:true}));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(saved.length,1);
  assert.equal(saved[0].start?.minute,660);
  assert.deepEqual(saved[0].continuation,['Notes','Second paragraph']);
  assert.deepEqual(saved[0].children?.map(c=>[c.title,c.status]),[['First',' '],['Second','x'],['Third',' ']]);
  dialog.onClose();
});

test('the sidebar arrow toggles the checklist only, leaving title clicks to the full task editor', () => {
  const panel = new MonthElement();
  const [task] = parseTasks('- [ ] Parent %%ecn-tree%%  \n  Notes\n    - [x] Done\n    - [ ] Later');
  const entry = {path:'Draft.md',task};
  let expanded = false, opened = 0;
  const rows = createTodoRows({}, panel, {title: () => task.title, openEditor: (value: Entry) => {
    assert.equal(value,entry);opened++;
  }}, () => {}, {expanded:()=>expanded,toggle:()=>{expanded=!expanded;}});
  const row: MonthElement = rows.createRow(panel,'2026-12-24',{entry});
  const arrow = row.children[0] as MonthElement & { onclick: () => void };
  assert.ok(arrow.classes.has('ecn-expand-children'));
  assert.equal(row.children.some(c=>c.attrs.type==='checkbox'),false);
  assert.equal(row.findClass('ecn-todo-progress')?.textContent,'1/2');
  arrow.onclick();
  assert.equal(arrow.attrs['aria-expanded'],'true');
  arrow.onclick();
  assert.equal(arrow.attrs['aria-expanded'],'false');
  assert.equal(opened,0);
  assert.equal(task.status,' ');
  assert.equal(row.findClass('ecn-todo-title')!.textContent,'Parent');
  row.findClass('ecn-todo-title')!.dispatchEvent(new Event('click'));
  assert.equal(opened,1);
});

test('consecutive saves follow the promoted task past its siblings without overwriting them', async () => {
  const note = {path:'Test.md',extension:'md',text:'- [ ] Parent %%ecn-tree%%\n    - [ ] Part\n    - [ ] Stay\n- [ ] Other'};
  const store = new TaskStore({vault:{
    getFileByPath:()=>note,cachedRead:async()=>note.text,
    process:async(file:typeof note,write:(text:string)=>string)=>{file.text=write(file.text);},
  }},()=>{},()=>({taskPrefix:''}));
  await store.refresh(note);
  const [,part] = [...store.vaultEntries()] as Entry[];
  let saved!: Entry;
  await store.edit(part,{title:'Part',status:' ',start:null,end:null,continuation:['Detail'],
    children:[{title:'Verify',status:' ',...timedSchedule('2026-12-24',{start:600,end:640})}]},
    false,undefined,(entry:Entry)=>{saved=entry;});
  assert.equal(saved.task.title,'Part');
  assert.equal(saved.task.parentLine,undefined);
  assert.equal(saved.task.line,2);
  await store.edit(saved,{title:'Revised',status:' ',start:saved.task.start,end:saved.task.end,continuation:['New detail']});
  const [parent,sibling,revised,child,other] = parseTasks(note.text);
  assert.deepEqual(parent.children,[sibling]);
  assert.equal(sibling.title,'Stay');
  assert.equal(revised.title,'Revised');
  assert.deepEqual(revised.continuation,['New detail']);
  assert.deepEqual(revised.children,[child]);
  assert.equal(other.title,'Other');
});

test('new timed, all-day and pre-labelled tasks accept typing as soon as the host opens the card', () => {
  const start = '2026-12-23';
  const drafts = [
    { title: '', ...timedSchedule(start, { start: 1170, end: 1215 }) },
    { title: '', ...dateSpan(start, start) },
    { title: '#Study', ...dateSpan(start, '2026-12-25') },
  ];
  for (const draft of drafts) {
    const root = new FormNode('div');
    let focused: FormNode | undefined;
    const app = { focusFirstControl(content: FormNode) {
      // Obsidian focuses the first button after the modal's onOpen hook returns.
      focused = content.querySelector('.ecn-date-trigger')!;
      const title = content.querySelector('.ecn-edit-title')!;
      title.focus = () => { focused = title; };
    } };
    const dialog = new TaskDialog(app, { ...draft, status: ' ' }, async () => {}, undefined, undefined,
      { settings: {}, schedule: () => [] });
    Object.assign(dialog, { containerEl: new FormNode('div'), contentEl: root, modalEl: { addClasses() {} }, setTitle() {} });
    dialog.open();
    assert.equal(focused?.options.cls, 'ecn-edit-title');
    assert.equal(focused?.value, '');
    const attrs = focused?.options.attr;
    assert.equal(attrs?.['aria-label'], undefined);
    assert.equal(attrs?.title, undefined);
    const labelId = attrs?.['aria-labelledby'];
    assert.ok(labelId);
    const label = root.querySelector('.ecn-edit-heading')?.children.find(el => el.options.attr?.id === labelId);
    assert.equal(label?.options.text, 'Title');
    assert.equal(label?.options.attr?.hidden, '');
    dialog.onClose();
  }
});

test('label usage counts each task once across the vault, including aliases, children and completed tasks', async () => {
  const store = new TaskStore({ vault: { cachedRead: async (file: { text: string }) => file.text } },
    () => {}, () => ({ taskPrefix: '#task' }));
  const [meeting, marker, study, daily] = defaultLabels(true);
  const renamed = { name: 'Launch', color: '#505050', aliases: ['Old/Project'] };
  const load = store.refresh({ path: 'old.md', extension: 'md', text: [
    '- [ ] #task Plan #meeting #Launch 🛫 2026-12-20 📅 2026-12-24',
    '    - [x] #task Draft #会议 📅 2026-12-21',
    '- [ ] #task Nested #meeting/team',
    '- [ ] #task Plain %% #daily %%',
    'Notes #daily',
  ].join('\n') }, 'silent');
  assert.equal(store.labelUsage([meeting]), undefined);
  await load;
  await store.refresh({ path: 'other.md', extension: 'md', text: '- [x] Done #old/PROJECT\n- [ ] No date #study' }, 'silent');
  assert.equal(store.labelUsage([meeting]), 2);
  assert.equal(store.labelUsage([renamed]), 2);
  assert.equal(store.labelUsage([marker, daily]), 0);
  assert.equal(store.labelUsage([meeting, renamed, study]), 4);
  store.remove('old.md');
  assert.equal(store.labelUsage([meeting]), 0);
});

test('new and existing tasks expose the label choices directly and allow clearing a selection', () => {
  const existing = parseTask('- [ ] Plan #Study 📅 2026-12-23', 0)!;
  for (const task of [undefined, existing]) {
    const root = new FormNode('div');
    const initial = task ?? { title: '', status: ' ', ...dateSpan('2026-12-23', '2026-12-23') };
    const dialog = new TaskDialog({}, initial, async () => {}, task, undefined, {
      settings: { labels: [{ name: 'Study', color: '#42a998' }] }, schedule: () => [],
    });
    Object.assign(dialog, { containerEl: new FormNode('div'), contentEl: root, modalEl: { addClasses() {} }, setTitle() {} });
    dialog.open();
    const title = root.querySelector('.ecn-edit-title')!;
    assert.equal(title.selectionStart, title.value.length);
    assert.equal(root.querySelector('.mod-cta')!.disabled, !task);
    assert.equal(root.querySelector('.ecn-label-toggle'), null);
    const tags = root.querySelector('.ecn-task-tags')!;
    const heading = tags.querySelector('.ecn-field-caption')!;
    assert.equal(heading.textContent, '');
    assert.equal(heading.children.length, 1);
    assert.equal(heading.children[0], tags.querySelector('.ecn-manage-labels'));
    assert.equal(tags.querySelector('.ecn-tag-options')?.options.attr?.['aria-label'], 'Task label');
    assert.ok(tags.querySelector('.ecn-tag-custom'));
    const chip = tags.querySelector('.ecn-tag-chip')!;
    assert.equal(chip.options.attr?.['aria-pressed'], String(!!task));
    chip.click();
    assert.equal(chip.options.attr?.['aria-pressed'], String(!task));
    dialog.onClose();
  }
});

test('the last preset can be removed, confirming only linked labels without changing the edited task', async () => {
  for (const count of [0, 2]) {
    const roots: FormNode[] = [];
    const app = { initModal(modal: { onClose?: () => void }) {
      const root = new FormNode('div');
      roots.push(root);
      Object.assign(modal, {
        contentEl: root, containerEl: new FormNode('div'), modalEl: { addClass() {}, addClasses() {} },
        setTitle(text: string) { root.setText(text); }, close() { modal.onClose?.(); },
      });
    } };
    const task = parseTask('- [ ] Plan' + (count ? ' #meeting' : '') + ' 📅 2026-12-23', 0)!;
    const writes: unknown[] = [], saved: { title: string; replaceTagSuffixes: boolean }[] = [];
    const dialog = new TaskDialog(app, task, async (draft: typeof saved[number]) => { saved.push(draft); }, task, undefined, {
      settings: { labels: [defaultLabels(true)[0]] }, schedule: () => [],
      store: { labelUsage: () => count }, setLabels: async (labels: unknown[]) => { writes.push(labels); },
    });
    dialog.open();
    const root = roots[0];
    const cross = root.querySelector('.ecn-tag-remove')!;
    cross.click();
    if (count) {
      assert.match(roots[1].children[0].textContent, /2 tasks/);
      roots[1].querySelector('.modal-button-container')!.children[0].dispatchEvent(new Event('click'));
      assert.deepEqual(writes, []);
      assert.equal(root.querySelector('.ecn-tag-chip')!.options.attr?.['aria-pressed'], 'true');
      cross.click();
      roots[2].querySelector('.mod-warning')!.dispatchEvent(new Event('click'));
    } else assert.equal(roots.length, 1);
    assert.deepEqual(writes, [[]]);
    assert.equal(root.querySelector('.ecn-tag-chip'), null);
    assert.ok(root.querySelector('.ecn-tag-custom'));
    root.querySelector('.ecn-edit-title')!.value = 'Updated';
    root.querySelector('.ecn-task-form')!.dispatchEvent(new Event('submit'));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(saved[0].title, task.title);
    assert.equal(saved[0].replaceTagSuffixes, false);
  }
});

function taskEditorPrompts() {
  const prompts: FormNode[] = [];
  const shortcuts: Record<string, (event: Partial<KeyboardEvent>) => boolean> = {};
  const app = {
    initModal(modal: { onClose: () => void }) {
      const root = new FormNode('div');
      Object.assign(modal, {
        contentEl: root, containerEl: new FormNode('div'), modalEl: { addClass() {}, addClasses() {} },
        scope: { register(mods: string[], key: string, fn: typeof shortcuts[string]) {
          if (mods[0] === 'Mod') shortcuts[key] = fn;
        } }, setTitle(text: string) { root.setText(text); },
        open() { prompts.push(root); }, close() { modal.onClose(); },
      });
    },
  };
  return { app, prompts, shortcuts };
}

test('a backdrop click offers the current task name and keeps edits until a choice is made', async () => {
  const original = parseTask('- [ ] Plan 🛫 2026-12-14 11:00 📅 2026-12-14 11:30', 0)!;
  const bg = new FormNode('div', { cls: 'modal-bg' });
  const saves: string[] = [];
  const { app, prompts, shortcuts } = taskEditorPrompts();
  for (const action of ['ecn-save-discard', 'mod-cta', 's', 'Enter', 'empty-title']) {
    saves.length = 0;
    const dialog = new TaskDialog(app, original, async (draft: { editorDescription: string }) => {
      saves.push(draft.editorDescription);
    }, original);
    dialog.onOpen();
    const form: FormNode = dialog.contentEl.children[0];
    const title = form.querySelector('.ecn-edit-title')!;
    if (action === 'empty-title') {
      title.value = '';
      title.dispatchEvent(new Event('input'));
      assert.equal(clickTaskEditor(dialog.containerEl, bg), true);
      const prompt = prompts.pop()!;
      assert.equal(prompt.querySelector('.mod-cta')!.disabled, true);
      prompt.querySelector('.ecn-save-discard')!.click();
      assert.equal(dialog.contentEl.children.length, 0);
      assert.equal(saves.length, 0);
      continue;
    }
    title.value = 'Updated';
    assert.equal(clickTaskEditor(dialog.containerEl, bg), true);
    clickTaskEditor(dialog.containerEl, bg);
    assert.equal(prompts.length, 1);
    const prompt = prompts.pop()!;
    assert.equal(prompt.textContent, 'Save changes?');
    assert.equal(prompt.children[0].textContent, 'Updated');
    prompt.children[1].children.find(node => node.options.cls === 'ecn-save-keep')!.onclick!();
    assert.equal(title.value, 'Updated');
    assert.equal(dialog.contentEl.children.length, 1);
    assert.equal(saves.length, 0);
    clickTaskEditor(dialog.containerEl, bg);
    const next = prompts.pop()!;
    if (action === 's' || action === 'Enter') {
      const confirm = shortcuts[action];
      confirm({repeat: true});
      confirm({isComposing: true});
      assert.equal(saves.length, 0);
      assert.equal(confirm({}), false);
    } else next.children[1].children.find(node => node.options.cls === action)!.onclick!();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(dialog.contentEl.children.length, action === 's' ? 1 : 0);
    assert.deepEqual(saves, action === 'ecn-save-discard' ? [] : ['Updated']);
    if (action === 's') {
      assert.equal(clickTaskEditor(dialog.containerEl, bg), true);
      assert.equal(prompts.length, 0);
      dialog.onClose();
    }
  }
});

test('opening a linked document protects the last unconfirmed subtask until save and exit succeeds', async () => {
  const { app, prompts, shortcuts } = taskEditorPrompts();
  const original = parseTask('- [ ] Plan 📅 2026-12-14 %%ecn-doc%% [[Design.md]]', 0)!;
  const events: string[] = [];
  const store = {
    documentFile: () => ({ path: 'Design.md', name: 'Design.md' }),
    openDocument: async (_: Entry, path: string) => { events.push('open ' + path); },
  };
  const dialog = new TaskDialog(app, original, async (draft: {children: {title: string}[]}) => {
    events.push('save ' + draft.children[0].title);
    if (events.length === 1) throw new Error('Write failed');
  }, original, undefined, { settings: {}, entry: { task: original, path: 'test.md' }, store, schedule: () => [] });
  dialog.onOpen();
  const form: FormNode = dialog.contentEl.children[0];
  const input = form.querySelector('.ecn-new-child')!.children.find(n => n.tag === 'input')!;
  const link = form.querySelector('.ecn-doc-open')!;
  input.value = 'Review';
  link.click();
  prompts.pop()!.querySelector('.ecn-save-keep')!.click();
  assert.equal(input.value, 'Review');
  assert.deepEqual(events, []);
  link.click();
  prompts.pop()!.querySelector('.mod-cta')!.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ['save Review']);
  assert.equal(dialog.contentEl.children[0], form);
  link.click();
  assert.equal(prompts.length, 1);
  shortcuts.Enter({});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ['save Review', 'save Review', 'open Design.md']);
  assert.equal(dialog.contentEl.children.length, 0);
});

test('Mod+S keeps editing and clicks never dismiss a clean card, even after repeated saves', async () => {
  const root = new FormNode('div'), container = new FormNode('div');
  const original = parseTask('- [ ] Plan 🛫 2026-12-14 11:00 📅 2026-12-14 11:30', 0)!;
  const saves: string[] = [];
  let closed = false;
  const dialog = new TaskDialog({}, original, async (draft: {editorDescription: string}) => {
    saves.push(draft.editorDescription);
  }, original);
  Object.assign(dialog, { containerEl: container, contentEl: root, modalEl: { addClasses() {} },
    setTitle() {}, close() { closed = true; dialog.onClose(); } });
  let shortcut!: (event: Partial<KeyboardEvent>) => boolean, exit!: typeof shortcut;
  dialog.scope.register = (mods: string[], key: string, handler: typeof shortcut) => {
    if (key === 's' && mods?.[0] === 'Mod') shortcut = handler;
    if (key === 'Enter' && mods?.[0] === 'Mod') exit = handler;
  };
  dialog.onOpen();
  const form = root.children[0];
  const title = form.querySelector('.ecn-edit-title')!;
  const bg = new FormNode('div', { cls: 'modal-bg' });
  title.value = 'Updated';
  title.value = 'Plan';
  assert.equal(clickTaskEditor(container, bg), true);
  assert.equal(closed, false);
  title.value = 'Updated';
  shortcut({ isComposing: true });
  shortcut({ repeat: true });
  form.picking = true;
  shortcut({});
  form.picking = false;
  await Promise.resolve();
  assert.equal(saves.length, 0);
  assert.equal(shortcut({}), false);
  shortcut({});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(saves, ['Updated']);
  assert.equal(closed, false);
  assert.equal(root.children[0], form);
  shortcut({});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(saves, ['Updated']);
  title.value = 'Updated\nagain';
  shortcut({});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(saves, ['Updated', 'Updated again']);
  assert.equal(title.value, 'Updated again');
  shortcut({});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(saves.length, 2);
  assert.equal(closed, false);
  assert.equal(clickTaskEditor(container, bg), true);
  assert.equal(clickTaskEditor(container, form), false);
  assert.equal(closed, false);
  exit({});
  assert.equal(closed, true);
  assert.equal(saves.length, 2);
});

test('a failed shortcut save leaves the current draft dirty and retryable', async () => {
  const root = new FormNode('div'), container = new FormNode('div');
  const original = parseTask('- [ ] Initial 📅 2026-12-14', 0)!;
  let attempts = 0;
  const dialog = new TaskDialog({}, original, async () => {
    if (++attempts === 2) throw new Error('Write failed');
  }, original);
  Object.assign(dialog, { containerEl: container, contentEl: root, modalEl: { addClasses() {} },
    setTitle() {}, close() { dialog.onClose(); } });
  let save!: () => void;
  dialog.scope.register = (_: unknown, key: string, handler: (event: object) => void) => {
    if (key === 's') save = () => handler({});
  };
  dialog.onOpen();
  const form = root.children[0];
  const title = form.querySelector('.ecn-edit-title')!;
  title.value = 'Saved';
  save();
  await new Promise(resolve => setImmediate(resolve));
  title.value = 'Draft';
  save();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(title.value, 'Draft');
  assert.equal(form.children.find(n => n.options.cls === 'ecn-error')?.textContent, 'Write failed');
  save();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(attempts, 3);
  assert.equal(form.children.find(n => n.options.cls === 'ecn-error')?.textContent, '');
  assert.equal(clickTaskEditor(container, new FormNode('div', { cls: 'modal-bg' })), true);
  assert.equal(root.children[0], form);
  dialog.onClose();
});

test('repeated in-place saves edit only the newly inserted duplicate and retain its child rows', async () => {
  const day = '2026-12-14';
  const note = { path: day + '.md', name: day + '.md', extension: 'md', text: '## Agenda\r\n\r\n## Next' };
  const store = new TaskStore({ vault: {
    configDir: '.obsidian', adapter: { exists: async () => false },
    getFileByPath: (path: string) => path === note.path ? note : undefined,
    cachedRead: async () => note.text,
    process: async (file: typeof note, f: (text: string) => string) => { file.text = f(file.text); },
  } }, () => {});
  const initial = { title: '', status: ' ', start: {date: day, minute: null}, end: {date: day, minute: null} };
  await store.add({...initial, title: 'Plan'}, '## Agenda');
  const root = new FormNode('div'), container = new FormNode('div');
  const { app, prompts } = taskEditorPrompts();
  const dialog = new TaskDialog(app, initial, (draft: Draft, onSaved: OnTaskSaved) => store.add(draft, '## Agenda', onSaved),
    undefined, undefined, { settings: {}, store, schedule: () => [] });
  Object.assign(dialog, { containerEl: container, contentEl: root, modalEl: { addClasses() {} },
    setTitle() {}, close() { dialog.onClose(); } });
  let save!: () => Promise<void>;
  dialog.scope.register = (_: unknown, key: string, handler: (event: object) => void) => {
    if (key === 's') save = async () => {
      handler({});
      await new Promise(resolve => setImmediate(resolve));
    };
  };
  dialog.onOpen();
  const hero = root.children[0].children[0];
  const title = hero.querySelector('.ecn-edit-title')!;
  const children = hero.children.find(n => n.options.cls === 'ecn-children')!;
  const input = children.children.find(n => n.options.cls === 'ecn-new-child')!.children.find(n => n.tag === 'input')!;
  title.value = 'Plan';
  title.dispatchEvent(new Event('input'));
  await save();
  assert.deepEqual(parseTasks(note.text).map(t => t.title), ['Plan', 'Plan']);
  title.value = 'Updated plan';
  hero.querySelector('.ecn-edit-description')!.value = 'First note\nSecond note';
  input.value = 'First';
  await save();
  input.value = 'Second';
  await save();
  await save();
  const tasks = parseTasks(note.text);
  assert.deepEqual(tasks.map(t => t.title), ['Plan', 'Updated plan', 'First', 'Second']);
  assert.equal(title.value, 'Updated plan');
  assert.deepEqual(tasks[1].continuation, ['First note', 'Second note']);
  assert.equal(tasks[1].children?.length, 2);
  assert.ok(note.text.endsWith('\r\n\r\n## Next'));
  const bg = new FormNode('div', { cls: 'modal-bg' });
  assert.equal(clickTaskEditor(container, bg), true);
  assert.equal(root.children.length, 1);
  assert.equal(prompts.length, 0);
  input.value = 'Third';
  assert.equal(clickTaskEditor(container, bg), true);
  assert.equal(prompts.length, 1);
  prompts.pop()!.querySelector('.ecn-save-discard')!.click();
  assert.equal(root.children.length, 0);
  assert.deepEqual(parseTasks(note.text).map(t => t.title), ['Plan', 'Updated plan', 'First', 'Second']);
});

test('added subtasks stay in the editor and outside clicks ask before writing even without Enter', async () => {
  const root = new FormNode('div');
  const container = new FormNode('div');
  const original = parseTask('- [ ] Plan 🛫 2026-12-14 📅 2026-12-15', 0)!;
  const saves: string[][] = [];
  let closed = false;
  const { app, prompts } = taskEditorPrompts();
  const dialog = new TaskDialog(app, original, async (draft: {children: {title: string}[]}) => {
    saves.push(draft.children.map(item => item.title));
    if (saves.length === 1) throw new Error('Write failed');
  }, original, undefined, { settings: {}, entry: { task: original, path: 'test.md' }, schedule: () => [] });
  Object.assign(dialog, { containerEl: container, contentEl: root, modalEl: { addClasses() {} },
    setTitle() {}, close() { closed = true; dialog.onClose(); } });
  let exit!: (event: Partial<KeyboardEvent>) => boolean;
  dialog.scope.register = (mods: string[], key: string, handler: typeof exit) => {
    if (key === 'Enter' && mods?.[0] === 'Mod') exit = handler;
  };
  dialog.onOpen();
  const form = root.children[0];
  const hero = form.querySelector('.ecn-edit-card')!;
  const line = hero.querySelector('.ecn-new-child')!;
  const input = line.children.find(n => n.tag === 'input')!;
  const plus = line.querySelector('.ecn-child-plus')!;
  const time = line.querySelector('.ecn-child-time')!;
  assert.deepEqual(line.children.map(n => n.options.cls ?? n.tag), ['ecn-child-plus', 'input', 'ecn-child-time']);
  assert.equal(time.options.attr?.['aria-haspopup'], 'dialog');
  assert.equal(time.children.at(-1)?.textContent, 'Select time');
  assert.equal(plus.options.attr?.type, 'button');
  const bg = new FormNode('div', {cls: 'modal-bg'});
  const click = (target: FormNode, start = target) => clickTaskEditor(container, target, start);
  input.value = '   ';
  click(bg);
  input.value = 'First';
  plus.click();
  assert.equal(input.value, '');
  input.value = 'Second';
  for (const target of [input, line, hero, form, root, form.querySelector('.ecn-child-list')!,
    form.querySelector('.ecn-child-row')!, form.querySelector('.ecn-task-tags')!, form.querySelector('.ecn-edit-actions')!]) {
    assert.equal(click(target), false);
  }
  click(bg, input);
  form.picking = true;
  click(bg);
  form.picking = false;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(prompts.length, 0);
  assert.equal(closed, false);
  assert.equal(input.value, 'Second');
  assert.equal(click(bg), true);
  assert.equal(prompts.length, 1);
  prompts.pop()!.querySelector('.ecn-save-keep')!.click();
  assert.equal(input.value, 'Second');
  assert.equal(closed, false);
  assert.deepEqual(saves, []);
  click(bg);
  prompts.pop()!.querySelector('.mod-cta')!.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(saves, [['First', 'Second']]);
  assert.equal(closed, false);
  assert.equal(form.children.find(n => n.options.cls === 'ecn-error')?.textContent, 'Write failed');
  click(bg);
  assert.equal(prompts.length, 1);
  prompts.pop()!.querySelector('.ecn-save-keep')!.click();
  exit({repeat: true});
  exit({isComposing: true});
  exit({key:'Process'});
  assert.equal(saves.length, 1);
  input.value = 'Third';
  exit({});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(closed, true);
  assert.deepEqual(saves, [['First', 'Second'], ['First', 'Second', 'Third']]);
});

test('clear time changes only the draft until save, and the time picker can restore a time', async () => {
  const day = '2026-12-25';
  const timed = `🛫 ${day} 10:00 📅 ${day} 10:45`;
  const dates = `🛫 ${day} 📅 ${day}`;
  for (const [raw, expected, existing, implicitStart] of [
    [`- [ ] Plan #work ${timed} 🔁 every day ^plan`, `- [ ] Plan #work ${dates} 🔁 every day ^plan`, true, false],
    [`- [ ] Plan ${timed}`, `- [ ] Plan ${dates}`, false, false],
    [`- [ ] Plan ⏳ ${day} 10:00 📅 ${day} 10:45`, `- [ ] Plan 🛫 ${day} ⏳ ${day} 10:00 📅 ${day}`, true, true],
  ] as const) {
    const task = parseTask(raw, 0)!;
    const root = new FormNode('div');
    const writes: string[] = [];
    const initial = implicitStart ? { ...task, start: null } : task;
    const dialog = new TaskDialog({}, initial, async (draft: Draft) => {
      writes.push(existing ? editTaskFields(task, draft, day) : writeNewTask(draft, day));
    }, existing ? task : undefined, undefined, { settings: {}, setLabels: async () => {}, schedule: () => [] });
    Object.assign(dialog, { containerEl: new FormNode('div'), contentEl: root, modalEl: { addClasses() {} }, setTitle() {}, close() {} });
    dialog.onOpen();
    const form = root.children[0], clear = form.querySelector('.ecn-clear-time')!;
    const time = form.querySelector('.ecn-adjust-time')!, date = form.querySelector('.ecn-date-trigger')!.children[1];
    const originalDate = date.textContent;
    assert.equal(clear.hidden, false);
    clear.click();
    assert.equal(clear.hidden, true);
    assert.equal(time.children[1].textContent, 'All day');
    assert.equal(date.textContent, originalDate);
    assert.equal(task.start?.minute, 600);
    if (!existing) {
      const open = TaskRangeDialog.prototype.open;
      TaskRangeDialog.prototype.open = function() { this.apply({ start: 630, end: 690 }, day); };
      try { time.click(); } finally { TaskRangeDialog.prototype.open = open; }
      assert.equal(time.children[1].textContent, '10:30 – 11:30');
      assert.equal(clear.hidden, false);
      clear.click();
    }
    assert.deepEqual(writes, []);
    form.dispatchEvent(new Event('submit', { cancelable: true }));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(writes, [expected]);
    assert.ok(allDayOn({ path: 'Test.md', task: parseTask(writes[0], 0)! }, day));
  }
});

test('the task card uses the existing time picker without changing status, creation or scheduled dates', async () => {
  const day = '2026-12-16';
  const raw = `- [/] 🎯 Plan #work ➕ ${day} 🛫 ${day} 09:00 ⏳ ${day} 09:30 📅 ${day} 10:00 🔁 every day`;
  const original = parseTask(raw, 0);
  assert.ok(original?.start && original.end);
  const root = new FormNode('div');
  let written: string | undefined;
  const dialog = new TaskDialog({}, { title: original.title, status: original.status, start: original.start, end: original.end },
    async (draft: Draft) => { written = updateTask(original, draft, day); }, original, undefined,
    { settings: {}, setLabels: async () => {}, schedule: () => [] });
  Object.assign(dialog, { containerEl: new FormNode('div'), contentEl: root, modalEl: { addClasses() {} }, setTitle() {}, close() {} });
  dialog.onOpen();

  const form = root.children[0];
  // Obsidian only forwards attr.type to button elements. An implicit submit would write the task on open.
  const flatten = (node: FormNode): FormNode[] => [node, ...node.children.flatMap(flatten)];
  const nodes = flatten(form);
  const get = (cls: string) => nodes.find(node => node.options.cls?.split(' ').includes(cls))!;
  for (const node of nodes.filter(node => node.tag === 'button' && node.options.cls !== 'mod-cta')) {
    assert.equal(node.options.attr?.type, 'button');
  }
  assert.equal(get('ecn-edit-title').value, 'Plan');
  assert.equal(nodes.some(el => el.tag === 'select' || el.options.cls === 'ecn-dates'), false);
  assert.equal(get('ecn-adjust-time').children[1].textContent, '09:00 – 10:00');
  assert.equal(get('ecn-manage-labels').children[1].textContent, 'Edit labels');
  const open = TaskRangeDialog.prototype.open;
  TaskRangeDialog.prototype.open = function() { this.apply({ start: 540, end: 645 }, day); };
  try { get('ecn-adjust-time').onclick!(); }
  finally { TaskRangeDialog.prototype.open = open; }
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  await Promise.resolve();

  assert.equal(written, raw.replace('10:00', '10:45'));
});

function previewCard() {
  const time = { textContent: '' };
  return Object.assign(new MonthElement(), {
    time, isConnected: false, appendChild() {}, remove() { this.removed = true; }, removed: false,
    querySelector: (selector: string) => selector === '.ecn-card-time' ? time : null,
  });
}

test('a week move reflows both dates, reuses a snapped preview and restores the old lanes', () => {
  const { view, grid } = parallelSelectionView();
  const from = '2026-12-22', to = '2026-12-23';
  const entries = (date: string) => [0, 1].map(line => ({
    path: date + '.md', task: parseTask(`- [ ] Meeting 🛫 ${date} 10:00 📅 ${date} 11:00`, line)!,
  }));
  const moves = view.moves = new MovePreview(view.hours, grid, (el: HTMLElement, range: Range) => view.positionCard(el, range));
  function column(date: string) {
    const header = new MonthElement(), copies: ReturnType<typeof previewCard>[] = [];
    const lanes = Object.assign(new MonthElement(), { appendChild: (el: ReturnType<typeof previewCard>) => copies.push(el) });
    const tasks = entries(date);
    const cards = moves.addDay(date, lanes, tasks, header, 540);
    const elements = arrange(tasks, date, view.hours).map(block => {
      const element = Object.assign(new MonthElement(), {
        cloneNode: previewCard, querySelector: () => ({ cloneNode: () => ({}) }),
      });
      cards.set(block.task, { element, block });
      return element;
    });
    return { header, copies, elements, tasks };
  }
  const source = column(from), dest = column(to);
  const card = { entry: source.tasks[0], el: source.elements[0] };
  const drop = { date: to, range: { start: 600, end: 660 } };
  view.previewMove(card, drop);
  view.previewMove(card, drop);
  assert.equal(dest.copies.length, 1);
  assert.equal(source.elements[1].attrs['--ecn-width'], '100%');
  assert.ok(dest.header.classes.has('ep-move-target'));
  assert.deepEqual(dest.elements.map(el => el.attrs['--ecn-width']), [100 / 3 + '%', 100 / 3 + '%']);
  assert.equal(dest.copies[0].attrs['--ecn-left'], '0%');
  assert.equal(dest.copies[0].attrs['--ecn-width'], 100 / 3 + '%');
  assert.equal(card.entry.task.start!.date, from);
  view.previewMove(card, { date: to, range: { start: 660, end: 720 } });
  assert.equal(dest.copies[0].attrs['--ecn-width'], '100%');
  assert.equal(dest.elements[0].attrs['--ecn-width'], '50%');
  moves.clear();
  assert.ok(!dest.header.classes.has('ep-move-target') && dest.copies[0].removed);
  assert.equal(source.elements[1].attrs['--ecn-width'], '50%');
  assert.equal(source.elements[1].attrs['--ecn-left'], '50%');
});

test('a week move across midnight draws each visible day segment and removes the second when leaving it', () => {
  const { view, grid } = parallelSelectionView();
  const hours = view.host.settings.range = { start: 0, end: 1440 };
  const moves = view.moves = new MovePreview(hours, grid, (el: HTMLElement, range: Range) => view.positionCard(el, range));
  const copies: ReturnType<typeof previewCard>[] = [];
  for (const date of ['2026-12-22', '2026-12-23']) {
    const lanes = Object.assign(new MonthElement(), { appendChild: (el: ReturnType<typeof previewCard>) => copies.push(el) });
    moves.addDay(date, lanes, []);
  }
  const entry = { path: 'night.md', task: parseTask('- [ ] Night 🛫 2026-12-20 23:30 📅 2026-12-21 00:30', 0)! };
  const el = { cloneNode: previewCard, querySelector: () => ({ cloneNode: () => ({}) }) };
  view.previewMove({ entry, el }, { date: '2026-12-22', range: { start: 1410, end: 1470 } });
  assert.deepEqual(copies.map(copy => copy.time.textContent), ['23:30–24:00', '00:00–00:30']);
  assert.ok(copies[0].classes.has('continues-after') && copies[1].classes.has('continues-before'));
  view.previewMove({ entry, el }, { date: '2026-12-22', range: { start: 1380, end: 1440 } });
  assert.ok(copies[1].removed && !copies[0].classes.has('continues-after'));
  moves.clear();
  assert.ok(copies[0].removed);
});

function fixture() {
  const day = '2026-12-16';
  const task = parseTask(`- [ ] Target 🛫 ${day} 13:45 📅 ${day} 14:45`, 0);
  const sibling = parseTask(`- [ ] Sibling 🛫 ${day} 13:45 📅 ${day} 14:30`, 1);
  const next = parseTask(`- [ ] Next 🛫 ${day} 14:45 📅 ${day} 15:45`, 2);
  assert.ok(task && sibling && next);
  const entry = { path: 'Daily.md', task, start: 825, end: 885, lane: 0, lanes: 2, span: 1 };
  const parallel = { ...entry, task: sibling, end: 870, lane: 1 };
  const after = { ...entry, task: next, start: 885, end: 945, lanes: 1 };
  const writes: Draft[] = [];
  const created: Range[] = [];
  const previewed: Array<Range | undefined> = [];
  const resizeTips: Array<{ textContent: string; removed: boolean }> = [];
  const timers = new Map<number, () => void>();
  const win = {
    setTimeout(body: () => void) { const id = timers.size + 1; timers.set(id, body); return id; },
    clearTimeout(id: number) { timers.delete(id); },
  };
  function makeCard(left: number, right: number, top: number, bottom: number) {
    const classes = new Set<string>();
    const properties = new Map<string, string>();
    const time = { textContent: '' };
    const card = {
      classes, properties, win, time,
      cloneNode: previewCard,
      querySelector: (selector: string) => selector === '.ecn-card-time' ? time : { cloneNode: () => ({}) },
      isConnected: true,
      style: { setProperty: (property: string, value: string) => properties.set(property, value) },
      dataset: {} as { edge?: string; boundary?: 'start' | 'end' },
      closest: () => card,
      addClass: (value: string) => classes.add(value),
      removeClass: (...values: string[]) => values.forEach(value => classes.delete(value)),
      toggleClass: (value: string, enabled: boolean) => enabled ? classes.add(value) : classes.delete(value),
      setAttribute: () => {}, removeAttribute: () => {},
      setPointerCapture: () => {}, hasPointerCapture: () => false,
      getBoundingClientRect: () => ({ left, right, top, bottom }),
    };
    return card;
  }
  const card = makeCard(50, 120, 825, 885);
  const second = makeCard(122, 200, 825, 870);
  const third = makeCard(50, 200, 885, 945);
  const grid = { dataset: {}, closest: () => null };
  const gutter = { ...grid, getBoundingClientRect: () => ({ left: 8 }) };
  const copies: ReturnType<typeof previewCard>[] = [];
  const overlays: Array<{ textContent: string; removed: boolean }> = [];
  let hit: typeof card | typeof grid | null = grid;
  const doc = Object.assign(new EventTarget(), { elementFromPoint: () => hit });
  const plane = {
    addClass: () => {}, removeClass: () => {},
    setPointerCapture: () => {}, hasPointerCapture: () => false,
    clientLeft: 1,
    getBoundingClientRect: () => ({ left: 49, right: 201, top: 510, bottom: 1320 }),
    appendChild: (copy: ReturnType<typeof previewCard>) => copies.push(copy),
    createDiv() {
      const overlay = { textContent: '', removed: false, style: { setProperty() {} },
        createSpan() { return this; }, remove() { this.removed = true; } };
      overlays.push(overlay);
      return overlay;
    },
    contains: (node: typeof card | typeof grid) => node === card || node === grid,
    doc,
  };
  const timeline = new CalendarView({}, {
    settings: { range: { start: 510, end: 1320 } },
    store: {
      async update(_entry: typeof entry, draft: Draft) { writes.push(draft); },
      async resize(block: typeof entry, edge: 'start' | 'end', stamp: Stamp) {
        writes.push({ start: block.task.start!, end: block.task.end!, title: block.task.title, status: block.task.status, [edge]: stamp });
      },
      async moveTogether(updates: Array<{ draft: Draft }>) {
        writes.push(...updates.map(({ draft }) => draft));
        return new Map<string, string>();
      },
    },
  }, 'timeline');
  const body = { addClass() {}, removeClass() {}, createDiv() {
    const tip = { parentElement: body, textContent: '', style: {}, removed: false, remove() { this.removed = true; } };
    resizeTips.push(tip);
    return tip;
  } };
  Object.assign(timeline, {
    day, plane, gutter, root: { win, doc: { body } }, cardMap: new Map([[card, entry], [second, parallel], [third, after]]),
    scroller: { scrollTop: 0, getBoundingClientRect: () => ({ left: 8, right: 216, top: 498, bottom: 1332 }) },
    minuteAt: (y: number) => y,
    drawPreview: (range?: Range) => previewed.push(range),
    newTask: (range: Range) => created.push(range),
  });
  const axis = { createDiv: () => Object.assign(new MonthElement(), { remove() {} }) };
  const moves = timeline.moves = new MovePreview(timeline.host.settings.range, axis, (node: MonthElement, range: Range) => {
    if (!node.classes.has('ecn-move-copy')) previewed.push({ start: range.start, end: range.end });
    timeline.positionCard(node, range);
  });
  const cards = moves.addDay(day, plane, [entry, parallel, after]);
  for (const [element, block] of timeline.cardMap) cards.set(block.task, { element, block });
  const pointer = (clientY: number, overrides: Partial<Omit<PointerEvent, 'target'>> & { target?: typeof card | typeof grid } = {}) => ({
    target: card, pointerId: 1, isPrimary: true, button: 0, buttons: 1, clientX: 70, clientY,
    metaKey: false, ctrlKey: false, altKey: false, pointerType: 'mouse', preventDefault: () => {}, stopPropagation: () => {},
    ...overrides,
  });
  const dispatch = (type: string, clientY: number, overrides?: Parameters<typeof pointer>[1]) => {
    const { target, preventDefault, stopPropagation, ...state } = pointer(clientY, overrides);
    const event = Object.assign(new Event(type, { cancelable: true }), state);
    doc.dispatchEvent(event);
    return event;
  };
  return { timeline, entry, pointer, dispatch, writes, created, previewed, grid, gutter, card, second, third, copies, overlays, resizeTips, classes: card.classes, setHit: (node: typeof card | typeof grid | null) => hit = node,
    fireHold: () => [...timers.values()].forEach((body) => body()) };
}

test('holding a card edge or dragging from it prefills the actual boundary without editing the source', () => {
  const { timeline, pointer, entry, card, writes, created, fireHold } = fixture();
  entry.task = parseTask('- [ ] Target 🛫 2026-12-16 13:50 📅 2026-12-16 14:47', 0)!;
  entry.start = 830;
  entry.end = 887;

  card.dataset.boundary = 'start';
  timeline.startPointer(pointer(832));
  timeline.endPointer(pointer(832));
  assert.deepEqual(created, []);
  timeline.startPointer(pointer(832));
  fireHold();
  timeline.endPointer(pointer(832));
  assert.deepEqual(created, [{ start: 830, end: 845 }]);

  card.dataset.boundary = 'end';
  timeline.startPointer(pointer(884));
  timeline.movePointer(pointer(851));
  timeline.endPointer(pointer(851));
  assert.deepEqual(created.at(-1), { start: 855, end: 887 });
  assert.deepEqual(writes, []);
});

test('Alt after starting an edge drag switches to five-minute steps and updates the resize tip', () => {
  const { timeline, pointer, card, writes, resizeTips } = fixture();
  card.dataset.edge = 'end';
  timeline.startPointer(pointer(884));
  assert.equal(resizeTips[0].textContent, '');
  timeline.movePointer(pointer(893));
  assert.equal(resizeTips[0].textContent, '13:45–15:00');
  timeline.movePointer(pointer(893, { altKey: true }));
  assert.equal(resizeTips[0].textContent, '13:45–14:55');
  assert.equal(writes.length, 0);
  timeline.endPointer(pointer(893, { altKey: true }));
  assert.equal(writes[0].start.minute, 825);
  assert.equal(writes[0].end.minute, 895);
  assert.ok(resizeTips[0].removed);
});

test('stretching the right-hand task previews the saved column order and restores all lanes on Escape', () => {
  const { timeline, pointer, card, second, third, writes } = fixture();
  second.dataset.edge = 'end';
  second.time.textContent = '13:45–14:30';
  timeline.startPointer(pointer(869, { target: second }));
  timeline.movePointer(pointer(916));
  assert.equal(second.time.textContent, '13:45–15:15');
  assert.equal(second.properties.get('--ecn-left'), '0%');
  assert.equal(card.properties.get('--ecn-left'), '50%');
  assert.equal(third.properties.get('--ecn-left'), '50%');
  for (const el of [card, second, third]) assert.equal(el.properties.get('--ecn-width'), '50%');
  assert.equal(timeline.cardMap.get(second).task.end.minute, 870);
  assert.equal(second.classes.has('ecn-resizing'), true);
  timeline.movePointer(pointer(885));
  assert.equal(third.properties.get('--ecn-width'), '100%', 'touching endpoints do not overlap');
  assert.equal(second.properties.get('--ecn-left'), '50%');
  timeline.movePointer(pointer(916));
  timeline.cancelOnEscape({key:'Escape', preventDefault() {}, stopPropagation() {}});
  assert.equal(third.properties.get('--ecn-width'), '100%');
  assert.equal(second.properties.get('--ecn-left'), '50%');
  assert.equal(second.time.textContent, '13:45–14:30');
  assert.equal(second.classes.has('ecn-resizing'), false);
  timeline.endPointer(pointer(916));
  assert.deepEqual(writes, []);
});

test('resizing upwards into two tasks previews three columns, then shrinks back to two', () => {
  const { timeline, pointer, card, second, third, writes } = fixture();
  third.dataset.edge = 'start';
  timeline.startPointer(pointer(886, { target: third }));
  timeline.movePointer(pointer(840));
  for (const el of [card, second, third]) assert.equal(el.properties.get('--ecn-width'), 100 / 3 + '%');
  assert.equal(third.properties.get('--ecn-left'), 200 / 3 + '%');
  timeline.movePointer(pointer(870));
  assert.equal(third.properties.get('--ecn-left'), '50%');
  assert.equal(third.properties.get('--ecn-width'), '50%');
  assert.equal(writes.length, 0);
  timeline.endPointer(pointer(870));
  assert.equal(writes.length, 1);
  assert.equal(writes[0].start.minute, 870);
  assert.equal(writes[0].end.minute, 945);
});

test('a resize keeps the dragged geometry while saving and restores it if the write fails', async () => {
  const { timeline, pointer, entry, card, third, resizeTips } = fixture();
  card.dataset.edge = 'end';
  timeline.positionCard(card, entry);
  const original = card.properties.get('--ecn-bottom');
  let rejectWrite!: (reason: Error) => void;
  timeline.host.store.resize = () => new Promise<void>((_, reject) => { rejectWrite = reject; });

  timeline.startPointer(pointer(884));
  timeline.movePointer(pointer(910));
  const preview = card.properties.get('--ecn-bottom');
  assert.notEqual(preview, original);
  timeline.endPointer(pointer(910));
  assert.equal(card.properties.get('--ecn-bottom'), preview);
  assert.equal(third.properties.get('--ecn-width'), '50%');
  assert.ok(resizeTips[0].removed);

  timeline.startPointer(pointer(910));
  assert.equal(timeline.pointer, undefined);
  rejectWrite(new Error('Synthetic write failure'));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(card.properties.get('--ecn-bottom'), original);
  assert.equal(third.properties.get('--ecn-width'), '100%');
});

test('the menu move previews the snapped start, cancels with Escape and writes only on click', () => {
  const { timeline, entry, pointer, writes, created, previewed, grid } = fixture();
  const task = parseTask('- [ ] Target 🛫 2026-12-16 18:50 📅 2026-12-16 19:20', 0);
  assert.ok(task);
  const block = { ...entry, task, start: 1130, end: 1160 };
  const click = { button: 0, detail: 1, target: grid, clientY: 1144, preventDefault() {}, stopPropagation() {} };
  timeline.beginClickMove(block);
  timeline.movePointer(pointer(1144, { buttons: 0, target: grid }));
  assert.deepEqual(previewed.at(-1), { start: 1140, end: 1170 });
  timeline.cancelOnEscape({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  timeline.finishClickMove(click);
  assert.equal(writes.length, 0);
  assert.equal(previewed.at(-1), undefined);

  timeline.beginClickMove(block);
  timeline.finishClickMove(click);
  assert.deepEqual(writes.map(({ start, end }) => [start.minute, end.minute]), [[1140, 1170]]);
  assert.deepEqual(created, []);
});

test('a modified or double click does not place a task in menu move mode', () => {
  const { timeline, entry, pointer, writes, grid } = fixture();
  const click = { button: 0, detail: 1, target: grid, clientY: 950, preventDefault() {}, stopPropagation() {} };
  timeline.beginClickMove(entry);
  for (const modifier of [{ altKey: true }, { metaKey: true }, { ctrlKey: true }]) {
    timeline.startPointer(pointer(950, { target: grid, ...modifier }));
    timeline.finishClickMove({ ...click, ...modifier });
    timeline.finishClickMove(click);
    assert.equal(writes.length, 0);
  }
  timeline.startPointer(pointer(950, { target: grid }));
  timeline.finishClickMove({ ...click, detail: 2 });
  assert.equal(writes.length, 0);
  timeline.startPointer(pointer(950, { target: grid }));
  timeline.finishClickMove(click);
  assert.deepEqual(writes.map(({ start, end }) => [start.minute, end.minute]), [[945, 1005]]);
});

test('menu move preserves the task duration beyond the visible hours', () => {
  const { timeline, entry, pointer, writes, previewed, grid } = fixture();
  timeline.host.settings.range.end = 990;
  timeline.beginClickMove(entry);
  timeline.movePointer(pointer(950, { buttons: 0, target: grid }));
  assert.deepEqual(previewed.at(-1), { start: 945, end: 1005 });
  timeline.finishClickMove({ button: 0, detail: 1, target: grid, clientY: 950, preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(writes.map(({ start, end }) => [start.minute, end.minute]), [[945, 1005]]);
});

test('menu move anchors an overnight task to the selected day and keeps the entire interval', () => {
  const { timeline, entry, pointer, writes, previewed, grid } = fixture();
  const task = parseTask('- [ ] Target 🛫 2026-12-15 23:30 📅 2026-12-16 00:30', 0);
  assert.ok(task);
  const block = { ...entry, task, start: 0, end: 30 };
  timeline.host.settings.range.end = 1440;
  timeline.beginClickMove(block);
  timeline.movePointer(pointer(1425, { buttons: 0, target: grid }));
  assert.deepEqual(previewed.at(-1), { start: 1425, end: 1440 });
  timeline.finishClickMove({ button: 0, detail: 1, target: grid, clientY: 1425, preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(writes.map(({ start, end }) => [start, end]),
    [[{ date: '2026-12-16', minute: 1425 }, { date: '2026-12-17', minute: 45 }]]);
});

test('placing a task with one timestamp at its current slot gives it explicit start and due times', () => {
  const { timeline, entry, writes, grid } = fixture();
  const task = parseTask('- [ ] Target 📅 2026-12-16 13:45', 0);
  assert.ok(task);
  timeline.beginClickMove({ ...entry, task, start: 810, end: 825 });
  timeline.finishClickMove({ button: 0, detail: 1, target: grid, clientY: 810, preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(writes.map(({ start, end }) => [start.minute, end.minute]), [[810, 825]]);
});

test('releasing Alt without a drag preserves the card, and moving early never writes', () => {
  for (const moveEarly of [false, true]) {
    const { timeline, pointer, writes, created, fireHold } = fixture();
    timeline.startPointer(pointer(840, { altKey: true }));
    if (moveEarly) timeline.movePointer(pointer(875, { altKey: true }));
    fireHold();
    timeline.endPointer(pointer(moveEarly ? 875 : 840, { altKey: true }));
    assert.deepEqual(writes, []);
    assert.deepEqual(created, []);
  }
});

test('releasing Command or Ctrl finishes the last preview once and releasing before moving clears the press', () => {
  for (const [key, modifier] of [['Meta', 'metaKey'], ['Control', 'ctrlKey']] as const) {
    const { timeline, pointer, writes, created, card } = fixture();
    const held = { [modifier]: true };
    timeline.startPointer(pointer(840, held));
    timeline.releaseModifier({ key });
    timeline.endPointer(pointer(840));
    assert.equal(writes.length, 0);
    assert.ok(!card.classes.has('is-selected'));

    timeline.startPointer(pointer(840, held));
    timeline.movePointer(pointer(870, held));
    timeline.releaseModifier({ key });
    assert.equal(writes.length, 1);
    assert.deepEqual([writes[0].start.minute, writes[0].end.minute], [855, 915]);
    timeline.movePointer(pointer(915));
    timeline.endPointer(pointer(915));
    assert.equal(writes.length, 1);
    assert.deepEqual(created, []);
  }
});

test('Alt release cancels an incomplete hold but keeps an armed move available', () => {
  const { timeline, pointer, writes, created, fireHold, classes } = fixture();
  timeline.startPointer(pointer(840, { altKey: true }));
  timeline.releaseModifier({ key: 'Alt' });
  fireHold();
  assert.ok(!classes.has('is-move-source'));
  timeline.endPointer(pointer(860));
  assert.equal(writes.length, 0);

  timeline.startPointer(pointer(840, { altKey: true }));
  fireHold();
  timeline.releaseModifier({ key: 'Alt' });
  assert.ok(classes.has('is-move-source'));
  timeline.movePointer(pointer(870));
  timeline.endPointer(pointer(870));
  assert.deepEqual(writes.map(({ start, end }) => [start.minute, end.minute]), [[855, 915]]);
  assert.deepEqual(created, []);
});

test('moving a sidebar task into two parallel tasks previews three lanes through saving and rolls back on failure', async () => {
  const { timeline, pointer, card, second, third, copies, writes } = fixture();
  let reject!: () => void;
  timeline.host.store.update = () => new Promise((_, fail) => { reject = () => fail(new Error('Write failed')); });
  timeline.startPointer(pointer(900, { target: third, metaKey: true }));
  timeline.movePointer(pointer(840, { metaKey: true }));
  for (const el of [card, second]) assert.equal(el.properties.get('--ecn-width'), 100 / 3 + '%');
  assert.equal(copies[0].attrs['--ecn-width'], 100 / 3 + '%');
  assert.equal(copies[0].attrs['--ecn-left'], 100 / 3 + '%');
  assert.equal(writes.length, 0);
  timeline.endPointer(pointer(840, { metaKey: true }));
  assert.ok(third.classes.has('ecn-move-pending') && !copies[0].removed);
  reject();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(!third.classes.has('ecn-move-pending') && copies[0].removed);
  for (const el of [card, second]) assert.equal(el.properties.get('--ecn-width'), '50%');
});

test('dragging a task out of the grid clears the preview and discards the move', () => {
  const { timeline, pointer, writes, previewed, setHit } = fixture();
  timeline.startPointer(pointer(840, { metaKey: true }));
  timeline.movePointer(pointer(870, { metaKey: true }));
  assert.deepEqual(previewed.at(-1), { start: 855, end: 915 });
  setHit(null);
  timeline.movePointer(pointer(900, { metaKey: true }));
  assert.equal(previewed.at(-1), undefined);
  timeline.releaseModifier({ key: 'Meta' });
  timeline.endPointer(pointer(900));
  assert.deepEqual(writes, []);
});

test('Command and Ctrl in an empty slot leave the hover available without opening task creation', () => {
  const { timeline, pointer, dispatch, grid, created, previewed } = fixture();
  for (const modifier of [{ metaKey: true }, { ctrlKey: true }]) {
    timeline.startPointer(pointer(950, { target: grid, ...modifier }));
    assert.equal(timeline.pointer, undefined);
    timeline.showHoverSlot(pointer(973, { target: grid, ...modifier }));
    assert.deepEqual(previewed.at(-1), { start: 960, end: 975 });
    dispatch('pointerup', 973, { buttons: 0, ...modifier });
  }
  assert.deepEqual(created, []);
  let prevented = false;
  timeline.startPointer(pointer(973, { target: grid, preventDefault: () => { prevented = true; } }));
  assert.equal(prevented, true);
  dispatch('pointerup', 973, { buttons: 0 });
  assert.deepEqual(created, [{ start: 960, end: 975 }]);
});

test('an active modified drag handles its pointer events before the surrounding workspace', () => {
  for (const modifier of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }]) {
    const { timeline, pointer, dispatch, fireHold, writes } = fixture();
    let prevented = false;
    timeline.startPointer(pointer(840, { ...modifier, preventDefault: () => { prevented = true; } }));
    assert.equal(prevented, true);
    fireHold();
    const move = dispatch('pointermove', 870, modifier);
    const release = dispatch('pointerup', 870, { buttons: 0, ...modifier });
    assert.ok(move.defaultPrevented && move.cancelBubble);
    assert.ok(release.defaultPrevented && release.cancelBubble);
    assert.equal(writes.length, 1);
  }
});

test('Command and Control use only the last preview, including after a document-level mouse release', () => {
  for (const modifier of [{ metaKey: true }, { ctrlKey: true }]) {
    const { timeline, pointer, dispatch, grid, writes, previewed, setHit } = fixture();
    timeline.startPointer(pointer(840, modifier));
    dispatch('pointermove', 870, modifier);
    setHit(null);
    dispatch('pointermove', 900, modifier);
    assert.equal(previewed.at(-1), undefined);
    setHit(grid);
    dispatch('pointerup', 930, modifier);
    assert.equal(writes.length, 0);

    timeline.startPointer(pointer(840, modifier));
    dispatch('pointermove', 870, modifier);
    setHit(null);
    dispatch('pointermove', 900, modifier);
    setHit(grid);
    dispatch('pointermove', 915, modifier);
    assert.deepEqual(previewed.at(-1), { start: 900, end: 960 });
    setHit(null);
    dispatch('pointerup', 930, modifier);
    assert.deepEqual(writes.map(({ start, end }) => [start.minute, end.minute]), [[900, 960]]);
    const frames = previewed.length;
    dispatch('pointermove', 915, modifier);
    assert.equal(previewed.length, frames);
  }
});

test('releasing Command outside the grid restores a blank-slot hover on reentry without creating a task', () => {
  const { timeline, pointer, dispatch, grid, writes, created, previewed, setHit } = fixture();
  timeline.startPointer(pointer(840, { metaKey: true }));
  dispatch('pointermove', 870, { metaKey: true });
  setHit(null);
  dispatch('pointermove', 900, { metaKey: true });
  timeline.releaseModifier({ key: 'Meta' });
  setHit(grid);
  dispatch('pointermove', 907);
  assert.deepEqual(previewed.at(-1), { start: 900, end: 915 });
  dispatch('pointerup', 930, { buttons: 0 });
  assert.deepEqual(previewed.at(-1), { start: 900, end: 915 });
  assert.equal(writes.length, 0);
  assert.equal(created.length, 0);
});

test('a held Alt drag can cross the sidebar edge and uses the actual release position', () => {
  const { timeline, pointer, dispatch, grid, writes, previewed, fireHold, setHit } = fixture();
  timeline.startPointer(pointer(840, { altKey: true }));
  fireHold();
  dispatch('pointermove', 870, { altKey: true });
  assert.deepEqual(previewed.at(-1), { start: 855, end: 915 });
  setHit(null);
  dispatch('pointermove', 900);
  assert.equal(previewed.at(-1), undefined);
  setHit(grid);
  dispatch('pointerup', 930);
  assert.deepEqual(writes.map(({ start, end }) => [start.minute, end.minute]), [[915, 975]]);
});

test('short Alt clicks toggle cards and the first blank click only clears selection, even with Alt held', () => {
  for (const altKey of [false, true]) {
    const { timeline, pointer, created, writes, grid, card, second, third } = fixture();
    for (const target of [card, second, third, third]) {
      const click = pointer(840, { target, altKey: true });
      timeline.startPointer(click);
      timeline.endPointer(click);
    }
    assert.ok(card.classes.has('is-selected') && second.classes.has('is-selected'));
    assert.ok(!third.classes.has('is-selected'));
    const blank = pointer(960, { target: grid, altKey });
    timeline.startPointer(blank);
    timeline.endPointer(blank);
    assert.ok(!card.classes.has('is-selected') && !second.classes.has('is-selected'));
    assert.deepEqual(created, []);
    assert.deepEqual(writes, []);
    timeline.startPointer(pointer(960, { target: grid }));
    timeline.endPointer(pointer(960, { target: grid }));
    assert.deepEqual(created, [{ start: 960, end: 975 }]);
  }
});

test('Alt dragging from empty time previews intersecting cards and commits the same selection as Alt clicks', () => {
  const { timeline, pointer, grid, card, second, third, created, writes, overlays, previewed } = fixture();
  const start = pointer(810, { target: grid, clientX: 65, altKey: true });
  const drag = pointer(851, { target: second, clientX: 150, altKey: true });
  timeline.showHoverSlot(start);
  assert.equal(previewed.at(-1), undefined);
  timeline.startPointer(start);
  timeline.movePointer(drag);
  assert.equal(overlays.length, 1);
  assert.ok(card.classes.has('is-selected') && second.classes.has('is-selected'));
  assert.ok(!third.classes.has('is-selected'));
  timeline.movePointer({ ...drag, clientX: 110 });
  assert.ok(!second.classes.has('is-selected'));
  timeline.endPointer(drag);
  assert.ok(overlays[0].removed);
  assert.equal(timeline.selected.size, 2);
  const click = pointer(840, { target: second, altKey: true });
  timeline.startPointer(click);
  timeline.endPointer(click);
  assert.ok(card.classes.has('is-selected') && !second.classes.has('is-selected'));
  assert.deepEqual(created, []);
  assert.deepEqual(writes, []);
});

test('Alt dragging up from the right margin supports Escape and releasing Alt before the mouse', () => {
  const { timeline, pointer, grid, card, second, third, created, writes, overlays } = fixture();
  timeline.toggleSelection(timeline.cardMap.get(card));
  const start = pointer(960, { target: grid, clientX: 210, altKey: true });
  const drag = pointer(850, { target: second, clientX: 140, altKey: true });
  timeline.startPointer(start);
  timeline.movePointer(drag);
  assert.ok(!card.classes.has('is-selected') && second.classes.has('is-selected') && third.classes.has('is-selected'));
  timeline.cancelOnEscape({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  timeline.endPointer(drag);
  assert.ok(overlays[0].removed && card.classes.has('is-selected'));
  assert.ok(!second.classes.has('is-selected') && !third.classes.has('is-selected'));
  timeline.startPointer(start);
  timeline.movePointer(drag);
  timeline.releaseModifier({ key: 'Alt' });
  timeline.endPointer({ ...drag, altKey: false });
  assert.equal(timeline.selected.size, 2);
  assert.ok(!card.classes.has('is-selected') && second.classes.has('is-selected') && third.classes.has('is-selected'));
  assert.deepEqual(created, []);
  assert.deepEqual(writes, []);
});

test('dragging from empty time still creates a range with tasks selected', () => {
  const { timeline, pointer, created, grid, gutter } = fixture();
  timeline.startPointer(pointer(810, { target: gutter, clientX: 20 }));
  timeline.movePointer(pointer(910, { target: gutter, clientX: 180 }));
  timeline.endPointer(pointer(910, { target: gutter, clientX: 180 }));
  assert.equal(timeline.selected.size, 3);
  timeline.startPointer(pointer(960, { target: grid }));
  timeline.movePointer(pointer(990, { target: grid }));
  timeline.endPointer(pointer(990, { target: grid }));
  assert.deepEqual(created, [{ start: 960, end: 990 }]);
  timeline.startPointer(pointer(960, { target: grid }));
  timeline.endPointer(pointer(960, { target: grid }));
  assert.equal(timeline.selected.size, 0);
  assert.equal(created.length, 1);
});

function taskMenuFixture() {
  const context = fixture();
  const { timeline, card } = context;
  const win = Object.assign(new EventTarget(), { matchMedia: () => ({ matches: true }) });
  const body = new MonthElement();
  const doc = Object.assign(timeline.plane.doc, { defaultView: win, body });
  timeline.root.doc = doc;
  body.createDiv = options => Object.assign(body.createEl('div', options), {
    getBoundingClientRect: () => ({ height: 100, width: 120 }), remove() {},
  });
  timeline.app = { workspace: { getActiveFile: () => null } };
  const open = (target: typeof card, metaKey = false) => {
    timeline.taskMenu(timeline.cardMap.get(target), { button: 2, clientX: 80, clientY: 80, metaKey });
    return body.children.at(-1)!.children;
  };
  const labels = (groups: MonthElement[]) => groups.map(group => group.children.map(item =>
    item.findClass('ecn-task-menu-label')!.textContent));
  return { ...context, doc, open, labels };
}

test('week, month and timeline task menus keep Pomodoro and source actions without consulting the active note', () => {
  const { timeline, card, doc, labels } = taskMenuFixture();
  const entry = timeline.cardMap.get(card);
  const linked: Entry[] = [];
  const view = new ParallelView({}, { ...timeline.host, linkFocus: (item: Entry) => linked.push(item) });
  view.root = { doc };
  view.hover = { preview: {} };
  view.app = { workspace: { getActiveFile: () => assert.fail('the main calendar has no document link action') } };
  for (const mode of ['week', 'month', 'timeline']) {
    view.mode = mode;
    view.taskMenu(entry, { button: 2, clientX: 80, clientY: 80 });
    const groups = doc.body.children.at(-1)!.children;
    assert.deepEqual(labels(groups), [
      ['Complete task', 'Delete task', 'Edit task'],
      ['Link to Pomodoro', 'Open source document'],
    ], mode);
    groups[1].children[0].dispatchEvent(new Event('click'));
  }
  assert.deepEqual(linked, [entry, entry, entry]);
});

test('the last action in both single-task menus opens the source even without an active document', () => {
  const { timeline, card, third, open, labels, writes } = taskMenuFixture();
  const opened: Entry[] = [];
  timeline.host.store.open = async (entry: Entry) => { opened.push(entry); };
  for (const target of [card, third]) {
    const groups = open(target, target === third);
    const items = labels(groups).flat();
    assert.equal(items.at(-1), 'Open source document');
    assert.equal(items.indexOf('Open source document'), items.length - 1);
    groups.at(-1)!.children.at(-1)!.dispatchEvent(new Event('click'));
  }
  assert.deepEqual(opened, [timeline.cardMap.get(card), timeline.cardMap.get(third)]);
  assert.deepEqual(writes, []);
});

test('only a selected card offers two groups of batch actions, with the same targets for either card', async () => {
  const { timeline, pointer, card, second, third, grid, doc, open, labels } = taskMenuFixture();
  const calls: unknown[] = [];
  timeline.host.store.statusTogether = async (entries: { task: { title: string } }[], status: string) => {
    calls.push([status, entries.map(entry => entry.task.title)]);
    return entries.length;
  };
  for (const target of [card, second]) {
    timeline.toggleSelection(timeline.cardMap.get(target));
  }
  const single = open(third);
  assert.deepEqual(labels(single), [['Complete task', 'Delete task', 'Edit task'], ['Link current document', 'Link to Pomodoro', 'Open source document']]);
  assert.equal((single[1].children[0] as MonthElement & {disabled: boolean}).disabled, true);
  let linked: unknown;
  timeline.host.linkFocus = (entry: unknown) => { linked = entry; };
  single[1].children[1].dispatchEvent(new Event('click'));
  assert.equal(linked, timeline.cardMap.get(third));
  const expected = [['Complete task', 'Undo completion'], ['Delete task']];
  assert.deepEqual(labels(open(card)), expected);
  const groups = open(second);
  assert.deepEqual(labels(groups), expected);
  groups[0].children[0].dispatchEvent(new Event('click'));
  await Promise.resolve();
  assert.deepEqual(calls, [['x', ['Target', 'Sibling']]]);
  assert.equal(timeline.selected.size, 0);
  timeline.toggleSelection(timeline.cardMap.get(card));
  timeline.toggleSelection(timeline.cardMap.get(second));
  open(card);
  const { target, preventDefault, stopPropagation, ...state } = pointer(960, { target: grid });
  const blank = Object.assign(new Event('pointerdown'), state);
  Object.defineProperty(blank, 'target', { value: target });
  doc.dispatchEvent(blank);
  timeline.startPointer(blank);
  assert.equal(timeline.pointer, undefined);
  assert.equal(timeline.selected.size, 0);
});

function deletionDialogs(context: TestContext) {
  const dialogs: MonthElement[] = [];
  const original = DeleteDialog.prototype.open;
  DeleteDialog.prototype.open = function () {
    const root = new MonthElement();
    this.contentEl = root;
    this.setTitle = (title: string) => { root.textContent = title; };
    this.close = () => { root.isConnected = false; this.onClose(); };
    this.onOpen();
    dialogs.push(root);
  };
  context.after(() => { DeleteDialog.prototype.open = original; });
  return dialogs;
}

test('only a successful, explicitly checked deletion disables confirmation and the setting restores it', async context => {
  const dialogs = deletionDialogs(context);
  const task = parseTask('- [ ] Test', 0)!;
  const actions: string[] = [];
  const host = {
    settings: { confirmTaskDeletion: undefined as boolean | undefined },
    async setConfirmTaskDeletion(value: boolean) {
      actions.push('save ' + value);
      host.settings.confirmTaskDeletion = value;
    },
  };
  const open = (remove = async () => { actions.push('delete'); return true; }) =>
    DeleteDialog.single({}, host, task, remove);
  const button = () => dialogs.at(-1)!.findClass('mod-warning')!;
  const check = () => dialogs.at(-1)!.findClass('ecn-delete-skip')!.children[0] as MonthElement & { checked: boolean };
  const click = (target: MonthElement) => target.dispatchEvent(new Event('click'));
  open();
  check().checked = true;
  click(dialogs[0].findClass('ecn-delete-footer')!.children[1]);
  assert.equal(dialogs[0].isConnected, false);
  assert.deepEqual(actions, []);
  open();
  assert.ok(!check().checked);
  click(button());
  await Promise.resolve();
  assert.deepEqual(actions, ['delete']);
  for (const failed of [async () => false, async () => { throw Error('write failed'); }]) {
    open(failed);
    check().checked = true;
    click(button());
    await Promise.resolve();
    assert.ok(dialogs.at(-1)!.isConnected);
    assert.deepEqual(actions, ['delete']);
  }
  open();
  check().checked = true;
  click(button());
  assert.deepEqual(actions, ['delete', 'delete']);
  await Promise.resolve();
  assert.deepEqual(actions, ['delete', 'delete', 'save false']);
  open();
  assert.equal(dialogs.length, 5);
  assert.equal(actions.at(-1), 'delete');
  await host.setConfirmTaskDeletion(true);
  open();
  assert.equal(dialogs.length, 6);
  assert.ok(!check().checked);
});

test('all Markdown parents, legacy allocations and batch actions require confirmation even when disabled', async context => {
  const dialogs = deletionDialogs(context);
  let writes = 0;
  const host = { settings: { confirmTaskDeletion: false }, setConfirmTaskDeletion: async () => { writes++; } };
  const remove = async () => { writes++; };
  for (const status of [' ', 'x', '-']) {
    const [task] = parseTasks('- [ ] Parent %%ecn-tree%%\n  - [' + status + '] Child');
    assert.equal(task.children?.length, 1);
    DeleteDialog.single({}, host, task, remove);
    assert.equal(dialogs.at(-1)?.textContent, 'Delete main task?');
  }
  const task = parseTask('- [ ] Legacy %%ecn-slot 2026-12-22 13:00-14:00 done%%', 0)!;
  DeleteDialog.single({}, host, task, remove);
  DeleteDialog.single({}, host, task, remove, { fromSlot: true });
  DeleteDialog.single({}, host, parseTask('- [ ] Untitled', 0), remove, { draftChildren: true });
  for (const scope of ['task', 'main', 'mixed', 'blocks']) {
    DeleteDialog.batch({}, ['One', 'Two'], remove, scope);
  }
  assert.equal(dialogs.length, 10);
  assert.ok(dialogs.every(dialog => !dialog.findClass('ecn-delete-skip')));
  assert.equal(writes, 0);
  dialogs[0].findClass('mod-warning')!.dispatchEvent(new Event('click'));
  await Promise.resolve();
  assert.equal(writes, 1);
});

test('batch cancellation is available only for time blocks and preserves their parents', async context => {
  const dialogs = deletionDialogs(context);
  const { timeline, card, second } = fixture();
  const entries = [card, second].map(el => timeline.cardMap.get(el));
  const labels = () => timeline.selectionMenu(entries)[1].map((action: { title: string }) => action.title);
  entries[0].slot = { date: timeline.day, start: 540, end: 600 };
  assert.deepEqual(labels(), ['Delete task']);
  entries[1].slot = { date: timeline.day, start: 600, end: 660, done: true };
  assert.deepEqual(labels(), ['Cancel subtask', 'Delete main task']);
  let result: unknown;
  timeline.host.store.deleteTogether = async (targets: unknown[], scope: string) => { result = [targets, scope]; };
  timeline.selectionMenu(entries)[1][0].run();
  assert.equal(result, undefined);
  assert.equal(dialogs.length, 1);
  dialogs[0].findClass('mod-warning')!.dispatchEvent(new Event('click'));
  await Promise.resolve();
  assert.deepEqual(result, [entries, 'selected']);
});

test('Command clicks toggle individual cards and dragging a selected card moves the set', async () => {
  const { timeline, pointer, writes, created, card, second, third, copies } = fixture();
  const select = (target: typeof card, y: number) => {
    timeline.startPointer(pointer(y, { target, metaKey: true }));
    timeline.endPointer(pointer(y, { target, metaKey: true }));
  };
  select(card, 840);
  select(second, 840);
  select(third, 900);
  select(second, 840);
  assert.ok(card.classes.has('is-selected'));
  assert.ok(third.classes.has('is-selected'));
  assert.ok(!second.classes.has('is-selected'));
  assert.equal(writes.length, 0);

  timeline.clicks.set(card, { mode: 'command', timer: 1 });
  timeline.clicks.set(third, { mode: 'command', timer: 2 });
  timeline.clicks.set(second, { mode: 'plain', timer: 3 });
  timeline.startPointer(pointer(900, { target: third, metaKey: true }));
  timeline.movePointer(pointer(948, { target: third, metaKey: true }));
  assert.deepEqual([...timeline.clicks.keys()], [second]);
  assert.deepEqual(copies.map(copy => copy.time.textContent), ['14:30–15:30', '15:30–16:30']);
  timeline.endPointer(pointer(948, { target: third, metaKey: true }));
  assert.deepEqual(writes.map(({ start, end }) => [start.minute, end.minute]), [[870, 930], [930, 990]]);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(copies.every(({ removed }) => removed));
  assert.deepEqual(created, []);
});

test('the left gutter selects intersecting cards and a plain drag moves all selected cards', () => {
  const { timeline, pointer, writes, created, gutter, card, second, third, overlays } = fixture();
  timeline.startPointer(pointer(810, { target: gutter, clientX: 20 }));
  timeline.movePointer(pointer(910, { target: gutter, clientX: 180 }));
  timeline.endPointer(pointer(910, { target: gutter, clientX: 180 }));
  assert.ok(overlays[0].removed);
  assert.ok([card, second, third].every(({ classes }) => classes.has('is-selected')));
  assert.deepEqual(created, []);

  timeline.startPointer(pointer(840));
  timeline.movePointer(pointer(875));
  timeline.endPointer(pointer(875));
  assert.deepEqual(created, []);
  assert.ok(card.classes.has('is-selected'));
  assert.deepEqual(writes.map(({ start, end }) => [start.minute, end.minute]), [[855, 915], [855, 900], [915, 975]]);
});

test('selected tasks drag immediately with or without Alt, keeping gaps through modifier release and drop', async () => {
  for (const release of ['before press', 'before drag', 'during drag', 'after drop']) {
    const { timeline, pointer, writes, created, card, second, third, copies } = fixture();
    for (const target of [second, third]) {
      const click = pointer(target === second ? 850 : 890, { target, altKey: true });
      timeline.startPointer(click);
      timeline.endPointer(click);
    }
    timeline.startPointer(pointer(900, { target: third, altKey: release !== 'before press' }));
    if (release === 'before drag') timeline.releaseModifier({ key: 'Alt' });
    timeline.movePointer(pointer(932, { altKey: release === 'during drag' || release === 'after drop' }));
    assert.deepEqual(copies.map(copy => copy.time.textContent), ['14:15–15:00', '15:15–16:15']);
    assert.ok(!card.classes.has('is-move-source') && second.classes.has('is-move-source') && third.classes.has('is-move-source'));
    if (release === 'during drag') timeline.releaseModifier({ key: 'Alt' });
    assert.equal(writes.length, 0);
    timeline.endPointer(pointer(945, { altKey: release === 'after drop' }));
    assert.deepEqual(writes.map(({ title, start, end }) => [title, start.minute, end.minute]),
      [['Sibling', 870, 915], ['Next', 930, 990]]);
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(copies.every(overlay => overlay.removed));
    assert.deepEqual(created, []);
  }
});

test('direct selection dragging clamps as a group and discards a drop outside or after Escape', async () => {
  for (const action of ['drop', 'outside', 'escape']) {
    const { timeline, pointer, writes, created, card, third, copies, setHit } = fixture();
    for (const target of [card, third]) timeline.toggleSelection(timeline.cardMap.get(target));
    timeline.startPointer(pointer(840));
    timeline.movePointer(pointer(1300));
    assert.deepEqual(copies.map(copy => copy.time.textContent), ['20:00–21:00', '21:00–22:00']);
    if (action === 'outside') setHit(null);
    if (action === 'escape') timeline.cancelOnEscape({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
    timeline.endPointer(pointer(1300));
    assert.deepEqual(writes.map(({ start, end }) => [start.minute, end.minute]),
      action === 'drop' ? [[1200, 1260], [1260, 1320]] : []);
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(copies.every(overlay => overlay.removed));
    assert.ok(card.classes.has('is-selected') && third.classes.has('is-selected'));
    assert.deepEqual(created, []);
  }
});

test('selection keeps the empty slot preview, with hold to create and short click to clear', () => {
  const { timeline, pointer, grid, card, second, third, previewed, fireHold, created, writes, setHit } = fixture();
  for (const target of [card, third]) timeline.toggleSelection(timeline.cardMap.get(target));
  const empty = pointer(971, { target: grid });
  timeline.showHoverSlot(empty);
  assert.deepEqual(previewed.at(-1), { start: 960, end: 975 });
  setHit(card);
  timeline.showHoverSlot(pointer(840));
  assert.equal(previewed.at(-1), undefined);
  setHit(grid);
  timeline.startPointer(empty);
  assert.deepEqual(previewed.at(-1), { start: 960, end: 975 });
  fireHold();
  timeline.endPointer(empty);
  assert.deepEqual(created, [{ start: 960, end: 975 }]);
  timeline.startPointer(pointer(840, { target: second }));
  timeline.movePointer(pointer(875, { target: second }));
  timeline.endPointer(pointer(875, { target: second }));
  assert.deepEqual(created[1], { start: 840, end: 870 });
  timeline.startPointer(empty);
  timeline.endPointer(empty);
  assert.equal(timeline.selected.size, 0);
  assert.equal(created.length, 2);
  assert.deepEqual(writes, []);
});

test('Alt hold arms the real view and the movement writes adjusted stamps', () => {
  const { timeline, pointer, writes, classes, fireHold } = fixture();
  timeline.startPointer(pointer(840, { altKey: true }));
  fireHold();
  assert.ok(classes.has('is-move-source'));
  timeline.movePointer(pointer(883, { altKey: true }));
  timeline.endPointer(pointer(883, { altKey: true }));
  assert.deepEqual(writes.map(({ start, end }) => [start.minute, end.minute]), [[870, 930]]);
  assert.equal(classes.has('is-move-source'), false);
});

test('Alt drop uses the release position while Command follows the last preview', () => {
  for (const [modifier, expected] of [[{ altKey: true }, 900], [{ metaKey: true }, 870]] as const) {
    const { timeline, pointer, writes, previewed, fireHold } = fixture();
    timeline.startPointer(pointer(840, modifier));
    fireHold();
    timeline.movePointer(pointer(890, modifier));
    assert.deepEqual(previewed.at(-1), { start: 870, end: 930 });
    timeline.endPointer(pointer(912, modifier));
    assert.deepEqual(writes.map(({ start, end }) => [start.minute, end.minute]), [[expected, expected + 60]]);
  }
});

test('Command or Ctrl drag moves, plain hold creates, and edge drag only resizes', () => {
  for (const modifier of ['metaKey', 'ctrlKey'] as const) {
    const { timeline, pointer, writes, created } = fixture();
    timeline.startPointer(pointer(840, { [modifier]: true }));
    timeline.movePointer(pointer(872, { [modifier]: true }));
    timeline.endPointer(pointer(872, { [modifier]: true }));
    assert.deepEqual(writes.map(({ start, end }) => [start.minute, end.minute]), [[855, 915]]);
    assert.deepEqual(created, []);
  }
  const { timeline, pointer, writes, created, fireHold, card } = fixture();
  timeline.startPointer(pointer(853));
  fireHold();
  timeline.endPointer(pointer(853));
  assert.deepEqual(created, [{ start: 840, end: 855 }]);
  card.dataset.edge = 'end';
  timeline.startPointer(pointer(883));
  timeline.movePointer(pointer(915));
  assert.equal(card.properties.get('--ecn-bottom'), '50%');
  timeline.endPointer(pointer(915));
  assert.deepEqual(writes.map(({ start, end }) => [start.minute, end.minute]), [[825, 915]]);
});


test('moving from the open grid onto a card or outside clears the previous preview', () => {
  const { timeline, pointer, previewed, grid, card, setHit } = fixture();
  setHit(grid);
  timeline.showHoverSlot(pointer(879, { buttons: 0 }));
  setHit(card);
  timeline.showHoverSlot(pointer(846, { buttons: 0 }));
  setHit(grid);
  timeline.showHoverSlot(pointer(881, { buttons: 0 }));
  setHit(null);
  timeline.showHoverSlot(pointer(883, { buttons: 0 }));
  assert.deepEqual(previewed, [{ start: 870, end: 885 }, undefined, { start: 870, end: 885 }, undefined]);
});

test('a fractional pointer drift across either boundary preserves the on-screen slot on a downward drag', () => {
  for (const at of [794.8, 810.4]) {
    const { timeline, pointer, created, grid, previewed } = fixture();
    const range = { start: 795, end: 810 };
    timeline.hoveredSlot = { range, scrollTop: 0 };
    timeline.startPointer(pointer(at, { target: grid }));
    assert.deepEqual(previewed.at(-1), range);
    timeline.movePointer(pointer(850, { target: grid }));
    assert.deepEqual(previewed.at(-1), { start: 795, end: 855 });
    timeline.endPointer(pointer(852, { target: grid }));
    assert.deepEqual(created, [{ start: 795, end: 855 }]);
  }
});

test('dragging down after a card hold extends the shown quarter hour instead of rounding away its start', () => {
  const { timeline, pointer, fireHold, previewed, created, writes } = fixture();
  timeline.startPointer(pointer(836));
  fireHold();
  assert.deepEqual(previewed.at(-1), { start: 825, end: 840 });
  timeline.movePointer(pointer(868));
  assert.deepEqual(previewed.at(-1), { start: 825, end: 870 });
  timeline.endPointer(pointer(868));
  assert.deepEqual(created, [{ start: 825, end: 870 }]);
  assert.deepEqual(writes, []);
});

test('pressing at a slot boundary keeps the already displayed hover range as the drag anchor', () => {
  const { timeline, pointer, created, grid, previewed } = fixture();
  const range = { start: 1125, end: 1140 };
  Object.assign(timeline, { hoveredSlot: { range, scrollTop: 0 } });
  timeline.startPointer(pointer(1140, { target: grid }));
  assert.deepEqual(previewed.at(-1), range);
  timeline.movePointer(pointer(1158, { target: grid }));
  assert.deepEqual(previewed.at(-1), { start: 1125, end: 1155 });
  timeline.endPointer(pointer(1158, { target: grid }));
  assert.deepEqual(created, [{ start: 1125, end: 1155 }]);
});

test('a press after scrolling starts from the time under the pointer even if the old hover is visible', () => {
  const { timeline, pointer, created, grid, previewed } = fixture();
  Object.assign(timeline, { hoveredSlot: { range: { start: 675, end: 690 }, scrollTop: 0 } });
  timeline.scroller.scrollTop = 22;
  timeline.startPointer(pointer(711, { target: grid }));
  assert.deepEqual(previewed.at(-1), { start: 705, end: 720 });
  timeline.endPointer(pointer(711, { target: grid }));
  assert.deepEqual(created, [{ start: 705, end: 720 }]);
});

test('a press after layout changes uses the new slot while a drag already started keeps its anchor', () => {
  const pointerY = 1135;
  for (const wasPressed of [false, true]) {
    const { timeline, pointer, created, grid, previewed } = fixture();
    const original = { start: 1125, end: 1140 };
    timeline.hoveredSlot = { range: original, scrollTop: 0 };
    if (wasPressed) timeline.startPointer(pointer(pointerY, { target: grid }));

    timeline.minuteAt = (clientY: number) => clientY + 54;
    if (!wasPressed) {
      timeline.startPointer(pointer(pointerY, { target: grid }));
      assert.deepEqual(previewed.at(-1), { start: 1185, end: 1200 });
    }
    timeline.movePointer(pointer(1163, { target: grid }));
    timeline.endPointer(pointer(1163, { target: grid }));
    assert.deepEqual(created, [{ start: wasPressed ? 1125 : 1185, end: 1215 }]);
  }
});

test('drag creation extends the hovered slot without moving its start to the next quarter-hour', () => {
  for (const at of [1130, 1135]) {
    const { timeline, pointer, previewed, created, grid } = fixture();
    const slot = { start: 1125, end: 1140 };
    const extended = { start: 1125, end: 1155 };
    timeline.showHoverSlot(pointer(at, { buttons: 0, target: grid }));
    assert.deepEqual(previewed.at(-1), slot);
    timeline.startPointer(pointer(at, { target: grid }));
    assert.deepEqual(previewed.at(-1), slot);
    timeline.movePointer(pointer(1140, { target: grid }));
    assert.deepEqual(previewed.at(-1), slot);
    timeline.movePointer(pointer(1155, { target: grid }));
    assert.deepEqual(previewed.at(-1), extended);
    timeline.endPointer(pointer(1155, { target: grid }));
    assert.deepEqual(created, [extended]);
  }
});

test('Escape removes the drag preview and discards the gesture through pointer release', () => {
  for (const modifier of [{}, { metaKey: true }]) {
    const { timeline, pointer, created, previewed, writes } = fixture();
    timeline.startPointer(pointer(850, modifier));
    timeline.movePointer(pointer(881, modifier));
    assert.ok(previewed.at(-1));

    let prevented = false;
    timeline.cancelOnEscape({
      key: 'Escape', defaultPrevented: false, preventDefault: () => { prevented = true; }, stopPropagation() {},
    });
    assert.ok(prevented);
    assert.equal(previewed.at(-1), undefined);
    timeline.movePointer(pointer(918, modifier));
    assert.equal(previewed.at(-1), undefined);
    timeline.endPointer(pointer(918, modifier));
    assert.equal(writes.length + created.length, 0);
  }
});

test('slot writes stay on the same line and only the parent creates a fresh repetition', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 17, 0, 1) });
  const days = ['2026-12-16', '2026-12-17', '2026-12-18'];
  const initial = '- [ ] Plan 🔁 every week 🛫 2026-12-16 📅 2026-12-18' +
    days.map(day => ' %%ecn-slot ' + day + ' 09:00-09:30%%').join('') + ' ^ref\n';
  const note = { path: 'Plan.md', extension: 'md', text: initial };
  const store = new TaskStore({ vault: {
    getMarkdownFiles: () => [note],
    getFileByPath: () => note,
    cachedRead: async () => note.text,
    read: async () => note.text,
    async process(file: typeof note, change: (text: string) => string) { file.text = change(file.text); },
  } }, () => {});
  await store.load();
  const parent = () => store.entries()[0];
  const child = (day: string) => dayEntry(parent(), day);
  const states = () => days.map(day => entryDone(child(day)));
  await store.status(child(days[1]), 'x');
  assert.equal(note.text, initial.replace('12-17 09:00-09:30%%', '12-17 09:00-09:30 done%%'));
  assert.deepEqual(states(), [false, true, false]);
  await store.statusTogether([child(days[0])], 'x');
  await store.status(child(days[2]), 'x');
  assert.equal(entryDone(parent()), false);
  assert.equal(store.entries().length, 1);
  await store.status(child(days[0]), ' ');
  await store.status(parent(), 'x');
  assert.deepEqual(states(), [true, true, true]);
  assert.equal(store.entries().length, 2);
  assert.match(note.text, /✅ 2026-12-17/);
  const next = dayEntry(store.entries()[1], '2026-12-24');
  assert.ok(next.slot);
  assert.equal(entryDone(next), false);
  await store.status(parent(), ' ');
  assert.equal(entryDone(parent()), false);
  assert.deepEqual(states(), [true, false, false]);
});

test('removing one child or a mixed selection keeps sibling slots until explicit main task deletion', async () => {
  const parent = '- [ ] Plan 🛫 2026-12-16 📅 2026-12-18';
  const first = ' %%ecn-slot 2026-12-16 09:00-09:30%%';
  const second = ' %%ecn-slot 2026-12-17 10:00-10:30 done%%';
  const last = ' %%ecn-slot 2026-12-18 11:00-11:30%%';
  const note = { path: 'Plan.md', extension: 'md', text: parent + first + second + last + ' ^ref\n- [ ] Standalone\nKeep\n' };
  const store = new TaskStore({ vault: {
    getMarkdownFiles: () => [note], getFileByPath: () => note,
    cachedRead: async () => note.text, read: async () => note.text,
    async process(file: typeof note, change: (text: string) => string) { file.text = change(file.text); },
  } }, () => {});
  await store.load();
  const child = (day: string) => dayEntry(store.entries()[0], day);
  await store.placeAllDay(child('2026-12-16'), '2026-12-16', null);
  assert.equal(note.text, parent + second + last + ' ^ref\n- [ ] Standalone\nKeep\n');
  await store.deleteTogether([child('2026-12-17'), store.entries()[1]], 'selected');
  assert.equal(note.text, parent + last + ' ^ref\nKeep\n');
  await store.deleteTogether([child('2026-12-18')], 'main');
  assert.equal(note.text, 'Keep\n');
});

test('batch status changes handle mixed states, recurrence and multiline tasks in one write per note', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 17, 14, 3) });
  const series = '- [ ] Plan 🔁 every day 🛫 2026-12-16 13:00 📅 2026-12-16 14:00';
  const done = '- [X] Done ✅ 2026-12-01';
  const other = '- [!] Review  \r\n      details';
  const first = { path: 'A.md', extension: 'md', text: [series, done, other].join('\r\n') };
  const second = { path: 'B.md', extension: 'md', text: '- [ ] Same\n- [ ] Same\nKeep this line\n' };
  const files = [first, second];
  const writes: string[] = [];
  const store = new TaskStore({ vault: {
    getMarkdownFiles: () => files,
    getFileByPath: (path: string) => files.find(file => file.path === path),
    read: async (file: typeof first) => file.text,
    cachedRead: async (file: typeof first) => file.text,
    async process(file: typeof first, change: (text: string) => string) {
      writes.push(file.path);
      file.text = change(file.text);
    },
  } }, () => {});
  await store.load();
  const entries = () => store.entries().filter(({ path }: { path: string }) => path === first.path);
  assert.equal(await store.statusTogether(entries(), 'x'), 2);
  const checked = series.replace('[ ]', '[x]') + ' ✅ 2026-12-17';
  const following = series.replaceAll('12-16', '12-17');
  assert.equal(first.text, [checked, following, done, '- [x] Review ✅ 2026-12-17  ', '      details'].join('\r\n'));
  assert.equal(await store.statusTogether(entries(), ' '), 3);
  assert.equal(first.text, [series, following, '- [ ] Done', other.replace('[!]', '[ ]')].join('\r\n'));
  assert.equal(await store.statusTogether(entries(), ' '), 0);
  assert.equal(await store.statusTogether([entries()[0]], 'x'), 1);
  assert.equal(await store.statusTogether(entries(), '-'), 3);
  assert.equal(first.text, [checked, following.replace('[ ]', '[-]') + ' ❌ 2026-12-17',
    '- [-] Done ❌ 2026-12-17', '- [-] Review ❌ 2026-12-17  ', '      details'].join('\r\n'));
  assert.deepEqual(writes, ['A.md', 'A.md', 'A.md', 'A.md']);
  writes.length = 0;
  const all = store.entries();
  await assert.rejects(store.deleteTogether([all[0], all[0]]), /same task line/);
  assert.deepEqual(writes, []);
  await store.deleteTogether([all[3], all[0], all[4], all[5]]);
  assert.deepEqual(writes, ['A.md', 'B.md']);
  assert.equal(first.text, [following.replace('[ ]', '[-]') + ' ❌ 2026-12-17', '- [-] Done ❌ 2026-12-17', ''].join('\r\n'));
  assert.equal(second.text, 'Keep this line\n');
});

test('rescheduling resolves all task lines before writing and rolls back if a later note fails', async () => {
  const day = '2026-12-16';
  const source = (start: string, end: string) => `- [ ] Plan 🛫 ${day} ${start} 📅 ${day} ${end}`;
  const first = { path: 'First.md', extension: 'md', text: `${source('13:00', '14:00')}\r\n${source('14:00', '15:00')}` };
  const second = { path: 'Second.md', extension: 'md', text: source('15:00', '16:00') };
  const original = [first.text, second.text];
  let fail = true;
  let firstWrites = 0;
  let refreshes = 0;
  const store = new TaskStore({ vault: {
    getFileByPath: (path: string) => [first, second].find((file) => file.path === path),
    read: async (file: typeof first) => file.text,
    cachedRead: async (file: typeof first) => file.text,
    async process(file: typeof first, change: (text: string) => string) {
      if (file === second && fail) throw new Error('Cannot save second note');
      if (file === first) firstWrites++;
      file.text = change(file.text);
      await store.refresh(file);
      return file.text;
    },
  } }, () => { refreshes++; });
  const updates = [first, second].flatMap((file) => file.text.split(/\r?\n/).map((raw, line) => {
    const task = parseTask(raw, line)!;
    const draft = { title: task.title, status: task.status,
      start: { date: day, minute: task.start!.minute! + 60 }, end: { date: day, minute: task.end!.minute! + 60 } };
    return { entry: { path: file.path, task }, draft };
  }));

  await assert.rejects(store.moveTogether(updates), /Cannot save second note/);
  assert.deepEqual([first.text, second.text], original);
  assert.equal(store.history.undo, undefined);
  assert.equal(firstWrites, 2);

  fail = false;
  await store.moveTogether(updates);
  assert.equal(first.text, `${source('14:00', '15:00')}\r\n${source('15:00', '16:00')}`);
  assert.equal(second.text, source('16:00', '17:00'));
  assert.equal(firstWrites, 3);
  assert.equal(refreshes, 2);
  const moved = [first.text, second.text];
  fail = true;
  await assert.rejects(store.replaySchedule(false), /Cannot save second note/);
  assert.deepEqual([first.text, second.text], moved);
  assert.equal(store.history.redo, undefined);
  fail = false;
  await store.replaySchedule(false);
  assert.deepEqual([first.text, second.text], original);
  assert.equal(store.history.undo, undefined);
  await store.replaySchedule(true);
  assert.deepEqual([first.text, second.text], moved);
  assert.equal(refreshes, 5);
  second.text += ' edited';
  await assert.rejects(store.replaySchedule(false));
  assert.equal(first.text, moved[0]);
  assert.equal(second.text, moved[1] + ' edited');
});

function historyStore(text: string) {
  const note = { path: 'test.md', extension: 'md', text };
  const settings = { allDayOrder: {} as Record<string,string[]> };
  const store = new TaskStore({ vault: {
    getFileByPath: () => note, cachedRead: async () => note.text, read: async () => note.text,
    async process(_file: unknown, edit: (s: string) => string) { note.text = edit(note.text); },
  } }, () => {}, () => settings, async (date: string, keys: string[]) => { settings.allDayOrder[date] = keys; });
  const entry = (i = 0) => ({ path:note.path, task:parseTasks(note.text)[i] });
  return {store, note, entry, settings};
}

test('sidebar moves, resizes, date-only conversion and drawer scheduling share a linear history', async () => {
  const day = '2026-12-22';
  const initial = '- [ ] Review 🛫 2026-12-22 09:00 📅 2026-12-22 10:00  \r\n      details\r\n\r\nAfter';
  const {store, note, entry} = historyStore(initial);
  const draft = { title:'Review', status:' ', ...timedSchedule(day, {start:600,end:660}) };
  const drop = store.update(entry(), draft, true);
  const undo = store.replaySchedule(false);
  await Promise.all([drop, undo]);
  assert.equal(note.text, initial);
  await store.replaySchedule(true);
  const moved = note.text;
  await store.resize(entry(),'end',{date:day,minute:720});
  const resized = note.text;
  await store.arrangeTask(entry(), scheduleEdit(dateSpan(day,'2026-12-24')));
  assert.equal(entry().task.start?.minute, null);
  note.text = 'Intro\n' + note.text.replace('After','After!');
  for (const step of [resized, moved, initial]) {
    await store.replaySchedule(false);
    assert.equal(note.text, 'Intro\n' + step.replace('After','After!'));
  }
  assert.equal(store.history.undo, undefined);
  await store.replaySchedule(true);
  const previous = store.history.undo;
  await store.arrangeTask(entry(), scheduleEdit(timedSchedule(day,{start:600,end:660})));
  assert.equal(store.history.undo, previous);
  assert.ok(store.history.redo);
  await store.arrangeTask(entry(), scheduleEdit(dateSpan(day,day)), true);
  assert.equal(store.history.redo, undefined);
  assert.ok(store.history.rank(entry()) > 0);
});

test('moving between week time and all-day targets keeps previews temporary and commits only the final hit', async () => {
  const {view} = parallelSelectionView();
  const initial = '- [ ] Project 🛫 2026-12-22 📅 2026-12-23';
  const {store,note,entry} = historyStore(initial);
  const source = entry(), day = '2026-12-24', range = {start:615,end:645};
  const events: string[] = [];
  const writes: Promise<void>[] = [];
  view.host.store = store;
  Object.assign(view, {
    scroll: {moving:false}, hideHover() {},
    allocationCard: () => ({ entry:source, element:{} }),
    moves: {
      show: () => events.push('grid'), clear: () => events.push('clear'),
      settle: () => events.push('settle'),
    },
    panel: {
      previewAllDay: (_: Entry, date: string, time: Range | null) => events.push(date + (time ? ' timed' : ' dates')),
      clearParent: (drop: boolean) => events.push(drop ? 'release' : 'cancel'),
    },
    change: (_: Entry, write: () => Promise<void>) => writes.push(write()),
  });
  const timed = view.allDayTarget(source,day,range);
  const band = view.allDayTarget(source,day,null);
  assert.equal(band.preview,timed.preview);
  timed.show();
  band.show()();
  assert.deepEqual(events,[day+' timed','grid',day+' dates','clear','cancel','clear']);
  assert.equal(note.text,initial);
  view.allDayTarget(source,'2026-12-22',null).commit();
  assert.equal(writes.length,0);
  timed.show();
  band.show()(true);
  band.commit();
  await writes[0];
  assert.equal(note.text,initial.replace('2026-12-23',day));
  await store.replaySchedule(false);
  timed.show()(true);
  timed.commit();
  await writes[1];
  assert.equal(events.at(-1),'settle');
  assert.equal(entry().task.children?.length,1);
  assert.equal(entry().task.end?.date,day);
  assert.equal(entry().task.children?.[0].start?.minute,range.start);
});

test('dropping outside either edge extends the parent and adds one child as a single undo step', async () => {
  const single = '- [ ] Reading #Book 📅 2026-12-24';
  const existing = '    - [ ] Outline 🛫 2026-12-23 14:00 📅 2026-12-23 15:00';
  const span = '- [ ] Reading #Book 🛫 2026-12-22 📅 2026-12-24 %%ecn-tree%%\r\n' + existing;
  for (const parent of [single,span]) for (const date of ['2026-12-19','2026-12-27']) {
    const initial = parent + '\r\n- [ ] Next\r\n';
    const {store,note,entry} = historyStore(initial);
    await store.placeAllDay(entry(),date,{start:1410,end:1440},true);
    const added = note.text, task = entry().task;
    assert.equal(task.start?.date, date < '2026-12-22' ? date : parent === single ? '2026-12-24' : '2026-12-22');
    assert.equal(task.end?.date, date > '2026-12-24' ? date : '2026-12-24');
    assert.equal(task.children?.length, parent === single ? 1 : 2);
    if (parent === span) assert.equal(task.children![0].raw,existing);
    assert.deepEqual(task.children?.at(-1)?.start,{date,minute:1410});
    assert.equal(task.children?.at(-1)?.end?.minute,0);
    assert.ok(added.endsWith('\r\n- [ ] Next\r\n'));
    await store.replaySchedule(false);
    assert.equal(note.text,initial);
    assert.equal(store.history.undo,undefined);
    await store.replaySchedule(true);
    assert.equal(note.text,added);
  }
});

test('moving a legacy slot to an earlier day expands its task without replacing sibling slots', async () => {
  const initial = '- [ ] Trip 🛫 2026-12-22 📅 2026-12-24 %%ecn-slot 2026-12-22 09:00-10:00 done%% %%ecn-slot 2026-12-24 10:00-11:00%% ^ref';
  const {store,note,entry} = historyStore(initial);
  const source = dayEntry(entry(), '2026-12-22');
  const range = {start:540,end:600};
  assert.throws(() => store.placeAllDay(source,'2026-12-24',range,true), /already|已有/);
  assert.equal(note.text,initial);
  await store.placeAllDay(source,'2026-12-19',range,true);
  assert.equal(note.text,initial.replaceAll('2026-12-22','2026-12-19'));
  await store.replaySchedule(false);
  assert.equal(note.text,initial);
});

test('all-day drops restore the parent, added children, prior slots, and following Markdown exactly', async () => {
  const date = '2026-12-23';
  for (const tail of ['', '\r\n- [ ] Next', '\r\n    - [ ] Separate list', ' %%ecn-tree%%\r\n    - [ ] Child']) {
    const initial = '- [ ] Project 🛫 2026-12-21 📅 2026-12-26' + tail;
    const {store, note, entry} = historyStore(initial);
    await store.placeAllDay(entry(),date,{start:555,end:600},true);
    const added = note.text;
    assert.equal(replayTarget(store.history.undo, true).range?.start, 555);
    assert.equal(replayTarget(store.history.undo, false).range, undefined);
    assert.equal(replayTarget(store.history.undo, false).date, date);
    await store.replaySchedule(false);
    assert.equal(note.text,initial);
    await store.replaySchedule(true);
    assert.equal(note.text,added);
  }
  const initial = '- [ ] Project 🛫 2026-12-21 📅 2026-12-26 %%ecn-slot 2026-12-22 09:00-10:00%% ^ref';
  const {store,note,entry} = historyStore(initial);
  await store.placeAllDay(dayEntry(entry(),'2026-12-22'),date,{start:630,end:690},true);
  const moved = note.text;
  await store.placeAllDay(dayEntry(entry(),date),date,null,true);
  assert.equal(replayTarget(store.history.undo, true).date, date);
  assert.doesNotMatch(note.text,/ecn-slot/);
  await store.replaySchedule(false);
  assert.equal(note.text,moved);
  await store.replaySchedule(false);
  assert.equal(note.text,initial);
  await store.replaySchedule(true);
  assert.equal(note.text,moved);
});

test('reorder is undoable, history stops at 50, and a new store starts empty', async () => {
  const day = '2026-12-22';
  const {store,note,entry,settings} = historyStore('- [ ] Task 📅 '+day);
  await store.reorder(entry(),day,['B','A']);
  await store.replaySchedule(false);
  assert.equal(settings.allDayOrder[day],undefined);
  await store.replaySchedule(true);
  assert.deepEqual(settings.allDayOrder[day],['B','A']);
  for (let i=0; i<51; i++) await store.resize(entry(),'end',{date:i%2 ? day : '2026-12-23',minute:null});
  for (let i=0; i<50; i++) await store.replaySchedule(false);
  assert.equal(store.history.undo,undefined);
  assert.equal(entry().task.end?.date,'2026-12-23');
  assert.equal(historyStore(note.text).store.history.redo,undefined);
});

test('switching windows mid-navigation releases the schedule queue without waiting for a frame', async () => {
  const doc = Object.assign(new EventTarget(), {hidden:false});
  let frames = 0;
  const el = {isConnected:true, doc, animate: () => {}, win: {
    matchMedia: () => ({matches:false}), performance, setTimeout, clearTimeout,
    requestAnimationFrame: () => ++frames,
    cancelAnimationFrame: () => { frames--; },
  }} as unknown as HTMLElement;
  const pending = waitForNavigation(el, 800, () => true);
  assert.equal(frames,1);
  doc.hidden = true;
  doc.dispatchEvent(new Event('visibilitychange'));
  await pending;
  await waitForNavigation(el, 800, () => true);
  assert.equal(frames,0);
});

test('calendar undo shortcuts respect editor focus, IME, other leaves, menus and native undo', async () => {
  const {store,entry} = historyStore('- [ ] Task 📅 2026-12-22');
  const commands: boolean[] = [];
  const body = {}, card = {}, input = {closest: () => true};
  let modal = false;
  const root = {doc:{body,querySelector: () => modal}, contains: (node: unknown) => node === card || node === input};
  function press(key: string, target: unknown, active = true, extra = {}) {
    const event = Object.assign(new Event('keydown', {cancelable:true}), {key,metaKey:true,shiftKey:false,...extra});
    Object.defineProperty(event,'target',{value:target});
    scheduleKey(event as KeyboardEvent,root as unknown as HTMLElement,active,store,redo=>commands.push(redo));
    return event.defaultPrevented;
  }
  assert.equal(press('z',card),false);
  await store.resize(entry(),'end',{date:'2026-12-23',minute:null});
  assert.equal(press('z',input),false);
  assert.equal(press('z',card,true,{isComposing:true}),false);
  assert.equal(press('z',body,false),false);
  assert.equal(press('z',{}),false);
  modal=true;
  assert.equal(press('z',card),false);
  modal=false;
  assert.ok(press('z',card));
  await store.replaySchedule(false);
  assert.ok(press('y',body));
  assert.ok(press('Z',card,true,{shiftKey:true}));
  assert.ok(press('y',card,true,{metaKey:false,ctrlKey:true}));
  assert.deepEqual(commands,[false,true,true,true]);
});

test('the vault list bypasses the timeline prefix and saves, edits and completes tasks in their own files', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 17, 14, 3) });
  const template = { path: 'Templates/Daily.md', extension: 'md', text: '# {{date}}\n## Agenda\n' };
  const other = { path: 'Projects/Notes.md', extension: 'md', text: '# Project\n- [ ] Unmarked #tag\n' };
  const files = new Map([template, other].map(file => [file.path, file]));
  const vault = {
    configDir: '.obsidian',
    adapter: {
      exists: async (path: string) => path === '.obsidian/daily-notes.json',
      read: async () => JSON.stringify({ folder: 'Daily', template: template.path, format: 'YYYY年MM月DD日' }),
    },
    getMarkdownFiles: () => [...files.values()],
    getFileByPath: (path: string) => files.get(path),
    getFolderByPath: () => ({}),
    cachedRead: async (file: typeof other) => file.text,
    create: async (path: string, text: string) => {
      const file = { path, text, extension: 'md' };
      files.set(path, file);
      return file;
    },
    process: async (file: typeof other, change: (text: string) => string) => { file.text = change(file.text); },
  };
  const store = new TaskStore({ vault }, () => {}, () => ({ taskPrefix: '🎯' }));
  await store.load();
  assert.equal(store.entries().length, 0);
  const [entry] = [...store.vaultEntries()];
  await store.edit(entry, { title: 'Revised #tag', status: ' ', start: null, end: null });
  assert.equal(other.text, '# Project\n- [ ] Revised #tag\n');
  await store.status([...store.vaultEntries()][0], 'x');
  assert.equal(other.text, '# Project\n- [x] Revised #tag ✅ 2026-12-17\n');

  const requests: string[] = [];
  const confirm = async (name: string) => { requests.push(name); return true; };
  assert.equal(await store.addTodo('Do not create', '2026-12-18', '## Agenda', async () => false), false);
  assert.equal(files.size, 2);
  assert.equal(await store.addTodo('Pick up', '2026-12-18', '## Agenda', confirm), true);
  assert.equal(files.get('Daily/2026年12月18日.md')!.text, '# 2026年12月18日\n## Agenda\n\n- [ ] 🎯 Pick up 📅 2026-12-18\n');
  assert.equal(await store.addTodo('Inbox', null, '## Agenda', confirm), true);
  assert.equal(await store.addTodo('Today', '2026-12-17', '## Agenda', confirm), true);
  assert.deepEqual(requests, ['2026年12月18日', '2026年12月17日']);
  assert.equal(files.get('Daily/2026年12月17日.md')!.text,
    '# 2026年12月17日\n## Agenda\n\n- [ ] 🎯 Inbox\n- [ ] 🎯 Today 📅 2026-12-17\n');
  assert.equal(store.entries().length, 3);
  assert.equal([...store.vaultEntries()].length, 4);
  const pickUp = store.entries().find(({ task }: {task: { title: string }}) => task.title.endsWith('Pick up'));
  await store.placeAllDay(pickUp, '2026-12-18', { start: 555, end: 585 });
  assert.match(files.get('Daily/2026年12月18日.md')!.text, /🎯 Pick up 🛫 2026-12-18 09:15 📅 2026-12-18 09:45/);
  const span = dateSpan('2026-12-20', '2026-12-18');
  await store.addTodo('Span', span, '## Agenda', confirm);
  const scheduled = timedSchedule('2026-12-18', { start: 547, end: 623 });
  await store.addTodo('Timed', scheduled, '## Agenda', confirm);
  assert.ok(!files.has('Daily/2026年12月20日.md'));
  const find = () => store.entries().find(({ task }: {task: { title: string }}) => task.title.endsWith('Span'));
  await store.placeAllDay(find(), '2026-12-19', { start: 540, end: 570 });
  await store.placeAllDay(find(), '2026-12-20', { start: 850, end: 910 });
  await store.placeAllDay(find(), '2026-12-20', { start: 920, end: 940 });
  assert.equal(find().task.children.length, 3);
  await store.status(find(), 'x');
  const saved = files.get('Daily/2026年12月18日.md')!.text;
  assert.equal(saved.match(/🎯 Span/g)?.length, 4);
  assert.ok(saved.includes('- [x] 🎯 Span 🛫 2026-12-18 📅 2026-12-20 ✅ 2026-12-17 %%ecn-tree%%'));
  assert.ok(saved.includes('    - [x] 🎯 Span 🛫 2026-12-20 14:10 📅 2026-12-20 15:10'));
  assert.ok(!files.has('Daily/2026年12月20日.md'));
  assert.ok(saved.includes('- [ ] 🎯 Timed 🛫 2026-12-18 09:07 📅 2026-12-18 10:23'));
  assert.equal(template.text, '# {{date}}\n## Agenda\n');
});

test('a December 22 drop creates an editable child in the December 20 journal and never requests another file', async () => {
  const file = {path: 'Daily/2026年12月20日.md', extension:'md',
    text: '## Work\n- [ ] 🎯 Release 🛫 2026-12-20 📅 2026-12-24 %%ecn-slot 2026-12-21 09:00-09:15 done%% ^work\n## Next\n'};
  const writes: string[] = [];
  const store = new TaskStore({vault:{
    getFileByPath(path: string) { assert.equal(path, file.path); return file; },
    cachedRead: async () => file.text,
    process: async (target: typeof file, change:(old:string)=>string) => {
      assert.equal(target, file);
      file.text = change(file.text);
      writes.push(file.path);
      return file.text;
    },
  }}, () => {}, () => ({taskPrefix:'🎯'}));
  await store.refresh(file, 'silent');
  const entries = () => store.entries();
  assert.equal(writes.length, 0);
  assert.throws(() => store.placeAllDay(entries()[0], '2026-12-22', { start:540,end:540 }), /range|时段/);
  await store.placeAllDay(entries()[0], '2026-12-22', {start:555,end:610});
  assert.deepEqual(writes, [file.path]);
  assert.equal(entries().length, 3);
  assert.equal(entries()[1].task.status, 'x');
  assert.equal(entries()[2].task.parentLine, 1);
  assert.equal(entries()[2].task.start.date, '2026-12-22');
  const child = entries()[2];
  await store.edit(child, {title: child.task.title, editorDescription:'Verify', start:child.task.start, end:child.task.end, status:' '});
  assert.ok(file.text.includes('    - [ ] 🎯 Verify 🛫 2026-12-22 09:15 📅 2026-12-22 10:10\n## Next'));
  assert.ok(file.text.includes('🎯 Release 🛫 2026-12-20 📅 2026-12-24 %%ecn-tree%% ^work'));
  await store.status(entries()[2], 'x');
  assert.equal(entries()[0].task.status, 'x');
  await store.status(entries()[1], ' ');
  assert.equal(entries()[0].task.status, ' ');
  assert.equal(entries()[2].task.status, 'x');
  await store.placeAllDay(entries()[1], '2026-12-22', {start:720,end:750});
  assert.equal(entries().length, 3);
  assert.equal(entries()[1].task.start.minute, 720);
  assert.equal(entries()[2].task.start.minute, 555);
  await store.delete(entries()[2]);
  assert.equal(entries().length, 2);
  assert.equal(entries()[0].task.children.length, 1);
  await store.delete(entries()[1]);
  assert.equal(entries().length, 1);
  assert.ok(!file.text.includes('ecn-tree'));
  assert.ok(file.text.endsWith(' ^work\n## Next\n'));
});

function calendarWorkspace() {
  const rootSplit = {}, rightSplit = {};
  const parallel = 'essorn-calendar-parallel';
  class Leaf {
    type = 'empty';
    view = { containerEl: { isShown: () => false } };
    root: object;
    constructor(root: object) { this.root = root; }
    getRoot() { return this.root; }
    getViewState() { return { type: this.type }; }
    async setViewState(state: { type: string }) { await Promise.resolve(); this.type = state.type; }
    detach() {
      assert.ok(leaves.includes(this));
      leaves.splice(leaves.indexOf(this), 1);
      if (focused === this) focused = leaves.find(leaf => leaf.root === rootSplit);
    }
  }
  const leaves: Leaf[] = [];
  let focused: Leaf | undefined;
  const newLeaf = (root: object) => {
    const leaf = new Leaf(root);
    leaves.push(leaf);
    return leaf;
  };
  const note = newLeaf(rootSplit);
  note.type = 'markdown';
  let recent = note;
  const focus = (leaf: Leaf) => {
    assert.ok(leaves.includes(leaf));
    focused = leaf;
    if (leaf.root === rootSplit) recent = leaf;
  };
  focus(note);
  const workspace = {
    rootSplit, rightSplit,
    getLeavesOfType: (type: string) => leaves.filter(leaf => leaf.type === type),
    getMostRecentLeaf(root: object) {
      assert.equal(root, rootSplit);
      return leaves.includes(recent) ? recent : leaves.find(leaf => leaf.root === root) ?? null;
    },
    iterateRootLeaves(visit: (leaf: Leaf) => void) { leaves.filter(leaf => leaf.root === rootSplit).forEach(visit); },
    getRightLeaf: () => newLeaf(rightSplit),
    getLeaf(mode: string) { assert.equal(mode, 'tab'); return newLeaf(rootSplit); },
    async revealLeaf(leaf: Leaf) { focus(leaf); },
    setActiveLeaf: focus,
  };
  const sidebar = new CalendarSidebar(workspace);
  return { rootSplit, rightSplit, parallel, leaves, note, workspace, sidebar, focused: () => focused };
}

test('opening the calendar restores all three sidebar tabs and focuses only one parallel tab in the main workspace', async () => {
  const { rootSplit, rightSplit, parallel, leaves, sidebar, focused } = calendarWorkspace();
  const repeat = () => Promise.all([sidebar.openCalendar(), sidebar.openCalendar(), sidebar.openCalendar()]);
  await repeat();
  const check = () => {
    assert.equal(focused()?.type, parallel);
    assert.equal(focused()?.root, rootSplit);
    assert.deepEqual(leaves.filter(leaf => leaf.root === rootSplit).map(leaf => leaf.type), ['markdown', parallel]);
    assert.deepEqual(leaves.filter(leaf => leaf.root === rightSplit).map(leaf => leaf.type).sort(), [viewTypes.month, viewTypes.pomodoro, viewTypes.timeline]);
  };
  check();
  const existing = focused();
  sidebar.right('timeline').detach();
  await repeat();
  check();
  assert.equal(focused(), existing);
  focused()!.detach();
  await repeat();
  check();
  assert.notEqual(focused(), existing);
});

test('the ribbon restores a manually closed timer while keeping the planner open', async () => {
  const { sidebar, parallel, workspace } = calendarWorkspace();
  await sidebar.toggleCalendar();
  const current = workspace.getLeavesOfType(parallel)[0];
  sidebar.right('pomodoro').detach();
  await sidebar.toggleCalendar();
  assert.ok(sidebar.right('pomodoro'));
  assert.deepEqual(workspace.getLeavesOfType(parallel), [current]);
});

test('the ribbon returns to the exact previous tab, including after sidebar focus and rapid clicks', async () => {
  const { sidebar, workspace, focused, parallel } = calendarWorkspace();
  const other = workspace.getLeaf('tab');
  other.type = 'markdown';
  workspace.setActiveLeaf(other);
  await sidebar.toggleCalendar();
  const month = sidebar.right('month'), timeline = sidebar.right('timeline');
  assert.equal(focused()?.type, parallel);
  workspace.setActiveLeaf(timeline);
  await sidebar.toggleCalendar();
  assert.equal(focused(), other);
  assert.deepEqual(workspace.getLeavesOfType(parallel), []);
  assert.equal(sidebar.right('month'), month);
  assert.equal(sidebar.right('timeline'), timeline);
  await Promise.all([sidebar.toggleCalendar(), sidebar.toggleCalendar()]);
  assert.equal(focused(), other);
  assert.deepEqual(workspace.getLeavesOfType(parallel), []);
});

test('a background parallel tab is reused and the open command never toggles it closed', async () => {
  const { sidebar, workspace, focused, parallel, note } = calendarWorkspace();
  await sidebar.toggleCalendar();
  const calendar = focused();
  const other = workspace.getLeaf('tab');
  other.type = 'canvas';
  workspace.setActiveLeaf(other);
  await sidebar.toggleCalendar();
  await sidebar.openParallel();
  assert.equal(focused(), calendar);
  assert.deepEqual(workspace.getLeavesOfType(parallel), [calendar]);
  await sidebar.toggleCalendar();
  assert.equal(focused(), other);
  await sidebar.toggleCalendar();
  other.detach();
  await sidebar.toggleCalendar();
  assert.equal(focused(), note);
  assert.deepEqual(workspace.getLeavesOfType(parallel), []);
});

test('all-day click, double-click, Alt placement, direct drag and cancellation exclude one another', context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const log: string[] = [];
  const win = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
  const marker = { addClass() {}, removeClass() {} };
  const target = { dataset: {} };
  registerDrop(target, () => ({
    show: () => () => {},
    commit: () => log.push('drop'),
  }));
  const doc = Object.assign(new EventTarget(), {
    body: marker, elementFromPoint: () => ({ closest: () => target }),
  });
  const button = Object.assign(new EventTarget(), marker, {
    isConnected: true, doc, win, setPointerCapture() {}, hasPointerCapture: () => false,
  });
  const gesture = new AllDayGesture(() => {});
  gesture.bind(button, {path:'Daily.md', task:parseTask('- [ ] Example 📅 2026-12-20', 0)!}, {
    start: () => true, toggle: () => log.push('toggle'), open: () => log.push('open'), edit: () => log.push('edit'),
  });
  const fire = (name: string, altKey = false, x = 5, dest: EventTarget = doc) => {
    const event = Object.assign(new Event(name), { altKey, isPrimary: true, pointerId: 1, button: 0, clientX: x, clientY: 5 });
    dest.dispatchEvent(event);
  };
  const down = (alt = false) => fire('pointerdown', alt, 5, button);
  const click = (alt = false) => { down(alt); fire('pointerup', alt); };
  click();
  context.mock.timers.tick(350);
  click(); click();
  click(true); click(true);
  context.mock.timers.tick(350);
  assert.deepEqual(log, ['toggle', 'edit', 'open']);
  down();
  fire('pointermove', false, 20);
  fire('pointerup', false, 20);
  click(true);
  context.mock.timers.tick(350);
  fire('pointermove', false, 20);
  fire('pointerdown', false, 20);
  down(true);
  context.mock.timers.tick(500);
  fire('pointermove', true, 30);
  fire('pointerup', true, 30);
  down();
  fire('pointermove', false, 25);
  doc.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
  fire('pointerup', false, 25);
  context.mock.timers.tick(600);
  assert.equal(gesture.active, false);
  assert.deepEqual(log, ['toggle', 'edit', 'open', 'drop', 'drop', 'drop']);
});

test('all-day timeline restores its own date without losing the week position', async () => {
  const view = new ParallelView({}, { settings: {} });
  const saved = { mode: 'timeline', first: '2026-12-18', timelineFirst: '2026-12-07',
    selected: '2026-12-22', expanded: false, scrollTop: 123 };
  await view.setState(saved, {});
  assert.equal(view.getDisplayText(), 'All-day timeline');
  assert.deepEqual(view.getState(), saved);
});

test('timeline title and bar share single click, double-click, plain or Alt drag and cancellation', () => {
  const calls: string[] = [];
  const timers = new Map<number, () => void>();
  let id = 0;
  const win = {
    setTimeout(callback: () => void) { timers.set(++id, callback); return id; },
    clearTimeout(key: number) { timers.delete(key); },
  };
  const tick = () => { for (const callback of timers.values()) callback(); timers.clear(); };
  const rect = () => ({ top: 10, left: 0, width: 700, height: 400 });
  const span = { entry: { path: 'journal.md', task: parseTask('- [ ] A 📅 2026-12-22', 0) },
    first: '2026-12-22', last: '2026-12-22' };
  const card = { addClass() {}, removeClass() {}, getBoundingClientRect: rect, offsetHeight: 24 };
  const target = { closest: (selector: string) => selector.includes('.et-name') ? card : null };
  const event = { button: 0, pointerId: 1, timeStamp: 0, isPrimary: true, preventDefault() {}, target, clientX: 150, clientY: 100 };
  const view = Object.assign(Object.create(PlannerTimeline.prototype), {
    el: { win, doc: {}, focus() {}, getBoundingClientRect: rect },
    dates: { contains: () => false, getBoundingClientRect: rect },
    axis: new TimelineAxis(span.first, 80), viewport: 700, cards: new Map([[card, span]]),
    scroll: { setPointerCapture() {}, hasPointerCapture: () => false },
    tooltip: { clear() {} }, preview: { style: {} }, hint: { style: {}, setText() {}, offsetWidth: 100 },
    actions: { toggle: () => calls.push('toggle'), edit: () => calls.push('edit'),
      move: (_: unknown, n: number) => calls.push('move ' + n), changed() {} },
  });
  const click = () => { view.down(event); view.up(event); };
  click();
  assert.deepEqual(calls, []);
  tick();
  click(); click(); tick();
  for (const altKey of [true, false]) {
    view.down({ ...event, altKey });
    const moved = { ...event, altKey, clientX: altKey ? 70 : 310 };
    view.move(moved);
    view.up(moved);
    tick();
  }
  view.down(event);
  view.move({ ...event, clientX: 280 });
  view.cancel();
  view.up(event);
  view.down(event);
  view.up({ ...event, clientX: 160 });
  view.down(event);
  view.up({ ...event, timeStamp: 900 });
  tick();
  assert.deepEqual(calls, ['toggle', 'edit', 'move -1', 'move 2']);
  assert.equal(view.busy, false);
});

test('All tasks previews the exact next date and distinguishes last, unscheduled and ordinary tasks', () => {
  const today = '2026-12-23';
  const hint = (fields: string) => todoRepeatHint(parseTask('- [ ] Review ' + fields, 0)!, 'Review', today);
  assert.equal(hint('📅 2026-12-18'), undefined);
  assert.equal(hint('📅 2026-12-18 🔁 every week').label, 'Every Fri');
  assert.equal(hint('📅 2026-12-18 🔁 every day').label, 'Every day');
  assert.match(hint('📅 2026-12-18 🔁 every day').hint, /this occurrence.*Dec 19/);
  assert.match(hint('[due:: 2026-12-18] [repeat:: every 3 days when done]').hint, /Dec 26/);
  assert.match(hint('🛫 2026-12-18 23:30 📅 2026-12-19 00:00 🔁 every day').hint, /Dec 19/);
  assert.match(hint('⏳ 2026-12-30 🔁 every week').hint, /Jan 6, 2027/);
  for (const rule of ['every day for 1 time', 'every week until 2026-12-20', 'on dates 2026-12-18']) {
    assert.equal(hint('📅 2026-12-18 🔁 ' + rule).label, 'Last time');
  }
  assert.match(hint('🔁 every day').hint, /No date/);
  assert.match(hint('🔁 uncommon rule 📅 2026-12-18').hint, /No next date/);
});

test('sidebar undo restores the exact multiline occurrence and rolls back successive clicks in reverse order', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 23, 12) });
  const original = '# Plan\n- [!] Review 🔁 every day for 2 times 📅 2026-12-18 ^id  \r\n  Details';
  const note = { path: 'Review.md', extension: 'md', text: original };
  const store = new TaskStore({ vault: {
    getMarkdownFiles: () => [note], getFileByPath: () => note, cachedRead: async () => note.text,
    async process(file: typeof note, change: (text: string) => string) { file.text = change(file.text); },
  } }, () => {});
  await store.load();
  const results: TodoCompletion[] = [];
  const report = (result: TodoCompletion) => results.push(result);
  await store.status(store.entries()[0], 'x', report);
  const afterFirst = note.text;
  assert.match(afterFirst, /every day for 1 time/);
  assert.deepEqual(completionMessage(results[0]), { heading: 'Completed task for Dec 18', detail: 'Next on Dec 19, also overdue' });
  await store.status(store.entries()[1], 'x', report);
  assert.equal(completionMessage(results[1]).detail, 'Repeating has ended');
  await assert.rejects(results[0].undo(), /task changed/);
  await results[1].undo();
  assert.equal(note.text, afterFirst);
  await results[0].undo();
  assert.equal(note.text, original);
  assert.equal(store.entries().length, 1);
  await assert.rejects(results[0].undo(), /task changed/);
});

test('sidebar undo protects existing occurrences, unrelated text and a subsequently edited successor', async context => {
  context.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 23, 12) });
  const first = '- [ ] Plan 🛫 2026-12-18 12:00 📅 2026-12-18 13:00 🔁 every week';
  const existing = first.replaceAll('12-18', '12-25');
  const original = first + '\r\n' + existing + '\r\n- [ ] Other\r\n';
  const note = { path: 'Plan.md', extension: 'md', text: original };
  const store = new TaskStore({ vault: {
    getMarkdownFiles: () => [note], getFileByPath: () => note, cachedRead: async () => note.text,
    async process(file: typeof note, change: (text: string) => string) { file.text = change(file.text); },
  } }, () => {});
  await store.load();
  const results: TodoCompletion[] = [];
  const report = (result: TodoCompletion) => results.push(result);
  await store.status(store.entries()[0], 'x', report);
  assert.equal(store.entries().length, 3);
  note.text = note.text.replace('Other', 'Edited');
  await results[0].undo();
  assert.equal(note.text, original.replace('Other', 'Edited'));
  await store.status(store.entries()[2], 'x', report);
  assert.equal(results.length, 1);
  await store.status(store.entries()[1], 'x', report);
  assert.match(completionMessage(results[1]).detail, /Jan 1, 2027/);
  const revised = note.text = note.text.replace('2027-01-01 12:00', '2027-01-01 12:30');
  await assert.rejects(results[1].undo(), /task changed/);
  assert.equal(note.text, revised);
});

test('completion bubble uses the pre-save checkbox, flips near the top and dismisses without undoing', context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const doc = new EventTarget();
  const section = Object.assign(new MonthElement(), {
    doc, win: { setTimeout, clearTimeout, innerHeight: 700 },
    parentElement: { getBoundingClientRect: () => ({ top: 0, bottom: 680 }) },
    getBoundingClientRect: () => ({ left: 500, top: 240 }),
    clientTop: 1, clientHeight: 420, clientWidth: 260,
  });
  const feedback = todoCompletionBubble(section);
  const el = section.findClass('ecn-todo-completion')!;
  const bubble = Object.assign(el, {
    hidden: true, offsetWidth: 200, offsetHeight: 46, matches: () => false,
    style: { ...el.style, top: '', left: '' },
  });
  let top = 331;
  const check = { getBoundingClientRect: () => ({ left: 506, width: 14, top, bottom: top + 14 }) };
  let undone = 0;
  const result = { task: parseTask('- [x] Test 📅 2026-12-22 🔁 every day', 0)!,
    next: parseTask('- [ ] Test 📅 2026-12-23 08:30 🔁 every day', 1)!, today: '2026-12-23',
    undo: async () => { undone++; } };
  assert.match(completionMessage(result).detail, /Dec 23 08:30/);
  const show = feedback.anchor(check);
  top = 253;
  show(result);
  assert.equal(bubble.style.top, '36px');
  assert.equal(bubble.attrs['--ecn-tip-x'], '13px');
  assert.equal(bubble.classes.has('is-below'), false);
  assert.equal(bubble.hidden, false);
  doc.dispatchEvent(new Event('pointerdown'));
  assert.equal(bubble.hidden, true);
  feedback.anchor(check)(result);
  assert.equal(bubble.classes.has('is-below'), true);
  assert.equal(bubble.style.top, '34px');
  doc.dispatchEvent(new Event('click'));
  assert.equal(bubble.hidden, true);
  show(result);
  context.mock.timers.tick(9999);
  assert.equal(bubble.hidden, false);
  bubble.dispatchEvent(new Event('pointerenter'));
  context.mock.timers.tick(10001);
  assert.equal(bubble.hidden, false);
  bubble.dispatchEvent(new Event('pointerleave'));
  context.mock.timers.tick(10000);
  assert.equal(bubble.hidden, true);
  show(result);
  doc.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
  assert.equal(bubble.hidden, true);
  feedback.dispose();
  show(result);
  assert.equal(bubble.hidden, true);
  assert.equal(undone, 0);
});

test('linking uses the selected task file, deduplicates by destination and guards undo against later edits', async () => {
  const source = { path: 'journal.md', extension: 'md', text: '- [ ] Plan\n- [ ] Plan\n' };
  const doc = { path: 'Project/Notes.md' };
  const other = { path: 'Archive/Notes.md' };
  const files = [source, doc, other];
  let writes = 0;
  const store = new TaskStore({
    vault: {
      getFileByPath: (path: string) => files.find(file => file.path === path),
      cachedRead: async () => source.text,
      process: async (file: typeof source, run: (text: string) => string) => {
        assert.equal(file, source);
        writes++;
        return source.text = run(file.text);
      },
    },
    metadataCache: { getFirstLinkpathDest: (name: string) => name === 'Notes' ? doc : null },
  }, () => {});
  await store.refresh(source, 'silent');
  const original = source.text;
  const undo = await store.linkDocument(store.entries()[1], doc);
  assert.equal(source.text, '- [ ] Plan\n- [ ] Plan %%ecn-doc%% [[Project/Notes.md]]\n');
  assert.equal(await store.linkDocument(store.entries()[1], doc), undefined);
  assert.equal(writes, 1);
  assert.equal(store.hasDocument(store.entries()[1], other), false);
  source.text += 'Unrelated note\n';
  await undo();
  assert.equal(source.text, original + 'Unrelated note\n');
  const stale = await store.linkDocument(store.entries()[0], doc);
  source.text = source.text.replace('Plan', 'Changed');
  await assert.rejects(stale());
  assert.ok(source.text.startsWith('- [ ] Changed %%ecn-doc%% [[Project/Notes.md]]'));
  assert.equal(store.hasDocument({ path: source.path, task: parseTask('- [ ] Plan %%ecn-doc%% [[Notes]]', 0) }, doc), true);
});

test('document navigation reuses a matching tab, opens a new one when needed and never creates missing notes', async () => {
  const doc = {path: 'Project/Notes.md'};
  const entry = {path: 'Daily.md', task: parseTask('- [ ] Plan', 0)};
  const open: string[] = [], focus: unknown[] = [];
  const tab = { getViewState: () => ({state: {file: doc.path}}) };
  const next = { openFile: (file: typeof doc) => open.push(file.path) };
  const tabs = [tab];
  const store = new TaskStore({
    vault: {getFileByPath: (path: string) => path === doc.path ? doc : null},
    metadataCache: {getFirstLinkpathDest: () => null},
    workspace: {
      iterateAllLeaves: (visit: (item: typeof tab) => void) => tabs.forEach(visit),
      getLeaf: (kind: string) => { assert.equal(kind, 'tab'); return next; },
      revealLeaf() {},
      setActiveLeaf: (leaf: unknown) => focus.push(leaf),
    },
  }, () => {});
  await store.openDocument(entry, doc.path);
  assert.deepEqual(open, []);
  assert.equal(focus[0], tab);
  tabs.pop();
  await store.openDocument(entry, doc.path);
  assert.deepEqual(open, [doc.path]);
  assert.equal(focus[1], next);
  await assert.rejects(store.openDocument(entry, 'Missing.md'));
  assert.equal(open.length, 1);
});

test('the quick editor only renames the selected child of a legacy span in its source note', async () => {
  const file = {path:'2026-12-20.md', extension:'md', text:
    '- [ ] 🎯 Build #work 🛫 2026-12-20 📅 2026-12-25 %%ecn-slot 2026-12-21 11:00-11:30 done%% %%ecn-slot 2026-12-23 14:30-15:00%% ^main\nEnd'};
  const store = new TaskStore({vault:{
    getFileByPath(path: string) { assert.equal(path, file.path); return file; },
    cachedRead: async () => file.text,
    process: async (target: typeof file, edit:(text:string)=>string) => {
      assert.equal(target, file);
      return file.text = edit(file.text);
    },
  }}, () => {}, () => ({taskPrefix:'🎯'}));
  await store.refresh(file, 'silent');
  const legacy = dayEntry(store.entries()[0], '2026-12-23');
  let saved!: Entry;
  const remember: OnTaskSaved = entry => { saved = entry; };
  await store.editSubtask(legacy, 'Prepare', undefined, remember);
  const [parent, done, child] = store.entries();
  assert.deepEqual(saved, child);
  assert.equal(store.parentOf(child), parent.task);
  assert.equal(parent.task.raw, '- [ ] 🎯 Build #work 🛫 2026-12-20 📅 2026-12-25 %%ecn-tree%% ^main');
  assert.equal(done.task.raw, '    - [x] 🎯 Build #work 🛫 2026-12-21 11:00 📅 2026-12-21 11:30');
  assert.equal(child.task.raw, '    - [ ] 🎯 Prepare #work 🛫 2026-12-23 14:30 📅 2026-12-23 15:00');
  const original = file.text;
  await store.editSubtask(saved, 'Check', undefined, remember);
  assert.equal(file.text, original.replace('Prepare', 'Check'));
  await store.editSubtask(saved, 'Deliver', timedSchedule('2026-12-24', { start:1415, end:1440 }));
  assert.ok(file.text.endsWith('    - [ ] 🎯 Deliver #work 🛫 2026-12-24 23:35 📅 2026-12-25 00:00\nEnd'));
  await assert.rejects(store.editSubtask(parent, 'Wrong'));
  await assert.rejects(store.editSubtask(child, 'Stale'));
  await assert.rejects(store.editSubtask(store.entries()[2], ' '));
  await store.delete(store.entries()[2]);
  assert.equal(store.entries().length, 2);
  assert.equal(store.entries()[1].task.raw, done.task.raw);
  assert.ok(file.text.endsWith('11:30\nEnd'));
});

test('matching existing and dragged titles both accept blank input, including after scheduling and replay', async () => {
  const day = '2026-12-25';
  const initial = '- [ ] 🎯 Launch #Work 📅 ' + day + ' %%ecn-tree%%\n    - [ ] 🎯 Launch #Work 🛫 2026-12-25 11:30 📅 2026-12-25 12:00';
  const {store,note,entry} = historyStore(initial);
  await store.placeAllDay(entry(),day,{start:690,end:720},true);
  const raw = note.text;
  assert.equal(entry(2).task.title,entry(1).task.title);
  assert.doesNotMatch(raw,/%%ecn-parent-title%%/);
  await store.replaySchedule(false);
  assert.equal(note.text,initial);
  await store.replaySchedule(true);
  assert.equal(note.text,raw);
  await store.editSubtask(entry(1),'');
  assert.equal(note.text,raw);
  await store.editSubtask(entry(2),'   ',timedSchedule(day,{start:720,end:760}));
  assert.equal(entry(2).task.start?.minute,720);
  assert.match(entry(2).task.raw,/🎯 Launch #Work .*12:40$/);
  await store.editSubtask(entry(2),'Launch');
  assert.doesNotMatch(note.text,/%%ecn-parent-title%%/);
  assert.equal(entry(2).task.title,entry(1).task.title);
  await store.editSubtask(entry(2),'');
  for (const name of ['launch','Launch checklist']) {
    await store.editSubtask(entry(2),name);
    await assert.rejects(store.editSubtask(entry(2),''));
  }
  await store.editSubtask(entry(2),'Launch');
  await store.editSubtask(entry(2),'');
  assert.ok(note.text.startsWith(initial+'\n'));
});

test('the full editor keeps an inherited title empty across description saves and restores normal naming after a rename', async () => {
  const {store,note,entry}=historyStore('- [ ] Launch 📅 2026-12-25');
  await store.placeAllDay(entry(),'2026-12-25',{start:690,end:720},true);
  const owner=entry().task.raw;
  const {app,shortcuts,prompts}=taskEditorPrompts();
  const child=entry(1);
  const dialog = new TaskDialog(app, {...child.task, titleOnly:true, editorDescription:''},
    (draft:Draft, saved:OnTaskSaved)=>store.edit(child,draft,false,undefined,saved),
    child.task,undefined,{settings:{},store,entry:child,schedule:()=>[]});
  dialog.onOpen();
  const field=dialog.contentEl.querySelector('.ecn-edit-title');
  const submit=dialog.contentEl.querySelector('.mod-cta');
  assert.equal(field.placeholder,'Launch');
  assert.equal(field.value,'');
  assert.equal(field.required,false);
  assert.equal(submit.disabled,false);
  const bg=new FormNode('div',{cls:'modal-bg'});
  clickTaskEditor(dialog.containerEl,bg);
  assert.equal(prompts.length,0);
  dialog.contentEl.querySelector('.ecn-edit-description').value='First\nSecond';
  clickTaskEditor(dialog.containerEl,bg);
  assert.equal(prompts[0].children[0].textContent,'Launch');
  prompts.pop()!.querySelector('.ecn-save-keep')!.click();
  shortcuts.s({});
  await new Promise(resolve=>setImmediate(resolve));
  assert.doesNotMatch(note.text,/%%ecn-parent-title%%/);
  assert.deepEqual(entry(1).task.continuation,['First','Second']);
  assert.equal(field.value,'');
  field.value='Review';
  field.dispatchEvent(new Event('input'));
  shortcuts.s({});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(entry(1).task.title,'Review');
  assert.equal(entry().task.raw,owner);
  assert.doesNotMatch(note.text,/%%ecn-parent-title%%/);
  assert.equal(field.required,true);
  field.value='';
  field.dispatchEvent(new Event('input'));
  assert.equal(submit.disabled,true);
  dialog.onClose();
});

test('direct Markdown renames are real titles and a detached child no longer carries an inheritance marker', async () => {
  const {store,note,entry}=historyStore('- [ ] Launch 📅 2026-12-25');
  await store.placeAllDay(entry(),'2026-12-25',{start:690,end:720},true);
  note.text=note.text.replace('Launch 🛫','Review 🛫') + ' %%ecn-parent-title%%';
  await store.refresh(note,'silent');
  await assert.rejects(store.editSubtask(entry(1),''));
  await store.delete(entry());
  assert.equal(entry().task.title,'Review');
  assert.doesNotMatch(note.text,/%%ecn-parent-title%%/);
});

test('Tab accepts a matching title from an older note, keeps the caret at the end, and lets subsequent Tab navigate', async () => {
  const {store,note,entry}=historyStore('- [ ] 🎯 Launch #Work 🛫 2026-12-24 📅 2026-12-25 %%ecn-tree%%\n    - [ ] Launch #Other 📅 2026-12-24');
  await store.refresh(note,'silent');
  const original=note.text;
  const {app,shortcuts,prompts}=taskEditorPrompts();
  const child=entry(1);
  const dialog = new TaskDialog(app, {...child.task, titleOnly:true},
    (draft:Draft, saved:OnTaskSaved)=>store.edit(child,draft,false,undefined,saved),
    child.task,undefined,{settings:{},store,entry:child,schedule:()=>[]});
  dialog.scope.register=(mods:string[], key:string, fn:typeof shortcuts[string])=>{
    if (mods?.[0]==='Mod') shortcuts[key]=fn;
  };
  dialog.onOpen();
  const field=dialog.contentEl.querySelector('.ecn-edit-title');
  const tab=(mods={})=>{
    const event=Object.assign(new Event('keydown',{cancelable:true}),{key:'Tab'},mods);
    field.dispatchEvent(event);
    return event.defaultPrevented;
  };
  assert.equal(field.placeholder,'Launch');
  assert.equal(field.value,'');
  for (const mods of [{shiftKey:true},{ctrlKey:true},{altKey:true},{metaKey:true},{isComposing:true},{key:'Process'}]) {
    assert.equal(tab(mods),false);
    assert.equal(field.value,'');
  }
  assert.equal(tab(),true);
  assert.equal(field.value,'Launch');
  assert.equal(field.selectionStart,6);
  assert.equal(field.selectionEnd,6);
  assert.equal(tab(),false);
  clickTaskEditor(dialog.containerEl,new FormNode('div',{cls:'modal-bg'}));
  assert.equal(prompts.length,0);
  assert.equal(note.text,original);
  field.value+=' checks';
  field.dispatchEvent(new Event('input'));
  shortcuts.s({});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(note.text,original.replace('Launch #Other','Launch checks #Other'));
  field.value='';
  field.dispatchEvent(new Event('input'));
  assert.equal(tab(),false);
  assert.equal(field.value,'');
  field.value='Launch';
  field.dispatchEvent(new Event('input'));
  shortcuts.s({});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(note.text,original);
  assert.equal(field.value,'');
  assert.equal(tab(),true);
  assert.equal(field.value,'Launch');
  dialog.onClose();
});

test('an old slot can keep its shared name when rescheduled without title input', async () => {
  const day='2026-12-25';
  const {store,note,entry}=historyStore('- [ ] Launch #Work 🛫 2026-12-24 📅 '+day+' %%ecn-slot 2026-12-25 11:00-11:30%%');
  const original=note.text;
  await store.refresh(note,'silent');
  const slot=dayEntry(entry(),day);
  await store.editSubtask(slot,'');
  assert.equal(note.text,original);
  await store.editSubtask(slot,'',timedSchedule(day,{start:690,end:750}));
  assert.equal(entry(1).task.title,'Launch #Work');
  assert.equal(entry(1).task.start?.minute,690);
});
