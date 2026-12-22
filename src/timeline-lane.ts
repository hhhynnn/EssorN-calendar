import { clamp } from './time.ts';

export const laneStep = 36;

function ease(value: number) {
  const t = clamp(value, 0, 1);
  return t * t * (3 - 2 * t);
}

// One playhead drives the height, chevron and rows in either direction.
export class TimelineLane {
  private side: HTMLElement;
  private track: HTMLElement;
  private folded: boolean;
  private draw: () => HTMLElement[];
  private progress = 0;
  private frame?: number;
  private lines: HTMLElement[] = [];
  private arrow: SVGElement | null;

  constructor(side: HTMLElement, track: HTMLElement, folded: boolean, draw: () => HTMLElement[]) {
    this.side = side;
    this.track = track;
    this.folded = folded;
    this.draw = draw;
    this.arrow = side.querySelector('svg');
    if (!folded) this.lines = draw();
    side.setAttribute('aria-expanded', String(!folded));
    this.settle();
  }

  setFolded(folded: boolean) {
    if (folded === this.folded) return;
    this.folded = folded;
    this.side.setAttribute('aria-expanded', String(!folded));
    this.track.inert = true;
    if (!folded && !this.lines.length) this.lines = this.draw();
    const win = this.track.win;
    if (this.frame !== undefined) win.cancelAnimationFrame(this.frame);
    if (win.matchMedia('(prefers-reduced-motion: reduce)').matches) return this.settle();

    const from = this.progress, start = win.performance.now();
    const tick = (now: number) => {
      const elapsed = Math.max(0, now - start);
      this.progress = clamp(from + elapsed / (folded ? -240 : 300), 0, 1);
      if (this.progress === (folded ? 0 : 1)) return this.settle();
      this.paint();
      this.frame = win.requestAnimationFrame(tick);
    };
    tick(start);
  }

  finish() {
    if (this.frame === undefined) return;
    this.track.win.cancelAnimationFrame(this.frame);
    this.settle();
  }

  private settle() {
    this.frame = undefined;
    this.progress = this.folded ? 0 : 1;
    this.track.inert = this.folded;
    if (this.folded) {
      this.track.empty();
      this.lines = [];
    }
    this.paint();
  }

  private paint() {
    const p = this.progress, gaps = Math.max(0, this.lines.length - 1);
    this.track.style.height = (50 + gaps * laneStep * ease(p / .86)) + 'px';
    if (this.arrow) this.arrow.style.transform = 'rotate(' + 90 * ease(p) + 'deg)';
    // Cap the total stagger so busy labels take no longer than small ones.
    const stagger = Math.min(.36, gaps * .18);
    const delay = gaps ? stagger / gaps : 0;
    this.lines.forEach((line, index) => {
      const t = ease((p - index * delay) / (1 - stagger));
      line.style.opacity = t === 1 ? '' : String(t);
      line.style.transform = t === 1 ? '' : 'translateY(' + (t - 1) * 10 + 'px)';
    });
  }
}
