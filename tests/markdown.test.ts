import assert from 'node:assert/strict';
import test from 'node:test';
import { changeStatus, editTaskFields, editorTaskDescription, insertTask, isCancelled, parseTask, parseTasks, replaceLine, resizeTask, shiftDeadline, taskMetadata, taskTags, setTaskLabel, updateAllDayTask, updateTask, validateAllDayEdit, validateDraft, validateExistingTaskEdit, writeNewTask } from '../src/markdown.ts';
import { allDay, cardPalette, defaultLabels, defaultRange, findLabel, normalizeLabels, usualRange } from '../src/settings.ts';
import { allDayOn, arrange, onDay, dropRange, timelineTicks } from '../src/layout.ts';
import { setSlot, slotOn } from '../src/slots.ts';
import { calendarWeeks, parseStamp, plusDays, shiftMonth } from '../src/time.ts';
import { displayTaskTitle, displayTitle } from '../src/task-title.ts';

test('date markers keep their offsets at the start and after Unicode whitespace', () => {
  const task = parseTask('- [ ] 🔺\t🔼\u3000[start:: 2026-12-17 09:30]  📅\uFE0F 2026-12-17 #tag ^keep', 0);
  assert.ok(task);
  assert.equal(task.title, '');
  assert.equal(task.style, 'dataview');
  assert.deepEqual(task.start, { date: '2026-12-17', minute: 570 });
  assert.deepEqual(task.end, { date: '2026-12-17', minute: null });
  assert.deepEqual(task.tokens.map(({ raw }) => raw), ['🔺', '🔼', '[start:: 2026-12-17 09:30]', '📅\uFE0F 2026-12-17 #tag']);
  assert.equal(task.tokens.at(-1)?.suffix, ' #tag');
  assert.equal(task.tail, ' ^keep');
});

test('attached and commented dates stay in the title and empty inline fields stay empty', () => {
  const title = 'A📅 2026-01-01 x[due:: 2026-01-02] %% 📅 2026-01-03 %%';
  const task = parseTask('- [ ] ' + title + ' [due::] 🆔 test', 0);
  assert.ok(task);
  assert.equal(task.title, title);
  assert.equal(task.end, null);
  assert.deepEqual(task.tokens.map(({ field, value }) => [field, value]), [['due', ''], ['id', 'test']]);
});

test('saved labels reject malformed entries and keep the first color for duplicate names', () => {
  const first = { name: ' #Focus ', color: ' #aabbcc ' };
  for (const entry of [null, 42, 'Focus', {}, { name: 1, color: '#123456' }, { name: 'Work', color: [] }]) {
    assert.equal(normalizeLabels([first, entry]), undefined);
  }
  assert.deepEqual(normalizeLabels([first, { name: 'focus', color: '#123456' }]), [{ name: 'Focus', color: '#AABBCC' }]);
  assert.deepEqual(normalizeLabels([]), []);
});

test('week and day cards share preset palettes without replacing custom label colors', () => {
  assert.equal(cardPalette(), 'task');
  for (const chinese of [true, false]) {
    const labels = defaultLabels(chinese);
    assert.deepEqual(labels.map(cardPalette), ['meeting', 'task', 'study', 'daily']);
    assert.equal(cardPalette(findLabel(['daily'], labels)), 'daily');
    assert.equal(cardPalette(findLabel(['会议'], labels)), 'meeting');
    assert.equal(cardPalette({ ...labels[0], color: '#ABCDEF' }), 'custom');
    assert.equal(cardPalette({ ...labels[3], name: 'Focus' }), 'custom');
  }
});

test('the usual time preset always points to a non-full-day range', () => {
  const workingHours = { start: 540, end: 1080 };
  assert.deepEqual(usualRange(workingHours, allDay), workingHours);
  assert.deepEqual(usualRange(allDay, workingHours), workingHours);
  assert.deepEqual(usualRange(allDay, allDay), defaultRange);
});

test('timeline labels preserve the range endpoints and leave room for nearby hours', () => {
  const range = { start: 465, end: 1275 };
  const compact = [465, 540, 600, 660, 720, 780, 840, 900, 960, 1020, 1080, 1140, 1200, 1275];
  assert.deepEqual(timelineTicks(range, 728), compact);
  assert.deepEqual(timelineTicks(range, 756), [465, 480, ...compact.slice(1, -1), 1260, 1275]);
  assert.deepEqual(timelineTicks({ start: 0, end: 360 }, 45), [0, 180, 360]);
  assert.deepEqual(timelineTicks(range, 0), [465, 1275]);
});

const date = '2026-12-16';
const draft = { title: 'Planning #work', status: ' ', start: { date, minute: 555 }, end: { date, minute: 600 } };
const original = `- [ ] [[Review plan|Plan]] #work ➕ ${date} 🛫 ${date} 09:00 📅 ${date} 10:00 🔁 every week ^demo`;

test('task titles show full wikilink paths, aliases, Markdown labels, and bare URLs as text', () => {
  const title = '🎯 Review [[Projects/Plan#Intro]] [[Projects/Other|Draft]] [site](https://example.org/#details) https://example.org #work %%private%%';
  assert.equal(displayTitle(title), '🎯 Review Projects/Plan#Intro Draft site https://example.org');
});

function task(line = original, index = 0) {
  const parsed = parseTask(line, index);
  assert.ok(parsed);
  return parsed;
}

test('sidebar titles retain task annotations and text between scheduling fields', () => {
  const cases = [
    ['Review #work 🔺 🆔 prepare ⛔ draft 🏁 keep', 'Review 🆔 prepare ⛔ draft 🏁 keep'],
    ['Review [id::approve] [dependsOn::prepare] [onCompletion::keep] [priority::high]',
      'Review [id::approve] [dependsOn::prepare] [onCompletion::keep]'],
    [`Review 🛫 ${date} 08:30 before the deadline`, 'Review before the deadline'],
  ];
  for (const [source, title] of cases) {
    const raw = `- [ ] 🎯 ${source} 📅 ${date} 10:00 and follow up #work ^proof %%[owner::]%%`;
    const parsed = task(raw);
    assert.equal(displayTaskTitle(parsed), `🎯 ${title} and follow up ^proof`);
    assert.equal(displayTaskTitle(parsed, '🎯'), `${title} and follow up ^proof`);
    assert.equal(parsed.raw, raw);
    assert.deepEqual(taskMetadata(parsed), [['owner', '']]);
  }
});

test('creates real Markdown with dates, tags, and optional status', () => {
  assert.equal(writeNewTask(draft, date), `- [ ] Planning #work 🛫 ${date} 09:15 📅 ${date} 10:00`);
  const checked = writeNewTask({ ...draft, status: 'x' }, date);
  assert.match(checked, /- \[x\].*✅ 2026-12-16$/);
});

test('cancelled plans leave the calendar while checked tasks with old cancellation dates stay visible', () => {
  const plain = `- [ ] Pending 🛫 ${date} 09:00 📅 ${date} 10:00`;
  assert.equal(isCancelled(task(plain)), false);
  assert.equal(isCancelled(task(plain.replace('[ ]', '[-]'))), true);
  assert.equal(isCancelled(task(`${plain} ❌ ${date}`)), true);
  assert.equal(isCancelled(task(`${plain} [cancelled:: ${date}]`)), true);
  assert.equal(isCancelled(task(`${plain.replace('[ ]', '[X]')} ✅ ${date} ❌ ${date}`)), false);
});

test('editing dates preserves a repeat rule and block identifier', () => {
  const updated = updateTask(task(), draft, date);
  assert.equal(updated, `- [ ] Planning #work ➕ ${date} 🛫 ${date} 09:15 📅 ${date} 10:00 🔁 every week ^demo`);
  const checked = changeStatus(task(updated), 'x', date);
  assert.match(checked, /^- \[x\].*🔁 every week ✅ 2026-12-16 \^demo$/);
  assert.equal(changeStatus(task(checked), ' ', date), updated);
});

test('editing a task compares explicit dates and leaves the timeline preview out of the note', () => {
  const dueOnly = task(`- [ ] Review 🆔 prep 📅 ${date} 10:30 %%[phase::ready]%% ^due`);
  const edit = { title: dueOnly.title, status: dueOnly.status, start: null, end: dueOnly.end };
  assert.equal(editTaskFields(dueOnly, edit, date), dueOnly.raw);
  const changed = { ...edit, end: { date, minute: 645 } };
  assert.equal(editTaskFields(dueOnly, changed, date), dueOnly.raw.replace('10:30', '10:45'));
  assert.equal(editTaskFields(dueOnly, { ...edit, end: null }, date),
    '- [ ] Review 🆔 prep %%[phase::ready]%% ^due');

  const planned = task(`- [ ] Review ⏳ ${date} 10:30 ^scheduled`);
  const planningEdit = { ...edit, end: null };
  assert.equal(validateExistingTaskEdit(planningEdit), true);
  assert.equal(editTaskFields(planned, planningEdit, date), planned.raw);
  assert.equal(editTaskFields(planned, changed, date),
    `- [ ] Review ⏳ ${date} 10:30 📅 ${date} 10:45 ^scheduled`);
  const mixed = task(`- [ ] Review [id::prepare] ⏳ ${date} 10:30 ^scheduled`);
  assert.equal(editTaskFields(mixed, { ...planningEdit, extra: { scheduled: `${date} 10:45` } }, date),
    mixed.raw.replace('10:30', '10:45'));
  assert.equal(validateExistingTaskEdit({ ...changed, start: { date, minute: 660 } }), false);
  assert.equal(validateExistingTaskEdit({ ...changed, start: { date, minute: null } }), true);
});

test('editing visible task annotations preserves scheduling fields, comments, tags, and Markdown links', () => {
  const raw = `- [ ] 🎯 Review [[Plan|Draft]] #work 🆔 doc ⛔ prep 🏁 keep [priority::high] 🛫 ${date} 09:00 before shipping 📅 ${date} 10:00 %%[phase::ready]%% ^old`;
  const source = task(raw);
  const description = 'Review [[Plan|Draft]] 🆔 doc ⛔ prep 🏁 keep before shipping ^old';
  assert.equal(editorTaskDescription(source), description);
  const base = { title: source.title, status: source.status, start: source.start, end: source.end };
  assert.equal(editTaskFields(source, { ...base, editorDescription: description }, date), raw);
  for (const [before, after] of [['Review', 'Publish'], ['🆔 doc', '🆔 final'], ['^old', '^new']]) {
    const edited = editTaskFields(source, { ...base, editorDescription: description.replace(before, after) }, date);
    assert.equal(edited, raw.replace(before, after));
  }
  const rewritten = editTaskFields(source, { ...base, editorDescription: 'Publish the final draft' }, date);
  const result = task(rewritten);
  assert.equal(editorTaskDescription(result), 'Publish the final draft');
  assert.deepEqual(result.start, source.start);
  assert.deepEqual(result.end, source.end);
  assert.deepEqual(taskMetadata(result), [['phase', 'ready']]);
  assert.deepEqual(taskTags(result), ['work']);
  assert.ok(rewritten.includes('[priority::high]'));
});

test('renaming and retagging together keeps a configured tag prefix first', () => {
  const source = task(`- [ ] #plan Review #work 📅 ${date} 10:00 ^old`);
  const edit = { title: '#plan Review #ready', status: ' ', start: null, end: source.end,
    editorDescription: 'Publish ^old', replaceTagSuffixes: true };
  assert.equal(editTaskFields(source, edit, date, '#plan'),
    `- [ ] #plan Publish #ready 📅 ${date} 10:00 ^old`);
  const empty = task(`- [ ] #plan 📅 ${date} 10:00`);
  assert.equal(editTaskFields(empty, { ...edit, title: empty.title, editorDescription: 'Publish', replaceTagSuffixes: false }, date, '#plan'),
    `- [ ] #plan Publish 📅 ${date} 10:00`);
});

test('updates Dataview dates in place and preserves unrelated text', () => {
  const line = `  1. [/] Review [start:: ${date}T09:00] [due:: ${date}T10:00] [workstream:: ABC] ^a`;
  const updated = updateTask(task(line), { ...draft, title: 'Review', status: '/' }, date);
  assert.equal(updated, `  1. [/] Review [start:: ${date} 09:15] [due:: ${date}T10:00] [workstream:: ABC] ^a`);
  const movedEnd = updateTask(task(line), { ...draft, title: 'Review', status: '/', end: { date, minute: 630 } }, date);
  assert.equal(movedEnd, `  1. [/] Review [start:: ${date} 09:15] [due:: ${date} 10:30] [workstream:: ABC] ^a`);
  const checked = task(`- [x] Review [start:: ${date} 09:15] [completion:: ${date}] [workstream:: ABC]`);
  assert.equal(changeStatus(checked, ' ', date), `- [ ] Review [start:: ${date} 09:15] [workstream:: ABC]`);
});

test('editing an all-day task preserves its existing date precision and optional start', () => {
  const raw = `- [ ] Before [due:: ${date}] [scheduled:: ${date}T09:00] %%keep%% ^a`;
  const edit = { title: 'After', start: null, end: { date, minute: null }, status: ' ' };
  assert.equal(validateAllDayEdit(edit), true);
  assert.equal(validateDraft(edit), false);
  assert.equal(updateAllDayTask(task(raw), edit, date), raw.replace('Before', 'After'));

  const last = plusDays(date, 1);
  const long = `- [ ] Before 🛫 ${date}T09:00 📅 ${last}T10:30 ^b`;
  const previous = task(long);
  assert.equal(updateAllDayTask(previous, { ...edit, start: previous.start, end: previous.end }, date),
    long.replace('Before', 'After'));
  assert.equal(validateAllDayEdit({ ...edit, start: { date: last, minute: null } }), false);
});

test('placing a multi-day task adds an independent time on the landing day and preserves the span', () => {
  const path = 'Journal.md';
  const next = plusDays(date, 1);
  for (const raw of [
    '- [ ] Task 🛫 ' + date + ' 📅 ' + next + ' ^ref',
    '- [ ] Review 🛫 ' + date + ' 15:00 📅 ' + next + ' 18:00 %%[phase:: A]%% ^ref',
  ]) {
    const source = { path, task: task(raw) };
    const hours = { start: 0, end: 1440 };
    const first = dropRange(source, date, 630, hours);
    assert.deepEqual(first, { start: 630, end: 660 });
    assert.deepEqual(dropRange(source, plusDays(next, 1), 630, hours), first);
    const added = task(setSlot(source.task, date, first));
    assert.deepEqual(added.start, source.task.start);
    assert.deepEqual(added.end, source.task.end);
    assert.equal(added.title, source.task.title);
    assert.ok(added.raw.endsWith(' ^ref'));
    assert.equal(slotOn(added, next), undefined);
    const both = task(setSlot(added, next, { start: 775, end: 816 }));
    const edited = task(setSlot(both, date, { start: 547, end: 623 }));
    const entry = { path, task: edited };
    assert.ok(allDayOn(entry, date) && allDayOn(entry, next));
    assert.deepEqual(arrange([entry], date, hours).map(b => [b.start, b.end]), [[547, 623]]);
    assert.deepEqual(arrange([entry], next, hours).map(b => [b.start, b.end]), [[775, 816]]);
    assert.equal(setSlot(task(setSlot(edited, next, null)), date, null), raw);
  }
});

test('inline metadata keeps later dates and is preserved when resizing or changing a visible tag', () => {
  const comment = '%%[phase:: #design 🛫 2099-01-01 50%  reviewed]%%';
  const raw = `- [ ] Review ${comment} #design 🛫 ${date} 09:00 📅 ${date} 10:00 %%[reviewer::]%% ^ref`;
  const parsed = task(raw);
  assert.deepEqual(parsed.start, { date, minute: 540 });
  assert.deepEqual(parsed.end, { date, minute: 600 });
  assert.deepEqual(taskMetadata(parsed), [['phase', '#design 🛫 2099-01-01 50%  reviewed'], ['reviewer', '']]);
  assert.deepEqual(taskTags(parsed), ['design']);
  const removed = setTaskLabel(parsed, null, date);
  assert.equal(removed, raw.replace('%% #design 🛫', '%% 🛫'));
  assert.deepEqual(taskTags(task(removed)), []);
  assert.equal(resizeTask(parsed, 'end', { date, minute: 630 }, date), raw.replace('10:00', '10:30'));
});

test('schedule headings get one blank line before the list and report the saved task line', () => {
  const title = '## EssorN 日程';
  const first = '- [ ] First', second = '- [ ] Second';
  for (const source of ['', title, title + '\n', title + '\n\n', title + '\n\n\n## Next']) {
    let line = -1;
    const one = insertTask(source, first, '', undefined, 'EssorN 日程', at => { line = at; });
    assert.equal(line, 2);
    assert.equal(one.split('\n')[line], first);
    const two = insertTask(one, second, '', undefined, 'EssorN 日程', at => { line = at; });
    assert.equal(line, 3);
    assert.ok(two.startsWith([title, '', first, second, ''].join('\n')));
    if (source.includes('## Next')) assert.ok(two.endsWith('\n\n\n## Next'));
  }
  let saved = -1;
  const tight = '## Work\r\n' + first + '\r\n\r\n## Next';
  const added = insertTask(tight, second, 'Work', undefined, '', at => { saved = at; });
  assert.equal(added, '## Work\r\n\r\n- [ ] First\r\n- [ ] Second\r\n\r\n## Next');
  assert.equal(saved, 3);
  assert.equal(insertTask('', first, 'Work'), '## Work\n\n- [ ] First\n');
  assert.equal(insertTask('', first, '%% Work %%'), '%% Work %%\n- [ ] First\n');
});

test('writes to the requested section of a CRLF daily note', () => {
  const file = '# Diary\r\n\r\n## Agenda\r\n\r\n- Existing\r\n\r\n## Other\r\nDo not alter\r\n';
  const added = insertTask(file, original, 'Agenda');
  assert.equal(added, file.replace('- Existing\r\n', `- Existing\r\n${original}\r\n`));
  const updated = replaceLine(added, task(original, 1), '- [x] Edited');
  assert.equal(updated, added.replace(original, '- [x] Edited'));
  assert.equal(replaceLine(added, task(original, 1), null), file);
  assert.throws(() => replaceLine(file, task(), null), /changed/);
});

test('ignores examples in code and comments, with a comment section marker', () => {
  const file = ['---', original, '---', '```markdown', original, '```', '%% hidden', original, '%%', '%% Tasks %%', original].join('\n');
  assert.deepEqual(parseTasks(file).map((entry) => entry.line), [10]);
  assert.match(insertTask('%% Tasks %%\n\n## Notes\n', original, '%% Tasks %%'), /%% Tasks %%\n- \[ \].*\n\n## Notes/);
});

test('adds tasks to the real heading and preserves Markdown with mixed line endings', () => {
  const file = '# Diary\r\n\r\n```markdown\n## Agenda\n```\n%%\r\n## Agenda\r\n%%\n\n## Agenda\r\n- Existing\n\n## Other\r\nKeep this.';
  const expected = file.replace('- Existing\n', `- Existing\n${original}\n`);
  const added = insertTask(file, original, '## Agenda');
  assert.equal(added, expected);
  assert.equal(replaceLine(added, task(original), null), file);
});

test('removing a duplicate task refuses a stale selection after another edit changed its position', () => {
  const file = `## First\n${original}\n\n## Second\n${original}\n`;
  const [first, second] = parseTasks(file);
  assert.equal(replaceLine(file, second, null), `## First\n${original}\n\n## Second\n`);
  assert.throws(() => replaceLine(replaceLine(file, first, null), second, null), /changed|uniquely/);
  assert.throws(() => replaceLine(`A note was inserted\n${file}`, second, null), /changed|uniquely/);
});

test('validates calendar dates and midnight boundaries', () => {
  assert.equal(parseStamp('2026-02-30 10:00'), null);
  assert.equal(plusDays('2026-12-31', 1), '2027-01-01');
  assert.equal(validateDraft({ ...draft, start: { date, minute: 1440 }, end: { date: plusDays(date, 1), minute: 0 } }), false);
});

test('month navigation keeps week 53 across New Year and includes leap day', () => {
  assert.equal(shiftMonth('2026-12-31', 1), '2027-01-01');
  assert.equal(shiftMonth('2024-03-31', -1), '2024-02-01');
  const december = calendarWeeks('2026-12-16');
  assert.deepEqual(december.map(({ number }) => number), [49, 50, 51, 52, 53, 1]);
  assert.deepEqual(december[4].days, [
    '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03',
  ]);
  assert.deepEqual(calendarWeeks('2027-01-01')[0], december[4]);
  assert.ok(calendarWeeks('2024-02-01').some(({ days }) => days.includes('2024-02-29')));
  const sunday = { firstDay: 0, januaryDay: 1 };
  const first = calendarWeeks('2027-01-01', sunday)[0];
  assert.equal(first.number, 1);
  assert.deepEqual(first.days, [
    '2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02',
  ]);
  assert.deepEqual(calendarWeeks('2026-12-16', sunday)[4], first);
});

test('postponing preserves the due time and setting a relative deadline preserves the field precision', () => {
  const original = task('- [ ] Send recap [start:: 2026-12-30 09:30] [due:: 2026-12-31 10:15] [workstream:: ABC] ^task');
  assert.equal(shiftDeadline(original, 3, { date: '2026-12-16', minute: 780 }, false),
    '- [ ] Send recap [start:: 2026-12-30 09:30] [due:: 2027-01-03 10:15] [workstream:: ABC] ^task');
  const now = { date: '2026-12-30', minute: 15 * 60 + 37 };
  assert.equal(shiftDeadline(original, 7, now, true),
    '- [ ] Send recap [start:: 2026-12-30 09:30] [due:: 2027-01-06 15:37] [workstream:: ABC] ^task');
  const dayOnly = task('- [ ] Send recap 📅 2026-12-31');
  assert.equal(shiftDeadline(dayOnly, 1, now, true), dayOnly.raw);
  const noDeadline = task('- [ ] Send recap 🛫 2026-12-30 09:30');
  assert.equal(shiftDeadline(noDeadline, 1, now, true), noDeadline.raw + ' 📅 2026-12-31');
});

test('choosing a task label replaces the previous selection without changing timestamps or the task prefix', () => {
  const source = task(`- [ ] 🎯 Recap #unknown 🛫 ${date} 09:00 📅 ${date} 10:00 #会议 #学习 ^task`);
  assert.deepEqual(taskTags(source), ['unknown', '会议', '学习']);
  assert.equal(findLabel(taskTags(source), defaultLabels(true))?.color, '#8867B1');
  assert.equal(setTaskLabel(source, null, date), `- [ ] 🎯 Recap 🛫 ${date} 09:00 📅 ${date} 10:00 ^task`);
  assert.equal(setTaskLabel(source, '团队/复盘', date), `- [ ] 🎯 Recap #团队/复盘 🛫 ${date} 09:00 📅 ${date} 10:00 ^task`);
  const marked = task('- [ ] #plan Review #design 📅 2026-12-18 #study ^id');
  assert.equal(setTaskLabel(marked, 'work', date, '#plan'), '- [ ] #plan Review #work 📅 2026-12-18 ^id');
  assert.deepEqual(taskTags(marked, '#plan'), ['design', 'study']);
  assert.deepEqual(normalizeLabels([{ name: '#团队/复盘', color: '#aa6633' }]), [{ name: '团队/复盘', color: '#AA6633' }]);
  assert.equal(normalizeLabels([{ name: 'broken tag', color: '#AA6633' }]), undefined);
  assert.equal(updateTask(source, { ...draft, start: source.start!, end: source.end!, title: '🎯 Recap #unknown #学习', replaceTagSuffixes: true }, date),
    `- [ ] 🎯 Recap #unknown #学习 🛫 ${date} 09:00 📅 ${date} 10:00 ^task`);
});

test('lays out overlapping blocks side by side, with isolated blocks full width', () => {
  const entry = (title: string, from: string, to: string) => ({ path: 'Journal/test.md', task: task(`- [ ] ${title} 🛫 ${date} ${from} 📅 ${date} ${to}`) });
  const blocks = arrange([entry('A', '09:00', '10:00'), entry('B', '09:30', '10:00'), entry('C', '10:00', '11:00')], date, { start: 510, end: 1320 });
  assert.deepEqual(blocks.map(({ lane, lanes, span }) => [lane, lanes, span]), [[0, 2, 1], [1, 2, 1], [0, 1, 1]]);
});

test('keeps lane positions when the visible hours clip overlapping tasks', () => {
  const entry = (title: string, start: string, end: string) => ({
    path: 'Journal/test.md', task: task(`- [ ] ${title} 🛫 ${date} ${start} 📅 ${date} ${end}`),
  });
  const entries = [
    entry('Early', '08:00', '08:58'), entry('Later', '08:05', '08:59'), entry('Before the window', '08:10', '08:25'),
    entry('Closing', '21:45', '22:20'), entry('After the window', '22:05', '22:30'),
  ];
  const blocks = arrange(entries, date, { start: 510, end: 1320 });
  assert.deepEqual(blocks.map(({ task: item, start, end, lane, lanes, span }) => [item.title, start, end, lane, lanes, span]), [
    ['Early', 510, 538, 0, 3, 1], ['Later', 510, 539, 1, 3, 1], ['Closing', 1305, 1320, 0, 2, 1],
  ]);
});

test('midnight is a continuation only when the task really runs into the next day', () => {
  const first = '2026-12-15';
  const entry = { path: 'Journal.md', task: task(`- [ ] Overnight 🛫 ${first} 23:00 📅 ${date} 01:00 ^task`) };
  assert.deepEqual(onDay(entry, first), { start: 1380, end: 1440, continuesBefore: false, continuesAfter: true });
  assert.deepEqual(onDay(entry, date), { start: 0, end: 60, continuesBefore: true, continuesAfter: false });

  const ending = resizeTask(entry.task, 'end', { date, minute: 0 }, date);
  assert.equal(ending, `- [ ] Overnight 🛫 ${first} 23:00 📅 ${date} 00:00 ^task`);
  const exactEnd = { ...entry, task: task(ending) };
  assert.deepEqual(onDay(exactEnd, first), { start: 1380, end: 1440, continuesBefore: false, continuesAfter: false });
  assert.equal(onDay(exactEnd, date), null);
});

test('puts date-only and long tasks above the timeline without taking time grid lanes', () => {
  const entry = (fields: string) => ({ path: 'Journal.md', task: task(`- [ ] Task ${fields}`) });
  const dueDate = entry(`📅 ${date}`);
  const dateRange = entry(`🛫 2026-12-15 📅 2026-12-17`);
  const long = entry(`🛫 2026-12-15 15:00 📅 ${date} 15:00`);
  const overnight = entry(`🛫 2026-12-15 23:30 📅 ${date} 09:00`);
  assert.deepEqual(allDayOn(dueDate, date), dueDate);
  assert.deepEqual(allDayOn(dateRange, date), dateRange);
  assert.equal(allDayOn(dateRange, '2026-12-18'), null);
  assert.equal(allDayOn(entry(`🛫 ${date}`), date), null);
  assert.equal(allDayOn(entry(`⏳ ${date}`), date), null);
  assert.deepEqual(allDayOn(long, date), { ...long, timeLabel: '15:00 → 15:00' });
  assert.equal(allDayOn(overnight, date), null);
  const [block] = arrange([dueDate, dateRange, long, overnight], date, { start: 510, end: 1320 });
  assert.equal(block.task, overnight.task);
  assert.deepEqual([block.start, block.end, block.lanes], [510, 540, 1]);
});

test('a task with only a deadline is laid out before the deadline and labeled with its time', () => {
  const entry = { path: 'Journal.md', task: task(`- [ ] Deadline 📅 ${date} 09:30`) };
  assert.deepEqual(onDay(entry, date), { start: 555, end: 570, continuesBefore: false, continuesAfter: false, point: 570 });
  const startOnly = { ...entry, task: task(`- [ ] Start 🛫 ${date} 23:55`) };
  assert.deepEqual(onDay(startOnly, date), { start: 1435, end: 1440, continuesBefore: false, continuesAfter: false, point: 1435 });
  assert.equal(onDay(startOnly, '2026-12-17'), null);
});

test('adding a start time to a deadline-only task puts it before the existing due field', () => {
  const raw = `- [ ] Review 📅 ${date} 13:45 #work ^ref`;
  assert.equal(updateTask(task(raw), { title: 'Review', status: ' ', start: { date, minute: 810 }, end: { date, minute: 825 } }, date),
    `- [ ] Review 🛫 ${date} 13:30 📅 ${date} 13:45 #work ^ref`);
});

test('repeating occurrences handle month ends, weekdays, and scheduled completion', async () => {
  const { nextOccurrence } = await import('../src/recurrence.ts');
  const { nextTaskLine } = await import('../src/markdown.ts');
  assert.equal(nextOccurrence('every month', '2026-01-31', '2026-01-31'), '2026-02-28');
  assert.equal(nextOccurrence('every weekday', '2026-12-18', '2026-12-18'), '2026-12-21');
  // Wednesday finishes the active week. Resume on Monday of the next active week.
  assert.equal(nextOccurrence('every 2 weeks on Monday, Wednesday', date, date), '2026-12-28');
  assert.equal(nextOccurrence('every 2 weeks on Monday, Wednesday', '2026-12-28', date), '2026-12-30');
  assert.equal(nextOccurrence('every week on Sunday, Monday', '2026-12-19', date), '2026-12-20');
  assert.equal(nextOccurrence('every day when done', date, '2026-12-19'), '2026-12-20');
  assert.equal(nextOccurrence('every day when done', date, '2026-12-12'), '2026-12-13');
  const checked = changeStatus(task(), 'x', date);
  const following = nextTaskLine(task(checked), { date, minute: 14 * 60 + 3 });
  assert.ok(following);
  assert.ok(!following.includes('➕'));
  assert.match(following, /\[ \].*🛫 2026-12-23 09:00.*📅 2026-12-23 10:00.*🔁 every week$/);
  assert.equal(replaceLine(original, task(), checked, following), `${checked}\n${following}`);
  assert.equal(replaceLine(`${original}\n${following}\n`, task(), checked, following), `${checked}\n${following}\n`);
});

test('when-done tasks shift dates together and keep all three clock times across midnight', async () => {
  const { nextTaskLine } = await import('../src/markdown.ts');
  const repeat = '- [ ] Check 🔁 every 2 days when done 🛫 2026-12-17 19:00 ⏳ 2026-12-18 09:30 📅 2026-12-18 10:47';
  const checked = changeStatus(task(repeat), 'x', date);
  const next = nextTaskLine(task(checked), { date: '2026-12-19', minute: 14 * 60 + 3 });
  assert.ok(next);
  assert.match(next, /🛫 2026-12-20 19:00 ⏳ 2026-12-21 09:30 📅 2026-12-21 10:47/);

  const same = '- [ ] Check 🔁 every 2 days when done 🛫 2026-12-18 09:20 📅 2026-12-18 10:47';
  const sameChecked = changeStatus(task(same), 'x', date);
  const following = nextTaskLine(task(sameChecked), { date, minute: 10 * 60 + 47 });
  assert.ok(following);
  assert.equal(replaceLine(same, task(same), sameChecked, following), `${sameChecked}\n${following}`);
  const repeated = `${same}\n${following}`;
  assert.equal(following, same);
  assert.throws(() => replaceLine(repeated, task(same), sameChecked, following), /uniquely/);
  assert.equal(replaceLine(repeated, parseTasks(repeated)[0], sameChecked, following), `${sameChecked}\n${following}`);
});

test('repeat editor rules round-trip and monthly and weekend patterns advance correctly', async () => {
  const { nextOccurrence, parseRepeatSchedule, writeRepeatSchedule } = await import('../src/recurrence.ts');
  for (const rule of [
    'every 2 weeks on Monday, Friday when done', 'every month on the last', 'every 2 months on the 31st',
    'every month on the 10th', 'every month on the 12th', 'every year',
  ]) {
    const schedule = parseRepeatSchedule(rule);
    assert.ok(schedule, rule);
    assert.equal(writeRepeatSchedule(schedule), rule);
  }
  assert.equal(parseRepeatSchedule('every month on the 32nd'), null);
  assert.equal(parseRepeatSchedule('every month on the lastth'), null);
  assert.equal(parseRepeatSchedule('every 0 days'), null);
  assert.equal(nextOccurrence('every month on the 31st', '2026-01-31', date), '2026-02-28');
  assert.equal(nextOccurrence('every 2 months on the last', '2027-12-03', date), '2028-02-29');
  assert.equal(nextOccurrence('every weekend', '2026-12-19', date), '2026-12-20');
});
