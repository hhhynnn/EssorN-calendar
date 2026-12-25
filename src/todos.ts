import { allDayOn, type Entry } from './layout.ts';
import { fieldValue, isCancelled, isDone, taskTags, withoutTaskTags } from './markdown.ts';
import type { Task, TaskEdit } from './markdown.ts';
import type { Completion } from './month-layout.ts';
import { daysBetween } from './recurrence.ts';
import { calendarDate, dateKey, DAY_MINUTES, parseStamp, plusDays, stampAt, writeStamp } from './time.ts';
import type { DateKey, Stamp, Range } from './time.ts';

export const todoGroups = ['overdue', 'today', 'later', 'undated'] as const;
export type TodoGroup = typeof todoGroups[number] | 'done';

export interface Todo {
  entry: Entry;
  date?: DateKey;
  minute?: number | null;
  completed?: Stamp | null;
}

export const completionPresets = ['all', 1, 2, 3, 7, 30] as const;
export type CompletionPreset = typeof completionPresets[number];
export interface CompletionFilter {
  mode: CompletionPreset | 'days' | 'limit';
  days: number;
  limit: number;
}

export function normalizeCompletionFilter(saved?: Partial<CompletionFilter> | null): CompletionFilter {
  const value = (n: unknown, fallback: number) =>
    typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : fallback;
  const mode = saved?.mode;
  return {
    mode: mode === 'days' || mode === 'limit' ? mode : completionPresets.find(p => p === mode) ?? 'all',
    days: value(saved?.days, 14), limit: value(saved?.limit, 20),
  };
}

function todoItem(entry: Entry): Todo {
  const { task } = entry;
  const stamp = todoStamp(task);
  const date = stamp?.date;
  const minute = task.start?.date === date ? task.start?.minute ?? stamp?.minute : stamp?.minute;
  return { entry, date, minute };
}

export function groupTodos(entries: Iterable<Entry>, today: DateKey) {
  const groups: Record<typeof todoGroups[number], Todo[]> = { overdue: [], today: [], later: [], undated: [] };
  for (const entry of entries) {
    const { task } = entry;
    if (isDone(task.status) || isCancelled(task)) continue;
    // The parser already falls back from a due date to a scheduled date.
    const item = todoItem(entry);
    const { date } = item;
    // Keep the real deadline for sorting, display and editing even while the task is active.
    const group = !date ? 'undated' : date < today ? 'overdue' :
      date === today || (task.start && task.start.date <= today && allDayOn(entry, today)) ? 'today' : 'later';
    groups[group].push(item);
  }
  for (const key of todoGroups) {
    groups[key].sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '') ||
      (a.minute ?? DAY_MINUTES + 1) - (b.minute ?? DAY_MINUTES + 1) ||
      a.entry.path.localeCompare(b.entry.path) || a.entry.task.line - b.entry.task.line);
  }
  return groups;
}

// Keep the completion stamp separate from the editable schedule. A date-only
// marker has no clock time unless the local vault observed that check.
function completionTime(task: Task, observed?: number) {
  const stamp = parseStamp(fieldValue(task, 'completion'));
  if (observed && stamp?.minute == null) {
    const date = new Date(observed);
    if (!stamp || dateKey(date) === stamp.date) {
      return { time: observed, stamp: { date: dateKey(date), minute: date.getHours() * 60 + date.getMinutes() } };
    }
  }
  if (!stamp) return { time: -Infinity, stamp: null };
  const day = calendarDate(stamp.date);
  day.setHours(0, stamp.minute ?? 0, 0, 0);
  return { time: day.getTime(), stamp };
}

// Count local calendar dates, including today, across daylight-saving changes.
export function completionStart(today: DateKey, days: number) {
  const start = calendarDate(today);
  start.setDate(start.getDate() + 1 - days);
  const time = start.setHours(0, 0, 0, 0);
  return Number.isNaN(time) ? -8640000000000000 : time;
}

export function sidebarTodos(entries: Iterable<Entry>, today: DateKey, filter: Completion,
  observed?: (task: Task) => number | undefined, range = normalizeCompletionFilter()) {
  const pending: Entry[] = [];
  const finished: Entry[] = [];
  const counts = { all: 0, pending: 0, done: 0 };
  for (const entry of entries) {
    const { task } = entry;
    if (task.parentLine !== undefined || isCancelled(task)) continue;
    if (isDone(task.status)) {
      finished.push(entry);
    } else {
      counts.pending++;
      if (filter !== 'done') pending.push(entry);
    }
  }
  // The default incomplete view only needs the total, not every completion timestamp.
  let sorted: (ReturnType<typeof completionTime> & { entry: Entry })[] | undefined;
  const ordered = () => sorted ??= finished
    .map(entry => ({ entry, ...completionTime(entry.task, observed?.(entry.task)) }))
    .sort((a, b) => b.time - a.time || a.entry.path.localeCompare(b.entry.path) ||
      a.entry.task.line - b.entry.task.line);
  // Reuse the sorted rows for menu totals and live previews while scrolling a number.
  const since = (days: number) => {
    const completed = ordered();
    const start = completionStart(today, days);
    let lo = 0, hi = completed.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (completed[mid].time >= start) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  let futureCount: number | undefined;
  const future = () => futureCount ??= since(0);
  const count = ({mode, days, limit}: CompletionFilter) => {
    if (mode === 'all') return finished.length;
    if (mode === 'limit') return Math.min(limit, finished.length);
    return since(mode === 'days' ? days : mode) - future();
  };
  counts.done = count(range);
  counts.all = counts.pending + counts.done;
  const offset = range.mode === 'all' || range.mode === 'limit' ? 0 : future();
  const done = filter === 'pending' ? [] : ordered().slice(offset, offset + counts.done)
    .map(({entry,stamp}) => ({ ...todoItem(entry), completed: stamp }));
  return { counts, groups: { ...groupTodos(pending, today), done }, count };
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
  return { start: { date, minute: start }, end: stampAt(date, end) };
}

// An exclusive midnight end belongs to the previous day. New calendar tasks
// still need both date fields, even when the entire range fits in one day.
export function withoutTaskTime(schedule: TodoSchedule): TodoSchedule {
  const first = schedule.start?.date ?? schedule.end?.date;
  if (!first || (schedule.start?.minute == null && schedule.end?.minute == null)) return schedule;
  return {
    start: schedule.start && { date: first, minute: null },
    end: { date: todoSpan(schedule)?.last ?? first, minute: null },
  };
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
