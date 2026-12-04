/**
 * Обратная тональная кривая Khronos PBR Neutral (THREE.NeutralToneMapping, экспозиция 1).
 *
 * Фон сцены проходит через OutputPass вместе с моделью, а кривая вычитает в тёмных тонах смещение
 * до 0,04: токен тёмной темы viewport-mid #2c2e32 без поправки выходил на экран как #0d121b.
 * Чтобы фон на экране совпадал с токеном (docs/labs/DECISIONS.md D-5), в сцену подаётся цвет,
 * который кривая переводит ровно в цвет токена. Цвета — линейные RGB 0…1.
 */
export type RGB = [number, number, number];

const START = 0.8 - 0.04;
const DESAT = 0.15;

/** Прямая кривая — копия шейдера three.js r187 (tonemapping_pars_fragment, NeutralToneMapping). */
export function neutralToneMap(c: RGB): RGB {
  const x = Math.min(c[0], c[1], c[2]);
  const offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
  let col: RGB = [c[0] - offset, c[1] - offset, c[2] - offset];
  const peak = Math.max(col[0], col[1], col[2]);
  if (peak < START) return col;
  const d = 1 - START;
  const newPeak = 1 - (d * d) / (peak + d - START);
  col = col.map((v) => (v * newPeak) / peak) as RGB;
  const g = 1 - 1 / (DESAT * (peak - newPeak) + 1);
  return col.map((v) => v * (1 - g) + newPeak * g) as RGB;
}

/** Цвет, который кривая переводит в `target`. Вне области значений кривой — ближайшее приближение. */
export function inverseNeutralToneMap(target: RGB): RGB {
  const t = target.map((v) => Math.min(Math.max(v, 0), 0.999)) as RGB;
  if (Math.max(...t) < START) {
    // Без сжатия: out = c − offset(min c). Для минимального канала out_min = 6,25·m² (m < 0,08).
    const tmin = Math.min(...t);
    const m = tmin < 0.04 ? Math.sqrt(tmin / 6.25) : tmin + 0.04;
    const offset = m < 0.08 ? m - 6.25 * m * m : 0.04;
    return t.map((v) => v + offset) as RGB;
  }
  // Сжатие светлых тонов: кривая монотонна, простая итерация сходится за десятки шагов.
  let x: RGB = [...t];
  for (let i = 0; i < 200; i++) {
    const f = neutralToneMap(x);
    x = x.map((v, k) => Math.max(0, v + (t[k] - f[k]))) as RGB;
  }
  return x;
}
