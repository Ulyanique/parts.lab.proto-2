/**
 * Геометрическое ядро: параметрические примитивы, из которых JSON-генератор собирает детали.
 * Система координат — CAD: ось детали Z, единицы — миллиметры.
 * Все примитивы возвращают замкнутые (или замыкаемые в сумме) оболочки с корректными нормалями.
 */
import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Brush, Evaluator, ADDITION, SUBTRACTION, INTERSECTION } from 'three-bvh-csg';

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
        if (sgn === 1) {
          if (ch) gb.quad(A[k], A[k + 1], B[k + 1], B[k]);
          gb.quad(O[k], O[k + 1], I[k + 1], I[k]);
        } else {
          if (ch) gb.quad(A[k], B[k], B[k + 1], A[k + 1]);
          gb.quad(O[k], I[k], I[k + 1], O[k + 1]);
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
  internal?: boolean; c0?: ThreadEnd; c1?: ThreadEnd; caps?: boolean; phase?: number; fine?: number;
}

interface TV { x: number; y: number; z: number; nx: number; ny: number; nz: number }

/**
 * Настоящая винтовая резьба: профиль 60° (ISO) разворачивается по винтовой линии, затем
 * геометрически обрезается плоскостями торцов и конической фаской.
 * Для внутренней резьбы нормали обращены к оси, фаска — зенковка.
 * Правая резьба. Ось Z, rMaj — большой радиус, rMin — малый (для наружной: впадина, для внутренней: вершина).
 */
export function thread(o: ThreadOpts): THREE.BufferGeometry {
  const { P, rMaj, rMin, z0, z1, N } = o;
  const internal = !!o.internal;
  const c = P / TAU;
  const dr = rMaj - rMin;
  const dz = dr * Math.tan(30 * DEG);
  let wH: number, wL: number;
  if (!internal) { wH = P / 8; wL = P - wH - 2 * dz; } else { wL = P / 4; wH = P - wL - 2 * dz; }
  if (wL < 0.02 * P) { wL = 0.02 * P; wH = P - wL - 2 * dz; }
  const ph = ((o.phase ?? 0) / 360) * P;
  type Seg = { t0: number; r0: number; t1: number; r1: number };
  const segs: Seg[] = [
    { t0: 0, r0: rMaj, t1: wH, r1: rMaj },
    { t0: wH, r0: rMaj, t1: wH + dz, r1: rMin },
    { t0: wH + dz, r0: rMin, t1: wH + dz + wL, r1: rMin },
    { t0: wH + dz + wL, r0: rMin, t1: P, r1: rMaj },
  ];
  const gb = new GB();
  const fine = o.fine ?? 6;
  const bnd0: [number, number][] = [], bnd1: [number, number][] = [];
  const eps = 1e-7;

  // зона фасок: длина по оси, где радиус ограничивается конусом
  const L0 = o.c0 ? Math.abs((internal ? o.c0.r - rMin : rMaj - o.c0.r) / o.c0.slope) : 0;
  const L1 = o.c1 ? Math.abs((internal ? o.c1.r - rMin : rMaj - o.c1.r) / o.c1.slope) : 0;

  const clampV = (v: TV): TV => {
    const r = Math.hypot(v.x, v.y);
    const th = Math.atan2(v.y, v.x), cs = Math.cos(th), sn = Math.sin(th);
    let lim = internal ? -Infinity : Infinity;
    let which = 0;
    if (o.c0) {
      const rc = internal ? o.c0.r - (v.z - z0) * o.c0.slope : o.c0.r + (v.z - z0) * o.c0.slope;
      if (internal ? rc > lim : rc < lim) { lim = rc; which = 0; }
    }
    if (o.c1) {
      const rc = internal ? o.c1.r - (z1 - v.z) * o.c1.slope : o.c1.r + (z1 - v.z) * o.c1.slope;
      if (internal ? rc > lim : rc < lim) { lim = rc; which = 1; }
    }
    const clamped = internal ? lim > r : lim < r;
    if (!clamped) return v;
    const lr = Math.max(lim, 0);
    const cone = which === 0 ? o.c0! : o.c1!;
    const sgn = which === 0 ? -1 : 1;
    const out = internal ? -1 : 1;
    return { x: lr * cs, y: lr * sn, z: v.z, nx: out * cs, ny: out * sn, nz: sgn * cone.slope * (internal ? 1 : 1) };
  };

  const lerpV = (a: TV, b: TV, t: number): TV => ({
    x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t,
    nx: a.nx + (b.nx - a.nx) * t, ny: a.ny + (b.ny - a.ny) * t, nz: a.nz + (b.nz - a.nz) * t,
  });

  const clipPoly = (poly: TV[], plane: number, keepAbove: boolean): TV[] => {
    const out: TV[] = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      const da = keepAbove ? a.z - plane : plane - a.z;
      const db = keepAbove ? b.z - plane : plane - b.z;
      if (da >= 0) out.push(a);
      if ((da >= 0) !== (db >= 0)) {
        const t = da / (da - db);
        const m = lerpV(a, b, t);
        m.z = plane;
        out.push(m);
      }
    }
    return out;
  };

  const push = (v: TV): number => gb.v(v.x, v.y, v.z, v.nx, v.ny, v.nz, Math.atan2(v.y, v.x) / TAU + 0.5, v.z / 10);

  const emit = (a: TV, b: TV, cc: TV) => {
    let poly: TV[] = [a, b, cc];
    const zmin = Math.min(a.z, b.z, cc.z), zmax = Math.max(a.z, b.z, cc.z);
    if (zmax < z0 - eps || zmin > z1 + eps) return;
    if (zmin < z0) poly = clipPoly(poly, z0, true);
    if (poly.length >= 3 && zmax > z1) poly = clipPoly(poly, z1, false);
    if (poly.length < 3) return;
    const cl = poly.map(clampV);
    for (const v of cl) {
      if (Math.abs(v.z - z0) < eps) bnd0.push([v.x, v.y]);
      else if (Math.abs(v.z - z1) < eps) bnd1.push([v.x, v.y]);
    }
    const ids = cl.map(push);
    for (let i = 1; i + 1 < ids.length; i++) {
      if (internal) gb.tri(ids[0], ids[i + 1], ids[i]); else gb.tri(ids[0], ids[i], ids[i + 1]);
    }
  };

  const nmin = Math.floor((z0 - ph) / P) - 2, nmax = Math.ceil((z1 - ph) / P) + 1;
  for (let n = nmin; n <= nmax; n++) {
    for (let k = 0; k < 4; k++) {
      const sg = segs[k];
      const zlo = sg.t0 + n * P + ph, zhi = sg.t1 + n * P + ph + P;
      if (zhi < z0 - eps || zlo > z1 + eps) continue;
      const zmid = (sg.t0 + sg.t1) / 2 + n * P + ph + Math.PI * c;
      const inZone = (o.c0 && zmid < z0 + L0 + 1.5 * P) || (o.c1 && zmid > z1 - L1 - 1.5 * P);
      const flat = sg.r0 === sg.r1;
      const m = inZone ? (flat ? 3 : fine) : 1;
      const slope = (sg.r1 - sg.r0) / (sg.t1 - sg.t0);
      for (let q = 0; q < m; q++) {
        const ta = sg.t0 + ((sg.t1 - sg.t0) * q) / m, tb = sg.t0 + ((sg.t1 - sg.t0) * (q + 1)) / m;
        const ra = sg.r0 + slope * (ta - sg.t0), rb = sg.r0 + slope * (tb - sg.t0);
        const col = (th: number, t: number, r: number): TV => {
          const cs = Math.cos(th), sn = Math.sin(th);
          let nx = r * cs - c * slope * sn, ny = c * slope * cs + r * sn, nz = -r * slope;
          const l = Math.hypot(nx, ny, nz); nx /= l; ny /= l; nz /= l;
          const sg2 = internal ? -1 : 1;
          return { x: r * cs, y: r * sn, z: t + n * P + ph + c * th, nx: sg2 * nx, ny: sg2 * ny, nz: sg2 * nz };
        };
        let pa = col(0, ta, ra), pb = col(0, tb, rb);
        for (let j = 1; j <= N; j++) {
          const th = (TAU * j) / N;
          const na = col(th, ta, ra), nb = col(th, tb, rb);
          emit(pa, na, nb);
          emit(pa, nb, pb);
          pa = na; pb = nb;
        }
      }
    }
  }

  // торцевые заглушки наружной резьбы — по фактическому контуру обрезки.
  // Контур звездчатый относительно оси (профиль резьбы лежит между
  // rMin и rMaj), поэтому веер из центра корректен. Порядок точек — по
  // возрастанию полярного угла, с dedup на стыке ±π: без замыкающего
  // dedup остаётся дублирующая вершина и разрыв обхода.
  if (!internal && o.caps !== false) {
    const cap = (pts: [number, number][], z: number, sgn: 1 | -1) => {
      const arr = pts.map((q) => ({ x: q[0], y: q[1], a: ((Math.atan2(q[1], q[0]) % TAU) + TAU) % TAU }));
      arr.sort((u, v) => u.a - v.a);
      const uniq: [number, number][] = [];
      for (const q of arr) {
        if (uniq.length === 0 || Math.hypot(q.x - uniq.at(-1)![0], q.y - uniq.at(-1)![1]) > 1e-6) uniq.push([q.x, q.y]);
      }
      if (uniq.length > 1 && Math.hypot(uniq[0][0] - uniq.at(-1)![0], uniq[0][1] - uniq.at(-1)![1]) < 1e-6) uniq.pop();
      if (uniq.length < 3) return;
      const ids = uniq.map((q) => gb.v(q[0], q[1], z, 0, 0, sgn));
      const ctr = gb.v(0, 0, z, 0, 0, sgn);
      for (let i = 0; i < ids.length; i++) {
        const a = ids[i], b = ids[(i + 1) % ids.length];
        if (sgn === 1) gb.tri(ctr, a, b);
        else gb.tri(ctr, b, a);
      }
    };
    cap(bnd0, z0, -1);
    cap(bnd1, z1, 1);
  }
  const g = gb.build();
  // сварка вершин: экономит память (нормали вдоль винтовой линии совпадают)
  return mergeVertices(g, 1e-5);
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
  for (const k of Object.keys(out.attributes)) if (!['position', 'normal', 'uv'].includes(k)) out.deleteAttribute(k);
  if (!out.attributes.uv) out.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(out.attributes.position.count * 2), 2));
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

export function csg(op: 'union' | 'subtract' | 'intersect', a: THREE.BufferGeometry, bs: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const ev = new Evaluator();
  ev.attributes = ['position', 'normal', 'uv'];
  ev.useGroups = false;
  const operation = op === 'union' ? ADDITION : op === 'subtract' ? SUBTRACTION : INTERSECTION;
  let cur: Brush = new Brush(ensureIndexed(a));
  cur.updateMatrixWorld();
  for (const b of bs) {
    const br = new Brush(ensureIndexed(b));
    br.updateMatrixWorld();
    const res = ev.evaluate(cur, br, operation);
    res.updateMatrixWorld();
    cur = res;
  }
  const g = cur.geometry;
  return ensureIndexed(g);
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
