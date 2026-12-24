import { excludesChild, parentDates, scheduleId, taskDates } from './arrange-tasks.ts';
import { t } from './labels.ts';
import { arrange, laneGeometry, type Entry } from './layout.ts';
import type { DaySpan } from './parallel-layout.ts';
import type { Mode } from './planner-tools.ts';
import { daysBetween } from './recurrence.ts';
import { clamp, clock, type DateKey, type Range } from './time.ts';
import { dateSpan, timedSchedule, type TodoSchedule } from './todos.ts';

export interface WeekTarget {
  hours: Range;
  minute(x: number, y: number): number;
  y(minute: number): number;
  scroll(delta: number): void;
  card(el: HTMLElement): Entry | undefined;
  reserve(day?: DateKey): void;
}

const md = (day: string) => Number(day.slice(5,7)) + '/' + Number(day.slice(8));
const contains = (r: DOMRect, x: number, y: number) => x >= r.left && x < r.right && y >= r.top && y < r.bottom;
const columns = {
  week: '.ep-header .ep-day:not([inert])', month: '.em-cell', timeline: '.et-dates .et-col',
};

function float(el: HTMLElement, x: number, y: number, width: number, height: number) {
  Object.assign(el.style, {left:x+'px', top:y+'px', width:width+'px', height:height+'px'});
}

// Shared by drawer drops and moves of scheduled children. Only the new days
// get a dashed outline. The persisted date range changes on pointerup.
export class ParentHighlight {
  private marked: HTMLElement[] = [];
  private text?: HTMLElement;
  private original?: string;
  private tail?: HTMLElement;
  private key?: string;

  clear() {
    for (const el of this.marked) el.removeClass('ea-related','ea-in-range','ea-extension');
    this.marked = [];
    this.tail?.remove();
    this.tail = undefined;
    if (this.text) this.text.setText(this.original!);
    this.text = this.original = this.key = undefined;
  }

  show(root: HTMLElement, mode: Mode, owner: Entry, dates?: TodoSchedule) {
    const old = taskDates(owner.task);
    const next = dates ? parentDates(owner.task,dates) : old;
    const key = scheduleId(owner);
    const mark = (el: HTMLElement, cls: string) => { el.addClass(cls); this.marked.push(el); };
    const state = JSON.stringify([key,next]);
    if (this.key !== state || this.marked.some(el => !el.isConnected)) {
      this.clear();
      this.key = state;
      for (const node of root.querySelectorAll<HTMLElement>('[data-parent],[data-schedule-id]')) {
        if (node.dataset.parent === key || node.dataset.scheduleId === key) {
          mark(node,'ea-related');
          const text = node.querySelector<HTMLElement>('.ea-range');
          if (text && next) {
            this.text = text;
            this.original = text.textContent!;
            text.setText(md(next.first) + (next.last === next.first ? '' : ' – '+md(next.last)));
          }
        }
      }
      if (next) for (const cell of root.querySelectorAll<HTMLElement>(columns[mode])) {
        const day = cell.dataset.date!;
        if (day >= next.first && day <= next.last)
          mark(cell,old && day >= old.first && day <= old.last ? 'ea-in-range' : 'ea-extension');
      }
    }
    if (!next || !dates) return '';
    if (!old) return t('Set parent date','同步安排父任务') + ' ' + md(next.first);
    const earlier = daysBetween(next.first,old.first), later = daysBetween(old.last,next.last);
    if (!earlier && !later) return '';
    const bars = this.marked.filter(el => el.matches('.ep-bar,.em-bar,.et-bar'));
    const bar = later ? bars.at(-1) : bars[0];
    const scope = bar?.closest('.em-row,.ep-clip,.et-track');
    if (scope && bar) {
      const box = bar.getBoundingClientRect(), area = scope.getBoundingClientRect();
      const days = this.marked.filter(el => el.matches(columns[mode]) && (mode !== 'month' || scope.contains(el)));
      const edge = (later ? days.at(-1) : days[0])?.getBoundingClientRect();
      const left = later ? box.right + 2 : Math.max(edge?.left ?? area.left,area.left) + 4;
      const right = later ? Math.min(edge?.right ?? area.right,area.right) - 4 : box.left - 2;
      if (edge && right-left > 10 && box.top >= area.top && box.bottom <= area.bottom && box.top > root.getBoundingClientRect().top) {
        this.tail ??= root.doc.body.createDiv({cls:'ea-ghost ea-tail'});
        this.tail.hidden = false;
        this.tail.setText((later ? '+' : '−') + (later || earlier) + t('d',' 天'));
        float(this.tail,left,box.top,right-left,box.height);
      } else if (this.tail) this.tail.hidden = true;
    }
    return (earlier ? t('Start earlier by ','父任务提前 ') : t('Extend parent by ','父任务延长 ')) +
      (earlier || later) + t('d',' 天') + ' · ' + md(next.first) + ' – ' + md(next.last);
  }
}

export class ArrangementPreview {
  private ghost: HTMLElement;
  private tip: HTMLElement;
  private link = new ParentHighlight();
  private frame?: number;
  private edge?: number;
  private previous = 0;
  private event?: PointerEvent;
  private header?: HTMLElement;
  private placeholder?: HTMLElement;
  private pinArea?: HTMLElement;
  private scrollTop = 0;
  private reposition = () => { if (this.event) this.draw(this.event); };
  private activeLanes?: HTMLElement;
  private start?: number;
  private lane?: ReturnType<typeof laneGeometry>;
  private restore: (() => void)[] = [];

  constructor(private root: HTMLElement, private mode: Mode, private week: WeekTarget,
      private row: HTMLElement, private entry: Entry, private title: string, private owner?: Entry, private resize?: DaySpan) {
    this.ghost = root.doc.body.createDiv({cls:'ea-ghost',text:title});
    this.tip = root.doc.body.createDiv({cls:'ea-tip'});
    this.tip.hidden = this.ghost.hidden = true;
    row.addClass('ea-drag-source');
    root.addClass('ea-dragging');
    const area = root.querySelector<HTMLElement>('.et-pins-body');
    if (mode === 'timeline' && area) {
      this.pinArea = area;
      this.scrollTop = area.scrollTop;
      area.addEventListener('scroll',this.reposition);
      const label = area.querySelector<HTMLElement>('.et-pins-next .et-side')!;
      label.setText(title);
      area.scrollTop = area.scrollHeight;
    }
    if (owner && mode === 'week' && !taskDates(owner.task))
      this.placeholder = root.doc.body.createDiv({cls:'ea-ghost ea-parent-ghost',text:owner.task.title,attr:{hidden:''}});
  }

  move(event: PointerEvent) {
    this.event = event;
    this.draw(event);
    if (!this.resize && this.frame === undefined && this.mode === 'week') this.frame = this.root.win.requestAnimationFrame(this.autoScroll);
  }

  private autoScroll = (now: number) => {
    this.frame = undefined;
    const {clientX:x,clientY:y} = this.event!;
    const rect = this.root.querySelector('.ep-scroller')!.getBoundingClientRect();
    if (!contains(rect,x,y)) { this.edge = undefined; return; }
    const dy = Math.max(0, y-rect.bottom+34) - Math.max(0,rect.top+34-y);
    const scroll = this.root.querySelector<HTMLElement>('.ep-scroller')!;
    const left = this.root.querySelector('.ep-header .ep-clip')!.getBoundingClientRect().left;
    if (dy) scroll.scrollTop += dy * Math.min(32, now - this.previous) / 52;
    this.previous = now;
    const direction = x >= rect.right-20 ? 1 : x >= left && x < left+20 ? -1 : 0;
    if (!direction) this.edge = undefined;
    else if (now - (this.edge ??= now) >= 520) { this.week.scroll(direction); this.edge = now; }
    if (direction || dy) {
      this.draw(this.event!);
      this.frame = this.root.win.requestAnimationFrame(this.autoScroll);
    }
  };

  private draw(event: PointerEvent) {
    const {clientX:x,clientY:y} = event;
    const next = this.hit(x,y,event.altKey);
    if (this.mode === 'month') {
      const date = next?.cell.dataset.date;
      this.week.reserve(date);
      if (next && !next.cell.isConnected) next.cell = this.root.querySelector<HTMLElement>('.em-cell[data-date="'+date+'"]')!;
    }
    if (this.mode === 'week' && next?.dates.start?.minute == null) this.resetLanes();
    const invalid = next && 'invalid' in next && next.invalid;
    const full = next && 'full' in next && next.full;
    this.ghost.hidden = !next || !!invalid || !!full;
    this.tip.hidden = false;
    this.tip.toggleClass('is-invalid',!!invalid);
    if (this.placeholder && (!next || next.dates.start?.minute == null)) this.placeholder.hidden = true;
    if (this.header !== next?.cell) {
      this.header?.removeClass('ea-target');
      this.header = next?.cell;
      this.header?.addClass('ea-target');
    }
    const parentHint = this.owner && this.link.show(this.root,this.mode,this.owner,invalid ? undefined : next?.dates);
    this.tip.setText((next?.text ?? this.title) + (parentHint ? '  ·  ' + parentHint : ''));
    this.tip.style.left = clamp(x+12,4,this.root.win.innerWidth-this.tip.offsetWidth-6) + 'px';
    this.tip.style.top = (y < 52 ? y+22 : y-this.tip.offsetHeight-16) + 'px';
    return invalid ? undefined : next?.dates;
  }

  private resetLanes() {
    for (const undo of this.restore) undo();
    this.restore = [];
    this.activeLanes = this.lane = undefined;
  }

  // Use the calendar's collision layout so the preview and committed lane match.
  private placeLane(date: DateKey, dates: TodoSchedule) {
    const lanes = this.root.querySelector<HTMLElement>('.ep-surface .ep-day[data-date="'+date+'"] .ep-lanes');
    if (!lanes) return;
    if (this.activeLanes !== lanes || this.start !== dates.start!.minute) {
      this.resetLanes();
      this.activeLanes = lanes;
      this.start = dates.start!.minute!;
      const source = {...this.entry,task:{...this.entry.task,...dates,endField:'due' as const}};
      const entries: Entry[] = [source];
      const elements = new Map<string,HTMLElement>();
      for (const el of lanes.querySelectorAll<HTMLElement>('.ep-event')) {
        const entry = this.week.card(el);
        if (!entry) continue;
        entries.push(entry);
        elements.set(scheduleId(entry),el);
      }
      for (const block of arrange(entries,date,this.week.hours)) {
        const geom = laneGeometry(block);
        if (block.task === source.task) { this.lane = geom; continue; }
        const el = elements.get(scheduleId(block));
        if (!el) continue;
        el.addClass('ea-preview-lane');
        const old = [el.style.left, el.style.width];
        el.style.left = 'calc('+geom.left+'% + '+geom.shift+'px)';
        el.style.width = 'calc('+geom.width+'% - '+geom.gap+'px)';
        this.restore.push(() => { [el.style.left,el.style.width] = old; });
      }
    }
    const r = lanes.getBoundingClientRect(), g = this.lane;
    if (g) return {left:r.left+r.width*g.left/100+g.shift,width:r.width*g.width/100-g.gap};
  }

  private hit(x: number, y: number, fine: boolean) {
    const {root, mode} = this;
    const area = root.querySelector<HTMLElement>(mode === 'month' ? '.em-grid' : mode === 'week' ? '.ep-surface .ep-clip' : '.et-dates')!;
    const bounds = area.getBoundingClientRect();
    if (x < bounds.left || x >= bounds.right) return;
    if (mode === 'timeline' && !contains(root.querySelector('.et-scroll')!.getBoundingClientRect(),x,y)) return;
    for (const cell of root.querySelectorAll<HTMLElement>(columns[mode])) {
      const r = cell.getBoundingClientRect();
      if (x < r.left || x >= r.right || mode === 'month' && !contains(r,x,y)) continue;
      const date = cell.dataset.date!, left = Math.max(r.left,bounds.left)+4, width = Math.min(r.right,bounds.right)-left-4;
      if (width < 2) return;
      const day = {cell, dates:dateSpan(date,date),text:md(date)+' · '+t('All day','全天')};
      if (mode === 'month') {
        float(this.ghost,left,r.top + parseFloat(area.style.getPropertyValue('--em-cap'))+1,width,
          parseFloat(area.style.getPropertyValue('--em-pitch'))-2);
      } else if (mode === 'timeline') {
        this.ghost.setText(md(date));
        const slot = root.querySelector('.et-pins-next')!.getBoundingClientRect();
        float(this.ghost,left,slot.top+6,width,28);
      } else {
        const band = root.querySelector('.ep-band')!.getBoundingClientRect();
        if (this.resize) {
          const {first} = this.resize;
          const last = date < first ? first : date;
          const invalid = excludesChild(this.entry.task, first, last);
          const bar = this.row.getBoundingClientRect();
          const right = root.querySelector('.ep-header .ep-day[data-date="'+last+'"]')?.getBoundingClientRect().right ?? r.right;
          float(this.ghost,bar.left,bar.top,Math.max(1,right-bar.left-5),bar.height);
          return {cell,dates:dateSpan(first,last),invalid,text:invalid ?
            t('Outside subtask dates','有子任务超出所选日期') : md(first)+' – '+md(last)};
        }
        if (this.placeholder || contains(band,x,y)) {
          const busy = Array.from(root.querySelectorAll('.ep-bar:not([hidden])'), el => el.getBoundingClientRect())
            .filter(box => box.left < r.right && box.right > r.left);
          let top = band.top+5;
          while (busy.some(box => box.top < top+24 && box.bottom > top)) top += 26;
          if (this.placeholder) {
            this.placeholder.hidden = top+24 > band.bottom;
            if (!this.placeholder.hidden) float(this.placeholder,left,top,width,24);
          }
          if (contains(band,x,y) && !taskDates(this.entry.task)) {
            if (top+24 > band.bottom) return {...day,full:true,text:this.title+' · '+day.text};
            float(this.ghost,left,top,width,24);
            return day;
          }
        }
        if (contains(band,x,y)) return {...day,invalid:true,text:t('Drop on an hour','已有日期，请拖到小时格')};
        const clip = root.querySelector('.ep-scroller')!.getBoundingClientRect();
        if (!contains(clip,x,y) || !contains(bounds,x,y)) return;
        const step = fine ? 5 : 15, {hours} = this.week;
        const start = clamp(Math.round(this.week.minute(x,y)/step)*step,hours.start,Math.max(hours.start,hours.end-30));
        const end = Math.min(start+30,hours.end);
        const top = Math.max(clip.top,bounds.top+this.week.y(start));
        const dates = timedSchedule(date,{start,end});
        const lane = this.placeLane(date,dates);
        float(this.ghost,lane?.left ?? left,top,lane?.width ?? width,Math.min(clip.bottom,bounds.top+this.week.y(end))-top);
        return {cell,dates,text:md(date)+'  '+clock(start)+' – '+clock(end)};
      }
      return day;
    }
  }

  finish(event?: PointerEvent) {
    if (this.frame !== undefined) this.root.win.cancelAnimationFrame(this.frame);
    const dates = event && this.draw(event);
    if (this.pinArea) {
      this.pinArea.removeEventListener('scroll',this.reposition);
      if (!dates) this.pinArea.scrollTop = this.scrollTop;
    }
    if (!dates) this.resetLanes();
    if (this.mode === 'month') this.week.reserve();
    this.header?.removeClass('ea-target');
    this.link.clear();
    this.ghost.remove();
    this.tip.remove();
    this.placeholder?.remove();
    this.row.removeClass('ea-drag-source');
    this.root.removeClass('ea-dragging');
    return dates;
  }
}
