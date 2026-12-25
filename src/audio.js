// Procedural Web Audio + tactile studio Foley. Nothing starts until a user gesture calls these.
let ac, an, bins, nb, timer, step = 0, loopOn = false, ambient = false, humG, hum, lastStep = 0;
function ctx() {
  if (!ac) {
    ac = new (window.AudioContext || window.webkitAudioContext)();
    an = ac.createAnalyser(); an.fftSize = 256; bins = new Uint8Array(an.frequencyBinCount); an.connect(ac.destination);
    nb = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
    const d = nb.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  if (ac.state === 'suspended') ac.resume();
  return ac;
}
const env = (g, t, a, d, v) => {
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(v, t + a);
  g.gain.exponentialRampToValueAtTime(0.001, t + a + d);
};
function noiseBurst(t, dur, type, freq, v, dest) {
  const s = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain();
  s.buffer = nb; f.type = type; f.frequency.setValueAtTime(freq, t);
  env(g, t, 0.004, dur, v);
  s.connect(f).connect(g).connect(dest || ac.destination);
  s.start(t, Math.random() * 0.4); s.stop(t + dur + 0.04);
}
function osc(type, f0, f1, t, len, v, cut, dest) {
  const o = ac.createOscillator(), g = ac.createGain(); let n = o;
  o.type = type; o.frequency.setValueAtTime(f0, t);
  if (f1) o.frequency.exponentialRampToValueAtTime(f1, t + len * 0.7);
  if (cut) { const f = ac.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = cut; o.connect(f); n = f; }
  env(g, t, 0.006, len, v); n.connect(g).connect(dest || an);
  o.start(t); o.stop(t + len + 0.05);
}
function hat(t) { noiseBurst(t, 0.05, 'highpass', 7000, 0.25, an); }

export function synth(on) {
  ctx(); loopOn = on; clearInterval(timer);
  if (on) {
    step = 0;
    timer = setInterval(() => {
      const t = ac.currentTime + 0.02;
      if (step % 4 === 0) osc('sine', 140, 40, t, 0.2, 0.8);
      if (step % 2) hat(t);
      if (step % 8 === 0 || step % 8 === 5) osc('sawtooth', [55, 65.4, 73.4, 49][(step >> 3) % 4], 0, t, 0.22, 0.35, 600);
      step++;
    }, 125);
  }
  return loopOn;
}
export const isLoop = () => loopOn;
export function levels() {
  if (!loopOn || !an) return [0, 0, 0, 0];
  an.getByteFrequencyData(bins);
  return [[1, 3], [3, 8], [8, 24], [24, 64]].map(([a, b]) => { let s = 0; for (let i = a; i < b; i++) s += bins[i]; return s / (b - a) / 255; });
}
export function ambience(on) {
  ambient = on;
  if (!on) { if (humG) humG.gain.value = 0; return; }
  ctx();
  if (!hum) {
    hum = ac.createBufferSource(); hum.buffer = nb; hum.loop = true;
    const f = ac.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 150;
    humG = ac.createGain(); hum.connect(f).connect(humG).connect(ac.destination); hum.start();
  }
  humG.gain.value = 0.07;
}
export function footstep() {
  if (!ambient || !ac || performance.now() - lastStep < 200) return;
  lastStep = performance.now();
  noiseBurst(ac.currentTime, 0.09, 'lowpass', 380, 0.18, ac.destination);
}

// Studio Foley (all gated by ambient/#aud so muted visitors stay silent!)
export function click() {
  if (!ambient || !ac) return;
  const t = ac.currentTime;
  osc('triangle', 980, 320, t, 0.032, 0.14, 0, ac.destination);
  noiseBurst(t, 0.02, 'highpass', 2400, 0.08, ac.destination);
}
export function toggleSwitch() {
  if (!ambient || !ac) return;
  const t = ac.currentTime;
  osc('square', 620, 180, t, 0.04, 0.09, 1800, ac.destination);
  noiseBurst(t + 0.015, 0.03, 'bandpass', 1800, 0.12, ac.destination);
}
export function brewCoffee() {
  if (!ambient || !ac) return;
  const t = ac.currentTime;
  noiseBurst(t, 0.85, 'bandpass', 1450, 0.12, ac.destination);
  osc('sine', 160, 210, t + 0.05, 0.65, 0.05, 420, ac.destination);
}
export function sipCoffee() {
  if (!ambient || !ac) return;
  const t = ac.currentTime;
  noiseBurst(t, 0.22, 'bandpass', 920, 0.11, ac.destination);
  osc('sine', 420, 640, t + 0.06, 0.14, 0.04, 900, ac.destination);
}
export function trashThrow() {
  if (!ambient || !ac) return;
  const t = ac.currentTime;
  // Lid flap + hollow metallic clatter + crumpled paper cup thud
  osc('triangle', 260, 110, t, 0.11, 0.16, 900, ac.destination);
  noiseBurst(t, 0.07, 'bandpass', 1100, 0.14, ac.destination);
  osc('sine', 190, 95, t + 0.11, 0.08, 0.12, 600, ac.destination);
  noiseBurst(t + 0.12, 0.09, 'lowpass', 650, 0.11, ac.destination);
}
export function printerEject() {
  if (!ambient || !ac) return;
  const t = ac.currentTime;
  osc('sawtooth', 120, 155, t, 0.36, 0.05, 460, ac.destination);
  noiseBurst(t + 0.16, 0.28, 'highpass', 1800, 0.07, ac.destination);
}
export function chairSpin() {
  if (!ambient || !ac) return;
  const t = ac.currentTime;
  osc('sine', 310, 440, t, 0.18, 0.04, 900, ac.destination);
  noiseBurst(t, 0.14, 'bandpass', 720, 0.05, ac.destination);
}
