import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32 } from './textures.js';

/* ============================================================
   Tapered tube along a curve (radius interpolates exponentially)
   ============================================================ */
function createTaperedTube(curve, radiusStart, radiusEnd, tubularSegments, radialSegments, uvScale = 0.8) {
  const frames = curve.computeFrenetFrames(tubularSegments, false);
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];

  const curveLength = curve.getLength();
  const P = new THREE.Vector3();

  for (let i = 0; i <= tubularSegments; i++) {
    const t = i / tubularSegments;
    curve.getPointAt(t, P);
    const radius = radiusStart * Math.pow(radiusEnd / radiusStart, t);
    const N = frames.normals[i];
    const B = frames.binormals[i];

    const u = t * curveLength * uvScale;
    const circumference = 2 * Math.PI * radius;

    for (let j = 0; j <= radialSegments; j++) {
      const v = (j / radialSegments) * Math.PI * 2;
      const sin = Math.sin(v);
      const cos = -Math.cos(v);

      const nx = cos * N.x + sin * B.x;
      const ny = cos * N.y + sin * B.y;
      const nz = cos * N.z + sin * B.z;

      positions.push(P.x + radius * nx, P.y + radius * ny, P.z + radius * nz);
      normals.push(nx, ny, nz);
      // uv.x = around the branch, uv.y = along it, so the bark texture's
      // vertical fibres run lengthwise (up the trunk) instead of ringing it.
      uvs.push((j / radialSegments) * circumference * uvScale, u);
    }
  }

  for (let j = 1; j <= tubularSegments; j++) {
    for (let i = 1; i <= radialSegments; i++) {
      const a = (radialSegments + 1) * (j - 1) + (i - 1);
      const b = (radialSegments + 1) * j + (i - 1);
      const c = (radialSegments + 1) * j + i;
      const d = (radialSegments + 1) * (j - 1) + i;
      indices.push(a, b, d, b, c, d);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setIndex(indices);
  geom.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  return geom;
}

/* ============================================================
   Direction helpers
   ============================================================ */
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();

// Rotate `dir` away by a random angle (up to maxAngle) around a random perpendicular axis.
function perturbDirection(dir, maxAngle, rand, out) {
  out.copy(dir).normalize();
  _v1.set(rand() - 0.5, rand() - 0.5, rand() - 0.5);
  if (_v1.lengthSq() < 1e-6) _v1.set(1, 0, 0);
  _v2.crossVectors(_v1, out);
  if (_v2.lengthSq() < 1e-6) _v2.set(0, 1, 0).cross(out);
  _v2.normalize();
  const angle = (rand() * 2 - 1) * maxAngle;
  out.applyAxisAngle(_v2, angle);
  return out.normalize();
}

// Quaternion that turns a +Z-facing plane toward `normal`, with random roll.
function quaternionFromNormal(normal, rand, out) {
  out.setFromUnitVectors(_v1.set(0, 0, 1), normal);
  const roll = new THREE.Quaternion().setFromAxisAngle(normal, rand() * Math.PI * 2);
  out.premultiply(roll);
  return out;
}

/* ============================================================
   Tree generator
   ============================================================ */
export function generateTree(params) {
  const {
    seed = 1,
    maxDepth = 5,
    trunkLength = 5,
    trunkRadius = 0.32,
    lengthDecay = 0.74,
    radiusDecay = 0.7,
    branchSpread = 0.7,
    leavesPerTip = 22,
    leafSize = 0.16,
  } = params;

  const rand = mulberry32(seed);
  const branchGeoms = [];
  const leaves = [];

  const tmpDir = new THREE.Vector3();
  const tmpQuat = new THREE.Quaternion();
  const tmpColor = new THREE.Color();

  function leafColor() {
    if (params.leafPalette?.length) {
      const base = new THREE.Color(params.leafPalette[Math.floor(rand() * params.leafPalette.length)]);
      base.offsetHSL((rand() - 0.5) * 0.025, (rand() - 0.5) * 0.08, (rand() - 0.5) * 0.10);
      return base;
    }
    // Occasional senescent (yellowing) leaf for realism.
    if (rand() < 0.04) {
      return tmpColor.setHSL(0.11 + rand() * 0.07, 0.45 + rand() * 0.3, 0.5 + rand() * 0.22).clone();
    }
    // Tint multiplier over the (already green) texture. Keep lightness high
    // so variation tints rather than darkens.
    const h = 0.21 + rand() * 0.12;          // yellow-green .. green
    const s = 0.20 + rand() * 0.35;
    const l = 0.72 + rand() * 0.28;
    return tmpColor.setHSL(h, s, l).clone();
  }

  function pushLeaf(position, normal, scale) {
    quaternionFromNormal(normal, rand, tmpQuat);
    leaves.push({
      position: position.clone(),
      quaternion: tmpQuat.clone(),
      scale,
      color: leafColor(),
    });
  }

  function addLeafCluster(center, dir, count) {
    const n = Math.floor(count * (0.7 + rand() * 0.6));
    for (let i = 0; i < n; i++) {
      const pos = center.clone().add(
        _v1.set(rand() - 0.5, rand() - 0.5, rand() - 0.5).multiplyScalar(leafSize * 5)
      );
      pos.addScaledVector(dir, rand() * leafSize * 2.5);
      const normal = _v2.set(rand() - 0.5, rand() * 0.9 + 0.15, rand() - 0.5).normalize().clone();
      pushLeaf(pos, normal, leafSize * (0.65 + rand() * 0.7));
    }
  }

  function addLeavesAlongCurve(curve, density) {
    const length = curve.getLength();
    const count = Math.floor(length * density);
    for (let i = 0; i < count; i++) {
      const t = rand();
      const pos = curve.getPointAt(t);
      const tangent = curve.getTangentAt(t);
      // Push off to the side of the branch.
      const side = _v1.set(rand() - 0.5, rand() - 0.5, rand() - 0.5).cross(tangent);
      if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
      side.normalize();
      pos.addScaledVector(side, leafSize * (0.8 + rand() * 2.2));
      pos.y += (rand() - 0.3) * leafSize;
      const normal = _v2.copy(side).multiplyScalar(0.6)
        .add(_v1.set(rand() - 0.5, rand() * 0.8 + 0.2, rand() - 0.5))
        .normalize().clone();
      pushLeaf(pos, normal, leafSize * (0.6 + rand() * 0.6));
    }
  }

  // ---- Conifer whorls: a distinct silhouette for boreal/alpine biomes ----
  if (params.growthStyle === 'conifer') {
    const foliageDensity = Math.max(0.1, params.foliageDensity ?? 1);
    const height = trunkLength * 1.18;
    const leanX = (rand() - 0.5) * trunkLength * 0.05;
    const leanZ = (rand() - 0.5) * trunkLength * 0.05;
    const trunkCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, -0.12, 0),
      new THREE.Vector3(leanX * 0.25, height * 0.52, leanZ * 0.25),
      new THREE.Vector3(leanX, height, leanZ),
    ]);
    branchGeoms.push(createTaperedTube(
      trunkCurve, trunkRadius * 1.18, Math.max(0.008, trunkRadius * 0.08), 20, 10,
    ));
    const tiers = Math.max(5, maxDepth + 2);
    for (let tier = 0; tier < tiers; tier++) {
      const t = tier / Math.max(1, tiers - 1);
      const y = trunkLength * (0.20 + t * 0.77);
      const crownRadius = trunkLength * 0.40 * Math.pow(1 - t, 0.72) + 0.22;
      const branchCount = Math.max(4, 8 - Math.floor(t * 4));
      const phase = tier * 2.39996 + rand() * 0.35;
      for (let branch = 0; branch < branchCount; branch++) {
        const angle = phase + branch / branchCount * Math.PI * 2;
        const direction = new THREE.Vector3(Math.cos(angle), -0.10 + t * 0.32, Math.sin(angle)).normalize();
        const start = new THREE.Vector3(leanX * t, y, leanZ * t);
        const length = crownRadius * (0.82 + rand() * 0.30);
        const end = start.clone().addScaledVector(direction, length);
        end.y += length * (0.04 + t * 0.15);
        const mid = start.clone().lerp(end, 0.52);
        mid.y -= length * 0.055;
        const curve = new THREE.CatmullRomCurve3([start, mid, end]);
        branchGeoms.push(createTaperedTube(
          curve,
          Math.max(0.012, trunkRadius * 0.30 * (1 - t * 0.72)),
          0.006,
          5,
          5,
        ));
        const clusters = 3 + Math.floor(rand() * 3);
        for (let cluster = 0; cluster < clusters; cluster++) {
          const along = 0.30 + (cluster + rand() * 0.65) / clusters * 0.68;
          const center = curve.getPointAt(Math.min(1, along));
          addLeafCluster(
            center, direction, Math.max(3, leavesPerTip * 0.24) * foliageDensity
          );
        }
      }
    }
    addLeafCluster(
      trunkCurve.getPointAt(1), new THREE.Vector3(0, 1, 0),
      leavesPerTip * 0.65 * foliageDensity
    );
    const merged = mergeGeometries(branchGeoms, false);
    branchGeoms.forEach((geometry) => geometry.dispose());
    merged.computeBoundingSphere();
    return { branchGeometry: merged, leaves };
  }

  // ---- Recursive branch growth ----
  function growBranch(startPos, direction, length, radius, depth) {
    if (depth > maxDepth || length < 0.12 || radius < 0.006) {
      addLeafCluster(startPos, direction, leavesPerTip);
      return;
    }

    const dir = direction.clone().normalize();
    const end = startPos.clone().addScaledVector(dir, length);

    // Curved mid control point.
    const mid = startPos.clone().lerp(end, 0.5);
    const up = _v1.set(0, 1, 0);
    const perp = _v2.crossVectors(dir, up);
    if (perp.lengthSq() < 1e-4) perp.set(1, 0, 0);
    perp.normalize();
    const perp2 = new THREE.Vector3().crossVectors(dir, perp).normalize();
    const curveAmt = length * 0.14;
    mid.addScaledVector(perp, (rand() - 0.5) * curveAmt);
    mid.addScaledVector(perp2, (rand() - 0.5) * curveAmt);

    // Gentle upward curl (phototropism), stronger on outer branches.
    end.y += length * 0.10 * (depth / maxDepth);

    const curve = new THREE.CatmullRomCurve3([startPos.clone(), mid, end]);
    const endRadius = Math.max(0.004, radius * radiusDecay);

    const tubular = depth === 0 ? 20 : depth <= 2 ? 10 : 6;
    const radial = depth === 0 ? 12 : depth <= 2 ? 8 : 5;
    branchGeoms.push(createTaperedTube(curve, radius, endRadius, tubular, radial));

    // Foliage along the finer branches (fill the canopy, not just tips).
    if (depth >= maxDepth - 3) {
      const density = depth >= maxDepth - 1 ? 16 : depth >= maxDepth - 2 ? 8 : 3;
      addLeavesAlongCurve(curve, density);
    }

    // Children at the tip.
    const endTangent = curve.getTangentAt(1);
    const numChildren = rand() < 0.28 ? 3 : 2;
    for (let i = 0; i < numChildren; i++) {
      const childDir = perturbDirection(endTangent, branchSpread * (0.75 + rand() * 0.5), rand, tmpDir).clone();
      // Upward bias fades with depth so the crown spreads out.
      childDir.y += 0.22 * (1 - depth / maxDepth);
      childDir.normalize();
      const childLength = length * lengthDecay * (0.82 + rand() * 0.36);
      const childRadius = endRadius * (0.92 + rand() * 0.16);
      growBranch(end, childDir, childLength, childRadius, depth + 1);
    }

    // Occasional lateral shoot along the branch.
    if (depth < maxDepth - 1 && depth > 0 && rand() < 0.45) {
      const t = 0.35 + rand() * 0.45;
      const pos = curve.getPointAt(t);
      const tangent = curve.getTangentAt(t);
      const latDir = perturbDirection(tangent, branchSpread * 1.25, rand, tmpDir).clone();
      latDir.y += 0.15;
      latDir.normalize();
      growBranch(pos, latDir, length * 0.55 * (0.8 + rand() * 0.4), radius * 0.5, depth + 1);
    }
  }

  // ---- Trunk ----
  const trunkBase = new THREE.Vector3(0, 0, 0);
  const trunkTop = new THREE.Vector3(
    (rand() - 0.5) * trunkLength * 0.12,
    trunkLength,
    (rand() - 0.5) * trunkLength * 0.12
  );
  const trunkMid = trunkBase.clone().lerp(trunkTop, 0.5);
  trunkMid.x += (rand() - 0.5) * trunkLength * 0.08;
  trunkMid.z += (rand() - 0.5) * trunkLength * 0.08;
  const trunkCurve = new THREE.CatmullRomCurve3([trunkBase, trunkMid, trunkTop]);

  // Root flare: short wide segment at the base.
  const flareTop = trunkCurve.getPointAt(0.06);
  const flareCurve = new THREE.CatmullRomCurve3([
    trunkBase.clone().add(new THREE.Vector3(0, -0.15, 0)),
    trunkBase.clone().lerp(flareTop, 0.5),
    flareTop,
  ]);
  branchGeoms.push(createTaperedTube(flareCurve, trunkRadius * 1.45, trunkRadius * 1.02, 6, 14));

  branchGeoms.push(
    createTaperedTube(trunkCurve, trunkRadius, trunkRadius * 0.3, 24, 14)
  );

  // ---- Lateral branches along the trunk ----
  // Start higher up and keep them slender so the trunk stays dominant
  // (clear bole, crown on top) instead of forking into a low "V".
  const numLaterals = 10 + Math.floor(rand() * 5);
  const goldenAngle = Math.PI * (3 - Math.sqrt(5)); // even spiral phyllotaxis
  const azimuthOffset = rand() * Math.PI * 2;
  for (let i = 0; i < numLaterals; i++) {
    const t = 0.38 + 0.58 * (i / (numLaterals - 1)) + (rand() - 0.5) * 0.03;
    const tt = Math.min(0.97, Math.max(0.32, t));
    const pos = trunkCurve.getPointAt(tt);
    const tangent = trunkCurve.getTangentAt(tt);

    const azimuth = azimuthOffset + i * goldenAngle + (rand() - 0.5) * 0.5;
    const outward = new THREE.Vector3(Math.cos(azimuth), 0, Math.sin(azimuth));
    const upBias = 0.8 + rand() * 0.45 - tt * 0.2;
    const dir = outward.add(new THREE.Vector3(0, upBias, 0)).normalize();
    dir.lerp(tangent, 0.22).normalize();

    const length = trunkLength * 0.4 * (1.1 - tt * 0.5) * (0.8 + rand() * 0.4);
    const radius = trunkRadius * 0.38 * (1.05 - tt * 0.55);
    growBranch(pos, dir, length, radius, 1);
  }

  // ---- Crown leader (trunk tip continues) ----
  const leaderDir = trunkCurve.getTangentAt(1).clone();
  leaderDir.y += 0.3;
  leaderDir.normalize();
  growBranch(trunkTop, leaderDir, trunkLength * 0.32, trunkRadius * 0.3, 1);

  // ---- Merge ----
  const merged = mergeGeometries(branchGeoms, false);
  branchGeoms.forEach((g) => g.dispose());
  merged.computeBoundingSphere();

  return { branchGeometry: merged, leaves };
}
