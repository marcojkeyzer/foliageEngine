import puppeteer from 'puppeteer-core';
import { mkdirSync, writeFileSync } from 'node:fs';

mkdirSync('benchmarks/screenshots', { recursive: true });
mkdirSync('benchmarks', { recursive: true });

const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const url = process.env.FOLIAGE_URL
  || 'http://localhost:4184/?layout=overlap&capture=128&views=12&pitch=30&depth=3&leaves=8&trees=0&groves=0&variants=1&compression=off&fogAmount=0';
const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  protocolTimeout: Number(process.env.PROTOCOL_TIMEOUT || 600000),
  args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
});
const page = await browser.newPage();
await page.setViewport({ width: 720, height: 560, deviceScaleFactor: 1 });
const errors = [];
page.on('console', (message) => {
  if (message.type() === 'error' || message.type() === 'warning') {
    console.log(`[browser ${message.type()}] ${message.text()}`);
  }
  if (message.type() === 'error') errors.push(message.text());
});
page.on('pageerror', (error) => {
  errors.push(error.message);
  console.error('[pageerror]', error);
});

async function waitForReady() {
  await page.waitForFunction(() => window.__foliage?.ready === true, {
    timeout: Number(process.env.READY_TIMEOUT || 300000),
  });
  const diagnostic = await page.evaluate(() => ({
    error: window.__foliage.forest.captureStats.lastError,
    status: document.getElementById('capture-status')?.textContent,
  }));
  if (diagnostic.error) throw new Error(JSON.stringify(diagnostic));
}

try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await waitForReady();
  await page.evaluate(() => {
    const app = window.__foliage;
    app.windUniforms.uWindStrength.value = 0;
    app.controls.enableDamping = false;
    app.controls.autoRotate = false;
    app.frameOverlap();
  });

  const visual = await page.evaluate(async () => {
    const app = window.__foliage;
    const { forest, renderer, scene, camera, controls, THREE } = app;
    const gl = renderer.getContext();
    const width = gl.drawingBufferWidth;
    const height = gl.drawingBufferHeight;
    const baseOffset = camera.position.clone().sub(controls.target);
    const baseSpherical = new THREE.Spherical().setFromVector3(baseOffset);
    const baseTarget = controls.target.clone();
    const yawStep = Math.PI * 2 / forestSettingsSafe().captureViews;
    function forestSettingsSafe() { return app.forestSettings; }

    const capture = () => {
      // Manual A/B camera moves do not pass through the animation loop.
      const sky = scene.children.find((object) => object.geometry?.type === 'SphereGeometry');
      if (sky) {
        sky.position.copy(camera.position);
        sky.updateMatrixWorld();
      }
      renderer.render(scene, camera);
      const pixels = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return { pixels, image: renderer.domElement.toDataURL('image/png') };
    };
    const compare = (raw, card) => {
      let squared = 0;
      let rawLuminance = 0;
      let cardLuminance = 0;
      let different = 0;
      const count = width * height;
      for (let i = 0; i < raw.pixels.length; i += 4) {
        const r = raw.pixels[i] - card.pixels[i];
        const g = raw.pixels[i + 1] - card.pixels[i + 1];
        const b = raw.pixels[i + 2] - card.pixels[i + 2];
        squared += r * r + g * g + b * b;
        rawLuminance += raw.pixels[i] * 0.2126 + raw.pixels[i + 1] * 0.7152 + raw.pixels[i + 2] * 0.0722;
        cardLuminance += card.pixels[i] * 0.2126 + card.pixels[i + 1] * 0.7152 + card.pixels[i + 2] * 0.0722;
        if (Math.abs(r) + Math.abs(g) + Math.abs(b) > 30) different++;
      }
      return {
        rmse: Math.sqrt(squared / (count * 3)),
        rawMeanLuminance: rawLuminance / count,
        cardMeanLuminance: cardLuminance / count,
        differentFraction: different / count,
      };
    };
    const loadImage = (source) => new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = reject;
      image.src = source;
    });
    const makeSheet = async (rows, name) => {
      const labelHeight = 30;
      const sheet = document.createElement('canvas');
      sheet.width = width * 4;
      sheet.height = rows.length * (height + labelHeight);
      const context = sheet.getContext('2d');
      context.fillStyle = '#0d1117';
      context.fillRect(0, 0, sheet.width, sheet.height);
      context.font = '16px monospace';
      context.textBaseline = 'top';
      for (let row = 0; row < rows.length; row++) {
        for (let column = 0; column < 4; column++) {
          const panel = rows[row][column];
          const x = column * width;
          const y = row * (height + labelHeight);
          context.fillStyle = '#e8eef2';
          context.fillText(panel.label, x + 10, y + 7);
          context.drawImage(await loadImage(panel.image), x, y + labelHeight);
        }
      }
      return { name, image: sheet.toDataURL('image/png') };
    };
    const leafMesh = (group) => group.children.find((child) => child.isInstancedMesh);
    const densitySnapshot = () => {
      const groups = [app.heroAsset.group, ...forest.rawClones];
      return groups.map((group, index) => {
        const mesh = leafMesh(group);
        return {
          index,
          expected: group.userData.leafCount,
          actual: mesh?.count,
          fullDensity: group.userData.fullDensity === true,
          alphaTest: mesh?.material.alphaTest,
          alphaHash: mesh?.material.alphaHash,
          alphaToCoverage: mesh?.material.alphaToCoverage,
          transparent: mesh?.material.transparent,
        };
      });
    };

    const result = { comparisons: [], density: [], projected: [], sheets: [], examples: {}, materials: [] };
    const distances = [
      { name: 'near', multiplier: 1 },
      { name: 'middle', multiplier: 8 },
      { name: 'far', multiplier: 12 },
    ];
    const angles = [
      { name: 'before-boundary', fraction: -0.5 },
      { name: 'at-boundary', fraction: 0 },
      { name: 'after-boundary', fraction: 0.5 },
    ];
    const boundaryTheta = (Math.round(baseSpherical.theta / yawStep) + 0.5) * yawStep;
    for (const distance of distances) {
      const rows = [];
      for (const angle of angles) {
        const spherical = baseSpherical.clone();
        spherical.radius = baseSpherical.radius * distance.multiplier;
        spherical.theta = boundaryTheta + angle.fraction * yawStep;
        controls.target.copy(baseTarget);
        camera.position.setFromSpherical(spherical).add(baseTarget);
        camera.lookAt(baseTarget);
        camera.updateMatrixWorld();
        forest.setBenchmarkMode('auto');
        forest.setViewBlend('sharp');
        forest.update(true);
        result.projected.push({
          distance: distance.name,
          angle: angle.name,
          placements: [forest.heroPlacement, ...forest.standalone].map((placement) => ({
            pixels: placement.pixels,
            lod: placement.lod,
            distance: placement.distance,
          })),
          auto: { ...forest.stats },
        });

        forest.setBenchmarkMode('raw');
        const raw = capture();
        if (angle.fraction === 0) result.density.push({ distance: distance.name, leaves: densitySnapshot() });
        const panels = [{ label: `${distance.name} / ${angle.name} / raw 3D`, image: raw.image }];
        const metrics = { distance: distance.name, angle: angle.name, modes: {} };
        for (const blend of ['sharp', 'blended']) {
          forest.setBenchmarkMode('impostor');
          forest.setViewBlend(blend);
          const card = capture();
          metrics.modes[blend] = compare(raw, card);
          panels.push({
            label: `${blend} · RMSE ${metrics.modes[blend].rmse.toFixed(2)}`,
            image: card.image,
          });
          if (angle.fraction === 0) result.examples[`${distance.name}-${blend}`] = card.image;
        }
        forest.setBenchmarkMode('auto');
        forest.setViewBlend('sharp');
        const auto = capture();
        metrics.modes.auto = compare(raw, auto);
        panels.push({ label: `Auto LOD · RMSE ${metrics.modes.auto.rmse.toFixed(2)}`, image: auto.image });
        if (angle.fraction === 0) {
          result.examples[`${distance.name}-raw`] = raw.image;
          result.examples[`${distance.name}-auto`] = auto.image;
        }
        result.comparisons.push(metrics);
        rows.push(panels);
      }
      result.sheets.push(await makeSheet(rows, `distance-${distance.name}-sheet`));
    }
    result.materials = [...forest.treeBatches, ...forest.groveBatches].map((batch, index) => ({
      index,
      transparent: batch.material.transparent,
      depthWrite: batch.material.depthWrite,
      depthTest: batch.material.depthTest,
      alphaToCoverage: batch.material.alphaToCoverage,
      premultipliedAlpha: batch.material.premultipliedAlpha,
      sharpViews: batch.sharpViews,
    }));
    forest.setBenchmarkMode('auto');
    return result;
  });

  for (const sheet of visual.sheets) {
    writeFileSync(`benchmarks/screenshots/${sheet.name}.png`, Buffer.from(sheet.image.split(',')[1], 'base64'));
  }
  for (const [name, image] of Object.entries(visual.examples)) {
    writeFileSync(`benchmarks/screenshots/distance-${name}.png`, Buffer.from(image.split(',')[1], 'base64'));
  }
  delete visual.sheets;
  delete visual.examples;

  const performance = await page.evaluate(async () => {
    const app = window.__foliage;
    const { forest, camera, controls, THREE } = app;
    const baseOffset = camera.position.clone().sub(controls.target);
    // Recompute the original near framing from the overlap fixture.
    app.frameOverlap();
    const nearOffset = camera.position.clone().sub(controls.target);
    const nearSpherical = new THREE.Spherical().setFromVector3(nearOffset);
    const target = controls.target.clone();
    void baseOffset;
    const frames = (count) => new Promise((resolve) => {
      let remaining = count;
      const tick = () => {
        remaining--;
        if (remaining <= 0) resolve();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    const measurements = [];
    for (const [name, multiplier] of [['near', 1], ['middle', 8], ['far', 12]]) {
      const spherical = nearSpherical.clone();
      spherical.radius *= multiplier;
      camera.position.setFromSpherical(spherical).add(target);
      controls.target.copy(target);
      camera.lookAt(target);
      camera.updateMatrixWorld();
      for (const mode of ['raw', 'sharp', 'blended', 'auto']) {
        forest.setBenchmarkMode(mode === 'raw' || mode === 'auto' ? mode : 'impostor');
        forest.setViewBlend(mode === 'blended' ? 'blended' : 'sharp');
        forest.update(true);
        await frames(3);
        app.performanceMonitor.reset();
        await frames(10);
        const stats = app.performanceMonitor.sessionStats();
        const memory = app.getMemorySnapshot(true);
        measurements.push({
          distance: name,
          mode,
          fps: stats.fps,
          frameMs: stats.frameMs,
          drawCalls: stats.drawCalls,
          triangles: stats.triangles,
          lod: { ...forest.stats },
          memory: {
            captureCurrentMiB: memory.captureMiB,
            capturePeakMiB: memory.capturePeakMiB,
            captureLimitMiB: memory.captureLimitMiB,
            totalCurrentMiB: memory.totalMiB,
            totalPeakMiB: memory.totalPeakMiB,
            totalPlannedPeakMiB: memory.totalPlannedPeakMiB,
            totalLimitMiB: memory.limitMiB,
          },
        });
        console.log('PERF', name, mode, stats.fps.toFixed(2), stats.frameMs.toFixed(1));
      }
    }
    forest.setBenchmarkMode('auto');
    forest.setViewBlend('sharp');
    return measurements;
  });

  const result = {
    timestamp: new Date().toISOString(),
    url,
    gpu: await page.evaluate(() => {
      const gl = window.__foliage.renderer.getContext();
      const extension = gl.getExtension('WEBGL_debug_renderer_info');
      return extension ? gl.getParameter(extension.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    }),
    visual,
    performance,
    visualAcceptance: 'Pending human review of benchmarks/screenshots/distance-*-sheet.png; RMSE is diagnostic only.',
  };
  const nearLod = visual.projected.find((entry) => entry.distance === 'near' && entry.angle === 'at-boundary')?.placements[0].lod;
  const middleLod = visual.projected.find((entry) => entry.distance === 'middle' && entry.angle === 'at-boundary')?.placements[0].lod;
  const farLod = visual.projected.find((entry) => entry.distance === 'far' && entry.angle === 'at-boundary')?.placements[0].lod;
  const checks = {
    noBrowserErrors: errors.length === 0,
    noTransparentCardSorting: visual.materials.every((material) => !material.transparent && material.depthWrite && material.depthTest),
    fullLeafDensityPreserved: visual.density.every((entry) => entry.leaves.every((leaf) => (
      leaf.actual === leaf.expected && leaf.fullDensity && !leaf.transparent
    ))),
    distantTreesUseLowerResolutionMips: Number.isFinite(nearLod) && Number.isFinite(middleLod) && Number.isFinite(farLod)
      && middleLod > nearLod && farLod > middleLod,
    withinConfigured2Gb: performance.every((entry) => (
      entry.memory.totalCurrentMiB <= entry.memory.totalLimitMiB
      && entry.memory.totalPlannedPeakMiB <= entry.memory.totalLimitMiB
    )),
  };
  result.checks = checks;
  result.performanceComparisons = Object.fromEntries(['near', 'middle', 'far'].map((distance) => {
    const entries = performance.filter((entry) => entry.distance === distance);
    const raw = entries.find((entry) => entry.mode === 'raw');
    return [distance, Object.fromEntries(entries.filter((entry) => entry.mode !== 'raw').map((entry) => [entry.mode, {
      speedup: raw.fps > 0 ? entry.fps / raw.fps : 0,
      frameTimeReduction: raw.frameMs > 0 ? 1 - entry.frameMs / raw.frameMs : 0,
    }]))];
  }));
  writeFileSync('benchmarks/distance-comparison.json', JSON.stringify(result, null, 2));
  console.log('CHECKS', JSON.stringify(checks, null, 2));
  console.log('PERFORMANCE', JSON.stringify(result.performanceComparisons, null, 2));
  console.log('RMSE', JSON.stringify(visual.comparisons, null, 2));
  if (Object.values(checks).some((passed) => !passed)) {
    throw new Error(`Distance validation failed: ${JSON.stringify(checks)}`);
  }
} finally {
  await browser.close();
}
