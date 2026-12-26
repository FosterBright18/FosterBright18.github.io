// Per-room static batching. Each room collapses to: walls, props, glass, decals, sunbeams, and one signage atlas.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// [sRGB hex, roughness, metalness, glow]
export const GLOSS = {
  steel: [0xdcebf2, 0.20, 0.62, 0], dark: [0x9fcfe0, 0.26, 0.10, 0], black: [0x0a62a8, 0.10, 0.12, 0], trim: [0xf2fbff, 0.18, 0.05, 0],
  duct: [0x6fd3ea, 0.12, 0.10, 0.10], desk: [0xecf8fc, 0.13, 0.03, 0], paper: [0xfbfaf4, 0.8, 0, 0.10], lampHousing: [0xf4fcff, 0.2, 0.2, 0.05],
  acrylic: [0x7fd8f0, 0.08, 0.05, 0.14], acrylicWarm: [0xffc48a, 0.08, 0.05, 0.12], acrylicLime: [0xb7e88a, 0.08, 0.05, 0.12], acrylicSky: [0xa9b8f8, 0.08, 0.05, 0.12],
  acc: [0xff8a1f, 0.2, 0, 0.62], amber: [0xffe2a0, 0.2, 0, 0.62], yellow: [0x8edb1c, 0.2, 0, 0.55], cyan: [0x18c4f0, 0.2, 0, 0.60], mag: [0x7d8cff, 0.2, 0, 0.60],
  ceilPanel: [0xffffff, 0.3, 0, 0.62], btnCyan: [0x16b9ea, 0.08, 0.05, 0.25], btnAcc: [0xff8a1f, 0.08, 0.05, 0.25], btnYellow: [0x7fce14, 0.08, 0.05, 0.25], btnMag: [0x6f7dfa, 0.08, 0.05, 0.25],
  fabric: [0x2fb6d8, 0.42, 0, 0], leaf: [0x4fc22a, 0.22, 0, 0.05], leafDeep: [0x2b9a34, 0.24, 0, 0.03], soil: [0x7a5a3c, 0.9, 0, 0], pot: [0xf7fcfe, 0.10, 0.02, 0],
  rubber: [0x3b6f86, 0.6, 0, 0], red: [0xf0432e, 0.10, 0.05, 0.05], bin: [0xc9ecf5, 0.16, 0.05, 0], coffee: [0x3a1e0e, 0.2, 0, 0], cavity: [0x0c3a50, 0.8, 0, 0],
  frogGreen: [0x3fae35, 0.10, 0.02, 0.05], frogGold: [0xf0a000, 0.10, 0.02, 0.05], frogCoral: [0xf2573f, 0.10, 0.02, 0.05], frogBlue: [0x1c7fe0, 0.10, 0.02, 0.05], frogSpot: [0x256b2c, 0.16, 0, 0], pond: [0x1f7f78, 0.04, 0.05, 0.10], petal: [0xfff4fa, 0.22, 0, 0.12],
  rat: [0xb9c3ca, 0.6, 0, 0], ratPink: [0xf3b8bd, 0.5, 0, 0], eye: [0x101418, 0.1, 0, 0], skin: [0xf0c4a4, 0.45, 0, 0], hair: [0x3c2b22, 0.4, 0, 0],
  shirt: [0x25b8e6, 0.2, 0, 0], pants: [0xf0f7fa, 0.3, 0, 0], cupLid: [0xffffff, 0.2, 0, 0], grass: [0x63c62b, 0.55, 0, 0], sand: [0xfbeecb, 0.7, 0, 0], trunk: [0x9a7448, 0.8, 0, 0]
};

const _m = new THREE.Matrix4(), _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _one = new THREE.Vector3(1, 1, 1);
export const xform = (x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, out = new THREE.Matrix4()) =>
  out.compose(_p.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz)), _one);

// 24-vertex chamfered box: edge quads share the flat faces' normals, so a 44-triangle box shades like a rounded bevel.
export function bevelBox(w, h, d, r = 0.022) {
  const H = [w / 2, h / 2, d / 2]; r = Math.min(r, w * 0.3, h * 0.3, d * 0.3);
  const pos = [], nor = [], idx = [];
  const id = (i, si, sj, sk) => (i * 2 + (si > 0)) * 4 + (sj > 0) * 2 + (sk > 0);
  for (let i = 0; i < 3; i++) for (const s of [-1, 1]) for (const a of [-1, 1]) for (const b of [-1, 1]) {
    const v = [0, 0, 0], n = [0, 0, 0], j = (i + 1) % 3, k = (i + 2) % 3;
    v[i] = s * H[i]; v[j] = a * (H[j] - r); v[k] = b * (H[k] - r); n[i] = s;
    pos.push(...v); nor.push(...n);
  }
  const P = n => [pos[n * 3], pos[n * 3 + 1], pos[n * 3 + 2]];
  const tri = (a, b, c) => { // the solid is convex and centred, so "outward" is just the sign of n . a
    const A = P(a), B = P(b), D = P(c), u = B.map((v, i) => v - A[i]), w2 = D.map((v, i) => v - A[i]);
    const n = [u[1] * w2[2] - u[2] * w2[1], u[2] * w2[0] - u[0] * w2[2], u[0] * w2[1] - u[1] * w2[0]];
    n[0] * (A[0] + B[0] + D[0]) + n[1] * (A[1] + B[1] + D[1]) + n[2] * (A[2] + B[2] + D[2]) >= 0 ? idx.push(a, b, c) : idx.push(a, c, b);
  };
  for (let i = 0; i < 3; i++) for (const s of [-1, 1]) {
    tri(id(i, s, -1, -1), id(i, s, 1, -1), id(i, s, 1, 1)); tri(id(i, s, -1, -1), id(i, s, 1, 1), id(i, s, -1, 1));
    for (const t of [-1, 1]) { // edge between face i and face j
      const j = (i + 1) % 3, A = b => id(i, s, t, b), B = b => id(j, t, b, s);
      tri(A(-1), A(1), B(1)); tri(A(-1), B(1), B(-1));
    }
  }
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) tri(id(0, x, y, z), id(1, y, z, x), id(2, z, x, y));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setIndex(idx);
  return g;
}

const fill4 = (g, name, a, b, c, d) => {
  const n = g.attributes.position.count, arr = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) { arr[i * 4] = a; arr[i * 4 + 1] = b; arr[i * 4 + 2] = c; arr[i * 4 + 3] = d; }
  g.setAttribute(name, new THREE.BufferAttribute(arr, 4, true));
};
const ensureIndex = g => { if (!g.index) g.setIndex([...Array(g.attributes.position.count).keys()]); return g; };

// Strips a geometry to the gloss layout (position, normal, aCol, aMat)
export function gloss(geo, key, mtx) {
  const spec = GLOSS[key]; if (!spec) throw new Error('Unknown gloss key: ' + key);
  const g = ensureIndex(geo);
  for (const n of Object.keys(g.attributes)) if (n !== 'position' && n !== 'normal') g.deleteAttribute(n);
  fill4(g, 'aCol', spec[0] >> 16 & 255, spec[0] >> 8 & 255, spec[0] & 255, 255);
  fill4(g, 'aMat', spec[1] * 255, spec[2] * 255, spec[3] * 255, 0);
  if (mtx) g.applyMatrix4(mtx);
  g.morphAttributes = {}; g.clearGroups();
  return g;
}
// parts: [geometry, key, x, y, z, rx, ry, rz][] -> one draw-call-sized geometry
export function glossGroup(parts) {
  const gs = parts.map(([geo, key, ...t]) => gloss(geo, key, xform(...t)));
  const out = mergeGeometries(gs, false); gs.forEach(g => g.dispose());
  return out;
}

export class Room {
  constructor(name, parent) {
    this.name = name;
    this.shell = new THREE.Group(); this.inner = new THREE.Group(); // shell is always frustum-tested, inner is portal-culled
    this.shell.name = name + ':shell'; this.inner.name = name + ':inner';
    parent.add(this.shell, this.inner);
    this.geo = { wall: [], structure: [], props: [], shellGlass: [], glass: [], decal: [], shaft: [] };
  }
  push(layer, g) { this.geo[layer].push(g); }

  pane(layer, w, h, mtx, tint = 0xbfeefa, alpha = 0.10) {
    const g = new THREE.PlaneGeometry(w, h), p = g.attributes.position, e = new Float32Array(p.count * 4);
    for (let i = 0; i < p.count; i++) { e[i * 4] = p.getX(i); e[i * 4 + 1] = p.getY(i); e[i * 4 + 2] = w / 2; e[i * 4 + 3] = h / 2; }
    g.setAttribute('aEdge', new THREE.BufferAttribute(e, 4)); g.deleteAttribute('uv');
    fill4(g, 'aTint', tint >> 16 & 255, tint >> 8 & 255, tint & 255, alpha * 255);
    this.push(layer, g.applyMatrix4(mtx));
  }
  // quadrant of assets/textures/sprites.ktx2: 0 contact shadow, 1 glow
  decal(x, z, w, d, quad, hex, alpha, y = 0.012) {
    const g = new THREE.PlaneGeometry(w, d), uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.004 + uv.getX(i) * 0.492 + quad * 0.5, 0.004 + uv.getY(i) * 0.492);
    g.deleteAttribute('normal'); fill4(g, 'color', hex >> 16 & 255, hex >> 8 & 255, hex & 255, alpha * 255);
    this.push('decal', g.applyMatrix4(xform(x, y, z, -Math.PI / 2)));
  }
  shaft(x, y, z, rt, rb, h, hex, k) {
    const g = new THREE.CylinderGeometry(rt, rb, h, 18, 1, true);
    fill4(g, 'aTint', hex >> 16 & 255, hex >> 8 & 255, hex & 255, k * 255);
    this.push('shaft', g.applyMatrix4(xform(x, y - h / 2, z)));
  }

  flush(mats) {
    const make = (layer, mat, group, cast, receive, order = 0) => {
      const gs = this.geo[layer]; if (!gs.length) return null;
      const g = gs.length > 1 ? mergeGeometries(gs, false) : gs[0];
      if (!g) throw new Error(`Batch merge failed: ${this.name}/${layer}`);
      if (gs.length > 1) gs.forEach(x => x.dispose());
      g.computeBoundingSphere();
      const m = new THREE.Mesh(g, mat);
      m.name = `${this.name}:${layer}`; m.castShadow = cast; m.receiveShadow = receive; m.renderOrder = order;
      m.matrixAutoUpdate = false; group.add(m);
      return m;
    };
    make('wall', mats.wall, this.shell, true, true);
    make('structure', mats.gloss, this.shell, true, true);
    make('props', mats.gloss, this.inner, true, true, -1); // nearest things first, so they mask the shell and lagoon
    make('decal', mats.decal, this.inner, false, false, 1);
    make('shellGlass', mats.glass, this.shell, false, false, 2);
    make('glass', mats.glass, this.inner, false, false, 3);
    this.shafts = make('shaft', mats.shaft, this.inner, false, false, 4);
    this.geo = null;
  }
}
