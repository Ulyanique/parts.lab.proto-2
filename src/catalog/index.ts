import type { PartDef, Registry } from '@/core/types';
import materialsJson from './materials.json';
import { validateCatalog } from './validate';

/** Каталог: каждый JSON из parts/ — отдельная деталь или сборка. */
let modules: Record<string, PartDef> = {};
try {
  modules = import.meta.glob('./parts/*.json', { eager: true, import: 'default' }) as Record<string, PartDef>;
} catch {
  modules = {};
}

export interface MaterialDef {
  name: string; color: string; metalness: number; roughness: number; density: number;
  clearcoat?: number; clearcoatRoughness?: number; sheen?: number; iridescence?: number;
  iridescenceIOR?: number; iridescenceThickness?: [number, number]; specularIntensity?: number;
  micro?: { scale: number; bump: number; rough: number; mottle: number; mottleAmp: number; turned?: number };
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
    density: (m) => MATERIALS[m]?.density ?? 7.85,
    materialName: (m) => MATERIALS[m]?.name ?? m,
  };
}
