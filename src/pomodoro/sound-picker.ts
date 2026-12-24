import { setIcon } from 'obsidian';
import { t } from './labels.ts';
import { Alarm, tones, type Tone } from './sound.ts';

export const toneLabels: Record<Tone, string> = {
  wood: t('Wood block', '木鱼'), chime: t('Wind chimes', '风铃'), piano: t('Piano', '钢琴'),
  drop: t('Water drops', '水滴'), bowl: t('Singing bowl', '颂钵'), digital: t('Digital', '电子音'),
  fadingTriple: t('Fading triple', '渐弱三连音')
};

const paths: Record<Tone, string> = {
  wood: 'M5.7 9.4C7.4 8 10 7.5 13 8c4.6.6 8 4.5 8 8.5 0 2.4-2 4-5 4H7c-3.2 0-5-2.1-4.6-5.2.2-1.9 1.4-4.5 3.3-5.9ZM3 14h8l2-1.8M16.3 4.4l5-1.9M16.3 4.5a2.3 2.3 0 1 1-4.6 0 2.3 2.3 0 1 1 4.6 0',
  chime: 'M12 2v2m-7 7.4C5 7.5 7.8 4 12 4s7 3.5 7 7.4L20 13H4l1-1.6ZM9 13a3 3 0 0 0 6 0m-3 3.2V18m-1.5 0h3v4h-3zM8.5 9.7c.4-1 1-1.8 2-2.2',
  piano: 'M4 4h16q1.5 0 1.5 1.5v13Q21.5 20 20 20H4q-1.5 0-1.5-1.5v-13Q2.5 4 4 4zM8.8 4v16m6.4 0V4M8 4v9h1.6V4m4.8 0v9H16V4',
  drop: 'M12 2C10.7 5.4 4.9 10.8 4.9 15a7.1 7.1 0 0 0 14.2 0C19.1 10.8 13.3 5.4 12 2ZM8.6 15.1a3.4 3.4 0 0 0 2.6 3.3',
  bowl: 'M2.6 10.4h18.8c0 5-4.1 8.5-9.4 8.5s-9.4-3.5-9.4-8.5ZM8 21h8M4.4 7.8h15.2M13 7.5l6.4-5.1',
  digital: 'M2.5 10v4m4-7.5v11M10.5 3v18m4-14.5v11m4-9v7m3-5v3',
  fadingTriple: 'M2 8v8M4.5 4v16M7 8v8M10 9.5v5m2.5-7.5v10m2.5-7.5v5m3-4v3m2-4.5v6m2-4.5v3'
};

// A second modal stays above the scrollable settings form and keeps the form inert.
export function soundPicker(box: HTMLDialogElement, row: HTMLElement, initial: Tone, volume: HTMLInputElement) {
  let selected = initial;
  const preview = new Alarm();
  const trigger = row.createEl('button', {
    cls: 'pomo-sound-trigger', type: 'button', attr: { 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }
  });
  const value = trigger.createSpan({ text: toneLabels[initial] });
  setIcon(trigger.createSpan(), 'chevron-down');
  const popup = box.createEl('dialog', {
    cls: 'pomo-sound-menu', attr: { 'aria-label': t('Choose alarm sound', '选择提示音') }
  });
  const list = popup.createDiv({ cls: 'pomo-sound-list' });
  const buttons = tones.map(tone => {
    const button = list.createEl('button', { type: 'button', cls: 'pomo-sound-choice' });
    button.createSvg('svg', { cls: 'pomo-sound-symbol', attr: { viewBox: '0 0 24 24', 'aria-hidden': true } })
      .createSvg('path', { attr: { d: paths[tone] } });
    button.createSpan({ text: toneLabels[tone] });
    setIcon(button.createSpan({ cls: 'pomo-sound-mark' }), 'check');
    button.onclick = () => choose(tone);
    return button;
  });
  const footer = popup.createDiv({ cls: 'pomo-sound-footer ecn-dialog-actions' });
  const speaker = footer.createSpan();
  const status = footer.createSpan({ attr: { 'aria-live': 'polite' } });
  const confirm = footer.createEl('button', { cls: 'pomo-primary', type: 'button', text: t('Confirm', '确定') });

  function update() {
    value.setText(toneLabels[selected]);
    const muted = volume.valueAsNumber === 0;
    status.setText(muted ? t('Muted', '已静音') : toneLabels[selected]);
    setIcon(speaker, muted ? 'volume-x' : 'volume-2');
    buttons.forEach((button, i) => {
      const active = tones[i] === selected;
      button.ariaPressed = String(active);
      button.tabIndex = active ? 0 : -1;
    });
  }

  function choose(tone: Tone) {
    selected = tone;
    update();
    buttons[tones.indexOf(tone)].focus();
    void preview.play(tone, volume.valueAsNumber);
  }

  function position() {
    const anchor = trigger.getBoundingClientRect();
    const { innerWidth, innerHeight } = popup.win;
    const { offsetWidth: width, offsetHeight: height } = popup;
    const below = anchor.bottom + 6;
    const above = anchor.top - 6 - height;
    const y = below + height > innerHeight - 8 && above >= 8 ? above : below;
    popup.setCssProps({
      '--pomo-menu-x': Math.max(8, Math.min(anchor.right - width, innerWidth - width - 8)) + 'px',
      '--pomo-menu-y': Math.max(8, Math.min(y, innerHeight - height - 8)) + 'px'
    });
  }

  trigger.onclick = () => {
    if (popup.open) return;
    update();
    trigger.ariaExpanded = 'true';
    box.addClass('pomo-choosing');
    popup.showModal();
    position();
    popup.win.addEventListener('resize', position);
    const active = buttons[tones.indexOf(selected)];
    active.focus({ preventScroll: true });
    active.scrollIntoView({ block: 'nearest' });
  };
  popup.oncancel = e => e.preventDefault();
  popup.onkeydown = e => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const next = (tones.indexOf(selected) + (e.key === 'ArrowDown' ? 1 : -1) + tones.length) % tones.length;
    choose(tones[next]);
  };
  confirm.onclick = () => {
    preview.stop();
    popup.win.removeEventListener('resize', position);
    trigger.ariaExpanded = 'false';
    box.removeClass('pomo-choosing');
    popup.close();
    trigger.focus({ preventScroll: true });
  };
  box.addEventListener('close', () => {
    popup.win.removeEventListener('resize', position);
    preview.dispose();
  }, { once: true });
  return () => selected;
}
