import { captureMotion, isReplayTarget, markMotion } from './schedule-motion.ts';
import { ItemView, Menu, Notice, setIcon, setTooltip } from 'obsidian';
import type { HoverPopover, TAbstractFile, TFile, WorkspaceLeaf, ViewStateResult } from 'obsidian';
import { TimelineLabelsDialog } from './label-dialog.ts';
import { CreateJournalDialog, DeleteDialog, RangePopover, TaskDialog, TaskNoteNameDialog, openTaskEditor, taskControls, type DeletionHost } from './dialogs.ts';
import { DRAG_PIXELS, HOLD_MS, TOUCH_HOLD_MS, cardClickMode, cardCreationRange, creationRange, dragPlacement, extendSlot, groupDelta, marqueeBounds, pickGesture, placeTaskInterval, resizeRange, slotAt, touchesCard } from './gestures.ts';
import { previewAtPress, type CardClickMode, type Gesture } from './gestures.ts';
import { taskCardAppearance } from './label-settings.ts';
import { chinese, language, t, timelineOpenKey } from './labels.ts';
import { AllDayGesture, registerDrop, registerTimeDrop, timeTarget } from './all-day-drag.ts';
import { drawChildProgress, labelTaskCard } from './task-card.ts';
import { AllDayDivider } from './all-day-resize.ts';
import type { EditAnchor } from './subtask-dialog.ts';
import { allDayLevel, countedEntries, allDayKeys, arrange, allDayOn, dayEntry, dropRange, entryDone, onDay, orderedAllDay, placementRange, sidebarBand, taskInterval, taskKey, timelineTicks } from './layout.ts';
import { MovePreview } from './move-preview.ts';
import { replayInView, scheduleKey, scrollToRange, slideCalendar } from './schedule-replay.ts';
import type { Block, DayNoteTask, Entry, TaskInterval } from './layout.ts';
import { fieldValue, isCancelled, isDone, taskTags } from './markdown.ts';
import { monthModifier, renderMonth, selectMonthNote } from './month.ts';
import { renderMonthTodos } from './month-todos.ts';
import type { Completion } from './month-layout.ts';
import { editTodo } from './todos.ts';
import type { CompletionFilter, TodoGroup } from './todos.ts';
import { linkDocumentAction, linkPomodoroAction, openSourceAction, openTaskMenu, selectionActions, taskActions, taskMenuBlocksPointer } from './task-menu.ts';
import type { TaskMenuAction } from './task-menu.ts';
import { displayTaskTitle } from './task-title.ts';
import { createSlotPreview, drawAllDayContent, drawCardContent, drawSlotMark, drawTimeHandles, fitCardTimes, styleTaskCard } from './task-card.ts';
import { CardTooltip } from './task-tooltip.ts';
import type { Draft, Task, TaskEdit } from './markdown.ts';
import { defaultLabels, findLabel } from './settings.ts';
import type { TimelineLabel } from './settings.ts';
import type { JournalDate, JournalPeriod, OnTaskSaved, TaskStore } from './store.ts';
import { DAY_MINUTES, ISO_WEEK, STEP, calendarDate, clamp, clock, compareStamp, dateKey, plusDays, shiftMonth, snap, stampAt, weekStart } from './time.ts';
import type { DateKey, Range, Stamp } from './time.ts';
import { viewTypes, type CalendarKind } from './sidebar.ts';

const minimumGridHeight = 728;
const minimumSlotHeight = 10.86;
const cardToggleDelay = 250;
const cardOpenWindow = 500;
const cardEdgeSelector = '.ecn-card-edge';
interface CalendarHost extends DeletionHost {
  syncDay: (day: DateKey) => void;
  store: TaskStore;
  linkFocus: (entry: Entry) => void;
  setHours: (range: Range, usual: Range, level: 1 | 2 | 3) => Promise<void>;
  setAllDayRows: (limit?: number) => Promise<void>;
  setTodoFilter: (filter: Completion, range: CompletionFilter) => Promise<void>;
  setLabels: (labels: TimelineLabel[]) => Promise<void>;
}

interface Pointer {
  id: number;
  x: number;
  y: number;
  at: number;
  type: Gesture | 'group-move';
  element: HTMLElement;
  block?: Block;
  anchor?: Range;
  previewedAnchor?: boolean;
  creationEdge?: number;
  original?: Range;
  interval?: TaskInterval;
  range?: Range;
  placement?: Range;
  group?: Array<{ element: HTMLElement; block: Block; original: Range }>;
  delta?: number;
  active: boolean;
  modifier?: 'Meta' | 'Control' | 'Alt';
  cancelled?: 'wait' | 'hover';
  held?: boolean;
  hold?: number;
  resizeTip?: HTMLElement;
  listeners?: AbortController;
}

export class CalendarView extends ItemView {
  hoverPopover: (HoverPopover & { hide?: () => void }) | null = null;

  private day = dateKey(new Date());
  private month = shiftMonth(this.day, 0);
  legacyTab?: CalendarKind;
  private root!: HTMLElement;
  private scroller!: HTMLElement;
  private plane!: HTMLElement;
  private gutter!: HTMLElement;
  private marquee?: HTMLElement;
  private marker?: HTMLElement;
  private clockLabel?: HTMLTimeElement;
  private clockHeight = 0;
  private clockMotion: Animation[] = [];
  private timelineSize?: ResizeObserver;
  private preview?: HTMLElement;
  private moves?: MovePreview;
  private previewLabel?: HTMLElement;
  private previewIcon?: HTMLElement;
  private previewKey?: string;
  private hoveredSlot?: { range: Range; scrollTop: number };
  private tooltip: CardTooltip;
  private hoverPoint?: { x: number; y: number };
  private rangePopover?: RangePopover;
  private closeTaskMenu?: () => void;
  private noteNameDialog?: TaskNoteNameDialog;
  private journalDialog?: CreateJournalDialog;
  private activeJournal?: JournalDate;
  private activeFileRequest = 0;
  private journalNavigationRequest = 0;
  private monthGrid?: ReturnType<typeof renderMonth>;
  private monthTodos?: ReturnType<typeof renderMonthTodos>;
  private collapsedTodos = new Set<TodoGroup>();
  private todoScroll = 0;
  private monthMarksRequest = 0;
  private journalPreviewEpoch = 0;
  private ticks = new Map<number, HTMLElement>();
  private cardMap = new Map<HTMLElement, Block>();
  private slotCards = new Map<HTMLElement, Block>();
  private readonly allDayId = `ecn-all-day-${crypto.randomUUID()}`;
  private allDaySection?: HTMLElement;
  private divider?: AllDayDivider;
  private rowLimit?: number;
  private allDayDrag = new AllDayGesture(() => this.flushAllDay());
  private selected = new Set<string>();
  private pointer?: Pointer;
  private moveByClick?: { block: Block; original: TaskInterval; modifiedPress?: boolean };
  private clicks = new Map<HTMLElement, { timer: number; mode: CardClickMode }>();
  private heldAltClicks = new WeakSet<HTMLElement>();
  private timer?: number;
  private ignoreUntil = 0;
  private needsRefresh = false;
  private loaded = false;
  private busy = new Set<string>();
  private lastToday = dateKey(new Date());

  constructor(leaf: WorkspaceLeaf, private host: CalendarHost, private readonly kind: CalendarKind) {
    super(leaf);
    this.tooltip = new CardTooltip(host);
  }
  getViewType() { return viewTypes[this.kind]; }
  getDisplayText() { return this.kind === 'month' ? t('Month', '月历') : t('Timeline', '时间线'); }
  getIcon() { return this.kind === 'month' ? 'calendar-days' : 'timeline'; }
  private get labels() { return this.host.settings.labels ?? defaultLabels(chinese); }

  getState() { return { day: this.day, month: this.month }; }
  async setState(state: { day?: unknown; month?: unknown; tab?: unknown }, result: ViewStateResult) {
    this.journalNavigationRequest++;
    const validDate = (value: unknown): value is DateKey =>
      typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && dateKey(calendarDate(value)) === value;
    if (validDate(state.day)) this.day = state.day;
    this.month = shiftMonth(validDate(state.month) ? state.month : this.day, 0);
    this.legacyTab = state.tab === 'month' || state.tab === 'timeline' ? state.tab : undefined;
    this.refresh();
    await super.setState(state, result);
  }

  async onOpen() {
    this.contentEl.empty();
    this.contentEl.addClass('ecn-content');
    this.root = this.contentEl.createDiv({ cls: 'ecn-sidebar' });
    this.rowLimit = this.host.settings.sidebarAllDayRows;
    this.loaded = true;
    this.render();
    if (this.kind === 'timeline') {
      this.root.tabIndex = -1;
      this.registerDomEvent(this.root.win, 'keydown', event => {
        if (this.pointer || this.allDayDrag.active || this.divider?.active || this.moveByClick || this.rangePopover) return;
        scheduleKey(event, this.contentEl, this.app.workspace.getActiveViewOfType(ItemView) === this, this.host.store, redo => {
          this.clearHover();
          void this.run(() => replayInView(this.host.store, redo, this.root, async ({ date, range }) => {
            if (!this.loaded || !date) return;
            if (date !== this.day) {
              const forward = date > this.day;
              this.selectDay(date);
              await slideCalendar(this.scroller, forward);
            }
            if (range) {
              const {start, end} = this.host.settings.range;
              const height = this.plane.getBoundingClientRect().height;
              await scrollToRange(this.scroller, this.plane, range, minute => height * (minute - start) / (end - start));
            }
          }));
        });
      }, {capture: true});
      // A drag that starts in the padding can end with a click on the scroller.
      this.registerDomEvent(this.contentEl, 'pointerdown', event => {
        const target = event.target as Element;
        if (event.button !== 0 || !event.isPrimary || this.pointer || target.closest('button, .ecn-plane, .ecn-all-day-divider')) return;
        if (event.altKey && this.scroller.contains(target)) this.startPointer(event);
        else this.clearSelection();
      });
    }
    this.registerDomEvent(this.root.doc, 'keydown', (event) => {
      if (event.key === monthModifier) this.monthTodos?.setLinkMode(true);
      this.cancelOnEscape(event);
    }, { capture: true });
    this.registerDomEvent(this.root.doc, 'keyup', (event) => this.releaseModifier(event), { capture: true });
    this.registerDomEvent(this.root.win, 'blur', () => {
      this.monthTodos?.setLinkMode(false);
      this.journalNavigationRequest++;
      this.journalPreviewEpoch++;
      this.cancelPointer();
      this.divider?.cancel();
      this.allDayDrag.cancel();
      this.clearClickMove();
      this.clearHover();
    });
    this.registerDomEvent(this.root.win, 'focus', () => this.scheduleClock());
    this.registerDomEvent(this.root.doc, 'visibilitychange', () => {
      if (!this.root.doc.hidden) this.scheduleClock();
    });
    if (this.kind === 'month') {
      this.registerEvent(this.app.workspace.on('file-open', (file) => this.followFile(file)));
      this.registerEvent(this.app.vault.on('rename', (file, previous) => this.followRenamedFile(file, previous)));
      void this.followFile(this.app.workspace.getActiveFile());
    }
    // Revealing a sidebar tab can hide its sibling without changing the active editor.
    const visibility = new ResizeObserver(() => {
      if (!this.loaded) return;
      this.divider?.cancel();
      if (!this.root.isShown()) this.onHidden();
      else this.divider?.layout(this.rowLimit);
    });
    visibility.observe(this.root);
    this.register(() => visibility.disconnect());
    this.scheduleClock();
  }

  private onHidden() {
    this.closeJournalPreview();
    this.cancelPointer();
    this.allDayDrag.cancel();
    this.clearClickMove();
    this.clearHover();
    this.rangePopover?.close(false);
  }

  private scheduleClock() {
    if (!this.loaded) return;
    if (this.timer !== undefined) this.root.win.clearTimeout(this.timer);
    this.tick();
    this.timer = this.root.win.setTimeout(() => this.scheduleClock(), 60_000 - Date.now() % 60_000);
  }

  private tick() {
    const today = dateKey(new Date());
    if (today !== this.lastToday) {
      if (this.month === shiftMonth(this.lastToday, 0)) this.month = shiftMonth(today, 0);
      if (this.day === this.lastToday) this.day = today;
      this.lastToday = today;
      this.refresh();
    } else if (this.kind === 'timeline') this.drawClock();
  }

  async onClose() {
    this.loaded = false;
    this.divider?.cancel();
    this.divider = undefined;
    this.journalNavigationRequest++;
    this.closeJournalPreview();
    this.monthGrid = undefined;
    this.monthTodos?.dispose();
    this.monthTodos = undefined;
    this.cancelClicks();
    this.cancelPointer();
    this.allDayDrag.cancel();
    this.clearClickMove();
    this.tooltip.clear();
    this.stopClockMotion();
    this.closeTaskMenu?.();
    this.noteNameDialog?.close();
    this.rangePopover?.close(false, true);
    this.journalDialog?.close();
    this.timelineSize?.disconnect();
    this.timelineSize = undefined;
    this.moves = undefined;
    if (this.timer !== undefined) this.root.win.clearTimeout(this.timer);
    this.timer = undefined;
    this.cardMap.clear();
    this.slotCards.clear();
    this.selected.clear();
    this.contentEl.empty();
  }

  refresh(reason: 'layout' | 'notes' = 'layout') {
    if (!this.loaded) return;
    // Autosaves must leave the grid, scroll position and any open preview in place.
    if (reason === 'notes' && this.kind === 'month') {
      this.monthTodos?.update();
      if (this.monthGrid) void this.refreshMonthMarks(this.monthGrid);
      return;
    }
    if (this.pointer || this.allDayDrag.active || this.divider?.active || this.moveByClick || this.rangePopover ||
      this.clicks.size > 0 || this.busy.size > 0) { this.needsRefresh = true; return; }
    if (this.monthGrid) this.closeJournalPreview();
    this.render(true, reason === 'notes');
  }

  refreshJournalSettings() {
    this.journalNavigationRequest++;
    this.journalPreviewEpoch++;
    this.journalDialog?.close();
    if (this.kind === 'month') void this.followFile(this.app.workspace.getActiveFile());
    this.refresh();
  }

  addTask() {
    const now = new Date();
    const hours = this.host.settings.range;
    const from = clamp(this.day === dateKey(now) ? snap(now.getHours() * 60 + now.getMinutes()) : hours.start, hours.start, hours.end - STEP);
    this.newTask({ start: from, end: Math.min(hours.end, from + 30) });
  }

  private switchDay(day: DateKey) {
    this.selectDay(day);
    this.host.syncDay(day);
  }

  selectDay(day: DateKey) {
    const month = shiftMonth(day, 0);
    if (this.kind === 'month') {
      this.day = day;
      if (month !== this.month) this.showMonth(month);
      return;
    }
    if (day === this.day) return;
    this.journalNavigationRequest++;
    this.cancelClicks();
    this.cancelPointer();
    this.clearClickMove();
    this.selected.clear();
    this.day = day;
    this.month = month;
    this.app.workspace.requestSaveLayout();
    this.render(false);
  }

  private showMonth(month: DateKey) {
    this.journalNavigationRequest++;
    this.closeJournalPreview();
    this.month = month;
    this.app.workspace.requestSaveLayout();
    this.render();
  }

  private highlightJournal(selection?: JournalDate) {
    this.activeJournal = selection;
    if (this.monthGrid) selectMonthNote(this.monthGrid.panel, selection);
  }

  private async followFile(file: TFile | null) {
    const request = ++this.activeFileRequest;
    try {
      const selection = file ? await this.host.store.journalDate(file) : undefined;
      if (this.loaded && request === this.activeFileRequest) this.highlightJournal(selection);
    } catch (error) {
      console.error('EssorN Calendar could not identify the active journal.', error);
      if (this.loaded && request === this.activeFileRequest) this.highlightJournal();
    }
  }

  private followRenamedFile(renamed: TAbstractFile, previous: string) {
    const active = this.app.workspace.getActiveFile();
    if (active && (active === renamed || active.path.startsWith(`${previous}/`) || active.path.startsWith(`${renamed.path}/`))) {
      return this.followFile(active);
    }
  }

  async revealActiveJournal(file = this.app.workspace.getActiveFile()) {
    if (!this.loaded || !file || file !== this.app.workspace.getActiveFile()) return;
    const request = ++this.journalNavigationRequest;
    const selection = await this.host.store.journalDate(file);
    if (!selection || !this.loaded || request !== this.journalNavigationRequest || file !== this.app.workspace.getActiveFile()) return;
    this.highlightJournal(selection);
    this.showMonth(shiftMonth(selection.day, 0));
  }

  async openCurrentWeek() {
    const request = ++this.journalNavigationRequest;
    const origin = this.root.doc;
    const today = dateKey(new Date());
    const { rule } = await this.host.store.monthOptions();
    if (this.loaded && this.root.doc === origin && request === this.journalNavigationRequest) {
      await this.openJournal(weekStart(today, rule), 'week', false);
    }
  }

  private openJournal(day: DateKey, period: JournalPeriod, split: boolean) {
    const request = ++this.journalNavigationRequest;
    const origin = this.root.doc;
    const current = () => this.loaded && request === this.journalNavigationRequest && this.root.doc === origin;
    this.journalDialog?.close();
    return this.run(async () => {
      let dialog: CreateJournalDialog | undefined;
      try {
        const opened = await this.host.store.openJournal(day, period, (name) => new Promise((respond) => {
          if (!current() || activeDocument !== origin) {
            respond(false);
            return;
          }
          dialog = this.journalDialog = new CreateJournalDialog(this.app, name, period, respond);
          dialog.open();
        }), split, current);
        if (!opened || !current()) return;
        this.highlightJournal({ day, period });
        if (period !== 'day') return;
        this.day = day;
        this.host.syncDay(day);
        this.app.workspace.requestSaveLayout();
      } finally {
        if (dialog && this.journalDialog === dialog) {
          this.journalDialog = undefined;
          if (dialog.containerEl.isConnected) dialog.close();
        }
      }
    });
  }

  private closeJournalPreview() {
    this.journalPreviewEpoch++;
    const popover = this.hoverPopover;
    // Hiding also cancels the host's pending reveal transition.
    if (popover?.hide) popover.hide();
    else popover?.unload();
  }

  private previewJournal(day: DateKey, period: JournalPeriod, event: PointerEvent, targetEl: HTMLElement, hovering: () => boolean) {
    const epoch = this.journalPreviewEpoch;
    void this.host.store.findJournal(day, period).then((file) => {
      if (file && this.loaded && epoch === this.journalPreviewEpoch && hovering()) this.app.workspace.trigger('hover-link', {
        event, source: this.getViewType(), hoverParent: this, targetEl, linktext: file.path, sourcePath: '',
      });
    }).catch((error: unknown) => console.error('EssorN Calendar could not preview a journal.', error));
  }

  private async journalMenu(day: DateKey, period: JournalPeriod, event: MouseEvent) {
    const anchor = event.currentTarget as HTMLElement | null;
    if (!anchor) return;
    const doc = anchor.ownerDocument;
    const position = { x: event.pageX, y: event.pageY };
    const pending = new AbortController();
    const cancel = () => pending.abort();
    const capture = { capture: true, signal: pending.signal };
    doc.addEventListener('pointerdown', cancel, capture);
    doc.addEventListener('contextmenu', cancel, capture);
    doc.addEventListener('keydown', (key) => { if (key.key === 'Escape') cancel(); }, capture);
    doc.defaultView?.addEventListener('blur', cancel, { signal: pending.signal });
    try {
      await this.run(async () => {
        const file = await this.host.store.findJournal(day, period);
        if (!file || pending.signal.aborted || !this.loaded || !this.monthGrid?.panel.contains(anchor)) return;
        const menu = new Menu();
        menu.addItem((item) => item.setTitle(t('Delete', '删除')).setIcon('trash').onClick(() => {
          void this.run(async () => { await this.app.fileManager.promptForDeletion(file); });
        }));
        this.app.workspace.trigger('file-menu', menu, file, 'calendar-context-menu', null);
        menu.showAtPosition(position, doc);
      });
    } finally {
      cancel();
    }
  }

  private iconButton(parent: HTMLElement, icon: string, label: string, action: (event: MouseEvent) => void) {
    const button = parent.createEl('button', { cls: 'ecn-icon clickable-icon', type: 'button', attr: { 'aria-label': label } });
    setIcon(button, icon);
    setTooltip(button, label);
    button.addEventListener('click', action);
    return button;
  }

  private toggleRangePopover(anchor: HTMLElement, actions: HTMLElement, event: MouseEvent) {
    if (this.rangePopover) { this.rangePopover.close(); return; }
    this.clearClickMove();
    this.clearHover();
    const { range, usual } = this.host.settings;
    this.rangePopover = new RangePopover(anchor, range, usual, async (next, preferred, level) => {
      await this.host.setHours(next, preferred, level);
      this.refresh();
    }, () => {
      this.rangePopover = undefined;
      if (this.needsRefresh) this.root.win.requestAnimationFrame(() => { if (this.needsRefresh) this.refresh(); });
    }, this.host.settings.sidebarAllDayLevel ?? 2);
    const pointerType = (event as PointerEvent).pointerType;
    this.rangePopover.open(actions, this.scroller, event.detail > 0 && (!pointerType || pointerType === 'mouse'));
  }

  private render(preserveScroll = true, preserveHover = false) {
    const anchor = preserveHover && this.kind === 'timeline' ? this.tooltip.target : undefined;
    const hovered = anchor?.dataset.ecnHoverTask;
    const hoverBounds = hovered ? anchor?.getBoundingClientRect() : undefined;
    const pointer = anchor && this.hoverPoint;
    const scroll = {
      timeline: preserveScroll ? this.scroller?.scrollTop ?? 0 : 0,
      allDay: preserveScroll ? this.allDaySection?.querySelector<HTMLElement>('.ecn-all-day-rows')?.scrollTop ?? 0 : 0,
    };
    const focused = this.root.doc.activeElement?.getAttribute('data-ecn-focus');
    const finish = captureMotion(this.root, this.kind !== 'timeline' || this.moves?.active);
    const previousCards = [...this.cardMap.values()];
    this.needsRefresh = false;
    this.closeTaskMenu?.();
    this.closeTaskMenu = undefined;
    this.allDayDrag.cancel();
    this.divider?.cancel();
    this.divider = undefined;
    this.allDaySection = undefined;
    this.rangePopover?.close(false, true);
    if (!hoverBounds) this.tooltip.clear();
    if (!preserveHover) this.hoverPoint = undefined;
    this.stopClockMotion();
    if (this.monthTodos) this.todoScroll = this.monthTodos.list.scrollTop;
    this.monthTodos?.dispose();
    this.monthTodos = undefined;
    this.root.empty();
    this.ticks.clear();
    this.cardMap.clear();
    this.slotCards.clear();
    this.marker = undefined;
    this.clockLabel = undefined;
    this.timelineSize?.disconnect();
    this.preview = undefined;
    this.previewLabel = undefined;
    this.previewIcon = undefined;
    this.previewKey = undefined;
    this.hoveredSlot = undefined;
    this.monthGrid = undefined;

    if (this.kind === 'month') {
      void this.renderMonth(this.root.createDiv({ cls: 'ecn-month-frame' }), this.month, focused);
      return;
    }
    this.renderTimeline(scroll, focused, this.host.settings.range, calendarDate(this.day), previousCards);
    finish();
    if (hovered && hoverBounds) this.restoreTooltip(hovered, hoverBounds, pointer);
  }

  private restoreTooltip(previousTask: string, previousBounds: DOMRect, pointer?: { x: number; y: number }) {
    const hit = pointer && this.root.doc.elementFromPoint(pointer.x, pointer.y);
    if (hit) {
      const card = hit.closest<HTMLElement>('[data-ecn-hover-task]');
      if (card && this.root.contains(card) && !hit.closest(cardEdgeSelector)) {
        this.tooltip.retarget(card);
        return;
      }
    } else {
      const previous = [...this.root.querySelectorAll<HTMLElement>('[data-ecn-hover-task]')]
        .find((card) => card.dataset.ecnHoverTask === previousTask);
      const bounds = previous?.getBoundingClientRect();
      if (previous && bounds && bounds.x === previousBounds.x && bounds.y === previousBounds.y &&
          bounds.width === previousBounds.width && bounds.height === previousBounds.height) {
        this.tooltip.retarget(previous);
        return;
      }
    }
    this.tooltip.dismiss(this.root.win);
  }

  private async renderMonth(frame: HTMLElement, month: DateKey, focused?: string | null) {
    try {
      const { store, settings } = this.host;
      const options = await store.monthOptions().catch((error: unknown) => {
        console.error('EssorN Calendar could not load month preferences.', error);
        return { rule: ISO_WEEK, showWeeks: true };
      });
      if (!this.loaded || !this.root.contains(frame)) return;
      this.monthGrid = renderMonth(frame, month, this.activeJournal, options, {
        browse: (date) => this.showMonth(date),
        open: (day, period, split) => { void this.openJournal(day, period, split); },
        menu: (day, period, event) => { void this.journalMenu(day, period, event); },
        preview: (day, period, event, button, hovering) => this.previewJournal(day, period, event, button, hovering),
      });
      const panel = this.monthGrid.panel;
      this.monthTodos = renderMonthTodos(this.app, panel, {
        tooltip: this.tooltip,
        entries: () => store.vaultEntries(),
        completionTime: task => store.completionTimes.get(task),
        setFilter: (filter, range) => this.host.setTodoFilter(filter, range),
        schedule: () => store.entries(),
        title: ({ task }) => this.taskTitle(task),
        settings,
        create: () => {
          const day = {date: dateKey(new Date()), minute: null};
          new TaskDialog(this.app, {title:'', status:' ', start:day, end:day},
            async (draft, saved) => {
              if (!await this.addMonthTodo(panel, draft, saved)) throw new Error(t('The note was not created.', '未创建日记。'));
            }, undefined, undefined, taskControls(this.host), true).open();
        },
        openEditor: (entry, anchor) => openTaskEditor(this.app, this.host, entry, anchor, true),
        edit: async (entry, title, date, complete, onSaved) => {
          const draft = editTodo(entry.task, title, date);
          if (complete) draft.status = 'x';
          await store.edit(entry, draft, false, complete ? this.monthTodos?.completionFor(entry) : undefined, onSaved);
        },
        complete: (entry) => this.perform(entry, () => store.status(entry, entryDone(entry) ? ' ' : 'x', this.monthTodos?.completionFor(entry))),
        open: (entry) => { void this.run(() => store.open(entry)); },
        menu: (entry, event) => this.taskMenu(entry, event),
      }, this.collapsedTodos);
      this.monthTodos.list.scrollTop = this.todoScroll;
      this.restoreFocus(focused);
      await this.refreshMonthMarks(this.monthGrid);
    } catch (error) {
      console.error('EssorN Calendar could not render the calendar.', error);
    }
  }

  private async addMonthTodo(panel: HTMLElement, draft: TaskEdit, onSaved?: OnTaskSaved) {
    let dialog: CreateJournalDialog | undefined;
    try {
      return await this.host.store.addTodoDraft(draft, this.host.settings.heading, (name) => new Promise((respond) => {
        if (!this.loaded || this.monthGrid?.panel !== panel || this.journalDialog) {
          respond(false);
          return;
        }
        dialog = this.journalDialog = new CreateJournalDialog(this.app, name, 'day', respond);
        dialog.open();
      }), onSaved);
    } finally {
      if (dialog && this.journalDialog === dialog) {
        this.journalDialog = undefined;
        if (dialog.containerEl.isConnected) dialog.close();
      }
    }
  }

  private async refreshMonthMarks(grid: ReturnType<typeof renderMonth>) {
    const request = ++this.monthMarksRequest;
    try {
      const { days, weeks } = grid;
      const marks = await this.host.store.monthMarks(days, weeks);
      if (this.monthGrid === grid && request === this.monthMarksRequest) grid.updateMarks(marks);
    } catch (error) {
      console.error('EssorN Calendar could not load journal indicators.', error);
    }
  }

  private renderTimeline(scroll: { timeline: number; allDay: number }, focused: string | null | undefined, hours: Range, date: Date, previousCards: Block[]) {
    const storedEntries = this.host.store.entries().filter(({ task }) => !isCancelled(task));
    const entries = storedEntries.filter((entry) => onDay(entry, this.day));
    const allDay = orderedAllDay(storedEntries.map(entry => allDayOn(entry, this.day)).filter(entry => entry !== null),
      this.host.settings.allDayOrder?.[this.day]);
    const tasks = [...entries, ...allDay];
    const counted = countedEntries(tasks, this.day);
    const done = counted.filter(entry => entryDone(dayEntry(entry, this.day))).length;
    this.drawTimelineHeader(date, counted.length, done, allDay, scroll.allDay);

    const scroller = this.root.createDiv({ cls: 'ecn-scroll' });
    this.scroller = scroller;
    const trackHover = (event: PointerEvent) => {
      if (event.pointerType !== 'touch') this.hoverPoint = { x: event.clientX, y: event.clientY };
    };
    for (const area of [scroller, this.allDaySection]) {
      area?.addEventListener('pointerover', trackHover, { capture: true });
      area?.addEventListener('pointermove', trackHover, { capture: true });
      area?.addEventListener('pointerleave', () => { this.hoverPoint = undefined; });
    }
    const empty = tasks.length ? undefined : scroller.createDiv({ cls: 'ecn-empty', text: t('No tasks on this day', '这一天没有任务') });
    const surface = scroller.createDiv({ cls: 'ecn-surface' });
    const slots = (hours.end - hours.start) / STEP;
    surface.style.setProperty('--ecn-grid-min', `${Math.max(minimumGridHeight, slots * minimumSlotHeight)}px`);
    this.plane = surface.createDiv({ cls: 'ecn-plane' });
    const firstHour = Math.ceil(hours.start / 60) * 60;
    this.plane.style.setProperty('--ecn-hour-offset', this.percent(firstHour));
    this.plane.style.setProperty('--ecn-line-step', this.percent(hours.start + 60));
    this.gutter = this.plane.createDiv({ cls: 'ecn-selection-gutter', attr: {
      title: t('Drag to select tasks', '拖动框选任务'),
    } });
    const fitGrid = () => {
      const height = Math.min(scroller.clientHeight, scroller.getBoundingClientRect().height);
      if (!height) return;
      const padding = scroller.win.getComputedStyle(scroller);
      const available = height - parseFloat(padding.paddingTop) - parseFloat(padding.paddingBottom) - (empty?.getBoundingClientRect().height ?? 0);
      surface.style.setProperty('--ecn-grid-fit', `${Math.max(0, Math.floor(available))}px`);
    };
    fitGrid();
    this.timelineSize = new ResizeObserver((entries) => {
      if (!this.loaded || this.kind !== 'timeline') return;
      if (entries.some(({ target }) => target === scroller || target === empty)) fitGrid();
      const cards = new Set<HTMLElement>();
      for (const { target } of entries) {
        if (target === this.plane) {
          this.drawTicks(hours);
          this.drawClock();
        }
        else {
          const card = target.closest<HTMLElement>('.ecn-card');
          if (card && this.plane.contains(card)) cards.add(card);
        }
      }
      fitCardTimes(cards);
    });
    this.timelineSize.observe(scroller);
    if (empty) this.timelineSize.observe(empty);
    this.timelineSize.observe(this.plane);
    this.drawTicks(hours);
    const blocks = arrange(tasks, this.day, hours);
    this.moves = new MovePreview(hours, this.plane, (el, range) => this.positionCard(el, range));
    const cards = this.moves.addDay(this.day, this.plane, tasks);
    for (const block of blocks) {
      const element = this.drawCard(block);
      if (element) cards.set(block.task, { element, block });
    }
    const visible = new Set(blocks.map(taskKey));
    for (const previous of previousCards) {
      const key = taskKey(previous);
      if (!this.selected.has(key) || visible.has(key)) continue;
      const replay = isReplayTarget(this.root.doc, previous);
      const sameTask = (block: Block) => block.path === previous.path &&
        (replay ? block.task.line === previous.task.line : block.task.raw === previous.task.raw);
      const matches = blocks.filter(sameTask);
      if (matches.length === 1 && previousCards.filter(sameTask).length === 1) {
        this.selected.delete(key);
        this.selected.add(taskKey(matches[0]));
      }
    }
    for (const key of this.selected) if (!visible.has(key)) this.selected.delete(key);
    this.showSelection(this.selected);
    this.drawClock();
    this.plane.addEventListener('pointerdown', (event) => this.startPointer(event));
    this.plane.addEventListener('pointermove', (event) => { if (!this.pointer) this.showHoverSlot(event); });
    this.plane.addEventListener('lostpointercapture', (event) => this.cancelIfActive(event));
    this.plane.addEventListener('click', (event) => this.finishClickMove(event), { capture: true });
    registerTimeDrop(this.plane, (entry, x, y) => {
      if (x < this.plane.getBoundingClientRect().left) return;
      const date = this.day;
      const minute = this.minuteAt(y);
      const range = 'task' in entry ? dropRange(entry, date, minute, hours) : placementRange(minute, hours, entry.duration());
      return timeTarget(this.plane, range, time => this.percent(time), () => {
        if ('task' in entry) void this.perform(entry, () => this.host.store.placeAllDay(entry, date, range, true));
        else entry.schedule(date, range);
      });
    });
    const clearSlot = () => { if (!this.pointer || this.pointer.cancelled === 'hover') this.drawPreview(); };
    this.plane.addEventListener('pointerleave', clearSlot);
    this.plane.addEventListener('mouseleave', clearSlot);
    scroller.addEventListener('scroll', () => {
      if (this.hoveredSlot && this.hoveredSlot.scrollTop !== scroller.scrollTop) clearSlot();
    });
    scroller.scrollTop = scroll.timeline;
    this.restoreFocus(focused);
  }

  private restoreFocus(focused?: string | null) {
    if (focused && /^[a-z0-9-]+$/.test(focused)) this.root.querySelector<HTMLElement>(`[data-ecn-focus="${focused}"]`)?.focus({ preventScroll: true });
  }

  private percent(minute: number): string {
    const { start, end } = this.host.settings.range;
    return `${(minute - start) * 100 / (end - start)}%`;
  }

  private drawTicks(range: Range) {
    const minutes = timelineTicks(range, this.plane.getBoundingClientRect().height);
    if (minutes.length === this.ticks.size && minutes.every((minute) => this.ticks.has(minute))) return;
    for (const label of this.ticks.values()) label.parentElement?.remove();
    this.ticks.clear();
    for (const minute of minutes) {
      const tick = this.plane.createDiv({ cls: 'ecn-tick' });
      tick.style.top = this.percent(minute);
      const label = tick.createSpan({ text: clock(minute) });
      label.dataset.flowKey = 'tick-' + minute;
      this.ticks.set(minute, label);
    }
  }

  private drawClock(now = new Date()) {
    const minute = now.getHours() * 60 + now.getMinutes();
    const { start, end } = this.host.settings.range;
    const showingClock = this.day === dateKey(now) && minute >= start && minute < end;
    const height = showingClock ? this.plane.getBoundingClientRect().height : 0;
    const toPixel = (time: number) => (time - start) * height / (end - start);
    const y = toPixel(minute);
    const inset = Math.min(16, height / 2);
    const labelY = clamp(y, inset, height - inset);
    for (const [time, label] of this.ticks) {
      label.toggleClass('is-covered', height > 0 && time !== start && time !== end && Math.abs(toPixel(time) - labelY) < 16);
    }
    for (const [card, block] of [...this.cardMap, ...this.slotCards]) card.toggleClass('is-current',
      showingClock && !entryDone(block) && minute >= block.start && minute < block.end);
    if (!showingClock) {
      this.stopClockMotion();
      this.marker?.remove();
      this.clockLabel?.remove();
      this.marker = undefined;
      this.clockLabel = undefined;
      return;
    }
    const oldTime = this.marker?.dataset.time;
    const time = clock(minute);
    if (oldTime !== time || height !== this.clockHeight) this.stopClockMotion();
    this.marker ??= this.plane.createDiv({ cls: 'ecn-now', attr: { 'aria-hidden': 'true' } });
    this.marker.style.top = this.percent(minute);
    this.marker.dataset.time = time;
    this.clockLabel ??= this.plane.createEl('time', { cls: 'ecn-now-label' });
    this.clockLabel.style.top = `${labelY}px`;
    this.clockLabel.dateTime = time;
    this.clockLabel.setAttribute('aria-label', t(`Current time ${time}`, `当前时间 ${time}`));
    const roll = height > 0 && height === this.clockHeight && minute > 0 && oldTime === clock(minute - 1) &&
      !this.root.win.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.clockHeight = height;
    if (roll) {
      const options = { duration: 260, easing: 'cubic-bezier(.22,.72,.24,1)', fill: 'backwards' } as const;
      const slide = [{ translate: `0 ${toPixel(minute - 1) - y}px` }, { translate: '0 0' }];
      const clock = this.clockLabel.animate(slide, options);
      this.clockMotion.push(clock, this.marker.animate(slide, options));
      clock.onfinish = () => this.stopClockMotion();
    }
    this.drawClockDigits(this.clockLabel, time, roll);
  }

  private stopClockMotion() {
    if (!this.clockMotion.length) return;
    for (const animation of this.clockMotion) {
      animation.onfinish = null;
      animation.cancel();
    }
    this.clockMotion.length = 0;
    this.clockLabel?.querySelectorAll<HTMLElement>('[data-previous-digit]')
      .forEach((digit) => { delete digit.dataset.previousDigit; });
  }

  private drawClockDigits(label: HTMLTimeElement, time: string, roll: boolean) {
    const existing = Array.from(label.querySelectorAll<HTMLElement>('.ecn-clock-track'));
    for (const [index, digit] of Array.from(time).entries()) {
      const track = existing[index] ?? label.createSpan({ cls: 'ecn-clock-digit', attr: { 'aria-hidden': 'true' } })
        .createSpan({ cls: 'ecn-clock-track' });
      const previous = track.textContent;
      if (digit === previous) continue;
      track.textContent = digit;
      if (roll && previous) {
        track.dataset.previousDigit = previous;
        this.clockMotion.push(track.animate([{ transform: 'translateY(100%)' }, { transform: 'translateY(0)' }], {
          duration: 260, easing: 'ease-out', fill: 'backwards',
        }));
      }
    }
  }

  private drawTimelineHeader(date: Date, total: number, done: number, allDay: DayNoteTask[], scrollTop: number) {
    const header = this.root.createDiv({ cls: 'ecn-header' });
    const dateRow = header.createDiv({ cls: 'ecn-date-row' });
    const heading = dateRow.createEl('h2', { text: new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric' }).format(date), attr: { title: this.day } });
    heading.createSpan({ cls: 'ecn-weekday', text: new Intl.DateTimeFormat(language, { weekday: 'short' }).format(date) });
    const nav = dateRow.createEl('nav', { cls: 'ecn-nav', attr: { 'aria-label': t('Browse days', '切换日期') } });
    this.iconButton(nav, 'chevron-left', t('Previous day', '前一天'), () => this.switchDay(plusDays(this.day, -1))).dataset.ecnFocus = 'previous';
    const today = nav.createEl('button', { text: t('Today', '今天'), cls: 'ecn-today', type: 'button', attr: { 'aria-label': t('Go to today', '回到今天') } });
    today.dataset.ecnFocus = 'today';
    today.disabled = this.day === dateKey(new Date());
    today.addEventListener('click', () => this.switchDay(dateKey(new Date())));
    this.iconButton(nav, 'chevron-right', t('Next day', '后一天'), () => this.switchDay(plusDays(this.day, 1))).dataset.ecnFocus = 'next';

    const stats = header.createDiv({ cls: 'ecn-stats' });
    const progress = stats.createDiv({ cls: 'ecn-done-count', attr: { 'aria-live': 'polite' } });
    if (total) {
      const ring = progress.createSpan({ cls: 'ecn-progress-ring', attr: { 'aria-hidden': 'true' } });
      ring.style.setProperty('--ecn-progress', `${done / total * 100}%`);
      const ratio = total < 10 ? `${done} / ${total}` : `${done}/${total}`;
      progress.createSpan({ text: t(`${ratio} done`, total < 100 ? `已完成 ${ratio} 项` : `已完成 ${ratio}`) });
    } else {
      progress.setText(t('No plans', '暂无安排'));
    }
    const tools = stats.createDiv({ cls: 'ecn-stats-tools' });
    this.drawAllDay(allDay, scrollTop);

    const hours = this.host.settings.range;
    const actions = tools.createDiv({ cls: 'ecn-actions' });
    const label = `${t('Schedule settings', '日程设置')} · ${clock(hours.start)}–${clock(hours.end)}`;
    const range = this.iconButton(actions, 'settings', label, (event) => this.toggleRangePopover(range, actions, event));
    range.setAttribute('aria-haspopup', 'dialog');
    range.setAttribute('aria-expanded', 'false');
    range.dataset.ecnFocus = 'range';
  }

  private flushAllDay() {
    if (this.loaded && this.needsRefresh) this.root.win.requestAnimationFrame(() => {
      if (this.needsRefresh) this.refresh();
    });
  }

  private drawAllDay(all: DayNoteTask[], scrollTop: number) {
    const level = this.host.settings.sidebarAllDayLevel ?? 2;
    const entries = all.filter(entry => allDayLevel(entry, this.day) <= level);
    const label = t('All day', '全天');
    const section = this.root.createEl('section', { cls: 'ecn-all-day', attr: { id: this.allDayId, 'aria-label': label } });
    this.allDaySection = section;
    const body = section.createDiv({ cls: 'ecn-all-day-body' });
    const gutter = body.createDiv({ cls: 'ecn-all-day-label' });
    gutter.createSpan({text: label});
    gutter.createEl('small', {text: t(String(entries.length), entries.length + ' 项')});
    const rows = body.createDiv({ cls: 'ecn-all-day-rows' });
    this.divider = new AllDayDivider(this.root, section, sidebarBand, {
      continuous: true,
      total: () => entries.length,
      blocked: () => !!this.pointer || this.allDayDrag.active,
      start: () => { this.clearClickMove(); this.clearHover(); },
      save: limit => {
        this.rowLimit = limit;
        this.divider?.layout(this.rowLimit);
        this.flushAllDay();
        void this.run(() => this.host.setAllDayRows(limit));
      },
      flush: () => this.flushAllDay(),
    });
    if (entries.length) this.drawAllDayRows(rows, entries, all);
    else rows.createDiv({cls: 'ecn-band-empty', text: all.length ? t('No matching tasks', '暂无匹配任务') : t('No all-day tasks', '暂无全天任务')});
    this.divider.layout(this.rowLimit);
    rows.scrollTop = scrollTop;
  }

  private drawAllDayRows(rows: HTMLElement, entries: DayNoteTask[], all: DayNoteTask[]) {
    registerDrop(rows, (entry, _x, y) => {
      const from = entries.indexOf(entry);
      if (from < 0) return;
      const buttons = Array.from(rows.children);
      const edge = buttons.findIndex(button => {
        const rect = button.getBoundingClientRect();
        return y < rect.top + rect.height / 2;
      });
      const at = edge < 0 ? buttons.length : edge;
      const target = buttons[at] ?? buttons[buttons.length - 1];
      const marker = at === buttons.length ? 'ecn-insert-after' : 'ecn-insert-before';
      return {
        show: () => { target.addClass(marker); return () => target.removeClass(marker); },
        commit: () => {
          if (at === from || at === from + 1) return;
          const order = allDayKeys(all);
          const visible = new Set(entries);
          const keys = order.filter((_, i) => visible.has(all[i]));
          const [key] = keys.splice(from, 1);
          keys.splice(at > from ? at - 1 : at, 0, key);
          let index = 0;
          const merged = order.map((key, i) => visible.has(all[i]) ? keys[index++] : key);
          void this.run(() => this.host.store.reorder(entry, this.day, merged));
        },
      };
    });
    for (const entry of entries) {
      const { task, timeLabel } = entry;
      const title = this.taskTitle(task);
      const button = rows.createEl('button', { cls: 'ecn-all-day-button', attr: {
        type: 'button', 'aria-pressed': String(isDone(task.status)),
      } });
      labelTaskCard(button, timeLabel ? `${title} · ${timeLabel}` : title);
      markMotion(button,entry);
      button.dataset.ecnHoverTask = JSON.stringify([entry.path, task.line]);
      const { label: color, tag } = taskCardAppearance(task, this.labels, this.host.settings.taskPrefix);
      styleTaskCard(button, isDone(task.status), color);
      drawAllDayContent(button, title, !!fieldValue(task, 'repeat'), task);
      drawChildProgress(button, task, () => this.editTask(entry), allDayLevel(entry, this.day) === 2);
      const scheduled = dayEntry(entry, this.day);
      if (scheduled.slot) drawSlotMark(button, scheduled.slot, () => void this.perform(scheduled,
        () => this.host.store.status(scheduled, entryDone(scheduled) ? ' ' : 'x')));
      this.allDayDrag.bind(button, entry, {
        start: () => {
          if (this.pointer || this.divider?.active) return false;
          this.root.focus({preventScroll:true});
          this.clearClickMove();
          this.clearHover();
          return true;
        },
        toggle: () => void this.perform(entry, () => this.host.store.status(entry, isDone(task.status) ? ' ' : 'x')),
        edit: () => this.editTask(entry),
        open: () => void this.run(() => this.host.store.open(entry)),
      });
      button.addEventListener('pointerenter', (event) => {
        if (!this.allDayDrag.active && event.pointerType !== 'touch') {
          this.tooltip.schedule(button, entry, this.taskTitle(task, false), tag);
        }
      });
      button.addEventListener('pointerleave', () => this.tooltip.dismiss(button.win));
      button.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        this.taskMenu(entry, event);
      });
      button.addEventListener('keydown', (event) => {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault();
          this.taskMenu(entry, button);
        }
      });
    }
  }

  private taskTitle(task: Task, showPrefix = this.host.settings.showTaskPrefix !== false) {
    const hiddenPrefix = showPrefix ? undefined : this.host.settings.taskPrefix;
    return displayTaskTitle(task, hiddenPrefix) || t('Untitled task', '无标题任务');
  }

  private drawCard(block: Block) {
    const { task } = block;
    const interval = onDay(block, this.day);
    if (!interval) return;
    const done = entryDone(block);
    const label = this.taskTitle(task);
    const times = interval.point === undefined ? `${clock(interval.start)}–${clock(interval.end)}` : clock(interval.point);
    const card = this.plane.createEl('button', { type: 'button', cls: 'ecn-card', attr: {
      'aria-pressed': String(done),
    } });
    labelTaskCard(card, `${label} · ${times} · ${done ? t('Done', '已完成') : t('Open', '未完成')}`);
    markMotion(card,block);
    card.dataset.ecnHoverTask = JSON.stringify([block.path, task.line]);
    this.positionCard(card, block);
    const { label: color, tag } = taskCardAppearance(task, this.labels, this.host.settings.taskPrefix);
    styleTaskCard(card, done, color);
    const continuesBefore = interval.continuesBefore || block.start > interval.start;
    const continuesAfter = interval.continuesAfter || block.end < interval.end;
    card.toggleClass('continues-before', continuesBefore);
    card.toggleClass('continues-after', continuesAfter);
    const tooltipTitle = this.taskTitle(task, false);
    drawCardContent(card, block, label, tooltipTitle, times, this.timelineSize, () => this.editTask(block, card));
    if (block.slot) {
      this.slotCards.set(card, block);
      card.dataset.ecnSlot = block.slot.date;
      card.addEventListener('pointerdown', event => event.stopPropagation());
    } else {
      this.cardMap.set(card, block);
      drawTimeHandles(card, continuesBefore, continuesAfter);
    }
    let overBody = false;
    let pressedEdge = false;
    const hitsEdge = (event: MouseEvent) => Boolean((event.target as Element).closest(cardEdgeSelector));
    const leaveBody = () => {
      if (!overBody && this.tooltip.target !== card) return;
      overBody = false;
      this.tooltip.dismiss(card.win);
    };
    card.addEventListener('pointerover', (event) => {
      if (this.pointer || this.moveByClick || event.pointerType === 'touch') return;
      if (hitsEdge(event)) { leaveBody(); return; }
      if (overBody) return;
      overBody = true;
      this.tooltip.schedule(card, block, tooltipTitle, tag);
    });
    card.addEventListener('pointerleave', leaveBody);
    card.addEventListener('focusin', () => {
      if (card.matches(':focus-visible')) this.tooltip.schedule(card, block, tooltipTitle, tag);
    });
    card.addEventListener('focusout', () => this.tooltip.clear());
    card.addEventListener('pointerdown', (event) => {
      this.heldAltClicks.delete(card);
      pressedEdge = hitsEdge(event);
      const pending = this.clicks.get(card);
      if (pending && (event.button !== 0 || pending.mode !== cardClickMode(event, timelineOpenKey === 'Alt') ||
          pressedEdge)) this.cancelClicks(card);
    });
    card.addEventListener('click', (event) => {
      const clickedEdge = pressedEdge || hitsEdge(event);
      pressedEdge = false;
      if (event.detail > 0 && this.heldAltClicks.delete(card)) return;
      if (event.detail > 0 && clickedEdge) return;
      if (this.moveByClick || performance.now() < this.ignoreUntil) return;
      const mode = cardClickMode(event, timelineOpenKey === 'Alt');
      const pending = this.clicks.get(card);
      this.cancelClicks(card);
      if (!mode || event.button !== 0) return;
      if (event.detail === 0 && mode === 'plain') { this.editTask(block, card); return; }
      if (event.detail === 2 && pending?.mode === mode) {
        if (mode === 'plain') this.editTask(block, card);
        else void this.run(() => this.host.store.open(block));
        return;
      }
      if (event.detail !== 1) return;
      if (mode === 'plain') this.tooltip.dismiss(card.win, 0);
      const timer = card.win.setTimeout(() => {
        this.cancelClicks(card);
        if (mode === 'plain' && card.isConnected) void this.perform(block, () => this.host.store.status(block, done ? ' ' : 'x'));
      }, mode === 'plain' ? cardToggleDelay : cardOpenWindow);
      this.clicks.set(card, { timer, mode });
    });
    card.addEventListener('contextmenu', (event) => {
      this.cancelClicks(card);
      // macOS may emit a context menu from a Control + primary-button press.
      if (event.button === 0 && event.ctrlKey && this.pointer?.modifier === 'Control' && this.pointer.element === card) this.cancelPointer();
      event.preventDefault();
      event.stopPropagation();
      this.taskMenu(block, event);
    });
    card.addEventListener('keydown', (event) => {
      if (this.moveByClick) return;
      if (event.key === 'Delete' || event.key === 'Backspace') {
        event.preventDefault();
        if (event.repeat) return;
        if (block.slot) this.editTask(block, card);
        else this.confirmDelete(block);
      } else if (event.key === ' ') { event.preventDefault(); if (!event.repeat) void this.perform(block, () => this.host.store.status(block, done ? ' ' : 'x')); }
      else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); this.taskMenu(block, card); }
    });
    return card;
  }

  private showSelection(selection: Set<string>) {
    for (const [card, block] of this.cardMap) {
      const selected = selection.has(taskKey(block));
      card.toggleClass('is-selected', selected);
      if (selected) card.setAttribute('aria-description', t('Selected. Drag to move the selection.', '已选中。直接拖动即可移动所选任务。'));
      else card.removeAttribute('aria-description');
    }
  }

  private toggleSelection(block: Block) {
    const key = taskKey(block);
    if (!this.selected.delete(key)) this.selected.add(key);
    this.showSelection(this.selected);
  }

  private clearSelection() {
    if (!this.selected.size) return;
    this.selected.clear();
    this.showSelection(this.selected);
    this.drawPreview();
  }

  private cancelClicks(card?: HTMLElement) {
    if (!this.clicks.size) return;
    for (const [target, { timer }] of this.clicks) {
      if (card && target !== card) continue;
      target.win.clearTimeout(timer);
      this.clicks.delete(target);
    }
    if (this.loaded && this.needsRefresh && !this.clicks.size) {
      this.root.win.requestAnimationFrame(() => { if (this.needsRefresh) this.refresh(); });
    }
  }

  private selectionMenu(entries: Entry[]) {
    const onlySlots = entries.length > 0 && entries.every(entry => entry.slot);
    const mixed = !onlySlots && entries.some(entry => entry.slot);
    const remove = (scope: 'selected' | 'main') => this.perform(entries, async () => {
      await this.host.store.deleteTogether(entries, scope);
      this.clearSelection();
    });
    return selectionActions({
      status: status => void this.perform(entries, async () => {
        const changed = await this.host.store.statusTogether(entries, status);
        if (changed) this.clearSelection();
        else {
          new Notice(status === 'x' ? t('All selected tasks are complete.', '选中的任务均已完成。')
            : t('No selected tasks are complete.', '选中的任务均未完成。'));
        }
      }),
      unassign: onlySlots ? () => DeleteDialog.batch(this.app, entries.map(({ task }) => this.taskTitle(task)),
        () => remove('selected'), 'blocks') : undefined,
      remove: () => DeleteDialog.batch(this.app, entries.map(({ task, slot }) =>
        (mixed && slot ? t('[Time block] ', '【时段】') : '') + this.taskTitle(task)),
        () => remove(onlySlots ? 'main' : 'selected'), onlySlots ? 'main' : mixed ? 'mixed' : 'task'),
    });
  }

  private taskMenu(block: Entry | Block, anchor: MouseEvent | HTMLElement) {
    this.clearClickMove();
    this.tooltip.dismiss(this.root.win, 0);
    this.drawPreview();
    this.closeTaskMenu?.();
    const extended = 'clientX' in anchor && anchor.button === 2 && (anchor.metaKey || anchor.ctrlKey);
    if (!extended && 'lane' in block && this.selected.size > 1 && this.selected.has(taskKey(block))) {
      const entries = [...this.cardMap.values()].filter(item => this.selected.has(taskKey(item)));
      this.closeTaskMenu = openTaskMenu(this.root.doc, anchor, this.selectionMenu(entries));
      return;
    }
    const done = entryDone(block);
    const updateStatus = (status: string) => this.perform(block, () => this.host.store.status(
      block.slot && (status === '!' || status === '?') ? { path: block.path, task: block.task } : block, status,
      status === 'x' ? this.monthTodos?.completionFor(block) : undefined));
    const actions = taskActions(done, {
      status: status => void updateStatus(status),
      remove: () => this.confirmDelete(block),
      edit: () => this.editTask(block, anchor),
      unassign: block.slot ? () => void this.perform(block, () =>
        this.host.store.placeAllDay(block, block.slot!.date, null)) : undefined,
    });
    const main = [
      linkDocumentAction(this.app, this.host.store, block, run => void this.perform(block, run)),
      linkPomodoroAction(() => this.host.linkFocus(block)),
    ];
    const source = openSourceAction(() => void this.run(() => this.host.store.open(block)));
    if (!extended) {
      this.closeTaskMenu = openTaskMenu(this.root.doc, anchor, [actions, [...main, source]]);
      return;
    }
    if (!block.slot && 'lane' in block) {
      main.push({ title: t('Move task', '移动任务'), icon: 'move', run: () => this.beginClickMove(block) });
    }
    const groups: TaskMenuAction[][] = [main, [
      { title: t('Create Task Note: Same Name', '创建任务笔记:同名'), icon: 'file-plus',
        run: () => void this.perform(block, () => this.host.store.openTaskNote(block)) },
      { title: t('Create Task Note: Alias', '创建任务笔记:别名'), icon: 'file-plus',
        run: () => void this.perform(block, () => this.host.store.openTaskNote(block, () => this.askTaskNoteName())) },
    ]];
    const selected = findLabel(taskTags(block.task, this.host.settings.taskPrefix), this.labels)?.name;
    groups.push([
      ...this.labels.map(({ name }) => ({
        title: '#' + name, icon: 'tag', checked: selected === name,
        run: () => void this.perform(block, () => this.host.store.setLabel(block, selected === name ? null : name)),
      })),
      { title: t('Edit labels', '编辑标签'), icon: 'tags',
        run: () => new TimelineLabelsDialog(this.app, this.labels, labels => this.host.setLabels(labels), this.host.store).open() },
    ], [
      { title: t('Important', '重要'), icon: 'circle-alert', run: () => void updateStatus('!') },
      { title: t('Question', '有疑问'), icon: 'circle-help', run: () => void updateStatus('?') },
    ], [
      ...[1, 3, 7].map((days) => ({
        title: t(`Postpone ${days} ${days === 1 ? 'Day' : 'Days'}`, `延期 ${days} 天`), icon: 'calendar-clock',
        run: () => void this.perform(block, () => this.host.store.changeDeadline(block, days, false)),
      })),
      ...[1, 3, 7].map((days) => ({
        title: t(days === 1 ? 'Set Due to Tomorrow' : `Set Due to ${days} Days Later`, days === 1 ? '延期到明天' : `延期到${days}天后`),
        icon: 'calendar-check', run: () => void this.perform(block, () => this.host.store.changeDeadline(block, days, true)),
      })),
    ]);
    groups.push([...actions, source]);
    this.closeTaskMenu = openTaskMenu(this.root.doc, anchor, groups);
  }

  private askTaskNoteName() {
    return new Promise<string | undefined>((respond) => {
      this.noteNameDialog?.close();
      const dialog = new TaskNoteNameDialog(this.app, (name) => {
        if (this.noteNameDialog === dialog) this.noteNameDialog = undefined;
        respond(name);
      });
      this.noteNameDialog = dialog;
      dialog.open();
    });
  }

  private confirmDelete(block: Entry) {
    DeleteDialog.single(this.app, this.host, block.task, () => this.host.store.delete(block), { fromSlot: !!block.slot });
  }

  private beginClickMove(block: Block) {
    this.cancelPointer();
    this.cancelClicks();
    this.clearHover();
    this.moveByClick = { block, original: taskInterval(block, this.day) ?? block };
    this.plane.addClass('is-picking-move');
    new Notice(t('Click the new start time. Press Esc to cancel.', '点击新的开始时间，按 Esc 取消。'));
  }

  private clickMoveRange(clientY: number, original: TaskInterval): Range {
    const { range: hours } = this.host.settings;
    const target = slotAt(this.minuteAt(clientY), hours).start;
    return placeTaskInterval(original, target);
  }

  private clearClickMove() {
    if (!this.moveByClick) return;
    this.moveByClick = undefined;
    this.plane.removeClass('is-picking-move');
    this.drawPreview();
  }

  private finishClickMove(event: MouseEvent) {
    const move = this.moveByClick;
    if (!move || event.button !== 0 || event.target === this.gutter || event.detail === 0 || event.altKey || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    event.stopPropagation();
    if (move.modifiedPress || event.detail !== 1) return;
    this.ignoreUntil = performance.now() + 330;
    const range = this.clickMoveRange(event.clientY, move.original);
    this.clearClickMove();
    const { task } = move.block;
    if (range.start === move.original.start && move.original.point === undefined && fieldValue(task, 'start') && task.end) {
      if (this.needsRefresh) this.refresh();
      return;
    }
    const draft = this.draftAt(task, range);
    void this.perform(move.block, () => this.host.store.update(move.block, draft, true));
  }

  private stamp(minute: number): Stamp {
    return stampAt(this.day, minute);
  }

  private draftAt(task: Task, range: Range): Draft {
    return { title: task.title, status: task.status, start: this.stamp(range.start), end: this.stamp(range.end) };
  }

  private draft(task: Task, interval: Range): Draft {
    if ('point' in interval) {
      return { title: task.title, status: task.status, start: this.stamp(interval.start), end: this.stamp(interval.end) };
    }
    const start = task.start?.minute != null ? task.start : this.stamp(interval.start);
    const end = task.end?.minute != null && compareStamp(task.end, start) > 0 ? task.end : this.stamp(interval.end);
    return { title: task.title, status: task.status, start, end };
  }

  private newTask(interval: Range) {
    this.clearClickMove();
    this.clearHover();
    const initial = { title: '', status: ' ', start: this.stamp(interval.start), end: this.stamp(interval.end) };
    new TaskDialog(this.app, initial, (draft, onSaved) => this.host.store.add(draft, this.host.settings.heading, onSaved),
      undefined, undefined, taskControls(this.host)).open();
  }

  private editTask(entry: Entry, anchor?: EditAnchor) {
    this.clearClickMove();
    this.clearHover();
    this.tooltip.clear();
    openTaskEditor(this.app, this.host, entry, anchor);
  }

  private async run(operation: () => Promise<void>) {
    try {
      await operation();
      return true;
    } catch (error) {
      new Notice(error instanceof Error ? error.message : String(error));
      return false;
    }
  }

  private async perform(block: Entry | Entry[], operation: () => Promise<void>) {
    const keys = [block].flat().map((item) => `${item.path}:${item.task.line}`);
    if (keys.some((key) => this.busy.has(key))) return false;
    for (const key of keys) this.busy.add(key);
    try { return await this.run(operation); }
    finally {
      for (const key of keys) this.busy.delete(key);
      if (this.needsRefresh) this.refresh();
    }
  }

  private minuteAt(clientY: number): number {
    const rect = this.plane.getBoundingClientRect();
    const { start, end } = this.host.settings.range;
    return start + (clientY - rect.top) * (end - start) / Math.max(1, rect.height);
  }

  private positionCard(card: HTMLElement, range: Range) {
    const { start, end } = this.host.settings.range;
    card.style.setProperty('--ecn-top', this.percent(Math.max(start, range.start)));
    card.style.setProperty('--ecn-bottom', this.percent(Math.min(end, range.end)));
  }

  private startPointer(event: PointerEvent) {
    const target = event.target as HTMLElement | null;
    if (event.button !== 0 || !event.isPrimary || this.pointer || this.allDayDrag.active || this.divider?.active || !target?.closest) return;
    const card = target.closest<HTMLElement>('.ecn-card');
    if (taskMenuBlocksPointer(this.plane.doc, event)) {
      if (!card) this.clearSelection();
      return;
    }
    if (this.moveByClick) {
      this.moveByClick.modifiedPress = event.altKey || event.metaKey || event.ctrlKey;
      return;
    }
    const block = card ? this.cardMap.get(card) : undefined;
    const inGutter = target === this.gutter;
    if (inGutter && event.pointerType === 'touch') return;
    const press = inGutter ? 'marquee' : pickGesture(Boolean(block), target.dataset.edge, event);
    if (!press) { this.clearSelection(); return; }
    const selected = block && this.selected.has(taskKey(block));
    const gesture = selected && (press === 'create' || press === 'alt-move') ? 'group-move' : press;
    const resizing = gesture === 'start' || gesture === 'end';
    if (resizing && block && this.busy.has(`${block.path}:${block.task.line}`)) return;
    const at = this.minuteAt(event.clientY);
    const original = block ? onDay(block, this.day) ?? block : undefined;
    const interval = block && (gesture === 'move' || gesture === 'alt-move') ? taskInterval(block, this.day) ?? original : undefined;
    const pointer: Pointer = {
      id: event.pointerId, x: event.clientX, y: event.clientY, at,
      type: gesture, element: card ?? this.plane, block, original, interval, active: false,
    };
    if (gesture === 'move') pointer.modifier = event.metaKey ? 'Meta' : 'Control';
    else if (press === 'alt-move') pointer.modifier = 'Alt';
    if (gesture === 'create') {
      const hours = this.host.settings.range;
      const hover = this.hoveredSlot;
      const visible = event.pointerType !== 'touch' && hover && hover.scrollTop === this.scroller.scrollTop
        ? previewAtPress(hover.range, at, this.minuteAt(event.clientY + 1) - at) : undefined;
      if (visible) {
        pointer.anchor = visible;
        pointer.previewedAnchor = true;
      } else if (original) {
        const boundary = target.closest<HTMLElement>(cardEdgeSelector)?.dataset.boundary;
        if (boundary === 'start' || boundary === 'end') pointer.creationEdge = original[boundary];
        pointer.anchor = cardCreationRange(at, hours, pointer.creationEdge);
      } else {
        pointer.anchor = slotAt(at, hours);
      }
    }
    this.drawPreview((!block || pointer.previewedAnchor) && event.pointerType !== 'touch' ? pointer.anchor : undefined, 'create');
    if (selected && (gesture === 'move' || gesture === 'group-move')) {
      pointer.group = [...this.cardMap].filter(([, item]) => this.selected.has(taskKey(item)))
        .map(([element, item]) => ({ element, block: item, original: onDay(item, this.day) ?? item }));
    }
    this.pointer = pointer;
    if (resizing || gesture === 'marquee' || pointer.group || pointer.modifier ||
        (gesture === 'create' && !block && event.pointerType !== 'touch')) event.preventDefault();
    if (resizing) {
      this.plane.addClass('is-resizing');
      pointer.element.addClass('ecn-resizing');
      this.root.doc.body.addClass('ecn-resize-active');
      pointer.resizeTip = this.root.doc.body.createDiv({ cls: 'ecn-resize-tip', attr: { 'aria-hidden': 'true' } });
    }
    if (gesture === 'create' && !block && this.selected.size && event.pointerType !== 'touch') {
      pointer.hold = this.root.win.setTimeout(() => { pointer.held = true; }, HOLD_MS);
    }
    if (card && block && (gesture === 'touch' || gesture === 'create' || gesture === 'alt-move')) {
      pointer.hold = this.root.win.setTimeout(() => {
        pointer.held = true;
        if (gesture === 'alt-move') {
          this.cancelClicks(card);
          this.heldAltClicks.add(card);
          this.tooltip.dismiss(card.win, 0);
          this.showMoveSource(pointer);
        } else if (gesture === 'touch') {
          this.ignoreUntil = performance.now() + 650;
          this.cancelPointer();
          this.taskMenu(block, card);
        } else {
          pointer.previewedAnchor = pointer.creationEdge === undefined;
          this.drawPreview(pointer.anchor, 'create');
        }
      }, gesture === 'touch' ? TOUCH_HOLD_MS : HOLD_MS);
    }
    const listeners = pointer.listeners = new AbortController();
    const capture = { capture: true, signal: listeners.signal };
    // Keep receiving mouse drag events outside the timeline.
    const doc = this.plane.doc;
    doc.addEventListener('pointermove', (next) => this.movePointer(next), capture);
    doc.addEventListener('pointerup', (next) => this.endPointer(next), capture);
    doc.addEventListener('pointercancel', (next) => this.cancelIfActive(next), capture);
    if (event.pointerType !== 'mouse') pointer.element.setPointerCapture(event.pointerId);
  }

  private showHoverSlot(event: PointerEvent) {
    if (this.allDayDrag.active || this.divider?.active || taskMenuBlocksPointer(this.plane.doc)) { this.drawPreview(); return; }
    const hit = this.plane.doc.elementFromPoint(event.clientX, event.clientY);
    if (this.moveByClick) {
      if (hit && hit !== this.gutter && this.plane.contains(hit)) {
        const range = this.clickMoveRange(event.clientY, this.moveByClick.original);
        this.drawPreview({ start: range.start, end: Math.min(range.end, DAY_MINUTES) }, 'adjust');
      } else this.drawPreview();
      return;
    }
    const blank = !event.altKey && event.pointerType !== 'touch' &&
      hit && hit !== this.gutter && this.plane.contains(hit) && !hit.closest('.ecn-card');
    this.drawPreview(blank ? slotAt(this.minuteAt(event.clientY), this.host.settings.range) : undefined, 'hover');
  }

  private movePointer(event: PointerEvent) {
    const pointer = this.pointer;
    if (!pointer) { this.showHoverSlot(event); return; }
    if (pointer.id !== event.pointerId) return;
    if (pointer.cancelled) {
      if (pointer.cancelled === 'hover') this.showHoverSlot(event);
      return;
    }
    const moving = pointer.group || pointer.modifier;
    if (moving && (event.buttons & 1) === 0) {
      if (pointer.type === 'move') this.finishModifiedMove(pointer);
      this.ignoreUntil = performance.now() + 330;
      this.cancelPointer();
      return;
    }
    if (pointer.type !== 'group-move' && pointer.modifier && !this.holdsMoveModifier(pointer, event)) {
      if (pointer.type === 'move') {
        this.finishModifiedMove(pointer);
        this.showHoverSlot(event);
        return;
      }
      if (!pointer.held) { this.cancelPointer({ waitForRelease: 'wait' }); return; }
    }
    const moved = Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) > DRAG_PIXELS;
    const edge = pointer.type === 'start' || pointer.type === 'end' ? pointer.type : undefined;
    if (!edge && !moved && !pointer.active) return;
    if (pointer.type === 'touch') { this.cancelPointer(); return; }
    if (pointer.type === 'alt-move' && !pointer.held) { this.cancelPointer({ waitForRelease: 'wait' }); return; }
    event.preventDefault();
    if (moving) event.stopPropagation();
    if (pointer.hold !== undefined) this.root.win.clearTimeout(pointer.hold);
    if (!pointer.active) {
      if (moving || edge) this.root.focus?.({preventScroll:true});
      if (pointer.block) this.cancelClicks(pointer.element);
      for (const { element } of pointer.group ?? []) {
        const mode = this.clicks.get(element)?.mode;
        if (mode === 'command' || mode === 'control' || mode === 'alt') this.cancelClicks(element);
      }
      this.tooltip.dismiss(pointer.element.win, 0);
      if (pointer.type === 'move' || pointer.group) this.showMoveSource(pointer);
    }
    pointer.active = true;
    if (pointer.type === 'marquee') {
      this.showSelection(this.drawMarquee(pointer, event));
      return;
    }
    if (moving && !this.overMoveGrid(event)) {
      pointer.range = undefined;
      pointer.placement = undefined;
      pointer.delta = undefined;
      this.moves?.clear();
      this.drawPreview();
      return;
    }
    if (pointer.group) {
      this.previewGroup(pointer.group, pointer, event.clientY);
      return;
    }
    const minute = this.minuteAt(event.clientY);
    if (pointer.anchor) {
      const hours = this.host.settings.range;
      pointer.range = pointer.block && !pointer.previewedAnchor ? cardCreationRange(pointer.at, hours, pointer.creationEdge, moved ? minute : undefined)
        : extendSlot(pointer.anchor, minute, hours);
      this.drawPreview(pointer.range, 'create');
    } else if (pointer.block && pointer.original && edge && pointer.resizeTip) {
      pointer.range = resizeRange(edge, minute, this.host.settings.range, pointer.original, event.altKey);
      this.moves?.resize(this.day, pointer.block, pointer.range);
      this.drawResizeTip(pointer.resizeTip, pointer.range, event);
    } else if (pointer.modifier) {
      this.updateDragPlacement(pointer, minute);
    }
  }

  private updateDragPlacement(pointer: Pointer, minute: number) {
    if (!pointer.original || !pointer.interval) return;
    const { preview, placement } = dragPlacement(pointer.interval, pointer.original, pointer.at, minute);
    pointer.range = preview;
    pointer.placement = placement;
    const entry = pointer.block!;
    this.moves?.show(this.day, [{ entry, element: pointer.element, draft: this.draftAt(entry.task, placement) }], entry);
  }

  private drawResizeTip(tip: HTMLElement, range: Range, event: PointerEvent) {
    tip.textContent = `${clock(range.start)}–${clock(range.end)}`;
    tip.style.left = `${event.clientX + 12}px`;
    tip.style.top = `${event.clientY - 28}px`;
  }

  private showMoveSource(pointer: Pointer) {
    this.plane.addClass('is-moving');
    pointer.element.addClass('is-move-source');
    for (const { element } of pointer.group ?? []) element.addClass('is-move-source');
  }

  private overMoveGrid(event: MouseEvent): boolean {
    const target = this.plane.doc.elementFromPoint(event.clientX, event.clientY);
    return Boolean(target && target !== this.gutter && this.plane.contains(target));
  }

  private holdsMoveModifier(pointer: Pointer, event: MouseEvent): boolean {
    if (pointer.modifier === 'Meta') return event.metaKey;
    if (pointer.modifier === 'Control') return event.ctrlKey;
    return event.altKey;
  }

  private releaseModifier(event: KeyboardEvent) {
    if (event.key === monthModifier) {
      this.monthTodos?.setLinkMode(false);
      this.journalPreviewEpoch++;
    }
    const pointer = this.pointer;
    if (!pointer || pointer.cancelled || pointer.type === 'group-move' || event.key !== pointer.modifier) return;
    if (pointer.type === 'move') this.finishModifiedMove(pointer);
    else if (!pointer.held) this.cancelPointer({ waitForRelease: 'wait' });
  }

  private finishModifiedMove(pointer: Pointer) {
    this.cancelPointer({ waitForRelease: 'hover', keepEditPreview: true });
    this.commitPointerEdit(pointer);
  }

  private drawMarquee(pointer: Pointer, event: PointerEvent): Set<string> {
    const plane = this.plane.getBoundingClientRect();
    const bounds = this.scroller.getBoundingClientRect();
    const selectionArea = marqueeBounds(bounds, pointer.x, pointer.y, event.clientX, event.clientY);
    const { left, right, top, bottom } = selectionArea;
    this.marquee ??= this.plane.createDiv({ cls: 'ecn-marquee', attr: { 'aria-hidden': 'true' } });
    Object.assign(this.marquee.style, {
      left: `${left - plane.left - this.plane.clientLeft}px`, top: `${top - plane.top}px`,
      width: `${right - left}px`, height: `${bottom - top}px`,
    });
    const selection = new Set<string>();
    for (const [card, block] of this.cardMap) {
      if (touchesCard(selectionArea, card.getBoundingClientRect())) selection.add(taskKey(block));
    }
    return selection;
  }

  private groupShift(group: NonNullable<Pointer['group']>, pointer: Pointer, clientY: number) {
    return groupDelta(group.map(({ original }) => original), pointer.at, this.minuteAt(clientY), this.host.settings.range);
  }

  private previewGroup(group: NonNullable<Pointer['group']>, pointer: Pointer, clientY: number) {
    const delta = this.groupShift(group, pointer, clientY);
    if (delta === pointer.delta) return;
    pointer.delta = delta;
    this.moves?.show(this.day, this.groupMoves(group, delta), pointer.block!);
  }

  private drawPreview(range?: Range, mode = 'hover') {
    this.hoveredSlot = mode === 'hover' && range ? { range, scrollTop: this.scroller.scrollTop } : undefined;
    if (!range) {
      if (this.preview) this.preview.hidden = true;
      this.previewKey = undefined;
      return;
    }
    const key = `${mode}:${range.start}:${range.end}`;
    if (this.previewKey === key) return;
    this.previewKey = key;
    if (!this.preview) {
      const { preview, label, icon } = createSlotPreview(this.plane);
      this.preview = preview;
      this.previewLabel = label;
      this.previewIcon = icon;
    }
    this.preview.hidden = false;
    this.positionPreview(this.preview, range);
    this.preview.dataset.mode = mode;
    this.previewLabel!.textContent = `${clock(range.start)} – ${clock(range.end)}`;
    this.previewIcon!.hidden = mode !== 'hover';
  }

  private positionPreview(preview: HTMLElement, range: Range) {
    const { start, end } = this.host.settings.range;
    preview.style.top = this.percent(Math.max(range.start, start));
    preview.style.bottom = `calc(100% - ${this.percent(Math.min(range.end, end))})`;
  }

  private clearHover() {
    this.tooltip.clear();
    this.drawPreview();
  }

  private endPointer(event: PointerEvent) {
    const pointer = this.pointer;
    if (!pointer || pointer.id !== event.pointerId) return;
    if (pointer.cancelled) {
      this.ignoreUntil = performance.now() + 330;
      this.cancelPointer({ keepHover: pointer.cancelled === 'hover' && this.overMoveGrid(event) });
      if (this.needsRefresh) this.refresh();
      return;
    }
    if ((pointer.modifier || pointer.group) && (pointer.active || pointer.held)) {
      event.preventDefault();
      event.stopPropagation();
    }
    if (pointer.type === 'marquee') {
      this.selected = pointer.active ? this.drawMarquee(pointer, event) : new Set();
      this.cancelPointer();
      return;
    }
    this.cancelPointer({ keepEditPreview: true });
    if (pointer.type === 'create') {
      if (!pointer.block && !pointer.active && !pointer.held && this.selected.size) {
        this.clearSelection();
        return;
      }
      const selection = creationRange(pointer);
      if (!selection) return;
      this.ignoreUntil = performance.now() + 330;
      this.newTask(selection);
      return;
    }
    if (pointer.modifier && pointer.block && !pointer.active && !pointer.held) {
      if (this.holdsMoveModifier(pointer, event)) this.toggleSelection(pointer.block);
      else this.ignoreUntil = performance.now() + 330;
      return;
    }
    if (pointer.type === 'group-move' && pointer.group && pointer.active) {
      if (this.overMoveGrid(event)) this.previewGroup(pointer.group, pointer, event.clientY);
      else pointer.delta = undefined;
    } else if (pointer.type === 'alt-move') {
      if (!event.altKey) this.ignoreUntil = performance.now() + 330;
      if (!this.overMoveGrid(event)) {
        this.ignoreUntil = performance.now() + 330;
        this.moves?.clear();
        return;
      }
      if (pointer.active) this.updateDragPlacement(pointer, this.minuteAt(event.clientY));
    }
    this.commitPointerEdit(pointer);
  }

  private commitPointerEdit(pointer: Pointer) {
    if (!pointer.active || !pointer.block) return;
    this.ignoreUntil = performance.now() + 330;
    if (pointer.group) {
      if (pointer.delta) {
        const saving = this.moveGroup(pointer.group, pointer.delta);
        this.moves?.settle(saving, () => this.needsRefresh);
      } else this.moves?.clear();
      return;
    }
    const range = pointer.range;
    const { block, original } = pointer;
    if (!range || !original || (original.start === range.start && original.end === range.end)) {
      this.moves?.clear();
      return;
    }
    const edge = pointer.type === 'start' || pointer.type === 'end' ? pointer.type : undefined;
    let saving: Promise<boolean>;
    if (edge && onDay(block, this.day)?.point === undefined) {
      saving = this.perform(block, () => this.host.store.resize(block, edge, this.stamp(range[edge])));
    } else {
      const draft = pointer.placement ? this.draftAt(block.task, pointer.placement)
        : this.adjustedDraft(block, original, range.start - original.start, range.end - original.end);
      saving = this.perform(block, () => this.host.store.update(block, draft, !!pointer.placement || !!edge));
    }
    if (pointer.placement || edge) this.moves?.settle(saving, () => this.needsRefresh);
  }

  private adjustedDraft(block: Block, original: Range, startDelta: number, endDelta: number): Draft {
    const draft = this.draft(block.task, original);
    const update = (stamp: Stamp, delta: number): Stamp => {
      if (delta === 0) return stamp;
      let minute = (stamp.minute ?? 0) + delta;
      let date = stamp.date;
      while (minute < 0) { date = plusDays(date, -1); minute += DAY_MINUTES; }
      while (minute >= DAY_MINUTES) { date = plusDays(date, 1); minute -= DAY_MINUTES; }
      return { date, minute };
    };
    draft.start = update(draft.start, startDelta);
    draft.end = update(draft.end, endDelta);
    return draft;
  }

  private groupMoves(group: NonNullable<Pointer['group']>, delta: number) {
    return group.map(({ block, original, element }) =>
      ({ entry: block, element, draft: this.adjustedDraft(block, original, delta, delta) }));
  }

  private moveGroup(group: NonNullable<Pointer['group']>, delta: number) {
    const updates = this.groupMoves(group, delta);
    return this.perform(group.map(({ block }) => block), async () => {
      const moved = await this.host.store.moveTogether(updates);
      const selection = new Set<string>();
      for (const key of this.selected) {
        selection.add(moved.get(key) ?? key);
      }
      this.selected = selection;
    });
  }

  private cancelIfActive(event: PointerEvent) {
    if (this.pointer?.id === event.pointerId) this.cancelPointer();
  }

  private cancelOnEscape(event: KeyboardEvent) {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    this.journalNavigationRequest++;
    if (!this.pointer && !this.moveByClick && !this.allDayDrag.active && !this.divider?.active) return;
    event.preventDefault();
    event.stopPropagation();
    this.divider?.cancel();
    this.cancelPointer({ waitForRelease: 'wait' });
    this.allDayDrag.cancel();
    if (this.moveByClick) {
      this.clearClickMove();
      if (this.needsRefresh) this.refresh();
    }
  }

  private cancelPointer({ waitForRelease, keepHover = false, keepEditPreview = false }: {
    waitForRelease?: Pointer['cancelled']; keepHover?: boolean; keepEditPreview?: boolean;
  } = {}) {
    const pointer = this.pointer;
    if (!pointer) return;
    if (waitForRelease) pointer.cancelled = waitForRelease;
    else {
      this.pointer = undefined;
      pointer.listeners?.abort();
      if (pointer.element.hasPointerCapture(pointer.id)) pointer.element.releasePointerCapture(pointer.id);
    }
    if (pointer.hold !== undefined) this.root.win.clearTimeout(pointer.hold);
    pointer.element.removeClass('is-move-source', 'ecn-resizing');
    this.plane.removeClass('is-moving');
    this.plane.removeClass('is-resizing');
    pointer.resizeTip?.parentElement?.removeClass('ecn-resize-active');
    pointer.resizeTip?.remove();
    pointer.resizeTip = undefined;
    if (!keepEditPreview && pointer.cancelled !== 'hover') this.moves?.clear();
    if (!keepHover) this.drawPreview();
    for (const item of pointer.group ?? []) {
      item.element.removeClass('is-move-source');
    }
    if (pointer.type === 'marquee') {
      this.marquee?.remove();
      this.marquee = undefined;
      this.showSelection(this.selected);
    }
    if (!waitForRelease && this.needsRefresh) this.root.win.requestAnimationFrame(() => { if (this.needsRefresh) this.refresh(); });
  }
}
