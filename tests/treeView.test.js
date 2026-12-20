import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { cloneTreeView } from '../src/treeView.js';

function fixture(count = 17) {
  const geometry = new THREE.PlaneGeometry(1, 1);
  const map = new THREE.Texture();
  map.generateMipmaps = true;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  const leafMaterial = new THREE.MeshStandardMaterial({
    map,
    alphaTest: 0.02,
    alphaToCoverage: true,
    side: THREE.DoubleSide,
  });
  const depthMaterial = new THREE.MeshDepthMaterial({ map, alphaTest: 0, alphaHash: true });
  const leafMesh = new THREE.InstancedMesh(geometry, leafMaterial, count);
  const matrix = new THREE.Matrix4();
  for (let i = 0; i < count; i++) leafMesh.setMatrixAt(i, matrix);
  leafMesh.customDepthMaterial = depthMaterial;
  const branchMaterial = new THREE.MeshStandardMaterial({ map });
  const branches = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), branchMaterial);
  return {
    asset: { leafMesh, branches, leafCount: count },
    dispose() {
      geometry.dispose();
      branches.geometry.dispose();
      leafMaterial.dispose();
      depthMaterial.dispose();
      branchMaterial.dispose();
      map.dispose();
    },
  };
}

function leafMesh(group) {
  return group.children.find((child) => child.isInstancedMesh);
}

function disposeClone(group) {
  for (const resource of group.userData.captureMaterials || []) resource.dispose();
}

test('full-geometry clones never thin leaf instances, including culled clones', () => {
  const { asset, dispose } = fixture(17);
  try {
    for (const cull of [false, true]) {
      const clone = cloneTreeView(asset, { cull });
      assert.equal(clone.userData.leafCount, 17);
      assert.equal(clone.userData.fullDensity, true);
      assert.equal(leafMesh(clone).count, asset.leafMesh.count);
      assert.equal(leafMesh(clone).instanceMatrix, asset.leafMesh.instanceMatrix);
      assert.equal(leafMesh(clone).material.transparent, false);
    }
  } finally {
    dispose();
  }
});

test('beauty captures retain mipmapped leaf filtering and coverage', () => {
  const { asset, dispose } = fixture(5);
  const clone = cloneTreeView(asset, { forCapture: true, captureMode: 'beauty' });
  try {
    const leaves = leafMesh(clone);
    assert.equal(leaves.count, 5);
    assert.equal(leaves.material.map.generateMipmaps, true);
    assert.equal(leaves.material.map.minFilter, THREE.LinearMipmapLinearFilter);
    assert.equal(leaves.material.alphaToCoverage, true);
    assert.equal(leaves.material.alphaTest, 0.02);
    assert.equal(leaves.customDepthMaterial.alphaTest, 0);
    assert.equal(leaves.customDepthMaterial.alphaHash, true);
  } finally {
    disposeClone(clone);
    dispose();
  }
});

test('relightable albedo and normal captures use filtered coverage-preserving materials', () => {
  const { asset, dispose } = fixture(5);
  for (const captureMode of ['albedo', 'normal']) {
    const clone = cloneTreeView(asset, {
      forCapture: true, captureMode, alphaTest: 0.02,
    });
    try {
      const leaves = leafMesh(clone);
      assert.equal(leaves.count, 5);
      assert.equal(leaves.material.alphaToCoverage, true);
      assert.equal(leaves.material.uniforms.uAlphaTest.value, 0.02);
      if (captureMode === 'albedo') {
        assert.equal(leaves.material.uniforms.map.value.generateMipmaps, true);
        assert.equal(leaves.material.uniforms.map.value.minFilter, THREE.LinearMipmapLinearFilter);
      }
    } finally {
      disposeClone(clone);
    }
  }
  dispose();
});
