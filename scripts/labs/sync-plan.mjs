import assert from 'node:assert/strict';

const hash = (value, length) => typeof value === 'string' && new RegExp(`^[a-f0-9]{${length}}$`).test(value);
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 300;
export const docPath = value => typeof value === 'string' && /^docs\/(labs|exchange)\/[\w.-]+\.md$/.test(value);
const unique = (rows, key) => new Set(rows.map(row => row[key])).size === rows.length;

export function validateReceipt(receipt) {
  assert.equal(receipt?.schema, 'labs.docs-receipt/1', 'Unsupported receipt schema');
  assert.ok(text(receipt.driveFolderId), 'Missing folder ID');
  assert.ok(Array.isArray(receipt.files) && receipt.files.length > 0 && receipt.files.length <= 1000, 'Invalid receipt files');
  for (const file of receipt.files) {
    assert.ok(docPath(file.path) && text(file.driveId), 'Invalid document path/ID');
    assert.ok(hash(file.sha256, 64) && hash(file.driveMd5, 32), 'Invalid base hashes');
    if (file.pending !== undefined) {
      assert.ok(hash(file.pending?.sha256, 64) && text(file.pending?.reason), 'Pending change needs local SHA256 and reason');
    }
  }
  assert.ok(unique(receipt.files, 'path') && unique(receipt.files, 'driveId'), 'Duplicate receipt path/ID');
}

export function validateSnapshot(snapshot, folderId) {
  assert.equal(snapshot?.schema, 'labs.drive-snapshot/1', 'Unsupported snapshot schema');
  assert.equal(snapshot.folderId, folderId, 'Wrong Drive folder');
  assert.equal(snapshot.complete, true, 'Snapshot must include all pages');
  assert.ok(!snapshot.nextPageToken && !snapshot.next_page_token && !snapshot.incompleteSearch && !snapshot.incomplete_search,
    'Incomplete Drive listing');
  assert.ok(text(snapshot.observedAt) && Number.isFinite(Date.parse(snapshot.observedAt)), 'Missing observation time');
  assert.ok(Array.isArray(snapshot.files) && snapshot.files.length <= 1000, 'Invalid snapshot files');
  for (const file of snapshot.files) {
    assert.ok(text(file.id) && text(file.name), 'Invalid remote ID/name');
    assert.ok(Array.isArray(file.parents) && file.parents.length === 1 && file.parents[0] === folderId, 'Remote parent mismatch');
    assert.ok(text(file.mimeType), 'Missing MIME type');
    assert.ok(file.md5Checksum == null || hash(file.md5Checksum, 32), 'Invalid remote MD5');
  }
  assert.ok(unique(snapshot.files, 'id'), 'Duplicate remote ID');
}

// Pure three-way classification. No merge, network requests, or write instructions.
export function planSync({ receipt, snapshot, local }) {
  validateReceipt(receipt);
  validateSnapshot(snapshot, receipt.driveFolderId);
  assert.ok(Array.isArray(local) && local.length <= 1000 && unique(local, 'path'), 'Invalid local inventory');
  for (const file of local) {
    assert.ok(docPath(file.path) && hash(file.sha256, 64) && hash(file.md5, 32), 'Invalid local file');
  }
  const locals = new Map(local.map(f => [f.path, f]));
  const remote = new Map(snapshot.files.map(f => [f.id, f]));
  const names = new Map();
  for (const file of snapshot.files) names.set(file.name, (names.get(file.name) ?? 0) + 1);
  const entries = receipt.files.map(base => {
    const here = locals.get(base.path), there = remote.get(base.driveId);
    const row = { path: base.path, driveId: base.driveId, baseSha256: base.sha256,
      baseMd5: base.driveMd5, localSha256: here?.sha256 ?? null, remoteMd5: there?.md5Checksum ?? null };
    let status;
    if (!there) status = 'missing-remote'; // not proof of deletion; could be access/move
    else if (there.name !== base.path.split('/').at(-1) || names.get(there.name) > 1) status = 'metadata-review';
    else if (there.mimeType !== 'text/markdown' || !there.md5Checksum) status = 'unavailable';
    else if (!here) status = 'missing-local';
    else {
      const localChanged = here.sha256 !== base.sha256;
      const remoteChanged = there.md5Checksum !== base.driveMd5;
      if (!localChanged && here.md5 !== base.driveMd5) status = 'invalid-base';
      else if (localChanged && here.md5 === base.driveMd5) status = 'conflict'; // MD5 collision/inconsistent base
      else if (!localChanged && !remoteChanged) status = 'unchanged';
      else if (localChanged && remoteChanged) status = here.md5 === there.md5Checksum ? 'converged-review' : 'conflict';
      else status = localChanged ? 'upload-review' : 'download-review';
    }
    return { ...row, status };
  });
  const knownIds = new Set(receipt.files.map(f => f.driveId));
  const knownPaths = new Set(receipt.files.map(f => f.path));
  for (const file of snapshot.files) if (!knownIds.has(file.id)) {
    entries.push({ driveId: file.id, name: file.name, status: 'untracked-remote' });
  }
  for (const file of local) if (!knownPaths.has(file.path)) entries.push({ path: file.path, status: 'untracked-local' });
  entries.sort((a, b) => (a.path ?? a.driveId).localeCompare(b.path ?? b.driveId, 'en'));
  return { schema: 'labs.sync-plan/1', mode: 'read-only', observedAt: snapshot.observedAt,
    folderId: receipt.driveFolderId, reviewRequired: entries.some(f => f.status !== 'unchanged'),
    caveat: 'Hash comparison of supplied snapshots only. Re-read remote bytes before any approved write; no atomic sync or adoption claim.', entries };
}
