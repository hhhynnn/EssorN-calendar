import { Modal } from 'obsidian';
import { t } from './labels.ts';

type TitleField = HTMLInputElement | HTMLTextAreaElement;

function acceptTitleHint(this: TitleField, event: Event) {
  const key = event as KeyboardEvent;
  const field = this;
  if (key.key !== 'Tab' || key.shiftKey || key.ctrlKey || key.altKey || key.metaKey ||
      key.defaultPrevented || key.isComposing || key.keyCode === 229 || field.value || field.disabled || field.readOnly) return;
  key.preventDefault();
  key.stopPropagation();
  field.setRangeText(field.placeholder, 0, 0, 'end');
  field.dispatchEvent(new Event('input', { bubbles: true }));
}

export function setTitleHint(field: TitleField, hint: string, defaultText: string) {
  field.placeholder = hint || defaultText;
  if (hint) {
    field.dataset.ecnInheritedTitle = 'true';
    field.addEventListener('keydown', acceptTitleHint);
  } else {
    delete field.dataset.ecnInheritedTitle;
    field.removeEventListener('keydown', acceptTitleHint);
  }
}

// Accepting the placeholder alone leaves the saved title unchanged.
export function titleDraft(field: TitleField) {
  const value = field.value.trim();
  return field.dataset.ecnInheritedTitle && value === field.placeholder ? '' : value;
}

interface EditorActions {
  title: HTMLInputElement | HTMLTextAreaElement;
  save: (keepOpen?: boolean) => Promise<boolean | void>;
  saving: () => boolean;
  changed: () => boolean;
  removing?: () => boolean;
  dragging?: () => boolean;
}

function saveShortcuts(modal: Modal, save: (keepOpen: boolean) => void) {
  for (const key of ['s', 'Enter']) {
    modal.scope.register(['Mod'], key, event => {
      if (!event.isComposing && event.keyCode !== 229 && !event.repeat) save(key === 's');
      return false;
    });
  }
}

/** Keep shortcuts and backdrop handling scoped to the active task editor. */
export function bindTaskSave(editor: Modal, form: HTMLFormElement, submit: HTMLButtonElement, actions: EditorActions) {
  const { containerEl } = editor;
  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  let lastField: HTMLElement = actions.title;
  const trackField = (event: Event) => {
    const target = event.target as HTMLElement;
    if (target.matches('textarea, input[type=text]')) lastField = target;
  };
  form.addEventListener('focusin', trackField, options);
  form.addEventListener('input', trackField, options);
  let prompt: Modal | undefined;
  const ask = (after?: () => void) => {
    if (prompt) return;
    const dialog = prompt = new Modal(editor.app);
    const deleting = actions.removing?.();
    dialog.containerEl.addClass('ecn-save-layer');
    dialog.modalEl.addClass('ecn-save-dialog');
    dialog.setTitle(deleting ? t('Delete this subtask?', '删除此子任务？') : t('Save changes?', '保存这次修改？'));
    const field = actions.title;
    const name = field.value.trim() || (field.dataset.ecnInheritedTitle && field.placeholder) || t('Untitled task', '未命名任务');
    dialog.contentEl.createDiv({ cls: 'ecn-save-name', text: name, attr: { title: name } });
    const buttons = dialog.contentEl.createDiv({ cls: 'ecn-save-prompt ecn-dialog-actions' });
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
    choose(t('Don’t save', '不保存'), () => { editor.close(); after?.(); }, 'ecn-save-discard');
    const keep = choose(t('Keep editing', '继续编辑'), undefined, 'ecn-save-keep');
    const confirm = choose(deleting ? t('Confirm deletion', '确认删除') : t('Save', '保存'),
      () => void actions.save().then(saved => { if (saved) after?.(); }), deleting ? 'mod-warning' : 'mod-cta');
    confirm.disabled = !deleting && submit.disabled;
    dialog.onClose = () => {
      prompt = undefined;
      if (resume && !controller.signal.aborted) {
        const field = lastField.isConnected && !lastField.matches(':disabled') ? lastField : actions.title;
        field.focus({ preventScroll: true });
      }
    };
    if (!deleting) saveShortcuts(dialog, keepOpen => {
      if (confirm.disabled) return;
      if (!keepOpen) { confirm.click(); return; }
      dialog.close();
      void actions.save(true);
    });
    dialog.open();
    (deleting || confirm.disabled ? keep : confirm).focus();
  };
  controller.signal.addEventListener('abort', () => prompt?.close(), { once: true });
  const interacting = () => actions.dragging?.() || form.querySelector(':popover-open');
  saveShortcuts(editor, keepOpen => {
    if (submit.disabled || interacting() || prompt) return;
    if (actions.removing?.()) ask();
    else void actions.save(keepOpen);
  });
  let pressed: EventTarget | null = null;
  containerEl.addEventListener('pointerdown', event => {
    pressed = interacting() ? null : event.target;
  }, options);
  containerEl.addEventListener('click', event => {
    const target = event.target as HTMLElement;
    if (target !== containerEl && !target.matches('.modal-bg')) return;
    // Suppress Obsidian's backdrop dismissal even for an unchanged or just-saved task.
    event.preventDefault();
    event.stopPropagation();
    if (actions.saving() || prompt || event.button !== 0 || (event.detail && pressed !== target) || interacting()) return;
    if (actions.changed()) ask();
  }, options);
  const navigate = (open: () => void) => {
    if (prompt || actions.saving() || actions.removing?.() || controller.signal.aborted) return;
    if (actions.changed()) ask(open);
    else { editor.close(); open(); }
  };
  return Object.assign(controller, { navigate });
}
