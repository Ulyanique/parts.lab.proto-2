#!/usr/bin/env node
/**
 * Токены интерфейса LABS: генерация CSS и проверка. Без зависимостей, Node ≥ 20.
 *
 *   node scripts/labs-tokens.mjs           # проверка (входит в npm run verify)
 *   node scripts/labs-tokens.mjs --write   # перегенерировать standards/tokens/tokens.css и tailwind.css
 *
 * Алгоритм генерации и имена переменных совпадают с parts.lab.proto-3 standards/tools/build.mjs
 * (LABS 0.3.0, f9537fa): `--lab-<группа>-<имя>`, тёмная тема по умолчанию, светлая — по
 * `prefers-color-scheme: light` или `data-theme="light"` на <html>; привязка к Tailwind v4 через
 * `@theme inline` (bg-panel, text-ink-muted, h-control, rounded-control…). Поэтому компоненты
 * переносятся между проектами без правки классов.
 *
 * Проверяется:
 *  - CSS сгенерирован из tokens.json (ручные правки CSS запрещены);
 *  - у каждого цвета есть светлый вариант;
 *  - контраст WCAG 2.2 в обеих темах: текст ≥ 4,5 : 1 к bg/panel/raise, граница поля ≥ 3 : 1,
 *    кольцо фокуса ≥ 3 : 1 к bg/panel/raise (1.4.11, 2.4.13; docs/labs/DECISIONS.md D-3);
 *  - решения D-1/D-2: radius.control = 0, control 24 / field 28 / touch 44 px;
 *  - standards/keymap.json: уникальные id и клавиши.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DIR = join(ROOT, 'standards');
export const VERSION = '0.4.0';
const write = process.argv.includes('--write');
const errors = [];

const tokens = JSON.parse(readFileSync(join(DIR, 'tokens/tokens.json'), 'utf8'));
const HEADER = `/* Сгенерировано scripts/labs-tokens.mjs из standards/tokens/tokens.json (LABS ${VERSION}). Не править вручную. */\n`;

// ─────────────── CSS ───────────────

const GENERIC = new Set([
  'ui-sans-serif',
  'ui-monospace',
  'system-ui',
  '-apple-system',
  'sans-serif',
  'serif',
  'monospace',
]);
const cssValue = (t) => {
  if (t.$type === 'fontFamily') return t.$value.map((f) => (GENERIC.has(f) ? f : `"${f}"`)).join(', ');
  if (t.$type === 'cubicBezier') return `cubic-bezier(${t.$value.join(', ')})`;
  return String(t.$value);
};
const groups = Object.entries(tokens).filter(([k]) => !k.startsWith('$'));
const entries = (group) => Object.entries(group).filter(([k]) => !k.startsWith('$'));

export function tokensCss() {
  const colors = entries(tokens.color);
  const dark = colors.map(([n, t]) => `  --lab-color-${n}: ${t.$value};`);
  const light = colors.map(([n, t]) => `  --lab-color-${n}: ${t.$extensions['lab.light']};`);
  const rest = groups
    .filter(([g]) => g !== 'color')
    .flatMap(([g, group]) => entries(group).map(([n, t]) => `  --lab-${g}-${n}: ${cssValue(t)};`));
  return (
    HEADER +
    '\n/* Тёмная тема — по умолчанию; светлая — по системной настройке или data-theme="light" на <html>. */\n' +
    `:root {\n  color-scheme: dark;\n${dark.join('\n')}\n${rest.join('\n')}\n}\n\n` +
    `:root[data-theme="light"] {\n  color-scheme: light;\n${light.join('\n')}\n}\n\n` +
    `@media (prefers-color-scheme: light) {\n  :root:not([data-theme]) {\n    color-scheme: light;\n${light.map((l) => '  ' + l).join('\n')}\n  }\n}\n`
  );
}

/** Привязка к Tailwind CSS v4: bg-panel, text-ink-muted, text-label, tracking-label, rounded-control, h-control, ease-standard… */
export function tailwindCss() {
  const lines = [
    ...entries(tokens.color).map(([n]) => `  --color-${n}: var(--lab-color-${n});`),
    ...entries(tokens.font).map(([n]) => `  --font-${n}: var(--lab-font-${n});`),
    ...entries(tokens.text).map(([n]) => `  --text-${n}: var(--lab-text-${n});`),
    ...entries(tokens.tracking).map(([n]) => `  --tracking-${n}: var(--lab-tracking-${n});`),
    ...entries(tokens.radius).map(([n]) => `  --radius-${n}: var(--lab-radius-${n});`),
    // Размеры — в пространстве spacing: h-control, h-field, min-w-touch, w-panel-start…
    ...entries(tokens.size).map(([n]) => `  --spacing-${n}: var(--lab-size-${n});`),
    ...entries(tokens.easing).map(([n]) => `  --ease-${n}: var(--lab-easing-${n});`),
    // Брейкпоинты в медиазапросах не могут ссылаться на переменные — только значения.
    ...entries(tokens.breakpoint).map(([n, t]) => `  --breakpoint-${n}: ${t.$value};`),
  ];
  return (
    HEADER +
    '/* Подключать после @import "tailwindcss" и tokens.css. */\n\n' +
    `@theme inline {\n${lines.join('\n')}\n}\n`
  );
}

// ─────────────── контраст WCAG 2.2 ───────────────

const channel = (c) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const luminance = (hex) => {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => channel(parseInt(h.slice(i, i + 2), 16)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

function checkColors() {
  for (const [n, t] of entries(tokens.color)) {
    if (!/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(t.$value))
      errors.push(`color.${n}: $value «${t.$value}» — нужен #rrggbb[aa]`);
    const l = t.$extensions?.['lab.light'];
    if (!/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(l ?? ''))
      errors.push(`color.${n}: нет светлого варианта $extensions["lab.light"]`);
  }
}

function checkContrast() {
  const themes = {
    dark: (n) => tokens.color[n].$value,
    light: (n) => tokens.color[n].$extensions['lab.light'],
  };
  const text = ['ink', 'ink-strong', 'ink-muted', 'ink-faint', 'accent', 'warn', 'danger', 'ok'];
  const surfaces = ['bg', 'panel', 'raise'];
  for (const [theme, c] of Object.entries(themes)) {
    for (const t of text)
      for (const s of surfaces) {
        const r = contrast(c(t), c(s));
        if (r < 4.5) errors.push(`контраст ${theme}: ${t} на ${s} = ${r.toFixed(2)} < 4,5`);
      }
    for (const s of ['bg', 'panel']) {
      const r = contrast(c('control'), c(s));
      if (r < 3) errors.push(`контраст ${theme}: control на ${s} = ${r.toFixed(2)} < 3`);
    }
    for (const s of surfaces) {
      const r = contrast(c('focus'), c(s));
      if (r < 3) errors.push(`контраст ${theme}: focus на ${s} = ${r.toFixed(2)} < 3 (D-3)`);
    }
    const r = contrast(c('accent-ink'), c('accent'));
    if (r < 4.5) errors.push(`контраст ${theme}: accent-ink на accent = ${r.toFixed(2)} < 4,5`);
    // основная кнопка parts.proto-2: заливка ink-strong, текст panel
    const inv = contrast(c('panel'), c('ink-strong'));
    if (inv < 4.5) errors.push(`контраст ${theme}: panel на ink-strong = ${inv.toFixed(2)} < 4,5`);
  }
}

function checkDecisions() {
  const px = (t) => parseFloat(String(t?.$value));
  if (px(tokens.radius?.control) !== 0) errors.push('D-1: radius.control должен быть 0');
  if (px(tokens.size?.control) !== 24) errors.push('D-2: size.control должен быть 24px');
  if (px(tokens.size?.field) !== 28) errors.push('D-2: size.field должен быть 28px');
  if (px(tokens.size?.touch) < 44) errors.push('D-2: size.touch должен быть ≥ 44px (WCAG 2.5.5)');
}

// ─────────────── раскладка клавиш ───────────────

function checkKeymap() {
  const km = JSON.parse(readFileSync(join(DIR, 'keymap.json'), 'utf8'));
  const ids = new Set();
  const keys = new Map();
  const claim = (a, owner) => {
    if (ids.has(a.id)) errors.push(`keymap: повтор id ${a.id}`);
    ids.add(a.id);
    for (const k of [...(a.code ?? []), ...(a.key ?? [])]) {
      const slot = `${a.mod ? 'mod+' : ''}${k}`;
      if (keys.has(slot)) errors.push(`keymap: ${slot} занята и ${keys.get(slot)}, и ${a.id} (${owner})`);
      keys.set(slot, a.id);
    }
    if (!a.code?.length && !a.key?.length) errors.push(`keymap: у ${a.id} нет клавиши`);
  };
  for (const a of km.actions) claim(a, 'общая');
  for (const [domain, list] of Object.entries(km.domain)) for (const a of list) claim(a, domain);
}

// ─────────────── запуск ───────────────

const generated = { 'tokens/tokens.css': tokensCss(), 'tokens/tailwind.css': tailwindCss() };
for (const [p, text] of Object.entries(generated)) {
  const path = join(DIR, p);
  if (write) writeFileSync(path, text);
  else {
    let current = '';
    try {
      current = readFileSync(path, 'utf8');
    } catch {
      /* файла нет */
    }
    if (current.replace(/\r\n/g, '\n') !== text)
      errors.push(`standards/${p} устарел: выполните node scripts/labs-tokens.mjs --write`);
  }
}
checkColors();
checkContrast();
checkDecisions();
checkKeymap();

if (errors.length) {
  console.error(`LABS tokens ${VERSION}: ${errors.length} ошибок\n  ${errors.join('\n  ')}`);
  process.exit(1);
}
console.log(
  `LABS tokens ${VERSION}: ${write ? 'CSS пересобран' : 'согласованы'} (${entries(tokens.color).length} цветов, обе темы, контраст WCAG 2.2)`,
);
