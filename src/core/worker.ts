import { makeRegistry } from '@/catalog';
import { buildPart, buildPartCached } from './build';
import { createGeometryCache } from './geocache';
import { checkInputLimits } from './limits';
import type { Registry } from './types';
import type { Val } from './expr';
import type { PartDef } from './types';

/** Протокол воркера: инициализация каталогом один раз, затем запросы сборки. */

export interface WorkerInit {
  type: 'init';
  catalog: PartDef[];
}

export interface WorkerReq {
  reqId: number;
  def: PartDef;
  input: Record<string, Val>;
  matSel: Record<string, string>;
}

export interface SerializedMesh {
  name: string;
  path: string;
  material: string;
  pos: Float32Array;
  nor: Float32Array | null;
  idx: Uint16Array | Uint32Array | null;
  matrix: number[];
  volume: number;
}

export interface WorkerRes {
  reqId: number;
  ok: true;
  ms: number;
  part: {
    def: PartDef;
    meshes: SerializedMesh[];
    bom: ReturnType<typeof buildPart>['bom'];
    mass: number;
    volume: number;
    designation: string;
    scope: Record<string, string | number | boolean>;
    dims: { id: string; label: string; unit: string; value: number }[];
    triangles: number;
  };
}

export interface WorkerErr {
  reqId: number;
  ok: false;
  error: string;
}

/** Каталог и registry, переданные один раз при инициализации. */
let reg: Registry | null = null;
let catalog: PartDef[] = [];
/** Кэш геометрии узлов на всю сессию воркера: смена материала/класса/допуска не пересобирает CSG и резьбу. */
const geoCache = createGeometryCache();

function ensureInit(): Registry {
  if (!reg) {
    reg = makeRegistry(catalog);
  }
  return reg;
}

/**
 * Обработчик сообщений воркера. Вынесена в отдельную функцию, чтобы
 * протокол можно было тестировать без реального Web Worker (Node).
 * `post` — функция отправки ответа (postMessage в реальном воркере).
 */
export function handleWorkerMessage(
  data: WorkerInit | WorkerReq,
  post: (msg: WorkerRes | WorkerErr, transfer?: Transferable[]) => void,
): void {
  if ((data as WorkerInit).type === 'init') {
    catalog = (data as WorkerInit).catalog;
    reg = makeRegistry(catalog);
    geoCache.clear();
    return;
  }
  const { reqId, def, input, matSel } = data as WorkerReq;
  try {
    // Defense-in-depth: лимиты входа — даже если главный поток пропустил
    // проверку, воркер не должен генерировать геометрию для заведомо
    // патологического ввода.
    const limitErrs = checkInputLimits([def]);
    if (limitErrs.length > 0) {
      throw new Error(limitErrs.map((x) => `${x.code}: ${x.message}`).join('; '));
    }
    const t0 = performance.now();
    const built = buildPartCached(def, input, ensureInit(), matSel, geoCache);
    const ms = Math.round(performance.now() - t0);

    const transfer: Transferable[] = [];
    const meshes: SerializedMesh[] = built.meshes.map((m) => {
      const posAttr = m.geometry.getAttribute('position');
      const norAttr = m.geometry.getAttribute('normal');
      const idxAttr = m.geometry.getIndex();

      const pos = new Float32Array(posAttr.array as Float32Array);
      const nor = norAttr ? new Float32Array(norAttr.array as Float32Array) : null;
      const idx = idxAttr
        ? (idxAttr.array instanceof Uint32Array
            ? new Uint32Array(idxAttr.array)
            : new Uint16Array(idxAttr.array))
        : null;

      transfer.push(pos.buffer);
      if (nor) transfer.push(nor.buffer);
      if (idx) transfer.push(idx.buffer);

      // геометрия может жить в geoCache — не освобождаем (в воркере dispose и так без GPU-эффекта)

      return {
        name: m.name,
        path: m.path,
        material: m.material,
        pos,
        nor,
        idx,
        matrix: Array.from(m.matrix.elements),
        volume: m.volume,
      };
    });

    const msg: WorkerRes = {
      reqId,
      ok: true,
      ms,
      part: {
        def: built.def,
        meshes,
        bom: built.bom,
        mass: built.mass,
        volume: built.volume,
        designation: built.designation,
        scope: built.scope,
        dims: built.dims,
        triangles: built.triangles,
      },
    };
    post(msg, transfer);
  } catch (err) {
    const msg: WorkerErr = {
      reqId,
      ok: false,
      error: (err as Error).message || String(err),
    };
    post(msg);
  }
}

if (typeof self !== 'undefined') {
  // Реальный Web Worker: вешаем обработчик на глобальный self.
  // В Node (тесты) `self` не определён — протокол проверяется через
  // handleWorkerMessage напрямую.
  self.onmessage = (e: MessageEvent<WorkerInit | WorkerReq>) => {
    handleWorkerMessage(e.data, (msg, transfer) => {
      if (transfer) (self as unknown as Worker).postMessage(msg, transfer);
      else (self as unknown as Worker).postMessage(msg);
    });
  };
}
