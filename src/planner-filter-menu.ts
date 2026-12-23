import { Platform, setIcon } from 'obsidian';
import { t } from './labels.ts';
import { statuses } from './month-layout.ts';
import { PlannerFilter, uncategorized } from './planner-filter.ts';
import { statusNames } from './planner-month.ts';
import { applyLabelColor } from './settings.ts';
import { trackTaskMenu } from './task-menu.ts';
import { clamp } from './time.ts';

const categoryTitle = () => t('Category', '分类');
const categoryName = (key: string) => key === uncategorized ? t('Uncategorized', '未分类') : key;

function summary(filter: PlannerFilter) {
  if (filter.size === undefined) return t('All', '全部');
  if (filter.single) return categoryName(filter.single);
  return t(filter.size + ' selected', '已选 ' + filter.size + ' 类');
}

export function filterText(filter: PlannerFilter) {
  const status = statusNames[filter.status];
  if (filter.size === undefined) return status;
  const label = filter.single ? categoryName(filter.single) : filter.size
    ? t(filter.size + ' categories', filter.size + ' 个分类') : t('No categories', '未选分类');
  return filter.status === 'all' ? label : label + ' · ' + status;
}

export function openPlannerFilter(anchor: HTMLElement, filter: PlannerFilter,
  counts: () => Map<string, number>, changed: () => void) {
  const { doc, win } = anchor;
  const listeners = new AbortController();
  const { signal } = listeners;
  const root = doc.body.createDiv({ cls: 'ecn-filter-menu', attr: {
    role: 'dialog', 'aria-label': t('Filter tasks', '筛选任务'),
  } });
  const close = (restore = false) => {
    if (signal.aborted) return;
    listeners.abort();
    root.remove();
    anchor.setAttribute('aria-expanded', 'false');
    if (restore && anchor.isConnected) anchor.focus({ preventScroll: true });
  };
  trackTaskMenu(doc, root, close, signal, anchor);
  anchor.setAttribute('aria-expanded', 'true');

  const main = root.createDiv({ cls: 'ef-main' });
  const button = (parent: HTMLElement, cls: string, text?: string) =>
    parent.createEl('button', { type: 'button', cls, text });
  const icon = (el: HTMLElement, name: string, cls = '') => {
    const wrap = el.createSpan({ cls, attr: { 'aria-hidden': 'true' } });
    setIcon(wrap, name);
  };
  const states = main.createDiv({ cls: 'ef-states' });
  states.createDiv({ cls: 'ef-heading', text: t('Task status', '任务状态') });
  const statusButtons = statuses.map(status => {
    const btn = button(states, 'ef-status', statusNames[status]);
    icon(btn, 'check');
    btn.onclick = () => {
      close(true);
      if (filter.status === status) return;
      filter.status = status;
      changed();
    };
    return btn;
  });
  const expand = button(main, 'ef-expand', categoryTitle());
  const caption = expand.createSpan();
  icon(expand, 'chevron-right');
  const sub = root.createDiv({ cls: 'ef-sub', attr: { role: 'group', 'aria-label': categoryTitle() } });
  sub.hidden = true;
  const back = button(sub, 'ef-back');
  icon(back, 'chevron-left');
  back.createSpan({ text: categoryTitle() });
  const search = sub.createDiv({ cls: 'ef-search' });
  icon(search, 'search');
  const input = search.createEl('input', { type: 'text', placeholder: t('Search categories', '搜索分类') });
  const clear = button(search, 'ef-clear');
  clear.setAttribute('aria-label', t('Clear search', '清空搜索'));
  icon(clear, 'x');
  const checkbox = (parent: HTMLElement) => {
    const btn = button(parent, 'ef-check');
    btn.setAttribute('role', 'checkbox');
    icon(btn, 'check', 'ef-box');
    return btn;
  };
  const all = checkbox(sub);
  all.createSpan({ text: t('Select all', '全选') });
  const total = all.createSpan({ cls: 'ef-total' });
  const list = sub.createDiv({ cls: 'ef-list' });
  const empty = sub.createDiv({ cls: 'ef-empty', text: t('No matching categories', '没有匹配的分类') });
  let matches: string[] = [];
  let totals = new Map<string, number>();
  const rows = filter.keys.map(key => {
    const row = list.createDiv({ cls: 'ef-row' });
    const pick = checkbox(row);
    const dot = pick.createSpan({ cls: 'ef-dot' });
    const label = filter.labels.find(item => item.name === key);
    if (label) applyLabelColor(dot, label);
    const name = categoryName(key);
    pick.createSpan({ cls: 'ef-name', text: name });
    const count = pick.createSpan({ cls: 'ef-count' });
    const only = button(row, 'ef-only', t('Only', '仅筛选此项'));
    only.setAttribute('aria-label', t('Show only ', '仅筛选') + name);
    pick.onclick = () => { filter.toggle([key]); changed(); };
    only.onclick = () => { filter.only(key); changed(); };
    return { key, name, row, pick, count };
  });
  all.onclick = () => { filter.toggle(matches); changed(); };

  // Changing the filter caption resizes the trigger. Keep the panel still under the pointer.
  let rect = anchor.getBoundingClientRect();
  const position = () => {
    const compact = Platform.isPhone || win.innerWidth < 464;
    root.toggleClass('is-compact', compact);
    main.hidden = compact && !sub.hidden;
    back.hidden = !compact;
    const left = clamp(rect.left, 8, win.innerWidth - root.offsetWidth - 8);
    const top = clamp(rect.bottom + 4, 8, win.innerHeight - root.offsetHeight - 8);
    root.style.left = left + 'px';
    root.style.top = top + 'px';
  };
  const searchRows = () => {
    const searchText = input.value.trim().toLowerCase();
    clear.hidden = !input.value;
    matches = [];
    let selected = 0, shown = 0, available = 0;
    for (const { key, name, row, pick, count } of rows) {
      row.hidden = !name.toLowerCase().includes(searchText);
      if (row.hidden) continue;
      matches.push(key);
      const n = totals.get(key) ?? 0;
      count.setText(String(n));
      available += n;
      const active = filter.includes(key);
      pick.setAttribute('aria-checked', String(active));
      if (active) { selected++; shown += n; }
    }
    empty.hidden = !!matches.length;
    all.hidden = !matches.length;
    list.hidden = !matches.length;
    const mixed = selected > 0 && selected < matches.length;
    all.setAttribute('aria-checked', mixed ? 'mixed' : String(selected > 0));
    setIcon(all.firstElementChild as HTMLElement, mixed ? 'minus' : 'check');
    const number = (shown === available ? '' : shown + ' / ') + available;
    total.setText(t(number + ' tasks', number + ' 项任务'));
  };
  const refresh = () => {
    if (signal.aborted) return;
    statusButtons.forEach((btn, i) => btn.setAttribute('aria-pressed', String(filter.status === statuses[i])));
    caption.setText(summary(filter));
    expand.setAttribute('aria-expanded', String(!sub.hidden));
    if (!sub.hidden) {
      totals = counts();
      searchRows();
    }
    position();
  };
  const toggle = () => {
    sub.hidden = !sub.hidden;
    refresh();
    if (sub.hidden) expand.focus();
    else if (!Platform.isMobile) input.focus();
  };
  expand.onclick = back.onclick = toggle;
  input.oninput = searchRows;
  const resetSearch = () => { input.value = ''; searchRows(); input.focus(); };
  clear.onclick = resetSearch;
  root.addEventListener('keydown', event => {
    if (event.isComposing) return;
    const key = event.key;
    if (key === 'Escape') {
      if (!sub.hidden && input.value) resetSearch();
      else if (!sub.hidden) toggle();
      else close(true);
    } else if (key === 'ArrowRight' && event.target === expand && sub.hidden) toggle();
    else if (key === 'ArrowLeft' && !sub.hidden && event.target !== input) toggle();
    else if (key === 'ArrowDown' || key === 'ArrowUp') {
      const scope = sub.contains(event.target as Node) ? sub : main;
      const items = Array.from(scope.querySelectorAll<HTMLElement>('input,button:not(.ef-only,.ef-clear)'))
        .filter(item => !item.closest('[hidden]'));
      const index = items.indexOf(doc.activeElement as HTMLElement);
      items[(index + items.length + (key === 'ArrowDown' ? 1 : -1)) % items.length]?.focus();
    } else return;
    event.preventDefault();
    event.stopPropagation();
  });
  root.addEventListener('focusout', event => {
    if (event.relatedTarget && !root.contains(event.relatedTarget as Node) && event.relatedTarget !== anchor) close();
  });
  win.addEventListener('resize', () => { rect = anchor.getBoundingClientRect(); position(); }, { signal });
  refresh();
  statusButtons[statuses.indexOf(filter.status)].focus({ preventScroll: true });
  return { close, refresh };
}
