import { documentLink } from './task-documents.ts';
import { visibleAnnotationFields, withoutTaskComments, withoutTaskPrefix, withoutTaskTags } from './markdown.ts';
import type { Task } from './markdown.ts';

export function displayTitle(source: string): string {
  const title = withoutTaskComments(source).replace(
    /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]|\[([^\]]+)\]\([^)]*\)/g,
    (_, target: string | undefined, alias: string | undefined, label: string | undefined) => alias ?? label ?? target ?? '',
  );
  return withoutTaskTags(title);
}

export function displayTaskTitle(task: Pick<Task, 'title' | 'tokens' | 'tail'>, hiddenPrefix?: string): string {
  const description = [
    withoutTaskPrefix(task.title, hiddenPrefix),
    ...task.tokens.map(({ field, raw, suffix }) => visibleAnnotationFields.has(field) ? raw : suffix),
    task.tail.replace(documentLink, ''),
  ].join(' ').replace(/\[priority::[^\]]+\]/gi, ' ');
  return displayTitle(description).replace(/\s{2,}/gu, ' ');
}
