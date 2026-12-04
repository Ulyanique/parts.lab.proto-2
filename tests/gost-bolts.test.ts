import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildPart } from '../src/core/build';
import { auditPart } from '../src/core/audit';
import { initBooleanKernel } from '../src/core/boolean';
import type { PartDef, Registry } from '../src/core/types';

// ГОСТ-варианты болтов iso4014 (ГОСТ 7798-70, класс точности B) и iso4017 (ГОСТ 7805-70, класс A).
// Числа — из основной таблицы 1 стандартов (с Изм. № 2–6); ими проверяется каталог, а не наоборот.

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

/** Таблица 1 ГОСТ 7798-70 и ГОСТ 7805-70: размер «под ключ» S и высота головки k. */
const MAIN: Record<string, { s: number; k: number }> = {
  M6: { s: 10, k: 4 },
  M8: { s: 13, k: 5.3 },
  M10: { s: 16, k: 6.4 },
  M12: { s: 18, k: 7.5 },
  M14: { s: 21, k: 8.8 },
  M16: { s: 24, k: 10 },
  M18: { s: 27, k: 12 },
  M20: { s: 30, k: 12.5 },
  M22: { s: 34, k: 14 },
  M24: { s: 36, k: 15 },
};
const CASES = [
  { id: 'iso4014', gost: 'ГОСТ 7798-70' },
  { id: 'iso4017', gost: 'ГОСТ 7805-70' },
];

test('ГОСТ 7798-70 / 7805-70: s и k по основной таблице (не по справочному приложению)', () => {
  for (const { id, gost } of CASES) {
    const def = map.get(id)!;
    const variant = def.variants!.find((v) => v.id === gost)!;
    assert.ok(variant, `${id}: нет варианта ${gost}`);
    for (const [size, want] of Object.entries(MAIN)) {
      const row = { ...def.table![size], ...(variant.patch?.[size] ?? {}) };
      assert.equal(row.s, want.s, `${id} ${gost} ${size}: s`);
      assert.equal(row.k, want.k, `${id} ${gost} ${size}: k`);
    }
    assert.ok(variant.checked?.source.includes(gost.split(' ')[1]), `${id}: источник сверки — текст ${gost}`);
    assert.equal(auditPart(def).filter((f) => f.level === 'error').length, 0, `${id}: аудит`);
  }
});

test('ГОСТ 7798-70 / 7805-70: обозначение по примеру стандарта', () => {
  for (const { id, gost } of CASES) {
    const def = map.get(id)!;
    const d = (input: Record<string, string | number>, mat: Record<string, string> = {}) =>
      buildPart(def, { std: gost, ...input }, reg, mat).designation;
    // пример стандарта: «Болт М12-6g×60.58 (S18) ГОСТ …» (класса 5.8 в ISO 4014/4017 нет — берём 8.8)
    assert.equal(d({ size: 'M12', l: 60, cls: '8.8' }), `Болт M12-6g×60.88 (S18) ${gost}`);
    assert.equal(d({ size: 'M16', l: 80, cls: '10.9', tol: '8g' }), `Болт M16-8g×80.109 (S24) ${gost}`);
    assert.equal(d({ size: 'M10', l: 50, cls: '5.6' }), `Болт M10-6g×50.56 (S16) ${gost}`);
    assert.equal(d({ size: 'M8', l: 40 }, { body: 'stainless_a2' }), `Болт M8-6g×40.A2-70 (S13) ${gost}`);
    // ISO-форма не изменилась
    const iso = def.standards[0].code;
    assert.equal(buildPart(def, { size: 'M12', l: 60 }, reg).designation, `Болт M12×60 ${iso} – 8.8`);
  }
});
