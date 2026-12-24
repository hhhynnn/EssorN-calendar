import assert from 'node:assert/strict';
import test from 'node:test';
import { EditorState, Transaction, type TransactionSpec } from '@codemirror/state';
import { parseTasks } from '../src/markdown.ts';
import { checkboxTransaction } from '../src/note-checkbox.ts';

const now = new Date(2026, 11, 31, 17, 30);
const filter = EditorState.transactionFilter.of(tr => checkboxTransaction(tr, now));
function editor(doc: string) {
  return EditorState.create({ doc, extensions: [filter] });
}
function toggle(doc: string, row = 1, options: TransactionSpec = {}) {
  const state = editor(doc);
  const line = state.doc.line(row);
  const at = line.from + line.text.indexOf('[') + 1;
  const insert = line.text[at - line.from] === ' ' ? 'x' : ' ';
  return state.update({ changes: { from: at, to: at + 1, insert }, ...options }).newDoc.toString();
}

test('a checkbox and its date are a single reversible edit, before linked documents and block IDs', () => {
  const text = '- [ ] 发布计划 🛫 2026-12-31 14:45 📅 2026-12-31 15:15 %%ecn-doc%% [[项目]] ^plan';
  const state = editor(text);
  const tr = state.update({ changes: { from: 3, to: 4, insert: 'x' }, selection: { anchor: 4 } });
  const done = tr.newDoc.toString();
  assert.equal(done, text.replace('[ ]', '[x]').replace(' %%', ' ✅ 2026-12-31 %%'));
  assert.equal(tr.newSelection.main.head, 4);
  assert.equal(toggle(done), text);
  const undone = tr.state.update({ changes: tr.changes.invert(state.doc), userEvent: 'undo' });
  assert.equal(undone.newDoc.toString(), text);
  assert.equal(undone.state.update({ changes: tr.changes, userEvent: 'redo' }).newDoc.toString(), done);
});

test('timed repeats use the completion day, copy the description, keep times and stop at the limit', () => {
  const raw = '- [ ] 复盘 🛫 2026-12-24 13:45 📅 2026-12-24 14:30 🔁 every day when done for 2 times';
  const text = raw + '  \n  描述\n尾行';
  const done = toggle(text);
  const next = raw.replaceAll('2026-12-24', '2027-01-01').replace('2 times', '1 time');
  assert.equal(done, raw.replace('[ ]', '[x]') + ' ✅ 2026-12-31  \n  描述\n' + next + '  \n  描述\n尾行');
  assert.equal(toggle(toggle(done)), done);
  assert.equal(parseTasks(toggle(done, 3)).length, 2);
});

test('checking a date-only recurrence twice does not duplicate a successor or mix it with another parent', () => {
  for (const icon of ['📅', '🛫', '⏳']) {
    const line = '- [ ] Review ' + icon + ' 2026-12-31 🔁 every day';
    const done = toggle(line);
    assert.match(done, /\n- \[ \] Review .+ 2027-01-01/);
    assert.equal(toggle(toggle(done)), done);
  }
  const a = '- [ ] A 📅 2026-12-31 %%ecn-tree%%\n    - [ ] Review 📅 2026-12-31 🔁 every day';
  const b = '- [ ] B 📅 2027-01-01 %%ecn-tree%%\n    - [ ] Review 📅 2027-01-01 🔁 every day';
  const changed = toggle(a + '\n' + b, 2);
  const items = parseTasks(changed);
  assert.equal(items[0].children?.length, 2);
  assert.equal(items[0].status, ' ');
  assert.equal(items[0].end?.date, '2027-01-01');
  assert.ok(changed.endsWith(b));
});

test('finishing the last child repeats the parent and reopens the next checklist', () => {
  const body = '- [ ] 家庭 📅 2026-12-31 🔁 every week %%ecn-tree%%\n    - [x] 甲 ✅ 2026-12-30\n    - [ ] 乙';
  const done = toggle(body, 3);
  const items = parseTasks(done);
  assert.deepEqual(items.map(t => t.status), ['x', 'x', 'x', ' ', ' ', ' ']);
  assert.ok(items[0].raw.includes('✅ 2026-12-31'));
  assert.ok(items[2].raw.includes('✅ 2026-12-31'));
  assert.equal(items[3].end?.date, '2027-01-07');
  assert.equal(items[3].children?.length, 2);
  assert.equal(toggle(toggle(done, 3), 3), done);
});

test('two selected checkboxes on identical lines are handled independently, with existing field style', () => {
  const raw = '- [ ] Test [due:: 2026-12-29]';
  const state = editor(raw + '\n' + raw);
  const changes = [1, 2].map(i => ({ from: state.doc.line(i).from + 3, to: state.doc.line(i).from + 4, insert: 'X' }));
  const done = raw.replace('[ ]', '[X]') + ' [completion:: 2026-12-31]';
  assert.equal(state.update({ changes }).newDoc.toString(), done + '\n' + done);
  assert.equal(toggle(done), raw);
});

test('no automatic edits inside frontmatter, comments, fences, or during paste, sync and history replay', () => {
  const line = '- [ ] Example 📅 2026-12-24 🔁 every week';
  for (const wrapper of ['---', '%%', '~~~']) {
    const text = wrapper + '\n' + line + '\n' + wrapper;
    assert.equal(toggle(text, 2), text.replace('[ ]', '[x]'));
  }
  for (const options of [
    { userEvent: 'input.paste' }, { userEvent: 'undo' }, { userEvent: 'redo' },
    { annotations: Transaction.remote.of(true) }, { annotations: Transaction.addToHistory.of(false) },
  ]) assert.equal(toggle(line, 1, options), line.replace('[ ]', '[x]'));
  const pasted = line.replace('[ ]', '[x]').replace('Example', 'Changed');
  assert.equal(editor(line).update({changes: { from: 0, to: line.length, insert: pasted }}).newDoc.toString(), pasted);
  assert.equal(toggle('- [-] Canceled'), '- [ ] Canceled');
});
