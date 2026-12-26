import * as THREE from 'three';
import { aeroStandard } from './aero.js';
import { bevelBox, glossGroup } from './batch.js';

const FB_VER = '13.4.0';

function avatarGeometry() {
  const cyl = (a, b, h, n = 12) => new THREE.CylinderGeometry(a, b, h, n), ball = (r, a = 14, b = 10, ...t) => new THREE.SphereGeometry(r, a, b, ...t);
  const parts = [
    [cyl(0.15, 0.14, 0.18).scale(1.12, 1, 0.78), 'pants', 0, 0.76, 0], [cyl(0.20, 0.145, 0.54, 16).scale(1.15, 1, 0.76), 'shirt', 0, 1.10, 0],
    [cyl(0.105, 0.125, 0.075), 'yellow', 0, 1.38, 0], [cyl(0.052, 0.062, 0.11), 'skin', 0, 1.43, 0], [ball(0.125).scale(0.86, 1.08, 0.96), 'skin', 0, 1.56, 0],
    [ball(0.132, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.58).scale(0.89, 1.06, 0.99), 'hair', 0, 1.575, 0.012], [bevelBox(0.17, 0.042, 0.065), 'cyan', 0, 1.565, -0.095]
  ];
  for (const s of [-1, 1]) parts.push(
    [cyl(0.068, 0.052, 0.72), 'pants', s * 0.095, 0.36, 0], [ball(0.072, 10, 8), 'shirt', s * 0.25, 1.29, 0], [cyl(0.056, 0.044, 0.52), 'shirt', s * 0.27, 1.03, -0.02, 0, 0, s * 0.08]
  );
  return glossGroup(parts);
}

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

    // Every avatar shares one merged vertex-coloured geometry and one material: a visitor costs two draw calls
    this.avatarMat = aeroStandard({ roughness: 1, metalness: 1 }, 'gloss');
    this.ringMat = new THREE.MeshBasicMaterial({ color: 0x18c4f0, transparent: true, opacity: 0.45, side: THREE.DoubleSide, depthWrite: false });
    this.avatarGeo = avatarGeometry();
    this.ringGeo = new THREE.RingGeometry(0.24, 0.30, 24).rotateX(-Math.PI / 2);
    this.closed = false; this.unsub = [];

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

      if (this.closed) return;
      const app = initializeApp({ databaseURL: this.url, projectId });
      const db = getDatabase(app, this.url);
      const myRef = ref(db, `presence/${this.id}`);
      const allRef = ref(db, 'presence');
      const connRef = ref(db, '.info/connected');

      this.fb = { set, myRef, serverTimestamp, connected: false };

      this.unsub.push(onValue(connRef, snap => {
        const ok = snap.val() === true;
        this.fb.connected = ok;
        if (!ok) { this.onCount(0); return; }
        this.onCount(this.peers.size + 1);
        onDisconnect(myRef).remove().then(() => {
          const s = this.lastState || { x: 0, y: 0, z: -1.6, yaw: 0 };
          return set(myRef, { ...s, t: serverTimestamp() });
        }).catch(err => console.error('[Multiplayer] Firebase write error:', err));
      }));

      this.unsub.push(onValue(allRef, snap => {
        const data = snap.val() || {};
        const nowMs = Date.now();
        const seen = new Set();
        for (const [id, p] of Object.entries(data)) {
          if (!p || id === this.id) continue;
          if (typeof p.t === 'number' && nowMs - p.t > 180000) continue;
          seen.add(id);
          this.upsertPeer({ id, ...p });
        }
        for (const id of [...this.peers.keys()]) {
          if (!seen.has(id)) this.removePeer(id);
        }
        this.onCount(this.peers.size + (this.fb.connected ? 1 : 0));
      }, err => console.error('[Multiplayer] Firebase read error:', err)));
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
            for (const id of [...this.peers.keys()]) {
              if (!seen.has(id)) this.removePeer(id);
            }
            this.onCount(this.peers.size + 1);
          } else if (msg.type === 'leave' && msg.id && this.peers.has(msg.id)) {
            this.removePeer(msg.id);
            this.onCount(this.peers.size + 1);
          }
        } catch {}
      };
      this.ws.onclose = () => {
        for (const id of [...this.peers.keys()]) this.removePeer(id);
        this.onCount(0);
        this.retry = setTimeout(() => this.connectWs(), 8000);
      };
      this.ws.onerror = () => { try { this.ws.close(); } catch {} };
    } catch {}
  }

  makeAvatar() {
    const g = new THREE.Group();
    const ring = new THREE.Mesh(this.ringGeo, this.ringMat); ring.position.y = 0.025;
    g.add(new THREE.Mesh(this.avatarGeo, this.avatarMat), ring);
    this.scene.add(g);
    return g;
  }

  removePeer(id) {
    const peer = this.peers.get(id);
    if (peer) { this.scene.remove(peer.mesh); this.peers.delete(id); }
  }

  // Leaves the room, closes sockets and frees shared GPU resources
  dispose() {
    this.closed = true; clearTimeout(this.retry);
    this.unsub.forEach(f => { try { f(); } catch {} }); this.unsub.length = 0;
    if (this.fb) { try { this.fb.set(this.fb.myRef, null); } catch {} }
    if (this.ws) { this.ws.onclose = null; try { this.ws.close(); } catch {} }
    for (const id of [...this.peers.keys()]) this.removePeer(id);
    for (const r of [this.avatarGeo, this.ringGeo, this.avatarMat, this.ringMat]) r.dispose();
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
