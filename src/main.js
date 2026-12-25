import * as THREE from 'three';
import { C } from './content.js';
import { build } from './world.js';
import { Player } from './player.js';
import { UI, H } from './ui.js';
import { Presence } from './multiplayer.js';
import * as audio from './audio.js';

const $ = s => document.querySelector(s), ui = new UI(), touch = matchMedia('(pointer:coarse)').matches;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
const rayOrigin = { x: 0, y: 0 };

let renderer;
try {
  renderer = new THREE.WebGLRenderer({ antialias: false, stencil: false, powerPreference: 'high-performance' });
} catch {
  ui.e.load.hidden = true; ui.page(true);
}
if (renderer) boot();

function detectIntegratedGPU(gl) {
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (!ext) return true;
    const gpu = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '').toLowerCase();
    // Conservative check: integrated Intel/AMD APU/mobile/software GPUs default to fast 'medium' tier
    return /intel|swiftshader|llvmpipe|software|mali|adreno|powervr|radeon\(tm\)\s*graphics|vega\s*[0-9]|hd\s*graphics|uhd\s*graphics|iris/.test(gpu);
  } catch {
    return true;
  }
}

function createPerfHud() {
  const el = document.createElement('div');
  el.style.cssText = 'position:fixed;left:12px;top:12px;z-index:55;font:11px/1.4 ui-monospace,Menlo,monospace;color:#00f0ff;background:rgba(10,15,26,.82);border:1px solid rgba(0,240,255,.35);padding:6px 10px;pointer-events:none;white-space:pre';
  el.hidden = !new URLSearchParams(location.search).has('perf');
  document.body.append(el);
  return el;
}

async function boot() {
  const isIntegrated = detectIntegratedGPU(renderer.getContext());
  const defaultTier = (touch || isIntegrated) ? 'medium' : 'high';
  const maxDprFor = l => l === 'low' ? 1.0 : l === 'medium' ? 1.25 : 1.5;

  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.30;
  renderer.shadowMap.enabled = defaultTier === 'high';
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false; // Static shadow bake — zero per-frame shadow pass cost!
  renderer.setPixelRatio(Math.min(devicePixelRatio, maxDprFor(defaultTier)));
  renderer.setSize(innerWidth, innerHeight);
  $('#stage').append(renderer.domElement);

  const el = renderer.domElement;
  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.08, 280);
  scene.add(cam);
  const player = new Player(cam, el);
  const hooks = {
    play: i => ui.play(C.projects[i]),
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
  if (typeof world.attachViewmodel === 'function') world.attachViewmodel(cam);
  const perfHud = createPerfHud();

  // Quarter-res HalfFloat EffectComposer only on discrete 'high' tier (bypassed on integrated/medium/low!)
  let composer = null, bloomPass = null, bloomOn = false;
  let level = defaultTier, pick = 'auto', drsScale = 1.0, curDpr = 1.0;

  async function initComposer() {
    if (composer) return;
    try {
      const [ec, rp, ub, op] = await Promise.all(
        ['EffectComposer', 'RenderPass', 'UnrealBloomPass', 'OutputPass']
          .map(name => import(`three/addons/postprocessing/${name}.js`))
      );
      const rt = new THREE.WebGLRenderTarget(
        Math.max(1, Math.floor(innerWidth * curDpr)),
        Math.max(1, Math.floor(innerHeight * curDpr)),
        { type: THREE.HalfFloatType, samples: 0 }
      );
      composer = new ec.EffectComposer(renderer, rt);
      composer.addPass(new rp.RenderPass(scene, cam));
      bloomPass = new ub.UnrealBloomPass(
        new THREE.Vector2(Math.max(1, innerWidth >> 2), Math.max(1, innerHeight >> 2)),
        0.26, 0.42, 1.12
      );
      composer.addPass(bloomPass);
      composer.addPass(new op.OutputPass());
      composer.setPixelRatio(curDpr);
      composer.setSize(innerWidth, innerHeight);
    } catch {}
  }

  const updateResolution = () => {
    curDpr = Math.max(0.7, Math.min(devicePixelRatio, maxDprFor(level)) * drsScale);
    renderer.setPixelRatio(curDpr);
    renderer.setSize(innerWidth, innerHeight);
    if (composer) {
      composer.setPixelRatio(curDpr);
      composer.setSize(innerWidth, innerHeight);
      if (bloomPass) bloomPass.setSize(Math.max(1, innerWidth >> 2), Math.max(1, innerHeight >> 2));
    }
  };

  const applyQ = async l => {
    level = l;
    drsScale = 1.0;
    const useBloom = l === 'high' && !isIntegrated;
    if (useBloom && !composer) await initComposer();
    bloomOn = useBloom && !!composer;
    renderer.shadowMap.enabled = l === 'high';
    if (l === 'high') renderer.shadowMap.needsUpdate = true;
    renderer.toneMappingExposure = l === 'low' ? 1.38 : l === 'medium' ? 1.32 : 1.28;
    updateResolution();
    if (typeof world.quality === 'function') world.quality(l);
  };
  $('#quality').onchange = e => {
    pick = e.target.value;
    emaMs = 16.0; drsTimer = 0;
    applyQ(pick === 'auto' ? defaultTier : pick);
  };
  await applyQ(level);

  const reqLock = () => { try { const p = el.requestPointerLock(); if (p && typeof p.catch === 'function') p.catch(() => {}); } catch {} };
  const begin = () => { ui.closeAll(); if (touch) { player.active = true; $('#tbtn').hidden = false; } else reqLock(); };
  const tour = () => { ui.closeAll(); player.active = false; player.startTour(world.tour); ui.toast('Recruiter path. Press any key to take over.'); };
  player.onTourEnd = () => { if (touch) player.active = true; else ui.toast('Click the scene to look around.'); };
  player.onRespawn = () => ui.toast('Respawned on Overlook — press Space to jump');
  ui.onClose = () => { if (touch) player.active = true; };
  $('#enter').onclick = begin; $('#tourbtn').onclick = tour; $('#resumebtn').onclick = begin; $('#tour2').onclick = tour;
  for (const b of document.querySelectorAll('[data-page]')) b.onclick = () => ui.page(true);
  $('#skip').onclick = e => { e.preventDefault(); ui.page(true); };
  $('#txt').onclick = () => { const l = document.createElement('a'); l.href = URL.createObjectURL(new Blob([H.text()], { type: 'text/plain' })); l.download = 'foster-bright-resume.txt'; l.click(); };
  $('#menuresume').onclick = () => ui.resumeView();
  $('#areas').innerHTML = world.areas.map((a, i) => `<button data-i="${i}">${a.n}</button>`).join('');
  $('#areas').onclick = e => { const b = e.target.closest('button'); if (!b) return; const a = world.areas[b.dataset.i]; player.teleport(a.x, a.z, a.yaw, a.y || 0); begin(); };

  const S = player.s;
  $('#sens').oninput = e => S.sens = +e.target.value;
  $('#fov').oninput = e => S.fov = +e.target.value;
  $('#inv').onchange = e => S.invert = e.target.checked;
  $('#bob').checked = S.bob; $('#bob').onchange = e => S.bob = e.target.checked;
  $('#aud').onchange = e => { audio.ambience(e.target.checked); };

  el.addEventListener('click', () => { if (!ui.open && !touch && !player.active && !player.tour) reqLock(); });
  document.addEventListener('pointerlockchange', () => { player.active = document.pointerLockElement === el; if (!player.active && !ui.open && !player.tour) ui.menu(true); });
  addEventListener('resize', () => {
    updateResolution();
    cam.aspect = innerWidth / innerHeight;
    cam.updateProjectionMatrix();
  });

  const ray = new THREE.Raycaster(); ray.far = 4.0;
  let target = null, warmed = false, summitReached = false, last = performance.now();
  let emaMs = 16.0, drsTimer = 0, perfTimer = 0;

  const use = () => { if (target && (player.active || touch) && !ui.open) target.userData.act.fn(); };
  addEventListener('keydown', e => {
    if (e.code === 'KeyE') use();
    if (e.code === 'KeyQ' && (player.active || touch) && !ui.open && typeof world.sipCoffee === 'function') world.sipCoffee();
    if (e.code === 'KeyM' && !ui.open) ui.menu(true);
    if (e.code === 'F3') { e.preventDefault(); perfHud.hidden = !perfHud.hidden; }
  });
  $('#tbtn').onclick = use;

  ui.ready();
  document.body.classList.add('ready');

  (function frame(now) {
    if (document.hidden) { last = now; requestAnimationFrame(frame); return; }
    const rawMs = now - last;
    const dt = Math.min(0.05, rawMs * 0.001);
    last = now;

    // Rolling EMA frame time for Dynamic Resolution Scaling (DRS) & tier fallback
    emaMs += (rawMs - emaMs) * 0.08;
    if (pick === 'auto' && !ui.open) {
      drsTimer += dt;
      if (drsTimer > 1.2) {
        drsTimer = 0;
        if (emaMs > 20.5) {
          if (drsScale > 0.74) {
            drsScale = Math.max(0.72, drsScale - 0.12);
            updateResolution();
          } else if (level !== 'low') {
            applyQ(level === 'high' ? 'medium' : 'low');
          }
        } else if (emaMs < 13.0 && drsScale < 1.0) {
          drsScale = Math.min(1.0, drsScale + 0.08);
          updateResolution();
        }
      }
    }

    player.update(dt);
    world.update(now * 0.001, dt, player.p.z);
    presence.update(now * 0.001, dt, player);

    if (!summitReached && player.p.y > 4.9 && player.p.x > 12.2 && player.p.z < -50.8) {
      summitReached = true;
      ui.toast('Skyway Parkour Summit reached!');
    }
    if (!warmed && player.p.z < -28) { warmed = true; fetch(C.projects[0].demo, { mode: 'no-cors' }).catch(() => {}); }

    target = null;
    if ((player.active || player.tour) && !ui.open) {
      ray.setFromCamera(rayOrigin, cam);
      const h = ray.intersectObjects(world.list, false)[0];
      target = h ? h.object : null;
    }
    const cupHud = (player.active || touch) && !ui.open && typeof world.getCupHud === 'function' ? world.getCupHud() : null;
    ui.prompt(target && !player.tour ? target.userData.act.label : cupHud);
    $('#cross').hidden = !(player.active && !ui.open);

    if (bloomOn) composer.render();
    else renderer.render(scene, cam);

    // Optional debug telemetry HUD (?perf=1 or F3), updated at 4 Hz
    if (!perfHud.hidden) {
      perfTimer += dt;
      if (perfTimer > 0.25) {
        perfTimer = 0;
        const info = renderer.info;
        perfHud.textContent =
          `${(1000 / Math.max(1, emaMs)).toFixed(0)} FPS | ${emaMs.toFixed(1)} ms\n` +
          `tier: ${level} | dpr: ${curDpr.toFixed(2)}\n` +
          `calls: ${info.render.calls} | tris: ${info.render.triangles}\n` +
          `tex: ${info.memory.textures} | geo: ${info.memory.geometries}\n` +
          `room: ${world.getRoom()}`;
      }
    }

    requestAnimationFrame(frame);
  })(last);
}
