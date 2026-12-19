/* Shared wind uniforms and material patch. Keeping this separate lets the hero,
   full-geometry LOD clones and capture assets all use exactly the same shader. */
export const windUniforms = {
  uTime: { value: 0 },
  uWindStrength: { value: 1.0 },
};

const WIND_PROJECT = /* glsl */`
  // Per-leaf flutter: bend the tip while the base stays attached.
  #ifdef USE_INSTANCING
    float localH = clamp( transformed.y, 0.0, 1.5 );
    float fid = float( gl_InstanceID );
    float fl = sin( uTime * 6.5 + fid * 1.7 ) * 0.14
             + sin( uTime * 11.0 + fid * 0.9 ) * 0.05;
    transformed.x += fl * localH * localH * uWindStrength;
    transformed.z += cos( uTime * 5.3 + fid * 2.3 ) * 0.10 * localH * localH * uWindStrength;
  #endif

  vec4 mvPosition = vec4( transformed, 1.0 );
  #ifdef USE_INSTANCING
    mvPosition = instanceMatrix * mvPosition;
  #endif

  // Coherent canopy sway, stronger higher up.
  float heightFactor = smoothstep( 1.5, 10.0, mvPosition.y );
  float phase = uTime * 1.6 + mvPosition.x * 0.32 + mvPosition.z * 0.24;
  float amp = uWindStrength * 0.06 * heightFactor;
  mvPosition.x += sin( phase ) * amp + sin( phase * 2.3 + 1.0 ) * amp * 0.4;
  mvPosition.z += cos( phase * 0.8 ) * amp;
  mvPosition.y += sin( phase * 1.3 ) * amp * 0.2;

  mvPosition = modelViewMatrix * mvPosition;
  gl_Position = projectionMatrix * mvPosition;
`;

export function applyWind(material, uniforms = windUniforms) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uWindStrength = uniforms.uWindStrength;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        uniform float uTime;
        uniform float uWindStrength;
      `)
      .replace('#include <project_vertex>', WIND_PROJECT);
  };
  material.customProgramCacheKey = () => 'foliage-wind';
}
