import puppeteer from 'puppeteer-core';
import { writeFileSync, mkdirSync } from 'node:fs';

mkdirSync('dist-stable', { recursive: true });

const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const url = process.env.FOLIAGE_URL
  || 'http://localhost:4184/?groveLOD=0&capture=64&views=4&pitch=45&depth=3&leaves=8&trees=4&groves=6&variants=2&horizon=2';
const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  protocolTimeout: 360000,
  args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
});
const page = await browser.newPage();
await page.setViewport({ width: 900, height: 700, deviceScaleFactor: 1 });
const errors = [];
page.on('console', (message) => {
  if (message.type() === 'error') {
    errors.push(message.text());
    console.error('[browser]', message.text());
  }
});
page.on('pageerror', (error) => {
  errors.push(error.message);
  console.error('[pageerror]', error);
});

async function measure(label, enabled) {
  return page.evaluate(async ({ label, enabled }) => {
    const app = window.__foliage;
    app.forestSettings.groveSnapshots = enabled;
    await app.forest.updatePlacements();
    app.controls.target.set(0, 5, 0);
    app.camera.position.set(82, 58, 105);
    app.controls.update();
    app.forest.setBenchmarkMode('impostor');
    app.windUniforms.uWindStrength.value = 0;
    app.forest.update(true);
    const frames = (count) => new Promise((resolve) => {
      let remaining = count;
      const tick = () => --remaining <= 0 ? resolve() : requestAnimationFrame(tick);
      requestAnimationFrame(tick);
    });
    await frames(3);
    app.performanceMonitor.reset();
    await frames(10);
    const stats = app.performanceMonitor.sessionStats();
    const memory = app.getMemorySnapshot(true);
    const { renderer, scene, camera } = app;
    renderer.render(scene, camera);
    const gl = renderer.getContext();
    const pixels = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
    gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    window.__groveFrames ||= {};
    window.__groveFrames[label] = pixels;
    return {
      enabled,
      stats,
      lod: { ...app.forest.stats },
      memory,
      captureSeconds: app.forest.captureStats.lastDurationMs / 1000,
      captureStats: { ...app.forest.captureStats },
      image: renderer.domElement.toDataURL('image/png'),
    };
  }, { label, enabled });
}

try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__foliage?.ready === true, { timeout: 240000 });
  const result = {
    timestamp: new Date().toISOString(),
    url,
    modes: {},
  };
  for (const [label, enabled] of [['composed', false], ['bakedGroves', true], ['composedAgain', false]]) {
    const measured = await measure(label, enabled);
    writeFileSync(`dist-stable/grove-${label}.png`, Buffer.from(measured.image.split(',')[1], 'base64'));
    delete measured.image;
    result.modes[label] = measured;
    console.log(label, JSON.stringify({
      fps: measured.stats.fps,
      frameMs: measured.stats.frameMs,
      calls: measured.stats.drawCalls,
      triangles: measured.stats.triangles,
      captureMiB: measured.memory.captures.miB,
      totalMiB: measured.memory.totalMiB,
      captures: measured.memory.captures.assets,
    }, null, 2));
  }
  result.visual = await page.evaluate(() => {
    const frames = window.__groveFrames;
    const rmse = (a, b) => {
      let sum = 0;
      for (let i = 0; i < a.length; i += 4) {
        for (let channel = 0; channel < 3; channel++) {
          const delta = a[i + channel] - b[i + channel];
          sum += delta * delta;
        }
      }
      return Math.sqrt(sum / (a.length / 4 * 3));
    };
    const value = {
      composedVsBakedRmse: rmse(frames.composed, frames.bakedGroves),
      composedRepeatRmse: rmse(frames.composed, frames.composedAgain),
    };
    delete window.__groveFrames;
    return value;
  });
  result.gpu = await page.evaluate(() => {
    const gl = window.__foliage.renderer.getContext();
    const extension = gl.getExtension('WEBGL_debug_renderer_info');
    return extension ? gl.getParameter(extension.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  });
  writeFileSync('benchmarks/grove-comparison.json', JSON.stringify(result, null, 2));
  console.log('VISUAL', JSON.stringify(result.visual, null, 2));
  if (errors.length) throw new Error(`Browser reported ${errors.length} error(s).`);
} finally {
  await browser.close();
}
