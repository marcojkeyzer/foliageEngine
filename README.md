# Foliage

A realtime procedural tree and grove renderer built with Three.js. Bark, leaves,
ground, sky, tree variants, and impostor textures are generated at runtime; there
are **no image assets** in the project.

The default renderer uses fixed-light PBR beauty bakes with hardware texture
compression. An older relightable G-buffer path remains available for A/B tests.

![three.js](https://img.shields.io/badge/three.js-r170-blue) ![vite](https://img.shields.io/badge/vite-6-purple)

## Run

```bash
npm install
npm run dev
```

Open the URL Vite prints (usually http://localhost:5173).

```bash
npm run build    # production bundle in dist/
npm run preview  # serve the production bundle
npm test         # deterministic memory/accounting unit tests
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

The panel also exposes lighting mode, texture compression, capture presets,
grove LOD, shadow size, fog, memory budgets, benchmarks, and ZIP export/import.

## Quality and memory presets

The default is **Minimum**, favoring low memory and fast bakes. Close views use
full geometry; lower-resolution cards hand off to geometry earlier.

| Preset | Capture | Spherical layers/asset | Shadow map | RGBA8 GPU, 5 assets | Compressed GPU, 5 assets | Compressed CPU + GPU, 5 assets |
|---|---|---:|---:|---:|---:|---:|
| **Minimum (default)** | 64², 8 yaw, 45° pitch | 26 | 1024 | 2.71 MiB | 0.68 MiB | 1.36 MiB |
| Low | 128², 12 yaw, 30° pitch | 62 | 2048 | 25.83 MiB | 6.47 MiB | 12.93 MiB |
| High | 256², 24 yaw, 15° pitch | 266 | 4096 | 443.33 MiB | 110.87 MiB | 221.73 MiB |

These are capture-only estimates with full mip chains. Compressed captures retain
an equal-sized CPU copy of the compressed mip payloads for direct export, which
is why CPU + GPU is twice the compressed GPU figure. Geometry, procedural
textures, instance buffers, and shadow maps are additional. A four-asset default
forest test measured **29.04 MiB total estimated scene + capture memory**.

## URL parameters

```text
?seed=7             tree seed
?depth=5            branch recursion depth
?leaves=28          leaves per tip cluster
?forest=0           hero only; disables the forest and capture system
?variants=2         reusable tree variants
?trees=14           individual near/mid-distance trees
?groves=18          grove instances
?horizon=1          far-grove count multiplier
?horizonRadius=450  outer horizon radius
?groveLOD=0         compose groves from tree cards and release grove captures
?layout=overlap     deterministic two-tree edge/stacking comparison
?viewBlend=sharp    nearest-view cards instead of smooth angular blending
?lighting=relit     use the legacy relightable path instead of baked PBR
?compression=off    disable ASTC/BC7/ETC2/BC3 and use RGBA8
?capture=64         capture resolution per view (default 64)
?views=8            yaw views per pitch ring (default 8)
?pitch=45           pitch-ring spacing in degrees (default 45)
?captureAlpha=0.18  relightable capture/runtime cutout
?shadowSize=1024    shadow map width/height (default 1024)
?fogNear=60         fog near distance
?fogFar=600         fog far distance
?fogAmount=1        0 disables fog; lower nonzero values weaken it
?memoryBudget=1536  capture allocation ceiling in MiB
?memoryTotalBudget=2048  total estimated scene + capture ceiling in MiB
?stats=0            hide the FPS/memory overlay
```

Example low-preset URL:

```text
http://localhost:5173/?capture=128&views=12&pitch=30&shadowSize=2048
```

## Files

| File | Purpose |
|------|---------|
| `src/textures.js` | Seeded RNG, tileable noise, and procedural bark, leaf, and ground textures. |
| `src/tree.js` | Recursive tapered branches and full-density leaf placement. |
| `src/treeView.js` | Shared tree assets, full-geometry clones, G-buffer materials, and unwinded PBR beauty materials. |
| `src/bakedImpostors.js` | Fixed-light PBR capture and color/coverage card rendering. |
| `src/impostors.js` | Legacy albedo/normal capture, projected relighting, and coverage shadows. |
| `src/forest.js` | Placement, grove composition, LOD, capture scheduling, and budget guards. |
| `src/textureCompression.js` | Capability detection, KTX2/UASTC encoding, hardware transcoding, and compressed array assembly. |
| `src/codec.worker.js` | Single-codec, sequential Basis encoder worker. |
| `src/captureStore.js` | Versioned ZIP manifests, lazy RGBA readback, and direct compressed-mip packages. |
| `src/memory.js` | Exact mip/block estimates and scene/capture/CPU/GPU accounting. |
| `src/main.js` | Renderer, shared lighting, fog, UI, import/export, and composition root. |
| `public/basis/` | Self-hosted Three.js Basis transcoder and license. |

## Baked PBR impostor pipeline

1. **Full geometry first.** Hero and background full-LOD pools share geometries,
   materials, leaf matrices, colors, and textures. Close-ups do not depend on a
   card being pixel-identical.
2. **Real material capture.** Each view is rendered once with clones of the actual
   `MeshStandardMaterial` response, including bark normal/roughness maps, leaf
   emissive response, scene lights, self-shadows, ACES exposure, and output color
   space. Wind is disabled for deterministic captures and A/B comparisons.
3. **One color/coverage array.** Tone-mapped color and coverage replace the legacy
   albedo plus world-normal arrays, halving uncompressed capture storage and
   removing runtime light equations from the baked card shader.
4. **Fixed sun and canonical yaw.** Baked lighting also bakes orientation relative
   to the sun. Baked instances and grove members therefore use canonical yaw, and
   sun/shadow changes trigger a rebake. Arbitrary runtime yaw or live sun movement
   would require more bakes and multiply memory.
5. **Coverage-preserving cards.** Adjacent spherical views blend color and
   coverage. An opaque canvas and MSAA alpha-to-coverage preserve antialiased
   edges with depth-tested stacking; premultiplied alpha is the fallback when
   MSAA is unavailable.
6. **Grove reuse.** Sparse, balanced, and dense prototypes reuse the same baker.
   Unused prototypes are not captured. Disabling grove LOD composes members from
   tree cards and releases grove captures.
7. **Hardware compression.** One worker encodes each view as KTX2/UASTC with
   mipmaps. Three transcodes it to ASTC 4×4, BC7, ETC2 RGBA, or BC3, detected in
   that priority order. Layers are assembled into a `CompressedArrayTexture`.
   Failure falls back to RGBA8.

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
scene + capture total**. The bake guard includes the current scene estimate and
reserves space for an uncompressed fallback, so a failed codec cannot silently
exceed the accepted allocation. A single compression worker has a conservative
256 MiB reserve while active; encoder and transcoder workers are disposed when
the bake finishes or is canceled.

These are estimates, not a driver-wide memory counter. Browser, WASM, driver, and
outer export-ZIP overhead cannot be measured completely, so headroom is
intentional. Excessive presets are rejected before capture arrays are allocated.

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

Horizon density adds groves and represented trees at their original world-space
scale; distant trees are not enlarged to fake density. Fog near/far/amount are
independent of horizon radius. Amount `0` disables fog.

In the recorded minimum-preset grove test, baked groves and composed tree cards
had **4.49/255 RMSE**. Baked groves were faster (6.46 versus 4.14 FPS in
SwiftShader), while composed mode used less capture memory. Baked groves therefore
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
```

The browser scripts use `CHROME_PATH` if Chrome is not at the documented default
Windows location. `FOLIAGE_URL` overrides the test URL, and validation artifacts
are written to `benchmarks/` and `dist-stable/`.

Recorded checks include:

- Eight deterministic memory/accounting unit tests.
- Byte-exact RGBA readback and RGBA/ASTC export → import → export round trips.
- Rejection of both capture-budget and total-budget overflows.
- Default four-asset forest: 104 views, 29.04 MiB estimated total, successful
  compressed round trip for every asset.
- Distant compressed versus RGBA8 comparison at 128²: **12.401 versus 12.445
  RMSE**, with 1.293 versus 5.167 MiB GPU per asset.
- Shadow comparison: 2048 versus 4096 **1.85 RMSE**, 1024 versus 4096 **3.62**;
  estimated shadow allocations are 32, 128, and 8 MiB respectively.
- Two-tree overlap (`?layout=overlap`): raw/model, forced-card, and mixed
  raw/card contact sheets. Production Auto LOD matched raw 3D with **0 RMSE**;
  forced flat cards measured 40.63 full-frame / 53.80 overlap-region RMSE and
  still show close-range parallax differences.

FPS and capture-time results in `benchmarks/` were measured with Chrome/ANGLE
SwiftShader, not a hardware GPU. Use them for relative comparisons, not as
hardware performance promises.

## Current limits

- Beauty bakes use orthographic views. Perspective parallax, view-dependent
  specular details, silhouettes, and close overlapping stacking can differ;
  Auto LOD hands these large overlapping trees to full geometry. Forced flat
  cards are not pixel-identical in that situation.
- Self-shadows within a tree/grove are captured. Shadows from objects outside
  the capture are not fully reproduced, and coverage shadows remain approximate.
- Baked mode requires fixed lighting and canonical yaw, with wind disabled.
  Rebaking can be expensive, especially for dense groves and software renderers.
- Hardware compression is lossy. Compressed packages are hardware-format
  dependent, and large imports/exports can still have temporary container copies.
- A stitched panorama horizon, terrain/biome plugins, and the broader interface
  refactor are not implemented by this checkpoint.

See **[BENCHMARKS.md](BENCHMARKS.md)** for current artifacts and historical
relightable measurements.
