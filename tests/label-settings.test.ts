import assert from 'node:assert/strict';
import test from 'node:test';
import { draftLabel, editedLabel, labelIssue, newLabel, quickLabel, taskCardAppearance } from '../src/label-settings.ts';
import { parseTasks, taskTags } from '../src/markdown.ts';
import { palettes } from '../src/palettes.ts';
import { defaultLabels, findLabel, normalizeLabels, paletteFor } from '../src/settings.ts';

test('scheduled subtasks use the parent palette without inheriting its actual tag', () => {
  const project = editedLabel({ name: 'Project', palette: 'coral', original: defaultLabels(true)[0] });
  const labels = [project, ...defaultLabels(true).slice(1)];
  const [parent, child, checked, separate] = parseTasks([
    '- [ ] Project #会议 🛫 2026-12-25 📅 2026-12-29 %%ecn-tree%%',
    '    - [ ] Release 🛫 2026-12-28 10:15 📅 2026-12-28 11:00',
    '    - [x] Verify #学习 📅 2026-12-28',
    '- [ ] Release 📅 2026-12-28',
  ].join('\n'));
  assert.equal(taskCardAppearance(parent, labels).label, project);
  assert.deepEqual(taskCardAppearance(child, labels), { label: project, tag: undefined });
  assert.deepEqual(taskCardAppearance(checked, labels), { label: project, tag: '学习' });
  assert.equal(taskCardAppearance(separate, labels).label, undefined);
  assert.deepEqual(taskTags(child), []);
  assert.deepEqual(taskTags(checked), ['学习']);
  assert.equal(taskCardAppearance(checked, labels.slice(1)).label?.name, '学习');
  assert.equal(taskCardAppearance(child, []).label, undefined);
});

test('card colors follow the current tree and label settings, independent of note line numbers', () => {
  const custom = { name: 'Project', color: '#B01234' };
  const labels = [custom, ...defaultLabels(true)];
  const tree = (tag: string) => parseTasks([
    `- [ ] #任务 Parent 📅 2026-12-28 ${tag} %%ecn-tree%%`,
    '    - [ ] Middle #学习 %%ecn-tree%%',
    '        - [ ] Last 📅 2026-12-28',
  ].join('\n'));
  const [, middle, last] = tree('#Project');
  const [, other] = tree('');
  assert.equal(taskCardAppearance(middle, labels, '#任务').label, custom);
  assert.equal(taskCardAppearance(last, labels, '#任务').label, custom);
  assert.equal(taskCardAppearance(other, labels, '#任务').label?.name, '学习');
  assert.equal(taskCardAppearance(last, [{ ...custom, color: '#123456' }], '#任务').label?.color, '#123456');
});

test('the four legacy labels keep their original calendar colors in either language', () => {
  for (const chinese of [true, false]) {
    const labels = defaultLabels(chinese);
    assert.deepEqual(labels.map(label => paletteFor(label)?.light.stripe), ['#9B7BD8', '#618BDA', '#44AA98', '#DA945B']);
    const updated = labels.map(label => editedLabel(draftLabel(label)));
    assert.deepEqual(updated.map(label => label.palette), ['violet', 'blue', 'teal', 'apricot']);
    assert.deepEqual(normalizeLabels(updated), updated);
    assert.equal(findLabel(['daily'], updated), updated[3]);
    assert.equal(findLabel(['日常'], updated), updated[3]);
  }
});

test('renaming and recoloring keep all previous spellings without rewriting Markdown', () => {
  const old = defaultLabels(true)[0];
  const first = editedLabel({ ...draftLabel(old), name: '#同步会', palette: 'coral' });
  const second = editedLabel({ ...draftLabel(first), name: 'Weekly' });
  const labels = normalizeLabels(JSON.parse(JSON.stringify([second])))!;
  for (const raw of ['会议', 'Meeting', '同步会', 'weekly']) {
    const label = findLabel([raw], labels)!;
    assert.equal(label.name, 'Weekly');
    assert.equal(paletteFor(label)?.id, 'coral');
  }
  const restored = editedLabel({ ...draftLabel(second), name: '会议' });
  assert.deepEqual(restored.aliases, ['Weekly', '同步会', 'meeting']);
  assert.equal(old.name, '会议');
});

test('legacy custom colors are retained, including colors shared with a default', () => {
  for (const original of [{ name: 'Focus', color: '#B46A8A' }, { name: '会议', color: '#123456' }]) {
    const saved = editedLabel({ ...draftLabel(original), name: '日常' });
    assert.equal(saved.color, original.color);
    assert.equal(paletteFor(normalizeLabels([saved])![0]), undefined);
  }
  assert.equal(normalizeLabels([{ name: 'Work', color: '#121212', palette: 'unknown' }])![0].palette, 'custom');
});

test('the new label defaults to the first unused color and then a least used color', () => {
  const rows = defaultLabels(false).map(draftLabel);
  for (const expected of palettes.slice(4)) {
    const row = newLabel(rows);
    assert.equal(row.palette, expected.id);
    assert.equal(labelIssue(row, rows), 'empty');
    row.name = expected.en;
    rows.push(row);
  }
  assert.equal(newLabel(rows).palette, 'violet');
  rows.push(newLabel(rows));
  assert.equal(newLabel(rows).palette, 'blue');
});

test('validation rejects duplicated, historical and malformed names and accepts nested names', () => {
  const previous = editedLabel({ ...draftLabel(defaultLabels(false)[0]), name: 'Sync' });
  const row = newLabel([]);
  const rows = [draftLabel(previous), row];
  for (const name of ['#SYNC', 'meeting', '会议']) {
    row.name = name;
    assert.equal(labelIssue(row, rows), 'taken');
  }
  row.name = 'bad name';
  assert.equal(labelIssue(row, rows), 'invalid');
  row.name = '#项目/开发';
  assert.equal(labelIssue(row, rows), undefined);
});

test('all twelve palette pairs provide three distinct fills and readable title and time colors', () => {
  function luminance(color: string) {
    assert.match(color, /^#[0-9A-F]{6}$/);
    const samples = color.slice(1).match(/../g)!.map(hex => parseInt(hex, 16) / 255);
    return samples.reduce((total, v, i) =>
      total + [0.2126, 0.7152, 0.0722][i] * (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4), 0);
  }
  assert.equal(new Set(palettes.map(p => p.id)).size, 12);
  for (const p of palettes) for (const theme of ['light', 'dark'] as const) {
    const c = p[theme];
    assert.equal(new Set([c.wash, c.hover, c.done]).size, 3);
    for (const [bg, text] of [[c.wash, c.ink], [c.wash, c.time], [c.hover, c.ink], [c.hover, c.hoverTime],
      [c.done, theme === 'light' ? '#606E82' : '#A0AABE'], [c.done, theme === 'light' ? '#657184' : '#99A4B9']]) {
      const [dark, light] = [luminance(bg), luminance(text)].sort((a, b) => a - b);
      assert.ok((light + .05) / (dark + .05) >= 4.5, p.id + ' ' + theme + ' ' + text);
    }
  }
});


test('quick creation uses a free color and reuses prior names', () => {
  const labels = defaultLabels(true);
  const added = quickLabel(' #绩效 ', labels)!;
  assert.deepEqual(added, { name: '绩效', palette: 'coral', color: '#DD7773' });
  const renamed = editedLabel({ ...draftLabel(added), name: '年终自评' });
  assert.equal(quickLabel('绩效', [...labels, renamed]), renamed);
  assert.equal(quickLabel('next', [...labels, renamed])?.palette, 'rose');
  assert.equal(quickLabel('Meeting', labels), labels[0]);
  assert.equal(quickLabel('two words', labels), undefined);
  assert.equal(quickLabel('First', [])?.palette, 'violet');
});
