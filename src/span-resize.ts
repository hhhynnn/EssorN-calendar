import { scheduleEdit, taskDates, type ScheduleEdit } from './arrange-tasks.ts';
import { activeSlots } from './layout.ts';
import { isCancelled, resizeTask, type Task } from './markdown.ts';
import { resizeMonthSpan } from './month-layout.ts';
import type { DaySpan } from './parallel-layout.ts';
import type { DaySlot } from './slots.ts';
import { plusDays, type DateKey } from './time.ts';
import { dateSpan } from './todos.ts';

export type SpanEdge = 'start' | 'end';
export interface Conflict {
  first: DateKey;
  last: DateKey;
  task: Task;
  slot?: DaySlot;
}

// Inspect the Markdown family, not the filtered cards currently in the viewport.
function conflicts(task: Task, first: DateKey, last: DateKey) {
  const hits: Conflict[] = [];
  for (const child of task.children ?? []) {
    if (isCancelled(child)) continue;
    const span = taskDates(child);
    if (span && (span.first < first || span.last > last)) hits.push({ ...span, task: child });
  }
  for (const slot of activeSlots({ task, path: '' })) {
    if (slot.date < first || slot.date > last) hits.push({ first: slot.date, last: slot.date, task, slot });
  }
  return hits;
}

export function planSpanResize(span: DaySpan, edge: SpanEdge, date: DateKey) {
  const next = resizeMonthSpan(span, edge, date);
  const hits = conflicts(span.entry.task, next.first, next.last);
  hits.sort((a,b) => edge === 'start' ? a.first.localeCompare(b.first) : b.last.localeCompare(a.last));
  // Only mark the part that must be restored to cover the excluded children.
  const limit = hits[0];
  const overflow = !limit ? undefined : limit.first < next.first
    ? { first: limit.first, last: plusDays(next.first, -1) }
    : { first: plusDays(next.last, 1), last: limit.last };
  return { ...next, hits, overflow, edge, changed: span.first !== next.first || span.last !== next.last };
}
export type SpanResize = ReturnType<typeof planSpanResize>;

export function spanResizeEdit(next: SpanResize, message: string): ScheduleEdit {
  return (task, today) => {
    // The note may have acquired another child between pressing and releasing.
    if (next.hits.length || conflicts(task, next.first, next.last).length) throw new Error(message);
    if (!next.changed) return task.raw;
    if (next.edge === 'end' && !task.start) return scheduleEdit(dateSpan(next.first, next.last))(task, today);
    return resizeTask(task, next.edge, next.stamp, today);
  };
}
