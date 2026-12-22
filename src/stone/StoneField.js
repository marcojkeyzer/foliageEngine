import * as THREE from 'three';
import {
  generateBoulder, createStoneTextures, createBoulderMaterial,
} from './generator.js';
import { DEFAULT_STONE_RULES, sampleStoneChunk } from './spawnRules.js';

/** Infinite deterministic boulder chunks rendered with six instanced draws. */
export class StoneField {
  constructor({
    scene = null,
    terrain,
    seed = 1,
    rules = {},
    variantCount = null,
    detail = 6,
    textureSize = 128,
  } = {}) {
    if (!terrain?.sampleSurface) {
      throw new TypeError('StoneField requires a terrain.sampleSurface(x, z) interface.');
    }
    this.terrain = terrain;
    this.seed = seed;
    this.rules = {
      ...DEFAULT_STONE_RULES,
      ...rules,
      biomes: { ...DEFAULT_STONE_RULES.biomes, ...rules.biomes },
    };
    this.variantCount = Math.max(1, Math.floor(
      variantCount ?? this.rules.variantCount ?? 6
    ));
    this.rules.variantCount = this.variantCount;
    this.detail = detail;
    this.textureSize = textureSize;
    this.group = new THREE.Group();
    this.group.name = 'procedural-boulders';
    scene?.add(this.group);
    this.chunks = new Map();
    this.lastChunk = { x: Infinity, z: Infinity };
    this.revision = 0;
    this.meshes = [];
    this.assets = [];
    this.dummy = new THREE.Object3D();
    this._createAssets();
  }

  _createAssets() {
    for (const asset of this.assets) asset.dispose();
    this.assets = [];
    for (let index = 0; index < this.variantCount; index++) {
      const seed = this.seed * 31 + index * 997;
      const geometry = generateBoulder({
        seed,
        detail: this.detail,
        roughness: 0.20 + (index % 3) * 0.035,
        flatten: 0.62 + (index % 4) * 0.08,
      });
      const textures = createStoneTextures({ seed: seed + 101, size: this.textureSize });
      const material = createBoulderMaterial(textures);
      this.assets.push({
        geometry,
        material,
        textures,
        dispose() {
          geometry.dispose();
          material.dispose();
          textures.dispose();
        },
      });
    }
  }

  _clearMeshes() {
    for (const mesh of this.meshes) {
      mesh.removeFromParent();
      // Instance buffers are chunk-owned; geometry and materials are shared.
      mesh.dispose();
    }
    this.meshes = [];
  }

  _rebuildInstances() {
    this._clearMeshes();
    const groups = Array.from({ length: this.variantCount }, () => []);
    for (const placement of this.getPlacements()) {
      groups[placement.variant % this.variantCount].push(placement);
    }
    for (let variant = 0; variant < groups.length; variant++) {
      const placements = groups[variant];
      if (!placements.length) continue;
      const asset = this.assets[variant];
      const mesh = new THREE.InstancedMesh(asset.geometry, asset.material, placements.length);
      mesh.name = `boulder-variant-${variant}`;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      for (let index = 0; index < placements.length; index++) {
        const placement = placements[index];
        this.dummy.position.set(
          placement.position.x, placement.position.y, placement.position.z
        );
        this.dummy.rotation.set(
          placement.tiltX || 0, placement.yaw || 0, placement.tiltZ || 0
        );
        this.dummy.scale.set(
          placement.scale * placement.stretch.x,
          placement.scale * placement.stretch.y,
          placement.scale * placement.stretch.z
        );
        this.dummy.updateMatrix();
        mesh.setMatrixAt(index, this.dummy.matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
      this.group.add(mesh);
      this.meshes.push(mesh);
    }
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
      this.chunks.set(key, sampleStoneChunk(x, z, {
        rules: this.rules,
        terrain: this.terrain,
        seed: this.seed,
      }));
      changed = true;
    }
    if (changed) {
      this.revision++;
      this._rebuildInstances();
    }
    return changed;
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
    this._rebuildInstances();
  }

  setSeed(seed) {
    this.seed = seed;
    this.chunks.clear();
    this.lastChunk = { x: Infinity, z: Infinity };
    this.revision++;
    this._createAssets();
    this._rebuildInstances();
  }

  getPlacements() {
    const placements = [];
    for (const key of [...this.chunks.keys()].sort()) {
      placements.push(...this.chunks.get(key));
    }
    return placements;
  }

  getStats() {
    return {
      chunks: this.chunks.size,
      boulders: this.getPlacements().length,
      variants: this.variantCount,
      drawCalls: this.meshes.length,
      revision: this.revision,
    };
  }

  dispose() {
    this._clearMeshes();
    for (const asset of this.assets) asset.dispose();
    this.assets = [];
    this.chunks.clear();
    this.group.removeFromParent();
  }
}
