import { Notice, setIcon, type App, type MarkdownPostProcessorContext, type MarkdownRenderChild } from 'obsidian';
import { t } from './labels.ts';
import { parseTasks, type Task } from './markdown.ts';
import { noteParts, type NotePart, type NoteSchedule } from './note-agenda.ts';
import type { Settings } from './settings.ts';
import { slotOn } from './slots.ts';
import type { TaskStore } from './store.ts';
import { pickTodoDate, TaskRangeDialog } from './task-date-picker.ts';
import { editTodo, endsAtMidnight, sameSchedule } from './todos.ts';

// Obsidian wraps the checkbox and its description in a paragraph in loose lists.
export const noteCheckbox = ':is(li.task-list-item, li.task-list-item > p) > input.task-list-item-checkbox[data-line]';

export interface NoteHost { app: App; store: TaskStore; settings: Settings }

export function completedHint(parts: NotePart[]) {
  const completed = parts.find(part => part.kind === 'completion');
  return completed ? t('Completed on ', '完成于 ') + completed.detail : '';
}

function errorNotice(error: unknown) {
  new Notice(error instanceof Error ? error.message : String(error));
}

function content(el: HTMLElement, icon: string, label: string) {
  setIcon(el.createSpan({ cls: 'ecn-note-icon' }), icon);
  el.createSpan({ cls: 'ecn-note-label', text: label });
}

export function noteButton(doc: Document, part: NotePart, folded: boolean, completed: string,
  run: (anchor: HTMLButtonElement) => void) {
  const { kind, label, detail } = part;
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = 'ecn-note-chip ecn-note-' + kind;
  const icon = kind === 'document' ? 'file-text' : kind === 'children' ? 'chevron-down' :
    kind === 'date' ? 'calendar-days' : 'clock';
  content(btn, icon, label);
  const hint = kind === 'children' ? t('Subtasks ', '子任务 ') + label :
    kind === 'document' || !completed ? detail : detail + '\n' + completed;
  btn.title = hint;
  btn.setAttribute('aria-label', hint);
  if (kind === 'children') btn.setAttribute('aria-expanded', String(!folded));
  btn.onmousedown = event => event.preventDefault();
  btn.onclick = event => {
    event.stopPropagation();
    event.preventDefault();
    run(btn);
  };
  return btn;
}

export function openNotePart(host: NoteHost, anchor: HTMLButtonElement, part: NotePart, path: string,
  task: Task, save?: (choice: NoteSchedule) => void) {
  const { store, settings } = host;
  const entry = { task, path };
  if (part.kind === 'document') {
    void store.openDocument(entry, part.detail).catch(errorNotice);
    return;
  }
  if (anchor.popoverTargetElement) {
    (anchor.popoverTargetElement as HTMLElement).hidePopover();
    return;
  }
  const source = { settings, schedule: () => store.entries() };
  if (part.kind === 'slot') {
    const slot = slotOn(task, part.detail);
    if (slot) new TaskRangeDialog(host.app, slot, source, {...entry, slot}, range => {
      if (!anchor.isConnected) return;
      if (!save) void store.placeAllDay({...entry, slot}, slot.date, range).catch(errorNotice);
      else try { save({slot: slot.date, range}); } catch (error) { errorNotice(error); }
    }).open();
    return;
  }
  const timed = task.start?.minute != null && task.end?.minute != null &&
    (task.start.date === task.end.date || endsAtMidnight(task));
  pickTodoDate(anchor.ownerDocument.body, anchor, task, source, entry, choice => {
    if (!choice || sameSchedule(choice, task)) return;
    if (save) {
      try { save(choice); } catch (error) { errorNotice(error); }
    } else void store.edit(entry, editTodo(task, undefined, choice)).catch(errorNotice);
  }, timed);
}

// Work only on the task's own text, never the subtree or arbitrary links in
// its title. Obsidian already removes %% comments when rendering Markdown.
function replaceText(row: HTMLElement, raw: string, replacement?: HTMLElement) {
  const walker = row.ownerDocument.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    const text = walker.currentNode as Text;
    if (text.parentElement?.closest('li') !== row || text.parentElement.closest('code, a, .ecn-note-chip, .ecn-desc-read')) continue;
    if (text.data.includes(raw)) nodes.push(text);
  }
  const match = nodes.at(-1);
  if (!match) return;
  const field = match.splitText(match.data.lastIndexOf(raw));
  field.splitText(raw.length);
  if (replacement) field.replaceWith(replacement);
  else field.remove();
}

function readingLink(row: HTMLElement, part: NotePart) {
  const link = [...row.querySelectorAll<HTMLAnchorElement>('a.internal-link:not(.ecn-note-chip)')].reverse()
    .find(a => a.closest('li') === row && !a.closest('.ecn-desc-read') && (a.dataset.href === part.detail || a.getAttribute('href') === part.detail));
  if (!link) return;
  link.classList.add('ecn-note-chip', 'ecn-note-document');
  link.title = part.detail;
  link.replaceChildren();
  content(link, 'file-text', part.label);
}

function readingChildren(row: HTMLElement, part: NotePart, child: MarkdownRenderChild) {
  const list = row.querySelector<HTMLElement>(':scope > ul, :scope > ol');
  if (!list || !part.label) return;
  const folded = () => row.classList.contains('is-collapsed') || list.hidden;
  const btn = noteButton(row.ownerDocument, part, folded(), '', () => {
    const toggle = row.querySelector<HTMLElement>(':scope > .list-collapse-indicator');
    if (toggle) toggle.click();
    else list.hidden = !list.hidden;
    btn.setAttribute('aria-expanded', String(!folded()));
  });
  const br = row.querySelector(':scope > br, :scope > p:first-of-type > br');
  (br ?? list).before(btn);
  const observer = new MutationObserver(() => btn.setAttribute('aria-expanded', String(!folded())));
  observer.observe(row, { attributes: true, attributeFilter: ['class'] });
  child.register(() => observer.disconnect());
}

// Preserve native links, emphasis and inline code. A soft line break may be
// a newline inside a text node when Strict line breaks is enabled.
function readingDescriptions(check: HTMLInputElement, task: Task) {
  const lines = task.continuationSource?.lines;
  if (!lines?.some(line => line.marker !== undefined)) return;
  const doc = check.ownerDocument;
  const breaks: HTMLElement[] = [];
  for (let node = check.nextSibling; node && breaks.length < lines.length; node = node.nextSibling) {
    if (node.nodeName === 'UL' || node.nodeName === 'OL') break;
    if (node.nodeName === 'BR') { breaks.push(node as HTMLElement); continue; }
    if (node.nodeType !== Node.TEXT_NODE) continue;
    const text = node as Text;
    const offset = text.data.indexOf('\n', node.previousSibling?.nodeName === 'BR' ? 1 : 0);
    if (offset < 0 || !text.data.slice(offset + 1).trim()) continue;
    if (lines[breaks.length].marker === undefined || !/^\n[ \t]*\/\//.test(text.data.slice(offset))) continue;
    text.splitText(offset).before(doc.createElement('br'));
  }
  lines.forEach(({marker}, i) => {
    const br = breaks[i];
    const head = br?.nextSibling;
    if (marker === undefined || !head || head.nodeType !== Node.TEXT_NODE) return;
    const text = head as Text;
    const prefix = /^\s*\/\/[ \t]?/.exec(text.data);
    if (!prefix) return;
    text.deleteData(0, prefix[0].length);
    const line = doc.createElement('span');
    line.className = 'ecn-desc-read';
    line.createSpan({ cls: 'ecn-desc-marker', text: '//' });
    const body = line.createSpan({ cls: 'ecn-desc-body' });
    br.classList.add('ecn-desc-break');
    br.after(line);
    while (line.nextSibling) {
      const node = line.nextSibling;
      if (node.nodeName === 'BR' || node.nodeName === 'UL' || node.nodeName === 'OL') break;
      if (node.nodeType === Node.TEXT_NODE) {
        const t = node as Text;
        const end = t.data.indexOf('\n');
        if (end === 0) break;
        if (end > 0) t.splitText(end);
      }
      body.appendChild(node);
    }
  });
}

export function renderNoteAgenda(el: HTMLElement, ctx: MarkdownPostProcessorContext, host: NoteHost, child: MarkdownRenderChild) {
  const section = ctx.getSectionInfo(el);
  if (!section) return;
  const tasks = new Map(parseTasks(section.text).map(task => [task.line, task]));
  for (const check of el.querySelectorAll<HTMLInputElement>(noteCheckbox)) {
    const row = check.closest('li')!;
    if (row.classList.contains('ecn-note-line')) continue;
    const line = section.lineStart + Number(check.dataset.line);
    const task = tasks.get(line);
    if (!task || line > section.lineEnd) continue;
    readingDescriptions(check, task);
    const parts = noteParts(task);
    if (!parts.length && !row.querySelector(':scope > .ecn-desc-read, :scope > p > .ecn-desc-read')) continue;
    row.classList.add('ecn-note-line');
    const completed = completedHint(parts);
    if (completed) check.title = completed;
    for (const part of parts) {
      if (part.kind === 'parentTitle') continue; // Markdown already hides the comment.
      if (part.kind === 'document') readingLink(row, part);
      else if (part.kind === 'children') readingChildren(row, part, child);
      else {
        const btn = part.kind === 'completion' ? undefined : noteButton(el.ownerDocument, part, false, completed,
          anchor => openNotePart(host, anchor, part, ctx.sourcePath, task));
        if (part.kind === 'slot' && btn) {
          const end = row.querySelector(':scope > br, :scope > p:first-of-type > br, :scope > ul, :scope > ol');
          if (end) end.before(btn);
          else check.parentElement!.append(btn);
        } else replaceText(row, task.raw.slice(part.from, part.to), btn);
      }
    }
  }
}
