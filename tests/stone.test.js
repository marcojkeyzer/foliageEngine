import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  generateBoulder,
  createStoneTextures,
  createBoulderMaterial,
  sampleStoneChunk,
  StoneField,
  DEFAULT_STONE_RULES,
} from '../src/stone/index.js';

function flatTerrain(biome = 'alpine', normalY = 1) {
  return {
    sampleSurface(x, z) {
      return {
        height: 2 + x * 0 + z * 0,
        normal: { x: 0, y: normalY, z: 0 },
        biome: { id: biome },
      };
    },
  };
}

const rules = {
  ...DEFAULT_STONE_RULES,
  chunkSize: 16,
  viewDistance: 1,
  spacing: 4,
  clearingRadius: 0,
  baseProbability: 1,
  variantCount: 6,
};

test('boulder geometry is seeded, varied, finite, and textured procedurally', () => {
  const a = generateBoulder({ seed: 42, detail: 1 });
  const b = generateBoulder({ seed: 42, detail: 1 });
  const c = generateBoulder({ seed: 43, detail: 1 });
  const texturesA = createStoneTextures({ seed: 42, size: 16 });
  const texturesB = createStoneTextures({ seed: 42, size: 16 });
  const texturesC = createStoneTextures({ seed: 43, size: 16 });
  const material = createBoulderMaterial(texturesA);
  try {
    assert.deepEqual(a.attributes.position.array, b.attributes.position.array);
    assert.notDeepEqual(a.attributes.position.array, c.attributes.position.array);
    assert.deepEqual(texturesA.map.image.data, texturesB.map.image.data);
    assert.notDeepEqual(texturesA.map.image.data, texturesC.map.image.data);
    assert.equal(a.attributes.color.count, a.attributes.position.count);
    assert.ok(a.attributes.position.array.every(Number.isFinite));
    assert.ok(a.attributes.normal.array.every(Number.isFinite));
    assert.ok(a.boundingSphere.radius > 0);
    assert.equal(texturesA.map.image.data[3], 255);
    assert.equal(material.bumpMap, texturesA.bumpMap);
    assert.equal(material.roughnessMap, texturesA.roughnessMap);
    assert.equal(material.vertexColors, true);
  } finally {
    a.dispose();
    b.dispose();
    c.dispose();
    texturesA.dispose();
    texturesB.dispose();
    texturesC.dispose();
    material.dispose();
  }
});

test('stone chunks are deterministic, seamless, and slope aware', () => {
  const terrain = flatTerrain();
  const a = sampleStoneChunk(0, 0, { rules, terrain, seed: 19 });
  const b = sampleStoneChunk(0, 0, { rules, terrain, seed: 19 });
  const right = sampleStoneChunk(1, 0, { rules, terrain, seed: 19 });
  assert.deepEqual(a, b);
  assert.ok(a.length > 0);
  const ids = new Set([...a, ...right].map((placement) => placement.id));
  assert.equal(ids.size, a.length + right.length);
  for (const placement of a) {
    assert.ok(Number.isFinite(placement.position.x));
    assert.ok(Number.isFinite(placement.position.z));
    assert.ok(placement.variant >= 0 && placement.variant < 6);
    assert.ok(Math.abs(
      placement.position.y - (2 - placement.scale * placement.stretch.y * 0.18)
    ) < 1e-12);
  }
  assert.equal(sampleStoneChunk(0, 0, {
    rules, terrain: flatTerrain('alpine', 0.2), seed: 19,
  }).length, 0);
});

test('stone fields stream indefinitely without duplicate IDs or unbounded draw calls', () => {
  const scene = new THREE.Scene();
  const field = new StoneField({
    scene,
    terrain: flatTerrain(),
    seed: 7,
    detail: 0,
    textureSize: 16,
    rules: {
      chunkSize: 96,
      viewDistance: 1,
      spacing: 18,
      baseProbability: 1,
      clearingRadius: 0,
      variantCount: 6,
    },
  });
  try {
    field.update({ x: 0, z: 0 }, true);
    const initial = field.getPlacements();
    const initialIds = new Set(initial.map((placement) => placement.id));
    assert.ok(initial.length > 0);
    assert.equal(initialIds.size, initial.length);
    assert.equal(field.chunks.size, 9);
    assert.ok(field.meshes.length <= 6);

    field.update({ x: 1000, z: 1000 });
    const moved = field.getPlacements();
    const movedIds = new Set(moved.map((placement) => placement.id));
    assert.ok(moved.length > 0);
    assert.equal(movedIds.size, moved.length);
    assert.equal(field.chunks.size, 9);
    assert.ok([...movedIds].some((id) => !initialIds.has(id)));
    assert.ok([...field.chunks.keys()].every((key) => {
      const [x, z] = key.split(',').map(Number);
      return Math.abs(x - 10) <= 1 && Math.abs(z - 10) <= 1;
    }));
    assert.ok(field.meshes.length <= 6);

    field.setRules({ baseProbability: 0 });
    field.update({ x: 1000, z: 1000 }, true);
    assert.equal(field.getPlacements().length, 0);
    assert.equal(field.meshes.length, 0);
  } finally {
    field.dispose();
  }
  assert.equal(scene.children.length, 0);
});
