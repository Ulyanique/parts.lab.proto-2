/**
 * Общие наборы проверок LABS из parts.lab.proto-4 (standards/conformance, копия без изменений,
 * хэши — standards/conformance/SOURCE.json):
 *  - material-v1 (40 случаев) — наш разбор пакетов `lab.material/1` (src/core/labMaterial.ts);
 *  - part-link-v1 (38 случаев) — наше чтение ссылок `labs.part-link/1` (src/utils/partLink.ts).
 *
 * Ожидания набора — местные для proto-4. Чужие ожидания не переписываются: для каждого отличия
 * каталогов ниже есть явная таблица соответствия ID с причиной, а для нашего уровня import —
 * собственный столбец ожиданий (IMPORT_EXPECTED), который сверяется с набором случай за случаем.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Ajv from 'ajv';
import { importLabMaterial, parseMaterialPackage, toLabMaterial, LabMaterialError } from '../src/core/labMaterial';
import { readPartLink, stripPartLinkQuery, PART_LINK_BUDGET, type PartLink } from '../src/utils/partLink';
import { encodeState } from '../src/utils/url';
import { resolveParams } from '../src/core/build';
import type { PartDef } from '../src/core/types';
import type { MaterialDef } from '../src/catalog';

const read = (f: string) => fs.readFileSync(f, 'utf8');
const json = (f: string) => JSON.parse(read(f));

/* ───────────────────────── происхождение ───────────────────────── */

test('conformance: копии наборов proto-4 побайтно совпадают с закреплёнными хэшами', () => {
  const src = json('standards/conformance/SOURCE.json');
  assert.match(src.revision, /^[0-9a-f]{40}$/);
  for (const [file, sha] of Object.entries(src.files as Record<string, string>)) {
    const actual = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    assert.equal(actual, sha, `${file} изменён локально — набор должен обновляться только новой копией с новым хэшем`);
  }
  // Общая схема материалов совпадает с proto-3 0.3.0 (её хэш записан и в provenance proto-4).
  const prov = json('standards/conformance/material-v1/provenance.json');
  assert.equal(
    src.files['standards/schemas/lab-material.schema.json'],
    prov.files['standards/schemas/lab-material.schema.json'],
  );
});

/* ───────────────────────── material-v1 ───────────────────────── */

interface MatCase {
  id: string;
  text?: string;
  recipe?: string;
  expected: { schema: boolean; archive4: boolean; native4: boolean; import3: boolean };
  scope: string;
}
const matSuite = json('standards/conformance/material-v1/suite.json') as { schema: string; cases: MatCase[] };

/** Рецепты больших входов — как в proto-4 scripts/standards/material-conformance.ts (в Git не хранятся). */
function caseText(c: MatCase): string {
  if (c.text !== undefined) return c.text;
  const pkg = {
    schema: 'lab.material/1',
    id: 'budget',
    name: 'Budget',
    source: { project: 'conformance' },
    native: { dialect: 'procmat/graph', version: 1, document: {} as Record<string, unknown> },
  };
  if (c.recipe === 'bytes') return ' '.repeat(500_001) + JSON.stringify(pkg);
  if (c.recipe === 'utf8') pkg.native.document.text = '界'.repeat(170_000);
  else if (c.recipe === 'items') pkg.native.document.values = Array(50_001).fill(0);
  else if (c.recipe === 'depth') {
    let value: unknown = 0;
    for (let i = 0; i < 49; i++) value = { child: value };
    pkg.native.document.nested = value;
  } else throw new Error(`неизвестный рецепт ${c.recipe}`);
  return JSON.stringify(pkg);
}

/**
 * Наш уровень import: принимаем только пакет с переносимым видом и без противоречий между
 * родным документом parts.lab и переносимыми секциями. Отличия от import3 (proto-3) — пять
 * известных «divergence» набора: там соседний API импортирует противоречивые пакеты, мы — нет.
 */
const IMPORT_ACCEPTED = new Set([
  'native4-real', // родной proto-4: micro/cover перенесены, family — потеря
  'native3-real', // родной proto-3 = наш формат: перенос без потерь
  'native3-uv', // uv — потеря (проекция задаётся деталью)
  'appearance-only', // вид без плотности: масса не считается, плотность не выдумывается
  'appearance-density',
  'graph-with-appearance', // граф не исполняется, берётся appearance
]);
const STRICTER_THAN_PROTO3 = new Set([
  'native4-extra-field',
  'native4-density-conflict',
  'native4-name-conflict',
  'native4-coat-conflict',
  'native3-coat-conflict',
  'native3-missing-portable',
]);

const ajv = new Ajv({ strict: false });
const validateSchema = ajv.compile(json('standards/schemas/lab-material.schema.json'));
const passes = (fn: () => unknown) => {
  try {
    return Boolean(fn());
  } catch (e) {
    if (!(e instanceof LabMaterialError) && !(e instanceof SyntaxError)) throw e; // чужие ошибки — это баг, а не отказ
    return false;
  }
};

test('material-v1: набор цел — 40 случаев, уникальные ID, схема набора', () => {
  assert.equal(matSuite.schema, 'labs.material-conformance/1');
  assert.equal(matSuite.cases.length, 40);
  assert.equal(new Set(matSuite.cases.map((c) => c.id)).size, 40);
  for (const id of [...IMPORT_ACCEPTED, ...STRICTER_THAN_PROTO3])
    assert.ok(
      matSuite.cases.some((c) => c.id === id),
      id,
    );
});

for (const c of matSuite.cases) {
  test(`material-v1 ${c.id} [${c.scope}]: schema / archive / import`, () => {
    const text = caseText(c);
    const schema = passes(() => validateSchema(JSON.parse(text)));
    const archive = passes(() => parseMaterialPackage(text));
    const imported = passes(() => importLabMaterial(text));
    assert.equal(schema, c.expected.schema, 'schema: общая JSON Schema');
    assert.equal(archive, c.expected.archive4, 'archive: тот же контракт, что archive4 у proto-4');
    assert.equal(imported, IMPORT_ACCEPTED.has(c.id), 'import: столбец IMPORT_ACCEPTED');
    // Импорт — подмножество archive; отличие от proto-3 только там, где набор сам помечает расхождение.
    if (imported) assert.ok(archive);
    if (imported !== c.expected.import3)
      assert.ok(STRICTER_THAN_PROTO3.has(c.id), `${c.id}: неожиданное расхождение с import3`);
  });
}

test('material-v1: импорт честно сообщает о потерях и не выдумывает плотность', () => {
  const byId = (id: string) => importLabMaterial(caseText(matSuite.cases.find((c) => c.id === id)!));
  const n3 = byId('native3-real');
  assert.deepEqual(n3.losses, []);
  assert.equal(n3.material.density, 7850);
  assert.equal(n3.material.micro?.scale, 22);
  assert.equal(n3.material.cover, 0.6);
  const ao = byId('appearance-only');
  assert.equal(ao.material.density, undefined);
  assert.ok(ao.losses.some((l) => l.includes('densityKgM3')));
  assert.ok(byId('native4-real').losses.some((l) => l.startsWith('family')));
  assert.ok(byId('native3-uv').losses.some((l) => l.startsWith('uv')));
  assert.ok(byId('graph-with-appearance').losses.some((l) => l.includes('procmat/graph')));
  // Настоящий экспорт proto-3 (parts3-zinc.json) импортируется без потерь.
  assert.deepEqual(importLabMaterial(read('standards/conformance/material-v1/parts3-zinc.json')).losses, []);
});

test('material-v1: каждый материал нашего каталога экспортируется по общей схеме и читается обратно', () => {
  const mats = json('src/catalog/materials.json') as Record<string, MaterialDef>;
  assert.ok(Object.keys(mats).length >= 20);
  for (const [id, m] of Object.entries(mats)) {
    const { pkg } = toLabMaterial(id, m);
    assert.ok(validateSchema(pkg), `${id}: ${JSON.stringify(validateSchema.errors?.[0])}`);
    const back = importLabMaterial(JSON.stringify(pkg));
    const portable: Partial<MaterialDef> = { ...m };
    delete portable.micro;
    delete portable.cover;
    assert.deepEqual(back.material, { ...portable, color: m.color.toLowerCase() }, id);
    assert.equal(back.id, id);
  }
});

/* ───────────────────────── part-link-v1 ───────────────────────── */

interface LinkCase {
  id: string;
  hash: string;
  search: string;
  expected: null | {
    partId: string;
    values: Record<string, Record<string, unknown>>;
    slots: Record<string, Record<string, string>>;
  };
}
const linkSuite = json('standards/conformance/part-link-v1/suite.json') as { schema: string; cases: LinkCase[] };

const dir = path.resolve('src/catalog/parts');
const catalog: PartDef[] = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .map((f) => json(path.join(dir, f)));
const materials = json('src/catalog/materials.json') as Record<string, unknown>;

/**
 * Явное соответствие ID каталогов proto-4 → proto-2 (без угадывания по сходству имён):
 *  - слот материала ISO 4017 у proto-4 называется `main`, у нас `body` (тот же смысл — покрытие болта);
 *  - параметра `hand` (направление резьбы) у нашего ISO 4017 нет: по контракту неизвестный
 *    параметр пропускается, поэтому из ожиданий он убирается.
 * Остальные ID (iso4017, iso7089, size, l, black_oxide, stainless_a2, zinc_yellow) совпадают.
 */
const SLOT_MAP: Record<string, Record<string, string>> = { iso4017: { main: 'body' } };
const ABSENT_PARAMS: Record<string, string[]> = { iso4017: ['hand'] };
/** Местная форма: у нас размер по умолчанию M8 (ISO 4017: l ≤ 80), у proto-4 — M10 (l ≤ 150). */
const LOCAL_VALUES: Record<string, Record<string, unknown>> = { 'numeric-max-form': { l: 80 } };

const mapInput = (s: string) => s.replace(/(^|[?&#])(m_|m\.)?main=/g, '$1$2body=');
function mapExpected(c: LinkCase): PartLink | null {
  if (!c.expected) return null;
  const id = c.expected.partId;
  const params = { ...(c.expected.values[id] ?? {}), ...(LOCAL_VALUES[c.id] ?? {}) };
  for (const k of ABSENT_PARAMS[id] ?? []) delete params[k];
  const materials: Record<string, string> = {};
  for (const [slot, v] of Object.entries(c.expected.slots[id] ?? {})) materials[SLOT_MAP[id]?.[slot] ?? slot] = v;
  return { partId: id, params: params as PartLink['params'], materials };
}

test('part-link-v1: набор цел — 38 случаев; соответствие ID опирается на реальный каталог', () => {
  assert.equal(linkSuite.schema, 'labs.part-link-cases/1');
  assert.equal(linkSuite.cases.length, 38);
  const iso4017 = catalog.find((p) => p.id === 'iso4017')!;
  assert.deepEqual(Object.keys(iso4017.materials ?? {}), ['body']);
  assert.ok(!iso4017.params?.some((p) => p.id === 'hand'));
  for (const m of ['black_oxide', 'stainless_a2', 'zinc_yellow'])
    assert.ok(iso4017.materials!.body.options.includes(m), m);
  assert.ok(!iso4017.materials!.body.options.includes('brass'));
  assert.equal(iso4017.table?.M8?.lmax, 80);
});

for (const c of linkSuite.cases) {
  test(`part-link-v1 ${c.id}`, () => {
    const got = readPartLink(mapInput(c.hash), mapInput(c.search), catalog, materials);
    assert.deepEqual(got, mapExpected(c));
  });
}

test('part-link: бюджеты и запрещённые ключи — ссылки нет, а не частичное чтение', () => {
  const long = 'x'.repeat(PART_LINK_BUDGET.value + 1);
  assert.equal(readPartLink(`#iso4017?size=${long}`, '', catalog, materials), null);
  assert.equal(readPartLink(`#iso4017?${'k'.repeat(PART_LINK_BUDGET.key + 1)}=1`, '', catalog, materials), null);
  const many = Array.from({ length: PART_LINK_BUDGET.pairs + 1 }, (_, i) => `k${i}=1`).join('&');
  assert.equal(readPartLink(`#iso4017?${many}`, '', catalog, materials), null);
  assert.equal(readPartLink('#iso4017', '?' + 'a'.repeat(PART_LINK_BUDGET.total), catalog, materials), null);
  assert.equal(readPartLink('#prototype', '', catalog, materials), null);
  const link = readPartLink('#iso4017?m_constructor=x&toString=1', '', catalog, materials)!;
  assert.deepEqual(link, { partId: 'iso4017', params: {}, materials: {} });
  assert.equal(Object.getPrototypeOf(link.params), Object.prototype);
});

test('part-link: наш писатель (hash ST-01) читается без потерь для конфигураций по умолчанию всех деталей', () => {
  for (const def of catalog) {
    // Значения, которые показывает форма (а не сырые default: у ISO 4014/4017 default l = 30 лежит
    // вне ряда M8 при lmin = 4d = 32, и форма показывает 35).
    const params = resolveParams(def, {}).values;
    const mats: Record<string, string> = {};
    for (const [slot, s] of Object.entries(def.materials ?? {})) mats[slot] = s.default;
    const link = readPartLink(encodeState(def.id, params, mats), '', catalog, materials);
    assert.ok(link, def.id);
    assert.equal(link.partId, def.id);
    assert.deepEqual(link.materials, mats, `${def.id}: материалы`);
    assert.deepEqual(link.params, params, `${def.id}: параметры (типы тоже: число остаётся числом)`);
  }
});

test('part-link: после чтения из query убираются только ключи ссылки', () => {
  assert.equal(stripPartLinkQuery('?part=iso4017&p.l=60&m.body=black_oxide'), '');
  assert.equal(stripPartLinkQuery('?utm_source=x&part=iso4017&p.l=60'), '?utm_source=x');
  assert.equal(stripPartLinkQuery(''), '');
});
