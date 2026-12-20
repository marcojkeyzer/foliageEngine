import test from 'node:test';
import assert from 'node:assert/strict';
import {
  projectedPixelSize, projectedTextureLod, shouldUseFullGeometry,
} from '../src/lod.js';

test('projected size uses drawing-buffer focal pixels without another DPR multiply', () => {
  assert.equal(projectedPixelSize(10, 20, 500), 250);
  assert.equal(projectedPixelSize(10, 0, 500), 50000);
});

test('capture LOD continuously follows projected size and clamps to available mips', () => {
  assert.equal(projectedTextureLod(256, 64), 0);
  assert.equal(projectedTextureLod(64, 64), 0);
  assert.equal(projectedTextureLod(32, 64), 1);
  assert.equal(projectedTextureLod(16, 64), 2);
  assert.equal(projectedTextureLod(8, 64), 3);
  assert.equal(projectedTextureLod(0.001, 64), 6);
  assert.ok(projectedTextureLod(20, 64) > projectedTextureLod(40, 64));
  assert.equal(projectedTextureLod(32, 64, 2), 2);
});

test('full geometry handoff has hysteresis but leaf density is not a LOD input', () => {
  assert.equal(shouldUseFullGeometry(100, 100, false, 0.08), false);
  assert.equal(shouldUseFullGeometry(109, 100, false, 0.08), true);
  assert.equal(shouldUseFullGeometry(95, 100, true, 0.08), true);
  assert.equal(shouldUseFullGeometry(91, 100, true, 0.08), false);
});
