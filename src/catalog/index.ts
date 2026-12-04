import type { PartDef, Registry } from '@/core/types';
import materialsJson from './materials.json';
import { validateCatalog } from './validate';
import { DEFAULT_DENSITY, densityKgM3 } from '@/utils/densities';

/** Каталог: каждый JSON из parts/ — отдельная деталь или сборка. */
let modules: Record<string, PartDef> = {};
try {
  modules = import.meta.glob('./parts/*.json', { eager: true, import: 'default' }) as Record<string, PartDef>;
} catch {
  modules = {};
}

export interface MaterialDef {
  name: string; color: string; metalness: number; roughness: number;
  /** плотность, кг/м³ (LABS-019); старые кг/дм³ принимаются при чтении */
  density: number;
  clearcoat?: number; clearcoatRoughness?: number; iridescence?: number;
  iridescenceIOR?: number;
  /** диапазон толщины плёнки покрытия, нм: шейдер берёт точку диапазона по пятнам (радужный хромат) */
  iridescenceThickness?: [number, number];
  /**
   * Микрорельеф материала и покрытия (формат proto-2, принят proto-3): зерно `scale` (1/мм) и
   * высота `bump` (мм), вариация шероховатости `rough`, пятна `mottle` (1/мм) с амплитудой
   * шероховатости `mottleAmp` и яркости `tint`; `spangle` — средний размер кристалла блёсток цинка, мм
   * (горячее цинкование; 0 или нет — без блёсток).
   */
  micro?: { scale: number; bump: number; rough: number; mottle: number; mottleAmp: number; tint?: number; spangle?: number };
  /**
   * Насколько покрытие скрывает следы обработки (src/render/processLooks.ts), 0…1:
   * 0 — голый металл, 0,6 — гальванический цинк 8 мкм, 1 — горячий цинк, полимеры, керамика.
   */
  cover?: number;
}

export const MATERIALS = materialsJson as unknown as Record<string, MaterialDef>;

export const CATEGORIES: { id: string; name: string }[] = [
  { id: 'fasteners', name: 'Крепёж' },
  { id: 'washers', name: 'Шайбы' },
  { id: 'bearings', name: 'Подшипники' },
  { id: 'rolling', name: 'Тела качения' },
  { id: 'pins', name: 'Штифты, шпонки' },
  { id: 'rings', name: 'Стопорные кольца' },
  { id: 'seals', name: 'Уплотнения' },
  { id: 'assemblies', name: 'Соединения' },
];

const ORDER = ['iso4014', 'iso4017', 'iso4762', 'iso4032', 'iso4035', 'iso7040', 'iso7089', 'din127b'];

export function loadCatalog(): PartDef[] {
  const list = Object.values(modules);
  // Проверка структуры каталога по JSON Schema — ловит ошибки JSON до
  // генерации геометрии (касты TS не видят структурные ошибки данных).
  const { issues, duplicateIds } = validateCatalog(list);
  if (issues.length > 0 || duplicateIds.length > 0) {
    const lines = [
      ...duplicateIds.map((id) => `  × дублирующий id «${id}»`),
      ...issues.flatMap((x) => x.issues.map((i) => `  × ${x.part}${i.path}: ${i.message}`)),
    ];
    throw new Error(`Каталог не валиден по JSON Schema:\n${lines.join('\n')}`);
  }
  // внутри раздела — по основному стандарту (ISO → DIN → ГОСТ), затем по id;
  // исключение — деталь, вынесенная вперёд списком ORDER
  const rank = (p: PartDef) => {
    const i = ORDER.indexOf(p.id);
    if (i >= 0) return i;
    const code = p.standards[0]?.code ?? '';
    const family = code.startsWith('ISO') ? 0 : code.startsWith('DIN') ? 1 : 2;
    return 100 + family;
  };
  return list.sort((a, b) => {
    const ca = CATEGORIES.findIndex((c) => c.id === a.category), cb = CATEGORIES.findIndex((c) => c.id === b.category);
    if (ca !== cb) return ca - cb;
    const ra = rank(a), rb = rank(b);
    if (ra !== rb) return ra - rb;
    return a.id.localeCompare(b.id);
  });
}

export function makeRegistry(list: PartDef[]): Registry {
  const map = new Map(list.map((p) => [p.id, p]));
  return {
    part: (id) => map.get(id),
    density: (m) => densityKgM3(MATERIALS[m]?.density ?? DEFAULT_DENSITY),
    materialName: (m) => MATERIALS[m]?.name ?? m,
  };
}
