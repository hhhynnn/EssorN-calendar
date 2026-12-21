import { Menu, Scope, setIcon } from 'obsidian';
import type { App } from 'obsidian';
import { language, t } from './labels.ts';
import { taskKey } from './layout.ts';
import type { Entry } from './layout.ts';
import { editorTaskDescription, taskTags } from './markdown.ts';
import { withMonthModifier } from './month.ts';
import { pickTodoDate } from './task-date-picker.ts';
import { calendarDate, clock, dateKey } from './time.ts';
import type { DateKey } from './time.ts';
import { groupTodos, todoDateField, todoGroups, todoText } from './todos.ts';
import type { Todo, TodoGroup } from './todos.ts';

interface TodoActions {
  entries: () => Iterable<Entry>;
  title: (entry: Entry) => string;
  prefix?: string;
  add: (title: string, date: DateKey | null) => Promise<boolean>;
  edit: (entry: Entry, title: string | undefined, date: DateKey | null, complete: boolean) => Promise<void>;
  complete: (entry: Entry) => Promise<boolean>;
  open: (entry: Entry) => void;
  menu: (entry: Entry, event: MouseEvent) => void;
}

const headings = {
  overdue: t('Overdue', '已逾期'), today: t('Today', '今天'),
  later: t('Later', '以后'), undated: t('No date', '未安排日期'),
};
const dateLabel = new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric' });
const fullDateLabel = new Intl.DateTimeFormat(language, { year: 'numeric', month: 'short', day: 'numeric' });

export function renderMonthTodos(app: App, panel: HTMLElement, actions: TodoActions, collapsed: Set<TodoGroup>) {
  const section = panel.createDiv({ cls: 'ecn-todos' });
  const header = section.createDiv({ cls: 'ecn-todo-head' });
  header.createEl('h3', { text: t('All tasks', '全部待办') });
  const total = header.createSpan({ cls: 'ecn-todo-total', attr: { 'aria-live': 'polite' } });
  const list = section.createDiv({ cls: 'ecn-todo-list' });
  const setLinkMode = (active: boolean) => list.classList.toggle('is-link-mode', active);
  const syncModifier = (event: PointerEvent) => setLinkMode(withMonthModifier(event));
  list.addEventListener('pointerover', syncModifier);
  list.addEventListener('pointermove', syncModifier);
  list.addEventListener('pointerleave', () => setLinkMode(false));

  // Obsidian can handle Mod+Enter before a textarea receives the DOM keydown.
  let shortcut: { editor: HTMLTextAreaElement; scope: Scope } | undefined;
  function releaseShortcut(editor?: HTMLTextAreaElement) {
    if (!shortcut || (editor && shortcut.editor !== editor)) return;
    app.keymap.popScope(shortcut.scope);
    shortcut = undefined;
  }

  function createRow(parent: HTMLElement, today: DateKey, todo?: Todo) {
    const entry = todo?.entry;
    const title = entry ? todoText(entry.task, actions.title(entry)) : '';
    const initialDay = todo ? todo.date ?? null : today;
    let day = initialDay;
    let input: HTMLTextAreaElement | undefined;
    let saving = false;
    let picking = false;
    const row = parent.createDiv({ cls: 'ecn-todo-row' });
    const check = row.createEl('input', { attr: {
      type: 'checkbox', 'aria-label': t(`Complete ${title}`, `完成「${title}」`),
    } });
    check.disabled = !entry;
    const body = row.createDiv({ cls: 'ecn-todo-body' });
    const name = body.createEl('button', { cls: 'ecn-todo-title', text: title, attr: { type: 'button' } });
    const date = row.createEl('button', { cls: 'ecn-todo-date', attr: {
      type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false',
    } });
    const field = entry ? todoDateField(entry.task) : 'due';
    const label = field === 'start' ? t('Start date', '开始日期') :
      field === 'scheduled' ? t('Scheduled date', '计划日期') : t('Due date', '截止日期');
    const showDate = () => {
      date.empty();
      date.setAttribute('aria-label', day ? label + ' ' + day : t('Set date', '设置日期'));
      if (!day) { setIcon(date, 'calendar-plus'); return; }
      const format = day.slice(0, 4) === today.slice(0, 4) ? dateLabel : fullDateLabel;
      const text = day !== today ? format.format(calendarDate(day)) :
        todo?.minute != null ? clock(todo.minute) : headings.today;
      setIcon(date.createSpan({ cls: 'ecn-todo-date-icon', attr: { 'aria-hidden': 'true' } }), 'calendar-days');
      date.createSpan({ cls: 'ecn-todo-date-label', text });
    };
    showDate();

    const finish = () => {
      const editor = input;
      input = undefined;
      if (editor) releaseShortcut(editor);
      editor?.remove();
      body.querySelector('.ecn-todo-error')?.remove();
      row.removeClass('is-editing');
      name.hidden = false;
      if (!entry) row.remove();
      update();
    };
    const commit = async (complete = false, selected = day) => {
      if (saving || picking) return;
      const text = input?.value.trim() ?? '';
      const description = text && text !== input?.defaultValue ? text : undefined;
      const unchanged = !description && selected === initialDay;
      if ((!entry && !text) || (unchanged && !complete)) { finish(); return; }
      saving = true;
      row.addClass('is-editing');
      if (input) input.readOnly = true;
      check.disabled = date.disabled = true;
      body.querySelector('.ecn-todo-error')?.remove();
      try {
        if (description && taskTags(description.split('\n', 1)[0]).length > 1) {
          throw new Error(t('Enter just one task label.', '每个任务只能设置一个标签。'));
        }
        if (entry) {
          if (complete && unchanged) await actions.complete(entry);
          else await actions.edit(entry, description, selected, complete);
        } else if (!await actions.add(text, selected)) return;
        finish();
      } catch (failure) {
        if (!input) row.removeClass('is-editing');
        body.createDiv({ cls: 'ecn-todo-error', attr: { role: 'alert' },
          text: failure instanceof Error ? failure.message : String(failure) });
      } finally {
        saving = false;
        check.checked = false;
        check.disabled = !entry;
        date.disabled = false;
        if (input) input.readOnly = false;
      }
    };

    const edit = (caret?: number) => {
      if (saving || input) return;
      row.addClass('is-editing');
      name.hidden = true;
      const editor = body.createEl('textarea', { cls: 'ecn-todo-input', attr: {
        rows: '1', placeholder: t('Enter a task', '输入待办内容'), 'aria-label': t('Description', '待办内容'),
      } });
      input = editor;
      editor.defaultValue = entry ? todoText(entry.task, editorTaskDescription(entry.task, actions.prefix, true)) : '';
      const scope = new Scope(app.scope);
      scope.register(['Mod'], 'Enter', (event) => {
        if (event.target !== editor) return;
        if (!event.isComposing) void commit();
        return false;
      });
      const bindShortcut = () => {
        if (shortcut?.editor === editor) return;
        releaseShortcut();
        app.keymap.pushScope(scope);
        shortcut = { editor, scope };
      };
      editor.addEventListener('focus', bindShortcut);
      editor.addEventListener('blur', () => releaseShortcut(editor));
      editor.addEventListener('keydown', (event) => {
        if (event.isComposing || (event.key !== 'Escape' && event.key !== 'Enter')) return;
        event.stopPropagation();
        if (event.key === 'Enter' && !withMonthModifier(event)) return;
        event.preventDefault();
        if (saving || picking) return;
        if (event.key === 'Escape') finish();
        else void commit();
      });
      editor.focus({ preventScroll: true });
      if (editor.doc.activeElement === editor) bindShortcut();
      const offset = title.indexOf(editor.value);
      const position = caret !== undefined && offset >= 0 ? Math.max(0, caret - offset) : editor.value.length;
      editor.setSelectionRange(position, position);
    };

    // Keep one draft when focus moves from the text to the same row's date or checkbox.
    row.addEventListener('focusout', (event) => {
      if (input && !row.contains(event.relatedTarget as Node | null)) void commit();
    });
    check.addEventListener('change', () => { void commit(true); });
    date.addEventListener('click', (event) => {
      if (saving || picking) return;
      // We open the picker here. A second click uses the button's native popover toggle.
      event.preventDefault();
      picking = true;
      row.addClass('is-editing');
      pickTodoDate(panel, date, day, (choice) => {
        picking = false;
        if (choice !== undefined) {
          if (entry) { void commit(false, choice); return; }
          day = choice;
          showDate();
        }
        if (!input) { finish(); return; }
        if (choice !== undefined || row.contains(row.doc.activeElement)) input.focus({ preventScroll: true });
        else void commit();
      });
    });
    if (!entry) {
      list.prepend(row);
      list.scrollTop = 0;
      edit();
      return row;
    }
    name.addEventListener('click', (event) => {
      if (withMonthModifier(event)) { actions.open(entry); return; }
      const caret = event.detail > 0 ? name.doc.caretPositionFromPoint?.(event.clientX, event.clientY) : null;
      edit(caret && name.contains(caret.offsetNode) ? caret.offset : undefined);
    });
    row.addEventListener('contextmenu', (event) => {
      if (row.hasClass('is-editing')) return;
      event.preventDefault();
      event.stopPropagation();
      actions.menu(entry, event);
    });
    return row;
  }

  header.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    event.stopPropagation();
    const menu = new Menu().setUseNativeMenu(false);
    menu.addItem(item => item.setTitle(t('Add task', '新增待办')).onClick(() => {
      const draft = list.querySelector<HTMLTextAreaElement>(':scope > .ecn-todo-row .ecn-todo-input');
      if (draft) draft.focus();
      else if (list.isConnected) createRow(list, dateKey(new Date()));
    }));
    menu.showAtPosition({ x: event.clientX, y: event.clientY }, header.doc);
  });

  const sections = todoGroups.map((group) => {
    const block = list.createDiv({ cls: 'ecn-todo-group', attr: { 'data-group': group } });
    const toggle = block.createEl('button', { cls: 'ecn-todo-toggle', attr: { type: 'button' } });
    const chevron = toggle.createSpan();
    setIcon(chevron, 'chevron-down');
    toggle.createSpan({ text: headings[group] });
    const count = toggle.createSpan({ cls: 'ecn-todo-count' });
    const rows = block.createDiv({ cls: 'ecn-todo-rows' });
    const expand = () => {
      rows.hidden = collapsed.has(group);
      toggle.setAttribute('aria-expanded', String(!rows.hidden));
    };
    expand();
    toggle.addEventListener('click', () => {
      if (collapsed.has(group)) collapsed.delete(group);
      else collapsed.add(group);
      expand();
    });
    const rendered = new Map<string, HTMLElement>();
    return { group, update(items: Todo[], today: DateKey) {
      // Retain focused controls and scroll position when unrelated notes are saved.
      const incoming = new Map(items.map((item) => [
        taskKey(item.entry) + (item.entry.task.duplicateLines?.join(',') ?? ''), item,
      ]));
      // A save or an external edit can change the line key before the editor closes.
      // Keep a pending draft mounted until save succeeds or the user cancels.
      for (const [key, row] of rendered) {
        if (row.hasClass('is-editing') && !incoming.has(key)) return;
      }
      if (block.hidden !== !items.length) block.hidden = !items.length;
      if (count.textContent !== String(items.length)) count.textContent = String(items.length);
      for (const [key, row] of rendered) {
        if (incoming.has(key)) continue;
        row.remove();
        rendered.delete(key);
      }
      let next = rows.firstElementChild;
      for (const [key, item] of incoming) {
        let row = rendered.get(key);
        if (!row) {
          row = createRow(rows, today, item);
          rendered.set(key, row);
        }
        if (row !== next) rows.insertBefore(row, next);
        next = row.nextElementSibling;
      }
    } };
  });
  const empty = list.createDiv({ cls: 'ecn-todo-empty', text: t('No open tasks', '暂无待办') });
  const update = () => {
    const today = dateKey(new Date());
    const grouped = groupTodos(actions.entries(), today);
    let size = 0;
    for (const section of sections) {
      const items = grouped[section.group];
      size += items.length;
      section.update(items, today);
    }
    if (total.textContent !== String(size)) total.textContent = String(size);
    if (empty.hidden !== (size > 0)) empty.hidden = size > 0;
  };
  update();
  return { update, list, setLinkMode, dispose: () => releaseShortcut() };
}
