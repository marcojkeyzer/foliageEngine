import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import GUI from 'three/addons/libs/lil-gui.module.min.js';
import { createGroundTexture } from './textures.js';
import { createTextureCache, createTreeView } from './treeView.js';
import { windUniforms } from './wind.js';
import { Forest } from './forest.js';
import { PerformanceMonitor } from './performance.js';
import { FlyControls } from './flyControls.js';
import { LookControls } from './lookControls.js';
import {
  exportForestPackage, readForestPackage, readCapturePixels, downloadBytes,
} from './captureStore.js';
import {
  normalizeMemoryBudget, resolveMemoryBudgets, MiB,
} from './memory.js';
import { detectCompressionSupport } from './textureCompression.js';
import { formatCaptureError } from './captureDiagnostics.js';
import { TerrainModule, BIOME_IDS } from './terrain/index.js';
import { TreeSpawnStream, TREE_VARIATIONS, createVariantParams } from './tree/index.js';
import { StoneField } from './stone/index.js';
import { PlayerController } from './player/index.js';
import { installGlobalMenu, installSceneFocus } from './uiControls.js';

const query = new URLSearchParams(location.search);
const queryNumber = (key, fallback) => {
  const value = query.get(key);
  return value !== null && Number.isFinite(parseInt(value, 10)) ? parseInt(value, 10) : fallback;
};
const queryFloat = (key, fallback) => {
  const value = query.get(key);
  return value !== null && Number.isFinite(Number.parseFloat(value)) ? Number.parseFloat(value) : fallback;
};
const initialShadowSize = THREE.MathUtils.clamp(queryNumber('shadowSize', 1024), 512, 4096);
const proceduralWorld = query.get('world') === 'procedural' || query.get('terrain') === '1';
const playerInitiallyEnabled = query.get('player') === '1'
  || (proceduralWorld && query.get('player') !== '0');
const initialViewBlend = query.get('viewBlend') !== null
  ? (query.get('viewBlend') === 'blended' ? 'blended' : 'sharp')
  : (proceduralWorld ? 'blended' : 'sharp');
const antialiasEnabled = query.get('msaa') !== '0';
const memoryUiMaximum = Math.max(4096, queryNumber('memoryUiMax', 16384));
const basePixelRatio = Math.min(window.devicePixelRatio || 1, 2);
const initialResolutionScale = THREE.MathUtils.clamp(
  queryFloat('resolutionScale', proceduralWorld ? 0.75 : 1), 0.5, 1.5
);

/* ============================================================
   Renderer / scene / camera
   ============================================================ */
const container = document.getElementById('app');
// Three requests an alpha canvas by default. An explicitly opaque context
// prevents fractional card coverage from compositing the page through leaves.
// It also lets baked cards use MSAA alpha-to-coverage with correct depth order.
const canvas = document.createElement('canvas');
const context = canvas.getContext('webgl2', {
  alpha: false,
  depth: true,
  stencil: false,
  antialias: antialiasEnabled,
  premultipliedAlpha: true,
  preserveDrawingBuffer: false,
  powerPreference: 'high-performance',
  failIfMajorPerformanceCaveat: false,
});
if (!context) throw new Error('Foliage requires a WebGL2 context.');
const renderer = new THREE.WebGLRenderer({
  canvas, context, antialias: antialiasEnabled, powerPreference: 'high-performance',
});
renderer.info.autoReset = false; // manual reset includes color + shadow passes
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(basePixelRatio * initialResolutionScale);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.outputColorSpace = THREE.SRGBColorSpace;
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const forestEnabled = query.get('forest') !== '0';
// The hero-only URL retains the original framing atmosphere exactly. The
// forest view extends the ground and fog far enough to read dense groves.
scene.fog = forestEnabled
  ? new THREE.Fog(0xb8d0e6, 60, 360)
  : new THREE.Fog(0xb8d0e6, 45, 130);

const camera = new THREE.PerspectiveCamera(
  40, window.innerWidth / window.innerHeight, 0.1, proceduralWorld ? 1800 : 1000
);
camera.position.set(11, 7, 13);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 5, 0);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.minDistance = 2.5;
controls.maxDistance = proceduralWorld ? Infinity : 60;
controls.minPolarAngle = 0;
controls.maxPolarAngle = Math.PI;
const flyControls = new FlyControls(camera, controls, { speed: 14 });

/* ============================================================
   Sky dome + sun
   ============================================================ */
const skyUniforms = {
  uZenith: { value: new THREE.Color(0x2b5c9e) },
  uHorizon: { value: new THREE.Color(0xb8d0e6) },
  uGround: { value: new THREE.Color(0xaebfc4) },
  uSunDir: { value: new THREE.Vector3(0, 1, 0) },
  uSunColor: { value: new THREE.Color(0xfff2d6) },
};

const skyDome = new THREE.Mesh(
  new THREE.SphereGeometry(1, 32, 16),
  new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true,
    depthFunc: THREE.LessEqualDepth,
    fog: false,
    uniforms: skyUniforms,
    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_Position.z = gl_Position.w;
      }
    `,
    fragmentShader: /* glsl */`
      uniform vec3 uZenith;
      uniform vec3 uHorizon;
      uniform vec3 uGround;
      uniform vec3 uSunDir;
      uniform vec3 uSunColor;
      varying vec3 vDir;
      void main() {
        vec3 dir = normalize(vDir);
        float h = dir.y;
        vec3 col = h >= 0.0
          ? mix(uHorizon, uZenith, pow(clamp(h, 0.0, 1.0), 0.45))
          : mix(uHorizon, uGround, pow(clamp(-h, 0.0, 1.0), 0.5));
        float sd = max(dot(dir, normalize(uSunDir)), 0.0);
        float glow = pow(sd, 6.0) * 0.35 + pow(sd, 48.0) * 0.6;
        float disc = smoothstep(0.9973, 0.9990, sd);
        col += uSunColor * (glow + disc * 1.5);
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }
    `,
  })
);
skyDome.scale.setScalar(100);
// Draw last at the far plane: covered pixels fail the depth test instead of
// shading a full-screen sky and then shading terrain/foliage over it.
skyDome.renderOrder = 1000;
skyDome.frustumCulled = false;
scene.add(skyDome);

const sun = new THREE.DirectionalLight(0xfff1dc, 3.4);
sun.castShadow = true;
sun.shadow.mapSize.set(initialShadowSize, initialShadowSize);
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 90;
sun.shadow.camera.left = -13;
sun.shadow.camera.right = 13;
sun.shadow.camera.top = 17;
sun.shadow.camera.bottom = -6;
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.04;
sun.shadow.radius = 2;
scene.add(sun);
scene.add(sun.target);

const hemi = new THREE.HemisphereLight(0xbcd4e6, 0x4a5a36, 0.95);
scene.add(hemi);
const fill = new THREE.DirectionalLight(0xaec4d8, 0.6);
fill.position.set(-12, 8, -6);
scene.add(fill);
const ambient = new THREE.AmbientLight(0x556677, 0.15);
scene.add(ambient);

const sunPosition = new THREE.Vector3();
function updateSun(elevation, azimuth) {
  const phi = THREE.MathUtils.degToRad(90 - elevation);
  const theta = THREE.MathUtils.degToRad(azimuth);
  sunPosition.setFromSphericalCoords(1, phi, theta);
  skyUniforms.uSunDir.value.copy(sunPosition);
  sun.position.copy(sunPosition).multiplyScalar(45);
  sun.target.position.set(0, 4, 0);
  fill.position.set(-sunPosition.x * 20, 10, -sunPosition.z * 20);

  const warmth = THREE.MathUtils.clamp(1 - elevation / 55, 0, 1);
  sun.color.setHSL(0.10 - warmth * 0.045, 0.30 + warmth * 0.4, 0.95 - warmth * 0.12);
  sun.intensity = 3.9 - warmth * 1.9;
  hemi.intensity = 0.95 - warmth * 0.25;
}

/* ============================================================
   Ground / independent procedural terrain module
   ============================================================ */
const terrain = proceduralWorld ? new TerrainModule({
  scene,
  seed: queryNumber('seed', 7),
  chunkSize: queryNumber('terrainChunkSize', 120),
  segments: queryNumber('terrainSegments', 12),
  viewDistance: queryNumber('terrainChunks', 4),
  textureSize: queryNumber('terrainTextureSize', 128),
  heightOptions: {
    amplitude: queryFloat('terrainAmplitude', 32),
    scale: queryFloat('terrainScale', 240),
    baseHeight: queryFloat('terrainBaseHeight', 0),
    mountainHeight: queryFloat('mountainHeight', 48),
    mountainScale: queryFloat('mountainScale', 720),
    mountainCoverage: queryFloat('mountainCoverage', 0.52),
  },
  biomeOptions: {
    scale: queryFloat('biomeScale', 420),
    treeLine: queryFloat('treeLine', 12),
    forcedBiome: query.get('biome') && query.get('biome') !== 'auto'
      && BIOME_IDS.includes(query.get('biome')) ? query.get('biome') : null,
  },
}) : null;
terrain?.update(camera.position, true);
if (terrain) {
  camera.position.y += terrain.getHeight(camera.position.x, camera.position.z);
  controls.target.y += terrain.getHeight(0, 0);
}

let ground = null;
if (!proceduralWorld) {
  const groundTex = createGroundTexture(512, 7);
  const groundRadius = forestEnabled ? 600 : 110;
  groundTex.repeat.set(forestEnabled ? 140 : 26, forestEnabled ? 140 : 26);
  ground = new THREE.Mesh(
    new THREE.CircleGeometry(groundRadius, 80),
    new THREE.MeshStandardMaterial({ map: groundTex, roughness: 1.0, metalness: 0.0 })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);
}

/* ============================================================
   Shared tree parameters and reusable assets
   ============================================================ */
const params = {
  seed: 7,
  maxDepth: 5,
  trunkLength: 5.4,
  trunkRadius: 0.34,
  lengthDecay: 0.75,
  radiusDecay: 0.7,
  branchSpread: 0.6,
  leavesPerTip: 28,
  leafSize: 0.15,
};
params.seed = queryNumber('seed', params.seed);
params.maxDepth = queryNumber('depth', params.maxDepth);
params.leavesPerTip = queryNumber('leaves', params.leavesPerTip);

function treeParamsForVariant(index) {
  if (proceduralWorld) return createVariantParams(params, index);
  return {
    ...params,
    seed: params.seed + index * 101,
    bakedYaw: index === 0 ? 0 : (index / forestSettings.variants) * Math.PI * 2,
  };
}

const forestSettings = {
  enabled: forestEnabled,
  variants: queryNumber('variants', proceduralWorld ? TREE_VARIATIONS.length : 2),
  trees: queryNumber('trees', 14),
  groves: queryNumber('groves', 18),
  horizonDensity: query.get('horizon') !== null ? Number.parseFloat(query.get('horizon')) : 1,
  horizonRadius: queryNumber('horizonRadius', proceduralWorld ? 480 : 450),
  fogNear: queryNumber('fogNear', 60),
  fogFar: queryNumber('fogFar', 600),
  fogAmount: query.get('fogAmount') !== null ? Number.parseFloat(query.get('fogAmount')) : 1,
  density: 1.0,
  maxFull: queryNumber('maxFull', proceduralWorld ? 0 : 4),
  impostorOnly: query.get('impostorOnly') !== null
    ? query.get('impostorOnly') !== '0'
    : proceduralWorld,
  resolutionScale: initialResolutionScale,
  impostorAnisotropy: THREE.MathUtils.clamp(
    queryNumber('anisotropy', proceduralWorld ? 2 : 8), 1, 16
  ),
  captureSize: queryNumber('capture', proceduralWorld ? 128 : 64),
  captureViews: queryNumber('views', proceduralWorld ? 12 : 8),
  capturePitchStep: query.get('pitch') !== null
    ? Number.parseFloat(query.get('pitch')) : (proceduralWorld ? 30 : 45),
  memoryBudgetMiB: normalizeMemoryBudget(query.get('memoryBudget'), 1536),
  totalMemoryBudgetMiB: normalizeMemoryBudget(query.get('memoryTotalBudget'), 2048),
  captureAlphaTest: query.get('captureAlpha') !== null ? Number.parseFloat(query.get('captureAlpha')) : 0.02,
  captureStageTimeoutMs: THREE.MathUtils.clamp(queryNumber('captureTimeout', 120000), 1000, 600000),
  lightingMode: query.get('lighting') === 'relit' ? 'relit' : 'baked',
  textureCompression: query.get('compression') === 'off' ? 'off' : 'auto',
  lodBias: 1.0,
  texelsPerPixel: THREE.MathUtils.clamp(queryFloat('texelsPerPixel', 1), 0.5, 2),
  viewBlend: initialViewBlend,
  groveSnapshots: query.get('groveLOD') !== '0',
  layout: query.get('layout') === 'overlap' ? 'overlap' : 'random',
  impostorShadows: true,
  impostorReceiveShadows: query.get('receiveShadows') === '1',
  captureSelfShadows: query.get('captureSelfShadows') !== '0',
  sharpViews: initialViewBlend === 'sharp',
};

const spawnSettings = {
  density: queryFloat('spawnDensity', 0.42),
  randomRotations: query.get('randomRotations') === '1',
  spacing: queryFloat('spawnSpacing', 9),
  viewDistance: THREE.MathUtils.clamp(
    Math.ceil(forestSettings.horizonRadius / 96), 2, 12
  ),
};
const spawnStream = proceduralWorld ? new TreeSpawnStream({
  terrain,
  seed: params.seed,
  variantCount: forestSettings.variants,
  rules: {
    chunkSize: 96,
    viewDistance: spawnSettings.viewDistance,
    spacing: spawnSettings.spacing,
    baseProbability: spawnSettings.density,
    randomRotations: spawnSettings.randomRotations,
    clearingRadius: queryFloat('spawnClearing', 15),
  },
}) : null;
spawnStream?.update(camera.position, true);
const stoneSettings = {
  density: queryFloat('stoneDensity', 0.28),
  spacing: queryFloat('stoneSpacing', 18),
  viewDistance: spawnSettings.viewDistance,
};
const stoneStream = proceduralWorld ? new StoneField({
  scene,
  terrain,
  seed: params.seed,
  variantCount: queryNumber('stoneVariants', 6),
  detail: queryNumber('stoneDetail', 6),
  textureSize: queryNumber('stoneTextureSize', 128),
  rules: {
    chunkSize: 96,
    viewDistance: stoneSettings.viewDistance,
    spacing: stoneSettings.spacing,
    baseProbability: stoneSettings.density,
    clearingRadius: queryFloat('stoneClearing', 6),
  },
}) : null;
stoneStream?.update(camera.position, true);
let worldSeed = params.seed;
function syncWorldSeed() {
  if (!proceduralWorld || worldSeed === params.seed) return;
  worldSeed = params.seed;
  terrain.setSeed(worldSeed);
  spawnStream.setSeed(worldSeed);
  spawnStream.update(camera.position, true);
  stoneStream?.setSeed(worldSeed);
  stoneStream?.update(camera.position, true);
}

function updateFog() {
  if (!forestEnabled) return;
  const hadFog = !!scene.fog;
  const amount = THREE.MathUtils.clamp(forestSettings.fogAmount, 0, 1);
  if (amount <= 0) {
    scene.fog = null;
  } else {
    const near = Math.max(0, forestSettings.fogNear);
    const far = Math.max(near + 1, forestSettings.fogFar);
    if (!scene.fog) scene.fog = new THREE.Fog(0xb8d0e6, near, far);
    scene.fog.far = far;
    // Amount zero is handled above; lower nonzero values move the start of
    // fog toward the far plane instead of changing horizon tree density.
    scene.fog.near = THREE.MathUtils.lerp(far, near, amount);
  }
  if (hadFog !== !!scene.fog) {
    scene.traverse((object) => {
      const materials = Array.isArray(object.material)
        ? object.material
        : [object.material];
      for (const material of materials) {
        if (material) material.needsUpdate = true;
      }
    });
  }
}
updateFog();

const textures = createTextureCache();
let heroAsset = null;
let framed = false;

function disposeHero() {
  heroAsset?.dispose();
  heroAsset = null;
}

function frameTree(box) {
  const center = box.getCenter(new THREE.Vector3()).add(heroAsset?.group.position || new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  controls.target.copy(center);
  const fov = (camera.fov * Math.PI) / 180;
  const halfH = size.y * 0.5;
  const halfW = 0.5 * Math.hypot(size.x, size.z);
  const distH = halfH / Math.tan(fov / 2);
  const distW = halfW / (Math.tan(fov / 2) * camera.aspect);
  const dist = Math.max(distH, distW) * 1.16;
  const dir = new THREE.Vector3(0.60, 0.14, 0.78).normalize();
  camera.position.copy(center).addScaledVector(dir, dist);
  camera.near = Math.max(0.1, dist / 200);
  camera.far = Math.max(1000, dist * 30);
  camera.updateProjectionMatrix();
  controls.minDistance = dist * 0.25;
  controls.maxDistance = proceduralWorld
    ? Infinity
    : (forestEnabled ? Math.max(dist * 6, 220) : dist * 4);
  controls.update();
}

function frameOverlap() {
  const frame = forest.getOverlapFrame();
  if (!frame) return;
  const { center, direction, distance } = frame;
  controls.target.copy(center);
  // Symmetric yaw and equal radial distance keep the two perspective captures
  // comparable while preserving a slight depth offset for stacking tests.
  camera.position.copy(center).addScaledVector(direction, distance);
  camera.near = Math.max(0.1, distance / 200);
  camera.far = Math.max(1000, distance * 30);
  camera.updateProjectionMatrix();
  controls.update();
  camera.lookAt(center);
  camera.updateMatrixWorld();
  forest.update(true);
}

function buildTree() {
  const assetParams = proceduralWorld ? createVariantParams(params, 0) : params;
  heroAsset = createTreeView(assetParams, textures, windUniforms, {
    alphaToCoverage: context.getContextAttributes().antialias,
  });
  if (terrain) heroAsset.group.position.y = terrain.getHeight(0, 0);
  // Capture-only sources stay out of the runtime scene. Offscreen capture
  // clones use them directly; no main-renderer model buffers are needed.
  if (!forestSettings.impostorOnly) scene.add(heroAsset.group);
  else heroAsset.group.visible = false;
  if (!framed) {
    framed = true;
    frameTree(heroAsset.box);
  }
}

const loading = document.getElementById('loading');
function hideLoading() {
  loading?.classList.add('hidden');
}
function showLoading(message) {
  if (!loading) return;
  loading.classList.remove('hidden');
  const text = document.getElementById('loading-text');
  if (text && message) text.textContent = message;
}

const captureStatus = document.getElementById('capture-status');
function setCaptureStatus(message = '') {
  if (captureStatus) {
    captureStatus.textContent = message;
    captureStatus.classList.toggle('visible', !!message);
  }
  if (forestSettings.impostorOnly && loading && !loading.classList.contains('hidden')) {
    const text = document.getElementById('loading-text');
    if (text && message) text.textContent = message;
  }
}

const diagnosticsPanel = document.getElementById('capture-diagnostics');
const diagnosticsTitle = document.getElementById('capture-diagnostics-title');
const diagnosticsDetails = document.getElementById('capture-error-details');
const diagnosticsFallbacks = document.getElementById('capture-fallbacks');
let lastCaptureOperation = 'rebuild';

function captureErrorTitle() {
  return forestSettings.impostorOnly
    ? 'Capture failed — capture-only mode has no runtime 3D fallback'
    : 'Capture failed — full 3D geometry remains active';
}

function clearCaptureDiagnostics() {
  if (!diagnosticsPanel) return;
  diagnosticsPanel.hidden = true;
  diagnosticsDetails.textContent = '';
  diagnosticsFallbacks.textContent = '';
  diagnosticsTitle.textContent = captureErrorTitle();
}

function showCaptureError(error) {
  if (!diagnosticsPanel) return;
  diagnosticsPanel.hidden = false;
  diagnosticsTitle.textContent = captureErrorTitle();
  diagnosticsDetails.textContent = formatCaptureError(error);
  setCaptureStatus(forestSettings.impostorOnly
    ? 'capture failed · no runtime 3D fallback · use Retry capture'
    : 'capture failed · full geometry remains active · use Retry capture');
  if (window.__foliage) window.__foliage.ready = true;
}

function showCaptureFallback(report) {
  if (!diagnosticsPanel) return;
  diagnosticsPanel.hidden = false;
  if (!diagnosticsDetails.textContent) {
    diagnosticsTitle.textContent = 'Capture completed with a reported fallback';
    diagnosticsDetails.textContent = 'The capture remains usable, but its quality/memory characteristics changed:';
  }
  const line = `${report.asset} · view ${report.view ?? 'all'} · ${report.stage}\n`
    + `${report.underlyingError}\nFallback: ${report.fallback}`;
  diagnosticsFallbacks.textContent = [diagnosticsFallbacks.textContent, line].filter(Boolean).join('\n\n');
  setCaptureStatus(`capture fallback · ${report.asset} · ${report.stage} · see diagnostics`);
}

document.getElementById('capture-retry')?.addEventListener('click', () => {
  clearCaptureDiagnostics();
  if (lastCaptureOperation === 'placements') requestPlacements();
  else requestRebuild();
});
document.getElementById('capture-dismiss')?.addEventListener('click', clearCaptureDiagnostics);

const performanceMonitor = new PerformanceMonitor();
const performanceState = {
  fps: 0, frameMs: 0, worstFrameMs: 0, drawCalls: 0, triangles: 0,
  captureMB: 0, captureCpuMB: 0, captureTotalMB: 0, captureBudgetMB: forestSettings.memoryBudgetMiB,
  sceneMB: 0, transientMB: 0, totalMemoryMB: 0,
  memoryLimitMB: forestSettings.totalMemoryBudgetMiB,
  captureCurrentMB: 0, capturePeakMB: 0, capturePlannedPeakMB: 0,
  totalPeakMB: 0, totalPlannedPeakMB: 0, memoryRejection: '',
  compressionFormat: detectCompressionSupport(renderer)?.id || 'rgba8',
  captureViews: 0, captureSeconds: 0,
  benchmarkMode: 'auto', benchmarkResult: '',
  showOverlay: query.get('stats') !== '0',
};

const forest = new Forest({
  scene, renderer, camera, textures, windUniforms,
  lights: { sun, hemi, fill, ambient },
  settings: forestSettings,
  onProgress: ({ done, total, label, asset, view, stage, stageDone, stageTotal }) => {
    const progressDone = stageDone ?? done;
    const progressTotal = stageTotal ?? total;
    const percent = progressTotal > 1 ? ` · ${Math.round(progressDone / progressTotal * 100)}%` : '';
    const context = asset ? ` · ${asset}` : '';
    const viewLabel = Number.isInteger(view) ? ` · view ${view}` : '';
    const stageLabel = stage ? ` · ${stage}` : '';
    setCaptureStatus(`${label}${context}${viewLabel}${stageLabel}${percent}`);
  },
  onError: showCaptureError,
  onFallback: showCaptureFallback,
  placementProvider: spawnStream,
  variationFactory: proceduralWorld
    ? (index, baseParams) => createVariantParams(baseParams, index)
    : null,
});

let sceneMemoryCache = null;
let sceneMemoryScanAt = -Infinity;
const observedMemoryPeaks = { captureBytes: 0, totalBytes: 0 };
function getMemorySnapshot(refreshScene = false) {
  const now = performance.now();
  if (refreshScene || !sceneMemoryCache || now - sceneMemoryScanAt > 2000) {
    sceneMemoryCache = forest.getSceneMemory();
    sceneMemoryScanAt = now;
  }
  const captures = forest.getCaptureMemory();
  const transientBytes = forest.captureStats.transientBytes || 0;
  const captureBytes = captures.totalBytes + transientBytes;
  const totalBytes = captureBytes + sceneMemoryCache.bytes;
  const { captureLimitMiB, totalLimitMiB: limitMiB } = resolveMemoryBudgets(forestSettings);
  observedMemoryPeaks.captureBytes = Math.max(observedMemoryPeaks.captureBytes, captureBytes);
  observedMemoryPeaks.totalBytes = Math.max(observedMemoryPeaks.totalBytes, totalBytes);
  const captureOverBudget = captureBytes > captureLimitMiB * MiB;
  const totalOverBudget = totalBytes > limitMiB * MiB;
  const plannedRejection = forest.captureStats.rejectionReason || '';
  const captureRejection = captureOverBudget
    ? `Current capture uses ${(captureBytes / MiB).toFixed(1)} MiB, above the ${captureLimitMiB} MiB limit. Raise the limit or rebake with a smaller preset.`
    : plannedRejection.startsWith('Capture budget') ? plannedRejection : '';
  const totalRejection = totalOverBudget
    ? `Current total uses ${(totalBytes / MiB).toFixed(1)} MiB, above the ${limitMiB} MiB limit. Raise the limit or reduce scene/capture quality.`
    : plannedRejection.startsWith('Total budget') ? plannedRejection : '';
  return {
    captures,
    scene: sceneMemoryCache,
    transientBytes,
    transientMiB: transientBytes / MiB,
    captureBytes,
    captureMiB: captureBytes / MiB,
    capturePeakBytes: observedMemoryPeaks.captureBytes,
    capturePeakMiB: observedMemoryPeaks.captureBytes / MiB,
    captureLimitMiB,
    capturePlannedPeakMiB: (forest.captureStats.peakBytes || 0) / MiB,
    captureOverBudget,
    captureRejection,
    totalBytes,
    totalMiB: totalBytes / MiB,
    totalPeakBytes: observedMemoryPeaks.totalBytes,
    totalPeakMiB: observedMemoryPeaks.totalBytes / MiB,
    totalPlannedPeakMiB: (forest.captureStats.totalPeakBytes || 0) / MiB,
    limitMiB,
    overBudget: totalOverBudget,
    totalRejection,
    rejectionReason: [captureRejection, totalRejection].filter(Boolean).join('\n'),
  };
}

const perfOverlay = document.getElementById('perf-overlay');
function formatTriangles(value) {
  if (value >= 1e6) return `${(value / 1e6).toFixed(2)}M`;
  if (value >= 1e3) return `${(value / 1e3).toFixed(1)}K`;
  return `${Math.round(value)}`;
}
function updatePerformanceOverlay() {
  if (performanceState.benchmarkMode !== forest.benchmarkMode) performanceMonitor.reset();
  const live = performanceMonitor.live();
  Object.assign(performanceState, live);
  const snapshot = getMemorySnapshot();
  const memory = snapshot.captures;
  const roundedMiB = (value) => Number(value.toFixed(2));
  performanceState.captureMB = roundedMiB(memory.miB);
  performanceState.captureCpuMB = roundedMiB(memory.cpuMiB);
  performanceState.captureTotalMB = roundedMiB(memory.totalMiB);
  performanceState.captureBudgetMB = snapshot.captureLimitMiB;
  performanceState.captureCurrentMB = roundedMiB(snapshot.captureMiB);
  performanceState.capturePeakMB = roundedMiB(snapshot.capturePeakMiB);
  performanceState.capturePlannedPeakMB = roundedMiB(snapshot.capturePlannedPeakMiB);
  performanceState.totalPeakMB = roundedMiB(snapshot.totalPeakMiB);
  performanceState.totalPlannedPeakMB = roundedMiB(snapshot.totalPlannedPeakMiB);
  performanceState.memoryRejection = snapshot.rejectionReason;
  performanceState.sceneMB = roundedMiB(snapshot.scene.miB);
  performanceState.transientMB = roundedMiB(snapshot.transientMiB);
  performanceState.totalMemoryMB = roundedMiB(snapshot.totalMiB);
  performanceState.memoryLimitMB = snapshot.limitMiB;
  performanceState.compressionFormat = [...forest.treeCaptures, ...forest.groveCaptures]
    .find(Boolean)?.compression || detectCompressionSupport(renderer)?.id || 'rgba8';
  performanceState.captureViews = memory.views;
  performanceState.captureSeconds = forest.captureStats.lastDurationMs / 1000;
  performanceState.benchmarkMode = forest.benchmarkMode;
  if (!perfOverlay) return;
  perfOverlay.style.display = performanceState.showOverlay ? 'block' : 'none';
  const result = performanceState.benchmarkResult;
  perfOverlay.textContent =
    `${performanceState.fps.toFixed(1)} FPS · ${performanceState.frameMs.toFixed(1)} ms · ` +
    `${performanceState.drawCalls.toFixed(1)} calls · ${formatTriangles(performanceState.triangles)} tris\n` +
    `${forest.benchmarkMode.toUpperCase()}${forest.fullGeometryFallback ? ' · FULL 3D FALLBACK' : ''} · ${memory.miB.toFixed(1)} MiB GPU + ${memory.cpuMiB.toFixed(1)} MiB CPU · ${memory.views} views · LOD ${forest.stats.impostorLodAverage.toFixed(2)}` +
    (terrain
      ? `\nWORLD ${environment.biome} · ${terrain.chunks.size} terrain / ${spawnStream?.chunks.size || 0} tree chunks · ${forest.stats.culledTrees} culled`
      : '') +
    `\nCAPTURE current ${snapshot.captureMiB.toFixed(1)} · peak ${snapshot.capturePeakMiB.toFixed(1)} · limit ${snapshot.captureLimitMiB} MiB` +
    (snapshot.captureOverBudget ? ' · OVER' : '') +
    `\nTOTAL current ${snapshot.totalMiB.toFixed(1)} · peak ${snapshot.totalPeakMiB.toFixed(1)} · limit ${snapshot.limitMiB} MiB` +
    (snapshot.overBudget ? ' · OVER' : '') +
    (snapshot.rejectionReason ? `\n${snapshot.rejectionReason}` : '') +
    (result ? `\n${result}` : '');
}

/* ============================================================
   UI
   ============================================================ */
const environment = {
  elevation: 40,
  azimuth: 118,
  wind: forestSettings.lightingMode === 'baked' ? 0 : 1.0,
  autoRotate: false,
  flyEnabled: true,
  flySpeed: 14,
  shadowSize: initialShadowSize,
  cameraMode: 'orbit',
  playerEnabled: false,
  playerMode: query.get('playerMode') === 'first' ? 'first' : 'third',
  playerSpeed: queryFloat('playerSpeed', 5.2),
  biome: '—',
};
updateSun(environment.elevation, environment.azimuth);
windUniforms.uWindStrength.value = environment.wind;

function applyShadowSize(value) {
  const size = THREE.MathUtils.clamp(Math.round(value), 512, 4096);
  sun.shadow.mapSize.set(size, size);
  if (sun.shadow.map) {
    sun.shadow.map.dispose();
    sun.shadow.map = null;
  }
  if (sun.shadow.mapPass) {
    sun.shadow.mapPass.dispose();
    sun.shadow.mapPass = null;
  }
  sceneMemoryCache = null;
}

const lookControls = new LookControls(camera, controls, renderer.domElement, {
  center: new THREE.Vector3(0, (terrain?.getHeight(0, 0) ?? 0) + 5, 0),
  onModeChange: (mode) => {
    environment.cameraMode = mode;
    controls.autoRotate = environment.autoRotate && mode === 'orbit';
  },
});

const playerController = new PlayerController(camera, renderer.domElement, {
  scene,
  terrain,
  orbitControls: controls,
  lookControls,
  flyControls,
  mode: environment.playerMode,
  moveSpeed: environment.playerSpeed,
  onModeChange: (mode) => { environment.playerMode = mode; },
  onEnabledChange: (enabled) => {
    environment.playerEnabled = enabled;
    controls.autoRotate = false;
  },
});

function setPlayerEnabled(enabled) {
  const next = !!enabled;
  if (next && lookControls.mode !== 'orbit') lookControls.setMode('orbit');
  playerController.setEnabled(next);
  environment.playerEnabled = playerController.enabled;
  gui.controllersRecursive().forEach((controller) => controller.updateDisplay());
}

window.addEventListener('keydown', (event) => {
  if (event.code !== 'KeyP' || event.repeat
    || event.target?.closest?.('.lil-gui, input, textarea, select')) return;
  setPlayerEnabled(!playerController.enabled);
  event.preventDefault();
});

const gui = new GUI({ title: 'Foliage' });
const treeFolder = gui.addFolder('Tree');
treeFolder.add(params, 'seed', 1, 9999, 1).onFinishChange(requestRebuild);
treeFolder.add(params, 'maxDepth', 3, 7, 1).onFinishChange(requestRebuild);
treeFolder.add(params, 'trunkLength', 3, 8, 0.1).onFinishChange(requestRebuild);
treeFolder.add(params, 'trunkRadius', 0.15, 0.6, 0.01).onFinishChange(requestRebuild);
treeFolder.add(params, 'branchSpread', 0.2, 1.3, 0.02).onFinishChange(requestRebuild);
treeFolder.add(params, 'leavesPerTip', 4, 60, 1).onFinishChange(requestRebuild);
treeFolder.add(params, 'leafSize', 0.06, 0.4, 0.01).onFinishChange(requestRebuild);

const envFolder = gui.addFolder('Environment');
envFolder.add(environment, 'elevation', 2, 80, 1)
  .onChange((v) => updateSun(v, environment.azimuth))
  .onFinishChange(requestBakedLightingRebuild);
envFolder.add(environment, 'azimuth', 0, 360, 1)
  .onChange((v) => updateSun(environment.elevation, v))
  .onFinishChange(requestBakedLightingRebuild);
const windController = envFolder.add(environment, 'wind', 0, 3, 0.05).onChange((v) => {
  const baked = forestSettings.lightingMode === 'baked';
  if (baked) environment.wind = 0;
  windUniforms.uWindStrength.value = baked ? 0 : v;
  if (baked) windController.updateDisplay();
});
envFolder.add(environment, 'autoRotate').onChange((v) => {
  controls.autoRotate = v && lookControls.mode === 'orbit';
  controls.autoRotateSpeed = 0.6;
}).listen();
envFolder.add(environment, 'cameraMode', {
  'Orbit centre': 'orbit', 'Free look': 'look',
}).name('camera mode').onChange((v) => {
  if (playerController.enabled) setPlayerEnabled(false);
  lookControls.setMode(v);
}).listen();
envFolder.add({
  centre() {
    if (heroAsset) lookControls.setCenter(heroAsset.box.getCenter(new THREE.Vector3()));
    lookControls.setMode('orbit');
  },
}, 'centre').name('⌖ centre on tree');
envFolder.add(environment, 'flyEnabled').name('WASD fly').onChange((v) => {
  if (playerController.enabled) setPlayerEnabled(false);
  flyControls.setEnabled(v);
});
envFolder.add(environment, 'flySpeed', 2, 40, 1).name('fly speed').onChange((v) => { flyControls.speed = v; });
envFolder.add(environment, 'shadowSize', {
  '1024 · minimum': 1024,
  '2048 · balanced': 2048,
  '4096 · high': 4096,
}).name('shadow map').onFinishChange((value) => {
  applyShadowSize(value);
  requestBakedLightingRebuild();
});
envFolder.add(forestSettings, 'fogNear', 0, 1000, 10).name('fog near').onChange(updateFog);
envFolder.add(forestSettings, 'fogFar', 50, 2000, 10).name('fog far').onChange(updateFog);
envFolder.add(forestSettings, 'fogAmount', 0, 1, 0.05).name('fog amount').onFinishChange(updateFog);

const playerFolder = gui.addFolder('Player / world');
playerFolder.add({
  open() {
    const url = new URL(location.href);
    url.searchParams.set('world', proceduralWorld ? 'legacy' : 'procedural');
    url.searchParams.delete('terrain');
    url.searchParams.set('player', proceduralWorld ? '0' : '1');
    location.href = url.toString();
  },
}, 'open').name(proceduralWorld ? '○ open legacy world' : '🌲 open procedural world');
playerFolder.add(environment, 'playerEnabled').name('player mode · P').onChange(setPlayerEnabled).listen();
playerFolder.add(environment, 'playerMode', {
  'First person': 'first', 'Third person · V': 'third',
}).name('perspective').onChange((mode) => playerController.setMode(mode)).listen();
playerFolder.add(environment, 'playerSpeed', 1, 14, 0.1).name('move speed')
  .onChange((speed) => { playerController.moveSpeed = speed; });
playerFolder.add(environment, 'biome').name('current biome').listen();
if (terrain) {
  playerFolder.add(terrain, 'viewDistance', 2, 12, 1).name('terrain chunk radius')
    .onFinishChange((distance) => terrain.setViewDistance(distance));
  const biomeScaleControl = { value: terrain.biomeOptions.scale };
  const biomeTreeLineControl = { value: terrain.biomeOptions.treeLine };
  const biomeModeControl = { value: terrain.biomeOptions.forcedBiome || 'auto' };
  const applyBiomeOptions = (options) => {
    terrain.setBiomeOptions(options);
    terrain.update(camera.position, true);
    spawnStream?.setRules({});
    stoneStream?.setRules({});
    requestPlacements();
  };
  playerFolder.add(biomeScaleControl, 'value', 40, 1200, 10)
    .name('biome region scale').onFinishChange((value) => applyBiomeOptions({ scale: value }));
  playerFolder.add(biomeTreeLineControl, 'value', 1, 80, 1)
    .name('biome tree line').onFinishChange((value) => applyBiomeOptions({ treeLine: value }));
  playerFolder.add(biomeModeControl, 'value', {
    Automatic: 'auto',
    ...Object.fromEntries(BIOME_IDS.map((id) => [id, id])),
  }).name('forced biome').onFinishChange((value) => {
    applyBiomeOptions({ forcedBiome: value === 'auto' ? null : value });
  });
  const mountainControls = {
    height: terrain.heightfield.options.mountainHeight ?? 48,
    scale: terrain.heightfield.options.mountainScale ?? 720,
    coverage: terrain.heightfield.options.mountainCoverage ?? 0.52,
  };
  const applyMountainOptions = (options) => {
    terrain.setHeightOptions(options);
    terrain.update(camera.position, true);
    spawnStream?.setRules({});
    stoneStream?.setRules({});
    requestPlacements();
  };
  playerFolder.add(mountainControls, 'height', 0, 180, 1)
    .name('mountain height m').onFinishChange((value) => applyMountainOptions({ mountainHeight: value }));
  playerFolder.add(mountainControls, 'scale', 80, 2400, 20)
    .name('mountain range scale').onFinishChange((value) => applyMountainOptions({ mountainScale: value }));
  playerFolder.add(mountainControls, 'coverage', 0, 1, 0.01)
    .name('mountain coverage').onFinishChange((value) => applyMountainOptions({ mountainCoverage: value }));
}
if (stoneStream) {
  playerFolder.add(stoneSettings, 'density', 0, 1.5, 0.02)
    .name('stone probability').onFinishChange((value) => {
      stoneStream.setRules({ baseProbability: value });
      stoneStream.update(camera.position, true);
    });
  playerFolder.add(stoneSettings, 'spacing', 6, 40, 1)
    .name('stone spacing m').onFinishChange((value) => {
      stoneStream.setRules({ spacing: value });
      stoneStream.update(camera.position, true);
    });
  playerFolder.add(stoneSettings, 'viewDistance', 0, 12, 1)
    .name('stone chunk radius').onFinishChange((value) => {
      stoneStream.setRules({ viewDistance: value });
      stoneStream.update(camera.position, true);
    });
}
if (spawnStream) {
  playerFolder.add(spawnSettings, 'density', 0, 1.5, 0.02).name('spawn probability')
    .onFinishChange((density) => {
      spawnStream.setRules({ baseProbability: density });
      requestPlacements();
    });
  playerFolder.add(spawnSettings, 'spacing', 5, 20, 0.5).name('spawn spacing m')
    .onFinishChange((spacing) => {
      spawnStream.setRules({ spacing });
      requestPlacements();
    });
  playerFolder.add(spawnSettings, 'viewDistance', 2, 12, 1).name('tree chunk radius')
    .onFinishChange((viewDistance) => {
      spawnStream.setRules({ viewDistance });
      requestPlacements();
    });
  playerFolder.add(spawnSettings, 'randomRotations')
    .name('random tree rotations · off = stable').onFinishChange((value) => {
      spawnStream.setRules({ randomRotations: value });
      requestPlacements();
    });
}
playerFolder.add(forestSettings, 'impostorOnly').name('capture-only · no runtime trees')
  .onFinishChange(requestRebuild);
playerFolder.close();

const groveFolder = gui.addFolder('Grove / reusable LOD');
groveFolder.add(forestSettings, 'lightingMode', {
  'Baked PBR · fixed sun/yaw': 'baked',
  'Relightable G-buffer': 'relit',
}).name('lighting').onFinishChange(() => {
  if (forestSettings.lightingMode === 'baked') environment.wind = 0;
  windUniforms.uWindStrength.value = environment.wind;
  gui.controllersRecursive().forEach((controller) => controller.updateDisplay());
  requestRebuild();
});
groveFolder.add(forestSettings, 'textureCompression', {
  'Auto · BC7/ASTC/ETC2/BC3': 'auto',
  'Off · RGBA8': 'off',
}).name('texture compression').onFinishChange(requestRebuild);
groveFolder.add(forestSettings, 'layout', {
  'Random forest': 'random',
  'Two-tree overlap A/B': 'overlap',
}).name('layout').onFinishChange(requestPlacements);
groveFolder.add(forestSettings, 'trees', 0, 40, 1).name('near trees').onFinishChange(requestPlacements);
groveFolder.add(forestSettings, 'groves', 0, 120, 1).name('grove snapshots').onFinishChange(requestPlacements);
groveFolder.add(forestSettings, 'density', 0.4, 2.0, 0.05).name('grove density').onFinishChange(requestPlacements);
groveFolder.add(forestSettings, 'horizonDensity', 0, 4, 0.25).name('horizon density').onFinishChange(requestPlacements);
groveFolder.add(forestSettings, 'horizonRadius', 150, 600, 50).name('horizon radius').onFinishChange(requestPlacements);
groveFolder.add(forestSettings, 'groveSnapshots').name('use grove LOD').onFinishChange(requestPlacements);
groveFolder.add(forestSettings, 'lodBias', 0.6, 1.8, 0.05).name('quality / LOD bias').onChange(() => forest.update(true));
groveFolder.add(forestSettings, 'texelsPerPixel', 0.5, 2, 0.05)
  .name('capture texels / pixel').onChange(() => forest.update(true));
groveFolder.add(forestSettings, 'impostorAnisotropy', {
  '1× · fastest': 1, '2×': 2, '4×': 4, '8×': 8, '16×': 16,
}).name('capture anisotropy').onFinishChange(requestRebuild);
groveFolder.add(forestSettings, 'viewBlend', {
  'Sharp · nearest view': 'sharp',
  'Blended · coverage-safe': 'blended',
}).name('angle transitions').onChange((value) => forest.setViewBlend(value));
groveFolder.add(forestSettings, 'maxFull', 0, 8, 1).name('full background trees').onFinishChange(requestPlacements);
groveFolder.add(forestSettings, 'captureSize', 64, 768, 64).name('capture resolution').onFinishChange(requestRebuild);
groveFolder.add(forestSettings, 'captureViews', 4, 64, 4).name('yaw views / ring').onFinishChange(requestRebuild);
groveFolder.add(forestSettings, 'capturePitchStep', {
  '45°': 45, '30°': 30, '15°': 15, '10°': 10, '7.5°': 7.5, '5°': 5,
}).name('pitch step').onFinishChange(requestRebuild);
const capturePresets = {
  minimum() {
    Object.assign(forestSettings, { captureSize: 64, captureViews: 8, capturePitchStep: 45 });
    environment.shadowSize = 1024;
    applyShadowSize(environment.shadowSize);
    gui.controllersRecursive().forEach((controller) => controller.updateDisplay());
    requestRebuild();
  },
  low() {
    Object.assign(forestSettings, { captureSize: 128, captureViews: 12, capturePitchStep: 30 });
    environment.shadowSize = 2048;
    applyShadowSize(environment.shadowSize);
    gui.controllersRecursive().forEach((controller) => controller.updateDisplay());
    requestRebuild();
  },
  high() {
    Object.assign(forestSettings, { captureSize: 256, captureViews: 24, capturePitchStep: 15 });
    environment.shadowSize = 4096;
    applyShadowSize(environment.shadowSize);
    gui.controllersRecursive().forEach((controller) => controller.updateDisplay());
    requestRebuild();
  },
};
groveFolder.add(capturePresets, 'minimum').name('preset: minimum (default)');
groveFolder.add(capturePresets, 'low').name('preset: low memory');
groveFolder.add(capturePresets, 'high').name('preset: high quality');
groveFolder.add(forestSettings, 'captureAlphaTest', 0.01, 0.42, 0.01).name('capture cutout').onFinishChange(requestRebuild);
groveFolder.add(forestSettings, 'captureStageTimeoutMs', 5000, 300000, 5000)
  .name('capture stage timeout ms');
groveFolder.add(forestSettings, 'impostorShadows').name('impostor shadows').onChange((v) => forest.setImpostorShadows(v));

const statsFolder = gui.addFolder('Live reuse stats');
statsFolder.add(forest.stats, 'hero').listen();
statsFolder.add(forest.stats, 'fullTrees').name('full background').listen();
statsFolder.add(forest.stats, 'treeCards').name('tree cards').listen();
statsFolder.add(forest.stats, 'groveCards').name('grove cards').listen();
statsFolder.add(forest.stats, 'representedTrees').name('trees represented').listen();
statsFolder.add(forest.stats, 'culledTrees').name('frustum culled').listen();
statsFolder.add(forest.stats, 'fullLeafInstances').name('full-model leaves').listen();
statsFolder.add(forest.stats, 'impostorLodAverage').name('average capture LOD').listen();
statsFolder.add(forest.stats, 'impostorLodMin').name('minimum capture LOD').listen();
statsFolder.add(forest.stats, 'impostorLodMax').name('maximum capture LOD').listen();
statsFolder.add(forest.stats, 'capturedAssets').name('cached captures').listen();
statsFolder.close();

const memoryFolder = gui.addFolder('Memory limits / diagnostics');
function validateMemoryControls() {
  const validation = forest.validateMemoryBudget();
  forest.captureStats.rejectionReason = validation.rejectionReason;
  if (validation.rejectionReason) console.warn('[foliage memory budget]', validation);
  updatePerformanceOverlay();
  return validation;
}
const memorySliderMaximum = Math.max(
  memoryUiMaximum, forestSettings.memoryBudgetMiB, forestSettings.totalMemoryBudgetMiB
);
memoryFolder.add(forestSettings, 'memoryBudgetMiB', 1, memorySliderMaximum, 128)
  .name('capture limit MiB').onFinishChange(validateMemoryControls);
memoryFolder.add(forestSettings, 'totalMemoryBudgetMiB', 1, memorySliderMaximum, 128)
  .name('total limit MiB · configurable').onFinishChange(validateMemoryControls);
memoryFolder.add(performanceState, 'captureCurrentMB').name('capture current MiB').listen();
memoryFolder.add(performanceState, 'capturePeakMB').name('capture observed peak MiB').listen();
memoryFolder.add(performanceState, 'capturePlannedPeakMB').name('capture planned peak MiB').listen();
memoryFolder.add(performanceState, 'captureBudgetMB').name('capture configured MiB').listen();
memoryFolder.add(performanceState, 'totalMemoryMB').name('total current MiB').listen();
memoryFolder.add(performanceState, 'totalPeakMB').name('total observed peak MiB').listen();
memoryFolder.add(performanceState, 'totalPlannedPeakMB').name('total planned peak MiB').listen();
memoryFolder.add(performanceState, 'memoryLimitMB').name('total configured MiB').listen();
memoryFolder.add(performanceState, 'memoryRejection').name('rejection reason').listen();
memoryFolder.add({ apply: () => requestRebuild() }, 'apply').name('Apply limits + rebake');
memoryFolder.add({ validate: validateMemoryControls }, 'validate').name('Validate current plan');
groveFolder.add({
  async overlap() {
    forestSettings.layout = 'overlap';
    await requestPlacements();
    frameOverlap();
    gui.controllersRecursive().forEach((controller) => controller.updateDisplay());
  },
}, 'overlap').name('⑂ two-tree overlap A/B');
groveFolder.add({
  overview() {
    camera.position.set(82, 58, 105);
    controls.target.set(0, 5, 0);
    controls.update();
    forest.update(true);
  },
}, 'overview').name('🌲 forest overview');
groveFolder.add({
  hero() {
    if (heroAsset) frameTree(heroAsset.box);
    forest.update(true);
  },
}, 'hero').name('🌳 hero view');
groveFolder.close();

const performanceFolder = gui.addFolder('FPS / benchmark');
performanceFolder.add(forestSettings, 'resolutionScale', 0.5, 1.5, 0.05)
  .name('resolution scale').onChange((scale) => {
    renderer.setPixelRatio(basePixelRatio * scale);
    forest.update(true);
  });
performanceFolder.add(performanceState, 'fps').name('FPS').listen();
performanceFolder.add(performanceState, 'frameMs').name('frame ms').listen();
performanceFolder.add(performanceState, 'worstFrameMs').name('worst ms').listen();
performanceFolder.add(performanceState, 'drawCalls').name('draw calls').listen();
performanceFolder.add(performanceState, 'triangles').name('triangles').listen();
performanceFolder.add(performanceState, 'captureMB').name('capture GPU MiB').listen();
performanceFolder.add(performanceState, 'captureCpuMB').name('capture CPU MiB').listen();
performanceFolder.add(performanceState, 'captureTotalMB').name('capture total MiB').listen();
performanceFolder.add(performanceState, 'captureBudgetMB').name('capture budget MiB').listen();
performanceFolder.add(performanceState, 'sceneMB').name('scene + capture sources MiB').listen();
performanceFolder.add(performanceState, 'transientMB').name('transient MiB').listen();
performanceFolder.add(performanceState, 'totalMemoryMB').name('total est. MiB').listen();
performanceFolder.add(performanceState, 'memoryLimitMB').name('total limit MiB').listen();
performanceFolder.add(performanceState, 'capturePeakMB').name('capture peak MiB').listen();
performanceFolder.add(performanceState, 'totalPeakMB').name('total peak MiB').listen();
performanceFolder.add(performanceState, 'compressionFormat').name('texture format').listen();
performanceFolder.add(performanceState, 'captureViews').name('capture views').listen();
performanceFolder.add(performanceState, 'captureSeconds').name('capture sec').listen();
performanceFolder.add(forest, 'benchmarkMode', {
  'Auto LOD': 'auto', 'Raw 3D': 'raw', 'Impostors': 'impostor',
}).name('mode').onChange((value) => {
  forest.setBenchmarkMode(value);
  performanceMonitor.reset();
  gui.controllersRecursive().forEach((controller) => controller.updateDisplay());
});
performanceFolder.add(performanceState, 'showOverlay').name('overlay').onChange(updatePerformanceOverlay);
performanceFolder.add({ benchmark: () => runBenchmark() }, 'benchmark').name('▶ benchmark current view');
performanceFolder.add({
  download() {
    if (!lastBenchmark) return;
    const blob = new Blob([JSON.stringify(lastBenchmark, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `foliage-benchmark-${Date.now()}.json`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
}, 'download').name('↓ save last JSON');
performanceFolder.add(performanceState, 'benchmarkResult').name('result').listen();
performanceFolder.close();

// Keep the adjustable memory controls visible without requiring users to
// scroll past the tree and environment editors. All folders remain expandable.
treeFolder.close();
envFolder.close();

const assetFolder = gui.addFolder('Baked assets');
assetFolder.add({ export: () => exportForest() }, 'export').name('↓ export forest .zip');
assetFolder.add({ import: () => document.getElementById('asset-import').click() }, 'import').name('↑ import forest .zip');
assetFolder.close();

gui.add({
  regenerate() {
    params.seed = 1 + Math.floor(Math.random() * 9998);
    requestRebuild();
    gui.controllersRecursive().forEach((c) => c.updateDisplay());
  },
}, 'regenerate').name('🎲  regenerate');

/* Geometry updates are synchronous and camera-preserving. Captures are
   cancellable; full geometry remains visible until every required card is
   ready, and it is restored automatically after any capture failure. */
let updateToken = 0;
let placementUpdateRunning = false;
let placementUpdatePending = false;
function requestPlacements() {
  if (!forestSettings.enabled) return Promise.resolve();
  if (placementUpdateRunning) {
    placementUpdatePending = true;
    return Promise.resolve();
  }
  placementUpdateRunning = true;
  lastCaptureOperation = 'placements';
  clearCaptureDiagnostics();
  sceneMemoryCache = null;
  const token = ++updateToken;
  if (window.__foliage) window.__foliage.ready = false;
  setCaptureStatus('updating horizon placements…');
  updateFog();
  return forest.updatePlacements().then(() => {
    if (token !== updateToken) return;
    setCaptureStatus();
    if (window.__foliage) window.__foliage.ready = true;
    forest.update(true);
  }).catch((error) => {
    if (token !== updateToken) return;
    if (error.code !== 'CAPTURE_FAILED') console.error('Placement update failed:', error);
    showCaptureError(error);
    if (window.__foliage) window.__foliage.ready = true;
  }).finally(() => {
    placementUpdateRunning = false;
  });
}

function syncSpawnStream() {
  if (!spawnStream || !forest.variants.length) return;
  if (spawnStream.update(camera.position)) placementUpdatePending = true;
  if (!placementUpdatePending || placementUpdateRunning || forest.capturing) return;
  placementUpdatePending = false;
  requestPlacements();
}

function requestBakedLightingRebuild() {
  if (forestSettings.lightingMode === 'baked' && forestSettings.enabled && heroAsset) {
    requestRebuild();
  }
}

function requestRebuild() {
  placementUpdatePending = false;
  lastCaptureOperation = 'rebuild';
  clearCaptureDiagnostics();
  syncWorldSeed();
  sceneMemoryCache = null;
  const token = ++updateToken;
  if (window.__foliage) {
    window.__foliage.ready = false;
    window.__foliage.heroReady = false;
  }
  const captureOnly = forestSettings.impostorOnly;
  setCaptureStatus(captureOnly ? 'preparing capture sources…' : 'updating full geometry…');
  if (captureOnly) showLoading('preparing capture sources…');
  forest.reset(); // cancels the previous capture generation and hides old cards
  disposeHero();
  buildTree(); // capture-only sources are not added to the runtime scene
  if (!captureOnly) hideLoading();

  const activeSeeds = new Set(
    Array.from({ length: forestSettings.variants }, (_, index) => treeParamsForVariant(index).seed)
  );
  textures.retain(activeSeeds);

  setCaptureStatus('baking impostors…');
  const capturePromise = forestSettings.enabled
    ? forest.rebuild(params, heroAsset)
    : Promise.resolve().then(() => { forest.ready = true; });
  if (window.__foliage) window.__foliage.heroReady = true;

  return capturePromise.then(async () => {
    if (token !== updateToken) return;
    forest.update(true);
    if (captureOnly) {
      setCaptureStatus('warming runtime shaders…');
      if (renderer.compileAsync) await renderer.compileAsync(scene, camera);
      else renderer.compile(scene, camera);
      if (token !== updateToken) return;
      // Upload runtime textures/buffers and shadow targets behind the loading
      // screen as well, avoiding a first-gameplay-frame compilation hitch.
      renderer.info.reset();
      renderer.render(scene, camera);
    }
    hideLoading();
    performanceMonitor.reset();
    setCaptureStatus();
    if (window.__foliage) window.__foliage.ready = true;
  }).catch((error) => {
    if (token !== updateToken) return;
    hideLoading();
    if (error.code !== 'CAPTURE_FAILED') console.error('Foliage capture failed:', error);
    showCaptureError(error);
    if (window.__foliage) window.__foliage.ready = true;
  });
}

function forestAppState() {
  return {
    params: { ...params },
    forestSettings: { ...forestSettings },
    environment: { ...environment },
    camera: { position: camera.position.toArray(), target: controls.target.toArray() },
    lookMode: lookControls.mode,
    player: playerController.getState(),
    proceduralWorld,
    spawnSettings: { ...spawnSettings },
  };
}

async function exportForest({ download = true } = {}) {
  setCaptureStatus('packaging baked assets…');
  try {
    const data = await exportForestPackage(forest, forestAppState());
    if (download) downloadBytes(data, `foliage-forest-${Date.now()}.zip`);
    setCaptureStatus();
    return data;
  } catch (error) {
    console.error('Forest export failed:', error);
    setCaptureStatus('export failed · see console');
    throw error;
  }
}

async function importForest(buffer) {
  const token = ++updateToken;
  const resumePlayer = playerController.enabled;
  if (resumePlayer) setPlayerEnabled(false);
  setCaptureStatus('reading baked assets…');
  const { app, captures } = await readForestPackage(buffer);
  if (token !== updateToken) return;
  forest.reset();
  disposeHero();
  const importedMode = app.forestSettings?.lightingMode
    || captures[0]?.manifest.lightingMode
    || 'relit';
  Object.assign(params, app.params);
  Object.assign(forestSettings, app.forestSettings);
  if (spawnStream && app.spawnSettings) {
    Object.assign(spawnSettings, app.spawnSettings);
    spawnStream.setRules({
      baseProbability: spawnSettings.density,
      spacing: spawnSettings.spacing,
      viewDistance: spawnSettings.viewDistance,
    });
  }
  syncWorldSeed();
  forestSettings.lightingMode = importedMode;
  forestSettings.viewBlend = app.forestSettings?.viewBlend
    || (forestSettings.sharpViews === false ? 'blended' : 'sharp');
  forestSettings.sharpViews = forestSettings.viewBlend === 'sharp';
  forestSettings.texelsPerPixel ??= 1;
  forestSettings.resolutionScale = THREE.MathUtils.clamp(
    forestSettings.resolutionScale ?? (proceduralWorld ? 0.75 : 1), 0.5, 1.5
  );
  forestSettings.impostorAnisotropy ??= proceduralWorld ? 2 : 8;
  renderer.setPixelRatio(basePixelRatio * forestSettings.resolutionScale);
  forestSettings.memoryBudgetMiB = normalizeMemoryBudget(forestSettings.memoryBudgetMiB, 1536);
  forestSettings.totalMemoryBudgetMiB = normalizeMemoryBudget(forestSettings.totalMemoryBudgetMiB, 2048);
  Object.assign(environment, app.environment);
  environment.playerEnabled = false;
  if (importedMode === 'baked') environment.wind = 0;
  applyShadowSize(environment.shadowSize || initialShadowSize);
  framed = true;
  buildTree();
  if (forestSettings.impostorOnly) showLoading('loading baked impostors…');
  else hideLoading();
  const activeSeeds = new Set(
    Array.from({ length: forestSettings.variants }, (_, index) => treeParamsForVariant(index).seed)
  );
  textures.retain(activeSeeds);
  await forest.rebuild(params, heroAsset, { capture: false });
  if (token !== updateToken) return;
  await forest.loadCaptures(captures);
  if (token !== updateToken) return;
  hideLoading();

  camera.position.fromArray(app.camera.position);
  controls.target.fromArray(app.camera.target);
  controls.update();
  lookControls.setCenter(controls.target);
  lookControls.setMode(app.lookMode || 'orbit');
  flyControls.speed = environment.flySpeed;
  flyControls.setEnabled(environment.flyEnabled);
  const playerState = app.player;
  if (playerState?.enabled ?? resumePlayer) {
    setPlayerEnabled(true);
    if (playerState?.mode) playerController.setMode(playerState.mode);
    if (playerState?.position) playerController.position.fromArray(playerState.position);
    playerController.yaw = playerState?.yaw ?? playerController.yaw;
    playerController.pitch = playerState?.pitch ?? playerController.pitch;
    playerController.update(0);
  }
  updateSun(environment.elevation, environment.azimuth);
  updateFog();
  windUniforms.uWindStrength.value = environment.wind;
  gui.controllersRecursive().forEach((controller) => controller.updateDisplay());
  if (window.__foliage) {
    window.__foliage.ready = true;
    window.__foliage.heroReady = true;
  }
  setCaptureStatus('loaded baked assets');
  setTimeout(() => { if (token === updateToken) setCaptureStatus(); }, 1500);
}

/* ============================================================
   Raw 3D vs impostor benchmark
   ============================================================ */
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function waitForFrames(count) {
  return new Promise((resolve) => {
    const start = renderer.info.render.frame;
    const check = () => {
      if (renderer.info.render.frame - start >= count) resolve();
      else requestAnimationFrame(check);
    };
    check();
  });
}
let benchmarkRunning = false;
let lastBenchmark = null;

function gpuName() {
  const gl = renderer.getContext();
  const extension = gl.getExtension('WEBGL_debug_renderer_info');
  return extension
    ? gl.getParameter(extension.UNMASKED_RENDERER_WEBGL)
    : gl.getParameter(gl.RENDERER);
}

async function runBenchmark({
  warmup = 1000, duration = 4000, warmupFrames = 3, measureFrames = 8, shadows = true,
} = {}) {
  if (benchmarkRunning) return lastBenchmark;
  if (!forest.ready) throw new Error('Wait for forest captures before benchmarking.');
  benchmarkRunning = true;
  const previous = {
    mode: forest.benchmarkMode,
    wind: windUniforms.uWindStrength.value,
    autoRotate: controls.autoRotate,
    controlsEnabled: controls.enabled,
    flyEnabled: flyControls.enabled,
    playerEnabled: playerController.enabled,
    shadows: renderer.shadowMap.enabled,
    sunShadows: sun.castShadow,
  };
  let succeeded = false;
  if (playerController.enabled) setPlayerEnabled(false);
  flyControls.setEnabled(false);
  controls.autoRotate = false;
  controls.enabled = false;
  if (renderer.shadowMap.enabled !== shadows || sun.castShadow !== shadows) {
    renderer.shadowMap.enabled = shadows;
    sun.castShadow = shadows;
    scene.traverse((object) => { if (object.material) object.material.needsUpdate = true; });
  }
  performanceState.benchmarkResult = 'benchmarking…';

  try {
    const result = {
      timestamp: new Date().toISOString(),
      gpu: gpuName(),
      camera: { position: camera.position.toArray(), target: controls.target.toArray() },
      shadows,
      settings: {
        captureSize: forestSettings.captureSize,
        captureViews: forestSettings.captureViews,
        capturePitchStep: forestSettings.capturePitchStep,
        texelsPerPixel: forestSettings.texelsPerPixel,
        viewBlend: forestSettings.viewBlend,
      },
      capture: forest.getCaptureMemory(),
      memory: getMemorySnapshot(true),
      captureSeconds: forest.captureStats.lastDurationMs / 1000,
      modes: {},
    };

    const modes = forestSettings.impostorOnly ? ['impostor', 'auto'] : ['raw', 'impostor', 'auto'];
    for (const mode of modes) {
      forest.setBenchmarkMode(mode);
      windUniforms.uWindStrength.value = 0;
      performanceMonitor.reset();
      if (warmupFrames > 0) await Promise.all([delay(warmup), waitForFrames(warmupFrames)]);
      else await delay(warmup);
      performanceMonitor.reset();
      if (measureFrames > 0) await Promise.all([delay(duration), waitForFrames(measureFrames)]);
      else await delay(duration);
      const stats = performanceMonitor.sessionStats();
      result.modes[mode] = { ...stats, lod: { ...forest.stats } };
      performanceState.benchmarkResult = `${mode}: ${stats.fps.toFixed(1)} FPS · ${stats.frameMs.toFixed(1)} ms`;
    }

    const raw = result.modes.raw;
    const impostor = result.modes.impostor;
    result.speedup = raw?.fps > 0 ? impostor.fps / raw.fps : 0;
    result.frameTimeReduction = raw?.frameMs > 0 ? 1 - impostor.frameMs / raw.frameMs : 0;
    result.autoSpeedup = raw?.fps > 0 ? result.modes.auto.fps / raw.fps : 0;
    result.autoFrameTimeReduction = raw?.frameMs > 0
      ? 1 - result.modes.auto.frameMs / raw.frameMs : 0;
    lastBenchmark = result;
    performanceState.benchmarkResult = raw
      ? `${result.speedup.toFixed(2)}× · raw ${raw.fps.toFixed(1)} · impostor ${impostor.fps.toFixed(1)} FPS`
      : `impostor ${impostor.fps.toFixed(1)} · auto ${result.modes.auto.fps.toFixed(1)} FPS`;
    succeeded = true;
    return result;
  } finally {
    forest.setBenchmarkMode(previous.mode);
    windUniforms.uWindStrength.value = previous.wind;
    controls.autoRotate = previous.autoRotate;
    controls.enabled = previous.controlsEnabled;
    flyControls.setEnabled(previous.flyEnabled);
    if (previous.playerEnabled) setPlayerEnabled(true);
    if (renderer.shadowMap.enabled !== previous.shadows || sun.castShadow !== previous.sunShadows) {
      renderer.shadowMap.enabled = previous.shadows;
      sun.castShadow = previous.sunShadows;
      scene.traverse((object) => { if (object.material) object.material.needsUpdate = true; });
    }
    performanceMonitor.reset();
    benchmarkRunning = false;
    if (!succeeded) performanceState.benchmarkResult = 'benchmark failed';
    updatePerformanceOverlay();
  }
}

/* ============================================================
   Loop / debugging
   ============================================================ */
let lastShadowExtent = -1;
const lastShadowTarget = new THREE.Vector3(Infinity, Infinity, Infinity);
const shadowDirection = new THREE.Vector3();
function updateForestShadowFrustum() {
  if (!forestEnabled) return;
  const extent = THREE.MathUtils.clamp(camera.position.distanceTo(controls.target) * 0.8, 13, 190);
  if (Math.abs(extent - lastShadowExtent) < 0.5 && lastShadowTarget.distanceToSquared(controls.target) < 0.01) return;
  shadowDirection.copy(sun.position).sub(sun.target.position).normalize();
  const lightDistance = Math.max(45, extent * 2.4);
  sun.target.position.copy(controls.target);
  sun.position.copy(controls.target).addScaledVector(shadowDirection, lightDistance);
  const shadowCamera = sun.shadow.camera;
  shadowCamera.left = -extent;
  shadowCamera.right = extent;
  shadowCamera.top = extent * 1.3;
  shadowCamera.bottom = -extent * 0.46;
  shadowCamera.near = 1;
  shadowCamera.far = lightDistance + extent * 4 + 100;
  shadowCamera.updateProjectionMatrix();
  lastShadowExtent = extent;
  lastShadowTarget.copy(controls.target);
}

const clock = new THREE.Clock();
let lastOverlayUpdate = 0;
renderer.setAnimationLoop(() => {
  const rawDt = clock.getDelta();
  const dt = Math.min(rawDt, 0.05);
  windUniforms.uTime.value += dt;
  // The DOM loading screen covers the canvas in capture-only mode. Do not
  // compete with the offscreen baker by rendering an invisible runtime scene.
  if (forestSettings.impostorOnly && loading && !loading.classList.contains('hidden')) {
    renderer.info.reset();
    return;
  }
  if (playerController.enabled) {
    playerController.update(rawDt);
  } else {
    flyControls.update(rawDt);
    controls.update();
  }
  terrain?.update(camera.position);
  stoneStream?.update(camera.position);
  syncSpawnStream();
  skyDome.position.copy(camera.position);
  updateForestShadowFrustum();
  forest.update();
  forest.updateLightDirection();
  renderer.info.reset();
  renderer.render(scene, camera);
  performanceMonitor.tick(rawDt, renderer.info.render.calls, renderer.info.render.triangles);
  if (performance.now() - lastOverlayUpdate > 250) {
    lastOverlayUpdate = performance.now();
    if (terrain) environment.biome = terrain.getBiome(camera.position.x, camera.position.z).name;
    updatePerformanceOverlay();
  }
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  forest.update(true);
});

window.__foliage = {
  THREE,
  captureStore: { readCapturePixels, readForestPackage },
  scene, camera, renderer, params, controls, windUniforms, forest, forestSettings,
  environment, updateSun, frameOverlap, terrain, spawnStream, spawnSettings,
  stoneStream, stoneSettings,
  playerController, setPlayerEnabled, treeParamsForVariant, proceduralWorld,
  performanceMonitor, performanceState, runBenchmark, flyControls, lookControls,
  exportForest, importForest, getMemorySnapshot,
  validateMemoryControls,
  retryCapture: () => (lastCaptureOperation === 'placements' ? requestPlacements() : requestRebuild()),
  get lastBenchmark() { return lastBenchmark; },
  ready: false,
  heroReady: false,
  get heroAsset() { return heroAsset; },
  rebuild: requestRebuild,
  stats: () => ({
    ready: window.__foliage.ready,
    capturing: forest.capturing,
    fullGeometryFallback: forest.fullGeometryFallback,
    heroLeaves: heroAsset?.leafCount || 0,
    triangles: renderer.info.render.triangles,
    drawCalls: renderer.info.render.calls,
    fps: performanceMonitor.live().fps,
    benchmarkMode: forest.benchmarkMode,
    captureMemory: forest.getCaptureMemory(),
    captureError: forest.captureStats.lastError,
    captureFallbacks: [...forest.captureStats.fallbacks],
    memory: getMemorySnapshot(),
    stones: stoneStream?.getStats() || null,
    ...forest.stats,
  }),
};

const assetInput = document.getElementById('asset-import');
assetInput.addEventListener('change', async () => {
  try {
    const file = assetInput.files?.[0];
    if (file) await importForest(await file.arrayBuffer());
  } catch (error) {
    hideLoading();
    console.error('Forest import failed:', error);
    setCaptureStatus('import failed · invalid or incompatible package');
  } finally {
    assetInput.value = '';
  }
});

const sceneFocus = installSceneFocus(renderer.domElement);
installGlobalMenu(renderer.domElement);
updatePerformanceOverlay();
requestRebuild().finally(() => sceneFocus.restore(true));
if (playerInitiallyEnabled) setPlayerEnabled(true);
