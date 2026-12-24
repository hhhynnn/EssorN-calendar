import { DRAG_PIXELS, HOLD_MS } from './gestures.ts';
import { dropRange, placementRange, type Entry } from './layout.ts';
import { t } from './labels.ts';
import { clock, type DateKey, type Range } from './time.ts';

interface Target {
  show: () => () => void;
  commit: () => void;
}
// A child being edited has no durable line until the user saves the dialog.
interface DraftDrop {
  duration: () => number;
  schedule: (date: DateKey, range: Range) => void;
  revealGrid: () => void;
  listTarget?: (x: number, y: number) => Target | undefined;
}
type HitTest = (entry: Entry | DraftDrop, x: number, y: number) => Target | undefined;
const targets = new WeakMap<Element, HitTest>();

export function registerDrop(area: HTMLElement, hit: (entry: Entry, x: number, y: number) => Target | undefined) {
  registerTimeDrop(area, (entry, x, y) => 'task' in entry ? hit(entry, x, y) : undefined);
}

export function registerTimeDrop(area: HTMLElement, hit: HitTest) {
  area.dataset.ecnDrop = '';
  targets.set(area, hit);
}

export function timeTarget(plane: HTMLElement, entry: Entry | DraftDrop, date: DateKey, minute: number, hours: Range,
  y: (time: number) => string, save: (source: Entry, range: Range) => void,
  parent?: { highlight: () => string | undefined; clear: () => void }): Target {
  const range = 'task' in entry ? dropRange(entry, date, minute, hours) : placementRange(minute, hours, entry.duration());
  return {
    show() {
      const hint = parent?.highlight();
      const ghost = plane.createDiv({ cls: 'ecn-time-drop', text: range ? clock(range.start) + '–' + clock(range.end) + (hint ? ' · ' + hint : '')
        : t('Outside task dates', '超出任务日期') });
      ghost.toggleClass('is-invalid', !range);
      ghost.style.top = y(range?.start ?? minute);
      if (range) ghost.style.bottom = 'calc(100% - ' + y(range.end) + ')';
      return () => { ghost.remove(); parent?.clear(); };
    },
    commit() {
      if (!range) return;
      if ('task' in entry) save(entry, range);
      else entry.schedule(date, range);
    },
  };
}

interface Actions {
  start: () => boolean;
  toggle: () => void;
  edit: () => void;
  open: () => void;
}

// Dragging works across the sidebar and parallel panes. Alt-click keeps the
// gesture alive until the next press, without requiring the button to stay down.
export class AllDayGesture {
  private pending?: { source: HTMLElement; alt: boolean; timer: number };
  private stop?: () => void;
  get active() { return !!this.stop; }

  constructor(private finish: () => void) {}

  cancel() {
    const active = this.active;
    if (this.pending) this.pending.source.win.clearTimeout(this.pending.timer);
    this.pending = undefined;
    this.stop?.();
    this.stop = undefined;
    if (active) this.finish();
  }

  bind(source: HTMLButtonElement, entry: Entry | DraftDrop, actions: Actions) {
    source.addEventListener('click', event => {
      if (!event.detail && !this.active) actions.toggle();
    });
    source.addEventListener('contextmenu', () => this.cancel());
    source.addEventListener('pointerdown', down => {
      if (down.button !== 0 || !down.isPrimary || down.ctrlKey || (this.active && !this.pending) || !actions.start()) return;
      down.preventDefault();
      const { doc, win } = source;
      const alt = down.altKey;
      const twice = this.pending?.source === source && this.pending.alt === alt;
      if (this.pending) {
        this.stop?.();
        win.clearTimeout(this.pending.timer);
        this.pending = undefined;
      }

      const controller = new AbortController();
      const options = { signal: controller.signal, capture: true };
      const id = down.pointerId;
      source.setPointerCapture(id);
      let moved = false, armed = false;
      let clear: (() => void) | undefined;
      const point = (event: PointerEvent) => {
        clear?.();
        const { clientX: x, clientY: y } = event;
        let target = 'listTarget' in entry ? entry.listTarget?.(x, y) : undefined;
        if (!target) {
          if ('revealGrid' in entry) entry.revealGrid();
          const area = doc.elementFromPoint(x, y)?.closest('[data-ecn-drop]');
          target = area ? targets.get(area)?.(entry, x, y) : undefined;
        }
        clear = target?.show();
        return target;
      };
      const mark = () => {
        if ('revealGrid' in entry && !entry.listTarget) entry.revealGrid();
        source.addClass('is-drag-source');
        doc.body.addClass('ecn-placing');
      };
      const hold = win.setTimeout(mark, HOLD_MS);
      this.stop = () => {
        controller.abort();
        win.clearTimeout(hold);
        clear?.();
        source.removeClass('is-drag-source');
        doc.body.removeClass('ecn-placing');
        if (source.hasPointerCapture(id)) source.releasePointerCapture(id);
      };
      const drop = (event: PointerEvent) => {
        const target = point(event);
        this.cancel();
        target?.commit();
      };
      const arm = () => {
        this.pending = undefined;
        armed = true;
        mark();
      };
      doc.addEventListener('pointerdown', event => {
        if (armed && event.button === 0) {
          event.preventDefault();
          event.stopImmediatePropagation();
          // The placement click must not also activate the destination task.
          const suppress = (click: MouseEvent) => { click.preventDefault(); click.stopImmediatePropagation(); };
          doc.addEventListener('click', suppress, { capture: true, once: true });
          win.setTimeout(() => doc.removeEventListener('click', suppress, true), 450);
          drop(event);
        } else if (this.pending) {
          if (event.target && source.contains(event.target as Node)) return;
          const toggle = !this.pending.alt;
          this.cancel();
          if (toggle) actions.toggle();
        } else this.cancel();
      }, options);
      doc.addEventListener('pointermove', event => {
        if (this.pending?.alt && Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) >= DRAG_PIXELS) {
          win.clearTimeout(this.pending.timer);
          arm();
        }
        if (this.pending || (!armed && event.pointerId !== id)) return;
        if (!armed && !moved && Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < DRAG_PIXELS) return;
        if (!moved) mark();
        moved = true;
        event.stopPropagation();
        point(event);
      }, options);
      doc.addEventListener('pointerup', event => {
        if (armed || this.pending || event.pointerId !== id) return;
        win.clearTimeout(hold);
        if (moved) { drop(event); return; }
        if (twice) {
          this.cancel();
          if (alt) actions.open();
          else actions.edit();
          return;
        }
        if (event.timeStamp - down.timeStamp >= HOLD_MS) {
          if (alt) arm();
          else this.cancel();
          return;
        }
        this.pending = { source, alt, timer: win.setTimeout(() => {
          if (alt) arm();
          else { this.cancel(); if (source.isConnected) actions.toggle(); }
        }, 300) };
      }, options);
      doc.addEventListener('pointercancel', () => this.cancel(), options);
      doc.addEventListener('keydown', event => { if (event.key === 'Escape') this.cancel(); }, options);
      win.addEventListener('blur', () => this.cancel(), options);
    });
  }
}
