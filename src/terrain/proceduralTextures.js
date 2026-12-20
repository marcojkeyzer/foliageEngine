import * as THREE from 'three';
import { hash2 } from '../utils/hash.js';

function periodicNoise(x, y, period, seed) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const tx = x - ix;
  const ty = y - iy;
  const u = tx * tx * (3 - 2 * tx);
  const v = ty * ty * (3 - 2 * ty);
  const wrap = (value) => ((value % period) + period) % period;
  const x0 = wrap(ix); const x1 = wrap(ix + 1);
  const y0 = wrap(iy); const y1 = wrap(iy + 1);
  const a = hash2(x0, y0, seed);
  const b = hash2(x1, y0, seed);
  const c = hash2(x0, y1, seed);
  const d = hash2(x1, y1, seed);
  const top = a + (b - a) * u;
  const bottom = c + (d - c) * u;
  return top + (bottom - top) * v;
}

function periodicFbm(u, v, frequency, octaves, seed) {
  let sum = 0;
  let amplitude = 1;
  let normalizer = 0;
  let freq = frequency;
  for (let octave = 0; octave < octaves; octave++) {
    sum += periodicNoise(u * freq, v * freq, freq, seed + octave * 131) * amplitude;
    normalizer += amplitude;
    amplitude *= 0.55;
    freq *= 2;
  }
  return sum / normalizer;
}

/** Tileable neutral detail; biome colour comes from per-vertex surface palettes. */
export function createTerrainDetailTexture(size = 128, seed = 1) {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const broad = periodicFbm(u, v, 8, 4, seed);
      const fine = periodicNoise(u * 64, v * 64, 64, seed + 17);
      const value = Math.max(0, Math.min(255, Math.round(172 + broad * 65 + (fine - 0.5) * 30)));
      const index = (y * size + x) * 4;
      data[index] = value;
      data[index + 1] = value;
      data[index + 2] = value;
      data[index + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.name = 'procedural-terrain-detail';
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

export function createTerrainNormalTexture(size = 128, seed = 1, strength = 2.2) {
  const heights = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      heights[y * size + x] = periodicFbm(x / size, y / size, 16, 4, seed + 101);
    }
  }
  const data = new Uint8Array(size * size * 4);
  const sample = (x, y) => heights[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let nx = (sample(x - 1, y) - sample(x + 1, y)) * strength;
      let ny = (sample(x, y - 1) - sample(x, y + 1)) * strength;
      let nz = 1;
      const length = Math.hypot(nx, ny, nz) || 1;
      nx /= length; ny /= length; nz /= length;
      const index = (y * size + x) * 4;
      data[index] = (nx * 0.5 + 0.5) * 255;
      data[index + 1] = (ny * 0.5 + 0.5) * 255;
      data[index + 2] = (nz * 0.5 + 0.5) * 255;
      data[index + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.name = 'procedural-terrain-normal';
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

/**
 * One material/draw call per chunk. Vertex colours select each biome's grass,
 * soil, and stone palette; material weights select their distinct roughness.
 */
export function createTerrainMaterial({ seed = 1, textureSize = 128 } = {}) {
  const map = createTerrainDetailTexture(textureSize, seed);
  const normalMap = createTerrainNormalTexture(textureSize, seed);
  const material = new THREE.MeshStandardMaterial({
    map,
    normalMap,
    normalScale: new THREE.Vector2(0.55, 0.55),
    vertexColors: true,
    roughness: 1,
    metalness: 0,
  });
  material.name = 'procedural-biome-surface';
  material.userData.materialComposition = ['grass', 'soil', 'stone'];
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = `attribute vec3 aMaterialWeights;\nvarying vec3 vMaterialWeights;\n${shader.vertexShader}`;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\nvMaterialWeights = aMaterialWeights;',
    );
    shader.fragmentShader = `varying vec3 vMaterialWeights;\n${shader.fragmentShader}`;
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <roughnessmap_fragment>',
      `float roughnessFactor = dot(
        vMaterialWeights,
        vec3(0.93, 0.99, 0.80)
      );`,
    );
  };
  material.customProgramCacheKey = () => 'foliage-terrain-material-v1';
  return material;
}
