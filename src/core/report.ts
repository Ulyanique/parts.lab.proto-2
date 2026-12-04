import type { BomItem, BuiltPart } from './types';
import materialsJson from '../catalog/materials.json';
import { version as APP_VERSION } from '../../package.json';

/**
 * Отчёт о собранной детали — то, что пользователь ожидает от «экспорта JSON» результата:
 * обозначение, параметры, размеры, масса, объём, спецификация (BOM). В отличие от исходного
 * описания `PartDef` (кнопка «JSON»), отчёт описывает конкретную конфигурацию.
 */

const MATERIALS = materialsJson as Record<string, { name: string; density: number }>;

export const REPORT_FORMAT = 'geometria.part-report';
export const REPORT_VERSION = 1;

export interface ReportBomItem {
  name: string;
  designation?: string;
  standard?: string;
  qty: number;
  material?: { id: string; name: string; density_kg_dm3?: number };
  mass_g: number;
  children?: ReportBomItem[];
}

export interface PartReport {
  format: typeof REPORT_FORMAT;
  version: typeof REPORT_VERSION;
  generator: { name: 'Geometria'; version: string };
  generatedAt: string;
  units: { length: 'mm'; mass: 'g'; volume: 'mm3' };
  part: {
    id: string;
    name: string;
    designation: string;
    category: string;
    standards: { code: string; rel?: string }[];
  };
  parameters: Record<string, string | number | boolean>;
  dimensions: { id: string; label: string; unit: string; value: number }[];
  mass_g: number;
  volume_mm3: number;
  triangles: number;
  bom: ReportBomItem;
}

const round = (v: number, digits: number) => {
  const k = 10 ** digits;
  const r = Math.round(v * k) / k;
  return Object.is(r, -0) ? 0 : r;
};

function bomItem(b: BomItem): ReportBomItem {
  const m = b.material ? MATERIALS[b.material] : undefined;
  return {
    name: b.name,
    ...(b.designation ? { designation: b.designation } : {}),
    ...(b.standard ? { standard: b.standard } : {}),
    qty: b.qty,
    ...(b.material
      ? { material: { id: b.material, name: m?.name ?? b.material, ...(m ? { density_kg_dm3: m.density } : {}) } }
      : {}),
    mass_g: round(b.mass, 4),
    ...(b.children?.length ? { children: b.children.map(bomItem) } : {}),
  };
}

/** Строит отчёт. `now` — для детерминированных тестов. */
export function buildReport(part: BuiltPart, now: Date = new Date()): PartReport {
  const parameters: Record<string, string | number | boolean> = {};
  for (const p of part.def.params ?? []) {
    const v = part.scope[p.id];
    if (v !== undefined) parameters[p.id] = typeof v === 'number' ? round(v, 6) : v;
  }
  return {
    format: REPORT_FORMAT,
    version: REPORT_VERSION,
    generator: { name: 'Geometria', version: APP_VERSION },
    generatedAt: now.toISOString(),
    units: { length: 'mm', mass: 'g', volume: 'mm3' },
    part: {
      id: part.def.id,
      name: part.def.name,
      designation: part.designation,
      category: part.def.category,
      standards: part.def.standards.map((s) => ({ code: s.code, ...(s.rel ? { rel: s.rel } : {}) })),
    },
    parameters,
    dimensions: part.dims.map((d) => ({ ...d, value: round(d.value, 6) })),
    mass_g: round(part.mass, 4),
    volume_mm3: round(part.volume, 3),
    triangles: part.triangles,
    bom: bomItem(part.bom),
  };
}

export function exportReportJSON(part: BuiltPart, now?: Date): Blob {
  return new Blob([JSON.stringify(buildReport(part, now), null, 2)], { type: 'application/json' });
}
