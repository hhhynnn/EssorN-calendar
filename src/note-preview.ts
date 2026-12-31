import { foldEffect, foldedRanges, unfoldEffect } from '@codemirror/language';
import { EditorState, Prec, StateEffect, type Range, type Text } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, WidgetType, type ViewUpdate } from '@codemirror/view';
import { editorInfoField, editorLivePreviewField } from 'obsidian';
import { chinese, t } from './labels.ts';
import { focusNoteLines, type FocusLine } from './pomodoro/journal.ts';
import { focusElement } from './pomodoro/note.ts';
import { afterTask, isDone, type Task } from './markdown.ts';
import { continueNoteTask, descriptionStart, insertDescription, lastTaskLine, noteMetadata, noteParts, noteTasks, scheduleChange, titleBounds, type NotePart } from './note-agenda.ts';
import { completedHint, noteButton, openNotePart, type NoteHost } from './note-render.ts';
import { noteSpaceMenu, type SpaceHost } from './note-space-menu.ts';

function previewPath(state: EditorState) {
  if (!state.field(editorLivePreviewField, false)) return;
  const file = state.field(editorInfoField, false)?.file;
  return file?.extension === 'md' ? file.path : undefined;
}

function folded(state: EditorState, task: Task) {
  const start = state.doc.line(task.line + 1).from;
  const end = state.doc.line(afterTask(task)).to;
  let range: {from:number; to:number} | undefined;
  foldedRanges(state).between(start, end, (from, to) => {
    if (from >= start && to > end) range = {from, to};
  });
  return range;
}

function toggleChildren(view: EditorView, task: Task) {
  const { state } = view;
  const current = folded(state, task);
  if (current) return view.dispatch({ effects: unfoldEffect.of(current) });
  const from = state.doc.line(afterTask(task)).to;
  const to = state.doc.line(lastTaskLine(task) + 1).to;
  if (from >= to) return;
  const inside = state.selection.ranges.some(range => range.to > from && range.from <= to);
  view.dispatch({ effects: foldEffect.of({from, to}), selection: inside ? {anchor: from} : undefined });
}

class NoteWidget extends WidgetType {
  constructor(private host: NoteHost, private path: string, private line: number, private part: NotePart,
    private closed: boolean, private completed: string) { super(); }

  eq(other: NoteWidget) {
    return this.path === other.path && this.line === other.line && this.closed === other.closed &&
      this.completed === other.completed && this.part.kind === other.part.kind &&
      this.part.detail === other.part.detail && this.part.label === other.part.label;
  }

  toDOM(view: EditorView) {
    const btn = noteButton(view.dom.ownerDocument, this.part, this.closed, this.completed, anchor => {
      const { state } = view;
      const task = noteTasks(state.doc).get(this.line);
      if (!task || previewPath(state) !== this.path) return;
      if (this.part.kind === 'children') return toggleChildren(view, task);
      if (state.readOnly && this.part.kind !== 'document') return;
      openNotePart(this.host, anchor, this.part, this.path, task, choice => {
        if (view.state.doc !== state.doc || view.state.readOnly || previewPath(view.state) !== this.path) {
          throw new Error(t('The note changed. Pick the time again.', '笔记已变化，请重新选择时间。'));
        }
        const change = scheduleChange(state.doc.toString(), task, choice, this.host.settings.taskPrefix);
        if (change) view.dispatch({changes: change, userEvent: 'input.essorn.schedule'});
        view.focus();
      });
    });
    btn.tabIndex = -1;
    return btn;
  }

  destroy(dom: HTMLElement) {
    const picker = (dom as HTMLButtonElement).popoverTargetElement;
    if (picker?.matches(':popover-open')) (picker as HTMLElement).hidePopover();
  }
}

const revealField = StateEffect.define<number>();

const focusCache = new WeakMap<Text, Map<number, FocusLine>>();

class FocusWidget extends WidgetType {
  constructor(private line: FocusLine, private plain: boolean) { super(); }
  eq(other: FocusWidget) {
    return this.plain === other.plain && this.line.range === other.line.range &&
      this.line.detail === other.line.detail && this.line.task === other.line.task;
  }
  get lineBreaks() { return this.line.task ? 1 : 0; }
  toDOM(view: EditorView) {
    const el = focusElement(view.dom.ownerDocument, this.line, this.plain);
    el.addEventListener('mousedown', event => {
      if (event.button || event.shiftKey || event.ctrlKey || event.metaKey || view.state.readOnly) return;
      event.preventDefault();
      const anchor = view.posAtDOM(el);
      view.dispatch({ selection: { anchor }, userEvent: 'select.pointer' });
      view.focus();
    });
    return el;
  }
}

function decorate(view: EditorView, host: NoteHost, typing?: number, revealed?: number) {
  const { state } = view;
  const path = previewPath(state);
  if (!path) return Decoration.none;
  const decorations: Range<Decoration>[] = [];
  let tasks: Map<number, Task> | undefined;
  const markers = new Map<number, number>();
  let last = 0;
  for (const range of view.visibleRanges) {
    const end = state.doc.lineAt(range.to).number;
    for (let number = Math.max(last + 1, state.doc.lineAt(range.from).number); number <= end; number++) {
      last = number;
      const line = state.doc.line(number);
      if (/[%％]/.test(line.text) && /^[ \u200b\u3000]{0,3}[-*+－＊＋]/.test(line.text) &&
          /[·•]|ec-focus/.test(line.text)) {
        let rows = focusCache.get(state.doc);
        if (!rows) {
          rows = focusNoteLines(state.doc.toString(), chinese);
          focusCache.set(state.doc, rows);
        }
        const focus = rows.get(number - 1);
        if (focus) {
          if (!state.selection.ranges.some(r => r.from <= line.to && r.to >= line.from)) {
            const prefix = /^ {0,3}[-*+][ \t]+/.exec(line.text)?.[0] ?? '';
            const widget = new FocusWidget(focus, !prefix);
            decorations.push(Decoration.replace({ widget }).range(line.from + prefix.length, line.to));
          }
          continue;
        }
      }
      if (!line.text.includes('//') && !noteMetadata.test(line.text)) continue;
      if (!tasks) {
        tasks = noteTasks(state.doc, descriptionStart(state.doc, number - 1), state.doc.lineAt(view.viewport.to).number - 1);
        for (const item of tasks.values()) {
          item.continuationSource?.lines.forEach(({ marker }, i) => {
            if (marker !== undefined) markers.set(item.line + i + 2, marker);
          });
        }
      }
      const marker = markers.get(number);
      if (marker !== undefined) {
        const from = line.from + marker;
        const end = line.from + line.text.trimEnd().length;
        const body = from + 2 + Number(end > from + 2 && line.text[marker + 2] === ' ');
        decorations.push(Decoration.line({ class: 'ecn-desc-line' }).range(line.from));
        decorations.push(Decoration.mark({ class: 'ecn-desc-marker' }).range(from, body));
        if (body < end) decorations.push(Decoration.mark({ class: 'ecn-desc-body' }).range(body, end));
        continue;
      }
      const task = tasks.get(number - 1);
      if (!task) continue;
      const parts = noteParts(task);
      if (!parts.length) continue;
      const completed = completedHint(parts);
      const attributes = completed ? {title: completed} : undefined;
      decorations.push(Decoration.line({ class: 'ecn-note-line', attributes }).range(line.from));
      if (isDone(task.status)) {
        const {from, to} = titleBounds(task);
        if (from < to) decorations.push(Decoration.mark({class: 'ecn-note-finished'}).range(line.from + from, line.from + to));
      }
      for (const part of parts) {
        const from = line.from + part.from, to = line.from + part.to;
        // Never hide a caret, a search selection endpoint, or a date being typed.
        // In particular, editing the title must not expand any metadata.
        const inside = (pos: number) => pos > from && pos < to;
        const enteringTime = typing !== undefined && typing > to && typing <= line.to &&
          /^[ \t]+\d{1,2}:?\d{0,2}$/.test(line.text.slice(part.to, typing - line.from));
        if (revealed === from || typing === to || enteringTime ||
            state.selection.ranges.some(r => inside(r.anchor) || inside(r.head))) continue;
        const closed = part.kind === 'children' && !!folded(state, task);
        const widget = part.label ? new NoteWidget(host, path, task.line, part, closed, completed) : undefined;
        decorations.push(Decoration.replace({ widget, inclusive: false, noteField: true }).range(from, to));
      }
    }
  }
  return Decoration.set(decorations, true);
}

export function notePreview(host: SpaceHost) {
  const plugin = ViewPlugin.fromClass(class {
    decorations = Decoration.none;
    private typing?: number;
    private revealed?: number;
    private readonly resize: ResizeObserver;
    constructor(view: EditorView) {
      this.decorations = decorate(view, host);
      // A newly opened tab may still have zero width during its first CodeMirror measurement.
      this.resize = new ResizeObserver(() => this.alignDescriptions(view));
      this.resize.observe(view.contentDOM);
    }
    destroy() { this.resize.disconnect(); }
    docViewUpdate(view: EditorView) { this.alignDescriptions(view); }

    // The theme controls the list indentation, including tabs and nesting.
    // Align wrapped lines with the first character after //, not with the checkbox.
    private alignDescriptions(view: EditorView) {
      if (!this.decorations.size) return;
      view.requestMeasure({
        key: this,
        read: () => {
          const updates: { line: HTMLElement; indent: string }[] = [];
          for (const line of view.contentDOM.querySelectorAll<HTMLElement>('.ecn-desc-line')) {
            const marker = line.querySelector('.ecn-desc-marker');
            if (!marker) continue;
            const width = marker.getBoundingClientRect().right - line.getBoundingClientRect().left;
            const indent = width + 'px';
            if (width > 0 && line.style.getPropertyValue('--ecn-desc-indent') !== indent) updates.push({line, indent});
          }
          return updates;
        },
        write: updates => {
          for (const {line, indent} of updates) line.style.setProperty('--ecn-desc-indent', indent);
        },
      });
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.selectionSet) {
        this.revealed = undefined;
        this.typing = update.transactions.some(tr => tr.docChanged && (tr.isUserEvent('input.type') || tr.isUserEvent('delete'))) ?
          update.state.selection.main.head : undefined;
      }
      for (const tr of update.transactions) for (const effect of tr.effects) {
        if (effect.is(revealField)) this.revealed = effect.value;
      }
      if (this.revealed !== undefined || update.docChanged || update.selectionSet || update.viewportChanged ||
          previewPath(update.startState) !== previewPath(update.state) ||
          foldedRanges(update.startState) !== foldedRanges(update.state)) {
        this.decorations = decorate(update.view, host, this.typing, this.revealed);
      }
      if (update.geometryChanged) this.alignDescriptions(update.view);
    }
  }, {
    decorations: p => p.decorations,
    eventHandlers: {
      // Do not make hidden text atomic: a single Backspace would then erase
      // the whole schedule. Reveal just this field before destructive edits.
      keydown(event, view) {
        if (event.key === 'Enter' && event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey &&
            !event.defaultPrevented && !event.isComposing && !view.composing &&
            view.state.field(editorInfoField, false)?.file?.extension === 'md') {
          const change = insertDescription(view.state);
          if (!change) return false;
          view.dispatch(change);
          return true;
        }
        if (event.key !== 'Backspace' && event.key !== 'Delete') return false;
        const { selection, readOnly } = view.state;
        if (readOnly || view.composing || event.isComposing || event.ctrlKey || event.metaKey ||
            event.shiftKey || event.altKey || selection.ranges.length !== 1 || !selection.main.empty) return false;
        const at = selection.main.head;
        let reveal: number | undefined;
        this.decorations.between(at, at, (from, to, decoration) => {
          if ((decoration.spec as { noteField?: boolean }).noteField && (event.key === 'Backspace' ? to === at : from === at)) reveal = from;
        });
        if (reveal === undefined) return false;
        view.dispatch({effects: revealField.of(reveal)});
        return true;
      },
    },
  });
  return [Prec.highest(noteSpaceMenu(host)), Prec.highest(plugin),
    EditorState.transactionFilter.of(tr => previewPath(tr.startState) ? continueNoteTask(tr) : tr)];
}
