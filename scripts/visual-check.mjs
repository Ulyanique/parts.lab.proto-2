/**
 * Визуальный smoke-тест вьюпорта: настоящий WebGL2 в headless Chromium.
 *
 * Идея и способ запуска Chromium взяты из mat.lab.proto-2 (`scripts/visual-check.mjs`): портативный
 * Chromium из @sparticuz/chromium несёт свои библиотеки и SwiftShader, поэтому работает в любой
 * Linux-песочнице и в CI без системных пакетов. Отличия: проверяется каждая деталь из списка,
 * готовность берётся из `data-viewport-state` (а не по таймеру), а «пустой кадр» ловится по
 * пикселям вьюпорта, а не по размеру PNG.
 *
 * Запуск:
 *   npm run visual                                   — пересоберёт dist (нет или старше src/), поднимет vite preview
 *   BASE_URL=http://localhost:5173/ npm run visual   — проверить уже запущенный dev-сервер
 *   PARTS=all npm run visual                         — все детали каталога (по умолчанию — выборка)
 *   PARTS=iso4032,din1587 npm run visual             — заданные детали
 *   PARTS='iso4032?size=M20&m_body=hdg' npm run visual — деталь в заданном состоянии (как в ссылке)
 *   THEMES=dark npm run visual                       — только тёмная тема (по умолчанию light,dark:
 *                                                      обе темы LABS, docs/labs/DECISIONS.md D-5)
 *
 *   UPDATE_BASELINE=1 npm run visual                — перезаписать эталоны интерфейса после намеренной правки UI
 *
 * На каждом кадре также (scripts/visual-labs.mjs, LABS-007/008, проверка токенов proto-3):
 *  - axe-core, WCAG 2.1 A/AA: нарушения serious/critical — FAIL;
 *  - токены LABS: цвета (±2 на канал), скругления и высоты кнопок только из standards/tokens/tokens.json;
 *  - эталон интерфейса для деталей выборки: tests/visual-baseline/<id>[.dark].png, сцена WebGL скрыта,
 *    допуск 0,2 % пикселей. Нет эталона — создаётся (в CI=true — FAIL), отличие — FAIL и <id>.diff.png.
 *
 * Артефакты: screenshots/<id>.png (<id>.dark.png — тёмная тема) и report.json (в .gitignore). Код выхода 1 — ошибка консоли, сбой сборки
 * детали или WebGL, пустой или однотонный кадр.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import chromium, { inflate } from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';
import { AXE_VERSION, BASELINE_DIR, MAX_DIFF_SHARE, checkA11y, checkTokens, compareBaseline, tokenSpec } from './visual-labs.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.join(ROOT, 'screenshots');
const PORT = 4998;
// Выборка по умолчанию покрывает все ветки геометрии: тело вращения с резьбой, призма с фасками,
// булевы операции (manifold), подшипник из нескольких тел, сборка-соединение.
const SAMPLE = ['iso4014', 'iso4032', 'din1587', 'iso15_6xxx', 'din6885', 'joint_bolt'];
const READY_TIMEOUT = 90_000;

/** Темы прогона: системная настройка эмулируется через prefers-color-scheme (так же её видит пользователь). */
function themesToCheck() {
  const want = (process.env.THEMES ?? 'light,dark').split(',').map((s) => s.trim()).filter(Boolean);
  const bad = want.filter((t) => t !== 'light' && t !== 'dark');
  if (bad.length || !want.length) throw new Error(`THEMES: допустимы light и dark, получено «${process.env.THEMES}»`);
  return want;
}

/** Элемент списка — id детали и, по желанию, состояние как в ссылке: `iso4032?size=M20&m_body=hdg`. */
/** Эталоны: перезаписать по UPDATE_BASELINE=1; в CI только сравнивать; локально — создать недостающие. */
function baselineMode() {
  if (process.env.UPDATE_BASELINE === '1') return 'update';
  return process.env.CI ? 'compare' : 'create';
}

function partsToCheck() {
  const ids = readdirSync(path.join(ROOT, 'src/catalog/parts'))
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.slice(0, -5));
  const env = process.env.PARTS;
  if (env === 'all') return ids;
  const want = env ? env.split(',').map((s) => s.trim()) : SAMPLE;
  const unknown = want.filter((e) => !ids.includes(e.split('?')[0]));
  if (unknown.length) throw new Error(`нет таких деталей: ${unknown.join(', ')}`);
  return want;
}

/** Самый свежий mtime среди входов сборки (src/, index.html, конфиги, package-lock). */
function newestSource() {
  let newest = 0;
  const walk = (p) => {
    const st = statSync(p);
    if (st.isDirectory()) for (const f of readdirSync(p)) walk(path.join(p, f));
    else newest = Math.max(newest, st.mtimeMs);
  };
  for (const f of ['src', 'public', 'index.html', 'vite.config.ts', 'tailwind.config.js', 'postcss.config.js', 'package-lock.json']) {
    const p = path.join(ROOT, f);
    if (existsSync(p)) walk(p);
  }
  return newest;
}

/** dist устарел, если любой вход сборки новее dist/index.html: иначе проверка смотрит на вчерашний код. */
function distIsStale() {
  const index = path.join(ROOT, 'dist/index.html');
  if (!existsSync(index)) return 'dist нет';
  return newestSource() > statSync(index).mtimeMs ? 'dist старше исходников' : null;
}

function startPreview() {
  const stale = distIsStale();
  if (stale) {
    console.log(`[visual] ${stale} — npm run build`);
    const r = spawnSync('npm', ['run', 'build'], { cwd: ROOT, stdio: 'inherit' });
    if (r.status !== 0) throw new Error('сборка не удалась');
  }
  // vite запускается напрямую и в своей группе процессов: SIGTERM обёртке npx не доходит до vite,
  // и сервер оставался бы висеть после проверки.
  const child = spawn(
    path.join(ROOT, 'node_modules/.bin/vite'),
    ['preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
    {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    },
  );
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('vite preview не поднялся за 30 с')), 30_000);
    const onData = (d) => {
      if (String(d).includes(String(PORT))) {
        clearTimeout(timer);
        resolve(child);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.once('exit', (code) => reject(new Error(`vite preview завершился: ${code}`)));
  });
}

async function launch() {
  // Вне AWS Lambda @sparticuz/chromium сам не распаковывает системные библиотеки (al2023.tar.br).
  const lib = '/tmp/al2023/lib';
  if (!existsSync(lib)) await inflate(path.join(ROOT, 'node_modules/@sparticuz/chromium/bin/al2023.tar.br'));
  process.env.LD_LIBRARY_PATH = [lib, '/tmp', process.env.LD_LIBRARY_PATH].filter(Boolean).join(':');
  return puppeteer.launch({
    args: [...chromium.args, '--enable-unsafe-swiftshader', '--disable-dev-shm-usage'],
    executablePath: await chromium.executablePath(),
    headless: 'shell',
    defaultViewport: { width: 1440, height: 900 },
  });
}

/**
 * Статистика кадра вьюпорта: PNG декодируется в самой странице (Image → 2D canvas), без зависимостей.
 * Фон студии — плавный радиальный градиент с виньеткой, поэтому сравнение «с цветом фона» не годится.
 * `detail` — доля точек, где яркость меняется больше чем на 6 уровней на 3 пикселя: у пустой сцены
 * это ≈ 0, у детали — кромки, тени, резьба и микрорельеф. `spread` — разброс яркости (σ, 0…255).
 */
async function frameStats(page, r) {
  // Только середина вьюпорта: по краям подписи (обозначение, панель кнопок, счётчик треугольников),
  // их буквы сами по себе дают «детали». Модель после fit всё равно занимает центр.
  const clip = { x: r.x + r.width * 0.12, y: r.y + r.height * 0.14, width: r.width * 0.76, height: r.height * 0.7 };
  const png = await page.screenshot({ clip, encoding: 'base64' });
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement('canvas');
    const w = (c.width = img.width);
    const h = (c.height = img.height);
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, w, h).data;
    const lum = (x, y) => {
      const i = (y * w + x) * 4;
      return 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    };
    let n = 0;
    let edge = 0;
    let s = 0;
    let s2 = 0;
    for (let y = 0; y < h - 3; y += 3) {
      for (let x = 0; x < w - 3; x += 3) {
        const v = lum(x, y);
        s += v;
        s2 += v * v;
        n++;
        if (Math.abs(lum(x + 3, y) - v) > 6 || Math.abs(lum(x, y + 3) - v) > 6) edge++;
      }
    }
    const mean = s / n;
    return { detail: edge / n, spread: Math.sqrt(Math.max(0, s2 / n - mean * mean)) };
  }, png);
}

async function checkUiStates(page, theme) {
  const out = [];
  const audit = async (name) => {
    for (const v of await checkA11y(page)) out.push(`${name}: axe: ${v}`);
    const tk = await checkTokens(page, tokenSpec(theme));
    for (const v of [...tk.colors, ...tk.radii, ...tk.heights]) out.push(`${name}: токены: ${v}`);
  };
  const clickByText = (text) =>
    page.evaluate((t) => {
      const b = [...document.querySelectorAll('button')].find((x) => x.textContent?.trim().startsWith(t));
      b?.click();
      return !!b;
    }, text);
  const opened = [await clickByText('Пресеты'), await clickByText('+ Ещё форматы')];
  if (opened.includes(false)) out.push('состояния UI: не найдены кнопки «Пресеты» / «+ Ещё форматы»');
  await audit('пресеты и форматы раскрыты');
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  await page.keyboard.type('?');
  const dialog = await page.waitForSelector('dialog[open], [role=dialog]', { timeout: 3000 }).catch(() => null);
  if (!dialog) out.push('состояния UI: диалог горячих клавиш не открылся по «?»');
  else {
    await audit('диалог горячих клавиш');
    await page.keyboard.press('Escape');
  }
  // Вернуть исходное состояние, чтобы калибровка мерила тот же кадр.
  await clickByText('Пресеты');
  await clickByText('− Скрыть форматы');
  return out;
}

/**
 * Жизненный цикл ссылки LABS labs.part-link/1 в настоящем браузере: холодный старт по query proto-4,
 * переписывание адреса в hash ST-01 и живой `hashchange` без перезагрузки страницы.
 */
async function checkPartLinks(browser, base) {
  const page = await browser.newPage();
  const fail = [];
  const designation = () => page.$eval('[data-viewport-state] .font-mono', (el) => el.textContent ?? '').catch(() => '');
  const waitDesignation = (re) =>
    page
      .waitForFunction((src) => new RegExp(src).test(document.querySelector('[data-viewport-state] .font-mono')?.textContent ?? ''), { timeout: READY_TIMEOUT, polling: 250 }, re.source)
      .then(() => true, () => false);
  try {
    await page.goto(`${base}?part=iso4017&p.size=M12&p.l=60&m.body=black_oxide`, { waitUntil: 'networkidle0', timeout: 120_000 });
    if (!(await waitDesignation(/M12\s*[×x]\s*60.*ISO 4017/))) fail.push(`query proto-4: обозначение «${await designation()}», ожидалось M12×60 ISO 4017`);
    const url = await page.evaluate(() => ({ search: location.search, hash: location.hash }));
    if (url.search.includes('part=')) fail.push(`query proto-4 не убран после чтения: ${url.search}`);
    if (!/^#iso4017\?/.test(url.hash) || !url.hash.includes('m_body=black_oxide')) fail.push(`писатель не перешёл на hash ST-01: ${url.hash}`);
    await page.evaluate(() => (location.hash = '#iso7089?size=M12'));
    if (!(await waitDesignation(/12.*ISO 7089|ISO 7089.*12/))) fail.push(`hashchange: обозначение «${await designation()}», ожидалась шайба ISO 7089 под M12`);
    await page.evaluate(() => (location.hash = '#%ZZ'));
    await new Promise((r) => setTimeout(r, 500));
    if (!/7089/.test(await designation())) fail.push('битая ссылка изменила открытую деталь');
  } catch (e) {
    fail.push(`ошибка: ${e.message}`);
  } finally {
    await page.close();
  }
  return fail;
}

async function checkPart(browser, base, id, theme, calibrate = false) {
  const page = await browser.newPage();
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }]);
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console.error: ${m.text().slice(0, 300)}`);
  });
  const t0 = Date.now();
  await page.goto(`${base}#${id}`, { waitUntil: 'networkidle0', timeout: 120_000 });
  const shot = id.replace(/[^a-zA-Z0-9_.-]+/g, '_') + (theme === 'dark' ? '.dark' : '');
  let state = 'timeout';
  try {
    await page.waitForFunction(
      () => {
        const s = document.querySelector('[data-viewport-state]')?.getAttribute('data-viewport-state');
        return s === 'ready' || s === 'error' ? s : false;
      },
      { timeout: READY_TIMEOUT, polling: 250 },
    );
    state = await page.$eval('[data-viewport-state]', (el) => el.getAttribute('data-viewport-state'));
  } catch {
    /* state остаётся 'timeout' */
  }
  // Пара кадров на досборку шейдеров и тени.
  await new Promise((r) => setTimeout(r, 1500));
  const probe = await page.evaluate(() => {
    const host = document.querySelector('[data-viewport-state] canvas');
    const r = host?.getBoundingClientRect();
    return {
      canvas: !!host,
      gl2: (() => {
        try {
          return !!document.createElement('canvas').getContext('webgl2');
        } catch {
          return false;
        }
      })(),
      rect: r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null,
      designation: document.querySelector('[data-viewport-state] .font-mono')?.textContent ?? '',
      alert: document.querySelector('[data-viewport-state] [role=alert]')?.textContent ?? '',
      scheme: getComputedStyle(document.documentElement).colorScheme,
    };
  });
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${shot}.png`) });
  const stats = probe.rect && probe.rect.width > 0 ? await frameStats(page, probe.rect) : { detail: 0, spread: 0 };
  // Общие проверки LABS — до калибровки (она скрывает canvas стилем).
  const a11y = await checkA11y(page);
  const tokens = await checkTokens(page, tokenSpec(theme));
  const baseline = SAMPLE.includes(id) ? await compareBaseline(page, shot, SHOTS, baselineMode()) : null;
  // Состояния интерфейса, скрытые при старте (один раз на тему): раскрытые пресеты и форматы
  // экспорта, затем диалог горячих клавиш — те же axe и токены.
  const states = calibrate ? await checkUiStates(page, theme) : [];
  // Калибровка метрики: тот же кадр со скрытым canvas — только фон студии и подписи. Если здесь
  // «деталей» столько же, сколько с моделью, проверка ничего не ловит и должна упасть сама.
  let empty = null;
  if (calibrate && probe.rect) {
    await page.addStyleTag({ content: '[data-viewport-state] canvas { visibility: hidden !important; }' });
    empty = await frameStats(page, probe.rect);
  }
  await page.close();

  const fail = [];
  if (!probe.canvas) fail.push('нет <canvas> во вьюпорте');
  if (!probe.gl2) fail.push('WebGL2 не создался');
  if (probe.scheme !== theme) fail.push(`тема не применилась: color-scheme «${probe.scheme}», ожидалась «${theme}»`);
  if (state !== 'ready') fail.push(`состояние вьюпорта: ${state}${probe.alert ? ` (${probe.alert})` : ''}`);
  // Деталь занимает заметную часть кадра (fit) и не однотонна: есть свет, тень, микрорельеф.
  if (stats.detail < 0.01) fail.push(`в кадре нет детали: деталей изображения ${(stats.detail * 100).toFixed(2)} %`);
  if (stats.spread < 4) fail.push(`однотонный кадр: σ яркости ${stats.spread.toFixed(1)}`);
  if (empty && empty.detail > Math.min(0.004, stats.detail / 4)) {
    fail.push(`калибровка: пустой фон даёт ${(empty.detail * 100).toFixed(2)} % деталей — метрика не различает модель`);
  }
  fail.push(...states);
  for (const v of a11y) fail.push(`axe: ${v}`);
  for (const v of tokens.colors) fail.push(`токены, цвет вне палитры: ${v}`);
  for (const v of tokens.radii) fail.push(`токены, скругление: ${v}`);
  for (const v of tokens.heights) fail.push(`токены, высота кнопки: ${v}`);
  if (baseline?.status === 'changed') fail.push(`эталон интерфейса: отличие ${(baseline.share * 100).toFixed(3)} % > ${MAX_DIFF_SHARE * 100} % (${baseline.diff})`);
  if (baseline?.status === 'missing') fail.push(`эталон интерфейса: нет ${path.relative(ROOT, BASELINE_DIR)}/${shot}.png (создать: UPDATE_BASELINE=1 npm run visual)`);
  if (errors.length) fail.push(...errors.slice(0, 5));
  return { id, theme, ms: Date.now() - t0, designation: probe.designation, ...stats, empty, a11y: a11y.length, baseline, fail };
}

async function main() {
  let server = null;
  let browser = null;
  const report = [];
  try {
    const ids = partsToCheck();
    const themes = themesToCheck();
    let base = process.env.BASE_URL;
    if (!base) {
      server = await startPreview();
      base = `http://127.0.0.1:${PORT}/`;
    }
    console.log(`[visual] ${base} · деталей: ${ids.length} · темы: ${themes.join(', ')} · axe-core ${AXE_VERSION} · эталоны: ${baselineMode()}`);
    browser = await launch();
    for (const theme of themes) for (const [i, id] of ids.entries()) {
      const r = await checkPart(browser, base, id, theme, i === 0);
      report.push(r);
      const mark = r.fail.length ? 'FAIL' : 'ok  ';
      console.log(
        `[visual] ${mark} ${theme.padEnd(5)} ${id.padEnd(12)} ${String(r.ms).padStart(6)} мс · детали ${(r.detail * 100).toFixed(1).padStart(5)} % · σ ${r.spread.toFixed(1).padStart(5)} · ${r.designation}`,
      );
      if (r.empty)
        console.log(
          `         калибровка: без модели ${(r.empty.detail * 100).toFixed(2)} % деталей, σ ${r.empty.spread.toFixed(1)}`,
        );
      if (r.baseline) console.log(`         эталон интерфейса: ${r.baseline.status}, отличие ${(r.baseline.share * 100).toFixed(3)} %`);
      for (const f of r.fail) console.log(`         ${f}`);
    }
    const links = await checkPartLinks(browser, base);
    console.log(`[visual] ${links.length ? 'FAIL' : 'ok  '} ссылки labs.part-link/1: query proto-4 → hash ST-01, hashchange, битая ссылка`);
    for (const f of links) console.log(`         ${f}`);
    report.push({ id: 'part-link', theme: '-', fail: links });
    writeFileSync(path.join(SHOTS, 'report.json'), JSON.stringify(report, null, 2));
    const bad = report.filter((r) => r.fail.length);
    if (bad.length) {
      console.error(`[visual] FAIL: ${bad.map((r) => `${r.id} (${r.theme})`).join(', ')}`);
      process.exitCode = 1;
    } else {
      console.log(`[visual] PASS (${report.length})`);
    }
  } catch (e) {
    console.error('[visual] ERROR:', e.message);
    process.exitCode = 1;
  } finally {
    await browser?.close();
    if (server) {
      try {
        process.kill(-server.pid, 'SIGTERM');
      } catch {
        /* уже завершился */
      }
    }
  }
}

main();
