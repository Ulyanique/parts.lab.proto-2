/**
 * Строки интерфейса (русский — язык по умолчанию). Заготовка для локализации: новый язык —
 * файл с тем же набором ключей (`satisfies Messages`), выбор — в `src/i18n/index.ts`.
 * Данные каталога (названия деталей, примечания) локализуются отдельно — в JSON.
 */
export const ru = {
  app: { name: 'Geometria', tagline: 'ISO · DIN · ГОСТ' },
  sidebar: {
    nav: 'Каталог деталей',
    search: 'Поиск по каталогу',
    searchPlaceholder: 'Поиск: 4762, болт, 6205…',
    notFound: 'Ничего не найдено',
    other: 'Прочее',
    footer: (n: number) => `${n} поз. каталога · JSON-генератор`,
    found: (n: number) => `Найдено позиций: ${n}`,
  },
  viewport: {
    canvas: (designation: string) => `3D-модель: ${designation}`,
    toolbar: 'Параметры отображения',
    ao: 'AO',
    aoHint: 'Фоновое затенение (ambient occlusion)',
    wire: 'Каркас',
    bbox: 'Габариты',
    section: 'Разрез',
    sectionOffset: 'Положение секущей плоскости',
    rotate: 'Вращение',
    fit: 'Сброс вида',
    help: 'Горячие клавиши',
    busy: 'Генерация',
    stats: (tris: string, ms: number) => `${tris} тр. · ${ms} мс`,
  },
  hotkeys: {
    title: 'Горячие клавиши',
    close: 'Закрыть',
    fit: 'Сбросить вид',
    wire: 'Каркас вкл/выкл',
    bbox: 'Габариты вкл/выкл',
    section: 'Разрез вкл/выкл',
    rotate: 'Автовращение вкл/выкл',
    ao: 'Затенение (AO) вкл/выкл',
    help: 'Эта подсказка',
    note: 'Клавиши не срабатывают при вводе в полях и с Ctrl / Cmd / Alt.',
    mouse: 'Мышь: вращение — ЛКМ, сдвиг — ПКМ, масштаб — колесо. Сенсор: один палец — вращение, два — сдвиг и масштаб.',
  },
  layout: { catalog: 'Каталог', part: 'Деталь' },
  theme: {
    label: 'Тема',
    system: 'авто',
    dark: 'тёмная',
    light: 'светлая',
    hint: 'Переключить: авто (как в системе) → тёмная → светлая',
  },
} as const;

type Widen<T> = T extends (...a: infer A) => string
  ? (...a: A) => string
  : T extends string
    ? string
    : { [K in keyof T]: Widen<T[K]> };
/** Структура словаря: другие языки обязаны иметь те же ключи и сигнатуры. */
export type Messages = Widen<typeof ru>;
