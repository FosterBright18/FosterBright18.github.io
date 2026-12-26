// Authors every tiling PBR / FX texture procedurally and writes GPU-compressed KTX2 (Basis Universal)
// with full mip chains into assets/textures/. Output is committed, so visitors never run this.
//   npm run bake            (all)      node tools/bake-textures.mjs caustics   (one set)
// Channel packing: *_orm = R ambient occlusion, G roughness, B metalness (three.js/glTF convention).
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { encodeToKTX2 } from 'ktx2-encoder';

const OUT = fileURLToPath(new URL('../assets/textures/', import.meta.url));
mkdirSync(OUT, { recursive: true });
const only = process.argv.slice(2);

/* ---- seamless noise ---- */
const clamp01 = v => v < 0 ? 0 : v > 1 ? 1 : v;
const sstep = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const mix = (a, b, t) => a + (b - a) * t;
const mod = (a, n) => ((a % n) + n) % n;
function hash(ix, iy, p, s) {
  let n = Math.imul(mod(ix, p), 374761393) + Math.imul(mod(iy, p), 668265263) + Math.imul(s, 1442695041);
  n = (n ^ (n >>> 13)) | 0; n = Math.imul(n, 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
function noise(u, v, p, s) {
  const x = u * p, y = v * p, ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
  const sx = fx * fx * fx * (fx * (fx * 6 - 15) + 10), sy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  return mix(mix(hash(ix, iy, p, s), hash(ix + 1, iy, p, s), sx), mix(hash(ix, iy + 1, p, s), hash(ix + 1, iy + 1, p, s), sx), sy);
}
function fbm(u, v, p, oct, s) {
  let a = 0.5, sum = 0, n = 0;
  for (let i = 0; i < oct; i++) { sum += noise(u, v, p, s + i * 31) * a; n += a; a *= 0.5; p *= 2; }
  return sum / n;
}
// Distance to nearest / second-nearest feature point on a wrapped grid (caustic cell walls)
function worley(u, v, p, s) {
  const x = u * p, y = v * p, ix = Math.floor(x), iy = Math.floor(y);
  let d1 = 9, d2 = 9;
  for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
    const cx = ix + i, cy = iy + j;
    const d = Math.hypot(cx + hash(cx, cy, p, s) - x, cy + hash(cx, cy, p, s + 7) - y);
    if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
  }
  return [d1, d2];
}

/* ---- image helpers ---- */
const image = (S, f) => {
  const d = new Uint8Array(S * S * 4);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const p = f((x + 0.5) / S, (y + 0.5) / S), o = (y * S + x) * 4;
    d[o] = clamp01(p[0]) * 255; d[o + 1] = clamp01(p[1]) * 255; d[o + 2] = clamp01(p[2]) * 255; d[o + 3] = (p[3] === undefined ? 1 : clamp01(p[3])) * 255;
  }
  return { S, d };
};
const normalFrom = (S, h, strength) => {
  const H = new Float32Array(S * S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) H[y * S + x] = h((x + 0.5) / S, (y + 0.5) / S);
  const at = (x, y) => H[mod(y, S) * S + mod(x, S)];
  return image(S, (u, v) => {
    const x = Math.floor(u * S), y = Math.floor(v * S);
    const dx = (at(x + 1, y) - at(x - 1, y)) * strength, dy = (at(x, y + 1) - at(x, y - 1)) * strength;
    const l = 1 / Math.hypot(dx, dy, 1);
    return [-dx * l * 0.5 + 0.5, -dy * l * 0.5 + 0.5, l * 0.5 + 0.5];
  });
};
async function save(name, img, { srgb = false, uastc = false, normal = false, q = 190 } = {}) {
  const log = console.log; console.log = () => {}; // the wasm encoder is chatty
  const out = await encodeToKTX2(new Uint8Array([1]), {
    imageDecoder: async () => ({ width: img.S, height: img.S, data: img.d }),
    isUASTC: uastc, isNormalMap: normal, isPerceptual: srgb, isSetKTX2SRGBTransferFunc: srgb,
    generateMipmap: true, needSupercompression: uastc, qualityLevel: q, compressionLevel: 2,
    enableRDO: uastc, rdoQualityLevel: 1.0
  });
  console.log = log;
  writeFileSync(OUT + name + '.ktx2', out);
  console.log(name.padEnd(16), `${img.S}px`, uastc ? 'UASTC+zstd' : 'ETC1S     ', (out.byteLength / 1024).toFixed(0) + ' KB');
}

/* ---- texture sets ---- */
const sets = {
  // Glossy bathhouse floor tile, 2x2 pillow-edged tiles per repeat with a faint swirl inlay
  async tile() {
    const S = 512;
    const cell = (u, v) => {
      const x = (u * 2) % 1, y = (v * 2) % 1, id = Math.floor(u * 2) + Math.floor(v * 2) * 2;
      const e = Math.min(x, 1 - x, y, 1 - y);
      const r = Math.hypot(x - 0.5, y - 0.5);
      return { x, y, id, e, r };
    };
    const inlay = c => {
      const a = Math.atan2(c.y - 0.5, c.x - 0.5) + c.id * 1.57;
      const ring = sstep(0.012, 0.004, Math.abs(c.r - (0.31 + 0.018 * Math.sin(a * 2))));
      const inner = sstep(0.009, 0.003, Math.abs(c.r - 0.25)) * sstep(-0.2, 0.6, Math.sin(a));
      return Math.max(ring, inner * 0.8);
    };
    await save('tile_albedo', image(S, (u, v) => {
      const c = cell(u, v), g = sstep(0.013, 0.006, c.e), n = fbm(u, v, 4, 4, 11), k = inlay(c);
      const base = 0.80 + (n - 0.5) * 0.05 + (c.id % 3 ? 0.012 : -0.01) - c.r * 0.05;
      const col = [base * 0.90, base * 0.985, base * 1.02];
      const t = [0.36, 0.70, 0.80], gr = [0.50, 0.70, 0.76];
      return [0, 1, 2].map(i => mix(mix(col[i], t[i], k * 0.34), gr[i], g * 0.85));
    }), { srgb: true });
    await save('tile_normal', normalFrom(S, (u, v) => {
      const c = cell(u, v);
      return sstep(0.0, 0.040, c.e) * 0.62 - inlay(c) * 0.10 + (fbm(u, v, 3, 2, 61) - 0.5) * 0.35;
    }, 3.2), { uastc: true, normal: true });
    await save('tile_orm', image(S, (u, v) => {
      const c = cell(u, v), g = sstep(0.013, 0.006, c.e), n = fbm(u, v, 5, 3, 23);
      return [mix(1, 0.62, g) - sstep(0.03, 0.0, c.e) * 0.12, mix(0.10 + n * 0.10 + inlay(c) * 0.14, 0.62, g), 0];
    }));
  },
  // White lacquer wall panel, 2x2 per 2.5 m with a pillowed bevel and brushed aluminium reveal
  async panel() {
    const S = 512, R = 0.055;
    const sd = (u, v) => {
      const x = Math.abs((u * 2) % 1 - 0.5), y = Math.abs((v * 2) % 1 - 0.5);
      const qx = x - (0.492 - R), qy = y - (0.492 - R);
      return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - R; // <0 inside panel
    };
    await save('panel_albedo', image(S, (u, v) => {
      const d = sd(u, v), g = sstep(-0.002, 0.003, d), n = fbm(u, v, 5, 4, 41);
      const b = 0.915 + (n - 0.5) * 0.035 - sstep(-0.05, 0.0, d) * 0.03;
      return [mix(b * 0.955, 0.58, g), mix(b * 0.995, 0.74, g), mix(b * 1.01, 0.81, g)];
    }), { srgb: true });
    await save('panel_normal', normalFrom(S, (u, v) => {
      const d = sd(u, v);
      return Math.sqrt(clamp01(-d / 0.03)) * 0.75 + (fbm(u, v, 3, 2, 83) - 0.5) * 0.18;
    }, 3.0), { uastc: true, normal: true });
    await save('panel_orm', image(S, (u, v) => {
      const d = sd(u, v), g = sstep(-0.002, 0.003, d), n = fbm(u, v, 6, 3, 97);
      return [mix(1, 0.58, g) - sstep(-0.012, 0.0, d) * 0.1, mix(0.20 + n * 0.10, 0.40, g), g * 0.25];
    }));
  },
  // Perforated aqua anodised skyway deck, 8x8 round holes per repeat
  async deck() {
    const S = 256;
    const f = (u, v) => {
      const row = Math.floor(v * 8), x = mod(u * 8 + (row % 2) * 0.5, 1) - 0.5, y = (v * 8) % 1 - 0.5;
      return { r: Math.hypot(x, y), rib: Math.min((u * 2) % 1, 1 - (u * 2) % 1) };
    };
    await save('deck_albedo', image(S, (u, v) => {
      const c = f(u, v), h = sstep(0.30, 0.27, c.r), n = fbm(u, v, 4, 3, 7), b = 0.80 + (n - 0.5) * 0.06;
      return [mix(b * 0.86, 0.10, h), mix(b, 0.42, h), mix(b * 1.03, 0.52, h)];
    }), { srgb: true });
    await save('deck_normal', normalFrom(S, (u, v) => { const c = f(u, v); return sstep(0.26, 0.38, c.r); }, 2.2), { uastc: true, normal: true });
    await save('deck_orm', image(S, (u, v) => {
      const c = f(u, v), h = sstep(0.30, 0.27, c.r), n = fbm(u, v, 24, 2, 71);
      return [mix(1, 0.45, h), mix(0.24 + n * 0.16, 0.7, h), mix(0.55, 0, h)];
    }));
  },
  // Tileable caustic web (three warped worley layers); sampled twice and min()-ed in GLSL for motion
  async caustics() {
    await save('caustics', image(512, (u, v) => {
      const wx = (fbm(u, v, 3, 3, 5) - 0.5) * 0.16, wy = (fbm(u, v, 3, 3, 9) - 0.5) * 0.16;
      let c = 0;
      for (const [p, s, a] of [[5, 13, 0.62], [8, 29, 0.42], [13, 53, 0.2]]) {
        const [d1, d2] = worley(u + wx, v + wy, p, s);
        c += Math.pow(1 - clamp01((d2 - d1) * 1.25), 5) * a;
      }
      c = clamp01(c);
      return [c, c, c];
    }), { q: 160 });
  },
  async water() {
    await save('water_normal', normalFrom(512, (u, v) => {
      const w = (fbm(u, v, 3, 2, 15) - 0.5) * 0.12;
      return fbm(u + w, v - w, 5, 5, 3) * 1.3 + (1 - Math.abs(fbm(u - w, v + w, 7, 4, 44) * 2 - 1)) * 0.5;
    }, 9), { uastc: true, normal: true });
  },
  // Cumulus tile: RGB = density, A = sun-facing light term
  async clouds() {
    const S = 1024, D = new Float32Array(S * S);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const u = x / S, v = y / S;
      const base = fbm(u, v, 4, 6, 101), puff = 1 - worley(u + (base - 0.5) * 0.08, v, 11, 33)[0] * 0.9;
      const billow = 1 - worley(u, v + (base - 0.5) * 0.05, 26, 67)[0] * 0.9;
      D[y * S + x] = clamp01(sstep(0.50, 0.80, base * 0.80 + puff * 0.20 + billow * 0.07));
    }
    const at = (x, y) => D[mod(y, S) * S + mod(x, S)];
    await save('clouds', image(S, (u, v) => {
      const x = Math.floor(u * S), y = Math.floor(v * S), d = at(x, y);
      let occ = 0; for (let i = 1; i <= 6; i++) occ += at(x + i * 5, y + i * 3);
      const l = clamp01(1.06 - occ / 6 * 0.60 - d * 0.10);
      return [d, d, d, l];
    }), { q: 170 });
  },
  // 2x2 sprite atlas: [0,0] contact shadow  [1,0] soft glow  [0,1] vapour puff  [1,1] star glint
  async sprites() {
    await save('sprites', image(512, (u, v) => {
      const qx = Math.floor(u * 2), qy = Math.floor(v * 2), x = (u * 2) % 1 * 2 - 1, y = (v * 2) % 1 * 2 - 1, r = Math.hypot(x, y);
      let a;
      if (!qx && !qy) { const k = Math.pow(Math.pow(Math.abs(x), 3) + Math.pow(Math.abs(y), 3), 1 / 3); a = Math.pow(sstep(0.96, 0.25, k), 1.3); }
      else if (qx && !qy) a = Math.pow(clamp01(1 - r), 2.2);
      else if (!qx) a = Math.pow(clamp01(1 - r), 1.3) * (0.35 + 0.65 * fbm(x * 0.5 + 0.5, y * 0.5 + 0.5, 5, 4, 77));
      else a = clamp01(Math.pow(clamp01(1 - r), 6) + Math.pow(clamp01(1 - Math.abs(x)), 2) * Math.pow(clamp01(1 - Math.abs(y) * 14), 2) + Math.pow(clamp01(1 - Math.abs(y)), 2) * Math.pow(clamp01(1 - Math.abs(x) * 14), 2));
      return [1, 1, 1, a];
    }), { uastc: true });
  }
};

for (const [k, f] of Object.entries(sets)) if (!only.length || only.includes(k)) await f();
