import * as THREE from 'three';

/* ============================================================
   Seeded RNG + tileable value noise
   ============================================================ */

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(ix, iy, seed) {
  let h = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

const smooth = (t) => t * t * (3 - 2 * t);

// Tileable value noise. (x,y) sampled in "cell" space; periodX/periodY wrap the lattice.
function valueNoise(x, y, periodX, periodY, seed) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const x0 = ((xi % periodX) + periodX) % periodX;
  const y0 = ((yi % periodY) + periodY) % periodY;
  const x1 = (x0 + 1) % periodX;
  const y1 = (y0 + 1) % periodY;
  const u = smooth(xf), v = smooth(yf);
  const a = hash2(x0, y0, seed);
  const b = hash2(x1, y0, seed);
  const c = hash2(x0, y1, seed);
  const d = hash2(x1, y1, seed);
  const top = a + (b - a) * u;
  const bot = c + (d - c) * u;
  return top + (bot - top) * v; // 0..1
}

// Anisotropic tileable fBm over the unit square. freqX/freqY = base lattice cells.
export function fbm(u, v, freqX, freqY, octaves, seed, persistence = 0.5) {
  let total = 0, amp = 1, max = 0;
  let fx = Math.max(1, Math.round(freqX));
  let fy = Math.max(1, Math.round(freqY));
  for (let i = 0; i < octaves; i++) {
    total += valueNoise(u * fx, v * fy, fx, fy, seed + i * 131) * amp;
    max += amp;
    amp *= persistence;
    fx *= 2; fy *= 2;
  }
  return total / max; // 0..1
}

/* ============================================================
   Helpers
   ============================================================ */

function makeCanvas(size) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  return c;
}

function hexRgb(hex, fallback) {
  const value = Number.parseInt(String(hex || fallback).replace('#', ''), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function heightToNormalTexture(heightCanvas, strength = 2.0) {
  const size = heightCanvas.width;
  const src = heightCanvas.getContext('2d').getImageData(0, 0, size, size).data;
  const out = makeCanvas(size);
  const octx = out.getContext('2d');
  const img = octx.createImageData(size, size);
  const H = (x, y) => {
    x = (x + size) % size; y = (y + size) % size;
    return src[(y * size + x) * 4] / 255;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const dx = (H(x + 1, y) - H(x - 1, y)) * strength;
      const dy = (H(x, y + 1) - H(x, y - 1)) * strength;
      let nx = -dx, ny = -dy, nz = 1;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;
      img.data[i] = (nx * 0.5 + 0.5) * 255;
      img.data[i + 1] = (ny * 0.5 + 0.5) * 255;
      img.data[i + 2] = (nz * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(out);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

/* ============================================================
   Bark — color, normal, roughness
   ============================================================ */

export function createBarkTextures(size = 512, seed = 1, options = {}) {
  const barkPalette = options.barkPalette || ['#403a32', '#b4a28a'];
  const barkDark = hexRgb(barkPalette[0], '#403a32');
  const barkLight = hexRgb(barkPalette[1] || barkPalette[0], '#b4a28a');
  const lichenColor = hexRgb(options.lichenColor, '#80866c');
  const colorCanvas = makeCanvas(size);
  const heightCanvas = makeCanvas(size);
  const ctx = colorCanvas.getContext('2d');
  const hctx = heightCanvas.getContext('2d');
  const img = ctx.createImageData(size, size);
  const himg = hctx.createImageData(size, size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const i = (y * size + x) * 4;

      // Long vertical fibres: many cells across, few along.
      const fibre = fbm(u, v, 40, 4, 5, seed, 0.55);
      const fine = fbm(u, v, 120, 24, 3, seed + 17, 0.5);
      // Broad plates / ridges.
      const plate = fbm(u, v, 10, 3, 4, seed + 41, 0.6);
      // Deep vertical cracks: ridged noise.
      const crackN = fbm(u, v, 14, 2, 4, seed + 73, 0.55);
      const crack = Math.pow(Math.max(0, 1 - Math.abs(crackN - 0.5) * 5.0), 2.5);

      let h = fibre * 0.45 + plate * 0.4 + fine * 0.15;
      h -= crack * 0.42;
      h = Math.max(0, Math.min(1, h));

      // Biome bark palette: dark crevices -> light ridges.
      const shade = h;
      let r = barkDark[0] + (barkLight[0] - barkDark[0]) * shade;
      let g = barkDark[1] + (barkLight[1] - barkDark[1]) * shade;
      let b = barkDark[2] + (barkLight[2] - barkDark[2]) * shade;
      r += (fine - 0.5) * 30;
      g += (fine - 0.5) * 26;
      b += (fine - 0.5) * 22;
      // Desaturated lichen on high ridges, tinted by the biome palette.
      const lichen = Math.max(0, plate - 0.6) * 1.7 * (0.5 + 0.5 * fine) * 0.45;
      r = r * (1 - lichen) + lichenColor[0] * lichen;
      g = g * (1 - lichen) + lichenColor[1] * lichen;
      b = b * (1 - lichen) + lichenColor[2] * lichen;

      img.data[i] = r; img.data[i + 1] = g; img.data[i + 2] = b; img.data[i + 3] = 255;

      const hv = h * 255;
      himg.data[i] = himg.data[i + 1] = himg.data[i + 2] = hv;
      himg.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  hctx.putImageData(himg, 0, 0);

  const map = new THREE.CanvasTexture(colorCanvas);
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;

  const normalMap = heightToNormalTexture(heightCanvas, 2.6);

  // Roughness: crevices rougher, ridge tops slightly smoother.
  const roughCanvas = makeCanvas(size);
  const rctx = roughCanvas.getContext('2d');
  rctx.drawImage(heightCanvas, 0, 0);
  const rimg = rctx.getImageData(0, 0, size, size);
  for (let i = 0; i < rimg.data.length; i += 4) {
    const h = rimg.data[i] / 255;
    const rough = 185 + (1 - h) * 70;
    rimg.data[i] = rimg.data[i + 1] = rimg.data[i + 2] = rough;
  }
  rctx.putImageData(rimg, 0, 0);
  const roughnessMap = new THREE.CanvasTexture(roughCanvas);
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.anisotropy = 8;

  return { map, normalMap, roughnessMap };
}

/* ============================================================
   Leaf — colour + alpha cutout, drawn with canvas paths
   ============================================================ */

export function createLeafTexture(size = 256, seed = 1, options = {}) {
  const rand = mulberry32(seed);
  const palette = options.leafTexturePalette || ['#46682a', '#649238', '#82b24a', '#9cc65e'];
  const canvas = makeCanvas(size);
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, size, size);

  const cx = size * 0.5;
  const baseY = size * 0.96;
  const tipY = size * 0.04;
  const shapeWidth = options.leafShape === 'needle' ? 0.065 : options.leafShape === 'oval' ? 0.34 : 0.27;
  const w = size * (shapeWidth + rand() * 0.05);
  const bend = (rand() - 0.5) * size * 0.05;

  // Leaf outline (ovate, pointed tip).
  const leafPath = new Path2D();
  leafPath.moveTo(cx, baseY);
  leafPath.bezierCurveTo(cx - w * 1.15, size * 0.74, cx - w + bend, size * 0.30, cx + bend * 0.4, tipY);
  leafPath.bezierCurveTo(cx + w + bend, size * 0.30, cx + w * 1.15, size * 0.74, cx, baseY);
  leafPath.closePath();

  // Base gradient fill.
  const grad = ctx.createLinearGradient(0, baseY, 0, tipY);
  grad.addColorStop(0.0, palette[0]);
  grad.addColorStop(0.45, palette[1] || palette[0]);
  grad.addColorStop(0.8, palette[2] || palette[1] || palette[0]);
  grad.addColorStop(1.0, palette[3] || palette[2] || palette[0]);
  ctx.fillStyle = grad;
  ctx.fill(leafPath);

  ctx.save();
  ctx.clip(leafPath);

  // Mottling: soft translucent blobs for organic variation.
  for (let i = 0; i < 260; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = size * (0.01 + rand() * 0.05);
    const light = rand() > 0.5;
    ctx.fillStyle = light
      ? `rgba(150, 190, 90, ${0.03 + rand() * 0.06})`
      : `rgba(20, 45, 15, ${0.03 + rand() * 0.07})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Midrib.
  ctx.strokeStyle = 'rgba(190, 210, 140, 0.55)';
  ctx.lineWidth = size * 0.011;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx, baseY);
  ctx.quadraticCurveTo(cx + bend, size * 0.5, cx + bend * 0.4, tipY);
  ctx.stroke();

  // Side veins.
  const veins = 8;
  for (let i = 1; i <= veins; i++) {
    const t = i / (veins + 1);
    const y = baseY + (tipY - baseY) * t;
    const xMid = cx + bend * (1 - t) * 0.6;
    const spread = w * Math.sin(Math.min(1, t * 1.15) * Math.PI) * 0.92;
    ctx.lineWidth = size * 0.0045;
    ctx.strokeStyle = 'rgba(175, 200, 125, 0.38)';
    for (const s of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(xMid, y);
      ctx.quadraticCurveTo(
        xMid + s * spread * 0.55, y - size * 0.035,
        xMid + s * spread, y - size * 0.085
      );
      ctx.stroke();
    }
  }

  // Darken edges slightly for depth.
  const edge = ctx.createRadialGradient(cx, size * 0.5, size * 0.15, cx, size * 0.5, size * 0.55);
  edge.addColorStop(0, 'rgba(0,0,0,0)');
  edge.addColorStop(1, 'rgba(10, 25, 8, 0.16)');
  ctx.fillStyle = edge;
  ctx.fillRect(0, 0, size, size);

  ctx.restore();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/* ============================================================
   Ground — mossy grass / soil
   ============================================================ */

export function createGroundTexture(size = 512, seed = 1) {
  const canvas = makeCanvas(size);
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(size, size);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const i = (y * size + x) * 4;

      // Broad tonal variation, fine clumps, tiny flecks.
      const patch = fbm(u, v, 8, 8, 4, seed, 0.55);
      const detail = fbm(u, v, 42, 42, 4, seed + 31, 0.5);
      const fleck = fbm(u, v, 130, 130, 2, seed + 67, 0.5);

      // Lush grass base with tonal variation.
      let r = 46 + patch * 26 + detail * 20;
      let g = 100 + patch * 52 + detail * 34;
      let b = 38 + patch * 20 + detail * 15;

      // Sparse dry/soil patches breaking up the lawn.
      const dry = Math.max(0, Math.min(1, (fbm(u, v, 5, 5, 3, seed + 200, 0.5) - 0.63) * 4.5));
      r += (128 - r) * dry * 0.75;
      g += (110 - g) * dry * 0.75;
      b += (74 - b) * dry * 0.75;

      // Fine fleck brightening for blade-like sparkle.
      const fl = (fleck - 0.5) * 26;
      r += fl * 0.7; g += fl * 1.15; b += fl * 0.5;

      img.data[i] = r; img.data[i + 1] = g; img.data[i + 2] = b; img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}
