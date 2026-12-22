import * as THREE from 'three';
import { mulberry32 } from './textures.js';

const TAU = Math.PI * 2;
const WORLD_UP = new THREE.Vector3(0, 1, 0);
const POLE_UP = new THREE.Vector3(0, 0, -1);
const ASSET_METRICS = new WeakMap();

export const DEFAULT_CARD_SETTINGS = Object.freeze({
  cacheMode: 'all',
  angleStep: 0,
  referenceMode: 'center',
});

export function rotateY(vector, angle, out = new THREE.Vector3()) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const x = vector.x;
  const z = vector.z;
  return out.set(c * x + s * z, vector.y, -s * x + c * z);
}

export function assetMetrics(asset) {
  if (!ASSET_METRICS.has(asset)) {
    const size = asset.box.getSize(new THREE.Vector3());
    ASSET_METRICS.set(asset, {
      center: asset.box.getCenter(new THREE.Vector3()),
      size: Math.max(size.x, size.y, size.z) * 1.16,
    });
  }
  return ASSET_METRICS.get(asset);
}

/** Deterministic individual placements; deliberately no grove composition. */
export function createPrototypePlacements(
  count, variantCount = 3, seed = 7, radius = 140, options = {}
) {
  const total = Math.max(0, Math.floor(count));
  const variants = Math.max(1, Math.floor(variantCount));
  const outerRadius = Math.max(12, radius);
  const {
    terrain = null, variantSlots = null, densityByBiome = null, forcedBiome = null,
    randomRotations = false,
  } = options;
  const random = mulberry32((seed * 31 + 917) >>> 0);
  const placements = [];
  for (let index = 0; index < total; index++) {
    const angle = index * 2.399963229728653 + (random() - 0.5) * 0.24;
    const distance = 10 + Math.sqrt(random()) * (outerRadius - 10);
    const x = Math.cos(angle) * distance + (random() - 0.5) * 2;
    const z = Math.sin(angle) * distance + (random() - 0.5) * 2;
    const height = terrain?.getHeight?.(x, z) ?? 0;
    const biome = forcedBiome || terrain?.getBiome?.(x, z, height)?.id || null;
    const slots = variantSlots?.[biome];
    const variantRandom = random();
    const selectedVariant = slots?.length
      ? slots[Math.floor(variantRandom * slots.length) % slots.length]
      : Math.floor(variantRandom * variants);
    const yawRandom = random();
    const yaw = randomRotations ? yawRandom * TAU : 0;
    const scale = 0.80 + random() * 0.36;
    const phase = random() * TAU;
    const density = THREE.MathUtils.clamp(densityByBiome?.[biome] ?? 1, 0, 1);
    // Do not consume an extra random value in the legacy/no-options path;
    // existing deterministic layouts therefore remain byte-for-byte stable.
    if (density < 1 && random() > density) continue;
    placements.push({
      id: index,
      position: new THREE.Vector3(x, height, z),
      variant: ((Math.floor(selectedVariant) % variants) + variants) % variants,
      yaw,
      scale,
      phase,
      ...(biome ? { biome } : {}),
      center: new THREE.Vector3(),
    });
  }
  return placements;
}

export function updatePlacementCenter(placement, asset, out = placement.center) {
  const metrics = assetMetrics(asset);
  const local = rotateY(metrics.center, placement.yaw, new THREE.Vector3());
  return out.copy(local).multiplyScalar(placement.scale).add(placement.position);
}

/** Select from visible candidates. Center mode minimizes angle from the view axis. */
export function selectReference(candidates, camera, mode = 'nearest') {
  if (!candidates.length) return null;
  const forward = camera.getWorldDirection(new THREE.Vector3());
  const toCandidate = new THREE.Vector3();
  let best = null;
  let bestScore = Infinity;
  for (const placement of candidates) {
    const center = placement.center || placement.position;
    toCandidate.copy(center).sub(camera.position);
    const distanceSq = toCandidate.lengthSq();
    if (distanceSq < 1e-8 || forward.dot(toCandidate) <= 0) continue;
    let score = distanceSq;
    if (mode === 'center') {
      toCandidate.multiplyScalar(1 / Math.sqrt(distanceSq));
      score = 1 - forward.dot(toCandidate);
      // Prefer the closer tree when angular scores are effectively tied.
      score += distanceSq * 1e-10;
    }
    if (score < bestScore) {
      bestScore = score;
      best = placement;
    }
  }
  return best;
}

export function quantizeDirection(direction, stepDegrees = 15) {
  const clampedStep = THREE.MathUtils.clamp(stepDegrees, 0, 90);
  const yaw = Math.atan2(direction.x, direction.z);
  const pitch = Math.asin(THREE.MathUtils.clamp(direction.y, -1, 1));
  if (clampedStep === 0) {
    return {
      direction: direction.clone().normalize(), yaw, pitch,
      key: `${yaw.toFixed(8)}:${pitch.toFixed(8)}`, exact: true,
    };
  }
  const step = THREE.MathUtils.degToRad(clampedStep);
  const yawBucket = Math.round(yaw / step);
  const pitchBucket = Math.round(THREE.MathUtils.clamp(pitch, -Math.PI / 2, Math.PI / 2) / step);
  const quantizedYaw = yawBucket * step;
  const quantizedPitch = THREE.MathUtils.clamp(pitchBucket * step, -Math.PI / 2, Math.PI / 2);
  const cosPitch = Math.cos(quantizedPitch);
  return {
    direction: new THREE.Vector3(
      Math.sin(quantizedYaw) * cosPitch,
      Math.sin(quantizedPitch),
      Math.cos(quantizedYaw) * cosPitch
    ).normalize(),
    yaw: quantizedYaw,
    pitch: quantizedPitch,
    key: `${yawBucket}:${pitchBucket}`,
    exact: false,
  };
}

/** Local view direction plus instance yaw; beauty lighting depends on both. */
export function referenceViewKey(direction, placementYaw, stepDegrees = 15) {
  const view = quantizeDirection(direction, stepDegrees);
  const clampedStep = THREE.MathUtils.clamp(stepDegrees, 0, 90);
  if (clampedStep === 0) {
    return { ...view, placementYaw, key: `${view.key}:${placementYaw.toFixed(8)}` };
  }
  const step = THREE.MathUtils.degToRad(clampedStep);
  const yawBucket = Math.round(placementYaw / step);
  return {
    ...view,
    placementYaw: yawBucket * step,
    key: `${view.key}:${yawBucket}`,
  };
}

export function directionAngle(a, b) {
  if (!a || !b || a.lengthSq() < 1e-12 || b.lengthSq() < 1e-12) return Infinity;
  return Math.acos(THREE.MathUtils.clamp(
    a.clone().normalize().dot(b.clone().normalize()), -1, 1
  ));
}

export function smooth01(value) {
  const t = THREE.MathUtils.clamp(value, 0, 1);
  return t * t * (3 - 2 * t);
}

export function slerpDirection(a, b, amount, out = new THREE.Vector3()) {
  const from = a.clone().normalize();
  const to = b.clone().normalize();
  const t = THREE.MathUtils.clamp(amount, 0, 1);
  if (t <= 0) return out.copy(from);
  if (t >= 1) return out.copy(to);
  const dot = THREE.MathUtils.clamp(from.dot(to), -1, 1);
  if (dot > 0.99999) return out.copy(to);
  if (dot < -0.99999) {
    const axis = Math.abs(from.x) < 0.9
      ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const orthogonal = from.clone().cross(axis).normalize();
    return out.copy(from).multiplyScalar(Math.cos(Math.PI * t))
      .addScaledVector(orthogonal, Math.sin(Math.PI * t)).normalize();
  }
  const theta = Math.acos(dot);
  const sine = Math.sin(theta);
  return out.copy(from).multiplyScalar(Math.sin((1 - t) * theta) / sine)
    .addScaledVector(to, Math.sin(t * theta) / sine).normalize();
}

export function cameraMovement(
  camera, previousPosition, previousForward, angleStepDegrees = 0, positionEpsilon = 0.0001
) {
  const forward = camera.getWorldDirection(new THREE.Vector3());
  if (!previousPosition || !previousForward) {
    return { changed: true, forward, positionDelta: Infinity, angleDelta: Infinity };
  }
  const positionDelta = camera.position.distanceTo(previousPosition);
  const angleDelta = previousForward.lengthSq() > 0 ? forward.angleTo(previousForward) : Infinity;
  const angleEpsilon = THREE.MathUtils.degToRad(Math.max(0, angleStepDegrees));
  return {
    changed: positionDelta > Math.max(0, positionEpsilon) || angleDelta > angleEpsilon,
    forward, positionDelta, angleDelta,
  };
}

export function resolutionBandForDistance(distance, settings, previousBand = null) {
  const near = Math.max(0, settings.nearDistance ?? 60);
  const far = Math.max(near + 0.001, settings.farDistance ?? 140);
  const hysteresis = THREE.MathUtils.clamp(settings.lodHysteresis ?? 0.1, 0, 0.5);
  let nearThreshold = near;
  let farThreshold = far;
  if (previousBand === 'near') {
    nearThreshold *= 1 + hysteresis;
    farThreshold *= 1 + hysteresis;
  } else if (previousBand === 'mid') {
    nearThreshold *= 1 - hysteresis;
    farThreshold *= 1 + hysteresis;
  } else if (previousBand === 'far') {
    nearThreshold *= 1 - hysteresis;
    farThreshold *= 1 - hysteresis;
  }
  if (distance <= nearThreshold) return 'near';
  if (distance <= farThreshold) return 'mid';
  return 'far';
}

export function resolveCaptureSize(baseSize, band, settings, maxTextureSize) {
  const scale = Math.max(0.01, settings[`${band}Scale`] ?? 1);
  const bucket = 16;
  const raw = Math.max(16, baseSize * scale);
  const rounded = Math.max(bucket, Math.round(raw / bucket) * bucket);
  return THREE.MathUtils.clamp(rounded, 16, Math.max(16, Math.floor(maxTextureSize)));
}

export function lightingKey(lights) {
  const direction = (light) => light.position.clone().sub(light.target.position).normalize();
  const sunDirection = direction(lights.sun);
  const fillDirection = direction(lights.fill);
  return [
    sunDirection.toArray(), lights.sun.color.toArray(), lights.sun.intensity,
    fillDirection.toArray(), lights.fill.color.toArray(), lights.fill.intensity,
    lights.hemi.color.toArray(), lights.hemi.groundColor.toArray(), lights.hemi.intensity,
    lights.ambient.color.toArray(), lights.ambient.intensity,
  ].flat(Infinity).map((value) => Number(value.toFixed(5))).join(',');
}

const CARD_VERTEX_PARS = /* glsl */`
  uniform vec3 uLocalCenter;
  uniform vec3 uViewDirection;
  uniform float uHasViewDirection;
  uniform float uSize;
  uniform float uTime;
  uniform float uWindStrength;
  attribute float aPhase;
  varying vec2 vCardUv;
  varying float vCardHeight;
  varying float vCardPhase;
  varying vec3 vCardWorldPosition;

  vec3 cachedCardRotateY(vec3 p, float angle) {
    float c = cos(angle);
    float s = sin(angle);
    return vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z);
  }

  vec4 cachedCardProject(vec3 position) {
    vCardUv = uv;
    vCardHeight = clamp(position.y + 0.5, 0.0, 1.0);
    vCardPhase = aPhase;
    vec3 center = (modelMatrix * instanceMatrix * vec4(uLocalCenter, 1.0)).xyz;
    float instanceScale = length(instanceMatrix[0].xyz);
    float worldSize = uSize * instanceScale;
    vec3 toCamera = cameraPosition - center;
    vec3 worldDirection = length(toCamera) > 0.0001
      ? normalize(toCamera)
      : vec3(0.0, 0.0, 1.0);
    if (uHasViewDirection > 0.5 && length(uViewDirection) > 0.0001) {
      worldDirection = normalize(uViewDirection);
    }
    float yaw = atan(-instanceMatrix[0].z, instanceMatrix[0].x);
    vec3 localDirection = cachedCardRotateY(worldDirection, -yaw);
    vec3 upReference = abs(localDirection.y) > 0.999
      ? vec3(0.0, 0.0, -1.0)
      : vec3(0.0, 1.0, 0.0);
    vec3 rightLocal = normalize(cross(upReference, localDirection));
    vec3 upLocal = normalize(cross(localDirection, rightLocal));
    vec3 right = cachedCardRotateY(rightLocal, yaw);
    vec3 up = cachedCardRotateY(upLocal, yaw);
    vec3 worldPosition = center
      + right * (position.x * worldSize)
      + up * (position.y * worldSize);

    float h = vCardHeight * vCardHeight;
    float phase = uTime * 1.65 + aPhase;
    float amplitude = uWindStrength * worldSize * 0.014 * h;
    worldPosition.x += (sin(phase) + 0.32 * sin(phase * 2.17)) * amplitude;
    worldPosition.z += cos(phase * 0.83) * amplitude * 0.68;
    worldPosition.y += sin(phase * 1.31) * amplitude * 0.12;
    vCardWorldPosition = worldPosition;
    return viewMatrix * vec4(worldPosition, 1.0);
  }
`;

const CARD_FRAGMENT_PARS = /* glsl */`
  uniform sampler2D uMap;
  uniform sampler2D uNextMap;
  uniform float uHasNext;
  uniform float uBlend;
  uniform float uTime;
  uniform float uWindStrength;
  uniform float uUvWind;
  uniform float uAlphaTest;
  varying vec2 vCardUv;
  varying float vCardHeight;
  varying float vCardPhase;
  varying vec3 vCardWorldPosition;

  vec4 cachedCardSampleMap(sampler2D sourceMap) {
    float flutter = uUvWind * uWindStrength * vCardHeight;
    vec2 uv = vCardUv;
    uv.x += sin(uTime * 3.1 + vCardPhase + vCardHeight * 5.0) * 0.0022 * flutter;
    uv.y += cos(uTime * 2.7 + vCardPhase * 1.3 + vCardHeight * 4.0) * 0.0014 * flutter;
    return texture2D(sourceMap, clamp(uv, 0.0, 1.0));
  }

  vec4 cachedCardSample() {
    return cachedCardSampleMap(uMap);
  }

  vec4 cachedCardBlend(vec4 a, vec4 b, float blend) {
    // Blend color only where either capture has coverage. Keeping the strongest
    // silhouette avoids a transparent, double-exposed leaf crossfade.
    float weightA = a.a * (1.0 - blend);
    float weightB = b.a * blend;
    float weight = max(weightA + weightB, 0.0001);
    vec3 color = (a.rgb * weightA + b.rgb * weightB) / weight;
    return vec4(color, max(a.a, b.a));
  }
`;

/** One instanced draw per model variant, with optional current/incoming captures. */
export class CachedCardBatch {
  constructor(asset, capacity, windUniforms, {
    alphaToCoverage = false, uvWind = 0.35,
  } = {}) {
    const metrics = assetMetrics(asset);
    this.asset = asset;
    this.capacity = Math.max(1, capacity);
    this.dummy = new THREE.Object3D();
    this.geometry = new THREE.PlaneGeometry(1, 1);
    this.phases = new THREE.InstancedBufferAttribute(new Float32Array(this.capacity), 1);
    this.phases.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('aPhase', this.phases);
    this.material = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      fog: true,
      toneMapped: true,
      transparent: false,
      depthWrite: true,
      depthTest: true,
      alphaToCoverage,
      alphaHash: !alphaToCoverage,
      defines: alphaToCoverage ? { FOLIAGE_ALPHA_TO_COVERAGE: 1 } : {},
      uniforms: {
        ...THREE.UniformsUtils.merge([THREE.UniformsLib.fog]),
        uMap: { value: null },
        uViewDirection: { value: new THREE.Vector3() },
        uHasViewDirection: { value: 0 },
        uNextMap: { value: null },
        uHasNext: { value: 0 },
        uBlend: { value: 0 },
        uLocalCenter: { value: metrics.center.clone() },
        uSize: { value: metrics.size },
        uTime: windUniforms.uTime,
        uWindStrength: windUniforms.uWindStrength,
        uUvWind: { value: uvWind },
        uAlphaTest: { value: 0.02 },
      },
      vertexShader: /* glsl */`
        #include <common>
        #include <fog_pars_vertex>
        ${CARD_VERTEX_PARS}
        void main() {
          vec4 mvPosition = cachedCardProject(position);
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }
      `,
      fragmentShader: /* glsl */`
        #include <common>
        #include <alphahash_pars_fragment>
        #include <fog_pars_fragment>
        ${CARD_FRAGMENT_PARS}
        void main() {
          vec4 texel = cachedCardSample();
          if (uHasNext > 0.5 && uBlend > 0.0001) {
            texel = cachedCardBlend(texel, cachedCardSampleMap(uNextMap), clamp(uBlend, 0.0, 1.0));
          }
          if (texel.a < uAlphaTest) discard;
          #ifndef FOLIAGE_ALPHA_TO_COVERAGE
            if (texel.a < getAlphaHashThreshold(vCardWorldPosition)) discard;
          #endif
          gl_FragColor = texel;
          #ifndef FOLIAGE_ALPHA_TO_COVERAGE
            gl_FragColor.a = 1.0;
          #endif
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          #include <fog_fragment>
        }
      `,
    });
    this.material.customProgramCacheKey = () => 'foliage-cached-card-prototype-v3';
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, this.capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.name = 'cached-card-batch';
  }

  setMap(texture) {
    this.setTransition(texture, null, 0);
  }

  setTransition(current, next = null, blend = 0) {
    const currentTexture = current || next || null;
    const nextTexture = current && next && current !== next ? next : null;
    this.material.uniforms.uMap.value = currentTexture;
    this.material.uniforms.uNextMap.value = nextTexture;
    this.material.uniforms.uHasNext.value = nextTexture ? 1 : 0;
    this.material.uniforms.uBlend.value = nextTexture ? THREE.MathUtils.clamp(blend, 0, 1) : 0;
    this.mesh.visible = this.mesh.count > 0 && !!currentTexture;
  }

  setViewDirection(direction = null) {
    if (direction) {
      this.material.uniforms.uViewDirection.value.copy(direction);
      this.material.uniforms.uHasViewDirection.value = 1;
    } else {
      this.material.uniforms.uHasViewDirection.value = 0;
    }
  }

  setUvWind(value) {
    this.material.uniforms.uUvWind.value = value;
  }

  invalidateItems() {
    this._items = null;
  }

  setItems(items) {
    const count = Math.min(items.length, this.capacity);
    let unchanged = this._items?.length === count;
    for (let index = 0; unchanged && index < count; index++) {
      unchanged = items[index] === this._items[index];
    }
    if (!unchanged) {
      for (let index = 0; index < count; index++) {
        const item = items[index];
        this.dummy.position.copy(item.position);
        this.dummy.rotation.set(0, item.yaw, 0);
        this.dummy.scale.setScalar(item.scale);
        this.dummy.updateMatrix();
        this.mesh.setMatrixAt(index, this.dummy.matrix);
        this.phases.array[index] = item.phase;
      }
      this.mesh.instanceMatrix.needsUpdate = true;
      this.phases.needsUpdate = true;
      this._items = items.slice(0, count);
    }
    this.mesh.count = count;
    this.mesh.visible = count > 0 && !!(
      this.material.uniforms.uMap.value || this.material.uniforms.uNextMap.value
    );
  }

  dispose() {
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
    this._items = null;
  }
}

/**
 * Experimental shared-view cache. Both modes use a one-capture update budget;
 * sticky mode adds focused double-buffered cards and bounded direction smoothing.
 * No grove cards and no per-frame CPU readback are used.
 */
export class CachedCardPrototype {
  constructor({
    scene, renderer, camera, assets, lights, windUniforms, terrain = null,
    antialias = false, settings = {}, placementOptions = {}, placementProvider = null,
  }) {
    this.scene = scene;
    this.renderer = renderer;
    this.camera = camera;
    this.assets = assets;
    this.lights = lights;
    this.windUniforms = windUniforms;
    this.terrain = terrain;
    this.placementOptions = { ...placementOptions };
    this.placementProvider = placementProvider;
    this._providerRevision = -1;
    this._providerIds = new Map();
    this._nextProviderId = 0;
    this.antialias = antialias;
    this.settings = {
      ...DEFAULT_CARD_SETTINGS,
      treeCount: 600,
      radius: 140,
      seed: 7,
      captureSize: 256,
      activeTreeId: -1,
      positionEpsilon: 0.0001,
      cameraAngleEpsilon: 0.35,
      captureIdleDelay: 0.15,
      refreshAngle: 12,
      hardRefreshAngle: 40,
      refreshDistance: 0.35,
      focusHysteresis: 5,
      focusDwell: 0.12,
      transitionDuration: 0.28,
      historyLimit: 2,
      directionSmoothing: 12,
      maxDirectionLag: 35,
      focusedProjection: 'perspective',
      selfShadows: false,
      uvWind: 0.35,
      nearDistance: 60,
      farDistance: 140,
      nearScale: 1,
      midScale: 0.75,
      farScale: 0.5,
      lodHysteresis: 0.1,
      ...settings,
    };
    this.group = new THREE.Group();
    this.group.name = 'cached-card-prototype';
    scene.add(this.group);
    this.individualGroup = new THREE.Group();
    this.individualGroup.name = 'sticky-individual-tree-caches';
    scene.add(this.individualGroup);
    this.individualCaches = new Map();
    this.captureScene = new THREE.Scene();
    this.captureCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
    this.focusedCaptureCamera = new THREE.PerspectiveCamera(40, 1, 0.1, 100);
    this.captureSun = new THREE.DirectionalLight();
    this.captureFill = new THREE.DirectionalLight();
    this.captureHemi = new THREE.HemisphereLight();
    this.captureAmbient = new THREE.AmbientLight();
    this.captureScene.add(
      this.captureSun, this.captureSun.target,
      this.captureFill, this.captureFill.target,
      this.captureHemi, this.captureAmbient
    );
    this.entries = assets.map((asset, index) => ({
      asset, index, target: null, key: '', reference: null, view: null,
      band: null, resolutionSize: 0,
      pending: null, spareTarget: null, blend: 0, transitionElapsed: 0,
    }));
    for (const asset of assets) {
      asset.group.visible = false;
      this.captureScene.add(asset.group);
    }
    const halfFloat = renderer.extensions.has('EXT_color_buffer_float')
      || renderer.extensions.has('EXT_color_buffer_half_float');
    this.targetType = halfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType;
    this.maxCaptureSize = Math.max(16, renderer.capabilities.maxTextureSize || 2048);
    this.settings.captureSize = THREE.MathUtils.clamp(
      Math.round(this.settings.captureSize), 16, this.maxCaptureSize
    );
    this.settings.angleStep = THREE.MathUtils.clamp(this.settings.angleStep, 0, 90);
    this.settings.cameraAngleEpsilon = Math.max(0, this.settings.cameraAngleEpsilon);
    this.settings.captureIdleDelay = Math.max(0, this.settings.captureIdleDelay);
    this.settings.refreshAngle = Math.max(0, this.settings.refreshAngle);
    this.settings.hardRefreshAngle = Math.max(
      this.settings.refreshAngle, this.settings.hardRefreshAngle
    );
    this.settings.refreshDistance = Math.max(0, this.settings.refreshDistance);
    this.settings.focusHysteresis = Math.max(0, this.settings.focusHysteresis);
    this.settings.focusDwell = Math.max(0, this.settings.focusDwell);
    this.settings.transitionDuration = Math.max(0, this.settings.transitionDuration);
    this.settings.historyLimit = Math.max(1, Math.floor(this.settings.historyLimit));
    this.settings.directionSmoothing = Math.max(0, this.settings.directionSmoothing);
    this.settings.maxDirectionLag = THREE.MathUtils.clamp(this.settings.maxDirectionLag, 0, 89);
    this.batches = [];
    this.placements = [];
    this._frustumMatrix = new THREE.Matrix4();
    this._frustum = new THREE.Frustum();
    this._sphere = new THREE.Sphere();
    this._lightKey = '';
    this._forceAll = false;
    this._initialized = false;
    this._lastCameraPosition = null;
    this._lastCameraForward = null;
    this._time = 0;
    this._idleTime = 0;
    this._focusedPlacement = null;
    this._focusCandidate = null;
    this._focusCandidateTime = 0;
    this._forceFocused = false;
    this._baselineCursor = 0;
    this._allForcePending = null;
    this.stats = {
      captures: 0,
      capturesThisFrame: 0,
      cacheHits: 0,
      staleCaptures: 0,
      pendingCaptures: 0,
      visibleCards: 0,
      culledTrees: 0,
      referenceMode: this.settings.referenceMode,
      cacheMode: this.settings.cacheMode,
      activeTreeId: -1,
      individualCaches: 0,
      transitioning: 0,
      pendingBaselines: 0,
      focusCandidateId: -1,
      captureBudget: 1,
      streaming: !!placementProvider,
      providerChunks: placementProvider?.chunks?.size || 0,
      cameraChanged: false,
      captureSize: this.settings.captureSize,
      maxCaptureSize: this.maxCaptureSize,
      actualCaptureSizes: '',
      targetType: halfFloat ? 'rgba16f' : 'rgba8',
      captureMiB: 0,
      memoryWarning: '',
    };
    this._rebuildPlacements();
    // Placement construction marks a rebuild, but construction alone must not
    // cause a capture fan-out. The scene warmup consumes requests one at a time.
    this._forceAll = false;
    this._forceFocused = false;
  }

  _createTarget(entry, size) {
    const target = new THREE.WebGLRenderTarget(size, size, {
      format: THREE.RGBAFormat,
      type: this.targetType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      generateMipmaps: false,
      depthBuffer: true,
      stencilBuffer: false,
      samples: this.antialias ? 4 : 0,
      colorSpace: THREE.LinearSRGBColorSpace,
    });
    target.texture.name = `cached-card-reference-${entry.index}`;
    target.texture.colorSpace = THREE.LinearSRGBColorSpace;
    return target;
  }

  _adaptProviderPlacement(raw) {
    const providerId = String(raw.id);
    let id = this._providerIds.get(providerId);
    if (id === undefined) {
      id = this._nextProviderId++;
      this._providerIds.set(providerId, id);
    }
    const position = raw.position?.isVector3
      ? raw.position.clone()
      : new THREE.Vector3(raw.position.x, raw.position.y, raw.position.z);
    const variants = Math.max(1, this.assets.length);
    return {
      ...raw,
      id,
      providerId,
      position,
      variant: ((Math.floor(raw.variant) % variants) + variants) % variants,
      yaw: raw.yaw ?? 0,
      scale: raw.scale ?? 1,
      phase: raw.phase ?? ((id * 2.399963229728653) % TAU),
      center: new THREE.Vector3(),
    };
  }

  _rebuildPlacements({ preserveHistory = false } = {}) {
    const focusedId = this._focusedPlacement?.id;
    const candidateId = this._focusCandidate?.id;
    if (!preserveHistory) {
      this.clearIndividualCaches();
      this._providerIds.clear();
      this._nextProviderId = 0;
    }
    for (const batch of this.batches) batch.dispose();
    this.batches = [];
    const activeProviderKeys = new Set();
    this.stats.streaming = !!this.placementProvider;
    if (this.placementProvider) {
      const rawPlacements = this.placementProvider.getPlacements();
      for (const raw of rawPlacements) activeProviderKeys.add(String(raw.id));
      this.placements = rawPlacements.map((raw) => this._adaptProviderPlacement(raw));
      for (const key of this._providerIds.keys()) {
        if (!activeProviderKeys.has(key)) this._providerIds.delete(key);
      }
      this._providerRevision = this.placementProvider.revision ?? 0;
      this.stats.providerChunks = this.placementProvider.chunks?.size || 0;
    } else {
      this.placements = createPrototypePlacements(
        this.settings.treeCount, this.assets.length, this.settings.seed, this.settings.radius,
        { ...this.placementOptions, terrain: this.terrain }
      );
    }
    const currentById = new Map(this.placements.map((placement) => [placement.id, placement]));
    if (preserveHistory) {
      for (const [id, record] of this.individualCaches) {
        const placement = currentById.get(id);
        if (!placement) {
          this._disposeIndividualRecord(record);
          this.individualCaches.delete(id);
        } else {
          record.placement = placement;
          record.batch.invalidateItems();
        }
      }
      this._focusedPlacement = currentById.get(focusedId) || null;
      this._focusCandidate = currentById.get(candidateId) || null;
    }
    const counts = this.assets.map(() => 0);
    for (const placement of this.placements) {
      const asset = this.assets[placement.variant];
      if (this.terrain) placement.position.y = this.terrain.getHeight(placement.position.x, placement.position.z);
      updatePlacementCenter(placement, asset);
      counts[placement.variant]++;
    }
    this.batches = this.assets.map((asset, index) => {
      const batch = new CachedCardBatch(asset, counts[index], this.windUniforms, {
        alphaToCoverage: this.antialias,
        uvWind: this.settings.uvWind,
      });
      this.group.add(batch.mesh);
      return batch;
    });
    if (!preserveHistory) {
      for (const entry of this.entries) {
        entry.pending?.target?.dispose();
        entry.pending = null;
        entry.blend = 0;
        entry.transitionElapsed = 0;
        entry.key = '';
      }
      this._forceAll = true;
    }
    this._terrainSeed = this.terrain?.seed;
    this._terrainHeightfield = this.terrain?.heightfield;
    this.stats.individualCaches = this.individualCaches.size;
  }

  _syncPlacementProvider() {
    if (!this.placementProvider) return;
    const changed = this.placementProvider.update(this.camera.position);
    if (changed || this._providerRevision !== this.placementProvider.revision) {
      this._rebuildPlacements({ preserveHistory: true });
    }
  }

  rebuildPlacements() {
    this.placementProvider?.update(this.camera.position, true);
    this._rebuildPlacements();
  }

  setPlacementOptions(options = {}) {
    this.placementOptions = { ...this.placementOptions, ...options };
    this.rebuildPlacements();
  }

  setTreeCount(value) {
    this.settings.treeCount = Math.max(0, Math.floor(value));
    this._rebuildPlacements();
  }

  setRadius(value) {
    this.settings.radius = Math.max(12, value);
    this._rebuildPlacements();
  }

  _syncTerrain() {
    if (!this.terrain) return;
    if (this._terrainSeed !== this.terrain.seed
      || this._terrainHeightfield !== this.terrain.heightfield) {
      if (this.placementProvider) this.rebuildPlacements();
      else this.refreshTerrain();
    }
  }

  refreshTerrain() {
    for (const placement of this.placements) {
      if (this.terrain) placement.position.y = this.terrain.getHeight(placement.position.x, placement.position.z);
      updatePlacementCenter(placement, this.assets[placement.variant]);
    }
    for (const batch of this.batches) batch.invalidateItems();
    for (const record of this.individualCaches.values()) record.batch.invalidateItems();
    this._terrainSeed = this.terrain?.seed;
    this._terrainHeightfield = this.terrain?.heightfield;
    this.invalidate();
  }

  setCaptureSize(value) {
    this.settings.captureSize = THREE.MathUtils.clamp(
      Math.round(value), 16, this.maxCaptureSize
    );
    this.stats.captureSize = this.settings.captureSize;
    this.invalidate();
  }

  setAngleStep(value) {
    this.settings.angleStep = THREE.MathUtils.clamp(value, 0, 90);
    this.invalidate();
  }

  setCacheMode(value) {
    if (value !== 'sticky' && value !== 'all') return;
    if (value === this.settings.cacheMode) return;
    // Both modes retain private focused cards and double-buffered baselines.
    this._allForcePending = null;
    this._baselineCursor = 0;
    this.settings.cacheMode = value;
    this.stats.cacheMode = value;
  }

  setActiveTree(value) {
    this.settings.activeTreeId = Math.max(-1, Math.round(value));
    this._focusedPlacement = null;
    this._focusCandidate = null;
    this._focusCandidateTime = 0;
    this._forceFocused = true;
  }

  clearIndividualCaches() {
    if (!this.individualCaches) return;
    for (const record of this.individualCaches.values()) {
      this._disposeIndividualRecord(record);
    }
    this.individualCaches.clear();
    this.individualGroup.clear();
    this._focusedPlacement = null;
    this._focusCandidate = null;
    this._focusCandidateTime = 0;
    for (const batch of this.batches || []) batch.invalidateItems();
    this.stats.individualCaches = 0;
    this.stats.transitioning = 0;
  }

  setReferenceMode(value) {
    if (value !== 'nearest' && value !== 'center') return;
    this.settings.referenceMode = value;
    this.stats.referenceMode = value;
    this.invalidate();
  }

  setSelfShadows(value) {
    this.settings.selfShadows = !!value;
    this.invalidate();
  }

  setUvWind(value) {
    this.settings.uvWind = Math.max(0, value);
    for (const batch of this.batches) batch.setUvWind(this.settings.uvWind);
    for (const record of this.individualCaches.values()) record.batch.setUvWind(this.settings.uvWind);
  }

  invalidate() {
    // All-visible mode honors a full invalidation. Sticky mode consumes the
    // same request as a single focused-tree refresh; background images stay
    // cached and missing baselines are filled by the one-capture scheduler.
    this._forceAll = true;
    this._forceFocused = true;
  }

  _describeReference(entry, reference, exact = false) {
    const worldDirection = this.camera.position.clone().sub(reference.center).normalize();
    const localDirection = rotateY(worldDirection, -reference.yaw, new THREE.Vector3());
    // Focused cards use exact directions for angular-error measurements. The
    // refresh threshold, rather than a bucket boundary, decides when to bake.
    const view = referenceViewKey(
      localDirection, reference.yaw, exact ? 0 : this.settings.angleStep
    );
    const distance = this.camera.position.distanceTo(reference.center);
    const perspective = exact && this.settings.focusedProjection === 'perspective'
      && distance <= Math.max(0, this.settings.nearDistance ?? 60);
    view.projection = perspective ? 'perspective' : 'orthographic';
    if (perspective) {
      view.captureDistance = distance / Math.max(0.0001, reference.scale || 1);
    }
    const band = resolutionBandForDistance(distance, this.settings, entry.band);
    const size = resolveCaptureSize(
      this.settings.captureSize, band, this.settings, this.maxCaptureSize
    );
    return {
      reference, view, band, size, distance, worldDirection, localDirection,
      key: `${this._lightKey}|${view.key}|${view.projection}|${size}:${band}`,
    };
  }

  estimateCaptureMemory(size = this.settings.captureSize) {
    const bytesPerPixel = this.targetType === THREE.HalfFloatType ? 8 : 4;
    const samples = this.antialias ? 4 : 1;
    const scale = Math.max(1, this.settings.nearScale, this.settings.midScale, this.settings.farScale);
    const pixels = Math.max(16, size * scale) * Math.max(16, size * scale);
    const perTarget = pixels * (bytesPerPixel + 4) * samples
      + (samples > 1 ? pixels * bytesPerPixel : 0);
    const plannedTargets = this.assets.length + this.settings.historyLimit * 2;
    return perTarget * plannedTargets;
  }

  _configureLights(center, distance, size, placementYaw) {
    const direction = (light) => rotateY(
      light.position.clone().sub(light.target.position).normalize(),
      -placementYaw,
      new THREE.Vector3()
    );
    const sunDirection = direction(this.lights.sun);
    this.captureSun.color.copy(this.lights.sun.color);
    this.captureSun.intensity = this.lights.sun.intensity;
    this.captureSun.position.copy(center).addScaledVector(sunDirection, distance);
    this.captureSun.target.position.copy(center);
    this.captureSun.target.updateMatrixWorld();
    this.captureSun.castShadow = this.settings.selfShadows;
    this.captureSun.shadow.mapSize.copy(this.lights.sun.shadow.mapSize);
    this.captureSun.shadow.bias = this.lights.sun.shadow.bias;
    this.captureSun.shadow.normalBias = this.lights.sun.shadow.normalBias;
    this.captureSun.shadow.radius = this.lights.sun.shadow.radius;
    const shadowCamera = this.captureSun.shadow.camera;
    const radius = size * 0.75;
    shadowCamera.left = -radius;
    shadowCamera.right = radius;
    shadowCamera.top = radius;
    shadowCamera.bottom = -radius;
    shadowCamera.near = 0.1;
    shadowCamera.far = distance + size * 4 + 10;
    shadowCamera.updateProjectionMatrix();

    const fillDirection = direction(this.lights.fill);
    this.captureFill.color.copy(this.lights.fill.color);
    this.captureFill.intensity = this.lights.fill.intensity;
    this.captureFill.position.copy(center).addScaledVector(fillDirection, distance);
    this.captureFill.target.position.copy(center);
    this.captureFill.target.updateMatrixWorld();
    this.captureHemi.color.copy(this.lights.hemi.color);
    this.captureHemi.groundColor.copy(this.lights.hemi.groundColor);
    this.captureHemi.intensity = this.lights.hemi.intensity;
    this.captureAmbient.color.copy(this.lights.ambient.color);
    this.captureAmbient.intensity = this.lights.ambient.intensity;
  }

  _capture(entry, view, captureSize, outputTarget = null) {
    const target = outputTarget || entry.target || this._createTarget(entry, captureSize);
    if (!outputTarget) entry.target = target;
    if (target.width !== captureSize || target.height !== captureSize) {
      // Only an incoming/spare target is resized. The displayed target is never
      // resized in place during a focused transition.
      target.setSize(captureSize, captureSize);
    }
    entry.resolutionSize = captureSize;
    const metrics = assetMetrics(entry.asset);
    const center = metrics.center;
    const worldSize = metrics.size;
    const half = worldSize * 0.5;
    const perspective = view.projection === 'perspective';
    const distance = perspective
      ? Math.max(0.1, view.captureDistance ?? worldSize * 3 + 10)
      : worldSize * 3 + 10;
    const camera = perspective ? this.focusedCaptureCamera : this.captureCamera;
    if (perspective) {
      // Preserve the complete tree in the square card while retaining the
      // perspective distortion of the actual close relative camera position.
      const fitFov = THREE.MathUtils.radToDeg(
        2 * Math.atan((worldSize * 0.58) / Math.max(0.1, distance))
      );
      camera.fov = THREE.MathUtils.clamp(fitFov, 5, 140);
      camera.aspect = 1;
      camera.near = Math.max(0.01, distance - worldSize * 2);
      camera.far = distance + worldSize * 4 + 10;
    } else {
      camera.left = -half;
      camera.right = half;
      camera.top = half;
      camera.bottom = -half;
      camera.near = 0.1;
      camera.far = distance + worldSize * 4 + 10;
    }
    camera.updateProjectionMatrix();
    camera.position.copy(center).addScaledVector(view.direction, distance);
    camera.up.copy(Math.abs(view.direction.y) > 0.999 ? POLE_UP : WORLD_UP);
    camera.lookAt(center);
    camera.updateMatrixWorld();
    this._configureLights(
      center, Math.max(distance, worldSize * 3 + 10), worldSize, view.placementYaw
    );
    this.captureScene.environment = this.scene.environment;

    for (const asset of this.assets) asset.group.visible = asset === entry.asset;
    const renderer = this.renderer;
    const previousTarget = renderer.getRenderTarget();
    const previousClearColor = renderer.getClearColor(new THREE.Color());
    const previousClearAlpha = renderer.getClearAlpha();
    const previousAutoClear = renderer.autoClear;
    const previousShadowAutoUpdate = renderer.shadowMap.autoUpdate;
    try {
      renderer.setRenderTarget(target);
      renderer.setClearColor(0x000000, 0);
      renderer.autoClear = true;
      renderer.shadowMap.autoUpdate = true;
      renderer.render(this.captureScene, camera);
    } finally {
      renderer.setRenderTarget(previousTarget);
      renderer.setClearColor(previousClearColor, previousClearAlpha);
      renderer.autoClear = previousAutoClear;
      renderer.shadowMap.autoUpdate = previousShadowAutoUpdate;
      for (const asset of this.assets) asset.group.visible = false;
    }
    return target;
  }

  update(force = false, deltaSeconds = 1 / 60) {
    this._syncPlacementProvider();
    this.group.visible = true;
    this.individualGroup.visible = true;
    const dt = Math.max(0, deltaSeconds);
    if (this.settings.cacheMode === 'sticky') {
      return this._updateSticky(force, dt);
    }
    return this._updateAllVisible(force, dt);
  }

  _updateAllVisible(force = false, deltaSeconds = 1 / 60) {
    this._syncTerrain();
    const firstUpdate = !this._initialized;
    this._time += deltaSeconds;
    this.camera.updateMatrixWorld();
    const movement = cameraMovement(
      this.camera,
      this._lastCameraPosition,
      this._lastCameraForward,
      this.settings.cameraAngleEpsilon,
      this.settings.positionEpsilon
    );
    this.stats.cameraChanged = movement.changed;
    this.stats.cacheMode = 'all';
    if (firstUpdate) this._idleTime = deltaSeconds;
    else if (movement.changed) this._idleTime = 0;
    else this._idleTime += deltaSeconds;
    this._frustumMatrix.multiplyMatrices(
      this.camera.projectionMatrix, this.camera.matrixWorldInverse
    );
    this._frustum.setFromProjectionMatrix(this._frustumMatrix);
    const nextLightKey = lightingKey(this.lights);
    const lightingChanged = nextLightKey !== this._lightKey;
    this._lightKey = nextLightKey;
    const forceAll = force || this._forceAll || lightingChanged || firstUpdate;
    const forceFocused = force || this._forceFocused;
    this._forceAll = false;
    this._forceFocused = false;

    const visible = this.assets.map(() => []);
    const allVisible = [];
    let culled = 0;
    for (const placement of this.placements) {
      const metrics = assetMetrics(this.assets[placement.variant]);
      this._sphere.center.copy(placement.center);
      this._sphere.radius = metrics.size * placement.scale * 0.75;
      if (this._frustum.intersectsSphere(this._sphere)) {
        visible[placement.variant].push(placement);
        allVisible.push(placement);
      } else culled++;
    }
    this.stats.visibleCards = allVisible.length;
    this.stats.culledTrees = culled;
    this.stats.capturesThisFrame = 0;
    this.stats.staleCaptures = 0;
    this.stats.pendingCaptures = 0;
    this.stats.pendingBaselines = 0;
    this.stats.transitioning = 0;

    for (const entry of this.entries) this._advanceBase(entry, deltaSeconds);
    for (const record of this.individualCaches.values()) {
      this._advanceIndividual(record, deltaSeconds);
    }

    const desired = this.assets.map(() => null);
    for (let index = 0; index < this.assets.length; index++) {
      const items = visible[index];
      if (!items.length) continue;
      const reference = selectReference(items, this.camera, this.settings.referenceMode);
      if (reference) desired[index] = this._describeReference(this.entries[index], reference);
    }

    // The centre-view tree always gets a private, double-buffered card in both
    // modes. This is the card the user is actively inspecting while panning.
    const active = this._selectStickyFocus(allVisible, deltaSeconds);
    this.stats.activeTreeId = active?.id ?? -1;
    let record = active ? this.individualCaches.get(active.id) : null;
    if (active && !record) record = this._createIndividualRecord(active);
    if (record) record.lastUsed = this._time;
    const activeDescriptor = active
      ? this._describeReference(record || this.entries[active.variant], active, true) : null;
    let capturedBaseline = -1;
    if (record && activeDescriptor) {
      const base = this.entries[active.variant];
      if (!record.target && base.target) this._attachBaseline(record);
      if (!record.target && !base.target) {
        if (this._refreshBase(active.variant, activeDescriptor)) {
          capturedBaseline = active.variant;
          this._attachBaseline(record);
        }
      } else if (this._recordNeedsCapture(record, activeDescriptor, forceFocused)) {
        this._refreshIndividual(record, activeDescriptor);
      }
    }
    // Free shared targets borrowed by older focused cards before refreshing
    // those baselines. Each record keeps its old image throughout this fade.
    if (!forceFocused && this.stats.capturesThisFrame < 1) {
      this._refreshNextBorrowedRecord();
    }

    if (forceAll) {
      this._allForcePending ||= new Set();
      for (let index = 0; index < desired.length; index++) {
        if (desired[index]) this._allForcePending.add(index);
      }
    }
    if (this._allForcePending) {
      for (const index of this._allForcePending) {
        if (!desired[index]) this._allForcePending.delete(index);
      }
    }

    const idle = this._idleTime >= this.settings.captureIdleDelay;
    const refreshAngle = THREE.MathUtils.degToRad(this.settings.refreshAngle);
    const hardAngle = THREE.MathUtils.degToRad(this.settings.hardRefreshAngle);
    const eligible = [];
    for (let index = 0; index < desired.length; index++) {
      const entry = this.entries[index];
      const descriptor = desired[index];
      if (!descriptor || entry.pending || this._baselineBorrowed(index)) continue;
      const resolutionChanged = !entry.target
        || entry.target.width !== descriptor.size || entry.target.height !== descriptor.size;
      const angle = entry.target
        ? directionAngle(entry.worldDirection, descriptor.worldDirection) : Infinity;
      const positionDelta = entry.capturePosition
        ? this.camera.position.distanceTo(entry.capturePosition) : Infinity;
      const viewChanged = entry.view?.projection !== descriptor.view.projection
        || entry.lightKey !== this._lightKey;
      const bucketChanged = this.settings.angleStep > 0 && entry.key !== descriptor.key;
      const hardRefresh = entry.target && angle >= hardAngle;
      const due = idle && (angle >= refreshAngle
        || positionDelta >= this.settings.refreshDistance
        || resolutionChanged || viewChanged || bucketChanged);
      if (forceAll || this._allForcePending?.has(index) || !entry.target
        || hardRefresh || due) eligible.push(index);
    }

    let captured = -1;
    if (eligible.length && this.stats.capturesThisFrame < 1) {
      captured = eligible.find((index) => index >= this._baselineCursor) ?? eligible[0];
      if (this._refreshBase(captured, desired[captured])) {
        this._allForcePending?.delete(captured);
        capturedBaseline = captured;
      } else {
        captured = -1;
      }
      this._baselineCursor = (captured + 1) % Math.max(1, this.assets.length);
    }
    if (this._allForcePending?.size === 0) this._allForcePending = null;

    const pending = new Set(this._allForcePending || []);
    let blending = 0;
    for (let index = 0; index < this.assets.length; index++) {
      const entry = this.entries[index];
      const batch = this.batches[index];
      const descriptor = desired[index];
      const items = visible[index].filter((placement) => (
        !this.individualCaches.get(placement.id)?.target
      ));
      batch.setItems(items);
      if (!descriptor) {
        batch.setMap(null);
        continue;
      }
      batch.setTransition(
        entry.target?.texture || null,
        entry.pending?.target?.texture || null,
        entry.blend
      );
      if (entry.pending) {
        pending.add(index);
        if (entry.target) blending++;
      }
      if (!entry.target) {
        pending.add(index);
        this.stats.pendingBaselines++;
        continue;
      }
      if (captured === index || capturedBaseline === index) continue;
      const resolutionChanged = entry.target.width !== descriptor.size
        || entry.target.height !== descriptor.size;
      const keyChanged = entry.key !== descriptor.key;
      this.stats.cacheHits++;
      if (eligible.includes(index) || keyChanged || resolutionChanged) this.stats.staleCaptures++;
      if (eligible.includes(index)) pending.add(index);
    }

    this._evictIndividualRecords(active?.id ?? -1, allVisible);
    for (const record of this.individualCaches.values()) {
      const isVisible = allVisible.includes(record.placement);
      if (record.transitioning) blending++;
      record.batch.setItems(isVisible && record.target ? [record.placement] : []);
      record.batch.setTransition(
        isVisible ? record.target?.texture || null : null,
        isVisible ? record.pending?.target?.texture || null : null,
        record.blend
      );
      this._updateRecordDirection(record, deltaSeconds);
      if (isVisible && record.target) this.stats.cacheHits++;
    }
    this.stats.transitioning = blending;
    this.stats.pendingCaptures = pending.size
      + [...this.individualCaches.values()].filter((item) => !item.target).length;
    this.stats.providerChunks = this.placementProvider?.chunks?.size || 0;
    this._lastCameraPosition = this.camera.position.clone();
    this._lastCameraForward = movement.forward.clone();
    this._initialized = true;
    this.stats.individualCaches = this.individualCaches.size;
    this._updateMemoryStats();
    return this.stats;
  }

  _createIndividualRecord(placement) {
    const asset = this.assets[placement.variant];
    const base = this.entries[placement.variant];
    const baselineAvailable = !!base.target && !base.pending;
    const record = {
      placement,
      asset,
      index: `tree-${placement.id}`,
      // A new focused card can borrow its variant baseline until its first
      // private capture is ready. The baseline is never owned or overwritten
      // by this record.
      target: baselineAvailable ? base.target : null,
      key: baselineAvailable ? base.key : '',
      reference: baselineAvailable ? base.reference : null,
      view: baselineAvailable ? base.view : null,
      band: base.band,
      resolutionSize: baselineAvailable ? base.resolutionSize : 0,
      ownsTarget: false,
      hasPrivateCapture: false,
      spareTarget: null,
      pending: null,
      transitioning: false,
      transitionElapsed: 0,
      settleTarget: null,
      settleFrom: 0,
      settleElapsed: 0,
      blend: 0,
      createdAt: this._time,
      lastUsed: this._time,
      lastCapturePosition: null,
      lastCaptureDirection: null,
      renderDirection: this.camera.position.clone().sub(placement.center).normalize(),
      lightKey: '',
      batch: new CachedCardBatch(asset, 1, this.windUniforms, {
        alphaToCoverage: this.antialias,
        uvWind: this.settings.uvWind,
      }),
    };
    this.individualCaches.set(placement.id, record);
    this.individualGroup.add(record.batch.mesh);
    this.stats.individualCaches = this.individualCaches.size;
    return record;
  }

  _disposeIndividualRecord(record) {
    if (record.ownsTarget) record.target?.dispose();
    record.spareTarget?.dispose();
    record.pending?.target?.dispose();
    record.batch.dispose();
  }

  _evictIndividualRecords(activeId = -1, visiblePlacements = []) {
    const excess = this.individualCaches.size - this.settings.historyLimit;
    if (excess <= 0) return;
    const candidates = [...this.individualCaches.values()]
      .filter((record) => record.placement.id !== activeId
        && !visiblePlacements.includes(record.placement)
        && !record.pending && !record.transitioning)
      .sort((a, b) => a.lastUsed - b.lastUsed);
    let remaining = excess;
    for (const record of candidates) {
      if (remaining <= 0) break;
      this._disposeIndividualRecord(record);
      this.individualCaches.delete(record.placement.id);
      remaining--;
    }
    this.stats.individualCaches = this.individualCaches.size;
  }

  _attachBaseline(record) {
    const base = this.entries[record.placement.variant];
    if (!base.target || base.pending || record.hasPrivateCapture) return;
    record.target = base.target;
    record.key = base.key;
    record.reference = base.reference;
    record.view = base.view;
    record.band = base.band;
    record.resolutionSize = base.resolutionSize;
    record.ownsTarget = false;
    record.lastCapturePosition = base.capturePosition?.clone() || null;
    record.lastCaptureDirection = base.worldDirection?.clone() || null;
    record.lightKey = base.lightKey || '';
  }

  _seedBaselineFromRecord(record) {
    const base = this.entries[record.placement.variant];
    if (base.target || !record.target) return;
    base.target = record.target;
    base.key = record.key;
    base.reference = record.reference;
    base.view = record.view;
    base.band = record.band;
    base.resolutionSize = record.resolutionSize;
    base.worldDirection = record.worldDirection?.clone() || null;
    base.capturePosition = record.lastCapturePosition?.clone() || null;
    base.lightKey = record.lightKey || this._lightKey;
    // The baseline now owns this first image. The focused record borrows it
    // until its next private capture, so retiring it must not dispose the
    // background's texture.
    record.ownsTarget = false;
  }

  _copyBaseCapture(entry, source) {
    entry.key = source.key;
    entry.band = source.band;
    entry.resolutionSize = source.resolutionSize;
    entry.reference = source.reference;
    entry.view = source.view;
    entry.worldDirection = source.worldDirection?.clone() || null;
    entry.capturePosition = source.capturePosition?.clone() || null;
    entry.lightKey = source.lightKey || this._lightKey;
  }

  _recordBorrowsBaseline(record) {
    const base = this.entries[record.placement.variant];
    return !!(record.target && !record.ownsTarget && base.target === record.target);
  }

  _baselineBorrowed(index) {
    const target = this.entries[index].target;
    if (!target) return false;
    for (const record of this.individualCaches.values()) {
      if (record.target === target && this._recordBorrowsBaseline(record)) return true;
    }
    return false;
  }

  _refreshNextBorrowedRecord() {
    if (this.stats.capturesThisFrame >= 1
      || this._idleTime < this.settings.captureIdleDelay) return false;
    const records = [...this.individualCaches.values()]
      .filter((record) => this._recordBorrowsBaseline(record)
        && !record.pending && !record.transitioning)
      .sort((a, b) => a.lastUsed - b.lastUsed);
    for (const record of records) {
      const descriptor = this._describeReference(record, record.placement, true);
      if (this._refreshIndividual(record, descriptor)) return true;
    }
    return false;
  }

  _promoteBase(entry) {
    const pending = entry.pending;
    if (!pending) return;
    // A focused card may have borrowed the old image after capture started.
    // Keep the completed image available until that borrower switches away.
    if (entry.target && this._baselineBorrowed(entry.index)) return;
    const oldTarget = entry.target;
    entry.target = pending.target;
    this._copyBaseCapture(entry, pending);
    if (oldTarget && oldTarget !== entry.target) {
      if (entry.spareTarget && entry.spareTarget !== oldTarget) entry.spareTarget.dispose();
      entry.spareTarget = oldTarget;
    }
    entry.pending = null;
    entry.blend = 0;
    entry.transitionElapsed = 0;
  }

  _advanceBase(entry, deltaSeconds) {
    if (!entry.pending) return;
    if (!entry.target) {
      this._promoteBase(entry);
      return;
    }
    const duration = this.settings.transitionDuration;
    if (duration <= 0) {
      this._promoteBase(entry);
      return;
    }
    entry.transitionElapsed += deltaSeconds;
    entry.blend = smooth01(entry.transitionElapsed / duration);
    if (entry.blend >= 1) this._promoteBase(entry);
  }

  _refreshBase(index, descriptor) {
    const entry = this.entries[index];
    if (entry.pending || this._baselineBorrowed(index)) return false;
    if (!entry.target) {
      this._capture(entry, descriptor.view, descriptor.size);
      this._copyBaseCapture(entry, {
        ...descriptor,
        resolutionSize: descriptor.size,
        capturePosition: this.camera.position,
        lightKey: this._lightKey,
      });
      this.stats.captures++;
      this.stats.capturesThisFrame++;
      return true;
    }
    const pending = {
      asset: entry.asset,
      index: entry.index,
      target: entry.spareTarget || null,
      key: descriptor.key,
      reference: descriptor.reference,
      view: descriptor.view,
      band: descriptor.band,
      resolutionSize: descriptor.size,
      worldDirection: descriptor.worldDirection?.clone() || null,
      capturePosition: this.camera.position.clone(),
      lightKey: this._lightKey,
    };
    entry.spareTarget = null;
    this._capture(pending, descriptor.view, descriptor.size);
    entry.pending = pending;
    entry.blend = 0;
    entry.transitionElapsed = 0;
    this.stats.captures++;
    this.stats.capturesThisFrame++;
    if (this.settings.transitionDuration <= 0) this._promoteBase(entry);
    return true;
  }

  _promoteIndividual(record) {
    const pending = record.pending;
    if (!pending) return;
    const oldTarget = record.target;
    const oldOwned = record.ownsTarget;
    record.target = pending.target;
    record.key = pending.key;
    record.band = pending.band;
    record.resolutionSize = pending.resolutionSize;
    record.reference = pending.reference;
    record.view = pending.view;
    record.worldDirection = pending.worldDirection?.clone() || null;
    record.ownsTarget = true;
    record.hasPrivateCapture = true;
    record.lastCapturePosition = pending.capturePosition?.clone() || null;
    record.lastCaptureDirection = pending.worldDirection?.clone() || null;
    record.lightKey = pending.lightKey || this._lightKey;
    if (oldOwned && oldTarget && oldTarget !== record.target) {
      if (record.spareTarget && record.spareTarget !== oldTarget) record.spareTarget.dispose();
      // Retain the retired private target as the next incoming buffer. It is
      // not sampled during the transition and can be resized safely later.
      record.spareTarget = oldTarget;
    }
    record.pending = null;
    record.transitioning = false;
    record.transitionElapsed = 0;
    record.settleTarget = null;
    record.settleFrom = 0;
    record.settleElapsed = 0;
    record.blend = 0;
  }

  _discardIndividualPending(record) {
    const pending = record.pending;
    if (!pending) return;
    if (pending.target && pending.target !== record.target) {
      if (record.spareTarget && record.spareTarget !== pending.target) {
        record.spareTarget.dispose();
      }
      record.spareTarget = pending.target;
    }
    record.pending = null;
    record.transitioning = false;
    record.transitionElapsed = 0;
    record.settleTarget = null;
    record.settleFrom = 0;
    record.settleElapsed = 0;
    record.blend = 0;
  }

  _captureAngularBlend(record) {
    const oldDirection = record.lastCaptureDirection;
    const newDirection = record.pending?.worldDirection;
    if (!oldDirection || !newDirection
      || directionAngle(oldDirection, newDirection) < 1e-5) return 1;
    const live = this.camera.position.clone().sub(record.placement.center);
    if (live.lengthSq() < 1e-12) return 1;
    live.normalize();
    const fromOld = directionAngle(oldDirection, live);
    const fromNew = directionAngle(newDirection, live);
    const total = fromOld + fromNew;
    if (!Number.isFinite(total) || total < 1e-6) return 1;
    return THREE.MathUtils.clamp(fromOld / total, 0, 1);
  }

  _advanceIndividual(record, deltaSeconds) {
    if (!record.pending) return;
    if (!record.target) {
      this._promoteIndividual(record);
      return;
    }
    const duration = this.settings.transitionDuration;
    if (duration <= 0) {
      this._promoteIndividual(record);
      return;
    }
    record.transitioning = true;
    record.transitionElapsed += deltaSeconds;
    const angular = this._captureAngularBlend(record);
    if (record.settleTarget !== null && record.settleTarget !== undefined) {
      record.settleElapsed += deltaSeconds;
      const amount = smooth01(record.settleElapsed / duration);
      record.blend = THREE.MathUtils.lerp(record.settleFrom, record.settleTarget, amount);
      if (amount >= 1) {
        if (record.settleTarget > 0.5) this._promoteIndividual(record);
        else this._discardIndividualPending(record);
      }
      return;
    }
    const time = THREE.MathUtils.clamp(record.transitionElapsed / duration, 0, 1);
    // At capture time the live view is normally the incoming view, so the
    // temporal envelope starts at zero. If the camera reverses, angular weight
    // pulls the image back toward the old capture instead of snapping forward.
    record.blend = smooth01(time) * angular;
    if (time > 0 && angular <= 0.0001) {
      this._discardIndividualPending(record);
      return;
    }
    if (time < 1) return;
    if (angular >= 0.9999) {
      this._promoteIndividual(record);
      return;
    }
    if (record.transitionElapsed >= duration * 2) {
      // Do not hold two images forever at an intermediate angle. Settle to the
      // nearer endpoint smoothly, then allow the normal refresh scheduler to
      // request a more appropriate view.
      record.settleTarget = angular >= 0.5 ? 1 : 0;
      record.settleFrom = record.blend;
      record.settleElapsed = 0;
    }
  }

  _refreshIndividual(record, descriptor) {
    // Stage into a separate target. The currently displayed target and key are
    // deliberately left untouched until the coverage-safe transition finishes.
    if (record.pending || this.stats.capturesThisFrame >= 1) return false;
    const pending = {
      asset: record.asset,
      index: record.index,
      target: record.spareTarget || null,
      key: descriptor.key,
      reference: descriptor.reference,
      view: descriptor.view,
      band: descriptor.band,
      resolutionSize: descriptor.size,
      worldDirection: descriptor.worldDirection?.clone() || null,
      capturePosition: this.camera.position.clone(),
      lightKey: this._lightKey,
    };
    record.spareTarget = null;
    this._capture(pending, descriptor.view, descriptor.size);
    record.pending = pending;
    record.transitionElapsed = 0;
    record.settleTarget = null;
    record.settleFrom = 0;
    record.settleElapsed = 0;
    record.blend = 0;
    record.transitioning = !!record.target;
    this.stats.captures++;
    this.stats.capturesThisFrame++;
    if (!record.target || this.settings.transitionDuration <= 0) {
      this._promoteIndividual(record);
    }
    return true;
  }

  _recordNeedsCapture(record, descriptor, force = false) {
    if (record.pending || record.transitioning) return false;
    if (force) return true;
    const idle = this._idleTime >= this.settings.captureIdleDelay;
    const angle = directionAngle(record.lastCaptureDirection, descriptor.worldDirection);
    const hardAngle = THREE.MathUtils.degToRad(this.settings.hardRefreshAngle);
    if (!record.hasPrivateCapture) {
      return (Number.isFinite(angle) && angle >= hardAngle)
        || (idle && this._time - record.createdAt >= this.settings.focusDwell);
    }
    if (angle >= hardAngle) return true;
    if (!idle) return false;
    const refreshAngle = THREE.MathUtils.degToRad(this.settings.refreshAngle);
    const positionDelta = record.lastCapturePosition
      ? this.camera.position.distanceTo(record.lastCapturePosition) : Infinity;
    const resolutionChanged = record.target && (
      record.target.width !== descriptor.size || record.target.height !== descriptor.size
    );
    const projectionChanged = record.view?.projection !== descriptor.view.projection;
    return angle >= refreshAngle
      || positionDelta >= this.settings.refreshDistance
      || resolutionChanged
      || projectionChanged
      || record.lightKey !== this._lightKey;
  }

  _focusAngle(placement) {
    const forward = this.camera.getWorldDirection(new THREE.Vector3());
    const toTree = placement.center.clone().sub(this.camera.position);
    if (toTree.lengthSq() < 1e-12 || forward.dot(toTree) <= 0) return Infinity;
    return forward.angleTo(toTree.normalize());
  }

  _selectStickyFocus(candidates, deltaSeconds) {
    const manual = this.settings.activeTreeId >= 0
      ? candidates.find((placement) => placement.id === this.settings.activeTreeId) : null;
    if (manual) {
      this._focusedPlacement = manual;
      this._focusCandidate = null;
      this._focusCandidateTime = 0;
      this.stats.focusCandidateId = -1;
      return manual;
    }
    const best = selectReference(candidates, this.camera, 'center');
    const current = this._focusedPlacement;
    if (current && candidates.includes(current) && best && best.id !== current.id) {
      const hysteresis = THREE.MathUtils.degToRad(this.settings.focusHysteresis);
      // A new tree must be clearly closer to the view axis before it can even
      // begin the dwell timer. This prevents centre-FOV flicker between trees.
      if (this._focusAngle(best) + hysteresis < this._focusAngle(current)) {
        if (this._focusCandidate?.id !== best.id) {
          this._focusCandidate = best;
          this._focusCandidateTime = 0;
        }
        this._focusCandidateTime += deltaSeconds;
        this.stats.focusCandidateId = best.id;
        if (this._focusCandidateTime >= this.settings.focusDwell) {
          this._focusedPlacement = best;
          this._focusCandidate = null;
          this._focusCandidateTime = 0;
          this.stats.focusCandidateId = -1;
          return best;
        }
        return current;
      }
    }
    if (!best || !current || !candidates.includes(current) || best.id === current.id) {
      this._focusedPlacement = best;
    }
    this._focusCandidate = null;
    this._focusCandidateTime = 0;
    this.stats.focusCandidateId = -1;
    return this._focusedPlacement;
  }

  _updateRecordDirection(record, deltaSeconds) {
    const live = this.camera.position.clone().sub(record.placement.center);
    if (live.lengthSq() < 1e-12) return;
    live.normalize();
    if (!record.renderDirection || record.renderDirection.lengthSq() < 1e-12) {
      record.renderDirection = live.clone();
    }
    const response = 1 - Math.exp(-deltaSeconds * this.settings.directionSmoothing);
    slerpDirection(record.renderDirection, live, response, record.renderDirection);
    const lag = directionAngle(record.renderDirection, live);
    const maximum = THREE.MathUtils.degToRad(this.settings.maxDirectionLag);
    if (lag > maximum && lag > 1e-6) {
      slerpDirection(record.renderDirection, live, 1 - maximum / lag, record.renderDirection);
    }
    record.batch.setViewDirection(record.renderDirection);
  }

  _nextMissingBaseline(desired) {
    const count = desired.length;
    if (!count) return -1;
    for (let offset = 0; offset < count; offset++) {
      const index = (this._baselineCursor + offset) % count;
      if (desired[index] && !this.entries[index].target) {
        this._baselineCursor = (index + 1) % count;
        return index;
      }
    }
    return -1;
  }

  _updateSticky(force = false, deltaSeconds = 1 / 60) {
    this._syncTerrain();
    const firstUpdate = !this._initialized;
    this._time += deltaSeconds;
    this.camera.updateMatrixWorld();
    const movement = cameraMovement(
      this.camera,
      this._lastCameraPosition,
      this._lastCameraForward,
      this.settings.cameraAngleEpsilon,
      this.settings.positionEpsilon
    );
    this.stats.cameraChanged = movement.changed;
    this.stats.cacheMode = 'sticky';
    if (firstUpdate) this._idleTime = deltaSeconds;
    else if (movement.changed) this._idleTime = 0;
    else this._idleTime += deltaSeconds;
    this._frustumMatrix.multiplyMatrices(
      this.camera.projectionMatrix, this.camera.matrixWorldInverse
    );
    this._frustum.setFromProjectionMatrix(this._frustumMatrix);
    this._lightKey = lightingKey(this.lights);
    // A force request in sticky mode is always focused-only. In particular,
    // update(true) must never fan out into three variant captures.
    const forceFocused = force || this._forceFocused || this._forceAll;
    this._forceAll = false;
    this._forceFocused = false;

    const visible = this.assets.map(() => []);
    const allVisible = [];
    let culled = 0;
    for (const placement of this.placements) {
      const metrics = assetMetrics(this.assets[placement.variant]);
      this._sphere.center.copy(placement.center);
      this._sphere.radius = metrics.size * placement.scale * 0.75;
      if (this._frustum.intersectsSphere(this._sphere)) {
        visible[placement.variant].push(placement);
        allVisible.push(placement);
      } else culled++;
    }
    this.stats.visibleCards = allVisible.length;
    this.stats.culledTrees = culled;
    this.stats.capturesThisFrame = 0;
    this.stats.staleCaptures = 0;
    this.stats.pendingCaptures = 0;
    this.stats.pendingBaselines = 0;
    this.stats.transitioning = 0;

    // Finish older fades before considering a new capture. A record never
    // needs a third target while its incoming image is being displayed.
    for (const entry of this.entries) this._advanceBase(entry, deltaSeconds);
    for (const record of this.individualCaches.values()) {
      this._advanceIndividual(record, deltaSeconds);
    }

    const desired = this.assets.map(() => null);
    for (let index = 0; index < this.assets.length; index++) {
      const items = visible[index];
      if (!items.length) continue;
      const reference = selectReference(items, this.camera, 'center');
      if (reference) desired[index] = this._describeReference(this.entries[index], reference);
    }

    const active = this._selectStickyFocus(allVisible, deltaSeconds);
    this.stats.activeTreeId = active?.id ?? -1;
    let record = active ? this.individualCaches.get(active.id) : null;
    if (active && !record) record = this._createIndividualRecord(active);
    if (record) record.lastUsed = this._time;
    const activeDescriptor = active
      ? this._describeReference(record || this.entries[active.variant], active, true) : null;
    let capturedBaseline = -1;

    if (record && activeDescriptor) {
      const base = this.entries[active.variant];
      if (!record.target && base.target) this._attachBaseline(record);
      if (!record.target && !base.target) {
        // The first private image also seeds a previously missing baseline.
        // There is no second render and no blank background frame.
        this._refreshIndividual(record, activeDescriptor);
        this._seedBaselineFromRecord(record);
        capturedBaseline = active.variant;
      } else if (this._recordNeedsCapture(record, activeDescriptor, forceFocused)) {
        this._refreshIndividual(record, activeDescriptor);
      }
    }

    // Free borrowed baselines before filling missing background images. Both
    // paths share the same hard one-capture budget.
    if (!forceFocused && this.stats.capturesThisFrame < 1) {
      this._refreshNextBorrowedRecord();
    }
    if (!forceFocused && this.stats.capturesThisFrame < 1
      && (firstUpdate || this._idleTime >= this.settings.captureIdleDelay)) {
      const index = this._nextMissingBaseline(desired);
      if (index >= 0) {
        this._refreshBase(index, desired[index]);
        capturedBaseline = index;
        if (record && !record.target && record.placement.variant === index) {
          this._attachBaseline(record);
        }
      }
    }

    // Visible history is retired only after it leaves the frustum; otherwise
    // enforcing the LRU limit would itself cause an on-screen baseline pop.
    this._evictIndividualRecords(active?.id ?? -1, allVisible);

    // Base batches contain only trees without a displayable individual image.
    // A record with no image yet remains in its baseline batch as a fallback.
    for (let index = 0; index < this.assets.length; index++) {
      const entry = this.entries[index];
      const batch = this.batches[index];
      const items = visible[index].filter((placement) => (
        !this.individualCaches.get(placement.id)?.target
      ));
      batch.setItems(items);
      batch.setTransition(
        entry.target?.texture || null,
        entry.pending?.target?.texture || null,
        entry.blend
      );
      if (entry.pending && entry.target) this.stats.transitioning++;
      if (!entry.target) {
        if (desired[index]) this.stats.pendingBaselines++;
      } else if (capturedBaseline !== index) {
        this.stats.cacheHits++;
        if (desired[index] && entry.key !== desired[index].key) this.stats.staleCaptures++;
      }
    }

    // Previous focused trees retain their own latest image. Only the active
    // record can stage new work; all records can finish an already-started fade.
    for (const record of this.individualCaches.values()) {
      const isVisible = allVisible.includes(record.placement);
      if (record.transitioning) this.stats.transitioning++;
      record.batch.setItems(isVisible && record.target ? [record.placement] : []);
      record.batch.setTransition(
        isVisible ? record.target?.texture || null : null,
        isVisible ? record.pending?.target?.texture || null : null,
        record.blend
      );
      this._updateRecordDirection(record, deltaSeconds);
      if (isVisible && record.target) this.stats.cacheHits++;
    }

    this.stats.pendingCaptures = this.stats.pendingBaselines
      + this.entries.filter((entry) => entry.pending).length
      + [...this.individualCaches.values()].filter((item) => !item.target).length;
    this._lastCameraPosition = this.camera.position.clone();
    this._lastCameraForward = movement.forward.clone();
    this._initialized = true;
    this.stats.individualCaches = this.individualCaches.size;
    this._updateMemoryStats();
    return this.stats;
  }

  _captureTargets() {
    const targets = new Set();
    for (const entry of this.entries) {
      if (entry.target) targets.add(entry.target);
      if (entry.spareTarget) targets.add(entry.spareTarget);
      if (entry.pending?.target) targets.add(entry.pending.target);
    }
    for (const record of this.individualCaches.values()) {
      if (record.target) targets.add(record.target);
      if (record.spareTarget) targets.add(record.spareTarget);
      if (record.pending?.target) targets.add(record.pending.target);
    }
    return [...targets];
  }

  _updateMemoryStats() {
    const memory = this.getCaptureMemory();
    this.stats.captureMiB = memory.miB;
    this.stats.actualCaptureSizes = this.entries
      .map((entry) => entry.target?.width || '-').join(' / ');
    const largestTarget = Math.max(0, ...this._captureTargets().map((target) => target.width || 0));
    this.stats.memoryWarning = memory.miB > 256 || largestTarget >= 2048
      ? 'Large capture targets: depth, MSAA, and recapture cost can be substantial.'
      : '';
  }

  getCaptureMemory() {
    const bytesPerPixel = this.targetType === THREE.HalfFloatType ? 8 : 4;
    const samples = this.antialias ? 4 : 1;
    let bytes = 0;
    let colorBytes = 0;
    let depthBytes = 0;
    let views = 0;
    for (const target of this._captureTargets()) {
      views++;
      const pixels = target.width * target.height;
      const color = pixels * bytesPerPixel;
      const depth = pixels * 4;
      colorBytes += color;
      depthBytes += depth;
      bytes += (color + depth) * samples + (samples > 1 ? color : 0);
    }
    return {
      bytes,
      miB: bytes / (1024 * 1024),
      views,
      colorBytes,
      depthBytes,
      estimate: 'conservative unique color + depth, including MSAA/resolve and transition buffers',
    };
  }

  dispose() {
    this.clearIndividualCaches();
    for (const batch of this.batches) batch.dispose();
    this.batches = [];
    for (const target of this._captureTargets()) target.dispose();
    for (const asset of this.assets) asset.dispose();
    this.group.removeFromParent();
    this.individualGroup.removeFromParent();
    this.captureScene.clear();
    this.placements = [];
  }
}
