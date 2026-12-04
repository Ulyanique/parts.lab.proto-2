import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildPart, resolveParams } from '../src/core/build';
import { decodeState, encodeState } from '../src/utils/url';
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

/** Резьбовой крепёж, для которого ISO 898-1/-2 задаёт классы прочности. */
const FASTENERS = [
  'iso4014',
  'iso4017',
  'iso4762',
  'iso7380',
  'iso10642',
  'din975',
  'din6921',
  'iso4032',
  'iso4035',
  'iso7040',
];
const NUTS = new Set(['iso4032', 'iso4035', 'iso7040']);
const param = (def: PartDef, id: string) => def.params?.find((p) => p.id === id);
const optValues = (def: PartDef, id: string) =>
  (param(def, id)?.options ?? []).map((o) => String(typeof o === 'object' ? o.v : o));

test('strength class: every threaded fastener declares cls and tol with a valid default', () => {
  for (const id of FASTENERS) {
    const def = map.get(id)!;
    assert.ok(def, id);
    for (const p of ['cls', 'tol']) {
      const pd = param(def, p);
      assert.ok(pd, `${id}: нет параметра ${p}`);
      assert.equal(pd!.type, 'select');
      assert.ok(optValues(def, p).includes(String(pd!.default)), `${id}.${p}: default вне списка`);
    }
    // классы — строки (иначе «04» и «10.9» теряются при JSON/URL-круге)
    for (const o of param(def, 'cls')!.options!)
      assert.equal(typeof o, 'string', `${id}: класс ${String(o)} не строка`);
    // классы ISO 898-1 (винты/болты: «x.y») и ISO 898-2 (гайки: целые / 04, 05)
    const re = NUTS.has(id) ? /^(0?\d|1[02])$/ : /^\d{1,2}\.\d$/;
    for (const c of optValues(def, 'cls')) assert.match(c, re, `${id}: класс ${c}`);
    assert.equal(param(def, 'tol')!.default, NUTS.has(id) ? '6H' : '6g');
  }
});

test('strength class: designation shows class, omits default tolerance, shows non-default one', () => {
  for (const id of FASTENERS) {
    const def = map.get(id)!;
    const dflt = buildPart(def, {}, reg);
    const cls = String(param(def, 'cls')!.default);
    assert.ok(dflt.designation.endsWith(` – ${cls}`), `${id}: «${dflt.designation}»`);
    assert.ok(!/-6[gH]\b/.test(dflt.designation), `${id}: основной допуск не пишется`);
    assert.ok(!dflt.designation.includes('{'), `${id}: невычисленный шаблон «${dflt.designation}»`);

    const tol = optValues(def, 'tol').find((t) => t !== param(def, 'tol')!.default)!;
    const last = optValues(def, 'cls').at(-1)!;
    const alt = buildPart(def, { cls: last, tol }, reg);
    assert.ok(alt.designation.includes(`-${tol}`), `${id}: «${alt.designation}»`);
    assert.ok(alt.designation.endsWith(` – ${last}`), `${id}: «${alt.designation}»`);
    for (const m of alt.meshes) m.geometry.dispose();
    for (const m of dflt.meshes) m.geometry.dispose();
  }
});

test('strength class: stainless A2 replaces the steel class with the ISO 3506 class', () => {
  for (const id of FASTENERS) {
    const def = map.get(id)!;
    const p = buildPart(def, {}, reg, { body: 'stainless_a2' });
    const want = id === 'iso4035' ? 'A2-035' : 'A2-70';
    assert.ok(p.designation.endsWith(` – ${want}`), `${id}: «${p.designation}»`);
    for (const m of p.meshes) m.geometry.dispose();
  }
  const brass = buildPart(map.get('din975')!, {}, reg, { body: 'brass' });
  assert.ok(!/–/.test(brass.designation), `латунь без класса: «${brass.designation}»`);
});

test('strength class: class and tolerance never change geometry or mass', () => {
  for (const id of ['iso4014', 'iso4032', 'iso4762']) {
    const def = map.get(id)!;
    const a = buildPart(def, {}, reg);
    const b = buildPart(def, { cls: optValues(def, 'cls').at(-1)!, tol: optValues(def, 'tol').at(-1)! }, reg);
    assert.equal(a.triangles, b.triangles, id);
    assert.ok(Math.abs(a.mass - b.mass) < 1e-9, id);
  }
});

test('strength class: values survive the URL round-trip (strings like 04 and 10.9)', () => {
  for (const [id, cls] of [
    ['iso4035', '05'],
    ['iso4762', '10.9'],
    ['iso4032', '10'],
  ] as const) {
    const def = map.get(id)!;
    const back = decodeState(encodeState(id, { cls, tol: NUTS.has(id) ? '7H' : '8g' }, {}))!;
    const { states } = resolveParams(def, back.params);
    assert.equal(states.find((s) => s.def.id === 'cls')!.value, cls, id);
  }
});
