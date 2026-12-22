import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import GUI from 'three/addons/libs/lil-gui.module.min.js';
import { createTextureCache, createTreeView } from './treeView.js';
import { CachedCardPrototype } from './cachedCardPrototype.js';
import { PerformanceMonitor } from './performance.js';
import { FlyControls } from './flyControls.js';
import { LookControls } from './lookControls.js';
import { TerrainModule } from './terrain/index.js';
import { PlayerController } from './player/index.js';
import { installGlobalMenu, installSceneFocus } from './uiControls.js';

const query = new URLSearchParams(location.search);
const queryNumber = (key, fallback) => {
  const value = query.get(key);
  return value !== null && Number.isFinite(Number.parseInt(value, 10))
    ? Number.parseInt(value, 10) : fallback;
};
const queryFloat = (key, fallback) => {
  const value = query.get(key);
  return value !== null && Number.isFinite(Number.parseFloat(value))
    ? Number.parseFloat(value) : fallback;
};
const antialias = query.get('msaa') !== '0';
const basePixelRatio = Math.min(window.devicePixelRatio || 1, 2);
const resolutionScale = THREE.MathUtils.clamp(queryFloat('resolutionScale', 1), 0.5, 1.5);

const container = document.getElementById('app');
const canvas = document.createElement('canvas');
const context = canvas.getContext('webgl2', {
  alpha: false,
  depth: true,
  stencil: false,
  antialias,
  premultipliedAlpha: true,
  preserveDrawingBuffer: false,
  powerPreference: 'high-performance',
  failIfMajorPerformanceCaveat: false,
});
if (!context) throw new Error('The cached-card prototype requires WebGL2.');
const renderer = new THREE.WebGLRenderer({
  canvas, context, antialias, powerPreference: 'high-performance',
});
renderer.info.autoReset = false;
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(basePixelRatio * resolutionScale);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.outputColorSpace = THREE.SRGBColorSpace;
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xb8d0e6);
scene.fog = new THREE.Fog(0xb8d0e6, 70, queryFloat('fogFar', 420));
const camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 0.1, 1800);
camera.position.set(68, 42, 82);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 5, 0);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.minDistance = 3;
controls.maxDistance = 280;
controls.maxPolarAngle = Math.PI;
controls.update();
const flyControls = new FlyControls(camera, controls, { speed: 14 });
const lookControls = new LookControls(camera, controls, renderer.domElement, {
  center: new THREE.Vector3(0, 5, 0),
});

const shadowSize = THREE.MathUtils.clamp(queryNumber('shadowSize', 1024), 512, 4096);
const sun = new THREE.DirectionalLight(0xfff1dc, 3.4);
sun.castShadow = true;
sun.shadow.mapSize.set(shadowSize, shadowSize);
sun.shadow.camera.near = 1;
sun.shadow.camera.far = 90;
sun.shadow.camera.left = -13;
sun.shadow.camera.right = 13;
sun.shadow.camera.top = 17;
sun.shadow.camera.bottom = -6;
sun.shadow.bias = -0.0004;
sun.shadow.normalBias = 0.04;
sun.shadow.radius = 2;
scene.add(sun, sun.target);
const hemi = new THREE.HemisphereLight(0xbcd4e6, 0x4a5a36, 0.95);
scene.add(hemi);
const fill = new THREE.DirectionalLight(0xaec4d8, 0.6);
scene.add(fill, fill.target);
const ambient = new THREE.AmbientLight(0x556677, 0.15);
scene.add(ambient);

const environment = {
  elevation: queryFloat('elevation', 40),
  azimuth: queryFloat('azimuth', 118),
  playerEnabled: false,
  playerMode: query.get('playerMode') === 'first' ? 'first' : 'third',
  playerSpeed: queryFloat('playerSpeed', 5.2),
  biome: '—',
};
const sunDirection = new THREE.Vector3(0, 1, 0);
let shadowDirty = true;
function updateSun() {
  const phi = THREE.MathUtils.degToRad(90 - environment.elevation);
  const theta = THREE.MathUtils.degToRad(environment.azimuth);
  sunDirection.setFromSphericalCoords(1, phi, theta);
  sun.target.position.set(0, 4, 0);
  sun.position.copy(sun.target.position).addScaledVector(sunDirection, 45);
  fill.position.set(-sunDirection.x * 20, 10, -sunDirection.z * 20);
  fill.target.position.set(0, 4, 0);
  const warmth = THREE.MathUtils.clamp(1 - environment.elevation / 55, 0, 1);
  sun.color.setHSL(0.10 - warmth * 0.045, 0.30 + warmth * 0.4, 0.95 - warmth * 0.12);
  sun.intensity = 3.9 - warmth * 1.9;
  hemi.intensity = 0.95 - warmth * 0.25;
  shadowDirty = true;
}
updateSun();

const params = {
  seed: queryNumber('seed', 7),
  maxDepth: queryNumber('depth', 5),
  trunkLength: queryFloat('trunkLength', 5.4),
  trunkRadius: queryFloat('trunkRadius', 0.34),
  lengthDecay: 0.75,
  radiusDecay: 0.7,
  branchSpread: queryFloat('branchSpread', 0.6),
  leavesPerTip: queryNumber('leaves', 28),
  leafSize: queryFloat('leafSize', 0.15),
};
const radius = queryFloat('radius', 140);
const terrain = new TerrainModule({
  scene,
  seed: params.seed,
  chunkSize: queryNumber('terrainChunkSize', 120),
  segments: queryNumber('terrainSegments', 12),
  viewDistance: queryNumber('terrainChunks', 4),
  textureSize: queryNumber('terrainTextureSize', 128),
  heightOptions: {
    amplitude: queryFloat('terrainAmplitude', 32),
    scale: queryFloat('terrainScale', 240),
    baseHeight: queryFloat('terrainBaseHeight', 0),
  },
});
terrain.update(camera.position, true);
camera.position.y += terrain.getHeight(camera.position.x, camera.position.z);
controls.target.y += terrain.getHeight(0, 0);
controls.update();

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
const playerInitiallyEnabled = query.get('player') !== '0';
let gui = null;
function setPlayerEnabled(enabled) {
  const next = !!enabled;
  if (next && lookControls.mode !== 'orbit') lookControls.setMode('orbit');
  playerController.setEnabled(next);
  environment.playerEnabled = playerController.enabled;
  controls.autoRotate = false;
  gui?.controllersRecursive().forEach((controller) => controller.updateDisplay());
}
window.addEventListener('keydown', (event) => {
  if (event.code !== 'KeyP' || event.repeat
    || event.target?.closest?.('.lil-gui, input, textarea, select')) return;
  setPlayerEnabled(!playerController.enabled);
  event.preventDefault();
});

const textures = createTextureCache();
// Source materials never animate. Card wind uses an independent uniform set.
const sourceWindUniforms = { uTime: { value: 0 }, uWindStrength: { value: 0 } };
const cardWindUniforms = {
  uTime: { value: 0 },
  uWindStrength: { value: queryFloat('wind', 0.65) },
};
const assets = Array.from({ length: 3 }, (_, index) => createTreeView({
  ...params,
  seed: params.seed + index * 101,
  trunkLength: params.trunkLength * [1, 1.08, 0.94][index],
  branchSpread: THREE.MathUtils.clamp(params.branchSpread + [0, 0.06, -0.05][index], 0.2, 1),
  bakedYaw: 0,
}, textures, sourceWindUniforms, { alphaToCoverage: antialias }));

const prototype = new CachedCardPrototype({
  scene,
  renderer,
  camera,
  assets,
  lights: { sun, hemi, fill, ambient },
  windUniforms: cardWindUniforms,
  terrain,
  antialias,
  settings: {
    treeCount: queryNumber('trees', 600),
    radius,
    seed: params.seed,
    captureSize: queryNumber('capture', 256),
    angleStep: queryFloat('angleStep', 15),
    cacheMode: query.get('cacheMode') === 'all' ? 'all' : 'sticky',
    activeVariant: queryNumber('activeVariant', -1),
    positionEpsilon: queryFloat('positionEpsilon', 0.0001),
    referenceMode: query.get('reference') === 'center' ? 'center' : 'nearest',
    selfShadows: query.get('selfShadows') === '1',
    uvWind: queryFloat('uvWind', 0.35),
    wind: queryFloat('wind', 0.65),
    nearDistance: queryFloat('nearDistance', 60),
    farDistance: queryFloat('farDistance', 140),
    nearScale: queryFloat('nearScale', 1),
    midScale: queryFloat('midScale', 0.75),
    farScale: queryFloat('farScale', 0.5),
    lodHysteresis: queryFloat('lodHysteresis', 0.1),
  },
});

const loading = document.getElementById('loading');
const loadingText = document.getElementById('loading-text');
const captureStatus = document.getElementById('capture-status');
function showLoading(message) {
  loading?.classList.remove('hidden');
  if (loadingText) loadingText.textContent = message;
}
function hideLoading() {
  loading?.classList.add('hidden');
}
function setStatus(message = '') {
  if (!captureStatus) return;
  captureStatus.textContent = message;
  captureStatus.classList.toggle('visible', !!message);
}

function requestCaptureSize(value) {
  const estimatedMiB = prototype.estimateCaptureMemory(value) / (1024 * 1024);
  if (estimatedMiB > 512 && !window.confirm(
    `This capture size estimates ${estimatedMiB.toFixed(0)} MiB before distance scaling. Continue?`
  )) {
    gui?.controllersRecursive().forEach((controller) => controller.updateDisplay());
    return;
  }
  prototype.setCaptureSize(value);
  setStatus(`capture base ${prototype.settings.captureSize}px · actual sizes update next frame`);
  gui?.controllersRecursive().forEach((controller) => controller.updateDisplay());
}

gui = new GUI({ title: 'Cached card prototype' });
const sceneFolder = gui.addFolder('Shared captures / cache policy');
sceneFolder.add(prototype.settings, 'treeCount', 0, 5000, 50)
  .name('individual trees · no groves').onFinishChange((value) => prototype.setTreeCount(value));
sceneFolder.add(prototype.settings, 'radius', 30, 300, 10)
  .name('placement radius m').onFinishChange((value) => prototype.setRadius(value));
sceneFolder.add(prototype.settings, 'cacheMode', {
  'Sticky · active reference only': 'sticky',
  'All visible · camera changes': 'all',
}).name('cache policy').onChange((value) => prototype.setCacheMode(value));
sceneFolder.add(prototype.settings, 'activeVariant', {
  'Automatic global reference': -1,
  'Sticky type 1': 0,
  'Sticky type 2': 1,
  'Sticky type 3': 2,
}).name('sticky active type').onChange((value) => prototype.setActiveVariant(value));
sceneFolder.add(prototype.settings, 'referenceMode', {
  'Nearest visible instance': 'nearest',
  'Centre-FOV instance': 'center',
}).name('reference').onChange((value) => prototype.setReferenceMode(value));
sceneFolder.add(prototype.settings, 'angleStep', 0, 45, 0.5)
  .name('angle epsilon / bucket °').onFinishChange((value) => prototype.setAngleStep(value));
sceneFolder.add(prototype.settings, 'positionEpsilon', 0, 0.1, 0.0001)
  .name('position epsilon m').onFinishChange(() => prototype.invalidate());
sceneFolder.add(prototype.settings, 'captureSize', 16, prototype.maxCaptureSize, 16)
  .name('base capture px · custom').onFinishChange(requestCaptureSize);
const capturePresets = {};
for (const size of [1024, 1536, 2048, 4096]) {
  capturePresets[`preset${size}`] = () => requestCaptureSize(size);
  sceneFolder.add(capturePresets, `preset${size}`).name(`preset: ${size}px`);
}
sceneFolder.add(prototype.settings, 'selfShadows')
  .name('capture self-shadows').onChange((value) => prototype.setSelfShadows(value));
sceneFolder.add({
  recapture() {
    prototype.invalidate();
    setStatus('recapture all requested · visible types update next frame');
  },
}, 'recapture').name('↻ recapture all visible');
sceneFolder.add({
  overview() {
    if (playerController.enabled) setPlayerEnabled(false);
    const x = 68; const z = 82;
    camera.position.set(x, terrain.getHeight(x, z) + 42, z);
    controls.target.set(0, terrain.getHeight(0, 0) + 5, 0);
    lookControls.setCenter(controls.target);
    lookControls.setMode('orbit');
    controls.update();
  },
}, 'overview').name('⌖ forest overview');

const lodFolder = gui.addFolder('Distance capture LOD');
lodFolder.add(prototype.settings, 'nearDistance', 0, 300, 5)
  .name('near distance m').onFinishChange(() => prototype.invalidate());
lodFolder.add(prototype.settings, 'farDistance', 10, 500, 5)
  .name('far distance m').onFinishChange(() => prototype.invalidate());
lodFolder.add(prototype.settings, 'nearScale', 0.05, 1, 0.05)
  .name('near resolution ×').onFinishChange(() => prototype.invalidate());
lodFolder.add(prototype.settings, 'midScale', 0.05, 1, 0.05)
  .name('mid resolution ×').onFinishChange(() => prototype.invalidate());
lodFolder.add(prototype.settings, 'farScale', 0.05, 1, 0.05)
  .name('far resolution ×').onFinishChange(() => prototype.invalidate());
lodFolder.add(prototype.settings, 'lodHysteresis', 0, 0.5, 0.05)
  .name('band hysteresis').onFinishChange(() => prototype.invalidate());
lodFolder.add({ sharing: 'reference band applies to whole type' }, 'sharing')
  .name('resolution sharing');

const windFolder = gui.addFolder('Card-only animation');
windFolder.add(prototype.settings, 'wind', 0, 2, 0.05).name('vertex sway').onChange((value) => {
  cardWindUniforms.uWindStrength.value = value;
});
windFolder.add(prototype.settings, 'uvWind', 0, 1, 0.05)
  .name('UV flutter').onChange((value) => prototype.setUvWind(value));
windFolder.add({ note: 'card wind only' }, 'note').name('source wind: frozen');

const terrainFolder = gui.addFolder('Procedural terrain / player');
terrainFolder.add({ seed: params.seed }, 'seed', 1, 9999, 1)
  .name('terrain + placement seed').onFinishChange((value) => {
    terrain.setSeed(value);
    terrain.update(camera.position, true);
    prototype.settings.seed = value;
    prototype.setTreeCount(prototype.settings.treeCount);
  });
terrainFolder.add(terrain, 'viewDistance', 0, 12, 1)
  .name('terrain chunk radius').onFinishChange((value) => {
    terrain.setViewDistance(value);
    terrain.update(camera.position, true);
  });
terrainFolder.add(environment, 'playerEnabled').name('player mode · P')
  .onChange(setPlayerEnabled).listen();
terrainFolder.add(environment, 'playerMode', {
  'First person': 'first',
  'Third person · V': 'third',
}).name('perspective').onChange((mode) => playerController.setMode(mode)).listen();
terrainFolder.add(environment, 'playerSpeed', 1, 14, 0.1)
  .name('move speed').onChange((value) => { playerController.moveSpeed = value; });
terrainFolder.add(environment, 'biome').name('current biome').listen();

const environmentFolder = gui.addFolder('Capture lighting');
environmentFolder.add(environment, 'elevation', 2, 80, 1).name('sun elevation').onChange(updateSun);
environmentFolder.add(environment, 'azimuth', 0, 360, 1).name('sun azimuth').onChange(updateSun);
environmentFolder.add(renderer, 'toneMappingExposure', 0.4, 1.8, 0.05).name('exposure · no recapture');

const statsFolder = gui.addFolder('Cache / frame stats');
statsFolder.add(prototype.stats, 'capturesThisFrame').name('captures this frame').listen();
statsFolder.add(prototype.stats, 'captures').name('total PBR captures').listen();
statsFolder.add(prototype.stats, 'cacheHits').name('cache hits').listen();
statsFolder.add(prototype.stats, 'staleCaptures').name('stale reused').listen();
statsFolder.add(prototype.stats, 'pendingCaptures').name('pending first capture').listen();
statsFolder.add(prototype.stats, 'cacheMode').name('cache policy').listen();
statsFolder.add(prototype.stats, 'activeVariant').name('sticky active type').listen();
statsFolder.add(prototype.stats, 'cameraChanged').name('camera changed').listen();
statsFolder.add(prototype.stats, 'visibleCards').name('visible cards').listen();
statsFolder.add(prototype.stats, 'culledTrees').name('frustum culled').listen();
statsFolder.add(prototype.stats, 'captureSize').name('base capture px').listen();
statsFolder.add(prototype.stats, 'actualCaptureSizes').name('actual target px').listen();
statsFolder.add(prototype.stats, 'maxCaptureSize').name('hardware max px').listen();
statsFolder.add(prototype.stats, 'captureMiB').name('capture est. MiB').listen();
statsFolder.add(prototype.stats, 'memoryWarning').name('memory warning').listen();
statsFolder.add(prototype.stats, 'targetType').name('target format').listen();
statsFolder.add(prototype.stats, 'referenceMode').name('reference mode').listen();

const performanceMonitor = new PerformanceMonitor();
const performanceState = { fps: 0, frameMs: 0, drawCalls: 0, triangles: 0 };
const perfOverlay = document.getElementById('perf-overlay');
function updateOverlay() {
  Object.assign(performanceState, performanceMonitor.live());
  if (!perfOverlay) return;
  perfOverlay.textContent =
    `${performanceState.fps.toFixed(1)} FPS · ${performanceState.frameMs.toFixed(1)} ms · `
    + `${performanceState.drawCalls.toFixed(1)} calls · ${Math.round(performanceState.triangles)} tris\n`
    + `${prototype.stats.cacheMode.toUpperCase()} · +${prototype.stats.capturesThisFrame} captures this frame · `
    + `${prototype.stats.cacheHits} hits · ${prototype.stats.staleCaptures} stale\n`
    + `CACHED CARDS · ${prototype.stats.visibleCards} visible · ${prototype.stats.culledTrees} culled · `
    + `${prototype.stats.actualCaptureSizes}px\n`
    + `${prototype.stats.captures} total PBR captures · ${prototype.stats.captureMiB.toFixed(2)} MiB estimated\n`
    + `WORLD ${environment.biome} · player ${environment.playerEnabled ? environment.playerMode : 'off'}`
    + (prototype.stats.memoryWarning ? `\nWARNING ${prototype.stats.memoryWarning}` : '');
}

const titleSubtitle = document.querySelector('#title p');
if (titleSubtitle) titleSubtitle.textContent = 'procedural terrain · cached PBR cards · shader wind';
const hint = document.getElementById('hint');
if (hint) hint.textContent = 'P player · V first/third · WASD move/fly · Space jump/up · Shift boost · C orbit/look';

window.__foliage = {
  THREE,
  sceneType: 'cached-card-prototype',
  scene, camera, renderer, controls, prototype, settings: prototype.settings,
  windUniforms: cardWindUniforms,
  performanceMonitor, performanceState,
  lookControls, flyControls, terrain, playerController, setPlayerEnabled, environment,
  ready: false,
  heroReady: true,
  recapture: () => {
    prototype.invalidate();
    return prototype.update(true);
  },
  stats: () => ({
    ready: window.__foliage.ready,
    ...prototype.stats,
    placements: prototype.placements.length,
    variants: prototype.assets.length,
    targets: prototype.entries.filter((entry) => entry.target).length,
    captureMemory: prototype.getCaptureMemory(),
    terrainChunks: terrain.chunks.size,
    player: playerController.getState(),
    characterVisible: playerController.character.visible,
    treeGroundError: prototype.placements.reduce((maximum, placement) => Math.max(
      maximum,
      Math.abs(placement.position.y - terrain.getHeight(placement.position.x, placement.position.z))
    ), 0),
    drawCalls: renderer.info.render.calls,
    triangles: renderer.info.render.triangles,
    fps: performanceMonitor.live().fps,
  }),
};

let lastShadowExtent = -1;
const lastShadowTarget = new THREE.Vector3(Infinity, Infinity, Infinity);
function updateShadowFrustum() {
  const extent = THREE.MathUtils.clamp(camera.position.distanceTo(controls.target) * 0.8, 13, 190);
  if (!shadowDirty && Math.abs(extent - lastShadowExtent) < 0.5
    && lastShadowTarget.distanceToSquared(controls.target) < 0.01) return;
  const lightDistance = Math.max(45, extent * 2.4);
  sun.target.position.copy(controls.target);
  sun.position.copy(controls.target).addScaledVector(sunDirection, lightDistance);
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
  shadowDirty = false;
}

const sceneFocus = installSceneFocus(renderer.domElement);
installGlobalMenu(renderer.domElement);
const clock = new THREE.Clock();
let lastOverlayUpdate = 0;
function frame() {
  const rawDt = clock.getDelta();
  const dt = Math.min(rawDt, 0.05);
  cardWindUniforms.uTime.value += dt;
  if (playerController.enabled) playerController.update(rawDt);
  else {
    flyControls.update(dt);
    controls.update();
  }
  terrain.update(camera.position);
  updateShadowFrustum();
  renderer.info.reset(); // Include any cache-miss PBR captures in frame stats.
  prototype.update();
  renderer.render(scene, camera);
  performanceMonitor.tick(rawDt, renderer.info.render.calls, renderer.info.render.triangles);
  if (performance.now() - lastOverlayUpdate > 250) {
    lastOverlayUpdate = performance.now();
    environment.biome = terrain.getBiome(camera.position.x, camera.position.z).name;
    updateOverlay();
  }
}

async function start() {
  try {
    showLoading('growing terrain + capturing three shared PBR views…');
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const estimatedMiB = prototype.estimateCaptureMemory() / (1024 * 1024);
    if (estimatedMiB > 512 && !window.confirm(
      `The requested captures estimate ${estimatedMiB.toFixed(0)} MiB. Continue?`
    )) {
      throw new Error('Large capture allocation cancelled.');
    }
    terrain.update(camera.position, true);
    renderer.info.reset();
    prototype.update(true);
    if (renderer.compileAsync) await renderer.compileAsync(scene, camera);
    else renderer.compile(scene, camera);
    renderer.info.reset();
    renderer.render(scene, camera);
    hideLoading();
    setStatus('terrain ready · static captures cached · card wind active');
    setTimeout(() => setStatus(), 1800);
    performanceMonitor.reset();
    updateOverlay();
    window.__foliage.ready = true;
    sceneFocus.restore(true);
    clock.getDelta();
    renderer.setAnimationLoop(frame);
  } catch (error) {
    console.error('Cached-card prototype failed:', error);
    showLoading(`Prototype failed: ${error.message}`);
    setStatus('prototype failed · see console');
    window.__foliage.error = String(error?.stack || error);
    window.__foliage.ready = true;
  }
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

if (playerInitiallyEnabled) setPlayerEnabled(true);
start();
