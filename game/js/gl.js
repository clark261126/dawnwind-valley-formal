// Dawnwind Valley — tiny WebGL1 renderer + procedural mesh builder.
// Everything in the valley is flat-shaded triangles with per-vertex colour;
// the fourth colour channel carries an emissive ("glow") amount so windows,
// crystals and beacons can shine through the night without a second pass.

import {
  composeMatrix,
  transformPoint,
  transformDirection,
  matMultiply,
  matPerspective,
  viewMatrix,
  clamp,
} from './math.js';

const GRADE_GLSL = `
vec3 gradeColor(vec3 col, float nightAmt) {
  // Soft C1 highlight roll-off above 0.75 so sunlit snow, gold and sky glow stay creamy
  vec3 over = max(col - 0.75, 0.0);
  col = min(col, 0.75) + over / (1.0 + over * 2.5);
  // Subtle S-curve micro-contrast
  vec3 sc = col * col * (3.0 - 2.0 * col);
  col = mix(col, sc, 0.12);
  // Subtle saturation lift
  float luma = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(vec3(luma), col, mix(1.15, 1.12, nightAmt));
  // Subtle warm-highlight / cool-shadow split tone
  vec3 warmHi = vec3(0.016, 0.006, -0.012) * luma * (1.0 - nightAmt * 0.85);
  vec3 coolLo = vec3(-0.008, 0.001, 0.014) * (1.0 - luma);
  return clamp(col + warmHi + coolLo, 0.0, 1.0);
}
`;

const VERT_SRC = `
attribute vec3 aPos;
attribute vec3 aNormal;
attribute vec4 aColor;
uniform mat4 uMvp;
uniform mat4 uModel;
varying vec3 vNormal;
varying vec4 vColor;
varying vec3 vWorld;
varying vec3 vLocal;
varying float vCloudShade;
void main() {
  vec4 world = uModel * vec4(aPos, 1.0);
  vWorld = world.xyz;
  vLocal = aPos;
  vNormal = normalize(mat3(uModel) * aNormal);
  vColor = aColor;
  // Broad, soft sunlit dappling across valley hills & meadows (computed per-vertex)
  float c1 = sin(world.x * 0.032 + world.z * 0.019 + 0.7);
  float c2 = cos(world.x * 0.017 - world.z * 0.029 + 1.4);
  float belowClouds = smoothstep(78.0, 42.0, world.y);
  vCloudShade = mix(1.0, 0.92 + 0.10 * (c1 * c2), belowClouds);
  gl_Position = uMvp * vec4(aPos, 1.0);
}
`;

const FRAG_SRC = `
precision mediump float;
varying vec3 vNormal;
varying vec4 vColor;
varying vec3 vWorld;
varying vec3 vLocal;
varying float vCloudShade;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyAmbient;
uniform vec3 uGroundAmbient;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform vec3 uCamPos;
uniform float uUnlit;
uniform float uAlpha;
uniform vec3 uMoonDir;
uniform float uSunElev;
uniform float uNight;
${GRADE_GLSL}
void main() {
  vec3 toFrag = vWorld - uCamPos;
  float viewDist = length(toFrag);
  vec3 viewDir = toFrag / max(viewDist, 0.0001);

  vec3 col;
  float outAlpha = uAlpha;

  if (uUnlit > 0.5) {
    col = vColor.rgb;
    // Soft feathered radial falloff for ground contact shadow discs
    if (uAlpha < 0.8 && vColor.a < 0.05) {
      float r = length(vLocal);
      outAlpha *= smoothstep(1.0, 0.12, r) * 1.15;
    } else if (vColor.a > 0.5) {
      col *= 1.0 + vColor.a * 0.14;
    }
  } else {
    vec3 n = normalize(vNormal);
    float ndotl = dot(n, uSunDir);
    float sunVis = smoothstep(-0.22, 0.10, uSunElev);

    // Richer warm directional lighting with crisp low-poly facet response
    float sunWrap = clamp((ndotl + 0.24) / 1.24, 0.0, 1.0);
    float sunKey = sunWrap * (0.55 + 0.45 * sunWrap) * vCloudShade;
    vec3 warmSun = uSunColor * mix(vec3(1.38, 1.22, 1.02), vec3(1.0), uNight);

    // Hemisphere ambient + soft crevice/shadow-side AO
    float hemi = n.y * 0.5 + 0.5;
    float ao = mix(0.66, 1.0, smoothstep(-0.45, 0.75, n.y));
    float backAO = mix(0.84, 1.0, smoothstep(-0.55, 0.35, ndotl));
    vec3 skyAmb = uSkyAmbient * mix(vec3(0.92, 0.98, 1.08), vec3(1.0), uNight);
    vec3 gndAmb = uGroundAmbient * vec3(1.02, 0.96, 0.88);
    vec3 ambient = mix(gndAmb, skyAmb, hemi) * ao * backAO;

    // Gentle warm ground/horizon bounce on shadowed sides
    float bounce = max(-ndotl, 0.0) * 0.14 * sunVis;
    ambient += (gndAmb * 0.7 + uFogColor * 0.2) * bounce;

    // Cool silver moonlight key at night so landforms retain sculpted facets
    float moonDiff = max(dot(n, uMoonDir), 0.0) * uNight;
    vec3 moonLight = vec3(0.30, 0.38, 0.55) * moonDiff;

    // Subtle rim light + soft sunlit specular (enhanced on flat blue water)
    vec3 vToCam = -viewDir;
    float ndotv = max(dot(n, vToCam), 0.0);
    float fres = 1.0 - ndotv;
    float fres3 = fres * fres * fres;
    float rim = fres3 * (0.28 + 0.72 * max(ndotl, 0.0)) * 0.18 * sunVis;

    vec3 halfVec = normalize(uSunDir + vToCam);
    float nh = max(dot(n, halfVec), 0.0);
    float nh2 = nh * nh;
    float nh4 = nh2 * nh2;
    float nh16 = nh4 * nh4 * nh4 * nh4;
    float isWater = step(0.985, n.y) * step(vColor.r * 1.18, vColor.b) * step(vWorld.y, 2.5);
    float spec = (nh16 * 0.10 + isWater * (nh16 * nh16 * 0.80)) * sunVis;

    vec3 lit = vColor.rgb * (ambient + warmSun * sunKey + moonLight);
    lit += (warmSun * 0.85 + skyAmb * 0.3) * rim;
    lit += warmSun * spec;
    lit = mix(lit, mix(uFogColor, uSkyAmbient * 1.5, 0.45), isWater * fres3 * 0.32);

    // Emissive channel (windows, lanterns, crystals, beacons, shards)
    lit += vColor.rgb * vColor.a * (0.22 + 1.65 * uNight);
    col = lit;
  }

  // Distance fog with valley-height weighting + directional horizon sun-scattering
  float d = viewDist * uFogDensity;
  float hAtten = mix(1.06, 0.68, clamp((vWorld.y - 4.0) * 0.015, 0.0, 1.0));
  float farBoost = smoothstep(150.0, 340.0, viewDist) * 0.55;
  float fogAmt = 1.0 - exp(-d * d * (1.35 * hAtten + farBoost));
  fogAmt *= 1.0 - clamp(vColor.a * 0.25, 0.0, 0.42);
  float celestial = step(0.5, uUnlit) * step(0.8, vColor.a) * step(300.0, viewDist);
  fogAmt *= (1.0 - celestial);

  float sunDot = max(dot(viewDir, uSunDir), 0.0);
  float s2 = sunDot * sunDot;
  float s4 = s2 * s2;
  float sunVisF = smoothstep(-0.24, 0.12, uSunElev);
  float lowSun = smoothstep(-0.22, 0.12, uSunElev) * (1.0 - smoothstep(0.18, 0.72, uSunElev));
  vec3 sunTint = uSunColor * vec3(1.5, 1.15, 0.78);
  vec3 fogCol = uFogColor + sunTint * s4 * 0.42 * sunVisF + sunTint * (0.12 + 0.28 * s2) * lowSun;
  col = mix(col, fogCol, clamp(fogAmt, 0.0, 1.0));

  gl_FragColor = vec4(gradeColor(col, uNight), outAlpha);
}
`;

const SKY_VERT = `
attribute vec3 aPos;
attribute vec4 aColor;
uniform mat4 uMvp;
uniform mat4 uModel;
varying vec3 vWorld;
varying vec3 vFallbackCol;
void main() {
  vec4 world = uModel * vec4(aPos, 1.0);
  vWorld = world.xyz;
  vFallbackCol = aColor.rgb;
  gl_Position = uMvp * vec4(aPos, 1.0);
}
`;

const SKY_FRAG = `
precision mediump float;
varying vec3 vWorld;
varying vec3 vFallbackCol;
uniform vec3 uCamPos;
uniform vec3 uSkyTop;
uniform vec3 uFogColor;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uMoonDir;
uniform float uSunElev;
uniform float uNight;
uniform float uHasSkyTop;
${GRADE_GLSL}
void main() {
  vec3 dir = normalize(vWorld - uCamPos);
  float h = clamp(dir.y, 0.0, 1.0);

  // Smooth per-pixel sky gradient from horizon (uFogColor) to deep zenith
  vec3 topCol = mix(vFallbackCol, uSkyTop, uHasSkyTop);
  vec3 zenithCol = topCol * mix(vec3(0.76, 0.86, 1.06), vec3(0.82, 0.88, 1.02), uNight);
  vec3 sky = mix(uFogColor, topCol, sqrt(h));
  sky = mix(sky, zenithCol, h * h * 0.55);

  // Atmospheric horizon glow band + directional sun scattering
  float horizonBand = exp(-abs(dir.y) * 8.5);
  float sunVis = smoothstep(-0.24, 0.12, uSunElev);
  float lowSun = smoothstep(-0.22, 0.12, uSunElev) * (1.0 - smoothstep(0.18, 0.72, uSunElev));
  vec3 sunTint = uSunColor * vec3(1.5, 1.15, 0.78);

  float sunDot = max(dot(dir, uSunDir), 0.0);
  float s2 = sunDot * sunDot;
  float s4 = s2 * s2;
  float s8 = s4 * s4;
  float s16 = s8 * s8;
  float s32 = s16 * s16;
  float s64 = s32 * s32;
  float s128 = s64 * s64;

  // Horizon scatter matches distant fog tint for a seamless horizon join
  sky += sunTint * (s4 * 0.30 * horizonBand + s4 * 0.12) * sunVis;
  sky += sunTint * horizonBand * (0.12 + 0.28 * s2) * lowSun;
  // Sun aureole and warm corona
  sky += (uSunColor * 1.45 + vec3(0.28, 0.22, 0.12)) * (s32 * 0.42 + s128 * 0.85) * smoothstep(-0.14, 0.08, uSunElev);

  // Subtle moonlight halo at night
  if (uNight > 0.05) {
    float moonDot = max(dot(dir, uMoonDir), 0.0);
    float m2 = moonDot * moonDot;
    float m8 = m2 * m2 * m2 * m2;
    float m32 = m8 * m8 * m8 * m8;
    sky += vec3(0.22, 0.30, 0.48) * (m8 * 0.18 + m32 * 0.45) * uNight;
  }

  // Below horizon softens gently into misty haze
  sky = mix(sky, uFogColor * 0.78, smoothstep(0.0, -0.25, dir.y));

  gl_FragColor = vec4(gradeColor(sky, uNight), 1.0);
}
`;

const POINT_VERT = `
attribute vec3 aPos;
attribute vec4 aColor;
attribute float aSize;
uniform mat4 uMvp;
varying vec4 vColor;
void main() {
  vColor = aColor;
  vec4 clip = uMvp * vec4(aPos, 1.0);
  gl_PointSize = clamp(aSize * 240.0 / max(clip.w, 1.0), 1.0, 42.0);
  gl_Position = clip;
}
`;

const POINT_FRAG = `
precision mediump float;
varying vec4 vColor;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  float r2 = dot(d, d);
  if (r2 > 0.25) discard;
  float fall = 1.0 - r2 * 4.0;
  fall *= fall;
  gl_FragColor = vec4(vColor.rgb, vColor.a * fall);
}
`;

function compileShader(gl, type, src) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error('shader: ' + gl.getShaderInfoLog(shader));
  }
  return shader;
}

function linkProgram(gl, vertSrc, fragSrc) {
  const prog = gl.createProgram();
  gl.attachShader(prog, compileShader(gl, gl.VERTEX_SHADER, vertSrc));
  gl.attachShader(prog, compileShader(gl, gl.FRAGMENT_SHADER, fragSrc));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error('program: ' + gl.getProgramInfoLog(prog));
  }
  const uniforms = {};
  const count = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < count; i++) {
    const info = gl.getActiveUniform(prog, i);
    uniforms[info.name] = gl.getUniformLocation(prog, info.name);
  }
  const attribs = {};
  const acount = gl.getProgramParameter(prog, gl.ACTIVE_ATTRIBUTES);
  for (let i = 0; i < acount; i++) {
    const info = gl.getActiveAttrib(prog, i);
    attribs[info.name] = gl.getAttribLocation(prog, info.name);
  }
  return { prog, uniforms, attribs };
}

// ---------------------------------------------------------------- mesh build

// Accumulates transformed primitives into flat arrays. Faces are emitted with
// a computed flat normal, which is what gives the valley its low-poly facets.
export class MeshBuilder {
  constructor() {
    this.pos = [];
    this.nor = [];
    this.col = [];
  }

  get vertexCount() {
    return this.pos.length / 3;
  }

  tri(a, b, c, color, glow = 0) {
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const uz = b[2] - a[2];
    const vx = c[0] - a[0];
    const vy = c[1] - a[1];
    const vz = c[2] - a[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;
    for (const p of [a, b, c]) {
      this.pos.push(p[0], p[1], p[2]);
      this.nor.push(nx, ny, nz);
      this.col.push(color[0], color[1], color[2], glow);
    }
  }

  quad(a, b, c, d, color, glow = 0) {
    this.tri(a, b, c, color, glow);
    this.tri(a, c, d, color, glow);
  }

  // Merge another builder under a transform — the workhorse for props.
  add(other, matrix) {
    const p = other.pos;
    const n = other.nor;
    const c = other.col;
    for (let i = 0; i < p.length; i += 3) {
      const wp = transformPoint(matrix, [p[i], p[i + 1], p[i + 2]]);
      const wn = transformDirection(matrix, [n[i], n[i + 1], n[i + 2]]);
      this.pos.push(wp[0], wp[1], wp[2]);
      this.nor.push(wn[0], wn[1], wn[2]);
      const ci = (i / 3) * 4;
      this.col.push(c[ci], c[ci + 1], c[ci + 2], c[ci + 3]);
    }
    return this;
  }

  place(other, pos, yaw = 0, pitch = 0, roll = 0, scale = 1) {
    return this.add(other, composeMatrix(pos, yaw, pitch, roll, scale));
  }

  box(cx, cy, cz, sx, sy, sz, color, glow = 0) {
    const x0 = cx - sx / 2;
    const x1 = cx + sx / 2;
    const y0 = cy - sy / 2;
    const y1 = cy + sy / 2;
    const z0 = cz - sz / 2;
    const z1 = cz + sz / 2;
    // top, bottom
    this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], color, glow);
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], color, glow);
    // north (-z), south (+z)
    this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], color, glow);
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], color, glow);
    // west (-x), east (+x)
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], color, glow);
    this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], color, glow);
    return this;
  }

  // Gabled roof prism: ridge runs along z, base centred at (cx, cy, cz).
  roof(cx, cy, cz, sx, sy, sz, color, glow = 0) {
    const x0 = cx - sx / 2;
    const x1 = cx + sx / 2;
    const z0 = cz - sz / 2;
    const z1 = cz + sz / 2;
    const yt = cy + sy;
    this.quad([x0, cy, z1], [cx, yt, z1], [cx, yt, z0], [x0, cy, z0], color, glow);
    this.quad([cx, yt, z1], [x1, cy, z1], [x1, cy, z0], [cx, yt, z0], color, glow);
    this.tri([x0, cy, z0], [x1, cy, z0], [cx, yt, z0], color, glow);
    this.tri([x1, cy, z1], [x0, cy, z1], [cx, yt, z1], color, glow);
    return this;
  }

  cone(cx, cy, cz, radius, height, segments, color, glow = 0) {
    const apex = [cx, cy + height, cz];
    for (let i = 0; i < segments; i++) {
      const a0 = (i / segments) * Math.PI * 2;
      const a1 = ((i + 1) / segments) * Math.PI * 2;
      const p0 = [cx + Math.cos(a0) * radius, cy, cz + Math.sin(a0) * radius];
      const p1 = [cx + Math.cos(a1) * radius, cy, cz + Math.sin(a1) * radius];
      this.tri(p0, p1, apex, color, glow);
      this.tri([cx, cy, cz], p1, p0, color, glow);
    }
    return this;
  }

  cylinder(cx, cy, cz, rBottom, rTop, height, segments, color, glow = 0) {
    const y0 = cy;
    const y1 = cy + height;
    for (let i = 0; i < segments; i++) {
      const a0 = (i / segments) * Math.PI * 2;
      const a1 = ((i + 1) / segments) * Math.PI * 2;
      const b0 = [cx + Math.cos(a0) * rBottom, y0, cz + Math.sin(a0) * rBottom];
      const b1 = [cx + Math.cos(a1) * rBottom, y0, cz + Math.sin(a1) * rBottom];
      const t0 = [cx + Math.cos(a0) * rTop, y1, cz + Math.sin(a0) * rTop];
      const t1 = [cx + Math.cos(a1) * rTop, y1, cz + Math.sin(a1) * rTop];
      this.quad(b0, b1, t1, t0, color, glow);
      if (rTop > 0.001) this.tri([cx, y1, cz], t0, t1, color, glow);
      if (rBottom > 0.001) this.tri([cx, y0, cz], b1, b0, color, glow);
    }
    return this;
  }

  sphere(cx, cy, cz, radius, rings, segments, color, glow = 0, squashY = 1) {
    const point = (ring, seg) => {
      const phi = (ring / rings) * Math.PI;
      const theta = (seg / segments) * Math.PI * 2;
      return [
        cx + radius * Math.sin(phi) * Math.cos(theta),
        cy + radius * Math.cos(phi) * squashY,
        cz + radius * Math.sin(phi) * Math.sin(theta),
      ];
    };
    for (let r = 0; r < rings; r++) {
      for (let s = 0; s < segments; s++) {
        const a = point(r, s);
        const b = point(r, s + 1);
        const c = point(r + 1, s + 1);
        const d = point(r + 1, s);
        if (r === 0) this.tri(a, c, d, color, glow);
        else if (r === rings - 1) this.tri(a, b, c, color, glow);
        else this.quad(a, b, c, d, color, glow);
      }
    }
    return this;
  }

  octahedron(cx, cy, cz, radius, stretchY, color, glow = 0) {
    const top = [cx, cy + radius * stretchY, cz];
    const bot = [cx, cy - radius * stretchY, cz];
    const ring = [];
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      ring.push([cx + Math.cos(a) * radius, cy, cz + Math.sin(a) * radius]);
    }
    for (let i = 0; i < 4; i++) {
      const p0 = ring[i];
      const p1 = ring[(i + 1) % 4];
      this.tri(p0, p1, top, color, glow);
      this.tri(p1, p0, bot, color, glow);
    }
    return this;
  }

  // Flat ring lying in the XZ plane (thermal hoops, gate markers, shadows).
  ring(cx, cy, cz, rInner, rOuter, segments, color, glow = 0) {
    for (let i = 0; i < segments; i++) {
      const a0 = (i / segments) * Math.PI * 2;
      const a1 = ((i + 1) / segments) * Math.PI * 2;
      const i0 = [cx + Math.cos(a0) * rInner, cy, cz + Math.sin(a0) * rInner];
      const i1 = [cx + Math.cos(a1) * rInner, cy, cz + Math.sin(a1) * rInner];
      const o0 = [cx + Math.cos(a0) * rOuter, cy, cz + Math.sin(a0) * rOuter];
      const o1 = [cx + Math.cos(a1) * rOuter, cy, cz + Math.sin(a1) * rOuter];
      this.quad(i0, o0, o1, i1, color, glow);
    }
    return this;
  }

  disc(cx, cy, cz, radius, segments, color, glow = 0) {
    for (let i = 0; i < segments; i++) {
      const a0 = (i / segments) * Math.PI * 2;
      const a1 = ((i + 1) / segments) * Math.PI * 2;
      this.tri(
        [cx, cy, cz],
        [cx + Math.cos(a1) * radius, cy, cz + Math.sin(a1) * radius],
        [cx + Math.cos(a0) * radius, cy, cz + Math.sin(a0) * radius],
        color,
        glow,
      );
    }
    return this;
  }

  build(gl) {
    const make = (data, itemSize) => {
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
      return { buf, itemSize };
    };
    return {
      count: this.vertexCount,
      pos: make(this.pos, 3),
      nor: make(this.nor, 3),
      col: make(this.col, 4),
    };
  }
}

// ------------------------------------------------------------------- renderer

export class Renderer {
  constructor(canvas) {
    const gl = canvas.getContext('webgl', {
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL is not available in this browser.');
    this.canvas = canvas;
    this.gl = gl;
    this.solid = linkProgram(gl, VERT_SRC, FRAG_SRC);
    this.sky = linkProgram(gl, SKY_VERT, SKY_FRAG);
    this.points = linkProgram(gl, POINT_VERT, POINT_FRAG);
    this.pointBuffer = gl.createBuffer();
    this._activeProg = null;
    this._enabledAttribs = new Set();
    this._solidSynced = false;
    this._skySynced = false;
    this._lastFogDensity = -1;
    this._lastCull = null;
    this._derived = null;
    // Round4: per-frame workload counters + honest GPU identification,
    // so FPS can be calibrated against actual draw cost and software
    // rendering (headless SwiftShader etc.) is labelled, not misleading.
    this.drawCalls = 0;
    this.triangles = 0;
    this._lastDrawCalls = 0;
    this._lastTriangles = 0;
    let gpu = '';
    try {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      gpu = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '') : '';
    } catch (e) { gpu = ''; }
    this.gpuName = gpu || 'GPU (renderer masked by browser)';
    this.isSoftware = /swiftshader|llvmpipe|software|angle \(google/i.test(gpu);
    this.resize();
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
  }

  resize() {
    // round3: performance tiers cap the pixel ratio (High 1.75 /
    // Balanced 1.25 / Performance 1.0) — set from main.js.
    // Round4: renderScale makes tiers bite even on DPR-1 displays
    // (Balanced 0.85x, Performance 0.7x internal resolution).
    const dpr = Math.min(window.devicePixelRatio || 1, this.pixelRatioCap || 1.75)
      * (this.renderScale || 1);
    const w = Math.floor(this.canvas.clientWidth * dpr);
    const h = Math.floor(this.canvas.clientHeight * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.aspect = w / Math.max(h, 1);
    this.gl.viewport(0, 0, w, h);
  }

  _useProgram(prog) {
    if (this._activeProg !== prog) {
      this.gl.useProgram(prog);
      this._activeProg = prog;
    }
  }

  _syncAttribs(activeLocations) {
    const gl = this.gl;
    for (const loc of this._enabledAttribs) {
      if (!activeLocations.includes(loc)) {
        gl.disableVertexAttribArray(loc);
        this._enabledAttribs.delete(loc);
      }
    }
    for (const loc of activeLocations) {
      if (loc >= 0 && !this._enabledAttribs.has(loc)) {
        gl.enableVertexAttribArray(loc);
        this._enabledAttribs.add(loc);
      }
    }
  }

  _deriveEnv(env) {
    const sunDir = env.sunDir || [0.5, 0.7, -0.5];
    const elevation = typeof env.elevation === 'number' ? env.elevation : sunDir[1];
    const night = typeof env.night === 'number'
      ? env.night
      : clamp((0.06 - elevation) / 0.2, 0, 1);
    const mx = -sunDir[0] * 0.7;
    const my = Math.max(0.42, -elevation + 0.35);
    const mz = 0.55;
    const mLen = Math.hypot(mx, my, mz) || 1;
    const moonDir = [mx / mLen, my / mLen, mz / mLen];
    const hasSkyTop = env.skyTop ? 1 : 0;
    const skyTop = env.skyTop || env.skyAmbient || env.fogColor;
    return { elevation, night, moonDir, skyTop, hasSkyTop };
  }

  // env: { sunDir, sunColor, skyAmbient, groundAmbient, fogColor, fogDensity }
  stats() {
    return { drawCalls: this._lastDrawCalls, triangles: this._lastTriangles,
      pixels: this.canvas.width * this.canvas.height,
      width: this.canvas.width, height: this.canvas.height };
  }

  beginFrame(env, camPos, yaw, pitch, fov) {
    const gl = this.gl;
    this._lastDrawCalls = this.drawCalls;
    this._lastTriangles = this.triangles;
    this.drawCalls = 0;
    this.triangles = 0;
    this.resize();
    this.env = env;
    this.camPos = camPos;
    this._derived = this._deriveEnv(env);
    this._solidSynced = false;
    this._skySynced = false;
    this._lastFogDensity = -1;
    this._lastCull = null;
    const proj = matPerspective(fov, this.aspect, 0.1, 900);
    const view = viewMatrix(camPos, yaw, pitch);
    this.viewProj = matMultiply(proj, view);
    gl.clearColor(env.fogColor[0], env.fogColor[1], env.fogColor[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
  }

  draw(mesh, model, options = {}) {
    const gl = this.gl;
    const alpha = options.alpha === undefined ? 1 : options.alpha;
    const env = this.env;
    const derived = this._derived || this._deriveEnv(env);
    const mvp = matMultiply(this.viewProj, model);

    const bind = (loc, entry) => {
      if (loc === undefined || loc < 0) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, entry.buf);
      gl.vertexAttribPointer(loc, entry.itemSize, gl.FLOAT, false, 0, 0);
    };

    const isSky = Boolean(options.sky)
      || (Boolean(options.unlit) && env.fogDensity === 0 && alpha >= 1 && Boolean(options.doubleSide));
    if (isSky) {
      const { prog, uniforms, attribs } = this.sky;
      this._useProgram(prog);
      if (!this._skySynced) {
        gl.uniform3fv(uniforms.uCamPos, this.camPos);
        gl.uniform3fv(uniforms.uSkyTop, derived.skyTop);
        gl.uniform3fv(uniforms.uFogColor, env.fogColor);
        gl.uniform3fv(uniforms.uSunDir, env.sunDir);
        gl.uniform3fv(uniforms.uSunColor, env.sunColor);
        gl.uniform3fv(uniforms.uMoonDir, derived.moonDir);
        gl.uniform1f(uniforms.uSunElev, derived.elevation);
        gl.uniform1f(uniforms.uNight, derived.night);
        gl.uniform1f(uniforms.uHasSkyTop, derived.hasSkyTop);
        this._skySynced = true;
      }
      gl.uniformMatrix4fv(uniforms.uMvp, false, mvp);
      gl.uniformMatrix4fv(uniforms.uModel, false, model);
      if (this._lastCull !== false) {
        gl.disable(gl.CULL_FACE);
        this._lastCull = false;
      }
      gl.depthMask(false);
      this._syncAttribs([attribs.aPos, attribs.aColor]);
      bind(attribs.aPos, mesh.pos);
      bind(attribs.aColor, mesh.col);
      gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
      this.drawCalls++; this.triangles += mesh.count / 3;
      gl.depthMask(true);
      return;
    }

    const { prog, uniforms, attribs } = this.solid;
    this._useProgram(prog);
    if (!this._solidSynced) {
      gl.uniform3fv(uniforms.uSunDir, env.sunDir);
      gl.uniform3fv(uniforms.uSunColor, env.sunColor);
      gl.uniform3fv(uniforms.uSkyAmbient, env.skyAmbient);
      gl.uniform3fv(uniforms.uGroundAmbient, env.groundAmbient);
      gl.uniform3fv(uniforms.uFogColor, env.fogColor);
      gl.uniform3fv(uniforms.uCamPos, this.camPos);
      gl.uniform3fv(uniforms.uMoonDir, derived.moonDir);
      gl.uniform1f(uniforms.uSunElev, derived.elevation);
      gl.uniform1f(uniforms.uNight, derived.night);
      this._solidSynced = true;
    }
    if (this._lastFogDensity !== env.fogDensity) {
      gl.uniform1f(uniforms.uFogDensity, env.fogDensity);
      this._lastFogDensity = env.fogDensity;
    }
    gl.uniformMatrix4fv(uniforms.uMvp, false, mvp);
    gl.uniformMatrix4fv(uniforms.uModel, false, model);
    gl.uniform1f(uniforms.uUnlit, options.unlit ? 1 : 0);
    gl.uniform1f(uniforms.uAlpha, alpha);
    if (alpha < 1) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
    }
    const wantCull = !options.doubleSide;
    if (this._lastCull !== wantCull) {
      if (wantCull) {
        gl.enable(gl.CULL_FACE);
        gl.cullFace(gl.BACK);
      } else {
        gl.disable(gl.CULL_FACE);
      }
      this._lastCull = wantCull;
    }
    this._syncAttribs([attribs.aPos, attribs.aNormal, attribs.aColor]);
    bind(attribs.aPos, mesh.pos);
    bind(attribs.aNormal, mesh.nor);
    bind(attribs.aColor, mesh.col);
    gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
    this.drawCalls++; this.triangles += mesh.count / 3;
    if (alpha < 1) {
      gl.disable(gl.BLEND);
      gl.depthMask(true);
    }
  }

  // particles: flat array of [x,y,z, r,g,b,a, size] per point.
  drawPoints(particles) {
    if (!particles.length) return;
    const gl = this.gl;
    const { prog, uniforms, attribs } = this.points;
    this._useProgram(prog);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.uniformMatrix4fv(uniforms.uMvp, false, this.viewProj);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pointBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(particles), gl.DYNAMIC_DRAW);
    const stride = 8 * 4;
    this._syncAttribs([attribs.aPos, attribs.aColor, attribs.aSize]);
    gl.vertexAttribPointer(attribs.aPos, 3, gl.FLOAT, false, stride, 0);
    gl.vertexAttribPointer(attribs.aColor, 4, gl.FLOAT, false, stride, 3 * 4);
    gl.vertexAttribPointer(attribs.aSize, 1, gl.FLOAT, false, stride, 7 * 4);
    gl.drawArrays(gl.POINTS, 0, particles.length / 8);
    this.drawCalls++;
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  }

  disposeMesh(mesh) {
    const gl = this.gl;
    gl.deleteBuffer(mesh.pos.buf);
    gl.deleteBuffer(mesh.nor.buf);
    gl.deleteBuffer(mesh.col.buf);
  }
}

export function clamp01(v) {
  return clamp(v, 0, 1);
}
