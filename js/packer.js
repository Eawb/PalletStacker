/* Pallet Stacker - packing engine.
 *
 * Units: millimetres and kilograms. No DOM access, so it runs in the page, in a Web Worker and in Node (tests).
 *
 * How it works
 *  1. Layer patterns. For each product a guillotine dynamic programme finds the most boxes that fit in one
 *     layer on the pallet, mixing both rotations, and checks whether alternate layers can be mirrored so the
 *     layers interlock.
 *  2. Build strategies. Several ways of building the load are run: full layers plus fill, and extreme-point
 *     best-fit with different box orderings. Every single placement obeys the rules: inside the pallet (plus any
 *     overhang), under the height and weight limits, no overlaps, at least `minSupport` of the base resting on
 *     boxes below with the box's centre over them, nothing placed on a "nothing on top" box, and no box carrying
 *     more weight on top than its "max on top" limit (weight is passed down the stack in proportion to the area
 *     each box rests on).
 *  3. Pick the best. Fewest unplaced boxes, then (if heavy-at-bottom is on) no heavy box on a lighter one, then
 *     fewest pallets, then the lowest total stack height, the fewest separate levels and the best balance.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else { root.PalletPacker = factory(); root.PalletPackerFactory = factory; }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_BOXES = 20000;
  const HEAVY_RATIO = 1.25; // heavy-at-bottom: a box may not rest on one more than 20% lighter than itself

  const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
  const span = (a1, a2, b1, b2) => Math.min(a2, b2) - Math.max(a1, b1);

  /* ------------------------------------------------------------------ 2D layer patterns */

  // Every length i*a + j*b that fits in `limit` (the only places a guillotine cut needs to be tried).
  function rasterPoints(limit, a, b) {
    const mark = new Uint8Array(limit + 1);
    for (let i = 0; i * a <= limit; i++) for (let v = i * a; v <= limit; v += b) mark[v] = 1;
    const pts = [];
    for (let v = 0; v <= limit; v++) if (mark[v]) pts.push(v);
    return pts;
  }

  // For every length 0..limit, the index of the largest raster point not above it.
  function normIndex(pts, limit) {
    const idx = new Int32Array(limit + 1);
    let k = 0;
    for (let v = 0; v <= limit; v++) {
      while (k + 1 < pts.length && pts[k + 1] <= v) k++;
      idx[v] = k;
    }
    return idx;
  }

  function gridRects(ox, oy, x, y, p, q, out) {
    const nx = Math.floor(x / p), ny = Math.floor(y / q);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) out.push({ x: ox + i * p, y: oy + j * q, w: p, d: q });
    return out;
  }

  // Most a x b rectangles (either way round) inside L x W, built from guillotine cuts.
  function bestPattern(L, W, a, b) {
    if (!((a <= L && b <= W) || (b <= L && a <= W))) return [];
    const X = rasterPoints(L, a, b), Y = rasterPoints(W, a, b);
    const nx = X.length, ny = Y.length;
    if (nx * ny * (nx + ny) > 2.5e7) return simplePattern(L, W, a, b);
    const NX = normIndex(X, L), NY = normIndex(Y, W);
    const F = new Int32Array(nx * ny), T = new Int8Array(nx * ny), V = new Int32Array(nx * ny);
    const area = a * b;
    for (let xi = 1; xi < nx; xi++) {
      const x = X[xi];
      for (let yi = 1; yi < ny; yi++) {
        const y = Y[yi], ub = Math.floor((x * y) / area);
        let best = Math.floor(x / a) * Math.floor(y / b), t = 0, v = 0;
        const g = Math.floor(x / b) * Math.floor(y / a);
        if (g > best) { best = g; t = 1; }
        for (let k = 1; best < ub && k < nx && X[k] * 2 <= x; k++) {
          const s = F[k * ny + yi] + F[NX[x - X[k]] * ny + yi];
          if (s > best) { best = s; t = 2; v = k; }
        }
        for (let k = 1; best < ub && k < ny && Y[k] * 2 <= y; k++) {
          const s = F[xi * ny + k] + F[xi * ny + NY[y - Y[k]]];
          if (s > best) { best = s; t = 3; v = k; }
        }
        const i = xi * ny + yi;
        F[i] = best; T[i] = t; V[i] = v;
      }
    }
    const out = [];
    const build = (xi, yi, ox, oy) => {
      if (xi === 0 || yi === 0) return;
      const i = xi * ny + yi, x = X[xi], y = Y[yi], t = T[i], k = V[i];
      if (t === 0) gridRects(ox, oy, x, y, a, b, out);
      else if (t === 1) gridRects(ox, oy, x, y, b, a, out);
      else if (t === 2) { build(k, yi, ox, oy); build(NX[x - X[k]], yi, ox + X[k], oy); }
      else { build(xi, k, ox, oy); build(xi, NY[y - Y[k]], ox, oy + Y[k]); }
    };
    const guill = F[NX[L] * ny + NY[W]];
    // Pinwheel (five-block, non-guillotine) patterns: four blocks round a centre block, each filled with
    // its best guillotine pattern. They beat guillotine cuts for some box sizes.
    let five = null;
    if (guill < Math.floor((L * W) / area) && nx * nx * ny * ny <= 4e7) {
      const fv = (w, h) => (w > 0 && h > 0 ? F[NX[w] * ny + NY[h]] : 0);
      let top = guill;
      for (let i1 = 1; i1 < nx; i1++) for (let i2 = i1 + 1; i2 < nx && X[i2] < L; i2++) {
        const x1 = X[i1], x2 = X[i2];
        for (let j1 = 1; j1 < ny; j1++) for (let j2 = j1 + 1; j2 < ny && Y[j2] < W; j2++) {
          const y1 = Y[j1], y2 = Y[j2];
          const n = fv(x1, y2) + fv(L - x1, y1) + fv(L - x2, W - y1) + fv(x2, W - y2) + fv(x2 - x1, y2 - y1);
          if (n > top) { top = n; five = [x1, x2, y1, y2]; }
        }
      }
    }
    if (five) {
      const [x1, x2, y1, y2] = five;
      const blk = (ox, oy, w, h) => { if (w > 0 && h > 0) build(NX[w], NY[h], ox, oy); };
      blk(0, 0, x1, y2); blk(x1, 0, L - x1, y1); blk(x2, y1, L - x2, W - y1); blk(0, y2, x2, W - y2); blk(x1, y1, x2 - x1, y2 - y1);
    } else build(NX[L], NY[W], 0, 0);
    return out;
  }

  // Fallback for very small boxes: plain grids and two-block splits (near optimal when boxes are tiny).
  function simplePattern(L, W, a, b) {
    const cnt = (x, y, p, q) => (x > 0 && y > 0 ? Math.floor(x / p) * Math.floor(y / q) : 0);
    let best = { n: -1 };
    const take = (n, f) => { if (n > best.n) best = { n, f }; };
    take(cnt(L, W, a, b), () => gridRects(0, 0, L, W, a, b, []));
    take(cnt(L, W, b, a), () => gridRects(0, 0, L, W, b, a, []));
    for (const [p, q] of [[a, b], [b, a]]) {
      for (let x = p; x < L; x += p) {
        take(cnt(x, W, p, q) + cnt(L - x, W, q, p), () => gridRects(x, 0, L - x, W, q, p, gridRects(0, 0, x, W, p, q, [])));
      }
      for (let y = q; y < W; y += q) {
        take(cnt(L, y, p, q) + cnt(L, W - y, q, p), () => gridRects(0, y, L, W - y, q, p, gridRects(0, 0, L, y, p, q, [])));
      }
    }
    return best.n > 0 ? best.f() : [];
  }

  function centre(rects, L, W) {
    let mx = 0, my = 0;
    for (const r of rects) { mx = Math.max(mx, r.x + r.w); my = Math.max(my, r.y + r.d); }
    const ox = Math.floor((L - mx) / 2), oy = Math.floor((W - my) / 2);
    return rects.map(r => ({ x: r.x + ox, y: r.y + oy, w: r.w, d: r.d }));
  }

  // Does every rectangle in `top` rest well enough on the rectangles in `bottom`?
  function supportedBy(top, bottom, minSupport) {
    for (const t of top) {
      let area = 0, x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
      for (const b of bottom) {
        const ox = span(t.x, t.x + t.w, b.x, b.x + b.w), oy = span(t.y, t.y + t.d, b.y, b.y + b.d);
        if (ox > 0 && oy > 0) {
          area += ox * oy;
          x1 = Math.min(x1, Math.max(t.x, b.x)); x2 = Math.max(x2, Math.min(t.x + t.w, b.x + b.w));
          y1 = Math.min(y1, Math.max(t.y, b.y)); y2 = Math.max(y2, Math.min(t.y + t.d, b.y + b.d));
        }
      }
      const cx = t.x + t.w / 2, cy = t.y + t.d / 2;
      if (area < minSupport * t.w * t.d - 1e-6 || cx < x1 || cx > x2 || cy < y1 || cy > y2) return false;
    }
    return true;
  }

  const patternKey = rects => rects.map(r => [r.x, r.y, r.w, r.d].join(',')).sort().join('|');

  // Best single-product layer for this pallet: footprint orientation, pattern and interlock.
  function layerPlan(p, ctx) {
    const opts = p.upright ? [[p.l, p.w, p.h]] : [[p.l, p.w, p.h], [p.l, p.h, p.w], [p.w, p.h, p.l]];
    let best = null;
    for (const [a, b, h] of opts) {
      if (h > ctx.maxH) continue;
      const rects = bestPattern(ctx.UL, ctx.UW, a, b);
      if (!rects.length) continue;
      const n = rects.length;
      const byWeight = p.wt > 0 ? Math.floor(ctx.maxW / (p.wt * n)) : Infinity;
      // A column of this box type: the bottom box carries every box above it.
      const byLoad = p.cap < Infinity && p.wt > 0 ? Math.floor(p.cap / p.wt + 1e-9) + 1 : Infinity;
      const layersPerPallet = Math.min(Math.floor(ctx.maxH / h), byWeight, byLoad);
      if (layersPerPallet < 1) continue;
      const perPallet = n * layersPerPallet;
      const pallets = Math.ceil(p.qty / perPallet);
      const lastHeight = Math.ceil((p.qty - (pallets - 1) * perPallet) / n) * h;
      const score = pallets * 1e7 + lastHeight * 10 - n;
      if (!best || score < best.score) best = { rects, h, count: n, layersPerPallet, score };
    }
    if (!best) return null;
    best.rects = centre(best.rects, ctx.UL, ctx.UW);
    best.mirror = best.rects.map(r => ({ x: ctx.UL - r.x - r.w, y: ctx.UW - r.y - r.d, w: r.w, d: r.d }));
    best.mirrorOK = ctx.interlock && patternKey(best.rects) !== patternKey(best.mirror) &&
      supportedBy(best.mirror, best.rects, ctx.minSupport) && supportedBy(best.rects, best.mirror, ctx.minSupport);
    return best;
  }

  /* ------------------------------------------------------------------ pallet state */

  function newPallet() {
    return {
      boxes: [], weight: 0, top: 0, flat: true, capped: false,
      eps: [{ x: 0, y: 0, z: 0, k: '0,0,0' }],
      fail: new Map(), closed: new Set(), lastPid: null, layerIdx: 0,
    };
  }

  // cap: most weight (kg) this box may carry on top. load: what it carries now. sup: the boxes it rests on,
  // with the area resting on each (only kept when some box type has a limit).
  const mkBox = (it, x, y, z, dx, dy, dz) =>
    ({ pid: it.pid, x, y, z, dx, dy, dz, wt: it.wt, stackable: it.stackable, cap: it.cap, load: 0, sup: null, supA: 0 });

  /* ------------------------------------------------------------------ weight on top of each box */
  // Only tracked when some box type has a "max on top" limit. Every box passes what it carries, its own weight
  // included, to the boxes it rests on, shared in proportion to the area resting on each one.

  // Boxes touching a footprint from below (under) and from above (over), each with the touching area.
  function touching(st, x, y, z, dx, dy, dz) {
    const under = [], over = [], x2 = x + dx, y2 = y + dy, z2 = z + dz;
    let area = 0;
    for (const b of st.boxes) {
      const bz2 = b.z + b.dz;
      if (bz2 !== z && b.z !== z2) continue;
      const ox = Math.min(x2, b.x + b.dx) - Math.max(x, b.x);
      if (ox <= 0) continue;
      const oy = Math.min(y2, b.y + b.dy) - Math.max(y, b.y);
      if (oy <= 0) continue;
      if (bz2 === z) { under.push({ b, a: ox * oy }); area += ox * oy; } else over.push({ b, a: ox * oy });
    }
    return { under, area, over };
  }

  // The share of the boxes above that a box slid in under them would take.
  const fromAbove = over => over.reduce((t, o) => t + (o.b.wt + o.b.load) * o.a / (o.b.supA + o.a), 0);

  // Pass weight down the stack: items are [boxes under, their total area, kg]. With commit false, only check
  // that no box would carry more than its limit; with commit true, add it to each box's load.
  function passDown(items, commit) {
    const add = new Map();
    let todo = [];
    const give = (under, area, w) => {
      for (const s of under) {
        const d = w * s.a / area, cur = add.get(s.b);
        if (cur === undefined) { add.set(s.b, d); todo.push(s.b); } else add.set(s.b, cur + d);
      }
    };
    for (const [under, area, w] of items) if (under.length && w > 0) give(under, area, w);
    while (todo.length) {
      // Highest boxes first: all they carry is counted before they pass it on.
      let z = -1;
      for (const b of todo) if (b.z > z) z = b.z;
      const now = todo.filter(b => b.z === z);
      todo = todo.filter(b => b.z !== z);
      for (const b of now) {
        const d = add.get(b);
        if (commit) b.load += d;
        else if (b.load + d > b.cap + 1e-9) return false;
        if (b.sup && b.sup.length) give(b.sup, b.supA, d);
      }
    }
    return true;
  }

  // Would box `it` at this spot keep every box within its limit (itself included, if slid under others)?
  function loadFits(st, x, y, z, dx, dy, dz, it) {
    const t = touching(st, x, y, z, dx, dy, dz);
    const above = t.over.length ? fromAbove(t.over) : 0;
    if (above > it.cap + 1e-9) return false;
    return !st.capped || passDown([[t.under, t.area, it.wt + above]], false);
  }

  // Record a placed box's supports and pass its weight (and anything it took over from above) down the stack.
  function settle(st, b) {
    const t = touching(st, b.x, b.y, b.z, b.dx, b.dy, b.dz);
    b.sup = t.under; b.supA = t.area;
    if (t.over.length) {
      b.load = fromAbove(t.over);
      for (const o of t.over) { (o.b.sup || (o.b.sup = [])).push({ b, a: o.a }); o.b.supA += o.a; }
    }
    passDown([[t.under, t.area, b.wt + b.load]], true);
    if (b.cap < Infinity) st.capped = true;
  }

  const inside = (px, py, pz, b) =>
    px >= b.x && px < b.x + b.dx && py >= b.y && py < b.y + b.dy && pz >= b.z && pz < b.z + b.dz;

  function projX(st, x, y, z) {
    let v = 0;
    for (const b of st.boxes) {
      const e = b.x + b.dx;
      if (e <= x && e > v && y >= b.y && y < b.y + b.dy && z >= b.z && z < b.z + b.dz) v = e;
    }
    return v;
  }
  function projY(st, x, y, z) {
    let v = 0;
    for (const b of st.boxes) {
      const e = b.y + b.dy;
      if (e <= y && e > v && x >= b.x && x < b.x + b.dx && z >= b.z && z < b.z + b.dz) v = e;
    }
    return v;
  }
  function projZ(st, x, y, z) {
    let v = 0;
    for (const b of st.boxes) {
      const e = b.z + b.dz;
      if (e <= z && e > v && x >= b.x && x < b.x + b.dx && y >= b.y && y < b.y + b.dy) v = e;
    }
    return v;
  }

  // Place a box and refresh the extreme points (the candidate corners for the next box).
  function addBox(st, b, ctx) {
    if (ctx.loadLimits) settle(st, b);
    st.boxes.push(b);
    st.weight += b.wt;
    if (b.z + b.dz > st.top) st.top = b.z + b.dz;
    const keep = [], keys = new Set();
    for (const p of st.eps) if (!inside(p.x, p.y, p.z, b)) { keep.push(p); keys.add(p.k); }
    const x2 = b.x + b.dx, y2 = b.y + b.dy, z2 = b.z + b.dz;
    const cand = [
      [x2, b.y, b.z], [b.x, y2, b.z], [b.x, b.y, z2],
      [x2, projY(st, x2, b.y, b.z), b.z], [x2, b.y, projZ(st, x2, b.y, b.z)],
      [projX(st, b.x, y2, b.z), y2, b.z], [b.x, y2, projZ(st, b.x, y2, b.z)],
      [projX(st, b.x, b.y, z2), b.y, z2], [b.x, projY(st, b.x, b.y, z2), z2],
    ];
    for (const [x, y, z] of cand) {
      if (x >= ctx.UL || y >= ctx.UW || z >= ctx.maxH) continue;
      const k = x + ',' + y + ',' + z;
      if (keys.has(k)) continue;
      let blocked = false;
      for (const o of st.boxes) if (inside(x, y, z, o)) { blocked = true; break; }
      if (blocked) continue;
      keys.add(k);
      keep.push({ x, y, z, k });
    }
    keep.sort((p, q) => p.z - q.z || p.y - q.y || p.x - q.x);
    st.eps = keep;
  }

  // Can box `it` go at (x,y,z) in this orientation? Returns -1 if not, else a contact score (bigger = snugger).
  function evaluate(st, x, y, z, dx, dy, dz, it, ctx) {
    const x2 = x + dx, y2 = y + dy, z2 = z + dz;
    if (x2 > ctx.UL || y2 > ctx.UW || z2 > (it.stackable ? ctx.capH : ctx.maxH)) return -1;
    if (st.weight + it.wt > ctx.maxW + 1e-9) return -1;
    let support = z === 0 ? dx * dy : 0, contact = 0;
    let sx1 = Infinity, sy1 = Infinity, sx2 = -Infinity, sy2 = -Infinity;
    const boxes = st.boxes;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      const bx2 = b.x + b.dx, by2 = b.y + b.dy;
      const ox = Math.min(x2, bx2) - Math.max(x, b.x);
      if (ox < 0) continue;
      const oy = Math.min(y2, by2) - Math.max(y, b.y);
      if (oy < 0) continue;
      const bz2 = b.z + b.dz;
      const oz = Math.min(z2, bz2) - Math.max(z, b.z);
      if (ox > 0 && oy > 0) {
        if (oz > 0) return -1;                       // overlap
        if (bz2 === z) {                              // resting on b
          if (!b.stackable) return -1;
          if (ctx.heavyBottom && it.wt > b.wt * HEAVY_RATIO + 1e-9) return -1;
          support += ox * oy;
          sx1 = Math.min(sx1, Math.max(x, b.x)); sx2 = Math.max(sx2, Math.min(x2, bx2));
          sy1 = Math.min(sy1, Math.max(y, b.y)); sy2 = Math.max(sy2, Math.min(y2, by2));
        } else if (b.z === z2) {                      // b would rest on this box (slid under an overhang)
          if (!it.stackable) return -1;
          if (ctx.heavyBottom && b.wt > it.wt * HEAVY_RATIO + 1e-9) return -1;
        }
      } else if (oz > 0) {
        contact += ox === 0 ? oy * oz : ox * oz;     // touching side faces
      }
    }
    if (z > 0) {
      if (support < ctx.minSupport * dx * dy - 1e-6) return -1;
      const cx = x + dx / 2, cy = y + dy / 2;
      if (cx < sx1 || cx > sx2 || cy < sy1 || cy > sy2) return -1;
    }
    if (ctx.loadLimits && (st.capped || it.cap < Infinity) && !loadFits(st, x, y, z, dx, dy, dz, it)) return -1;
    if (x === 0) contact += dy * dz;
    if (x2 === ctx.UL) contact += dy * dz;
    if (y === 0) contact += dx * dz;
    if (y2 === ctx.UW) contact += dx * dz;
    return contact + support;
  }

  // Best extreme point for one box on one pallet. mode 'contact': lowest level, then snuggest.
  // mode 'rows': lowest level, then back-to-front, left-to-right.
  function bestSpot(st, it, ctx, mode) {
    if (st.closed.has(it.pid)) return null;
    let failed = st.fail.get(it.pid);
    if (!failed) st.fail.set(it.pid, failed = new Set());
    let best = null;
    for (const p of st.eps) {
      if (best && (p.z > best.z || mode === 'rows')) break;
      if (failed.has(p.k)) continue;
      let ok = false;
      for (const o of it.orients) {
        const c = evaluate(st, p.x, p.y, p.z, o[0], o[1], o[2], it, ctx);
        if (c < 0) continue;
        ok = true;
        if (!best || c > best.c) best = { x: p.x, y: p.y, z: p.z, o, c };
      }
      if (!ok) failed.add(p.k);
    }
    if (!best) st.closed.add(it.pid);
    return best;
  }

  function put(st, it, s, ctx) {
    addBox(st, mkBox(it, s.x, s.y, s.z, s.o[0], s.o[1], s.o[2]), ctx);
    st.flat = false;
    st.lastPid = null;
  }

  // Place `count` boxes of one product. A new pallet is opened when nothing fits. spread:
  //  0  first-fit, pallets in the order they were opened (fill one pallet at a time)
  //  1  first-fit, lowest pallet first, chosen once per product (products stay together, pallets rise evenly)
  //  2  every box goes to the lowest spot on any pallet (all pallets rise level)
  function packEP(pallets, it, count, ctx, mode, unplaced, spread) {
    const order = spread === 1 ? pallets.slice().sort((a, b) => a.top - b.top || a.weight - b.weight) : pallets;
    for (let n = 0; n < count; n++) {
      let done = false;
      if (spread === 2) {
        let best = null, at = null;
        for (const st of pallets) {
          const s = bestSpot(st, it, ctx, mode);
          if (s && (!best || s.z < best.z || (s.z === best.z && s.c > best.c))) { best = s; at = st; }
        }
        if (best) { put(at, it, best, ctx); done = true; }
      } else {
        for (const st of order) {
          const s = bestSpot(st, it, ctx, mode);
          if (s) { put(st, it, s, ctx); done = true; break; }
        }
      }
      if (done) continue;
      const st = newPallet();
      const s = bestSpot(st, it, ctx, mode);
      if (s) { put(st, it, s, ctx); pallets.push(st); if (order !== pallets) order.push(st); }
      else { unplaced.push({ it, count: count - n }); return; }
    }
  }

  /* ------------------------------------------------------------------ full layers */

  function layerRects(st, p, plan) {
    const idx = st.lastPid === p.pid ? st.layerIdx + 1 : 0;
    return { idx, rects: plan.mirrorOK && idx % 2 === 1 ? plan.mirror : plan.rects };
  }

  // Why a layer of this product cannot go on top of this pallet right now ('' = it can).
  function layerBlock(st, p, plan, ctx, rects, count) {
    if (!st.flat) return 'uneven';
    if (st.top + plan.h > ctx.capH) return 'height';
    if (st.weight + count * p.wt > ctx.maxW + 1e-9) return 'weight';
    for (let i = 0; i < count; i++) {
      const r = rects[i];
      if (evaluate(st, r.x, r.y, st.top, r.w, r.d, plan.h, p, ctx) < 0) return 'support';
    }
    if (ctx.loadLimits && st.capped) {
      // Each box was checked alone above; the boxes underneath carry the whole layer at once.
      const items = [];
      for (let i = 0; i < count; i++) {
        const r = rects[i], t = touching(st, r.x, r.y, st.top, r.w, r.d, plan.h);
        items.push([t.under, t.area, p.wt]);
      }
      if (!passDown(items, false)) return 'load';
    }
    return '';
  }

  const partRects = (rects, n) => rects.slice().sort((a, b) => a.y - b.y || a.x - b.x).slice(0, n);

  // Pallet that can take this (part) layer right now: keep stacking on the same product if possible
  // (neat columns, interlock), otherwise the lowest.
  function layerHome(cands, p, plan, ctx, n) {
    let best = null;
    for (const st of cands) {
      const lr = layerRects(st, p, plan);
      const rects = n == null ? lr.rects : partRects(lr.rects, n);
      if (layerBlock(st, p, plan, ctx, rects, rects.length)) continue;
      const same = st.lastPid === p.pid, bestSame = best && best.st.lastPid === p.pid;
      if (!best || (same && !bestSame) || (same === bestSame && st.top < best.st.top)) best = { st, idx: lr.idx, rects };
    }
    return best;
  }

  function putLayer(home, p, plan, ctx, full) {
    const st = home.st, z = st.top;
    for (const r of home.rects) addBox(st, mkBox(p, r.x, r.y, z, r.w, r.d, plan.h), ctx);
    if (full) { st.lastPid = p.pid; st.layerIdx = home.idx; } else { st.flat = false; st.lastPid = null; }
  }

  // Full layers of each product first (on flat tops), part layers next, then best-fit for the rest.
  // `target` pre-opens that many pallets and spreads layers over them; 0 fills one pallet at a time.
  // `spread` is how loose boxes are shared out (see packEP). `fillLast` keeps all part layers and loose
  // boxes until every full layer is down.
  function runLayers(order, ctx, mode, target, spread, fillLast) {
    const pallets = [], unplaced = [], rest = [];
    for (let i = 0; i < target; i++) pallets.push(newPallet());
    for (const p of order) {
      let left = p.qty;
      const plan = p.plan;
      if (plan) {
        let layers = Math.floor(left / plan.count);
        while (layers > 0) {
          let home = layerHome(target ? pallets : pallets.slice(-1), p, plan, ctx);
          if (!home) {
            const last = pallets[pallets.length - 1];
            let open = !last || layers >= plan.layersPerPallet;
            if (!open && !target && last.flat && last.boxes.length) {
              const why = layerBlock(last, p, plan, ctx, layerRects(last, p, plan).rects, plan.count);
              open = why === 'height' || why === 'weight' || why === 'load'; // this pallet is full: start the next one
            }
            if (open) {
              const st = newPallet();
              pallets.push(st);
              home = layerHome([st], p, plan, ctx);
            }
            if (!home) break;
          }
          putLayer(home, p, plan, ctx, true);
          layers--; left -= plan.count;
        }
        if (left > 0 && left < plan.count && !fillLast) {
          if (!pallets.length) pallets.push(newPallet());
          const home = layerHome(target ? pallets : pallets.slice(-1), p, plan, ctx, left);
          if (home) { putLayer(home, p, plan, ctx, false); left = 0; }
        }
      }
      if (left > 0) {
        if (fillLast) rest.push([p, left]);
        else packEP(pallets, p, left, ctx, mode, unplaced, spread);
      }
    }
    for (const [p, n] of rest) packEP(pallets, p, n, ctx, mode, unplaced, spread);
    return { pallets: pallets.filter(st => st.boxes.length), unplaced };
  }

  function runEP(order, ctx, mode, target, spread) {
    const pallets = [], unplaced = [];
    for (let i = 0; i < target; i++) pallets.push(newPallet());
    for (const p of order) packEP(pallets, p, p.qty, ctx, mode, unplaced, spread);
    return { pallets: pallets.filter(st => st.boxes.length), unplaced };
  }

  /* ------------------------------------------------------------------ orderings and strategies */

  const capKey = p => (p.cap === Infinity ? 1e15 : p.cap);
  const ORDERS = {
    weight: (a, b) => b.wt - a.wt || b.vol - a.vol || b.h - a.h,
    strength: (a, b) => capKey(b) - capKey(a) || b.wt - a.wt || b.vol - a.vol,
    height: (a, b) => b.h - a.h || b.l * b.w - a.l * a.w || b.wt - a.wt,
    volume: (a, b) => b.vol - a.vol || b.wt - a.wt,
    area: (a, b) => b.l * b.w - a.l * a.w || b.h - a.h || b.wt - a.wt,
  };
  // "Nothing on top" products always go last, so they end up on top.
  const ordered = (prods, key) => prods.slice().sort((a, b) => (b.stackable - a.stackable) || ORDERS[key](a, b));

  // Each strategy runs with target 0 (fill pallet by pallet) and, for mixed loads, with a target number of
  // pallets that it spreads the load over.
  const STRATEGIES = [
    { id: 'layers-weight', label: 'Full layers, heaviest first', run: (ps, ctx, n, sp) => runLayers(ordered(ps, 'weight'), ctx, 'contact', n, sp) },
    { id: 'fit-weight', label: 'Best fit, heaviest first', run: (ps, ctx, n, sp) => runEP(ordered(ps, 'weight'), ctx, 'contact', n, sp) },
    { id: 'rows-weight', label: 'Row by row, heaviest first', run: (ps, ctx, n, sp) => runEP(ordered(ps, 'weight'), ctx, 'rows', n, sp) },
    { id: 'layers-first', label: 'All full layers, then the rest', run: (ps, ctx, n, sp) => runLayers(ordered(ps, 'weight'), ctx, 'contact', n, sp, true) },
    { id: 'layers-height', label: 'Full layers, tallest first', run: (ps, ctx, n, sp) => runLayers(ordered(ps, 'height'), ctx, 'contact', n, sp) },
    { id: 'fit-height', label: 'Best fit, tallest first', run: (ps, ctx, n, sp) => runEP(ordered(ps, 'height'), ctx, 'contact', n, sp) },
    { id: 'fit-volume', label: 'Best fit, largest first', run: (ps, ctx, n, sp) => runEP(ordered(ps, 'volume'), ctx, 'contact', n, sp) },
    { id: 'fit-area', label: 'Best fit, widest base first', run: (ps, ctx, n, sp) => runEP(ordered(ps, 'area'), ctx, 'contact', n, sp) },
  ];
  // Bottom-to-top order for loads with "max on top" limits. Each step takes the box type that can carry the most
  // (then the heaviest), but only from those that would not leave a remaining type with nothing it may stand
  // on under heavy-at-bottom. So a heavy box with a low limit goes above the strong boxes and below lighter ones.
  // With `rand`, the strengths and weights it ranks by are jittered (the heavy-at-bottom check never is).
  function stackOrder(prods, ctx, rand) {
    const left = prods.filter(p => p.stackable), out = [];
    const jit = new Map(prods.map(p => [p, rand ? [0.6 + 0.8 * rand(), 0.75 + 0.5 * rand()] : [1, 1]]));
    while (left.length) {
      let pick = null, pk = null;
      for (const p of left) {
        const strands = ctx.heavyBottom && left.some(q => q !== p && q.wt > p.wt * HEAVY_RATIO + 1e-9);
        const k = [strands ? 0 : 1, capKey(p) * jit.get(p)[0], p.wt * jit.get(p)[1], p.vol];
        let better = !pick;
        for (let i = 0; !better && i < k.length && k[i] >= pk[i]; i++) better = k[i] > pk[i];
        if (better) { pick = p; pk = k; }
      }
      out.push(pick);
      left.splice(left.indexOf(pick), 1);
    }
    return out.concat(prods.filter(p => !p.stackable).sort(ORDERS.weight));
  }

  // Extra strategies when some box types have a "max on top" limit.
  const STRENGTH = [
    { id: 'layers-strength', label: 'Full layers, strongest first', run: (ps, ctx, n, sp) => runLayers(ordered(ps, 'strength'), ctx, 'contact', n, sp) },
    { id: 'fit-strength', label: 'Best fit, strongest first', run: (ps, ctx, n, sp) => runEP(ordered(ps, 'strength'), ctx, 'contact', n, sp) },
    { id: 'layers-stack', label: 'Full layers, by strength and weight', run: (ps, ctx, n, sp) => runLayers(stackOrder(ps, ctx), ctx, 'contact', n, sp) },
    { id: 'fit-stack', label: 'Best fit, by strength and weight', run: (ps, ctx, n, sp) => runEP(stackOrder(ps, ctx), ctx, 'contact', n, sp) },
  ];

  /* ------------------------------------------------------------------ scoring and output */

  // Support area, heaviest-on-lighter flag and supporters for each box on a pallet.
  function supportInfo(boxes) {
    return boxes.map(b => {
      if (b.z === 0) return { ratio: 1, heavy: false };
      let area = 0, heavy = false;
      for (const s of boxes) {
        if (s.z + s.dz !== b.z) continue;
        const ox = span(b.x, b.x + b.dx, s.x, s.x + s.dx), oy = span(b.y, b.y + b.dy, s.y, s.y + s.dy);
        if (ox > 0 && oy > 0) { area += ox * oy; if (b.wt > s.wt * HEAVY_RATIO + 1e-9) heavy = true; }
      }
      return { ratio: area / (b.dx * b.dy), heavy };
    });
  }

  // Weight (kg) resting on top of each box in the finished stack, passed down in proportion to contact area.
  function loadsOf(boxes) {
    const load = new Map(boxes.map(b => [b, 0]));
    for (const b of boxes.slice().sort((p, q) => q.z - p.z)) {
      if (b.z === 0) continue;
      const total = b.wt + load.get(b), under = [];
      let area = 0;
      for (const s of boxes) {
        if (s.z + s.dz !== b.z) continue;
        const ox = span(b.x, b.x + b.dx, s.x, s.x + s.dx), oy = span(b.y, b.y + b.dy, s.y, s.y + s.dy);
        if (ox > 0 && oy > 0) { under.push([s, ox * oy]); area += ox * oy; }
      }
      for (const [s, a] of under) load.set(s, load.get(s) + total * a / area);
    }
    return load;
  }

  function palletMetrics(st) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, w = 0, cx = 0, cy = 0;
    for (const b of st.boxes) {
      minX = Math.min(minX, b.x); minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.dx); maxY = Math.max(maxY, b.y + b.dy);
      const m = b.wt || b.dx * b.dy * b.dz * 1e-12; // weightless boxes balance by volume
      w += m; cx += m * (b.x + b.dx / 2); cy += m * (b.y + b.dy / 2);
    }
    cx /= w; cy /= w;
    const sup = supportInfo(st.boxes);
    return {
      minX, minY, maxX, maxY, sup,
      cogOff: Math.hypot(cx - (minX + maxX) / 2, cy - (minY + maxY) / 2),
      levels: new Set(st.boxes.map(b => b.z)).size,
      heavy: sup.filter(s => s.heavy).length,
      supportLoss: sup.reduce((t, s) => t + (1 - Math.min(1, s.ratio)), 0),
    };
  }

  // Lower is better. Unplaced boxes, then heavy-on-light (when that rule is on), then pallets; after that a
  // blend measured in millimetres of stack height: total height, separate levels, part-supported boxes,
  // off-centre weight and products mixed on the same pallet.
  function cost(res, ctx) {
    let unplaced = 0, heavy = 0, height = 0, levels = 0, loss = 0, cog = 0, mix = 0;
    for (const u of res.unplaced) unplaced += u.count;
    for (const st of res.pallets) {
      const m = st.metrics || (st.metrics = palletMetrics(st));
      heavy += m.heavy; height += st.top; levels += m.levels; loss += m.supportLoss; cog += m.cogOff;
      mix += new Set(st.boxes.map(b => b.pid)).size;
    }
    return unplaced * 1e9 + (ctx.heavyBottom ? heavy * 2e6 : 0) + res.pallets.length * 1e6 +
      height + levels * 5 + loss * 20 + cog * 0.2 + mix * 40;
  }

  // What matters most, in order: boxes left off, heavy boxes on lighter ones (when that rule is on), pallets.
  function rankOf(res, ctx) {
    let unplaced = 0, heavy = 0;
    for (const u of res.unplaced) unplaced += u.count;
    for (const st of res.pallets) heavy += (st.metrics || (st.metrics = palletMetrics(st))).heavy;
    return [unplaced, ctx.heavyBottom ? heavy : 0, res.pallets.length];
  }

  // A fingerprint of a plan's layout: the same whatever order the boxes were placed in or the pallets listed in,
  // so the same layout found by two strategies counts once.
  function signature(res, pidIdx) {
    const mixIn = (h, v) => Math.imul(h ^ (v | 0), 16777619);
    return res.pallets.map(st => {
      let sum = 0, xor = 0;
      for (const b of st.boxes) {
        let h = mixIn(mixIn(mixIn(mixIn(mixIn(mixIn(0x811c9dc5, pidIdx.get(b.pid) || 0), b.x), b.y), b.z), b.dx), b.dy);
        h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12;
        sum = (sum + (h >>> 0)) >>> 0; xor = (xor ^ h) >>> 0;
      }
      return `${st.boxes.length}.${sum.toString(36)}.${xor.toString(36)}`;
    }).sort().join('|');
  }

  function reasonFor(p, ctx) {
    if (p.wt > ctx.maxW) return 'Heavier than the pallet weight limit';
    const all = p.upright ? [[p.l, p.w, p.h], [p.w, p.l, p.h]]
      : [[p.l, p.w, p.h], [p.w, p.l, p.h], [p.l, p.h, p.w], [p.h, p.l, p.w], [p.w, p.h, p.l], [p.h, p.w, p.l]];
    if (!all.some(o => o[0] <= ctx.UL && o[1] <= ctx.UW)) return 'Too big for the pallet footprint';
    if (!all.some(o => o[0] <= ctx.UL && o[1] <= ctx.UW && o[2] <= ctx.maxH)) return 'Taller than the height limit';
    return '';
  }

  function orientations(p, ctx) {
    const raw = p.upright ? [[p.l, p.w, p.h], [p.w, p.l, p.h]]
      : [[p.l, p.w, p.h], [p.w, p.l, p.h], [p.l, p.h, p.w], [p.h, p.l, p.w], [p.w, p.h, p.l], [p.h, p.w, p.l]];
    const seen = new Set(), out = [];
    for (const o of raw) {
      const k = o.join('x');
      if (seen.has(k) || o[0] > ctx.UL || o[1] > ctx.UW || o[2] > ctx.maxH) continue;
      seen.add(k); out.push(o);
    }
    return out;
  }

  function prepare(input) {
    const pal = input.pallet || {}, opt = input.options || {};
    const L = Math.floor(num(pal.length, 0)), W = Math.floor(num(pal.width, 0));
    const o = Math.max(0, Math.floor(num(pal.overhang, 0)));
    const deck = Math.max(0, num(pal.deckHeight, 0));
    // useWeights false: stack by size alone. Box weights, the pallet weight limit, max on top and
    // heavy-at-bottom are all ignored, and every box counts as weighing nothing.
    const useWeights = opt.useWeights !== false;
    const maxW = useWeights && num(pal.maxWeight, 0) > 0 ? num(pal.maxWeight, 0) : Infinity;
    const ctx = {
      L, W, o, UL: L + 2 * o, UW: W + 2 * o, deck,
      maxH: Math.floor(num(pal.maxHeight, 0) - deck), maxW,
      capH: Infinity, // height limit for ordinary boxes; set lower to keep headroom for "nothing on top" boxes
      minSupport: Math.min(1, Math.max(0.3, num(opt.minSupport, 0.8))),
      interlock: opt.interlock !== false,
      heavyBottom: useWeights && opt.heavyBottom !== false,
      useWeights,
    };
    const prods = [], problems = [];
    (input.products || []).forEach((raw, i) => {
      const qty = Math.floor(num(raw.qty, 0));
      // maxLoad: kg that may rest on one box. Blank = no limit; 0 = nothing on top.
      const maxLoad = !useWeights || raw.maxLoad == null || raw.maxLoad === '' ? NaN : num(raw.maxLoad, NaN);
      const stackable = raw.stackable !== false && maxLoad !== 0;
      const p = {
        pid: raw.id != null ? String(raw.id) : String(i), name: raw.name || 'Box type ' + (i + 1),
        l: Math.ceil(num(raw.length, 0)), w: Math.ceil(num(raw.width, 0)), h: Math.ceil(num(raw.height, 0)),
        wt: useWeights ? Math.max(0, num(raw.weight, 0)) : 0, qty, upright: raw.upright !== false, stackable,
        cap: !stackable ? 0 : maxLoad > 0 ? maxLoad : Infinity,
      };
      if (qty <= 0) return;
      if (!(p.l > 0 && p.w > 0 && p.h > 0)) { problems.push({ pid: p.pid, name: p.name, count: qty, reason: 'Size is missing' }); return; }
      p.vol = p.l * p.w * p.h;
      const why = reasonFor(p, ctx);
      if (why) { problems.push({ pid: p.pid, name: p.name, count: qty, reason: why }); return; }
      p.orients = orientations(p, ctx);
      prods.push(p);
    });
    ctx.loadLimits = prods.some(p => p.stackable && p.cap < Infinity);
    return { ctx, prods, problems };
  }

  function solve(input) {
    const t0 = Date.now();
    const { ctx, prods, problems } = prepare(input);
    if (!(ctx.L > 0 && ctx.W > 0)) return { ok: false, error: 'Enter the pallet length and width.' };
    if (!(ctx.maxH > 0)) return { ok: false, error: 'The height limit must be more than the pallet deck height.' };
    ctx.capH = ctx.maxH;
    const total = prods.reduce((t, p) => t + p.qty, 0);
    if (total > MAX_BOXES) return { ok: false, error: `That is ${total.toLocaleString()} boxes; the limit is ${MAX_BOXES.toLocaleString()} per calculation.` };

    const budget = num(input.options && input.options.timeBudgetMs, 6000);
    for (const p of prods) p.plan = p.stackable ? layerPlan(p, ctx) : null;
    const tried = [];
    let best = null;
    // The cheapest few distinct plans are kept. Those that tie with the best on boxes left off, heavy boxes on
    // lighter ones and pallets used are the other options "Regenerate" steps through: options.variant 0 is the
    // best plan, 1 the next one, and so on, round and round.
    const variant = Math.max(0, Math.floor(num(input.options && input.options.variant, 0)));
    const POOL = 12, pool = [], pidIdx = new Map(prods.map((p, i) => [p.pid, i + 1]));
    const keep = (res, id, label, t) => {
      res.cost = cost(res, ctx);
      res.strategy = { id, label };
      res.rank = rankOf(res, ctx);
      tried.push({ id, label, pallets: res.pallets.length, cost: res.cost, ms: Date.now() - t });
      if (!best || res.cost < best.cost) best = res;
      res.sig = signature(res, pidIdx);
      const same = pool.findIndex(r => r.sig === res.sig);
      if (same < 0) pool.push(res);
      else if (res.cost < pool[same].cost) pool[same] = res;
      pool.sort((a, b) => a.cost - b.cost);
      if (pool.length > POOL) pool.length = POOL;
    };
    // "Nothing on top" boxes need clear space on top: also try capping the other boxes below that headroom.
    const tops = prods.filter(p => !p.stackable).map(p => Math.min(...p.orients.map(o => o[2])));
    const cap = tops.length ? ctx.maxH - Math.max(...tops) : 0;
    const caps = cap > 0 && prods.some(p => p.stackable) ? [ctx.maxH, cap] : [ctx.maxH];
    const attempt = (s, n, sp, capH) => {
      const t = Date.now();
      const c = capH && capH < ctx.maxH ? Object.assign({}, ctx, { capH }) : ctx;
      // Without weights, "heaviest first" orders fall back to the largest boxes first.
      const name = ctx.useWeights ? s.label : s.label.replace('heaviest first', 'largest first');
      const label = (n ? `${name}, ${sp === 2 ? 'levelled' : 'spread'} over ${n} pallets` : name) + (c === ctx ? '' : ', headroom kept on top');
      keep(s.run(prods, c, n, sp), s.id, label, t);
    };
    const strategies = ctx.loadLimits ? STRATEGIES.concat(STRENGTH) : STRATEGIES;
    // 1. Fill pallet by pallet.
    for (const capH of caps) for (const s of strategies) {
      if (best && Date.now() - t0 > budget) break;
      attempt(s, 0, 0, capH);
    }
    // 2. Mixed loads: aim for fewer pallets, or the same number better balanced, by spreading the load.
    if (prods.length > 1 && best.pallets.length > 1) {
      const vol = prods.reduce((t, p) => t + p.vol * p.qty, 0), wt = prods.reduce((t, p) => t + p.wt * p.qty, 0);
      const low = Math.max(1, Math.ceil(vol / (ctx.UL * ctx.UW * ctx.maxH)), Math.ceil(wt / ctx.maxW));
      const high = best.pallets.length;
      // Every target from the volume/weight lower bound up to the count already found; for big loads, a few.
      const targets = total <= 600 ? Array.from({ length: high - low + 1 }, (_, i) => low + i)
        : [...new Set([low, Math.ceil((low + high) / 2), high - 1, high])].filter(n => n >= low && n <= high).sort((a, b) => a - b);
      for (const n of targets) {
        if (Date.now() - t0 > budget) break;
        for (const capH of caps) for (const sp of [1, 2]) for (const s of strategies) {
          if (Date.now() - t0 > budget) break;
          attempt(s, n, sp, capH);
        }
        if (best.pallets.length <= n) break; // a lower count already worked; larger targets cannot beat it
      }
    }
    // 3. Mixed loads: a short search over shuffled product orders. Seeded from the input, so the same load
    //    always gives the same answer.
    if (prods.length > 1) {
      let seed = 7;
      for (const p of prods) seed = (seed * 31 + p.l * 7 + p.w * 13 + p.h * 17 + p.qty * 19 + Math.round(p.wt * 10)) % 2147483647;
      seed = seed || 1;
      const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      const runs = Math.min(48, Math.floor(12000 / Math.max(1, total)));
      for (let i = 0; i < runs && Date.now() - t0 <= budget; i++) {
        const t = Date.now();
        // With "max on top" limits, a third of the orders are jittered strength-and-weight orders and a third
        // put the strongest box types first.
        const r0 = ctx.loadLimits ? rand() : 1;
        let order;
        if (r0 < 1 / 3) order = stackOrder(prods, ctx, rand);
        else {
          const strong = r0 < 2 / 3;
          const key = new Map(prods.map(p => [p, (strong ? Math.min(p.cap, 1e6) * 1e4 : 0) + (ctx.heavyBottom ? p.wt * (0.8 + 0.4 * rand()) : rand())]));
          order = prods.slice().sort((a, b) => (b.stackable - a.stackable) || key.get(b) - key.get(a));
        }
        const pick = rand(), n = rand() < 0.4 ? 0 : Math.max(1, best.pallets.length - (rand() < 0.6 ? 1 : 0));
        const sp = n ? 1 + (rand() < 0.5 ? 1 : 0) : 0, mode = rand() < 0.8 ? 'contact' : 'rows';
        const res = pick < 0.5 ? runLayers(order, ctx, mode, n, sp, rand() < 0.3) : runEP(order, ctx, mode, n, sp);
        keep(res, 'search', 'Searched product orders', t);
      }
      // 4. When few plans tie with the best one, search some more at the best pallet count, so Regenerate has
      //    other layouts to offer (a better plan may turn up too).
      const ties = () => pool.filter(r => r.rank.every((v, i) => v === best.rank[i])).length;
      const more = Math.min(96, Math.floor(24000 / Math.max(1, total)));
      for (let i = 0; i < more && ties() < 4 && Date.now() - t0 <= budget; i++) {
        const t = Date.now();
        const key = new Map(prods.map(p => [p, ctx.heavyBottom ? p.wt * (0.7 + 0.6 * rand()) : rand()]));
        const order = ctx.loadLimits && rand() < 0.5 ? stackOrder(prods, ctx, rand)
          : prods.slice().sort((a, b) => (b.stackable - a.stackable) || key.get(b) - key.get(a));
        const n = best.pallets.length, sp = rand() < 0.5 ? 1 : 2, mode = rand() < 0.8 ? 'contact' : 'rows';
        const res = rand() < 0.5 ? runLayers(order, ctx, mode, n, sp, rand() < 0.3) : runEP(order, ctx, mode, n, sp);
        keep(res, 'search', 'Searched product orders', t);
      }
    }
    const tie = r => r.rank.every((v, i) => v === best.rank[i]);
    const options = pool.filter(tie); // cheapest first, so the best plan is option 1
    const chosen = options.length ? options[variant % options.length] : best;
    const out = build(chosen, ctx, prods, problems, tried, total, Date.now() - t0);
    out.plan = { option: Math.max(1, options.indexOf(chosen) + 1), of: Math.max(1, options.length) };
    return out;
  }

  function build(res, ctx, prods, problems, tried, total, ms) {
    const cube = ctx.UL * ctx.UW * ctx.maxH;
    const pallets = res.pallets.map(st => {
      const m = st.metrics || palletMetrics(st);
      // Centre the load on the pallet and move to pallet coordinates (deck corner = 0,0).
      const sx = (ctx.UL - (m.maxX + m.minX)) / 2 - ctx.o, sy = (ctx.UW - (m.maxY + m.minY)) / 2 - ctx.o;
      const loads = loadsOf(st.boxes);
      const boxes = st.boxes.map((b, i) => ({
        pid: b.pid, x: b.x + sx, y: b.y + sy, z: b.z, dx: b.dx, dy: b.dy, dz: b.dz, wt: b.wt,
        support: Math.round(Math.min(1, m.sup[i].ratio) * 100), heavyOnLight: m.sup[i].heavy,
        load: loads.get(b), maxLoad: b.cap === Infinity ? null : b.cap,
      }));
      boxes.sort((a, b) => a.z - b.z || a.y - b.y || a.x - b.x);
      const zs = [...new Set(boxes.map(b => b.z))].sort((a, b) => a - b);
      const levels = zs.map(z => ({ z, steps: [] }));
      const counts = {};
      let weight = 0, volume = 0, cx = 0, cy = 0, cz = 0;
      boxes.forEach((b, i) => {
        b.step = i + 1;
        b.level = zs.indexOf(b.z);
        levels[b.level].steps.push(b.step);
        counts[b.pid] = (counts[b.pid] || 0) + 1;
        weight += b.wt; volume += b.dx * b.dy * b.dz;
        const mm = b.wt || b.dx * b.dy * b.dz * 1e-12;
        cx += mm * (b.x + b.dx / 2); cy += mm * (b.y + b.dy / 2); cz += mm * (b.z + b.dz / 2);
      });
      const wsum = boxes.reduce((t, b) => t + (b.wt || b.dx * b.dy * b.dz * 1e-12), 0);
      cx /= wsum; cy /= wsum; cz /= wsum;
      return {
        boxes, levels, counts, weight, volume,
        loadHeight: st.top, totalHeight: st.top + ctx.deck,
        spaceUsed: volume / cube, density: st.top > 0 ? volume / (ctx.UL * ctx.UW * st.top) : 0,
        cog: { x: cx, y: cy, z: cz + ctx.deck }, cogOffset: { x: cx - ctx.L / 2, y: cy - ctx.W / 2 },
        heavyOnLight: boxes.filter(b => b.heavyOnLight).length,
        minSupport: boxes.reduce((t, b) => Math.min(t, b.support), 100),
      };
    });
    const unplaced = problems.slice();
    for (const u of res.unplaced) {
      unplaced.push({ pid: u.it.pid, name: u.it.name, count: u.count, reason: 'Could not be placed within the limits' });
    }
    const placed = pallets.reduce((t, p) => t + p.boxes.length, 0);
    const weight = pallets.reduce((t, p) => t + p.weight, 0);
    const volume = pallets.reduce((t, p) => t + p.volume, 0);
    const layerInfo = {};
    for (const p of prods) if (p.plan) layerInfo[p.pid] = { perLayer: p.plan.count, layerHeight: p.plan.h, interlock: p.plan.mirrorOK };
    return {
      ok: true, ms, strategy: res.strategy, tried, pallets, unplaced, layerInfo,
      totals: {
        pallets: pallets.length, boxes: total + problems.reduce((t, u) => t + u.count, 0), placed, weight, volume,
        spaceUsed: pallets.length ? volume / (cube * pallets.length) : 0,
      },
      usable: { length: ctx.UL, width: ctx.UW, height: ctx.maxH, overhang: ctx.o },
    };
  }

  return { solve, bestPattern, layerPlan, prepare, version: '1.1.0' };
}));
