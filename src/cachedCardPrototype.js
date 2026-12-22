import * as THREE from 'three';
import { mulberry32 } from './textures.js';

const TAU = Math.PI * 2;
const WORLD_UP = new THREE.Vector3(0, 1, 0);
const POLE_UP = new THREE.Vector3(0, 0, -1);
const ASSET_METRICS = new WeakMap();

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
export function createPrototypePlacements(count, variantCount = 3, seed = 7, radius = 140) {
  const total = Math.max(0, Math.floor(count));
  const variants = Math.max(1, Math.floor(variantCount));
  const outerRadius = Math.max(12, radius);
  const random = mulberry32((seed * 31 + 917) >>> 0);
  const placements = [];
  for (let index = 0; index < total; index++) {
    const angle = index * 2.399963229728653 + (random() - 0.5) * 0.24;
    const distance = 10 + Math.sqrt(random()) * (outerRadius - 10);
    placements.push({
      id: index,
      position: new THREE.Vector3(
        Math.cos(angle) * distance + (random() - 0.5) * 2,
        0,
        Math.sin(angle) * distance + (random() - 0.5) * 2
      ),
      variant: Math.floor(random() * variants) % variants,
      yaw: random() * TAU,
      scale: 0.80 + random() * 0.36,
      phase: random() * TAU,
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
  uniform float uTime;
  uniform float uWindStrength;
  uniform float uUvWind;
  uniform float uAlphaTest;
  varying vec2 vCardUv;
  varying float vCardHeight;
  varying float vCardPhase;
  varying vec3 vCardWorldPosition;

  vec4 cachedCardSample() {
    float flutter = uUvWind * uWindStrength * vCardHeight;
    vec2 uv = vCardUv;
    uv.x += sin(uTime * 3.1 + vCardPhase + vCardHeight * 5.0) * 0.0022 * flutter;
    uv.y += cos(uTime * 2.7 + vCardPhase * 1.3 + vCardHeight * 4.0) * 0.0014 * flutter;
    return texture2D(uMap, clamp(uv, 0.0, 1.0));
  }
`;

/** One instanced draw per model variant, sampling one shared 2D capture. */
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
    this.material.customProgramCacheKey = () => 'foliage-cached-card-prototype-v1';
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
    this.material.uniforms.uMap.value = texture || null;
    this.mesh.visible = this.mesh.count > 0 && !!texture;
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
    this.mesh.visible = count > 0 && !!this.material.uniforms.uMap.value;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
    this._items = null;
  }
}

/**
 * Experimental shared-view cache. One offscreen PBR render is made per visible
 * model variant when its reference view/light key changes. No grove cards and
 * no per-frame CPU readback are used.
 */
export class CachedCardPrototype {
  constructor({
    scene, renderer, camera, assets, lights, windUniforms, terrain = null,
    antialias = false, settings = {},
  }) {
    this.scene = scene;
    this.renderer = renderer;
    this.camera = camera;
    this.assets = assets;
    this.lights = lights;
    this.windUniforms = windUniforms;
    this.terrain = terrain;
    this.antialias = antialias;
    this.settings = {
      treeCount: 600,
      radius: 140,
      seed: 7,
      captureSize: 256,
      angleStep: 15,
      cacheMode: 'sticky',
      activeVariant: -1,
      positionEpsilon: 0.0001,
      referenceMode: 'nearest',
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
    this.captureScene = new THREE.Scene();
    this.captureCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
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
      activeVariant: -1,
      cameraChanged: false,
      captureSize: this.settings.captureSize,
      maxCaptureSize: this.maxCaptureSize,
      actualCaptureSizes: '',
      targetType: halfFloat ? 'rgba16f' : 'rgba8',
      captureMiB: 0,
      memoryWarning: '',
    };
    this._rebuildPlacements();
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

  _rebuildPlacements() {
    for (const batch of this.batches) batch.dispose();
    this.batches = [];
    this.placements = createPrototypePlacements(
      this.settings.treeCount, this.assets.length, this.settings.seed, this.settings.radius
    );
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
    for (const entry of this.entries) entry.key = '';
    this._terrainSeed = this.terrain?.seed;
    this._terrainHeightfield = this.terrain?.heightfield;
    this._forceAll = true;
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
      this.refreshTerrain();
    }
  }

  refreshTerrain() {
    for (const placement of this.placements) {
      if (this.terrain) placement.position.y = this.terrain.getHeight(placement.position.x, placement.position.z);
      updatePlacementCenter(placement, this.assets[placement.variant]);
    }
    for (const batch of this.batches) batch.invalidateItems();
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
    this.settings.cacheMode = value;
    this.stats.cacheMode = value;
  }

  setActiveVariant(value) {
    this.settings.activeVariant = THREE.MathUtils.clamp(
      Math.round(value), -1, this.assets.length - 1
    );
    this.stats.activeVariant = this.settings.activeVariant;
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
  }

  invalidate() {
    // Explicit edits and the manual button refresh all visible types once,
    // including in sticky mode. Ordinary camera movement does not call this.
    this._forceAll = true;
  }

  _describeReference(entry, reference) {
    const worldDirection = this.camera.position.clone().sub(reference.center).normalize();
    const localDirection = rotateY(worldDirection, -reference.yaw, new THREE.Vector3());
    const view = referenceViewKey(localDirection, reference.yaw, this.settings.angleStep);
    const distance = this.camera.position.distanceTo(reference.center);
    const band = resolutionBandForDistance(distance, this.settings, entry.band);
    const size = resolveCaptureSize(
      this.settings.captureSize, band, this.settings, this.maxCaptureSize
    );
    return {
      reference, view, band, size, distance,
      key: `${this._lightKey}|${view.key}|${size}:${band}`,
    };
  }

  estimateCaptureMemory(size = this.settings.captureSize) {
    const bytesPerPixel = this.targetType === THREE.HalfFloatType ? 8 : 4;
    const samples = this.antialias ? 4 : 1;
    const scale = Math.max(1, this.settings.nearScale, this.settings.midScale, this.settings.farScale);
    const pixels = Math.max(16, size * scale) * Math.max(16, size * scale);
    const perTarget = pixels * (bytesPerPixel + 4) * samples
      + (samples > 1 ? pixels * bytesPerPixel : 0);
    return perTarget * this.assets.length;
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

  _capture(entry, view, captureSize) {
    if (!entry.target) entry.target = this._createTarget(entry, captureSize);
    else if (entry.target.width !== captureSize || entry.target.height !== captureSize) {
      entry.target.setSize(captureSize, captureSize);
    }
    entry.resolutionSize = captureSize;
    const metrics = assetMetrics(entry.asset);
    const center = metrics.center;
    const worldSize = metrics.size;
    const half = worldSize * 0.5;
    const distance = worldSize * 3 + 10;
    const camera = this.captureCamera;
    camera.left = -half;
    camera.right = half;
    camera.top = half;
    camera.bottom = -half;
    camera.near = 0.1;
    camera.far = distance + worldSize * 4 + 10;
    camera.updateProjectionMatrix();
    camera.position.copy(center).addScaledVector(view.direction, distance);
    camera.up.copy(Math.abs(view.direction.y) > 0.999 ? POLE_UP : WORLD_UP);
    camera.lookAt(center);
    camera.updateMatrixWorld();
    this._configureLights(center, distance, worldSize, view.placementYaw);
    this.captureScene.environment = this.scene.environment;

    for (const asset of this.assets) asset.group.visible = asset === entry.asset;
    const renderer = this.renderer;
    const previousTarget = renderer.getRenderTarget();
    const previousClearColor = renderer.getClearColor(new THREE.Color());
    const previousClearAlpha = renderer.getClearAlpha();
    const previousAutoClear = renderer.autoClear;
    const previousShadowAutoUpdate = renderer.shadowMap.autoUpdate;
    try {
      renderer.setRenderTarget(entry.target);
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
  }

  update(force = false) {
    this._syncTerrain();
    this.camera.updateMatrixWorld();
    const movement = cameraMovement(
      this.camera,
      this._lastCameraPosition,
      this._lastCameraForward,
      this.settings.angleStep,
      this.settings.positionEpsilon
    );
    this.stats.cameraChanged = movement.changed;
    this._frustumMatrix.multiplyMatrices(
      this.camera.projectionMatrix, this.camera.matrixWorldInverse
    );
    this._frustum.setFromProjectionMatrix(this._frustumMatrix);
    const nextLightKey = lightingKey(this.lights);
    const lightingChanged = nextLightKey !== this._lightKey;
    this._lightKey = nextLightKey;
    const forceAll = force || this._forceAll || lightingChanged || !this._initialized;
    this._forceAll = false;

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

    // Compute desired views first. Sticky mode uses these for staleness stats
    // without touching non-active targets.
    const desired = this.assets.map(() => null);
    for (let index = 0; index < this.assets.length; index++) {
      const items = visible[index];
      this.batches[index].setItems(items);
      if (!items.length) {
        this.batches[index].setMap(null);
        continue;
      }
      const reference = selectReference(items, this.camera, this.settings.referenceMode);
      if (reference) desired[index] = this._describeReference(this.entries[index], reference);
    }

    let activeVariant = -1;
    if (this.settings.cacheMode === 'sticky') {
      if (this.settings.activeVariant >= 0 && desired[this.settings.activeVariant]) {
        activeVariant = this.settings.activeVariant;
      } else {
        activeVariant = selectReference(
          allVisible, this.camera, this.settings.referenceMode
        )?.variant ?? -1;
      }
    }
    this.stats.activeVariant = activeVariant;

    for (let index = 0; index < this.assets.length; index++) {
      const entry = this.entries[index];
      const batch = this.batches[index];
      const descriptor = desired[index];
      if (!descriptor) {
        batch.setMap(null);
        continue;
      }
      const resolutionChanged = !entry.target
        || entry.target.width !== descriptor.size || entry.target.height !== descriptor.size;
      const keyChanged = entry.key !== descriptor.key;
      let shouldCapture = forceAll || resolutionChanged || keyChanged;
      if (!forceAll && this.settings.cacheMode === 'sticky' && index !== activeVariant) {
        shouldCapture = false;
      }
      if (!forceAll && this.settings.cacheMode === 'all' && movement.changed) {
        shouldCapture = true;
      }

      if (shouldCapture) {
        this._capture(entry, descriptor.view, descriptor.size);
        entry.key = descriptor.key;
        entry.band = descriptor.band;
        entry.resolutionSize = descriptor.size;
        entry.reference = descriptor.reference;
        entry.view = descriptor.view;
        this.stats.captures++;
        this.stats.capturesThisFrame++;
      } else {
        if (entry.target) {
          this.stats.cacheHits++;
          if (keyChanged || resolutionChanged) this.stats.staleCaptures++;
        } else {
          this.stats.pendingCaptures++;
        }
      }
      batch.setMap(entry.target?.texture || null);
    }

    this._lastCameraPosition = this.camera.position.clone();
    this._lastCameraForward = movement.forward.clone();
    this._initialized = true;
    const memory = this.getCaptureMemory();
    this.stats.captureMiB = memory.miB;
    this.stats.actualCaptureSizes = this.entries
      .map((entry) => entry.target?.width || '-').join(' / ');
    const largestTarget = Math.max(0, ...this.entries.map((entry) => entry.target?.width || 0));
    this.stats.memoryWarning = memory.miB > 256 || largestTarget >= 2048
      ? 'Large capture targets: depth, MSAA, and recapture cost can be substantial.'
      : '';
    return this.stats;
  }

  getCaptureMemory() {
    const bytesPerPixel = this.targetType === THREE.HalfFloatType ? 8 : 4;
    const samples = this.antialias ? 4 : 1;
    let bytes = 0;
    let colorBytes = 0;
    let depthBytes = 0;
    let views = 0;
    for (const entry of this.entries) {
      if (!entry.target) continue;
      views++;
      const pixels = entry.target.width * entry.target.height;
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
      estimate: 'conservative color + depth, including MSAA/resolve',
    };
  }

  dispose() {
    for (const batch of this.batches) batch.dispose();
    this.batches = [];
    for (const entry of this.entries) entry.target?.dispose();
    for (const asset of this.assets) asset.dispose();
    this.group.removeFromParent();
    this.captureScene.clear();
    this.placements = [];
  }
}
