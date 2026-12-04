import type * as THREE from 'three';

/**
 * Аудит топологии треугольной сетки по общей семантике экосистемы parts.lab
 * (`parts.lab.topology-fixtures/v1`: proto-4 arena/7dce8045 01e0a92 → proto-3 arena/cbe7fd77).
 * Чистая функция над массивами — без three.js, пригодна для воркера, Node и соседних репозиториев.
 *
 * Семантика (ребро — неориентированная пара вершин; вырожденные и некорректные треугольники в рёбра не входят):
 * - `openEdges` — рёбра с одной гранью (дыра в оболочке);
 * - `nonManifoldEdges` — рёбра с тремя и более гранями;
 * - `inconsistentWindingEdges` — рёбра с двумя гранями, обходящими ребро в одном направлении
 *   (перевёрнутая грань — ошибка ориентации, а НЕ дыра);
 * - `degenerate` — повторяющиеся вершины (после сварки) или нулевая площадь;
 * - `duplicateTriangles` — повтор того же набора вершин;
 * - `invalid` — индекс вне диапазона, нецелый индекс или нечисловая координата.
 */
export interface TopologyReport {
  triangles: number;
  edges: number;
  openEdges: number;
  nonManifoldEdges: number;
  inconsistentWindingEdges: number;
  degenerate: number;
  duplicateTriangles: number;
  invalid: number;
}

export interface TopologyOptions {
  /**
   * Сварка вершин по позиции с шагом `weld` (мм) перед аудитом. По умолчанию — без сварки
   * (аудит по индексам). Для сеток с разрезанными по нормалям вершинами нужна сварка.
   */
  weld?: number;
}

/** Относительный порог нулевой площади: |a×b| ≤ ε·L², L — длина наибольшего ребра. */
const AREA_EPS = 1e-12;

export function auditMeshData(
  positions: ArrayLike<number>,
  indices: ArrayLike<number> | null,
  opts: TopologyOptions = {},
): TopologyReport {
  const nv = Math.floor(positions.length / 3);
  const idx = indices ?? Array.from({ length: nv }, (_, i) => i);
  const nt = Math.floor(idx.length / 3);

  // канонический номер вершины (сварка по квантованной позиции); числовой хэш ячейки с проверкой
  // равенства — без строковых ключей (аудит вызывается на каждой булевой операции)
  let canon: (i: number) => number = (i) => i;
  if (opts.weld && opts.weld > 0) {
    const q = 1 / opts.weld;
    const buckets = new Map<number, number[]>();
    const cells: number[] = [];
    const cache = new Int32Array(nv).fill(-1);
    canon = (i) => {
      if (cache[i] >= 0) return cache[i];
      const ix = Math.round(positions[i * 3] * q),
        iy = Math.round(positions[i * 3 + 1] * q),
        iz = Math.round(positions[i * 3 + 2] * q);
      const h = Math.imul(ix | 0, 73856093) ^ Math.imul(iy | 0, 19349663) ^ Math.imul(iz | 0, 83492791);
      let list = buckets.get(h);
      if (!list) buckets.set(h, (list = []));
      for (const id of list) {
        if (cells[id * 3] === ix && cells[id * 3 + 1] === iy && cells[id * 3 + 2] === iz) return (cache[i] = id);
      }
      const id = cells.length / 3;
      cells.push(ix, iy, iz);
      list.push(id);
      return (cache[i] = id);
    };
  }

  const finite = (i: number) =>
    Number.isFinite(positions[i * 3]) && Number.isFinite(positions[i * 3 + 1]) && Number.isFinite(positions[i * 3 + 2]);
  const valid = (i: number) => Number.isInteger(i) && i >= 0 && i < nv && finite(i);

  // ребро (min,max), ключ min·nv + max → число граней + 65536 · число обходов в направлении min→max
  const edges = new Map<number, number>();
  const addEdge = (u: number, v: number) => {
    const k = u < v ? u * nv + v : v * nv + u;
    edges.set(k, (edges.get(k) ?? 0) + 1 + (u < v ? 65536 : 0));
  };
  // повтор треугольника: (lo·nv + mid) → hi для упорядоченной тройки; редкие совпадения пары — в строковый набор
  const triFirst = new Map<number, number>();
  const triMore = new Set<string>();
  let degenerate = 0,
    duplicateTriangles = 0,
    invalid = 0;

  for (let t = 0; t < nt; t++) {
    const i0 = idx[t * 3],
      i1 = idx[t * 3 + 1],
      i2 = idx[t * 3 + 2];
    if (!valid(i0) || !valid(i1) || !valid(i2)) {
      invalid++;
      continue;
    }
    const a = canon(i0),
      b = canon(i1),
      c = canon(i2);
    if (a === b || b === c || a === c) {
      degenerate++;
      continue;
    }
    // площадь — по исходным координатам
    const ux = positions[i1 * 3] - positions[i0 * 3],
      uy = positions[i1 * 3 + 1] - positions[i0 * 3 + 1],
      uz = positions[i1 * 3 + 2] - positions[i0 * 3 + 2];
    const vx = positions[i2 * 3] - positions[i0 * 3],
      vy = positions[i2 * 3 + 1] - positions[i0 * 3 + 1],
      vz = positions[i2 * 3 + 2] - positions[i0 * 3 + 2];
    const cx = uy * vz - uz * vy,
      cy = uz * vx - ux * vz,
      cz = ux * vy - uy * vx;
    const wx = vx - ux,
      wy = vy - uy,
      wz = vz - uz;
    const L2 = Math.max(ux * ux + uy * uy + uz * uz, vx * vx + vy * vy + vz * vz, wx * wx + wy * wy + wz * wz);
    if (Math.hypot(cx, cy, cz) <= AREA_EPS * L2) {
      degenerate++;
      continue;
    }

    const lo = Math.min(a, b, c),
      hi = Math.max(a, b, c),
      mid = a + b + c - lo - hi;
    const k1 = lo * nv + mid;
    const prev = triFirst.get(k1);
    if (prev === undefined) triFirst.set(k1, hi);
    else if (prev === hi) duplicateTriangles++;
    else {
      const tk = `${lo},${mid},${hi}`;
      if (triMore.has(tk)) duplicateTriangles++;
      else triMore.add(tk);
    }

    addEdge(a, b);
    addEdge(b, c);
    addEdge(c, a);
  }

  let openEdges = 0,
    nonManifoldEdges = 0,
    inconsistentWindingEdges = 0;
  for (const packed of edges.values()) {
    const n = packed & 0xffff,
      fwd = packed >>> 16;
    if (n === 1) openEdges++;
    else if (n > 2) nonManifoldEdges++;
    else if (fwd !== 1) inconsistentWindingEdges++; // две грани, одно направление обхода
  }
  return {
    triangles: nt,
    edges: edges.size,
    openEdges,
    nonManifoldEdges,
    inconsistentWindingEdges,
    degenerate,
    duplicateTriangles,
    invalid,
  };
}

/** Аудит BufferGeometry (позиции + индекс, если есть). */
export function auditGeometry(g: THREE.BufferGeometry, opts?: TopologyOptions): TopologyReport {
  const pos = g.getAttribute('position');
  return auditMeshData(pos.array as ArrayLike<number>, g.index ? (g.index.array as ArrayLike<number>) : null, opts);
}

/** Замкнутая ориентированная оболочка: без дыр, ветвлений, ошибок ориентации, вырожденных и некорректных граней. */
export function isClosedSolid(r: TopologyReport): boolean {
  return (
    r.openEdges === 0 &&
    r.nonManifoldEdges === 0 &&
    r.inconsistentWindingEdges === 0 &&
    r.degenerate === 0 &&
    r.duplicateTriangles === 0 &&
    r.invalid === 0
  );
}

/**
 * Число связных оболочек (компонент по общим вершинам после сварки с шагом `weld`, мм).
 * Замкнутость (isClosedSolid) не исключает распада: сепаратор, перерезанный карманами, — несколько
 * замкнутых кусков в одной сетке. Отдельная функция, а не поле TopologyReport: отчёт — общий
 * формат `topology-fixtures/v1` с соседними репозиториями.
 */
export function countShells(positions: ArrayLike<number>, indices: ArrayLike<number> | null, weld = 1e-5): number {
  const nv = Math.floor(positions.length / 3);
  const idx = indices ?? Array.from({ length: nv }, (_, i) => i);
  const q = 1 / weld;
  const key = new Map<string, number>();
  const canon = new Int32Array(nv);
  for (let i = 0; i < nv; i++) {
    const k = `${Math.round(positions[i * 3] * q)},${Math.round(positions[i * 3 + 1] * q)},${Math.round(positions[i * 3 + 2] * q)}`;
    let c = key.get(k);
    if (c === undefined) key.set(k, (c = key.size));
    canon[i] = c;
  }
  const parent = Int32Array.from({ length: key.size }, (_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) x = parent[x] = parent[parent[x]];
    return x;
  };
  const used = new Uint8Array(key.size);
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = find(canon[idx[t]]), b = find(canon[idx[t + 1]]), c = find(canon[idx[t + 2]]);
    used[canon[idx[t]]] = used[canon[idx[t + 1]]] = used[canon[idx[t + 2]]] = 1;
    parent[b] = a;
    parent[find(c)] = a;
  }
  let shells = 0;
  for (let i = 0; i < key.size; i++) if (used[i] && find(i) === i) shells++;
  return shells;
}
