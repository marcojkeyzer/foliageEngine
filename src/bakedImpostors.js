import * as THREE from 'three';
import {
  createSphericalViews,
  pitchRingCount,
  SPHERICAL_VERTEX_PARS,
} from './impostors.js';
import { createCaptureArrayTexture } from './textureCompression.js';
import { withCaptureTimeout, assertWebGLSuccess } from './captureDiagnostics.js';
import { bleedTransparentColors } from './impostorAlpha.js';

const nextFrame = () => new Promise((resolve) => {
  let settled = false;
  const finish = () => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolve();
  };
  const timer = setTimeout(finish, 50); // Hidden tabs must not stall capture forever.
  requestAnimationFrame(finish);
});
const WORLD_UP = new THREE.Vector3(0, 1, 0);
const POLE_UP = new THREE.Vector3(0, 0, -1);

function lightingSnapshot(lights, renderer) {
  const direction = (light) => light.position.clone().sub(light.target.position).normalize().toArray();
  return {
    sun: {
      direction: direction(lights.sun),
      color: lights.sun.color.toArray(),
      intensity: lights.sun.intensity,
      castShadow: lights.sun.castShadow,
    },
    fill: {
      direction: direction(lights.fill),
      color: lights.fill.color.toArray(),
      intensity: lights.fill.intensity,
    },
    hemi: {
      sky: lights.hemi.color.toArray(),
      ground: lights.hemi.groundColor.toArray(),
      intensity: lights.hemi.intensity,
    },
    ambient: {
      color: lights.ambient.color.toArray(),
      intensity: lights.ambient.intensity,
    },
    toneMapping: renderer.toneMapping,
    toneMappingExposure: renderer.toneMappingExposure,
    outputColorSpace: renderer.outputColorSpace,
    shadowMapType: renderer.shadowMap.type,
    shadow: {
      mapSize: lights.sun.shadow.mapSize.toArray(),
      bias: lights.sun.shadow.bias,
      normalBias: lights.sun.shadow.normalBias,
      radius: lights.sun.shadow.radius,
    },
  };
}

function disposeCaptureObjects(objects) {
  for (const object of objects) {
    if (!object) continue;
    object.traverse((child) => {
      for (const resource of child.userData.captureMaterials || []) resource.dispose();
    });
  }
}

/**
 * Fixed-light beauty capture. The offscreen renderer uses the same PBR
 * materials, light state, tone mapping, output color space, and shadow type as
 * the main renderer. Only one color/coverage array is retained per view.
 */
export class BakedImpostorCapture {
  constructor(mainRenderer, windUniforms, {
    tile = 256, views = 24, pitchStep = 15, alphaTest = 0.42,
    runtimeAlphaTest = 0.02, lights, compression = null, distance = null,
    selfShadows = false, stageTimeout = 120000, anisotropy = 8,
  } = {}) {
    if (!lights) throw new Error('Baked impostor capture requires the scene lighting state.');
    this.mainRenderer = mainRenderer;
    this.tile = tile;
    this.yawViews = views;
    this.pitchStep = pitchStep;
    this.pitchRings = pitchRingCount(pitchStep);
    this.alphaTest = alphaTest;
    this.runtimeAlphaTest = runtimeAlphaTest;
    this.viewDirections = createSphericalViews(views, pitchStep);
    this.views = this.viewDirections.length;
    this.lighting = lightingSnapshot(lights, mainRenderer);
    this.compression = compression;
    this.referenceDistance = distance;
    this.selfShadows = selfShadows;
    this.stageTimeout = stageTimeout;
    this.fallbacks = [];
    this.activeView = null;
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(tile, tile, false);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = mainRenderer.outputColorSpace;
    this.renderer.toneMapping = mainRenderer.toneMapping;
    this.renderer.toneMappingExposure = mainRenderer.toneMappingExposure;
    this.renderer.shadowMap.enabled = this.selfShadows && mainRenderer.shadowMap.enabled && lights.sun.castShadow;
    this.renderer.shadowMap.type = mainRenderer.shadowMap.type;
    this.scene = new THREE.Scene();
    this.anisotropy = Math.max(1, Math.min(
      anisotropy, mainRenderer.capabilities.getMaxAnisotropy()
    ));

    this.sun = new THREE.DirectionalLight();
    this.sun.castShadow = this.selfShadows && lights.sun.castShadow;
    this.sun.shadow.mapSize.fromArray(this.lighting.shadow.mapSize);
    this.sun.shadow.bias = this.lighting.shadow.bias;
    this.sun.shadow.normalBias = this.lighting.shadow.normalBias;
    this.sun.shadow.radius = this.lighting.shadow.radius;
    this.fill = new THREE.DirectionalLight();
    this.hemi = new THREE.HemisphereLight();
    this.ambient = new THREE.AmbientLight();
    this.scene.add(this.sun, this.sun.target, this.fill, this.fill.target, this.hemi, this.ambient);
  }

  _configureLights(center, radius, distance) {
    const state = this.lighting;
    const sunDirection = new THREE.Vector3().fromArray(state.sun.direction);
    this.sun.color.fromArray(state.sun.color);
    this.sun.intensity = state.sun.intensity;
    this.sun.position.copy(center).addScaledVector(sunDirection, distance);
    this.sun.target.position.copy(center);
    this.sun.target.updateMatrixWorld();
    const shadowRadius = Math.max(1, radius * 1.2);
    const shadowCamera = this.sun.shadow.camera;
    shadowCamera.left = -shadowRadius;
    shadowCamera.right = shadowRadius;
    shadowCamera.top = shadowRadius;
    shadowCamera.bottom = -shadowRadius;
    shadowCamera.near = 0.1;
    shadowCamera.far = distance + radius * 4 + 10;
    shadowCamera.updateProjectionMatrix();

    this.fill.color.fromArray(state.fill.color);
    this.fill.intensity = state.fill.intensity;
    this.fill.position.copy(center).addScaledVector(new THREE.Vector3().fromArray(state.fill.direction), distance);
    this.fill.target.position.copy(center);
    this.fill.target.updateMatrixWorld();
    this.hemi.color.fromArray(state.hemi.sky);
    this.hemi.groundColor.fromArray(state.hemi.ground);
    this.hemi.intensity = state.hemi.intensity;
    this.ambient.color.fromArray(state.ambient.color);
    this.ambient.intensity = state.ambient.intensity;
  }

  _recordFallback(stage, error) {
    this.fallbacks.push({
      view: this.activeView, stage, error, fallback: 'RGBA8 uncompressed color/coverage array',
    });
  }

  drainFallbacks() {
    return this.fallbacks.splice(0);
  }

  // Keep the same call signature as ImpostorCapture so Forest can select the
  // baker without duplicating its scheduling and cancellation logic.
  async capture(albedoObject, normalObject, box, onView, shouldCancel = () => false, onStage = null) {
    this.fallbacks.length = 0;
    onStage?.({ view: null, stage: 'frame-yield' });
    await withCaptureTimeout(nextFrame(), 'frame yield', this.stageTimeout);
    if (shouldCancel()) {
      disposeCaptureObjects([albedoObject, normalObject]);
      return null;
    }

    const center = box.getCenter(new THREE.Vector3());
    const dimensions = box.getSize(new THREE.Vector3());
    const worldSize = Math.max(dimensions.x, dimensions.y, dimensions.z) * 1.16;
    const half = worldSize * 0.5;
    const distance = this.referenceDistance ?? worldSize * 3 + 10;
    const layerBytes = this.tile * this.tile * 4;
    const albedoData = new Uint8Array(layerBytes * this.views);
    const pixels = new Uint8Array(layerBytes);
    const gl = this.renderer.getContext();
    const camera = new THREE.OrthographicCamera(-half, half, half, -half, 0.1, distance + worldSize * 4);
    this._configureLights(center, dimensions.length() * 0.5, distance);

    this.scene.add(albedoObject);
    try {
      for (let view = 0; view < this.views; view++) {
        if (shouldCancel()) return null;
        this.activeView = view;
        const direction = this.viewDirections[view].direction;
        camera.position.copy(center).addScaledVector(direction, distance);
        camera.up.copy(Math.abs(direction.y) > 0.999 ? POLE_UP : WORLD_UP);
        camera.lookAt(center);
        camera.updateMatrixWorld();

        onStage?.({ view, stage: 'render-color' });
        this.renderer.render(this.scene, camera);
        assertWebGLSuccess(gl, 'color render');
        onStage?.({ view, stage: 'readback-color' });
        gl.readPixels(0, 0, this.tile, this.tile, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        assertWebGLSuccess(gl, 'color readback');
        albedoData.set(pixels, view * layerBytes);
        onView?.(view);
        onStage?.({ view, stage: 'frame-yield' });
        await withCaptureTimeout(nextFrame(), 'frame yield', this.stageTimeout);
      }
      if (shouldCancel()) return null;
    } finally {
      this.scene.remove(albedoObject);
      disposeCaptureObjects([albedoObject, normalObject]);
    }

    onStage?.({ view: null, stage: 'edge-filter' });
    bleedTransparentColors(albedoData, this.tile, this.tile, this.views, { iterations: 3 });
    this.activeView = null;
    onStage?.({ view: null, stage: 'compression' });
    // Time out individual encoder/transcoder operations, not the whole asset:
    // high-view bakes can legitimately take several minutes in total.
    const albedoTexture = await createCaptureArrayTexture(
      albedoData, this.tile, this.views, 'foliage-baked-color-coverage',
      THREE.SRGBColorSpace, this.anisotropy, this.mainRenderer, this.compression, shouldCancel,
      (error) => this._recordFallback('compression', error), this.stageTimeout,
      (layer, total) => onStage?.({
        view: layer - 1, stage: 'compression', stageDone: layer, stageTotal: total,
      }),
      (layer, total) => {
        this.activeView = layer;
        onStage?.({ view: layer, stage: 'compression', stageDone: layer, stageTotal: total });
      }
    );
    onStage?.({ view: null, stage: 'upload' });
    if (shouldCancel()) {
      albedoTexture.dispose();
      return null;
    }
    this.mainRenderer.initTexture(albedoTexture);
    albedoTexture.image.data = null;
    onStage?.({ view: null, stage: 'complete' });
    return {
      texture: albedoTexture,
      albedoTexture,
      normalTexture: null,
      pixelData: null,
      center,
      size: worldSize,
      views: this.views,
      yawViews: this.yawViews,
      pitchStep: this.pitchStep,
      pitchRings: this.pitchRings,
      tile: this.tile,
      anisotropy: this.anisotropy,
      projection: 'orthographic',
      alphaHandling: 'coverage-preserving-edge-bleed-v1',
      fov: null,
      referenceDistance: distance,
      // Source materials have already applied their alpha test during the
      // beauty render. Only remove near-empty texels at runtime.
      alphaTest: this.runtimeAlphaTest,
      lightingMode: 'baked',
      shadowMode: this.selfShadows ? 'baked' : 'runtime',
      lighting: this.lighting,
      compression: albedoTexture.userData.compression || 'rgba8',
      normalCompression: null,
      package: null,
      packagePromise: null,
    };
  }

  dispose() {
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}

/* Color/coverage sampling shared by the beauty material and its depth pass. */
const BAKED_FRAGMENT_PARS = /* glsl */`
  uniform sampler2DArray uAlbedoMap;
  varying vec2 vImpostorUv;
  varying float vImpostorLod;
  varying float vLayerA;
  varying float vLayerB;
  varying float vLayerC;
  varying float vLayerD;
  varying float vYawBlendA;
  varying float vYawBlendB;
  varying float vPitchBlend;
  varying vec3 vWorldPosition;

  vec4 foliageBeautySample(float layer) {
    return textureLod(uAlbedoMap, vec3(vImpostorUv, layer), vImpostorLod);
  }

  vec4 foliageBeautyBlend(vec4 a, vec4 b, float blend) {
    // Coverage-safe angular blending: color may interpolate, silhouettes may
    // not. This prevents half-opacity ghosts and double-exposed leaves.
    float weightA = a.a * (1.0 - blend);
    float weightB = b.a * blend;
    float weight = max(weightA + weightB, 0.0001);
    vec3 color = (a.rgb * weightA + b.rgb * weightB) / weight;
    return vec4(color, max(a.a, b.a));
  }

  vec4 foliageBeautyGBuffer() {
    vec4 lower = foliageBeautySample(vLayerA);
    if (vYawBlendA >= 0.999) {
      lower = foliageBeautySample(vLayerB);
    } else if (vYawBlendA > 0.001) {
      lower = foliageBeautyBlend(lower, foliageBeautySample(vLayerB), vYawBlendA);
    }
    vec4 result = lower;
    if (vPitchBlend > 0.001) {
      vec4 upper = foliageBeautySample(vLayerC);
      if (vYawBlendB >= 0.999) {
        upper = foliageBeautySample(vLayerD);
      } else if (vYawBlendB > 0.001) {
        upper = foliageBeautyBlend(upper, foliageBeautySample(vLayerD), vYawBlendB);
      }
      if (vPitchBlend >= 0.999) result = upper;
      else result = foliageBeautyBlend(lower, upper, vPitchBlend);
    }
    return result;
  }
`;

function captureUniforms(capture, windUniforms) {
  return {
    uAlbedoMap: { value: capture?.albedoTexture || capture?.texture || null },
    uLocalCenter: { value: capture?.center?.clone() || new THREE.Vector3() },
    uSize: { value: capture?.size || 1 },
    uYawViews: { value: capture?.yawViews || 1 },
    uPitchStep: { value: THREE.MathUtils.degToRad(capture?.pitchStep ?? 15) },
    uPitchRings: { value: capture?.pitchRings ?? 11 },
    uAlphaTest: { value: capture?.alphaTest ?? 0.02 },
    uTileSize: { value: capture?.tile || 64 },
    uTexelsPerPixel: { value: 1 },
    uViewportHeight: { value: 1 },
    uMaxLod: { value: Math.max(0, Math.floor(Math.log2(capture?.tile || 64))) },
    uSunShadowStrength: { value: 0.65 },
    uParallelDirection: { value: new THREE.Vector3() },
    uTime: windUniforms.uTime,
    uWindStrength: { value: 0 },
  };
}

function updateCaptureUniforms(uniforms, capture) {
  if (!capture) {
    uniforms.uAlbedoMap.value = null;
    return;
  }
  uniforms.uAlbedoMap.value = capture.albedoTexture || capture.texture;
  uniforms.uLocalCenter.value.copy(capture.center);
  uniforms.uSize.value = capture.size;
  uniforms.uYawViews.value = capture.yawViews;
  uniforms.uPitchStep.value = THREE.MathUtils.degToRad(capture.pitchStep);
  uniforms.uPitchRings.value = capture.pitchRings;
  uniforms.uAlphaTest.value = capture.alphaTest;
  uniforms.uTileSize.value = capture.tile;
  uniforms.uMaxLod.value = Math.max(0, Math.floor(Math.log2(capture.tile)));
}

/** Instanced fixed-light cards. No normals or runtime light equations remain. */
export class BakedImpostorBatch {
  constructor(capture, capacity, windUniforms, {
    alphaToCoverage = false, receiveShadows = true, sharpViews = true,
  } = {}) {
    this.capture = capture;
    this.alphaToCoverage = alphaToCoverage;
    this.receiveShadows = receiveShadows;
    this.sharpViews = sharpViews;
    this.capacity = capacity;
    this.dummy = new THREE.Object3D();
    this._direction = new THREE.Vector3();
    this.geometry = new THREE.PlaneGeometry(1, 1);
    this.material = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      fog: true,
      lights: true,
      defines: {
        ...(alphaToCoverage ? { FOLIAGE_ALPHA_TO_COVERAGE: 1 } : {}),
        ...(sharpViews ? { FOLIAGE_SHARP_VIEWS: 1 } : {}),
      },
      toneMapped: false,
      // Cards always write depth. MSAA resolves edge coverage; the fallback is
      // an opaque cutout, never transparent sorting or fractional crossfades.
      transparent: false,
      premultipliedAlpha: false,
      alphaToCoverage,
      alphaHash: !alphaToCoverage,
      depthWrite: true,
      depthTest: true,
      uniforms: {
        ...THREE.UniformsUtils.merge([THREE.UniformsLib.fog, THREE.UniformsLib.lights]),
        ...captureUniforms(capture, windUniforms),
      },
      vertexShader: /* glsl */`
        #include <common>
        #include <fog_pars_vertex>
        #include <shadowmap_pars_vertex>
        ${SPHERICAL_VERTEX_PARS}
        void main() {
          vec4 mvPosition = foliageImpostorProject(position);
          gl_Position = projectionMatrix * mvPosition;
          vec3 transformedNormal = normalize(cameraPosition - vWorldPosition);
          vec4 worldPosition = vec4(vWorldPosition, 1.0);
          #include <shadowmap_vertex>
          #include <fog_vertex>
        }
      `,
      fragmentShader: /* glsl */`
        #include <common>
        #include <packing>
        #include <alphahash_pars_fragment>
        #include <fog_pars_fragment>
        #include <lights_pars_begin>
        #include <shadowmap_pars_fragment>
        #include <shadowmask_pars_fragment>
        ${BAKED_FRAGMENT_PARS}
        uniform float uAlphaTest;
        uniform float uSunShadowStrength;
        void main() {
          vec4 baked = foliageBeautyGBuffer();
          #ifdef FOLIAGE_ALPHA_TO_COVERAGE
            if (baked.a < uAlphaTest) discard;
          #else
            if (baked.a < uAlphaTest || baked.a < getAlphaHashThreshold(vWorldPosition)) discard;
          #endif
          float shadowMask = getShadowMask();
          gl_FragColor = vec4(baked.rgb * mix(1.0, shadowMask, uSunShadowStrength), baked.a);
          #ifndef FOLIAGE_ALPHA_TO_COVERAGE
            gl_FragColor.a = 1.0;
          #endif
          // Beauty captures are already tone-mapped. Alpha-to-coverage (or the
          // opaque fallback) preserves edges without blending overlap order.
          #include <colorspace_fragment>
          #include <fog_fragment>
        }
      `,
    });

    this.depthUniforms = captureUniforms(capture, windUniforms);
    this.depthMaterial = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      alphaTest: 0,
      side: THREE.DoubleSide,
    });
    this.depthMaterial.defines = {
      ...(sharpViews ? { FOLIAGE_SHARP_VIEWS: 1 } : {}),
    };
    this.depthMaterial.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.depthUniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${SPHERICAL_VERTEX_PARS}`)
        .replace('#include <project_vertex>', `
          vec4 mvPosition = foliageImpostorProject(position);
          gl_Position = projectionMatrix * mvPosition;
        `);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\n${BAKED_FRAGMENT_PARS}`)
        .replace('#include <map_fragment>', /* glsl */`
          float impostorAlpha = foliageBeautyGBuffer().a;
          float shadowHash = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
          if (impostorAlpha < shadowHash) discard;
          diffuseColor.a = 1.0;
        `);
    };
    this.depthMaterial.customProgramCacheKey = () => (
      `foliage-baked-beauty-depth-v2-${this.sharpViews ? 'sharp' : 'coverage'}`
    );

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, Math.max(1, capacity));
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = !!capture && capture.shadowMode === 'runtime' && this.receiveShadows;
    this.mesh.customDepthMaterial = this.depthMaterial;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
  }

  setResolution({ viewportHeight, texelsPerPixel }) {
    for (const uniforms of [this.material.uniforms, this.depthUniforms]) {
      uniforms.uViewportHeight.value = viewportHeight;
      uniforms.uTexelsPerPixel.value = texelsPerPixel;
    }
  }

  setSharpViews(sharp) {
    this.sharpViews = sharp;
    this.material.defines ||= {};
    this.depthMaterial.defines ||= {};
    if (sharp) {
      this.material.defines.FOLIAGE_SHARP_VIEWS = 1;
      this.depthMaterial.defines.FOLIAGE_SHARP_VIEWS = 1;
    } else {
      delete this.material.defines.FOLIAGE_SHARP_VIEWS;
      delete this.depthMaterial.defines.FOLIAGE_SHARP_VIEWS;
    }
    this.material.needsUpdate = true;
    this.depthMaterial.needsUpdate = true;
  }

  setCapture(capture) {
    this.capture = capture;
    updateCaptureUniforms(this.material.uniforms, capture);
    updateCaptureUniforms(this.depthUniforms, capture);
    this.mesh.receiveShadow = !!capture && capture.shadowMode === 'runtime' && this.receiveShadows;
    if (!capture) this.mesh.visible = false;
  }

  setLighting(lights) {
    // Only the coverage-shadow lookup follows the sun. Color is immutable
    // until the asset is baked again.
    this._direction.copy(lights.sun.position).sub(lights.sun.target.position).normalize();
    this.depthUniforms.uParallelDirection.value.copy(this._direction);
    const total = lights.sun.intensity + lights.fill.intensity
      + lights.hemi.intensity + lights.ambient.intensity;
    this.material.uniforms.uSunShadowStrength.value = total > 0
      ? lights.sun.intensity / total
      : 0;
  }

  setLightDirection(direction) {
    this.depthUniforms.uParallelDirection.value.copy(direction);
  }

  setShadowsEnabled(enabled) {
    this.mesh.castShadow = enabled;
    this.mesh.receiveShadow = this.receiveShadows && this.capture?.shadowMode === 'runtime';
  }

  setItems(items) {
    const count = Math.min(items.length, this.capacity);
    let unchanged = this._items?.length === count;
    for (let i = 0; unchanged && i < count; i++) {
      unchanged = items[i] === this._items[i];
    }
    if (!unchanged) {
      for (let i = 0; i < count; i++) {
        const item = items[i];
        this.dummy.position.copy(item.position);
        this.dummy.rotation.set(0, item.yaw, 0);
        this.dummy.scale.setScalar(item.scale);
        this.dummy.updateMatrix();
        this.mesh.setMatrixAt(i, this.dummy.matrix);
      }
      this._items = items.slice(0, count);
      this.mesh.instanceMatrix.needsUpdate = true;
    }
    this.mesh.count = count;
    this.mesh.visible = count > 0 && !!this.capture?.albedoTexture;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
    this.depthMaterial.dispose();
  }
}
