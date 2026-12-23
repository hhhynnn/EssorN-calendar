import { t } from './labels.ts';
import { Platform, setIcon } from 'obsidian';
import type { FocusController } from './controller.ts';

export function digit(parent: HTMLElement, plugin: FocusController, unit: 1 | 60) {
  const minute = unit === 60;
  const label = minute ? t('minutes', '分钟') : t('seconds', '秒');
  const wrap = parent.createSpan({ cls: 'pomo-digit-wrap' });
  const step = (direction: 1 | -1) => {
    const increase = direction === 1;
    const button = wrap.createEl('button', {
      cls: 'pomo-step ' + (increase ? 'pomo-up' : 'pomo-down'),
      attr: { 'aria-label': (increase ? t('Increase ', '增加一') : t('Decrease ', '减少一')) + label }
    });
    setIcon(button, increase ? 'chevron-up' : 'chevron-down');
    button.onclick = () => plugin.change(timer => timer.adjust(unit * direction));
  };
  step(1);
  const face = wrap.createEl('button', { cls: 'pomo-digit', attr: {
    'aria-label': t('Edit ', '修改') + label, title: t('Click to edit, drag or scroll to adjust ', '点击编辑，上下拖动或滚轮调整') + label
  } });
  const input = wrap.createEl('input', { cls: 'pomo-editor', type: 'number', attr: {
    'aria-label': label, min: '0', max: minute ? '120' : '59', step: '1', inputmode: 'numeric'
  } });
  input.hidden = true;
  step(-1);
  let original = 0;
  let dragged = false;
  let wheel = 0;
  let drag: { id: number; y: number; seconds: number; steps: number } | undefined;

  function finish(commit: boolean) {
    if (input.hidden) return;
    input.hidden = true;
    wrap.removeClass('is-editing');
    if (commit && input.value !== '' && input.validity.valid) {
      const value = input.valueAsNumber;
      const seconds = minute ? value * 60 + original % 60 : Math.floor(original / 60) * 60 + value;
      plugin.change(timer => timer.setSeconds(seconds));
    }
  }
  face.onclick = e => {
    if (dragged && e.detail) { dragged = false; return; }
    plugin.tick();
    original = Math.max(0, Math.ceil(plugin.timer.remainingMs / 1000));
    input.valueAsNumber = minute ? Math.floor(original / 60) : original % 60;
    wrap.addClass('is-editing');
    input.hidden = false;
    input.focus();
    input.select();
  };
  input.onblur = () => finish(true);
  input.onkeydown = e => {
    if (e.key !== 'Enter' && e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    finish(e.key === 'Enter');
    face.focus();
  };
  face.onkeydown = e => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      plugin.change(timer => timer.adjust(e.key === 'ArrowUp' ? unit : -unit));
    }
  };
  face.addEventListener('wheel', e => {
    if (e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    // With macOS natural scrolling, an upward swipe produces a positive pixel delta.
    const pixels = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1);
    const delta = Platform.isMacOS && e.deltaMode === 0 ? pixels : -pixels;
    if (wheel * delta < 0) wheel = 0;
    wheel += delta;
    if (Math.abs(wheel) >= 24) {
      plugin.change(timer => timer.adjust(wheel > 0 ? unit : -unit));
      wheel = 0;
    }
  }, { passive: false });
  face.onpointerdown = e => {
    if (e.button !== 0) return;
    plugin.tick();
    dragged = false;
    drag = { id: e.pointerId, y: e.clientY, seconds: Math.ceil(plugin.timer.remainingMs / 1000), steps: 0 };
    face.setPointerCapture(e.pointerId);
  };
  face.onpointermove = e => {
    if (!drag || drag.id !== e.pointerId) return;
    const steps = Math.trunc((drag.y - e.clientY) / 10);
    if (steps !== drag.steps) {
      drag.steps = steps;
      dragged = true;
      const value = drag.seconds + steps * unit;
      plugin.change(timer => timer.setSeconds(value));
    }
  };
  face.onlostpointercapture = () => { drag = undefined; };
  return face;
}
