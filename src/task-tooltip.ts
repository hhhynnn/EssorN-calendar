import { setIcon } from 'obsidian';
import { t } from './labels.ts';
import { repeatSummary } from './task-repeat-editor.ts';
import { entryDone, type Entry } from './layout.ts';
import { fieldValue, taskMetadata, taskTags, withoutTaskComments, type Task } from './markdown.ts';
import { clock, compareStamp, dateKey, parseStamp, writeStamp, type DateKey, type Stamp } from './time.ts';
import { calendarChecklist, childDone } from './subtasks.ts';
import { drawProgressRing } from './task-card.ts';
import { displayTaskTitle } from './task-title.ts';
import { taskMenuBlocksPointer } from './task-menu.ts';
import type { DaySlot } from './slots.ts';
import type { TaskStore } from './store.ts';

const tagColors = ['blue', 'green', 'orange', 'yellow', 'purple', 'pink'];

function childTime(child: Task, sameDay?: DateKey) {
  const stamp = child.start?.minute != null ? child.start : child.end ?? child.start;
  if (!stamp) return '';
  const day = stamp.date.slice(5).replace('-', '/');
  if (stamp.minute === null) return stamp.date === sameDay ? t('All day', '全天') : day;
  return (stamp.date === sameDay ? '' : day + ' ') + clock(stamp.minute);
}

function scheduleText(start: Stamp | null, due: Stamp | null, slot?: DaySlot) {
  if (slot) return slot.date + ' · ' + clock(slot.start) + '–' + clock(slot.end);
  if (!due) return start ? t('Start ', '开始 ') + writeStamp(start) : '';
  if (due.minute === null && start?.minute == null) {
    const range = start && start.date !== due.date ? start.date + ' – ' + due.date : due.date;
    return range + t(' · All day', ' · 全天');
  }
  if (!start) return t('Due ', '截止 ') + writeStamp(due);
  const end = start.date === due.date && due.minute !== null ? clock(due.minute) : writeStamp(due);
  return writeStamp(start) + ' – ' + end;
}

function taskName(task: Task, prefix?: string) {
  return displayTaskTitle(task, prefix).replace(/^🎯\s+/, '') || t('Untitled task', '无标题任务');
}

function drawChecklist(popup: HTMLElement, task: Task, prefix?: string) {
  const { items, done, total } = calendarChecklist(task);
  if (!total) return;
  const group = popup.createDiv({ cls: 'ecn-tooltip-checklist' });
  const header = group.createDiv({ cls: 'ecn-tooltip-stat' });
  header.createSpan({ text: t('Subtasks', '子任务') });
  const progress = header.createSpan();
  drawProgressRing(progress, done, total);
  progress.createSpan({ text: t('Completed ', '已完成 ') + done + '/' + total });
  const sameDay = task.start && task.end && task.start.date !== task.end.date ? undefined
    : task.start?.date ?? task.end?.date;
  // Keep the note order for short lists. On long lists give unfinished work priority.
  const visible = total <= 5 ? items :
    [...items.filter(item => !childDone(item)), ...items.filter(childDone)].slice(0, 4);
  for (const child of visible) {
    const row = group.createDiv({ cls: 'ecn-tooltip-child' });
    const checked = childDone(child);
    row.toggleClass('is-done', checked);
    const box = row.createSpan({ cls: 'ecn-tooltip-check' });
    if (checked) setIcon(box, 'check');
    row.createSpan({ cls: 'ecn-tooltip-child-name', text: 'status' in child
      ? taskName(child, prefix) : clock(child.start) + '–' + clock(child.end) });
    const time = 'status' in child ? childTime(child, sameDay) : child.date;
    row.createSpan({ cls: 'ecn-tooltip-child-time', text: time ||
      (checked ? t('Completed', '已完成') : t('Unscheduled', '未排期')) }).toggleClass('is-unscheduled', !time);
  }
  const more = total - visible.length;
  if (more) group.createDiv({ cls: 'ecn-tooltip-more', text: t(`${more} more`, `还有 ${more} 项`) });
}

export class CardTooltip {
  private anchor?: HTMLElement;
  private tooltip?: HTMLElement;
  private pending?: { win: Window; timer: number };
  private fading?: Animation;

  constructor(private host?: { store: Pick<TaskStore, 'parentOf'>; settings: { taskPrefix?: string } }) {}

  bind(card: HTMLElement, entry: Entry, label: string, exclude: string) {
    card.addEventListener('pointerover', event => {
      if (event.pointerType === 'touch' || event.buttons || taskMenuBlocksPointer(card.doc)) return;
      if ((event.target as Element).closest(exclude)) {
        if (this.anchor === card) this.clear();
        return;
      }
      this.schedule(card, entry, label);
    });
    card.addEventListener('pointerleave', () => {
      if (this.anchor === card) this.dismiss(card.win);
    });
    card.addEventListener('pointerdown', () => this.clear(), { capture: true });
    card.addEventListener('click', () => this.clear(), { capture: true });
  }

  get target() { return this.anchor; }

  retarget(card: HTMLElement) {
    if (this.anchor) this.anchor = card;
  }

  schedule(card: HTMLElement, entry: Entry, label: string, tag?: string) {
    if (this.anchor === card) return;
    this.stopTimer();
    this.anchor = card;
    const win = card.win;
    this.pending = { win, timer: win.setTimeout(() => {
      this.pending = undefined;
      if (this.anchor?.isConnected) this.show(this.anchor, entry, label, tag);
      else this.clear();
    }, 400) };
  }

  dismiss(win: Window, delay = 100) {
    this.anchor = undefined;
    this.stopTimer();
    const popup = this.tooltip;
    if (!popup || this.fading) return;
    const fade = () => {
      this.pending = undefined;
      const remove = () => {
        popup.remove();
        if (this.tooltip === popup) {
          this.tooltip = undefined;
          this.fading = undefined;
        }
      };
      if (win.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        remove();
        return;
      }
      const style = win.getComputedStyle(popup);
      this.fading = popup.animate([
        { opacity: style.opacity, transform: style.transform },
        { opacity: 0, transform: 'translateY(-2px)' },
      ], { duration: 120, easing: 'cubic-bezier(.16, 1, .3, 1)', fill: 'forwards' });
      this.fading.onfinish = remove;
    };
    if (delay === 0) fade();
    else this.pending = { win, timer: win.setTimeout(fade, delay) };
  }

  private stopTimer() {
    if (this.pending) this.pending.win.clearTimeout(this.pending.timer);
    this.pending = undefined;
  }

  clear() {
    this.anchor = undefined;
    this.stopTimer();
    this.fading?.cancel();
    this.fading = undefined;
    this.tooltip?.remove();
    this.tooltip = undefined;
  }

  private show(card: HTMLElement, entry: Entry, label: string, tag?: string) {
    const { task, path, slot } = entry;
    let popup = this.tooltip;
    if (this.fading || !popup?.isConnected || popup.ownerDocument !== card.doc) {
      this.clear();
      popup = card.doc.body.createDiv({ cls: 'ecn-card-tooltip', attr: { 'aria-hidden': 'true' } });
      this.tooltip = popup;
    } else {
      popup.empty();
    }
    this.anchor = card;
    const prefix = this.host?.settings.taskPrefix;
    const parent = task.parentLine === undefined ? undefined : this.host?.store.parentOf(entry);
    if (parent) {
      const link = popup.createDiv({ cls: 'ecn-tooltip-parent' });
      setIcon(link.createSpan(), 'corner-down-right');
      link.createSpan({ text: taskName(parent, prefix) });
    }
    const heading = popup.createDiv({ cls: 'ecn-tooltip-title' });
    heading.createEl('strong', { text: label.replace(/^🎯\s+/, '') });
    tag ??= taskTags(task, prefix)[0];
    if (tag) {
      let hash = 0;
      for (let index = 0; index < tag.length; index++) hash = (Math.imul(hash, 31) + tag.charCodeAt(index)) | 0;
      const pill = heading.createSpan({ cls: 'ecn-tooltip-tag' });
      pill.style.setProperty('--ecn-tooltip-tag-ink', `var(--ecn-tooltip-tag-${tagColors[Math.abs(hash) % tagColors.length]})`);
      pill.createSpan({ text: '#' + tag });
    }
    const start = parseStamp(fieldValue(task, 'start'));
    const due = parseStamp(fieldValue(task, 'due'));
    const current = new Date();
    const today = dateKey(current);
    const repeat = fieldValue(task, 'repeat');
    const overdue = due && !entryDone(entry) && (due.minute === null
      ? due.date < today
      : compareStamp(due, { date: today, minute: current.getHours() * 60 + current.getMinutes() }) < 0);
    const when = scheduleText(start, due, slot);
    if (when) {
      const line = popup.createDiv({ cls: 'ecn-tooltip-when' });
      setIcon(line.createSpan(), !slot && due?.minute === null && start?.minute == null ? 'sun' : 'clock');
      line.createSpan({ text: when }).toggleClass('ecn-tooltip-overdue', !!overdue);
    }
    const description = withoutTaskComments(task.continuation?.join('\n') ?? '').trim();
    if (description) popup.createDiv({ cls: 'ecn-tooltip-description', text: description });
    if (!slot) drawChecklist(popup, task, prefix);
    const fields = [
      [t('Created', '创建'), fieldValue(task, 'created')],
      [t('Scheduled', '计划'), fieldValue(task, 'scheduled')],
      [t('Start', '开始'), slot && start ? writeStamp(start) : ''],
      [t('End', '截止'), slot && due ? writeStamp(due) : '', overdue ? 'ecn-tooltip-overdue' : ''],
      [t('Cancelled', '取消'), fieldValue(task, 'cancelled')],
      [t('Completed', '完成'), slot ? (slot.done ? t('Time block completed', '当天时段已完成') : '') : fieldValue(task, 'completion')],
      [t('Repeats', '重复'), repeat && repeatSummary(repeat, task.end?.date ?? start?.date ?? today)],
    ].filter(([, value]) => value);
    if (fields.length) this.rows(popup, fields);
    const metadata = taskMetadata(task).map(([key, value]) => [key, value || t('(empty)', '(空)')]);
    if (metadata.length) this.rows(popup, metadata);
    const source = popup.createDiv({ cls: 'ecn-tooltip-source' });
    setIcon(source.createSpan(), 'file-text');
    source.createSpan({ text: path.split('/').at(-1)?.replace(/\.md$/i, '') });
    source.createSpan({ text: t(`Line ${task.line + 1}`, `第 ${task.line + 1} 行`) });
    const rect = card.getBoundingClientRect();
    const gap = 12;
    const margin = 10;
    const width = popup.offsetWidth;
    const edge = card.closest('.ecn-sidebar, .ep-day, .em-popup')?.getBoundingClientRect() ?? rect;
    const targetX = edge.right + gap + width + margin <= card.win.innerWidth ? edge.right + gap
      : edge.left >= width + gap + margin ? edge.left - width - gap
      : rect.right + gap + width + margin <= card.win.innerWidth ? rect.right + gap : rect.left - width - gap;
    popup.style.left = `${Math.max(margin, Math.min(targetX, card.win.innerWidth - width - margin))}px`;
    popup.style.top = `${Math.max(margin, Math.min(rect.top, card.win.innerHeight - popup.offsetHeight - margin))}px`;
  }

  private rows(parent: HTMLElement, values: string[][]) {
    const group = parent.createDiv({ cls: 'ecn-tooltip-details' });
    for (const [label, value, cls] of values) {
      const row = group.createDiv({ cls: 'ecn-tooltip-row' });
      row.createSpan({ text: label, cls: 'ecn-tooltip-label' });
      row.createSpan({ text: value, cls: cls || undefined });
    }
  }
}
