import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildPart } from '../src/core/build';
import { auditGeometry, countShells, isClosedSolid } from '../src/core/topology';
import type { PartDef, Registry } from '../src/core/types';
import { initBooleanKernel } from '../src/core/boolean';

// булево ядро manifold-3d (WASM) — до первой сборки детали
await initBooleanKernel();

const dir = path.resolve('src/catalog/parts');
const parts: PartDef[] = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
const mats = JSON.parse(fs.readFileSync('src/catalog/materials.json', 'utf8'));
const map = new Map(parts.map((p) => [p.id, p]));
const reg: Registry = {
  part: (id) => map.get(id),
  density: (m) => mats[m]?.density ?? 7850,
  materialName: (m) => mats[m]?.name ?? m,
};



// Известные незамкнутости: компонент с указанным префиксом имени допускает open/nonman/degen > 0,
// причина обязательна. С 2026-12-04 список пуст: булево ядро manifold-3d и замкнутая резьба
// (стержень + булева обрезка) дают замкнутые тела во всём каталоге. Новая запись — только с причиной
// и планом устранения; устаревшая запись роняет тест ниже.
const KNOWN_OPEN: { id: string; component: string; why: string }[] = [];

test('catalog: all parts build with positive volume and mass', () => {
  const openSeen = new Set<string>();
  const hasThreadNode = (node: unknown): boolean => {
    if (!node || typeof node !== 'object') return false;
    if (Array.isArray(node)) return node.some(hasThreadNode);
    const o = node as Record<string, unknown>;
    if (o.op === 'thread') return true;
    return Object.values(o).some(hasThreadNode);
  };

  for (const def of parts) {
    assert.ok(def.standards.length > 0 && def.standards.every((s) => Boolean(s.code)), `${def.id}: must have standards`);
    const firstRow = def.table ? Object.values(def.table)[0] : undefined;
    if (firstRow && 'P' in firstRow) {
      // сборка может получать резьбу из деталей, на которые ссылается (ref)
      assert.ok(
        def.components.some((c) => Boolean(c.ref) || hasThreadNode(c.node)),
        `${def.id}: threaded part (has P in table) must contain a thread node`,
      );
    }
    const built = buildPart(def, {}, reg);
    assert.ok(built.meshes.length > 0, `${def.id}: must produce meshes`);
    assert.ok(built.volume > 0, `${def.id}: volume must be > 0`);
    assert.ok(built.mass > 0, `${def.id}: mass must be > 0`);
    for (const m of built.meshes) {
      // общий аудит экосистемы (parts.lab.topology-fixtures/v1); сварка 1e-5 мм (10 нм) — вершины,
      // разрезанные по нормалям острых кромок, считаются одной
      const t = auditGeometry(m.geometry, { weld: 1e-5 });
      assert.equal(t.invalid, 0, `${def.id}/${m.name}: некорректные индексы/координаты`);
      if (isClosedSolid(t)) continue;
      const known = KNOWN_OPEN.find((k) => k.id === def.id && m.name.startsWith(k.component));
      assert.ok(
        known,
        `${def.id}/${m.name}: тело не замкнуто (open=${t.openEdges}, nonman=${t.nonManifoldEdges}, ` +
          `winding=${t.inconsistentWindingEdges}, degen=${t.degenerate}) и не занесено в KNOWN_OPEN`,
      );
      openSeen.add(`${known.id}/${known.component}`);
    }
    for (const m of built.meshes) m.geometry.dispose();
  }
  // запись KNOWN_OPEN без реально незамкнутого тела устарела — убрать её из списка
  for (const k of KNOWN_OPEN) {
    assert.ok(openSeen.has(`${k.id}/${k.component}`), `KNOWN_OPEN устарел: ${k.id}/${k.component} уже замкнут — удалите запись`);
  }
});

test('catalog: no standalone part duplicates a variant of another part (AGENTS.md §6 п.4)', () => {
  // Пример ошибки: отдельная деталь «DIN 934» при уже существующем варианте «DIN 934» у ISO 4032 —
  // две копии одной таблицы неизбежно расходятся.
  const variantOwner = new Map<string, string>();
  for (const p of parts) for (const v of p.variants ?? []) if (v.id !== p.standards[0]?.code) variantOwner.set(v.id, p.id);
  for (const p of parts) {
    const main = p.standards.find((s) => s.rel === 'осн.')?.code ?? p.standards[0]?.code;
    const owner = main ? variantOwner.get(main) : undefined;
    assert.ok(!owner || owner === p.id, `${p.id}: основной стандарт «${main}» уже есть как вариант детали ${owner}`);
  }
});

test('catalog: every body is one connected shell (or as many as «(N шт.)» declares)', () => {
  // Замкнутость не исключает распада: до 2026-12-04 сепаратор 608/609 (Dw 4,763 вместо 3,969)
  // был семью замкнутыми кусками — нашла независимая проверка scripts/independent (trimesh).
  const bad: string[] = [];
  for (const def of parts) {
    const key = def.params?.find((p) => p.key);
    const rows = def.table ? Object.keys(def.table) : [];
    const inputs = key && rows.length > 1 ? [{}, { [key.id]: rows[0] }, { [key.id]: rows[rows.length - 1] }] : [{}];
    for (const input of inputs) {
      for (const m of buildPart(def, input, reg).meshes) {
        const want = Number(/\((\d+) шт\.\)/.exec(m.name)?.[1] ?? 1);
        const pos = m.geometry.getAttribute('position').array as ArrayLike<number>;
        const got = countShells(pos, m.geometry.index ? (m.geometry.index.array as ArrayLike<number>) : null);
        if (got !== want) bad.push(`${def.id} ${JSON.stringify(input)} ${m.name}: оболочек ${got}, ожидалось ${want}`);
      }
    }
  }
  assert.deepEqual(bad, []);
});

test('topology: countShells separates disjoint solids and welds split seams', () => {
  const tet = (o: number) => [o, 0, 0, o + 1, 0, 0, o, 1, 0, o, 0, 1];
  const ix = [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3];
  assert.equal(countShells(tet(0), ix), 1);
  assert.equal(countShells([...tet(0), ...tet(5)], [...ix, ...ix.map((i) => i + 4)]), 2);
  // те же координаты в разных вершинах (шов нормалей) — одна оболочка
  assert.equal(countShells([...tet(0), ...tet(0)], [0, 2, 1, 0, 1, 3, 4, 7, 6, 5, 6, 7]), 1);
});

test('catalog: smallest and largest table rows also build closed solids', () => {
  // крайние размеры — самые хрупкие для резьбы и булевых операций (мелкий шаг, длинная шпилька)
  for (const def of parts) {
    const key = def.params?.find((p) => p.key);
    const rows = def.table ? Object.keys(def.table) : [];
    if (!key || rows.length < 2) continue;
    for (const row of [rows[0], rows[rows.length - 1]]) {
      const built = buildPart(def, { [key.id]: row }, reg);
      for (const m of built.meshes) {
        const t = auditGeometry(m.geometry, { weld: 1e-5 });
        assert.ok(isClosedSolid(t), `${def.id} ${row}/${m.name}: ${JSON.stringify(t)}`);
        assert.ok(m.volume > 0, `${def.id} ${row}/${m.name}: объём > 0`);
      }
    }
  }
});
