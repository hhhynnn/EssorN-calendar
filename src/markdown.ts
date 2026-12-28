import { documentLink, removeDocuments } from './task-documents.ts';
import { shiftSlots, syncSlots } from './slots.ts';
import { compareStamp, parseStamp, plusDays, writeStamp } from './time.ts';
import { daysBetween, nextRepetition } from './recurrence.ts';
import type { DateKey, Stamp } from './time.ts';

const fields = {
  created: '➕', start: '🛫', scheduled: '⏳', due: '📅', completion: '✅', cancelled: '❌',
  repeat: '🔁', highest: '🔺', high: '⏫', medium: '🔼', low: '🔽', lowest: '⏬',
  id: '🆔', dependsOn: '⛔', onCompletion: '🏁',
} as const;
type Field = keyof typeof fields;
type Style = 'emoji' | 'dataview';
const completionFields: Partial<Record<Field, string>> = { completion: 'completion', cancelled: 'cancelled' };
const markerToField = new Map<string, Field>(Object.entries(fields).map(([key, value]) => [value, key as Field]));
const dateValue = /^(\d{4}-\d\d-\d\d(?:[ T]\d\d:\d\d)?)(?=\s|$)/;
const dateFields = new Set<Field>(['created', 'start', 'scheduled', 'due', 'completion', 'cancelled']);
const linePrefix = /^([\t >]*(?:[-+*]|\d+[.)])[\t ]+\[)([^\]\r\n])(\][\t ]+)(.*)$/u;
export const taskTag = /(^|\s)#([\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*)(?=\s|$)/gu;
const taskComment = /%%(?:[^%\r\n]|%(?!%))*%%/gu;
const taskCommentParts = new RegExp(`(${taskComment.source})`, 'u');
const taskTail = new RegExp(String.raw`(?:[\t ]+(?:\^[\w-]+|${documentLink.source}|${taskComment.source}))+[\t ]*$`, 'u');
const inlinePriority = /\[priority::[^\]]+\]/gi;
export const visibleAnnotationFields: ReadonlySet<Field> = new Set(['id', 'dependsOn', 'onCompletion']);

interface Token { field: Field; value: string; raw: string; suffix: string }
interface ContinuationLine { raw: string; marker?: number }
export interface Task {
  line: number;
  raw: string;
  continuation?: string[];
  continuationSource?: { hardBreak: boolean; lines: ContinuationLine[] };
  prefix: string;
  gap: string;
  status: string;
  title: string;
  style: Style;
  start: Stamp | null;
  end: Stamp | null;
  endField: 'due' | 'scheduled' | null;
  tokens: Token[];
  tail: string;
  duplicateLines?: number[];
  children?: Task[];
  parentLine?: number;
}
export interface ChildEdit {
  removed?: boolean;
  legacyDate?: DateKey;
  source?: Task;
  inheritedCompletion?: boolean;
  editorDescription?: string;
  title: string;
  status: string;
  start: Stamp | null;
  end: Stamp | null;
}
export type ExtraField = 'created' | 'scheduled' | 'completion' | 'cancelled' | 'repeat';
export interface TaskEdit {
  removedDocuments?: string[];
  children?: ChildEdit[];
  title: string;
  continuation?: string[];
  start: Stamp | null;
  end: Stamp | null;
  status: string;
  replaceTagSuffixes?: boolean;
  editorDescription?: string;
  titleOnly?: boolean;
  extra?: Partial<Record<ExtraField, string | null>>;
}
export interface Draft extends TaskEdit {
  start: Stamp;
  end: Stamp;
}

function isField(name: string): name is Field {
  return Object.hasOwn(fields, name);
}

export function fieldValue(task: Task, field: Field): string {
  return task.tokens.find((token) => token.field === field)?.value ?? '';
}

export function taskTags(input: string | Pick<Task, 'title' | 'tokens'>, hiddenPrefix?: string): string[] {
  const text = typeof input === 'string' ? input : [withoutTaskPrefix(input.title, hiddenPrefix), ...input.tokens.map(({ suffix }) => suffix)].join(' ');
  return [...new Set([...withoutTaskComments(text).matchAll(taskTag)].map((tag) => tag[2]))];
}

export function withoutTaskComments(text: string): string {
  return text.replace(taskComment, ' ');
}

export function taskMetadata(task: Pick<Task, 'raw'>): [string, string][] {
  const properties: [string, string][] = [];
  for (const [, key, value] of task.raw.matchAll(/%%\[([^:\]\r\n]+)::([^\]\r\n]*)\]%%/gu)) {
    const label = key.trim();
    if (label) properties.push([label, value.trim()]);
  }
  return properties;
}

export function withoutTaskTags(title: string): string {
  return removeMatchingTags(title, () => true).trim();
}

export function withoutTaskPrefix(title: string, marker?: string): string {
  return marker && title.startsWith(marker) ? title.slice(marker.length).trimStart() : title;
}

function projectDescription(task: Task, hiddenPrefix?: string, titleOnly = false) {
  const { raw } = task;
  const body = task.prefix.length + task.status.length + task.gap.length;
  const visible = new Uint8Array(raw.length);
  const title = withoutTaskPrefix(task.title, hiddenPrefix);
  const titleStart = raw.indexOf(task.title, body);
  const textStart = titleStart + task.title.length - title.length;
  visible.fill(1, textStart, textStart + title.length);
  let cursor = titleStart + task.title.length;
  for (const token of task.tokens) {
    const start = raw.indexOf(token.raw, cursor);
    if (start < 0) continue;
    cursor = start + token.raw.length;
    visible.fill(1, !titleOnly && visibleAnnotationFields.has(token.field) ? start : cursor - token.suffix.length, cursor);
  }
  if (!titleOnly) {
    const start = raw.length - task.tail.length;
    visible.fill(1, start);
    for (const match of task.tail.matchAll(documentLink)) {
      visible.fill(0, start + match.index, start + match.index + match[0].length);
    }
  }
  for (const pattern of [taskComment, taskTag, inlinePriority]) {
    for (const match of raw.matchAll(pattern)) visible.fill(0, match.index, match.index + match[0].length);
  }

  let text = '';
  const offsets: number[] = [];
  for (let index = body; index < raw.length; index++) {
    if (!visible[index] || /\s/u.test(raw[index])) continue;
    const previous = offsets.at(-1);
    if (previous !== undefined && previous + 1 < index) {
      let space = previous + 1;
      while (space < index && visible[space]) space++;
      offsets.push(space === index ? previous + 1 : -1);
      text += ' ';
    }
    offsets.push(index);
    text += raw[index];
  }
  return { text, offsets, textStart };
}

function descriptionPrefix(task: Task, hiddenPrefix?: string) {
  return hiddenPrefix && task.title.startsWith(hiddenPrefix) ? hiddenPrefix : task.title.match(/^🎯(?=\s)/u)?.[0];
}

export function editorTaskDescription(task: Task, hiddenPrefix?: string, titleOnly = false): string {
  return projectDescription(task, descriptionPrefix(task, hiddenPrefix), titleOnly).text;
}

// Older versions added this comment on drop. Keep it out of rendered notes,
// but decide whether to show a hint using the two editable titles alone.
export const parentTitleMarker = '%%ecn-parent-title%%';

export function inheritedTitle(task: Task, parent?: Task, prefix?: string): string {
  if (!parent || task.parentLine !== parent.line) return '';
  const name = editorTaskDescription(task, prefix, true);
  return name === editorTaskDescription(parent, prefix, true) ? name : '';
}

export function withoutParentTitleMarker(task: Task): string {
  if (!task.tail.includes(parentTitleMarker)) return task.raw;
  return task.raw.slice(0, -task.tail.length) + task.tail.replace(' ' + parentTitleMarker, '');
}

function replaceEditorDescription(task: Task, text: string, hiddenPrefix?: string, titleOnly = false): Task {
  const original = projectDescription(task, descriptionPrefix(task, hiddenPrefix), titleOnly);
  const previous = original.text;
  let start = 0;
  while (start < previous.length && start < text.length && previous[start] === text[start]) start++;
  let end = previous.length;
  let nextEnd = text.length;
  while (end > start && nextEnd > start && previous[end - 1] === text[nextEnd - 1]) { end--; nextEnd--; }
  if (start === end && start === nextEnd) return task;

  const removed = new Set(original.offsets.slice(start, end));
  let before = start - 1;
  while (before >= 0 && original.offsets[before] < 0) before--;
  const current = original.offsets[start] ?? -1;
  const insertion = current >= 0 ? current : before < 0 ? original.textStart : original.offsets[before] + 1;
  let replacement = text.slice(start, nextEnd);
  if (!previous && replacement) {
    if (insertion > 0 && !/\s/u.test(task.raw[insertion - 1])) replacement = ' ' + replacement;
    if (insertion < task.raw.length && !/\s/u.test(task.raw[insertion])) replacement += ' ';
  }
  let raw = '';
  for (let index = 0; index <= task.raw.length; index++) {
    if (index === insertion) raw += replacement;
    if (index < task.raw.length && !removed.has(index)) raw += task.raw[index];
  }
  const revised = parseTask(raw, task.line);
  if (!revised) throw new Error('Could not apply the task description.');
  return revised;
}

function tokenStamp(tokens: Token[], field: Field): Stamp | null {
  const token = tokens.find((token) => token.field === field);
  return token ? parseStamp(token.value) : null;
}

export function parseTask(raw: string, line: number): Task | null {
  const match = linePrefix.exec(raw);
  if (!match) return null;
  const [, prefix, status, gap, body] = match;
  const tailMatch = taskTail.exec(body);
  const tail = tailMatch?.[0] ?? '';
  const core = tail ? body.slice(0, -tail.length) : body;
  const visible = core.replace(taskComment, (comment) => ' '.repeat(comment.length));
  const markers: { index: number; end: number; field: Field; inline?: string }[] = [];
  // Keep the leading separator out of the token without relying on a regex lookbehind.
  for (const marker of visible.matchAll(/(^|\s)(?:([➕🛫⏳📅✅❌🔁🔺⏫🔼🔽⏬🆔⛔🏁])\uFE0F?(?=\s|$)|\[([a-zA-Z]+)::\s*([^\]]*)\])/gu)) {
    const [rawMarker, separator, emoji, key, inline] = marker;
    const field = emoji ? markerToField.get(emoji) : isField(key) ? key : undefined;
    if (field) markers.push({ index: marker.index + separator.length, end: marker.index + rawMarker.length, field, inline });
  }
  const tokens: Token[] = [];
  const first = markers[0]?.index ?? core.length;
  for (const [index, marker] of markers.entries()) {
    const { field, end: markerEnd, inline } = marker;
    const remainder = core.slice(markerEnd, markers[index + 1]?.index ?? core.length);
    const trimmed = remainder.trim();
    const hasDate = dateFields.has(field);
    const standalone = ['highest', 'high', 'medium', 'low', 'lowest'].includes(field);
    // Tags after an emoji repeat rule belong to the task, even when the rule changes.
    const rule = field === 'repeat' ? trimmed.split(/\s+(?=#[\p{L}\p{N}_-])/u, 1)[0] : trimmed;
    const value = inline !== undefined ? inline : hasDate ? (dateValue.exec(trimmed)?.[1] ?? '') : standalone ? '' : rule;
    const consumed = inline !== undefined || standalone ? 0 : (hasDate || field === 'repeat') && value ? remainder.length - remainder.trimStart().length + value.length : remainder.trimEnd().length;
    const suffix = remainder.slice(consumed).trimEnd();
    tokens.push({ field, value, raw: core.slice(marker.index, markerEnd + remainder.trimEnd().length), suffix });
  }
  const due = tokenStamp(tokens, 'due');
  const scheduled = tokenStamp(tokens, 'scheduled');
  return {
    raw, line, prefix, status, gap, title: core.slice(0, first).trim(), tail, tokens,
    style: markers.some((marker) => marker.inline !== undefined) ? 'dataview' : 'emoji',
    start: tokenStamp(tokens, 'start') ?? scheduled,
    end: due ?? scheduled,
    endField: due ? 'due' : scheduled ? 'scheduled' : null,
  };
}

function* visibleLines(lines: string[]) {
  let fence: { character: string; width: number } | null = null;
  let frontmatter = false;
  let comment = false;
  for (const [line, raw] of lines.entries()) {
    const trimmed = raw.trim().replace(/^\uFEFF/, '');
    if (line === 0 && trimmed === '---') { frontmatter = true; continue; }
    if (frontmatter) {
      if (trimmed === '---' || trimmed === '...') frontmatter = false;
      continue;
    }
    const delimiter = /^\s*(?:>\s*)*(`{3,}|~{3,})(.*)$/.exec(raw);
    if (fence) {
      if (delimiter && delimiter[1][0] === fence.character && delimiter[1].length >= fence.width && !delimiter[2].trim()) fence = null;
      continue;
    }
    if (comment || trimmed.startsWith('%%')) {
      const delimiters = raw.match(/%%/g)?.length ?? 0;
      if (!comment && delimiters % 2 === 0 && trimmed.endsWith('%%')) yield { line, raw };
      if (delimiters % 2) comment = !comment;
      continue;
    }
    if (delimiter) { fence = { character: delimiter[1][0], width: delimiter[1].length }; continue; }
    yield { line, raw };
  }
}

// Legacy descriptions use Markdown hard breaks. An indented // line directly
// under a checkbox also belongs to it, even if trailing spaces were stripped.
const blockStart = /^(?:[-+*](?:\s|$)|\d+[.)](?:\s|$)|>|#{1,6}(?:\s|$)|`{3,}|~{3,}|%%)/;
export function contentIndent(raw: string): string {
  const match = /^([\t >]*)((?:[-+*]|\d+[.)])[\t ]+)\[/.exec(raw)!;
  return match[1] + ' '.repeat(match[2].length);
}

const slashLine = /^([ \t]*)\/\/(?!\/|[\w-]+\.[\w-])[ \t]?(.*)$/u;

function readContinuation(lines: string[], line: number, source?: ContinuationLine[]): string[] {
  const indent = contentIndent(lines[line]);
  const base = /^[\t >]*/.exec(lines[line])![0];
  const result: string[] = [];
  while (line + 1 < lines.length) {
    const raw = lines[line + 1];
    const hardBreak = lines[line].endsWith('  ');
    const aligned = raw.startsWith(indent);
    const tabbed = !aligned && raw.startsWith(base + '\t');
    if (!aligned && !tabbed) break;
    const start = aligned ? indent.length : base.length + 1;
    let text = raw.slice(start);
    const slash = slashLine.exec(text);
    // Four additional spaces inside the list item introduce an indented code block.
    const marked = slash && slash[1].length < 4 && !slash[1].includes('\t');
    if (marked) {
      source?.push({raw, marker: start + slash[1].length});
      text = slash[2];
    } else {
      if (!hardBreak || !aligned || !text || blockStart.test(text.trimStart())) break;
      if (text.startsWith('\\') && (text.startsWith('\\\\') || blockStart.test(text.slice(1).trimStart()))) {
        text = text.slice(1);
      }
      source?.push({raw});
    }
    if (hardBreak && result.length) result[result.length - 1] = result[result.length - 1].slice(0, -2);
    result.push(text);
    line++;
  }
  return result;
}

export function taskLines(first: string, continuation?: string[], original?: Task): string[] {
  if (!continuation?.length) return [first];
  const source = original?.continuationSource;
  if (original && source && continuation.length === source.lines.length &&
      continuation.every((text, i) => text === original.continuation?.[i])) {
    // Scheduling, checking and moving a task must not reformat handwritten notes.
    const before = taskIndent(original), after = /^[\t >]*/.exec(first)![0];
    return [first + (source.hardBreak ? '  ' : ''), ...source.lines.map(({raw}) => after + raw.slice(before.length))];
  }
  const indent = contentIndent(first);
  return [first + '  ', ...continuation.map((text, i) =>
    indent + '//' + (text ? ' ' + text : '') + (i < continuation.length - 1 ? '  ' : ''))];
}

// Keep parent lookups local to a parsed note even after filtering, without
// introducing cycles into serialized tasks.
const parents = new WeakMap<Task, Task>();
export function parsedParent(task: Task) { return parents.get(task); }

export function parseTasks(text: string): Task[] {
  return parseTaskWindow(text, 0, Infinity);
}

// Rendering can skip parsing off-screen tasks. Keep scanning delimiters above
// the viewport for code fences/comments, and finish the last indented list.
// Writes and duplicate detection must always use parseTasks on the full note.
export function parseTaskWindow(text: string, first: number, last: number): Task[] {
  const tasks: Task[] = [];
  const occurrences = new Map<string, Task[]>();
  const lines = text.split(/\r?\n/);
  for (const { line, raw } of visibleLines(lines)) {
    if (line < first) continue;
    if (line > last && !/^[\t >]/.test(raw)) break;
    let task = parseTask(raw, line);
    if (!task) continue;
    if (raw.endsWith('  ') || lines[line + 1]?.includes('//')) {
      const source: NonNullable<Task['continuationSource']> = {hardBreak: raw.endsWith('  '), lines: []};
      const continuation = readContinuation(lines, line, source.lines);
      const first = source.hardBreak ? parseTask(raw.slice(0, -2), line) : task;
      if (first && continuation.length) {
        task = first;
        task.continuation = continuation;
        task.continuationSource = source;
      }
    }
    tasks.push(task);
    const key = task.continuation ? [task.raw, ...task.continuation].join('\n') : task.raw;
    const repeated = occurrences.get(key);
    if (repeated) repeated.push(task);
    else occurrences.set(key, [task]);
  }
  // Only marked tasks can own a list. An unscheduled checklist can itself
  // belong to a child. Keep each list contiguous and at a consistent indent.
  const stack: { task: Task; base: string; indent?: string }[] = [];
  let next = -1;
  for (const task of tasks) {
    if (task.line !== next) stack.length = 0;
    const spaces = taskIndent(task);
    while (stack.length) {
      const parent = stack.at(-1)!;
      if (spaces.startsWith(parent.base) && spaces.length > parent.base.length &&
          (!parent.indent || parent.indent === spaces)) {
        parent.indent = spaces;
        task.parentLine = parent.task.line;
        parents.set(task, parent.task);
        parent.task.children!.push(task);
        break;
      }
      stack.pop();
    }
    if (task.tail.includes('%%ecn-tree%%')) {
      task.children = [];
      stack.push({ task, base: spaces });
    }
    next = afterTask(task);
  }
  for (const repeated of occurrences.values()) {
    if (repeated.length < 2) continue;
    const lines = repeated.map((task) => task.line);
    for (const task of repeated) task.duplicateLines = lines;
  }
  return tasks;
}

export function taskIndent(task: Task) { return /^[\t >]*/.exec(task.prefix)![0]; }
export function afterTask(task: Task) { return task.line + (task.continuation?.length ?? 0) + 1; }

function fieldText(style: Style, field: Field, value: string): string {
  if (style === 'dataview') return `[${completionFields[field] ?? field}:: ${value}]`;
  return `${fields[field]} ${value}`;
}

export function isDone(status: string): boolean { return status.toLowerCase() === 'x'; }

export function isCancelled(task: Task): boolean {
  return !isDone(task.status) && (task.status === '-' || tokenStamp(task.tokens, 'cancelled') !== null);
}

export function updateTask(task: Task, draft: Draft, today: DateKey): string {
  const next = new Map<Field, string | null>();
  if (task.start === null || writeStamp(draft.start) !== writeStamp(task.start)) next.set('start', writeStamp(draft.start));
  // A single scheduled timestamp can supply both edges. Give the edited end its own field.
  const endField = task.endField === 'scheduled' && task.tokens.some((token) => token.field === 'start') ? 'scheduled' : 'due';
  if (task.end === null || writeStamp(draft.end) !== writeStamp(task.end)) next.set(endField, writeStamp(draft.end));
  return formatTaskEdit(task, draft, next, today);
}

export function updateAllDayTask(task: Task, edit: TaskEdit, today: DateKey): string {
  return updateTaskFields(task, edit, today, task.endField ?? 'due');
}

export function editTaskFields(task: Task, edit: TaskEdit, today: DateKey, hiddenPrefix?: string): string {
  if (edit.removedDocuments?.length) {
    task = parseTask(removeDocuments(task, edit.removedDocuments), task.line)!;
  }
  if (edit.editorDescription === undefined) return updateTaskFields(task, edit, today, 'due');
  // Retire the old comment on title edits without migrating unrelated lines.
  if (task.tail.includes(parentTitleMarker)) task = parseTask(withoutParentTitleMarker(task), task.line)!;
  const source = replaceEditorDescription(task, edit.editorDescription, hiddenPrefix, edit.titleOnly);
  let title = source.title;
  if (edit.replaceTagSuffixes) {
    const prefix = hiddenPrefix && title.startsWith(hiddenPrefix) ? hiddenPrefix : undefined;
    const body = withoutTaskTags(withoutTaskPrefix(title, prefix));
    const tags = taskTags(withoutTaskPrefix(edit.title, prefix)).map((tag) => '#' + tag);
    title = [prefix, body, ...tags].filter(Boolean).join(' ');
  }
  return updateTaskFields(source, { ...edit, title }, today, 'due');
}

function updateTaskFields(task: Task, edit: TaskEdit, today: DateKey, endField: 'scheduled' | 'due'): string {
  const next = new Map<Field, string | null>();
  for (const [field, stamp] of [['start', edit.start], [endField, edit.end]] as const) {
    const before = tokenStamp(task.tokens, field);
    const previous = before && writeStamp(before);
    const value = stamp && writeStamp(stamp);
    if (previous !== value) next.set(field, value);
  }
  if (!next.size && edit.title === task.title && edit.status === task.status && !edit.replaceTagSuffixes && !Object.keys(edit.extra ?? {}).length) {
    return task.raw;
  }
  return formatTaskEdit(task, edit, next, today);
}

function formatTaskEdit(task: Task, draft: TaskEdit, next: Map<Field, string | null>, today: DateKey): string {
  const overrides = new Map<Field, string | null>(Object.entries(draft.extra ?? {}) as [Field, string | null][]);
  const source = draft.replaceTagSuffixes ? removeTagsFromMetadata(task, () => true) : task;
  return formatWithUpdates(source, draft.title, draft.status, next, today, overrides);
}

function formatWithUpdates(task: Task, title: string, status: string, next: Map<Field, string | null>, today: DateKey, overrides = new Map<Field, string | null>()): string {
  if (isDone(status) !== isDone(task.status)) next.set('completion', isDone(status) ? today : null);
  if ((status === '-') !== (task.status === '-')) next.set('cancelled', status === '-' ? today : null);
  for (const [field, value] of overrides) next.set(field, value);
  const metadata: string[] = [];
  const newStart = next.get('start');
  const startBefore = newStart && !task.tokens.some(({ field }) => field === 'start')
    ? task.tokens.find(({ field }) => field === 'scheduled' || field === 'due') : undefined;
  for (const token of task.tokens) {
    const style = token.raw.startsWith('[') ? 'dataview' : 'emoji';
    if (newStart && token === startBefore) {
      metadata.push(fieldText(style, 'start', newStart));
      next.delete('start');
    }
    if (!next.has(token.field)) { metadata.push(token.raw); continue; }
    const value = next.get(token.field);
    if (value) metadata.push(fieldText(style, token.field, value) + token.suffix);
    else if (token.suffix.trim()) metadata.push(token.suffix.trimStart());
    next.delete(token.field);
  }
  for (const [field, value] of next) if (value) metadata.push(fieldText(task.style, field, value));
  const tail = isDone(status) === isDone(task.status) ? task.tail : syncSlots(task.tail, isDone(status), today);
  return `${task.prefix}${status}${task.gap}${[title, ...metadata].filter(Boolean).join(' ')}${tail}`;
}

export function changeStatus(task: Task, status: string, today: DateKey): string {
  if (status === task.status) return task.raw;
  return formatWithUpdates(task, task.title, status, new Map(), today);
}

export function linkTaskNote(task: Task, link: string, today: DateKey, marker?: string): string {
  const prefix = marker && task.title.startsWith(marker) ? marker : task.title.match(/^🎯(?=\s)/u)?.[0] ?? '';
  const title = withoutTaskPrefix(task.title, prefix);
  const tags = taskTags(title).map((tag) => '#' + tag);
  const comments = [...title.matchAll(taskComment)].map((match) => match[0]);
  return formatWithUpdates(task, [prefix, ...tags, link, ...comments].filter(Boolean).join(' '), task.status, new Map(), today);
}

export function shiftDeadline(task: Task, days: number, now: Stamp, fromToday: boolean): string {
  const previous = tokenStamp(task.tokens, 'due');
  const base = fromToday ? now : previous ?? now;
  const date = plusDays(base.date, days);
  const minute = previous?.minute == null ? null : base.minute;
  const changes = new Map<Field, string | null>([['due', writeStamp({ date, minute })]]);
  return formatWithUpdates(task, task.title, task.status, changes, now.date);
}

export function resizeTask(task: Task, edge: 'start' | 'end', stamp: Stamp, today: DateKey): string {
  const field = edge === 'start' ? 'start' : task.endField ?? 'due';
  return formatWithUpdates(task, task.title, task.status, new Map([[field, writeStamp(stamp)]]), today);
}

export function setTaskLabel(task: Task, tag: string | null, today: DateKey, hiddenPrefix?: string): string {
  const prefix = hiddenPrefix && task.title.startsWith(hiddenPrefix) ? hiddenPrefix : '';
  const body = withoutTaskTags(withoutTaskPrefix(task.title, prefix));
  const title = [prefix, body, tag && '#' + tag].filter(Boolean).join(' ');
  return formatWithUpdates(removeTagsFromMetadata(task, () => true), title, task.status, new Map(), today);
}

function removeMatchingTags(text: string, matches: (tag: string) => boolean): string {
  return text.split(taskCommentParts).map((part, index) => index % 2 ? part : part
    .replace(taskTag, (match, space: string, name: string) => matches(name) ? space : match)
    .replace(/[\t ]{2,}/g, ' ')).join('').trimEnd();
}

function removeTagsFromMetadata(task: Task, matches: (tag: string) => boolean): Task {
  return { ...task, tokens: task.tokens.map((token) => {
    if (!token.suffix || !taskTags(token.suffix).some(matches)) return token;
    const suffix = removeMatchingTags(token.suffix, matches);
    return { ...token, suffix, raw: token.raw.slice(0, -token.suffix.length) + suffix };
  }) };
}

function shiftDateFields(task: Task, dayOffset: number, edits: Map<Field, string | null>) {
  for (const key of ['start', 'due', 'scheduled'] as const) {
    const stamp = tokenStamp(task.tokens, key);
    if (!stamp) continue;
    edits.set(key, writeStamp({ date: plusDays(stamp.date, dayOffset), minute: stamp.minute }));
  }
}

// Move the whole schedule, preserving missing fields, times and the original checkbox.
export function moveAllDayTask(task: Task, dayOffset: number, today: DateKey): string {
  if (!dayOffset) return task.raw;
  const edits = new Map<Field, string | null>();
  shiftDateFields(task, dayOffset, edits);
  return formatWithUpdates({ ...task, tail: shiftSlots(task.tail, dayOffset) }, task.title, task.status, edits, today);
}

export function nextTaskLine(task: Task, completed: Stamp): string | null {
  const rule = fieldValue(task, 'repeat');
  const planned = task.end ?? task.start;
  if (!planned) return null;
  const repetition = nextRepetition(rule, planned.date, completed.date);
  if (!repetition) return null;
  // Completion can anchor the date. Move every field by the same number of calendar days.
  const dayOffset = daysBetween(planned.date, repetition.date);
  const edits = new Map<Field, string | null>([['id', null], ['completion', null], ['cancelled', null], ['created', null]]);
  if (repetition.rule !== rule) edits.set('repeat', repetition.rule);
  shiftDateFields(task, dayOffset, edits);
  const next = { ...task, status: ' ', tail: shiftSlots(task.tail, dayOffset, true).replace(/\s+\^[\w-]+(?=\s|$)/g, '') };
  return formatWithUpdates(next, task.title, ' ', new Map(), completed.date, edits);
}

export function writeNewTask(draft: TaskEdit, today: DateKey): string {
  const task = parseTask('- [ ] Task', 0);
  if (!task) throw new Error('Cannot format an empty task.');
  return updateTaskFields(task, draft, today, 'due');
}

export function validateDraft(draft: TaskEdit): draft is Draft {
  return Boolean(
    draft.start?.minute != null && draft.end?.minute != null &&
    validTaskTitle(draft.title) &&
    compareStamp(draft.start, draft.end) < 0,
  );
}

export function validateNewTask(draft: TaskEdit): draft is Draft {
  return draft.start?.minute === null && draft.end?.minute === null
    ? validTaskTitle(draft.title) && draft.start.date <= draft.end.date
    : validateDraft(draft);
}

export function validateAllDayEdit({ title, start, end }: TaskEdit): boolean {
  if (!validTaskTitle(title) || !end) return false;
  if (!start) return true;
  if (start.minute !== null && end.minute !== null) return compareStamp(start, end) < 0;
  return start.date <= end.date;
}

export function validateExistingTaskEdit({ title, start, end }: TaskEdit): boolean {
  if (!validTaskTitle(title)) return false;
  if (!start || !end) return true;
  if (start.minute !== null && end.minute !== null) return compareStamp(start, end) <= 0;
  return start.date <= end.date;
}

function validTaskTitle(title: string): boolean {
  return Boolean(title.trim()) && !/[\r\n]/.test(title);
}

type TaskLocation = Pick<Task, 'line' | 'raw' | 'duplicateLines' | 'continuation'>;

export function currentLine(text: string, task: TaskLocation): number {
  return findCurrentLine(parseTasks(text), task);
}

export function findCurrentLine(tasks: Task[], task: TaskLocation): number {
  const matches = tasks.filter((candidate) => candidate.raw === task.raw &&
    candidate.continuation?.join('\n') === task.continuation?.join('\n'));
  const duplicates = task.duplicateLines;
  if (duplicates) {
    if (matches.length === duplicates.length && matches.every((candidate, index) => candidate.line === duplicates[index])) return task.line;
  } else if (matches.length === 1) return matches[0].line;
  throw new Error('The task changed or could not be uniquely located. Refresh the timeline and try again.');
}

export function replaceLine(text: string, task: Task, replacement: string | null, successor?: string | null,
  continuation = task.continuation): string {
  return replaceTaskLines(text, [{ task, replacement, successor, continuation }]);
}

export interface TaskChange { line: number; before: string; after: string }

// Keep the actual splice, including a successor only if this write inserted it.
// Never replay a whole note over changes made while the undo button was visible.
export function revertTaskChange(text: string, change: TaskChange): string | null {
  const { line, before, after } = change;
  const segments = text.match(/[^\n]*(?:\n|$)/g) ?? [];
  const count = after.split('\n').length;
  const block = segments.slice(line, line + count).join('');
  const ending = /\r?\n$/.exec(block)?.[0] ?? '';
  if (block !== after + ending) return null;
  // An edit outside the block can hide it in a code fence or extend the last task.
  const tasks = parseTasks(text).filter(task => task.line >= line && task.line < line + count);
  const last = tasks.at(-1);
  // Adding the first child can insert a blank line to keep the following
  // indented list independent. The exact block comparison also covers that line.
  const boundary = line + count - (after.endsWith('\n') ? 1 : 0);
  if (tasks[0]?.line !== line || !last || afterTask(last) !== boundary) return null;
  segments.splice(line, count, before + ending);
  return segments.join('');
}

export interface LineChange {
  task: Task; replacement: string | null; successor?: string | null; continuation?: string[];
  continuationFrom?: Task;
  append?: string[];
  capture?: (change: TaskChange) => void;
}

function sameStamp(a: Stamp | null, b: Stamp | null) {
  if (!a || !b) return a === b;
  return (a.minute === null) === (b.minute === null) && compareStamp(a, b) === 0;
}

export function replaceTaskLines(text: string, changes: LineChange[]): string {
  // Locate every task in the same snapshot before insertions or deletions shift lines.
  const tasks = parseTasks(text);
  const edits = changes.map(change => ({ ...change, line: findCurrentLine(tasks, change.task) }))
    .sort((a, b) => b.line - a.line);
  // Keep original line endings, including mixed CRLF/LF and the final newline.
  const segments = text.match(/[^\n]*(?:\n|$)/g) ?? [];
  const ending = (index: number) => /\r?\n$/.exec(segments[index])?.[0];
  for (const [index, { task, line, replacement, successor, continuation = task.continuation, continuationFrom, capture, append }] of edits.entries()) {
    if (edits[index - 1]?.line === line) throw new Error('Two selected items match the same task line.');
    const count = 1 + (task.continuation?.length ?? 0);
    if (replacement === null) {
      segments.splice(line, count);
      continue;
    }
    const newline = ending(line + count - 1) ?? '';
    const next = successor ? parseTask(successor, -1) : null;
    const add = next && !tasks.some((candidate) =>
      candidate.line !== line && candidate.parentLine === task.parentLine && candidate.title === next.title &&
      fieldValue(candidate, 'repeat') === fieldValue(next, 'repeat') &&
      sameStamp(candidate.start, next.start) && sameStamp(candidate.end, next.end),
    );
    if (add) tasks.push({ ...next, parentLine: task.parentLine });
    const separator = ending(line) ?? (text.includes('\r\n') ? '\r\n' : '\n');
    const source = continuationFrom ?? tasks.find(item => item.line === line);
    const updated = taskLines(replacement, continuation, source);
    if (append) updated.push(...append);
    const block = updated.map((raw, i) => {
      if (i === updated.length - 1) return raw;
      return raw + (i < count - 1 ? ending(line + i) : separator);
    }).join('');
    const following = add && successor ? separator + taskLines(successor, continuation, source).join(separator) : '';
    const removed = segments.splice(line, count, block + following + newline);
    capture?.({ line, before: removed.join('').replace(/\r?\n$/, ''), after: block + following });
  }
  return segments.join('');
}

export function replaceTaskTimes(text: string, changes: Array<{ task: Task; draft: Draft }>, today: DateKey) {
  const tasks = parseTasks(text);
  const segments = text.match(/[^\n]*(?:\n|$)/g) ?? [];
  const seen = new Set<number>();
  const moved = changes.map(({ task, draft }) => {
    const line = findCurrentLine(tasks, task);
    if (seen.has(line)) throw new Error('Two selected items match the same task line.');
    seen.add(line);
    const raw = updateTask(task, draft, today);
    const ending = /\r?\n$/.exec(segments[line])?.[0] ?? '';
    segments[line] = raw + (task.continuationSource?.hardBreak ? '  ' : '') + ending;
    return { line, raw, continuation: task.continuation };
  });
  return { text: segments.join(''), moved };
}

export function insertTask(text: string, task: string, heading: string, continuation?: string[], defaultSection = '',
  inserted?: (line: number) => void): string {
  const lastEnding = /\r?\n$/.exec(text)?.[0];
  const newline = lastEnding ?? (text.includes('\r\n') ? '\r\n' : '\n');
  const block = taskLines(task, continuation).join(newline);
  const wanted = heading.trim();
  const marker = wanted.replace(/^#+\s+/, '');
  const atxHeading = /^ {0,3}(#{1,6})[ \t]+(.+)$/;
  const segments = text.match(/[^\n]*(?:\n|$)/g) ?? [];
  const lines = segments.map((segment) => segment.replace(/\r?\n$/, ''));
  const visible = [...visibleLines(lines)];
  // Recognize the template's section even if the app language has changed.
  const section = !marker
    ? visible.find(({ raw }) => /^EssorN (日程|Schedule)$/i.test(atxHeading.exec(raw)?.[2].trim() ?? ''))
    : visible.find(({ raw }) => atxHeading.exec(raw)?.[2].trim().replace(/\s+#+$/, '') === marker) ??
    (wanted === marker ? visible.find(({ raw }) => !/^(?: {4}|\t)/.test(raw) && raw.trim() === marker) : undefined);
  if (section) {
    const headingLine = section.line;
    let insertion = headingLine + 1;
    const rank = atxHeading.exec(section.raw)?.[1].length;
    if (rank) {
      const ending = visible.find(({ line, raw }) => {
        const level = atxHeading.exec(raw)?.[1].length;
        return line > headingLine && level !== undefined && level <= rank;
      });
      insertion = ending?.line ?? lines.length;
    } else {
      while (insertion < lines.length && parseTask(lines[insertion], insertion)) {
        insertion += 1 + readContinuation(lines, insertion).length;
      }
    }
    while (insertion > headingLine + 1 && lines[insertion - 1].trim() === '') insertion--;
    const previous = segments[insertion - 1];
    const ending = /\r?\n$/.exec(previous)?.[0];
    segments.splice(insertion, 0, `${ending ? '' : newline}${block}${ending ?? newline}`);
    const first = headingLine + 1;
    // Keep the list compact, including when appending to a previously unspaced list.
    if (rank && (insertion === first || linePrefix.test(lines[first]))) {
      segments.splice(first, 0, /\r?\n$/.exec(segments[headingLine])?.[0] ?? newline);
      insertion++;
    }
    inserted?.(insertion);
    return segments.join('');
  }
  const suffix = text === '' || /\r?\n\r?\n$/.test(text) ? '' : lastEnding ? newline : newline + newline;
  const title = marker ? wanted : defaultSection;
  const header = !title ? '' : title.startsWith('%%') ? title + newline :
    (/^#+\s/.test(title) ? title : `## ${title}`) + newline + newline;
  const before = text + suffix + header;
  inserted?.(before.split('\n').length - 1);
  return before + block + newline;
}
