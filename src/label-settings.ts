import { palettes, type PaletteId } from './palettes.ts';
import { defaultLabels, findLabel, labelAliases, paletteFor, tagName, type TimelineLabel } from './settings.ts';

export interface LabelDraft {
  original?: TimelineLabel;
  name: string;
  palette: PaletteId | 'custom';
}

export const cleanLabel = (value: string) => value.trim().replace(/^#/, '');
export const draftLabel = (label: TimelineLabel): LabelDraft =>
  ({ original: label, name: label.name, palette: paletteFor(label)?.id ?? 'custom' });

export function newLabel(labels: LabelDraft[]): LabelDraft {
  const uses = (id: PaletteId) => labels.filter(label => label.palette === id).length;
  const choice = palettes.reduce((a, b) => uses(a.id) <= uses(b.id) ? a : b);
  return { name: '', palette: choice.id };
}

export function editedLabel(draft: LabelDraft): TimelineLabel {
  const { original, palette } = draft;
  const name = cleanLabel(draft.name);
  const aliases = original ? [original.name, ...labelAliases(original)]
    .filter(alias => alias.toLowerCase() !== name.toLowerCase()) : [];
  const color = palettes.find(p => p.id === palette)?.light.stripe ?? original?.color;
  if (!color) throw new Error('Missing label color');
  return { name, color, palette, ...(aliases.length ? { aliases: [...new Set(aliases)] } : {}) };
}

export function labelIssue(draft: LabelDraft, rows: LabelDraft[]) {
  const name = cleanLabel(draft.name);
  if (!name) return 'empty';
  if (!tagName.test(name)) return 'invalid';
  const key = name.toLowerCase();
  if (rows.some(other => other !== draft && [cleanLabel(other.name),
    ...(other.original ? [other.original.name, ...labelAliases(other.original)] : [])]
    .some(alias => alias.toLowerCase() === key))) return 'taken';
}


export function quickLabel(raw: string, labels: readonly TimelineLabel[]) {
  const name = cleanLabel(raw);
  if (!tagName.test(name)) return;
  return findLabel([name], labels) ?? editedLabel({ ...newLabel(labels.map(draftLabel)), name });
}

export function isPresetLabel(label: TimelineLabel) {
  return !!findLabel([label.name, ...labelAliases(label)], defaultLabels(true));
}
