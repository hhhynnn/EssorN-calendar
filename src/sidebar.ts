import type { Workspace, WorkspaceLeaf } from 'obsidian';
import { t } from './labels.ts';

export const viewTypes = { month: 'essorn-calendar-month', timeline: 'essorn-calendar-timeline' } as const;
export type CalendarKind = keyof typeof viewTypes;
export const calendarKinds = ['month', 'timeline'] as const;

export class CalendarSidebar {
  private openingBoth?: Promise<void>;
  private creating = new Map<CalendarKind, Promise<WorkspaceLeaf>>();

  constructor(private workspace: Workspace) {}

  right(kind: CalendarKind) {
    return this.workspace.getLeavesOfType(viewTypes[kind]).find(leaf => leaf.getRoot() === this.workspace.rightSplit);
  }

  ensure(kind: CalendarKind) {
    const pending = this.creating.get(kind);
    if (pending) return pending;
    const current = this.right(kind);
    if (current) return Promise.resolve(current);
    const creation = this.create(kind).finally(() => this.creating.delete(kind));
    this.creating.set(kind, creation);
    return creation;
  }

  private async create(kind: CalendarKind) {
    const other = this.right(kind === 'month' ? 'timeline' : 'month')?.getViewState().state;
    const leaf = this.workspace.getRightLeaf(false);
    if (!leaf) throw new Error(t('The right sidebar is unavailable.', '当前无法打开右侧栏。'));
    try {
      await leaf.setViewState({ type: viewTypes[kind], state: { day: other?.day, month: other?.month } });
      return leaf;
    } catch (error) {
      leaf.detach();
      throw error;
    }
  }

  openBoth() {
    this.openingBoth ??= this.restorePair().finally(() => { this.openingBoth = undefined; });
    return this.openingBoth;
  }

  private async restorePair() {
    const month = this.right('month');
    const timeline = this.right('timeline');
    // Prefer the restored tab. When neither was open, start with the month.
    const showTimeline = month && (!timeline || timeline.view.containerEl.isShown());
    const calendar = await this.ensure('month');
    const clock = await this.ensure('timeline');
    await this.workspace.revealLeaf(showTimeline ? clock : calendar);
  }
}
