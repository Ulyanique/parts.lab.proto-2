import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { validateCatalog, validatePartSchema, isPartSchemaValid } from '../src/catalog/validate';
import type { PartDef } from '../src/core/types';

const dir = path.resolve('src/catalog/parts');
const parts: PartDef[] = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));

test('schema: every catalog part is valid against the JSON Schema', () => {
  const { issues, duplicateIds } = validateCatalog(parts);
  assert.deepEqual(duplicateIds, [], 'no duplicate ids');
  assert.equal(issues.length, 0, `all parts valid: ${JSON.stringify(issues.slice(0, 3))}`);
});

test('schema: schema rejects malformed parts', () => {
  // отсутствие обязательного поля
  assert.ok(validatePartSchema({ category: 'fasteners', name: 'x', standards: [], components: [] }).length > 0);
  // неизвестное свойство (additionalProperties: false)
  const bad = {
    id: 'x',
    category: 'fasteners',
    name: 'x',
    standards: [{ code: 'ISO 1' }],
    components: [{ name: 'c', node: { op: 'prism' } }],
    unknownField: 1,
  };
  assert.ok(!isPartSchemaValid(bad));
  // невалидный enum в rel
  const badRel = {
    id: 'x',
    category: 'fasteners',
    name: 'x',
    standards: [{ code: 'ISO 1', rel: 'почти' }],
    components: [{ name: 'c', node: { op: 'prism' } }],
  };
  assert.ok(!isPartSchemaValid(badRel));
  // невалидная дата checked
  const badDate = {
    id: 'x',
    category: 'fasteners',
    name: 'x',
    standards: [{ code: 'ISO 1' }],
    checked: { date: '03.12.2026', source: 's' },
    components: [{ name: 'c', node: { op: 'prism' } }],
  };
  assert.ok(!isPartSchemaValid(badDate));
  // пустой массив standards (minItems: 1)
  const noStd = {
    id: 'x',
    category: 'fasteners',
    name: 'x',
    standards: [],
    components: [{ name: 'c', node: { op: 'prism' } }],
  };
  assert.ok(!isPartSchemaValid(noStd));
});

test('schema: validator reports JSON pointer paths', () => {
  const bad = {
    id: 'x',
    category: 'fasteners',
    name: 'x',
    standards: [{ code: 'ISO 1' }],
    components: [{ name: 'c', node: { op: '' } }],
  };
  const issues = validatePartSchema(bad);
  assert.ok(issues.some((i) => i.path.startsWith('/components/0/node/op')), 'path points to offending field');
});
