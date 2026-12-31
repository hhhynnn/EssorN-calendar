import { Modal, Notice, setIcon, type App } from 'obsidian';
import { saveShortcut, t } from './labels.ts';
import { draftLabel, cleanLabel, editedLabel, labelIssue, newLabel, type LabelDraft } from './label-settings.ts';
import { action, paletteName, PaletteOverview, statePreview, themeSwitch } from './label-preview.ts';
import { palettes } from './palettes.ts';
import { applyLabelColor, type TimelineLabel } from './settings.ts';
import type { TaskStore } from './store.ts';

class ConfirmChange extends Modal {
  constructor(app: App, private heading: string, private message: string, private confirmText: string,
    private accept: () => void) { super(app); }
  onOpen() {
    this.modalEl.addClass('ecn-l-confirm');
    this.setTitle(this.heading);
    this.contentEl.createEl('p', { text: this.message });
    const buttons = this.contentEl.createDiv({ cls: 'modal-button-container ecn-dialog-actions' });
    action(buttons, t('Cancel', '取消'), () => this.close());
    action(buttons, this.confirmText, () => { this.close(); this.accept(); }, 'mod-warning');
  }
}

export function confirmLabelRemoval(app: App, store: Pick<TaskStore, 'labelUsage'>,
  labels: readonly TimelineLabel[], remove: () => void, clearAll = false) {
  const count = labels.length ? store.labelUsage(labels) : 0;
  if (count === 0) { remove(); return; }
  const title = clearAll ? t('Clear all labels?', '清空全部标签？')
    : t('Remove #' + labels[0].name + '?', '移除标签「#' + labels[0].name + '」？');
  const usage = count === undefined
    ? t('Notes are still being indexed. Some tasks may use these labels.', '笔记仍在索引中，可能有关联任务。')
    : t(`${count} ${count === 1 ? 'task uses' : 'tasks use'} ${clearAll ? 'these labels' : 'this label'}.`, `已关联 ${count} 个任务。`);
  new ConfirmChange(app, title, usage + t(' Tasks and tags in your notes will be kept.', '笔记中的任务和标签文字都会保留。'),
    clearAll ? t('Clear all', '确认清空') : t('Remove', '确认移除'), remove).open();
}

const issues = {
  empty: t('Enter a label name.', '请输入标签名称。'),
  invalid: t('Use letters, numbers, hyphens, underscores or / for nested tags.', '可用文字、数字、短横线和下划线，以 / 分级，不能有空格。'),
  taken: t('This name or alias is already in use.', '这个名称已被其他标签或其旧名称使用。'),
};

export class TimelineLabelsDialog extends Modal {
  private rows: LabelDraft[];
  private active?: LabelDraft;
  private list!: HTMLElement;
  private count!: HTMLElement;
  private pane!: HTMLElement;
  private remove!: HTMLButtonElement;
  private clear!: HTMLButtonElement;
  private save!: HTMLButtonElement;
  private dark = false;
  private saving = false;

  constructor(app: App, private labels: readonly TimelineLabel[], private persist: (labels: TimelineLabel[]) => Promise<void>,
    private store: Pick<TaskStore, 'labelUsage'>, selected?: string) {
    super(app);
    this.rows = labels.map(draftLabel);
    this.active = this.rows.find(row => row.name === selected) ?? this.rows[0];
  }

  override open() {
    super.open();
    // Obsidian focuses the first button, which would make Enter clear the whole list.
    this.list.querySelector<HTMLElement>('[aria-current=true]')?.focus({ preventScroll: true });
  }

  onOpen() {
    this.setTitle(t('Label settings', '标签设置'));
    this.modalEl.addClass('ecn-l-modal');
    const icon = this.titleEl.createSpan();
    setIcon(icon, 'tag');
    this.titleEl.prepend(icon);
    this.dark = this.modalEl.doc.body.hasClass('theme-dark');
    const split = this.contentEl.createDiv({ cls: 'ecn-l-split' });
    const rail = split.createDiv({ cls: 'ecn-l-rail' });
    const tools = rail.createDiv({ cls: 'ecn-l-rail-heading' });
    const heading = tools.createDiv({ cls: 'ecn-l-muted', text: t('My labels', '我的标签') });
    this.count = heading.createSpan();
    this.clear = action(tools, t('Clear all', '清空'), () => this.removeLabels('all'), 'ecn-l-link ecn-l-clear');
    this.list = rail.createDiv({ cls: 'ecn-l-list' });
    const add = action(rail, t('New label', '新建标签'), () => this.add(), 'ecn-l-link ecn-l-add', 'plus');
    add.setAttribute('aria-label', t('New label', '新建标签'));
    this.pane = split.createDiv({ cls: 'ecn-l-pane' });
    const footer = this.contentEl.createDiv({ cls: 'ecn-l-footer ecn-edit-actions' });
    this.remove = action(footer, t('Remove label', '移除标签'), () => this.removeLabels('active'), 'ecn-l-remove', 'trash-2');
    action(footer, t('Cancel', '取消'), () => this.close(), 'ecn-edit-cancel');
    this.save = action(footer, t('Save', '保存'), () => void this.submit(), 'mod-cta');
    this.save.createEl('kbd', { text: saveShortcut });
    for (const key of ['s', 'Enter']) {
      this.scope.register(['Mod'], key, event => {
        if (!event.isComposing && !event.repeat) void this.submit();
        return false;
      });
    }
    this.render();
  }

  private add() {
    const empty = this.rows.find(row => !cleanLabel(row.name));
    const row = empty ?? newLabel(this.rows);
    if (!empty) this.rows.push(row);
    this.active = row;
    this.render(true);
    this.pane.querySelector('input')?.focus();
  }

  private removeLabels(which: 'active' | 'all') {
    if (!this.active) return;
    const index = which === 'all' ? 0 : this.rows.indexOf(this.active);
    const rows = which === 'all' ? this.rows : [this.active];
    const labels = rows.flatMap(row => row.original ? [row.original] : []);
    confirmLabelRemoval(this.app, this.store, labels, () => {
      this.rows.splice(index, rows.length);
      this.active = this.rows[index] ?? this.rows[index - 1];
      this.render();
    }, which === 'all');
  }

  private renderList() {
    this.count.setText(String(this.rows.length));
    this.clear.hidden = this.rows.length < 2;
    this.list.empty();
    for (const row of this.rows) {
      const button = this.list.createEl('button', { type: 'button', attr: { 'aria-current': String(row === this.active) } });
      const label = editedLabel(row);
      applyLabelColor(button.createSpan({ cls: 'ecn-l-dot' }), label);
      const text = label.name || t('New label', '新标签');
      button.createSpan({ cls: 'ecn-l-item', text });
      button.title = text;
      if (row === this.active) setIcon(button.createSpan({ cls: 'ecn-l-arrow' }), 'chevron-right');
      button.onclick = () => {
        this.active = row;
        this.render();
        this.list.querySelector<HTMLElement>('[aria-current=true]')?.focus({ preventScroll: true });
      };
    }
    this.list.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  private render(fresh = false) {
    this.renderList();
    this.pane.empty();
    const row = this.active;
    this.remove.hidden = !row;
    if (!row) {
      const empty = this.pane.createDiv({ cls: 'ecn-l-empty', text: t('No saved labels', '还没有常用标签') });
      action(empty, t('New label', '新建标签'), () => this.add(), 'ecn-l-link', 'plus');
      return;
    }
    const field = this.pane.createEl('label', { cls: 'ecn-l-name', text: t('Label name', '标签名称') });
    const box = field.createSpan({ cls: 'ecn-l-input' });
    box.createSpan({ text: '#', attr: { 'aria-hidden': 'true' } });
    const input = box.createEl('input', { type: 'text', attr: {
      autocomplete: 'off', spellcheck: 'false', placeholder: t('Enter a name', '输入标签名称'),
    } });
    input.value = row.name;
    const hint = this.pane.createDiv({ cls: 'ecn-l-hint', attr: { 'aria-live': 'polite' } });
    const title = this.pane.createDiv({ cls: 'ecn-l-line', text: t('Label color', '标签颜色') });
    action(title, t('All colors', '配色总览'), () => {
      new PaletteOverview(this.app, row.palette, this.dark, palette => {
        row.palette = palette.id;
        this.render();
      }, chooseTheme).open();
    }, 'ecn-l-link', 'layout-grid');
    const palette = this.pane.createDiv({ cls: 'ecn-l-colors', attr: {
      role: 'radiogroup', 'aria-label': t('Label color', '标签颜色'),
    } });
    const footer = this.pane.createDiv({ cls: 'ecn-l-line ecn-l-preview', text: t('Calendar preview', '日程预览') });
    const preview = this.pane.createDiv({ cls: 'ecn-l-examples', attr: { 'aria-live': 'polite' } });
    const chooseTheme = themeSwitch(footer, this.dark, dark => {
      this.dark = dark;
      this.modalEl.dataset.ecnTheme = dark ? 'dark' : 'light';
    });
    const update = () => {
      const issue = labelIssue(row, this.rows);
      input.setAttribute('aria-invalid', String(!!issue));
      hint.toggleClass('is-error', !!issue);
      const old = row.original?.name;
      hint.setText(issue ? issues[issue] : old && old !== cleanLabel(row.name)
        ? t('Existing #' + old + ' tags will still match. Your notes stay unchanged.',
          '原笔记中的 #' + old + ' 会保留，已有任务仍使用这组配色。') : '');
      const selected = this.list.querySelector<HTMLElement>('[aria-current=true]');
      if (selected) {
        selected.title = cleanLabel(row.name) || t('New label', '新标签');
        selected.querySelector('.ecn-l-item')!.setText(selected.title);
      }
    };
    input.oninput = () => {
      row.name = input.value.replace(/^#/, '');
      if (row.name !== input.value) input.value = row.name;
      update();
    };
    if (!fresh) update();
    const choices: { id: LabelDraft['palette']; name: string; light: string; dark: string }[] = palettes.map(p => ({ id: p.id, name: paletteName(p), light: p.light.stripe, dark: p.dark.stripe }));
    if (row.original && draftLabel(row.original).palette === 'custom') {
      choices.push({ id: 'custom', name: t('Original', '原颜色'), light: row.original.color, dark: 'color-mix(in srgb, ' + row.original.color + ' 70%, white)' });
    }
    for (const color of choices) {
      const others = this.rows.filter(other => other !== row && other.palette === color.id).map(other => cleanLabel(other.name));
      const choice = palette.createEl('label', { attr: { title: [color.name, ...others].join(' · ') } });
      const radio = choice.createEl('input', { type: 'radio', value: color.id, attr: { name: 'ecn-label-color' } });
      radio.checked = row.palette === color.id;
      const dot = choice.createSpan({ cls: 'ecn-l-color' });
      dot.style.setProperty('--ecn-swatch', 'light-dark(' + color.light + ', ' + color.dark + ')');
      setIcon(dot, 'check');
      choice.createSpan({ text: color.name });
      radio.onchange = () => {
        row.palette = color.id;
        this.renderList();
        statePreview(preview, editedLabel(row));
      };
    }
    statePreview(preview, editedLabel(row));
  }

  private async submit() {
    if (this.saving) return;
    const bad = this.rows.find(row => row.name !== row.original?.name && labelIssue(row, this.rows))
      ?? this.rows.find(row => labelIssue(row, this.rows));
    if (bad) {
      this.active = bad;
      this.render();
      this.pane.querySelector('input')?.focus();
      return;
    }
    this.saving = this.save.disabled = true;
    this.contentEl.inert = true;
    try {
      await this.persist(this.rows.map(editedLabel));
      super.close();
    } catch (error) {
      this.contentEl.inert = false;
      this.saving = this.save.disabled = false;
      new Notice(error instanceof Error ? error.message : String(error));
    }
  }

  close() {
    if (this.saving) return;
    if (this.rows.length === this.labels.length && this.rows.every((row, i) =>
      row.original === this.labels[i] && row.name === row.original.name && row.palette === draftLabel(row.original).palette)) {
      super.close();
      return;
    }
    new ConfirmChange(this.app, t('Discard changes?', '放弃更改？'),
      t('Your label changes have not been saved.', '本次标签修改尚未保存。'),
      t('Discard', '放弃更改'), () => super.close()).open();
  }

  onClose() { this.contentEl.empty(); }
}
