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
  density: (m) => mats[m]?.density ?? 7.85,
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
