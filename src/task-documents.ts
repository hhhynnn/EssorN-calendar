import type { Task } from './markdown.ts';

// Only a marked link in the metadata tail belongs to the document picker.
// Keep the link itself outside the comment so Obsidian can index and rename it.
export const documentLink = /%%ecn-doc%%[ \t]+(?:\[\[([^\]|\r\n]+)(?:\|[^\]\r\n]*)?\]\]|\[[^\]\r\n]*\]\(([^)\r\n]+)\))/gu;

export function documentPath([, wiki, url]: RegExpMatchArray) {
  if (wiki) return wiki;
  try { return decodeURIComponent(url); }
  catch { return url; }
}

export function taskDocuments(task: Pick<Task, 'tail'>): string[] {
  if (!task.tail.includes('%%ecn-doc%%')) return [];
  return [...new Set(Array.from(task.tail.matchAll(documentLink), documentPath))];
}

export function addDocument(task: Task, path: string) {
  if (!path || /[\r\n]/.test(path)) throw new Error('Invalid document path.');
  if (taskDocuments(task).includes(path)) return task.raw;
  // Brackets and heading delimiters cannot be used literally inside a wiki link.
  const link = /[\[\]#|^]|%%/.test(path)
    ? '[📄](' + path.split('/').map(part => encodeURIComponent(part).replace(/\(/g, '%28').replace(/\)/g, '%29')).join('/') + ')'
    : '[[' + path + ']]';
  const at = task.raw.length - task.tail.length;
  return task.raw.slice(0, at) + ' %%ecn-doc%% ' + link + task.tail;
}

export function removeDocuments(task: Task, paths: readonly string[]) {
  if (!paths.length) return task.raw;
  let tail = task.tail;
  for (const match of [...tail.matchAll(documentLink)].reverse()) {
    if (paths.includes(documentPath(match))) {
      const at = match.index;
      const before = at > 0 && /[ \t]/.test(tail[at - 1]) ? at - 1 : at;
      tail = tail.slice(0, before) + tail.slice(at + match[0].length);
    }
  }
  return task.raw.slice(0, task.raw.length - task.tail.length) + tail;
}
