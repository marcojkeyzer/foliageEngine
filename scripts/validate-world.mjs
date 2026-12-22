import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';

const base = process.env.FOLIAGE_BASE || 'http://127.0.0.1:4184';
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  protocolTimeout: 240000,
  args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
});
const page = await browser.newPage();
await page.setViewport({ width: 960, height: 720, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (error) => errors.push(`page: ${error.message}`));
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(`console: ${message.text()}`);
});

try {
  await page.goto(
    `${base}/?scene=cached&player=0&variants=4&terrainAmplitude=4&terrainChunks=1&treeChunks=1&stoneChunks=1&depth=3&leaves=8&capture=64&shadowSize=512&msaa=0&stoneDetail=1&stoneTextureSize=32`,
    { waitUntil: 'domcontentloaded', timeout: 60000 }
  );
  await page.waitForFunction(() => window.__foliage?.ready === true, { timeout: 180000 });
  const error = await page.evaluate(() => window.__foliage?.error);
  if (error) throw new Error(error);

  const initial = await page.evaluate(() => {
    const app = window.__foliage;
    const heights = [];
    for (let z = -1000; z <= 1000; z += 250) {
      for (let x = -1000; x <= 1000; x += 250) {
        heights.push(app.terrain.getHeight(x, z));
      }
    }
    const pine = app.assets.find((asset) => asset.variation?.id === 'boreal-pine');
    const spruce = app.assets.find((asset) => asset.variation?.id === 'boreal-spruce');
    return {
      cacheMode: app.settings.cacheMode,
      referenceMode: app.settings.referenceMode,
      angleStep: app.settings.angleStep,
      streaming: app.prototype.stats.streaming,
      randomRotations: app.treeStream.rules.randomRotations,
      nonZeroYaw: app.treeStream.getPlacements().filter((placement) => placement.yaw !== 0).length,
      mountainHeight: app.terrain.heightfield.options.mountainHeight,
      heightRange: Math.max(...heights) - Math.min(...heights),
      stones: app.stoneStream.getStats(),
      treeChunks: app.treeStream.chunks.size,
      pineLeaves: pine?.leafCount || 0,
      spruceLeaves: spruce?.leafCount || 0,
    };
  });
  assert.equal(initial.cacheMode, 'all');
  assert.equal(initial.referenceMode, 'center');
  assert.equal(initial.angleStep, 0);
  assert.equal(initial.streaming, true);
  assert.equal(initial.randomRotations, false);
  assert.equal(initial.nonZeroYaw, 0);
  assert.ok(initial.mountainHeight > 0);
  assert.ok(initial.heightRange > 10);
  assert.ok(initial.treeChunks > 0);
  assert.ok(initial.stones.boulders > 0);
  assert.ok(initial.stones.drawCalls <= 6);
  assert.ok(initial.pineLeaves > initial.spruceLeaves);

  const pan = await page.evaluate(async () => {
    const app = window.__foliage;
    const prototype = app.prototype;
    app.controls.enableDamping = false;
    const raf = () => new Promise(requestAnimationFrame);
    await new Promise((resolve) => setTimeout(resolve, 500));
    let id = prototype.stats.activeTreeId;
    let record = prototype.individualCaches.get(id);
    let center = record.placement.center.clone();
    const direction = app.camera.position.clone().sub(center).normalize();
    app.controls.target.copy(center);
    app.camera.position.copy(center).addScaledVector(direction, 15);
    app.camera.position.y = center.y + 5;
    app.camera.lookAt(center);
    app.controls.update();
    await new Promise((resolve) => setTimeout(resolve, 800));
    id = prototype.stats.activeTreeId;
    prototype.setActiveTree(id);
    record = prototype.individualCaches.get(id);
    center = record.placement.center.clone();
    app.controls.target.copy(center);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const offset = app.camera.position.clone().sub(center);
    const radius = Math.hypot(offset.x, offset.z);
    const baseAngle = Math.atan2(offset.x, offset.z);
    const y = app.camera.position.y;
    let pendingRef = null;
    let targetAtPendingStart = null;
    let maxCaptures = 0;
    let captureFrames = 0;
    let violations = 0;
    let missing = 0;
    let duplicateActive = 0;
    let maxLagDegrees = 0;
    for (let index = 0; index < 30; index++) {
      const angle = baseAngle + index * 0.06;
      app.controls.target.copy(center);
      app.camera.position.set(
        center.x + Math.sin(angle) * radius,
        y,
        center.z + Math.cos(angle) * radius
      );
      app.camera.lookAt(center);
      app.camera.updateMatrixWorld();
      await raf();
      const current = prototype.individualCaches.get(id);
      if (!current) {
        missing++;
        continue;
      }
      maxCaptures = Math.max(maxCaptures, prototype.stats.capturesThisFrame);
      if (prototype.stats.capturesThisFrame > 0) captureFrames++;
      if (current.pending) {
        if (current.pending !== pendingRef) {
          pendingRef = current.pending;
          targetAtPendingStart = current.target;
        } else if (current.target !== targetAtPendingStart) {
          violations++;
        }
      } else {
        pendingRef = null;
        targetAtPendingStart = null;
      }
      const batch = prototype.batches[current.placement.variant];
      duplicateActive = Math.max(
        duplicateActive,
        (batch._items || []).filter((item) => item.id === current.placement.id).length
      );
      const live = app.camera.position.clone().sub(center).normalize();
      maxLagDegrees = Math.max(
        maxLagDegrees, live.angleTo(current.renderDirection) * 180 / Math.PI
      );
    }
    return {
      maxCaptures, captureFrames, violations, missing, duplicateActive, maxLagDegrees,
      active: prototype.stats.activeTreeId,
      expectedActive: id,
    };
  });
  assert.ok(pan.captureFrames > 0, 'wide pans still request necessary captures');
  assert.ok(pan.maxCaptures <= 1);
  assert.equal(pan.violations, 0, 'displayed target cannot change during an incoming fade');
  assert.equal(pan.missing, 0);
  assert.equal(pan.duplicateActive, 0);
  assert.ok(pan.maxLagDegrees <= 45);
  assert.equal(pan.active, pan.expectedActive);

  const flight = await page.evaluate(async () => {
    const app = window.__foliage;
    const raf = () => new Promise(requestAnimationFrame);
    const initialCamera = app.camera.position.clone();
    const initialTarget = app.controls.target.clone();
    const signature = (stream) => JSON.stringify(stream.getPlacements().map((placement) => ({
      id: placement.id,
      x: placement.position.x,
      y: placement.position.y,
      z: placement.position.z,
      variant: placement.variant,
      scale: placement.scale,
      yaw: placement.yaw,
      biome: placement.biome,
    })));
    const initialTrees = signature(app.treeStream);
    const initialStones = signature(app.stoneStream);
    app.camera.position.x += 1000;
    app.camera.position.z += 1000;
    app.controls.target.x += 1000;
    app.controls.target.z += 1000;
    app.camera.position.y = app.terrain.getHeight(
      app.camera.position.x, app.camera.position.z
    ) + 42;
    app.controls.update();
    for (let index = 0; index < 8; index++) await raf();
    const treeIds = app.treeStream.getPlacements().map((placement) => placement.id);
    const stoneIds = app.stoneStream.getPlacements().map((placement) => placement.id);
    const far = {
      distance: app.camera.position.distanceTo(initialCamera),
      trees: treeIds.length,
      stones: stoneIds.length,
      uniqueTrees: new Set(treeIds).size,
      uniqueStones: new Set(stoneIds).size,
      treeChunks: app.treeStream.chunks.size,
      stoneChunks: app.stoneStream.chunks.size,
    };
    app.camera.position.copy(initialCamera);
    app.controls.target.copy(initialTarget);
    app.controls.update();
    for (let index = 0; index < 8; index++) await raf();
    return {
      far,
      treesExact: signature(app.treeStream) === initialTrees,
      stonesExact: signature(app.stoneStream) === initialStones,
    };
  });
  assert.ok(flight.far.distance > 500, 'camera distance must not impose a hard world border');
  assert.ok(flight.far.trees > 0 && flight.far.stones > 0);
  assert.equal(flight.far.uniqueTrees, flight.far.trees);
  assert.equal(flight.far.uniqueStones, flight.far.stones);
  assert.ok(flight.far.treeChunks > 0 && flight.far.stoneChunks > 0);
  assert.equal(flight.treesExact, true, 'tree chunks reload deterministically');
  assert.equal(flight.stonesExact, true, 'stone chunks reload deterministically');
  assert.deepEqual(errors, []);

  console.log(JSON.stringify({ initial, pan, flight, errors }, null, 2));
} finally {
  await browser.close();
}
