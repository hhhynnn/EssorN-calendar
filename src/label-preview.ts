import { Modal, setIcon, type App } from 'obsidian';
import { t } from './labels.ts';
import { palettes, type Palette } from './palettes.ts';
import { type TimelineLabel } from './settings.ts';
import { styleTaskCard } from './task-card.ts';
import { clock } from './time.ts';

export const paletteName = (p: Palette) => t(p.en, p.zh);
export const presetLabel = (p: Palette): TimelineLabel => ({ name: paletteName(p), color: p.light.stripe, palette: p.id });
const states = ['normal', 'hover', 'done'] as const;
type State = typeof states[number];
const stateNames = [t('Incomplete', '未完成'), t('Hover', '鼠标悬停'), t('Completed', '已完成')];
const examples = [
  t('Team sync', '项目周会'), t('Review plans', '整理需求'), t('Reading notes', '阅读笔记'), t('Groceries', '采购食材'),
  t('Park run', '公园慢跑'), t('Lunch', '朋友聚餐'), t('Writing', '撰写专栏'), t('Beach walk', '海边散步'),
  t('Gardening', '照料花草'), t('Check bills', '核对账单'), t('Coffee', '手冲咖啡'), t('Inbox', '整理邮件'),
];

export function action(parent: HTMLElement, text: string, fn: () => void, cls = '', icon?: string) {
  const button = parent.createEl('button', { attr: { type: 'button' }, cls });
  if (icon) setIcon(button.createSpan({ cls: 'ecn-icon' }), icon);
  button.createSpan({ text });
  button.addEventListener('click', fn);
  return button;
}

export function themeSwitch(parent: HTMLElement, dark: boolean, change: (dark: boolean) => void) {
  const group = parent.createDiv({ cls: 'ecn-l-switch', attr: { role: 'group', 'aria-label': t('Preview theme', '预览主题') } });
  const options = [action(group, t('Light', '浅色'), () => choose(false), '', 'sun'),
    action(group, t('Dark', '深色'), () => choose(true), '', 'moon')];
  function choose(value: boolean) {
    options.forEach((button, i) => button.setAttribute('aria-pressed', String(value === !!i)));
    change(value);
  }
  choose(dark);
  return choose;
}

export function sampleCard(parent: HTMLElement, label: TimelineLabel | undefined, title: string, detail: string,
  state: State = 'normal', live = false) {
  const card = parent.createSpan({ cls: 'ecn-sample' });
  const done = state === 'done';
  styleTaskCard(card, done, label);
  if (state === 'hover') card.addClass('is-hover');
  else if (live) {
    card.addClass('is-live');
    card.tabIndex = 0;
  }
  const line = card.createSpan({ cls: 'ecn-sample-title' });
  if (done) setIcon(line.createSpan(), 'check');
  line.createSpan({ text: title });
  card.createSpan({ cls: 'ecn-sample-detail', text: detail });
  return card;
}

export function statePreview(parent: HTMLElement, label: TimelineLabel, title?: string, time?: string) {
  parent.empty();
  const index = palettes.findIndex(p => p.id === label.palette);
  const example = title || examples[index] || t('Sample task', '示例任务');
  states.forEach((state, i) => {
    const col = parent.createDiv();
    col.createDiv({ text: stateNames[i], cls: 'ecn-l-muted' });
    const card = sampleCard(col, label, example, time || '13:30 – 14:00', state, true);
    if (state === 'hover') setIcon(card.createSpan({ cls: 'ecn-l-pointer' }), 'mouse-pointer-2');
  });
}

export class PaletteOverview extends Modal {
  constructor(app: App, private selected: string, private dark: boolean,
    private pick: (p: Palette) => void, private changeTheme: (dark: boolean) => void) { super(app); }

  onOpen() {
    this.modalEl.addClasses(['ecn-l-modal', 'ecn-l-overview']);
    this.setTitle(t('Palette overview', '配色总览'));
    const tabs = this.titleEl.createSpan({ cls: 'ecn-l-switch' });
    const area = this.contentEl.createDiv({ cls: 'ecn-l-overview-body' });
    const footer = this.contentEl.createDiv({ cls: 'ecn-l-footer' });
    const hint = footer.createSpan({ cls: 'ecn-l-muted' });
    const compare = action(tabs, t('States', '状态对照'), () => draw(false));
    const week = action(tabs, t('Week', '周视图'), () => draw(true));
    const draw = (showWeek: boolean) => {
      compare.setAttribute('aria-pressed', String(!showWeek));
      week.setAttribute('aria-pressed', String(showWeek));
      area.empty();
      area.toggleClass('is-week', showWeek);
      hint.setText(showWeek ? t('12 colors in a sample week', '周一至周五 · 12 种预选色') :
        t('Select a row to try its color.', '点击任意一行试用配色。'));
      if (showWeek) this.week(area);
      else this.matrix(area);
    };
    themeSwitch(footer, this.dark, value => {
      this.dark = value;
      this.modalEl.dataset.ecnTheme = value ? 'dark' : 'light';
      this.changeTheme(value);
      draw(week.getAttribute('aria-pressed') === 'true');
    });
  }

  private matrix(area: HTMLElement) {
    const head = area.createDiv({ cls: 'ecn-l-matrix ecn-l-muted' });
    for (const text of [t('Color', '预选色'), ...stateNames]) head.createSpan({ text });
    palettes.forEach((p, index) => {
      const label = presetLabel(p);
      const colors = this.dark ? p.dark : p.light;
      const row = area.createEl('button', { type: 'button', cls: 'ecn-l-matrix', attr: {
        'aria-pressed': String(p.id === this.selected), 'aria-label': paletteName(p),
      } });
      const meta = row.createSpan({ cls: 'ecn-l-meta' });
      const dot = meta.createSpan({ cls: 'ecn-l-dot' });
      dot.style.backgroundColor = colors.stripe;
      if (p.id === this.selected) setIcon(dot, 'check');
      const name = meta.createSpan({ text: paletteName(p) });
      name.createEl('small', { text: colors.stripe });
      const fills = [colors.wash, colors.hover, colors.done];
      states.forEach((state, i) => sampleCard(row, label, examples[index], fills[i], state));
      row.onclick = () => { this.pick(p); this.close(); };
    });
  }

  private week(area: HTMLElement) {
    const grid = area.createDiv({ cls: 'ecn-l-week' });
    grid.createDiv();
    for (const name of [t('Mon', '周一'), t('Tue', '周二'), t('Wed', '周三'), t('Thu', '周四'), t('Fri', '周五')]) {
      grid.createDiv({ cls: 'ecn-l-day', text: name });
    }
    const axis = grid.createDiv({ cls: 'ecn-l-axis' });
    for (let h = 8; h < 18; h++) axis.createDiv({ text: clock(60 * h) });
    const days = [
      [[0, 540, 60], [1, 640, 90], [8, 840, 90], [2, 1000, 60, 1]],
      [[4, 505, 65], [2, 600, 75], [6, 820, 90], [11, 970, 85]],
      [[9, 530, 75], [10, 680, 60], [0, 800, 75, 1], [7, 930, 90]],
      [[6, 570, 90], [5, 700, 75], [1, 860, 75], [3, 980, 75]],
      [[11, 510, 80, 1], [3, 630, 75], [10, 820, 70], [4, 935, 90]],
    ];
    for (const tasks of days) {
      const track = grid.createDiv({ cls: 'ecn-l-track' });
      for (const [i, start, length, done] of tasks) {
        const card = sampleCard(track, presetLabel(palettes[i]), examples[i], clock(start) + ' – ' + clock(start + length), done ? 'done' : 'normal');
        card.style.top = 'calc(' + (start - 480) / 6 + '% + 3px)';
        card.style.height = 'calc(' + length / 6 + '% - 6px)';
      }
    }
  }
}
