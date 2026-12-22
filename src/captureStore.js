import * as THREE from 'three';
import { zip, unzip, strToU8, strFromU8 } from 'fflate';
import {
  createCompressedArrayTexture,
  createRgbaArrayTexture,
  isCompressionSupported,
} from './textureCompression.js';

function zipAsync(files, level = 6) {
  return new Promise((resolve, reject) => {
    zip(files, { level }, (error, data) => error ? reject(error) : resolve(data));
  });
}

function unzipAsync(data) {
  return new Promise((resolve, reject) => {
    unzip(data, (error, files) => error ? reject(error) : resolve(files));
  });
}

function isCompressed(texture) {
  return !!texture?.isCompressedTexture && texture.userData.compression !== 'rgba8';
}

function textureManifest(texture) {
  if (!texture) return null;
  return {
    compression: texture.userData.compression || 'rgba8',
    format: texture.format,
    colorSpace: texture.colorSpace,
    blockWidth: texture.userData.blockWidth || 4,
    blockHeight: texture.userData.blockHeight || 4,
    blockBytes: texture.userData.blockBytes || 16,
    mipmaps: (texture.mipmaps || []).map((mip) => ({
      width: mip.width,
      height: mip.height,
      byteLength: mip.data.byteLength,
    })),
  };
}

function captureManifest(capture, record) {
  const albedo = textureManifest(capture.albedoTexture || capture.texture);
  const normal = textureManifest(capture.normalTexture);
  return {
    version: 2,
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
    anisotropy: capture.albedoTexture?.anisotropy || capture.anisotropy || 8,
    projection: capture.projection || 'orthographic',
    fov: capture.fov ?? null,
    referenceDistance: capture.referenceDistance ?? null,
    lightingMode: capture.lightingMode || 'relit',
    shadowMode: capture.shadowMode || 'baked',
    lighting: capture.lighting || null,
    compression: albedo?.compression || 'rgba8',
    albedo,
    normal,
  };
}

/** Read base-level RGBA8 array layers directly through a WebGL2 framebuffer. */
function readTextureLayers(texture, renderer) {
  const gl = renderer.getContext();
  if (typeof gl.framebufferTextureLayer !== 'function') {
    throw new Error('Lazy capture export requires WebGL2 array-texture readback.');
  }
  const image = texture.image;
  const webglTexture = renderer.properties.get(texture).__webglTexture;
  if (!webglTexture) throw new Error('Capture texture has not been uploaded to the GPU.');
  const data = new Uint8Array(image.width * image.height * (image.depth || 1) * 4);
  const previousTarget = renderer.getRenderTarget();
  const previousReadBuffer = gl.getParameter(gl.READ_BUFFER);
  const framebuffer = gl.createFramebuffer();
  try {
    gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    for (let layer = 0; layer < (image.depth || 1); layer++) {
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, webglTexture, 0, layer);
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error(`Capture readback framebuffer is incomplete at layer ${layer}: 0x${status.toString(16)}.`);
      }
      const offset = layer * image.width * image.height * 4;
      gl.readPixels(
        0, 0, image.width, image.height, gl.RGBA, gl.UNSIGNED_BYTE,
        data.subarray(offset, offset + image.width * image.height * 4)
      );
    }
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(framebuffer);
    renderer.resetState();
    renderer.setRenderTarget(previousTarget);
    gl.readBuffer(previousReadBuffer);
  }
  return data;
}

export function readCapturePixels(capture, renderer) {
  if (capture.pixelData?.albedo) return capture.pixelData;
  const albedoTexture = capture.albedoTexture || capture.texture;
  return {
    albedo: isCompressed(albedoTexture) ? null : readTextureLayers(albedoTexture, renderer),
    normal: capture.normalTexture && !isCompressed(capture.normalTexture)
      ? readTextureLayers(capture.normalTexture, renderer)
      : null,
  };
}

function addCompressedLevels(files, prefix, texture) {
  for (let level = 0; level < texture.mipmaps.length; level++) {
    files[`${prefix}-${level}.bin`] = texture.mipmaps[level].data;
  }
}

/**
 * Package on demand. Raw RGBA and ZIPs are not retained. Compressed captures
 * retain only their compressed mip payloads so they can be exported without a
 * lossy GPU decode; uncompressed captures use GPU readback.
 */
export async function packageCapture(capture, record, renderer) {
  if (capture.package) return capture.package;
  if (capture.packagePromise) return capture.packagePromise;
  const promise = (async () => {
    const albedoTexture = capture.albedoTexture || capture.texture;
    const normalTexture = capture.normalTexture;
    const albedoCompressed = isCompressed(albedoTexture);
    const normalCompressed = isCompressed(normalTexture);
    const needsPixels = !albedoCompressed || (normalTexture && !normalCompressed);
    const pixels = needsPixels ? (capture.pixelData || readCapturePixels(capture, renderer)) : null;
    const baked = (capture.lightingMode || 'relit') === 'baked';
    if ((!albedoCompressed && !pixels?.albedo) || (!baked && !normalCompressed && !pixels?.normal)) {
      throw new Error('Capture pixels are no longer available.');
    }
    const manifest = captureManifest(capture, record);
    const files = { 'manifest.json': strToU8(JSON.stringify(manifest)) };
    if (albedoCompressed) addCompressedLevels(files, 'albedo', albedoTexture);
    else files['albedo.bin'] = pixels.albedo;
    if (normalTexture) {
      if (normalCompressed) addCompressedLevels(files, 'normal', normalTexture);
      else files['normal.bin'] = pixels.normal;
    }
    const data = await zipAsync(files, albedoCompressed && (!normalTexture || normalCompressed) ? 0 : 6);
    capture.pixelData = null;
    if (!albedoCompressed && albedoTexture.image) albedoTexture.image.data = null;
    if (normalTexture && !normalCompressed && normalTexture.image) normalTexture.image.data = null;
    return data;
  })();
  capture.packagePromise = promise;
  try {
    return await promise;
  } finally {
    if (capture.packagePromise === promise) capture.packagePromise = null;
  }
}

export async function exportForestPackage(forest, appState) {
  const entries = [
    ...forest.treeCaptures.map((capture, index) => ({ capture, kind: 'tree', index })),
    ...forest.groveCaptures.map((capture, index) => ({ capture, kind: 'grove', index })),
  ].filter((entry) => entry.capture);

  const packages = [];
  for (const entry of entries) {
    const data = await packageCapture(entry.capture, entry, forest.renderer);
    packages.push({ ...entry, data });
  }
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

function readLevels(files, prefix, metadata) {
  if (!metadata?.mipmaps?.length) return null;
  return metadata.mipmaps.map((_, level) => files[`${prefix}-${level}.bin`]);
}

export async function readForestPackage(buffer) {
  const files = await unzipAsync(new Uint8Array(buffer));
  if (!files['forest.json']) throw new Error('Not a Foliage forest package.');
  const root = JSON.parse(strFromU8(files['forest.json']));
  const captures = [];
  for (const record of root.captures || []) {
    const nested = await unzipAsync(files[record.file]);
    const manifest = JSON.parse(strFromU8(nested['manifest.json']));
    captures.push({
      kind: record.kind,
      index: record.index,
      manifest,
      albedo: nested['albedo.bin'] || null,
      normal: nested['normal.bin'] || null,
      albedoLevels: readLevels(nested, 'albedo', manifest.albedo),
      normalLevels: readLevels(nested, 'normal', manifest.normal),
    });
  }
  return { app: root.app, captures };
}

function textureFromRecord(
  record, manifest, prefix, renderer, name, defaultColorSpace, requestedAnisotropy
) {
  const metadata = manifest[prefix] || (prefix === 'albedo' ? {
    compression: manifest.compression || 'rgba8',
    mipmaps: [],
  } : { compression: 'rgba8', mipmaps: [] });
  const compression = metadata.compression || 'rgba8';
  const anisotropy = Math.max(1, Math.min(
    requestedAnisotropy ?? 8, renderer.capabilities.getMaxAnisotropy()
  ));
  let texture;
  if (compression !== 'rgba8') {
    if (!isCompressionSupported(renderer, compression)) {
      throw new Error(`This package requires ${compression}. Re-export with texture compression off for this GPU.`);
    }
    const levels = record[`${prefix}Levels`];
    if (!levels?.length || !metadata.format) {
      throw new Error(`Capture package is missing compressed ${prefix} data.`);
    }
    const mipmaps = metadata.mipmaps.map((mip, level) => ({
      width: mip.width,
      height: mip.height,
      data: levels[level],
    }));
    texture = createCompressedArrayTexture(mipmaps, manifest.tile, manifest.views, metadata.format, {
      name,
      colorSpace: metadata.colorSpace ?? defaultColorSpace,
      anisotropy,
      support: {
        id: compression,
        blockWidth: metadata.blockWidth || 4,
        blockHeight: metadata.blockHeight || 4,
        blockBytes: metadata.blockBytes || 16,
      },
    });
  } else {
    const data = record[prefix];
    if (!data) throw new Error(`Capture package is missing ${prefix} data.`);
    texture = createRgbaArrayTexture(
      data, manifest.tile, manifest.views, name,
      metadata.colorSpace ?? defaultColorSpace, anisotropy
    );
  }
  renderer.initTexture(texture);
  if (!isCompressed(texture)) texture.image.data = null;
  record[prefix] = null;
  record[`${prefix}Levels`] = null;
  return texture;
}

export function captureFromPackage(record, renderer, { anisotropy = null } = {}) {
  const m = record.manifest;
  const targetAnisotropy = anisotropy ?? m.anisotropy ?? 8;
  const lightingMode = m.lightingMode || 'relit';
  const albedoTexture = textureFromRecord(
    record, m, 'albedo', renderer,
    lightingMode === 'baked' ? 'foliage-baked-color-coverage' : 'foliage-albedo-mask',
    THREE.SRGBColorSpace, targetAnisotropy
  );
  const normalTexture = lightingMode === 'baked' && !m.normal ? null : textureFromRecord(
    record, m, 'normal', renderer, 'foliage-world-normal-coverage', THREE.NoColorSpace,
    targetAnisotropy
  );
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
    anisotropy: albedoTexture.anisotropy,
    projection: m.projection || 'orthographic',
    fov: m.fov ?? null,
    referenceDistance: m.referenceDistance ?? null,
    pixelData: null,
    lightingMode,
    shadowMode: m.shadowMode || 'baked',
    lighting: m.lighting || null,
    compression: albedoTexture.userData.compression || 'rgba8',
    normalCompression: normalTexture?.userData.compression || null,
    package: null,
    packagePromise: null,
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
