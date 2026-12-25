import { afterTask, changeStatus, editTaskFields, editorTaskDescription, fieldValue, findCurrentLine, isCancelled, isDone,
  moveAllDayTask, nextTaskLine, parseTask, parseTasks, replaceTaskLines, resizeTask, taskIndent, taskLines,
  taskTags, validateExistingTaskEdit, withoutTaskPrefix, withoutTaskTags, withoutParentTitleMarker, writeNewTask, type ChildEdit, type LineChange, type Task } from './markdown.ts';
import { slots, withoutSlots, type DaySlot } from './slots.ts';
import { activeSlots } from './layout.ts';
import { daysBetween } from './recurrence.ts';
import { plusDays, type DateKey, type Stamp } from './time.ts';
import { editTodo, timedSchedule, todoStamp } from './todos.ts';

const marker = '%%ecn-tree%%';

function activeChildren(task: Task) {
  return task.children?.filter(child => !isCancelled(child)) ?? [];
}

export function childDone(child: Task | DaySlot) {
  return 'status' in child ? isDone(child.status) : !!child.done;
}

function progress(children: (Task | DaySlot)[]) {
  return { total: children.length, done: children.filter(childDone).length };
}

export function childProgress(task: Task) {
  return progress(activeChildren(task));
}

// Legacy allocations belong to the all-day summary, never to the allocation itself.
export function calendarChecklist(task: Task) {
  const items = !task.children && task.tail.includes('%%ecn-slot ')
    ? activeSlots({ task, path: '' }) : activeChildren(task);
  return { items, ...progress(items) };
}

export function hasSchedule(child: Pick<Task, 'start' | 'end'>) {
  return !!(child.start || child.end);
}

function childDate(task: Task) {
  return task.start?.date ?? task.end?.date;
}

export function childTitle(task: Task, prefix?: string) {
  const tags = taskTags(task, prefix);
  const title = withoutTaskPrefix(task.title, prefix);
  return [prefix && task.title.startsWith(prefix) ? prefix : '', title,
    ...tags.filter(tag => !taskTags(title).includes(tag)).map(tag => '#' + tag)].filter(Boolean).join(' ');
}

export function legacyChildren(task: Task, prefix?: string): ChildEdit[] {
  return activeSlots({task, path:''}).map(slot => ({
    legacyDate: slot.date, title: childTitle(task, prefix), status: slot.done ? 'x' : ' ', inheritedCompletion: slot.done, ...timedSchedule(slot.date, slot),
  }));
}

export function childName(item: ChildEdit, prefix?: string) {
  return item.source ? editorTaskDescription(item.source, prefix, true) : withoutTaskTags(withoutTaskPrefix(item.title, prefix));
}

export function renameChild(item: ChildEdit, name: string, prefix?: string) {
  if (item.source) item.editorDescription = name.trim();
  else item.title = [name.trim(), ...taskTags(item.title, prefix).map(tag => '#' + tag)].join(' ');
}

function requireParsed(line: string, index: number) {
  const task = parseTask(line, index);
  if (!task) throw new Error('Invalid task line.');
  return task;
}

function markTree(task: Task, original: Task) {
  // A previously shortened bar may still own dormant slots beyond its edges.
  const dates = new Set(activeSlots({task:original, path:''}).map(slot => slot.date));
  const tail = withoutSlots(task.tail, dates);
  if ((task.tail.match(/%%ecn-slot /g)?.length ?? 0) !== [...slots(task)].length) {
    throw new Error('请先检查原任务中重复或无效的旧时段，原文已保留。');
  }
  return task.raw.slice(0, task.raw.length - task.tail.length) + (tail.includes(marker) ? '' : ' ' + marker) + tail;
}

function updatedChild(child: ChildEdit, indent: string, today: DateKey, prefix?: string) {
  if (!validateExistingTaskEdit(child)) throw new Error('Check the subtask title and dates.');
  if (child.source) {
    const { source, ...draft } = child;
    if (source.title === draft.title && source.status === draft.status && draft.editorDescription === undefined &&
        source.start === draft.start && source.end === draft.end) return source.raw;
    const unchanged = source.start === draft.start && source.end === draft.end;
    const fields = editTodo(source, undefined, unchanged ? todoStamp(source)?.date ?? null : draft);
    return editTaskFields(source, { ...fields, status: draft.status, editorDescription: draft.editorDescription }, today, prefix);
  }
  // Old blocks only stored a checkbox. Don't invent a completion date during conversion.
  return indent + writeNewTask(child.inheritedCompletion ? { ...child, extra: {completion: null} } : child, today);
}

function lastInTree(task: Task): Task {
  while (task.children?.length) task = task.children.at(-1)!;
  return task;
}

function descendants(task: Task): Task[] {
  return task.children?.flatMap(child => [child, ...descendants(child)]) ?? [];
}

// Keep the original date span, including the midnight exclusion. A scheduled-only
// task also needs a date-only due field to be visible in the all-day lane.
function asAllDay(task: Task, today: DateKey) {
  const { start, end } = task;
  const first = start?.date;
  const last = end?.minute === 0 && first && end.date > first ? plusDays(end.date, -1) : end?.date ?? first;
  if (!last || (start?.minute == null && end?.minute == null && task.endField === 'due')) return task;
  const raw = editTaskFields(task, {
    title: task.title, status: task.status,
    start: first && fieldValue(task, 'start') ? { date: first, minute: null } : null,
    end: { date: last, minute: null },
    extra: task.endField === 'scheduled' ? {scheduled: last} : undefined,
  }, today);
  return requireParsed(raw, task.line);
}

// Move the entire group after the old family, so later siblings keep their
// original parent. Retain indentation outside the family and all line endings.
function detach(text: string, line: number, moved?: (offset: number) => void) {
  const tasks = new Map(parseTasks(text).map(task => [task.line, task]));
  const task = tasks.get(line);
  if (!task || task.parentLine === undefined) throw new Error('无法定位要独立的子任务，请重新打开任务。');
  const parent = tasks.get(task.parentLine)!;
  let root = parent;
  while (root.parentLine !== undefined) root = tasks.get(root.parentLine)!;
  const end = afterTask(lastInTree(task)), target = afterTask(lastInTree(root));
  const lines = text.split(/\r?\n/);
  const endings = text.match(/\r?\n/g) ?? [];
  const indent = taskIndent(task), base = taskIndent(root);
  if (parent.children?.length === 1) lines[parent.line] = lines[parent.line].replace(' ' + marker, '');
  lines[line] = withoutParentTitleMarker(task) + lines[line].slice(task.raw.length);
  const block = lines.splice(line, end - line).map(raw => base + raw.slice(indent.length));
  lines.splice(target - block.length, 0, ...block);
  moved?.(target - end);
  return lines.map((raw, index) => raw + (endings[index] ?? '')).join('');
}

function checkSnapshot(source: Task, actual: Task) {
  const prev = descendants(source), current = descendants(actual);
  if (prev.length !== current.length || prev.some((c, i) => c.raw !== current[i].raw ||
      c.continuation?.join('\n') !== current[i].continuation?.join('\n'))) {
    throw new Error('The subtask list changed. Reopen the task and try again.');
  }
}

// All changes are computed against the same revision and applied in one vault.process.
export function writeTreeChanges(text: string, changes: LineChange[], now: Stamp, children?: ChildEdit[], prefix?: string,
  moved?: (offset: number) => void): string {
  if (!children && !changes.some(c => c.task.children || c.task.parentLine !== undefined)) return replaceTaskLines(text, changes);
  const tasks = parseTasks(text);
  const byLine = new Map(tasks.map(t => [t.line, t]));
  const edits = new Map<number, LineChange>();
  const parents = new Set<Task>();
  let promote: number | undefined;
  let listOwner: Task | undefined;
  for (const change of changes) {
    const actual = byLine.get(findCurrentLine(tasks, change.task))!;
    if (edits.has(actual.line)) throw new Error('Duplicate task.');
    if (children) listOwner = actual;
    if (actual.children || children) {
      checkSnapshot(change.task, actual);
      parents.add(actual);
      // A date can also be set directly on a nested item in All tasks.
      if (actual.parentLine !== undefined && change.replacement && !hasSchedule(actual) &&
          hasSchedule(requireParsed(change.replacement, actual.line))) parents.add(byLine.get(actual.parentLine)!);
    } else if (actual.parentLine !== undefined) parents.add(byLine.get(actual.parentLine)!);
    edits.set(actual.line, { ...change, task: actual });
  }
  for (const parent of parents) {
    const update = edits.get(parent.line) ?? { task: parent, replacement: parent.raw };
    const existing = parent.children ?? [];
    if (update.replacement === null) {
      // Deleting a parent never silently deletes the child notes.
      for (const c of existing) if (!edits.has(c.line)) {
        for (const item of [c, ...descendants(c)]) {
          const raw = item === c ? withoutParentTitleMarker(item) : item.raw;
          edits.set(item.line, { task: item, replacement: taskIndent(parent) + raw.slice(taskIndent(c).length) });
        }
      }
      continue;
    }
    const read = (c: Task) => edits.get(c.line)?.replacement ?? c.raw;
    let root = requireParsed(update.replacement, parent.line);
    const additions: Task[] = [];
    const order: Task[] = [];
    if (children && parent === listOwner) {
      const indent = existing.length ? taskIndent(existing[0]) : taskIndent(parent) + '    ';
      for (const edit of children) {
        if (edit.source) {
          const c = byLine.get(findCurrentLine(tasks, edit.source))!;
          if (c.parentLine !== parent.line) throw new Error('The subtask has moved.');
          if (edits.has(c.line)) throw new Error('Duplicate subtask.');
          edits.set(c.line, { task: c, replacement: edit.removed ? null : updatedChild(edit, indent, now.date, prefix) });
          if (edit.removed) {
            for (const child of descendants(c)) edits.set(child.line, {task: child, replacement: null});
          } else order.push(c);
        } else if (!edit.removed) {
          const added = requireParsed(updatedChild(edit, indent, now.date, prefix), -1);
          additions.push(added);
          order.push(added);
        }
      }
      // A list can consist entirely of old blocks, including when its final item is deleted.
      const deletedSlots = children.flatMap(c => c.removed && c.legacyDate ? [c.legacyDate] : []);
      if (!additions.length && deletedSlots.length) {
        const tail = withoutSlots(root.tail, new Set(deletedSlots));
        root = requireParsed(root.raw.slice(0, -root.tail.length) + tail, parent.line);
      }
      if (additions.length) {
        root = requireParsed(markTree(root, parent), parent.line);
      }
    }
    const remaining = existing.filter(c => edits.get(c.line)?.replacement !== null);
    if (!remaining.length && !additions.length && existing.length) {
      update.replacement = root.raw.replace(' ' + marker, '');
      edits.set(parent.line, update);
      continue;
    }
    const toggled = isDone(root.status) !== isDone(parent.status);
    const wasDone = isDone(parent.status);
    const from = childDate(parent), to = childDate(root);
    const offset = from && to && parent.end && root.end && !children &&
      daysBetween(from, to) === daysBetween(parent.end.date, root.end.date) ? daysBetween(from, to) : 0;
    let changed = remaining.length !== existing.length || !!additions.length;
    const rows = remaining.map(c => {
      let child = requireParsed(read(c), c.line);
      if (offset && !edits.has(c.line)) {
        const replacement = moveAllDayTask(child, offset, now.date);
        edits.set(c.line, { task: c, replacement });
        child = requireParsed(replacement, c.line);
      }
      if (child.status !== c.status) changed = true;
      if (toggled && !isCancelled(child) && (isDone(root.status) || (childDate(child) ?? now.date) >= now.date)) {
        const replacement = changeStatus(child, isDone(root.status) ? 'x' : ' ', now.date);
        edits.set(c.line, { ...edits.get(c.line), task: c, replacement });
        child = requireParsed(replacement, c.line);
      }
      return child;
    });
    let live = [...rows, ...additions].filter(c => !isCancelled(c));
    // A partial edit never implies deletion or a new order. Only a complete
    // permutation moves Markdown blocks, including their continuation lines.
    let reordered = false;
    if (order.length && order.length === live.length) {
      const rendered = new Map(rows.map(c => [c.line, c]));
      const sorted = order.map(c => c.line < 0 ? c : rendered.get(c.line)!);
      if (sorted.some((c, i) => c !== live[i])) {
        reordered = true;
        for (let i = 0; i < live.length; i++) {
          const at = live[i], next = sorted[i];
          if (at.line < 0) additions[i - (live.length - additions.length)] = next;
          else {
            const before = byLine.get(at.line)!;
            const after = byLine.get(next.line);
            for (const child of descendants(before)) edits.set(child.line, {task: child, replacement: null});
            edits.set(at.line, {
              task: before, replacement: next.raw, continuation: after?.continuation ?? [], continuationFrom: after,
              append: after && descendants(after).flatMap(child => taskLines(child.raw, child.continuation, child)),
            });
          }
        }
        live = sorted;
      }
    }
    // A recurring subtask remains an open sibling in this list.
    for (const child of remaining) {
      const successor = edits.get(child.line)?.successor;
      if (successor) live.push(requireParsed(successor, -1));
    }
    if (changed && !toggled && live.length && !isCancelled(root)) {
      const complete = live.every(c => isDone(c.status));
      if (complete !== wasDone) root = requireParsed(changeStatus(root, complete ? 'x' : ' ', now.date), parent.line);
    }
    const scheduled = live.some(hasSchedule);
    if (scheduled) {
      if (!children && (root.start?.minute != null || root.end?.minute != null) &&
          existing.some(c => !isCancelled(c) && hasSchedule(c)) && edits.has(parent.line)) {
        throw new Error('父任务保留在全天栏，请给子任务安排时段。');
      }
      root = asAllDay(root, now.date);
      if (parent.parentLine !== undefined) promote = parent.line;
    }
    // Keep every scheduled child reachable on the parent's bar even after a move.
    for (const child of live) {
      const first = childDate(child);
      if (!first) continue;
      const last = child.end && child.end.date > first
        ? child.end.minute === 0 ? plusDays(child.end.date, -1) : child.end.date : first;
      const base = root.start?.date ?? root.end?.date;
      if ((!base && first < last) || (base && first < base)) root = requireParsed(resizeTask(root, 'start', { date: first, minute: null }, now.date), parent.line);
      if (!root.end || last > root.end.date) {
        if (!root.start && root.end) root = requireParsed(resizeTask(root, 'start', root.end, now.date), parent.line);
        root = requireParsed(resizeTask(root, 'end', {date: last, minute: null}, now.date), parent.line);
      }
    }
    if (!root.end && scheduled) root = requireParsed(resizeTask(root, 'end', { date: root.start?.date ?? now.date, minute: null }, now.date), parent.line);
    update.replacement = root.raw;
    edits.set(parent.line, update);
    const append = additions.flatMap(c => {
      const original = byLine.get(c.line);
      return [...taskLines(c.raw, original?.continuation, original),
        ...original ? descendants(original).flatMap(item => taskLines(item.raw, item.continuation, item)) : []];
    });
    if (!existing.length && additions.length) {
      const next = byLine.get(afterTask(parent));
      if (next && taskIndent(next).length > taskIndent(parent).length) append.push('');
    }
    // A repeated parent must appear after its children, with fresh child checkboxes.
    if (fieldValue(root, 'repeat') && isDone(root.status) && !wasDone) {
      const successor = nextTaskLine(root, now);
      update.successor = null;
      update.capture = undefined;
      if (successor) {
        const next = requireParsed(successor, -1);
        const nextDay = (next.end ?? next.start)!.date;
        const offset = daysBetween((root.end ?? root.start)!.date, nextDay);
        if (!tasks.some(c => c.parentLine === parent.parentLine && c.title === next.title &&
            (c.end ?? c.start)?.date === nextDay && c.line !== parent.line)) {
          append.push(...taskLines(successor, update.continuation ?? parent.continuation, parent));
          for (const c of live.flatMap(child => {
            const source = byLine.get(child.line);
            return source ? [child, ...descendants(source)] : [child];
          })) {
            const line = moveAllDayTask(c, offset, now.date);
            const copy = requireParsed(line.replace(/\s+\^[\w-]+(?=\s|$)/g, ''), -1);
            const source = byLine.get(c.line);
            append.push(...taskLines(changeStatus(copy, ' ', now.date), source?.continuation, source));
          }
        }
      }
    }
    if (append.length) {
      const last = remaining.at(-1);
      const anchor = last ? (reordered ? last : lastInTree(last)) : parent;
      const change = edits.get(anchor.line) ?? { task: anchor, replacement: anchor.raw };
      change.append = [...change.append ?? [], ...append];
      edits.set(anchor.line, change);
    }
  }
  const result = replaceTaskLines(text, [...edits.values()]);
  return promote === undefined ? result : detach(result, promote, moved);
}

// Only propagate a direct checkbox edit in a known note. Opening a vault or
// receiving a multi-line update must never trigger a migration of old tasks.
export function syncTreeCheckboxes(text: string, before: Task[], after: Task[], now: Stamp) {
  const previous = new Map(before.map(t => [t.line, t]));
  const edits: LineChange[] = [];
  for (const task of after) {
    if (!task.children?.length) continue;
    const old = previous.get(task.line);
    if (old?.title !== task.title || old.children?.length !== task.children.length ||
        old.children.some((c, i) => c.title !== task.children![i].title || c.line !== task.children![i].line)) continue;
    const children = activeChildren(task);
    if (!children.length) continue;
    const changed = children.some(c => isDone(c.status) !== isDone(previous.get(c.line)!.status));
    // An editor can toggle just the checkbox and leave an obsolete completion date behind.
    for (const row of [task, ...children]) {
      const prior = previous.get(row.line)!;
      if (isDone(prior.status) && !isDone(row.status) && fieldValue(row, 'completion') &&
          prior.raw === row.prefix + prior.status + row.raw.slice(row.prefix.length + 1)) {
        edits.push({task:row, replacement:changeStatus(prior, row.status, now.date)});
      }
    }
    if (isDone(old.status) !== isDone(task.status)) {
      if (changed) continue;
      for (const c of children) {
        if (!isDone(task.status) && (childDate(c) ?? now.date) < now.date) continue;
        if (isDone(task.status) !== isDone(c.status)) edits.push({ task: c, replacement: changeStatus(c, task.status, now.date) });
      }
    } else if (changed) {
      const done = children.every(c => isDone(c.status));
      if (done !== isDone(task.status)) edits.push({task, replacement: changeStatus(task, done ? 'x' : ' ', now.date)});
    }
  }
  return edits.length ? replaceTaskLines(text, edits) : text;
}
