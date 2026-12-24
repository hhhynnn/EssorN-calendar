import { calendarDate, dateKey } from '../time.ts';
import { matchesSnapshot, validRecord, type FocusRecord } from './records.ts';

export function duration(ms: number, zh: boolean) {
  const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60);
  if (ms > 0 && !s) return zh ? '不足 1 秒' : '<1s';
  return [h && h + (zh ? ' 时' : 'h'), m && m + (zh ? ' 分' : 'm'),
    (!h && !m || s % 60) && s % 60 + (zh ? ' 秒' : 's')].filter(Boolean).join(' ');
}

export function interval(row: FocusRecord) {
  const part = (time: number) => {
    const date = new Date(time);
    return dateKey(date) > row.day ? '24:00' : date.toTimeString().slice(0, 5);
  };
  return part(row.start) + '–' + part(row.end);
}

export function result(row: FocusRecord, zh: boolean) {
  if (row.completed) {
    const done = zh ? '已完成' : 'Completed';
    return done + (!row.overtime ? '' : zh ? '（含超时 ' + duration(row.overtime, zh) + '）' :
      ' (incl. ' + duration(row.overtime, zh) + ' overtime)');
  }
  if (row.overtime) return zh ? '跨天超时' : 'Overtime';
  if (row.continued) return zh ? '跨天继续' : 'Continued';
  return zh ? '提前结束' : 'Ended early';
}

// These optional local references link a pending timer snapshot to its diary number.
// Durations, completion and task names are always read from the Markdown itself.
export type FocusRefs = Record<number, {
  id: string; start: number; end: number; path?: string; line?: number;
}>;

function clock(time: number, day: string) {
  const date = new Date(time);
  return dateKey(date) > day ? '24:00:00' : date.toTimeString().slice(0, 8);
}

function exactDuration(ms: number, zh: boolean) {
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = ms % 60000 / 1000;
  return [h && h + (zh ? ' 小时' : 'h'), m && m + (zh ? ' 分钟' : 'm'),
    (!h && !m || s) && s + (zh ? ' 秒' : 's')].filter(Boolean).join(' ');
}

function formatRow(row: FocusRecord, zh: boolean, number: number) {
  const title = row.task?.title.replace(/[\r\n]+/g, ' ').replace(/[\\[\]*_`~#<>%|]/g, '\\$&')
    || (zh ? '未关联任务' : 'No task');
  const state = row.completed ? (zh ? '已完成' : 'Completed') : result(row, zh);
  const tag = (zh ? '专注#' : 'Focus#') + String(number).padStart(2, '0');
  return '- ' + clock(row.start, row.day) + '–' + clock(row.end, row.day) + ' · ' + title +
    (zh ? ' [时长:: ' : ' [Duration:: ') + exactDuration(row.ms, zh) +
    (zh ? '] [超时:: ' : '] [Overtime:: ') + exactDuration(row.overtime, zh) +
    (zh ? '] [状态:: ' : '] [Status:: ') + state + '] %%' + tag + '%%';
}

function parseDuration(value: string) {
  const parts = /^(?:(\d{1,2})(?:小时|时|h))?(?:(\d{1,4})(?:分钟|分|min|m))?(?:(\d{1,5}(?:\.\d{1,3})?)(?:秒|s))?$/i.exec(value);
  if (!parts || !value) return;
  const ms = Number(parts[1] ?? 0) * 3600000 + Number(parts[2] ?? 0) * 60000 + Math.round(Number(parts[3] ?? 0) * 1000);
  if (ms <= 90000000) return ms;
}

function timestamp(value: string, day: string, original?: number) {
  const [h, m, s = 0] = value.split(':').map(Number);
  // A Markdown preview has no reliable diary date. Use wall-clock offsets
  // there so local time zones and daylight saving cannot shift the range.
  if (!day) return ((h * 60 + m) * 60 + s) * 1000;
  const time = calendarDate(day).setHours(h, m, s, 0);
  return original !== undefined && Math.floor(original / 1000) * 1000 === time ? original : time;
}

const fields = new Map([['时长', 'duration'], ['超时', 'overtime'], ['状态', 'status'],
  ['duration', 'duration'], ['overtime', 'overtime'], ['status', 'status']]);
const states = new Map([['已完成', 'completed'], ['提前结束', 'early'], ['跨天继续', 'continued'], ['跨天超时', 'overtime'],
  ['completed', 'completed'], ['endedearly', 'early'], ['continued', 'continued'], ['overtime', 'overtime']]);
const compact = (s: string) => s.normalize('NFKC').replace(/[\s\u200b]+/gu, '').toLowerCase();

function firstField(body: string) {
  // Ignore field-like text inside escaped titles, even after whitespace
  // edits. A doubled trailing backslash belongs to the title itself.
  for (const match of body.matchAll(/[[［]([^[\]［］:：]+)[:：][\s\u200b]*[:：]/gu)) {
    if (!fields.has(compact(match[1]))) continue;
    const before = body.slice(0, match.index).replace(/[\s\u200b]+/gu, '');
    const slashes = /\\+$/.exec(before)?.[0].length ?? 0;
    if (slashes % 2 === 0) return match.index;
  }
}

function parseFields(line: string, day: string, number: number, ref?: FocusRefs[number]): FocusRecord | undefined {
  const dot = line.search(/[·•]/);
  if (dot < 0) return;
  const times = /^[-*+]((?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)[—–\-~至]((?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?|24:00(?::00)?)$/.exec(compact(line.slice(0, dot)));
  if (!times) return;
  const start = timestamp(times[1], day, ref?.start), end = timestamp(times[2], day, ref?.end);
  if (!Number.isFinite(start) || start > end) return;
  // Keep the task's original spelling and spaces. Only normalize the syntax around it.
  const body = line.slice(dot + 1);
  const boundary = firstField(body);
  if (boundary === undefined) return;
  const name = body.slice(0, boundary).replace(/^[\s\u200b]+|[\s\u200b]+$/gu, '')
    .replace(/\\([\s\u200b]*)([\\[\]*_`~#<>%|])/gu, '$1$2');
  if (!name) return;
  const values = new Map<string, string>();
  const syntax = compact(body.slice(boundary));
  const parts = syntax.slice(0, syntax.indexOf('%%'));
  let length = 0;
  for (const field of parts.matchAll(/\[([^[\]:]+)::([^[\]]+)\]/g)) {
    const key = fields.get(field[1]);
    if (!key || values.has(key)) return;
    length += field[0].length;
    values.set(key, field[2]);
  }
  if (length !== parts.length || values.size !== 3) return;
  const ms = parseDuration(values.get('duration')!), overtime = parseDuration(values.get('overtime')!);
  const state = states.get(values.get('status')!);
  if (!state || ms === undefined || overtime === undefined || overtime > ms ||
      (state === 'overtime' ? ms !== overtime : state !== 'completed' && overtime > 0)) return;
  const row: FocusRecord = { id: ref?.id ?? 'note-' + day + '-' + number, day, start, end, ms, overtime,
    completed: state === 'completed' };
  if (state === 'continued') row.continued = true;
  if (ref?.path || !['未关联任务', 'notask'].includes(compact(name))) {
    row.task = { title: name, path: ref?.path ?? '', line: ref?.line ?? -1 };
  }
  return row;
}

function parseLegacy(line: string) {
  const data = /^-.+%%ec-focus:([a-zA-Z0-9+/=]+)%%$/.exec(line.replace(/[\s\u200b]+/gu, ''))?.[1];
  if (!data) return;
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(data), c => c.charCodeAt(0))));
    if (validRecord(value)) return value;
  } catch { /* Preserve malformed or manually edited text. */ }
}

interface Entry { index: number; row: FocusRecord; number?: number }

// Ignore headings in front matter, examples and Obsidian comments.
function scan(lines: string[], day: string, refs: FocusRefs) {
  const rows = new Map<string, Entry>();
  const issues: number[] = [];
  let last = 0;
  let front = /^\uFEFF?---\s*$/.test(lines[0]);
  let fence = '', comment = false, section = -1, end = -1;
  lines.forEach((line, index) => {
    if (front) {
      if (index && /^(---|\.\.\.)\s*$/.test(line)) front = false;
      return;
    }
    if (fence) {
      if (line.trim().startsWith(fence) && !line.trim().replaceAll(fence[0], '')) fence = '';
      return;
    }
    if (!comment) {
      fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1] ?? '';
      if (fence) return;
      if (/^[\s\u200b]*[-*+－＊＋]/.test(line) && /[%％[［]/.test(line)) {
        const normalized = compact(line);
        if (normalized.includes('%%ec-focus:')) {
          const row = parseLegacy(line);
          if (row) {
            if (!day || row.day === day) rows.set(row.id, { index, row });
            return;
          }
        }
        if (/%%(?:专注|focus)#/.test(normalized) || (/\[(?:时长|duration)::/.test(normalized) && /\[(?:状态|status|超时|overtime)::/.test(normalized))) {
          const tag = /%%(?:专注|focus)#(\d{1,6})%%$/.exec(normalized);
          const number = Number(tag?.[1] ?? 0);
          last = Math.max(last, number);
          const row = number && normalized.indexOf('%%') === tag?.index && parseFields(line, day, number, refs[number]);
          if (!row || rows.has(row.id)) issues.push(index + 1);
          else rows.set(row.id, { index, row, number });
          return;
        }
      }
      const heading = /^ {0,3}#{1,6}\s+(.+?)\s*$/.exec(line)?.[1];
      if (heading) {
        if (section >= 0 && end < 0) end = index;
        if (section < 0 && /^(专注记录|Focus sessions)$/i.test(heading)) section = index;
      }
    }
    if ((line.match(/%%/g)?.length ?? 0) % 2) comment = !comment;
  });
  return { rows, issues, last, section, end: end < 0 ? lines.length : end, unclosed: !!(front || fence || comment) };
}

export function focusData(text: string, day: string, refs: FocusRefs = {}) {
  const { rows, issues } = scan(text.split(/\r?\n/), day, refs);
  return { rows: Array.from(rows.values(), item => item.row), issues };
}

export function readFocus(text: string, day: string, refs: FocusRefs = {}) {
  return focusData(text, day, refs).rows;
}

export interface FocusLine { range: string; detail: string; task?: string }

function briefDuration(ms: number, zh: boolean) {
  if (ms < 5000) {
    const value = ms && ms < 100 ? '<0.1' : String(Math.round(ms / 100) / 10);
    return value + (zh ? ' 秒' : 's');
  }
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600), m = Math.floor(total / 60) % 60, s = total % 60;
  return [h && h + (zh ? ' 时' : 'h'), m && m + (zh ? ' 分' : 'm'),
    s && String(s).padStart(h || m ? 2 : 1, '0') + (zh ? ' 秒' : 's')].filter(Boolean).join(' ');
}

// Keyed by physical line, including any blank lines. Invalid rows and
// duplicate numbers stay visible as source for correction.
export function focusNoteLines(text: string, zh: boolean) {
  const display = new Map<number, FocusLine>();
  const { rows } = scan(text.split(/\r?\n/), '', {});
  for (const { index, row } of rows.values()) {
    const time = (ms: number) => row.day ? clock(ms, row.day) :
      ms === 86400000 ? '24:00:00' : new Date(ms).toISOString().slice(11, 19);
    const start = time(row.start), end = time(row.end);
    const length = row.ms < 60000 || start.slice(0, 5) === end.slice(0, 5) ? 8 : 5;
    const range = start.slice(0, length) + '–' + end.slice(0, length);
    let detail = briefDuration(row.ms, zh);
    if (!row.completed) detail += ' · ' + result(row, zh);
    else if (row.overtime) detail += ' · ' + (zh ? '超时 ' : 'Overtime ') + briefDuration(row.overtime, zh);
    display.set(index, { range, detail, task: row.task?.title });
  }
  return display;
}

function numberedLine(row: FocusRecord, zh: boolean, number: number, refs: FocusRefs) {
  if (number > 999999) throw new Error(zh ? '专注编号超出范围。' : 'Focus number out of range.');
  refs[number] = { id: row.id, start: row.start, end: row.end, path: row.task?.path, line: row.task?.line };
  return formatRow(row, zh, number);
}

export function writeFocus(text: string, row: FocusRecord, zh: boolean, refs: FocusRefs = {}) {
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const { rows, last, section, end, unclosed } = scan(lines, row.day, refs);
  const present = rows.get(row.id) ?? [...rows.values()].find(item => matchesSnapshot(item.row, row));
  if (present) {
    if (present.row.ms > row.ms) return text;
    lines[present.index] = numberedLine(row, zh, present.number ?? last + 1, refs);
  } else {
    let pos = end;
    if (unclosed && pos === lines.length) throw new Error(zh ? '日记中有未闭合的属性、代码块或注释。' : 'Unclosed front matter, code block or comment in daily note.');
    while (pos > section + 1 && !lines[pos - 1].trim()) pos--;
    const add = section >= 0 ? [] : [...(pos ? [''] : []), zh ? '### 专注记录' : '### Focus sessions', ''];
    add.push(numberedLine(row, zh, last + 1, refs));
    if (pos === lines.length || lines[pos].trim()) add.push('');
    lines.splice(pos, 0, ...add);
    const first = section + 1;
    if (section >= 0 && (pos === first || [...rows.values()].some(item => item.index === first))) {
      lines.splice(first, 0, '');
    }
  }
  return lines.join(newline);
}

// Explicit migration only. Never rewrite history during an ordinary read.
export function convertLegacyFocus(text: string, day: string, zh: boolean, refs: FocusRefs) {
  const lines = text.split('\n');
  const before = scan(lines.map(line => line.replace(/\r$/, '')), day, refs);
  let number = before.last;
  const next = { ...refs };
  for (const entry of before.rows.values()) {
    if (entry.number) continue;
    const { row, index } = entry;
    lines[index] = numberedLine(row, zh, ++number, next) + (lines[index].endsWith('\r') ? '\r' : '');
  }
  if (number === before.last) return text;
  const converted = lines.join('\n');
  const after = scan(converted.split(/\r?\n/), day, next);
  if (after.rows.size !== before.rows.size || before.issues.length !== after.issues.length ||
    [...before.rows.values()].some(({ row }) => {
      const saved = after.rows.get(row.id)?.row;
      return !saved || saved.start !== row.start || saved.end !== row.end || saved.ms !== row.ms ||
        saved.overtime !== row.overtime || saved.completed !== row.completed || saved.task?.title !== row.task?.title ||
        saved.task?.path !== row.task?.path || saved.task?.line !== row.task?.line;
    })) throw new Error(zh ? '专注记录核对失败，日记未修改。' : 'Focus verification failed. Note unchanged.');
  Object.assign(refs, next);
  return converted;
}
