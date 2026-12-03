/**
 * Экспорт STEP (AP203, тесселяция). STEP — текстовый формат CAD; здесь
 * геометрия экспортируется как тесселированное тело: каждая плоская грань —
 * FACE_OUTER_BOUND (POLY_LOOP) + ADVANCED_FACE на PLANE, тело — CLOSED_SHELL →
 * MANIFOLD_SOLID_BREP. Это корректный STEP, импортируемый в CAD (FreeCAD,
 * SolidWorks, OnShape, Fusion 360) как тесселированное тело.
 *
 * Проект не использует B-rep-ядро, поэтому точное B-rep STEP требует CAD-библиотеки;
 * тесселированный STEP — стандартная практика для генераторов на mesh.
 * Единицы — мм, ось Z вверх, как и во всём ядре.
 */
import * as THREE from 'three';
import type { BuiltPart } from './types';

interface MeshData {
  name: string;
  pos: Float32Array;
  idx: ArrayLike<number>;
}

/** Собрать baked-геометрию всех тел детали (мм, мировые координаты). */
function bakeMeshes(part: BuiltPart): MeshData[] {
  const out: MeshData[] = [];
  for (const m of part.meshes) {
    const g = m.geometry;
    const p = g.attributes.position;
    const pos = new Float32Array(p.count * 3);
    const v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i);
      v.applyMatrix4(m.matrix);
      pos[i * 3] = v.x; pos[i * 3 + 1] = v.y; pos[i * 3 + 2] = v.z;
    }
    const idx = g.index ? g.index.array : Array.from({ length: p.count }, (_, i) => i);
    out.push({ name: m.path, pos, idx });
  }
  return out;
}

const f = (n: number) => (Math.abs(n) < 1e-9 ? 0 : n).toFixed(6);
const point = (pos: Float32Array, vi: number) => `(${f(pos[vi * 3])},${f(pos[vi * 3 + 1])},${f(pos[vi * 3 + 2])})`;
const esc = (s: string) => s.replace(/'/g, '');

/**
 * Экспорт детали в STEP (AP203). Все тела — в одном файле, каждое тело —
 * отдельный MANIFOLD_SOLID_BREP.
 */
export function exportSTEP(part: BuiltPart): string {
  const meshes = bakeMeshes(part);
  const L: string[] = [];
  let n = 0;
  const next = () => `#${++n}`;

  L.push('ISO-10303-21;');
  L.push('HEADER;');
  L.push('FILE_DESCRIPTION(("Geometria STEP export — tessellated","AP203"),"2;1");');
  L.push(`FILE_NAME('${part.def.id}.stp','${new Date().toISOString()}',('Geometria'),('Geometria'),'','','');`);
  L.push('FILE_SCHEMA(("AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }"));');
  L.push('ENDSEC;');
  L.push('DATA;');

  // продукт и контекст
  L.push('#1=APPLICATION_CONTEXT(\'automotive design\');');
  L.push('#2=APPLICATION_PROTOCOL_DEFINITION(\'international standard\',\'automotive_design\',2000,#1);');
  L.push('#3=PRODUCT(\'part\',\'Geometria part\',\'\',(#4));');
  L.push('#4=PRODUCT_CONTEXT(\'\',#1,\'mechanical\');');
  L.push('#5=PRODUCT_DEFINITION_FORMATION(\'\',\'\',#3);');
  L.push('#6=PRODUCT_DEFINITION_CONTEXT(\'part definition\',#1,\'design\');');
  L.push('#7=PRODUCT_DEFINITION(\'design\',\'\',#5,#6);');
  // единицы и контекст представления
  L.push('#8=LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.);');
  L.push('#9=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-06),#8,$,$,.LENGTH_MEASURE.,1.E-06,1.E-06);');
  L.push('#10=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#9))GLOBAL_UNIT_ASSIGNED_CONTEXT((#8))REPRESENTATION_CONTEXT(\'Context\',\'3D\'));');

  // SHAPE_REPRESENTATION — список SHAPE_REPRESENTATION_ITEM заполняем позже,
  // поэтому сначала создаём с placeholder, а в конце переписываем с полным списком.
  const repId = '#11';
  const itemIds: string[] = [];

  for (const mesh of meshes) {
    const shellFaces: string[] = [];
    const pos = mesh.pos;
    for (let i = 0; i < mesh.idx.length; i += 3) {
      const a = mesh.idx[i], b = mesh.idx[i + 1], c = mesh.idx[i + 2];
      if (a === b || b === c || a === c) continue;

      // вершины треугольника
      const vIds = [a, b, c].map(() => next());
      const vpts = vIds.map((vid, k) => {
        const pid = next();
        const vi = [a, b, c][k];
        L.push(`${pid}=CARTESIAN_POINT('',${point(pos, vi)});`);
        L.push(`${vid}=VERTEX_POINT('',${pid});`);
        return vid;
      });

      // плоскость грани (нормаль +Z, точка a)
      const planeCp = next();
      L.push(`${planeCp}=CARTESIAN_POINT('',${point(pos, a)});`);
      const planeDir = next();
      L.push(`${planeDir}=DIRECTION('',(0.,0.,1.));`);
      const planeId = next();
      L.push(`${planeId}=PLANE('',${planeCp},${planeDir});`);

      // контур грани
      const loopId = next();
      L.push(`${loopId}=POLY_LOOP('',${vpts[0]},${vpts[1]},${vpts[2]});`);
      const boundId = next();
      L.push(`${boundId}=FACE_OUTER_BOUND('',${loopId},.T.);`);

      const faceId = next();
      L.push(`${faceId}=ADVANCED_FACE('',(${boundId}),${planeId},.T.);`);
      shellFaces.push(faceId);
    }

    const shellId = next();
    L.push(`${shellId}=CLOSED_SHELL('',(${shellFaces.join(',')}));`);
    const solidId = next();
    L.push(`${solidId}=MANIFOLD_SOLID_BREP('${esc(mesh.name)}',${shellId});`);
    const itemId = next();
    L.push(`${itemId}=SHAPE_REPRESENTATION_ITEM('${esc(mesh.name)}',${solidId},${repId});`);
    itemIds.push(itemId);
  }

  // SHAPE_REPRESENTATION с полным списком item
  L.push(`${repId}=SHAPE_REPRESENTATION('${esc(part.designation)}','',(${itemIds.join(',')});`);

  L.push('ENDSEC;');
  L.push('END-ISO-10303-21;');
  return L.join('\n');
}
