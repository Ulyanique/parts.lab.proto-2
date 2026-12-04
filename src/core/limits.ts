/**
 * Лимиты входа — защита от зависаний и DoS через внешнюю JSON (импорт в
 * редакторе, будущие URL-параметры, API). Генерация геометрии вычислительно
 * затратна (резьба, CSG, sweep), поэтому неограниченный вход может заблокировать
 * главный поток/воркер. Все лимиты — с запасом для реального каталога, но
 * достаточно жёсткие, чтобы поймать очевидные ошибки и злонамеренный ввод.
 */

export interface InputLimits {
  /** Максимальный размер входного JSON в символах (до parse). */
  maxJsonChars: number;
  /** Максимальная глубина вложенности объектов/массивов в JSON. */
  maxDepth: number;
  /** Максимальное число деталей в одном вводе. */
  maxParts: number;
  /** Максимальное число компонентов в одной детали. */
  maxComponents: number;
  /** Максимальное число параметров в одной детали. */
  maxParams: number;
  /** Максимальное число строк в таблице размеров одной детали. */
  maxTableRows: number;
  /** Максимальное значение любого числового параметра/размера (мм). */
  maxNumber: number;
  /** Минимальное значение (мм) — отрицательные размеры бессмысленны. */
  minNumber: number;
  /** Максимальное число сегментов N для круглых примитивов. */
  maxSeg: number;
  /** Максимальное число элементов в одном массиве (options, dims, …). */
  maxArrayItems: number;
}

export const INPUT_LIMITS: InputLimits = {
  maxJsonChars: 512 * 1024, // 512 КБ — каталог из 26 деталей в десятки раз меньше
  maxDepth: 24, // реальная структура: PartDef → components[] → node → children[] ~ 10
  maxParts: 100,
  maxComponents: 200,
  maxParams: 64,
  maxTableRows: 500,
  maxNumber: 1e7, // 10 000 м — физически нереалистично для деталей
  minNumber: -1e6, // допускаются отрицания (позиция по оси), но не бесконечность
  maxSeg: 4096, // N для круглых примитивов; реалистично ≤ 256
  maxArrayItems: 1000,
};

export interface InputLimitError {
  code: string;
  message: string;
}

/** Проверить размер строки JSON до парсинга. */
export function checkJsonSize(text: string): InputLimitError | null {
  if (text.length > INPUT_LIMITS.maxJsonChars) {
    return {
      code: 'json-too-large',
      message: `JSON слишком большой: ${text.length} символов (лимит ${INPUT_LIMITS.maxJsonChars})`,
    };
  }
  return null;
}

/**
 * Проверить глубину вложенности parsed-структуры.
 * Возвращает ошибку при превышении лимита.
 */
export function checkDepth(value: unknown, depth = 0): InputLimitError | null {
  if (depth > INPUT_LIMITS.maxDepth) {
    return {
      code: 'json-too-deep',
      message: `Глубина вложенности превышает лимит ${INPUT_LIMITS.maxDepth}`,
    };
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const e = checkDepth(item, depth + 1);
      if (e) return e;
    }
  } else if (value && typeof value === 'object') {
    for (const v of Object.values(value)) {
      const e = checkDepth(v, depth + 1);
      if (e) return e;
    }
  }
  return null;
}

/** Проверить число на допустимость (не NaN/Infinity, в пределах лимитов). */
export function checkNumber(value: number, field = ''): InputLimitError | null {
  if (!Number.isFinite(value)) {
    return { code: 'number-not-finite', message: `${field}: число не конечно (NaN/Infinity)` };
  }
  if (value > INPUT_LIMITS.maxNumber || value < INPUT_LIMITS.minNumber) {
    return {
      code: 'number-out-of-range',
      message: `${field}: значение ${value} выходит за пределы [${INPUT_LIMITS.minNumber}, ${INPUT_LIMITS.maxNumber}]`,
    };
  }
  return null;
}

/**
 * Проверить parsed-структуру (PartDef или массив PartDef) по лимитам:
 * глубина, число деталей, компонентов, параметров, строк таблицы,
 * числовые значения в таблице/вариантах/consts.
 * Возвращает список ошибок (пусто — вход в пределах лимитов).
 */
export function checkInputLimits(parsed: unknown): InputLimitError[] {
  const errors: InputLimitError[] = [];

  const depthErr = checkDepth(parsed);
  if (depthErr) errors.push(depthErr);

  const list = Array.isArray(parsed) ? parsed : [parsed];
  if (list.length > INPUT_LIMITS.maxParts) {
    errors.push({
      code: 'too-many-parts',
      message: `Число деталей ${list.length} превышает лимит ${INPUT_LIMITS.maxParts}`,
    });
  }

  for (const p of list) {
    if (!p || typeof p !== 'object') continue;
    const def = p as Record<string, unknown>;
    const id = String(def.id ?? '?');

    const comps = Array.isArray(def.components) ? def.components : [];
    if (comps.length > INPUT_LIMITS.maxComponents) {
      errors.push({
        code: 'too-many-components',
        message: `${id}: компонентов ${comps.length} (лимит ${INPUT_LIMITS.maxComponents})`,
      });
    }

    const params = Array.isArray(def.params) ? def.params : [];
    if (params.length > INPUT_LIMITS.maxParams) {
      errors.push({
        code: 'too-many-params',
        message: `${id}: параметров ${params.length} (лимит ${INPUT_LIMITS.maxParams})`,
      });
    }

    const table = def.table as Record<string, Record<string, unknown>> | undefined;
    if (table && typeof table === 'object') {
      const rows = Object.keys(table);
      if (rows.length > INPUT_LIMITS.maxTableRows) {
        errors.push({
          code: 'too-many-table-rows',
          message: `${id}: строк в таблице ${rows.length} (лимит ${INPUT_LIMITS.maxTableRows})`,
        });
      }
      for (const [row, cols] of Object.entries(table)) {
        if (!cols || typeof cols !== 'object') continue;
        for (const [col, v] of Object.entries(cols)) {
          if (typeof v === 'number') {
            const e = checkNumber(v, `${id}/table[${row}].${col}`);
            if (e) errors.push(e);
          }
        }
      }
    }

    const variants = Array.isArray(def.variants) ? def.variants : [];
    if (variants.length > INPUT_LIMITS.maxArrayItems) {
      errors.push({
        code: 'too-many-variants',
        message: `${id}: вариантов ${variants.length} (лимит ${INPUT_LIMITS.maxArrayItems})`,
      });
    }

    if (typeof def.seg === 'number') {
      const e = checkNumber(def.seg, `${id}/seg`);
      if (e) errors.push(e);
      else if (def.seg > INPUT_LIMITS.maxSeg) {
        errors.push({
          code: 'seg-too-large',
          message: `${id}: seg=${def.seg} превышает лимит ${INPUT_LIMITS.maxSeg}`,
        });
      }
    }
  }

  return errors;
}
