import { SURFACE_PROCESSES, type SurfaceProcess } from '@/core/surface';

/**
 * Как выглядит поверхность после технологического процесса — независимо от материала и покрытия.
 * Покрытие (`MaterialDef.cover`) ослабляет этот рисунок: цинк 8 мкм повторяет риски точения
 * лишь частично, а горячее цинкование и формованный полимер скрывают их полностью.
 *
 * Порт proto-3 (`arena/cbe7fd77`, «Итерация 7», `src/viewer/materials/processLooks.ts`) без изменений
 * значений: они подобраны по фотографиям реальных деталей. Риски точения и шлифования идут по
 * окружности, поэтому шероховатость больше поперёк них, то есть вдоль образующей
 * (`across: 'profile'`) — блик вытягивается вдоль образующей, как на точёной детали. У тянутого прутка
 * и обрезанных граней риски продольные, и блик вытягивается по окружности.
 *
 * Анизотропия «по окружности» держится малой (≤ 0,12): в отражениях окружения three.js гнёт нормаль
 * поперёк рисок, и при 0,3 и выше цилиндр отражает одну и ту же точку по всей ширине — стержень
 * становится плоско-серым без единого блика. Риски при этом всё равно видны через рисунок `axial`.
 */
export interface ProcessLook {
  /** Сдвиг шероховатости относительно материала. */
  rough: number;
  /** Сила анизотропии отражения, 0…1 (KHR_materials_anisotropy). */
  aniso: number;
  /** Направление, в котором шероховатость больше (поперёк рисок). */
  across: 'profile' | 'circumference';
  /** Рисунок: полосы вдоль образующей, продольные риски, изотропный рельеф, риски проката вдоль X. */
  pattern: 'none' | 'bands' | 'axial' | 'isotropic' | 'rolling';
  /** Амплитуда вариации шероховатости, которую создаёт рисунок. */
  amp: number;
  /** Базовая частота рисунка, 1/мм. */
  freq: number;
  /** Высота микрорельефа, мм (только для нормалей, геометрия не меняется). */
  bump: number;
  /** Шаг подачи для рисок точения, мм; 0 — без рисок. Видны только при сильном приближении. */
  feed: number;
}

const NONE: ProcessLook = { rough: 0, aniso: 0, across: 'profile', pattern: 'none', amp: 0, freq: 1, bump: 0, feed: 0 };

export const PROCESS_LOOKS: Record<SurfaceProcess, ProcessLook> = {
  // Высадка: без направленных следов, лёгкая «апельсиновая корка», матовее точёной поверхности.
  forged: {
    rough: 0.06,
    aniso: 0,
    across: 'profile',
    pattern: 'isotropic',
    amp: 0.06,
    freq: 1.6,
    bump: 0.006,
    feed: 0,
  },
  // Обрезка граней: продольные следы среза на гранях шестигранника.
  trimmed: {
    rough: 0.03,
    aniso: 0.12,
    across: 'circumference',
    pattern: 'axial',
    amp: 0.08,
    freq: 9,
    bump: 0.004,
    feed: 0,
  },
  // Точение: неравномерные полосы вдоль образующей и риски подачи ~0,1 мм.
  turned: { rough: 0, aniso: 0.55, across: 'profile', pattern: 'bands', amp: 0.14, freq: 1.2, bump: 0.0012, feed: 0.1 },
  // Шлифование (Ra 0,2–0,8 мкм): матово-атласная поверхность, мелкие слабые полосы, мягкий вытянутый блик.
  // Не зеркало — шероховатость материала не уменьшает.
  ground: { rough: 0, aniso: 0.3, across: 'profile', pattern: 'bands', amp: 0.035, freq: 6, bump: 0.0004, feed: 0.02 },
  // Полирование, суперфиниш (Ra < 0,05 мкм): почти зеркало, без направленного рисунка.
  polished: { rough: -0.16, aniso: 0, across: 'profile', pattern: 'none', amp: 0, freq: 1, bump: 0, feed: 0 },
  // Накатанная резьба: витки обкатаны роликами, поверхность глаже исходной.
  rolled: { rough: -0.05, aniso: 0.2, across: 'profile', pattern: 'bands', amp: 0.03, freq: 2, bump: 0.0004, feed: 0 },
  // Резьба метчиком: следы резания, шероховатее накатанной. Риски подачи не рисуются: на витках
  // шагом 0,05 мм они дают муар «в точку».
  tapped: { rough: 0.05, aniso: 0.3, across: 'profile', pattern: 'bands', amp: 0.08, freq: 6, bump: 0.0015, feed: 0 },
  // Калиброванный пруток: тонкие продольные риски волочения.
  drawn: {
    rough: -0.02,
    aniso: 0.12,
    across: 'circumference',
    pattern: 'axial',
    amp: 0.06,
    freq: 14,
    bump: 0.0008,
    feed: 0,
  },
  // Листовой прокат: слабые риски вдоль направления прокатки (ось X детали).
  stamped: { rough: 0, aniso: 0, across: 'profile', pattern: 'rolling', amp: 0.05, freq: 10, bump: 0.0006, feed: 0 },
  // Кромка вырубки: рваная зона излома с продольными бороздами.
  sheared: {
    rough: 0.12,
    aniso: 0.08,
    across: 'circumference',
    pattern: 'axial',
    amp: 0.12,
    freq: 6,
    bump: 0.004,
    feed: 0,
  },
  // Формование: мелкая равномерная фактура пресс-формы.
  molded: { rough: 0, aniso: 0, across: 'profile', pattern: 'isotropic', amp: 0.03, freq: 4, bump: 0.002, feed: 0 },
  // Фрезерование стенок (гнёзда сепаратора): полосы по высоте от проходов фрезы.
  milled: {
    rough: 0.04,
    aniso: 0.4,
    across: 'profile',
    pattern: 'bands',
    amp: 0.1,
    freq: 0.8,
    bump: 0.0015,
    feed: 0.15,
  },
};

const PATTERN_CODE: Record<ProcessLook['pattern'], number> = { none: 0, bands: 1, axial: 2, isotropic: 3, rolling: 4 };

/** Число слотов в массивах шейдера: код 0 и все процессы, с запасом под новые. */
export const PROCESS_SLOTS = 16;

/**
 * Таблица для шейдера: по два vec4 на код процесса.
 * A = (сдвиг шероховатости, анизотропия, направление: 0 — образующая / 1 — окружность, рисунок),
 * B = (амплитуда, частота 1/мм, высота мм, подача мм).
 */
export function processTable(): { a: number[][]; b: number[][] } {
  const looks = [NONE, ...SURFACE_PROCESSES.map((p) => PROCESS_LOOKS[p])];
  if (looks.length > PROCESS_SLOTS) throw new Error(`Процессов больше, чем слотов шейдера (${PROCESS_SLOTS})`);
  while (looks.length < PROCESS_SLOTS) looks.push(NONE);
  return {
    a: looks.map((l) => [l.rough, l.aniso, l.across === 'circumference' ? 1 : 0, PATTERN_CODE[l.pattern]]),
    b: looks.map((l) => [l.amp, l.freq, l.bump, l.feed]),
  };
}
