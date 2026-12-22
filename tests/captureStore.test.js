import test from 'node:test';
import assert from 'node:assert/strict';
import { captureFromPackage } from '../src/captureStore.js';

function record(anisotropy = null) {
  return {
    manifest: {
      lightingMode: 'baked',
      compression: 'rgba8',
      center: [0, 0, 0],
      size: 1,
      views: 1,
      yawViews: 1,
      pitchStep: 45,
      pitchRings: 3,
      tile: 1,
      alphaTest: 0.02,
      anisotropy,
      normal: null,
    },
    albedo: new Uint8Array([255, 255, 255, 255]),
    normal: null,
    albedoLevels: null,
    normalLevels: null,
  };
}

const renderer = {
  capabilities: { getMaxAnisotropy: () => 16 },
  initTexture() {},
};

test('capture import honors configured anisotropy and manifest fallback', () => {
  const configured = captureFromPackage(record(4), renderer, { anisotropy: 2 });
  assert.equal(configured.albedoTexture.anisotropy, 2);
  assert.equal(configured.anisotropy, 2);
  configured.albedoTexture.dispose();

  const manifested = captureFromPackage(record(4), renderer);
  assert.equal(manifested.albedoTexture.anisotropy, 4);
  assert.equal(manifested.anisotropy, 4);
  manifested.albedoTexture.dispose();
});
