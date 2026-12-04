import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { buildPart, buildPartCached } from '../src/core/build';
import { createGeometryCache, nodeIdentifiers, nodeKey } from '../src/core/geocache';
import type { PartDef, Registry } from '../src/core/types';
import { initBooleanKernel } from '../src/core/boolean';

// булево ядро manifold-3d (WASM) — до первой сборки детали
await initBooleanKernel();

const dir = path.resolve('src/catalog/parts');
const parts: PartDef[] = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
const map = new Map(parts.map((p) => [p.id, p]));
const mats = JSON.parse(fs.readFileSync('src/catalog/materials.json', 'utf8'));
const reg: Registry = {
  part: (id) => map.get(id),
  density: (m) => mats[m]?.density ?? 7850,
  materialName: (m) => mats[m]?.name ?? m,
};

test('geocache: identifiers are collected from nested string fields', () => {
  const ids = nodeIdentifiers({ op: 'prism', s: 's', z1: 'm+0.5*k', children: [{ r: 'dw/2' }], n: 6 });
  for (const id of ['prism', 's', 'm', 'k', 'dw']) assert.ok(ids.has(id), id);
});

test('geocache: key depends only on referenced scope values', () => {
  const node = { op: 'cylinder', d: 'd', z0: 0, z1: 'l' };
  const a = nodeKey(node, { d: 8, l: 40, cls: '8.8', mat_body: 'zinc_blue' }, 72);
  const b = nodeKey(node, { d: 8, l: 40, cls: '10.9', mat_body: 'stainless_a2' }, 72);
  const c = nodeKey(node, { d: 8, l: 45, cls: '8.8', mat_body: 'zinc_blue' }, 72);
  const n = nodeKey(node, { d: 8, l: 40 }, 36);
  assert.equal(a, b, 'класс и материал не влияют на форму');
  assert.notEqual(a, c, 'длина влияет');
  assert.notEqual(a, n, 'сегментация влияет');
  assert.equal(nodeKey(node, { d: Number.NaN, l: 40 }, 72), null);
  // узел, зависящий от материала, получает материал в ключ
  const matNode = { op: 'cylinder', d: "if(mat_body=='rubber_nbr',d+1,d)", z0: 0, z1: 1 };
  assert.notEqual(
    nodeKey(matNode, { d: 8, mat_body: 'a' }, 72),
    nodeKey(matNode, { d: 8, mat_body: 'rubber_nbr' }, 72),
  );
});

test('geocache: material / class / tolerance changes reuse geometry, mass follows density', () => {
  const cache = createGeometryCache();
  const def = map.get('iso4014')!;
  const t0 = performance.now();
  const a = buildPartCached(def, { l: 40 }, reg, {}, cache);
  const cold = performance.now() - t0;
  const misses = cache.stats.misses;
  const t1 = performance.now();
  const b = buildPartCached(def, { l: 40, cls: '10.9', tol: '8g' }, reg, { body: 'stainless_a2' }, cache);
  const warm = performance.now() - t1;
  assert.equal(cache.stats.misses, misses, 'ни одного нового построения узла');
  assert.ok(warm < cold, `тёплая сборка быстрее (${warm.toFixed(1)} < ${cold.toFixed(1)} мс)`);
  assert.equal(a.meshes[0].geometry, b.meshes[0].geometry);
  assert.match(b.designation, /– A2-70$/);
  // масса пересчитана по новой плотности, объём тот же
  assert.ok(Math.abs(a.volume - b.volume) < 1e-9);
  const ratio = b.mass / a.mass;
  assert.ok(Math.abs(ratio - mats.stainless_a2.density / mats.zinc_blue.density) < 1e-9);
  // и совпадает со сборкой без кэша
  const ref = buildPart(def, { l: 40, cls: '10.9', tol: '8g' }, reg, { body: 'stainless_a2' });
  assert.ok(Math.abs(ref.mass - b.mass) < 1e-9);
  assert.equal(ref.designation, b.designation);
});

test('geocache: shape-changing parameters rebuild only the affected nodes', () => {
  const cache = createGeometryCache();
  const def = map.get('iso4014')!;
  buildPartCached(def, { l: 40 }, reg, {}, cache);
  const before = cache.stats.misses;
  buildPartCached(def, { l: 60 }, reg, {}, cache);
  const rebuilt = cache.stats.misses - before;
  assert.ok(rebuilt >= 1, 'длина меняет стержень/резьбу');
  assert.ok(rebuilt < def.components.length, `головка переиспользована (${rebuilt} из ${def.components.length})`);
});

test('geocache: LRU respects entry and vertex limits', () => {
  const g = (n: number) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    return geo;
  };
  const byCount = createGeometryCache(2, 1e9);
  byCount.set('a', g(1));
  byCount.set('b', g(1));
  byCount.get('a'); // a — самый свежий
  byCount.set('c', g(1));
  assert.equal(byCount.size, 2);
  assert.ok(byCount.get('a') && byCount.get('c') && !byCount.get('b'));
  const byVerts = createGeometryCache(100, 10);
  byVerts.set('x', g(6));
  byVerts.set('y', g(6));
  assert.equal(byVerts.size, 1, 'вытеснение по суммарному числу вершин');
  assert.ok(byVerts.get('y'));
});
