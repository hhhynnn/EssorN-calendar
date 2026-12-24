import { captureMotion, markMotion } from './schedule-motion.ts';
import { Menu, Notice, Scope, setIcon, setTooltip } from 'obsidian';
import type { App } from 'obsidian';
import { language, t } from './labels.ts';
import { allDayOn, entryDone, taskKey } from './layout.ts';
import type { Entry } from './layout.ts';
import type { OnTaskSaved } from './store.ts';
import { editorTaskDescription, taskTags, isCancelled, type Task } from './markdown.ts';
import { withMonthModifier } from './month.ts';
import type { Completion } from './month-layout.ts';
import { completionFilter, todoFilter } from './todo-filters.ts';
import type { ScheduleSource } from './time-range-picker.ts';
import { pickTodoDate } from './task-date-picker.ts';
import { slotOn } from './slots.ts';
import { calendarDate, clock, dateKey, plusDays } from './time.ts';
import type { DateKey } from './time.ts';
import { normalizeCompletionFilter, sidebarTodos, todoDateField, todoGroups, todoSpan, todoStamp, todoText } from './todos.ts';
import type { CompletionFilter, Todo, TodoDate, TodoGroup } from './todos.ts';
import { todoCompletionBubble, todoRepeatHint } from './todo-repeat.ts';
import { documentCount } from './task-document-ui.ts';
import { childProgress } from './subtasks.ts';
import type { CardTooltip } from './task-tooltip.ts';

export interface TodoRowActions extends ScheduleSource {
  tooltip: CardTooltip;
  title: (entry: Entry, row: HTMLElement) => string;
  edit: (entry: Entry, title: string | undefined, date: TodoDate, complete: boolean, onSaved?: OnTaskSaved) => Promise<void>;
  openEditor?: (entry: Entry, anchor?: HTMLElement) => void;
  complete: (entry: Entry) => Promise<boolean | void>;
  open: (entry: Entry) => void;
  menu: (entry: Entry, event: MouseEvent) => void;
}

interface TodoActions extends TodoRowActions {
  entries: () => Iterable<Entry>;
  completionTime: (task: Task) => number | undefined;
  setFilter: (filter: Completion, range: CompletionFilter) => Promise<void>;
  create: () => void;
}

const headings = {
  overdue: t('Overdue', '已逾期'), today: t('Today', '今天'),
  later: t('Later', '以后'), undated: t('No date', '未安排日期'),
  done: t('Completed', '已完成'),
};
const emptyText = { all: t('No tasks', '暂无任务'), pending: t('No open tasks', '暂无待办'),
  done: t('No completed tasks', '暂无已完成任务') };
const dateLabel = new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric' });
const fullDateLabel = new Intl.DateTimeFormat(language, { year: 'numeric', month: 'short', day: 'numeric' });
const monthDay = (day: DateKey) => Number(day.slice(5, 7)) + '/' + Number(day.slice(8));

function completionDay(day: DateKey, today: DateKey) {
  if (!day) return t('Completion date unknown', '未记录完成日期');
  if (day === today) return headings.today;
  if (day === plusDays(today, -1)) return t('Yesterday', '昨天');
  return (day.slice(0,4) === today.slice(0,4) ? dateLabel : fullDateLabel).format(calendarDate(day));
}

function sidebarDate(today: DateKey, day: DateKey, minute: number | null | undefined,
  span: ReturnType<typeof todoSpan>, entry?: Entry): { text: string; tone?: 'slot' | 'last' } {
  const active = entry
    ? day >= today && (entry.task.start?.date ?? day) <= today && allDayOn(entry, today)
    : span && span.first <= today && today <= span.last;
  if (span && !active && day > today) return { text: monthDay(span.first) + '–' + monthDay(span.last) };
  if (span && active) {
    // Only the label follows today's allocation. Edits and completion still target the parent.
    const slot = entry && slotOn(entry.task, today);
    if (slot) return { text: clock(slot.start) + '–' + clock(slot.end), tone: 'slot' };
    if (span.last === today) return { text: t('Last day', '最后一天'), tone: 'last' };
    const deadline = monthDay(span.last);
    return { text: t('Due ' + deadline, deadline + ' 截止') };
  }
  if (active || (day === today && minute == null)) return { text: t('All day', '全天') };
  if (day === today && minute != null) return { text: clock(minute) };
  const format = day.slice(0, 4) === today.slice(0, 4) ? dateLabel : fullDateLabel;
  return { text: format.format(calendarDate(day)) };
}

// The sidebar and the workspace month view share one editing and saving path.
export function createTodoRows(app: App, panel: HTMLElement, actions: TodoRowActions, update: () => void,
  disclosure?: { expanded(entry: Entry): boolean; toggle(entry: Entry): void }) {
  // Obsidian can handle save shortcuts before a textarea receives the DOM keydown.
  let shortcut: { editor: HTMLTextAreaElement; scope: Scope; finishIfClean?: (target: Node) => void } | undefined;
  const drafts = new WeakMap<HTMLTextAreaElement, () => void>();
  // Clicking a non-focusable area in an inactive window can skip focusout.
  const clickAway = (event: MouseEvent) => shortcut?.finishIfClean?.(event.target as Node);
  panel.addEventListener('click', clickAway);
  function releaseShortcut(editor?: HTMLTextAreaElement) {
    if (!shortcut || (editor && shortcut.editor !== editor)) return;
    app.keymap.popScope(shortcut.scope);
    shortcut = undefined;
  }

  function createRow(parent: HTMLElement, today: DateKey, todo: Todo, scheduleLabel?: string, byCompletionDay = false) {
    const {entry} = todo;
    let current = entry;
    const initialDay: TodoDate = todo.date ?? null;
    let input: HTMLTextAreaElement | undefined;
    let saving = false;
    let picking = false;
    const row = parent.createDiv({ cls: 'ecn-todo-row' });
    row.dataset.flowKey = 'todo-' + JSON.stringify([entry.path,entry.task.line]);
    markMotion(row,entry);
    const title = actions.title(entry, row);
    const progress = disclosure && childProgress(entry.task);
    const fold = disclosure && progress?.total ? row.createEl('button', {
      cls: 'ecn-expand-children', attr: { type: 'button',
        'aria-label': t('Toggle subtasks', '展开或收起子任务') + ' · ' + title,
        'aria-expanded': String(disclosure.expanded(entry)) },
    }) : undefined;
    if (fold && disclosure) {
      setIcon(fold, 'chevron-right');
      fold.onclick = () => {
        disclosure.toggle(entry);
        fold.setAttribute('aria-expanded', String(disclosure.expanded(entry)));
        update();
      };
    }
    const done = entryDone(entry);
    const check = fold ? undefined : row.createEl('input', { attr: {
      type: 'checkbox', 'aria-label': done ? t('Undo completion', '取消完成') + ' ' + title : t(`Complete ${title}`, `完成「${title}」`),
    } });
    if (check) check.checked = done;
    row.toggleClass('is-done', done);
    const body = row.createDiv({ cls: 'ecn-todo-body' });
    const name = body.createEl('button', { cls: 'ecn-todo-title', text: title, attr: { type: 'button' } });
    actions.tooltip?.bind(name, entry, title, '.ecn-todo-span, .ecn-todo-repeat');
    documentCount(name, entry.task);
    if (progress?.total) name.createSpan({cls:'ecn-todo-progress', text: progress.done + '/' + progress.total});
    const span = !scheduleLabel && !entry.slot ? todoSpan(entry.task) : undefined;
    if (span) {
      const badge = name.createSpan({ cls: 'ecn-todo-span' });
      setIcon(badge.createSpan({ attr: { 'aria-hidden': 'true' } }), 'move-horizontal');
      const days = t(span.days + ' days', span.days + '天');
      badge.createSpan({ text: days });
      const from = fullDateLabel.format(calendarDate(span.first));
      const to = fullDateLabel.format(calendarDate(span.last));
      setTooltip(badge, from + ' – ' + to + ' · ' + days);
    }
    if (!scheduleLabel && !done && !entry.slot) {
      const repeat = todoRepeatHint(entry.task, title, today);
      if (repeat) {
        check?.setAttribute('aria-label', repeat.hint);
        const badge = name.createSpan({ cls: 'ecn-todo-repeat' });
        setIcon(badge.createSpan({ attr: { 'aria-hidden': 'true' } }), 'repeat');
        badge.createSpan({ text: repeat.label });
      }
    }
    const date = row.createEl('button', { cls: 'ecn-todo-date', attr: {
      type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false',
    } });
    const field = todoDateField(entry.task);
    const label = field === 'start' ? t('Start date', '开始日期') :
      field === 'scheduled' ? t('Scheduled date', '计划日期') : t('Due date', '截止日期');
    const showDate = () => {
      const {date: day, minute} = todo;
      date.empty();
      if (scheduleLabel) {
        date.setText(scheduleLabel);
        date.setAttribute('aria-label', t('Change date and time', '修改日期和时间') + ' · ' + scheduleLabel);
        return;
      }
      if (todo.completed !== undefined) {
        const stamp = todo.completed;
        const when = stamp ? completionDay(stamp.date,today) : t('Unknown','未记录');
        const time = stamp?.minute != null ? clock(stamp.minute) : '';
        const text = byCompletionDay ? time : [when,time].filter(Boolean).join(' ');
        if (text) date.setText(text);
        else setIcon(date, 'calendar-days');
        const hint = t('Completed', '完成时间') + ' · ' + [when,time].filter(Boolean).join(' ') +
          ' · ' + t('Click to edit scheduled date','点击修改计划日期');
        date.setAttribute('aria-label', hint);
        setTooltip(date, hint);
        return;
      }
      if (!day) {
        date.setAttribute('aria-label', t('Set date', '设置日期'));
        if (entry.task.parentLine !== undefined) date.setText(t('Unscheduled', '未排期'));
        else setIcon(date, 'calendar-plus');
        return;
      }
      const { text, tone } = sidebarDate(today, day, minute, span, entry);
      const detail = tone === 'slot' ? headings.today + ' ' + text : text;
      date.setAttribute('aria-label', label + ' ' + day + ' · ' + detail);
      date.toggleClass('is-allocated', tone === 'slot');
      date.toggleClass('is-last-day', tone === 'last');
      setIcon(date.createSpan({ cls: 'ecn-todo-date-icon', attr: { 'aria-hidden': 'true' } }), 'calendar-days');
      date.createSpan({ cls: 'ecn-todo-date-label', text });
    };
    showDate();

    const finish = () => {
      const editor = input;
      const focused = editor && editor.doc.activeElement === editor;
      input = undefined;
      if (editor) releaseShortcut(editor);
      editor?.remove();
      body.querySelector('.ecn-todo-error')?.remove();
      row.removeClass('is-editing');
      name.hidden = false;
      if (focused) name.focus({ preventScroll: true });
      update();
    };
    const commit = async (complete = false, value: TodoDate = initialDay, keepOpen = false) => {
      if (saving || picking) return;
      const text = input?.value.trim() ?? '';
      const description = text && text !== input?.defaultValue ? text : undefined;
      const unchanged = !description && value === initialDay;
      if (unchanged && !complete) {
        if (!keepOpen) finish();
        return;
      }
      saving = true;
      row.addClass('is-editing');
      if (input) input.readOnly = true;
      if (check) check.disabled = true;
      date.disabled = true;
      body.querySelector('.ecn-todo-error')?.remove();
      try {
        if (description && taskTags(description.split('\n', 1)[0]).length > 1) {
          throw new Error(t('Enter just one task label.', '每个任务只能设置一个标签。'));
        }
        const remember = keepOpen ? (saved: Entry) => { current = saved; } : undefined;
        if (complete && unchanged) await actions.complete(current);
        else await actions.edit(current, description, value, complete, remember);
        if (keepOpen && input && input.doc.activeElement === input) {
          input.defaultValue = text;
          if (shortcut?.editor === input) shortcut.finishIfClean = target => {
            if (!saving && !picking && input && !row.contains(target) && input.value.trim() === input.defaultValue) finish();
          };
        } else finish();
      } catch (failure) {
        if (!row.isConnected) {
          new Notice(failure instanceof Error ? failure.message : String(failure));
          return;
        }
        if (!input) row.removeClass('is-editing');
        body.createDiv({ cls: 'ecn-todo-error', attr: { role: 'alert' },
          text: failure instanceof Error ? failure.message : String(failure) });
      } finally {
        saving = false;
        if (check) { check.checked = done; check.disabled = false; }
        date.disabled = false;
        if (input) input.readOnly = false;
      }
    };

    const edit = (caret?: number) => {
      if (saving || input) return;
      if (entry.slot && actions.openEditor) { actions.openEditor(entry, name); return; }
      row.addClass('is-editing');
      name.hidden = true;
      const editor = body.createEl('textarea', { cls: 'ecn-todo-input', attr: {
        rows: '1', placeholder: t('Enter a task', '输入待办内容'), 'aria-label': t('Description', '待办内容'),
      } });
      input = editor;
      drafts.set(editor, () => {
        picking = false;
        void commit();
      });
      editor.defaultValue = todoText(entry.task, editorTaskDescription(entry.task, actions.settings.taskPrefix, true));
      const scope = new Scope(app.scope);
      for (const key of ['Enter', 's']) scope.register(['Mod'], key, (event) => {
        if (event.target !== editor) return;
        if (!event.isComposing && !event.repeat) void commit(false, initialDay, key === 's');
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
    check?.addEventListener('change', () => { void commit(true); });
    date.addEventListener('click', (event) => {
      if (saving || picking) return;
      // We open the picker here. A second click uses the button's native popover toggle.
      event.preventDefault();
      if (entry.slot && actions.openEditor) {
        actions.openEditor(entry, date);
        return;
      }
      picking = true;
      row.addClass('is-editing');
      const schedule = { start: current.task.start, end: current.task.end };
      pickTodoDate(panel, date, schedule, actions, current, (choice) => {
        picking = false;
        if (choice !== undefined) { void commit(false, choice); return; }
        if (!input) { finish(); return; }
        if (row.contains(row.doc.activeElement)) input.focus({ preventScroll: true });
        else void commit();
      });
    });
    name.addEventListener('click', (event) => {
      if (withMonthModifier(event)) { actions.open(entry); return; }
      if (disclosure && actions.openEditor) { actions.openEditor(entry, name); return; }
      const caret = event.detail > 0 ? name.doc.caretPositionFromPoint?.(event.clientX, event.clientY) : null;
      edit(caret && caret.offsetNode === name.firstChild ? caret.offset : undefined);
    });
    row.addEventListener('contextmenu', (event) => {
      if (row.hasClass('is-editing')) return;
      event.preventDefault();
      event.stopPropagation();
      actions.menu(entry, event);
    });
    return row;
  }

  function flushDrafts() {
    // Removing a popup while its date picker is open may not fire focusout on the title.
    for (const editor of panel.querySelectorAll<HTMLTextAreaElement>('textarea.ecn-todo-input')) {
      drafts.get(editor)?.();
    }
  }
  return { createRow, flushDrafts, dispose: () => {
    actions.tooltip?.clear();
    panel.removeEventListener('click', clickAway);
    releaseShortcut();
  } };
}

export function renderMonthTodos(app: App, panel: HTMLElement, actions: TodoActions, collapsed: Set<TodoGroup>) {
  const expanded = new Set<string>();
  const treeKey = (entry: Entry) => JSON.stringify([entry.path, entry.task.line]);
  const section = panel.createDiv({ cls: 'ecn-todos' });
  const header = section.createDiv({ cls: 'ecn-todo-head' });
  let filter = actions.settings.sidebarTodoFilter ?? 'pending';
  let range = normalizeCompletionFilter(actions.settings.sidebarCompletionFilter);
  const save = () => void actions.setFilter(filter, range)
    .catch(() => new Notice(t('Could not save the task filter.', '未能保存任务筛选设置。')));
  const selector = todoFilter(header, value => {
    if (value === filter) return;
    filter = value;
    actions.tooltip.clear();
    update(true);
    save();
  });
  const applyRange = (value: CompletionFilter) => {
    range = value;
    collapsed.delete('done');
    foldedDays.clear();
    actions.tooltip.clear();
    update(filter === 'done');
    save();
  };
  const completed = completionFilter(section, applyRange);
  const feedback = todoCompletionBubble(section);
  const rowsByEntry = new WeakMap<Entry, HTMLElement>();
  const list = section.createDiv({ cls: 'ecn-todo-list' });
  const setLinkMode = (active: boolean) => list.classList.toggle('is-link-mode', active);
  const syncModifier = (event: PointerEvent) => setLinkMode(withMonthModifier(event));
  list.addEventListener('pointerover', syncModifier);
  list.addEventListener('pointermove', syncModifier);
  list.addEventListener('pointerleave', () => setLinkMode(false));

  const { createRow, dispose } = createTodoRows(app, panel, actions, () => update(), {
    expanded: entry => expanded.has(treeKey(entry)),
    toggle(entry) {
      const id = treeKey(entry);
      if (expanded.has(id)) expanded.delete(id);
      else expanded.add(id);
    },
  });
  const create = header.createEl('button', { cls:'ecn-todo-add', attr:{
    type: 'button', 'aria-label': t('Add task', '新增待办'),
  } });
  setIcon(create, 'plus');
  create.onclick = actions.create;

  header.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    event.stopPropagation();
    const menu = new Menu().setUseNativeMenu(false);
    menu.addItem(item => item.setTitle(t('Add task', '新增待办')).onClick(actions.create));
    menu.showAtPosition({ x: event.clientX, y: event.clientY }, header.doc);
  });

  type VisibleTodo = Todo & { depth: number; last: boolean };
  const foldedDays = new Set<DateKey>();
  function filteredEmpty(parent: HTMLElement) {
    const message = parent.createDiv({ cls:'ecn-todo-empty', text:t('No completions match this filter', '当前筛选下没有完成记录') });
    message.createEl('button', { attr:{type:'button'}, text:t('Show all time','查看全部时间') })
      .onclick = () => applyRange({ ...range, mode:'all' });
    return message;
  }
  function makeSection(group: TodoGroup, day?: DateKey) {
    const block = list.createDiv({ cls: 'ecn-todo-group', attr: { 'data-group': group } });
    const head = group === 'done' && day === undefined ? block.createDiv({cls:'ecn-todo-done-head'}) : block;
    const toggle = head.createEl('button', { cls: 'ecn-todo-toggle', attr: { type: 'button' } });
    toggle.dataset.flowKey = 'section-' + group + (day ?? '');
    const chevron = toggle.createSpan();
    setIcon(chevron, 'chevron-down');
    const caption = toggle.createSpan({ text: headings[group] });
    const count = toggle.createSpan({ cls: 'ecn-todo-count' });
    const rows = block.createDiv({ cls: 'ecn-todo-rows' });
    const noResults = head !== block ? filteredEmpty(block) : undefined;
    const folded: Set<string> = day === undefined ? collapsed : foldedDays;
    const key = day ?? group;
    const expand = () => {
      rows.hidden = folded.has(key);
      if (noResults) noResults.hidden = rows.hidden || count.textContent !== '0';
      toggle.setAttribute('aria-expanded', String(!rows.hidden));
    };
    expand();
    toggle.addEventListener('click', () => {
      const finish = captureMotion(list);
      if (folded.has(key)) folded.delete(key);
      else folded.add(key);
      expand();
      finish();
    });
    const rendered = new Map<string, HTMLElement>();
    return { block, head, group, update(items: VisibleTodo[], today: DateKey, roots: number) {
      if (day !== undefined) {
        caption.setText(completionDay(day,today));
        toggle.toggleClass('is-today', day === today);
      }
      // Retain focused controls and scroll position when unrelated notes are saved.
      const incoming = new Map(items.map((item) => [
        taskKey(item.entry) + (item.entry.task.duplicateLines?.join(',') ?? '') +
          JSON.stringify(item.entry.task.children ?? []), item,
      ]));
      // A save or an external edit can change the line key before the editor closes.
      // Keep a pending draft mounted until save succeeds or the user cancels.
      for (const [key, row] of rendered) {
        if (row.hasClass('is-editing') && !incoming.has(key)) return;
      }
      // Keep the range button usable even when a day filter has no matches.
      block.hidden = !items.length && !(noResults && filter === 'all' && range.mode !== 'all');
      if (count.textContent !== String(roots)) count.textContent = String(roots);
      expand();
      for (const [key, row] of rendered) {
        if (incoming.has(key)) continue;
        if (actions.tooltip.target && row.contains(actions.tooltip.target)) actions.tooltip.clear();
        row.remove();
        rendered.delete(key);
      }
      let next = rows.firstElementChild;
      for (const [key, item] of incoming) {
        let row = rendered.get(key);
        if (!row) {
          row = createRow(rows, today, item, undefined, day !== undefined);
          const { entry } = item;
          if (entry.task.parentLine !== undefined) {
            row.addClass('ecn-nested-todo');
          }
          rendered.set(key, row);
          rowsByEntry.set(item.entry, row);
        }
        if (item.depth) {
          row.style.setProperty('--ecn-todo-level', String(item.depth));
          row.toggleClass('is-last', item.last);
        }
        if (row !== next) rows.insertBefore(row, next);
        next = row.nextElementSibling;
      }
    } };
  }
  const sections = todoGroups.map(group => makeSection(group));
  const allDone = makeSection('done');
  const days = new Map<DateKey, ReturnType<typeof makeSection>>();
  const empty = list.createDiv({ cls: 'ecn-todo-empty' });
  const noMatches = filteredEmpty(list);
  const update = (resetScroll = false) => {
    const finish = captureMotion(list);
    const today = dateKey(new Date());
    const { groups, counts, count } = sidebarTodos(actions.entries(), today, filter, actions.completionTime, range);
    selector.update(filter, counts);
    completed.update(filter === 'done' ? header : filter === 'all' ? allDone.head : null, today, range, count);
    const fill = (section: ReturnType<typeof makeSection>, roots: Todo[]) => {
      const visible: VisibleTodo[] = [];
      const visit = (item: Todo, depth: number, last = false) => {
        const {entry} = item;
        visible.push({...item, depth, last});
        if (!expanded.has(treeKey(entry))) return;
        const children = entry.task.children?.filter(child => !isCancelled(child)) ?? [];
        for (const task of children) {
          const date = todoStamp(task)?.date;
          visit({ entry: {path: entry.path, task}, date,
            minute: task.start?.date === date ? task.start?.minute ?? task.end?.minute : task.end?.minute }, depth + 1, task === children.at(-1));
        }
      };
      for (const root of roots) visit(root, 0);
      section.update(visible, today, roots.length);
    };
    for (const group of sections) fill(group, groups[group.group]);
    fill(allDone, filter === 'all' ? groups.done : []);
    const byDay = new Map<DateKey, Todo[]>();
    if (filter === 'done') for (const item of groups.done) {
      const key = item.completed?.date ?? '';
      if (!byDay.has(key)) byDay.set(key, []);
      byDay.get(key)!.push(item);
    }
    for (const [key, group] of days) if (!byDay.has(key)) {
      group.block.remove();
      days.delete(key);
    }
    let before = empty;
    for (const [key, items] of [...byDay].reverse()) {
      if (!days.has(key)) days.set(key, makeSection('done',key));
      const group = days.get(key)!;
      if (group.block.nextElementSibling !== before) list.insertBefore(group.block, before);
      before = group.block;
      fill(group, items);
    }
    if (empty.textContent !== emptyText[filter]) empty.setText(emptyText[filter]);
    noMatches.hidden = filter !== 'done' || range.mode === 'all' || counts.done > 0;
    empty.hidden = counts[filter] > 0 || !allDone.block.hidden || !noMatches.hidden;
    if (resetScroll) list.scrollTop = 0;
    finish();
  };
  update();
  function completionFor(entry: Entry) {
    const row = rowsByEntry.get(entry);
    if (!row?.querySelector('.ecn-todo-repeat')) return;
    const check = row.querySelector<HTMLInputElement>('input[type="checkbox"]');
    return check && check.isConnected ? feedback.anchor(check) : undefined;
  }
  return { update, list, setLinkMode, completionFor, dispose() { selector.dispose(); completed.dispose(); feedback.dispose(); dispose(); } };
}
