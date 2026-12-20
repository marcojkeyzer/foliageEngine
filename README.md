# Foliage

A realtime procedural tree, biome, and grove renderer built with Three.js. Bark,
leaves, terrain, heightmaps, material textures, sky, tree variants, and impostor
textures are generated at runtime; there are **no image assets** in the project.
The original flat grove remains the default for benchmark compatibility; open
**`/?world=procedural`** for streamed biomes and the drop-in player character.

The default renderer uses fixed-light PBR beauty bakes with hardware texture
compression. An older relightable G-buffer path remains available for A/B tests.

![three.js](https://img.shields.io/badge/three.js-r170-blue) ![vite](https://img.shields.io/badge/vite-6-purple)

## Run

```bash
npm install
npm run dev
```

Open the URL Vite prints (usually http://localhost:5173). The procedural gameplay
mode is at **http://localhost:5173/?world=procedural** (third-person player by
default). Use `?world=procedural&player=0` for orbit/free-look inspection, or
`?world=legacy` to select the original flat world explicitly.

```bash
npm run build    # production bundle in dist/
npm run preview  # serve the production bundle
npm test         # deterministic module, memory, LOD, and coverage tests
```

Requires WebGL2. A hardware GPU is recommended for full-density trees and higher
capture presets. SwiftShader is useful for correctness tests but is substantially
slower, especially during PBR capture.

### Stable playtest instance

```bash
npm run stable
```

This creates `dist-stable/` and serves it at **http://localhost:4174** as a static
production build with no hot reload. It is independent of `npm run dev`. Set
`STABLE_PORT` to use a different port. Restart an older stable process to pick up
new builds.

## Controls

- **Drag** to orbit, **scroll** to zoom, **right-drag** to pan.
- **WASD** to fly along the view direction.
- **Space** to move world-up, **Ctrl** to move world-down.
- **Shift** for a 4× speed boost.
- Top-down and bottom-up camera angles are enabled.
- **C** toggles fixed-position **free-look** and **orbit centre**.
- **⌖ centre on tree** recentres the orbit target.

### Player character

- **P** toggles the drop-in character controller; procedural worlds enable it by default.
- **Click/drag** for mouse look (pointer lock is requested when available).
- **WASD** moves relative to the character, **Shift** sprints, and **Space** jumps.
- **V** switches first-person and third-person cameras; the GUI exposes the same mode,
  movement speed, terrain-following, and perspective controls.
- The controller accepts any `getHeight(x, z)` surface provider and can be used without
  the procedural terrain module.

The panel also exposes lighting mode, texture compression, capture presets,
grove LOD, shadow size, fog, angle-transition mode, projected texel density,
memory limits with current/peak/planned usage, capture diagnostics, benchmarks,
and ZIP export/import.

## Quality and memory presets

The legacy world defaults to **Minimum**, favoring low memory and fast bakes. Close
views use full geometry. Procedural worlds default to 128² / 12 yaw / 30° pitch,
coverage-safe angle blending, and `impostorOnly` gameplay (disable with
`?impostorOnly=0`). Cards continuously select mip resolution from each tree's
view-space projected pixel size, with hysteresis only at the deliberate legacy
full-geometry handoff; there are no discrete resolution-tier crossfades.

| Preset | Capture | Spherical layers/asset | Shadow map | RGBA8 GPU, 5 assets | Compressed GPU, 5 assets | Compressed CPU + GPU, 5 assets |
|---|---|---:|---:|---:|---:|---:|
| **Minimum (default)** | 64², 8 yaw, 45° pitch | 26 | 1024 | 2.71 MiB | 0.68 MiB | 1.36 MiB |
| Low | 128², 12 yaw, 30° pitch | 62 | 2048 | 25.83 MiB | 6.47 MiB | 12.93 MiB |
| High | 256², 24 yaw, 15° pitch | 266 | 4096 | 443.33 MiB | 110.87 MiB | 221.73 MiB |

These are capture-only estimates with full mip chains. Compressed captures retain
an equal-sized CPU copy of the compressed mip payloads for direct export, which
is why CPU + GPU is twice the compressed GPU figure. Geometry, procedural
textures, instance buffers, and shadow maps are additional. See
`benchmarks/distance-comparison.json` for current scene + capture measurements.

## URL parameters

```text
?world=procedural   streamed heightfield terrain, five biomes, biome trees, player
?world=legacy       original flat grove/orbit benchmark world (the root default)
?player=1           enable the character; procedural worlds default to enabled
?playerMode=third   third-person start; use first for first-person
?playerSpeed=5.2    character movement speed in metres/second
?seed=7             shared world/tree seed
?depth=5            branch recursion depth (relative species scaling in procedural mode)
?leaves=28          leaves per tip cluster
?forest=0           hero only; disables the forest and capture system
?variants=2         reusable variants in legacy mode; procedural default is 10
?trees=14           individual near/mid-distance trees
?groves=18          grove instances
?horizon=1          far-grove count multiplier
?horizonRadius=450  outer horizon radius (procedural default 480)
?spawnDensity=0.42  biome-modulated candidate probability
?spawnSpacing=9     global deterministic spawn-grid spacing in metres
?spawnClearing=15   tree-free radius around the hero/origin
?terrainChunks=4    streamed terrain radius in chunks (120 m chunks by default)
?terrainChunkSize=120  terrain chunk width/depth in metres
?terrainSegments=12 terrain grid subdivisions per chunk edge
?terrainAmplitude=32  procedural height amplitude in metres
?terrainScale=240   continental height-noise scale in metres
?impostorOnly=0     allow full-geometry handoff in procedural gameplay
?groveLOD=0         compose groves from tree cards and release grove captures
?layout=overlap     deterministic two-tree edge/stacking comparison
?viewBlend=sharp    nearest-view cards (default); use blended for coverage-safe color blending
?texelsPerPixel=1   desired capture texels per projected screen pixel (0.5–2)
?msaa=0             disable MSAA and use opaque scale-aware hashed coverage
?lighting=relit     use the legacy relightable path instead of baked PBR
?compression=off    disable ASTC/BC7/ETC2/BC3 and use RGBA8
?capture=64         capture resolution (legacy 64; procedural 128)
?views=8            yaw views per ring (legacy 8; procedural 12)
?pitch=45           pitch spacing in degrees (legacy 45; procedural 30)
?captureAlpha=0.02  relightable capture/runtime cutout
?captureTimeout=120000  asynchronous capture-stage timeout in ms
?shadowSize=1024    shadow map width/height (default 1024)
?fogNear=60         fog near distance
?fogFar=600         fog far distance
?fogAmount=1        0 disables fog; lower nonzero values weaken it
?memoryBudget=1536  capture allocation ceiling in MiB; values above 2048 are allowed
?memoryTotalBudget=2048  total scene + capture ceiling in MiB; higher values are allowed
?memoryUiMax=16384  configurable GUI slider maximum in MiB (not a core allocation cap)
?stats=0            hide the FPS/memory overlay
```

Example low-preset URL:

```text
http://localhost:5173/?capture=128&views=12&pitch=30&shadowSize=2048
```

## Files

| File | Purpose |
|------|---------|
| `src/terrain/` | Independent heightmaps, five biome palettes, grass/soil/stone composition, procedural textures, and chunk streaming. |
| `src/tree/` | Ten biome variations, broadleaf/conifer generation parameters, deterministic spawn rules, and chunk streaming. |
| `src/player/` | Drop-in character mesh and independent first/third-person controller. |
| `src/textures.js` | Seeded RNG, tileable noise, and procedural bark, leaf, and legacy ground textures. |
| `src/tree.js` | Recursive tapered branches, conifer whorls, palettes, and full-density leaf placement. |
| `src/treeView.js` | Shared tree assets, full-geometry clones, G-buffer materials, and unwinded PBR beauty materials. |
| `src/bakedImpostors.js` | Fixed-light PBR capture and color/coverage card rendering. |
| `src/impostors.js` | Legacy albedo/normal capture, projected relighting, and coverage shadows. |
| `src/forest.js` | Tree-side placement provider adapter, grove composition, instancing, LOD, and capture scheduling. |
| `src/impostorAlpha.js` | Coverage-preserving edge-color extension before filtering/compression. |
| `src/lod.js` | Independent projected pixel size, continuous capture mip LOD, and handoff hysteresis. |
| `src/performance.js` | Independent wall-clock FPS/frame-time/draw-call profiling. |
| `src/captureDiagnostics.js` | Structured asset/view/stage errors and asynchronous stage timeouts. |
| `src/textureCompression.js` | Capability detection, KTX2/UASTC encoding, hardware transcoding, and compressed array assembly. |
| `src/codec.worker.js` | Single-codec, sequential Basis encoder worker. |
| `src/captureStore.js` | Versioned ZIP manifests, lazy RGBA readback, and direct compressed-mip packages. |
| `src/memory.js` | Exact mip/block estimates and scene/capture/CPU/GPU accounting. |
| `src/main.js` | Renderer, shared lighting, fog, UI, import/export, and composition root; injects terrain into spawning/player and placements into `Forest`. |
| `src/utils/hash.js` | Generic deterministic hash shared without coupling terrain and tree modules. |
| `public/basis/` | Self-hosted Three.js Basis transcoder and license. |

### Module interfaces and dependency direction

- **Terrain:** `getHeight(x, z)`, `getBiome(x, z)`, and `sampleSurface(x, z)` expose
  height, normal, biome, material weights, and color. `update(position)` streams chunks.
  It imports no tree or impostor code.
- **Trees:** `TreeSpawnStream.update(position)` / `getPlacements()` consume only that
  surface interface. `createVariantParams(base, slot)` supplies stable variation assets.
  `Forest` accepts these through `placementProvider` and `variationFactory`; terrain does
  not own placement or capture logic.
- **Impostors:** capture classes accept generic Three.js objects and bounds. `lod.js`,
  `memory.js`, `performance.js`, `impostors.js`, and `bakedImpostors.js` import neither
  terrain nor tree-generation modules. `forest.js` is the tree-side adapter/composition
  layer, not a dependency of the capture/render primitives.
- **Player:** `PlayerController` receives the camera, DOM element, and an injected height
  provider. It has no terrain, tree, or impostor imports.

## Baked PBR impostor pipeline

1. **Full-density sources.** Hero and optional background full-LOD pools share geometries,
   materials, leaf matrices, colors, and textures. LOD switches never reduce leaf instance
   counts. Procedural `impostorOnly` mode can retire full models during normal gameplay.
   MSAA coverage (or scale-aware alpha hashing without MSAA) replaces the old fixed cutoff
   that eroded minified leaves with distance.
2. **Real material capture.** Each view is rendered once with clones of the actual
   `MeshStandardMaterial` response, including bark normal/roughness maps, leaf
   emissive response, scene lights, self-shadows, ACES exposure, and output color
   space. Leaf textures retain mipmaps during capture so tiny leaves keep their
   filtered coverage. Wind is disabled for deterministic captures and A/B comparisons.
3. **One color/coverage array + clean edges.** Tone-mapped color and coverage replace the
   legacy albedo plus world-normal arrays, halving uncompressed capture storage. Before
   mipmapping/compression, covered RGB is extended into transparent texels without changing
   any alpha value. This prevents black/undefined background color from producing halos on
   isolated trees while retaining the same depth-writing behavior for overlapping trees.
4. **Fixed sun and canonical yaw.** Baked lighting also bakes orientation relative
   to the sun. Baked instances and grove members therefore use canonical yaw, and
   sun/shadow changes trigger a rebake. Arbitrary runtime yaw or live sun movement
   would require more bakes and multiply memory.
5. **No ghosting crossfade.** Sharp nearest-view selection is the default.
   Optional blended mode weights color only by existing coverage and retains
   the maximum silhouette coverage; it never averages two silhouettes into
   half opacity. Cards are always opaque and depth-writing. MSAA resolves edge
   coverage; non-MSAA uses scale-aware hashed coverage instead of transparent
   sorting or premultiplied crossfades.
6. **Grove reuse.** Sparse, balanced, and dense prototypes reuse the same baker.
   Unused prototypes are not captured. Disabling grove LOD composes members from
   tree cards and releases grove captures.
7. **Hardware compression.** One worker encodes each view as KTX2/UASTC with
   mipmaps. Three transcodes it to ASTC 4×4, BC7, ETC2 RGBA, or BC3, detected in
   that priority order. Layers are assembled into a `CompressedArrayTexture`.
   Failure falls back to RGBA8 and reports the asset/view/stage/cause in the UI.
8. **Projected-size resolution.** The vertex shader computes view-space projected
   pixels and a continuous texture LOD from capture tile size and the adjustable
   texels-per-pixel target. Distant instances therefore sample smaller captured
   mips without a resolution-tier swap. CPU statistics use the same calculation.
9. **Dense-world performance.** Instance matrices are uploaded only when item identity
   changes. Asset metrics are cached, terrain reuses its height grid for normals, and
   placements outside both camera and sun-shadow frusta are not submitted. The shadow
   frustum is included so culling does not remove visible off-screen shadow casters.

The result is visually close at intended LOD distances in the included tests; it
is **not claimed to be pixel-identical** at every close camera angle.

## Legacy relightable path

`?lighting=relit` retains the previous albedo/mask + world-normal/coverage path.
It supports arbitrary instance yaw and sun uniform updates without rebaking, but
uses two arrays and approximate Lambert/wrap/backlight/specular equations rather
than the full PBR response. It remains useful for comparison, not as the default.

## Memory accounting and budgets

The overlay separates:

- capture GPU base levels and mip chains;
- retained CPU pixels or compressed mip payloads;
- shared geometry and instance buffers, counting retained CPU and GPU copies;
- procedural texture CPU sources and GPU mip chains;
- shadow color/depth allocations;
- conservative transient capture and compression-worker allocations.

The default ceilings are **1536 MiB for capture allocation** and **2048 MiB for
scene + capture total**. Neither core resolver imposes a 2 GB maximum: positive values
such as 8192 or 16384 MiB are accepted. The **Memory limits / diagnostics** folder exposes
both limits (also retained as URL parameters), current usage, observed peak, planned peak,
and rejection reasons. `memoryUiMax` configures the GUI slider range independently of the
uncapped core validator. Limit edits validate immediately; **Apply limits +
rebake** enforces them on a new capture, while an already allocated scene is
never silently destroyed merely because a slider moved. The bake guard includes
the current scene estimate and reserves space for an uncompressed fallback, so
a failed codec cannot silently exceed the accepted allocation. A single compression worker has a conservative
256 MiB reserve while active; encoder and transcoder workers are disposed when
the bake finishes or is canceled.

These are estimates, not a driver-wide memory counter. Browser, WASM, driver, and
outer export-ZIP overhead cannot be measured completely, so headroom is
intentional. Excessive presets are rejected before capture arrays are allocated.

## Capture diagnostics and retry

Capture progress identifies the asset, zero-based view, and active stage. Errors
retain the underlying cause and appear in both the console and a persistent UI
panel; they no longer leave an indefinite progress indicator. Asynchronous
frame yields, encoder requests, and KTX2 transcoding have finite per-operation
timeouts (`captureTimeout`, default 120000 ms), not a timeout on the whole asset.
Compression reports per-layer progress. The panel offers **Retry capture**, reports
compression-to-RGBA8 fallbacks, and restores full 3D geometry after failure,
even when the camera is beyond the normal impostor handoff.
Budget rejection occurs before capture allocation and includes the planned
bytes, configured limit, and specific quality settings to reduce.

## ZIP export/import

- **RGBA8 captures:** CPU pixels are released immediately after GPU upload.
  Export reads base levels back through WebGL2 framebuffer attachments, one
  capture at a time.
- **Compressed captures:** only compressed mip payloads remain on CPU. Export
  writes those payloads directly with format/dimension metadata—no lossy decode
  or re-encode.
- New captures do not retain completed ZIPs. Import → export round trips are
  byte-exact in the validation suite.
- Compressed packages require a compatible GPU format. On an unsupported device,
  re-export with `?compression=off`; the importer reports the requirement rather
  than uploading an unsupported texture.
- Older RGBA8 package manifests remain readable.

## Horizon and fog

Legacy horizon density adds groves at their original world-space scale. Procedural mode
instead streams deterministic terrain and global-grid tree candidates around the player;
chunk reloads produce identical placements, biome rules select variation slots, and only
active chunks retain geometry/instance data. Trees are generated to the configurable
horizon rather than manually placed. Fog near/far/amount are independent of horizon radius;
amount `0` disables fog.

In the final minimum-preset grove test, baked groves and composed tree cards
had **5.75/255 RMSE**. Baked groves measured 11.04 FPS; two composed runs measured
4.91/8.87 FPS in SwiftShader, while composed mode used less capture memory. Baked groves therefore
remain the default; composed mode is the lower-memory alternative.

## Validation

With a production server running on port 4184:

```bash
npm run build
npm run preview -- --port 4184

npm test
npm run validate:baked
npm run validate:budget
npm run compare:groves
npm run compare:shadows
npm run compare:overlap
npm run compare:distances
npm run compare:transitions
npm run validate:diagnostics
npm run validate:procedural
```

The browser scripts use `CHROME_PATH` if Chrome is not at the documented default
Windows location. `FOLIAGE_URL` overrides the test URL. Metrics are written to
`benchmarks/`, final review images to `benchmarks/screenshots/`; older scripts
also write intermediate images to `dist-stable/`.

Recorded checks include:

- Thirty-four deterministic terrain/biome, spawn-stream, variation, player, impostor
  batch/edge-coverage, LOD, leaf-density, diagnostics, WebGL-error, and memory tests.
- `benchmarks/procedural-validation.json`: all ten variations load without browser/shader
  errors, all five biomes occur, third→first-person movement works, an 8192 MiB budget is
  accepted, and the ABBA same-view profile measured **5.41 → 5.64 FPS** (**1.04×**),
  **185.8 → 177.7 ms** (**4.3%** lower frame time), and **42 → 26 draw calls** with
  152/181 represented trees culled in SwiftShader.
- Byte-exact RGBA readback and RGBA/ASTC export → import → export round trips,
  plus successful baked and relightable captures after worker disposal.
- Rejection of both capture-budget and total-budget overflows, visible full-model
  fallback at distance, an actual codec-timeout → usable RGBA8 fallback, and
  successful Retry recovery.
- Near/middle/far overlap and angle-boundary contact sheets with visual
  acceptance recorded in `benchmarks/visual-acceptance.json`. Auto LOD uses raw
  geometry near (0 RMSE), cards at 63.40 pixels (3.80–4.86 RMSE), and smaller
  mips at 42.27 pixels (2.46–3.19 RMSE). Every raw clone retains every leaf.
- Middle Auto LOD: **15.85 versus 3.91 FPS** raw (4.06×); far: **15.66 versus
  4.46 FPS** (3.51×) on SwiftShader. Current/observed-peak/planned-peak total
  memory was **24.36/31.63/36.79 MiB** against the 2048 MiB limit.
- Temporal camera paths found one deliberate handoff without oscillation.
  Continuous-mip maximum consecutive Auto/raw RMSE was **6.94/8.58** with a
  **0.16/255** Auto luminance jump; sharp and blended angle maxima were
  **6.29/7.34** and **6.77/7.34**. The handoff itself measured 13.38 RMSE with
  a 0.68/255 mean-luminance jump and was visually accepted, not called identical.
- Distant 64² ASTC versus RGBA8: **2.143 versus 2.133 RMSE**, with 0.073 versus
  0.292 MiB GPU per asset. Compressed legacy relightable: **2.835 RMSE**.
- Shadow comparison: 2048 versus 4096 **2.05 RMSE**, 1024 versus 4096 **3.76**;
  estimated shadow allocations are 32, 128, and 8 MiB respectively.
- Two-tree close overlap: Auto LOD matched raw 3D with **0 RMSE**. Forced flat
  cards measured 41.09 full-frame / 54.66 overlap-region RMSE and remain outside
  the accepted close-up use case.

FPS and capture-time results in `benchmarks/` were measured with Chrome/ANGLE
SwiftShader, not a hardware GPU. Use them for relative comparisons, not as
hardware performance promises.

## Current limits

- Beauty bakes use orthographic views. Perspective parallax, view-dependent specular
  details, silhouettes, and close overlapping stacking can differ. Legacy Auto LOD hands
  these cases to full geometry. Procedural `impostorOnly` can disable that handoff, but
  close flat cards are still not pixel-identical; raise capture resolution/angular density
  or use `?impostorOnly=0` for close inspection.
- Self-shadows within a tree/grove are captured. Shadows from objects outside
  the capture are not fully reproduced, and coverage shadows remain approximate.
- Baked mode requires fixed lighting and canonical yaw, with wind disabled.
  Rebaking can be expensive, especially for dense groves and software renderers.
- Hardware compression is lossy. Compressed packages are hardware-format
  dependent, and large imports/exports can still have temporary container copies.
- Consecutive-frame camera paths cover the tested handoff, mip, and angle routes,
  not every GPU or motion sequence. Continuous mip LOD and handoff hysteresis
  avoid discrete resolution tiers and rapid oscillation by construction;
  hardware-GPU motion review is still recommended.
- Procedural terrain and trees stream in chunks, not an infinite single mesh. Horizon
  unloading is intended to be hidden by fog; imported heightmaps clamp at their outer edges.
  Biome transitions are vertex-interpolated rather than separate voxel columns.

See **[BENCHMARKS.md](BENCHMARKS.md)** for current artifacts and historical
relightable measurements.
