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
import { exportForestPackage, readForestPackage, downloadBytes } from './captureStore.js';

const query = new URLSearchParams(location.search);
const queryNumber = (key, fallback) => {
  const value = query.get(key);
  return value !== null && Number.isFinite(parseInt(value, 10)) ? parseInt(value, 10) : fallback;
};

/* ============================================================
   Renderer / scene / camera
   ============================================================ */
const container = document.getElementById('app');
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.info.autoReset = false; // manual reset includes color + shadow passes
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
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

const camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 0.1, 1000);
camera.position.set(11, 7, 13);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 5, 0);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.minDistance = 2.5;
controls.maxDistance = 60;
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
skyDome.renderOrder = -1;
skyDome.frustumCulled = false;
scene.add(skyDome);

const sun = new THREE.DirectionalLight(0xfff1dc, 3.4);
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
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
   Ground
   ============================================================ */
const groundTex = createGroundTexture(512, 7);
const groundRadius = forestEnabled ? 600 : 110;
groundTex.repeat.set(forestEnabled ? 140 : 26, forestEnabled ? 140 : 26);
const ground = new THREE.Mesh(
  new THREE.CircleGeometry(groundRadius, 80),
  new THREE.MeshStandardMaterial({ map: groundTex, roughness: 1.0, metalness: 0.0 })
);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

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

const forestSettings = {
  enabled: forestEnabled,
  variants: queryNumber('variants', 2),
  trees: queryNumber('trees', 14),
  groves: queryNumber('groves', 18),
  horizonDensity: query.get('horizon') !== null ? Number.parseFloat(query.get('horizon')) : 1,
  horizonRadius: queryNumber('horizonRadius', 450),
  density: 1.0,
  maxFull: 4,
  captureSize: queryNumber('capture', 256),
  captureViews: queryNumber('views', 24),
  capturePitchStep: query.get('pitch') !== null ? Number.parseFloat(query.get('pitch')) : 15,
  captureAlphaTest: query.get('captureAlpha') !== null ? Number.parseFloat(query.get('captureAlpha')) : 0.18,
  lodBias: 1.0,
  groveSnapshots: true,
  impostorShadows: true,
};

function updateHorizonAtmosphere() {
  if (forestEnabled) scene.fog.far = Math.max(360, forestSettings.horizonRadius + 150);
}
updateHorizonAtmosphere();

const textures = createTextureCache();
let heroAsset = null;
let framed = false;

function disposeHero() {
  heroAsset?.dispose();
  heroAsset = null;
}

function frameTree(box) {
  const center = box.getCenter(new THREE.Vector3());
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
  controls.maxDistance = forestEnabled ? Math.max(dist * 6, 220) : dist * 4;
  controls.update();
}

function buildTree() {
  heroAsset = createTreeView(params, textures, windUniforms);
  scene.add(heroAsset.group);
  if (!framed) {
    framed = true;
    frameTree(heroAsset.box);
  }
}

const loading = document.getElementById('loading');
function hideLoading() {
  loading?.classList.add('hidden');
}

const captureStatus = document.getElementById('capture-status');
function setCaptureStatus(message = '') {
  if (!captureStatus) return;
  captureStatus.textContent = message;
  captureStatus.classList.toggle('visible', !!message);
}

const performanceMonitor = new PerformanceMonitor();
const performanceState = {
  fps: 0, frameMs: 0, worstFrameMs: 0, drawCalls: 0, triangles: 0,
  captureMB: 0, captureViews: 0, captureSeconds: 0,
  benchmarkMode: 'auto', benchmarkResult: '',
  showOverlay: query.get('stats') !== '0',
};

const forest = new Forest({
  scene, renderer, camera, textures, windUniforms,
  lights: { sun, hemi, fill, ambient },
  settings: forestSettings,
  onProgress: ({ done, total, label }) => {
    const percent = total > 1 ? ` · ${Math.round(done / total * 100)}%` : '';
    setCaptureStatus(`${label}${percent}`);
  },
});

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
  const memory = forest.getCaptureMemory();
  performanceState.captureMB = memory.mb;
  performanceState.captureViews = memory.views;
  performanceState.captureSeconds = forest.captureStats.lastDurationMs / 1000;
  performanceState.benchmarkMode = forest.benchmarkMode;
  if (!perfOverlay) return;
  perfOverlay.style.display = performanceState.showOverlay ? 'block' : 'none';
  const result = performanceState.benchmarkResult;
  perfOverlay.textContent =
    `${performanceState.fps.toFixed(1)} FPS · ${performanceState.frameMs.toFixed(1)} ms · ` +
    `${performanceState.drawCalls.toFixed(1)} calls · ${formatTriangles(performanceState.triangles)} tris\n` +
    `${forest.benchmarkMode.toUpperCase()} · ${memory.mb.toFixed(1)} MB captures · ${memory.views} views` +
    (result ? `\n${result}` : '');
}

/* ============================================================
   UI
   ============================================================ */
const environment = {
  elevation: 40, azimuth: 118, wind: 1.0, autoRotate: false,
  flyEnabled: true, flySpeed: 14, cameraMode: 'orbit',
};
updateSun(environment.elevation, environment.azimuth);

const lookControls = new LookControls(camera, controls, renderer.domElement, {
  center: new THREE.Vector3(0, 5, 0),
  onModeChange: (mode) => {
    environment.cameraMode = mode;
    controls.autoRotate = environment.autoRotate && mode === 'orbit';
  },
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
  .onChange((v) => updateSun(v, environment.azimuth));
envFolder.add(environment, 'azimuth', 0, 360, 1)
  .onChange((v) => updateSun(environment.elevation, v));
envFolder.add(environment, 'wind', 0, 3, 0.05).onChange((v) => { windUniforms.uWindStrength.value = v; });
envFolder.add(environment, 'autoRotate').onChange((v) => {
  controls.autoRotate = v && lookControls.mode === 'orbit';
  controls.autoRotateSpeed = 0.6;
}).listen();
envFolder.add(environment, 'cameraMode', {
  'Orbit centre': 'orbit', 'Free look': 'look',
}).name('camera mode').onChange((v) => lookControls.setMode(v)).listen();
envFolder.add({
  centre() {
    if (heroAsset) lookControls.setCenter(heroAsset.box.getCenter(new THREE.Vector3()));
    lookControls.setMode('orbit');
  },
}, 'centre').name('⌖ centre on tree');
envFolder.add(environment, 'flyEnabled').name('WASD fly').onChange((v) => flyControls.setEnabled(v));
envFolder.add(environment, 'flySpeed', 2, 40, 1).name('fly speed').onChange((v) => { flyControls.speed = v; });

const groveFolder = gui.addFolder('Grove / reusable LOD');
groveFolder.add(forestSettings, 'trees', 0, 40, 1).name('near trees').onFinishChange(requestPlacements);
groveFolder.add(forestSettings, 'groves', 0, 120, 1).name('grove snapshots').onFinishChange(requestPlacements);
groveFolder.add(forestSettings, 'density', 0.4, 2.0, 0.05).name('grove density').onFinishChange(requestPlacements);
groveFolder.add(forestSettings, 'horizonDensity', 0, 4, 0.25).name('horizon density').onFinishChange(requestPlacements);
groveFolder.add(forestSettings, 'horizonRadius', 150, 600, 50).name('horizon radius').onFinishChange(requestPlacements);
groveFolder.add(forestSettings, 'groveSnapshots').name('use grove LOD').onChange(() => forest.update(true));
groveFolder.add(forestSettings, 'lodBias', 0.6, 1.8, 0.05).name('quality / LOD bias').onChange(() => forest.update(true));
groveFolder.add(forestSettings, 'maxFull', 0, 8, 1).name('full background trees').onFinishChange(requestPlacements);
groveFolder.add(forestSettings, 'captureSize', 256, 768, 128).name('capture resolution').onFinishChange(requestRebuild);
groveFolder.add(forestSettings, 'captureViews', 8, 64, 4).name('yaw views / ring').onFinishChange(requestRebuild);
groveFolder.add(forestSettings, 'capturePitchStep', {
  '30°': 30, '15°': 15, '10°': 10, '7.5°': 7.5, '5°': 5,
}).name('pitch step').onFinishChange(requestRebuild);
groveFolder.add(forestSettings, 'captureAlphaTest', 0.01, 0.42, 0.01).name('capture cutout').onFinishChange(requestRebuild);
groveFolder.add(forestSettings, 'impostorShadows').name('impostor shadows').onChange((v) => forest.setImpostorShadows(v));

const statsFolder = gui.addFolder('Live reuse stats');
statsFolder.add(forest.stats, 'hero').listen();
statsFolder.add(forest.stats, 'fullTrees').name('full background').listen();
statsFolder.add(forest.stats, 'treeCards').name('tree cards').listen();
statsFolder.add(forest.stats, 'groveCards').name('grove cards').listen();
statsFolder.add(forest.stats, 'representedTrees').name('trees represented').listen();
statsFolder.add(forest.stats, 'capturedAssets').name('cached captures').listen();
statsFolder.close();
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
performanceFolder.add(performanceState, 'fps').name('FPS').listen();
performanceFolder.add(performanceState, 'frameMs').name('frame ms').listen();
performanceFolder.add(performanceState, 'worstFrameMs').name('worst ms').listen();
performanceFolder.add(performanceState, 'drawCalls').name('draw calls').listen();
performanceFolder.add(performanceState, 'triangles').name('triangles').listen();
performanceFolder.add(performanceState, 'captureMB').name('capture MB').listen();
performanceFolder.add(performanceState, 'captureViews').name('capture views').listen();
performanceFolder.add(performanceState, 'captureSeconds').name('capture sec').listen();
performanceFolder.add(forest, 'benchmarkMode', {
  'Auto LOD': 'auto', 'Raw 3D': 'raw', 'Impostors': 'impostor',
}).name('mode').onChange((value) => {
  forest.setBenchmarkMode(value);
  performanceMonitor.reset();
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
   cancellable and progressive: old cards disappear, full geometry remains,
   and each new card appears independently when its bake completes. */
let updateToken = 0;
function requestPlacements() {
  if (!forestSettings.enabled) return;
  const token = ++updateToken;
  if (window.__foliage) window.__foliage.ready = false;
  setCaptureStatus('updating horizon placements…');
  updateHorizonAtmosphere();
  forest.updatePlacements().then(() => {
    if (token !== updateToken) return;
    setCaptureStatus();
    if (window.__foliage) window.__foliage.ready = true;
    forest.update(true);
  }).catch((error) => {
    if (token !== updateToken) return;
    console.error('Placement update failed:', error);
    setCaptureStatus('placement update failed');
    if (window.__foliage) window.__foliage.ready = true;
  });
}

function requestRebuild() {
  const token = ++updateToken;
  if (window.__foliage) {
    window.__foliage.ready = false;
    window.__foliage.heroReady = false;
  }
  setCaptureStatus('updating full geometry…');
  forest.reset(); // cancels the previous capture generation and hides old cards
  disposeHero();
  buildTree(); // no camera reframing and no loading overlay
  hideLoading();

  const activeSeeds = new Set([params.seed]);
  for (let i = 1; i < forestSettings.variants; i++) activeSeeds.add(params.seed + i * 101);
  textures.retain(activeSeeds);

  setCaptureStatus('baking relightable impostors…');
  const capturePromise = forestSettings.enabled
    ? forest.rebuild(params, heroAsset)
    : Promise.resolve().then(() => { forest.ready = true; });
  if (window.__foliage) window.__foliage.heroReady = true;

  capturePromise.then(() => {
    if (token !== updateToken) return;
    setCaptureStatus();
    if (window.__foliage) window.__foliage.ready = true;
    forest.update(true);
  }).catch((error) => {
    if (token !== updateToken) return;
    console.error('Foliage capture failed; full geometry remains active:', error);
    setCaptureStatus('capture failed · full geometry remains active');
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
  setCaptureStatus('reading baked assets…');
  const { app, captures } = await readForestPackage(buffer);
  if (token !== updateToken) return;
  forest.reset();
  disposeHero();
  Object.assign(params, app.params);
  Object.assign(forestSettings, app.forestSettings);
  Object.assign(environment, app.environment);
  framed = true;
  buildTree();
  hideLoading();
  const activeSeeds = new Set([params.seed]);
  for (let i = 1; i < forestSettings.variants; i++) activeSeeds.add(params.seed + i * 101);
  textures.retain(activeSeeds);
  await forest.rebuild(params, heroAsset, { capture: false });
  if (token !== updateToken) return;
  await forest.loadCaptures(captures);
  if (token !== updateToken) return;

  camera.position.fromArray(app.camera.position);
  controls.target.fromArray(app.camera.target);
  controls.update();
  lookControls.setCenter(controls.target);
  lookControls.setMode(app.lookMode || 'orbit');
  updateSun(environment.elevation, environment.azimuth);
  windUniforms.uWindStrength.value = environment.wind;
  flyControls.speed = environment.flySpeed;
  flyControls.setEnabled(environment.flyEnabled);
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
    shadows: renderer.shadowMap.enabled,
    sunShadows: sun.castShadow,
  };
  let succeeded = false;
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
      },
      capture: forest.getCaptureMemory(),
      captureSeconds: forest.captureStats.lastDurationMs / 1000,
      modes: {},
    };

    for (const mode of ['raw', 'impostor']) {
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
    result.speedup = raw.fps > 0 ? impostor.fps / raw.fps : 0;
    result.frameTimeReduction = raw.frameMs > 0 ? 1 - impostor.frameMs / raw.frameMs : 0;
    lastBenchmark = result;
    performanceState.benchmarkResult =
      `${result.speedup.toFixed(2)}× · raw ${raw.fps.toFixed(1)} · impostor ${impostor.fps.toFixed(1)} FPS`;
    succeeded = true;
    return result;
  } finally {
    forest.setBenchmarkMode(previous.mode);
    windUniforms.uWindStrength.value = previous.wind;
    controls.autoRotate = previous.autoRotate;
    controls.enabled = previous.controlsEnabled;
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
  flyControls.update(rawDt);
  controls.update();
  skyDome.position.copy(camera.position);
  forest.update();
  updateForestShadowFrustum();
  forest.updateLightDirection();
  renderer.info.reset();
  renderer.render(scene, camera);
  performanceMonitor.tick(rawDt, renderer.info.render.calls, renderer.info.render.triangles);
  if (performance.now() - lastOverlayUpdate > 250) {
    lastOverlayUpdate = performance.now();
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
  scene, camera, renderer, params, controls, windUniforms, forest, forestSettings,
  environment, updateSun,
  performanceMonitor, performanceState, runBenchmark, flyControls, lookControls,
  exportForest, importForest,
  get lastBenchmark() { return lastBenchmark; },
  ready: false,
  heroReady: false,
  get heroAsset() { return heroAsset; },
  rebuild: requestRebuild,
  stats: () => ({
    ready: window.__foliage.ready,
    capturing: forest.capturing,
    heroLeaves: heroAsset?.leafCount || 0,
    triangles: renderer.info.render.triangles,
    drawCalls: renderer.info.render.calls,
    fps: performanceMonitor.live().fps,
    benchmarkMode: forest.benchmarkMode,
    captureMemory: forest.getCaptureMemory(),
    ...forest.stats,
  }),
};

const assetInput = document.getElementById('asset-import');
assetInput.addEventListener('change', async () => {
  try {
    const file = assetInput.files?.[0];
    if (file) await importForest(await file.arrayBuffer());
  } catch (error) {
    console.error('Forest import failed:', error);
    setCaptureStatus('import failed · invalid or incompatible package');
  } finally {
    assetInput.value = '';
  }
});

updatePerformanceOverlay();
requestRebuild();
