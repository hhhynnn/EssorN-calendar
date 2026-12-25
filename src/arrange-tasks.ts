import { type Entry, entryDone } from './layout.ts';
import { afterTask, revertTaskChange, type TaskChange, editTaskFields, findCurrentLine, isCancelled, parseTasks, replaceTaskLines, resizeTask, type Task, type ChildEdit } from './markdown.ts';
import type { DaySlot } from './slots.ts';
import { writeTreeChanges } from './subtasks.ts';
import { plusDays, type DateKey, type Stamp } from './time.ts';
import { dateSpan, editTodo, type TodoSchedule } from './todos.ts';

export type ScheduleEdit = (task: Task, today: DateKey) => string;
export interface ScheduleChange {
  path: string;
  before: Task;
  after: Task;
  block: TaskChange;
  placed: boolean;
  related?: ScheduleChange[];
  beforeSlot?: DaySlot;
  afterSlot?: DaySlot;
  addedChild?: Task;
  order?: { date: DateKey; before?: string[]; after: string[] };
}

export function scheduleId({ path, task }: Entry) {
  return JSON.stringify([path, task.line]);
}

export function taskDates({ start, end }: TodoSchedule) {
  const first = start?.date ?? end?.date;
  if (!first) return;
  const last = end && end.date > first ? end.minute === 0 ? plusDays(end.date, -1) : end.date : first;
  return { first, last };
}

export function excludesChild(task: Task, first: DateKey, last: DateKey) {
  return !!task.children?.some(child => {
    if (isCancelled(child)) return false;
    const dates = taskDates(child);
    return dates && (dates.first < first || dates.last > last);
  });
}

export function parentDates(parent: Task, schedule: TodoSchedule) {
  const bounds = taskDates(schedule)!;
  for (const task of [parent, ...parent.children ?? []]) {
    if (isCancelled(task)) continue;
    const range = taskDates(task);
    if (range && range.first < bounds.first) bounds.first = range.first;
    if (range && range.last > bounds.last) bounds.last = range.last;
  }
  return bounds;
}

export function arrangementPool(source: Iterable<Entry>, include: (entry: Entry) => boolean) {
  const families: { parent: Entry; items: Entry[] }[] = [];
  const loose: Entry[] = [], dated: Entry[] = [];
  let count = 0;
  const visit = (entry: Entry, siblings: Entry[]) => {
    const { task, path } = entry;
    if (entryDone(entry) || isCancelled(task)) return;
    if (task.children?.length) {
      const items: Entry[] = [];
      families.push({ parent: entry, items });
      for (const child of task.children) visit({ path, task: child }, items);
      return;
    }
    if (!include(entry)) return;
    const dates = taskDates(task);
    if (!dates) { siblings.push(entry); count++; }
    else if (dates.first === dates.last && task.start?.minute == null && task.end?.minute == null) dated.push(entry);
  };
  for (const entry of source) if (entry.task.parentLine === undefined) visit(entry, loose);
  return { families: families.filter(group => group.items.length), loose, dated, count };
}

export function scheduleEdit(dates: TodoSchedule): ScheduleEdit {
  return (task, today) => editTaskFields(task, editTodo(task, undefined, dates), today);
}

// Change only the exceeded edge. Long timed bars keep their clock times and
// an end at 00:00 still belongs to the preceding calendar day.
export function extendAllDay(date: DateKey): ScheduleEdit {
  return (task, today) => {
    const old = taskDates(task);
    if (!old || (date >= old.first && date <= old.last)) return task.raw;
    if (date < old.first) return resizeTask(task, 'start', { date, minute: task.start?.minute ?? null }, today);
    if (!task.start) return scheduleEdit(dateSpan(old.first, date))(task, today);
    const minute = task.end?.minute ?? null;
    return resizeTask(task, 'end', { date: minute === 0 ? plusDays(date, 1) : date, minute }, today);
  };
}

// The calendar can promote a nested checklist when its first child gets a
// schedule. Snapshot only the affected Markdown family, including its order.
export interface Allocation { children?: ChildEdit[]; slot?: DaySlot | null }
export function writeSchedule(text: string, entry: Entry, edit: ScheduleEdit, now: Stamp, placed: boolean, prefix?: string, allocation?: Allocation) {
  const tasks = parseTasks(text);
  const byLine = new Map(tasks.map(task => [task.line, task]));
  const before = byLine.get(findCurrentLine(tasks, entry.task))!;
  if ((entry.slot && !allocation) || before.parentLine !== entry.task.parentLine)
    throw new Error('Task hierarchy changed.');
  const parent = byLine.get(before.parentLine ?? before.line)!;
  let offset = 0;
  const replacement = edit(before, now.date);
  let updated = writeTreeChanges(text, [{task:entry.task,replacement}], now, allocation?.children, prefix, n => { offset = n; });
  const line = before.line + offset;
  if (placed && prefix) {
    // The drawer also includes ordinary Markdown tasks outside the calendar prefix.
    const changes = parseTasks(updated).filter(row => (row.line === parent.line + offset || row.line === line)
      && !row.title.startsWith(prefix)).map(task => {
      const start = task.prefix.length + task.status.length + task.gap.length;
      return {task, replacement: task.raw.slice(0, start) + prefix + ' ' + task.raw.slice(start)};
    });
    if (changes.length) updated = replaceTaskLines(updated, changes);
  }
  const after = parseTasks(updated).find(row => row.line === line);
  if (!after || (before.parentLine !== undefined && after.parentLine !== parent.line + offset))
    throw new Error('Task hierarchy changed.');
  const block = familyBlock(byLine, before, text.split('\n'), updated.split('\n'));
  const change: ScheduleChange = {path:entry.path, before, after, block, placed,
    beforeSlot: entry.slot, afterSlot: allocation?.slot ?? undefined,
    addedChild: allocation?.children ? after.children?.at(-1) : undefined };
  return { updated, change };
}

function familyBlock(tasks: Map<number, Task>, task: Task, before: string[], after: string[]): TaskChange {
  let root = task;
  while (root.parentLine !== undefined) root = tasks.get(root.parentLine)!;
  let last = root;
  while (last.children?.length) last = last.children.at(-1)!;
  const end = afterTask(last);
  const block = (lines: string[]) => lines.slice(root.line, end + lines.length - before.length).join('\n').replace(/\r$/, '');
  return { line: root.line, before: block(before), after: block(after) };
}

// Group moves only change timestamps. A family shared by several selected rows
// must be checked and restored once, against a single revision of the note.
export function groupChanges(path: string, text: string, updated: string, lines: number[]) {
  const old = new Map(parseTasks(text).map(t => [t.line, t]));
  const next = new Map(parseTasks(updated).map(t => [t.line, t]));
  const from = text.split('\n'), to = updated.split('\n');
  const changes = new Map<number, ScheduleChange>();
  for (const line of lines) {
    const before = old.get(line)!, after = next.get(line)!;
    const block = familyBlock(old, before, from, to);
    if (block.before !== block.after && !changes.has(block.line))
      changes.set(block.line, {path, before, after, block, placed:false});
  }
  return [...changes.values()];
}

function resolveBlock(tasks: Task[], change: ScheduleChange, redo: boolean) {
  const expected = redo ? change.before : change.after;
  const shift = findCurrentLine(tasks,expected) - expected.line;
  const {block} = change;
  const line = block.line + shift;
  const before = redo ? block.after : block.before;
  const after = redo ? block.before : block.after;
  const end = line + after.split('\n').length;
  // Reject a newly attached parent or additional child even when the original
  // lines themselves still match. Unrelated text outside the tree is preserved.
  if (tasks.some(t => t.line >= line && t.parentLine !== undefined &&
    (t.line < end ? t.parentLine < line : t.parentLine < end && t.parentLine >= line)))
    throw new Error('Task hierarchy changed.');
  return { line, before, after };
}

export function restoreSchedules(text: string, changes: ScheduleChange[], redo: boolean) {
  const tasks = parseTasks(text);
  const blocks = changes.map(change => resolveBlock(tasks, change, redo)).sort((a,b) => b.line - a.line);
  let limit = Infinity;
  for (const block of blocks) {
    if (block.line + block.after.split('\n').length > limit) throw new Error('Overlapping task changes.');
    const result = revertTaskChange(text, block);
    if (result === null) throw new Error('Task hierarchy changed.');
    text = result;
    limit = block.line;
  }
  return text;
}

export function restoreSchedule(text: string, change: ScheduleChange, redo: boolean) {
  return restoreSchedules(text, [change], redo);
}

export class ArrangementHistory {
  private past: ScheduleChange[] = [];
  private future: ScheduleChange[] = [];
  private sequence = 0;
  private ranks = new Map<string, number>();
  private previous = new WeakMap<ScheduleChange, number>();
  get undo() { return this.past.at(-1); }
  get redo() { return this.future.at(-1); }
  rank = (entry: Entry) => this.ranks.get(scheduleId(entry)) ?? 0;

  record(change: ScheduleChange) {
    const id = JSON.stringify([change.path, change.after.line]);
    this.previous.set(change, this.ranks.get(id) ?? 0);
    this.future.length = 0;
    this.push(change);
  }
  private push(change: ScheduleChange) {
    if (change.placed) this.ranks.set(JSON.stringify([change.path, change.after.line]), ++this.sequence);
    this.past.push(change);
    if (this.past.length > 50) this.past.shift();
  }
  step(redo: boolean) {
    if (redo) { if (this.redo) this.push(this.future.pop()!); return; }
    const change = this.past.pop();
    if (!change) return;
    this.future.push(change);
    if (change.placed) this.ranks.set(JSON.stringify([change.path, change.after.line]), this.previous.get(change) ?? 0);
  }
  clearPins() { this.ranks.clear(); this.previous = new WeakMap(); }
}
