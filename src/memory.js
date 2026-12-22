import { RedFormat } from 'three';

export const MiB = 1024 * 1024;

/** Budgets are intentionally uncapped above 2 GB; only invalid values fall back. */
export function normalizeMemoryBudget(value, fallback = 2048) {
  const numeric = (typeof value === 'number'
    || (typeof value === 'string' && value.trim() !== '')) ? Number(value) : NaN;
  if (Number.isFinite(numeric) && numeric > 0) return numeric;
  const fallbackNumeric = (typeof fallback === 'number'
    || (typeof fallback === 'string' && fallback.trim() !== '')) ? Number(fallback) : NaN;
  return Number.isFinite(fallbackNumeric) && fallbackNumeric > 0 ? fallbackNumeric : 2048;
}

export function resolveMemoryBudgets(settings = {}) {
  return {
    captureLimitMiB: normalizeMemoryBudget(settings.memoryBudgetMiB, 1536),
    totalLimitMiB: normalizeMemoryBudget(settings.totalMemoryBudgetMiB, 2048),
  };
}

export function sphericalLayerCount(yawViews, pitchStep) {
  const pitchRings = Math.max(1, Math.round(180 / pitchStep) - 1);
  return pitchRings * yawViews + 2;
}

/** Exact RGBA8 2D-array allocation, including every 2D mip level per layer. */
export function arrayTextureBytes(width, height, depth, { mipmaps = true, bytesPerPixel = 4 } = {}) {
  let bytes = 0;
  let levelWidth = width;
  let levelHeight = height;
  do {
    bytes += levelWidth * levelHeight * depth * bytesPerPixel;
    if (!mipmaps || (levelWidth === 1 && levelHeight === 1)) break;
    levelWidth = Math.max(1, Math.floor(levelWidth / 2));
    levelHeight = Math.max(1, Math.floor(levelHeight / 2));
  } while (true);
  return bytes;
}

export function compressedArrayTextureBytes(width, height, depth, {
  mipmaps = true, blockWidth = 4, blockHeight = 4, blockBytes = 16,
} = {}) {
  let bytes = 0;
  let levelWidth = width;
  let levelHeight = height;
  do {
    bytes += Math.ceil(levelWidth / blockWidth) * Math.ceil(levelHeight / blockHeight)
      * blockBytes * depth;
    if (!mipmaps || (levelWidth === 1 && levelHeight === 1)) break;
    levelWidth = Math.max(1, Math.floor(levelWidth / 2));
    levelHeight = Math.max(1, Math.floor(levelHeight / 2));
  } while (true);
  return bytes;
}

function capturedTextureBytes(texture, width, height, depth, mipmaps) {
  if (texture.isCompressedTexture) {
    return compressedArrayTextureBytes(width, height, depth, {
      mipmaps,
      blockWidth: texture.userData?.blockWidth || 4,
      blockHeight: texture.userData?.blockHeight || 4,
      blockBytes: texture.userData?.blockBytes || 16,
    });
  }
  return arrayTextureBytes(width, height, depth, {
    mipmaps,
    bytesPerPixel: texture.format === RedFormat ? 1 : 4,
  });
}

export function estimateCaptureBytes(settings, assets) {
  const layers = sphericalLayerCount(settings.captureViews, settings.capturePitchStep);
  const arrays = settings.lightingMode === 'baked' ? 1 : 2;
  const compressed = settings.compressionFormat && settings.compressionFormat !== 'rgba8';
  const bytes = compressed
    ? compressedArrayTextureBytes(settings.captureSize, settings.captureSize, layers)
    : arrayTextureBytes(settings.captureSize, settings.captureSize, layers);
  return assets * arrays * bytes;
}

export function estimateCaptureTransientBytes(settings, shadowMapSize = 4096) {
  const layers = sphericalLayerCount(settings.captureViews, settings.capturePitchStep);
  const arrays = settings.lightingMode === 'baked' ? 1 : 2;
  const tileBytes = settings.captureSize * settings.captureSize * 4;
  const rawPixels = tileBytes * (arrays * layers + 1);
  // Offscreen color + depth shadow target, plus a conservative 4× MSAA
  // color/depth default framebuffer. Lazy export staging is not included.
  const shadowTarget = shadowMapSize * shadowMapSize * 8;
  const offscreenFrame = settings.captureSize * settings.captureSize * 32;
  const compressed = settings.compressionFormat && settings.compressionFormat !== 'rgba8';
  const compressionWorkspace = compressed
    ? arrays * (
      compressedArrayTextureBytes(settings.captureSize, settings.captureSize, layers)
      + compressedArrayTextureBytes(settings.captureSize, settings.captureSize, layers, { mipmaps: false })
    )
    : 0;
  // Conservative resident WASM/worker reserve while the single encoder and
  // transcoder are alive. Forest disposes both when the bake finishes.
  const workerReserve = compressed ? 256 * MiB : 0;
  return rawPixels + shadowTarget + offscreenFrame + compressionWorkspace + workerReserve;
}

function retainedBufferBytes(captures) {
  const buffers = new Set();
  const retain = (view) => {
    if (view?.buffer) buffers.add(view.buffer);
  };
  for (const capture of captures) {
    if (!capture) continue;
    retain(capture.pixelData?.albedo);
    retain(capture.pixelData?.normal);
    retain(capture.albedoTexture?.image?.data);
    retain(capture.normalTexture?.image?.data);
    for (const texture of [capture.albedoTexture, capture.normalTexture]) {
      for (const mip of texture?.mipmaps || []) retain(mip.data);
    }
    retain(capture.package);
  }
  let bytes = 0;
  for (const buffer of buffers) bytes += buffer.byteLength;
  return bytes;
}

/**
 * Estimated retained memory for captures. GPU bytes include full mip chains;
 * CPU bytes count each retained ArrayBuffer once, even when several views
 * reference it. Scene geometry, shadow maps, and transient ZIP output are
 * reported separately by the composition root.
 */
function imageBaseBytes(texture) {
  const image = texture.image;
  if (!image) return { cpu: 0, width: 0, height: 0 };
  if (image.data?.byteLength) {
    return { cpu: image.data.byteLength, width: image.width, height: image.height };
  }
  const width = image.width || image.videoWidth || image.naturalWidth || 0;
  const height = image.height || image.videoHeight || image.naturalHeight || 0;
  return { cpu: width * height * 4, width, height };
}

/**
 * Estimate retained scene resources, excluding separately measured captures.
 * Additional roots can include capture-only sources without reparenting them.
 * Shared buffers/textures are still counted once across all roots.
 */
export function measureSceneMemory(scene, additionalRoots = []) {
  const geometryBuffers = new Set();
  const textures = new Set();
  const shadowTargets = new Set();
  let shadowBytes = 0;
  const retainBuffer = (attribute) => {
    if (attribute?.array?.buffer) geometryBuffers.add(attribute.array.buffer);
  };
  const retainMaterial = (material) => {
    if (!material) return;
    for (const value of Object.values(material)) {
      if (value?.isTexture) textures.add(value);
    }
    for (const uniform of Object.values(material.uniforms || {})) {
      if (uniform.value?.isTexture) textures.add(uniform.value);
    }
  };

  const visit = (object) => {
    if (object.geometry) {
      retainBuffer(object.geometry.index);
      for (const attribute of Object.values(object.geometry.attributes)) retainBuffer(attribute);
    }
    if (object.isInstancedMesh) {
      retainBuffer(object.instanceMatrix);
      retainBuffer(object.instanceColor);
    }
    if (Array.isArray(object.material)) object.material.forEach(retainMaterial);
    else retainMaterial(object.material);
    if (object.isLight && object.castShadow && object.shadow) {
      const map = object.shadow.map;
      const width = map?.width || object.shadow.mapSize?.x || 0;
      const height = map?.height || object.shadow.mapSize?.y || 0;
      const key = map || object;
      if (width && height && !shadowTargets.has(key)) {
        shadowTargets.add(key);
        // RGBA8 color + conservative 32-bit depth renderbuffer.
        shadowBytes += width * height * 8;
        if (object.shadow.mapPass) {
          shadowBytes += object.shadow.mapPass.width * object.shadow.mapPass.height * 4;
        }
      }
    }
  };
  scene.traverse(visit);
  for (const root of additionalRoots) root?.traverse?.(visit);

  let geometryCpuBytes = 0;
  for (const buffer of geometryBuffers) geometryCpuBytes += buffer.byteLength;
  let textureCpuBytes = 0;
  let textureGpuBytes = 0;
  for (const texture of textures) {
    // Capture arrays are measured by measureCaptureMemory().
    if (texture.isDataArrayTexture || texture.isCompressedArrayTexture) continue;
    const { cpu, width, height } = imageBaseBytes(texture);
    textureCpuBytes += cpu;
    if (width && height) {
      textureGpuBytes += arrayTextureBytes(width, height, 1, {
        mipmaps: texture.generateMipmaps,
        bytesPerPixel: texture.userData?.bytesPerPixel || 4,
      });
    }
  }
  // Three retains typed arrays/canvas sources as well as their GPU uploads.
  const geometryGpuBytes = geometryCpuBytes;
  const bytes = geometryCpuBytes + geometryGpuBytes + textureCpuBytes + textureGpuBytes + shadowBytes;
  return {
    bytes,
    miB: bytes / MiB,
    geometryCpuBytes,
    geometryGpuBytes,
    textureCpuBytes,
    textureGpuBytes,
    shadowBytes,
    geometryBuffers: geometryBuffers.size,
    textures: textures.size,
  };
}

export function measureCaptureMemory(captures, { budgetMiB = 1536 } = {}) {
  const list = captures.filter(Boolean);
  let gpuBytes = 0;
  let baseBytes = 0;
  let views = 0;
  let albedoBytes = 0;
  let normalBytes = 0;
  for (const capture of list) {
    views += capture.views || capture.albedoTexture?.image?.depth || 0;
    for (const [key, texture] of [
      ['albedo', capture.albedoTexture || capture.texture],
      ['normal', capture.normalTexture],
    ]) {
      if (!texture) continue;
      const image = texture.image;
      const depth = image.depth || 1;
      const mipmaps = texture.isCompressedTexture
        ? (texture.mipmaps?.length || 0) > 1
        : texture.generateMipmaps;
      const base = capturedTextureBytes(texture, image.width, image.height, depth, false);
      const total = capturedTextureBytes(texture, image.width, image.height, depth, mipmaps);
      baseBytes += base;
      gpuBytes += total;
      if (key === 'albedo') albedoBytes += total;
      else normalBytes += total;
    }
  }
  const cpuBytes = retainedBufferBytes(list);
  const budgetBytes = budgetMiB * MiB;
  return {
    // `mb` is retained as a backwards-compatible alias for the original UI.
    mb: gpuBytes / MiB,
    miB: gpuBytes / MiB,
    bytes: gpuBytes,
    gpuBytes,
    gpuMiB: gpuBytes / MiB,
    baseBytes,
    mipmapBytes: gpuBytes - baseBytes,
    albedoBytes,
    normalBytes,
    cpuBytes,
    cpuMiB: cpuBytes / MiB,
    totalBytes: gpuBytes + cpuBytes,
    totalMiB: (gpuBytes + cpuBytes) / MiB,
    views,
    assets: list.length,
    budgetMiB,
    budgetBytes,
    remainingMiB: (budgetBytes - gpuBytes - cpuBytes) / MiB,
    overBudget: gpuBytes + cpuBytes > budgetBytes,
  };
}
