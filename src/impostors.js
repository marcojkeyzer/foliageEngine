import * as THREE from 'three';
import { compressArrayTexture } from './textureCompression.js';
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
const TAU = Math.PI * 2;
const WORLD_UP = new THREE.Vector3(0, 1, 0);
const POLE_UP = new THREE.Vector3(0, 0, -1);

export function pitchRingCount(pitchStep = 15) {
  return Math.max(1, Math.round(180 / pitchStep) - 1);
}

/* Bottom pole, configurable pitch rings, top pole. Poles are stored once. */
export function createSphericalViews(yawViews, pitchStep = 15) {
  const rings = pitchRingCount(pitchStep);
  const step = THREE.MathUtils.degToRad(pitchStep);
  const views = [{ direction: new THREE.Vector3(0, -1, 0), pitch: -Math.PI / 2, yaw: 0 }];
  for (let ring = 1; ring <= rings; ring++) {
    const pitch = -Math.PI / 2 + ring * step;
    const cosPitch = Math.cos(pitch);
    for (let i = 0; i < yawViews; i++) {
      const yaw = (i / yawViews) * TAU;
      views.push({
        pitch, yaw,
        direction: new THREE.Vector3(
          Math.sin(yaw) * cosPitch,
          Math.sin(pitch),
          Math.cos(yaw) * cosPitch
        ).normalize(),
      });
    }
  }
  views.push({ direction: new THREE.Vector3(0, 1, 0), pitch: Math.PI / 2, yaw: 0 });
  return views;
}

export function makeArrayTexture(data, tile, views, name, colorSpace, anisotropy) {
  const texture = new THREE.DataArrayTexture(data, tile, tile, views);
  texture.name = name;
  texture.format = THREE.RGBAFormat;
  texture.type = THREE.UnsignedByteType;
  texture.colorSpace = colorSpace;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = anisotropy;
  texture.wrapS = texture.wrapT = texture.wrapR = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}

/* ============================================================
   Albedo/mask + world-normal/coverage capture
   ============================================================ */

export class ImpostorCapture {
  constructor(mainRenderer, windUniforms, {
    tile = 256, views = 24, pitchStep = 15, alphaTest = 0.18, compression = null,
    stageTimeout = 120000, anisotropy = 8,
  } = {}) {
    this.mainRenderer = mainRenderer;
    this.tile = tile;
    this.yawViews = views;
    this.pitchStep = pitchStep;
    this.pitchRings = pitchRingCount(pitchStep);
    this.alphaTest = alphaTest;
    this.compression = compression;
    this.stageTimeout = stageTimeout;
    this.fallbacks = [];
    this.activeView = null;
    this.viewDirections = createSphericalViews(views, pitchStep);
    this.views = this.viewDirections.length;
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
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.shadowMap.enabled = false;
    this.scene = new THREE.Scene();
    this.anisotropy = Math.max(1, Math.min(
      anisotropy, mainRenderer.capabilities.getMaxAnisotropy()
    ));
  }

  _recordFallback(stage, error) {
    this.fallbacks.push({
      view: this.activeView, stage, error, fallback: 'RGBA8 uncompressed albedo/normal arrays',
    });
  }

  drainFallbacks() {
    return this.fallbacks.splice(0);
  }

  async capture(albedoObject, normalObject, box, onView, shouldCancel = () => false, onStage = null) {
    this.fallbacks.length = 0;
    // Let newly updated full geometry paint before starting background work.
    onStage?.({ view: null, stage: 'frame-yield' });
    await withCaptureTimeout(nextFrame(), 'frame yield', this.stageTimeout);
    if (shouldCancel()) {
      this._disposeObjects([albedoObject, normalObject]);
      return null;
    }

    const center = box.getCenter(new THREE.Vector3());
    const dimensions = box.getSize(new THREE.Vector3());
    const worldSize = Math.max(dimensions.x, dimensions.y, dimensions.z) * 1.16;
    const half = worldSize * 0.5;
    const distance = worldSize * 3 + 10;
    const layerBytes = this.tile * this.tile * 4;
    const albedoData = new Uint8Array(layerBytes * this.views);
    const normalData = new Uint8Array(layerBytes * this.views);
    const pixels = new Uint8Array(layerBytes);
    const gl = this.renderer.getContext();
    const camera = new THREE.OrthographicCamera(-half, half, half, -half, 0.1, distance + worldSize * 4);

    this.scene.add(albedoObject, normalObject);
    normalObject.visible = false;
    try {
      for (let view = 0; view < this.views; view++) {
        if (shouldCancel()) return null;
        this.activeView = view;
        const direction = this.viewDirections[view].direction;
        camera.position.copy(center).addScaledVector(direction, distance);
        camera.up.copy(Math.abs(direction.y) > 0.999 ? POLE_UP : WORLD_UP);
        camera.lookAt(center);
        camera.updateMatrixWorld();
        const layerOffset = view * layerBytes;

        albedoObject.visible = true;
        normalObject.visible = false;
        onStage?.({ view, stage: 'render-albedo' });
        this.renderer.render(this.scene, camera);
        assertWebGLSuccess(gl, 'albedo render');
        onStage?.({ view, stage: 'readback-albedo' });
        gl.readPixels(0, 0, this.tile, this.tile, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        assertWebGLSuccess(gl, 'albedo readback');
        albedoData.set(pixels, layerOffset);

        albedoObject.visible = false;
        normalObject.visible = true;
        onStage?.({ view, stage: 'render-normal' });
        this.renderer.render(this.scene, camera);
        assertWebGLSuccess(gl, 'normal render');
        onStage?.({ view, stage: 'readback-normal' });
        gl.readPixels(0, 0, this.tile, this.tile, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        assertWebGLSuccess(gl, 'normal readback');
        normalData.set(pixels, layerOffset);

        onView?.(view);
        onStage?.({ view, stage: 'frame-yield' });
        await withCaptureTimeout(nextFrame(), 'frame yield', this.stageTimeout);
      }
      if (shouldCancel()) return null;
    } finally {
      this.scene.remove(albedoObject, normalObject);
      this._disposeObjects([albedoObject, normalObject]);
    }

    onStage?.({ view: null, stage: 'edge-filter' });
    bleedTransparentColors(albedoData, this.tile, this.tile, this.views, { iterations: 3 });
    bleedTransparentColors(normalData, this.tile, this.tile, this.views, { iterations: 3 });
    let albedoTexture = null;
    let normalTexture = null;
    this.activeView = null;
    onStage?.({ view: null, stage: 'compression' });
    const compressionProgress = (stage) => (layer, total) => onStage?.({
      view: layer - 1, stage, stageDone: layer, stageTotal: total,
    });
    const compressionStart = (stage) => (layer, total) => {
      this.activeView = layer;
      onStage?.({ view: layer, stage, stageDone: layer, stageTotal: total });
    };
    if (this.compression) {
      try {
        albedoTexture = await compressArrayTexture(
          albedoData, this.tile, this.views, 'foliage-albedo-mask',
          THREE.SRGBColorSpace, this.anisotropy, this.mainRenderer, this.compression,
          compressionProgress('compression-albedo'), shouldCancel, this.stageTimeout,
          compressionStart('compression-albedo')
        );
        normalTexture = await compressArrayTexture(
          normalData, this.tile, this.views, 'foliage-world-normal-coverage',
          THREE.NoColorSpace, this.anisotropy, this.mainRenderer, this.compression,
          compressionProgress('compression-normal'), shouldCancel, this.stageTimeout,
          compressionStart('compression-normal')
        );
      } catch (error) {
        albedoTexture?.dispose();
        normalTexture?.dispose();
        albedoTexture = null;
        normalTexture = null;
        if (error.code === 'CAPTURE_CANCELLED') throw error;
        console.warn('Relightable texture compression failed; using RGBA8 for both arrays.', error);
        this._recordFallback('compression', error);
      }
    }
    if (!albedoTexture) {
      albedoTexture = makeArrayTexture(
        albedoData, this.tile, this.views, 'foliage-albedo-mask', THREE.SRGBColorSpace, this.anisotropy
      );
      normalTexture = makeArrayTexture(
        normalData, this.tile, this.views, 'foliage-world-normal-coverage', THREE.NoColorSpace, this.anisotropy
      );
    }
    if (shouldCancel()) {
      albedoTexture.dispose();
      normalTexture.dispose();
      return null;
    }
    // Upload once and release both CPU copies immediately. Export reads the
    // base levels back from the GPU only when the user requests a package.
    onStage?.({ view: null, stage: 'upload' });
    this.mainRenderer.initTexture(albedoTexture);
    this.mainRenderer.initTexture(normalTexture);
    albedoTexture.image.data = null;
    normalTexture.image.data = null;
    onStage?.({ view: null, stage: 'complete' });
    return {
      texture: albedoTexture, albedoTexture, normalTexture,
      pixelData: null,
      center, size: worldSize, views: this.views, yawViews: this.yawViews,
      pitchStep: this.pitchStep, pitchRings: this.pitchRings,
      tile: this.tile, alphaTest: this.alphaTest,
      anisotropy: this.anisotropy,
      lightingMode: 'relit', lighting: null,
      alphaHandling: 'coverage-preserving-edge-bleed-v1',
      compression: albedoTexture.userData.compression || 'rgba8',
      normalCompression: normalTexture.userData.compression || 'rgba8',
      package: null, packagePromise: null,
    };
  }

  _disposeObjects(objects) {
    for (const object of objects) {
      object.traverse((child) => {
        for (const resource of child.userData.captureMaterials || []) resource.dispose();
      });
    }
  }

  dispose() {
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}

/* ============================================================
   Shared spherical projection
   ============================================================ */

export const SPHERICAL_VERTEX_PARS = /* glsl */`
  uniform vec3 uLocalCenter;
  uniform float uSize;
  uniform float uYawViews;
  uniform float uPitchStep;
  uniform float uPitchRings;
  uniform vec3 uParallelDirection;
  uniform float uTime;
  uniform float uWindStrength;
  uniform float uTileSize;
  uniform float uTexelsPerPixel;
  uniform float uViewportHeight;
  uniform float uMaxLod;
  varying vec2 vImpostorUv;
  varying float vImpostorLod;
  varying float vImpostorDepth;
  varying float vLayerA;
  varying float vLayerB;
  varying float vLayerC;
  varying float vLayerD;
  varying float vYawBlendA;
  varying float vYawBlendB;
  varying float vPitchBlend;
  varying float vInstanceYaw;
  varying vec3 vWorldPosition;

  vec3 foliageRotateY(vec3 p, float angle) {
    float c = cos(angle);
    float s = sin(angle);
    return vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z);
  }

  float foliageRingOffset(float ring) {
    if (ring < 0.5) return 0.0;
    if (ring > uPitchRings + 0.5) return 1.0 + uPitchRings * uYawViews;
    return 1.0 + (ring - 1.0) * uYawViews;
  }

  float foliageRingCount(float ring) {
    return (ring < 0.5 || ring > uPitchRings + 0.5) ? 1.0 : uYawViews;
  }

  void foliageRingLayers(float ring, float angle, out float a, out float b, out float blend) {
    float count = foliageRingCount(ring);
    float offset = foliageRingOffset(ring);
    float position = angle / (2.0 * PI) * count;
    float lower = mod(floor(position), count);
    a = offset + lower;
    b = offset + mod(lower + 1.0, count);
    #ifdef FOLIAGE_SHARP_VIEWS
      blend = count > 1.5 ? step(0.5, fract(position)) : 0.0;
    #else
      blend = count > 1.5 ? smoothstep(0.15, 0.85, fract(position)) : 0.0;
    #endif
  }

  float foliageProjectedLod(float size, float centerDepth) {
    float focalPixels = projectionMatrix[1][1] * 0.5 * uViewportHeight;
    float projectedPixels = size * focalPixels / max(0.1, centerDepth);
    float lod = log2(max(1.0, uTileSize * uTexelsPerPixel / max(0.0001, projectedPixels)));
    return clamp(lod, 0.0, uMaxLod);
  }

  vec4 foliageImpostorProject(vec3 position) {
    vImpostorUv = uv;
    vec3 center = (modelMatrix * instanceMatrix * vec4(uLocalCenter, 1.0)).xyz;
    float instanceScale = length(instanceMatrix[0].xyz);
    float worldSize = uSize * instanceScale;
    vec3 toCamera = cameraPosition - center;
    vec3 worldDirection = dot(uParallelDirection, uParallelDirection) > 0.5
      ? normalize(uParallelDirection)
      : (length(toCamera) > 0.0001 ? normalize(toCamera) : vec3(0.0, 0.0, 1.0));
    float yaw = atan(-instanceMatrix[0].z, instanceMatrix[0].x);
    vInstanceYaw = yaw;

    vec3 localDirection = foliageRotateY(worldDirection, -yaw);
    float pitch = asin(clamp(localDirection.y, -1.0, 1.0));
    float ringPosition = clamp((pitch + 0.5 * PI) / uPitchStep, 0.0, uPitchRings + 0.9999);
    float ringA = floor(ringPosition);
    float ringB = min(ringA + 1.0, uPitchRings + 1.0);
    #ifdef FOLIAGE_SHARP_VIEWS
      vPitchBlend = step(0.5, fract(ringPosition));
    #else
      vPitchBlend = smoothstep(0.15, 0.85, fract(ringPosition));
    #endif
    float angle = mod(atan(localDirection.x, localDirection.z), 2.0 * PI);
    foliageRingLayers(ringA, angle, vLayerA, vLayerB, vYawBlendA);
    foliageRingLayers(ringB, angle, vLayerC, vLayerD, vYawBlendB);

    vec3 upReference = abs(localDirection.y) > 0.999
      ? vec3(0.0, 0.0, -1.0) : vec3(0.0, 1.0, 0.0);
    vec3 rightLocal = normalize(cross(upReference, localDirection));
    vec3 upLocal = normalize(cross(localDirection, rightLocal));
    vec3 right = foliageRotateY(rightLocal, yaw);
    vec3 up = foliageRotateY(upLocal, yaw);

    float h = clamp(position.y + 0.5, 0.0, 1.0);
    float phase = uTime * 1.5 + float(gl_InstanceID) * 0.37;
    vec3 worldPosition = center
      + right * (position.x * worldSize)
      + up * (position.y * worldSize);
    float amplitude = uWindStrength * worldSize * 0.010 * h * h;
    worldPosition.x += sin(phase) * amplitude;
    worldPosition.z += cos(phase * 0.83) * amplitude * 0.7;
    vWorldPosition = worldPosition;
    vec4 mvPosition = viewMatrix * vec4(worldPosition, 1.0);
    vImpostorDepth = -mvPosition.z;
    float centerDepth = -(viewMatrix * vec4(center, 1.0)).z;
    vImpostorLod = foliageProjectedLod(worldSize, centerDepth);
    return mvPosition;
  }
`;

const SPHERICAL_FRAGMENT_PARS = /* glsl */`
  uniform sampler2DArray uAlbedoMap;
  uniform sampler2DArray uNormalMap;
  uniform float uAlphaTest;
  varying vec2 vImpostorUv;
  varying float vImpostorLod;
  varying float vImpostorDepth;
  varying float vLayerA;
  varying float vLayerB;
  varying float vLayerC;
  varying float vLayerD;
  varying float vYawBlendA;
  varying float vYawBlendB;
  varying float vPitchBlend;
  varying float vInstanceYaw;
  varying vec3 vWorldPosition;

  vec3 foliageRotateY(vec3 p, float angle) {
    float c = cos(angle);
    float s = sin(angle);
    return vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z);
  }

  vec4 foliageTexel(sampler2DArray map, float layer) {
    return textureLod(map, vec3(vImpostorUv, layer), vImpostorLod);
  }

  struct FoliageGBuffer {
    vec3 albedo;
    vec3 normal;
    float coverage;
    float mask;
  };

  FoliageGBuffer foliageSample(float layer) {
    vec4 albedo = foliageTexel(uAlbedoMap, layer);
    vec4 normal = foliageTexel(uNormalMap, layer);
    vec3 encodedNormal = normal.xyz * 2.0 - 1.0;
    float mask = smoothstep(0.65, 0.85, length(encodedNormal));
    return FoliageGBuffer(albedo.rgb, encodedNormal, albedo.a, mask);
  }

  FoliageGBuffer foliageBlend(FoliageGBuffer a, FoliageGBuffer b, float blend) {
    // Never average two silhouettes into fractional coverage. Color is weighted
    // only by real texel coverage and the strongest silhouette is retained.
    float weightA = a.coverage * (1.0 - blend);
    float weightB = b.coverage * blend;
    float weight = max(weightA + weightB, 0.0001);
    vec3 albedo = (a.albedo * weightA + b.albedo * weightB) / weight;
    vec3 normal = normalize(a.normal * weightA + b.normal * weightB + vec3(0.0, 0.0, 0.0001));
    float coverage = max(a.coverage, b.coverage);
    float mask = smoothstep(0.65, 0.85, length(normal));
    return FoliageGBuffer(albedo, normal, coverage, mask);
  }

  FoliageGBuffer foliageGBuffer() {
    FoliageGBuffer lower = foliageSample(vLayerA);
    if (vYawBlendA >= 0.999) {
      lower = foliageSample(vLayerB);
    } else if (vYawBlendA > 0.001) {
      lower = foliageBlend(lower, foliageSample(vLayerB), vYawBlendA);
    }
    FoliageGBuffer result = lower;
    if (vPitchBlend > 0.001) {
      FoliageGBuffer upper = foliageSample(vLayerC);
      if (vYawBlendB >= 0.999) {
        upper = foliageSample(vLayerD);
      } else if (vYawBlendB > 0.001) {
        upper = foliageBlend(upper, foliageSample(vLayerD), vYawBlendB);
      }
      if (vPitchBlend >= 0.999) result = upper;
      else result = foliageBlend(lower, upper, vPitchBlend);
    }
    return result;
  }

  float foliageCoverage() {
    float lower = foliageTexel(uNormalMap, vLayerA).a;
    if (vYawBlendA >= 0.999) {
      lower = foliageTexel(uNormalMap, vLayerB).a;
    } else if (vYawBlendA > 0.001) {
      lower = max(lower, foliageTexel(uNormalMap, vLayerB).a);
    }
    float result = lower;
    if (vPitchBlend > 0.001) {
      float upper = foliageTexel(uNormalMap, vLayerC).a;
      if (vYawBlendB >= 0.999) {
        upper = foliageTexel(uNormalMap, vLayerD).a;
      } else if (vYawBlendB > 0.001) {
        upper = max(upper, foliageTexel(uNormalMap, vLayerD).a);
      }
      result = vPitchBlend >= 0.999 ? upper : max(lower, upper);
    }
    return result;
  }
`;

function captureUniforms(capture, windUniforms) {
  return {
    uAlbedoMap: { value: capture?.albedoTexture || capture?.texture || null },
    uNormalMap: { value: capture?.normalTexture || null },
    uLocalCenter: { value: capture?.center?.clone() || new THREE.Vector3() },
    uSize: { value: capture?.size || 1 },
    uYawViews: { value: capture?.yawViews || 1 },
    uPitchStep: { value: THREE.MathUtils.degToRad(capture?.pitchStep ?? 15) },
    uPitchRings: { value: capture?.pitchRings ?? 11 },
    uAlphaTest: { value: capture?.alphaTest ?? 0.18 },
    uTileSize: { value: capture?.tile || 64 },
    uTexelsPerPixel: { value: 1 },
    uViewportHeight: { value: 1 },
    uMaxLod: { value: Math.max(0, Math.floor(Math.log2(capture?.tile || 64))) },
    uParallelDirection: { value: new THREE.Vector3() },
    uTime: windUniforms.uTime,
    uWindStrength: windUniforms.uWindStrength,
    uSunDirection: { value: new THREE.Vector3(0, 1, 0) },
    uSunColor: { value: new THREE.Color(0xffffff) },
    uFillDirection: { value: new THREE.Vector3(-1, 0.5, 0).normalize() },
    uFillColor: { value: new THREE.Color(0x000000) },
    uHemiSky: { value: new THREE.Color(0xbcd4e6) },
    uHemiGround: { value: new THREE.Color(0x4a5a36) },
    uHemiIntensity: { value: 0.95 },
    uAmbientColor: { value: new THREE.Color(0x556677).multiplyScalar(0.15) },
    uEmissiveColor: { value: new THREE.Color(0x35521f) },
    uEmissiveIntensity: { value: 0.4 },
  };
}

function updateCaptureUniforms(uniforms, capture) {
  uniforms.uAlbedoMap.value = capture.albedoTexture || capture.texture;
  uniforms.uNormalMap.value = capture.normalTexture;
  uniforms.uLocalCenter.value.copy(capture.center);
  uniforms.uSize.value = capture.size;
  uniforms.uYawViews.value = capture.yawViews;
  uniforms.uPitchStep.value = THREE.MathUtils.degToRad(capture.pitchStep);
  uniforms.uPitchRings.value = capture.pitchRings;
  uniforms.uAlphaTest.value = capture.alphaTest;
  uniforms.uTileSize.value = capture.tile;
  uniforms.uMaxLod.value = Math.max(0, Math.floor(Math.log2(capture.tile)));
}

/* ============================================================
   Projected lighting + spherical coverage shadows
   ============================================================ */

export class ImpostorBatch {
  constructor(capture, capacity, windUniforms, {
    alphaToCoverage = false, sharpViews = true,
  } = {}) {
    this.capture = capture;
    this.capacity = capacity;
    this.alphaToCoverage = alphaToCoverage;
    this.sharpViews = sharpViews;
    this.dummy = new THREE.Object3D();
    this._direction = new THREE.Vector3();
    this._fillDirection = new THREE.Vector3();
    this.geometry = new THREE.PlaneGeometry(1, 1);
    this.material = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      fog: true,
      toneMapped: true,
      defines: {
        ...(alphaToCoverage ? { FOLIAGE_ALPHA_TO_COVERAGE: 1 } : {}),
        ...(sharpViews ? { FOLIAGE_SHARP_VIEWS: 1 } : {}),
      },
      transparent: false,
      premultipliedAlpha: false,
      depthWrite: true,
      depthTest: true,
      alphaToCoverage,
      alphaHash: !alphaToCoverage,
      alphaTest: 0,
      uniforms: {
        ...THREE.UniformsUtils.merge([THREE.UniformsLib.fog]),
        ...captureUniforms(capture, windUniforms),
      },
      vertexShader: /* glsl */`
        #include <common>
        #include <fog_pars_vertex>
        ${SPHERICAL_VERTEX_PARS}
        void main() {
          vec4 mvPosition = foliageImpostorProject(position);
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }
      `,
      fragmentShader: /* glsl */`
        #include <common>
        #include <alphahash_pars_fragment>
        #include <fog_pars_fragment>
        ${SPHERICAL_FRAGMENT_PARS}
        uniform vec3 uSunDirection;
        uniform vec3 uSunColor;
        uniform vec3 uFillDirection;
        uniform vec3 uFillColor;
        uniform vec3 uHemiSky;
        uniform vec3 uHemiGround;
        uniform float uHemiIntensity;
        uniform vec3 uAmbientColor;
        uniform vec3 uEmissiveColor;
        uniform float uEmissiveIntensity;

        void main() {
          FoliageGBuffer g = foliageGBuffer();
          float cutoff = uAlphaTest;
          #ifdef FOLIAGE_ALPHA_TO_COVERAGE
            if (g.coverage < cutoff) discard;
          #else
            // Scale-aware hashed coverage preserves distant leaf density without
            // transparent sorting or a distance-increasing cutout threshold.
            if (g.coverage < cutoff || g.coverage < getAlphaHashThreshold(vWorldPosition)) discard;
          #endif

          vec3 N = foliageRotateY(normalize(g.normal), vInstanceYaw);
          vec3 V = normalize(cameraPosition - vWorldPosition);
          float ndotl = max(dot(N, uSunDirection), 0.0);
          float wrapped = max((dot(N, uSunDirection) + 0.4) / 1.4, 0.0);
          float direct = mix(ndotl, wrapped, g.mask * 0.65);
          vec3 hemisphere = mix(uHemiGround, uHemiSky, N.y * 0.5 + 0.5) * uHemiIntensity;
          vec3 lighting = hemisphere + uAmbientColor
            + uFillColor * max(dot(N, uFillDirection), 0.0)
            + uSunColor * direct;
          vec3 color = g.albedo * RECIPROCAL_PI * lighting;
          color += g.albedo * uEmissiveColor * uEmissiveIntensity * g.mask;

          // Leaf-only backlight and a restrained view-dependent highlight.
          float backlight = max(dot(-N, uSunDirection), 0.0) * g.mask;
          color += g.albedo * uSunColor * backlight * 0.15;
          vec3 H = normalize(uSunDirection + V);
          float specular = pow(max(dot(N, H), 0.0), 48.0) * mix(0.03, 0.12, g.mask);
          color += uSunColor * specular;

          gl_FragColor = vec4(color, g.coverage);
          #ifndef FOLIAGE_ALPHA_TO_COVERAGE
            gl_FragColor.a = 1.0;
          #endif
          #include <tonemapping_fragment>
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
        .replace('#include <common>', `#include <common>\n${SPHERICAL_FRAGMENT_PARS}`)
        .replace('#include <map_fragment>', /* glsl */`
          float impostorAlpha = foliageCoverage();
          float shadowHash = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
          if (impostorAlpha < shadowHash) discard;
          diffuseColor.a = 1.0;
        `);
    };
    this.depthMaterial.customProgramCacheKey = () => (
      `foliage-relight-depth-v2-${this.sharpViews ? 'sharp' : 'coverage'}`
    );

    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, Math.max(1, capacity));
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = false;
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
  }

  setLighting(lights) {
    const { sun, hemi, fill, ambient } = lights;
    const uniforms = this.material.uniforms;
    const sunDirection = this._direction.copy(sun.position).sub(sun.target.position).normalize();
    uniforms.uSunDirection.value.copy(sunDirection);
    uniforms.uSunColor.value.copy(sun.color).multiplyScalar(sun.intensity);
    const fillDirection = this._fillDirection.copy(fill.position).sub(fill.target.position).normalize();
    uniforms.uFillDirection.value.copy(fillDirection);
    uniforms.uFillColor.value.copy(fill.color).multiplyScalar(fill.intensity);
    uniforms.uHemiSky.value.copy(hemi.color);
    uniforms.uHemiGround.value.copy(hemi.groundColor);
    uniforms.uHemiIntensity.value = hemi.intensity;
    uniforms.uAmbientColor.value.copy(ambient.color).multiplyScalar(ambient.intensity);
    this.depthUniforms.uParallelDirection.value.copy(sunDirection);
  }

  setLightDirection(direction) {
    this.depthUniforms.uParallelDirection.value.copy(direction);
    this.material.uniforms.uSunDirection.value.copy(direction);
  }

  setShadowsEnabled(enabled) {
    this.mesh.castShadow = enabled;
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
    this.mesh.visible = count > 0 && !!this.capture?.normalTexture;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
    this.depthMaterial.dispose();
  }
}
