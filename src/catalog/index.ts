import type { PartDef, Registry } from '@/core/types';
import materialsJson from './materials.json';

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
  return list.sort((a, b) => {
    const ca = CATEGORIES.findIndex((c) => c.id === a.category), cb = CATEGORIES.findIndex((c) => c.id === b.category);
    if (ca !== cb) return ca - cb;
    const ia = ORDER.indexOf(a.id), ib = ORDER.indexOf(b.id);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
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
