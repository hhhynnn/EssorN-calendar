import assert from 'node:assert/strict';
import test from 'node:test';
import { fieldValue, nextTaskLine, parseTask, taskTags } from '../src/markdown.ts';
import { joinRule, lunarPattern, nextOccurrence, nextRepetition, pickedDates, splitRule } from '../src/recurrence.ts';

test('end by date includes the last day, count includes the current task', () => {
  const rule = 'every 3 days when done until 2026-12-25';
  assert.equal(joinRule(splitRule(rule)), rule);
  assert.equal(nextOccurrence(rule, '2026-12-20', '2026-12-22'), '2026-12-25');
  assert.equal(nextOccurrence(rule, '2026-12-20', '2026-12-23'), null);
  assert.equal(nextOccurrence('every day for 1 time', '2026-12-20', '2026-12-20'), null);
  assert.equal(nextOccurrence('every day until 2026-02-30', '2026-01-01', '2026-01-01'), null);
});

test('completion-based repeats advance the date and counter, preserving the exact time range and labels', () => {
  const task = parseTask('- [x] 复盘 #绩效 🛫 2026-12-21 09:00 📅 2026-12-21 10:30 🔁 every 3 days when done for 2 times ✅ 2026-12-22', 0)!;
  const stamp = { date: '2026-12-22', minute: 795 };
  const next = nextTaskLine(task, stamp)!;
  assert.equal(next, '- [ ] 复盘 #绩效 🛫 2026-12-25 09:00 📅 2026-12-25 10:30 🔁 every 3 days when done for 1 time');
  assert.equal(nextTaskLine(task, { date: stamp.date, minute: 1 }), next);
  assert.equal(nextTaskLine(parseTask(next, 0)!, stamp), null);
  assert.equal(fieldValue(task, 'repeat'), 'every 3 days when done for 2 times');
});

test('recurring day slots follow the new span while unrelated comments stay intact', () => {
  const raw = '- [x] Sprint 🛫 2026-12-28 📅 2026-12-30 🔁 every week' +
    ' %%ecn-slot 2026-12-28 09:07-10:23%% %%ecn-slot 2026-12-30 23:10-24:00%% %%memo%% ^sprint';
  const task = parseTask(raw, 0)!;
  const line = nextTaskLine(task, { date: '2026-12-31', minute: 3 });
  assert.equal(line, '- [ ] Sprint 🛫 2027-01-04 📅 2027-01-06 🔁 every week' +
    ' %%ecn-slot 2027-01-04 09:07-10:23%% %%ecn-slot 2027-01-06 23:10-24:00%% %%memo%%');
  assert.equal(task.raw, raw);
});

test('a new occurrence inherits the latest edited range, including a midnight end', () => {
  const raw = '- [x] Review [start:: 2026-12-30 23:33] [due:: 2026-12-31 00:00] [repeat:: every day when done]';
  const next = nextTaskLine(parseTask(raw, 0)!, { date: '2026-12-31', minute: 789 })!;
  assert.equal(next, '- [ ] Review [start:: 2026-12-31 23:33] [due:: 2027-01-01 00:00] [repeat:: every day when done]');
  const edited = parseTask(next.replace('23:33', '22:15'), 0)!;
  assert.equal(nextTaskLine(edited, { date: '2027-01-01', minute: 10 }),
    '- [ ] Review [start:: 2027-01-01 22:15] [due:: 2027-01-02 00:00] [repeat:: every day when done]');
});

test('picked dates advance only to selected deadlines and shift the entire multi-day task', () => {
  const rule = 'on dates 2026-12-30, 2026-12-28, 2026-12-28';
  assert.deepEqual(pickedDates(rule), ['2026-12-28', '2026-12-30']);
  const raw = '- [x] 评审 [start:: 2026-12-22] [due:: 2026-12-26] [repeat:: ' + rule + ']';
  const stamp = { date: '2026-12-27', minute: null };
  const next = nextTaskLine(parseTask(raw, 0)!, stamp)!;
  assert.equal(next, raw.replace('[x]', '[ ]').replace('12-22', '12-24').replace('12-26', '12-28'));
  assert.equal(nextOccurrence(rule, '2026-12-28', stamp.date), '2026-12-30');
  assert.equal(nextOccurrence(rule, '2026-12-30', stamp.date), null);
});

test('spaced review follows days 1, 2, 4, 7, 15 and continues at 15-day intervals', () => {
  let date = '2026-01-01', rule = 'ebbinghaus 0';
  for (const expected of ['2026-01-02', '2026-01-04', '2026-01-07', '2026-01-15', '2026-01-30', '2026-02-14']) {
    ({ date, rule } = nextRepetition(rule, date, date)!);
    assert.equal(date, expected);
  }
});

test('lunar and statutory schedules use the same calendar as the month view', () => {
  const date = '2026-02-17';
  assert.equal(nextOccurrence(lunarPattern(date, true), date, date), '2027-02-06');
  assert.equal(nextOccurrence(lunarPattern(date, false), date, date), '2026-03-19');
  assert.equal(nextOccurrence('every holiday', '2026-01-01', date), '2026-01-02');
  assert.equal(nextOccurrence('every workday', '2026-01-01', date), '2026-01-04');
  assert.equal(nextOccurrence('every weekday', '2026-01-01', date), '2026-01-02');
});

test('emoji repeat counters do not consume a trailing task label or a block identifier', () => {
  const task = parseTask('- [x] Review 📅 2026-12-22 🔁 every day for 3 times #work ^task', 0)!;
  assert.equal(fieldValue(task, 'repeat'), 'every day for 3 times');
  assert.deepEqual(taskTags(task), ['work']);
  assert.equal(nextTaskLine(task, { date: '2026-12-22', minute: null }),
    '- [ ] Review 📅 2026-12-23 🔁 every day for 2 times #work');
});
