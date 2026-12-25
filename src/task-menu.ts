import { Platform, setIcon, type App } from 'obsidian';
import type { TaskStore } from './store.ts';
import type { Entry } from './layout.ts';
import { t } from './labels.ts';
import { pomodoroIcon } from './sidebar.ts';

export interface TaskMenuAction {
  title: string;
  icon?: string;
  color?: string;
  detail?: string;
  tooltip?: string;
  disabled?: boolean;
  checked?: boolean;
  run: () => void;
}

interface TaskActions {
  status: (value: 'x' | ' ') => void;
  remove: () => void;
  unassign?: () => void;
}

function taskCommands(actions: TaskActions) {
  return {
    complete: { title: t('Complete task', '完成任务'), icon: 'check', run: () => actions.status('x') },
    undo: { title: t('Undo completion', '取消完成'), icon: 'rotate-ccw', run: () => actions.status(' ') },
    removal: actions.unassign ? [
      { title: t('Cancel subtask', '取消子任务'), icon: 'x', run: actions.unassign },
      { title: t('Delete main task', '删除主任务'), icon: 'trash', run: actions.remove },
    ] : [{ title: t('Delete task', '删除任务'), icon: 'trash', run: actions.remove }],
  };
}

export function selectionActions(actions: TaskActions): TaskMenuAction[][] {
  const { complete, undo, removal } = taskCommands(actions);
  return [[complete, undo], removal];
}

export function taskActions(done: boolean, actions: TaskActions & { edit: () => void }): TaskMenuAction[] {
  const { complete, undo, removal } = taskCommands(actions);
  return [
    done ? undo : actions.unassign ? { ...complete, title: t('Complete time block', '完成时段') } : complete,
    ...removal,
    { title: actions.unassign ? t('Edit time block', '编辑时段') : t('Edit task', '编辑任务'), icon: 'pencil', run: actions.edit },
  ];
}

export function openSourceAction(run: () => void): TaskMenuAction {
  return { title: t('Open source document', '打开所在文档'), icon: 'file-input', run };
}

export function linkPomodoroAction(run: () => void): TaskMenuAction {
  return { title: t('Link to Pomodoro', '关联番茄钟'), icon: pomodoroIcon, run };
}

export function linkDocumentAction(app: App, store: TaskStore,
  entry: Entry, perform: (operation: () => Promise<void>) => void): TaskMenuAction {
  // Freeze the target when the menu opens. A sidebar click can move the focus.
  const file = app.workspace.getActiveFile();
  const linked = file && store.hasDocument(entry, file);
  const name = file?.extension === 'md' ? file.basename : file?.name;
  return {
    title: linked ? t('Current document linked', '已关联当前文档') : t('Link current document', '关联当前文档'),
    detail: name ?? t('Open a document first', '请先打开文档'), tooltip: file?.path,
    icon: linked ? 'check' : 'link', disabled: !file || !!linked,
    run: () => {
      if (!file || linked) return;
      perform(async () => { await store.linkDocument(entry, file); });
    },
  };
}

const openMenus = new WeakMap<Document, () => void>();
const dismissedByPress = new WeakSet<PointerEvent>();

export function taskMenuBlocksPointer(doc: Document, event?: PointerEvent): boolean {
  return openMenus.has(doc) || (event !== undefined && dismissedByPress.has(event));
}

// A press that dismisses either menu must not also create a task underneath it.
export function trackTaskMenu(doc: Document, menu: HTMLElement, close: () => void, signal: AbortSignal, trigger?: HTMLElement) {
  openMenus.get(doc)?.();
  openMenus.set(doc, close);
  signal.addEventListener('abort', () => openMenus.delete(doc), { once: true });
  doc.addEventListener('pointerdown', event => {
    const target = event.target as Node;
    if (menu.contains(target) || trigger?.contains(target)) return;
    dismissedByPress.add(event);
    close();
  }, { signal, capture: true });
  doc.defaultView!.addEventListener('blur', () => close(), { signal });
}

export function openTaskMenu(doc: Document, anchor: MouseEvent | HTMLElement, groups: TaskMenuAction[][]) {
  const byMouse = 'clientX' in anchor;
  const win = doc.defaultView!;
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  const sheet = Platform.isPhone;
  const backdrop = sheet ? doc.body.createDiv({ cls: 'ecn-task-menu-backdrop' }) : undefined;
  const menu = doc.body.createDiv({ cls: 'ecn-task-menu', attr: { role: 'menu', 'aria-label': t('Task actions', '任务操作') } });
  if (sheet) {
    menu.addClass('is-sheet');
    menu.createDiv({ cls: 'ecn-task-menu-grabber', attr: { 'aria-hidden': 'true' } });
  }
  const close = (restoreFocus = false) => {
    if (listeners.signal.aborted) return;
    listeners.abort();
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
  trackTaskMenu(doc, menu, close, listeners.signal);
  const items: HTMLButtonElement[] = [];
  for (const group of groups) {
    if (!group.length) continue;
    const section = menu.createDiv({ cls: 'ecn-task-menu-group', attr: { role: 'group' } });
    for (const action of group) {
      const button = section.createEl('button', { type: 'button', cls: 'ecn-task-menu-item', attr: {
        role: action.checked === undefined ? 'menuitem' : 'menuitemcheckbox',
      } });
      button.tabIndex = -1;
      if (action.checked !== undefined) button.setAttribute('aria-checked', String(action.checked));
      if (action.color) button.createSpan({ cls: 'ecn-task-menu-dot' }).style.backgroundColor = action.color;
      if (action.icon) setIcon(button.createSpan({ cls: 'ecn-task-menu-icon', attr: { 'aria-hidden': 'true' } }), action.icon);
      const label = button.createSpan({ cls: 'ecn-task-menu-label', text: action.title });
      if (action.detail) {
        button.addClass('has-detail');
        label.createSpan({ cls: 'ecn-task-menu-detail', text: action.detail });
        button.title = action.tooltip ?? action.detail;
      }
      if (action.disabled) { button.disabled = true; continue; }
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
  return () => close();
}
