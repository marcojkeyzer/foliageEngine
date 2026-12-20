import * as THREE from 'three';
import { generateTree } from './tree.js';
import { createBarkTextures, createLeafTexture } from './textures.js';
import { applyWind, windUniforms } from './wind.js';

/* One leaf geometry is shared by every tree and every LOD clone. */
const leafGeometry = new THREE.PlaneGeometry(1, 1, 2, 3);
leafGeometry.translate(0, 0.5, 0);
{
  const p = leafGeometry.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    p.setZ(i, 0.16 * Math.abs(x) - 0.10 * y * y);
  }
  leafGeometry.computeVertexNormals();
}

export function createTextureCache() {
  const bark = new Map();
  const leaf = new Map();
  const disposeBark = (t) => { t.map.dispose(); t.normalMap.dispose(); t.roughnessMap.dispose(); };
  return {
    bark(seed, options = {}) {
      if (!bark.has(seed)) bark.set(seed, createBarkTextures(512, seed, options));
      return bark.get(seed);
    },
    leaf(seed, options = {}) {
      if (!leaf.has(seed)) leaf.set(seed, createLeafTexture(256, seed + 1, options));
      return leaf.get(seed);
    },
    retain(seeds) {
      for (const [seed, texture] of bark) {
        if (!seeds.has(seed)) { disposeBark(texture); bark.delete(seed); }
      }
      for (const [seed, texture] of leaf) {
        if (!seeds.has(seed)) { texture.dispose(); leaf.delete(seed); }
      }
    },
    dispose() {
      for (const t of bark.values()) disposeBark(t);
      for (const t of leaf.values()) t.dispose();
      bark.clear(); leaf.clear();
    },
  };
}

export function createTreeView(params, textures, uniforms = windUniforms, {
  alphaToCoverage = false,
} = {}) {
  const { branchGeometry, leaves } = generateTree(params);
  const bakedYaw = params.bakedYaw || 0;
  if (bakedYaw !== 0) {
    const axis = new THREE.Vector3(0, 1, 0);
    const rotation = new THREE.Quaternion().setFromAxisAngle(axis, bakedYaw);
    branchGeometry.rotateY(bakedYaw);
    for (const leaf of leaves) {
      leaf.position.applyAxisAngle(axis, bakedYaw);
      leaf.quaternion.premultiply(rotation);
    }
  }
  branchGeometry.computeBoundingBox();
  branchGeometry.computeBoundingSphere();
  const box = branchGeometry.boundingBox.clone();
  box.expandByScalar(params.leafSize * 3);

  const group = new THREE.Group();
  const bark = textures.bark(params.seed, params);
  const barkMaterial = new THREE.MeshStandardMaterial({
    map: bark.map,
    normalMap: bark.normalMap,
    roughnessMap: bark.roughnessMap,
    roughness: 1.0,
    metalness: 0.0,
    normalScale: new THREE.Vector2(1.4, 1.4),
  });
  const branches = new THREE.Mesh(branchGeometry, barkMaterial);
  branches.castShadow = true;
  branches.receiveShadow = true;
  group.add(branches);

  const leafTexture = textures.leaf(params.seed, {
    ...params,
    leafShape: params.leafShape || (params.growthStyle === 'conifer' ? 'needle' : 'broad'),
  });
  // A fixed 0.42 cutoff erodes minified leaf mipmaps until distant crowns
  // lose most of their leaves. MSAA alpha-to-coverage retains their filtered
  // coverage; the scale-aware alpha hash is the opaque, non-MSAA fallback.
  // Both paths keep depth writes and avoid transparent leaf sorting.
  const leafMaterial = new THREE.MeshStandardMaterial({
    map: leafTexture,
    alphaTest: alphaToCoverage ? 0.02 : 0,
    alphaToCoverage,
    alphaHash: !alphaToCoverage,
    side: THREE.DoubleSide,
    roughness: 0.62,
    metalness: 0.0,
    transparent: false,
    depthWrite: true,
  });
  leafMaterial.emissive = new THREE.Color(params.emissive || 0x35521f);
  leafMaterial.emissiveMap = leafTexture;
  leafMaterial.emissiveIntensity = params.emissiveIntensity ?? 0.4;
  applyWind(leafMaterial, uniforms);

  const leafDepthMaterial = new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking,
    map: leafTexture,
    // Shadow maps have no MSAA coverage resolve. Hashing filtered alpha keeps
    // shadow density consistent instead of applying the old distance-eroding
    // 0.42 cutoff. The color pass remains deterministic with MSAA above.
    alphaTest: 0,
    alphaHash: true,
  });
  applyWind(leafDepthMaterial, uniforms);

  const leafMesh = new THREE.InstancedMesh(leafGeometry, leafMaterial, leaves.length);
  leafMesh.castShadow = true;
  leafMesh.receiveShadow = true;
  leafMesh.customDepthMaterial = leafDepthMaterial;
  leafMesh.frustumCulled = false;

  const dummy = new THREE.Object3D();
  for (let i = 0; i < leaves.length; i++) {
    const leaf = leaves[i];
    dummy.position.copy(leaf.position);
    dummy.quaternion.copy(leaf.quaternion);
    dummy.scale.set(
      leaf.scale * (params.leafWidth ?? 1),
      leaf.scale * (params.leafLength ?? 1.5),
      leaf.scale,
    );
    dummy.updateMatrix();
    leafMesh.setMatrixAt(i, dummy.matrix);
    leafMesh.setColorAt(i, leaf.color);
  }
  leafMesh.instanceMatrix.needsUpdate = true;
  if (leafMesh.instanceColor) leafMesh.instanceColor.needsUpdate = true;
  group.add(leafMesh);

  group.userData.leafCount = leaves.length;
  group.userData.fullDensity = true;
  return {
    group, box, branchGeometry, branches, leafMesh, leafCount: leaves.length,
    params: { ...params },
    dispose() {
      group.removeFromParent();
      branchGeometry.dispose();
      barkMaterial.dispose();
      leafMaterial.dispose();
      leafDepthMaterial.dispose();
    },
  };
}

/* Unlit albedo + coverage. The leaf/branch mask is encoded in normal length. */
function createCaptureAlbedoMaterial(map, alphaTest, side) {
  return new THREE.ShaderMaterial({
    side,
    toneMapped: false,
    alphaToCoverage: true,
    uniforms: {
      map: { value: map },
      uAlphaTest: { value: alphaTest },
    },
    vertexShader: /* glsl */`
      varying vec2 vCaptureUv;
      varying vec3 vCaptureColor;
      void main() {
        vCaptureUv = uv;
        #ifdef USE_INSTANCING_COLOR
          vCaptureColor = instanceColor;
        #else
          vCaptureColor = vec3(1.0);
        #endif
        vec4 mvPosition = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          mvPosition = instanceMatrix * mvPosition;
        #endif
        mvPosition = modelViewMatrix * mvPosition;
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: /* glsl */`
      #include <common>
      uniform sampler2D map;
      uniform float uAlphaTest;
      varying vec2 vCaptureUv;
      varying vec3 vCaptureColor;
      void main() {
        vec4 texel = texture2D(map, vCaptureUv);
        vec4 diffuseColor = vec4(texel.rgb * vCaptureColor, texel.a);
        // Match MeshStandardMaterial's coverage resolve used by the real leaves.
        #ifdef ALPHA_TO_COVERAGE
          diffuseColor.a = smoothstep(uAlphaTest, uAlphaTest + fwidth(diffuseColor.a), diffuseColor.a);
          if (diffuseColor.a == 0.0) discard;
        #else
          if (diffuseColor.a < uAlphaTest) discard;
        #endif
        gl_FragColor = diffuseColor;
        #include <colorspace_fragment>
      }
    `,
  });
}

/* World-space normals + coverage. World space means adjacent angular layers
   can be blended directly and runtime instance yaw only needs one rotation. */
function createCaptureNormalMaterial(map, alphaTest, side, mask, normalMap = null, normalScale = new THREE.Vector2(1, 1)) {
  const material = new THREE.ShaderMaterial({
    side,
    toneMapped: false,
    alphaToCoverage: true,
    uniforms: {
      map: { value: map },
      uAlphaTest: { value: alphaTest },
      uMask: { value: mask },
      normalMap: { value: normalMap },
      uNormalScale: { value: normalScale },
    },
    vertexShader: /* glsl */`
      varying vec2 vCaptureUv;
      varying vec3 vCaptureNormal;
      varying vec3 vCaptureWorldPosition;
      void main() {
        vCaptureUv = uv;
        vec3 objectNormal = normal;
        #ifdef USE_INSTANCING
          mat3 im = mat3(instanceMatrix);
          objectNormal /= vec3(dot(im[0], im[0]), dot(im[1], im[1]), dot(im[2], im[2]));
          objectNormal = im * objectNormal;
        #endif
        vCaptureNormal = normalize(mat3(modelMatrix) * objectNormal);
        vec4 worldPosition = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          worldPosition = instanceMatrix * worldPosition;
        #endif
        worldPosition = modelMatrix * worldPosition;
        vCaptureWorldPosition = worldPosition.xyz;
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: /* glsl */`
      #include <common>
      #include <packing>
      uniform sampler2D map;
      uniform float uAlphaTest;
      uniform float uMask;
      uniform sampler2D normalMap;
      uniform vec2 uNormalScale;
      varying vec2 vCaptureUv;
      varying vec3 vCaptureNormal;
      varying vec3 vCaptureWorldPosition;
      void main() {
        float coverage = 1.0;
        #ifdef USE_CAPTURE_MAP
          vec4 texel = texture2D(map, vCaptureUv);
          coverage = texel.a;
        #endif
        vec3 n = normalize(vCaptureNormal);
        #ifdef DOUBLE_SIDED
          n *= gl_FrontFacing ? 1.0 : -1.0;
        #endif
        #ifdef USE_BARK_NORMAL_MAP
          vec3 dp1 = dFdx(vCaptureWorldPosition);
          vec3 dp2 = dFdy(vCaptureWorldPosition);
          vec2 duv1 = dFdx(vCaptureUv);
          vec2 duv2 = dFdy(vCaptureUv);
          vec3 tangent = dp1 * duv2.y - dp2 * duv1.y;
          tangent = length(tangent) > 0.000001
            ? normalize(tangent) : normalize(cross(n, vec3(0.0, 0.0, 1.0)));
          vec3 bitangent = normalize(cross(n, tangent));
          vec3 mapped = texture2D(normalMap, vCaptureUv).xyz * 2.0 - 1.0;
          mapped.xy *= uNormalScale;
          n = normalize(mat3(tangent, bitangent, n) * mapped);
        #endif
        float normalScale = mix(0.5, 1.0, uMask);
        vec3 encoded = mix(vec3(0.5), n * 0.5 + 0.5, normalScale);
        vec4 diffuseColor = vec4(encoded, coverage);
        #ifdef ALPHA_TO_COVERAGE
          diffuseColor.a = smoothstep(uAlphaTest, uAlphaTest + fwidth(diffuseColor.a), diffuseColor.a);
          if (diffuseColor.a == 0.0) discard;
        #else
          if (diffuseColor.a < uAlphaTest) discard;
        #endif
        gl_FragColor = diffuseColor;
      }
    `,
  });
  if (map) material.defines.USE_CAPTURE_MAP = 1;
  if (normalMap) material.defines.USE_BARK_NORMAL_MAP = 1;
  return material;
}

/* Full-geometry clones share everything except their scene nodes. Capture
   clones get unlit G-buffer materials or unwinded PBR materials for a fixed-
   lighting beauty bake. Material clones share textures but not wind patches. */
export function cloneTreeView(asset, {
  forCapture = false, captureMode = 'albedo', alphaTest = 0.02, cull = false,
} = {}) {
  const group = new THREE.Group();
  group.userData.leafCount = asset.leafCount;
  group.userData.fullDensity = true;
  const source = asset.leafMesh;
  let branchMaterial = asset.branches.material;
  let leafMaterial = source.material;
  let depthMaterial = source.customDepthMaterial;
  let captureLeafMap = null;

  const beautyCapture = forCapture && captureMode === 'beauty';
  if (forCapture && !beautyCapture) {
    captureLeafMap = source.material.map.clone();
    // Tiny capture texels need the same filtered leaf coverage as the full
    // model. Disabling mips here aliased and eroded distant crowns in the bake.
    captureLeafMap.generateMipmaps = true;
    captureLeafMap.minFilter = THREE.LinearMipmapLinearFilter;
    captureLeafMap.anisotropy = source.material.map.anisotropy;
    captureLeafMap.needsUpdate = true;
    if (captureMode === 'normal') {
      branchMaterial = createCaptureNormalMaterial(
        null, 0, THREE.FrontSide, 0,
        asset.branches.material.normalMap, asset.branches.material.normalScale
      );
      leafMaterial = createCaptureNormalMaterial(captureLeafMap, alphaTest, THREE.DoubleSide, 1);
    } else {
      branchMaterial = createCaptureAlbedoMaterial(asset.branches.material.map, 0, THREE.FrontSide);
      leafMaterial = createCaptureAlbedoMaterial(captureLeafMap, alphaTest, THREE.DoubleSide);
    }
  } else if (beautyCapture) {
    // Material.copy() deliberately does not copy onBeforeCompile, so these
    // clones retain the complete PBR response without the animated wind patch.
    branchMaterial = asset.branches.material.clone();
    leafMaterial = source.material.clone();
    depthMaterial = source.customDepthMaterial.clone();
    captureLeafMap = source.material.map.clone();
    captureLeafMap.generateMipmaps = true;
    captureLeafMap.minFilter = THREE.LinearMipmapLinearFilter;
    captureLeafMap.anisotropy = source.material.map.anisotropy;
    captureLeafMap.needsUpdate = true;
    leafMaterial.map = captureLeafMap;
    leafMaterial.emissiveMap = captureLeafMap;
    depthMaterial.map = captureLeafMap;
    leafMaterial.alphaTest = source.material.alphaTest;
    depthMaterial.alphaTest = source.customDepthMaterial.alphaTest;
  }

  const branches = new THREE.Mesh(asset.branches.geometry, branchMaterial);
  branches.castShadow = !forCapture || beautyCapture;
  branches.receiveShadow = !forCapture || beautyCapture;
  const leaves = new THREE.InstancedMesh(source.geometry, leafMaterial, source.count);
  leaves.instanceMatrix = source.instanceMatrix;
  leaves.instanceColor = source.instanceColor;
  leaves.castShadow = !forCapture || beautyCapture;
  leaves.receiveShadow = !forCapture || beautyCapture;
  leaves.customDepthMaterial = depthMaterial;
  leaves.count = source.count; // LOD switches never thin leaf instances.
  if (cull) {
    leaves.computeBoundingSphere();
    leaves.computeBoundingBox();
    leaves.frustumCulled = true;
  } else {
    leaves.frustumCulled = false;
  }
  group.add(branches, leaves);
  if (forCapture) {
    group.userData.captureMaterials = beautyCapture
      ? [branchMaterial, leafMaterial, depthMaterial, captureLeafMap]
      : [branchMaterial, leafMaterial, captureLeafMap].filter(Boolean);
  }
  return group;
}
