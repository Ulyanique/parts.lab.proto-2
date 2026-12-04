# Обмен опытом: parts.lab.proto-1…4 и mat.lab.proto-1

**Дата:** 2026-12-04. **Источники:** parts.lab.proto-1 `5fcae61`, proto-2 `a416590`, proto-3 `b02eabd`, proto-4 `240260a` (все MIT, снимки 2026-12-03, depth 1); mat.lab.proto-1 ветка `arena/ef03e92f` — PR #1 (MIT). **Статус:** применено частично; соседние проекты не меняются автоматически, решения по переносу принимаются их владельцами.

Копия в репозитории: `docs/exchange/2026-12-04-parts-1-4-cross-review.md` (mat.lab.proto-1).

## ✅ Берём в LABS (применено)

1. **Property-based перебор каталога** (parts4, `scripts/test-all.ts`): все строки таблиц × варианты параметров; масса > 0, нет предупреждений, сборка < 4 с, нет пустых тел, открытые рёбра ≤ 60, объём > 0. Записано в [PRACTICES.md](PRACTICES.md); перенос на пресеты mat — предложение соседям.
2. **Данные вместо кода в каталоге** (parts4, `src/catalog/README.md`): деталь = JSON (`extends`, `table` → переменные, `derive` → формулы, `slots`, `bodies` с CSG, имена `{ru,en}`), документированные единицы — мм, ось Z, градусы. Кандидат конвенции данных для [FOUNDATION.md](FOUNDATION.md).
3. **Диагностика сетки в скриптах** (parts1 `check.ts`, parts2 `selftest.ts`, parts4 `test-catalog.ts`): открытые рёбра, non-manifold, вырожденные треугольники, масса/объём — усиливает существующую практику диагностики сетки.
4. **Программная установка sparticuz** (mat1): `inflate` + `setupLambdaEnvironment` + `setGraphicsMode = true` до `executablePath()` — дополнен раздел в [BROWSER-TESTING.md](BROWSER-TESTING.md), проверено `npm run test:visual` (непустой WebGL, скриншот).
5. **Паритет JSON ↔ TS через esbuild** (mat1): `export-materials.mjs` + `presets.test.ts` (63/63) — записано в [PRACTICES.md](PRACTICES.md).
6. **Единый стек прототипов:** react 19 + three 0.187 + tailwind 4 + vite 7 + singlefile + алиас `@/` подтверждён в mat1 и parts1…4; parts2 пакетирует шрифты fontsource (Inter Variable, JetBrains Mono) — строка в PRACTICES, шрифты кандидат в [UI-UX.md](UI-UX.md).

## 💡 Предлагаем соседям (идеи, не вмешательство)

- **mat.proto-2:** property-based прогон всех пресетов (по образцу parts4 `test-all`) в CI; закрыть расхождение `procmat/1` — согласовать `procmat/2` или адаптер с тестами.
- **parts.proto-1…4:** ввести `npm run verify` (типы, lint, тесты) и CI — сейчас во всех четырёх в package.json только `dev/build/preview`; esbuild-паритет материалов по образцу mat1.
- **Все проекты:** единый контракт входа `npm run verify` (уже в PRACTICES) и общий шаблон скриншота витрины для сравнения проектов.

## ❌ Не переносим

- Схемы каталогов parts (таблицы, резьбы, CSG-узлы) в mat без задачи — разные предметные области.
- Прямой перенос JSON материалов между mat-проектами — диалекты `procmat/1` расходятся (см. [INTEROPERABILITY.md](INTEROPERABILITY.md) и запись proto-2).
- Смена e2e-инструмента: оставляем playwright (parts) и puppeteer (mat), оба зафиксированы в реестре.

## ⚠️ Риски и ограничения

- Размеры таблиц parts не сверялись с действующими редакциями стандартов — сам parts4 README требует сверки перед выпуском КД.
- Пороги `open ≤ 60`, масса/время сборки — эвристики фильтра, не нормативы.
- CI mat1 лежит в `.github/workflows-updates/` и не запускается GitHub до переноса владельцем.
- Снимки parts — shallow clone (depth 1); для решений по коду фиксировать commit и лицензию (MIT подтверждена по LICENSE/GitHub API 2026-12-04).
- Скрипты parts не проходят typecheck/lint автоматически — их результаты проверялись выборочно, не как гейт.

## Следующие шаги

1. Соседние проекты: принять или отклонить предложения выше и зафиксировать статус в своих AGENTS/docs.
2. mat.proto-1: предложение — property-based прогон пресетов; решение за владельцем, через PR.
3. Реестры [REPOSITORIES-USED.md](REPOSITORIES-USED.md) / [REPOSITORIES-CANDIDATES.md](REPOSITORIES-CANDIDATES.md) пополнять при каждом новом проекте или полезной находке.
