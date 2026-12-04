/**
 * Пары тел сборки, которые занимают общий объём (врезание), — булево пересечение в том же ядре
 * Manifold, что строит детали. Нужна для тестов целостности (LABS EN-23): касание допустимо,
 * перекрытие — нет. Ядро до вызова инициализирует вызывающий (initBooleanKernel).
 *
 * Порог — доля объёма меньшего тела (как у proto-3, 0,05 %): по касающимся граням булево
 * пересечение даёт «щепки» хорды тесселяции, а настоящее врезание сразу на порядки больше.
 * Независимая проверка (trimesh + FCL, глубинный порог) — scripts/independent/check.py.
 */
import * as THREE from 'three';
import { intersectionVolume } from './boolean';
import { transformGeom, volumeOf } from './geom';
import type { BuiltPart } from './types';

export interface Overlap {
  a: string;
  b: string;
  volume: number; // мм³
  frac: number; // доля объёма меньшего тела
}

export function findOverlaps(part: BuiltPart, minFrac = 5e-4): Overlap[] {
  const world = part.meshes.map((m) => {
    const g = transformGeom(m.geometry, m.matrix);
    g.computeBoundingBox();
    return { name: m.path || m.name, g, box: g.boundingBox!.clone(), vol: Math.abs(volumeOf(g)) };
  });
  const out: Overlap[] = [];
  try {
    for (let i = 0; i < world.length; i++) {
      for (let j = i + 1; j < world.length; j++) {
        const A = world[i], B = world[j];
        if (!A.box.intersectsBox(B.box)) continue;
        const box = A.box.clone().intersect(B.box);
        const size = box.getSize(new THREE.Vector3());
        if (Math.min(size.x, size.y, size.z) <= 1e-6) continue; // касание по грани габарита
        const volume = intersectionVolume(A.g, B.g);
        const frac = volume / Math.max(1e-12, Math.min(A.vol, B.vol));
        if (frac > minFrac) out.push({ a: A.name, b: B.name, volume, frac });
      }
    }
  } finally {
    for (const w of world) w.g.dispose();
  }
  return out;
}
