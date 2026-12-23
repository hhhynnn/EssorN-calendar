import { normalizePath, type App, type Vault } from 'obsidian';
import { chinese, t } from './labels.ts';
import { journalPeriods, type JournalOverrides, type JournalPeriod, type Settings } from './settings.ts';
import { ensureJournalFolder, journalTemplateFile, notePath, readJournalConfig, type TaskStore } from './store.ts';
import daily from '../templates/daily.zh-CN.md';
import weekly from '../templates/weekly.zh-CN.md';
import monthly from '../templates/monthly.zh-CN.md';
import yearly from '../templates/yearly.zh-CN.md';
import dailyEn from '../templates/daily.en.md';
import weeklyEn from '../templates/weekly.en.md';
import monthlyEn from '../templates/monthly.en.md';
import yearlyEn from '../templates/yearly.en.md';

export const templates = {
  day: { label: t('Daily', '日记'), icon: 'sun', name: t('Daily template.md', '每日日记模板.md'), text: chinese ? daily : dailyEn },
  week: { label: t('Weekly', '周记'), icon: 'columns-3', name: t('Weekly template.md', '每周周记模板.md'), text: chinese ? weekly : weeklyEn },
  month: { label: t('Monthly', '月记'), icon: 'calendar-days', name: t('Monthly template.md', '每月月记模板.md'), text: chinese ? monthly : monthlyEn },
  year: { label: t('Yearly', '年记'), icon: 'book-marked', name: t('Yearly template.md', '每年年度模板.md'), text: chinese ? yearly : yearlyEn },
};

export type JournalConfigs = Awaited<ReturnType<TaskStore['journalSettings']>>;
export type TemplateNames = Partial<Record<JournalPeriod, string>>;

const roots = ['00. config/template', '00.config/template'];

export function vaultFolder(value: string) {
  const folder = value.trim().replace(/\/+$/, '');
  if (!folder) return '';
  if (folder.startsWith('/') || folder.split('/').some(part => part.startsWith('.') || !part.trim())) {
    throw new Error(t('Choose a folder inside the vault.', '请填写库内的相对目录。'));
  }
  notePath(folder, 'test');
  return normalizePath(folder);
}

export function templatePath(value: string) {
  const input = value.trim(), at = input.lastIndexOf('/');
  const name = input.slice(at + 1).trim().replace(/\.md$/i, '');
  if (at === 0 || !name || name.startsWith('.') || name.endsWith('.')) {
    throw new Error(t('Enter a valid template name.', '请填写有效的模板文件名。'));
  }
  return notePath(at < 0 ? '' : vaultFolder(input.slice(0, at)), name + '.md');
}

export function resolvedTemplate(app: App, path: string) {
  try { return journalTemplateFile(app, path)?.path; }
  catch { return undefined; } // Keep broken inherited paths editable.
}

export async function templateLocation(vault: Vault, saved?: string) {
  if (saved !== undefined) return vaultFolder(saved);
  const folder = (await readJournalConfig(vault, 'templates.json'))?.folder;
  if (typeof folder === 'string' && folder.trim()) return vaultFolder(folder);
  const root = roots.find(path => vault.getFolderByPath(path)) ?? roots[0];
  return root + t('/Journal templates', '/日记模板');
}

export function needsTemplates(app: App, configs: JournalConfigs, folder: string) {
  if (journalPeriods.some(period => resolvedTemplate(app, configs[period].template))) return false;
  const dirs = [folder, ...roots, 'Templates'].filter(Boolean).map(path => path.toLowerCase() + '/');
  return !app.vault.getMarkdownFiles().some(file => dirs.some(dir => file.path.toLowerCase().startsWith(dir)));
}

export function mergeJournals(current: Settings, changes: JournalOverrides, reset?: JournalPeriod) {
  const journalOverrides = { ...current.journalOverrides };
  if (reset) delete journalOverrides[reset];
  for (const period of journalPeriods) {
    if (changes[period]) journalOverrides[period] = { ...journalOverrides[period], ...changes[period] };
  }
  return { journalOverrides, weeklyNotes: reset === 'week' ? undefined : current.weeklyNotes };
}

export function planTemplates(vault: Vault, directory: string, names: TemplateNames) {
  const folder = vaultFolder(directory);
  const entries: { period: JournalPeriod; path: string }[] = [];
  const seen = new Set<string>();
  for (const period of journalPeriods) {
    const name = names[period];
    if (name === undefined) continue;
    if (name.includes('/')) throw new Error(t('Use the folder field for subfolders.', '请在保存位置中设置子目录。'));
    const path = templatePath((folder ? folder + '/' : '') + name);
    const key = path.normalize().toLowerCase();
    if (seen.has(key) || vault.getAbstractFileByPath(path)) {
      throw new Error(t('Name already in use. Choose a different filename.', '文件名重复，请换一个名称。') + ' ' + name);
    }
    seen.add(key);
    entries.push({ period, path });
  }
  if (!entries.length) throw new Error(t('Select at least one period.', '请至少选择一个周期。'));
  return { folder, entries };
}

export async function createTemplates(vault: Vault, directory: string, names: TemplateNames,
  link: (changes: JournalOverrides, folder: string) => Promise<void>) {
  const { folder, entries } = planTemplates(vault, directory, names);
  for (const { path } of entries) {
    if (await vault.adapter.exists(path)) throw new Error(t('File already exists. ', '文件已存在。') + path);
  }
  await ensureJournalFolder(vault, folder);
  const changes: JournalOverrides = {};
  try {
    for (const { period, path } of entries) {
      const file = await vault.create(path, templates[period].text);
      changes[period] = { template: file.path };
    }
  } finally {
    // If a later file fails, keep the files already created and link only those.
    if (Object.keys(changes).length) await link(changes, folder);
  }
  return entries.length;
}
