import puppeteer from 'puppeteer-core';
import { writeFileSync, mkdirSync } from 'node:fs';

mkdirSync('dist-stable', { recursive: true });

const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const url = process.env.FOLIAGE_URL
  || 'http://localhost:4184/?capture=64&views=4&pitch=45&depth=3&leaves=8&trees=0&groves=0&variants=1';
const options = {
  exactView: !!process.env.EXACT_VIEW,
  distanceMultiplier: Number(process.env.DISTANCE_MULTIPLIER || 1),
  treeOnly: !!process.env.TREE_ONLY,
  debugRawSample: !!process.env.DEBUG_RAW_SAMPLE,
  extractLayers: !!process.env.EXTRACT_LAYERS,
};

const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  protocolTimeout: Number(process.env.PROTOCOL_TIMEOUT || 600000),
  args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
});
const page = await browser.newPage();
await page.setViewport({ width: 900, height: 700, deviceScaleFactor: 1 });

async function waitForReady() {
  const started = Date.now();
  let lastLog = 0;
  while (Date.now() - started < Number(process.env.READY_TIMEOUT || 180000)) {
    const state = await page.evaluate(() => ({
      ready: window.__foliage?.ready === true,
      capturing: window.__foliage?.forest.capturing,
      completed: window.__foliage?.forest.captureStats.completedViews,
      total: window.__foliage?.forest.captureStats.totalViews,
      status: document.getElementById('capture-status')?.textContent,
    }));
    if (state.ready) return state;
    if (Date.now() - lastLog > 15000) {
      console.log('WAIT', JSON.stringify(state));
      lastLog = Date.now();
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error('Timed out waiting for Foliage captures.');
}
const errors = [];
page.on('console', (message) => {
  if (message.type() === 'error' || message.type() === 'warning') {
    console.log(`[browser ${message.type()}] ${message.text()}`);
  }
  if (message.type() === 'error') errors.push(message.text());
});
page.on('pageerror', (error) => {
  console.error('[pageerror]', error);
  errors.push(error.message);
});

try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await waitForReady();
  const stats = await page.evaluate(() => ({
    stats: window.__foliage.stats(),
    mode: window.__foliage.forestSettings.lightingMode,
    captureStats: { ...window.__foliage.forest.captureStats },
    captures: [...window.__foliage.forest.treeCaptures, ...window.__foliage.forest.groveCaptures]
      .filter(Boolean)
      .map((capture) => ({
        mode: capture.lightingMode,
        views: capture.views,
        tile: capture.tile,
        hasNormal: !!capture.normalTexture,
        compression: capture.compression,
        hasPixels: !!capture.pixelData,
        hasPackage: !!capture.package,
      })),
  }));
  console.log(JSON.stringify(stats, null, 2));
  const prefix = process.env.OUTPUT_PREFIX || `${stats.mode}-${stats.captures[0]?.tile || 'capture'}`;

  if (options.extractLayers) {
    const layers = await page.evaluate(() => {
      const capture = window.__foliage.forest.treeCaptures.find(Boolean);
      const pixels = capture?.pixelData?.albedo || capture?.albedoTexture?.image?.data;
      if (!pixels) return [];
      const size = capture.tile;
      const zeroPitchRing = Math.round((Math.PI / 2) / (capture.pitchStep * Math.PI / 180));
      const exactLayer = 1 + (zeroPitchRing - 1) * capture.yawViews;
      return [exactLayer, exactLayer + 1, 1]
        .filter((layer) => layer >= 0 && layer < capture.views)
        .map((layer) => {
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = size;
          const context = canvas.getContext('2d');
          const image = context.createImageData(size, size);
          for (let y = 0; y < size; y++) {
            const source = (layer * size * size + (size - 1 - y) * size) * 4;
            image.data.set(pixels.subarray(source, source + size * 4), y * size * 4);
          }
          context.putImageData(image, 0, 0);
          return { layer, image: canvas.toDataURL('image/png') };
        });
    });
    for (const layer of layers) {
      writeFileSync(
        `dist-stable/${prefix}-layer-${layer.layer}.png`,
        Buffer.from(layer.image.split(',')[1], 'base64')
      );
    }
  }

  await page.waitForFunction(() => {
    const captures = [...window.__foliage.forest.treeCaptures, ...window.__foliage.forest.groveCaptures].filter(Boolean);
    return captures.length > 0 && captures.every((capture) => !capture.pixelData && !capture.packagePromise);
  }, { timeout: 60000 });

  const storage = await page.evaluate(async () => {
    const app = window.__foliage;
    const { readCapturePixels, readForestPackage } = app.captureStore;
    const { THREE } = app;
    const width = 3, height = 2, depth = 2;
    const expected = new Uint8Array(width * height * depth * 4);
    for (let i = 0; i < expected.length; i++) expected[i] = (i * 37 + 11) % 256;
    const texture = new THREE.DataArrayTexture(expected, width, height, depth);
    texture.format = THREE.RGBAFormat;
    texture.type = THREE.UnsignedByteType;
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.generateMipmaps = false;
    texture.minFilter = 1006;
    texture.needsUpdate = true;
    app.renderer.initTexture(texture);
    texture.image.data = null;
    const actual = readCapturePixels({
      albedoTexture: texture, texture, normalTexture: null, pixelData: null,
    }, app.renderer).albedo;
    const readbackExact = actual.length === expected.length && actual.every((value, index) => value === expected[index]);
    texture.dispose();

    const before = app.forest.getCaptureMemory();
    const exported = await app.exportForest({ download: false });
    const parsed = await readForestPackage(exported.slice().buffer);
    const after = app.forest.getCaptureMemory();
    await app.importForest(exported.slice().buffer);
    const imported = [...app.forest.treeCaptures, ...app.forest.groveCaptures].filter(Boolean);
    const reexported = await app.exportForest({ download: false });
    const reparsed = await readForestPackage(reexported.slice().buffer);
    const bytesExact = (a, b) => !!a && !!b && a.length === b.length
      && a.every((value, byte) => value === b[byte]);
    const levelsExact = (a, b) => !!a && !!b && a.length === b.length
      && a.every((level, index) => bytesExact(level, b[index]));
    const roundTripExact = parsed.captures.length === reparsed.captures.length
      && parsed.captures.every((capture, index) => {
        const other = reparsed.captures[index];
        const albedoExact = capture.albedoLevels
          ? levelsExact(capture.albedoLevels, other.albedoLevels)
          : bytesExact(capture.albedo, other.albedo);
        const normalExact = !capture.normal && !capture.normalLevels
          || (capture.normalLevels
            ? levelsExact(capture.normalLevels, other.normalLevels)
            : bytesExact(capture.normal, other.normal));
        return albedoExact && normalExact;
      });
    const finalMemory = app.forest.getCaptureMemory();
    return {
      readbackExact,
      roundTripExact,
      exportBytes: exported.length,
      reexportBytes: reexported.length,
      zipSignature: String.fromCharCode(...exported.slice(0, 4)),
      importedCaptures: imported.length,
      importedModes: imported.map((capture) => capture.lightingMode),
      compressionModes: imported.map((capture) => capture.compression),
      gpuBefore: before.gpuBytes,
      gpuAfter: after.gpuBytes,
      cpuBefore: before.cpuBytes,
      cpuAfter: after.cpuBytes,
      cpuAfterImport: finalMemory.cpuBytes,
      retainedAfterExport: imported.some((capture) => capture.package || capture.pixelData || capture.packagePromise),
    };
  });
  console.log('STORAGE', JSON.stringify(storage, null, 2));
  if (!storage.readbackExact || !storage.roundTripExact || storage.zipSignature !== 'PK\u0003\u0004' || storage.retainedAfterExport) {
    throw new Error(`Lazy storage validation failed: ${JSON.stringify(storage)}`);
  }

  if (options.exactView) {
    await page.evaluate((settings) => {
      const app = window.__foliage;
      const capture = app.forest.treeCaptures.find(Boolean);
      const center = capture.center;
      const direction = app.camera.position.clone().set(0, 0, 1);
      const distance = app.camera.position.distanceTo(center) * settings.distanceMultiplier;
      app.controls.target.copy(center);
      app.camera.position.copy(center).addScaledVector(direction, distance);
      app.controls.update();
      app.camera.lookAt(center);
      app.camera.updateMatrixWorld();
      app.forest.update(true);
    }, options);
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  }

  if (options.debugRawSample) {
    await page.evaluate(() => {
      for (const batch of [...window.__foliage.forest.treeBatches, ...window.__foliage.forest.groveBatches]) {
        batch.material.fragmentShader = batch.material.fragmentShader
          .replace('#include <colorspace_fragment>', '')
          .replace('#include <fog_fragment>', '');
        batch.material.needsUpdate = true;
      }
    });
  }

  const comparison = await page.evaluate((settings) => {
    const app = window.__foliage;
    const { forest, renderer, scene, camera } = app;
    const gl = renderer.getContext();
    const width = gl.drawingBufferWidth;
    const height = gl.drawingBufferHeight;
    const ground = scene.children.find((object) => object.geometry?.type === 'CircleGeometry');
    let background = null;
    if (settings.treeOnly) {
      if (ground) ground.visible = false;
      forest.setBenchmarkMode('raw');
      app.heroAsset.group.visible = false;
      renderer.render(scene, camera);
      background = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, background);
    }
    const readMode = (mode) => {
      forest.setBenchmarkMode(mode);
      renderer.render(scene, camera);
      const pixels = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return { pixels, image: renderer.domElement.toDataURL('image/png') };
    };
    const raw = readMode('raw');
    const baked = readMode('impostor');
    let squaredError = 0;
    let rawLuminance = 0;
    let bakedLuminance = 0;
    let different = 0;
    let maskedSquaredError = 0;
    let maskedRawLuminance = 0;
    let maskedBakedLuminance = 0;
    let maskedCount = 0;
    const count = width * height;
    for (let i = 0; i < raw.pixels.length; i += 4) {
      const r = raw.pixels[i] - baked.pixels[i];
      const g = raw.pixels[i + 1] - baked.pixels[i + 1];
      const b = raw.pixels[i + 2] - baked.pixels[i + 2];
      const rawY = raw.pixels[i] * 0.2126 + raw.pixels[i + 1] * 0.7152 + raw.pixels[i + 2] * 0.0722;
      const bakedY = baked.pixels[i] * 0.2126 + baked.pixels[i + 1] * 0.7152 + baked.pixels[i + 2] * 0.0722;
      squaredError += r * r + g * g + b * b;
      rawLuminance += rawY;
      bakedLuminance += bakedY;
      if (Math.abs(r) + Math.abs(g) + Math.abs(b) > 30) different++;
      if (background) {
        const rawDelta = Math.abs(raw.pixels[i] - background[i])
          + Math.abs(raw.pixels[i + 1] - background[i + 1])
          + Math.abs(raw.pixels[i + 2] - background[i + 2]);
        const bakedDelta = Math.abs(baked.pixels[i] - background[i])
          + Math.abs(baked.pixels[i + 1] - background[i + 1])
          + Math.abs(baked.pixels[i + 2] - background[i + 2]);
        if (rawDelta > 18 || bakedDelta > 18) {
          maskedSquaredError += r * r + g * g + b * b;
          maskedRawLuminance += rawY;
          maskedBakedLuminance += bakedY;
          maskedCount++;
        }
      }
    }
    forest.setBenchmarkMode('auto');
    if (ground) ground.visible = true;
    return {
      width,
      height,
      rmse: Math.sqrt(squaredError / (count * 3)),
      rawMeanLuminance: rawLuminance / count,
      bakedMeanLuminance: bakedLuminance / count,
      differentFraction: different / count,
      treeOnly: !!background,
      maskedRmse: maskedCount ? Math.sqrt(maskedSquaredError / (maskedCount * 3)) : null,
      maskedRawLuminance: maskedCount ? maskedRawLuminance / maskedCount : null,
      maskedBakedLuminance: maskedCount ? maskedBakedLuminance / maskedCount : null,
      maskedPixels: maskedCount,
      rawImage: raw.image,
      bakedImage: baked.image,
      captureMemory: forest.getCaptureMemory(),
    };
  }, options);

  let rebuild = null;
  if (process.env.TEST_REBUILD) {
    rebuild = await page.evaluate(async () => {
      const app = window.__foliage;
      await app.forest.rebuild(app.params, app.heroAsset);
      const captures = [...app.forest.treeCaptures, ...app.forest.groveCaptures].filter(Boolean);
      return {
        ready: app.forest.ready,
        capturing: app.forest.capturing,
        captures: captures.length,
        compression: captures.map((capture) => capture.compression),
        memory: app.getMemorySnapshot(true),
      };
    });
    console.log('REBUILD', JSON.stringify(rebuild, null, 2));
    if (!rebuild.ready || rebuild.capturing || !rebuild.captures) {
      throw new Error('Rebuild after worker disposal failed.');
    }
  }
  writeFileSync(`dist-stable/${prefix}-raw.png`, Buffer.from(comparison.rawImage.split(',')[1], 'base64'));
  writeFileSync(`dist-stable/${prefix}-impostor.png`, Buffer.from(comparison.bakedImage.split(',')[1], 'base64'));
  delete comparison.rawImage;
  delete comparison.bakedImage;
  console.log('COMPARISON', JSON.stringify(comparison, null, 2));
  writeFileSync(`dist-stable/${prefix}-comparison.json`, JSON.stringify({ stats, storage, comparison, rebuild }, null, 2));
  if (errors.length) throw new Error(`Browser reported ${errors.length} error(s).`);
} finally {
  await browser.close();
}
