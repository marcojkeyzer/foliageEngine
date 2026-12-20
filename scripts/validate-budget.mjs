import puppeteer from 'puppeteer-core';
import { writeFileSync } from 'node:fs';

const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const url = process.env.FOLIAGE_URL
  || 'http://localhost:4184/?depth=3&leaves=8&trees=0&groves=0&variants=1&compression=off';
const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  protocolTimeout: 180000,
  args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
});
const page = await browser.newPage();
try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__foliage?.ready === true, { timeout: 120000 });
  const result = await page.evaluate(async () => {
    const app = window.__foliage;
    const rebuild = async (settings) => {
      Object.assign(app.forestSettings, settings);
      try {
        await app.forest.rebuild(app.params, app.heroAsset);
        return { rejected: false };
      } catch (error) {
        return { rejected: true, message: error.message };
      }
    };
    const capture = await rebuild({
      captureSize: 768,
      captureViews: 64,
      capturePitchStep: 5,
      memoryBudgetMiB: 128,
      totalMemoryBudgetMiB: 2048,
      textureCompression: 'off',
    });
    const total = await rebuild({
      captureSize: 512,
      captureViews: 24,
      capturePitchStep: 15,
      memoryBudgetMiB: 1536,
      totalMemoryBudgetMiB: 256,
      textureCompression: 'off',
    });
    return { capture, total };
  });
  result.pass = result.capture.rejected && result.capture.message.includes('capture budget')
    && result.total.rejected && result.total.message.includes('total budget');
  writeFileSync('benchmarks/budget-validation.json', JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  if (!result.pass) throw new Error('Budget validation failed.');
} finally {
  await browser.close();
}
