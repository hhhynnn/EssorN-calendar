import { Transaction, type EditorState, type Text, type TransactionSpec } from '@codemirror/state';
import { afterTask, contentIndent, editTaskFields, isDone, parentTitleMarker, parseTaskWindow, type Task } from './markdown.ts';
import { childProgress, writeTreeChanges } from './subtasks.ts';
import { documentLink, documentPath } from './task-documents.ts';
import { setSlot } from './slots.ts';
import { clock, dateKey, parseStamp, writeStamp, type Range, type Stamp } from './time.ts';
import { editTodo, endsAtMidnight, type TodoSchedule } from './todos.ts';

// Offsets are relative to one Markdown line. Never include the checkbox, tags,
// a field's free-text suffix, or the two spaces that introduce a description.
export interface NotePart {
  from: number;
  to: number;
  kind: 'time' | 'date' | 'completion' | 'document' | 'children' | 'slot' | 'parentTitle';
  label: string;
  detail: string;
}

const shortDate = (date: string, year: boolean) => date.slice(year ? 0 : 5).replaceAll('-', '/');

function interval(start: Stamp, end: Stamp | undefined) {
  const midnight = end && endsAtMidnight({ start, end });
  const timed = start.minute != null && end?.minute != null && (start.date === end.date || midnight);
  const year = start.date.slice(0, 4) !== (end ?? start).date.slice(0, 4);
  const format = (stamp: Stamp) => shortDate(stamp.date, year) + (stamp.minute == null ? '' : ' ' + clock(stamp.minute));
  const label = timed ? clock(start.minute!) + '–' + clock(midnight ? 1440 : end.minute!) :
    !end || format(start) === format(end) ? format(start) : format(start) + '–' + format(end);
  const detail = writeStamp(start) + (end && writeStamp(end) !== writeStamp(start) ? ' – ' + writeStamp(end) : '');
  return { label, detail, kind: timed || start.minute != null ? 'time' as const : 'date' as const };
}

export function noteParts(task: Task): NotePart[] {
  const { raw, tail, tokens } = task;
  const parts: NotePart[] = [];
  let cursor = task.prefix.length + task.status.length + task.gap.length + task.title.length;
  const fields = tokens.map(token => {
    const from = raw.indexOf(token.raw, cursor);
    cursor = from + token.raw.length;
    return { from, to: cursor - token.suffix.length, field: token.field, stamp: parseStamp(token.value) };
  });
  for (let i = 0; i < fields.length; i++) {
    const { from, to, field, stamp } = fields[i];
    if (!stamp || from < 0) continue;
    if (field === 'completion' && isDone(task.status)) {
      parts.push({ from, to, kind: 'completion', label: '', detail: writeStamp(stamp) });
      continue;
    }
    if (field !== 'start' && field !== 'due' && field !== 'scheduled') continue;
    const next = fields[i + 1];
    const pair = next?.stamp && next.field === task.endField &&
      (field === 'start' || (field === 'scheduled' && !fields.some(f => f.field === 'start'))) &&
      /^\s+$/.test(raw.slice(to, next.from));
    parts.push({ from, to: pair ? next.to : to, ...interval(stamp, pair ? next.stamp! : undefined) });
    if (pair) i++;
  }
  const base = raw.length - tail.length;
  for (const match of tail.matchAll(documentLink)) {
    const from = base + match.index;
    const path = documentPath(match);
    const alias = match[0].match(/\[\[[^|\]]+\|([^\]]+)\]\]/)?.[1];
    const label = alias || path.split('/').at(-1)!.replace(/\.md$/i, '');
    parts.push({ from, to: from + match[0].length, kind: 'document', label, detail: path });
  }
  const inherited = tail.indexOf(parentTitleMarker);
  if (inherited >= 0) {
    const from = base + inherited;
    parts.push({ from, to: from + parentTitleMarker.length, kind: 'parentTitle', label: '', detail: '' });
  }
  for (const m of tail.matchAll(/%%ecn-tree%%|%%ecn-slot (\d{4}-\d\d-\d\d) (\d\d:\d\d)-(\d\d:\d\d)(?: done| open)?%%/g)) {
    const from = base + m.index;
    if (parts.some(part => part.from <= from && from < part.to)) continue;
    const to = from + m[0].length;
    if (m[1]) {
      parts.push({ from, to, kind: 'slot', label: shortDate(m[1], false) + ' ' + m[2] + '–' + m[3], detail: m[1] });
    } else {
      const { done, total } = childProgress(task);
      parts.push({ from, to, kind: 'children', label: task.children?.length ? done + '/' + total : '', detail: '' });
    }
  }
  if (raw.includes('`')) {
    for (const code of raw.matchAll(/(`+).*?\1/g)) {
      if (parts.some(part => part.from < code.index + code[0].length && code.index < part.to)) return [];
    }
  }
  return parts.sort((a, b) => a.from - b.from);
}

export function lastTaskLine(task: Task) {
  while (task.children?.length) task = task.children.at(-1)!;
  return afterTask(task) - 1;
}

const trailingTags = /(?:\s+#[\p{L}\p{N}_/-]+)+$/u;
export function titleBounds(task: Task) {
  const from = task.prefix.length + task.status.length + task.gap.length;
  return { from, to: from + task.title.replace(trailingTags, '').length };
}

export const noteMetadata = /\[.\][ \t]+.*(?:🛫|📅|⏳|✅|%%ecn-|\[(?:start|due|scheduled|completion)::)/u;

// A Text is immutable. Cache the visible portion only until that revision
// changes. Clicking a widget requests the full snapshot for duplicate checks.
const parsed = new WeakMap<Text, { first: number; last: number; tasks: Map<number, Task> }>();
export function noteTasks(doc: Text, first = 0, last = doc.lines - 1) {
  const cached = parsed.get(doc);
  if (cached && first >= cached.first && last <= cached.last) return cached.tasks;
  const tasks = new Map(parseTaskWindow(doc.toString(), first, last).map(task => [task.line, task]));
  parsed.set(doc, {first, last, tasks});
  return tasks;
}

// An indented description can start above the viewport. Include its checkbox
// in the parse window without treating an isolated // in ordinary text as a task.
export function descriptionStart(doc: Text, index: number) {
  while (index > 0) {
    const text = doc.line(index + 1).text;
    if (!/^[\t >]/.test(text) || /^[\t >]*(?:[-+*]|\d+[.)])[\t ]+\[.\][\t ]+/.test(text)) break;
    index--;
  }
  return index;
}

export function insertDescription(state: EditorState): TransactionSpec | undefined {
  const { doc, selection } = state;
  if (state.readOnly || selection.ranges.length !== 1 || !selection.main.empty) return;
  const head = selection.main.head;
  const line = doc.lineAt(head);
  const index = line.number - 1;
  const first = descriptionStart(doc, index);
  const task = noteTasks(doc, first, index).get(first);
  if (!task || index >= afterTask(task)) return;
  // Always keep the task's dates, links and tree marker on the checkbox line.
  const current = task.continuationSource?.lines[index - first - 1];
  const indent = current?.marker === undefined ? contentIndent(task.raw) : line.text.slice(0, current.marker);
  let from = line.to;
  if (current) {
    const prefixEnd = current.marker === undefined ? indent.length :
      current.marker + 2 + Number(line.text[current.marker + 2] === ' ');
    from = Math.max(line.from + prefixEnd, head);
  }
  // Leave an existing hard break on the new line so the rest of the description stays attached.
  if (line.text.endsWith('  ')) from = Math.min(from, line.to - 2);
  const insert = '  \n' + indent + '// ';
  return { changes: { from, insert }, selection: { anchor: from + insert.length },
    userEvent: 'input.essorn.description', scrollIntoView: true };
}

// Let Obsidian decide whether Enter continues the list. Only relocate a
// confirmed checkbox continuation when it would split metadata or a subtree.
export function continueNoteTask(tr: Transaction): TransactionSpec {
  const { doc, selection, readOnly } = tr.startState;
  if (readOnly || !tr.docChanged || !tr.isUserEvent('input.type') || tr.isUserEvent('input.type.compose') ||
      tr.annotation(Transaction.remote) || tr.annotation(Transaction.addToHistory) === false || tr.effects.length ||
      selection.ranges.length !== 1 || !selection.main.empty || tr.newDoc.lines !== doc.lines + 1) return tr;
  const line = doc.lineAt(selection.main.head);
  const index = line.number - 1;
  // A label selected in the note leaves the caret before the trailing tags,
  // even if this task has no time chip yet.
  if (!line.text.includes('#') && !noteMetadata.test(line.text)) return tr;
  const task = noteTasks(doc, index, index).get(index);
  if (!task) return tr;
  const offset = selection.main.head - line.from;
  const bounds = titleBounds(task);
  const parts = noteParts(task);
  if ((!parts.length && !trailingTags.test(task.title)) || parts.some(part => offset > part.from && offset < part.to)) return tr;
  if (offset < bounds.to || bounds.to === bounds.from ||
      (offset < line.length && !/\s/.test(line.text[offset - 1]) && !/\s/.test(line.text[offset]))) return tr;
  const last = lastTaskLine(task);
  if (last === index && offset === line.length) return tr;
  if (offset < line.length && task.tokens.some(token => token.suffix.replace(trailingTags, '').trim())) return tr;
  const next = tr.newDoc.line(line.number + 1);
  const head = tr.newSelection.main.head;
  const prefix = next.text.slice(0, head - next.from);
  if (head < next.from || head > next.to || !tr.newSelection.main.empty ||
      !/^[\t >]*(?:[-+*]|\d+[.)])[\t ]+\[ \][\t ]+$/.test(prefix) ||
      tr.newDoc.line(line.number).text.trimEnd() !== line.text.slice(0, offset).trimEnd() ||
      next.text.slice(prefix.length).trimStart() !== line.text.slice(offset).trimStart()) return tr;
  let local = true;
  tr.changes.iterChangedRanges((from, to) => { if (from < line.from || to > line.to) local = false; });
  if (!local) return tr;
  const at = doc.line(last + 1).to;
  const insert = '\n' + (last > index ? task.prefix + ' ' + task.gap : prefix);
  return { changes: { from: at, insert }, selection: { anchor: at + insert.length },
    userEvent: tr.annotation(Transaction.userEvent), scrollIntoView: tr.scrollIntoView };
}

// Edit the in-memory buffer so an unsaved title and the native undo history survive.
export type NoteSchedule = TodoSchedule | { slot: string; range: Range };
export function scheduleChange(text: string, task: Task, schedule: NoteSchedule, prefix?: string, now = new Date(),
  moved?: (offset: number) => void) {
  const date = dateKey(now);
  const replacement = 'slot' in schedule ? setSlot(task, schedule.slot, schedule.range) :
    editTaskFields(task, editTodo(task, undefined, schedule), date, prefix);
  if (replacement === task.raw) return;
  const updated = writeTreeChanges(text, [{task, replacement}], {date, minute: now.getHours() * 60 + now.getMinutes()}, undefined, prefix, moved);
  let from = 0, to = text.length, end = updated.length;
  while (from < to && from < end && text[from] === updated[from]) from++;
  while (to > from && end > from && text[to - 1] === updated[end - 1]) { to--; end--; }
  return { from, to, insert: updated.slice(from, end) };
}
