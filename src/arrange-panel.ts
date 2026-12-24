import { setIcon } from 'obsidian';
import { arrangementPool, scheduleEdit, scheduleId, taskDates, type ScheduleEdit } from './arrange-tasks.ts';
import { ArrangementPreview, ParentHighlight, type WeekTarget } from './arrange-preview.ts';
import { DRAG_PIXELS } from './gestures.ts';
import { t } from './labels.ts';
import type { Entry } from './layout.ts';
import type { PlannerFilter } from './planner-filter.ts';
import type { Mode } from './planner-tools.ts';
import { beforeReflow, captureMotion, markMotion } from './schedule-motion.ts';
import type { TaskStore } from './store.ts';
import { resizeTask } from './markdown.ts';
import type { DaySpan } from './parallel-layout.ts';
import { dateSpan } from './todos.ts';
import type { DateKey } from './time.ts';

interface Host {
  store: TaskStore;
  filters: PlannerFilter;
  title(entry: Entry): string;
  color(entry: Entry, node: HTMLElement): void;
  mode(): Mode;
  week(): WeekTarget;
  refresh(): void;
  replay(redo: boolean): void;
  error(error: unknown): void;
}

const name = t('Schedule tasks', '安排任务');
const md = (date: string) => Number(date.slice(5, 7)) + '/' + Number(date.slice(8));
const note = (e: Entry) => e.path.split('/').at(-1)!.replace(/\.md$/i, '');
function icon(parent: HTMLElement, glyph: string, cls = '') {
  const el = parent.createSpan({cls});
  setIcon(el, glyph);
  return el;
}

export class ArrangePanel {
  get history() { return this.host.store.history; }
  private link = new ParentHighlight();
  private button: HTMLButtonElement;
  private badge: HTMLElement;
  private panel: HTMLElement;
  private list: HTMLElement;
  private search: HTMLInputElement;
  private folded = new Set<string>();
  private pool?: ReturnType<typeof arrangementPool>;
  private parents = new Map<string, Entry>();
  private range = '';
  private first?: DateKey;
  private last?: DateKey;
  private cancelDrag?: () => void;
  private saving = false;
  private readonly moved = () => this.root.removeClass('ea-just-placed');
  get open() { return !this.panel.hidden; }
  get busy() { return this.saving || !!this.cancelDrag; }
  get dragging() { return !!this.cancelDrag; }

  constructor(private root: HTMLElement, private host: Host) {
    const tools = root.querySelector<HTMLElement>('.ep-tools')!;
    this.button = tools.createEl('button', {type: 'button', cls: 'ea-button', attr: {'aria-label': name, 'aria-expanded':'false'}});
    icon(this.button, 'panel-right-open');
    this.button.createSpan({text: name, cls: 'ea-caption'});
    this.badge = this.button.createSpan({cls: 'ea-badge'});
    this.button.addEventListener('click', () => this.toggle());
    this.panel = root.createDiv({cls:'ea-drawer', attr:{'aria-label':name}});
    this.panel.hidden = true;
    const head = this.panel.createDiv({cls:'ea-head'});
    head.createEl('strong', {text:name});
    const close = head.createEl('button', {type:'button', attr:{'aria-label':t('Close','关闭')}});
    setIcon(close, 'x');
    close.addEventListener('click', () => this.toggle());
    const search = this.panel.createDiv({cls:'ea-search'});
    icon(search,'search');
    this.search = search.createEl('input', {type:'search', cls:'ea-search-input', placeholder:t('Task, label or note', '搜索任务、标签或笔记')});
    this.search.addEventListener('input', () => { this.list.scrollTop = 0; this.draw(); });
    this.list = this.panel.createDiv({cls:'ea-list'});
  }

  destroy() {
    this.cancelDrag?.();
    this.clearParent();
    this.root.removeEventListener('pointermove', this.moved);
    this.root.removeClass('ea-open', 'ea-just-placed');
    this.panel.remove();
  }

  private toggle() {
    if (this.busy) return;
    const open = !this.open;
    const pane = this.root.querySelector<HTMLElement>('.ecn-parallel:not([hidden])');
    if (pane) beforeReflow(pane.querySelector<HTMLElement>('.et-scroll,.em-grid') ?? pane);
    this.root.toggleClass('ea-open', open);
    this.panel.hidden = !open;
    this.button.setAttribute('aria-expanded', String(open));
    if (open && this.host.filters.status === 'done') this.host.filters.status = 'all';
    if (!open) {
      this.history.clearPins();
      this.list.empty();
    }
    this.range = '';
    this.root.querySelector<HTMLElement>('.ecn-parallel:not([hidden])')?.focus({preventScroll:true});
    this.host.refresh();
  }

  invalidate() { this.pool = undefined; }

  update(first?: DateKey, last?: DateKey) {
    if (this.cancelDrag) return;
    const key = this.host.mode() + first + last;
    if (this.pool && key === this.range) return;
    this.first = first;
    this.last = last;
    this.range = key;
    if (!this.pool) {
      this.pool = arrangementPool(this.host.store.vaultEntries(), entry => this.host.filters.accepts(entry));
      this.badge.hidden = !this.pool.count;
      this.badge.setText(String(this.pool.count));
      this.parents.clear();
      for (const entry of this.host.store.vaultEntries()) {
        if (entry.task.children?.length) this.parents.set(scheduleId(entry), entry);
      }
    }
    if (this.open) this.draw();
  }

  private group(parent: HTMLElement, key: string, title: string, count: number, entry?: Entry) {
    const group = parent.createDiv({cls:entry ? 'ea-family' : 'ea-section'});
    const head = group.createEl('button', {type:'button', cls:'ea-group'});
    head.dataset.flowKey = 'group-' + key;
    const body = group.createDiv({cls:'ea-items'});
    const disclosure = head.createSpan();
    if (entry) {
      group.dataset.parent = scheduleId(entry);
      this.host.color(entry, head.createSpan({cls:'ea-dot'}));
    }
    head.createSpan({text:title, cls:'ea-title'});
    if (entry) {
      const dates = taskDates(entry.task);
      const range = dates ? md(dates.first) + (dates.last !== dates.first ? ' – ' + md(dates.last) : '') : t('Unscheduled','未安排');
      const info = head.createSpan({cls:'ea-range', text:range + ' · ' + t(count + ' left', count + ' 项待排')});
      info.toggleClass('has-date', !!dates);
    } else head.createSpan({text:String(count),cls:'ea-number'});
    const sync = () => {
      body.hidden = !this.search.value.trim() && this.folded.has(key);
      head.setAttribute('aria-expanded', String(!body.hidden));
      setIcon(disclosure, body.hidden ? 'chevron-right' : 'chevron-down');
    };
    sync();
    head.addEventListener('click', () => {
      const finish = captureMotion(this.list);
      if (body.hidden) this.folded.delete(key);
      else this.folded.add(key);
      sync();
      finish();
    });
    return body;
  }

  private draw() {
    if (!this.pool) return;
    const finish = captureMotion(this.list);
    const top = this.list.scrollTop, q = this.search.value.trim().toLowerCase();
    const match = (e: Entry) => !q || (e.task.raw + ' ' + e.path).toLowerCase().includes(q);
    this.list.empty();
    const families = this.pool.families.map(({parent, items}) =>
      ({parent, items:match(parent) ? items : items.filter(match)})).filter(f => f.items.length);
    if (families.length) {
      const body = this.group(this.list,'children',t('Subtasks to schedule','待安排子任务'),
        families.reduce((n,f) => n + f.items.length, 0));
      for (const {parent,items} of families) {
        const group = this.group(body,scheduleId(parent),this.host.title(parent),items.length,parent);
        for (const entry of items) this.row(group,entry,parent);
      }
    }
    const loose = this.pool.loose.filter(match);
    if (loose.length) {
      const body = this.group(this.list,'loose',t('No date','未安排日期'),loose.length);
      for (const entry of loose) this.row(body,entry);
    }
    if (this.host.mode() === 'week') {
      const dated = this.pool.dated.filter(e => {
        const day = taskDates(e.task)!.first, parent = this.parent(e);
        return this.first! <= day && day <= this.last! && (match(e) || !!parent && match(parent));
      }).sort((a,b) => taskDates(a.task)!.first.localeCompare(taskDates(b.task)!.first));
      if (dated.length) {
        const body = this.group(this.list,'dated',t('Date only','仅有日期'),dated.length);
        for (const entry of dated) this.row(body,entry,this.parent(entry),true);
      }
    }
    if (!this.list.childElementCount) this.list.createDiv({cls:'ea-empty',text:q ?
      t('No matching tasks','没有匹配的任务') : t('No tasks to schedule','暂无待安排任务')});
    this.list.scrollTop = top;
    finish();
  }

  parent(entry: Entry) {
    return this.parents.get(JSON.stringify([entry.path, entry.task.parentLine]));
  }

  highlight(entry: Entry, first: DateKey, last: DateKey) {
    const owner = this.parent(entry);
    if (owner) return this.link.show(this.root, this.host.mode(), owner, dateSpan(first,last));
  }

  clearParent() { this.link.clear(); }

  private row(parent: HTMLElement, entry: Entry, owner?: Entry, dated = false) {
    const el = parent.createDiv({cls:'ea-item',attr:{role:'button',tabindex:'0'}});
    this.host.color(entry, el.createSpan({cls:'ea-dot'}));
    const text = el.createDiv({cls:'ea-text'});
    text.createDiv({cls:'ea-title', text:this.host.title(entry)});
    if (!owner || dated) {
      const detail = text.createDiv({cls:'ea-source'});
      icon(detail, owner ? 'corner-down-right' : 'file-text');
      detail.createSpan({text:(dated ? md(taskDates(entry.task)!.first) + ' · ' : '') + (owner ? this.host.title(owner) : note(entry))});
    }
    icon(el,'grip-vertical','ea-grip');
    this.decorate(el,entry,true);
    el.addEventListener('pointerdown', event => this.begin(event,el,entry,owner));
    el.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      if (!event.repeat) this.begin(undefined,el,entry,owner);
    });
  }

  decorate(el: HTMLElement, entry: Entry, source = false) {
    el.dataset.scheduleId = scheduleId(entry);
    markMotion(el,entry);
    if (el.classList.contains('et-name') || entry.slot) return;
    for (const redo of [true,false]) {
      const change = redo ? this.history.redo : this.history.undo;
      if (!change || (!this.open && !change.placed) || source !== (redo && change.placed) || change.path !== entry.path) continue;
      const snapshot = redo ? change.before : change.after;
      if (snapshot.raw !== entry.task.raw || snapshot.line !== entry.task.line) continue;
      const action = icon(el,redo ? 'redo-2' : 'undo-2','ea-revert');
      action.setAttribute('role','button');
      action.setAttribute('aria-label',redo ? t('Redo scheduling','重做安排') : t('Undo scheduling','撤销安排'));
      action.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); });
      action.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); this.host.replay(redo); });
      break;
    }
  }

  key(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || this.root.doc.querySelector('.modal-container, .menu, .ecn-filter-menu')) return;
    const key = event.key.toLowerCase();
    if (key === 'escape' && this.open) {
      if (this.cancelDrag) this.cancelDrag();
      else if (this.search === event.target && this.search.value) { this.search.value = ''; this.draw(); }
      else if (!this.root.querySelector('.em-popup:not([hidden])')) this.toggle();
      else return;
    } else return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  private async save(operation: () => Promise<void>) {
    if (this.busy) return;
    this.saving = true;
    this.root.addClass('ea-just-placed');
    this.root.addEventListener('pointermove', this.moved, {once:true});
    try { await operation(); }
    catch (error) { this.host.error(error); }
    finally {
      this.saving = false;
      if (this.root.isConnected) this.host.refresh();
    }
  }

  adjust(entry: Entry, edit: ScheduleEdit, placed = false) {
    return this.save(() => this.host.store.arrangeTask(entry,edit,placed));
  }

  weekEdge(card: HTMLElement, span: DaySpan) {
    if (!this.open || span.entry.task.start?.minute != null || span.entry.task.end?.minute != null) return;
    const handle = card.createSpan({cls:'ea-edge',attr:{'aria-label':t('Drag to change end date','拖动调整结束日期')}});
    handle.addEventListener('pointerdown', event => {
      event.stopPropagation();
      this.begin(event,card,span.entry,this.parent(span.entry),span);
    });
  }

  private begin(start: PointerEvent | undefined, row: HTMLElement, entry: Entry, parent?: Entry, resize?: DaySpan) {
    if (this.busy || start && (start.button || !start.isPrimary)) return;
    start?.preventDefault();
    this.root.querySelector<HTMLElement>('.ecn-parallel:not([hidden])')?.focus({preventScroll:true});
    const win = row.win, controller = new AbortController();
    const opts = {capture:true,signal:controller.signal};
    let preview: ArrangementPreview | undefined;
    let picking = !start;
    const create = () => preview ??= new ArrangementPreview(this.root,this.host.mode(),this.host.week(),row,entry,this.host.title(entry),parent,resize);
    if (picking) create();
    const move = (event: PointerEvent) => {
      if (!picking && start) {
        if (event.pointerId !== start.pointerId) return;
        if (!event.buttons && event.pointerType === 'mouse') return this.cancelDrag?.();
        if (!preview && Math.hypot(event.clientX-start.clientX,event.clientY-start.clientY) < DRAG_PIXELS) return;
      }
      create().move(event);
    };
    const end = (event?: PointerEvent) => {
      controller.abort();
      this.cancelDrag = undefined;
      const dates = preview?.finish(event);
      if (resize && dates?.end) {
        const end = dates.end;
        if (end.date !== resize.last) void this.adjust(entry,!entry.task.start ? scheduleEdit(dates) :
          (task,today) => resizeTask(task,'end',end,today));
      } else if (dates) {
        if (this.host.filters.status === 'done') this.host.filters.status = 'all';
        void this.adjust(entry,scheduleEdit(dates),true);
      } else if (this.root.isConnected) this.host.refresh();
    };
    this.cancelDrag = () => end();
    win.addEventListener('pointermove',move,opts);
    win.addEventListener('pointerup',event => {
      if (picking || event.pointerId !== start?.pointerId) return;
      if (preview || resize) end(event);
      else {
        picking = true;
        create().move(event);
      }
    },opts);
    win.addEventListener('pointerdown',event => {
      if (!picking || event.button || !this.root.contains(event.target as Node) ||
          !(event.target as Element).closest('.ep-scroller,.ep-band,.em-grid,.et-scroll')) {
        end();
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      // The pointerup can still synthesize a click on the underlying calendar.
      const stop = (click: MouseEvent) => click.stopImmediatePropagation();
      win.addEventListener('click',stop,{capture:true,once:true});
      win.addEventListener('pointerup',()=>win.setTimeout(()=>win.removeEventListener('click',stop,true),0),{capture:true,once:true});
      end(event);
    },opts);
    win.addEventListener('pointercancel',this.cancelDrag,opts);
    win.addEventListener('blur',this.cancelDrag,opts);
  }
}
