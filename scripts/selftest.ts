import fs from 'fs';
import path from 'path';
import * as THREE from 'three';
import { buildPart } from '../src/core/build';
import type { PartDef, Registry } from '../src/core/types';

const dir = path.resolve('src/catalog/parts');
const parts: PartDef[] = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
const mats = JSON.parse(fs.readFileSync('src/catalog/materials.json', 'utf8'));
const map = new Map(parts.map((p) => [p.id, p]));
const reg: Registry = {
  part: (id) => map.get(id),
  density: (m) => mats[m]?.density ?? 7.85,
  materialName: (m) => mats[m]?.name ?? m,
};

function topo(g: THREE.BufferGeometry) {
  const p = g.attributes.position;
  const idx = g.index!;
  const key = (i: number) =>
    `${Math.round(p.getX(i) * 1e3)},${Math.round(p.getY(i) * 1e3)},${Math.round(p.getZ(i) * 1e3)}`;
  const ids = new Map<string, number>();
  const vid = (i: number) => {
    const k = key(i);
    if (!ids.has(k)) ids.set(k, ids.size);
    return ids.get(k)!;
  };
  const edges = new Map<string, number>();
  let degenerate = 0;
  for (let i = 0; i < idx.count; i += 3) {
    const a = vid(idx.getX(i)),
      b = vid(idx.getX(i + 1)),
      c = vid(idx.getX(i + 2));
    if (a === b || b === c || a === c) {
      degenerate++;
      continue;
    }
    for (const [u, v] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      const k = `${u}>${v}`;
      edges.set(k, (edges.get(k) ?? 0) + 1);
    }
  }
  let open = 0,
    nonman = 0;
  for (const [k, n] of edges) {
    const [u, v] = k.split('>');
    const rev = edges.get(`${v}>${u}`) ?? 0;
    if (n !== rev) open++;
    if (n > 1) nonman++;
  }
  return { open, nonman, degenerate };
}

const only = process.argv[2];
const inputs: Record<string, Record<string, string | number>[]> = JSON.parse(process.argv[3] ?? '{}');
let failures = 0;
for (const def of parts) {
  if (only && def.id !== only) continue;
  const list = inputs[def.id] ?? [{}];
  for (const input of list) {
    const t0 = Date.now();
    try {
      const b = buildPart(def, input, reg);
      const bb = new THREE.Box3();
      for (const m of b.meshes) {
        const g = m.geometry.clone().applyMatrix4(m.matrix);
        g.computeBoundingBox();
        bb.union(g.boundingBox!);
      }
      const sz = bb.getSize(new THREE.Vector3());
      console.log(
        `\n== ${b.designation} [${def.id}] ${Date.now() - t0}ms tris=${b.triangles} vol=${b.volume.toFixed(1)}mm3 mass=${b.mass.toFixed(2)}g bbox=${sz.x.toFixed(2)}x${sz.y.toFixed(2)}x${sz.z.toFixed(2)}`,
      );
      const seen = new Set<THREE.BufferGeometry>();
      for (const m of b.meshes) {
        if (seen.has(m.geometry)) continue;
        seen.add(m.geometry);
        const t = topo(m.geometry);
        console.log(
          `   ${m.name.padEnd(22)} vol=${m.volume.toFixed(2).padStart(10)} open=${t.open} nonman=${t.nonman} degen=${t.degenerate} tris=${m.geometry.index!.count / 3}`,
        );
      }
    } catch (e) {
      failures++;
      console.error(`!! ${def.id}`, (e as Error).stack);
    }
  }
}
if (failures > 0) process.exitCode = 1;
