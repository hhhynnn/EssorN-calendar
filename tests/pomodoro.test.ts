import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Timer } from '../src/pomodoro/timer.ts';
import { totals } from '../src/pomodoro/records.ts';
import { convertLegacyFocus, focusData, focusNoteLines, interval, readFocus, writeFocus, type FocusRefs } from '../src/pomodoro/journal.ts';
import { parseTasks } from '../src/markdown.ts';

const midnight = new Date(2026, 11, 23).getTime();
const today = '2026-12-23', yesterday = '2026-12-22';
const stats = (timer: Timer, date = today) => totals(timer.log.rows(date, []));
function started(at = midnight, seconds = 25 * 60) {
  const timer = new Timer();
  timer.log.task = { path: '项目/评审.md', line: 15, title: '复核 🎯 [[稿件]] #评审 %%备注%%' };
  timer.setSeconds(seconds);
  timer.toggle(at);
  return timer;
}

test('a paused round excludes the gap, editing time preserves work and resetting retains history', () => {
  const timer = started();
  timer.toggle(midnight + 30000);
  timer.adjust(60, midnight + 40000);
  timer.toggle(midnight + 90000);
  timer.reset(midnight + 120000);
  assert.deepEqual(stats(timer), { ms: 60000, count: 0 });
  assert.equal(timer.log.pending.length, 1);
  assert.equal(timer.log.pending[0].task?.line, 15);
  timer.switchMode('shortBreak', midnight + 130000);
  timer.toggle(midnight + 140000);
  assert.equal(timer.tick(midnight + 450000), true);
  timer.switchMode('longBreak', midnight + 460000);
  timer.toggle(midnight + 480000);
  timer.reset(midnight + 1480000);
  assert.deepEqual(stats(timer), { ms: 60000, count: 0 });
  assert.deepEqual(timer.durations, { focusTime: 1500, shortBreak: 300, longBreak: 900 });
});

test('a delayed tick splits across midnight and credits completion only on the deadline day', () => {
  const timer = started(midnight - 10 * 60000);
  assert.equal(timer.tick(midnight + 20 * 60000), true);
  assert.deepEqual(stats(timer, yesterday), { ms: 600000, count: 0 });
  assert.deepEqual(stats(timer), { ms: 1200000, count: 1 });
  assert.equal(timer.log.pending.length, 2);
  assert.equal(timer.log.current?.overtime, 300000);
  assert.equal(interval(timer.log.pending[0]), '23:50–24:00');
  assert.equal(interval(timer.log.current!), '00:00–00:20');
  timer.reset(midnight + 21 * 60000);
  assert.equal(timer.log.pending.length, 2);
  assert.deepEqual(stats(timer), { ms: 1260000, count: 1 });
});

test('when the deadline falls before midnight, overnight overtime has no second completion', () => {
  const timer = started(midnight - 120000, 60);
  const restored = new Timer(JSON.parse(JSON.stringify(timer)));
  assert.equal(restored.tick(midnight + 120000), true);
  const again = new Timer(JSON.parse(JSON.stringify(restored)));
  assert.equal(again.tick(midnight + 180000), false);
  again.switchMode('shortBreak', midnight + 180000);
  assert.deepEqual(stats(again, yesterday), { ms: 120000, count: 1 });
  assert.deepEqual(stats(again), { ms: 180000, count: 0 });
  assert.equal(again.log.pending[0].overtime, 60000);
  assert.equal(again.log.pending[1].overtime, 180000);
});

test('exact midnight, manual zero and extending a completed round count once', () => {
  const timer = started(midnight - 5000, 5);
  timer.tick(midnight);
  assert.deepEqual(stats(timer, yesterday), { ms: 5000, count: 0 });
  assert.deepEqual(stats(timer), { ms: 0, count: 1 });
  timer.setSeconds(5, midnight + 1000);
  timer.tick(midnight + 10000);
  assert.deepEqual(stats(timer), { ms: 10000, count: 1 });
  timer.reset(midnight + 11000);
  timer.toggle(midnight + 12000);
  timer.toggle(midnight + 13000);
  assert.ok(timer.setSeconds(0, midnight + 15000));
  assert.deepEqual(stats(timer), { ms: 12000, count: 2 });
  assert.equal(timer.nextMode(4), 'longBreak');
  assert.equal(timer.nextMode(0), 'shortBreak');
});

test('diary insertion preserves CRLF, YAML, fenced examples, manual notes and Markdown tasks', () => {
  const timer = started(midnight, 10);
  timer.tick(midnight + 10000);
  const row = timer.log.pending[0];
  const before = ['---', 'title: text', '---', '## 今日待办', '- [ ] 保持原样', '', '~~~md',
    '### 专注记录', '### 复盘', '~~~', '', '%%', '### 复盘', '%%', '', '### 复盘', '我的笔记', ''].join('\r\n');
  const refs: FocusRefs = {};
  const after = writeFocus(before, row, true, refs);
  assert.equal(after.replace(/\r\n/g, '').includes('\n'), false);
  assert.ok(after.startsWith(before + '\r\n### 专注记录\r\n\r\n- 00:00'));
  assert.deepEqual(parseTasks(after), parseTasks(before));
  assert.deepEqual(readFocus(after, today, refs), [row]);
  assert.equal(writeFocus(after, row, true, refs), after);
  const userText = after.replace('### 专注记录\r\n\r\n-', '### 专注记录\r\n\r\n我的补充\r\n-');
  timer.reset(midnight + 12000);
  const updated = writeFocus(userText, timer.log.pending[0], true, refs);
  assert.equal(updated.split('%%专注#01%%').length, 2);
  assert.ok(updated.includes('我的补充'));
  assert.equal(readFocus(updated, today)[0].overtime, 2000);
  assert.equal(writeFocus(updated, row, true, refs), updated);
  assert.deepEqual(totals(timer.log.rows(today, readFocus(updated, today, refs))), { ms: 12000, count: 1 });
});

test('focus entries keep one gap after template headings and none between sessions', () => {
  const timer = started(midnight, 10);
  timer.reset(midnight + 5000);
  timer.toggle(midnight + 6000);
  timer.reset(midnight + 17000);
  const [first, second] = timer.log.pending;
  for (const title of ['## 专注记录', '### Focus sessions']) {
    const zh = title.includes('专注');
    for (const suffix of ['', '\r\n', '\r\n\r\n## Next']) {
      const newline = suffix ? '\r\n' : '\n';
      const refs: FocusRefs = {};
      const one = writeFocus(title + suffix, first, zh, refs);
      assert.ok(one.startsWith(title + newline + newline + '- '));
      const two = writeFocus(one, second, zh, refs);
      assert.match(two, /#01%%\r?\n- .*#02%%/);
      assert.equal(writeFocus(one.replace(newline + newline, newline), second, zh, refs), two);
      assert.equal(writeFocus(two, second, zh, refs), two);
      assert.deepEqual(readFocus(two, today, refs).map(row => ({ continued: false, ...row })), [first, second]);
      if (suffix.includes('## Next')) assert.ok(two.endsWith('\r\n\r\n## Next'));
    }
  }
});

test('multiple rounds use one section and preserve user notes around it', () => {
  const timer = started(midnight, 10);
  timer.reset(midnight + 5000);
  timer.log.task = undefined;
  timer.toggle(midnight + 6000);
  timer.reset(midnight + 17000);
  const text = timer.log.pending.reduce((source, row) => writeFocus(source, row, true), '## Agenda\n\n### 复盘\n');
  assert.equal(text.split('### 专注记录').length, 2);
  assert.ok(text.includes('未关联任务'));
  assert.deepEqual(totals(readFocus(text, today)), { ms: 16000, count: 1 });
  assert.throws(() => writeFocus('~~~text\n', timer.log.pending[0], false));
  assert.deepEqual(readFocus('- broken %%ec-focus:aaaa%%', today), []);
});

test('restoring default lengths updates the idle preview without changing mode, association or records', () => {
  const timer = started(midnight, 10);
  timer.reset(midnight + 12500);
  const before = JSON.stringify(timer.log);
  const original = stats(timer);
  for (const [mode, seconds] of [['shortBreak', 300], ['longBreak', 900], ['focusTime', 1500]] as const) {
    timer.switchMode(mode, midnight + 15000);
    timer.setSeconds(53);
    timer.restoreDurations();
    assert.deepEqual(timer.durations, { focusTime: 1500, shortBreak: 300, longBreak: 900 });
    assert.equal(timer.mode, mode);
    assert.equal(timer.remainingMs, seconds * 1000);
    assert.equal(timer.totalMs, timer.remainingMs);
    assert.equal(JSON.stringify(timer.log), before);
    assert.deepEqual(stats(timer), original);
  }
});

test('default lengths take effect after a running, paused or overtime session without ending it', () => {
  for (const state of ['running', 'paused', 'overtime']) {
    const timer = started(midnight, 20);
    const elapsed = state === 'overtime' ? 24000 : 10000;
    if (state === 'paused') timer.toggle(midnight + elapsed);
    else timer.tick(midnight + elapsed);
    const { durations, ...session } = JSON.parse(JSON.stringify(timer));
    assert.equal(durations.focusTime, 20);
    timer.restoreDurations();
    const restored = new Timer(JSON.parse(JSON.stringify(timer)));
    assert.deepEqual(JSON.parse(JSON.stringify(restored)), {
      ...session, durations: { focusTime: 1500, shortBreak: 300, longBreak: 900 },
    });
    assert.deepEqual(stats(restored), { ms: elapsed, count: state === 'overtime' ? 1 : 0 });
    restored.reset(midnight + elapsed);
    assert.equal(restored.remainingMs, 1500000);
    assert.deepEqual(stats(restored), stats(timer));
  }
});

const example = '- 10:39:22–10:39:25 · 未关联任务 [时长:: 3.36 秒] [超时:: 2.36 秒] [状态:: 已完成] %%专注#01%%';

test('note preview is time-first, rounds only for display and keeps linked names separate', () => {
  const raw = [
    '### 专注记录', '',
    '- 14:50:43–14:50:44 · 未关联任务 [时长:: 1.584 秒] [超时:: 0 秒] [状态:: 提前结束] %%专注#01%%',
    '- 14:51:11–15:16:17 · 任务 A  B [时长:: 25 分钟 6.094 秒] [超时:: 6.094 秒] [状态:: 已完成] %%专注#02%%',
    '- 15:24:37–15:57:47 · No task [Duration:: 33m 9.804s] [Overtime:: 8m 9.804s] [Status:: Completed] %%Focus#03%%',
    '- 23:55:00–24:00:00 · 未关联任务 [时长:: 5 分] [超时:: 0 秒] [状态:: 跨天继续] %%专注#04%%',
  ].join('\r\n');
  const expected = [
    { range: '14:50:43–14:50:44', detail: '1.6 秒 · 提前结束', task: undefined },
    { range: '14:51–15:16', detail: '25 分 06 秒 · 超时 6 秒', task: '任务 A  B' },
    { range: '15:24–15:57', detail: '33 分 10 秒 · 超时 8 分 10 秒', task: undefined },
    { range: '23:55–24:00', detail: '5 分 · 跨天继续', task: undefined },
  ];
  for (const edited of [raw, raw.replaceAll(' ', ''), raw.replaceAll(' ', '\t\u00a0\u3000\u200b'),
    raw.split('\r\n').map(s => [...s].join(' \u200b')).join('\r\n')]) {
    const preview = focusNoteLines(edited, true);
    assert.deepEqual([...preview.keys()], [2, 3, 4, 5]);
    assert.deepEqual([...preview.values()], expected.map((row, i) =>
      i === 1 ? { ...row, task: preview.get(3)?.task } : row));
    assert.equal(preview.get(3)?.task?.replace(/[\s\u200b]/gu, ''), '任务AB');
    const { rows, issues } = focusData(edited, today);
    assert.deepEqual(issues, []);
    assert.deepEqual(totals(rows), { ms: 3797482, count: 2 });
    assert.deepEqual(rows.map(r => r.overtime), [0, 6094, 489804, 0]);
  }
  assert.equal(focusNoteLines(raw, true).get(3)?.task, '任务 A  B');
  assert.equal(focusNoteLines(raw, false).get(4)?.detail, '33m 10s · Overtime 8m 10s');
});

test('whitespace edits cannot double-count a pending snapshot or hide a field after a backslash', () => {
  for (const zh of [true, false]) {
    const timer = started(midnight + 74, 60);
    timer.log.task!.title = 'Release plan ［卡片：：A］ [时长:: 8 秒] \\';
    timer.reset(midnight + 60074);
    const row = timer.log.pending[0];
    const raw = writeFocus('', row, zh).split('\n')[2];
    const variants = [raw.replaceAll(' ', ''), raw.replaceAll(' ', '\t 　')];
    for (let i = 0; i <= raw.length; i++) {
      variants.push(raw.slice(0, i) + ' ' + raw.slice(i));
      if (raw[i] === ' ') variants.push(raw.slice(0, i) + raw.slice(i + 1));
    }
    for (const edited of variants) {
      const saved = readFocus(edited, today);
      assert.equal(saved.length, 1, edited);
      assert.equal(focusNoteLines(edited, zh).size, 1);
      assert.deepEqual(totals(timer.log.rows(today, saved)), { count: 1, ms: 60000 });
      assert.equal(readFocus(writeFocus(edited, row, zh), today).length, 1, edited);
    }
  }
});

test('note decoration leaves examples, comments, duplicates and invalid entries as source', () => {
  const raw = ['---', example, '---', '~~~', example, '~~~', '%%', example, '%%',
    example.replace('已完成', 'missing'), example, example.replaceAll(' ', '')].join('\n');
  assert.deepEqual([...focusNoteLines(raw, true).keys()], [10]);
  assert.deepEqual(focusData(raw, today).issues, [10, 12]);
});

test('inline values are authoritative, independent of local references and field order', () => {
  const timer = started(midnight + 74, 60);
  timer.reset(midnight + 60074);
  const refs: FocusRefs = {};
  const saved = writeFocus('', timer.log.pending[0], true, refs);
  const edited = saved.replace('[时长:: 1 分钟] [超时:: 0 秒] [状态:: 已完成]', '[状态:: 提前结束][时长:: 55.025秒][超时:: 0秒]');
  assert.notEqual(saved, edited);
  assert.deepEqual(totals(readFocus(edited, today, refs)), { count: 0, ms: 55025 });
  assert.deepEqual(totals(readFocus(edited, today)), { count: 0, ms: 55025 });
  assert.deepEqual(totals(timer.log.rows(today, readFocus(saved, today, refs))), { count: 1, ms: 60000 });
  assert.deepEqual(totals(timer.log.rows(today, readFocus(saved, today))), { count: 1, ms: 60000 });
  assert.equal(readFocus(edited, today)[0].task?.title, timer.log.pending[0].task?.title);
});

test('spacing, full-width punctuation, alternate separators and duration units preserve totals', () => {
  for (const line of [example, example.replaceAll(' ', ''), example.split('').join('\t　'),
    example.replace(/[!-~]/g, c => String.fromCharCode(c.charCodeAt(0) + 0xfee0)),
    example.replace('–', ' 至 ').replaceAll('::', ' ：　: ').replace('·', '•')]) {
    const { rows, issues } = focusData(line, today);
    assert.deepEqual(issues, [], line);
    assert.deepEqual(totals(rows), { count: 1, ms: 3360 }, line);
    assert.equal(rows[0].overtime, 2360);
    assert.equal(rows[0].task, undefined);
  }
  for (const unit of ['25 分钟', '25分钟', '25 分', '1500秒', '25min']) {
    assert.equal(readFocus(example.replace('3.36 秒', unit), today)[0].ms, 1500000);
  }
  assert.equal(readFocus(example.replace('3.36 秒', '1 小时 5 分 2.001 秒'), today)[0].ms, 3902001);
});

test('duplicates and invalid fields are marked for review without counting unrelated or broken lines', () => {
  const invalid = [
    example.replace('[时长:: 3.36 秒]', ''), example.replace('[超时', '[时长'),
    example.replace('3.36', '2.35'), example.replace('3.36', '-3.36'),
    example.replace('已完成', '提前结束'), example.replace('已完成', '跨天超时'),
    example.replace('已完成', '未知'), example.replace('10:39:25', '10:38:25'),
    example.replace('%%专注#01%%', ''), example.replace('%%专注#01%%', '%%专注#03%'),
    example.replace('3.36 秒', '3.3601秒'), example.replace('3.36 秒', '26 小时'),
  ];
  const duplicate = example.replace('#01', '#1').replace('3.36', '4');
  const text = [example, duplicate, ...invalid, example.replace('#01', '#02')].join('\n');
  const { rows, issues } = focusData(text, today);
  assert.deepEqual(totals(rows), { count: 2, ms: 6720 });
  assert.deepEqual(issues, Array.from({ length: invalid.length + 1 }, (_, i) => i + 2));
  const ignored = ['---', example, '---', '~~~', example, '~~~', '%%', example, '%%', '手写笔记 [时长:: 8 分]'];
  assert.deepEqual(focusData(ignored.join('\n'), today), { rows: [], issues: [] });
});

test('migration preserves legacy precision, linked tasks, surrounding text and existing inline rows', () => {
  const timer = started(midnight + 74, 1);
  timer.log.task = undefined;
  timer.reset(midnight + 3434);
  const row = timer.log.pending[0];
  const legacy = (item: object) => '- old %%ec-focus:' + Buffer.from(JSON.stringify(item)).toString('base64') + '%%';
  const old = legacy(row);
  assert.deepEqual(readFocus(old, yesterday), []);
  for (const spaced of [old.replaceAll(' ', ''), [...old].join('\t ')]) {
    assert.deepEqual(readFocus(spaced, today), readFocus(old, today));
    assert.equal(focusNoteLines(spaced, true).get(0)?.range, '00:00:00–00:00:03');
  }
  const prefix = '手写内容\r\n### 专注记录\r\n';
  const suffix = '\r\n\r\n## 复盘\n没有改动';
  const refs: FocusRefs = {};
  const single = convertLegacyFocus(prefix + old + suffix, today, true, refs);
  assert.equal(single, prefix + example.replace('10:39:22–10:39:25', '00:00:00–00:00:03') + suffix);
  assert.equal(convertLegacyFocus(single, today, true, refs), single);
  assert.deepEqual(totals(readFocus(single, today)), { count: 1, ms: 3360 });
  assert.equal(readFocus(single, today)[0].overtime, 2360);
  assert.equal(readFocus(single, today, refs)[0].start, row.start);
  const linked = started(midnight + 4000, 10);
  linked.reset(midnight + 4555);
  const other = linked.log.pending[0];
  const multiple = convertLegacyFocus(single + '\n' + legacy(other), today, true, refs);
  assert.ok(multiple.includes('%%专注#02%%'));
  assert.deepEqual(readFocus(multiple, today, refs)[1].task, other.task);
  assert.deepEqual(totals(readFocus(multiple, today)), { count: 1, ms: 3915 });
  assert.throws(() => convertLegacyFocus(legacy({ ...row, start: midnight - 10 }), today, true, {}));
});

test('cross-day parts, overtime updates and second-precision collisions round-trip independently', () => {
  const timer = started(midnight - 120000, 60);
  timer.tick(midnight + 1);
  timer.reset(midnight + 1501);
  for (const zh of [true, false]) {
    for (const row of timer.log.pending) {
      const saved = writeFocus('', row, zh);
      const parsed = readFocus(saved, row.day);
      assert.deepEqual(totals(parsed), totals([row]));
      assert.equal(parsed[0].overtime, row.overtime);
      assert.equal(writeFocus(saved, row, zh), saved);
    }
  }
  const refs: FocusRefs = {};
  const first = started(midnight + 12);
  first.reset(midnight + 500);
  const second = started(midnight + 550);
  second.reset(midnight + 858);
  const text = writeFocus(writeFocus('', first.log.pending[0], true, refs), second.log.pending[0], true, refs);
  assert.deepEqual(totals(readFocus(text, today, refs)), { count: 0, ms: 796 });
  assert.deepEqual(totals(readFocus(text, today)), { count: 0, ms: 796 });
});
