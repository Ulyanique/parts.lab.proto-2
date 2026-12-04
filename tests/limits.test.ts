import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INPUT_LIMITS,
  checkJsonSize,
  checkDepth,
  checkNumber,
  checkInputLimits,
} from '../src/core/limits';

test('limits: real catalog JSON passes all limits', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const dir = path.resolve('src/catalog/parts');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  for (const f of files) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.equal(checkJsonSize(text), null, `${f}: size ok`);
    const parsed = JSON.parse(text);
    assert.deepEqual(checkInputLimits(parsed), [], `${f}: within limits`);
  }
});

test('limits: oversized JSON is rejected', () => {
  const big = 'x'.repeat(INPUT_LIMITS.maxJsonChars + 1);
  const e = checkJsonSize(big);
  assert.ok(e);
  assert.equal(e!.code, 'json-too-large');
});

test('limits: JSON within size limit is accepted', () => {
  const ok = 'x'.repeat(INPUT_LIMITS.maxJsonChars);
  assert.equal(checkJsonSize(ok), null);
});

test('limits: excessive nesting depth is rejected', () => {
  // вложенность depth+1 на каждый уровень
  let deep: unknown = {};
  for (let i = 0; i < INPUT_LIMITS.maxDepth + 2; i++) deep = { a: deep };
  const e = checkDepth(deep);
  assert.ok(e);
  assert.equal(e!.code, 'json-too-deep');
});

test('limits: normal depth is accepted', () => {
  const ok = { a: { b: { c: [1, 2, { d: 'e' }] } } };
  assert.equal(checkDepth(ok), null);
});

test('limits: non-finite and out-of-range numbers are rejected', () => {
  assert.ok(checkNumber(NaN, 'x'));
  assert.ok(checkNumber(Infinity, 'x'));
  assert.ok(checkNumber(INPUT_LIMITS.maxNumber + 1, 'x'));
  assert.ok(checkNumber(INPUT_LIMITS.minNumber - 1, 'x'));
  assert.equal(checkNumber(100, 'x'), null);
});

test('limits: too many parts is rejected', () => {
  const parts = Array.from({ length: INPUT_LIMITS.maxParts + 1 }, (_, i) => ({
    id: `p${i}`, category: 'x', name: 'x', standards: [{ code: 'ISO 1' }], components: [{ name: 'c' }],
  }));
  const errs = checkInputLimits(parts);
  assert.ok(errs.some((e) => e.code === 'too-many-parts'));
});

test('limits: too many components / params / table rows are rejected', () => {
  const comps = Array.from({ length: INPUT_LIMITS.maxComponents + 1 }, (_, i) => ({ name: `c${i}` }));
  assert.ok(checkInputLimits({ id: 'x', category: 'c', name: 'n', standards: [{ code: 'ISO 1' }], components: comps }).some((e) => e.code === 'too-many-components'));

  const params = Array.from({ length: INPUT_LIMITS.maxParams + 1 }, (_, i) => ({ id: `p${i}`, label: 'l', type: 'number' }));
  assert.ok(checkInputLimits({ id: 'x', category: 'c', name: 'n', standards: [{ code: 'ISO 1' }], components: [{ name: 'c' }], params }).some((e) => e.code === 'too-many-params'));

  const table: Record<string, Record<string, number>> = {};
  for (let i = 0; i < INPUT_LIMITS.maxTableRows + 1; i++) table[`r${i}`] = { d: 1 };
  assert.ok(checkInputLimits({ id: 'x', category: 'c', name: 'n', standards: [{ code: 'ISO 1' }], components: [{ name: 'c' }], table }).some((e) => e.code === 'too-many-table-rows'));
});

test('limits: oversized seg and table numbers are rejected', () => {
  assert.ok(checkInputLimits({
    id: 'x', category: 'c', name: 'n', standards: [{ code: 'ISO 1' }],
    components: [{ name: 'c' }], seg: INPUT_LIMITS.maxSeg + 1,
  }).some((e) => e.code === 'seg-too-large'));

  assert.ok(checkInputLimits({
    id: 'x', category: 'c', name: 'n', standards: [{ code: 'ISO 1' }],
    components: [{ name: 'c' }], table: { r1: { d: INPUT_LIMITS.maxNumber + 1 } },
  }).some((e) => e.code === 'number-out-of-range'));
});

test('limits: valid minimal part passes', () => {
  const ok = {
    id: 'ok',
    category: 'fasteners',
    name: 'Ok',
    standards: [{ code: 'ISO 1' }],
    components: [{ name: 'c', node: { op: 'prism' } }],
  };
  assert.deepEqual(checkInputLimits(ok), []);
});
