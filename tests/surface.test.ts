import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { buildPart } from '../src/core/build';
import { booleanOp, initBooleanKernel } from '../src/core/boolean';
import { mergeGeoms, prism, revolve, transformGeom } from '../src/core/geom';
import {
  assignSurface,
  SURFACE_PROCESSES,
  surfaceCode,
  surfaceProcess,
  surfaceSpecErrors,
  triangleCodes,
  withTriangleCodes,
} from '../src/core/surface';
import { auditPart } from '../src/core/audit';
import type { PartDef, Registry } from '../src/core/types';
import { PROCESS_LOOKS, PROCESS_SLOTS, processTable } from '../src/render/processLooks';
import { applySurfaceShader, patchShader, surfaceUniforms, SURFACE_SHADER_KEY } from '../src/render/surfaceShader';
import { buildStudio, STUDIO_DOME } from '../src/render/studio';
import { MATERIALS } from '../src/catalog';

await initBooleanKernel();

const dir = path.resolve('src/catalog/parts');
const parts: PartDef[] = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
const map = new Map(parts.map((p) => [p.id, p]));
const reg: Registry = {
  part: (id) => map.get(id),
  density: (m) => MATERIALS[m]?.density ?? 7850,
  materialName: (m) => MATERIALS[m]?.name ?? m,
};

/** У трёх вершин каждого треугольника один код; возвращает множество процессов. */
function processesOf(g: THREE.BufferGeometry): Set<string> {
  const s = g.getAttribute('surface');
  assert.ok(s, 'нет атрибута surface');
  const idx = g.index!;
  const out = new Set<string>();
  for (let t = 0; t < idx.count; t += 3) {
    const a = s.getX(idx.getX(t)),
      b = s.getX(idx.getX(t + 1)),
      c = s.getX(idx.getX(t + 2));
    assert.ok(a === b && b === c, `треугольник ${t / 3}: коды вершин ${a}/${b}/${c}`);
    out.add(surfaceProcess(a) ?? 'none');
  }
  return out;
}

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

test('surface: коды стабильны — порядок списка совпадает с proto-3 и является контрактом атрибута', () => {
  assert.deepEqual(SURFACE_PROCESSES.slice(0, 12), [
    'forged',
    'trimmed',
    'turned',
    'ground',
    'polished',
    'rolled',
    'tapped',
    'drawn',
    'stamped',
    'sheared',
    'molded',
    'milled',
  ]);
  assert.equal(surfaceCode('forged'), 1);
  assert.equal(surfaceProcess(0), null);
  for (const p of SURFACE_PROCESSES) assert.equal(surfaceProcess(surfaceCode(p)), p);
});

test('surface: разметка призмы — торцы, фаски и грани «под ключ»', () => {
  const g = prism({ n: 6, s: 10, z0: 0, z1: 4, top: { r0: 4.6, ang: 30 }, bot: { r0: 4.6, ang: 30 } });
  const r = assignSurface(g, { fallback: { all: 'forged', clip: 'trimmed' }, clipApothem: 5 });
  assert.deepEqual(processesOf(r), new Set(['forged', 'trimmed']));
  const r2 = assignSurface(g, {
    rules: { end: 'ground', chamfer: 'turned' },
    fallback: { all: 'forged', clip: 'trimmed' },
    clipApothem: 5,
  });
  assert.deepEqual(processesOf(r2), new Set(['ground', 'turned', 'trimmed']));
  // разметка не трогает исходную геометрию (она может лежать в кэше)
  assert.equal(g.getAttribute('surface'), undefined);
});

test('surface: вершины раздваиваются только на границах процессов, форма и объём не меняются', () => {
  const g = cylinder(5, 0, 10);
  const codes = new Uint8Array(g.index!.count / 3).fill(surfaceCode('turned'));
  const same = withTriangleCodes(g, codes);
  assert.equal(same.getAttribute('position').count, g.getAttribute('position').count);
  const r = assignSurface(g, { rules: { end: 'ground', side: 'drawn' } });
  assert.deepEqual(processesOf(r), new Set(['ground', 'drawn']));
  assert.ok(r.getAttribute('position').count >= g.getAttribute('position').count);
  assert.equal(r.index!.count, g.index!.count);
});

test('surface: без правил узла метки операндов сохраняются, правила заменяют их по классам', () => {
  const g = assignSurface(cylinder(5, 0, 10), { rules: { all: 'tapped' } });
  assert.equal(assignSurface(g, { fallback: { all: 'turned' } }), g);
  const r = assignSurface(g, { rules: { end: 'ground' }, fallback: { all: 'turned' } });
  assert.deepEqual(processesOf(r), new Set(['tapped', 'ground']));
});

test('surface: метки переживают transform и объединение', () => {
  const a = assignSurface(cylinder(5, 0, 10), { rules: { all: 'ground' } });
  const b = cylinder(3, 12, 14); // без меток
  const t = transformGeom(a, new THREE.Matrix4().makeTranslation(1, 2, 3));
  assert.deepEqual(processesOf(t), new Set(['ground']));
  const m = mergeGeoms([t, b]);
  assert.deepEqual(processesOf(m), new Set(['ground', 'none']));
});

test('surface: булево ядро переносит метку каждого треугольника операнда', () => {
  const box = assignSurface(new THREE.BoxGeometry(8, 8, 8), { rules: { all: 'forged' } });
  const hole = assignSurface(cylinder(2, -6, 6, 64), { rules: { all: 'tapped' } });
  const r = booleanOp('subtract', box, [hole]);
  assert.deepEqual(processesOf(r), new Set(['forged', 'tapped']));
  const codes = triangleCodes(r)!;
  const pos = r.getAttribute('position'),
    idx = r.index!;
  for (let t = 0; t < codes.length; t++) {
    let rMax = 0;
    for (let k = 0; k < 3; k++)
      rMax = Math.max(rMax, Math.hypot(pos.getX(idx.getX(3 * t + k)), pos.getY(idx.getX(3 * t + k))));
    // стенка отверстия — от цилиндра, всё остальное — от куба
    assert.equal(codes[t], rMax < 2.01 ? surfaceCode('tapped') : surfaceCode('forged'), `треугольник ${t}`);
  }
});

test('surface: описание surface проверяется аудитом', () => {
  assert.deepEqual(surfaceSpecErrors('turned'), []);
  assert.deepEqual(surfaceSpecErrors({ side: 'ground', clip: 'trimmed' }), []);
  assert.equal(surfaceSpecErrors('lapped').length, 1);
  assert.equal(surfaceSpecErrors({ top: 'turned' }).length, 1);
  const def = structuredClone(map.get('iso2338')!);
  (def.components[0].node as Record<string, unknown>).surface = { side: 'honed' };
  assert.ok(auditPart(def, { materials: MATERIALS }).some((f) => f.code === 'surface' && f.level === 'error'));
});

/** Ожидаемые процессы деталей каталога (по умолчанию: материал из слота default). */
const EXPECTED: Record<string, Record<string, string[]>> = {
  iso4014: { Головка: ['forged', 'trimmed'], Стержень: ['drawn'], Резьба: ['rolled'] },
  iso4032: { Гайка: ['forged', 'trimmed', 'tapped'] },
  iso4762: { Головка: ['forged'], Стержень: ['drawn'], Резьба: ['rolled'] },
  iso7089: { Шайба: ['stamped', 'sheared'] },
  iso2338: { Штифт: ['ground', 'turned'] },
  iso3290: { Шарик: ['polished'] },
  iso3601: { Кольцо: ['molded'] },
  iso15_6xxx: { 'Внутреннее кольцо': ['ground'], 'Наружное кольцо': ['ground'], 'Шарик 1/Шарик': ['polished'] },
  iso15_nu: { Сепаратор: ['turned', 'milled'], 'Ролик 1/Ролик': ['ground'] },
};

test('surface: каждый треугольник каталога размечен, процессы деталей соответствуют технологии', () => {
  for (const def of parts) {
    const b = buildPart(def, {}, reg);
    for (const m of b.meshes) {
      const ps = processesOf(m.geometry);
      assert.ok(!ps.has('none'), `${def.id}/${m.path}: неразмеченные треугольники`);
      const want = EXPECTED[def.id]?.[m.path];
      if (want) assert.deepEqual([...ps].sort(), [...want].sort(), `${def.id}/${m.path}`);
    }
  }
});

test('surface: шероховатость поверхностей каталога — обработанное не зеркало, полированное не ниже 0,06', () => {
  /*
   * Итоговая шероховатость = материал + вклад процесса × (1 − cover). Обработанная поверхность
   * (точение, шлифование…) — не зеркало: Ra ≥ 0,1 мкм. Ниже 0,2 допускается только полирование
   * и накатанная резьба (proto-3: тест появился после зеркальных колец из ШХ15 0,12 − 0,06).
   */
  const seen = new Map<string, number>();
  for (const def of parts) {
    const slots = Object.entries(def.materials ?? {});
    const variants: Record<string, string>[] = [{}];
    for (const [slot, s] of slots) for (const o of s.options) variants.push({ [slot]: o });
    for (const sel of variants) {
      for (const m of buildPart(def, {}, reg, sel).meshes) {
        const mat = MATERIALS[m.material];
        for (const p of processesOf(m.geometry)) {
          const look = PROCESS_LOOKS[p as keyof typeof PROCESS_LOOKS];
          seen.set(`${m.material}/${p}`, mat.roughness + look.rough * (1 - (mat.cover ?? 0)));
        }
      }
    }
  }
  assert.ok(seen.size > 20);
  for (const [key, r] of seen) {
    const floor = key.endsWith('/polished') ? 0.06 : key.endsWith('/rolled') ? 0.15 : 0.2;
    assert.ok(r >= floor - 1e-9, `${key}: ${r.toFixed(3)} < ${floor}`);
    assert.ok(r <= 0.9, `${key}: ${r.toFixed(3)} > 0.9`);
  }
});

test('materials: у каждого материала есть микрорельеф или полное покрытие, cover в 0…1', () => {
  for (const [key, d] of Object.entries(MATERIALS)) {
    assert.ok(d.micro !== undefined || d.cover === 1, key);
    assert.ok(d.cover !== undefined && d.cover >= 0 && d.cover <= 1, `${key}: cover`);
  }
  const u = surfaceUniforms(MATERIALS.zinc_blue);
  assert.deepEqual((u.uMicro.value as THREE.Vector4).toArray(), [22, 0.004, 0.1, 3.08]);
  assert.equal((u.uMicro2.value as THREE.Vector4).z, 0.6);
  assert.equal((surfaceUniforms(MATERIALS.rubber_nbr).uMicro2.value as THREE.Vector4).z, 1);
});

test('materials: блёстки цинка только у горячего цинкования, uMicro2.w = 1 / размер кристалла', () => {
  // Остальные материалы не платят за ячейки Вороного: при w = 0 ветка шейдера пропускается.
  for (const [key, d] of Object.entries(MATERIALS)) {
    const w = (surfaceUniforms(d).uMicro2.value as THREE.Vector4).w;
    if (key === 'hdg') assert.ok(Math.abs(w - 1 / 2.5) < 1e-12, `hdg: ${w}`);
    else assert.equal(w, 0, key);
  }
  const { fragment } = patchShader(THREE.ShaderLib.physical.vertexShader, THREE.ShaderLib.physical.fragmentShader);
  assert.ok(fragment.includes('vec4 sCell(vec3 p)'));
  assert.ok(fragment.includes('if (uMicro2.w > 0.0)'));
  assert.ok(/float sHeight = [^;]*\+ sSpH;/.test(fragment), 'наклон граней кристаллов входит в высоту микрорельефа');
  assert.ok(/roughnessFactor = clamp\([^;]*\+ sSpR, /.test(fragment), 'шероховатость по кристаллам');
});

test('shader: вставки находят свои места в шейдере MeshPhysicalMaterial текущей версии three.js', () => {
  const { vertex, fragment } = patchShader(
    THREE.ShaderLib.physical.vertexShader,
    THREE.ShaderLib.physical.fragmentShader,
  );
  assert.ok(vertex.includes('attribute float surface;'));
  assert.ok(vertex.includes('vSurf = surface;'));
  assert.ok(vertex.includes('vGen = mix('));
  assert.ok(vertex.includes('vCirc ='));
  assert.ok(fragment.includes(`uniform vec4 uProcA[${PROCESS_SLOTS}];`));
  assert.ok(fragment.includes('roughnessFactor = clamp('));
  assert.ok(fragment.includes('sAniso'));
  assert.ok(!fragment.includes('#include <lights_physical_fragment>'));
  assert.ok(!fragment.includes('vec2 anisotropyV = anisotropyVector;'));
  assert.ok(!fragment.includes('tbn[ 1 ] * anisotropyV.x'));
  // толщина плёнки хромата по пятнам, а не максимум диапазона
  assert.ok(fragment.includes('mix(iridescenceThicknessMinimum, iridescenceThicknessMaximum, sFilm)'));
  assert.ok(!fragment.includes('material.iridescenceThickness = iridescenceThicknessMaximum;'));
});

test('shader: анизотропия поперёк окружности мала, таблица процессов занимает все слоты', () => {
  for (const [name, look] of Object.entries(PROCESS_LOOKS)) {
    if (look.across === 'circumference') assert.ok(look.aniso <= 0.12, name);
  }
  const t = processTable();
  assert.equal(t.a.length, PROCESS_SLOTS);
  assert.equal(t.b.length, PROCESS_SLOTS);
  assert.deepEqual(t.a[0], [0, 0, 0, 0]);
  assert.deepEqual(t.a[surfaceCode('turned')], [0, 0.55, 0, 1]);
  assert.equal(t.a[surfaceCode('drawn')][2], 1);
});

test('shader: материалы делят одну программу, onBeforeCompile подставляет uniform материала', () => {
  const m = new THREE.MeshPhysicalMaterial();
  applySurfaceShader(m, MATERIALS.brass);
  assert.equal(m.customProgramCacheKey(), SURFACE_SHADER_KEY);
  assert.equal(m.anisotropy, 1);
  const shader = {
    uniforms: {} as Record<string, THREE.IUniform>,
    vertexShader: THREE.ShaderLib.physical.vertexShader,
    fragmentShader: THREE.ShaderLib.physical.fragmentShader,
  };
  m.onBeforeCompile(shader as never, undefined as never);
  assert.deepEqual(Object.keys(shader.uniforms).sort(), ['uMicro', 'uMicro2', 'uProcA', 'uProcB']);
  assert.ok(shader.fragmentShader.includes('sPattern'));
  m.dispose();
});

test('studio: софтбоксы ярче горизонта не более чем в 20 раз, вертикальные панели уходят ниже горизонта', () => {
  const studio = buildStudio();
  const horizon = Math.max(...STUDIO_DOME.horizon);
  const boxes = studio.children.filter(
    (o): o is THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial> =>
      o instanceof THREE.Mesh && o.geometry instanceof THREE.PlaneGeometry,
  );
  assert.ok(boxes.length > 5);
  for (const b of boxes) {
    const c = b.material.uniforms.uColor.value as THREE.Color;
    assert.ok(Math.max(c.r, c.g, c.b) / horizon <= 20, `софтбокс ${b.position.toArray()}`);
  }
  // камера смотрит сверху: вертикальная стенка отражает направление вниз, там тоже нужны блики
  assert.ok(boxes.filter((b) => b.position.y - b.geometry.parameters.height / 2 < -15).length >= 4);
  studio.traverse((o) => {
    const mesh = o as THREE.Mesh;
    mesh.geometry?.dispose();
    (mesh.material as THREE.Material | undefined)?.dispose();
  });
});
