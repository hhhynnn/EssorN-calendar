import assert from 'node:assert/strict';
import test from 'node:test';
import { EditorSelection, EditorState, Transaction, type TransactionSpec } from '@codemirror/state';
import { history, redo, undo, undoDepth } from '@codemirror/commands';
import { parseTasks } from '../src/markdown.ts';
import { continueNoteTask } from '../src/note-agenda.ts';
import { noteLabels, spaceEdit, spaceTarget } from '../src/note-space.ts';
import { defaultLabels } from '../src/settings.ts';
import { timedSchedule, todoSchedule } from '../src/todos.ts';

const labels = defaultLabels(true);
const span = '🛫 2026-12-24 10:00 📅 2026-12-24 10:30';
const title = '- [ ] 讨论下周安排';
const time = timedSchedule('2026-12-24', {start: 600, end: 630});
function input(doc: string, at = doc.length, options: TransactionSpec = {}, value = ' ') {
  const state = EditorState.create({doc, selection: {anchor: at}});
  return state.update({...state.replaceSelection(value), userEvent:'input.type', ...options});
}
function edit(doc: string, choice: string | typeof time, index = 0, prefix?: string, live = true) {
  const state = EditorState.create({doc});
  const change = spaceEdit(state, index, choice, labels, prefix, live)!;
  const tr = state.update(change);
  assert.equal(tr.changes.invert(state.doc).apply(tr.newDoc).toString(), doc);
  return {text: tr.newDoc.toString(), at: tr.newSelection.main.head};
}

test('a typed space can open the menu at the title, after labels or at the end of a timed task', () => {
  const task = title + ' #会议 ' + span;
  for (const at of [title.length, task.indexOf(' 🛫'), task.length]) {
    const tr = input(task, at);
    const match = spaceTarget(tr)!;
    assert.equal(match.at, at);
    assert.equal(match.task.raw, task);
    assert.equal(match.doc, tr.startState.doc);
    assert.equal(tr.newDoc.toString(), task.slice(0,at) + ' ' + task.slice(at));
  }
  assert.equal(spaceTarget(input('普通段落\n> 1. [ ] 讨论'))?.task.line, 1);
  assert.equal(spaceTarget(input('    * [ ] 子任务'))?.task.title, '子任务');
});

test('no trigger for blank checkboxes, text inside a title, descriptions, metadata, code or comments', () => {
  for (const value of ['- [ ]','- [ ] ','- [ ] #会议', '- [ ] 🎯', '段落', '- 普通列表', title + ' ',
    title + '\n  // 我的描述', '~~~md\n' + title, '---\n' + title, '%%\n' + title]) {
    assert.equal(spaceTarget(input(value), '🎯'), undefined, value);
  }
  assert.equal(spaceTarget(input(title, title.length - 1)), undefined);
  assert.equal(spaceTarget(input(title + ' ' + span, title.length + 14)), undefined);
  assert.equal(spaceTarget(input(title + ' #会议', title.length + 2)), undefined);
});

test('text composition, paste, undo, remote edits and multiple selections cannot invoke commands', () => {
  for (const userEvent of ['input.type.compose','input.type.compose.start','input.paste','input.drop','input','undo','redo']) {
    assert.equal(spaceTarget(input(title, title.length, {userEvent})), undefined);
  }
  for (const annotations of [Transaction.remote.of(true), Transaction.addToHistory.of(false)]) {
    assert.equal(spaceTarget(input(title, title.length, {annotations})), undefined);
  }
  for (const s of ['  ','\t','新任务','　','\n- [ ] ']) assert.equal(spaceTarget(input(title,title.length,{},s)),undefined);
  const doc = title + '\n' + title;
  for (const state of [
    EditorState.create({doc,selection:{anchor:doc.length},extensions:[EditorState.readOnly.of(true)]}),
    EditorState.create({doc,selection:{anchor:doc.length-1,head:doc.length}}),
    EditorState.create({doc,selection:EditorSelection.create([EditorSelection.cursor(title.length),EditorSelection.cursor(doc.length)]),
      extensions:[EditorState.allowMultipleSelections.of(true)]}),
  ]) assert.equal(spaceTarget(state.update({...state.replaceSelection(' '),userEvent:'input.type'})),undefined);
});

test('label then time, or time then label, keep the same inline order and title caret', () => {
  const result = {text:title + ' #会议 ' + span, at:title.length};
  assert.deepEqual(edit(edit(title, '会议').text, time), result);
  assert.deepEqual(edit(edit(title, time).text, '会议'), result);
  assert.deepEqual(edit(result.text, '会议'), {text:title + ' ' + span, at:title.length});
  assert.equal(edit(result.text,'会议',0,undefined,false).at, (title + ' ' + span).length);
  assert.equal(edit(title,todoSchedule('2026-12-24')).text,title + ' 📅 2026-12-24');
});

test('replace only the configured label and preserve prefixes, links, literal tags, nested tags and aliases', () => {
  const line = '- [ ] #任务 [[项目 #学习 文档]]  `示例 #日常 文本` %% #学习 %%  发布 #外部/资料 ' +
    span + ' #meeting #保留 %%ecn-doc%% [[文件.md]] ^id  \n  // 描述';
  assert.deepEqual(noteLabels(parseTasks(line)[0],labels,'#任务').map(i=>i.label.name),['会议']);
  assert.equal(edit(line,'学习',0,'#任务').text, line.replace('#meeting','#学习'));
  assert.equal(edit(line,'会议',0,'#任务').text, line.replace(' #meeting',''));
  assert.equal(edit(title+' #资料 #项目','任务').text,title+' #任务 #资料 #项目');
  assert.equal(edit(title+' #会议 #日常','日常').text,title+' #日常');
});

test('labels and times change only the selected duplicate, retaining hard breaks and descriptions', () => {
  const block = title + '  \n  // 保留';
  const text = block + '\n' + block;
  assert.equal(edit(text,'学习',2).text, block + '\n' + block.replace(title,title + ' #学习'));
  assert.equal(edit(text,time,2).text, block + '\n' + block.replace(title,title + ' ' + span));
});

test('scheduling a nested item follows its parent promotion and the caret follows the edited item', () => {
  const text = ['- [ ] 大项 %%ecn-tree%%','    - [ ] 计划 %%ecn-tree%%','        - [ ] 讨论','    - [ ] 其他'].join('\n');
  const result = edit(text,time,2);
  const tasks = parseTasks(result.text);
  assert.deepEqual(tasks.map(t=>t.title),['大项','其他','计划','讨论']);
  assert.equal(tasks[2].parentLine,undefined);
  assert.equal(tasks[2].end?.minute,null);
  assert.equal(tasks[3].start?.minute,600);
  assert.ok(result.text.slice(0,result.at).endsWith('- [ ] 讨论'));
});

test('Enter after applying a label starts a new checkbox, and each action has a separate undo step', () => {
  for (const tail of ['', ' ^id','  \n  // 说明']) {
    let state = EditorState.create({doc:title+tail, selection:{anchor:title.length},
      extensions:[history(),EditorState.transactionFilter.of(continueNoteTask)]});
    const original = state.doc.toString();
    state = state.update({...state.replaceSelection(' '),userEvent:'input.type'}).state;
    state = state.update({changes:{from:title.length,to:title.length+1},selection:{anchor:title.length},
      annotations:Transaction.addToHistory.of(false)}).state;
    state = state.update(spaceEdit(state,0,'日常',labels)!).state;
    const tagged = title+' #日常'+tail;
    state = state.update({...state.replaceSelection('\n- [ ] '),userEvent:'input.type'}).state;
    assert.equal(state.doc.toString(),tagged+'\n- [ ] ');
    assert.equal(undoDepth(state),2);
    const dispatch = (tr: Transaction) => {state = tr.state;};
    undo({state,dispatch}); assert.equal(state.doc.toString(),tagged);
    undo({state,dispatch}); assert.equal(state.doc.toString(),original);
    redo({state,dispatch}); assert.equal(state.doc.toString(),tagged);
  }
});
