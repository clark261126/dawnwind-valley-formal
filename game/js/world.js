// Dawnwind Valley — world generation.
// One analytic heightfield drives terrain mesh, collision, camera clamping
// and prop placement, so what you see is exactly what you stand on.
// The whole static valley is merged into a single vertex-coloured mesh.

import { MeshBuilder } from './gl.js';
import {
  clamp,
  lerp,
  smoothstep,
  fbm,
  valueNoise,
  makeRng,
  hex,
  mixColor,
  scaleColor,
  jitterColor,
  dist2d,
} from './math.js';

// ------------------------------------------------------------------- palette

export const PALETTE = {
  grassLow: hex(0x59884a),
  grassHigh: hex(0x6da050),
  grassWarm: hex(0x93aa58),
  grassDry: hex(0xc7c65e),
  meadowHigh: hex(0x50834b),
  forestFloor: hex(0x447e45),
  sand: hex(0xeed79f),
  sandWet: hex(0xcfa972),
  rock: hex(0x8e91a4),
  rockWarm: hex(0xa29c98),
  rockDark: hex(0x575c6e),
  snow: hex(0xf6f9fd),
  snowShade: hex(0xdde8f5),
  dirt: hex(0xb88b54),
  dirtCenter: hex(0xcda46e),
  plaza: hex(0xe1cda2),
  obsidian: hex(0x2c2c38),
  trunk: hex(0x7a5230),
  pine: hex(0x2d7b4d),
  pineLight: hex(0x3fa05e),
  leaf: hex(0x58a84e),
  autumn: hex(0xe48a38),
  cream: hex(0xf5e8cc),
  plaster: hex(0xefd9b6),
  plasterWarm: hex(0xf2d2b0),
  roofRed: hex(0xc85538),
  roofTeal: hex(0x36888c),
  roofSlate: hex(0x52658a),
  roofOchre: hex(0xd98430),
  roofSage: hex(0x52825e),
  wood: hex(0x9a6b42),
  woodDark: hex(0x6b462a),
  stone: hex(0xa8aabb),
  crystal: hex(0x7fe3e0),
  gold: hex(0xffc93c),
  lantern: hex(0xffdc8e),
  white: hex(0xffffff),
};

// ------------------------------------------------------------------ geography

export const WATER_Y = 0.4;
export const LAKE = { x: -74, z: -14, waterY: 2.1, radius: 27 };
export const VILLAGE = { x: 0, z: 38 };
export const SPAWN = { x: 0, z: 56, yaw: 0.05 }; // plaza edge: hero feet clear, village + landmarks ahead

export const LANDMARKS = [
  {
    id: 'elder',
    name: 'Elder Rowan',
    place: 'Dawnwind Village',
    x: 2,
    z: 34,
    quest: 'Speak with Elder Rowan beneath the great oak.',
    done: 'Rowan smiles. "The valley wind has chosen you, traveller."',
  },
  {
    id: 'crystal',
    name: 'Mirror Crystal',
    place: 'Mirror Lake',
    x: LAKE.x,
    z: LAKE.z,
    quest: 'Touch the Mirror Crystal on the lake isle.',
    done: 'The crystal hums and shows the whole valley at dawn.',
  },
  {
    id: 'tower',
    name: 'Starspire Tower',
    place: 'Starspire Hill',
    x: 78,
    z: -56,
    quest: 'Climb to the Starspire Tower beacon.',
    done: 'The beacon flares gold. Ships in the bay will see it tonight.',
  },
  {
    id: 'runes',
    name: 'Mistwood Runes',
    place: 'Mistwood',
    x: 66,
    z: 60,
    quest: 'Wake the standing stones of the Mistwood Runes.',
    done: 'Old runes glow teal and the mist lifts from the clearing.',
  },
  {
    id: 'crest',
    name: 'Obsidian Crest',
    place: 'Obsidian Crest',
    x: 30,
    z: -116,
    quest: 'Stand upon the Obsidian Crest above the bay.',
    done: 'Black glass sings in the wind. One last walk home.',
  },
  {
    id: 'return',
    name: 'Elder Rowan',
    place: 'Dawnwind Village',
    x: 2,
    z: 34,
    quest: 'Return to Elder Rowan and tell the tale.',
    done: 'The village cheers. Dawnwind Valley is yours to roam, champion!',
  },
];

export const THERMALS = [
  { x: -40, z: 2, radius: 7, top: 46 },
  { x: -52, z: -34, radius: 7, top: 44 },
  { x: 62, z: -38, radius: 7, top: 52 },
  { x: 16, z: -96, radius: 8, top: 58 },
  // --- round1 terrain expansion: Emberfall Terrace thermal ---
  { x: 92, z: 44, radius: 7, top: 50 },
];

export const GATES = [
  { x: 0, z: 22 },
  { x: -34, z: 6 },
  { x: -58, z: -30 },
  { x: -30, z: -66 },
  { x: 14, z: -88 },
  { x: 52, z: -70 },
  { x: 72, z: -24 },
  { x: 40, z: 18 },
];

// Star shard spots: some on foot, some begging for the glider or the rover.
export const SHARDS = [
  { x: -12, z: 48, lift: 1.6 },
  { x: -36, z: 16, lift: 3.2 },
  { x: LAKE.x + 6, z: LAKE.z - 4, lift: 4.5 },
  { x: -96, z: -88, lift: 2.2 },
  { x: -58, z: -58, lift: 6.0 },
  { x: 78, z: -56, lift: 9.5 },
  { x: 96, z: -20, lift: 2.0 },
  { x: 66, z: 60, lift: 3.4 },
  { x: 92, z: 84, lift: 2.4 },
  { x: 30, z: -116, lift: 5.0 },
  { x: -18, z: -84, lift: 7.0 },
  { x: 18, z: 96, lift: 2.6 },
];

// Moonshards: night-only collectibles. They sleep (invisible, uncollectible)
// by day and wake after dark, ringed by fireflies. One sits on the new
// Emberfall Terrace (see terrain expansion below).
export const MOONSHARDS = [
  { x: -34, z: 44, lift: 2.0 },   // west meadow, first easy find
  { x: LAKE.x + 14, z: LAKE.z + 16, lift: 2.4 }, // Mirror Lake shore
  { x: -98, z: -88, lift: 3.0 },  // below the lighthouse
  { x: 66, z: 52, lift: 2.6 },    // Mistwood edge
  { x: 84, z: -44, lift: 3.2 },   // Starspire slope
  { x: 30, z: -108, lift: 3.4 },  // Obsidian approach
  { x: -58, z: 74, lift: 2.2 },   // south-west highland
  { x: 104, z: 66, lift: 2.8 },   // Emberfall Terrace
];

const PATHS = [
  [[0, 52], [0, 30], [-18, 14], [-44, 0], [-62, -8]],
  [[0, 30], [26, 8], [52, -22], [70, -44], [78, -54]],
  [[0, 44], [30, 52], [56, 58], [66, 60]],
  [[0, 26], [-8, -18], [-14, -58], [-6, -92], [16, -110], [30, -114]],
  [[0, 52], [4, 78], [14, 96]],
  // --- round1 terrain expansion: switchback route Mistwood -> Emberfall Terrace ---
  [[66, 60], [78, 52], [88, 60], [96, 54], [104, 64]],
];

function gauss(x, z, cx, cz, sigma, height) {
  const d2 = (x - cx) * (x - cx) + (z - cz) * (z - cz);
  return height * Math.exp(-d2 / (2 * sigma * sigma));
}

export function groundHeight(x, z) {
  let h = 7.5;
  h += fbm(x * 0.011, z * 0.011, 3) * 8.5;
  h += fbm(x * 0.045 + 9, z * 0.045 - 4, 2) * 1.6;

  // Named hills and peaks.
  h += gauss(x, z, 128, -128, 58, 72); // snow peak, north-east
  h += gauss(x, z, -138, -96, 52, 34); // western headland
  h += gauss(x, z, 78, -56, 40, 17); // Starspire hill
  h += gauss(x, z, -40, 12, 32, 11); // windmill hill
  h += gauss(x, z, 8, 74, 36, 8); // spawn knoll
  h += gauss(x, z, 30, -118, 36, 24); // obsidian ridge
  h += gauss(x, z, 104, 66, 44, 20); // south-east highland
  h += gauss(x, z, -104, 78, 46, 18); // south-west highland

  // Mountain rim so the valley reads as a bowl from anywhere.
  const r = Math.hypot(x, z + 6);
  const rim = smoothstep(158, 238, r);
  h += rim * rim * (46 + 26 * (valueNoise(x * 0.02, z * 0.02) * 0.5 + 0.5));

  // The bay eats the northern edge.
  const coast = smoothstep(-88, -168, z);
  h -= coast * coast * 34;
  const westBay = smoothstep(-128, -196, x) * smoothstep(-30, -110, z);
  h -= westBay * 22;

  // Mirror Lake bowl.
  const lakeD = dist2d(x, z, LAKE.x, LAKE.z);
  const lakeBlend = smoothstep(38, 15, lakeD);
  h = lerp(h, 0.4, lakeBlend * 0.92);

  // Village terrace and rune clearing are flattened for building.
  const villageD = dist2d(x, z, VILLAGE.x, VILLAGE.z);
  h = lerp(h, 9.6, smoothstep(40, 17, villageD) * 0.94);
  const runeD = dist2d(x, z, 66, 60);
  h = lerp(h, 11.5, smoothstep(24, 10, runeD) * 0.85);
  const towerD = dist2d(x, z, 78, -56);
  h = lerp(h, 24.5, smoothstep(20, 8, towerD) * 0.8);
  // --- round1 terrain expansion: Emberfall Terrace viewpoint plateau ---
  // Same analytic heightfield drives mesh/collision/camera, so the new
  // plateau is walkable and camera-safe by construction.
  const terraceD = dist2d(x, z, 104, 66);
  h = lerp(h, 27.5, smoothstep(26, 12, terraceD) * 0.88);

  return Math.max(h, -7);
}

export function slopeAt(x, z) {
  const e = 1.6;
  const dx = groundHeight(x + e, z) - groundHeight(x - e, z);
  const dz = groundHeight(x, z + e) - groundHeight(x, z - e);
  return Math.hypot(dx, dz) / (2 * e);
}

function distToPaths(x, z) {
  let best = 1e9;
  for (const path of PATHS) {
    for (let i = 0; i < path.length - 1; i++) {
      const [ax, az] = path[i];
      const [bx, bz] = path[i + 1];
      const abx = bx - ax;
      const abz = bz - az;
      const t = clamp(((x - ax) * abx + (z - az) * abz) / (abx * abx + abz * abz), 0, 1);
      const d = dist2d(x, z, ax + abx * t, az + abz * t);
      if (d < best) best = d;
    }
  }
  return best;
}

function terrainColor(x, z, h) {
  const slope = slopeAt(x, z);
  const patch = valueNoise(x * 0.028 + 40, z * 0.028 - 17) * 0.5 + 0.5;
  const meadow = valueNoise(x * 0.065 - 12, z * 0.065 + 23) * 0.5 + 0.5;
  const fine = valueNoise(x * 0.22, z * 0.22) * 0.5 + 0.5;

  // Warm meadow variation banded by elevation: sunlit valley floor -> highland turf.
  let c = mixColor(PALETTE.grassLow, PALETTE.grassHigh, patch);
  c = mixColor(c, PALETTE.grassWarm, smoothstep(0.48, 0.88, meadow) * smoothstep(22, 7, h) * 0.42);
  c = mixColor(c, PALETTE.grassDry, smoothstep(0.7, 0.96, patch) * smoothstep(26, 6, h) * 0.34);
  // fine two-scale mottling breaks up flat colour blocks up close and from above
  const micro = valueNoise(x * 0.55 + 7, z * 0.55 - 3) * 0.5 + 0.5;
  c = scaleColor(c, 0.96 + micro * 0.08);
  c = mixColor(c, PALETTE.meadowHigh, smoothstep(13, 27, h) * 0.62);
  c = mixColor(c, PALETTE.forestFloor, smoothstep(58, 24, dist2d(x, z, 66, 60)) * 0.72);

  // Rocky peaks & cliffs: warm granite on mid ridges, dark slate on steep/high faces.
  const rockTone = mixColor(PALETTE.rockWarm, PALETTE.rock, smoothstep(18, 38, h));
  c = mixColor(c, rockTone, smoothstep(0.48, 0.98, slope));
  c = mixColor(c, PALETTE.rockDark, smoothstep(26, 46, h) * (0.45 + 0.4 * smoothstep(0.4, 0.9, slope)));
  // Snow caps cling to high elevations and ease off steep rocky cliff ribs.
  const snowMask = smoothstep(37, 50, h + fine * 4.5 - slope * 6.5);
  const snowCol = mixColor(PALETTE.snow, PALETTE.snowShade, smoothstep(0.35, 0.85, slope) * 0.55);
  c = mixColor(c, snowCol, snowMask);

  // Obsidian glass around the crest.
  const crestD = dist2d(x, z, 30, -116);
  c = mixColor(c, PALETTE.obsidian, smoothstep(30, 12, crestD) * 0.85);

  // Sandy coastal shores, wet sand tide line, and Mirror Lake sandy rim.
  const shoreSand = smoothstep(3.4, 1.3, h);
  c = mixColor(c, PALETTE.sand, shoreSand);
  c = mixColor(c, PALETTE.sandWet, smoothstep(1.4, 0.45, h) * 0.75);
  const lakeD = dist2d(x, z, LAKE.x, LAKE.z);
  const lakeShore = smoothstep(23, 17, lakeD) * smoothstep(4.2, 2.0, h);
  c = mixColor(c, PALETTE.sand, lakeShore * 0.72);
  if (h < WATER_Y + 0.2) c = mixColor(c, hex(0x88aa8c), 0.52);

  // Warm dirt paths with lighter packed center and sunlit village plaza.
  const pathD = distToPaths(x, z);
  if (h > 2.4) {
    c = mixColor(c, PALETTE.dirt, smoothstep(3.0, 1.1, pathD) * 0.8);
    c = mixColor(c, PALETTE.dirtCenter, smoothstep(1.3, 0.35, pathD) * 0.5);
  }
  const plazaD = dist2d(x, z, VILLAGE.x, VILLAGE.z + 2);
  const plazaMask = smoothstep(19, 10, plazaD);
  c = mixColor(c, PALETTE.plaza, plazaMask * 0.85);
  // cobble speckle inside the plaza so it is not a flat disc from above
  const cobble = valueNoise(x * 1.15, z * 1.15) * 0.5 + 0.5;
  c = scaleColor(c, 1 - plazaMask * smoothstep(0.62, 0.9, cobble) * 0.14);

  return scaleColor(c, 0.94 + fine * 0.12);
}

// Triangle with a colour per vertex, for the smoothly-shaded heightfield.
function triVertexColors(b, a, bPt, cPt, ca, cb, cc) {
  const ux = bPt[0] - a[0];
  const uy = bPt[1] - a[1];
  const uz = bPt[2] - a[2];
  const vx = cPt[0] - a[0];
  const vy = cPt[1] - a[1];
  const vz = cPt[2] - a[2];
  let nx = uy * vz - uz * vy;
  let ny = uz * vx - ux * vz;
  let nz = ux * vy - uy * vx;
  const len = Math.hypot(nx, ny, nz) || 1;
  nx /= len;
  ny /= len;
  nz /= len;
  const pts = [a, bPt, cPt];
  const cols = [ca, cb, cc];
  for (let i = 0; i < 3; i++) {
    b.pos.push(pts[i][0], pts[i][1], pts[i][2]);
    b.nor.push(nx, ny, nz);
    b.col.push(cols[i][0], cols[i][1], cols[i][2], 0);
  }
}

function buildTerrain(b) {
  const size = 540;
  const cells = 118;
  const step = size / cells;
  const heights = [];
  const colors = [];
  for (let j = 0; j <= cells; j++) {
    heights.push([]);
    colors.push([]);
    for (let i = 0; i <= cells; i++) {
      const x = -size / 2 + i * step;
      const z = -size / 2 + j * step;
      const h = groundHeight(x, z);
      heights[j].push(h);
      colors[j].push(terrainColor(x, z, h));
    }
  }
  for (let j = 0; j < cells; j++) {
    for (let i = 0; i < cells; i++) {
      const x0 = -size / 2 + i * step;
      const z0 = -size / 2 + j * step;
      const x1 = x0 + step;
      const z1 = z0 + step;
      const a = [x0, heights[j][i], z0];
      const bPt = [x1, heights[j][i + 1], z0];
      const cPt = [x1, heights[j + 1][i + 1], z1];
      const d = [x0, heights[j + 1][i], z1];
      const ca = colors[j][i];
      const cb = colors[j][i + 1];
      const cc = colors[j + 1][i + 1];
      const cd = colors[j + 1][i];
      if ((i + j) % 2 === 0) {
        triVertexColors(b, a, d, cPt, ca, cd, cc);
        triVertexColors(b, a, cPt, bPt, ca, cc, cb);
      } else {
        triVertexColors(b, a, d, bPt, ca, cd, cb);
        triVertexColors(b, bPt, d, cPt, cb, cd, cc);
      }
    }
  }
}

// --------------------------------------------------------------------- props

function pineTree(rng, tall) {
  const t = new MeshBuilder();
  const h = tall ? 5.2 : 3.6;
  t.cylinder(0, 0, 0, 0.22, 0.14, 1.4, 5, PALETTE.trunk);
  const green = jitterColor(rng() < 0.5 ? PALETTE.pine : PALETTE.pineLight, rng, 0.08);
  t.cone(0, 1.0, 0, 1.55, h * 0.52, 6, green);
  t.cone(0, 1.0 + h * 0.34, 0, 1.15, h * 0.46, 6, scaleColor(green, 1.06));
  t.cone(0, 1.0 + h * 0.62, 0, 0.72, h * 0.4, 6, scaleColor(green, 1.12));
  return t;
}

function roundTree(rng) {
  const t = new MeshBuilder();
  t.cylinder(0, 0, 0, 0.26, 0.16, 1.9, 6, PALETTE.trunk);
  const roll = rng();
  const leaf = roll < 0.16 ? PALETTE.autumn : roll < 0.24 ? hex(0xd96a8a) : PALETTE.leaf;
  const c = jitterColor(leaf, rng, 0.09);
  t.sphere(0, 2.95, 0, 1.45, 4, 7, c, 0, 0.88);
  t.sphere(0.9, 2.5, 0.4, 1.05, 3, 6, scaleColor(c, 1.08), 0, 0.9);
  t.sphere(-0.85, 2.6, -0.35, 0.95, 3, 6, scaleColor(c, 0.94), 0, 0.9);
  return t;
}

function rock(rng, dark) {
  const t = new MeshBuilder();
  const c = jitterColor(dark ? PALETTE.obsidian : PALETTE.rock, rng, 0.1);
  t.octahedron(0, 0.35, 0, 1, 0.62, c);
  return t;
}

function house(rng, wallColor, roofColor) {
  const h = new MeshBuilder();
  const w = 4.6 + rng() * 1.6;
  const d = 4.2 + rng() * 1.2;
  const wallH = 2.9;
  h.box(0, wallH / 2, 0, w, wallH, d, wallColor);
  h.box(0, 0.25, 0, w + 0.3, 0.5, d + 0.3, PALETTE.stone);
  h.roof(0, wallH, 0, w + 0.9, 1.9, d + 0.9, roofColor);
  // ridge beam + dark eave trim so roofs read as built, not coloured blocks
  const trim = scaleColor(roofColor, 0.62);
  h.box(0, wallH + 1.92, 0, 0.34, 0.22, d + 1.0, trim);
  h.box(-(w / 2 + 0.42), wallH + 0.04, 0, 0.18, 0.2, d + 0.95, trim);
  h.box(w / 2 + 0.42, wallH + 0.04, 0, 0.18, 0.2, d + 0.95, trim);
  // corner posts
  for (const px of [-w / 2 + 0.12, w / 2 - 0.12]) {
    for (const pz of [-d / 2 + 0.12, d / 2 - 0.12]) {
      h.box(px, wallH / 2, pz, 0.24, wallH, 0.24, PALETTE.woodDark);
    }
  }
  // door + step on the south face
  h.box(0, 1.0, d / 2 + 0.06, 0.95, 2.0, 0.12, PALETTE.woodDark);
  h.box(0, 0.12, d / 2 + 0.45, 1.5, 0.24, 0.8, PALETTE.stone);
  // glowing windows, both long faces
  for (const side of [1, -1]) {
    for (const off of [-w / 4 - 0.4, w / 4 + 0.4]) {
      h.box(off, 1.75, side * (d / 2 + 0.05), 0.85, 0.95, 0.1, PALETTE.lantern, 0.85);
      h.box(off, 1.75, side * (d / 2 + 0.02), 1.0, 1.1, 0.06, PALETTE.woodDark);
    }
  }
  // chimney
  h.box(w / 4, wallH + 1.7, 0, 0.55, 1.5, 0.55, PALETTE.stone);
  h.box(w / 4, wallH + 2.5, 0, 0.75, 0.22, 0.75, PALETTE.rockDark);
  return h;
}

function lanternPost() {
  const t = new MeshBuilder();
  t.cylinder(0, 0, 0, 0.09, 0.07, 2.7, 5, PALETTE.woodDark);
  t.box(0, 2.85, 0, 0.42, 0.5, 0.42, PALETTE.lantern, 1.1);
  t.cone(0, 3.1, 0, 0.42, 0.35, 4, PALETTE.roofTeal);
  return t;
}

function marketStall(rng, canopyColor) {
  const t = new MeshBuilder();
  t.box(0, 0.55, 0, 2.6, 1.1, 1.5, PALETTE.wood);
  for (const [px, pz] of [[-1.2, -0.65], [1.2, -0.65], [-1.2, 0.65], [1.2, 0.65]]) {
    t.cylinder(px, 0, pz, 0.06, 0.06, 2.3, 5, PALETTE.woodDark);
  }
  for (let i = 0; i < 5; i++) {
    const stripe = i % 2 === 0 ? canopyColor : PALETTE.cream;
    t.box(-1.3 + i * 0.65, 2.45, 0, 0.66, 0.12, 2.0, stripe);
  }
  // produce: little coloured spheres in rows
  const fruit = [hex(0xe04a3a), hex(0xf2a03c), hex(0x7ac74f), hex(0x9a5fc0)];
  for (let i = 0; i < 8; i++) {
    t.sphere(-1 + (i % 4) * 0.65, 1.25, i < 4 ? -0.32 : 0.32, 0.2, 4, 6,
      fruit[Math.floor(rng() * fruit.length)]);
  }
  return t;
}

function greatOak() {
  const t = new MeshBuilder();
  t.cylinder(0, 0, 0, 0.85, 0.5, 4.4, 7, PALETTE.trunk);
  t.cylinder(0.9, 3.4, 0.2, 0.3, 0.16, 2.2, 5, PALETTE.trunk);
  t.cylinder(-0.95, 3.6, -0.2, 0.28, 0.14, 2.0, 5, PALETTE.trunk);
  const c = PALETTE.leaf;
  t.sphere(0, 6.6, 0, 3.6, 6, 10, c, 0, 0.82);
  t.sphere(2.4, 5.6, 0.8, 2.2, 5, 8, scaleColor(c, 1.07), 0, 0.85);
  t.sphere(-2.4, 5.8, -0.7, 2.3, 5, 8, scaleColor(c, 0.95), 0, 0.85);
  t.sphere(0.4, 8.3, -0.6, 2.4, 5, 8, scaleColor(c, 1.12), 0, 0.8);
  // hanging lanterns
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    t.box(Math.cos(a) * 2.9, 4.6, Math.sin(a) * 2.9, 0.3, 0.36, 0.3, PALETTE.lantern, 1.2);
  }
  return t;
}

function windmillTower() {
  const t = new MeshBuilder();
  t.cylinder(0, 0, 0, 2.5, 1.7, 9.5, 9, PALETTE.cream);
  t.cylinder(0, 3.1, 0, 2.28, 2.28, 0.35, 9, PALETTE.roofRed);
  t.cone(0, 9.5, 0, 2.3, 2.6, 9, PALETTE.roofTeal);
  t.box(0, 1.1, 2.35, 1.0, 2.2, 0.16, PALETTE.woodDark);
  t.box(0, 6.4, 1.95, 0.8, 0.9, 0.14, PALETTE.lantern, 0.9);
  t.box(1.95, 4.6, 0, 0.14, 0.8, 0.8, PALETTE.lantern, 0.9);
  return t;
}

export function windmillBlades() {
  const t = new MeshBuilder();
  t.sphere(0, 0, 0, 0.42, 4, 7, PALETTE.woodDark);
  for (let i = 0; i < 3; i++) {
    const blade = new MeshBuilder();
    blade.box(0.55, 2.6, 0, 1.05, 4.6, 0.09, PALETTE.cream);
    blade.box(0.55, 2.6, 0.08, 0.16, 4.6, 0.06, PALETTE.wood);
    blade.box(0.02, 2.6, 0.08, 0.14, 4.6, 0.06, PALETTE.wood);
    blade.box(1.08, 2.6, 0.08, 0.14, 4.6, 0.06, PALETTE.wood);
    t.place(blade, [0, 0, 0], 0, 0, (i / 4) * Math.PI * 2);
  }
  return t;
}

function lighthouse() {
  const t = new MeshBuilder();
  const bands = [PALETTE.roofRed, PALETTE.white, PALETTE.roofRed, PALETTE.white, PALETTE.roofRed];
  let y = 0;
  let r = 2.6;
  for (const band of bands) {
    t.cylinder(0, y, 0, r, r - 0.22, 3.0, 11, band);
    y += 3.0;
    r -= 0.22;
  }
  t.cylinder(0, y, 0, 2.0, 2.0, 0.4, 11, PALETTE.rockDark);
  t.cylinder(0, y + 0.4, 0, 1.15, 1.15, 1.7, 9, PALETTE.lantern, 1.5);
  t.cone(0, y + 2.1, 0, 1.7, 1.6, 9, PALETTE.rockDark);
  t.box(0, 1.1, 2.5, 1.0, 2.2, 0.16, PALETTE.woodDark);
  return t;
}

function starspireTower() {
  const t = new MeshBuilder();
  t.cylinder(0, 0, 0, 3.4, 2.5, 13, 10, PALETTE.stone);
  t.cylinder(0, 13, 0, 3.5, 3.5, 0.7, 10, PALETTE.rockDark);
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    t.box(Math.cos(a) * 3.25, 14.15, Math.sin(a) * 3.25, 0.85, 0.95, 0.5, PALETTE.stone);
  }
  t.cylinder(0, 13.7, 0, 1.5, 1.5, 2.6, 8, PALETTE.cream);
  t.cone(0, 16.3, 0, 2.3, 3.6, 8, PALETTE.roofTeal);
  t.octahedron(0, 20.6, 0, 0.55, 1.7, PALETTE.gold, 1.2);
  // door, windows, banner
  t.box(0, 1.4, 3.25, 1.2, 2.8, 0.18, PALETTE.woodDark);
  for (const wy of [5.5, 8.5, 11.2]) {
    t.box(0, wy, 2.95 - (wy - 5.5) * 0.09, 0.7, 1.1, 0.14, PALETTE.lantern, 1.0);
  }
  t.box(1.9, 10.4, 2.15, 0.08, 3.4, 1.15, hex(0xc63a5a));
  t.box(1.9, 11.6, 2.15, 0.1, 0.5, 1.15, PALETTE.gold, 0.25);
  return t;
}

function runeCircle(rng) {
  const t = new MeshBuilder();
  t.disc(0, 0.06, 0, 6.4, 22, hex(0x6f7a68));
  t.ring(0, 0.1, 0, 5.6, 6.05, 28, PALETTE.crystal, 0.55);
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2 + 0.3;
    const stone = new MeshBuilder();
    const hgt = 2.6 + rng() * 1.3;
    stone.box(0, hgt / 2, 0, 1.05, hgt, 0.55, jitterColor(PALETTE.stone, rng, 0.07));
    stone.box(0, hgt * 0.62, 0.31, 0.34, 0.8, 0.08, PALETTE.crystal, 1.1);
    stone.box(0, hgt * 0.34, 0.31, 0.5, 0.22, 0.08, PALETTE.crystal, 0.9);
    t.place(stone, [Math.cos(a) * 5.2, 0, Math.sin(a) * 5.2], -a + Math.PI / 2,
      (rng() - 0.5) * 0.09, (rng() - 0.5) * 0.09);
  }
  t.cylinder(0, 0, 0, 1.15, 0.9, 1.0, 8, PALETTE.rockDark);
  t.octahedron(0, 1.75, 0, 0.42, 1.6, PALETTE.crystal, 1.2);
  return t;
}

function obsidianSpires(rng) {
  const t = new MeshBuilder();
  for (let i = 0; i < 13; i++) {
    const a = rng() * Math.PI * 2;
    const d = 2.5 + rng() * 11;
    const hgt = 3.5 + rng() * 8.5;
    const spire = new MeshBuilder();
    spire.cone(0, 0, 0, 0.9 + rng() * 1.1, hgt, 5,
      jitterColor(PALETTE.obsidian, rng, 0.16));
    spire.box(0.3, hgt * 0.4, 0.55, 0.16, hgt * 0.5, 0.1, hex(0xff7a33), 0.9);
    t.place(spire, [Math.cos(a) * d, -0.4, Math.sin(a) * d], rng() * Math.PI,
      (rng() - 0.5) * 0.24, (rng() - 0.5) * 0.24);
  }
  // crest arch: two leaning pillars and a lintel shard
  const left = new MeshBuilder();
  left.cone(0, 0, 0, 1.3, 8.5, 5, PALETTE.obsidian);
  t.place(left, [-2.6, 0, 0], 0, 0, 0.17);
  const right = new MeshBuilder();
  right.cone(0, 0, 0, 1.3, 8.5, 5, PALETTE.obsidian);
  t.place(right, [2.6, 0, 0], 0, 0, -0.17);
  t.octahedron(0, 8.6, 0, 0.8, 1.9, hex(0xff8a3c), 1.1);
  return t;
}

function boat(rng, sailColor) {
  const t = new MeshBuilder();
  t.box(0, 0.55, 0, 1.9, 1.1, 5.2, PALETTE.wood);
  t.roof(0, -0.55, 0, 1.9, 1.1, 5.2, PALETTE.woodDark);
  t.box(0, 1.15, 0, 2.1, 0.18, 5.4, PALETTE.woodDark);
  t.cylinder(0, 1.1, 0.3, 0.09, 0.07, 4.6, 5, PALETTE.woodDark);
  // triangular sail
  t.tri([0.06, 5.4, 0.3], [0.06, 1.7, 0.3], [0.06, 1.7, -2.1], sailColor);
  t.tri([-0.06, 5.4, 0.3], [-0.06, 1.7, -2.1], [-0.06, 1.7, 0.3], scaleColor(sailColor, 0.92));
  t.box(0, 5.75, 0.3, 0.06, 0.42, 0.95, hex(0xc63a5a));
  void rng;
  return t;
}

function fenceRun(length) {
  const t = new MeshBuilder();
  const posts = Math.max(2, Math.round(length / 1.8));
  for (let i = 0; i <= posts; i++) {
    t.box(-length / 2 + (i / posts) * length, 0.55, 0, 0.16, 1.1, 0.16, PALETTE.woodDark);
  }
  t.box(0, 0.92, 0, length, 0.13, 0.09, PALETTE.wood);
  t.box(0, 0.5, 0, length, 0.13, 0.09, PALETTE.wood);
  return t;
}

// ------------------------------------------------------------- static valley

function scatterOK(x, z, rng) {
  const h = groundHeight(x, z);
  if (h < 2.2 || h > 40) return false;
  if (slopeAt(x, z) > 0.85) return false;
  if (dist2d(x, z, VILLAGE.x, VILLAGE.z) < 21) return false;
  if (dist2d(x, z, LAKE.x, LAKE.z) < 30) return false;
  if (dist2d(x, z, 66, 60) < 13) return false;
  if (dist2d(x, z, 78, -56) < 12) return false;
  if (dist2d(x, z, 30, -116) < 15) return false;
  if (dist2d(x, z, 104, 66) < 13) return false; // Emberfall Terrace clearing
  if (distToPaths(x, z) < 3.4) return false;
  void rng;
  return true;
}

export function buildStaticWorld() {
  const b = new MeshBuilder();
  const rng = makeRng(20261224);

  buildTerrain(b);

  // Sea and lake surfaces (drawn in the same mesh; slight glow keeps the
  // water luminous at dusk).
  const sea = new MeshBuilder();
  sea.disc(0, WATER_Y, -60, 330, 40, hex(0x1f7fb8), 0.16);
  b.add(sea, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  const lake = new MeshBuilder();
  lake.disc(LAKE.x, LAKE.waterY, LAKE.z, LAKE.radius, 30, hex(0x35a8cc), 0.16);
  b.add(lake, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

  // --- village ---
  const villageY = groundHeight(VILLAGE.x, VILLAGE.z);
  const houseSpots = [
    [-11, 30, 0.5], [-13, 42, 1.2], [-8, 52, 2.6], [11, 29, -0.6],
    [14, 41, -1.3], [9, 52, -2.5], [-17, 36, 1.5], [18, 35, -1.6],
    [-4, 24, 0.15], [6, 24, -0.2],
  ];
  const roofs = [
    PALETTE.roofRed,
    PALETTE.roofTeal,
    PALETTE.roofSlate,
    PALETTE.roofOchre,
    PALETTE.roofSage,
  ];
  const walls = [PALETTE.cream, PALETTE.plaster, PALETTE.plasterWarm];
  houseSpots.forEach(([hx, hz, yaw], idx) => {
    const wall = jitterColor(walls[idx % walls.length], rng, 0.04);
    const roof = jitterColor(roofs[(idx + Math.floor(rng() * 2)) % roofs.length], rng, 0.06);
    b.place(house(rng, wall, roof),
      [hx, groundHeight(hx, hz) - 0.15, hz], yaw);
  });
  // Soft contact shadows baked as dark discs: grounds buildings/trees
  // without a shadow-map pass (performance red line).
  const contactShadow = (x, z, r) => {
    const disc = new MeshBuilder();
    disc.disc(0, 0, 0, r, 18, hex(0x3d6b38));
    b.place(disc, [x + r * 0.22, groundHeight(x, z) + 0.07, z + r * 0.14]);
  };
  for (const [hx, hz] of houseSpots) contactShadow(hx, hz, 4.6);
  contactShadow(-2, 33, 5.2);
  b.place(greatOak(), [-2, villageY - 0.1, 33], 0.4);
  b.place(marketStall(rng, PALETTE.roofRed), [7.5, villageY, 43], -0.5);
  b.place(marketStall(rng, PALETTE.roofTeal), [-7.5, villageY, 45], 0.55);
  b.place(marketStall(rng, hex(0xd9822e)), [4, villageY, 48.5], 2.9);
  // well
  const well = new MeshBuilder();
  well.cylinder(0, 0, 0, 1.05, 0.95, 0.95, 9, PALETTE.stone);
  well.cylinder(-0.95, 0, 0, 0.09, 0.09, 2.3, 5, PALETTE.woodDark);
  well.cylinder(0.95, 0, 0, 0.09, 0.09, 2.3, 5, PALETTE.woodDark);
  well.roof(0, 2.3, 0, 2.7, 0.9, 1.7, PALETTE.roofRed);
  b.place(well, [3.5, villageY, 38.5], 0.3);
  // lanterns around plaza and paths
  const lanternSpots = [
    [-6, 36], [6, 36], [-6, 46], [6, 46], [0, 27], [-16, 16], [24, 10],
    [48, -18], [-42, 2], [30, 50], [-10, -34], [10, -80],
  ];
  for (const [lx, lz] of lanternSpots) {
    b.place(lanternPost(), [lx, groundHeight(lx, lz), lz], rng() * Math.PI);
  }
  // fences + hay bales + crates near the village edge
  b.place(fenceRun(13), [-15, groundHeight(-15, 50), 50], 0.25);
  b.place(fenceRun(11), [16, groundHeight(16, 49), 49], -0.4);
  for (let i = 0; i < 5; i++) {
    const hx = -14 + rng() * 5;
    const hz = 54 + rng() * 5;
    const bale = new MeshBuilder();
    bale.cylinder(0, 0, 0, 0.85, 0.85, 1.2, 9, hex(0xe3c26a));
    b.place(bale, [hx, groundHeight(hx, hz) + 0.85, hz], rng() * 3, 0, Math.PI / 2);
  }
  for (let i = 0; i < 7; i++) {
    const cx = -9 + rng() * 18;
    const cz = 28 + rng() * 22;
    if (dist2d(cx, cz, VILLAGE.x, VILLAGE.z) < 6) continue;
    const crate = new MeshBuilder();
    const s = 0.7 + rng() * 0.5;
    crate.box(0, s / 2, 0, s, s, s, jitterColor(PALETTE.wood, rng, 0.1));
    b.place(crate, [cx, groundHeight(cx, cz), cz], rng() * Math.PI);
  }

  // --- landmarks ---
  b.place(windmillTower(), [-40, groundHeight(-40, 12) - 0.2, 12], 0.7);
  b.place(lighthouse(), [-98, Math.max(groundHeight(-98, -96), 1.2), -96], 0.5);
  b.place(starspireTower(), [78, groundHeight(78, -56) - 0.2, -56], -0.4);
  b.place(runeCircle(rng), [66, groundHeight(66, 60), 60], 0);
  b.place(obsidianSpires(rng), [30, groundHeight(30, -116) - 0.3, -116], 0.2);
  // --- round1 terrain expansion: Emberfall Terrace dressing ---
  {
    const tx = 104;
    const tz = 66;
    const ty = groundHeight(tx, tz);
    // stone arch framing the valley view west
    const arch = new MeshBuilder();
    arch.box(-2.4, 2.2, 0, 0.9, 4.4, 0.9, PALETTE.stone);
    arch.box(2.4, 2.2, 0, 0.9, 4.4, 0.9, PALETTE.stone);
    arch.box(0, 4.7, 0, 6.2, 0.8, 1.0, PALETTE.rockWarm);
    arch.octahedron(0, 5.7, 0, 0.45, 1.6, hex(0xff8a3c), 1.0);
    b.place(arch, [tx - 6, groundHeight(tx - 6, tz), tz], Math.PI / 2);
    // ember standing stones + lanterns around the plateau rim
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.4;
      const sx = tx + Math.cos(a) * 9.5;
      const sz = tz + Math.sin(a) * 9.5;
      const stone = new MeshBuilder();
      const sh = 1.8 + rng() * 1.4;
      stone.box(0, sh / 2, 0, 0.8, sh, 0.5, jitterColor(PALETTE.rockWarm, rng, 0.08));
      stone.box(0, sh * 0.6, 0.28, 0.3, 0.7, 0.08, hex(0xff8a3c), 1.0);
      b.place(stone, [sx, groundHeight(sx, sz), sz], -a + Math.PI / 2,
        (rng() - 0.5) * 0.08, (rng() - 0.5) * 0.08);
    }
    for (const [lx, lz] of [[96, 58], [100, 72], [112, 62]]) {
      b.place(lanternPost(), [lx, groundHeight(lx, lz), lz], rng() * Math.PI);
    }
    // viewpoint disc + banner poles
    const disc = new MeshBuilder();
    disc.disc(0, 0, 0, 5.5, 22, hex(0xd8b98a));
    disc.ring(0, 0.04, 0, 4.9, 5.5, 26, hex(0xff8a3c), 0.35);
    b.place(disc, [tx, ty + 0.06, tz]);
    for (const side of [-1, 1]) {
      const pole = new MeshBuilder();
      pole.cylinder(0, 0, 0, 0.09, 0.07, 4.6, 5, PALETTE.woodDark);
      pole.box(side * 0.65, 3.9, 0, 1.3, 0.85, 0.07, hex(0xc63a5a));
      pole.box(side * 0.65, 3.9, 0.05, 0.4, 0.4, 0.05, PALETTE.gold, 0.4);
      b.place(pole, [tx - 4, groundHeight(tx - 4, tz + side * 5), tz + side * 5], 0.3 * side);
    }
  }
  // crystal isle rocks (the crystal itself is dynamic and spins)
  for (let i = 0; i < 7; i++) {
    const a = rng() * Math.PI * 2;
    const d = 2 + rng() * 4.5;
    const rx = LAKE.x + Math.cos(a) * d;
    const rz = LAKE.z + Math.sin(a) * d;
    b.place(rock(rng, false), [rx, LAKE.waterY - 0.5, rz], rng() * 3, 0, 0, 1.2 + rng() * 1.6);
    if (i < 4) {
      const shard = new MeshBuilder();
      shard.octahedron(0, 0.8, 0, 0.4, 2.0, PALETTE.crystal, 0.8);
      b.place(shard, [rx, LAKE.waterY + 0.2, rz], rng() * 3, (rng() - 0.5) * 0.5, 0);
    }
  }
  // stepping stones to the isle
  for (let i = 0; i < 6; i++) {
    const t = i / 5;
    const sx = lerp(LAKE.x + 24, LAKE.x + 5, t);
    const sz = lerp(LAKE.z + 10, LAKE.z + 2, t);
    const stone = new MeshBuilder();
    stone.cylinder(0, 0, 0, 1.5, 1.3, 0.7, 7, PALETTE.stone);
    b.place(stone, [sx, LAKE.waterY - 0.35, sz], rng() * 3);
  }

  // --- bay: pier and boats ---
  const pier = new MeshBuilder();
  pier.box(0, 0, 0, 3.2, 0.35, 26, PALETTE.wood);
  for (let i = 0; i < 6; i++) {
    pier.cylinder(-1.4, -2.6, -11 + i * 4.4, 0.16, 0.16, 2.8, 5, PALETTE.woodDark);
    pier.cylinder(1.4, -2.6, -11 + i * 4.4, 0.16, 0.16, 2.8, 5, PALETTE.woodDark);
  }
  b.place(pier, [-52, 1.7, -118], 0.25);
  b.place(boat(rng, PALETTE.cream), [-62, WATER_Y + 0.15, -128], 0.8);
  b.place(boat(rng, hex(0xf2c14e)), [-40, WATER_Y + 0.15, -136], -0.5);
  b.place(boat(rng, hex(0x7fc8bc)), [18, WATER_Y + 0.15, -148], 1.9);

  // --- vegetation & rocks scatter ---
  let placedTrees = 0;
  let guard = 0;
  while (placedTrees < 470 && guard++ < 9000) {
    const x = (rng() - 0.5) * 400;
    const z = (rng() - 0.5) * 400;
    if (!scatterOK(x, z, rng)) continue;
    const mistwood = dist2d(x, z, 66, 60) < 52;
    const highland = groundHeight(x, z) > 20;
    const pineBias = mistwood || highland ? 0.82 : 0.45;
    const tree = rng() < pineBias ? pineTree(rng, mistwood) : roundTree(rng);
    const s = 0.66 + rng() * 0.72;
    const gy = groundHeight(x, z);
    const shade = new MeshBuilder();
    shade.disc(0, 0, 0, 1.9 * s, 12, hex(0x3d6b38));
    b.place(shade, [x + 0.5 * s, gy + 0.06, z + 0.3 * s]);
    b.place(tree, [x, gy - 0.15, z], rng() * Math.PI * 2,
      (rng() - 0.5) * 0.07, (rng() - 0.5) * 0.07, s);
    placedTrees++;
  }
  let placedRocks = 0;
  guard = 0;
  while (placedRocks < 185 && guard++ < 4000) {
    const x = (rng() - 0.5) * 420;
    const z = (rng() - 0.5) * 420;
    const h = groundHeight(x, z);
    if (h < 1.4 || distToPaths(x, z) < 2.6) continue;
    if (dist2d(x, z, VILLAGE.x, VILLAGE.z) < 18) continue;
    const dark = dist2d(x, z, 30, -116) < 34;
    b.place(rock(rng, dark), [x, h - 0.25, z], rng() * Math.PI * 2,
      (rng() - 0.5) * 0.4, 0, 0.5 + rng() * 1.9);
    placedRocks++;
  }
  // grass tufts and wildflowers for close-up texture
  let tufts = 0;
  guard = 0;
  while (tufts < 620 && guard++ < 9000) {
    // Half the tufts cluster near the village/spawn foreground where the
    // camera actually looks; total count unchanged (performance).
    const near = rng() < 0.52;
    const x = near ? VILLAGE.x + (rng() - 0.5) * 130 : (rng() - 0.5) * 330;
    const z = near ? 52 + (rng() - 0.5) * 110 : (rng() - 0.5) * 330;
    const h = groundHeight(x, z);
    if (h < 2.4 || h > 34 || slopeAt(x, z) > 0.9) continue;
    const tuft = new MeshBuilder();
    const c = jitterColor(rng() < 0.5 ? PALETTE.grassHigh : PALETTE.pineLight, rng, 0.12);
    tuft.cone(0, 0, 0, 0.34, 0.75, 4, c);
    b.place(tuft, [x, h - 0.05, z], rng() * Math.PI, 0, 0, 0.8 + rng() * 0.9);
    tufts++;
  }
  const flowerColors = [hex(0xf26d9d), hex(0xffd166), hex(0xffffff), hex(0xb388ff)];
  let flowers = 0;
  guard = 0;
  while (flowers < 260 && guard++ < 5000) {
    const near = rng() < 0.55;
    const x = near ? VILLAGE.x + (rng() - 0.5) * 120 : (rng() - 0.5) * 300;
    const z = near ? 50 + (rng() - 0.5) * 100 : (rng() - 0.5) * 300;
    const h = groundHeight(x, z);
    if (h < 2.6 || h > 30 || distToPaths(x, z) < 1.8) continue;
    const f = new MeshBuilder();
    f.octahedron(0, 0.32, 0, 0.17, 0.8,
      flowerColors[Math.floor(rng() * flowerColors.length)], 0.35);
    b.place(f, [x, h, z], rng() * Math.PI);
    flowers++;
  }

  // Thermal hoops: deliberately subtle rings, stacked up each column.
  for (const th of THERMALS) {
    const baseY = groundHeight(th.x, th.z);
    for (let i = 0; i < 3; i++) {
      const hoop = new MeshBuilder();
      hoop.ring(0, 0, 0, 2.85, 3.05, 26, hex(0x8fc8cc), 0.1);
      b.place(hoop, [th.x, baseY + 3.5 + i * 7.5, th.z]);
    }
  }

  return b;
}

// ------------------------------------------------------------ dynamic actors

export function playerParts() {
  const skin = hex(0xf2c49b);
  const tunic = hex(0xe0643a); // warm hero contrast
  const trousers = hex(0x2e5a6a);
  const scarf = hex(0xe04a3a);

  const torso = new MeshBuilder();
  torso.box(0, 0.32, 0, 0.62, 0.72, 0.38, tunic);
  torso.box(0, -0.02, 0, 0.66, 0.16, 0.42, PALETTE.woodDark);
  torso.box(0, 0.66, 0.1, 0.5, 0.18, 0.3, scarf);
  torso.box(0, 0.34, -0.27, 0.5, 0.62, 0.16, hex(0x8a5a33)); // backpack

  const head = new MeshBuilder();
  head.sphere(0, 0.26, 0, 0.31, 5, 8, skin);
  head.sphere(0, 0.4, -0.05, 0.33, 4, 8, hex(0x5a3a22), 0, 0.78); // hair cap
  head.cone(0, 0.52, 0, 0.42, 0.5, 8, hex(0xf2b63c)); // gold cap
  head.box(0, 0.24, 0.3, 0.1, 0.12, 0.08, skin); // nose

  const arm = (side) => {
    const a = new MeshBuilder();
    a.box(side * 0.05, -0.3, 0, 0.2, 0.62, 0.22, tunic);
    a.sphere(side * 0.05, -0.68, 0, 0.13, 4, 6, skin);
    return a;
  };
  const leg = () => {
    const l = new MeshBuilder();
    l.box(0, -0.34, 0, 0.24, 0.68, 0.26, trousers);
    l.box(0, -0.72, 0.07, 0.26, 0.14, 0.42, PALETTE.woodDark);
    return l;
  };
  const glider = new MeshBuilder();
  glider.box(0, 0, 0, 4.6, 0.07, 1.15, hex(0xf2784b));
  glider.box(-1.55, 0.02, 0, 1.5, 0.08, 1.18, hex(0xffc93c));
  glider.box(1.55, 0.02, 0, 1.5, 0.08, 1.18, hex(0xffc93c));
  glider.box(0, -0.28, 0.1, 0.12, 0.5, 0.12, PALETTE.woodDark);
  glider.box(-0.8, -0.3, 0, 0.07, 0.55, 0.07, PALETTE.woodDark);
  glider.box(0.8, -0.3, 0, 0.07, 0.55, 0.07, PALETTE.woodDark);

  return { torso, head, armL: arm(-1), armR: arm(1), legL: leg(), legR: leg(), glider };
}

export function elderMesh() {
  const t = new MeshBuilder();
  t.cone(0, 0, 0, 0.62, 1.9, 8, hex(0x5a4a8c));
  t.box(0, 1.35, 0.3, 0.5, 0.7, 0.18, hex(0xf3e5c8)); // beard
  t.sphere(0, 2.05, 0, 0.3, 5, 8, hex(0xe8b88a));
  t.cone(0, 2.22, 0, 0.52, 0.85, 8, hex(0x3a3a6a));
  t.cylinder(0.62, 0, 0.15, 0.05, 0.04, 2.5, 5, PALETTE.woodDark);
  t.octahedron(0.62, 2.72, 0.15, 0.17, 1.5, PALETTE.crystal, 1.1);
  return t;
}

export function roverParts() {
  const body = new MeshBuilder();
  const paint = hex(0xe0643a);
  body.box(0, 0.62, 0, 1.7, 0.55, 3.1, paint);
  body.box(0, 0.98, -0.25, 1.5, 0.5, 1.7, hex(0x2e3a4a)); // cabin glass
  body.box(0, 1.3, -0.25, 1.62, 0.14, 1.85, paint);
  body.box(0, 0.72, 1.62, 1.5, 0.42, 0.22, PALETTE.rockDark); // nose
  body.box(-0.52, 0.78, 1.76, 0.34, 0.2, 0.08, PALETTE.lantern, 1.2);
  body.box(0.52, 0.78, 1.76, 0.34, 0.2, 0.08, PALETTE.lantern, 1.2);
  body.box(-0.52, 0.78, -1.58, 0.34, 0.18, 0.08, hex(0xe03a3a), 0.9);
  body.box(0.52, 0.78, -1.58, 0.34, 0.18, 0.08, hex(0xe03a3a), 0.9);
  body.box(0, 1.18, -1.55, 1.7, 0.1, 0.5, PALETTE.rockDark); // spoiler
  body.box(-0.7, 0.95, -1.5, 0.12, 0.4, 0.12, PALETTE.rockDark);
  body.box(0.7, 0.95, -1.5, 0.12, 0.4, 0.12, PALETTE.rockDark);
  body.cylinder(0.62, 1.35, -0.9, 0.035, 0.035, 1.1, 4, PALETTE.rockDark);
  body.octahedron(0.62, 2.55, -0.9, 0.1, 1.4, PALETTE.gold, 1.0);

  const wheel = new MeshBuilder();
  const tyre = new MeshBuilder();
  tyre.cylinder(0, -0.24, 0, 0.46, 0.46, 0.48, 10, hex(0x2b2b33));
  tyre.cylinder(0, -0.26, 0, 0.24, 0.24, 0.52, 8, PALETTE.stone);
  wheel.place(tyre, [0, 0, 0], 0, 0, Math.PI / 2);
  return { body, wheel };
}

export function balloonMesh(colorA, colorB) {
  const t = new MeshBuilder();
  t.sphere(0, 3.4, 0, 2.6, 7, 12, colorA, 0, 1.12);
  t.sphere(0, 3.4, 0, 2.64, 3, 12, colorB, 0, 0.42);
  t.cylinder(0, 0.55, 0, 0.28, 0.95, 1.15, 8, colorB);
  t.box(0, 0, 0, 1.15, 0.95, 1.15, PALETTE.wood);
  t.box(0, 0.52, 0, 1.3, 0.14, 1.3, PALETTE.woodDark);
  for (const [rx, rz] of [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]]) {
    t.cylinder(rx, 0.45, rz, 0.03, 0.03, 1.1, 4, PALETTE.woodDark);
  }
  return t;
}

export function cloudMesh(rng) {
  const t = new MeshBuilder();
  const puffs = 4 + Math.floor(rng() * 3);
  for (let i = 0; i < puffs; i++) {
    t.sphere((i - puffs / 2) * 2.6 + rng() * 1.4, rng() * 0.9, (rng() - 0.5) * 3,
      2.2 + rng() * 1.8, 5, 8, hex(0xf4f8ff), 0.18, 0.48);
  }
  return t;
}

export function shardMesh() {
  const t = new MeshBuilder();
  t.octahedron(0, 0, 0, 0.42, 1.65, PALETTE.gold, 1.15);
  t.ring(0, -0.75, 0, 0.55, 0.68, 16, PALETTE.gold, 0.7);
  return t;
}

export function mirrorCrystalMesh() {
  const t = new MeshBuilder();
  t.octahedron(0, 0, 0, 1.25, 2.1, PALETTE.crystal, 0.95);
  t.octahedron(1.15, -1.5, 0.4, 0.5, 1.9, hex(0x5fc8e8), 0.8);
  t.octahedron(-1.05, -1.7, -0.3, 0.42, 1.8, hex(0x9a7fe8), 0.8);
  return t;
}

export function gateMesh(color, glow) {
  const t = new MeshBuilder();
  t.cylinder(-3.4, 0, 0, 0.3, 0.24, 5.6, 7, PALETTE.woodDark);
  t.cylinder(3.4, 0, 0, 0.3, 0.24, 5.6, 7, PALETTE.woodDark);
  t.box(0, 5.7, 0, 7.6, 0.55, 0.4, color, glow);
  t.box(-3.4, 6.25, 0, 0.5, 0.55, 0.5, PALETTE.gold, 0.8);
  t.box(3.4, 6.25, 0, 0.5, 0.55, 0.5, PALETTE.gold, 0.8);
  t.ring(0, 0.12, 0, 3.1, 3.45, 24, color, glow);
  return t;
}

export function discMesh(radius, color, glow) {
  const t = new MeshBuilder();
  // Built facing +Z so a yaw/pitch billboard can aim it at the camera.
  const flat = new MeshBuilder();
  flat.disc(0, 0, 0, radius, 24, color, glow);
  t.place(flat, [0, 0, 0], 0, Math.PI / 2, 0);
  return t;
}

export function moonshardMesh() {
  const t = new MeshBuilder();
  t.octahedron(0, 0, 0, 0.4, 1.8, hex(0x3fc8bc), 0.95);
  t.octahedron(0.42, -0.35, 0.15, 0.2, 1.6, hex(0xc8b8ff), 1.2);
  t.ring(0, -0.8, 0, 0.6, 0.76, 18, hex(0x3fc8bc), 0.7);
  return t;
}

export function beaconBeamMesh() {
  const t = new MeshBuilder();
  // Long translucent cone; the renderer draws it with alpha at night.
  t.cylinder(0, 0, 0, 0.45, 3.4, 48, 12, hex(0xffd98a), 1.5); // beam widens as it sweeps
  return t;
}
