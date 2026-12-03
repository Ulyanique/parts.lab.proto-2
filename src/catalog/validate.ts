/**
 * Валидация JSON-каталога по JSON Schema (draft 2020-12, ajv + ajv-formats).
 * Поглощает формальность TS-кастов: каталог — это внешние данные, и ошибки
 * структуры должны ловиться на ранней стадии (CI, импорт JSON в редакторе),
 * а не только типизироваться тайпчеком.
 */
import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import schema from './schema.json';
import type { PartDef } from '../core/types';

let _validator: ReturnType<Ajv2020['compile']> | null = null;

function getValidator() {
  if (_validator) return _validator;
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  _validator = ajv.compile(schema as never) as ReturnType<Ajv2020['compile']>;
  return _validator;
}

export interface SchemaIssue {
  /** JSON pointer к виновному полю, например `/table/M8/d` */
  path: string;
  message: string;
}

/**
 * Проверить структуру детали каталога по JSON Schema.
 * Возвращает список проблем (пусто — структура валидна).
 */
export function validatePartSchema(def: unknown): SchemaIssue[] {
  const validate = getValidator();
  const ok = validate(def) as boolean;
  if (ok) return [];
  return (validate.errors ?? []).map((e) => ({
    path: e.instancePath || '/',
    message: e.message ?? 'некорректное значение',
  }));
}

/** Валидность структуры детали (удобно для ветвлений). */
export function isPartSchemaValid(def: unknown): boolean {
  return validatePartSchema(def).length === 0;
}

/**
 * Проверить весь каталог: структура каждой детали + уникальность id.
 * Возвращает агрегированные проблемы со стектами для отчёта.
 */
export function validateCatalog(parts: PartDef[]): {
  issues: { part: string; issues: SchemaIssue[] }[];
  duplicateIds: string[];
} {
  const seen = new Map<string, number>();
  const duplicateIds: string[] = [];
  for (const p of parts) {
    const n = (seen.get(p.id) ?? 0) + 1;
    seen.set(p.id, n);
    if (n === 2) duplicateIds.push(p.id);
  }
  const issues = parts
    .map((p) => ({ part: p.id, issues: validatePartSchema(p) }))
    .filter((x) => x.issues.length > 0);
  return { issues, duplicateIds };
}
