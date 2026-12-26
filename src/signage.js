// Signage: every static sign, plaque, label and prop legend in a room is drawn into ONE mipmapped atlas page and
// merged into ONE mesh. Copy still comes from content.js at runtime, so editing text never needs a rebake.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const SANS = '"Segoe UI","Frutiger","Frutiger Next","Myriad Pro","Open Sans","Noto Sans","Helvetica Neue",Arial,sans-serif';
export const PPM = 240; // atlas pixels per metre of signage
export const ACC = '#ff8a1f', YEL = '#8edb1c', CY = '#18c4f0', MAG = '#7d8cff';
export const INK = '#06385a', BODY = '#0f3f5c';
const PILL = { [ACC]: ['#ff9d35', '#b84a00'], [YEL]: ['#6fbe12', '#22690a'], [CY]: ['#1fa9e0', '#045592'], [MAG]: ['#7482f5', '#333ca6'] };

export function makeCanvas(w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  return { c, g: c.getContext('2d') };
}
export function rr(g, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}
const lin = (g, x0, y0, x1, y1, ...stops) => {
  const l = g.createLinearGradient(x0, y0, x1, y1);
  stops.forEach((s, i) => l.addColorStop(i / (stops.length - 1), s)); return l;
};
export function measureLines(g, s, mw) {
  const out = []; let line = '';
  for (const w of String(s).split(' ')) {
    const t = line ? line + ' ' + w : w;
    if (g.measureText(t).width > mw && line) { out.push(line); line = w; } else line = t;
  }
  if (line) out.push(line);
  return out;
}

// Frosted acrylic card: pale vertical gradient, curved top gloss, accent light pipe, double bevel
export function card(g, w, h, accent = CY, r = Math.min(w, h) * 0.075) {
  g.save(); rr(g, 0, 0, w, h, r); g.clip();
  g.fillStyle = lin(g, 0, 0, 0, h, '#fbfeff', '#e8f7fd', '#cdebf7'); g.fillRect(0, 0, w, h);
  g.fillStyle = 'rgba(255,255,255,0.62)';
  g.beginPath(); g.moveTo(0, 0); g.lineTo(w, 0); g.lineTo(w, h * 0.20); g.quadraticCurveTo(w / 2, h * 0.40, 0, h * 0.27); g.closePath(); g.fill();
  const glow = g.createRadialGradient(w * 0.82, h * 1.1, 0, w * 0.82, h * 1.1, h * 0.8);
  glow.addColorStop(0, accent + '55'); glow.addColorStop(1, accent + '00');
  g.fillStyle = glow; g.fillRect(0, 0, w, h);
  g.fillStyle = accent; g.fillRect(0, 0, w, Math.max(4, h * 0.016));
  g.restore();
  g.lineWidth = 5; g.strokeStyle = 'rgba(24,120,165,0.50)'; rr(g, 2.5, 2.5, w - 5, h - 5, r - 2); g.stroke();
  g.lineWidth = 2; g.strokeStyle = 'rgba(255,255,255,0.95)'; rr(g, 6, 6, w - 12, h - 12, r - 5); g.stroke();
}
// Deep-ocean display glass for live screens; bright text keeps > 7:1 contrast on it
export function screenBg(g, w, h) {
  g.fillStyle = lin(g, 0, 0, 0, h, '#0c5a86', '#063a5e', '#04283f'); g.fillRect(0, 0, w, h);
  g.fillStyle = 'rgba(255,255,255,0.07)';
  g.beginPath(); g.moveTo(0, 0); g.lineTo(w, 0); g.lineTo(w, h * 0.22); g.quadraticCurveTo(w / 2, h * 0.44, 0, h * 0.34); g.closePath(); g.fill();
}
// Aqua-button pill; hugs the text so narrow labels stay narrow
export function pill(text, accent) {
  const [hi, lo] = PILL[accent] || PILL[CY];
  return (g, cw, ch) => {
    let fs = Math.round(ch * 0.50);
    g.font = `600 ${fs}px ${SANS}`;
    let tw = g.measureText(text).width; const max = cw - ch * 0.9;
    if (tw > max) { fs = Math.floor(fs * max / tw); g.font = `600 ${fs}px ${SANS}`; tw = g.measureText(text).width; }
    const w = Math.min(cw - 2, tw + ch * 0.9), x = (cw - w) / 2, y = 1, h = ch - 2, r = h * 0.5;
    g.fillStyle = lin(g, 0, y, 0, y + h, hi, lo, lo, hi); rr(g, x, y, w, h, r); g.fill();
    g.save(); rr(g, x, y, w, h, r); g.clip();
    g.fillStyle = lin(g, 0, y, 0, y + h * 0.5, 'rgba(255,255,255,0.72)', 'rgba(255,255,255,0.06)');
    rr(g, x + h * 0.16, y + h * 0.06, w - h * 0.32, h * 0.40, h * 0.2); g.fill();
    g.restore();
    g.lineWidth = 3; g.strokeStyle = 'rgba(255,255,255,0.85)'; rr(g, x + 2, y + 2, w - 4, h - 4, r); g.stroke();
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.shadowColor = lo; g.shadowBlur = 7; g.shadowOffsetY = 2;
    g.fillStyle = '#fff'; g.fillText(text, cw / 2, ch * 0.53); g.fillText(text, cw / 2, ch * 0.53);
    g.shadowColor = 'transparent';
  };
}
export function plaqueArt(head, body, accent) {
  const bodyLines = [].concat(body), U = PPM;
  return (g, cw, ch) => {
    card(g, cw, ch, accent);
    const padX = Math.round(U * 0.13), padTop = Math.round(U * 0.12), padBot = Math.round(U * 0.09);
    const mw = cw - padX * 2, availH = ch - padTop - padBot;
    let scale = 1.55, rows = [], groups = [], hf, hl, bf, bl, gap;
    for (let i = 0; i < 24; i++) {
      hf = Math.max(14, Math.round(U * 0.145 * scale)); hl = Math.round(hf * 1.14);
      bf = Math.max(12, Math.round(U * 0.086 * scale)); bl = Math.round(bf * 1.32); gap = Math.round(bf * 0.55);
      g.font = `600 ${hf}px ${SANS}`; rows = measureLines(g, head, mw);
      g.font = `400 ${bf}px ${SANS}`; groups = bodyLines.map(l => l === '' ? [''] : measureLines(g, l, mw));
      if (rows.length * hl + gap + groups.reduce((a, r) => a + r.length * bl + Math.round(gap * 0.5), 0) <= availH) break;
      scale *= 0.94;
    }
    g.textBaseline = 'top'; g.textAlign = 'left';
    let y = padTop;
    g.fillStyle = INK; g.font = `600 ${hf}px ${SANS}`;
    for (const r of rows) { g.fillText(r, padX, y, mw); y += hl; }
    y += gap; g.fillStyle = BODY; g.font = `400 ${bf}px ${SANS}`;
    for (const rs of groups) { for (const r of rs) { if (r) g.fillText(r, padX, y, mw); y += bl; } y += Math.round(gap * 0.5); }
  };
}

export class Atlas {
  constructor(name, renderer, aniso) {
    this.name = name; this.renderer = renderer; this.aniso = aniso; this.items = []; this.statics = [];
    this.mat = new THREE.MeshBasicMaterial({ toneMapped: false, alphaTest: 0.35 });
    // Round corners resolve through MSAA coverage, so signs stay in the opaque pass (depth-written, early-z, unsorted)
    this.mat.alphaToCoverage = true; this.mat.blending = THREE.NoBlending;
  }
  // Reserves atlas space; UVs are patched in place when the page is packed
  stamp(w, h, draw, cw = 0, ch = 0) {
    cw = cw || Math.max(96, Math.round(w * PPM)); ch = ch || Math.max(48, Math.round(h * PPM));
    const geo = new THREE.PlaneGeometry(w, h); geo.deleteAttribute('normal');
    this.items.push({ geo, draw, cw, ch });
    return geo;
  }
  add(w, h, draw, mtx, cw, ch) { const g = this.stamp(w, h, draw, cw, ch).applyMatrix4(mtx); this.statics.push(g); return g; }

  flush(group) {
    if (!this.items.length) return null;
    const PAD = 6, order = [...this.items].sort((a, b) => b.ch - a.ch || b.cw - a.cw), W = 2048;
    let x = PAD, y = PAD, row = 0;
    for (const it of order) {
      if (x + it.cw + PAD > W) { x = PAD; y += row + PAD; row = 0; }
      it.x = x; it.y = y; x += it.cw + PAD; row = Math.max(row, it.ch);
    }
    const Hh = Math.min(4096, Math.ceil((y + row + PAD) / 64) * 64);
    if (y + row + PAD > 4096) console.warn(`[signage] atlas "${this.name}" overflows 4096px; lower PPM`);
    const { c, g } = makeCanvas(W, Hh);
    for (const it of order) {
      g.save(); g.translate(it.x, it.y); g.beginPath(); g.rect(0, 0, it.cw, it.ch); g.clip(); it.draw(g, it.cw, it.ch); g.restore();
      const uv = it.geo.attributes.uv, u0 = (it.x + 0.5) / W, du = (it.cw - 1) / W, v0 = 1 - (it.y + it.ch - 0.5) / Hh, dv = (it.ch - 1) / Hh;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + uv.getX(i) * du, v0 + uv.getY(i) * dv);
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = this.aniso;
    t.onUpdate = () => { t.onUpdate = null; setTimeout(() => { c.width = c.height = 1; }, 0); }; // drop the CPU copy once it is on the GPU
    this.mat.map = t; this.size = [W, Hh];
    if (this.statics.length) {
      const m = new THREE.Mesh(mergeGeometries(this.statics, false), this.mat);
      this.statics.forEach(s => s.dispose());
      m.name = this.name + ':signs'; m.matrixAutoUpdate = false; group.add(m);
    }
    this.items = this.statics = null;
    return t;
  }
}
