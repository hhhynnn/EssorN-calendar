import { scheduleId } from './arrange-tasks.ts';
import type { Entry } from './layout.ts';

const names = new WeakMap<HTMLElement,string>();
export function markMotion(node: HTMLElement, entry: Entry) {
  names.set(node,JSON.stringify([entry.path,entry.task.title]));
}

// Snapshot just the visible cards. The planner replaces whole rows on refresh,
// so CSS transitions on the old nodes cannot animate their new positions.
const selector = '[data-schedule-id], [data-ecn-hover-task], [data-flow-key]';
const easing = 'cubic-bezier(.2,.72,.24,1)';
const replayTargets = new WeakMap<Document, Set<string>>();
export function isReplayTarget(doc: Document, entry: Entry) {
  return replayTargets.get(doc)?.has(scheduleId(entry)) ?? false;
}

export function startReplayMotion(doc: Document, ids: string[]) {
  const targets = new Set(ids);
  replayTargets.set(doc, targets);
  return () => { if (replayTargets.get(doc) === targets) replayTargets.delete(doc); };
}
const noop = () => {};

export function motionEnabled(root: HTMLElement) {
  return !!root?.animate && !!root.win?.matchMedia && !root.win.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const pending = new WeakMap<HTMLElement, ReturnType<typeof measure>>();
export function beforeReflow(root: HTMLElement | null) {
  if (root && motionEnabled(root)) pending.set(root,measure(root));
}

function measure(root: HTMLElement) {
  const viewport = root.getBoundingClientRect();
  const seen = new Map<string, number>();
  const nodes = new Map<string, { node: HTMLElement; box: DOMRect; title?: string }>();
  const clips = new Map<Element,DOMRect>();
  for (const node of root.querySelectorAll<HTMLElement>(selector)) {
    const kind = node.dataset.flowKey ?? (node.classList.contains('et-name') ? 'name' : 'task');
    const key = kind + (node.dataset.scheduleId ?? node.dataset.ecnHoverTask ?? '');
    const seq = seen.get(key) ?? 0;
    seen.set(key, seq + 1);
    const box = node.getBoundingClientRect();
    if (!box.width || !box.height || box.right < viewport.left || box.left > viewport.right ||
        box.bottom < viewport.top || box.top > viewport.bottom) continue;
    const clip = node.closest('.ep-band .ep-clip,.ep-scroller,.et-pins-body,.ecn-all-day-rows,.ecn-scroll,.em-list');
    if (clip) {
      const bounds = clips.get(clip) ?? clip.getBoundingClientRect();
      clips.set(clip,bounds);
      if (box.bottom <= bounds.top || box.top >= bounds.bottom) continue;
    }
    const title = names.get(node);
    nodes.set(key + ':' + seq, {node,box,title:title && kind+title});
  }
  return nodes;
}

export function captureMotion(root: HTMLElement, skip = false) {
  if (skip || !motionEnabled(root)) return noop;
  const targets = replayTargets.get(root.doc);
  const options = { duration: targets ? 250 : 205, easing };
  const before = pending.get(root) ?? measure(root);
  pending.delete(root);
  return () => {
    const after = measure(root);
    // Inserting a line in a note changes every subsequent line number.
    // Match unique titles first so the wrong card cannot inherit a neighbour's position.
    const unique = (items: typeof after) => {
      const titles = new Map<string,string | null>();
      for (const [key,{title}] of items) if (title) titles.set(title,titles.has(title) ? null : key);
      return titles;
    };
    const previous = unique(before), current = unique(after);
    // A week column and its cards can resize together. Express the card's
    // horizontal motion in column coordinates to avoid moving it twice.
    const moving: HTMLElement[] = [];
    const lanes = new Map<Element, { from: number; to: number; scale: number }>();
    for (const [key, {node, box, title}] of after) {
      const match = (title && current.get(title) ? previous.get(title) : null) ?? key;
      const old = before.get(match);
      if (old?.title && old.title !== title && current.has(old.title)) {
        node.animate([{opacity:0},{opacity:1}],options);
        continue;
      }
      if (!old) {
        node.animate([{opacity: 0, translate: '0 5px'}, {opacity: 1, translate: '0 0'}], options);
        continue;
      }
      before.delete(match);
      let dx = old.box.left - box.left, dy = old.box.top - box.top;
      let sx = old.box.width / box.width, sy = old.box.height / box.height;
      if (node.dataset.flowKey?.startsWith('lane-')) {
        dy = 0;
        sy = 1;
        lanes.set(node, {from:old.box.left, to:box.left, scale:sx});
      } else if (lanes.size && node.matches('.ep-event')) {
        const lane = lanes.get(node.closest('.ep-day')!);
        if (lane) {
          dx = (old.box.left - lane.from) / lane.scale - (box.left - lane.to);
          sx /= lane.scale;
        }
      }
      if (Math.max(Math.abs(dx), Math.abs(dy), Math.abs((sx - 1) * box.width), Math.abs((sy - 1) * box.height)) < .5) {
        // A time-only change can stay in the same row of the month grid.
        if (targets?.has(node.dataset.scheduleId ?? node.dataset.ecnHoverTask ?? ''))
          node.animate([{opacity:.48, translate:'0 3px'}, {opacity:1, translate:'0 0'}], options);
        continue;
      }
      node.classList.add('ea-reflow');
      if (node.matches('.em-line,.et-bar')) node.parentElement?.addClass('ea-reflowing');
      moving.push(node);
      node.animate([{
        translate: dx + 'px ' + dy + 'px', scale: sx + ' ' + sy,
        transformOrigin: '0 0',
      }, {translate: '0 0', scale: '1 1', transformOrigin: '0 0'}], options);
    }
    // Background Obsidian windows can defer animation finish events until
    // they regain focus. Do not leave elevated cards or visible exit clones.
    if (moving.length) root.win.setTimeout(() => {
      for (const node of moving) {
        node.classList.remove('ea-reflow');
        node.parentElement?.removeClass('ea-reflowing');
      }
    }, Number(options.duration) + 32);
    // Keep disappearing cards in their original clipping context for the fade.
    // Never leave interactive duplicates in the live schedule or hit testing.
    if (!before.size || !root.isConnected) return;
    const bounds = root.getBoundingClientRect();
    const layer = root.createDiv({cls: 'ecn-motion-exit', attr: {'aria-hidden': 'true'}});
    layer.inert = true;
    layer.style.transform = 'translate('+root.scrollLeft+'px,'+root.scrollTop+'px)';
    for (const {node, box} of before.values()) {
      if (node.isConnected && !node.closest('[hidden]')) continue;
      if (!node.dataset.scheduleId && !node.dataset.ecnHoverTask && !node.matches('.ecn-todo-row')) continue;
      const ghost = node.cloneNode(true) as HTMLElement;
      ghost.removeAttribute('data-schedule-id');
      ghost.removeAttribute('data-ecn-hover-task');
      ghost.removeAttribute('data-flow-key');
      layer.appendChild(ghost);
      for (const [key, value] of Object.entries({left: box.left - bounds.left, top: box.top - bounds.top,
        width: box.width, height: box.height})) ghost.style.setProperty(key, value + 'px', 'important');
    }
    if (!layer.childElementCount) { layer.remove(); return; }
    layer.animate([{opacity: .82}, {opacity: 0, translate: '0 -3px'}],
      {duration: 120, easing: 'ease-out', fill: 'forwards'});
    root.win.setTimeout(() => layer.remove(), 152);
  };
}
