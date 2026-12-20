import puppeteer from 'puppeteer-core';
import { mkdirSync, writeFileSync } from 'node:fs';

mkdirSync('benchmarks/screenshots', { recursive: true });
const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const url = process.env.FOLIAGE_URL
  || 'http://localhost:4184/?layout=overlap&capture=128&views=12&pitch=30&depth=3&leaves=8&trees=0&groves=0&variants=1&compression=off&fogAmount=0';
const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  protocolTimeout: 600000,
  args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
});
const page = await browser.newPage();
await page.setViewport({ width: 720, height: 560, deviceScaleFactor: 1 });
const errors = [];
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(message.text());
});
page.on('pageerror', (error) => errors.push(error.message));

try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__foliage?.ready === true
    && !window.__foliage.forest.capturing, { timeout: 300000 });
  const result = await page.evaluate(async () => {
    const app = window.__foliage;
    const { forest, renderer, scene, camera, controls, THREE } = app;
    app.windUniforms.uWindStrength.value = 0;
    app.controls.enableDamping = false;
    app.controls.autoRotate = false;
    app.controls.maxDistance = 1000;
    app.frameOverlap();
    const gl = renderer.getContext();
    const width = gl.drawingBufferWidth;
    const height = gl.drawingBufferHeight;
    const baseTarget = controls.target.clone();
    const base = new THREE.Spherical().setFromVector3(camera.position.clone().sub(baseTarget));
    const yawStep = Math.PI * 2 / app.forestSettings.captureViews;
    const boundaryTheta = (Math.round(base.theta / yawStep) + 0.5) * yawStep;
    const sky = scene.children.find((object) => object.geometry?.type === 'SphereGeometry');
    const frames = (count) => new Promise((resolve) => {
      let remaining = count;
      const tick = () => {
        remaining--;
        if (remaining <= 0) resolve();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    const capture = () => {
      if (sky) sky.position.copy(camera.position);
      renderer.render(scene, camera);
      const pixels = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return { pixels, image: renderer.domElement.toDataURL('image/png') };
    };
    const rmse = (a, b, central = false) => {
      const x0 = central ? Math.floor(width * 0.34) : 0;
      const x1 = central ? Math.ceil(width * 0.66) : width;
      const y0 = central ? Math.floor(height * 0.25) : 0;
      const y1 = central ? Math.ceil(height * 0.75) : height;
      let sum = 0;
      let count = 0;
      let luminanceA = 0;
      let luminanceB = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const index = (y * width + x) * 4;
          for (let channel = 0; channel < 3; channel++) {
            const delta = a[index + channel] - b[index + channel];
            sum += delta * delta;
            count++;
          }
          luminanceA += a[index] * 0.2126 + a[index + 1] * 0.7152 + a[index + 2] * 0.0722;
          luminanceB += b[index] * 0.2126 + b[index + 1] * 0.7152 + b[index + 2] * 0.0722;
        }
      }
      const pixels = (x1 - x0) * (y1 - y0);
      return {
        rmse: Math.sqrt(sum / count),
        meanLuminanceA: luminanceA / pixels,
        meanLuminanceB: luminanceB / pixels,
      };
    };
    const loadImage = (source) => new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = reject;
      image.src = source;
    });
    const makeSheet = async (name, steps) => {
      const selected = steps.filter((_, index) => index % 2 === 0).slice(0, 6);
      const panelWidth = Math.floor(width / 2);
      const panelHeight = Math.floor(height / 2);
      const labelHeight = 34;
      const sheet = document.createElement('canvas');
      sheet.width = panelWidth * selected.length;
      sheet.height = (panelHeight + labelHeight) * 2;
      const context = sheet.getContext('2d');
      context.fillStyle = '#0d1117';
      context.fillRect(0, 0, sheet.width, sheet.height);
      context.font = '14px monospace';
      context.textBaseline = 'top';
      for (let column = 0; column < selected.length; column++) {
        const step = selected[column];
        for (const [row, mode] of ['raw', 'auto'].entries()) {
          const x = column * panelWidth;
          const y = row * (panelHeight + labelHeight);
          context.fillStyle = '#e8eef2';
          const modeLabel = mode === 'raw' ? 'raw 3D' : step.mode;
          context.fillText(`${mode} · ${step.label} · ${modeLabel}`, x + 8, y + 8);
          context.drawImage(await loadImage(step[mode].image), x, y + labelHeight, panelWidth, panelHeight);
        }
      }
      return { name, image: sheet.toDataURL('image/png') };
    };

    const runPath = async (name, settings) => {
      const steps = [];
      let previous = null;
      for (let index = 0; index < settings.length; index++) {
        const setting = settings[index];
        const spherical = base.clone();
        spherical.radius = base.radius * setting.distance;
        spherical.theta = setting.theta ?? base.theta;
        controls.target.copy(baseTarget);
        camera.position.setFromSpherical(spherical).add(baseTarget);
        camera.lookAt(baseTarget);
        camera.updateMatrixWorld();
        forest.setBenchmarkMode('auto');
        forest.update(true);
        await frames(2);
        const auto = capture();
        const autoStats = {
          mode: forest.stats.hero === 'full' && forest.stats.treeCards === 0 ? 'full' : 'card',
          hero: forest.stats.hero,
          treeCards: forest.stats.treeCards,
          pixels: forest.heroPlacement.pixels,
          lod: forest.heroPlacement.lod,
          fullGeometryFallback: forest.fullGeometryFallback,
        };
        forest.setBenchmarkMode('raw');
        await frames(1);
        const raw = capture();
        const current = {
          label: setting.label,
          ...autoStats,
          autoVsRaw: rmse(auto.pixels, raw.pixels, true),
          consecutiveAuto: previous ? rmse(auto.pixels, previous.auto.pixels, true) : null,
          consecutiveRaw: previous ? rmse(raw.pixels, previous.raw.pixels, true) : null,
          auto,
          raw,
        };
        steps.push(current);
        previous = current;
        forest.setBenchmarkMode('auto');
      }
      const sheet = await makeSheet(`transition-${name}`, steps);
      for (const step of steps) {
        delete step.auto;
        delete step.raw;
      }
      return { name, steps, sheet };
    };

    const paths = [];
    paths.push(await runPath('handoff', [6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10, 10.5, 11, 12]
      .map((distance) => ({ distance, label: `${distance}×` }))));
    paths.push(await runPath('continuous-mip', [9, 9.5, 10, 10.5, 11, 11.5, 12, 12.5, 13, 13.5, 14]
      .map((distance) => ({ distance, label: `${distance}×` }))));
    for (const blend of ['sharp', 'blended']) {
      forest.setViewBlend(blend);
      paths.push(await runPath(`angle-${blend}`, [-0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 1]
        .map((fraction) => ({
          distance: 12,
          theta: boundaryTheta + fraction * yawStep,
          label: `${fraction >= 0 ? '+' : ''}${fraction} yaw`,
        }))));
    }
    forest.setViewBlend('sharp');
    forest.setBenchmarkMode('auto');
    return paths;
  });

  const output = { timestamp: new Date().toISOString(), url, paths: [], errors };
  for (const path of result) {
    writeFileSync(
      `benchmarks/screenshots/${path.sheet.name}.png`,
      Buffer.from(path.sheet.image.split(',')[1], 'base64')
    );
    const steps = path.steps;
    const transitions = steps.slice(1).map((step, index) => ({
      from: steps[index].label,
      to: step.label,
      fromMode: steps[index].mode,
      toMode: step.mode,
      consecutiveAutoRmse: step.consecutiveAuto.rmse,
      consecutiveRawRmse: step.consecutiveRaw.rmse,
      autoLuminanceJump: Math.abs(
        step.consecutiveAuto.meanLuminanceA - step.consecutiveAuto.meanLuminanceB
      ),
      rawLuminanceJump: Math.abs(
        step.consecutiveRaw.meanLuminanceA - step.consecutiveRaw.meanLuminanceB
      ),
    }));
    output.paths.push({
      name: path.name,
      steps: path.steps,
      transitions,
      maxConsecutiveAutoRmse: Math.max(...transitions.map((step) => step.consecutiveAutoRmse)),
      maxConsecutiveRawRmse: Math.max(...transitions.map((step) => step.consecutiveRawRmse)),
      maxAutoLuminanceJump: Math.max(...transitions.map((step) => step.autoLuminanceJump)),
      maxRawLuminanceJump: Math.max(...transitions.map((step) => step.rawLuminanceJump)),
    });
  }
  const handoff = output.paths.find((path) => path.name === 'handoff');
  const modeChanges = handoff.transitions.filter((step) => step.fromMode !== step.toMode);
  const mip = output.paths.find((path) => path.name === 'continuous-mip');
  output.checks = {
    noBrowserErrors: errors.length === 0,
    oneDeliberateHandoffWithoutOscillation: modeChanges.length === 1
      && modeChanges[0].fromMode === 'full' && modeChanges[0].toMode === 'card',
    continuousMipStaysOnCards: mip.steps.every((step) => step.mode === 'card'),
    continuousMipLodIncreases: mip.steps.every((step, index) => index === 0
      || step.lod >= mip.steps[index - 1].lod),
    noCaptureFallbackDuringPaths: output.paths.every((path) => path.steps.every((step) => !step.fullGeometryFallback)),
  };
  output.visualAcceptance = 'Pending review of benchmarks/screenshots/transition-*.png and consecutive-frame metrics.';
  writeFileSync('benchmarks/transition-comparison.json', JSON.stringify(output, null, 2));
  console.log(JSON.stringify({
    checks: output.checks,
    paths: output.paths.map((path) => ({
      name: path.name,
      maxConsecutiveAutoRmse: path.maxConsecutiveAutoRmse,
      maxConsecutiveRawRmse: path.maxConsecutiveRawRmse,
      maxAutoLuminanceJump: path.maxAutoLuminanceJump,
      maxRawLuminanceJump: path.maxRawLuminanceJump,
    })),
  }, null, 2));
  if (Object.values(output.checks).some((passed) => !passed)) {
    throw new Error(`Transition validation failed: ${JSON.stringify(output.checks)}`);
  }
} finally {
  await browser.close();
}
