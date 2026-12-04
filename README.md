# Geometria (`parts.lab.proto-2`)

Параметрический 3D-генератор стандартных машиностроительных деталей и сборок (ISO / DIN / ГОСТ) в браузере с расчётом массы, объёма, спецификации (BOM) и экспортом в CAD/3D форматы.

## Возможности

- **Декларативный JSON-каталог** (`src/catalog/parts/*.json`) — 20 стандартных деталей и сборок (болты, гайки, шайбы, винты, подшипники, шпонки, кольца).
- **Безопасный вычислитель выражений** (`src/core/expr.ts`) — расчёт параметров и формул без `eval()`.
- **Web Worker** (`src/core/worker.ts`, `src/core/workerClient.ts`) — неблокирующая генерация 3D-геометрии и булевых операций (ядро manifold-3d, WASM, загружается в воркере) с передачей буферов через `Transferable`.
- **3D-вьюпорт** (`src/render/engine.ts`) — PBR-материалы с процедурным микрорельефом по технологическому процессу поверхности (точение, высадка, шлифование, накатка — `src/core/surface.ts`, `src/render/surfaceShader.ts`) и мягкая студия отражений (`src/render/studio.ts`), GTAO, каркас, сечение, авто-вращение и габаритный бокс (`Bounding Box`).
- **Аудит стандартов** (`src/core/audit.ts`, `scripts/audit.ts`) — проверка кодов стандартов, обязательной сверки `checked`, однородности таблиц и стандартности шагов резьбы (ISO 261/724).
- **Экспорт** (`src/core/export*.ts`, `step.ts`, `report.ts`) — бинарный и ASCII `STL`, `3MF` (слайсеры; OPC/ZIP-контейнер `src/core/zip.ts`, цвета материалов), `STEP` AP203 (тесселированное B-rep), `OBJ + MTL`, `GLB`, `PNG`, исходное описание `JSON`, отчёт `JSON` (параметры, размеры, масса, BOM) и спецификация (BOM) в `CSV` с защитой от формульной инъекции.

## Стек

- React 19, TypeScript, Vite (`vite-plugin-singlefile`), Tailwind CSS v4
- Three.js, `manifold-3d` (булево ядро, WASM; все тела каталога замкнуты)

## Архитектура

Проект построен по принципу максимальной модульности и строгой изоляции слоёв (см. [AGENTS.md](./AGENTS.md)):

```text
src/
├── core/        # Headless-ядро: expr, geom, build, export, worker, types
├── catalog/     # Декларативные JSON-описания деталей и материалов
├── render/      # Three.js сцена, свет, постпроцессинг, материалы
├── ui/          # Тонкий React-интерфейс (Sidebar, Viewport, Inspector)
└── utils/       # Вспомогательные утилиты
tests/           # Юнит- и интеграционные тесты (node --test + tsx)
scripts/         # CLI-инструменты (selftest.ts)
```

## Команды

```bash
npm install          # Установка зависимостей
npm run dev          # Локальный dev-сервер
npm run typecheck    # Проверка типов TypeScript (tsc --noEmit)
npm test             # Юнит- и интеграционные тесты (включая аудит каталога)
npm run audit        # Соответствие каталога стандартам (коды, checked, таблицы, резьба)
npm run selftest     # Headless-проверка сборки и топологии всех деталей каталога
npm run build        # Продакшн-сборка (dist/index.html + worker)
npm run tokens       # LABS-токены: CSS собран из tokens.json, контраст WCAG в обеих темах, уникальность клавиш
npm run verify       # tokens + labs:check + labs:test + typecheck + lint + тесты + аудит + selftest одной командой
npm run visual       # Headless Chromium: WebGL2-кадр, axe-core, токены в DOM, эталоны UI, ссылки (AGENTS.md §8)
UPDATE_BASELINE=1 npm run visual  # Перезаписать эталоны интерфейса после намеренной правки UI
npm run labs:check   # Копия docs/labs и docs/exchange совпадает с receipt docs/labs/sync-manifest.json
npm run labs:plan -- --remote out/labs/drive-snapshot.json  # Трёхсторонняя сверка с листингом Drive (только чтение; код 2 — нужен review)
npx tsx scripts/independent/dump-meshes.mts && python scripts/independent/check.py  # Независимая проверка сборок (trimesh + python-fcl, см. docs/exchange): весь каталог, ≈340 сборок «строки × исполнения»
npx tsx scripts/independent/dump-meshes.mts .scratch/indep bearings                # …только подшипники; вместо `bearings` можно перечислить `id?size=…`
```

## Документация

- [AGENTS.md](./AGENTS.md) — архитектурный стандарт модульности и правила разработки.
- [docs/labs/](./docs/labs/README.md) — копия общих стандартов экосистемы LABS (каноническая папка обмена — Google Drive `arena.ai/LABS`); заметки обмена — [docs/exchange/](./docs/exchange/).
- [docs/labs/DECISIONS.md](./docs/labs/DECISIONS.md) — принятые решения LABS (форма UI, темы, плотность, правило конфликтов); [standards/](./standards/) — токены (DTCG, две темы) и раскладка клавиш LABS, из которых собран интерфейс.
- [CONTRIBUTING.md](./CONTRIBUTING.md) — руководство по внесению изменений и оформлению PR.
- [src/catalog/README.md](./src/catalog/README.md) — формат JSON-описания деталей.
