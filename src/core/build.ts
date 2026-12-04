/**
 * Универсальный JSON-генератор деталей.
 * PartDef (JSON) → параметры/таблицы/стандарты → дерево операций → геометрия → сборка с BOM.
 */
import * as THREE from 'three';
import { bool, evalExpr, num, type Scope, type Val } from './expr';
import { nodeKey, type GeometryCache } from './geocache';
import { assignSurface, defaultRules, rulesOf, type SurfaceSpec } from './surface';
import { massG } from '../utils/densities';
import {
  arcPts, csg, euler, extrude, mergeGeoms, prism, revolve, sweepHelix, thread, transformGeom, volumeOf,
  type Chamfer, type Contour, type ExtrudeShape, type P2, TAU,
} from './geom';
import type {
  BomItem, BuiltMesh, BuiltPart, Ex, InstDef, NodeDef, ParamDef, ParamState, PartDef, Registry,
} from './types';

const DEG = Math.PI / 180;
type Dict = Record<string, unknown>;

/* ───────────────────────── параметры и область вычислений ───────────────────────── */

export function fmt(v: Val): string {
  if (typeof v === 'number') return String(Math.round(v * 1000) / 1000);
  return String(v);
}

export function optList(def: PartDef, p: ParamDef): { v: string | number; label: string }[] {
  if (p.type === 'variant') return (def.variants ?? []).map((v) => ({ v: v.id, label: v.label ?? v.id }));
  if (p.fromTable) return Object.keys(def.table ?? {}).map((k) => ({ v: k, label: k }));
  return (p.options ?? []).map((o) => (typeof o === 'object' ? { v: o.v, label: o.label ?? String(o.v) } : { v: o, label: String(o) }));
}

export interface Resolved {
  scope: Scope;
  values: Record<string, string | number>;
  states: ParamState[];
}

export function resolveParams(def: PartDef, input: Record<string, Val> = {}): Resolved {
  const params = def.params ?? [];
  const values: Record<string, string | number> = {};
  for (const p of params) {
    const opts = optList(def, p);
    let v: string | number | undefined = input[p.id] as string | number | undefined;
    if (v === undefined || v === '') v = p.default ?? opts[0]?.v ?? (p.series ? p.series[0] : 0);
    if ((p.type === 'select' || p.type === 'variant') && opts.length && !opts.some((o) => String(o.v) === String(v))) v = opts[0].v;
    if (p.type === 'select' || p.type === 'variant') {
      const o = opts.find((o) => String(o.v) === String(v));
      if (o) v = o.v;
    }
    values[p.id] = v;
  }
  const scope: Scope = { N: def.seg ?? 72 };
  for (const [k, v] of Object.entries(values)) scope[k] = v;

  // стандарт-вариант и строка таблицы
  const vp = params.find((p) => p.type === 'variant');
  const variant = vp ? def.variants?.find((v) => v.id === values[vp.id]) : def.variants?.[0];
  if (variant?.consts) Object.assign(scope, variant.consts);
  const kp = params.find((p) => p.key) ?? params.find((p) => p.fromTable);
  if (def.table) {
    const keys = Object.keys(def.table);
    const key = kp ? String(values[kp.id]) : keys[0];
    const row = { ...(def.table[key] ?? def.table[keys[0]]), ...(variant?.patch?.[key] ?? {}) };
    for (const [k, v] of Object.entries(row)) scope[k] = v;
  }

  // ограничение рядов/чисел диапазоном
  const states: ParamState[] = [];
  for (const p of params) {
    const st: ParamState = { def: p, value: values[p.id] };
    if (p.type === 'series') {
      const mn = p.min !== undefined ? num(p.min, scope) : -Infinity;
      const mx = p.max !== undefined ? num(p.max, scope) : Infinity;
      const list = (p.series ?? []).filter((x) => x >= mn - 1e-9 && x <= mx + 1e-9);
      const opts = list.length ? list : (p.series ?? []).slice(0, 1);
      let cur = Number(values[p.id]);
      if (!opts.includes(cur)) cur = opts.reduce((a, b) => (Math.abs(b - cur) < Math.abs(a - cur) ? b : a), opts[0]);
      values[p.id] = cur; scope[p.id] = cur;
      st.value = cur; st.options = opts.map((x) => ({ v: x, label: String(x) }));
    } else if (p.type === 'number') {
      const mn = p.min !== undefined ? num(p.min, scope) : -Infinity;
      const mx = p.max !== undefined ? num(p.max, scope) : Infinity;
      let cur = Number(values[p.id]);
      if (!Number.isFinite(cur)) cur = Number(p.default ?? 0);
      cur = Math.min(mx, Math.max(mn, cur));
      values[p.id] = cur; scope[p.id] = cur;
      st.value = cur; st.min = mn; st.max = mx;
    } else {
      st.options = optList(def, p);
    }
    states.push(st);
  }
  // производные величины
  for (const [k, e] of Object.entries(def.vars ?? {})) {
    scope[k] = typeof e === 'number' ? e : evalExpr(e, scope);
  }
  return { scope, values, states };
}

/* ───────────────────────── узлы геометрии ───────────────────────── */

function profile(items: unknown[], sc: Scope): P2[] {
  const out: P2[] = [];
  for (const it of items) {
    if (Array.isArray(it)) {
      const r = num(it[0], sc), z = num(it[1], sc);
      out.push(it.length > 2 ? [r, z, num(it[2], sc)] : [r, z]);
    } else if (it && typeof it === 'object') {
      const o = it as Dict;
      if ('if' in o && !bool(o.if, sc)) continue;
      if (o.pts) { out.push(...profile(o.pts as unknown[], sc)); continue; }
      if (o.arc) {
        // [cr, cz, R, a0, a1] — дуга окружности; шестой элемент Rz — полуось по Z (дуга эллипса)
        const [cr, cz, R, a0, a1, Rz = R] = (o.arc as Ex[]).map((x) => num(x, sc));
        const n = o.n !== undefined ? num(o.n, sc) : Math.max(2, Math.ceil(Math.abs(a1 - a0) / 12));
        // cos 90° = 6e-17: точка «на оси» должна лечь ровно на ось, иначе у полюса вырожденные треугольники
        const snap = (v: number) => (Math.abs(v) < 1e-12 ? 0 : v);
        for (let i = 0; i <= n; i++) {
          const a = (a0 + ((a1 - a0) * i) / n) * DEG;
          out.push([cr + R * snap(Math.cos(a)), cz + Rz * snap(Math.sin(a))]);
        }
      }
    }
  }
  return out;
}

function shapeOf(s: Dict, sc: Scope): Contour {
  const cx = num(s.cx, sc, 0), cy = num(s.cy, sc, 0);
  switch (s.type) {
    case 'rect': {
      const w = num(s.w, sc), h = num(s.h, sc), r = num(s.r, sc, 0);
      if (r <= 0) return [[cx - w / 2, cy - h / 2], [cx + w / 2, cy - h / 2], [cx + w / 2, cy + h / 2], [cx - w / 2, cy + h / 2]];
      return [
        ...arcPts(cx + w / 2 - r, cy - h / 2 + r, r, -90, 0, 8),
        ...arcPts(cx + w / 2 - r, cy + h / 2 - r, r, 0, 90, 8),
        ...arcPts(cx - w / 2 + r, cy + h / 2 - r, r, 90, 180, 8),
        ...arcPts(cx - w / 2 + r, cy - h / 2 + r, r, 180, 270, 8),
      ];
    }
    case 'slot': {
      const l = num(s.l, sc), w = num(s.w, sc), r = w / 2;
      return [...arcPts(cx + l / 2 - r, cy, r, -90, 90, 16), ...arcPts(cx - l / 2 + r, cy, r, 90, 270, 16)];
    }
    case 'circle': {
      const r = num(s.r, sc), n = num(s.n, sc, 64);
      const c = arcPts(cx, cy, r, 0, 360, n);
      c.pop();
      return c;
    }
    case 'poly':
      return (s.pts as Ex[][]).map((p) => [num(p[0], sc), num(p[1], sc)] as [number, number]);
  }
  throw new Error(`Неизвестная форма «${String(s.type)}»`);
}

function chamfer(c: unknown, sc: Scope): Chamfer | undefined {
  if (!c) return undefined;
  const o = c as Dict;
  if ('if' in o && !bool(o.if, sc)) return undefined;
  return { r0: num(o.r0, sc), ang: num(o.ang, sc, 30) };
}

/**
 * Узел геометрии с разметкой процессов поверхности (`surface` узла или умолчание операции).
 * Разметка — в собственных координатах узла, до transform/polar родителя.
 */
function buildNode(n: NodeDef, sc: Scope, N: number): THREE.BufferGeometry {
  const g = buildShape(n, sc, N);
  const o = n as Dict;
  const fallback = defaultRules(n.op, n.op === 'thread' && bool(o.internal, sc, false)) ?? { all: 'turned' as const };
  const clipApothem = n.op === 'prism' ? num(o.s, sc) / 2 : undefined;
  return assignSurface(g, { rules: rulesOf(o.surface as SurfaceSpec | undefined), fallback, clipApothem });
}

function buildShape(n: NodeDef, sc: Scope, N: number): THREE.BufferGeometry {
  const o = n as Dict;
  const E = (k: string, fb?: number) => num(o[k], sc, fb);
  switch (n.op) {
    case 'revolve':
      return revolve(profile(o.profile as unknown[], sc), o.N ? E('N') : N, bool(o.closed, sc, false), o.smooth !== undefined ? E('smooth') : 22);
    case 'cylinder': {
      const r = o.r !== undefined ? E('r') : E('d') / 2;
      return revolve([[0, E('z0')], [r, E('z0')], [r, E('z1')], [0, E('z1')]], o.N ? E('N') : N);
    }
    case 'cone':
      return revolve([[0, E('z0')], [E('r0'), E('z0')], [E('r1'), E('z1')], [0, E('z1')]], o.N ? E('N') : N);
    case 'sphere': {
      const r = o.r !== undefined ? E('r') : E('d') / 2;
      const pts: P2[] = [];
      const m = o.rows ? E('rows') : 32;
      for (let i = 0; i <= m; i++) {
        const a = (-90 + (180 * i) / m) * DEG;
        pts.push([r * Math.cos(a), r * Math.sin(a), 1]);
      }
      pts[0][2] = undefined; pts[m][2] = undefined;
      return revolve(pts, o.N ? E('N') : N);
    }
    case 'torus': {
      const R = E('R'), r = E('r'), m = o.rows ? E('rows') : 24;
      const pts: P2[] = [];
      for (let i = 0; i < m; i++) { const a = (TAU * i) / m; pts.push([R + r * Math.cos(a), r * Math.sin(a), 1]); }
      return revolve(pts, o.N ? E('N') : N, true);
    }
    case 'box': {
      const [x0, x1] = (o.x as Ex[]).map((v) => num(v, sc));
      const [y0, y1] = (o.y as Ex[]).map((v) => num(v, sc));
      const [z0, z1] = (o.z as Ex[]).map((v) => num(v, sc));
      return extrude({ outer: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], holes: [] }, z0, z1);
    }
    case 'extrude': {
      const sh: ExtrudeShape = {
        outer: shapeOf(o.shape as Dict, sc),
        holes: ((o.holes as Dict[]) ?? []).map((h) => shapeOf(h, sc)),
      };
      return extrude(sh, E('z0'), E('z1'));
    }
    case 'prism':
      return prism({
        n: E('n', 6), s: E('s'), z0: E('z0'), z1: E('z1'), rot: E('rot', 0),
        top: chamfer(o.top, sc), bot: chamfer(o.bot, sc),
        hole: E('hole', 0), bore: bool(o.bore, sc, false), M: o.M ? E('M') : 16,
      });
    case 'thread': {
      const P = E('P');
      const internal = bool(o.internal, sc, false);
      const d = o.d !== undefined ? E('d') : 0;
      const rMaj = o.rMaj !== undefined ? E('rMaj') : d / 2;
      const rMin = o.rMin !== undefined ? E('rMin') : internal ? (d - 1.08253 * P) / 2 : (d - 1.22687 * P) / 2;
      const end = (c: unknown) => {
        if (!c) return undefined;
        const co = c as Dict;
        if ('if' in co && !bool(co.if, sc)) return undefined;
        return { r: num(co.r, sc), slope: Math.tan(num(co.ang, sc, internal ? 60 : 45) * DEG) };
      };
      return thread({
        P, rMaj, rMin, z0: E('z0'), z1: E('z1'), N: o.N ? E('N') : N, internal,
        c0: end(o.c0), c1: end(o.c1), phase: E('phase', 0),
      });
    }
    case 'sweepHelix': {
      let prof: Contour;
      if (o.rect) {
        const r = o.rect as Dict;
        const w = num(r.w, sc), t = num(r.t, sc);
        prof = [[-w / 2, -t / 2], [w / 2, -t / 2], [w / 2, t / 2], [-w / 2, t / 2]];
      } else if (o.circle) {
        const r = num((o.circle as Dict).r, sc);
        prof = arcPts(0, 0, r, 0, 360, 16); prof.pop();
      } else prof = (o.profile as Ex[][]).map((p) => [num(p[0], sc), num(p[1], sc)] as [number, number]);
      return sweepHelix({
        profile: prof, R: E('R'), a0: E('a0', 0), a1: E('a1'), rise: E('rise'), z0: E('z0', 0), segsPerTurn: o.segs ? E('segs') : N,
      });
    }
    case 'merge':
      return mergeGeoms((o.children as NodeDef[]).filter((c) => bool((c as Dict).if, sc, true)).map((c) => buildNode(c, sc, N)));
    case 'union':
    case 'subtract':
    case 'intersect': {
      const a = buildNode(o.a as NodeDef, sc, N);
      const bs = ((o.b as NodeDef[]) ?? []).filter((c) => bool((c as Dict).if, sc, true)).map((c) => buildNode(c, sc, N));
      if (!bs.length) return a;
      return csg(n.op as 'union' | 'subtract' | 'intersect', a, bs);
    }
    case 'transform': {
      const g = buildNode(o.child as NodeDef, sc, N);
      return transformGeom(g, matrixOf(o.t as [Ex, Ex, Ex] | undefined, o.r as [Ex, Ex, Ex] | undefined, sc));
    }
    case 'polar': {
      const g = buildNode(o.child as NodeDef, sc, N);
      const cnt = E('count'), ph = E('phase', 0);
      const list: THREE.BufferGeometry[] = [];
      for (let i = 0; i < cnt; i++) {
        list.push(transformGeom(g, new THREE.Matrix4().makeRotationZ((ph + (360 * i) / cnt) * DEG)));
      }
      return mergeGeoms(list);
    }
  }
  throw new Error(`Неизвестная операция «${n.op}»`);
}

function matrixOf(t: [Ex, Ex, Ex] | undefined, r: [Ex, Ex, Ex] | undefined, sc: Scope): THREE.Matrix4 {
  const R = r ? euler(r.map((v) => num(v, sc)) as [number, number, number]) : new THREE.Matrix4();
  if (t) {
    const [x, y, z] = t.map((v) => num(v, sc));
    const T = new THREE.Matrix4().makeTranslation(x, y, z);
    return T.multiply(R);
  }
  return R;
}

function instancesOf(inst: InstDef | undefined, sc: Scope): THREE.Matrix4[] {
  if (!inst) return [new THREE.Matrix4()];
  const out: THREE.Matrix4[] = [];
  if (inst.polar) {
    const cnt = Math.round(num(inst.polar.count, sc));
    const rad = num(inst.polar.radius, sc, 0), ph = num(inst.polar.phase, sc, 0);
    for (let i = 0; i < cnt; i++) {
      const m = new THREE.Matrix4().makeRotationZ((ph + (360 * i) / cnt) * DEG);
      m.multiply(new THREE.Matrix4().makeTranslation(rad, 0, 0));
      out.push(m);
    }
    return out;
  }
  if (inst.linear) {
    const cnt = Math.round(num(inst.linear.count, sc));
    const [sx, sy, sz] = inst.linear.step.map((v) => num(v, sc));
    for (let i = 0; i < cnt; i++) out.push(new THREE.Matrix4().makeTranslation(sx * i, sy * i, sz * i));
    return out;
  }
  return [new THREE.Matrix4()];
}

/* ───────────────────────── сборка детали ───────────────────────── */

interface Ctx {
  reg: Registry;
  cache: Map<string, BuiltPart>;
  depth: number;
  /** Необязательный кэш геометрии узлов между сборками (воркер держит один на всю сессию). */
  geo?: GeometryCache;
}

function cachedNode(node: NodeDef, scope: Scope, N: number, cache?: GeometryCache): THREE.BufferGeometry {
  if (!cache) return buildNode(node, scope, N);
  const key = nodeKey(node, scope, N);
  if (key === null) return buildNode(node, scope, N);
  let g = cache.get(key);
  if (!g) {
    g = buildNode(node, scope, N);
    cache.set(key, g);
  }
  return g;
}

/** Сборка с кэшем геометрии между вызовами: повторные сборки с тем же формообразованием мгновенны. */
export function buildPartCached(
  def: PartDef,
  input: Record<string, Val>,
  reg: Registry,
  matOverride: Record<string, string>,
  geo: GeometryCache,
): BuiltPart {
  return buildPart(def, input, reg, matOverride, { reg, cache: new Map(), depth: 0, geo });
}

export function buildPart(
  def: PartDef,
  input: Record<string, Val>,
  reg: Registry,
  matOverride: Record<string, string> = {},
  ctx: Ctx = { reg, cache: new Map(), depth: 0 },
): BuiltPart {
  if (ctx.depth > 6) throw new Error('Слишком глубокая вложенность сборки');
  const { scope } = resolveParams(def, input);
  const slots: Record<string, string> = {};
  for (const [k, s] of Object.entries(def.materials ?? {})) {
    let v = matOverride[k] ?? s.default;
    if (!def.materials![k].options.includes(v) && !matOverride[k]) v = s.default;
    slots[k] = v;
    scope['mat_' + k] = v;
  }
  const matOf = (m: string | undefined): string => {
    if (!m) return 'plain_steel';
    if (m.startsWith('$')) return slots[m.slice(1)] ?? 'plain_steel';
    return m;
  };

  const meshes: BuiltMesh[] = [];
  const children: BomItem[] = [];
  const N = Number(scope.N);

  for (const comp of def.components) {
    if (!bool(comp.if, scope, true)) continue;
    const insts = instancesOf(comp.instances, scope);
    const tr = matrixOf(comp.transform?.t, comp.transform?.r, scope);
    const qty = insts.length;
    const mk = (i: number) => insts[i].clone().multiply(tr);

    if (comp.ref) {
      const child = ctx.reg.part(comp.ref);
      if (!child) throw new Error(`Не найдена деталь «${comp.ref}» (сборка «${def.id}»)`);
      const cin: Record<string, Val> = {};
      for (const [k, e] of Object.entries(comp.params ?? {})) cin[k] = typeof e === 'number' ? e : evalExpr(e, scope);
      const cmat: Record<string, string> = {};
      for (const [k, v] of Object.entries(comp.materials ?? {})) cmat[k] = matOf(v);
      const key = comp.ref + JSON.stringify(cin) + JSON.stringify(cmat);
      let sub = ctx.cache.get(key);
      if (!sub) {
        sub = buildPart(child, cin, ctx.reg, cmat, { ...ctx, depth: ctx.depth + 1 });
        ctx.cache.set(key, sub);
      }
      for (let i = 0; i < qty; i++) {
        const m = mk(i);
        for (const sm of sub.meshes) {
          meshes.push({
            ...sm, path: `${comp.name}${qty > 1 ? ' ' + (i + 1) : ''}/${sm.path}`,
            matrix: m.clone().multiply(sm.matrix),
          });
        }
      }
      children.push({
        ...sub.bom, name: comp.name, qty: qty * sub.bom.qty, mass: sub.mass * qty,
        children: sub.bom.children ? sub.bom.children.map((c) => scaleBom(c, qty)) : undefined,
      });
      continue;
    }
    if (!comp.node) throw new Error(`Компонент «${comp.name}» без геометрии`);
    const geo = cachedNode(comp.node, scope, N, ctx.geo);
    const mat = matOf(comp.material);
    const vol = volumeOf(geo);
    for (let i = 0; i < qty; i++) {
      meshes.push({ name: comp.name, path: `${comp.name}${qty > 1 ? ' ' + (i + 1) : ''}`, material: mat, geometry: geo, matrix: mk(i), volume: vol });
    }
    children.push({
      name: comp.name, qty, material: ctx.reg.materialName(mat), materialId: mat,
      mass: massG(vol, ctx.reg.density(mat)) * qty,
    });
  }

  let mass = 0, volume = 0, triangles = 0;
  for (const m of meshes) {
    mass += massG(m.volume, ctx.reg.density(m.material));
    volume += m.volume;
    triangles += (m.geometry.index ? m.geometry.index.count : m.geometry.attributes.position.count) / 3;
  }
  const designation = (def.designation ?? def.name).replace(/\{([^}]+)\}/g, (_, e: string) => {
    try { return fmt(evalExpr(e, scope)); } catch { return `{${e}}`; }
  });
  const dims = (def.dims ?? []).map((d) => ({
    id: d.id, label: d.label, unit: d.unit ?? 'мм', value: Number(scope[d.id] ?? NaN),
  }));
  const std = def.standards[0]?.code;
  return {
    def, meshes, mass, volume, designation, triangles,
    scope: scope as Record<string, string | number | boolean>, dims,
    bom: { name: def.name, designation, standard: std, qty: 1, mass, material: children.length === 1 ? children[0].material : undefined, materialId: children.length === 1 ? children[0].materialId : undefined, children: children.length > 1 || def.components.some((c) => c.ref) ? children : undefined },
  };
}

function scaleBom(b: BomItem, k: number): BomItem {
  return { ...b, qty: b.qty * k, mass: b.mass * k, children: b.children?.map((c) => scaleBom(c, k)) };
}

/** Объединённая геометрия всей детали в CAD-системе координат (для экспорта). */
export function bakeGeometry(part: BuiltPart): { name: string; material: string; geometry: THREE.BufferGeometry }[] {
  return part.meshes.map((m) => ({
    name: m.path, material: m.material, geometry: transformGeom(m.geometry, m.matrix),
  }));
}
