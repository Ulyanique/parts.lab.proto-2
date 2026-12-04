import fs from 'fs';
import path from 'path';
import * as THREE from 'three';
import { buildPart } from '../src/core/build';
import { auditGeometry } from '../src/core/topology';
import type { PartDef, Registry } from '../src/core/types';
import { initBooleanKernel } from '../src/core/boolean';

// булево ядро manifold-3d (WASM) — до первой сборки детали
await initBooleanKernel();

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
        const t = auditGeometry(m.geometry, { weld: 1e-3 });
        console.log(
          `   ${m.name.padEnd(22)} vol=${m.volume.toFixed(2).padStart(10)} open=${t.openEdges} nonman=${t.nonManifoldEdges} winding=${t.inconsistentWindingEdges} degen=${t.degenerate} tris=${t.triangles}`,
        );
        if (t.invalid > 0) {
          failures++;
          console.error(`!! ${def.id}/${m.name}: invalid=${t.invalid}`);
        }
      }
    } catch (e) {
      failures++;
      console.error(`!! ${def.id}`, (e as Error).stack);
    }
  }
}
if (failures > 0) process.exitCode = 1;
