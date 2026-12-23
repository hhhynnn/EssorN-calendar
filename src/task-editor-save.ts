import { Modal } from 'obsidian';
import { t } from './labels.ts';

interface EditorActions {
  title: HTMLInputElement | HTMLTextAreaElement;
  save: (keepOpen?: boolean) => Promise<boolean | void>;
  changed: () => boolean;
  autoSave?: () => boolean;
  removing?: () => boolean;
  dragging?: () => boolean;
}

/** Keep shortcuts and backdrop handling scoped to the active task editor. */
export function bindTaskSave(editor: Modal, form: HTMLFormElement, submit: HTMLButtonElement, actions: EditorActions) {
  const { containerEl, modalEl, contentEl } = editor;
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  let lastField: HTMLElement = actions.title;
  form.addEventListener('focusin', event => {
    const target = event.target as HTMLElement;
    if (target.matches('textarea, input[type=text]')) lastField = target;
  }, options);
  let prompt: Modal | undefined;
  let savedHere = false;
  const ask = () => {
    if (prompt) return;
    const dialog = prompt = new Modal(editor.app);
    const deleting = actions.removing?.();
    dialog.containerEl.addClass('ecn-save-layer');
    dialog.modalEl.addClass('ecn-save-dialog');
    dialog.setTitle(deleting ? t('Delete this subtask?', '删除此子任务？') : t('Save changes?', '保存这次修改？'));
    const name = actions.title.value.trim() || t('Untitled task', '未命名任务');
    dialog.contentEl.createDiv({ cls: 'ecn-save-name', text: name, attr: { title: name } });
    const buttons = dialog.contentEl.createDiv({ cls: 'ecn-save-prompt' });
    let resume = true;
    const choose = (text: string, run?: () => void, cls?: string) => {
      const button = buttons.createEl('button', { text, cls, type: 'button' });
      button.onclick = () => {
        resume = !run;
        dialog.close();
        run?.();
      };
      return button;
    };
    choose(t('Don’t save', '不保存'), () => editor.close(), 'ecn-save-discard');
    const keep = choose(t('Keep editing', '继续编辑'), undefined, 'ecn-save-keep');
    const confirm = choose(deleting ? t('Confirm deletion', '确认删除') : t('Save', '保存'),
      () => void actions.save(), deleting ? 'mod-warning' : 'mod-cta');
    dialog.onClose = () => {
      prompt = undefined;
      if (resume && !controller.signal.aborted) {
        const field = lastField.isConnected && !lastField.matches(':disabled') ? lastField : actions.title;
        field.focus({ preventScroll: true });
      }
    };
    if (!deleting) dialog.scope.register(['Mod'], 's', event => {
      if (!event.isComposing && !event.repeat) confirm.click();
      return false;
    });
    dialog.open();
    (deleting ? keep : confirm).focus();
  };
  controller.signal.addEventListener('abort', () => prompt?.close(), { once: true });
  const interacting = () => actions.dragging?.() || form.querySelector(':popover-open');
  editor.scope.register(['Mod'], 's', event => {
    if (!event.isComposing && !event.repeat && !submit.disabled && !interacting() && !prompt) {
      if (actions.removing?.()) ask();
      else void actions.save(true).then(saved => {
        if (saved) savedHere = true;
      });
    }
    return false;
  });
  let pressed: EventTarget | null = null;
  containerEl.addEventListener('pointerdown', event => {
    pressed = interacting() ? null : event.target;
  }, options);
  containerEl.addEventListener('click', event => {
    const target = event.target as HTMLElement;
    if (target !== containerEl && target !== modalEl && target !== contentEl && !target.matches(
      '.modal-bg, .ecn-task-form, .ecn-edit-card, .ecn-edit-heading, .ecn-edit-times, .ecn-edit-labels, ' +
      '.ecn-children, .ecn-child-list, .ecn-child-row, .ecn-new-child, .ecn-edit-actions')) return;
    // Untouched editors use the native backdrop. After a shortcut save, blank card space also dismisses.
    const blocked = submit.disabled || prompt || event.button !== 0 || (event.detail && pressed !== target);
    const changed = actions.changed();
    const adding = actions.autoSave?.();
    if (!blocked && !changed && !adding && !savedHere) return;
    event.preventDefault();
    event.stopPropagation();
    if (blocked) return;
    if (changed) ask();
    else if (adding) void actions.save();
    else editor.close();
  }, options);
  return controller;
}
