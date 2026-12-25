import assert from 'node:assert/strict';
import test from 'node:test';
import { arrangementPool, ArrangementHistory, excludesChild, extendAllDay, parentDates, restoreSchedule, scheduleEdit, taskDates, writeSchedule } from '../src/arrange-tasks.ts';
import { moveAllDayTask, parseTasks } from '../src/markdown.ts';
import { dropRange } from '../src/layout.ts';
import { layoutWeek } from '../src/month-layout.ts';
import { indexTasks } from '../src/parallel-layout.ts';
import { plusDays } from '../src/time.ts';
import { dateSpan, timedSchedule } from '../src/todos.ts';

const now = {date:'2026-12-22',minute:540};
const first = '2026-12-21', last = '2026-12-24';
const week = Array.from({length:7}, (_,day) => plusDays(first,day));
const note = [
  '# Journal',
  '- [ ] Release 🛫 2026-12-21 📅 2026-12-24 %%ecn-tree%% ^launch',
  '    - [ ] Finish docs #Work  ',
  '      Do not lose this',
  '    - [ ] Check 📅 2026-12-22',
  '    - [x] Pack',
  '- [ ] Another %%ecn-tree%%',
  '    - [ ] QC',
  '- [ ] Independent',
  '- [x] Done',
  '- [-] Cancelled',
  '- [ ] Two days 🛫 2026-12-23 📅 2026-12-24',
  '- [ ] Timed 🛫 2026-12-23 09:00 📅 2026-12-23 09:30',
  '- [ ] Date only 📅 2026-12-23',
].join('\r\n');
const entries = (text: string) => parseTasks(text).map(task => ({task,path:'Daily/2026-12-20.md'}));
const schedule = (text: string,index: number,start: string,end = start) =>
  writeSchedule(text,entries(text)[index],scheduleEdit(dateSpan(start,end)),now,true);

test('queue counts leaves once, keeps both kinds of parent, excludes spans and cancelled items', () => {
  const pool = arrangementPool(entries(note), () => true);
  assert.deepEqual(pool.families.map(g => [g.parent.task.title,g.items.length]), [['Release',1],['Another',1]]);
  assert.deepEqual(pool.loose.map(e => e.task.title),['Independent']);
  assert.deepEqual(pool.dated.map(e => e.task.title),['Check','Date only']);
  assert.equal(pool.count,3);
  const filtered = arrangementPool(entries(note),e => e.task.raw.includes('#Work'));
  assert.equal(filtered.families.length,1);
  assert.equal(filtered.count,1);
});

test('week drop adds a missing prefix, extends parent, and replays only the affected lines', () => {
  const dates = timedSchedule('2026-12-25',{start:1410,end:1440});
  const [parent,child] = entries(note);
  const {updated,change} = writeSchedule(note,child,scheduleEdit(dates),now,true,'🎯');
  assert.deepEqual(parentDates(parent.task,dates),{first,last:'2026-12-25'});
  assert.equal(change.path,'Daily/2026-12-20.md');
  assert.equal(entries(updated)[0].task.end?.date,'2026-12-25');
  assert.equal(entries(updated)[1].task.title,'🎯 Finish docs #Work');
  assert.match(updated,/🎯 Release/);
  assert.match(updated,/    - \[ \] Check 📅/);
  assert.ok(updated.includes('      Do not lose this\r\n'));
  const edited = updated.replace('Independent','Handwritten');
  assert.equal(restoreSchedule(edited,change,false),note.replace('Independent','Handwritten'));
  assert.equal(restoreSchedule(note,change,true),updated);
  assert.equal(restoreSchedule('New line\n'+updated,change,false),'New line\n'+note);
  assert.throws(() => restoreSchedule(updated.replace('Check','Changed'),change,false));
  assert.throws(() => restoreSchedule(updated.replace('Pack','Pack\r\n    - [ ] More'),change,false));
  assert.throws(() => restoreSchedule(updated.replace('Finish docs','New title'),change,false));
});

test('week band drops extend just one edge, leaving all existing child blocks in place', () => {
  const drop = (source: string, date: string) =>
    writeSchedule(source, entries(source)[0], extendAllDay(date), now, false);
  const earlier = drop(note, '2026-12-18');
  assert.equal(earlier.updated, note.replace(first,'2026-12-18'));
  assert.equal(restoreSchedule(earlier.updated,earlier.change,false),note);
  const later = drop(earlier.updated, '2027-01-02');
  assert.equal(later.updated, earlier.updated.replace(last,'2027-01-02'));
  assert.equal(drop(later.updated,first).updated, later.updated);
  assert.equal(restoreSchedule(later.updated,later.change,false),earlier.updated);
  const single = '- [ ] Project 📅 2026-12-24 ^ref';
  assert.equal(drop(single,first).updated,'- [ ] Project 🛫 2026-12-21 📅 2026-12-24 ^ref');
  assert.equal(drop(single,'2026-12-28').updated,'- [ ] Project 🛫 2026-12-24 📅 2026-12-28 ^ref');
  const midnight = '- [ ] Trip 🛫 2026-12-21 15:00 📅 2026-12-24 00:00';
  assert.equal(drop(midnight,last).updated, midnight.replace(last,'2026-12-25'));
});

test('first allocation supplies the missing parent dates and subsequent moves only widen them', () => {
  const a = schedule(note,5,first,last);
  const planned = entries(a.updated);
  assert.deepEqual(taskDates(planned[4].task),{first,last});
  const hours = {start:480,end:1320};
  assert.deepEqual(dropRange(planned[4], '2026-12-19', 540, hours), {start:540,end:570});
  assert.deepEqual(dropRange(planned[5], '2026-12-19', 540, hours), {start:540,end:570});
  const b = schedule(a.updated,5,'2026-12-19');
  assert.deepEqual(taskDates(entries(b.updated)[4].task),{first:'2026-12-19',last});
  const c = schedule(b.updated,5,'2026-12-22');
  assert.deepEqual(taskDates(entries(c.updated)[4].task),{first:'2026-12-19',last});
  assert.equal(restoreSchedule(b.updated,b.change,false),a.updated);
  assert.equal(restoreSchedule(a.updated,a.change,false),note);
});

test('resizing the parent must retain scheduled children, including the end of a late shift', () => {
  const text = [
    '- [ ] Test %%ecn-tree%%',
    '    - [-] Cancelled 📅 2026-12-19',
    '    - [ ] QA 🛫 2026-12-21 23:30 📅 2026-12-22 00:00',
    '    - [x] Send 📅 2026-12-24',
  ].join('\n');
  const [parent] = entries(text);
  assert.equal(excludesChild(parent.task, first, last), false);
  assert.equal(excludesChild(parent.task, plusDays(first, 1), last), true);
  assert.equal(excludesChild(parent.task, first, plusDays(last, -1)), true);
  assert.equal(excludesChild(entries(text.split('\n').slice(0, 3).join('\n'))[0].task, first, first), false);
});

test('nested checklists use existing promotion rules, including undo of indentation and siblings', () => {
  const text = ['- [ ] Main %%ecn-tree%%','    - [ ] Checklist %%ecn-tree%%',
    '        - [ ] Child','    - [ ] Sibling','- [ ] Other'].join('\r\n');
  const {updated,change} = writeSchedule(text,entries(text)[2],scheduleEdit(dateSpan(first,last)),now,true,'🎯');
  assert.deepEqual(entries(updated).map(e=>e.task.title),['Main','Sibling','🎯 Checklist','🎯 Child','Other']);
  assert.equal(restoreSchedule(updated,change,false),text);
  assert.equal(restoreSchedule(text,change,true),updated);
});

test('placement priority survives moves and replay, and latest wins a dense month cell', () => {
  const history = new ArrangementHistory();
  const a = schedule(note,1,week[2]);
  history.record(a.change);
  const b = schedule(a.updated,6,week[2]);
  history.record(b.change);
  const es = entries(b.updated);
  const index = indexTasks(es);
  const visible = (capacity: number) => layoutWeek(index,week,'all',capacity,history.rank);
  assert.equal(visible(1).bars[0].span.entry.task.title,'Independent');
  assert.ok(visible(1).cells[2].extra > 0);
  assert.equal(visible(4).bars[1].span.entry.task.title,'Finish docs #Work');
  const preview = layoutWeek(index,week,'all',5,history.rank,week[2]);
  assert.equal(preview.bars[0].lane,1);
  const move = writeSchedule(b.updated,es[6],(task,day)=>moveAllDayTask(task,1,day),now,false);
  history.record(move.change);
  assert.equal(history.undo,move.change);
  assert.equal(restoreSchedule(move.updated,move.change,false),b.updated);
  history.step(false);
  history.step(false);
  assert.equal(history.rank(es[6]),0);
  assert.ok(history.rank(es[1])>0);
  history.step(true);
  assert.ok(history.rank(es[6])>history.rank(es[1]));
  history.record(schedule(b.updated,5,last).change);
  assert.equal(history.redo,undefined);
  history.clearPins();
  assert.equal(history.rank(es[6]),0);
});
