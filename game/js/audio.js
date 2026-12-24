// Dawnwind Valley — synthesized sound. No audio files: every chirp, chime
// and engine note is an oscillator shaped by a tiny envelope.

export class SoundKit {
  constructor() {
    this.ctx = null;
    this.enabled = true;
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
    this.master.gain.value = 0.5;
    this.master.connect(this.ctx.destination);
    this.startWind();
  }

  toggle() {
    this.enabled = !this.enabled;
    if (this.master) this.master.gain.value = this.enabled ? 0.5 : 0;
    return this.enabled;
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

  updateAmbient(dt, isDay) {
    if (!this.ctx || !this.enabled) return;
    this.ambientTimer -= dt;
    if (this.ambientTimer <= 0) {
      this.ambientTimer = 2.5 + Math.random() * 5;
      if (isDay && Math.random() < 0.75) this.birdChirp();
    }
  }
}
