// Dawnwind Valley — synthesized sound. No audio files: every chirp, chime
// and engine note is an oscillator shaped by a tiny envelope.

export class SoundKit {
  constructor() {
    this.ctx = null;
    this.enabled = true;
    this.volume = 0.8; // round3: adjustable master volume (0..1)
    try { const raw = localStorage.getItem('dawnwind-volume');
      const v = raw === null ? NaN : Number(raw);
      if (Number.isFinite(v) && v >= 0 && v <= 1) this.volume = v;
    } catch (e) { /* offline/private: keep default */ }
    this.master = null;
    this.engineOsc = null;
    this.engineGain = null;
    this.windGain = null;
    this.ambientTimer = 0;
  }

  // Browsers require a user gesture before audio can start.
  unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.enabled ? this.volume * 0.625 : 0;
    this.master.connect(this.ctx.destination);
    this.startWind();
  }

  applyGain() {
    if (this.master) this.master.gain.value = this.enabled ? this.volume * 0.625 : 0;
  }
  toggle() {
    this.enabled = !this.enabled;
    this.applyGain();
    return this.enabled;
  }
  // round3: volume slider / [ ] keys. Unmutes when raised above zero.
  setVolume(v) {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.volume > 0) this.enabled = true;
    this.applyGain();
    try { localStorage.setItem('dawnwind-volume', String(this.volume)); } catch (e) { /* ignore */ }
    return this.volume;
  }

  tone(freq, dur, type = 'sine', vol = 0.2, slideTo = null, delay = 0) {
    if (!this.ctx || !this.enabled) return;
    const t0 = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(slideTo, 1), t0 + dur);
    gain.gain.setValueAtTime(0, t0);
    gain.gain.linearRampToValueAtTime(vol, t0 + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain).connect(this.master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
  }

  noiseBurst(dur, vol, filterFreq) {
    if (!this.ctx || !this.enabled) return;
    const t0 = this.ctx.currentTime;
    const len = Math.floor(this.ctx.sampleRate * dur);
    const buffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = filterFreq;
    const gain = this.ctx.createGain();
    gain.gain.value = vol;
    src.connect(filter).connect(gain).connect(this.master);
    src.start(t0);
  }

  startWind() {
    if (!this.ctx) return;
    const len = this.ctx.sampleRate * 2;
    const buffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.02 * white) / 1.02;
      data[i] = last * 3.2;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 480;
    filter.Q.value = 0.6;
    this.windGain = this.ctx.createGain();
    this.windGain.gain.value = 0.05;
    src.connect(filter).connect(this.windGain).connect(this.master);
    src.start();
  }

  setWind(amount) {
    if (this.windGain && this.ctx) {
      this.windGain.gain.setTargetAtTime(0.03 + amount * 0.16, this.ctx.currentTime, 0.25);
    }
  }

  // Engine is one sawtooth whose pitch follows the rover's speed.
  setEngine(on, speedRatio) {
    if (!this.ctx) return;
    if (on && !this.engineOsc) {
      this.engineOsc = this.ctx.createOscillator();
      this.engineOsc.type = 'sawtooth';
      const filter = this.ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 620;
      this.engineGain = this.ctx.createGain();
      this.engineGain.gain.value = 0.0;
      this.engineOsc.connect(filter).connect(this.engineGain).connect(this.master);
      this.engineOsc.start();
    }
    if (this.engineOsc) {
      const target = on && this.enabled ? 0.055 : 0;
      this.engineGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.12);
      this.engineOsc.frequency.setTargetAtTime(
        55 + speedRatio * 165, this.ctx.currentTime, 0.08);
    }
  }

  jump() {
    this.tone(340, 0.16, 'sine', 0.12, 560);
  }

  land() {
    this.noiseBurst(0.12, 0.1, 420);
  }

  step() {
    this.noiseBurst(0.05, 0.028, 900);
  }

  glideOpen() {
    this.noiseBurst(0.35, 0.14, 1600);
    this.tone(520, 0.3, 'triangle', 0.08, 780);
  }

  shard(stepIndex) {
    // Pentatonic ladder: each shard in a streak rings a note higher.
    const scale = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.7, 1318.5];
    const freq = scale[Math.min(stepIndex, scale.length - 1)];
    this.tone(freq, 0.5, 'sine', 0.2);
    this.tone(freq * 2, 0.32, 'sine', 0.07);
  }

  questDone() {
    const notes = [392, 523.25, 659.25, 783.99];
    notes.forEach((n, i) => this.tone(n, 0.55, 'triangle', 0.16, null, i * 0.11));
  }

  gate() {
    this.tone(880, 0.22, 'square', 0.07);
    this.tone(1318.5, 0.34, 'square', 0.06, null, 0.09);
  }

  raceStart() {
    [440, 440, 880].forEach((n, i) => this.tone(n, 0.2, 'square', 0.09, null, i * 0.22));
  }

  raceFinish() {
    const notes = [523.25, 659.25, 783.99, 1046.5, 783.99, 1046.5];
    notes.forEach((n, i) => this.tone(n, 0.5, 'triangle', 0.15, null, i * 0.13));
  }

  turbo(blue) {
    this.noiseBurst(0.45, 0.16, blue ? 3200 : 2100);
    this.tone(blue ? 300 : 240, 0.45, 'sawtooth', 0.06, blue ? 980 : 720);
  }

  summon() {
    this.tone(196, 0.3, 'triangle', 0.16, 392);
    this.tone(587.33, 0.35, 'triangle', 0.12, null, 0.12);
  }

  uiClick() {
    this.tone(660, 0.08, 'sine', 0.08);
  }

  birdChirp() {
    const base = 2100 + Math.random() * 900;
    this.tone(base, 0.09, 'sine', 0.035, base * 1.25);
    this.tone(base * 1.1, 0.11, 'sine', 0.03, base * 0.9, 0.13);
  }

  // ---- round2: interaction + night + endgame synthesized layers ----
  resonance(step) {
    // Moonshard resonance: rising glassy arpeggio, brighter each link.
    const base = 659.25 * Math.pow(1.122, Math.min(step, 7));
    [1, 1.5, 2, 3].forEach((m, i) => this.tone(base * m, 0.7, 'sine', 0.13 - i * 0.02, null, i * 0.07));
    this.noiseBurst(0.25, 0.05, 4200);
  }
  resonanceBurst(step, boosted = false) {
    // Round5 activation moment: sub thump + rising chord + air sweep,
    // brighter and wider when the collect was boosted.
    const base = 523.25 * Math.pow(1.122, Math.min(step, 7));
    this.tone(98, 0.55, 'sine', 0.22, 49);
    [1, 1.5, 2, 3, 4].forEach((m, i) =>
      this.tone(base * m, 1.1, 'sine', (boosted ? 0.16 : 0.12) - i * 0.018, null, i * 0.055));
    this.noiseBurst(0.5, boosted ? 0.1 : 0.07, 5200);
    if (boosted) this.tone(base * 6, 0.8, 'triangle', 0.07, null, 0.28);
  }
  moonProximity(level) { // soft ping as you near an attuned shard
    this.tone(880 + level * 440, 0.18, 'sine', 0.03 + level * 0.05);
  }
  dialTurn() {
    this.noiseBurst(0.7, 0.1, 700);
    [220, 330, 440, 660].forEach((f, i) => this.tone(f, 0.5, 'triangle', 0.1, f * 1.5, i * 0.16));
  }
  dialogue() { this.tone(520 + Math.random() * 160, 0.09, 'triangle', 0.07, 640); }
  choice() { this.tone(784, 0.16, 'triangle', 0.1); this.tone(1046.5, 0.22, 'triangle', 0.09, null, 0.08); }
  windmillCreak() {
    this.tone(140, 0.8, 'sawtooth', 0.045, 210);
    this.noiseBurst(0.6, 0.07, 900);
    this.tone(196, 0.7, 'triangle', 0.08, 294, 0.25);
  }
  foghorn() { this.tone(98, 1.4, 'sawtooth', 0.14, 92); this.tone(147, 1.4, 'triangle', 0.1, 138); }
  balloonBell() { [1568, 2093, 1568].forEach((f, i) => this.tone(f, 0.4, 'sine', 0.09, null, i * 0.14)); }
  honk() { this.tone(392, 0.28, 'square', 0.09); this.tone(494, 0.28, 'square', 0.07); }
  crateThud() { this.noiseBurst(0.16, 0.16, 320); this.tone(90, 0.2, 'sine', 0.14, 55); }
  crystalChime() { [1046.5, 1318.5, 1568, 2093].forEach((f, i) => this.tone(f, 0.8, 'sine', 0.09, null, i * 0.09)); }
  shootingStar() { this.tone(1800, 0.7, 'sine', 0.05, 700); }
  auroraHum() { [261.6, 392, 523.25].forEach((f, i) => this.tone(f, 2.2, 'sine', 0.035, f * 1.01, i * 0.3)); }
  endingChord() { [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((f, i) => this.tone(f, 1.8, 'triangle', 0.11, null, i * 0.12)); }
  cricket() {
    for (let i = 0; i < 3; i++) this.tone(4200 + Math.random() * 400, 0.05, 'sine', 0.018, null, i * 0.09);
  }
  owl() { this.tone(392, 0.28, 'sine', 0.06, 349); this.tone(392, 0.4, 'sine', 0.055, 330, 0.38); }
  villageMurmur() { this.noiseBurst(0.8, 0.025, 500); this.tone(300 + Math.random() * 200, 0.2, 'triangle', 0.02); }

  // ---- round3: resonance anti-error + physics toys ----
  wrongShard() { // dull two-note 'not yet', clearly unlike the chime
    this.tone(196, 0.22, 'triangle', 0.14, 174);
    this.tone(147, 0.3, 'triangle', 0.12, 131, 0.13);
    this.noiseBurst(0.12, 0.05, 500);
  }
  padBounce(big = false) { // springy boing, pitch rises with launch
    this.tone(big ? 180 : 240, 0.42, 'sine', 0.2, big ? 880 : 720);
    this.tone(big ? 360 : 480, 0.3, 'triangle', 0.08, big ? 1320 : 1080, 0.05);
    this.noiseBurst(0.18, 0.07, 1400);
  }
  boostStrip() {
    this.noiseBurst(0.5, 0.18, 2600);
    this.tone(320, 0.45, 'sawtooth', 0.07, 1040);
  }
  boostRing() {
    [784, 1046.5, 1568].forEach((f, i) => this.tone(f, 0.4, 'sine', 0.12, null, i * 0.06));
    this.noiseBurst(0.35, 0.1, 3200);
  }
  landRing() { this.noiseBurst(0.16, 0.12, 700); this.tone(262, 0.25, 'triangle', 0.1, 392); }
  // ---- round8: mastery loop ----
  routeBonus() { [1046.5, 1318.5, 1760].forEach((f, i) => this.tone(f, 0.45, 'triangle', 0.12, null, i * 0.06)); this.noiseBurst(0.3, 0.08, 3600); }
  requestDone() { [659.25, 880, 1108.7, 1318.5].forEach((f, i) => this.tone(f, 0.6, 'sine', 0.11, null, i * 0.09)); }
  gust() { this.noiseBurst(1.1, 0.14, 1100); this.tone(196, 0.9, 'sine', 0.06, 392); }

  updateAmbient(dt, isDay, opts = {}) {
    if (!this.ctx || !this.enabled) return;
    this.ambientTimer -= dt;
    if (this.ambientTimer <= 0) {
      this.ambientTimer = 2.2 + Math.random() * 4.5;
      if (isDay && Math.random() < 0.75) this.birdChirp();
      if (!isDay) { // night layer: crickets + occasional owl
        if (Math.random() < 0.85) this.cricket();
        if (Math.random() < 0.22) this.owl();
      }
      if (opts.nearVillage && Math.random() < 0.4) this.villageMurmur();
      if (opts.aurora && Math.random() < 0.3) this.auroraHum();
    }
  }
}
