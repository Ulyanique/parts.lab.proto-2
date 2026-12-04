import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { auditMeshData, isClosedSolid, type TopologyReport } from '../src/core/topology';

/**
 * Общий набор примеров экосистемы parts.lab (копия без изменений из proto-3 arena/cbe7fd77,
 * источник — proto-4 arena/7dce8045 01e0a92). Ожидаемые значения не правятся под реализацию.
 */
interface Fixture {
  id: string;
  positions: number[];
  indices: number[];
  expected: Partial<TopologyReport>;
  weldedExpected?: Partial<TopologyReport>;
}
const file = JSON.parse(fs.readFileSync('tests/fixtures/topology-fixtures.json', 'utf8')) as {
  schemaVersion: string;
  cases: Fixture[];
};

test('topology: shared fixtures use the ecosystem schema version', () => {
  assert.equal(file.schemaVersion, 'parts.lab.topology-fixtures/v1');
  assert.ok(file.cases.length >= 8);
});

for (const f of file.cases) {
  test(`topology fixture: ${f.id}`, () => {
    const r = auditMeshData(f.positions, f.indices);
    for (const [k, v] of Object.entries(f.expected)) assert.equal(r[k as keyof TopologyReport], v, `${f.id}.${k}`);
    if (f.weldedExpected) {
      // шаг сварки как в ядре (mergeVertices 1e-5 мм)
      const w = auditMeshData(f.positions, f.indices, { weld: 1e-5 });
      for (const [k, v] of Object.entries(f.weldedExpected))
        assert.equal(w[k as keyof TopologyReport], v, `${f.id} (weld).${k}`);
    }
  });
}

test('topology: closed solid predicate', () => {
  const tet = file.cases.find((f) => f.id === 'closed-tetrahedron')!;
  assert.ok(isClosedSolid(auditMeshData(tet.positions, tet.indices)));
  const flip = file.cases.find((f) => f.id === 'flipped-face-is-not-a-hole')!;
  assert.ok(!isClosedSolid(auditMeshData(flip.positions, flip.indices)));
});
