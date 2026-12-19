import * as THREE from 'three';
import { zip, unzip, strToU8, strFromU8 } from 'fflate';
import { makeArrayTexture } from './impostors.js';

function zipAsync(files) {
  return new Promise((resolve, reject) => {
    zip(files, { level: 6 }, (error, data) => error ? reject(error) : resolve(data));
  });
}

function unzipAsync(data) {
  return new Promise((resolve, reject) => {
    unzip(data, (error, files) => error ? reject(error) : resolve(files));
  });
}

function captureManifest(capture, record) {
  return {
    version: 1,
    kind: record.kind,
    index: record.index,
    center: capture.center.toArray(),
    size: capture.size,
    views: capture.views,
    yawViews: capture.yawViews,
    pitchStep: capture.pitchStep,
    pitchRings: capture.pitchRings,
    tile: capture.tile,
    alphaTest: capture.alphaTest,
  };
}

/* Compress one capture in the background. The GPU texture is already uploaded;
   CPU pixels are released only after the ZIP has been completed. */
export function packageCapture(capture, record) {
  if (capture.packagePromise) return capture.packagePromise;
  if (capture.package) return Promise.resolve(capture.package);
  const pixels = capture.pixelData;
  if (!pixels?.albedo || !pixels?.normal) {
    return Promise.reject(new Error('Capture pixels are no longer available.'));
  }
  const manifest = captureManifest(capture, record);
  capture.packagePromise = zipAsync({
    'manifest.json': strToU8(JSON.stringify(manifest)),
    'albedo.bin': pixels.albedo,
    'normal.bin': pixels.normal,
  }).then((data) => {
    capture.package = data;
    capture.pixelData = null;
    capture.albedoTexture.image.data = null;
    capture.normalTexture.image.data = null;
    return data;
  });
  return capture.packagePromise;
}

export async function exportForestPackage(forest, appState) {
  const entries = [
    ...forest.treeCaptures.map((capture, index) => ({ capture, kind: 'tree', index })),
    ...forest.groveCaptures.map((capture, index) => ({ capture, kind: 'grove', index })),
  ].filter((entry) => entry.capture);

  const packages = await Promise.all(entries.map(async (entry) => ({
    ...entry,
    data: await packageCapture(entry.capture, entry),
  })));
  const manifest = {
    version: 1,
    app: appState,
    captures: packages.map((entry) => ({
      kind: entry.kind,
      index: entry.index,
      file: `captures/${entry.kind}-${entry.index}.zip`,
    })),
  };
  const files = { 'forest.json': strToU8(JSON.stringify(manifest)) };
  for (const entry of packages) {
    files[`captures/${entry.kind}-${entry.index}.zip`] = entry.data;
  }
  return zipAsync(files);
}

export async function readForestPackage(buffer) {
  const files = await unzipAsync(new Uint8Array(buffer));
  if (!files['forest.json']) throw new Error('Not a Foliage forest package.');
  const root = JSON.parse(strFromU8(files['forest.json']));
  const captures = [];
  for (const record of root.captures || []) {
    const nested = await unzipAsync(files[record.file]);
    captures.push({
      kind: record.kind,
      index: record.index,
      manifest: JSON.parse(strFromU8(nested['manifest.json'])),
      albedo: nested['albedo.bin'],
      normal: nested['normal.bin'],
      package: files[record.file],
    });
  }
  return { app: root.app, captures };
}

export function captureFromPackage(record, renderer) {
  const m = record.manifest;
  const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const albedoTexture = makeArrayTexture(
    record.albedo, m.tile, m.views, 'foliage-albedo-mask', THREE.SRGBColorSpace, anisotropy
  );
  const normalTexture = makeArrayTexture(
    record.normal, m.tile, m.views, 'foliage-world-normal-coverage', THREE.NoColorSpace, anisotropy
  );
  renderer.initTexture(albedoTexture);
  renderer.initTexture(normalTexture);
  albedoTexture.image.data = null;
  normalTexture.image.data = null;
  return {
    texture: albedoTexture,
    albedoTexture,
    normalTexture,
    center: new THREE.Vector3().fromArray(m.center),
    size: m.size,
    views: m.views,
    yawViews: m.yawViews,
    pitchStep: m.pitchStep,
    pitchRings: m.pitchRings,
    tile: m.tile,
    alphaTest: m.alphaTest,
    pixelData: null,
    package: record.package,
    packagePromise: Promise.resolve(record.package),
  };
}

export function downloadBytes(data, filename) {
  const blob = new Blob([data], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
