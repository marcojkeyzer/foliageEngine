import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32 } from '../textures.js';
import { fbm2, noise2 } from '../terrain/heightfield.js';

const clamp01 = (value) => Math.max(0, Math.min(1, value));

/**
 * A seamless, deformed icosahedron with mineral colour variation and a seated
 * base. Shared vertices are displaced by position, so the shell cannot crack.
 */
export function generateBoulder({
  seed = 1,
  detail = 6,
  roughness = 0.24,
  flatten = 0.72,
} = {}) {
  const random = mulberry32(seed);
  const offset = random() * 200;
  const safeDetail = THREE.MathUtils.clamp(Math.floor(detail), 0, 6);
  const safeRoughness = THREE.MathUtils.clamp(roughness, 0.05, 0.8);
  const safeFlatten = THREE.MathUtils.clamp(flatten, 0.35, 1);
  let geometry = new THREE.IcosahedronGeometry(1, safeDetail);
  geometry = mergeVertices(geometry);
  const positions = geometry.attributes.position;
  const colors = new Float32Array(positions.count * 3);
  const vertex = new THREE.Vector3();
  const normal = new THREE.Vector3();

  for (let index = 0; index < positions.count; index++) {
    vertex.fromBufferAttribute(positions, index);
    normal.copy(vertex).normalize();
    const broad = noise2(
      normal.x * 1.8 + normal.z * 0.31 + offset,
      normal.y * 1.8 - normal.z * 0.27 + offset,
      seed + 11,
    );
    const medium = noise2(
      normal.x * 5.2 - normal.z * 0.41 + offset,
      normal.y * 5.2 + normal.z * 0.37 + offset,
      seed + 29,
    );
    const fine = noise2(
      normal.x * 17 + normal.z * 0.13,
      normal.y * 17 - normal.z * 0.19,
      seed + 47,
    );
    const strata = Math.sin(normal.y * 22 + broad * 4) * 0.035;
    const displacement = 1
      + (broad - 0.5) * safeRoughness * 2
      + (medium - 0.5) * safeRoughness * 0.8
      + (fine - 0.5) * 0.035
      + strata;
    vertex.copy(normal).multiplyScalar(displacement);
    vertex.x *= 1 + (medium - 0.5) * 0.22;
    vertex.y *= safeFlatten;
    vertex.z *= 0.88 + (broad - 0.5) * 0.28;
    const bottom = -safeFlatten * 0.58;
    if (vertex.y < bottom) vertex.y = bottom + (vertex.y - bottom) * 0.18;
    positions.setXYZ(index, vertex.x, vertex.y, vertex.z);

    const mineral = noise2(
      normal.x * 9 + normal.z * 0.7,
      normal.y * 9 - normal.z * 0.4,
      seed + 71,
    );
    const moss = clamp01((normal.y - 0.35) * 1.4) * clamp01((medium - 0.42) * 2.4);
    const grey = 0.42 + (mineral - 0.5) * 0.18 + (fine - 0.5) * 0.05;
    colors[index * 3] = grey * 1.04 + moss * 0.02;
    colors[index * 3 + 1] = grey * 1.02 + moss * 0.12;
    colors[index * 3 + 2] = grey * 0.96 + moss * 0.03;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  positions.needsUpdate = true;
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

/** Tileable mineral colour, height, and roughness textures; no image assets. */
export function createStoneTextures({ seed = 1, size = 128 } = {}) {
  const resolution = THREE.MathUtils.clamp(Math.floor(size), 16, 512);
  const colorData = new Uint8Array(resolution * resolution * 4);
  const bumpData = new Uint8Array(resolution * resolution * 4);
  const roughnessData = new Uint8Array(resolution * resolution * 4);
  for (let y = 0; y < resolution; y++) {
    for (let x = 0; x < resolution; x++) {
      const u = x / resolution;
      const v = y / resolution;
      const broad = fbm2(u * 6, v * 6, {
        seed, octaves: 5, persistence: 0.55, lacunarity: 2.05,
      });
      const grain = noise2(u * 95, v * 95, seed + 101);
      const crackNoise = Math.abs(noise2(u * 13, v * 13, seed + 202) - 0.5);
      const fissure = 1 - clamp01(crackNoise / 0.02);
      const mineral = noise2(u * 23, v * 23, seed + 303);
      const value = clamp01(
        0.50 + (broad - 0.5) * 0.52 + (grain - 0.5) * 0.18 - fissure * 0.12
      );
      const index = (y * resolution + x) * 4;
      colorData[index] = Math.round(255 * clamp01(value * (1.04 + (mineral - 0.5) * 0.08)));
      colorData[index + 1] = Math.round(255 * clamp01(value * 1.01));
      colorData[index + 2] = Math.round(255 * clamp01(value * (0.95 + (mineral - 0.5) * 0.06)));
      colorData[index + 3] = 255;
      const height = Math.round(255 * clamp01(broad * 0.65 + grain * 0.35 - fissure * 0.25));
      bumpData[index] = height;
      bumpData[index + 1] = height;
      bumpData[index + 2] = height;
      bumpData[index + 3] = 255;
      const rough = Math.round(255 * clamp01(0.80 + (grain - 0.5) * 0.18 + fissure * 0.10));
      roughnessData[index] = rough;
      roughnessData[index + 1] = rough;
      roughnessData[index + 2] = rough;
      roughnessData[index + 3] = 255;
    }
  }
  const makeTexture = (data, color = false) => {
    const texture = new THREE.DataTexture(
      data, resolution, resolution, THREE.RGBAFormat, THREE.UnsignedByteType
    );
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(2, 2);
    texture.magFilter = THREE.LinearFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.anisotropy = 4;
    if (color) texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;
    return texture;
  };
  const map = makeTexture(colorData, true);
  const bumpMap = makeTexture(bumpData);
  const roughnessMap = makeTexture(roughnessData);
  return {
    map,
    bumpMap,
    roughnessMap,
    dispose() {
      map.dispose();
      bumpMap.dispose();
      roughnessMap.dispose();
    },
  };
}

export function createBoulderMaterial(textures) {
  return new THREE.MeshStandardMaterial({
    map: textures.map,
    bumpMap: textures.bumpMap,
    bumpScale: 0.10,
    roughnessMap: textures.roughnessMap,
    roughness: 1,
    metalness: 0.02,
    vertexColors: true,
    envMapIntensity: 0.65,
  });
}
