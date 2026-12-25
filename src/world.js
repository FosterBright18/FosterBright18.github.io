import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { C } from './content.js';
import { addBox, addPlatform, clearCollision } from './collision.js';
import * as audio from './audio.js';

const H = '"Bahnschrift","Arial Narrow","Roboto Condensed","Helvetica Neue",Arial,sans-serif';
const M = 'ui-monospace,Menlo,Consolas,monospace';
// Cyberpunk 2077 / Night City palette
const ACC = '#ff5a1f';
const YEL = '#fcee0a';
const CY = '#00f0ff';
const MAG = '#ff2a85';
const U = 240; // Crisp mipmapped signage scale (fast load & low VRAM)
const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;

let scene, hooks, hemi, mood = 0, seed = 13, maxAniso = 4;
const list = [];
const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;

// Pre-allocated temp objects for zero-GC updates
const _dummy = new THREE.Object3D();
const _cTmp = new THREE.Color();
const _posTmp = new THREE.Vector3();
const _quatTmp = new THREE.Quaternion();
const _eulerTmp = new THREE.Euler();
const _scaleOne = new THREE.Vector3(1, 1, 1);
const _matTmp = new THREE.Matrix4();

// Static geometry batcher by material key to minimize draw calls
const buckets = new Map();
function addStaticGeo(geo, matKey, x, y, z, rx = 0, ry = 0, rz = 0) {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  _posTmp.set(x, y, z);
  _eulerTmp.set(rx, ry, rz);
  _quatTmp.setFromEuler(_eulerTmp);
  _matTmp.compose(_posTmp, _quatTmp, _scaleOne);
  g.applyMatrix4(_matTmp);
  if (!buckets.has(matKey)) buckets.set(matKey, []);
  buckets.get(matKey).push(g);
}
function sBox(w, h, d, matKey, x, y, z, rx = 0, ry = 0, rz = 0) {
  addStaticGeo(new THREE.BoxGeometry(w, h, d), matKey, x, y, z, rx, ry, rz);
}
function sSolid(w, h, d, matKey, x, y, z) {
  addBox(x - w / 2, z - d / 2, x + w / 2, z + d / 2);
  sBox(w, h, d, matKey, x, y, z);
}
function sCyl(rt, rb, h, seg, matKey, x, y, z, rx = 0, ry = 0, rz = 0) {
  addStaticGeo(new THREE.CylinderGeometry(rt, rb, h, seg), matKey, x, y, z, rx, ry, rz);
}

const NO_SHADOW_CAST = new Set(['acc', 'cyan', 'mag', 'amber', 'yellow', 'ceilPanel', 'glass', 'railing', 'hazard', 'coreFacade', 'neonHousing']);
const SHADOW_RECEIVE = new Set(['wall', 'steel', 'dark', 'trim', 'desk', 'deck', 'duct', 'black', 'paper']);

function flushStatic(mats) {
  for (const [k, geos] of buckets.entries()) {
    const m = mats[k];
    if (!m || !geos.length) continue;
    let merged = null;
    try { merged = mergeGeometries(geos, false); } catch {}
    if (merged) {
      const mesh = new THREE.Mesh(merged, m);
      mesh.castShadow = !NO_SHADOW_CAST.has(k);
      mesh.receiveShadow = SHADOW_RECEIVE.has(k);
      scene.add(mesh);
      geos.forEach(g => g.dispose());
    } else {
      geos.forEach(g => {
        const mesh = new THREE.Mesh(g, m);
        mesh.castShadow = !NO_SHADOW_CAST.has(k);
        mesh.receiveShadow = SHADOW_RECEIVE.has(k);
        scene.add(mesh);
      });
    }
  }
  buckets.clear();
}

const box = (w, h, d, m, x, y, z, p) => {
  const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
  o.position.set(x, y, z);
  o.castShadow = true;
  o.receiveShadow = true;
  (p || scene).add(o);
  return o;
};
const solid = (w, h, d, m, x, y, z) => {
  addBox(x - w / 2, z - d / 2, x + w / 2, z + d / 2);
  return box(w, h, d, m, x, y, z);
};
const act = (o, label, fn) => { o.userData.act = { label, fn }; list.push(o); return o; };

/* =========================================================================
   FAST SEAMLESS NOISE & HEIGHT-TO-NORMAL HELPERS (Startup < 200ms)
   ========================================================================= */
function hash2(ix, iy, p, s) {
  const x = ((ix % p) + p) % p;
  const y = ((iy % p) + p) % p;
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(s, 1442695041);
  n = (n ^ (n >>> 13)) | 0;
  n = Math.imul(n, 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) * 2.3283064365386963e-10;
}

function pNoise(u, v, period, s) {
  const x = u * period, y = v * period;
  const ix = x | 0, iy = y | 0;
  const fx = x - ix, fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const n00 = hash2(ix, iy, period, s);
  const n10 = hash2(ix + 1, iy, period, s);
  const n01 = hash2(ix, iy + 1, period, s);
  const n11 = hash2(ix + 1, iy + 1, period, s);
  const a = n00 + (n10 - n00) * sx;
  return a + (n01 + (n11 - n01) * sx - a) * sy;
}

function fbm(u, v, basePeriod, octaves, s) {
  let sum = 0, amp = 0.5, norm = 0, p = basePeriod;
  for (let i = 0; i < octaves; i++) {
    sum += pNoise(u, v, p, s + i * 31) * amp;
    norm += amp;
    amp *= 0.5;
    p <<= 1;
  }
  return sum / norm;
}

const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v;
const smoothstep = (e0, e1, x) => {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};

function makeCanvas(w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  return { c, g: c.getContext('2d') };
}

function makeDataTex(canvas, isSRGB = false, repeat = true) {
  const t = new THREE.CanvasTexture(canvas);
  t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.colorSpace = isSRGB ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.anisotropy = maxAniso;
  t.channel = 0;
  return t;
}

function heightToNormalCanvas(height, size, strength = 1.8) {
  const { c, g } = makeCanvas(size, size);
  const img = g.createImageData(size, size);
  const d = img.data;
  const mask = size - 1; // power-of-two fast wrap
  for (let y = 0; y < size; y++) {
    const ym = ((y - 1) & mask) * size, y0 = y * size, yp = ((y + 1) & mask) * size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1) & mask, xp = (x + 1) & mask;
      const tl = height[ym + xm], tc = height[ym + x], tr = height[ym + xp];
      const ml = height[y0 + xm], mr = height[y0 + xp];
      const bl = height[yp + xm], bc = height[yp + x], br = height[yp + xp];
      const dx = (tr + 2 * mr + br - (tl + 2 * ml + bl)) * strength;
      const dy = (bl + 2 * bc + br - (tl + 2 * tc + tr)) * strength;
      const inv = 1 / Math.hypot(dx, dy, 1.0);
      const o = (y0 + x) * 4;
      d[o]     = ((-dx * inv * 0.5 + 0.5) * 255) | 0;
      d[o + 1] = ((-dy * inv * 0.5 + 0.5) * 255) | 0;
      d[o + 2] = ((inv * 0.5 + 0.5) * 255) | 0;
      d[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

/* =========================================================================
   1. LEAN PROCEDURAL PBR TEXTURES (256-512px, Zero Contour Artifacts)
   ========================================================================= */

// Wet Industrial Concrete Floor (512x512 — 4x faster than 1024, crisp at 2.2m tiling)
function makeWetFloorTextures() {
  const S = 512;
  const height = new Float32Array(S * S);
  const mapC = makeCanvas(S, S), roughC = makeCanvas(S, S), aoC = makeCanvas(S, S);
  const mImg = mapC.g.createImageData(S, S), rImg = roughC.g.createImageData(S, S), aImg = aoC.g.createImageData(S, S);

  for (let y = 0; y < S; y++) {
    const v = y / S;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      const idx = y * S + x, o = idx * 4;

      const sx = (u * 2) % 1, sy = (v * 2) % 1;
      const edge = Math.min(Math.min(sx, 1 - sx), Math.min(sy, 1 - sy));
      const groove = 1 - smoothstep(0.005, 0.017, edge);

      const macro = fbm(u, v, 4, 3, 17);
      const fine = pNoise(u, v, 24, 91);
      const puddleField = fbm(u, v, 3, 3, 53);
      // Wide, smooth puddle transition (no sharp contour rings!)
      const puddle = smoothstep(0.40, 0.65, puddleField - groove * 0.14);
      const shore = smoothstep(0.30, 0.45, puddleField) * (1 - puddle);

      const rawH = (1 - groove * 0.85) + (macro - 0.5) * 0.08 + (fine - 0.5) * 0.05;
      height[idx] = rawH * (1 - puddle * 0.5) + 0.94 * (puddle * 0.5);

      let base = 42 + (macro - 0.5) * 16 + (fine - 0.5) * 9;
      base *= (1 - groove * 0.56) * (1 - shore * 0.16) * (1 - puddle * 0.34);

      mImg.data[o]     = Math.min(255, Math.max(0, base * 0.94));
      mImg.data[o + 1] = Math.min(255, Math.max(0, base * 1.00));
      mImg.data[o + 2] = Math.min(255, Math.max(0, base * 1.12));
      mImg.data[o + 3] = 255;

      // Roughness: glossy puddles (0.09-0.14) vs damp concrete (0.54-0.76)
      const rB = (clamp01((0.56 + fine * 0.18 + groove * 0.24 - shore * 0.16) * (1 - puddle) + (0.09 + fine * 0.05) * puddle) * 255) | 0;
      rImg.data[o] = rImg.data[o + 1] = rImg.data[o + 2] = rB; rImg.data[o + 3] = 255;

      const aoB = (clamp01(1 - groove * 0.68 - (1 - macro) * 0.10) * 255) | 0;
      aImg.data[o] = aImg.data[o + 1] = aImg.data[o + 2] = aoB; aImg.data[o + 3] = 255;
    }
  }
  mapC.g.putImageData(mImg, 0, 0);
  roughC.g.putImageData(rImg, 0, 0);
  aoC.g.putImageData(aImg, 0, 0);

  return {
    map: makeDataTex(mapC.c, true),
    normal: makeDataTex(heightToNormalCanvas(height, S, 1.8), false),
    rough: makeDataTex(roughC.c, false),
    ao: makeDataTex(aoC.c, false)
  };
}

// Brutalist Ribbed Concrete + Modular Anodized Wall Cladding (256x256)
function makeWallTextures() {
  const S = 256;
  const height = new Float32Array(S * S);
  const mapC = makeCanvas(S, S), roughC = makeCanvas(S, S), metalC = makeCanvas(S, S), aoC = makeCanvas(S, S);
  const mImg = mapC.g.createImageData(S, S), rImg = roughC.g.createImageData(S, S);
  const metImg = metalC.g.createImageData(S, S), aImg = aoC.g.createImageData(S, S);

  for (let y = 0; y < S; y++) {
    const v = y / S;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      const idx = y * S + x, o = idx * 4;
      const px = (u * 2) % 1, py = (v * 2) % 1;
      const seam = Math.max(1 - smoothstep(0.009, 0.026, Math.min(px, 1 - px)), 1 - smoothstep(0.009, 0.026, Math.min(py, 1 - py)));
      const isTrim = v > 0.46 && v < 0.54;
      const isLower = v >= 0.54;
      const rib = (!isTrim && !isLower) ? (Math.sin(u * Math.PI * 32) * 0.5 + 0.5) * 0.14 : 0;
      const bx = Math.min(Math.abs(px - 0.06), Math.abs(px - 0.94));
      const by = Math.min(Math.abs(py - 0.07), Math.abs(py - 0.93));
      const rivet = 1 - smoothstep(0.012, 0.024, Math.hypot(bx, by));
      const n1 = fbm(u, v, 4, 3, 41);
      const grime = smoothstep(0.56, 0.78, pNoise(u * 3, v * 0.5, 4, 193)) * (0.35 + (1 - py) * 0.4);

      height[idx] = 0.6 + rib + (n1 - 0.5) * 0.10 - seam * 0.58 + rivet * 0.25 + (isTrim ? 0.14 : 0);

      let base = isTrim ? 68 : isLower ? 48 : 58;
      base = (base + (n1 - 0.5) * 14 + rib * 12) * (1 - seam * 0.55 - grime * 0.20) + rivet * 28;
      mImg.data[o]     = Math.min(255, Math.max(0, base * 0.92));
      mImg.data[o + 1] = Math.min(255, Math.max(0, base * 0.98));
      mImg.data[o + 2] = Math.min(255, Math.max(0, base * 1.12));
      mImg.data[o + 3] = 255;

      const rB = (clamp01((isTrim ? 0.34 : isLower ? 0.48 : 0.68) + (n1 - 0.5) * 0.14 + seam * 0.22) * 255) | 0;
      rImg.data[o] = rImg.data[o + 1] = rImg.data[o + 2] = rB; rImg.data[o + 3] = 255;

      const metB = ((isTrim ? 0.72 : rivet > 0.2 ? 0.85 : isLower ? 0.36 : 0.15) * 255) | 0;
      metImg.data[o] = metImg.data[o + 1] = metImg.data[o + 2] = metB; metImg.data[o + 3] = 255;

      const aoB = (clamp01(1 - seam * 0.68 - grime * 0.18) * 255) | 0;
      aImg.data[o] = aImg.data[o + 1] = aImg.data[o + 2] = aoB; aImg.data[o + 3] = 255;
    }
  }
  mapC.g.putImageData(mImg, 0, 0);
  roughC.g.putImageData(rImg, 0, 0);
  metalC.g.putImageData(metImg, 0, 0);
  aoC.g.putImageData(aImg, 0, 0);

  return {
    map: makeDataTex(mapC.c, true),
    normal: makeDataTex(heightToNormalCanvas(height, S, 2.4), false),
    rough: makeDataTex(roughC.c, false),
    metal: makeDataTex(metalC.c, false),
    ao: makeDataTex(aoC.c, false)
  };
}

// Fine Linear Brushed Metal (256x256 — zero wavy contour scratches!)
function makeBrushedMetalTextures() {
  const S = 256;
  const height = new Float32Array(S * S);
  const roughC = makeCanvas(S, S);
  const rImg = roughC.g.createImageData(S, S);

  for (let y = 0; y < S; y++) {
    const v = y / S;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      const idx = y * S + x, o = idx * 4;
      const brush = pNoise(u * 0.15, v, 64, 307);
      const streak = pNoise(u * 0.05, v, 128, 409);
      const smudge = fbm(u, v, 4, 2, 521);
      height[idx] = 0.5 + (brush - 0.5) * 0.09 + (streak - 0.5) * 0.06;
      const rB = (clamp01(0.36 + smudge * 0.20 + (brush - 0.5) * 0.07) * 255) | 0;
      rImg.data[o] = rImg.data[o + 1] = rImg.data[o + 2] = rB; rImg.data[o + 3] = 255;
    }
  }
  roughC.g.putImageData(rImg, 0, 0);
  return {
    normal: makeDataTex(heightToNormalCanvas(height, S, 0.85), false),
    rough: makeDataTex(roughC.c, false)
  };
}

// Industrial Deck Grating (256x256)
function makeDeckGrateTextures() {
  const S = 256;
  const height = new Float32Array(S * S);
  const mapC = makeCanvas(S, S), roughC = makeCanvas(S, S);
  const mImg = mapC.g.createImageData(S, S), rImg = roughC.g.createImageData(S, S);

  for (let y = 0; y < S; y++) {
    const v = y / S;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      const idx = y * S + x, o = idx * 4;
      const gx = (u * 8) % 1, gy = (v * 8) % 1;
      const bar = (gx < 0.16 || gx > 0.84 || gy < 0.16 || gy > 0.84);
      const majorBar = (Math.min((u * 2) % 1, 1 - (u * 2) % 1) < 0.04 || Math.min((v * 2) % 1, 1 - (v * 2) % 1) < 0.04);
      height[idx] = majorBar ? 1.0 : bar ? 0.72 : 0.14;
      const base = majorBar ? 78 : bar ? 58 : 16;
      mImg.data[o] = base * 0.90; mImg.data[o + 1] = base * 0.98; mImg.data[o + 2] = base * 1.15; mImg.data[o + 3] = 255;
      const rB = ((majorBar ? 0.28 : bar ? 0.36 : 0.72) * 255) | 0;
      rImg.data[o] = rImg.data[o + 1] = rImg.data[o + 2] = rB; rImg.data[o + 3] = 255;
    }
  }
  mapC.g.putImageData(mImg, 0, 0);
  roughC.g.putImageData(rImg, 0, 0);
  return {
    map: makeDataTex(mapC.c, true),
    normal: makeDataTex(heightToNormalCanvas(height, S, 2.8), false),
    rough: makeDataTex(roughC.c, false)
  };
}

// Weathered Caution Hazard Stripes (256x64)
function makeHazardTexture() {
  const { c, g } = makeCanvas(256, 64);
  g.fillStyle = '#181b20'; g.fillRect(0, 0, 256, 64);
  g.fillStyle = '#e6c218';
  for (let x = -64; x < 320; x += 48) {
    g.beginPath(); g.moveTo(x, 64); g.lineTo(x + 24, 64); g.lineTo(x + 52, 0); g.lineTo(x + 28, 0); g.closePath(); g.fill();
  }
  for (let i = 0; i < 160; i++) {
    const x = rnd() * 256, y = rnd() * 64;
    if (y > 12 && y < 52 && rnd() > 0.25) continue;
    g.fillStyle = 'rgba(20,23,28,0.68)';
    g.fillRect(x, y, 2 + rnd() * 7, 1 + rnd() * 3);
  }
  return makeDataTex(c, true);
}

// Rain Glass (256x256 albedo only — super crisp & zero extra normal-sample shader cost!)
function makeRainGlassTexture() {
  const S = 256;
  const { c, g } = makeCanvas(S, S);
  g.clearRect(0, 0, S, S);
  for (let i = 0; i < 36; i++) {
    let x = rnd() * S, y = rnd() * S;
    const len = 28 + rnd() * 84;
    for (let k = 0; k < len; k += 2.2) {
      x += Math.sin(k * 0.12 + i) * 0.35;
      const t = k / len;
      g.fillStyle = `rgba(180,238,255,${0.08 + t * 0.18})`;
      g.fillRect(x, y + k, 1.3 + t * 0.8, 2.6);
    }
    g.fillStyle = 'rgba(255,220,180,0.34)';
    g.beginPath(); g.arc(x, y + len + 1, 2.2, 0, Math.PI * 2); g.fill();
  }
  for (let i = 0; i < 140; i++) {
    g.fillStyle = `rgba(195,240,255,${0.12 + rnd() * 0.18})`;
    g.beginPath(); g.arc(rnd() * S, rnd() * S, 0.9 + rnd() * 1.4, 0, Math.PI * 2); g.fill();
  }
  const t = makeDataTex(c, true, true);
  t.repeat.set(3, 1.6);
  return t;
}

// Cyberpunk Tower Atlas (256x512 map + emissive)
function makeTowerAtlasTextures() {
  const W = 256, Hh = 512;
  const { c, g } = makeCanvas(W, Hh);
  const { c: ec, g: eg } = makeCanvas(W, Hh);
  g.fillStyle = '#141a28'; g.fillRect(0, 0, W, Hh);
  eg.fillStyle = '#000'; eg.fillRect(0, 0, W, Hh);

  const cols = 16, rows = 64, cw = W / cols, ch = Hh / rows;
  for (let r = 0; r < rows; r++) {
    if (r % 16 === 0) { g.fillStyle = '#0d121c'; g.fillRect(0, r * ch, W, ch); continue; }
    if (r % 20 === 10 && rnd() < 0.72) {
      const bc = rnd() < 0.4 ? CY : rnd() < 0.7 ? MAG : rnd() < 0.9 ? YEL : ACC;
      eg.fillStyle = bc; eg.fillRect(0, r * ch + 2, W, 2.5);
      g.fillStyle = bc; g.fillRect(0, r * ch + 2, W, 2.5);
    }
    if (rnd() > 0.84) continue;
    const rowTemp = rnd();
    for (let col = 0; col < cols; col++) {
      const x = col * cw + 2, y = r * ch + 1.5, ww = cw - 4, wh = ch - 3;
      g.fillStyle = '#182235'; g.fillRect(x, y, ww, wh);
      if (rnd() > 0.45) continue;
      const p = rnd();
      const tint = rowTemp < 0.35
        ? (p < 0.65 ? '#ffad4d' : '#ffe0a6')
        : p < 0.34 ? '#00e8ff' : p < 0.56 ? '#ff9d3b' : p < 0.76 ? '#ffd88f' : p < 0.92 ? '#ff2a85' : '#fcee0a';
      eg.globalAlpha = 0.45 + rnd() * 0.55;
      eg.fillStyle = tint; eg.fillRect(x, y, ww, wh);
      g.globalAlpha = 0.55; g.fillStyle = tint; g.fillRect(x, y, ww, wh);
    }
    eg.globalAlpha = 1; g.globalAlpha = 1;
  }
  return { map: makeDataTex(c, true), emissive: makeDataTex(ec, true) };
}

function makeEyeTexture() {
  const { c, g } = makeCanvas(256, 256);
  const scl = g.createRadialGradient(128, 128, 18, 128, 128, 128);
  scl.addColorStop(0, '#f3efe6'); scl.addColorStop(0.75, '#e2dbd0'); scl.addColorStop(1, '#afa497');
  g.fillStyle = scl; g.fillRect(0, 0, 256, 256);
  // Iris centered on +Z pole of sphere UV (u = 0.25 or facing front, handled by sphere rotation)
  const iris = g.createRadialGradient(128, 128, 10, 128, 128, 44);
  iris.addColorStop(0, '#10242c'); iris.addColorStop(0.55, '#1e6e7a'); iris.addColorStop(0.92, '#2ec4d4'); iris.addColorStop(1, '#0c1c22');
  g.fillStyle = iris; g.beginPath(); g.arc(128, 128, 44, 0, Math.PI * 2); g.fill();
  g.strokeStyle = 'rgba(0,240,255,0.45)'; g.lineWidth = 2;
  for (let i = 0; i < 20; i++) {
    const a = (i / 20) * Math.PI * 2;
    g.beginPath(); g.moveTo(128 + Math.cos(a) * 18, 128 + Math.sin(a) * 18); g.lineTo(128 + Math.cos(a) * 41, 128 + Math.sin(a) * 41); g.stroke();
  }
  g.fillStyle = '#080a0f'; g.beginPath(); g.arc(128, 128, 17, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#fff9f0'; g.beginPath(); g.arc(116, 114, 6, 0, Math.PI * 2); g.fill();
  g.fillStyle = 'rgba(200,245,255,0.65)'; g.beginPath(); g.arc(138, 140, 3, 0, Math.PI * 2); g.fill();
  return makeDataTex(c, true, false);
}

function makeButtonTex(label, accentHex, darkBg = '#141a26') {
  const { c, g } = makeCanvas(128, 128);
  g.fillStyle = darkBg; g.fillRect(0, 0, 128, 128);
  // Subtle micro-knurl grain for tactile ABS/rubber cap feel
  for (let i = 0; i < 260; i++) {
    const v = 18 + ((rnd() * 24) | 0);
    g.fillStyle = `rgba(${v},${v + 4},${v + 8},0.28)`;
    g.fillRect(rnd() * 128, rnd() * 128, 3, 3);
  }
  // Fingertip center wear polish
  const wear = g.createRadialGradient(64, 64, 6, 64, 64, 54);
  wear.addColorStop(0, 'rgba(255,255,255,0.12)'); wear.addColorStop(1, 'rgba(0,0,0,0.32)');
  g.fillStyle = wear; g.fillRect(0, 0, 128, 128);
  g.strokeStyle = accentHex; g.lineWidth = 7; g.strokeRect(8, 8, 112, 112);
  g.fillStyle = accentHex;
  g.font = `700 ${label.length > 5 ? 21 : 26}px ${M}`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(label, 64, 66);
  return makeDataTex(c, true, false);
}

function makeBusinessCardTex() {
  const { c, g } = makeCanvas(256, 148);
  g.fillStyle = '#efe9dc'; g.fillRect(0, 0, 256, 148);
  g.fillStyle = '#111622'; g.fillRect(0, 0, 16, 148);
  g.fillStyle = ACC; g.fillRect(16, 0, 240, 10);
  g.fillStyle = '#121620'; g.font = `700 22px ${H}`; g.fillText('FOSTER BRIGHT', 28, 44);
  g.fillStyle = '#404856'; g.font = `600 11px ${M}`; g.fillText('SWE // GAME SYSTEMS', 28, 66);
  g.fillStyle = '#1e2430'; g.font = `10px ${M}`; g.fillText('fosterbright18@gmail.com', 28, 104);
  g.fillText('South Pasadena, CA', 28, 122);
  // Crisp mini QR-style glyph
  g.fillStyle = '#121620';
  for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) if ((x + y * 3) % 2 === 0 || (x === 0 && y === 0) || (x === 4 && y === 0)) g.fillRect(198 + x * 8, 88 + y * 8, 6, 6);
  return makeDataTex(c, true, false);
}

function makeBinStencilTex(label, accentHex) {
  const { c, g } = makeCanvas(192, 256);
  g.fillStyle = '#252c38'; g.fillRect(0, 0, 192, 256);
  for (let i = 0; i < 180; i++) {
    const v = 28 + ((rnd() * 24) | 0);
    g.fillStyle = `rgba(${v},${v + 4},${v + 8},0.28)`;
    g.fillRect(rnd() * 192, rnd() * 256, 3, 2);
  }
  g.fillStyle = accentHex; g.fillRect(0, 32, 192, 18);
  g.fillStyle = '#11151d'; g.font = `700 16px ${M}`; g.textAlign = 'center';
  g.fillText(label, 96, 46);
  g.strokeStyle = accentHex; g.lineWidth = 4; g.strokeRect(42, 76, 108, 108);
  // Simple recycle / waste icon
  g.fillStyle = accentHex;
  if (label === 'RECYCLE') {
    g.beginPath(); g.moveTo(96, 94); g.lineTo(126, 152); g.lineTo(66, 152); g.closePath(); g.stroke();
  } else {
    g.fillRect(72, 102, 48, 62); g.fillStyle = '#252c38'; g.fillRect(82, 114, 6, 38); g.fillRect(104, 114, 6, 38);
  }
  g.fillStyle = '#9aa8bd'; g.font = `600 11px ${M}`;
  g.fillText('NO DRONES', 96, 224);
  return makeDataTex(c, true, false);
}

function makeCoffeeFaceTex() {
  const { c, g } = makeCanvas(160, 220);
  g.fillStyle = '#2a323e'; g.fillRect(0, 0, 160, 220);
  g.fillStyle = '#181e28'; g.fillRect(12, 16, 136, 42);
  g.fillStyle = CY; g.font = `700 14px ${M}`; g.fillText('BREW // 93C', 22, 42);
  // Analog pressure gauge
  g.strokeStyle = '#d4dceb'; g.lineWidth = 3; g.beginPath(); g.arc(46, 102, 22, 0, Math.PI * 2); g.stroke();
  g.strokeStyle = ACC; g.beginPath(); g.moveTo(46, 102); g.lineTo(60, 90); g.stroke();
  // Illuminated brew button graphic
  g.fillStyle = ACC; g.fillRect(92, 84, 48, 34);
  g.fillStyle = '#120a04'; g.font = `700 12px ${M}`; g.fillText('BREW', 100, 106);
  g.fillStyle = '#11151d'; g.fillRect(18, 150, 124, 52);
  g.fillStyle = '#485466'; for (let x = 24; x < 138; x += 12) g.fillRect(x, 156, 6, 40);
  return makeDataTex(c, true, false);
}

function makePrinterLcdTex() {
  const { c, g } = makeCanvas(160, 80);
  g.fillStyle = '#0b1824'; g.fillRect(0, 0, 160, 80);
  g.fillStyle = '#00f0ff'; g.font = `700 14px ${M}`; g.fillText('READY // LETTER', 12, 32);
  g.fillStyle = YEL; g.font = `600 12px ${M}`; g.fillText('1-PAGE RESUME', 12, 56);
  return makeDataTex(c, true, false);
}

function makeResumeSheetTex() {
  const { c, g } = makeCanvas(128, 164);
  g.fillStyle = '#f4f0e8'; g.fillRect(0, 0, 128, 164);
  g.fillStyle = '#11151d'; g.fillRect(14, 14, 100, 9);
  g.fillStyle = '#5a6270'; g.fillRect(28, 28, 72, 4);
  for (let y = 44; y < 146; y += 9) {
    g.fillStyle = y % 36 === 8 ? '#1e2430' : '#858d9c';
    g.fillRect(14, y, y % 36 === 8 ? 52 : (64 + ((y * 17) % 36)), 3);
  }
  return makeDataTex(c, true, false);
}

function makeCupTex() {
  const { c, g } = makeCanvas(256, 128);
  g.fillStyle = '#efeae0'; g.fillRect(0, 0, 256, 128);
  // Corrugated kraft sleeve band
  g.fillStyle = '#8b6340'; g.fillRect(0, 34, 256, 56);
  g.fillStyle = '#6f4c2e'; for (let x = 0; x < 256; x += 8) g.fillRect(x, 34, 2, 56);
  g.fillStyle = '#11151d'; g.font = `700 15px ${H}`; g.fillText('FOSTER // AFTER DARK', 26, 68);
  g.fillStyle = ACC; g.fillRect(0, 32, 256, 4); g.fillRect(0, 88, 256, 4);
  return makeDataTex(c, true, false);
}

function makeFloorMatTex() {
  const { c, g } = makeCanvas(256, 128);
  g.fillStyle = '#151922'; g.fillRect(0, 0, 256, 128);
  g.strokeStyle = '#252d3c'; g.lineWidth = 4;
  for (let x = 16; x < 248; x += 16) { g.beginPath(); g.moveTo(x, 12); g.lineTo(x, 116); g.stroke(); }
  g.strokeStyle = YEL; g.lineWidth = 5; g.strokeRect(5, 5, 246, 118);
  return makeDataTex(c, true, false);
}

function makeStickyNoteTex(line1, line2, bg = '#fcee4a') {
  const { c, g } = makeCanvas(128, 128);
  g.fillStyle = bg; g.fillRect(0, 0, 128, 128);
  g.fillStyle = 'rgba(0,0,0,0.08)'; g.fillRect(0, 0, 128, 18);
  g.fillStyle = '#181a20'; g.font = `700 17px ${H}`;
  g.fillText(line1, 12, 54); g.fillText(line2, 12, 82);
  return makeDataTex(c, true, false);
}

// Soft radial gradient texture used for BOTH zero-pass floor bounce decals & contact shadows & steam plumes!
function makeRadialTex(innerRGBA, midRGBA, outerRGBA = 'rgba(0,0,0,0)') {
  const { c, g } = makeCanvas(128, 128);
  const grd = g.createRadialGradient(64, 64, 2, 64, 64, 62);
  grd.addColorStop(0, innerRGBA);
  grd.addColorStop(0.45, midRGBA);
  grd.addColorStop(1, outerRGBA);
  g.fillStyle = grd; g.fillRect(0, 0, 128, 128);
  return makeDataTex(c, true, false);
}

/* =========================================================================
   2. LIGHTWEIGHT SHADERS & PMREM ENVIRONMENT
   ========================================================================= */
function createNightSkyDome() {
  return new THREE.Mesh(
    new THREE.SphereGeometry(225, 20, 14),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uZenith:  { value: new THREE.Color(0x0c1324) },
        uMid:     { value: new THREE.Color(0x162138) },
        uHorizon: { value: new THREE.Color(0x2c2032) },
        uGlowCol: { value: new THREE.Color(0xff5e2b) },
        uCyanCol: { value: new THREE.Color(0x00c8e0) }
      },
      vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `
        uniform vec3 uZenith, uMid, uHorizon, uGlowCol, uCyanCol;
        varying vec3 vDir;
        void main(){
          float h = clamp(vDir.y, -0.25, 1.0);
          vec3 col = mix(uHorizon, uMid, smoothstep(-0.08, 0.25, h));
          col = mix(col, uZenith, smoothstep(0.22, 0.85, h));
          float band = exp(-abs(h - 0.02) * 7.5);
          col += mix(uCyanCol * 0.22, uGlowCol * 0.26, smoothstep(-0.4, 0.9, vDir.x)) * band;
          gl_FragColor = vec4(col, 1.0);
        }`
    })
  );
}

function createVolumetricShaftMat(colHex, intensity = 0.20) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: { uColor: { value: new THREE.Color(colHex) }, uIntensity: { value: intensity } },
    vertexShader: `
      varying vec2 vUv; varying float vFres;
      void main(){
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vec3 n = normalize(mat3(modelMatrix) * normal);
        vec3 vd = normalize(cameraPosition - wp.xyz);
        vFres = pow(abs(dot(n, vd)), 2.2);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: `
      uniform vec3 uColor; uniform float uIntensity;
      varying vec2 vUv; varying float vFres;
      void main(){
        float a = vFres * smoothstep(0.0, 0.28, vUv.y) * smoothstep(1.0, 0.14, vUv.y) * uIntensity;
        gl_FragColor = vec4(uColor * a, a);
      }`
  });
}

function buildNightCityEnv(renderer) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x111a2c);
  const lobeGeo = new THREE.PlaneGeometry(1, 1);
  const lobe = (w, h, color, px, py, pz, rx = 0, ry = 0) => {
    const m = new THREE.Mesh(lobeGeo, new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }));
    m.scale.set(w, h, 1);
    m.position.set(px, py, pz);
    m.rotation.set(rx, ry, 0);
    envScene.add(m);
  };
  lobe(18, 18, new THREE.Color(0.32, 0.54, 0.75), 0, 12, 0, Math.PI / 2, 0);
  lobe(14, 3, new THREE.Color(1.25, 0.86, 0.42), 0, 9.5, -5, Math.PI / 2, 0);
  lobe(14, 3, new THREE.Color(0.22, 1.18, 1.28), 0, 9.5, 5, Math.PI / 2, 0);
  lobe(16, 6, new THREE.Color(1.38, 0.22, 0.72), -13, 2, -2, 0, Math.PI / 2);
  lobe(18, 6, new THREE.Color(0.18, 1.22, 1.40), 13, 2.5, -2, 0, -Math.PI / 2);
  lobe(16, 5, new THREE.Color(1.25, 0.56, 0.16), 0, 1.5, -14, 0, 0);
  lobe(14, 4, new THREE.Color(1.15, 1.02, 0.14), 6, 3, 14, 0, Math.PI);
  lobe(24, 24, new THREE.Color(0.05, 0.08, 0.13), 0, -10, 0, -Math.PI / 2, 0);

  const envRT = pmrem.fromScene(envScene, 0.04);
  lobeGeo.dispose();
  envScene.children.forEach(c => c.material.dispose());
  pmrem.dispose();
  return envRT.texture;
}

/* =========================================================================
   3. SIGNAGE, PLAQUES, MEDIA BAYS & SURFBOARD
   ========================================================================= */
function sign(w, h, draw, x, y, z, ry = 0, emissiveBoost = false, fixedW = 0, fixedH = 0) {
  const cw = fixedW || Math.max(128, Math.round(w * U));
  const ch = fixedH || Math.max(128, Math.round(h * U));
  const { c, g } = makeCanvas(cw, ch);
  draw(g, cw, ch);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.anisotropy = maxAniso;
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(w, h),
    new THREE.MeshBasicMaterial({
      map: t, transparent: true,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      toneMapped: !emissiveBoost
    })
  );
  m.position.set(x, y, z);
  m.rotation.y = ry;
  scene.add(m);
  m.userData.g = g;
  m.userData.t = t;
  return m;
}

function measureLines(g, s, mw) {
  const out = []; let line = '';
  for (const w of String(s).split(' ')) {
    const t = line ? line + ' ' + w : w;
    if (g.measureText(t).width > mw && line) { out.push(line); line = w; }
    else line = t;
  }
  if (line) out.push(line);
  return out;
}

function plaque(x, y, z, ry, w, h, head, body, accent = ACC) {
  const bodyLines = [].concat(body);
  return sign(w, h, (g, cw, ch) => {
    const bg = g.createLinearGradient(0, 0, cw, ch);
    bg.addColorStop(0, '#121826'); bg.addColorStop(1, '#0c111c');
    g.fillStyle = bg; g.fillRect(0, 0, cw, ch);
    g.strokeStyle = 'rgba(200,230,245,0.20)'; g.lineWidth = 3;
    g.strokeRect(2, 2, cw - 4, ch - 4);
    g.fillStyle = accent;
    g.fillRect(0, 0, cw, 4);
    g.fillRect(0, ch - 5, cw * 0.36, 5);
    const padX = Math.round(U * 0.12), padTop = Math.round(U * 0.11), padBot = Math.round(U * 0.10);
    g.fillStyle = accent; g.fillRect(padX, padTop, Math.min(cw * 0.28, U * 0.44), Math.max(4, Math.round(U * 0.028)));
    g.textBaseline = 'top';
    const mw = cw - padX * 2, availH = ch - (padTop + Math.round(U * 0.08)) - padBot;
    let scale = 1.0, headRows = [], bodyGroups = [], headFs = 0, headLh = 0, bodyFs = 0, bodyLh = 0, gap = 0;
    for (let iter = 0; iter < 12; iter++) {
      headFs = Math.max(14, Math.round(U * 0.145 * scale));
      headLh = Math.round(headFs * 1.14);
      bodyFs = Math.max(12, Math.round(U * 0.080 * scale));
      bodyLh = Math.round(bodyFs * 1.32);
      gap = Math.round(bodyFs * 0.55);
      g.font = `700 ${headFs}px ${H}`; headRows = measureLines(g, head, mw);
      g.font = `${bodyFs}px ${M}`; bodyGroups = bodyLines.map(ln => ln === '' ? [''] : measureLines(g, ln, mw));
      const totalH = headRows.length * headLh + gap + bodyGroups.reduce((acc, rows) => acc + rows.length * bodyLh + Math.round(gap * 0.5), 0);
      if (totalH <= availH) break;
      scale *= 0.88;
    }
    let yy = padTop + Math.round(U * 0.085);
    g.fillStyle = '#f5f2e9'; g.font = `700 ${headFs}px ${H}`;
    for (const r of headRows) { g.fillText(r, padX, yy, mw); yy += headLh; }
    yy += gap;
    g.fillStyle = '#d0d7e2'; g.font = `${bodyFs}px ${M}`;
    for (const rows of bodyGroups) {
      for (const r of rows) { if (r) g.fillText(r, padX, yy, mw); yy += bodyLh; }
      yy += Math.round(gap * 0.5);
    }
  }, x, y, z, ry);
}

function neonLabel(text, x, y, z, ry, colHex = ACC, w = 2.6, h = 0.42, flickerList = null, bounceGroup = null, glowTex = null) {
  const m = sign(w, h, (g, cw, ch) => {
    g.clearRect(0, 0, cw, ch);
    g.fillStyle = colHex;
    g.font = `700 ${Math.round(ch * 0.64)}px ${H}`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(text, cw / 2, ch / 2 + 1, cw * 0.94);
    g.fillStyle = 'rgba(255,255,255,0.38)';
    g.fillText(text, cw / 2, ch / 2 + 1, cw * 0.94);
    g.fillStyle = colHex;
    g.fillRect(cw * 0.12, ch * 0.86, cw * 0.76, Math.max(3, ch * 0.05));
  }, x, y, z, ry, true);
  if (flickerList) flickerList.push(m);
  if (bounceGroup && glowTex) {
    const r = new THREE.Mesh(
      new THREE.PlaneGeometry(w * 1.35, 2.2),
      new THREE.MeshBasicMaterial({ map: glowTex, color: colHex, transparent: true, opacity: 0.14, blending: THREE.AdditiveBlending, depthWrite: false })
    );
    r.rotation.x = -Math.PI / 2;
    r.position.set(x, 0.012, z + (ry === 0 ? 1.1 : ry === Math.PI ? -1.1 : 0));
    bounceGroup.add(r);
  }
  return m;
}

function buildSurfboard(x, z, rotY, metalMaps) {
  const g = new THREE.Group(); g.position.set(x, 0, z); g.rotation.y = rotY; scene.add(g);
  const standMat = new THREE.MeshStandardMaterial({
    color: 0x3b4452, roughnessMap: metalMaps.rough, metalness: 0.82
  });
  const base = new THREE.Mesh(new THREE.BoxGeometry(0.65, 0.06, 0.48), standMat);
  base.position.set(0, 0.03, 0); base.castShadow = base.receiveShadow = true; g.add(base);
  for (const s of [-0.24, 0.24]) {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.85, 0.05), standMat);
    post.position.set(s, 0.45, -0.14); post.castShadow = true; g.add(post);
  }
  const { c: cv, g: ctx } = makeCanvas(256, 512);
  ctx.fillStyle = '#f2ede0'; ctx.fillRect(0, 0, 256, 512);
  ctx.fillStyle = CY; ctx.fillRect(0, 143, 256, 26);
  ctx.fillStyle = YEL; ctx.fillRect(0, 172, 256, 12);
  ctx.fillStyle = ACC; ctx.fillRect(0, 187, 256, 13);
  ctx.fillStyle = '#14171e'; ctx.fillRect(0, 202, 256, 7);
  ctx.fillStyle = '#6f4c2b'; ctx.fillRect(124, 0, 8, 512);
  ctx.fillStyle = '#181d25'; ctx.fillRect(62, 395, 132, 92);
  const boardMat = new THREE.MeshStandardMaterial({ map: makeDataTex(cv, true, false), roughness: 0.20, metalness: 0.12 });

  const shape = new THREE.Shape();
  shape.moveTo(0, 1.05);
  shape.bezierCurveTo(0.24, 0.85, 0.30, 0.30, 0.28, -0.25);
  shape.bezierCurveTo(0.25, -0.72, 0.16, -0.95, 0.11, -1.04);
  shape.lineTo(-0.11, -1.04);
  shape.bezierCurveTo(-0.16, -0.95, -0.25, -0.72, -0.28, -0.25);
  shape.bezierCurveTo(-0.30, 0.30, -0.24, 0.85, 0, 1.05);
  const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.045, bevelEnabled: true, bevelThickness: 0.018, bevelSize: 0.016, bevelSegments: 2 });
  geo.center();
  const pos = geo.attributes.position, uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i++) uv.setXY(i, (pos.getX(i) + 0.31) / 0.62, 1 - (pos.getY(i) + 1.08) / 2.16);
  const board = new THREE.Mesh(geo, boardMat);
  board.position.set(0, 1.12, 0.04); board.rotation.x = -0.14;
  board.castShadow = board.receiveShadow = true;
  g.add(board);

  const finMat = new THREE.MeshStandardMaterial({ color: 0x16191f, roughness: 0.32, metalness: 0.25 });
  const finGeo = new THREE.BoxGeometry(0.015, 0.15, 0.12);
  const fC = new THREE.Mesh(finGeo, finMat); fC.position.set(0, -0.82, -0.08); board.add(fC);
  const fL = new THREE.Mesh(finGeo, finMat); fL.position.set(-0.13, -0.68, -0.08); fL.rotation.y = 0.12; board.add(fL);
  const fR = new THREE.Mesh(finGeo, finMat); fR.position.set(0.13, -0.68, -0.08); fR.rotation.y = -0.12; board.add(fR);
  addBox(x - 0.42, z - 0.35, x + 0.42, z + 0.35);
  return board;
}

function addMediaBay(item, x, y, z, ry, w, h, idx = 0, vAniso = 8) {
  const isFinal = idx >= 2;
  const colHex = isFinal ? ACC : CY;
  const fx = Math.sin(ry), fz = Math.cos(ry);
  sBox(w + 0.22, h + 0.22, 0.08, 'steel', x - fx * 0.04, y, z - fz * 0.04, 0, ry, 0);
  sBox(w + 0.16, 0.034, 0.05, isFinal ? 'acc' : 'cyan', x + fx * 0.022, y + h / 2 + 0.085, z + fz * 0.022, 0, ry, 0);

  const { c, g } = makeCanvas(640, 400);
  g.fillStyle = '#0d1320'; g.fillRect(0, 0, 640, 400);
  g.strokeStyle = colHex; g.lineWidth = 4; g.strokeRect(14, 14, 612, 372);
  g.fillStyle = colHex; g.font = `700 22px ${M}`; g.fillText(`[ ${item.slot || 'VIDEO SHOWCASE'} ]`, 36, 68);
  g.fillStyle = '#f5f2e9'; g.font = `700 32px ${H}`; g.fillText(item.title, 36, 124, 568);
  g.fillStyle = '#cdd6e4'; g.font = `600 18px ${M}`; g.fillText(item.subtitle, 36, 162, 568);
  g.fillStyle = '#b4bfd0'; g.font = `16px ${M}`; g.fillText('Press E to watch full-screen with audio', 36, 336);

  // toneMapped: false keeps video captures razor-crisp, true-color & un-washed under ACES Filmic!
  const screenMat = new THREE.MeshBasicMaterial({ map: makeDataTex(c, true, false), toneMapped: false });
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(w, h), screenMat);
  screen.position.set(x + fx * 0.042, y, z + fz * 0.042);
  screen.rotation.y = ry;
  scene.add(screen);

  if (item.type === 'image') {
    const img = new Image(); img.crossOrigin = 'anonymous';
    img.onload = () => {
      const tex = new THREE.Texture(img);
      tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = vAniso; tex.needsUpdate = true;
      screenMat.map = tex; screenMat.needsUpdate = true;
    };
    img.src = item.src;
  } else if (item.type === 'video') {
    const vid = document.createElement('video');
    vid.src = item.src; vid.muted = true; vid.loop = true; vid.playsInline = true; vid.preload = 'auto'; vid.crossOrigin = 'anonymous';
    vid.addEventListener('canplay', () => {
      vid.play().catch(() => {});
      // Preserve native video aspect ratio inside the bay so UI text never stretches
      if (vid.videoWidth > 0 && vid.videoHeight > 0) {
        const va = vid.videoWidth / vid.videoHeight, ba = w / h;
        if (va > ba) screen.scale.set(1, ba / va, 1);
        else screen.scale.set(va / ba, 1, 1);
      }
      const vtex = new THREE.VideoTexture(vid);
      vtex.colorSpace = THREE.SRGBColorSpace;
      vtex.minFilter = THREE.LinearFilter;
      vtex.magFilter = THREE.LinearFilter;
      vtex.generateMipmaps = false;
      vtex.anisotropy = vAniso;
      screenMat.map = vtex;
      screenMat.needsUpdate = true;
    }, { once: true });
    vid.load();
  }

  plaque(x + fx * 0.02, y - h / 2 - 0.44, z + fz * 0.02, ry, w, 0.56, item.title, item.subtitle + '  //  Press E to watch with audio', isFinal ? ACC : CY);
  act(screen, `Watch ${item.title} (full-screen video)`, () => hooks.media(item));
}

export async function build(sc, hk, step, renderer) {
  scene = sc; hooks = hk;
  list.length = 0; clearCollision();
  // Cap anisotropy at 4 on world tiling; allow up to 8 on hero video bays for crisp UI text
  const rawMaxAniso = renderer ? renderer.capabilities.getMaxAnisotropy() : 4;
  maxAniso = Math.min(4, rawMaxAniso);
  const videoAniso = Math.min(8, rawMaxAniso);

  scene.background = new THREE.Color(0x101829);
  scene.fog = new THREE.FogExp2(0x141d30, 0.0085);
  scene.add(createNightSkyDome());

  const cityEnvMap = renderer ? buildNightCityEnv(renderer) : null;
  if (cityEnvMap) scene.environment = cityEnvMap;

  await step('Atmosphere & IBL');

  const floorTex = makeWetFloorTextures();
  const wallTex = makeWallTextures();
  const metalMaps = makeBrushedMetalTextures();
  const deckTex = makeDeckGrateTextures();
  const rainGlassTex = makeRainGlassTexture();
  const hazardTex = makeHazardTexture();
  const towerTex = makeTowerAtlasTextures();
  const glowTex = makeRadialTex('rgba(255,255,255,0.65)', 'rgba(255,255,255,0.22)');
  const shadowTex = makeRadialTex('rgba(0,0,0,0.48)', 'rgba(0,0,0,0.18)');
  const steamTex = makeRadialTex('rgba(215,235,248,0.58)', 'rgba(170,205,228,0.22)');
  const cardTex = makeBusinessCardTex();
  const trashTex = makeBinStencilTex('TRASH', '#e6c218');
  const recycleTex = makeBinStencilTex('RECYCLE', '#00f0ff');
  const coffeeFaceTex = makeCoffeeFaceTex();
  const printerLcdTex = makePrinterLcdTex();
  const resumeSheetTex = makeResumeSheetTex();
  const cupTex = makeCupTex();
  const floorMatTex = makeFloorMatTex();
  const plantLeafMat = new THREE.MeshStandardMaterial({ color: 0x2a6646, roughness: 0.62, metalness: 0.04, side: THREE.DoubleSide });
  const soilMat = new THREE.MeshLambertMaterial({ color: 0x221912 });
  const binRimMat = new THREE.MeshStandardMaterial({ color: 0x151922, roughness: 0.48, metalness: 0.62 });
  const binBodyTrashMat = new THREE.MeshStandardMaterial({ map: trashTex, roughness: 0.52, metalness: 0.52 });
  const binBodyRecycleMat = new THREE.MeshStandardMaterial({ map: recycleTex, roughness: 0.52, metalness: 0.52 });
  const chairFabricMat = new THREE.MeshStandardMaterial({ color: 0x202736, roughness: 0.85, metalness: 0.05 });

  // Interactive prop registries & Coffee -> Drink -> Toss FSM
  const pressables = [];
  const trashBins = [];
  const chairs = [];
  const clocks = [];
  let coffeeState = 'EMPTY'; // EMPTY | BREWING | FULL | EMPTY_CUP | THROWING
  let coffeeSips = 0, sipAnim = 0, brewAnim = 0, cupsTossed = 0, coffeeCam = null;
  let cupView = null, cupSteam = null, cupLid = null, thrownCup = null, carafeFill = null;
  const throwP0 = new THREE.Vector3(), throwP1 = new THREE.Vector3(), throwPos = new THREE.Vector3();
  let throwT = 0, throwDur = 0.55, throwBin = null;

  function buildCupMesh(isView = false) {
    const g = new THREE.Group();
    const cupMat = new THREE.MeshStandardMaterial({ map: cupTex, roughness: 0.72, metalness: 0.04 });
    const lidMat = new THREE.MeshStandardMaterial({ color: 0x181c24, roughness: 0.48, metalness: 0.12 });
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.030, 0.125, 14), cupMat);
    body.position.y = 0.062; g.add(body);
    const lid = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.044, 0.014, 14), lidMat);
    lid.position.y = 0.128; g.add(lid);
    if (isView) {
      const s = new THREE.Mesh(new THREE.PlaneGeometry(0.07, 0.07), new THREE.MeshBasicMaterial({ map: steamTex, color: 0xeaf4fa, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide }));
      s.position.set(0, 0.18, 0); g.add(s);
      cupSteam = s; cupLid = lid;
    }
    return g;
  }

  function attachViewmodel(cam) {
    coffeeCam = cam;
    cupView = buildCupMesh(true);
    cupView.visible = false;
    cupView.position.set(0.24, -0.22, -0.44);
    cupView.rotation.set(0.08, -0.35, 0.04);
    cam.add(cupView);
  }

  function sipCoffee() {
    if (coffeeState === 'FULL') {
      coffeeSips--;
      sipAnim = 0.65;
      audio.sipCoffee();
      if (coffeeSips <= 0) {
        coffeeState = 'EMPTY_CUP';
        if (cupSteam) cupSteam.visible = false;
        if (cupLid) cupLid.rotation.z = 0.22;
        hooks.toast('Finished! Find a TRASH / RECYCLE bin and press E to toss it.');
      } else {
        hooks.toast(`Sip ${3 - coffeeSips}/3 — Caffeine boost! (${coffeeSips} left)`);
      }
      return true;
    }
    if (coffeeState === 'EMPTY_CUP') {
      hooks.toast('Cup is empty — press E on any trash bin to toss it.');
      return true;
    }
    return false;
  }

  function getCupHud() {
    if (coffeeState === 'BREWING') return 'Brewing coffee...';
    if (coffeeState === 'FULL') return `[Q] Sip coffee (${coffeeSips} left)  ·  [E] on bin to toss`;
    if (coffeeState === 'EMPTY_CUP') return 'Empty cup  ·  Press [E] on any trash bin to toss';
    return null;
  }

  function throwCupIntoBin(bin) {
    if (!coffeeCam || !cupView) return;
    audio.trashThrow();
    coffeeState = 'THROWING';
    cupView.getWorldPosition(throwP0);
    throwP1.set(bin.x, 0.72, bin.z);
    throwT = 0; throwBin = bin;
    cupView.visible = false;
    if (!thrownCup) {
      thrownCup = buildCupMesh(false);
      scene.add(thrownCup);
    }
    thrownCup.visible = true;
    thrownCup.position.copy(throwP0);
  }

  function addTactileButton(w, h, d, label, accentHex, x, y, z, ry = 0, pressAxis = 'y', onPress = () => {}, tooltip = 'Press button') {
    const grp = new THREE.Group();
    grp.position.set(x, y, z); grp.rotation.y = ry;
    scene.add(grp);
    // Beveled brushed-steel bezel collar
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(w + 0.052, d * 0.55, h + 0.052), mat.steel);
    bezel.castShadow = bezel.receiveShadow = true;
    grp.add(bezel);
    // Clean matte/translucent side ABS plastic + textured top legend cap ONLY on +Y face (index 2)!
    const sideMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(accentHex).multiplyScalar(0.55),
      emissive: new THREE.Color(accentHex), emissiveIntensity: 0.24,
      roughness: 0.34, metalness: 0.16
    });
    const topMat = new THREE.MeshStandardMaterial({
      map: makeButtonTex(label, accentHex),
      emissive: new THREE.Color(accentHex), emissiveIntensity: 0.28,
      roughness: 0.32, metalness: 0.12
    });
    const cap = new THREE.Mesh(
      new THREE.BoxGeometry(w, d, h),
      [sideMat, sideMat, topMat, sideMat, sideMat, sideMat]
    );
    const restY = d * 0.42;
    cap.position.y = restY;
    cap.castShadow = true;
    grp.add(cap);
    const pState = { cap, capMat: topMat, sideMat, restY, dip: 0, pressAxis, flash: 0 };
    pressables.push(pState);
    const trigger = () => {
      pState.dip = 1.0; pState.flash = 1.0;
      audio.click();
      onPress();
    };
    act(cap, tooltip, trigger);
    return cap;
  }

  function addTrashBin(x, z, ry = 0, kind = 'TRASH') {
    const g = new THREE.Group();
    g.position.set(x, 0, z); g.rotation.y = ry;
    scene.add(g);
    const bMat = kind === 'RECYCLE' ? binBodyRecycleMat : binBodyTrashMat;
    const body = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.72, 0.34), bMat);
    body.position.y = 0.36; body.castShadow = body.receiveShadow = true; g.add(body);
    // Recessed dark base plinth & interior rim + liner bag lip
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.05, 0.37), binRimMat);
    plinth.position.y = 0.025; g.add(plinth);
    const rim = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.07, 0.38), binRimMat);
    rim.position.y = 0.73; rim.castShadow = true; g.add(rim);
    const liner = new THREE.Mesh(new THREE.BoxGeometry(0.39, 0.05, 0.31), new THREE.MeshLambertMaterial({ color: 0x0d1016 }));
    liner.position.y = 0.715; g.add(liner);
    // Hinged spring-damped swing-flap lid
    const lidPivot = new THREE.Group();
    lidPivot.position.set(0, 0.77, -0.14);
    const flap = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.026, 0.28), mat.steel);
    flap.position.set(0, 0, 0.14); flap.castShadow = true; lidPivot.add(flap);
    const handle = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.025, 0.028), kind === 'RECYCLE' ? mat.cyan : mat.yellow);
    handle.position.set(0, 0.022, 0.24); lidPivot.add(handle);
    g.add(lidPivot);
    addContactShadow(x, z, 0.92, 0.85, 0.56);
    addBox(x - 0.24, z - 0.21, x + 0.24, z + 0.21);

    const binObj = { x, z, lidPivot, angle: 0, vel: 0 };
    trashBins.push(binObj);
    const onUse = () => {
      if (coffeeState === 'FULL' || coffeeState === 'EMPTY_CUP') {
        throwCupIntoBin(binObj);
      } else {
        binObj.vel = -5.5;
        audio.trashThrow();
        hooks.toast(kind === 'RECYCLE' ? 'Recycle bin — brew coffee in Contact Office first!' : 'Trash bin — grab coffee in Contact Office to toss the cup here.');
      }
    };
    act(body, `${kind} bin — Press E to toss cup`, onUse);
    act(flap, `${kind} bin — Press E to toss cup`, onUse);
  }

  function addChair(x, z, ry = 0) {
    const g = new THREE.Group();
    g.position.set(x, 0, z); g.rotation.y = ry;
    scene.add(g);
    // 5-star caster base
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.032, 0.28), mat.steel);
      spoke.position.set(Math.sin(a) * 0.14, 0.055, Math.cos(a) * 0.14);
      spoke.rotation.y = a; g.add(spoke);
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.026, 6), mat.dark);
      wheel.position.set(Math.sin(a) * 0.26, 0.026, Math.cos(a) * 0.26);
      wheel.rotation.z = Math.PI / 2; g.add(wheel);
    }
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.038, 0.36, 8), mat.steel);
    stem.position.y = 0.25; g.add(stem);
    const seatWrap = new THREE.Group();
    seatWrap.position.y = 0.44; g.add(seatWrap);
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.065, 0.44), chairFabricMat);
    seat.castShadow = seat.receiveShadow = true; seatWrap.add(seat);
    const back = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.56, 0.055), chairFabricMat);
    back.position.set(0, 0.31, -0.20); back.rotation.x = -0.10; back.castShadow = true; seatWrap.add(back);
    for (const sx of [-0.23, 0.23]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.22, 0.035), mat.steel);
      post.position.set(sx, 0.13, -0.02); seatWrap.add(post);
      const pad = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.025, 0.22), mat.dark);
      pad.position.set(sx, 0.24, 0.02); seatWrap.add(pad);
    }
    addContactShadow(x, z, 0.92, 0.92, 0.52);
    addBox(x - 0.28, z - 0.28, x + 0.28, z + 0.28);
    const chObj = { seatWrap, vel: 0 };
    chairs.push(chObj);
    act(seat, 'Spin studio chair', () => { chObj.vel = 6.2; audio.chairSpin(); });
    act(back, 'Spin studio chair', () => { chObj.vel = -5.4; audio.chairSpin(); });
  }

  function addPlanter(x, z) {
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.21, 0.52, 8), mat.dark);
    pot.position.set(x, 0.26, z); pot.castShadow = pot.receiveShadow = true; scene.add(pot);
    const soil = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.04, 8), soilMat);
    soil.position.set(x, 0.50, z); scene.add(soil);
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2 + 0.3;
      const pivot = new THREE.Group();
      pivot.position.set(x, 0.50, z);
      pivot.rotation.y = a;
      const leaf = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.54), plantLeafMat);
      leaf.position.set(0, 0.24, 0.12);
      leaf.rotation.x = 0.52 + (i % 3) * 0.14;
      leaf.castShadow = true;
      pivot.add(leaf);
      scene.add(pivot);
    }
    addContactShadow(x, z, 0.9, 0.9, 0.52);
    addBox(x - 0.3, z - 0.3, x + 0.3, z + 0.3);
  }

  function addFloorMat(x, z, w, d) {
    // Sit cleanly above floor bounce decals (y=0.011) so zero texture blending/bleed occurs
    const m = new THREE.Mesh(
      new THREE.BoxGeometry(w, 0.018, d),
      new THREE.MeshStandardMaterial({ map: floorMatTex, roughness: 0.92, metalness: 0.04, polygonOffset: true, polygonOffsetFactor: -1 })
    );
    m.position.set(x, 0.021, z); m.receiveShadow = true; scene.add(m);
  }

  // Recessed louvered wall vents + rare scurrying cyber-rats (ambient easter egg)
  const rats = [];
  const ratBodyMat = new THREE.MeshStandardMaterial({ color: 0x3b3836, roughness: 0.82, metalness: 0.06 });
  const ratTailMat = new THREE.MeshStandardMaterial({ color: 0x7a5c5c, roughness: 0.72, metalness: 0.02 });
  const ratEyeMat = new THREE.MeshBasicMaterial({ color: 0x0a0a0d });
  const ventSlitMat = new THREE.MeshBasicMaterial({ color: 0x07090d });

  function addWallVent(x, z, ry) {
    const g = new THREE.Group(); g.position.set(x, 0.22, z); g.rotation.y = ry; scene.add(g);
    const frame = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.28, 0.04), mat.steel); g.add(frame);
    const cavity = new THREE.Mesh(new THREE.PlaneGeometry(0.38, 0.20), ventSlitMat); cavity.position.z = 0.021; g.add(cavity);
    for (let i = -2; i <= 2; i++) {
      const slat = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.018, 0.02), mat.dark);
      slat.position.set(0, i * 0.04, 0.024); slat.rotation.x = 0.35; g.add(slat);
    }
  }

  function addRareRat(startX, startZ, endX, endZ, waitInit) {
    const g = new THREE.Group();
    // Low-poly sculpted rat silhouette (~80 tris): tapered body, snout, ears, glossy eyes, curved tail
    const body = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 6), ratBodyMat);
    body.scale.set(0.75, 0.62, 1.55); body.position.set(0, 0.036, 0); g.add(body);
    const head = new THREE.Mesh(new THREE.ConeGeometry(0.034, 0.075, 7), ratBodyMat);
    head.rotation.x = Math.PI / 2; head.position.set(0, 0.038, 0.10); g.add(head);
    for (const sx of [-0.022, 0.022]) {
      const ear = new THREE.Mesh(new THREE.SphereGeometry(0.013, 6, 5), ratTailMat);
      ear.scale.set(0.45, 1.0, 1.0); ear.position.set(sx, 0.062, 0.065); g.add(ear);
      const eye = new THREE.Mesh(new THREE.SphereGeometry(0.006, 5, 4), ratEyeMat);
      eye.position.set(sx * 0.85, 0.046, 0.095); g.add(eye);
    }
    const tailCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0.028, -0.075),
      new THREE.Vector3(0.02, 0.016, -0.145),
      new THREE.Vector3(-0.025, 0.010, -0.215)
    ]);
    g.add(new THREE.Mesh(new THREE.TubeGeometry(tailCurve, 6, 0.006, 4, false), ratTailMat));
    g.visible = false;
    scene.add(g);

    const rObj = {
      g, sx: startX, sz: startZ, ex: endX, ez: endZ,
      state: 'HIDDEN', timer: waitInit, t: 0, dur: 2.2
    };
    rObj.spook = () => {
      if (rObj.state === 'SCURRY' || rObj.state === 'PEEK') {
        rObj.state = 'HIDDEN'; rObj.timer = 18 + rnd() * 20; rObj.g.visible = false;
        hooks.toast('Whoa — a Night City rat darted back into the vent!');
      }
    };
    act(body, 'Spook rat back into vent', rObj.spook);
    rats.push(rObj);
  }

  function addDigitalClock(x, y, z, ry) {
    sBox(0.96, 0.34, 0.06, 'dark', x, y, z, 0, ry, 0);
    sBox(0.98, 0.024, 0.07, 'steel', x, y + 0.17, z, 0, ry, 0);
    const fx = Math.sin(ry) * 0.036, fz = Math.cos(ry) * 0.036;
    const mesh = sign(0.88, 0.26, () => {}, x + fx, y, z + fz, ry, true, 192, 64);
    const drawClock = () => {
      const g = mesh.userData.g, d = new Date();
      const hh = String(d.getHours()).padStart(2, '0'), mm = String(d.getMinutes()).padStart(2, '0'), ss = String(d.getSeconds()).padStart(2, '0');
      g.fillStyle = '#090e1a'; g.fillRect(0, 0, 192, 64);
      g.fillStyle = CY; g.font = `700 34px ${M}`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(`${hh}:${mm}:${ss}`, 96, 32);
      g.fillStyle = YEL; g.font = `700 8px ${M}`; g.fillText('LOCAL // SO. PASADENA', 96, 56);
      mesh.userData.t.needsUpdate = true;
    };
    drawClock();
    clocks.push(drawClock);
  }

  function addStickyNote(x, y, z, ry, l1, l2, col = '#fcee4a') {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(0.18, 0.18),
      new THREE.MeshBasicMaterial({ map: makeStickyNoteTex(l1, l2, col), polygonOffset: true, polygonOffsetFactor: -3 })
    );
    m.position.set(x, y, z); m.rotation.set(0, ry, (rnd() - 0.5) * 0.14);
    scene.add(m);
    act(m, 'Read sticky note', () => hooks.toast(`Note: "${l1} ${l2}"`));
  }

  function addBreakerBox(x, y, z, ry) {
    sBox(0.54, 0.72, 0.14, 'steel', x, y, z, 0, ry, 0);
    sBox(0.46, 0.62, 0.04, 'dark', x + Math.sin(ry) * 0.075, y, z + Math.cos(ry) * 0.075, 0, ry, 0);
    sBox(0.16, 0.05, 0.04, 'yellow', x + Math.sin(ry) * 0.095, y + 0.18, z + Math.cos(ry) * 0.095, 0, ry, 0);
  }

  function addFireExtinguisher(x, z) {
    const tank = new THREE.Mesh(new THREE.CylinderGeometry(0.10, 0.10, 0.52, 10), new THREE.MeshStandardMaterial({ color: 0xb82420, roughness: 0.38, metalness: 0.25 }));
    tank.position.set(x, 0.34, z); tank.castShadow = true; scene.add(tank);
    const nozzle = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.06, 0.05), mat.dark);
    nozzle.position.set(x + 0.03, 0.62, z); scene.add(nozzle);
    addContactShadow(x, z, 0.48, 0.48, 0.52);
    act(tank, 'Inspect fire extinguisher', () => hooks.toast('Safety check: Pressure OK. Ready for shader bugs.'));
  }

  function addHeadphonesStand(x, y, z, ry) {
    const g = new THREE.Group(); g.position.set(x, y, z); g.rotation.y = ry; scene.add(g);
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.08, 0.018, 10), mat.dark); base.position.y = 0.009; g.add(base);
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.26, 6), mat.steel); post.position.y = 0.14; g.add(post);
    const band = new THREE.Mesh(new THREE.TorusGeometry(0.075, 0.012, 6, 14, Math.PI), mat.dark); band.position.y = 0.22; g.add(band);
    for (const sx of [-0.075, 0.075]) {
      const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.036, 0.03, 10), mat.steel);
      cup.position.set(sx, 0.18, 0); cup.rotation.z = Math.PI / 2; g.add(cup);
    }
  }

  function addKeyboard(x, y, z, ry) {
    const g = new THREE.Group(); g.position.set(x, y, z); g.rotation.y = ry; scene.add(g);
    const kb = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.024, 0.16), mat.dark); kb.position.y = 0.012; g.add(kb);
    const keys = new THREE.Mesh(new THREE.BoxGeometry(0.41, 0.012, 0.12), mat.steel); keys.position.y = 0.026; g.add(keys);
    const strip = new THREE.Mesh(new THREE.BoxGeometry(0.40, 0.008, 0.01), mat.cyan); strip.position.set(0, 0.026, -0.068); g.add(strip);
    const mouse = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.025, 0.10), mat.dark); mouse.position.set(0.32, 0.013, 0.01); g.add(mouse);
  }

  // Lean PBR materials: opaque MeshStandardMaterial (zero clearcoat, zero full-screen alpha overdraw!)
  const mat = {
    wall: new THREE.MeshStandardMaterial({
      map: wallTex.map, normalMap: wallTex.normal, normalScale: new THREE.Vector2(0.85, 0.85),
      roughnessMap: wallTex.rough, metalnessMap: wallTex.metal, aoMap: wallTex.ao, aoMapIntensity: 0.72,
      roughness: 1.0, metalness: 1.0, envMapIntensity: 0.82
    }),
    steel: new THREE.MeshStandardMaterial({
      color: 0x455061, normalMap: metalMaps.normal, normalScale: new THREE.Vector2(0.22, 0.22),
      roughnessMap: metalMaps.rough, roughness: 0.9, metalness: 0.82, envMapIntensity: 0.85
    }),
    dark: new THREE.MeshStandardMaterial({
      color: 0x1e2532, roughnessMap: metalMaps.rough, roughness: 1.0, metalness: 0.45, envMapIntensity: 0.65
    }),
    trim: new THREE.MeshStandardMaterial({
      color: 0x2c3442, roughnessMap: metalMaps.rough, roughness: 0.95, metalness: 0.68, envMapIntensity: 0.72
    }),
    duct: new THREE.MeshStandardMaterial({
      color: 0x3b4656, roughnessMap: metalMaps.rough, roughness: 0.9, metalness: 0.72, envMapIntensity: 0.75
    }),
    desk: new THREE.MeshStandardMaterial({
      color: 0x2d3442, roughnessMap: metalMaps.rough, roughness: 1.0, metalness: 0.40, envMapIntensity: 0.68
    }),
    paper: new THREE.MeshLambertMaterial({ color: 0xebe4d4 }),
    black: new THREE.MeshStandardMaterial({ color: 0x151922, roughness: 0.52, metalness: 0.48, envMapIntensity: 0.65 }),
    neonHousing: new THREE.MeshLambertMaterial({ color: 0x11151d }),
    coreFacade: new THREE.MeshLambertMaterial({
      map: towerTex.map, emissiveMap: towerTex.emissive, emissive: new THREE.Color(0xffe0be), emissiveIntensity: 0.92,
      color: 0x263042
    }),
    acc:    new THREE.MeshBasicMaterial({ color: new THREE.Color(1.85, 0.52, 0.14), toneMapped: false }),
    amber:  new THREE.MeshBasicMaterial({ color: new THREE.Color(1.75, 1.08, 0.34), toneMapped: false }),
    yellow: new THREE.MeshBasicMaterial({ color: new THREE.Color(1.85, 1.72, 0.10), toneMapped: false }),
    cyan:   new THREE.MeshBasicMaterial({ color: new THREE.Color(0.08, 1.78, 1.92), toneMapped: false }),
    mag:    new THREE.MeshBasicMaterial({ color: new THREE.Color(1.85, 0.16, 0.78), toneMapped: false }),
    btnCyan: new THREE.MeshStandardMaterial({ color: 0x00d8e6, emissive: 0x008c99, emissiveIntensity: 0.72, roughness: 0.3, metalness: 0.2 }),
    btnAcc:  new THREE.MeshStandardMaterial({ color: 0xff6224, emissive: 0xa63408, emissiveIntensity: 0.72, roughness: 0.3, metalness: 0.2 }),
    btnMag:  new THREE.MeshStandardMaterial({ color: 0xe6297e, emissive: 0x8a1248, emissiveIntensity: 0.72, roughness: 0.3, metalness: 0.2 }),
    ceilPanel: new THREE.MeshBasicMaterial({ color: new THREE.Color(1.04, 1.02, 0.94) }),
    glass: new THREE.MeshStandardMaterial({
      color: 0xa6dae8, map: rainGlassTex, transparent: true, opacity: 0.28,
      roughness: 0.14, metalness: 0.18, envMapIntensity: 0.95, depthWrite: false, side: THREE.DoubleSide
    }),
    railing: new THREE.MeshStandardMaterial({
      color: 0x8adcf0, transparent: true, opacity: 0.22, roughness: 0.16, metalness: 0.24,
      envMapIntensity: 0.85, depthWrite: false, side: THREE.DoubleSide
    }),
    hazard: new THREE.MeshBasicMaterial({ map: hazardTex, transparent: true, opacity: 0.9, polygonOffset: true, polygonOffsetFactor: -1 }),
    deck: new THREE.MeshStandardMaterial({
      map: deckTex.map, normalMap: deckTex.normal, normalScale: new THREE.Vector2(0.95, 0.95),
      roughnessMap: deckTex.rough, roughness: 1.0, metalness: 0.78, envMapIntensity: 0.85
    }),
    floor: new THREE.MeshStandardMaterial({
      map: floorTex.map, normalMap: floorTex.normal, normalScale: new THREE.Vector2(0.55, 0.55),
      roughnessMap: floorTex.rough, aoMap: floorTex.ao, aoMapIntensity: 0.78,
      roughness: 1.0, metalness: 0.06, envMapIntensity: 0.62
    })
  };

  await step('Procedural PBR textures');

  /* =========================================================================
     LEAN LIGHTING BUDGET (1 Hemi + 1 Dir + 5 Room Points + 2 Baked Spots)
     No RectAreaLights (LTC) & no shader-recompiling .visible toggles!
     ========================================================================= */
  hemi = new THREE.HemisphereLight(0x7ccce6, 0x3b2c3e, 1.30);
  scene.add(hemi);

  const skyRim = new THREE.DirectionalLight(0x88d8ff, 1.05);
  skyRim.position.set(28, 22, -16);
  scene.add(skyRim);

  // Room-scoped PointLights (intensity smoothly gated by room zone — zero shader recompilation!)
  const roomLights = [];
  const addRoomLight = (room, x, y, z, col, baseInt, dist = 28) => {
    const l = new THREE.PointLight(col, baseInt, dist, 1.5);
    l.position.set(x, y, z);
    scene.add(l);
    roomLights.push({ room, l, baseInt });
    return l;
  };
  const shadowSpots = [];
  const addSpot = (x, y, z, tx, ty, tz, col, intensity, dist = 20, angle = 0.64) => {
    const sp = new THREE.SpotLight(col, intensity, dist, angle, 0.72, 1.45);
    sp.position.set(x, y, z);
    sp.target.position.set(tx, ty, tz);
    sp.castShadow = true;
    sp.shadow.mapSize.set(512, 512);
    sp.shadow.bias = -0.0006;
    sp.shadow.normalBias = 0.03;
    sp.shadow.camera.near = 1.0;
    sp.shadow.camera.far = dist;
    shadowSpots.push(sp);
    scene.add(sp, sp.target);
    return sp;
  };

  const anim = [];
  const flickers = [];
  const bounceGroup = new THREE.Group(); // Zero-pass fake neon floor reflections
  scene.add(bounceGroup);
  const contactGroup = new THREE.Group(); // Soft grounded contact shadows for all tiers
  scene.add(contactGroup);
  const steamGroup = new THREE.Group();
  scene.add(steamGroup);
  const shaftGroup = new THREE.Group();
  scene.add(shaftGroup);

  const addBounce = (x, z, w, d, colHex, opacity = 0.16) => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(w, d),
      new THREE.MeshBasicMaterial({ map: glowTex, color: colHex, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false })
    );
    m.rotation.x = -Math.PI / 2; m.position.set(x, 0.011, z);
    bounceGroup.add(m);
  };
  const addContactShadow = (x, z, w, d, opacity = 0.55) => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(w, d),
      new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, opacity, depthWrite: false })
    );
    m.rotation.x = -Math.PI / 2; m.position.set(x, 0.009, z);
    contactGroup.add(m);
  };
  const addShaft = (x, y, z, rTop, rBot, h, colorHex = 0xffaa44, intensity = 0.18) => {
    const c = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBot, h, 16, 1, true), createVolumetricShaftMat(colorHex, intensity));
    c.position.set(x, y - h / 2, z);
    shaftGroup.add(c);
  };
  const addHazard = (x, z, w, d, rot = 0) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), mat.hazard);
    m.rotation.x = -Math.PI / 2; m.rotation.z = rot; m.position.set(x, 0.015, z);
    scene.add(m);
  };

  const ledPos = [];
  function addCeiling(x0, x1, z0, z1, h, cyanTrim = false) {
    const w = x1 - x0, d = z1 - z0, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    sBox(w - 0.04, 0.16, d - 0.04, 'dark', cx, h + 0.08, cz);
    for (let z = z0 + 2; z < z1 - 0.5; z += 3.2) sBox(w - 0.2, 0.12, 0.16, 'trim', cx, h - 0.06, z);
    for (let z = z0 + 1.8; z < z1 - 1.2; z += 3.6) {
      const pw = Math.min(w * 0.56, 3.2);
      sBox(pw + 0.16, 0.05, 0.42, 'neonHousing', cx, h - 0.015, z);
      sBox(pw, 0.035, 0.32, 'ceilPanel', cx, h - 0.035, z);
      sBox(pw + 0.14, 0.028, 0.038, cyanTrim ? 'cyan' : 'amber', cx, h - 0.052, z + 0.22);
    }
    sBox(0.55, 0.32, Math.max(0.2, d - 0.4), 'duct', x0 + 0.7, h - 0.22, cz);
    sCyl(0.055, 0.055, Math.max(0.2, d - 0.4), 6, 'steel', x1 - 0.55, h - 0.18, cz, Math.PI / 2, 0, 0);
  }

  function addFloor(x0, x1, z0, z1, useDeck = false) {
    const w = x1 - x0, d = z1 - z0, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const g = new THREE.PlaneGeometry(w, d);
    const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * w / 2.2, uv.getY(i) * d / 2.2);
    const f = new THREE.Mesh(g, useDeck ? mat.deck : mat.floor);
    f.rotation.x = -Math.PI / 2;
    f.position.set(cx, 0, cz);
    f.receiveShadow = true;
    scene.add(f);
  }

  function addWindowWallX(x, z0, z1, h, winZ0, winZ1, wy0, wy1, colSide = 1, openPortal = false) {
    const T = 0.28, xx = x + colSide * T / 2;
    if (winZ0 > z0) sSolid(T, h, winZ0 - z0, 'wall', xx, h / 2, (z0 + winZ0) / 2);
    if (z1 > winZ1) sSolid(T, h, z1 - winZ1, 'wall', xx, h / 2, (winZ1 + z1) / 2);
    const span = winZ1 - winZ0, midZ = (winZ0 + winZ1) / 2;
    if (!openPortal) {
      if (wy0 > 0) sBox(T, wy0, span, 'wall', xx, wy0 / 2, midZ);
      if (h > wy1) sBox(T, h - wy1, span, 'wall', xx, wy1 + (h - wy1) / 2, midZ);
      addBox(xx - T / 2, winZ0, xx + T / 2, winZ1);
      sBox(T + 0.08, 0.1, span, 'steel', xx, wy0, midZ);
      sBox(T + 0.08, 0.1, span, 'steel', xx, wy1, midZ);
      const count = Math.max(2, Math.round(span / 3));
      for (let i = 0; i <= count; i++) sBox(T + 0.06, wy1 - wy0, 0.1, 'steel', xx, (wy0 + wy1) / 2, winZ0 + (span * i / count));
      const pane = new THREE.Mesh(new THREE.PlaneGeometry(span, wy1 - wy0), mat.glass);
      pane.position.set(x, (wy0 + wy1) / 2, midZ);
      pane.rotation.y = colSide > 0 ? -Math.PI / 2 : Math.PI / 2;
      scene.add(pane);
    } else {
      if (h > wy1) sBox(T, h - wy1, span, 'wall', xx, wy1 + (h - wy1) / 2, midZ);
      sBox(T + 0.08, 0.12, span, 'steel', xx, wy1, midZ);
      sBox(0.06, 0.04, span, 'cyan', x - 0.04, wy1 - 0.08, midZ);
    }
  }

  function addDoorWallZ(x0, x1, z, h, dir, neonMat = 'acc') {
    const w = x1 - x0, cx = (x0 + x1) / 2, T = 0.28, zz = z + dir * T / 2;
    const sw = (w - 3) / 2;
    sSolid(sw, h, T, 'wall', x0 + sw / 2, h / 2, zz);
    sSolid(sw, h, T, 'wall', x1 - sw / 2, h / 2, zz);
    sBox(3, h - 2.75, T, 'wall', cx, 2.75 + (h - 2.75) / 2, zz);
    // Keep doorframe steel strictly within its own room's Z slab so shared doorways never z-fight!
    const fz = z + dir * (T / 2 + 0.01);
    sBox(0.14, 2.75, T - 0.01, 'steel', cx - 1.5, 1.375, fz);
    sBox(0.14, 2.75, T - 0.01, 'steel', cx + 1.5, 1.375, fz);
    sBox(3.16, 0.14, T - 0.01, 'steel', cx, 2.75, fz);
    sBox(0.075, 2.68, 0.04, 'neonHousing', cx - 1.43, 1.35, z - dir * 0.018);
    sBox(0.075, 2.68, 0.04, 'neonHousing', cx + 1.43, 1.35, z - dir * 0.018);
    sBox(2.94, 0.075, 0.04, 'neonHousing', cx, 2.68, z - dir * 0.018);
    sBox(0.04, 2.65, 0.04, neonMat, cx - 1.43, 1.35, z - dir * 0.036);
    sBox(0.04, 2.65, 0.04, neonMat, cx + 1.43, 1.35, z - dir * 0.036);
    sBox(2.9, 0.04, 0.04, neonMat, cx, 2.68, z - dir * 0.036);
    addHazard(cx, z - dir * 0.22, 2.85, 0.34, 0);
  }

  function addBaseboards(x0, x1, z0, z1, skipEast = false, skipWest = false) {
    const cz = (z0 + z1) / 2, d = z1 - z0;
    if (!skipWest) { sBox(0.08, 0.14, d, 'trim', x0 + 0.04, 0.07, cz); sBox(0.028, 0.028, d, 'cyan', x0 + 0.088, 0.13, cz); }
    if (!skipEast) { sBox(0.08, 0.14, d, 'trim', x1 - 0.04, 0.07, cz); sBox(0.028, 0.028, d, 'mag', x1 - 0.088, 0.13, cz); }
  }

  function addServerRack(x, z, ry = 0) {
    sSolid(0.75, 2.25, 0.8, 'dark', x, 1.125, z);
    sBox(0.79, 0.08, 0.84, 'steel', x, 2.26, z);
    sBox(0.79, 0.08, 0.84, 'steel', x, 0.04, z);
    addContactShadow(x, z, 1.45, 1.45, 0.58);
    const fx = Math.sin(ry) * 0.42, fz = Math.cos(ry) * 0.42;
    const rx = Math.cos(ry), rz = -Math.sin(ry);
    for (let row = 0; row < 5; row++) {
      const y = 0.40 + row * 0.35;
      for (let col = -1; col <= 1; col++) {
        ledPos.push({ x: x + fx + rx * col * 0.18, y, z: z + fz + rz * col * 0.18, phase: rnd() * 6.28, kind: rnd() });
      }
    }
  }

  function addMonitor(x, y, z, ry = 0, label = 'SYS // OK') {
    const fx = Math.sin(ry), fz = Math.cos(ry);
    sBox(0.68, 0.42, 0.05, 'dark', x, y + 0.28, z, 0, ry, 0);
    sBox(0.12, 0.16, 0.06, 'steel', x - fx * 0.03, y + 0.08, z - fz * 0.03, 0, ry, 0);
    sBox(0.26, 0.022, 0.16, 'steel', x - fx * 0.015, y + 0.011, z - fz * 0.015, 0, ry, 0);
    sign(0.62, 0.36, (g, w, h) => {
      g.fillStyle = '#0c1522'; g.fillRect(0, 0, w, h);
      g.fillStyle = CY; g.font = `700 ${Math.round(h * 0.16)}px ${M}`; g.fillText(label, 12, 26);
      g.fillStyle = 'rgba(0,240,255,0.42)';
      for (let i = 0; i < 5; i++) g.fillRect(12, 42 + i * 16, 40 + ((i * 37) % (w - 70)), 7);
      g.fillStyle = YEL; g.fillRect(12, h - 20, w * 0.55, 6);
    }, x + fx * 0.034, y + 0.28, z + fz * 0.034, ry, false, 192, 112);
  }

  function addCableBundle(x, z, len, rotY = 0) {
    sCyl(0.03, 0.03, len, 5, 'black', x, 0.03, z, Math.PI / 2, 0, rotY);
  }

  /* =========================================================================
     0. CYBERPUNK CITY (Trimmed Instance Budgets for Laptop 60 FPS)
     ========================================================================= */
  const cityGroup = new THREE.Group();
  scene.add(cityGroup);

  const coreSections = [
    { x: 0, z: -5,   w: 10.6, d: 10.4 },
    { x: 0, z: -18,  w: 14.6, d: 16.4 },
    { x: 0, z: -28,  w: 6.4,  d: 4.4  },
    { x: 0, z: -41,  w: 22.6, d: 22.4 },
    { x: 0, z: -58,  w: 12.6, d: 12.4 },
    { x: 0, z: -69,  w: 8.6,  d: 10.4 }
  ];
  for (const s of coreSections) {
    const shaft = new THREE.Mesh(new THREE.BoxGeometry(s.w, 37.85, s.d), mat.coreFacade);
    shaft.position.set(s.x, -19.075, s.z);
    cityGroup.add(shaft);
    sBox(s.w + 0.35, 0.38, s.d + 0.35, 'steel', s.x, -0.34, s.z);
  }
  sBox(10.8, 0.25, 10.26, 'dark', 0, 5.22, -4.85);
  sBox(14.8, 0.25, 15.96, 'dark', 0, 5.22, -18);
  sBox(5.0,  0.25, 3.36,  'dark', 0, 3.62, -28);
  sBox(22.8, 0.28, 21.96, 'dark', 0, 6.42, -41);
  sBox(12.8, 0.25, 11.40, 'dark', 0, 4.72, -58);
  sBox(8.8,  0.25, 9.98,  'dark', 0, 4.02, -69.29);

  // 200 Skyline Towers (MeshLambertMaterial — ultra-cheap shading!)
  const towerMat = new THREE.MeshLambertMaterial({
    map: towerTex.map, emissiveMap: towerTex.emissive, emissive: new THREE.Color(0xffffff), emissiveIntensity: 1.35
  });
  const towerData = [], beacons = [];
  for (let i = 0; i < 200; i++) {
    const ring = i < 65 ? 0 : i < 135 ? 1 : 2;
    const distMin = ring === 0 ? 24 : ring === 1 ? 46 : 76;
    const distMax = ring === 0 ? 46 : ring === 1 ? 76 : 124;
    const ang = rnd() * Math.PI * 2;
    const rad = distMin + rnd() * (distMax - distMin);
    const tx = Math.cos(ang) * rad, tz = -38 + Math.sin(ang) * rad * 1.15;
    if (tx > -17 && tx < 22 && tz > -80 && tz < 8) continue;
    const w = (ring === 0 ? 6 : 8.5) + rnd() * (ring === 0 ? 6 : 12);
    const d = (ring === 0 ? 6 : 8.5) + rnd() * (ring === 0 ? 6 : 12);
    const h = 30 + rnd() * (ring === 0 ? 56 : ring === 1 ? 80 : 98);
    towerData.push({ x: tx, y: -38 + h / 2, z: tz, w, h, d, ring });
    if (h > 64 && beacons.length < 28) beacons.push({ x: tx, y: -38 + h + 0.8, z: tz, phase: rnd() * 6.28 });
  }
  const towerMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), towerMat, towerData.length);
  towerData.forEach((t, i) => {
    _dummy.position.set(t.x, t.y, t.z); _dummy.scale.set(t.w, t.h, t.d); _dummy.rotation.set(0, 0, 0);
    _dummy.updateMatrix(); towerMesh.setMatrixAt(i, _dummy.matrix);
    const shade = t.ring === 0 ? 0.72 : t.ring === 1 ? 0.88 : 1.0;
    towerMesh.setColorAt(i, _cTmp.setRGB(shade * 0.94, shade * 0.98, shade * 1.06));
  });
  towerMesh.instanceMatrix.needsUpdate = true;
  if (towerMesh.instanceColor) towerMesh.instanceColor.needsUpdate = true;
  cityGroup.add(towerMesh);

  const beaconMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.6, 0.6, 0.6),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(2.0, 0.25, 0.16), toneMapped: false }),
    beacons.length
  );
  cityGroup.add(beaconMesh);

  const bbSpecs = [
    { x: 36, y: 12, z: -40, ry: -Math.PI / 2, w: 17, h: 8.5, title: 'SECTOR // 09', sub: 'NIGHT TRANSIT', col: YEL, accent: MAG },
    { x: -34, y: 14, z: -42, ry: Math.PI / 2, w: 16, h: 8.0, title: 'SIGNAL 04', sub: 'MARINE TELEMETRY', col: CY, accent: ACC },
    { x: 32, y: 9, z: -15, ry: -Math.PI / 2, w: 15, h: 7.5, title: 'KINETIC GRID', sub: 'SKYWAY LEVEL 18', col: MAG, accent: CY },
    { x: 28, y: 10, z: -70, ry: -Math.PI * 0.62, w: 13, h: 6.5, title: 'NODE 18', sub: 'AFTER DARK', col: CY, accent: YEL }
  ];
  const billboards = bbSpecs.map(b => {
    const { c, g } = makeCanvas(512, 256);
    g.fillStyle = 'rgba(10,16,30,0.68)'; g.fillRect(0, 0, 512, 256);
    g.strokeStyle = b.col; g.lineWidth = 4; g.strokeRect(12, 12, 488, 232);
    g.fillStyle = b.col; g.font = `700 54px ${H}`; g.fillText(b.title, 34, 118);
    g.fillStyle = '#f5f2e9'; g.font = `600 22px ${M}`; g.fillText(b.sub, 34, 162);
    g.fillStyle = b.accent; g.fillRect(34, 186, 90, 8);
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(b.w, b.h),
      new THREE.MeshBasicMaterial({ map: makeDataTex(c, true, false), transparent: true, opacity: 0.88, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })
    );
    m.position.set(b.x, b.y, b.z); m.rotation.y = b.ry;
    cityGroup.add(m);
    return m;
  });

  // 140 Aerial Traffic Cars (was 360)
  const carTotal = 140;
  let activeCars = carTotal;
  const cars = Array.from({ length: carTotal }, (_, i) => {
    const crossLane = i >= 100;
    if (!crossLane) {
      const eastSide = i % 2 === 0;
      return { axis: 'z', x: (eastSide ? 1 : -1) * (18.5 + (i % 6) * 5.8), y: -18 + (i % 8) * 5.0, z: -115 + rnd() * 165, dir: (i % 3 === 0) ? 1 : -1, speed: 11 + rnd() * 17 };
    }
    return { axis: 'x', x: -75 + rnd() * 150, y: -16 + (i % 7) * 5.2, z: [10, 18, -82, -92][i % 4], dir: (i % 2 === 0) ? 1 : -1, speed: 12 + rnd() * 16 };
  });
  const carBodyMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.95, 0.38, 2.3), new THREE.MeshLambertMaterial({ color: 0x222a3a }), carTotal);
  const carHeadMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.68, 0.16, 1.35), new THREE.MeshBasicMaterial({ color: new THREE.Color(1.8, 1.5, 0.65), toneMapped: false }), carTotal);
  const carTailMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.72, 0.16, 1.85), new THREE.MeshBasicMaterial({ color: new THREE.Color(2.0, 0.24, 0.16), toneMapped: false }), carTotal);
  cityGroup.add(carBodyMesh, carHeadMesh, carTailMesh);

  // 180 Rain Streaks (was 450)
  const rainTotal = 180;
  let activeRain = rainTotal;
  const drops = Array.from({ length: rainTotal }, (_, i) => {
    const side = i % 2 === 0 ? 1 : -1;
    const z = -76 + rnd() * 82;
    const x = side > 0 ? (11.8 + rnd() * 11) : (-11.8 - rnd() * 11);
    return { x: (z > -26 && side > 0) ? 7.6 + rnd() * 7 : x, y: -4 + rnd() * 17, z, speed: 13 + rnd() * 9 };
  });
  const rainMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.02, 0.85, 0.02),
    new THREE.MeshBasicMaterial({ color: 0xb2e8f5, transparent: true, opacity: 0.34, depthWrite: false }),
    rainTotal
  );
  cityGroup.add(rainMesh);

  const citySteam = Array.from({ length: 8 }, (_, i) => {
    const s = new THREE.Mesh(
      new THREE.PlaneGeometry(5.6, 5.6),
      new THREE.MeshBasicMaterial({ map: steamTex, color: i % 2 === 0 ? 0x5ccce6 : 0xd47aa6, transparent: true, opacity: 0.15, depthWrite: false, side: THREE.DoubleSide })
    );
    const side = i < 4 ? 1 : -1;
    s.userData = { bx: side * (22 + (i % 3) * 4), bz: -34 - (i % 4) * 9, phase: rnd() };
    s.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2;
    steamGroup.add(s);
    return s;
  });

  await step('City skyline');

  /* =========================================================================
     1. ENTRY HALL
     ========================================================================= */
  addFloor(-5, 5, -10, 0);
  addCeiling(-5, 5, -10, 0, 5.0, false);
  sSolid(0.28, 5.0, 10, 'wall', -5.14, 2.5, -5);
  sSolid(10, 5.0, 0.28, 'wall', 0, 2.5, 0.14);
  addWindowWallX(5, -10, 0, 5.0, -8.6, -1.4, 0.45, 4.55, 1, false);
  sBox(0.075, 2.68, 0.05, 'neonHousing', -1.43, 1.35, -9.96);
  sBox(0.075, 2.68, 0.05, 'neonHousing', 1.43, 1.35, -9.96);
  sBox(2.94, 0.075, 0.05, 'neonHousing', 0, 2.68, -9.96);
  sBox(0.04, 2.65, 0.04, 'acc', -1.43, 1.35, -9.98);
  sBox(0.04, 2.65, 0.04, 'acc', 1.43, 1.35, -9.98);
  sBox(2.9, 0.04, 0.04, 'acc', 0, 2.68, -9.98);
  addHazard(0, -9.82, 2.85, 0.34, 0);
  addBaseboards(-5, 5, -10, 0, true, false);

  const entryLight = addRoomLight('entry', 0, 4.45, -5, 0xffad5c, 58, 26);
  addBounce(0, -5.0, 6.2, 6.2, 0xff9d4a, 0.16);
  addBounce(3.2, -5.0, 3.6, 7.2, 0x00f0ff, 0.15);
  addBounce(-3.4, -7.8, 3.4, 3.8, 0xff2a85, 0.12);
  addShaft(0, 4.9, -5, 0.75, 2.65, 4.6, 0xff9d4a, 0.18);

  sBox(7.65, 1.98, 0.1, 'steel', 0, 3.96, -9.85);
  sBox(7.68, 0.04, 0.05, 'yellow', 0, 2.98, -9.81);
  sBox(7.68, 0.03, 0.04, 'cyan', 0, 4.94, -9.81);
  sign(7.4, 1.85, (g, w, h) => {
    const bg = g.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, '#0f1626'); bg.addColorStop(1, '#181428');
    g.fillStyle = bg; g.fillRect(0, 0, w, h);
    g.fillStyle = '#f6f3ec'; g.font = `700 ${Math.round(h * 0.48)}px ${H}`;
    g.fillText(C.name.toUpperCase(), w * 0.035, h * 0.56, w * 0.93);
    g.fillStyle = YEL; g.fillRect(w * 0.035, h * 0.67, w * 0.16, h * 0.038);
    g.fillStyle = MAG; g.fillRect(w * 0.205, h * 0.67, w * 0.06, h * 0.038);
    g.fillStyle = '#d4dceb'; g.font = `600 ${Math.round(h * 0.105)}px ${M}`;
    g.fillText(C.title + '  //  ' + C.loc, w * 0.035, h * 0.86, w * 0.93);
  }, 0, 3.96, -9.78, 0, false, 1024, 256);

  neonLabel('ENTRY // BUILD FLOOR', 0, 4.65, -0.18, Math.PI, YEL, 3.4, 0.38, null, bounceGroup, glowTex);
  neonLabel('UNOMi SHOWCASE', 0, 2.75, -9.76, 0, ACC, 2.25, 0.24, null, bounceGroup, glowTex);

  act(plaque(-4.84, 1.72, -2.9, Math.PI / 2, 2.45, 1.75, 'Recruiter quick sheet', C.facts.slice(0, 5).map(f => f[0] + ': ' + f[1]), YEL), 'Open recruiter quick sheet', () => hooks.facts());
  act(plaque(-4.84, 1.72, -5.85, Math.PI / 2, 2.45, 1.75, 'Verify it yourself', ['Live repos & demos for all 3 projects.', 'UNOMi: Sponsor repo, details on request.', 'Press E to inspect links.'], CY), 'Open Verify It Yourself links', () => hooks.verify());
  plaque(-4.84, 1.72, -8.45, Math.PI / 2, 1.75, 1.5, 'Floor plan', ['1. UNOMi Emotion Engine Showcase', '2. Project Hall + Skyway Parkour', '3. Skills & ASU Coursework', '4. Contact & Print Resume'], MAG);
  plaque(-3.3, 1.55, -9.83, 0, 2.75, 1.85, 'About', C.summary, CY);

  for (const z of [-3.2, -5.4, -7.6, -9.2]) {
    const gm = new THREE.CircleGeometry(0.24, 3); gm.rotateX(-Math.PI / 2); gm.rotateY(Math.PI / 2);
    const a = new THREE.Mesh(gm, mat.yellow); a.position.set(0, 0.016, z); scene.add(a);
  }
  // Industrial rocker wall switch plate with 4 screws, legend & animated toggle lever
  const swPlate = new THREE.Group();
  swPlate.position.set(3.25, 1.38, -9.85);
  scene.add(swPlate);
  const swBase = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.34, 0.045), mat.steel);
  swBase.castShadow = true; swPlate.add(swBase);
  const swLegend = new THREE.Mesh(
    new THREE.PlaneGeometry(0.18, 0.055),
    new THREE.MeshBasicMaterial({ map: makeButtonTex('LIGHTS', CY, '#101622') })
  );
  swLegend.position.set(0, 0.115, 0.025); swPlate.add(swLegend);
  const swRocker = new THREE.Mesh(
    new THREE.BoxGeometry(0.11, 0.15, 0.05),
    new THREE.MeshStandardMaterial({ color: 0x1e2532, emissive: 0x008c99, emissiveIntensity: 0.25, roughness: 0.42, metalness: 0.25 })
  );
  swRocker.position.set(0, -0.02, 0.028);
  swRocker.rotation.x = -0.22;
  swPlate.add(swRocker);
  for (const [sx, sy] of [[-0.085, 0.145], [0.085, 0.145], [-0.085, -0.145], [0.085, -0.145]]) {
    const screw = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.016, 6), mat.dark);
    screw.rotation.x = Math.PI / 2; screw.position.set(sx, sy, 0.024); swPlate.add(screw);
  }
  act(swRocker, 'Toggle studio lighting mood', () => {
    mood = 1 - mood;
    swRocker.rotation.x = mood ? 0.22 : -0.22;
    audio.toggleSwitch();
    entryLight.color.set(mood ? 0x00f0ff : 0xffad5c);
    hemi.intensity = mood ? 1.48 : 1.30;
    hooks.toast(mood ? 'Night City Cyan Overdrive' : 'After Dark Amber');
  });
  // Entry Hall environmental storytelling props (1 corner trash bin)
  addDigitalClock(-4.84, 3.65, -2.9, Math.PI / 2);
  addBreakerBox(-4.86, 1.65, -0.95, Math.PI / 2);
  addTrashBin(4.48, -9.45, -Math.PI * 0.75, 'TRASH');
  addPlanter(4.15, -1.15);
  await step('Entry hall');

  /* =========================================================================
     2. UNOMi EMOTION ENGINE SHOWCASE GALLERY
     ========================================================================= */
  addFloor(-7, 7, -26, -10);
  addCeiling(-7, 7, -26, -10, 5.0, false);
  sSolid(0.28, 5.0, 16, 'wall', -7.14, 2.5, -18);
  addWindowWallX(7, -26, -10, 5.0, -24.4, -11.6, 0.45, 4.55, 1, false);
  addDoorWallZ(-7, 7, -10, 5.0, -1, 'acc');
  addDoorWallZ(-7, 7, -26, 5.0, -1, 'cyan');
  addBaseboards(-7, 7, -26, -10.28, true, false);

  addRoomLight('unomi', -0.6, 4.45, -18, 0xffaa58, 64, 28);
  addSpot(2.6, 4.75, -18.0, 2.68, 1.5, -18.1, 0x00f0ff, 72, 16, 0.56);
  addBounce(-4.2, -18.0, 5.2, 14.0, 0x00f0ff, 0.16);
  addBounce(-2.2, -14.0, 4.6, 6.2, 0xff2a85, 0.11);
  addBounce(2.6, -18.0, 4.4, 5.8, 0xffaa44, 0.14);
  addShaft(-2.5, 4.9, -18, 0.85, 2.8, 4.6, 0xff9a44, 0.16);
  addShaft(2.6, 4.9, -18.0, 0.45, 1.75, 4.6, 0x00f0ff, 0.16);

  neonLabel('UNOMi EMOTION ENGINE // SHOWCASE', 0, 4.35, -25.8, 0, YEL, 5.6, 0.44, flickers, bounceGroup, glowTex);
  neonLabel('PROJECTS', 0, 2.86, -25.78, 0, CY, 1.9, 0.30, null, bounceGroup, glowTex);

  const bayZs = [-12.4, -16.15, -19.9, -23.65];
  C.unomiMedia.slice(0, 4).forEach((item, idx) => addMediaBay(item, -6.92, 2.38, bayZs[idx], Math.PI / 2, 3.1, 1.88, idx, videoAniso));

  act(plaque(-4.35, 1.88, -10.34, Math.PI, 3.85, 2.25, 'External AI Server Architecture', [
    'Heavyweight speech ML cannot stall Unreal Editor or bloat the C++ plugin.',
    'UE 5.8 C++ Plugin -> Async HTTP/JSON -> Cloud Run FastAPI Backend.',
    'Server runs Kaldi forced alignment + INT8 Wav2Vec2 SER in parallel.',
    'Returned phoneme & emotionFrames JSON bakes to UAnimSequence via IAnimationDataController.',
    'Press E for full technical breakdown.'
  ], ACC), 'Read full UNOMi architecture & fixes', () => hooks.job());

  act(plaque(4.35, 1.88, -10.34, Math.PI, 3.85, 2.25, 'C++ & Unreal Editor Bugs Fixed', [
    '- Async HTTP / Tab-Closure Crash: Fixed raw-pointer captures crashing Unreal when closing Slate UI tabs.',
    '- Numeric Version Checks: Replaced string version comparisons in update checks with numeric parsing.',
    '- Morph Alignment: Aligned facial morph sliders by morph target name across rigs.',
    '- UE 5.8 Stability: Fixed UTextureRenderTarget2D build errors & export flows.',
    'Press E for full technical breakdown.'
  ], CY), 'Read full UNOMi architecture & fixes', () => hooks.job());

  act(plaque(-4.35, 1.84, -25.82, 0, 3.75, 2.1, 'Slate UI & 14 Saved Emotion Presets', [
    'Built SFacialExpressionPanel in UE 5.8 C++ with morph sliders & physics toggles (brows, eyes, cheeks, nose, ears, mouth).',
    '14 preloaded/saved emotion presets persisted to EmotionPresets.json.',
    'Material UV-driven eye jitter mechanics & lip-sync integration.',
    'Press E for details.'
  ], ACC), 'Read full UNOMi Slate UI details', () => hooks.job());

  act(plaque(3.65, 1.84, -25.82, 0, 3.35, 1.95, 'How I Work // Cross-DCC Team', [
    C.job.shortDates + ' | ASU Senior Capstone (CSE 485) + Pixel Pirate Studio.',
    'Repo: UNOMi-Solutions/Unreal_Engine_Plugin.',
    'Git/GitHub, Taiga, Discord, Zoom across Unreal 5.8, Blender, Maya & Cinema 4D.'
  ], CY), 'Read How I Work details', () => hooks.how());

  addServerRack(6.2, -25.1, -Math.PI * 0.75);
  // Cable routed behind the workbench (no longer cuts across the rubber floor mat!)
  addCableBundle(3.55, -18.0, 2.6, 0);

  // Interactive Tech Island — Sculpted Stylized-Humanoid UNOMi Bust + Textured Controls
  const wbX = 2.6, wbZ = -18.0;
  sSolid(1.2, 0.94, 3.2, 'desk', wbX, 0.47, wbZ);
  sBox(1.26, 0.05, 3.26, 'steel', wbX, 0.955, wbZ);
  sBox(0.48, 0.16, 0.48, 'steel', wbX + 0.08, 1.06, wbZ - 0.1);
  sBox(0.42, 0.04, 0.42, 'dark', wbX + 0.08, 1.155, wbZ - 0.1);
  addContactShadow(wbX, wbZ, 2.1, 4.1, 0.62);
  addFloorMat(wbX - 1.15, wbZ, 0.95, 2.8);
  addFireExtinguisher(-6.62, -10.8);
  // Wall vent + rare scurrying rat along UNOMi west baseboard
  addWallVent(-6.98, -24.8, Math.PI / 2);
  addRareRat(-6.85, -24.8, -6.55, -11.4, 9 + rnd() * 14);

  // Continuous ARKit Morph-Target Showcase Head (loads assets/models/facecap.glb via GLTFLoader + KTX2 + Meshopt)
  const faceRig = new THREE.Group();
  faceRig.position.set(wbX + 0.08, 1.56, wbZ - 0.1);
  faceRig.rotation.y = -Math.PI / 2;
  scene.add(faceRig);

  // Subtle dark-steel display pedestal collar beneath the bust
  const bustPedestal = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.17, 0.14, 18), mat.dark);
  bustPedestal.position.set(0, -0.34, 0); bustPedestal.castShadow = true; faceRig.add(bustPedestal);
  const bustRing = new THREE.Mesh(new THREE.TorusGeometry(0.115, 0.009, 6, 22), mat.cyan);
  bustRing.rotation.x = Math.PI / 2; bustRing.position.set(0, -0.275, 0); faceRig.add(bustRing);

  // Fallback stylized bust while GLB streams in (hidden automatically once facecap.glb loads!)
  const fallbackBust = new THREE.Group();
  const fbSkin = new THREE.MeshStandardMaterial({ color: 0xd4b099, roughness: 0.64, metalness: 0.04 });
  const fbHead = new THREE.Mesh(new THREE.SphereGeometry(0.16, 16, 12), fbSkin);
  fbHead.scale.set(0.84, 1.12, 0.96); fbHead.position.y = 0.02; fallbackBust.add(fbHead);
  const fbNeck = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.085, 0.18, 12), fbSkin);
  fbNeck.position.y = -0.18; fallbackBust.add(fbNeck);
  faceRig.add(fallbackBust);

  // Real GLB ARKit 52-blendshape state
  let glbHeadMesh = null, glbDict = null, glbInfl = null, glbRoot = null;
  const glbCur = Object.create(null);
  const eyeLeftGrp = { obj: null }, eyeRightGrp = { obj: null };

  const glbPromise = new Promise(resolve => {
    try {
      const ktx2Loader = new KTX2Loader()
        .setTranscoderPath('https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/libs/basis/')
        .detectSupport(renderer);
      const gltfLoader = new GLTFLoader()
        .setKTX2Loader(ktx2Loader)
        .setMeshoptDecoder(MeshoptDecoder);
      gltfLoader.load(
        'assets/models/facecap.glb',
        gltf => {
          const root = gltf.scene;
          // Auto-normalize bounds cleanly to 0.56m showcase height centered on pedestal
          const box3 = new THREE.Box3().setFromObject(root);
          const size = new THREE.Vector3(), center = new THREE.Vector3();
          box3.getSize(size); box3.getCenter(center);
          const sc = 0.56 / Math.max(0.001, size.y);
          root.scale.setScalar(sc);
          root.position.set(-center.x * sc, -box3.min.y * sc - 0.28, -center.z * sc + 0.01);

          root.traverse(obj => {
            if (obj.name === 'grp_eyeLeft') eyeLeftGrp.obj = obj;
            if (obj.name === 'grp_eyeRight') eyeRightGrp.obj = obj;
            if (obj.isMesh) {
              obj.castShadow = true;
              obj.receiveShadow = true;
              if (obj.material) {
                obj.material.envMapIntensity = 0.55;
                if (typeof obj.material.roughness === 'number') obj.material.roughness = Math.max(0.32, Math.min(0.68, obj.material.roughness));
              }
              if (obj.morphTargetDictionary && obj.morphTargetInfluences && !glbHeadMesh) {
                glbHeadMesh = obj;
                glbDict = obj.morphTargetDictionary;
                glbInfl = obj.morphTargetInfluences;
              }
            }
          });
          glbRoot = root;
          fallbackBust.visible = false;
          faceRig.add(root);
          ktx2Loader.dispose();
          resolve(true);
        },
        undefined,
        () => { ktx2Loader.dispose(); resolve(false); }
      );
    } catch {
      resolve(false);
    }
  });
  // Wait briefly (non-blocking if slow) so the real head is ready on first frame
  await Promise.race([glbPromise, new Promise(r => setTimeout(r, 1800))]);

  // Rich ARKit 52-blendshape emotion presets mapped directly to facecap.glb's targetNames!
  const presets = [
    { name: 'NEUTRAL',  mouth: 0.10, brow: 0.12, tilt: 0.0,  open: 0.04, probs: [0.84, 0.07, 0.05, 0.04],
      bs: { browInnerUp: 0.05, mouthSmile_L: 0.08, mouthSmile_R: 0.08 } },
    { name: 'JOY',      mouth: 0.92, brow: 0.36, tilt: 0.12, open: 0.28, probs: [0.06, 0.86, 0.05, 0.03],
      bs: { mouthSmile_L: 0.88, mouthSmile_R: 0.88, cheekSquint_L: 0.62, cheekSquint_R: 0.62, browOuterUp_L: 0.32, browOuterUp_R: 0.32, jawOpen: 0.18, mouthUpperUp_L: 0.25, mouthUpperUp_R: 0.25 } },
    { name: 'SURPRISE', mouth: 0.30, brow: 0.96, tilt: 0.08, open: 0.92, probs: [0.04, 0.10, 0.81, 0.05],
      bs: { browInnerUp: 0.92, browOuterUp_L: 0.85, browOuterUp_R: 0.85, eyeWide_L: 0.88, eyeWide_R: 0.88, jawOpen: 0.72, mouthFunnel: 0.28 } },
    { name: 'FOCUS',    mouth: 0.18, brow: 0.06, tilt: -0.28, open: 0.05, probs: [0.14, 0.06, 0.08, 0.72],
      bs: { browDown_L: 0.68, browDown_R: 0.68, eyeSquint_L: 0.45, eyeSquint_R: 0.45, mouthPress_L: 0.38, mouthPress_R: 0.38 } },
    { name: 'TENSION',  mouth: 0.08, brow: 0.14, tilt: -0.34, open: 0.34, probs: [0.04, 0.05, 0.14, 0.77],
      bs: { browDown_L: 0.82, browDown_R: 0.82, browInnerUp: 0.42, noseSneer_L: 0.45, noseSneer_R: 0.45, mouthFrown_L: 0.72, mouthFrown_R: 0.72, mouthStretch_L: 0.42, mouthStretch_R: 0.42, jawOpen: 0.22 } }
  ];
  let presetIdx = 1, mouthT = presets[1].mouth, browT = presets[1].brow, tiltT = presets[1].tilt, openT = presets[1].open;
  const jitterModes = [
    { name: 'OFF', amp: 0, rate: 0 },
    { name: 'SUBTLE', amp: 0.35, rate: 4.0 },
    { name: 'ACTIVE', amp: 0.78, rate: 7.5 }
  ];
  let jitterIdx = 1, lastJit = 0, jitU = 0, jitV = 0;

  const slatePanel = sign(1.18, 0.84, () => {}, wbX + 0.02, 1.38, wbZ + 0.95, -Math.PI / 2 + 0.22, false, 256, 192);
  sBox(0.05, 0.90, 1.24, 'dark', wbX + 0.08, 1.38, wbZ + 0.96, 0, 0.22, 0);
  const slateBG = makeCanvas(256, 192);
  slateBG.g.fillStyle = '#0d1422'; slateBG.g.fillRect(0, 0, 256, 192);
  slateBG.g.fillStyle = '#192438'; slateBG.g.fillRect(0, 0, 256, 22);
  slateBG.g.fillStyle = YEL; slateBG.g.font = `700 10px ${M}`; slateBG.g.fillText('SFacialExpressionPanel // ARKit 52', 8, 15);

  function drawSlatePanel() {
    const g = slatePanel.userData.g, p = presets[presetIdx], jm = jitterModes[jitterIdx];
    g.drawImage(slateBG.c, 0, 0);
    g.fillStyle = CY; g.font = `700 12px ${M}`; g.fillText('PRESET: ' + p.name, 8, 38);
    ['NEU', 'JOY', 'SUR', 'FOC'].forEach((lb, i) => {
      const y = 48 + i * 16;
      g.fillStyle = '#9aa8bd'; g.font = `9px ${M}`; g.fillText(lb, 8, y + 8);
      g.fillStyle = '#1f2b40'; g.fillRect(36, y, 172, 8);
      g.fillStyle = i === 1 ? ACC : CY; g.fillRect(36, y, 172 * p.probs[i], 8);
      g.fillStyle = '#e4e8f0'; g.fillText(((p.probs[i] * 100) | 0) + '%', 214, y + 8);
    });
    g.fillStyle = '#d4dceb'; g.font = `9px ${M}`; g.fillText('Mouth/Jaw: ' + ((mouthT * 100) | 0) + '%', 8, 124);
    g.fillStyle = '#1f2b40'; g.fillRect(8, 128, 240, 7); g.fillStyle = ACC; g.fillRect(8, 128, 240 * mouthT, 7);
    g.fillStyle = '#d4dceb'; g.fillText('BrowLift: ' + ((browT * 100) | 0) + '%', 8, 148);
    g.fillStyle = '#1f2b40'; g.fillRect(8, 152, 240, 7); g.fillStyle = CY; g.fillRect(8, 152, 240 * browT, 7);
    g.fillStyle = '#f2ede0'; g.fillText(`EyeLook [${jm.name}] ${jitU.toFixed(2)},${jitV.toFixed(2)}`, 8, 180);
    slatePanel.userData.t.needsUpdate = true;
  }
  drawSlatePanel();

  const bPreset = addTactileButton(0.20, 0.24, 0.055, 'PRESET', CY, wbX - 0.38, 0.99, wbZ + 0.92, -Math.PI / 2, 'y', () => {
    presetIdx = (presetIdx + 1) % presets.length;
    const p = presets[presetIdx]; mouthT = p.mouth; browT = p.brow; tiltT = p.tilt; openT = p.open;
    bPreset.userData.act.label = 'Cycle Emotion Engine preset (' + p.name + ')';
    drawSlatePanel(); hooks.toast('Emotion preset: ' + p.name);
  }, 'Cycle Emotion Engine preset (' + presets[presetIdx].name + ')');

  addTactileButton(0.20, 0.24, 0.055, 'MOUTH', ACC, wbX - 0.38, 0.99, wbZ + 0.30, -Math.PI / 2, 'y', () => {
    mouthT = ((Math.round(mouthT * 3) + 1) % 4) / 3; openT = mouthT * 0.85;
    drawSlatePanel(); hooks.toast('Jaw/Mouth morph target: ' + Math.round(mouthT * 100) + '%');
  }, 'Step Mouth/Jaw morph-target slider');

  addTactileButton(0.20, 0.24, 0.055, 'BROW', YEL, wbX - 0.38, 0.99, wbZ - 0.32, -Math.PI / 2, 'y', () => {
    browT = ((Math.round(browT * 3) + 1) % 4) / 3;
    drawSlatePanel(); hooks.toast('Brow morph target: ' + Math.round(browT * 100) + '%');
  }, 'Step Brow morph-target slider');

  const dJit = addTactileButton(0.20, 0.24, 0.055, 'JITTER', MAG, wbX - 0.38, 0.99, wbZ - 0.94, -Math.PI / 2, 'y', () => {
    jitterIdx = (jitterIdx + 1) % jitterModes.length;
    const jm = jitterModes[jitterIdx];
    dJit.userData.act.label = 'Cycle Eye Jitter blendshapes (' + jm.name + ')';
    if (jm.amp === 0) { jitU = 0; jitV = 0; }
    drawSlatePanel(); hooks.toast('Eye jitter blendshapes: ' + jm.name);
  }, 'Cycle Eye Jitter blendshapes (' + jitterModes[jitterIdx].name + ')');

  plaque(wbX - 0.61, 0.56, wbZ, -Math.PI / 2, 2.5, 0.52, 'Interactive ARKit Morph Demo', 'Real 52-blendshape GLB head (facecap.glb) driven by live morphTargetInfluences. See west wall for real UNOMi captures.', YEL);

  const ALL_SHAPES = [
    'browInnerUp', 'browDown_L', 'browDown_R', 'browOuterUp_L', 'browOuterUp_R',
    'eyeWide_L', 'eyeWide_R', 'eyeSquint_L', 'eyeSquint_R', 'eyeBlink_L', 'eyeBlink_R',
    'eyeLookUp_L', 'eyeLookUp_R', 'eyeLookDown_L', 'eyeLookDown_R',
    'eyeLookIn_L', 'eyeLookIn_R', 'eyeLookOut_L', 'eyeLookOut_R',
    'cheekSquint_L', 'cheekSquint_R', 'noseSneer_L', 'noseSneer_R',
    'jawOpen', 'mouthSmile_L', 'mouthSmile_R', 'mouthFrown_L', 'mouthFrown_R',
    'mouthUpperUp_L', 'mouthUpperUp_R', 'mouthPress_L', 'mouthPress_R',
    'mouthStretch_L', 'mouthStretch_R', 'mouthFunnel'
  ];

  let unomiVisible = true;
  anim.push((t, dt) => {
    if (!unomiVisible) return;
    faceRig.rotation.y = -Math.PI / 2 + (REDUCED ? 0 : Math.sin(t * 0.62) * 0.24);
    const jm = jitterModes[jitterIdx];
    if (jm.amp > 0 && !REDUCED && t - lastJit > Math.max(0.16, 1 / jm.rate)) {
      lastJit = t;
      jitU = (Math.sin(t * 37.3) * 0.6 + Math.cos(t * 91.7) * 0.4) * jm.amp;
      jitV = (Math.cos(t * 53.1) * 0.6 + Math.sin(t * 29.4) * 0.4) * jm.amp * 0.7;
      drawSlatePanel();
    }
    if (!glbHeadMesh || !glbDict || !glbInfl) return;

    const p = presets[presetIdx];
    const bs = p.bs;
    const k = Math.min(1, dt * 7);
    const blink = (!REDUCED && (t % 4.1) > 3.96) ? 1.0 : 0.0;

    for (let i = 0; i < ALL_SHAPES.length; i++) {
      const name = ALL_SHAPES[i];
      const idx = glbDict[name];
      if (idx === undefined) continue;
      let target = bs[name] || 0;
      // Blend interactive slider overrides cleanly into ARKit morph weights
      if (name === 'jawOpen') target = Math.max(target, openT * 0.75);
      if (name === 'mouthSmile_L' || name === 'mouthSmile_R') target = Math.max(target * 0.5, mouthT * (p.name === 'TENSION' ? 0 : 0.92));
      if (name === 'browInnerUp' || name === 'browOuterUp_L' || name === 'browOuterUp_R') target = Math.max(target * 0.4, browT * 0.95);
      if (name === 'eyeBlink_L' || name === 'eyeBlink_R') target = blink;
      if (name === 'eyeLookIn_L' || name === 'eyeLookOut_R') target = jitU > 0 ? jitU : 0;
      if (name === 'eyeLookOut_L' || name === 'eyeLookIn_R') target = jitU < 0 ? -jitU : 0;
      if (name === 'eyeLookUp_L' || name === 'eyeLookUp_R') target = jitV > 0 ? jitV : 0;
      if (name === 'eyeLookDown_L' || name === 'eyeLookDown_R') target = jitV < 0 ? -jitV : 0;

      const prev = glbCur[name] || 0;
      const next = prev + (target - prev) * (name.startsWith('eyeBlink') ? Math.min(1, dt * 22) : k);
      glbCur[name] = next;
      glbInfl[idx] = next;
    }
    if (eyeLeftGrp.obj && eyeRightGrp.obj) {
      eyeLeftGrp.obj.rotation.set(-jitV * 0.22, jitU * 0.26, 0);
      eyeRightGrp.obj.rotation.set(-jitV * 0.22, jitU * 0.26, 0);
    }
  });

  // Transition corridor — inset strictly between z=-29.68 and z=-26.32 so walls & ceiling NEVER poke into UNOMi/Project Hall!
  addFloor(-2.2, 2.2, -30, -26);
  addCeiling(-2.2, 2.2, -29.68, -26.32, 3.4, true);
  sSolid(0.28, 3.4, 3.36, 'wall', -2.34, 1.7, -28);
  addWindowWallX(2.2, -29.68, -26.32, 3.4, -29.2, -26.8, 1.3, 2.5, 1, false);
  addBaseboards(-2.2, 2.2, -29.68, -26.32, false, false);
  plaque(-2.05, 1.68, -28.0, Math.PI / 2, 2.8, 1.5, 'Arizona State University // Expected 2027', [C.edu.degree, 'Senior standing. Capstone CSE 485 (UNOMi).'], CY);
  await step('UNOMi Showcase');

  /* =========================================================================
     3. PROJECT HALL
     ========================================================================= */
  addFloor(-11, 11, -52, -30);
  addCeiling(-11, 11, -52, -30, 6.2, true);
  addWindowWallX(-11, -52, -30, 6.2, -50.2, -31.8, 0.4, 5.5, -1, false);
  addWindowWallX(11, -52, -36.5, 6.2, -50.2, -37.2, 0.4, 5.5, 1, false);
  addWindowWallX(11, -36.5, -30, 6.2, -36.0, -31.6, 0, 3.6, 1, true);
  addDoorWallZ(-11, 11, -30, 6.2, 1, 'acc');
  addDoorWallZ(-11, 11, -52, 6.2, -1, 'cyan');

  addRoomLight('project', -2.5, 5.55, -41, 0x00f0ff, 68, 34);
  addSpot(0, 5.85, -38.8, 0, 1.1, -40.8, 0xff9d3b, 85, 18, 0.65);
  addBounce(0, -40.8, 8.2, 6.4, 0xff9d3b, 0.16);
  addBounce(-7.0, -40.8, 5.8, 5.2, 0x00f0ff, 0.16);
  addBounce(7.4, -42.6, 5.8, 5.2, 0xff2a85, 0.16);
  addShaft(0, 6.0, -41, 0.95, 3.2, 5.6, 0xff9d44, 0.17);
  addShaft(-7.2, 6.0, -41, 0.8, 2.5, 5.6, 0x00f0ff, 0.16);

  neonLabel('PROJECTS // LIVE DEMOS', 0, 5.15, -51.8, 0, YEL, 4.8, 0.44, flickers, bounceGroup, glowTex);
  neonLabel('SKILLS & COURSEWORK', 0, 2.86, -51.66, 0, CY, 2.8, 0.30, null, bounceGroup, glowTex);
  neonLabel('OVERLOOK & PARKOUR', 10.85, 3.85, -33.8, -Math.PI / 2, CY, 3.0, 0.30);

  addServerRack(-9.8, -50.8, Math.PI * 0.25);
  addServerRack(9.8, -50.8, -Math.PI * 0.25);

  const caseKiosk = (i, x, z, ry) => {
    const p = C.projects[i];
    sSolid(2.3, 0.42, 0.34, 'steel', x, 0.21, z);
    sBox(2.34, 2.08, 0.14, 'dark', x, 1.44, z, 0, ry, 0);
    sBox(2.38, 0.04, 0.18, i === 1 ? 'cyan' : i === 2 ? 'mag' : 'yellow', x, 2.49, z, 0, ry, 0);
    addContactShadow(x, z, 3.0, 1.1, 0.56);
    const fx = Math.sin(ry) * 0.09, fz = Math.cos(ry) * 0.09;
    return act(
      plaque(x + fx, 1.44, z + fz, ry, 2.22, 1.96, p.name, [
        'Architecture: ' + p.flow.join(' -> '), '', 'Press E for full Case Study.', 'Press E on the station screen to PLAY LIVE.'
      ], i === 1 ? CY : i === 2 ? MAG : YEL),
      'Read ' + p.name + ' case study', () => hooks.project(i)
    );
  };

  let projVisible = true;
  const pal = ['#ff5a1f', '#fcee0a', '#00f0ff', '#f5f2e9', '#ff2a85', '#34e8c0'];
  const makeCabinet = (x, ry, sd) => {
    const g = new THREE.Group(); g.position.set(x, 0, -40.8); g.rotation.y = ry; scene.add(g);
    const body = box(0.96, 1.92, 0.86, mat.black, 0, 0.96, 0, g);
    box(1.0, 0.36, 0.96, mat.steel, 0, 2.08, 0.05, g);
    box(0.86, 0.18, 0.04, mat.mag, 0, 2.08, 0.54, g);
    box(0.98, 0.12, 0.32, mat.steel, 0, 0.96, 0.46, g);
    // Real arcade ball-top joystick + textured push button
    const stickBase = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.052, 0.02, 10), mat.dark);
    stickBase.position.set(-0.24, 1.03, 0.50); g.add(stickBase);
    const stickShaft = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.08, 6), mat.steel);
    stickShaft.position.set(-0.24, 1.07, 0.50); g.add(stickShaft);
    const stickBall = new THREE.Mesh(new THREE.SphereGeometry(0.032, 10, 8), mat.btnCyan);
    stickBall.position.set(-0.24, 1.115, 0.50); g.add(stickBall);
    const cabBtnSide = new THREE.MeshStandardMaterial({ color: 0xb83e10, emissive: 0x6b2206, emissiveIntensity: 0.25, roughness: 0.34 });
    const cabBtnTop = new THREE.MeshStandardMaterial({ map: makeButtonTex('1UP', ACC), emissive: new THREE.Color(ACC), emissiveIntensity: 0.24, roughness: 0.34 });
    const cabBtn = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.048, 0.028, 12), [cabBtnSide, cabBtnTop, cabBtnSide]);
    cabBtn.position.set(0.16, 1.03, 0.50); g.add(cabBtn);
    box(0.76, 1.1, 0.04, mat.trim, 0, 0.88, -0.44, g);
    box(0.82, 0.03, 0.04, mat.cyan, 0, 0.22, -0.44, g);
    addContactShadow(x, -40.8, 1.75, 1.65, 0.65);

    const { c: cv, g: g2 } = makeCanvas(160, 200);
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.76, 0.95), new THREE.MeshBasicMaterial({ map: tex }));
    scr.position.set(0, 1.42, 0.44); g.add(scr);
    addBox(x - 0.52, -41.32, x + 0.52, -40.28);
    for (const o of [body, scr]) act(o, 'PLAY Multiplayer Battle Tetris (live iframe)', () => hooks.play(0));
    let s = sd, rows = Array.from({ length: 12 }, () => Array(10).fill(0)), accT = 0;
    const r2 = () => (s = s * 16807 % 2147483647) / 2147483647;
    anim.push((t, dt) => {
      if (!projVisible) return;
      accT += dt; if (accT < 0.18) return; accT = 0;
      rows.pop(); rows.unshift(Array.from({ length: 10 }, () => r2() < 0.3 ? 1 + (r2() * 6 | 0) : 0));
      g2.fillStyle = '#090d16'; g2.fillRect(0, 0, 160, 200);
      for (let y = 0; y < 12; y++) {
        const r = rows[y];
        for (let cx = 0; cx < 10; cx++) {
          const c = r[cx];
          if (c) { g2.fillStyle = pal[c - 1]; g2.fillRect(cx * 16 + 1, y * 15 + 1, 14, 13); }
        }
      }
      g2.fillStyle = YEL; g2.font = `700 12px ${M}`; g2.fillText('1UP BATTLE // E: PLAY', 6, 193);
      tex.needsUpdate = true;
    });
  };
  makeCabinet(-2.0, Math.PI / 2, 11);
  makeCabinet(2.0, -Math.PI / 2, 29);
  addHazard(0, -40.8, 2.8, 0.22, 0);
  addFloorMat(0, -40.8, 2.4, 1.35);
  // 1 Recycle bin tucked cleanly into Project Hall SW corner + wall vent
  addTrashBin(-10.38, -30.75, Math.PI * 0.25, 'RECYCLE');
  addWallVent(-10.95, -47.6, Math.PI / 2);
  addRareRat(-10.75, -47.6, -10.55, -34.2, 14 + rnd() * 18);
  addPlanter(-9.8, -32.2);
  caseKiosk(0, 0, -45.6, 0);

  // WEST SIDE: Real-Time Surf Report + Surfboard
  sSolid(2.7, 0.92, 1.5, 'desk', -7.0, 0.46, -40.8);
  sBox(2.76, 0.04, 1.56, 'cyan', -7.0, 0.93, -40.8);
  addContactShadow(-7.0, -40.8, 3.6, 2.4, 0.62);
  caseKiosk(1, -7.0, -45.6, 0);
  const surfboard = buildSurfboard(-9.2, -41.1, 0.42, metalMaps);
  act(surfboard, 'PLAY Real-Time Surf Report (surf-report)', () => hooks.play(1));

  const tide = sign(2.25, 1.22, () => {}, -7.15, 0.96, -40.8, 0, false, 256, 160);
  tide.rotation.set(-Math.PI / 2, 0, 0);
  act(tide, 'PLAY Real-Time Surf Report (live app)', () => hooks.play(1));
  const tideBG = makeCanvas(256, 160);
  tideBG.g.fillStyle = '#0c1522'; tideBG.g.fillRect(0, 0, 256, 160);
  tideBG.g.strokeStyle = 'rgba(0,240,255,0.18)'; tideBG.g.lineWidth = 1;
  for (let y = 26; y < 160; y += 26) { tideBG.g.beginPath(); tideBG.g.moveTo(0, y); tideBG.g.lineTo(256, y); tideBG.g.stroke(); }
  tideBG.g.fillStyle = '#f5f2e9'; tideBG.g.font = `700 10px ${M}`; tideBG.g.fillText('24H TIDE // E: LAUNCH SURF-REPORT', 8, 16);
  let tideAcc = 0;
  anim.push((t, dt) => {
    if (!projVisible) return;
    tideAcc += dt; if (tideAcc < 0.09) return; tideAcc = 0;
    const g = tide.userData.g;
    g.drawImage(tideBG.c, 0, 0);
    g.strokeStyle = CY; g.lineWidth = 2.5; g.beginPath();
    const tt = REDUCED ? 0 : t;
    for (let x = 0; x <= 256; x += 8) {
      const y = 90 + Math.sin(x / 36 + tt * 0.65) * 38 + Math.sin(x / 16 + tt * 0.4) * 8;
      x ? g.lineTo(x, y) : g.moveTo(x, y);
    }
    g.stroke();
    tide.userData.t.needsUpdate = true;
  });

  const tg = new THREE.PlaneGeometry(0.84, 0.52, 14, 6);
  const tank = new THREE.Mesh(tg, new THREE.MeshStandardMaterial({ color: 0x00c8be, emissive: 0x005252, emissiveIntensity: 0.65, roughness: 0.14, metalness: 0.18 }));
  tank.rotation.x = -Math.PI / 2; tank.position.set(-6.25, 1.2, -40.8); scene.add(tank);
  const gl = new THREE.Mesh(new THREE.BoxGeometry(0.88, 0.54, 0.56), mat.railing);
  gl.position.set(-6.25, 1.22, -40.8); scene.add(gl);
  act(gl, 'PLAY Real-Time Surf Report (live app)', () => hooks.play(1));
  let waveAcc = 0;
  anim.push((t, dt) => {
    if (REDUCED || !projVisible) return;
    waveAcc += dt; if (waveAcc < 0.05) return; waveAcc = 0;
    const p = tg.attributes.position;
    for (let i = 0; i < p.count; i++) p.setZ(i, Math.sin(p.getX(i) * 9 - t * 2.2) * 0.036 + Math.sin(p.getY(i) * 7 + t) * 0.012);
    p.needsUpdate = true; tg.computeVertexNormals();
  });

  // EAST FLANK: Web Audio Rhythm Generator
  const rbX = 7.4, rbZ = -42.6;
  sSolid(3.3, 2.9, 0.24, 'dark', rbX, 1.45, rbZ - 1.55);
  sSolid(0.24, 2.9, 3.0, 'dark', rbX - 1.58, 1.45, rbZ);
  sSolid(0.24, 2.9, 3.0, 'dark', rbX + 1.58, 1.45, rbZ);
  sBox(3.4, 0.16, 3.2, 'steel', rbX, 2.98, rbZ);
  sBox(2.6, 0.04, 0.06, 'mag', rbX, 2.82, rbZ);
  addContactShadow(rbX, rbZ + 0.85, 2.8, 1.2, 0.58);
  addCableBundle(rbX, rbZ - 2.3, 1.2, Math.PI / 2);

  const hw = sign(2.55, 2.05, () => {}, rbX, 1.52, rbZ - 1.40, 0, false, 320, 256);
  const hg = hw.userData.g;
  const notes = Array.from({ length: 28 }, (_, i) => [i * 0.72, rnd() * 4 | 0]);
  act(hw, 'PLAY Web Audio Rhythm Generator (live iframe)', () => hooks.play(2));
  act(plaque(rbX - 1.72, 1.65, rbZ, -Math.PI / 2, 2.2, 1.85, C.projects[2].name, [
    'Pipeline: ' + C.projects[2].flow.join(' -> '), '', 'Press E for full Case Study.', 'Step inside booth & press E on screen to PLAY.'
  ], MAG), 'Read Rhythm Generator case study', () => hooks.project(2));

  sSolid(2.1, 0.9, 0.48, 'desk', rbX, 0.45, rbZ + 0.85);
  addTactileButton(0.24, 0.18, 0.055, 'AUDIO', ACC, rbX, 0.92, rbZ + 0.96, 0, 'y', () => {
    const on = audio.synth(!audio.isLoop());
    hooks.toast(on ? 'Synth loop ON — live FFT analyser driving lanes' : 'Synth loop OFF');
  }, 'Start or stop live Web Audio synth analyser');
  let hwAcc = 0;
  anim.push((t, dt) => {
    if (!projVisible) return;
    hwAcc += dt; if (hwAcc < 0.08) return; hwAcc = 0;
    const lv = audio.levels();
    hg.fillStyle = '#0c1120'; hg.fillRect(0, 0, 320, 256);
    const pad = 26, lw = (320 - pad * 2) / 4;
    for (let i = 0; i < 4; i++) {
      hg.fillStyle = i % 2 === 0 ? `rgba(255,42,133,${0.12 + lv[i] * 0.7})` : `rgba(0,240,255,${0.10 + lv[i] * 0.7})`;
      hg.fillRect(pad + i * lw + 3, 0, lw - 6, 256);
    }
    hg.fillStyle = '#f5f2e9';
    for (let i = 0; i < notes.length; i++) {
      const y = (((REDUCED ? 1.2 : t * 1.3) + notes[i][0] * 1.7) % 6) / 6 * 212;
      hg.fillRect(pad + notes[i][1] * lw + 8, y, lw - 16, 11);
    }
    hg.fillStyle = YEL; hg.fillRect(pad, 218, 268, 4);
    hg.fillStyle = '#e5ebf2'; hg.font = `700 15px ${M}`;
    ['D', 'F', 'J', 'K'].forEach((k, i) => hg.fillText(k, pad + i * lw + lw * 0.40, 244));
    hg.font = `10px ${M}`;
    hg.fillText(audio.isLoop() ? 'LIVE FFT // E: PLAY' : 'ORANGE: AUDIO // E: PLAY', pad, 16);
    hw.userData.t.needsUpdate = true;
  });

  /* =========================================================================
     SKY OVERLOOK BALCONY + PARKOUR COURSE
     ========================================================================= */
  addFloor(11.0, 14.6, -36.0, -31.6, true);
  sBox(3.7, 0.30, 4.5, 'steel', 12.85, -0.21, -33.8);
  for (const tz of [-35.4, -32.2]) sBox(4.4, 0.28, 0.28, 'steel', 12.6, -1.75, tz, 0, 0, 0.72);
  addBox(14.55, -36.0, 14.8, -31.5);
  addBox(11.0, -31.65, 14.7, -31.4);
  addBox(11.0, -36.2, 12.1, -35.95);
  sBox(0.08, 0.08, 4.5, 'steel', 14.6, 1.15, -33.8);
  sBox(3.6, 0.08, 0.08, 'steel', 12.8, 1.15, -31.6);
  sBox(1.1, 0.08, 0.08, 'steel', 11.55, 1.15, -36.0);
  sBox(0.04, 0.03, 4.4, 'cyan', 14.55, 1.09, -33.8);
  for (const [px, pz] of [[14.6, -36.0], [14.6, -33.8], [14.6, -31.6], [12.8, -31.6], [12.1, -36.0]]) sBox(0.08, 1.15, 0.08, 'steel', px, 0.575, pz);
  const bGlassE = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 1.08), mat.railing);
  bGlassE.position.set(14.6, 0.58, -33.8); bGlassE.rotation.y = -Math.PI / 2; scene.add(bGlassE);
  const bGlassS = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 1.08), mat.railing);
  bGlassS.position.set(12.8, 0.58, -31.6); scene.add(bGlassS);
  const bGlassN = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 1.08), mat.railing);
  bGlassN.position.set(11.55, 0.58, -36.0); scene.add(bGlassN);

  addHazard(13.3, -35.8, 2.2, 0.34, 0);
  neonLabel('SKYWAY PARKOUR // SPACE TO JUMP', 13.3, 2.2, -36.0, 0, CY, 2.6, 0.34);

  const parkourPads = [
    { x: 13.3, z: -37.6, w: 1.8, d: 1.6, y: 0.45, col: 'cyan' },
    { x: 14.4, z: -39.7, w: 1.7, d: 1.6, y: 1.05, col: 'yellow' },
    { x: 12.8, z: -41.8, w: 1.7, d: 1.6, y: 1.65, col: 'cyan' },
    { x: 14.5, z: -43.9, w: 1.6, d: 1.5, y: 2.30, col: 'mag' },
    { x: 13.1, z: -46.0, w: 1.7, d: 1.5, y: 2.95, col: 'cyan' },
    { x: 14.6, z: -48.0, w: 1.6, d: 1.5, y: 3.60, col: 'yellow' },
    { x: 12.9, z: -50.0, w: 1.7, d: 1.5, y: 4.25, col: 'cyan' },
    { x: 14.2, z: -51.6, w: 1.6, d: 1.4, y: 4.85, col: 'mag' },
    { x: 13.8, z: -53.8, w: 2.8, d: 2.6, y: 5.40, col: 'yellow', summit: true }
  ];
  let summitBeacon = null;
  for (const pad of parkourPads) {
    addPlatform(pad.x - pad.w / 2, pad.z - pad.d / 2, pad.x + pad.w / 2, pad.z + pad.d / 2, pad.y, 0.24);
    sBox(pad.w, 0.22, pad.d, 'deck', pad.x, pad.y - 0.11, pad.z);
    sBox(pad.w + 0.06, 0.04, 0.05, pad.col, pad.x, pad.y - 0.01, pad.z + pad.d / 2);
    sBox(pad.w + 0.06, 0.04, 0.05, pad.col, pad.x, pad.y - 0.01, pad.z - pad.d / 2);
    sBox(0.05, 0.04, pad.d + 0.06, pad.col, pad.x + pad.w / 2, pad.y - 0.01, pad.z);
    if (pad.summit) {
      neonLabel('SUMMIT // LEVEL 19', pad.x, pad.y + 1.55, pad.z - 1.1, 0, YEL, 2.6, 0.38);
      summitBeacon = new THREE.Mesh(new THREE.OctahedronGeometry(0.32, 0), mat.yellow);
      summitBeacon.position.set(pad.x, pad.y + 0.72, pad.z);
      scene.add(summitBeacon);
      act(summitBeacon, 'Return to Sky Overlook Balcony', () => hooks.toast('Nice climb! Press M to fast-travel or jump down to respawn on the balcony.'));
    }
  }
  await step('Project hall & Parkour');

  /* =========================================================================
     4. SKILLS & ASU COURSEWORK WORKSHOP
     ========================================================================= */
  addFloor(-6, 6, -64, -52);
  addCeiling(-6, 6, -64, -52, 4.5, false);
  sSolid(0.28, 4.5, 12, 'wall', -6.14, 2.25, -58);
  sSolid(0.28, 4.5, 12, 'wall', 6.14, 2.25, -58);
  addDoorWallZ(-6, 6, -52, 4.5, 1, 'cyan');
  addDoorWallZ(-6, 6, -64, 4.5, -1, 'acc');
  addBaseboards(-6, 6, -64, -52, false, false);

  addRoomLight('skills', 0, 4.05, -58, 0xffbd70, 56, 24);
  addBounce(-3.8, -58, 3.6, 8.8, 0x00f0ff, 0.14);
  addBounce(3.8, -58, 3.6, 6.2, 0xfcee0a, 0.11);
  addShaft(0, 4.4, -58, 0.7, 2.35, 4.1, 0xffa84c, 0.16);
  neonLabel('SKILLS & ASU COURSEWORK', 0, 3.7, -63.8, 0, YEL, 4.0, 0.38, null, bounceGroup, glowTex);
  neonLabel('CONTACT', 0, 2.86, -63.78, 0, ACC, 1.6, 0.30, null, bounceGroup, glowTex);

  const pb = sign(10.2, 3.3, (g, w, h) => {
    g.fillStyle = '#182030'; g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(0,0,0,0.48)';
    for (let x = 24; x < w; x += 38) for (let y = 24; y < h; y += 38) g.fillRect(x, y, 5, 5);
  }, -5.92, 2.05, -58, Math.PI / 2, false, 512, 168);
  act(pb, 'Read full skills list', () => hooks.skills());
  Object.entries(C.skills).forEach(([cat, items], r) => {
    const y = 3.22 - r * 0.96;
    const hs = items.map(() => 0.25 + rnd() * 0.05);
    const ws = items.map((t, i) => hs[i] * (t.length * 0.28 + 0.75));
    const tot = ws.reduce((a, b) => a + b, 0) + items.length * 0.12;
    const k = Math.min(1, 9.6 / tot);
    sign(3.4, 0.3, (g, w, h) => {
      g.fillStyle = r === 1 ? CY : r === 2 ? MAG : YEL; g.font = `700 ${Math.round(h * 0.62)}px ${M}`; g.fillText(cat.toUpperCase(), 0, h * 0.72, w);
    }, -5.88, y + 0.31, -54.7, Math.PI / 2, false);
    let u = 0;
    items.forEach((t, i) => {
      const h = hs[i] * k, w = ws[i] * k;
      const m = sign(w, h, (g, cw, ch) => {
        g.fillStyle = '#0f1624'; g.fillRect(0, 0, cw, ch);
        g.fillStyle = r === 1 ? CY : r === 2 ? MAG : YEL; g.fillRect(0, 0, 6, ch);
        g.fillStyle = '#f5f2e9'; g.font = `600 ${Math.round(ch * 0.46)}px ${M}`; g.textBaseline = 'middle';
        g.fillText(t, ch * 0.36, ch * 0.54, cw - ch * 0.46);
      }, -5.86, y - 0.1 - rnd() * 0.08, -53.2 - u - w / 2, Math.PI / 2);
      m.rotation.z = (rnd() - 0.5) * 0.04;
      act(m, 'Read full skills list', () => hooks.skills());
      u += w + 0.12 * k;
    });
  });

  const shelfLen = Math.max(4.6, C.courses.length * 0.46 + 0.4);
  sSolid(0.55, 2.25, shelfLen, 'steel', 5.68, 1.125, -59.7);
  addContactShadow(5.55, -59.7, 1.4, shelfLen + 0.5, 0.58);
  const shelfHit = box(0.6, 2.25, shelfLen, new THREE.MeshBasicMaterial({ visible: false }), 5.68, 1.125, -59.7);
  shelfHit.castShadow = shelfHit.receiveShadow = false;
  act(shelfHit, 'Read ASU coursework (CSE 485, 445, 464, 330...)', () => hooks.courses());
  const spineCols = ['#e06a2b', '#00a8b8', '#d6b228', '#526275', '#d93878', '#2eb89c', '#cc7033', '#3885b8', '#9e883e', '#6c5eb0'];
  const startZ = -59.7 + (C.courses.length - 1) * 0.22;
  C.courses.forEach((t, i) => {
    const hh = 1.62 + (i % 3) * 0.14;
    const m = sign(0.40, hh, (g, cw, ch) => {
      g.fillStyle = spineCols[i % spineCols.length]; g.fillRect(0, 0, cw, ch);
      g.save(); g.translate(cw / 2, ch / 2); g.rotate(-Math.PI / 2);
      g.fillStyle = '#0c0f15'; g.font = `700 ${Math.round(cw * 0.36)}px ${H}`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(t, 0, 0, ch * 0.92); g.restore();
    }, 5.38, 0.25 + hh / 2, startZ - i * 0.44, -Math.PI / 2, false, 64, 256);
    act(m, 'Read ASU coursework list', () => hooks.courses());
  });
  act(plaque(5.84, 1.72, -54.5, -Math.PI / 2, 2.85, 1.75, 'ASU Coursework Supporting This Work', [C.support, '', 'Press E for full course list (CSE 485, 445, 460, 464, 330...).'], CY), 'Read ASU coursework details', () => hooks.courses());

  sSolid(2.1, 0.85, 0.85, 'desk', -3.7, 0.425, -62.9);
  addContactShadow(-3.7, -62.9, 2.8, 1.5, 0.6);
  addMonitor(-4.1, 0.86, -63.0, 0.15, 'UE5.8 // C++ BUILD');
  addMonitor(-3.3, 0.86, -63.0, -0.15, 'CSE 445 // WS NODE');
  addKeyboard(-3.7, 0.86, -62.66, 0);
  addChair(-3.55, -61.85, Math.PI + 0.28);
  addCableBundle(-2.2, -62.7, 1.8, 0.3);
  addServerRack(4.6, -63.0, -Math.PI * 0.8);
  await step('Skills workshop');

  /* =========================================================================
     5. CONTACT OFFICE
     ========================================================================= */
  addFloor(-4, 4, -74, -64);
  addCeiling(-4, 4, -74, -64, 3.8, false);
  sSolid(0.28, 3.8, 10, 'wall', -4.14, 1.9, -69);
  sSolid(5.5, 3.8, 0.28, 'wall', -1.25, 1.9, -74.14);
  sBox(2.5, 0.45, 0.28, 'wall', 2.75, 0.225, -74.14);
  sBox(2.5, 0.45, 0.28, 'wall', 2.75, 3.575, -74.14);
  addBox(1.5, -74.28, 4.0, -74.0);
  const cornerGlass = new THREE.Mesh(new THREE.PlaneGeometry(2.5, 2.9), mat.glass);
  cornerGlass.position.set(2.75, 1.9, -74.0); scene.add(cornerGlass);
  addWindowWallX(4, -74, -64, 3.8, -72.8, -65.2, 0.45, 3.35, 1, false);
  addDoorWallZ(-4, 4, -64, 3.8, 1, 'acc');
  addBaseboards(-4, 4, -74, -64, true, false);

  addRoomLight('contact', 0, 3.35, -69, 0xffad5c, 48, 22);
  addBounce(2.2, -71.2, 3.8, 4.6, 0x00f0ff, 0.16);
  addShaft(-0.3, 3.7, -70.6, 0.45, 1.65, 3.4, 0xffa64a, 0.16);
  neonLabel('CONTACT OFFICE', -1.25, 3.15, -73.84, 0, YEL, 2.7, 0.36, null, bounceGroup, glowTex);

  sSolid(2.8, 0.8, 1.05, 'desk', -0.4, 0.4, -70.8);
  addContactShadow(-0.4, -70.8, 3.6, 1.8, 0.62);
  addMonitor(0.45, 0.81, -70.95, -0.3, 'FOSTER // CONTACT');
  addKeyboard(-0.22, 0.81, -70.56, 0.08);
  addHeadphonesStand(-1.42, 0.81, -70.92, 0.45);
  addChair(-0.35, -69.55, Math.PI - 0.32);
  addDigitalClock(-3.98, 2.75, -69.2, Math.PI / 2);
  addStickyNote(-3.98, 1.72, -70.4, Math.PI / 2, 'SHIP', 'UE5.8 PR', '#fcee4a');
  addStickyNote(-3.98, 1.50, -70.18, Math.PI / 2, 'FIX', 'BUG #42', '#00f0ff');
  addPlanter(3.15, -72.85);
  // 1 Trash bin tucked cleanly into Contact Office NW corner + wall vent
  addTrashBin(-3.52, -73.38, Math.PI * 0.25, 'TRASH');
  addWallVent(3.94, -64.8, -Math.PI / 2);

  // Printed business card stack in beveled dark-steel holder
  const cardTray = box(0.28, 0.032, 0.18, mat.steel, -1.0, 0.82, -70.55);
  const cards = new THREE.Mesh(
    new THREE.BoxGeometry(0.22, 0.068, 0.128),
    [mat.paper, mat.paper, new THREE.MeshBasicMaterial({ map: cardTex }), mat.paper, mat.paper, mat.paper]
  );
  cards.position.set(-1.0, 0.865, -70.55); cards.castShadow = true; scene.add(cards);
  for (const o of [cardTray, cards]) act(o, 'Copy email (' + C.email + ')', () => { audio.click(); hooks.email(); });

  act(plaque(-2.55, 1.72, -73.84, 0, 2.25, 1.08, 'GitHub', 'FosterBright18 — Press E to open.', CY), 'Open GitHub profile', () => hooks.gh());
  act(plaque(-0.05, 1.72, -73.84, 0, 2.25, 1.08, 'LinkedIn', 'Press E to open profile.', MAG), 'Open LinkedIn profile', () => hooks.li());

  // Multi-part office printer with LCD readout & animated ejecting resume sheet
  const pr = solid(0.8, 0.8, 0.62, mat.steel, -3.35, 0.4, -66.5);
  addContactShadow(-3.35, -66.5, 1.4, 1.2, 0.56);
  const prBody = box(0.68, 0.30, 0.48, mat.dark, -3.35, 0.95, -66.5);
  box(0.56, 0.09, 0.44, mat.steel, -3.35, 0.85, -66.48); // paper cassette tray
  const prLcd = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.11), new THREE.MeshBasicMaterial({ map: printerLcdTex }));
  prLcd.position.set(-2.995, 1.02, -66.38); prLcd.rotation.y = Math.PI / 2; prLcd.rotation.z = -0.15; scene.add(prLcd);
  const prSheet = new THREE.Mesh(new THREE.PlaneGeometry(0.28, 0.36), new THREE.MeshBasicMaterial({ map: resumeSheetTex, side: THREE.DoubleSide }));
  prSheet.rotation.x = -Math.PI / 2; prSheet.position.set(-3.04, 0.97, -66.5); prSheet.visible = false; scene.add(prSheet);
  let sheetAnim = 0;
  const triggerPrint = () => {
    sheetAnim = 1.1; prSheet.visible = true; audio.printerEject();
    setTimeout(() => hooks.resume(), 420);
  };
  for (const o of [pr, prBody, prLcd]) act(o, 'Print 1-page resume', triggerPrint);

  // Multi-part espresso / drip coffee station with glass carafe, fill level & brew FSM
  const cm = solid(0.55, 0.8, 0.48, mat.steel, -3.35, 0.4, -69.5);
  addContactShadow(-3.35, -69.5, 1.1, 1.0, 0.56);
  const cmBack = box(0.26, 0.50, 0.34, mat.dark, -3.44, 1.05, -69.5);
  const cmHead = box(0.40, 0.14, 0.34, mat.steel, -3.34, 1.25, -69.5);
  const cmFace = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.32), new THREE.MeshBasicMaterial({ map: coffeeFaceTex }));
  cmFace.position.set(-3.138, 1.24, -69.5); cmFace.rotation.y = Math.PI / 2; scene.add(cmFace);
  const cmTray = box(0.20, 0.03, 0.28, mat.dark, -3.22, 0.815, -69.5);
  const carafeGlass = new THREE.Mesh(
    new THREE.CylinderGeometry(0.088, 0.095, 0.22, 12),
    new THREE.MeshStandardMaterial({ color: 0xaad4e0, transparent: true, opacity: 0.34, roughness: 0.1, metalness: 0.12, depthWrite: false })
  );
  carafeGlass.position.set(-3.21, 0.94, -69.5); scene.add(carafeGlass);
  carafeFill = new THREE.Mesh(new THREE.CylinderGeometry(0.080, 0.086, 0.16, 12), new THREE.MeshLambertMaterial({ color: 0x261409 }));
  carafeFill.position.set(-3.21, 0.90, -69.5); scene.add(carafeFill);
  const carafeHandle = box(0.024, 0.12, 0.06, mat.dark, -3.11, 0.95, -69.5);

  let steamBoost = 0;
  const puffs = Array.from({ length: 5 }, () => {
    const s = new THREE.Mesh(
      new THREE.PlaneGeometry(0.18, 0.18),
      new THREE.MeshBasicMaterial({ map: steamTex, color: 0xe6eff5, transparent: true, opacity: 0.25, depthWrite: false, side: THREE.DoubleSide })
    );
    steamGroup.add(s); return s;
  });
  const startBrew = () => {
    if (coffeeState === 'BREWING') return;
    if (coffeeState === 'FULL' || coffeeState === 'EMPTY_CUP') {
      hooks.toast('Already holding a cup! [Q] to sip, or [E] on a trash bin to toss.');
      return;
    }
    coffeeState = 'BREWING'; brewAnim = 1.1; steamBoost = 6;
    audio.brewCoffee();
    hooks.toast('Brewing fresh coffee...');
  };
  for (const o of [cm, cmBack, cmHead, cmTray, carafeGlass, carafeHandle]) act(o, 'Brew fresh coffee (take cup)', startBrew);

  // Server rack LEDs — set instanceColor ONCE at init (zero per-frame color buffer upload!)
  const ledMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(0.045, 0.032, 0.025), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), ledPos.length);
  ledPos.forEach((p, i) => {
    _dummy.position.set(p.x, p.y, p.z); _dummy.scale.setScalar(1); _dummy.rotation.set(0, 0, 0);
    _dummy.updateMatrix(); ledMesh.setMatrixAt(i, _dummy.matrix);
    _cTmp.setHex(p.kind < 0.48 ? 0x00f0ff : p.kind < 0.78 ? 0xff7728 : p.kind < 0.90 ? 0xfcee0a : 0xff2a85);
    ledMesh.setColorAt(i, _cTmp);
  });
  ledMesh.instanceMatrix.needsUpdate = true;
  if (ledMesh.instanceColor) ledMesh.instanceColor.needsUpdate = true;
  scene.add(ledMesh);

  flushStatic(mat);

  // Room culling & throttled InstancedMesh animation loop
  let rainGlassActive = true, currentRoom = 'entry', ledAcc = 0, beaconAcc = 0, flickAcc = 0, clockAcc = 0;
  const roomRanges = {
    entry:   [-16, 4],
    unomi:   [-32, -4],
    project: [-56, -24],
    skills:  [-68, -48],
    contact: [-78, -58]
  };

  anim.push((t, dt, pz = -2) => {
    // Update room visibility & light dimming smoothly (zero shader recompilation!)
    unomiVisible = pz > -34 && pz < -2;
    projVisible = pz > -58 && pz < -22;
    currentRoom = pz > -10 ? 'entry' : pz > -27 ? 'unomi' : pz > -52 ? 'project' : pz > -64 ? 'skills' : 'contact';
    for (let i = 0; i < roomLights.length; i++) {
      const rl = roomLights[i];
      const [z0, z1] = roomRanges[rl.room];
      const target = (pz >= z0 && pz <= z1) ? rl.baseInt : rl.baseInt * 0.12;
      rl.l.intensity += (target - rl.l.intensity) * Math.min(1, dt * 6);
    }

    // Spring-return tactile buttons
    for (let i = 0; i < pressables.length; i++) {
      const p = pressables[i];
      if (p.dip > 0.001 || p.flash > 0.001) {
        p.dip = Math.max(0, p.dip - dt * 6.5);
        p.flash = Math.max(0, p.flash - dt * 4.0);
        p.cap.position.y = p.restY - p.dip * 0.022;
        p.capMat.emissiveIntensity = 0.28 + p.flash * 0.65;
        if (p.sideMat) p.sideMat.emissiveIntensity = 0.24 + p.flash * 0.65;
      }
    }
    // Rare scurrying cyber-rats popping out of wall vents along baseboards
    if (!REDUCED) {
      for (let i = 0; i < rats.length; i++) {
        const r = rats[i];
        if (r.state === 'HIDDEN') {
          r.timer -= dt;
          if (r.timer <= 0) {
            r.state = 'PEEK'; r.t = 0; r.g.visible = true;
            r.g.position.set(r.sx, 0.01, r.sz);
            r.g.lookAt(r.ex, 0.01, r.ez);
          }
        } else if (r.state === 'PEEK') {
          r.t += dt;
          // Tiny cautious peek out from the vent before darting
          r.g.position.x = r.sx + Math.sin(r.t * 14) * 0.012;
          if (r.t > 1.4) { r.state = 'SCURRY'; r.t = 0; r.dur = 2.6 + rnd() * 1.4; }
        } else if (r.state === 'SCURRY') {
          r.t += dt;
          const u = Math.min(1, r.t / r.dur);
          const wx = r.sx + (r.ex - r.sx) * u + Math.sin(u * 26) * 0.08;
          const wz = r.sz + (r.ez - r.sz) * u;
          const hop = Math.abs(Math.sin(u * 38)) * 0.018;
          r.g.position.set(wx, hop, wz);
          r.g.lookAt(r.ex, hop, r.ez);
          if (u >= 1) {
            r.state = 'HIDDEN'; r.g.visible = false;
            r.timer = 18 + rnd() * 24;
          }
        }
      }
    }
    // Damped spring trash-bin swing lids
    for (let i = 0; i < trashBins.length; i++) {
      const b = trashBins[i];
      if (Math.abs(b.angle) > 0.002 || Math.abs(b.vel) > 0.002) {
        b.vel += (-b.angle * 36 - b.vel * 5.2) * dt;
        b.angle += b.vel * dt;
        b.lidPivot.rotation.x = b.angle;
      }
    }
    // Spinning studio chairs
    for (let i = 0; i < chairs.length; i++) {
      const ch = chairs[i];
      if (Math.abs(ch.vel) > 0.02) {
        ch.seatWrap.rotation.y += ch.vel * dt;
        ch.vel *= Math.max(0, 1 - dt * 1.9);
      }
    }
    // Printer resume sheet ejection
    if (sheetAnim > 0) {
      sheetAnim = Math.max(0, sheetAnim - dt);
      const u = 1 - sheetAnim / 1.1;
      prSheet.position.x = -3.04 + u * 0.22;
      if (sheetAnim === 0) setTimeout(() => { prSheet.visible = false; }, 1200);
    }
    // Local digital studio clocks (1 Hz)
    clockAcc += dt;
    if (clockAcc > 1.0) {
      clockAcc = 0;
      for (let i = 0; i < clocks.length; i++) clocks[i]();
    }
    // Coffee FSM: brew -> viewmodel sway/sip -> parabolic ballistic toss into trash bin
    if (coffeeState === 'BREWING') {
      brewAnim -= dt;
      if (carafeFill) carafeFill.scale.y = 0.25 + (1 - Math.max(0, brewAnim) / 1.1) * 0.75;
      if (brewAnim <= 0) {
        coffeeState = 'FULL'; coffeeSips = 3;
        if (cupView) cupView.visible = true;
        if (cupSteam) cupSteam.visible = true;
        if (cupLid) cupLid.rotation.z = 0;
        hooks.toast('Got hot coffee! Press [Q] to sip, or [E] on any trash bin to toss.');
      }
    } else if (coffeeState === 'FULL' || coffeeState === 'EMPTY_CUP') {
      if (cupView) {
        const sway = REDUCED ? 0 : Math.sin(t * 2.2) * 0.006;
        if (sipAnim > 0) {
          sipAnim = Math.max(0, sipAnim - dt);
          const s = Math.sin((1 - sipAnim / 0.65) * Math.PI);
          cupView.position.set(0.24 - s * 0.14, -0.22 + s * 0.14, -0.44 + s * 0.16);
          cupView.rotation.set(0.08 + s * 0.55, -0.35, 0.04);
        } else {
          cupView.position.set(0.24, -0.22 + sway, -0.44);
          cupView.rotation.set(0.08, -0.35, 0.04);
        }
        if (cupSteam && cupSteam.visible) cupSteam.material.opacity = 0.22 + Math.sin(t * 3.0) * 0.08;
      }
    } else if (coffeeState === 'THROWING' && thrownCup && throwBin) {
      throwT += dt;
      const u = Math.min(1, throwT / throwDur);
      // Parabolic ballistic trajectory into the bin mouth
      throwPos.lerpVectors(throwP0, throwP1, u);
      throwPos.y += 4.0 * 0.45 * u * (1 - u);
      thrownCup.position.copy(throwPos);
      thrownCup.rotation.set(u * 6.5, u * 3.2, u * 2.4);
      if (u >= 0.72 && throwBin.angle > -0.25) throwBin.vel = -8.5;
      if (u >= 1) {
        thrownCup.visible = false;
        coffeeState = 'EMPTY';
        cupsTossed++;
        hooks.toast(`Nice shot! Cups tossed: ${cupsTossed}`);
      }
    }

    steamBoost = Math.max(0, steamBoost - dt);
    if (!REDUCED && rainGlassActive) rainGlassTex.offset.y = (t * 0.22) % 1;
    if (summitBeacon && !REDUCED && projVisible) {
      summitBeacon.rotation.y = t * 1.4;
      summitBeacon.position.y = 6.12 + Math.sin(t * 2.2) * 0.12;
    }

    // Throttle LED & beacon uploads to ~8 Hz
    ledAcc += dt;
    if (!REDUCED && ledAcc > 0.125) {
      ledAcc = 0;
      for (let i = 0; i < ledPos.length; i++) {
        const p = ledPos[i];
        _dummy.position.set(p.x, p.y, p.z);
        _dummy.scale.setScalar(Math.sin(t * (2.5 + (i & 3)) + p.phase) > -0.25 ? 1 : 0.001);
        _dummy.rotation.set(0, 0, 0);
        _dummy.updateMatrix();
        ledMesh.setMatrixAt(i, _dummy.matrix);
      }
      ledMesh.instanceMatrix.needsUpdate = true;
    }

    beaconAcc += dt;
    if (!REDUCED && beaconAcc > 0.15) {
      beaconAcc = 0;
      for (let i = 0; i < beacons.length; i++) {
        const b = beacons[i];
        _dummy.position.set(b.x, b.y, b.z);
        _dummy.scale.setScalar(Math.sin(t * 2.1 + b.phase) > 0.25 ? 1 : 0.001);
        _dummy.rotation.set(0, 0, 0);
        _dummy.updateMatrix();
        beaconMesh.setMatrixAt(i, _dummy.matrix);
      }
      beaconMesh.instanceMatrix.needsUpdate = true;
    }

    // Flying cars (only animate visible activeCars slice)
    for (let i = 0; i < activeCars; i++) {
      const c = cars[i];
      if (!REDUCED) {
        if (c.axis === 'z') { c.z += c.dir * c.speed * dt; if (c.z > 52) c.z = -118; if (c.z < -118) c.z = 52; }
        else { c.x += c.dir * c.speed * dt; if (c.x > 80) c.x = -80; if (c.x < -80) c.x = 80; }
      }
      _dummy.rotation.set(0, c.axis === 'z' ? 0 : Math.PI / 2, 0);
      _dummy.scale.setScalar(1);
      _dummy.position.set(c.x, c.y, c.z); _dummy.updateMatrix(); carBodyMesh.setMatrixAt(i, _dummy.matrix);
      const dx = c.axis === 'x' ? c.dir * 1.15 : 0, dz = c.axis === 'z' ? c.dir * 1.15 : 0;
      _dummy.position.set(c.x + dx, c.y, c.z + dz); _dummy.updateMatrix(); carHeadMesh.setMatrixAt(i, _dummy.matrix);
      _dummy.position.set(c.x - dx, c.y, c.z - dz); _dummy.updateMatrix(); carTailMesh.setMatrixAt(i, _dummy.matrix);
    }
    carBodyMesh.count = carHeadMesh.count = carTailMesh.count = activeCars;
    carBodyMesh.instanceMatrix.needsUpdate = true;
    carHeadMesh.instanceMatrix.needsUpdate = true;
    carTailMesh.instanceMatrix.needsUpdate = true;

    if (rainMesh.visible) {
      for (let i = 0; i < activeRain; i++) {
        const r = drops[i];
        if (!REDUCED) { r.y -= r.speed * dt; if (r.y < -4) r.y = 13; }
        _dummy.position.set(r.x, r.y, r.z); _dummy.scale.setScalar(1); _dummy.rotation.set(0, 0, 0.08);
        _dummy.updateMatrix(); rainMesh.setMatrixAt(i, _dummy.matrix);
      }
      rainMesh.count = activeRain;
      rainMesh.instanceMatrix.needsUpdate = true;
    }

    flickAcc += dt;
    if (!REDUCED && flickAcc > 0.08) {
      flickAcc = 0;
      for (let i = 0; i < flickers.length; i++) {
        const s = Math.sin(t * (11 + i * 5)) * Math.sin(t * 27.3 + i);
        flickers[i].material.opacity = s > 0.94 ? 0.65 : 1.0;
      }
      for (let i = 0; i < billboards.length; i++) billboards[i].material.opacity = 0.84 + Math.sin(t * 1.4 + i) * 0.07;
    }

    if (steamGroup.visible) {
      if (pz < -58) {
        for (let i = 0; i < puffs.length; i++) {
          const s = puffs[i], k = ((REDUCED ? 0.3 : t * 0.55) + i / 5) % 1;
          s.position.set(-3.35 + Math.sin(k * 8 + i) * 0.045, 1.32 + k * 0.72, -69.5);
          s.scale.setScalar(0.75 + k * 1.6);
          s.material.opacity = (1 - k) * (steamBoost > 0 ? 0.60 : 0.24);
        }
      }
      for (let i = 0; i < citySteam.length; i++) {
        const s = citySteam[i], k = ((REDUCED ? 0.4 : t * 0.12) + s.userData.phase) % 1;
        s.position.set(s.userData.bx, -2 + k * 15, s.userData.bz);
        s.scale.setScalar(0.85 + k * 1.45);
        s.material.opacity = (1 - k) * 0.16;
      }
    }
  });

  function quality(lvl) {
    if (lvl === 'low') {
      rainMesh.visible = false; activeRain = 0;
      activeCars = 50;
      bounceGroup.visible = false;
      steamGroup.visible = false;
      shaftGroup.visible = false;
      rainGlassActive = false;
      shadowSpots.forEach(s => { s.castShadow = false; });
      hemi.intensity = 1.45;
      mat.floor.envMapIntensity = 0.42;
    } else if (lvl === 'medium') {
      rainMesh.visible = !REDUCED; activeRain = 80;
      activeCars = 90;
      bounceGroup.visible = true;
      steamGroup.visible = false;
      shaftGroup.visible = false;
      rainGlassActive = true;
      shadowSpots.forEach(s => { s.castShadow = false; });
      hemi.intensity = 1.35;
      mat.floor.envMapIntensity = 0.56;
    } else {
      rainMesh.visible = !REDUCED; activeRain = rainTotal;
      activeCars = carTotal;
      bounceGroup.visible = true;
      steamGroup.visible = true;
      shaftGroup.visible = true;
      rainGlassActive = true;
      shadowSpots.forEach(s => { s.castShadow = true; });
      hemi.intensity = 1.30;
      mat.floor.envMapIntensity = 0.62;
    }
  }

  await step('Contact office');
  return {
    list,
    quality,
    attachViewmodel,
    sipCoffee,
    getCupHud,
    getRoom: () => currentRoom,
    update: (t, dt, pz) => { for (let i = 0; i < anim.length; i++) anim[i](t, dt, pz); },
    areas: [
      { n: 'Entry hall', x: 0, z: -2.6, yaw: 0 },
      { n: 'UNOMi Emotion Engine showcase', x: -1.2, z: -12.8, yaw: 0.45 },
      { n: 'Project hall (Battle Tetris & Surf)', x: 0, z: -33.2, yaw: 0 },
      { n: 'Sky overlook & Parkour start', x: 12.8, z: -33.8, yaw: 0 },
      { n: 'Skills & ASU coursework', x: 0, z: -58, yaw: Math.PI / 2 },
      { n: 'Contact office', x: 0, z: -67.2, yaw: 0 }
    ],
    tour: [
      [0, -4, 0, -10, 2.5],
      [-1.8, -14.5, -6.9, -15.5, 4.2],
      [-0.4, -18.2, 2.6, -18.0, 4.2],
      [0, -28, -2.0, -28, 1.5],
      [0, -35.5, 0, -41.0, 3.8],
      [-4.2, -37.2, -7.2, -40.8, 3.8],
      [4.2, -38.5, 7.4, -42.6, 2.8],
      [0, -49.5, 0, -58, 0.4],
      [0, -58, 5.5, -58, 3.8],
      [0, -68.2, -0.4, -73.8, 4.0]
    ]
  };
}
