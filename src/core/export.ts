import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import type { BuiltPart } from './types';
import materialsJson from '../catalog/materials.json';
import { plainMaterial } from '@/render/materials';

const MATERIALS = materialsJson as Record<string, { name: string; density: number; color: string; metalness?: number; roughness?: number }>;

const TR: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p',
  р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

/** Имя файла из обозначения детали. */
export function fileBase(part: BuiltPart): string {
  const t = part.designation.toLowerCase().split('').map((c) => TR[c] ?? c).join('');
  return t.replace(/×/g, 'x').replace(/[^a-z0-9.+-]+/g, '_').replace(/^_+|_+$/g, '') || part.def.id;
}

export function saveBlob(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}

/** Тело детали в мировых координатах (мм, Z вверх): позиции, нормали и индексы треугольников. */
export interface Baked { name: string; material: string; pos: Float32Array; nor: Float32Array; idx: ArrayLike<number> }

/** Переносит все сетки детали в мировые координаты (применяет матрицы экземпляров). */
export function bake(part: BuiltPart): Baked[] {
  const out: Baked[] = [];
  const v = new THREE.Vector3();
  const nm = new THREE.Matrix3();
  for (const m of part.meshes) {
    const g = m.geometry;
    const p = g.attributes.position, n = g.attributes.normal;
    nm.getNormalMatrix(m.matrix);
    const pos = new Float32Array(p.count * 3), nor = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(m.matrix); pos.set([v.x, v.y, v.z], i * 3);
      if (n) { v.fromBufferAttribute(n, i).applyMatrix3(nm).normalize(); nor.set([v.x, v.y, v.z], i * 3); }
    }
    const idx = g.index ? g.index.array : Array.from({ length: p.count }, (_, i) => i);
    out.push({ name: m.path, material: m.material, pos, nor, idx });
  }
  return out;
}

/** Нормаль треугольника (a, b, c) по правилу правой руки; для вырожденного — (0, 0, 0). */
function faceNormal(P: Float32Array, a: number, c: number, d: number): [number, number, number] {
  const ux = P[c] - P[a], uy = P[c + 1] - P[a + 1], uz = P[c + 2] - P[a + 2];
  const vx = P[d] - P[a], vy = P[d + 1] - P[a + 1], vz = P[d + 2] - P[a + 2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const l = Math.hypot(nx, ny, nz);
  return l > 0 ? [nx / l, ny / l, nz / l] : [0, 0, 0];
}

/**
 * Заголовок бинарного STL (80 байт). Не начинается с «solid»: многие парсеры по этому слову
 * ошибочно принимают бинарный файл за ASCII. Первые 5 байт — заведомо иные.
 */
export function stlHeader(part: BuiltPart): Uint8Array {
  const h = new Uint8Array(80);
  const text = `BINARY STL | Geometria | units=mm | up=+Z | ${part.def.id}`;
  for (let i = 0; i < text.length && i < 80; i++) h[i] = text.charCodeAt(i) & 0x7f;
  return h;
}

/** Бинарный STL (мм, Z вверх), все тела детали в одном файле. */
export function exportSTL(part: BuiltPart): Blob {
  const baked = bake(part);
  let tris = 0;
  for (const b of baked) tris += b.idx.length / 3;
  const buf = new ArrayBuffer(84 + tris * 50);
  const dv = new DataView(buf);
  new Uint8Array(buf, 0, 80).set(stlHeader(part));
  dv.setUint32(80, tris, true);
  let o = 84;
  for (const b of baked) {
    const P = b.pos;
    for (let i = 0; i < b.idx.length; i += 3) {
      const a = b.idx[i] * 3, c = b.idx[i + 1] * 3, d = b.idx[i + 2] * 3;
      const [nx, ny, nz] = faceNormal(P, a, c, d);
      dv.setFloat32(o, nx, true); dv.setFloat32(o + 4, ny, true); dv.setFloat32(o + 8, nz, true);
      dv.setFloat32(o + 12, P[a], true); dv.setFloat32(o + 16, P[a + 1], true); dv.setFloat32(o + 20, P[a + 2], true);
      dv.setFloat32(o + 24, P[c], true); dv.setFloat32(o + 28, P[c + 1], true); dv.setFloat32(o + 32, P[c + 2], true);
      dv.setFloat32(o + 36, P[d], true); dv.setFloat32(o + 40, P[d + 1], true); dv.setFloat32(o + 44, P[d + 2], true);
      dv.setUint16(o + 48, 0, true);
      o += 50;
    }
  }
  return new Blob([buf], { type: 'model/stl' });
}

/** Число в научной нотации, как принято в ASCII STL (`1.234560e+01`). */
const sci = (v: number) => (Object.is(v, -0) ? 0 : v).toExponential(6);

/**
 * ASCII STL (мм, Z вверх): читаемый и пригодный для diff формат. Каждое тело — отдельный
 * `solid … endsolid` блок; имена приводятся к ASCII без пробелов.
 * Строится чанками, чтобы не держать в памяти массив из сотен тысяч строк.
 */
export function exportSTLAscii(part: BuiltPart): Blob {
  const chunks: string[] = [];
  let buf = '';
  const flush = () => { chunks.push(buf); buf = ''; };
  bake(part).forEach((b, k) => {
    const name = `${k + 1}_${fileBase({ ...part, designation: b.name })}`;
    buf += `solid ${name}\n`;
    const P = b.pos;
    for (let i = 0; i < b.idx.length; i += 3) {
      const a = b.idx[i] * 3, c = b.idx[i + 1] * 3, d = b.idx[i + 2] * 3;
      const [nx, ny, nz] = faceNormal(P, a, c, d);
      buf += `  facet normal ${sci(nx)} ${sci(ny)} ${sci(nz)}\n    outer loop\n`
        + `      vertex ${sci(P[a])} ${sci(P[a + 1])} ${sci(P[a + 2])}\n`
        + `      vertex ${sci(P[c])} ${sci(P[c + 1])} ${sci(P[c + 2])}\n`
        + `      vertex ${sci(P[d])} ${sci(P[d + 1])} ${sci(P[d + 2])}\n`
        + '    endloop\n  endfacet\n';
      if (buf.length > 1 << 20) flush();
    }
    buf += `endsolid ${name}\n`;
  });
  flush();
  return new Blob(chunks, { type: 'model/stl' });
}

/** Wavefront OBJ + MTL (мм, Z вверх), каждое тело — отдельный объект с материалом. */
export function exportOBJ(part: BuiltPart, mtlName: string): { obj: Blob; mtl: Blob } {
  const baked = bake(part);
  const lines: string[] = [`# Geometria · ${part.designation}`, '# units: mm, up axis: +Z', `mtllib ${mtlName}`];
  let off = 1;
  const used = new Set<string>();
  baked.forEach((b, k) => {
    used.add(b.material);
    lines.push(`o ${k + 1}_${b.name.replace(/\s+/g, '_')}`, `usemtl ${b.material}`);
    for (let i = 0; i < b.pos.length; i += 3) lines.push(`v ${b.pos[i].toFixed(5)} ${b.pos[i + 1].toFixed(5)} ${b.pos[i + 2].toFixed(5)}`);
    for (let i = 0; i < b.nor.length; i += 3) lines.push(`vn ${b.nor[i].toFixed(5)} ${b.nor[i + 1].toFixed(5)} ${b.nor[i + 2].toFixed(5)}`);
    for (let i = 0; i < b.idx.length; i += 3) {
      const a = b.idx[i] + off, c = b.idx[i + 1] + off, d = b.idx[i + 2] + off;
      lines.push(`f ${a}//${a} ${c}//${c} ${d}//${d}`);
    }
    off += b.pos.length / 3;
  });
  const mtl: string[] = ['# Geometria materials'];
  for (const id of used) {
    const d = MATERIALS[id];
    const c = new THREE.Color(d?.color ?? '#999999');
    mtl.push(`newmtl ${id}`, `Kd ${c.r.toFixed(4)} ${c.g.toFixed(4)} ${c.b.toFixed(4)}`, `Ks ${(d?.metalness ?? 0.5).toFixed(3)} ${(d?.metalness ?? 0.5).toFixed(3)} ${(d?.metalness ?? 0.5).toFixed(3)}`,
      `Ns ${Math.round((1 - (d?.roughness ?? 0.4)) * 400)}`, `# ${d?.name ?? id}`, '');
  }
  return { obj: new Blob([lines.join('\n')], { type: 'text/plain' }), mtl: new Blob([mtl.join('\n')], { type: 'text/plain' }) };
}

/** glTF 2.0 (GLB) с PBR-материалами, метры, Y вверх. */
export async function exportGLB(part: BuiltPart): Promise<Blob> {
  const root = new THREE.Group();
  root.name = part.designation;
  root.scale.setScalar(0.001);
  root.rotation.x = -Math.PI / 2;
  const mats = new Map<string, THREE.Material>();
  for (const m of part.meshes) {
    let mat = mats.get(m.material);
    if (!mat) { mat = plainMaterial(m.material); mats.set(m.material, mat); }
    const mesh = new THREE.Mesh(m.geometry, mat);
    mesh.name = m.path;
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(m.matrix);
    root.add(mesh);
  }
  const scene = new THREE.Scene();
  scene.add(root);
  try {
    const res = await new GLTFExporter().parseAsync(scene, { binary: true });
    return new Blob([res as ArrayBuffer], { type: 'model/gltf-binary' });
  } finally {
    // материалы созданы только для экспорта — освобождаем, геометрию не трогаем (она принадлежит сцене)
    for (const mat of mats.values()) mat.dispose();
  }
}

/**
 * Ячейка CSV (разделитель «;»). Защита от CSV/формульной инъекции (OWASP): текст, начинающийся
 * с `= + - @`, табуляции или CR, префиксуется апострофом, чтобы Excel/LibreOffice не исполняли
 * его как формулу. Числа выводятся как есть. Поля с `; " \n \r` заключаются в кавычки.
 */
export function csvCell(v: string | number | undefined | null): string {
  let s = typeof v === 'number' ? String(v) : String(v ?? '');
  if (typeof v !== 'number' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Экспорт спецификации (BOM) в CSV (UTF-8 с BOM для Excel). */
export function exportBomCSV(part: BuiltPart): Blob {
  const esc = (v: string | number | undefined) => csvCell(v);
  const rows: string[] = ['Уровень;Наименование;Обозначение;Стандарт;Материал;Кол-во;Масса (г)'];
  const walk = (item: BuiltPart['bom'], depth: number) => {
    rows.push([
      depth,
      item.name,
      item.designation ?? '',
      item.standard ?? '',
      item.material ? (MATERIALS[item.materialId ?? item.material]?.name ?? item.material) : '',
      item.qty,
      item.mass.toFixed(2),
    ].map(esc).join(';'));
    item.children?.forEach((c) => walk(c, depth + 1));
  };
  walk(part.bom, 0);
  return new Blob(['\uFEFF' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8' });
}
