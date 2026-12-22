import { hash2 } from '../utils/hash.js';

const TAU = Math.PI * 2;
const clamp01 = (value) => Math.max(0, Math.min(1, value));

/** Deterministic, biome-aware boulder candidates on a global jittered grid. */
export const DEFAULT_STONE_RULES = Object.freeze({
  chunkSize: 96,
  viewDistance: 4,
  spacing: 18,
  baseProbability: 0.28,
  clearingRadius: 6,
  variantCount: 6,
  biomes: Object.freeze({
    temperate: Object.freeze({ density: 0.65, minNormalY: 0.55, minScale: 0.45, maxScale: 1.8 }),
    boreal: Object.freeze({ density: 0.55, minNormalY: 0.50, minScale: 0.50, maxScale: 2.0 }),
    desert: Object.freeze({ density: 1.10, minNormalY: 0.45, minScale: 0.60, maxScale: 2.8 }),
    tropical: Object.freeze({ density: 0.45, minNormalY: 0.55, minScale: 0.40, maxScale: 1.6 }),
    mediterranean: Object.freeze({ density: 0.90, minNormalY: 0.50, minScale: 0.50, maxScale: 2.2 }),
    wetland: Object.freeze({ density: 0.35, minNormalY: 0.60, minScale: 0.35, maxScale: 1.4 }),
    alpine: Object.freeze({ density: 1.25, minNormalY: 0.35, minScale: 0.70, maxScale: 3.2 }),
  }),
});

export function sampleStoneChunk(chunkX, chunkZ, {
  rules = DEFAULT_STONE_RULES,
  terrain,
  seed = 1,
} = {}) {
  if (!terrain?.sampleSurface) {
    throw new TypeError('Stone spawning requires a terrain.sampleSurface(x, z) interface.');
  }
  const chunkSize = rules.chunkSize;
  const spacing = Math.max(1, rules.spacing);
  const variantCount = Math.max(1, Math.floor(rules.variantCount ?? 6));
  const minX = chunkX * chunkSize;
  const minZ = chunkZ * chunkSize;
  const maxX = minX + chunkSize;
  const maxZ = minZ + chunkSize;
  const firstX = Math.floor(minX / spacing) - 1;
  const lastX = Math.floor(maxX / spacing) + 1;
  const firstZ = Math.floor(minZ / spacing) - 1;
  const lastZ = Math.floor(maxZ / spacing) + 1;
  const placements = [];

  for (let gridZ = firstZ; gridZ <= lastZ; gridZ++) {
    for (let gridX = firstX; gridX <= lastX; gridX++) {
      const randomA = hash2(gridX, gridZ, seed + 707);
      const randomB = hash2(gridX, gridZ, seed + 808);
      const randomC = hash2(gridX, gridZ, seed + 909);
      const randomD = hash2(gridX, gridZ, seed + 1010);
      const randomE = hash2(gridX, gridZ, seed + 1111);
      const randomF = hash2(gridX, gridZ, seed + 1212);
      const randomG = hash2(gridX, gridZ, seed + 1313);
      const x = (gridX + 0.08 + randomA * 0.84) * spacing;
      const z = (gridZ + 0.08 + randomB * 0.84) * spacing;
      if (x < minX || x >= maxX || z < minZ || z >= maxZ) continue;
      if (Math.hypot(x, z) < rules.clearingRadius) continue;

      const surface = terrain.sampleSurface(x, z);
      const biomeId = surface.biome?.id || surface.biome || 'temperate';
      const defaults = DEFAULT_STONE_RULES.biomes[biomeId]
        || DEFAULT_STONE_RULES.biomes.temperate;
      const rule = { ...defaults, ...rules.biomes?.[biomeId] };
      if (surface.normal.y < rule.minNormalY) continue;
      const probability = clamp01(rules.baseProbability * rule.density);
      if (randomC >= probability) continue;
      const scale = rule.minScale + randomD * (rule.maxScale - rule.minScale);
      const stretch = {
        x: 0.80 + randomE * 0.50,
        y: 0.65 + randomF * 0.55,
        z: 0.80 + randomG * 0.50,
      };
      placements.push({
        id: `${gridX},${gridZ}`,
        position: {
          x,
          y: surface.height - scale * stretch.y * 0.18,
          z,
        },
        yaw: randomE * TAU,
        tiltX: (randomF - 0.5) * 0.25,
        tiltZ: (randomG - 0.5) * 0.25,
        scale,
        stretch,
        variant: Math.floor(randomD * variantCount) % variantCount,
        biome: biomeId,
      });
    }
  }
  return placements;
}
