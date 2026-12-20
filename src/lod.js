/** Screen-space impostor resolution shared by CPU statistics and the GPU shader. */
export function projectedPixelSize(worldSize, distance, focalPixels) {
  return Math.max(0, worldSize) * Math.max(0, focalPixels) / Math.max(0.1, distance);
}

/**
 * Continuous texture LOD for a desired number of capture texels per screen
 * pixel. Negative LODs are clamped to the base level; distant trees therefore
 * use progressively smaller captured mips without a discrete tier switch.
 */
export function projectedTextureLod(projectedPixels, tileSize, texelsPerPixel = 1) {
  const tile = Math.max(1, tileSize);
  const texels = Math.max(0.01, texelsPerPixel);
  const maxLod = Math.max(0, Math.floor(Math.log2(tile)));
  if (!(projectedPixels > 0)) return maxLod;
  const lod = Math.log2(Math.max(1, tile * texels / projectedPixels));
  return Math.min(maxLod, Math.max(0, lod));
}

/** Hysteresis for the deliberate full-geometry/impostor handoff only. */
export function shouldUseFullGeometry(projectedPixels, threshold, wasFull, hysteresis = 0.08) {
  const margin = Math.max(0, hysteresis) * threshold;
  return wasFull
    ? projectedPixels > threshold - margin
    : projectedPixels > threshold + margin;
}
