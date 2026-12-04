import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildPart, resolveParams } from '../src/core/build';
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

test('resolveParams: resolves defaults and table row for iso4014', () => {
  const def = map.get('iso4014');
  assert.ok(def, 'iso4014 must exist in catalog');
  const res = resolveParams(def, {});
  assert.ok(res.scope.d !== undefined);
  assert.ok(res.states.length > 0);
});

test('buildPart: builds iso7089 washer with valid mass, volume and BOM', () => {
  const def = map.get('iso7089');
  assert.ok(def, 'iso7089 must exist in catalog');
  const built = buildPart(def, {}, reg);
  assert.ok(built.meshes.length > 0);
  assert.ok(built.volume > 0);
  assert.ok(built.mass > 0);
  assert.ok(built.triangles > 0);
  assert.equal(built.bom.qty, 1);
  for (const m of built.meshes) m.geometry.dispose();
});

// Независимая проверка (trimesh/FCL, scripts/independent) нашла врезание шариков в сепаратор
// упорных подшипников: радиус гнезда pr был 0.47·Dw < Dw/2. Гнездо должно быть шире шарика,
// а перемычка между соседними гнёздами на делительной окружности — оставаться положительной.
test('iso104_511xx: cage pockets clear the balls and keep positive webs (every row)', () => {
  const def = map.get('iso104_511xx');
  assert.ok(def?.table, 'iso104_511xx must have a table');
  for (const size of Object.keys(def.table)) {
    const { scope } = resolveParams(def, { size });
    const [pr, Dw, rm, Z] = ['pr', 'Dw', 'rm', 'Z'].map((k) => Number(scope[k]));
    const gap = pr - Dw / 2;
    const web = 2 * rm * Math.sin(Math.PI / Z) - 2 * pr;
    assert.ok(gap >= 0.01 * Dw, `${size}: pocket radius ${pr} ≤ ball radius ${Dw / 2}`);
    assert.ok(web > 0.5, `${size}: cage web ${web.toFixed(3)} mm`);
  }
});
