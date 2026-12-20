import puppeteer from 'puppeteer-core';
import { writeFileSync, mkdirSync } from 'node:fs';

mkdirSync('dist-stable', { recursive: true });
mkdirSync('benchmarks', { recursive: true });

const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const url = process.env.FOLIAGE_URL
  || 'http://localhost:4184/?layout=overlap&capture=128&views=12&pitch=30&depth=3&leaves=8&trees=0&groves=0&variants=1';
const prefix = process.env.OUTPUT_PREFIX || 'overlap';
const browser = await puppeteer.launch({
  executablePath: chrome,
  headless: true,
  protocolTimeout: Number(process.env.PROTOCOL_TIMEOUT || 600000),
  args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
});
const page = await browser.newPage();
await page.setViewport({ width: 900, height: 700, deviceScaleFactor: 1 });
const errors = [];
page.on('console', (message) => {
  if (message.type() === 'error' || message.type() === 'warning') {
    console.log(`[browser ${message.type()}] ${message.text()}`);
  }
  if (message.type() === 'error') errors.push(message.text());
});
page.on('pageerror', (error) => {
  errors.push(error.message);
  console.error('[pageerror]', error);
});

async function waitForReady() {
  const started = Date.now();
  let lastLog = 0;
  while (Date.now() - started < Number(process.env.READY_TIMEOUT || 300000)) {
    const state = await page.evaluate(() => ({
      ready: window.__foliage?.ready === true,
      completed: window.__foliage?.forest.captureStats.completedViews,
      total: window.__foliage?.forest.captureStats.totalViews,
      status: document.getElementById('capture-status')?.textContent,
    }));
    if (state.ready) return;
    if (Date.now() - lastLog > 15000) {
      console.log('WAIT', JSON.stringify(state));
      lastLog = Date.now();
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error('Timed out waiting for overlap captures.');
}

try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await waitForReady();
  await page.evaluate(() => {
    window.__foliage.windUniforms.uWindStrength.value = 0;
    window.__foliage.frameOverlap();
  });
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  if (process.env.DISABLE_SHADOWS) {
    await page.evaluate(() => {
      const app = window.__foliage;
      app.renderer.shadowMap.enabled = false;
      for (const light of app.scene.children) {
        if (light.isLight) light.castShadow = false;
      }
      app.scene.traverse((object) => {
        if (object.material) object.material.needsUpdate = true;
      });
    });
  }

  const result = await page.evaluate(async (debugOptions) => {
    const app = window.__foliage;
    const { forest, renderer, scene, camera } = app;
    const gl = renderer.getContext();
    const width = gl.drawingBufferWidth;
    const height = gl.drawingBufferHeight;
    const capture = () => {
      renderer.render(scene, camera);
      const pixels = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return { pixels, image: renderer.domElement.toDataURL('image/png') };
    };
    const raw = (() => {
      forest.setBenchmarkMode('raw');
      return capture();
    })();
    const impostor = (() => {
      forest.setBenchmarkMode('impostor');
      return capture();
    })();
    const auto = (() => {
      forest.setBenchmarkMode('auto');
      return capture();
    })();

    // Left full model, right card.
    forest.setBenchmarkMode('raw');
    forest.rawClones[0].visible = false;
    const batch = forest.treeBatches[0];
    batch.setItems(forest.standalone);
    const rawLeft = capture();

    // Left card, right full model.
    forest.setBenchmarkMode('impostor');
    forest._ensureRawClones();
    forest.rawGroup.visible = true;
    for (const clone of forest.rawClones) clone.visible = true;
    app.heroAsset.group.visible = false;
    batch.setItems([forest.heroPlacement]);
    const impostorLeft = capture();

    let textureCapture = null;
    if (debugOptions.textureDebug) {
      const originalFragment = batch.material.fragmentShader;
      batch.material.fragmentShader = /* glsl */`
        #include <common>
        varying vec2 vImpostorUv;
        varying float vLayerA;
        varying float vLayerB;
        varying float vLayerC;
        varying float vLayerD;
        varying float vYawBlendA;
        varying float vYawBlendB;
        varying float vPitchBlend;
        uniform sampler2DArray uAlbedoMap;
        uniform float uAlphaTest;
        vec4 foliageBeautySample(float layer) {
          return texture(uAlbedoMap, vec3(vImpostorUv, layer));
        }
        vec4 foliageBeautyBlend(vec4 a, vec4 b, float blend) {
          float coverage = mix(a.a, b.a, blend);
          vec3 color = (a.rgb * a.a * (1.0 - blend) + b.rgb * b.a * blend)
            / max(coverage, 0.0001);
          return vec4(color, coverage);
        }
        vec4 foliageBeautyGBuffer() {
          vec4 lower = foliageBeautySample(vLayerA);
          if (vYawBlendA >= 0.999) lower = foliageBeautySample(vLayerB);
          else if (vYawBlendA > 0.001) lower = foliageBeautyBlend(lower, foliageBeautySample(vLayerB), vYawBlendA);
          vec4 result = lower;
          if (vPitchBlend > 0.001) {
            vec4 upper = foliageBeautySample(vLayerC);
            if (vYawBlendB >= 0.999) upper = foliageBeautySample(vLayerD);
            else if (vYawBlendB > 0.001) upper = foliageBeautyBlend(upper, foliageBeautySample(vLayerD), vYawBlendB);
            if (vPitchBlend >= 0.999) result = upper;
            else result = foliageBeautyBlend(lower, upper, vPitchBlend);
          }
          return result;
        }
        void main() {
          vec4 baked = foliageBeautyGBuffer();
          if (baked.a < uAlphaTest) discard;
          gl_FragColor = vec4(baked.rgb, 1.0);
        }
      `;
      batch.material.needsUpdate = true;
      forest.setBenchmarkMode('impostor');
      textureCapture = capture();
      batch.material.fragmentShader = originalFragment;
      batch.material.needsUpdate = true;
    }
    let uvCapture = null;
    if (debugOptions.uvDebug) {
      const originalFragment = batch.material.fragmentShader;
      batch.material.fragmentShader = /* glsl */`
        varying vec2 vImpostorUv;
        void main() {
          gl_FragColor = vec4(vImpostorUv, 0.0, 1.0);
        }
      `;
      batch.material.needsUpdate = true;
      forest.setBenchmarkMode('impostor');
      uvCapture = capture();
      batch.material.fragmentShader = originalFragment;
      batch.material.needsUpdate = true;
    }

    const squaredError = (a, b, region = null) => {
      let sum = 0;
      let count = 0;
      const x0 = region?.x0 ?? 0;
      const x1 = region?.x1 ?? width;
      const y0 = region?.y0 ?? 0;
      const y1 = region?.y1 ?? height;
      for (let y = Math.max(0, y0); y < Math.min(height, y1); y++) {
        for (let x = Math.max(0, x0); x < Math.min(width, x1); x++) {
          const i = (y * width + x) * 4;
          for (let channel = 0; channel < 3; channel++) {
            const delta = a[i + channel] - b[i + channel];
            sum += delta * delta;
          }
          count += 3;
        }
      }
      return { rmse: count ? Math.sqrt(sum / count) : null, pixels: count / 3 };
    };

    const leftCenter = forest.heroAsset.box.getCenter(new app.THREE.Vector3());
    const rightCenter = leftCenter.clone().add(forest.standalone[0].position);
    const midpoint = leftCenter.lerp(rightCenter, 0.5).project(camera);
    const centerX = (midpoint.x * 0.5 + 0.5) * width;
    const centerY = (-midpoint.y * 0.5 + 0.5) * height;
    const overlapRegion = {
      x0: Math.round(centerX - width * 0.09),
      x1: Math.round(centerX + width * 0.09),
      // readPixels is bottom-up; convert the top-down projected center.
      y0: Math.round(height - centerY - height * 0.38),
      y1: Math.round(height - centerY + height * 0.38),
    };

    const loadImage = (source) => new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = reject;
      image.src = source;
    });
    const panels = [
      ['3D + 3D', raw.image],
      ['Impostor + impostor', impostor.image],
      ['Auto LOD overlap', auto.image],
      ['3D left + impostor right', rawLeft.image],
      ['Impostor left + 3D right', impostorLeft.image],
    ];
    const sheet = document.createElement('canvas');
    sheet.width = width * 2;
    sheet.height = (height + 34) * 3;
    const context = sheet.getContext('2d');
    context.fillStyle = '#0d1117';
    context.fillRect(0, 0, sheet.width, sheet.height);
    context.font = '18px monospace';
    context.textBaseline = 'top';
    for (let i = 0; i < panels.length; i++) {
      const x = (i % 2) * width;
      const y = Math.floor(i / 2) * (height + 34);
      context.fillStyle = '#e8eef2';
      context.fillText(panels[i][0], x + 12, y + 8);
      const image = await loadImage(panels[i][1]);
      context.drawImage(image, x, y + 34);
    }
    if (panels.length % 2 !== 0) {
      const x = width;
      const y = Math.floor(panels.length / 2) * (height + 34);
      context.fillStyle = '#8fd0a8';
      context.fillText('Auto LOD hands off to full geometry for this close overlap', x + 12, y + 8);
    }

    const projectionDebug = [forest.heroPlacement, forest.standalone[0]].map((placement) => {
      const captured = forest.treeCaptures[placement.variant];
      const center = placement.position.clone().add(captured.center);
      const direction = camera.position.clone().sub(center).normalize();
      const right = new app.THREE.Vector3(0, 1, 0).cross(direction).normalize();
      const up = direction.clone().cross(right).normalize();
      const captureCamera = captured.projection === 'perspective'
        ? new app.THREE.PerspectiveCamera(captured.fov, 1, 0.1, captured.referenceDistance * 4 + 100)
        : new app.THREE.OrthographicCamera(
          -captured.size * 0.5, captured.size * 0.5,
          captured.size * 0.5, -captured.size * 0.5,
          0.1, captured.referenceDistance * 4 + 100
        );
      captureCamera.position.copy(center).addScaledVector(direction, captured.referenceDistance);
      captureCamera.up.set(0, 1, 0);
      captureCamera.lookAt(center);
      captureCamera.updateMatrixWorld();
      const originNdc = placement.position.clone().project(captureCamera);
      const uv = new app.THREE.Vector2(originNdc.x * 0.5 + 0.5, originNdc.y * 0.5 + 0.5);
      const predicted = center.clone()
        .addScaledVector(right, (uv.x - 0.5) * captured.size)
        .addScaledVector(up, (uv.y - 0.5) * captured.size);
      return {
        placement: placement.position.toArray(),
        captureCenter: captured.center.toArray(),
        captureSize: captured.size,
        referenceDistance: captured.referenceDistance,
        actualDistance: camera.position.distanceTo(center),
        direction: direction.toArray(),
        uv: uv.toArray(),
        rawOriginNdc: placement.position.clone().project(camera).toArray(),
        cardCenterNdc: center.clone().project(camera).toArray(),
        predictedOriginNdc: predicted.project(camera).toArray(),
        actualTexturePixel: textureCapture ? (() => {
          const ndc = placement.position.clone().project(camera);
          const x = Math.max(0, Math.min(width - 1, Math.round((ndc.x + 1) * 0.5 * (width - 1))));
          const y = Math.max(0, Math.min(height - 1, Math.round((ndc.y + 1) * 0.5 * (height - 1))));
          const i = (y * width + x) * 4;
          return Array.from(textureCapture.pixels.slice(i, i + 4));
        })() : null,
        actualUv: uvCapture ? (() => {
          const ndc = placement.position.clone().project(camera);
          const x = Math.max(0, Math.min(width - 1, Math.round((ndc.x + 1) * 0.5 * (width - 1))));
          const y = Math.max(0, Math.min(height - 1, Math.round((ndc.y + 1) * 0.5 * (height - 1))));
          const i = (y * width + x) * 4;
          return [uvCapture.pixels[i] / 255, uvCapture.pixels[i + 1] / 255];
        })() : null,
      };
    });
    if (debugOptions.pixelDebug) {
      const pixelSets = new Map();
      for (let index = 0; index < projectionDebug.length; index++) {
        const placement = [forest.heroPlacement, forest.standalone[0]][index];
        const captured = forest.treeCaptures[placement.variant];
        if (!pixelSets.has(placement.variant)) {
          const readback = app.captureStore.readCapturePixels(captured, renderer);
          pixelSets.set(placement.variant, { albedo: readback.albedo, depth: readback.normal });
        }
        const pixels = pixelSets.get(placement.variant).albedo;
        const depthPixels = pixelSets.get(placement.variant).depth;
        const debug = projectionDebug[index];
        const direction = new app.THREE.Vector3().fromArray(debug.direction);
        const step = captured.pitchStep * Math.PI / 180;
        const ring = Math.max(0, Math.min(captured.pitchRings + 1,
          Math.round((Math.asin(direction.y) + Math.PI / 2) / step)));
        let layer = 0;
        if (ring === captured.pitchRings + 1) layer = 1 + captured.pitchRings * captured.yawViews;
        else if (ring > 0) {
          let angle = Math.atan2(direction.x, direction.z);
          if (angle < 0) angle += Math.PI * 2;
          const yaw = Math.round(angle / (Math.PI * 2) * captured.yawViews) % captured.yawViews;
          layer = 1 + (ring - 1) * captured.yawViews + yaw;
        }
        const x = Math.max(0, Math.min(captured.tile - 1, Math.floor(debug.uv[0] * captured.tile)));
        const y = Math.max(0, Math.min(captured.tile - 1, Math.floor(debug.uv[1] * captured.tile)));
        const texelIndex = (layer * captured.tile * captured.tile + y * captured.tile + x) * 4;
        const ndc = debug.rawOriginNdc;
        const screenX = Math.max(0, Math.min(width - 1, Math.round((ndc[0] + 1) * 0.5 * (width - 1))));
        const screenY = Math.max(0, Math.min(height - 1, Math.round((ndc[1] + 1) * 0.5 * (height - 1))));
        const screenIndex = (screenY * width + screenX) * 4;
        debug.layer = layer;
        const layerCanvas = document.createElement('canvas');
        layerCanvas.width = layerCanvas.height = captured.tile;
        const layerContext = layerCanvas.getContext('2d');
        const layerImage = layerContext.createImageData(captured.tile, captured.tile);
        for (let row = 0; row < captured.tile; row++) {
          const source = (layer * captured.tile * captured.tile + (captured.tile - 1 - row) * captured.tile) * 4;
          layerImage.data.set(pixels.subarray(source, source + captured.tile * 4), row * captured.tile * 4);
        }
        layerContext.putImageData(layerImage, 0, 0);
        debug.layerImage = layerCanvas.toDataURL('image/png');
        debug.captureTexel = Array.from(pixels.slice(texelIndex, texelIndex + 4));
        if (depthPixels) {
          debug.depthTexel = depthPixels[layer * captured.tile * captured.tile + y * captured.tile + x];
          debug.depthNear = captured.depthNear;
          debug.depthFar = captured.depthFar;
        }
        debug.rawPixel = Array.from(raw.pixels.slice(screenIndex, screenIndex + 4));
        debug.cardPixel = Array.from(impostor.pixels.slice(screenIndex, screenIndex + 4));
      }
    }
    let centerDebug = null;
    if (debugOptions.centerDebug) {
      const originalGeometry = batch.mesh.geometry;
      const originalFragment = batch.material.fragmentShader;
      const debugGeometry = new app.THREE.PlaneGeometry(0.05, 0.05);
      batch.mesh.geometry = debugGeometry;
      batch.material.fragmentShader = 'void main() { gl_FragColor = vec4(1.0, 0.0, 0.0, 1.0); }';
      batch.material.needsUpdate = true;
      forest.setBenchmarkMode('impostor');
      const centerCapture = capture();
      const clusters = [[], []];
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * width + x) * 4;
          if (centerCapture.pixels[i] > 200 && centerCapture.pixels[i + 1] < 60 && centerCapture.pixels[i + 2] < 60) {
            clusters[x < width / 2 ? 0 : 1].push([x, y]);
          }
        }
      }
      centerDebug = clusters.map((points, index) => {
        const expected = projectionDebug[index].cardCenterNdc;
        const actual = points.length ? [
          points.reduce((sum, point) => sum + point[0], 0) / points.length / (width - 1) * 2 - 1,
          points.reduce((sum, point) => sum + point[1], 0) / points.length / (height - 1) * 2 - 1,
        ] : null;
        return { expected, actual, pixels: points.length };
      });
      batch.mesh.geometry = originalGeometry;
      batch.material.fragmentShader = originalFragment;
      batch.material.needsUpdate = true;
      debugGeometry.dispose();
    }
    const directionalLights = scene.children.filter((object) => object.isDirectionalLight);
    const sun = directionalLights[0];
    const fill = directionalLights[1];
    const hemi = scene.children.find((object) => object.isHemisphereLight);
    const ambient = scene.children.find((object) => object.isAmbientLight);
    const lightDirection = (light) => light.position.clone().sub(light.target.position).normalize().toArray();
    const lightingDebug = {
      captured: forest.treeCaptures[0].lighting,
      current: {
        sun: { direction: lightDirection(sun), color: sun.color.toArray(), intensity: sun.intensity },
        fill: { direction: lightDirection(fill), color: fill.color.toArray(), intensity: fill.intensity },
        hemi: { sky: hemi.color.toArray(), ground: hemi.groundColor.toArray(), intensity: hemi.intensity },
        ambient: { color: ambient.color.toArray(), intensity: ambient.intensity },
        toneMapping: renderer.toneMapping,
        toneMappingExposure: renderer.toneMappingExposure,
        outputColorSpace: renderer.outputColorSpace,
      },
    };
    const material = batch.material;
    const matrixA = new app.THREE.Matrix4();
    const matrixB = new app.THREE.Matrix4();
    batch.mesh.getMatrixAt(0, matrixA);
    batch.mesh.getMatrixAt(1, matrixB);
    const uniformDebug = {
      localCenter: material.uniforms.uLocalCenter.value.toArray(),
      size: material.uniforms.uSize.value,
      yawViews: material.uniforms.uYawViews.value,
      pitchStep: material.uniforms.uPitchStep.value,
      pitchRings: material.uniforms.uPitchRings.value,
      parallelDirection: material.uniforms.uParallelDirection.value.toArray(),
      windStrength: material.uniforms.uWindStrength.value,
      instanceA: matrixA.toArray(),
      instanceB: matrixB.toArray(),
      meshMatrix: batch.mesh.matrixWorld.toArray(),
    };
    const contextAttributes = gl.getContextAttributes();
    forest.setBenchmarkMode('auto');
    return {
      projectionDebug,
      centerDebug,
      lightingDebug,
      uniformDebug,
      camera: {
        position: camera.position.toArray(),
        target: app.controls.target.toArray(),
        fov: camera.fov,
        aspect: camera.aspect,
      },
      width,
      height,
      full: squaredError(raw.pixels, impostor.pixels),
      autoVsRaw: squaredError(raw.pixels, auto.pixels),
      overlap: squaredError(raw.pixels, impostor.pixels, overlapRegion),
      overlapRegion,
      context: {
        antialias: contextAttributes.antialias,
        alpha: contextAttributes.alpha,
        transparent: material.transparent,
        alphaToCoverage: material.alphaToCoverage,
        depthWrite: material.depthWrite,
        premultipliedAlpha: material.premultipliedAlpha,
        receiveShadow: batch.mesh.receiveShadow,
        shadowMode: batch.capture?.shadowMode,
        sunShadowStrength: material.uniforms.uSunShadowStrength?.value,
        sharpViews: batch.sharpViews,
        defines: material.defines,
      },
      capture: forest.getCaptureMemory(),
      captureSeconds: forest.captureStats.lastDurationMs / 1000,
      images: {
        raw: raw.image,
        impostor: impostor.image,
        auto: auto.image,
        rawLeft: rawLeft.image,
        impostorLeft: impostorLeft.image,
        sheet: sheet.toDataURL('image/png'),
        ...(uvCapture ? { uv: uvCapture.image } : {}),
        ...(textureCapture ? { texture: textureCapture.image } : {}),
        ...Object.fromEntries(projectionDebug.filter((debug) => debug.layerImage).map((debug, index) => [`layer-${index}`, debug.layerImage])),
      },
    };
  }, {
    pixelDebug: !!process.env.PIXEL_DEBUG,
    uvDebug: !!process.env.UV_DEBUG,
    textureDebug: !!process.env.TEXTURE_DEBUG,
    centerDebug: !!process.env.CENTER_DEBUG,
  });

  for (const [name, source] of Object.entries(result.images)) {
    writeFileSync(`dist-stable/${prefix}-${name}.png`, Buffer.from(source.split(',')[1], 'base64'));
  }
  delete result.images;
  for (const debug of result.projectionDebug) delete debug.layerImage;
  result.url = url;
  result.timestamp = new Date().toISOString();
  writeFileSync(`benchmarks/${prefix}-comparison.json`, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
  if (errors.length) throw new Error(`Browser reported ${errors.length} error(s).`);
  if (result.autoVsRaw.rmse !== 0) {
    throw new Error(`Auto LOD overlap mismatch: RMSE ${result.autoVsRaw.rmse}.`);
  }
} finally {
  await browser.close();
}
