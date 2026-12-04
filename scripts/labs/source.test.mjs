// Local guard (not part of the upstream proto-4 tool): the sync tool is a byte copy, see SOURCE.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const source = JSON.parse(readFileSync('scripts/labs/SOURCE.json', 'utf8'));

test('labs.sync-plan/1 copy matches the recorded upstream revision', () => {
  assert.equal(source.schema, 'labs.tool-source/1');
  assert.match(source.revision, /^[0-9a-f]{40}$/);
  assert.equal(source.copiedUnchanged, true);
  const entries = Object.entries(source.files);
  assert.equal(entries.length, 5);
  for (const [path, expected] of entries) {
    const actual = createHash('sha256').update(readFileSync(path)).digest('hex');
    assert.equal(actual, expected, `${path}: differs from ${source.repository}@${source.revision.slice(0, 7)}`);
  }
});
