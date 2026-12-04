import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ru } from '../src/i18n/ru';

// Строки интерфейса живут в src/i18n (LABS UI-UX: один словарь на язык). Кириллица в коде UI вне
// комментариев — признак забытой строки: её не увидит переводчик, и она разойдётся с соседями.
const UI_FILES = ['src/main.tsx', 'src/App.tsx', ...fs.readdirSync('src/ui').map((f) => path.join('src/ui', f))].filter((f) => /\.tsx?$/.test(f));

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');
}

test('i18n: UI code has no hard-coded Cyrillic strings (all go through src/i18n)', () => {
  const leaks: string[] = [];
  for (const f of UI_FILES) {
    stripComments(fs.readFileSync(f, 'utf8'))
      .split('\n')
      .forEach((line, i) => {
        if (/[А-Яа-яЁё]/.test(line)) leaks.push(`${f}:${i + 1}: ${line.trim().slice(0, 100)}`);
      });
  }
  assert.deepEqual(leaks, [], 'вынесите строки в src/i18n/ru.ts');
});

test('i18n: every export format has a label and a hint', () => {
  for (const [kind, f] of Object.entries(ru.inspector.exports)) {
    assert.ok(f.label.trim() && f.hint.trim(), kind);
  }
  assert.equal(ru.inspector.presets(0), 'Пресеты');
  assert.equal(ru.inspector.presets(3), 'Пресеты (3)');
});
