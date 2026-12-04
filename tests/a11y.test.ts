import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fmtNum, t } from '../src/i18n';
import { HOTKEYS, hotkeyAction } from '../src/ui/hotkeys';

const ev = (key: string, extra: Partial<KeyboardEvent> & { tag?: string; editable?: boolean } = {}) => ({
  key,
  code: extra.code ?? '',
  ctrlKey: extra.ctrlKey ?? false,
  metaKey: extra.metaKey ?? false,
  altKey: extra.altKey ?? false,
  repeat: extra.repeat ?? false,
  target: { tagName: extra.tag ?? 'DIV', isContentEditable: extra.editable ?? false } as unknown as EventTarget,
});

test('hotkeys: registry keys map to their actions (case-insensitive)', () => {
  for (const h of HOTKEYS) {
    for (const k of h.keys) {
      assert.equal(hotkeyAction(ev(k)), h.action, k);
      assert.equal(hotkeyAction(ev(k.toLowerCase())), h.action, k.toLowerCase());
    }
  }
  assert.equal(hotkeyAction(ev('q')), null);
  assert.equal(hotkeyAction(ev('r')), null, 'R в LABS — mat.lab «случайный материал», у нас не занята');
});

test('hotkeys: physical key codes work on non-Latin layouts (ЙЦУКЕН)', () => {
  assert.equal(hotkeyAction(ev('а', { code: 'KeyF' })), 'fit');
  assert.equal(hotkeyAction(ev('Home', { code: 'Home' })), 'fit');
  assert.equal(hotkeyAction(ev('е', { code: 'KeyT' })), 'rotate');
  assert.equal(hotkeyAction(ev('ц', { code: 'KeyW' })), 'wire');
  assert.equal(hotkeyAction(ev('и', { code: 'KeyB' })), 'bbox');
  assert.equal(hotkeyAction(ev('ч', { code: 'KeyX' })), 'section');
  assert.equal(hotkeyAction(ev('ф', { code: 'KeyA' })), 'ao');
  assert.equal(hotkeyAction(ev(',', { code: 'Digit7' })), null);
});

test('hotkeys: ignored in form fields, contenteditable, with modifiers and on auto-repeat', () => {
  for (const tag of ['INPUT', 'TEXTAREA', 'SELECT']) assert.equal(hotkeyAction(ev('w', { tag })), null, tag);
  assert.equal(hotkeyAction(ev('w', { editable: true })), null);
  assert.equal(hotkeyAction(ev('x', { ctrlKey: true })), null, 'Ctrl+X — вырезать, не разрез');
  assert.equal(hotkeyAction(ev('s', { ctrlKey: true })), null, 'Ctrl+S — сохранение страницы');
  assert.equal(hotkeyAction(ev('r', { metaKey: true })), null, '⌘R — перезагрузка');
  assert.equal(hotkeyAction(ev('b', { altKey: true })), null);
  assert.equal(hotkeyAction(ev('w', { repeat: true })), null);
});

test('hotkeys: every action has a unique key and a non-empty label', () => {
  const keys = HOTKEYS.flatMap((h) => h.keys.map((k) => k.toLowerCase()));
  assert.equal(new Set(keys).size, keys.length);
  for (const h of HOTKEYS) assert.ok(h.label.trim().length > 0, h.action);
});

test('i18n: fmtNum uses the locale decimal comma, trims zeros, handles edge cases', () => {
  assert.equal(fmtNum(7.9375), '7,938');
  assert.equal(fmtNum(1.25), '1,25');
  assert.equal(fmtNum(40), '40');
  assert.equal(fmtNum(12345.678, 1), '12345,7');
  assert.equal(fmtNum(-0.0001), '0');
  assert.equal(fmtNum(-1.5), '-1,5');
  assert.equal(fmtNum(Number.NaN), '—');
  assert.equal(fmtNum(Number.POSITIVE_INFINITY), '—');
});

test('i18n: dictionary has no empty strings and functions produce text', () => {
  const walk = (o: unknown, path: string) => {
    if (typeof o === 'string') assert.ok(o.trim().length > 0, path);
    else if (typeof o === 'function') assert.ok(String((o as (...a: unknown[]) => string)(1, 2)).length > 0, path);
    else for (const [k, v] of Object.entries(o as object)) walk(v, `${path}.${k}`);
  };
  walk(t, 't');
});

test('a11y: index.html declares the document language', () => {
  assert.match(fs.readFileSync('index.html', 'utf8'), /<html lang="ru">/);
});
