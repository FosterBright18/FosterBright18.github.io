import * as THREE from 'three';
import { C } from './content.js';
import { build } from './world.js';
import { Player } from './player.js';
import { UI, H } from './ui.js';
import { Presence } from './multiplayer.js';
import * as audio from './audio.js';

const $ = s => document.querySelector(s), ui = new UI(), touch = matchMedia('(pointer:coarse)').matches;
const params = new URLSearchParams(location.search);

// Resolution ceiling and effects per tier. Tiers only change uniforms, instance counts and DPR, never lights or
// shader defines, so switching tier mid-walk cannot trigger a recompile hitch.
const TIERS = { high: { dpr: 2 }, medium: { dpr: 1.5 }, low: { dpr: 1 } };
const DRS_MIN = 0.7;

let renderer;
try {
  // MSAA on the default framebuffer replaces the old post-processing chain: everything draws in one pass
  renderer = new THREE.WebGLRenderer({ antialias: true, stencil: false, alpha: false, powerPreference: 'high-performance' });
} catch {
  ui.e.load.hidden = true; ui.page(true);
}
if (renderer) boot().catch(err => { console.error('[boot]', err); ui.e.load.hidden = true; ui.page(true); });

function detectIntegratedGPU(gl) {
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (!ext) return true;
    const gpu = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '').toLowerCase();
    return /intel|swiftshader|llvmpipe|software|mali|adreno|powervr|radeon\(tm\)\s*graphics|vega\s*[0-9]|hd\s*graphics|uhd\s*graphics|iris/.test(gpu);
  } catch { return true; }
}

function createPerfHud() {
  const el = document.createElement('div');
  el.id = 'perf'; el.hidden = !params.has('perf');
  document.body.append(el);
  return el;
}

async function boot() {
  const life = new AbortController(), { signal } = life; // every window/document listener hangs off this
  const isIntegrated = detectIntegratedGPU(renderer.getContext());
  const defaultTier = (touch || isIntegrated) ? 'medium' : 'high';

  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false; // baked once while the room probes are captured
  renderer.setPixelRatio(Math.min(devicePixelRatio, TIERS[defaultTier].dpr));
  renderer.setSize(innerWidth, innerHeight);
  $('#stage').append(renderer.domElement);

  const el = renderer.domElement;
  el.addEventListener('webglcontextlost', e => { e.preventDefault(); ui.toast('Graphics were reset. Reloading the scene.'); }, { signal });
  el.addEventListener('webglcontextrestored', () => location.reload(), { signal });

  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.08, 900);
  scene.add(cam);
  const player = new Player(cam, el, signal);
  const hooks = {
    play: i => { audio.stopSong(); ui.play(C.projects[i]); }, // the embedded game brings its own sound
    media: item => ui.media(item),
    verify: () => ui.panel(H.verify()),
    how: () => ui.panel(H.how()),
    project: i => ui.panel(H.project(C.projects[i])),
    facts: () => ui.panel(H.facts()),
    job: () => ui.panel(H.job()),
    skills: () => ui.panel(H.skills()),
    courses: () => ui.panel(H.courses()),
    email: async () => { try { await navigator.clipboard.writeText(C.email); ui.toast('Copied: ' + C.email); } catch { ui.toast(C.email); } },
    gh: () => window.open(C.gh, '_blank', 'noopener'),
    li: () => C.linkedin.startsWith('http') ? window.open(C.linkedin, '_blank', 'noopener') : ui.toast('LinkedIn URL not set yet. Edit src/content.js.'),
    resume: () => ui.resumeView(),
    toast: m => ui.toast(m)
  };

  let n = 0; const total = 8;
  const world = await build(scene, hooks, async name => {
    ui.progress(++n / total, name);
    await new Promise(r => requestAnimationFrame(r));
  }, renderer);

  const presence = new Presence(scene, C.multiplayerWs, count => ui.setOnline(count));
  world.attachViewmodel(cam);
  const perfHud = createPerfHud();

  let level = defaultTier, pick = 'auto', scale = 1, curDpr = 1, dirty = true;
  const updateResolution = () => {
    curDpr = Math.max(0.6, Math.min(devicePixelRatio, TIERS[level].dpr) * scale);
    renderer.setPixelRatio(curDpr);
    renderer.setSize(innerWidth, innerHeight);
    dirty = true;
  };
  const applyQ = l => { level = l; updateResolution(); world.quality(l); };

  /* Dynamic resolution. Drops fast when frames run long, probes back up slowly with back-off, and recognises a
     display that is simply capped (30 Hz low-power mode, 50 Hz panels) where dropping pixels gains nothing. */
  const drs = { ema: 16, t: 0, good: 0, wait: 5, sinceUp: 99, before: 0, futile: 0, capped: false };
  const resetDrs = () => Object.assign(drs, { ema: 16, t: 0, good: 0, wait: 5, sinceUp: 99, before: 0, futile: 0, capped: false });
  const govern = (ms, dt) => {
    drs.ema += (Math.min(ms, 100) - drs.ema) * 0.08;
    if (pick !== 'auto' || drs.capped || (drs.t += dt) < 1.2) return;
    drs.t = 0; drs.sinceUp += 1.2;
    if (drs.before) { drs.futile = drs.ema > drs.before * 0.96 ? drs.futile + 1 : 0; drs.before = 0; }
    if (drs.futile >= 3) { drs.capped = true; scale = 1; applyQ(defaultTier); return; }
    if (drs.ema > 18.2) {
      if (drs.sinceUp < 5) drs.wait = Math.min(60, drs.wait * 2); // the last step up did not hold: wait longer next time
      drs.good = 0; drs.sinceUp = 99; drs.before = drs.ema;
      if (scale > DRS_MIN + 0.01) { scale = Math.max(DRS_MIN, scale - (drs.ema > 25 ? 0.15 : 0.08)); updateResolution(); }
      else if (level !== 'low') { scale = 0.85; applyQ(level === 'high' ? 'medium' : 'low'); }
      else drs.before = 0;
    } else if (drs.ema < 17.3 && scale < 1 && (drs.good += 1.2) > drs.wait) { drs.good = drs.sinceUp = 0; scale = Math.min(1, scale + 0.08); updateResolution(); }
  };

  $('#quality').onchange = e => { pick = e.target.value; scale = 1; resetDrs(); applyQ(pick === 'auto' ? defaultTier : pick); };
  applyQ(level);

  // Bake shadows and floor reflection probes, then link every on-screen program up front so walking never stalls
  world.captureProbes();
  try { await renderer.compileAsync(scene, cam); } catch {}

  const reqLock = () => { try { const p = el.requestPointerLock(); if (p && typeof p.catch === 'function') p.catch(() => {}); } catch {} };
  const begin = () => { ui.closeAll(); if (touch) { player.active = true; $('#tbtn').hidden = false; } else reqLock(); };
  const tour = () => { ui.closeAll(); player.active = false; player.startTour(world.tour); ui.toast('Recruiter path. Press any key to take over.'); };
  player.onTourEnd = () => { if (touch) player.active = true; else ui.toast('Click the scene to look around.'); };
  player.onRespawn = () => ui.toast('Respawned on Overlook — press Space to jump');
  ui.onClose = () => { if (touch) player.active = true; };
  $('#enter').onclick = begin; $('#tourbtn').onclick = tour; $('#resumebtn').onclick = begin; $('#tour2').onclick = tour;
  for (const b of document.querySelectorAll('[data-page]')) b.onclick = () => ui.page(true);
  $('#skip').onclick = e => { e.preventDefault(); ui.page(true); };
  $('#txt').onclick = () => ui.downloadText();
  $('#menuresume').onclick = () => ui.resumeView();
  $('#areas').innerHTML = world.areas.map((a, i) => `<button data-i="${i}">${a.n}</button>`).join('');
  $('#areas').onclick = e => { const b = e.target.closest('button'); if (!b) return; const a = world.areas[b.dataset.i]; player.teleport(a.x, a.z, a.yaw, a.y || 0); begin(); };

  const S = player.s;
  $('#sens').oninput = e => S.sens = +e.target.value;
  $('#fov').oninput = e => S.fov = +e.target.value;
  $('#inv').onchange = e => S.invert = e.target.checked;
  $('#bob').checked = S.bob; $('#bob').onchange = e => S.bob = e.target.checked;
  $('#aud').onchange = e => { audio.ambience(e.target.checked); };

  el.addEventListener('click', () => { if (!ui.open && !touch && !player.active && !player.tour) reqLock(); }, { signal });
  document.addEventListener('pointerlockchange', () => { player.active = document.pointerLockElement === el; if (!player.active && !ui.open && !player.tour) ui.menu(true); }, { signal });
  addEventListener('resize', () => { updateResolution(); cam.aspect = innerWidth / innerHeight; cam.updateProjectionMatrix(); }, { signal });

  const ray = new THREE.Raycaster(), rayOrigin = new THREE.Vector2(), hits = []; ray.far = 4.0;
  let target = null, warmed = false, summitReached = false, last = performance.now(), startSkip = 0, perfTimer = 0, cpuMs = 0, raf = 0;

  const use = () => { if (target && (player.active || touch) && !ui.open) target.userData.act.fn(); };
  addEventListener('keydown', e => {
    if (e.code === 'KeyE') use();
    if (e.code === 'KeyQ' && (player.active || touch) && !ui.open) world.sipCoffee();
    if (e.code === 'KeyM' && !ui.open) ui.menu(true);
    if (e.code === 'F3') { e.preventDefault(); perfHud.hidden = !perfHud.hidden; }
  }, { signal });
  $('#tbtn').onclick = use;

  const cross = $('#cross');
  function frame(now) {
    raf = requestAnimationFrame(frame);
    const rawMs = now - last;
    const onStart = !ui.e.start.hidden, covered = ui.open && !onStart;
    // A dialog, video, or embedded project covers the scene: keep the last image and give it the whole GPU
    world.setPaused(document.hidden || covered);
    if (document.hidden) { last = now; return; }
    if (covered && !dirty) { last = now; presence.update(now * 0.001, Math.min(0.05, rawMs * 0.001), player); ui.prompt(null); return; }
    if (onStart && (startSkip ^= 1) && !dirty) return; // title screen idles at half rate
    last = now; dirty = false;

    const dt = Math.min(0.05, rawMs * 0.001), t0 = performance.now();
    if (!ui.open) govern(rawMs, dt);

    player.update(dt);
    world.update(now * 0.001, dt, cam, player.p.x, player.p.z);
    presence.update(now * 0.001, dt, player);

    if (!summitReached && player.p.y > 4.9 && player.p.x > 12.2 && player.p.z < -50.8) {
      summitReached = true;
      ui.toast('Skyway Parkour Summit reached!');
    }
    if (!warmed && player.p.z < -28) { warmed = true; fetch(C.projects[0].demo, { mode: 'no-cors' }).catch(() => {}); }

    target = null;
    if ((player.active || player.tour) && !ui.open) {
      ray.setFromCamera(rayOrigin, cam);
      hits.length = 0; ray.intersectObjects(world.list, false, hits);
      target = hits.length ? hits[0].object : null;
    }
    const cupHud = (player.active || touch) && !ui.open ? world.getCupHud() : null;
    ui.prompt(target && !player.tour ? target.userData.act.label : cupHud);
    const showCross = player.active && !ui.open; if (cross.hidden === showCross) cross.hidden = !showCross;

    renderer.render(scene, cam);
    cpuMs += (performance.now() - t0 - cpuMs) * 0.1;

    if (!perfHud.hidden && (perfTimer += dt) > 0.25) {
      perfTimer = 0;
      const { render, memory, programs } = renderer.info, mem = performance.memory;
      perfHud.textContent =
        `${(1000 / Math.max(1, drs.ema)).toFixed(0)} FPS | ${drs.ema.toFixed(1)} ms | cpu ${cpuMs.toFixed(1)} ms\n` +
        `tier: ${level} | dpr: ${curDpr.toFixed(2)}${drs.capped ? ' | display-capped' : ''}\n` +
        `calls: ${render.calls} | tris: ${(render.triangles / 1000).toFixed(1)}k\n` +
        `tex: ${memory.textures} | geo: ${memory.geometries} | programs: ${programs.length}\n` +
        `room: ${world.getRoom()} | drawn: ${world.visibleRooms().join(', ')}` + (mem ? `\nheap: ${(mem.usedJSHeapSize / 1048576).toFixed(0)} MB` : '');
    }
  }

  function teardown() {
    cancelAnimationFrame(raf); life.abort();
    presence.dispose(); world.dispose(); renderer.dispose();
  }
  addEventListener('pagehide', e => { if (!e.persisted) teardown(); }, { signal });
  if (params.has('debug')) window.__app = { THREE, renderer, scene, cam, player, world, presence, ui, audio, drs, govern, state: () => ({ level, scale, dpr: curDpr }), applyQ, teardown };

  ui.ready();
  document.body.classList.add('ready');
  raf = requestAnimationFrame(frame);
}
