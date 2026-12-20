import test from 'node:test';
import assert from 'node:assert/strict';
import { generateTree } from '../src/tree.js';
import { createVariantParams, getTreeVariation } from '../src/tree/variations.js';

test('variation params retain stable seeds and biome material palettes', () => {
  const base = { seed: 11, maxDepth: 3, leavesPerTip: 5 };
  const a = createVariantParams(base, 2);
  const b = createVariantParams(base, 2);
  assert.deepEqual(a, b);
  assert.equal(a.seed, 11 + 2 * 101);
  assert.equal(a.biome, getTreeVariation(2).biome);
  assert.ok(a.leafPalette.length >= 3);
  assert.ok(a.barkPalette.length >= 2);

  const defaults = {
    seed: 11, maxDepth: 5, leavesPerTip: 28, trunkLength: 5.4,
    trunkRadius: 0.34, branchSpread: 0.6, leafSize: 0.15,
  };
  const normal = createVariantParams(defaults, 0);
  const dense = createVariantParams({ ...defaults, leavesPerTip: 56 }, 0);
  const shallow = createVariantParams({ ...defaults, maxDepth: 3 }, 0);
  assert.equal(dense.leavesPerTip, normal.leavesPerTip * 2);
  assert.equal(shallow.maxDepth, 3);
});

test('conifer variations generate full branch and leaf geometry without thinning', () => {
  const params = {
    ...createVariantParams({ seed: 11, maxDepth: 3, leavesPerTip: 5 }, 2),
    maxDepth: 3,
    leavesPerTip: 5,
    trunkLength: 3,
  };
  const tree = generateTree(params);
  assert.equal(params.growthStyle, 'conifer');
  assert.ok(tree.branchGeometry.attributes.position.count > 100);
  assert.ok(tree.leaves.length > 20);
  assert.ok(tree.leaves.every((leaf) => leaf.color?.isColor));
  tree.branchGeometry.dispose();
});
