import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStandardCode, sameStandard } from '../src/core/standard-code';
import { coarsePitch, isStandardPitch, threadDims } from '../src/utils/threads';

test('standard codes: accepted forms', () => {
  const ok = ['ISO 4762', 'ISO 7093-1', 'ISO 10642:2004', 'DIN 6885-1 A', 'DIN EN ISO 7093-1', 'DIN 127 B', 'ГОСТ 7798-70', 'ГОСТ Р ИСО 4762'];
  for (const c of ok) assert.ok(parseStandardCode(c), `должен приниматься: ${c}`);
});

test('standard codes: rejected free text', () => {
  const bad = ['ISO 4762 / похоже', 'iso 4762', 'DIN', 'ISO 4762 (аналог)', 'ГОСТ', 'ISO 4762:20', ''];
  const undated = ['ГОСТ 7798', 'ГОСТ Р ИСО 4762'];
  for (const c of undated) assert.ok(parseStandardCode(c), `недатированная ссылка допустима: ${c}`);
  for (const c of bad) assert.equal(parseStandardCode(c), null, `должен отклоняться: «${c}»`);
});

test('standard codes: parsed parts', () => {
  const iso = parseStandardCode('ISO 10642:2004')!;
  assert.equal(iso.body, 'ISO');
  assert.equal(iso.number, '10642');
  assert.equal(iso.edition, '2004');
  const din = parseStandardCode('DIN 6885-1 A')!;
  assert.equal(din.part, '1');
  assert.equal(din.type, 'A');
  const gost = parseStandardCode('ГОСТ 7798-70')!;
  assert.equal(gost.number, '7798');
  assert.ok(sameStandard(parseStandardCode('ISO 4014')!, parseStandardCode('DIN EN ISO 4014')!));
  assert.ok(!sameStandard(parseStandardCode('ISO 7093-1')!, parseStandardCode('ISO 7089')!));
});

test('threads: ISO 261 coarse pitches', () => {
  assert.equal(coarsePitch(3), 0.5);
  assert.equal(coarsePitch(8), 1.25);
  assert.equal(coarsePitch(10), 1.5);
  assert.equal(coarsePitch(24), 3);
  assert.equal(coarsePitch(7.5), undefined);
  assert.ok(isStandardPitch(8, 1.25));
  assert.ok(isStandardPitch(10, 1.25), 'M10×1.25 — мелкий шаг');
  assert.ok(!isStandardPitch(8, 1.3));
  assert.ok(!isStandardPitch(10, 1.75));
});

test('threads: ISO 724 diameters', () => {
  const m10 = threadDims(10, 1.5);
  assert.equal(Number(m10.d2.toFixed(4)), 9.0257);
  assert.equal(Number(m10.D1.toFixed(4)), 8.3762);
  assert.equal(Number(m10.d3.toFixed(4)), 8.1597);
  assert.equal(Number(m10.H1.toFixed(4)), 0.8119);
  const m6 = threadDims(6, 1);
  assert.ok(m6.d3 < m6.D1 && m6.D1 < m6.d2 && m6.d2 < m6.D);
});
