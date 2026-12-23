import { addIcon, Notice, removeIcon, type Plugin } from 'obsidian';
import { CreateJournalDialog } from '../dialogs.ts';
import { t } from '../labels.ts';
import { dateKey, type DateKey } from '../time.ts';
import type { TaskStore } from '../store.ts';
import { pomodoroIcon as ICON, type CalendarSidebar } from '../sidebar.ts';
import { names } from './labels.ts';
import { Timer, preferences, type Preferences } from './timer.ts';
import { totals, type FocusRecord, type FocusTask } from './records.ts';
import { Alarm } from './sound.ts';
import { PomodoroView, VIEW } from './view.ts';

type Saved = { timer?: Partial<Timer>; prefs?: Partial<Preferences> };
type Day = { rows: FocusRecord[]; path?: string; issues?: number[]; error?: boolean };
const KEY = 'essorn-calendar:focus:v1';
const tomato = `<g fill="none" stroke="currentColor" stroke-width="7.5" stroke-linecap="round" stroke-linejoin="round">
  <path d="M35 23C18 21 7 34 7 52c0 22 15 38 35 38 5 0 6-2 8-2s4 2 9 2c19 0 34-17 34-38 0-18-11-31-28-29"/>
  <path d="M33 11l17 12 17-12M50 23V6M34 34l16-11 16 11M50 47v12l11 7"/>
</g>`;

export class FocusController {
  readonly timer: Timer;
  readonly prefs: Preferences;
  private alarm = new Alarm();
  private interval?: number;
  private midnight?: number;
  private retry?: number;
  private notice?: Notice;
  private storageError = false;
  private lastDisplay = '';
  private closed = false;
  private writing = false;
  private days = new Map<DateKey, Day>();
  private reads = new Map<DateKey, symbol>();
  today = dateKey(new Date());
  version = 0;

  constructor(private plugin: Plugin, private store: TaskStore, private sidebar: CalendarSidebar) {
    const { app } = plugin;
    let saved: Saved | null = null;
    try {
      saved = app.loadLocalStorage(KEY) as Saved | null;
      if (!saved) {
        // Import preferences only. The standalone all-time counter has no dates.
        const old = app.loadLocalStorage('essorn-pomodoro:v1') as Saved | null;
        if (old) saved = { timer: { durations: old.timer?.durations }, prefs: old.prefs };
      }
    } catch { this.warnStorage(); }
    this.timer = new Timer(saved?.timer);
    this.prefs = preferences(saved?.prefs);
    addIcon(ICON, tomato);
    plugin.registerView(VIEW, leaf => new PomodoroView(leaf, this));
    plugin.addCommand({ id: 'open-pomodoro', name: t('Open Pomodoro', '打开番茄钟'), callback: () => this.reveal() });
    plugin.registerDomEvent(activeDocument, 'visibilitychange', () => this.tick());
    plugin.registerDomEvent(window, 'focus', () => this.tick());
    plugin.register(() => {
      this.closed = true;
      window.clearInterval(this.interval);
      window.clearTimeout(this.midnight);
      window.clearTimeout(this.retry);
      this.alarm.dispose();
      this.notice?.hide();
      removeIcon(ICON);
    });
    app.workspace.onLayoutReady(() => {
      if (this.closed) return;
      this.timer.tick(); // Do not play an old alarm on startup.
      this.checkDay();
      this.scheduleMidnight();
      this.schedule();
      this.persist();
      this.loadDays([this.today]);
      if (this.timer.status === 'running') void this.alarm.unlock();
      const refresh = (path: string) => {
        const affected = [...this.days].filter(([, value]) => value.path === path).map(([day]) => day);
        if (affected.length) this.loadDays(affected);
      };
      plugin.registerEvent(app.vault.on('modify', file => refresh(file.path)));
      plugin.registerEvent(app.vault.on('delete', file => refresh(file.path)));
      plugin.registerEvent(app.vault.on('rename', (_, previous) => refresh(previous)));
      plugin.registerEvent(app.vault.on('create', file => {
        if (file.path.endsWith('.md') && !this.days.get(this.today)?.path) this.loadDays([this.today]);
      }));
    });
  }

  async reveal() {
    try {
      const leaf = await this.sidebar.ensure('pomodoro');
      await this.plugin.app.workspace.revealLeaf(leaf);
      if (leaf.view instanceof PomodoroView) leaf.view.focusPanel();
    } catch { new Notice(t('Unable to open the timer.', '无法打开番茄钟，请检查右侧栏。')); }
  }

  link(task?: FocusTask) {
    if (this.timer.mode === 'focusTime' && this.timer.status !== 'idle') {
      new Notice(t('End the current focus session before changing its task.', '请先结束本轮专注，再更换关联任务。'));
    } else {
      this.timer.log.task = task;
      if (task && this.timer.status === 'idle') this.timer.switchMode('focusTime');
      this.persist();
      this.render();
    }
    if (task) void this.reveal();
  }

  async openDay(day: DateKey) {
    let dialog: CreateJournalDialog | undefined;
    try {
      await this.store.openJournal(day, 'day', name => new Promise<boolean>(resolve => {
        dialog = new CreateJournalDialog(this.plugin.app, name, 'day', resolve);
        dialog.open();
      }));
    } catch (error) { new Notice(String(error)); }
    finally { dialog?.close(); }
  }

  loadDays(days: DateKey[]) {
    for (const day of days) {
      const token = Symbol();
      this.reads.set(day, token);
      const accept = (data: Day) => {
        if (this.closed || this.reads.get(day) !== token) return;
        this.cache(day, data);
      };
      void this.store.focusHistory(day).then(accept, () => {
        accept({ rows: [], ...this.days.get(day), error: true });
      });
    }
  }

  private cache(day: DateKey, data: Day) {
    this.reads.delete(day);
    this.days.delete(day);
    this.days.set(day, data);
    if (this.days.size > 35) {
      const oldest = [...this.days.keys()].find(key => key !== this.today);
      if (oldest) this.days.delete(oldest);
    }
    this.version++;
    this.render();
  }

  day(day: DateKey) {
    const cached = this.days.get(day);
    const rows = this.timer.log.rows(day, cached?.rows ?? []);
    return { rows, ...totals(rows), issues: cached?.issues ?? [], error: cached?.error, loading: !cached && !rows.length };
  }

  get nextMode() { return this.timer.nextMode(this.day(this.today).count); }

  private warnStorage() {
    if (!this.storageError) new Notice(t('Cannot save timer state locally.', '无法保存番茄钟本地状态。'));
    this.storageError = true;
  }

  private save() {
    try {
      this.plugin.app.saveLocalStorage(KEY, { timer: this.timer, prefs: this.prefs });
      this.storageError = false;
    } catch { this.warnStorage(); }
  }

  private persist() {
    this.save();
    if (!this.writing && this.timer.log.pending.length) void this.flush();
  }

  private async flush() {
    this.writing = true;
    const { log } = this.timer;
    const failed = new Set<FocusRecord>();
    try {
      while (!this.closed) {
        const row = log.pending.find(item => !failed.has(item));
        if (!row) break;
        try {
          const data = await this.store.saveFocus(row);
          if (this.closed) return;
          // A later stop may have replaced this snapshot with its overtime.
          log.pending = log.pending.filter(item => item !== row);
          this.save();
          this.cache(row.day, data);
        } catch (error) {
          if (this.closed) return;
          failed.add(row);
          if (!this.retry) {
            new Notice(t('Focus log saved locally. Retrying daily note write. ', '专注记录已暂存，将重试写入日记。') + String(error));
            this.retry = window.setTimeout(() => { this.retry = undefined; this.persist(); }, 60_000);
          }
        }
      }
    } finally { this.writing = false; }
  }

  private scheduleMidnight() {
    const next = new Date();
    next.setHours(24, 0, 0, 0);
    window.clearTimeout(this.midnight);
    this.midnight = window.setTimeout(() => { this.tick(); this.scheduleMidnight(); }, next.getTime() - Date.now() + 50);
  }

  private checkDay() {
    const day = dateKey(new Date());
    if (day === this.today) return false;
    this.today = day;
    this.loadDays([day]);
    this.version++;
    return true;
  }

  private schedule() {
    if (this.timer.status !== 'running') {
      window.clearInterval(this.interval);
      this.interval = undefined;
    } else this.interval ??= window.setInterval(() => this.tick(), 250);
  }

  private render() {
    for (const leaf of this.plugin.app.workspace.getLeavesOfType(VIEW)) {
      if (leaf.view instanceof PomodoroView) leaf.view.render();
    }
  }

  private finish() {
    this.notice?.hide();
    const mode = names[this.timer.mode], next = names[this.nextMode];
    this.notice = new Notice(t(mode + ' finished. Up next is ' + next + '.', mode + '已结束，可以进入' + next + '。'), 8000);
    void this.alarm.play(this.prefs.tone, this.prefs.volume, this.prefs.ringDuration);
  }

  tick() {
    if (this.closed) return;
    const changed = this.checkDay();
    if (this.timer.status !== 'running') {
      if (changed) this.render();
      return;
    }
    const pending = this.timer.log.pending;
    const completed = this.timer.tick();
    if (completed) this.finish();
    if (changed || completed || pending !== this.timer.log.pending) this.persist();
    const display = Math.ceil(this.timer.remainingMs / 1000) + '/' + Math.floor((this.timer.log.current?.ms ?? 0) / 1000);
    if (changed || display !== this.lastDisplay) {
      this.lastDisplay = display;
      this.render();
    }
  }

  change(action: (timer: Timer) => void | boolean) {
    this.checkDay();
    this.alarm.stop();
    this.notice?.hide();
    this.lastDisplay = '';
    const completed = action(this.timer);
    if (completed && this.timer.expired) this.finish();
    this.version++;
    this.persist();
    this.schedule();
    this.render();
  }

  toggle() {
    void this.alarm.unlock();
    this.change(timer => timer.toggle());
  }

  restoreDefaults() {
    this.timer.restoreDurations();
    Object.assign(this.prefs, preferences());
    this.savePreferences();
  }

  savePreferences() {
    if (!this.prefs.volume || !this.prefs.ringDuration) this.alarm.stop();
    this.save();
    this.render();
  }
}
