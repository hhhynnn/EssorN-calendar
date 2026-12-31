import type { Entry } from './layout.ts';
import { motionEnabled } from './schedule-motion.ts';

// Entries survive a pan, even though their DOM nodes are replaced each frame.
// In list mode the name and date bar move as a single row. In lanes, bars
// can also change their packing order within a label.
type RowKey = Entry | string;
type Move = { animation: Animation; top: number };

function positions(root: HTMLElement, rows: Map<RowKey, HTMLElement>) {
  const bounds = root.getBoundingClientRect();
  const tops = new Map<RowKey, number>();
  for (const [key, node] of rows) {
    const box = node.getBoundingClientRect();
    if (box.height && box.bottom > bounds.top && box.top < bounds.bottom) tops.set(key, box.top);
  }
  return tops;
}

export class TimelineMotion {
  private rows = new Map<RowKey, HTMLElement>();
  private moves = new Map<RowKey, Move>();
  private range?: string;

  track(key: RowKey, node: HTMLElement) {
    this.rows.set(key, node);
  }

  capture(root: HTMLElement, range: string, continuous: boolean) {
    const changed = this.range !== range;
    this.range = range;
    if (!continuous || !motionEnabled(root)) {
      this.reset();
      return;
    }
    // Only crossing a date boundary can change row order. Avoid measuring
    // the whole list on every fractional horizontal scroll.
    const before = changed ? positions(root, this.rows) : undefined;
    this.rows.clear();
    if (!changed && !this.moves.size) return;
    return () => {
      const after = before && positions(root, this.rows);
      for (const [key, move] of this.moves) {
        const node = this.rows.get(key);
        if (!node || (after && after.get(key) !== move.top)) {
          move.animation.cancel();
          this.moves.delete(key);
          continue;
        }
        // Keep the same playhead instead of restarting the easing on every
        // wheel event. Horizontal positions always come from the live axis.
        (move.animation.effect as KeyframeEffect).target = node;
        if (node.classList.contains('et-bar')) {
          node.classList.add('ea-reflow');
          node.parentElement?.addClass('ea-reflowing');
        }
      }
      if (!before || !after) return;
      for (const [key, top] of after) {
        if (this.moves.has(key)) continue;
        const from = before.get(key);
        if (from !== undefined && Math.abs(from - top) < .5) continue;
        const node = this.rows.get(key)!;
        if (node.classList.contains('et-bar')) {
          node.classList.add('ea-reflow');
          node.parentElement?.addClass('ea-reflowing');
        }
        const animation = from === undefined
          ? node.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: 'ease-in' })
          : node.animate([{ translate: '0 ' + (from - top) + 'px' }, { translate: '0 0' }],
            { duration: 250, easing: 'cubic-bezier(.24,.52,.28,1)' });
        // Retargeting a pending animation every frame can postpone its first
        // tick until scrolling stops. Start it on this document's frame.
        const now = root.ownerDocument.timeline.currentTime;
        if (now !== null) animation.startTime = now;
        this.moves.set(key, { animation, top });
        animation.onfinish = () => {
          if (this.moves.get(key)?.animation !== animation) return;
          const current = this.rows.get(key);
          current?.classList.remove('ea-reflow');
          if (!current?.parentElement?.querySelector('.ea-reflow')) current?.parentElement?.removeClass('ea-reflowing');
          this.moves.delete(key);
        };
      }
    };
  }

  reset() {
    for (const [key, move] of this.moves) {
      move.animation.cancel();
      const node = this.rows.get(key);
      node?.classList.remove('ea-reflow');
      node?.parentElement?.removeClass('ea-reflowing');
    }
    this.moves.clear();
    this.rows.clear();
  }
}
