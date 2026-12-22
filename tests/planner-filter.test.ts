import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTask } from '../src/markdown.ts';
import { PlannerFilter, uncategorized } from '../src/planner-filter.ts';
import { defaultLabels } from '../src/settings.ts';

const labels = defaultLabels(true);
const first = '2026-12-21', last = '2026-12-23';
const entries = [
  '- [ ] Sprint #会议 🛫 2026-12-19 📅 2026-12-28',
  '- [x] Review #Meeting 🛫 2026-12-21 23:45 📅 2026-12-22 00:30',
  '- [ ] Test #任务 🛫 2026-12-22 10:00 📅 2026-12-22 11:00',
  '- [ ] Unknown #other 📅 2026-12-23',
  '- [x] No label 📅 2026-12-21',
  '- [-] Cancelled #任务 📅 2026-12-21',
  '- [ ] Later #学习 📅 2026-12-24',
].map((raw, line) => {
  const task = parseTask(raw, line);
  assert.ok(task);
  return { path: 'daily.md', task };
});

test('category selection starts with all tasks and distinguishes none from all', () => {
  const f = new PlannerFilter();
  f.load(entries, labels);
  assert.equal(f.size, undefined);
  assert.equal(f.filtered().spans.length, 4);
  f.toggle(f.keys);
  assert.equal(f.size, 0);
  assert.equal(f.filtered().spans.length, 0);
  assert.equal(f.filtered().timed.size, 0);
  f.load(entries, labels);
  assert.equal(f.size, 0);
  f.toggle(f.keys);
  assert.equal(f.size, undefined);
  assert.equal(f.filtered().timed.get('2026-12-22')?.length, 2);
});

test('Only replaces selection, additional categories combine, and search bulk changes stay scoped', () => {
  const f = new PlannerFilter();
  f.load(entries, labels);
  f.only('会议');
  assert.equal(f.single, '会议');
  assert.deepEqual(f.filtered().spans.map(s => s.entry), [entries[0]]);
  assert.deepEqual(f.filtered().timed.get(first), [entries[1]]);
  f.toggle(['任务']);
  assert.equal(f.single, undefined);
  assert.equal(f.filtered().timed.get('2026-12-22')?.length, 2);
  f.toggle(['任务', '日常']);
  assert.equal(f.size, 3);
  f.toggle(['任务', '日常']);
  assert.equal(f.single, '会议');
  f.only(uncategorized);
  assert.equal(f.filtered().timed.size, 0);
  assert.deepEqual(f.filtered().spans.map(s => s.entry), [entries[4], entries[3]]);
});

test('visible counts ignore category exclusions and count overnight and multi-day tasks only once', () => {
  const f = new PlannerFilter();
  f.load(entries, labels);
  f.only('任务');
  assert.deepEqual(f.counts(first, last, false), new Map([['会议', 2], ['任务', 1], [uncategorized, 2]]));
  assert.deepEqual(f.counts(first, last, true), new Map([['会议', 1], [uncategorized, 2]]));
  f.status = 'pending';
  assert.deepEqual(f.counts(first, last, false), new Map([['会议', 1], ['任务', 1], [uncategorized, 1]]));
  f.status = 'done';
  assert.deepEqual(f.counts(first, last, false), new Map([['会议', 1], [uncategorized, 1]]));
  assert.deepEqual(f.counts('2026-12-22', last, false), new Map([['会议', 1]]));
  assert.deepEqual(f.counts(first, last, true), new Map([[uncategorized, 1]]));
});

test('all includes new labels, a selected renamed label follows its alias, and removal restores all', () => {
  const f = new PlannerFilter();
  f.load(entries, labels);
  const other = { name: 'other', color: '#ff0000' };
  f.load(entries, [...labels, other]);
  assert.equal(f.includes('other'), true);
  f.only('other');
  f.load(entries, [...labels, { ...other, name: '新分类', aliases: ['other'] }]);
  assert.equal(f.single, '新分类');
  assert.deepEqual(f.filtered().spans.map(s => s.entry), [entries[3]]);
  f.load(entries, labels);
  assert.equal(f.size, undefined);
  assert.equal(f.filtered().spans.length, 4);
});
