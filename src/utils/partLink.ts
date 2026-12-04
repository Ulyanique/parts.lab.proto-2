/**
 * Чтение ссылки на деталь по контракту LABS `labs.part-link/1` (docs/labs/URL-STATE.md,
 * набор проверок proto-4 `standards/conformance/part-link-v1`, 38 случаев).
 *
 * Понимает оба формата экосистемы:
 *  - hash ST-01 (наш писатель, proto-3): `#iso4017?size=M12&l=60&m_body=black_oxide`,
 *    а также `m.body=…`, ключ, в точности равный слоту (`body=…`), и устаревший `material=…`
 *    (только у детали с единственным слотом);
 *  - query proto-4: `?part=iso4017&p.size=M12&p.l=60&m.body=black_oxide`.
 *
 * Правила (почему так — URL-STATE.md):
 *  - непустой hash целиком главнее query, без слияния; неизвестный или битый hash = «ссылки нет»,
 *    query под ним не читается;
 *  - ID детали декодируется ровно один раз, `+` в ID — не пробел; значения не декодируются повторно;
 *  - первый `part` в query, последнее из повторных значений параметра/слота;
 *  - бюджеты: hash+search ≤ 16384 UTF-16, ≤ 128 пар, ключ ≤ 128, значение ≤ 1024, ID ≤ 128;
 *  - ключи `__proto__`, `prototype`, `constructor` запрещены; каталог проверяется по собственным свойствам;
 *  - значения проходят через местный разрешатель формы (resolveParams) в порядке формы:
 *    чужие параметры и ID материалов пропускаются, а не угадываются (`zinc` ≠ `zinc_blue`).
 *
 * Модуль не зависит от DOM и React: App вызывает его при старте и на `hashchange`.
 */
import { resolveParams } from '@/core/build';
import type { Val } from '@/core/expr';
import type { PartDef } from '@/core/types';

export const PART_LINK_BUDGET = { total: 16384, pairs: 128, key: 128, value: 1024, id: 128 } as const;

/** Проверенное состояние из ссылки: только явно заданные и допустимые значения. */
export interface PartLink {
  partId: string;
  params: Record<string, Val>;
  materials: Record<string, string>;
}

const UNSAFE = new Set(['__proto__', 'prototype', 'constructor']);
const own = (o: object | undefined, k: string): boolean =>
  !!o && !UNSAFE.has(k) && Object.prototype.hasOwnProperty.call(o, k);

type Pairs = [string, string][];

/** Пары query-строки в пределах бюджета; null — бюджет превышен. */
function pairsOf(query: string): Pairs | null {
  const out: Pairs = [];
  for (const [k, v] of new URLSearchParams(query)) {
    if (out.length >= PART_LINK_BUDGET.pairs || k.length > PART_LINK_BUDGET.key || v.length > PART_LINK_BUDGET.value)
      return null;
    out.push([k, v]);
  }
  return out;
}

/**
 * Разобрать ссылку. `hash` и `search` — как `location.hash` / `location.search` (с `#`/`?` или без).
 * `materialCatalog` — каталог материалов (ID → определение). null — ссылки нет.
 */
export function readPartLink(
  hash: string,
  search: string,
  catalog: readonly PartDef[],
  materialCatalog: Record<string, unknown>,
): PartLink | null {
  if (hash.length + search.length > PART_LINK_BUDGET.total) return null;
  const h = hash.startsWith('#') ? hash.slice(1) : hash;
  const s = search.startsWith('?') ? search.slice(1) : search;

  let partId: string;
  const rawParams = new Map<string, string>();
  // слот → [приоритет, значение]: 3 — m_/m. (явный), 2 — ключ равен слоту, 1 — material
  const rawSlots = new Map<string, [number, string]>();
  const putSlot = (slot: string, rank: number, v: string) => {
    const cur = rawSlots.get(slot);
    if (!cur || rank >= cur[0]) rawSlots.set(slot, [rank, v]);
  };

  let def: PartDef | undefined;
  const find = (id: string) =>
    id.length <= PART_LINK_BUDGET.id && !UNSAFE.has(id) ? catalog.find((p) => p.id === id) : undefined;

  if (h) {
    const q = h.indexOf('?');
    const rawId = q < 0 ? h : h.slice(0, q);
    try {
      partId = decodeURIComponent(rawId);
    } catch {
      return null;
    }
    def = find(partId);
    if (!def) return null;
    const pairs = pairsOf(q < 0 ? '' : h.slice(q + 1));
    if (!pairs) return null;
    const slots = Object.keys(def.materials ?? {});
    for (const [k, v] of pairs) {
      if (UNSAFE.has(k)) continue;
      if (k.startsWith('m_') || k.startsWith('m.')) putSlot(k.slice(2), 3, v);
      else if (k === 'material') {
        if (slots.length === 1) putSlot(slots[0], 1, v);
      } else if (own(def.materials, k)) putSlot(k, 2, v);
      else rawParams.set(k, v);
    }
  } else if (s) {
    const pairs = pairsOf(s);
    if (!pairs) return null;
    const first = pairs.find(([k]) => k === 'part');
    if (!first) return null;
    partId = first[1];
    def = find(partId);
    if (!def) return null;
    for (const [k, v] of pairs) {
      if (k.startsWith('p.')) rawParams.set(k.slice(2), v);
      else if (k.startsWith('m.')) putSlot(k.slice(2), 3, v);
    }
  } else return null;

  // Параметры — в порядке формы: допустимость вариантов зависит от предыдущих (размер → ряд длин).
  const accepted: Record<string, Val> = {};
  for (const p of def.params ?? []) {
    if (!rawParams.has(p.id) || UNSAFE.has(p.id)) continue;
    const raw = rawParams.get(p.id)!;
    if (raw === '') continue;
    if (p.type === 'series' || p.type === 'number') {
      const n = Number(raw);
      if (!Number.isFinite(n)) continue;
      accepted[p.id] = n;
    } else {
      const st = resolveParams(def, accepted).states.find((x) => x.def.id === p.id);
      const opt = st?.options?.find((o) => String(o.v) === raw);
      if (!opt) continue; // неверный вариант отбрасывается, а не заменяется первым пунктом
      accepted[p.id] = opt.v;
    }
  }
  // Итоговые значения — как их видит форма (ближайшая длина ряда, пределы числа).
  const params: Record<string, Val> = {};
  if (Object.keys(accepted).length) {
    const { values } = resolveParams(def, accepted);
    for (const k of Object.keys(accepted)) params[k] = values[k];
  }

  const materials: Record<string, string> = {};
  for (const [slot, [, v]] of rawSlots) {
    // Невалидный явный слот не заменяется менее приоритетным синонимом.
    if (!own(def.materials, slot) || !v) continue;
    if (def.materials![slot].options.includes(v) && own(materialCatalog, v)) materials[slot] = v;
  }
  return { partId, params, materials };
}

/**
 * Query без ключей ссылки proto-4 (`part`, `p.*`, `m.*`): после чтения писатель оставляет один
 * hash, чтобы при копировании адреса hash и query не спорили. Чужие ключи query сохраняются.
 */
export function stripPartLinkQuery(search: string): string {
  const q = new URLSearchParams(search);
  for (const k of [...q.keys()]) if (k === 'part' || k.startsWith('p.') || k.startsWith('m.')) q.delete(k);
  const rest = q.toString();
  return rest ? `?${rest}` : '';
}
