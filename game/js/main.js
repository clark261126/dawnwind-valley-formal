// Dawnwind Valley — game logic.
// Third-person exploration: quest chain, glider + thermals, drift rover,
// Grand Prix gates, combo scoring, day/night cycle, minimap. Rendering is
// the tiny WebGL layer in gl.js; the valley itself is built in world.js.

import { Renderer, MeshBuilder } from './gl.js';
import {
  clamp, lerp, smoothstep, damp, angleDamp, makeRng, hex, mixColor,
  composeMatrix, forwardFromYawPitch, dist2d, TAU,
} from './math.js';
import {
  PALETTE, LANDMARKS, THERMALS, GATES, SHARDS, MOON_SHARDS, LAKE, VILLAGE, SPAWN, WATER_Y,
  groundHeight, buildStaticWorld, playerParts, elderMesh, roverParts,
  balloonMesh, cloudMesh, shardMesh, moonShardMesh, mirrorCrystalMesh, gateMesh,
  windmillBlades, discMesh, beaconBeamMesh,
} from './world.js';
import { SoundKit } from './audio.js';

const $ = (id) => document.getElementById(id);
const canvas = $('scene');
const renderer = new Renderer(canvas);
const gl = renderer.gl;
const sound = new SoundKit();
const rng = makeRng(777001);

// --------------------------------------------------------------------- meshes

const staticMesh = buildStaticWorld().build(gl);
const parts = playerParts();
const playerMesh = {};
for (const key of Object.keys(parts)) playerMesh[key] = parts[key].build(gl);
const elderGl = elderMesh().build(gl);
const rover = roverParts();
const roverBodyGl = rover.body.build(gl);
const roverWheelGl = rover.wheel.build(gl);
const shardGl = shardMesh().build(gl);
const moonShardGl = moonShardMesh().build(gl);
const crystalGl = mirrorCrystalMesh().build(gl);
const gateNextGl = gateMesh(PALETTE.gold, 0.95).build(gl);
const gateIdleGl = gateMesh(hex(0x3fa8a0), 0.35).build(gl);
const bladesGl = windmillBlades().build(gl);
const beamGl = beaconBeamMesh().build(gl);
const sunGl = discMesh(26, hex(0xffe9a8), 1.6).build(gl);
const moonGl = discMesh(22, hex(0xe8eef8), 1.1).build(gl);
const shadowGl = discMesh(1, hex(0x10222e), 0).build(gl);
const markerGl = (() => {
  const t = new MeshBuilder();
  t.octahedron(0, 0, 0, 0.55, 1.6, PALETTE.gold, 1.25);
  t.ring(0, -1.5, 0, 1.5, 1.85, 22, PALETTE.gold, 0.8);
  return t.build(gl);
})();

// Balloon 1 phase/height tuned so a whole balloon sits in the upper
// third of the spawn frame, clear of the compass, at load (t = 0).
const balloons = [
  { mesh: balloonMesh(hex(0xe0643a), PALETTE.cream).build(gl), cx: -60, cz: -70, r: 55, h: 56, speed: 0.021, phase: -0.78 },
  { mesh: balloonMesh(hex(0x3a8a8c), hex(0xf2c14e)).build(gl), cx: 55, cz: -20, r: 70, h: 74, speed: -0.016, phase: 2.4 },
  { mesh: balloonMesh(hex(0x9a5fc0), PALETTE.cream).build(gl), cx: 0, cz: 60, r: 85, h: 84, speed: 0.012, phase: 4.4 },
];
const clouds = [];
for (let i = 0; i < 11; i++) {
  clouds.push({
    mesh: cloudMesh(rng).build(gl),
    x: (rng() - 0.5) * 520,
    y: 96 + rng() * 36,
    z: (rng() - 0.5) * 520,
    scale: 1.6 + rng() * 2.2,
    drift: 0.7 + rng() * 0.9,
  });
}

// Gradient sky dome, rebuilt when the time-of-day bucket changes.
let skyMesh = null;
let skyBucket = -1;
function buildSkyDome(top, horizon) {
  const b = new MeshBuilder();
  const rings = 9;
  const segs = 20;
  const radius = 720;
  const pt = (ring, seg) => {
    const phi = (ring / rings) * Math.PI;
    const theta = (seg / segs) * TAU;
    return [
      radius * Math.sin(phi) * Math.cos(theta),
      radius * Math.cos(phi) - 30,
      radius * Math.sin(phi) * Math.sin(theta),
    ];
  };
  const colAt = (ring) => {
    const t = clamp(1 - ring / rings, 0, 1);
    return mixColor(horizon, top, Math.pow(t, 0.72));
  };
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < segs; s++) {
      const a = pt(r, s);
      const bPt = pt(r, s + 1);
      const c = pt(r + 1, s + 1);
      const d = pt(r + 1, s);
      const ca = colAt(r);
      const cc = colAt(r + 1);
      // Winding flipped: we view the dome from inside.
      const push = (p, col) => {
        b.pos.push(p[0], p[1], p[2]);
        b.nor.push(0, 1, 0);
        b.col.push(col[0], col[1], col[2], 0);
      };
      push(a, ca); push(c, cc); push(bPt, ca);
      push(a, ca); push(d, cc); push(c, cc);
    }
  }
  if (skyMesh) renderer.disposeMesh(skyMesh);
  skyMesh = b.build(gl);
}

// ---------------------------------------------------------------------- state

const state = {
  time: 0,
  timeOfDay: 0.35,
  day: 1,
  paused: false,
  helpOpen: false,
  mapOpen: false,
  hudHidden: false,
  aerial: false,
  perfOpen: false,
  debugOpen: false,
  score: 0,
  questIndex: 0,
  shardsTaken: new Set(),
  moonTaken: new Set(),
  nightAmt: 0,
  ended: false,
  endOpen: false,
  completions: 0,
  shardChain: 0,
  combo: 0,
  comboTimer: 0,
  comboLabel: '',
  toastTimer: 0,
  fps: 60,
  frameMs: 16,
};

const player = {
  pos: [SPAWN.x, groundHeight(SPAWN.x, SPAWN.z), SPAWN.z],
  velY: 0,
  heading: Math.PI,
  speed2d: 0,
  grounded: true,
  gliding: false,
  glideSpeed: 0,
  runPhase: 0,
  squash: 0,
  coyote: 0,
  jumpBuffer: 0,
  airTime: 0,
  stepAcc: 0,
};

const roverState = {
  active: false,
  pos: [15, groundHeight(15, 45), 45],
  velY: 0,
  heading: Math.PI,
  speed: 0,
  steer: 0,
  wheelSpin: 0,
  driftCharge: 0,
  drifting: false,
  slip: 0,
  turboTimer: 0,
  nitro: 1,
  suspY: 0,
  suspVel: 0,
  grounded: true,
  airTime: 0,
};

const race = {
  active: false,
  gateIndex: 0,
  startAt: 0,
  elapsed: 0,
  best: Number(localStorage.getItem('dawnwind-best') || 0),
};

// Spawn framing: yaw ~north so lighthouse (NW), bay (N) and snow peak
// (NE) share the first frame; gentler pitch lifts the horizon and cuts
// the empty foreground slope; slightly longer distance for depth.
const camera = {
  yaw: 0.02,
  pitch: -0.14,
  dist: 14,
  fov: 1.02,
  shake: 0,
  pos: [0, 20, 80],
};

const keys = new Set();
let interactQueued = false;

// ------------------------------------------------------------------ particles

const particles = [];
function spawnParticles(x, y, z, count, color, opts = {}) {
  const speed = opts.speed ?? 3.2;
  const life = opts.life ?? 0.8;
  const size = opts.size ?? 0.55;
  const up = opts.up ?? 2.2;
  const gravity = opts.gravity ?? -4.5;
  for (let i = 0; i < count; i++) {
    const a = rng() * TAU;
    const r = (0.25 + rng() * 0.75) * speed;
    particles.push({
      x, y, z,
      vx: Math.cos(a) * r + (opts.vx ?? 0),
      vy: up * (0.4 + rng() * 0.9),
      vz: Math.sin(a) * r + (opts.vz ?? 0),
      life: life * (0.6 + rng() * 0.7),
      maxLife: life,
      color,
      size: size * (0.7 + rng() * 0.7),
      gravity,
    });
  }
  if (particles.length > 2600) particles.splice(0, particles.length - 2600);
}

function updateParticles(dt) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.life -= dt;
    if (p.life <= 0) {
      particles.splice(i, 1);
      continue;
    }
    p.vy += p.gravity * dt;
    const drag = Math.exp(-1.6 * dt);
    p.vx *= drag;
    p.vz *= drag;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.z += p.vz * dt;
  }
}

function particleBuffer() {
  const out = new Float32Array(particles.length * 8);
  particles.forEach((p, i) => {
    const o = i * 8;
    const fade = clamp(p.life / p.maxLife, 0, 1);
    out[o] = p.x;
    out[o + 1] = p.y;
    out[o + 2] = p.z;
    out[o + 3] = p.color[0];
    out[o + 4] = p.color[1];
    out[o + 5] = p.color[2];
    out[o + 6] = fade * 0.9;
    out[o + 7] = p.size;
  });
  return out;
}

// Fixed star field directions, re-centred on the camera every frame.
const starDirs = [];
for (let i = 0; i < 420; i++) {
  const a = rng() * TAU;
  const y = 0.06 + rng() * 0.94;
  const r = Math.sqrt(1 - y * y);
  starDirs.push([Math.cos(a) * r, y, Math.sin(a) * r, 0.5 + rng()]);
}

// ---------------------------------------------------------------- environment

// Keyframes: [time, skyTop, horizon/fog, sun, skyAmbient, groundAmbient, sunI]
const ENV_KEYS = [
  [0.00, hex(0x101c38), hex(0x27354f), hex(0x8fa8cc), hex(0x33415e), hex(0x1e2a33), 0.16],
  [0.22, hex(0x2c3a5e), hex(0x8a7a8c), hex(0xd9a37a), hex(0x4a5570), hex(0x2c3438), 0.3],
  [0.30, hex(0x5f9fd8), hex(0xf2cf9e), hex(0xffd9a0), hex(0x7d94b8), hex(0x4a5a48), 0.85],
  [0.38, hex(0x4a9fe0), hex(0xcfe4ee), hex(0xfff0d0), hex(0x8fb0cc), hex(0x55684e), 1.0],
  [0.55, hex(0x3f97dd), hex(0xd6ecf4), hex(0xfff6e0), hex(0x93b6d4), hex(0x5a7052), 1.05],
  [0.70, hex(0x4a8fd0), hex(0xf0d9a8), hex(0xffe0ae), hex(0x84a2c2), hex(0x55604c), 0.92],
  [0.78, hex(0x5a6ab0), hex(0xf2995c), hex(0xff9a52), hex(0x6a7098), hex(0x46464a), 0.62],
  [0.85, hex(0x232c52), hex(0x6a5a78), hex(0xc98a7a), hex(0x3d4666), hex(0x272f36), 0.26],
  [0.94, hex(0x101c38), hex(0x27354f), hex(0x8fa8cc), hex(0x33415e), hex(0x1e2a33), 0.16],
  [1.00, hex(0x101c38), hex(0x27354f), hex(0x8fa8cc), hex(0x33415e), hex(0x1e2a33), 0.16],
];

function environmentAt(t) {
  let i = 0;
  while (i < ENV_KEYS.length - 2 && ENV_KEYS[i + 1][0] < t) i++;
  const a = ENV_KEYS[i];
  const b = ENV_KEYS[i + 1];
  const f = clamp((t - a[0]) / Math.max(b[0] - a[0], 1e-5), 0, 1);
  const mix = (ca, cb) => mixColor(ca, cb, f);
  // Sun travels east -> west, dipping below the horizon at night.
  const sunAngle = (t - 0.25) * TAU;
  const elevation = Math.sin(sunAngle);
  const azimuth = Math.cos(sunAngle);
  const sunDir = normalize3([azimuth * 0.82, Math.max(elevation, -0.55), -0.42]);
  const night = smoothstep(0.06, -0.14, elevation);
  return {
    skyTop: mix(a[1], b[1]),
    fogColor: mix(a[2], b[2]),
    sunColor: scaleRgb(mix(a[3], b[3]), lerp(a[6], b[6], f) * 0.64),
    skyAmbient: scaleRgb(mix(a[4], b[4]), 0.55),
    groundAmbient: scaleRgb(mix(a[5], b[5]), 0.55),
    sunDir,
    elevation,
    night,
    // Stronger aerial perspective: distant layers pale toward the
    // horizon colour instead of competing with the foreground.
    fogDensity: lerp(0.00205, 0.0029, night),
  };
}

function normalize3(v) {
  const len = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function scaleRgb(c, k) {
  return [c[0] * k, c[1] * k, c[2] * k];
}

const TIME_PRESETS = [
  { t: 0.35, label: 'Crisp morning' },
  { t: 0.55, label: 'Bright noon' },
  { t: 0.755, label: 'Golden sunset' },
  { t: 0.96, label: 'Starlit night' },
];
let presetIndex = 0;

function phaseName(t) {
  if (t < 0.24 || t > 0.88) return 'Night';
  if (t < 0.34) return 'Dawn';
  if (t < 0.46) return 'Morning';
  if (t < 0.62) return 'Midday';
  if (t < 0.74) return 'Afternoon';
  if (t < 0.82) return 'Sunset';
  return 'Dusk';
}

// ----------------------------------------------------------------------- HUD

const el = {
  hud: $('hud'),
  place: $('placeName'),
  clock: $('clockLine'),
  shards: $('shardCount'),
  moon: $('moonCount'),
  landmarks: $('landmarkCount'),
  score: $('scoreVal'),
  mode: $('modePill'),
  questText: $('questText'),
  questDist: $('questDist'),
  questPips: $('questPips'),
  toast: $('toast'),
  prompt: $('prompt'),
  combo: $('comboPill'),
  raceCard: $('raceCard'),
  raceTime: $('raceTime'),
  raceGate: $('raceGate'),
  speedo: $('speedo'),
  speedVal: $('speedVal'),
  nitroFill: $('nitroFill'),
  driftLabel: $('driftLabel'),
  compassStrip: $('compassStrip'),
  perf: $('perfCard'),
  debug: $('debugCard'),
  minimap: $('minimap'),
  bigmap: $('bigmap'),
  endOverlay: $('endOverlay'),
  endStats: $('endStats'),
};

{
  const labels = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  let html = '';
  for (let rep = 0; rep < 3; rep++) {
    for (const label of labels) {
      html += `<span class="${label === 'N' ? 'north' : ''}">${label}</span>`;
    }
  }
  el.compassStrip.innerHTML = html;
  el.questPips.innerHTML = LANDMARKS.map(() => '<div class="pip"></div>').join('');
}

// ------------------------------------------------------------- endgame

function valleyComplete() {
  return state.questIndex >= LANDMARKS.length
    && state.shardsTaken.size >= SHARDS.length
    && state.moonTaken.size >= MOON_SHARDS.length;
}

function remainingSummary() {
  const parts = [];
  if (state.questIndex < LANDMARKS.length) parts.push('the quest chain');
  const shardsLeft = SHARDS.length - state.shardsTaken.size;
  if (shardsLeft > 0) parts.push(`${shardsLeft} star shard${shardsLeft === 1 ? '' : 's'}`);
  const moonLeft = MOON_SHARDS.length - state.moonTaken.size;
  if (moonLeft > 0) parts.push(`${moonLeft} moon shard${moonLeft === 1 ? '' : 's'} (night)`);
  return parts.join(' · ');
}

function checkEndgame() {
  if (state.ended || !valleyComplete()) return;
  state.ended = true;
  state.completions++;
  state.score += 1500;
  sound.raceFinish();
  const focus = focusPos();
  for (let i = 0; i < 5; i++) {
    spawnParticles(
      focus[0] + (rng() - 0.5) * 14, focus[1] + 5 + rng() * 4,
      focus[2] + (rng() - 0.5) * 14,
      42, [PALETTE.gold, hex(0x8fd4e8), hex(0xf26d9d)][i % 3],
      { speed: 4.2, up: 3.4, life: 1.5, size: 0.7 },
    );
  }
  el.endStats.innerHTML =
    `◆ ${state.score} pts · Day ${state.day}` +
    (race.best ? `<br>Grand Prix best ${formatTime(race.best)}` : '') +
    (state.completions > 1 ? `<br>Valley completed ×${state.completions}` : '');
  state.endOpen = true;
  el.endOverlay.classList.add('show');
}

function closeEndgame() {
  state.endOpen = false;
  el.endOverlay.classList.remove('show');
}

function newGamePlus() {
  closeEndgame();
  state.questIndex = 0;
  state.shardsTaken.clear();
  state.moonTaken.clear();
  state.ended = false;
  toast('New Game+ — the valley wind rises again. Elder Rowan is waiting.', 5);
  sound.questDone();
}

$('endContinue').addEventListener('click', () => {
  closeEndgame();
  toast('Free roam, champion. The Grand Prix gates still call (G).', 4);
});
$('endRace').addEventListener('click', () => {
  closeEndgame();
  if (!race.active) toggleRace();
});
$('endNewGame').addEventListener('click', newGamePlus);

function toast(message, seconds = 3.6) {
  el.toast.textContent = message;
  el.toast.classList.add('show');
  state.toastTimer = seconds;
}

function awardCombo(points, label) {
  if (state.comboTimer > 0) state.combo = Math.min(state.combo + 1, 5);
  else state.combo = 1;
  state.comboTimer = 5.5;
  state.comboLabel = label;
  const gained = points * state.combo;
  state.score += gained;
  el.combo.textContent = state.combo > 1
    ? `${label} +${gained} · COMBO ×${state.combo}`
    : `${label} +${gained}`;
  el.combo.classList.add('show');
}

function formatTime(seconds) {
  const m = Math.floor(seconds / 60);
  const s = seconds - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

const REGIONS = [
  { name: 'Dawnwind Village', x: VILLAGE.x, z: VILLAGE.z, r: 34 },
  { name: 'Mirror Lake', x: LAKE.x, z: LAKE.z, r: 36 },
  { name: 'Windmill Hill', x: -40, z: 12, r: 30 },
  { name: 'Starspire Hill', x: 78, z: -56, r: 36 },
  { name: 'Mistwood', x: 66, z: 60, r: 48 },
  { name: 'Obsidian Crest', x: 30, z: -116, r: 36 },
  { name: 'Lighthouse Point', x: -98, z: -96, r: 34 },
  { name: 'The Bay', x: -30, z: -140, r: 60 },
  { name: 'Snowpeak', x: 118, z: -118, r: 55 },
  { name: 'Moonfall Terrace', x: -128, z: -52, r: 30 },
];

function placeNameAt(x, z) {
  let best = null;
  let bestD = 1e9;
  for (const region of REGIONS) {
    const d = dist2d(x, z, region.x, region.z);
    if (d < region.r && d < bestD) {
      best = region;
      bestD = d;
    }
  }
  return best ? best.name : 'Dawnwind Valley';
}

// Pre-rendered parchment maps: terrain tinted by height, water in blue.
function renderMapBase(size) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  const cell = 4;
  for (let py = 0; py < size; py += cell) {
    for (let px = 0; px < size; px += cell) {
      const wx = (px / size - 0.5) * 460;
      const wz = (py / size - 0.5) * 460;
      const h = groundHeight(wx, wz);
      let fill;
      if (h < WATER_Y + 0.3) fill = '#3f8fb8';
      else if (dist2d(wx, wz, LAKE.x, LAKE.z) < LAKE.radius && h < LAKE.waterY + 0.4) fill = '#4aa8c8';
      else if (h > 42) fill = '#eef2f6';
      else if (h > 28) fill = '#9aa0ae';
      else if (h > 17) fill = '#7cb45e';
      else if (h > 3) fill = '#8fce62';
      else fill = '#e8d29a';
      ctx.fillStyle = fill;
      ctx.fillRect(px, py, cell, cell);
    }
  }
  return c;
}
const minimapBase = renderMapBase(156);
const bigmapBase = renderMapBase(520);

function drawMap(canvasEl, base, labelled) {
  const ctx = canvasEl.getContext('2d');
  const size = canvasEl.width;
  ctx.drawImage(base, 0, 0);
  const toPx = (wx, wz) => [(wx / 460 + 0.5) * size, (wz / 460 + 0.5) * size];

  // shards still waiting
  ctx.fillStyle = '#f2b63c';
  SHARDS.forEach((s, i) => {
    if (state.shardsTaken.has(i)) return;
    const [px, py] = toPx(s.x, s.z);
    ctx.beginPath();
    ctx.arc(px, py, labelled ? 3.4 : 2.2, 0, TAU);
    ctx.fill();
  });
  // moon shards only show on the map after dark
  if (state.nightAmt > 0.4) {
    ctx.fillStyle = '#bfe8ff';
    MOON_SHARDS.forEach((s, i) => {
      if (state.moonTaken.has(i)) return;
      const [px, py] = toPx(s.x, s.z);
      ctx.beginPath();
      ctx.arc(px, py, labelled ? 3.2 : 2.1, 0, TAU);
      ctx.fill();
    });
  }
  // gates during a race
  if (race.active) {
    GATES.forEach((g, i) => {
      const [px, py] = toPx(g.x, g.z);
      ctx.fillStyle = i === race.gateIndex ? '#e0643a' : 'rgba(46,140,140,0.75)';
      ctx.beginPath();
      ctx.arc(px, py, labelled ? 5 : 3.2, 0, TAU);
      ctx.fill();
    });
  }
  // landmarks
  ctx.font = `700 ${labelled ? 12 : 9}px sans-serif`;
  LANDMARKS.slice(1, 5).forEach((lm, i) => {
    const [px, py] = toPx(lm.x, lm.z);
    const isQuest = state.questIndex === i + 1;
    ctx.fillStyle = isQuest ? '#e0643a' : '#17303c';
    ctx.beginPath();
    ctx.arc(px, py, labelled ? 4.5 : 3, 0, TAU);
    ctx.fill();
    if (labelled) {
      ctx.fillStyle = '#17303c';
      ctx.fillText(lm.name, px + 7, py + 4);
    }
  });
  // quest star
  const quest = LANDMARKS[state.questIndex];
  if (quest) {
    const [px, py] = toPx(quest.x, quest.z);
    ctx.fillStyle = '#f2b63c';
    ctx.strokeStyle = '#17303c';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + (i / 10) * TAU;
      const r = i % 2 === 0 ? (labelled ? 10 : 7) : (labelled ? 4.5 : 3.2);
      const sx = px + Math.cos(a) * r;
      const sy = py + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
  // player arrow
  const focus = roverState.active ? roverState : player;
  const [px, py] = toPx(focus.pos[0], focus.pos[2]);
  const heading = roverState.active ? roverState.heading : player.heading;
  ctx.save();
  ctx.translate(px, py);
  ctx.rotate(Math.atan2(Math.sin(heading), -Math.cos(heading)) + Math.PI);
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#17303c';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(0, labelled ? -9 : -7);
  ctx.lineTo(labelled ? 6 : 4.5, labelled ? 7 : 5.5);
  ctx.lineTo(0, labelled ? 3.5 : 2.5);
  ctx.lineTo(labelled ? -6 : -4.5, labelled ? 7 : 5.5);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
  // north tick
  ctx.fillStyle = '#e0643a';
  ctx.font = `900 ${labelled ? 15 : 11}px sans-serif`;
  ctx.fillText('N', size - (labelled ? 22 : 15), labelled ? 20 : 14);
}

// ---------------------------------------------------------------------- input

window.addEventListener('keydown', (e) => {
  if (e.repeat) return;
  keys.add(e.code);
  sound.unlock();
  switch (e.code) {
    case 'Space':
      e.preventDefault();
      player.jumpBuffer = 0.14;
      break;
    case 'KeyE':
      interactQueued = true;
      break;
    case 'KeyR':
      toggleRover();
      break;
    case 'KeyG':
      toggleRace();
      break;
    case 'KeyT':
      presetIndex = (presetIndex + 1) % TIME_PRESETS.length;
      state.timeOfDay = TIME_PRESETS[presetIndex].t;
      toast(`☀ ${TIME_PRESETS[presetIndex].label}`);
      sound.uiClick();
      break;
    case 'KeyC':
      state.aerial = !state.aerial;
      toast(state.aerial ? 'Aerial camera — press C to return' : 'Ground camera');
      break;
    case 'KeyU':
      state.hudHidden = !state.hudHidden;
      el.hud.classList.toggle('hidden', state.hudHidden);
      break;
    case 'KeyM':
      state.mapOpen = !state.mapOpen;
      $('mapOverlay').classList.toggle('show', state.mapOpen);
      if (state.mapOpen) drawMap(el.bigmap, bigmapBase, true);
      break;
    case 'KeyH':
      state.helpOpen = !state.helpOpen;
      $('helpOverlay').classList.toggle('show', state.helpOpen);
      break;
    case 'KeyP':
      state.perfOpen = !state.perfOpen;
      el.perf.classList.toggle('show', state.perfOpen);
      break;
    case 'KeyB':
      state.debugOpen = !state.debugOpen;
      el.debug.classList.toggle('show', state.debugOpen);
      break;
    case 'KeyV': {
      const on = sound.toggle();
      toast(on ? 'Sound on' : 'Sound off');
      break;
    }
    case 'Escape':
      if (state.endOpen) {
        closeEndgame();
      } else if (state.helpOpen || state.mapOpen) {
        state.helpOpen = false;
        state.mapOpen = false;
        $('helpOverlay').classList.remove('show');
        $('mapOverlay').classList.remove('show');
      } else {
        state.paused = !state.paused;
        $('pauseOverlay').classList.toggle('show', state.paused);
      }
      break;
    default:
      break;
  }
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => keys.clear());

let dragging = false;
let lastMouse = [0, 0];
canvas.addEventListener('mousedown', (e) => {
  dragging = true;
  lastMouse = [e.clientX, e.clientY];
  sound.unlock();
});
window.addEventListener('mouseup', () => { dragging = false; });
window.addEventListener('mousemove', (e) => {
  const locked = document.pointerLockElement === canvas;
  if (!locked && !dragging) return;
  const dx = locked ? e.movementX : e.clientX - lastMouse[0];
  const dy = locked ? e.movementY : e.clientY - lastMouse[1];
  lastMouse = [e.clientX, e.clientY];
  camera.yaw -= dx * 0.0032;
  camera.pitch = clamp(camera.pitch - dy * 0.0028, -1.25, 0.85);
});
canvas.addEventListener('dblclick', () => {
  if (document.pointerLockElement !== canvas) canvas.requestPointerLock?.();
});
canvas.addEventListener('wheel', (e) => {
  camera.dist = clamp(camera.dist + Math.sign(e.deltaY) * 1.4, 6, 17);
}, { passive: true });
canvas.addEventListener('touchstart', (e) => {
  const t = e.touches[0];
  lastMouse = [t.clientX, t.clientY];
  sound.unlock();
}, { passive: true });
canvas.addEventListener('touchmove', (e) => {
  const t = e.touches[0];
  camera.yaw -= (t.clientX - lastMouse[0]) * 0.006;
  camera.pitch = clamp(camera.pitch - (t.clientY - lastMouse[1]) * 0.005, -1.25, 0.85);
  lastMouse = [t.clientX, t.clientY];
}, { passive: true });

function inputAxes() {
  let x = 0;
  let z = 0;
  if (keys.has('KeyW') || keys.has('ArrowUp')) z += 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) z -= 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) x -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) x += 1;
  return { x, z };
}

const sprinting = () => keys.has('ShiftLeft') || keys.has('ShiftRight');
const spaceHeld = () => keys.has('Space');

// ------------------------------------------------------------------- gameplay

function focusPos() {
  return roverState.active ? roverState.pos : player.pos;
}

function toggleRover() {
  if (roverState.active) {
    roverState.active = false;
    const side = [Math.cos(roverState.heading), -Math.sin(roverState.heading)];
    player.pos = [
      roverState.pos[0] + side[0] * 2.2,
      roverState.pos[1] + 0.4,
      roverState.pos[2] + side[1] * 2.2,
    ];
    player.velY = 0;
    sound.setEngine(false, 0);
    toast('You hop out of the rover.');
    return;
  }
  // Summon: the rover trundles in beside you, already facing your view.
  const fwd = forwardFromYawPitch(camera.yaw, 0);
  roverState.pos = [
    player.pos[0] + fwd[0] * 3.4,
    0,
    player.pos[2] + fwd[2] * 3.4,
  ];
  roverState.pos[1] = groundHeight(roverState.pos[0], roverState.pos[2]) + 0.2;
  roverState.heading = Math.atan2(fwd[0], fwd[2]);
  roverState.speed = 0;
  roverState.active = true;
  player.gliding = false;
  spawnParticles(roverState.pos[0], roverState.pos[1] + 0.6, roverState.pos[2],
    26, hex(0xf2c14e), { speed: 2.6, up: 2.6, life: 0.7 });
  sound.summon();
  toast('Rover ready! W/S drive · Space drift · Shift nitro');
}

function toggleRace() {
  if (race.active) {
    race.active = false;
    el.raceCard.classList.remove('show');
    toast('Grand Prix abandoned. The gates forgive you.');
    return;
  }
  race.active = true;
  race.gateIndex = 0;
  race.elapsed = 0;
  race.startAt = state.time;
  el.raceCard.classList.add('show');
  sound.raceStart();
  toast('Grand Prix! Chase the gold gates — 8 to the finish.');
}

function finishRace() {
  race.active = false;
  el.raceCard.classList.remove('show');
  const t = race.elapsed;
  const medal = t < 46 ? '🥇 Gold' : t < 62 ? '🥈 Silver' : t < 80 ? '🥉 Bronze' : '🏁 Finished';
  let bestNote = '';
  if (!race.best || t < race.best) {
    race.best = t;
    localStorage.setItem('dawnwind-best', String(t));
    bestNote = ' New personal best!';
  }
  awardCombo(300, 'GRAND PRIX');
  sound.raceFinish();
  toast(`${medal} — ${formatTime(t)}.${bestNote}`, 5);
}

function completeQuestStep() {
  const step = LANDMARKS[state.questIndex];
  if (!step) return;
  toast(step.done, 5);
  sound.questDone();
  spawnParticles(step.x, groundHeight(step.x, step.z) + 2.4, step.z,
    60, PALETTE.gold, { speed: 4.2, up: 4.4, life: 1.2, size: 0.65 });
  awardCombo(200, step.name.toUpperCase());
  state.questIndex = Math.min(state.questIndex + 1, LANDMARKS.length);
  if (state.questIndex >= LANDMARKS.length) {
    state.score += 1000;
    if (!valleyComplete()) {
      toast(`Quest chain complete! Still to gather: ${remainingSummary()}.`, 6);
    }
  }
  checkEndgame();
}

function updatePlayer(dt) {
  const axes = inputAxes();
  const groundY = groundHeight(player.pos[0], player.pos[2]);
  const feetY = player.pos[1];
  player.coyote = player.grounded ? 0.12 : Math.max(0, player.coyote - dt);
  player.jumpBuffer = Math.max(0, player.jumpBuffer - dt);

  const wantGlide = !player.grounded && spaceHeld() && player.velY < 2.5 && player.airTime > 0.22;
  if (wantGlide && !player.gliding) {
    player.gliding = true;
    player.glideSpeed = Math.max(player.glideSpeed, 11);
    sound.glideOpen();
  }
  if (!spaceHeld()) player.gliding = false;

  if (player.gliding) {
    // Steering: A/D bank the wing, otherwise settle toward the camera.
    const turn = -axes.x * 1.15 * dt;
    player.heading += turn;
    if (axes.x === 0) {
      const camHeading = Math.atan2(
        forwardFromYawPitch(camera.yaw, 0)[0],
        forwardFromYawPitch(camera.yaw, 0)[2],
      );
      player.heading = angleDamp(player.heading, camHeading, 0.7, dt);
    }
    // W dives for speed, S flares to climb on stored speed.
    const dive = axes.z;
    player.glideSpeed = clamp(player.glideSpeed + dive * 9 * dt - (player.glideSpeed - 12.5) * 0.35 * dt, 8, 30);
    let sink = -2.1 - Math.max(0, dive) * 3.4;
    if (dive < 0 && player.glideSpeed > 16) sink += 3.4;
    // Thermals: pale rings mark rising air.
    for (const th of THERMALS) {
      const d = dist2d(player.pos[0], player.pos[2], th.x, th.z);
      const baseY = groundHeight(th.x, th.z);
      if (d < th.radius && feetY < baseY + th.top) {
        sink = Math.max(sink, 6.8 * (1 - d / th.radius) + 1.5);
        if (rng() < dt * 22) {
          spawnParticles(
            player.pos[0] + (rng() - 0.5) * 5, feetY - 2, player.pos[2] + (rng() - 0.5) * 5,
            1, hex(0xbfeef2), { speed: 0.4, up: 5.5, life: 1.1, gravity: 2.5, size: 0.5 },
          );
        }
        if (!player.inThermal) {
          player.inThermal = true;
          awardCombo(60, 'THERMAL');
        }
      }
    }
    if (sink < 3) player.inThermal = false;
    player.velY = damp(player.velY, sink, 2.6, dt);
    const dir = [Math.sin(player.heading), Math.cos(player.heading)];
    player.pos[0] += dir[0] * player.glideSpeed * dt;
    player.pos[2] += dir[1] * player.glideSpeed * dt;
    player.pos[1] += player.velY * dt;
    player.speed2d = player.glideSpeed;
    sound.setWind(clamp(player.glideSpeed / 30, 0.2, 1));
  } else {
    // On foot: camera-relative movement with snappy ground smoothing.
    const fwd = forwardFromYawPitch(camera.yaw, 0);
    const right = [-fwd[2], fwd[0]];
    let mx = fwd[0] * axes.z + right[0] * axes.x;
    let mz = fwd[2] * axes.z + right[1] * axes.x;
    const mLen = Math.hypot(mx, mz);
    if (mLen > 0.01) {
      mx /= mLen;
      mz /= mLen;
      const targetHeading = Math.atan2(mx, mz);
      player.heading = angleDamp(player.heading, targetHeading, 11, dt);
    }
    const maxSpeed = sprinting() ? 10.5 : 6.2;
    const targetSpeed = mLen > 0.01 ? maxSpeed : 0;
    player.speed2d = damp(player.speed2d, targetSpeed, player.grounded ? 9 : 1.6, dt);
    const dir = [Math.sin(player.heading), Math.cos(player.heading)];
    if (player.grounded || mLen > 0.01) {
      player.pos[0] += dir[0] * player.speed2d * dt * (mLen > 0.01 || !player.grounded ? 1 : 0);
      player.pos[2] += dir[1] * player.speed2d * dt * (mLen > 0.01 || !player.grounded ? 1 : 0);
    }

    if (player.jumpBuffer > 0 && player.coyote > 0) {
      player.velY = 8.6;
      player.grounded = false;
      player.jumpBuffer = 0;
      player.coyote = 0;
      player.squash = -0.35;
      sound.jump();
      spawnParticles(player.pos[0], feetY + 0.15, player.pos[2], 8,
        hex(0xd9c49a), { speed: 1.6, up: 0.8, life: 0.45, size: 0.4 });
    }
    player.velY -= 21 * dt;
    player.pos[1] += player.velY * dt;
    sound.setWind(0.12);
  }

  // Keep the traveller inside the valley bowl.
  const r = Math.hypot(player.pos[0], player.pos[2]);
  if (r > 235) {
    player.pos[0] *= 235 / r;
    player.pos[2] *= 235 / r;
  }

  const newGround = groundHeight(player.pos[0], player.pos[2]);
  const floorY = Math.max(newGround, WATER_Y - 0.4);
  if (player.pos[1] <= floorY) {
    if (!player.grounded && player.velY < -6) {
      player.squash = 0.4;
      sound.land();
      spawnParticles(player.pos[0], floorY + 0.2, player.pos[2], 14,
        hex(0xd9c49a), { speed: 2.4, up: 1.1, life: 0.55, size: 0.45 });
      if (player.airTime > 1.15) awardCombo(50, 'BIG AIR');
    }
    player.pos[1] = floorY;
    player.velY = 0;
    player.grounded = true;
    player.gliding = false;
    player.airTime = 0;
  } else {
    player.grounded = false;
    player.airTime += dt;
  }
  void groundY;

  // Run cycle + footsteps + squash recovery.
  if (player.grounded && player.speed2d > 0.6) {
    player.runPhase += dt * player.speed2d * 1.55;
    player.stepAcc += player.speed2d * dt;
    if (player.stepAcc > 2.6) {
      player.stepAcc = 0;
      sound.step();
    }
  }
  player.squash = damp(player.squash, 0, 9, dt);
}

function updateRover(dt) {
  const axes = inputAxes();
  const r = roverState;
  const groundY = groundHeight(r.pos[0], r.pos[2]);

  const nitroOn = sprinting() && r.nitro > 0.02 && axes.z > 0;
  if (nitroOn) {
    r.nitro = Math.max(0, r.nitro - dt * 0.32);
    spawnParticles(
      r.pos[0] - Math.sin(r.heading) * 1.9, r.pos[1] + 0.55,
      r.pos[2] - Math.cos(r.heading) * 1.9,
      2, hex(0x57c8e8), { speed: 0.7, up: 0.4, life: 0.4, gravity: 0, size: 0.7 },
    );
  } else {
    r.nitro = Math.min(1, r.nitro + dt * 0.055);
  }

  const maxSpeed = nitroOn ? 34 : 24;
  const accel = axes.z > 0 ? 15 : axes.z < 0 ? (r.speed > 0.5 ? -26 : -9) : 0;
  r.speed += accel * dt;
  r.speed -= r.speed * (axes.z === 0 ? 0.55 : 0.16) * dt;
  if (r.turboTimer > 0) {
    r.turboTimer -= dt;
    r.speed += 17 * dt;
  }
  r.speed = clamp(r.speed, -9, maxSpeed + (r.turboTimer > 0 ? 9 : 0));

  // Steering firms up with speed; drifting loosens the rear end.
  const steerTarget = -axes.x;
  r.steer = damp(r.steer, steerTarget, 8, dt);
  const speedRatio = clamp(Math.abs(r.speed) / 24, 0, 1);
  const wantDrift = spaceHeld() && Math.abs(r.speed) > 9 && Math.abs(r.steer) > 0.25 && r.grounded;
  if (wantDrift) {
    if (!r.drifting) r.driftCharge = 0;
    r.drifting = true;
    r.driftCharge += dt;
    r.slip = damp(r.slip, r.steer * 0.42, 6, dt);
    r.speed -= r.speed * 0.22 * dt;
    const blue = r.driftCharge >= 1.35;
    const orange = r.driftCharge >= 0.65;
    if (orange && rng() < dt * 40) {
      spawnParticles(
        r.pos[0] - Math.sin(r.heading) * 1.5, r.pos[1] + 0.35,
        r.pos[2] - Math.cos(r.heading) * 1.5,
        2, blue ? hex(0x57c8e8) : hex(0xffa03c),
        { speed: 1.6, up: 1.4, life: 0.4, gravity: -2, size: 0.55 },
      );
    }
  } else {
    if (r.drifting) {
      // Release: cash the charge in for a mini-turbo.
      if (r.driftCharge >= 1.35) {
        r.turboTimer = 1.15;
        r.nitro = Math.min(1, r.nitro + 0.35);
        awardCombo(90, 'BLUE TURBO');
        sound.turbo(true);
        camera.shake = Math.max(camera.shake, 0.35);
      } else if (r.driftCharge >= 0.65) {
        r.turboTimer = 0.7;
        r.nitro = Math.min(1, r.nitro + 0.2);
        awardCombo(55, 'MINI-TURBO');
        sound.turbo(false);
      }
      r.driftCharge = 0;
    }
    r.drifting = false;
    r.slip = damp(r.slip, 0, 7, dt);
  }
  const turnRate = r.steer * (0.55 + speedRatio * 0.85) * (r.drifting ? 1.45 : 1);
  if (r.grounded) r.heading += turnRate * dt * Math.sign(r.speed || 1) * clamp(Math.abs(r.speed) / 6, 0, 1);

  const dir = [Math.sin(r.heading), Math.cos(r.heading)];
  r.pos[0] += dir[0] * r.speed * dt;
  r.pos[2] += dir[1] * r.speed * dt;
  const rr = Math.hypot(r.pos[0], r.pos[2]);
  if (rr > 235) {
    r.pos[0] *= 235 / rr;
    r.pos[2] *= 235 / rr;
    r.speed *= 0.6;
  }

  // Vertical: hug the ground, launch off crests, spring the suspension.
  const newGround = groundHeight(r.pos[0], r.pos[2]);
  if (r.grounded) {
    const climb = (newGround - r.pos[1]) / Math.max(dt, 1e-4);
    if (climb < -7.5 && Math.abs(r.speed) > 12) {
      r.grounded = false;
      r.velY = Math.min(2.5, -climb * 0.12);
      r.airTime = 0;
    } else {
      const drop = r.pos[1] - newGround;
      r.pos[1] = newGround;
      if (drop > 0.25) r.suspVel -= drop * 2.4;
    }
  }
  if (!r.grounded) {
    r.velY -= 22 * dt;
    r.pos[1] += r.velY * dt;
    r.airTime += dt;
    if (r.pos[1] <= newGround) {
      r.pos[1] = newGround;
      r.grounded = true;
      r.suspVel -= Math.abs(r.velY) * 0.55;
      if (r.airTime > 0.55) awardCombo(70, 'ROVER AIR');
      sound.land();
      spawnParticles(r.pos[0], newGround + 0.3, r.pos[2], 18,
        hex(0xd9c49a), { speed: 3, up: 1.4, life: 0.6, size: 0.5 });
      r.velY = 0;
    }
  }
  // Spring: suspVel += (-115*suspY - 13*suspVel) * dt
  r.suspVel += (-115 * r.suspY - 13 * r.suspVel) * dt;
  r.suspY = clamp(r.suspY + r.suspVel * dt, -0.34, 0.24);
  r.wheelSpin += (r.speed / 0.46) * dt;
  void groundY;

  sound.setEngine(true, speedRatio);
  sound.setWind(0.15 + speedRatio * 0.55);
  camera.shake = Math.max(camera.shake, nitroOn ? 0.12 : 0);
}

function updatePickupsAndQuests(dt) {
  const focus = focusPos();
  const focusY = focus[1] + 1.1;

  SHARDS.forEach((s, i) => {
    if (state.shardsTaken.has(i)) return;
    const sy = groundHeight(s.x, s.z) + s.lift;
    const d = Math.hypot(focus[0] - s.x, focusY - sy, focus[2] - s.z);
    if (d < 2.6) {
      state.shardsTaken.add(i);
      state.shardChain++;
      sound.shard(state.shardChain - 1);
      spawnParticles(s.x, sy, s.z, 30, PALETTE.gold,
        { speed: 3, up: 2.6, life: 0.9, size: 0.6 });
      awardCombo(100, 'STAR SHARD');
      const n = state.shardsTaken.size;
      if (n === 4) toast('4 shards! The rover nitro recharges faster now.');
      if (n === 8) { toast('8 shards! Your glider catches lighter air.'); }
      if (n === 12) toast('★ All 12 star shards! The valley sparkles for you.', 5);
      if (n === 4) roverState.nitro = 1;
      checkEndgame();
    }
  });

  // Moon shards wake only after dark; by day they sleep untouchable.
  let sleepingMoonNear = false;
  MOON_SHARDS.forEach((s, i) => {
    if (state.moonTaken.has(i)) return;
    const sy = groundHeight(s.x, s.z) + s.lift;
    const d = Math.hypot(focus[0] - s.x, focusY - sy, focus[2] - s.z);
    if (state.nightAmt > 0.55 && d < 2.8) {
      state.moonTaken.add(i);
      sound.shard(state.moonTaken.size + 2);
      spawnParticles(s.x, sy, s.z, 36, hex(0xbfe8ff),
        { speed: 2.6, up: 3.2, life: 1.1, size: 0.6 });
      awardCombo(150, 'MOON SHARD');
      const n = state.moonTaken.size;
      if (n === 1) toast('☾ A moon shard! Seven more wake across the night valley.', 5);
      if (n === 4) toast('☾ Half the moon gathered. The lighthouse beam guides you on.', 5);
      if (n === MOON_SHARDS.length) toast('☾ All 8 moon shards! Night belongs to you.', 5);
      checkEndgame();
    } else if (state.nightAmt <= 0.55 && d < 5) {
      sleepingMoonNear = true;
    }
  });

  if (race.active) {
    race.elapsed = state.time - race.startAt;
    const gate = GATES[race.gateIndex];
    const gateY = groundHeight(gate.x, gate.z);
    const d = dist2d(focus[0], focus[2], gate.x, gate.z);
    if (d < 4.6 && Math.abs(focus[1] - gateY) < 9) {
      sound.gate();
      awardCombo(80, `GATE ${race.gateIndex + 1}`);
      spawnParticles(gate.x, gateY + 3, gate.z, 34, PALETTE.gold,
        { speed: 3.4, up: 3, life: 0.8, size: 0.6 });
      race.gateIndex++;
      if (race.gateIndex >= GATES.length) finishRace();
    }
  }

  // Quest interaction prompt.
  const step = LANDMARKS[state.questIndex];
  let prompt = '';
  if (step) {
    const d = dist2d(focus[0], focus[2], step.x, step.z);
    if (d < 7.5 && !roverState.active) {
      prompt = `<b>E</b> — ${step.name}`;
      if (interactQueued) completeQuestStep();
    } else if (d < 7.5 && roverState.active) {
      prompt = 'Hop out (<b>R</b>) to interact';
    }
  }
  if (!prompt && sleepingMoonNear) {
    prompt = '☾ A moon shard sleeps here — return after dark (<b>T</b>)';
  }
  interactQueued = false;
  el.prompt.innerHTML = prompt;
  el.prompt.classList.toggle('show', Boolean(prompt));
  void dt;
}

// --------------------------------------------------------------------- camera

function updateCamera(dt) {
  const focus = focusPos();
  const targetY = focus[1] + (roverState.active ? 1.7 : 1.85);
  const target = [focus[0], targetY, focus[2]];

  if (roverState.active && !state.aerial) {
    // Chase cam settles behind the rover unless the player is steering it.
    if (!dragging && document.pointerLockElement !== canvas) {
      const behind = roverState.heading + Math.PI;
      camera.yaw = angleDamp(camera.yaw, behind, 1.1, dt);
    }
  }

  const dist = state.aerial ? 50 : camera.dist;
  const pitch = state.aerial ? -0.74 : camera.pitch;
  const fwd = forwardFromYawPitch(camera.yaw, pitch);
  let eye = [
    target[0] - fwd[0] * dist,
    target[1] - fwd[1] * dist,
    target[2] - fwd[2] * dist,
  ];
  // Terrain clamp: never let the camera sink into a hillside.
  for (let i = 1; i <= 6; i++) {
    const t = i / 6;
    const px = lerp(target[0], eye[0], t);
    const pz = lerp(target[2], eye[2], t);
    const py = lerp(target[1], eye[1], t);
    const minY = groundHeight(px, pz) + 0.7;
    if (py < minY) eye[1] += (minY - py) / t;
  }
  eye[1] = Math.max(eye[1], groundHeight(eye[0], eye[2]) + 0.7);

  camera.shake = Math.max(0, camera.shake - dt * 1.8);
  if (camera.shake > 0.01) {
    eye[0] += (rng() - 0.5) * camera.shake * 0.35;
    eye[1] += (rng() - 0.5) * camera.shake * 0.35;
  }
  camera.pos = eye;
  camera.viewPitch = pitch;

  const speedBoost = roverState.active
    ? clamp(Math.abs(roverState.speed) / 34, 0, 1) * 0.16
    : player.gliding ? clamp(player.glideSpeed / 30, 0, 1) * 0.1 : 0;
  camera.fov = damp(camera.fov, 1.02 + speedBoost, 3.5, dt);
}

// --------------------------------------------------------------------- render

function drawShadow(x, z, radius, heightAbove) {
  const gy = groundHeight(x, z);
  const shrink = clamp(1 - heightAbove / 26, 0.35, 1);
  const alpha = 0.3 * shrink;
  renderer.draw(shadowGl,
    composeMatrix([x, gy + 0.07, z], 0, -Math.PI / 2, 0, radius * shrink),
    { alpha, unlit: true, doubleSide: true });
}

function drawPlayer() {
  if (roverState.active) return;
  const p = player;
  const bob = p.grounded && p.speed2d > 0.6
    ? Math.abs(Math.sin(p.runPhase)) * 0.09
    : 0;
  const squashY = 1 - p.squash * 0.55;
  const squashXZ = 1 + p.squash * 0.35;
  const base = [p.pos[0], p.pos[1] + bob, p.pos[2]];
  const lean = p.gliding ? 1.15 : clamp(p.speed2d / 10.5, 0, 1) * 0.16;
  const swing = p.grounded ? Math.sin(p.runPhase) * clamp(p.speed2d / 6, 0, 1) * 0.75 : 0.35;

  const bodyMatrix = composeMatrix(
    [base[0], base[1] + 0.78 * squashY, base[2]],
    p.heading, lean, p.gliding ? -inputAxes().x * 0.4 : 0,
    [squashXZ, squashY, squashXZ],
  );
  renderer.draw(playerMesh.torso, bodyMatrix);
  const headPos = [
    base[0] + Math.sin(p.heading) * Math.sin(lean) * 0.85,
    base[1] + (1.52 + Math.cos(lean) * 0.1) * squashY,
    base[2] + Math.cos(p.heading) * Math.sin(lean) * 0.85,
  ];
  renderer.draw(playerMesh.head,
    composeMatrix(headPos, p.heading, lean * 0.7, 0, [squashXZ, squashY, squashXZ]));

  const side = [Math.cos(p.heading), -Math.sin(p.heading)];
  const shoulderY = base[1] + 1.42 * squashY;
  const armSwing = p.gliding ? 0 : swing;
  renderer.draw(playerMesh.armL, composeMatrix(
    [base[0] - side[0] * 0.42, shoulderY, base[2] - side[1] * 0.42],
    p.heading, p.gliding ? -0.5 : armSwing, p.gliding ? 0.9 : 0.12,
  ));
  renderer.draw(playerMesh.armR, composeMatrix(
    [base[0] + side[0] * 0.42, shoulderY, base[2] + side[1] * 0.42],
    p.heading, p.gliding ? -0.5 : -armSwing, p.gliding ? -0.9 : -0.12,
  ));
  const hipY = base[1] + 0.8 * squashY;
  renderer.draw(playerMesh.legL, composeMatrix(
    [base[0] - side[0] * 0.17, hipY, base[2] - side[1] * 0.17],
    p.heading, p.gliding ? 0.55 : -swing, 0,
  ));
  renderer.draw(playerMesh.legR, composeMatrix(
    [base[0] + side[0] * 0.17, hipY, base[2] + side[1] * 0.17],
    p.heading, p.gliding ? 0.4 : swing, 0,
  ));

  if (p.gliding) {
    const wingPos = [
      base[0] - Math.sin(p.heading) * 0.15,
      base[1] + 2.15,
      base[2] - Math.cos(p.heading) * 0.15,
    ];
    renderer.draw(playerMesh.glider,
      composeMatrix(wingPos, p.heading, 0.1, -inputAxes().x * 0.45));
  }
  drawShadow(p.pos[0], p.pos[2], 0.85, p.pos[1] - groundHeight(p.pos[0], p.pos[2]));
}

function drawRover() {
  const r = roverState;
  const pitch = clamp((groundHeight(
    r.pos[0] + Math.sin(r.heading) * 1.6, r.pos[2] + Math.cos(r.heading) * 1.6,
  ) - groundHeight(
    r.pos[0] - Math.sin(r.heading) * 1.6, r.pos[2] - Math.cos(r.heading) * 1.6,
  )) / 3.2, -0.5, 0.5);
  const visualYaw = r.heading + r.slip;
  const bodyY = r.pos[1] + 0.42 + r.suspY;
  renderer.draw(roverBodyGl,
    composeMatrix([r.pos[0], bodyY, r.pos[2]], visualYaw, r.grounded ? -pitch * 0.8 : -0.08, r.slip * 0.35));
  const wheelOffsets = [
    [-0.88, 1.12, true], [0.88, 1.12, true],
    [-0.88, -1.12, false], [0.88, -1.12, false],
  ];
  for (const [ox, oz, front] of wheelOffsets) {
    const wx = r.pos[0] + Math.cos(visualYaw) * ox + Math.sin(visualYaw) * oz;
    const wz = r.pos[2] - Math.sin(visualYaw) * ox + Math.cos(visualYaw) * oz;
    const steerYaw = front ? r.steer * 0.42 : 0;
    renderer.draw(roverWheelGl,
      composeMatrix([wx, r.pos[1] + 0.46, wz], visualYaw + steerYaw, 0, 0));
    void r.wheelSpin;
  }
  drawShadow(r.pos[0], r.pos[2], 2.1, r.pos[1] - groundHeight(r.pos[0], r.pos[2]));
}

function render(env) {
  const cam = camera.pos;
  renderer.beginFrame(env, cam, camera.yaw, camera.viewPitch ?? camera.pitch, camera.fov);

  // Sky dome first (fog muted so the gradient survives).
  const bucket = Math.round(state.timeOfDay * 60);
  if (bucket !== skyBucket) {
    skyBucket = bucket;
    buildSkyDome(env.skyTop, env.fogColor);
  }
  const savedFog = env.fogDensity;
  env.fogDensity = 0;
  renderer.env = env;
  renderer.draw(skyMesh, composeMatrix(cam, 0, 0, 0), { unlit: true, doubleSide: true });
  env.fogDensity = savedFog;
  renderer.env = env;

  // Sun and moon discs ride far away, billboarded toward the camera.
  const sunPos = [
    cam[0] + env.sunDir[0] * 640,
    cam[1] + env.sunDir[1] * 640,
    cam[2] + env.sunDir[2] * 640,
  ];
  if (env.elevation > -0.08) {
    renderer.draw(sunGl, composeMatrix(sunPos, camera.yaw + Math.PI, -camera.pitch, 0),
      { unlit: true, doubleSide: true, alpha: 0.95 });
  }
  if (env.night > 0.25) {
    // Same bay-side azimuth as the shader moonlight (see gl.js _deriveEnv),
    // so the disc, halo and lighting agree and the moon is in frame.
    const moonDir = normalize3([
      0.38 - env.sunDir[0] * 0.18,
      0.34 + Math.max(0, -env.elevation) * 0.22,
      -0.88,
    ]);
    const moonPos = [cam[0] + moonDir[0] * 640, cam[1] + moonDir[1] * 640, cam[2] + moonDir[2] * 640];
    renderer.draw(moonGl, composeMatrix(moonPos, camera.yaw + Math.PI, -camera.pitch, 0),
      { unlit: true, doubleSide: true, alpha: env.night });
    // Stars.
    const starPts = new Float32Array(starDirs.length * 8);
    starDirs.forEach((d, i) => {
      const o = i * 8;
      starPts[o] = cam[0] + d[0] * 660;
      starPts[o + 1] = cam[1] + d[1] * 660;
      starPts[o + 2] = cam[2] + d[2] * 660;
      starPts[o + 3] = 0.92;
      starPts[o + 4] = 0.95;
      starPts[o + 5] = 1;
      starPts[o + 6] = env.night * (0.35 + 0.55 * (0.5 + 0.5 * Math.sin(state.time * 2 + i)));
      starPts[o + 7] = d[3] * 1.9;
    });
    renderer.drawPoints(starPts);
  }

  renderer.draw(staticMesh, composeMatrix([0, 0, 0], 0, 0, 0));

  // Clouds drift overhead, tinted by the hour through the lighting model.
  for (const cloud of clouds) {
    renderer.draw(cloud.mesh,
      composeMatrix([cloud.x, cloud.y, cloud.z], 0, 0, 0, cloud.scale),
      { alpha: 0.92 });
  }

  // Windmill blades turn lazily; faster when a thermal is near.
  const millBase = [-40, groundHeight(-40, 12), 12];
  const bladeCentre = [
    millBase[0] + Math.sin(0.7) * 2.15,
    millBase[1] + 8.4,
    millBase[2] + Math.cos(0.7) * 2.15,
  ];
  renderer.draw(bladesGl,
    composeMatrix(bladeCentre, 0.7, 0, state.time * 0.55));

  // Mirror Crystal spins above its isle.
  const crystalY = LAKE.waterY + 3.1 + Math.sin(state.time * 0.9) * 0.35;
  renderer.draw(crystalGl,
    composeMatrix([LAKE.x, crystalY, LAKE.z], state.time * 0.45, 0, 0));
  drawShadow(LAKE.x, LAKE.z, 2.4, 3);

  // Elder Rowan waits under the oak, bobbing gently.
  const elderY = groundHeight(2, 34);
  renderer.draw(elderGl, composeMatrix(
    [2, elderY + Math.sin(state.time * 1.6) * 0.05, 34],
    Math.atan2(player.pos[0] - 2, player.pos[2] - 34), 0, 0,
  ));
  drawShadow(2, 34, 0.9, 0);

  // Quest marker over the current objective.
  const step = LANDMARKS[state.questIndex];
  if (step) {
    const my = groundHeight(step.x, step.z) + 4.6 + Math.sin(state.time * 2.4) * 0.45;
    renderer.draw(markerGl, composeMatrix([step.x, my, step.z], state.time * 1.8, 0, 0),
      { alpha: 0.95 });
  }

  // Star shards.
  SHARDS.forEach((s, i) => {
    if (state.shardsTaken.has(i)) return;
    const sy = groundHeight(s.x, s.z) + s.lift + Math.sin(state.time * 2 + i * 1.7) * 0.22;
    renderer.draw(shardGl, composeMatrix([s.x, sy, s.z], state.time * 2.2 + i, 0, 0));
  });

  // Moon shards fade in with the night; a pale pillar marks the nearest
  // remaining one so night hunting has a readable goal across the valley.
  if (env.night > 0.3) {
    const moonAlpha = clamp((env.night - 0.3) / 0.45, 0, 1);
    let nearest = null;
    let nearestD = 1e9;
    const focus = focusPos();
    MOON_SHARDS.forEach((s, i) => {
      if (state.moonTaken.has(i)) return;
      const sy = groundHeight(s.x, s.z) + s.lift
        + Math.sin(state.time * 1.7 + i * 2.3) * 0.26;
      renderer.draw(moonShardGl,
        composeMatrix([s.x, sy, s.z], -state.time * 1.9 + i, 0, 0),
        { alpha: moonAlpha });
      const d = dist2d(focus[0], focus[2], s.x, s.z);
      if (d < nearestD) {
        nearestD = d;
        nearest = s;
      }
    });
    if (nearest && nearestD > 9) {
      const gy = groundHeight(nearest.x, nearest.z);
      renderer.draw(beamGl,
        composeMatrix([nearest.x, gy, nearest.z], 0, 0, 0, [0.32, 0.55, 0.32]),
        { alpha: 0.13 * moonAlpha, unlit: true, doubleSide: true });
    }
  }

  // Grand Prix gates (only while racing, plus a ghost of gate 1 otherwise).
  if (race.active) {
    GATES.forEach((g, i) => {
      const gy = groundHeight(g.x, g.z);
      const next = GATES[(i + 1) % GATES.length];
      const yaw = Math.atan2(next.x - g.x, next.z - g.z);
      renderer.draw(i === race.gateIndex ? gateNextGl : gateIdleGl,
        composeMatrix([g.x, gy, g.z], yaw, 0, 0),
        { alpha: i === race.gateIndex ? 1 : 0.75 });
    });
  }

  // Hot-air balloons on slow circuits.
  for (const b of balloons) {
    const a = state.time * b.speed + b.phase;
    const bx = b.cx + Math.cos(a) * b.r;
    const bz = b.cz + Math.sin(a) * b.r;
    const by = b.h + Math.sin(state.time * 0.35 + b.phase) * 2.4;
    renderer.draw(b.mesh, composeMatrix([bx, by, bz], -a, 0, Math.sin(state.time * 0.5 + b.phase) * 0.04));
    drawShadow(bx, bz, 3.2, by - groundHeight(bx, bz));
  }

  // Lighthouse beam sweeps the bay after dark.
  if (env.night > 0.3) {
    const lampY = Math.max(groundHeight(-98, -96), 1.2) + 16.4;
    const beamYaw = state.time * 0.32;
    renderer.draw(beamGl,
      composeMatrix([-98, lampY, -96], beamYaw, Math.PI / 2 - 0.06, 0, [1, 1, -1]),
      { alpha: 0.16 * env.night, unlit: true, doubleSide: true });
    renderer.draw(beamGl,
      composeMatrix([-98, lampY, -96], beamYaw + Math.PI, Math.PI / 2 - 0.06, 0, [1, 1, -1]),
      { alpha: 0.16 * env.night, unlit: true, doubleSide: true });
  }

  drawRover();
  drawPlayer();
  renderer.drawPoints(particleBuffer());
}

// ------------------------------------------------------------------------ HUD

let hudTimer = 0;
function updateHud(dt, env) {
  if (state.toastTimer > 0) {
    state.toastTimer -= dt;
    if (state.toastTimer <= 0) el.toast.classList.remove('show');
  }
  if (state.comboTimer > 0) {
    state.comboTimer -= dt;
    if (state.comboTimer <= 0) {
      state.combo = 0;
      state.shardChain = 0;
      el.combo.classList.remove('show');
    }
  }

  hudTimer -= dt;
  if (hudTimer > 0) return;
  hudTimer = 0.12;

  document.body.classList.toggle('night', env.night > 0.5);

  const focus = focusPos();
  el.place.textContent = placeNameAt(focus[0], focus[2]);
  const hours = Math.floor(state.timeOfDay * 24);
  const mins = Math.floor((state.timeOfDay * 24 - hours) * 60);
  el.clock.textContent = `${phaseName(state.timeOfDay)} · ${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')} · Day ${state.day}`;
  el.shards.textContent = `${state.shardsTaken.size} / 12`;
  el.moon.textContent = `${state.moonTaken.size} / ${MOON_SHARDS.length}`;
  const landmarksDone = clamp(state.questIndex - 1, 0, 5);
  el.landmarks.textContent = `${landmarksDone} / 5`;
  el.score.textContent = String(state.score);

  const mode = roverState.active ? 'Driving' : player.gliding ? 'Gliding' : 'On Foot';
  el.mode.textContent = mode;
  el.mode.className = roverState.active ? 'driving' : player.gliding ? 'gliding' : '';
  el.mode.id = 'modePill';

  const step = LANDMARKS[state.questIndex];
  // Night guidance line: nearest waking moon shard, only after dark.
  let moonLine = '';
  if (env.night > 0.45 && state.moonTaken.size < MOON_SHARDS.length) {
    let best = 1e9;
    MOON_SHARDS.forEach((s, i) => {
      if (state.moonTaken.has(i)) return;
      best = Math.min(best, dist2d(focus[0], focus[2], s.x, s.z));
    });
    moonLine = ` · ☾ nearest moon shard ${Math.round(best)} m`;
  }
  if (step) {
    el.questText.textContent = step.quest;
    const d = Math.round(dist2d(focus[0], focus[2], step.x, step.z));
    el.questDist.textContent = `${step.place} · ${d} m${moonLine}`;
  } else if (!valleyComplete()) {
    el.questText.textContent = 'The tale is told — finish the valley collection.';
    el.questDist.textContent = `Still to gather: ${remainingSummary()}${moonLine}`;
  } else {
    el.questText.textContent = 'Free roam, champion. Chase shards and gates!';
    el.questDist.textContent = (race.best ? `Grand Prix best ${formatTime(race.best)}` : '')
      + (state.completions > 0 ? ` · Valley completed ×${state.completions}` : '');
  }
  [...el.questPips.children].forEach((pip, i) => {
    pip.className = 'pip' + (i < state.questIndex ? ' done' : i === state.questIndex ? ' now' : '');
  });

  // Compass strip slides with the camera bearing.
  const fwd = forwardFromYawPitch(camera.yaw, 0);
  const bearing = (Math.atan2(fwd[0], -fwd[2]) * 180) / Math.PI;
  const pxPerDeg = 60 / 45;
  const offset = 108 - 30 - ((bearing + 360) % 360) * pxPerDeg - 480;
  el.compassStrip.style.transform = `translateX(${offset}px)`;

  if (race.active) {
    el.raceTime.textContent = formatTime(race.elapsed);
    el.raceGate.textContent = `Gate ${Math.min(race.gateIndex + 1, 8)} / 8` +
      (race.best ? ` · best ${formatTime(race.best)}` : '');
  }

  const showSpeedo = roverState.active || player.gliding;
  el.speedo.classList.toggle('show', showSpeedo);
  if (showSpeedo) {
    const speed = roverState.active ? Math.abs(roverState.speed) : player.glideSpeed;
    el.speedVal.textContent = String(Math.round(speed * 3.6));
    el.nitroFill.style.width = `${Math.round(roverState.nitro * 100)}%`;
    el.driftLabel.textContent = roverState.drifting
      ? (roverState.driftCharge >= 1.35 ? 'BLUE TURBO READY!' : roverState.driftCharge >= 0.65 ? 'MINI-TURBO READY' : 'DRIFTING…')
      : player.gliding ? 'GLIDING' : '';
  }

  drawMap(el.minimap, minimapBase, false);
  if (state.mapOpen) drawMap(el.bigmap, bigmapBase, true);

  if (state.perfOpen) {
    el.perf.innerHTML =
      `FPS ${state.fps.toFixed(0)} · frame ${state.frameMs.toFixed(1)} ms<br>` +
      `particles ${particles.length} · static verts ${staticMesh.count}`;
  }
  if (state.debugOpen) {
    el.debug.textContent =
      `pos ${focus.map((v) => v.toFixed(1)).join(', ')}\n` +
      `heading ${(player.heading * 180 / Math.PI).toFixed(0)}° camYaw ${(camera.yaw * 180 / Math.PI).toFixed(0)}°\n` +
      `quest ${state.questIndex} combo x${state.combo} night ${env.night.toFixed(2)}\n` +
      `rover ${roverState.active ? roverState.speed.toFixed(1) + ' m/s' : 'parked'} glide ${player.gliding}`;
  }
}

// ----------------------------------------------------------------------- loop

function ambientWorld(dt, env) {
  for (const cloud of clouds) {
    cloud.x += cloud.drift * dt;
    if (cloud.x > 300) cloud.x = -300;
  }
  // Thermal motes rise inside each column so the lift is readable.
  for (const th of THERMALS) {
    if (rng() < dt * 7) {
      const a = rng() * TAU;
      const r = rng() * th.radius * 0.8;
      spawnParticles(
        th.x + Math.cos(a) * r,
        groundHeight(th.x, th.z) + 1.5,
        th.z + Math.sin(a) * r,
        1, hex(0xd8f4f6), { speed: 0.25, up: 4.6, life: 2.6, gravity: 1.8, size: 0.5 },
      );
    }
  }
  // Fireflies around the village and Mistwood at night.
  if (env.night > 0.45 && rng() < dt * 9) {
    const nearVillage = rng() < 0.55;
    const cx = nearVillage ? VILLAGE.x : 66;
    const cz = nearVillage ? VILLAGE.z : 60;
    spawnParticles(
      cx + (rng() - 0.5) * 44,
      groundHeight(cx, cz) + 1 + rng() * 2.4,
      cz + (rng() - 0.5) * 44,
      1, hex(0xffe98a), { speed: 0.5, up: 0.25, life: 2.8, gravity: 0.12, size: 0.42 },
    );
  }
  sound.updateAmbient(dt, env.night < 0.4);
}

let lastStamp = performance.now();
let welcomeShown = false;

function frame(stamp) {
  requestAnimationFrame(frame);
  const rawDt = (stamp - lastStamp) / 1000;
  lastStamp = stamp;
  const dt = clamp(rawDt, 0, 0.05); // delta-time truncation
  state.frameMs = damp(state.frameMs, rawDt * 1000, 4, Math.max(dt, 0.001));
  state.fps = 1000 / Math.max(state.frameMs, 0.01);

  const frozen = state.paused || state.helpOpen || state.mapOpen || state.endOpen;
  if (!frozen) {
    state.time += dt;
    const prevTime = state.timeOfDay;
    state.timeOfDay = (state.timeOfDay + dt / 420) % 1;
    if (state.timeOfDay < prevTime) state.day++;
    state.nightAmt = environmentAt(state.timeOfDay).night;

    if (roverState.active) updateRover(dt);
    else updatePlayer(dt);
    updatePickupsAndQuests(dt);
    updateParticles(dt);
    ambientWorld(dt, environmentAt(state.timeOfDay));
    if (!welcomeShown && state.time > 0.6) {
      welcomeShown = true;
      toast('Welcome to Dawnwind Valley! Elder Rowan waits under the great oak. (H = help)', 5.5);
    }
  }
  updateCamera(frozen ? 0.016 : dt);
  const env = environmentAt(state.timeOfDay);
  state.nightAmt = env.night;
  render(env);
  updateHud(dt, env);
}
requestAnimationFrame(frame);

// Small handle for automated screenshots and curious consoles.
window.__dawnwind = {
  state,
  player,
  roverState,
  camera,
  setTime(t) { state.timeOfDay = t; skyBucket = -1; },
  teleport(x, z) {
    player.pos = [x, groundHeight(x, z), z];
    roverState.active = false;
  },
  look(yaw, pitch) { camera.yaw = yaw; camera.pitch = pitch; },
  setAerial(on) { state.aerial = on; },
  hideHud(on) {
    state.hudHidden = on;
    el.hud.classList.toggle('hidden', on);
  },
  startRace() { if (!race.active) toggleRace(); },
  stopRace() { if (race.active) toggleRace(); },
  summonRover() { if (!roverState.active) toggleRover(); },
};
