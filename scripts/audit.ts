/**
 * Аудит каталога со сверкой стандартов: `npm run audit`.
 * Проверяет формат ссылок на стандарты, наличие `checked`, однородность таблиц,
 * стандартность шагов резьбы (ISO 261) и физическую осмысленность размеров.
 * Код возврата 1 при любом замечании уровня error — это блокирует CI и релиз.
 */
import fs from 'fs';
import path from 'path';
import { auditAppearance, auditCatalog, auditMaterials, type Finding, type MaterialDef } from '../src/core/audit';
import { parseStandardCode } from '../src/core/standard-code';
import { CATEGORIES, MATERIALS } from '../src/catalog';
import { validateCatalog } from '../src/catalog/validate';
import type { PartDef } from '../src/core/types';

const dir = path.resolve('src/catalog/parts');
const parts: PartDef[] = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .sort()
  .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));

// 1) JSON Schema: структурная валидность каталога до семантического аудита
const { issues, duplicateIds } = validateCatalog(parts);
const schemaFindings: Finding[] = [
  ...duplicateIds.map((id) => ({
    level: 'error' as const,
    code: 'schema-duplicate-id',
    part: id,
    message: `id «${id}» встречается более одного раза`,
  })),
  ...issues.flatMap((x) =>
    x.issues.map((i) => ({
      level: 'error' as const,
      code: 'schema-invalid',
      part: x.part,
      message: `${i.path}: ${i.message}`,
    })),
  ),
];
const materials = MATERIALS as unknown as Record<string, MaterialDef>;

const findings: Finding[] = [
  ...schemaFindings,
  ...auditCatalog(parts, { categories: CATEGORIES.map((c) => c.id), materials }),
  ...auditMaterials(materials),
  ...auditAppearance(MATERIALS),
];

// формат ссылок на стандарты
for (const def of parts) {
  for (const s of def.standards ?? []) {
    if (!parseStandardCode(s.code)) {
      findings.push({ level: 'error', code: 'standard-format', part: def.id, message: `код «${s.code}» не соответствует формату ISO/DIN/EN/ГОСТ` });
    }
  }
}

const errors = findings.filter((f) => f.level === 'error');
const warnings = findings.filter((f) => f.level === 'warning');
const sorted = [...errors, ...warnings].sort((a, b) => a.part.localeCompare(b.part) || a.code.localeCompare(b.code));

for (const f of sorted) {
  const tag = f.level === 'error' ? '✖' : '!';
  console.log(`${tag} ${f.part}  [${f.code}]  ${f.message}`);
}

const withDate = parts.filter((p) => p.checked?.date).length;
const verified = parts.filter((p) => p.checked && p.checked.source && p.checked.date === new Date().toISOString().slice(0, 10)).length;
console.log(`\nдеталей: ${parts.length} · материалов: ${Object.keys(materials).length} · сверено с стандартом (checked): ${withDate} · ошибок: ${errors.length} · предупреждений: ${warnings.length}`);
console.log(`проверено сегодня (${new Date().toISOString().slice(0, 10)}): ${verified} из ${parts.length}`);

if (errors.length) process.exitCode = 1;
