import { fbm2 } from './heightfield.js';

/** Minecraft-style large biome regions with explicit surface material palettes. */
export const BIOMES = Object.freeze({
  temperate: Object.freeze({
    id: 'temperate', name: 'Temperate forest',
    climate: { temperature: 0.55, moisture: 0.62 },
    palette: Object.freeze({
      grass: Object.freeze(['#496c35', '#67834a', '#7f9254']),
      soil: Object.freeze(['#55402d', '#71563b', '#896b47']),
      stone: Object.freeze(['#666b68', '#858983', '#a2a49b']),
    }),
    materials: Object.freeze({
      grass: { roughness: 0.94, metalness: 0 },
      soil: { roughness: 0.99, metalness: 0 },
      stone: { roughness: 0.82, metalness: 0.02 },
    }),
  }),
  boreal: Object.freeze({
    id: 'boreal', name: 'Boreal taiga',
    climate: { temperature: 0.20, moisture: 0.68 },
    palette: Object.freeze({
      grass: Object.freeze(['#354c38', '#4c6243', '#65735a']),
      soil: Object.freeze(['#302d29', '#494238', '#5d5546']),
      stone: Object.freeze(['#515b60', '#6d787b', '#899294']),
    }),
    materials: Object.freeze({
      grass: { roughness: 0.97, metalness: 0 },
      soil: { roughness: 1, metalness: 0 },
      stone: { roughness: 0.78, metalness: 0.03 },
    }),
  }),
  desert: Object.freeze({
    id: 'desert', name: 'Arid badlands',
    climate: { temperature: 0.88, moisture: 0.12 },
    palette: Object.freeze({
      grass: Object.freeze(['#8b8050', '#a3945e', '#b5a56c']),
      soil: Object.freeze(['#9a6245', '#b77b52', '#ca9466']),
      stone: Object.freeze(['#8c5f4c', '#ac7a5e', '#c99a78']),
    }),
    materials: Object.freeze({
      grass: { roughness: 0.96, metalness: 0 },
      soil: { roughness: 0.93, metalness: 0 },
      stone: { roughness: 0.86, metalness: 0 },
    }),
  }),
  tropical: Object.freeze({
    id: 'tropical', name: 'Tropical rainforest',
    climate: { temperature: 0.82, moisture: 0.92 },
    palette: Object.freeze({
      grass: Object.freeze(['#245c35', '#337544', '#4b8b4e']),
      soil: Object.freeze(['#49352b', '#654634', '#795740']),
      stone: Object.freeze(['#4f5c55', '#68766a', '#819080']),
    }),
    materials: Object.freeze({
      grass: { roughness: 0.9, metalness: 0 },
      soil: { roughness: 0.98, metalness: 0 },
      stone: { roughness: 0.8, metalness: 0.01 },
    }),
  }),
  mediterranean: Object.freeze({
    id: 'mediterranean', name: 'Mediterranean scrub',
    climate: { temperature: 0.66, moisture: 0.40 },
    palette: Object.freeze({
      grass: Object.freeze(['#77774d', '#92905b', '#aaa06a']),
      soil: Object.freeze(['#76513d', '#96684b', '#b17e5b']),
      stone: Object.freeze(['#777168', '#969087', '#b5aca0']),
    }),
    materials: Object.freeze({
      grass: { roughness: 0.96, metalness: 0 },
      soil: { roughness: 0.98, metalness: 0 },
      stone: { roughness: 0.84, metalness: 0.01 },
    }),
  }),
  wetland: Object.freeze({
    id: 'wetland', name: 'Wetland forest',
    climate: { temperature: 0.60, moisture: 0.98 },
    palette: Object.freeze({
      grass: Object.freeze(['#315c4a', '#47735a', '#64866a']),
      soil: Object.freeze(['#353c32', '#4c5140', '#626250']),
      stone: Object.freeze(['#4c5b5b', '#667575', '#819088']),
    }),
    materials: Object.freeze({
      grass: { roughness: 0.98, metalness: 0 },
      soil: { roughness: 1, metalness: 0 },
      stone: { roughness: 0.88, metalness: 0 },
    }),
  }),
  alpine: Object.freeze({
    id: 'alpine', name: 'Alpine highlands',
    climate: { temperature: 0.32, moisture: 0.42, altitude: 0.85 },
    palette: Object.freeze({
      grass: Object.freeze(['#66705a', '#7d8067', '#949277']),
      soil: Object.freeze(['#514b43', '#6b6257', '#81766a']),
      stone: Object.freeze(['#70767b', '#92999e', '#b4b9bc']),
    }),
    materials: Object.freeze({
      grass: { roughness: 0.95, metalness: 0 },
      soil: { roughness: 0.98, metalness: 0 },
      stone: { roughness: 0.72, metalness: 0.04 },
    }),
  }),
});

export const BIOME_IDS = Object.freeze(Object.keys(BIOMES));
const clamp01 = (value) => Math.max(0, Math.min(1, value));

function hexToRgb(hex) {
  const value = Number.parseInt(hex.replace('#', ''), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255].map((channel) => channel / 255);
}

export function mixPalette(colors, t) {
  if (!colors.length) return [0, 0, 0];
  if (colors.length === 1) return hexToRgb(colors[0]);
  const value = clamp01(t) * (colors.length - 1);
  const index = Math.min(colors.length - 2, Math.floor(value));
  const blend = value - index;
  const a = hexToRgb(colors[index]);
  const b = hexToRgb(colors[index + 1]);
  return a.map((channel, channelIndex) => channel + (b[channelIndex] - channel) * blend);
}

function mergeBiomeDefinitions(baseBiomes, overrides = {}) {
  const biomes = { ...baseBiomes };
  for (const [id, override] of Object.entries(overrides)) {
    const base = biomes[id] || biomes.temperate || Object.values(biomes)[0];
    if (!base) continue;
    biomes[id] = {
      ...base,
      ...override,
      id,
      name: override.name || base.name || id,
      climate: { ...base.climate, ...override.climate },
      palette: {
        grass: override.palette?.grass || base.palette?.grass || [],
        soil: override.palette?.soil || base.palette?.soil || [],
        stone: override.palette?.stone || base.palette?.stone || [],
      },
      materials: {
        grass: { ...base.materials?.grass, ...override.materials?.grass },
        soil: { ...base.materials?.soil, ...override.materials?.soil },
        stone: { ...base.materials?.stone, ...override.materials?.stone },
      },
    };
  }
  return biomes;
}

export class BiomeField {
  constructor({
    seed = 1, heightfield = null, scale = 420, treeLine = 12,
    biomes = BIOMES, biomeOverrides = {}, forcedBiome = null,
  } = {}) {
    this.seed = seed;
    this.heightfield = heightfield;
    this.scale = Math.max(1, scale);
    this.treeLine = treeLine;
    this.biomes = mergeBiomeDefinitions(biomes, biomeOverrides);
    this.biomeIds = Object.keys(this.biomes);
    this.forcedBiome = forcedBiome && this.biomes[forcedBiome] ? forcedBiome : null;
  }

  climateAt(x, z, height = this.heightfield?.sampleHeight(x, z) ?? 0) {
    const temperatureNoise = fbm2(x / this.scale, z / this.scale, {
      seed: this.seed + 3571, octaves: 3, persistence: 0.55,
    });
    const moistureNoise = fbm2(x / (this.scale * 0.73), z / (this.scale * 0.73), {
      seed: this.seed + 8191, octaves: 4, persistence: 0.52,
    });
    return {
      temperature: clamp01(temperatureNoise * 1.25 - 0.10 - Math.max(0, height) * 0.006),
      moisture: clamp01(moistureNoise * 1.35 - 0.14),
      altitude: clamp01(height / Math.max(1, this.treeLine)),
      height,
    };
  }

  scoresAt(x, z, height) {
    const climate = this.climateAt(x, z, height);
    const scores = {};
    for (const biome of Object.values(this.biomes)) {
      const target = biome.climate;
      const temperatureDistance = climate.temperature - target.temperature;
      const moistureDistance = climate.moisture - target.moisture;
      const altitudeDistance = target.altitude === undefined
        ? (biome.id === 'alpine' ? climate.altitude - 0.2 : 0)
        : climate.altitude - target.altitude;
      scores[biome.id] = -(
        temperatureDistance * temperatureDistance * 5.5
        + moistureDistance * moistureDistance * 4.0
        + altitudeDistance * altitudeDistance * (target.altitude === undefined ? 0.3 : 4.5)
      );
    }
    // High, cold ground reliably becomes alpine instead of depending on a
    // single noise sample crossing an arbitrary threshold.
    if (scores.alpine !== undefined) {
      scores.alpine += Math.max(0, climate.altitude - 0.72) * 5;
    }
    if (scores.desert !== undefined) {
      // Preserve a genuine hot/arid lowland niche when mountain altitude
      // cooling makes the raw climate distance favor temperate scrub.
      scores.desert += Math.max(0, climate.temperature - 0.72) * 2
        + Math.max(0, 0.32 - climate.moisture) * 1.5;
    }
    return { climate, scores };
  }

  getBiome(x, z, height = this.heightfield?.sampleHeight(x, z) ?? 0) {
    if (this.forcedBiome) return this.biomes[this.forcedBiome];
    const { scores } = this.scoresAt(x, z, height);
    let selected = this.biomeIds[0];
    for (const id of this.biomeIds) {
      if (scores[id] > scores[selected]) selected = id;
    }
    return this.biomes[selected];
  }

  sample(x, z, height) {
    const biome = this.getBiome(x, z, height);
    return { biome, ...this.climateAt(x, z, height) };
  }
}

/** Blend grass, exposed soil, and stone from slope, altitude, and local noise. */
export function materialWeightsAt(x, z, normalY, height, seed = 1) {
  const slope = clamp01((1 - clamp01(normalY)) * 3.1);
  const variation = fbm2(x / 38, z / 38, { seed: seed + 991, octaves: 3 });
  const exposedSoil = clamp01((variation - 0.57) * 2.2) * (1 - slope * 0.5);
  const highStone = clamp01((height - 20) / 24) * 0.65;
  const stone = clamp01(slope + highStone);
  const soil = clamp01(exposedSoil * (1 - stone) + slope * 0.24 * (1 - stone));
  const grass = clamp01(1 - stone - soil);
  const total = grass + soil + stone || 1;
  return { grass: grass / total, soil: soil / total, stone: stone / total };
}

export function surfaceColor(biome, weights, variation = 0.5) {
  const result = [0, 0, 0];
  for (const material of ['grass', 'soil', 'stone']) {
    const color = mixPalette(biome.palette[material], variation);
    for (let channel = 0; channel < 3; channel++) {
      result[channel] += color[channel] * weights[material];
    }
  }
  return result;
}
