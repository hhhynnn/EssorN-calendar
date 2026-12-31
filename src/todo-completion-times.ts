import type { App } from 'obsidian';
import { fieldValue, isCancelled, isDone, type Task } from './markdown.ts';

// A date-only checkbox has no time of day. Remember observed transitions in
// vault-local storage without writing to the note or storing its text.
function key(task: Task) {
  let hash = 0;
  const text = task.continuation ? [task.raw, ...task.continuation].join('\n') : task.raw;
  for (let i = 0; i < text.length; i++) hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0;
  return hash + ':' + (task.duplicateLines?.indexOf(task.line) ?? 0);
}

export class TodoCompletionTimes {
  private times = new WeakMap<Task, number>();
  private last = 0;

  get(task: Task) { return this.times.get(task); }

  update(app: App, path: string, before: Task[] | undefined, tasks: Task[]) {
    const done = tasks.filter(t => t.parentLine === undefined && isDone(t.status));
    if (!done.length && !before?.some(t => this.times.has(t))) return;
    const storageKey = 'essorn-calendar:todo-times:v1:' + path;
    const previous = new Map(before?.map(t => [t.line, t]));
    const known = new Map<string, number>();
    const existing = new Set<string>();
    for (const task of before ?? []) {
      if (task.parentLine !== undefined || !isDone(task.status)) continue;
      const id = key(task);
      existing.add(id);
      const time = this.times.get(task);
      if (time) known.set(id, time);
    }
    if (!before) {
      try {
        const saved: unknown = app.loadLocalStorage?.(storageKey);
        if (saved && typeof saved === 'object') {
          for (const [id, time] of Object.entries(saved)) {
            if (typeof time === 'number' && Number.isSafeInteger(time) && time > 0 && time <= Date.now() + 1000) {
              known.set(id, time);
              this.last = Math.max(this.last, time);
            }
          }
        }
      } catch { /* The note's completion date remains available. */ }
    }
    const next = new Map<string, number>();
    for (const task of done) {
      const id = key(task);
      const prior = previous.get(task.line);
      let time = known.get(id);
      if (prior && prior.parentLine === undefined && !isCancelled(prior)) {
        // Two identical tasks can trade their occurrence numbers when one
        // is checked. Prefer the actual checkbox transition on that line.
        if (prior.raw === task.raw) {
          time = this.times.get(prior);
        } else if (!isDone(prior.status) && (prior.title === task.title || !existing.has(id))) {
          time = this.last = Math.max(Date.now(), this.last + 1);
        } else if (!existing.has(id) && fieldValue(prior, 'completion') === fieldValue(task, 'completion')) {
          time = this.times.get(prior);
        }
      }
      if (time) {
        this.times.set(task, time);
        next.set(id, time);
      }
    }
    if (!before || (known.size === next.size && [...next].every(([id, time]) => known.get(id) === time))) return;
    try { app.saveLocalStorage?.(storageKey, next.size ? Object.fromEntries(next) : null); }
    catch (error) { console.warn('EssorN Calendar could not persist completion times.', error); }
  }
}
