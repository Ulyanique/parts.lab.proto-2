import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildPart } from '../src/core/build';
import { auditPart } from '../src/core/audit';
import { validatePartSchema } from '../src/catalog/validate';
import { initBooleanKernel } from '../src/core/boolean';
import type { PartDef, Registry } from '../src/core/types';

// Вариант «ГОСТ 5915-70» гайки iso4032 — сверка с текстом стандарта
// (изд. 2010 г. с Изм. № 2–7). Числа ниже переписаны из основной таблицы
// и приложений 1 и 2; ими проверяется каталог, а не наоборот.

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
  density: (m) => mats[m]?.density ?? 7.85,
  materialName: (m) => mats[m]?.name ?? m,
};
const def = map.get('iso4032')!;
const GOST = 'ГОСТ 5915-70';

/** Основная таблица ГОСТ 5915-70, исполнение 1: s, e min, dw min, m. */
const MAIN: Record<string, { s: number; e: number; dw: number; m: number }> = {
  M3: { s: 5.5, e: 5.9, dw: 5.0, m: 2.4 },
  M4: { s: 7, e: 7.5, dw: 6.3, m: 3.2 },
  M5: { s: 8, e: 8.6, dw: 7.2, m: 4.7 },
  M6: { s: 10, e: 10.9, dw: 9.0, m: 5.2 },
  M8: { s: 13, e: 14.2, dw: 11.7, m: 6.8 },
  M10: { s: 16, e: 17.6, dw: 14.5, m: 8.4 },
  M12: { s: 18, e: 19.9, dw: 16.5, m: 10.8 },
  M14: { s: 21, e: 22.8, dw: 19.2, m: 12.8 },
  M16: { s: 24, e: 26.2, dw: 22.0, m: 14.8 },
  M18: { s: 27, e: 29.6, dw: 24.8, m: 16.4 },
  M20: { s: 30, e: 33.0, dw: 27.7, m: 18.0 },
  M22: { s: 34, e: 37.3, dw: 31.4, m: 19.8 },
  M24: { s: 36, e: 39.6, dw: 33.2, m: 21.5 },
};
/** Приложение 1: теоретическая масса 1000 стальных гаек, кг (= г на штуку). */
const APP1: Record<string, number> = {
  M3: 0.377,
  M4: 0.8,
  M5: 1.44,
  M6: 2.573,
  M8: 5.548,
  M10: 10.22,
  M12: 15.67,
  M14: 25.33,
  M16: 37.61,
  M18: 53.27,
  M20: 71.44,
  M22: 103.15,
  M24: 122.87,
};
/** Справочное приложение 2 («допускается») — в основную таблицу не входит. */
const APP2_S: Record<string, number> = { M10: 17, M12: 19, M14: 22, M22: 32 };

const row = (key: string) => ({
  ...def.table![key],
  ...(def.variants!.find((v) => v.id === GOST)!.patch?.[key] ?? {}),
});

test('ГОСТ 5915-70: every row matches the main table (s, e, dw, m)', () => {
  assert.deepEqual(Object.keys(def.table!), Object.keys(MAIN), 'ряд размеров M3…M24');
  for (const [key, want] of Object.entries(MAIN)) {
    const r = row(key);
    for (const c of ['s', 'e', 'dw', 'm'] as const) assert.equal(r[c], want[c], `${key}.${c}`);
  }
});

test('ГОСТ 5915-70: appendix-2 wrench sizes are not used as the main ones', () => {
  for (const [key, s] of Object.entries(APP2_S))
    assert.notEqual(row(key).s, s, `${key}: s=${s} — справочное приложение 2`);
});

test('ГОСТ 5915-70: modelled mass is within −5 % … +1 % of appendix 1', () => {
  // Модель тяжелее/легче «теоретической» массы стандарта на постоянную долю
  // (профиль резьбы, зенковки); у верной таблицы отклонение −2…−4 % по всему ряду.
  // Справочные s из приложения 2 дают +10…+12 % (M10–M14) и −20 % (M22),
  // высота m по ISO у M18 — −7 %.
  for (const [key, ref] of Object.entries(APP1)) {
    const p = buildPart(def, { size: key, std: GOST }, reg);
    const dev = p.mass / ref - 1;
    assert.ok(
      dev > -0.05 && dev < 0.01,
      `${key}: ${p.mass.toFixed(2)} г против ${ref} г (${(dev * 100).toFixed(1)} %)`,
    );
    for (const m of p.meshes) m.geometry.dispose();
  }
});

test('ГОСТ 5915-70: designation follows the standard example', () => {
  const d = (input: Record<string, string>, mat?: Record<string, string>) =>
    buildPart(def, { std: GOST, ...input }, reg, mat).designation;
  // пример стандарта: «Гайка М12-6Н.5 (S18) ГОСТ 5915-70» — допуск пишется всегда
  assert.equal(d({ size: 'M12', cls: '8' }), 'Гайка M12-6H.8 (S18) ГОСТ 5915-70');
  assert.equal(d({ size: 'M8', cls: '10', tol: '7H' }), 'Гайка M8-7H.10 (S13) ГОСТ 5915-70');
  assert.equal(d({ size: 'M10' }, { body: 'stainless_a2' }), 'Гайка M10-6H.A2-70 (S16) ГОСТ 5915-70');
  // ISO-вариант не изменился
  assert.equal(buildPart(def, { size: 'M12' }, reg).designation, 'Гайка M12 ISO 4032 – 8');
});

test('ГОСТ 5915-70: the variant carries its own checked block', () => {
  const v = def.variants!.find((x) => x.id === GOST)!;
  assert.ok(v.checked?.source.includes('5915-70'), 'источник — текст ГОСТ 5915-70');
  assert.match(v.checked!.manual ?? '', /приложение 2/);
});

test('audit: variant checked and patch rows/columns are validated', () => {
  const clone = (): PartDef => JSON.parse(JSON.stringify(def));
  const codes = (p: PartDef) => auditPart(p, { today: '2026-12-31' }).map((f) => f.code);

  assert.ok(!codes(def).some((c) => c.startsWith('variant-') || c.startsWith('checked-')), 'каталог чист');

  const a = clone();
  a.variants!.find((v) => v.id === GOST)!.checked = { date: '2099-01-01', source: 'x' };
  assert.ok(codes(a).includes('checked-date'), 'дата в будущем');

  const b = clone();
  b.variants!.find((v) => v.id === GOST)!.patch!.M64 = { s: 95 };
  assert.ok(codes(b).includes('variant-patch'), 'строки нет в таблице');

  const c = clone();
  c.variants!.find((v) => v.id === GOST)!.patch!.M8 = { S: 13 };
  assert.ok(codes(c).includes('variant-patch'), 'опечатка в имени колонки');

  const s = clone() as unknown as { variants: { checked?: unknown }[] };
  s.variants[2].checked = { date: '2026-12-04' };
  assert.ok(validatePartSchema(s).length > 0, 'схема требует checked.source');
});
