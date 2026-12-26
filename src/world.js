// The walkable building. Layout, collision, copy and interactions live here; how things LOOK lives in
// aero.js (materials), batch.js (static batching), signage.js (atlases) and environment.js (lagoon + sky).
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { C } from './content.js';
import { addBox, addPlatform, clearCollision } from './collision.js';
import { U, FOG, SUN_DIR, loadTextures, aeroStandard, makeGlass, makeShaftMat } from './aero.js';
import { Room, bevelBox, gloss, glossGroup, xform } from './batch.js';
import { Atlas, SANS, PPM, ACC, YEL, CY, MAG, INK, BODY, makeCanvas, rr, card, screenBg, pill, plaqueArt } from './signage.js';
import { bakeSky, buildEnvironment, WATER_Y } from './environment.js';
import * as audio from './audio.js';
import { LOCAL, sources } from './media.js';

const REDUCED = matchMedia('(prefers-reduced-motion: reduce)').matches;
const PI = Math.PI;
const GLOW_KEY = { [ACC]: 'acc', [YEL]: 'yellow', [CY]: 'cyan', [MAG]: 'mag' };
const SLAB_KEY = { [ACC]: 'acrylicWarm', [YEL]: 'acrylicLime', [CY]: 'acrylic', [MAG]: 'acrylicSky' };
const BTN_KEY = { [ACC]: 'btnAcc', [YEL]: 'btnYellow', [CY]: 'btnCyan', [MAG]: 'btnMag' };

export async function build(scene, hooks, step, renderer) {
  let mood = 0, seed = 13;
  const list = [], anim = [], disposables = [];
  const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  clearCollision();

  const caps = renderer.capabilities.getMaxAnisotropy();
  const worldAniso = Math.min(4, caps), signAniso = Math.min(8, caps);
  const coarse = matchMedia('(pointer:coarse)').matches;

  scene.background = null;
  scene.fog = new THREE.FogExp2(FOG.color, FOG.density);

  const { tex, ktx2 } = await loadTextures(renderer, worldAniso);
  await step('Atmosphere & IBL');
  const sky = bakeSky(renderer);
  scene.environment = sky.env.texture;
  disposables.push(sky.cube, sky.env, ...Object.values(tex));

  /* =========================================================================
     MATERIALS (one program each; colour/roughness/metal/glow are per-vertex on gloss)
     ========================================================================= */
  const glossMat = aeroStandard({ roughness: 1, metalness: 1, envMapIntensity: 0.95 }, 'gloss');
  const hotGloss = aeroStandard({ roughness: 1, metalness: 1, envMapIntensity: 0.95 }, 'gloss', { uGlow: { value: 0 } }); // pressed buttons
  const surface = (set, mode, params, extra) => aeroStandard({
    map: tex[set + '_albedo'], normalMap: tex[set + '_normal'],
    aoMap: tex[set + '_orm'], roughnessMap: tex[set + '_orm'], metalnessMap: tex[set + '_orm'],
    roughness: 1, metalness: 1, ...params
  }, mode, extra);
  const floorMat = (set, x0, x1, z0, z1, h) => surface(set, 'floor',
    { normalScale: new THREE.Vector2(0.7, 0.7), envMapIntensity: 0.42 },
    {
      uRoom: { value: sky.cube.texture }, uRefl: { value: 1 },
      uBoxMin: { value: new THREE.Vector3(x0, -0.02, z0) }, uBoxMax: { value: new THREE.Vector3(x1, h, z1) },
      uBoxPos: { value: new THREE.Vector3((x0 + x1) / 2, 1.5, (z0 + z1) / 2) }
    });
  const mats = {
    gloss: glossMat, glass: makeGlass(), shaft: makeShaftMat(),
    wall: surface('panel', 'wall', { normalScale: new THREE.Vector2(0.8, 0.8), envMapIntensity: 0.62 }),
    decal: new THREE.MeshBasicMaterial({ map: tex.sprites, vertexColors: true, transparent: true, depthWrite: false, fog: false })
  };
  const deckMat = floorMat('deck', -200, 200, -200, 200, 60);
  const hitMat = new THREE.MeshBasicMaterial();
  const screenMatOf = t => new THREE.MeshBasicMaterial({ map: t, toneMapped: false });
  const puffGeo = (s) => {
    const g = new THREE.PlaneGeometry(s, s), uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, 0.004 + uv.getX(i) * 0.492, 0.504 + uv.getY(i) * 0.492);
    return g;
  };
  const puffMat = o => new THREE.MeshBasicMaterial({ map: tex.sprites, transparent: true, opacity: o, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });

  await step('Procedural PBR textures');

  /* =========================================================================
     LIGHTING: one sun with one static shadow map, one hemisphere, one baked probe
     ========================================================================= */
  const hemi = new THREE.HemisphereLight(0xe2f7ff, 0x9fdcd8, 0.85);
  const sun = new THREE.DirectionalLight(0xfff1d4, 2.5);
  sun.position.set(0, 0, -45).addScaledVector(SUN_DIR, 60); sun.target.position.set(0, 0, -45);
  sun.castShadow = true;
  sun.shadow.camera.up.set(0, 0, 1); // building's long axis runs along the map's long axis
  Object.assign(sun.shadow.camera, { left: -17, right: 17, top: 50, bottom: -50, near: 14, far: 104 });
  sun.shadow.mapSize.set(coarse ? 512 : 1024, coarse ? 1024 : 2048);
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.035; sun.shadow.radius = 2.2;
  scene.add(hemi, sun, sun.target);

  /* =========================================================================
     ROOM CONTEXT + EMITTERS (same helper vocabulary the rooms were written in)
     ========================================================================= */
  const rooms = {}, atlases = {};
  for (const n of ['hull', 'entry', 'unomi', 'corridor', 'project', 'library', 'skills', 'contact']) {
    rooms[n] = new Room(n, scene); atlases[n] = new Atlas(n, renderer, signAniso);
  }
  let cur = rooms.entry, atlas = atlases.entry, frame = null, layer = 'props';
  const inRoom = n => { cur = rooms[n]; atlas = atlases[n]; };
  const F = m => frame ? m.premultiply(frame) : m;
  const at = (...t) => F(xform(...t));
  const inFrame = (x, y, z, ry, fn) => { const prev = frame; frame = xform(x, y, z, 0, ry); if (prev) frame.premultiply(prev); const r = fn(); frame = prev; return r; };
  const structure = fn => { const p = layer; layer = 'structure'; fn(); layer = p; };
  const place = (o, m) => { o.matrix.copy(m); m.decompose(o.position, o.quaternion, o.scale); return o; };
  const fixed = o => { o.updateMatrix(); o.matrixAutoUpdate = false; return o; };

  const emit = (geo, key, ...t) => cur.push(layer, gloss(geo, key, at(...t)));
  // A spec is geometry already baked into a batch; act() turns it into an invisible ray target on demand.
  const spec = (geo, m) => ({ geo, m });
  function act(o, label, fn) {
    if (!o.isObject3D) { const s = o; o = new THREE.Mesh(s.geo(), hitMat); o.visible = false; fixed(place(o, s.m)); cur.inner.add(o); }
    o.userData.act = { label, fn }; list.push(o);
    return o;
  }

  // Lacquer wall slab with world-space UVs (2.5 m per repeat) so panels never stretch
  function wallSlab(w, h, d, x, y, z) {
    const g = new THREE.BoxGeometry(w, h, d).translate(x, y, z), p = g.attributes.position, n = g.attributes.normal, uv = g.attributes.uv;
    for (let i = 0; i < p.count; i++) {
      const X = Math.abs(n.getX(i)) > 0.5, Y = Math.abs(n.getY(i)) > 0.5;
      uv.setXY(i, (X ? p.getZ(i) : p.getX(i)) / 2.5, (Y ? p.getZ(i) : p.getY(i)) / 2.5);
    }
    cur.push('wall', g);
  }
  function sBox(w, h, d, key, x, y, z, rx = 0, ry = 0, rz = 0) {
    if (key === 'wall') return wallSlab(w, h, d, x, y, z);
    emit(bevelBox(w, h, d), key, x, y, z, rx, ry, rz);
    return spec(() => new THREE.BoxGeometry(w, h, d), at(x, y, z, rx, ry, rz));
  }
  function sSolid(w, h, d, key, x, y, z) { addBox(x - w / 2, z - d / 2, x + w / 2, z + d / 2); return sBox(w, h, d, key, x, y, z); }
  const sCyl = (rt, rb, h, seg, key, ...t) => {
    emit(new THREE.CylinderGeometry(rt, rb, h, seg), key, ...t);
    return spec(() => new THREE.CylinderGeometry(rt, rb, h, seg), at(...t));
  };
  const pane = (w, h, x, y, z, ry = 0, rx = 0, tint, alpha, lay = 'glass') => cur.pane(lay, w, h, at(x, y, z, rx, ry), tint, alpha);
  function glassBox(w, h, d, x, y, z, tint = 0xbff2ff, a = 0.10) {
    pane(w, h, x, y, z + d / 2, 0, 0, tint, a); pane(w, h, x, y, z - d / 2, PI, 0, tint, a);
    pane(d, h, x + w / 2, y, z, PI / 2, 0, tint, a); pane(d, h, x - w / 2, y, z, -PI / 2, 0, tint, a);
    pane(w, d, x, y + h / 2, z, 0, -PI / 2, tint, a);
  }

  /* ---- signage ---- */
  const planeSpec = (w, h, m) => spec(() => new THREE.PlaneGeometry(w, h), m);
  function sign(w, h, draw, x, y, z, ry = 0, { rx = 0, rz = 0, cw = 0, ch = 0 } = {}) {
    const m = at(x, y, z, rx, ry, rz);
    atlas.add(w, h, draw, m, cw, ch);
    return planeSpec(w, h, m);
  }
  function plaque(x, y, z, ry, w, h, head, body, accent = ACC) {
    const fx = Math.sin(ry), fz = Math.cos(ry);
    emit(bevelBox(w + 0.10, h + 0.10, 0.045, 0.018), SLAB_KEY[accent], x - fx * 0.026, y, z - fz * 0.026, 0, ry);
    pane(w + 0.10, h + 0.10, x + fx * 0.012, y, z + fz * 0.012, ry, 0, 0xd8f6ff, 0.0);
    return sign(w, h, plaqueArt(head, body, accent), x, y, z, ry);
  }
  // Glossy pill sign on a slim standoff
  function pillLabel(text, x, y, z, ry, accent = ACC, w = 2.6, h = 0.42) {
    return sign(w, h, pill(text, accent), x, y, z, ry, { cw: Math.round(w * PPM), ch: Math.round(h * PPM) });
  }
  // Live canvas screen (own small texture, only uploaded while its room is visible)
  function screen(w, h, cw, ch, x, y, z, ry = 0, rx = 0) {
    const { c, g } = makeCanvas(cw, ch), t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace; t.generateMipmaps = false; t.minFilter = THREE.LinearFilter; t.anisotropy = 1;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), screenMatOf(t));
    fixed(place(m, at(x, y, z, rx, ry))); m.userData.g = g; m.userData.t = t; m.userData.room = cur.name;
    cur.inner.add(m);
    return m;
  }

  /* ---- decals & light ---- */
  const addContactShadow = (x, z, w, d, o = 0.55) => cur.decal(x, z, w, d, 0, 0x06283c, o * 0.80);
  const addBounce = (x, z, w, d, hex, o = 0.16) => cur.decal(x, z, w, d, 1, hex, o * 1.25, 0.008);
  const addShaft = (x, y, z, rt, rb, h, hex, k = 0.18) => cur.shaft(x, y, z, rt, rb, h, hex, k * 0.55);
  const addHazard = (x, z, w, d) => sign(w, d, (g, cw, ch) => {
    g.save(); rr(g, 0, 0, cw, ch, ch * 0.3); g.clip(); g.fillStyle = '#f4fcff'; g.fillRect(0, 0, cw, ch); g.fillStyle = YEL;
    for (let i = -ch; i < cw + ch; i += ch * 0.9) { g.beginPath(); g.moveTo(i, ch); g.lineTo(i + ch * 0.45, ch); g.lineTo(i + ch * 0.95, 0); g.lineTo(i + ch * 0.5, 0); g.fill(); }
    const l = g.createLinearGradient(0, 0, 0, ch); l.addColorStop(0, 'rgba(255,255,255,.55)'); l.addColorStop(0.5, 'rgba(255,255,255,0)'); g.fillStyle = l; g.fillRect(0, 0, cw, ch); g.restore();
  }, x, 0.015, z, 0, { rx: -PI / 2, cw: 512, ch: 60 });

  /* =========================================================================
     ARCHITECTURE
     ========================================================================= */
  const floorOf = {};
  function addFloor(x0, x1, z0, z1, h = 5, deck = false) {
    const w = x1 - x0, d = z1 - z0, g = new THREE.PlaneGeometry(w, d), uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * w / 2.2, uv.getY(i) * d / 2.2);
    const m = deck ? deckMat : (floorOf[cur.name] = floorMat('tile', x0, x1, z0, z1, h));
    const f = new THREE.Mesh(g, m);
    f.rotation.x = -PI / 2; f.position.set((x0 + x1) / 2, 0, (z0 + z1) / 2); f.receiveShadow = true;
    cur.shell.add(fixed(f));
  }

  // Barrel-vaulted glass roof on white ribs, replacing the old flat slab ceiling
  function addCeiling(x0, x1, z0, z1, h, cyanTrim = false) {
    const w = x1 - x0, d = z1 - z0, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, rise = Math.min(2.3, w * 0.135);
    const R = (w * w / 4 + rise * rise) / (2 * rise), half = Math.asin(w / 2 / R), cy = h + rise - R, N = w > 9 ? 10 : 6;
    const pt = a => [cx + Math.sin(a) * R, cy + Math.cos(a) * R];
    structure(() => {
      const ribs = Math.max(2, Math.round(d / 2.75) + 1);
      for (let i = 0; i < N; i++) {
        const a = -half + (i + 0.5) / N * 2 * half, [x, y] = pt(a), seg = 2 * R * Math.sin(half / N);
        cur.pane('shellGlass', seg, d - 0.1, xform(x, y, cz, -PI / 2, 0, 0).premultiply(new THREE.Matrix4().makeTranslation(-x, -y, 0)).premultiply(new THREE.Matrix4().makeRotationZ(-a)).premultiply(new THREE.Matrix4().makeTranslation(x, y, 0)), 0x9fe2f7, 0.09);
        for (let r = 0; r < ribs; r++) sBox(seg * 1.04, 0.13, 0.11, 'trim', x, y, z0 + 0.12 + r / (ribs - 1) * (d - 0.24), 0, 0, -a);
      }
      for (const k of [-0.6, 0, 0.6]) { const [x, y] = pt(half * k); sCyl(0.035, 0.035, d - 0.1, 8, 'steel', x, y - 0.05, cz, PI / 2, 0, 0); }
      for (const s of [-1, 1]) sBox(0.24, 0.20, d - 0.04, 'trim', cx + s * (w / 2 - 0.10), h - 0.02, cz);
      const lun = new THREE.Shape(); lun.moveTo(-w / 2, 0);
      for (let i = 0; i <= 18; i++) { const a = -half + i / 18 * 2 * half; lun.lineTo(Math.sin(a) * R, Math.cos(a) * R + cy - h); }
      lun.lineTo(w / 2, 0);
      for (const z of [z0 + 0.02, z1 - 0.14]) emit(new THREE.ExtrudeGeometry(lun, { depth: 0.12, bevelEnabled: false, curveSegments: 1 }), 'acrylic', cx, h, z);
      sCyl(0.15, 0.15, Math.max(0.2, d - 0.5), 14, 'duct', x0 + 0.42, h - 0.30, cz, PI / 2, 0, 0); // glowing aqua water main
      sCyl(0.05, 0.05, Math.max(0.2, d - 0.4), 8, 'steel', x1 - 0.42, h - 0.24, cz, PI / 2, 0, 0);
    });
    for (let z = z0 + 1.8; z < z1 - 1.2; z += 3.6) {
      const pw = Math.min(w * 0.56, 3.2);
      sBox(pw + 0.16, 0.06, 0.34, 'lampHousing', cx, h - 0.015, z);
      sBox(pw, 0.05, 0.22, 'ceilPanel', cx, h - 0.055, z);
      sBox(pw + 0.14, 0.028, 0.038, cyanTrim ? 'cyan' : 'amber', cx, h - 0.055, z + 0.17);
      for (const s of [-1, 1]) sCyl(0.008, 0.008, rise * 0.86, 4, 'steel', cx + s * pw * 0.32, h + rise * 0.43, z);
    }
  }

  function addWindowWallX(x, z0, z1, h, winZ0, winZ1, wy0, wy1, colSide = 1, openPortal = false) {
    const T = 0.28, xx = x + colSide * T / 2;
    structure(() => {
      if (winZ0 > z0) sSolid(T, h, winZ0 - z0, 'wall', xx, h / 2, (z0 + winZ0) / 2);
      if (z1 > winZ1) sSolid(T, h, z1 - winZ1, 'wall', xx, h / 2, (winZ1 + z1) / 2);
      const span = winZ1 - winZ0, midZ = (winZ0 + winZ1) / 2;
      if (h > wy1) sBox(T, h - wy1, span, 'wall', xx, wy1 + (h - wy1) / 2, midZ);
      if (openPortal) {
        sBox(T + 0.08, 0.12, span, 'trim', xx, wy1, midZ);
        sBox(0.06, 0.04, span, 'cyan', x - 0.04, wy1 - 0.08, midZ);
        return;
      }
      if (wy0 > 0) sBox(T, wy0, span, 'wall', xx, wy0 / 2, midZ);
      addBox(xx - T / 2, winZ0, xx + T / 2, winZ1);
      sBox(T + 0.14, 0.12, span, 'trim', xx, wy0, midZ);
      sBox(T + 0.10, 0.12, span, 'trim', xx, wy1, midZ);
      const n = Math.max(2, Math.round(span / 3)), bay = span / n;
      for (let i = 0; i <= n; i++) sCyl(0.075, 0.075, wy1 - wy0, 12, 'trim', xx, (wy0 + wy1) / 2, winZ0 + bay * i);
      for (let i = 0; i < n; i++) cur.pane('shellGlass', bay - 0.1, wy1 - wy0 - 0.08, xform(xx, (wy0 + wy1) / 2, winZ0 + bay * (i + 0.5), 0, colSide > 0 ? -PI / 2 : PI / 2), 0xbdeefb, 0.06);
    });
  }

  function doorFrame(cx, z, dir, key) {
    sBox(0.10, 2.70, 0.06, 'lampHousing', cx - 1.44, 1.36, z - dir * 0.018); sBox(0.10, 2.70, 0.06, 'lampHousing', cx + 1.44, 1.36, z - dir * 0.018);
    sBox(2.96, 0.10, 0.06, 'lampHousing', cx, 2.69, z - dir * 0.018);
    for (const s of [-1.44, 1.44]) sCyl(0.026, 0.026, 2.62, 10, key, cx + s, 1.34, z - dir * 0.052);
    sCyl(0.026, 0.026, 2.86, 10, key, cx, 2.68, z - dir * 0.052, 0, 0, PI / 2);
  }
  function addDoorWallZ(x0, x1, z, h, dir, key = 'acc') {
    const w = x1 - x0, cx = (x0 + x1) / 2, T = 0.28, zz = z + dir * T / 2, sw = (w - 3) / 2;
    structure(() => {
      sSolid(sw, h, T, 'wall', x0 + sw / 2, h / 2, zz); sSolid(sw, h, T, 'wall', x1 - sw / 2, h / 2, zz);
      sBox(3, h - 2.75, T, 'wall', cx, 2.75 + (h - 2.75) / 2, zz);
      const fz = z + dir * (T / 2 + 0.01); // stay inside this room's slab so shared doorways never z-fight
      sBox(0.14, 2.75, T - 0.01, 'trim', cx - 1.5, 1.375, fz); sBox(0.14, 2.75, T - 0.01, 'trim', cx + 1.5, 1.375, fz);
      sBox(3.16, 0.14, T - 0.01, 'trim', cx, 2.75, fz);
      doorFrame(cx, z, dir, key);
    });
    addHazard(cx, z - dir * 0.22, 2.85, 0.34);
  }
  function addBaseboards(x0, x1, z0, z1, skipEast = false, skipWest = false) {
    const cz = (z0 + z1) / 2, d = z1 - z0;
    if (!skipWest) { sBox(0.09, 0.18, d, 'trim', x0 + 0.045, 0.09, cz); sBox(0.028, 0.028, d, 'cyan', x0 + 0.095, 0.15, cz); }
    if (!skipEast) { sBox(0.09, 0.18, d, 'trim', x1 - 0.045, 0.09, cz); sBox(0.028, 0.028, d, 'yellow', x1 - 0.095, 0.15, cz); }
  }

  /* =========================================================================
     PROPS
     ========================================================================= */
  const ledPos = [], pressables = [], trashBins = [], chairs = [], clocks = [], rats = [];

  function addServerRack(x, z, ry = 0) {
    sSolid(0.75, 2.25, 0.8, 'dark', x, 1.125, z);
    sBox(0.81, 0.10, 0.86, 'trim', x, 2.26, z); sBox(0.81, 0.10, 0.86, 'trim', x, 0.05, z);
    addContactShadow(x, z, 1.45, 1.45, 0.58);
    const fx = Math.sin(ry) * 0.42, fz = Math.cos(ry) * 0.42, rx = Math.cos(ry), rz = -Math.sin(ry);
    for (let row = 0; row < 5; row++) for (let col = -1; col <= 1; col++)
      ledPos.push({ x: x + fx + rx * col * 0.18, y: 0.40 + row * 0.35, z: z + fz + rz * col * 0.18, phase: rnd() * 6.28, kind: rnd() });
  }
  function addMonitor(x, y, z, ry = 0, label = 'SYS · OK') {
    inFrame(x, y, z, ry, () => {
      sBox(0.70, 0.44, 0.05, 'trim', 0, 0.28, 0); sBox(0.10, 0.16, 0.05, 'steel', 0, 0.08, -0.03); sCyl(0.13, 0.14, 0.018, 18, 'steel', 0, 0.01, -0.01);
      sign(0.62, 0.36, (g, w, h) => {
        screenBg(g, w, h); g.fillStyle = '#8fe9ff'; g.font = `600 ${Math.round(h * 0.16)}px ${SANS}`; g.fillText(label, 12, 26);
        g.fillStyle = 'rgba(120,225,255,0.55)'; for (let i = 0; i < 5; i++) g.fillRect(12, 42 + i * 16, 40 + ((i * 37) % (w - 70)), 7);
        g.fillStyle = YEL; g.fillRect(12, h - 20, w * 0.55, 6);
      }, 0, 0.28, 0.034, 0, { cw: 192, ch: 112 });
      pane(0.66, 0.40, 0, 0.28, 0.040, 0, 0, 0xe8fbff, 0.0);
    });
  }
  const addCableBundle = (x, z, len, rotY = 0) => sCyl(0.03, 0.03, len, 6, 'rubber', x, 0.03, z, PI / 2, 0, rotY);

  function addTactileButton(w, h, d, label, accent, x, y, z, ry = 0, onPress = () => {}, tooltip = 'Press button') {
    const cap = inFrame(x, y, z, ry, () => {
      sBox(w + 0.055, d * 0.55, h + 0.055, 'steel', 0, 0, 0);
      const m = new THREE.Mesh(gloss(bevelBox(w, d, h, 0.016), BTN_KEY[accent]), glossMat);
      const leg = new THREE.Mesh(atlas.stamp(w * 0.86, h * 0.86, (g, cw, ch) => {
        const [hi, lo] = accent === ACC ? ['#ffa94d', '#a84400'] : accent === YEL ? ['#79c81a', '#226b08'] : accent === CY ? ['#2ab4ea', '#04578f'] : ['#7f8cf8', '#333da8'];
        const l = g.createLinearGradient(0, 0, 0, ch); l.addColorStop(0, hi); l.addColorStop(0.45, lo); l.addColorStop(1, hi);
        g.fillStyle = l; rr(g, 2, 2, cw - 4, ch - 4, 20); g.fill();
        g.fillStyle = 'rgba(255,255,255,0.42)'; rr(g, 9, 7, cw - 18, ch * 0.34, 15); g.fill();
        g.lineWidth = 3; g.strokeStyle = 'rgba(255,255,255,0.9)'; rr(g, 4, 4, cw - 8, ch - 8, 18); g.stroke();
        g.fillStyle = '#fff'; g.font = `700 ${label.length > 5 ? 25 : 30}px ${SANS}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(label, cw / 2, ch * 0.56);
      }, 128, 128), atlas.mat);
      leg.rotation.x = -PI / 2; leg.position.y = d / 2 + 0.0015; m.add(fixed(leg));
      const restY = d * 0.42;
      place(m, at(0, restY, 0)); m.castShadow = true; cur.inner.add(m);
      pressables.push({ cap: m, restY: m.position.y, dip: 0, flash: 0 });
      return m;
    });
    const st = pressables[pressables.length - 1];
    return act(cap, tooltip, () => { st.dip = 1; st.flash = 1; audio.click(); onPress(); });
  }

  function addTrashBin(x, z, ry = 0, kind = 'TRASH') {
    const rec = kind === 'RECYCLE', accent = rec ? CY : YEL;
    const pivot = new THREE.Mesh(glossGroup([[bevelBox(0.36, 0.026, 0.28), 'trim', 0, 0, 0.14], [bevelBox(0.14, 0.025, 0.028), rec ? 'cyan' : 'yellow', 0, 0.022, 0.24]]), glossMat);
    const body = inFrame(x, 0, z, ry, () => {
      const b = sBox(0.42, 0.72, 0.34, 'bin', 0, 0.36, 0);
      sBox(0.45, 0.05, 0.37, 'steel', 0, 0.025, 0); sBox(0.46, 0.07, 0.38, rec ? 'btnCyan' : 'btnYellow', 0, 0.73, 0); sBox(0.39, 0.05, 0.31, 'cavity', 0, 0.745, 0);
      const art = (g) => {
        card(g, 192, 256, accent, 16); g.fillStyle = accent; g.fillRect(8, 32, 176, 22);
        g.fillStyle = INK; g.font = `700 17px ${SANS}`; g.textAlign = 'center'; g.fillText(kind, 96, 49);
        g.strokeStyle = g.fillStyle = rec ? '#0a78b4' : '#3c8a0c'; g.lineWidth = 9; g.lineJoin = 'round';
        if (rec) { g.beginPath(); g.moveTo(96, 94); g.lineTo(130, 154); g.lineTo(62, 154); g.closePath(); g.stroke(); }
        else { rr(g, 70, 104, 52, 62, 8); g.fill(); g.fillRect(62, 92, 68, 8); g.fillStyle = '#eafaff'; g.fillRect(83, 116, 6, 38); g.fillRect(103, 116, 6, 38); }
        g.fillStyle = BODY; g.font = `600 13px ${SANS}`; g.fillText('THANK YOU', 96, 224);
      };
      sign(0.40, 0.62, art, 0, 0.36, 0.173, 0, { cw: 192, ch: 256 }); sign(0.40, 0.62, art, 0, 0.36, -0.173, PI, { cw: 192, ch: 256 });
      place(pivot, at(0, 0.77, -0.14));
      return b;
    });
    pivot.rotation.order = 'YXZ'; pivot.rotation.set(0, ry, 0); pivot.castShadow = true; cur.inner.add(pivot);
    addContactShadow(x, z, 0.92, 0.85, 0.56);
    addBox(x - 0.24, z - 0.21, x + 0.24, z + 0.21);
    const bin = { x, z, lidPivot: pivot, angle: 0, vel: 0 };
    trashBins.push(bin);
    const onUse = () => {
      if (coffeeState === 'FULL' || coffeeState === 'EMPTY_CUP') throwCupIntoBin(bin);
      else {
        bin.vel = -5.5; audio.trashThrow();
        hooks.toast(rec ? 'Recycle bin — brew coffee in Contact Office first!' : 'Trash bin — grab coffee in Contact Office to toss the cup here.');
      }
    };
    act(body, `${kind} bin — Press E to toss cup`, onUse);
    act(pivot, `${kind} bin — Press E to toss cup`, onUse);
  }

  function addChair(x, z, ry = 0) {
    const wrap = new THREE.Group();
    inFrame(x, 0, z, ry, () => {
      for (let i = 0; i < 5; i++) {
        const a = i / 5 * PI * 2;
        sBox(0.04, 0.032, 0.28, 'steel', Math.sin(a) * 0.14, 0.055, Math.cos(a) * 0.14, 0, a);
        emit(new THREE.SphereGeometry(0.028, 8, 6), 'btnCyan', Math.sin(a) * 0.26, 0.028, Math.cos(a) * 0.26);
      }
      sCyl(0.032, 0.038, 0.36, 10, 'steel', 0, 0.25, 0);
      place(wrap, at(0, 0.44, 0));
    });
    wrap.rotation.set(0, ry, 0);
    const shell = new THREE.Mesh(glossGroup([
      [bevelBox(0.48, 0.075, 0.46, 0.03), 'fabric'], [bevelBox(0.46, 0.58, 0.07, 0.03), 'fabric', 0, 0.32, -0.20, -0.10], [bevelBox(0.38, 0.48, 0.02), 'trim', 0, 0.32, -0.245, -0.10],
      ...[-0.23, 0.23].flatMap(s => [[bevelBox(0.035, 0.22, 0.035), 'steel', s, 0.13, -0.02], [bevelBox(0.06, 0.03, 0.24), 'trim', s, 0.25, 0.02]])
    ]), glossMat);
    shell.castShadow = shell.receiveShadow = true; wrap.add(fixed(shell));
    const hit = (w, h, d, px, py, pz, rx) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), hitMat); m.visible = false; m.position.set(px, py, pz); m.rotation.x = rx; wrap.add(fixed(m)); return m; };
    const seat = hit(0.46, 0.065, 0.44, 0, 0, 0, 0), back = hit(0.44, 0.56, 0.055, 0, 0.31, -0.20, -0.10);
    cur.inner.add(wrap);
    addContactShadow(x, z, 0.92, 0.92, 0.52);
    addBox(x - 0.28, z - 0.28, x + 0.28, z + 0.28);
    const ch = { seatWrap: wrap, vel: 0 }; chairs.push(ch);
    act(seat, 'Spin studio chair', () => { ch.vel = 6.2; audio.chairSpin(); });
    act(back, 'Spin studio chair', () => { ch.vel = -5.4; audio.chairSpin(); });
  }

  // Glossy bent-lens leaf, shared by every planter
  function leafGeo(len, wid, bend) {
    const g = new THREE.SphereGeometry(0.5, 7, 9), p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const v = p.getY(i) + 0.5, w = Math.sin(Math.min(1, v * 1.08) * PI) * 0.35 + 0.65;
      p.setXYZ(i, p.getX(i) * wid * w, v * len, p.getZ(i) * 0.035 + bend * v * v - Math.abs(p.getX(i)) * wid * 0.45);
    }
    g.computeVertexNormals(); return g;
  }
  function addPlanter(x, z) {
    sCyl(0.29, 0.20, 0.50, 24, 'pot', x, 0.27, z); emit(new THREE.TorusGeometry(0.285, 0.022, 8, 28), 'cyan', x, 0.50, z, PI / 2); sCyl(0.255, 0.255, 0.03, 20, 'soil', x, 0.515, z);
    for (let i = 0; i < 11; i++) {
      const a = i * 2.399, inner = i > 6;
      emit(leafGeo(inner ? 0.78 : 0.62, inner ? 0.17 : 0.21, inner ? 0.16 : 0.34), i % 3 ? 'leaf' : 'leafDeep', x + Math.sin(a) * 0.06, 0.50, z + Math.cos(a) * 0.06, 0, a, 0);
    }
    addContactShadow(x, z, 0.9, 0.9, 0.52);
    addBox(x - 0.3, z - 0.3, x + 0.3, z + 0.3);
  }
  function addFloorMat(x, z, w, d) {
    sBox(w, 0.018, d, 'rubber', x, 0.021, z);
    sign(w - 0.03, d - 0.03, (g, cw, ch) => {
      g.fillStyle = '#2b7f9e'; rr(g, 0, 0, cw, ch, 14); g.fill(); g.strokeStyle = '#58b9d6'; g.lineWidth = 4;
      for (let i = 18; i < cw - 8; i += 16) { g.beginPath(); g.moveTo(i, 14); g.lineTo(i, ch - 14); g.stroke(); }
      g.strokeStyle = YEL; g.lineWidth = 6; rr(g, 6, 6, cw - 12, ch - 12, 10); g.stroke();
    }, x, 0.0315, z, 0, { rx: -PI / 2, cw: 256, ch: 128 });
  }

  // Wall vents + the rare scurrying rat (ambient easter egg)
  function addWallVent(x, z, ry) {
    inFrame(x, 0.22, z, ry, () => {
      sBox(0.46, 0.28, 0.04, 'steel', 0, 0, 0); sBox(0.38, 0.20, 0.01, 'cavity', 0, 0, 0.018);
      for (let i = -2; i <= 2; i++) sBox(0.38, 0.018, 0.02, 'trim', 0, i * 0.04, 0.026, 0.35);
    });
  }
  function addRareRat(sx, sz, ex, ez, wait) {
    const tail = new THREE.CatmullRomCurve3([new THREE.Vector3(0, 0.028, -0.075), new THREE.Vector3(0.02, 0.016, -0.145), new THREE.Vector3(-0.025, 0.010, -0.215)]);
    const parts = [
      [new THREE.SphereGeometry(0.055, 10, 8).scale(0.75, 0.62, 1.55), 'rat', 0, 0.036, 0], [new THREE.ConeGeometry(0.034, 0.075, 8), 'rat', 0, 0.038, 0.10, PI / 2],
      [new THREE.TubeGeometry(tail, 6, 0.006, 5, false), 'ratPink']
    ];
    for (const s of [-0.022, 0.022]) parts.push([new THREE.SphereGeometry(0.013, 6, 5).scale(0.45, 1, 1), 'ratPink', s, 0.062, 0.065], [new THREE.SphereGeometry(0.006, 5, 4), 'eye', s * 0.85, 0.046, 0.095]);
    const g = new THREE.Mesh(glossGroup(parts), glossMat); g.visible = false; cur.inner.add(g);
    const r = { g, sx, sz, ex, ez, state: 'HIDDEN', timer: wait, t: 0, dur: 2.2 };
    act(g, 'Spook rat back into vent', () => {
      if (r.state === 'SCURRY' || r.state === 'PEEK') { r.state = 'HIDDEN'; r.timer = 18 + rnd() * 20; g.visible = false; hooks.toast('The rat darted back into the vent!'); }
    });
    rats.push(r);
  }
  function addDigitalClock(x, y, z, ry) {
    const fx = Math.sin(ry), fz = Math.cos(ry);
    sBox(1.0, 0.38, 0.06, 'trim', x, y, z, 0, ry); sBox(0.92, 0.30, 0.02, 'black', x + fx * 0.026, y, z + fz * 0.026, 0, ry);
    const m = screen(0.88, 0.26, 192, 64, x + fx * 0.038, y, z + fz * 0.038, ry);
    pane(0.94, 0.32, x + fx * 0.046, y, z + fz * 0.046, ry, 0, 0xe8fbff, 0.0);
    const two = n => String(n).padStart(2, '0');
    const draw = () => {
      const g = m.userData.g, d = new Date(); screenBg(g, 192, 64);
      g.fillStyle = '#9defff'; g.font = `600 34px ${SANS}`; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText(`${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`, 96, 30);
      g.fillStyle = '#c6f486'; g.font = `600 9px ${SANS}`; g.fillText('LOCAL · SO. PASADENA', 96, 55);
      m.userData.t.needsUpdate = true;
    };
    draw(); clocks.push({ room: cur.name, draw });
  }
  function addStickyNote(x, y, z, ry, l1, l2, col = '#fff08a') {
    act(sign(0.18, 0.18, g => {
      const l = g.createLinearGradient(0, 0, 0, 128); l.addColorStop(0, '#fff'); l.addColorStop(0.3, col); l.addColorStop(1, col);
      g.fillStyle = l; rr(g, 0, 0, 128, 128, 10); g.fill(); g.fillStyle = INK; g.font = `700 21px ${SANS}`; g.fillText(l1, 12, 58); g.fillText(l2, 12, 88);
    }, x, y, z, ry, { rz: (rnd() - 0.5) * 0.14, cw: 128, ch: 128 }), 'Read sticky note', () => hooks.toast(`Note: "${l1} ${l2}"`));
  }
  function addBreakerBox(x, y, z, ry) {
    const s = Math.sin(ry), c = Math.cos(ry);
    sBox(0.54, 0.72, 0.14, 'steel', x, y, z, 0, ry); sBox(0.46, 0.62, 0.04, 'dark', x + s * 0.075, y, z + c * 0.075, 0, ry); sBox(0.16, 0.05, 0.04, 'yellow', x + s * 0.095, y + 0.18, z + c * 0.095, 0, ry);
  }
  function addFireExtinguisher(x, z) {
    const t = sCyl(0.10, 0.10, 0.44, 18, 'red', x, 0.32, z); emit(new THREE.SphereGeometry(0.10, 18, 8, 0, PI * 2, 0, PI / 2), 'red', x, 0.54, z);
    sBox(0.12, 0.06, 0.05, 'steel', x + 0.03, 0.66, z); sCyl(0.101, 0.101, 0.10, 18, 'trim', x, 0.36, z);
    addContactShadow(x, z, 0.48, 0.48, 0.52);
    act(t, 'Inspect fire extinguisher', () => hooks.toast('Safety check: Pressure OK. Ready for shader bugs.'));
  }
  function addHeadphonesStand(x, y, z, ry) {
    inFrame(x, y, z, ry, () => {
      sCyl(0.07, 0.08, 0.018, 18, 'trim', 0, 0.009, 0); sCyl(0.012, 0.012, 0.26, 8, 'steel', 0, 0.14, 0);
      emit(new THREE.TorusGeometry(0.075, 0.012, 8, 20, PI), 'btnCyan', 0, 0.22, 0);
      for (const s of [-0.075, 0.075]) sCyl(0.036, 0.036, 0.03, 16, 'btnCyan', s, 0.18, 0, 0, 0, PI / 2);
    });
  }
  function addKeyboard(x, y, z, ry) {
    inFrame(x, y, z, ry, () => {
      sBox(0.46, 0.024, 0.16, 'trim', 0, 0.012, 0);
      for (let r = 0; r < 4; r++) for (let k = 0; k < 11; k++) sBox(0.032, 0.012, 0.025, (r * 11 + k) % 9 === 4 ? 'btnCyan' : 'pot', -0.185 + k * 0.037, 0.029, -0.045 + r * 0.030);
      sBox(0.40, 0.008, 0.01, 'cyan', 0, 0.026, -0.068);
      emit(new THREE.SphereGeometry(0.05, 14, 8).scale(0.62, 0.42, 1), 'pot', 0.32, 0.013, 0.01);
    });
  }

  // Media bay: atlas title card underneath, live video or image plane on top once its file has loaded.
  // Files are only requested when the room is first seen. An empty slot keeps its title card.
  const bays = [];
  function addMediaBay(item, x, y, z, ry, w, h, { accent = CY, caption = 'plaque' } = {}) {
    const fx = Math.sin(ry), fz = Math.cos(ry), video = item.type === 'video', how = video ? 'Press E to watch with audio' : 'Press E to view full size';
    sBox(w + 0.26, h + 0.26, 0.08, 'trim', x - fx * 0.04, y, z - fz * 0.04, 0, ry);
    sBox(w + 0.08, h + 0.08, 0.03, 'black', x + fx * 0.008, y, z + fz * 0.008, 0, ry);
    sCyl(0.018, 0.018, w + 0.12, 8, GLOW_KEY[accent], x + fx * 0.03, y + h / 2 + 0.085, z + fz * 0.03, PI / 2, 0, PI / 2 - ry);
    sign(w, h, (g, cw, ch) => {
      screenBg(g, cw, ch); const k = cw / 640; g.scale(k, k);
      g.strokeStyle = accent; g.lineWidth = 4; rr(g, 14, 14, 612, ch / k - 28, 18); g.stroke();
      g.fillStyle = accent; g.font = `700 24px ${SANS}`; g.fillText(item.slot || (video ? 'VIDEO' : 'IMAGE'), 36, 68);
      g.fillStyle = '#ffffff'; g.font = `600 38px ${SANS}`; g.fillText(item.title, 36, 128, 568);
      g.fillStyle = '#d6f3ff'; g.font = `600 22px ${SANS}`; g.fillText(item.subtitle, 36, 170, 568);
      g.fillStyle = '#b7e2f3'; g.font = `20px ${SANS}`; g.fillText(item.slot || item.ready ? how : 'Coming soon', 36, ch / k - 38);
      if (LOCAL && !item.slot && !item.ready) { g.fillStyle = '#d5ff9a'; g.fillText('Add ' + sources(item).join(' or '), 36, ch / k - 72, 568); }
    }, x + fx * 0.030, y, z + fz * 0.030, ry, { cw: 512, ch: Math.round(512 * h / w) });

    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), screenMatOf(null));
    m.position.set(x + fx * 0.042, y, z + fz * 0.042); m.rotation.y = ry; m.visible = false; cur.inner.add(fixed(m));
    const bay = { m, item, room: cur.name, vid: null, tex: null, on: false, asked: false, c: m.position.clone(), w, h };
    bays.push(bay);
    if (caption === 'plaque') plaque(x + fx * 0.02, y - h / 2 - 0.44, z + fz * 0.02, ry, w, 0.56, item.title, item.subtitle + '  ·  ' + how, accent);
    else if (caption === 'line') sign(w, 0.24, pill(item.title, accent), x + fx * 0.03, y - h / 2 - 0.27, z + fz * 0.03, ry);
    act(m, `${video ? 'Watch' : 'View'} ${item.title}`, () => hooks.media(item));
  }
  // Keeps the native aspect so captured UI text never stretches
  function showBay(b, tex, iw, ih) {
    const va = iw / ih, ba = b.w / b.h;
    if (va > ba) b.m.scale.set(1, ba / va, 1); else b.m.scale.set(va / ba, 1, 1);
    b.m.updateMatrix(); b.tex = tex; b.m.material.map = tex; b.m.material.needsUpdate = true; b.m.visible = true;
  }
  function loadBay(b) {
    b.asked = true;
    if (b.item.type === 'video') {
      const v = b.vid = document.createElement('video');
      v.muted = true; v.loop = true; v.playsInline = true; v.preload = 'metadata'; v.crossOrigin = 'anonymous';
      v.addEventListener('error', () => { b.vid = null; }, { once: true });
      v.addEventListener('canplay', () => {
        if (!v.videoWidth) return;
        const t = new THREE.VideoTexture(v);
        t.colorSpace = THREE.SRGBColorSpace; t.minFilter = t.magFilter = THREE.LinearFilter; t.generateMipmaps = false; t.anisotropy = signAniso;
        showBay(b, t, v.videoWidth, v.videoHeight);
      }, { once: true });
      v.src = b.item.src;
      return;
    }
    const srcs = sources(b.item), next = () => {
      const src = srcs.shift(); if (!src) return;
      const img = new Image(); img.onerror = next;
      img.onload = () => { // full-size captures are drawn down to wall resolution before they reach the GPU
        const k = Math.min(1, 1280 / img.naturalWidth), { c, g } = makeCanvas(Math.round(img.naturalWidth * k), Math.round(img.naturalHeight * k));
        g.drawImage(img, 0, 0, c.width, c.height);
        const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = signAniso;
        showBay(b, t, c.width, c.height);
      };
      img.src = src;
    };
    next();
  }

  /* =========================================================================
     COFFEE: brew -> sip -> toss state machine
     ========================================================================= */
  let coffeeState = 'EMPTY'; // EMPTY | BREWING | FULL | EMPTY_CUP | THROWING
  let coffeeSips = 0, sipAnim = 0, brewAnim = 0, cupsTossed = 0, coffeeCam = null;
  let cupView = null, cupSteam = null, cupLid = null, thrownCup = null, carafeFill = null;
  const throwP0 = new THREE.Vector3(), throwP1 = new THREE.Vector3(), throwPos = new THREE.Vector3();
  let throwT = 0, throwBin = null; const throwDur = 0.55;
  const cupGeo = atlases.contact.stamp(1, 1, g => {
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, 256, 128);
    const l = g.createLinearGradient(0, 34, 0, 90); l.addColorStop(0, '#5fd4f3'); l.addColorStop(0.5, '#0a86c4'); l.addColorStop(1, '#2fb4e4'); g.fillStyle = l; g.fillRect(0, 34, 256, 56);
    g.fillStyle = '#fff'; g.font = `700 16px ${SANS}`; g.fillText('FOSTER BRIGHT', 48, 68); g.fillStyle = ACC; g.fillRect(0, 32, 256, 4); g.fillRect(0, 88, 256, 4);
  }, 256, 128);
  cupGeo.copy(new THREE.CylinderGeometry(0.042, 0.030, 0.125, 18, 1, true)); cupGeo.deleteAttribute('normal');

  function buildCupMesh(isView) {
    const g = new THREE.Group(), body = new THREE.Mesh(cupGeo, atlases.contact.mat); body.position.y = 0.062;
    const lid = new THREE.Mesh(gloss(new THREE.CylinderGeometry(0.041, 0.045, 0.016, 18), 'cupLid'), glossMat); lid.position.y = 0.130;
    g.add(body, lid);
    if (isView) { const s = new THREE.Mesh(puffGeo(0.09), puffMat(0.35)); s.position.y = 0.18; g.add(s); cupSteam = s; cupLid = lid; }
    return g;
  }
  function attachViewmodel(cam) {
    coffeeCam = cam; cupView = buildCupMesh(true); cupView.visible = false;
    cupView.position.set(0.24, -0.22, -0.44); cupView.rotation.set(0.08, -0.35, 0.04); cam.add(cupView);
  }
  function sipCoffee() {
    if (coffeeState === 'FULL') {
      coffeeSips--; sipAnim = 0.65; audio.sipCoffee();
      if (coffeeSips <= 0) {
        coffeeState = 'EMPTY_CUP'; if (cupSteam) cupSteam.visible = false; if (cupLid) cupLid.rotation.z = 0.22;
        hooks.toast('Finished! Find a TRASH / RECYCLE bin and press E to toss it.');
      } else hooks.toast(`Sip ${3 - coffeeSips}/3 — Caffeine boost! (${coffeeSips} left)`);
      return true;
    }
    if (coffeeState === 'EMPTY_CUP') { hooks.toast('Cup is empty — press E on any trash bin to toss it.'); return true; }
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
    audio.trashThrow(); coffeeState = 'THROWING';
    cupView.getWorldPosition(throwP0); throwP1.set(bin.x, 0.72, bin.z);
    throwT = 0; throwBin = bin; cupView.visible = false;
    if (!thrownCup) { thrownCup = buildCupMesh(false); scene.add(thrownCup); }
    thrownCup.visible = true; thrownCup.position.copy(throwP0);
  }

  /* =========================================================================
     0. LAGOON, SKYLINE + HULL
     ========================================================================= */
  const env = buildEnvironment(scene, mats, rnd);
  inRoom('hull');
  structure(() => {
    const hulls = [[0, -5, 10.6, 10.4], [0, -18, 14.6, 16.4], [0, -28, 6.4, 4.4], [0, -41, 22.6, 22.4], [0, -60, 16.6, 16.4], [0, -74, 12.6, 12.4], [0, -85, 8.6, 10.4]];
    for (const [x, z, w, d] of hulls) {
      sBox(w + 1.5, 0.26, d + 0.35, 'trim', x, -0.30, z); sBox(w + 0.9, 0.10, d + 0.2, 'cyan', x, -0.47, z); sBox(w - 0.6, 0.7, d - 0.4, 'duct', x, -0.86, z);
      for (const sx of [-1, 1]) for (const sz of d > 6 ? [-1, 1] : [0]) {
        sCyl(0.34, 0.26, 6.4, 16, 'trim', x + sx * (w / 2 - 1.2), -4.3, z + sz * (d / 2 - 1.8));
        emit(new THREE.TorusGeometry(0.62, 0.09, 8, 24), 'cyan', x + sx * (w / 2 - 1.2), WATER_Y + 0.05, z + sz * (d / 2 - 1.8), PI / 2);
      }
    }
  });
  { // instanced hedge along the hull ledges, just outside the windows
    const g = glossGroup([[new THREE.IcosahedronGeometry(0.34, 1), 'leaf', 0, 0.16, 0], [new THREE.IcosahedronGeometry(0.25, 1), 'leafDeep', 0.26, 0.12, 0.10], [new THREE.IcosahedronGeometry(0.22, 1), 'leaf', -0.24, 0.10, -0.12], [new THREE.OctahedronGeometry(0.05, 1), 'pot', 0.10, 0.50, 0.06], [new THREE.OctahedronGeometry(0.045, 1), 'acc', -0.16, 0.38, 0.12]]);
    const spots = [];
    const row = (x, z0, z1) => { for (let z = z0; z >= z1; z -= 0.72) spots.push([x, z]); };
    row(5.62, -1.2, -9.4); row(7.62, -11.2, -25.2); row(-11.62, -31.4, -50.8); row(11.55, -37.6, -50.8); row(4.62, -81.0, -89.2);
    const m = new THREE.InstancedMesh(g, glossMat, spots.length), o = new THREE.Object3D();
    spots.forEach(([x, z], i) => { o.position.set(x, -0.10, z); o.rotation.y = i * 2.4; o.scale.setScalar(0.85 + rnd() * 0.4); o.updateMatrix(); m.setMatrixAt(i, o.matrix); });
    m.computeBoundingSphere(); m.name = 'hedge'; scene.add(m);
  }

  await step('City skyline');

  /* =========================================================================
     1. ENTRY HALL
     ========================================================================= */
  inRoom('entry');
  addFloor(-5, 5, -10, 0);
  addCeiling(-5, 5, -10, 0, 5.0, false);
  structure(() => { sSolid(0.28, 5.0, 10, 'wall', -5.14, 2.5, -5); sSolid(10, 5.0, 0.28, 'wall', 0, 2.5, 0.14); doorFrame(0, -9.94, -1, 'acc'); });
  addWindowWallX(5, -10, 0, 5.0, -8.6, -1.4, 0.45, 4.55, 1, false);
  addHazard(0, -9.78, 2.85, 0.34);
  addBaseboards(-5, 5, -10, 0, true, false);
  addBounce(3.2, -5.0, 3.6, 7.2, 0x5fe0ff, 0.15); addBounce(-3.4, -7.8, 3.4, 3.8, 0x9be86a, 0.12);
  addShaft(0, 4.9, -5, 0.75, 2.65, 4.6, 0xfff2cf, 0.18);

  sBox(7.66, 2.06, 0.1, 'acrylic', 0, 3.96, -9.85);
  sBox(7.68, 0.04, 0.05, 'yellow', 0, 2.94, -9.81); sBox(7.68, 0.03, 0.04, 'cyan', 0, 4.98, -9.81);
  sign(7.4, 1.85, (g, w, h) => {
    card(g, w, h, CY, 30);
    const l = g.createLinearGradient(0, h * 0.2, 0, h * 0.6); l.addColorStop(0, '#1795d2'); l.addColorStop(0.5, '#04507f'); l.addColorStop(1, '#0a6fa6');
    g.fillStyle = l; g.font = `700 ${Math.round(h * 0.48)}px ${SANS}`; g.fillText(C.name.toUpperCase(), w * 0.035, h * 0.56, w * 0.93);
    g.fillStyle = YEL; rr(g, w * 0.037, h * 0.67, w * 0.16, h * 0.038, 6); g.fill(); g.fillStyle = ACC; rr(g, w * 0.205, h * 0.67, w * 0.06, h * 0.038, 6); g.fill();
    g.fillStyle = BODY; g.font = `600 ${Math.round(h * 0.115)}px ${SANS}`; g.fillText(C.title + '  ·  ' + C.loc, w * 0.037, h * 0.86, w * 0.93);
  }, 0, 3.96, -9.78, 0, { cw: 1280, ch: 320 });
  pane(7.6, 2.0, 0, 3.96, -9.765, 0, 0, 0xe8fbff, 0.0);

  pillLabel('ENTRY · BUILD FLOOR', 0, 4.65, -0.18, PI, YEL, 3.4, 0.38);
  pillLabel('UNOMi SHOWCASE', 0, 2.80, -9.74, 0, ACC, 2.25, 0.27);

  act(plaque(-4.84, 1.72, -2.9, PI / 2, 2.45, 1.75, 'Recruiter quick sheet', C.facts.slice(0, 5).map(f => f[0] + ': ' + f[1]), YEL), 'Open recruiter quick sheet', () => hooks.facts());
  act(plaque(-4.84, 1.72, -5.85, PI / 2, 2.45, 1.75, 'Verify it yourself', ['Live repos & demos for Surf Report and Frogify.', 'UNOMi: Sponsor repo, details on request.', 'Press E to inspect links.'], CY), 'Open Verify It Yourself links', () => hooks.verify());
  plaque(-4.84, 1.72, -8.45, PI / 2, 1.75, 1.5, 'Floor plan', ['1. UNOMi Emotion Engine Showcase', '2. Project Hall + Skyway Parkour', '3. LibraryHorror Gallery', '4. Skills & ASU Coursework', '5. Contact & Print Resume'], MAG);
  plaque(-3.3, 1.55, -9.83, 0, 2.75, 1.85, 'About', C.summary, CY);

  for (const z of [-3.2, -5.4, -7.6, -9.2]) emit(new THREE.CylinderGeometry(0.24, 0.26, 0.014, 3), 'yellow', 0, 0.018, z, 0, PI);
  // Rocker switch: flips the sun and sky between golden daylight and aqua
  inFrame(3.25, 1.38, -9.85, 0, () => {
    sBox(0.22, 0.34, 0.045, 'pot', 0, 0, 0);
    sign(0.18, 0.055, pill('LIGHTS', CY), 0, 0.115, 0.026, 0, { cw: 180, ch: 56 });
    for (const [sx, sy] of [[-0.085, 0.145], [0.085, 0.145], [-0.085, -0.145], [0.085, -0.145]]) sCyl(0.01, 0.01, 0.016, 8, 'steel', sx, sy, 0.024, PI / 2);
  });
  const swRocker = new THREE.Mesh(gloss(bevelBox(0.11, 0.15, 0.05), 'btnCyan'), glossMat);
  swRocker.position.set(3.25, 1.36, -9.822); swRocker.rotation.x = -0.22; cur.inner.add(swRocker);
  const sunDay = sun.color.clone(), sunAqua = new THREE.Color(0xa8f4ff);
  let moodT = 0;
  act(swRocker, 'Toggle studio lighting mood', () => {
    mood = 1 - mood; swRocker.rotation.x = mood ? 0.22 : -0.22; audio.toggleSwitch();
    hooks.toast(mood ? 'Lighting: cool aqua' : 'Lighting: golden daylight');
  });
  addDigitalClock(-4.84, 3.65, -2.9, PI / 2);
  addBreakerBox(-4.86, 1.65, -0.95, PI / 2);
  addTrashBin(4.48, -9.45, -PI * 0.75, 'TRASH');
  addPlanter(4.15, -1.15);
  await step('Entry hall');

  /* =========================================================================
     2. UNOMi EMOTION ENGINE SHOWCASE GALLERY
     ========================================================================= */
  inRoom('unomi');
  addFloor(-7, 7, -26, -10);
  addCeiling(-7, 7, -26, -10, 5.0, false);
  structure(() => sSolid(0.28, 5.0, 16, 'wall', -7.14, 2.5, -18));
  addWindowWallX(7, -26, -10, 5.0, -24.4, -11.6, 0.45, 4.55, 1, false);
  addDoorWallZ(-7, 7, -10, 5.0, -1, 'acc');
  addDoorWallZ(-7, 7, -26, 5.0, -1, 'cyan');
  addBaseboards(-7, 7, -26, -10.28, true, false);
  addBounce(-4.2, -18.0, 5.2, 14.0, 0x5fe0ff, 0.14); addBounce(2.6, -18.0, 4.4, 5.8, 0xffe08a, 0.14);
  addShaft(-2.5, 4.9, -18, 0.85, 2.8, 4.6, 0xfff2cf, 0.16); addShaft(2.6, 4.9, -18.0, 0.45, 1.75, 4.6, 0xaef0ff, 0.16);

  pillLabel('UNOMi EMOTION ENGINE · SHOWCASE', 0, 4.35, -25.8, 0, YEL, 5.6, 0.44);
  pillLabel('PROJECTS', 0, 2.90, -25.78, 0, CY, 1.9, 0.30);

  const bayZs = [-12.4, -16.15, -19.9, -23.65];
  C.unomiMedia.slice(0, 4).forEach((item, i) => addMediaBay(item, -6.92, 2.38, bayZs[i], PI / 2, 3.1, 1.88, { accent: i >= 2 ? ACC : CY }));

  act(plaque(-4.35, 1.88, -10.34, PI, 3.85, 2.25, 'External AI Server Architecture', [
    'Heavyweight speech ML cannot stall Unreal Editor or bloat the C++ plugin.',
    'UE 5.8 C++ Plugin -> Async HTTP/JSON -> Cloud Run FastAPI Backend.',
    'Server runs Kaldi forced alignment + INT8 Wav2Vec2 SER in parallel.',
    'Returned phoneme & emotionFrames JSON bakes to UAnimSequence via IAnimationDataController.',
    'Press E for full technical breakdown.'
  ], ACC), 'Read full UNOMi architecture & fixes', () => hooks.job());
  act(plaque(4.35, 1.88, -10.34, PI, 3.85, 2.25, 'C++ & Unreal Editor Bugs Fixed', [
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
  act(plaque(3.65, 1.84, -25.82, 0, 3.35, 1.95, 'How I Work · Cross-DCC Team', [
    C.job.shortDates + ' | ASU Senior Capstone (CSE 485) + Pixel Pirate Studio.',
    'Repo: UNOMi-Solutions/Unreal_Engine_Plugin.',
    'Git/GitHub, Taiga, Discord, Zoom across Unreal 5.8, Blender, Maya & Cinema 4D.'
  ], CY), 'Read How I Work details', () => hooks.how());

  addServerRack(6.2, -25.1, -PI * 0.75);
  addCableBundle(3.55, -18.0, 2.6, 0);

  // Interactive tech island: real 52-blendshape head, live Slate-style readout, tactile controls
  const wbX = 2.6, wbZ = -18.0;
  sSolid(1.2, 0.94, 3.2, 'desk', wbX, 0.47, wbZ);
  sBox(1.28, 0.05, 3.28, 'steel', wbX, 0.955, wbZ); sBox(1.22, 0.04, 3.22, 'cyan', wbX, 0.10, wbZ);
  sCyl(0.27, 0.30, 0.16, 32, 'pot', wbX + 0.08, 1.06, wbZ - 0.1); sCyl(0.235, 0.235, 0.03, 32, 'cyan', wbX + 0.08, 1.145, wbZ - 0.1);
  addContactShadow(wbX, wbZ, 2.1, 4.1, 0.62);
  addFloorMat(wbX - 1.15, wbZ, 0.95, 2.8);
  addFireExtinguisher(-6.62, -10.8);
  addWallVent(-6.98, -24.8, PI / 2);
  addRareRat(-6.85, -24.8, -6.55, -11.4, 9 + rnd() * 14);

  const faceRig = new THREE.Group();
  faceRig.position.set(wbX + 0.08, 1.56, wbZ - 0.1); faceRig.rotation.y = -PI / 2; cur.inner.add(faceRig);
  faceRig.add(fixed(new THREE.Mesh(glossGroup([
    [new THREE.CylinderGeometry(0.11, 0.17, 0.14, 28), 'pot', 0, -0.34, 0], [new THREE.TorusGeometry(0.115, 0.009, 8, 32), 'cyan', 0, -0.275, 0, PI / 2]
  ]), glossMat)));
  const fallbackBust = new THREE.Mesh(glossGroup([
    [new THREE.SphereGeometry(0.16, 20, 14).scale(0.84, 1.12, 0.96), 'skin', 0, 0.02, 0], [new THREE.CylinderGeometry(0.065, 0.085, 0.18, 14), 'skin', 0, -0.18, 0]
  ]), glossMat);
  faceRig.add(fallbackBust);

  let glbHeadMesh = null, glbDict = null, glbInfl = null;
  const glbCur = Object.create(null), eyeL = { o: null }, eyeR = { o: null };
  const glbPromise = new Promise(resolve => {
    const done = ok => { ktx2.dispose(); resolve(ok); };
    try {
      new GLTFLoader().setKTX2Loader(ktx2).setMeshoptDecoder(MeshoptDecoder).load('assets/models/facecap.glb', gltf => {
        const root = gltf.scene, b = new THREE.Box3().setFromObject(root), size = b.getSize(new THREE.Vector3()), ctr = b.getCenter(new THREE.Vector3());
        const sc = 0.56 / Math.max(0.001, size.y);
        root.scale.setScalar(sc); root.position.set(-ctr.x * sc, -b.min.y * sc - 0.28, -ctr.z * sc + 0.01);
        root.traverse(o => {
          if (o.name === 'grp_eyeLeft') eyeL.o = o;
          if (o.name === 'grp_eyeRight') eyeR.o = o;
          if (!o.isMesh) return;
          o.receiveShadow = true;
          if (o.material) { o.material.envMapIntensity = 1.25; if (typeof o.material.roughness === 'number') o.material.roughness = Math.max(0.30, Math.min(0.62, o.material.roughness)); }
          if (o.morphTargetDictionary && o.morphTargetInfluences && !glbHeadMesh) { glbHeadMesh = o; glbDict = o.morphTargetDictionary; glbInfl = o.morphTargetInfluences; }
        });
        fallbackBust.visible = false; faceRig.add(root); done(true);
      }, undefined, () => done(false));
    } catch { done(false); }
  });
  await Promise.race([glbPromise, new Promise(r => setTimeout(r, 1800))]);

  const presets = [
    { name: 'NEUTRAL',  mouth: 0.10, brow: 0.12, open: 0.04, probs: [0.84, 0.07, 0.05, 0.04],
      bs: { browInnerUp: 0.05, mouthSmile_L: 0.08, mouthSmile_R: 0.08 } },
    { name: 'JOY',      mouth: 0.92, brow: 0.36, open: 0.28, probs: [0.06, 0.86, 0.05, 0.03],
      bs: { mouthSmile_L: 0.88, mouthSmile_R: 0.88, cheekSquint_L: 0.62, cheekSquint_R: 0.62, browOuterUp_L: 0.32, browOuterUp_R: 0.32, jawOpen: 0.18, mouthUpperUp_L: 0.25, mouthUpperUp_R: 0.25 } },
    { name: 'SURPRISE', mouth: 0.30, brow: 0.96, open: 0.92, probs: [0.04, 0.10, 0.81, 0.05],
      bs: { browInnerUp: 0.92, browOuterUp_L: 0.85, browOuterUp_R: 0.85, eyeWide_L: 0.88, eyeWide_R: 0.88, jawOpen: 0.72, mouthFunnel: 0.28 } },
    { name: 'FOCUS',    mouth: 0.18, brow: 0.06, open: 0.05, probs: [0.14, 0.06, 0.08, 0.72],
      bs: { browDown_L: 0.68, browDown_R: 0.68, eyeSquint_L: 0.45, eyeSquint_R: 0.45, mouthPress_L: 0.38, mouthPress_R: 0.38 } },
    { name: 'TENSION',  mouth: 0.08, brow: 0.14, open: 0.34, probs: [0.04, 0.05, 0.14, 0.77],
      bs: { browDown_L: 0.82, browDown_R: 0.82, browInnerUp: 0.42, noseSneer_L: 0.45, noseSneer_R: 0.45, mouthFrown_L: 0.72, mouthFrown_R: 0.72, mouthStretch_L: 0.42, mouthStretch_R: 0.42, jawOpen: 0.22 } }
  ];
  let presetIdx = 1, mouthT = presets[1].mouth, browT = presets[1].brow, openT = presets[1].open;
  const jitterModes = [{ name: 'OFF', amp: 0, rate: 0 }, { name: 'SUBTLE', amp: 0.35, rate: 4.0 }, { name: 'ACTIVE', amp: 0.78, rate: 7.5 }];
  let jitterIdx = 1, lastJit = 0, jitU = 0, jitV = 0;

  const slateRy = -PI / 2 + 0.22, slatePanel = screen(1.18, 0.84, 384, 288, wbX + 0.02, 1.38, wbZ + 0.95, slateRy);
  sBox(0.05, 0.92, 1.26, 'trim', wbX + 0.08, 1.38, wbZ + 0.96, 0, 0.22);
  pane(1.2, 0.86, wbX + 0.012, 1.38, wbZ + 0.948, slateRy, 0, 0xe8fbff, 0.0);
  const slateBG = makeCanvas(384, 288);
  slateBG.g.scale(1.5, 1.5); screenBg(slateBG.g, 256, 192);
  slateBG.g.fillStyle = 'rgba(255,255,255,0.14)'; slateBG.g.fillRect(0, 0, 256, 22);
  slateBG.g.fillStyle = '#d5ff9a'; slateBG.g.font = `600 11px ${SANS}`; slateBG.g.fillText('SFacialExpressionPanel · ARKit 52', 8, 15);
  slatePanel.userData.g.scale(1.5, 1.5);
  function drawSlatePanel() {
    const g = slatePanel.userData.g, p = presets[presetIdx], jm = jitterModes[jitterIdx];
    const bar = (x, y, w, h, v, col) => { g.fillStyle = 'rgba(255,255,255,0.18)'; g.fillRect(x, y, w, h); g.fillStyle = col; g.fillRect(x, y, w * v, h); g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(x, y, w * v, h * 0.4); };
    g.drawImage(slateBG.c, 0, 0, 256, 192);
    g.fillStyle = '#9defff'; g.font = `700 13px ${SANS}`; g.fillText('PRESET: ' + p.name, 8, 38);
    g.font = `10px ${SANS}`;
    ['NEU', 'JOY', 'SUR', 'FOC'].forEach((lb, i) => {
      const y = 48 + i * 16; g.fillStyle = '#cdeefa'; g.fillText(lb, 8, y + 8); bar(36, y, 172, 8, p.probs[i], i === 1 ? ACC : CY); g.fillStyle = '#fff'; g.fillText(((p.probs[i] * 100) | 0) + '%', 214, y + 8);
    });
    g.fillStyle = '#e3f7ff'; g.fillText('Mouth/Jaw: ' + ((mouthT * 100) | 0) + '%', 8, 124); bar(8, 128, 240, 7, mouthT, ACC);
    g.fillStyle = '#e3f7ff'; g.fillText('BrowLift: ' + ((browT * 100) | 0) + '%', 8, 148); bar(8, 152, 240, 7, browT, YEL);
    g.fillStyle = '#fff'; g.fillText(`EyeLook [${jm.name}] ${jitU.toFixed(2)},${jitV.toFixed(2)}`, 8, 180);
    slatePanel.userData.t.needsUpdate = true;
  }
  drawSlatePanel();

  const bPreset = addTactileButton(0.20, 0.24, 0.055, 'PRESET', CY, wbX - 0.38, 0.99, wbZ + 0.92, -PI / 2, () => {
    presetIdx = (presetIdx + 1) % presets.length;
    const p = presets[presetIdx]; mouthT = p.mouth; browT = p.brow; openT = p.open;
    bPreset.userData.act.label = 'Cycle Emotion Engine preset (' + p.name + ')';
    drawSlatePanel(); hooks.toast('Emotion preset: ' + p.name);
  }, 'Cycle Emotion Engine preset (' + presets[presetIdx].name + ')');
  addTactileButton(0.20, 0.24, 0.055, 'MOUTH', ACC, wbX - 0.38, 0.99, wbZ + 0.30, -PI / 2, () => {
    mouthT = ((Math.round(mouthT * 3) + 1) % 4) / 3; openT = mouthT * 0.85;
    drawSlatePanel(); hooks.toast('Jaw/Mouth morph target: ' + Math.round(mouthT * 100) + '%');
  }, 'Step Mouth/Jaw morph-target slider');
  addTactileButton(0.20, 0.24, 0.055, 'BROW', YEL, wbX - 0.38, 0.99, wbZ - 0.32, -PI / 2, () => {
    browT = ((Math.round(browT * 3) + 1) % 4) / 3;
    drawSlatePanel(); hooks.toast('Brow morph target: ' + Math.round(browT * 100) + '%');
  }, 'Step Brow morph-target slider');
  const dJit = addTactileButton(0.20, 0.24, 0.055, 'JITTER', MAG, wbX - 0.38, 0.99, wbZ - 0.94, -PI / 2, () => {
    jitterIdx = (jitterIdx + 1) % jitterModes.length;
    const jm = jitterModes[jitterIdx];
    dJit.userData.act.label = 'Cycle Eye Jitter blendshapes (' + jm.name + ')';
    if (jm.amp === 0) { jitU = 0; jitV = 0; }
    drawSlatePanel(); hooks.toast('Eye jitter blendshapes: ' + jm.name);
  }, 'Cycle Eye Jitter blendshapes (' + jitterModes[jitterIdx].name + ')');

  plaque(wbX - 0.65, 0.56, wbZ, -PI / 2, 2.5, 0.52, 'Interactive ARKit Morph Demo', 'Real 52-blendshape GLB head (facecap.glb) driven by live morphTargetInfluences. See west wall for real UNOMi captures.', YEL);

  const ALL_SHAPES = [
    'browInnerUp', 'browDown_L', 'browDown_R', 'browOuterUp_L', 'browOuterUp_R', 'eyeWide_L', 'eyeWide_R', 'eyeSquint_L', 'eyeSquint_R', 'eyeBlink_L', 'eyeBlink_R',
    'eyeLookUp_L', 'eyeLookUp_R', 'eyeLookDown_L', 'eyeLookDown_R', 'eyeLookIn_L', 'eyeLookIn_R', 'eyeLookOut_L', 'eyeLookOut_R',
    'cheekSquint_L', 'cheekSquint_R', 'noseSneer_L', 'noseSneer_R', 'jawOpen', 'mouthSmile_L', 'mouthSmile_R', 'mouthFrown_L', 'mouthFrown_R',
    'mouthUpperUp_L', 'mouthUpperUp_R', 'mouthPress_L', 'mouthPress_R', 'mouthStretch_L', 'mouthStretch_R', 'mouthFunnel'
  ];
  anim.push((t, dt) => {
    if (!rooms.unomi.inner.visible) return;
    faceRig.rotation.y = -PI / 2 + (REDUCED ? 0 : Math.sin(t * 0.62) * 0.24);
    const jm = jitterModes[jitterIdx];
    if (jm.amp > 0 && !REDUCED && t - lastJit > Math.max(0.16, 1 / jm.rate)) {
      lastJit = t;
      jitU = (Math.sin(t * 37.3) * 0.6 + Math.cos(t * 91.7) * 0.4) * jm.amp;
      jitV = (Math.cos(t * 53.1) * 0.6 + Math.sin(t * 29.4) * 0.4) * jm.amp * 0.7;
      if (currentRoom === 'unomi') drawSlatePanel();
    }
    if (!glbHeadMesh || !glbDict || !glbInfl) return;
    const p = presets[presetIdx], bs = p.bs, k = Math.min(1, dt * 7), blink = (!REDUCED && (t % 4.1) > 3.96) ? 1.0 : 0.0;
    for (let i = 0; i < ALL_SHAPES.length; i++) {
      const name = ALL_SHAPES[i], idx = glbDict[name];
      if (idx === undefined) continue;
      let target = bs[name] || 0;
      if (name === 'jawOpen') target = Math.max(target, openT * 0.75);
      else if (name === 'mouthSmile_L' || name === 'mouthSmile_R') target = Math.max(target * 0.5, mouthT * (p.name === 'TENSION' ? 0 : 0.92));
      else if (name === 'browInnerUp' || name === 'browOuterUp_L' || name === 'browOuterUp_R') target = Math.max(target * 0.4, browT * 0.95);
      else if (name === 'eyeBlink_L' || name === 'eyeBlink_R') target = blink;
      else if (name === 'eyeLookIn_L' || name === 'eyeLookOut_R') target = jitU > 0 ? jitU : 0;
      else if (name === 'eyeLookOut_L' || name === 'eyeLookIn_R') target = jitU < 0 ? -jitU : 0;
      else if (name === 'eyeLookUp_L' || name === 'eyeLookUp_R') target = jitV > 0 ? jitV : 0;
      else if (name === 'eyeLookDown_L' || name === 'eyeLookDown_R') target = jitV < 0 ? -jitV : 0;
      const prev = glbCur[name] || 0, next = prev + (target - prev) * (name.startsWith('eyeBlink') ? Math.min(1, dt * 22) : k);
      glbCur[name] = next; glbInfl[idx] = next;
    }
    if (eyeL.o && eyeR.o) { eyeL.o.rotation.set(-jitV * 0.22, jitU * 0.26, 0); eyeR.o.rotation.set(-jitV * 0.22, jitU * 0.26, 0); }
  });

  // Transition corridor, inset between z=-29.68 and z=-26.32 so its walls never poke into either hall
  inRoom('corridor');
  addFloor(-2.2, 2.2, -30, -26, 3.4);
  addCeiling(-2.2, 2.2, -29.68, -26.32, 3.4, true);
  structure(() => sSolid(0.28, 3.4, 3.36, 'wall', -2.34, 1.7, -28));
  addWindowWallX(2.2, -29.68, -26.32, 3.4, -29.2, -26.8, 1.3, 2.5, 1, false);
  addBaseboards(-2.2, 2.2, -29.68, -26.32, false, false);
  plaque(-2.05, 1.68, -28.0, PI / 2, 2.8, 1.5, 'Arizona State University · Expected 2027', [C.edu.degree, 'Senior standing. Capstone CSE 485 (UNOMi).'], CY);
  await step('UNOMi Showcase');

  /* =========================================================================
     3. PROJECT HALL
     ========================================================================= */
  inRoom('project');
  addFloor(-11, 11, -52, -30, 6.2);
  addCeiling(-11, 11, -52, -30, 6.2, true);
  addWindowWallX(-11, -52, -30, 6.2, -50.2, -31.8, 0.4, 5.5, -1, false);
  addWindowWallX(11, -52, -36.5, 6.2, -50.2, -37.2, 0.4, 5.5, 1, false);
  addWindowWallX(11, -36.5, -30, 6.2, -36.0, -31.6, 0, 3.6, 1, true);
  addDoorWallZ(-11, 11, -30, 6.2, 1, 'acc');
  addDoorWallZ(-11, 11, -52, 6.2, -1, 'cyan');
  addBounce(0, -40.8, 8.2, 6.4, 0xffe08a, 0.14); addBounce(-7.0, -40.8, 5.8, 5.2, 0x5fe0ff, 0.16); addBounce(7.4, -42.6, 5.8, 5.2, 0x9aa8ff, 0.14);
  addShaft(0, 6.0, -41, 0.95, 3.2, 5.6, 0xfff2cf, 0.17); addShaft(-7.2, 6.0, -41, 0.8, 2.5, 5.6, 0xaef0ff, 0.16);

  pillLabel('PROJECTS · LIVE DEMOS', 0, 5.15, -51.8, 0, YEL, 4.8, 0.44);
  pillLabel('LIBRARYHORROR GALLERY', 0, 2.92, -51.90, 0, ACC, 3.0, 0.32);
  pillLabel('OVERLOOK & PARKOUR', 10.85, 3.85, -33.8, -PI / 2, CY, 3.0, 0.32);
  addServerRack(-9.8, -50.8, PI * 0.25);
  addServerRack(9.8, -50.8, -PI * 0.25);

  const caseKiosk = (i, x, z, ry) => {
    const p = C.projects[i], accent = i === 1 ? CY : ACC;
    sSolid(2.3, 0.42, 0.34, 'pot', x, 0.21, z); sBox(2.36, 0.03, 0.40, GLOW_KEY[accent], x, 0.40, z);
    sBox(2.38, 2.10, 0.12, 'trim', x, 1.44, z, 0, ry); sBox(2.40, 0.05, 0.18, GLOW_KEY[accent], x, 2.51, z, 0, ry);
    addContactShadow(x, z, 3.0, 1.1, 0.56);
    return act(plaque(x + Math.sin(ry) * 0.12, 1.44, z + Math.cos(ry) * 0.12, ry, 2.22, 1.96, p.name, [
      ...(p.demo ? ['Architecture: ' + p.flow.join(' -> '), '', 'Press E for full Case Study.', 'Press E on the station screen to PLAY LIVE.']
        : [p.short, '', 'Press E for full Case Study.', 'Videos and images are in the gallery straight ahead.'])
    ], accent), 'Read ' + p.name + ' case study', () => hooks.project(i));
  };

  // CENTRE: LibraryHorror. A tabletop model of the library, with a simplified walk-through of the enemy's four states.
  const LIB = C.projects[0], lhMedia = Object.fromEntries(LIB.media.map(m => [m.id, m]));
  const BOOKS = ['black', 'leafDeep', 'red', 'fabric', 'frogGold', 'mag', 'coffee', 'btnAcc'];
  {
    const tx = 0, tz = -40.8, mz = tz + 0.24, top = 0.90, wing = 0.86;
    sCyl(1.34, 1.22, 0.80, 48, 'desk', tx, 0.44, tz); sCyl(1.40, 1.40, 0.06, 48, 'trim', tx, 0.86, tz); emit(new THREE.TorusGeometry(1.39, 0.02, 8, 64), 'amber', tx, 0.86, tz, PI / 2); sCyl(1.25, 1.28, 0.05, 48, 'amber', tx, 0.05, tz);
    addContactShadow(tx, tz, 3.7, 3.7, 0.62); addBox(tx - 1.12, tz - 1.12, tx + 1.12, tz + 1.12);
    sCyl(0.40, 0.40, 0.014, 40, 'coffee', tx, top - 0.004, mz); emit(new THREE.TorusGeometry(0.33, 0.008, 6, 40), 'amber', tx, top + 0.004, mz, PI / 2);
    const shelf = (x, z, ry, w) => inFrame(x, top, z, ry, () => {
      sBox(w, 0.20, 0.05, 'soil', 0, 0.10, 0);
      for (let r = 0; r < 2; r++) for (let k = 0, n = Math.floor(w / 0.028); k < n; k++) emit(new THREE.BoxGeometry(0.020, 0.062 + (k * 7 + r * 3) % 4 * 0.006, 0.02), BOOKS[(k * 5 + r * 3) % BOOKS.length], (k - (n - 1) / 2) * 0.026, 0.055 + r * 0.085, 0.024);
    });
    const wings = [-PI / 2, 0, PI / 2]; // west, north, east
    for (const a of wings) inFrame(tx, 0, mz, -a, () => {
      sBox(0.40, 0.012, 0.74, 'coffee', 0, top - 0.004, -0.74);
      for (const s of [-1, 1]) for (const d of [0.56, 0.90]) inFrame(s * 0.225, 0, -d, 0, () => shelf(0, 0, -s * PI / 2, 0.27));
      shelf(0, -1.09, 0, 0.36);
      emit(new THREE.TorusGeometry(0.40, 0.014, 6, 10, PI / 3), 'trim', -0.20, top + 0.10, -0.40); emit(new THREE.TorusGeometry(0.40, 0.014, 6, 10, PI / 3), 'trim', 0.20, top + 0.10, -0.40, 0, 0, PI * 2 / 3); // gothic arch
    });
    for (const a of [PI * 0.25, -PI * 0.25, PI * 0.80, -PI * 0.80]) shelf(tx + Math.sin(a) * 0.44, mz - Math.cos(a) * 0.44, -a, 0.26);
    for (const [x, z] of [[-0.74, 0.42], [0.74, 0.42], [-0.62, -0.72], [0.62, -0.72]]) { sCyl(0.018, 0.022, 0.10, 8, 'paper', tx + x, top + 0.04, mz + z); emit(new THREE.SphereGeometry(0.016, 8, 6).scale(0.8, 1.7, 0.8), 'acc', tx + x, top + 0.115, mz + z); }

    const token = parts => { const m = new THREE.Mesh(glossGroup(parts), glossMat); m.name = 'token'; cur.inner.add(m); return m; };
    const sleuth = token([[new THREE.ConeGeometry(0.045, 0.13, 12), 'sand', 0, 0.065, 0], [new THREE.SphereGeometry(0.024, 10, 8), 'skin', 0, 0.145, 0], [new THREE.CylinderGeometry(0.040, 0.040, 0.006, 14), 'soil', 0, 0.158, 0], [new THREE.CylinderGeometry(0.020, 0.024, 0.022, 12), 'soil', 0, 0.170, 0], [new THREE.SphereGeometry(0.012, 8, 6), 'amber', 0.03, 0.09, 0.05]]);
    const hunter = token([[new THREE.ConeGeometry(0.055, 0.24, 12), 'eye', 0, 0.12, 0], [new THREE.SphereGeometry(0.028, 10, 8), 'eye', 0, 0.225, 0], [new THREE.SphereGeometry(0.008, 6, 5), 'red', -0.011, 0.23, 0.024], [new THREE.SphereGeometry(0.008, 6, 5), 'red', 0.011, 0.23, 0.024]]);
    const cone = new THREE.Mesh(new THREE.CircleGeometry(0.42, 16, PI / 2 - 0.5, 1.0).rotateX(PI / 2), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthWrite: false, toneMapped: false }));
    cone.position.y = 0.012; hunter.add(cone);

    const STATES = [['DORMANT', 'Waiting, not yet hunting', '#9fd4e8'], ['PATROL', 'Walking its route', '#8edb1c'], ['INVESTIGATE', 'Checking a noise', '#ffc23d'], ['CHASE', 'It has seen the detective', '#ff5a3c']];
    const LOOP = wing * 6, speed = [0, 0.16, 0.20, 0.34];
    let st = 1, hold = 0, a = LOOP / 2, d = 0, sweep = 0;
    // Both tokens walk centre -> wing -> centre around all three wings; u is distance along that loop
    const along = (u, m, turn) => {
      u = ((u % LOOP) + LOOP) % LOOP; const leg = Math.floor(u / wing), k = u / wing - leg, ang = wings[leg >> 1], r = (leg % 2 ? 1 - k : k) * wing;
      m.position.set(tx + Math.sin(ang) * r, top + 0.006, mz - Math.cos(ang) * r);
      const want = Math.atan2(Math.sin(ang), -Math.cos(ang)) + (leg % 2 ? PI : 0), diff = Math.atan2(Math.sin(want - m.rotation.y), Math.cos(want - m.rotation.y)); m.rotation.y += diff * turn;
    };
    const board = screen(1.30, 0.26, 416, 84, tx, 0.52, tz + 1.36);
    sBox(1.38, 0.34, 0.05, 'trim', tx, 0.52, tz + 1.33);
    const show = () => {
      const g = board.userData.g, [n, why, col] = STATES[st]; screenBg(g, 416, 84); cone.material.color.set(col); cone.visible = st > 0;
      g.fillStyle = col; g.font = `700 30px ${SANS}`; g.fillText('ARCHIVIST: ' + n, 16, 38); g.fillStyle = '#e3f7ff'; g.font = `18px ${SANS}`; g.fillText(why + '  ·  simplified model', 16, 66);
      board.userData.t.needsUpdate = true;
    };
    const setState = i => { st = i; hold = 0; sweep = 0; show(); };
    show(); along(d, sleuth, 1); along(a, hunter, 1);
    act(board, 'Read LibraryHorror case study', () => hooks.project(0));
    act(spec(() => new THREE.CylinderGeometry(1.2, 1.2, 0.3, 24), at(tx, top + 0.1, tz)), 'Read LibraryHorror case study', () => hooks.project(0));
    addTactileButton(0.24, 0.18, 0.055, 'ENEMY', ACC, tx, 0.90, tz + 1.22, 0, () => { setState((st + 1) % 4); hooks.toast('Enemy state: ' + STATES[st][0].toLowerCase()); }, 'Change the enemy state');
    anim.push((t, dt) => {
      if (REDUCED || !rooms.project.inner.visible) return;
      if ((hold += dt) > 9) setState((st + 1) % 4);
      d = (d + dt * (st === 3 ? 0.34 : 0.14)) % LOOP;
      if (st === 1) a += dt * speed[1];
      else if (st === 2) { const goal = Math.ceil(a / (2 * wing) - 1e-4) * 2 * wing; if (goal - a > 0.01) a += Math.min(goal - a, dt * speed[2]); else sweep += dt; }
      else if (st === 3) { const gap = ((d - 0.34 - a) % LOOP + LOOP) % LOOP; if (gap < LOOP - 0.3) a += Math.min(gap, dt * (gap > 0.5 ? 0.9 : speed[3])); }
      a = (a + LOOP) % LOOP; along(d, sleuth, Math.min(1, dt * 9)); along(a, hunter, sweep ? 0 : Math.min(1, dt * 9));
      if (sweep) hunter.rotation.y += Math.cos(sweep * 1.6) * dt * 1.5;
    });
  }
  caseKiosk(0, -3.0, -45.6, 0);
  sSolid(2.5, 0.20, 0.34, 'pot', 3.0, 0.10, -45.6); sBox(2.56, 0.03, 0.40, 'acc', 3.0, 0.20, -45.6); sBox(2.5, 2.4, 0.08, 'trim', 3.0, 1.40, -45.66); addContactShadow(3.0, -45.6, 3.1, 1.1, 0.56);
  addMediaBay(lhMedia['lh-cover'], 3.0, 1.74, -45.56, 0, 2.2, 1.24, { accent: ACC });
  addTrashBin(-10.38, -30.75, PI * 0.25, 'RECYCLE');
  addWallVent(-10.95, -47.6, PI / 2);
  addRareRat(-10.75, -47.6, -10.55, -34.2, 14 + rnd() * 18);
  addPlanter(-10.2, -49.2);

  // WEST: Real-Time Surf Report + surfboard
  sSolid(2.7, 0.92, 1.5, 'desk', -7.0, 0.46, -40.8); sBox(2.78, 0.05, 1.58, 'cyan', -7.0, 0.93, -40.8); sBox(2.72, 0.04, 1.52, 'cyan', -7.0, 0.10, -40.8);
  addContactShadow(-7.0, -40.8, 3.6, 2.4, 0.62);
  caseKiosk(1, -7.0, -45.6, 0);
  // Wave simulation wall: real captures from the app, and how it was built
  {
    const wx = -10.42, wz = -35.6, SURF = C.projects[1];
    sSolid(0.16, 3.62, 7.7, 'pot', wx, 1.86, wz); sBox(0.24, 0.05, 7.76, 'cyan', wx, 3.69, wz); sBox(0.30, 0.10, 7.76, 'trim', wx, 0.05, wz);
    addContactShadow(wx + 0.25, wz, 1.2, 8.2, 0.55);
    SURF.media.forEach((item, i) => addMediaBay(item, wx + 0.13, 2.72, wz + 2.54 - i * 2.54, PI / 2, 2.36, 1.3275, { caption: 'line' }));
    act(plaque(wx + 0.12, 0.90, wz + 1.92, PI / 2, 3.62, 1.36, 'How I added the wave simulation', SURF.sim.how, CY), 'Read how the wave simulation works', () => hooks.project(1));
    act(plaque(wx + 0.12, 0.90, wz - 1.92, PI / 2, 3.62, 1.36, 'The physics behind it', SURF.sim.physics, CY), 'Read how the wave simulation works', () => hooks.project(1));
  }
  { // surfboard on its stand
    const bx = -9.2, bz = -41.1;
    const shape = new THREE.Shape(); shape.moveTo(0, 1.05);
    shape.bezierCurveTo(0.24, 0.85, 0.30, 0.30, 0.28, -0.25); shape.bezierCurveTo(0.25, -0.72, 0.16, -0.95, 0.11, -1.04); shape.lineTo(-0.11, -1.04);
    shape.bezierCurveTo(-0.16, -0.95, -0.25, -0.72, -0.28, -0.25); shape.bezierCurveTo(-0.30, 0.30, -0.24, 0.85, 0, 1.05);
    const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.045, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.018, bevelSegments: 4, curveSegments: 20 }); geo.center();
    gloss(geo, 'pot');
    // graphic is painted straight into vertex colour bands via the deck decal below
    inFrame(bx, 0, bz, 0.42, () => {
      sBox(0.65, 0.06, 0.48, 'steel', 0, 0.03, 0); for (const s of [-0.24, 0.24]) sBox(0.05, 0.85, 0.05, 'steel', s, 0.45, -0.14);
      const m = at(0, 1.12, 0.04, -0.14); cur.push('props', geo.applyMatrix4(m));
      const deck = atlas.stamp(1, 1, (g, cw, ch) => {
        const l = g.createLinearGradient(0, 0, 0, ch); l.addColorStop(0, '#ffffff'); l.addColorStop(0.5, '#d9f6ff'); l.addColorStop(1, '#37bfe9'); g.fillStyle = l; g.fillRect(0, 0, cw, ch);
        g.fillStyle = CY; g.fillRect(0, 143, 256, 26); g.fillStyle = YEL; g.fillRect(0, 172, 256, 12); g.fillStyle = ACC; g.fillRect(0, 187, 256, 13);
        g.fillStyle = '#0a6fa6'; g.fillRect(124, 0, 8, 512); rr(g, 62, 395, 132, 92, 16); g.fill();
        g.fillStyle = 'rgba(255,255,255,.35)'; g.fillRect(40, 0, 34, 512);
      }, 256, 512);
      const face = new THREE.ShapeGeometry(shape, 20), p = face.attributes.position, uv = face.attributes.uv;
      for (let i = 0; i < p.count; i++) uv.setXY(i, (p.getX(i) + 0.31) / 0.62, (p.getY(i) + 1.08) / 2.16);
      face.deleteAttribute('normal'); deck.copy(face); deck.applyMatrix4(new THREE.Matrix4().makeTranslation(0, -0.005, 0.0445)).applyMatrix4(m); atlas.statics.push(deck);
      for (const [fx, fy, r] of [[0, -0.82, 0], [-0.13, -0.68, 0.12], [0.13, -0.68, -0.12]]) emit(bevelBox(0.015, 0.15, 0.12), 'btnCyan', fx, 1.12 + fy, -0.06, 0, r, 0);
      act(spec(() => new THREE.BoxGeometry(0.6, 2.1, 0.09), m), 'PLAY Real-Time Surf Report (surf-report)', () => hooks.play(1));
    });
    addBox(bx - 0.42, bz - 0.35, bx + 0.42, bz + 0.35);
  }
  const tide = screen(2.25, 1.22, 320, 176, -7.15, 0.96, -40.8, 0, -PI / 2);
  act(tide, 'PLAY Real-Time Surf Report (live app)', () => hooks.play(1));
  const tideBG = makeCanvas(320, 176); screenBg(tideBG.g, 320, 176);
  tideBG.g.strokeStyle = 'rgba(160,235,255,0.25)'; tideBG.g.lineWidth = 1;
  for (let y = 30; y < 176; y += 28) { tideBG.g.beginPath(); tideBG.g.moveTo(0, y); tideBG.g.lineTo(320, y); tideBG.g.stroke(); }
  tideBG.g.fillStyle = '#fff'; tideBG.g.font = `600 14px ${SANS}`; tideBG.g.fillText('24H TIDE · E: LAUNCH SURF-REPORT', 10, 20);
  let tideAcc = 1;
  anim.push((t, dt) => {
    if (tideAcc < 1 && !rooms.project.inner.visible) return;
    tideAcc += dt; if (tideAcc < 0.09) return; tideAcc = 0;
    const g = tide.userData.g, tt = REDUCED ? 0 : t; g.drawImage(tideBG.c, 0, 0);
    g.beginPath(); g.moveTo(0, 176);
    for (let x = 0; x <= 320; x += 8) g.lineTo(x, 100 + Math.sin(x / 45 + tt * 0.65) * 40 + Math.sin(x / 20 + tt * 0.4) * 8);
    g.lineTo(320, 176); g.fillStyle = 'rgba(40,200,245,0.38)'; g.fill(); g.strokeStyle = '#8ff0ff'; g.lineWidth = 3; g.stroke();
    tide.userData.t.needsUpdate = true;
  });

  const waveGeo = gloss(new THREE.PlaneGeometry(0.84, 0.52, 22, 10), 'btnCyan');
  const wave = new THREE.Mesh(waveGeo, glossMat); wave.rotation.x = -PI / 2; wave.position.set(-6.25, 1.2, -40.8); cur.inner.add(fixed(wave));
  sBox(0.90, 0.05, 0.58, 'trim', -6.25, 0.975, -40.8); sBox(0.83, 0.17, 0.51, 'btnCyan', -6.25, 1.07, -40.8);
  glassBox(0.88, 0.50, 0.56, -6.25, 1.25, -40.8);
  act(spec(() => new THREE.BoxGeometry(0.88, 0.54, 0.56), at(-6.25, 1.22, -40.8)), 'PLAY Real-Time Surf Report (live app)', () => hooks.play(1));
  let waveAcc = 1;
  anim.push((t, dt) => {
    if (!rooms.project.inner.visible || currentRoom !== 'project') return;
    waveAcc += dt; if (waveAcc < 0.033) return; waveAcc = 0;
    const p = waveGeo.attributes.position, n = waveGeo.attributes.normal, tt = REDUCED ? 0 : t;
    for (let i = 0; i < p.count; i++) { // analytic height + normal: no computeVertexNormals garbage
      const a = p.getX(i) * 9 - tt * 2.2, b = p.getY(i) * 7 + tt, dx = Math.cos(a) * 0.324, dy = Math.cos(b) * 0.084, l = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      p.setZ(i, Math.sin(a) * 0.036 + Math.sin(b) * 0.012); n.setXYZ(i, -dx * l, -dy * l, l);
    }
    p.needsUpdate = n.needsUpdate = true;
  });

  // EAST FLANK: Frogify station. The counter is a small pond whose frogs hop to the same chart the big screen plays.
  const rbX = 7.4, rbZ = -42.6, FROG = C.projects[2];
  sSolid(3.3, 2.9, 0.24, 'pot', rbX, 1.45, rbZ - 1.55); sSolid(0.24, 2.9, 3.0, 'pot', rbX - 1.58, 1.45, rbZ); sSolid(0.24, 2.9, 3.0, 'pot', rbX + 1.58, 1.45, rbZ);
  sBox(3.5, 0.18, 3.3, 'leafDeep', rbX, 2.98, rbZ); sBox(3.52, 0.04, 3.32, 'yellow', rbX, 2.87, rbZ); sBox(3.0, 0.03, 2.9, 'trim', rbX, 2.845, rbZ); sBox(2.6, 0.03, 0.10, 'ceilPanel', rbX, 2.825, rbZ);
  for (const s of [-1, 1]) sCyl(0.03, 0.03, 2.8, 10, 'yellow', rbX + s * 1.58, 1.42, rbZ + 1.51);
  addContactShadow(rbX, rbZ + 0.85, 2.8, 1.2, 0.58);
  addCableBundle(rbX, rbZ - 2.3, 1.2, PI / 2);

  const ball = (r, sx, sy, sz, a = 18, b = 12) => new THREE.SphereGeometry(r, a, b).scale(sx, sy, sz);
  // Frog facing +z, feet at y = 0; k = body radius
  const frogGeo = (k, skin, spots) => {
    const p = [
      [ball(k, 1.06, 0.80, 0.98, 24, 16), skin, 0, k * 0.80, 0], [ball(k * 0.62, 1.12, 0.74, 0.9, 24, 16), 'petal', 0, k * 0.50, k * 0.46],
      [new THREE.TorusGeometry(1, 0.02, 6, 28, 1.9).rotateZ((PI - 1.9) / 2).rotateX(PI / 2).scale(k * 1.03, k, k * 0.955), 'eye', 0, k * 1.02, 0]
    ];
    for (const s of [-1, 1]) p.push(
      [ball(k * 0.36, 1, 1, 0.9), skin, s * k * 0.52, k * 1.42, k * 0.34], [ball(k * 0.27, 1, 1, 1), 'eye', s * k * 0.56, k * 1.46, k * 0.47],
      [ball(k * 0.075, 1, 1, 1, 8, 6), 'pot', s * k * 0.56 - k * 0.07, k * 1.57, k * 0.70],
      [ball(k * 0.50, 0.72, 0.80, 1.1), skin, s * k * 0.98, k * 0.42, -k * 0.16], [ball(k * 0.30, 1.1, 0.34, 1.5, 12, 8), skin, s * k * 1.08, k * 0.10, k * 0.36, 0, s * 0.5],
      [ball(k * 0.24, 1.1, 0.40, 1.4, 12, 8), 'petal', s * k * 0.50, k * 0.10, k * 0.86, 0, s * 0.25]
    );
    if (spots) for (const [x, y, z, r] of [[-0.30, 1.50, -0.34, 0.20], [0.34, 1.46, -0.42, 0.24], [0.02, 1.36, -0.74, 0.20], [-0.80, 1.10, -0.44, 0.18], [0.84, 1.06, -0.36, 0.16]]) p.push([ball(k * r, 1, 0.55, 1, 10, 8), 'frogSpot', x * k, y * k, z * k]);
    return glossGroup(p);
  };
  const padGeo = r => { // notched leaf with a raised rim and veins
    const p = [[new THREE.CylinderGeometry(r, r * 0.95, r * 0.06, 32, 1, false, 0.28, PI * 2 - 0.56), 'leaf'], [new THREE.TorusGeometry(r * 0.98, r * 0.035, 6, 36, PI * 2 - 0.56).rotateX(PI / 2).rotateY(PI * 0.5 - 0.28), 'yellow', 0, r * 0.03, 0]];
    for (let i = 0; i < 8; i++) { const a = 0.62 + i * 0.72; p.push([new THREE.BoxGeometry(r * 0.03, r * 0.02, r * 0.78), 'leafDeep', Math.sin(a) * r * 0.46, r * 0.036, Math.cos(a) * r * 0.46, 0, a]); }
    return glossGroup(p);
  };
  const lilyGeo = r => {
    const p = [[ball(r * 0.24, 1, 0.8, 1, 12, 8), 'amber', 0, r * 0.22, 0]];
    for (const [n, tilt, d, y] of [[8, 1.12, 0.56, 0.16], [6, 0.66, 0.34, 0.32]]) for (let i = 0; i < n; i++) {
      const a = i / n * PI * 2 + (n === 6 ? 0.4 : 0);
      p.push([ball(r * 0.46, 0.42, 1, 0.14, 10, 8).applyMatrix4(xform(0, 0, 0, tilt)).applyMatrix4(xform(Math.sin(a) * d * r, y * r, Math.cos(a) * d * r, 0, a)), 'petal']);
    }
    return glossGroup(p);
  };
  const put = (g, ...t) => cur.push('props', g.applyMatrix4(at(...t)));

  // Roof: one big frog on a lilypad
  put(padGeo(1.0), rbX, 3.13, rbZ + 0.72, 0, 2.5); put(frogGeo(0.62, 'frogGreen', true), rbX, 3.16, rbZ + 0.86);
  put(padGeo(0.50), rbX + 1.22, 3.10, rbZ + 1.02, 0, 0.6); put(lilyGeo(0.36), rbX + 1.22, 3.13, rbZ + 1.02); put(padGeo(0.42), rbX - 1.26, 3.10, rbZ + 1.10, 0, -1.2);
  pillLabel('FROGIFY', rbX, 2.98, rbZ + 1.665, 0, YEL, 1.5, 0.32);

  const hw = screen(2.55, 2.05, 448, 360, rbX, 1.52, rbZ - 1.40), hg = hw.userData.g;
  sBox(2.67, 2.17, 0.03, 'leafDeep', rbX, 1.52, rbZ - 1.42);
  act(hw, 'PLAY Frogify (live iframe)', () => hooks.play(2));
  act(plaque(rbX - 1.76, 1.65, rbZ, -PI / 2, 2.2, 1.85, FROG.name, [
    'Pipeline: ' + FROG.flow.join(' -> '), '', 'Press E for full Case Study.', 'Step inside booth & press E on screen to PLAY.'
  ], YEL), 'Read Frogify case study', () => hooks.project(2));

  // Counter pond
  const cz = rbZ + 0.85, laneX = [-0.84, -0.44, 0.44, 0.84];
  sSolid(2.1, 0.9, 0.48, 'desk', rbX, 0.45, cz);
  sBox(2.14, 0.05, 0.05, 'steel', rbX, 0.92, cz + 0.235); sBox(2.14, 0.05, 0.05, 'steel', rbX, 0.92, cz - 0.235); for (const s of [-1, 1]) sBox(0.05, 0.05, 0.52, 'steel', rbX + s * 1.045, 0.92, cz);
  sBox(2.06, 0.03, 0.44, 'pond', rbX, 0.905, cz);
  const frogs = ['frogGreen', 'frogGold', 'frogCoral', 'frogBlue'].map((skin, i) => {
    put(padGeo(0.175), rbX + laneX[i], 0.928, cz - 0.01, 0, 2.4 + i * 0.9);
    sign(0.075, 0.075, (g, w, h) => { g.fillStyle = '#0c4a45'; g.beginPath(); g.arc(w / 2, h / 2, w / 2 - 1, 0, 7); g.fill(); g.fillStyle = '#fff'; g.font = `700 ${h * 0.62}px ${SANS}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('DFJK'[i], w / 2, h * 0.54); }, rbX + laneX[i], 0.972, cz + 0.19, 0, { rx: -0.9, cw: 64, ch: 64 });
    const m = new THREE.Mesh(frogGeo(0.105, skin, false), glossMat); m.position.set(rbX + laneX[i], 0.935, cz - 0.02); m.castShadow = false; m.name = 'frog'; cur.inner.add(m);
    return m;
  });
  put(lilyGeo(0.085), rbX - 0.64, 0.925, cz - 0.15); put(lilyGeo(0.075), rbX + 0.64, 0.925, cz - 0.15);
  sBox(0.34, 0.03, 0.30, 'steel', rbX, 0.92, cz + 0.06);

  // Notes: the shipped beatmap while its song plays, otherwise a quiet looping pattern
  const idle = Array.from({ length: 24 }, (_, i) => ({ time: i * 0.62 + 0.3, lane: [0, 2, 1, 3, 0, 3, 1, 2][(i + (i >> 3)) % 8] })), IDLE_LEN = 24 * 0.62;
  let chart = null, loadingSong = false;
  addTactileButton(0.24, 0.18, 0.055, 'AUDIO', ACC, rbX, 0.935, cz + 0.08, 0, () => {
    if (loadingSong) return;
    if (audio.isLoop()) { audio.stopSong(); hooks.toast('Frogify song OFF'); return; }
    loadingSong = true; hooks.toast('Loading ' + FROG.song.title + '...');
    audio.playSong(FROG.demo, FROG.song)
      .then(n => { if (n) { chart = n; hooks.toast(FROG.song.title + ' ON — frogs hop to the real beatmap'); } })
      .catch(err => { console.warn('[frogify] song unavailable', err); hooks.toast('Could not load the song. Press E on the screen to play Frogify.'); })
      .finally(() => { loadingSong = false; });
  }, 'Start or stop a Frogify song');

  // Pond backdrop, painted once
  const pondBG = makeCanvas(448, 360), HIT_Y = 292;
  const laneAt = (l, k) => 224 + (l - 1.5) * (34 + 66 * k); // k: 0 at the horizon, 1 at the frogs
  {
    const g = pondBG.g, l = g.createLinearGradient(0, 0, 0, 360);
    l.addColorStop(0, '#4d8a72'); l.addColorStop(0.16, '#2f6a5d'); l.addColorStop(0.5, '#1d4d4a'); l.addColorStop(1, '#0f2f31'); g.fillStyle = l; g.fillRect(0, 0, 448, 360);
    for (let i = 0; i < 90; i++) { const y = 200 + rnd() * 160, r = 6 + rnd() * 14 * (y / 360); g.fillStyle = `rgba(${rnd() < 0.5 ? '10,40,42' : '60,110,100'},0.22)`; g.beginPath(); g.ellipse(rnd() * 448, y, r, r * 0.55, 0, 0, 7); g.fill(); }
    g.strokeStyle = 'rgba(190,240,220,0.12)'; g.lineWidth = 1.5;
    for (let i = 0; i < 40; i++) { const y = 62 + rnd() * 280, x = rnd() * 448, w = 14 + rnd() * 50; g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + w / 2, y - 4, x + w, y); g.stroke(); }
    g.lineCap = 'round';
    for (let i = 0; i < 46; i++) { const side = i % 2 ? 1 : -1, x = 224 + side * (120 + rnd() * 110), b = 60 + rnd() * 60; g.strokeStyle = rnd() < 0.5 ? '#173f30' : '#2a6143'; g.lineWidth = 1.5 + rnd() * 2.5; g.beginPath(); g.moveTo(x, b); g.quadraticCurveTo(x + side * 3, b * 0.4, x + (rnd() - 0.4) * 22 * side, -8); g.stroke(); }
    const lily = (x, y, r) => {
      g.fillStyle = '#6fbf6a'; g.beginPath(); g.ellipse(x, y, r * 1.5, r * 0.62, 0, 0, 7); g.fill();
      for (let i = 0; i < 9; i++) { const a = i / 9 * 6.283; g.save(); g.translate(x + Math.cos(a) * r * 0.42, y - r * 0.24 + Math.sin(a) * r * 0.16); g.rotate(a); g.fillStyle = i % 2 ? '#fff' : '#f3dbe8'; g.beginPath(); g.ellipse(0, 0, r * 0.46, r * 0.17, 0, 0, 7); g.fill(); g.restore(); }
      g.fillStyle = '#ffd34d'; g.beginPath(); g.arc(x, y - r * 0.28, r * 0.17, 0, 7); g.fill();
    };
    lily(60, 130, 18); lily(390, 122, 16); lily(26, 214, 27); lily(424, 206, 25);
  }
  const drawPad = (g, x, y, r, col, rim) => {
    g.fillStyle = 'rgba(4,26,26,0.35)'; g.beginPath(); g.ellipse(x, y + r * 0.16, r * 1.04, r * 0.44, 0, 0, 7); g.fill();
    g.fillStyle = col; g.beginPath(); g.moveTo(x, y); g.ellipse(x, y, r, r * 0.42, 0, 1.75, 1.75 + 5.95); g.closePath(); g.fill(); g.strokeStyle = rim; g.lineWidth = Math.max(1, r * 0.06); g.stroke();
  };
  const FROG_HEX = [['#55b948', '#2f7f2c'], ['#f4b41e', '#b57708'], ['#ff8a72', '#c84a38'], ['#2f93ea', '#1558a8']];
  const drawFrog = (g, x, y, r, [a, b]) => {
    const l = g.createRadialGradient(x - r * 0.3, y - r * 0.6, r * 0.1, x, y, r * 1.2); l.addColorStop(0, '#fff'); l.addColorStop(0.16, a); l.addColorStop(1, b);
    g.fillStyle = b; for (const s of [-1, 1]) { g.beginPath(); g.ellipse(x + s * r * 0.86, y + r * 0.34, r * 0.34, r * 0.24, 0, 0, 7); g.fill(); }
    g.fillStyle = l; g.beginPath(); g.ellipse(x, y, r, r * 0.76, 0, 0, 7); g.fill();
    for (const s of [-1, 1]) {
      g.fillStyle = a; g.beginPath(); g.arc(x + s * r * 0.5, y - r * 0.56, r * 0.33, 0, 7); g.fill();
      g.fillStyle = '#10201c'; g.beginPath(); g.arc(x + s * r * 0.52, y - r * 0.56, r * 0.22, 0, 7); g.fill(); g.fillStyle = '#fff'; g.beginPath(); g.arc(x + s * r * 0.52 - r * 0.07, y - r * 0.64, r * 0.07, 0, 7); g.fill();
    }
    g.strokeStyle = b; g.lineWidth = r * 0.07; g.beginPath(); g.arc(x, y - r * 0.06, r * 0.42, 0.5, 2.64); g.stroke();
  };

  const LEAD = 2.6, HOP = 0.34, since = new Float32Array(4); // seconds since each lane's last note
  let hwAcc = 1;
  anim.push((t, dt) => {
    const first = hwAcc >= 1;
    if (!first && !rooms.project.inner.visible) return;
    const live = audio.isLoop() && chart, notes = live ? chart : idle, len = live ? audio.songLength() : IDLE_LEN, now = live ? audio.songTime() : REDUCED ? 0.1 : t % len;
    since.fill(9);
    for (let i = 0; i < notes.length; i++) { const d = now - notes[i].time; if (d >= 0 && d < since[notes[i].lane]) since[notes[i].lane] = d; }
    for (let i = 0; i < 4; i++) {
      const u = Math.min(1, since[i] / HOP), h = REDUCED ? 0 : Math.sin(u * PI), sq = u >= 1 && !REDUCED ? 1 + Math.sin(t * 2.4 + i) * 0.02 : 1;
      frogs[i].position.y = 0.935 + h * 0.17; frogs[i].scale.set(1 - h * 0.08, sq + h * 0.14, 1 - h * 0.08);
    }
    hwAcc += dt; if (hwAcc < 0.05) return; hwAcc = 0;

    const lv = audio.levels();
    hg.drawImage(pondBG.c, 0, 0);
    for (let i = 0; i < notes.length; i++) {
      let d = notes[i].time - now; if (d < -1) d += len; // wrap, so the loop has no gap
      if (d < 0 || d > LEAD) continue;
      const k = Math.pow(1 - d / LEAD, 1.7);
      drawPad(hg, laneAt(notes[i].lane, k), 92 + (HIT_Y - 92) * k, 9 + 31 * k, '#8fd183', '#d6f5bf');
    }
    for (let i = 0; i < 4; i++) {
      const x = laneAt(i, 1), s = since[i], h = REDUCED ? 0 : Math.sin(Math.min(1, s / HOP) * PI);
      if (s < 0.7) { hg.strokeStyle = `rgba(200,255,235,${(0.7 * (1 - s / 0.7)).toFixed(2)})`; hg.lineWidth = 2; hg.beginPath(); hg.ellipse(x, HIT_Y + 8, 40 + s * 34, 17 + s * 14, 0, 0, 7); hg.stroke(); }
      hg.globalAlpha = 0.25 + lv[i] * 0.6; hg.fillStyle = '#c9ffe9'; hg.beginPath(); hg.ellipse(x, HIT_Y + 6, 46, 20, 0, 0, 7); hg.fill(); hg.globalAlpha = 1;
      drawPad(hg, x, HIT_Y + 6, 42, '#4f9f52', '#a9dd8f'); drawFrog(hg, x, HIT_Y - 12 - h * 40, 26, FROG_HEX[i]);
      hg.fillStyle = '#eafff6'; hg.font = `700 17px ${SANS}`; hg.textAlign = 'center'; hg.fillText('DFJK'[i], x, 344);
    }
    hg.fillStyle = '#fff'; hg.font = `300 40px ${SANS}`; hg.fillText('F R O G I F Y', 224, 48);
    hg.font = `600 14px ${SANS}`; hg.fillText(live ? FROG.song.title.toUpperCase() + ' · E: PLAY' : 'ORANGE: AUDIO · E: PLAY', 224, 74);
    hw.userData.t.needsUpdate = true;
  });

  /* ---- Sky overlook balcony + parkour ---- */
  addFloor(11.0, 14.6, -36.0, -31.6, 6, true);
  addBox(14.55, -36.0, 14.8, -31.5); addBox(11.0, -31.65, 14.7, -31.4); addBox(11.0, -36.2, 12.1, -35.95);
  const parkourPads = [
    { x: 13.3, z: -37.6, w: 1.8, d: 1.6, y: 0.45, col: 'cyan' }, { x: 14.4, z: -39.7, w: 1.7, d: 1.6, y: 1.05, col: 'yellow' }, { x: 12.8, z: -41.8, w: 1.7, d: 1.6, y: 1.65, col: 'cyan' },
    { x: 14.5, z: -43.9, w: 1.6, d: 1.5, y: 2.30, col: 'mag' }, { x: 13.1, z: -46.0, w: 1.7, d: 1.5, y: 2.95, col: 'cyan' }, { x: 14.6, z: -48.0, w: 1.6, d: 1.5, y: 3.60, col: 'yellow' },
    { x: 12.9, z: -50.0, w: 1.7, d: 1.5, y: 4.25, col: 'cyan' }, { x: 14.2, z: -51.6, w: 1.6, d: 1.4, y: 4.85, col: 'mag' }, { x: 13.8, z: -53.8, w: 2.8, d: 2.6, y: 5.40, col: 'yellow', summit: true }
  ];
  let summitBeacon = null; const padTops = [];
  structure(() => {
    sBox(3.7, 0.26, 4.5, 'trim', 12.85, -0.15, -33.8); sBox(3.5, 0.08, 4.3, 'cyan', 12.85, -0.32, -33.8);
    for (const tz of [-35.4, -32.2]) sBox(4.4, 0.22, 0.22, 'trim', 12.6, -1.75, tz, 0, 0, 0.72);
    sCyl(0.045, 0.045, 4.5, 12, 'steel', 14.6, 1.15, -33.8, PI / 2); sCyl(0.045, 0.045, 3.6, 12, 'steel', 12.8, 1.15, -31.6, 0, 0, PI / 2); sCyl(0.045, 0.045, 1.1, 12, 'steel', 11.55, 1.15, -36.0, 0, 0, PI / 2);
    sBox(0.04, 0.03, 4.4, 'cyan', 14.55, 1.08, -33.8);
    for (const [px, pz] of [[14.6, -36.0], [14.6, -33.8], [14.6, -31.6], [12.8, -31.6], [12.1, -36.0]]) { sCyl(0.05, 0.05, 1.15, 12, 'trim', px, 0.575, pz); emit(new THREE.SphereGeometry(0.075, 14, 10), 'btnCyan', px, 1.19, pz); }
    pane(4.4, 1.04, 14.6, 0.58, -33.8, -PI / 2, 0, 0xaeeaff, 0.12, 'shellGlass'); pane(3.6, 1.04, 12.8, 0.58, -31.6, 0, 0, 0xaeeaff, 0.12, 'shellGlass'); pane(1.1, 1.04, 11.55, 0.58, -36.0, 0, 0, 0xaeeaff, 0.12, 'shellGlass');
    for (const p of parkourPads) {
      addPlatform(p.x - p.w / 2, p.z - p.d / 2, p.x + p.w / 2, p.z + p.d / 2, p.y, 0.24);
      emit(bevelBox(p.w, 0.20, p.d, 0.06), 'acrylic', p.x, p.y - 0.10, p.z); sBox(p.w - 0.3, 0.10, p.d - 0.3, 'pot', p.x, p.y - 0.24, p.z);
      for (const s of [-1, 1]) { sBox(p.w - 0.05, 0.04, 0.05, p.col, p.x, p.y - 0.005, p.z + s * (p.d / 2 - 0.03)); sBox(0.05, 0.04, p.d - 0.05, p.col, p.x + s * (p.w / 2 - 0.03), p.y - 0.005, p.z); }
      const g = new THREE.PlaneGeometry(p.w - 0.16, p.d - 0.16), uv = g.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * p.w / 2.2, uv.getY(i) * p.d / 2.2);
      padTops.push(g.applyMatrix4(xform(p.x, p.y + 0.004, p.z, -PI / 2)));
    }
  });
  const pads = new THREE.Mesh(mergeGeometries(padTops), deckMat); padTops.forEach(g => g.dispose()); pads.receiveShadow = true; pads.name = 'parkour'; cur.shell.add(fixed(pads));
  addHazard(13.3, -35.8, 2.2, 0.34);
  {
    const s = parkourPads[8];
    summitBeacon = new THREE.Mesh(gloss(new THREE.OctahedronGeometry(0.32, 0), 'yellow'), glossMat);
    summitBeacon.position.set(s.x, s.y + 0.72, s.z); cur.inner.add(summitBeacon);
    act(summitBeacon, 'Return to Sky Overlook Balcony', () => hooks.toast('Nice climb! Press M to fast-travel or jump down to respawn on the balcony.'));
  }
  await step('Project hall & Parkour');

  /* =========================================================================
     4. LIBRARYHORROR GALLERY: three video bays, six image bays, story and build notes
     ========================================================================= */
  inRoom('library');
  addFloor(-8, 8, -68, -52, 5.2);
  addCeiling(-8, 8, -68, -52, 5.2, false);
  structure(() => { sSolid(0.28, 5.2, 16, 'wall', -8.14, 2.6, -60); sSolid(0.28, 5.2, 16, 'wall', 8.14, 2.6, -60); });
  addDoorWallZ(-8, 8, -68, 5.2, -1, 'acc');
  addBaseboards(-8, 8, -68, -52.28, false, false);
  addBounce(-5.2, -60, 4.6, 13, 0xffd9a0, 0.16); addBounce(5.2, -60, 4.6, 13, 0x5fe0ff, 0.12);
  addShaft(0, 5.0, -60, 0.8, 2.7, 4.7, 0xfff2cf, 0.18);

  sign(4.6, 8.6, (g, w, h) => { // reading-room rug
    g.fillStyle = '#7d2430'; rr(g, 0, 0, w, h, 14); g.fill(); g.strokeStyle = '#e8b45a'; g.lineWidth = 7; rr(g, 16, 16, w - 32, h - 32, 10); g.stroke(); g.lineWidth = 2; rr(g, 30, 30, w - 60, h - 60, 8); g.stroke();
    g.fillStyle = '#96323d'; for (let y = 60; y < h - 40; y += 44) for (let x = 60 + (y / 44 & 1) * 22; x < w - 40; x += 44) { g.beginPath(); g.moveTo(x, y - 12); g.lineTo(x + 8, y); g.lineTo(x, y + 12); g.lineTo(x - 8, y); g.fill(); }
  }, 0, 0.012, -60, 0, { rx: -PI / 2, cw: 440, ch: 822 });
  pillLabel('LIBRARYHORROR', 0, 4.10, -67.66, 0, ACC, 4.6, 0.62);
  pillLabel('SKILLS & COURSEWORK', 0, 2.95, -67.62, 0, CY, 2.8, 0.30);

  addMediaBay(lhMedia['lh-puzzles'], -7.92, 2.45, -55.2, PI / 2, 3.1, 1.744, { accent: ACC });
  addMediaBay(lhMedia['lh-trailer'], -7.92, 2.66, -60, PI / 2, 5.0, 2.8125, { accent: ACC });
  addMediaBay(lhMedia['lh-archivist'], -7.92, 2.45, -64.8, PI / 2, 3.1, 1.744, { accent: ACC });
  ['lh-rotunda', 'lh-vespers', 'lh-maps', 'lh-stacks', 'lh-case-files', 'lh-detective'].forEach((id, i) =>
    addMediaBay(lhMedia[id], 7.92, i < 3 ? 3.56 : 1.46, -55.6 - (i % 3) * 4.4, -PI / 2, 3.0, 1.6875, { accent: ACC, caption: 'line' }));

  const readLib = p => act(p, 'Read LibraryHorror case study', () => hooks.project(0));
  readLib(plaque(-3.6, 1.72, -67.66, 0, 3.5, 2.1, 'The story', [LIB.about, '', 'Press E for full Case Study.'], ACC));
  readLib(plaque(3.6, 1.72, -67.66, 0, 3.5, 2.1, 'What is in the game', LIB.features.slice(0, 4).map(f => f.join(': ')), ACC));
  readLib(plaque(3.6, 1.72, -52.34, PI, 3.5, 2.1, 'How it was made', [LIB.bullets[3], '', 'Credits: ' + LIB.credits[0]], ACC));
  readLib(plaque(-3.6, 1.72, -52.34, PI, 3.5, 2.1, 'Performance and status', [LIB.bullets[2], ...LIB.trade.slice(0, 2)], ACC));

  // Pointed arch, springing from (+-w/2, 0)
  const gothicArch = (w, tube, key, y, z) => { emit(new THREE.TorusGeometry(w, tube, 8, 16, PI / 3), key, -w / 2, y, z); emit(new THREE.TorusGeometry(w, tube, 8, 16, PI / 3), key, w / 2, y, z, 0, 0, PI * 2 / 3); };
  const bookcase = (x, z, ry) => {
    addBox(x - 1.0, z - 0.24, x + 1.0, z + 0.24); addContactShadow(x, z, 2.7, 1.2, 0.56);
    inFrame(x, 0, z, ry, () => {
      sBox(1.92, 2.56, 0.06, 'soil', 0, 1.30, -0.17); sBox(2.06, 0.14, 0.46, 'trim', 0, 0.07, 0); sBox(2.10, 0.10, 0.48, 'trim', 0, 2.62, 0);
      for (const s of [-1, 1]) { sBox(0.10, 2.56, 0.42, 'trim', s * 0.96, 1.32, 0); sCyl(0.05, 0.05, 2.5, 12, 'trim', s * 0.96, 1.32, 0.22); emit(new THREE.SphereGeometry(0.085, 14, 10), 'amber', s * 0.96, 2.76, 0.10); }
      gothicArch(1.72, 0.045, 'trim', 2.66, 0.05); gothicArch(1.30, 0.022, 'amber', 2.66, 0.05); emit(new THREE.TorusGeometry(0.24, 0.028, 8, 28), 'trim', 0, 3.28, 0.05); emit(new THREE.CylinderGeometry(0.22, 0.22, 0.02, 28), 'acrylicWarm', 0, 3.28, 0.05, PI / 2);
      for (let r = 0; r < 5; r++) {
        const y0 = 0.16 + r * 0.49; if (r) sBox(1.84, 0.04, 0.36, 'pot', 0, y0 - 0.02, 0);
        for (let u = -0.88; u < 0.82;) {
          const w = 0.045 + rnd() * 0.05, h = 0.28 + rnd() * 0.14; if (rnd() < 0.05) { u += 0.10; continue; }
          emit(new THREE.BoxGeometry(w * 0.94, h, 0.25), BOOKS[rnd() * BOOKS.length | 0], u + w / 2, y0 + h / 2, 0.02); u += w;
        }
      }
    });
  };
  for (const s of [-1, 1]) { bookcase(s * 6.72, -67.42, 0); bookcase(s * 6.72, -52.62, PI); }

  // Candelabra by the bookcases and a lectern with an open case file in the middle
  for (const [x, z] of [[-5.2, -54.0], [5.2, -54.0], [-5.2, -66.0], [5.2, -66.0]]) {
    sCyl(0.05, 0.17, 0.05, 20, 'steel', x, 0.03, z); sCyl(0.018, 0.022, 1.36, 10, 'steel', x, 0.72, z); addContactShadow(x, z, 0.8, 0.8, 0.5); addBox(x - 0.14, z - 0.14, x + 0.14, z + 0.14);
    emit(new THREE.TorusGeometry(0.20, 0.013, 8, 24, PI), 'steel', x, 1.42, z, 0, 0, PI);
    for (const [o, y] of [[-0.20, 1.42], [0, 1.42], [0.20, 1.42]]) { sCyl(0.034, 0.026, 0.02, 14, 'steel', x + o, y, z); sCyl(0.020, 0.020, 0.17, 10, 'paper', x + o, y + 0.09, z); emit(new THREE.SphereGeometry(0.017, 8, 8).scale(0.8, 2.0, 0.8), 'acc', x + o, y + 0.205, z); }
  }
  {
    const lx = 0, lz = -60;
    sCyl(0.10, 0.34, 0.10, 6, 'trim', lx, 0.05, lz); sCyl(0.09, 0.12, 0.92, 6, 'pot', lx, 0.55, lz); emit(new THREE.TorusGeometry(0.12, 0.016, 8, 24), 'amber', lx, 0.98, lz, PI / 2);
    addContactShadow(lx, lz, 1.2, 1.2, 0.56); addBox(lx - 0.30, lz - 0.26, lx + 0.30, lz + 0.26);
    inFrame(lx, 1.10, lz, 0, () => {
      sBox(0.86, 0.04, 0.58, 'soil', 0, 0, 0, 0.42);
      const page = (side, lines) => sign(0.36, 0.48, (g, w, h) => {
        const l = g.createLinearGradient(side < 0 ? w : 0, 0, side < 0 ? 0 : w, 0); l.addColorStop(0, '#d9c9a2'); l.addColorStop(0.18, '#f6ecd2'); l.addColorStop(1, '#efe2c1'); g.fillStyle = l; g.fillRect(0, 0, w, h);
        g.fillStyle = '#3a2a1c'; g.textAlign = 'center'; g.font = `700 ${h * 0.065}px Georgia,serif`; g.fillText(lines[0], w / 2, h * 0.15, w * 0.84);
        g.font = `${h * 0.052}px Georgia,serif`; lines.slice(1).forEach((t, i) => g.fillText(t, w / 2, h * (0.28 + i * 0.085), w * 0.84));
      }, side * 0.185, 0.047, 0.018, 0, { rx: -PI / 2 + 0.42, cw: 270, ch: 360 });
      sBox(0.76, 0.03, 0.50, 'paper', 0, 0.024, 0.010, 0.42);
      page(-1, ['Missing', 'M. Hale', 'Archivist', '', 'Clues are hidden', 'in six case files.']);
      act(page(1, ['Case files', 'Printed books', 'Handwritten letters', 'Typed police reports', '', 'Press E to read', 'the case study.']), 'Read LibraryHorror case study', () => hooks.project(0));
    });
  }
  await step('LibraryHorror gallery');

  /* =========================================================================
     5. SKILLS & ASU COURSEWORK WORKSHOP
     ========================================================================= */
  inRoom('skills');
  addFloor(-6, 6, -80, -68, 4.5);
  addCeiling(-6, 6, -80, -68, 4.5, false);
  structure(() => { sSolid(0.28, 4.5, 12, 'wall', -6.14, 2.25, -74); sSolid(0.28, 4.5, 12, 'wall', 6.14, 2.25, -74); });
  addDoorWallZ(-6, 6, -68, 4.5, 1, 'cyan');
  addDoorWallZ(-6, 6, -80, 4.5, -1, 'acc');
  addBaseboards(-6, 6, -80, -68, false, false);
  addBounce(-3.8, -74, 3.6, 8.8, 0x5fe0ff, 0.14); addBounce(3.8, -74, 3.6, 6.2, 0x9be86a, 0.12);
  addShaft(0, 4.4, -74, 0.7, 2.35, 4.1, 0xfff2cf, 0.16);
  pillLabel('SKILLS & ASU COURSEWORK', 0, 3.7, -79.8, 0, YEL, 4.0, 0.38);
  pillLabel('CONTACT', 0, 2.90, -79.78, 0, ACC, 1.6, 0.30);

  sBox(0.05, 3.42, 10.32, 'acrylic', -5.955, 2.05, -74);
  act(sign(10.2, 3.3, (g, w, h) => {
    card(g, w, h, CY, 24); g.fillStyle = 'rgba(20,130,180,0.16)';
    for (let x = 24; x < w - 12; x += 24) for (let y = 24; y < h - 12; y += 24) { g.beginPath(); g.arc(x, y, 2.4, 0, 7); g.fill(); }
  }, -5.92, 2.05, -74, PI / 2, { cw: 1024, ch: 336 }), 'Read full skills list', () => hooks.skills());
  Object.entries(C.skills).forEach(([cat, items], r) => {
    const accent = [YEL, CY, MAG, ACC][r % 4], y = 3.20 - r * 0.78;
    const hs = items.map(() => 0.27 + rnd() * 0.04), ws = items.map((t, i) => hs[i] * (t.length * 0.25 + 0.95));
    const tot = ws.reduce((a, b) => a + b, 0) + items.length * 0.12, k = Math.min(1, 9.6 / tot);
    sign(4.2, 0.27, (g, w, h) => { g.fillStyle = INK; g.font = `700 ${Math.round(h * 0.66)}px ${SANS}`; g.fillText(cat.toUpperCase(), 2, h * 0.76, w - 4); }, -5.88, y + 0.27, -71.35, PI / 2);
    let u = 0;
    items.forEach((t, i) => {
      const h = hs[i] * k, w = ws[i] * k;
      act(sign(w, h, (g, cw, ch) => { // little aqua gel tags
        const l = g.createLinearGradient(0, 0, 0, ch); l.addColorStop(0, '#ffffff'); l.addColorStop(1, '#dff4fc'); g.fillStyle = l; rr(g, 1, 1, cw - 2, ch - 2, ch * 0.3); g.fill();
        g.lineWidth = 3; g.strokeStyle = accent; rr(g, 2.5, 2.5, cw - 5, ch - 5, ch * 0.28); g.stroke();
        g.fillStyle = accent; g.beginPath(); g.arc(ch * 0.42, ch * 0.5, ch * 0.14, 0, 7); g.fill();
        g.fillStyle = INK; g.font = `600 ${Math.round(ch * 0.48)}px ${SANS}`; g.textBaseline = 'middle'; g.fillText(t, ch * 0.72, ch * 0.53, cw - ch * 1.0);
      }, -5.86, y - 0.1 - rnd() * 0.06, -69.3 - u - w / 2, PI / 2, { rz: (rnd() - 0.5) * 0.02, cw: Math.round(w * 300), ch: Math.round(h * 300) }), 'Read full skills list', () => hooks.skills());
      u += w + 0.12 * k;
    });
  });

  const shelfLen = Math.max(4.6, C.courses.length * 0.46 + 0.4);
  addBox(5.68 - 0.275, -75.7 - shelfLen / 2, 5.68 + 0.275, -75.7 + shelfLen / 2);
  sBox(0.30, 2.25, shelfLen, 'pot', 5.80, 1.125, -75.7); sBox(0.62, 0.10, shelfLen + 0.06, 'trim', 5.66, 0.13, -75.7); sBox(0.62, 0.08, shelfLen + 0.06, 'trim', 5.66, 2.25, -75.7); sBox(0.03, 0.03, shelfLen, 'cyan', 5.36, 2.20, -75.7);
  for (const s of [-1, 1]) sBox(0.60, 2.25, 0.08, 'trim', 5.66, 1.125, -75.7 + s * shelfLen / 2);
  addContactShadow(5.55, -75.7, 1.4, shelfLen + 0.5, 0.58);
  act(spec(() => new THREE.BoxGeometry(0.6, 2.25, shelfLen), at(5.68, 1.125, -75.7)), 'Read ASU coursework (CSE 485, 445, 464, 330...)', () => hooks.courses());
  const spineCols = ['#ffab5c', '#55d3f0', '#c3ec5a', '#a9d3e6', '#a9b2ff', '#6fe0bd', '#ffc56b', '#6cc4f5', '#b5e07c', '#c3b4fa'];
  const startZ = -75.7 + (C.courses.length - 1) * 0.22;
  C.courses.forEach((t, i) => {
    const hh = 1.62 + (i % 3) * 0.14, y = 0.20 + hh / 2, z = startZ - i * 0.44;
    sBox(0.26, hh, 0.405, 'paper', 5.525, y, z);
    act(sign(0.40, hh, (g, cw, ch) => {
      g.fillStyle = spineCols[i % spineCols.length]; rr(g, 0, 0, cw, ch, 14); g.fill();
      const l = g.createLinearGradient(0, 0, cw, 0); l.addColorStop(0, 'rgba(255,255,255,0.1)'); l.addColorStop(0.22, 'rgba(255,255,255,0.75)'); l.addColorStop(0.42, 'rgba(255,255,255,0.08)'); l.addColorStop(1, 'rgba(0,50,80,0.18)');
      g.fillStyle = l; rr(g, 0, 0, cw, ch, 14); g.fill(); g.fillStyle = 'rgba(255,255,255,0.75)'; g.fillRect(8, 16, cw - 16, 4); g.fillRect(8, ch - 20, cw - 16, 4);
      g.save(); g.translate(cw / 2, ch / 2); g.rotate(-PI / 2); g.fillStyle = '#04283f'; g.font = `600 ${Math.round(cw * 0.30)}px ${SANS}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(t, 0, 0, ch * 0.90); g.restore();
    }, 5.385, y, z, -PI / 2, { cw: 96, ch: Math.round(hh * 240) }), 'Read ASU coursework list', () => hooks.courses());
  });
  act(plaque(5.84, 1.72, -70.5, -PI / 2, 2.85, 1.75, 'ASU Coursework Supporting This Work', [C.support, '', 'Press E for full course list (CSE 485, 445, 460, 464, 330...).'], CY), 'Read ASU coursework details', () => hooks.courses());

  sSolid(2.1, 0.85, 0.85, 'desk', -3.7, 0.425, -78.9); sBox(2.16, 0.04, 0.91, 'steel', -3.7, 0.84, -78.9); sBox(2.12, 0.03, 0.87, 'cyan', -3.7, 0.08, -78.9);
  addContactShadow(-3.7, -78.9, 2.8, 1.5, 0.6);
  addMonitor(-4.1, 0.86, -79, 0.15, 'UE5.8 · C++ BUILD');
  addMonitor(-3.3, 0.86, -79, -0.15, 'CSE 445 · DISTRIBUTED');
  addKeyboard(-3.7, 0.86, -78.66, 0);
  addChair(-3.55, -77.85, PI + 0.28);
  addCableBundle(-2.2, -78.7, 1.8, 0.3);
  addServerRack(4.6, -79, -PI * 0.8);
  await step('Skills workshop');

  /* =========================================================================
     6. CONTACT OFFICE
     ========================================================================= */
  inRoom('contact');
  addFloor(-4, 4, -90, -80, 3.8);
  addCeiling(-4, 4, -90, -80, 3.8, false);
  structure(() => {
    sSolid(0.28, 3.8, 10, 'wall', -4.14, 1.9, -85); sSolid(5.5, 3.8, 0.28, 'wall', -1.25, 1.9, -90.14);
    sBox(2.5, 0.45, 0.28, 'wall', 2.75, 0.225, -90.14); sBox(2.5, 0.45, 0.28, 'wall', 2.75, 3.575, -90.14);
    sBox(2.5, 0.10, 0.36, 'trim', 2.75, 0.45, -90.14); sBox(2.5, 0.10, 0.36, 'trim', 2.75, 3.35, -90.14);
    pane(2.44, 2.86, 2.75, 1.9, -90.14, 0, 0, 0xbdeefb, 0.06, 'shellGlass');
  });
  addBox(1.5, -90.28, 4.0, -90);
  addWindowWallX(4, -90, -80, 3.8, -88.8, -81.2, 0.45, 3.35, 1, false);
  addDoorWallZ(-4, 4, -80, 3.8, 1, 'acc');
  addBaseboards(-4, 4, -90, -80, true, false);
  addBounce(2.2, -87.2, 3.8, 4.6, 0x5fe0ff, 0.16);
  addShaft(-0.3, 3.7, -86.6, 0.45, 1.65, 3.4, 0xfff2cf, 0.16);
  pillLabel('CONTACT OFFICE', -1.25, 3.15, -89.84, 0, YEL, 2.7, 0.36);

  sSolid(2.8, 0.8, 1.05, 'desk', -0.4, 0.4, -86.8); sBox(2.86, 0.03, 1.11, 'steel', -0.4, 0.795, -86.8); sBox(2.82, 0.03, 1.07, 'cyan', -0.4, 0.08, -86.8);
  addContactShadow(-0.4, -86.8, 3.6, 1.8, 0.62);
  addMonitor(0.45, 0.81, -86.95, -0.3, 'FOSTER · CONTACT');
  addKeyboard(-0.22, 0.81, -86.56, 0.08);
  addHeadphonesStand(-1.42, 0.81, -86.92, 0.45);
  addChair(-0.35, -85.55, PI - 0.32);
  addDigitalClock(-3.96, 2.75, -85.2, PI / 2);
  addStickyNote(-3.98, 1.72, -86.4, PI / 2, 'SHIP', 'UE5.8 PR', '#fff08a');
  addStickyNote(-3.98, 1.50, -86.18, PI / 2, 'FIX', 'BUG #42', '#8fe9ff');
  addPlanter(3.15, -88.85);
  addTrashBin(-3.52, -89.38, PI * 0.25, 'TRASH');
  addWallVent(3.94, -80.8, -PI / 2);

  const tray = sBox(0.28, 0.032, 0.18, 'steel', -1.0, 0.82, -86.55), cards = sBox(0.22, 0.068, 0.128, 'paper', -1.0, 0.865, -86.55);
  sign(0.216, 0.125, g => { // business card
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, 256, 148); const l = g.createLinearGradient(0, 0, 0, 148); l.addColorStop(0, '#41c8f2'); l.addColorStop(1, '#0a6fa6'); g.fillStyle = l; g.fillRect(0, 0, 16, 148);
    g.fillStyle = ACC; g.fillRect(16, 0, 240, 8); g.fillStyle = INK; g.font = `700 22px ${SANS}`; g.fillText('FOSTER BRIGHT', 28, 44);
    g.fillStyle = BODY; g.font = `600 11px ${SANS}`; g.fillText('SWE · GAME SYSTEMS', 28, 66); g.font = `11px ${SANS}`; g.fillText('fosterbright18@gmail.com', 28, 104); g.fillText('South Pasadena, CA', 28, 122);
    g.fillStyle = INK; for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) if ((x + y * 3) % 2 === 0 || (x === 0 && y === 0) || (x === 4 && y === 0)) g.fillRect(198 + x * 8, 88 + y * 8, 6, 6);
  }, -1.0, 0.9002, -86.55, 0, { rx: -PI / 2, cw: 256, ch: 148 });
  for (const o of [tray, cards]) act(o, 'Copy email (' + C.email + ')', () => { audio.click(); hooks.email(); });

  act(plaque(-2.55, 1.72, -89.84, 0, 2.25, 1.08, 'GitHub', 'FosterBright18 — Press E to open.', CY), 'Open GitHub profile', () => hooks.gh());
  act(plaque(-0.05, 1.72, -89.84, 0, 2.25, 1.08, 'LinkedIn', 'Press E to open profile.', MAG), 'Open LinkedIn profile', () => hooks.li());

  // Printer
  const pr = sSolid(0.8, 0.8, 0.62, 'pot', -3.35, 0.4, -82.5);
  addContactShadow(-3.35, -82.5, 1.4, 1.2, 0.56);
  const prBody = sBox(0.68, 0.30, 0.48, 'dark', -3.35, 0.95, -82.5); sBox(0.56, 0.09, 0.46, 'trim', -3.35, 0.85, -82.48); sBox(0.70, 0.02, 0.50, 'cyan', -3.35, 1.10, -82.5);
  const prLcd = sign(0.24, 0.11, g => {
    screenBg(g, 160, 80); g.fillStyle = '#9defff'; g.font = `700 15px ${SANS}`; g.fillText('READY · LETTER', 12, 32); g.fillStyle = '#d5ff9a'; g.font = `600 14px ${SANS}`; g.fillText('1-PAGE RESUME', 12, 58);
  }, -2.995, 1.02, -82.38, PI / 2, { rz: -0.15, cw: 160, ch: 80 });
  const prSheet = new THREE.Mesh(atlas.stamp(0.28, 0.36, g => {
    g.fillStyle = '#fdfefe'; g.fillRect(0, 0, 128, 164); g.fillStyle = INK; g.fillRect(14, 14, 100, 9); g.fillStyle = '#5a7f92'; g.fillRect(28, 28, 72, 4);
    for (let y = 44; y < 146; y += 9) { g.fillStyle = y % 36 === 8 ? INK : '#8fb0c0'; g.fillRect(14, y, y % 36 === 8 ? 52 : (64 + ((y * 17) % 36)), 3); }
  }, 128, 164), atlas.mat);
  prSheet.rotation.x = -PI / 2; prSheet.position.set(-3.04, 0.97, -82.5); prSheet.visible = false; cur.inner.add(prSheet);
  let sheetAnim = 0;
  for (const o of [pr, prBody, prLcd]) act(o, 'Print 1-page resume', () => { sheetAnim = 1.1; prSheet.visible = true; audio.printerEject(); setTimeout(() => hooks.resume(), 420); });

  // Coffee station
  const cm = sSolid(0.55, 0.8, 0.48, 'pot', -3.35, 0.4, -85.5);
  addContactShadow(-3.35, -85.5, 1.1, 1.0, 0.56);
  const cmBack = sBox(0.26, 0.50, 0.34, 'black', -3.44, 1.05, -85.5), cmHead = sBox(0.40, 0.14, 0.34, 'steel', -3.34, 1.25, -85.5), cmTray = sBox(0.20, 0.03, 0.28, 'steel', -3.22, 0.815, -85.5);
  sign(0.22, 0.32, g => {
    card(g, 160, 220, CY, 14); g.fillStyle = '#063a5e'; rr(g, 12, 16, 136, 42, 8); g.fill(); g.fillStyle = '#9defff'; g.font = `700 16px ${SANS}`; g.fillText('BREW · 93C', 24, 43);
    g.fillStyle = '#fff'; g.strokeStyle = '#3c8fb4'; g.lineWidth = 3; g.beginPath(); g.arc(46, 102, 22, 0, 7); g.fill(); g.stroke(); g.strokeStyle = ACC; g.beginPath(); g.moveTo(46, 102); g.lineTo(60, 90); g.stroke();
    g.fillStyle = '#b84a00'; rr(g, 90, 84, 54, 34, 10); g.fill(); g.fillStyle = '#fff'; g.font = `700 13px ${SANS}`; g.fillText('BREW', 99, 106);
    g.fillStyle = '#0c3a50'; rr(g, 18, 150, 124, 52, 8); g.fill(); g.fillStyle = '#7fb6cc'; for (let x = 24; x < 138; x += 12) g.fillRect(x, 156, 6, 40);
  }, -3.136, 1.24, -85.5, PI / 2, { cw: 160, ch: 220 });
  const carafe = spec(() => new THREE.CylinderGeometry(0.088, 0.095, 0.22, 12), at(-3.21, 0.94, -85.5));
  for (let i = 0; i < 10; i++) { const a = (i + 0.5) / 10 * PI * 2; cur.pane('glass', 0.060, 0.22, xform(-3.21 + Math.sin(a) * 0.092, 0.94, -85.5 + Math.cos(a) * 0.092, 0, a), 0xd8f6ff, 0.10); }
  carafeFill = new THREE.Mesh(gloss(new THREE.CylinderGeometry(0.080, 0.086, 0.16, 18), 'coffee'), glossMat); carafeFill.position.set(-3.21, 0.90, -85.5); cur.inner.add(carafeFill);
  const carafeHandle = sBox(0.024, 0.12, 0.06, 'rubber', -3.11, 0.95, -85.5);
  let steamBoost = 0;
  const puffG = puffGeo(0.18), puffs = Array.from({ length: 5 }, () => { const s = new THREE.Mesh(puffG, puffMat(0.25)); cur.inner.add(s); return s; });
  const startBrew = () => {
    if (coffeeState === 'BREWING') return;
    if (coffeeState === 'FULL' || coffeeState === 'EMPTY_CUP') { hooks.toast('Already holding a cup! [Q] to sip, or [E] on a trash bin to toss.'); return; }
    coffeeState = 'BREWING'; brewAnim = 1.1; steamBoost = 6; audio.brewCoffee(); hooks.toast('Brewing fresh coffee...');
  };
  for (const o of [cm, cmBack, cmHead, cmTray, carafe, carafeHandle]) act(o, 'Brew fresh coffee (take cup)', startBrew);

  /* =========================================================================
     FINALISE: LEDs, batches, atlases, probes
     ========================================================================= */
  const ledGeo = new THREE.BoxGeometry(0.05, 0.036, 0.025), ledPh = new Float32Array(ledPos.length * 4);
  const ledMesh = new THREE.InstancedMesh(ledGeo, new THREE.ShaderMaterial({
    uniforms: { uTime: U.uTime }, // blinking runs in the vertex shader: zero per-frame buffer uploads
    vertexShader: `attribute vec4 aLed; uniform float uTime; varying vec3 vC;
      void main(){ vC = aLed.rgb * (sin(uTime * (2.5 + mod(aLed.w * 7.0, 4.0)) + aLed.w) > -0.25 ? 1.0 : 0.25); gl_Position = projectionMatrix * viewMatrix * instanceMatrix * vec4(position, 1.0); }`,
    fragmentShader: `varying vec3 vC; void main(){ gl_FragColor = vec4(vC, 1.0);
      #include <colorspace_fragment>
    }`
  }), ledPos.length);
  const lm = new THREE.Matrix4(), lc = new THREE.Color();
  ledPos.forEach((p, i) => {
    ledMesh.setMatrixAt(i, lm.makeTranslation(p.x, p.y, p.z)); lc.set(p.kind < 0.48 ? 0x00c8ff : p.kind < 0.78 ? 0xff8a1f : p.kind < 0.90 ? 0x8edb1c : 0x7d8cff); ledPh.set([lc.r, lc.g, lc.b, REDUCED ? 1.2 : p.phase], i * 4);
  });
  ledGeo.setAttribute('aLed', new THREE.InstancedBufferAttribute(ledPh, 4)); ledMesh.computeBoundingSphere(); ledMesh.name = 'leds'; scene.add(ledMesh);

  for (const n in rooms) { rooms[n].flush(mats); disposables.push(atlases[n].flush(rooms[n].inner)); }

  // One static cubemap per room feeds the floor's box-projected reflections. Captured once, never per frame.
  function captureProbes() {
    const auto = renderer.shadowMap.autoUpdate; renderer.shadowMap.autoUpdate = false; renderer.shadowMap.needsUpdate = true;
    env.group.updateMatrixWorld(true); scene.updateMatrixWorld(true);
    const probes = []; let first = true; // the first capture also bakes the sun's shadow map, so every room must be visible
    for (const n in floorOf) {
      const u = floorOf[n].userData.u, rt = new THREE.WebGLCubeRenderTarget(coarse ? 128 : 256, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
      const cam = new THREE.CubeCamera(0.1, 700, rt); cam.position.copy(u.uBoxPos.value);
      for (const k in rooms) rooms[k].inner.visible = first || k === n;
      first = false;
      cam.update(renderer, scene); probes.push([u, rt]); disposables.push(rt);
    }
    for (const [u, rt] of probes) u.uRoom.value = rt.texture; // swapped afterwards so no probe ever samples itself
    for (const k in rooms) rooms[k].inner.visible = true;
    renderer.shadowMap.autoUpdate = auto;
    // Drop the linear-output program variants only the probe pass needed; the screen set is linked right after this
    const seen = new Set(); scene.traverse(o => { for (const m of [].concat(o.material || [])) seen.add(m); }); seen.forEach(m => m.dispose());
  }

  /* =========================================================================
     VISIBILITY: portal culling through the doorways
     ========================================================================= */
  const ORDER = ['entry', 'unomi', 'corridor', 'project', 'library', 'skills', 'contact'];
  const DOOR_Z = [-10, -26, -30, -52, -68, -80];        // doorway i joins ORDER[i] and ORDER[i + 1]
  const portalRect = new Float32Array(4), vp = new THREE.Matrix4(), pv = new THREE.Vector4();
  let currentRoom = 'entry';
  const qw = new Float32Array(12);
  // Shrinks portalRect (NDC) to the doorway's screen bounds, clipped at the eye plane; false once nothing shows through
  function throughDoor(z, camZ) {
    if (Math.abs(camZ - z) < 0.7) return true;
    for (let i = 0; i < 4; i++) {
      pv.set(i === 1 || i === 2 ? 1.5 : -1.5, i > 1 ? 2.8 : 0, z, 1).applyMatrix4(vp);
      qw[i * 3] = pv.x; qw[i * 3 + 1] = pv.y; qw[i * 3 + 2] = pv.w;
    }
    let x0 = 9e9, y0 = 9e9, x1 = -9e9, y1 = -9e9;
    const W = 0.05, add = (x, y, w) => { x /= w; y /= w; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); };
    for (let i = 0; i < 4; i++) {
      const a = i * 3, b = (i + 1) % 4 * 3, wa = qw[a + 2], wb = qw[b + 2];
      if (wa >= W) add(qw[a], qw[a + 1], wa);
      if ((wa < W) !== (wb < W)) { const k = (W - wa) / (wb - wa); add(qw[a] + (qw[b] - qw[a]) * k, qw[a + 1] + (qw[b + 1] - qw[a + 1]) * k, W); }
    }
    portalRect[0] = Math.max(portalRect[0], x0); portalRect[1] = Math.max(portalRect[1], y0); portalRect[2] = Math.min(portalRect[2], x1); portalRect[3] = Math.min(portalRect[3], y1);
    return portalRect[2] > portalRect[0] && portalRect[3] > portalRect[1];
  }
  const fwd = new THREE.Vector3();
  function cull(cam, px, pz) {
    let r = pz > -10 ? 0 : pz > -26 ? 1 : pz > -30 ? 2 : pz > -52 ? 3 : pz > -68 ? 4 : pz > -80 ? 5 : 6;
    currentRoom = ORDER[r];
    if (px > 10.6 || cam.position.y < 0.4) { for (let i = 0; i < ORDER.length; i++) rooms[ORDER[i]].inner.visible = true; return; } // outdoors: frustum culling only
    cam.updateMatrixWorld(); vp.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse); cam.getWorldDirection(fwd);
    for (let i = 0; i < ORDER.length; i++) rooms[ORDER[i]].inner.visible = i === r;
    for (const dir of [1, -1]) {
      portalRect[0] = portalRect[1] = -1; portalRect[2] = portalRect[3] = 1;
      for (let i = r; dir > 0 ? i < ORDER.length - 1 : i > 0; i += dir) {
        const z = DOOR_Z[dir > 0 ? i : i - 1];
        if (!throughDoor(z, cam.position.z)) break;
        rooms[ORDER[i + dir]].inner.visible = true;
      }
    }
  }

  /* =========================================================================
     PER-FRAME
     ========================================================================= */
  let clockAcc = 0, vidAcc = 1, paused = false;
  // Decode + upload only the wall videos someone can actually see; release their GPU copies on leaving the room
  function updateVideos(cam) {
    for (const b of bays) {
      const near = !paused && rooms[b.room].inner.visible && cam;
      if (near && !b.asked && Math.hypot(b.c.x - cam.position.x, b.c.z - cam.position.z) < 24) loadBay(b);
      if (!b.vid) continue;
      let on = false;
      if (near) {
        const dx = b.c.x - cam.position.x, dz = b.c.z - cam.position.z, d = Math.hypot(dx, dz);
        on = d < 15 && (d < 2.5 || (dx * fwd.x + dz * fwd.z) / d > 0.25);
      }
      if (on === b.on) continue;
      b.on = on;
      if (on) { const p = b.vid.play(); if (p) p.catch(() => { b.on = false; }); if (b.tex) b.tex.needsUpdate = b.vid.readyState >= 2; }
      else { b.vid.pause(); if (!near && b.tex) b.tex.dispose(); }
    }
  }

  anim.push((t, dt, cam) => {
    U.uTime.value = REDUCED ? 12 : t;
    moodT += (mood - moodT) * Math.min(1, dt * 3); U.uMood.value = moodT;
    sun.color.lerpColors(sunDay, sunAqua, moodT); hemi.intensity = 0.85 + moodT * 0.15;

    let hot = 0;
    for (let i = 0; i < pressables.length; i++) {
      const p = pressables[i];
      if (p.dip > 0.001 || p.flash > 0.001) {
        p.dip = Math.max(0, p.dip - dt * 6.5); p.flash = Math.max(0, p.flash - dt * 4.0);
        p.cap.position.y = p.restY - p.dip * 0.022; hot = Math.max(hot, p.flash); p.cap.material = p.flash > 0.001 ? hotGloss : glossMat;
      }
    }
    hotGloss.userData.u.uGlow.value = hot * 0.8;

    if (!REDUCED) for (let i = 0; i < rats.length; i++) {
      const r = rats[i];
      if (r.state === 'HIDDEN') {
        r.timer -= dt;
        if (r.timer <= 0) { r.state = 'PEEK'; r.t = 0; r.g.visible = true; r.g.position.set(r.sx, 0.01, r.sz); r.g.lookAt(r.ex, 0.01, r.ez); }
      } else if (r.state === 'PEEK') {
        r.t += dt; r.g.position.x = r.sx + Math.sin(r.t * 14) * 0.012;
        if (r.t > 1.4) { r.state = 'SCURRY'; r.t = 0; r.dur = 2.6 + rnd() * 1.4; }
      } else {
        r.t += dt;
        const u = Math.min(1, r.t / r.dur), hop = Math.abs(Math.sin(u * 38)) * 0.018;
        r.g.position.set(r.sx + (r.ex - r.sx) * u + Math.sin(u * 26) * 0.08, hop, r.sz + (r.ez - r.sz) * u); r.g.lookAt(r.ex, hop, r.ez);
        if (u >= 1) { r.state = 'HIDDEN'; r.g.visible = false; r.timer = 18 + rnd() * 24; }
      }
    }
    for (let i = 0; i < trashBins.length; i++) {
      const b = trashBins[i];
      if (Math.abs(b.angle) > 0.002 || Math.abs(b.vel) > 0.002) { b.vel += (-b.angle * 36 - b.vel * 5.2) * dt; b.angle += b.vel * dt; b.lidPivot.rotation.x = b.angle; }
    }
    for (let i = 0; i < chairs.length; i++) {
      const ch = chairs[i];
      if (Math.abs(ch.vel) > 0.02) { ch.seatWrap.rotation.y += ch.vel * dt; ch.vel *= Math.max(0, 1 - dt * 1.9); }
    }
    if (sheetAnim > 0) {
      sheetAnim = Math.max(0, sheetAnim - dt); prSheet.position.x = -3.04 + (1 - sheetAnim / 1.1) * 0.22;
      if (sheetAnim === 0) setTimeout(() => { prSheet.visible = false; }, 1200);
    }
    clockAcc += dt;
    if (clockAcc > 1) { clockAcc = 0; for (let i = 0; i < clocks.length; i++) if (rooms[clocks[i].room].inner.visible) clocks[i].draw(); }

    if (coffeeState === 'BREWING') {
      brewAnim -= dt; carafeFill.scale.y = 0.25 + (1 - Math.max(0, brewAnim) / 1.1) * 0.75;
      if (brewAnim <= 0) {
        coffeeState = 'FULL'; coffeeSips = 3;
        if (cupView) cupView.visible = true; if (cupSteam) cupSteam.visible = true; if (cupLid) cupLid.rotation.z = 0;
        hooks.toast('Got hot coffee! Press [Q] to sip, or [E] on any trash bin to toss.');
      }
    } else if ((coffeeState === 'FULL' || coffeeState === 'EMPTY_CUP') && cupView) {
      const sway = REDUCED ? 0 : Math.sin(t * 2.2) * 0.006;
      if (sipAnim > 0) {
        sipAnim = Math.max(0, sipAnim - dt); const s = Math.sin((1 - sipAnim / 0.65) * PI);
        cupView.position.set(0.24 - s * 0.14, -0.22 + s * 0.14, -0.44 + s * 0.16); cupView.rotation.set(0.08 + s * 0.55, -0.35, 0.04);
      } else { cupView.position.set(0.24, -0.22 + sway, -0.44); cupView.rotation.set(0.08, -0.35, 0.04); }
      if (cupSteam && cupSteam.visible) cupSteam.material.opacity = 0.30 + Math.sin(t * 3.0) * 0.08;
    } else if (coffeeState === 'THROWING' && thrownCup && throwBin) {
      throwT += dt; const u = Math.min(1, throwT / throwDur);
      throwPos.lerpVectors(throwP0, throwP1, u); throwPos.y += 4.0 * 0.45 * u * (1 - u);
      thrownCup.position.copy(throwPos); thrownCup.rotation.set(u * 6.5, u * 3.2, u * 2.4);
      if (u >= 0.72 && throwBin.angle > -0.25) throwBin.vel = -8.5;
      if (u >= 1) { thrownCup.visible = false; coffeeState = 'EMPTY'; cupsTossed++; hooks.toast(`Nice shot! Cups tossed: ${cupsTossed}`); }
    }

    steamBoost = Math.max(0, steamBoost - dt);
    if (rooms.contact.inner.visible) for (let i = 0; i < puffs.length; i++) {
      const s = puffs[i], k = ((REDUCED ? 0.3 : t * 0.55) + i / 5) % 1;
      s.position.set(-3.26 + Math.sin(k * 8 + i) * 0.045, 1.34 + k * 0.72, -85.5); s.scale.setScalar(0.75 + k * 1.6); s.rotation.y = cam.rotation.y;
      s.material.opacity = (1 - k) * (steamBoost > 0 ? 0.8 : 0.35);
    }
    if (summitBeacon && !REDUCED && rooms.project.inner.visible) { summitBeacon.rotation.y = t * 1.4; summitBeacon.position.y = 6.12 + Math.sin(t * 2.2) * 0.12; }
    env.update(t, dt);
    vidAcc += dt; if (vidAcc > 0.2) { vidAcc = 0; updateVideos(cam); }
  });

  function quality(l) {
    env.quality(l);
    mats.glass.uniforms.uDisperse.value = l === 'high' ? 1 : 0;
    for (const n in rooms) if (rooms[n].shafts) rooms[n].shafts.visible = l === 'high';
  }

  // Frees everything this module put on the GPU; safe to call once on teardown
  function dispose() {
    for (const b of bays) if (b.vid) { b.vid.pause(); b.vid.removeAttribute('src'); b.vid.load(); }
    const geos = new Set(), ms = new Set(), ts = new Set();
    scene.traverse(o => {
      if (o.geometry) geos.add(o.geometry);
      for (const m of [].concat(o.material || [])) {
        ms.add(m); for (const k in m) if (m[k] && m[k].isTexture) ts.add(m[k]);
      }
      if (o.isInstancedMesh) o.dispose();
    });
    if (sun.shadow.map) sun.shadow.dispose();
    for (const s of [geos, ms, ts]) s.forEach(x => x.dispose());
    disposables.forEach(d => d && d.dispose()); hitMat.dispose(); hotGloss.dispose();
    scene.environment = null; scene.clear(); list.length = anim.length = 0; clearCollision();
  }

  await step('Contact office');
  return {
    list, quality, dispose, captureProbes, attachViewmodel, sipCoffee, getCupHud,
    getRoom: () => currentRoom,
    visibleRooms: () => ORDER.filter(n => rooms[n].inner.visible),
    setPaused(v) { if (paused !== v) { paused = v; updateVideos(null); } },
    update(t, dt, cam, px, pz) { cull(cam, px, pz); for (let i = 0; i < anim.length; i++) anim[i](t, dt, cam); },
    areas: [
      { n: 'Entry hall', x: 0, z: -2.6, yaw: 0 },
      { n: 'UNOMi Emotion Engine showcase', x: -1.2, z: -12.8, yaw: 0.45 },
      { n: 'Project hall (LibraryHorror, Surf & Frogify)', x: 0, z: -33.2, yaw: 0 },
      { n: 'Sky overlook & Parkour start', x: 12.8, z: -33.8, yaw: 0 },
      { n: 'LibraryHorror gallery', x: 0, z: -54.2, yaw: 0 },
      { n: 'Skills & ASU coursework', x: 0, z: -74, yaw: Math.PI / 2 },
      { n: 'Contact office', x: 0, z: -83.2, yaw: 0 }
    ],
    tour: [
      [0, -4, 0, -10, 2.5],
      [-1.8, -14.5, -6.9, -15.5, 4.2],
      [-0.4, -18.2, 2.6, -18.0, 4.2],
      [0, -28, -2.0, -28, 1.5],
      [0, -35.5, 0, -41.0, 3.8],
      [-5.4, -35.6, -10.4, -35.6, 3.8],
      [-4.2, -37.2, -7.2, -40.8, 2.6],
      [4.2, -38.5, 7.4, -42.6, 2.8],
      [0, -49.5, 0, -58, 0.4],
      [0.6, -56.6, -7.9, -60, 4.2],
      [-1.6, -61.5, 7.9, -60.6, 3.2],
      [0, -66, 0, -74, 0.2],
      [0, -74, 5.5, -74, 3.8],
      [0, -84.2, -0.4, -89.8, 4.0]
    ]
  };
}
