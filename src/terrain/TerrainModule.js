import * as THREE from 'three';
import { Heightfield, noise2 } from './heightfield.js';
import {
  BiomeField, materialWeightsAt, surfaceColor,
} from './biomes.js';
import { createTerrainMaterial } from './proceduralTextures.js';

const chunkKey = (x, z) => `${x},${z}`;

/**
 * Streamed procedural terrain. Its public surface API is deliberately small:
 * tree spawning and the player receive height/biome samples, never terrain
 * internals. This module has no tree or impostor imports.
 */
export class TerrainModule {
  constructor({
    scene = null,
    seed = 1,
    heightfield = null,
    biomeField = null,
    chunkSize = 120,
    segments = 12,
    viewDistance = 4,
    textureSize = 128,
    heightOptions = {},
    biomeOptions = {},
  } = {}) {
    this.seed = seed;
    this.chunkSize = Math.max(8, chunkSize);
    this.segments = Math.max(1, Math.floor(segments));
    this.viewDistance = Math.max(0, Math.floor(viewDistance));
    this.heightfield = heightfield || new Heightfield({ seed, ...heightOptions });
    this.biomeOptions = {
      scale: biomeField?.scale ?? 420,
      treeLine: biomeField?.treeLine ?? 12,
      forcedBiome: biomeField?.forcedBiome ?? null,
      ...biomeOptions,
    };
    this.biomeField = biomeField || new BiomeField({
      seed, heightfield: this.heightfield, ...this.biomeOptions,
    });
    this.group = new THREE.Group();
    this.group.name = 'procedural-terrain';
    this.material = createTerrainMaterial({ seed, textureSize });
    this.chunks = new Map();
    this.revision = 0;
    this.lastChunk = { x: Infinity, z: Infinity };
    scene?.add(this.group);
  }

  getHeight(x, z) {
    return this.heightfield.sampleHeight(x, z);
  }

  getBiome(x, z, height = this.getHeight(x, z)) {
    return this.biomeField.getBiome(x, z, height);
  }

  sampleSurface(
    x, z,
    height = this.getHeight(x, z),
    normal = this.heightfield.sampleNormal(x, z)
  ) {
    const biome = this.getBiome(x, z, height);
    const materials = materialWeightsAt(x, z, normal.y, height, this.seed);
    const variation = noise2(x / 23, z / 23, this.seed + 1777);
    const normalizedVariation = Math.max(0, Math.min(1, variation));
    return {
      height, normal, biome, materials,
      color: surfaceColor(biome, materials, normalizedVariation),
    };
  }

  update(position, force = false) {
    const centerX = Math.floor(position.x / this.chunkSize);
    const centerZ = Math.floor(position.z / this.chunkSize);
    if (!force && centerX === this.lastChunk.x && centerZ === this.lastChunk.z) {
      return { added: 0, removed: 0, revision: this.revision };
    }
    this.lastChunk = { x: centerX, z: centerZ };
    const desired = new Set();
    const radiusSquared = (this.viewDistance + 0.5) ** 2;
    for (let dz = -this.viewDistance; dz <= this.viewDistance; dz++) {
      for (let dx = -this.viewDistance; dx <= this.viewDistance; dx++) {
        if (dx * dx + dz * dz > radiusSquared) continue;
        desired.add(chunkKey(centerX + dx, centerZ + dz));
      }
    }

    let removed = 0;
    for (const [key, chunk] of this.chunks) {
      if (desired.has(key)) continue;
      chunk.mesh.removeFromParent();
      chunk.mesh.geometry.dispose();
      this.chunks.delete(key);
      removed++;
    }
    let added = 0;
    for (const key of desired) {
      if (this.chunks.has(key)) continue;
      const [x, z] = key.split(',').map(Number);
      const mesh = this._createChunk(x, z);
      this.chunks.set(key, { mesh, x, z });
      this.group.add(mesh);
      added++;
    }
    if (added || removed) this.revision++;
    return { added, removed, revision: this.revision };
  }

  _createChunk(chunkX, chunkZ) {
    const segments = this.segments;
    const row = segments + 1;
    const vertexCount = row * row;
    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const colors = new Float32Array(vertexCount * 3);
    const weights = new Float32Array(vertexCount * 3);
    const uvs = new Float32Array(vertexCount * 2);
    const originX = chunkX * this.chunkSize;
    const originZ = chunkZ * this.chunkSize;
    const step = this.chunkSize / segments;
    const color = new THREE.Color();
    const heights = new Float32Array(vertexCount);
    for (let z = 0; z <= segments; z++) {
      for (let x = 0; x <= segments; x++) {
        heights[z * row + x] = this.getHeight(originX + x * step, originZ + z * step);
      }
    }

    for (let z = 0; z <= segments; z++) {
      for (let x = 0; x <= segments; x++) {
        const index = z * row + x;
        const worldX = originX + x * step;
        const worldZ = originZ + z * step;
        const height = heights[index];
        const left = x > 0 ? heights[index - 1] : this.getHeight(worldX - step, worldZ);
        const right = x < segments ? heights[index + 1] : this.getHeight(worldX + step, worldZ);
        const down = z > 0 ? heights[index - row] : this.getHeight(worldX, worldZ - step);
        const up = z < segments ? heights[index + row] : this.getHeight(worldX, worldZ + step);
        const normalLength = Math.hypot(left - right, 2 * step, down - up) || 1;
        const normal = {
          x: (left - right) / normalLength,
          y: 2 * step / normalLength,
          z: (down - up) / normalLength,
        };
        const surface = this.sampleSurface(worldX, worldZ, height, normal);
        positions[index * 3] = x * step;
        positions[index * 3 + 1] = surface.height;
        positions[index * 3 + 2] = z * step;
        normals[index * 3] = surface.normal.x;
        normals[index * 3 + 1] = surface.normal.y;
        normals[index * 3 + 2] = surface.normal.z;
        // DataTexture colour is sRGB; THREE.Color converts palette colours to
        // the linear vertex-colour space expected by MeshStandardMaterial.
        color.setRGB(...surface.color, THREE.SRGBColorSpace);
        colors[index * 3] = color.r;
        colors[index * 3 + 1] = color.g;
        colors[index * 3 + 2] = color.b;
        weights[index * 3] = surface.materials.grass;
        weights[index * 3 + 1] = surface.materials.soil;
        weights[index * 3 + 2] = surface.materials.stone;
        uvs[index * 2] = worldX / 11;
        uvs[index * 2 + 1] = worldZ / 11;
      }
    }

    const indices = new Uint32Array(segments * segments * 6);
    let offset = 0;
    for (let z = 0; z < segments; z++) {
      for (let x = 0; x < segments; x++) {
        const a = z * row + x;
        const b = a + 1;
        const c = a + row;
        const d = c + 1;
        indices[offset++] = a; indices[offset++] = c; indices[offset++] = b;
        indices[offset++] = b; indices[offset++] = c; indices[offset++] = d;
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.setAttribute('aMaterialWeights', new THREE.BufferAttribute(weights, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    const mesh = new THREE.Mesh(geometry, this.material);
    mesh.name = `terrain-chunk-${chunkX}-${chunkZ}`;
    mesh.position.set(originX, 0, originZ);
    mesh.receiveShadow = true;
    mesh.userData.terrainChunk = { x: chunkX, z: chunkZ };
    return mesh;
  }

  setViewDistance(distance) {
    this.viewDistance = Math.max(0, Math.floor(distance));
    this.lastChunk.x = Infinity;
  }

  setHeightOptions(options = {}) {
    const heightOptions = { ...this.heightfield.options, ...options, seed: this.seed };
    delete heightOptions.heightmap;
    this.heightfield = new Heightfield(heightOptions);
    this.biomeField = new BiomeField({
      seed: this.seed,
      heightfield: this.heightfield,
      ...this.biomeOptions,
    });
    for (const { mesh } of this.chunks.values()) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
    }
    this.chunks.clear();
    this.lastChunk = { x: Infinity, z: Infinity };
    this.revision++;
  }

  setBiomeOptions(options = {}) {
    this.biomeOptions = { ...this.biomeOptions, ...options };
    this.biomeField = new BiomeField({
      seed: this.seed,
      heightfield: this.heightfield,
      ...this.biomeOptions,
    });
    for (const { mesh } of this.chunks.values()) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
    }
    this.chunks.clear();
    this.lastChunk = { x: Infinity, z: Infinity };
    this.revision++;
  }

  setSeed(seed) {
    this.seed = seed;
    const heightOptions = { ...this.heightfield.options, seed };
    delete heightOptions.heightmap;
    this.heightfield = new Heightfield(heightOptions);
    this.biomeField = new BiomeField({
      seed,
      heightfield: this.heightfield,
      ...this.biomeOptions,
    });
    for (const { mesh } of this.chunks.values()) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
    }
    this.chunks.clear();
    const previousMaterial = this.material;
    this.material = createTerrainMaterial({
      seed, textureSize: previousMaterial.map?.image?.width || 128,
    });
    previousMaterial.map?.dispose();
    previousMaterial.normalMap?.dispose();
    previousMaterial.dispose();
    this.lastChunk = { x: Infinity, z: Infinity };
    this.revision++;
  }

  dispose() {
    for (const { mesh } of this.chunks.values()) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
    }
    this.chunks.clear();
    this.material.map?.dispose();
    this.material.normalMap?.dispose();
    this.material.dispose();
    this.group.removeFromParent();
  }
}
