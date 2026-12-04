import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { buildPart } from '../src/core/build';
import { acrossCorners } from '../src/utils/iso272';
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
const part = (id: string): PartDef => {
  const p = map.get(id);
  assert.ok(p, `нет детали ${id}`);
  return p!;
};

function size(def: PartDef, input: Record<string, string | number> = {}) {
  const built = buildPart(def, input, reg);
  const box = new THREE.Box3();
  const tmp = new THREE.Box3();
  for (const m of built.meshes) {
    m.geometry.computeBoundingBox();
    tmp.copy(m.geometry.boundingBox!).applyMatrix4(m.matrix);
    box.union(tmp);
  }
  const s = box.getSize(new THREE.Vector3());
  for (const m of built.meshes) m.geometry.dispose();
  return s;
}

const near = (a: number, b: number, tol: number, msg: string) =>
  assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a.toFixed(3)} ≠ ${b} (допуск ${tol})`);

const rows = (def: PartDef) => Object.keys(def.table ?? {});

test('dimensions: flat washers have bbox d2 × d2 × h for every size', () => {
  for (const id of ['iso7089', 'iso7093']) {
    const def = part(id);
    for (const key of rows(def)) {
      const row = def.table![key];
      const s = size(def, { size: key });
      near(s.x, row.d2, 0.02, `${id} ${key}: наружный диаметр`);
      near(s.y, row.d2, 0.02, `${id} ${key}: наружный диаметр`);
      near(s.z, row.h, 0.01, `${id} ${key}: толщина`);
    }
  }
});

test('dimensions: spring washer (din127b) has bbox d2 × d2 × hf', () => {
  const def = part('din127b');
  for (const key of rows(def)) {
    const row = def.table![key];
    const s = size(def, { size: key });
    near(s.x, row.d2, row.d2 * 0.03, `din127b ${key}: наружный диаметр`);
    near(s.z, row.hf, 0.02, `din127b ${key}: свободная высота`);
  }
});

test('dimensions: hex nuts have bbox s × e × m for every size', () => {
  for (const id of ['iso4032', 'iso4035']) {
    const def = part(id);
    for (const key of rows(def)) {
      const row = def.table![key];
      const s = size(def, { size: key });
      near(s.x, row.s, 0.02, `${id} ${key}: размер под ключ`);
      near(s.y, acrossCorners(row.s), 0.03 * row.s, `${id} ${key}: ширина по углам`);
      near(s.z, row.m, 0.01, `${id} ${key}: высота`);
    }
  }
});

test('dimensions: nyloc nut (iso7040) has full height h', () => {
  const def = part('iso7040');
  for (const key of rows(def)) {
    const row = def.table![key];
    const s = size(def, { size: key });
    near(s.z, row.h, 0.02, `iso7040 ${key}: высота с вставкой`);
    near(s.x, row.s, 0.02, `iso7040 ${key}: размер под ключ`);
  }
});

test('dimensions: parallel pins have bbox d × d × l', () => {
  const def = part('iso2338');
  for (const key of rows(def)) {
    const row = def.table![key];
    const s = size(def, { size: key, l: row.lmin });
    near(s.x, row.d, 0.01, `iso2338 ${key}: диаметр`);
    near(s.z, row.lmin, 0.01, `iso2338 ${key}: длина`);
  }
});

test('dimensions: parallel keys have bbox l × b × h', () => {
  const def = part('din6885');
  for (const key of rows(def)) {
    const row = def.table![key];
    const s = size(def, { size: key, l: row.lmin });
    near(s.x, row.lmin, 0.05, `din6885 ${key}: длина`);
    near(s.y, row.b, 0.02, `din6885 ${key}: ширина`);
    near(s.z, row.h, 0.02, `din6885 ${key}: высота`);
  }
});

test('dimensions: threaded rod (din975) has bbox d × d × L', () => {
  const def = part('din975');
  const keyParam = def.params!.find((p) => p.key)!;
  for (const key of rows(def)) {
    const row = def.table![key];
    const s = size(def, { [keyParam.id]: key, L: 120 });
    near(s.x, row.d, 0.01, `din975 ${key}: диаметр`);
    near(s.z, 120, 0.01, `din975 ${key}: длина`);
  }
});

test('dimensions: bolts protrude l under the head plus head height k', () => {
  for (const id of ['iso4014', 'iso4017']) {
    const def = part(id);
    for (const key of rows(def)) {
      const row = def.table![key];
      // ряд длин ограничен сверху: берём наибольшее значение ряда внутри диапазона строки
      const series = def.params!.find((p) => p.series)?.series ?? [];
      const l = Math.max(...series.filter((v) => v >= row.lmin && v <= row.lmax));
      const s = size(def, { size: key, l });
      near(s.z, l + row.k, 0.05, `${id} ${key}: полная длина`);
      near(s.x, row.s, 0.02, `${id} ${key}: размер под ключ`);
    }
  }
});

test('dimensions: bolts are built at the shortest standard length too (ISO 4014 keeps a plain shank)', () => {
  for (const id of ['iso4014', 'iso4017']) {
    const def = part(id);
    const series = def.params!.find((p) => p.series)?.series ?? [];
    for (const key of rows(def)) {
      const row = def.table![key];
      const l = Math.min(...series.filter((v) => v >= row.lmin && v <= row.lmax));
      assert.equal(l, row.lmin, `${id} ${key}: lmin должен входить в ряд длин`);
      const built = buildPart(def, { size: key, l }, reg);
      const names = built.meshes.map((m) => m.name);
      if (id === 'iso4014') assert.ok(names.includes('Стержень'), `${id} ${key}×${l}: нет гладкого стержня`);
      const s = size(def, { size: key, l });
      near(s.z, l + row.k, 0.05, `${id} ${key}×${l}: полная длина`);
    }
  }
});

test('dimensions: ISO 4014/4017 length ranges follow the standards, not a 4d…10d rule', () => {
  // ISO 4014:2011 и ISO 4017:2014, таблица 1 (сверено с несколькими независимыми выписками)
  const expect: Record<string, Record<string, [number, number]>> = {
    iso4014: { M3: [20, 30], M8: [40, 80], M10: [45, 100], M12: [50, 120], M16: [65, 160], M20: [80, 200], M24: [90, 240] },
    iso4017: { M3: [6, 30], M8: [16, 80], M10: [20, 100], M12: [25, 120], M16: [30, 200], M20: [40, 200], M24: [50, 200] },
  };
  for (const [id, rowsById] of Object.entries(expect)) {
    const def = part(id);
    for (const [key, [lmin, lmax]] of Object.entries(rowsById)) {
      assert.equal(def.table![key].lmin, lmin, `${id} ${key}: lmin`);
      assert.equal(def.table![key].lmax, lmax, `${id} ${key}: lmax`);
    }
  }
});

test('dimensions: ball bearing has bbox D × D × B', () => {
  const def = part('iso15_6xxx');
  for (const key of ['608', '6205', '6308']) {
    const row = def.table![key];
    const s = size(def, { size: key });
    near(s.x, row.D, 0.05, `iso15 ${key}: наружный диаметр`);
    near(s.z, row.B, 0.05, `iso15 ${key}: ширина`);
  }
});

test('dimensions: thrust bearing has bbox D × D × T', () => {
  const def = part('iso104_511xx');
  for (const key of ['51100', '51105']) {
    const row = def.table![key];
    const s = size(def, { size: key });
    near(s.x, row.D, 0.05, `iso104 ${key}: наружный диаметр`);
    near(s.z, row.T, 0.05, `iso104 ${key}: высота`);
  }
});

test('dimensions: balls and o-rings match the table value', () => {
  const ball = size(part('iso3290'), { Dw: 7.938 });
  near(ball.x, 7.938, 0.01, 'iso3290: диаметр шарика');
  const ring = size(part('iso3601'), { size: '20', cs: 2.62 });
  near(ring.z, 2.62, 0.01, 'iso3601: сечение');
  near(ring.x, 20 + 2 * 2.62, 0.02, 'iso3601: наружный диаметр d1 + 2·d2');
  const big = size(part('iso3601'), { size: '100', cs: 5 });
  near(big.x, 100 + 2 * 5, 0.05, 'iso3601: размер из ряда при смене d1');
});
