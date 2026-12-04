import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildPart } from '../src/core/build';
import { exportSTEP } from '../src/core/step';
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

test('step: export produces a valid ISO-10303-21 file structure', () => {
  const def = map.get('iso4014')!;
  const part = buildPart(def, {}, reg);
  const text = exportSTEP(part);

  assert.match(text, /^ISO-10303-21;/);
  assert.match(text, /END-ISO-10303-21;$/);
  assert.match(text, /HEADER;/);
  assert.match(text, /DATA;/);
  assert.match(text, /ENDSEC;/);
  assert.match(text, /FILE_SCHEMA/);
  assert.match(text, /MANIFOLD_SOLID_BREP/);
  assert.match(text, /CLOSED_SHELL/);
  assert.match(text, /ADVANCED_FACE/);
  assert.match(text, /FACE_OUTER_BOUND/);
  assert.match(text, /POLY_LOOP/);
  assert.match(text, /PLANE/);
  assert.match(text, /VERTEX_POINT/);
  assert.match(text, /CARTESIAN_POINT/);
  // единицы — мм
  assert.match(text, /MILLI\.,.METRE\./);
});

test('step: every non-degenerate triangle becomes a face', () => {
  const def = map.get('iso4032')!;
  const part = buildPart(def, {}, reg);
  const text = exportSTEP(part);
  // часть треугольников может быть вырожденной (нулевая площадь) — экспорт
  // их пропускает; считаем только невырожденные.
  let nonDegen = 0;
  for (const m of part.meshes) {
    const idx = m.geometry.index!.array;
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i], b = idx[i + 1], c = idx[i + 2];
      if (a !== b && b !== c && a !== c) nonDegen++;
    }
  }
  const faces = (text.match(/ADVANCED_FACE/g) ?? []).length;
  assert.equal(faces, nonDegen, 'number of ADVANCED_FACE == non-degenerate triangle count');
});

test('step: all catalog parts export without throwing', () => {
  for (const def of parts) {
    const part = buildPart(def, {}, reg);
    const text = exportSTEP(part);
    assert.match(text, /ISO-10303-21;/, `${def.id}: valid header`);
    assert.match(text, /END-ISO-10303-21;/, `${def.id}: valid footer`);
    assert.match(text, /MANIFOLD_SOLID_BREP/, `${def.id}: has solid brep`);
  }
});

test('step: coordinates are present and finite', () => {
  const def = map.get('iso2338')!;
  const part = buildPart(def, {}, reg);
  const text = exportSTEP(part);
  const points = text.match(/CARTESIAN_POINT\('',\(([^)]+)\)\)/g) ?? [];
  assert.ok(points.length > 0, 'cartesian points present');
  for (const p of points) {
    const nums = p.match(/-?\d+\.\d+/g) ?? [];
    assert.ok(nums.length >= 3, 'point has 3 coordinates');
    for (const num of nums) {
      const v = parseFloat(num);
      assert.ok(Number.isFinite(v), `finite coordinate: ${num}`);
    }
  }
});
