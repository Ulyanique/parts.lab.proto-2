import * as THREE from 'three';
import type { MaterialDef } from '@/catalog';
import { PROCESS_SLOTS, processTable } from './processLooks';

/**
 * Процедурный микрорельеф в шейдере MeshPhysicalMaterial: два слоя.
 *
 * 1. Процесс поверхности — по атрибуту `surface` сетки (коды `SURFACE_PROCESSES`, src/core/surface.ts):
 *    полосы точения вдоль образующей, продольные риски тянутого прутка, «корка» высадки… Плюс
 *    анизотропия отражения: блик вытягивается поперёк рисок.
 * 2. Материал и покрытие — по `MaterialDef.micro`: зерно, пятна цинка по шероховатости и яркости,
 *    блёстки (spangle) горячего цинка — ячейки Вороного с наклоном грани по кристаллу.
 *    `cover` ослабляет первый слой.
 *
 * Порт proto-3 (`arena/cbe7fd77`, `src/viewer/materials/surfaceShader.ts`, ключ `parts-surface-v2`).
 * Отличие: длина вдоль образующей (`vGen`) считается в вершинном шейдере из позиции и нормали,
 * а не берётся из UV — в proto-2 UV у результатов булевых операций нулевые, а шейдер от UV не зависит.
 *
 * Шум считается в координатах детали (мм), поэтому не зависит от масштаба, а детали мельче
 * пикселя плавно гасятся по `fwidth` и не дают муара.
 */
export const SURFACE_SHADER_KEY = 'parts-surface-v2';

const COMMON_GLSL = /* glsl */ `
varying vec3 vMicroPos;
varying float vSurf;
varying float vGen;
varying vec3 vCirc;
varying vec3 vAxis;
uniform vec4 uMicro;
uniform vec4 uMicro2;
uniform vec4 uProcA[${PROCESS_SLOTS}];
uniform vec4 uProcB[${PROCESS_SLOTS}];
float sHash(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float sNoise(vec3 x) {
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(sHash(i), sHash(i + vec3(1, 0, 0)), f.x), mix(sHash(i + vec3(0, 1, 0)), sHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(sHash(i + vec3(0, 0, 1)), sHash(i + vec3(1, 0, 1)), f.x), mix(sHash(i + vec3(0, 1, 1)), sHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float sNoise1(float x, float seed) {
  float i = floor(x); float f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(sHash(vec3(i, seed, 0.0)), sHash(vec3(i + 1.0, seed, 0.0)), f);
}
// Ячейки Вороного в 3D (координаты в размерах ячейки): xyz — центр ближайшей ячейки,
// w — расстояние до границы с соседней (≈ d2 − d1, непрерывно и равно 0 на границе).
vec4 sCell(vec3 p) {
  vec3 i = floor(p); vec3 f = fract(p);
  float d1 = 8.0; float d2 = 8.0; vec3 c = vec3(0.0);
  for (int z = -1; z <= 1; z++) for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec3 g = vec3(float(x), float(y), float(z));
    vec3 o = 0.05 + 0.9 * vec3(sHash(i + g), sHash(i + g + 19.1), sHash(i + g + 47.3));
    float d = length(g + o - f);
    if (d < d1) { d2 = d1; d1 = d; c = i + g + o; } else if (d < d2) { d2 = d; }
  }
  return vec4(c, d2 - d1);
}
// Гашение частоты f (1/мм) при размере пикселя fw (мм): без муара на мелких деталях.
// Период короче ~3 пикселей уже не рисуется: рельеф через dFdx на нём даёт «песок» и муар.
float sFade(float f, float fw) { return 1.0 - smoothstep(0.15, 0.4, f * fw); }
// Рисунок процесса: x — вариация шероховатости, y — высота; обе примерно в −1…1.
vec2 sPattern(int kind, vec3 p, float v, float freq, float feed, float fwP, float fwV) {
  if (kind == 1) {
    float b = 0.0, amp = 0.5, tot = 0.0, f = freq;
    for (int i = 0; i < 4; i++) {
      b += (sNoise1(v * f, float(i) * 7.0) - 0.5) * amp * sFade(f, fwV);
      tot += amp; amp *= 0.62; f *= 4.0;
    }
    b = b / tot * 2.6;
    b *= 0.75 + 0.5 * sNoise(p * 0.35);
    float g = feed > 0.0 ? sin(v / feed * 6.2831853) * sFade(1.0 / feed, fwV) : 0.0;
    return vec2(b, 0.6 * b + 0.4 * g);
  }
  if (kind == 2) {
    vec3 q = vec3(p.xy * freq, p.z * freq * 0.03);
    float a = (sNoise(q) - 0.5) * sFade(freq, fwP) + (sNoise(q * 2.7 + 5.1) - 0.5) * 0.5 * sFade(freq * 2.7, fwP);
    return vec2(a * 1.6, a * 1.6);
  }
  if (kind == 3) {
    float a = (sNoise(p * freq) - 0.5) * sFade(freq, fwP) + (sNoise(p * freq * 3.1 + 9.7) - 0.5) * 0.45 * sFade(freq * 3.1, fwP);
    return vec2(a * 1.5, a * 1.5);
  }
  if (kind == 4) {
    vec3 q = vec3(p.x * freq * 0.04, p.y * freq, p.z * freq);
    float a = (sNoise(q) - 0.5) * sFade(freq, fwP);
    return vec2(a * 1.6, a * 1.6);
  }
  return vec2(0.0);
}
`;

const ROUGHNESS_GLSL = /* glsl */ `
#include <roughnessmap_fragment>
int sCode = clamp(int(vSurf + 0.5), 0, ${PROCESS_SLOTS - 1});
vec4 sA = uProcA[sCode];
vec4 sB = uProcB[sCode];
float sW = 1.0 - uMicro2.z;
float sFwP = length(fwidth(vMicroPos)) + 1e-6;
float sFwV = fwidth(vGen) + 1e-6;
vec2 sPat = sPattern(int(sA.w + 0.5), vMicroPos, vGen, sB.y, sB.w, sFwP, sFwV);
float sGrain = 0.0;
if (uMicro.x > 0.0) {
  sGrain = (sNoise(vMicroPos * uMicro.x) - 0.5) * 2.0 * sFade(uMicro.x, sFwP)
         + (sNoise(vMicroPos * uMicro.x * 2.7 + 17.3) - 0.5) * sFade(uMicro.x * 2.7, sFwP);
}
float sMottle = uMicro.w > 0.0 ? sNoise(vMicroPos * uMicro.w) - 0.5 : 0.0;
// Блёстки цинка (spangle) горячего цинкования: кристаллы ~мм, у каждого своя шероховатость, яркость
// и наклон грани — соседние кристаллы ловят свет по-разному. Границы зёрен шероховатее и чуть утоплены.
// Рецепт — mat.lab.proto-2 «galvanized» (ячейки, тон и шероховатость по id, +шероховатость на границах);
// наклон грани по ячейке — наше дополнение: блеск «вспыхивает» по кристаллам при повороте.
float sSpR = 0.0, sSpT = 0.0, sSpH = 0.0;
if (uMicro2.w > 0.0) {
  vec3 sQ = vMicroPos * uMicro2.w;
  vec4 sC = sCell(sQ);
  float sId = sHash(sC.xyz * 1.37 + 3.1);
  float sFadeC = sFade(uMicro2.w, sFwP);
  float sEdge = (1.0 - smoothstep(0.0, 0.05, sC.w)) * sFade(uMicro2.w * 10.0, sFwP);
  sSpR = sFadeC * ((sId - 0.5) * 0.22 + 0.05 * sEdge);
  sSpT = sFadeC * (sId - 0.5) * 0.1;
  vec3 sDir = vec3(sHash(sC.xyz + 7.7), sHash(sC.xyz + 13.3), sHash(sC.xyz + 29.9)) - 0.5;
  // Высота (мм) линейна внутри ячейки и плавно уходит в ноль у границы — без скачка на шве.
  sSpH = sFadeC * (0.02 * dot(sQ - sC.xyz, sDir) * smoothstep(0.0, 0.3, sC.w) - 0.002 * sEdge) / uMicro2.w;
}
roughnessFactor = clamp(roughnessFactor + sW * (sA.x + sB.x * sPat.x) + uMicro.z * sGrain * 0.5 + uMicro2.x * sMottle + sSpR, 0.03, 1.0);
diffuseColor.rgb *= (1.0 + uMicro2.y * sMottle * 2.0) * (1.0 + sSpT);
float sHeight = sW * sB.z * sPat.y + uMicro.y * sGrain + sSpH;
float sAniso = sW * sA.y;
// Торец (нормаль вдоль оси): круговые риски сходятся в центре, и полная анизотропия рисует резкую
// «звезду». На реальном торце она едва заметна — ослабляем в пять раз.
sAniso *= 1.0 - 0.8 * smoothstep(0.7, 0.95, abs(dot(normalize(vNormal), normalize(vAxis))));
float sAcross = sA.z;
// Толщина плёнки покрытия (хромат) плавно гуляет пятнами: отсюда радужные переливы жёлтого цинка.
float sFilm = clamp(0.5 + (sNoise(vMicroPos * 0.12 + 4.1) - 0.5) * 1.6 + (sNoise(vMicroPos * 0.5 + 11.7) - 0.5) * 0.4, 0.0, 1.0);
`;

// Наклон нормали по высоте микрорельефа через производные в экранном пространстве (как bump map).
const NORMAL_GLSL = /* glsl */ `
#include <normal_fragment_maps>
{
  vec3 sSx = dFdx(-vViewPosition);
  vec3 sSy = dFdy(-vViewPosition);
  vec3 sR1 = cross(sSy, normal);
  vec3 sR2 = cross(normal, sSx);
  float sDet = dot(sSx, sR1) * faceDirection;
  vec3 sGrad = sign(sDet) * (dFdx(sHeight) * sR1 + dFdy(sHeight) * sR2);
  normal = normalize(abs(sDet) * normal - sGrad);
}
`;

const ANISO_FROM = 'vec2 anisotropyV = anisotropyVector;';
// Сила анизотропии — по процессу; направление задаётся ниже собственным базисом, поэтому вектор
// всегда (1, 0): шероховатость растёт вдоль sT.
const ANISO_TO = 'vec2 anisotropyV = vec2(sAniso, 0.0);';
const FRAME_FROM = [
  'material.anisotropyT = tbn[ 0 ] * anisotropyV.x + tbn[ 1 ] * anisotropyV.y;',
  'material.anisotropyB = tbn[ 1 ] * anisotropyV.x - tbn[ 0 ] * anisotropyV.y;',
];
/*
 * Базис рисок строится по оси детали, а не по производным UV: у UV тела вращения есть шов, а у
 * результатов булевых операций UV нулевые — базис three.js вырождается, нормаль становится NaN.
 * vCirc — направление по окружности в координатах камеры, ортогонализуется к возмущённой нормали.
 * На оси (r → 0) направление не определено — берётся любое перпендикулярное нормали.
 */
const FRAME_TO = /* glsl */ `
{
  vec3 sC = vCirc - normal * dot(normal, vCirc);
  if (dot(sC, sC) < 1e-8) sC = abs(normal.x) < 0.9 ? cross(normal, vec3(1.0, 0.0, 0.0)) : cross(normal, vec3(0.0, 1.0, 0.0));
  sC = normalize(sC);
  vec3 sP = normalize(cross(normal, sC));
  material.anisotropyT = sAcross < 0.5 ? sP : sC;
  material.anisotropyB = sAcross < 0.5 ? sC : sP;
}
`;

// Без карты толщины three.js берёт максимум диапазона; берём точку диапазона по пятнам sFilm.
const FILM_FROM = 'material.iridescenceThickness = iridescenceThicknessMaximum;';
const FILM_TO = 'material.iridescenceThickness = mix(iridescenceThicknessMinimum, iridescenceThicknessMaximum, sFilm);';

/** Чанк освещения с анизотропией по процессу поверхности. Бросает ошибку, если three.js изменил чанк. */
export function patchedLightsChunk(): string {
  let chunk = THREE.ShaderChunk.lights_physical_fragment;
  for (const from of [ANISO_FROM, ...FRAME_FROM, FILM_FROM]) {
    if (!chunk.includes(from)) throw new Error(`three.js: в lights_physical_fragment нет «${from}»`);
  }
  chunk = chunk.replace(ANISO_FROM, ANISO_TO).replace(FRAME_FROM[0], FRAME_TO).replace(FRAME_FROM[1], '');
  return chunk.replace(FILM_FROM, FILM_TO);
}

// Длина вдоль образующей, мм: на боковой поверхности — z, на торце — радиус (как «turned»-развёртка proto-3).
const VERTEX_GLSL = `#include <begin_vertex>
vMicroPos = position;
vSurf = surface;
vGen = mix(position.z, length(position.xy), abs(normalize(objectNormal).z));
vCirc = (modelViewMatrix * vec4(-position.y, position.x, 0.0, 0.0)).xyz;
vAxis = (modelViewMatrix * vec4(0.0, 0.0, 1.0, 0.0)).xyz;`;

/** Подменяет фрагменты шейдера; каждая вставка проверяется, чтобы обновление three.js не сломало её молча. */
export function patchShader(vertex: string, fragment: string): { vertex: string; fragment: string } {
  const swap = (src: string, from: string, to: string) => {
    if (!src.includes(from)) throw new Error(`three.js: в шейдере нет ${from}`);
    return src.replace(from, to);
  };
  let v = swap(
    vertex,
    '#include <common>',
    '#include <common>\nattribute float surface;\nvarying vec3 vMicroPos;\nvarying float vSurf;\nvarying float vGen;\nvarying vec3 vCirc;\nvarying vec3 vAxis;',
  );
  v = swap(v, '#include <begin_vertex>', VERTEX_GLSL);
  let f = swap(fragment, '#include <common>', '#include <common>\n' + COMMON_GLSL);
  f = swap(f, '#include <roughnessmap_fragment>', ROUGHNESS_GLSL);
  f = swap(f, '#include <normal_fragment_maps>', NORMAL_GLSL);
  f = swap(f, '#include <lights_physical_fragment>', patchedLightsChunk());
  return { vertex: v, fragment: f };
}

const TABLE = processTable();
const vec4s = (rows: number[][]) => rows.map((r) => new THREE.Vector4(r[0], r[1], r[2], r[3]));

/** Значения uniform для материала каталога. */
export function surfaceUniforms(d: MaterialDef): Record<string, THREE.IUniform> {
  const m = d.micro;
  return {
    uMicro: { value: new THREE.Vector4(m?.scale ?? 0, m?.bump ?? 0, m?.rough ?? 0, m?.mottle ?? 0) },
    uMicro2: { value: new THREE.Vector4(m?.mottleAmp ?? 0, m?.tint ?? 0, d.cover ?? 0, m?.spangle ? 1 / m.spangle : 0) },
    uProcA: { value: vec4s(TABLE.a) },
    uProcB: { value: vec4s(TABLE.b) },
  };
}

/** Подключает микрорельеф к материалу. Анизотропия включается, чтобы three.js собрал её ветку шейдера. */
export function applySurfaceShader(m: THREE.MeshPhysicalMaterial, d: MaterialDef): void {
  m.anisotropy = 1;
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, surfaceUniforms(d));
    const out = patchShader(shader.vertexShader, shader.fragmentShader);
    shader.vertexShader = out.vertex;
    shader.fragmentShader = out.fragment;
  };
  m.customProgramCacheKey = () => SURFACE_SHADER_KEY;
}
