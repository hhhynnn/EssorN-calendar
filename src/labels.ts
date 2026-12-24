import { getLanguage, Platform } from 'obsidian';

export const language = getLanguage();
export const chinese = language.startsWith('zh');
export const t = (english: string, simplified: string): string => chinese ? simplified : english;
export const commandKey = Platform.isMacOS ? 'Command' : 'Ctrl';
export const saveShortcut = Platform.isMacOS ? '⌘ S' : 'Ctrl S';
export const saveAndCloseShortcut = Platform.isMacOS ? '⌘ Enter' : 'Ctrl Enter';
export const timelineOpenKey = Platform.isMacOS ? 'Command' : 'Alt';
