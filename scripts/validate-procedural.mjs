import puppeteer from 'puppeteer-core';
import { mkdirSync, writeFileSync } from 'node:fs';

const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const url = process.env.FOLIAGE_URL
  || 'http://localhost:4184/?world=procedural&player=1&playerMode=third&variants=10&capture=64&views=4&pitch=45&compression=off&captureSelfShadows=0&spawnDensity=0.08&terrainChunks=2&horizonRadius=192&shadowSize=512';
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
  await new Promise((resolve) => setTimeout(resolve, 1200));
  const initial = await page.evaluate(() => {
    const app = window.__foliage;
    app.forestSettings.totalMemoryBudgetMiB = 8192;
    const budget = app.validateMemoryControls();
    return {
      captureError: app.forest.captureStats.lastError,
      proceduralWorld: app.proceduralWorld,
      terrainChunks: app.terrain?.chunks.size || 0,
      treeChunks: app.spawnStream?.chunks.size || 0,
      placements: app.spawnStream?.getPlacements().length || 0,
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
    },
    moved,
    errors,
  };
  result.pass = !initial.captureError && errors.length === 0
    && initial.proceduralWorld && initial.terrainChunks > 0 && initial.treeChunks > 0
    && initial.placements > 0 && initial.variants.length === 10
    && initial.biomes.length === 5
    && initial.characterVisible && initial.budgetAccepted && initial.budgetLimitMiB === 8192
    && moved.player.mode === 'first' && moved.distance > 0.001
    && auto.culledTrees > 0 && auto.treeCards < forced.treeCards;
  writeFileSync('benchmarks/procedural-validation.json', JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  if (!result.pass) throw new Error('Procedural validation failed.');
} finally {
  await browser.close();
}
