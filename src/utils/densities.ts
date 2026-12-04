/**
 * Справочные плотности материалов, кг/м³ (СИ) — единица LABS (docs/labs/DECISIONS.md, D-4; LABS-019).
 * До 2026-12-04 каталог хранил кг/дм³ (7,85); такие значения ещё принимаются при чтении — см. densityKgM3.
 * Источники: ISO 683-17 / ГОСТ 801-78 (подшипниковые стали), EN 10088-1,
 * EN 573-3 / ГОСТ 4784 (алюминий), ISO 1874 / ГОСТ 24888 (полиамиды),
 * ISO 1629 (каучуки).
 *
 * Каталог (`src/catalog/materials.json`) не может «назначить» плотность сам:
 * `npm run audit` сверяет каждое значение с этой таблицей.
 */

export const REFERENCE_DENSITY: Readonly<Record<string, number>> = {
  // стали и покрытия
  plain_steel: 7850,
  zinc_blue: 7850,
  zinc_yellow: 7850,
  black_oxide: 7850,
  phosphate: 7850,
  hdg: 7850,
  steel_plate: 7850,
  steel_cage: 7850,
  bearing_steel: 7810,
  bearing_ring: 7810,
  stainless_a2: 7900,
  stainless_440c: 7650,
  // цветные металлы
  brass: 8440,
  aluminium: 2700,
  // полимеры и уплотнения
  polyamide: 1320,
  nylon_blue: 1140,
  rubber_nbr: 1250,
  rubber_fkm: 1900,
  silicone_red: 1150,
  // керамика
  ceramic_si3n4: 3200,
};

/** Плотность по умолчанию (углеродистая сталь), кг/м³: материал не найден в каталоге. */
export const DEFAULT_DENSITY = 7850;

/**
 * Значения меньше этого порога считаются старой записью в кг/дм³ (= г/см³). Самый плотный элемент —
 * осмий, 22,59 г/см³, а твёрдых материалов легче 30 кг/м³ в каталоге деталей нет (пенопласты — не
 * конструкционный материал), так что обе шкалы не пересекаются.
 */
export const LEGACY_DENSITY_LIMIT = 30;

/** Приводит плотность к кг/м³: старые кг/дм³ (< LEGACY_DENSITY_LIMIT) умножаются на 1000 (PR-12: читаем оба формата). */
export function densityKgM3(value: number): number {
  return value > 0 && value < LEGACY_DENSITY_LIMIT ? value * 1000 : value;
}

/** Масса, г: объём в мм³ × плотность в кг/м³ (1 мм³ = 1e-9 м³, 1 кг = 1000 г). */
export function massG(volumeMm3: number, densityKgM3Value: number): number {
  return volumeMm3 * densityKgM3Value * 1e-6;
}

/** Справочная плотность материала, кг/м³, либо undefined, если материала нет в справочнике. */
export function densityOf(material: string): number | undefined {
  return REFERENCE_DENSITY[material];
}
