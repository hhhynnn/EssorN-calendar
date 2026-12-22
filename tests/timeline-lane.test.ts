import assert from 'node:assert/strict';
import test from 'node:test';
import { TimelineLane } from '../src/timeline-lane.ts';

function example(count: number, reduced = false) {
  let now = 0, nextId = 0;
  const frames = new Map<number, FrameRequestCallback>();
  const win = {
    performance: { now: () => now },
    matchMedia: () => ({ matches: reduced }),
    requestAnimationFrame(callback: FrameRequestCallback) { frames.set(++nextId, callback); return nextId; },
    cancelAnimationFrame(id: number) { frames.delete(id); },
  };
  function advance(ms: number) {
    now += ms;
    const pending = [...frames.values()];
    frames.clear();
    for (const callback of pending) callback(now);
  }
  const arrow = { style: { transform: '' } };
  const attributes = new Map<string, string>();
  const side = { querySelector: () => arrow, setAttribute: attributes.set.bind(attributes) };
  const lines: HTMLElement[] = [];
  const track = { win, style: { height: '' }, inert: false, empty: () => { lines.length = 0; } };
  const lane = new TimelineLane(side as unknown as HTMLElement, track as unknown as HTMLElement, true, () => {
    for (let i = 0; i < count; i++) lines.push({ style: {} } as HTMLElement);
    return lines;
  });
  const opacity = () => lines.map(line => Number(line.style.opacity || 1));
  return { lane, advance, frames, arrow, attributes, track, lines, opacity };
}

test('labels open top to bottom in 300 ms and close bottom to top in 240 ms', () => {
  const { lane, advance, frames, arrow, attributes, track, lines, opacity } = example(3);
  assert.equal(track.style.height, '50px');
  assert.equal(lines.length, 0);
  lane.setFolded(false);
  assert.equal(attributes.get('aria-expanded'), 'true');
  advance(150);
  const [first, middle, last] = opacity();
  assert.ok(first > middle && middle > last && last > 0);
  assert.equal(arrow.style.transform, 'rotate(45deg)');
  assert.ok(parseFloat(track.style.height) > 50 && parseFloat(track.style.height) < 122);
  advance(150);
  assert.equal(track.style.height, '122px');
  assert.equal(track.inert, false);
  assert.equal(frames.size, 0);
  lane.setFolded(true);
  assert.equal(track.inert, true);
  assert.equal(attributes.get('aria-expanded'), 'false');
  advance(60);
  assert.equal(opacity()[0], 1);
  assert.ok(opacity()[2] < opacity()[1]);
  advance(180);
  assert.equal(track.style.height, '50px');
  assert.equal(arrow.style.transform, 'rotate(0deg)');
  assert.equal(lines.length, 0);
  assert.equal(frames.size, 0);
});

test('reversing mid-fold keeps the same rows, height and opacity and cancels the previous frame', () => {
  const { lane, advance, frames, track, lines, opacity } = example(18);
  lane.setFolded(false);
  advance(300);
  assert.ok(opacity().every(value => value === 1));
  const first = lines[0];
  lane.setFolded(true);
  advance(120);
  const before = [track.style.height, ...opacity()];
  lane.setFolded(false);
  assert.deepEqual([track.style.height, ...opacity()], before);
  assert.equal(frames.size, 1);
  advance(150);
  assert.equal(lines[0], first);
  assert.equal(lines.length, 18);
  assert.equal(track.inert, false);
  assert.equal(frames.size, 0);
});

test('single rows still move and fade, while reset and reduced motion settle immediately', () => {
  for (const reduced of [false, true]) {
    const { lane, advance, track, frames, lines, opacity } = example(1, reduced);
    lane.setFolded(false);
    advance(150);
    assert.equal(track.style.height, '50px');
    assert.deepEqual(opacity(), [reduced ? 1 : .5]);
    assert.equal(lines[0].style.transform, reduced ? '' : 'translateY(-5px)');
    assert.equal(frames.size, reduced ? 0 : 1);
    lane.finish();
    assert.equal(track.inert, false);
    lane.setFolded(true);
    lane.finish();
    assert.equal(frames.size, 0);
    assert.equal(lines.length, 0);
  }
});
