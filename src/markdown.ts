import { compareStamp, parseStamp, plusDays, writeStamp } from './time.ts';
import { daysBetween, nextOccurrence } from './recurrence.ts';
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

interface Token { field: Field; value: string; raw: string; suffix: string }
export interface Task {
  line: number;
  raw: string;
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
}
export type ExtraField = 'created' | 'scheduled' | 'completion' | 'cancelled' | 'repeat';
export interface Draft { title: string; start: Stamp; end: Stamp; status: string; extra?: Partial<Record<ExtraField, string | null>> }

function isField(name: string): name is Field {
  return Object.hasOwn(fields, name);
}

export function fieldValue(task: Task, field: ExtraField): string {
  return task.tokens.find((token) => token.field === field)?.value ?? '';
}

function tokenStamp(tokens: Token[], field: Field): Stamp | null {
  const token = tokens.find((token) => token.field === field);
  return token ? parseStamp(token.value) : null;
}

export function parseTask(raw: string, line: number): Task | null {
  const match = linePrefix.exec(raw);
  if (!match) return null;
  const [, prefix, status, gap, body] = match;
  const tailMatch = /(?:[\t ]+(?:\^[\w-]+|%%[^\r\n]*?%%))+[\t ]*$/u.exec(body);
  const tail = tailMatch?.[0] ?? '';
  const core = tail ? body.slice(0, -tail.length) : body;
  const markers = [...core.matchAll(/(?<!\S)(?:([➕🛫⏳📅✅❌🔁🔺⏫🔼🔽⏬🆔⛔🏁])\uFE0F?(?=\s|$)|\[([a-zA-Z]+)::\s*([^\]]*)\])/gu)]
    .filter((marker) => marker[1] || isField(marker[2]));
  const tokens: Token[] = [];
  const first = markers[0]?.index ?? core.length;
  for (const [index, marker] of markers.entries()) {
    const field = marker[1] ? markerToField.get(marker[1]) : marker[2] as Field;
    if (!field) continue;
    const remainder = core.slice(marker.index + marker[0].length, markers[index + 1]?.index ?? core.length);
    const trimmed = remainder.trim();
    const hasDate = dateFields.has(field);
    const standalone = ['highest', 'high', 'medium', 'low', 'lowest'].includes(field);
    const value = marker[2] ? marker[3] : hasDate ? (dateValue.exec(trimmed)?.[1] ?? '') : standalone ? '' : trimmed;
    const consumed = marker[2] || standalone ? 0 : hasDate && value ? remainder.length - remainder.trimStart().length + value.length : remainder.trimEnd().length;
    const suffix = remainder.slice(consumed).trimEnd();
    tokens.push({ field, value, raw: `${marker[0]}${remainder.trimEnd()}`, suffix });

  }
  const due = tokenStamp(tokens, 'due');
  const scheduled = tokenStamp(tokens, 'scheduled');
  return {
    raw, line, prefix, status, gap, title: core.slice(0, first).trim(), tail, tokens,
    style: markers.some((marker) => marker[2]) ? 'dataview' : 'emoji',
    start: tokenStamp(tokens, 'start') ?? scheduled,
    end: due ?? scheduled,
    endField: due ? 'due' : scheduled ? 'scheduled' : null,
  };
}

export function parseTasks(text: string): Task[] {
  let fence: { character: string; width: number } | null = null;
  let frontmatter = false;
  let comment = false;
  const tasks: Task[] = [];
  for (const [line, raw] of text.split(/\r?\n/).entries()) {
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
      if ((raw.match(/%%/g)?.length ?? 0) % 2) comment = !comment;
      continue;
    }
    if (delimiter) { fence = { character: delimiter[1][0], width: delimiter[1].length }; continue; }
    const task = parseTask(raw, line);
    if (task) tasks.push(task);
  }
  return tasks;
}

function fieldText(style: Style, field: Field, value: string): string {
  if (style === 'dataview') return `[${completionFields[field] ?? field}:: ${value}]`;
  return `${fields[field]} ${value}`;
}

export function isDone(status: string): boolean { return status.toLowerCase() === 'x'; }

export function updateTask(task: Task, draft: Draft, today: DateKey): string {
  const next = new Map<Field, string | null>();
  if (task.start === null || writeStamp(draft.start) !== writeStamp(task.start)) next.set('start', writeStamp(draft.start));
  // A single scheduled timestamp can supply both edges. Give the edited end its own field.
  const endField = task.endField === 'scheduled' && task.tokens.some((token) => token.field === 'start') ? 'scheduled' : 'due';
  if (task.end === null || writeStamp(draft.end) !== writeStamp(task.end)) next.set(endField, writeStamp(draft.end));
  const overrides = new Map<Field, string | null>(Object.entries(draft.extra ?? {}) as [Field, string | null][]);
  return formatWithUpdates(task, draft.title, draft.status, next, today, overrides);
}

function formatWithUpdates(task: Task, title: string, status: string, next: Map<Field, string | null>, today: DateKey, overrides = new Map<Field, string | null>()): string {
  if (isDone(status) !== isDone(task.status)) next.set('completion', isDone(status) ? today : null);
  if ((status === '-') !== (task.status === '-')) next.set('cancelled', status === '-' ? today : null);
  for (const [field, value] of overrides) next.set(field, value);
  const metadata: string[] = [];
  for (const token of task.tokens) {
    if (!next.has(token.field)) { metadata.push(token.raw); continue; }
    const value = next.get(token.field);
    if (value) metadata.push(fieldText(task.style, token.field, value) + token.suffix);
    else if (token.suffix.trim()) metadata.push(token.suffix.trimStart());
    next.delete(token.field);
  }
  for (const [field, value] of next) if (value) metadata.push(fieldText(task.style, field, value));
  return `${task.prefix}${status}${task.gap}${[title, ...metadata].filter(Boolean).join(' ')}${task.tail}`;
}

export function changeStatus(task: Task, status: string, today: DateKey): string {
  if (status === task.status) return task.raw;
  return formatWithUpdates(task, task.title, status, new Map(), today);
}

export function nextTaskLine(task: Task, today: DateKey): string | null {
  const rule = fieldValue(task, 'repeat');
  const planned = task.end?.date ?? task.start?.date;
  const nextDay = planned ? nextOccurrence(rule, planned, today) : null;
  if (!nextDay || !planned) return null;
  const offset = daysBetween(planned, nextDay);
  const edits = new Map<Field, string | null>([['id', null], ['completion', null], ['cancelled', null], ['created', today]]);
  for (const key of ['start', 'due', 'scheduled'] as const) {
    const stamp = tokenStamp(task.tokens, key);
    if (stamp) edits.set(key, writeStamp({ ...stamp, date: plusDays(stamp.date, offset) }));
  }
  const next = { ...task, tail: task.tail.replace(/\s+\^[\w-]+(?=\s|$)/g, '') };
  return formatWithUpdates(next, task.title, ' ', new Map(), today, edits);
}

export function writeNewTask(draft: Draft, today: DateKey): string {
  const task = parseTask(`- [ ] Task ${fieldText('emoji', 'created', today)}`, 0);
  if (!task) throw new Error('Cannot format an empty task.');
  return updateTask(task, draft, today);
}

export function validateDraft(draft: Draft): boolean {
  return Boolean(
    draft.title.trim() && !/[\r\n]/.test(draft.title) &&
    draft.start.minute !== null && draft.end.minute !== null &&
    compareStamp(draft.start, draft.end) < 0,
  );
}

export function currentLine(text: string, task: Pick<Task, 'line' | 'raw'>): number {
  const matches = parseTasks(text).filter((candidate) => candidate.raw === task.raw);
  if (matches.length === 1) return matches[0].line;
  if (matches.length > 1 && matches.some((candidate) => candidate.line === task.line)) return task.line;
  throw new Error('The task changed or could not be uniquely located. Refresh the timeline and try again.');
}

export function replaceLine(text: string, task: Task, replacement: string | null, successor?: string | null): string {
  const line = currentLine(text, task);
  // Keep original line endings, including mixed CRLF/LF and the final newline.
  const segments = text.match(/[^\n]*(?:\n|$)/g) ?? [];
  const newline = /\r?\n$/.exec(segments[line])?.[0] ?? '';
  if (replacement === null) segments.splice(line, 1);
  else {
    const next = successor ? parseTask(successor, 0) : null;
    const add = next && !parseTasks(text).some((candidate) =>
      candidate.title === next.title && fieldValue(candidate, 'repeat') === fieldValue(next, 'repeat') &&
      candidate.start && next.start && compareStamp(candidate.start, next.start) === 0 &&
      candidate.end && next.end && compareStamp(candidate.end, next.end) === 0,
    );
    const separator = newline || (text.includes('\r\n') ? '\r\n' : '\n');
    segments[line] = replacement + (add ? separator + successor : '') + newline;
  }
  return segments.join('');
}

export function insertTask(text: string, task: string, heading: string): string {
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const marker = heading.trim().replace(/^#+\s+/, '');
  const headingLine = marker ? lines.findIndex((line) => line.trim().replace(/^#+\s+/, '') === marker) : -1;
  if (headingLine >= 0) {
    let insertion = headingLine + 1;
    const rank = /^\s*(#{1,6})\s+/.exec(lines[headingLine])?.[1].length;
    while (insertion < lines.length) {
      const line = lines[insertion];
      const nextRank = /^\s*(#{1,6})\s+/.exec(line)?.[1].length;
      if (rank ? nextRank && nextRank <= rank : !parseTask(line, insertion)) break;
      insertion++;
    }
    while (insertion > headingLine + 1 && lines[insertion - 1].trim() === '') insertion--;
    lines.splice(insertion, 0, task);
    return lines.join(newline);
  }
  const suffix = text === '' || text.endsWith(newline + newline) ? '' : text.endsWith(newline) ? newline : newline + newline;
  const header = marker ? `${/^#+\s|^%%/.test(heading.trim()) ? heading.trim() : `## ${marker}`}${newline}` : '';
  return `${text}${suffix}${header}${task}${newline}`;
}
