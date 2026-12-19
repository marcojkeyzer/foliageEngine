import * as THREE from 'three';
import { cloneTreeView, createTreeView } from './treeView.js';
import { ImpostorBatch, ImpostorCapture } from './impostors.js';
import { mulberry32 } from './textures.js';
import { packageCapture, captureFromPackage } from './captureStore.js';

const TAU = Math.PI * 2;
const GROVE_LAYOUTS = [
  { name: 'sparse', count: 3, radius: 7.0 },
  { name: 'balanced', count: 7, radius: 8.5 },
  { name: 'dense', count: 14, radius: 9.5 },
];

function assetWorldSize(asset) {
  const size = asset.box.getSize(new THREE.Vector3());
  return Math.max(size.x, size.y, size.z) * 1.16;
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
    scene, renderer, camera, textures, windUniforms, lights, settings, onProgress,
  }) {
    this.scene = scene;
    this.renderer = renderer;
    this.camera = camera;
    this.textures = textures;
    this.windUniforms = windUniforms;
    this.lights = lights;
    this.settings = settings;
    this.onProgress = onProgress;
    this.group = new THREE.Group();
    this.group.name = 'instanced-forest';
    scene.add(this.group);

    this.generation = 0;
    this.capturing = false;
    this.ready = false;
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
    this.benchmarkMode = 'auto';
    this.rawGroup = null;
    this.rawClones = [];
    this.captureStats = { lastDurationMs: 0, totalViews: 0, completedViews: 0 };
    this.stats = {
      hero: 'full', fullTrees: 0, treeCards: 0, groveCards: 0,
      representedTrees: 0, capturedAssets: 0,
    };
  }

  async rebuild(params, heroAsset, { capture = true } = {}) {
    const generation = ++this.generation;
    this._clear();
    this.ready = false;
    this.heroAsset = heroAsset;
    if (!this.settings.enabled) {
      this.ready = true;
      return;
    }

    this.params = { ...params };
    this.variants = [heroAsset];
    this.ownedVariants = [];
    // Variant zero is the actual hero asset: no duplicate hero generation.
    for (let i = 1; i < this.settings.variants; i++) {
      const variant = createTreeView(
        {
          ...params,
          seed: params.seed + i * 101,
          bakedYaw: (i / this.settings.variants) * TAU,
        },
        this.textures,
        this.windUniforms
      );
      this.variants.push(variant);
      this.ownedVariants.push(variant);
    }

    this._createLayouts();
    this._createPlacements();
    this._createBatches();
    this.update(true);
    if (capture) await this._captureAll(generation);
    if (generation !== this.generation) return;
    this.ready = capture;
    this.update(true);
    if (capture) this.onProgress?.({ done: 1, total: 1, label: 'forest ready' });
  }

  _createLayouts() {
    const rand = mulberry32(this.params.seed * 31 + 917);
    this.layouts = GROVE_LAYOUTS.map((definition, prototypeIndex) => {
      const members = [];
      for (let i = 0; i < definition.count; i++) {
        // Golden-angle spacing gives even coverage; dense prototypes add trees,
        // never remove leaves from the trees themselves.
        const radius = definition.radius * Math.sqrt((i + 0.35) / definition.count);
        const angle = i * 2.399963229728653 + prototypeIndex * 0.71 + (rand() - 0.5) * 0.28;
        members.push({
          position: new THREE.Vector3(
            Math.cos(angle) * radius + (rand() - 0.5) * 1.2,
            0,
            Math.sin(angle) * radius + (rand() - 0.5) * 1.2
          ),
          // Relightable world normals support arbitrary runtime orientation.
          yaw: rand() * TAU,
          scale: 0.80 + rand() * 0.34,
          variant: Math.floor(rand() * this.variants.length),
        });
      }
      return { ...definition, members };
    });
  }

  _createPlacements() {
    const rand = mulberry32(this.params.seed * 47 + 123);
    this.standalone = [];
    this.groves = [];
    this.placements = [];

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
      const placement = {
        position,
        yaw: rand() * TAU,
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
    const addGrove = (position, scaleFactor = 1) => {
      let pick = rand() * weightSum;
      let prototypeIndex = 0;
      while (prototypeIndex < 2 && pick > weights[prototypeIndex]) {
        pick -= weights[prototypeIndex];
        prototypeIndex++;
      }
      const grove = {
        position,
        yaw: rand() * TAU,
        scale: (0.82 + rand() * 0.34) * scaleFactor,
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

    // Additional far groves reuse the same captures and draw calls. Larger
    // scales preserve angular coverage instead of adding new tree assets.
    const extraGroves = Math.max(0, Math.round(this.settings.groves * (this.settings.horizonDensity - 1)));
    for (let i = 0; i < extraGroves; i++) {
      const position = placeInAnnulus(150, this.settings.horizonRadius, this.groves, 8);
      addGrove(position, 1.4 + rand() * 1.4);
    }

    this.heroPlacement = {
      position: new THREE.Vector3(), yaw: 0, scale: 1, variant: 0,
      grove: null, distance: 0, pixels: 0, hero: true,
    };
  }

  _createBatches() {
    const variantCounts = this.variants.map(() => 1); // include the hero card
    for (const p of this.placements) variantCounts[p.variant]++;
    this.treeBatches = this.variants.map((_, index) => {
      const batch = new ImpostorBatch(null, variantCounts[index], this.windUniforms);
      batch.setShadowsEnabled(this.settings.impostorShadows);
      this.group.add(batch.mesh);
      return batch;
    });

    const groveCounts = this.layouts.map(() => 0);
    for (const g of this.groves) groveCounts[g.protoIndex]++;
    this.groveBatches = this.layouts.map((_, index) => {
      const batch = new ImpostorBatch(null, groveCounts[index], this.windUniforms);
      batch.setShadowsEnabled(this.settings.impostorShadows);
      this.group.add(batch.mesh);
      return batch;
    });

    this.fullPools = this.variants.map((asset) => {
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
    this.groveCaptures = groveCaptures;
    for (let i = 0; i < this.treeCaptures.length; i++) {
      if (this.treeCaptures[i]) this.treeBatches[i].setCapture(this.treeCaptures[i]);
    }
    for (let i = 0; i < this.groveCaptures.length; i++) {
      if (this.groveCaptures[i]) this.groveBatches[i].setCapture(this.groveCaptures[i]);
    }
    this.stats.capturedAssets = this.treeCaptures.filter(Boolean).length
      + this.groveCaptures.filter(Boolean).length;
    this.ready = false;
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
      const capture = captureFromPackage(record, this.renderer);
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
    this.update(true);
  }

  async _captureAll(generation, onlyMissing = false) {
    const usedVariants = new Set([0, ...this.placements.map((p) => p.variant)]);
    const usedGroves = new Set(this.groves.map((g) => g.protoIndex));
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
      this.capturing = false;
      this.ready = true;
      this.update(true);
      return;
    }
    const pitchRings = Math.max(1, Math.round(180 / this.settings.capturePitchStep) - 1);
    const viewsPerAsset = pitchRings * this.settings.captureViews + 2;
    const total = jobs.length * viewsPerAsset;
    const startedAt = performance.now();
    this.captureStats.totalViews = total;
    this.captureStats.completedViews = 0;
    let completedViews = 0;
    const capture = new ImpostorCapture(this.renderer, this.windUniforms, {
      tile: this.settings.captureSize,
      views: this.settings.captureViews,
      pitchStep: this.settings.capturePitchStep,
      alphaTest: this.settings.captureAlphaTest,
    });
    this.capturing = true;
    this.onProgress?.({ done: 0, total, label: 'capturing reusable trees' });

    try {
      for (const job of jobs) {
        if (generation !== this.generation) return;
        if (job.kind === 'tree') {
          job.albedoObject = cloneTreeView(job.asset, {
            forCapture: true, captureMode: 'albedo', alphaTest: this.settings.captureAlphaTest,
          });
          job.normalObject = cloneTreeView(job.asset, {
            forCapture: true, captureMode: 'normal', alphaTest: this.settings.captureAlphaTest,
          });
        } else {
          const albedo = this._groveObject(job.index, 'albedo');
          job.albedoObject = albedo.group;
          job.box = albedo.box;
          job.normalObject = this._groveObject(job.index, 'normal').group;
        }
        const info = await capture.capture(
          job.albedoObject,
          job.normalObject,
          job.box,
          () => {
            completedViews++;
            this.captureStats.completedViews = completedViews;
            this.onProgress?.({ done: completedViews, total, label: job.label });
          },
          () => generation !== this.generation
        );
        if (!info || generation !== this.generation) {
          disposeCapture(info);
          return;
        }
        packageCapture(info, { kind: job.kind, index: job.index }).catch((error) => {
          info.packageError = error;
        });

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
        this.capturing = false;
        this.captureStats.lastDurationMs = performance.now() - startedAt;
      }
    }
  }

  getCaptureMemory() {
    let bytes = 0, views = 0, assets = 0;
    for (const capture of [...this.treeCaptures, ...this.groveCaptures]) {
      if (!capture) continue;
      assets++;
      const image = capture.texture.image;
      const layers = image.depth;
      // Albedo/mask and world-normal/coverage arrays, each with mipmaps.
      for (const texture of [capture.albedoTexture || capture.texture, capture.normalTexture]) {
        if (!texture) continue;
        const target = texture.image;
        bytes += target.width * target.height * 4 * target.depth * (4 / 3);
      }
      views += layers;
    }
    return { mb: bytes / (1024 * 1024), bytes, views, assets };
  }

  _projectedPixels(worldSize, distance) {
    const focalPixels = this.camera.projectionMatrix.elements[5] * 0.5
      * this.renderer.domElement.height * this.renderer.getPixelRatio();
    return worldSize * focalPixels / Math.max(0.1, distance);
  }

  setBenchmarkMode(mode) {
    if (!['auto', 'raw', 'impostor'].includes(mode)) return;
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
  }

  update(force = false) {
    if (!this.heroAsset || !this.variants.length) return;
    if (this.benchmarkMode === 'raw') {
      this._updateRawBenchmark();
      return;
    }
    if (this.benchmarkMode === 'impostor') {
      this._updateImpostorBenchmark();
      return;
    }
    if (this.rawGroup) this.rawGroup.visible = false;
    if (!force && this.lastCameraPosition.distanceToSquared(this.camera.position) < 0.0025) return;
    this.lastCameraPosition.copy(this.camera.position);

    const treeItems = this.variants.map(() => []);
    const groveItems = this.layouts.map(() => []);
    const fullCandidates = [];
    // Keep roughly 1.8 capture texels per screen pixel at each transition.
    // Lower-resolution captures therefore hand off to full geometry earlier
    // instead of being magnified into a blurry billboard.
    const fullThreshold = Math.min(280, this.settings.captureSize * 0.55) / this.settings.lodBias;
    const groveThreshold = Math.min(105, this.settings.captureSize * 0.22) / this.settings.lodBias;
    let representedTrees = 1;

    const classifyIndividual = (placement) => {
      const center = placement.position.clone();
      center.y += this.variants[placement.variant].box.getCenter(new THREE.Vector3()).y * placement.scale;
      placement.distance = this.camera.position.distanceTo(center);
      placement.pixels = this._projectedPixels(assetWorldSize(this.variants[placement.variant]) * placement.scale, placement.distance);
      if (placement.pixels > fullThreshold) fullCandidates.push(placement);
      else treeItems[placement.variant].push(placement);
      representedTrees++;
    };

    // The hero also yields its geometry when the camera pulls far enough away.
    const heroCenter = this.heroAsset.box.getCenter(new THREE.Vector3());
    this.heroPlacement.distance = this.camera.position.distanceTo(heroCenter);
    this.heroPlacement.pixels = this._projectedPixels(assetWorldSize(this.heroAsset), this.heroPlacement.distance);
    const heroFull = this.heroPlacement.pixels > fullThreshold;
    this.heroAsset.group.visible = heroFull;
    this.stats.hero = heroFull ? 'full' : 'impostor';
    if (!heroFull) treeItems[0].push(this.heroPlacement);

    for (const placement of this.standalone) classifyIndividual(placement);

    for (const grove of this.groves) {
      const first = grove.members[0];
      const center = grove.position.clone();
      center.y += assetWorldSize(this.variants[first.variant]) * 0.45 * grove.scale;
      grove.distance = this.camera.position.distanceTo(center);
      grove.pixels = this._projectedPixels(assetWorldSize(this.variants[first.variant]) * grove.scale, grove.distance);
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
  }

  updateLightDirection() {
    for (const batch of this.treeBatches) batch.setLighting(this.lights);
    for (const batch of this.groveBatches) batch.setLighting(this.lights);
  }

  setImpostorShadows(enabled) {
    this.settings.impostorShadows = enabled;
    for (const batch of [...this.treeBatches, ...this.groveBatches]) {
      batch.setShadowsEnabled(enabled);
    }
  }

  _clear() {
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
