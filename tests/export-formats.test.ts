import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { buildPart } from '../src/core/build';
import { csvCell, exportBomCSV, exportSTL, exportSTLAscii, stlHeader } from '../src/core/export';
import { build3mfModel, export3MF, weld, xmlEscape } from '../src/core/export3mf';
import { buildReport, REPORT_FORMAT, type ReportBomItem } from '../src/core/report';
import { crc32, zip } from '../src/core/zip';
import type { PartDef, Registry } from '../src/core/types';
import { initBooleanKernel } from '../src/core/boolean';

// булево ядро manifold-3d (WASM) — до первой сборки детали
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
const bolt = buildPart(map.get('iso4014')!, { l: 40 }, reg);

/** Минимальный читатель ZIP по центральному каталогу — независимая проверка нашего архиватора. */
function unzip(buf: Uint8Array): Map<string, Buffer> {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const eocd = buf.length - 22;
  assert.equal(dv.getUint32(eocd, true), 0x06054b50, 'EOCD signature');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    assert.equal(dv.getUint32(p, true), 0x02014b50, 'central header signature');
    const method = dv.getUint16(p + 10, true);
    const crc = dv.getUint32(p + 16, true);
    const csize = dv.getUint32(p + 20, true);
    const usize = dv.getUint32(p + 24, true);
    const nlen = dv.getUint16(p + 28, true);
    const off = dv.getUint32(p + 42, true);
    const name = Buffer.from(buf.subarray(p + 46, p + 46 + nlen)).toString('utf8');
    assert.equal(dv.getUint32(off, true), 0x04034b50, 'local header signature');
    const lnlen = dv.getUint16(off + 26, true),
      lxlen = dv.getUint16(off + 28, true);
    const body = Buffer.from(buf.subarray(off + 30 + lnlen + lxlen, off + 30 + lnlen + lxlen + csize));
    const data = method === 8 ? zlib.inflateRawSync(body) : body;
    assert.equal(data.length, usize, `${name}: size`);
    assert.equal(zlib.crc32(data), crc, `${name}: CRC-32`);
    out.set(name, data);
    p += 46 + nlen + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
  }
  return out;
}

test('zip: crc32 matches the reference implementation', () => {
  for (const s of ['', 'a', 'The quick brown fox jumps over the lazy dog', 'Болт M8×40']) {
    const b = new TextEncoder().encode(s);
    assert.equal(crc32(b), zlib.crc32(b), s);
  }
});

test('zip: stored and deflated archives round-trip with UTF-8 names', async () => {
  const big = 'vertex 1.0 2.0 3.0\n'.repeat(2000);
  for (const compress of [false, true]) {
    const z = await zip(
      [
        { name: 'a.txt', data: 'hello' },
        { name: 'папка/b.txt', data: big },
      ],
      { compress },
    );
    const files = unzip(z);
    assert.equal(files.get('a.txt')!.toString(), 'hello');
    assert.equal(files.get('папка/b.txt')!.toString(), big);
    if (compress) assert.ok(z.length < big.length / 5, 'deflate actually compresses');
  }
});

test('stl: binary header never starts with "solid" and size matches triangle count', async () => {
  const head = Buffer.from(stlHeader(bolt)).toString('latin1');
  assert.ok(!head.toLowerCase().startsWith('solid'));
  const stl = new Uint8Array(await exportSTL(bolt).arrayBuffer());
  const tris = new DataView(stl.buffer).getUint32(80, true);
  assert.equal(stl.length, 84 + tris * 50);
  assert.ok(tris > 1000);
});

test('stl ascii: well-formed solids with the same facet count as binary STL', async () => {
  const text = await exportSTLAscii(bolt).text();
  const bin = new DataView(await exportSTL(bolt).arrayBuffer());
  const solids = text.match(/^solid \S+$/gm) ?? [];
  assert.equal(solids.length, bolt.meshes.length);
  assert.equal((text.match(/^endsolid \S+$/gm) ?? []).length, solids.length);
  assert.equal((text.match(/facet normal/g) ?? []).length, bin.getUint32(80, true));
  assert.equal((text.match(/^ {6}vertex /gm) ?? []).length, bin.getUint32(80, true) * 3);
  assert.ok(!/NaN|Infinity/.test(text));
  assert.match(text, /^solid 1_[a-z0-9_.+-]+\n {2}facet normal -?\d\.\d{6}e[+-]\d+/);
});

test('3mf: weld removes duplicate vertices and degenerate triangles', () => {
  const pos = new Float32Array([
    0, 0, 0, 1, 0, 0, 0, 1, 0, /* дубликаты */ 1, 0, 0, 0, 1, 0, 1, 1, 0, /* вырожденный */ 0, 0, 0, 0, 0, 0, 1, 1, 0,
  ]);
  const w = weld({
    name: 'x',
    material: 'm',
    pos,
    nor: new Float32Array(pos.length),
    idx: [0, 1, 2, 3, 5, 4, 6, 7, 8],
  });
  assert.equal(w.vertices.length / 3, 4);
  assert.deepEqual(w.triangles, [0, 1, 2, 1, 3, 2]);
});

test('3mf: package has OPC parts and a valid millimetre model', async () => {
  const files = unzip(new Uint8Array(await (await export3MF(bolt)).arrayBuffer()));
  assert.deepEqual([...files.keys()].sort(), ['3D/3dmodel.model', '[Content_Types].xml', '_rels/.rels']);
  assert.match(
    files.get('[Content_Types].xml')!.toString(),
    /application\/vnd\.ms-package\.3dmanufacturing-3dmodel\+xml/,
  );
  assert.match(files.get('_rels/.rels')!.toString(), /Target="\/3D\/3dmodel\.model"/);
  const model = files.get('3D/3dmodel.model')!.toString();
  assert.match(model, /<model unit="millimeter"/);
  assert.match(model, /xmlns="http:\/\/schemas\.microsoft\.com\/3dmanufacturing\/core\/2015\/02"/);
  assert.match(model, /<basematerials id="1">\n<base name="[^"]+" displaycolor="#[0-9A-F]{6}"\/>/);
  const objects = model.match(/<object id="\d+" type="model"/g) ?? [];
  assert.equal(objects.length, bolt.meshes.length);
  assert.equal((model.match(/<item objectid="\d+"\/>/g) ?? []).length, objects.length);
  // каждая ссылка треугольника — на существующую вершину своего объекта, индексы различны
  for (const obj of model.match(/<object[\s\S]*?<\/object>/g)!) {
    const nv = (obj.match(/<vertex /g) ?? []).length;
    for (const t of obj.matchAll(/<triangle v1="(\d+)" v2="(\d+)" v3="(\d+)"\/>/g)) {
      const v = [+t[1], +t[2], +t[3]];
      assert.ok(v.every((i) => i < nv) && new Set(v).size === 3);
    }
  }
});

test('3mf: XML special characters in names are escaped', () => {
  assert.equal(xmlEscape(`a<b>&"c"'`), 'a&lt;b&gt;&amp;&quot;c&quot;&apos;');
  const model = build3mfModel({ ...bolt, designation: 'Болт <M8> & "тест"' });
  assert.match(model, /<metadata name="Title">Болт &lt;M8&gt; &amp; &quot;тест&quot;<\/metadata>/);
});

test('csv: formula-injection prefixes are neutralised, numbers untouched', () => {
  assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
  assert.equal(csvCell('+1'), "'+1");
  assert.equal(csvCell('-cmd'), "'-cmd");
  assert.equal(csvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(csvCell('\tx'), "'\tx");
  assert.equal(csvCell(-1.5), '-1.5');
  assert.equal(csvCell('a;b'), '"a;b"');
  assert.equal(csvCell(undefined), '');
  assert.equal(csvCell('Болт M8×40'), 'Болт M8×40');
});

test('csv: BOM export applies injection protection to item names', async () => {
  const evil = { ...bolt, bom: { ...bolt.bom, name: '=cmd|"/c calc"!A1' } };
  const text = await exportBomCSV(evil).text();
  assert.ok(text.includes(`"'=cmd|""/c calc""!A1"`));
});

test('report: describes the configuration, not the definition', () => {
  const r = buildReport(bolt, new Date('2026-12-03T00:00:00Z'));
  assert.equal(r.format, REPORT_FORMAT);
  assert.equal(r.version, 2);
  // версия 2: плотность в кг/м³ (LABS-019)
  const items: ReportBomItem[] = [];
  const walk = (b: ReportBomItem) => {
    items.push(b);
    b.children?.forEach(walk);
  };
  walk(r.bom);
  const withMat = items.filter((b) => b.material);
  assert.ok(withMat.length > 0, 'в спецификации болта есть материал');
  for (const b of withMat) {
    assert.ok(b.material!.density_kg_m3! > 1000, `${b.name}: плотность в кг/м³`);
    assert.ok(!('density_kg_dm3' in b.material!), 'поле версии 1 не выводится');
  }
  assert.equal(r.generatedAt, '2026-12-03T00:00:00.000Z');
  assert.match(r.generator.version, /^\d+\.\d+\.\d+$/);
  assert.equal(r.part.id, 'iso4014');
  assert.equal(r.part.designation, bolt.designation);
  assert.equal(r.parameters.l, 40);
  assert.equal(r.parameters.size, bolt.scope.size);
  assert.equal(r.parameters.std, bolt.scope.std);
  assert.ok(r.mass_g > 0 && r.volume_mm3 > 0);
  assert.equal(r.triangles, bolt.triangles);
  assert.equal(r.bom.qty, bolt.bom.qty);
  assert.ok(r.dimensions.length > 0);
  // все ключи параметров — объявленные параметры детали (без внутренних переменных)
  const declared = new Set((bolt.def.params ?? []).map((p) => p.id));
  for (const k of Object.keys(r.parameters)) assert.ok(declared.has(k), k);
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(r)));
});
