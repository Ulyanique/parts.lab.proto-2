import assert from 'node:assert/strict';
import { readJson, readDocument, digest } from './labs/files.mjs';
import { validateReceipt } from './labs/sync-plan.mjs';

// Offline gate. A pending local revision is explicit debt, not a new sync baseline.
const receipt = readJson('docs/labs/sync-manifest.json');
validateReceipt(receipt);
let pending = 0;
for (const file of receipt.files) {
  const bytes = readDocument(process.cwd(), file.path);
  assert.equal(digest(bytes, 'sha256'), file.pending?.sha256 ?? file.sha256,
    `${file.path}: changed since exchange; reconcile or record pending {sha256, reason}, preserving base hashes`);
  if (file.pending) {
    pending++;
    console.warn(`[LABS sync debt] ${file.path}: ${file.pending.reason}`);
  } else {
    assert.equal(digest(bytes, 'md5'), file.driveMd5, `${file.path}: invalid recorded snapshot`);
  }
}
console.log(`LABS docs: ${receipt.files.length - pending} match recorded snapshot; ${pending} explicit pending. No live network/adoption check.`);
