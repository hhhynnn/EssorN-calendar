import { Notice, Platform, setIcon } from 'obsidian';
import { t } from './labels.ts';

export interface TaskMenuAction {
  title: string;
  icon?: string;
  color?: string;
  checked?: boolean;
  run: () => void;
}

interface TaskActions {
  status: (value: 'x' | ' ' | '-') => void;
  remove: () => void;
}

function taskCommands(actions: TaskActions, done = false) {
  return {
    complete: { title: t('Complete task', '完成任务'), icon: 'check', run: () => actions.status('x') },
    undo: { title: t('Undo completion', '取消完成'), icon: 'rotate-ccw', run: () => actions.status(' ') },
    cancel: { title: t('Cancel task', '取消任务'), icon: 'x', run: () => {
      if (done) new Notice(t('Undo completion before cancelling this task.', '请先取消完成状态，再取消任务。'));
      else actions.status('-');
    } },
    remove: { title: t('Delete task', '删除任务'), icon: 'trash', run: actions.remove },
  };
}

export function selectionActions(actions: TaskActions): TaskMenuAction[][] {
  const { complete, undo, cancel, remove } = taskCommands(actions);
  return [[complete, undo], [cancel, remove]];
}

export function taskActions(done: boolean, actions: TaskActions & { edit: () => void }): TaskMenuAction[] {
  const { complete, undo, cancel, remove } = taskCommands(actions, done);
  return [done ? undo : complete, cancel, remove,
    { title: t('Edit task', '编辑任务'), icon: 'pencil', run: actions.edit }];
}

const openMenus = new WeakMap<Document, () => void>();
const dismissedByPress = new WeakSet<PointerEvent>();

export function taskMenuBlocksPointer(doc: Document, event?: PointerEvent): boolean {
  return openMenus.has(doc) || (event !== undefined && dismissedByPress.has(event));
}

export function openTaskMenu(doc: Document, anchor: MouseEvent | HTMLElement, groups: TaskMenuAction[][],
  labels?: { title: string; headings: string[] }) {
  openMenus.get(doc)?.();
  const byMouse = 'clientX' in anchor;
  const win = doc.defaultView!;
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  const sheet = Platform.isPhone;
  const backdrop = sheet ? doc.body.createDiv({ cls: 'ecn-task-menu-backdrop' }) : undefined;
  const menu = doc.body.createDiv({ cls: 'ecn-task-menu', attr: { role: 'menu', 'aria-label': labels?.title ?? t('Task actions', '任务操作') } });
  if (labels && !byMouse) anchor.setAttribute('aria-expanded', 'true');
  if (sheet) {
    menu.addClass('is-sheet');
    menu.createDiv({ cls: 'ecn-task-menu-grabber', attr: { 'aria-hidden': 'true' } });
  }
  const close = (restoreFocus = false) => {
    if (listeners.signal.aborted) return;
    if (labels && !byMouse) anchor.setAttribute('aria-expanded', 'false');
    listeners.abort();
    openMenus.delete(doc);
    backdrop?.remove();
    if (restoreFocus && !byMouse && anchor.isConnected) anchor.focus({ preventScroll: true });
    if (sheet || win.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      menu.remove();
      return;
    }
    menu.inert = true;
    const style = win.getComputedStyle(menu);
    const animation = menu.animate([
      { opacity: style.opacity, transform: style.transform },
      { opacity: 0, transform: 'translateY(-2px) scale(.97)' },
    ], { duration: 120, easing: 'cubic-bezier(.16, 1, .3, 1)', fill: 'forwards' });
    const remove = () => menu.remove();
    void animation.finished.then(remove, remove);
  };
  openMenus.set(doc, close);
  const items: HTMLButtonElement[] = [];
  for (const [index, group] of groups.entries()) {
    if (!group.length) continue;
    const section = menu.createDiv({ cls: 'ecn-task-menu-group', attr: { role: 'group' } });
    const heading = labels?.headings[index];
    if (heading) {
      section.setAttribute('aria-label', heading);
      section.createDiv({ cls: 'ecn-task-menu-heading', text: heading });
    }
    for (const action of group) {
      const button = section.createEl('button', { type: 'button', cls: 'ecn-task-menu-item', attr: {
        role: action.checked === undefined ? 'menuitem' : 'menuitemcheckbox',
      } });
      button.tabIndex = -1;
      if (action.checked !== undefined) button.setAttribute('aria-checked', String(action.checked));
      if (action.color) button.createSpan({ cls: 'ecn-task-menu-dot' }).style.backgroundColor = action.color;
      if (action.icon) setIcon(button.createSpan({ cls: 'ecn-task-menu-icon', attr: { 'aria-hidden': 'true' } }), action.icon);
      button.createSpan({ cls: 'ecn-task-menu-label', text: action.title });
      button.addEventListener('click', () => { close(true); action.run(); });
      items.push(button);
    }
  }
  if (!sheet) {
    const point = byMouse ? { x: anchor.clientX, y: anchor.clientY } : anchor.getBoundingClientRect();
    const x = point.x;
    const y = byMouse ? point.y : anchor.getBoundingClientRect().bottom;
    const padding = 8;
    const { height, width } = menu.getBoundingClientRect();
    menu.style.left = `${x + width > win.innerWidth - padding ? Math.max(padding, x - width) : x}px`;
    menu.style.top = `${y + height > win.innerHeight - padding ? Math.max(padding, y - height) : y}px`;
  }
  if (!byMouse) items[0]?.focus();
  doc.addEventListener('pointerdown', (event) => {
    if (menu.contains(event.target as Node)) return;
    if (labels && !byMouse && anchor.contains(event.target as Node)) return;
    dismissedByPress.add(event);
    close();
  }, { ...options, capture: true });
  doc.addEventListener('keydown', (event) => {
    const key = event.key;
    if (key === 'Escape' || key === 'Tab') {
      if (key === 'Escape') event.preventDefault();
      close(true);
      return;
    }
    if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Home' && key !== 'End') return;
    event.preventDefault();
    const current = items.indexOf(doc.activeElement as HTMLButtonElement);
    let next = 0;
    if (key === 'End' || (key === 'ArrowUp' && current < 0)) next = items.length - 1;
    else if (key === 'ArrowUp') next = (current + items.length - 1) % items.length;
    else if (key === 'ArrowDown') next = (current + 1) % items.length;
    items[next]?.focus();
  }, options);
  win.addEventListener('blur', () => close(), options);
  return () => close();
}
