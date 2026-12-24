import { dateKey, type DateKey } from '../time.ts';

export interface FocusTask { title: string; path: string; line: number }
export interface FocusRecord {
  id: string;
  day: DateKey;
  start: number;
  end: number;
  ms: number;
  overtime: number;
  completed: boolean;
  continued?: boolean;
  task?: FocusTask;
}

export function validTask(task: unknown): task is FocusTask {
  const value = task as FocusTask;
  return !!value && typeof value.title === 'string' && typeof value.path === 'string' && Number.isSafeInteger(value.line);
}

export function validRecord(value: unknown): value is FocusRecord {
  const row = value as FocusRecord;
  return !!row && typeof row.id === 'string' && /^[a-z0-9-]+$/i.test(row.id) &&
    typeof row.day === 'string' && /^\d{4}-\d\d-\d\d$/.test(row.day) &&
    [row.start, row.end, row.ms, row.overtime].every(Number.isSafeInteger) &&
    row.start <= row.end && row.ms >= 0 && row.ms <= row.end - row.start &&
    row.overtime >= 0 && row.overtime <= row.ms && typeof row.completed === 'boolean' &&
    (row.task === undefined || validTask(row.task));
}

// If the app closed between saving the note and its local link, recover that
// snapshot from the displayed start and the work completed before overtime.
export function matchesSnapshot(saved: FocusRecord, live: FocusRecord) {
  const title = (row: FocusRecord) => row.task?.title.replace(/[\s\u200b]+/gu, '');
  return saved.id.startsWith('note-' + live.day + '-') &&
    saved.start === Math.floor(live.start / 1000) * 1000 && title(saved) === title(live) &&
    saved.completed === live.completed && saved.ms - saved.overtime === live.ms - live.overtime;
}

// A row is a single local day's part of a round. Pauses leave gaps in the interval.
export class FocusLog {
  task?: FocusTask;
  current?: FocusRecord;
  pending: FocusRecord[];
  constructor(saved?: Partial<FocusLog>) {
    if (validTask(saved?.task)) this.task = saved.task;
    if (validRecord(saved?.current)) this.current = saved.current;
    this.pending = Array.isArray(saved?.pending) ? saved.pending.filter(validRecord) : [];
  }

  private at(time: number) {
    const day = dateKey(new Date(time));
    if (this.current && this.current.day !== day) this.end(true);
    return this.current ??= {
      day, id: crypto.randomUUID(), start: time, end: time, ms: 0, overtime: 0,
      completed: false, task: this.task,
    };
  }

  advance(from: number, to: number, deadline: number) {
    while (from < to) {
      const row = this.at(from);
      const tomorrow = new Date(from);
      tomorrow.setHours(24, 0, 0, 0);
      const end = Math.min(to, tomorrow.getTime());
      row.ms += end - from;
      row.overtime += Math.max(0, end - Math.max(from, deadline));
      row.end = end;
      from = end;
      if (end === tomorrow.getTime()) this.end(true);
    }
  }

  complete(time: number) {
    const row = this.at(time);
    row.completed = true;
    this.queue(row);
  }

  end(continued = false) {
    if (!this.current) return;
    this.queue({ ...this.current, continued });
    this.current = undefined;
  }

  private queue(row: FocusRecord) {
    this.pending = this.pending.filter(old => old.id !== row.id);
    this.pending.push({ ...row });
  }

  rows(day: DateKey, saved: FocusRecord[]) {
    const rows = new Map(saved.map(row => [row.id, row]));
    const merge = (row: FocusRecord) => {
      if (row.day !== day) return;
      if (!rows.has(row.id)) {
        const snapshot = saved.find(item => rows.has(item.id) && matchesSnapshot(item, row));
        if (snapshot) rows.delete(snapshot.id);
      }
      rows.set(row.id, row);
    };
    for (const row of this.pending) merge(row);
    if (this.current) merge(this.current);
    return [...rows.values()].sort((a, b) => a.start - b.start);
  }
}

export function totals(rows: FocusRecord[]) {
  let ms = 0, count = 0;
  for (const row of rows) {
    ms += row.ms;
    if (row.completed) count++;
  }
  return { ms, count };
}
