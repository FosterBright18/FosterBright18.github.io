import * as THREE from 'three';

const FB_VER = '13.4.0';

// Anonymous live visitor presence via Firebase Realtime Database (always-on, zero server).
export class Presence {
  constructor(scene, url, onCount = () => {}) {
    this.scene = scene;
    this.url = (url || '').trim().replace(/\/+$/, '');
    if (this.url && !/^(https?|wss?):\/\//i.test(this.url)) this.url = 'https://' + this.url;
    this.onCount = onCount;
    this.peers = new Map();
    this.ws = null;
    this.fb = null;
    this.lastSend = 0;
    this.lastState = null;
    this.id = (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2)).slice(0, 10);

    const badge = document.querySelector('#online');
    if (badge) badge.style.zIndex = '36';

    this.bodyMat = new THREE.MeshStandardMaterial({ color: 0x262e3d, roughness: 0.58, metalness: 0.18 });
    this.skinMat = new THREE.MeshStandardMaterial({ color: 0xc9a38b, roughness: 0.68, metalness: 0.04 });
    this.hairMat = new THREE.MeshStandardMaterial({ color: 0x161922, roughness: 0.72, metalness: 0.08 });
    this.pantsMat = new THREE.MeshStandardMaterial({ color: 0x1a1f29, roughness: 0.76, metalness: 0.08 });
    this.visorMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.08, 1.65, 1.85), toneMapped: false });
    this.trimMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.65, 1.48, 0.12), toneMapped: false });
    this.ringMat = new THREE.MeshBasicMaterial({ color: 0x00f0ff, transparent: true, opacity: 0.32, side: THREE.DoubleSide });

    if (this.url.startsWith('https://')) this.connectFirebase();
    else if (this.url.startsWith('ws://') || this.url.startsWith('wss://')) this.connectWs();
  }

  async connectFirebase() {
    try {
      const host = new URL(this.url).hostname;
      const projectId = host.split('-default-rtdb')[0].split('.')[0] || 'portfolio';
      const [
        { initializeApp },
        { getDatabase, ref, set, onValue, onDisconnect, serverTimestamp }
      ] = await Promise.all([
        import(`https://www.gstatic.com/firebasejs/${FB_VER}/firebase-app.js`),
        import(`https://www.gstatic.com/firebasejs/${FB_VER}/firebase-database.js`)
      ]);

      const app = initializeApp({ databaseURL: this.url, projectId });
      const db = getDatabase(app, this.url);
      const myRef = ref(db, `presence/${this.id}`);
      const allRef = ref(db, 'presence');
      const connRef = ref(db, '.info/connected');

      this.fb = { set, myRef, serverTimestamp, connected: false };

      onValue(connRef, snap => {
        const ok = snap.val() === true;
        this.fb.connected = ok;
        if (!ok) { this.onCount(0); return; }
        this.onCount(this.peers.size + 1);
        onDisconnect(myRef).remove().then(() => {
          const s = this.lastState || { x: 0, y: 0, z: -1.6, yaw: 0 };
          return set(myRef, { ...s, t: serverTimestamp() });
        }).catch(err => console.error('[Multiplayer] Firebase write error:', err));
      });

      onValue(allRef, snap => {
        const data = snap.val() || {};
        const nowMs = Date.now();
        const seen = new Set();
        for (const [id, p] of Object.entries(data)) {
          if (!p || id === this.id) continue;
          if (typeof p.t === 'number' && nowMs - p.t > 180000) continue;
          seen.add(id);
          this.upsertPeer({ id, ...p });
        }
        for (const [id, peer] of this.peers.entries()) {
          if (!seen.has(id)) { this.scene.remove(peer.mesh); this.peers.delete(id); }
        }
        this.onCount(this.peers.size + (this.fb.connected ? 1 : 0));
      }, err => console.error('[Multiplayer] Firebase read error:', err));
    } catch (err) {
      console.error('[Multiplayer] Firebase init failed:', err);
    }
  }

  connectWs() {
    try {
      this.ws = new WebSocket(this.url);
      this.ws.onopen = () => this.onCount(this.peers.size + 1);
      this.ws.onmessage = ev => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'state' && Array.isArray(msg.players)) {
            const seen = new Set();
            for (const p of msg.players) {
              if (!p || p.id === msg.selfId) continue;
              seen.add(p.id);
              this.upsertPeer(p);
            }
            for (const [id, peer] of this.peers.entries()) {
              if (!seen.has(id)) { this.scene.remove(peer.mesh); this.peers.delete(id); }
            }
            this.onCount(this.peers.size + 1);
          } else if (msg.type === 'leave' && msg.id && this.peers.has(msg.id)) {
            this.scene.remove(this.peers.get(msg.id).mesh);
            this.peers.delete(msg.id);
            this.onCount(this.peers.size + 1);
          }
        } catch {}
      };
      this.ws.onclose = () => {
        for (const peer of this.peers.values()) this.scene.remove(peer.mesh);
        this.peers.clear();
        this.onCount(0);
        setTimeout(() => this.connectWs(), 8000);
      };
      this.ws.onerror = () => { try { this.ws.close(); } catch {} };
    } catch {}
  }

  makeAvatar() {
    const g = new THREE.Group();
    // Legs (subtle athletic stance)
    for (const sx of [-0.095, 0.095]) {
      const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.052, 0.72, 8), this.pantsMat);
      leg.position.set(sx, 0.36, 0); g.add(leg);
    }
    // Tapered jacket torso + broad shoulders
    const pelvis = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.14, 0.18, 10), this.pantsMat);
    pelvis.position.set(0, 0.76, 0); pelvis.scale.set(1.12, 1, 0.78); g.add(pelvis);
    const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.20, 0.145, 0.54, 10), this.bodyMat);
    torso.position.set(0, 1.10, 0); torso.scale.set(1.15, 1, 0.76); g.add(torso);
    // Jacket high collar & Night City accent seam
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.125, 0.075, 10), this.trimMat);
    collar.position.set(0, 1.38, 0); g.add(collar);
    // Arms angled slightly out from shoulders
    for (const sx of [-1, 1]) {
      const sh = new THREE.Mesh(new THREE.SphereGeometry(0.072, 8, 6), this.bodyMat);
      sh.position.set(sx * 0.25, 1.29, 0); g.add(sh);
      const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.056, 0.044, 0.52, 8), this.bodyMat);
      arm.position.set(sx * 0.27, 1.03, -0.02); arm.rotation.z = sx * 0.08; g.add(arm);
    }
    // Neck + sculpted head + hair cap + sleek cyber visor
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.062, 0.11, 8), this.skinMat);
    neck.position.set(0, 1.43, 0); g.add(neck);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.125, 12, 10), this.skinMat);
    head.position.set(0, 1.56, 0); head.scale.set(0.86, 1.08, 0.96); g.add(head);
    const hair = new THREE.Mesh(new THREE.SphereGeometry(0.132, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.58), this.hairMat);
    hair.position.set(0, 1.575, 0.012); hair.scale.set(0.89, 1.06, 0.99); g.add(hair);
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.042, 0.065), this.visorMat);
    visor.position.set(0, 1.565, -0.095); g.add(visor);
    const halo = new THREE.Mesh(new THREE.RingGeometry(0.24, 0.29, 18), this.ringMat);
    halo.rotation.x = -Math.PI / 2; halo.position.y = 0.025; g.add(halo);
    this.scene.add(g);
    return g;
  }

  upsertPeer(p) {
    let peer = this.peers.get(p.id);
    if (!peer) {
      const mesh = this.makeAvatar();
      mesh.position.set(p.x || 0, p.y || 0, p.z || 0);
      mesh.rotation.y = p.yaw || 0;
      peer = { mesh, tx: p.x || 0, ty: p.y || 0, tz: p.z || 0, tyaw: p.yaw || 0 };
      this.peers.set(p.id, peer);
    } else {
      peer.tx = p.x || 0; peer.ty = p.y || 0; peer.tz = p.z || 0; peer.tyaw = p.yaw || 0;
    }
  }

  update(now, dt, player) {
    const yaw = +Math.atan2(Math.sin(player.yaw), Math.cos(player.yaw)).toFixed(2);
    const cur = {
      x: +Math.max(-30, Math.min(35, player.p.x)).toFixed(2),
      y: +Math.max(-10, Math.min(20, player.p.y)).toFixed(2),
      z: +Math.max(-90, Math.min(15, player.p.z)).toFixed(2),
      yaw
    };

    const moved = !this.lastState ||
      Math.abs(cur.x - this.lastState.x) > 0.02 ||
      Math.abs(cur.y - this.lastState.y) > 0.02 ||
      Math.abs(cur.z - this.lastState.z) > 0.02 ||
      Math.abs(cur.yaw - this.lastState.yaw) > 0.04;

    if (now - this.lastSend > 0.1 && (moved || now - this.lastSend > 25)) {
      this.lastSend = now;
      this.lastState = cur;
      if (this.fb && this.fb.connected) {
        this.fb.set(this.fb.myRef, { ...cur, t: this.fb.serverTimestamp() }).catch(() => {});
      } else if (this.ws && this.ws.readyState === 1) {
        this.ws.send(JSON.stringify({ type: 'move', ...cur }));
      }
    }

    const k = Math.min(1, dt * 10);
    for (const peer of this.peers.values()) {
      peer.mesh.position.x += (peer.tx - peer.mesh.position.x) * k;
      peer.mesh.position.y += (peer.ty - peer.mesh.position.y) * k + Math.sin(now * 2.5) * 0.0008;
      peer.mesh.position.z += (peer.tz - peer.mesh.position.z) * k;
      let dy = peer.tyaw - peer.mesh.rotation.y;
      dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      peer.mesh.rotation.y += dy * k;
    }
  }
}
