import { EditorState } from '@codemirror/state';
import { MarkdownRenderChild, Notice, Plugin, PluginSettingTab, TFile, editorInfoField, moment } from 'obsidian';
import type { App, SettingDefinition, SettingDefinitionItem } from 'obsidian';
import { chinese, t } from './labels.ts';
import { defaultLabels, defaults, normalizeJournalOverrides, normalizeLabels, normalizeMonthSettings, normalizeTaskPrefix, normalizeWeeklyNotes, saneRange, usualRange, weekdays } from './settings.ts';
import type { JournalOverrides, JournalPeriod, MonthSettings, Settings, TimelineLabel, WeekStart } from './settings.ts';
import { legacyTaskMarker, TaskStore } from './store.ts';
import { normalizeCompletionFilter } from './todos.ts';
import { firstTemplateDialog, JournalPanel } from './journal-settings.ts';
import { mergeJournals } from './journal-templates.ts';
import { TimelineLabelsDialog } from './label-dialog.ts';
import { CalendarView } from './timeline.ts';
import { calendarKinds, CalendarSidebar, parallelViewType, viewTypes, type CalendarKind } from './sidebar.ts';
import type { Mode } from './planner-tools.ts';
import { dayWidth } from './timeline-layout.ts';
import { FocusController } from './pomodoro/controller.ts';
import { renderFocusNotes } from './pomodoro/note.ts';
import { displayTaskTitle } from './task-title.ts';
import { isDone, parseTasks } from './markdown.ts';
import { checkboxTransaction } from './note-checkbox.ts';
import { notePreview } from './note-preview.ts';
import { noteCheckbox, renderNoteAgenda } from './note-render.ts';
import type { Entry } from './layout.ts';
import { ParallelView } from './parallel.ts';
import { maxHour } from './parallel-layout.ts';
import type { DateKey, Range } from './time.ts';

function rowLimit(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export default class EssorNCalendar extends Plugin {
  preferences: Settings = { ...defaults };
  store!: TaskStore;
  focus!: FocusController;
  private sidebar!: CalendarSidebar;
  private settingsWrite = Promise.resolve();

  async onload() {
    const saved = await this.loadData() as Partial<Settings> | null;
    const savedPrefix = typeof saved?.taskPrefix === 'string' ? saved.taskPrefix : undefined;
    const marker = savedPrefix === undefined ? await legacyTaskMarker(this.app.vault) : undefined;
    const range = saneRange(saved?.range) ?? defaults.range;
    this.preferences = {
      allDayOrder: saved?.allDayOrder,
      timelineLayout: saved?.timelineLayout === 'lanes' ? 'lanes' : 'list',
      timelineDayWidth: dayWidth(saved?.timelineDayWidth),
      parallelReturnTop: typeof saved?.parallelReturnTop === 'number' && Number.isFinite(saved.parallelReturnTop)
        ? Math.max(0, saved.parallelReturnTop) : undefined,
      weekHourHeight: saved?.weekHourHeight === 'fit' || (typeof saved?.weekHourHeight === 'number' &&
        saved.weekHourHeight > 0 && saved.weekHourHeight <= maxHour) ? saved.weekHourHeight : undefined,
      weekAllDayRows: rowLimit(saved?.weekAllDayRows),
      sidebarAllDayRows: rowLimit(saved?.sidebarAllDayRows),
      sidebarAllDayLevel: saved?.sidebarAllDayLevel === 1 || saved?.sidebarAllDayLevel === 3 ? saved.sidebarAllDayLevel : 2,
      sidebarTodoFilter: saved?.sidebarTodoFilter === 'all' || saved?.sidebarTodoFilter === 'done' ? saved.sidebarTodoFilter : 'pending',
      sidebarCompletionFilter: normalizeCompletionFilter(saved?.sidebarCompletionFilter),
      range,
      usual: usualRange(saved?.usual, range),
      heading: typeof saved?.heading === 'string' ? saved.heading : defaults.heading,
      labels: normalizeLabels(saved?.labels) ?? defaultLabels(chinese),
      weeklyNotes: normalizeWeeklyNotes(saved?.weeklyNotes),
      journalOverrides: normalizeJournalOverrides(saved?.journalOverrides),
      templateFolder: typeof saved?.templateFolder === 'string' ? saved.templateFolder : undefined,
      // Older installations have settings but no onboarding flag.
      templatePromptSeen: saved?.templatePromptSeen ?? (!!saved && Object.keys(saved).length > 0),
      monthSettings: normalizeMonthSettings(saved?.monthSettings),
      taskPrefix: normalizeTaskPrefix(savedPrefix ?? marker?.taskPrefix),
      showTaskPrefix: (saved?.showTaskPrefix ?? marker?.showTaskPrefix) !== false,
      confirmTaskDeletion: saved?.confirmTaskDeletion !== false,
    };
    if (marker?.taskPrefix !== undefined) {
      const { taskPrefix, showTaskPrefix } = this.preferences;
      await this.saveData({ ...saved, taskPrefix, showTaskPrefix })
        .catch((error: unknown) => console.error('EssorN Calendar could not import the task prefix.', error));
    }
    this.store = new TaskStore(this.app, () => this.refresh('notes'), () => this.preferences,
      (date, keys) => this.saveSettings(saved => {
        const allDayOrder = { ...saved.allDayOrder };
        if (keys) allDayOrder[date] = keys;
        else delete allDayOrder[date];
        return { allDayOrder };
      }));
    this.registerNoteCheckboxes();
    this.sidebar = new CalendarSidebar(this.app.workspace);
    this.focus = new FocusController(this, this.store, this.sidebar);
    const linkFocus = ({ task, path }: Entry) => this.focus.link({
      title: displayTaskTitle(task, this.preferences.taskPrefix).trim() || t('Untitled task', '无标题任务'),
      path, line: task.line,
    });
    this.registerView(parallelViewType, leaf => new ParallelView(leaf, {
      store: this.store, settings: this.preferences, linkFocus,
      setConfirmTaskDeletion: value => this.setConfirmTaskDeletion(value),
      setLabels: labels => this.setLabels(labels),
      saveWeek: changes => this.saveSettings(changes),
    }));
    for (const kind of calendarKinds) {
      this.registerView(viewTypes[kind], (leaf) => new CalendarView(leaf, {
        store: this.store, linkFocus,
        settings: this.preferences,
        setConfirmTaskDeletion: value => this.setConfirmTaskDeletion(value),
        setHours: (range, usual, level) => this.setHours(range, usual, level),
        setAllDayRows: sidebarAllDayRows => this.saveSettings({ sidebarAllDayRows }),
        setTodoFilter: (sidebarTodoFilter, sidebarCompletionFilter) => this.saveSettings({ sidebarTodoFilter, sidebarCompletionFilter }),
        setLabels: (labels) => this.setLabels(labels),
        syncDay: day => { void this.syncDay(kind, day).catch(showError); },
      }, kind));
    }
    this.registerHoverLinkSource(viewTypes.month, { display: 'EssorN Calendar', defaultMod: true });
    this.addRibbonIcon('calendar-clock', t('Toggle EssorN Calendar', '打开或关闭 EssorN Calendar'), () => this.sidebar.toggleCalendar().catch(showError));
    const openPlanner = (mode: Mode) => this.sidebar.openParallel().then(leaf => {
      if (leaf.view instanceof ParallelView) leaf.view.showMode(mode);
    }).catch(showError);
    this.addCommand({ id: 'open-parallel', name: t('Open week view', '打开周视图'), callback: () => openPlanner('week') });
    this.addCommand({ id: 'open-month-view', name: t('Open month view', '打开月视图'), callback: () => openPlanner('month') });
    this.addCommand({ id: 'open-all-day-timeline', name: t('Open all-day timeline', '打开时间线'), callback: () => openPlanner('timeline') });
    this.addCommand({ id: 'open-month', name: t('Open month calendar', '打开月历'), callback: () => this.reveal('month').catch(showError) });
    this.addCommand({ id: 'open-timeline', name: t('Open timeline', '打开侧栏时间线'), callback: () => this.reveal('timeline').catch(showError) });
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
    this.addCommand({ id: 'label-settings', name: t('Label settings', '标签设置'), callback: () => this.openLabels() });
    this.addSettingTab(new CalendarSettings(this.app, this));
    let unloaded = false;
    this.register(() => { unloaded = true; });
    this.app.workspace.onLayoutReady(() => {
      if (unloaded) return;
      if (!this.preferences.templatePromptSeen) {
        void this.offerTemplates(() => unloaded).catch(showError);
      }
      const read = (file: TFile, event: 'create' | 'change' = 'change') => {
        void this.store.refresh(file, event).catch((failure: unknown) => console.error('EssorN Calendar could not read a note.', failure));
      };
      this.registerEvent(this.app.vault.on('create', (file) => { if (file instanceof TFile) read(file, 'create'); }));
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

  private registerNoteCheckboxes() {
    const host = { app: this.app, store: this.store, settings: this.preferences,
      setLabels: (labels: TimelineLabel[]) => this.setLabels(labels) };
    this.registerEditorExtension(notePreview(host));
    this.registerEditorExtension(EditorState.transactionFilter.of(tr => {
      if (!tr.docChanged || tr.startState.field(editorInfoField, false)?.file?.extension !== 'md') return tr;
      try { return checkboxTransaction(tr); }
      catch (error) { showError(error); return []; }
    }));

    // Reading view has no editor transaction. Resolve the section at click
    // time and let the calendar's normal writer verify the source revision.
    this.registerMarkdownPostProcessor((el, ctx) => {
      renderFocusNotes(el, ctx);
      if (!el.querySelector(noteCheckbox)) return;
      const child = new MarkdownRenderChild(el);
      ctx.addChild(child);
      renderNoteAgenda(el, ctx, host, child);
      child.registerDomEvent(el, 'click', event => {
        const box = event.target;
        if (!(box instanceof el.ownerDocument.defaultView!.HTMLInputElement) || !box.matches(noteCheckbox) || event.defaultPrevented) return;
        const section = ctx.getSectionInfo(el);
        if (!section) return;
        const line = section.lineStart + Number(box.dataset.line);
        if (line > section.lineEnd) return;
        const task = parseTasks(section.text).find(item => item.line === line);
        if (!task || (task.status !== ' ' && !isDone(task.status))) return;
        event.stopPropagation();
        // A second click can arrive while the previous section is still rendering.
        if (isDone(task.status) === box.checked) { event.preventDefault(); return; }
        void this.store.status({ path: ctx.sourcePath, task }, box.checked ? 'x' : ' ').catch(error => {
          box.checked = isDone(task.status);
          showError(error);
        });
      }, true);
    });
  }

  private async offerTemplates(unloaded: () => boolean) {
    const dialog = await firstTemplateDialog(this);
    if (unloaded()) return;
    await this.saveSettings({ templatePromptSeen: true });
    if (!dialog || unloaded()) return;
    this.register(() => dialog.close());
    dialog.open();
  }

  private async setHours(range: Range, usual: Range, sidebarAllDayLevel: 1 | 2 | 3) {
    await this.saveSettings({ range, usual, sidebarAllDayLevel });
    this.refreshParallel();
  }

  private refreshParallel(updateRule = false) {
    for (const leaf of this.app.workspace.getLeavesOfType(parallelViewType)) {
      if (!(leaf.view instanceof ParallelView)) continue;
      if (updateRule) void leaf.view.loadWeekRule().catch(showError);
      leaf.view.refresh();
    }
  }

  setHeading(heading: string) {
    return this.saveSettings({ heading });
  }

  setConfirmTaskDeletion(confirmTaskDeletion: boolean) {
    return this.saveSettings({ confirmTaskDeletion });
  }

  openLabels() {
    new TimelineLabelsDialog(this.app, this.preferences.labels ?? defaultLabels(chinese),
      labels => this.setLabels(labels), this.store).open();
  }

  async setLabels(labels: TimelineLabel[]) {
    await this.saveSettings({ labels });
    this.refresh();
  }

  async saveJournals(changes: JournalOverrides, folder?: string, reset?: JournalPeriod) {
    await this.saveSettings(saved => ({
      ...mergeJournals(saved, changes, reset),
      templateFolder: folder ?? saved.templateFolder,
    }));
    if (reset || Object.keys(changes).length) this.refresh('journal-settings');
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
    this.refreshParallel(reason === 'journal-settings');
    if (reason === 'journal-settings') {
      this.store.cancelJournalOpen();
      this.focus.loadDays([this.focus.today]);
    }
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
        name: t('Journal templates', '日记模板'),
        aliases: [t('Weekly notes', '周记'), t('Monthly notes', '月记'), t('Yearly notes', '年记'), t('Note folder', '笔记目录')],
        render: setting => {
          const root = setting.settingEl;
          root.empty();
          root.addClass('ecn-j-panel');
          const panel = new JournalPanel(this.plugin, root);
          void panel.load();
          return () => panel.dispose();
        },
      },
      {
        name: t('Daily note task section', '日记任务章节'),
        desc: t('Leave blank to use EssorN Schedule, created at the end of the daily note when missing. You can also specify a heading or an existing comment marker.',
          '留空时写入「EssorN 日程」，缺少该章节时会在日记末尾创建。也可指定其他标题或已有的注释标记。'),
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
        name: t('Confirm before deleting a task', '删除任务前确认'),
        aliases: [t("Don't ask again", '不再提示')],
        desc: t('Turn off to delete a single task without asking. Deleting a parent with subtasks or multiple tasks always requires confirmation.',
          '关闭后，单个普通任务会直接删除。删除含子任务的主任务或批量删除仍需确认。'),
        render: setting => {
          const current = () => this.plugin.preferences.confirmTaskDeletion !== false;
          setting.addToggle(field => field.setValue(current()).onChange(async value => {
            try { await this.plugin.setConfirmTaskDeletion(value); }
            catch (error) {
              field.setValue(current());
              this.settingError(error);
            }
          }));
        },
      },
      {
        name: t('Timeline labels', '时间线标签'),
        desc: t('Manage reusable task labels and preview calendar colors.', '管理常用任务标签，预览不同状态下的日程颜色。'),
        render: setting => {
          setting.addButton(button => button.setButtonText(t('Label settings', '标签设置')).onClick(() => this.plugin.openLabels()));
        },
      },
      {
        type: 'group',
        heading: t('Month calendar', '月历'),
        items: this.monthDefinitions(),
      },
    ];
  }

  private monthDefinitions(): SettingDefinition[] {
    const inherit = t('Follow Calendar', '沿用 Calendar');
    const saved = () => this.plugin.preferences.monthSettings;
    return [
      {
        name: t('Show week numbers', '显示周数'),
        render: setting => {
          setting.addToggle(field => {
            field.setDisabled(true);
            void this.plugin.store.monthOptions().then(options => {
              field.setValue(options.showWeeks).setDisabled(false).onChange(showWeeks =>
                this.plugin.setMonthSettings({ showWeeks }).catch((error: unknown) => {
                  field.setValue(!showWeeks);
                  this.settingError(error);
                }));
            }).catch((error: unknown) => this.settingError(error));
          });
        },
      },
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
            for (const [index, day] of weekdays.entries()) {
              field.addOption(day, t(day[0].toUpperCase() + day.slice(1), labels[index]));
            }
            field.setValue(saved()?.weekStart ?? '').onChange((value) => {
              void this.plugin.setMonthSettings({ weekStart: value ? value as WeekStart : undefined }).catch((error: unknown) => {
                field.setValue(saved()?.weekStart ?? '');
                this.settingError(error);
              });
            });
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

  private settingError(error: unknown) {
    new Notice(error instanceof Error ? error.message : String(error));
  }
}
