import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { linkTaskNote, parseTask, updateTask } from '../src/markdown.ts';
import type { Draft } from '../src/markdown.ts';
import { normalizeMonthSettings } from '../src/settings.ts';
import type { MonthSettings, WeeklyNoteSettings } from '../src/settings.ts';
import { weekStart as startOfWeek } from '../src/time.ts';
import type { Range, Stamp } from '../src/time.ts';

const directory = fileURLToPath(new URL('../', import.meta.url));
const [bundle] = (await build({
  stdin: { contents: "export { CalendarView } from './src/timeline.ts'; export { CalendarSidebar, viewTypes } from './src/sidebar.ts'; export { legacyTaskMarker, TaskStore } from './src/store.ts'; export { CreateJournalDialog, TaskDialog } from './src/dialogs.ts'; export { renderMonth } from './src/month.ts'; export { parseDateInput } from './src/task-date-picker.ts'; export { CardTooltip } from './src/task-tooltip.ts'; export { MarkdownView } from 'obsidian';", resolveDir: directory },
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
        export class Modal {}
        export class Notice {}
        export class Scope {}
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
        export const setTooltip = () => {};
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
const { CalendarView, CalendarSidebar, viewTypes, legacyTaskMarker, TaskStore, CreateJournalDialog, TaskDialog, renderMonth, parseDateInput, CardTooltip, MarkdownView } = await import(`data:text/javascript;base64,${Buffer.from(bundle.contents).toString('base64')}`);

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
  const configs = new Map([
    ['.obsidian/plugins/periodic-notes/data.json', JSON.stringify({
      daily: { enabled: true, folder: 'Journal', format: 'YYYY/MM-DD', template: 'Daily' },
    })],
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
  }, () => {}, () => ({ weeklyNotes, monthSettings, taskPrefix }));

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
  assert.match(daily.text, /A journal entry already written\n\n## Agenda\n- \[ \] Review notes/);
  assert.equal((await store.monthMarks([day], [])).get(`day-${day}`).hasTasks, true);
  assert.equal(template.text, raw);

  configs.delete('.obsidian/plugins/periodic-notes/data.json');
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
    assert.match(note!.text, /^# 2057-06-04\n\n## Agenda\n- \[ \] A shared task /);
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
  assert.deepEqual([timeline.getViewType(), timeline.getIcon(), timeline.getDisplayText()], [viewTypes.timeline, 'clock', 'Timeline']);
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
  const repeat = () => Promise.all([sidebar.openBoth(), sidebar.openBoth(), sidebar.openBoth()]);
  await repeat();
  const [month, timeline] = leaves;
  assert.deepEqual(leaves.map(leaf => leaf.state.type), [viewTypes.month, viewTypes.timeline]);
  assert.equal(active, month);
  active = timeline;
  await repeat();
  assert.equal(active, timeline);
  assert.deepEqual(leaves, [month, timeline]);

  const dates = { day: '2026-12-25', month: '2026-12-01' };
  timeline.state.state = dates;
  month.detach();
  await repeat();
  const restored = sidebar.right('month');
  assert.equal(active, restored);
  assert.deepEqual(restored.getViewState().state, dates);
  assert.deepEqual(leaves, [timeline, restored]);

  timeline.root = {}; // A view dragged to the editor does not fill the right sidebar slot.
  await repeat();
  assert.equal(leaves.length, 3);
  assert.equal(sidebar.right('month'), restored);
  assert.equal(sidebar.right('timeline'), leaves[2]);
  assert.equal(active, leaves[2]);
  assert.deepEqual(leaves[2].state, { type: viewTypes.timeline, state: dates });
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
  settings = Promise.resolve(JSON.stringify({ daily: { enabled: true, folder: 'New' } }));
  readSettings(JSON.stringify({ daily: { enabled: true, folder: 'Old' } }));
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
    releaseSettings = () => resolve(JSON.stringify({ daily: { enabled: true, folder: 'Journal' } }));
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
  empty() { this.children = []; }
  contains(node: MonthElement): boolean { return this === node || this.children.some((child) => child.contains(node)); }
  getClientRects() { return this.isConnected ? [{}] : []; }
  setAttribute(key: string, value: string) { this.attrs[key] = value; }
  toggleClass(name: string, present: boolean) { if (present) this.classes.add(name); else this.classes.delete(name); }
  querySelectorAll() { return [...this.cells.values()].filter((cell) => cell.dataset.journal); }
}

test('all-day tasks expand in place, survive note refreshes, and collapse for another date', () => {
  const view = new CalendarView({}, { settings: { range: { start: 510, end: 1320 } } }, 'timeline');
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
  const panel = root.findClass('ecn-all-day')!;
  assert.equal(root.findClass('ecn-progress-ring')!.attrs['--ecn-progress'], '25%');
  assert.equal(toggle.attrs['aria-controls'], panel.attrs.id);
  assert.equal(toggle.attrs['aria-expanded'], 'false');
  assert.equal(panel.inert, true);
  assert.equal(rows.childElementCount, 0);
  toggle.dispatchEvent(new Event('click'));
  assert.equal(toggle.attrs['aria-expanded'], 'true');
  assert.equal(panel.inert, false);
  assert.equal(rows.childElementCount, 2);
  assert.ok(rows.children[1].classes.has('is-done'));
  toggle.dispatchEvent(new Event('click'));
  assert.equal(panel.inert, true);
  toggle.dispatchEvent(new Event('click'));
  assert.equal(rows.childElementCount, 2);
  const refreshed = draw('2026-12-17', 32);
  assert.equal(refreshed.toggle.attrs['aria-expanded'], 'true');
  assert.equal(refreshed.rows.scrollTop, 32);
  assert.equal(draw('2026-12-18').toggle.attrs['aria-expanded'], 'false');
  assert.equal(draw('2026-12-17').toggle.attrs['aria-expanded'], 'false');
});

test('the timeline omits the all-day toggle without entries and the progress ring without tasks', () => {
  const view = new CalendarView({}, { settings: { range: { start: 510, end: 1320 } } }, 'timeline');
  for (const count of [0, 3]) {
    const root = new MonthElement();
    view.root = root;
    view.drawTimelineHeader(new Date(), count, 0, [], 0);
    assert.equal(root.findClass('ecn-stats')?.findClass('ecn-actions')?.children[0].dataset.ecnFocus, 'range');
    assert.equal(root.cells.has('all-day'), false);
    assert.equal(root.findClass('ecn-all-day'), undefined);
    assert.equal(!!root.findClass('ecn-progress-ring'), count > 0);
  }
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

test('the task editor shows four dates and preserves creation and scheduled dates when editing a deadline', async () => {
  class FormNode extends EventTarget {
    children: FormNode[] = [];
    readonly tag: string;
    readonly options: { cls?: string; text?: string; value?: string };
    value: string;
    textContent: string;
    style = { setProperty() {} };
    disabled = false;
    setAttribute() {}
    removeAttribute() {}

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

  const day = '2026-12-16';
  const raw = `- [ ] 🎯 Plan #work ➕ ${day} 🛫 ${day} 09:00 ⏳ ${day} 09:30 📅 ${day} 10:00`;
  const original = parseTask(raw, 0);
  assert.ok(original?.start && original.end);
  const root = new FormNode('div');
  let written: string | undefined;
  const dialog = new TaskDialog({}, { title: original.title, status: original.status, start: original.start, end: original.end },
    async (draft: Draft) => { written = updateTask(original, draft, day); }, original);
  Object.assign(dialog, { contentEl: root, modalEl: { addClasses() {} }, setTitle() {}, close() {} });
  dialog.onOpen();

  const form = root.children[0];
  const description = form.children[0].children.find(({ tag }) => tag === 'textarea');
  const dates = form.children.find(({ options }) => options.cls === 'ecn-dates')?.children.find(({ options }) => options.cls === 'ecn-when');
  assert.equal(description?.value, 'Plan');
  assert.equal(dates?.children.length, 4);
  const deadline = dates?.children[1].children[1].children[0];
  assert.equal(deadline?.tag, 'input');
  deadline!.value = `${day} 10:45`;
  form.dispatchEvent(new Event('submit', { cancelable: true }));
  await Promise.resolve();

  assert.equal(written, raw.replace('10:00', '10:45'));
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
    const card = {
      classes, properties, win,
      isConnected: true,
      style: { setProperty: (property: string, value: string) => properties.set(property, value) },
      dataset: {} as { edge?: string; boundary?: 'start' | 'end' },
      closest: () => card,
      addClass: (value: string) => classes.add(value),
      removeClass: (value: string) => classes.delete(value),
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
  const overlays: Array<{ textContent: string; removed: boolean }> = [];
  let hit: typeof card | typeof grid | null = grid;
  const doc = Object.assign(new EventTarget(), { elementFromPoint: () => hit });
  const plane = {
    addClass: () => {}, removeClass: () => {},
    setPointerCapture: () => {}, hasPointerCapture: () => false,
    clientLeft: 1,
    getBoundingClientRect: () => ({ left: 49, right: 201, top: 510, bottom: 1320 }),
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
  const body = { createDiv() {
    const tip = { textContent: '', style: {}, removed: false, remove() { this.removed = true; } };
    resizeTips.push(tip);
    return tip;
  } };
  Object.assign(timeline, {
    day, plane, gutter, scroller: { scrollTop: 0 }, root: { win, doc: { body } }, cardMap: new Map([[card, entry], [second, parallel], [third, after]]),
    minuteAt: (y: number) => y,
    drawPreview: (range?: Range) => previewed.push(range),
    newTask: (range: Range) => created.push(range),
  });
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
  return { timeline, entry, pointer, dispatch, writes, created, previewed, grid, gutter, card, second, third, overlays, resizeTips, classes: card.classes, setHit: (node: typeof card | typeof grid | null) => hit = node,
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

test('a resize keeps the dragged geometry while saving and restores it if the write fails', async () => {
  const { timeline, pointer, entry, card, resizeTips } = fixture();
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
  assert.ok(resizeTips[0].removed);

  timeline.startPointer(pointer(910));
  assert.equal(timeline.pointer, undefined);
  rejectWrite(new Error('Synthetic write failure'));
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(card.properties.get('--ecn-bottom'), original);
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

test('a modifier press in an empty slot leaves the hover available without opening task creation', () => {
  const { timeline, pointer, dispatch, grid, created, previewed } = fixture();
  for (const modifier of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }]) {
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

test('Command clicks toggle individual cards and dragging a selected card moves the set', () => {
  const { timeline, pointer, writes, created, card, second, third, overlays } = fixture();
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
  assert.deepEqual(overlays.map(({ textContent }) => textContent), ['14:30 – 15:30', '15:30 – 16:30']);
  timeline.endPointer(pointer(948, { target: third, metaKey: true }));
  assert.deepEqual(writes.map(({ start, end }) => [start.minute, end.minute]), [[870, 930], [930, 990]]);
  assert.ok(overlays.every(({ removed }) => removed));
  assert.deepEqual(created, []);
});

test('the left gutter selects intersecting cards and a plain drag from a selected card creates', () => {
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
  assert.deepEqual(created, [{ start: 840, end: 870 }]);
  assert.equal(writes.length, 0);
  assert.ok(card.classes.has('is-selected'));

  timeline.startPointer(pointer(838, { metaKey: true }));
  timeline.movePointer(pointer(868, { metaKey: true }));
  timeline.endPointer(pointer(868, { metaKey: true }));
  assert.deepEqual(writes.map(({ start, end }) => [start.minute, end.minute]), [[855, 915], [855, 900], [915, 975]]);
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

test('rescheduling resolves all task lines before writing and rolls back if a later note fails', async () => {
  const day = '2026-12-16';
  const source = (start: string, end: string) => `- [ ] Plan 🛫 ${day} ${start} 📅 ${day} ${end}`;
  const first = { path: 'First.md', extension: 'md', text: `${source('13:00', '14:00')}\r\n${source('14:00', '15:00')}` };
  const second = { path: 'Second.md', extension: 'md', text: source('15:00', '16:00') };
  const original = [first.text, second.text];
  let fail = true;
  let firstWrites = 0;
  const store = new TaskStore({ vault: {
    getFileByPath: (path: string) => [first, second].find((file) => file.path === path),
    read: async (file: typeof first) => file.text,
    cachedRead: async (file: typeof first) => file.text,
    async process(file: typeof first, change: (text: string) => string) {
      if (file === second && fail) throw new Error('Cannot save second note');
      if (file === first) firstWrites++;
      file.text = change(file.text);
      return file.text;
    },
  } }, () => {});
  const updates = [first, second].flatMap((file) => file.text.split(/\r?\n/).map((raw, line) => {
    const task = parseTask(raw, line)!;
    const draft = { title: task.title, status: task.status,
      start: { date: day, minute: task.start!.minute! + 60 }, end: { date: day, minute: task.end!.minute! + 60 } };
    return { entry: { path: file.path, task }, draft };
  }));

  await assert.rejects(store.moveTogether(updates), /Cannot save second note/);
  assert.deepEqual([first.text, second.text], original);
  assert.equal(firstWrites, 2);

  fail = false;
  await store.moveTogether(updates);
  assert.equal(first.text, `${source('14:00', '15:00')}\r\n${source('15:00', '16:00')}`);
  assert.equal(second.text, source('16:00', '17:00'));
  assert.equal(firstWrites, 3);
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
  assert.equal(files.get('Daily/2026年12月18日.md')!.text, '# 2026年12月18日\n## Agenda\n- [ ] 🎯 Pick up 📅 2026-12-18\n');
  assert.equal(await store.addTodo('Inbox', null, '## Agenda', confirm), true);
  assert.equal(await store.addTodo('Today', '2026-12-17', '## Agenda', confirm), true);
  assert.deepEqual(requests, ['2026年12月18日', '2026年12月17日']);
  assert.equal(files.get('Daily/2026年12月17日.md')!.text,
    '# 2026年12月17日\n## Agenda\n- [ ] 🎯 Inbox\n- [ ] 🎯 Today 📅 2026-12-17\n');
  assert.equal(store.entries().length, 3);
  assert.equal([...store.vaultEntries()].length, 4);
  assert.equal(template.text, '# {{date}}\n## Agenda\n');
});
