# LABS — один болт, две явные native-ссылки

Редакция `labs.bolt-pair/1`, 2026-12-03. Локальный статус **partial**: один preset,
не универсальный переводчик каталогов и не независимое принятие соседом.

## Пользовательский сценарий

Открыть ISO 4017 → «Параметры» → **LABS · Один болт в proto-3 и proto-4**.
Для M10×40, std=ISO, hand=1, main=zinc_clear показаны две native-проекции:

- proto-3: `#iso4017?size=M10&l=40&grade=8.8&finish=zinc`
- proto-4: `#iso4017?std=ISO&size=M10&l=40&hand=1&m_main=zinc_clear`

Hash нужно подставить в адрес **соответствующего приложения**. Это не публичный
хостинг proto-3: feature не угадывает deployed URL и не перенаправляет на GitHub.
Обычная кнопка «Ссылка» proto-4 по-прежнему пишет query, без общей миграции writer.

Для обратного переноса вставить явную proto-3 ссылку/hash, нажать «Проверить»,
прочитать результат и подтвердить замену. Проверка не меняет деталь. После согласия
одновременно заменяются параметры и основной материал; геометрия/масса заново
считаются местным движком, Stage не remount. Принятый preset переживает URL reload.

Неподдержанные size/length/grade/finish, дубли/лишние поля, query+hash, unsafe keys,
слишком длинный текст отклоняются. Изменение текста снимает проверку и согласие.
Полный HTTP(S) URL используется только для извлечения hash — запросов к нему нет;
credentials и query запрещены. JSON-правки и внешний appearance блокируют перенос,
а не теряются незаметно. Экспорт текущей иной конфигурации не выдаёт preset за неё.

## Почему сопоставление не «по похожему имени»

В `standards/conformance/bolt-pair-v1/profile.json` закреплены:

| Поле | Proto-4 | Proto-3 |
|---|---|---|
| Деталь | iso4017 | iso4017, наследуется от iso4014 |
| Размер / длина | size=M10, l=40 | size=M10, l=40 |
| Вариант | std=ISO, hand=1 | ISO 4017; grade=8.8 — явная настройка, не сертификат |
| Материал | slot main=zinc_clear | parameter finish=zinc |
| Плотность | 7850 кг/м³ | 7850 кг/м³ |
| Проверенные размеры, мм | d=10, P=1.5, l=40, s=16, k=6.4 | Те же значения |

Совпали выбранные catalog PBR-поля: color, metalness, roughness, clearcoat,
clearcoatRoughness, micro, cover. При drift этих полей/плотности/размеров feature
отказывает и требует новой сверки. Name/family и остальные поля не объявлены равными.
Никакого global alias `zinc → zinc_clear`, тем более `a2 → stainless_a2`, не добавлено.
Обычный reader из [URL-STATE](URL-STATE.md) не выполняет эту предметную адаптацию.

**Не проверены и не обещаны:** равенство mesh, объёма, массы, всех радиусов/размеров,
shader pixels, физическая калибровка покрытия, марка стали или прочность 8.8,
соответствие нормативному изданию, полноценный импорт определения детали.
Правая резьба ограничивает местный пример; отдельный left-hand transfer не реализован.

## Фактическое CPU evidence

Новый source snapshot proto-3: **fe773e61708950be7c36cb20eb14a913b40f5b29**,
https://github.com/Ulyanique/parts.lab.proto-3/tree/fe773e61708950be7c36cb20eb14a913b40f5b29

Исполнены оригинальные `readLink`, `buildHash`, `resolveExtends`, `resolveParams`,
`buildScope`; peer source/aliases не патчились. Harness собирает только необходимые
две исходные детали с настоящими inheritance/table/materials, без Vite import.meta.glob.
Оригинальный public engine entry point импортируется с исходным peer tsconfig.
До import проверяются source hashes и версии jsep 1.6.0, Three 0.187.0, Manifold 3.5.5.
Геометрия proto-3 и его UI/test suite здесь не запускались.

`observed-proto3.json` содержит фактические параметры, размеры, плотность, native
writer round-trip и hashes локальных входов. Peer writer сокращает пример до
`#iso4017?size=M10&l=40`, потому что finish/grade равны defaults. Он успешно читает
его обратно **на этом snapshot**, но dedicated inspector намеренно требует явные
finish/grade: defaults без версии не годятся для предметной гарантии переноса.

Это две реализации, проверенные **в одном sandbox**, не независимый peer adoption.
Предыдущие material/URL отчёты остаются историческими на своих SHA; новый snapshot
не заменяет их автоматически и не означает принятие всего обновлённого стандарта.

## Воспроизведение

```bash
npm run standards:bolt-pair  # local only; peer.executed=false, no network
npx vitest run src/interop/__tests__/boltPair.test.ts
npm run verify
npm run test:browser
```

Явный CPU replay reviewed peer (сначала прочитать исходники и MIT):

```bash
mkdir -p out/labs-bolt/proto3
curl -L --fail https://codeload.github.com/Ulyanique/parts.lab.proto-3/tar.gz/fe773e61708950be7c36cb20eb14a913b40f5b29 -o out/labs-bolt/proto3.tar.gz
tar -xzf out/labs-bolt/proto3.tar.gz --strip-components=1 -C out/labs-bolt/proto3
npm install --prefix out/labs-bolt --no-save --no-package-lock --ignore-scripts jsep@1.6.0
npm run standards:bolt-pair -- --peer-dir out/labs-bolt/proto3
```

Root dependencies устанавливаются обычным npm ci. Source hashes/MIT — в kit рядом
с profile/report. Обычный verify не исполняет foreign source и не скачивает его.
Unit gate проверяет сохранённое evidence, а не подменяет собой новый peer replay.
Production browser scenario `scripts/browser/bolt-pair.mjs` проверяет UI inspection,
consent, apply, material density, Stage identity, hash copy, atomic invalid-grade refusal
и reload вместе с остальными browser checks. Общая установка Sparticuz —
[PROTO4-PRACTICES](PROTO4-PRACTICES.md).

## Следующий шаг

Независимый прогон того же profile у proto-3, затем расширение на **одну** другую
конфигурацию с конкретными source evidence. Не масштабировать список aliases
до проверки каталогов и не называть согласованные пять размеров полной CAD parity.
Вклад LABS-002/014 — пользовательский путь поверх существующих contracts, не новый
конкурирующий URL-стандарт; UI tokens и полная синхронизация Drive остаются отдельно.
