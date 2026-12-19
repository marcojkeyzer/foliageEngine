# Foliage

A realtime procedural tree and grove renderer built with Three.js. Bark, leaves,
ground, sky, tree variants, and impostor G-buffers are generated at runtime;
there are **no image assets** in the project.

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
```

Requires WebGL2 and a hardware GPU for the higher capture presets. Full geometry
updates immediately; relightable impostors bake progressively in the background.
Software renderers such as SwiftShader are substantially slower.

### Stable playtest instance

```bash
npm run stable
```

This creates `dist-stable/` and serves it at **http://localhost:4174** as a static
production build with no hot reload. It is independent of `npm run dev`, so
hot-reloaded development can continue on port 5173 while the stable playtest
remains available. Set `STABLE_PORT` to use a different port.

## Controls

- **Drag** to orbit, **scroll** to zoom, **right-drag** to pan.
- **WASD** to fly along the view direction.
- **Space** to move world-up, **Ctrl** to move world-down.
- **Shift** for a 4× speed boost.
- Top-down and bottom-up camera angles are enabled.
- **C** toggles fixed-position **free-look** and **orbit centre**. Free-look drag
  rotates only the camera; orbit mode rotates around the target and supports
  autoRotate. **⌖ centre on tree** recentres the orbit target.

Tree and grove edits preserve the camera and do not show a rebuild overlay.
Existing impostors disappear while full geometry updates immediately; each new
impostor spawns independently when its capture is ready. Older captures are
cancelled rather than queued, so rapid slider changes remain responsive.

## URL parameters

```text
?seed=7             tree seed (default 7)
?depth=5            branch recursion depth
?leaves=28          leaves per tip cluster
?forest=0           hero only; disables the forest and capture system
?variants=2         reusable tree variants
?trees=14           individual near/mid-distance trees
?groves=18          instanced grove snapshots
?horizon=1          far-grove density multiplier
?horizonRadius=450  outer horizon radius
?capture=256        capture resolution per view
?views=24           yaw views per pitch ring
?pitch=15           pitch-ring spacing in degrees
?captureAlpha=0.18  nonzero capture/runtime cutout
?stats=0            hide the FPS overlay
```

Lower-cost capture preset:

```text
http://localhost:5173/?capture=128&views=12&pitch=30
```

Higher-angle preset (substantially more capture time and memory):

```text
http://localhost:5173/?capture=512&views=32&pitch=10
```

The default 256² / 24-yaw / 15°-pitch preset is high quality but memory-intensive:
approximately **887 MiB for five used assets**, including both G-buffer arrays
and mipmaps. The lower-cost preset is approximately **207 MiB** at 256²; at
128² it is roughly one quarter of that. CPU pixel buffers are released after
GPU upload.

## Files

| File | Purpose |
|------|---------|
| `src/textures.js` | Seeded RNG, tileable fBm noise, and procedural bark, leaf, and ground textures. |
| `src/tree.js` | Recursive tapered branches and full-density leaf placement. |
| `src/treeView.js` | Shared tree assets, texture cache, full-geometry clones, and albedo/normal capture materials. |
| `src/wind.js` | Shared leaf-flutter and canopy-sway shader patch. |
| `src/impostors.js` | Spherical G-buffer capture, projected relighting, instanced billboards, and coverage shadows. |
| `src/forest.js` | Grove layouts, placement, screen-space LOD, cancellable capture scheduling, and benchmarks. |
| `src/flyControls.js` | WASD/Space/Ctrl keyboard flight layered on OrbitControls. |
| `src/performance.js` | Rolling FPS and benchmark-session statistics. |
| `src/main.js` | Renderer, sky, lighting, ground, UI, immediate updates, and render loop. |

## Dense horizon and baked asset packages

- **Horizon density** adds far groves in an outer annulus using the same three
  captured prototypes and the same draw calls. Far instances use larger scales
  to preserve angular coverage. The panel allows 120 base groves at 4× horizon
  density (480 groves, roughly 3,840 represented trees at average density), and
  URL values can go further. Placement uses a spatial hash rather than quadratic
  pairwise rejection.
- **Placement-only edits reuse completed captures.** Increasing horizon density
  does not rebake existing tree or grove assets; only previously unseen
  prototypes need capture.
- **Baked assets → ZIP** exports forest parameters, environment, camera, and every
  capture manifest with its albedo and normal bytes. Packaging is asynchronous;
  CPU pixels are released after each package is complete.
- **ZIP → baked assets** regenerates deterministic geometry from the saved state
  and injects the textures without calling the capture path. Packages are
  versioned and intended for compatible versions of this project.

A stitched, camera-facing **panorama ring** is the next horizon optimization
beyond instancing: one baked treeline texture could cover the entire distant
horizon in one draw call. That panorama baker is not implemented yet; the
current dense horizon uses instanced grove G-buffers.

## Relightable impostor pipeline

1. **Immediate full geometry.** The hero and background full-LOD pool share
   geometries, materials, leaf matrices, colors, and textures. Tree edits rebuild
   these assets synchronously without moving the camera.
2. **Two captures per view.** Every used asset is captured as:
   - **Albedo + coverage**, with instance colors and bark/leaf textures.
   - **World-space normals + coverage**, including the bark normal map.
   
   The leaf/branch mask is encoded in decoded normal length, avoiding a third
   texture or another render pass.
3. **Configurable spherical coverage.** Bottom and top poles plus pitch rings at
   a configurable spacing (15° by default) and 24 yaw views per ring. Adjacent
   views use coverage-weighted albedo blending and normalized normal blending.
4. **Projected lighting.** Sun, fill, hemisphere, ambient, leaf wrap lighting,
   backlight, and a restrained highlight are evaluated at runtime. Sun changes
   update uniforms only; capture textures are not rebuilt. Arbitrary instance
   yaw is supported by rotating the view direction and world normal together.
5. **Grove reuse.** Sparse, balanced, and dense prototypes contain 3, 7, and 14
   full-density trees. Each prototype is one instanced draw call for any number
   of copies. Unused variants and grove densities are not captured.
6. **Coverage shadows.** The depth pass selects spherical coverage using the
   current parallel sun direction, then applies stable alpha hashing and PCF.
   This works across sun angles without a sun-specific rebake.

LOD transitions use projected pixel size and capture resolution, handing back to
full geometry before a card is magnified into a blurry mess. The runtime cutout
relaxes with distance to preserve crown coverage.

## Current limits

- Direct lighting is relit, but leaf self-occlusion/AO is approximated rather
  than fully ray-traced. This is not a complete deferred renderer.
- Coverage shadows use a single-plane depth approximation, not true volumetric
  leaf shadows. Higher angular density improves them but does not make them
  identical to full geometry.
- Fine silhouette and density differences can remain between raw and impostor
  paths. Full geometry is still preferred for extreme close-ups and reference
  comparisons; the impostors are not claimed to be pixel-identical.

## Verification

- A tree-parameter edit preserved the exact camera position, showed the new full
  geometry immediately with no loading overlay, and completed its new capture
  afterward. Five rapid successive edits also completed without errors and with
  unchanged final capture memory.
- Fly testing measured W movement exactly along the view direction, positive
  Space movement, and negative Ctrl movement.
- Sun elevation/azimuth changes preserved both capture texture UUIDs and the
  capture count, confirming that no rebake occurred.
- A 15° pitch sequence was captured from −90° through +90° to check top-down,
  three-quarter, and bottom-up transitions.
- Full-density same-camera/same-sun A/B tests showed comparable canopy density
  and working relighting; arbitrary-yaw A/B also preserved orientation.
- Horizon density increased from 30 to 44 represented trees while reusing the
  same capture texture. A 117,487-byte test ZIP restored the tree, camera, all
  44 trees, and identical capture memory without calling the capture path.
- Free-look preserved camera position while changing direction; centre
  autoRotate moved the camera while its target remained fixed.
- The maximum panel preset created 480 groves representing 3,757 trees. Reducing
  to 240 groves took about 5 ms, reused captures, and rendered at 10 draw calls
  and 2,004 triangles in the lightweight test.
- The current relightable lightweight forest benchmark measured **24.1×** raw to
  forced-impostor speedup. See **[BENCHMARKS.md](BENCHMARKS.md)** for current and
  legacy tables, memory formulas, amortization, and capture-crossover guidance.

## Performance reference

The **FPS / benchmark** panel reports live FPS/frame time, color + shadow draw
calls and triangles, capture time/memory, raw-3D versus impostor benchmarks, and
JSON download. The overlay can be toggled in that panel or disabled with
`?stats=0`.
