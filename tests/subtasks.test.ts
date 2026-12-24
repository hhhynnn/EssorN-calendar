import assert from 'node:assert/strict';
import test from 'node:test';
import { changeStatus, editTaskFields, moveAllDayTask, parseTasks, type Task } from '../src/markdown.ts';
import { childProgress, legacyChildren, syncTreeCheckboxes, writeTreeChanges } from '../src/subtasks.ts';
import { allDayLevel, countedEntries } from '../src/layout.ts';
import { indexTasks } from '../src/parallel-layout.ts';
import { layoutWeek } from '../src/month-layout.ts';
import { timedSchedule } from '../src/todos.ts';
import { plusDays } from '../src/time.ts';

const day = '2026-12-22';
const now = {date: day, minute: 540};
const first = '2026-12-20';
const note = [
  '# Journal',
  '- [ ] Launch 🛫 2026-12-20 📅 2026-12-24 %%ecn-tree%% ^launch',
  '    - [x] Plan 🛫 2026-12-20 10:00 📅 2026-12-20 10:30 ✅ 2026-12-20',
  '    - [ ] Test 🛫 2026-12-22 11:00 📅 2026-12-22 11:35',
  '    - [ ] Deliver 🛫 2026-12-23 13:00 📅 2026-12-23 13:45',
  '- [ ] Other',
].join('\r\n');

const status = (text: string, n: number, value: string) => {
  const task = parseTasks(text)[n];
  return writeTreeChanges(text, [{task, replacement: changeStatus(task, value, day)}], now);
};
const states = (text: string) => parseTasks(text).map(t => t.status).join('');
const asEntry = (task: Task) => ({path: '2026-12-20.md', task});

test('only marked Markdown lists have linked children and undated nested checklists keep their parent', () => {
  const ordinary = parseTasks(note.replace(' %%ecn-tree%%', ''));
  assert.ok(ordinary.every(t => t.parentLine === undefined && !t.children));
  const [root, child] = parseTasks(note);
  assert.equal(root.children?.length, 3);
  assert.equal(child.parentLine, 1);
  const nested = writeTreeChanges(note, [{task: child, replacement: child.raw}], now, [
    {title: 'Grandchild', status: ' ', start:null, end:null},
  ]);
  const [updated, plan, sub, test] = parseTasks(nested);
  assert.equal(plan.start?.minute, child.start?.minute);
  assert.equal(plan.parentLine, updated.line);
  assert.equal(sub.parentLine, plan.line);
  assert.equal(test.parentLine, updated.line);
  assert.equal(updated.children?.length, 3);
  assert.throws(() => statusWithStaleParent(), /subtask list/);
  function statusWithStaleParent() {
    return writeTreeChanges(note.replace('Deliver','Ship'), [{task: root, replacement: changeStatus(root, 'x', day)}], now);
  }
});

test('sibling status is independent, last child closes parent and parent reopen preserves past work', () => {
  const one = status(note, 2, 'x');
  assert.equal(states(one), ' xx  ');
  assert.deepEqual(childProgress(parseTasks(one)[0]), {done: 2, total: 3});
  const complete = status(one, 3, 'x');
  assert.equal(states(complete), 'xxxx ');
  assert.equal(states(status(complete, 1, ' ')), '  xx ');
  assert.equal(states(status(complete, 0, ' ')), ' x   ');
  assert.equal(status(note, 0, 'x'), complete);
  assert.ok(complete.includes('✅ 2026-12-20\r\n'));
  assert.ok(!complete.includes('\n- [ ] Other\n'));
});

test('changes to Markdown checkboxes propagate without treating a calendar write as another toggle', () => {
  const apply = (old: string, text: string) => syncTreeCheckboxes(text, parseTasks(old), parseTasks(text), now);
  const all = apply(note, note.replace('[ ] Launch','[x] Launch'));
  assert.equal(states(all), 'xxxx ');
  const changed = apply(all, all.replace('[x] Deliver', '[ ] Deliver'));
  assert.equal(states(changed), ' xx  ');
  assert.ok(!parseTasks(changed)[3].raw.includes('✅'));
  assert.equal(apply(all, changed), changed);
  assert.equal(states(apply(changed, changed.replace('[ ] Deliver', '[x] Deliver'))), 'xxxx ');
});

test('whole bar moves keep the original note and shift children as a group, one child can extend it', () => {
  const [root] = parseTasks(note);
  const moved = writeTreeChanges(note, [{ task:root, replacement:moveAllDayTask(root, 2, day) }], now);
  const [parent, previous, , child] = parseTasks(moved);
  assert.equal(parent.start?.date, day);
  assert.equal(previous.start?.date, day);
  assert.equal(child.start?.date, '2026-12-25');
  const extended = writeTreeChanges(moved, [{task:child, replacement:moveAllDayTask(child, 2, day)}], now);
  assert.equal(parseTasks(extended)[0].end?.date, '2026-12-27');
  assert.equal(parseTasks(extended)[2].start?.date, '2026-12-24');
});

test('old slots remain readable and convert in place preserving titles, checks, comments, CRLF and midnight', () => {
  const raw = '- [ ] Project #work 🛫 2026-12-20 📅 2026-12-24 %%ecn-slot 2026-12-21 10:00-10:45 done%% %%ecn-slot 2026-12-22 09:03-09:04%% %%keep%% ^key\r\nNext';
  const [task] = parseTasks(raw);
  assert.equal(allDayLevel(asEntry(task), '2026-12-21'), 2);
  const next = writeTreeChanges(raw, [{task, replacement:task.raw}], now, [...legacyChildren(task),
    {title:'Report', status:' ', ...timedSchedule(day, {start: 1390, end: 1440})}]);
  assert.ok(next.includes('%%ecn-tree%% %%keep%% ^key\r\n    - [x] Project #work'));
  assert.ok(!next.includes('ecn-slot'));
  assert.ok(!next.includes('✅'));
  assert.ok(next.endsWith('📅 2026-12-23 00:00\r\nNext'));
  assert.equal(parseTasks(next)[0].children?.length, 3);
  assert.equal(parseTasks(next)[2].start?.minute, 543);
  assert.equal(task.children, undefined);
});

test('A3 includes parents with finished daily work at the middle level and counts only visible children once', () => {
  const [root, , child] = parseTasks(note).map(asEntry);
  assert.equal(allDayLevel(root, day), 1);
  assert.equal(allDayLevel(root, first), 2);
  assert.equal(allDayLevel(root, '2026-12-21'), 1);
  assert.equal(allDayLevel(asEntry(parseTasks(status(note, 0, 'x'))[0]), day), 3);
  assert.deepEqual(countedEntries([root,child], day), [child]);
  assert.deepEqual(countedEntries([root], day), [root]);
  const index = indexTasks(parseTasks(note).map(asEntry));
  assert.equal(index.timed.get(day)?.[0].task.title, 'Test');
  const dates = Array.from({length:7}, (_, i) => plusDays(first, i));
  const week = layoutWeek(index, dates, 'all', 4);
  assert.equal(week.bars.length, 1);
  assert.equal(week.cells[0].done, 1);
  assert.equal(week.cells[2].picks.length, 0);
  assert.equal(week.cells[2].total, 1);
  assert.equal(week.cells[2].extra, 0);
  assert.equal(layoutWeek(index, dates, 'done', 4).cells[0].picks[0].entry.task.title, 'Plan');
});

test('a previously shortened legacy span keeps dormant slots without extending the bar', () => {
  const text = '- [ ] Plan 🛫 2026-12-20 📅 2026-12-22 %%ecn-slot 2026-12-24 12:00-12:45 done%%';
  const [task] = parseTasks(text);
  assert.deepEqual(legacyChildren(task), []);
  const updated = writeTreeChanges(text, [{task, replacement: task.raw}], now, [
    {title:'Check', status:' ', ...timedSchedule(day, {start: 600, end: 630})},
  ]);
  const [parent] = parseTasks(updated);
  assert.equal(parent.end?.date, day);
  assert.equal(parent.children?.length, 1);
  assert.ok(parent.tail.includes('%%ecn-slot 2026-12-24 12:00-12:45 done%%'));
});

test('renaming a subtask in a parent editor preserves a configured prefix and sibling timestamps', () => {
  const text = note.replace('Test', 'PREFIX Test #task');
  const [root,,source] = parseTasks(text);
  const result = writeTreeChanges(text, [{task:root, replacement:root.raw}], now,
    [{source, title:source.title, status:source.status, start:source.start, end:source.end, editorDescription:'Review'}], 'PREFIX');
  assert.equal(result, text.replace('Test', 'Review'));
  const [parent] = parseTasks(result);
  const timed = editTaskFields(parent, {...parent, ...timedSchedule(day, {start: 720,end: 760})}, day);
  assert.throws(() => writeTreeChanges(result, [{task:parent, replacement:timed}], now), /全天/);
});

test('an undated child prevents early completion and a repeated family reopens below the last child', () => {
  const original = note.replace('Launch 🛫', 'Launch 🔁 every week 🛫').replace('- [ ] Other', '    - [ ] Checklist\r\n- [ ] Other');
  const pending = status(status(original, 2, 'x'), 3, 'x');
  assert.equal(parseTasks(pending)[0].status, ' ');
  const done = status(pending, 4, 'x');
  const tasks = parseTasks(done);
  assert.equal(tasks.length, 11);
  assert.equal(tasks[0].children?.length, 4);
  assert.equal(tasks[5].children?.length, 4);
  assert.equal(tasks[5].start?.date, '2026-12-27');
  assert.equal(tasks[5].end?.date, '2026-12-31');
  assert.equal(tasks[6].start?.date, '2026-12-27');
  assert.equal(tasks[9].end, null);
  assert.equal(states(done), 'xxxxx      ');
  assert.equal(done.match(/\^launch/g)?.length, 1);
  assert.equal(tasks.at(-1)?.title, 'Other');
});

test('removing a parent preserves the child text as independent Markdown tasks', () => {
  const [parent] = parseTasks(note);
  const after = writeTreeChanges(note, [{task:parent, replacement:null}], now);
  assert.equal(after, note.replace(parent.raw + '\r\n', '').replace(/^    /gm, ''));
  assert.ok(parseTasks(after).every(task => task.parentLine === undefined));
});

test('creating a tree next to an existing nested checklist keeps the previous list independent', () => {
  const text = '- [ ] Plan 📅 2026-12-20\n    - [ ] Keep separate\n';
  const [parent] = parseTasks(text);
  const attached = writeTreeChanges(text, [{task:parent, replacement:parent.raw}], now, [
    {title:'Ship', status:' ', ...timedSchedule(day, {start: 675, end: 705})},
  ]);
  const [root, child, original] = parseTasks(attached);
  assert.equal(root.children?.length, 1);
  assert.equal(child.parentLine, root.line);
  assert.equal(root.start?.date, first);
  assert.equal(root.end?.date, day);
  assert.equal(original.parentLine, undefined);
  assert.equal(original.raw, '    - [ ] Keep separate');
});

test('explicit removals preserve unedited siblings and remove the marker only with the last child', () => {
  const [root,,test,deliver] = parseTasks(note);
  const remove = (source: Task) => ({source, title:source.title, start:source.start, end:source.end, status:source.status, removed:true});
  const first = writeTreeChanges(note, [{task:root, replacement:root.raw}], now, [remove(test)]);
  assert.equal(first, note.replace(test.raw + '\r\n', ''));
  const second = writeTreeChanges(note, [{task:root, replacement:root.raw}], now, [remove(test),remove(deliver)]);
  const [parent,child] = parseTasks(second);
  assert.equal(parent.status, 'x');
  assert.equal(parent.children?.length, 1);
  const last = writeTreeChanges(second, [{task:parent, replacement:parent.raw}], now, [remove(child)]);
  assert.equal(parseTasks(last)[0].children, undefined);
  assert.ok(last.endsWith(' ^launch\r\n- [ ] Other'));
});

test('removing the last legacy block preserves the parent, dormant blocks and note metadata', () => {
  const active = ' %%ecn-slot 2026-12-21 09:00-09:15 done%%';
  const text = '- [ ] 🎯 Launch 🛫 2026-12-20 📅 2026-12-22' + active + ' %%ecn-slot 2026-12-26 13:00-14:00%% ^id';
  const [parent] = parseTasks(text);
  const children = legacyChildren(parent).map(c => ({...c, removed:true}));
  assert.equal(writeTreeChanges(text, [{task:parent, replacement:parent.raw}], now, children), text.replace(active, ''));
});

test('reordering new and existing rows moves their notes, preserving cancelled and unrelated tasks', () => {
  const body = note.replace('📅 2026-12-22 11:35', '📅 2026-12-22 11:35 ^sub  \r\n      Attached text\r\n    - [-] Hidden');
  const [parent,plan,test,hidden,deliver] = parseTasks(body);
  const edit = (source: Task) => ({source, title:source.title, start:source.start, end:source.end, status:source.status});
  const result = writeTreeChanges(body, [{task:parent, replacement:parent.raw}], now, [
    {title:'New', start:null, end:null, status:' '}, edit(deliver), {...edit(test), editorDescription:'Check'},
    {...edit(plan), removed:true},
  ]);
  const sorted = parseTasks(result);
  assert.deepEqual(sorted[0].children?.map(c => c.title), ['New','Hidden','Deliver','Check']);
  assert.equal(sorted[3].raw, deliver.raw);
  assert.equal(sorted[2].raw, hidden.raw);
  assert.deepEqual(sorted[4].continuation, ['Attached text']);
  assert.ok(result.endsWith('11:35 ^sub  \r\n      Attached text\r\n- [ ] Other'));
});

test('an unscheduled checklist leaves timed and undated parents in place, then assigning a date converts the parent', () => {
  for (const stamp of ['', ' 🛫 2026-12-22 16:00 📅 2026-12-22 16:45']) {
    const original = '- [ ] Plan' + stamp + ' ^plan';
    const [first] = parseTasks(original);
    const draft = {title:'Prepare', status:' ', start:null, end:null};
    const saved = writeTreeChanges(original, [{task:first, replacement:first.raw, continuation:['Notes', '', 'Details']}], now, [draft]);
    const [parent, child] = parseTasks(saved);
    assert.deepEqual(parent.start, first.start);
    assert.deepEqual(parent.end, first.end);
    assert.deepEqual(parent.continuation, ['Notes', '', 'Details']);
    assert.equal(child.parentLine, parent.line);
    const timed = editTaskFields(child, {...child, ...timedSchedule(day, {start: 810, end: 840})}, day);
    const assigned = writeTreeChanges(saved, [{task:child, replacement:timed}], now);
    const [updated, moved] = parseTasks(assigned);
    assert.equal(updated.end?.minute, null);
    assert.equal(updated.end?.date, day);
    assert.equal(updated.start?.minute ?? null, null);
    assert.equal(moved.start?.minute, 810);
    assert.deepEqual(updated.continuation, parent.continuation);
    const single = writeTreeChanges(assigned, [{task:moved, replacement:null}], now);
    assert.deepEqual(parseTasks(single)[0].continuation, parent.continuation);
    assert.ok(!single.includes('ecn-tree'));
  }
});

test('scheduling a nested checklist detaches the entire block after the old siblings, preserving CRLF and the saved position', () => {
  const text = [
    '- [ ] Old 📅 2026-12-22 %%ecn-tree%% ^old',
    '    - [ ] Before',
    '    - [ ] Article #Docs 🛫 2026-12-22 23:00 📅 2026-12-23 00:00 %%ecn-tree%% ^art  ',
    '      Notes',
    '        - [ ] Check ^check  ',
    '          Details',
    '        - [ ] Pending',
    '    - [ ] After  ',
    '      Keep here',
    '- [ ] Unrelated',
  ].join('\r\n');
  const [, , parent, source] = parseTasks(text);
  for (const fromParent of [true,false]) {
    const update = {title:source.title, status:source.status, source, ...timedSchedule(day, {start:620, end:650})};
    const changes = fromParent ? [{task:parent, replacement:parent.raw}] :
      [{task:source, replacement:editTaskFields(source, update, day)}];
    let offset = 0;
    const promoted = writeTreeChanges(text, changes, now, fromParent ? [update] : undefined, '', value => {offset = value;});
    const [old, before, after, independent, check, pending, other] = parseTasks(promoted);
    assert.deepEqual(old.children, [before, after]);
    assert.deepEqual(after.continuation, ['Keep here']);
    assert.equal(independent.parentLine, undefined);
    assert.equal(independent.end?.date, day);
    assert.equal(independent.start?.minute, null);
    assert.match(independent.raw, /^- \[ \] Article #Docs .*\^art$/);
    assert.deepEqual(independent.continuation, ['Notes']);
    assert.deepEqual(independent.children, [check,pending]);
    assert.deepEqual(check.continuation, ['Details']);
    assert.equal(check.start?.minute,620);
    assert.equal(changes[0].task.line+offset,fromParent?independent.line:check.line);
    assert.equal(other.raw, '- [ ] Unrelated');
    assert.equal(promoted.replaceAll('\r\n','').includes('\n'),false);
  }
});

test('directly scheduling the only new child promotes its parent and restores the old single task', () => {
  const text = '- [ ] Topic %%ecn-tree%% ^id\n    - [ ] Draft\n- [ ] Next';
  const [,draft] = parseTasks(text);
  const saved = writeTreeChanges(text, [{task:draft, replacement:draft.raw, continuation:['Notes']}], now,
    [{title:'Read',status:' ', ...timedSchedule(day,{start:540,end:600})}]);
  const [old, independent, scheduled, next] = parseTasks(saved);
  assert.equal(old.raw, '- [ ] Topic ^id');
  assert.equal(independent.parentLine,undefined);
  assert.deepEqual(independent.continuation,['Notes']);
  assert.equal(scheduled.parentLine,independent.line);
  assert.equal(next.title,'Next');
});

test('reordering a subtask keeps its nested checklist and description together', () => {
  const text = '- [ ] Topic %%ecn-tree%%\n    - [ ] A %%ecn-tree%%\n        - [ ] A1  \n          Notes\n    - [ ] B\n- [ ] Next';
  const [parent,a,,b] = parseTasks(text);
  const updated = writeTreeChanges(text, [{task:parent,replacement:parent.raw}], now,
    [{...b,source:b},{...a,source:a}]);
  const [root,one,two,child,next] = parseTasks(updated);
  assert.deepEqual(root.children,[one,two]);
  assert.equal(one.title,'B');
  assert.equal(child.parentLine,two.line);
  assert.deepEqual(child.continuation,['Notes']);
  assert.equal(next.parentLine,undefined);
});
