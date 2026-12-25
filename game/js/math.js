// Dawnwind Valley — math helpers.
// Small, allocation-light vector / matrix utilities written for this game.
// Matrices are column-major Float32Array(16), matching WebGL uniform layout.

export const TAU = Math.PI * 2;

export function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function damp(current, target, lambda, dt) {
  return lerp(current, target, 1 - Math.exp(-lambda * dt));
}

export function angleLerp(a, b, t) {
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return a + d * t;
}

export function angleDamp(a, b, lambda, dt) {
  return angleLerp(a, b, 1 - Math.exp(-lambda * dt));
}

// Deterministic pseudo-random generator so the valley is identical every visit.
export function makeRng(seed) {
  let s = seed >>> 0;
  return function next() {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function hash2(x, z) {
  let h = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return h - Math.floor(h);
}

// Smooth value noise in [-1, 1], used for hills and colour variation.
export function valueNoise(x, z) {
  const xi = Math.floor(x);
  const zi = Math.floor(z);
  const xf = x - xi;
  const zf = z - zi;
  const u = xf * xf * (3 - 2 * xf);
  const v = zf * zf * (3 - 2 * zf);
  const a = hash2(xi, zi);
  const b = hash2(xi + 1, zi);
  const c = hash2(xi, zi + 1);
  const d = hash2(xi + 1, zi + 1);
  return (lerp(lerp(a, b, u), lerp(c, d, u), v) - 0.5) * 2;
}

export function fbm(x, z, octaves) {
  let sum = 0;
  let amp = 0.55;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise(x * freq, z * freq) * amp;
    freq *= 2.13;
    amp *= 0.5;
  }
  return sum;
}

// ---------- colours ----------
// Colours travel through the renderer as [r, g, b] floats in 0..1 (sRGB-ish,
// treated as-is; the palette was tuned by eye under this convention).

export function hex(rgb) {
  return [
    ((rgb >> 16) & 255) / 255,
    ((rgb >> 8) & 255) / 255,
    (rgb & 255) / 255,
  ];
}

export function mixColor(a, b, t) {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

export function scaleColor(c, k) {
  return [c[0] * k, c[1] * k, c[2] * k];
}

export function jitterColor(c, rng, amount) {
  const k = 1 + (rng() - 0.5) * 2 * amount;
  return scaleColor(c, k);
}

// ---------- matrices ----------

export function matIdentity() {
  const m = new Float32Array(16);
  m[0] = m[5] = m[10] = m[15] = 1;
  return m;
}

export function matMultiply(a, b) {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0;
      for (let k = 0; k < 4; k++) {
        sum += a[k * 4 + row] * b[col * 4 + k];
      }
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

export function matPerspective(fovY, aspect, near, far) {
  const f = 1 / Math.tan(fovY / 2);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = (far + near) / (near - far);
  m[11] = -1;
  m[14] = (2 * far * near) / (near - far);
  return m;
}

export function matTranslation(x, y, z) {
  const m = matIdentity();
  m[12] = x;
  m[13] = y;
  m[14] = z;
  return m;
}

export function matScale(x, y, z) {
  const m = new Float32Array(16);
  m[0] = x;
  m[5] = y;
  m[10] = z;
  m[15] = 1;
  return m;
}

export function matRotateX(angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const m = matIdentity();
  m[5] = c;
  m[6] = s;
  m[9] = -s;
  m[10] = c;
  return m;
}

export function matRotateY(angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const m = matIdentity();
  m[0] = c;
  m[2] = -s;
  m[8] = s;
  m[10] = c;
  return m;
}

export function matRotateZ(angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const m = matIdentity();
  m[0] = c;
  m[1] = s;
  m[4] = -s;
  m[5] = c;
  return m;
}

// Compose T * Ry * Rx * Rz * S, the order every prop in the valley expects.
export function composeMatrix(pos, yaw, pitch, roll, scale) {
  let m = matTranslation(pos[0], pos[1], pos[2]);
  if (yaw) m = matMultiply(m, matRotateY(yaw));
  if (pitch) m = matMultiply(m, matRotateX(pitch));
  if (roll) m = matMultiply(m, matRotateZ(roll));
  if (scale !== undefined) {
    const s = Array.isArray(scale) ? scale : [scale, scale, scale];
    m = matMultiply(m, matScale(s[0], s[1], s[2]));
  }
  return m;
}

export function transformPoint(m, p) {
  const x = p[0];
  const y = p[1];
  const z = p[2];
  const w = m[3] * x + m[7] * y + m[11] * z + m[15];
  return [
    (m[0] * x + m[4] * y + m[8] * z + m[12]) / w,
    (m[1] * x + m[5] * y + m[9] * z + m[13]) / w,
    (m[2] * x + m[6] * y + m[10] * z + m[14]) / w,
  ];
}

export function transformDirection(m, d) {
  const x = m[0] * d[0] + m[4] * d[1] + m[8] * d[2];
  const y = m[1] * d[0] + m[5] * d[1] + m[9] * d[2];
  const z = m[2] * d[0] + m[6] * d[1] + m[10] * d[2];
  const len = Math.hypot(x, y, z) || 1;
  return [x / len, y / len, z / len];
}

// View matrix from eye + yaw/pitch. Yaw 0 looks toward -Z (north, the bay).
export function viewMatrix(eye, yaw, pitch) {
  const rot = matMultiply(matRotateX(-pitch), matRotateY(-yaw));
  const trans = matTranslation(-eye[0], -eye[1], -eye[2]);
  return matMultiply(rot, trans);
}

export function forwardFromYawPitch(yaw, pitch) {
  const cp = Math.cos(pitch);
  return [-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp];
}

export function dist2d(ax, az, bx, bz) {
  return Math.hypot(ax - bx, az - bz);
}
