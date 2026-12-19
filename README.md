# Foliage

A realtime, fully procedural photorealistic tree renderer built with Three.js.
Every asset — bark, leaves, ground, sky — is generated at runtime from noise and
canvas drawing. There are **no image files** anywhere in the project.

![tree](https://img.shields.io/badge/three.js-r170-blue) ![vite](https://img.shields.io/badge/vite-6-purple)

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

Requires a WebGL2-capable browser. ~45k instanced leaves render in a single
draw call; on low-end hardware lower **leavesPerTip** / **maxDepth** in the
panel (or via URL) to keep it smooth.

## URL parameters

Share or lighten a tree via query string:

```
?seed=7            # tree seed (default 7)
?depth=4           # branch recursion depth (default 5)
?leaves=12         # leaves per tip cluster (default 28)
```

e.g. `http://localhost:5173/?seed=2024&depth=6&leaves=40`

## What's inside

| File | Purpose |
|------|---------|
| `src/textures.js` | Seeded RNG, tileable anisotropic value-noise fBm, and the procedural **bark** (color + normal + roughness), **leaf** (color + alpha), and **ground** textures — all drawn to canvases at runtime. |
| `src/tree.js` | Recursive branch generator. Builds tapered tube geometry along Catmull-Rom curves (Frenet frames, arc-length UVs), spawns lateral shoots on a golden-angle spiral, and scatters individual leaf instances along twigs and at tips. |
| `src/main.js` | Renderer, gradient sky dome with sun disc, sun/shadow/fill light rig, ground, wind vertex-shader injection, lil-gui controls, camera auto-framing, and the render loop. |

## Techniques

- **Procedural bark** — anisotropic tileable fBm for vertical fibres, ridged
  noise for cracks, a height field converted to a normal map (Sobel), a derived
  roughness map, and grey-green lichen on ridge tops. UVs are oriented so fibres
  run lengthwise up the trunk.
- **Procedural leaves** — canvas-path ovate leaf with midrib, side veins,
  mottling and edge darkening; alpha-tested cutout on instanced quads that are
  **cupped** (keel fold + tip curl) so they catch light across their surface.
  Per-instance hue/scale/rotation variation plus occasional yellowing leaves.
- **Branch geometry** — exponential radius taper along the curve, with a root
  flare at the base and a clear bole before the crown.
- **Wind** — a vertex-shader patch (applied to both color and depth materials so
  shadows stay in sync) combining per-leaf flutter (tip bends, base stays
  attached) with coherent height-weighted canopy sway.
- **Lighting** — ACES tone mapping, PCF soft shadows (4096² map), hemisphere +
  fill + ambient, and a sun whose color/intensity warm as it lowers. Leaves both
  cast *and* receive shadows so the canopy keeps its dappled leaf-on-leaf depth;
  fill/ambient/emissive are tuned so shadowed foliage reads as deep green rather
  than crushed black.
- **Sky** — a hand-tuned gradient dome (not tone-mapped, so it keeps its color at
  any exposure) with a soft sun glow that tracks the directional light.

## Controls

Drag to orbit · scroll to zoom · right-drag to pan. The panel (top-right) lets
you reseed the tree, change branching depth / spread / trunk / leaf density and
size, move the sun (elevation + azimuth), dial the wind, toggle auto-rotate, and
hit **🎲 regenerate** for a random tree.
