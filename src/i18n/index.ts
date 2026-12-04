import { ru, type Messages } from './ru';

/** Текущий язык интерфейса. Пока один — русский; при добавлении EN выбирать по настройке/navigator.language. */
export const LOCALE = 'ru-RU';
export const t: Messages = ru;

const nf = new Map<number, Intl.NumberFormat>();

/**
 * Единое форматирование чисел для интерфейса: локальный десятичный разделитель (для ru — запятая),
 * не более `digits` знаков после запятой, без хвостовых нулей, «−0» → «0», ∞/NaN → «—».
 * Обозначения деталей (`M8×1.25`) форматируются ядром отдельно — по нотации стандарта, с точкой.
 */
export function fmtNum(v: number, digits = 3): string {
  if (!Number.isFinite(v)) return '—';
  let f = nf.get(digits);
  if (!f) {
    f = new Intl.NumberFormat(LOCALE, { maximumFractionDigits: digits, useGrouping: false });
    nf.set(digits, f);
  }
  const s = f.format(v);
  return /^-0([.,]0*)?$/.test(s) ? '0' : s;
}

export type { Messages };
