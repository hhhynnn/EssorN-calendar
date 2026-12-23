import type { Workspace, WorkspaceLeaf } from 'obsidian';
import { t } from './labels.ts';

export const viewTypes = { month: 'essorn-calendar-month', timeline: 'essorn-calendar-timeline', pomodoro: 'essorn-calendar-pomodoro' } as const;
type SidebarKind = keyof typeof viewTypes;
export type CalendarKind = Exclude<SidebarKind, 'pomodoro'>;
export const calendarKinds = ['month', 'timeline'] as const;
export const pomodoroIcon = 'essorn-calendar-tomato';
export const parallelViewType = 'essorn-calendar-parallel';

export class CalendarSidebar {
  private openingTabs?: Promise<void>;
  private openingParallel?: Promise<WorkspaceLeaf>;
  private ribbonQueue = Promise.resolve();
  private readonly returnTabs = new WeakMap<WorkspaceLeaf, WorkspaceLeaf>();
  private creating = new Map<SidebarKind, Promise<WorkspaceLeaf>>();

  constructor(private workspace: Workspace) {}

  right(kind: SidebarKind) {
    return this.workspace.getLeavesOfType(viewTypes[kind]).find(leaf => leaf.getRoot() === this.workspace.rightSplit);
  }

  ensure(kind: SidebarKind) {
    const pending = this.creating.get(kind);
    if (pending) return pending;
    const current = this.right(kind);
    if (current) return Promise.resolve(current);
    const creation = this.create(kind).finally(() => this.creating.delete(kind));
    this.creating.set(kind, creation);
    return creation;
  }

  private async create(kind: SidebarKind) {
    const other = kind === 'pomodoro' ? undefined : this.right(kind === 'month' ? 'timeline' : 'month')?.getViewState().state;
    const leaf = this.workspace.getRightLeaf(false);
    if (!leaf) throw new Error(t('The right sidebar is unavailable.', '当前无法打开右侧栏。'));
    try {
      await leaf.setViewState({ type: viewTypes[kind], state: kind === 'pomodoro' ? {} : { day: other?.day, month: other?.month } });
      return leaf;
    } catch (error) {
      leaf.detach();
      throw error;
    }
  }

  openTabs() {
    this.openingTabs ??= this.restoreTabs().finally(() => { this.openingTabs = undefined; });
    return this.openingTabs;
  }

  toggleCalendar() {
    // A second click can arrive while Obsidian is still loading the first tab.
    const toggle = () => this.toggleFromRibbon();
    this.ribbonQueue = this.ribbonQueue.then(toggle, toggle);
    return this.ribbonQueue;
  }

  private async toggleFromRibbon() {
    const workspace = this.workspace;
    const current = workspace.getMostRecentLeaf(workspace.rootSplit);
    if (current?.getViewState().type !== parallelViewType) return this.openCalendar(current);
    // Restore a manually closed sidebar tab without closing the planner underneath it.
    if (!this.right('month') || !this.right('timeline') || !this.right('pomodoro')) return this.openTabs();

    const previous = this.returnTabs.get(current);
    this.returnTabs.delete(current);
    current.detach();
    if (!previous) return;
    // A tab may have been closed or moved out of the main window in the meantime.
    let attached = false;
    workspace.iterateRootLeaves(leaf => { if (leaf === previous) attached = true; });
    if (attached) {
      await workspace.revealLeaf(previous);
      workspace.setActiveLeaf(previous, { focus: true });
    }
  }

  async openCalendar(previous = this.workspace.getMostRecentLeaf(this.workspace.rootSplit)) {
    await this.openTabs();
    await this.openParallel(previous);
  }

  openParallel(previous = this.workspace.getMostRecentLeaf(this.workspace.rootSplit)) {
    this.openingParallel ??= this.revealParallel(previous).finally(() => { this.openingParallel = undefined; });
    return this.openingParallel;
  }

  private async revealParallel(previous: WorkspaceLeaf | null) {
    const workspace = this.workspace;
    let leaf = workspace.getLeavesOfType(parallelViewType).find(item => item.getRoot() === workspace.rootSplit);
    if (!leaf) {
      leaf = workspace.getLeaf('tab');
      try {
        await leaf.setViewState({ type: parallelViewType, active: true });
      } catch (error) {
        leaf.detach();
        throw error;
      }
    }
    await workspace.revealLeaf(leaf);
    workspace.setActiveLeaf(leaf, { focus: true });
    if (previous && previous !== leaf) this.returnTabs.set(leaf, previous);
    return leaf;
  }

  private async restoreTabs() {
    const pomodoro = this.right('pomodoro');
    const showPomodoro = pomodoro?.view.containerEl.isShown();
    const month = this.right('month');
    const timeline = this.right('timeline');
    // Prefer the restored tab. When neither was open, start with the month.
    const showTimeline = month && (!timeline || timeline.view.containerEl.isShown());
    const calendar = await this.ensure('month');
    const clock = await this.ensure('timeline');
    const timer = await this.ensure('pomodoro');
    await this.workspace.revealLeaf(showPomodoro ? timer : showTimeline ? clock : calendar);
  }
}
