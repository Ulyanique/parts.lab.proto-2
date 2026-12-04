import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildPart } from '../src/core/build';
import { auditGeometry, isClosedSolid } from '../src/core/topology';
import type { PartDef, Registry } from '../src/core/types';

const dir = path.resolve('src/catalog/parts');
const parts: PartDef[] = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
const mats = JSON.parse(fs.readFileSync('src/catalog/materials.json', 'utf8'));
const map = new Map(parts.map((p) => [p.id, p]));
const reg: Registry = {
  part: (id) => map.get(id),
  density: (m) => mats[m]?.density ?? 7.85,
  materialName: (m) => mats[m]?.name ?? m,
};



// Известные незамкнутости, которые требуют отдельного эпика «твёрдое тело резьбы/CSG».
// Категория 'known-open': компонент с указанным префиксом имени допускает open>0.
// Причина documented в каждом пункте.
const KNOWN_OPEN: { id: string; component: string; why: string }[] = [
  // Наружная резьба с фаской: шейка перехода между зоной фаски и основной резьбой
  // (cone-clip seam). Заглушки торцов уже замкнуты; остаток — 22 ребра на стыке.
  { id: 'din6921', component: 'Резьба', why: 'chamfer cone-clip seam' },
  { id: 'din975', component: 'Шпилька', why: 'chamfer cone-clip seam' },
  { id: 'iso4014', component: 'Резьба', why: 'chamfer cone-clip seam' },
  { id: 'iso4017', component: 'Резьба', why: 'chamfer cone-clip seam' },
  { id: 'iso4762', component: 'Резьба', why: 'chamfer cone-clip seam' },
  { id: 'iso7380', component: 'Резьба', why: 'chamfer cone-clip seam' },
  { id: 'iso10642', component: 'Резьба', why: 'chamfer cone-clip seam' },
  { id: 'joint_bolt', component: 'Резьба', why: 'chamfer cone-clip seam' },
  // Внутренняя резьба гаек: сквозное отверстие, резьба обрывается на окружности
  // отвора — требует сращивания с телом отвора (solid thread).
  { id: 'din1587', component: 'Резьба', why: 'internal thread through-hole terminus' },
  { id: 'iso4032', component: 'Гайка', why: 'internal thread through-hole terminus' },
  { id: 'iso4035', component: 'Гайка', why: 'internal thread through-hole terminus' },
  { id: 'iso7040', component: 'Корпус', why: 'internal thread through-hole terminus' },
  { id: 'joint_bolt', component: 'Гайка', why: 'internal thread through-hole terminus' },
  // Головки винтов/шпилек: CSG (подстановка/вычитание) даёт open/nonman на стыках.
  { id: 'iso10642', component: 'Головка', why: 'CSG head seam' },
  { id: 'iso4762', component: 'Головка', why: 'CSG head seam' },
  { id: 'iso7380', component: 'Головка', why: 'CSG head seam' },
  // Сепараторы подшипников: сложная звёздная топология с сквозными отверстиями.
  { id: 'iso104_511xx', component: 'Сепаратор', why: 'separator star topology' },
  { id: 'iso15_6xxx', component: 'Сепаратор', why: 'separator star topology' },
  { id: 'iso15_nu', component: 'Сепаратор', why: 'separator star topology' },
];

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
      // общий аудит экосистемы (parts.lab.topology-fixtures/v1); сварка 1e-3 мм — вершины,
      // разрезанные по нормалям, считаются одной
      const t = auditGeometry(m.geometry, { weld: 1e-3 });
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
