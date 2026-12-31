import { Notice, setIcon, type App } from 'obsidian';
import { confirmLabelRemoval, TimelineLabelsDialog } from './label-dialog.ts';
import { quickLabel } from './label-settings.ts';
import { t } from './labels.ts';
import { applyLabelColor, findLabel, paletteFor, type TimelineLabel } from './settings.ts';
import { applyPalette } from './palettes.ts';
import type { TaskStore } from './store.ts';

export function taskLabelPicker(parent: HTMLElement, labels: readonly TimelineLabel[], original: string[],
  editor?: { app: App; store: Pick<TaskStore, 'labelUsage'>; setLabels: (labels: TimelineLabel[]) => Promise<void> }) {
  const section = parent.createDiv({ cls: 'ecn-task-tags' });
  const heading = editor && section.createDiv({ cls: 'ecn-task-section-label ecn-field-caption',
    attr: { role: 'heading', 'aria-level': '2' } });
  const options = section.createDiv({ cls: 'ecn-tag-options',
    attr: { role: 'group', 'aria-label': t('Task label', '任务标签') } });
  // Dropping a saved label must not turn it into a new chip or an edit to the task's Markdown.
  const noteTag = () => !labels.length || findLabel(original, labels) ? '' : original[0] ?? '';
  let noteOnly = noteTag();
  const initial = () => findLabel(original, labels)?.name ?? (labels.length ? noteOnly : '');
  let selected = initial();
  let input: HTMLInputElement | undefined;
  let pending = Promise.resolve();
  let persisted = labels;
  let undo: HTMLElement | undefined;
  const items = new Map<string, HTMLButtonElement>();

  function updateChoices(updated: TimelineLabel[]) {
    const unchanged = selected === initial();
    labels = updated;
    if (unchanged) selected = initial();
    else if (selected) selected = findLabel([selected], labels)?.name ?? initial();
  }

  // Keep the latest write observable so a task cannot be submitted ahead of its new label.
  function persist(updated: TimelineLabel[]) {
    updateChoices(updated);
    if (!editor) return;
    pending = editor.setLabels(updated).then(() => { persisted = updated; });
    void pending.catch((error: unknown) => {
      if (labels === updated) {
        labels = persisted;
        pending = Promise.resolve();
        selected = initial();
        undo?.remove();
        render();
      }
      new Notice(error instanceof Error ? error.message : String(error));
    });
  }
  const select = (value: string) => {
    const old = input;
    input = undefined;
    old?.remove();
    custom.hidden = false;
    selected = findLabel([value], labels)?.name ?? value;
    for (const [name, button] of items) button.setAttribute('aria-pressed', String(name === selected));
  };
  const remove = (label: TimelineLabel) => {
    const index = labels.indexOf(label);
    if (index < 0) return;
    const previous = selected;
    persist(labels.filter(other => other !== label));
    const afterRemoval = selected;
    render();
    undo?.remove();
    const line = undo = section.createDiv({ cls: 'ecn-tag-undo', attr: { role: 'status' } });
    line.createSpan({ text: t('Removed #', '已移除 #') + label.name });
    const button = line.createEl('button', { text: t('Undo', '撤销'), attr: { type: 'button' } });
    button.onclick = () => {
      line.remove();
      if (findLabel([label.name], labels)) return;
      const updated = [...labels];
      updated.splice(index, 0, label);
      persist(updated);
      if (selected === afterRemoval && previous === label.name) selected = previous;
      render();
    };
  };
  function chip(name: string, label?: TimelineLabel) {
    const item = options.createSpan({ cls: 'ecn-tag-item' });
    const button = item.createEl('button', { cls: 'ecn-tag-chip', attr: { type: 'button', title: name } });
    if (label) {
      applyLabelColor(item, label);
      const palette = paletteFor(label);
      if (palette) applyPalette(item, palette);
    }
    setIcon(button.createSpan({ cls: 'ecn-tag-check' }), 'check');
    button.createSpan({ text: name });
    button.onclick = () => select(selected === name ? '' : name);
    items.set(name, button);
    if (editor && label) {
      const cross = item.createEl('button', { cls: 'ecn-tag-remove', attr: {
        type: 'button', 'aria-label': t('Remove label ', '移除标签 ') + name,
      } });
      setIcon(cross, 'x');
      cross.onclick = () => confirmLabelRemoval(editor.app, editor.store, [label], () => remove(label));
    }
    return item;
  }
  const custom = options.createEl('button', { cls: 'ecn-tag-custom', attr: { type: 'button' } });
  setIcon(custom.createSpan({cls:'ecn-inline-icon'}), 'plus');
  custom.createSpan({ text: t('Custom', '自定义') });
  function render() {
    options.empty();
    items.clear();
    for (const label of labels) chip(label.name, label);
    // A tag that only exists in the note should stay visible until explicitly deselected.
    if (selected && !findLabel([selected], labels)) chip(selected);
    options.append(custom);
    select(selected);
  }
  render();

  function finish() {
    if (!input) return true;
    if (!input.value.trim()) { select(selected); return true; }
    const label = quickLabel(input.value, labels);
    if (!label) {
      input.setAttribute('aria-invalid', 'true');
      input.setCustomValidity(t('Invalid label name', '标签名不能包含空格或特殊符号'));
      input.reportValidity();
      return false;
    }
    if (!labels.includes(label)) {
      persist([...labels, label]);
      if (items.has(label.name)) {
        selected = label.name;
        render();
        return true;
      }
      options.insertBefore(chip(label.name, label), custom);
    }
    select(label.name);
    return true;
  }
  if (editor && heading) {
    const settings = heading.createEl('button', { attr: { type: 'button' }, cls: 'ecn-l-link ecn-manage-labels' });
    setIcon(settings.createSpan({cls:'ecn-inline-icon'}), 'sliders-horizontal');
    settings.createSpan({ text: t('Edit labels', '编辑标签') });
    settings.onclick = () => {
      if (!finish()) { input?.focus(); return; }
      new TimelineLabelsDialog(editor.app, labels, async updated => {
        await editor.setLabels(updated);
        pending = Promise.resolve();
        updateChoices(updated);
        persisted = updated;
        undo?.remove();
        render();
      }, editor.store, selected).open();
    };
  }
  custom.addEventListener('click', () => {
    custom.hidden = true;
    const field = options.createEl('input', { type: 'text', cls: 'ecn-tag-editor', attr: {
      placeholder: t('New label', '新标签'), 'aria-label': t('Custom label', '自定义标签'), autocomplete: 'off',
    } });
    input = field;
    field.addEventListener('input', () => { field.removeAttribute('aria-invalid'); field.setCustomValidity(''); });
    field.addEventListener('blur', () => { if (input === field) finish(); });
    field.addEventListener('keydown', event => {
      if (event.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') select(selected);
      else if (!finish()) return;
      custom.focus();
    });
    field.focus();
  });

  const read = () => {
    if (!finish()) { input?.focus(); return null; }
    return { selected, changed: selected !== initial() };
  };
  return Object.assign(read, {
    changed: () => selected !== initial() || !!input?.value.trim(),
    saved(tags: string[], submitted: string) {
      if (original.length !== tags.length || tags.some((tag, i) => tag !== original[i])) {
        original = tags;
        noteOnly = noteTag();
      }
      if (selected === submitted && !input && selected !== initial()) {
        selected = initial();
        render();
      }
    },
    flush: () => pending,
    cancelInput() {
      if (!input) return false;
      select(selected);
      custom.focus();
      return true;
    },
  });
}
