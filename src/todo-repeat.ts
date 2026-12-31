import { Notice, setIcon } from 'obsidian';
import { language, t } from './labels.ts';
import { fieldValue, nextTaskLine, parseTask, type Task } from './markdown.ts';
import { pickedDates, splitRule } from './recurrence.ts';
import type { TodoCompletion } from './store.ts';
import { repeatBadge } from './task-repeat-editor.ts';
import { calendarDate, clock, type DateKey } from './time.ts';
import { todoStamp } from './todos.ts';

const shortDate = new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric' });
const fullDate = new Intl.DateTimeFormat(language, { year: 'numeric', month: 'short', day: 'numeric' });

function formatDay(day: DateKey, today: DateKey) {
  return (day.slice(0, 4) === today.slice(0, 4) ? shortDate : fullDate).format(calendarDate(day));
}

function finalOccurrence(rule: string) {
  const { count, until, pattern } = splitRule(rule);
  return count === 1 || !!until || pickedDates(pattern).length > 0;
}

export function todoRepeatHint(task: Task, title: string, today: DateKey) {
  const rule = fieldValue(task, 'repeat').trim();
  if (!rule) return;
  const day = (task.end ?? task.start)?.date;
  // Use the writer's schedule, then display the same date as the list (including midnight ends).
  const line = nextTaskLine(task, { date: today, minute: null });
  const next = line && parseTask(line, -1);
  const date = next && todoStamp(next)?.date;
  const last = day && !date && finalOccurrence(rule);
  const label = last ? t('Last time', '最后一次') : day ? repeatBadge(splitRule(rule).pattern, day) : t('Repeats', '重复');
  const detail = date ? t('Next on ', '下次 ') + formatDay(date, today) :
    last ? t('This is the last occurrence', '本次为最后一次') :
    !day ? t('No date set. No next task will be created.', '未设置日期，不会生成下一次') :
      t('No next date could be calculated.', '无法推算下次日期');
  return { label, hint: t(`Complete this occurrence of “${title}”`, `完成本次「${title}」`) + ' · ' + detail };
}

export function completionMessage({ task, next, today }: TodoCompletion) {
  const day = todoStamp(task)?.date;
  const stamp = next && todoStamp(next);
  const due = stamp?.date;
  const minute = next?.start?.date === due ? next?.start?.minute ?? stamp?.minute : stamp?.minute;
  const heading = day ? t('Completed task for ' + formatDay(day, today), formatDay(day, today) + ' 已完成')
    : t('Occurrence completed', '本次任务已完成');
  const detail = due ? t('Next on ', '下次 ') + formatDay(due, today) + (minute != null ? ' ' + clock(minute) : '') +
    (due < today ? t(', also overdue', '，也已逾期') : '') :
    day && finalOccurrence(fieldValue(task, 'repeat')) ? t('Repeating has ended', '重复已结束') :
      t('No next task was created', '未生成下一次任务');
  return { heading, detail };
}

interface CompletionAnchor { x: number; top: number; bottom: number }

export function todoCompletionBubble(section: HTMLElement) {
  const bubble = section.createDiv({ cls: 'ecn-todo-completion' });
  bubble.hidden = true;
  setIcon(bubble.createSpan({ cls: 'ecn-todo-success', attr: { 'aria-hidden': 'true' } }), 'circle-check');
  const message = bubble.createDiv({ attr: { role: 'status', 'aria-atomic': 'true' } });
  const heading = message.createDiv({ cls: 'ecn-todo-completed' });
  const detail = message.createDiv();
  const undo = bubble.createEl('button', { text: t('Undo', '撤销'), attr: { type: 'button' } });
  const history: { result: TodoCompletion; point: CompletionAnchor }[] = [];
  const { win, doc } = section;
  let timer: number | undefined;
  let listeners: AbortController | undefined;
  let disposed = false;
  const pause = () => win.clearTimeout(timer);

  function clear() {
    pause();
    listeners?.abort();
    listeners = undefined;
    history.length = 0;
    bubble.hidden = true;
  }

  function resume() {
    pause();
    if (!bubble.hidden && !undo.disabled && !bubble.matches(':hover, :focus-within')) {
      timer = win.setTimeout(clear, 10000);
    }
  }

  function outside(event: Event) {
    if (event.composedPath().includes(bubble)) return;
    // A subsequent check replaces this bubble and keeps the previous undo available.
    const target = event.target as HTMLElement;
    if (section.contains(target) && target.matches?.('input[type="checkbox"]') &&
        target.closest('.ecn-todo-row')?.querySelector('.ecn-todo-repeat')) return;
    clear();
  }

  function listen() {
    if (listeners) return;
    listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    doc.addEventListener('pointerdown', outside, options);
    doc.addEventListener('click', outside, options);
    doc.addEventListener('keydown', event => { if (event.key === 'Escape') clear(); }, options);
  }

  function position({ x, top, bottom }: CompletionAnchor) {
    const bounds = section.getBoundingClientRect();
    const panel = section.parentElement!.getBoundingClientRect();
    const height = bubble.offsetHeight;
    const minY = Math.max(0, panel.top - bounds.top, -bounds.top);
    const maxY = Math.min(section.clientHeight, panel.bottom - bounds.top, win.innerHeight - bounds.top) - height;
    const above = top - height - 8;
    const below = above < minY && bottom + 8 <= maxY;
    const left = Math.max(0, Math.min(x - 15, section.clientWidth - bubble.offsetWidth));
    bubble.toggleClass('is-below', below);
    bubble.style.left = left + 'px';
    bubble.style.top = Math.max(minY, Math.min(maxY, below ? bottom + 8 : above)) + 'px';
    bubble.style.setProperty('--ecn-tip-x', Math.max(10, Math.min(bubble.offsetWidth - 10, x - left)) + 'px');
  }

  function render() {
    const current = history.at(-1);
    if (!current) { clear(); return; }
    const text = completionMessage(current.result);
    heading.setText(text.heading);
    detail.setText(text.detail);
    bubble.hidden = false;
    position(current.point);
    listen();
    resume();
  }

  bubble.addEventListener('pointerenter', pause);
  bubble.addEventListener('pointerleave', resume);
  undo.addEventListener('focus', pause);
  undo.addEventListener('blur', resume);
  const undoLatest = async () => {
    const current = history.at(-1);
    if (!current || undo.disabled) return;
    pause();
    undo.disabled = true;
    try {
      await current.result.undo();
    } catch (error) {
      new Notice(error instanceof Error ? error.message : String(error));
    } finally {
      history.remove(current);
      undo.disabled = false;
      render();
    }
  };
  undo.addEventListener('click', () => void undoLatest());

  return {
    // Saving can move the task to a different group or remove the row altogether.
    anchor(check: HTMLInputElement) {
      const bounds = section.getBoundingClientRect();
      const rect = check.getBoundingClientRect();
      const point = { x: rect.left + rect.width / 2 - bounds.left,
        top: rect.top - bounds.top - section.clientTop, bottom: rect.bottom - bounds.top - section.clientTop };
      return (result: TodoCompletion) => {
        if (disposed || !section.isConnected) return;
        history.push({ result, point });
        render();
      };
    },
    dispose() { disposed = true; clear(); },
  };
}
