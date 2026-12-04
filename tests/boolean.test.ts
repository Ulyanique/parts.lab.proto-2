import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { booleanKernelReady, booleanOp, collapseShortEdges, initBooleanKernel } from '../src/core/boolean';
import { revolve, thread, volumeOf } from '../src/core/geom';
import { auditGeometry, isClosedSolid } from '../src/core/topology';

await initBooleanKernel();

const DEG = Math.PI / 180;
const cylinder = (r: number, z0: number, z1: number, N = 48) =>
  revolve(
    [
      [0, z0],
      [r, z0],
      [r, z1],
      [0, z1],
    ],
    N,
  );
const box = (a: number, z0: number, z1: number) => {
  const g = new THREE.BoxGeometry(a, a, z1 - z0);
  g.translate(0, 0, (z0 + z1) / 2);
  return g;
};
/** Доля вершин, нормаль которых смотрит против нормали своего треугольника. */
function opposedNormals(g: THREE.BufferGeometry): number {
  const P = g.attributes.position,
    N = g.attributes.normal,
    I = g.index!;
  let bad = 0,
    tot = 0;
  const a = new THREE.Vector3(),
    b = new THREE.Vector3(),
    c = new THREE.Vector3(),
    n = new THREE.Vector3();
  for (let t = 0; t < I.count; t += 3) {
    a.fromBufferAttribute(P, I.getX(t));
    b.fromBufferAttribute(P, I.getX(t + 1));
    c.fromBufferAttribute(P, I.getX(t + 2));
    const f = b.sub(a).cross(c.sub(a));
    if (f.lengthSq() < 1e-18) continue;
    for (let k = 0; k < 3; k++) {
      tot++;
      if (n.fromBufferAttribute(N, I.getX(t + k)).dot(f) < 0) bad++;
    }
  }
  return bad / Math.max(tot, 1);
}

test('boolean: kernel is loaded once and reports ready', async () => {
  assert.ok(booleanKernelReady());
  await initBooleanKernel(); // повторный вызов — без повторной загрузки
});

test('boolean: through-hole with coplanar end faces is a closed genus-1 solid with exact volume', () => {
  const g = booleanOp('subtract', box(10, 0, 5), [cylinder(2, 0, 5)]);
  const a = auditGeometry(g, { weld: 1e-5 });
  assert.ok(isClosedSolid(a), JSON.stringify(a));
  const holeArea = 0.5 * 48 * 4 * Math.sin((2 * Math.PI) / 48); // площадь вписанного 48-угольника r=2
  assert.ok(Math.abs(volumeOf(g) - (500 - holeArea * 5)) < 1e-3, `vol=${volumeOf(g)}`);
  // поверхность отверстия — от вычитаемого тела: нормали развёрнуты наружу (в отверстие)
  assert.equal(opposedNormals(g), 0);
});

test('boolean: union and intersection are closed with consistent volumes', () => {
  const A = box(10, 0, 10),
    B = cylinder(4, 5, 15);
  const u = booleanOp('union', A, [B]),
    i = booleanOp('intersect', A, [B]);
  for (const g of [u, i]) assert.ok(isClosedSolid(auditGeometry(g, { weld: 1e-5 })));
  // |A ∪ B| + |A ∩ B| = |A| + |B|
  assert.ok(Math.abs(volumeOf(u) + volumeOf(i) - volumeOf(A) - volumeOf(B)) < 1e-3);
});

test('boolean: an open operand is rejected with a clear message, not a leaky result', () => {
  const open = new THREE.PlaneGeometry(5, 5);
  assert.throws(() => booleanOp('subtract', box(10, 0, 5), [open]), /операнд 2 — не замкнутое ориентированное тело/);
});

test('boolean: short-edge collapse removes Float32 slivers and snaps within tolerance', () => {
  // квадрат из двух треугольников + «игла» с ребром 1e-7
  const p = new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 1, 1e-7, 0]);
  const tri = [0, 1, 2, 0, 2, 3, 1, 4, 2];
  const r = collapseShortEdges(p, tri, undefined, undefined, 1e-6);
  assert.deepEqual(Array.from(r.tri), [0, 1, 2, 0, 2, 3]);
  assert.equal(p[4 * 3 + 1], 0, 'вершина снапнута к представителю кластера');
});

test('thread: external thread is a closed solid between minor and major radius, chamfer respected', () => {
  const P = 1.25,
    rMaj = 4,
    rMin = (8 - 1.22687 * P) / 2;
  const g = thread({ P, rMaj, rMin, z0: -20, z1: 0, N: 72, c0: { r: rMin - 0.1 * P, slope: Math.tan(45 * DEG) } });
  assert.ok(isClosedSolid(auditGeometry(g, { weld: 1e-5 })));
  const pos = g.attributes.position;
  let rmax = 0,
    rEnd = 0;
  for (let i = 0; i < pos.count; i++) {
    const r = Math.hypot(pos.getX(i), pos.getY(i));
    rmax = Math.max(rmax, r);
    if (Math.abs(pos.getZ(i) + 20) < 1e-6) rEnd = Math.max(rEnd, r);
  }
  assert.ok(Math.abs(rmax - rMaj) < 1e-4, `вершина резьбы на rMaj (${rmax})`);
  assert.ok(rEnd <= rMin - 0.1 * P + 1e-4, `торец не выходит за фаску (${rEnd})`);
  // объём близок к цилиндру по среднему диаметру d2 = d − 0,6495P (минус фаска)
  const d2 = 8 - 0.649519 * P;
  const v = volumeOf(g),
    v2 = Math.PI * (d2 / 2) ** 2 * 20;
  assert.ok(v < v2 * 1.01 && v > v2 * 0.95, `vol=${v.toFixed(1)} vs d2-cyl ${v2.toFixed(1)}`);
});

test('thread: internal thread is a tap body; nut = prism − tap is closed with minor-diameter bore', () => {
  const P = 1.25,
    rMaj = 4,
    rMin = (8 - 1.08253 * P) / 2;
  const tap = thread({
    P,
    rMaj,
    rMin,
    z0: 0,
    z1: 6.8,
    N: 72,
    internal: true,
    c0: { r: 4.4, slope: Math.tan(60 * DEG) },
    c1: { r: 4.4, slope: Math.tan(60 * DEG) },
  });
  assert.ok(isClosedSolid(auditGeometry(tap, { weld: 1e-5 })));
  const nut = booleanOp('subtract', box(13, 0, 6.8), [tap]);
  assert.ok(isClosedSolid(auditGeometry(nut, { weld: 1e-5 })));
  const pos = nut.attributes.position;
  let rmin = Infinity;
  for (let i = 0; i < pos.count; i++) rmin = Math.min(rmin, Math.hypot(pos.getX(i), pos.getY(i)));
  // отверстие по малому диаметру D1: вершины на rMin, точки среза торцами — на хордах (cos π/N)
  assert.ok(rmin <= rMin + 1e-6 && rmin >= rMin * Math.cos(Math.PI / 72) - 1e-6, `D1/2: ${rmin} vs ${rMin}`);
  assert.equal(opposedNormals(nut), 0);
});

test('thread: rejects nonsensical dimensions', () => {
  assert.throws(() => thread({ P: 1, rMaj: 3, rMin: 3.5, z0: 0, z1: 5, N: 48 }), /некорректные размеры/);
  assert.throws(() => thread({ P: 1, rMaj: 4, rMin: 3, z0: 5, z1: 5, N: 48 }), /некорректные размеры/);
});
