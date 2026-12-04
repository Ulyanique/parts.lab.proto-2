/**
 * Булево ядро: manifold-3d (WASM). Гарантирует замкнутый ориентированный результат —
 * в отличие от three-bvh-csg, который оставлял open/non-manifold рёбра на стыках головок
 * винтов и окон сепараторов. Порт интерфейса BooleanKernel экосистемы
 * (proto-3 arena/cbe7fd77, proto-4 arena/7dce8045 `src/engine/boolean/manifold.ts`).
 *
 * Ядро загружается асинхронно один раз (`initBooleanKernel`), после чего операции синхронны —
 * сборка детали остаётся синхронной функцией. WASM ядро находит само (в Node — рядом с модулем,
 * в воркере — встроенный vite ассет); `wasmBinary` — для окружений с собственной загрузкой.
 */
import * as THREE from 'three';
import Module, { type Manifold, type ManifoldToplevel } from 'manifold-3d';
import { auditMeshData, isClosedSolid } from './topology';
import { SURFACE_ATTR, triangleCodes, withTriangleCodes } from './surface';

export type BooleanOp = 'union' | 'subtract' | 'intersect';

let wasm: ManifoldToplevel | null = null;
let loading: Promise<void> | null = null;

/**
 * Загрузка WASM. Повторные вызовы возвращают тот же промис; после ошибки можно повторить.
 * `wasmBinary` — готовые байты модуля (браузер/воркер); без него ядро в Node находит WASM само.
 */
export function initBooleanKernel(opts: { wasmBinary?: ArrayBuffer } = {}): Promise<void> {
  if (wasm) return Promise.resolve();
  const config = opts.wasmBinary
    ? ({ wasmBinary: opts.wasmBinary } as unknown as Parameters<typeof Module>[0])
    : undefined;
  loading ??= Module(config).then(
    (m) => {
      m.setup();
      wasm = m;
    },
    (e: unknown) => {
      loading = null;
      throw new Error(`Не удалось загрузить булево ядро manifold-3d: ${(e as Error).message ?? e}`, { cause: e });
    },
  );
  return loading;
}

export function booleanKernelReady(): boolean {
  return wasm !== null;
}

/**
 * Каналы вершины во входе/выходе ядра: x y z nx ny nz s, где s — код процесса поверхности
 * (src/core/surface.ts). Внутри исходного треугольника s постоянен, поэтому и у новых вершин
 * на линии пересечения код точный — каждый треугольник результата наследует код своего операнда.
 */
const NUM_PROP = 7;
/** Восемь ULP Float32 на единичном масштабе (proto-4 `src/engine/boolean/manifold.ts`). */
const FLOAT32_REL_TOL = 2 ** -20;
const MAX_TOL_MM = 1e-3;

function toManifold(w: ManifoldToplevel, g: THREE.BufferGeometry, owned: Manifold[], label: string): Manifold {
  const pos = g.getAttribute('position');
  const nor = g.getAttribute('normal');
  const surf = g.getAttribute(SURFACE_ATTR);
  const nv = pos.count;
  const vp = new Float32Array(nv * NUM_PROP);
  for (let i = 0; i < nv; i++) {
    const o = i * NUM_PROP;
    vp[o] = pos.getX(i);
    vp[o + 1] = pos.getY(i);
    vp[o + 2] = pos.getZ(i);
    if (nor) {
      vp[o + 3] = nor.getX(i);
      vp[o + 4] = nor.getY(i);
      vp[o + 5] = nor.getZ(i);
    }
    if (surf) vp[o + 6] = surf.getX(i);
  }
  const tri = g.index
    ? Uint32Array.from(g.index.array as ArrayLike<number>)
    : Uint32Array.from({ length: nv }, (_, i) => i);
  const mesh = new w.Mesh({ numProp: NUM_PROP, vertProperties: vp, triVerts: tri });
  // вершины, разрезанные по нормалям (острые кромки), — одна вершина многообразия
  mesh.merge();
  let solid: Manifold;
  try {
    solid = new w.Manifold(mesh);
  } catch (e) {
    throw new Error(`CSG: ${label} — не замкнутое ориентированное тело (${(e as Error).message ?? e})`, { cause: e });
  }
  owned.push(solid);
  const st = solid.status();
  if (st !== 'NoError') throw new Error(`CSG: ${label} — не замкнутое ориентированное тело (${st})`);
  return solid;
}

/**
 * Булева операция над замкнутыми телами. Операнды обязаны быть замкнутыми ориентированными
 * сетками (все примитивы ядра такие); иначе — понятная ошибка, а не «дырявый» результат.
 * Нормали входа интерполируются; у вычитаемых тел ядро само разворачивает их наружу.
 */
export function booleanOp(op: BooleanOp, a: THREE.BufferGeometry, bs: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const w = wasm;
  if (!w) throw new Error('Булево ядро не загружено: вызовите initBooleanKernel() до сборки детали');
  const owned: Manifold[] = [];
  try {
    let cur = toManifold(w, a, owned, 'операнд 1');
    const method = op === 'union' ? 'union' : op === 'subtract' ? 'difference' : 'intersection';
    bs.forEach((b, i) => {
      cur = w.Manifold[method](cur, toManifold(w, b, owned, `операнд ${i + 2}`));
      owned.push(cur);
    });
    const st = cur.status();
    if (st !== 'NoError') throw new Error(`CSG ${op}: ${st}`);
    // пустой результат (пересечение непересекающихся тел) — пустая геометрия; без этой ветки
    // габарит пустого тела бесконечен и ниже выдавалась ложная ошибка «модель слишком велика»
    if (cur.isEmpty()) {
      const empty = new THREE.BufferGeometry();
      empty.setAttribute('position', new THREE.Float32BufferAttribute([], 3));
      empty.setIndex([]);
      return empty;
    }
    // ядро считает в double, а MeshGL хранит Float32: вершины ближе 8 ULP Float32 (proto-4:
    // scale·2⁻²⁰, не грубее 1 мкм) — одна вершина. Сначала упрощение в ядре, затем снап на выходе.
    const bb = cur.boundingBox();
    const scale = Math.max(1, ...bb.min.map(Math.abs), ...bb.max.map(Math.abs));
    const tol = scale * FLOAT32_REL_TOL;
    if (tol > MAX_TOL_MM)
      throw new Error(`CSG ${op}: модель слишком велика для точности Float32 (${scale.toFixed(0)} мм)`);
    cur = cur.simplify(tol);
    owned.push(cur);
    // getMesh(normalIdx) в manifold-3d 3.5.5 падает (memory access out of bounds) на многосвязных
    // вычитаемых телах — разворачиваем нормали сами по флагу backside каждого прогона треугольников
    const mesh = cur.getMesh();
    const nv = mesh.numVert;
    const np = mesh.numProp;
    const vp = mesh.vertProperties;
    const flip = new Uint8Array(nv);
    for (let r = 0; r < mesh.numRun; r++) {
      if (!mesh.backside(r)) continue;
      for (let t = mesh.runIndex[r]; t < mesh.runIndex[r + 1]; t++) flip[mesh.triVerts[t]] = 1;
    }
    const p = new Float32Array(nv * 3);
    const n = new Float32Array(nv * 3);
    const s = new Float32Array(nv);
    for (let i = 0; i < nv; i++) {
      const o = i * np;
      p[i * 3] = vp[o];
      p[i * 3 + 1] = vp[o + 1];
      p[i * 3 + 2] = vp[o + 2];
      const sign = flip[i] ? -1 : 1;
      const nx = vp[o + 3],
        ny = vp[o + 4],
        nz = vp[o + 5];
      const l = (Math.hypot(nx, ny, nz) || 1) * sign;
      s[i] = Math.round(vp[o + 6]);
      n[i * 3] = nx / l;
      n[i * 3 + 1] = ny / l;
      n[i * 3 + 2] = nz / l;
    }
    const { tri, topo } = collapseShortEdges(p, mesh.triVerts, mesh.mergeFromVert, mesh.mergeToVert, tol);

    // контроль качества: результат ядра должен быть замкнутым телом (аудит по топологическим индексам)
    const audit = auditMeshData(p, topo);
    if (tri.length > 0 && !isClosedSolid(audit))
      throw new Error(`CSG ${op}: результат не замкнут ${JSON.stringify(audit)}`);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(n, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(nv * 2), 2));
    g.setAttribute(SURFACE_ATTR, new THREE.BufferAttribute(s, 1));
    g.setIndex(new THREE.BufferAttribute(tri, 1));
    // инвариант «один код на треугольник»: если упрощение ядра свело вершины с разными кодами,
    // треугольник получает код большинства, а вершина раздваивается
    const codes = triangleCodes(g)!;
    for (let t = 0; t < codes.length; t++) {
      const c = codes[t];
      if (s[tri[3 * t]] !== c || s[tri[3 * t + 1]] !== c || s[tri[3 * t + 2]] !== c) return withTriangleCodes(g, codes);
    }
    return g;
  } finally {
    for (const s of owned) s.delete();
  }
}

/**
 * Объём общей части двух замкнутых тел, мм³ — для проверки врезаний в сборках (core/interference).
 * Считается в ядре (double) без выгрузки сетки: по касающимся граням пересечение — «щепки» хорды,
 * и их Float32-сетка не обязана быть замкнутой, а объём от этого не зависит.
 */
export function intersectionVolume(a: THREE.BufferGeometry, b: THREE.BufferGeometry): number {
  const w = wasm;
  if (!w) throw new Error('Булево ядро не загружено: вызовите initBooleanKernel()');
  const owned: Manifold[] = [];
  try {
    const x = w.Manifold.intersection(toManifold(w, a, owned, 'тело A'), toManifold(w, b, owned, 'тело B'));
    owned.push(x);
    return x.isEmpty() ? 0 : Math.abs(x.volume());
  } finally {
    for (const m of owned) m.delete();
  }
}

/**
 * Схлопывание рёбер короче `tol` после границы Float32 (по мотивам proto-4 `compactMesh`, но без
 * пространственного хэша): вершины многообразия (по векторам слияния ядра) объединяются вдоль
 * коротких рёбер, их позиции снапаются к представителю (смещение ≤ tol), треугольники с двумя
 * вершинами одного кластера удаляются. Дыры не заполняются — остальные дефекты видит аудит.
 * Мутирует `p`. Возвращает индексы вершин-свойств (нормали острых кромок сохраняются) и
 * топологические индексы (представитель кластера) для аудита.
 */
export function collapseShortEdges(
  p: Float32Array,
  triVerts: ArrayLike<number>,
  mergeFrom: ArrayLike<number> | undefined,
  mergeTo: ArrayLike<number> | undefined,
  tol: number,
): { tri: Uint32Array; topo: Uint32Array } {
  const nv = p.length / 3;
  const parent = new Int32Array(nv);
  for (let i = 0; i < nv; i++) parent[i] = i;
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const unite = (a: number, b: number) => {
    const ra = find(a),
      rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };
  if (mergeFrom && mergeTo) for (let k = 0; k < mergeFrom.length; k++) unite(mergeFrom[k], mergeTo[k]);
  const tol2 = tol * tol;
  const d2 = (a: number, b: number) => {
    const x = p[a * 3] - p[b * 3],
      y = p[a * 3 + 1] - p[b * 3 + 1],
      z = p[a * 3 + 2] - p[b * 3 + 2];
    return x * x + y * y + z * z;
  };
  for (let t = 0; t < triVerts.length; t += 3) {
    const a = triVerts[t],
      b = triVerts[t + 1],
      c = triVerts[t + 2];
    if (d2(a, b) <= tol2) unite(a, b);
    if (d2(b, c) <= tol2) unite(b, c);
    if (d2(c, a) <= tol2) unite(c, a);
  }
  for (let i = 0; i < nv; i++) {
    const r = find(i);
    if (r !== i) {
      p[i * 3] = p[r * 3];
      p[i * 3 + 1] = p[r * 3 + 1];
      p[i * 3 + 2] = p[r * 3 + 2];
    }
  }
  const tri: number[] = [],
    topo: number[] = [];
  for (let t = 0; t < triVerts.length; t += 3) {
    const a = triVerts[t],
      b = triVerts[t + 1],
      c = triVerts[t + 2];
    const ra = find(a),
      rb = find(b),
      rc = find(c);
    if (ra === rb || rb === rc || ra === rc) continue;
    tri.push(a, b, c);
    topo.push(ra, rb, rc);
  }
  return { tri: Uint32Array.from(tri), topo: Uint32Array.from(topo) };
}
