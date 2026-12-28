import assert from 'node:assert/strict';
import test from 'node:test';
import { TimelineMotion } from '../src/timeline-motion.ts';

function fixture() {
  const motion = new TimelineMotion();
  const timeline = { currentTime: 500 };
  let reduced = false, reads = 0;
  const root = {
    animate() {}, ownerDocument: { timeline }, win: { matchMedia: () => ({ matches: reduced }) },
    getBoundingClientRect: () => ({ top: 0, bottom: 400 }),
  } as unknown as HTMLElement;
  const animations: {
    frames: Keyframe[]; effect: { target: HTMLElement }; startTime?: number; cancelled: boolean;
    onfinish?: () => void;
  }[] = [];
  function paint(range: string, rows: Record<string, number>, continuous = true) {
    const finish = motion.capture(root, range, continuous);
    const nodes = new Map<string, HTMLElement>();
    for (const [key, top] of Object.entries(rows)) {
      const node = {
        getBoundingClientRect() { reads++; return { top, bottom: top + 41, height: 41 }; },
        classList: { add() {}, remove() {}, contains: () => false },
        animate(frames: Keyframe[]) {
          const animation = { frames, effect: { target: node }, cancelled: false, cancel() { this.cancelled = true; } };
          animations.push(animation);
          return animation;
        },
      } as unknown as HTMLElement;
      motion.track(key, node);
      nodes.set(key, node);
    }
    finish?.();
    return nodes;
  }
  return { paint, animations, timeline, reads: () => reads, reduce: () => { reduced = true; } };
}

test('horizontal frames keep one vertical animation running as earlier tasks leave the timeline', () => {
  const { paint, animations, timeline, reads } = fixture();
  paint('1/14', { a: 10, b: 51, c: 92 }, false);
  paint('2/15', { b: 10, c: 51 });
  assert.equal(animations.length, 2);
  assert.equal(animations[0].startTime, 500);
  assert.deepEqual(animations[0].frames, [{ translate: '0 41px' }, { translate: '0 0' }]);
  const count = reads();
  for (let i = 0; i < 5; i++) {
    timeline.currentTime += 16;
    const nodes = paint('2/15', { b: 10, c: 51 });
    assert.equal(animations[0].effect.target, nodes.get('b'));
  }
  assert.equal(reads(), count);
  paint('2/16', { b: 10, c: 51, d: 92, distant: 500 });
  assert.equal(animations[0].startTime, 500);
  assert.equal(animations.length, 3);
  assert.equal(animations[2].frames[0].opacity, 0);
});

test('reversing a pan starts at the current onscreen position, even mid-animation', () => {
  const { paint, animations } = fixture();
  paint('1/14', { a: 10, b: 51 }, false);
  const nodes = paint('2/15', { b: 10 });
  Object.assign(nodes.get('b')!, { getBoundingClientRect: () => ({ top: 29, bottom: 70, height: 41 }) });
  paint('1/14', { a: 10, b: 51 });
  assert.equal(animations[0].cancelled, true);
  assert.equal(animations.at(-1)?.frames[0].translate, '0 -22px');
});

test('reduced motion and full refreshes cancel any active pan animations', () => {
  for (const reduced of [false, true]) {
    const { paint, animations, reduce } = fixture();
    paint('1/14', { b: 51 }, false);
    paint('2/15', { b: 10 });
    if (reduced) reduce();
    paint('1/14', { b: 51 }, reduced);
    assert.equal(animations[0].cancelled, true);
    assert.equal(animations.length, 1);
  }
});
