/**
 * Аудит каталога: статические проверки корректности и сверки со стандартами.
 * Модуль намеренно не зависит от геометрии — только данные JSON и таблицы ISO 261/724.
 */
import type { PartDef, NodeDef } from './types';
import { isStandardPitch } from '../utils/threads';
import { acrossCorners, flatsAcross } from '../utils/iso272';
import { densityOf, LEGACY_DENSITY_LIMIT } from '../utils/densities';
import { surfaceSpecErrors } from './surface';

export interface Finding {
  level: 'error' | 'warning';
  code: string;
  part: string;
  message: string;
}

export interface MaterialDef {
  name?: string;
  density: number;
  color?: string;
  metalness?: number;
  roughness?: number;
}

export interface AuditOptions {
  /** сегодняшняя дата (YYYY-MM-DD) для проверки `checked.date` */
  today?: string;
  /** допустимые разделы каталога */
  categories?: string[];
  /** материалы каталога — для проверки ссылок и плотностей */
  materials?: Record<string, MaterialDef>;
  /**
   * максимальное расхождение плотности из материалов каталога с нормативной
   * плотностью справочника, кг/м³
   */
  densityTolerance?: number;
}

const REL_TAGS = ['осн.', '=', '≈'];
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const err = (part: string, code: string, message: string): Finding => ({ level: 'error', code, part, message });
const warn = (part: string, code: string, message: string): Finding => ({ level: 'warning', code, part, message });

/** Рекурсивный поиск узлов заданной операции. */
function collectOps(node: unknown, op: string, acc: Record<string, unknown>[] = []): Record<string, unknown>[] {
  if (!node || typeof node !== 'object') return acc;
  if (Array.isArray(node)) {
    for (const n of node) collectOps(n, op, acc);
    return acc;
  }
  const o = node as Record<string, unknown>;
  if (o.op === op) acc.push(o);
  for (const v of Object.values(o)) {
    if (v && typeof v === 'object') collectOps(v, op, acc);
  }
  return acc;
}

/** Все узлы геометрии (объекты с `op`) в дереве компонента. */
function collectNodes(node: unknown, acc: Record<string, unknown>[] = []): Record<string, unknown>[] {
  if (!node || typeof node !== 'object') return acc;
  if (Array.isArray(node)) {
    for (const n of node) collectNodes(n, acc);
    return acc;
  }
  const o = node as Record<string, unknown>;
  if (typeof o.op === 'string') acc.push(o);
  for (const [k, v] of Object.entries(o)) if (k !== 'surface' && v && typeof v === 'object') collectNodes(v, acc);
  return acc;
}

/**
 * Внутренние резьбы (`thread` с `internal: true`), стоящие НЕ в вычитаемой части `subtract.b`.
 * Внутренняя резьба — тело-метчик: вне вычитания она даёт сплошной цилиндр вместо отверстия
 * (так выглядел старый формат `merge(призма с отверстием, резьба)` до 2026-12-04).
 */
export function misplacedInternalThreads(node: unknown, inCut = false, acc: Record<string, unknown>[] = []): Record<string, unknown>[] {
  if (!node || typeof node !== 'object') return acc;
  if (Array.isArray(node)) {
    for (const n of node) misplacedInternalThreads(n, inCut, acc);
    return acc;
  }
  const o = node as Record<string, unknown>;
  if (o.op === 'thread' && o.internal === true && !inCut) acc.push(o);
  for (const [k, v] of Object.entries(o)) {
    if (v && typeof v === 'object') misplacedInternalThreads(v, inCut || (o.op === 'subtract' && k === 'b'), acc);
  }
  return acc;
}

/** Имена, доступные в области вычислений строки таблицы. */
function scopeNames(def: PartDef): Set<string> {
  const names = new Set<string>([
    ...(def.params ?? []).map((p) => p.id),
    ...Object.keys(def.table ?? {}).flatMap((k) => Object.keys((def.table ?? {})[k] ?? {})),
    ...Object.keys(def.vars ?? {}),
    'N', 'pi',
  ]);
  return names;
}

/** Разрешено ли пропустить конкретную величину строки (`s@M10` или `s`). */
function skipped(ignore: string[], key: string, row: string): boolean {
  return ignore.includes(`${key}@${row}`) || ignore.includes(key);
}

/** Значение по умолчанию для строки таблицы — то, с чем сверяются числа. */
function compareNumbers(part: string, row: string, cols: Record<string, number>): Finding[] {
  const out: Finding[] = [];
  const get = (k: string) => cols[k];
  const check = (a?: number, b?: number, note?: string) => {
    if (typeof a !== 'number' || typeof b !== 'number') return;
    if (!(a > 0) || !(b > 0)) return;
    if (!(a > b)) out.push(err(part, 'row-order', `${row}: ожидалось ${note ?? 'большее значение'} (получено ${a} ≤ ${b})`));
  };
  check(get('d2'), get('d1'), 'd2 > d1');
  check(get('D'), get('d'), 'D > d');
  check(get('De'), get('Di'), 'De > Di');
  check(get('dc'), get('s'), 'dc > s');
  check(get('lmax'), get('lmin'), 'lmax > lmin');
  for (const k of Object.keys(cols)) {
    const v = cols[k];
    if (typeof v !== 'number' || Number.isNaN(v)) out.push(err(part, 'row-number', `${row}.${k}: не число`));
    else if (['d', 'D', 'd1', 'd2', 'd3', 'De', 'Di', 'P', 's', 'b', 'h', 'k', 'm', 'dc', 'dk', 'Dw', 'Lw', 'B', 'T'].includes(k) && v <= 0) {
      out.push(err(part, 'row-positive', `${row}.${k}: размер должен быть > 0 (${v})`));
    }
  }
  const e = get('e');
  const s = get('s');
  if (typeof e === 'number' && typeof s === 'number' && e <= s) {
    out.push(err(part, 'row-corners', `${row}: ширина по углам e (${e}) должна быть больше размера под ключ s (${s})`));
  }
  const P = get('P');
  const d = get('d');
  if (typeof d === 'number' && typeof e === 'number' && e <= d) {
    out.push(err(part, 'row-corners', `${row}: ширина по углам e (${e}) должна быть больше диаметра резьбы d (${d})`));
  }

  if (typeof P === 'number' && typeof d === 'number' && !isStandardPitch(d, P)) {
    out.push(err(part, 'thread-pitch', `${row}: шаг P=${P} не стандартный для d=${d} (ISO 261)`));
  }
  return out;
}

/** Плотности каталога материалов обязаны совпадать со справочными. Вызывается один раз на каталог. */
export function auditMaterials(mats: Record<string, MaterialDef>, tol = 250): Finding[] {
  const out: Finding[] = [];
  for (const [key, m] of Object.entries(mats)) {
    const part = `materials/${key}`;
    if (typeof m.density !== 'number' || !(m.density > 0)) {
      out.push(err(part, 'density', `материал «${key}»: плотность должна быть > 0`));
      continue;
    }
    if (m.density < LEGACY_DENSITY_LIMIT) {
      out.push(err(part, 'density-unit', `материал «${key}»: плотность ${m.density} похожа на кг/дм³ — каталог хранит кг/м³ (LABS-019), умножьте на 1000`));
      continue;
    }
    const ref = densityOf(key);
    if (ref === undefined) {
      out.push(warn(part, 'density-unknown', `материал «${key}»: нет справочной плотности — добавьте её в src/utils/densities.ts`));
      continue;
    }
    if (Math.abs(ref - m.density) > tol) {
      out.push(err(part, 'density', `материал «${key}»: плотность ${m.density} кг/м³ расходится со справочной ${ref}`));
    }
  }
  return out;
}

/** Поля MaterialDef (src/catalog/index.ts) — подмножество словаря `appearance/1` стандарта LABS. */
const APPEARANCE_KEYS = new Set([
  'name',
  'color',
  'metalness',
  'roughness',
  'density',
  'clearcoat',
  'clearcoatRoughness',
  'iridescence',
  'iridescenceIOR',
  'iridescenceThickness',
  'micro',
  'cover',
]);
const MICRO_KEYS = ['scale', 'bump', 'rough', 'mottle', 'mottleAmp', 'tint', 'spangle'];

/**
 * Внешний вид материалов: то, что three.js молча обрезает или игнорирует, и опечатки в ключах.
 * Словарь — `appearance/1` стандарта LABS (mat.lab.proto-2, docs/lab-standards.md §4.1, v0.1):
 * цвет `#rrggbb`, коэффициенты 0…1, `iridescenceIOR` в диапазоне three.js 1…2,333,
 * толщина плёнки [min ≤ max] нм. Неизвестный ключ — ошибка: «rougness» иначе просто не действует.
 */
export function auditAppearance(mats: Record<string, unknown>): Finding[] {
  const out: Finding[] = [];
  const unit = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
  for (const [key, raw] of Object.entries(mats)) {
    const part = `materials/${key}`;
    const bad = (code: string, msg: string) => out.push(err(part, code, `материал «${key}»: ${msg}`));
    if (!/^[a-z0-9_]+$/.test(key)) bad('appearance-id', 'id должен состоять из [a-z0-9_]');
    if (typeof raw !== 'object' || raw === null) {
      bad('appearance', 'описание должно быть объектом');
      continue;
    }
    const m = raw as Record<string, unknown>;
    for (const k of Object.keys(m)) if (!APPEARANCE_KEYS.has(k)) bad('appearance-key', `неизвестное поле «${k}»`);
    if (typeof m.name !== 'string' || !m.name.trim()) bad('appearance-name', 'name обязателен');
    if (typeof m.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(m.color))
      bad('appearance-color', `цвет «${String(m.color)}» — нужен #rrggbb`);
    for (const k of ['metalness', 'roughness'])
      if (!unit(m[k])) bad('appearance-range', `${k} обязателен и должен быть в 0…1`);
    // Металл отражает не меньше любого диэлектрика (F0 ≥ 0,04): иначе материал «проваливается» в чёрное
    // при любом освещении. F0 = metalness·Y(color) + (1 − metalness)·0,04, Y — линейная яркость sRGB.
    if (typeof m.color === 'string' && /^#[0-9a-f]{6}$/i.test(m.color) && unit(m.metalness) && (m.metalness as number) >= 0.5) {
      const lin = (i: number) => {
        const c = parseInt((m.color as string).slice(i, i + 2), 16) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      };
      const mt = m.metalness as number;
      const f0 = mt * (0.2126 * lin(1) + 0.7152 * lin(3) + 0.0722 * lin(5)) + (1 - mt) * 0.04;
      if (f0 < 0.04) bad('appearance-f0', `F0 = ${f0.toFixed(3)} < 0,04 — металл темнее диэлектрика; поднимите цвет или снизьте metalness`);
    }
    for (const k of ['clearcoat', 'clearcoatRoughness', 'iridescence', 'cover']) {
      if (m[k] !== undefined && !unit(m[k])) bad('appearance-range', `${k} = ${String(m[k])} вне 0…1`);
    }
    const ior = m.iridescenceIOR;
    if (ior !== undefined && !(typeof ior === 'number' && ior >= 1 && ior <= 2.333))
      bad('appearance-range', `iridescenceIOR = ${String(ior)} вне 1…2,333`);
    const th = m.iridescenceThickness;
    if (th !== undefined) {
      const ok =
        Array.isArray(th) &&
        th.length === 2 &&
        th.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0) &&
        th[0] <= th[1];
      if (!ok) bad('appearance-range', 'iridescenceThickness — пара [min, max] нм, 0 ≤ min ≤ max');
    }
    if ((m.iridescence as number) > 0 && th === undefined)
      bad(
        'appearance-film',
        'iridescence > 0 без iridescenceThickness — шейдер берёт плёнку по пятнам из этого диапазона',
      );
    if (m.micro !== undefined) {
      const mc = m.micro as Record<string, unknown>;
      if (typeof mc !== 'object' || mc === null) bad('appearance-micro', 'micro должен быть объектом');
      else {
        for (const k of Object.keys(mc))
          if (!MICRO_KEYS.includes(k)) bad('appearance-key', `неизвестное поле micro.${k}`);
        for (const k of MICRO_KEYS) {
          const v = mc[k];
          if (v === undefined && (k === 'tint' || k === 'spangle')) continue;
          if (!(typeof v === 'number' && Number.isFinite(v) && v >= 0))
            bad('appearance-micro', `micro.${k} обязателен, число ≥ 0`);
        }
        // Блёстки мельче 0,3 мм не видны ни на одном масштабе, крупнее 30 мм — уже не кристаллы.
        if (typeof mc.spangle === 'number' && mc.spangle > 0 && (mc.spangle < 0.3 || mc.spangle > 30)) bad('appearance-micro', `micro.spangle = ${mc.spangle} мм вне 0,3…30`);
        // Микрорельеф — только наклон нормали; выше ~0,05 мм это уже форма, а не шероховатость.
        if (typeof mc.bump === 'number' && mc.bump > 0.05)
          bad('appearance-micro', `micro.bump = ${mc.bump} мм — это уже геометрия, не микрорельеф`);
      }
    }
  }
  return out;
}

/** Проверка одной детали. */
export function auditPart(def: PartDef, opts: AuditOptions = {}): Finding[] {
  const part = def.id || '(без id)';
  const out: Finding[] = [];
  const today = opts.today ?? new Date().toISOString().slice(0, 10);

  if (!def.id || !/^[a-z0-9_]+$/.test(def.id)) out.push(err(part, 'id', 'id обязателен и должен состоять из [a-z0-9_]'));
  if (!def.name) out.push(err(part, 'name', 'name обязателен'));
  if (!def.category) out.push(err(part, 'category', 'category обязателен'));
  if (opts.categories && def.category && !opts.categories.includes(def.category)) {
    out.push(err(part, 'category-unknown', `раздел «${def.category}» не объявлен в CATEGORIES`));
  }
  if (!Array.isArray(def.components) || def.components.length === 0) out.push(err(part, 'components', 'нужен хотя бы один компонент'));

  /* ── стандарты ── */
  const stands = def.standards ?? [];
  if (!stands.length) out.push(err(part, 'standards', 'массив standards пуст'));
  stands.forEach((s, i) => {
    if (!s.code || !s.code.trim()) out.push(err(part, 'standard-code', 'пустой код стандарта'));
    if (s.rel !== undefined && !REL_TAGS.includes(s.rel)) {
      out.push(warn(part, 'standard-rel', `«${s.code}»: недопустимая метка связи «${s.rel}» (${REL_TAGS.join(' / ')})`));
    }
    if (i === 0 && s.rel !== 'осн.') out.push(err(part, 'standard-primary', 'первый стандарт должен быть помечен rel: "осн."'));
    if (i > 0 && s.rel === 'осн.') out.push(err(part, 'standard-primary', `«${s.code}»: «осн.» допускается только у первого стандарта`));
  });

  /* ── сверка со стандартом ── */
  const checked = def.checked;
  if (!checked) {
    out.push(err(part, 'checked-missing', 'нет блока checked — таблица размеров не подтверждена сверкой со стандартом'));
  } else {
    if (!checked.source || !checked.source.trim()) out.push(err(part, 'checked-source', 'checked.source обязателен (издание стандарта)'));
    if (!ISO_DATE.test(checked.date ?? '')) out.push(err(part, 'checked-date', 'checked.date должен быть в формате YYYY-MM-DD'));
    else if (checked.date > today) out.push(err(part, 'checked-date', `checked.date (${checked.date}) в будущем`));
  }

  /* ── таблица ── */
  const rows = Object.entries(def.table ?? {});
  const names = scopeNames(def);
  if (rows.length) {
    const cols = new Set(Object.keys(rows[0][1]));
    for (const [key, row] of rows) {
      if (!key.trim()) out.push(err(part, 'row-key', 'пустой ключ строки таблицы'));
      const rc = new Set(Object.keys(row));
      const missing = [...cols].filter((c) => !rc.has(c));
      const extra = [...rc].filter((c) => !cols.has(c));
      if (missing.length || extra.length) {
        out.push(err(part, 'row-columns', `${key}: набор колонок отличается от первой строки (нет: ${missing.join(', ') || '—'}; лишние: ${extra.join(', ') || '—'})`));
      }
      out.push(...compareNumbers(part, key, row));
    }
  }
  const ignore = checked?.ignore ?? [];
  for (const [key, row] of rows) {
    const d = row.d;
    const s = row.s;
    if (typeof d !== 'number' || typeof s !== 'number') continue;
    if (skipped(ignore, 's', key)) continue;
    const nominal = flatsAcross(d);
    if (nominal === undefined) continue;
    // колонка s у головок/гаек сверяется с ISO 272; у винтов с внутренним
    // шестигранником `s` — это размер ключа, поэтому проверяем только детали,
    // у которых в таблице есть ширина по углам e.
    if (!('e' in row)) continue;
    if (Math.abs(nominal - s) > 1e-9) {
      out.push(err(part, 'iso272-flats', `${key}: размер под ключ s=${s} не совпадает с ISO 272 (${nominal}); отклонение фиксируется в checked.ignore и notes`));
    }
  }
  // допуск на ширину по углам: e не должен быть больше идеального шестигранника
  for (const [key, row] of rows) {
    if (typeof row.e === 'number' && typeof row.s === 'number' && row.e > acrossCorners(row.s) + 0.05) {
      out.push(err(part, 'row-corners', `${key}: e=${row.e} больше идеального шестигранника s/cos30 = ${acrossCorners(row.s).toFixed(2)}`));
    }
  }
  for (const k of ignore) {
    if (!names.has(k)) out.push(warn(part, 'checked-ignore', `checked.ignore: «${k}» отсутствует в области вычислений`));
  }

  /* ── параметры и варианты ── */
  const params = def.params ?? [];
  const keys = params.filter((p) => p.key);
  if (rows.length && keys.length !== 1) out.push(err(part, 'param-key', 'для таблицы нужен ровно один параметр с key: true'));
  // параметр не должен совпадать с колонкой таблицы: значение из строки
  // перезапишет выбор пользователя в области вычислений
  const columns = new Set(rows.flatMap(([, r]) => Object.keys(r)));
  for (const p of params) {
    if (columns.has(p.id) && !p.key) {
      out.push(err(part, 'param-column', `параметр «${p.id}» совпадает с колонкой таблицы — значение из строки перезапишет выбор`));
    }
  }
  const variantParam = params.find((p) => p.type === 'variant');
  const variants = def.variants ?? [];
  if (variants.length && !variantParam) out.push(err(part, 'param-variant', 'варианты объявлены, но нет параметра type: "variant"'));
  if (variantParam && !variants.length) out.push(err(part, 'param-variant', 'параметр type: "variant" без списка variants'));
  for (const v of variants) {
    if (!stands.some((s) => s.code === v.id)) out.push(warn(part, 'variant-standard', `вариант «${v.id}» отсутствует в standards`));
    const vc = v.checked;
    if (vc) {
      if (!vc.source || !vc.source.trim()) out.push(err(part, 'checked-source', `вариант «${v.id}»: checked.source обязателен (издание стандарта)`));
      if (!ISO_DATE.test(vc.date ?? '')) out.push(err(part, 'checked-date', `вариант «${v.id}»: checked.date должен быть в формате YYYY-MM-DD`));
      else if (vc.date > today) out.push(err(part, 'checked-date', `вариант «${v.id}»: checked.date (${vc.date}) в будущем`));
    }
    // строки patch должны существовать в таблице — иначе правка молча не применяется
    for (const key of Object.keys(v.patch ?? {})) {
      if (def.table && !(key in def.table)) out.push(err(part, 'variant-patch', `вариант «${v.id}»: строки «${key}» нет в таблице`));
      for (const col of Object.keys(v.patch![key])) {
        const first = def.table ? Object.values(def.table)[0] : undefined;
        if (first && !(col in first)) out.push(err(part, 'variant-patch', `вариант «${v.id}», ${key}: колонки «${col}» нет в таблице`));
      }
    }
  }
  for (const p of params) {
    if (p.type === 'series') {
      if (!p.series?.length) out.push(err(part, 'param-series', `ряд «${p.id}» пуст`));
      if (p.min === undefined || p.max === undefined) out.push(err(part, 'param-series', `ряд «${p.id}» должен иметь min/max из таблицы`));
    }
    if (p.type === 'number' && p.min !== undefined && p.max !== undefined) {
      const mn = typeof p.min === 'number' ? p.min : NaN;
      const mx = typeof p.max === 'number' ? p.max : NaN;
      if (Number.isFinite(mn) && Number.isFinite(mx) && mn > mx) out.push(err(part, 'param-range', `«${p.id}»: min > max`));
    }
  }

  /* ── размеры, обозначение ── */
  for (const d of def.dims ?? []) {
    if (!names.has(d.id)) out.push(warn(part, 'dim-unknown', `dim «${d.id}» отсутствует в области вычислений`));
    if (!d.label) out.push(warn(part, 'dim-label', `dim «${d.id}» без подписи`));
  }
  const designation = def.designation ?? '';
  for (const m of designation.matchAll(/\{([^}]+)\}/g)) {
    const expr = m[1].trim();
    const head = expr.split(/[^A-Za-z0-9_.]/)[0];
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(head) && !names.has(head) && !['if', 'min', 'max', 'round'].includes(head)) {
      out.push(warn(part, 'designation-expr', `в designation неизвестное имя «${head}»`));
    }
  }

  // диапазон длин из таблицы обязан пересекаться с рядом длин параметра
  const lparam = params.find((p) => p.series?.length);
  if (lparam && rows.length) {
    const series = lparam.series ?? [];
    const dead = rows.filter(([, r]) => !('lmin' in r && 'lmax' in r) || !series.some((v) => v >= r.lmin - 1e-9 && v <= r.lmax + 1e-9));
    if (dead.length) {
      out.push(err(part, 'series-range', `диапазон длин не пересекается с рядом «${lparam.id}»: ${dead.map(([k]) => k).join(', ')}`));
    }
    // значение по умолчанию обязано быть в ряду и в диапазоне строки по умолчанию: иначе форма молча
    // показывает другое число, чем записано в каталоге (ISO 4017: l = 30 при lmin = 32 → 35)
    const keyParam = params.find((p) => p.key);
    const defRow = rows.find(([k]) => k === String(keyParam?.default ?? rows[0][0]))?.[1];
    const lv = Number(lparam.default);
    if (lparam.default !== undefined && defRow && 'lmin' in defRow && 'lmax' in defRow) {
      if (!series.includes(lv) || lv < defRow.lmin - 1e-9 || lv > defRow.lmax + 1e-9) {
        out.push(err(part, 'series-default', `«${lparam.id}» = ${lparam.default} по умолчанию вне ряда или вне ${defRow.lmin}…${defRow.lmax} строки по умолчанию`));
      }
    }
  }

  /* ── материалы и плотности ── */
  const mats = opts.materials;
  for (const [slot, m] of Object.entries(def.materials ?? {})) {
    if (!m.options?.length) out.push(err(part, 'material-slot', `слот «${slot}» без вариантов материала`));
    if (!m.options?.includes(m.default)) out.push(err(part, 'material-slot', `слот «${slot}»: default «${m.default}» отсутствует в options`));
    for (const o of m.options ?? []) {
      if (mats && !mats[o]) out.push(err(part, 'material-missing', `материал «${o}» (слот ${slot}) не объявлен в materials.json`));
    }
  }
  for (const c of def.components) {
    // материал компонента: «$слот» или ключ materials.json; опечатка (например «body» без «$») молча
    // давала plain_steel в просмотре и плотность по умолчанию в массе
    if (c.material !== undefined) {
      const ref = c.material;
      if (ref.startsWith('$') && !def.materials?.[ref.slice(1)]) {
        out.push(err(part, 'material-ref', `компонент «${c.name}»: слот материала ${ref} не объявлен`));
      } else if (!ref.startsWith('$') && mats && !mats[ref]) {
        out.push(err(part, 'material-missing', `компонент «${c.name}»: материал «${ref}» не объявлен в materials.json${def.materials?.[ref] ? ` (слот — пишется «$${ref}»)` : ''}`));
      }
    }
    for (const ref of Object.values(c.materials ?? {})) {
      const key = ref.startsWith('$') ? ref.slice(1) : ref;
      if (ref.startsWith('$') && !def.materials?.[key]) {
        out.push(err(part, 'material-ref', `компонент «${c.name}»: слот материала ${ref} не объявлен`));
      } else if (!ref.startsWith('$') && mats && !mats[key]) {
        out.push(err(part, 'material-missing', `компонент «${c.name}»: материал «${ref}» не объявлен в materials.json`));
      }
    }
  }

  /* ── резьба ── */
  const threadNodes = def.components.flatMap((c) => collectOps(c.node as NodeDef | undefined, 'thread'));
  const threadedRows = rows.filter(([, r]) => 'P' in r && 'd' in r);
  const hasThread = threadNodes.length > 0;
  const borrowsThread = def.components.some((c) => Boolean(c.ref));
  if (threadedRows.length && !hasThread && !borrowsThread) {
    out.push(err(part, 'thread-missing', 'в таблице есть d и P, но в геометрии нет узла thread'));
  }
  for (const c of def.components) {
    if (misplacedInternalThreads(c.node).length) {
      out.push(
        err(part, 'thread-internal', `«${c.name}»: внутренняя резьба — тело-метчик и должна стоять в subtract.b: subtract(корпус без отверстия, thread{internal})`),
      );
    }
  }
  for (const t of threadNodes) {
    if (t.d === undefined) out.push(err(part, 'thread-d', 'узел thread без параметра d'));
    if (t.P === undefined) out.push(err(part, 'thread-P', 'узел thread без параметра P (шаг обязателен)'));
    if (typeof t.P === 'number' && t.P <= 0) out.push(err(part, 'thread-P', `шаг резьбы должен быть > 0 (${t.P})`));

  }

  /* ── процессы поверхности (src/core/surface.ts) ── */
  for (const c of def.components) {
    for (const n of collectNodes(c.node)) {
      for (const e of surfaceSpecErrors(n.surface)) out.push(err(part, 'surface', `«${c.name}», узел ${String(n.op)}: surface — ${e}`));
    }
  }

  /* ── ссылки на другие детали ── */
  for (const c of def.components) {
    if (c.ref && !/^[a-z0-9_]+$/.test(c.ref)) out.push(err(part, 'ref', `некорректный ref «${c.ref}»`));
    if (!c.ref && !c.node) out.push(err(part, 'component', `компонент «${c.name}» без node и ref`));
  }

  return out;
}

/** Аудит всего каталога: коды деталей уникальны, ссылки разрешаются. */
export function auditCatalog(defs: PartDef[], opts: AuditOptions = {}): Finding[] {
  const out: Finding[] = [];
  const threaded = new Set<string>();
  for (const def of defs) {
    if (def.components.some((c) => collectOps(c.node as NodeDef | undefined, 'thread').length > 0)) threaded.add(def.id);
  }
  const ids = new Set<string>();
  for (const def of defs) {
    if (ids.has(def.id)) out.push(err(def.id, 'id-duplicate', `id «${def.id}» встречается дважды`));
    ids.add(def.id);
    out.push(...auditPart(def, opts));
  }
  for (const def of defs) {
    for (const c of def.components) {
      if (c.ref && !ids.has(c.ref)) out.push(err(def.id, 'ref-missing', `ссылка на отсутствующую деталь «${c.ref}»`));
    }
    // резьба сборки должна приходить из реального узла thread хотя бы одного компонента
    const rows = Object.values(def.table ?? {});
    const threadedRows = rows.filter((r) => 'P' in r && 'd' in r);
    if (threadedRows.length && !threaded.has(def.id) && def.components.some((c) => c.ref)) {
      const ok = def.components.some((c) => c.ref && threaded.has(c.ref));
      if (!ok) out.push(err(def.id, 'thread-missing', 'резьбовые компоненты сборки не содержат узла thread'));
    }
  }
  return out;
}
