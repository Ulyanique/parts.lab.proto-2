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

  // канонический номер вершины (сварка по квантованной позиции)
  let canon: (i: number) => number = (i) => i;
  if (opts.weld && opts.weld > 0) {
    const q = 1 / opts.weld;
    const ids = new Map<string, number>();
    const cache = new Int32Array(nv).fill(-1);
    canon = (i) => {
      if (cache[i] >= 0) return cache[i];
      const k = `${Math.round(positions[i * 3] * q)},${Math.round(positions[i * 3 + 1] * q)},${Math.round(positions[i * 3 + 2] * q)}`;
      let id = ids.get(k);
      if (id === undefined) {
        id = ids.size;
        ids.set(k, id);
      }
      cache[i] = id;
      return id;
    };
  }

  const finite = (i: number) =>
    Number.isFinite(positions[i * 3]) && Number.isFinite(positions[i * 3 + 1]) && Number.isFinite(positions[i * 3 + 2]);
  const valid = (i: number) => Number.isInteger(i) && i >= 0 && i < nv && finite(i);

  // ребро → [число граней, число обходов в направлении min→max]
  const edges = new Map<string, [number, number]>();
  const seen = new Set<string>();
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

    const tk = [a, b, c].sort((x, y) => x - y).join(',');
    if (seen.has(tk)) duplicateTriangles++;
    else seen.add(tk);

    for (const [u, v] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      const k = u < v ? `${u},${v}` : `${v},${u}`;
      const e = edges.get(k);
      if (e) {
        e[0]++;
        if (u < v) e[1]++;
      } else edges.set(k, [1, u < v ? 1 : 0]);
    }
  }

  let openEdges = 0,
    nonManifoldEdges = 0,
    inconsistentWindingEdges = 0;
  for (const [n, fwd] of edges.values()) {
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
