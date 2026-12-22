import { hash2 } from '../utils/hash.js';
import { TREE_VARIATIONS } from './variations.js';

const variantSlots = {};
TREE_VARIATIONS.forEach((variation, index) => {
  (variantSlots[variation.biome] ||= []).push(index);
});

/**
 * Small data-only rule set. A global jittered grid makes chunk borders
 * deterministic: a tree never duplicates or changes when a chunk is reloaded.
 */
export const DEFAULT_SPAWN_RULES = Object.freeze({
  chunkSize: 96,
  viewDistance: 4,
  spacing: 9,
  clearingRadius: 15,
  baseProbability: 0.42,
  randomRotations: false,
  biomes: Object.freeze({
    temperate: Object.freeze({ density: 1.0, minNormalY: 0.72, minScale: 0.82, maxScale: 1.18, variants: Object.freeze(variantSlots.temperate) }),
    boreal: Object.freeze({ density: 1.15, minNormalY: 0.66, minScale: 0.78, maxScale: 1.22, variants: Object.freeze(variantSlots.boreal) }),
    desert: Object.freeze({ density: 0.26, minNormalY: 0.76, minScale: 0.72, maxScale: 1.12, variants: Object.freeze(variantSlots.desert) }),
    tropical: Object.freeze({ density: 1.25, minNormalY: 0.70, minScale: 0.80, maxScale: 1.25, variants: Object.freeze(variantSlots.tropical) }),
    mediterranean: Object.freeze({ density: 0.62, minNormalY: 0.68, minScale: 0.74, maxScale: 1.16, variants: Object.freeze(variantSlots.mediterranean) }),
    wetland: Object.freeze({ density: 1.10, minNormalY: 0.70, minScale: 0.80, maxScale: 1.22, variants: Object.freeze(variantSlots.wetland) }),
    alpine: Object.freeze({ density: 0.52, minNormalY: 0.64, minScale: 0.68, maxScale: 1.08, variants: Object.freeze(variantSlots.alpine) }),
  }),
});

export function sampleSpawnChunk(chunkX, chunkZ, {
  rules = DEFAULT_SPAWN_RULES,
  terrain,
  seed = 1,
  variantCount = null,
} = {}) {
  if (!terrain?.sampleSurface) throw new TypeError('Spawn rules require a terrain.sampleSurface(x, z) interface.');
  const chunkSize = rules.chunkSize;
  const spacing = Math.max(1, rules.spacing);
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
      const randomA = hash2(gridX, gridZ, seed);
      const randomB = hash2(gridX, gridZ, seed + 101);
      const randomC = hash2(gridX, gridZ, seed + 202);
      const randomD = hash2(gridX, gridZ, seed + 303);
      const randomE = hash2(gridX, gridZ, seed + 404);
      const x = (gridX + 0.08 + randomA * 0.84) * spacing;
      const z = (gridZ + 0.08 + randomB * 0.84) * spacing;
      if (x < minX || x >= maxX || z < minZ || z >= maxZ) continue;
      if (Math.hypot(x, z) < rules.clearingRadius) continue;

      const surface = terrain.sampleSurface(x, z);
      const biomeId = surface.biome?.id || surface.biome || 'temperate';
      const defaults = DEFAULT_SPAWN_RULES.biomes[biomeId] || DEFAULT_SPAWN_RULES.biomes.temperate;
      const rule = { ...defaults, ...rules.biomes?.[biomeId] };
      if (!rule.variants?.length) continue;
      const availableVariants = Number.isFinite(variantCount)
        ? rule.variants.filter((index) => index >= 0 && index < variantCount)
        : rule.variants;
      if (!availableVariants.length) continue;
      if (surface.normal.y < rule.minNormalY) continue;
      const probability = Math.max(0, Math.min(1, rules.baseProbability * rule.density));
      if (randomC >= probability) continue;
      const variant = availableVariants[
        Math.floor(randomD * availableVariants.length) % availableVariants.length
      ];
      placements.push({
        id: `${gridX},${gridZ}`,
        position: { x, y: surface.height, z },
        yaw: rules.randomRotations ? randomE * Math.PI * 2 : 0,
        scale: rule.minScale + randomA * (rule.maxScale - rule.minScale),
        variant,
        biome: biomeId,
      });
    }
  }
  return placements;
}

/** Chunk streaming around a player/camera; rendering and capture stay outside. */
export class TreeSpawnStream {
  constructor({ terrain, rules = DEFAULT_SPAWN_RULES, seed = 1, variantCount = null } = {}) {
    if (!terrain?.sampleSurface) throw new TypeError('TreeSpawnStream requires a terrain surface provider.');
    this.terrain = terrain;
    this.rules = {
      ...DEFAULT_SPAWN_RULES,
      ...rules,
      biomes: { ...DEFAULT_SPAWN_RULES.biomes, ...rules.biomes },
    };
    this.seed = seed;
    this.variantCount = Number.isFinite(variantCount)
      ? Math.max(0, Math.floor(variantCount)) : null;
    this.chunks = new Map();
    this.lastChunk = { x: Infinity, z: Infinity };
    this.revision = 0;
  }

  update(position, force = false) {
    const size = this.rules.chunkSize;
    const centerX = Math.floor(position.x / size);
    const centerZ = Math.floor(position.z / size);
    if (!force && centerX === this.lastChunk.x && centerZ === this.lastChunk.z) return false;
    this.lastChunk = { x: centerX, z: centerZ };
    const radius = Math.max(0, Math.floor(this.rules.viewDistance));
    const desired = new Set();
    const radiusSquared = (radius + 0.5) ** 2;
    for (let z = -radius; z <= radius; z++) {
      for (let x = -radius; x <= radius; x++) {
        if (x * x + z * z <= radiusSquared) desired.add(`${centerX + x},${centerZ + z}`);
      }
    }

    let changed = false;
    for (const key of this.chunks.keys()) {
      if (!desired.has(key)) {
        this.chunks.delete(key);
        changed = true;
      }
    }
    for (const key of desired) {
      if (this.chunks.has(key)) continue;
      const [x, z] = key.split(',').map(Number);
      this.chunks.set(key, sampleSpawnChunk(x, z, {
        rules: this.rules, terrain: this.terrain, seed: this.seed,
        variantCount: this.variantCount,
      }));
      changed = true;
    }
    if (changed) this.revision++;
    return changed;
  }

  setSeed(seed) {
    this.seed = seed;
    this.setRules();
  }

  setRules(rules = {}) {
    this.rules = {
      ...this.rules,
      ...rules,
      biomes: { ...this.rules.biomes, ...rules.biomes },
    };
    this.chunks.clear();
    this.lastChunk = { x: Infinity, z: Infinity };
    this.revision++;
  }

  getPlacements() {
    const placements = [];
    for (const key of [...this.chunks.keys()].sort()) {
      placements.push(...this.chunks.get(key));
    }
    return placements;
  }

  getOrigin() {
    const surface = this.terrain.sampleSurface(0, 0);
    return { x: 0, y: surface.height, z: 0 };
  }
}
