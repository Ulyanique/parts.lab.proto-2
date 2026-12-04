/**
 * Обмен материалами LABS — пакет `lab.material/1` (docs/labs/MATERIAL-CONFORMANCE.md,
 * общая схема standards/schemas/lab-material.schema.json, побайтно равная proto-3 и proto-4).
 *
 * Три уровня, как в наборе проверок `material-v1` (40 случаев, tests/conformance.test.ts):
 *  1. schema  — структура по общей JSON Schema (Draft-07);
 *  2. archive — `parseMaterialPackage`: ограниченный разбор JSON (500 КБ UTF-8, глубина 48,
 *     50 000 узлов, без NaN/Infinity и ключей `__proto__`/`prototype`/`constructor`) + схема +
 *     смысловая проверка плёнки (толщина «от» ≤ «до»). Тот же контракт, что archive4 у proto-4;
 *  3. import  — `importLabMaterial`: перевод в материал нашего каталога. Строже соседей:
 *     если у пакета есть родной документ parts.lab (proto-3/proto-4), его имя, плотность и PBR
 *     обязаны совпасть с переносимыми секциями — противоречивый пакет не импортируется.
 *     Графы mat.lab не исполняются: берётся только `appearance`, потери перечисляются.
 *     Плотность не выдумывается: без `engineering` материал годен для вида, но не для массы.
 *
 * Экспорт (`toLabMaterial`) пишет переносимые секции без `native`: диалект parts.lab.proto-2
 * в общей схеме пока не зарегистрирован (закрытый реестр), а выдавать себя за proto-3 нельзя.
 * Микрорельеф и `cover` при этом теряются — это указано в `losses`. Предложение LABS-023.
 */
import Ajv from 'ajv';
import schema from '../../standards/schemas/lab-material.schema.json';
import type { MaterialDef } from '@/catalog';

export const LAB_MATERIAL_SCHEMA = 'lab.material/1';
export const LAB_MATERIAL_BUDGET = { bytes: 500_000, depth: 48, items: 50_000 } as const;

export interface LabAppearance {
  baseColor: string;
  metalness: number;
  roughness: number;
  clearcoat?: number;
  clearcoatRoughness?: number;
  sheen?: number;
  iridescence?: number;
  iridescenceIOR?: number;
  iridescenceThicknessNm?: [number, number];
}

export interface LabMaterialPackage {
  schema: typeof LAB_MATERIAL_SCHEMA;
  id: string;
  name: string;
  source: { project: string; revision?: string };
  appearance?: LabAppearance;
  engineering?: { densityKgM3: number };
  native?: { dialect: string; version: 1; document: Record<string, unknown> };
}

let validator: ReturnType<Ajv['compile']> | null = null;
function validate(v: unknown): boolean {
  validator ??= new Ajv({ strict: false, allErrors: false }).compile(schema as never);
  return validator(v) as boolean;
}
function schemaError(): string {
  const e = validator?.errors?.[0];
  return e ? `${e.instancePath || '/'} ${e.message}` : 'не соответствует схеме';
}

export class LabMaterialError extends Error {
  constructor(message: string) {
    super(`lab.material: ${message}`);
    this.name = 'LabMaterialError';
  }
}

const UNSAFE = new Set(['__proto__', 'prototype', 'constructor']);

/** Ограниченный разбор JSON: бюджеты считаются до схемы и до любых преобразований. */
export function parseBoundedJson(text: string): unknown {
  if (new TextEncoder().encode(text).length > LAB_MATERIAL_BUDGET.bytes) throw new LabMaterialError('больше 500 КБ');
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch (e) {
    throw new LabMaterialError(`не JSON (${(e as Error).message})`);
  }
  let items = 0;
  const visit = (value: unknown, depth: number): void => {
    if (++items > LAB_MATERIAL_BUDGET.items || depth > LAB_MATERIAL_BUDGET.depth)
      throw new LabMaterialError('превышен предел структуры (глубина 48, узлов 50 000)');
    if (typeof value === 'number' && !Number.isFinite(value)) throw new LabMaterialError('нечисловое значение');
    if (!value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (UNSAFE.has(key)) throw new LabMaterialError(`запрещённый ключ «${key}»`);
      visit(child, depth + 1);
    }
  };
  visit(input, 0);
  return input;
}

/** Уровень archive: пакет структурно и по смыслу корректен (родной документ не применяется). */
export function parseMaterialPackage(text: string): LabMaterialPackage {
  const input = parseBoundedJson(text);
  if (!validate(input)) throw new LabMaterialError(schemaError());
  const pkg = input as LabMaterialPackage;
  const film = pkg.appearance?.iridescenceThicknessNm;
  if (film && film[0] > film[1]) throw new LabMaterialError('диапазон толщины плёнки перевёрнут');
  return pkg;
}

/** Материал нашего каталога из пакета; density отсутствует, если пакет её не несёт. */
export type ImportedMaterial = Omit<MaterialDef, 'density'> & { density?: number };

export interface MaterialImport {
  id: string;
  material: ImportedMaterial;
  /** что из пакета не перенесено (честный список потерь, а не молчаливое отбрасывание) */
  losses: string[];
}

const PARTS_DIALECTS = new Set(['parts-lab.proto-3/material', 'parts-lab.proto-4/material']);
/** Переносимое поле ↔ поле родного документа parts.lab (общий предок формата у proto-2/3/4). */
const NATIVE_FIELD: Record<keyof LabAppearance, string> = {
  baseColor: 'color',
  metalness: 'metalness',
  roughness: 'roughness',
  clearcoat: 'clearcoat',
  clearcoatRoughness: 'clearcoatRoughness',
  sheen: 'sheen',
  iridescence: 'iridescence',
  iridescenceIOR: 'iridescenceIOR',
  iridescenceThicknessNm: 'iridescenceThickness',
};
const same = (a: unknown, b: unknown) =>
  JSON.stringify(typeof a === 'string' ? a.toLowerCase() : a) ===
  JSON.stringify(typeof b === 'string' ? b.toLowerCase() : b);

/** Уровень import: пакет → материал каталога parts.lab.proto-2. */
export function importLabMaterial(text: string): MaterialImport {
  const pkg = parseMaterialPackage(text);
  const a = pkg.appearance;
  if (!a) throw new LabMaterialError('нет переносимого вида (appearance); граф mat.lab здесь не исполняется');
  const losses: string[] = [];
  const doc = pkg.native?.document;
  const parts = pkg.native && PARTS_DIALECTS.has(pkg.native.dialect) ? doc : undefined;

  if (parts) {
    // Родной документ parts.lab должен говорить то же, что переносимые секции.
    const bad: string[] = [];
    if (parts.name !== pkg.name) bad.push('name');
    if (parts.density !== pkg.engineering?.densityKgM3) bad.push('density');
    for (const [k, nk] of Object.entries(NATIVE_FIELD) as [keyof LabAppearance, string][]) {
      if (!same(a[k], parts[nk])) bad.push(k);
    }
    if (bad.length)
      throw new LabMaterialError(
        `родной документ ${pkg.native!.dialect} противоречит переносимым секциям: ${bad.join(', ')}`,
      );
  } else if (pkg.native) {
    losses.push(`native ${pkg.native.dialect}: граф не исполняется, взят только appearance`);
  }

  const material: ImportedMaterial = {
    name: pkg.name,
    color: a.baseColor.toLowerCase(),
    metalness: a.metalness,
    roughness: a.roughness,
    ...(a.clearcoat !== undefined && { clearcoat: a.clearcoat }),
    ...(a.clearcoatRoughness !== undefined && { clearcoatRoughness: a.clearcoatRoughness }),
    ...(a.iridescence !== undefined && { iridescence: a.iridescence }),
    ...(a.iridescenceIOR !== undefined && { iridescenceIOR: a.iridescenceIOR }),
    ...(a.iridescenceThicknessNm && {
      iridescenceThickness: [a.iridescenceThicknessNm[0], a.iridescenceThicknessNm[1]] as [number, number],
    }),
    ...(pkg.engineering && { density: pkg.engineering.densityKgM3 }),
  };
  if (!pkg.engineering) losses.push('нет engineering.densityKgM3: масса не считается, плотность не подставляется');
  if (a.sheen !== undefined) losses.push('sheen: в рендере parts.lab.proto-2 нет');

  if (parts) {
    // Микрорельеф и покрытие: формат proto-2 = proto-3; у proto-4 бывают сокращения строкой.
    const micro = parts.micro;
    if (micro && typeof micro === 'object') material.micro = micro as MaterialDef['micro'];
    else if (micro !== undefined) losses.push(`micro «${String(micro)}»: сокращение proto-4 не переводится`);
    if (typeof parts.cover === 'number') material.cover = parts.cover;
    if (parts.family !== undefined) losses.push('family: в каталоге proto-2 нет семейств');
    if (parts.uv !== undefined) losses.push(`uv «${String(parts.uv)}»: проекция задаётся деталью, а не материалом`);
  }
  return { id: pkg.id, material, losses };
}

/** Материал каталога → пакет `lab.material/1` (переносимые секции, проверен своим же разбором). */
export function toLabMaterial(
  id: string,
  m: MaterialDef,
  source: LabMaterialPackage['source'] = { project: 'parts-2' },
): { pkg: LabMaterialPackage; losses: string[] } {
  const appearance: LabAppearance = {
    baseColor: m.color,
    metalness: m.metalness,
    roughness: m.roughness,
    ...(m.clearcoat !== undefined && { clearcoat: m.clearcoat }),
    ...(m.clearcoatRoughness !== undefined && { clearcoatRoughness: m.clearcoatRoughness }),
    ...(m.iridescence !== undefined && { iridescence: m.iridescence }),
    ...(m.iridescenceIOR !== undefined && { iridescenceIOR: m.iridescenceIOR }),
    ...(m.iridescenceThickness && { iridescenceThicknessNm: [...m.iridescenceThickness] as [number, number] }),
  };
  const draft = {
    schema: LAB_MATERIAL_SCHEMA,
    id,
    name: m.name,
    source,
    appearance,
    engineering: { densityKgM3: m.density },
  };
  const losses: string[] = [];
  if (m.micro) losses.push('micro: диалект proto-2 не зарегистрирован в общей схеме (LABS-023)');
  if (m.cover !== undefined) losses.push('cover: то же');
  return { pkg: parseMaterialPackage(JSON.stringify(draft)), losses };
}
