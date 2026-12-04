/**
 * Входы для проверок «по всему каталогу»: строки таблицы {по умолчанию, первая, последняя} ×
 * каждое значение каждого списка (select) и варианта стандарта — по одному параметру за раз,
 * остальные по умолчанию. Полный перебор произведения не нужен: списки меняют геометрию
 * независимо (исполнение 2Z не зависит от класса точности), а число сборок растёт линейно.
 *
 * До 2026-12-04 проверки перебирали только строки: исполнения 2Z/2RS подшипников не строил ни один
 * тест оболочек, ни независимая проверка. proto-3 нашёл у себя врезание шайб именно в них.
 */
import { optList, resolveParams } from './build';
import type { PartDef } from './types';

export type CoverageInput = Record<string, string | number>;

export function coverageInputs(def: PartDef): CoverageInput[] {
  const params = def.params ?? [];
  const key = params.find((p) => p.key);
  const rows = key && def.table ? Object.keys(def.table) : [];
  const rowInputs: CoverageInput[] = [{}];
  if (key && rows.length > 1) rowInputs.push({ [key.id]: rows[0] }, { [key.id]: rows[rows.length - 1] });

  const choices = params.filter((p) => !p.key && (p.type === 'select' || p.type === 'variant'));
  const out: CoverageInput[] = [];
  const seen = new Set<string>();
  const add = (input: CoverageInput) => {
    const sig = JSON.stringify(resolveParams(def, input).values);
    if (seen.has(sig)) return;
    seen.add(sig);
    out.push(input);
  };
  for (const row of rowInputs) {
    add(row);
    for (const p of choices) for (const o of optList(def, p)) add({ ...row, [p.id]: o.v });
  }
  return out;
}

/** `id?k=v&…` — та же запись, что у scripts/independent/dump-meshes.mts */
export function coverageSpecs(def: PartDef): string[] {
  return coverageInputs(def).map((input) => {
    const q = new URLSearchParams(Object.entries(input).map(([k, v]) => [k, String(v)])).toString();
    return q ? `${def.id}?${q}` : def.id;
  });
}
