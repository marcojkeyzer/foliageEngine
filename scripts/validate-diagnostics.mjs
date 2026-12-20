import puppeteer from 'puppeteer-core';
import { mkdirSync, writeFileSync } from 'node:fs';

mkdirSync('benchmarks/screenshots', { recursive: true });
mkdirSync('benchmarks', { recursive: true });
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const url = process.env.FOLIAGE_URL
  || 'http://localhost:4184/?depth=3&leaves=8&trees=1&groves=0&variants=1&capture=64&views=4&pitch=45&compression=off';
const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  protocolTimeout: 240000,
  args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1000, height: 760, deviceScaleFactor: 1 });
const consoleMessages = [];
page.on('console', (message) => {
  if (message.type() === 'error' || message.type() === 'warning') {
    consoleMessages.push({ type: message.type(), text: message.text() });
  }
});
page.on('pageerror', (error) => consoleMessages.push({ type: 'pageerror', text: error.message }));

async function waitReady() {
  await page.waitForFunction(() => window.__foliage?.ready === true
    && window.__foliage.forest.capturing === false, { timeout: 180000 });
}

try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await waitReady();

  // Exercise a real pre-allocation rejection through the public rebuild path.
  const budgetFailure = await page.evaluate(async () => {
    const app = window.__foliage;
    const center = app.heroAsset.box.getCenter(new app.THREE.Vector3());
    app.controls.target.copy(center);
    app.controls.maxDistance = 1000;
    app.camera.position.copy(center).add(new app.THREE.Vector3(240, 140, 240));
    app.camera.lookAt(center);
    app.camera.updateMatrixWorld();
    app.forest.update(true);
    Object.assign(app.forestSettings, {
      captureSize: 768,
      captureViews: 64,
      capturePitchStep: 5,
      memoryBudgetMiB: 128,
      totalMemoryBudgetMiB: 2048,
      textureCompression: 'off',
    });
    await app.rebuild();
    return {
      ready: app.ready,
      capturing: app.forest.capturing,
      error: app.forest.captureStats.lastError,
      status: document.getElementById('capture-status').textContent,
      panelVisible: !document.getElementById('capture-diagnostics').hidden,
      details: document.getElementById('capture-error-details').textContent,
      retryVisible: !!document.getElementById('capture-retry').offsetParent,
      fallbackGeometry: {
        enabled: app.forest.fullGeometryFallback,
        heroVisible: app.heroAsset.group.visible,
        rawGroupVisible: app.forest.rawGroup?.visible,
        rawClones: app.forest.rawClones.length,
        allClonesVisible: app.forest.rawClones.every((clone) => clone.visible),
        expectedLeaves: app.heroAsset.leafCount + app.forest.placements.reduce(
          (sum, placement) => sum + app.forest.variants[placement.variant].leafCount, 0
        ),
        reportedLeaves: app.forest.stats.fullLeafInstances,
      },
    };
  });
  await page.screenshot({ path: 'benchmarks/screenshots/capture-diagnostics-budget.png' });

  // Inject a view-level failure at the Forest diagnostic boundary to verify
  // that no UI formatting drops the asset/view/stage/cause fields.
  const viewFailure = await page.evaluate(() => {
    const app = window.__foliage;
    app.forest.activeCaptureContext = {
      asset: 'tree[0] (diagnostic fixture)', view: 7, stage: 'readback-color',
    };
    app.forest._reportCaptureError(new Error('Injected readback failure: INVALID_OPERATION'));
    return {
      error: app.forest.captureStats.lastError,
      details: document.getElementById('capture-error-details').textContent,
    };
  });

  const fallback = await page.evaluate(() => {
    const app = window.__foliage;
    app.forest.activeCaptureContext = {
      asset: 'tree[0] (diagnostic fixture)', view: 7, stage: 'compression',
    };
    app.forest._reportFallback({
      stage: 'compression',
      error: new Error('Injected codec failure'),
      fallback: 'RGBA8 uncompressed color/coverage array',
    });
    return {
      reports: [...app.forest.captureStats.fallbacks],
      details: document.getElementById('capture-fallbacks').textContent,
    };
  });
  await page.screenshot({ path: 'benchmarks/screenshots/capture-diagnostics-view-fallback.png' });

  // Restore a valid preset and use the actual panel Retry button.
  await page.evaluate(() => {
    const app = window.__foliage;
    Object.assign(app.forestSettings, {
      captureSize: 64,
      captureViews: 4,
      capturePitchStep: 45,
      memoryBudgetMiB: 256,
      totalMemoryBudgetMiB: 1024,
      textureCompression: 'off',
    });
    document.getElementById('capture-retry').click();
  });
  await waitReady();
  await page.waitForFunction(() => document.getElementById('capture-diagnostics').hidden, { timeout: 30000 });
  const retry = await page.evaluate(() => {
    const app = window.__foliage;
    const validation = app.validateMemoryControls();
    const memory = app.getMemorySnapshot(true);
    return {
      ready: app.ready,
      capturing: app.forest.capturing,
      captures: app.forest.getCaptureMemory().assets,
      panelHidden: document.getElementById('capture-diagnostics').hidden,
      fallbackCleared: !app.forest.fullGeometryFallback,
      autoCards: app.forest.stats.treeCards + app.forest.stats.groveCards,
      configuredCaptureLimit: app.forestSettings.memoryBudgetMiB,
      configuredTotalLimit: app.forestSettings.totalMemoryBudgetMiB,
      reportedCaptureLimit: memory.captureLimitMiB,
      reportedTotalLimit: memory.limitMiB,
      validationAccepted: validation.accepted,
      rejectionReason: memory.rejectionReason,
    };
  });
  await page.screenshot({ path: 'benchmarks/screenshots/capture-retry-success.png' });

  // Force a real compression initialization timeout. The bake must finish with
  // usable RGBA8 data and a visible fallback rather than failing the asset.
  const actualFallback = await page.evaluate(async () => {
    const app = window.__foliage;
    app.forestSettings.textureCompression = 'auto';
    app.forestSettings.memoryBudgetMiB = 512;
    app.forestSettings.captureStageTimeoutMs = 100;
    await app.rebuild();
    const captures = [...app.forest.treeCaptures, ...app.forest.groveCaptures].filter(Boolean);
    return {
      ready: app.ready,
      capturing: app.forest.capturing,
      lastError: app.forest.captureStats.lastError,
      fallbacks: [...app.forest.captureStats.fallbacks],
      compression: captures.map((capture) => capture.compression),
      fallbackCleared: !app.forest.fullGeometryFallback,
      panelVisible: !document.getElementById('capture-diagnostics').hidden,
      details: document.getElementById('capture-fallbacks').textContent,
    };
  });
  await page.screenshot({ path: 'benchmarks/screenshots/capture-actual-codec-fallback.png' });

  await page.evaluate(() => {
    const app = window.__foliage;
    app.forestSettings.textureCompression = 'off';
    app.forestSettings.captureStageTimeoutMs = 120000;
    document.getElementById('capture-retry').click();
  });
  await waitReady();
  await page.waitForFunction(() => document.getElementById('capture-diagnostics').hidden, { timeout: 30000 });
  const retryAfterFallback = await page.evaluate(() => ({
    ready: window.__foliage.ready,
    capturing: window.__foliage.forest.capturing,
    captures: window.__foliage.forest.getCaptureMemory().assets,
    panelHidden: document.getElementById('capture-diagnostics').hidden,
    fallbackCleared: !window.__foliage.forest.fullGeometryFallback,
  }));

  const result = {
    timestamp: new Date().toISOString(), url, budgetFailure, viewFailure, fallback, retry,
    actualFallback, retryAfterFallback, consoleMessages,
  };
  result.checks = {
    actionableBudgetError: budgetFailure.error?.asset === 'forest'
      && budgetFailure.error?.stage === 'budget'
      && budgetFailure.error?.view === null
      && budgetFailure.error?.underlyingError.includes('Capture budget rejected')
      && budgetFailure.details.includes('Asset: forest')
      && budgetFailure.details.includes('Stage: budget'),
    failureStopsProgress: budgetFailure.ready && !budgetFailure.capturing
      && budgetFailure.panelVisible && budgetFailure.retryVisible
      && !budgetFailure.status.includes('capturing reusable'),
    fullGeometryFallbackIsVisible: budgetFailure.fallbackGeometry.enabled
      && budgetFailure.fallbackGeometry.heroVisible
      && budgetFailure.fallbackGeometry.rawGroupVisible
      && budgetFailure.fallbackGeometry.rawClones > 0
      && budgetFailure.fallbackGeometry.allClonesVisible
      && budgetFailure.fallbackGeometry.reportedLeaves === budgetFailure.fallbackGeometry.expectedLeaves,
    viewErrorHasAllFields: viewFailure.error?.asset.includes('tree[0]')
      && viewFailure.error?.view === 7
      && viewFailure.error?.stage === 'readback-color'
      && viewFailure.error?.underlyingError.includes('INVALID_OPERATION')
      && viewFailure.details.includes('View: 7')
      && viewFailure.details.includes('Injected readback failure'),
    fallbackIsVisible: fallback.reports.length === 1
      && fallback.details.includes('Injected codec failure')
      && fallback.details.includes('RGBA8 uncompressed'),
    retryRecovers: retry.ready && !retry.capturing && retry.captures > 0 && retry.panelHidden
      && retry.fallbackCleared && retry.autoCards > 0,
    memoryControlsAreLive: retry.configuredCaptureLimit === 256
      && retry.configuredTotalLimit === 1024
      && retry.reportedCaptureLimit === 256
      && retry.reportedTotalLimit === 1024
      && retry.validationAccepted,
    actualCodecTimeoutUsesVisibleRgbaFallback: actualFallback.ready
      && !actualFallback.capturing && actualFallback.lastError === null
      && actualFallback.fallbacks.length > 0
      && actualFallback.compression.every((format) => format === 'rgba8')
      && actualFallback.fallbackCleared && actualFallback.panelVisible
      && actualFallback.details.includes('RGBA8'),
    retryAfterCodecFallbackRecovers: retryAfterFallback.ready
      && !retryAfterFallback.capturing && retryAfterFallback.captures > 0
      && retryAfterFallback.panelHidden && retryAfterFallback.fallbackCleared,
  };
  writeFileSync('benchmarks/diagnostics-validation.json', JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ checks: result.checks, budgetFailure, retry }, null, 2));
  if (Object.values(result.checks).some((passed) => !passed)) {
    throw new Error(`Diagnostic validation failed: ${JSON.stringify(result.checks)}`);
  }
} finally {
  await browser.close();
}
