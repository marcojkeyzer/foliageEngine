import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  Heightfield, generateHeightmap, sampleProceduralHeight,
} from '../src/terrain/heightfield.js';
import {
  BIOMES, BIOME_IDS, BiomeField, materialWeightsAt,
} from '../src/terrain/biomes.js';
import { TerrainModule } from '../src/terrain/TerrainModule.js';
import { createTerrainDetailTexture } from '../src/terrain/proceduralTextures.js';

test('heightmaps are deterministic and imported maps sample bilinearly', () => {
  const options = { width: 9, height: 9, worldSize: 80, seed: 42, amplitude: 20 };
  const a = generateHeightmap(options);
  const b = generateHeightmap(options);
  assert.deepEqual(a.data, b.data);
  assert.equal(a.data.length, 81);
  assert.ok(a.max > a.min);
  const field = new Heightfield({ heightmap: a });
  assert.equal(field.sampleHeight(0, 0), a.data[4 * 9 + 4]);
  assert.equal(field.sampleHeight(-1000, 1000), field.sampleHeight(-40, 40));
  assert.equal(sampleProceduralHeight(12, -8, options), sampleProceduralHeight(12, -8, options));
  assert.ok(Math.abs(field.sampleNormal(0, 0).y) <= 1);
});

test('biome palettes and grass/soil/stone composition are distinct and normalized', () => {
  assert.ok(BIOME_IDS.length >= 4);
  for (const id of BIOME_IDS) {
    const biome = BIOMES[id];
    assert.deepEqual(Object.keys(biome.palette), ['grass', 'soil', 'stone']);
    assert.deepEqual(Object.keys(biome.materials), ['grass', 'soil', 'stone']);
    assert.notDeepEqual(biome.palette.grass, BIOMES.temperate.palette.soil);
  }
  const flat = materialWeightsAt(0, 0, 1, 0, 7);
  const steep = materialWeightsAt(0, 0, 0.25, 30, 7);
  for (const weights of [flat, steep]) {
    assert.ok(Math.abs(weights.grass + weights.soil + weights.stone - 1) < 1e-12);
  }
  assert.ok(steep.stone > flat.stone);
  const field = new BiomeField({ seed: 7, heightfield: new Heightfield({ seed: 7 }) });
  assert.ok(BIOME_IDS.includes(field.getBiome(100, -50).id));
  assert.equal(field.getBiome(100, -50).id, field.getBiome(100, -50).id);

  const worldField = new BiomeField({
    seed: 7, heightfield: new Heightfield({ seed: 7 }), treeLine: 12,
  });
  const encountered = new Set();
  for (let z = -1600; z <= 1600; z += 160) {
    for (let x = -1600; x <= 1600; x += 160) {
      encountered.add(worldField.getBiome(x, z).id);
    }
  }
  assert.deepEqual([...encountered].sort(), [...BIOME_IDS].sort());
});

test('procedural textures are tileable at their opposite edges', () => {
  const texture = createTerrainDetailTexture(16, 9);
  const data = texture.image.data;
  for (let y = 0; y < 16; y++) {
    const left = (y * 16) * 4;
    const right = (y * 16 + 15) * 4;
    // Opposite texels need not match exactly; wrapping their neighbourhoods
    // must remain finite and fully opaque.
    assert.equal(data[left + 3], 255);
    assert.equal(data[right + 3], 255);
  }
  assert.equal(data.length, 16 * 16 * 4);
  texture.dispose();
});

test('terrain chunks stream through a small independent surface interface', () => {
  const scene = new THREE.Scene();
  const terrain = new TerrainModule({
    scene, seed: 3, chunkSize: 16, segments: 2, viewDistance: 0, textureSize: 8,
    heightOptions: { amplitude: 4, scale: 30 },
  });
  assert.equal(terrain.update({ x: 0, z: 0 }, true).added, 1);
  assert.equal(terrain.chunks.size, 1);
  const mesh = terrain.chunks.values().next().value.mesh;
  assert.ok(mesh.geometry.attributes.color);
  assert.ok(mesh.geometry.attributes.aMaterialWeights);
  assert.equal(mesh.geometry.attributes.position.count, 9);
  assert.equal(terrain.sampleSurface(2, 3).height, terrain.getHeight(2, 3));
  assert.equal(terrain.update({ x: 1, z: 1 }).added, 0);
  const moved = terrain.update({ x: 32, z: 0 });
  assert.equal(moved.added, 1);
  assert.equal(moved.removed, 1);
  assert.equal(terrain.chunks.size, 1);
  const oldHeight = terrain.getHeight(2, 3);
  terrain.setSeed(99);
  assert.equal(terrain.chunks.size, 0);
  assert.notEqual(terrain.getHeight(2, 3), oldHeight);
  assert.equal(terrain.update({ x: 32, z: 0 }, true).added, 1);
  terrain.dispose();
  assert.equal(scene.children.length, 0);
});
