import assert from 'node:assert/strict';
import test from 'node:test';
import { chineseMonthRange, drawDayBadge, drawLunarDate, monthDate } from '../src/month-date.ts';

test('week titles name each visible month and repeat the year only across New Year', () => {
  assert.equal(chineseMonthRange('2026-12-18', '2026-12-23'), '2026年12月');
  assert.equal(chineseMonthRange('2026-01-05', '2026-01-05'), '2026年1月');
  assert.equal(chineseMonthRange('2026-01-30', '2026-02-04'), '2026年1月 – 2月');
  assert.equal(chineseMonthRange('2025-12-30', '2026-01-04'), '2025年12月 – 2026年1月');
});

test('C2 shows the lunar month on its first day, including leap months', () => {
  assert.equal(monthDate('2025-07-25').label, '闰六月');
  assert.equal(monthDate('2025-12-20').label, '十一月');
  assert.equal(monthDate('2025-12-22').label, '初三');
});

test('solar terms follow the year and holidays override the lunar day', () => {
  assert.equal(monthDate('2025-12-21').label, '冬至');
  assert.equal(monthDate('2026-12-22').label, '冬至');
  assert.equal(monthDate('2026-12-21').special, false);
  assert.equal(monthDate('2026-12-24').label, '平安夜');
  assert.equal(monthDate('2026-02-16').label, '除夕');
  assert.equal(monthDate('2026-02-17').label, '春节');
  assert.match(monthDate('2020-10-01').detail, /中秋节.*国庆节/);
});

test('badges mark scheduled days off and make-up days, not ordinary weekends', () => {
  assert.equal(monthDate('2025-12-20').badge, '');
  assert.equal(monthDate('2026-01-01').label, '元旦');
  for (const day of ['01', '02', '03']) assert.equal(monthDate('2026-01-' + day).badge, '休');
  assert.equal(monthDate('2026-01-04').badge, '班');
  assert.equal(monthDate('2026-01-04').label, '十六');
  assert.equal(monthDate('2026-01-05').badge, '');
  assert.equal(monthDate('2026-02-14').badge, '班');
  assert.equal(monthDate('2026-02-14').label, '情人节');
});

test('timeline dates share calendar badges and hover details without a visible lunar label', () => {
  for (const [date, expected, mark] of [
    ['2025-12-28', '', ''], ['2026-01-01', 'is-rest', '休'], ['2026-01-04', 'is-work', '班'],
  ]) {
    const classes = new Set(['is-today']);
    const header = { addClass(cls: string) { classes.add(cls); } } as HTMLElement;
    const children: string[] = [];
    const anchor = { createSpan({ cls, text }: { cls: string; text: string }) {
      children.push(cls + ':' + text);
      return { toggleClass() {} };
    } } as unknown as HTMLElement;
    const info = drawDayBadge(date, header, anchor);
    assert.deepEqual([...classes], expected ? ['is-today', expected] : ['is-today']);
    const badges = mark ? ['em-badge:' + mark] : [];
    assert.deepEqual(children, badges);
    children.length = 0;
    assert.equal(drawLunarDate(date, header, anchor, anchor), info.detail);
    assert.deepEqual(children, [...badges, 'em-lunar:' + info.label]);
  }
});
