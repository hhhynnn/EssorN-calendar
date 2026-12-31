import { Notice, setIcon } from 'obsidian';
import { t } from './labels.ts';
import type { Entry } from './layout.ts';
import type { Task } from './markdown.ts';
import type { TaskStore } from './store.ts';
import { taskDocuments } from './task-documents.ts';

export function documentCount(parent: HTMLElement, task: Task) {
  const count = taskDocuments(task).length;
  if (!count) return;
  parent.addClass('ecn-has-documents');
  const badge = parent.createSpan({ cls: 'ecn-doc-count', attr: {
    'aria-label': t('Linked documents', '关联文档') + ' · ' + count,
  } });
  setIcon(badge.createSpan(), 'link');
  badge.createSpan({text: String(count)});
}

// Removals stay in the task draft until Save. Opening a chip uses the same
// unsaved-changes prompt as clicking outside the editor.
export function documentChips(parent: HTMLElement, store: TaskStore, entry: Entry,
  navigate: (open: () => void) => void, initial: string[] = []) {
  const removed = [...initial];
  const box = parent.createDiv({cls: 'ecn-documents'});
  const draw = (current: Entry) => {
    box.empty();
    const links = taskDocuments(current.task).filter(path => !removed.includes(path));
    box.hidden = !links.length;
    if (!links.length) return;
    box.createDiv({ cls: 'ecn-doc-heading', text: t('Linked documents', '关联文档') + ' ' + links.length });
    const list = box.createDiv({ cls: 'ecn-doc-list' });
    const items = links.map(path => {
      const file = store.documentFile(current, path);
      const name = file ? (file.extension === 'md' ? file.basename : file.name) : path.split('/').at(-1)!;
      return { path, file, name };
    });
    for (const { path, file, name } of items) {
      const chip = list.createSpan({cls: 'ecn-doc-chip'});
      const full = file?.path ?? path;
      const label = items.some(item => item.path !== path && item.name === name) ? full : name;
      const title = file ? full : t(`Document “${path}” not found.`, `找不到文档「${path}」。`);
      const open = chip.createEl('button', {cls: 'ecn-doc-open', attr: {type: 'button', title}});
      setIcon(open.createSpan(), file ? 'file-text' : 'file-question');
      open.createSpan({cls: 'ecn-doc-name', text: label});
      open.disabled = !file;
      open.onclick = () => navigate(() => {
        void store.openDocument(current, path).catch(error => new Notice(error instanceof Error ? error.message : String(error)));
      });
      const unlink = t(`Unlink “${full}”`, `解除与「${full}」的关联`);
      const remove = chip.createEl('button', { cls: 'ecn-doc-unlink', attr: {type: 'button', title: unlink, 'aria-label': unlink} });
      setIcon(remove, 'x');
      remove.onclick = () => { removed.push(path); draw(current); };
    }
  };
  draw(entry);
  return { removed, saved(current: Entry) { removed.length = 0; draw(current); } };
}
