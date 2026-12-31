import { arrange, onDay, type Block, type Entry } from './layout.ts';
import type { Draft, Task } from './markdown.ts';
import { fitCardTimes, setCardLane } from './task-card.ts';
import { clock, type DateKey, type Range } from './time.ts';

interface Move {
  entry: Entry;
  element: HTMLElement;
  draft: Pick<Draft, 'start' | 'end'>;
}

interface Card { element: HTMLElement; block: Block }
interface Resize { card: Card; range: Range; originalTime: string }

interface Day {
  date: DateKey;
  plane: HTMLElement;
  entries: Entry[];
  cards: Map<Task, Card>;
  header?: HTMLElement;
  width?: number;
}

// The dragged cards stay mounted for pointer capture. Only the temporary copies
// participate in the projected layout, including the second half of an overnight task.
export class MovePreview {
  private days: Day[] = [];
  private changed = new Map<HTMLElement, Block>();
  private sources = new Set<HTMLElement>();
  private copies = new Map<Day, Map<Task, HTMLElement>>();
  private guide?: HTMLElement;
  private target?: Day;
  private last?: Move[] | Resize;

  constructor(private hours: Range, private axis: HTMLElement,
    private position: (element: HTMLElement, range: Range) => void) {}

  addDay(date: DateKey, plane: HTMLElement, entries: Entry[], header?: HTMLElement, width?: number) {
    const day: Day = { date, plane, entries, cards: new Map(), header, width };
    this.days.push(day);
    return day.cards;
  }

  get active() { return !!this.last; }

  // A resize stays in the same day. Reflow the real cards, keeping the handle
  // mounted and the original task untouched until the pointer is released.
  resize(date: DateKey, entry: Entry, range: Range) {
    const day = this.days.find(day => day.date === date);
    const card = day?.cards.get(entry.task);
    if (!day || !card) return this.clear();
    const previous = this.last && !Array.isArray(this.last) && this.last.card === card ? this.last : undefined;
    if (this.last && !previous) this.clear();
    if (previous && previous.range.start === range.start && previous.range.end === range.end) return;
    const original = onDay(entry, date);
    if (original && range.start === original.start && range.end === original.end) return this.clear();

    const time = card.element.querySelector('.ecn-card-time');
    this.last = { card, range, originalTime: previous?.originalTime ?? time?.textContent ?? '' };
    this.position(card.element, range);
    if (time) time.textContent = clock(range.start) + '–' + clock(range.end);
    const changed = new Map<HTMLElement, Block>();
    for (const block of arrange(day.entries, date, this.hours, { task: entry.task, range })) {
      this.updateLane(day, block, changed);
    }
    this.restoreLanes(changed);
  }

  private updateLane(day: Day, block: Block, changed: Map<HTMLElement, Block>) {
    const card = day.cards.get(block.task);
    if (!card) return;
    const old = card.block;
    if (old.lane === block.lane && old.lanes === block.lanes && old.span === block.span) return;
    changed.set(card.element, old);
    setCardLane(card.element, block);
  }

  private restoreLanes(changed: Map<HTMLElement, Block>) {
    for (const [card, block] of this.changed) if (!changed.has(card)) setCardLane(card, block);
    this.changed = changed;
  }

  show(date: DateKey, moves: Move[], grabbed: Entry) {
    const target = this.days.find(day => day.date === date);
    if (!target) return this.clear();
    if (this.last && !this.target) this.clear();
    const last = this.last;
    if (this.target === target && Array.isArray(last) && last.length === moves.length && moves.every(({ entry, draft }, i) => {
      const old = last[i];
      return old.entry === entry && old.draft.start.date === draft.start.date && old.draft.start.minute === draft.start.minute
        && old.draft.end.date === draft.end.date && old.draft.end.minute === draft.end.minute;
    })) return;
    this.last = moves;
    const projected = new Map<Task, Move>();
    const originals = new Map<Task, Entry>();
    for (const move of moves) {
      const { task } = move.entry;
      originals.set(task, move.entry);
      const next: Task = { ...task, start: move.draft.start, end: move.draft.end, endField: 'due' };
      projected.set(next, move);
      if (move.entry === grabbed) {
        const segment = onDay({ task: next, path: move.entry.path }, date);
        if (segment) this.showGuide(target, segment);
        else this.hideGuide();
      }
    }
    const changed = new Map<HTMLElement, Block>();
    const copies = new Map<Day, Map<Task, HTMLElement>>();
    const fit: HTMLElement[] = [];
    for (const day of this.days) {
      const additions: Entry[] = [];
      for (const [task, { entry }] of projected) {
        const candidate = { task, path: entry.path };
        if (onDay(candidate, day.date)) additions.push(candidate);
      }
      const entries = day.entries.filter(entry => {
        const source = originals.get(entry.task);
        if (!source || (source.slot && source.slot.date !== day.date)) return true;
        const card = day.cards.get(entry.task);
        if (card) {
          card.element.addClass('is-move-source');
          this.sources.add(card.element);
        }
        return false;
      });
      if (!additions.length && entries.length === day.entries.length) continue;
      for (const block of arrange(entries.concat(additions), day.date, this.hours)) {
        const move = projected.get(block.task);
        if (!move) {
          this.updateLane(day, block, changed);
          continue;
        }
        const segment = onDay(block, day.date)!;
        const task = move.entry.task;
        const copy = this.copies.get(day)?.get(task) ?? this.copy(day.plane, move.element);
        if (!copies.has(day)) copies.set(day, new Map());
        copies.get(day)!.set(task, copy);
        this.position(copy, block);
        setCardLane(copy, block);
        copy.toggleClass('continues-before', segment.continuesBefore || segment.start < block.start);
        copy.toggleClass('continues-after', segment.continuesAfter || segment.end > block.end);
        const time = copy.querySelector('.ecn-card-time');
        if (time) time.textContent = clock(segment.start) + '–' + clock(segment.end);
        fit.push(copy);
      }
    }
    for (const [day, cards] of this.copies) {
      for (const [task, copy] of cards) if (!copies.get(day)?.has(task)) copy.remove();
    }
    this.copies = copies;
    this.restoreLanes(changed);
    fitCardTimes(fit);
  }

  private copy(plane: HTMLElement, source: HTMLElement) {
    const copy = source.cloneNode(false) as HTMLElement;
    copy.removeClass('is-move-source', 'ecn-move-pending', 'is-selected', 'is-current', 'ep-event', 'ea-reflow');
    copy.addClass('ecn-move-copy');
    copy.inert = true;
    copy.setAttribute('aria-hidden', 'true');
    delete copy.dataset.ecnHoverTask;
    delete copy.dataset.scheduleId;
    copy.appendChild(source.querySelector('.ecn-card-copy')!.cloneNode(true));
    plane.appendChild(copy);
    return copy;
  }

  private showGuide(day: Day, range: Range) {
    if (this.target !== day) {
      this.hideGuide();
      this.target = day;
      day.header?.addClass('ep-move-target');
      day.plane.addClass('ecn-move-target');
      day.plane.parentElement?.addClass('ep-move-target');
    }
    const guide = this.guide ??= this.axis.createDiv({ cls: 'ecn-move-guide', attr: { 'aria-hidden': 'true' } });
    this.position(guide, { start: Math.min(range.start, this.hours.end), end: Math.max(range.end, this.hours.start) });
    if (day.width !== undefined) guide.style.width = day.width + 'px';
    guide.dataset.start = clock(range.start);
    guide.dataset.end = clock(range.end);
  }

  private hideGuide() {
    this.guide?.remove();
    this.guide = undefined;
    this.target?.header?.removeClass('ep-move-target');
    this.target?.plane.removeClass('ecn-move-target');
    this.target?.plane.parentElement?.removeClass('ep-move-target');
    this.target = undefined;
  }

  // Keep the new lanes in place until the store refresh replaces this grid.
  settle(write: Promise<unknown>, refreshDeferred?: () => boolean) {
    if (!this.last) return;
    this.hideGuide();
    const last = this.last;
    for (const source of this.sources) source.addClass('ecn-move-pending');
    const finish = (saved: unknown) => {
      if (last === this.last && !(saved && refreshDeferred?.())) this.clear();
    };
    void write.then(finish, () => finish(false));
  }

  clear() {
    this.hideGuide();
    if (this.last && !Array.isArray(this.last)) {
      const { card, originalTime } = this.last;
      this.position(card.element, card.block);
      const time = card.element.querySelector('.ecn-card-time');
      if (time) time.textContent = originalTime;
    }
    for (const [card, block] of this.changed) setCardLane(card, block);
    for (const source of this.sources) source.removeClass('is-move-source', 'ecn-move-pending');
    for (const cards of this.copies.values()) for (const copy of cards.values()) copy.remove();
    this.changed.clear();
    this.sources.clear();
    this.copies.clear();
    this.last = undefined;
  }
}
