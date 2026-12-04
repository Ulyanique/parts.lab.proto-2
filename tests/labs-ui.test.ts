import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { HOTKEYS } from '../src/ui/hotkeys';
import { nextPref, parsePref, resolveTheme, THEME_KEY, THEME_ORDER } from '../src/ui/theme';

/**
 * Соответствие интерфейса стандартам LABS: общая раскладка клавиш (standards/keymap.json),
 * токены и темы (standards/tokens, docs/labs/DECISIONS.md D-1…D-5).
 */

interface KeymapAction {
  id: string;
  code?: string[];
  key?: string[];
}
const keymap = JSON.parse(fs.readFileSync('standards/keymap.json', 'utf8')) as {
  actions: KeymapAction[];
  domain: Record<string, KeymapAction[]>;
};

test('LABS keymap: each implemented action uses exactly the shared key', () => {
  const byId = new Map(keymap.actions.map((a) => [a.id, a]));
  for (const h of HOTKEYS) {
    const a = byId.get(h.labs);
    assert.ok(a, `${h.action}: нет действия ${h.labs} в standards/keymap.json`);
    assert.deepEqual([...h.codes].sort(), [...(a.code ?? [])].sort(), `${h.labs}: физические клавиши`);
    for (const k of a.key ?? []) assert.ok(h.keys.includes(k), `${h.labs}: клавиша ${k}`);
  }
  // клавиши предметной области mat.lab не заняты у нас другим действием
  const ours = new Set(HOTKEYS.flatMap((h) => h.codes));
  for (const a of keymap.domain['mat.lab'] ?? [])
    for (const c of a.code ?? []) assert.ok(!ours.has(c), `${c} занята mat.lab (${a.id})`);
});

test('LABS theme: system / dark / light cycle, shared storage key', () => {
  assert.equal(THEME_KEY, 'lab.theme');
  assert.deepEqual(THEME_ORDER, ['system', 'dark', 'light']);
  assert.equal(nextPref('system'), 'dark');
  assert.equal(nextPref('dark'), 'light');
  assert.equal(nextPref('light'), 'system');
  assert.equal(parsePref('light'), 'light');
  assert.equal(parsePref(null), 'system');
  assert.equal(parsePref('sepia'), 'system');
  assert.equal(resolveTheme('system', true), 'light');
  assert.equal(resolveTheme('system', false), 'dark');
  assert.equal(resolveTheme('light', false), 'light');
  // index.html ставит тему до первой отрисовки тем же ключом
  const html = fs.readFileSync('index.html', 'utf8');
  assert.ok(html.includes(`localStorage.getItem('${THEME_KEY}')`), 'index.html читает lab.theme');
});

test('LABS tokens: CSS is generated from tokens.json, contrast holds in both themes', () => {
  const out = execFileSync(process.execPath, ['scripts/labs-tokens.mjs'], { encoding: 'utf8' });
  assert.match(out, /согласованы/);
  const tokens = JSON.parse(fs.readFileSync('standards/tokens/tokens.json', 'utf8'));
  assert.equal(tokens.radius.control.$value, '0px', 'D-1');
  assert.equal(tokens.size.control.$value, '24px', 'D-2');
  assert.equal(tokens.size.field.$value, '28px', 'D-2');
  assert.ok(tokens.color.focus, 'D-3: токен focus');
});

test('LABS UI: components use semantic tokens, not raw palette colours', () => {
  const files = [
    'src/App.tsx',
    ...fs
      .readdirSync('src/ui')
      .filter((f) => f.endsWith('.tsx'))
      .map((f) => `src/ui/${f}`),
  ];
  const raw =
    /(?<![\w-])(?:bg|text|border|outline|ring|divide|fill|stroke|accent|from|to)-(?:white|black|neutral|zinc|gray|slate|stone|red|amber|green|emerald|blue|sky|rose|orange|yellow)(?:-\d+)?(?![\w-])|\[#[0-9a-fA-F]{3,8}\]/g;
  for (const f of files) {
    const found = fs.readFileSync(f, 'utf8').match(raw);
    assert.equal(
      found,
      null,
      `${f}: ${found?.join(', ')} — используйте токены (bg-panel, text-ink-muted, border-line…)`,
    );
  }
  const css = fs.readFileSync('src/index.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const hex = css.replace(/@font-face\s*{[^}]*}/g, '').match(/#[0-9a-fA-F]{3,8}\b/g);
  assert.equal(hex, null, `src/index.css: ${hex?.join(', ')} — цвета только из токенов`);
});

test('viewport background: inverse Neutral tone mapping returns the token colour on screen', async () => {
  const { neutralToneMap, inverseNeutralToneMap } = await import('../src/render/toneInverse');
  const toLin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const hex = (h: string) =>
    [1, 3, 5].map((i) => toLin(parseInt(h.slice(i, i + 2), 16) / 255)) as [number, number, number];
  const tokens = JSON.parse(fs.readFileSync('standards/tokens/tokens.json', 'utf8'));
  const mid = tokens.color['viewport-mid'];
  for (const h of [mid.$value, mid.$extensions['lab.light'], '#000000', '#17181a', '#eceef1']) {
    const target = hex(h);
    const out = neutralToneMap(inverseNeutralToneMap(target));
    for (let k = 0; k < 3; k++)
      assert.ok(Math.abs(out[k] - target[k]) < 1e-4, `${h}: канал ${k} ${out[k]} ≠ ${target[k]}`);
  }
  // без поправки тёмный фон проваливался (#2c2e32 → ≈ #0d121b)
  const raw = neutralToneMap(hex(mid.$value));
  assert.ok(raw[0] < hex(mid.$value)[0] * 0.5);
});
