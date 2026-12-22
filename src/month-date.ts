import { HolidayUtil, Solar } from 'lunar-typescript';
import type { DateKey } from './time.ts';

export function chineseMonthRange(first: DateKey, last: DateKey) {
  const start = first.slice(0, 4) + '年' + Number(first.slice(5, 7)) + '月';
  if (first.slice(0, 7) === last.slice(0, 7)) return start;
  const endYear = first.slice(0, 4) === last.slice(0, 4) ? '' : last.slice(0, 4) + '年';
  return start + ' – ' + endYear + Number(last.slice(5, 7)) + '月';
}

// Calendar views reuse most dates when scrolling or zooming.
const dates = new Map<DateKey, ReturnType<typeof lookupDate>>();

export function monthDate(date: DateKey) {
  const cached = dates.get(date);
  if (cached) return cached;
  const value = lookupDate(date);
  if (dates.size >= 128) dates.delete(dates.keys().next().value!);
  dates.set(date, value);
  return value;
}

function lookupDate(date: DateKey) {
  const [year, month, day] = date.split('-').map(Number);
  const solar = Solar.fromYmd(year, month, day);
  const lunar = solar.getLunar();
  const lunarMonth = lunar.getMonthInChinese().replace('冬', '十一') + '月';
  const lunarDay = lunar.getDayInChinese();
  const festivals = [...lunar.getFestivals(), lunar.getJieQi(), ...solar.getFestivals()]
    .filter(Boolean).map(name => name === '元旦节' ? '元旦' : name);
  // Only explicit days off and make-up workdays get a badge, irrespective of weekday.
  const holiday = HolidayUtil.getHoliday(date);
  const badge = holiday ? (holiday.isWork() ? '班' : '休') : '';
  const detail = ['农历' + lunarMonth + lunarDay, ...festivals, badge === '班' ? '调休上班' : badge ? '放假' : '']
    .filter(Boolean).join(' · ');
  return {
    label: festivals[0] || (lunar.getDay() === 1 ? lunarMonth : lunarDay),
    special: festivals.length > 0,
    badge, detail,
  };
}

export function drawDayBadge(date: DateKey, header: HTMLElement, anchor: HTMLElement) {
  const info = monthDate(date);
  const { badge } = info;
  if (badge) {
    header.addClass(badge === '班' ? 'is-work' : 'is-rest');
    anchor.createSpan({ cls: 'em-badge', text: badge });
  }
  return info;
}

export function drawLunarDate(date: DateKey, header: HTMLElement, left = header, right = header) {
  const { label, special, detail } = drawDayBadge(date, header, left);
  right.createSpan({ cls: 'em-lunar', text: label }).toggleClass('is-special', special);
  return detail;
}
