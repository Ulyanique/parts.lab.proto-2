/**
 * Выгрузка тел деталей для независимой проверки (scripts/independent/check.py).
 * Индексированные сетки в мировых координатах (мм) — JSON, а не STL: STL теряет индекс, и проверка
 * связности по общим рёбрам видела бы не нашу топологию, а топологию «супа» треугольников.
 *
 *   npx tsx scripts/independent/dump-meshes.mts [out-dir] [id[?size=…]] …
 *   npx tsx scripts/independent/dump-meshes.mts [out-dir] bearings   — только подшипники
 *   по умолчанию: весь каталог, входы coverageSpecs (строки × исполнения, ≈340 сборок)
 */
import fs from 'node:fs';
import path from 'node:path';
import { buildPartCached } from '../../src/core/build';
import { coverageSpecs } from '../../src/core/coverage';
import { createGeometryCache } from '../../src/core/geocache';
import { bake } from '../../src/core/export';
import { initBooleanKernel } from '../../src/core/boolean';
import type { PartDef, Registry } from '../../src/core/types';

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

const [outArg, ...specArgs] = process.argv.slice(2);
const out = path.resolve(outArg ?? '.scratch/independent');
fs.mkdirSync(out, { recursive: true });

/** По умолчанию — весь каталог: строки {по умолчанию, первая, последняя} × каждое исполнение (src/core/coverage.ts).
 *  `bearings` — только подшипники (быстрый прогон после правки их таблиц). */
function defaultSpecs(only?: string[]): string[] {
  return parts.filter((p) => !only || only.includes(p.id)).flatMap((p) => coverageSpecs(p));
}
const BEARINGS = ['iso15_6xxx', 'iso15_nu', 'iso104_511xx'];

const index: { file: string; spec: string; designation: string; bodies: number }[] = [];
const specs = !specArgs.length ? defaultSpecs() : specArgs[0] === 'bearings' ? defaultSpecs(BEARINGS) : specArgs;
const geo = createGeometryCache(4096, 50_000_000);
for (const spec of specs) {
  const [id, query = ''] = spec.split('?');
  const def = map.get(id);
  if (!def) throw new Error(`нет детали ${id}`);
  const input = Object.fromEntries(new URLSearchParams(query));
  const built = buildPartCached(def, input, reg, {}, geo);
  const bodies = bake(built).map((b) => ({ name: b.name, material: b.material, pos: Array.from(b.pos), idx: Array.from(b.idx) }));
  const file = `${spec.replace(/[^A-Za-z0-9_.-]+/g, '_')}.json`;
  fs.writeFileSync(path.join(out, file), JSON.stringify({ spec, designation: built.designation, volume: built.volume, bodies }));
  index.push({ file, spec, designation: built.designation, bodies: bodies.length });
  console.log(`${spec.padEnd(44)} ${String(bodies.length).padStart(3)} тел · ${built.designation}`);
}
fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify(index, null, 2));
