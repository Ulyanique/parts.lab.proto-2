import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { exportBomCSV, exportOBJ, exportSTL, fileBase } from '../src/core/export';
import type { BuiltPart } from '../src/core/types';

function makeMockPart(indexed: boolean): BuiltPart {
  const geom = new THREE.BufferGeometry();
  const pos = new Float32Array([
    0, 0, 0,
    1, 0, 0,
    0, 1, 0,
  ]);
  geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  if (indexed) {
    geom.setIndex([0, 1, 2]);
  }
  return {
    def: { id: 'test_part', category: 'test', name: 'Test', standards: [{ code: 'ISO 1' }], components: [] },
    meshes: [{ name: 'Body', path: 'Body', material: 'steel', geometry: geom, matrix: new THREE.Matrix4(), volume: 1 }],
    bom: { name: 'Тестовая деталь', designation: 'TD-1', standard: 'ISO 1', qty: 2, material: 'steel', mass: 12.34 },
    mass: 12.34,
    volume: 1,
    designation: 'Болт M8×20',
    scope: {},
    dims: [],
    triangles: 1,
  };
}

test('export: fileBase transliterates cyrillic designation', () => {
  const part = makeMockPart(true);
  assert.equal(fileBase(part), 'bolt_m8x20');
  part.meshes[0].geometry.dispose();
});

test('export: STL and OBJ handle both indexed and non-indexed geometries', async () => {
  for (const indexed of [true, false]) {
    const part = makeMockPart(indexed);
    const stl = exportSTL(part);
    assert.equal(stl.size, 84 + 50);
    const { obj, mtl } = exportOBJ(part, 'test.mtl');
    const objText = await obj.text();
    const mtlText = await mtl.text();
    assert.match(objText, /f 1\/\/1 2\/\/2 3\/\/3/);
    assert.match(mtlText, /newmtl steel/);
    part.meshes[0].geometry.dispose();
  }
});

test('export: exportBomCSV produces UTF-8 BOM and semicolon-separated rows', async () => {
  const part = makeMockPart(true);
  const csv = exportBomCSV(part);
  const text = await csv.text();
  assert.ok(text.includes('Уровень;Наименование;Обозначение;Стандарт;Материал;Кол-во;Масса (г)'));
  assert.ok(text.includes('0;Тестовая деталь;TD-1;ISO 1;'));
  part.meshes[0].geometry.dispose();
});
