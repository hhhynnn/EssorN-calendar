import { FuzzySuggestModal, Modal, Notice, setIcon, type App } from 'obsidian';
import { t } from './labels.ts';
import { action } from './label-preview.ts';
import { journalPeriods, type JournalFields, type JournalOverrides, type JournalPeriod, type Settings } from './settings.ts';
import { journalName, notePath, type TaskStore } from './store.ts';
import { dateKey, weekStart } from './time.ts';
import { createTemplates, needsTemplates, planTemplates, resolvedTemplate, templateLocation, templatePath, templates,
  vaultFolder, type JournalConfigs, type TemplateNames } from './journal-templates.ts';

interface Host {
  app: App;
  preferences: Settings;
  store: TaskStore;
  saveJournals(changes: JournalOverrides, folder?: string, reset?: JournalPeriod): Promise<void>;
}

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const rootLabel = t('Vault root', '库根目录');
const folderLabel = t('Default template folder', '默认模板目录');
const fileLabel = t('Template file', '模板文件');
const formatLabel = t('Filename format', '文件名格式');
const directoryLabel = t('Note folder', '笔记目录');

class PathPicker extends FuzzySuggestModal<string> {
  constructor(app: App, private folders: boolean, private choose: (path: string) => void, private preferred?: string) {
    super(app);
    this.setPlaceholder(folders ? t('Find a folder', '搜索库内目录') : t('Find a template note', '搜索模板笔记'));
  }
  getItems() {
    const { vault } = this.app;
    if (this.folders) return ['', ...vault.getAllFolders().map(item => item.path)];
    const preferred: string[] = [], others: string[] = [];
    for (const file of vault.getMarkdownFiles()) {
      const inFolder = this.preferred ? file.path.startsWith(this.preferred + '/') : !file.path.includes('/');
      (inFolder ? preferred : others).push(file.path);
    }
    return preferred.concat(others);
  }
  getItemText(path: string) { return path || rootLabel; }
  onChooseItem(path: string) { this.choose(path); }
}

function smallButton(parent: HTMLElement, label: string, icon: string, fn: () => void) {
  const button = parent.createEl('button', { cls: 'clickable-icon ecn-j-icon', attr: { type: 'button', 'aria-label': label } });
  setIcon(button, icon);
  button.addEventListener('click', fn);
  return button;
}

function pathField(parent: HTMLElement, app: App, caption: string, value: string, folders: boolean,
  change: (path: string) => void) {
  const field = parent.createDiv({ cls: 'ecn-j-field' });
  const input = field.createEl('input', { type: 'text', value, placeholder: folders ? rootLabel : fileLabel,
    attr: { 'aria-label': caption, spellcheck: 'false' } });
  const commit = () => change(input.value.trim());
  input.addEventListener('change', commit);
  smallButton(field, t('Browse ', '选择') + caption, 'folder-open', () => {
    new PathPicker(app, folders, path => { input.value = path; commit(); }).open();
  });
  return input;
}

class GenerateTemplates extends Modal {
  constructor(private host: Host, private folder: string, private periods: readonly JournalPeriod[], private first: boolean,
    private done?: () => void, private copy = false) { super(host.app); }

  onOpen() {
    const { contentEl: body, first, periods } = this;
    this.modalEl.addClass('ecn-j-dialog');
    this.setTitle(first ? t('Create journal templates?', '要生成日记模板吗？') :
      this.copy ? t('New templates', '新建模板') : t('Create missing templates', '补齐缺失的模板'));
    const icon = this.titleEl.createSpan();
    setIcon(icon, 'calendar-check');
    this.titleEl.prepend(icon);
    body.createEl('p', { cls: 'ecn-j-sub', text: first
      ? t('The template folder is empty. Choose the periods to set up for new notes.', '模板目录为空。选择需要的周期，创建笔记时就能自动套用对应模板。')
      : t('Choose periods and edit filenames. New notes will use the selected templates.', '勾选需要的周期，可直接修改文件名。生成后对应周期会使用新模板。') });
    const caption = t('Save templates in', '模板保存位置');
    body.createDiv({ cls: 'ecn-j-caption', text: caption });
    const directory = pathField(body, this.app, caption, this.folder, true, () => validate());
    const list = body.createDiv({ cls: 'ecn-j-table' });
    const rows = periods.map((period, index) => {
      const { name, label } = templates[period];
      const row = list.createDiv({ cls: 'ecn-j-option' });
      const choice = row.createEl('label');
      const check = choice.createEl('input', { type: 'checkbox' });
      check.checked = !this.copy || index === 0;
      choice.createSpan({ text: label });
      let value = name;
      for (let n = 2; this.app.vault.getAbstractFileByPath(notePath(this.folder, value)); n++) {
        value = name.slice(0, -3) + ' ' + n + '.md';
      }
      const input = row.createEl('input', { type: 'text', value, attr: { 'aria-label': label + ' ' + fileLabel } });
      return { period, check, input, row };
    });
    const message = body.createDiv({ cls: 'ecn-j-sub', attr: { 'aria-live': 'polite' } });
    const actions = body.createDiv({ cls: 'modal-button-container ecn-dialog-actions' });
    action(actions, first ? t('Maybe later', '稍后再说') : t('Cancel', '取消'), () => this.close());
    const save = action(actions, '', () => { void submit(); }, 'mod-cta');
    let busy = false;
    const validate = () => {
      const names: TemplateNames = {};
      for (const { period, check, input, row } of rows) {
        row.toggleClass('is-selected', check.checked);
        input.disabled = !check.checked;
        if (check.checked) names[period] = input.value;
      }
      const count = Object.keys(names).length;
      save.setText(t('Create ' + count + (count === 1 ? ' template' : ' templates'), '生成 ' + count + ' 个模板'));
      try {
        planTemplates(this.app.vault, directory.value, names);
        message.removeClass('is-error');
        message.setText(t('Existing files are preserved. You can change templates in settings.', '保留已有文件，之后可在设置中更换模板。'));
        save.disabled = busy;
        return names;
      } catch (error) {
        message.addClass('is-error');
        message.setText(errorText(error));
        save.disabled = true;
      }
    };
    const submit = async () => {
      if (busy) return;
      const names = validate();
      if (!names) return;
      busy = true;
      body.inert = true;
      try {
        const count = await createTemplates(this.app.vault, directory.value, names,
          (changes, folder) => this.host.saveJournals(changes, folder));
        this.close();
        new Notice(t('Journal templates created and linked. ' + count, '已生成并关联 ' + count + ' 个模板。'));
      } catch (error) {
        busy = false;
        body.inert = false;
        validate();
        message.addClass('is-error');
        message.setText(errorText(error));
        new Notice(errorText(error));
      } finally { this.done?.(); }
    };
    body.addEventListener('input', validate);
    validate();
  }
}

export async function firstTemplateDialog(host: Host) {
  const folder = await templateLocation(host.app.vault, host.preferences.templateFolder);
  const configs = await host.store.journalSettings();
  if (needsTemplates(host.app, configs, folder)) return new GenerateTemplates(host, folder, journalPeriods, true);
}

export class JournalPanel {
  private version = 0;
  private editing?: JournalPeriod;
  constructor(private host: Host, private root: HTMLElement) {}

  dispose() { this.version++; }

  async load() {
    const request = ++this.version;
    const { app, store, preferences } = this.host;
    try {
      const [folder, configs] = await Promise.all([templateLocation(app.vault, preferences.templateFolder), store.journalSettings()]);
      if (request === this.version) this.render(folder, configs);
    } catch (error) {
      if (request === this.version) this.root.setText(errorText(error));
    }
  }

  private render(folder: string, configs: JournalConfigs) {
    const { root, host } = this;
    const { app, preferences } = host;
    root.empty();
    const bar = root.createDiv({ cls: 'ecn-j-top' });
    const heading = bar.createDiv();
    heading.createDiv({ cls: 'ecn-j-title', text: t('Journal templates', '日记模板'), attr: { role: 'heading', 'aria-level': '3' } });
    heading.createDiv({ cls: 'ecn-j-sub', text: t('Manage templates and note folders for each period.', '集中管理四种笔记的模板和保存目录。') });
    const missing = () => journalPeriods.filter(p => !resolvedTemplate(app, configs[p].template));
    const add = action(bar, '', () => {
      const absent = missing();
      new GenerateTemplates(host, folder, absent.length ? absent : journalPeriods, false, () => { void this.load(); }, !absent.length).open();
    }, 'mod-cta', 'plus');
    const directory = root.createDiv({ cls: 'ecn-j-destination' });
    const title = directory.createDiv();
    title.createDiv({ cls: 'ecn-j-caption', text: folderLabel });
    title.createDiv({ cls: 'ecn-j-sub', text: t('Only for new templates. Existing files stay in place.', '只用于新建模板，已有文件保留原位。') });
    const report = (error: unknown) => { new Notice(errorText(error)); void this.load(); };
    const input = pathField(directory, app, folderLabel, folder, true, path => {
      try {
        folder = vaultFolder(path);
        input.value = folder;
        void host.saveJournals({}, folder).catch(report);
      } catch (error) { report(error); }
    });

    const table = root.createDiv({ cls: 'ecn-j-table' });
    const cap = table.createDiv({ cls: 'ecn-j-row ecn-j-cap' });
    for (const label of [t('Period', '周期'), fileLabel, directoryLabel, t('Edit', '设置')]) cap.createSpan({ text: label });
    const summary = root.createDiv({ cls: 'ecn-j-summary' });
    setIcon(summary.createSpan(), 'info');
    const status = summary.createSpan();
    const refresh = () => {
      const absent = missing();
      const count = absent.length;
      add.lastElementChild!.setText(count ? t('Create missing (' + count + ')', '补齐 ' + count + ' 个模板') : t('New templates', '新建模板'));
      if (count) {
        const list = absent.map(p => templates[p].label).join(t(', ', '、'));
        status.setText(t(list + ' missing. Create and link just the missing templates.', list + '尚未配置有效模板。补齐后会自动关联新模板，已有模板保持不变。'));
      } else status.setText(t('All four templates are linked. Use the pencil to edit filenames.', '四种模板均已配置。点击铅笔可调整文件名格式。'));
    };
    for (const period of journalPeriods) {
      const config = configs[period];
      const { label, icon } = templates[period];
      const row = table.createDiv({ cls: 'ecn-j-row' });
      const periodEl = row.createDiv({ cls: 'ecn-j-period' });
      setIcon(periodEl.createSpan(), icon);
      periodEl.createSpan({ text: label });
      let pathInput: HTMLInputElement | undefined;
      let preview: HTMLElement | undefined;
      let reset: HTMLButtonElement | undefined;
      const update = (changes: Partial<JournalFields>) => {
        Object.assign(config, changes);
        if (reset) reset.disabled = false;
        void host.saveJournals({ [period]: changes }).catch(report);
      };
      const fileButton = row.createEl('button', { cls: 'ecn-j-file', attr: { type: 'button' } });
      const fileIcon = fileButton.createSpan();
      const fileText = fileButton.createSpan();
      setIcon(fileButton.createSpan(), 'chevron-down');
      const showFile = () => {
        const resolved = resolvedTemplate(app, config.template);
        fileButton.toggleClass('is-missing', !resolved);
        setIcon(fileIcon, resolved ? 'file-text' : 'alert-circle');
        fileText.setText(resolved?.split('/').pop() ?? (config.template ? t('File not found', '文件缺失') : t('Select template', '未选择模板')));
        fileButton.setAttribute('aria-label', label + ' · ' + (resolved || config.template || fileLabel));
        if (pathInput) pathInput.value = resolved ?? config.template;
      };
      const setTemplate = (path: string) => {
        try {
          const template = path ? templatePath(path) : '';
          if (template !== config.template) update({ template });
          showFile();
          refresh();
        } catch (error) { report(error); }
      };
      fileButton.addEventListener('click', () => new PathPicker(app, false, setTemplate, folder).open());
      const folderInput = pathField(row, app, label + ' ' + directoryLabel, config.folder, true, path => {
        try {
          folderInput.value = vaultFolder(path);
          update({ folder: folderInput.value });
          showPreview(config.format);
        } catch (error) { report(error); }
      });
      const expanded = this.editing === period;
      const edit = smallButton(row, t('Edit ', '编辑') + label, expanded ? 'x' : 'pencil', () => {
        this.editing = expanded ? undefined : period;
        void this.load();
      });
      edit.setAttribute('aria-expanded', String(expanded));
      const showPreview = (format: string) => {
        if (!preview) return true;
        try {
          if (!format.trim()) throw new Error(t('Enter a filename format.', '请填写文件名格式。'));
          const today = dateKey(new Date());
          const day = config.month ? weekStart(today, config.month.rule) : period === 'year' ? today.slice(0, 4) + '-01-01'
            : period === 'month' ? today.slice(0, 7) + '-01' : today;
          const name = journalName(day, { ...config, format });
          const path = notePath(config.folder, name);
          preview.setText(t('Example  ', '生成示例　') + path);
          preview.removeClass('is-error');
          return true;
        } catch (error) {
          preview.setText(errorText(error));
          preview.addClass('is-error');
          return false;
        }
      };
      if (expanded) {
        const extra = table.createDiv({ cls: 'ecn-j-extra' });
        const file = extra.createDiv();
        const caption = t('Template path', '模板路径');
        file.createDiv({ cls: 'ecn-j-caption', text: caption });
        pathInput = pathField(file, app, caption, config.template, false, setTemplate);
        const format = extra.createDiv();
        format.createDiv({ cls: 'ecn-j-caption', text: formatLabel });
        const pattern = format.createEl('input', { type: 'text', value: config.format, attr: { 'aria-label': label + ' ' + formatLabel } });
        pattern.addEventListener('input', () => showPreview(pattern.value));
        pattern.addEventListener('change', () => {
          const value = pattern.value.trim();
          if (showPreview(value)) update({ format: value });
          else { pattern.value = config.format; showPreview(config.format); }
        });
        const bottom = extra.createDiv({ cls: 'ecn-j-bottom' });
        preview = bottom.createDiv({ cls: 'ecn-j-sub' });
        reset = action(bottom, t('Restore defaults', '恢复默认'), () => {
          void host.saveJournals({}, undefined, period).then(() => this.load()).catch(report);
        }, 'ecn-j-reset');
        reset.disabled = !preferences.journalOverrides?.[period] && !(period === 'week' && preferences.weeklyNotes);
        showPreview(config.format);
      }
      showFile();
    }
    refresh();
  }
}
