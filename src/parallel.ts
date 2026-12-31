import { WeekResizePreview } from './week-resize-preview.ts';
import { planSpanResize, spanResizeEdit, type SpanEdge, type SpanResize } from './span-resize.ts';
import { ArrangePanel } from './arrange-panel.ts';
import { extendAllDay, scheduleEdit, taskDates } from './arrange-tasks.ts';
import { captureMotion } from './schedule-motion.ts';
import { MovePreview } from './move-preview.ts';
import { replayInView, scheduleKey, scrollToRange, slideCalendar, waitForNavigation, type ReplayTarget } from './schedule-replay.ts';
import { ItemView, Notice, setIcon } from 'obsidian';
import type { WorkspaceLeaf, ViewStateResult } from 'obsidian';
import { AllDayGesture, registerDrop, registerTimeDrop, timeTarget } from './all-day-drag.ts';
import { AllDayDivider } from './all-day-resize.ts';
import type { EditAnchor } from './subtask-dialog.ts';
import { DeleteDialog, TaskDialog, openTaskEditor, taskControls, type DeletionHost } from './dialogs.ts';
import { DRAG_PIXELS, HOLD_MS, pickGesture, previewAtPress, slotAt, TOUCH_HOLD_MS } from './gestures.ts';
import { taskCardAppearance } from './label-settings.ts';
import { chinese, language, t } from './labels.ts';
import { activeSlots, arrange, countedEntries, dayEntry, dropRange, entryDone, onDay, placementRange, timelineTicks, type Entry } from './layout.ts';
import { drawChildProgress, labelTaskCard } from './task-card.ts';
import { fieldValue, moveAllDayTask, resizeTask, taskTags, withoutTaskPrefix, type Draft } from './markdown.ts';
import { arrangeBars, bandHeight, bandRow, cardDrop, dayCount, indexTasks, minimumDayWidth,
  selectionDraft, visibleBarRows, weekBand, WeekColumns, weekInset as inset, weekZoom, zoomHour, zoomScroll,
  type Bar, type DaySpan, type CardAction, type CardDrop, type GridPoint } from './parallel-layout.ts';
import { drawLunarDate } from './month-date.ts';
import { matchesStatus, monthRows, moveMonth } from './month-layout.ts';
import { PlannerTimeline } from './planner-timeline.ts';
import { PlannerMonth } from './planner-month.ts';
import { PlannerFilter } from './planner-filter.ts';
import { PlannerTools, viewName, type Mode } from './planner-tools.ts';
import { DayScroll, overscan } from './parallel-scroll.ts';
import { daysBetween } from './recurrence.ts';
import { applyLabelColor, defaultLabels, findLabel, type Settings, type TimelineLabel } from './settings.ts';
import { parallelViewType, viewTypes } from './sidebar.ts';
import type { TaskStore } from './store.ts';
import { displayTaskTitle } from './task-title.ts';
import { createSlotPreview, drawAllDayContent, drawCardContent, drawSlotMark, drawTimeHandles, fitCardTimes, styleTaskCard } from './task-card.ts';
import { linkPomodoroAction, openSourceAction, openTaskMenu, taskActions, taskMenuBlocksPointer } from './task-menu.ts';
import { CardTooltip } from './task-tooltip.ts';
import { DAY_MINUTES, calendarDate, clamp, clock, dateKey, parseStamp, plusDays, shiftMonth, stampAt, type DateKey, type Range, type Stamp } from './time.ts';
import { dateSpan, editTodo, timedSchedule } from './todos.ts';

interface ParallelHost extends DeletionHost {
  store: TaskStore;
  linkFocus: (entry: Entry) => void;
  setLabels: (labels: TimelineLabel[]) => Promise<void>;
  saveWeek: (changes: Pick<Settings, 'parallelReturnTop' | 'weekHourHeight' | 'weekAllDayRows' | 'timelineLayout' | 'timelineDayWidth'>) => Promise<void>;
}

interface CardPress {
  el: HTMLElement; entry: Entry; action?: CardAction;
  side?: { x: number; y: number; vertical: boolean };
}

interface Selection {
  id: number; from: GridPoint; x0: number; y0: number; x: number; y: number;
  card?: CardPress; fine: boolean; allDay: boolean; moved: boolean; touch: boolean; at: number; scroll?: 'x' | 'y';
  mouseCreate?: AbortController;
  previewDraft?: Draft;
  resize?: WeekResizePreview;
}

const turnPixels = 12;
const weekday = new Intl.DateTimeFormat(language, { weekday: 'short' });
const shortDate = new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric' });
const monthDay = (date: DateKey) => Number(date.slice(5, 7)) + '/' + Number(date.slice(8));

function button(parent: HTMLElement, cls: string, label: string, action: () => void, icon?: string) {
  const el = parent.createEl('button', { cls, type: 'button', attr: { 'aria-label': label, title: label } });
  if (icon) setIcon(el, icon);
  else el.setText(label);
  el.addEventListener('click', action);
  return el;
}

export class ParallelView extends ItemView {
  private mode: Mode = 'week';
  private selected = dateKey(new Date());
  private tools!: PlannerTools;
  private panel!: ArrangePanel;
  private filters = new PlannerFilter();
  private month!: PlannerMonth;
  private timeline!: PlannerTimeline;
  private timelineFirst?: DateKey;
  private weekScroll = 0;
  private restoreScroll = true;
  private first?: DateKey;
  private expanded = true;
  private today = dateKey(new Date());
  private columns = new WeekColumns(0);
  private focusDay?: { day: DateKey; first: DateKey };
  private scale = 1;
  private hourHeight?: Settings['weekHourHeight'];
  private zoomFrame?: number;
  private zoomSave?: number;
  private zoomY = 0;
  private bandRows = 1;
  private rowLimit?: number;
  private divider!: AllDayDivider;
  private loaded = false;
  private dirty = true;
  private tasks = indexTasks([]);
  private root!: HTMLElement;
  private returnButton!: HTMLButtonElement;
  private cancelReturnDrag?: () => void;
  private todayIndex = 0;
  private toggle!: HTMLButtonElement;
  private head!: HTMLElement;
  private dates!: HTMLElement;
  private band!: HTMLElement;
  private bandClip!: HTMLElement;
  private bands!: HTMLElement;
  private bandPreview!: HTMLElement;
  private scroller!: HTMLElement;
  private axis!: HTMLElement;
  private clip!: HTMLElement;
  private grid!: HTMLElement;
  private preview!: HTMLElement;
  private ruler?: HTMLElement;
  private hover!: ReturnType<typeof createSlotPreview>;
  private hoveredSlot?: { date: DateKey; range: Range };
  private hint!: HTMLElement;
  private scroll!: DayScroll;
  private focusCells: { el: HTMLElement; i: number }[] = [];
  private bars: { el: HTMLElement; start: number; end: number; marks: { day: number; el: HTMLElement }[] }[] = [];
  private tooltip: CardTooltip;
  private closeTaskMenu?: () => void;
  private allDayDrag = new AllDayGesture(() => {
    if (this.loaded && this.dirty) this.root.win.requestAnimationFrame(() => this.flush());
  });
  private cardSize?: ResizeObserver;
  private cards = new WeakMap<HTMLElement, Entry>();
  private drag?: Selection;
  private moves?: MovePreview;
  private allocation?: { entry: Entry; element: HTMLElement };
  private edgeTimer?: number;
  private single?: { entry: Entry; timer: number; modified: boolean };
  private changing = new Set<string>();

  constructor(leaf: WorkspaceLeaf, private host: ParallelHost) {
    super(leaf);
    this.tooltip = new CardTooltip(host);
  }
  getViewType() { return parallelViewType; }
  getDisplayText() { return viewName(this.mode); }
  getIcon() { return this.mode === 'timeline' ? 'chart-no-axes-gantt' : this.mode === 'month' ? 'calendar-days' : 'columns-3'; }
  private get labels() { return this.host.settings.labels ?? defaultLabels(chinese); }
  private get hours() { return this.host.settings.range; }
  private get count() { return this.columns.count; }
  private get last() { return plusDays(this.first!, this.count - 1); }

  private get laneReady() {
    return this.scroller?.clientHeight > 0 && this.root.win.getComputedStyle(this.scroller).flexDirection === 'column-reverse';
  }

  // The reversed scroller measures up from its bottom. Persist and zoom
  // in the original, top-relative coordinates, including in older layouts.
  private get laneScroll() {
    const s = this.scroller;
    return this.laneReady ? Math.max(0, s.scrollHeight - s.clientHeight + s.scrollTop) : this.weekScroll;
  }

  private set laneScroll(top: number) {
    const s = this.scroller;
    s.scrollTop = top - (s.scrollHeight - s.clientHeight);
  }

  private syncLaneScroll() {
    if (this.mode !== 'week' || !this.laneReady) return;
    if (this.restoreScroll) {
      this.laneScroll = this.weekScroll;
      this.band.removeClass('ep-restoring');
      this.restoreScroll = false;
    }
    this.weekScroll = this.laneScroll;
  }

  getState() {
    const timelineFirst = this.timeline?.first ?? this.timelineFirst;
    return { first: this.focusDay?.first ?? this.first, ...(timelineFirst ? { timelineFirst } : {}),
      expanded: this.expanded, mode: this.mode, selected: this.selected,
      scrollTop: this.mode === 'week' && !this.restoreScroll ? this.laneScroll : this.weekScroll };
  }

  async setState(state: Record<string, unknown>, result: ViewStateResult) {
    const valid = (value: unknown): value is DateKey =>
      typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) && !!parseStamp(value);
    this.focusDay = undefined;
    if (valid(state.first)) this.first = state.first;
    if (valid(state.selected)) this.selected = state.selected;
    this.timelineFirst = valid(state.timelineFirst) ? state.timelineFirst : undefined;
    this.timeline?.reset();
    this.timeline?.restore(this.timelineFirst);
    this.mode = state.mode === 'month' || state.mode === 'timeline' ? state.mode : 'week';
    this.expanded = state.expanded !== false;
    if (typeof state.scrollTop === 'number' && Number.isFinite(state.scrollTop)) {
      this.weekScroll = state.scrollTop;
      this.restoreScroll = true;
    }
    if (this.loaded) this.syncMode();
    this.refresh();
    await super.setState(state, result);
  }

  private syncMode() {
    this.root.hidden = this.mode !== 'week';
    this.month.el.hidden = this.mode !== 'month';
    this.timeline.el.hidden = this.mode !== 'timeline';
    // Keep the existing leaf (including pinned tabs) when only its display name changes.
    (this.leaf as WorkspaceLeaf & { updateHeader?: () => void }).updateHeader?.();
    this.containerEl.querySelector('.view-header-title')?.setText(this.getDisplayText());
  }

  showMode(mode: Mode) {
    if (this.mode === mode || !this.loaded || this.panel?.busy) return;
    this.closeTaskMenu?.();
    this.cancelSelection();
    this.cancelReturnDrag?.();
    this.divider?.cancel();
    this.finishZoom();
    this.allDayDrag.cancel();
    this.hideHover();
    this.tooltip.clear();
    this.scroll.reset();
    this.month.reset();
    this.timeline.reset();
    if (this.mode === 'week') {
      this.weekScroll = this.laneScroll;
      this.restoreScroll = true;
      if (this.first && (this.selected < this.first || this.selected > this.last)) {
        this.selected = plusDays(this.first, Math.floor(this.count / 2));
      }
      if (this.focusDay) {
        this.selected = this.focusDay.day;
        this.first = this.focusDay.first;
        this.focusDay = undefined;
      }
    }
    this.mode = mode;
    this.syncMode();
    if (mode === 'timeline' && this.timeline.first) this.timeline.reveal(this.selected);
    if (mode === 'week') {
      this.columns = new WeekColumns(this.clip.getBoundingClientRect().width);
      if (!this.first || this.selected < this.first || this.selected > this.last) {
        this.first = plusDays(this.selected, -Math.floor(this.count / 2));
      }
    }
    this.render();
    (mode === 'week' ? this.root : mode === 'month' ? this.month.el : this.timeline.el).focus({ preventScroll: true });
    this.savePosition();
  }

  private navigate(day: DateKey) {
    const changed = this.selected.slice(0, 7) !== day.slice(0, 7);
    this.selected = day;
    if (changed) this.render();
    this.savePosition();
  }

  private replay(redo: boolean) {
    this.tooltip.clear();
    this.hideHover();
    void replayInView(this.host.store, redo, this.contentEl, target => this.revealHistory(target))
      .catch(error => this.error(error));
  }

  private async revealHistory({ entry, date, range }: ReplayTarget) {
    if (!this.loaded || !date) return;
    const forward = date > this.selected;
    if (this.mode === 'month') {
      this.month.closeDetail();
      if (!this.month.containsDate(date)) {
        this.navigate(date);
        await slideCalendar(this.month.el, forward);
      }
      return;
    }
    if (this.mode === 'timeline' && !range) {
      if (this.timeline.revealTask(date, entry)) {
        this.savePosition();
        await slideCalendar(this.timeline.el, forward);
      }
      return;
    }
    // Timed cards only have a position on the week grid.
    if (this.mode === 'timeline') {
      this.selected = date;
      this.showMode('week');
    }
    if (!range && !this.expanded) this.toggleAll();
    if (this.first && (date < this.first || date > this.last)) {
      const delta = daysBetween(this.first, date) - Math.floor(this.count / 2);
      if (Math.abs(delta) <= 21 && !this.root.doc.hidden) {
        this.scroll.travel(delta);
        await waitForNavigation(this.root, 800, () => this.loaded && this.scroll.moving);
        if (!this.loaded || this.mode !== 'week') return;
      }
      if (date < this.first || date > this.last || this.scroll.moving) {
        this.scroll.reset();
        this.shift(daysBetween(this.first, date) - Math.floor(this.count / 2));
        this.savePosition();
        await slideCalendar(this.root, delta > 0);
      }
    }
    if (range) await scrollToRange(this.scroller, this.grid, range, minute => this.y(minute));
  }

  async loadWeekRule() {
    const { rule } = await this.host.store.monthOptions();
    if (!this.loaded) return;
    this.month.rule = rule;
    if (this.mode === 'month') this.render();
  }

  async onOpen() {
    this.contentEl.empty();
    this.contentEl.addClass('ecn-parallel-content');
    const step = (n: number) => {
      if (this.mode === 'week') this.scroll.step(n);
      else if (this.mode === 'timeline') this.timeline.step(n);
      else this.navigate(n ? moveMonth(this.selected, n) : dateKey(new Date()));
    };
    this.tools = new PlannerTools(this.contentEl, this.filters, {
      switch: mode => this.showMode(mode),
      step,
      filter: () => {
        this.panel.invalidate();
        this.month.reset();
        this.tasks = this.filters.filtered();
        this.render();
      },
      counts: (first, last) => {
        if (this.mode === 'month') {
          const rows = monthRows(first, this.month.rule);
          return this.filters.counts(rows[0][0], rows[rows.length - 1][6], false);
        }
        return this.filters.counts(first, last, this.mode === 'timeline');
      },
    });
    const settings = this.host.settings;
    this.panel = new ArrangePanel(this.contentEl, {
      store: this.host.store, filters: this.filters, title: entry => this.taskTitle(entry),
      mode: () => this.mode, refresh: () => this.refresh(), error: error => this.error(error),
      replay: redo => this.replay(redo),
      color: (entry, node) => {
        const { label } = taskCardAppearance(entry.task, this.labels, settings.taskPrefix);
        if (label) applyLabelColor(node, label);
      },
      week: () => ({ hours: this.hours, minute: (x,y) => this.point(x,y).minute,
        y: minute => this.y(minute), scroll: delta => this.scroll.step(delta),
        reserve: date => this.month.reserve(date), card: el => this.cards.get(el) }),
    });
    this.registerDomEvent(this.contentEl.doc, 'keydown', event => {
      if (this.app.workspace.getActiveViewOfType(ItemView) === this || this.contentEl.contains(event.target as Node))
        this.panel.key(event);
    }, { capture: true });
    this.hourHeight = settings.weekHourHeight;
    this.rowLimit = settings.weekAllDayRows;
    const resize = ({ entry, first }: DaySpan, edge: 'start' | 'end', stamp: Stamp) => void this.change(entry, () => {
      const store = this.host.store;
      if (this.panel?.open && !entry.slot) return this.panel.adjust(entry, edge === 'end' && !entry.task.start
        ? scheduleEdit(dateSpan(first,stamp.date)) : (task,today) => resizeTask(task,edge,stamp,today));
      // A due-only bar needs an explicit start before its end can move independently.
      if (edge === 'end' && !entry.task.start) {
        return store.arrangeTask(entry, scheduleEdit(dateSpan(first, stamp.date)));
      }
      return store.resize(entry, edge, stamp);
    });
    const move = (entry: Entry, delta: number) => void this.change(entry, () => {
      const edit = (task: Entry['task'], today: DateKey) => moveAllDayTask(task, delta, today);
      return this.panel.open ? this.panel.adjust(entry, edit) : this.host.store.arrangeTask(entry, edit);
    });
    this.timeline = new PlannerTimeline(this.contentEl, {
      settings, resize, move, panel: this.panel,
      labels: () => this.labels,
      label: entry => findLabel(taskTags(entry.task, settings.taskPrefix), this.labels),
      title: entry => this.taskTitle(entry).replace(/\s+\^[\w-]+$/, ''),
      range: (first, last) => {
        this.tools.update('timeline', first, last, this.today);
        if (this.selected < first || this.selected > last) this.selected = plusDays(first, Math.floor(daysBetween(first, last) / 2));
      },
      changed: () => { this.savePosition(); this.flush(); },
      save: (timelineLayout, timelineDayWidth) => void this.host.saveWeek({ timelineLayout, timelineDayWidth })
        .catch(error => this.error(error)),
      toggle: entry => void this.complete(entry),
      edit: (entry, anchor) => this.edit(entry, anchor),
      open: entry => void this.host.store.open(entry).catch(error => this.error(error)),
      menu: (entry, anchor) => this.taskMenu(entry, anchor),
      create: (first, last, label) => {
        const draft = selectionDraft({ date: first, minute: 0 }, { date: last, minute: 0 }, this.hours, true);
        const category = label ?? this.labels.find(item => item.name === this.filters.single);
        if (category) draft.title = '#' + category.name;
        this.createTask(draft);
      },
    }, this.tooltip);
    this.timeline.restore(this.timelineFirst);
    this.month = new PlannerMonth(this.app, this.contentEl, {
      panel: this.panel,
      tooltip: this.tooltip,
      schedule: () => this.host.store.entries(),
      settings,
      title: (entry, el) => {
        const { label } = taskCardAppearance(entry.task, this.labels, this.host.settings.taskPrefix);
        if (label) {
          el.addClass('is-labeled');
          applyLabelColor(el, label);
        }
        return this.taskTitle(entry);
      },
      complete: entry => this.complete(entry),
      openEditor: (entry, anchor) => this.edit(entry, anchor),
      edit: async (entry, title, date, toggle, onSaved) => {
        const draft = editTodo(entry.task, title, date);
        if (toggle && !entry.slot) draft.status = entryDone(entry) ? ' ' : 'x';
        await this.host.store.edit(entry, draft, toggle && !!entry.slot, undefined, onSaved);
      },
      open: entry => void this.host.store.open(entry).catch(error => this.error(error)),
      menu: (entry, anchor) => this.taskMenu(entry, anchor),
      create: (a, b) => this.createTask(selectionDraft({ date: a, minute: 0 }, { date: b, minute: 0 }, this.hours, true)),
      resize: (entry, next) => this.saveSpanResize(entry, next), move,
      week: day => { this.selected = day; this.showMode('week'); },
      navigate: day => this.navigate(day),
      step,
    });
    this.root = this.contentEl.createDiv({ cls: 'ecn-parallel', attr: { tabindex: '0' } });
    const root = this.root;
    this.registerDomEvent(root.win, 'keydown', event => {
      if (this.drag || this.month.dragging || this.timeline.busy || this.allDayDrag.active || this.divider?.active ||
          this.cancelReturnDrag || this.panel.dragging) return;
      scheduleKey(event, this.contentEl, this.app.workspace.getActiveViewOfType(ItemView) === this, this.host.store, redo => this.replay(redo));
    }, {capture: true});
    this.head = root.createDiv({ cls: 'ep-row ep-header' });
    const corner = this.head.createDiv({ cls: 'ep-gutter ep-corner', attr: { 'aria-hidden': 'true' } });
    setIcon(corner, 'calendar-days');
    this.dates = this.track(this.head);
    this.band = root.createDiv({ cls: 'ep-row ep-band' });
    const bandLabel = this.band.createDiv({ cls: 'ep-gutter ep-band-label' });
    const allDayLabel = t('All day', '全天');
    this.toggle = button(bandLabel, 'ep-fold', allDayLabel, () => this.toggleAll(), 'sun');
    this.toggle.createSpan({ text: allDayLabel });
    setIcon(this.toggle.createSpan(), 'chevron-up');
    this.bands = this.track(this.band);
    this.bandClip = this.bands.parentElement!;
    this.bandPreview = this.band.createDiv({ cls: 'ep-preview ep-band-preview' });
    this.divider = new AllDayDivider(root, this.band, weekBand, {
      total: () => this.bandRows,
      blocked: () => !!this.drag || this.allDayDrag.active,
      start: () => { this.hideHover(); this.tooltip.clear(); },
      save: limit => this.setBandLimit(limit),
      flush: () => this.flush(),
    });
    const body = root.createDiv({ cls: 'ep-body' });
    const back = t('Return to today', '返回今天');
    this.returnButton = button(root, 'ep-return', back, () => {
      this.root.focus({ preventScroll: true });
      this.scroll.travel(daysBetween(this.first!, dateKey(new Date())) - Math.floor(this.count / 2));
    }, 'corner-down-left');
    this.returnButton.createSpan({ text: back });
    this.returnButton.hidden = true;
    this.bindReturnDrag();
    this.scroller = body.createDiv({ cls: 'ep-scroller' });
    const surface = this.scroller.createDiv({ cls: 'ep-row ep-surface' });
    this.axis = surface.createDiv({ cls: 'ep-gutter' });
    this.grid = this.track(surface);
    this.clip = this.grid.parentElement!;
    this.preview = this.clip.createDiv({ cls: 'ep-preview' });
    this.hover = createSlotPreview(this.clip);
    this.hover.preview.dataset.mode = 'hover';
    this.hover.preview.hidden = this.bandPreview.hidden = true;
    this.hint = root.createDiv({ cls: 'ep-hint' });
    this.preview.hidden = this.hint.hidden = true;

    this.scroll = new DayScroll(root.win, () => this.columns.width, days => this.shift(days),
      offset => this.translate(offset), () => { this.savePosition(); this.flush(); });
    const header = this.dates.parentElement!;
    this.scroll.bindHeader(header);
    header.addEventListener('dblclick', event => {
      if (!this.first || this.drag || this.allDayDrag.active || this.divider?.active || event.button !== 0) return;
      event.preventDefault();
      const i = this.columns.dayAt(event.clientX - header.getBoundingClientRect().left);
      this.toggleFocus(plusDays(this.first, i));
    });
    this.axis.title = t('Pinch or Ctrl + scroll to zoom. Double-click to reset.', '双指捏合或 Ctrl + 滚轮缩放，双击恢复默认');
    this.axis.addEventListener('dblclick', event => {
      if (this.drag || this.allDayDrag.active) return;
      this.finishZoom();
      const finish = captureMotion(this.root);
      this.hourHeight = undefined;
      this.applyZoom(event.clientY);
      finish();
      this.saveZoom();
    });
    root.addEventListener('wheel', event => {
      if (event.ctrlKey) {
        event.preventDefault();
        event.stopPropagation();
      }
      if (this.drag || this.cancelReturnDrag || this.allDayDrag.active || this.divider?.active) return;
      if (event.ctrlKey) this.zoom(event);
      else this.scroll.wheel(event);
    }, { passive: false, capture: true });
    this.cardSize = new ResizeObserver(changes => {
      const cards = new Set(changes.map(change => change.target.closest<HTMLElement>('.ecn-card')));
      fitCardTimes(cards);
    });
    this.bindSelection(this.clip, false);
    this.bindSelection(this.bandClip, true);
    this.clip.addEventListener('pointerleave', () => this.hideHover());
    this.scroller.addEventListener('scroll', () => {
      this.hideHover();
      if (!this.restoreScroll) this.weekScroll = this.laneScroll;
    });
    const weekArrow = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing || event.defaultPrevented ||
        this.drag || this.cancelReturnDrag || this.divider?.active || this.allDayDrag.active ||
        (event.target as HTMLElement).closest('input, textarea, select, [contenteditable=true]') ||
        taskMenuBlocksPointer(root.doc)) return;
      event.preventDefault();
      this.scroll.step(event.key === 'ArrowLeft' ? -1 : 1);
    };
    this.registerDomEvent(this.contentEl, 'keydown', event => {
      if (this.mode === 'month') return this.month.arrow(event);
      if (this.mode === 'timeline') {
        if (!event.defaultPrevented && !event.altKey && !event.ctrlKey && !event.metaKey &&
            !(event.target as Element).matches('input') && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
          event.preventDefault();
          this.timeline.step(event.key === 'ArrowLeft' ? -1 : 1);
        }
        return;
      }
      weekArrow(event);
    });
    registerDrop(this.bandClip, (entry, x, y) => {
      const { date } = this.point(x, y);
      return this.allDayTarget(entry, date, null);
    });
    registerTimeDrop(this.clip, (entry, x, y) => {
      const { date, minute } = this.point(x, y);
      const plane = this.grid.querySelector<HTMLElement>('[data-date="' + date + '"]');
      if (!plane || plane.inert) return;
      if ('task' in entry) return this.allDayTarget(entry, date, dropRange(entry, date, minute, this.hours));
      const range = placementRange(minute, this.hours, entry.duration());
      return timeTarget(plane, range, time => this.y(time) + 'px', () => entry.schedule(date, range));
    });
    this.registerDomEvent(root.doc, 'keydown', event => {
      if (this.mode === 'timeline') {
        if (event.key === 'Escape' && this.timeline.busy) {
          event.preventDefault();
          event.stopPropagation();
          this.timeline.cancel();
          this.flush();
        }
        return;
      }
      if (this.mode === 'month') {
        if (event.key === 'Escape') this.month.escape(event);
        // Replacing a focused cell can leave the document body focused between key presses.
        else if (event.target === root.doc.body && this.app.workspace.getActiveViewOfType(ItemView) === this) this.month.arrow(event);
        return;
      }
      if (event.target === root.doc.body && this.app.workspace.getActiveViewOfType(ItemView) === this) weekArrow(event);
      if (event.key === 'Escape' && (this.drag || this.cancelReturnDrag || this.divider?.active)) {
        event.preventDefault();
        event.stopPropagation();
        this.cancelReturnDrag?.();
        this.divider?.cancel();
        this.cancelSelection();
      }
    }, { capture: true });
    // Let editors, pickers and menus handle Escape before Obsidian can return to the last note.
    this.registerDomEvent(root.doc, 'keydown', event => this.keepCalendarOnEscape(event));
    this.registerDomEvent(root.win, 'blur', () => {
      this.month.cancelDrag();
      this.timeline.cancel();
      this.flush();
      this.divider?.cancel();
      this.cancelReturnDrag?.();
      this.cancelSelection();
      this.hideHover();
      this.tooltip.clear();
    });
    this.registerDomEvent(root.doc, 'pointerdown', event => {
      if (this.mode === 'month' && !(event.target as Element).closest('.ecn-task-menu')) this.month.outside(event.target as Node);
    }, { capture: true });
    this.loaded = true;
    this.syncMode();
    void this.loadWeekRule().catch(error => this.error(error));
    const observer = new ResizeObserver(changes => {
      if (!this.loaded) return;
      // All-day height animations resize only the viewport. Never rebuild
      // the week or interrupt a horizontal gesture on those frames.
      if (changes.every(change => change.target === this.scroller)) {
        if (this.mode === 'week' && this.scroller.clientHeight) {
          const { hour } = this.axisZoom();
          if (hour / 60 !== this.scale) {
            this.hideHover();
            this.layoutAxis(hour);
            this.updateClock(true);
          }
        }
        this.syncLaneScroll();
        return;
      }
      if (this.mode === 'timeline') {
        if (!this.timeline.el.isShown()) this.timeline.reset();
        else if (!this.timeline.busy) this.render();
        else this.dirty = true;
        return;
      }
      if (this.mode === 'month') {
        if (this.month.el.isShown()) this.render();
        else this.month.reset();
        return;
      }
      this.cancelReturnDrag?.();
      this.divider?.cancel();
      if (!root.isShown()) {
        this.cancelSelection();
        this.scroll.reset();
        this.tooltip.clear();
        return;
      }
      // Keep the visible grid stable until the mouse releases its selection.
      if (this.drag?.mouseCreate || this.drag?.resize) {
        this.dirty = true;
        return;
      }
      this.cancelSelection();
      this.scroll.reset();
      this.render();
    });
    observer.observe(root);
    observer.observe(this.scroller);
    observer.observe(this.month.el);
    observer.observe(this.timeline.el);
    // Theme and plugin styles can change the gutter after the pane itself has settled.
    observer.observe(header);
    this.register(() => observer.disconnect());
    this.registerInterval(root.win.setInterval(() => this.updateClock(), 15000));
    this.render();
  }

  async onClose() {
    this.finishZoom();
    this.loaded = false;
    this.panel?.destroy();
    this.month.dispose();
    this.timeline.reset();
    this.tools.destroy();
    this.closeTaskMenu?.();
    this.cancelReturnDrag?.();
    this.divider?.cancel();
    this.allDayDrag.cancel();
    this.cardSize?.disconnect();
    this.clearSingle();
    this.cancelSelection();
    this.moves = undefined;
    this.scroll.reset();
    this.tooltip.clear();
    this.contentEl.empty();
    this.contentEl.removeClass('ecn-parallel-content');
  }

  private track(row: HTMLElement) {
    return row.createDiv({ cls: 'ep-clip' }).createDiv({ cls: 'ep-track' });
  }

  private keepCalendarOnEscape(event: KeyboardEvent) {
    if (event.key !== 'Escape' || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const { workspace } = this.app;
    const active = workspace.getActiveViewOfType(ItemView);
    if (!active || !this.containerEl.isShown()) return;
    if (active !== this) {
      const type = active.getViewType();
      if (type !== viewTypes.month && type !== viewTypes.timeline) return;
      if (workspace.getMostRecentLeaf(workspace.rootSplit) !== this.leaf) return;
    }
    const doc = this.containerEl.doc;
    const target = event.target as Node;
    // Focus can land on the body after closing a dialog or replacing a calendar cell.
    if (target !== doc && target !== doc.body && !active.containerEl.contains(target)) return;
    event.stopPropagation();
    if (active === this && this.mode === 'week' && this.focusDay && !event.repeat &&
        !event.defaultPrevented && !taskMenuBlocksPointer(doc) && !this.allDayDrag.active) {
      event.preventDefault();
      this.toggleFocus(this.focusDay.day);
    }
  }

  private toggleFocus(day: DateKey) {
    this.scroll.reset();
    const first = this.focusDay?.first ?? this.first!;
    this.root.focus({ preventScroll: true });
    if (this.focusDay?.day === day) {
      this.focusDay = undefined;
      this.first = first;
    } else {
      const layout = new WeekColumns(this.columns.available, 0);
      if (!layout.extra) return;
      this.focusDay = { day, first };
      const index = daysBetween(first, day);
      const skip = clamp(index - Math.floor(layout.count / 2), 0, layout.extra);
      this.first = plusDays(first, skip);
    }
    this.columns = new WeekColumns(this.columns.available, this.focusDay && daysBetween(this.first, day));
    this.render();
  }

  private axisZoom() {
    return weekZoom(this.hours, this.scroller.getBoundingClientRect().height,
      this.root.clientHeight - this.head.offsetHeight, this.hourHeight);
  }

  private zoom(event: WheelEvent) {
    if (!event.deltaY) return;
    const { hour, minimum } = this.axisZoom();
    const height = zoomHour(hour, event.deltaY, event.deltaMode, minimum);
    const next = height === minimum ? 'fit' : height;
    if (next === this.hourHeight) return;
    this.hourHeight = next;
    this.zoomY = event.clientY;
    const win = this.root.win;
    this.zoomFrame ??= win.requestAnimationFrame(() => {
      this.zoomFrame = undefined;
      this.applyZoom(this.zoomY);
    });
    win.clearTimeout(this.zoomSave);
    this.zoomSave = win.setTimeout(() => this.saveZoom(), 250);
  }

  private applyZoom(clientY: number) {
    this.hideHover();
    this.tooltip.clear();
    const box = this.scroller.getBoundingClientRect();
    const pointer = clamp(clientY - box.top, inset, Math.max(inset, box.height - inset)) - inset;
    const before = this.scale;
    const scrollTop = this.laneScroll;
    this.layoutAxis();
    this.laneScroll = zoomScroll(scrollTop, pointer, before, this.scale);
    this.updateClock(true);
  }

  private saveZoom() {
    this.zoomSave = undefined;
    this.savePosition();
    void this.host.saveWeek({ weekHourHeight: this.hourHeight }).catch(error => this.error(error));
  }

  private finishZoom() {
    const win = this.root.win;
    if (this.zoomFrame !== undefined) {
      win.cancelAnimationFrame(this.zoomFrame);
      this.zoomFrame = undefined;
      this.applyZoom(this.zoomY);
    }
    if (this.zoomSave !== undefined) {
      win.clearTimeout(this.zoomSave);
      this.saveZoom();
    }
  }

  private layoutAxis(hour = this.axisZoom().hour) {
    const hours = this.hours;
    const span = hours.end - hours.start;
    this.scale = hour / 60;
    const height = span * this.scale;
    const style = this.scroller.style;
    style.setProperty('--ep-height', height + inset * 2 + 'px');
    style.setProperty('--ep-hour', hour + 'px');
    style.setProperty('--ep-top', this.y(Math.ceil(hours.start / 60) * 60) + 'px');
    this.axis.empty();
    for (const minute of timelineTicks(hours, height)) {
      const tick = this.axis.createSpan({ cls: 'ep-tick', text: clock(minute) });
      tick.dataset.flowKey = 'tick-' + minute;
      tick.style.top = this.y(minute) + 'px';
    }
  }

  private layoutBand() {
    this.divider.layout(this.expanded ? this.rowLimit : 1);
  }

  private setBandLimit(limit?: number) {
    this.rowLimit = limit;
    if (!this.expanded) {
      this.expanded = true;
      this.render();
    } else {
      this.layoutBand();
      this.flush();
    }
    this.savePosition();
    void this.host.saveWeek({ weekAllDayRows: limit }).catch(error => this.error(error));
  }

  private bindReturnDrag() {
    const button = this.returnButton;
    const saved = this.host.settings.parallelReturnTop;
    if (saved !== undefined) button.style.setProperty('--ep-return-top', saved + 'px');
    let suppressClick = false;
    button.addEventListener('click', event => {
      if (suppressClick && event.detail) event.stopImmediatePropagation();
    }, true);
    button.addEventListener('pointerdown', down => {
      if (down.button !== 0 || !down.isPrimary || this.cancelReturnDrag) return;
      suppressClick = false;
      button.setPointerCapture(down.pointerId);
      const original = button.style.getPropertyValue('--ep-return-top');
      const initialTop = button.offsetTop;
      const events = new AbortController();
      const options = { signal: events.signal };
      let held = false;
      let top = initialTop;
      const hold = button.win.setTimeout(() => {
        held = suppressClick = true;
        button.addClass('is-dragging');
      }, HOLD_MS);
      const finish = () => {
        events.abort();
        button.win.clearTimeout(hold);
        button.removeClass('is-dragging');
        this.cancelReturnDrag = undefined;
        if (button.hasPointerCapture(down.pointerId)) button.releasePointerCapture(down.pointerId);
      };
      const cancel = () => {
        suppressClick = true;
        button.style.setProperty('--ep-return-top', original);
        finish();
      };
      this.cancelReturnDrag = cancel;
      const move = (event: PointerEvent) => {
        const dy = event.clientY - down.clientY;
        if (Math.abs(dy) >= DRAG_PIXELS) suppressClick = true;
        if (!held) return;
        top = clamp(Math.round(initialTop + dy), 0, Math.max(0, this.root.clientHeight - button.offsetHeight));
        button.style.setProperty('--ep-return-top', top + 'px');
      };
      button.addEventListener('pointermove', event => {
        if (event.pointerId === down.pointerId) move(event);
      }, options);
      button.addEventListener('pointerup', event => {
        if (event.pointerId !== down.pointerId) return;
        move(event);
        if (top === initialTop) button.style.setProperty('--ep-return-top', original);
        finish();
        if (held && top !== initialTop) {
          this.host.saveWeek({ parallelReturnTop: top }).catch(error => {
            button.style.setProperty('--ep-return-top', original);
            this.error(error);
          });
        }
      }, options);
      button.addEventListener('pointercancel', cancel, options);
      button.addEventListener('lostpointercapture', cancel, options);
    });
  }

  private toggleAll() {
    this.expanded = !this.expanded;
    this.bandClip.scrollTop = 0;
    this.render();
    this.savePosition();
  }

  private savePosition() { this.app.workspace.requestSaveLayout(); }

  private shift(days: number) {
    this.first = plusDays(this.first!, days);
    if (this.focusDay) {
      this.focusDay.first = plusDays(this.focusDay.first, days);
      this.focusDay.day = plusDays(this.first, clamp(daysBetween(this.first, this.focusDay.day), 0, this.count - 1));
    }
    // DayScroll has already moved the strip to its final position.
    this.render(true);
  }

  refresh() {
    this.dirty = true;
    this.flush();
  }

  private flush() {
    if (this.loaded && this.dirty && !this.panel?.busy && !this.timeline?.busy && !this.scroll.moving && !this.drag && !this.single &&
      !this.divider?.active && !this.allDayDrag.active) this.render();
  }

  private render(rebasing = false) {
    if (!this.loaded) return;
    const isMonth = this.mode === 'month';
    const pane = this.mode === 'timeline' ? this.timeline.el : isMonth ? this.month.el : this.clip;
    const available = pane.getBoundingClientRect().width;
    if (!available) return;
    this.closeTaskMenu?.();
    this.closeTaskMenu = undefined;
    this.allDayDrag.cancel();
    this.tooltip.clear();
    if (this.dirty) {
      this.panel?.invalidate();
      this.filters.load(this.host.store.entries(), this.labels, this.host.settings.taskPrefix);
      this.tasks = this.filters.filtered();
      this.dirty = false;
    }
    this.today = dateKey(new Date());
    if (this.mode !== 'week') this.panel?.update();
    if (this.mode === 'timeline') {
      this.timeline.render(this.tasks.spans, this.filters.status, this.selected);
      return;
    }
    if (isMonth) {
      const first = shiftMonth(this.selected, 0);
      this.tools.update('month', first, plusDays(shiftMonth(first, 1), -1), this.today);
      this.month.render(this.tasks, first, this.filters.status);
      return;
    }
    const finish = captureMotion(this.root, rebasing || this.scroll.moving || !!this.drag || this.moves?.active || this.zoomFrame !== undefined);
    const full = dayCount(available);
    if (this.focusDay && this.first) {
      const { day, first } = this.focusDay;
      const count = new WeekColumns(available, 0).count;
      const index = daysBetween(this.first, day);
      if (index < 0 || index >= count) this.first = plusDays(day, -Math.floor(count / 2));
      if (day < first || day >= plusDays(first, full)) this.focusDay.first = plusDays(day, -Math.floor(full / 2));
      if (full === 1) this.focusDay = undefined;
    } else if (!this.first || (this.columns.available && full !== this.count && this.first <= this.today && this.last >= this.today)) {
      this.first = plusDays(this.today, -Math.floor(full / 2));
    }
    this.columns = new WeekColumns(available, this.focusDay && daysBetween(this.first, this.focusDay.day));
    const count = this.count;
    this.root.style.setProperty('--ep-day', this.columns.width + 'px');
    this.root.toggleClass('ep-compact', available < minimumDayWidth);
    const first = this.first, last = this.last;
    this.todayIndex = daysBetween(first, this.today);
    this.tools.update('week', first, last, this.today);
    this.panel?.update(first,last);
    const matches = (entry: Entry) => matchesStatus(entry, this.filters.status);

    const from = plusDays(first, -overscan), to = plusDays(last, overscan);
    const spans = this.tasks.spans.filter(span => span.first <= to && span.last >= from);
    const bars = arrangeBars(spans.filter(span => matches(span.entry)), from, to);
    const shown = visibleBarRows(bars, first, last);
    this.toggle.setAttribute('aria-expanded', String(this.expanded));
    const action = this.expanded ? t('Collapse all-day tasks', '收起全天任务') : t('Expand all-day tasks', '展开全天任务');
    this.toggle.title = action + ' · ' + shown.count;
    this.toggle.setAttribute('aria-label', this.toggle.title);
    this.band.toggleClass('ep-folded', !this.expanded);
    this.bandRows = shown.rows;
    if (this.restoreScroll) this.band.addClass('ep-restoring');
    this.layoutBand();
    this.bands.style.height = (bandHeight(shown.rows) - 6) + 'px';
    const hours = this.hours;
    this.moves?.clear();
    this.moves = new MovePreview(hours, this.axis, (el, range) => this.positionCard(el, range));
    this.layoutAxis();
    this.cardSize?.disconnect();
    this.dates.empty();
    this.clearRuler();
    this.grid.empty();
    this.bands.empty();
    this.bars = [];
    this.focusCells = [];
    for (let i = -overscan; i < count + overscan; i++) {
      const date = plusDays(first, i);
      const entries = this.tasks.timed.get(date) ?? [];
      // A completed allocation can match the filter even when its parent bar does not.
      const allDay = spans.filter(span => span.first <= date && date <= span.last)
        .map(span => dayEntry(span.entry, date));
      const tasks = [...entries, ...allDay];
      const header = this.drawDay(i, date, countedEntries(tasks, date));
      this.cell(this.bands, i, date).dataset.flowKey = 'band-' + date;
      const plane = this.cell(this.grid, i, date);
      plane.dataset.flowKey = 'lane-' + date;
      plane.createDiv({ cls: 'ep-now', attr: { 'aria-hidden': 'true' } });
      const lanes = plane.createDiv({ cls: 'ep-lanes' });
      const filtered = tasks.filter(matches);
      const cards = this.moves.addDay(date, lanes, filtered, header, Math.min(available, this.columns.left(i + 1)));
      for (const block of arrange(filtered, date, hours)) {
        const timing = onDay(block, date)!;
        const text = timing.point === undefined ? clock(timing.start) + '–' + clock(timing.end) : clock(timing.point);
        const name = this.taskTitle(block);
        const card = this.taskButton(lanes, block, false, name, text);
        cards.set(block.task, { element: card, block });
        // Horizontal auto-scroll rebuilds the grid during a drag.
        const press = this.drag?.card;
        if (press && date === this.drag?.from.date && press.entry.task === block.task) {
          press.el = card;
        }
        this.positionCard(card, block);
        const before = timing.continuesBefore || block.start > timing.start;
        const after = timing.continuesAfter || block.end < timing.end;
        card.toggleClass('continues-before', before);
        card.toggleClass('continues-after', after);
        drawCardContent(card, block, name, displayTaskTitle(block.task, this.host.settings.taskPrefix), text, this.cardSize,
          () => this.edit(block, card));
        drawTimeHandles(card, before, after);
        if (!block.slot) {
          for (const side of ['left', 'right']) {
            card.createSpan({ cls: 'ep-side ep-side-' + side, attr: { 'aria-hidden': 'true', 'data-edge': 'span' } });
          }
        }
      }
    }
    for (const bar of bars) this.drawBar(bar, from, to);
    this.translate(this.scroll.position);
    // A restored leaf can have a width before Obsidian loads the plugin CSS.
    // Wait for the bottom-origin viewport before applying its saved position.
    if (this.restoreScroll) this.syncLaneScroll();
    this.updateClock();
    finish();
  }

  private cell(parent: HTMLElement, i: number, date: DateKey) {
    const el = parent.createDiv({ cls: 'ep-day', attr: { 'data-date': date } });
    if (this.focusDay) this.focusCells.push({ el, i });
    else el.style.left = this.columns.left(i) + 'px';
    if (i < 0 || i >= this.count) el.inert = true;
    if (date === this.today) el.addClass('is-today');
    else if (calendarDate(date).getDay() % 6 === 0) el.addClass('is-weekend');
    return el;
  }

  private drawDay(i: number, date: DateKey, entries: Entry[]) {
    const day = calendarDate(date);
    const header = this.cell(this.dates, i, date);
    header.dataset.flowKey = "week-" + date;
    const done = entries.filter(entryDone).length;
    const total = entries.length;
    const left = header.createSpan({ cls: 'ep-date-group' });
    left.createEl('time', { cls: 'ep-date', text: monthDay(date), attr: { datetime: date } });
    header.createSpan({ cls: 'ep-weekday', text: weekday.format(day) });
    const right = header.createSpan({ cls: 'ep-progress' });
    header.title = chinese ? date + ' · ' + drawLunarDate(date, header, left, right) : date;
    if (this.count > 1 || this.focusDay) {
      const focused = this.focusDay?.day === date;
      header.toggleClass('ep-focused', focused);
      header.title += ' · ' + (focused ? t('Double-click to restore', '双击恢复周视图') : t('Double-click to widen', '双击拓宽当天'));
    }
    if (date === this.today) header.setAttribute('aria-current', 'date');
    const ring = right.createSpan({ cls: 'ecn-progress-ring', attr: {
      role: 'img', 'aria-label': t(`${done} of ${total} done`, `共 ${total} 项，已完成 ${done} 项`),
    } });
    ring.style.setProperty('--ecn-progress', (total ? done / total * 100 : 0) + '%');
    return header;
  }

  private taskTitle({ task }: Entry) {
    const prefix = this.host.settings.taskPrefix;
    return displayTaskTitle(task, this.host.settings.showTaskPrefix === false ? prefix : undefined)
      || t('Untitled task', '无标题任务');
  }

  private taskMenu(entry: Entry, anchor: MouseEvent | HTMLElement) {
    this.cancelSelection();
    this.clearSingle();
    this.tooltip.clear();
    this.hideHover();
    const { task } = entry;
    const actions = taskActions(entryDone(entry), {
      status: status => void this.change(entry, () => this.host.store.status(entry, status)),
      remove: () => DeleteDialog.single(this.app, this.host, task, () => this.host.store.delete(entry), { fromSlot: !!entry.slot }),
      edit: () => this.edit(entry, anchor),
      unassign: entry.slot ? () => void this.change(entry, () =>
        this.host.store.placeAllDay(entry, entry.slot!.date, null)) : undefined,
    });
    const pomodoro = linkPomodoroAction(() => this.host.linkFocus(entry));
    const source = openSourceAction(() => void this.host.store.open(entry).catch(error => this.error(error)));
    this.closeTaskMenu = openTaskMenu(this.root.doc, anchor, [actions, [pomodoro, source]]);
  }

  private taskButton(parent: HTMLElement, entry: Entry, allDay: boolean, title: string, time: string) {
    const { task } = entry;
    const prefix = this.host.settings.taskPrefix;
    const { label, tag } = taskCardAppearance(task, this.labels, prefix);
    const done = entryDone(entry);
    const card = parent.createEl('button', { cls: allDay ? 'ep-bar ecn-all-day-button' : 'ep-event ecn-card', type: 'button',
      attr: { 'aria-pressed': String(done) } });
    labelTaskCard(card, title + ' · ' + time);
    styleTaskCard(card, done, label);
    this.panel?.decorate(card,entry);
    if (entry.slot) card.dataset.ecnSlot = entry.slot.date;
    if (allDay) drawAllDayContent(card, title, !!fieldValue(task, 'repeat'), task);
    if (allDay) drawChildProgress(card, task, () => this.edit(entry));
    this.cards.set(card, entry);
    card.addEventListener('pointerover', event => {
      if ((event.target as Element).closest('.ecn-card-edge, .ep-side, .ep-bar-grip')) {
        this.tooltip.dismiss(card.win, 0);
        return;
      }
      if (!this.drag && !this.allDayDrag.active && !this.scroll.moving && event.pointerType !== 'touch' && !taskMenuBlocksPointer(card.doc)) {
        this.tooltip.schedule(card, entry, displayTaskTitle(task, prefix) || title, tag);
      }
    });
    card.addEventListener('pointerleave', () => this.tooltip.dismiss(card.win));
    if (allDay) {
      this.allDayDrag.bind(card, entry, {
        start: () => {
          this.tooltip.clear();
          this.root.focus({preventScroll:true});
          return !this.drag && !this.scroll.moving;
        },
        toggle: () => void this.complete(entry),
        edit: () => this.edit(entry),
        open: () => void this.host.store.open(entry).catch(error => this.error(error)),
      });
    } else {
      card.addEventListener('click', event => { if (!event.detail) this.edit(entry, card); });
    }
    const menu = (anchor: MouseEvent | HTMLElement) => this.taskMenu(entry, anchor);
    card.addEventListener('keydown', event => {
      if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
        event.preventDefault();
        menu(card);
        return;
      }
      if (event.key !== ' ') return;
      event.preventDefault();
      if (!event.repeat) void this.complete(entry);
    });
    card.addEventListener('contextmenu', event => {
      event.preventDefault();
      event.stopPropagation();
      menu(event);
    });
    return card;
  }

  private drawBar(bar: Bar, from: DateKey, to: DateKey) {
    const el = this.taskButton(this.bands, bar.entry, true, this.taskTitle(bar.entry), bar.first + ' – ' + bar.last);
    const resize = this.drag?.resize;
    if (resize && resize.span.entry.path === bar.entry.path && resize.span.entry.task.line === bar.entry.task.line) {
      resize.attach(el);
    }
    el.inert = !this.expanded && bar.lane > 0;
    el.style.top = (2 + bandRow * bar.lane) + 'px';
    const start = daysBetween(this.first!, bar.first);
    const marks = activeSlots(bar.entry).filter(slot => from <= slot.date && slot.date <= to).map(slot => ({
      day: daysBetween(this.first!, slot.date),
      el: drawSlotMark(el, slot, () => void this.complete({ ...bar.entry, slot })),
    }));
    this.bars.push({ el, start, end: start + bar.length, marks });
    const before = el.createSpan({ cls: 'ep-before' });
    setIcon(before, 'chevron-left');
    el.prepend(before);
    if (bar.length > 1) el.createSpan({ cls: 'ep-length', text: t(bar.length + ' days', bar.length + ' 天') });
    setIcon(el.createSpan({ cls: 'ep-after' }), 'chevron-right');
    for (const edge of ['start', 'end'] as const) {
      const grip = el.createSpan({ cls: 'ep-bar-grip ep-bar-grip-' + edge, attr: { 'aria-hidden': 'true' } });
      grip.addEventListener('pointerdown', event => {
        event.stopPropagation();
        this.pressBarEdge(event, bar, edge, el);
      });
    }
  }

  private pressBarEdge(event: PointerEvent, bar: Bar, edge: SpanEdge, el: HTMLElement) {
    const { entry } = bar;
    if (this.drag || event.button !== 0 || !event.isPrimary || !this.first || this.scroll.moving ||
        this.panel.busy || this.allDayDrag.active || this.divider.active || taskMenuBlocksPointer(this.root.doc, event) ||
        this.changing.has(entry.path + ':' + entry.task.line)) return;
    event.preventDefault();
    this.clearSingle();
    this.hideHover();
    this.root.focus({ preventScroll: true });
    this.tooltip.clear();
    const { clientX: x, clientY: y } = event;
    this.drag = { id: event.pointerId, x0: x, y0: y, x, y, from: this.point(x, y), allDay: true,
      touch: event.pointerType === 'touch', fine: false, at: event.timeStamp, moved: false,
      resize: new WeekResizePreview(bar, edge, el, this.root, this.bands, child => this.taskTitle(child)) };
    this.bandClip.dataset.cardPress = 'span';
    this.bandClip.setPointerCapture(event.pointerId);
  }

  private translate(offset: number) {
    if (!this.first || !this.count) return;
    this.hideHover();
    const { columns } = this;
    const startX = offset * columns.width;
    const endX = startX + columns.available;
    const earlier = columns.left(this.todayIndex + 1, offset) <= startX;
    const later = columns.left(this.todayIndex, offset) >= endX;
    this.returnButton.hidden = !earlier && !later;
    this.returnButton.toggleClass('ep-on-right', later);
    const transform = `translate3d(${-startX}px,0,0)`;
    for (const el of [this.dates, this.bands, this.grid]) el.style.transform = transform;
    for (const { el, i } of this.focusCells) {
      const x = columns.left(i, offset);
      el.style.left = x + 'px';
      el.style.width = (columns.left(i + 1, offset) - x) + 'px';
    }
    for (const { el, start, end, marks } of this.bars) {
      const a = columns.left(start, offset), b = columns.left(end, offset);
      const left = Math.max(startX, a);
      const right = Math.min(endX, b);
      const width = right - left - 10;
      el.hidden = width < 2;
      if (el.hidden) continue;
      el.style.left = (left + 5) + 'px';
      el.style.width = width + 'px';
      el.toggleClass('ep-in', a < left - .01);
      el.toggleClass('ep-out', right < b - .01);
      el.toggleClass('ep-short', width < 165);
      if (!marks.length) continue;
      // Use the same interpolated day edges as the grid while panning or widening a day.
      const limit = width - 45 - (right < b - .01 ? 19 : 0);
      let titleWidth = width;
      for (const mark of marks) {
        const dayStart = columns.left(mark.day, offset) - left - 5;
        const dayEnd = columns.left(mark.day + 1, offset) - left - 5;
        const x = Math.min(dayEnd - 18, limit);
        mark.el.hidden = x < Math.max(dayStart + 10, a < left - .01 ? 56 : 36);
        if (mark.el.hidden) continue;
        mark.el.style.left = x + 'px';
        titleWidth = Math.min(titleWidth, x - (a < left - .01 ? 48 : 25));
      }
      el.style.setProperty('--ecn-slot-title', titleWidth + 'px');
    }
  }

  private y(minute: number) { return inset + (minute - this.hours.start) * this.scale; }

  private positionCard(card: HTMLElement, range: Range) {
    // Keep cards mounted while pinching. One inherited scale moves every edge together.
    const edge = (minute: number) => `calc(${inset}px + var(--ep-hour) * ${minute - this.hours.start} / 60)`;
    card.style.setProperty('--ecn-top', edge(Math.max(this.hours.start, range.start)));
    card.style.setProperty('--ecn-bottom', edge(Math.min(this.hours.end, range.end)));
  }

  private updateClock(zooming = false) {
    if (this.mode === 'timeline') {
      if (this.loaded && this.today !== dateKey(new Date())) this.refresh();
      return;
    }
    if (this.mode === 'month') {
      if (this.loaded && this.today !== dateKey(new Date()) && this.month.el.isShown()) this.render();
      return;
    }
    if (!this.loaded || !this.first || !this.root.isShown()) return;
    const now = new Date();
    if (dateKey(now) !== this.today) {
      if (this.first <= this.today && this.last >= this.today) this.first = plusDays(this.first, daysBetween(this.today, dateKey(now)));
      this.today = dateKey(now);
      this.refresh();
      return;
    }
    this.axis.querySelector('.ep-now-label')?.remove();
    const minute = now.getHours() * 60 + now.getMinutes();
    const top = this.y(minute);
    const column = this.grid.querySelector<HTMLElement>('.is-today');
    const visible = minute >= this.hours.start && minute < this.hours.end;
    this.grid.toggleClass('has-now', visible);
    this.grid.style.setProperty('--ep-now-top', top + 'px');
    for (const el of this.axis.querySelectorAll<HTMLElement>('.ep-tick')) {
      el.hidden = visible && Math.abs(parseFloat(el.style.top) - top) < 18;
    }
    if (!zooming && column) {
      for (const card of column.querySelectorAll<HTMLElement>('.ecn-card')) {
        const entry = this.cards.get(card);
        const interval = entry && visible && !entryDone(entry) && onDay(entry, this.today);
        card.toggleClass('is-current', !!interval && minute >= interval.start && minute < interval.end);
      }
    }
    if (!visible) return;
    this.axis.createSpan({ cls: 'ep-now-label', text: clock(minute) }).style.top = top + 'px';
  }

  private point(x: number, y: number): GridPoint {
    const rect = this.clip.getBoundingClientRect();
    const i = this.columns.dayAt(x - rect.left);
    const minute = clamp(this.hours.start + (y - rect.top - inset) / this.scale, this.hours.start, this.hours.end);
    return { date: plusDays(this.first!, i), minute };
  }

  private hideHover() {
    this.hoveredSlot = undefined;
    this.hover.preview.hidden = true;
  }

  private showHover(event: PointerEvent) {
    if (event.pointerType === 'touch' || event.buttons || this.scroll.moving || this.allDayDrag.active ||
      taskMenuBlocksPointer(this.root.doc) || (event.target as Element).closest('.ep-event')) {
      this.hideHover();
      return;
    }
    const point = this.point(event.clientX, event.clientY);
    const range = slotAt(point.minute, this.hours);
    this.hoveredSlot = { date: point.date, range };
    const { preview, label } = this.hover;
    const i = daysBetween(this.first!, point.date);
    preview.style.left = (this.columns.left(i) + 2) + 'px';
    preview.style.width = (this.columns.left(i + 1) - this.columns.left(i) - 4) + 'px';
    preview.style.top = this.y(range.start) + 'px';
    preview.style.height = ((range.end - range.start) * this.scale) + 'px';
    label.setText(clock(range.start) + ' – ' + clock(range.end));
    preview.hidden = false;
  }

  private bindSelection(clip: HTMLElement, allDay: boolean) {
    clip.addEventListener('pointerdown', event => {
      if (this.drag?.mouseCreate && this.drag.id === event.pointerId && event.button === 0) this.cancelSelection();
      if (this.drag || event.button !== 0 || !event.isPrimary || !this.first || this.allDayDrag.active ||
        (event.target as Element).closest('.ep-bar') || taskMenuBlocksPointer(this.root.doc, event)) return;
      event.preventDefault();
      const hover = this.hoveredSlot;
      this.hideHover();
      if (this.scroll.moving) this.scroll.reset();
      this.root.focus({ preventScroll: true });
      this.tooltip.clear();
      const target = event.target as HTMLElement;
      const el = target.closest<HTMLElement>('.ep-event');
      const x = event.clientX, y = event.clientY;
      const from = this.point(x, y);
      if (!allDay && event.pointerType !== 'touch' && hover?.date === from.date) {
        from.anchor = previewAtPress(hover.range, from.minute, 1 / this.scale);
      }
      let card: CardPress | undefined;
      if (el) {
        const entry = this.cards.get(el);
        if (!entry || this.changing.has(entry.path + ':' + entry.task.line)) return;
        const edge = target.dataset.edge;
        const type = pickGesture(true, edge, event);
        card = { el, entry };
        if (edge === 'span') {
          card.action = 'span';
          card.side = { x, y, vertical: false };
        } else if (type === 'start' || type === 'end') card.action = type;
        else if (type === 'alt-move' || type === 'move') card.action = 'move';
        from.date = el.closest<HTMLElement>('.ep-day')!.dataset.date!;
        from.onCard = true;
        const boundary = target.dataset.boundary;
        if (boundary === 'start' || boundary === 'end') from.boundary = onDay(entry, from.date)?.[boundary];
        // Pointer capture transfers the cursor to the grid, even during a plain click.
        clip.dataset.cardPress = card.action ?? 'click';
        if (card.action && card.action !== 'move') this.clearSingle();
      }
      this.drag = { id: event.pointerId, x0: x, y0: y, x, y, from, allDay, card, fine: false,
        moved: false, touch: event.pointerType === 'touch', at: event.timeStamp };
      // Mouse selection can lose capture mid-drag. Follow it through the window
      // so the original lane still receives the release, even over another pane.
      if (event.pointerType === 'mouse' && !card?.action) {
        const listeners = this.drag.mouseCreate = new AbortController();
        const options = { capture: true, signal: listeners.signal };
        // A new press anywhere ends a stale gesture whose release never reached this window.
        this.root.win.addEventListener('pointerdown', cancel, options);
        this.root.win.addEventListener('pointermove', move, options);
        this.root.win.addEventListener('pointerup', release, options);
        this.root.win.addEventListener('mouseup', release, options);
        this.root.win.addEventListener('pointercancel', cancel, options);
      }
      clip.setPointerCapture(event.pointerId);
      if (!card && !this.drag.touch) this.showSelection(this.drag);
    });
    const move = (event: PointerEvent) => {
      const drag = this.drag;
      if (!drag || event.pointerId !== drag.id) return;
      if (drag.mouseCreate && event.buttons === 0) {
        if (!drag.previewDraft) return this.cancelSelection();
        // A hover sample can precede the release. Freeze the ruler until up or cancel.
        if (this.edgeTimer !== undefined) this.root.win.clearTimeout(this.edgeTimer);
        this.edgeTimer = undefined;
        return;
      }
      const { x, y } = drag;
      drag.x = event.clientX;
      drag.y = event.clientY;
      const dx = drag.x - drag.x0, dy = drag.y - drag.y0;
      if (!drag.moved && (drag.resize ? Math.abs(dx) : Math.hypot(dx, dy)) < (drag.touch ? 8 : DRAG_PIXELS)) return;
      if (!drag.moved && drag.touch && !drag.resize && !drag.card?.action && event.timeStamp - drag.at < (allDay ? TOUCH_HOLD_MS : 280)) {
        drag.scroll = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      }
      if (!drag.moved && drag.card) {
        this.clearSingle();
        if (!drag.card.action) delete clip.dataset.cardPress;
      }
      drag.fine = event.altKey;
      drag.moved = true;
      if (drag.scroll === 'x') this.scroll.pan(x - drag.x);
      else if (drag.scroll === 'y') (allDay ? this.bandClip : this.scroller).scrollTop += y - drag.y;
      else this.showSelection(drag);
    };
    const release = (event: MouseEvent) => {
      const drag = this.drag;
      if (!drag) return;
      if ('pointerId' in event) {
        if (drag.id !== event.pointerId) return;
      } else if (event.button !== 0 || !drag.previewDraft) return;
      drag.x = event.clientX;
      drag.y = event.clientY;
      // A release can cross a time or day boundary without a new preview.
      const to = drag.moved && !drag.previewDraft ? this.point(drag.x, drag.y) : drag.from;
      if (drag.resize) {
        const { span, edge } = drag.resize;
        const next = planSpanResize(span, edge, to.date);
        const accept = drag.moved && next.changed && !next.hits.length;
        this.clearSelection(false, accept);
        if (accept) this.saveSpanResize(span.entry, next);
        this.flush();
        return;
      }
      const drop = drag.card?.action && drag.moved && !drag.scroll ? this.dropAt(drag, to) : undefined;
      if (drag.card && drop?.kind === 'time') this.previewMove(drag.card, drop);
      this.clearSelection(drop?.kind === 'time');
      if (drag.scroll === 'x') this.scroll.snap();
      else if (!drag.scroll) {
        const card = drag.card;
        if (card && !drag.moved) {
          if (!card.action || (card.action === 'move' && (event.altKey || event.metaKey || event.ctrlKey))) {
            this.clickTask(card.entry, event, card.el);
          }
        } else if (card?.action) {
          if (drop && drop.kind !== 'blocked') {
            const saving = this.saveDrop(card, drop);
            if (drop.kind === 'time') this.moves?.settle(saving);
          }
        } else this.createTask(drag.previewDraft ?? selectionDraft(drag.from, to, this.hours, allDay));
      }
      this.flush();
    };
    const cancel = (event: PointerEvent) => { if (event.pointerId === this.drag?.id) this.cancelSelection(); };
    clip.addEventListener('pointermove', event => {
      if (this.drag?.mouseCreate) return;
      if (this.drag) move(event);
      else if (!allDay && this.first) this.showHover(event);
    });
    clip.addEventListener('pointerup', release);
    clip.addEventListener('pointercancel', cancel);
    clip.addEventListener('lostpointercapture', event => {
      if (!this.drag?.mouseCreate) cancel(event);
    });
  }

  private sideDrag(drag: Selection, card: CardPress, point: GridPoint) {
    const side = card.side!;
    // Measure the latest stretch of the gesture so a long horizontal drag can turn in place.
    const dx = Math.abs(drag.x - side.x), dy = Math.abs(drag.y - side.y);
    if (Math.max(dx, dy) >= turnPixels) {
      if (dy > dx * 1.5) side.vertical = true;
      else if (dx > dy * 1.5) side.vertical = false;
      side.x = drag.x;
      side.y = drag.y;
    }
    const original = onDay(card.entry, drag.from.date)!;
    const delta = point.minute - drag.from.minute;
    const edge = delta < 0 ? 'start' : 'end';
    const visible = drag.from.date >= this.first! && drag.from.date <= this.last;
    const vertical = point.date === drag.from.date
      ? Math.abs(delta * this.scale) >= DRAG_PIXELS
      : side.vertical && visible;
    const action = vertical ? edge : 'span';
    if (card.action !== action) {
      if (action === 'span') {
        this.positionCard(card.el, original);
        card.el.removeClass('ep-resizing');
        card.el.closest('.ep-day')?.removeClass('ep-resizing-day');
      } else {
        this.clearRuler();
        card.el.removeClass('is-move-source');
      }
      this.clip.dataset.cardPress = card.action = action;
    }
    if (!vertical) return point;
    if (Math.abs(delta * this.scale) < DRAG_PIXELS) return;
    if (edge === 'start' ? original.continuesBefore || original.start < this.hours.start
      : original.continuesAfter || original.end > this.hours.end) return;
    // The side grip can be far from either time handle. Preserve the grab offset.
    return { date: drag.from.date, minute: original[edge] + delta };
  }

  private dropAt(drag: Selection, point: GridPoint, preview = false) {
    const card = drag.card;
    if (!card?.action) return;
    if (card.side) {
      const target = this.sideDrag(drag, card, point);
      if (!target) return;
      point = target;
    }
    const bounds = this.scroller.getBoundingClientRect();
    if (card.action === 'move' || card.action === 'span') {
      const grid = this.clip.getBoundingClientRect();
      if (drag.x < grid.left || drag.x >= grid.right || drag.y < this.head.getBoundingClientRect().top ||
          drag.y >= bounds.bottom) return;
      if (preview) this.autoScroll(drag, true, card.action === 'move' && drag.y >= bounds.top);
    }
    return cardDrop(card.action, card.entry, drag.from, point, this.hours, drag.y < bounds.top, drag.fine);
  }

  private allDayTarget(entry: Entry, date: DateKey, range: Range | null) {
    const moves = this.moves;
    const old = taskDates(entry.task);
    if (!moves || !old || this.mode !== 'week' || this.scroll.moving || this.drag || date < this.first! || date > this.last) return;
    return {
      preview: moves,
      show: () => {
        this.hideHover();
        this.panel.previewAllDay(entry, date, range);
        if (range) {
          const card = this.allocation ??= this.allocationCard(entry, range);
          const draft = { start: stampAt(date, range.start), end: stampAt(date, range.end) };
          moves.show(date, [{ entry: card.entry, element: card.element, draft }], card.entry);
        } else moves.clear();
        return (dropped?: boolean) => {
          this.panel.clearParent(dropped);
          this.allocation = undefined;
          if (!dropped) moves.clear();
        };
      },
      commit: () => {
        if (!range && date >= old.first && date <= old.last) return;
        const saving = this.change(entry, () => {
          if (!range) return this.host.store.arrangeTask(entry, extendAllDay(date));
          if (entry.task.parentLine !== undefined && this.panel.open)
            return this.panel.adjust(entry, scheduleEdit(timedSchedule(date, range)));
          return this.host.store.placeAllDay(entry, date, range, true);
        });
        if (range) moves.settle(saving);
      },
    };
  }

  private allocationCard(source: Entry, range: Range) {
    // A new child has its own lane, even when the parent already has a slot here.
    const task = source.task;
    const entry = task.parentLine !== undefined ? source : { path: source.path, task: {
      ...task, line: (task.children?.at(-1)?.line ?? task.line) + 1, status: ' ', children: undefined, tail: '',
    }};
    const element = this.root.doc.createEl('button');
    element.addClass('ecn-card');
    const prefix = this.host.settings.taskPrefix;
    styleTaskCard(element, entryDone(entry), taskCardAppearance(task, this.labels, prefix).label);
    drawCardContent(element, { ...entry, ...range, lane: 0, lanes: 1, span: 1 },
      this.taskTitle(entry), displayTaskTitle(entry.task, prefix), '');
    return { entry, element };
  }

  private previewMove(card: CardPress, { date, range }: Extract<CardDrop, { kind: 'time' }>) {
    if (card.action === 'start' || card.action === 'end') {
      this.moves?.resize(date, card.entry, range);
      return;
    }
    const draft = { start: stampAt(date, range.start), end: stampAt(date, range.end) };
    this.moves?.show(date, [{ entry: card.entry, element: card.el, draft }], card.entry);
  }

  private saveDrop({ entry, action }: CardPress, drop: Exclude<CardDrop, { kind: 'blocked' }>) {
    const store = this.host.store;
    return this.change(entry, async () => {
      if (this.panel?.open && !entry.slot) {
        if (drop.kind === 'all-day') return this.panel.adjust(entry,scheduleEdit(dateSpan(drop.first,drop.last)));
        const {date,range} = drop;
        if ((action === 'start' || action === 'end') && onDay(entry,date)?.point === undefined)
          return this.panel.adjust(entry,(task,today) => resizeTask(task,action,stampAt(date,range[action]),today));
        return this.panel.adjust(entry,scheduleEdit({start:stampAt(date,range.start),end:stampAt(date,range.end)}));
      }
      if (drop.kind === 'all-day') {
        if (entry.slot) return store.placeAllDay(entry, entry.slot.date, null, true);
        await store.arrangeTask(entry, scheduleEdit(dateSpan(drop.first, drop.last)));
        if (!this.loaded) return;
        if (!this.expanded) this.toggleAll();
        this.revealBar(entry);
        return;
      }
      const { date, range } = drop;
      if (entry.slot) return store.placeAllDay(entry, date, range, true);
      if ((action === 'start' || action === 'end') && onDay(entry, date)?.point === undefined) {
        return store.resize(entry, action, stampAt(date, range[action]));
      }
      return store.arrangeTask(entry, scheduleEdit({
        start: stampAt(date, range.start), end: stampAt(date, range.end),
      }));
    });
  }

  private revealBar(entry: Entry) {
    const bar = this.bars.find(({ el }) => {
      const item = this.cards.get(el);
      return item?.path === entry.path && item.task.line === entry.task.line;
    });
    bar?.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  private showSelection(drag: Selection) {
    if (this.edgeTimer !== undefined) this.root.win.clearTimeout(this.edgeTimer);
    this.preview.hidden = this.bandPreview.hidden = this.hint.hidden = true;
    const point = this.point(drag.x, drag.y);
    if (drag.resize) {
      drag.resize.show(this.first!, this.columns, point.date);
      this.autoScroll(drag, true, false);
      return;
    }
    const card = drag.card;
    if (drag.allDay || point.date === drag.from.date) this.clearRuler();
    if (card?.action) {
      const drop = this.dropAt(drag, point, true);
      if (drop?.kind !== 'time') this.moves?.clear();
      if (!drop) this.clearRuler();
      if (!drop || drop.kind === 'blocked') this.panel?.clearParent();
      const extra = drop?.kind === 'time' ? this.panel?.highlight(card.entry,drop.date,drop.date)
        : drop?.kind === 'all-day' ? this.panel?.highlight(card.entry,drop.first,drop.last) : '';
      if (card.action === 'start' || card.action === 'end') {
        const range = drop?.kind === 'time' ? drop.range : onDay(card.entry, drag.from.date)!;
        if (drop?.kind === 'time') this.previewMove(card, drop);
        card.el.addClass('ep-resizing');
        card.el.closest('.ep-day')?.addClass('ep-resizing-day');
        this.showHint(drag, clock(range.start) + ' – ' + clock(range.end) + (extra ? ' · '+extra : ''));
        this.autoScroll(drag, false, true);
        return;
      }
      card.el.toggleClass('is-move-source', !!drop && drop.kind !== 'blocked');
      if (drop?.kind === 'blocked') {
        this.showHint(drag, t('Already scheduled that day', '该任务当天已有时段'));
      } else if (drop?.kind === 'all-day') {
        this.drawRange(drag, drop.first, drop.last, undefined, card.action !== 'span');
        if (card.entry.slot) this.showHint(drag, t('Remove this time slot', '移除当天时段'));
      } else if (drop?.kind === 'time') {
        this.previewMove(card, drop);
        if (extra) this.showHint(drag, extra);
        return;
      }
      if (extra && !this.hint.hidden) this.showHint(drag, this.hint.textContent + ' · ' + extra);
      return;
    }
    const draft = selectionDraft(drag.from, point, this.hours, drag.allDay);
    const { start, end } = draft;
    drag.previewDraft = draft;
    const range = start.minute === null ? undefined :
      { start: start.minute, end: start.date === end.date ? end.minute! : DAY_MINUTES };
    this.drawRange(drag, start.date, range ? start.date : end.date, range, drag.allDay);
    this.autoScroll(drag, true, !!range);
  }

  private drawRange(drag: Selection, first: DateKey, last: DateKey, range: Range | undefined, inBand: boolean) {
    const preview = inBand ? this.bandPreview : this.preview;
    const left = Math.max(0, daysBetween(this.first!, first));
    const right = Math.min(this.count, daysBetween(this.first!, last) + 1);
    if (!range && !inBand) {
      this.drawRuler(drag, first, last, left, right);
      return;
    }
    preview.hidden = false;
    preview.style.left = (this.columns.left(left) + 2) + 'px';
    preview.style.width = Math.max(0, this.columns.left(right) - this.columns.left(left) - 4) + 'px';
    const label = shortDate.format(calendarDate(first));
    if (!range) {
      const length = daysBetween(first, last) + 1;
      this.showHint(drag, length === 1 ? label + t(' · All day', ' · 全天') :
        label + ' – ' + shortDate.format(calendarDate(last)) + t(` · ${length} days`, ` · 全天 ${length} 天`));
    } else {
      preview.style.top = this.y(range.start) + 'px';
      preview.style.height = (range.end - range.start) * this.scale + 'px';
      this.showHint(drag, label + ' · ' + clock(range.start) + ' – ' + clock(range.end));
    }
  }

  private drawRuler(drag: Selection, first: DateKey, last: DateKey, left: number, right: number) {
    // Only crossing a date boundary changes the ruler. Keep the exact pressed minute, even over cards.
    const key = first + '/' + last;
    if (this.ruler?.dataset.span === key) return;
    this.clearRuler();
    const ruler = this.ruler = this.grid.createDiv({ cls: 'ep-ruler', attr: { 'data-span': key, 'aria-hidden': 'true' } });
    const x = this.columns.left(left);
    const end = Math.min(this.columns.available, this.columns.left(right));
    this.grid.style.setProperty('--ep-ruler-y', this.y(drag.from.minute) + 'px');
    // Center the dots in the column gutters, clear of the first digit in a card.
    const gutter = 5;
    ruler.style.left = (x + gutter) + 'px';
    ruler.style.width = Math.max(0, end - x - 2 * gutter) + 'px';
    ruler.toggleClass('is-reversed', drag.from.date === last);
    for (const day of this.grid.querySelectorAll<HTMLElement>('.ep-day:not([inert])')) {
      const date = day.dataset.date!;
      if (first <= date && date <= last) day.addClass('ep-ruler-day');
    }
    ruler.createSpan({ cls: 'ep-ruler-dots' });
    const label = ruler.createSpan({ cls: 'ep-ruler-label' });
    setIcon(label.createSpan(), 'sun');
    const length = daysBetween(first, last) + 1;
    label.createSpan({ cls: 'ep-ruler-dates', text: monthDay(first) + ' – ' + monthDay(last) });
    label.createSpan({ cls: 'ep-ruler-length', text: t(`All day · ${length} days`, `全天 ${length} 天`) });
  }

  private clearRuler() {
    if (!this.ruler) return;
    this.ruler.remove();
    this.ruler = undefined;
    this.grid.style.removeProperty('--ep-ruler-y');
    for (const day of this.grid.querySelectorAll<HTMLElement>('.ep-ruler-day')) day.removeClass('ep-ruler-day');
  }

  private showHint(drag: Selection, text: string) {
    this.hint.hidden = false;
    this.hint.setText(text);
    const root = this.root.getBoundingClientRect();
    const half = this.hint.offsetWidth / 2;
    this.hint.style.left = clamp(drag.x - root.left, half, root.width - half) + 'px';
    const y = drag.y - root.top;
    this.hint.style.top = clamp(y < 44 ? y + 14 : y - 44, 0, root.height - 32) + 'px';
  }

  private autoScroll(drag: Selection, horizontal: boolean, vertical: boolean) {
    if (!drag.moved) return;
    const bounds = this.scroller.getBoundingClientRect();
    const box = this.clip.getBoundingClientRect();
    const dx = drag.x < box.left + 4 ? -1 : drag.x > box.right - 4 ? 1 : 0;
    const dy = drag.y < bounds.top + 8 ? -1 : drag.y > bounds.bottom - 8 ? 1 : 0;
    if (horizontal && dx) {
      this.edgeTimer = this.root.win.setTimeout(() => {
        this.shift(dx);
        this.showSelection(drag);
      }, 520);
    } else if (vertical && dy) {
      this.edgeTimer = this.root.win.setTimeout(() => {
        const top = this.scroller.scrollTop;
        this.scroller.scrollTop += dy * 12;
        if (top !== this.scroller.scrollTop) this.showSelection(drag);
      }, 35);
    }
  }

  private clearSelection(keepEditPreview = false, acceptResize = false) {
    if (this.edgeTimer !== undefined) this.root.win.clearTimeout(this.edgeTimer);
    this.edgeTimer = undefined;
    this.clearRuler();
    this.panel?.clearParent();
    const drag = this.drag;
    if (drag?.resize) {
      drag.resize.clear(acceptResize);
      delete this.bandClip.dataset.cardPress;
    }
    if (drag?.card) {
      const { el } = drag.card;
      if (!keepEditPreview) this.moves?.clear();
      el.removeClass('ep-resizing', 'is-move-source');
      el.closest('.ep-day')?.removeClass('ep-resizing-day');
      delete this.clip.dataset.cardPress;
    }
    this.drag = undefined;
    if (drag) {
      drag.mouseCreate?.abort();
      const clip = drag.allDay ? this.bandClip : this.clip;
      if (clip.hasPointerCapture(drag.id)) clip.releasePointerCapture(drag.id);
    }
    this.preview.hidden = this.bandPreview.hidden = this.hint.hidden = true;
  }

  private cancelSelection() {
    if (!this.drag) return;
    if (this.drag.scroll === 'x') this.scroll.reset();
    this.clearSelection();
    this.flush();
  }

  private createTask(initial: Draft) {
    new TaskDialog(this.app, initial, async (draft, onSaved) => {
      await this.host.store.add(draft, this.host.settings.heading, onSaved);
      if (onSaved || !this.loaded || !draft.start || !draft.end) return;
      if (draft.start.minute === null && draft.end.minute === null) {
        if (this.mode === 'timeline') {
          this.timeline.reveal(draft.start.date);
          this.selected = draft.start.date;
          this.refresh();
          this.savePosition();
          return;
        }
        if (this.mode === 'month') {
          this.month.reset();
          this.selected = draft.start.date;
          this.refresh();
          this.savePosition();
          return;
        }
        this.expanded = true;
        this.refresh();
        const span = this.bars.find(({ el }) => {
          const task = this.cards.get(el)?.task;
          return task && task.start?.date === draft.start?.date && task.end?.date === draft.end?.date &&
            withoutTaskPrefix(task.title, this.host.settings.taskPrefix) === draft.title;
        });
        span?.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        this.savePosition();
      }
    }, undefined, undefined, taskControls(this.host)).open();
  }

  private edit(entry: Entry, anchor?: EditAnchor) {
    this.tooltip.clear();
    openTaskEditor(this.app, this.host, entry, anchor);
  }

  private clearSingle() {
    if (this.single) this.root.win.clearTimeout(this.single.timer);
    this.single = undefined;
  }

  private clickTask(entry: Entry, event: MouseEvent, anchor: HTMLElement) {
    const previous = this.single;
    const modified = event.metaKey || event.ctrlKey || event.altKey;
    this.clearSingle();
    if (previous && previous.modified === modified && previous.entry.path === entry.path &&
      previous.entry.task === entry.task && previous.entry.slot?.date === entry.slot?.date) {
      if (modified) void this.host.store.open(entry).catch(error => this.error(error));
      else this.edit(entry, anchor);
      return;
    }
    if (previous && !previous.modified) void this.complete(previous.entry);
    this.single = { entry, modified, timer: this.root.win.setTimeout(() => {
      this.single = undefined;
      if (modified) this.flush();
      else void this.complete(entry);
    }, modified ? 500 : 250) };
  }

  private complete(entry: Entry) {
    return this.change(entry, () => this.host.store.status(entry, entryDone(entry) ? ' ' : 'x'));
  }

  private saveSpanResize(entry: Entry, next: SpanResize) {
    const edit = spanResizeEdit(next, t('Subtask dates changed. Please resize again.', '子任务日期已变化，请重新调整。'));
    void this.change(entry, () => this.panel.open
      ? this.panel.adjust(entry, edit) : this.host.store.arrangeTask(entry, edit));
  }

  private async change(entry: Entry, operation: () => Promise<void>) {
    const key = entry.path + ':' + entry.task.line;
    if (this.changing.has(key)) return;
    this.changing.add(key);
    try {
      await operation();
    } catch (error) { this.dirty = true; this.error(error); }
    finally { this.changing.delete(key); this.flush(); }
  }

  private error(error: unknown) { new Notice(error instanceof Error ? error.message : String(error)); }
}
