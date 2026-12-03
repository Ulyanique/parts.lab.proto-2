import * as THREE from 'three';
import { MATERIALS } from '@/catalog';

/**
 * Физически-корректные материалы (MeshPhysicalMaterial) + процедурная микроструктура поверхности:
 * зерно, шлифовка/точение, пятнистость покрытия. Рассчитывается в шейдере в координатах детали (мм),
 * поэтому не требует UV-развёрток и текстур, не зависит от масштаба и сглаживается по размеру пикселя.
 */

const NOISE_GLSL = /* glsl */ `
varying vec3 vMicroPos;
uniform vec4 uMicro;   // x: зерно (1/мм), y: высота рельефа (мм), z: вариация шероховатости, w: частота пятнистости (1/мм)
uniform vec3 uMicro2;  // x: амплитуда пятнистости, y: частота точения (1/мм), z: -
float mHash(vec3 p){ p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float mNoise(vec3 x){
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(mHash(i), mHash(i + vec3(1,0,0)), f.x), mix(mHash(i + vec3(0,1,0)), mHash(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(mHash(i + vec3(0,0,1)), mHash(i + vec3(1,0,1)), f.x), mix(mHash(i + vec3(0,1,1)), mHash(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float mFade(float f, float fw){ return 1.0 - smoothstep(0.25, 0.7, f * fw); }
float microHeight(vec3 p, float fw){
  float h = 0.0;
  float f1 = uMicro.x, f2 = uMicro.x * 2.7;
  h += (mNoise(p * f1) - 0.5) * 2.0 * mFade(f1, fw);
  h += (mNoise(p * f2 + 17.3) - 0.5) * 1.0 * mFade(f2, fw);
  if (uMicro2.y > 0.0) {
    float r = length(p.xy);
    float f3 = uMicro2.y;
    h += sin(r * f3 * 6.2831853 + mNoise(p * 2.0) * 4.0) * 0.7 * mFade(f3, fw);
  }
  return h;
}
`;

const cache = new Map<string, THREE.MeshPhysicalMaterial>();

export function getMaterial(id: string): THREE.MeshPhysicalMaterial {
  const hit = cache.get(id);
  if (hit) return hit;
  const d = MATERIALS[id] ?? MATERIALS.plain_steel;
  const m = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(d.color),
    metalness: d.metalness,
    roughness: d.roughness,
    clearcoat: d.clearcoat ?? 0,
    clearcoatRoughness: d.clearcoatRoughness ?? 0.2,
    sheen: d.sheen ?? 0,
    sheenRoughness: 0.55,
    sheenColor: new THREE.Color(0.35, 0.35, 0.36),
    iridescence: d.iridescence ?? 0,
    iridescenceIOR: d.iridescenceIOR ?? 1.3,
    iridescenceThicknessMinimum: (d.iridescenceThickness ?? [100, 400])[0],
    iridescenceThicknessMaximum: (d.iridescenceThickness ?? [100, 400])[1],
    specularIntensity: d.specularIntensity ?? 1,
    envMapIntensity: 1,
    side: THREE.DoubleSide, // скрывает микро-щели T-образных стыков после булевых операций
  });
  m.name = id;
  const mic = d.micro;
  if (mic) {
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uMicro = { value: new THREE.Vector4(mic.scale, mic.bump, mic.rough, mic.mottle) };
      shader.uniforms.uMicro2 = { value: new THREE.Vector3(mic.mottleAmp, mic.turned ?? 0, 0) };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vMicroPos;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvMicroPos = position;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\n' + NOISE_GLSL)
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          float mFw = length(fwidth(vMicroPos)) + 1e-6;
          float microH = microHeight(vMicroPos, mFw);
          float mottle = mNoise(vMicroPos * uMicro.w) - 0.5;
          roughnessFactor = clamp(roughnessFactor + uMicro.z * microH * 0.5 + uMicro2.x * mottle, 0.03, 1.0);
          microH *= uMicro.y;`,
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          {
            vec3 mSx = dFdx(-vViewPosition);
            vec3 mSy = dFdy(-vViewPosition);
            vec3 mR1 = cross(mSy, normal);
            vec3 mR2 = cross(normal, mSx);
            float mDet = dot(mSx, mR1) * faceDirection;
            vec3 mGrad = sign(mDet) * (dFdx(microH) * mR1 + dFdy(microH) * mR2);
            normal = normalize(abs(mDet) * normal - mGrad);
          }`,
        );
    };
    m.customProgramCacheKey = () => 'micro-v1';
  }
  cache.set(id, m);
  return m;
}

export function allMaterials(): THREE.MeshPhysicalMaterial[] {
  return [...cache.values()];
}

/** Студия: HDR-комната с софтбоксами для чётких физически правдоподобных отражений на металле. */
export function makeStudioEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const scene = new THREE.Scene();
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(60, 48, 24),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `varying vec3 vP; void main(){
        float h = normalize(vP).y;
        vec3 top = vec3(0.66,0.67,0.70), hor = vec3(0.40,0.41,0.43), bot = vec3(0.16,0.16,0.17);
        vec3 c = h > 0.0 ? mix(hor, top, pow(h, 0.55)) : mix(hor, bot, pow(-h, 0.45));
        gl_FragColor = vec4(c, 1.0); }`,
    }),
  );
  scene.add(dome);
  const panel = (w: number, h: number, power: number, pos: [number, number, number], tint = 0xffffff) => {
    const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(tint).multiplyScalar(power), side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    mesh.position.set(...pos);
    mesh.lookAt(0, 0, 0);
    scene.add(mesh);
  };
  panel(34, 34, 5.5, [0, 30, 4], 0xfff4e8); // верхний софтбокс
  panel(9, 34, 11, [-30, 9, 16], 0xfff1e0); // ключевой левый
  panel(7, 30, 9, [32, 8, -12], 0xe6f0ff); // контровой правый
  panel(40, 12, 1.6, [0, 4, 34], 0xffffff); // фронтальный заполняющий
  panel(26, 6, 5, [0, 12, -38], 0xffffff); // задний
  panel(60, 60, 1.1, [0, -22, 0], 0xd8dade); // пол
  panel(40, 16, 2.6, [42, 8, 24], 0xffffff); // боковые заполняющие
  panel(40, 16, 2.2, [-42, 6, -26], 0xffffff);
  panel(36, 14, 2.0, [14, 6, -42], 0xf2f6ff);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const rt = pmrem.fromScene(scene, 0.015);
  pmrem.dispose();
  scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    if (mesh.material) (mesh.material as THREE.Material).dispose();
  });
  return rt.texture;
}

/** Материал без шейдерных вставок — для экспорта в glTF. */
export function plainMaterial(id: string): THREE.MeshPhysicalMaterial {
  const d = MATERIALS[id] ?? MATERIALS.plain_steel;
  const m = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(d.color), metalness: d.metalness, roughness: Math.min(1, d.roughness + (d.micro?.rough ?? 0) * 0.15),
    clearcoat: d.clearcoat ?? 0, clearcoatRoughness: d.clearcoatRoughness ?? 0.2, sheen: d.sheen ?? 0,
    iridescence: d.iridescence ?? 0, iridescenceIOR: d.iridescenceIOR ?? 1.3, iridescenceThicknessMinimum: (d.iridescenceThickness ?? [100, 400])[0], iridescenceThicknessMaximum: (d.iridescenceThickness ?? [100, 400])[1],
  });
  m.name = d.name;
  return m;
}
