/**
 * Deterministic, DOM-free heightmaps. World units are metres; the optional
 * heightmap path uses bilinear sampling so imported and generated terrain share
 * exactly the same interface.
 */
import { hash2 } from '../utils/hash.js';

export { hash2 } from '../utils/hash.js';

const fade = (t) => t * t * (3 - 2 * t);
const lerp = (a, b, t) => a + (b - a) * t;

export function noise2(x, y, seed = 1) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const tx = fade(x - ix);
  const ty = fade(y - iy);
  const a = hash2(ix, iy, seed);
  const b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed);
  const d = hash2(ix + 1, iy + 1, seed);
  return lerp(lerp(a, b, tx), lerp(c, d, tx), ty);
}

export function fbm2(x, y, {
  seed = 1, octaves = 5, persistence = 0.5, lacunarity = 2,
} = {}) {
  let value = 0;
  let amplitude = 1;
  let normalizer = 0;
  let px = x;
  let py = y;
  for (let octave = 0; octave < octaves; octave++) {
    value += noise2(px, py, seed + octave * 131) * amplitude;
    normalizer += amplitude;
    amplitude *= persistence;
    px *= lacunarity;
    py *= lacunarity;
  }
  return normalizer > 0 ? value / normalizer : 0;
}

function smooth01(value) {
  const t = clamp01(value);
  return t * t * (3 - 2 * t);
}

/** Ridged ranges are added to, rather than substituted for, rolling hills. */
export function sampleMountainHeight(x, z, {
  seed = 1,
  mountainHeight = 48,
  mountainScale = 720,
  mountainCoverage = 0.52,
} = {}) {
  if (mountainHeight <= 0) return 0;
  const safeScale = Math.max(1, mountainScale);
  const range = fbm2(x / safeScale, z / safeScale, {
    seed: seed + 15485863, octaves: 4, persistence: 0.55, lacunarity: 2.03,
  });
  const coverage = clamp01(mountainCoverage);
  const mask = smooth01((range - (coverage - 0.14)) / 0.28);
  if (mask <= 0) return 0;
  const ridgeNoise = fbm2(
    x / (safeScale * 0.19), z / (safeScale * 0.19),
    { seed: seed + 32452843, octaves: 5, persistence: 0.52, lacunarity: 2.07 },
  );
  const ridge = clamp01(1 - Math.abs(2 * ridgeNoise - 1));
  const erosion = fbm2(
    x / (safeScale * 0.055), z / (safeScale * 0.055),
    { seed: seed + 49979687, octaves: 3, persistence: 0.58, lacunarity: 2.11 },
  );
  const profile = Math.pow(ridge, 2.4);
  return mountainHeight * mask * (0.18 + 0.82 * profile)
    * (0.82 + (erosion - 0.5) * 0.36);
}

export function generateHeightmap({
  width = 257,
  height = width,
  seed = 1,
  worldSize = 1024,
  amplitude = 32,
  baseHeight = 0,
  scale = 240,
  octaves = 5,
  persistence = 0.5,
  lacunarity = 2,
  mountainHeight = 48,
  mountainScale = 720,
  mountainCoverage = 0.52,
} = {}) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2) {
    throw new RangeError('Heightmap width and height must be integers of at least 2.');
  }
  const data = new Float32Array(width * height);
  for (let z = 0; z < height; z++) {
    for (let x = 0; x < width; x++) {
      const worldX = (x / (width - 1) - 0.5) * worldSize;
      const worldZ = (z / (height - 1) - 0.5) * worldSize;
      data[z * width + x] = sampleProceduralHeight(worldX, worldZ, {
        seed, amplitude, baseHeight, scale, octaves, persistence, lacunarity,
        mountainHeight, mountainScale, mountainCoverage,
      });
    }
  }
  return {
    width, height, data, worldSize, seed,
    min: data.reduce((value, sample) => Math.min(value, sample), Infinity),
    max: data.reduce((value, sample) => Math.max(value, sample), -Infinity),
  };
}

export function sampleProceduralHeight(x, z, {
  seed = 1,
  amplitude = 32,
  baseHeight = 0,
  scale = 240,
  octaves = 5,
  persistence = 0.5,
  lacunarity = 2,
  mountainHeight = 48,
  mountainScale = 720,
  mountainCoverage = 0.52,
} = {}) {
  const safeScale = Math.max(1, scale);
  const continental = fbm2(x / safeScale, z / safeScale, {
    seed, octaves, persistence, lacunarity,
  });
  const detail = fbm2(x / (safeScale * 0.19), z / (safeScale * 0.19), {
    seed: seed + 7919, octaves: 3, persistence: 0.55, lacunarity: 2.03,
  });
  const ridge = 1 - Math.abs(2 * fbm2(
    x / (safeScale * 0.47), z / (safeScale * 0.47),
    { seed: seed + 104729, octaves: 3, persistence: 0.5, lacunarity: 2 },
  ) - 1);
  const rollingHills = baseHeight + amplitude * (
    (continental - 0.48) * 1.25 + (detail - 0.5) * 0.16 + (ridge - 0.5) * 0.12
  );
  return rollingHills + sampleMountainHeight(x, z, {
    seed, mountainHeight, mountainScale, mountainCoverage,
  });
}

export class Heightfield {
  constructor(options = {}) {
    this.options = { ...options };
    this.heightmap = options.heightmap || null;
    if (this.heightmap) {
      const { width, height, data } = this.heightmap;
      if (width < 2 || height < 2 || data?.length !== width * height) {
        throw new TypeError('Invalid heightmap dimensions or data.');
      }
    }
  }

  sampleHeight(x, z) {
    const map = this.heightmap;
    if (!map) return sampleProceduralHeight(x, z, this.options);
    const worldSize = map.worldSize || this.options.worldSize || 1024;
    const u = clamp01(x / worldSize + 0.5) * (map.width - 1);
    const v = clamp01(z / worldSize + 0.5) * (map.height - 1);
    const x0 = Math.floor(u);
    const z0 = Math.floor(v);
    const x1 = Math.min(map.width - 1, x0 + 1);
    const z1 = Math.min(map.height - 1, z0 + 1);
    const tx = u - x0;
    const tz = v - z0;
    const a = map.data[z0 * map.width + x0];
    const b = map.data[z0 * map.width + x1];
    const c = map.data[z1 * map.width + x0];
    const d = map.data[z1 * map.width + x1];
    return lerp(lerp(a, b, tx), lerp(c, d, tx), tz);
  }

  getHeight(x, z) {
    return this.sampleHeight(x, z);
  }

  sampleNormal(x, z, epsilon = 0.75) {
    const left = this.sampleHeight(x - epsilon, z);
    const right = this.sampleHeight(x + epsilon, z);
    const down = this.sampleHeight(x, z - epsilon);
    const up = this.sampleHeight(x, z + epsilon);
    const nx = left - right;
    const ny = 2 * epsilon;
    const nz = down - up;
    const length = Math.hypot(nx, ny, nz) || 1;
    return { x: nx / length, y: ny / length, z: nz / length };
  }
}

// Local helper keeps this module completely independent of Three.js.
function clamp01(value) {
  return Math.max(0, Math.min(1, value));
}
