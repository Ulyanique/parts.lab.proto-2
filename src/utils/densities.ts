/**
 * Справочные плотности материалов, кг/дм³ (= г/см³).
 * Источники: ISO 683-17 / ГОСТ 801-78 (подшипниковые стали), EN 10088-1,
 * EN 573-3 / ГОСТ 4784 (алюминий), ISO 1874 / ГОСТ 24888 (полиамиды),
 * ISO 1629 (каучуки).
 *
 * Каталог (`src/catalog/materials.json`) не может «назначить» плотность сам:
 * `npm run audit` сверяет каждое значение с этой таблицей.
 */

export const REFERENCE_DENSITY: Readonly<Record<string, number>> = {
  // стали и покрытия
  plain_steel: 7.85,
  zinc_blue: 7.85,
  zinc_yellow: 7.85,
  black_oxide: 7.85,
  phosphate: 7.85,
  hdg: 7.85,
  steel_plate: 7.85,
  steel_cage: 7.85,
  bearing_steel: 7.81,
  bearing_ring: 7.81,
  stainless_a2: 7.9,
  stainless_440c: 7.65,
  // цветные металлы
  brass: 8.44,
  aluminium: 2.7,
  // полимеры и уплотнения
  polyamide: 1.32,
  nylon_blue: 1.14,
  rubber_nbr: 1.25,
  rubber_fkm: 1.9,
  silicone_red: 1.15,
  // керамика
  ceramic_si3n4: 3.2,
};

/** Справочная плотность материала либо undefined, если материала нет в справочнике. */
export function densityOf(material: string): number | undefined {
  return REFERENCE_DENSITY[material];
}
