import { excludesChild } from './arrange-tasks.ts';
import type { ArrangePanel } from './arrange-panel.ts';
import { captureMotion } from './schedule-motion.ts';
import { setIcon } from 'obsidian';
import { DRAG_PIXELS, HOLD_MS } from './gestures.ts';
import { taskCardAppearance } from './label-settings.ts';
import { chinese, language, t } from './labels.ts';
import { activeSlots, type Entry } from './layout.ts';
import { fieldValue, isDone } from './markdown.ts';
import { drawDayBadge } from './month-date.ts';
import { matchesStatus, type Completion } from './month-layout.ts';
import { arrangeBars, type DaySpan } from './parallel-layout.ts';
import { daysBetween } from './recurrence.ts';
import { applyLabelColor, type Settings, type TimelineLabel } from './settings.ts';
import { drawAllDayContent, drawChildProgress, drawSlotMark, labelTaskCard, styleTaskCard } from './task-card.ts';
import { openTaskMenu, taskMenuBlocksPointer } from './task-menu.ts';
import type { CardTooltip } from './task-tooltip.ts';
import { calendarDate, clamp, dateKey, plusDays, type DateKey, type Stamp } from './time.ts';
import { laneStep, TimelineLane } from './timeline-lane.ts';
import { TimelineMotion } from './timeline-motion.ts';
import { adjustSpan, dayWidth, defaultDayWidth, sortSpans,
  TimelineAxis, type TimelineLayout, type TimelineSort } from './timeline-layout.ts';

interface Actions {
  panel?: ArrangePanel;
  settings: Settings;
  labels: () => TimelineLabel[];
  label: (entry: Entry) => TimelineLabel | undefined;
  title: (entry: Entry) => string;
  range: (first: DateKey, last: DateKey) => void;
  changed: () => void;
  save: (layout: TimelineLayout, width: number) => void;
  toggle: (entry: Entry) => void;
  edit: (entry: Entry, anchor?: HTMLElement) => void;
  open: (entry: Entry) => void;
  menu: (entry: Entry, anchor: MouseEvent | HTMLElement) => void;
  move: (entry: Entry, delta: number) => void;
  resize: (span: DaySpan, edge: 'start' | 'end', stamp: Stamp) => void;
  create: (first: DateKey, last: DateKey, label?: TimelineLabel) => void;
}

interface Press {
  id: number; at: number; x: number; y: number; origin: TimelineAxis; day: DateKey;
  kind: 'pan' | 'create' | 'start' | 'end' | 'move';
  span?: DaySpan; label?: TimelineLabel; card?: HTMLElement;
  moved: boolean; second: boolean; delta: number;
}

const weekday = new Intl.DateTimeFormat(language, { weekday: 'short' });
const md = (date: DateKey) => Number(date.slice(5, 7)) + '/' + Number(date.slice(8));
const lengthText = (days: number) => t(days + (days === 1 ? ' day' : ' days'), days + ' 天');
const orderNames = {
  multi: t('Multi-day first', '跨天优先'), start: t('Start date', '开始日期'), end: t('Due date', '截止日期'),
};

function control(parent: HTMLElement, title: string, action: () => void, icon?: string, text = false) {
  const button = parent.createEl('button', { type: 'button', attr: { title, 'aria-label': title } });
  if (icon) {
    button.addClass('et-icon-button');
    setIcon(button, icon);
  }
  if (!icon || text) button.createSpan({ text: title });
  button.addEventListener('click', action);
  return button;
}

export class PlannerTimeline {
  readonly el: HTMLElement;
  private axis?: TimelineAxis;
  private layout: TimelineLayout;
  private width: number;
  private viewport = 0;
  private scroll: HTMLElement;
  private dates: HTMLElement;
  private corner: HTMLElement;
  private rows: HTMLElement;
  private pins: HTMLElement;
  private pinned: HTMLElement;
  private pinCount: HTMLElement;
  private lastRank = 0;
  private get activeLayout() { return this.actions.panel?.open ? 'list' : this.layout; }
  private controls: Record<TimelineLayout, HTMLButtonElement>;
  private preview: HTMLElement;
  private hint: HTMLElement;
  private spans: DaySpan[] = [];
  private sort: TimelineSort = 'multi';
  private folded = new Set<string>();
  private laneRows = new Map<string, TimelineLane>();
  private rowMotion = new TimelineMotion();
  private cards = new WeakMap<HTMLElement, DaySpan>();
  private lanes = new WeakMap<HTMLElement, TimelineLabel>();
  private press?: Press;
  private pending?: { span: DaySpan; timer: number };
  private closeSort?: () => void;
  private frame?: number;
  private saveTimer?: number;

  constructor(parent: HTMLElement, private actions: Actions, private tooltip: CardTooltip) {
    this.layout = actions.settings.timelineLayout ?? 'list';
    this.width = dayWidth(actions.settings.timelineDayWidth);
    this.el = parent.createDiv({ cls: 'ecn-parallel et-timeline', attr: { tabindex: '0' } });
    this.el.hidden = true;
    const tools = this.el.createDiv({ cls: 'et-tools' });
    const modes = tools.createDiv({ cls: 'et-modes' });
    this.controls = {
      list: control(modes, t('List', '清单'), () => this.switchLayout('list'), 'list', true),
      lanes: control(modes, t('Label lanes', '标签泳道'), () => this.switchLayout('lanes'), 'layers', true),
    };
    control(tools, t('New all-day task', '新建全天任务'), () => {
      const day = this.anchor();
      this.actions.create(day, day);
    }, 'plus', true).addClass('et-new');
    this.scroll = this.el.createDiv({ cls: 'et-scroll' });
    const header = this.scroll.createDiv({ cls: 'et-header' });
    this.corner = header.createDiv({ cls: 'et-side' });
    this.dates = header.createDiv({ cls: 'et-dates' });
    this.dates.title = t('Drag to browse. Pinch or Ctrl + scroll to zoom. Double-click to reset.',
      '左右拖动浏览日期，双指捏合或 Ctrl + 滚轮缩放，双击恢复默认日宽');
    this.dates.addEventListener('dblclick', event => {
      if (event.button === 0) this.zoom(defaultDayWidth, event.clientX - this.dates.getBoundingClientRect().left,true);
    });
    this.pins = this.scroll.createDiv({cls:'et-pins'});
    this.pins.hidden = true;
    this.pinCount = this.pins.createDiv({cls:'et-pins-caption'});
    this.pinned = this.pins.createDiv({cls:'et-pins-body'});
    const handle = this.pins.createDiv({cls:'et-pins-handle',attr:{role:'separator','aria-label':t('Resize scheduled area','调整本次安排高度')}});
    handle.addEventListener('pointerdown', event => {
      if (event.button) return;
      event.stopPropagation();
      event.preventDefault();
      handle.setPointerCapture(event.pointerId);
      const height = this.pinned.clientHeight;
      this.pins.addClass('is-sizing');
      handle.onpointermove = move => {
        this.pinned.style.height = clamp(height+move.clientY-event.clientY,41,Math.max(41,this.scroll.clientHeight/2))+'px';
      };
      handle.onlostpointercapture = () => {
        handle.onpointermove = null;
        this.pins.removeClass('is-sizing');
        this.pinned.style.height = Math.max(1,Math.round(this.pinned.clientHeight/41))*41+'px';
      };
    });
    this.rows = this.scroll.createDiv({ cls: 'et-rows' });
    this.preview = this.el.createDiv({ cls: 'et-preview' });
    this.hint = this.el.createDiv({ cls: 'et-hint' });
    this.preview.hidden = this.hint.hidden = true;
    this.bind();
  }

  get busy() { return !!(this.press || this.pending); }
  get first() { return this.axis?.first; }

  restore(first?: DateKey) {
    this.axis = first ? new TimelineAxis(first, this.width) : undefined;
  }

  reveal(date: DateKey) {
    const a = this.axis;
    if (a && a.left(date) >= 0 && a.left(date) + this.width <= this.viewport) return false;
    this.center(date);
    return true;
  }

  revealTask(date: DateKey, entry: Entry) {
    const shifted = this.reveal(date);
    const unfolded = this.activeLayout === 'lanes' && this.folded.delete(this.actions.label(entry)?.name ?? '');
    if (shifted || unfolded) this.paint();
    return shifted;
  }

  private center(day: DateKey) {
    const offset = Math.max(0, Math.floor((this.viewport / this.width - 1) / 2));
    this.restore(plusDays(day, -offset));
  }

  private anchor() {
    const today = dateKey(new Date());
    if (!this.axis) return today;
    const x = this.axis.left(today);
    return x >= 0 && x < this.viewport ? today : this.axis.date(this.viewport / 2);
  }

  step(days: number) {
    if (this.press || !this.axis) return;
    if (days) this.axis = this.axis.pan(days * this.width);
    else this.center(dateKey(new Date()));
    this.paint();
    this.actions.changed();
    this.el.focus({ preventScroll: true });
  }

  private switchLayout(layout: TimelineLayout) {
    if (this.actions.panel?.open || this.layout === layout || this.press) return;
    this.layout = layout;
    this.paint();
    this.save();
  }

  private save() {
    this.el.win.clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    this.actions.save(this.layout, this.width);
  }

  private zoom(value: number, anchor = this.viewport / 2, reset = false) {
    if (!this.axis || this.press) return;
    this.axis = this.axis.zoom(value, clamp(anchor, 0, this.viewport));
    this.width = this.axis.width;
    if (reset) this.paint();
    else this.schedulePaint();
    this.el.win.clearTimeout(this.saveTimer);
    this.saveTimer = this.el.win.setTimeout(() => this.save(), 250);
  }

  private schedulePaint() {
    this.frame ??= this.el.win.requestAnimationFrame(() => {
      this.frame = undefined;
      this.paint(true);
      this.actions.changed();
    });
  }

  render(spans: DaySpan[], filter: Completion, selected: DateKey) {
    this.spans = spans.filter(span => matchesStatus(span.entry, filter));
    this.measure();
    if (!this.axis) this.center(selected);
    this.paint();
  }

  private measure() {
    this.el.dataset.layout = this.activeLayout;
    this.viewport = this.dates.getBoundingClientRect().width;
  }

  private paint(continuous = false) {
    if (!this.axis || this.el.hidden) return;
    const finish = captureMotion(this.scroll,continuous);
    this.measure();
    if (!this.viewport) return;
    this.tooltip.clear();
    this.closeSort?.();
    this.closeSort = undefined;
    const a = this.axis, count = a.count(this.viewport);
    const last = plusDays(a.first, count - 1);
    const moveRows = this.rowMotion.capture(this.scroll, a.first + '/' + last, continuous);
    this.actions.range(a.first, last);
    this.controls.lanes.toggleAttribute('disabled', !!this.actions.panel?.open);
    for (const key of ['list', 'lanes'] as const) this.controls[key].setAttribute('aria-pressed', String(this.activeLayout === key));
    this.el.style.setProperty('--et-day', this.width + 'px');
    const top = this.scroll.scrollTop;
    for (const lane of this.laneRows.values()) lane.finish();
    this.laneRows.clear();
    this.corner.empty();
    this.dates.empty();
    this.rows.empty();
    const background = this.rows.createDiv({ cls: 'et-columns' });
    const today = dateKey(new Date());
    for (let i = 0; i < count; ++i) {
      const date = plusDays(a.first, i), day = calendarDate(date);
      const cls = 'et-col' + (date === today ? ' is-today' : [6, 0].includes(day.getDay()) ? ' is-weekend' : '');
      const cell = this.dates.createDiv({ cls, attr: { 'data-date': date } });
      cell.dataset.flowKey = 'column-'+date;
      cell.style.left = background.createDiv({ cls }).style.left = (i * a.width - a.skip) + 'px';
      const week = weekday.format(day), first = day.getDate() === 1;
      cell.createSpan({ text: week });
      const number = cell.createSpan({ cls: first ? 'et-date is-first' : 'et-date' });
      number.createEl('time', { text: first ? md(date) : String(day.getDate()), attr: { datetime: date } });
      const detail = chinese ? ' · ' + drawDayBadge(date, cell, number).detail : '';
      cell.title = date + ' · ' + week + detail + '\n' + this.dates.title;
      if (date === today) cell.setAttribute('aria-current', 'date');
    }

    const visible = this.spans.filter(span => span.first <= last && span.last >= a.first);
    const panel = this.actions.panel;
    this.pins.hidden = !panel?.open;
    const previous = this.pinned.scrollTop;
    this.pinned.empty();
    if (this.activeLayout === 'list') {
      this.corner.createSpan({ text: t('All-day tasks', '全天任务') });
      const sort = control(this.corner, orderNames[this.sort], () => {
        this.closeSort = openTaskMenu(this.el.doc, sort, [(Object.keys(orderNames) as TimelineSort[]).map(order => ({
          title: orderNames[order], checked: order === this.sort, icon: order === this.sort ? 'check' : undefined,
          run: () => { this.sort = order; this.paint(); },
        }))]);
      }, 'arrow-down-wide-narrow', true);
      const rank = (span: DaySpan) => panel?.open ? panel.history.rank(span.entry) : 0;
      if (panel?.open) {
        const placed = visible.filter(rank).sort((a,b) => rank(a)-rank(b));
        this.pinCount.setText(t('Scheduled this session','本次安排') + '  ·  ' + placed.length);
        for (const span of placed) this.listRow(span,this.pinned);
        this.pinned.toggleClass('has-items', placed.length > 0);
        const next = this.pinned.createDiv({cls:'et-row et-pins-next'});
        next.createDiv({cls:'et-side',text:t('Drop onto a date','拖到右侧日期安排')});
        next.createDiv({cls:'et-track'});
        const latest = placed.length ? rank(placed.at(-1)!) : 0;
        this.pinned.scrollTop = latest > this.lastRank ? this.pinned.scrollHeight : previous;
        this.lastRank = latest;
      }
      for (const span of sortSpans(visible.filter(span => !rank(span)), this.sort)) this.listRow(span);
    } else {
      this.corner.createSpan({ text: t('Labels', '标签') });
      const groups = new Map<string, DaySpan[]>();
      for (const span of visible) {
        const name = this.actions.label(span.entry)?.name ?? '';
        if (!groups.has(name)) groups.set(name, []);
        groups.get(name)!.push(span);
      }
      if (groups.size) this.drawLanes(groups, last);
    }
    const blank = this.rows.createDiv({ cls: 'et-row et-empty' });
    const side = blank.createDiv({ cls: 'et-side' });
    if (!visible.length) side.createSpan({ text: t('No matching tasks', '暂无匹配任务') });
    blank.createDiv({ cls: 'et-track' });
    this.scroll.scrollTop = top;
    moveRows?.();
    finish();
  }

  private listRow(span: DaySpan, parent = this.rows) {
    const row = parent.createDiv({ cls: 'et-row' });
    this.rowMotion.track(span.entry, row);
    const title = this.actions.title(span.entry), label = this.actions.label(span.entry);
    const name = this.taskButton(row, span, 'et-side et-name', title, label);
    const check = name.createSpan({ cls: 'et-check' });
    if (isDone(span.entry.task.status)) setIcon(check, 'check');
    name.createSpan({ cls: 'et-title', text: title });
    name.createSpan({ cls: 'et-tag', text: label?.name ?? t('Uncategorized', '未分类') });
    this.bar(row.createDiv({ cls: 'et-track' }), span, label);
  }

  private drawLanes(groups: Map<string, DaySpan[]>, last: DateKey) {
    const keys = [...groups.keys()];
    const anyFolded = () => keys.some(key => this.folded.has(key));
    const caption = () => anyFolded() ? t('Expand', '展开') : t('Fold', '收起');
    const all = control(this.corner, caption(), () => {
      this.folded = anyFolded() ? new Set() : new Set(keys);
      update();
    });
    const update = () => {
      this.tooltip.clear();
      for (const [key, lane] of this.laneRows) lane.setFolded(this.folded.has(key));
      const title = caption();
      all.title = title;
      all.setAttribute('aria-label', title);
      all.querySelector('span')!.setText(title);
    };
    for (const label of [...this.actions.labels(), undefined]) {
      const key = label?.name ?? '', group = groups.get(key);
      if (!group) continue;
      this.laneRows.set(key, this.laneRow(group, last, label, () => {
        if (!this.folded.delete(key)) this.folded.add(key);
        update();
      }));
    }
  }

  private laneRow(group: DaySpan[], last: DateKey, label: TimelineLabel | undefined, toggle: () => void) {
    const row = this.rows.createDiv({ cls: 'et-row et-group' });
    const key = label?.name ?? '';
    const side = control(row, key || t('Uncategorized', '未分类'), toggle, 'chevron-right', true);
    side.addClass('et-side');
    side.dataset.flowKey = 'label-' + key;
    this.rowMotion.track(key, side);
    if (label) applyLabelColor(side, label);
    const track = row.createDiv({ cls: 'et-track' });
    if (label) this.lanes.set(track, label);
    return new TimelineLane(side, track, this.folded.has(key), () => {
      const lines: HTMLElement[] = [];
      for (const bar of arrangeBars(group, this.axis!.first, last)) {
        if (!lines[bar.lane]) {
          const line = track.createDiv({ cls: 'et-lane-line' });
          line.style.top = (10 + bar.lane * laneStep) + 'px';
          lines.push(line);
        }
        this.bar(lines[bar.lane], bar, label);
      }
      return lines;
    });
  }

  private taskButton(parent: HTMLElement, span: DaySpan, cls: string, title: string, label?: TimelineLabel) {
    const done = isDone(span.entry.task.status);
    const card = parent.createEl('button', { cls, type: 'button', attr: {
      'aria-pressed': String(done),
    } });
    labelTaskCard(card, title + ' · ' + span.first + ' – ' + span.last);
    const task = span.entry.task;
    styleTaskCard(card, done, task.parentLine === undefined ? label :
      taskCardAppearance(task, this.actions.labels(), this.actions.settings.taskPrefix).label);
    this.actions.panel?.decorate(card,span.entry);
    this.cards.set(card, span);
    card.addEventListener('pointerenter', event => {
      if (this.press || event.pointerType === 'touch' || taskMenuBlocksPointer(card.doc)) return;
      this.tooltip.schedule(card, span.entry, title, label?.name);
    });
    card.addEventListener('pointerleave', () => this.tooltip.dismiss(card.win));
    card.addEventListener('contextmenu', event => {
      event.preventDefault();
      event.stopPropagation();
      this.cancel();
      this.actions.menu(span.entry, event);
    });
    card.addEventListener('keydown', event => {
      if (![' ', 'Enter'].includes(event.key)) return;
      event.preventDefault();
      if (event.repeat) return;
      if (event.key === ' ') this.actions.toggle(span.entry);
      else this.actions.edit(span.entry, card);
    });
    card.addEventListener('click', event => { if (!event.detail && !event.pointerType) this.actions.toggle(span.entry); });
    return card;
  }

  private bar(track: HTMLElement, span: DaySpan, label?: TimelineLabel) {
    const a = this.axis!, x = a.left(span.first), end = a.left(span.last) + this.width;
    const left = Math.max(0, x), right = Math.min(end, this.viewport), width = right - left - 6;
    if (width < 2) return;
    const list = this.activeLayout === 'list', title = this.actions.title(span.entry);
    const el = this.taskButton(track, span, 'et-bar ecn-all-day-button', title, label);
    if (!list) this.rowMotion.track(span.entry, el);
    el.style.left = left + 3 + 'px';
    el.style.width = width + 'px';
    el.style.top = (list ? 7 : 0) + 'px';
    const days = daysBetween(span.first, span.last) + 1;
    const dates = md(span.first) + (days > 1 ? ' – ' + md(span.last) : '');
    if (span.first < a.first) setIcon(el.createSpan({ cls: 'et-before' }), 'chevron-left');
    else el.createSpan({ cls: 'et-grip', attr: { 'data-edge': 'start' } });
    const showDays = days > 1 && width >= (list ? 153 : 170);
    const text = list ? (days > 1 && width < 114 ? lengthText(days) : dates) : title;
    drawAllDayContent(el, text, !!fieldValue(span.entry.task, 'repeat') && width > 80, span.entry.task);
    drawChildProgress(el, span.entry.task, () => this.actions.edit(span.entry));
    if (showDays) el.createSpan({ cls: 'et-length', text: lengthText(days) });
    if (end - this.width >= this.viewport) setIcon(el.createSpan({ cls: 'et-after' }), 'chevron-right');
    else el.createSpan({ cls: 'et-grip', attr: { 'data-edge': 'end' } });
    el.toggleClass('et-short', width < 94);
    const limit = width - (showDays ? 66 : 36) - (end - this.width >= this.viewport ? 18 : 0);
    let titleWidth = width;
    for (const slot of activeSlots(span.entry)) {
      const from = a.left(slot.date) - left - 3;
      const x = Math.min(from + this.width - 14, limit);
      if (x < Math.max(36, from + 8)) continue;
      const mark = drawSlotMark(el, slot, () => this.actions.toggle({ ...span.entry, slot }));
      mark.style.left = x + 'px';
      titleWidth = Math.min(titleWidth, x - (span.first < a.first ? 44 : 22));
    }
    if (titleWidth < width) el.style.setProperty('--ecn-slot-title', titleWidth + 'px');
  }

  private bind() {
    this.scroll.addEventListener('scroll', () => this.tooltip.clear());
    this.scroll.addEventListener('wheel', event => {
      if (!this.axis) return;
      const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.viewport : 1;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        event.stopPropagation();
        const factor = Math.exp(clamp(-event.deltaY * scale * .01, -.22, .22));
        this.zoom(this.width * factor, event.clientX - this.dates.getBoundingClientRect().left);
      } else if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
        event.preventDefault();
        if (this.press) return;
        this.axis = this.axis.pan((event.deltaX || event.deltaY) * scale);
        this.schedulePaint();
      }
    }, { capture: true, passive: false });
    this.scroll.addEventListener('pointerdown', event => this.down(event));
    this.scroll.addEventListener('pointermove', event => this.move(event));
    this.scroll.addEventListener('pointerup', event => this.up(event));
    for (const name of ['pointercancel', 'lostpointercapture'] as const) {
      this.scroll.addEventListener(name, event => {
        if (this.press?.id === event.pointerId) this.cancel();
      });
    }
  }

  private down(event: PointerEvent) {
    if (!this.axis || event.button !== 0 || !event.isPrimary || this.press || taskMenuBlocksPointer(this.el.doc, event)) return;
    const target = event.target as Element;
    if (target.closest('.et-pins-next,.et-pins-handle')) return;
    const card = target.closest<HTMLElement>('.et-name,.et-bar') ?? undefined;
    const span = card && this.cards.get(card);
    const track = target.closest<HTMLElement>('.et-track');
    const pan = this.dates.contains(target);
    if (!span && !track && !pan) return;
    event.preventDefault();
    this.tooltip.clear();
    this.el.focus({ preventScroll: true });
    const edge = !event.altKey && target.closest<HTMLElement>('.et-grip')?.dataset.edge;
    const x = event.clientX, y = event.clientY;
    const second = !!span && this.pending?.span.entry.task === span.entry.task;
    if (second) this.clearPending();
    this.press = {
      id: event.pointerId, at: event.timeStamp, origin: this.axis, day: this.axis.date(x - this.dates.getBoundingClientRect().left),
      x, y, span, card, label: track ? this.lanes.get(track) : undefined, moved: false, second, delta: 0,
      kind: pan ? 'pan' : !span ? 'create' : edge === 'start' || edge === 'end' ? edge : 'move',
    };
    (pan ? this.dates : this.scroll).setPointerCapture(event.pointerId);
  }

  private move(event: PointerEvent) {
    const p = this.press;
    if (!p || p.id !== event.pointerId) return;
    const dx = event.clientX - p.x;
    if (!p.moved && Math.hypot(dx, event.clientY - p.y) < DRAG_PIXELS) return;
    p.moved = true;
    if (p.kind === 'pan') {
      this.axis = p.origin.pan(-dx);
      this.schedulePaint();
      return;
    }
    const bounds = this.dates.getBoundingClientRect();
    p.delta = p.span ? Math.round(dx / p.origin.width) :
      daysBetween(p.day, p.origin.date(clamp(event.clientX - bounds.left, 0, this.viewport - 1)));
    const result = p.span && p.kind !== 'create' ? adjustSpan(p.span, p.kind, p.delta) :
      { first: plusDays(p.day, Math.min(0, p.delta)), last: plusDays(p.day, Math.max(0, p.delta)) };
    const { first, last } = result;
    const extra = p.span && this.actions.panel?.highlight(p.span.entry,first,last);
    const root = this.el.getBoundingClientRect();
    const x1 = clamp(p.origin.left(first), 0, this.viewport);
    const x2 = clamp(p.origin.left(last) + p.origin.width, 0, this.viewport);
    const top = p.card ? p.card.getBoundingClientRect().top + p.card.offsetHeight / 2 : p.y;
    p.card?.addClass('is-drag-source');
    this.preview.hidden = x2 - x1 < 6;
    this.preview.style.left = bounds.left - root.left + x1 + 2 + 'px';
    this.preview.style.width = Math.max(0, x2 - x1 - 5) + 'px';
    this.preview.style.top = top - root.top - 15 + 'px';
    this.hint.hidden = false;
    const invalid = p.span && p.kind !== 'move' && excludesChild(p.span.entry.task, first, last);
    this.hint.setText(invalid ? t('Outside subtask dates', '有子任务超出所选日期') : md(first) + (first === last ? '' : ' – ' + md(last)) + ' · ' + lengthText(daysBetween(first, last) + 1) + (extra ? ' · ' + extra : ''));
    this.hint.style.left = clamp(event.clientX - root.left - this.hint.offsetWidth / 2, 0, root.width - this.hint.offsetWidth - 3) + 'px';
    this.hint.style.top = clamp(top - root.top - 53, 0, root.height - 36) + 'px';
  }

  private up(event: PointerEvent) {
    const p = this.press;
    if (!p || p.id !== event.pointerId) return;
    this.move(event);
    this.release();
    const entry = p.span?.entry;
    if (p.kind === 'pan') return this.actions.changed();
    if (entry && !p.moved && event.timeStamp - p.at < HOLD_MS) {
      if (p.second) {
        if (event.ctrlKey || event.metaKey) this.actions.open(entry);
        else this.actions.edit(entry, p.card);
      } else this.queueToggle(p.span!);
    } else if (p.kind === 'create') {
      this.actions.create(plusDays(p.day, Math.min(0, p.delta)), plusDays(p.day, Math.max(0, p.delta)), p.label);
    } else if (entry && p.span && p.delta) {
      if (p.kind === 'move') this.actions.move(entry, p.delta);
      else {
        const result = adjustSpan(p.span, p.kind, p.delta);
        if ('stamp' in result && !excludesChild(entry.task, result.first, result.last) &&
            (result.first !== p.span.first || result.last !== p.span.last)) {
          this.actions.resize(p.span, p.kind, result.stamp);
        }
      }
    }
    this.actions.changed();
  }

  private queueToggle(span: DaySpan) {
    const previous = this.pending;
    this.clearPending();
    if (previous) this.actions.toggle(previous.span.entry);
    // Delay writes until the second press can claim the edit gesture. This
    // also prevents a double-click on a repeat from creating its successor.
    this.pending = { span, timer: this.el.win.setTimeout(() => {
      this.pending = undefined;
      this.actions.toggle(span.entry);
      this.actions.changed();
    }, 360) };
  }

  private clearPending() {
    if (this.pending) this.el.win.clearTimeout(this.pending.timer);
    this.pending = undefined;
  }

  private release() {
    const p = this.press;
    this.press = undefined;
    this.actions.panel?.clearParent();
    p?.card?.removeClass('is-drag-source');
    const capture = p?.kind === 'pan' ? this.dates : this.scroll;
    if (p && capture.hasPointerCapture(p.id)) capture.releasePointerCapture(p.id);
    this.hint.hidden = this.preview.hidden = true;
  }

  cancel() {
    this.release();
    this.clearPending();
    this.tooltip.clear();
    this.closeSort?.();
  }

  reset() {
    this.cancel();
    this.rowMotion.reset();
    for (const lane of this.laneRows.values()) lane.finish();
    if (this.frame !== undefined) this.el.win.cancelAnimationFrame(this.frame);
    this.frame = undefined;
    if (this.saveTimer !== undefined) this.save();
  }
}
