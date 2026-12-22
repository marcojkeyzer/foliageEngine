import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  CachedCardBatch,
  CachedCardPrototype,
  DEFAULT_CARD_SETTINGS,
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

test('default card policy is all-visible, centre POV, and exact angle', () => {
  assert.equal(DEFAULT_CARD_SETTINGS.cacheMode, 'all');
  assert.equal(DEFAULT_CARD_SETTINGS.referenceMode, 'center');
  assert.equal(DEFAULT_CARD_SETTINGS.angleStep, 0);
});

test('prototype placements are deterministic individual trees without groves', () => {
  const a = createPrototypePlacements(60, 3, 7, 100);
  const b = createPrototypePlacements(60, 3, 7, 100);
  assert.equal(a.length, 60);
  assert.deepEqual(a.map((item) => item.position.toArray()), b.map((item) => item.position.toArray()));
  assert.deepEqual(a.map((item) => item.variant), b.map((item) => item.variant));
  assert.deepEqual([...new Set(a.map((item) => item.variant))].sort(), [0, 1, 2]);
  assert.ok(a.every((item) => item.grove === undefined));
  assert.ok(a.every((item) => Number.isFinite(item.phase)));
  assert.ok(a.every((item) => item.yaw === 0), 'random yaw is disabled by default');
  const rotating = createPrototypePlacements(60, 3, 7, 100, { randomRotations: true });
  assert.ok(rotating.some((item) => item.yaw !== 0));
  assert.deepEqual(rotating.map((item) => item.position), a.map((item) => item.position));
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

test('cached card batches expose independent current and incoming maps', () => {
  const asset = { box: new THREE.Box3(new THREE.Vector3(-1, 0, -1), new THREE.Vector3(1, 4, 1)) };
  const wind = { uTime: { value: 0 }, uWindStrength: { value: 0 } };
  const batch = new CachedCardBatch(asset, 1, wind);
  const current = new THREE.DataTexture(new Uint8Array([255, 0, 0, 255]), 1, 1);
  const incoming = new THREE.DataTexture(new Uint8Array([0, 255, 0, 255]), 1, 1);
  try {
    batch.setItems([placement(0, 0, 0)]);
    batch.setTransition(current, incoming, 0.35);
    assert.equal(batch.material.uniforms.uMap.value, current);
    assert.equal(batch.material.uniforms.uNextMap.value, incoming);
    assert.equal(batch.material.uniforms.uHasNext.value, 1);
    assert.equal(batch.material.uniforms.uBlend.value, 0.35);
    batch.setMap(current);
    assert.equal(batch.material.uniforms.uNextMap.value, null);
    assert.equal(batch.material.uniforms.uHasNext.value, 0);
    assert.equal(batch.material.uniforms.uBlend.value, 0);
  } finally {
    batch.dispose();
    current.dispose();
    incoming.dispose();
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

function policyFixture(terrain = null, overrides = {}) {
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
      activeTreeId: -1,
      captureIdleDelay: 0,
      focusDwell: 0,
      transitionDuration: 0,
      refreshAngle: 1,
      refreshDistance: 0.1,
      nearDistance: 1000,
      farDistance: 2000,
      nearScale: 1,
      midScale: 1,
      farScale: 1,
      ...overrides,
    },
  });
  prototype.placements = [0, 1, 2].map((variant) => {
    const item = placement(variant, (variant - 1) * 4, 0, variant);
    updatePlacementCenter(item, assets[variant]);
    return item;
  });
  const sameModelSibling = placement(3, 1, 1, 1);
  updatePlacementCenter(sameModelSibling, assets[1]);
  prototype.placements.push(sameModelSibling);
  for (const batch of prototype.batches) batch.dispose();
  prototype.batches = assets.map((asset) => {
    const batch = new CachedCardBatch(asset, 4, prototype.windUniforms);
    prototype.group.add(batch.mesh);
    return batch;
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

function settleBaselines(prototype, maximum = 60) {
  for (let index = 0; index < maximum; index++) {
    prototype.update();
    assert.ok(prototype.stats.capturesThisFrame <= 1, 'warmup must remain budgeted');
    if (prototype.stats.pendingBaselines === 0
      && prototype.stats.pendingCaptures === 0
      && prototype.stats.transitioning === 0) return;
  }
  assert.fail('capture and transition queues should settle');
}

test('sticky mode updates one tree and preserves every non-active image', () => {
  const { prototype, camera } = policyFixture();
  try {
    prototype.update(true);
    assert.equal(prototype.stats.captures, 1);
    assert.equal(prototype.stats.capturesThisFrame, 1);
    assert.equal(prototype.stats.visibleCards, 4);
    assert.equal(prototype.individualCaches.size, 1);
    settleBaselines(prototype);
    const baseKeys = prototype.entries.map((entry) => entry.key);
    const baseTargets = prototype.entries.map((entry) => entry.target);

    let before = prototype.stats.captures;
    prototype.update();
    assert.equal(prototype.stats.captures, before, 'static camera must not recapture cached images');

    camera.position.x += 0.25;
    camera.lookAt(0, 2, 0);
    camera.updateMatrixWorld();
    before = prototype.stats.captures;
    prototype.update();
    assert.equal(prototype.stats.captures - before, 1);
    assert.equal(prototype.stats.capturesThisFrame, 1);
    assert.deepEqual(prototype.entries.map((entry) => entry.key), baseKeys);
    assert.deepEqual(prototype.entries.map((entry) => entry.target), baseTargets);

    const activeId = prototype.stats.activeTreeId;
    const previous = prototype.individualCaches.get(activeId);
    assert.ok(previous?.target);
    const previousKey = previous.key;
    const previousTarget = previous.target;
    const previousPlacement = previous.placement;

    before = prototype.stats.captures;
    prototype.update();
    assert.equal(prototype.stats.captures, before);
    assert.equal(previous.target, previousTarget);
    assert.equal(previous.key, previousKey);

    const sibling = prototype.placements.find((item) => (
      item.variant === previousPlacement.variant && item.id !== activeId
    ));
    assert.ok(sibling, 'same-model sibling is required for this test');
    prototype.setActiveTree(sibling.id);
    camera.position.x += 0.25;
    camera.lookAt(0, 2, 0);
    camera.updateMatrixWorld();
    before = prototype.stats.captures;
    prototype.update();
    assert.equal(prototype.stats.captures - before, 1);
    assert.equal(prototype.individualCaches.size, 2);
    assert.equal(previous.target, previousTarget, 'previous active image must be retained');
    assert.equal(previous.key, previousKey, 'previous active key must not be invalidated');
    const siblingRecord = prototype.individualCaches.get(sibling.id);
    assert.ok(siblingRecord?.target);
    assert.notEqual(siblingRecord.target, previousTarget);
    assert.notEqual(siblingRecord.key, previousKey);
    assert.deepEqual(prototype.entries.map((entry) => entry.key), baseKeys);
    assert.deepEqual(prototype.entries.map((entry) => entry.target), baseTargets);

    before = prototype.stats.captures;
    prototype.update(true);
    assert.equal(prototype.stats.captures - before, 1, 'forced sticky refreshes are focused-only');
    assert.equal(prototype.stats.capturesThisFrame, 1);
    prototype.clearIndividualCaches();
    assert.equal(prototype.individualCaches.size, 0);
  } finally {
    prototype.dispose();
  }
});

test('ordinary sticky initialization is budgeted and lazily fills only missing baselines', () => {
  const { prototype, camera } = policyFixture();
  try {
    prototype.update();
    assert.equal(prototype.stats.captures, 1);
    assert.equal(prototype.stats.capturesThisFrame, 1);
    assert.equal(prototype.individualCaches.size, 1);
    assert.equal(prototype.entries.filter((entry) => entry.target).length, 1);
    const activeId = prototype.stats.activeTreeId;
    const activeRecord = prototype.individualCaches.get(activeId);
    const activeBaseline = prototype.entries[activeRecord.placement.variant].target;
    settleBaselines(prototype);
    assert.ok(prototype.entries.every((entry) => entry.target !== null));
    assert.equal(prototype.entries[activeRecord.placement.variant].target, activeBaseline);
    assert.equal(activeRecord.ownsTarget, true);
    assert.notEqual(activeRecord.target, activeBaseline);

    const beforeStatic = prototype.stats.captures;
    prototype.update();
    assert.equal(prototype.stats.captures, beforeStatic);

    camera.position.x += 0.25;
    camera.lookAt(0, 2, 0);
    camera.updateMatrixWorld();
    const beforeMove = prototype.stats.captures;
    prototype.update();
    assert.equal(prototype.stats.captures - beforeMove, 1);
    assert.equal(prototype.stats.capturesThisFrame, 1);

    const beforeForce = prototype.stats.captures;
    prototype.update(true);
    assert.equal(prototype.stats.captures - beforeForce, 1);
    assert.equal(prototype.stats.capturesThisFrame, 1);
  } finally {
    prototype.dispose();
  }
});

test('focused captures use a separate incoming target throughout the fade', () => {
  const { prototype, camera } = policyFixture(null, { transitionDuration: 0.2 });
  try {
    prototype.update(true);
    settleBaselines(prototype);
    const record = prototype.individualCaches.get(prototype.stats.activeTreeId);
    const oldTarget = record.target;
    const oldTexture = oldTarget.texture;
    const baseTargets = prototype.entries.map((entry) => entry.target);

    camera.position.x += 0.25;
    camera.lookAt(0, 2, 0);
    camera.updateMatrixWorld();
    prototype.update(true, 0.016);
    assert.equal(prototype.stats.capturesThisFrame, 1);
    assert.equal(record.target, oldTarget, 'displayed target must not be overwritten');
    assert.ok(record.pending?.target);
    assert.notEqual(record.pending.target, oldTarget);
    assert.equal(record.batch.material.uniforms.uMap.value, oldTexture);
    assert.equal(record.batch.material.uniforms.uNextMap.value, record.pending.target.texture);
    assert.equal(record.batch.material.uniforms.uBlend.value, 0);
    assert.deepEqual(prototype.entries.map((entry) => entry.target), baseTargets);

    prototype.update(false, 0.1);
    assert.equal(record.target, oldTarget);
    assert.ok(record.blend > 0 && record.blend < 1);
    assert.equal(record.batch.material.uniforms.uMap.value, oldTexture);
    assert.equal(prototype.stats.capturesThisFrame, 0);

    prototype.update(false, 0.1);
    assert.equal(record.pending, null);
    assert.notEqual(record.target, oldTarget);
    assert.equal(record.blend, 0);
    assert.deepEqual(prototype.entries.map((entry) => entry.target), baseTargets);
  } finally {
    prototype.dispose();
  }
});

test('angular fade can return to the old view without a forced swap', () => {
  const { prototype, camera } = policyFixture(null, { transitionDuration: 0.2 });
  try {
    prototype.update(true);
    settleBaselines(prototype);
    const record = prototype.individualCaches.get(prototype.stats.activeTreeId);
    const oldTarget = record.target;
    const originalPosition = camera.position.clone();
    camera.position.x += 0.25;
    camera.lookAt(0, 2, 0);
    camera.updateMatrixWorld();
    prototype.update(true, 0.016);
    assert.ok(record.pending);

    camera.position.copy(originalPosition);
    camera.lookAt(0, 2, 0);
    camera.updateMatrixWorld();
    prototype.update(false, 0.016);
    assert.equal(record.target, oldTarget);
    assert.equal(record.pending, null);
    assert.equal(record.blend, 0);
    assert.equal(prototype.stats.capturesThisFrame, 0);
  } finally {
    prototype.dispose();
  }
});

test('focus hysteresis and dwell prevent centre-FOV flicker', () => {
  const { prototype, camera } = policyFixture();
  try {
    camera.position.set(0, 0, 0);
    camera.lookAt(0, 0, -1);
    camera.updateMatrixWorld();
    const current = placement(90, 5, -10);
    const better = placement(91, 0, -20);
    prototype._focusedPlacement = current;
    prototype.settings.focusHysteresis = 5;
    prototype.settings.focusDwell = 0.2;
    assert.equal(prototype._selectStickyFocus([current, better], 0.1), current);
    assert.equal(prototype.stats.focusCandidateId, better.id);
    assert.equal(prototype._selectStickyFocus([current, better], 0.1), better);

    const slightlyOffAxis = placement(92, 1, -20);
    const centred = placement(93, 0, -20);
    prototype._focusedPlacement = slightlyOffAxis;
    prototype._focusCandidate = null;
    prototype._focusCandidateTime = 0;
    prototype.settings.focusHysteresis = 10;
    assert.equal(prototype._selectStickyFocus([slightlyOffAxis, centred], 1), slightlyOffAxis);
  } finally {
    prototype.dispose();
  }
});

test('biome placement options select species slots and density deterministically', () => {
  const terrain = {
    getHeight: () => 2,
    getBiome: () => ({ id: 'wetland' }),
  };
  const options = {
    terrain,
    variantSlots: { wetland: [10, 11] },
    densityByBiome: { wetland: 1 },
  };
  const placements = createPrototypePlacements(40, 14, 7, 100, options);
  assert.equal(placements.length, 40);
  assert.ok(placements.every((item) => item.biome === 'wetland'));
  assert.ok(placements.every((item) => item.variant === 10 || item.variant === 11));
  assert.ok(placements.every((item) => item.position.y === 2));
  assert.deepEqual(placements, createPrototypePlacements(40, 14, 7, 100, options));
  assert.equal(createPrototypePlacements(40, 14, 7, 100, {
    ...options, densityByBiome: { wetland: 0 },
  }).length, 0);
});

test('streamed placement rebuilds preserve overlapping histories and unload removed trees', () => {
  const { prototype } = policyFixture();
  const raw = (id, x, variant = 0) => ({
    ...placement(0, x, 0, variant), id, phase: 0.25, center: new THREE.Vector3(),
  });
  const provider = {
    revision: 1,
    changed: false,
    chunks: new Map([['0,0', [raw('a', -4, 0), raw('b', 0, 1), raw('c', 4, 2)]]]),
    getPlacements() { return [...this.chunks.values()].flat(); },
    update() { return this.changed; },
  };
  try {
    prototype.placementProvider = provider;
    prototype.rebuildPlacements();
    assert.equal(prototype.placements.length, 3);
    assert.equal(prototype.stats.streaming, true);
    assert.ok(prototype.placements.every((placement) => placement.position.isVector3));
    prototype.update(true);
    const activeId = prototype.stats.activeTreeId;
    const record = prototype.individualCaches.get(activeId);
    assert.ok(record);
    const oldPlacement = record.placement;
    const oldTarget = record.target;
    const providerId = record.placement.providerId;

    provider.revision = 2;
    provider.changed = true;
    provider.chunks = new Map([['0,0', [
      raw('a', -4, 0), raw('b', 0, 1), raw('c', 4, 2), raw('d', 8, 0),
    ]]]);
    prototype._syncPlacementProvider();
    assert.equal(prototype.placements.length, 4);
    assert.equal(prototype.individualCaches.get(activeId), record);
    assert.equal(record.target, oldTarget);
    assert.notEqual(record.placement, oldPlacement);
    assert.equal(record.placement.providerId, providerId);

    provider.revision = 3;
    provider.chunks = new Map([['0,0', prototype.placements
      .filter((placement) => placement.id !== activeId)
      .map((placement) => raw(placement.providerId, placement.position.x, placement.variant))]]);
    prototype._syncPlacementProvider();
    assert.equal(prototype.individualCaches.has(activeId), false);
    assert.ok(prototype.placements.every((placement) => placement.id !== activeId));
  } finally {
    prototype.dispose();
  }
});

test('exact all-visible mode ignores sub-threshold camera movement', () => {
  const { prototype, camera } = policyFixture(null, { cacheMode: 'all' });
  try {
    prototype.update(true);
    settleBaselines(prototype);
    const before = prototype.stats.captures;
    const targets = prototype._captureTargets();
    camera.position.x += 0.001;
    camera.lookAt(0, 2, 0);
    camera.updateMatrixWorld();
    prototype.update(false, 0.016);
    assert.equal(prototype.stats.captures, before);
    assert.deepEqual(prototype._captureTargets(), targets);
  } finally {
    prototype.dispose();
  }
});

test('baseline refreshes retain the old target until the fade completes', () => {
  const { prototype } = policyFixture(null, { transitionDuration: 0.2 });
  try {
    prototype.update(true);
    settleBaselines(prototype);
    const index = prototype.entries.findIndex((entry, entryIndex) => (
      entry.target && !prototype._baselineBorrowed(entryIndex)
    ));
    assert.ok(index >= 0);
    const entry = prototype.entries[index];
    const oldTarget = entry.target;
    const descriptor = prototype._describeReference(entry, entry.reference);
    prototype.stats.capturesThisFrame = 0;
    assert.equal(prototype._refreshBase(index, descriptor), true);
    assert.equal(entry.target, oldTarget);
    assert.ok(entry.pending?.target);
    assert.notEqual(entry.pending.target, oldTarget);
    assert.equal(prototype.batches[index].material.uniforms.uMap.value, oldTarget.texture);
    prototype._advanceBase(entry, 0.1);
    assert.equal(entry.target, oldTarget);
    assert.ok(entry.blend > 0 && entry.blend < 1);
    prototype._advanceBase(entry, 0.1);
    assert.equal(entry.pending, null);
    assert.notEqual(entry.target, oldTarget);
  } finally {
    prototype.dispose();
  }
});

test('all-visible mode queues every type with at most one capture per update', () => {
  const { prototype, camera } = policyFixture();
  try {
    prototype.setCacheMode('all');
    prototype.update(true);
    assert.equal(prototype.stats.captures, 1);
    assert.equal(prototype.stats.capturesThisFrame, 1);
    for (let index = 0; index < 10 && prototype.stats.pendingCaptures > 0; index++) {
      prototype.update();
      assert.ok(prototype.stats.capturesThisFrame <= 1);
    }
    assert.ok(prototype.stats.captures >= 3, 'all baselines plus private focused captures complete');
    assert.equal(prototype.stats.pendingCaptures, 0);
    assert.ok(prototype.entries.every((entry) => entry.target));

    let before = prototype.stats.captures;
    prototype.update();
    assert.equal(prototype.stats.captures, before);
    camera.lookAt(2, 2, 0);
    camera.updateMatrixWorld();
    before = prototype.stats.captures;
    prototype.update();
    assert.equal(prototype.stats.captures - before, 1);
    for (let index = 0; index < 10; index++) {
      before = prototype.stats.captures;
      prototype.update();
      assert.ok(prototype.stats.captures - before <= 1);
      if (prototype.stats.captures === before && prototype.stats.pendingCaptures === 0) break;
    }
    before = prototype.stats.captures;
    prototype.update();
    assert.equal(prototype.stats.captures, before);
    assert.equal(prototype.individualGroup.visible, true);
    assert.ok(prototype.individualCaches.size > 0, 'all-visible keeps a private centre-view card');
  } finally {
    prototype.dispose();
  }
});
