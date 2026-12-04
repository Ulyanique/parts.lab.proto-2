import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { buildPart, buildPartCached, resolveParams } from '../src/core/build';
import { findOverlaps } from '../src/core/interference';
import { createGeometryCache } from '../src/core/geocache';
import { auditGeometry, countShells, isClosedSolid } from '../src/core/topology';
import { coverageInputs } from '../src/core/coverage';
import type { PartDef, Registry } from '../src/core/types';
import { initBooleanKernel, intersectionVolume } from '../src/core/boolean';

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

test('catalog-wide integrity: every coverage input builds closed single-shell bodies that do not overlap (LABS EN-23)', () => {
  // Один проход по coverageInputs (строки × каждое исполнение: 2Z/2RS, классы, варианты стандарта, пластины
  // соединения — 340 сборок) и три проверки на каждое тело:
  //  1) замкнуто (или занесено в KNOWN_OPEN) — до 2026-12-04 «Пластины» joint_bolt (plates=yes) были незамкнуты,
  //     а тест замкнутости строил только исполнения по умолчанию;
  //  2) одна оболочка (или столько, сколько объявлено «(N шт.)») — сепаратор 608/609 был семью кусками;
  //  3) не делит объём с другим телом сборки сверх 0,05 % меньшего (порог proto-3; худшее касание по хорде
  //     в каталоге — 0,022 %, NU210) — резьба болта и гайки joint_bolt перекрывались на 4,3…4,8 %.
  // Кеш геометрии — тот же путь, что в приложении (buildPartCached); без него сборки втрое дольше.
  const geo = createGeometryCache(4096, 50_000_000);
  const bad: string[] = [];
  let builds = 0;
  for (const def of parts) {
    for (const input of coverageInputs(def)) {
      builds++;
      const tag = `${def.id} ${JSON.stringify(input)}`;
      const built = buildPartCached(def, input, reg, {}, geo);
      for (const m of built.meshes) {
        const t = auditGeometry(m.geometry, { weld: 1e-5 });
        if (!isClosedSolid(t) && !KNOWN_OPEN.some((k) => k.id === def.id && m.name.startsWith(k.component)))
          bad.push(`${tag} ${m.name}: не замкнуто ${JSON.stringify(t)}`);
        const want = Number(/\((\d+) шт\.\)/.exec(m.name)?.[1] ?? 1);
        const pos = m.geometry.getAttribute('position').array as ArrayLike<number>;
        const got = countShells(pos, m.geometry.index ? (m.geometry.index.array as ArrayLike<number>) : null);
        if (got !== want) bad.push(`${tag} ${m.name}: оболочек ${got}, ожидалось ${want}`);
      }
      for (const o of findOverlaps(built)) bad.push(`${tag} ${o.a} × ${o.b}: общий объём ${o.volume.toFixed(3)} мм³ (${(o.frac * 100).toFixed(3)} %)`);
    }
  }
  assert.deepEqual(bad, []);
  assert.ok(builds >= 300, `покрытие сократилось: ${builds} сборок`);
});

test('interference: overlap is found, touching and apart are not (controls)', () => {
  const box = (x: number) => {
    const g = new THREE.BoxGeometry(1, 1, 1);
    g.deleteAttribute('normal');
    g.deleteAttribute('uv');
    const out = mergeVertices(g);
    out.translate(x, 0, 0);
    return out;
  };
  assert.ok(Math.abs(intersectionVolume(box(0), box(0.75)) - 0.25) < 1e-9);
  assert.equal(intersectionVolume(box(0), box(1)), 0); // касание гранью
  assert.equal(intersectionVolume(box(0), box(3)), 0);
});

test('joint_bolt: designation names the bolt that is actually built, for every size and package thickness', () => {
  // До 2026-12-04 обозначение «болт M10×40» стояло при болте M10×45 в BOM: длина вне ряда ISO 4014
  // молча поджималась к lmin. Теперь короткие болты — ISO 4017, и T ограничено длиной ряда.
  const def = parts.find((p) => p.id === 'joint_bolt')!;
  for (const size of Object.keys(def.table!)) {
    const st = resolveParams(def, { size }).states.find((s) => s.def.id === 'T')!;
    for (const T of [st.min!, 20, st.max!]) {
      const built = buildPart(def, { size, T }, reg);
      const bolt = built.bom.children!.find((c) => c.name === 'Болт')!;
      const m = /болт (M\d+×\d+) (ISO 401[47])/.exec(built.designation);
      assert.ok(m, built.designation);
      assert.ok(bolt.designation!.startsWith(`Болт ${m[1]} ${m[2]}`), `${size} T=${T}: «${built.designation}», в BOM «${bolt.designation}»`);
      for (const mm of built.meshes) mm.geometry.dispose();
    }
  }
});

test('coverage: inputs reach every select/variant value and the first/last table rows', () => {
  const inputs = coverageInputs(parts.find((p) => p.id === 'iso15_6xxx')!);
  const closures = new Set(inputs.map((i) => i.closure ?? 'default'));
  for (const c of ['ZZ', '2RS']) assert.ok(closures.has(c), `исполнение ${c} не строится`);
  const rows = Object.keys(parts.find((p) => p.id === 'iso15_6xxx')!.table!);
  const sizes = new Set(inputs.map((i) => i.size));
  assert.ok(sizes.has(rows[0]) && sizes.has(rows[rows.length - 1]));
  const bolt = coverageInputs(parts.find((p) => p.id === 'iso4014')!);
  for (const std of ['ISO 4014', 'DIN 931', 'ГОСТ 7798-70']) assert.ok(bolt.some((i) => (i.std ?? 'ISO 4014') === std), `вариант ${std} не строится`);
});

test('topology: countShells separates disjoint solids and welds split seams', () => {
  const tet = (o: number) => [o, 0, 0, o + 1, 0, 0, o, 1, 0, o, 0, 1];
  const ix = [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3];
  assert.equal(countShells(tet(0), ix), 1);
  assert.equal(countShells([...tet(0), ...tet(5)], [...ix, ...ix.map((i) => i + 4)]), 2);
  // те же координаты в разных вершинах (шов нормалей) — одна оболочка
  assert.equal(countShells([...tet(0), ...tet(0)], [0, 2, 1, 0, 1, 3, 4, 7, 6, 5, 6, 7]), 1);
});
