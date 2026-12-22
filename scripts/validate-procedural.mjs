import puppeteer from 'puppeteer-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import { BIOME_IDS } from '../src/terrain/biomes.js';

const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const url = process.env.FOLIAGE_URL
  || 'http://localhost:4184/?world=procedural&impostorOnly=1&player=1&playerMode=third&variants=14&capture=64&views=4&pitch=45&compression=off&captureSelfShadows=0&spawnDensity=0.08&terrainChunks=2&horizonRadius=192&shadowSize=512&resolutionScale=0.75&anisotropy=2';
const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  protocolTimeout: 240000,
  args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1100, height: 700 });
const errors = [];
page.on('pageerror', (error) => errors.push(`page: ${error.message}`));
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(`console: ${message.text()}`);
});

async function measureResolution(scale) {
  return page.evaluate(async (resolutionScale) => {
    const app = window.__foliage;
    app.forestSettings.resolutionScale = resolutionScale;
    app.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2) * resolutionScale);
    app.forest.setBenchmarkMode('auto');
    app.forest.update(true);
    app.performanceMonitor.reset();
    await new Promise((resolve) => setTimeout(resolve, 600));
    app.performanceMonitor.reset();
    await new Promise((resolve) => setTimeout(resolve, 3000));
    return {
      ...app.performanceMonitor.sessionStats(),
      resolutionScale,
      pixelRatio: app.renderer.getPixelRatio(),
      treeCards: app.forest.stats.treeCards,
      representedTrees: app.forest.stats.representedTrees,
      culledTrees: app.forest.stats.culledTrees,
    };
  }, scale);
}

async function measure(mode) {
  return page.evaluate(async (benchmarkMode) => {
    const app = window.__foliage;
    app.forest.setBenchmarkMode(benchmarkMode);
    app.performanceMonitor.reset();
    await new Promise((resolve) => setTimeout(resolve, 600));
    app.performanceMonitor.reset();
    await new Promise((resolve) => setTimeout(resolve, 3000));
    return {
      ...app.performanceMonitor.sessionStats(),
      treeCards: app.forest.stats.treeCards,
      representedTrees: app.forest.stats.representedTrees,
      culledTrees: app.forest.stats.culledTrees,
    };
  }, mode);
}

try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__foliage?.ready === true, { timeout: 180000 });
  await new Promise((resolve) => setTimeout(resolve, 2500));
  const initial = await page.evaluate(() => {
    const app = window.__foliage;
    app.forestSettings.totalMemoryBudgetMiB = 8192;
    const budget = app.validateMemoryControls();
    const previousMode = app.forest.benchmarkMode;
    app.forest.setBenchmarkMode('raw');
    const rawRejected = app.forest.benchmarkMode !== 'raw' && !app.forest.rawGroup;
    app.forest.setBenchmarkMode(previousMode);
    let characterRenderableMeshes = 0;
    app.playerController.character.traverse((child) => { if (child.isMesh) characterRenderableMeshes++; });
    return {
      captureError: app.forest.captureStats.lastError,
      captureOnly: app.forestSettings.impostorOnly,
      heroInScene: app.heroAsset.group.parent !== null,
      fullPoolClones: app.forest.fullPools.reduce((sum, pool) => sum + pool.length, 0),
      rawRejected,
      runtimeFullTrees: app.forest.stats.fullTrees,
      runtimeFullLeafInstances: app.forest.stats.fullLeafInstances,
      characterRenderableMeshes,
      captureAnisotropy: app.forest.treeCaptures[0]?.albedoTexture?.anisotropy || 0,
      resolutionScale: app.forestSettings.resolutionScale,
      proceduralWorld: app.proceduralWorld,
      terrainChunks: app.terrain?.chunks.size || 0,
      treeChunks: app.spawnStream?.chunks.size || 0,
      placements: app.spawnStream?.getPlacements().length || 0,
      randomRotations: app.spawnStream?.rules.randomRotations,
      nonZeroYaw: app.spawnStream?.getPlacements().filter((placement) => placement.yaw !== 0).length || 0,
      mountainHeight: app.terrain?.heightfield.options.mountainHeight || 0,
      stones: app.stoneStream?.getStats() || null,
      pineLeaves: app.forest.variants.find((variant) => variant.params.variationId === 'boreal-pine')?.leafCount || 0,
      spruceLeaves: app.forest.variants.find((variant) => variant.params.variationId === 'boreal-spruce')?.leafCount || 0,
      variants: app.forest.variants.map((variant) => variant.params.variationId),
      biomes: [...new Set(app.spawnStream?.getPlacements().map((placement) => placement.biome) || [])],
      player: app.playerController.getState(),
      characterVisible: app.playerController.character.visible,
      budgetAccepted: budget.accepted,
      budgetLimitMiB: budget.totalLimitMiB,
      position: app.playerController.position.toArray(),
    };
  });
  mkdirSync('benchmarks/screenshots', { recursive: true });
  await page.screenshot({ path: 'benchmarks/screenshots/procedural-third-person.png' });

  // Same camera and captures: forced mode submits every instance; Auto uses
  // the union of camera and shadow frusta before uploading instance matrices.
  // ABBA ordering reduces warm-up/thermal bias in software-renderer samples.
  const runs = { auto: [], impostor: [] };
  for (const mode of ['auto', 'impostor', 'impostor', 'auto']) {
    runs[mode].push(await measure(mode));
  }
  const median = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  };
  const summarize = (samples) => Object.fromEntries(
    ['fps', 'frameMs', 'drawCalls', 'triangles', 'treeCards', 'representedTrees', 'culledTrees']
      .map((key) => [key, median(samples.map((sample) => sample[key]))])
  );
  const forced = summarize(runs.impostor);
  const auto = summarize(runs.auto);

  const resolutionRuns = { full: [], scaled: [] };
  for (const scale of [1, 0.75, 0.75, 1]) {
    resolutionRuns[scale === 1 ? 'full' : 'scaled'].push(await measureResolution(scale));
  }
  const fullResolution = summarize(resolutionRuns.full);
  const scaledResolution = summarize(resolutionRuns.scaled);
  await page.evaluate((scale) => {
    const app = window.__foliage;
    app.forestSettings.resolutionScale = scale;
    app.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2) * scale);
    app.forest.update(true);
  }, initial.resolutionScale);

  await page.keyboard.press('KeyV');
  await page.keyboard.down('KeyW');
  await new Promise((resolve) => setTimeout(resolve, 650));
  await page.keyboard.up('KeyW');
  await new Promise((resolve) => setTimeout(resolve, 350));
  const moved = await page.evaluate((start) => {
    const app = window.__foliage;
    const position = app.playerController.position.toArray();
    return {
      player: app.playerController.getState(),
      distance: Math.hypot(...position.map((value, index) => value - start[index])),
      stats: app.stats(),
    };
  }, initial.position);

  const result = {
    timestamp: new Date().toISOString(),
    url,
    renderer: 'Chrome/ANGLE SwiftShader (relative comparison, not a hardware GPU promise)',
    initial,
    performance: {
      protocol: 'ABBA: auto / forced / forced / auto; 3 s measured after 0.6 s warm-up per run; medians reported',
      runs,
      forcedAllInstances: forced,
      autoCameraAndShadowCulled: auto,
      fpsRatio: forced.fps > 0 ? auto.fps / forced.fps : 0,
      frameTimeReduction: forced.frameMs > 0 ? 1 - auto.frameMs / forced.frameMs : 0,
      resolutionABBA: {
        protocol: 'ABBA: 1.0 / 0.75 / 0.75 / 1.0; medians reported',
        runs: resolutionRuns,
        fullResolution,
        scaledResolution,
        fpsRatio: fullResolution.fps > 0 ? scaledResolution.fps / fullResolution.fps : 0,
        frameTimeReduction: fullResolution.frameMs > 0
          ? 1 - scaledResolution.frameMs / fullResolution.frameMs : 0,
      },
    },
    moved,
    errors,
  };
  result.pass = !initial.captureError && errors.length === 0
    && initial.proceduralWorld && initial.terrainChunks > 0 && initial.treeChunks > 0
    && initial.placements > 0 && initial.variants.length === 14
    && initial.randomRotations === false && initial.nonZeroYaw === 0
    && initial.mountainHeight > 0 && initial.stones?.boulders > 0
    && initial.pineLeaves > initial.spruceLeaves
    // A small validation horizon need not intersect every climate region;
    // terrain tests cover all seven biomes across the wider world.
    && initial.biomes.length >= 5
    && initial.biomes.every((id) => BIOME_IDS.includes(id))
    && initial.captureOnly && !initial.heroInScene && initial.fullPoolClones === 0
    && initial.rawRejected && initial.runtimeFullTrees === 0
    && initial.runtimeFullLeafInstances === 0 && initial.characterRenderableMeshes === 1
    && initial.captureAnisotropy === 2 && initial.resolutionScale === 0.75
    && initial.characterVisible && initial.budgetAccepted && initial.budgetLimitMiB === 8192
    && moved.player.mode === 'first' && moved.distance > 0.001
    && auto.culledTrees > 0 && auto.treeCards < forced.treeCards;
  writeFileSync('benchmarks/procedural-validation.json', JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  if (!result.pass) throw new Error('Procedural validation failed.');
} finally {
  await browser.close();
}
