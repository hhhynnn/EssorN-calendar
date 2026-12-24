import { Transaction } from '@codemirror/state';
import { ViewPlugin, type EditorView, type ViewUpdate } from '@codemirror/view';
import { editorInfoField, editorLivePreviewField, Notice, setIcon, type TFile } from 'obsidian';
import { quickLabel } from './label-settings.ts';
import { chinese, t } from './labels.ts';
import { noteTasks } from './note-agenda.ts';
import type { NoteHost } from './note-render.ts';
import { noteLabels, spaceEdit, spaceTarget, type SpaceTarget } from './note-space.ts';
import { applyLabelColor, defaultLabels, type TimelineLabel } from './settings.ts';
import { pickTodoDate } from './task-date-picker.ts';
import { clamp, dateKey } from './time.ts';
import { todoSchedule, type TodoSchedule } from './todos.ts';

export interface SpaceHost extends NoteHost { setLabels(labels: TimelineLabel[]): Promise<void> }

const fileOf = (view: EditorView) => view.state.field(editorInfoField, false)?.file;
const report = (error: unknown) => new Notice(error instanceof Error ? error.message : String(error));

export function noteSpaceMenu(host: SpaceHost) {
  return ViewPlugin.fromClass(class {
    menu?: SpaceMenu;
    destroy() { this.menu?.remove(); }
    update({view, transactions, docChanged, selectionSet, geometryChanged, viewportChanged}: ViewUpdate) {
      const file = fileOf(view);
      if (this.menu && (docChanged || file !== this.menu.file || view.state.readOnly ||
          (selectionSet && !this.menu.atCaret()))) this.menu.remove();
      if (docChanged && transactions.length === 1 && file?.extension === 'md' &&
          !view.compositionStarted && !view.state.readOnly && view.root.activeElement === view.contentDOM) {
        const target = spaceTarget(transactions[0], host.settings.taskPrefix);
        if (target) this.menu = new SpaceMenu(host, view, file, target, () => { this.menu = undefined; });
      } else if (geometryChanged || viewportChanged) this.menu?.place();
    }
  }, {
    eventHandlers: {
      keydown(event) { return this.menu?.key(event) ?? false; },
      compositionstart() { this.menu?.remove(); },
    },
  });
}

class SpaceMenu {
  private readonly root: HTMLElement;
  private readonly main: HTMLElement;
  private readonly tags: HTMLElement;
  private readonly time: HTMLButtonElement;
  private readonly tag: HTMLButtonElement;
  private readonly anchor: HTMLButtonElement;
  private readonly events = new AbortController();
  private timer?: number;
  private current?: HTMLButtonElement;
  private custom?: HTMLInputElement;
  private picking = false;
  private saving = false;

  constructor(private host: SpaceHost, private view: EditorView, readonly file: TFile,
    private target: SpaceTarget, private disposed: () => void) {
    const doc = view.dom.ownerDocument;
    this.root = doc.body.createDiv({cls: 'ecn-space-menu'});
    this.main = this.root.createDiv({cls: 'ecn-space-panel', attr: {role: 'menu', 'aria-label': t('Task', '任务')}});
    this.tags = this.root.createDiv({cls: 'ecn-space-panel ecn-space-tags', attr: {role: 'menu', 'aria-label': t('Labels', '标签')}});
    this.tags.hidden = true;
    this.anchor = this.root.createEl('button', {cls: 'ecn-space-anchor', attr: {type: 'button', tabindex: '-1', 'aria-hidden': 'true'}});
    const action = (icon: string, title: string) => {
      const button = this.button(this.main);
      setIcon(button.createSpan({cls: 'ecn-space-icon is-' + icon}), icon);
      button.createSpan({text: title});
      return button;
    };
    this.time = action('clock', t('Time', '时间'));
    this.tag = action('tag', t('Label', '标签'));
    this.time.setAttribute('aria-haspopup','dialog');
    this.tag.setAttribute('aria-haspopup','menu');
    this.tag.setAttribute('aria-expanded','false');
    this.time.onclick = () => { void this.openTime().catch(error => { this.cancel(); report(error); }); };
    this.tag.onclick = () => this.expand();
    this.time.onpointerenter = () => { if (!this.custom) this.collapse(); };
    this.tag.onpointerenter = e => {
      this.stopTimer();
      if (e.pointerType !== 'touch' && this.tags.hidden) this.timer = this.root.win.setTimeout(() => this.expand(), 110);
    };
    this.tag.onpointerleave = this.tags.onpointerleave = () => {
      this.stopTimer();
      if (!this.tags.hidden && !this.custom) this.timer = this.root.win.setTimeout(() => this.collapse(), 265);
    };
    this.tags.onpointerenter = () => this.stopTimer();
    this.root.onmousedown = e => { if (e.target !== this.custom) e.preventDefault(); };
    const {signal} = this.events;
    doc.addEventListener('pointerdown', e => {
      if (!this.root.contains(e.target as Node) && !this.inPicker(e.target)) this.finish(undefined, false);
    }, {capture: true, signal});
    doc.addEventListener('focusin', e => {
      if (e.target !== view.contentDOM && !this.root.contains(e.target as Node) && !this.inPicker(e.target)) this.finish(undefined, false);
    }, {signal});
    doc.addEventListener('scroll', e => {
      if (!this.root.contains(e.target as Node) && !this.inPicker(e.target)) this.place();
    }, {capture: true, signal});
    this.root.win.addEventListener('resize', () => this.place(), {signal});
    this.place();
  }

  private inPicker(el: EventTarget | null) { return this.anchor.popoverTargetElement?.contains(el as Node); }
  private get labels() { return this.host.settings.labels ?? defaultLabels(chinese); }
  private stopTimer() { this.root.win.clearTimeout(this.timer); }
  private button(parent: HTMLElement) {
    const button = parent.createEl('button', {cls: 'ecn-space-item', attr: {type: 'button', role: 'menuitem', tabindex: '-1'}});
    button.onpointermove = () => this.highlight();
    return button;
  }
  private highlight(button?: HTMLButtonElement) {
    this.current?.removeClass('is-active');
    this.current = button;
    if (button) {
      button.addClass('is-active');
      button.scrollIntoView({block:'nearest'});
    }
  }
  private collapse() {
    this.stopTimer();
    this.highlight();
    this.tag.setAttribute('aria-expanded','false');
    this.tags.hidden = true;
    this.tags.empty();
    this.custom = undefined;
  }
  private expand() {
    this.stopTimer();
    if (this.picking || !this.tags.hidden) return;
    this.highlight();
    const labels = this.labels;
    const active = noteLabels(this.target.task, labels, this.host.settings.taskPrefix)[0]?.label;
    for (const label of labels) {
      const button = this.button(this.tags);
      button.setAttribute('role', 'menuitemradio');
      button.setAttribute('aria-checked', String(label === active));
      applyLabelColor(button.createSpan({cls: 'ecn-space-dot'}), label);
      button.createSpan({text: label.name});
      if (label === active) setIcon(button.createSpan({cls: 'ecn-space-check'}), 'check');
      button.onclick = () => this.finish(label.name);
    }
    const add = this.button(this.tags);
    add.addClass('ecn-space-add');
    setIcon(add.createSpan(), 'plus');
    add.createSpan({text: t('Custom label', '自定义标签')});
    add.onclick = () => this.newLabel(add);
    this.tags.hidden = false;
    this.tag.setAttribute('aria-expanded','true');
    this.place();
  }
  private newLabel(add: HTMLButtonElement) {
    this.stopTimer();
    this.highlight();
    add.hidden = true;
    const row = this.tags.createDiv({cls:'ecn-space-new'});
    const field = this.custom = row.createEl('input', {type:'text', attr: {
      placeholder:t('Label name','标签名称'), 'aria-label':t('Custom label','自定义标签'), autocomplete:'off',
    }});
    const ok = row.createEl('button', {attr:{type:'button', 'aria-label':t('Add label','添加标签')}});
    setIcon(ok,'check');
    const submit = async () => {
      if (this.saving) return;
      const labels = this.labels;
      const label = quickLabel(field.value, labels);
      if (!label) {
        field.setCustomValidity(t('Invalid label name', '标签名不能为空或包含空格、特殊符号'));
        field.reportValidity();
        return;
      }
      if (!labels.includes(label)) {
        this.saving = true;
        try { await this.host.setLabels([...labels, label]); }
        catch (error) { report(error); return; }
        finally { this.saving = false; }
      }
      if (this.custom !== field || !this.root.isConnected) return;
      // A newly registered name may already be a plain tag on this line.
      // Only a click on the checked menu item should toggle it off.
      const active = noteLabels(this.target.task, this.labels, this.host.settings.taskPrefix)[0];
      this.finish(active?.label.name === label.name ? undefined : label.name);
    };
    ok.onclick = () => void submit();
    field.oninput = () => field.setCustomValidity('');
    field.onkeydown = event => {
      if (event.isComposing || event.keyCode === 229 || !['Escape','Enter'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Enter') void submit();
      else {
        this.custom = undefined;
        row.remove();
        add.hidden = false;
        this.view.focus();
        this.highlight(add);
      }
    };
    field.focus({preventScroll:true});
    field.scrollIntoView({block:'nearest'});
    this.place();
  }

  private async openTime() {
    if (this.picking || this.saving) return;
    this.collapse();
    this.picking = true;
    this.main.hidden = true;
    const {host, target, file, anchor} = this;
    const task = noteTasks(target.doc).get(target.task.line)!;
    const journal = !task.start && !task.end ? await host.store.journalDate(file) : undefined;
    if (!this.root.isConnected || !this.picking) return;
    const day = journal?.period === 'day' ? journal.day : dateKey(new Date());
    const current = task.start || task.end ? task : todoSchedule(day);
    pickTodoDate(this.root.doc.body, anchor, current, {settings: host.settings, schedule: () => host.store.entries()},
      {path: file.path, task}, choice => this.finish(choice), true);
  }

  atCaret() {
    const {selection} = this.view.state;
    return selection.ranges.length === 1 && selection.main.empty && selection.main.head === this.target.at + 1;
  }
  private finish(choice?: TodoSchedule | string, focus = true) {
    if (!this.root.isConnected) return;
    const {view, target, file} = this;
    const valid = this.atCaret() && !view.state.readOnly && fileOf(view) === file;
    this.remove();
    if (!valid) return;
    try {
      // Remove only the triggering space from the input history, so undoing
      // the label or schedule restores the original line exactly.
      view.dispatch({changes:{from:target.at, to:target.at + 1}, selection:{anchor:target.at},
        annotations:Transaction.addToHistory.of(false)});
      if (choice !== undefined && view.state.doc.eq(target.doc)) {
        const edit = spaceEdit(view.state, target.task.line, choice, this.labels, this.host.settings.taskPrefix,
          !!view.state.field(editorLivePreviewField, false));
        if (edit) view.dispatch(edit);
      }
    } catch (error) { report(error); }
    if (focus) view.focus();
  }
  private cancel() { this.finish(); }
  remove() {
    this.stopTimer();
    this.events.abort();
    this.disposed();
    const popup = this.anchor.popoverTargetElement;
    this.root.remove();
    if (popup?.matches(':popover-open')) (popup as HTMLElement).hidePopover();
  }

  key(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229 || this.view.compositionStarted || event.defaultPrevented) return false;
    const key = event.key;
    if (key === 'Escape') {
      if (this.tags.hidden) this.cancel();
      else this.collapse();
      return true;
    }
    if (key === 'Enter' && (!this.current || event.shiftKey)) { this.cancel(); return false; }
    if (this.picking || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return false;
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      this.stopTimer();
      const options = [...(this.tags.hidden ? this.main : this.tags).querySelectorAll<HTMLButtonElement>('.ecn-space-item')];
      const step = key === 'ArrowDown' ? 1 : -1;
      const at = this.current ? options.indexOf(this.current) : step > 0 ? -1 : 0;
      this.highlight(options[(at + step + options.length) % options.length]);
      return true;
    }
    if (key === 'ArrowLeft' && !this.tags.hidden) {
      this.collapse();
      this.highlight(this.tag);
      return true;
    }
    if ((key === 'ArrowRight' || key === 'Enter') && this.current === this.tag) {
      this.expand();
      this.highlight(this.tags.querySelector<HTMLButtonElement>('button')!);
      return true;
    }
    if (key === 'Enter' && this.current) { this.current.click(); return true; }
    return false;
  }

  place() {
    this.view.requestMeasure({
      key: this,
      read: view => this.root.isConnected ? view.coordsAtPos(this.target.at + 1, -1) : null,
      write: caret => {
        if (!this.root.isConnected) return;
        if (!caret) return this.remove();
        const {main, tags, root, anchor} = this;
        const {innerWidth: w, innerHeight: h} = root.win;
        const place = (el: HTMLElement, x: number, y: number) => {
          el.setCssProps({
            '--ecn-space-x': clamp(x, 8, Math.max(8, w - el.offsetWidth - 8)) + 'px',
            '--ecn-space-y': clamp(y, 8, Math.max(8, h - el.offsetHeight - 8)) + 'px',
          });
        };
        place(anchor, caret.left, caret.bottom);
        if (this.picking) return;
        const y = caret.bottom + 6 + main.offsetHeight > h - 8 ? caret.top - main.offsetHeight - 6 : caret.bottom + 6;
        place(main, caret.left - 8, y);
        if (tags.hidden) return;
        tags.style.removeProperty('--ecn-space-limit');
        const rect = main.getBoundingClientRect();
        const top = this.tag.getBoundingClientRect().top - 5;
        if (rect.right + 6 + tags.offsetWidth <= w - 8) place(tags, rect.right + 6, top);
        else if (rect.left - 6 - tags.offsetWidth >= 8) place(tags, rect.left - 6 - tags.offsetWidth, top);
        else {
          const below = h - rect.bottom >= rect.top;
          tags.setCssProps({'--ecn-space-limit': Math.max(44, (below ? h - rect.bottom : rect.top) - 14) + 'px'});
          place(tags, rect.left, below ? rect.bottom + 6 : rect.top - tags.offsetHeight - 6);
        }
      },
    });
  }
}
