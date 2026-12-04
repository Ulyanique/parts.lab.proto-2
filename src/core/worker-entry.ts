/**
 * Точка входа Web Worker. Протокол и обработчик — в `worker.ts` (тестируется в Node без воркера);
 * здесь — только загрузка булева ядра и привязка к `self`.
 */
import { initBooleanKernel } from './boolean';
import { handleWorkerMessage, type WorkerErr, type WorkerInit, type WorkerReq, type WorkerRes } from './worker';

// Ядро (WASM) грузится один раз при старте; сообщения, пришедшие раньше, обрабатываются после
// загрузки в исходном порядке (цепочка промисов). WASM находит сам manifold-3d
// (`new URL('manifold.wasm', import.meta.url)`), vite встраивает его в бандл воркера — без CDN.
const ready = initBooleanKernel();
// ошибка загрузки сообщается в ответ на каждый запрос (ниже), а не как необработанное отклонение
ready.catch(() => undefined);
const post = (msg: WorkerRes | WorkerErr, transfer?: Transferable[]) => {
  if (transfer) (self as unknown as Worker).postMessage(msg, transfer);
  else (self as unknown as Worker).postMessage(msg);
};
self.onmessage = (e: MessageEvent<WorkerInit | WorkerReq>) => {
  void ready.then(
    () => handleWorkerMessage(e.data, post),
    (err: unknown) => {
      const req = e.data as WorkerReq;
      if (typeof req.reqId === 'number')
        post({ reqId: req.reqId, ok: false, error: (err as Error).message || String(err) });
    },
  );
};
