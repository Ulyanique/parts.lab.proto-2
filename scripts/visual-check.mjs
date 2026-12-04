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
 *   npm run visual                                   — соберёт dist (если нет), поднимет vite preview
 *   BASE_URL=http://localhost:5173/ npm run visual   — проверить уже запущенный dev-сервер
 *   PARTS=all npm run visual                         — все детали каталога (по умолчанию — выборка)
 *   PARTS=iso4032,din1587 npm run visual             — заданные детали
 *   PARTS='iso4032?size=M20&m_body=hdg' npm run visual — деталь в заданном состоянии (как в ссылке)
 *   THEMES=dark npm run visual                       — только тёмная тема (по умолчанию light,dark:
 *                                                      обе темы LABS, docs/labs/DECISIONS.md D-5)
 *
 * Артефакты: screenshots/<id>.png (<id>.dark.png — тёмная тема) и report.json (в .gitignore). Код выхода 1 — ошибка консоли, сбой сборки
 * детали или WebGL, пустой или однотонный кадр.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import chromium, { inflate } from '@sparticuz/chromium';
import puppeteer from 'puppeteer-core';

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

function startPreview() {
  if (!existsSync(path.join(ROOT, 'dist/index.html'))) {
    console.log('[visual] dist нет — npm run build');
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
  if (errors.length) fail.push(...errors.slice(0, 5));
  return { id, theme, ms: Date.now() - t0, designation: probe.designation, ...stats, empty, fail };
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
    console.log(`[visual] ${base} · деталей: ${ids.length} · темы: ${themes.join(', ')}`);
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
      for (const f of r.fail) console.log(`         ${f}`);
    }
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
