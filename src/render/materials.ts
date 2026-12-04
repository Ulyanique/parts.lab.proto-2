import * as THREE from 'three';
import { MATERIALS, type MaterialDef } from '@/catalog';
import { applySurfaceShader } from './surfaceShader';

export { makeStudioEnvironment } from './studio';

/**
 * Физически-корректные материалы (MeshPhysicalMaterial) + процедурный микрорельеф: процесс
 * поверхности по атрибуту `surface` (точение, высадка, шлифование…) и зерно/пятна покрытия
 * материала (src/render/surfaceShader.ts). Текстур и UV-развёрток нет; все материалы делят
 * одну программу шейдера, различаясь только uniform.
 */

const cache = new Map<string, THREE.MeshPhysicalMaterial>();

function physical(d: MaterialDef): THREE.MeshPhysicalMaterial {
  const [tmin, tmax] = d.iridescenceThickness ?? [100, 400];
  return new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(d.color),
    metalness: d.metalness,
    roughness: d.roughness,
    clearcoat: d.clearcoat ?? 0,
    clearcoatRoughness: d.clearcoatRoughness ?? 0.2,
    iridescence: d.iridescence ?? 0,
    iridescenceIOR: d.iridescenceIOR ?? 1.3,
    iridescenceThicknessRange: [tmin, tmax],
    envMapIntensity: 1,
  });
}

export function getMaterial(id: string): THREE.MeshPhysicalMaterial {
  const hit = cache.get(id);
  if (hit) return hit;
  const d = MATERIALS[id] ?? MATERIALS.plain_steel;
  const m = physical(d);
  m.side = THREE.DoubleSide; // скрывает микро-щели T-образных стыков после булевых операций
  applySurfaceShader(m, d);
  m.name = id;
  cache.set(id, m);
  return m;
}

export function allMaterials(): THREE.MeshPhysicalMaterial[] {
  return [...cache.values()];
}

/** Материал без шейдерных вставок — для экспорта в glTF (микрорельеф заменён средней шероховатостью). */
export function plainMaterial(id: string): THREE.MeshPhysicalMaterial {
  const d = MATERIALS[id] ?? MATERIALS.plain_steel;
  const m = physical(d);
  m.roughness = Math.min(1, d.roughness + (d.micro?.rough ?? 0) * 0.15);
  m.name = d.name;
  return m;
}
