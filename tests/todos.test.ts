import assert from 'node:assert/strict';
import test from 'node:test';
import { changeStatus, editTaskFields, editorTaskDescription, insertTask, parseTask, parseTasks, replaceLine, replaceTaskTimes, writeNewTask } from '../src/markdown.ts';
import { completionPresets, dateSpan, editTodo, groupTodos, normalizeCompletionFilter, sidebarTodos, splitTodoText, timedSchedule, todoStamp, todoText, withoutTaskTime } from '../src/todos.ts';
import { TodoCompletionTimes } from '../src/todo-completion-times.ts';
import { dateKey } from '../src/time.ts';
import type { App } from 'obsidian';

const today = '2026-12-17';
const note = (path: string, lines: string[]) => parseTasks(lines.join('\n')).map((task) => ({ path, task }));

test('sidebar counts only roots and lists completed tasks once by completion, never due date', () => {
  const entries = note('A.md', [
    '- [x] Old 📅 2026-12-22 ✅ 2026-12-16 23:59',
    '- [x] No timestamp',
    '- [x] Morning 📅 2026-12-17 22:00 ✅ 2026-12-17 08:15 %%ecn-tree%%',
    '    - [x] Child ✅ 2026-12-17 09:00',
    '- [X] Evening [due:: 2026-12-01] [completion:: 2026-12-17 18:30]',
    '- [ ] Open 📅 2026-12-17',
    '- [ ] Undated',
    '- [-] Cancelled',
    '- [ ] Cancelled with marker ❌ 2026-12-01',
  ]);
  for (const filter of ['all', 'pending', 'done'] as const) {
    const { groups, counts } = sidebarTodos(entries, today, filter);
    assert.deepEqual(counts, { all: 6, pending: 2, done: 4 });
    const titles = Object.values(groups).flat().map(item => item.entry.task.title);
    assert.deepEqual(titles, [
      ...(filter === 'done' ? [] : ['Open', 'Undated']),
      ...(filter === 'pending' ? [] : ['Evening', 'Morning', 'Old', 'No timestamp']),
    ]);
    if (filter !== 'pending') assert.equal(groups.done[0].date, '2026-12-01');
  }
});

test('completion day filters include today and preserve every unfinished root', () => {
  const entries = note('Archive.md', [
    '- [ ] Due today 📅 2027-01-02',
    '- [ ] No date',
    '- [x] Today 📅 2026-11-28 ✅ 2027-01-02 00:00',
    '- [x] Yesterday ✅ 2027-01-01 23:59',
    '- [x] Three ✅ 2026-12-31',
    '- [x] Seven ✅ 2026-12-27',
    '- [x] Thirty ✅ 2026-12-04',
    '- [x] Earlier ✅ 2026-12-03',
    '- [x] Tomorrow ✅ 2027-01-03',
    '- [x] No completion stamp 📅 2027-01-02',
  ]);
  const range = normalizeCompletionFilter({mode:'days', days:3});
  const result = sidebarTodos(entries, '2027-01-02', 'all', undefined, range);
  assert.deepEqual(result.counts, {all:5,pending:2,done:3});
  assert.deepEqual(result.groups.done.map(row => row.entry.task.title), ['Today','Yesterday','Three']);
  assert.deepEqual(result.groups.done.map(row => row.completed?.minute), [0,1439,null]);
  assert.equal(result.groups.done[0].date,'2026-11-28');
  assert.deepEqual(completionPresets.map(mode => result.count({...range, mode})), [8,1,2,3,4,5]);
  assert.equal(result.groups.today.length,1);
  assert.equal(result.groups.undated.length,1);
  assert.deepEqual(sidebarTodos(entries, '2027-01-02', 'pending', undefined, range).counts,result.counts);
  assert.equal(sidebarTodos(entries, '2027-02-02', 'all', undefined, range).counts.done,0);
});

test('a completion limit takes the most recent roots across all dates, ordering unknown dates last', () => {
  const entries = note('Tasks.md', [
    '- [x] Unknown',
    '- [x] Older ✅ 2025-09-04',
    '- [x] New ✅ 2026-12-17 08:00 %%ecn-tree%%',
    '    - [x] Child ✅ 2026-12-17 09:10',
    '- [x] Locally checked',
    '- [-] Cancelled ✅ 2026-12-17',
    '- [ ] In progress',
  ]);
  const observed = new Date(2026,11,17,12,30).getTime();
  const range = normalizeCompletionFilter({mode:'limit',limit:2,days:1});
  const result = sidebarTodos(entries,today,'done',task => task.title === 'Locally checked' ? observed : undefined,range);
  assert.deepEqual(result.counts,{all:3,pending:1,done:2});
  assert.deepEqual(result.groups.done.map(item => item.entry.task.title),['Locally checked','New']);
  assert.deepEqual(result.groups.done[0].completed,{ date:today, minute:750 });
  assert.equal(result.count({...range,limit:500}),4);
  assert.equal(result.count({...range,mode:'days'}),2);
  assert.equal(result.count({...range,mode:'days',days:900}),3);
  const one = sidebarTodos(entries,today,'all',undefined,{...range,limit:1});
  assert.deepEqual(one.groups.done.map(item => item.entry.task.title),['New']);
  assert.equal(one.groups.undated.length,1);
});

test('old vaults keep all completions and invalid saved numeric filters recover safely', () => {
  const defaults = {mode:'all',days:14,limit:20};
  assert.deepEqual(normalizeCompletionFilter(),defaults);
  assert.deepEqual(normalizeCompletionFilter(JSON.parse('{"mode":"invalid","days":0,"limit":1.1}')),defaults);
  const custom = {mode:'limit' as const,days:9,limit:42};
  assert.deepEqual(normalizeCompletionFilter(JSON.parse(JSON.stringify(custom))),custom);
});

test('local completion times order date-only tasks, survive reload, and update on recheck', () => {
  const data = new Map<string, unknown>();
  const app = { loadLocalStorage: (k: string) => data.get(k),
    saveLocalStorage: (k: string, v: unknown) => data.set(k, v) } as unknown as App;
  const day = dateKey(new Date());
  let times = new TodoCompletionTimes();
  let tasks: ReturnType<typeof parseTasks> | undefined;
  const show = (lines: string[]) => {
    const next = parseTasks(lines.join('\n'));
    times.update(app, 'A.md', tasks, next);
    tasks = next;
    return sidebarTodos(tasks.map(task => ({path: 'A.md', task})), day, 'done',
      task => times.get(task)).groups.done.map(({ entry }) => entry.task.title);
  };
  const a = '- [x] First ✅ ' + day;
  const b = '- [x] Second ✅ ' + day;
  const old = '- [x] Earlier ✅ ' + day;
  assert.deepEqual(show([old, '- [ ] First', '- [ ] Second']), ['Earlier']);
  assert.equal(data.size, 0);
  assert.deepEqual(show([old, a, '- [ ] Second']), ['First', 'Earlier']);
  assert.deepEqual(show([old, a, b]), ['Second', 'First', 'Earlier']);
  assert.deepEqual(show(['# Heading', old, a, b]), ['Second', 'First', 'Earlier']);
  times = new TodoCompletionTimes();
  tasks = undefined;
  assert.deepEqual(show([old, a, b]), ['Second', 'First', 'Earlier']);
  assert.deepEqual(show([old, '- [ ] First', b]), ['Second', 'Earlier']);
  assert.deepEqual(show([old, a, b]), ['First', 'Second', 'Earlier']);
  assert.deepEqual(show([old, a.replace('First', 'Renamed'), b]), ['Renamed', 'Second', 'Earlier']);
});

test('all vault tasks appear once, in the order of their due, scheduled or start date', () => {
  const entries = [
    ...note('A.md', [
      '- [ ] No date ➕ 2020-01-01',
      '- [ ] In progress until tomorrow 🛫 2026-12-15 ⏳ 2026-12-16 📅 2026-12-18',
      '- [ ] Future 📅 2026-12-19',
      '- [ ] Date only 📅 2026-12-17',
      '- [/] In progress ⏳ 2026-12-17 09:00',
      '- [ ] Timed 🛫 2026-12-17 08:20 📅 2026-12-17 12:00',
      '- [ ] Overdue [due:: 2026-12-16]',
      '- [X] Done 📅 2026-12-15',
      '- [x] Finished',
      '- [-] Cancelled',
      '- [ ] Abandoned ❌ 2026-12-10',
      '~~~md', '- [ ] Example', '~~~',
    ]),
    ...note('B.md', [
      '- [!] Start only 🛫 2026-12-01',
      '- [ ] Identical', '- [ ] Identical',
      '- [ ] Midnight [scheduled:: 2026-12-17 00:00]',
      '- [ ] Overnight 🛫 2026-12-16 23:00 📅 2026-12-17 01:00',
    ]),
  ];
  const groups = groupTodos(entries, today);
  assert.deepEqual(groups.overdue.map(({ entry }) => entry.task.title), ['Start only', 'Overdue']);
  assert.deepEqual(groups.today.map(({ entry, minute }) => [entry.task.title, minute]), [
    ['Midnight', 0], ['Overnight', 60], ['Timed', 500], ['In progress', 540], ['Date only', null],
    ['In progress until tomorrow', null],
  ]);
  assert.deepEqual(groups.later.map(({ entry }) => entry.task.title), ['Future']);
  assert.deepEqual(groups.undated.map(({ entry }) => entry.task.title), ['No date', 'Identical', 'Identical']);
  const tomorrow = groupTodos(entries, '2026-12-18');
  assert.equal(tomorrow.overdue.length, 7);
  assert.equal(tomorrow.today[0].entry.task.title, 'In progress until tomorrow');
  assert.equal(tomorrow.undated.length, 3);
});

test('an all-day span appears once in Today from start through deadline without changing its dates', () => {
  const line = '- [ ] Exhibition 🛫 2026-12-30 📅 2027-01-02';
  const entries = note('A.md', [line]);
  for (const [day, expected] of [
    ['2026-12-29', 'later'], ['2026-12-30', 'today'], ['2026-12-31', 'today'],
    ['2027-01-01', 'today'], ['2027-01-02', 'today'], ['2027-01-03', 'overdue'],
  ] as const) {
    const groups = groupTodos(entries, day);
    assert.equal(Object.values(groups).flat().length, 1);
    const [item] = groups[expected];
    assert.equal(item.date, '2027-01-02');
    const edit = editTodo(item.entry.task, 'Show', item.date!);
    assert.equal(editTaskFields(item.entry.task, edit, day), line.replace('Exhibition', 'Show'));
  }
});

test('only intervals that qualify for the all-day list move into Today before their deadline', () => {
  const groups = groupTodos(note('A.md', [
    '- [ ] Full day 🛫 2026-12-17 09:00 📅 2026-12-18 09:00',
    '- [ ] Overnight 🛫 2026-12-17 23:00 📅 2026-12-18 01:00',
    '- [ ] Future 🛫 2026-12-18 📅 2026-12-20',
    '- [ ] Scheduled [scheduled:: 2026-12-16] [due:: 2026-12-19]',
    '- [x] Finished 🛫 2026-12-16 📅 2026-12-19',
    '- [-] Cancelled 🛫 2026-12-16 📅 2026-12-19',
  ]), today);
  assert.deepEqual(groups.today.map(item => item.entry.task.title), ['Full day', 'Scheduled']);
  assert.deepEqual(groups.later.map(item => item.entry.task.title), ['Overnight', 'Future']);
});

test('inline edits preserve time, task format and other Markdown fields', () => {
  const rewrite = (line: string, title: string, date: string | null) => {
    const task = parseTask(line, 0)!;
    return editTaskFields(task, editTodo(task, title, date), today);
  };
  assert.equal(rewrite('- [ ] Report #team 🛫 2026-12-17 09:00 📅 2026-12-17 10:00 ^id', 'New report', '2026-12-18'),
    '- [ ] New report #team 🛫 2026-12-17 09:00 📅 2026-12-18 10:00 ^id');
  assert.equal(rewrite('- [/] Report [scheduled:: 2026-12-16 13:45] 🔁 every day', 'Report', today),
    '- [/] Report [scheduled:: 2026-12-17 13:45] 🔁 every day');
  assert.equal(rewrite('- [ ] Report 🛫 2026-12-12 09:00', 'Report', today), '- [ ] Report 🛫 2026-12-17 09:00');
  assert.equal(rewrite('- [ ] Draft [due:: 2026-12-16]', 'Final', null), '- [ ] Final');
  assert.equal(rewrite('- [ ] Draft', 'Final', today), '- [ ] Final 📅 2026-12-17');
  assert.equal(rewrite('- [ ] Draft ⏳ 2026-12-16', 'Final', null), '- [ ] Final');
  assert.equal(writeNewTask({ title: 'Inbox', status: ' ', start: null, end: null }, today), '- [ ] Inbox');
});

test('the date button can reschedule or clear a task without rewriting its Markdown description', () => {
  const reschedule = (line: string, date: string | null) => {
    const task = parseTask(line, 0)!;
    return editTaskFields(task, editTodo(task, undefined, date), today, '🎯');
  };
  const title = '  - [/] 🎯 **项目**  [[讨论|记录]] #team';
  assert.equal(reschedule(title + ' [scheduled:: 2026-12-15 11:45] ^id', today),
    title + ' [scheduled:: 2026-12-17 11:45] ^id');
  assert.equal(reschedule(title + ' 📅 2026-12-18 ^id', null), title + ' ^id');
  assert.equal(reschedule(title + ' 🛫 2026-12-09 09:15', today), title + ' 🛫 2026-12-17 09:15');
  assert.equal(reschedule(title, today), title + ' 📅 2026-12-17');
});

test('typing then checking a task can write the new text and completion together', () => {
  const task = parseTask('- [ ] Draft #team 📅 2026-12-19 13:45', 0)!;
  const edit = { ...editTodo(task, 'Final', '2026-12-19'), status: 'x' };
  const result = parseTask(editTaskFields(task, edit, today), 0)!;
  assert.equal(result.status, 'x');
  assert.equal(result.title, 'Final #team');
  assert.deepEqual(result.end, task.end);
});

test('multiline edits preserve one checkbox and existing annotations, sibling tasks and CRLF', () => {
  const first = '>   12. [ ] 🎯 First #tag 📅 2026-12-17 14:00 ^block';
  const rest = '\r\n>       - [ ] Nested\r\n>   13. [ ] Next';
  const original = first + rest;
  const revise = (file: string, text: string) => {
    const [task] = parseTasks(file);
    const edit = editTodo(task, text, today);
    return replaceLine(file, task, editTaskFields(task, edit, today, '🎯'), null, edit.continuation);
  };
  const text = 'First\nSecond\n\n最后一行';
  const revised = revise(original, text);
  assert.equal(revised, first + '  \r\n>       // Second  \r\n>       //  \r\n>       // 最后一行' + rest);
  const tasks = parseTasks(revised);
  assert.equal(tasks.length, 3);
  assert.equal(todoText(tasks[0], editorTaskDescription(tasks[0], '🎯', true)), text);
  assert.equal(tasks[2].line, 5);
  assert.equal(revise(revised, 'First'), original);
  assert.equal(replaceLine(revised, tasks[0], null), rest.slice(2));
  assert.throws(() => replaceLine(revised.replace('Second', 'External change'), tasks[0], null), /changed/);
});

test('continuations cannot turn pasted lists into extra tasks or swallow existing child tasks', () => {
  const value = 'First\n- [ ] literal\n> quote\n# heading\n\\path\nLast';
  const { title, continuation } = splitTodoText(value);
  const marker = '%% Agenda %%';
  const created = insertTask(marker + '\n', '- [ ] ' + title, marker, continuation);
  const appended = insertTask(created, '- [ ] Next', marker);
  const tasks = parseTasks(appended);
  assert.equal(tasks.length, 2);
  assert.equal(todoText(tasks[0], tasks[0].title), value);
  assert.equal(tasks[1].line, 7);
  const child = '  - [ ] Child\n  ordinary text\n';
  const note = '- [ ] Parent  \n' + child;
  assert.equal(replaceLine(note, parseTasks(note)[0], null), child);
  assert.equal(parseTasks('- [ ]  \n  paragraph').length, 1);
});

test('edits to task dates, status, and group moves keep continuation lines attached', () => {
  const head = '- [ ] First 🛫 2026-12-17 14:00 📅 2026-12-17 15:00';
  const original = head + '  \n  Second\r\n- [ ] Next';
  const [task] = parseTasks(original);
  const checked = replaceLine(original, task, changeStatus(task, 'x', today));
  assert.deepEqual(parseTasks(checked)[0].continuation, ['Second']);
  assert.ok(checked.endsWith('  \n  Second\r\n- [ ] Next'));
  const draft = { title: 'First', status: ' ', start: { date: today, minute: 900 }, end: { date: today, minute: 960 } };
  const moved = replaceTaskTimes(original, [{ task, draft }], today);
  assert.equal(moved.text, original.replace('15:00', '16:00').replace('14:00', '15:00'));
  assert.deepEqual(parseTasks(moved.text)[0].continuation, moved.moved[0].continuation);
});

test('minute changes on the same day replace both stamps and keep annotations, format and status', () => {
  const source = '- [/] 🎯 项目 #work [start:: 2026-12-17 09:00] [due:: 2026-12-17 10:00] %%notes%% ^id';
  const task = parseTask(source, 0)!;
  const value = timedSchedule(today, { start: 547, end: 623 });
  const line = editTaskFields(task, editTodo(task, undefined, value), today);
  assert.equal(line, source.replace('09:00', '09:07').replace('10:00', '10:23'));
  const scheduled = parseTask('- [ ] Task ⏳ 2026-12-15 11:00', 0)!;
  const changed = editTaskFields(scheduled, editTodo(scheduled, 'Renamed', value), today);
  assert.equal(changed, '- [ ] Renamed 🛫 2026-12-17 09:07 ⏳ 2026-12-17 10:23');
  assert.equal(editTaskFields(task, editTodo(task, undefined, dateSpan(today, today)), today),
    '- [/] 🎯 项目 #work [due:: 2026-12-17] %%notes%% ^id');
  assert.equal(editTaskFields(task, editTodo(task, undefined, { start: null, end: null }), today),
    '- [/] 🎯 项目 #work %%notes%% ^id');
});

test('clearing a time preserves the days occupied by the task, excluding a midnight end', () => {
  const day = { date: today, minute: null };
  const allDay = { start: day, end: day };
  assert.deepEqual(withoutTaskTime(timedSchedule(today, { start: 0, end: 45 })), allDay);
  assert.deepEqual(withoutTaskTime(timedSchedule(today, { start: 1410, end: 1440 })), allDay);
  assert.deepEqual(withoutTaskTime({ start: { date: today, minute: 600 }, end: null }), allDay);
  assert.deepEqual(withoutTaskTime({ start: null, end: { date: today, minute: 0 } }), { start: null, end: day });
  assert.deepEqual(withoutTaskTime({ start: day, end: { date: '2026-12-19', minute: 0 } }), dateSpan(today, '2026-12-18'));
  assert.deepEqual(withoutTaskTime({ start: day, end: { date: '2026-12-19', minute: 5 } }), dateSpan(today, '2026-12-19'));
  assert.equal(withoutTaskTime(allDay), allDay);
});

test('reverse date selection produces one inclusive all-day task across New Year', () => {
  const span = dateSpan('2027-01-02', '2026-12-28');
  assert.deepEqual(span, dateSpan('2026-12-28', '2027-01-02'));
  const task = parseTask('- [ ] Task 🛫 2026-12-29 07:07 📅 2026-12-29 08:02', 0)!;
  assert.equal(editTaskFields(task, editTodo(task, undefined, span), today),
    '- [ ] Task 🛫 2026-12-28 📅 2027-01-02');
});

test('a minute range ending at midnight stays in its starting day in All tasks', () => {
  const line = writeNewTask({ title: 'Late', status: ' ', ...timedSchedule(today, { start: 1439, end: 1440 }) }, today);
  assert.equal(line, '- [ ] Late 🛫 2026-12-17 23:59 📅 2026-12-18 00:00');
  const [item] = groupTodos(note('A.md', [line]), today).today;
  assert.equal(item.minute, 1439);
  const edit = editTodo(item.entry.task, 'Later', item.date!);
  assert.equal(editTaskFields(item.entry.task, edit, today), line.replace('Late', 'Later'));
});

test('renaming completed tasks from any visible day keeps original dates, slots and completion', () => {
  for (const raw of [
    '- [x] Review #work 🛫 2026-12-16 📅 2026-12-20 ✅ 2026-12-17 %%ecn-slot 2026-12-17 14:00-15:00%%',
    '- [x] Review #work 🛫 2026-12-16 23:30 📅 2026-12-17 00:00 ✅ 2026-12-17',
  ]) {
    const task = parseTask(raw, 1)!;
    const draft = editTodo(task, 'Revised', todoStamp(task)!.date);
    assert.equal(editTaskFields(task, draft, today), raw.replace('Review', 'Revised'));
  }
});
