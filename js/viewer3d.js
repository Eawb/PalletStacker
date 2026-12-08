/* Pallet Stacker - 3D pallet viewer. Plain WebGL, no libraries, works offline.
 * Pallet coordinates in mm: x along the pallet length, y along the width (y = 0 is the front), z up from the deck.
 */
(function (root) {
  'use strict';

  /* ---------- 4x4 matrices, column-major ---------- */
  function perspective(fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
    return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
  }
  function multiply(a, b) {
    const o = new Float32Array(16);
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[i + 4 * k] * b[k + 4 * j];
      o[i + 4 * j] = s;
    }
    return o;
  }
  function invert(m) {
    const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = m;
    const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10;
    const b03 = a01 * a12 - a02 * a11, b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12;
    const b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30, b08 = a20 * a33 - a23 * a30;
    const b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
    let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
    if (!det) return null;
    det = 1 / det;
    return new Float32Array([
      (a11 * b11 - a12 * b10 + a13 * b09) * det, (a02 * b10 - a01 * b11 - a03 * b09) * det,
      (a31 * b05 - a32 * b04 + a33 * b03) * det, (a22 * b04 - a21 * b05 - a23 * b03) * det,
      (a12 * b08 - a10 * b11 - a13 * b07) * det, (a00 * b11 - a02 * b08 + a03 * b07) * det,
      (a32 * b02 - a30 * b05 - a33 * b01) * det, (a20 * b05 - a22 * b02 + a23 * b01) * det,
      (a10 * b10 - a11 * b08 + a13 * b06) * det, (a01 * b08 - a00 * b10 - a03 * b06) * det,
      (a30 * b04 - a31 * b02 + a33 * b00) * det, (a21 * b02 - a20 * b04 - a23 * b00) * det,
      (a11 * b07 - a10 * b09 - a12 * b06) * det, (a00 * b09 - a01 * b07 + a02 * b06) * det,
      (a31 * b01 - a30 * b03 - a32 * b00) * det, (a20 * b03 - a21 * b01 + a22 * b00) * det,
    ]);
  }
  const xform = (m, x, y, z) => {
    const w = m[3] * x + m[7] * y + m[11] * z + m[15];
    return [(m[0] * x + m[4] * y + m[8] * z + m[12]) / w, (m[1] * x + m[5] * y + m[9] * z + m[13]) / w, (m[2] * x + m[6] * y + m[10] * z + m[14]) / w];
  };

  /* ---------- shaders ---------- */
  const VS = `
    attribute vec3 aPos; attribute vec3 aNormal; attribute vec3 aColor; attribute float aSeq;
    uniform mat4 uMVP; uniform float uStep; uniform float uHover; uniform float uUnlit; uniform vec3 uLight;
    varying vec3 vColor; varying float vVis; varying float vHi; varying float vHover; varying float vLit;
    void main() {
      vLit = 1.0 - uUnlit;
      vVis = (aSeq < 0.5 || aSeq < uStep + 0.5) ? 1.0 : 0.0;
      vHi = (aSeq > 0.5 && abs(aSeq - uStep) < 0.5) ? 1.0 : 0.0;
      vHover = (aSeq > 0.5 && abs(aSeq - uHover) < 0.5) ? 1.0 : 0.0;
      float d = max(dot(aNormal, uLight), 0.0);
      vec3 lit = aColor * (0.46 + 0.56 * d);
      vColor = mix(lit, aColor, uUnlit);
      gl_Position = uMVP * vec4(aPos, 1.0);
    }`;
  const FS = `
    precision mediump float;
    varying vec3 vColor; varying float vVis; varying float vHi; varying float vHover; varying float vLit;
    uniform float uPulse; uniform vec3 uHiColor;
    void main() {
      if (vVis < 0.5) discard;
      vec3 c = mix(vColor, uHiColor, vHi * uPulse * vLit);
      c = mix(c, vec3(1.0), vHover * 0.28 * vLit);
      gl_FragColor = vec4(c, 1.0);
    }`;

  const STRIDE = 10; // x y z nx ny nz r g b seq

  function hexToRgb(c) {
    if (Array.isArray(c)) return c;
    const s = String(c).trim();
    let m = s.match(/^#([0-9a-f]{6})$/i);
    if (m) { const n = parseInt(m[1], 16); return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; }
    m = s.match(/rgba?\(([^)]+)\)/);
    if (m) { const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [p[0] / 255, p[1] / 255, p[2] / 255]; }
    return [0.5, 0.5, 0.5];
  }
  const shade = (c, k) => [Math.min(1, c[0] * k), Math.min(1, c[1] * k), Math.min(1, c[2] * k)];
  const mixc = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

  function quad(v, a, b, c, d, n, col, seq) {
    for (const p of [a, b, c, a, c, d]) v.push(p[0], p[1], p[2], n[0], n[1], n[2], col[0], col[1], col[2], seq);
  }
  // Solid box with outward, counter-clockwise faces.
  function solid(v, x, y, z, dx, dy, dz, col, seq) {
    const X = x + dx, Y = y + dy, Z = z + dz;
    quad(v, [x, y, Z], [X, y, Z], [X, Y, Z], [x, Y, Z], [0, 0, 1], col, seq);
    quad(v, [x, Y, z], [X, Y, z], [X, y, z], [x, y, z], [0, 0, -1], col, seq);
    quad(v, [x, y, z], [X, y, z], [X, y, Z], [x, y, Z], [0, -1, 0], col, seq);
    quad(v, [X, Y, z], [x, Y, z], [x, Y, Z], [X, Y, Z], [0, 1, 0], col, seq);
    quad(v, [x, Y, z], [x, y, z], [x, y, Z], [x, Y, Z], [-1, 0, 0], col, seq);
    quad(v, [X, y, z], [X, Y, z], [X, Y, Z], [X, y, Z], [1, 0, 0], col, seq);
  }
  function edges(v, x, y, z, dx, dy, dz, col, seq) {
    const X = x + dx, Y = y + dy, Z = z + dz;
    const P = [[x, y, z], [X, y, z], [X, Y, z], [x, Y, z], [x, y, Z], [X, y, Z], [X, Y, Z], [x, Y, Z]];
    const E = [0, 1, 1, 2, 2, 3, 3, 0, 4, 5, 5, 6, 6, 7, 7, 4, 0, 4, 1, 5, 2, 6, 3, 7];
    for (const i of E) v.push(P[i][0], P[i][1], P[i][2], 0, 0, 1, col[0], col[1], col[2], seq);
  }

  function createViewer(canvas, opts) {
    opts = opts || {};
    const gl = canvas.getContext('webgl', { antialias: true, preserveDrawingBuffer: true, alpha: false }) ||
      canvas.getContext('experimental-webgl', { antialias: true, preserveDrawingBuffer: true, alpha: false });
    if (!gl) return null;

    const sh = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    gl.useProgram(prog);
    const A = {}, U = {};
    for (const n of ['aPos', 'aNormal', 'aColor', 'aSeq']) A[n] = gl.getAttribLocation(prog, n);
    for (const n of ['uMVP', 'uStep', 'uHover', 'uUnlit', 'uLight', 'uPulse', 'uHiColor']) U[n] = gl.getUniformLocation(prog, n);
    const light = [-0.35, -0.6, 1.0], ll = Math.hypot(...light);
    gl.uniform3f(U.uLight, light[0] / ll, light[1] / ll, light[2] / ll);

    const buf = { tri: gl.createBuffer(), line: gl.createBuffer(), triN: 0, lineN: 0 };
    const reduce = root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)');

    const S = {
      colors: { bg: [1, 1, 1], floor: [0.9, 0.9, 0.88], tape: [1, 0.8, 0], hi: [1, 0.8, 0] },
      scene: null, boxes: [], step: 0, total: 0, highlight: false, hover: -1,
      yaw: -2.2, pitch: 0.42, dist: 4000, fit: 4000, target: [600, 500, 600], fov: 0.55,
      anim: null, raf: 0, pulseOn: false,
    };

    function upload() {
      const sc = S.scene;
      const tri = [], line = [];
      if (sc) {
        const L = sc.length, W = sc.width, H = sc.deck;
        const span = Math.max(L, W);
        // floor and floor tape around the pallet
        const f = span * 1.6;
        quad(tri, [L / 2 - f, W / 2 - f, -1], [L / 2 + f, W / 2 - f, -1], [L / 2 + f, W / 2 + f, -1], [L / 2 - f, W / 2 + f, -1], [0, 0, 1], S.colors.floor, 0);
        const g = 140 + (sc.overhang || 0), tw = 50, x0 = -g, y0 = -g, x1 = L + g, y1 = W + g;
        const tape = (ax, ay, bx, by) => quad(tri, [ax, ay, 0], [bx, ay, 0], [bx, by, 0], [ax, by, 0], [0, 0, 1], S.colors.tape, 0);
        tape(x0, y0, x1, y0 + tw); tape(x0, y1 - tw, x1, y1); tape(x0, y0, x0 + tw, y1); tape(x1 - tw, y0, x1, y1);
        // arrow on the floor marking the front of the pallet
        const ay = y0 - 70, ah = 150, aw = 230;
        for (const p of [[L / 2 - aw / 2, ay - ah], [L / 2 + aw / 2, ay - ah], [L / 2, ay]]) tri.push(p[0], p[1], 0, 0, 0, 1, ...S.colors.tape, 0);
        palletGeometry(tri, line, L, W, H);
        // boxes
        for (const b of S.boxes) {
          const z = b.z + H, base = b.rgb;
          solid(tri, b.x, b.y, z, b.dx, b.dy, b.dz, base, b.step);
          // packing tape across the top along the longer side
          const tapeCol = shade(base, 0.86);
          if (b.dx >= b.dy) { const w = Math.min(60, b.dy * 0.2); quad(tri, [b.x, b.y + b.dy / 2 - w / 2, z + b.dz + 0.8], [b.x + b.dx, b.y + b.dy / 2 - w / 2, z + b.dz + 0.8], [b.x + b.dx, b.y + b.dy / 2 + w / 2, z + b.dz + 0.8], [b.x, b.y + b.dy / 2 + w / 2, z + b.dz + 0.8], [0, 0, 1], tapeCol, b.step); }
          else { const w = Math.min(60, b.dx * 0.2); quad(tri, [b.x + b.dx / 2 - w / 2, b.y, z + b.dz + 0.8], [b.x + b.dx / 2 + w / 2, b.y, z + b.dz + 0.8], [b.x + b.dx / 2 + w / 2, b.y + b.dy, z + b.dz + 0.8], [b.x + b.dx / 2 - w / 2, b.y + b.dy, z + b.dz + 0.8], [0, 0, 1], tapeCol, b.step); }
          edges(line, b.x, b.y, z, b.dx, b.dy, b.dz, shade(base, 0.42), b.step);
        }
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, buf.tri);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(tri), gl.STATIC_DRAW);
      buf.triN = tri.length / STRIDE;
      gl.bindBuffer(gl.ARRAY_BUFFER, buf.line);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(line), gl.STATIC_DRAW);
      buf.lineN = line.length / STRIDE;
    }

    // A block pallet: top boards along the length, three cross boards, nine blocks, three bottom boards.
    function palletGeometry(tri, line, L, W, H) {
      if (H <= 0) return;
      const wood = S.colors.wood || [0.80, 0.63, 0.40];
      const t = Math.max(8, Math.min(22, H * 0.15));
      const blockH = Math.max(6, H - 3 * t);
      const bs = Math.min(145, L * 0.13, W * 0.16);
      const n = W >= 900 ? 7 : 5, bw = (0.72 * W) / n, gap = (W - n * bw) / (n - 1);
      let seed = 3;
      const vary = () => { seed = (seed * 16807) % 2147483647; return shade(wood, 0.9 + 0.16 * (seed / 2147483647)); };
      const part = (x, y, z, dx, dy, dz) => { const c = vary(); solid(tri, x, y, z, dx, dy, dz, c, 0); edges(line, x, y, z, dx, dy, dz, shade(c, 0.55), 0); };
      for (let i = 0; i < n; i++) part(0, i * (bw + gap), H - t, L, bw, t);
      const xs = [0, (L - bs) / 2, L - bs], ys = [0, (W - bs) / 2, W - bs];
      for (const x of xs) part(x, 0, H - 2 * t, bs, W, t);
      for (const x of xs) for (const y of ys) part(x, y, t, bs, bs, blockH);
      for (const y of ys) part(0, y, 0, L, bs, t);
    }

    function camera() {
      const w = canvas.width, h = canvas.height, aspect = w / Math.max(1, h);
      const cp = Math.cos(S.pitch), d = [cp * Math.cos(S.yaw), cp * Math.sin(S.yaw), Math.sin(S.pitch)];
      const eye = [S.target[0] + d[0] * S.dist, S.target[1] + d[1] * S.dist, S.target[2] + d[2] * S.dist];
      const r = [-Math.sin(S.yaw), Math.cos(S.yaw), 0];
      const u = [d[1] * r[2] - d[2] * r[1], d[2] * r[0] - d[0] * r[2], d[0] * r[1] - d[1] * r[0]];
      const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      const view = new Float32Array([r[0], u[0], d[0], 0, r[1], u[1], d[1], 0, r[2], u[2], d[2], 0, -dot(r, eye), -dot(u, eye), -dot(d, eye), 1]);
      const proj = perspective(S.fov, aspect, S.dist * 0.05, S.dist * 8);
      return multiply(proj, view);
    }

    function bindAttribs() {
      const B = 4 * STRIDE;
      gl.vertexAttribPointer(A.aPos, 3, gl.FLOAT, false, B, 0);
      gl.vertexAttribPointer(A.aNormal, 3, gl.FLOAT, false, B, 12);
      gl.vertexAttribPointer(A.aColor, 3, gl.FLOAT, false, B, 24);
      gl.vertexAttribPointer(A.aSeq, 1, gl.FLOAT, false, B, 36);
      for (const k in A) gl.enableVertexAttribArray(A[k]);
    }

    function draw(time) {
      S.raf = 0;
      if (S.anim) {
        const k = Math.min(1, (time - S.anim.t0) / S.anim.ms), e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
        for (const key of ['yaw', 'pitch', 'dist']) S[key] = S.anim.from[key] + (S.anim.to[key] - S.anim.from[key]) * e;
        if (k >= 1) S.anim = null;
      }
      resize();
      const c = S.colors.bg;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(c[0], c[1], c[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.CULL_FACE);
      const mvp = camera();
      S.mvp = mvp;
      gl.uniformMatrix4fv(U.uMVP, false, mvp);
      gl.uniform1f(U.uStep, S.step);
      gl.uniform1f(U.uHover, S.hoverSeq == null ? -1 : S.hoverSeq);
      const pulsing = S.highlight && S.step > 0 && S.step <= S.total;
      const still = reduce && reduce.matches;
      gl.uniform1f(U.uPulse, pulsing ? (still ? 0.45 : 0.3 + 0.25 * Math.sin((time || 0) / 160)) : 0);
      gl.uniform3fv(U.uHiColor, S.colors.hi);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(1, 1);
      gl.uniform1f(U.uUnlit, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf.tri);
      bindAttribs();
      gl.drawArrays(gl.TRIANGLES, 0, buf.triN);
      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.uniform1f(U.uUnlit, 1);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf.line);
      bindAttribs();
      gl.drawArrays(gl.LINES, 0, buf.lineN);
      if (S.anim || (pulsing && !still)) request();
    }
    function request() { if (!S.raf) S.raf = requestAnimationFrame(draw); }

    function resize() {
      const dpr = Math.min(2, root.devicePixelRatio || 1);
      const w = Math.max(1, Math.round(canvas.clientWidth * dpr)), h = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    }

    function fitDistance() {
      const sc = S.scene;
      if (!sc) return 4000;
      const L = sc.length + 2 * (sc.overhang || 0) + 120, W = sc.width + 2 * (sc.overhang || 0) + 120, Ht = sc.deck + Math.max(sc.loadHeight || 0, 300);
      const radius = 0.5 * Math.sqrt(L * L + W * W + Ht * Ht);
      const aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
      const fovx = 2 * Math.atan(Math.tan(S.fov / 2) * aspect);
      return (radius / Math.sin(Math.min(S.fov, fovx) / 2)) * 0.9;
    }

    const VIEWS = {
      '3d': { yaw: -2.18, pitch: 0.46 },
      front: { yaw: -Math.PI / 2, pitch: 0.06 },
      side: { yaw: 0, pitch: 0.06 },
      top: { yaw: -Math.PI / 2, pitch: 1.553 },
    };
    function setView(name, instant) {
      const v = VIEWS[name] || VIEWS['3d'];
      S.fit = fitDistance();
      let yaw = v.yaw;
      while (yaw - S.yaw > Math.PI) yaw -= 2 * Math.PI;
      while (S.yaw - yaw > Math.PI) yaw += 2 * Math.PI;
      const to = { yaw, pitch: v.pitch, dist: S.fit * (name === 'top' ? 0.92 : 1) };
      const sc = S.scene;
      if (sc) S.target = [sc.length / 2, sc.width / 2, (sc.deck + Math.max(sc.loadHeight || 0, 200)) / 2];
      if (instant || (reduce && reduce.matches)) { Object.assign(S, to); S.anim = null; }
      else S.anim = { t0: performance.now(), ms: 420, from: { yaw: S.yaw, pitch: S.pitch, dist: S.dist }, to };
      request();
    }

    /* ---------- picking ---------- */
    function pick(clientX, clientY) {
      if (!S.mvp) return -1;
      const rect = canvas.getBoundingClientRect();
      const nx = ((clientX - rect.left) / rect.width) * 2 - 1, ny = 1 - ((clientY - rect.top) / rect.height) * 2;
      const inv = invert(S.mvp);
      if (!inv) return -1;
      const p0 = xform(inv, nx, ny, -1), p1 = xform(inv, nx, ny, 1);
      const dir = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
      const H = S.scene ? S.scene.deck : 0;
      let best = Infinity, hit = -1;
      for (let i = 0; i < S.boxes.length; i++) {
        const b = S.boxes[i];
        if (b.step > S.step) continue;
        const lo = [b.x, b.y, b.z + H], hi = [b.x + b.dx, b.y + b.dy, b.z + H + b.dz];
        let t0 = -Infinity, t1 = Infinity;
        for (let a = 0; a < 3; a++) {
          if (Math.abs(dir[a]) < 1e-12) { if (p0[a] < lo[a] || p0[a] > hi[a]) { t0 = Infinity; break; } continue; }
          let ta = (lo[a] - p0[a]) / dir[a], tb = (hi[a] - p0[a]) / dir[a];
          if (ta > tb) { const s = ta; ta = tb; tb = s; }
          t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
        }
        if (t0 <= t1 && t1 >= 0 && t0 < best) { best = t0; hit = i; }
      }
      return hit;
    }

    /* ---------- input ---------- */
    const ptrs = new Map();
    let drag = null, pinch = 0;
    canvas.addEventListener('pointerdown', e => {
      canvas.setPointerCapture(e.pointerId);
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      drag = { x: e.clientX, y: e.clientY, pan: e.button === 2 || e.shiftKey, moved: false };
      if (ptrs.size === 2) { const [a, b] = [...ptrs.values()]; pinch = Math.hypot(a.x - b.x, a.y - b.y); }
      S.anim = null;
    });
    canvas.addEventListener('pointermove', e => {
      if (ptrs.has(e.pointerId)) {
        const prev = ptrs.get(e.pointerId);
        ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (ptrs.size === 2) {
          const [a, b] = [...ptrs.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
          if (pinch > 0) zoom(pinch / d);
          pinch = d;
        } else if (drag) {
          const dx = e.clientX - prev.x, dy = e.clientY - prev.y;
          if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 3) drag.moved = true;
          if (drag.pan) {
            const k = S.dist * 0.0012, r = [-Math.sin(S.yaw), Math.cos(S.yaw)];
            S.target[0] -= r[0] * dx * k; S.target[1] -= r[1] * dx * k; S.target[2] += dy * k;
          } else {
            S.yaw -= dx * 0.008;
            S.pitch = Math.max(0.02, Math.min(1.553, S.pitch + dy * 0.008));
          }
          request();
        }
        setHover(-1, e);
        return;
      }
      setHover(pick(e.clientX, e.clientY), e);
    });
    const end = e => {
      ptrs.delete(e.pointerId);
      if (ptrs.size < 2) pinch = 0;
      if (drag && !drag.moved && e.type === 'pointerup' && e.pointerType !== 'mouse') setHover(pick(e.clientX, e.clientY), e);
      if (!ptrs.size) drag = null;
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') setHover(-1, e); });
    canvas.addEventListener('contextmenu', e => e.preventDefault());
    canvas.addEventListener('wheel', e => { e.preventDefault(); zoom(Math.exp(e.deltaY * 0.0012)); }, { passive: false });
    canvas.addEventListener('dblclick', () => setView('3d'));
    canvas.addEventListener('keydown', e => {
      const k = e.key;
      if (k === 'ArrowLeft') S.yaw += 0.12; else if (k === 'ArrowRight') S.yaw -= 0.12;
      else if (k === 'ArrowUp') S.pitch = Math.min(1.553, S.pitch + 0.08); else if (k === 'ArrowDown') S.pitch = Math.max(0.02, S.pitch - 0.08);
      else if (k === '+' || k === '=') zoom(0.88); else if (k === '-' || k === '_') zoom(1.14);
      else return;
      e.preventDefault(); S.anim = null; request();
    });
    function zoom(f) { S.dist = Math.max(S.fit * 0.25, Math.min(S.fit * 3, S.dist * f)); request(); }
    function setHover(i, e) {
      if (i === S.hover) { if (i >= 0 && opts.onHover) opts.onHover(S.boxes[i], e.clientX, e.clientY); return; }
      S.hover = i;
      const b = i >= 0 ? S.boxes[i] : null;
      S.hoverSeq = b ? b.step : -1;
      gl.uniform1f(U.uHover, S.hoverSeq);
      if (opts.onHover) opts.onHover(b, e.clientX, e.clientY);
      request();
    }

    const ro = new ResizeObserver(() => { const f = fitDistance(); if (Math.abs(f - S.fit) > 1) { S.dist *= f / S.fit; S.fit = f; } request(); });
    ro.observe(canvas);

    return {
      setScene(scene, keepView) {
        S.scene = scene;
        S.boxes = (scene.boxes || []).map(b => Object.assign({}, b, { rgb: hexToRgb(b.color) }));
        S.total = S.boxes.length;
        S.step = S.total;
        S.hover = -1; S.hoverSeq = -1;
        upload();
        if (keepView) { S.fit = fitDistance(); const sc = scene; S.target = [sc.length / 2, sc.width / 2, (sc.deck + Math.max(sc.loadHeight || 0, 200)) / 2]; request(); }
        else setView('3d', true);
      },
      setStep(step, highlight) { S.step = step; S.highlight = !!highlight; request(); },
      setView,
      setColors(c) {
        for (const k in c) S.colors[k] = hexToRgb(c[k]);
        upload(); request();
      },
      snapshot() { draw(performance.now()); return canvas.toDataURL('image/png'); },
      redraw: request,
    };
  }

  root.createPalletViewer = createViewer;
}(typeof window !== 'undefined' ? window : this));
