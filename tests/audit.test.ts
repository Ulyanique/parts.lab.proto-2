import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { auditAppearance, auditCatalog, auditMaterials, auditPart, type Finding } from '../src/core/audit';
import { acrossCorners, flatsAcross } from '../src/utils/iso272';
import { densityKgM3, densityOf, massG, REFERENCE_DENSITY } from '../src/utils/densities';
import { MATERIALS } from '../src/catalog';
import { CATEGORIES } from '../src/catalog';
import type { PartDef } from '../src/core/types';

const dir = path.resolve('src/catalog/parts');
const parts: PartDef[] = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));

const base = (): PartDef => ({
  id: 'test_part',
  category: 'fasteners',
  name: 'Тестовая деталь',
  standards: [{ code: 'ISO 4014', rel: 'осн.' }],
  checked: { date: '2026-01-01', source: 'ISO 4014:2011' },
  params: [{ id: 'size', label: 'Размер', type: 'select', fromTable: true, key: true, default: 'M8' }],
  table: { M8: { d: 8, P: 1.25, s: 13 } },
  components: [{ name: 'Тело', node: { op: 'thread', d: 'd', P: 'P', z0: 0, z1: 10 } }],
});

const codes = (f: Finding[]) => f.map((x) => x.code);
const errors = (f: Finding[]) => f.filter((x) => x.level === 'error');

test('catalog: passes the standard-compliance audit', () => {
  const findings = auditCatalog(parts, { categories: CATEGORIES.map((c) => c.id), today: '2030-01-01' });
  assert.deepEqual(errors(findings), [], 'каталог должен проходить аудит без ошибок');
});

test('catalog: every part records the standard it was verified against', () => {
  for (const def of parts) {
    assert.ok(def.checked, `${def.id}: нет блока checked`);
    assert.match(def.checked!.date, /^\d{4}-\d{2}-\d{2}$/, `${def.id}: дата сверки в формате YYYY-MM-DD`);
    assert.ok(def.checked!.source.trim().length > 0, `${def.id}: не указано издание стандарта`);
    assert.ok(
      !def.checked!.date.startsWith('20') || def.checked!.date <= new Date().toISOString().slice(0, 10),
      `${def.id}: дата сверки в будущем`,
    );
  }
});

test('audit: a default length outside the default row range is rejected', () => {
  const def = base();
  def.params!.push({ id: 'l', label: 'Длина', type: 'series', series: [25, 30, 35, 40], default: 30, min: 'lmin', max: 'lmax' });
  def.table!.M8 = { ...def.table!.M8, lmin: 32, lmax: 40 };
  assert.ok(codes(auditPart(def)).includes('series-default'), 'l = 30 при lmin = 32');
  def.params![1].default = 35;
  assert.ok(!codes(auditPart(def)).includes('series-default'));
  def.params![1].default = 33;
  assert.ok(codes(auditPart(def)).includes('series-default'), '33 нет в ряду');
});

test('audit: a metal darker than any dielectric (F0 < 0.04) is rejected', () => {
  const m = (color: string, metalness: number) => ({ x: { name: 'x', color, metalness, roughness: 0.4 } });
  assert.ok(codes(auditAppearance(m('#2c2e31', 0.9))).includes('appearance-f0'), 'прежнее чернение: F0 ≈ 0,028');
  assert.ok(!codes(auditAppearance(m('#4e5054', 1))).includes('appearance-f0'));
  assert.ok(!codes(auditAppearance(m('#141414', 0))).includes('appearance-f0'), 'диэлектрик не проверяется');
});

test('audit: a part without checked is rejected', () => {
  const def = base();
  delete def.checked;
  assert.ok(codes(auditPart(def)).includes('checked-missing'));
});

test('audit: non-standard thread pitch is rejected', () => {
  const def = base();
  def.table!.M8.P = 1.3;
  assert.ok(codes(auditPart(def)).includes('thread-pitch'), 'P=1.3 не стандартный шаг для M8');
});

test('audit: threaded table without a thread node is rejected', () => {
  const def = base();
  def.components = [{ name: 'Тело', node: { op: 'cylinder', r: 4, z0: 0, z1: 10 } }];
  assert.ok(codes(auditPart(def)).includes('thread-missing'));
});

test('audit: assemblege borrowing threads from a referenced part is allowed', () => {
  const def = base();
  def.components = [{ name: 'Болт', ref: 'iso4014', params: { size: 'size', l: 30 } }];
  assert.ok(!codes(auditPart(def)).includes('thread-missing'));
});

test('audit: primary standard must be the first entry and flagged', () => {
  const def = base();
  def.standards = [{ code: 'DIN 931', rel: '≈' }];
  assert.ok(codes(auditPart(def)).includes('standard-primary'));
  const def2 = base();
  def2.standards = [
    { code: 'ISO 4014', rel: 'осн.' },
    { code: 'DIN 931', rel: 'осн.' },
  ];
  assert.ok(codes(auditPart(def2)).includes('standard-primary'));
});

test('audit: unknown category and broken row columns are reported', () => {
  const def = base();
  def.category = 'no_such_category';
  def.table!.M10 = { d: 10, P: 1.5 };
  const found = codes(auditPart(def, { categories: ['fasteners'] }));
  assert.ok(found.includes('category-unknown'));
  assert.ok(found.includes('row-columns'));
});

test('audit: impossible dimensions are reported', () => {
  const def = base();
  def.table!.M8.s = -5;
  assert.ok(codes(auditPart(def)).includes('row-positive'));
  const def2 = base();
  def2.table!.M8 = { d: 8, P: 1.25, s: 13, d1: 12, d2: 10 };
  assert.ok(codes(auditPart(def2)).includes('row-order'), 'd2 < d1 должно ловиться');
});

test('audit: variant without matching standard produces a warning', () => {
  const def = base();
  def.params!.push({ id: 'std', label: 'Стандарт', type: 'variant' });
  def.variants = [{ id: 'DIN 931' }];
  const f = auditPart(def);
  assert.ok(f.some((x) => x.code === 'variant-standard' && x.level === 'warning'));
});

test('audit: hex size must match ISO 272 for parts tabulated with e', () => {
  const def = base();
  def.table!.M8 = { d: 8, P: 1.25, s: 14, e: 15.5 };
  assert.ok(codes(auditPart(def)).includes('iso272-flats'), 's=14 для M8 не по ISO 272');
  const ok = base();
  ok.table!.M8 = { d: 8, P: 1.25, s: 13, e: 14.38 };
  assert.ok(!codes(auditPart(ok)).includes('iso272-flats'));
});

test('audit: across-corners must exceed flats and never exceed the ideal hexagon', () => {
  const def = base();
  def.table!.M8 = { d: 8, P: 1.25, s: 13, e: 12.5 };
  assert.ok(codes(auditPart(def)).includes('row-corners'));
  const def2 = base();
  def2.table!.M8 = { d: 8, P: 1.25, s: 13, e: 16 };
  assert.ok(codes(auditPart(def2)).includes('row-corners'), 'e > s/cos30 недопустимо');
  const def3 = base();
  def3.table!.M8 = { d: 8, P: 1.25, s: 13, e: 14.2 };
  def3.checked!.ignore = ['s'];
  assert.ok(codes(auditPart(def3)).includes('iso272-flats') === false, 's в ignore пропускает сверку с ISO 272');
});

test('iso272: reference values', () => {
  assert.equal(flatsAcross(6), 10);
  assert.equal(flatsAcross(8), 13);
  assert.equal(flatsAcross(10), 16);
  assert.equal(flatsAcross(5), 8);
  assert.equal(flatsAcross(7.5), undefined);
  assert.ok(acrossCorners(13) > 14.38 - 0.01 && acrossCorners(13) < 15.1);
});

test('audit: material slots must reference declared materials', () => {
  const mats = { plain_steel: { density: 7850 } };
  const def = base();
  def.materials = { body: { label: 'Материал', options: ['plain_steel', 'no_such'], default: 'plain_steel' } };
  def.components = [{ name: 'Тело', material: '$body', node: { op: 'thread', d: 8, P: 1.25, z0: 0, z1: 10 } }];
  const found = codes(auditPart(def, { materials: mats }));
  assert.ok(found.includes('material-missing'), 'неизвестный материал слота должен ловиться');
  const broken = { ...def, materials: { body: { label: 'М', options: ['plain_steel'], default: 'no_such' } } };
  assert.ok(codes(auditPart(broken, { materials: mats })).includes('material-slot'), 'default вне options');
});

test('audit: catalog material densities match the reference table', () => {
  const findings = auditMaterials(MATERIALS as never);
  assert.deepEqual(
    findings.filter((f) => f.level === 'error'),
    [],
  );
  const bad = auditMaterials({ plain_steel: { density: 9500 } });
  assert.ok(
    bad.some((f) => f.code === 'density'),
    'завышенная плотность стали должна ловиться',
  );
  assert.ok(densityOf('plain_steel') === 7850);
  assert.ok(
    auditMaterials({ plain_steel: { density: 7.85 } }).some((f) => f.code === 'density-unit'),
    'старая запись в кг/дм³ в каталоге должна ловиться (LABS-019: каталог в кг/м³)',
  );
  assert.ok(Object.keys(REFERENCE_DENSITY).length >= Object.keys(MATERIALS).length);
});

test('audit: appearance/1 — каталог материалов чист, типовые ошибки ловятся', () => {
  assert.deepEqual(auditAppearance(MATERIALS as never), []);
  const ok = { name: 'Сталь', color: '#8c9095', metalness: 1, roughness: 0.4, density: 7850 };
  assert.deepEqual(auditAppearance({ ok }), [], 'минимальный материал валиден');
  const cases: [string, Record<string, unknown>, string][] = [
    ['опечатка в ключе', { ...ok, rougness: 0.3 }, 'appearance-key'],
    ['цвет без решётки', { ...ok, color: '8c9095' }, 'appearance-color'],
    ['короткий hex', { ...ok, color: '#899' }, 'appearance-color'],
    ['roughness > 1', { ...ok, roughness: 1.4 }, 'appearance-range'],
    ['нет metalness', { ...ok, metalness: undefined }, 'appearance-range'],
    ['cover < 0', { ...ok, cover: -0.1 }, 'appearance-range'],
    [
      'IOR плёнки вне three.js',
      { ...ok, iridescence: 0.5, iridescenceIOR: 3, iridescenceThickness: [300, 400] },
      'appearance-range',
    ],
    ['плёнка min > max', { ...ok, iridescenceThickness: [420, 300] }, 'appearance-range'],
    ['радужность без диапазона плёнки', { ...ok, iridescence: 0.5 }, 'appearance-film'],
    ['micro без поля', { ...ok, micro: { scale: 20, bump: 0.004, rough: 0.1, mottle: 3 } }, 'appearance-micro'],
    [
      'micro.bump как геометрия',
      { ...ok, micro: { scale: 20, bump: 0.2, rough: 0.1, mottle: 3, mottleAmp: 0.05 } },
      'appearance-micro',
    ],
    [
      'опечатка в micro',
      { ...ok, micro: { scale: 20, bump: 0.004, rough: 0.1, mottle: 3, mottleAmp: 0.05, tnt: 0.1 } },
      'appearance-key',
    ],
    ['пустое имя', { ...ok, name: ' ' }, 'appearance-name'],
  ];
  for (const [what, m, code] of cases) {
    const found = auditAppearance({ x: m }).map((f) => f.code);
    assert.ok(found.includes(code), `${what}: ожидалась ${code}, получено ${found.join(', ') || 'ничего'}`);
  }
  assert.ok(
    auditAppearance({ 'Zinc-Blue': ok }).some((f) => f.code === 'appearance-id'),
    'id материала — [a-z0-9_]',
  );
});

test('audit: catalog reports unknown references', () => {
  const def = base();
  def.components = [{ name: 'X', ref: 'nope' }];
  const found = auditCatalog([def], { categories: ['fasteners'] });
  assert.ok(codes(found).includes('ref-missing'));
});

test('audit: internal thread outside subtract.b is an error (old merge format)', () => {
  const old = base();
  old.components = [
    {
      name: 'Гайка',
      node: {
        op: 'merge',
        children: [
          { op: 'prism', n: 6, s: 's', z0: 0, z1: 6, hole: 4.4 },
          { op: 'thread', internal: true, d: 'd', P: 'P', z0: 0, z1: 6 },
        ],
      },
    },
  ];
  assert.ok(codes(auditPart(old, { today: '2030-01-01' })).includes('thread-internal'));
  const ok = base();
  ok.components = [
    {
      name: 'Гайка',
      node: {
        op: 'subtract',
        a: { op: 'prism', n: 6, s: 's', z0: 0, z1: 6 },
        b: [
          {
            op: 'union',
            a: { op: 'thread', internal: true, d: 'd', P: 'P', z0: 0, z1: 6 },
            b: [{ op: 'cylinder', r: 1, z0: 0, z1: 1 }],
          },
        ],
      },
    },
  ];
  assert.ok(!codes(auditPart(ok, { today: '2030-01-01' })).includes('thread-internal'));
});

test('density: kg/m³ (LABS-019) — legacy kg/dm³ is read, mass in grams is exact', () => {
  // 7850 кг/м³ ↔ 7,85 кг/дм³ — критерий успеха LABS-019
  assert.equal(densityKgM3(7.85), 7850);
  assert.equal(densityKgM3(7850), 7850);
  assert.equal(densityKgM3(22.59), 22590, 'осмий — самый плотный элемент, ещё кг/дм³');
  assert.equal(densityKgM3(1140), 1140);
  // 1 см³ = 1000 мм³ стали весит 7,85 г
  assert.ok(Math.abs(massG(1000, 7850) - 7.85) < 1e-12);
  for (const [k, v] of Object.entries(REFERENCE_DENSITY)) {
    assert.ok(v >= 500 && v <= 25000, `${k}: ${v} — не похоже на кг/м³`);
  }
});
