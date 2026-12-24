import assert from 'node:assert/strict';
import test from 'node:test';
import { changeStatus, editTaskFields, editorTaskDescription, fieldValue, nextTaskLine, parseTask, parseTasks,
  replaceLine, taskTags, type Task } from '../src/markdown.ts';
import { addDocument, removeDocuments, taskDocuments } from '../src/task-documents.ts';
import { displayTaskTitle } from '../src/task-title.ts';
import { slotOn } from '../src/slots.ts';

const day = '2026-12-24';
const doc = '活动/读书节策划案.md';
const parsed = (text: string) => parseTask(text, 0)!;
const link = (task: Task, path = doc) => parsed(addDocument(task, path));

test('document links stay distinct from title links, comments, labels, block IDs and legacy slots', () => {
  const orig = parsed('- [ ] 🎯 Review [[Notes|proposal]] #会议 📅 2026-12-24 %%ecn-slot 2026-12-24 09:00-10:00%% %%context%% ^ref');
  assert.deepEqual(taskDocuments(orig), []);
  const other = '归档/读书节策划案.md';
  const linked = link(link(orig), other);
  assert.deepEqual(taskDocuments(linked), [other, doc]);
  assert.equal(addDocument(linked, doc), linked.raw);
  assert.equal(linked.title, orig.title);
  assert.deepEqual(taskTags(linked), ['会议']);
  assert.deepEqual(slotOn(linked, day), slotOn(orig, day));
  assert.equal(displayTaskTitle(linked), displayTaskTitle(orig));
  for (const titleOnly of [true, false]) {
    assert.equal(editorTaskDescription(linked, '🎯', titleOnly), editorTaskDescription(orig, '🎯', titleOnly));
  }
  assert.ok(linked.raw.endsWith(' ^ref'));
  assert.equal(removeDocuments(linked, [other]), link(orig).raw);
  assert.equal(removeDocuments(linked, [other, doc]), orig.raw);
});

test('a link leaves line endings, the description, and the surrounding task tree intact', () => {
  const text = 'begin\r\n- [ ] Parent %%ecn-tree%%\r\n    - [ ] Child  \r\n      See [[Notes]]\r\n    - [ ] Sibling\nend';
  const child = parseTasks(text)[1];
  const updated = replaceLine(text, child, addDocument(child, doc));
  assert.equal(updated, text.replace('Child', 'Child %%ecn-doc%% [[活动/读书节策划案.md]]'));
  const [root, linked] = parseTasks(updated);
  assert.equal(root.children?.length, 2);
  assert.deepEqual(linked.continuation, ['See [[Notes]]']);
  assert.deepEqual(taskDocuments(root), []);
  assert.deepEqual(taskDocuments(linked), [doc]);
  assert.equal(replaceLine(updated, linked, removeDocuments(linked, [doc])), text);
});

test('saving edits can unlink one file while preserving other links and recurring task fields', () => {
  const orig = parsed('- [ ] Write [due:: 2026-12-24] [repeat:: every day] %%other%%');
  const linked = link(link(orig), 'Map.pdf');
  const edit = editTaskFields(linked, {title: 'Write', editorDescription: 'Read', removedDocuments: [doc],
    status: ' ', start: null, end: orig.end}, day);
  assert.equal(edit, '- [ ] Read [due:: 2026-12-24] [repeat:: every day] %%ecn-doc%% [[Map.pdf]] %%other%%');
  const done = parsed(changeStatus(parsed(edit), 'x', day));
  assert.deepEqual(taskDocuments(done), ['Map.pdf']);
  assert.equal(fieldValue(done, 'repeat'), 'every day');
  const next = parsed(nextTaskLine(done, {date: day, minute: 500})!);
  assert.equal(next.end?.date, '2026-12-25');
  assert.deepEqual(taskDocuments(next), ['Map.pdf']);
});

test('paths with reserved characters and Obsidian rewrites round trip without changing the task', () => {
  const orig = parsed('- [ ] Test');
  for (const path of ['项目一/方案 #2 [附录] (100%).md', 'Docs/📅 2027-01-01.md', 'folder/新 文档.md', 'book.pdf', '资料/A%%B.md']) {
    const saved = link(orig, path);
    assert.equal(saved.title, orig.title);
    assert.deepEqual(taskDocuments(saved), [path]);
    assert.equal(removeDocuments(saved, [path]), orig.raw);
  }
  const renamed = parsed('- [ ] Test %%ecn-doc%% [[Renamed|旧名]] %%ecn-doc%% [笔记](Notes%20A.md) ^keep');
  assert.deepEqual(taskDocuments(renamed), ['Renamed', 'Notes A.md']);
  assert.equal(removeDocuments(renamed, ['Renamed', 'Notes A.md']), '- [ ] Test ^keep');
  assert.throws(() => addDocument(orig, 'abc\n- [ ] other task'));
});
