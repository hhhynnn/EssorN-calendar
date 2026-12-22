import assert from 'node:assert/strict';
import test from 'node:test';
import { clickDate, dragDates } from '../src/date-selection.ts';

const original = { first: '2026-12-22', last: '2026-12-26' };

test('dragging either edge uses the opposite endpoint even after crossing it', () => {
  assert.deepEqual(dragDates(original, original.first, '2026-12-19'), { ...original, first: '2026-12-19' });
  assert.deepEqual(dragDates(original, original.last, '2026-12-24'), { ...original, last: '2026-12-24' });
  assert.deepEqual(dragDates(original, original.first, '2026-12-28'), { first: original.last, last: '2026-12-28' });
  const single = dragDates(original, original.last, original.first);
  assert.deepEqual(single, { first: original.first, last: original.first });
  assert.deepEqual(dragDates(single, single.first, original.last), original);
});

test('the interior shifts the full selection by calendar days and can move back unchanged', () => {
  const shifted = dragDates(original, '2026-12-23', '2026-12-31');
  assert.deepEqual(shifted, { first: '2026-12-30', last: '2027-01-03' });
  assert.deepEqual(dragDates(shifted, '2027-01-01', '2026-12-24'), original);
  assert.deepEqual(dragDates(original, '2026-12-25', '2026-12-25'), original);
  assert.deepEqual(dragDates(original, '2026-12-24', '2028-02-29'), { first: '2028-02-27', last: '2028-03-02' });
});

test('dragging outside the selection starts a new range in either direction', () => {
  assert.deepEqual(dragDates(undefined, original.last, original.first), original);
  assert.deepEqual(dragDates(original, '2026-12-27', '2026-12-21'), { first: '2026-12-21', last: '2026-12-27' });
  assert.deepEqual(dragDates(original, '2026-12-30', '2027-01-03'), { first: '2026-12-30', last: '2027-01-03' });
});

test('clicking moves a single day or adjusts the nearer edge of a range', () => {
  const day = clickDate(undefined, original.first);
  assert.deepEqual(clickDate(day, original.last), { first: original.last, last: original.last });
  assert.deepEqual(clickDate(original, '2026-12-23'), { ...original, first: '2026-12-23' });
  assert.deepEqual(clickDate(original, '2027-01-02'), { ...original, last: '2027-01-02' });
  assert.deepEqual(clickDate(original, '2026-12-24'), { ...original, last: '2026-12-24' });
});
