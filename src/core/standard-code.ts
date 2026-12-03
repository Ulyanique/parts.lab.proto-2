/**
 * Формальный формат ссылки на стандарт: `<орган> <номер>[-<часть>][ <редакция>][ <тип>]`.
 *
 *   ISO 4762            — стандарт ISO
 *   ISO 7093-1          — часть 1
 *   ISO 10642:2004      — редакция 2004 года
 *   DIN 6885-1 A        — тип A
 *   DIN EN ISO 7093-1   — принят в DIN
 *   ГОСТ 7798-70        — год издания
 *   ГОСТ Р ИСО 4762     — российская редакция ISO
 *
 * Единый вид нужен, чтобы каталог нельзя было «украсить» произвольной строкой
 * вроде «ISO 4762 / похоже на ГОСТ».
 */
export type StandardBody = 'ISO' | 'DIN' | 'EN' | 'ГОСТ';

export interface StandardRefParts {
  body: StandardBody;
  /** нормализованный код без года и типа */
  code: string;
  number: string;
  part?: string;
  /** редакция (год) */
  edition?: string;
  /** тип/форма, например «A», «B» */
  type?: string;
}

const RE_DIN = /^DIN(?: EN ISO| EN| ISO)? \d+(?:-\d+)?(?: [A-Z])?$/;
const RE_ISO = /^ISO \d+(?:-\d+)?(?::\d{4})?$/;
const RE_GOST = /^ГОСТ(?: Р)?(?: ИСО| МЭК)? \d+(?:\.\d+)?(?:-\d+)?(?:-\d{2,4})?$/;

function normDashes(s: string): string {
  return s.replace(/[–—−]/g, '-').replace(/\s+/g, ' ').trim();
}

/** Разбор и проверка кода. Возвращает null, если формат не соответствует. */
export function parseStandardCode(input: string): StandardRefParts | null {
  const s = normDashes(input ?? '');
  if (!s) return null;
  if (RE_DIN.test(s)) {
    const m = /^DIN(?: (EN ISO|EN|ISO))?( \d+(?:-\d+)?)( [A-Z])?$/.exec(s)!;
    const isoLike = m[1] ? `${m[1]} ${m[2].trim()}` : m[2].trim();
    const number = isoLike.replace(/^(EN ISO|EN|ISO) /, '');
    const parts = number.split('-');
    return { body: 'DIN', code: s, number: parts[0], part: parts[1], type: m[3]?.trim() };
  }
  if (RE_ISO.test(s)) {
    const m = /^ISO (\d+)(?:-(\d+))?(?::(\d{4}))?$/.exec(s)!;
    return { body: 'ISO', code: m[3] ? `ISO ${m[1]}${m[2] ? '-' + m[2] : ''}:${m[3]}` : s, number: m[1], part: m[2], edition: m[3] };
  }
  if (RE_GOST.test(s)) {
    const m = /^ГОСТ( Р)?( ИСО| МЭК)? (\d+(?:\.\d+)?)(?:-(\d+))?(?:-(\d{2,4}))?$/.exec(s)!;
    return { body: 'ГОСТ', code: s, number: m[3], part: m[4], edition: m[5] };
  }
  return null;
}

/** Совпадают ли два кода по номеру и части (без учёта органа и года). */
export function sameStandard(a: StandardRefParts, b: StandardRefParts): boolean {
  const n = (s: string) => s.replace(/^0+/, '');
  return n(a.number) === n(b.number) && (a.part ?? '') === (b.part ?? '');
}
