import { DRAG_PIXELS } from './gestures.ts';
import { chinese, t } from './labels.ts';
import { entryDone, onDay, type Block } from './layout.ts';
import { defaultLabels, type Settings } from './settings.ts';
import { drawCardContent, fitCardTimes, styleTaskCard } from './task-card.ts';
import { taskCardAppearance } from './label-settings.ts';
import { maxHour, minHour, zoomHour, zoomScroll } from './parallel-layout.ts';
import { displayTaskTitle } from './task-title.ts';
import { clamp, clock, DAY_MINUTES, plusDays, type DateKey, type Range } from './time.ts';
import { dragTime, overnightLimit, pickerMinute, previewRange, type TimeDrag } from './time-selection.ts';

const padding = 12;
const defaultHour = 64;
const percent = (minute: number) => (minute / DAY_MINUTES * 100) + '%';
const times = (value: Range) => clock(value.start) + '–' + (value.end > DAY_MINUTES
  ? t('next day ', '次日') + clock(value.end - DAY_MINUTES) : clock(value.end));

function position(el: HTMLElement, value: Range) {
  el.style.top = percent(value.start);
  el.style.height = percent(value.end - value.start);
}

function drawSchedule(day: HTMLElement, blocks: Block[], date: DateKey, settings: Settings, offset = 0) {
  const labels = settings.labels ?? defaultLabels(chinese);
  const prefix = settings.taskPrefix;
  // Only the selection layer handles input. Reuse the timeline geometry without buttons or drag handles.
  const busy = day.createDiv({ cls: 'ecn-picker-tasks' });
  busy.inert = true;
  return blocks.map(block => {
    const card = busy.createDiv({ cls: 'ecn-picker-task ecn-card' });
    card.style.setProperty('--ecn-top', percent(offset + block.start));
    card.style.setProperty('--ecn-bottom', percent(Math.min(offset + block.end, overnightLimit)));
    const timing = onDay(block, date)!;
    card.toggleClass('continues-before', timing.continuesBefore);
    card.toggleClass('continues-after', timing.continuesAfter);
    const { task } = block;
    const title = displayTaskTitle(task, settings.showTaskPrefix === false ? prefix : undefined) || t('Untitled task', '无标题任务');
    styleTaskCard(card, entryDone(block), taskCardAppearance(task, labels, prefix).label);
    drawCardContent(card, block, title, displayTaskTitle(task, prefix), timing.point == null ? times(block) : clock(timing.point));
    return card;
  });
}

function pickerClock(day: HTMLElement, date: DateKey, ticks: HTMLElement[]) {
  const marker = day.createDiv({ cls: 'ecn-now', attr: { 'aria-hidden': 'true' } });
  const label = day.createEl('time', { cls: 'ecn-now-label' });
  let timer: number;
  let minute: number | null = null;
  let height = defaultHour;
  const fit = (hour: number) => {
    height = hour;
    ticks.forEach((tick, i) => {
      tick.hidden = minute !== null && Math.abs(i * 60 - minute) * hour / 60 < 18;
    });
  };
  const update = () => {
    const now = new Date();
    minute = pickerMinute(date, now);
    marker.hidden = label.hidden = minute === null;
    if (minute !== null) {
      const time = clock(minute);
      marker.style.top = label.style.top = percent(minute);
      marker.dataset.time = label.dateTime = time;
      label.setText(time);
      label.setAttribute('aria-label', t(`Current time ${time}`, `当前时间 ${time}`));
    }
    fit(height);
    if (day.isConnected) timer = day.win.setTimeout(update, 60_000 - now.getTime() % 60_000);
  };
  update();
  return { fit, destroy: () => day.win.clearTimeout(timer) };
}

interface Drag {
  id: number;
  action: TimeDrag;
  original: Range;
  anchor: number;
  previewStart?: number;
  y: number;
  step: number;
  moved: boolean;
}

export function timeLane(parent: HTMLElement, blocks: Block[], date: DateKey, settings: Settings, initial: Range,
  change: (range: Range) => void, limit: number, following: Block[]) {
  const scroll = parent.createDiv({ cls: 'ecn-picker-scroll', attr: {
    tabindex: '0', 'aria-label': t('Drag to select a time, pinch to zoom', '拖动选择时段，双指捏合缩放'),
  } });
  const day = scroll.createDiv({ cls: 'ecn-picker-day' });
  const ticks: HTMLElement[] = [];
  for (let hour = 0; hour <= limit / 60; hour++) {
    const tick = day.createDiv({ cls: 'ecn-picker-tick' });
    tick.style.top = percent(hour * 60);
    ticks.push(tick.createSpan({ text: clock((hour > 24 ? hour - 24 : hour) * 60) }));
    if (hour < limit / 60) tick.createDiv();
    else tick.addClass('ecn-last-tick');
  }
  const cards = drawSchedule(day, blocks, date, settings);
  if (limit > DAY_MINUTES) {
    cards.push(...drawSchedule(day, following.filter(block => block.start < limit - DAY_MINUTES), plusDays(date, 1), settings, DAY_MINUTES));
  }
  const current = pickerClock(day, date, ticks);
  let fitFrame: number | undefined;
  const fit = () => {
    if (!cards.length || fitFrame !== undefined) return;
    fitFrame = scroll.win.requestAnimationFrame(() => {
      fitFrame = undefined;
      fitCardTimes(cards);
    });
  };
  const selected = day.createDiv({ cls: 'ecn-picker-block' });
  const label = selected.createSpan();
  for (const edge of ['start', 'end']) selected.createDiv({ attr: { 'data-edge': edge } });
  const preview = day.createDiv({ cls: 'ecn-picker-preview', attr: { 'aria-hidden': 'true' } });
  const caption = preview.createSpan();
  preview.hidden = true;

  let value = initial;
  let hour = defaultHour;
  let drag: Drag | undefined;
  let frame: number | undefined;
  let hover: { x: number; y: number; step: number; range?: Range; scrollTop?: number } | undefined;
  const touches = new Map<number, { x: number; y: number }>();
  let pinch: { distance: number; hour: number; top: number; y: number } | undefined;
  const minuteAt = (y: number) => clamp((y - day.getBoundingClientRect().top) * 60 / hour, 0, limit);
  const step = (event: PointerEvent) => event.altKey ? 1 : 5;
  const hide = () => {
    hover = undefined;
    preview.hidden = true;
    selected.removeClass('is-dimmed');
  };
  function showHover() {
    if (!hover) return;
    const { x, y, step } = hover;
    if (selected.contains(scroll.doc.elementFromPoint(x, y))) {
      preview.hidden = true;
      selected.removeClass('is-dimmed');
      return;
    }
    const range = previewRange(minuteAt(y), value.end - value.start, step, limit);
    hover.range = range;
    hover.scrollTop = scroll.scrollTop;
    position(preview, range);
    preview.hidden = false;
    caption.setText(times(range));
    selected.toggleClass('is-dimmed', range.start < value.end && range.end > value.start);
  }
  const render = (range: Range, reveal = false) => {
    value = range;
    hide();
    position(selected, range);
    label.setText(t((range.end - range.start) + ' min', (range.end - range.start) + ' 分'));
    selected.setAttribute('aria-label', times(range));
    if (reveal) {
      const height = scroll.clientHeight;
      const top = padding + range.start * hour / 60;
      const bottom = padding + range.end * hour / 60;
      if (top < scroll.scrollTop + 8 || bottom > scroll.scrollTop + height - 8) {
        scroll.scrollTop = top - clamp((height - bottom + top) / 2, 8, height / 3);
      }
    }
  };
  const scale = (next: number, top: number, y: number, previous: number, pan = 0) => {
    resize(next);
    scroll.scrollTop = zoomScroll(top - padding, y, previous, hour) + padding - pan;
    showHover();
  };
  function resize(next: number) {
    hour = next;
    day.style.height = (hour * 24) + 'px';
    day.style.marginBottom = ((limit - DAY_MINUTES) * hour / 60) + 'px';
    current.fit(hour);
    fit();
  }
  const reset = () => {
    resize(defaultHour);
    scroll.scrollTop = padding + initial.start * hour / 60 - scroll.clientHeight / 3;
    render(initial, true);
  };
  scroll.addEventListener('wheel', event => {
    event.stopPropagation();
    if (!event.ctrlKey) return;
    event.preventDefault();
    if (drag || pinch) return;
    const y = event.clientY - scroll.getBoundingClientRect().top - scroll.clientTop;
    scale(zoomHour(hour, event.deltaY, event.deltaMode), scroll.scrollTop, y, hour);
  }, { passive: false });
  scroll.addEventListener('scroll', showHover);
  scroll.addEventListener('pointerleave', hide);

  const update = () => {
    if (drag) change(dragTime(drag.original, drag.action, drag.anchor, minuteAt(drag.y), drag.step, drag.previewStart, limit));
  };
  function autoScroll() {
    frame = undefined;
    if (!drag?.moved || !scroll.isShown()) return;
    const { top, bottom } = scroll.getBoundingClientRect();
    const dy = drag.y - clamp(drag.y, top + 18, bottom - 18);
    if (!dy) return;
    const before = scroll.scrollTop;
    scroll.scrollTop += Math.sign(dy) * clamp(Math.abs(dy) * .35, 1, 12);
    if (before !== scroll.scrollTop) {
      update();
      frame = scroll.win.requestAnimationFrame(autoScroll);
    }
  }
  function finish(cancel: boolean) {
    if (frame !== undefined) scroll.win.cancelAnimationFrame(frame);
    frame = undefined;
    if (!drag) return;
    const { original, id } = drag;
    drag = undefined;
    scroll.removeClass('is-selecting');
    if (cancel) change(original);
    if (!touches.has(id) && scroll.hasPointerCapture(id)) scroll.releasePointerCapture(id);
  }
  function touchPair() {
    const [a, b] = touches.values();
    return { distance: Math.max(1, Math.hypot(b.y - a.y, b.x - a.x)),
      y: (a.y + b.y) / 2 - scroll.getBoundingClientRect().top - scroll.clientTop };
  }
  scroll.addEventListener('pointerdown', event => {
    if (event.button !== 0 || (drag && event.pointerType !== 'touch')) return;
    const target = event.target as HTMLElement;
    if (target === scroll && event.clientX >= scroll.getBoundingClientRect().left + scroll.clientWidth) return;
    event.preventDefault();
    scroll.focus({ preventScroll: true });
    scroll.setPointerCapture(event.pointerId);
    const visible = !preview.hidden && hover && event.pointerType !== 'touch' && hover.step === step(event) &&
      hover.scrollTop === scroll.scrollTop && Math.abs(event.clientY - hover.y) <= DRAG_PIXELS ? hover.range : undefined;
    hide();
    if (event.pointerType === 'touch') {
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (touches.size > 1) {
        finish(true);
        pinch = { ...touchPair(), hour, top: scroll.scrollTop };
        return;
      }
    }
    const action = (target.dataset.edge as TimeDrag) || (selected.contains(target) ? 'move' : 'draw');
    drag = { action, anchor: minuteAt(event.clientY), original: value, id: event.pointerId,
      y: event.clientY, step: step(event), moved: false };
    scroll.addClass('is-selecting');
    if (action === 'draw' && event.pointerType !== 'touch') {
      const shown = visible ?? previewRange(drag.anchor, value.end - value.start, drag.step, limit);
      drag.previewStart = shown.start;
      change(shown);
    }
  });
  scroll.addEventListener('pointermove', event => {
    if (touches.has(event.pointerId)) {
      touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pinch && touches.size === 2) {
        const { distance, y } = touchPair();
        scale(clamp(pinch.hour * distance / pinch.distance, minHour, maxHour),
          pinch.top, pinch.y, pinch.hour, y - pinch.y);
        return;
      }
    }
    if (!drag) {
      if (event.buttons || event.pointerType === 'touch') return hide();
      hover = { x: event.clientX, y: event.clientY, step: step(event) };
      showHover();
      return;
    }
    if (event.pointerId !== drag.id) return;
    if (!drag.moved && Math.abs(event.clientY - drag.y) < DRAG_PIXELS) return;
    drag.moved = true;
    drag.y = event.clientY;
    update();
    if (frame === undefined) autoScroll();
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    scroll.addEventListener(type, event => {
      touches.delete(event.pointerId);
      if (touches.size < 2) pinch = undefined;
      if (drag?.id !== event.pointerId) return;
      if (type === 'pointerup' && !drag.moved && drag.action === 'draw' && event.pointerType === 'touch') {
        change(previewRange(drag.anchor, value.end - value.start, drag.step, limit));
      }
      finish(type !== 'pointerup');
    });
  }
  reset();
  const destroy = () => {
    current.destroy();
    finish(false);
    if (fitFrame !== undefined) scroll.win.cancelAnimationFrame(fitFrame);
  };
  return { render, reset, cancel: () => finish(true), destroy };
}
