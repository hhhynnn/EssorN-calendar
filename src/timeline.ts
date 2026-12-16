import { ItemView, Menu, Notice, setIcon, setTooltip } from 'obsidian';
import type { WorkspaceLeaf, ViewStateResult } from 'obsidian';
import { DeleteDialog, RangeDialog, TaskDialog, gestureHelp, statuses } from './dialogs.ts';
import { language, t } from './labels.ts';
import { arrange, onDay } from './layout.ts';
import type { Block, Entry } from './layout.ts';
import { isDone } from './markdown.ts';
import type { Draft, Task } from './markdown.ts';
import type { Settings } from './settings.ts';
import type { TaskStore } from './store.ts';
import { DAY_MINUTES, STEP, calendarDate, clamp, clock, dateKey, plusDays, snap } from './time.ts';
import type { DateKey, Range, Stamp } from './time.ts';

export const VIEW = 'essorn-calendar-timeline';

interface TimelineHost {
  store: TaskStore;
  settings: Settings;
  setHours: (range: Range, usual: Range) => Promise<void>;
}

type Operation = 'create' | 'move' | 'start' | 'end' | 'alt' | 'touch';
interface Pointer {
  id: number;
  x: number;
  y: number;
  at: number;
  type: Operation;
  element: HTMLElement;
  block?: Block;
  original?: Range;
  range?: Range;
  active: boolean;
  altReady?: boolean;
  hold?: number;
}

export class TimelineView extends ItemView {
  private day = dateKey(new Date());
  private root!: HTMLElement;
  private scroller!: HTMLElement;
  private plane!: HTMLElement;
  private marker?: HTMLElement;
  private preview?: HTMLElement;
  private cardMap = new Map<HTMLElement, Block>();
  private pointer?: Pointer;
  private clickTimer?: number;
  private timer?: number;
  private ignoreUntil = 0;
  private needsRefresh = false;
  private loaded = false;
  private busy = new Set<string>();
  private lastToday = dateKey(new Date());

  constructor(leaf: WorkspaceLeaf, private host: TimelineHost) { super(leaf); }
  getViewType() { return VIEW; }
  getDisplayText() { return 'EssorN Calendar'; }
  getIcon() { return 'calendar-clock'; }

  getState() { return { day: this.day }; }
  async setState(state: { day?: unknown }, result: ViewStateResult) {
    if (typeof state.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(state.day) && dateKey(calendarDate(state.day)) === state.day) {
      this.day = state.day;
      this.refresh();
    }
    await super.setState(state, result);
  }

  async onOpen() {
    this.contentEl.empty();
    this.contentEl.addClass('ecn-content');
    this.root = this.contentEl.createDiv({ cls: 'ecn-sidebar' });
    this.loaded = true;
    this.render();
    this.timer = this.root.win.setInterval(() => this.tick(), 15_000);
  }

  private tick() {
    const today = dateKey(new Date());
    if (today !== this.lastToday) {
      if (this.day === this.lastToday) this.day = today;
      this.lastToday = today;
      this.refresh();
    } else this.drawClock();
  }

  async onClose() {
    this.loaded = false;
    this.cancelClick();
    this.cancelPointer();
    if (this.timer !== undefined) this.root.win.clearInterval(this.timer);
    this.cardMap.clear();
    this.contentEl.empty();
  }

  refresh() {
    if (!this.loaded) return;
    if (this.pointer || this.clickTimer !== undefined) { this.needsRefresh = true; return; }
    this.render();
  }

  addTask() {
    const now = new Date();
    const hours = this.host.settings.range;
    const from = clamp(this.day === dateKey(now) ? snap(now.getHours() * 60 + now.getMinutes()) : hours.start, hours.start, hours.end - STEP);
    this.newTask({ start: from, end: Math.min(hours.end, from + 30) });
  }

  private switchDay(day: DateKey) {
    this.cancelClick();
    this.cancelPointer();
    this.day = day;
    this.app.workspace.requestSaveLayout();
    this.render(false);
  }

  private iconButton(parent: HTMLElement, icon: string, label: string, action: () => void) {
    const button = parent.createEl('button', { cls: 'ecn-icon clickable-icon', type: 'button', attr: { 'aria-label': label } });
    setIcon(button, icon);
    setTooltip(button, label);
    button.addEventListener('click', action);
    return button;
  }

  private render(preserveScroll = true) {
    const scroll = preserveScroll ? this.scroller?.scrollTop ?? 0 : 0;
    const focused = this.root.doc.activeElement?.getAttribute('data-ecn-focus');
    this.needsRefresh = false;
    this.root.empty();
    this.cardMap.clear();
    this.marker = undefined;
    this.preview = undefined;

    const hours = this.host.settings.range;
    const date = calendarDate(this.day);
    const entries = this.host.store.entries().filter((entry) => onDay(entry, this.day));
    const done = entries.filter((entry) => isDone(entry.task.status)).length;
    const top = this.root.createDiv({ cls: 'ecn-bar' });
    const eyebrow = top.createDiv({ cls: 'ecn-bar-title' });
    setIcon(eyebrow.createSpan({ cls: 'ecn-bar-icon' }), 'clock-3');
    eyebrow.createSpan({ text: t('Timeline', '时间线') });
    const actions = top.createDiv({ cls: 'ecn-actions' });
    this.iconButton(actions, 'plus', t('Add task', '添加任务'), () => this.addTask()).dataset.ecnFocus = 'add';
    const range = this.iconButton(actions, 'sliders-horizontal', `${t('Timeline hours', '时间线显示范围')} · ${clock(hours.start)}–${clock(hours.end)}`, () => {
      new RangeDialog(this.app, hours, this.host.settings.usual, this.host.setHours, () => {
        this.root.win.requestAnimationFrame(() => this.refresh());
      }).open();
    });
    range.setAttribute('aria-haspopup', 'dialog');
    range.dataset.ecnFocus = 'range';

    const header = this.root.createDiv({ cls: 'ecn-header' });
    const dateRow = header.createDiv({ cls: 'ecn-date-row' });
    dateRow.createEl('h2', { text: new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric' }).format(date), attr: { title: this.day } });
    const nav = dateRow.createEl('nav', { cls: 'ecn-nav', attr: { 'aria-label': t('Browse days', '切换日期') } });
    this.iconButton(nav, 'chevron-left', t('Previous day', '前一天'), () => this.switchDay(plusDays(this.day, -1))).dataset.ecnFocus = 'previous';
    const today = nav.createEl('button', { text: t('Today', '今天'), cls: 'ecn-today', type: 'button', attr: { 'aria-label': t('Go to today', '回到今天') } });
    today.dataset.ecnFocus = 'today';
    today.disabled = this.day === dateKey(new Date());
    today.addEventListener('click', () => this.switchDay(dateKey(new Date())));
    this.iconButton(nav, 'chevron-right', t('Next day', '后一天'), () => this.switchDay(plusDays(this.day, 1))).dataset.ecnFocus = 'next';
    const stats = header.createDiv({ cls: 'ecn-stats', attr: { 'aria-live': 'polite' } });
    const weekday = new Intl.DateTimeFormat(language, { weekday: 'long' }).format(date);
    stats.createSpan({ text: `${weekday} · ${t(`${entries.length} planned`, `${entries.length} 项安排`)}` });
    stats.createSpan({ text: t(`${done} done`, `${done} 项已完成`), cls: 'ecn-done-count' });

    this.scroller = this.root.createDiv({ cls: 'ecn-scroll' });
    if (entries.length === 0) this.scroller.createDiv({ cls: 'ecn-empty', text: t('No timed tasks. Drag a time slot to add one.', '当天暂无定时任务。拖选时段即可添加。') });
    const surface = this.scroller.createDiv({ cls: 'ecn-surface' });
    surface.style.setProperty('--ecn-grid-min', `${(hours.end - hours.start) * 0.89}px`);
    this.plane = surface.createDiv({ cls: 'ecn-plane', attr: { 'aria-label': t('Task timeline', '任务时间线') } });
    const ticks = new Set([hours.start, hours.end]);
    for (let minute = Math.ceil(hours.start / 60) * 60; minute < hours.end; minute += 60) ticks.add(minute);
    for (const minute of ticks) {
      const tick = this.plane.createDiv({ cls: 'ecn-tick' });
      tick.style.top = this.percent(minute);
      tick.createSpan({ text: clock(minute) });
    }
    for (const block of arrange(entries, this.day, hours)) this.drawCard(block);
    this.drawClock();
    this.plane.addEventListener('pointerdown', (event) => this.startPointer(event));
    this.plane.addEventListener('pointermove', (event) => this.movePointer(event));
    this.plane.addEventListener('pointerup', (event) => this.endPointer(event));
    this.plane.addEventListener('pointercancel', () => this.cancelPointer());
    this.plane.addEventListener('lostpointercapture', () => this.cancelPointer());
    this.scroller.scrollTop = scroll;
    if (focused && /^[a-z0-9-]+$/.test(focused)) this.root.querySelector<HTMLElement>(`[data-ecn-focus="${focused}"]`)?.focus({ preventScroll: true });
  }

  private percent(minute: number): string {
    const { start, end } = this.host.settings.range;
    return `${(minute - start) * 100 / (end - start)}%`;
  }

  private drawClock() {
    const now = new Date();
    const minute = now.getHours() * 60 + now.getMinutes();
    const { start, end } = this.host.settings.range;
    if (this.day !== dateKey(now) || minute < start || minute > end) { this.marker?.remove(); this.marker = undefined; return; }
    this.marker ??= this.plane.createDiv({ cls: 'ecn-now', attr: { 'aria-hidden': 'true' } });
    this.marker.style.top = this.percent(minute);
    this.marker.dataset.time = clock(minute);
  }

  private drawCard(block: Block) {
    const { task } = block;
    const interval = onDay(block, this.day) ?? block;
    const done = isDone(task.status);
    const label = task.title || t('Untitled task', '无标题任务');
    const times = `${clock(interval.start)}–${clock(interval.end)}`;
    const card = this.plane.createEl('button', { type: 'button', cls: 'ecn-card', attr: {
      'aria-label': `${label} · ${times} · ${done ? t('Done', '已完成') : t('Open', '未完成')}`,
      'aria-pressed': String(done),
    } });
    card.style.setProperty('--ecn-top', this.percent(block.start));
    card.style.setProperty('--ecn-bottom', this.percent(block.end));
    card.style.setProperty('--ecn-left', `${block.lane * 100 / block.lanes}%`);
    card.style.setProperty('--ecn-width', `${block.span * 100 / block.lanes}%`);
    card.toggleClass('is-done', done);
    card.toggleClass('is-cancelled', task.status === '-');
    card.toggleClass('is-important', task.status === '!');
    card.toggleClass('is-short', block.end - block.start < 40);
    card.toggleClass('is-tiny', block.end - block.start < 20);
    card.createSpan({ cls: 'ecn-card-title', text: label });
    card.createSpan({ cls: 'ecn-card-time', text: times });
    if (block.start === interval.start) card.createSpan({ cls: 'ecn-handle ecn-handle-start', attr: { 'data-edge': 'start', 'aria-hidden': 'true' } });
    if (block.end === interval.end) card.createSpan({ cls: 'ecn-handle ecn-handle-end', attr: { 'data-edge': 'end', 'aria-hidden': 'true' } });
    this.cardMap.set(card, block);
    setTooltip(card, `${label}\n${times} · ${block.path.split('/').at(-1)?.replace(/\.md$/, '')}:${task.line + 1}\n\n${gestureHelp(done)}`, { placement: 'left', delay: 420 });
    card.addEventListener('click', (event) => {
      if (performance.now() < this.ignoreUntil || event.altKey || event.ctrlKey || event.metaKey || event.detail > 1) return;
      if (event.detail === 0) { this.editTask(block); return; }
      this.cancelClick();
      this.clickTimer = this.root.win.setTimeout(() => {
        this.clickTimer = undefined;
        void this.perform(block, () => this.host.store.status(block, done ? ' ' : 'x'));
      }, 285);
    });
    card.addEventListener('dblclick', (event) => {
      if (performance.now() < this.ignoreUntil) return;
      this.cancelClick();
      if (event.metaKey || event.ctrlKey) void this.run(() => this.host.store.open(block));
      else this.editTask(block);
    });
    card.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      this.cancelClick();
      this.taskMenu(block, event);
    });
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); this.confirmDelete(block); }
      else if (event.key === ' ') { event.preventDefault(); if (!event.repeat) void this.perform(block, () => this.host.store.status(block, done ? ' ' : 'x')); }
      else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); this.taskMenu(block, card); }
    });
  }

  private cancelClick() {
    if (this.clickTimer !== undefined) this.root.win.clearTimeout(this.clickTimer);
    this.clickTimer = undefined;
  }

  private taskMenu(block: Block, anchor: MouseEvent | HTMLElement) {
    const menu = new Menu();
    menu.addItem((item) => item.setTitle(t('Edit task', '编辑任务')).setIcon('pencil').onClick(() => this.editTask(block)));
    menu.addItem((item) => item.setTitle(t('Open source note', '跳转笔记')).setIcon('file-text').onClick(() => this.run(() => this.host.store.open(block))));
    menu.addItem((item) => item.setTitle(t('Set status', '设置状态')).setIcon('circle-check').onClick(() => {
      const statusMenu = new Menu();
      for (const [status, en, zh] of statuses) {
        statusMenu.addItem((option) => option.setTitle(t(en, zh)).setChecked(block.task.status === status)
          .onClick(() => this.perform(block, () => this.host.store.status(block, status))));
      }
      this.showMenu(statusMenu, anchor);
    }));
    menu.addSeparator();
    menu.addItem((item) => item.setTitle(t('Delete task', '删除任务')).setIcon('trash-2').onClick(() => this.confirmDelete(block)));
    this.showMenu(menu, anchor);
  }

  private showMenu(menu: Menu, anchor: MouseEvent | HTMLElement) {
    if ('clientX' in anchor) menu.showAtMouseEvent(anchor);
    else {
      const rect = anchor.getBoundingClientRect();
      menu.showAtPosition({ x: rect.left, y: rect.bottom });
    }
  }

  private confirmDelete(block: Block) {
    new DeleteDialog(this.app, block.task.title, () => this.host.store.delete(block)).open();
  }

  private stamp(minute: number): Stamp { return { date: this.day, minute }; }

  private draft(task: Task, interval: Range): Draft {
    return { title: task.title, status: task.status, start: task.start?.minute != null ? task.start : this.stamp(interval.start),
      end: task.end?.minute != null && (task.end.date !== task.start?.date || task.end.minute > (task.start?.minute ?? -1))
        ? task.end : this.stamp(interval.end) };
  }

  private newTask(interval: Range) {
    const initial = { title: '', status: ' ', start: this.stamp(interval.start), end: this.stamp(interval.end) };
    new TaskDialog(this.app, initial, (draft) => this.host.store.add(draft, this.host.settings.heading)).open();
  }

  private editTask(block: Block) {
    const interval = onDay(block, this.day) ?? block;
    new TaskDialog(this.app, this.draft(block.task, interval), (draft) => this.host.store.update(block, draft),
      block.task, () => this.host.store.delete(block)).open();
  }

  private async run(operation: () => Promise<void>) {
    try { await operation(); }
    catch (error) { new Notice(error instanceof Error ? error.message : String(error)); }
  }

  private async perform(block: Block, operation: () => Promise<void>) {
    const key = `${block.path}:${block.task.line}`;
    if (this.busy.has(key)) return;
    this.busy.add(key);
    try { await this.run(operation); }
    finally { this.busy.delete(key); if (this.needsRefresh) this.refresh(); }
  }

  private minuteAt(clientY: number): number {
    const rect = this.plane.getBoundingClientRect();
    const { start, end } = this.host.settings.range;
    return start + (clientY - rect.top) * (end - start) / rect.height;
  }

  private startPointer(event: PointerEvent) {
    const target = event.target as HTMLElement | null;
    if (event.button !== 0 || !event.isPrimary || this.pointer || !target?.closest) return;
    const card = target.closest<HTMLElement>('.ecn-card');
    const block = card && this.cardMap.get(card);
    const edge = target.dataset.edge;
    const operation = !block ? 'create' : event.metaKey || event.ctrlKey ? 'move' : event.altKey ? 'alt' : edge === 'start' || edge === 'end' ? edge : event.pointerType === 'touch' ? 'touch' : null;
    if (!operation) return;
    const pointer: Pointer = {
      id: event.pointerId, x: event.clientX, y: event.clientY, at: this.minuteAt(event.clientY),
      type: operation, element: card ?? this.plane, block: block || undefined,
      original: block ? onDay(block, this.day) ?? block : undefined, active: false,
    };
    this.pointer = pointer;
    if (operation === 'touch' && block && card) {
      pointer.hold = this.root.win.setTimeout(() => {
        this.ignoreUntil = performance.now() + 650;
        this.cancelPointer();
        this.taskMenu(block, card);
      }, 500);
    }
    if (operation === 'alt') {
      pointer.hold = this.root.win.setTimeout(() => {
        pointer.altReady = true;
        pointer.element.addClass('is-armed');
      }, 330);
    }
    pointer.element.setPointerCapture(event.pointerId);
  }

  private movePointer(event: PointerEvent) {
    const pointer = this.pointer;
    if (!pointer || pointer.id !== event.pointerId) return;
    const distance = Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y);
    if (distance < 5 && !pointer.active) return;
    if (pointer.type === 'touch' || (pointer.type === 'alt' && !pointer.altReady)) { this.cancelPointer(); return; }
    event.preventDefault();
    this.cancelClick();
    pointer.active = true;
    this.plane.addClass('is-dragging');
    const hours = this.host.settings.range;
    const minute = this.minuteAt(event.clientY);
    const original = pointer.original;
    const limit = (value: number) => clamp(snap(value), hours.start, hours.end);
    if (!original) {
      const start = Math.min(limit(pointer.at), limit(minute));
      const end = Math.max(limit(pointer.at), limit(minute));
      pointer.range = end > start ? { start, end } : undefined;
    } else if (pointer.type === 'start') {
      const start = Math.min(limit(minute), original.end - STEP);
      pointer.range = { start, end: original.end };
    } else if (pointer.type === 'end') {
      const end = Math.max(limit(minute), original.start + STEP);
      pointer.range = { start: original.start, end };
    } else {
      const length = original.end - original.start;
      const start = clamp(original.start + snap(minute - pointer.at), Math.min(hours.start, original.start), Math.max(hours.end, original.end) - length);
      pointer.range = { start, end: start + length };
    }
    this.drawPreview(pointer.range);
  }

  private drawPreview(range?: Range) {
    if (!range) { this.preview?.remove(); this.preview = undefined; return; }
    this.preview ??= this.plane.createDiv({ cls: 'ecn-preview', attr: { 'aria-hidden': 'true' } });
    this.preview.style.top = this.percent(Math.max(range.start, this.host.settings.range.start));
    this.preview.style.bottom = `calc(100% - ${this.percent(Math.min(range.end, this.host.settings.range.end))})`;
    this.preview.textContent = `${clock(range.start)}–${clock(range.end)}`;
  }

  private endPointer(event: PointerEvent) {
    const pointer = this.pointer;
    if (!pointer || pointer.id !== event.pointerId) return;
    this.cancelPointer();
    if (!pointer.active) return;
    this.ignoreUntil = performance.now() + 330;
    const range = pointer.range;
    if (!range) return;
    if (!pointer.block) { this.newTask(range); return; }
    const { block, original } = pointer;
    if (!original || (original.start === range.start && original.end === range.end)) return;
    const draft = this.draft(block.task, original);
    const update = (stamp: Stamp, delta: number): Stamp => {
      let minute = (stamp.minute ?? 0) + delta;
      let date = stamp.date;
      while (minute < 0) { date = plusDays(date, -1); minute += DAY_MINUTES; }
      while (minute > DAY_MINUTES) { date = plusDays(date, 1); minute -= DAY_MINUTES; }
      return { date, minute };
    };
    draft.start = update(draft.start, range.start - original.start);
    draft.end = update(draft.end, range.end - original.end);
    void this.perform(block, () => this.host.store.update(block, draft));
  }

  private cancelPointer() {
    const pointer = this.pointer;
    if (!pointer) return;
    this.pointer = undefined;
    if (pointer.hold !== undefined) this.root.win.clearTimeout(pointer.hold);
    if (pointer.element.hasPointerCapture(pointer.id)) pointer.element.releasePointerCapture(pointer.id);
    pointer.element.removeClass('is-armed');
    this.plane.removeClass('is-dragging');
    this.drawPreview();
    if (this.needsRefresh) this.refresh();
  }
}
