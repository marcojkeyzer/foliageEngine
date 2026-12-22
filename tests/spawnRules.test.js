import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_SPAWN_RULES, TreeSpawnStream, sampleSpawnChunk,
} from '../src/tree/spawnRules.js';
import { getVariationsForBiome, TREE_VARIATIONS } from '../src/tree/variations.js';

function flatTerrain(biome = 'temperate') {
  return {
    sampleSurface(x, z) {
      return {
        height: 2 + x * 0 + z * 0,
        normal: { x: 0, y: 1, z: 0 },
        biome: { id: biome },
      };
    },
  };
}

const rules = {
  ...DEFAULT_SPAWN_RULES,
  chunkSize: 16,
  viewDistance: 1,
  spacing: 4,
  clearingRadius: 0,
  baseProbability: 1,
};

test('global spawn grid is deterministic and seamless across chunk borders', () => {
  const terrain = flatTerrain();
  const a = sampleSpawnChunk(0, 0, { rules, terrain, seed: 19 });
  const b = sampleSpawnChunk(0, 0, { rules, terrain, seed: 19 });
  assert.deepEqual(a, b);
  assert.ok(a.length > 0);
  const right = sampleSpawnChunk(1, 0, { rules, terrain, seed: 19 });
  const ids = new Set([...a, ...right].map((placement) => placement.id));
  assert.equal(ids.size, a.length + right.length);
  for (const placement of a) {
    assert.ok(placement.position.x >= 0 && placement.position.x < 16);
    assert.ok(placement.position.z >= 0 && placement.position.z < 16);
    assert.equal(placement.position.y, 2);
  }
});

test('spawn streams add/remove chunks without changing reloaded placements', () => {
  const stream = new TreeSpawnStream({ terrain: flatTerrain(), rules, seed: 19 });
  assert.equal(stream.update({ x: 0, z: 0 }, true), true);
  const initial = stream.getPlacements();
  assert.ok(initial.length > 0);
  const revision = stream.revision;
  assert.equal(stream.update({ x: 1, z: 1 }), false);
  assert.equal(stream.revision, revision);
  stream.setSeed(20);
  stream.update({ x: 0, z: 0 }, true);
  assert.notDeepEqual(stream.getPlacements(), initial);
  stream.setSeed(19);
  stream.update({ x: 0, z: 0 }, true);
  assert.deepEqual(stream.getPlacements(), initial);
  stream.update({ x: 1000, z: 1000 });
  assert.ok(stream.getPlacements().every((placement) => (
    Math.abs(placement.position.x - 1000) < 200
    && Math.abs(placement.position.z - 1000) < 200
  )));
  stream.setRules({ baseProbability: 0 });
  stream.update({ x: 1000, z: 1000 }, true);
  assert.equal(stream.getPlacements().length, 0);
});

test('random tree rotations are opt-in and deterministic', () => {
  const terrain = flatTerrain();
  const fixed = sampleSpawnChunk(0, 0, { rules, terrain, seed: 19 });
  assert.ok(fixed.length > 0);
  assert.ok(fixed.every((placement) => placement.yaw === 0));
  const rotatingRules = { ...rules, randomRotations: true };
  const rotating = sampleSpawnChunk(0, 0, { rules: rotatingRules, terrain, seed: 19 });
  assert.ok(rotating.some((placement) => placement.yaw !== 0));
  assert.deepEqual(rotating, sampleSpawnChunk(0, 0, {
    rules: rotatingRules, terrain, seed: 19,
  }));
  assert.deepEqual(
    rotating.map((placement) => placement.position),
    fixed.map((placement) => placement.position)
  );
});

test('reduced variant counts never select unloaded species slots', () => {
  assert.equal(sampleSpawnChunk(0, 0, {
    rules, terrain: flatTerrain('wetland'), seed: 5, variantCount: 10,
  }).length, 0);
  const temperate = sampleSpawnChunk(0, 0, {
    rules, terrain: flatTerrain('temperate'), seed: 5, variantCount: 1,
  });
  assert.ok(temperate.length > 0);
  assert.ok(temperate.every((placement) => placement.variant === 0));
  const stream = new TreeSpawnStream({
    terrain: flatTerrain('wetland'), rules, seed: 5, variantCount: 14,
  });
  stream.update({ x: 0, z: 0 }, true);
  assert.ok(stream.getPlacements().length > 0);
  assert.ok(stream.getPlacements().every((placement) => (
    placement.variant === 12 || placement.variant === 13
  )));
});

test('every biome has multiple themed variations and valid spawn slots', () => {
  const biomes = new Set(TREE_VARIATIONS.map((variation) => variation.biome));
  assert.ok(biomes.size >= 4);
  for (const biome of biomes) {
    const variations = getVariationsForBiome(biome);
    assert.ok(variations.length >= 2);
    assert.deepEqual(DEFAULT_SPAWN_RULES.biomes[biome].variants, variations.map(({ index }) => index));
    const placements = sampleSpawnChunk(0, 0, {
      rules, terrain: flatTerrain(biome), seed: 5,
    });
    assert.ok(placements.every((placement) => (
      TREE_VARIATIONS[placement.variant].biome === biome
    )));
  }
});
