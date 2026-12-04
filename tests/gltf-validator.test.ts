/**
 * Экспорт GLB каждой детали каталога проверяется эталонным валидатором Khronos — glTF-Validator
 * (LABS-009, рецепт parts.lab.proto-3 `tests/viewer/glb.test.ts`@b6c2459, MIT). Файл, который мы
 * отдаём, должен открываться в Blender, онлайн-просмотрщиках и движках без ошибок и предупреждений.
 *
 * Валидатор проверяет формат (структуру, аксессоры, нормали, материалы), а не правильность формы —
 * её проверяют топологические тесты и selftest. Дополнительно сверяем единицы: GLB — метры, Y вверх,
 * габарит совпадает с габаритом сборки в миллиметрах.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
// Пакет без объявлений типов; API — validateBytes(Uint8Array, options) → отчёт.
// @ts-expect-error нет объявлений типов
import { validateBytes } from 'gltf-validator';
import { buildPart } from '../src/core/build';
import { exportGLB } from '../src/core/export';
import { initBooleanKernel } from '../src/core/boolean';
import type { PartDef, Registry } from '../src/core/types';

interface Issue {
  code: string;
  message: string;
  severity: number;
  pointer?: string;
}
interface Report {
  issues: { numErrors: number; numWarnings: number; messages: Issue[] };
  info: { totalVertexCount?: number; materialCount?: number; drawCallCount?: number };
}

/**
 * В Node нет FileReader, а GLTFExporter собирает двоичный файл через него.
 * Минимальная замена на Blob.arrayBuffer() — только то, что вызывает экспортёр.
 */
class NodeFileReader {
  result: ArrayBuffer | string | null = null;
  onload: (() => void) | null = null;
  onloadend: (() => void) | null = null;
  readAsArrayBuffer(blob: Blob): void {
    void blob.arrayBuffer().then((b) => {
      this.result = b;
      this.onload?.();
      this.onloadend?.();
    });
  }
  readAsDataURL(blob: Blob): void {
    void blob.arrayBuffer().then((b) => {
      this.result = `data:${blob.type};base64,${Buffer.from(b).toString('base64')}`;
      this.onload?.();
      this.onloadend?.();
    });
  }
}
(globalThis as { FileReader?: unknown }).FileReader ??= NodeFileReader;

await initBooleanKernel();

const dir = path.resolve('src/catalog/parts');
const parts: PartDef[] = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
const map = new Map(parts.map((p) => [p.id, p]));
const mats = JSON.parse(fs.readFileSync('src/catalog/materials.json', 'utf8'));
const reg: Registry = {
  part: (id) => map.get(id),
  density: (m) => mats[m]?.density ?? 7850,
  materialName: (m) => mats[m]?.name ?? m,
};

/** JSON-чанк GLB. */
function glbDoc(glb: Uint8Array) {
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  assert.equal(dv.getUint32(0, true), 0x46546c67, 'магия glTF');
  assert.equal(dv.getUint32(16, true), 0x4e4f534a, 'первый чанк — JSON');
  return JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + dv.getUint32(12, true))));
}

/** Тот же GLB с новым JSON-чанком (выравнивание 4 байта пробелами, BIN-чанк без изменений). */
function repackGlb(glb: Uint8Array, doc: unknown): Uint8Array {
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  const binStart = 20 + dv.getUint32(12, true);
  const bin = glb.subarray(binStart);
  const raw = new TextEncoder().encode(JSON.stringify(doc));
  const json = new Uint8Array(Math.ceil(raw.length / 4) * 4).fill(0x20);
  json.set(raw);
  const out = new Uint8Array(20 + json.length + bin.length);
  const o = new DataView(out.buffer);
  out.set(glb.subarray(0, 12));
  o.setUint32(8, out.length, true);
  o.setUint32(12, json.length, true);
  o.setUint32(16, 0x4e4f534a, true);
  out.set(json, 20);
  out.set(bin, 20 + json.length);
  return out;
}

/** Габарит GLB по аксессорам POSITION (min/max обязательны по спецификации) с учётом матриц узлов. */
function glbBounds(glb: Uint8Array): THREE.Box3 {
  const doc = glbDoc(glb);
  const box = new THREE.Box3();
  const visit = (i: number, parent: THREE.Matrix4) => {
    const n = doc.nodes[i];
    const local = new THREE.Matrix4();
    if (n.matrix) local.fromArray(n.matrix);
    else
      local.compose(
        new THREE.Vector3(...(n.translation ?? [0, 0, 0])),
        new THREE.Quaternion(...(n.rotation ?? [0, 0, 0, 1])),
        new THREE.Vector3(...(n.scale ?? [1, 1, 1])),
      );
    const world = parent.clone().multiply(local);
    if (n.mesh !== undefined) {
      for (const prim of doc.meshes[n.mesh].primitives) {
        const acc = doc.accessors[prim.attributes.POSITION];
        const b = new THREE.Box3(new THREE.Vector3(...acc.min), new THREE.Vector3(...acc.max));
        box.union(b.applyMatrix4(world));
      }
    }
    for (const c of n.children ?? []) visit(c, world);
  };
  for (const r of doc.scenes[doc.scene ?? 0].nodes) visit(r, new THREE.Matrix4());
  return box;
}

for (const def of parts) {
  test(`GLB ${def.id}: glTF-Validator без ошибок и предупреждений, метры, Y вверх`, async () => {
    const part = buildPart(def, {}, reg);
    const glb = new Uint8Array(await (await exportGLB(part)).arrayBuffer());
    const report = (await validateBytes(glb, { maxIssues: 50 })) as Report;
    const issues = report.issues.messages
      .filter((m) => m.severity <= 1)
      .map((m) => `${m.severity === 0 ? 'ошибка' : 'предупреждение'} ${m.code}: ${m.message} ${m.pointer ?? ''}`);
    assert.deepEqual(issues, [], `${def.id}: ${issues.length} замечаний валидатора`);
    // Одно тело сборки — один узел с сеткой (одинаковые тела, например шарики, делят одну сетку glTF).
    assert.equal(
      glbDoc(glb).nodes.filter((n: { mesh?: number }) => n.mesh !== undefined).length,
      part.meshes.length,
      'узлов с сеткой',
    );

    // Единицы и оси: габарит сборки (мм, Z вверх) = габарит GLB (м, Y вверх) × 1000, оси Z→Y.
    const mm = new THREE.Box3();
    for (const m of part.meshes) {
      m.geometry.computeBoundingBox();
      mm.union(m.geometry.boundingBox!.clone().applyMatrix4(m.matrix));
    }
    const s = mm.getSize(new THREE.Vector3());
    const g = glbBounds(glb).getSize(new THREE.Vector3()).multiplyScalar(1000);
    const tol = 1e-3 * Math.max(s.x, s.y, s.z);
    assert.ok(Math.abs(g.x - s.x) < tol, `X: ${g.x.toFixed(3)} мм против ${s.x.toFixed(3)}`);
    assert.ok(Math.abs(g.y - s.z) < tol, `высота (Y в GLB): ${g.y.toFixed(3)} мм против Z ${s.z.toFixed(3)}`);
    assert.ok(Math.abs(g.z - s.y) < tol, `глубина (Z в GLB): ${g.z.toFixed(3)} мм против Y ${s.y.toFixed(3)}`);
  });
}

test('GLB: контрольный отрицательный пример — валидатор ловит испорченный файл', async () => {
  // Без этого проверки выше могли бы «проходить» из-за молчащего валидатора.
  const part = buildPart(map.get('iso4032')!, {}, reg);
  const glb = new Uint8Array(await (await exportGLB(part)).arrayBuffer());
  const doc = glbDoc(glb);
  // Портим заявленный габарит POSITION — ACCESSOR_MAX_MISMATCH, ошибка по спецификации glTF 2.0.
  const pos = doc.accessors[doc.meshes[0].primitives[0].attributes.POSITION];
  pos.max = pos.max.map((v: number) => v * 2);
  const bad = repackGlb(glb, doc);
  const report = (await validateBytes(bad, { maxIssues: 50 })) as Report;
  assert.ok(report.issues.numErrors > 0, 'валидатор обязан найти ошибку');
  assert.ok(
    report.issues.messages.some((m) => m.code === 'ACCESSOR_MAX_MISMATCH'),
    report.issues.messages.map((m) => m.code).join(', '),
  );
});
