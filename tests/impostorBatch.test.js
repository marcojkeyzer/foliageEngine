import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { BakedImpostorBatch } from '../src/bakedImpostors.js';
import { ImpostorBatch } from '../src/impostors.js';

function fixture() {
  const texture = new THREE.DataArrayTexture(new Uint8Array(4), 1, 1, 1);
  const capture = {
    albedoTexture: texture,
    texture,
    normalTexture: texture,
    center: new THREE.Vector3(),
    size: 1,
    yawViews: 1,
    pitchStep: 45,
    pitchRings: 3,
    tile: 1,
    alphaTest: 0.02,
    shadowMode: 'runtime',
  };
  const wind = { uTime: { value: 0 }, uWindStrength: { value: 0 } };
  const item = {
    position: new THREE.Vector3(1, 2, 3), yaw: 0.4, scale: 1.2, lod: 0,
  };
  return { texture, capture, wind, item };
}

for (const [name, Batch] of [['baked', BakedImpostorBatch], ['relightable', ImpostorBatch]]) {
  test(`${name} batches skip unchanged instance-matrix uploads`, () => {
    const { texture, capture, wind, item } = fixture();
    const batch = new Batch(capture, 2, wind);
    try {
      batch.setItems([item]);
      const version = batch.mesh.instanceMatrix.version;
      batch.setItems([item]);
      assert.equal(batch.mesh.instanceMatrix.version, version);
      batch.setItems([{ ...item }]);
      assert.ok(batch.mesh.instanceMatrix.version > version);
      assert.equal(batch.mesh.count, 1);
    } finally {
      batch.dispose();
      texture.dispose();
    }
  });
}
