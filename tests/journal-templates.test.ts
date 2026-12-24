import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { defaults, journalPeriods, normalizeJournalOverrides, type JournalOverrides, type Settings } from '../src/settings.ts';

const dir = fileURLToPath(new URL('../', import.meta.url));
const [bundle] = (await build({
  stdin: { contents: "export * from './src/journal-templates.ts'; export { TaskStore } from './src/store.ts';", resolveDir: dir },
  bundle: true, write: false, format: 'esm', platform: 'node', loader: { '.md': 'text' },
  plugins: [{
    name: 'journal-test-runtime',
    setup(builder) {
      builder.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian', namespace: 'mock' }));
      builder.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({ resolveDir: dir, contents: `
        export class MarkdownView {}
        export class TFile {}
        export class TFolder {}
        export const getLanguage = () => 'zh-CN', Platform = {};
        export const normalizePath = path => path;
        export const parseYaml = () => {}, getFrontMatterInfo = () => ({}), parseFrontMatterTags = () => [];
        export { default as moment } from 'moment';
      ` }));
    },
  }],
})).outputFiles;
const { TaskStore, templates, needsTemplates, templateLocation, createTemplates, mergeJournals, planTemplates } =
  await import('data:text/javascript;base64,' + Buffer.from(bundle.contents).toString('base64'));

function mock() {
  const preferences: Settings = { ...defaults };
  const files = new Map<string, { path: string; name: string; text: string }>();
  const folders = new Set<string>();
  const settings = new Map<string, object>();
  const calls: string[] = [];
  const vault = {
    configDir: '.obsidian',
    adapter: {
      exists: async (path: string) => {
        calls.push(path);
        return settings.has(path) || files.has(path);
      },
      read: async (path: string) => {
        calls.push(path);
        return JSON.stringify(settings.get(path));
      },
    },
    getFileByPath: (path: string) => files.get(path),
    getAbstractFileByPath: (path: string) => files.get(path) ?? folders.has(path),
    getMarkdownFiles: () => Array.from(files.values()),
    getFolderByPath: (path: string) => folders.has(path),
    createFolder: async (path: string) => folders.add(path),
    cachedRead: async (file: { text: string }) => file.text,
    create: async (path: string, text: string) => {
      assert.equal(files.has(path), false);
      const file = { path, name: path.split('/').at(-1)!, text };
      files.set(path, file);
      return file;
    },
  };
  const app = { vault, metadataCache: { getFirstLinkpathDest: () => null } };
  const store = new TaskStore(app, () => {}, () => preferences);
  const link = async (changes: JournalOverrides, folder: string) => {
    Object.assign(preferences, mergeJournals(preferences, changes), { templateFolder: folder });
  };
  return { app, vault, store, link, preferences, files, folders, settings, calls };
}

test('the initial template offer respects both config directory spellings, subfolders and external template settings', async () => {
  const { app, vault, store, folders, settings } = mock();
  const cfg = await store.journalSettings();
  const folder = await templateLocation(vault);
  assert.equal(folder, '00. config/template/日记模板');
  assert.equal(needsTemplates(app, cfg, folder), true);
  folders.add('00.config/template');
  assert.equal(await templateLocation(vault), '00.config/template/日记模板');
  await vault.create('00.config/template-old/a.md', '');
  assert.equal(needsTemplates(app, cfg, folder), true);
  settings.set('.obsidian/templates.json', { folder: 'My templates' });
  assert.equal(await templateLocation(vault), 'My templates');
  assert.equal(await templateLocation(vault, 'Chosen'), 'Chosen');
  await vault.create('My templates/custom.md', '');
  assert.equal(needsTemplates(app, cfg, 'My templates'), false);
  assert.equal(needsTemplates(app, { ...cfg, year: { template: 'My templates/custom' } }, folder), false);
  await vault.create('00.config/template/notes/custom.md', '');
  assert.equal(needsTemplates(app, cfg, folder), false);
});

test('four bundled templates create ready-to-edit notes without Templater or automatic checklists', async () => {
  const { vault, store, link, preferences, files } = mock();
  const names = Object.fromEntries(journalPeriods.map(period => [period, templates[period].name]));
  assert.equal(await createTemplates(vault, 'Notes/Templates', names, link), 4);
  assert.equal(preferences.templateFolder, 'Notes/Templates');
  for (const period of journalPeriods) {
    const target = await store.journalTarget('2026-12-21', period);
    assert.equal(target.config.template, 'Notes/Templates/' + names[period]);
    const file = await store.ensureJournal(target);
    assert.doesNotMatch(file.text, /<%|{{|^- \[[ x]\]/m);
    assert.match(file.text, /creation date: "\d{4}-\d{2}-\d{2} \d{2}:\d{2}"/);
  }
  assert.match(files.get('2026-12-21.md')!.text, /2026-12-20.*2026-12-22[^]*工作总结[^]*日报[^]*EssorN 日程[^]*专注记录/);
  assert.match(files.get('2026-W52.md')!.text, /2026年12月21日 ~ 2026年12月25日/);
  assert.match(files.get('2026-12.md')!.text, /本月计划/);
  assert.match(files.get('2026.md')!.text, /年度计划/);
});

test('journal settings never probe Periodic Notes, including when no overrides are configured', async () => {
  const { store, preferences, settings, calls } = mock();
  const obsolete = '.obsidian/plugins/periodic-notes/data.json';
  settings.set(obsolete, { daily: { enabled: true, folder: 'Old' } });
  settings.set('.obsidian/daily-notes.json', { folder: 'Core' });
  const defaults = await store.journalSettings();
  for (const period of journalPeriods) assert.equal(defaults[period].folder, 'Core');
  preferences.journalOverrides = { day: { folder: 'Journals' } };
  assert.equal((await store.journalSettings()).year.folder, 'Journals');
  assert.ok(!calls.includes(obsolete));
  calls.length = 0;
  preferences.journalOverrides = Object.fromEntries(journalPeriods.map(period =>
    [period, { folder: period, format: 'YYYY-MM-DD', template: period + '.md' }]));
  const own = await store.journalSettings();
  for (const period of journalPeriods) assert.equal(own[period].template, period + '.md');
  assert.ok(!calls.includes(obsolete));
  assert.ok(!calls.includes('.obsidian/daily-notes.json'));
});

test('selected fields override inherited defaults independently and can be reset per period', async () => {
  const { vault, store, settings, preferences, link } = mock();
  const daily = { folder: 'Diary', format: 'YYYY/MM/DD', template: 'Custom' };
  settings.set('.obsidian/daily-notes.json', daily);
  preferences.weeklyNotes = { folder: 'Weeks', format: 'GGGG-WW', template: 'W', showWeeks: false };
  await createTemplates(vault, 'T', { month: 'monthly', week: 'weekly' }, link);
  assert.equal((await store.journalSettings()).day.template, 'Custom');
  assert.equal((await store.weeklyNoteSettings()).folder, 'Weeks');
  assert.equal((await store.monthOptions()).showWeeks, false);
  preferences.monthSettings = { showWeeks: true };
  assert.equal((await store.monthOptions()).showWeeks, true);
  await link({ day: { template: 'T/mine.md' }, month: { folder: 'Months', format: 'YYYY年MM月' } }, 'T');
  daily.folder = 'Moved';
  preferences.journalOverrides = normalizeJournalOverrides(JSON.parse(JSON.stringify(preferences.journalOverrides)));
  const cfg = await store.journalSettings();
  assert.equal(cfg.day.folder, 'Moved');
  assert.equal(cfg.day.template, 'T/mine.md');
  assert.equal(cfg.month.template, 'T/monthly.md');
  assert.equal((await store.journalTarget('2027-03-17', 'month')).path, 'Months/2027年03月.md');
  Object.assign(preferences, mergeJournals(preferences, {}, 'day'));
  assert.equal((await store.journalSettings()).day.template, 'Custom');
  assert.equal((await store.journalSettings()).month.folder, 'Months');
});

test('generation rejects duplicate names, existing files and unsafe paths before any write', async () => {
  const { vault, files, folders, link } = mock();
  await vault.create('Existing/year.md', 'do not overwrite');
  for (const name of ['../name', '.md', 'a/b', 'name*', 'a\\b']) {
    assert.throws(() => planTemplates(vault, 'T', { day: name }));
  }
  for (const folder of ['../T', '/outside', '.obsidian', 'nested/../T']) {
    assert.throws(() => planTemplates(vault, folder, { day: 'x' }));
  }
  assert.throws(() => planTemplates(vault, 'T', {}));
  assert.throws(() => planTemplates(vault, 'T', { day: 'abc', year: 'Abc.md' }));
  await assert.rejects(createTemplates(vault, 'Existing', { month: 'm', year: 'year.md' }, link));
  assert.equal(files.size, 1);
  assert.equal(folders.size, 0);
  assert.equal(files.get('Existing/year.md')!.text, 'do not overwrite');
});

test('partial failure links only the files actually created', async () => {
  const { vault, link, preferences } = mock();
  const create = vault.create;
  vault.create = async (path, text) => {
    if (path === 'T/second.md') throw new Error('write failed');
    return create(path, text);
  };
  await assert.rejects(createTemplates(vault, 'T', { day: 'first', year: 'second' }, link), /write failed/);
  assert.deepEqual(preferences.journalOverrides, { day: { template: 'T/first.md' } });
});
