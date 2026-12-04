import type * as THREE from 'three';
import type { Scope } from './expr';

/**
 * Кэш геометрии узлов (идея — recolor из proto-4, arena/7dce8045: смена материала не пересобирает CSG/резьбу).
 *
 * Обобщение: ключ — сам узел геометрии + значения ТОЛЬКО тех переменных области, на которые узел
 * ссылается в своих выражениях, + сегментация N. Поэтому без пересборки обходятся не только смена
 * материала, но и любые параметры, не влияющие на форму (класс прочности, поле допуска, стандарт
 * с тем же размером). Если узел ссылается на `mat_<slot>`, материал автоматически входит в ключ.
 *
 * Геометрия в кэше считается неизменяемой: потребители копируют буферы (воркер) или только читают их.
 */

const ID = /[A-Za-z_][A-Za-z0-9_]*/g;

/** Все идентификаторы, встречающиеся в строковых полях узла (с запасом: лишние лишь сужают попадания). */
export function nodeIdentifiers(node: unknown, out: Set<string> = new Set()): Set<string> {
  if (typeof node === 'string') {
    for (const m of node.match(ID) ?? []) out.add(m);
  } else if (Array.isArray(node)) {
    for (const x of node) nodeIdentifiers(x, out);
  } else if (node && typeof node === 'object') {
    for (const v of Object.values(node)) nodeIdentifiers(v, out);
  }
  return out;
}

/** Ключ кэша узла в данной области. `null` — узел нельзя кэшировать (нестабильное значение в области). */
export function nodeKey(node: unknown, scope: Scope, N: number): string | null {
  const json = JSON.stringify(node);
  const deps: string[] = [];
  for (const id of [...nodeIdentifiers(node)].sort()) {
    if (!(id in scope)) continue;
    const v = scope[id];
    if (typeof v === 'number' && !Number.isFinite(v)) return null;
    deps.push(`${id}=${typeof v}:${String(v)}`);
  }
  return `${N}|${json}|${deps.join(',')}`;
}

export interface GeometryCache {
  get(key: string): THREE.BufferGeometry | undefined;
  set(key: string, g: THREE.BufferGeometry): void;
  readonly size: number;
  stats: { hits: number; misses: number };
  clear(): void;
}

/**
 * LRU-кэш с ограничением по числу узлов и суммарному числу вершин (защита памяти воркера:
 * подшипник 6205 — ~80 тыс. треугольников).
 */
export function createGeometryCache(maxEntries = 96, maxVertices = 3_000_000): GeometryCache {
  const map = new Map<string, THREE.BufferGeometry>();
  let vertices = 0;
  const count = (g: THREE.BufferGeometry) => g.getAttribute('position')?.count ?? 0;
  const stats = { hits: 0, misses: 0 };
  return {
    stats,
    get size() {
      return map.size;
    },
    get(key) {
      const g = map.get(key);
      if (!g) {
        stats.misses++;
        return undefined;
      }
      map.delete(key); // LRU: в конец
      map.set(key, g);
      stats.hits++;
      return g;
    },
    set(key, g) {
      const old = map.get(key);
      if (old) {
        vertices -= count(old);
        map.delete(key);
      }
      map.set(key, g);
      vertices += count(g);
      while (map.size > 1 && (map.size > maxEntries || vertices > maxVertices)) {
        const [k, v] = map.entries().next().value as [string, THREE.BufferGeometry];
        map.delete(k);
        vertices -= count(v);
      }
    },
    clear() {
      map.clear();
      vertices = 0;
      stats.hits = 0;
      stats.misses = 0;
    },
  };
}
