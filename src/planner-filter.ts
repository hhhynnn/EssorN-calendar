import { activeSlots, type Entry } from './layout.ts';
import { taskTags } from './markdown.ts';
import { matchesStatus, type Completion, type TaskIndex } from './month-layout.ts';
import { indexTasks } from './parallel-layout.ts';
import { findLabel, type TimelineLabel } from './settings.ts';
import type { DateKey } from './time.ts';

export const uncategorized = '#';

export class PlannerFilter {
  status: Completion = 'all';
  labels: TimelineLabel[] = [];
  private source = indexTasks([]);
  private prefix?: string;
  private categories = new WeakMap<Entry, string>();
  // Undefined follows all labels, including newly added labels. An empty set matches nothing.
  private selected?: Set<string>;

  get keys() { return [...this.labels.map(label => label.name), uncategorized]; }
  get size() { return this.selected?.size; }
  get single() { return this.selected?.size === 1 ? [...this.selected][0] : undefined; }
  includes(key: string) { return this.selected?.has(key) ?? true; }

  load(entries: Entry[], labels: TimelineLabel[], prefix?: string) {
    this.source = indexTasks(entries);
    this.labels = labels;
    this.prefix = prefix;
    this.categories = new WeakMap();
    if (this.selected?.size) {
      const updated = new Set<string>();
      for (const key of this.selected) {
        const name = key === uncategorized ? key : findLabel([key], labels)?.name;
        if (name) updated.add(name);
      }
      this.selected = updated.size && updated.size < this.keys.length ? updated : undefined;
    }
  }

  toggle(keys: string[]) {
    const next = new Set(this.selected ?? this.keys);
    const remove = keys.every(key => next.has(key));
    for (const key of keys) {
      if (remove) next.delete(key);
      else next.add(key);
    }
    this.selected = next.size === this.keys.length ? undefined : next;
  }

  only(key: string) {
    this.selected = this.keys.length === 1 ? undefined : new Set([key]);
  }

  accepts(entry: Entry) { return this.includes(this.category(entry)); }

  private category(entry: Entry) {
    let key = this.categories.get(entry);
    if (!key) {
      key = findLabel(taskTags(entry.task, this.prefix), this.labels)?.name ?? uncategorized;
      this.categories.set(entry, key);
    }
    return key;
  }

  filtered(): TaskIndex {
    if (!this.selected) return this.source;
    const timed: TaskIndex['timed'] = new Map();
    for (const [day, entries] of this.source.timed) {
      const matches = entries.filter(entry => this.includes(this.category(entry)));
      if (matches.length) timed.set(day, matches);
    }
    return { timed, spans: this.source.spans.filter(span => this.includes(this.category(span.entry))) };
  }

  // Count before category filtering. Overnight tasks and multi-day bars count once.
  counts(first: DateKey, last: DateKey, allDayOnly: boolean) {
    const visible = new Set<Entry>();
    for (const span of this.source.spans) {
      if (span.first <= last && span.last >= first) visible.add(span.entry);
    }
    if (!allDayOnly) {
      for (const [day, entries] of this.source.timed) {
        if (day >= first && day <= last) for (const entry of entries) visible.add(entry);
      }
    }
    const counts = new Map<string, number>();
    for (const entry of visible) {
      if (!matchesStatus(entry, this.status) && (allDayOnly || !activeSlots(entry).some(slot =>
        first <= slot.date && slot.date <= last && matchesStatus({ ...entry, slot }, this.status)))) continue;
      const key = this.category(entry);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }
}
