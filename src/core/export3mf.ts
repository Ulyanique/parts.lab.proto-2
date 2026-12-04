import * as THREE from 'three';
import type { BuiltPart } from './types';
import materialsJson from '../catalog/materials.json';
import { bake, type Baked } from './export';
import { zip } from './zip';

/**
 * 3MF (3D Manufacturing Format, Core Specification 1.3) — формат, который предпочитают
 * слайсеры (PrusaSlicer, Cura, Bambu Studio): единицы в файле, цвета материалов, несколько тел.
 *
 * Каждое тело детали → отдельный `<object type="model">` со сваркой совпадающих вершин
 * (спецификация требует, чтобы треугольник ссылался на три разные вершины), цвет — через
 * `<basematerials>`. Единицы — миллиметры, ось Z вверх (как и в 3MF).
 */

const MATERIALS = materialsJson as Record<string, { name: string; color: string }>;

const NS_CORE = 'http://schemas.microsoft.com/3dmanufacturing/core/2015/02';
const REL_3DMODEL = 'http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel';

const CONTENT_TYPES =
  '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>' +
  '</Types>';

const RELS =
  '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  `<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="${REL_3DMODEL}"/>` +
  '</Relationships>';

/** Экранирование XML-атрибутов и текста. */
export function xmlEscape(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
}

/** Компактная запись числа: до 5 знаков после запятой, без хвостовых нулей и «-0». */
const num = (v: number) => {
  const s = (Math.round(v * 1e5) / 1e5).toString();
  return s === '-0' ? '0' : s;
};

/** sRGB-цвет материала в виде `#RRGGBB` (3MF displaycolor). */
function displayColor(matId: string): string {
  return `#${new THREE.Color(MATERIALS[matId]?.color ?? '#999999').getHexString().toUpperCase()}`;
}

export interface WeldedMesh {
  vertices: number[];
  triangles: number[];
}

/**
 * Сварка вершин по квантованной позиции (шаг 1e-5 мм) и удаление вырожденных треугольников
 * (с повторяющимися индексами после сварки) — требование 3MF Core §4.1.4.
 */
export function weld(b: Baked): WeldedMesh {
  const map = new Map<string, number>();
  const vertices: number[] = [];
  const triangles: number[] = [];
  const P = b.pos;
  const id = (i: number): number => {
    const x = P[i * 3],
      y = P[i * 3 + 1],
      z = P[i * 3 + 2];
    const key = `${Math.round(x * 1e5)},${Math.round(y * 1e5)},${Math.round(z * 1e5)}`;
    let k = map.get(key);
    if (k === undefined) {
      k = vertices.length / 3;
      map.set(key, k);
      vertices.push(x, y, z);
    }
    return k;
  };
  for (let i = 0; i < b.idx.length; i += 3) {
    const a = id(b.idx[i]),
      c = id(b.idx[i + 1]),
      d = id(b.idx[i + 2]);
    if (a !== c && c !== d && a !== d) triangles.push(a, c, d);
  }
  return { vertices, triangles };
}

/** XML-документ `3D/3dmodel.model`. */
export function build3mfModel(part: BuiltPart): string {
  const baked = bake(part);
  const matIds = [...new Set(baked.map((b) => b.material))];
  const out: string[] = [];
  out.push('<?xml version="1.0" encoding="UTF-8"?>');
  out.push(`<model unit="millimeter" xml:lang="ru-RU" xmlns="${NS_CORE}">`);
  out.push(`<metadata name="Title">${xmlEscape(part.designation)}</metadata>`);
  out.push(`<metadata name="Designer">Geometria</metadata>`);
  out.push(
    `<metadata name="Description">${xmlEscape(`${part.def.name} · ${part.def.standards.map((s) => s.code).join(', ')}`)}</metadata>`,
  );
  out.push(`<metadata name="Application">Geometria</metadata>`);
  out.push('<resources>');
  out.push('<basematerials id="1">');
  for (const m of matIds)
    out.push(`<base name="${xmlEscape(MATERIALS[m]?.name ?? m)}" displaycolor="${displayColor(m)}"/>`);
  out.push('</basematerials>');
  const objectIds: number[] = [];
  baked.forEach((b, k) => {
    const { vertices, triangles } = weld(b);
    if (triangles.length === 0) return; // 3MF запрещает пустые сетки
    const oid = k + 2;
    objectIds.push(oid);
    const pindex = matIds.indexOf(b.material);
    const vx: string[] = [];
    for (let i = 0; i < vertices.length; i += 3)
      vx.push(`<vertex x="${num(vertices[i])}" y="${num(vertices[i + 1])}" z="${num(vertices[i + 2])}"/>`);
    const tr: string[] = [];
    for (let i = 0; i < triangles.length; i += 3)
      tr.push(`<triangle v1="${triangles[i]}" v2="${triangles[i + 1]}" v3="${triangles[i + 2]}"/>`);
    out.push(
      `<object id="${oid}" type="model" name="${xmlEscape(b.name)}" pid="1" pindex="${pindex}"><mesh>` +
        `<vertices>${vx.join('')}</vertices><triangles>${tr.join('')}</triangles></mesh></object>`,
    );
  });
  out.push('</resources>');
  out.push(`<build>${objectIds.map((id) => `<item objectid="${id}"/>`).join('')}</build>`);
  out.push('</model>');
  return out.join('\n');
}

/** Упаковывает деталь в 3MF (OPC/ZIP-контейнер). */
export async function export3MF(part: BuiltPart, opts: { compress?: boolean } = {}): Promise<Blob> {
  const bytes = await zip(
    [
      { name: '[Content_Types].xml', data: CONTENT_TYPES },
      { name: '_rels/.rels', data: RELS },
      { name: '3D/3dmodel.model', data: build3mfModel(part) },
    ],
    opts,
  );
  return new Blob([bytes as BlobPart], { type: 'model/3mf' });
}
