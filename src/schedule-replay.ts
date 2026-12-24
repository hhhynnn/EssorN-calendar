import { scheduleId, taskDates, type ScheduleChange } from './arrange-tasks.ts';
import { onDay, type Entry } from './layout.ts';
import { motionEnabled, startReplayMotion } from './schedule-motion.ts';
import type { TaskStore } from './store.ts';
import type { Range } from './time.ts';

export function replayTarget(change: ScheduleChange, redo: boolean) {
  const task = redo ? change.addedChild ?? change.after : change.before;
  const slot = redo ? change.afterSlot : change.beforeSlot;
  const entry: Entry = { path: change.path, task, slot };
  const dates = taskDates(task);
  const other = taskDates(redo ? change.before : change.after);
  const endMoved = dates && other && dates.first === other.first && dates.last !== other.last;
  // Removing a time block should keep its day visible on a multi-day parent.
  const removed = redo ? change.beforeSlot?.date : change.addedChild?.start?.date ?? change.afterSlot?.date;
  const within = removed && dates && removed >= dates.first && removed <= dates.last;
  const date = change.order?.date ?? slot?.date ?? (within ? removed : endMoved ? dates.last : dates?.first);
  const time = date && onDay(entry, date);
  return {entry, date, range: time || undefined, id: scheduleId(entry)};
}
export type ReplayTarget = ReturnType<typeof replayTarget>;

// Commands only belong to the calendar with keyboard focus. A rerendered button
// can leave focus on the document, in which case Obsidian's active leaf decides.
export function scheduleKey(event: KeyboardEvent, root: HTMLElement, active: boolean, store: TaskStore, run: (redo: boolean) => void) {
  if (event.defaultPrevented || event.isComposing || event.altKey || !(event.metaKey || event.ctrlKey)) return;
  const key = event.key.toLowerCase();
  if (key !== 'z' && key !== 'y') return;
  const node = event.target as HTMLElement;
  const doc = root.doc;
  if (node === doc.body || event.target === doc || event.target === root.win) {
    if (!active) return;
  } else if (!root.contains(node)) return;
  if (node?.isContentEditable || node?.closest?.('input,textarea,select,[role=textbox],.cm-editor,[contenteditable=true]') ||
      doc.querySelector('.modal-container,.menu,.ecn-filter-menu,.ecn-task-menu,.ecn-todo-calendar:popover-open')) return;
  const redo = key === 'y' || event.shiftKey;
  if (!store.scheduling && !(redo ? store.history.redo : store.history.undo)) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (!event.repeat) run(redo);
}

// A background window may stop delivering frames. Navigation must never hold
// the shared write queue while another window is trying to undo a drop.
export function waitForNavigation(el: HTMLElement, duration: number, moving: (elapsed: number) => boolean) {
  const {win, doc} = el;
  if (doc.hidden || !el.isConnected || !motionEnabled(el)) return Promise.resolve();
  return new Promise<void>(done => {
    const start = win.performance.now();
    const finish = () => {
      win.cancelAnimationFrame(frame);
      win.clearTimeout(timer);
      doc.removeEventListener('visibilitychange', finish);
      done();
    };
    const tick = (now: number) => {
      if (el.isConnected && moving(Math.max(0, now - start))) frame = win.requestAnimationFrame(tick);
      else finish();
    };
    let frame = win.requestAnimationFrame(tick);
    const timer = win.setTimeout(finish, duration + 100);
    doc.addEventListener('visibilitychange', finish);
  });
}

export async function slideCalendar(el: HTMLElement, forward: boolean) {
  if (!motionEnabled(el) || el.doc.hidden) return;
  const slide = el.animate([{ translate: (forward ? 42 : -42) + 'px 0', opacity: .65 }, { translate: '0 0', opacity: 1 }],
    { duration: 180, easing: 'ease-out' });
  await waitForNavigation(el, 180, () => slide.playState === 'running');
  slide.cancel();
}

export async function scrollToRange(scroller: HTMLElement, plane: HTMLElement, range: Range, y: (minute: number) => number) {
  const bounds = scroller.getBoundingClientRect();
  const origin = plane.getBoundingClientRect().top;
  const top = origin + y(range.start), bottom = origin + y(range.end);
  if (top >= bounds.top && bottom <= bounds.bottom) return;
  const distance = top - bounds.top - Math.max(10, (bounds.height - (bottom - top)) / 2);
  const start = scroller.scrollTop;
  await waitForNavigation(scroller, 190, elapsed => {
    const t = Math.min(1, elapsed / 190);
    scroller.scrollTop = start + distance * (1 - (1 - t) ** 3);
    return t < 1;
  });
  scroller.scrollTop = start + distance;
}

export async function replayInView(store: TaskStore, redo: boolean, root: HTMLElement,
  reveal: (target: ReplayTarget) => Promise<void>) {
  let finish: (() => void) | undefined;
  let target: ReplayTarget | undefined;
  try {
    await store.replaySchedule(redo, async change => {
      target = replayTarget(change, redo);
      await reveal(target);
      finish = startReplayMotion(root.doc, [target.id, ...(change.related ?? []).map(c => replayTarget(c, redo).id)]);
    });
    if (!target || !root.isConnected) return;
    const card = [...root.querySelectorAll<HTMLElement>('[data-schedule-id],[data-ecn-hover-task]')]
      .find(el => (el.dataset.scheduleId ?? el.dataset.ecnHoverTask) === target!.id &&
        !el.closest('[hidden],[inert]') && !el.matches('.et-name'));
    if (card && !target.range) card.scrollIntoView({block:'nearest',inline:'nearest',behavior:motionEnabled(root) ? 'smooth' : 'instant'});
  } finally {
    finish?.();
  }
}
