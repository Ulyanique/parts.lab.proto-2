/**
 * Технологические процессы поверхности: высадка, точение, шлифование, накатывание резьбы…
 * По коду процесса вьюер выбирает микрорельеф (риски точения — только на точёных поверхностях,
 * продольные риски — на калиброванном прутке и т. д.), см. `src/render/processLooks.ts`.
 *
 * Порт контракта proto-3 (`arena/cbe7fd77`, `src/engine/geometry/surface`): те же коды и правила
 * разметки, поэтому описания `surface` в JSON совместимы между прототипами.
 *
 * Хранение: атрибут вершин `surface` (Float32, код процесса). Инвариант — у трёх вершин
 * треугольника код одинаков: на границе процессов вершины раздваиваются (`withTriangleCodes`).
 * Атрибут переживает clone/applyMatrix4, объединение (`ensureIndexed`), булево ядро (седьмое
 * свойство вершины manifold) и кэш геометрии, и передаётся из воркера как есть.
 */
import * as THREE from 'three';

/**
 * Коды — часть контракта атрибута `surface`: менять существующие нельзя,
 * новые добавляются только в конец списка. Код 0 — процесс не задан.
 */
export const SURFACE_PROCESSES = [
  'forged', // 1 — холодная или горячая высадка, штамповка в закрытом штампе
  'trimmed', // 2 — обрезка граней шестигранника после высадки
  'turned', // 3 — точение
  'ground', // 4 — шлифование
  'polished', // 5 — полирование, суперфиниш
  'rolled', // 6 — накатывание резьбы
  'tapped', // 7 — нарезание резьбы метчиком
  'drawn', // 8 — калиброванный (тянутый) пруток или проволока
  'stamped', // 9 — поверхность листового проката после вырубки
  'sheared', // 10 — кромка после вырубки или пробивки
  'molded', // 11 — литьё под давлением, формование
  'milled', // 12 — фрезерование
] as const;

export type SurfaceProcess = (typeof SURFACE_PROCESSES)[number];

export const SURFACE_LABELS: Record<SurfaceProcess, string> = {
  forged: 'высадка, штамповка',
  trimmed: 'обрезка граней',
  turned: 'точение',
  ground: 'шлифование',
  polished: 'полирование',
  rolled: 'накатывание резьбы',
  tapped: 'нарезание резьбы метчиком',
  drawn: 'калиброванный пруток',
  stamped: 'листовой прокат',
  sheared: 'вырубка, срез',
  molded: 'формование',
  milled: 'фрезерование',
};

/** Код процесса для атрибута сетки: позиция в списке + 1. */
export function surfaceCode(p: SurfaceProcess): number {
  return SURFACE_PROCESSES.indexOf(p) + 1;
}

/** Процесс по коду; 0 и неизвестные коды — `null`. */
export function surfaceProcess(code: number): SurfaceProcess | null {
  return SURFACE_PROCESSES[code - 1] ?? null;
}

export function isSurfaceProcess(v: unknown): v is SurfaceProcess {
  return typeof v === 'string' && (SURFACE_PROCESSES as readonly string[]).includes(v);
}

/**
 * Процессы для частей тела. Класс треугольника определяется по нормали в собственных
 * координатах узла (ось — Z), то есть до его переноса и поворота:
 * - `end` — торцы, |nz| ≥ 0,95;
 * - `side` — цилиндрические и боковые поверхности, |nz| ≤ 0,05;
 * - `chamfer` — всё между ними: фаски, конусы, торы;
 * - `clip` — грани «под ключ» призмы (плоскости на расстоянии s/2 от оси).
 * Не указанный класс получает `all`, затем прежнюю метку, затем умолчание операции.
 */
export interface SurfaceRules {
  all?: SurfaceProcess;
  end?: SurfaceProcess;
  side?: SurfaceProcess;
  chamfer?: SurfaceProcess;
  clip?: SurfaceProcess;
}

export const SURFACE_CLASSES = ['all', 'end', 'side', 'chamfer', 'clip'] as const;

/** Значение поля `surface` узла JSON: процесс для всего тела или правила по классам. */
export type SurfaceSpec = SurfaceProcess | SurfaceRules;

/** Ошибки описания `surface` (для аудита каталога); пустой список — описание корректно. */
export function surfaceSpecErrors(v: unknown): string[] {
  if (v === undefined) return [];
  if (typeof v === 'string') return isSurfaceProcess(v) ? [] : [`неизвестный процесс «${v}»`];
  if (!v || typeof v !== 'object' || Array.isArray(v)) return ['ожидается имя процесса или объект правил'];
  const out: string[] = [];
  for (const [k, p] of Object.entries(v)) {
    if (!(SURFACE_CLASSES as readonly string[]).includes(k)) out.push(`неизвестный класс граней «${k}»`);
    else if (!isSurfaceProcess(p)) out.push(`${k}: неизвестный процесс «${String(p)}»`);
  }
  return out;
}

export function rulesOf(spec: SurfaceSpec | undefined): SurfaceRules | undefined {
  if (spec === undefined) return undefined;
  return typeof spec === 'string' ? { all: spec } : spec;
}

/** Процессы по умолчанию для операций каталога, если `surface` у узла не задан. */
export function defaultRules(op: string, internalThread = false): SurfaceRules | undefined {
  switch (op) {
    case 'revolve':
    case 'cylinder':
    case 'cone':
      return { all: 'turned' };
    case 'sphere':
      return { all: 'polished' };
    case 'torus':
      return { all: 'molded' };
    case 'box':
    case 'extrude':
    case 'sweepHelix':
      return { all: 'drawn' };
    case 'prism':
      // высадка головки или гайки, затем обрезка граней «под ключ»
      return { all: 'forged', clip: 'trimmed' };
    case 'thread':
      return { all: internalThread ? 'tapped' : 'rolled' };
    default:
      // составные операции (merge, булевы, transform, polar) сохраняют метки операндов
      return undefined;
  }
}

export const SURFACE_ATTR = 'surface';

const END = 0.95;
const SIDE = 0.05;

export interface AssignOptions {
  /** Правила из описания узла (приоритетнее прежних меток). */
  rules?: SurfaceRules;
  /** Умолчание операции — для треугольников без правила и без прежней метки. */
  fallback?: SurfaceRules;
  /** Половина размера «под ключ», если у тела есть грани призмы. */
  clipApothem?: number;
}

/** Код треугольника t по атрибуту `surface` (у всех трёх вершин он одинаков). */
export function triangleCodes(g: THREE.BufferGeometry): Uint8Array | undefined {
  const attr = g.getAttribute(SURFACE_ATTR);
  if (!attr) return undefined;
  const idx = g.index;
  const n = idx ? idx.count / 3 : attr.count / 3;
  const out = new Uint8Array(n);
  for (let t = 0; t < n; t++) {
    // по большинству: устойчиво к единичной вершине с чужим кодом
    const a = Math.round(attr.getX(idx ? idx.getX(3 * t) : 3 * t));
    const b = Math.round(attr.getX(idx ? idx.getX(3 * t + 1) : 3 * t + 1));
    const c = Math.round(attr.getX(idx ? idx.getX(3 * t + 2) : 3 * t + 2));
    out[t] = a === b || a === c ? a : b === c ? b : a;
  }
  return out;
}

/**
 * Геометрия с кодами процессов по треугольникам: вершина, общая для треугольников с разными
 * кодами, раздваивается (позиция, нормаль и UV копируются — затенение не меняется).
 * Вершины с одним кодом не трогаются, поэтому число вершин растёт только на границах процессов.
 */
export function withTriangleCodes(g: THREE.BufferGeometry, codes: Uint8Array): THREE.BufferGeometry {
  const src = g.index ? g : indexed(g);
  const idx = src.index!;
  const nv = src.getAttribute('position').count;
  const first = new Int32Array(nv).fill(-1);
  const extra = new Map<number, number>();
  const remap = new Uint32Array(idx.count);
  const dup: number[] = [];
  for (let k = 0; k < idx.count; k++) {
    const v = idx.getX(k);
    const code = codes[(k / 3) | 0];
    if (first[v] === -1 || first[v] === code) {
      first[v] = code;
      remap[k] = v;
      continue;
    }
    const key = v * 256 + code;
    let id = extra.get(key);
    if (id === undefined) {
      id = nv + dup.length;
      extra.set(key, id);
      dup.push(v);
    }
    remap[k] = id;
  }
  const out = new THREE.BufferGeometry();
  const total = nv + dup.length;
  for (const [name, attr] of Object.entries(src.attributes)) {
    if (name === SURFACE_ATTR) continue;
    const a = attr as THREE.BufferAttribute;
    const size = a.itemSize;
    const arr = new Float32Array(total * size);
    for (let i = 0; i < nv; i++) for (let c = 0; c < size; c++) arr[i * size + c] = a.getComponent(i, c);
    dup.forEach((v, j) => {
      for (let c = 0; c < size; c++) arr[(nv + j) * size + c] = a.getComponent(v, c);
    });
    out.setAttribute(name, new THREE.BufferAttribute(arr, size, a.normalized));
  }
  const surf = new Float32Array(total);
  for (let i = 0; i < nv; i++) surf[i] = Math.max(0, first[i]);
  for (const [key, id] of extra) surf[id] = key % 256;
  out.setAttribute(SURFACE_ATTR, new THREE.BufferAttribute(surf, 1));
  out.setIndex(new THREE.BufferAttribute(remap, 1));
  return out;
}

function indexed(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const out = g.clone();
  const n = out.getAttribute('position').count;
  out.setIndex(
    new THREE.BufferAttribute(
      Uint32Array.from({ length: n }, (_, i) => i),
      1,
    ),
  );
  return out;
}

/**
 * Размечает треугольники кодами процессов. Без правил узла прежние метки (результат csg,
 * объединения) сохраняются, а неразмеченным треугольникам достаётся умолчание операции.
 * Возвращает новую геометрию (исходная может лежать в кэше).
 */
export function assignSurface(g: THREE.BufferGeometry, opts: AssignOptions): THREE.BufferGeometry {
  const prev = triangleCodes(g);
  const { rules, fallback } = opts;
  if (prev && !rules && (!fallback || prev.every((c) => c !== 0))) return g;
  if (!rules && !fallback) return g;
  const pos = g.getAttribute('position');
  const idx = g.index;
  const n = idx ? idx.count / 3 : pos.count / 3;
  const code = (p: SurfaceProcess | undefined) => (p ? surfaceCode(p) : 0);
  const pick = (r: SurfaceRules | undefined, cls: 'end' | 'side' | 'chamfer' | 'clip') =>
    code(r?.[cls] ?? (cls === 'clip' ? (r?.side ?? r?.all) : r?.all));
  const classes = ['end', 'side', 'chamfer', 'clip'] as const;
  const byRule = classes.map((c) => pick(rules, c));
  const byDefault = classes.map((c) => pick(fallback, c));
  const ap = opts.clipApothem;
  const tol = ap !== undefined ? 1e-3 * Math.max(1, ap) : 0;
  const tags = new Uint8Array(n);
  for (let t = 0; t < n; t++) {
    const a = idx ? idx.getX(3 * t) : 3 * t,
      b = idx ? idx.getX(3 * t + 1) : 3 * t + 1,
      c = idx ? idx.getX(3 * t + 2) : 3 * t + 2;
    const ax = pos.getX(a),
      ay = pos.getY(a),
      az = pos.getZ(a);
    const ux = pos.getX(b) - ax,
      uy = pos.getY(b) - ay,
      uz = pos.getZ(b) - az;
    const vx = pos.getX(c) - ax,
      vy = pos.getY(c) - ay,
      vz = pos.getZ(c) - az;
    const nx = uy * vz - uz * vy,
      ny = uz * vx - ux * vz,
      nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    const z = Math.abs(nz) / len;
    let cls: 0 | 1 | 2 | 3;
    if (ap !== undefined && z < 1e-3) {
      const cx = (ax + pos.getX(b) + pos.getX(c)) / 3,
        cy = (ay + pos.getY(b) + pos.getY(c)) / 3;
      const h = Math.hypot(nx, ny) || 1;
      cls = Math.abs((cx * nx + cy * ny) / h - ap) < tol ? 3 : 1;
    } else cls = z >= END ? 0 : z <= SIDE ? 1 : 2;
    tags[t] = byRule[cls] || prev?.[t] || byDefault[cls];
  }
  return withTriangleCodes(g, tags);
}
