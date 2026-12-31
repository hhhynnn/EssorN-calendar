import { setIcon } from 'obsidian';
import { documentCount } from './task-document-ui.ts';
import { calendarChecklist } from './subtasks.ts';
import type { Task } from './markdown.ts';
import { t } from './labels.ts';
import { clock } from './time.ts';
import type { DaySlot } from './slots.ts';
import { laneGeometry, type Block } from './layout.ts';
import { applyPalette, palettes } from './palettes.ts';
import { applyLabelColor, cardPalette, paletteFor, type TimelineLabel } from './settings.ts';

const titleSegments = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : undefined;

// Obsidian turns aria-label into a second tooltip on top of the task details.
export function labelTaskCard(card: HTMLElement, text: string) {
  const id = 'ecn-task-name-' + crypto.randomUUID();
  card.createSpan({ text, attr: { id, hidden: '' } });
  card.setAttribute('aria-labelledby', id);
}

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

export function drawAllDayContent(card: HTMLElement, title: string, repeating: boolean, task: Task) {
  card.createSpan({ cls: 'ecn-all-day-title', text: title });
  documentCount(card, task);
  if (repeating) setIcon(card.createSpan({ cls: 'ecn-all-day-repeat', attr: { 'aria-hidden': 'true' } }), 'repeat');
}

export function drawProgressRing(parent: HTMLElement, done: number, total: number) {
  const ring = parent.createSpan({ cls: 'ecn-progress-ring', attr: { 'aria-hidden': 'true' } });
  ring.style.setProperty('--ecn-progress', (100 * done / total) + '%');
}

export function drawChildProgress(card: HTMLElement, task: Task, open?: () => void, todayDone = false) {
  if (!task.children?.length && !task.tail.includes('%%ecn-slot ')) return;
  const { done, total } = calendarChecklist(task);
  if (!total) return;
  const label = (open ? t('Edit subtasks', '编辑子任务') : t('Subtasks', '子任务')) + ' · ' + done + '/' + total;
  card.addClass('ecn-has-progress');
  const chip = card.createSpan({ cls: 'ecn-child-progress', attr: {
    role: open ? 'button' : 'img', 'aria-label': label,
  } });
  drawProgressRing(chip, done, total);
  if (!open) return;
  chip.setAttribute('tabindex', '0');
  if (todayDone) {
    const tick = chip.createSpan({cls: 'ecn-child-today'});
    chip.setAttribute('aria-label', label + ' · ' + t('All subtasks for this day are done', '当天子任务已全部完成'));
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

export function setCardLane(card: HTMLElement, block: Block) {
  const lane = laneGeometry(block);
  card.style.setProperty('--ecn-left', `${lane.left}%`);
  card.style.setProperty('--ecn-width', `${lane.width}%`);
  card.style.setProperty('--ecn-lane-shift', `${lane.shift}px`);
  card.style.setProperty('--ecn-lane-gap', `${lane.gap}px`);
}

export function drawCardContent(card: HTMLElement, block: Block, label: string, tooltipTitle: string,
  times: string, observer?: ResizeObserver, openChildren?: () => void) {
  setCardLane(card, block);
  const copy = card.createSpan({ cls: 'ecn-card-copy' });
  const content = copy.createSpan({ cls: 'ecn-card-content' });
  const heading = content.createSpan({ cls: 'ecn-card-heading' });
  heading.createSpan({ cls: 'ecn-card-title', text: label });
  documentCount(heading, block.task);
  const description = tooltipTitle.replace(/^🎯\s+/u, '');
  const initial = titleSegments?.segment(description)[Symbol.iterator]().next().value?.segment ?? [...description][0] ?? '';
  heading.createSpan({ cls: 'ecn-card-title-initial', text: initial, attr: { 'aria-hidden': 'true' } });
  const time = content.createSpan({ cls: 'ecn-card-time', text: times });
  if (!block.slot) drawChildProgress(content, block.task, openChildren);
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
