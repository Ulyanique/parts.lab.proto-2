import test from 'node:test';
import assert from 'node:assert/strict';
import { deletePreset, loadPresets, savePreset } from '../src/utils/presets';

function makeStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
  };
}

test('presets: save, load, overwrite, and delete', () => {
  const st = makeStorage();
  assert.deepEqual(loadPresets(st), []);

  savePreset({ name: 'M10x40', partId: 'iso4014', params: { d: 'M10', L: 40 }, mats: { body: 'steel' } }, st);
  assert.equal(loadPresets(st).length, 1);

  savePreset({ name: 'M10x40', partId: 'iso4014', params: { d: 'M10', L: 50 }, mats: { body: 'brass' } }, st);
  const loaded = loadPresets(st);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].params.L, 50);

  deletePreset('iso4014', 'M10x40', st);
  assert.deepEqual(loadPresets(st), []);
});
