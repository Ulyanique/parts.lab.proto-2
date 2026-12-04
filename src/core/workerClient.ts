import * as THREE from 'three';
import type { Val } from './expr';
import type { BuiltMesh, BuiltPart, PartDef } from './types';
import type { WorkerErr, WorkerInit, WorkerReq, WorkerRes } from './worker';

let worker: Worker | null = null;
let nextReqId = 1;
/** Каталог передан в воркер один раз при инициализации — не в каждом запросе. */
let workerCatalog: PartDef[] | null = null;
const pending = new Map<number, {
  resolve: (res: { part: BuiltPart; ms: number }) => void;
  reject: (err: Error) => void;
}>();

function createWorker(): Worker {
  const w = new Worker(new URL('./worker-entry.ts', import.meta.url), { type: 'module' });
  w.onmessage = (e: MessageEvent<WorkerRes | WorkerErr>) => {
    const data = e.data;
    const entry = pending.get(data.reqId);
    if (!entry) return; // уже отменённый/устаревший запрос — пропускаем
    pending.delete(data.reqId);
    if (!data.ok) {
      entry.reject(new Error(data.error));
      return;
    }
    const meshes: BuiltMesh[] = data.part.meshes.map((m) => {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(m.pos, 3));
      if (m.nor) geometry.setAttribute('normal', new THREE.BufferAttribute(m.nor, 3));
      if (m.surf) geometry.setAttribute('surface', new THREE.BufferAttribute(m.surf, 1));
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
  w.onerror = (err) => {
    for (const [, entry] of pending) {
      entry.reject(new Error(err.message || 'Worker error'));
    }
    pending.clear();
    w.terminate();
    if (worker === w) {
      worker = null;
      workerCatalog = null;
    }
  };
  return w;
}

function getWorker(catalog: PartDef[]): Worker | null {
  if (typeof Worker === 'undefined') return null;
  if (!worker) {
    worker = createWorker();
    // каталог передаётся один раз — при создании воркера
    const init: WorkerInit = { type: 'init', catalog };
    worker.postMessage(init);
    workerCatalog = catalog;
    return worker;
  }
  if (workerCatalog !== catalog) {
    // каталог изменился (импорт JSON) — перезагружаем воркер с новым каталогом
    worker.terminate();
    worker = createWorker();
    const init: WorkerInit = { type: 'init', catalog };
    worker.postMessage(init);
    workerCatalog = catalog;
  }
  return worker;
}

export async function buildPartAsync(
  def: PartDef,
  input: Record<string, Val>,
  catalog: PartDef[],
  matSel: Record<string, string>,
): Promise<{ part: BuiltPart; ms: number }> {
  const w = getWorker(catalog);
  // Сборка идёт только в воркере: там живёт булево ядро (WASM) и кэш геометрии. Web Workers есть
  // во всех поддерживаемых браузерах; без них — понятная ошибка вместо второй копии ядра в главном потоке.
  if (!w) throw new Error('Браузер не поддерживает Web Workers — сборка детали невозможна');
  const reqId = nextReqId++;
  // Каталог уже в воркере — в запросе передаём только определение и параметры.
  const req: WorkerReq = { reqId, def, input, matSel };
  return new Promise((resolve, reject) => {
    pending.set(reqId, { resolve, reject });
    w.postMessage(req);
  });
}
