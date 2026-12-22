# Foliage

A realtime procedural tree, biome, and grove renderer built with Three.js. Bark,
leaves, terrain, heightmaps, material textures, sky, tree variants, and impostor
textures are generated at runtime; there are **no image assets** in the project.
The root URL opens a scene menu. The original flat grove remains available at
**`/?world=legacy`** for benchmark compatibility; open **`/?world=procedural`**
for streamed biomes and the drop-in player character, or **`/?scene=cached`**
for the optional cached-card prototype.

The default renderer uses fixed-light PBR beauty bakes with hardware texture
compression. An older relightable G-buffer path remains available for A/B tests.

![three.js](https://img.shields.io/badge/three.js-r170-blue) ![vite](https://img.shields.io/badge/vite-6-purple)

## Run

```bash
npm install
npm run dev
```

Open the URL Vite prints (usually http://localhost:5173). The root displays a
main menu with **Procedural world**, **Hero overview**, and **Cached card
prototype** options. Explicit scene URLs bypass the menu; use `?menu=1` to
return to it.

- Procedural gameplay: **http://localhost:5173/?world=procedural** (third-person
  player by default). Use `?world=procedural&player=0` for orbit/free-look.
- Original flat world: **http://localhost:5173/?world=legacy**.
- Full-geometry hero inspector: **http://localhost:5173/?world=legacy&forest=0**.
- Experimental cached cards: **http://localhost:5173/?scene=cached**.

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

- **Main menu** is a persistent global button above every scene. The root URL is
  the default landing page; `?menu=1` returns to the menu directly.
- Scene focus returns to the canvas after mouse interaction with menus, GUI
  buttons, and sliders. Text inputs, textareas, and selects retain keyboard focus.
- **Drag** to orbit, **scroll** to zoom, **right-drag** to pan.
- **WASD** to fly along the view direction.
- **Space** to move world-up, **Ctrl** to move world-down.
- **Shift** for a 4× speed boost.
- Top-down and bottom-up camera angles are enabled.
- **C** toggles fixed-position **free-look** and **orbit centre**.
- **⌖ centre on tree** recentres the orbit target.

### Player character

- **P** toggles the drop-in character controller; procedural worlds and the cached
  card prototype enable it by default. Use `?player=0` to start in orbit/fly mode.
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

### Cached card prototype (experimental)

This optional scene is isolated from the production `Forest` renderer. It uses the
same streamed `TerrainModule` and `PlayerController` as the procedural world.
Trees are individual deterministic placements—**no groves**—and their positions
and centers follow terrain height and terrain/placement seed changes. The player
is enabled by default; **P** toggles it and **V** switches perspective.

Three full-density source models each have a shared static PBR target. Reference
selection can use the nearest visible instance or the centre-FOV instance. Two
cache policies are available:

- **Sticky:** one globally active reference capture refreshes during ordinary
  camera movement; other targets remain reused and report stale status. Automatic
  selection or a manual type override chooses the active type.
- **All visible:** camera position/orientation changes beyond the configured
  epsilon refresh every visible type. Per-type reference changes can also invalidate
  a target. Set `angleStep=0` for exact views and zero angular epsilon.

Initial population, manual **Recapture all**, and explicit lighting/model edits
refresh all visible types once, including in sticky mode. The overlay reports
captures this frame, total captures, cache hits, stale/pending targets, active
type, and actual target dimensions. A static camera does not recapture merely
because card wind is animating.

Source wind is frozen. Independent per-instance vertex sway and subtle UV flutter
animate the cards without recapturing the models. Cards do not cast main-scene
shadows; the character does, and optional self-shadowing belongs to the static
offscreen capture. Half-float linear targets are used when supported, with RGBA8
fallback. Memory estimates conservatively include color, depth, MSAA, and resolve
storage.

Capture size accepts custom values and 1024/1536/2048/4096 presets, clamped to the
hardware texture limit. Large allocations request confirmation. Distance LOD has
near/mid/far thresholds, independent resolution multipliers, and hysteresis. The
**reference instance's distance band determines resolution for every card sharing
that model type**; independent per-instance near/far quality would require separate
distance-band targets. Actual target sizes are shown alongside the base size.

This remains a **shared-view approximation**, not a production impostor replacement.
Non-reference instances can show the wrong side of a model, reference changes can
pop, and card wind is not independent leaf simulation. All-visible zero-epsilon
mode and large captures can be expensive.

```text
?scene=cached          open the prototype directly
?player=0              start without the character
?trees=600             individual placements (prototype-specific meaning)
?radius=140            placement radius in metres
?cacheMode=sticky      sticky active-reference policy; use all for all-visible
?activeVariant=-1      automatic sticky type; 0/1/2 selects a manual type
?angleStep=0           exact reference views and zero angular epsilon
?positionEpsilon=0.0001 camera movement threshold in metres
?reference=center      use centre-FOV instead of nearest reference
?capture=256           base square capture size; custom values above 1024 allowed
?nearDistance=60       near/mid distance threshold
?farDistance=140       mid/far distance threshold
?nearScale=1           near resolution multiplier
?midScale=0.75         mid resolution multiplier
?farScale=0.5          far resolution multiplier
?lodHysteresis=0.1     distance-band switching hysteresis
?wind=0.65             card vertex-sway strength
?uvWind=0.35           card UV-flutter strength
?selfShadows=1         enable static capture self-shadows
?terrainChunks=4       streamed terrain chunk radius
?terrainAmplitude=32   procedural terrain amplitude
```

## Quality and memory presets

The legacy world defaults to **Minimum**, favoring low memory and fast bakes. Close
views use full geometry. Procedural worlds default to 128² / 12 yaw / 30° pitch,
coverage-safe angle blending, **0.75× resolution scale**, 2× capture anisotropy, and
strict `impostorOnly` gameplay (disable with `?impostorOnly=0`). Capture-only sources are
never added to the runtime scene: there are no full-model pools, raw fallback, or raw
benchmark. Sources remain offscreen for deterministic recapture and are included in memory
budgets. Runtime shader compilation/first upload happens behind the loading screen. Cards
continuously select mip resolution from each tree's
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
?world=legacy       original flat grove/orbit benchmark world
?menu=1             open the global main menu without loading a scene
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
?impostorOnly=1     strict capture-only trees; no runtime models or raw fallback
?impostorOnly=0     allow full-geometry handoff (legacy default is off)
?resolutionScale=0.75  runtime resolution multiplier (procedural default; legacy 1.0)
?anisotropy=2       capture anisotropy (procedural default 2; legacy 8)
?groveLOD=0         compose groves from tree cards and release grove captures
?layout=overlap     deterministic two-tree edge/stacking comparison
?viewBlend=sharp    nearest-view cards (legacy default); procedural default is blended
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
| `src/player/` | One-draw-call instanced character and independent first/third-person controller. |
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
| `src/bootstrap.js` | Root main menu and direct-URL scene entry selection; existing explicit URLs retain the original entry point. |
| `src/cachedCardPrototype.js` | Experimental deterministic placements, reference selection, static PBR target cache, instanced cards, and card-only wind. |
| `src/cachedPrototypeMain.js` | Standalone prototype terrain/player renderer, cache/LOD GUI, statistics, and animation loop. |
| `src/uiControls.js` | Persistent global menu and pointer/focus recovery shared by all scene entry points. |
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

1. **Full-density capture sources.** Legacy mode can share optional background full-LOD
   pools. Strict `impostorOnly` mode keeps every source model out of the runtime scene and
   disables full pools, raw fallback, and raw benchmarks; models are used only by offscreen
   capture clones. MSAA coverage (or scale-aware alpha hashing without MSAA) replaces the
   old fixed cutoff that eroded minified leaves with distance.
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
   placements outside both camera and sun-shadow frusta are not submitted. The sky renders
   last at the far plane, the player uses one instanced draw call, GUI backdrop blur is
   disabled, and runtime resolution/anisotropy are configurable. Capture-only mode skips
   invisible runtime rendering during baking and precompiles runtime shaders before play.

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
- conservative transient capture and compression-worker allocations;
- offscreen capture-source geometry, instance buffers, and textures, including roots that
  are deliberately not children of the runtime scene (shared resources are counted once).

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
npm run validate:cached
```

The browser scripts use `CHROME_PATH` if Chrome is not at the documented default
Windows location. `FOLIAGE_URL` overrides most test URLs; `FOLIAGE_BASE`
overrides the cached prototype validator's origin. Metrics are written to
`benchmarks/`, final review images to `benchmarks/screenshots/`; older scripts
also write intermediate images to `dist-stable/`. The cached validator prints
its JSON result without writing benchmark artifacts.

Recorded checks include:

- Forty-nine deterministic terrain/biome, spawn-stream, variation, player, strict
  capture-only, impostor batch/edge-coverage, LOD, leaf-density, diagnostics, WebGL-error,
  memory, focus-protection, and cached-card placement/reference/policy/resolution tests.
- Root/global menu plus cached-prototype browser validation: initial captures and
  static cache hits, sticky single-type refreshes, all-visible zero-epsilon refreshes,
  card animation, centre-FOV recapture, far downscaling, 1056px targets, optional
  self-shadows, procedural terrain/player movement and jumping, button/slider focus
  recovery, P/V/C/fly keys, and direct hero/procedural URLs pass without browser or
  shader errors.
- `benchmarks/procedural-validation.json`: strict scene-graph/raw-mode assertions pass, all
  ten variations and five biomes load without browser/shader errors, the character uses one
  renderable mesh, third→first-person movement works, and an 8192 MiB budget is accepted.
- Same-view SwiftShader ABBA at 0.75× scale reduced **30 → 14 draw calls** and **181 → 29
  submitted cards**, with 152/181 trees culled; culling did not produce a consistent FPS
  win, showing that visible fill cost dominates. The resolution ABBA measured
  **3.30 → 5.32 FPS** (**1.62×**) and **303.5 → 187.9 ms** (**38.1%** lower frame time)
  at 1.0× versus 0.75×.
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
