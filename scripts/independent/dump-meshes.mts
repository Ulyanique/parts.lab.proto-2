/**
 * Выгрузка тел деталей для независимой проверки (scripts/independent/check.py).
 * Индексированные сетки в мировых координатах (мм) — JSON, а не STL: STL теряет индекс, и проверка
 * связности по общим рёбрам видела бы не нашу топологию, а топологию «супа» треугольников.
 *
 *   npx tsx scripts/independent/dump-meshes.mts [out-dir] [id[?size=…]] …
 *   по умолчанию: подшипники каталога — первая, типовая и последняя строка таблицы
 */
import fs from 'node:fs';
import path from 'node:path';
import { buildPart } from '../../src/core/build';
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

function defaultSpecs(): string[] {
  const specs: string[] = [];
  for (const id of ['iso15_6xxx', 'iso15_nu', 'iso104_511xx']) {
    const def = map.get(id)!;
    const key = def.params!.find((p) => p.key)!;
    const rows = Object.keys(def.table!);
    for (const row of new Set([rows[0], String(key.default ?? rows[0]), rows[rows.length - 1]])) specs.push(`${id}?${key.id}=${row}`);
  }
  return specs;
}

const index: { file: string; spec: string; designation: string; bodies: number }[] = [];
for (const spec of specArgs.length ? specArgs : defaultSpecs()) {
  const [id, query = ''] = spec.split('?');
  const def = map.get(id);
  if (!def) throw new Error(`нет детали ${id}`);
  const input = Object.fromEntries(new URLSearchParams(query));
  const built = buildPart(def, input, reg);
  const bodies = bake(built).map((b) => ({ name: b.name, material: b.material, pos: Array.from(b.pos), idx: Array.from(b.idx) }));
  const file = `${spec.replace(/[^A-Za-z0-9_.-]+/g, '_')}.json`;
  fs.writeFileSync(path.join(out, file), JSON.stringify({ spec, designation: built.designation, volume: built.volume, bodies }));
  index.push({ file, spec, designation: built.designation, bodies: bodies.length });
  console.log(`${spec.padEnd(28)} ${String(bodies.length).padStart(3)} тел · ${built.designation}`);
}
fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify(index, null, 2));
