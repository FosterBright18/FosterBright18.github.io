// Lagoon, sky, islands, glass skyline, bubbles. The camera never leaves the ~26 x 96 m building footprint, so LOD tiers
// are chosen once from distance to the building; all repeated geometry is instanced and animated on the GPU where possible.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { U, GLSL } from './aero.js';
import { gloss, glossGroup, bevelBox } from './batch.js';

export const WATER_Y = -6.2;
const CZ = -45;

export function skyMaterial(sunK = 1) {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false,
    uniforms: { uClouds: U.uClouds, uSunDir: U.uSunDir, uTime: U.uTime, uMood: U.uMood, uSunK: { value: sunK } },
    vertexShader: 'varying vec3 vD; void main(){ vD = (modelMatrix * vec4(position, 0.0)).xyz; vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * vD, 1.0); gl_Position = p.xyww; }',
    fragmentShader: `${GLSL.sky} varying vec3 vD; uniform float uSunK; void main(){ gl_FragColor = vec4(aeroSky(normalize(vD), uSunK), 1.0); ${GLSL.out} }`
  });
}

// Renders the sky once into a small HDR cube: glass / water / skyline reflections plus the PMREM light probe
export function bakeSky(renderer) {
  const rt = new THREE.WebGLCubeRenderTarget(256, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
  const s = new THREE.Scene(), geo = new THREE.SphereGeometry(10, 32, 20), mat = skyMaterial(0.35);
  const dome = new THREE.Mesh(geo, mat); dome.frustumCulled = false; s.add(dome);
  new THREE.CubeCamera(0.1, 20, rt).update(renderer, s);
  const pm = new THREE.PMREMGenerator(renderer), env = pm.fromCubemap(rt.texture);
  pm.dispose(); geo.dispose(); mat.dispose();
  U.uSky.value = rt.texture;
  return { cube: rt, env };
}

export function buildEnvironment(scene, mats, rnd) {
  const group = new THREE.Group(); group.name = 'environment'; scene.add(group);
  const add = (m, name) => { m.name = 'env:' + name; group.add(m); return m; };
  const D = new THREE.Object3D(), C = new THREE.Color();

  const sky = add(new THREE.Mesh(new THREE.SphereGeometry(10, 32, 20), skyMaterial()), 'sky');
  sky.frustumCulled = false; sky.renderOrder = 10; // drawn after opaque geometry so covered pixels are rejected early

  /* ---- lagoon ---- */
  const seaGeo = new THREE.CircleGeometry(620, 48); seaGeo.rotateX(-Math.PI / 2);
  const sea = add(new THREE.Mesh(seaGeo, new THREE.ShaderMaterial({
    uniforms: { uSky: U.uSky, uWaterN: U.uWaterN, uCaustics: U.uCaustics, uCausticK: U.uCausticK, uTime: U.uTime, uSunDir: U.uSunDir, uFogCol: U.uFogCol, uFogDen: U.uFogDen, uMood: U.uMood },
    vertexShader: 'varying vec3 vWp; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vWp = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }',
    fragmentShader: `
      uniform samplerCube uSky; uniform sampler2D uWaterN; uniform vec3 uSunDir; uniform float uMood;
      ${GLSL.caustic} ${GLSL.fog} varying vec3 vWp;
      void main(){
        vec3 toC = cameraPosition - vWp; float dist = length(toC); vec3 V = toC / dist;
        vec2 p = vWp.xz;
        vec2 n = texture2D(uWaterN, p * 0.055 + vec2(uTime * 0.018, uTime * 0.010)).xy + texture2D(uWaterN, p.yx * 0.021 - vec2(uTime * 0.007, uTime * 0.012)).xy - 1.0;
        n *= 1.0 / (1.0 + dist * 0.012);
        vec3 N = normalize(vec3(n.x * 0.55, 1.0, n.y * 0.55));
        float f = 0.03 + 0.97 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
        vec3 R = reflect(-V, N); R.y = abs(R.y);
        float shoal = exp(-length((p - vec2(0.0, ${CZ.toFixed(1)})) * vec2(1.0, 0.55)) * 0.017);
        vec3 body = mix(vec3(0.012, 0.22, 0.46), vec3(0.03, 0.56, 0.60), clamp(shoal * 1.5, 0.0, 1.0));
        body = mix(body, body * vec3(0.5, 1.1, 1.1), uMood);
        body += vec3(0.45, 0.95, 0.90) * aeroCaustic(p * 0.42 + n * 0.8) * 0.40 * exp(-dist * 0.016);
        vec3 c = mix(body, min(textureCube(uSky, R).rgb, vec3(2.5)), min(f, 0.82));
        c += vec3(1.0, 0.95, 0.82) * pow(max(dot(R, uSunDir), 0.0), 260.0) * 3.0;
        gl_FragColor = vec4(aeroFog(c, dist), 1.0); ${GLSL.out}
      }`
  })), 'lagoon');
  sea.position.set(0, WATER_Y, CZ); sea.renderOrder = 9;

  /* ---- islands, one merged vertex-coloured mesh ---- */
  const isles = [], groves = [];
  const isle = (x, z, r, h) => {
    const g = new THREE.SphereGeometry(1, 40, 14, 0, Math.PI * 2, 0, Math.PI / 2), p = g.attributes.position, s = rnd() * 9;
    const height = (nx, nz) => {
      const q = Math.min(1, Math.hypot(nx, nz)), k = Math.pow(1 - q * q, 1.25);
      return k * (1 + 0.24 * Math.sin(nx * 4.2 + s) * Math.cos(nz * 3.7 + s * 1.7)) * h - 0.6;
    };
    for (let i = 0; i < p.count; i++) { const nx = p.getX(i), nz = p.getZ(i); p.setXYZ(i, nx * r, height(nx, nz), nz * r); }
    g.computeVertexNormals(); g.translate(x, WATER_Y, z); gloss(g, 'grass');
    const col = g.attributes.aCol, a = new THREE.Color(0xfff0c8), b = new THREE.Color(0x74d12e), c = new THREE.Color(0x3aa53a);
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i) - WATER_Y; C.copy(b).lerp(c, Math.min(1, y / 16)); C.lerp(a, y < 0.75 ? 1 : y < 1.4 ? 1 - (y - 0.75) / 0.65 : 0);
      C.convertLinearToSRGB(); col.setXYZ(i, C.r, C.g, C.b);
    }
    isles.push(g);
    const n = Math.round(r * 0.5);
    for (let i = 0; i < n; i++) {
      const an = rnd() * 6.283, q = 0.15 + Math.sqrt(rnd()) * 0.62, nx = Math.cos(an) * q, nz = Math.sin(an) * q;
      groves.push({ x: x + nx * r, y: WATER_Y + height(nx, nz) - 0.1, z: z + nz * r, s: 1.5 + rnd() * 1.9, far: Math.hypot(x, z - CZ) > 95 });
    }
  };
  isle(46, -18, 21, 8); isle(58, -66, 30, 13); isle(33, -92, 17, 6); isle(-44, -30, 22, 8.5); isle(-56, -78, 31, 14); isle(-30, 14, 17, 5.5); isle(30, 24, 18, 6.5);
  isle(110, -20, 46, 21); isle(125, -110, 60, 30); isle(-118, -50, 52, 25); isle(-95, 45, 44, 17); isle(10, -165, 58, 24); isle(70, 95, 54, 22); isle(-90, -150, 56, 26);
  // turbine masts share the island draw call
  const turbines = [[58, 12.2, -66, 15], [50, 6.2, -14, 12], [-56, 13.2, -78, 16], [-45, 7.6, -28, 12], [110, 20, -20, 22], [-118, 24, -50, 24], [12, 23, -165, 24]]
    .map(([x, y, z, h]) => ({ x, y: y + WATER_Y + h, z, h, r: h * 0.42, ph: rnd() * 6 }));
  for (const t of turbines) {
    isles.push(gloss(new THREE.CylinderGeometry(t.h * 0.012, t.h * 0.028, t.h + 2, 10), 'trim', new THREE.Matrix4().makeTranslation(t.x, t.y - t.h / 2 - 1, t.z)));
    isles.push(gloss(bevelBox(t.h * 0.05, t.h * 0.05, t.h * 0.13), 'trim', new THREE.Matrix4().makeTranslation(t.x, t.y, t.z)));
  }
  add(new THREE.Mesh(mergeGeometries(isles.map(g => { g.deleteAttribute('uv'); return g; }), false), mats.gloss), 'islands').matrixAutoUpdate = false;
  isles.forEach(g => g.dispose());

  const blade = new THREE.CylinderGeometry(0.012, 0.06, 1, 5); blade.scale(1, 1, 0.3); blade.translate(0, 0.52, 0);
  const rotorGeo = glossGroup([0, 1, 2].map(i => [blade.clone(), 'trim', 0, 0, 0, 0, 0, i * Math.PI * 2 / 3]).concat([[new THREE.SphereGeometry(0.06, 8, 6), 'cyan']]));
  blade.dispose();
  const rotors = add(new THREE.InstancedMesh(rotorGeo, mats.gloss, turbines.length), 'rotors'); rotors.frustumCulled = false;

  /* ---- trees: two geometry LODs picked by distance ---- */
  const treeGeo = far => {
    const ball = r => far ? new THREE.OctahedronGeometry(r, 1) : new THREE.IcosahedronGeometry(r, 2);
    return glossGroup([
      [new THREE.CylinderGeometry(0.07, 0.11, 0.9, far ? 4 : 7), 'trunk', 0, 0.4, 0],
      [ball(0.62), 'leaf', 0, 1.25, 0], [ball(0.44), 'leafDeep', 0.38, 0.98, 0.16], [ball(0.40), 'leaf', -0.34, 1.02, -0.20]
    ]);
  };
  for (const far of [false, true]) {
    const set = groves.filter(t => t.far === far);
    const g = treeGeo(far);
    const m = add(new THREE.InstancedMesh(g, mats.gloss, set.length), far ? 'trees-far' : 'trees-near');
    set.forEach((t, i) => { D.position.set(t.x, t.y, t.z); D.rotation.set(0, i * 2.1, 0); D.scale.setScalar(t.s * (far ? 1.7 : 1)); D.updateMatrix(); m.setMatrixAt(i, D.matrix); });
    m.computeBoundingSphere();
  }

  /* ---- glass skyline ---- */
  const towers = [];
  for (let i = 0; i < 62; i++) {
    const near = i < 16, a = i / (near ? 16 : 46) * 6.283 + rnd() * 0.3, d = near ? 74 + rnd() * 26 : 150 + rnd() * 110;
    const x = Math.cos(a) * d, z = CZ + Math.sin(a) * d * 1.1, h = (near ? 24 : 40) + rnd() * (near ? 34 : 70), w = (near ? 6 : 11) + rnd() * 7;
    towers.push({ x, z, h, w, near, k: rnd() });
  }
  const towerMat = new THREE.ShaderMaterial({
    uniforms: { uSky: U.uSky, uFogCol: U.uFogCol, uFogDen: U.uFogDen, uSunDir: U.uSunDir, uMood: U.uMood },
    vertexShader: `
      attribute float aK; varying vec3 vWp, vN; varying float vK, vA;
      void main(){ vec4 w = instanceMatrix * vec4(position, 1.0); vWp = w.xyz; vN = normalize(mat3(instanceMatrix) * normal); vK = aK; vA = atan(position.z, position.x); gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: `
      uniform samplerCube uSky; uniform vec3 uSunDir; uniform float uMood; ${GLSL.fog}
      varying vec3 vWp, vN; varying float vK, vA;
      float lines(float x, float w){ float f = fwidth(x) + 1e-5, d = abs(fract(x - 0.5) - 0.5); return (1.0 - smoothstep(w, w + f * 1.4, d)) * clamp(1.0 - f * 1.6, 0.0, 1.0); }
      void main(){
        vec3 toC = cameraPosition - vWp; float dist = length(toC); vec3 V = toC / dist, N = normalize(vN);
        vec3 refl = min(textureCube(uSky, reflect(-V, N)).rgb, vec3(2.0));
        float f = 0.24 + 0.76 * pow(1.0 - max(dot(N, V), 0.0), 3.0);
        vec3 tint = mix(vec3(0.05, 0.36, 0.60), vec3(0.08, 0.55, 0.52), vK);
        vec3 c = mix(tint * (0.45 + 0.65 * max(dot(N, uSunDir), 0.0)), refl, f);
        float slab = lines(vWp.y / 2.4, 0.10), mull = lines(vA * 3.8197, 0.045) * step(N.y, 0.5);
        c = mix(c, vec3(0.86, 0.95, 0.98) * (0.55 + 0.5 * max(dot(N, uSunDir), 0.0)), max(slab, mull * 0.6));
        c = mix(c, vec3(0.30, 0.75, 0.22), smoothstep(0.7, 0.9, N.y));
        gl_FragColor = vec4(aeroFog(c, dist), 1.0); ${GLSL.out}
      }`
  });
  const towerGeo = seg => { // capsule-topped cylinder, unit height from the ground up
    const pts = []; pts.push(new THREE.Vector2(0.5, 0)); pts.push(new THREE.Vector2(0.5, 0.86));
    for (let i = 1; i <= 5; i++) { const t = i / 5 * Math.PI / 2; pts.push(new THREE.Vector2(Math.max(0.0001, 0.5 * Math.cos(t)), 0.86 + 0.14 * Math.sin(t))); }
    return new THREE.LatheGeometry(pts, seg);
  };
  for (const near of [true, false]) {
    const set = towers.filter(t => t.near === near), g = towerGeo(near ? 28 : 12);
    g.deleteAttribute('uv'); g.setAttribute('aK', new THREE.InstancedBufferAttribute(new Float32Array(set.map(t => t.k)), 1));
    const m = add(new THREE.InstancedMesh(g, towerMat, set.length), near ? 'towers-near' : 'towers-far');
    set.forEach((t, i) => { D.position.set(t.x, WATER_Y - 1, t.z); D.rotation.set(0, i, 0); D.scale.set(t.w, t.h, t.w * 0.72); D.updateMatrix(); m.setMatrixAt(i, D.matrix); });
    m.computeBoundingSphere();
  }

  /* ---- aerial traffic: glossy pods on the original two-axis lanes ---- */
  const podGeo = glossGroup([
    [new THREE.SphereGeometry(0.62, 16, 10).scale(1, 0.62, 1.9), 'trim'], [new THREE.SphereGeometry(0.50, 14, 8).scale(0.98, 0.62, 1.35), 'black', 0, 0.18, -0.22],
    [new THREE.TorusGeometry(0.60, 0.045, 5, 18).scale(1, 1, 1), 'cyan', 0, 0, 0.55], [new THREE.SphereGeometry(0.16, 8, 6), 'acc', 0, 0, 1.12]
  ]);
  const podTotal = 40, podMesh = add(new THREE.InstancedMesh(podGeo, mats.gloss, podTotal), 'pods');
  podMesh.frustumCulled = false; podMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const pods = Array.from({ length: podTotal }, (_, i) => i < 28
    ? { ax: 0, x: (i % 2 ? -1 : 1) * (19 + (i % 5) * 6.5), y: 2 + (i % 6) * 3.4, z: -131 + rnd() * 181, d: i % 3 ? -1 : 1, v: 5 + rnd() * 7 }
    : { ax: 1, x: -75 + rnd() * 150, y: 4 + (i % 5) * 3.2, z: [12, 20, -104, -114][i % 4], d: i % 2 ? -1 : 1, v: 5 + rnd() * 7 });

  /* ---- bubbles: camera-facing impostors, 2 triangles each, fully vertex-shader driven ---- */
  const bubTotal = 180, bg = new THREE.InstancedBufferGeometry(), quad = new THREE.PlaneGeometry(1, 1);
  bg.index = quad.index; bg.setAttribute('position', quad.attributes.position);
  const seeds = new Float32Array(bubTotal * 4), sizes = new Float32Array(bubTotal);
  for (let i = 0; i < bubTotal; i++) {
    const side = i % 2 ? -1 : 1, z = -102 + rnd() * 116, clear = z > -27 ? 8.5 : 16.8;
    seeds.set([side * (clear + rnd() * rnd() * 34), rnd() * 24, z, rnd()], i * 4); sizes[i] = 0.16 + rnd() * rnd() * 1.15;
  }
  bg.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4)); bg.setAttribute('aSize', new THREE.InstancedBufferAttribute(sizes, 1));
  bg.instanceCount = bubTotal;
  const bubbles = add(new THREE.Mesh(bg, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, uniforms: { uTime: U.uTime, uSky: U.uSky, uSunDir: U.uSunDir },
    vertexShader: `
      attribute vec4 aSeed; attribute float aSize; uniform float uTime; varying vec2 vP; varying vec3 vR, vU, vF; varying float vK, vFade;
      void main(){
        float t = uTime * (0.35 + aSeed.w * 0.5), y = mod(aSeed.y + t, 24.0);
        vec3 c = vec3(aSeed.x + sin(t * 0.9 + aSeed.w * 40.0) * 0.7, ${WATER_Y.toFixed(1)} + y, aSeed.z + cos(t * 0.7 + aSeed.w * 23.0) * 0.7);
        vP = position.xy * 2.0; vK = aSeed.w; vFade = smoothstep(0.0, 1.5, y) * smoothstep(24.0, 21.0, y);
        vR = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]); vU = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]); vF = vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
        gl_Position = projectionMatrix * viewMatrix * vec4(c + (vR * position.x + vU * position.y) * aSize, 1.0);
      }`,
    fragmentShader: `
      uniform samplerCube uSky; uniform vec3 uSunDir; varying vec2 vP; varying vec3 vR, vU, vF; varying float vK, vFade;
      void main(){
        float r2 = dot(vP, vP); if (r2 > 1.0) discard;
        float z = sqrt(1.0 - r2); vec3 N = vR * vP.x + vU * vP.y + vF * z;
        float f = pow(1.0 - z, 2.4);
        vec3 film = 0.55 + 0.45 * cos(6.2832 * (z * 1.6 + vK + vec3(0.0, 0.33, 0.67)));
        vec3 c = textureCube(uSky, reflect(-vF, N)).rgb * 0.55 + film * f * 0.7;
        float s = pow(max(dot(N, normalize(uSunDir + vF)), 0.0), 90.0) + 0.5 * pow(max(dot(N, normalize(-uSunDir + vF)), 0.0), 40.0);
        float a = (0.05 + f * 0.75 + s) * smoothstep(1.0, 0.95, r2) * vFade;
        gl_FragColor = vec4(c + s * 1.5, min(a, 0.95)); ${GLSL.out}
      }`
  })), 'bubbles');
  bubbles.frustumCulled = false; bubbles.renderOrder = 12; quad.dispose();

  let podCount = podTotal;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  function update(t, dt) {
    const k = still ? 0 : dt;
    for (let i = 0; i < podCount; i++) {
      const c = pods[i];
      if (c.ax) { c.x += c.d * c.v * k; if (c.x > 80) c.x = -80; if (c.x < -80) c.x = 80; } else { c.z += c.d * c.v * k; if (c.z > 52) c.z = -134; if (c.z < -134) c.z = 52; }
      D.position.set(c.x, c.y + Math.sin(t * 0.8 + i) * 0.25, c.z); D.rotation.set(0, c.ax ? c.d * Math.PI / 2 : c.d > 0 ? 0 : Math.PI, 0); D.scale.setScalar(1.25); D.updateMatrix(); podMesh.setMatrixAt(i, D.matrix);
    }
    podMesh.instanceMatrix.needsUpdate = true;
    for (let i = 0; i < turbines.length; i++) {
      const r = turbines[i]; D.position.set(r.x, r.y, r.z + r.h * 0.085); D.rotation.set(0, 0, r.ph + (still ? 0 : t * 0.8)); D.scale.setScalar(r.r); D.updateMatrix(); rotors.setMatrixAt(i, D.matrix);
    }
    rotors.instanceMatrix.needsUpdate = true;
  }
  update(0, 0);
  return {
    group, update,
    quality(l) { podCount = podMesh.count = l === 'low' ? 14 : l === 'medium' ? 26 : podTotal; bg.instanceCount = l === 'low' ? 60 : l === 'medium' ? 110 : bubTotal; }
  };
}
