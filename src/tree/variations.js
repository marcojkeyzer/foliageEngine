export const TREE_VARIATIONS = Object.freeze([
  Object.freeze({
    id: 'temperate-oak', biome: 'temperate', name: 'Oak',
    params: Object.freeze({
      growthStyle: 'broadleaf', trunkLength: 5.8, trunkRadius: 0.38,
      branchSpread: 0.72, lengthDecay: 0.74, leavesPerTip: 30, leafSize: 0.18,
      leafWidth: 1.05, leafLength: 1.45,
      barkPalette: ['#3d332b', '#a29a87'], lichenColor: '#7f8b68',
      leafTexturePalette: ['#294c25', '#47732e', '#6f9b3d', '#a2bd5b'],
      leafPalette: ['#7f9f45', '#9db65a', '#b4c86b', '#d1bd62'],
      emissive: '#263d1c', emissiveIntensity: 0.32,
    }),
  }),
  Object.freeze({
    id: 'temperate-birch', biome: 'temperate', name: 'Birch',
    params: Object.freeze({
      growthStyle: 'broadleaf', trunkLength: 7.0, trunkRadius: 0.25,
      branchSpread: 0.48, lengthDecay: 0.77, leavesPerTip: 24, leafSize: 0.14,
      leafWidth: 0.82, leafLength: 1.65,
      barkPalette: ['#777a70', '#deddd0'], lichenColor: '#a7ac96',
      leafTexturePalette: ['#3d5d25', '#6f8f35', '#a0b94c', '#c5d66d'],
      leafPalette: ['#a5bd55', '#c0d36a', '#d5df83', '#c8c75c'],
      emissive: '#35431d', emissiveIntensity: 0.35,
    }),
  }),
  Object.freeze({
    id: 'boreal-spruce', biome: 'boreal', name: 'Spruce',
    params: Object.freeze({
      growthStyle: 'conifer', trunkLength: 7.8, trunkRadius: 0.31,
      branchSpread: 0.32, maxDepth: 6, leavesPerTip: 18, leafSize: 0.095,
      leafWidth: 0.38, leafLength: 1.9,
      barkPalette: ['#302b27', '#756457'], lichenColor: '#596458',
      leafTexturePalette: ['#172f29', '#244b3b', '#376350', '#56806a'],
      leafPalette: ['#315c49', '#3f6c52', '#52795a', '#647f60'],
      emissive: '#142a22', emissiveIntensity: 0.28,
    }),
  }),
  Object.freeze({
    id: 'boreal-pine', biome: 'boreal', name: 'Pine',
    params: Object.freeze({
      growthStyle: 'conifer', trunkLength: 9.2, trunkRadius: 0.34,
      branchSpread: 0.40, maxDepth: 5, leavesPerTip: 26, leafSize: 0.12,
      leafWidth: 0.38, leafLength: 2.1, foliageDensity: 1.65,
      barkPalette: ['#4b3028', '#a06b4d'], lichenColor: '#6f7462',
      leafTexturePalette: ['#1d382b', '#315640', '#4d7050', '#718b5e'],
      leafPalette: ['#426448', '#587553', '#6e8560', '#7f9168'],
      emissive: '#1d3022', emissiveIntensity: 0.25,
    }),
  }),
  Object.freeze({
    id: 'desert-palo-verde', biome: 'desert', name: 'Palo verde',
    params: Object.freeze({
      growthStyle: 'broadleaf', trunkLength: 4.1, trunkRadius: 0.28,
      branchSpread: 0.94, lengthDecay: 0.69, leavesPerTip: 13, leafSize: 0.105,
      leafWidth: 0.48, leafLength: 1.25,
      barkPalette: ['#4c5134', '#9aa36a'], lichenColor: '#7d8751',
      leafTexturePalette: ['#45552b', '#687b38', '#8c9b4b', '#b1b86a'],
      leafPalette: ['#7f8d45', '#9da65a', '#b4b86c', '#c5bd78'],
      emissive: '#34351d', emissiveIntensity: 0.22,
    }),
  }),
  Object.freeze({
    id: 'desert-juniper', biome: 'desert', name: 'Desert juniper',
    params: Object.freeze({
      growthStyle: 'conifer', trunkLength: 3.8, trunkRadius: 0.30,
      branchSpread: 0.62, maxDepth: 4, leavesPerTip: 17, leafSize: 0.12,
      leafWidth: 0.55, leafLength: 1.25,
      barkPalette: ['#51392d', '#9a7156'], lichenColor: '#7b7456',
      leafTexturePalette: ['#3d4c35', '#5c6b47', '#7c8356', '#9a9b6b'],
      leafPalette: ['#68744d', '#7f8658', '#969664', '#a9a474'],
      emissive: '#2c3020', emissiveIntensity: 0.20,
    }),
  }),
  Object.freeze({
    id: 'tropical-ceiba', biome: 'tropical', name: 'Ceiba',
    params: Object.freeze({
      growthStyle: 'broadleaf', trunkLength: 8.4, trunkRadius: 0.52,
      branchSpread: 0.82, lengthDecay: 0.76, leavesPerTip: 34, leafSize: 0.23,
      leafWidth: 1.18, leafLength: 1.35,
      barkPalette: ['#45483b', '#96977d'], lichenColor: '#64765a',
      leafTexturePalette: ['#123f29', '#1f6137', '#358549', '#62a85b'],
      leafPalette: ['#3d8747', '#55a052', '#72b55e', '#8cc56b'],
      emissive: '#173d24', emissiveIntensity: 0.38,
    }),
  }),
  Object.freeze({
    id: 'tropical-understory', biome: 'tropical', name: 'Understory tree',
    params: Object.freeze({
      growthStyle: 'broadleaf', trunkLength: 4.6, trunkRadius: 0.22,
      branchSpread: 0.58, lengthDecay: 0.73, leavesPerTip: 30, leafSize: 0.25,
      leafWidth: 1.35, leafLength: 1.15,
      barkPalette: ['#3d3029', '#7c6650'], lichenColor: '#5f7350',
      leafTexturePalette: ['#174c32', '#28713f', '#3f9149', '#70b35b'],
      leafPalette: ['#3c8a4c', '#55a355', '#70b861', '#8ac76c'],
      emissive: '#1b4229', emissiveIntensity: 0.40,
    }),
  }),
  Object.freeze({
    id: 'alpine-fir', biome: 'alpine', name: 'Alpine fir',
    params: Object.freeze({
      growthStyle: 'conifer', trunkLength: 5.7, trunkRadius: 0.27,
      branchSpread: 0.30, maxDepth: 6, leavesPerTip: 16, leafSize: 0.09,
      leafWidth: 0.36, leafLength: 1.8,
      barkPalette: ['#3d3b38', '#858078'], lichenColor: '#77816f',
      leafTexturePalette: ['#263b36', '#385449', '#4e6b5b', '#6f8570'],
      leafPalette: ['#496553', '#5d745e', '#71836a', '#899578'],
      emissive: '#24332b', emissiveIntensity: 0.24,
    }),
  }),
  Object.freeze({
    id: 'alpine-rowan', biome: 'alpine', name: 'Rowan',
    params: Object.freeze({
      growthStyle: 'broadleaf', trunkLength: 3.9, trunkRadius: 0.20,
      branchSpread: 0.55, lengthDecay: 0.71, leavesPerTip: 20, leafSize: 0.12,
      leafWidth: 0.72, leafLength: 1.55,
      barkPalette: ['#514239', '#9a8170'], lichenColor: '#7d806c',
      leafTexturePalette: ['#3e4c2c', '#64713a', '#8b9148', '#b0a65a'],
      leafPalette: ['#7f8848', '#9a9a52', '#b2a45c', '#c58b4d'],
      emissive: '#34331f', emissiveIntensity: 0.25,
    }),
  }),
  Object.freeze({
    id: 'mediterranean-olive', biome: 'mediterranean', name: 'Olive',
    params: Object.freeze({
      growthStyle: 'broadleaf', trunkLength: 4.8, trunkRadius: 0.32,
      branchSpread: 0.78, lengthDecay: 0.72, leavesPerTip: 22, leafSize: 0.13,
      leafWidth: 0.55, leafLength: 1.8,
      barkPalette: ['#51463a', '#a08b70'], lichenColor: '#7d8060',
      leafTexturePalette: ['#40513a', '#65745a', '#8b9670', '#b0b58a'],
      leafPalette: ['#75805a', '#929b6c', '#aab17d', '#c0bd8d'],
      emissive: '#30352a', emissiveIntensity: 0.22,
    }),
  }),
  Object.freeze({
    id: 'mediterranean-cypress', biome: 'mediterranean', name: 'Cypress',
    params: Object.freeze({
      growthStyle: 'conifer', trunkLength: 8.5, trunkRadius: 0.28,
      branchSpread: 0.22, maxDepth: 5, leavesPerTip: 16, leafSize: 0.08,
      leafWidth: 0.30, leafLength: 2.2,
      barkPalette: ['#403831', '#807365'], lichenColor: '#626b58',
      leafTexturePalette: ['#1d352d', '#2d4b3d', '#45634d', '#647b5d'],
      leafPalette: ['#36503f', '#49634a', '#5d7354', '#72836a'],
      emissive: '#1d3027', emissiveIntensity: 0.24,
    }),
  }),
  Object.freeze({
    id: 'wetland-willow', biome: 'wetland', name: 'Willow',
    params: Object.freeze({
      growthStyle: 'broadleaf', trunkLength: 6.4, trunkRadius: 0.40,
      branchSpread: 0.90, lengthDecay: 0.76, leavesPerTip: 26, leafSize: 0.16,
      leafWidth: 0.45, leafLength: 2.0,
      barkPalette: ['#3d4135', '#7d8262'], lichenColor: '#6d8061',
      leafTexturePalette: ['#2d553d', '#4c7650', '#729663', '#9eb67d'],
      leafPalette: ['#5d8354', '#7b9d64', '#99b577', '#b4c68d'],
      emissive: '#263d2c', emissiveIntensity: 0.30,
    }),
  }),
  Object.freeze({
    id: 'wetland-mangrove', biome: 'wetland', name: 'Mangrove',
    params: Object.freeze({
      growthStyle: 'broadleaf', trunkLength: 5.2, trunkRadius: 0.36,
      branchSpread: 1.0, lengthDecay: 0.70, leavesPerTip: 24, leafSize: 0.18,
      leafWidth: 0.90, leafLength: 1.3,
      barkPalette: ['#3b352d', '#756553'], lichenColor: '#5d7057',
      leafTexturePalette: ['#173e32', '#285b43', '#3f7954', '#66966a'],
      leafPalette: ['#326b4d', '#48815a', '#619667', '#7da875'],
      emissive: '#17352a', emissiveIntensity: 0.32,
    }),
  }),
]);

export function getTreeVariation(index) {
  const normalized = ((Math.floor(index) % TREE_VARIATIONS.length) + TREE_VARIATIONS.length)
    % TREE_VARIATIONS.length;
  return TREE_VARIATIONS[normalized];
}

export function getVariationsForBiome(biome) {
  return TREE_VARIATIONS.map((variation, index) => ({ variation, index }))
    .filter(({ variation }) => variation.biome === biome);
}

/** Full params for a stable variant slot; seeds remain compatible with caches. */
export function createVariantParams(baseParams, index) {
  const variation = getTreeVariation(index);
  const species = variation.params;
  // Global controls are relative multipliers, so their defaults preserve the
  // species while still letting players make every biome denser/taller/etc.
  const scale = (value, fallback) => (baseParams[value] ?? fallback) / fallback;
  return {
    ...baseParams,
    ...species,
    maxDepth: Math.max(1, Math.round(species.maxDepth === undefined
      ? (baseParams.maxDepth ?? 5)
      : species.maxDepth * scale('maxDepth', 5))),
    trunkLength: (species.trunkLength ?? baseParams.trunkLength ?? 5.4) * scale('trunkLength', 5.4),
    trunkRadius: (species.trunkRadius ?? baseParams.trunkRadius ?? 0.34) * scale('trunkRadius', 0.34),
    branchSpread: (species.branchSpread ?? baseParams.branchSpread ?? 0.6) * scale('branchSpread', 0.6),
    leavesPerTip: Math.max(1, Math.round(
      (species.leavesPerTip ?? baseParams.leavesPerTip ?? 28) * scale('leavesPerTip', 28)
    )),
    leafSize: (species.leafSize ?? baseParams.leafSize ?? 0.15) * scale('leafSize', 0.15),
    seed: baseParams.seed + index * 101,
    bakedYaw: (index / TREE_VARIATIONS.length) * Math.PI * 2,
    variationId: variation.id,
    biome: variation.biome,
  };
}
