import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeState, decodeState } from '../src/utils/url';

test('url: round-trip — encode then decode returns original state', () => {
  const hash = encodeState('iso4014', { d: 'M10', L: 50 }, { body: 'zinc_blue' });
  const state = decodeState(hash)!;
  assert.equal(state.partId, 'iso4014');
  assert.deepEqual(state.params, { d: 'M10', L: '50' });
  assert.deepEqual(state.materials, { body: 'zinc_blue' });
});

test('url: encode produces hash with query', () => {
  const hash = encodeState('iso4032', { size: 'M8' }, {});
  assert.match(hash, /^#iso4032\?/);
  assert.match(hash, /size=M8/);
});

test('url: encode with no params produces bare hash', () => {
  const hash = encodeState('iso2338', {}, {});
  assert.equal(hash, '#iso2338');
});

test('url: decode handles special characters in values', () => {
  const hash = encodeState('part_1', { note: 'a b&c=d' }, {});
  const state = decodeState(hash)!;
  assert.equal(state.partId, 'part_1');
  assert.equal(state.params.note, 'a b&c=d');
});

test('url: decode handles empty hash and unknown format', () => {
  assert.equal(decodeState(''), null);
  assert.equal(decodeState('#'), null);
});

test('url: decode separates materials (m_ prefix) from params', () => {
  const hash = '#iso4014?d=M10&m_body=stainless_a2';
  const state = decodeState(hash)!;
  assert.deepEqual(state.params, { d: 'M10' });
  assert.deepEqual(state.materials, { body: 'stainless_a2' });
});

test('url: encode handles numeric values', () => {
  const hash = encodeState('p', { L: 42, step: 5 }, {});
  const state = decodeState(hash)!;
  assert.equal(state.params.L, '42');
  assert.equal(state.params.step, '5');
});
