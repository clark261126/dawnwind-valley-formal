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

const VERT_SRC = `
attribute vec3 aPos;
attribute vec3 aNormal;
attribute vec4 aColor;
uniform mat4 uMvp;
uniform mat4 uModel;
varying vec3 vNormal;
varying vec4 vColor;
varying vec3 vWorld;
void main() {
  vec4 world = uModel * vec4(aPos, 1.0);
  vWorld = world.xyz;
  vNormal = normalize(mat3(uModel) * aNormal);
  vColor = aColor;
  gl_Position = uMvp * vec4(aPos, 1.0);
}
`;

const FRAG_SRC = `
precision mediump float;
varying vec3 vNormal;
varying vec4 vColor;
varying vec3 vWorld;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyAmbient;
uniform vec3 uGroundAmbient;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform vec3 uCamPos;
uniform float uUnlit;
uniform float uAlpha;
void main() {
  vec3 n = normalize(vNormal);
  float wrap = clamp((dot(n, uSunDir) + 0.55) / 1.55, 0.0, 1.0);
  vec3 ambient = mix(uGroundAmbient, uSkyAmbient, n.y * 0.5 + 0.5);
  vec3 lit = vColor.rgb * (ambient + uSunColor * wrap);
  lit += vColor.rgb * vColor.a * 1.35;
  vec3 col = mix(lit, vColor.rgb, uUnlit);
  float dist = length(vWorld - uCamPos);
  float fog = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
  col = mix(col, uFogColor, clamp(fog, 0.0, 1.0));
  gl_FragColor = vec4(col, uAlpha);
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
  float fall = smoothstep(0.5, 0.08, length(d));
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
        [cx + Math.cos(a0) * radius, cy, cz + Math.sin(a0) * radius],
        [cx + Math.cos(a1) * radius, cy, cz + Math.sin(a1) * radius],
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
    this.points = linkProgram(gl, POINT_VERT, POINT_FRAG);
    this.pointBuffer = gl.createBuffer();
    this.resize();
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.75);
    const w = Math.floor(this.canvas.clientWidth * dpr);
    const h = Math.floor(this.canvas.clientHeight * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.aspect = w / Math.max(h, 1);
    this.gl.viewport(0, 0, w, h);
  }

  // env: { sunDir, sunColor, skyAmbient, groundAmbient, fogColor, fogDensity }
  beginFrame(env, camPos, yaw, pitch, fov) {
    const gl = this.gl;
    this.resize();
    this.env = env;
    this.camPos = camPos;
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
    const { prog, uniforms, attribs } = this.solid;
    gl.useProgram(prog);
    const mvp = matMultiply(this.viewProj, model);
    gl.uniformMatrix4fv(uniforms.uMvp, false, mvp);
    gl.uniformMatrix4fv(uniforms.uModel, false, model);
    gl.uniform3fv(uniforms.uSunDir, this.env.sunDir);
    gl.uniform3fv(uniforms.uSunColor, this.env.sunColor);
    gl.uniform3fv(uniforms.uSkyAmbient, this.env.skyAmbient);
    gl.uniform3fv(uniforms.uGroundAmbient, this.env.groundAmbient);
    gl.uniform3fv(uniforms.uFogColor, this.env.fogColor);
    gl.uniform1f(uniforms.uFogDensity, this.env.fogDensity);
    gl.uniform3fv(uniforms.uCamPos, this.camPos);
    gl.uniform1f(uniforms.uUnlit, options.unlit ? 1 : 0);
    const alpha = options.alpha === undefined ? 1 : options.alpha;
    gl.uniform1f(uniforms.uAlpha, alpha);
    if (alpha < 1) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
    }
    if (options.doubleSide) gl.disable(gl.CULL_FACE);
    else {
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.BACK);
    }
    const bind = (attr, entry) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, entry.buf);
      gl.enableVertexAttribArray(attr);
      gl.vertexAttribPointer(attr, entry.itemSize, gl.FLOAT, false, 0, 0);
    };
    bind(attribs.aPos, mesh.pos);
    bind(attribs.aNormal, mesh.nor);
    bind(attribs.aColor, mesh.col);
    gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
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
    gl.useProgram(prog);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.uniformMatrix4fv(uniforms.uMvp, false, this.viewProj);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.pointBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(particles), gl.DYNAMIC_DRAW);
    const stride = 8 * 4;
    gl.enableVertexAttribArray(attribs.aPos);
    gl.vertexAttribPointer(attribs.aPos, 3, gl.FLOAT, false, stride, 0);
    gl.enableVertexAttribArray(attribs.aColor);
    gl.vertexAttribPointer(attribs.aColor, 4, gl.FLOAT, false, stride, 3 * 4);
    gl.enableVertexAttribArray(attribs.aSize);
    gl.vertexAttribPointer(attribs.aSize, 1, gl.FLOAT, false, stride, 7 * 4);
    gl.drawArrays(gl.POINTS, 0, particles.length / 8);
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
