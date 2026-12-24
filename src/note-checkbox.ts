import { Transaction, type TransactionSpec } from '@codemirror/state';
import { changeStatus, isDone, nextTaskLine, parseTask, parseTasks, type LineChange } from './markdown.ts';
import { writeTreeChanges } from './subtasks.ts';
import { dateKey } from './time.ts';

// Only expand a direct checkbox change. Loading, pasting and undoing a note
// must not stamp old tasks or advance a recurrence a second time.
export function checkboxTransaction(tr: Transaction, now = new Date()): TransactionSpec | readonly TransactionSpec[] {
  if (!tr.docChanged || tr.startState.readOnly || tr.annotation(Transaction.remote) ||
      tr.annotation(Transaction.addToHistory) === false || tr.isUserEvent('undo') || tr.isUserEvent('redo') ||
      tr.isUserEvent('input.paste') || tr.isUserEvent('input.drop')) return tr;
  const doc = tr.startState.doc;
  if (tr.changes.newLength !== doc.length) return tr;
  const toggles = new Map<number, string>();
  let onlyCheckboxes = true;
  tr.changes.iterChanges((from, to, start, end) => {
    if (!onlyCheckboxes) return;
    const line = doc.lineAt(from);
    if (start !== from || end !== to || to > line.to) { onlyCheckboxes = false; return; }
    const old = parseTask(line.text, line.number - 1);
    const next = tr.newDoc.line(line.number).text;
    const status = old && next[old.prefix.length];
    if (!old || !status || !(old.status === ' ' && isDone(status) || isDone(old.status) && status === ' ') ||
        next !== old.prefix + status + line.text.slice(old.prefix.length + 1)) {
      onlyCheckboxes = false;
      return;
    }
    toggles.set(old.line, status);
  });
  if (!onlyCheckboxes || !toggles.size) return tr;

  const text = doc.toString();
  const stamp = { date: dateKey(now), minute: now.getHours() * 60 + now.getMinutes() };
  const edits: LineChange[] = [];
  // The full parser excludes code fences, frontmatter and comments, and
  // resolves duplicate titles, continuations and marked parent/child lists.
  for (const task of parseTasks(text)) {
    const status = toggles.get(task.line);
    if (!status) continue;
    const replacement = changeStatus(task, status, stamp.date);
    const completed = isDone(status) && parseTask(replacement, task.line);
    edits.push({ task, replacement, successor: completed ? nextTaskLine(completed, stamp) : null });
  }
  if (edits.length !== toggles.size) return tr;
  const result = writeTreeChanges(text, edits, stamp);
  const changed = tr.newDoc.toString();
  if (result === changed) return tr;

  // Fold the extra text into the original edit, preserving CodeMirror's
  // selection mapping, annotations and one-step undo/redo.
  let from = 0, to = changed.length, end = result.length;
  while (from < to && changed[from] === result[from]) from++;
  while (to > from && end > from && changed[to - 1] === result[end - 1]) { to--; end--; }
  return [tr, { sequential: true, changes: { from, to, insert: result.slice(from, end) } }];
}
