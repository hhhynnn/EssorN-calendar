import { setIcon } from 'obsidian';
import { scheduleId } from './arrange-tasks.ts';
import { t } from './labels.ts';
import type { Entry } from './layout.ts';
import type { DaySpan, WeekColumns } from './parallel-layout.ts';
import { daysBetween } from './recurrence.ts';
import { motionEnabled } from './schedule-motion.ts';
import { clamp, clock, type DateKey } from './time.ts';
import { planSpanResize, type SpanEdge, type SpanResize } from './span-resize.ts';

const md = (day: DateKey) => Number(day.slice(5, 7)) + '/' + Number(day.slice(8));

// The existing bar stays in its lane as the dashed outline. A non-interactive
// copy keeps the original palette, completion state and child progress ring.
export class WeekResizePreview {
  private copy: HTMLElement;
  private conflict?: HTMLElement;
  private warning?: HTMLElement;
  private marked: HTMLElement[] = [];
  private previous?: string;

  constructor(readonly span: DaySpan, readonly edge: SpanEdge, private source: HTMLElement,
    private root: HTMLElement, private bands: HTMLElement, private title: (entry: Entry) => string) {
    this.copy = source.cloneNode(true) as HTMLElement;
    this.copy.removeAttribute('aria-labelledby');
    this.copy.removeAttribute('data-schedule-id');
    this.copy.removeAttribute('data-ecn-hover-task');
    this.copy.setAttribute('aria-hidden','true');
    this.copy.inert = true;
    this.copy.removeAttribute('hidden');
    this.copy.style.removeProperty('--ecn-slot-title');
    for (const el of this.copy.querySelectorAll('[id], .ea-revert, .ecn-slot-mark')) el.remove();
    this.copy.addClass('ep-resize-copy');
    this.copy.dataset.side = edge;
  }

  // Scrolling the week rebuilds the strip underneath the captured pointer.
  attach(el: HTMLElement) {
    this.source = el;
    this.previous = undefined;
  }

  show(first: DateKey, columns: WeekColumns, date: DateKey) {
    const key = first + ':' + date;
    if (key === this.previous && this.copy.isConnected) return;
    this.previous = key;
    const next = planSpanResize(this.span, this.edge, date);
    const x = (day: DateKey, end = false) =>
      clamp(columns.left(daysBetween(first,day) + Number(end)), 0, columns.available);
    const left = x(next.first), right = x(next.last,true);
    const copy = this.copy;
    if (!copy.isConnected) this.bands.appendChild(copy);
    this.source.addClass('ep-resize-source');
    copy.style.top = this.source.style.top;
    copy.style.left = left + 5 + 'px';
    copy.style.width = Math.max(0,right-left-10) + 'px';
    copy.hidden = right-left < 12;
    copy.toggleClass('ep-in', next.first < first);
    copy.toggleClass('ep-out', daysBetween(first, next.last) >= columns.count);
    copy.toggleClass('ep-short', right-left-10 < 165);
    copy.toggleClass('is-conflict', !!next.hits.length);
    const days = daysBetween(next.first,next.last)+1;
    if (!copy.querySelector('.ecn-child-progress')) {
      const length = copy.querySelector<HTMLElement>('.ep-length') ?? copy.createSpan({cls:'ep-length'});
      copy.querySelector('.ep-after')?.before(length);
      length.hidden = days === 1;
      length.setText(t(days + ' days',days + ' 天'));
    }
    this.clearConflict();
    if (next.overflow) {
      this.drawConflict(next, x(next.overflow.first), x(next.overflow.last, true));
    }
  }

  private drawConflict({hits, first, last}: SpanResize, a: number, b: number) {
    const {path} = this.span.entry;
    if (b-a > 10) {
      const stripe = this.conflict = this.bands.createDiv({cls:'ep-resize-overflow',
        text:t(hits.length + (hits.length === 1 ? ' subtask outside' : ' subtasks outside'), hits.length+' 项子任务超出范围')});
      stripe.style.top = this.copy.style.top;
      stripe.style.left = a+5+'px';
      stripe.style.width = b-a-10+'px';
    }
    const ids = new Set(hits.map(({task,slot}) => scheduleId({path,task}) + (slot?.date ?? '')));
    for (const day of this.root.querySelectorAll<HTMLElement>('.ep-day[data-date]')) {
      const date = day.dataset.date!;
      if (hits.some(hit => hit.first <= date && date <= hit.last && (date < first || date > last))) {
        day.addClass('ep-resize-day');
        this.marked.push(day);
      }
    }
    for (const el of this.root.querySelectorAll<HTMLElement>('.ep-event[data-schedule-id], .ep-bar[data-schedule-id]')) {
      if (el !== this.source && ids.has(el.dataset.scheduleId! + (el.dataset.ecnSlot ?? ''))) {
        el.addClass('ep-resize-hit');
        this.marked.push(el);
      }
    }
    const warning = this.warning = this.root.createDiv({cls:'ep-resize-warning',attr:{role:'status'}});
    setIcon(warning.createSpan(), 'alert-circle');
    const info = warning.createDiv();
    for (const hit of hits.slice(0,2)) {
      const {task, slot, first, last} = hit;
      const date = md(first) + (first === last ? '' : ' – ' + md(last));
      const begin = slot?.start ?? task.start?.minute, end = slot?.end ?? task.end?.minute;
      const time = begin != null && end != null && first === last ? ' ' + clock(begin) + '–' + clock(end || 1440) : '';
      info.createDiv({cls:'ep-conflict-title',text:date+time+' · '+this.title({path,task})});
    }
    const more = hits.length > 2 ? t('+'+(hits.length-2)+' more · ','另有 '+(hits.length-2)+' 项 · ') : '';
    info.createDiv({text:more + t('Release to cancel resizing', '松手取消调整')});
    const root = this.root.getBoundingClientRect(), strip = this.bands.getBoundingClientRect();
    const bar = this.copy.getBoundingClientRect();
    const w = warning.offsetWidth, h = warning.offsetHeight;
    const left = strip.left-root.left+a-w-5, right = strip.left-root.left+b+5;
    const beside = this.edge === 'start' ? left >= 4 : right + w <= root.width-4;
    const x = this.edge === 'start' ? left : right;
    const y = beside ? bar.bottom-root.top-h : bar.bottom-root.top+5;
    warning.style.left = clamp(x,4,Math.max(4,root.width-w-4))+'px';
    warning.style.top = clamp(y,4,Math.max(4,root.height-h-4))+'px';
  }

  private clearConflict() {
    this.warning?.remove();
    this.conflict?.remove();
    this.marked.forEach(el => el.removeClass('ep-resize-hit', 'ep-resize-day'));
    this.marked = [];
  }

  clear(accepted = false) {
    this.clearConflict();
    const { source, copy } = this;
    source.removeClass('ep-resize-source');
    if (copy.isConnected && source.isConnected && !source.hidden) {
      const {left,width} = copy.style;
      if (accepted) {
        // The subsequent layout animation should start at the preview's size.
        source.style.left = left;
        source.style.width = width;
      } else if (motionEnabled(this.root)) {
        source.animate([{left,width},{left:source.style.left,width:source.style.width}],
          {duration:175,easing:'cubic-bezier(.22,.68,.22,1)'});
      }
    }
    copy.remove();
  }
}
