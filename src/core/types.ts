import type * as THREE from 'three';

/** Любое числовое поле JSON: число либо выражение-строка, вычисляемая в области параметров детали. */
export type Ex = number | string;

export interface StandardRef {
  code: string;
  /** «=» идентичен, «≈» близкий аналог, «осн.» основной стандарт каталога */
  rel?: string;
  note?: string;
}

export interface ParamOption { v: string | number; label?: string }

export interface ParamDef {
  id: string;
  label: string;
  /** select — список; number — свободный ввод; series — ряд значений, ограниченный диапазоном строки таблицы; variant — выбор стандарта (патч таблицы) */
  type: 'select' | 'number' | 'series' | 'variant';
  options?: (string | number | ParamOption)[];
  /** для select: взять варианты из ключей таблицы */
  fromTable?: boolean;
  /** этот параметр выбирает строку таблицы */
  key?: boolean;
  default?: string | number;
  min?: Ex; max?: Ex; step?: number; unit?: string;
  series?: number[];
}

export interface VariantDef {
  id: string;
  label?: string;
  /** переопределения строк таблицы для этого стандарта */
  patch?: Record<string, Record<string, number>>;
  /** постоянные, добавляемые в область вычислений */
  consts?: Record<string, number | string>;
  /** сверка `patch` с изданием стандарта этого варианта (как `PartDef.checked`) */
  checked?: CheckedRef;
}

export interface DimDef { id: string; label: string; unit?: string; desc?: string }

export interface MaterialSlot { label: string; options: string[]; default: string }

export type NodeDef = { op: string; [k: string]: unknown };

export interface InstDef {
  polar?: { count: Ex; radius?: Ex; phase?: Ex };
  linear?: { count: Ex; step: [Ex, Ex, Ex] };
}

export interface CompDef {
  id?: string;
  name: string;
  if?: Ex | boolean;
  material?: string;
  node?: NodeDef;
  ref?: string;
  params?: Record<string, Ex>;
  materials?: Record<string, string>;
  transform?: { t?: [Ex, Ex, Ex]; r?: [Ex, Ex, Ex] };
  instances?: InstDef;
}

/** Сведения о ручной сверке табличных размеров с изданием стандарта. */
export interface CheckedRef {
  /** дата сверки в формате YYYY-MM-DD */
  date: string;
  /** издание стандарта, по которому сверялись размеры */
  source: string;
  /** что именно сверялось вручную (колонки таблицы, допуски) */
  manual?: string;
  /** ключи таблицы, которые сознательно не сверялись с продукт-стандартом */
  ignore?: string[];
}

export interface PartDef {
  id: string;
  category: string;
  name: string;
  sub?: string;
  standards: StandardRef[];
  checked?: CheckedRef;
  designation?: string;
  params?: ParamDef[];
  table?: Record<string, Record<string, number>>;
  variants?: VariantDef[];
  vars?: Record<string, Ex>;
  dims?: DimDef[];
  materials?: Record<string, MaterialSlot>;
  components: CompDef[];
  display?: { rot?: [number, number, number]; view?: [number, number]; note?: string };
  seg?: number;
  notes?: string[];
}

export interface BuiltMesh {
  name: string;
  path: string;
  material: string;
  geometry: THREE.BufferGeometry;
  matrix: THREE.Matrix4;
  volume: number; // мм³ одного экземпляра
}

export interface BomItem {
  name: string;
  designation?: string;
  standard?: string;
  qty: number;
  /** отображаемое имя материала */
  material?: string;
  /** ключ материала в src/catalog/materials.json (для плотности и экспорта) */
  materialId?: string;
  mass: number; // г, суммарно по qty
  children?: BomItem[];
}

export interface BuiltPart {
  def: PartDef;
  meshes: BuiltMesh[];
  bom: BomItem;
  mass: number; // г
  volume: number; // мм³
  designation: string;
  scope: Record<string, string | number | boolean>;
  dims: { id: string; label: string; unit: string; value: number }[];
  triangles: number;
}

export interface ParamState {
  def: ParamDef;
  value: string | number;
  options?: { v: string | number; label: string }[];
  min?: number; max?: number;
}

export interface Registry {
  part(id: string): PartDef | undefined;
  /** плотность материала, кг/м³ */
  density(matId: string): number;
  materialName(matId: string): string;
}
