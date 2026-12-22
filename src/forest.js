import * as THREE from 'three';
import { cloneTreeView, createTreeView } from './treeView.js';
import { ImpostorBatch, ImpostorCapture } from './impostors.js';
import { BakedImpostorBatch, BakedImpostorCapture } from './bakedImpostors.js';
import { mulberry32 } from './textures.js';
import { detectCompressionSupport, disposeTextureCompression } from './textureCompression.js';
import { captureFromPackage } from './captureStore.js';
import { projectedPixelSize, projectedTextureLod, shouldUseFullGeometry } from './lod.js';
import { CaptureError, asCaptureError } from './captureDiagnostics.js';
import {
  estimateCaptureBytes, estimateCaptureTransientBytes,
  measureCaptureMemory, measureSceneMemory, resolveMemoryBudgets, MiB,
} from './memory.js';

const TAU = Math.PI * 2;
const WORLD_UP = new THREE.Vector3(0, 1, 0);
const ASSET_METRICS = new WeakMap();
const GROVE_LAYOUTS = [
  { name: 'sparse', count: 3, radius: 7.0 },
  { name: 'balanced', count: 7, radius: 8.5 },
  { name: 'dense', count: 14, radius: 9.5 },
];

function assetMetrics(asset) {
  if (!ASSET_METRICS.has(asset)) {
    const size = asset.box.getSize(new THREE.Vector3());
    ASSET_METRICS.set(asset, {
      center: asset.box.getCenter(new THREE.Vector3()),
      worldSize: Math.max(size.x, size.y, size.z) * 1.16,
    });
  }
  return ASSET_METRICS.get(asset);
}

function assetWorldSize(asset) {
  return assetMetrics(asset).worldSize;
}

function disposeCapture(capture) {
  (capture?.albedoTexture || capture?.texture)?.dispose();
  capture?.normalTexture?.dispose();
}

/**
 * Instanced forest with screen-space LOD:
 *   full shared geometry -> individual multi-angle tree card -> multi-tree grove card.
 * Every capture is made from the same full-density assets as the close LOD.
 */
export class Forest {
  constructor({
    scene, renderer, camera, textures, windUniforms, lights, settings,
    onProgress, onError, onFallback,
    placementProvider = null, variationFactory = null,
  }) {
    this.scene = scene;
    this.renderer = renderer;
    this.camera = camera;
    this.textures = textures;
    this.windUniforms = windUniforms;
    this.lights = lights;
    this.settings = settings;
    this.placementProvider = placementProvider;
    this.variationFactory = variationFactory;
    this.onProgress = onProgress;
    this.onError = onError;
    this.onFallback = onFallback;
    this.activeCaptureContext = { asset: 'forest', view: null, stage: 'idle' };
    this.group = new THREE.Group();
    this.group.name = 'instanced-forest';
    scene.add(this.group);

    this.generation = 0;
    this.capturing = false;
    this.ready = false;
    this.fullGeometryFallback = false;
    this.variants = [];
    this.ownedVariants = [];
    this.treeCaptures = [];
    this.groveCaptures = [];
    this.treeBatches = [];
    this.groveBatches = [];
    this.fullPools = [];
    this.placements = [];
    this.standalone = [];
    this.groves = [];
    this.layouts = [];
    this.heroAsset = null;
    this.heroPlacement = null;
    this.lastCameraPosition = new THREE.Vector3(Infinity, Infinity, Infinity);
    this.lastCameraQuaternion = new THREE.Quaternion(0, 0, 0, 0);
    this.lastProjectionMatrix = new THREE.Matrix4();
    this.lastLightPosition = new THREE.Vector3(Infinity, Infinity, Infinity);
    this.lastLightTarget = new THREE.Vector3(Infinity, Infinity, Infinity);
    this._workCenter = new THREE.Vector3();
    this._viewCenter = new THREE.Vector3();
    this._cullSphere = new THREE.Sphere();
    this._cameraFrustum = new THREE.Frustum();
    this._lightFrustum = new THREE.Frustum();
    this._frustumMatrix = new THREE.Matrix4();
    this.benchmarkMode = 'auto';
    this.rawGroup = null;
    this.rawClones = [];
    this.captureStats = {
      lastDurationMs: 0, totalViews: 0, completedViews: 0,
      estimatedBytes: 0, transientBytes: 0, peakBytes: 0,
      totalPeakBytes: 0, sceneBytes: 0, lastError: null, rejectionReason: '',
      fallbacks: [],
    };
    this.stats = {
      hero: 'full', fullTrees: 0, treeCards: 0, groveCards: 0,
      representedTrees: 0, capturedAssets: 0,
      fullLeafInstances: 0, impostorLodMin: 0, impostorLodMax: 0, impostorLodAverage: 0,
      culledTrees: 0,
    };
  }

  async rebuild(params, heroAsset, { capture = true } = {}) {
    const generation = ++this.generation;
    this._clear();
    this.ready = false;
    this.heroAsset = heroAsset;
    if (!this.settings.enabled) {
      await disposeTextureCompression();
      this.ready = true;
      return;
    }

    this.params = { ...params };
    this.variants = [heroAsset];
    this.ownedVariants = [];
    // Variant zero is the actual hero asset: no duplicate hero generation.
    for (let i = 1; i < this.settings.variants; i++) {
      const variantParams = this.variationFactory
        ? this.variationFactory(i, { ...params })
        : {
          ...params,
          seed: params.seed + i * 101,
          bakedYaw: (i / this.settings.variants) * TAU,
        };
      const variant = createTreeView(
        variantParams,
        this.textures,
        this.windUniforms,
        { alphaToCoverage: this.renderer.getContext().getContextAttributes().antialias }
      );
      this.variants.push(variant);
      this.ownedVariants.push(variant);
    }

    this._createLayouts();
    this._createPlacements();
    this._createBatches();
    // Only legacy non-capture-only mode may show runtime source geometry.
    this.fullGeometryFallback = !this.settings.impostorOnly && !this.placementProvider;
    this.update(true);
    if (capture) await this._captureAll(generation);
    else await disposeTextureCompression();
    if (generation !== this.generation) return;
    this.ready = capture;
    this.update(true);
    if (capture) this.onProgress?.({ done: 1, total: 1, label: 'forest ready' });
  }

  _createLayouts() {
    if (this.placementProvider) {
      this.layouts = [];
      return;
    }
    const rand = mulberry32(this.params.seed * 31 + 917);
    this.layouts = GROVE_LAYOUTS.map((definition, prototypeIndex) => {
      const members = [];
      for (let i = 0; i < definition.count; i++) {
        // Golden-angle spacing gives even coverage; dense prototypes add trees,
        // never remove leaves from the trees themselves.
        const radius = definition.radius * Math.sqrt((i + 0.35) / definition.count);
        const angle = i * 2.399963229728653 + prototypeIndex * 0.71 + (rand() - 0.5) * 0.28;
        const position = new THREE.Vector3(
          Math.cos(angle) * radius + (rand() - 0.5) * 1.2,
          0,
          Math.sin(angle) * radius + (rand() - 0.5) * 1.2
        );
        const randomYaw = rand() * TAU;
        members.push({
          position,
          // Baked members stay canonical even when a grove expands into
          // individual cards; relightable members retain arbitrary yaw.
          yaw: this.settings.lightingMode === 'baked' ? 0 : randomYaw,
          scale: 0.80 + rand() * 0.34,
          variant: Math.floor(rand() * this.variants.length),
        });
      }
      const box = new THREE.Box3();
      const matrix = new THREE.Matrix4();
      const quaternion = new THREE.Quaternion();
      const scale = new THREE.Vector3();
      for (const member of members) {
        const asset = this.variants[member.variant];
        quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), member.yaw);
        scale.setScalar(member.scale);
        matrix.compose(member.position, quaternion, scale);
        box.union(asset.box.clone().applyMatrix4(matrix));
      }
      const size = box.getSize(new THREE.Vector3());
      return {
        ...definition,
        members,
        center: box.getCenter(new THREE.Vector3()),
        worldSize: Math.max(size.x, size.y, size.z) * 1.16,
      };
    });
  }

  getOverlapFrame() {
    if (!this.heroAsset || !this.standalone.length) return null;
    const right = this.standalone[0];
    const bounds = this.heroAsset.box.clone().union(this.heroAsset.box.clone().translate(right.position));
    const center = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3());
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const distH = size.y * 0.5 / Math.tan(fov * 0.5);
    const distW = size.x * 0.5 / (Math.tan(fov * 0.5) * this.camera.aspect);
    const distance = Math.max(distH, distW) * 1.28;
    const origin = this.heroPlacement?.position || new THREE.Vector3();
    const separation = right.position.clone().sub(origin);
    const direction = Math.abs(separation.x) + Math.abs(separation.z) > 0.0001
      ? new THREE.Vector3(-separation.z, 0, separation.x).normalize()
      : new THREE.Vector3(0, 0, 1);
    if (direction.z < 0) direction.negate();
    // The camera lies on the pair's perpendicular bisector. Both assets then
    // have the same radial capture distance despite their depth offset.
    const captureDistance = Math.hypot(distance, separation.length() * 0.5);
    return { bounds, center, size, direction, distance, captureDistance };
  }

  _createPlacements() {
    if (this.placementProvider) {
      this.placementProvider.update?.(this.camera.position);
      const origin = this.placementProvider.getOrigin?.() || { x: 0, y: 0, z: 0 };
      this.standalone = this.placementProvider.getPlacements().map((placement) => ({
        ...placement,
        position: new THREE.Vector3(
          placement.position.x, placement.position.y, placement.position.z
        ),
        yaw: this.settings.lightingMode === 'baked' ? 0 : placement.yaw,
        variant: ((placement.variant % this.variants.length) + this.variants.length)
          % this.variants.length,
        grove: null,
        distance: 0,
        pixels: 0,
      }));
      this.placements = [...this.standalone];
      this.groves = [];
      this.heroPlacement = {
        position: new THREE.Vector3(origin.x, origin.y, origin.z),
        yaw: 0, scale: 1, variant: 0, grove: null, distance: 0, pixels: 0, hero: true,
      };
      return;
    }
    const rand = mulberry32(this.params.seed * 47 + 123);
    this.standalone = [];
    this.groves = [];
    this.placements = [];

    if (this.settings.layout === 'overlap') {
      // Deterministic A/B fixture: the hero stays at the origin and a second
      // tree sits slightly in front of it, with crown overlap but distinct
      // trunks. Both modes use the same asset, scale, yaw, and camera.
      const size = this.heroAsset.box.getSize(new THREE.Vector3());
      const placement = {
        position: new THREE.Vector3(size.x * 0.78, 0, size.z * 0.22),
        yaw: 0,
        scale: 1,
        variant: 0,
        grove: null,
        distance: 0,
        pixels: 0,
      };
      this.standalone.push(placement);
      this.placements.push(placement);
      this.heroPlacement = {
        position: new THREE.Vector3(), yaw: 0, scale: 1, variant: 0,
        grove: null, distance: 0, pixels: 0, hero: true,
      };
      return;
    }

    // Spatial-hash rejection keeps dense horizon placement near O(n), rather
    // than comparing every candidate with every previously placed grove.
    const grids = new WeakMap();
    const cellSize = 16;
    const gridFor = (existing) => {
      if (!grids.has(existing)) grids.set(existing, new Map());
      return grids.get(existing);
    };
    const cellKey = (x, z) => `${Math.floor(x / cellSize)},${Math.floor(z / cellSize)}`;
    const insert = (grid, position) => {
      const key = cellKey(position.x, position.z);
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(position);
    };
    const placeInAnnulus = (inner, outer, existing, minDistance) => {
      const grid = gridFor(existing);
      const minDistanceSq = minDistance * minDistance;
      for (let attempt = 0; attempt < 40; attempt++) {
        const angle = rand() * TAU;
        const radius = Math.sqrt(inner * inner + rand() * (outer * outer - inner * inner));
        const position = new THREE.Vector3(Math.cos(angle) * radius, 0, Math.sin(angle) * radius);
        const cx = Math.floor(position.x / cellSize);
        const cz = Math.floor(position.z / cellSize);
        let accepted = true;
        for (let dx = -1; dx <= 1 && accepted; dx++) {
          for (let dz = -1; dz <= 1 && accepted; dz++) {
            const cell = grid.get(`${cx + dx},${cz + dz}`);
            if (!cell) continue;
            for (const other of cell) {
              if (other.distanceToSquared(position) < minDistanceSq) {
                accepted = false;
                break;
              }
            }
          }
        }
        if (accepted) {
          insert(grid, position);
          return position;
        }
      }
      const angle = rand() * TAU;
      const position = new THREE.Vector3(Math.cos(angle) * outer, 0, Math.sin(angle) * outer);
      insert(grid, position);
      return position;
    };

    for (let i = 0; i < this.settings.trees; i++) {
      const position = placeInAnnulus(18, 60, this.standalone, 4.5);
      const randomYaw = rand() * TAU;
      const placement = {
        position,
        // A beauty bake includes the canonical asset's orientation relative
        // to the sun. Runtime yaw would incorrectly rotate that lighting too.
        yaw: this.settings.lightingMode === 'baked' ? 0 : randomYaw,
        scale: 0.80 + rand() * 0.38,
        variant: Math.floor(rand() * this.variants.length),
        grove: null,
        distance: 0,
        pixels: 0,
      };
      this.standalone.push(placement);
      this.placements.push(placement);
    }

    const density = this.settings.density;
    const weights = [1 / Math.max(0.25, density), 1, density];
    const weightSum = weights[0] + weights[1] + weights[2];
    const addGrove = (position) => {
      let pick = rand() * weightSum;
      let prototypeIndex = 0;
      while (prototypeIndex < 2 && pick > weights[prototypeIndex]) {
        pick -= weights[prototypeIndex];
        prototypeIndex++;
      }
      const randomYaw = rand() * TAU;
      const grove = {
        position,
        yaw: this.settings.lightingMode === 'baked' ? 0 : randomYaw,
        scale: 0.82 + rand() * 0.34,
        protoIndex: prototypeIndex,
        expanded: false,
        members: [],
        distance: 0,
        pixels: 0,
      };
      const layout = this.layouts[prototypeIndex];
      const cosine = Math.cos(grove.yaw);
      const sine = Math.sin(grove.yaw);
      for (const member of layout.members) {
        const x = member.position.x * grove.scale;
        const z = member.position.z * grove.scale;
        const placement = {
          position: new THREE.Vector3(
            grove.position.x + x * cosine + z * sine,
            0,
            grove.position.z - x * sine + z * cosine
          ),
          yaw: grove.yaw + member.yaw,
          scale: grove.scale * member.scale,
          variant: member.variant,
          grove,
          distance: 0,
          pixels: 0,
        };
        grove.members.push(placement);
        this.placements.push(placement);
      }
      this.groves.push(grove);
    };

    for (let i = 0; i < this.settings.groves; i++) {
      const position = placeInAnnulus(52, 150, this.groves, Math.max(5, 11 - this.settings.groves * 0.06));
      addGrove(position);
    }

    // Additional far groves reuse captures and draw calls. Density comes from
    // tree count, never from enlarging individual world-space trees.
    const extraGroves = Math.max(0, Math.round(this.settings.groves * (this.settings.horizonDensity - 1)));
    for (let i = 0; i < extraGroves; i++) {
      const position = placeInAnnulus(150, this.settings.horizonRadius, this.groves, 8);
      addGrove(position);
    }

    this.heroPlacement = {
      position: new THREE.Vector3(), yaw: 0, scale: 1, variant: 0,
      grove: null, distance: 0, pixels: 0, hero: true,
    };
  }

  _createBatch(capture, capacity) {
    const Batch = this.settings.lightingMode === 'baked' ? BakedImpostorBatch : ImpostorBatch;
    const batch = new Batch(capture, capacity, this.windUniforms, {
      alphaToCoverage: Batch === BakedImpostorBatch
        && this.renderer.getContext().getContextAttributes().antialias,
      receiveShadows: this.settings.impostorReceiveShadows !== false,
      sharpViews: this.settings.sharpViews !== false,
    });
    batch.setShadowsEnabled(this.settings.impostorShadows);
    batch.setResolution?.({
      viewportHeight: this.renderer.domElement.height,
      texelsPerPixel: this.settings.texelsPerPixel ?? 1,
    });
    this.group.add(batch.mesh);
    return batch;
  }

  _createBatches() {
    const variantCounts = this.variants.map(() => 1); // include the hero card
    for (const p of this.placements) variantCounts[p.variant]++;
    this.treeBatches = this.variants.map((_, index) => (
      this._createBatch(null, variantCounts[index])
    ));

    const groveCounts = this.layouts.map(() => 0);
    if (this.settings.groveSnapshots) {
      for (const g of this.groves) groveCounts[g.protoIndex]++;
    }
    this.groveBatches = this.layouts.map((_, index) => (
      this._createBatch(null, groveCounts[index])
    ));

    this.fullPools = this.settings.impostorOnly
      ? this.variants.map(() => [])
      : this.variants.map((asset) => {
        const pool = [];
        for (let i = 0; i < this.settings.maxFull; i++) {
          const clone = cloneTreeView(asset);
          clone.visible = false;
          this.group.add(clone);
          pool.push(clone);
        }
        return pool;
      });
    this.treeCaptures = this.variants.map(() => null);
    this.groveCaptures = this.layouts.map(() => null);
  }

  _groveObject(prototypeIndex, captureMode = 'albedo') {
    const group = new THREE.Group();
    const box = new THREE.Box3();
    box.makeEmpty();
    for (const member of this.layouts[prototypeIndex].members) {
      const asset = this.variants[member.variant];
      const clone = cloneTreeView(asset, {
        forCapture: true, captureMode, alphaTest: this.settings.captureAlphaTest,
      });
      clone.position.copy(member.position);
      clone.rotation.set(0, member.yaw, 0);
      clone.scale.setScalar(member.scale);
      clone.updateMatrix();
      group.add(clone);
      box.union(asset.box.clone().applyMatrix4(clone.matrix));
    }
    return { group, box };
  }

  async updatePlacements() {
    if (!this.variants.length) return;
    const generation = ++this.generation;
    const treeCaptures = this.treeCaptures;
    const groveCaptures = this.groveCaptures;
    if (!this.settings.groveSnapshots) {
      for (const capture of groveCaptures) disposeCapture(capture);
    }
    this.capturing = false;

    // Placement changes need new instance capacities, not new bakes.
    for (const batch of [...this.treeBatches, ...this.groveBatches]) batch.dispose();
    this.treeBatches = [];
    this.groveBatches = [];
    for (const pool of this.fullPools) for (const clone of pool) clone.removeFromParent();
    this.fullPools = [];
    if (this.rawGroup) {
      this.rawGroup.removeFromParent();
      this.rawGroup = null;
      this.rawClones = [];
    }

    this._createPlacements();
    this._createBatches();
    this.treeCaptures = treeCaptures;
    this.groveCaptures = this.settings.groveSnapshots
      ? groveCaptures
      : this.layouts.map(() => null);
    for (let i = 0; i < this.treeCaptures.length; i++) {
      if (this.treeCaptures[i]) this.treeBatches[i].setCapture(this.treeCaptures[i]);
    }
    for (let i = 0; i < this.groveCaptures.length; i++) {
      if (this.groveCaptures[i]) this.groveBatches[i].setCapture(this.groveCaptures[i]);
    }
    this.stats.capturedAssets = this.treeCaptures.filter(Boolean).length
      + this.groveCaptures.filter(Boolean).length;
    this.ready = false;
    this.fullGeometryFallback = !this.settings.impostorOnly && !this.placementProvider;
    this.update(true);
    await this._captureAll(generation, true);
    if (generation !== this.generation) return;
    this.ready = true;
    this.update(true);
    this.onProgress?.({ done: 1, total: 1, label: 'forest ready' });
  }

  async loadCaptures(records) {
    ++this.generation; // invalidate any active bake
    this.capturing = false;
    for (const capture of [...this.treeCaptures, ...this.groveCaptures]) disposeCapture(capture);
    this.treeCaptures = this.variants.map(() => null);
    this.groveCaptures = this.layouts.map(() => null);
    for (const record of records) {
      const recordMode = record.manifest.lightingMode || 'relit';
      if (recordMode !== this.settings.lightingMode) {
        throw new Error(`Capture lighting mode '${recordMode}' does not match '${this.settings.lightingMode}'.`);
      }
      const capture = captureFromPackage(record, this.renderer, {
        anisotropy: this.settings.impostorAnisotropy ?? null,
      });
      if (record.kind === 'tree' && this.treeBatches[record.index]) {
        this.treeCaptures[record.index] = capture;
        this.treeBatches[record.index].setCapture(capture);
      } else if (record.kind === 'grove' && this.groveBatches[record.index]) {
        this.groveCaptures[record.index] = capture;
        this.groveBatches[record.index].setCapture(capture);
      } else {
        disposeCapture(capture);
      }
    }
    this.stats.capturedAssets = this.treeCaptures.filter(Boolean).length
      + this.groveCaptures.filter(Boolean).length;
    this.ready = true;
    this.fullGeometryFallback = false;
    this.update(true);
  }

  _assetName(job) {
    return `${job.kind}[${job.index}] (${job.label})`;
  }

  _reportCaptureError(error) {
    const diagnostic = asCaptureError(error, this.activeCaptureContext);
    this.fullGeometryFallback = !this.settings.impostorOnly && !this.placementProvider;
    this.benchmarkMode = 'auto';
    if (this.heroAsset && this.variants.length) {
      if (this.settings.impostorOnly) this._updateImpostorBenchmark();
      else this._updateRawBenchmark();
    }
    this.captureStats.lastError = diagnostic.toJSON();
    if (diagnostic.stage === 'budget') {
      this.captureStats.rejectionReason = diagnostic.underlyingError;
    }
    console.error('[foliage capture]', diagnostic.toJSON(), diagnostic.cause || diagnostic);
    this.onError?.(diagnostic);
    return diagnostic;
  }

  _reportFallback(fallback) {
    const report = {
      asset: this.activeCaptureContext.asset,
      view: fallback.view ?? this.activeCaptureContext.view,
      stage: fallback.stage || 'compression',
      underlyingError: fallback.error?.message || String(fallback.error),
      fallback: fallback.fallback || 'RGBA8 uncompressed capture',
    };
    this.captureStats.fallbacks.push(report);
    console.warn('[foliage capture fallback]', report);
    this.onFallback?.(report);
  }

  validateMemoryBudget(assetCount = null, compression = undefined) {
    const usedVariants = this.placementProvider
      ? new Set(this.variants.map((_, index) => index))
      : new Set([0, ...this.placements.map((placement) => placement.variant)]);
    const usedGroves = this.settings.groveSnapshots
      ? new Set(this.groves.map((grove) => grove.protoIndex)) : new Set();
    const assets = assetCount ?? usedVariants.size + usedGroves.size;
    const support = compression === undefined
      ? (this.settings.textureCompression === 'off' ? null : detectCompressionSupport(this.renderer))
      : compression;
    const estimateSettings = { ...this.settings, compressionFormat: support?.id || 'rgba8' };
    const estimatedBytes = estimateCaptureBytes(estimateSettings, assets);
    const fallbackBytes = estimateCaptureBytes({ ...this.settings, compressionFormat: 'rgba8' }, assets);
    const transientBytes = estimateCaptureTransientBytes(
      estimateSettings, this.lights.sun.shadow.mapSize.x
    );
    const peakBytes = fallbackBytes + transientBytes;
    const sceneBytes = this.getSceneMemory().bytes;
    const totalPeakBytes = peakBytes + sceneBytes;
    const { captureLimitMiB, totalLimitMiB } = resolveMemoryBudgets(this.settings);
    let rejectionReason = '';
    if (peakBytes > captureLimitMiB * MiB) {
      rejectionReason = `Capture budget rejected: plan needs ${(peakBytes / MiB).toFixed(1)} MiB `
        + `(${(fallbackBytes / MiB).toFixed(1)} fallback + ${(transientBytes / MiB).toFixed(1)} transient; `
        + `${(estimatedBytes / MiB).toFixed(1)} expected GPU retained) for ${assets} assets, `
        + `above the ${captureLimitMiB} MiB limit. Lower capture resolution, yaw/pitch density, or variants.`;
    } else if (totalPeakBytes > totalLimitMiB * MiB) {
      rejectionReason = `Total budget rejected: capture peak plus scene needs ${(totalPeakBytes / MiB).toFixed(1)} MiB `
        + `(${(sceneBytes / MiB).toFixed(1)} scene + ${(peakBytes / MiB).toFixed(1)} capture), `
        + `above the ${totalLimitMiB} MiB limit. Lower capture quality, shadows, geometry density, or variants.`;
    }
    return {
      accepted: !rejectionReason, rejectionReason, assets,
      estimatedBytes, fallbackBytes, transientBytes, peakBytes, sceneBytes, totalPeakBytes,
      captureLimitMiB, totalLimitMiB,
      capturePeakMiB: peakBytes / MiB, totalPeakMiB: totalPeakBytes / MiB,
    };
  }

  async _captureAll(generation, onlyMissing = false) {
    const startedAt = performance.now();
    this.captureStats.lastError = null;
    this.captureStats.rejectionReason = '';
    this.captureStats.fallbacks = [];
    this.activeCaptureContext = { asset: 'forest', view: null, stage: 'planning' };
    let capture = null;
    try {
    const usedVariants = this.placementProvider
      ? new Set(this.variants.map((_, index) => index))
      : new Set([0, ...this.placements.map((p) => p.variant)]);
    const usedGroves = this.settings.groveSnapshots
      ? new Set(this.groves.map((g) => g.protoIndex))
      : new Set();
    const jobs = [
      ...this.variants.map((asset, index) => ({
        kind: 'tree', index, asset, box: asset.box.clone(), label: `tree view ${index + 1}`,
      })).filter((job) => usedVariants.has(job.index)
        && (!onlyMissing || !this.treeCaptures[job.index])),
      ...this.layouts.map((layout, index) => ({
        kind: 'grove', index, label: `${layout.name} grove`,
      })).filter((job) => usedGroves.has(job.index)
        && (!onlyMissing || !this.groveCaptures[job.index])),
    ];
    if (jobs.length === 0) {
      await disposeTextureCompression();
      this.capturing = false;
      this.ready = true;
      this.fullGeometryFallback = false;
      this.update(true);
      return;
    }
    const assetCount = usedVariants.size + usedGroves.size;
    const compression = this.settings.textureCompression === 'off'
      ? null
      : detectCompressionSupport(this.renderer);
    // Guard against the uncompressed fallback so a failed codec cannot silently
    // push an accepted bake over either hard allocation ceiling.
    const budget = this.validateMemoryBudget(assetCount, compression);
    if (!budget.accepted) {
      this.activeCaptureContext = { asset: 'forest', view: null, stage: 'budget' };
      throw new CaptureError({
        ...this.activeCaptureContext,
        cause: new Error(budget.rejectionReason),
        fallback: 'Capture rejected before allocation; existing full 3D geometry remains active',
      });
    }
    this.captureStats.sceneBytes = budget.sceneBytes;
    this.captureStats.totalPeakBytes = budget.totalPeakBytes;
    this.captureStats.estimatedBytes = budget.estimatedBytes;
    this.captureStats.fallbackBytes = budget.fallbackBytes;
    this.captureStats.peakBytes = budget.peakBytes;
    const { transientBytes } = budget;
    const pitchRings = Math.max(1, Math.round(180 / this.settings.capturePitchStep) - 1);
    const viewsPerAsset = pitchRings * this.settings.captureViews + 2;
    const total = jobs.length * viewsPerAsset;
    this.captureStats.totalViews = total;
    this.captureStats.completedViews = 0;
    let completedViews = 0;
    const baked = this.settings.lightingMode === 'baked';
    const captureOptions = {
      tile: this.settings.captureSize,
      views: this.settings.captureViews,
      pitchStep: this.settings.capturePitchStep,
      distance: this.settings.layout === 'overlap'
        ? this.getOverlapFrame()?.captureDistance
        : undefined,
      selfShadows: this.settings.captureSelfShadows === true,
      alphaTest: baked
        ? (this.variants[0]?.leafMesh.material.alphaTest ?? 0.42)
        : this.settings.captureAlphaTest,
      compression,
      anisotropy: this.settings.impostorAnisotropy ?? 8,
      stageTimeout: this.settings.captureStageTimeoutMs ?? 120000,
    };
    this.activeCaptureContext = { asset: 'forest', view: null, stage: 'renderer' };
    capture = baked
      ? new BakedImpostorCapture(this.renderer, this.windUniforms, {
        ...captureOptions, lights: this.lights,
      })
      : new ImpostorCapture(this.renderer, this.windUniforms, captureOptions);
    this.capturing = true;
    this.captureStats.transientBytes = transientBytes;
    this.onProgress?.({
      done: 0, total, label: 'capturing reusable trees', asset: 'forest', view: null, stage: 'renderer',
    });

    try {
      for (const job of jobs) {
        if (generation !== this.generation) return;
        const asset = this._assetName(job);
        this.activeCaptureContext = { asset, view: null, stage: 'clone' };
        this.onProgress?.({ done: completedViews, total, label: job.label, asset, view: null, stage: 'clone' });
        if (job.kind === 'tree') {
          job.albedoObject = cloneTreeView(job.asset, {
            forCapture: true,
            captureMode: baked ? 'beauty' : 'albedo',
            alphaTest: this.settings.captureAlphaTest,
          });
          job.normalObject = baked ? null : cloneTreeView(job.asset, {
            forCapture: true, captureMode: 'normal', alphaTest: this.settings.captureAlphaTest,
          });
        } else {
          const albedo = this._groveObject(job.index, baked ? 'beauty' : 'albedo');
          job.albedoObject = albedo.group;
          job.box = albedo.box;
          job.normalObject = baked ? null : this._groveObject(job.index, 'normal').group;
        }
        const info = await capture.capture(
          job.albedoObject,
          job.normalObject,
          job.box,
          (view) => {
            completedViews++;
            this.captureStats.completedViews = completedViews;
            this.activeCaptureContext = { asset, view, stage: 'view-complete' };
            this.onProgress?.({
              done: completedViews, total, label: job.label, asset, view, stage: 'view-complete',
            });
          },
          () => generation !== this.generation,
          (details) => {
            const { view, stage } = details;
            this.activeCaptureContext = { asset, view, stage };
            this.onProgress?.({ done: completedViews, total, label: job.label, asset, ...details });
          }
        );
        for (const fallback of capture.drainFallbacks()) this._reportFallback(fallback);
        if (!info || generation !== this.generation) {
          disposeCapture(info);
          return;
        }
        if (job.kind === 'tree') {
          const previous = this.treeCaptures[job.index];
          this.treeCaptures[job.index] = info;
          this.treeBatches[job.index].setCapture(info);
          disposeCapture(previous);
        } else {
          const previous = this.groveCaptures[job.index];
          this.groveCaptures[job.index] = info;
          this.groveBatches[job.index].setCapture(info);
          disposeCapture(previous);
        }
        this.stats.capturedAssets = this.treeCaptures.filter(Boolean).length
          + this.groveCaptures.filter(Boolean).length;
        this.update(true);
      }
    } finally {
      capture.dispose();
      if (generation === this.generation) {
        await disposeTextureCompression();
        this.capturing = false;
        this.captureStats.transientBytes = 0;
        this.captureStats.lastDurationMs = performance.now() - startedAt;
      }
    }
    this.fullGeometryFallback = false;
    this.update(true);
    } catch (error) {
      if (capture) for (const fallback of capture.drainFallbacks()) this._reportFallback(fallback);
      if (generation === this.generation) {
        this.capturing = false;
        this.captureStats.transientBytes = 0;
        this.captureStats.lastDurationMs = performance.now() - startedAt;
      }
      throw this._reportCaptureError(error);
    }
  }

  getSceneMemory() {
    return measureSceneMemory(
      this.scene, this.variants.map((variant) => variant.group)
    );
  }

  getCaptureMemory() {
    return measureCaptureMemory(
      [...this.treeCaptures, ...this.groveCaptures],
      { budgetMiB: resolveMemoryBudgets(this.settings).captureLimitMiB }
    );
  }

  _projectedPixels(worldSize, distance) {
    // domElement.height is already the drawing-buffer height (CSS × DPR).
    const focalPixels = this.camera.projectionMatrix.elements[5] * 0.5
      * this.renderer.domElement.height;
    return projectedPixelSize(worldSize, distance, focalPixels);
  }

  _placementCenter(placement, asset, out = new THREE.Vector3()) {
    return out.copy(assetMetrics(asset).center).multiplyScalar(placement.scale)
      .applyAxisAngle(WORLD_UP, placement.yaw).add(placement.position);
  }

  _projectedPixelsAtCenter(worldSize, center) {
    const viewCenter = this._viewCenter.copy(center).applyMatrix4(this.camera.matrixWorldInverse);
    return this._projectedPixels(worldSize, -viewCenter.z);
  }

  _placementLod(placement) {
    placement.lod = projectedTextureLod(
      placement.pixels,
      this.settings.captureSize,
      this.settings.texelsPerPixel ?? 1
    );
    return placement.lod;
  }

  setViewBlend(mode) {
    if (!['sharp', 'blended'].includes(mode)) return;
    this.settings.viewBlend = mode;
    this.settings.sharpViews = mode === 'sharp';
    for (const batch of [...this.treeBatches, ...this.groveBatches]) {
      batch.setSharpViews?.(this.settings.sharpViews);
    }
    this.update(true);
  }

  setBenchmarkMode(mode) {
    if (!['auto', 'raw', 'impostor'].includes(mode)) return;
    if (mode === 'raw' && this.settings.impostorOnly) return;
    this.benchmarkMode = mode;
    this.update(true);
  }

  _ensureRawClones() {
    if (this.rawGroup) return;
    this.rawGroup = new THREE.Group();
    this.rawGroup.name = 'raw-3d-benchmark';
    this.group.add(this.rawGroup);
    this.rawClones = this.placements.map((placement) => {
      const clone = cloneTreeView(this.variants[placement.variant], { cull: true });
      clone.position.copy(placement.position);
      clone.rotation.set(0, placement.yaw, 0);
      clone.scale.setScalar(placement.scale);
      this.rawGroup.add(clone);
      return clone;
    });
  }

  _hideFullPools() {
    for (const pool of this.fullPools) for (const clone of pool) clone.visible = false;
  }

  _updateRawBenchmark() {
    if (this.settings.impostorOnly) {
      this._updateImpostorBenchmark();
      return;
    }
    this._ensureRawClones();
    this.rawGroup.visible = true;
    this.heroAsset.group.visible = true;
    this._hideFullPools();
    for (const batch of [...this.treeBatches, ...this.groveBatches]) batch.mesh.visible = false;
    this.stats.hero = 'raw';
    this.stats.fullTrees = this.placements.length;
    this.stats.treeCards = 0;
    this.stats.groveCards = 0;
    this.stats.representedTrees = this.placements.length + 1;
    this.stats.fullLeafInstances = this.heroAsset.leafCount + this.placements.reduce(
      (sum, placement) => sum + this.variants[placement.variant].leafCount, 0
    );
    this.stats.impostorLodMin = 0;
    this.stats.impostorLodMax = 0;
    this.stats.impostorLodAverage = 0;
    this.stats.culledTrees = 0;
  }

  _setCardLodStats(treeItems, groveItems) {
    let count = 0;
    let min = Infinity;
    let max = -Infinity;
    let total = 0;
    for (const items of [...treeItems, ...groveItems]) {
      for (const placement of items) {
        const lod = placement.lod || 0;
        count++;
        min = Math.min(min, lod);
        max = Math.max(max, lod);
        total += lod;
      }
    }
    this.stats.impostorLodMin = count ? min : 0;
    this.stats.impostorLodMax = count ? max : 0;
    this.stats.impostorLodAverage = count ? total / count : 0;
  }

  _updateImpostorBenchmark() {
    if (this.rawGroup) this.rawGroup.visible = false;
    this.heroAsset.group.visible = false;
    this._hideFullPools();
    const treeItems = this.variants.map(() => []);
    const groveItems = this.layouts.map(() => []);
    treeItems[0].push(this.heroPlacement);
    const individuals = this.settings.groveSnapshots ? this.standalone : this.placements;
    for (const placement of individuals) treeItems[placement.variant].push(placement);
    if (this.settings.groveSnapshots) {
      for (const grove of this.groves) groveItems[grove.protoIndex].push(grove);
    }
    for (let i = 0; i < this.treeBatches.length; i++) this.treeBatches[i].setItems(treeItems[i]);
    for (let i = 0; i < this.groveBatches.length; i++) this.groveBatches[i].setItems(groveItems[i]);
    this.stats.hero = 'impostor';
    this.stats.fullTrees = 0;
    this.stats.treeCards = treeItems.reduce((sum, items) => sum + items.length, 0);
    this.stats.groveCards = groveItems.reduce((sum, items) => sum + items.length, 0);
    this.stats.representedTrees = this.placements.length + 1;
    this.stats.fullLeafInstances = 0;
    this._setCardLodStats(treeItems, groveItems);
    this.stats.culledTrees = 0;
  }

  update(force = false) {
    if (!this.heroAsset || !this.variants.length) return;
    if (this.fullGeometryFallback && this.benchmarkMode === 'auto') {
      this._updateRawBenchmark();
      return;
    }
    if (this.benchmarkMode === 'raw') {
      if (this.settings.impostorOnly) this.benchmarkMode = 'auto';
      else {
        this._updateRawBenchmark();
        return;
      }
    }
    if (this.benchmarkMode === 'impostor') {
      this._updateImpostorBenchmark();
      return;
    }
    if (this.rawGroup) this.rawGroup.visible = false;
    if (!force
      && this.lastCameraPosition.distanceToSquared(this.camera.position) < 0.0025
      && this.lastCameraQuaternion.angleTo(this.camera.quaternion) < 0.0001
      && this.lastProjectionMatrix.equals(this.camera.projectionMatrix)
      && this.lastLightPosition.distanceToSquared(this.lights.sun.position) < 0.0001
      && this.lastLightTarget.distanceToSquared(this.lights.sun.target.position) < 0.0001) return;
    this.camera.updateMatrixWorld();
    this.lastCameraPosition.copy(this.camera.position);
    this.lastCameraQuaternion.copy(this.camera.quaternion);
    this.lastProjectionMatrix.copy(this.camera.projectionMatrix);
    this.lastLightPosition.copy(this.lights.sun.position);
    this.lastLightTarget.copy(this.lights.sun.target.position);
    this._frustumMatrix.multiplyMatrices(
      this.camera.projectionMatrix, this.camera.matrixWorldInverse
    );
    this._cameraFrustum.setFromProjectionMatrix(this._frustumMatrix);
    const { sun } = this.lights;
    sun.updateMatrixWorld();
    sun.target.updateMatrixWorld();
    sun.shadow.updateMatrices(sun);
    sun.shadow.camera.updateMatrixWorld();
    this._frustumMatrix.multiplyMatrices(
      sun.shadow.camera.projectionMatrix, sun.shadow.camera.matrixWorldInverse
    );
    this._lightFrustum.setFromProjectionMatrix(this._frustumMatrix);
    let culledTrees = 0;

    const treeItems = this.variants.map(() => []);
    const groveItems = this.layouts.map(() => []);
    const fullCandidates = [];
    // Hand off before the base capture is magnified into a blurry billboard.
    // Within the card range, texelsPerPixel controls continuous mip density.
    const fullThreshold = Math.min(280, this.settings.captureSize * 0.55) / this.settings.lodBias;
    const groveThreshold = Math.min(105, this.settings.captureSize * 0.22) / this.settings.lodBias;
    let representedTrees = 1;

    const classifyIndividual = (placement) => {
      const asset = this.variants[placement.variant];
      const center = this._placementCenter(placement, asset, this._workCenter);
      placement.distance = this.camera.position.distanceTo(center);
      placement.pixels = this._projectedPixelsAtCenter(assetWorldSize(asset) * placement.scale, center);
      this._placementLod(placement);
      this._cullSphere.center.copy(center);
      this._cullSphere.radius = assetWorldSize(asset) * placement.scale * 0.75;
      if (!this._cameraFrustum.intersectsSphere(this._cullSphere)
        && !this._lightFrustum.intersectsSphere(this._cullSphere)) {
        culledTrees++;
        placement.wasFull = false;
        representedTrees++;
        return;
      }
      const captureMissing = this.placementProvider && !this.treeCaptures[placement.variant];
      if (captureMissing) {
        placement.wasFull = false;
      } else if (!this.settings.impostorOnly && shouldUseFullGeometry(
        placement.pixels, fullThreshold, placement.wasFull === true
      )) {
        fullCandidates.push(placement);
      } else {
        placement.wasFull = false;
        treeItems[placement.variant].push(placement);
      }
      representedTrees++;
    };

    // The hero also yields its geometry when the camera pulls far enough away.
    const heroCenter = this._placementCenter(this.heroPlacement, this.heroAsset, this._workCenter);
    this.heroPlacement.distance = this.camera.position.distanceTo(heroCenter);
    this.heroPlacement.pixels = this._projectedPixelsAtCenter(assetWorldSize(this.heroAsset), heroCenter);
    this._placementLod(this.heroPlacement);
    const heroFull = !this.settings.impostorOnly && (!this.treeCaptures[0] || shouldUseFullGeometry(
      this.heroPlacement.pixels, fullThreshold, this.heroPlacement.wasFull === true
    ));
    this.heroPlacement.wasFull = heroFull;
    this.heroAsset.group.visible = heroFull;
    this.stats.hero = heroFull ? 'full' : 'impostor';
    if (!heroFull) treeItems[0].push(this.heroPlacement);

    for (const placement of this.standalone) classifyIndividual(placement);

    for (const grove of this.groves) {
      const layout = this.layouts[grove.protoIndex];
      const center = this._workCenter.copy(layout.center).multiplyScalar(grove.scale)
        .applyAxisAngle(WORLD_UP, grove.yaw).add(grove.position);
      grove.distance = this.camera.position.distanceTo(center);
      grove.pixels = this._projectedPixelsAtCenter(layout.worldSize * grove.scale, center);
      this._placementLod(grove);
      this._cullSphere.center.copy(center);
      this._cullSphere.radius = layout.worldSize * grove.scale * 0.75;
      if (!this._cameraFrustum.intersectsSphere(this._cullSphere)
        && !this._lightFrustum.intersectsSphere(this._cullSphere)) {
        culledTrees += grove.members.length;
        representedTrees += grove.members.length;
        continue;
      }
      if (grove.expanded) {
        if (this.settings.groveSnapshots && grove.pixels < groveThreshold * 0.82) grove.expanded = false;
      } else if (!this.settings.groveSnapshots || grove.pixels > groveThreshold * 1.18) {
        grove.expanded = true;
      }

      if (grove.expanded) {
        for (const member of grove.members) classifyIndividual(member);
      } else {
        groveItems[grove.protoIndex].push(grove);
        representedTrees += grove.members.length;
      }
    }

    // Only the largest few background trees keep full geometry. All other
    // candidates fall back to the already-captured individual tree views.
    fullCandidates.sort((a, b) => b.pixels - a.pixels);
    const full = fullCandidates.slice(0, this.settings.maxFull);
    const fullSet = new Set(full);
    for (const placement of fullCandidates) {
      placement.wasFull = fullSet.has(placement);
      if (!fullSet.has(placement)) treeItems[placement.variant].push(placement);
    }
    const poolOffsets = this.variants.map(() => 0);
    for (const pool of this.fullPools) for (const clone of pool) clone.visible = false;
    for (const placement of full) {
      const pool = this.fullPools[placement.variant];
      const clone = pool[poolOffsets[placement.variant]++];
      if (!clone) continue;
      clone.position.copy(placement.position);
      clone.rotation.set(0, placement.yaw, 0);
      clone.scale.setScalar(placement.scale);
      clone.visible = true;
    }

    for (let i = 0; i < this.treeBatches.length; i++) this.treeBatches[i].setItems(treeItems[i]);
    for (let i = 0; i < this.groveBatches.length; i++) this.groveBatches[i].setItems(groveItems[i]);

    this.stats.fullTrees = full.length;
    this.stats.treeCards = treeItems.reduce((sum, items) => sum + items.length, 0);
    this.stats.groveCards = groveItems.reduce((sum, items) => sum + items.length, 0);
    this.stats.representedTrees = representedTrees;
    this.stats.fullLeafInstances = (heroFull ? this.heroAsset.leafCount : 0)
      + full.reduce((sum, placement) => sum + this.variants[placement.variant].leafCount, 0);
    this.stats.culledTrees = culledTrees;
    this._setCardLodStats(treeItems, groveItems);
  }

  updateLightDirection() {
    const resolution = {
      viewportHeight: this.renderer.domElement.height,
      texelsPerPixel: this.settings.texelsPerPixel ?? 1,
    };
    for (const batch of [...this.treeBatches, ...this.groveBatches]) {
      batch.setResolution?.(resolution);
      batch.setLighting(this.lights);
    }
  }

  setImpostorShadows(enabled) {
    this.settings.impostorShadows = enabled;
    this.settings.impostorReceiveShadows = enabled;
    for (const batch of [...this.treeBatches, ...this.groveBatches]) {
      batch.setShadowsEnabled(enabled);
    }
  }

  _clear() {
    this.capturing = false;
    this.fullGeometryFallback = false;
    this.captureStats.transientBytes = 0;
    if (this.rawGroup) {
      this.rawGroup.removeFromParent();
      this.rawGroup = null;
      this.rawClones = [];
    }
    for (const batch of [...this.treeBatches, ...this.groveBatches]) batch.dispose();
    this.treeBatches = [];
    this.groveBatches = [];
    for (const pool of this.fullPools) for (const clone of pool) clone.removeFromParent();
    this.fullPools = [];
    for (const capture of [...this.treeCaptures, ...this.groveCaptures]) disposeCapture(capture);
    this.treeCaptures = [];
    this.groveCaptures = [];
    for (const asset of this.ownedVariants) asset.dispose();
    this.ownedVariants = [];
    this.variants = [];
    this.placements = [];
    this.standalone = [];
    this.groves = [];
    this.layouts = [];
    this.stats.capturedAssets = 0;
  }

  reset() {
    this.generation++;
    this._clear();
    this.heroAsset = null;
    this.ready = false;
  }

  dispose() {
    this.reset();
    this.group.removeFromParent();
  }
}
