import { t } from './labels.ts';
import { repeatSummary } from './task-repeat-editor.ts';
import { entryDone, type Entry } from './layout.ts';
import { fieldValue, taskMetadata } from './markdown.ts';
import { clock, compareStamp, dateKey, parseStamp, writeStamp } from './time.ts';

const tagColors = ['blue', 'green', 'orange', 'yellow', 'purple', 'pink'];

export class CardTooltip {
  private anchor?: HTMLElement;
  private tooltip?: HTMLElement;
  private pending?: { win: Window; timer: number };
  private fading?: Animation;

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
    popup.createDiv({ cls: 'ecn-tooltip-title' }).createEl('strong', { text: label.replace(/^🎯\s+/, '') });
    const start = parseStamp(fieldValue(task, 'start'));
    const due = parseStamp(fieldValue(task, 'due'));
    const current = new Date();
    const today = dateKey(current);
    const repeat = fieldValue(task, 'repeat');
    const overdue = due && !entryDone(entry) && (due.minute === null
      ? due.date < today
      : compareStamp(due, { date: today, minute: current.getHours() * 60 + current.getMinutes() }) < 0);
    const fields = [
      [t('Time block', '当天时段'), slot ? slot.date + ' ' + clock(slot.start) + '–' + clock(slot.end) : ''],
      [t('Created', '创建'), fieldValue(task, 'created')],
      [t('Start', '开始'), start ? writeStamp(start) : ''],
      [t('Scheduled', '计划'), fieldValue(task, 'scheduled')],
      [t('End', '截止'), due ? writeStamp(due) : '', overdue ? 'ecn-tooltip-overdue' : ''],
      [t('Cancelled', '取消'), fieldValue(task, 'cancelled')],
      [t('Completed', '完成'), slot ? (slot.done ? t('Time block completed', '当天时段已完成') : '') : fieldValue(task, 'completion')],
      [t('Repeats', '重复'), repeat && repeatSummary(repeat, task.end?.date ?? start?.date ?? today)],
    ].filter(([, value]) => value);
    if (fields.length) this.rows(popup, fields);
    if (tag) {
      const group = popup.createDiv({ cls: 'ecn-tooltip-details ecn-tooltip-tags' });
      let hash = 0;
      for (let index = 0; index < tag.length; index++) hash = (Math.imul(hash, 31) + tag.charCodeAt(index)) | 0;
      const pill = group.createSpan({ cls: 'ecn-tooltip-tag' });
      pill.style.setProperty('--ecn-tooltip-tag-ink', `var(--ecn-tooltip-tag-${tagColors[Math.abs(hash) % tagColors.length]})`);
      pill.createSpan({ text: '#' + tag });
    }
    const metadata = taskMetadata(task).map(([key, value]) => [key, value || t('(empty)', '(空)')]);
    if (metadata.length) this.rows(popup, metadata);
    this.rows(popup, [[t('Location', '位置'), `${path.split('/').at(-1)?.replace(/\.md$/i, '')}:${task.line + 1}`]], true);
    const rect = card.getBoundingClientRect();
    const gap = 12;
    const margin = 10;
    const width = popup.offsetWidth;
    const targetX = rect.right + gap + width <= card.win.innerWidth ? rect.right + gap : rect.left - width - gap;
    popup.style.left = `${Math.max(margin, Math.min(targetX, card.win.innerWidth - width - margin))}px`;
    popup.style.top = `${Math.max(margin, Math.min(rect.top, card.win.innerHeight - popup.offsetHeight - margin))}px`;
  }

  private rows(parent: HTMLElement, values: string[][], source = false) {
    const group = parent.createDiv({ cls: 'ecn-tooltip-details' });
    group.toggleClass('ecn-tooltip-source', source);
    for (const [label, value, cls] of values) {
      const row = group.createDiv({ cls: 'ecn-tooltip-row' });
      row.createSpan({ text: label, cls: 'ecn-tooltip-label' });
      row.createSpan({ text: value, cls: cls || undefined });
    }
  }
}
