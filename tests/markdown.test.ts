import assert from 'node:assert/strict';
import test from 'node:test';
import { changeStatus, insertTask, parseTask, parseTasks, replaceLine, updateTask, validateDraft, writeNewTask } from '../src/markdown.ts';
import { arrange, onDay } from '../src/layout.ts';
import { parseStamp, plusDays } from '../src/time.ts';

const date = '2026-12-16';
const draft = { title: 'Planning #work', status: ' ', start: { date, minute: 555 }, end: { date, minute: 600 } };
const original = `- [ ] [[Review plan|Plan]] #work ➕ ${date} 🛫 ${date} 09:00 📅 ${date} 10:00 🔁 every week ^demo`;

function task(line = original, index = 0) {
  const parsed = parseTask(line, index);
  assert.ok(parsed);
  return parsed;
}

test('creates real Markdown with dates, tags, and optional status', () => {
  assert.equal(writeNewTask(draft, date), `- [ ] Planning #work ➕ ${date} 🛫 ${date} 09:15 📅 ${date} 10:00`);
  const checked = writeNewTask({ ...draft, status: 'x' }, date);
  assert.match(checked, /- \[x\].*✅ 2026-12-16$/);
});

test('editing dates preserves a repeat rule and block identifier', () => {
  const updated = updateTask(task(), draft, date);
  assert.equal(updated, `- [ ] Planning #work ➕ ${date} 🛫 ${date} 09:15 📅 ${date} 10:00 🔁 every week ^demo`);
  const checked = changeStatus(task(updated), 'x', date);
  assert.match(checked, /^- \[x\].*🔁 every week ✅ 2026-12-16 \^demo$/);
  assert.equal(changeStatus(task(checked), ' ', date), updated);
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

test('validates calendar dates and midnight boundaries', () => {
  assert.equal(parseStamp('2026-02-30 10:00'), null);
  assert.equal(plusDays('2026-12-31', 1), '2027-01-01');
  assert.equal(validateDraft({ ...draft, start: { date, minute: 1440 }, end: { date: plusDays(date, 1), minute: 0 } }), false);
});

test('lays out overlapping blocks side by side, with isolated blocks full width', () => {
  const entry = (title: string, from: string, to: string) => ({ path: 'Journal/test.md', task: task(`- [ ] ${title} 🛫 ${date} ${from} 📅 ${date} ${to}`) });
  const blocks = arrange([entry('A', '09:00', '10:00'), entry('B', '09:30', '10:00'), entry('C', '10:00', '11:00')], date, { start: 510, end: 1320 });
  assert.deepEqual(blocks.map(({ lane, lanes, span }) => [lane, lanes, span]), [[0, 2, 1], [1, 2, 1], [0, 1, 1]]);
  const overnight = { path: 'test.md', task: task(`- [ ] Overnight 🛫 2026-12-15 23:00 📅 ${date} 01:00`) };
  assert.deepEqual(onDay(overnight, date), { start: 0, end: 60 });
});

test('repeating occurrences handle month ends, weekdays, and scheduled completion', async () => {
  const { nextOccurrence } = await import('../src/recurrence.ts');
  const { nextTaskLine } = await import('../src/markdown.ts');
  assert.equal(nextOccurrence('every month', '2026-01-31', '2026-01-31'), '2026-02-28');
  assert.equal(nextOccurrence('every weekday', '2026-12-18', '2026-12-18'), '2026-12-21');
  assert.equal(nextOccurrence('every 2 weeks on Monday, Wednesday', date, date), '2026-12-28');
  assert.equal(nextOccurrence('every day when done', date, '2026-12-19'), '2026-12-20');
  const checked = changeStatus(task(), 'x', date);
  const following = nextTaskLine(task(checked), date);
  assert.ok(following);
  assert.match(following, /\[ \].*🛫 2026-12-23 09:00.*📅 2026-12-23 10:00.*🔁 every week$/);
  assert.equal(replaceLine(original, task(), checked, following), `${checked}\n${following}`);
  assert.equal(replaceLine(`${original}\n${following}\n`, task(), checked, following), `${checked}\n${following}\n`);
});
