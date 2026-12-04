/**
 * Геометрическое ядро: параметрические примитивы, из которых JSON-генератор собирает детали.
 * Система координат — CAD: ось детали Z, единицы — миллиметры.
 * Все примитивы возвращают замкнутые (или замыкаемые в сумме) оболочки с корректными нормалями.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { booleanOp } from './boolean';

export const TAU = Math.PI * 2;
const DEG = Math.PI / 180;

/* ───────────────────────── билдер сетки ───────────────────────── */

export class GB {
  pos: number[] = [];
  nor: number[] = [];
  uv: number[] = [];
  idx: number[] = [];

  v(x: number, y: number, z: number, nx: number, ny: number, nz: number, u = 0, w = 0): number {
    const l = Math.hypot(nx, ny, nz) || 1;
    this.pos.push(x, y, z);
    this.nor.push(nx / l, ny / l, nz / l);
    this.uv.push(u, w);
    return this.pos.length / 3 - 1;
  }

  tri(a: number, b: number, c: number) {
    const p = this.pos;
    const ax = p[b * 3] - p[a * 3], ay = p[b * 3 + 1] - p[a * 3 + 1], az = p[b * 3 + 2] - p[a * 3 + 2];
    const bx = p[c * 3] - p[a * 3], by = p[c * 3 + 1] - p[a * 3 + 1], bz = p[c * 3 + 2] - p[a * 3 + 2];
    const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
    if (cx * cx + cy * cy + cz * cz < 1e-16) return; // вырожденный
    this.idx.push(a, b, c);
  }

  quad(a: number, b: number, c: number, d: number) {
    this.tri(a, b, c);
    this.tri(a, c, d);
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setIndex(this.idx);
    return g;
  }
}

/* ───────────────────────── тело вращения ───────────────────────── */

/** Точка профиля: [r, z] либо [r, z, flag] где flag 1 — гладкое сопряжение, 0 — острая кромка. */
export type P2 = [number, number, number?];

/**
 * Тело вращения вокруг оси Z. Профиль обходится «снизу вверх по внешней стороне»:
 * от оси (0,z0) наружу, вверх, обратно к оси — тогда нормали смотрят наружу.
 */
export function revolve(profileIn: P2[], N: number, closed = false, smoothAngle = 22): THREE.BufferGeometry {
  const prof: P2[] = [];
  for (const p of profileIn) {
    const q = prof[prof.length - 1];
    if (!q || Math.hypot(q[0] - p[0], q[1] - p[1]) > 1e-9) prof.push(p);
  }
  if (closed && prof.length > 2) {
    const a = prof[0], b = prof[prof.length - 1];
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9) prof.pop();
  }
  const n = prof.length;
  const segCount = closed ? n : n - 1;
  const sn: [number, number][] = [];
  const sl: number[] = [];
  for (let s = 0; s < segCount; s++) {
    const a = prof[s], b = prof[(s + 1) % n];
    const dr = b[0] - a[0], dz = b[1] - a[1];
    const l = Math.hypot(dr, dz) || 1;
    sn.push([dz / l, -dr / l]);
    sl.push(l);
  }
  const cosT = Math.cos(smoothAngle * DEG);
  const smooth: boolean[] = [];
  const nrmAt: ([number, number] | null)[] = [];
  for (let i = 0; i < n; i++) {
    const hasPrev = closed || i > 0;
    const hasNext = closed || i < n - 1;
    if (!(hasPrev && hasNext)) { smooth.push(false); nrmAt.push(null); continue; }
    const a = sn[(i - 1 + segCount) % segCount], b = sn[i % segCount];
    const flag = prof[i][2];
    const sm = flag === 1 ? true : flag === 0 ? false : a[0] * b[0] + a[1] * b[1] > cosT;
    smooth.push(sm);
    if (sm) {
      const x = a[0] + b[0], y = a[1] + b[1], l = Math.hypot(x, y) || 1;
      nrmAt.push([x / l, y / l]);
    } else nrmAt.push(null);
  }
  const gb = new GB();
  let vAcc = 0;
  const ring = (i: number, s: number, vc: number): number[] => {
    const [r, z] = prof[i];
    const nn = nrmAt[i] ?? sn[s];
    const row: number[] = [];
    for (let j = 0; j <= N; j++) {
      const th = (TAU * j) / N, c = Math.cos(th), si = Math.sin(th);
      row.push(gb.v(r * c, r * si, z, nn[0] * c, nn[0] * si, nn[1], j / N, vc));
    }
    return row;
  };
  for (let s = 0; s < segCount; s++) {
    const A = ring(s, s, vAcc / 10);
    vAcc += sl[s];
    const B = ring((s + 1) % n, s, vAcc / 10);
    for (let j = 0; j < N; j++) gb.quad(A[j], A[j + 1], B[j + 1], B[j]);
  }
  return gb.build();
}

/* ───────────────────────── экструзия контура ───────────────────────── */

export type Contour = [number, number][];
export interface ExtrudeShape { outer: Contour; holes: Contour[] }

const area2 = (c: Contour) => {
  let a = 0;
  for (let i = 0; i < c.length; i++) {
    const p = c[i], q = c[(i + 1) % c.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a;
};

export function extrude(shape: ExtrudeShape, z0: number, z1: number, smoothAngle = 25): THREE.BufferGeometry {
  const outer = area2(shape.outer) < 0 ? [...shape.outer].reverse() : shape.outer;
  const holes = shape.holes.map((h) => (area2(h) > 0 ? [...h].reverse() : h));
  const gb = new GB();
  const cosT = Math.cos(smoothAngle * DEG);
  const wall = (c: Contour) => {
    const m = c.length;
    const nrm: [number, number][] = [];
    for (let i = 0; i < m; i++) {
      const a = c[i], b = c[(i + 1) % m];
      const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
      nrm.push([dy / l, -dx / l]);
    }
    const nAt = (i: number, e: number): [number, number] => {
      const a = nrm[(i - 1 + m) % m], b = nrm[i % m];
      if (a[0] * b[0] + a[1] * b[1] > cosT) {
        const x = a[0] + b[0], y = a[1] + b[1], l = Math.hypot(x, y) || 1;
        return [x / l, y / l];
      }
      return nrm[e];
    };
    for (let e = 0; e < m; e++) {
      const i0 = e, i1 = (e + 1) % m;
      const n0 = nAt(i0, e), n1 = nAt(i1, e);
      const a = gb.v(c[i0][0], c[i0][1], z0, n0[0], n0[1], 0);
      const b = gb.v(c[i1][0], c[i1][1], z0, n1[0], n1[1], 0);
      const cc = gb.v(c[i1][0], c[i1][1], z1, n1[0], n1[1], 0);
      const d = gb.v(c[i0][0], c[i0][1], z1, n0[0], n0[1], 0);
      gb.quad(a, b, cc, d);
    }
  };
  wall(outer);
  holes.forEach(wall);
  const pts = [...outer, ...holes.flat()];
  const v2 = (c: Contour) => c.map((p) => new THREE.Vector2(p[0], p[1]));
  const tris = THREE.ShapeUtils.triangulateShape(v2(outer), holes.map(v2));
  const top: number[] = [], bot: number[] = [];
  for (const p of pts) {
    top.push(gb.v(p[0], p[1], z1, 0, 0, 1));
    bot.push(gb.v(p[0], p[1], z0, 0, 0, -1));
  }
  for (const [a, b, c] of tris) {
    const cr = (pts[b][0] - pts[a][0]) * (pts[c][1] - pts[a][1]) - (pts[b][1] - pts[a][1]) * (pts[c][0] - pts[a][0]);
    if (cr >= 0) { gb.tri(top[a], top[b], top[c]); gb.tri(bot[a], bot[c], bot[b]); }
    else { gb.tri(top[a], top[c], top[b]); gb.tri(bot[a], bot[b], bot[c]); }
  }
  return gb.build();
}

/** Дуга для контуров: центр, радиус, углы в градусах. */
export function arcPts(cx: number, cy: number, r: number, a0: number, a1: number, n: number): Contour {
  const out: Contour = [];
  for (let i = 0; i <= n; i++) {
    const a = (a0 + ((a1 - a0) * i) / n) * DEG;
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return out;
}

/* ───────────────────────── призма с фасками (шестигранник) ───────────────────────── */

export interface Chamfer { r0: number; ang: number }
export interface PrismOpts {
  n: number; s: number; z0: number; z1: number; rot?: number;
  top?: Chamfer; bot?: Chamfer; hole?: number; bore?: boolean; M?: number;
}

/**
 * n-угольная призма (размер «под ключ» s) с коническими фасками торцов под углом ang к торцу,
 * начинающимися на радиусе r0. Кромки граней получаются гиперболами — как на настоящих гайках и болтах.
 */
export function prism(o: PrismOpts): THREE.BufferGeometry {
  const gb = new GB();
  const n = o.n, ap = o.s / 2, M = o.M ?? 16;
  const rot = (o.rot ?? 0) * DEG;
  const tT = o.top ? Math.tan(o.top.ang * DEG) : 0;
  const tB = o.bot ? Math.tan(o.bot.ang * DEG) : 0;
  const rh = o.hole ?? 0;
  const { z0, z1 } = o;
  const zt = (R: number) => z1 - (o.top ? Math.max(0, R - o.top.r0) * tT : 0);
  const zb = (R: number) => z0 + (o.bot ? Math.max(0, R - o.bot.r0) * tB : 0);
  const rcT = (R: number) => (o.top ? Math.min(o.top.r0, R) : R);
  const rcB = (R: number) => (o.bot ? Math.min(o.bot.r0, R) : R);

  for (let f = 0; f < n; f++) {
    const tc = rot + (TAU * f) / n;
    const ths: number[] = [], Rs: number[] = [];
    for (let k = 0; k <= M; k++) {
      const th = tc - Math.PI / n + (TAU / n) * (k / M);
      ths.push(th); Rs.push(ap / Math.cos(th - tc));
    }
    const nx = Math.cos(tc), ny = Math.sin(tc);
    // боковая грань
    const Bw: number[] = [], Tw: number[] = [];
    for (let k = 0; k <= M; k++) {
      const R = Rs[k], c = Math.cos(ths[k]), s = Math.sin(ths[k]);
      Bw.push(gb.v(R * c, R * s, zb(R), nx, ny, 0));
      Tw.push(gb.v(R * c, R * s, zt(R), nx, ny, 0));
    }
    for (let k = 0; k < M; k++) gb.quad(Bw[k], Bw[k + 1], Tw[k + 1], Tw[k]);

    // верхний торец + конус
    const face = (sgn: 1 | -1, ch: Chamfer | undefined, tg: number, zEnd: number, zRim: (R: number) => number, rc: (R: number) => number) => {
      const A: number[] = [], B: number[] = [], I: number[] = [], O: number[] = [];
      for (let k = 0; k <= M; k++) {
        const R = Rs[k], c = Math.cos(ths[k]), s = Math.sin(ths[k]);
        if (ch) {
          A.push(gb.v(R * c, R * s, zRim(R), tg * c, tg * s, sgn));
          const q = rc(R);
          B.push(gb.v(q * c, q * s, zEnd, tg * c, tg * s, sgn));
        }
        const q = rc(R);
        O.push(gb.v(q * c, q * s, zEnd, 0, 0, sgn));
        I.push(gb.v(rh * c, rh * s, zEnd, 0, 0, sgn));
      }
      for (let k = 0; k < M; k++) {
        // без отверстия внутренний контур стягивается в точку — веер вместо вырожденного четырёхугольника
        if (sgn === 1) {
          if (ch) gb.quad(A[k], A[k + 1], B[k + 1], B[k]);
          if (rh > 0) gb.quad(O[k], O[k + 1], I[k + 1], I[k]);
          else gb.tri(O[k], O[k + 1], I[k]);
        } else {
          if (ch) gb.quad(A[k], B[k], B[k + 1], A[k + 1]);
          if (rh > 0) gb.quad(O[k], I[k], I[k + 1], O[k + 1]);
          else gb.tri(O[k], I[k], O[k + 1]);
        }
      }
    };
    face(1, o.top, tT, z1, zt, rcT);
    face(-1, o.bot, tB, z0, zb, rcB);

    if (o.bore && rh > 0) {
      const Hb: number[] = [], Ht: number[] = [];
      for (let k = 0; k <= M; k++) {
        const c = Math.cos(ths[k]), s = Math.sin(ths[k]);
        Hb.push(gb.v(rh * c, rh * s, z0, -c, -s, 0));
        Ht.push(gb.v(rh * c, rh * s, z1, -c, -s, 0));
      }
      for (let k = 0; k < M; k++) gb.quad(Hb[k], Ht[k], Ht[k + 1], Hb[k + 1]);
    }
  }
  return gb.build();
}

/* ───────────────────────── резьба (ISO 68-1 / ISO 262) ───────────────────────── */

export interface ThreadEnd { r: number; slope: number } // радиус на торце и dr/dz фаски
export interface ThreadOpts {
  P: number; rMaj: number; rMin: number; z0: number; z1: number; N: number;
  internal?: boolean; c0?: ThreadEnd; c1?: ThreadEnd; phase?: number;
}

/** Точка профиля резьбы в пределах шага: смещение t вдоль оси (0…P) и радиус r. */
interface ProfPt { t: number; r: number }

/**
 * Профиль резьбы ISO 68-1 на один шаг: вершина (rMaj), боковая сторона 60°, впадина (rMin),
 * боковая сторона. Для внутренней резьбы — ширины площадок по ISO 68-1 для гайки
 * (впадина гайки P/8 на rMaj, вершина P/4 на rMin).
 */
function threadProfile(P: number, rMaj: number, rMin: number, internal: boolean): ProfPt[] {
  const dz = (rMaj - rMin) * Math.tan(30 * DEG);
  let wH: number, wL: number;
  if (!internal) { wH = P / 8; wL = P - wH - 2 * dz; } else { wL = P / 4; wH = P - wL - 2 * dz; }
  if (wL < 0.02 * P) { wL = 0.02 * P; wH = P - wL - 2 * dz; }
  return [
    { t: 0, r: rMaj },
    { t: wH, r: rMaj },
    { t: wH + dz, r: rMin },
    { t: wH + dz + wL, r: rMin },
    { t: P, r: rMaj },
  ];
}

/**
 * Замкнутый «резьбовой стержень»: винтовая поверхность r = f(z − cθ) на отрезке [zA, zB]
 * (с запасом в шаг), закрытая на концах винтовыми геликоидами и плоскими сечениями
 * по профилю. Тело замкнуто и ориентировано по построению — его обрезают булевыми
 * операциями (торцы, фаски, зенковки), а не проекцией вершин.
 *
 * Вершина (j, i): θ_j = 2πj/N, s_i = s0 + ⌊i/K⌋·P + t_(i mod K), z = s_i + cθ_j, c = P/2π.
 * Склейка по шву θ = 2π: (N, i) ≡ (0, i + K).
 */
function helicalRod(prof: ProfPt[], P: number, s0: number, turns: number, N: number): THREE.BufferGeometry {
  const K = prof.length - 1;
  const M = K * turns;
  const c = P / TAU;
  const cosT: number[] = [], sinT: number[] = [];
  for (let j = 0; j < N; j++) { cosT.push(Math.cos((TAU * j) / N)); sinT.push(Math.sin((TAU * j) / N)); }
  const sAt = (i: number) => s0 + Math.floor(i / K) * P + prof[i % K].t;
  const rAt = (i: number) => prof[i % K].r;
  const X = (j: number, i: number): [number, number, number] => {
    const r = rAt(i);
    return [r * cosT[j], r * sinT[j], sAt(i) + (c * TAU * j) / N];
  };
  const gb = new GB();
  // боковая поверхность: у каждой полосы (сегмента профиля) свои вершины — острые кромки
  // вершины/впадины получают раздельные нормали; позиции вершин совпадают бит в бит
  const band = (i: number) => {
    const k = i % K;
    const r0 = prof[k].r, r1 = prof[k + 1].r;
    const sl = (r1 - r0) / (prof[k + 1].t - prof[k].t);
    const vert = (j: number, row: number) => {
      const [x, y, z] = X(j, row);
      const r = rAt(row);
      // n = X_θ × X_t для X(θ,t) = (r cosθ, r sinθ, t + cθ)
      return gb.v(x, y, z, r * cosT[j] - c * sl * sinT[j], c * sl * cosT[j] + r * sinT[j], -r * sl);
    };
    return { lo: (j: number) => vert(j, i), hi: (j: number) => vert(j, i + 1) };
  };
  for (let i = 0; i < M; i++) {
    const b = band(i);
    const lo: number[] = [], hi: number[] = [];
    for (let j = 0; j < N; j++) { lo.push(b.lo(j)); hi.push(b.hi(j)); }
    for (let j = 0; j + 1 < N; j++) gb.quad(lo[j], lo[j + 1], hi[j + 1], hi[j]);
    if (i + K + 1 <= M) {
      // шов: колонна N−1 полосы i ↔ колонна 0 полосы i+K (тот же сегмент профиля, следующий виток)
      const b2 = band(i + K);
      gb.quad(lo[N - 1], b2.lo(0), b2.hi(0), hi[N - 1]);
    }
  }
  // торцы: геликоид от оси + плоское сечение по профилю в полуплоскости шва
  const tri = (a: number[], b: number[], d: number[]) => {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
    const vx = d[0] - a[0], vy = d[1] - a[1], vz = d[2] - a[2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    gb.tri(gb.v(a[0], a[1], a[2], nx, ny, nz), gb.v(b[0], b[1], b[2], nx, ny, nz), gb.v(d[0], d[1], d[2], nx, ny, nz));
  };
  const axis = (p: number[]) => [0, 0, p[2]];
  /**
   * helix — граничная винтовая цепочка (θ растёт на 2π), column — профиль в полуплоскости
   * шва снизу вверх (column[0] = helix[0].z, column.at(-1) = helix.at(-1).z).
   * bottom: обход торца по часовой (вид снаружи снизу), иначе — верхний торец.
   */
  const cap = (helix: number[][], column: number[][], bottom: boolean) => {
    const A = helix.map(axis);
    for (let k = 0; k + 1 < helix.length; k++) {
      if (bottom) { tri(A[k], helix[k + 1], helix[k]); tri(A[k], A[k + 1], helix[k + 1]); }
      else { tri(A[k], helix[k], helix[k + 1]); tri(A[k], helix[k + 1], A[k + 1]); }
    }
    // «лесенка» между двумя z-монотонными цепочками: профиль и ось
    let ci = 0, ai = 0;
    while (ci < column.length - 1 || ai < A.length - 1) {
      const advCol = ai >= A.length - 1 || (ci < column.length - 1 && column[ci + 1][2] <= A[ai + 1][2]);
      if (advCol) {
        if (bottom) tri(column[ci], column[ci + 1], A[ai]); else tri(column[ci + 1], column[ci], A[ai]);
        ci++;
      } else {
        if (bottom) tri(A[ai + 1], A[ai], column[ci]); else tri(A[ai], A[ai + 1], column[ci]);
        ai++;
      }
    }
  };
  const botHelix: number[][] = [];
  for (let j = 0; j < N; j++) botHelix.push(X(j, 0));
  botHelix.push(X(0, K));
  const botCol: number[][] = [];
  for (let i = 0; i <= K; i++) botCol.push(X(0, i));
  cap(botHelix, botCol, true);
  const topHelix: number[][] = [X(N - 1, M - K)];
  for (let j = 0; j < N; j++) topHelix.push(X(j, M));
  const topCol: number[][] = [];
  for (let i = M - K; i <= M; i++) topCol.push(X(N - 1, i));
  cap(topHelix, topCol, false);
  return gb.build();
}

/**
 * Настоящая винтовая резьба (ISO 68-1, правая, ось Z): профиль 60° разворачивается по винтовой
 * линии в замкнутый стержень, который обрезается булевыми операциями ядра manifold-3d.
 *
 * - Наружная резьба — тело резьбы: стержень ∩ заготовка [z0, z1] с коническими фасками c0/c1
 *   (радиус фаски на торце + dr/dz).
 * - Внутренняя резьба (`internal`) — тело-«метчик» для ВЫЧИТАНИЯ из корпуса: стержень по профилю
 *   гайки на [z0, z1] ∪ конусы зенковок c0/c1. Сердцевина метчика сплошная, поэтому корпус
 *   строится без отверстия: `subtract(корпус, thread{internal})`.
 *
 * Результат всегда замкнутое ориентированное тело — масса и объём точные.
 */
export function thread(o: ThreadOpts): THREE.BufferGeometry {
  const { P, rMaj, rMin, z0, z1 } = o;
  if (!(P > 0) || !(rMaj > rMin) || !(rMin > 0) || !(z1 > z0)) throw new Error(`thread: некорректные размеры (P=${P}, rMaj=${rMaj}, rMin=${rMin}, z0=${z0}, z1=${z1})`);
  const internal = !!o.internal;
  const N = Math.max(12, Math.round(o.N));
  const ph = ((o.phase ?? 0) / 360) * P;
  const prof = threadProfile(P, rMaj, rMin, internal);
  // стержень с запасом ≥ 1 шага за каждым торцом (торцевые геликоиды занимают один шаг по z)
  const nmin = Math.floor((z0 - ph) / P) - 2;
  const nmax = Math.ceil((z1 - ph) / P) + 2;
  const rod = helicalRod(prof, P, ph + nmin * P, nmax - nmin, N);
  // радиус заготовки чуть больше вершины резьбы: цилиндр заготовки не касается вершин
  const R = rMaj + Math.max(0.05 * (rMaj - rMin), 1e-3);
  if (!internal) {
    const pr: P2[] = [[0, z0]];
    if (o.c0 && o.c0.r < R) { pr.push([Math.max(o.c0.r, 0), z0]); pr.push([R, z0 + (R - Math.max(o.c0.r, 0)) / o.c0.slope]); }
    else pr.push([R, z0]);
    if (o.c1 && o.c1.r < R) { pr.push([R, z1 - (R - Math.max(o.c1.r, 0)) / o.c1.slope]); pr.push([Math.max(o.c1.r, 0), z1]); }
    else pr.push([R, z1]);
    pr.push([0, z1]);
    return csg('intersect', rod, [revolve(pr, N)]);
  }
  const tap = csg('intersect', rod, [revolve([[0, z0], [R, z0], [R, z1], [0, z1]], N)]);
  const cones: THREE.BufferGeometry[] = [];
  if (o.c0 && o.c0.r > rMin) cones.push(revolve([[0, z0], [o.c0.r, z0], [0, z0 + o.c0.r / o.c0.slope]], N));
  if (o.c1 && o.c1.r > rMin) cones.push(revolve([[0, z1 - o.c1.r / o.c1.slope], [o.c1.r, z1], [0, z1]], N));
  return cones.length ? csg('union', tap, cones) : tap;
}

/* ───────────────────────── развёртка профиля по винтовой линии ───────────────────────── */

export interface SweepOpts {
  profile: Contour; // (u — радиально от R, v — по оси), против часовой стрелки
  R: number; a0: number; a1: number; rise: number; z0: number; segsPerTurn: number;
}

export function sweepHelix(o: SweepOpts): THREE.BufferGeometry {
  const gb = new GB();
  const prof = area2(o.profile) < 0 ? [...o.profile].reverse() : o.profile;
  const m = prof.length;
  const turns = Math.abs(o.a1 - o.a0) / 360;
  const steps = Math.max(8, Math.ceil(turns * o.segsPerTurn));
  const c = o.rise / TAU;
  const at = (u: number, v: number, phi: number): [number, number, number] => {
    const cs = Math.cos(phi), sn = Math.sin(phi);
    return [(o.R + u) * cs, (o.R + u) * sn, o.z0 + c * (phi - o.a0 * DEG) + v];
  };
  for (let e = 0; e < m; e++) {
    const p = prof[e], q = prof[(e + 1) % m];
    const du = q[0] - p[0], dv = q[1] - p[1];
    const ring = (pt: [number, number]) => {
      const row: number[] = [];
      for (let i = 0; i <= steps; i++) {
        const phi = (o.a0 + ((o.a1 - o.a0) * i) / steps) * DEG;
        const [x, y, z] = at(pt[0], pt[1], phi);
        const cs = Math.cos(phi), sn = Math.sin(phi);
        const Rr = o.R + pt[0];
        // N = (R dv) r̂ + (c du) φ̂ − (R du) ẑ
        const nx = Rr * dv * cs - c * du * sn, ny = Rr * dv * sn + c * du * cs, nz = -Rr * du;
        row.push(gb.v(x, y, z, nx, ny, nz));
      }
      return row;
    };
    const A = ring(p), B = ring(q);
    for (let i = 0; i < steps; i++) gb.quad(A[i], A[i + 1], B[i + 1], B[i]);
  }
  // торцы
  const capAt = (phi: number, sgn: 1 | -1) => {
    const cs = Math.cos(phi), sn = Math.sin(phi);
    // направление касательной φ̂ + c ẑ
    const tx = -sn, ty = cs, tz = c / (o.R || 1);
    const ids = prof.map((p) => {
      const [x, y, z] = at(p[0], p[1], phi);
      return gb.v(x, y, z, sgn * tx, sgn * ty, sgn * tz);
    });
    const v2 = prof.map((p) => new THREE.Vector2(p[0], p[1]));
    const tris = THREE.ShapeUtils.triangulateShape(v2, []);
    for (const [a, b, d] of tris) {
      const cr = (prof[b][0] - prof[a][0]) * (prof[d][1] - prof[a][1]) - (prof[b][1] - prof[a][1]) * (prof[d][0] - prof[a][0]);
      // CCW в (u,v) даёт нормаль −φ̂: для конца (sgn=+1) нужен обход по часовой
      const flip = (cr > 0) === (sgn === 1);
      if (flip) gb.tri(ids[a], ids[d], ids[b]); else gb.tri(ids[a], ids[b], ids[d]);
    }
  };
  // порядок обхода профиля (u,v) CCW даёт нормаль профильной плоскости = +φ̂... проверяется тестом ориентации
  capAt(o.a0 * DEG, -1);
  capAt(o.a1 * DEG, 1);
  return gb.build();
}

/* ───────────────────────── операции над геометрией ───────────────────────── */

export function ensureIndexed(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const out = g.clone();
  for (const k of Object.keys(out.attributes)) if (!['position', 'normal', 'uv', 'surface'].includes(k)) out.deleteAttribute(k);
  if (!out.attributes.uv) out.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(out.attributes.position.count * 2), 2));
  // код процесса поверхности (src/core/surface.ts): 0 — не задан
  if (!out.attributes.surface) out.setAttribute('surface', new THREE.Float32BufferAttribute(new Float32Array(out.attributes.position.count), 1));
  if (!out.index) {
    const n = out.attributes.position.count;
    const arr = new Uint32Array(n);
    for (let i = 0; i < n; i++) arr[i] = i;
    out.setIndex(new THREE.BufferAttribute(arr, 1));
  }
  return out;
}

export function mergeGeoms(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  if (list.length === 1) return list[0];
  const r = mergeGeometries(list.map(ensureIndexed), false);
  if (!r) throw new Error('Не удалось объединить геометрию');
  return r;
}

export function transformGeom(g: THREE.BufferGeometry, m: THREE.Matrix4): THREE.BufferGeometry {
  const out = g.clone();
  out.applyMatrix4(m);
  return out;
}

/** Булева операция (manifold-3d): результат — замкнутое ориентированное тело. */
export function csg(op: 'union' | 'subtract' | 'intersect', a: THREE.BufferGeometry, bs: THREE.BufferGeometry[]): THREE.BufferGeometry {
  return booleanOp(op, a, bs);
}

export function euler(r: [number, number, number]): THREE.Matrix4 {
  // повороты в градусах: сначала вокруг X, затем Y, затем Z
  const m = new THREE.Matrix4();
  m.makeRotationFromEuler(new THREE.Euler(r[0] * DEG, r[1] * DEG, r[2] * DEG, 'ZYX'));
  return m;
}

/** Точный объём замкнутой сетки (мм³) по теореме Гаусса. */
export function volumeOf(g: THREE.BufferGeometry): number {
  const p = g.attributes.position;
  const idx = g.index;
  const cnt = idx ? idx.count : p.count;
  let v = 0;
  for (let i = 0; i < cnt; i += 3) {
    const a = idx ? idx.getX(i) : i, b = idx ? idx.getX(i + 1) : i + 1, c = idx ? idx.getX(i + 2) : i + 2;
    const ax = p.getX(a), ay = p.getY(a), az = p.getZ(a);
    const bx = p.getX(b), by = p.getY(b), bz = p.getZ(b);
    const cx = p.getX(c), cy = p.getY(c), cz = p.getZ(c);
    v += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return v / 6;
}
