import type { Entry } from './layout.ts';
import { fieldValue, isCancelled, isDone, taskTags, withoutTaskTags } from './markdown.ts';
import type { Task, TaskEdit } from './markdown.ts';
import { DAY_MINUTES, parseStamp, writeStamp } from './time.ts';
import type { DateKey } from './time.ts';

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
    const stamp = task.end ?? task.start;
    const date = stamp?.date;
    const minute = task.start?.date === date ? task.start?.minute ?? stamp?.minute : stamp?.minute;
    const group = !date ? 'undated' : date < today ? 'overdue' : date === today ? 'today' : 'later';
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

// Only change the date represented in the list. Keep times and other fields intact.
export function editTodo(task: Task, description: string | undefined, date: DateKey | null): TaskEdit {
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
  const current = task.end ?? task.start;
  if ((current?.date ?? null) === date) return edit;
  const next = date ? { date, minute: current?.minute ?? null } : null;
  switch (todoDateField(task)) {
    case 'start': edit.start = next; break;
    case 'scheduled': edit.extra = { scheduled: next && writeStamp(next) }; break;
    case 'due': edit.end = next; break;
  }
  return edit;
}
