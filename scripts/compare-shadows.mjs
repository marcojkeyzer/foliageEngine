import puppeteer from 'puppeteer-core';
import { writeFileSync, mkdirSync } from 'node:fs';

mkdirSync('dist-stable', { recursive: true });

const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const url = process.env.FOLIAGE_URL || 'http://localhost:4184/?forest=0&depth=3&leaves=8';
const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
});
const page = await browser.newPage();
await page.setViewport({ width: 900, height: 700, deviceScaleFactor: 1 });
const errors = [];
page.on('console', (message) => {
  if (message.type() === 'error') errors.push(message.text());
});
page.on('pageerror', (error) => errors.push(error.message));

try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__foliage?.ready && window.__foliage.heroReady, { timeout: 60000 });
  const result = { timestamp: new Date().toISOString(), url, modes: {} };
  for (const size of [4096, 2048, 1024]) {
    const measured = await page.evaluate(async (size) => {
      const app = window.__foliage;
      const sun = app.scene.children.find((object) => object.isDirectionalLight && object.castShadow);
      sun.shadow.mapSize.set(size, size);
      if (sun.shadow.map) {
        sun.shadow.map.dispose();
        sun.shadow.map = null;
      }
      app.environment.shadowSize = size;
      app.windUniforms.uWindStrength.value = 0;
      const frames = (count) => new Promise((resolve) => {
        let remaining = count;
        const tick = () => --remaining <= 0 ? resolve() : requestAnimationFrame(tick);
        requestAnimationFrame(tick);
      });
      await frames(4);
      const { renderer, scene, camera } = app;
      renderer.render(scene, camera);
      const gl = renderer.getContext();
      const pixels = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
      gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      window.__shadowFrames ||= {};
      window.__shadowFrames[size] = pixels;
      return {
        memory: app.getMemorySnapshot(true),
        image: renderer.domElement.toDataURL('image/png'),
      };
    }, size);
    writeFileSync(`dist-stable/shadow-${size}.png`, Buffer.from(measured.image.split(',')[1], 'base64'));
    result.modes[size] = { memory: measured.memory };
  }
  result.visual = await page.evaluate(() => {
    const frames = window.__shadowFrames;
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
      '2048Vs4096': rmse(frames[2048], frames[4096]),
      '1024Vs4096': rmse(frames[1024], frames[4096]),
      '1024Vs2048': rmse(frames[1024], frames[2048]),
    };
    delete window.__shadowFrames;
    return value;
  });
  writeFileSync('benchmarks/shadow-comparison.json', JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result.visual, null, 2));
  for (const [size, mode] of Object.entries(result.modes)) {
    console.log(size, 'shadow MiB', mode.memory.scene.shadowBytes / (1024 * 1024));
  }
  if (errors.length) throw new Error(errors.join('\n'));
} finally {
  await browser.close();
}
