// Frutiger Aero material system: compressed texture loading, shared GLSL, and the handful of materials the whole
// site is drawn with. Everything opaque and untextured shares ONE program via per-vertex colour/roughness/metal/glow.
import * as THREE from 'three';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';

export const BASIS_PATH = 'https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/libs/basis/';
export const SUN_DIR = new THREE.Vector3(0.50, 0.80, 0.20).normalize();
export const FOG = { color: new THREE.Color(0xc3ecfb), density: 0.0036 };

// One uniform object per value, shared by reference across every material. Updating time is a single write per frame.
export const U = {
  uTime: { value: 0 },
  uMood: { value: 0 },
  uSunDir: { value: SUN_DIR },
  uFogCol: { value: FOG.color },
  uFogDen: { value: FOG.density },
  uSky: { value: null },
  uCaustics: { value: null },
  uClouds: { value: null },
  uWaterN: { value: null },
  uCausticK: { value: 1 }
};

/* ---------------- compressed textures ---------------- */
const TEX = {
  tile_albedo: ['srgb', [214, 234, 240, 255]], tile_normal: ['', [128, 128, 255, 255]], tile_orm: ['', [255, 40, 0, 255]],
  panel_albedo: ['srgb', [222, 236, 242, 255]], panel_normal: ['', [128, 128, 255, 255]], panel_orm: ['', [255, 76, 0, 255]],
  deck_albedo: ['srgb', [170, 215, 226, 255]], deck_normal: ['', [128, 128, 255, 255]], deck_orm: ['', [255, 90, 90, 255]],
  caustics: ['', [0, 0, 0, 255]], water_normal: ['', [128, 128, 255, 255]], clouds: ['', [0, 0, 0, 255]], sprites: ['clamp', [255, 255, 255, 0]]
};

// Loads the KTX2 set. A failed file degrades to a flat 1x1 stand-in instead of blocking the site.
export async function loadTextures(renderer, maxAniso) {
  const ktx2 = new KTX2Loader().setTranscoderPath(BASIS_PATH).detectSupport(renderer);
  const out = {};
  await Promise.all(Object.entries(TEX).map(async ([name, [flag, px]]) => {
    let t;
    try { t = await ktx2.loadAsync(new URL(`../assets/textures/${name}.ktx2`, import.meta.url).href); }
    catch (err) {
      console.warn(`[textures] ${name}.ktx2 unavailable, using flat fallback`, err);
      t = new THREE.DataTexture(new Uint8Array(px), 1, 1); t.needsUpdate = true;
    }
    t.colorSpace = flag === 'srgb' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.wrapS = t.wrapT = flag === 'clamp' ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping;
    t.anisotropy = maxAniso;
    out[name] = t;
  }));
  U.uCaustics.value = out.caustics; U.uClouds.value = out.clouds; U.uWaterN.value = out.water_normal;
  return { tex: out, ktx2 };
}

/* ---------------- shared GLSL ---------------- */
export const GLSL = {
  // Animated caustic web: min() of two counter-scrolling taps keeps the lines thin and never obviously tiled
  caustic: `
    uniform sampler2D uCaustics; uniform float uTime, uCausticK;
    float aeroCaustic(vec2 p){
      float a = texture2D(uCaustics, p * 0.19 + vec2(uTime * 0.011, uTime * 0.007)).r;
      float b = texture2D(uCaustics, p.yx * 0.16 - vec2(uTime * 0.009, -uTime * 0.012)).r;
      return min(a, b) * 2.6 * uCausticK;
    }`,
  sky: `
    uniform sampler2D uClouds; uniform vec3 uSunDir; uniform float uTime, uMood;
    vec3 aeroSky(vec3 d, float sunK){
      float h = d.y;
      vec3 c = mix(vec3(0.60, 0.88, 0.98), vec3(0.13, 0.52, 0.93), smoothstep(-0.01, 0.34, h));
      c = mix(c, vec3(0.025, 0.24, 0.72), smoothstep(0.25, 0.95, h));
      c = mix(c, vec3(0.05, 0.42, 0.52), smoothstep(0.0, -0.12, h));
      c = mix(c, c * vec3(0.55, 1.08, 1.05) + vec3(0.0, 0.05, 0.07), uMood);
      float s = max(dot(d, uSunDir), 0.0);
      c += vec3(1.0, 0.94, 0.80) * (pow(s, 1400.0) * 14.0 * sunK + pow(s, 48.0) * 0.30 + pow(s, 7.0) * 0.12);
      // Signature Aero ribbons of light low in the sky
      float az = atan(d.z, d.x);
      float r1 = h - 0.20 - 0.07 * sin(az * 2.0 + 0.6), r2 = h - 0.26 - 0.09 * sin(az * 1.5 + 2.1);
      c += vec3(0.30, 0.85, 0.45) * exp(-r1 * r1 * 2600.0) * 0.16 + vec3(0.35, 0.85, 1.0) * exp(-r2 * r2 * 900.0) * 0.14;
      if (h > 0.015) {
        vec2 p = d.xz / (h + 0.22) * 0.20;
        vec4 k = texture2D(uClouds, p + vec2(uTime * 0.0011, 0.13));
        float a = k.r * smoothstep(0.015, 0.14, h);
        c = mix(c, mix(vec3(0.56, 0.76, 0.93), vec3(1.12, 1.12, 1.10), k.a), a * 0.96);
      }
      return c;
    }`,
  fog: `
    uniform vec3 uFogCol; uniform float uFogDen;
    vec3 aeroFog(vec3 c, float dist){ float f = uFogDen * dist; return mix(c, uFogCol, 1.0 - exp(-f * f)); }`,
  out: `
    #include <tonemapping_fragment>
    #include <colorspace_fragment>`
};

/* ---------------- extended MeshStandardMaterial ---------------- */
// mode 'floor' : caustics + edge occlusion + box-projected room cubemap (planar-looking reflections, no extra pass)
// mode 'wall'  : aqua base gradient + rising water light
// mode 'gloss' : per-vertex albedo / roughness / metalness / glow with Fresnel rim; used by every prop
const FRAG = {
  gloss: {
    mat: `
      diffuseColor.rgb *= vCol;
      roughnessFactor = vMat.x; metalnessFactor = vMat.y;`,
    emit: `
      totalEmissiveRadiance += vCol * (vMat.z * 1.6 + uGlow);
      totalEmissiveRadiance += vCol * aeroCaustic(vWp.xz + vWp.yy * 0.35) * 0.10 * max(0.0, 1.0 - vMat.z * 4.0);`,
    out: `
      float rim = pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 3.2);
      outgoingLight += vec3(0.50, 0.86, 1.0) * rim * 0.34 * (1.0 - vMat.x);`
  },
  wall: {
    mat: `
      float hy = clamp(vWp.y / 3.6, 0.0, 1.0);
      diffuseColor.rgb *= mix(vec3(0.60, 0.88, 0.96), vec3(1.0), smoothstep(0.0, 1.0, hy)) * mix(0.74, 1.0, smoothstep(-0.05, 0.55, vWp.y));`,
    emit: `
      vec2 cp = abs(vWn.x) > 0.5 ? vWp.zy : vWp.xy;
      totalEmissiveRadiance += vec3(0.62, 0.95, 1.0) * aeroCaustic(cp * 1.15) * (1.0 - hy) * 0.30;`,
    out: `
      float rim = pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 4.0);
      outgoingLight += vec3(0.60, 0.90, 1.0) * rim * 0.16;`
  },
  floor: {
    mat: `
      float ex = min(vWp.x - uBoxMin.x, uBoxMax.x - vWp.x), ez = min(vWp.z - uBoxMin.z, uBoxMax.z - vWp.z);
      diffuseColor.rgb *= mix(0.66, 1.0, smoothstep(-0.05, 1.15, ex)) * mix(0.86, 1.0, smoothstep(0.0, 0.7, ez));`,
    emit: `
      totalEmissiveRadiance += vec3(0.66, 0.96, 1.0) * diffuseColor.rgb * aeroCaustic(vWp.xz) * 0.42;`,
    out: `
      vec3 Vw = normalize(vWp - cameraPosition);
      vec3 Nw = normalize(mix(vec3(0.0, 1.0, 0.0), inverseTransformDirection(normal, viewMatrix), 0.35));
      vec3 Rw = reflect(Vw, Nw);
      vec3 hit = max((uBoxMax - vWp) / Rw, (uBoxMin - vWp) / Rw);
      vec3 Lp = vWp + Rw * min(min(hit.x, hit.y), hit.z) - uBoxPos;
      vec3 refl = textureCube(uRoom, Lp, roughnessFactor * 5.0).rgb;
      float fr = (0.055 + 0.945 * pow(1.0 - saturate(dot(-Vw, Nw)), 4.2)) * (1.0 - roughnessFactor) * uRefl;
      outgoingLight = mix(outgoingLight, refl, min(fr, 0.72));`
  }
};

export function aeroStandard(params, mode, extra = {}) {
  const m = new THREE.MeshStandardMaterial(params);
  m.userData.u = extra;
  if (mode === 'gloss' && !extra.uGlow) extra.uGlow = { value: 0 };
  const f = FRAG[mode];
  m.onBeforeCompile = s => {
    s.uniforms.uTime = U.uTime; s.uniforms.uCaustics = U.uCaustics; s.uniforms.uCausticK = U.uCausticK;
    Object.assign(s.uniforms, extra);
    const gloss = mode === 'gloss';
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>
        varying vec3 vWp; varying vec3 vWn;
        ${gloss ? 'attribute vec4 aCol; attribute vec4 aMat; varying vec3 vCol; varying vec3 vMat;' : ''}`)
      .replace('#include <project_vertex>', `#include <project_vertex>
        vec4 wp4 = vec4(transformed, 1.0); vec3 wn3 = objectNormal;
        #ifdef USE_INSTANCING
          wp4 = instanceMatrix * wp4; wn3 = mat3(instanceMatrix) * wn3;
        #endif
        vWp = (modelMatrix * wp4).xyz; vWn = normalize(mat3(modelMatrix) * wn3);
        ${gloss ? 'vCol = pow(aCol.rgb, vec3(2.2)); vMat = aMat.xyz;' : ''}`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vWp; varying vec3 vWn;
        ${gloss ? 'varying vec3 vCol; varying vec3 vMat; uniform float uGlow;' : ''}
        ${mode === 'floor' ? 'uniform samplerCube uRoom; uniform vec3 uBoxMin, uBoxMax, uBoxPos; uniform float uRefl;' : ''}
        ${GLSL.caustic}`)
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>\n${f.mat}`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${f.emit}`)
      .replace('#include <opaque_fragment>', `${f.out}\n#include <opaque_fragment>`);
  };
  m.customProgramCacheKey = () => 'aero-' + mode;
  return m;
}

/* ---------------- glass ---------------- */
// Single-pass acrylic: Fresnel sky reflection, bevel line and spectral tint near the pane edge, gliding sheen.
// uDisperse splits the reflection vector per channel on the high tier (three cube taps instead of one).
export function makeGlass() {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { uSky: U.uSky, uTime: U.uTime, uSunDir: U.uSunDir, uDisperse: { value: 1 } },
    vertexShader: `
      attribute vec4 aEdge; attribute vec4 aTint;
      varying vec3 vWp, vN; varying vec4 vEdge, vTint;
      void main(){
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWp = wp.xyz; vN = normalize(mat3(modelMatrix) * normal); vEdge = aEdge; vTint = aTint;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: `
      uniform samplerCube uSky; uniform float uTime, uDisperse; uniform vec3 uSunDir;
      varying vec3 vWp, vN; varying vec4 vEdge, vTint;
      void main(){
        vec3 V = normalize(cameraPosition - vWp);
        vec3 N = normalize(vN); N *= sign(dot(N, V) + 1e-4);
        float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 4.0);
        float e = min(vEdge.z - abs(vEdge.x), vEdge.w - abs(vEdge.y));
        float rim = smoothstep(0.11, 0.0, e);
        float bevel = smoothstep(0.012, 0.0, abs(e - 0.024));
        vec3 R = reflect(-V, N);
        vec3 refl;
        if (uDisperse > 0.5) {
          vec3 k = N * (0.02 + rim * 0.10);
          refl = vec3(textureCube(uSky, R + k).r, textureCube(uSky, R).g, textureCube(uSky, R - k).b);
        } else refl = textureCube(uSky, R).rgb;
        refl = min(refl, vec3(3.0));
        vec3 spectral = 0.5 + 0.5 * cos(6.2832 * (e * 9.0 + vec3(0.05, 0.36, 0.68)));
        float gl = vEdge.x + vEdge.y * 0.55 + dot(V.xz, vec2(1.3, 1.3));
        float sheen = smoothstep(0.42, 0.5, fract(gl * 0.21)) * smoothstep(0.80, 0.62, fract(gl * 0.21));
        vec3 col = vTint.rgb * vTint.rgb * 0.9 + refl * (0.10 + fres) + spectral * rim * 0.30 + vec3(0.85, 0.97, 1.0) * (bevel * 0.75 + sheen * 0.35);
        float spec = pow(max(dot(R, uSunDir), 0.0), 220.0);
        col += spec * 2.0;
        float a = clamp(vTint.a + fres * 0.55 + rim * 0.16 + bevel * 0.42 + sheen * 0.055 + spec, 0.0, 0.92);
        gl_FragColor = vec4(col, a);
        ${GLSL.out}
      }`
  });
}

// Additive sunbeam cones (high tier only), merged per room
export function makeShaftMat() {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    vertexShader: `
      attribute vec4 aTint; varying vec2 vUv; varying float vF; varying vec3 vC;
      void main(){
        vUv = uv; vC = aTint.rgb * aTint.a; vec4 wp = modelMatrix * vec4(position, 1.0);
        vF = pow(abs(dot(normalize(mat3(modelMatrix) * normal), normalize(cameraPosition - wp.xyz))), 2.2);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: `
      varying vec2 vUv; varying float vF; varying vec3 vC;
      void main(){ gl_FragColor = vec4(vC * vF * 0.45 * smoothstep(0.0, 0.3, vUv.y) * smoothstep(1.0, 0.2, vUv.y), 1.0); }`
  });
}
