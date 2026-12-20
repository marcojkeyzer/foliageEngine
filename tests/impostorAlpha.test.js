import test from 'node:test';
import assert from 'node:assert/strict';
import { bleedTransparentColors } from '../src/impostorAlpha.js';

test('edge colour bleed preserves every coverage value and covered RGB', () => {
  const data = new Uint8Array(5 * 5 * 4);
  const center = (2 * 5 + 2) * 4;
  data.set([40, 160, 80, 255], center);
  const alphaBefore = data.filter((_, index) => index % 4 === 3);
  bleedTransparentColors(data, 5, 5, 1, { iterations: 1 });
  assert.deepEqual([...data.slice(center, center + 4)], [40, 160, 80, 255]);
  assert.deepEqual(data.filter((_, index) => index % 4 === 3), alphaBefore);
  for (const [x, y] of [[1, 2], [3, 2], [2, 1], [2, 3]]) {
    const index = (y * 5 + x) * 4;
    assert.deepEqual([...data.slice(index, index + 3)], [40, 160, 80]);
    assert.equal(data[index + 3], 0, 'bleed must not create ghost coverage');
  }
  const diagonal = (1 * 5 + 1) * 4;
  assert.deepEqual([...data.slice(diagonal, diagonal + 3)], [0, 0, 0]);
});

test('multiple views and iterations fill isolated silhouettes without overlap alpha gain', () => {
  const data = new Uint8Array(3 * 3 * 4 * 2);
  data.set([200, 100, 50, 128], (1 * 3 + 1) * 4);
  const second = 3 * 3 * 4 + (1 * 3 + 1) * 4;
  data.set([20, 40, 60, 255], second);
  const alphaBefore = data.filter((_, index) => index % 4 === 3);
  bleedTransparentColors(data, 3, 3, 2, { iterations: 4 });
  assert.deepEqual(data.filter((_, index) => index % 4 === 3), alphaBefore);
  assert.deepEqual([...data.slice(0, 3)], [200, 100, 50]);
  assert.deepEqual([...data.slice(3 * 3 * 4, 3 * 3 * 4 + 3)], [20, 40, 60]);
  assert.throws(() => bleedTransparentColors(new Uint8Array(3), 1, 1), RangeError);
});
