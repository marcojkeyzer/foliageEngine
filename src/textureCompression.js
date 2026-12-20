import * as THREE from 'three';
import { withCaptureTimeout } from './captureDiagnostics.js';

const BLOCK = Object.freeze({ blockWidth: 4, blockHeight: 4, blockBytes: 16 });

export function isCompressionSupported(renderer, id) {
  const extensions = renderer.extensions;
  if (id === 'astc4x4') return extensions.has('WEBGL_compressed_texture_astc');
  if (id === 'bc7') return extensions.has('EXT_texture_compression_bptc');
  if (id === 'etc2') return extensions.has('WEBGL_compressed_texture_etc');
  if (id === 'bc3') return extensions.has('WEBGL_compressed_texture_s3tc');
  return false;
}

/** Match KTX2Loader's UASTC priority for the formats supported by this app. */
export function detectCompressionSupport(renderer) {
  if (isCompressionSupported(renderer, 'astc4x4')) {
    return { id: 'astc4x4', format: THREE.RGBA_ASTC_4x4_Format, ...BLOCK };
  }
  if (isCompressionSupported(renderer, 'bc7')) {
    return { id: 'bc7', format: THREE.RGBA_BPTC_Format, ...BLOCK };
  }
  if (isCompressionSupported(renderer, 'etc2')) {
    return { id: 'etc2', format: THREE.RGBA_ETC2_EAC_Format, ...BLOCK };
  }
  if (isCompressionSupported(renderer, 'bc3')) {
    return { id: 'bc3', format: THREE.RGBA_S3TC_DXT5_Format, ...BLOCK };
  }
  return null;
}

export function createCompressedArrayTexture(mipmaps, tile, views, format, {
  name, colorSpace, anisotropy, support,
}) {
  const texture = new THREE.CompressedArrayTexture(
    mipmaps, tile, tile, views, format, THREE.UnsignedByteType
  );
  texture.name = name;
  texture.colorSpace = colorSpace;
  texture.minFilter = mipmaps.length > 1 ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.anisotropy = anisotropy;
  texture.wrapS = texture.wrapT = texture.wrapR = THREE.ClampToEdgeWrapping;
  texture.premultiplyAlpha = false;
  texture.userData.compression = support.id;
  texture.userData.blockWidth = support.blockWidth;
  texture.userData.blockHeight = support.blockHeight;
  texture.userData.blockBytes = support.blockBytes;
  texture.needsUpdate = true;
  return texture;
}

export function createRgbaArrayTexture(data, tile, views, name, colorSpace, anisotropy) {
  const texture = new THREE.DataArrayTexture(data, tile, tile, views);
  texture.name = name;
  texture.format = THREE.RGBAFormat;
  texture.type = THREE.UnsignedByteType;
  texture.colorSpace = colorSpace;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = anisotropy;
  texture.wrapS = texture.wrapT = texture.wrapR = THREE.ClampToEdgeWrapping;
  texture.userData.compression = 'rgba8';
  texture.needsUpdate = true;
  return texture;
}

export async function createCaptureArrayTexture(
  data, tile, views, name, colorSpace, anisotropy, renderer, support,
  shouldCancel = () => false, onFallback = null, stageTimeout = 120000,
  onLayer = null, onLayerStart = null
) {
  if (support) {
    try {
      return await compressArrayTexture(
        data, tile, views, name, colorSpace, anisotropy, renderer, support,
        onLayer, shouldCancel, stageTimeout, onLayerStart
      );
    } catch (error) {
      if (error.code === 'CAPTURE_CANCELLED') throw error;
      console.warn(`Texture compression failed for ${name}; using RGBA8.`, error);
      onFallback?.(error);
    }
  }
  return createRgbaArrayTexture(data, tile, views, name, colorSpace, anisotropy);
}

let encoderClient = null;
let loaderPromise = null;

async function getEncoder() {
  if (encoderClient) return encoderClient;
  const worker = new Worker(new URL('./codec.worker.js', import.meta.url), { type: 'module' });
  const pending = new Map();
  let sequence = 0;
  const rejectAll = (error) => {
    for (const request of pending.values()) {
      clearTimeout(request.timeout);
      request.reject(error);
    }
    pending.clear();
  };
  worker.onmessage = (event) => {
    const { id, ok, result, error } = event.data;
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id);
    clearTimeout(request.timeout);
    if (ok) request.resolve(result);
    else request.reject(new Error(error?.message || 'Texture encoder worker failed.'));
  };
  worker.onerror = (event) => {
    encoderClient = null;
    worker.terminate();
    rejectAll(new Error(event.message || 'Texture encoder worker failed.'));
  };
  encoderClient = {
    encode(container, imageData, options, { transfer = false, timeoutMs = 120000 } = {}) {
      if (container !== 'ktx2') return Promise.reject(new Error('Only KTX2 encoding is available.'));
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        const timeout = setTimeout(() => {
          pending.delete(id);
          reject(new Error('Texture encoder request timed out.'));
        }, timeoutMs);
        pending.set(id, { resolve, reject, timeout });
        worker.postMessage({ id, imageData, options }, transfer ? [imageData.data.buffer] : []);
      });
    },
    dispose() {
      rejectAll(new Error('Texture encoder was disposed.'));
      worker.terminate();
    },
  };
  return encoderClient;
}

async function getLoader(renderer) {
  if (!loaderPromise) {
    loaderPromise = import('three/addons/loaders/KTX2Loader.js').then(({ KTX2Loader }) => {
      const loader = new KTX2Loader()
        .setTranscoderPath('/basis/')
        .setWorkerLimit(1)
        .detectSupport(renderer);
      return loader;
    }).catch((error) => {
      loaderPromise = null;
      throw error;
    });
  }
  return loaderPromise;
}

function exactArrayBuffer(view) {
  return view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength);
}

async function parseTexture(loader, buffer, stageTimeout) {
  const parsing = new Promise((resolve, reject) => loader.parse(buffer, resolve, reject));
  try {
    return await withCaptureTimeout(parsing, 'KTX2 transcode', stageTimeout);
  } catch (error) {
    // A late transcoder completion must not leak its GPU texture after timeout.
    parsing.then((texture) => texture.dispose()).catch(() => {});
    throw error;
  }
}

function cancelled() {
  const error = new Error('Capture canceled.');
  error.code = 'CAPTURE_CANCELLED';
  return error;
}

/**
 * Encode one spherical view at a time, transcode it, and fill a level-major
 * compressed array. Only the final array and one view are live during assembly.
 */
export async function compressArrayTexture(
  data, tile, views, name, colorSpace, anisotropy, renderer, support,
  onLayer, shouldCancel = () => false, stageTimeout = 120000, onLayerStart = null
) {
  if (!support) throw new Error('No supported compressed texture format.');
  const [encoder, loader] = await withCaptureTimeout(
    Promise.all([getEncoder(), getLoader(renderer)]), 'compression initialization', stageTimeout
  );
  const layerBytes = tile * tile * 4;
  let mipmaps = null;
  let actualFormat = null;

  for (let layer = 0; layer < views; layer++) {
    if (shouldCancel()) throw cancelled();
    onLayerStart?.(layer, views);
    const input = new Uint8Array(layerBytes);
    input.set(data.subarray(layer * layerBytes, (layer + 1) * layerBytes));
    const encoded = await encoder.encode(
      'ktx2',
      { width: tile, height: tile, data: input },
      {
        format: 'UASTC',
        qualityLevel: 2,
        colorSpace: colorSpace === THREE.SRGBColorSpace ? 'srgb' : 'linear',
        generateMipmaps: true,
        flipY: false,
      },
      { transfer: true, timeoutMs: stageTimeout }
    );
    const texture = await parseTexture(loader, exactArrayBuffer(encoded.data), stageTimeout);
    if (shouldCancel()) {
      texture.dispose();
      throw cancelled();
    }
    if (!texture.isCompressedTexture || texture.isCompressedArrayTexture) {
      texture.dispose();
      throw new Error('KTX2 transcoder returned an incompatible texture.');
    }
    if (actualFormat === null) {
      if (texture.format !== support.format) {
        texture.dispose();
        throw new Error(`KTX2 transcoder selected an unexpected format for ${support.id}.`);
      }
      actualFormat = texture.format;
      mipmaps = texture.mipmaps.map((mip) => ({
        width: mip.width,
        height: mip.height,
        data: new Uint8Array(mip.data.byteLength * views),
      }));
    } else if (texture.format !== actualFormat || texture.mipmaps.length !== mipmaps.length) {
      texture.dispose();
      throw new Error('KTX2 transcoder changed format between array layers.');
    }
    for (let level = 0; level < mipmaps.length; level++) {
      const source = texture.mipmaps[level].data;
      const target = mipmaps[level].data;
      if (source.byteLength * views !== target.byteLength) {
        texture.dispose();
        throw new Error('KTX2 transcoder changed mip dimensions between array layers.');
      }
      target.set(source, layer * source.byteLength);
    }
    texture.dispose();
    onLayer?.(layer + 1, views);
  }

  return createCompressedArrayTexture(mipmaps, tile, views, actualFormat, {
    name, colorSpace, anisotropy, support,
  });
}

export async function disposeTextureCompression() {
  encoderClient?.dispose();
  encoderClient = null;
  const pendingLoader = loaderPromise;
  loaderPromise = null;
  if (pendingLoader) {
    const loader = await pendingLoader.catch(() => null);
    loader?.dispose();
  }
}
