export { TerrainModule } from './TerrainModule.js';
export {
  Heightfield, generateHeightmap, sampleProceduralHeight, sampleMountainHeight, noise2, fbm2,
} from './heightfield.js';
export {
  BIOMES, BIOME_IDS, BiomeField, materialWeightsAt, surfaceColor, mixPalette,
} from './biomes.js';
export {
  createTerrainMaterial, createTerrainDetailTexture, createTerrainNormalTexture,
} from './proceduralTextures.js';
