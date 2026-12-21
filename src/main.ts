import { Notice, Plugin, PluginSettingTab, TFile, moment } from 'obsidian';
import type { App, Events, SettingDefinition, SettingDefinitionItem } from 'obsidian';
import { chinese, t } from './labels.ts';
import { defaultLabels, defaults, formatLabels, normalizeLabels, normalizeMonthSettings, normalizeTaskPrefix, normalizeWeeklyNotes, parseLabelText, saneRange, usualRange, weekdays } from './settings.ts';
import type { MonthSettings, Settings, TimelineLabel, WeekStart, WeeklyNoteSettings } from './settings.ts';
import { legacyTaskMarker, TaskStore } from './store.ts';
import { CalendarView } from './timeline.ts';
import { calendarKinds, CalendarSidebar, viewTypes, type CalendarKind } from './sidebar.ts';
import type { DateKey, Range } from './time.ts';

export default class EssorNCalendar extends Plugin {
  preferences: Settings = { ...defaults };
  store!: TaskStore;
  private sidebar!: CalendarSidebar;
  private settingsWrite = Promise.resolve();

  async onload() {
    const saved = await this.loadData() as Partial<Settings> | null;
    const savedPrefix = typeof saved?.taskPrefix === 'string' ? saved.taskPrefix : undefined;
    const marker = savedPrefix === undefined ? await legacyTaskMarker(this.app.vault) : undefined;
    const range = saneRange(saved?.range) ?? defaults.range;
    this.preferences = {
      range,
      usual: usualRange(saved?.usual, range),
      heading: typeof saved?.heading === 'string' ? saved.heading : defaults.heading,
      labels: normalizeLabels(saved?.labels) ?? defaultLabels(chinese),
      weeklyNotes: normalizeWeeklyNotes(saved?.weeklyNotes),
      monthSettings: normalizeMonthSettings(saved?.monthSettings),
      taskPrefix: normalizeTaskPrefix(savedPrefix ?? marker?.taskPrefix),
      showTaskPrefix: (saved?.showTaskPrefix ?? marker?.showTaskPrefix) !== false,
    };
    if (marker?.taskPrefix !== undefined) {
      const { taskPrefix, showTaskPrefix } = this.preferences;
      await this.saveData({ ...saved, taskPrefix, showTaskPrefix })
        .catch((error: unknown) => console.error('EssorN Calendar could not import the task prefix.', error));
    }
    this.store = new TaskStore(this.app, () => this.refresh('notes'), () => this.preferences);
    const workspaceEvents: Events = this.app.workspace;
    this.registerEvent(workspaceEvents.on('periodic-notes:settings-updated', () => this.refresh('journal-settings')));
    this.sidebar = new CalendarSidebar(this.app.workspace);
    for (const kind of calendarKinds) {
      this.registerView(viewTypes[kind], (leaf) => new CalendarView(leaf, {
        store: this.store,
        settings: this.preferences,
        setHours: (range, usual) => this.setHours(range, usual),
        setLabels: (labels) => this.setLabels(labels),
        syncDay: day => { void this.syncDay(kind, day).catch(showError); },
      }, kind));
    }
    this.registerHoverLinkSource(viewTypes.month, { display: 'EssorN Calendar', defaultMod: true });
    this.addRibbonIcon('calendar-clock', t('Open EssorN Calendar', '打开 EssorN Calendar'), () => this.sidebar.openBoth().catch(showError));
    this.addCommand({ id: 'open-month', name: t('Open month calendar', '打开月历'), callback: () => this.reveal('month').catch(showError) });
    this.addCommand({ id: 'open-timeline', name: t('Open timeline', '打开时间线'), callback: () => this.reveal('timeline').catch(showError) });
    this.addCommand({ id: 'add-task', name: t('Add a timeline task', '添加时间线任务'),
      callback: () => this.reveal('timeline').then(view => view?.addTask()).catch(showError) });
    this.addCommand({ id: 'open-current-week', name: t('Open this week’s note', '打开本周周记'),
      callback: () => this.openCurrentWeek().catch(showError) });
    this.addCommand({ id: 'reveal-journal', name: t('Reveal the active note in the month calendar', '在月历定位当前笔记'),
      callback: () => {
        const file = this.app.workspace.getActiveFile();
        if (file) void this.reveal('month').then(view => view?.revealActiveJournal(file)).catch(showError);
      },
    });
    this.addSettingTab(new CalendarSettings(this.app, this));
    this.app.workspace.onLayoutReady(() => {
      const read = (file: TFile) => { void this.store.refresh(file).catch((failure: unknown) => console.error('EssorN Calendar could not read a note.', failure)); };
      this.registerEvent(this.app.vault.on('create', (file) => { if (file instanceof TFile) read(file); }));
      this.registerEvent(this.app.vault.on('modify', (file) => { if (file instanceof TFile) read(file); }));
      this.registerEvent(this.app.vault.on('delete', (file) => this.store.remove(file.path)));
      this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
        this.store.remove(oldPath);
        if (file instanceof TFile) read(file);
        else void this.store.load();
      }));
      void this.store.load();
      // A hot reload may still be restoring the old leaf when the layout is already ready.
      const frame = window.requestAnimationFrame(() => { void this.splitLegacyView().catch(showError); });
      this.register(() => window.cancelAnimationFrame(frame));
    });
  }

  onunload() { this.store?.clear(); }

  private setHours(range: Range, usual: Range) {
    return this.saveSettings({ range, usual });
  }

  setHeading(heading: string) {
    return this.saveSettings({ heading });
  }

  async setLabels(labels: TimelineLabel[]) {
    await this.saveSettings({ labels });
    this.refresh();
  }

  async setWeeklyNotes(weeklyNotes: WeeklyNoteSettings | undefined) {
    await this.saveSettings({ weeklyNotes: normalizeWeeklyNotes(weeklyNotes) });
    this.refresh('journal-settings');
  }

  async setMonthSettings(changes: Partial<MonthSettings>) {
    await this.saveSettings((saved) => ({ monthSettings: normalizeMonthSettings({ ...saved.monthSettings, ...changes }) }));
    this.refresh('journal-settings');
  }

  async setTaskMarker(changes: Pick<Settings, 'taskPrefix' | 'showTaskPrefix'>) {
    await this.saveSettings(changes);
    this.refresh();
  }

  private saveSettings(update: Partial<Settings> | ((saved: Settings) => Partial<Settings>)) {
    const write = this.settingsWrite.catch(() => {}).then(async () => {
      const changes = typeof update === 'function' ? update(this.preferences) : update;
      await this.saveData({ ...this.preferences, ...changes });
      Object.assign(this.preferences, changes);
    });
    this.settingsWrite = write;
    return write;
  }

  private async splitLegacyView() {
    const timeline = this.sidebar.right('timeline');
    if (!timeline || this.sidebar.right('month')) return;
    const tab = timeline.view instanceof CalendarView ? timeline.view.legacyTab : timeline.getViewState().state?.tab;
    if (tab !== 'month' && tab !== 'timeline') return;
    const showMonth = tab === 'month' && timeline.view.containerEl.isShown();
    const month = await this.sidebar.ensure('month');
    // Drop the old combined view's saved tab even when its contents were deferred.
    await timeline.loadIfDeferred();
    if (showMonth) await this.app.workspace.revealLeaf(month);
    this.app.workspace.requestSaveLayout();
  }

  private async reveal(kind: CalendarKind) {
    const leaf = await this.sidebar.ensure(kind);
    await this.app.workspace.revealLeaf(leaf);
    return leaf.view instanceof CalendarView ? leaf.view : undefined;
  }

  private async openCurrentWeek() {
    const current = calendarKinds.map(kind => this.sidebar.right(kind)?.view).find(view => view instanceof CalendarView);
    const calendar = current ?? await this.reveal('month');
    await calendar?.openCurrentWeek();
  }

  private async syncDay(from: CalendarKind, day: DateKey) {
    const other = this.sidebar.right(from === 'month' ? 'timeline' : 'month');
    if (!other) return;
    if (other.isDeferred) await other.loadIfDeferred();
    if (other.view instanceof CalendarView) other.view.selectDay(day);
  }

  private refresh(reason: 'layout' | 'notes' | 'journal-settings' = 'layout') {
    if (reason === 'journal-settings') this.store.cancelJournalOpen();
    for (const kind of calendarKinds) {
      for (const leaf of this.app.workspace.getLeavesOfType(viewTypes[kind])) {
        if (!(leaf.view instanceof CalendarView)) continue;
        if (reason === 'journal-settings') leaf.view.refreshJournalSettings();
        else leaf.view.refresh(reason);
      }
    }
  }
}

function showError(error: unknown) {
  new Notice(error instanceof Error ? error.message : String(error));
}

class CalendarSettings extends PluginSettingTab {
  constructor(app: App, private plugin: EssorNCalendar) { super(app, plugin); }

  getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      {
        name: t('Daily note task section', '日记任务章节'),
        desc: t('An optional Markdown heading or an existing comment marker. New tasks go beneath it. Leave blank to append to the daily note.',
          '可填写 Markdown 标题或现有的注释标记。新任务写在该章节下，留空则追加到日记末尾。'),
        render: (setting) => {
          setting.addText((text) => {
            text.setPlaceholder('## Agenda').setValue(this.plugin.preferences.heading);
            text.inputEl.addEventListener('change', () => {
              void this.plugin.setHeading(text.getValue().trim()).catch((error: unknown) => {
                new Notice(error instanceof Error ? error.message : String(error));
              });
            });
          });
        },
      },
      {
        name: t('Timeline task prefix', '时间线任务前缀'),
        desc: t('Show only checkboxes whose text begins with this prefix. New timeline tasks get the prefix. Leave blank to show all tasks.',
          '只显示以此前缀开头的复选项，新建时间线任务时自动添加此前缀。留空可显示全部任务。'),
        render: (setting) => {
          setting.addText((field) => {
            field.setValue(this.plugin.preferences.taskPrefix ?? '').setPlaceholder('🎯');
            field.inputEl.addEventListener('change', () => {
              const taskPrefix = normalizeTaskPrefix(field.getValue());
              void this.plugin.setTaskMarker({ taskPrefix }).catch((error: unknown) => this.settingError(error));
            });
          });
        },
      },
      {
        name: t('Show prefix on task cards', '在任务卡片上显示前缀'),
        render: (setting) => {
          setting.addToggle((field) => field.setValue(this.plugin.preferences.showTaskPrefix !== false).onChange((showTaskPrefix) =>
            this.plugin.setTaskMarker({ showTaskPrefix }).catch((error: unknown) => this.settingError(error))));
        },
      },
      {
        name: t('Timeline labels', '时间线标签'),
        desc: t('Enter one tag and its hex color per line, separated by a space.', '每行填写一个标签和十六进制颜色，中间用空格分隔。'),
        render: (setting) => {
          setting.addTextArea((field) => {
            field.setValue(formatLabels(this.plugin.preferences.labels ?? defaultLabels(chinese)));
            field.inputEl.rows = 4;
            field.inputEl.addEventListener('change', () => {
              const input = field.getValue();
              const labels = parseLabelText(input);
              if (!labels) {
                new Notice(t('Enter a tag and a color such as #task #557FBA on each line.', '请按「#任务 #557FBA」的格式每行填写一个标签。'));
                return;
              }
              void this.plugin.setLabels(labels).then(() => {
                if (field.getValue() === input) field.setValue(formatLabels(labels));
              }).catch((error: unknown) => {
                new Notice(error instanceof Error ? error.message : String(error));
              });
            });
          });
        },
      },
      {
        type: 'group',
        heading: t('Month calendar', '月历'),
        items: [...this.monthDefinitions(), ...this.weeklyDefinitions()],
      },
    ];
  }

  private monthDefinitions(): SettingDefinition[] {
    const inherit = t('Follow Calendar', '沿用 Calendar');
    const saved = () => this.plugin.preferences.monthSettings;
    return [
      {
        name: t('Words per dot', '每个圆点的字数'),
        desc: t('Use 0 to hide solid dots. Leave blank to use Calendar settings or the default of 250.',
          '设为 0 可隐藏实心圆点。留空时沿用 Calendar 设置，缺省值为 250。'),
        render: (setting) => {
          setting.addText((field) => {
            const read = () => saved()?.wordsPerDot?.toString() ?? '';
            field.inputEl.type = 'number';
            field.inputEl.min = '0';
            field.inputEl.step = 'any';
            field.setValue(read()).setPlaceholder(inherit);
            field.inputEl.addEventListener('change', () => {
              if (!field.inputEl.validity.valid) {
                field.setValue(read());
                new Notice(t('Enter zero or a positive number.', '请输入零或正数。'));
                return;
              }
              const text = field.getValue();
              const wordsPerDot = text === '' ? undefined : Number(text);
              void this.plugin.setMonthSettings({ wordsPerDot }).catch((error: unknown) => {
                field.setValue(read());
                this.settingError(error);
              });
            });
          });
        },
      },
      {
        name: t('First day of the week', '每周起始日'),
        desc: t('Applies to the month grid and localized week numbers in weekly notes. ISO formats retain ISO numbering.',
          '用于月历排列和周记中的本地周数。ISO 周格式继续使用 ISO 编号。'),
        render: (setting) => {
          setting.addDropdown((field) => {
            field.addOption('', inherit).addOption('locale', t('Locale default', '按语言默认设置'));
            const labels = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
            weekdays.forEach((day, index) => field.addOption(day, t(day[0].toUpperCase() + day.slice(1), labels[index])));
            field.setValue(saved()?.weekStart ?? '').onChange((value) =>
              this.plugin.setMonthSettings({ weekStart: value ? value as WeekStart : undefined }).catch((error: unknown) => {
                field.setValue(saved()?.weekStart ?? '');
                this.settingError(error);
              }));
          });
        },
      },
      {
        name: t('Month calendar language', '月历显示语言'),
        render: (setting) => {
          setting.addDropdown((field) => {
            field.addOption('', inherit).addOption('system-default', t('Obsidian language', '使用 Obsidian 语言'));
            for (const locale of moment.locales().sort()) {
              if (normalizeMonthSettings({ locale })?.locale === locale) field.addOption(locale, locale);
            }
            field.setValue(saved()?.locale ?? '').onChange((value) =>
              this.plugin.setMonthSettings({ locale: value || undefined }).catch((error: unknown) => {
                field.setValue(saved()?.locale ?? '');
                this.settingError(error);
              }));
          });
        },
      },
    ];
  }

  private weeklyDefinitions(): SettingDefinition[] {
    const saved = this.plugin.preferences.weeklyNotes;
    const configure: SettingDefinition = {
      name: t('Configure weekly notes in EssorN Calendar', '在 EssorN Calendar 中设置周记'),
      desc: t('When off, the month calendar uses the weekly settings from Periodic Notes or Calendar, if available.',
        '关闭时，月历沿用 Periodic Notes 或 Calendar 中已有的周记设置。'),
      render: (setting) => {
        setting.addToggle((field) => field.setValue(saved !== undefined).onChange(async (enabled) => {
          field.setDisabled(true);
          try {
            const next = enabled ? await this.plugin.store.weeklyNoteSettings() : undefined;
            await this.plugin.setWeeklyNotes(next);
            this.update();
          } catch (error) {
            field.setValue(this.plugin.preferences.weeklyNotes !== undefined);
            this.settingError(error);
          } finally {
            field.setDisabled(false);
          }
        }));
      },
    };
    if (!saved) return [configure];

    const settings = { ...saved };
    const update = (changes: Partial<WeeklyNoteSettings>) => {
      Object.assign(settings, changes);
      return this.plugin.setWeeklyNotes({ ...settings }).catch((error: unknown) => this.settingError(error));
    };
    const textSetting = (key: 'folder' | 'format' | 'template', name: string, desc: string, placeholder: string): SettingDefinition => ({
      name, desc,
      render: (setting) => {
        setting.addText((field) => {
          field.setValue(settings[key]).setPlaceholder(placeholder);
          field.inputEl.addEventListener('change', () => { void update({ [key]: field.getValue() }); });
        });
      },
    });
    return [
      configure,
      textSetting('folder', t('Weekly note folder', '周记目录'),
        t('Vault-relative folder. Leave blank to use the vault root.', '填写库内目录路径。留空则存到库根目录。'), 'Weekly'),
      textSetting('format', t('Weekly note format', '周记文件名格式'),
        t('Moment date format. Use slashes for subfolders.', '使用 Moment 日期格式，可用斜杠指定子目录。'), 'GGGG-[W]WW'),
      textSetting('template', t('Weekly note template', '周记模板'),
        t('Path to the template note. Leave blank to create an empty note.', '填写模板笔记路径。留空则创建空白周记。'), 'Templates/Weekly.md'),
      {
        name: t('Show week numbers', '显示周数'),
        render: (setting) => {
          setting.addToggle((field) => field.setValue(settings.showWeeks).onChange((showWeeks) => update({ showWeeks })));
        },
      },
    ];
  }

  private settingError(error: unknown) {
    new Notice(error instanceof Error ? error.message : String(error));
  }
}
