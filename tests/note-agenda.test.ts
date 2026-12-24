import assert from 'node:assert/strict';
import test from 'node:test';
import { EditorSelection, EditorState, Transaction, type TransactionSpec } from '@codemirror/state';
import { changeStatus, parseTasks, replaceLine, taskLines } from '../src/markdown.ts';
import { continueNoteTask, descriptionStart, insertDescription, noteParts, noteTasks, scheduleChange, titleBounds } from '../src/note-agenda.ts';
import { timedSchedule } from '../src/todos.ts';

const span = '🛫 2026-12-24 09:15 📅 2026-12-24 09:45';
const link = '%%ecn-doc%% [[项目/发布清单.md]]';
const parent = '- [ ] 准备发布 #工作 ' + span + ' %%ecn-tree%%';
const tree = [parent, '    - [x] 校对 ✅ 2026-12-24', '    - [ ] 检查 %%ecn-tree%%', '        - [ ] 核对名单'].join('\n');
const parts = (text: string) => noteParts(parseTasks(text)[0]);

test('only the metadata ranges are replaced, leaving the original Markdown, tags and hard breaks editable', () => {
  const text = '- [x] **评审** #协作 ' + span + ' #发布 ✅ 2026-12-24 ' + link + ' ^id  \n  描述';
  const task = parseTasks(text)[0];
  const ranges = noteParts(task);
  assert.deepEqual(ranges.map(p => [text.slice(p.from,p.to),p.label]), [
    [span,'09:15–09:45'],['✅ 2026-12-24',''],[link,'发布清单'],
  ]);
  const { from, to } = titleBounds(task);
  assert.equal(text.slice(from,to),'**评审**');
  assert.equal(task.continuation?.[0],'描述');
  assert.equal(ranges[2].detail, '项目/发布清单.md');
  assert.equal(parts(tree).at(-1)?.label,'1/2');
});

test('document aliases, encoded paths, multiple files and local IDs are kept separate', () => {
  const first = '%%ecn-doc%% [[资料/计划.md|项目计划]]';
  const second = '%%ecn-doc%% [📄](files/Release%20%231.md)';
  const text = '- [ ] [[文档]] ' + first + ' ' + second + ' %%备注%% ^block';
  assert.deepEqual(parts(text).map(p => [text.slice(p.from,p.to),p.label,p.detail]), [
    [first,'项目计划','资料/计划.md'],[second,'Release #1','files/Release #1.md'],
  ]);
});

test('a time range ending at midnight, cross-year dates, dataview and non-adjacent suffixes', () => {
  assert.equal(parts('- [ ] 夜间 🛫 2026-12-24 23:30 📅 2026-12-25 00:00')[0].label,'23:30–24:00');
  assert.equal(parts('- [ ] 跨天 🛫 2026-12-24 📅 2026-12-26')[0].label,'12/24–12/26');
  assert.equal(parts('- [ ] 存档 🛫 2026-12-31 📅 2027-01-02')[0].label,'2026/12/31–2027/01/02');
  assert.equal(parts('- [ ] 评审 [start:: 2026-12-24 10:00] [due:: 2026-12-24 10:30]')[0].label,'10:00–10:30');
  const text = '- [ ] 评审 🛫 2026-12-24 #紧急 附注 📅 2026-12-25 #工作';
  assert.deepEqual(parts(text).map(p => text.slice(p.from,p.to)),['🛫 2026-12-24','📅 2026-12-25']);
});

test('ordinary tasks, inline code, invalid dates and unrelated comments are not decorated', () => {
  for (const title of ['任务 #日常','任务 [[资料]] %%注释%%','标题 `示例 📅 2026-12-24 `', '测试 🛫 2026-02-31', '备忘 ✅ 2026-12-24']) {
    assert.deepEqual(parts('- [ ] ' + title),[]);
  }
});

test('a viewport inside a fence stays plain and the last visible parent includes off-screen subtasks', () => {
  const {doc} = EditorState.create({doc: ['~~~md', parent, '~~~', tree, parent].join('\n')});
  assert.equal(noteTasks(doc,1,1).size,0);
  const view = noteTasks(doc,3,3);
  assert.equal(noteParts(view.get(3)!).at(-1)?.label,'1/2');
  assert.equal(view.get(3)?.duplicateLines,undefined);
  assert.deepEqual(noteTasks(doc).get(3)?.duplicateLines,[3,7]);
});

test('adjusting a legacy slot only changes its allocation, not the all-day dates', () => {
  const text = '- [ ] 发布 🛫 2026-12-22 📅 2026-12-26 %%ecn-slot 2026-12-24 09:00-10:00%%';
  const task = parseTasks(text)[0];
  const change = scheduleChange(text, task, {slot:'2026-12-24', range:{start:600,end:660}})!;
  assert.equal(EditorState.create({doc:text}).update({changes:change}).newDoc.toString(),
    text.replace('09:00-10:00','10:00-11:00'));
});

const filter = EditorState.transactionFilter.of(continueNoteTask);
function split(text: string, pos: number, prefix = '- [ ] ', options: TransactionSpec = {}) {
  const state = EditorState.create({ doc:text, selection:{anchor:pos}, extensions:[filter] });
  const space = text.slice(pos).match(/^[ \t]*/)?.[0] ?? '';
  // Obsidian may replace the preceding character while consuming the space.
  const tr = state.update({ changes:{from:pos - 1, to:pos + space.length, insert:text[pos-1] + '\n' + prefix},
    selection:{anchor:pos + 1 + prefix.length}, userEvent:'input.type', ...options });
  assert.equal(tr.state.update({changes:tr.changes.invert(state.doc),userEvent:'undo'}).newDoc.toString(), text);
  return tr;
}

test('native checkbox continuation after the title or tag retains schedule, docs and completion on the original row', () => {
  const line = '- [x] 评审 #协作 ' + span + ' ✅ 2026-12-24 ' + link;
  for (const pos of [line.indexOf(' #'),line.indexOf(' 🛫'),line.indexOf('🛫'),line.length]) {
    const tr = split(line + '\n后文',pos);
    assert.equal(tr.newDoc.toString(),line + '\n- [ ] \n后文');
    assert.equal(tr.newSelection.main.head,line.length + 7);
  }
  const nested = '    * [ ] 校对 ' + span;
  assert.equal(split(nested,nested.indexOf(' 🛫'),'    * [ ] ').newDoc.toString(), nested + '\n    * [ ] ');
});

test('new sibling follows the entire description or checklist, including nested children', () => {
  const desc = '- [ ] 评审 ' + span + '  \n  说明  \n  第二行';
  for (const block of [tree,desc]) {
    for (const pos of [block.indexOf(' 🛫'),block.indexOf('\n')]) {
      const tr = split(block + '\n- [ ] 下一个',pos,'    - [ ] ');
      assert.equal(tr.newDoc.toString(), block + '\n- [ ] \n- [ ] 下一个');
      assert.equal(tr.newSelection.main.head,block.length + 7);
    }
  }
});

test('do not take over native edits inside text, selections, source fields, fenced examples, IME or paste', () => {
  const line = '- [ ] 评审 ' + span, pos = line.indexOf(' 🛫');
  for (const options of [
    {userEvent:'input.paste'}, {userEvent:'input.type.compose'}, {userEvent:'input.drop'},
    {userEvent:'undo'}, {userEvent:'redo'}, {annotations:Transaction.remote.of(true)},
    {annotations:Transaction.addToHistory.of(false)},
  ]) assert.equal(split(line,pos,'- [ ] ',options).newDoc.toString(),'- [ ] 评审\n- [ ] ' + span);
  assert.equal(split(line,pos,'  ').newDoc.toString(),'- [ ] 评审\n  ' + span);
  assert.equal(split(line,pos-1).newDoc.toString(),'- [ ] 评\n- [ ] 审 ' + span);
  assert.ok(split(line,line.indexOf(' 09:15')).newDoc.toString().includes('\n- [ ] 09:15'));
  for (const marker of ['~~~','%%','---']) {
    const text = marker + '\n' + line + '\n' + marker;
    assert.ok(split(text,text.indexOf(' 🛫')).newDoc.toString().includes('\n- [ ] ' + span));
  }
  const state = EditorState.create({ doc:line, selection:EditorSelection.range(pos-1,pos), extensions:[filter] });
  const tr = state.update({ ...state.replaceSelection('\n- [ ] '), userEvent:'input.type' });
  assert.equal(tr.newDoc.toString(),'- [ ] 评\n- [ ]  ' + span);
});

test('changing a time is one reversible buffer edit, even on duplicate lines with links and descriptions', () => {
  const row = '- [ ] 临时改名 ' + span + ' ' + link + '  \n  描述';
  const text = row + '\n' + row;
  const task = parseTasks(text)[1];
  const change = scheduleChange(text,task,timedSchedule('2026-12-24',{start:600,end:660}))!;
  const state = EditorState.create({doc:text});
  const tr = state.update({changes:change});
  assert.equal(tr.newDoc.toString(),row + '\n' + row.replace('09:15','10:00').replace('09:45','11:00'));
  assert.equal(tr.changes.invert(state.doc).apply(tr.newDoc).toString(),text);
  assert.equal(scheduleChange(text,task,task),undefined);
});

test('handwritten // descriptions work without hard breaks, including nested tasks, empty rows and plain checkboxes', () => {
  const text = [parent, '  // 第一行', '  //', '  //第二行 **说明**', '    - [ ] 子任务',
    '      // 内层', '      // 下一行', '    - [x] 另一项', '- [ ] 普通', '\t// 手写'].join('\r\n');
  const [task, nested, sibling, plain] = parseTasks(text);
  assert.deepEqual(task.continuation, ['第一行', '', '第二行 **说明**']);
  assert.deepEqual(nested.continuation, ['内层', '下一行']);
  assert.deepEqual(plain.continuation, ['手写']);
  assert.equal(sibling.parentLine, 0);
  assert.equal(noteParts(task).at(-1)?.label, '1/2');
  for (const t of [task, nested, plain]) {
    const checked = changeStatus(t, 'x', '2026-12-25');
    assert.equal(replaceLine(text, t, checked), text.replace(t.raw, checked));
  }
  const {doc} = EditorState.create({doc:text});
  assert.equal(descriptionStart(doc, 3), 0);
  assert.equal(descriptionStart(doc, 6), 4);
  assert.deepEqual(noteTasks(doc,4,6).get(4)?.continuation, nested.continuation);
});

test('new descriptions round trip as // lines, preserve literal lists and separate the following task', () => {
  const rows = ['标题以外的内容', '', '- [ ] 保留为文字', '> 引用', 'https://example.org', '  前面有空格'];
  const text = taskLines(parent, rows).join('\n') + '\n    - [ ] 下一项';
  assert.equal(text.split('\n')[1], '  // 标题以外的内容  ');
  assert.equal(text.split('\n')[2], '  //  ');
  const [task, child] = parseTasks(text);
  assert.deepEqual(task.continuation, rows);
  assert.equal(child.parentLine, task.line);
  const revised = replaceLine(text, task, task.raw, null, ['更新一', '更新二']);
  assert.equal(revised, parent + '  \n  // 更新一  \n  // 更新二\n    - [ ] 下一项');
  assert.equal(replaceLine(revised, parseTasks(revised)[0], parent, null, []), parent + '\n    - [ ] 下一项');
});

test('only contiguous indented task lines can be // descriptions', () => {
  for (const rest of ['// 顶格', '\n  // 空行之后', '  普通文本\n  // 其他', '  //server.example/path',
    '  /// 路径', '      // 代码', '  - item\n    // 列表', '  > // 引用']) {
    assert.equal(parseTasks('- [ ] 任务\n' + rest)[0].continuation, undefined, rest);
  }
  for (const mark of ['---', '~~~', '%%']) {
    assert.deepEqual(parseTasks([mark, '- [ ] 例子', '  // 注释', mark].join('\n')), []);
  }
  const old = '- [ ] Old  \n  保留原文  \n  // 新说明';
  const t = parseTasks(old)[0];
  assert.deepEqual(t.continuation, ['保留原文', '新说明']);
  assert.equal(replaceLine(old, t, t.raw), old);
});

test('Shift+Enter preserves all title metadata, splits descriptions, and stays ahead of the child list', () => {
  const body = parent + '\n    - [ ] 子任务';
  const state = EditorState.create({doc:body, selection:{anchor:parent.indexOf(' #')}});
  const tr = state.update(insertDescription(state)!);
  assert.equal(tr.newDoc.toString(), parent + '  \n  // \n    - [ ] 子任务');
  assert.equal(tr.newSelection.main.head, tr.newDoc.line(2).to);
  assert.equal(tr.changes.invert(state.doc).apply(tr.newDoc).toString(), body);
  const typed = tr.state.update(tr.state.replaceSelection('甲乙')).state;
  const split = typed.update({selection:{anchor:typed.selection.main.head - 1}}).state;
  const next = split.update(insertDescription(split)!);
  assert.equal(next.newDoc.toString(), parent + '  \n  // 甲  \n  // 乙\n    - [ ] 子任务');
  const [task] = parseTasks(next.newDoc.toString());
  assert.deepEqual(task.continuation, ['甲','乙']);
  assert.equal(task.children?.length,1);
  const nested = next.state.update({selection:{anchor:next.newDoc.length}}).state;
  assert.ok(nested.update(insertDescription(nested)!).newDoc.toString().endsWith('子任务  \n      // '));
});

test('Shift+Enter leaves ordinary text, fenced samples, comments, selections and read-only documents alone', () => {
  for (const doc of ['一般说明', '// 说明', '段落\n  // 说明', '- 条目', '- [ ] 任务\n\n  // 独立',
    '~~~\n- [ ] 任务', '%%\n- [ ] 任务\n  // 内容', '---\n- [ ] 示例']) {
    assert.equal(insertDescription(EditorState.create({doc,selection:{anchor:doc.length}})),undefined,doc);
  }
  assert.equal(insertDescription(EditorState.create({doc:parent,selection:{anchor:6,head:8}})),undefined);
  assert.equal(insertDescription(EditorState.create({doc:parent,extensions:[EditorState.readOnly.of(true)]})),undefined);
});
