import { isolateHistory } from '@codemirror/commands';
import { Transaction, type EditorState, type TransactionSpec } from '@codemirror/state';
import { editorTaskDescription, parseTask, taskTag, type Task } from './markdown.ts';
import { noteTasks, scheduleChange, titleBounds } from './note-agenda.ts';
import { findLabel, type TimelineLabel } from './settings.ts';
import type { TodoSchedule } from './todos.ts';

// Inspect the unmodified line. The editor owns the space until a command is
// chosen, so typing another word or composing text needs no synthetic input.
export function spaceTarget(tr: Transaction, prefix?: string) {
  const { doc, readOnly, selection } = tr.startState;
  const at = selection.main.head;
  if (readOnly || tr.annotation(Transaction.userEvent) !== 'input.type' ||
      tr.annotation(Transaction.remote) || tr.annotation(Transaction.addToHistory) === false ||
      selection.ranges.length !== 1 || !selection.main.empty || !tr.newSelection.main.empty ||
      tr.newSelection.ranges.length !== 1 || tr.newSelection.main.head !== at + 1 ||
      tr.changes.newLength !== doc.length + 1 || tr.newDoc.sliceString(at, at + 1) !== ' ') return;
  let single = true;
  tr.changes.iterChangedRanges((from, to) => { if (from !== at || to !== at) single = false; });
  if (!single) return;
  const line = doc.lineAt(at);
  const offset = at - line.from;
  if (!line.text.includes('[') || !offset || /\s/.test(line.text[offset - 1])) return;
  const index = line.number - 1;
  const task = noteTasks(doc, index, index).get(index);
  if (!task) return;
  const {from, to} = titleBounds(task);
  if (offset !== to && offset !== from + task.title.length && offset !== task.raw.trimEnd().length) return;
  if (!editorTaskDescription(task, prefix, true)) return;
  return { doc, at, task };
}

export type SpaceTarget = NonNullable<ReturnType<typeof spaceTarget>>;

// Only change the configured calendar label. Preserve literal Markdown,
// unrecognised tags, the task prefix, block IDs and all existing whitespace.
export function noteLabels(task: Task, labels: readonly TimelineLabel[], prefix?: string) {
  const body = titleBounds(task).from;
  const start = body + (prefix && task.title.startsWith(prefix) ? prefix.length : 0);
  const result: {label: TimelineLabel; from: number; to: number}[] = [];
  const scan = (text: string, base: number) => {
    const masked = text.replace(/%%.*?%%|(`+).*?\1|\[\[.*?\]\]|\[.*?\]\(.*?\)/g, value => '_'.repeat(value.length));
    for (const match of masked.matchAll(taskTag)) {
      const label = findLabel([match[2]], labels);
      if (label) result.push({label, from: base + match.index + match[1].length, to: base + match.index + match[0].length});
    }
  };
  let cursor = body + task.title.length;
  scan(task.raw.slice(start, cursor), start);
  for (const token of task.tokens) {
    cursor = task.raw.indexOf(token.raw, cursor) + token.raw.length;
    if (token.suffix) scan(token.suffix, cursor - token.suffix.length);
  }
  return result;
}

export function noteLabelChange(task: Task, labels: readonly TimelineLabel[], name: string, prefix?: string) {
  const [current, ...others] = noteLabels(task, labels, prefix);
  const bounds = titleBounds(task);
  if (!current) return { from: bounds.to, to: bounds.to, insert: ' #' + name };
  let {from, to} = current;
  if (current.label.name !== name && !others.some(other => other.label.name === name)) {
    return {from, to, insert: '#' + name};
  }
  if (from > bounds.from && /[ \t]/.test(task.raw[from - 1])) from--;
  else if (/[ \t]/.test(task.raw[to])) to++;
  return {from, to, insert: ''};
}

// Scheduling a nested checklist may promote its parent. Resolve the caret
// against the final indentation and line, not the previous absolute offset.
export function spaceEdit(state: EditorState, index: number, choice: TodoSchedule | string,
  labels: readonly TimelineLabel[], prefix?: string, live = true): TransactionSpec | undefined {
  const {doc} = state;
  const task = noteTasks(doc).get(index);
  if (!task) return;
  let change;
  if (typeof choice === 'string') {
    const {from,to,insert} = noteLabelChange(task, labels, choice, prefix);
    const start = doc.line(index + 1).from;
    change = {from: start + from, to: start + to, insert};
  } else {
    change = scheduleChange(doc.toString(), task, choice, prefix, new Date(), offset => index += offset);
  }
  if (!change) return;
  const changes = state.changes(change);
  const next = changes.apply(doc).line(index + 1);
  const edited = parseTask(next.text, index);
  const anchor = live && edited ? next.from + titleBounds(edited).to : next.to;
  return {changes, selection: {anchor}, annotations: isolateHistory.of('full'), scrollIntoView: true,
    userEvent: typeof choice === 'string' ? 'input.essorn.label' : 'input.essorn.schedule'};
}
