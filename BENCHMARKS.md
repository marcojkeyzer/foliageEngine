# Foliage performance reference

The app has a live **FPS / benchmark** panel and overlay. It reports wall-clock
FPS/frame time, average draw calls and triangles (**color + shadow passes**),
LOD counts, capture duration, and estimated capture GPU memory. Use **Save last
JSON** to keep a result. `?stats=0` hides the overlay.

## Current relightable G-buffer measurement

Measured with Chrome/ANGLE SwiftShader, not a hardware GPU. Absolute FPS is
therefore extremely low; relative raw-vs-impostor cost is the useful reference.
The result records the renderer string in its JSON file.

Scene: 59 lightweight trees, camera `(82, 58, 105)`, target `(0, 5, 0)`,
depth 3 / 8 leaves per tip, 64² captures, 4 yaw views, 45° pitch rings.
Raw and forced-impostor modes used identical placements, camera, sun, and frozen
wind. Three warmup frames and at least four measured frames were used.

| Mode | FPS | Frame time | Draw calls | Triangles/frame | Speedup vs. raw |
|---|---:|---:|---:|---:|---:|
| Raw 3D | 0.215 | 4657 ms | 200 | 5,501,812 | 1.00× |
| Forced impostors | 5.167 | 194 ms | 12 | 1,092 | **24.06×** |
| Auto LOD | 6.893 | 145 ms | 12 | 1,144 | **32.10×** |

Capture: **5 assets / 70 spherical views / 2.917 MiB / 70.9 s**. Each view has
two passes (albedo/coverage and world-normal/coverage). CPU pixel buffers are
released after GPU upload.

Raw JSON: `benchmarks/swiftshader-relight-forest.json`.

At these measurements, capture amortization is approximately:

```text
70.9 s / (4.657 s - 0.194 s) = 15.9 frames
```

That is about **3.1 seconds at the measured impostor FPS**. It is a software-
renderer example, not a hardware-GPU estimate.

## Horizon scaling

Capture memory does **not** include per-instance placement buffers or runtime
fill cost. Horizon instances reuse the same captured textures and prototype draw
calls, so represented tree count can grow into the thousands while capture
memory stays constant. Runtime cost then depends on visible pixel coverage,
instance-matrix updates, and shadow rendering. Placement uses a spatial hash to
avoid quadratic candidate rejection.

The panel's 120 base groves at 4× horizon density produced **480 grove instances
representing 3,757 trees** in the lightweight test. Reducing to 240 groves took
about **5 ms**, reused the captures, and rendered at **10 draw calls / 2,004
triangles**. Capture memory stayed constant. This is an instancing result, not a
claim of unlimited visual density: overdraw, fog, texture bandwidth, and
placement-update time still apply. A stitched panorama ring is the appropriate
next step when per-instance horizon cost becomes the bottleneck.

## Current capture memory formula

For each used asset:

```text
pitchRings       = round(180 / pitchStep) - 1
sphericalLayers  = pitchRings × yawViews + 2       // includes both poles
bytesPerArray    = captureSize² × 4 × sphericalLayers × 4/3
total bytes      = usedAssets × 2 × bytesPerArray // albedo + normal, with mips
```

There is no dedicated sun-alpha image in the current renderer; spherical
coverage is sampled in the current sun direction. The overlay reports actual
used assets, not the five-asset examples below.

| Capture settings | Layers/asset | MiB/asset | MiB for 5 assets |
|---|---:|---:|---:|
| 256², 12 yaw, 30° pitch | 62 | 41.3 | 207 |
| 256², 16 yaw, 15° pitch | 178 | 118.7 | 593 |
| 256², 24 yaw, 15° pitch (default) | 266 | 177.3 | 887 |
| 256², 24 yaw, 30° pitch | 122 | 81.3 | 407 |
| 512², 24 yaw, 15° pitch | 266 | 709.3 | 3547 |

The default is intentionally high-angle and memory-intensive. Use a lower preset
on integrated GPUs. Capture resolution affects memory quadratically; yaw and
pitch density affect it linearly.

## When does raw 3D become more efficient?

The general amortization rule is:

```text
frames to amortize = one-time capture seconds /
  (raw seconds/frame - impostor seconds/frame)
```

If raw is not slower per frame, impostors never amortize their capture cost.

### Camera coverage

With projected relighting, sun angle no longer multiplies the capture grid.
Camera yaw/pitch density is now the main capture-memory multiplier. Tens to a
few hundred views can be reasonable for an asset reused many times at a distance.
Beyond that, compare the measured frame saving against capture time,
memory bandwidth, and the raw model's simplicity.

For scale, a 32-yaw × 9-pitch grid has 288 views. One RGBA array with mipmaps
uses about 0.094 GiB at 256² or 0.375 GiB at 512² per asset. The current G-buffer
uses two such arrays.

### Why lighting is no longer baked as a grid

A beauty bake would multiply every camera view by every independent light
direction. For example:

| Independent beauty-bake coverage | Views | At 256², one array | At 512², one array |
|---|---:|---:|---:|
| 32 yaw × 9 pitch × 16 light yaw × 5 light elevation | 23,040 | 7.5 GiB | 30 GiB |
| Above × 8 instance yaws | 184,320 | 60 GiB | 240 GiB |

The current renderer avoids that multiplier by capturing albedo and world
normals once per camera view and evaluating lighting in the shader. Arbitrary
instance yaw is handled by rotating the view and normal together. This is why
sun sliders do not trigger recapture.

### Practical rule of thumb

- **Many repeated distant views:** impostors usually win, especially when draw
  calls and shadow geometry dominate raw cost.
- **Close-up or fill-rate-bound views:** raw geometry can win and looks better.
- **Only a few frames of reuse:** capture cost may never amortize; use raw 3D.
- **Many camera angles:** increase density only while the measured quality gain
  justifies linear memory/capture growth. Pole views and interpolation avoid
  wasting views on redundant directions.
- **Many lighting setups or arbitrary rotation:** use projected relighting,
  not a beauty-bake grid.
- **Hundreds of layers or >100 MiB/asset:** re-evaluate the budget. This is a
  heuristic, not a hard performance law.
- **Literal continuous coverage of every camera angle:** impossible with a
  finite bake. Use interpolation and keep full geometry for extreme close-ups.

## Legacy beauty-impostor reference

The following tables are retained as historical comparisons for the previous
beauty-baked renderer. They used a dedicated sun-alpha image and required
recapture after sun changes. Do not use their memory formula for the current
G-buffer renderer.

### Lightweight forest, 73 trees, shadows enabled

| Mode | FPS | Frame time | Draw calls | Triangles/frame | Speedup vs. raw |
|---|---:|---:|---:|---:|---:|
| Raw 3D | 0.198 | 5059 ms | 252 | 6,941,020 | 1.00× |
| Forced impostors | 4.910 | 204 ms | 12 | 1,092 | **24.84×** |
| Auto LOD | 5.183 | 193 ms | 12 | 1,144 | **26.22×** |

JSON: `benchmarks/swiftshader-forest-shadows.json`.

### Same forest, shadows disabled

| Mode | FPS | Frame time | Draw calls | Triangles/frame | Speedup vs. raw |
|---|---:|---:|---:|---:|---:|
| Raw 3D | 0.348 | 2874 ms | 106 | 2,888,996 | 1.00× |
| Forced impostors | 9.749 | 103 ms | 7 | 1,066 | **28.02×** |
| Auto LOD | 11.201 | 89 ms | 12 | 1,144 | **32.19×** |

JSON: `benchmarks/swiftshader-forest-no-shadows.json`.

Shadow cost in that legacy test:

- Raw: 2874 → 5059 ms (**+2186 ms/frame**), 106 → 252 calls.
- Impostor: 103 → 204 ms (**+101 ms/frame**), 7 → 12 calls.

### Full-density hero, 45,571 leaves, shadows enabled

| Mode | FPS | Frame time | Draw calls | Triangles/frame | Speedup vs. raw |
|---|---:|---:|---:|---:|---:|
| Raw 3D | 0.982 | 1018 ms | 6 | 1,226,624 | 1.00× |
| Forced impostor | 5.998 | 167 ms | 4 | 1,044 | **6.11×** |
| Auto LOD | 7.045 | 142 ms | 4 | 1,044 | **7.17×** |

JSON: `benchmarks/swiftshader-hero-shadows.json`.

Legacy capture references:

| Scene | Captures | Estimated memory | Capture time |
|---|---:|---:|---:|
| Lightweight forest | 5 assets / 135 views | 4.375 MiB | 118–147 s |
| Full-density hero | 1 asset / 27 views | 0.875 MiB | 82 s |

Legacy amortization examples were approximately 30 frames for the forest with
shadows, 43 frames without shadows, and 96 frames for the full-density hero.
These are software-renderer results, not hardware-GPU estimates.

## Run a benchmark in the app

1. Move to the camera view you want to compare.
2. Open **FPS / benchmark**.
3. Optionally choose **Auto LOD**, **Raw 3D**, or **Impostors** for manual inspection.
4. Click **▶ benchmark current view**. Minimum time and frame count are both
   enforced, so very slow renderers still produce valid samples.
5. Click **↓ save last JSON** to keep the result.

For a longer console-driven run:

```js
await window.__foliage.runBenchmark({
  warmupFrames: 10,
  measureFrames: 60,
  shadows: true,
});
```

The returned object and `window.__foliage.lastBenchmark` include GPU name,
camera, capture settings/memory/time, FPS, frame time, draw calls, triangles,
LOD counts, speedup, and frame-time reduction.
