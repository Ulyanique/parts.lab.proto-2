/**
 * Общие проверки визуального теста LABS (идеи LABS-007/008 и проверка токенов proto-3;
 * рецепт parts.lab.proto-3 `scripts/visualChecks.ts`@b6c2459, MIT — перенесён на JS и наш интерфейс):
 *  - доступность по axe-core (WCAG 2.1 A/AA): нарушения «serious» и «critical» роняют проверку;
 *  - соответствие токенам LABS: каждый видимый цвет, скругление и высота кнопки берутся из
 *    standards/tokens/tokens.json — копия токенов ничего не стоит, если интерфейс их не использует;
 *  - сравнение снимка интерфейса с эталоном (pixelmatch). Сцена WebGL и фон вьюпорта скрыты:
 *    3D рисует SwiftShader, и его пиксели зависят от версии браузера; интерфейс вокруг детерминирован.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

/* ───────────────────────── токены ───────────────────────── */

/**
 * Допустимые значения темы: цвета "r,g,b" (альфа не учитывается — полупрозрачные варианты токена
 * допустимы), скругления (0, radius.*, «круг/пилюля» ≥ половины высоты) и высоты кнопок (size.*).
 */
export function tokenSpec(theme) {
  const t = JSON.parse(readFileSync(path.join(ROOT, 'standards/tokens/tokens.json'), 'utf8'));
  const rgb = (v) => {
    const h = v.replace('#', '');
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).join(',');
  };
  const colors = Object.values(t.color).map((c) => rgb(theme === 'light' ? (c.$extensions?.['lab.light'] ?? c.$value) : c.$value));
  // Чёрный и белый — тени, затемнение, текст на акценте другой темы.
  colors.push('0,0,0', '255,255,255');
  return {
    colors: [...new Set(colors)],
    radii: [0, ...Object.values(t.radius).map((r) => parseFloat(r.$value))],
    heights: ['control', 'field', 'header', 'touch'].map((k) => parseFloat(t.size[k].$value)),
  };
}

/**
 * Обход видимых элементов страницы. Цвет «из токена», если RGB совпадает с цветом темы ±2 на канал
 * (округление при смешивании альфы браузером). Возвращает до 8 нарушений каждого вида.
 */
export function checkTokens(page, spec) {
  return page.evaluate((s) => {
    const palette = s.colors.map((c) => c.split(',').map(Number));
    const rgb = (v) => {
      const m = v.match(/rgba?\(([^)]+)\)/);
      if (!m) return null;
      const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
      if (p.length > 3 && p[3] === 0) return null; // прозрачный
      return p.slice(0, 3);
    };
    const inPalette = (c) => palette.some((p) => Math.abs(p[0] - c[0]) <= 2 && Math.abs(p[1] - c[1]) <= 2 && Math.abs(p[2] - c[2]) <= 2);
    const label = (el) => {
      const text = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 20);
      return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}「${text}」`;
    };
    const colors = new Map();
    const radii = new Map();
    const heights = new Map();
    for (const el of document.querySelectorAll('body *')) {
      // svg/canvas — графика; [data-content-color] — цвет из данных (образец материала), не из темы.
      if (el.closest('svg') || el.tagName === 'CANVAS') continue;
      const content = el.hasAttribute('data-content-color');
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (r.width === 0 || r.height === 0 || cs.visibility === 'hidden' || cs.display === 'none' || el.closest('[inert]')) continue;
      const ownText = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
      const probes = content ? [] : [['background-color', cs.backgroundColor]];
      if (ownText) probes.push(['color', cs.color]);
      for (const side of ['top', 'right', 'bottom', 'left']) {
        if (parseFloat(cs.getPropertyValue(`border-${side}-width`)) > 0 && cs.getPropertyValue(`border-${side}-style`) !== 'none') {
          probes.push([`border-${side}-color`, cs.getPropertyValue(`border-${side}-color`)]);
        }
      }
      if (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) probes.push(['outline-color', cs.outlineColor]);
      for (const [prop, value] of probes) {
        const c = rgb(value);
        if (c && !inPalette(c)) colors.set(`${prop} ${value}`, label(el));
      }
      const radius = parseFloat(cs.borderTopLeftRadius);
      if (radius > 0 && !s.radii.includes(radius) && radius < Math.min(r.width, r.height) / 2 - 0.5) radii.set(`${radius}px — ${label(el)}`, '');
      if (el.tagName === 'BUTTON') {
        const h = Math.round(r.height);
        // Кнопки-строки списков (несколько строк текста) — не элементы управления по высоте.
        if (!s.heights.includes(h) && h < 40 && !el.closest('li,[role=option],[role=listbox]')) heights.set(`${h}px — ${label(el)}`, '');
      }
    }
    // Ключ — нарушение (и элемент, если важен каждый): одинаковые не повторяются, разные не прячутся.
    const fmt = (m) => [...m].slice(0, 8).map(([k, v]) => (v ? `${k} — ${v}` : k));
    return { colors: fmt(colors), radii: fmt(radii), heights: fmt(heights) };
  }, spec);
}

/* ───────────────────────── axe-core ───────────────────────── */

const axeSource = readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
export const AXE_VERSION = JSON.parse(readFileSync(require.resolve('axe-core/package.json'), 'utf8')).version;

/** Нарушения WCAG 2.1 A/AA с серьёзностью serious/critical: «правило (суть): где». */
export async function checkA11y(page) {
  await page.addScriptTag({ content: axeSource });
  const violations = await page.evaluate(async () => {
    const res = await window.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
      resultTypes: ['violations'],
    });
    return res.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map((n) => n.target.join(' ')) }));
  });
  return violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id} (${v.help}): ${v.nodes.slice(0, 3).join('; ')}${v.nodes.length > 3 ? ` и ещё ${v.nodes.length - 3}` : ''}`);
}

/* ───────────────────────── эталоны ───────────────────────── */

export const BASELINE_DIR = path.join(ROOT, 'tests/visual-baseline');
/** Доля отличающихся пикселей интерфейса, после которой снимок считается изменённым (LABS-008). */
export const MAX_DIFF_SHARE = 0.002;

/**
 * Снимок интерфейса без сцены WebGL сравнивается с tests/visual-baseline/<name>.png.
 * `mode`: 'compare' — только сравнить (нет эталона → 'missing'); 'create' — создать, если нет;
 * 'update' — перезаписать (после намеренного изменения интерфейса).
 */
export async function compareBaseline(page, name, outDir, mode) {
  // Фон вьюпорта — часть сцены (градиент студии); в эталоне — ровный цвет токена.
  // Время сборки «N мс» меняется от запуска к запуску — скрывается.
  const masks = await page.addStyleTag({
    content: [
      '[data-viewport-state] canvas { visibility: hidden !important }',
      '[data-viewport-state] { background: var(--lab-color-viewport-mid) !important }',
      '[data-volatile] { visibility: hidden !important }',
      '*, *::before, *::after { caret-color: transparent !important; transition: none !important; animation: none !important }',
    ].join('\n'),
  });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const shot = PNG.sync.read(Buffer.from(await page.screenshot({ type: 'png' })));
  await page.evaluate((el) => el.remove(), masks);

  const file = path.join(BASELINE_DIR, `${name}.png`);
  if (mode === 'update' || (mode === 'create' && !existsSync(file))) {
    mkdirSync(BASELINE_DIR, { recursive: true });
    writeFileSync(file, PNG.sync.write(shot, { colorType: 2 }));
    return { status: mode === 'update' ? 'updated' : 'created', share: 0 };
  }
  if (!existsSync(file)) return { status: 'missing', share: 0 };
  const base = PNG.sync.read(readFileSync(file));
  if (base.width !== shot.width || base.height !== shot.height) {
    return { status: 'changed', share: 1, diff: `размер ${shot.width}×${shot.height} вместо ${base.width}×${base.height}` };
  }
  const diff = new PNG({ width: base.width, height: base.height });
  const n = pixelmatch(base.data, shot.data, diff.data, base.width, base.height, { threshold: 0.1 });
  const share = n / (base.width * base.height);
  if (share <= MAX_DIFF_SHARE) return { status: 'ok', share };
  const diffFile = path.join(outDir, `${name}.diff.png`);
  writeFileSync(diffFile, PNG.sync.write(diff));
  return { status: 'changed', share, diff: diffFile };
}
