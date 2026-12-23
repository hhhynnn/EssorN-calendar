import { DRAG_PIXELS } from './gestures.ts';
import { t } from './labels.ts';
import type { allDaySizing } from './layout.ts';
import { clamp } from './time.ts';

interface DividerActions {
  continuous?: boolean;
  total: () => number;
  blocked: () => boolean;
  start: () => void;
  save: (rows?: number) => void;
  flush: () => void;
}

// Both views follow the pointer in pixels, but only store a whole number of rows.
export class AllDayDivider {
  private readonly handle: HTMLElement;
  private rows = 1;
  private max = 1;
  private stop?: () => void;

  get active() { return !!this.stop; }
  cancel() { this.stop?.(); }

  constructor(private root: HTMLElement, private band: HTMLElement,
    private sizing: ReturnType<typeof allDaySizing>, private actions: DividerActions) {
    const label = t('Drag to resize all-day rows. Double-click to reset.', '拖动调整全天栏高度，双击恢复自动高度');
    const handle = this.handle = band.createDiv({ cls: 'ecn-all-day-divider', attr: {
      role: 'separator', tabindex: '0', 'aria-orientation': 'horizontal', 'aria-label': label, title: label,
      'aria-valuemin': '1', 'data-ecn-focus': 'all-day-divider',
    } });
    handle.addEventListener('dblclick', () => {
      if (!this.active && !actions.blocked()) actions.save();
    });
    handle.addEventListener('keydown', event => {
      if (this.active || actions.blocked()) return;
      if (event.key === 'Enter') actions.save();
      else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        const n = clamp(this.rows + (event.key === 'ArrowDown' ? 1 : -1), 1, this.max);
        if (n !== this.rows) actions.save(n);
      } else return;
      event.preventDefault();
    });
    handle.addEventListener('pointerdown', down => this.begin(down));
  }

  layout(limit?: number) {
    const total = this.actions.total();
    const height = this.root.clientHeight;
    this.max = Math.max(1, Math.min(total, this.sizing.maxRows(height)));
    this.rows = this.sizing.visibleRows(total, height, limit);
    this.handle.setAttribute('aria-valuemax', String(this.max));
    this.handle.setAttribute('aria-valuenow', String(this.rows));
    this.setHeight(this.sizing.height(this.rows));
  }

  private setHeight(px: number) {
    this.root.style.setProperty('--ecn-band-height', px + 'px');
  }

  private begin(down: PointerEvent) {
    if (down.button !== 0 || !down.isPrimary || this.active || this.actions.blocked() || this.max <= 1) return;
    down.preventDefault();
    this.actions.start();
    const { handle, sizing } = this;
    const id = down.pointerId;
    handle.setPointerCapture(id);
    const initial = this.band.clientHeight;
    const height = (event: PointerEvent) => clamp(initial + event.clientY - down.clientY, sizing.height(1), sizing.height(this.max));
    const events = new AbortController();
    const options = { signal: events.signal, capture: true };
    let moved = false;
    const finish = () => {
      events.abort();
      this.stop = undefined;
      this.root.toggleClass('ecn-band-sizing', false);
      if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
    };
    this.stop = () => {
      finish();
      this.setHeight(sizing.height(this.rows));
      this.actions.flush();
    };
    // Electron can release capture as the mouse crosses into either scroll area.
    handle.win.addEventListener('pointerdown', event => {
      if (event.pointerId === id) this.cancel();
    }, options);
    handle.win.addEventListener('pointermove', event => {
      if (event.pointerId !== id) return;
      if (event.pointerType === 'mouse' && !(event.buttons & 1)) return this.cancel();
      if (!moved && Math.abs(event.clientY - down.clientY) < (this.actions.continuous ? 1 : DRAG_PIXELS)) return;
      moved = true;
      this.root.toggleClass('ecn-band-sizing', true);
      this.setHeight(height(event));
    }, options);
    handle.win.addEventListener('pointerup', event => {
      if (event.pointerId !== id) return;
      const rows = 1 + Math.round((height(event) - sizing.height(1)) / sizing.row);
      if (!moved || rows === this.rows) return this.cancel();
      finish();
      this.actions.save(rows);
    }, options);
    const cancel = (event: PointerEvent) => { if (event.pointerId === id) this.cancel(); };
    handle.win.addEventListener('pointercancel', cancel, options);
    handle.addEventListener('lostpointercapture', event => {
      if (event.pointerType !== 'mouse' || !(event.buttons & 1)) cancel(event);
    }, options);
  }
}
