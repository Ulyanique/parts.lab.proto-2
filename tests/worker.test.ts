import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { handleWorkerMessage } from '../src/core/worker';
import type { WorkerInit, WorkerReq, WorkerRes, WorkerErr } from '../src/core/worker';
import type { PartDef } from '../src/core/types';
import { initBooleanKernel } from '../src/core/boolean';

// булево ядро manifold-3d (WASM) — до первой сборки детали
await initBooleanKernel();

const dir = path.resolve('src/catalog/parts');
const parts: PartDef[] = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
const map = new Map(parts.map((p) => [p.id, p]));

function collectWorker(): {
  messages: (WorkerRes | WorkerErr)[];
  run: (data: WorkerInit | WorkerReq) => void;
} {
  const messages: (WorkerRes | WorkerErr)[] = [];
  const run = (data: WorkerInit | WorkerReq) => {
    handleWorkerMessage(data, (msg) => {
      messages.push(msg);
    });
  };
  return { messages, run };
}

test('worker: init + build returns a valid part with serialized meshes', () => {
  const { messages, run } = collectWorker();
  run({ type: 'init', catalog: parts });
  const def = map.get('iso4014')!;
  run({ reqId: 1, def, input: {}, matSel: {} });

  assert.equal(messages.length, 1);
  const res = messages[0] as WorkerRes;
  assert.equal(res.ok, true);
  assert.equal(res.reqId, 1);
  assert.ok(res.part.meshes.length > 0, 'meshes serialized');
  assert.ok(res.part.volume > 0, 'volume > 0');
  assert.ok(res.part.mass > 0 || res.part.volume > 0, 'mass or volume present');
  assert.ok(res.part.triangles > 0, 'triangles > 0');
  // serialized mesh: pos buffer has 3 floats per vertex
  const m0 = res.part.meshes[0];
  assert.ok(m0.pos instanceof Float32Array, 'pos is Float32Array');
  assert.equal(m0.pos.length % 3, 0, 'pos is multiple of 3');
  assert.ok(m0.idx === null || m0.idx.length % 3 === 0, 'idx is multiple of 3');
});

test('worker: invalid input (limits) returns error, not crash', () => {
  const { messages, run } = collectWorker();
  run({ type: 'init', catalog: parts });
  // seg за пределами лимита (попадает в number-out-of-range или seg-too-large)
  const badDef = { ...map.get('iso2338')!, seg: 1e9 } as PartDef;
  run({ reqId: 2, def: badDef, input: {}, matSel: {} });
  const res = messages[0] as WorkerErr;
  assert.equal(res.ok, false, 'limits violation → error');
  assert.ok(res.error.length > 0, 'error message present');
});

test('worker: BOM is serialized correctly', () => {
  const { messages, run } = collectWorker();
  run({ type: 'init', catalog: parts });
  const def = map.get('joint_bolt')!;
  run({ reqId: 3, def, input: {}, matSel: {} });
  const res = messages[0] as WorkerRes;
  const bom = res.part.bom;
  assert.ok(bom.name, 'bom.name present');
  assert.equal(bom.qty, 1, 'bom.qty = 1 for a single part');
  assert.ok(Array.isArray(bom.children), 'assembly has children BOM');
  if (bom.children && bom.children.length > 0) {
    for (const child of bom.children) {
      assert.ok(child.name, 'child name');
      assert.ok(child.qty >= 1, 'child qty >= 1');
    }
  }
});

test('worker: fuzz — all catalog parts build via worker protocol', () => {
  const { messages, run } = collectWorker();
  run({ type: 'init', catalog: parts });
  let okCount = 0;
  for (const def of parts) {
    messages.length = 0;
    run({ reqId: def.id.length + okCount, def, input: {}, matSel: {} });
    const res = messages[0];
    if (res && (res as WorkerRes).ok) {
      const r = res as WorkerRes;
      assert.ok(r.part.triangles > 0, `${def.id}: triangles > 0`);
      okCount++;
    } else {
      assert.fail(`${def.id}: worker build failed: ${(res as WorkerErr).error}`);
    }
  }
  assert.equal(okCount, parts.length, `all ${parts.length} parts build via worker`);
});

test('worker: repeated builds with same input are independent (no cross-talk)', () => {
  const { messages, run } = collectWorker();
  run({ type: 'init', catalog: parts });
  const def = map.get('iso4032')!;
  run({ reqId: 10, def, input: {}, matSel: {} });
  const first = messages[0] as WorkerRes;
  messages.length = 0;
  run({ reqId: 11, def, input: {}, matSel: {} });
  const second = messages[0] as WorkerRes;
  assert.equal(second.reqId, 11, 'reqId echoed');
  assert.equal(second.part.triangles, first.part.triangles, 'same input → same triangle count');
});

test('worker: material change reuses cached geometry and returns intact buffers', () => {
  const { messages, run } = collectWorker();
  run({ type: 'init', catalog: parts });
  const def = map.get('iso15_6xxx')!; // подшипник — самая тяжёлая сборка каталога
  run({ reqId: 1, def, input: {}, matSel: {} });
  const slot = Object.keys(def.materials ?? {})[0];
  const alt = def.materials![slot].options.find((o) => o !== def.materials![slot].default)!;
  run({ reqId: 2, def, input: {}, matSel: { [slot]: alt } });
  run({ reqId: 3, def, input: {}, matSel: {} });
  const [a, b, c] = messages as WorkerRes[];
  assert.ok(a.ok && b.ok && c.ok);
  assert.ok(b.ms <= Math.max(5, a.ms / 3), `смена материала без пересборки: ${b.ms} мс против ${a.ms} мс`);
  assert.equal(b.part.triangles, a.part.triangles);
  assert.notEqual(b.part.mass, a.part.mass);
  // буферы третьего ответа целы (кэш не отдал «отсоединённые» массивы), данные идентичны первому
  assert.equal(c.part.meshes.length, a.part.meshes.length);
  assert.deepEqual(Array.from(c.part.meshes[0].pos.slice(0, 30)), Array.from(a.part.meshes[0].pos.slice(0, 30)));
  assert.ok(Math.abs(c.part.mass - a.part.mass) < 1e-9);
});
