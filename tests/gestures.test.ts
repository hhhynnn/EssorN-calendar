import assert from 'node:assert/strict';
import test from 'node:test';
import { cardClickMode, cardCreationRange, creationRange, dragPlacement, extendSlot, groupDelta, pickGesture, resizeRange, slotAt } from '../src/gestures.ts';

const hours = { start: 510, end: 1320 };
const mouse = { metaKey: false, ctrlKey: false, altKey: false, pointerType: 'mouse' };
const block = { start: 825, end: 885 };

test('a group uses one quarter-hour offset at either edge of the visible hours', () => {
  const group = [{ start: 823, end: 885 }, { start: 885, end: 946 }];
  assert.equal(groupDelta(group, 850, 900, hours), 45);
  assert.equal(groupDelta(group, 850, 0, hours), -300);
  assert.equal(groupDelta(group, 850, 1600, hours), 360);
  assert.equal(groupDelta([{ start: 480, end: 946 }], 850, 700, hours), 0);
});

test('empty hover and short click use the same quarter-hour, including a partially occupied row', () => {
  const anchor = slotAt(883, hours);
  assert.deepEqual(anchor, { start: 870, end: 885 });
  assert.deepEqual(creationRange({ anchor, active: false }), anchor);
  assert.deepEqual(slotAt(1320, hours), { start: 1305, end: 1320 });
  assert.deepEqual(slotAt(511, { start: 512, end: 524 }), { start: 512, end: 524 });
});

test('card body accepts forward and reverse creation without moving the source task', () => {
  assert.equal(pickGesture(true, undefined, mouse), 'create');
  const anchor = cardCreationRange(852, hours);
  assert.equal(creationRange({ block, active: false, anchor }), undefined);
  assert.deepEqual(creationRange({ block, active: false, held: true, anchor }), { start: 840, end: 855 });
  const range = cardCreationRange(852, hours, undefined, 895);
  assert.deepEqual(range, { start: 855, end: 900 });
  assert.deepEqual(cardCreationRange(895, hours, undefined, 852), range);
  assert.deepEqual(cardCreationRange(899, hours, undefined, 903), { start: 885, end: 900 });
  assert.deepEqual(creationRange({ block, active: true, anchor, range }), range);
  assert.deepEqual(block, { start: 825, end: 885 });
});

test('card edge holds and drags preserve the exact task boundary and stay inside visible hours', () => {
  assert.deepEqual(cardCreationRange(562, hours, 560), { start: 560, end: 575 });
  assert.deepEqual(cardCreationRange(562, hours, 560, 605), { start: 560, end: 600 });
  assert.deepEqual(cardCreationRange(645, hours, 647, 616), { start: 615, end: 647 });
  assert.deepEqual(cardCreationRange(1318, hours, 1320), { start: 1305, end: 1320 });
  assert.deepEqual(resizeRange('start', 512, hours, { start: 513, end: 518 }), { start: 510, end: 518 });
  assert.deepEqual(resizeRange('end', 1317, hours, { start: 1310, end: 1314 }), { start: 1310, end: 1320 });
});

test('dragging from 18:50 or 18:55 keeps the 18:45–19:00 preview in either direction', () => {
  for (const from of [1130, 1135]) {
    const anchor = slotAt(from, hours);
    assert.deepEqual(anchor, { start: 1125, end: 1140 });
    assert.deepEqual(extendSlot(anchor, 1142, hours), anchor);
    assert.deepEqual(extendSlot(anchor, 1158, hours), { start: 1125, end: 1155 });
    assert.deepEqual(extendSlot(anchor, 1109, hours), { start: 1110, end: 1140 });
    assert.deepEqual(extendSlot(anchor, 1450, hours), { start: 1125, end: hours.end });
  }
});

test('classifies edges, plain input, touch, and move modifiers separately', () => {
  assert.equal(pickGesture(false, undefined, mouse), 'create');
  assert.equal(pickGesture(false, undefined, { ...mouse, altKey: true }), 'marquee');
  assert.equal(pickGesture(false, undefined, { ...mouse, ctrlKey: true }), undefined);
  assert.equal(pickGesture(false, undefined, { ...mouse, altKey: true, pointerType: 'touch' }), undefined);
  assert.equal(pickGesture(true, 'start', mouse), 'start');
  assert.equal(pickGesture(true, 'end', mouse), 'end');
  assert.equal(pickGesture(true, undefined, { ...mouse, pointerType: 'touch' }), 'touch');
  assert.equal(pickGesture(true, 'start', { ...mouse, altKey: true }), 'alt-move');
  assert.equal(pickGesture(true, 'start', { ...mouse, metaKey: true }), 'move');
  assert.equal(pickGesture(true, 'end', { ...mouse, ctrlKey: true }), 'move');
  assert.deepEqual(dragPlacement(block, block, 836, 887).placement, { start: 870, end: 930 });
  const evening = { start: 1130, end: 1160 };
  assert.deepEqual(dragPlacement(evening, evening, 1135, 1164).placement, { start: 1155, end: 1185 });
  assert.deepEqual(resizeRange('end', 819, hours, block), { start: 825, end: 840 });
  assert.deepEqual(resizeRange('start', 890, hours, block), { start: 870, end: 885 });
});

test('moving a continuation clips the preview at midnight and preserves its full scheduled interval', () => {
  assert.deepEqual(dragPlacement({ start: -30, end: 30 }, { start: 0, end: 30 }, 15, 1425), {
    preview: { start: 1410, end: 1440 }, placement: { start: 1380, end: 1440 },
  });
  assert.deepEqual(dragPlacement({ start: 1410, end: 1470 }, { start: 1410, end: 1440 }, 1412, 1430), {
    preview: { start: 1425, end: 1440 }, placement: { start: 1425, end: 1485 },
  });
});

test('Alt starts a separate click sequence only on platforms that use it to open tasks', () => {
  assert.equal(cardClickMode(mouse, false), 'plain');
  assert.equal(cardClickMode({ ...mouse, metaKey: true }, false), 'command');
  assert.equal(cardClickMode({ ...mouse, ctrlKey: true }, false), 'control');
  const altAndCommand = { ...mouse, altKey: true, metaKey: true };
  assert.equal(cardClickMode(altAndCommand, false), undefined);
  assert.equal(cardClickMode(altAndCommand, true), 'alt');
  assert.equal(pickGesture(true, undefined, altAndCommand), 'alt-move');
  assert.equal(cardClickMode({ ...mouse, shiftKey: true, altKey: true }, true), undefined);
});
