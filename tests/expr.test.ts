import test from 'node:test';
import assert from 'node:assert/strict';
import { bool, evalExpr, num } from '../src/core/expr';

test('expr: basic arithmetic and precedence', () => {
  assert.equal(num('2 + 3 * 4', {}), 14);
  assert.equal(num('(2 + 3) * 4', {}), 20);
  assert.equal(num('2 ^ 3 ^ 2', {}), 512);
});

test('expr: variables and built-in functions', () => {
  const sc = { d: 10, k: 2 };
  assert.equal(num('d * k + min(5, 3)', sc), 23);
  assert.ok(Math.abs(num('sind(30)', {}) - 0.5) < 1e-9);
  assert.ok(Math.abs(num('cosd(60)', {}) - 0.5) < 1e-9);
});

test('expr: ternary and boolean logic', () => {
  assert.equal(evalExpr('x > 5 ? "big" : "small"', { x: 10 }), 'big');
  assert.equal(bool('a == 1 && b != 2', { a: 1, b: 3 }), true);
  assert.equal(bool('a == 1 || b == 2', { a: 0, b: 2 }), true);
});

test('expr: throws on unknown variable or syntax error', () => {
  assert.throws(() => num('unknown_var + 1', {}));
  assert.throws(() => num('1 + (2', {}));
});
