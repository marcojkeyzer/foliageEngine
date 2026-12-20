/**
 * Extend covered RGB into fully transparent texels without changing coverage.
 * Mipmapping and block compression then filter leaf colour instead of mixing
 * it with the black/undefined RGB stored outside a silhouette.
 */
export function bleedTransparentColors(data, width, height, views = 1, {
  iterations = 3,
  alphaThreshold = 0,
} = {}) {
  const layerBytes = width * height * 4;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1
    || !Number.isInteger(views) || views < 1 || data.length !== layerBytes * views) {
    throw new RangeError('Invalid RGBA array dimensions.');
  }
  const source = new Uint8Array(layerBytes);
  let known = new Uint8Array(width * height);
  let nextKnown = new Uint8Array(width * height);

  for (let layer = 0; layer < views; layer++) {
    const offset = layer * layerBytes;
    known.fill(0);
    for (let pixel = 0; pixel < known.length; pixel++) {
      known[pixel] = data[offset + pixel * 4 + 3] > alphaThreshold ? 1 : 0;
    }
    for (let iteration = 0; iteration < iterations; iteration++) {
      source.set(data.subarray(offset, offset + layerBytes));
      nextKnown.set(known);
      let changed = false;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const pixel = y * width + x;
          if (known[pixel]) continue;
          let r = 0; let g = 0; let b = 0; let count = 0;
          const visit = (neighborX, neighborY) => {
            if (neighborX < 0 || neighborX >= width || neighborY < 0 || neighborY >= height) return;
            const neighbor = neighborY * width + neighborX;
            if (!known[neighbor]) return;
            const index = neighbor * 4;
            r += source[index]; g += source[index + 1]; b += source[index + 2];
            count++;
          };
          visit(x - 1, y); visit(x + 1, y); visit(x, y - 1); visit(x, y + 1);
          if (!count) continue;
          const index = pixel * 4;
          data[offset + index] = Math.round(r / count);
          data[offset + index + 1] = Math.round(g / count);
          data[offset + index + 2] = Math.round(b / count);
          nextKnown[pixel] = 1;
          changed = true;
        }
      }
      [known, nextKnown] = [nextKnown, known];
      if (!changed) break;
    }
  }
  return data;
}
