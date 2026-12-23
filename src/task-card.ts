import { setIcon } from 'obsidian';
import { childProgress } from './subtasks.ts';
import type { Task } from './markdown.ts';
import { t } from './labels.ts';
import { clock } from './time.ts';
import type { DaySlot } from './slots.ts';
import { activeSlots, laneGeometry, type Block } from './layout.ts';
import { applyPalette, palettes } from './palettes.ts';
import { applyLabelColor, cardPalette, paletteFor, type TimelineLabel } from './settings.ts';

const titleSegments = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : undefined;

export function styleTaskCard(card: HTMLElement, done: boolean, label?: TimelineLabel) {
  card.toggleClass('is-done', done);
  card.dataset.ecnPalette = cardPalette(label);
  const palette = label ? paletteFor(label) : palettes[1];
  if (palette) applyPalette(card, palette);
  if (label) {
    card.addClass('is-labeled');
    applyLabelColor(card, label);
  }
}

export function drawAllDayContent(card: HTMLElement, title: string, repeating: boolean) {
  card.createSpan({ cls: 'ecn-all-day-title', text: title });
  if (repeating) setIcon(card.createSpan({ cls: 'ecn-all-day-repeat', attr: { 'aria-hidden': 'true' } }), 'repeat');
}

export function drawChildProgress(card: HTMLElement, task: Task, open: () => void, todayDone = false) {
  const legacy = !task.children && task.tail.includes('%%ecn-slot ') ? activeSlots({task, path:''}) : [];
  if (!task.children?.length && !legacy.length) return;
  const { done, total } = legacy.length ? {done: legacy.filter(slot => slot.done).length, total:legacy.length} : childProgress(task);
  if (!total) return;
  const label = t('Edit subtasks', '编辑子任务') + ' · ' + done + '/' + total;
  const chip = card.createSpan({cls: 'ecn-child-progress', attr: {role:'button', tabindex:'0', 'aria-label':label}});
  chip.title = label;
  setIcon(chip.createSpan(), 'list-tree');
  chip.createSpan({text: done + '/' + total});
  if (todayDone) {
    const tick = chip.createSpan({cls: 'ecn-child-today'});
    tick.title = t('All subtasks for this day are done', '当天子任务已全部完成');
    setIcon(tick, 'check');
  }
  for (const event of ['pointerdown', 'dblclick']) chip.addEventListener(event, e => e.stopPropagation());
  chip.onclick = e => { e.stopPropagation(); open(); };
  chip.onkeydown = e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) open();
  };
}

export function drawSlotMark(card: HTMLElement, slot: DaySlot, toggle: () => void) {
  const mark = card.createSpan({ cls: 'ecn-slot-mark' });
  mark.dataset.slotDate = slot.date;
  mark.toggleClass('is-checked', !!slot.done);
  mark.title = slot.date + ' ' + clock(slot.start) + '–' + clock(slot.end) + ' · ' +
    (slot.done ? t('Undo completion', '取消完成') : t('Complete time block', '完成时段'));
  // The mark is a shortcut to the time block. Never arm a drag or a click on the parent.
  mark.addEventListener('pointerdown', event => event.stopPropagation());
  mark.addEventListener('click', event => { event.stopPropagation(); toggle(); });
  mark.addEventListener('dblclick', event => event.stopPropagation());
  return mark;
}

export function createSlotPreview(parent: HTMLElement) {
  const preview = parent.createDiv({ cls: 'ecn-preview', attr: { 'aria-hidden': 'true' } });
  const label = preview.createSpan({ cls: 'ecn-preview-label' });
  const icon = preview.createSpan({ cls: 'ecn-preview-icon' });
  setIcon(icon.createSpan(), 'plus');
  return { preview, label, icon };
}

export function drawCardContent(card: HTMLElement, block: Block, label: string, tooltipTitle: string,
  times: string, observer?: ResizeObserver) {
  const lane = laneGeometry(block);
  card.style.setProperty('--ecn-left', `${lane.left}%`);
  card.style.setProperty('--ecn-width', `${lane.width}%`);
  card.style.setProperty('--ecn-lane-shift', `${lane.shift}px`);
  card.style.setProperty('--ecn-lane-gap', `${lane.gap}px`);
  const copy = card.createSpan({ cls: 'ecn-card-copy' });
  const content = copy.createSpan({ cls: 'ecn-card-content' });
  const heading = content.createSpan({ cls: 'ecn-card-heading' });
  heading.createSpan({ cls: 'ecn-card-title', text: label });
  const description = tooltipTitle.replace(/^🎯\s+/u, '');
  const initial = titleSegments?.segment(description)[Symbol.iterator]().next().value?.segment ?? [...description][0] ?? '';
  heading.createSpan({ cls: 'ecn-card-title-initial', text: initial, attr: { 'aria-hidden': 'true' } });
  const time = content.createSpan({ cls: 'ecn-card-time', text: times });
  observer?.observe(card);
  observer?.observe(heading);
  observer?.observe(time);
}

export function drawTimeHandles(card: HTMLElement, continuesBefore: boolean, continuesAfter: boolean) {
  const addEdge = (edge: 'start' | 'end') => {
    const strip = card.createSpan({ cls: 'ecn-card-edge ecn-card-edge-' + edge, attr: {
      'aria-hidden': 'true', 'data-boundary': edge,
    } });
    strip.createSpan({ cls: 'ecn-handle', attr: { 'data-edge': edge } });
  };
  if (!continuesBefore) addEdge('start');
  if (!continuesAfter) addEdge('end');
}

function measureCardTime(card: HTMLElement) {
  const copy = card.querySelector<HTMLElement>('.ecn-card-copy');
  const content = card.querySelector<HTMLElement>('.ecn-card-content');
  const heading = card.querySelector<HTMLElement>('.ecn-card-heading');
  const time = card.querySelector<HTMLElement>('.ecn-card-time');
  if (!copy || !content || !heading || !time) return;
  const width = time.getBoundingClientRect().width;
  const { paddingTop, paddingBottom } = card.win.getComputedStyle(copy);
  const available = copy.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom);
  const required = heading.offsetHeight + time.offsetHeight + parseFloat(card.win.getComputedStyle(time).marginTop);
  return { time, fits: width > 0 && width <= content.getBoundingClientRect().width && required <= available };
}

// During a pinch many cards can cross a text threshold together. Read all sizes before writing.
export function fitCardTimes(cards: Iterable<HTMLElement | null>) {
  const changes = [];
  for (const card of cards) {
    const size = card?.isConnected && measureCardTime(card);
    if (size && size.time.hasAttribute('data-fits') !== size.fits) changes.push(size);
  }
  for (const { time, fits } of changes) time.toggleAttribute('data-fits', fits);
}
