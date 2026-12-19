import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import GUI from 'three/addons/libs/lil-gui.module.min.js';
import { generateTree } from './tree.js';
import { createBarkTextures, createLeafTexture, createGroundTexture } from './textures.js';

/* ============================================================
   Renderer / scene / camera
   ============================================================ */
const container = document.getElementById('app');

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.outputColorSpace = THREE.SRGBColorSpace;
container.appendChild(renderer.domElement);

const scene = new THREE.Scene();
// Fog colour matches the sky horizon so distant ground melts into the sky.
scene.fog = new THREE.Fog(0xb8d0e6, 45, 130);

const camera = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 0.1, 1000);
camera.position.set(11, 7, 13);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 5, 0);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.minDistance = 2.5;
controls.maxDistance = 60;
controls.maxPolarAngle = Math.PI * 0.54;

/* ============================================================
   Sky dome + sun
   A hand-tuned gradient dome (not tone-mapped) so the sky keeps its
   colour regardless of scene exposure, plus a soft sun disc/glow that
   tracks the directional light.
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
        gl_Position.z = gl_Position.w; // pin to far plane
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

// Cool bounce/fill from the opposite side so shadowed foliage isn't black.
const fill = new THREE.DirectionalLight(0xaec4d8, 0.6);
fill.position.set(-12, 8, -6);
scene.add(fill);

// Gentle cool ambient to lift the deepest shadows without flattening.
scene.add(new THREE.AmbientLight(0x556677, 0.15));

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
groundTex.repeat.set(26, 26);
const ground = new THREE.Mesh(
  new THREE.CircleGeometry(110, 80),
  new THREE.MeshStandardMaterial({ map: groundTex, roughness: 1.0, metalness: 0.0 })
);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

/* ============================================================
   Wind — leaf flutter (local bend) + whole-canopy sway (world)
   ============================================================ */
const windUniforms = {
  uTime: { value: 0 },
  uWindStrength: { value: 1.0 },
};

const WIND_PROJECT = /* glsl */`
  // Per-leaf flutter: bend the tip while the base stays attached.
  #ifdef USE_INSTANCING
    float localH = clamp( transformed.y, 0.0, 1.5 );
    float fid = float( gl_InstanceID );
    float fl = sin( uTime * 6.5 + fid * 1.7 ) * 0.14
             + sin( uTime * 11.0 + fid * 0.9 ) * 0.05;
    transformed.x += fl * localH * localH * uWindStrength;
    transformed.z += cos( uTime * 5.3 + fid * 2.3 ) * 0.10 * localH * localH * uWindStrength;
  #endif

  vec4 mvPosition = vec4( transformed, 1.0 );
  #ifdef USE_INSTANCING
    mvPosition = instanceMatrix * mvPosition;
  #endif

  // Coherent canopy sway, stronger higher up.
  float heightFactor = smoothstep( 1.5, 10.0, mvPosition.y );
  float phase = uTime * 1.6 + mvPosition.x * 0.32 + mvPosition.z * 0.24;
  float amp = uWindStrength * 0.06 * heightFactor;
  mvPosition.x += sin( phase ) * amp + sin( phase * 2.3 + 1.0 ) * amp * 0.4;
  mvPosition.z += cos( phase * 0.8 ) * amp;
  mvPosition.y += sin( phase * 1.3 ) * amp * 0.2;

  mvPosition = modelViewMatrix * mvPosition;
  gl_Position = projectionMatrix * mvPosition;
`;

function applyWind(material) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = windUniforms.uTime;
    shader.uniforms.uWindStrength = windUniforms.uWindStrength;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        uniform float uTime;
        uniform float uWindStrength;
      `)
      .replace('#include <project_vertex>', WIND_PROJECT);
  };
  material.customProgramCacheKey = () => 'foliage-wind';
}

/* ============================================================
   Tree construction / rebuild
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

// Allow ?seed=&depth=&leaves= in the URL for shareable / lightweight trees.
{
  const q = new URLSearchParams(location.search);
  const num = (k) => { const v = q.get(k); return v !== null && Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : null; };
  const s = num('seed'); if (s !== null) params.seed = s;
  const d = num('depth'); if (d !== null) params.maxDepth = d;
  const l = num('leaves'); if (l !== null) params.leavesPerTip = l;
}

let treeGroup = null;
let leafMaterial = null;
let leafDepthMaterial = null;
let barkTextures = null;
let leafTexture = null;
let framed = false;

function disposeTree() {
  if (!treeGroup) return;
  scene.remove(treeGroup);
  treeGroup.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
  treeGroup = null;
}

function frameTree(box) {
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  controls.target.copy(center);

  // Fit the box dimensions directly (tighter than a bounding sphere for a
  // tall, narrow tree). halfW uses the xz diagonal = worst-case width.
  const fov = (camera.fov * Math.PI) / 180;
  const halfH = size.y * 0.5;
  const halfW = 0.5 * Math.hypot(size.x, size.z);
  const distH = halfH / Math.tan(fov / 2);
  const distW = halfW / (Math.tan(fov / 2) * camera.aspect);
  const dist = Math.max(distH, distW) * 1.16;

  // Fairly level, slightly-elevated hero angle so blue sky sits behind the crown.
  const dir = new THREE.Vector3(0.60, 0.14, 0.78).normalize();
  camera.position.copy(center).addScaledVector(dir, dist);
  camera.near = Math.max(0.1, dist / 200);
  camera.far = Math.max(1000, dist * 30);
  camera.updateProjectionMatrix();
  controls.minDistance = dist * 0.25;
  controls.maxDistance = dist * 4;
  controls.update();
}

function buildTree() {
  disposeTree();

  const { branchGeometry, leaves } = generateTree(params);
  branchGeometry.computeBoundingBox();
  const box = branchGeometry.boundingBox.clone();
  box.expandByScalar(params.leafSize * 3);

  treeGroup = new THREE.Group();

  // ---- Branches ----
  if (!barkTextures || barkTextures.seed !== params.seed) {
    if (barkTextures) {
      barkTextures.map.dispose();
      barkTextures.normalMap.dispose();
      barkTextures.roughnessMap.dispose();
    }
    barkTextures = { seed: params.seed, ...createBarkTextures(512, params.seed) };
  }
  const barkMat = new THREE.MeshStandardMaterial({
    map: barkTextures.map,
    normalMap: barkTextures.normalMap,
    roughnessMap: barkTextures.roughnessMap,
    roughness: 1.0,
    metalness: 0.0,
    normalScale: new THREE.Vector2(1.4, 1.4),
  });
  const branches = new THREE.Mesh(branchGeometry, barkMat);
  branches.castShadow = true;
  branches.receiveShadow = true;
  treeGroup.add(branches);

  // ---- Leaves ----
  if (!leafTexture || leafTexture.seed !== params.seed) {
    if (leafTexture) leafTexture.tex.dispose();
    leafTexture = { seed: params.seed, tex: createLeafTexture(256, params.seed + 1) };
  }

  if (!leafMaterial) {
    leafMaterial = new THREE.MeshStandardMaterial({
      map: leafTexture.tex,
      alphaTest: 0.42,
      side: THREE.DoubleSide,
      roughness: 0.62,
      metalness: 0.0,
    });
    // Fake subsurface scattering so backlit leaves glow instead of going black.
    leafMaterial.emissive = new THREE.Color(0x35521f);
    leafMaterial.emissiveMap = leafTexture.tex;
    leafMaterial.emissiveIntensity = 0.4;
    applyWind(leafMaterial);

    leafDepthMaterial = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      map: leafTexture.tex,
      alphaTest: 0.42,
    });
    applyWind(leafDepthMaterial);
  } else {
    leafMaterial.map = leafTexture.tex;
    leafMaterial.emissiveMap = leafTexture.tex;
    leafMaterial.needsUpdate = true;
    leafDepthMaterial.map = leafTexture.tex;
    leafDepthMaterial.needsUpdate = true;
  }

  const leafGeom = new THREE.PlaneGeometry(1, 1, 2, 3);
  leafGeom.translate(0, 0.5, 0); // pivot at leaf base
  // Cup the leaf: a keel fold along the midrib plus a gentle tip curl, so
  // leaves aren't perfectly flat billboards and catch light across their surface.
  {
    const p = leafGeom.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const y = p.getY(i);
      p.setZ(i, 0.16 * Math.abs(x) - 0.10 * y * y);
    }
    leafGeom.computeVertexNormals();
  }

  const leafMesh = new THREE.InstancedMesh(leafGeom, leafMaterial, leaves.length);
  leafMesh.castShadow = true;
  // Leaves receive shadows so the canopy keeps its dappled depth (leaf-on-leaf
  // and branch-on-leaf). Fill/ambient are tuned so shadows read as depth, not black.
  leafMesh.receiveShadow = true;
  leafMesh.customDepthMaterial = leafDepthMaterial;
  leafMesh.frustumCulled = false;

  const dummy = new THREE.Object3D();
  for (let i = 0; i < leaves.length; i++) {
    const leaf = leaves[i];
    dummy.position.copy(leaf.position);
    dummy.quaternion.copy(leaf.quaternion);
    dummy.scale.set(leaf.scale, leaf.scale * 1.5, leaf.scale);
    dummy.updateMatrix();
    leafMesh.setMatrixAt(i, dummy.matrix);
    leafMesh.setColorAt(i, leaf.color);
  }
  leafMesh.instanceMatrix.needsUpdate = true;
  if (leafMesh.instanceColor) leafMesh.instanceColor.needsUpdate = true;

  treeGroup.add(leafMesh);
  scene.add(treeGroup);

  if (!framed) {
    framed = true;
    frameTree(box);
  }

  const loading = document.getElementById('loading');
  if (loading) loading.classList.add('hidden');
}

/* ============================================================
   UI
   ============================================================ */
const environment = { elevation: 40, azimuth: 118, wind: 1.0, autoRotate: false };
updateSun(environment.elevation, environment.azimuth);
buildTree();

const gui = new GUI({ title: 'Foliage' });

const treeFolder = gui.addFolder('Tree');
treeFolder.add(params, 'seed', 1, 9999, 1).onFinishChange(buildTree);
treeFolder.add(params, 'maxDepth', 3, 7, 1).onFinishChange(buildTree);
treeFolder.add(params, 'trunkLength', 3, 8, 0.1).onFinishChange(buildTree);
treeFolder.add(params, 'trunkRadius', 0.15, 0.6, 0.01).onFinishChange(buildTree);
treeFolder.add(params, 'branchSpread', 0.2, 1.3, 0.02).onFinishChange(buildTree);
treeFolder.add(params, 'leavesPerTip', 4, 60, 1).onFinishChange(buildTree);
treeFolder.add(params, 'leafSize', 0.06, 0.4, 0.01).onFinishChange(buildTree);

const envFolder = gui.addFolder('Environment');
envFolder.add(environment, 'elevation', 2, 80, 1).onChange((v) => updateSun(v, environment.azimuth));
envFolder.add(environment, 'azimuth', 0, 360, 1).onChange((v) => updateSun(environment.elevation, v));
envFolder.add(environment, 'wind', 0, 3, 0.05).onChange((v) => { windUniforms.uWindStrength.value = v; });
envFolder.add(environment, 'autoRotate').onChange((v) => { controls.autoRotate = v; controls.autoRotateSpeed = 0.6; });

gui.add({
  regenerate() {
    params.seed = 1 + Math.floor(Math.random() * 9998);
    buildTree();
    gui.controllersRecursive().forEach((c) => c.updateDisplay());
  },
}, 'regenerate').name('🎲  regenerate');

/* ============================================================
   Loop
   ============================================================ */
const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.05);
  windUniforms.uTime.value += dt;
  controls.update();
  skyDome.position.copy(camera.position); // infinite sky follows the camera
  renderer.render(scene, camera);
});

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// Expose for debugging / console tinkering.
window.__foliage = { scene, camera, renderer, params, buildTree, windUniforms, controls };
