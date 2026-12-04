import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { planSync } from './sync-plan.mjs';
import { digest, inventory, readDocument } from './files.mjs';

const md5 = text => digest(text, 'md5'), sha = text => digest(text, 'sha256');
function fixture() {
  return {
    receipt: { schema: 'labs.docs-receipt/1', driveFolderId: 'test-folder', files: [
      { path: 'docs/labs/A.md', driveId: 'test-file', driveMd5: md5('base'), sha256: sha('base') },
    ] },
    snapshot: { schema: 'labs.drive-snapshot/1', folderId: 'test-folder', observedAt: '2026-12-03T00:00:00Z', complete: true, files: [
      { id: 'test-file', name: 'A.md', parents: ['test-folder'], md5Checksum: md5('base'), mimeType: 'text/markdown' },
    ] },
    local: [{ path: 'docs/labs/A.md', sha256: sha('base'), md5: md5('base') }],
  };
}
const changedLocal = (f, text = 'local') => Object.assign(f.local[0], { sha256: sha(text), md5: md5(text) });
const changedRemote = (f, text = 'remote') => { f.snapshot.files[0].md5Checksum = md5(text); };
for (const [name, change, status] of [
  ['unchanged', () => {}, 'unchanged'],
  ['local only', f => changedLocal(f), 'upload-review'],
  ['remote only', f => changedRemote(f), 'download-review'],
  ['both diverged', f => { changedLocal(f); changedRemote(f); }, 'conflict'],
  ['both same', f => { changedLocal(f, 'same'); changedRemote(f, 'same'); }, 'converged-review'],
  ['local missing', f => { f.local = []; }, 'missing-local'],
  ['remote missing', f => { f.snapshot.files = []; }, 'missing-remote'],
  ['both missing', f => { f.local = []; f.snapshot.files = []; }, 'missing-remote'],
  ['renamed remote', f => { f.snapshot.files[0].name = 'Renamed.md'; }, 'metadata-review'],
  ['no checksum', f => { delete f.snapshot.files[0].md5Checksum; }, 'unavailable'],
  ['native Doc', f => { f.snapshot.files[0].mimeType = 'application/vnd.google-apps.document'; }, 'unavailable'],
  ['inconsistent base', f => { f.local[0].md5 = md5('bad'); }, 'invalid-base'],
  ['MD5 collision does not override SHA', f => { f.local[0].sha256 = sha('bad'); }, 'conflict'],
]) test(name, () => {
  const f = fixture(); change(f);
  const before = structuredClone(f), plan = planSync(f);
  assert.equal(plan.entries[0].status, status);
  assert.equal(plan.reviewRequired, status !== 'unchanged');
  assert.equal(plan.mode, 'read-only');
  assert.deepEqual(f, before, 'inputs must not be mutated');
});
test('duplicate remote names never select a winner', () => {
  const f = fixture(); f.snapshot.files.push({ ...f.snapshot.files[0], id: 'another-test-file' });
  const plan = planSync(f);
  assert.equal(plan.entries.find(e => e.path)?.status, 'metadata-review');
  assert.ok(plan.entries.some(e => e.status === 'untracked-remote'));
});
test('new local and remote documents require review', () => {
  const f = fixture(); f.local.push({ ...f.local[0], path: 'docs/labs/B.md' });
  f.snapshot.files.push({ ...f.snapshot.files[0], id: 'test-new', name: '../untrusted.md' });
  const plan = planSync(f);
  assert.ok(plan.entries.some(e => e.status === 'untracked-local'));
  assert.ok(plan.entries.some(e => e.status === 'untracked-remote'));
});
for (const [name, change] of [
  ['wrong folder', f => { f.snapshot.folderId = 'wrong'; }],
  ['wrong parents', f => { f.snapshot.files[0].parents = []; }],
  ['incomplete listing', f => { f.snapshot.complete = false; }],
  ['unconsumed page', f => { f.snapshot.next_page_token = 'more'; }],
  ['incomplete search', f => { f.snapshot.incompleteSearch = true; }],
  ['invalid observation', f => { f.snapshot.observedAt = 'not a date'; }],
  ['invalid hash', f => { f.snapshot.files[0].md5Checksum = 'bad'; }],
  ['duplicate ID', f => { f.snapshot.files.push(f.snapshot.files[0]); }],
  ['duplicate path', f => { f.receipt.files.push({ ...f.receipt.files[0], driveId: 'other' }); }],
  ['traversal path', f => { f.receipt.files[0].path = 'docs/labs/../../secret.md'; }],
  ['pending without reason', f => { f.receipt.files[0].pending = { sha256: sha('local') }; }],
]) test(`reject ${name}`, () => { const f = fixture(); change(f); assert.throws(() => planSync(f)); });
test('pending hash preserves original three-way ancestor', () => {
  const f = fixture(); changedLocal(f); changedRemote(f);
  f.receipt.files[0].pending = { sha256: f.local[0].sha256, reason: 'Drive unavailable' };
  assert.equal(planSync(f).entries[0].status, 'conflict');
});
test('CLI exit codes, explicit pending debt, symlink refusal and no writes', () => {
  const root = mkdtempSync(join(tmpdir(), 'labs-plan-test-'));
  const run = (name, args = []) => spawnSync(process.execPath, [resolve('scripts', name), ...args], { cwd: root, encoding: 'utf8' });
  try {
    mkdirSync(join(root, 'docs/labs'), { recursive: true }); mkdirSync(join(root, 'docs/exchange'));
    const f = fixture();
    const doc = join(root, f.local[0].path), receipt = join(root, 'docs/labs/sync-manifest.json');
    writeFileSync(doc, 'base'); writeFileSync(receipt, JSON.stringify(f.receipt));
    writeFileSync(join(root, 'remote.json'), JSON.stringify(f.snapshot));
    const args = ['--remote', 'remote.json'];
    assert.equal(run('plan-labs-sync.mjs', args).status, 0);
    assert.equal(run('plan-labs-sync.mjs').status, 1);
    assert.equal(run('plan-labs-sync.mjs', ['--apply']).status, 1);
    writeFileSync(doc, 'local');
    assert.equal(run('check-labs-docs.mjs').status, 1);
    f.receipt.files[0].pending = { sha256: sha('local'), reason: 'Pending remote review' };
    writeFileSync(receipt, JSON.stringify(f.receipt));
    assert.equal(run('check-labs-docs.mjs').status, 0);
    const before = readFileSync(receipt, 'utf8');
    const result = run('plan-labs-sync.mjs', args);
    assert.equal(result.status, 2);
    assert.equal(JSON.parse(result.stdout).entries[0].status, 'upload-review');
    assert.equal(readFileSync(receipt, 'utf8'), before);
    assert.equal(readFileSync(doc, 'utf8'), 'local');
    rmSync(doc); symlinkSync(join(root, 'remote.json'), doc);
    assert.throws(() => readDocument(root, f.local[0].path), /symlinks/);
    assert.throws(() => inventory(root), /symlinks/);
    assert.throws(() => readDocument(root, '../remote.json'), /Invalid document path/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
test('reject oversized lists and unsupported schemas', () => {
  const f = fixture();
  f.snapshot.files = Array.from({ length: 1001 }, (_, i) => ({ ...f.snapshot.files[0], id: `test-${i}` }));
  assert.throws(() => planSync(f), /Invalid snapshot files/);
  f.snapshot = fixture().snapshot; f.receipt.schema = 'unsupported';
  assert.throws(() => planSync(f), /Unsupported receipt schema/);
});
test('reject duplicate local paths', () => {
  const f = fixture(); f.local.push(f.local[0]);
  assert.throws(() => planSync(f), /Invalid local inventory/);
});
test('filesystem bounds and ancestor symlinks', () => {
  const root = mkdtempSync(join(tmpdir(), 'labs-bounds-test-'));
  try {
    mkdirSync(join(root, 'docs/labs'), { recursive: true }); mkdirSync(join(root, 'docs/exchange'));
    const doc = join(root, 'docs/labs/Large.md'); writeFileSync(doc, Buffer.alloc(2_000_001));
    assert.throws(() => readDocument(root, 'docs/labs/Large.md'), /2MB/);
    rmSync(join(root, 'docs/labs'), { recursive: true });
    symlinkSync(join(root, 'docs/exchange'), join(root, 'docs/labs'));
    assert.throws(() => inventory(root), /symlinks/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
