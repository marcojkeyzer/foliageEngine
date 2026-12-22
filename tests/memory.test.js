import test from 'node:test';
import assert from 'node:assert/strict';
import { RedFormat } from 'three';
import {
  MiB,
  arrayTextureBytes,
  compressedArrayTextureBytes,
  sphericalLayerCount,
  estimateCaptureBytes,
  estimateCaptureTransientBytes,
  measureCaptureMemory,
  measureSceneMemory,
  normalizeMemoryBudget,
  resolveMemoryBudgets,
} from '../src/memory.js';

test('memory budgets are configurable above 2 GB without a hard ceiling', () => {
  assert.equal(normalizeMemoryBudget(8192), 8192);
  assert.equal(normalizeMemoryBudget('16384'), 16384);
  assert.equal(normalizeMemoryBudget(0, 4096), 4096);
  assert.equal(normalizeMemoryBudget(Infinity, 4096), 4096);
  assert.equal(normalizeMemoryBudget(true, 4096), 4096);
  assert.equal(resolveMemoryBudgets({}).totalLimitMiB, 2048);
  assert.deepEqual(resolveMemoryBudgets({
    memoryBudgetMiB: 6144,
    totalMemoryBudgetMiB: 12288,
  }), { captureLimitMiB: 6144, totalLimitMiB: 12288 });
});

test('spherical layers include both poles', () => {
  assert.equal(sphericalLayerCount(24, 15), 266);
  assert.equal(sphericalLayerCount(12, 30), 62);
  assert.equal(sphericalLayerCount(4, 45), 14);
});

test('array memory counts every mip level exactly', () => {
  assert.equal(arrayTextureBytes(4, 4, 1, { mipmaps: false }), 64);
  assert.equal(arrayTextureBytes(4, 4, 1, { mipmaps: true }), 64 + 16 + 4);
  assert.equal(arrayTextureBytes(256, 256, 266), 92_973_384);
});

test('block compression includes a full block at every small mip', () => {
  assert.equal(compressedArrayTextureBytes(4, 4, 2, { mipmaps: false }), 32);
  assert.equal(compressedArrayTextureBytes(4, 4, 2), 96);
  assert.equal(compressedArrayTextureBytes(8, 8, 1), 64 + 16 + 16 + 16);
});

test('baked captures need one array; relightable captures need two', () => {
  const baked = { captureSize: 128, captureViews: 12, capturePitchStep: 30, lightingMode: 'baked' };
  const relit = { ...baked, lightingMode: 'relit' };
  const oneBakedAsset = arrayTextureBytes(128, 128, 62);
  assert.equal(oneBakedAsset, 5_417_560);
  assert.equal(estimateCaptureBytes(baked, 5), oneBakedAsset * 5);
  assert.equal(estimateCaptureBytes(relit, 5), oneBakedAsset * 10);
  const compressed = estimateCaptureBytes({ ...baked, compressionFormat: 'bc7' }, 5);
  assert.ok(compressed > 0 && compressed < oneBakedAsset * 5 / 3);
});

test('transient estimate includes raw pixels, shadow target, and MSAA frame', () => {
  const settings = { captureSize: 64, captureViews: 4, capturePitchStep: 45, lightingMode: 'baked' };
  const bytes = estimateCaptureTransientBytes(settings, 4096);
  assert.equal(bytes, 134_594_560);
  assert.ok(bytes > 4096 * 4096 * 8);
  const compressed = estimateCaptureTransientBytes({ ...settings, compressionFormat: 'astc4x4' }, 4096);
  assert.ok(compressed >= bytes + 256 * MiB);
});

test('R8 textures use one byte per texel in memory accounting', () => {
  assert.equal(arrayTextureBytes(4, 4, 2, { mipmaps: false, bytesPerPixel: 1 }), 32);
  assert.equal(arrayTextureBytes(4, 4, 2, { bytesPerPixel: 1 }), 42);

  const pixels = new Uint8Array(32);
  const texture = {
    format: RedFormat,
    image: { width: 4, height: 4, depth: 2, data: pixels },
    generateMipmaps: true,
  };
  const memory = measureCaptureMemory([{
    views: 2, albedoTexture: texture, texture, normalTexture: null, pixelData: null,
  }]);
  assert.equal(memory.baseBytes, 32);
  assert.equal(memory.gpuBytes, 42);
  assert.equal(memory.cpuBytes, 32);
});

test('capture accounting does not double-count shared CPU buffers', () => {
  const pixels = new Uint8Array(4 * 4 * 2 * 4);
  const albedoTexture = {
    image: { width: 4, height: 4, depth: 2, data: pixels },
    generateMipmaps: true,
  };
  const capture = {
    views: 2,
    albedoTexture,
    texture: albedoTexture,
    normalTexture: null,
    pixelData: { albedo: pixels, normal: null },
    package: null,
  };
  const memory = measureCaptureMemory([capture], { budgetMiB: 1 });
  assert.equal(memory.baseBytes, 128);
  assert.equal(memory.gpuBytes, 168);
  assert.equal(memory.mipmapBytes, 40);
  assert.equal(memory.cpuBytes, pixels.buffer.byteLength);
  assert.equal(memory.totalBytes, 168 + pixels.buffer.byteLength);
  assert.equal(memory.overBudget, false);
  assert.equal(measureCaptureMemory([capture], { budgetMiB: 0 }).overBudget, true);
  const cpuLimited = measureCaptureMemory([capture], { budgetMiB: 168 / MiB });
  assert.equal(cpuLimited.overBudget, true, 'retained CPU pixels count toward the capture limit');
  assert.equal(cpuLimited.remainingMiB, -pixels.buffer.byteLength / MiB);
  assert.equal(MiB, 1_048_576);
});

test('capture-only source roots are included without double-counting shared buffers', () => {
  const sharedGeometry = { attributes: { position: { array: new Float32Array(12) } } };
  const uniqueGeometry = { attributes: { position: { array: new Float32Array(24) } } };
  const scene = { traverse: (callback) => callback({ geometry: sharedGeometry }) };
  const source = {
    traverse: (callback) => {
      callback({ geometry: sharedGeometry });
      callback({ geometry: uniqueGeometry });
    },
  };
  const memory = measureSceneMemory(scene, [source]);
  assert.equal(memory.geometryCpuBytes,
    sharedGeometry.attributes.position.array.byteLength
    + uniqueGeometry.attributes.position.array.byteLength);
  assert.equal(memory.geometryGpuBytes, memory.geometryCpuBytes);
});

test('scene accounting separates shared geometry, textures, and shadows', () => {
  const position = { array: new Float32Array(12) };
  const index = { array: new Uint16Array(6) };
  const geometry = { index, attributes: { position } };
  const map = {
    isTexture: true,
    image: { width: 4, height: 4, data: new Uint8Array(64) },
    generateMipmaps: true,
    userData: {},
  };
  const captureArray = { isTexture: true, isDataArrayTexture: true };
  const objects = [
    { geometry, material: { map, uniforms: { capture: { value: captureArray } } } },
    { geometry, material: { map } },
    {
      geometry,
      isInstancedMesh: true,
      instanceMatrix: { array: new Float32Array(16) },
      instanceColor: null,
    },
    {
      isLight: true,
      castShadow: true,
      shadow: { map: { width: 16, height: 8 }, mapSize: { x: 16, y: 8 } },
    },
  ];
  const scene = { traverse: (callback) => objects.forEach(callback) };
  const memory = measureSceneMemory(scene);
  assert.equal(memory.geometryCpuBytes, 48 + 12 + 64);
  assert.equal(memory.geometryGpuBytes, memory.geometryCpuBytes);
  assert.equal(memory.textureCpuBytes, 64);
  assert.equal(memory.textureGpuBytes, 84);
  assert.equal(memory.shadowBytes, 16 * 8 * 8);
  assert.equal(memory.bytes, 124 * 2 + 64 + 84 + 1024);
});
