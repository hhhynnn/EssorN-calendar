import { fieldValue, taskTags } from './markdown.ts';
import type { Task } from './markdown.ts';
import { parseStamp } from './time.ts';

const dateFields = [
  ['created', '创建日期'], ['start', '开始日期'], ['scheduled', '计划日期'], ['due', '截止日期'],
  ['completion', '完成日期'], ['cancelled', '取消日期'],
] as const;

export function taskNoteContent(task: Task, sourceName: string, title: string, alias?: string): string {
  const priorities = ['highest', 'high', 'medium', 'low', 'lowest'] as const;
  const priority = priorities.find((value) => task.tokens.some(({ field }) => field === value)) ?? 'normal';
  const lines = [`# ${title}`, '', '## 任务信息', '', `- **优先级**: ${priority}`];
  const tags = taskTags(task);
  if (tags.length) lines.push(`- **标签**: ${tags.map((tag) => '#' + tag).join(' ')}`);
  for (const [field, label] of dateFields) {
    const value = parseStamp(fieldValue(task, field));
    if (value) lines.push(`- **${label}**: ${value.date}`);
  }
  if (alias) lines.push(`- **原任务**: ${alias}`);
  const links = [...task.title.matchAll(/\[[^\]]+\]\((https?:\/\/[^\s)]+)\)/g)];
  const labeledUrls = new Set(links.map((link) => link[1]));
  const urls = [...task.title.matchAll(/https?:\/\/[^\s)]+/g)].map((match) => match[0]).filter((url) => !labeledUrls.has(url));
  if (links.length || urls.length) {
    lines.push('', '## Reference', '', ...links.map((link) => '- ' + link[0]), ...urls.map((url) => '- ' + url));
  }
  const row = task.line + 1;
  lines.push('', `- **来源**: [[${sourceName}#^line-${row}|${sourceName}:${row}]]`, '', '## 笔记内容', '');
  return lines.join('\n');
}
