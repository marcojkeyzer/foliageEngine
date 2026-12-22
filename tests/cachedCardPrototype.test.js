import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  CachedCardBatch,
  CachedCardPrototype,
  cameraMovement,
  createPrototypePlacements,
  lightingKey,
  resolutionBandForDistance,
  resolveCaptureSize,
  quantizeDirection,
  referenceViewKey,
  selectReference,
  updatePlacementCenter,
} from '../src/cachedCardPrototype.js';
import { isTextEntryElement } from '../src/uiControls.js';

function placement(id, x, z, variant = 0) {
  return {
    id,
    position: new THREE.Vector3(x, 0, z),
    center: new THREE.Vector3(x, 2, z),
    variant,
    yaw: 0,
    scale: 1,
    phase: id * 0.37,
  };
}

test('prototype placements are deterministic individual trees without groves', () => {
  const a = createPrototypePlacements(60, 3, 7, 100);
  const b = createPrototypePlacements(60, 3, 7, 100);
  assert.equal(a.length, 60);
  assert.deepEqual(a.map((item) => item.position.toArray()), b.map((item) => item.position.toArray()));
  assert.deepEqual(a.map((item) => item.variant), b.map((item) => item.variant));
  assert.deepEqual([...new Set(a.map((item) => item.variant))].sort(), [0, 1, 2]);
  assert.ok(a.every((item) => item.grove === undefined));
  assert.ok(a.every((item) => Number.isFinite(item.phase)));
  assert.notDeepEqual(
    a.map((item) => item.position.toArray()),
    createPrototypePlacements(60, 3, 8, 100).map((item) => item.position.toArray())
  );
  assert.deepEqual(createPrototypePlacements(0), []);
});

test('placement centers include model bounds, yaw, scale, and world position', () => {
  const asset = { box: new THREE.Box3(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 4, 1)) };
  const item = placement(0, 3, 4);
  item.scale = 2;
  updatePlacementCenter(item, asset);
  assert.deepEqual(item.center.toArray(), [3, 4, 4]);
});

test('nearest and centre-FOV references choose different valid candidates', () => {
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 0, 0);
  camera.lookAt(0, 0, -1);
  camera.updateMatrixWorld();
  const nearest = placement(0, 4, -5);
  const centred = placement(1, 0, -20);
  const behind = placement(2, 0, 5);
  const candidates = [nearest, centred, behind];
  assert.equal(selectReference(candidates, camera, 'nearest'), nearest);
  assert.equal(selectReference(candidates, camera, 'center'), centred);
  assert.equal(selectReference([], camera), null);
  assert.equal(selectReference([behind], camera), null);
});

test('reference cache keys are stable inside a bucket and change across buckets', () => {
  const direction = new THREE.Vector3(0, 0, 1);
  const a = referenceViewKey(direction, 0, 15);
  const b = referenceViewKey(direction, 0.01, 15);
  assert.equal(a.key, b.key);
  assert.ok(Math.abs(a.direction.length() - 1) < 1e-6);
  const changed = referenceViewKey(new THREE.Vector3(1, 0, 1), 0.3, 15);
  assert.notEqual(a.key, changed.key);
  const quantized = quantizeDirection(new THREE.Vector3(0, 2, 0), 15);
  assert.ok(Math.abs(quantized.direction.y - 1) < 1e-6);
});

test('lighting cache keys ignore light distance but invalidate direction and intensity', () => {
  const sun = new THREE.DirectionalLight();
  const fill = new THREE.DirectionalLight();
  sun.position.set(4, 8, 6);
  fill.position.set(-4, 5, -2);
  const lights = {
    sun,
    fill,
    hemi: new THREE.HemisphereLight(),
    ambient: new THREE.AmbientLight(),
  };
  const initial = lightingKey(lights);
  sun.position.multiplyScalar(3);
  assert.equal(lightingKey(lights), initial);
  sun.intensity += 0.1;
  assert.notEqual(lightingKey(lights), initial);
});

test('cached card batches share one texture and skip unchanged instance uploads', () => {
  const asset = { box: new THREE.Box3(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 4, 1)) };
  const wind = { uTime: { value: 0 }, uWindStrength: { value: 0.5 } };
  const batch = new CachedCardBatch(asset, 2, wind, { uvWind: 0.25 });
  const texture = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  const items = [placement(0, 1, 2), placement(1, 3, 4, 1)];
  try {
    batch.setMap(texture);
    batch.setItems(items);
    assert.equal(batch.mesh.count, 2);
    assert.equal(batch.mesh.visible, true);
    assert.equal(batch.material.uniforms.uMap.value, texture);
    assert.equal(batch.material.uniforms.uTime, wind.uTime);
    assert.equal(batch.material.uniforms.uWindStrength, wind.uWindStrength);
    assert.equal(batch.phases.array[1], Math.fround(items[1].phase));
    const matrixVersion = batch.mesh.instanceMatrix.version;
    const phaseVersion = batch.phases.version;
    batch.setItems(items);
    assert.equal(batch.mesh.instanceMatrix.version, matrixVersion);
    assert.equal(batch.phases.version, phaseVersion);
    batch.setItems([{ ...items[0] }, items[1]]);
    assert.ok(batch.mesh.instanceMatrix.version > matrixVersion);
    assert.ok(batch.phases.version > phaseVersion);
    batch.setMap(null);
    assert.equal(batch.mesh.visible, false);
  } finally {
    batch.dispose();
    texture.dispose();
  }
});

test('zero angle keys preserve exact views and camera epsilon detects movement', () => {
  const direction = new THREE.Vector3(0.2, 0.1, 1).normalize();
  const exact = referenceViewKey(direction, 0.123, 0);
  assert.equal(exact.exact, true);
  assert.ok(exact.direction.distanceTo(direction) < 1e-12);
  assert.notEqual(exact.key, referenceViewKey(direction, 0.124, 0).key);

  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 0, 10);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  const position = camera.position.clone();
  const forward = camera.getWorldDirection(new THREE.Vector3());
  assert.equal(cameraMovement(camera, position, forward, 0).changed, false);
  camera.lookAt(1, 0, 0);
  camera.updateMatrixWorld();
  assert.equal(cameraMovement(camera, position, forward, 0).changed, true);
  assert.equal(cameraMovement(camera, position, forward, 90).changed, false);
});

test('distance resolution bands include hysteresis and hardware clamping', () => {
  const settings = {
    nearDistance: 50,
    farDistance: 100,
    nearScale: 1,
    midScale: 0.5,
    farScale: 0.25,
    lodHysteresis: 0.1,
  };
  assert.equal(resolutionBandForDistance(49, settings), 'near');
  assert.equal(resolutionBandForDistance(51, settings, 'near'), 'near');
  assert.equal(resolutionBandForDistance(56, settings, 'near'), 'mid');
  assert.equal(resolutionBandForDistance(105, settings, 'mid'), 'mid');
  assert.equal(resolutionBandForDistance(111, settings, 'mid'), 'far');
  assert.equal(resolutionBandForDistance(80, settings, 'far'), 'mid');
  assert.equal(resolveCaptureSize(256, 'mid', settings, 8192), 128);
  assert.equal(resolveCaptureSize(256, 'far', settings, 8192), 64);
  assert.equal(resolveCaptureSize(2048, 'near', settings, 1000), 1000);
  assert.equal(resolveCaptureSize(16, 'far', settings, 8192), 16);
});

test('text-entry focus protection distinguishes typing from buttons and ranges', () => {
  const element = (tag, type = '', contentEditable = false) => ({
    tagName: tag.toUpperCase(),
    type,
    isContentEditable: contentEditable,
    getAttribute: (name) => name === 'type' ? type : null,
  });
  assert.equal(isTextEntryElement(element('input', 'text')), true);
  assert.equal(isTextEntryElement(element('textarea')), true);
  assert.equal(isTextEntryElement(element('select')), true);
  assert.equal(isTextEntryElement(element('div', '', true)), true);
  assert.equal(isTextEntryElement(element('input', 'range')), false);
  assert.equal(isTextEntryElement(element('button')), false);
  assert.equal(isTextEntryElement(element('canvas')), false);
});

function policyFixture(terrain = null) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 1000);
  camera.position.set(0, 5, 30);
  camera.lookAt(0, 2, 0);
  camera.updateMatrixWorld();
  const renderer = {
    extensions: { has: () => false },
    capabilities: { maxTextureSize: 4096 },
  };
  const assets = Array.from({ length: 3 }, (_, index) => {
    const group = new THREE.Group();
    group.name = `fake-asset-${index}`;
    return {
      group,
      box: new THREE.Box3(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 4, 1)),
      dispose() { group.removeFromParent(); },
    };
  });
  const sun = new THREE.DirectionalLight();
  const fill = new THREE.DirectionalLight();
  sun.position.set(4, 8, 6);
  fill.position.set(-4, 5, -2);
  const prototype = new CachedCardPrototype({
    scene,
    renderer,
    camera,
    assets,
    lights: {
      sun,
      fill,
      hemi: new THREE.HemisphereLight(),
      ambient: new THREE.AmbientLight(),
    },
    windUniforms: { uTime: { value: 0 }, uWindStrength: { value: 0 } },
    terrain,
    settings: {
      treeCount: 3,
      radius: 20,
      captureSize: 64,
      angleStep: 0,
      cacheMode: 'sticky',
      activeVariant: 0,
      nearDistance: 1000,
      farDistance: 2000,
      nearScale: 1,
      midScale: 1,
      farScale: 1,
    },
  });
  prototype.placements = [0, 1, 2].map((variant) => {
    const item = placement(variant, (variant - 1) * 4, 0, variant);
    updatePlacementCenter(item, assets[variant]);
    return item;
  });
  prototype._capture = (entry, view, size) => {
    if (!entry.target) {
      entry.target = {
        width: size,
        height: size,
        texture: { variant: entry.index },
        dispose() {},
      };
    } else {
      entry.target.width = size;
      entry.target.height = size;
    }
    entry.resolutionSize = size;
  };
  return { prototype, camera };
}

test('terrain seed and heightfield changes refresh tree heights and centers', () => {
  const terrain = {
    seed: 1,
    heightfield: {},
    getHeight(x, z) { return this.seed + x + z; },
  };
  const { prototype } = policyFixture(terrain);
  try {
    prototype.update(true);
    const before = prototype.stats.captures;
    terrain.seed = 2;
    terrain.heightfield = {};
    prototype.update();
    assert.ok(prototype.stats.captures > before);
    assert.ok(prototype.placements.every((item) => (
      item.position.y === terrain.getHeight(item.position.x, item.position.z)
    )));
  } finally {
    prototype.dispose();
  }
});

test('sticky mode refreshes only the active type; all mode refreshes every visible type', () => {
  const { prototype, camera } = policyFixture();
  try {
    prototype.update(true);
    assert.equal(prototype.stats.captures, 3);
    assert.equal(prototype.stats.visibleCards, 3);
    const otherKeys = [prototype.entries[1].key, prototype.entries[2].key];
    const otherTargets = [prototype.entries[1].target, prototype.entries[2].target];

    camera.position.x += 0.25;
    camera.lookAt(0, 2, 0);
    camera.updateMatrixWorld();
    let before = prototype.stats.captures;
    prototype.update();
    assert.equal(prototype.stats.captures - before, 1);
    assert.equal(prototype.stats.capturesThisFrame, 1);
    assert.deepEqual([prototype.entries[1].key, prototype.entries[2].key], otherKeys);
    assert.deepEqual([prototype.entries[1].target, prototype.entries[2].target], otherTargets);
    assert.ok(prototype.stats.staleCaptures >= 2);

    before = prototype.stats.captures;
    prototype.update();
    assert.equal(prototype.stats.captures, before);

    prototype.setCacheMode('all');
    camera.lookAt(2, 2, 0);
    camera.updateMatrixWorld();
    before = prototype.stats.captures;
    prototype.update();
    assert.equal(prototype.stats.captures - before, 3);
    before = prototype.stats.captures;
    prototype.update();
    assert.equal(prototype.stats.captures, before);

    prototype.setCacheMode('sticky');
    before = prototype.stats.captures;
    prototype.update(true);
    assert.equal(prototype.stats.captures - before, 3);
  } finally {
    prototype.dispose();
  }
});
