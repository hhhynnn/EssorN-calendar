import type { MarkdownPostProcessorContext } from 'obsidian';
import { chinese } from '../labels.ts';
import { focusNoteLines, type FocusLine } from './journal.ts';

export function focusElement(doc: Document, line: FocusLine, plain: boolean) {
  const el = doc.createElement('span');
  el.className = 'ecn-focus-line';
  if (plain) el.classList.add('ecn-focus-plain');
  const add = (part: string, text: string) => {
    const span = doc.createElement('span');
    span.className = 'ecn-focus-' + part;
    span.textContent = text;
    el.appendChild(span);
  };
  add('range', line.range);
  el.append(' ');
  add('detail', line.detail);
  if (line.task) add('task', line.task);
  return el;
}

export function renderFocusNotes(el: HTMLElement, ctx: MarkdownPostProcessorContext) {
  if (!/[·•]|\d\s*[:：]\s*\d/.test(el.textContent ?? '')) return;
  const items = el.querySelectorAll<HTMLElement>('li[data-line]:not(.task-list-item), :scope > p');
  if (!items.length) return;
  const section = ctx.getSectionInfo(el);
  if (!section || !/[%％]/.test(section.text)) return;
  const rows = focusNoteLines(section.text, chinese);
  if (!rows.size) return;
  for (const item of items) {
    const first = section.lineStart + Number(item.dataset.line ?? 0);
    const body = item.querySelector(':scope > p') ?? item;
    if (body.querySelector(':scope > .ecn-focus-line')) continue;
    // Removing the space after "-" turns a list item into a paragraph
    // or a continuation of the previous item. Match each physical line.
    const lines: ChildNode[][] = [[]];
    for (const node of body.childNodes) {
      if (node.nodeName === 'UL' || node.nodeName === 'OL') break;
      if (node.nodeType === 1 && (node as Element).matches('.list-bullet, .list-collapse-indicator')) continue;
      if (node.nodeName === 'BR') lines.push([]);
      else lines.at(-1)!.push(node);
    }
    for (const [offset, nodes] of lines.entries()) {
      const row = rows.get(first + offset);
      if (!row || first + offset > section.lineEnd || !nodes.length) continue;
      // A theme with soft line breaks can merge several lines into one.
      if (nodes.map(n => n.textContent).join('').trim().includes('\n')) continue;
      const plain = item.tagName === 'P' || offset > 0;
      nodes[0].before(focusElement(el.ownerDocument, row, plain));
      for (const node of nodes) node.remove();
    }
  }
}
