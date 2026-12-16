import { Notice, Plugin, PluginSettingTab, Setting, TFile } from 'obsidian';
import type { App } from 'obsidian';
import { t } from './labels.ts';
import { defaults, saneRange } from './settings.ts';
import type { Settings } from './settings.ts';
import { TaskStore } from './store.ts';
import { TimelineView, VIEW } from './timeline.ts';
import type { Range } from './time.ts';

export default class EssorNCalendar extends Plugin {
  preferences: Settings = { ...defaults };
  store!: TaskStore;
  private opening?: Promise<TimelineView | undefined>;

  async onload() {
    const saved = await this.loadData() as Partial<Settings> | null;
    this.preferences = {
      range: saneRange(saved?.range) ?? defaults.range,
      usual: saneRange(saved?.usual) ?? defaults.usual,
      heading: typeof saved?.heading === 'string' ? saved.heading : defaults.heading,
    };
    this.store = new TaskStore(this.app, () => this.refresh());
    this.registerView(VIEW, (leaf) => new TimelineView(leaf, {
      store: this.store,
      settings: this.preferences,
      setHours: (range, usual) => this.setHours(range, usual),
    }));
    this.addRibbonIcon('calendar-clock', t('Open EssorN Calendar', '打开 EssorN Calendar'), () => this.doOpen());
    this.addCommand({ id: 'open-timeline', name: t('Open timeline', '打开时间线'), callback: () => this.doOpen() });
    this.addCommand({ id: 'add-task', name: t('Add a timeline task', '添加时间线任务'), callback: () => this.doOpen(true) });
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
    });
  }

  onunload() { this.store?.clear(); }

  private async setHours(range: Range, usual: Range) {
    await this.saveData({ ...this.preferences, range, usual });
    this.preferences.range = range;
    this.preferences.usual = usual;
  }

  async setHeading(heading: string) {
    await this.saveData({ ...this.preferences, heading });
    this.preferences.heading = heading;
  }

  private doOpen(add = false) {
    void this.reveal().then((view) => { if (add) view?.addTask(); }).catch((error: unknown) => {
      new Notice(error instanceof Error ? error.message : String(error));
    });
  }

  private async reveal() {
    this.opening ??= this.openTimeline();
    try { return await this.opening; }
    finally { this.opening = undefined; }
  }

  private async openTimeline() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW)[0];
    if (!leaf) {
      const right = workspace.getRightLeaf(false);
      if (!right) { new Notice(t('The right sidebar is unavailable.', '当前无法打开右侧栏。')); return; }
      leaf = right;
      await leaf.setViewState({ type: VIEW, active: true });
    }
    await workspace.revealLeaf(leaf);
    return leaf.view instanceof TimelineView ? leaf.view : undefined;
  }

  private refresh() {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW)) {
      if (leaf.view instanceof TimelineView) leaf.view.refresh();
    }
  }
}

class CalendarSettings extends PluginSettingTab {
  constructor(app: App, private plugin: EssorNCalendar) { super(app, plugin); }

  display() {
    this.containerEl.empty();
    new Setting(this.containerEl)
      .setName(t('Daily note task section', '日记任务章节'))
      .setDesc(t('An optional Markdown heading or an existing comment marker. New tasks go beneath it. Leave blank to append to the daily note.',
        '可填写 Markdown 标题或现有的注释标记。新任务写在该章节下，留空则追加到日记末尾。'))
      .addText((text) => {
        text.setPlaceholder('## Agenda').setValue(this.plugin.preferences.heading);
        text.inputEl.addEventListener('change', () => {
          void this.plugin.setHeading(text.getValue().trim()).catch((error: unknown) => {
            new Notice(error instanceof Error ? error.message : String(error));
          });
        });
      });
  }
}
