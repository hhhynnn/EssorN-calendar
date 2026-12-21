import { t } from './labels.ts';
import { applyLabelColor, findLabel, tagName } from './settings.ts';
import type { TimelineLabel } from './settings.ts';

export function taskLabelPicker(parent: HTMLElement, labels: readonly TimelineLabel[], original: string[]) {
  const section = parent.createDiv({ cls: 'ecn-task-tags' });
  const caption = t('Task label', '任务标签');
  section.createDiv({ cls: 'ecn-task-section-label', text: caption });
  const options = section.createDiv({ cls: 'ecn-tag-options', attr: { role: 'group', 'aria-label': caption } });
  const initial = findLabel(original, labels)?.name ?? original[0] ?? '';
  let selected = initial;
  let input: HTMLInputElement | undefined;
  const presets = labels.map(label => {
    const button = options.createEl('button', { text: label.name, attr: { type: 'button' } });
    applyLabelColor(button, label);
    button.addEventListener('click', () => select(selected === label.name ? '' : label.name));
    return { name: label.name, button };
  });
  const custom = options.createEl('button', { cls: 'ecn-tag-custom', attr: { type: 'button' } });
  const customText = t('Custom', '自定义');
  const customValue = () => presets.some(preset => preset.name === selected) ? '' : selected;
  const select = (value: string) => {
    const editor = input;
    input = undefined;
    editor?.remove();
    selected = findLabel([value], labels)?.name ?? value;
    for (const { name, button } of presets) button.setAttribute('aria-pressed', String(selected === name));
    custom.hidden = false;
    custom.textContent = customValue() || customText;
    custom.setAttribute('aria-pressed', String(!!customValue()));
  };
  select(initial);

  const finish = () => {
    if (!input) return true;
    const value = input.value.trim();
    const name = value.replace(/^#/, '');
    if (value && !tagName.test(name)) {
      input.setAttribute('aria-invalid', 'true');
      return false;
    }
    select(name || (customValue() ? '' : selected));
    return true;
  };
  custom.addEventListener('click', () => {
    custom.hidden = true;
    const editor = options.createEl('input', { type: 'text', cls: 'ecn-tag-editor', attr: {
      placeholder: t('New label', '新标签'), 'aria-label': t('Custom label', '自定义标签'), autocomplete: 'off',
    } });
    input = editor;
    editor.value = customValue();
    editor.addEventListener('input', () => editor.removeAttribute('aria-invalid'));
    editor.addEventListener('blur', () => { if (input === editor) finish(); });
    editor.addEventListener('keydown', event => {
      if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key !== 'Enter' && event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') select(selected);
      else if (!finish()) return;
      custom.focus();
    });
    editor.focus();
    editor.select();
  });

  return () => {
    if (!finish()) {
      input?.focus();
      return null;
    }
    return { selected, changed: selected !== initial };
  };
}
