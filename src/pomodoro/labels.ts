import { t, chinese } from '../labels.ts';
import { duration } from './journal.ts';
export { t };
export const names = {
  focusTime: t('Focus', '工作钟'),
  shortBreak: t('Short break', '短休息'),
  longBreak: t('Long break', '长休息')
};

export const formatTotal = (ms: number) => duration(ms, chinese);
