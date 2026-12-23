import { allDayOn, type Entry } from './layout.ts';
import { fieldValue, isCancelled, isDone, taskTags, withoutTaskTags } from './markdown.ts';
import type { Task, TaskEdit } from './markdown.ts';
import { daysBetween } from './recurrence.ts';
import { DAY_MINUTES, parseStamp, plusDays, writeStamp } from './time.ts';
import type { DateKey, Stamp, Range } from './time.ts';

export const todoGroups = ['overdue', 'today', 'later', 'undated'] as const;
export type TodoGroup = typeof todoGroups[number];

export interface Todo {
  entry: Entry;
  date?: DateKey;
  minute?: number | null;
}

export function groupTodos(entries: Iterable<Entry>, today: DateKey) {
  const groups: Record<TodoGroup, Todo[]> = { overdue: [], today: [], later: [], undated: [] };
  for (const entry of entries) {
    const { task } = entry;
    if (isDone(task.status) || isCancelled(task)) continue;
    // The parser already falls back from a due date to a scheduled date.
    const stamp = todoStamp(task);
    const date = stamp?.date;
    const minute = task.start?.date === date ? task.start?.minute ?? stamp?.minute : stamp?.minute;
    // Keep the real deadline for sorting, display and editing even while the task is active.
    const group = !date ? 'undated' : date < today ? 'overdue' :
      date === today || (task.start && task.start.date <= today && allDayOn(entry, today)) ? 'today' : 'later';
    groups[group].push({ entry, date, minute });
  }
  for (const key of todoGroups) {
    groups[key].sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '') ||
      (a.minute ?? DAY_MINUTES + 1) - (b.minute ?? DAY_MINUTES + 1) ||
      a.entry.path.localeCompare(b.entry.path) || a.entry.task.line - b.entry.task.line);
  }
  return groups;
}

export function todoDateField(task: Task) {
  return task.endField ?? (task.start ? 'start' : 'due');
}

export function todoText(task: Task, firstLine: string): string {
  return [firstLine, ...task.continuation ?? []].join('\n');
}

export function splitTodoText(text: string) {
  const [title, ...continuation] = text.trim().split(/\r?\n/);
  return { title: title.trimEnd(), continuation };
}

export interface TodoSchedule { start: Stamp | null; end: Stamp | null }
export type TodoDate = DateKey | null | TodoSchedule;

export function sameSchedule(a: TodoSchedule, b: TodoSchedule) {
  return a.start?.date === b.start?.date && a.start?.minute === b.start?.minute &&
    a.end?.date === b.end?.date && a.end?.minute === b.end?.minute;
}

export function endsAtMidnight({ start, end }: TodoSchedule) {
  return end?.minute === 0 && start?.minute != null && start.minute > 0 && end.date === plusDays(start.date, 1);
}

export function todoStamp(task: TodoSchedule) {
  return endsAtMidnight(task) ? task.start : task.end ?? task.start;
}

// Date-only deadlines include the last day. A timed end at 00:00 excludes it.
export function todoSpan({ start, end }: TodoSchedule) {
  if (!start || !end || start.date >= end.date) return;
  const last = end.minute === 0 ? plusDays(end.date, -1) : end.date;
  if (last <= start.date) return;
  return { first: start.date, last, days: daysBetween(start.date, last) + 1 };
}

export function todoSchedule(value: TodoDate): TodoSchedule {
  if (value && typeof value === 'object') return value;
  return { start: null, end: value ? { date: value, minute: null } : null };
}

export function dateSpan(from: DateKey, to: DateKey): TodoSchedule {
  const [first, last] = [from, to].sort();
  return { start: first === last ? null : { date: first, minute: null }, end: { date: last, minute: null } };
}

export function timedSchedule(date: DateKey, { start, end }: Range): TodoSchedule {
  return { start: { date, minute: start }, end: end === DAY_MINUTES
    ? { date: plusDays(date, 1), minute: 0 } : { date, minute: end } };
}

// Title-only edits preserve every stamp. A picker choice replaces the represented interval.
export function editTodo(task: Task, description: string | undefined, date: TodoDate): TaskEdit {
  const text = description === undefined ? undefined : splitTodoText(description);
  const edit: TaskEdit = {
    title: task.title, status: task.status, editorDescription: text?.title, titleOnly: true,
    continuation: text?.continuation,
    start: parseStamp(fieldValue(task, 'start')), end: parseStamp(fieldValue(task, 'due')),
  };
  const tag = text && taskTags(text.title)[0];
  if (tag) {
    edit.editorDescription = withoutTaskTags(text.title);
    edit.title = withoutTaskTags(task.title) + ' #' + tag;
    edit.replaceTagSuffixes = true;
  }
  if (date && typeof date === 'object') {
    edit.start = date.start;
    edit.end = date.end;
    if (task.endField === 'scheduled') {
      // Scheduled-only tasks can use their existing field as the timed end.
      edit.extra = { scheduled: edit.end && writeStamp(edit.end) };
      if (edit.end?.minute != null) edit.end = null;
    } else if (!edit.start && edit.end && fieldValue(task, 'scheduled')) edit.start = edit.end;
    return edit;
  }
  const current = todoStamp(task);
  if ((current?.date ?? null) === date) return edit;
  const next = date ? { date, minute: current?.minute ?? null } : null;
  switch (todoDateField(task)) {
    case 'start': edit.start = next; break;
    case 'scheduled': edit.extra = { scheduled: next && writeStamp(next) }; break;
    case 'due': edit.end = next; break;
  }
  return edit;
}
