import * as THREE from 'three';
import { makeRegistry } from '@/catalog';
import { buildPart } from './build';
import type { Val } from './expr';
import type { BuiltMesh, BuiltPart, PartDef } from './types';
import type { WorkerErr, WorkerReq, WorkerRes } from './worker';

let worker: Worker | null = null;
let nextReqId = 1;
const pending = new Map<number, {
  resolve: (res: { part: BuiltPart; ms: number }) => void;
  reject: (err: Error) => void;
}>();

function getWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  if (!worker) {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<WorkerRes | WorkerErr>) => {
      const data = e.data;
      const entry = pending.get(data.reqId);
      if (!entry) return;
      pending.delete(data.reqId);
      if (!data.ok) {
        entry.reject(new Error(data.error));
        return;
      }
      const meshes: BuiltMesh[] = data.part.meshes.map((m) => {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(m.pos, 3));
        if (m.nor) geometry.setAttribute('normal', new THREE.BufferAttribute(m.nor, 3));
        if (m.idx) geometry.setIndex(new THREE.BufferAttribute(m.idx, 1));
        const matrix = new THREE.Matrix4().fromArray(m.matrix);
        return {
          name: m.name,
          path: m.path,
          material: m.material,
          geometry,
          matrix,
          volume: m.volume,
        };
      });
      entry.resolve({
        ms: data.ms,
        part: { ...data.part, meshes },
      });
    };
    worker.onerror = (err) => {
      for (const [, entry] of pending) {
        entry.reject(new Error(err.message || 'Worker error'));
      }
      pending.clear();
      worker?.terminate();
      worker = null;
    };
  }
  return worker;
}

export async function buildPartAsync(
  def: PartDef,
  input: Record<string, Val>,
  catalog: PartDef[],
  matSel: Record<string, string>,
): Promise<{ part: BuiltPart; ms: number }> {
  const w = getWorker();
  if (!w) {
    const t0 = performance.now();
    const part = buildPart(def, input, makeRegistry(catalog), matSel);
    return { part, ms: Math.round(performance.now() - t0) };
  }
  const reqId = nextReqId++;
  return new Promise((resolve, reject) => {
    pending.set(reqId, { resolve, reject });
    const req: WorkerReq = { reqId, def, input, catalog, matSel };
    w.postMessage(req);
  });
}
