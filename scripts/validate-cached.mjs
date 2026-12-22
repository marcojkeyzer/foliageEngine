import assert from 'node:assert/strict';
import puppeteer from 'puppeteer-core';

const base = process.env.FOLIAGE_BASE || 'http://127.0.0.1:4184';
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  protocolTimeout: 300000,
  args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
});
const page = await browser.newPage();
await page.setViewport({ width: 960, height: 720, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(message.text());
});

async function waitReady(timeout = 120000) {
  await page.waitForFunction(() => window.__foliage?.ready === true, { timeout });
  const error = await page.evaluate(() => window.__foliage?.error);
  if (error) throw new Error(error);
}

async function clickButton(text) {
  const point = await page.evaluate((label) => {
    const button = [...document.querySelectorAll('button')]
      .find((candidate) => candidate.textContent.toLowerCase().includes(label.toLowerCase()));
    if (!button) return null;
    button.scrollIntoView({ block: 'center' });
    const rect = button.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  }, text);
  assert.ok(point, `Button not found: ${text}`);
  await page.mouse.click(point.x, point.y);
}

try {
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__foliage?.sceneType === 'menu');
  const menu = await page.evaluate(() => ({
    visible: !document.getElementById('scene-menu').hidden,
    loadingHidden: document.getElementById('loading').classList.contains('hidden'),
    globalMenuHidden: document.getElementById('global-menu').hidden,
    cards: [...document.querySelectorAll('.scene-card')].map((card) => ({
      title: card.querySelector('h2').textContent,
      href: card.getAttribute('href'),
    })),
  }));
  assert.equal(menu.visible, true);
  assert.equal(menu.loadingHidden, true);
  assert.equal(menu.globalMenuHidden, true);
  assert.equal(menu.cards.length, 3);
  assert.deepEqual(menu.cards.map((card) => card.href), [
    '?world=procedural',
    '?world=legacy&forest=0',
    '?scene=cached',
  ]);

  await page.goto(
    `${base}/?scene=cached&player=0&cacheMode=all&terrainAmplitude=0&terrainChunks=1&depth=3&leaves=8&trees=90&radius=45&capture=64&shadowSize=512&msaa=0&nearScale=1&midScale=1&farScale=1`,
    { waitUntil: 'domcontentloaded', timeout: 60000 }
  );
  await waitReady();
  const initial = await page.evaluate(() => ({
    ...window.__foliage.stats(),
    globalMenuVisible: !document.getElementById('global-menu').hidden,
    canvasFocused: document.activeElement === window.__foliage.renderer.domElement,
  }));
  assert.equal(initial.ready, true);
  assert.equal(initial.variants, 3);
  assert.equal(initial.placements, 90);
  assert.equal(initial.captures, 3);
  assert.equal(initial.targets, initial.captures);
  assert.ok(initial.visibleCards > 0);
  assert.ok(initial.terrainChunks > 0);
  assert.equal(initial.treeGroundError, 0);
  assert.equal(initial.globalMenuVisible, true);
  assert.equal(initial.canvasFocused, true);

  const cached = await page.evaluate(() => {
    const app = window.__foliage;
    const before = app.prototype.stats.captures;
    app.prototype.update();
    return {
      before,
      after: app.prototype.stats.captures,
      cacheHits: app.prototype.stats.cacheHits,
    };
  });
  assert.equal(cached.after, cached.before);
  assert.ok(cached.cacheHits > 0);

  const animated = await page.evaluate(async () => {
    const app = window.__foliage;
    const before = app.windUniforms.uTime.value;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return { before, after: app.windUniforms.uTime.value };
  });
  assert.ok(animated.after > animated.before);

  const centred = await page.evaluate(() => {
    const app = window.__foliage;
    const before = app.prototype.stats.captures;
    app.prototype.setReferenceMode('center');
    app.prototype.update(true);
    return {
      before,
      after: app.prototype.stats.captures,
      mode: app.prototype.stats.referenceMode,
      references: app.prototype.entries.filter((entry) => entry.reference).length,
    };
  });
  assert.equal(centred.mode, 'center');
  assert.ok(centred.after > centred.before);
  assert.ok(centred.references > 0);

  const sticky = await page.evaluate(() => {
    const app = window.__foliage;
    app.prototype.setCacheMode('sticky');
    app.prototype.setActiveVariant(0);
    app.prototype.setAngleStep(0);
    app.prototype.update(true);
    const before = app.prototype.stats.captures;
    const keys = [app.prototype.entries[1].key, app.prototype.entries[2].key];
    const targets = [app.prototype.entries[1].target, app.prototype.entries[2].target];
    app.camera.position.x += 0.25;
    app.camera.lookAt(app.controls.target);
    app.camera.updateMatrixWorld();
    app.prototype.update();
    const movedDelta = app.prototype.stats.captures - before;
    const staticBefore = app.prototype.stats.captures;
    app.prototype.update();
    return {
      movedDelta,
      staticDelta: app.prototype.stats.captures - staticBefore,
      otherKeysUnchanged: keys.every((key, index) => app.prototype.entries[index + 1].key === key),
      otherTargetsUnchanged: targets.every((target, index) => app.prototype.entries[index + 1].target === target),
      stale: app.prototype.stats.staleCaptures,
      activeVariant: app.prototype.stats.activeVariant,
    };
  });
  assert.equal(sticky.movedDelta, 1);
  assert.equal(sticky.staticDelta, 0);
  assert.equal(sticky.otherKeysUnchanged, true);
  assert.equal(sticky.otherTargetsUnchanged, true);
  assert.ok(sticky.stale >= 1);
  assert.equal(sticky.activeVariant, 0);

  const allAtZero = await page.evaluate(() => {
    const app = window.__foliage;
    app.prototype.setCacheMode('all');
    app.prototype.setActiveVariant(-1);
    app.prototype.setAngleStep(0);
    app.prototype.update(true);
    const before = app.prototype.stats.captures;
    app.camera.lookAt(new app.THREE.Vector3(5, 5, 0));
    app.camera.updateMatrixWorld();
    app.prototype.update();
    const movedDelta = app.prototype.stats.captures - before;
    const staticBefore = app.prototype.stats.captures;
    app.prototype.update();
    return {
      movedDelta,
      staticDelta: app.prototype.stats.captures - staticBefore,
      angleStep: app.prototype.settings.angleStep,
    };
  });
  assert.equal(allAtZero.angleStep, 0);
  assert.equal(allAtZero.movedDelta, 3);
  assert.equal(allAtZero.staticDelta, 0);

  const downscaled = await page.evaluate(() => {
    const app = window.__foliage;
    Object.assign(app.prototype.settings, {
      nearDistance: 1,
      farDistance: 2,
      nearScale: 1,
      midScale: 0.5,
      farScale: 0.25,
      lodHysteresis: 0,
    });
    app.prototype.setCaptureSize(64);
    app.prototype.update(true);
    return app.prototype.entries.map((entry) => ({
      width: entry.target.width,
      band: entry.band,
    }));
  });
  assert.ok(downscaled.length > 0);
  assert.ok(downscaled.every((entry) => entry.width === 16 && entry.band === 'far'));

  const large = await page.evaluate(() => {
    const app = window.__foliage;
    Object.assign(app.prototype.settings, { nearScale: 1, midScale: 1, farScale: 1 });
    app.prototype.setCaptureSize(1056);
    app.prototype.update(true);
    return {
      requested: app.prototype.settings.captureSize,
      maximum: app.prototype.maxCaptureSize,
      widths: app.prototype.entries.map((entry) => entry.target.width),
      memory: app.prototype.getCaptureMemory(),
    };
  });
  assert.equal(large.requested, 1056);
  assert.ok(large.maximum >= 1056);
  assert.ok(large.widths.every((width) => width === 1056));
  assert.ok(large.memory.bytes > 0);

  const resized = await page.evaluate(() => {
    const app = window.__foliage;
    app.prototype.setCaptureSize(32);
    app.prototype.update(true);
    return app.stats();
  });
  assert.equal(resized.captureSize, 32);
  assert.ok(resized.captureMemory.bytes > 0);

  const shadowed = await page.evaluate(() => {
    const app = window.__foliage;
    const before = app.prototype.stats.captures;
    app.prototype.setSelfShadows(true);
    app.prototype.update(true);
    return { before, after: app.prototype.stats.captures };
  });
  assert.ok(shadowed.after > shadowed.before);

  await page.goto(
    `${base}/?scene=cached&player=1&playerMode=third&terrainAmplitude=8&terrainChunks=1&depth=3&leaves=8&trees=30&radius=30&capture=32&shadowSize=512&msaa=0`,
    { waitUntil: 'domcontentloaded', timeout: 60000 }
  );
  await waitReady();
  const terrainPlayer = await page.evaluate(() => ({
    ...window.__foliage.stats(),
    canvasFocused: document.activeElement === window.__foliage.renderer.domElement,
  }));
  assert.ok(terrainPlayer.terrainChunks > 0);
  assert.equal(terrainPlayer.player.enabled, true);
  assert.equal(terrainPlayer.characterVisible, true);
  assert.ok(terrainPlayer.treeGroundError < 1e-6);
  assert.equal(terrainPlayer.canvasFocused, true);

  await clickButton('forest overview');
  await page.waitForFunction(() => (
    document.activeElement === window.__foliage.renderer.domElement
  ), { timeout: 3000 });
  const afterGui = await page.evaluate(() => ({
    canvasFocused: document.activeElement === window.__foliage.renderer.domElement,
    playerEnabled: window.__foliage.playerController.enabled,
  }));
  assert.equal(afterGui.canvasFocused, true);
  assert.equal(afterGui.playerEnabled, false);

  const sliderPoint = await page.evaluate(() => {
    const controller = [...document.querySelectorAll('.lil-gui .controller')]
      .find((candidate) => candidate.textContent.toLowerCase().includes('move speed'));
    const range = controller?.querySelector('.slider, input[type="range"]');
    if (!range) return null;
    controller.scrollIntoView({ block: 'center' });
    const rect = range.getBoundingClientRect();
    return { x: rect.x + rect.width * 0.6, y: rect.y + rect.height / 2 };
  });
  assert.ok(sliderPoint, 'Player-speed range not found');
  await page.mouse.click(sliderPoint.x, sliderPoint.y);
  await page.waitForFunction(() => (
    document.activeElement === window.__foliage.renderer.domElement
  ), { timeout: 3000 });
  const afterSlider = await page.evaluate(() => ({
    canvasFocused: document.activeElement === window.__foliage.renderer.domElement,
  }));
  assert.equal(afterSlider.canvasFocused, true);

  await page.keyboard.press('p');
  const afterP = await page.evaluate(() => window.__foliage.playerController.enabled);
  assert.equal(afterP, true);
  const modeBefore = await page.evaluate(() => window.__foliage.playerController.mode);
  await page.keyboard.press('v');
  const modeAfter = await page.evaluate(() => window.__foliage.playerController.mode);
  assert.notEqual(modeAfter, modeBefore);

  const moveBefore = await page.evaluate(() => window.__foliage.playerController.position.toArray());
  await page.keyboard.down('w');
  await page.waitForFunction((before) => {
    const position = window.__foliage.playerController.position;
    return Math.hypot(position.x - before[0], position.y - before[1], position.z - before[2]) > 0.0001;
  }, { timeout: 10000 }, moveBefore);
  await page.keyboard.up('w');
  const moveAfter = await page.evaluate(() => ({
    position: window.__foliage.playerController.position.toArray(),
    belowGround: window.__foliage.terrain.getHeight(
      window.__foliage.playerController.position.x,
      window.__foliage.playerController.position.z
    ) - window.__foliage.playerController.position.y,
  }));
  assert.ok(Math.hypot(...moveAfter.position.map((value, index) => value - moveBefore[index])) > 0.0001);
  assert.ok(moveAfter.belowGround < 0.001);

  await page.waitForFunction(() => window.__foliage.playerController.onGround, { timeout: 10000 });
  await page.keyboard.down('Space');
  await page.waitForFunction(() => (
    window.__foliage.playerController.velocity.y > 0
    || !window.__foliage.playerController.onGround
  ), { timeout: 5000 });
  const jump = await page.evaluate(() => ({
    queued: window.__foliage.playerController.jumpQueued,
    velocityY: window.__foliage.playerController.velocity.y,
    height: window.__foliage.playerController.position.y,
    ground: window.__foliage.playerController.groundHeight(
      window.__foliage.playerController.position.x,
      window.__foliage.playerController.position.z
    ),
  }));
  await page.keyboard.up('Space');
  assert.ok(jump.queued || jump.velocityY > 0 || jump.height > jump.ground + 0.0001);

  await page.keyboard.press('p');
  await page.keyboard.press('c');
  const lookMode = await page.evaluate(() => window.__foliage.lookControls.mode);
  assert.equal(lookMode, 'look');
  await page.keyboard.down('ControlLeft');
  await page.keyboard.down('ShiftLeft');
  await page.keyboard.down('w');
  const flyKeys = await page.evaluate(() => [...window.__foliage.flyControls.keys]);
  await page.keyboard.up('w');
  await page.keyboard.up('ShiftLeft');
  await page.keyboard.up('ControlLeft');
  assert.ok(flyKeys.includes('ControlLeft') && flyKeys.includes('ShiftLeft') && flyKeys.includes('KeyW'));

  await page.click('#global-menu');
  await page.waitForFunction(() => window.__foliage?.sceneType === 'menu');
  const returnedToMenu = await page.evaluate(() => !document.getElementById('scene-menu').hidden);
  assert.equal(returnedToMenu, true);

  await page.goto(
    `${base}/?world=legacy&forest=0&depth=3&leaves=8`,
    { waitUntil: 'domcontentloaded', timeout: 60000 }
  );
  await waitReady(60000);
  const hero = await page.evaluate(() => ({
    procedural: window.__foliage.proceduralWorld,
    forestEnabled: window.__foliage.forestSettings.enabled,
    leaves: window.__foliage.heroAsset?.leafCount || 0,
    heroVisible: window.__foliage.heroAsset?.group.visible,
    globalMenuVisible: !document.getElementById('global-menu').hidden,
  }));
  assert.equal(hero.procedural, false);
  assert.equal(hero.forestEnabled, false);
  assert.ok(hero.leaves > 0);
  assert.equal(hero.heroVisible, true);
  assert.equal(hero.globalMenuVisible, true);

  await page.goto(
    `${base}/?world=procedural&forest=0&impostorOnly=0&player=0&depth=3&leaves=8&terrainChunks=1&horizonRadius=96`,
    { waitUntil: 'domcontentloaded', timeout: 60000 }
  );
  await waitReady(60000);
  const procedural = await page.evaluate(() => ({
    procedural: window.__foliage.proceduralWorld,
    terrainChunks: window.__foliage.terrain?.chunks.size || 0,
    leaves: window.__foliage.heroAsset?.leafCount || 0,
    globalMenuVisible: !document.getElementById('global-menu').hidden,
  }));
  assert.equal(procedural.procedural, true);
  assert.ok(procedural.terrainChunks > 0);
  assert.ok(procedural.leaves > 0);
  assert.equal(procedural.globalMenuVisible, true);

  await page.click('#global-menu');
  await page.waitForFunction(() => window.__foliage?.sceneType === 'menu');
  assert.deepEqual(errors, []);

  console.log(JSON.stringify({
    menu,
    initial,
    cached,
    animated,
    centred,
    sticky,
    allAtZero,
    downscaled,
    large: { ...large, memory: large.memory.miB },
    resized,
    shadowed,
    terrainPlayer,
    afterGui,
    afterSlider,
    afterP,
    modeAfter,
    moveAfter,
    jump,
    lookMode,
    flyKeys,
    returnedToMenu,
    hero,
    procedural,
    errors,
  }, null, 2));
} finally {
  await browser.close();
}
