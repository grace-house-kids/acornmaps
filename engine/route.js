'use strict';
// Fastest-route search on the phone: A* over the road graph, travel time in tenths of a second.
// The estimate (straight-line distance at the fastest speed in the data) never overestimates,
// so the route found is the fastest one in the data.
//
// The search goes road piece by road piece (edge-based), so turns can cost time: right turns a
// little, left turns more, U-turns only at dead ends, and OSM turn restrictions are obeyed.

(function (exports) {
  const E6 = 1e6;

  /** Binary min-heap of (id, key, payload) in typed arrays; duplicates allowed (lazy deletion). */
  class Heap {
    constructor(capacity) {
      this.v = new Int32Array(capacity);
      this.k = new Float64Array(capacity);
      this.x = new Float64Array(capacity);
      this.n = 0;
    }
    grow() {
      const v = new Int32Array(this.v.length * 2); v.set(this.v); this.v = v;
      const k = new Float64Array(this.k.length * 2); k.set(this.k); this.k = k;
      const x = new Float64Array(this.x.length * 2); x.set(this.x); this.x = x;
    }
    push(id, key, payload = 0) {
      if (this.n === this.v.length) this.grow();
      let i = this.n++;
      const V = this.v; const K = this.k; const X = this.x;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (K[p] <= key) break;
        V[i] = V[p]; K[i] = K[p]; X[i] = X[p]; i = p;
      }
      V[i] = id; K[i] = key; X[i] = payload;
    }
    pop() {   // returns id; key in this.lastKey, payload in this.lastX
      const V = this.v; const K = this.k; const X = this.x;
      const top = V[0]; this.lastKey = K[0]; this.lastX = X[0];
      const id = V[--this.n]; const key = K[this.n]; const x = X[this.n];
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= this.n) break;
        if (c + 1 < this.n && K[c + 1] < K[c]) c++;
        if (K[c] >= key) break;
        V[i] = V[c]; K[i] = K[c]; X[i] = X[c]; i = c;
      }
      V[i] = id; K[i] = key; X[i] = x;
      return top;
    }
  }

  // ---- Turns ----------------------------------------------------------------------------------
  // The direction you arrive in (bin of the edge you came along) against the one you leave in (bout
  // of the next edge); 256 = a full circle, positive = to the right.
  const STRAIGHT = 21;          // ≤ 30°: no cost
  const TURN = 96;              // ≤ 135°: a normal turn; beyond: sharp
  const UTURN = 114;            // > 160°: a U-turn
  const COST = { right: 40, left: 100, sharpRight: 100, sharpLeft: 200, uturn: 300 };   // tenths of a second

  /** Signed turn in 1/256ths of a circle, -128..127 (negative = left). */
  function turnOf(bin, bout) { return ((bout - bin + 384) & 255) - 128; }

  /** Cost of a turn where there's a choice of ways on (no cost on a plain bend). */
  function turnCost(a) {
    if (a >= -STRAIGHT && a <= STRAIGHT) return 0;
    if (a > 0) return a <= TURN ? COST.right : COST.sharpRight;
    return a >= -TURN ? COST.left : COST.sharpLeft;
  }

  /** Block holding edge e (the last lookup is remembered: consecutive edges are often in one block). */
  function edgeBlockOf(graph, e) {
    const c = graph._eb;
    if (c && e >= c.lo && e < c.hi) return c.b;
    const b = graph.edgeBlock(e);
    graph._eb = { b, lo: graph.blockEdge[b], hi: graph.blockEdge[b + 1] };
    return b;
  }

  // Heap payload: the edge's target vertex and its arrival direction, so a popped edge needs no
  // read of its own block (only the block it leads into).
  const NOBIN = 256;
  const packX = (v, bin) => v * 512 + bin;
  const xV = (x) => Math.floor(x / 512);
  const xBin = (x) => { const b = x % 512; return b === NOBIN ? -1 : b; };

  class Router {
    constructor(data) {
      this.d = data;
      this.heap = new Heap(1 << 16);
      this.noTurns = false;
    }

    /**
     * Ways on from vertex v (block blkV, index iv) after arriving along edge e in direction bin (-1:
     * unknown). Calls fn(f, extraCost) for each allowed next edge f: turn restrictions and U-turns are
     * left out (a U-turn only where it's the only way on: a dead end).
     */
    nextEdges(e, bin, blkV, iv, fn) {
      const k0 = blkV.off[iv]; const k1 = blkV.off[iv + 1];
      if (e < 0 || bin < 0 || !blkV.bout || this.noTurns) { for (let k = k0; k < k1; k++) fn(blkV.e0 + k, 0); return; }
      const d = this.d;
      let choices = 0;
      for (let k = k0; k < k1; k++) { const a = turnOf(bin, blkV.bout[k]); if (a <= UTURN && a >= -UTURN) choices++; }
      for (let k = k0; k < k1; k++) {
        const f = blkV.e0 + k; const a = turnOf(bin, blkV.bout[k]);
        const uturn = a > UTURN || a < -UTURN;
        if (uturn && choices > 0) continue;
        if (d.turnBanned(e, f)) continue;
        fn(f, uturn ? COST.uturn : choices >= 2 ? turnCost(a) : 0);
      }
    }

    /** Extra cost of going from edge e (arriving in direction bin) into edge f (block blkF); -1 if not allowed. */
    joinCost(e, bin, f, blkF) {
      if (e < 0 || f < 0 || bin < 0 || !blkF.bout || this.noTurns) return 0;
      if (this.d.turnBanned(e, f)) return -1;
      const a = turnOf(bin, blkF.bout[f - blkF.e0]);
      if (a > UTURN || a < -UTURN) return -1;
      return turnCost(a);
    }

    /**
     * Fastest route. Async: blocks of the graph are read from the card as the search reaches them.
     * @param {number | Array<{v, g, e?}>} from  a vertex, or start vertices with a cost (tenths of a
     *   second) to reach each, and optionally e = the edge you're on that arrives there (so the first
     *   turn counts too)
     * @param {number | Array<{v, g, e?}>} to  a vertex, or end vertices with the remaining cost from
     *   each, and optionally e = the edge from there towards the destination (the last turn counts)
     * @param {[lat, lon]} [toPoint]  where the route really ends (for the distance estimate)
     * @returns {Promise<null | {start, end, vertices, edges, edgeInfo, time (s), distance (m), explored, ms, reads}>}
     */
    async route(from, to, toPoint = null) {
      const r = await this.routeOnce(from, to, toPoint);
      if (r || this.noTurns) return r;
      // Turn rules left no way through (a restriction mapped wrongly, or a destination only reachable
      // by a U-turn): better a route with an odd turn than none.
      this.noTurns = true;
      try { return await this.routeOnce(from, to, toPoint); } finally { this.noTurns = false; }
    }

    async routeOnce(from, to, toPoint = null) {
      const starts = typeof from === 'number' ? [{ v: from, g: 0 }] : from;
      const targets = typeof to === 'number' ? [{ v: to, g: 0 }] : to;
      const d = this.d; const graph = d.graph;
      const t0 = Date.now(); const reads0 = graph.reads;
      const shift = graph.shift;
      // Search state per block of edges (the edges leaving that block's vertices): cost so far, the
      // edge before, settled. Float32 is exact: all costs are whole tenths of a second (< 2^24).
      const state = new Map();
      const st = (b, m) => {
        let s = state.get(b);
        if (!s) {
          s = { g: new Float32Array(m).fill(Infinity), pred: new Int32Array(m).fill(-1), done: new Uint8Array(m) };
          state.set(b, s);
        }
        return s;
      };
      const load = async (b) => graph.peek(b) || graph.load(b);
      const tail = new Map();
      for (const t of targets) { const h = tail.get(t.v); if (!h || t.g < h.g) tail.set(t.v, t); }
      let toLat; let toLon;
      if (toPoint) { toLat = Math.round(toPoint[0] * E6); toLon = Math.round(toPoint[1] * E6); }
      else { const c = await graph.vertex(targets[0].v); toLat = Math.round(c[0] * E6); toLon = Math.round(c[1] * E6); }
      const k = Math.cos(toLat / E6 * Math.PI / 180);
      // tenths of a second per microdegree at top speed (0.1105 m per microdegree of latitude is the
      // smallest anywhere in the region; 1% margin).
      const perUnit = (0.1105 / d.maxSpeed) * 10 * 0.99;
      const hAt = (la, lo) => { const dy = la - toLat; const dx = (lo - toLon) * k; return Math.fround(Math.sqrt(dy * dy + dx * dx) * perUnit); };
      const binOf = (blk, i) => (blk.bin ? blk.bin[i] : NOBIN);
      const heap = this.heap; heap.n = 0;
      let best = Infinity; let endEdge = -1; let endV = -1; let endStart = null;
      // Arriving at an end vertex along edge e: add the remaining cost (and the turn into the last piece).
      const arrive = async (e, bin, v, g) => {
        const t = tail.get(v);
        let extra = 0;
        if (t.e != null && t.e >= 0) {
          extra = this.joinCost(e, bin, t.e, await load(edgeBlockOf(graph, t.e)));
          if (extra < 0) return;
        }
        if (g + extra + t.g < best) { best = g + extra + t.g; endEdge = e; endV = v; endStart = null; }
      };
      const push = (blkV, kk, nd, pred) => {
        const S = st(blkV.b, blkV.m);
        if (nd < S.g[kk] && !S.done[kk]) {
          S.g[kk] = nd; S.pred[kk] = pred;
          heap.push(blkV.e0 + kk, nd + hAt(blkV.tlat[kk], blkV.tlon[kk]), packX(blkV.target[kk], binOf(blkV, kk)));
        }
      };
      // Seeds: the edge you're on (arriving at the start vertex), or every way out of the start vertex.
      for (const s of starts) {
        if (tail.has(s.v)) { const t = tail.get(s.v); if (s.g + t.g < best) { best = s.g + t.g; endEdge = -1; endV = s.v; endStart = s; } }
        if (s.e != null && s.e >= 0) {
          const blkE = await load(edgeBlockOf(graph, s.e));
          push(blkE, s.e - blkE.e0, s.g, -2);              // -2: the edge you're on, not part of the route
        } else {
          const blkV = await load(s.v >>> shift); const iv = s.v - blkV.v0;
          for (let kk = blkV.off[iv]; kk < blkV.off[iv + 1]; kk++) push(blkV, kk, s.g + blkV.time[kk], -1);
        }
      }
      let explored = 0;
      while (heap.n) {
        const e = heap.pop();
        const key = heap.lastKey; const x = heap.lastX;
        if (key >= best) break;                         // nothing left can beat the best arrival
        const b = edgeBlockOf(graph, e); const S = state.get(b); const ie = e - graph.blockEdge[b];
        if (S.done[ie]) continue;                       // already settled (the estimate is consistent)
        S.done[ie] = 1;
        explored++;
        const ge = S.g[ie]; const v = xV(x); const bin = xBin(x);
        if (tail.has(v)) await arrive(e, bin, v, ge);
        let blkV = graph.peek(v >>> shift);
        if (!blkV) blkV = await graph.load(v >>> shift);   // the only read in the loop: a new map block
        this.nextEdges(e, bin, blkV, v - blkV.v0, (f, extra) => push(blkV, f - blkV.e0, ge + extra + blkV.time[f - blkV.e0], e));
      }
      if (best === Infinity) return null;
      // Walk back along the edges used.
      const edges = [];
      let start;
      if (endEdge < 0) start = endV;
      else {
        for (let y = endEdge; ;) {
          const b = edgeBlockOf(graph, y); const p = state.get(b).pred[y - graph.blockEdge[b]];
          if (p === -2) { start = (await graph.edge(y)).target; break; }   // the edge you were on
          edges.push(y);
          if (p === -1) break;
          y = p;
        }
        edges.reverse();
      }
      const edgeInfo = []; const verts = [];
      for (let j = 0; j < edges.length; j++) {
        const ed = await graph.edge(edges[j]);
        if (j === 0) { if (start === undefined) start = ed.from; verts.push(ed.from); }
        verts.push(ed.target);
        edgeInfo.push({ e: edges[j], from: ed.from, to: ed.target, seg: ed.seg, time: ed.time });
      }
      const end = edges.length ? verts[verts.length - 1] : endV;
      if (!verts.length) verts.push(start);
      const headStart = (endStart || starts.find((s) => s.v === start) || { g: 0 }).g;
      const distance = await Router.details(d, edgeInfo);
      return { start, end, vertices: verts, edges, edgeInfo, time: (best - headStart) / 10, distance, explored,
        ms: Date.now() - t0, reads: graph.reads - reads0 };
    }

    /**
     * Dijkstra outwards from `starts` (with turns), collecting the goal vertices it reaches (for long
     * routes: the pack's portals onto the backbone). Stops `slack` (0.1 s) after the first goal, after
     * `maxGoals` goals, or after `maxExplored` edges. reverse: towards the starts instead (no turn
     * rules; see exploreNodes).
     * @returns {Promise<{found: Array<{v, g}>, path: function(number): Promise<{edges, verts}>, explored, ms}>}
     */
    async explore(starts, isGoal, opts = {}) {
      if (opts.reverse) return this.exploreNodes(starts, isGoal, opts);
      const { slack = 6000, maxGoals = 400, maxExplored = 80000 } = opts;
      const graph = this.d.graph; const shift = graph.shift;
      const t0 = Date.now();
      const state = new Map();
      const st = (b, m) => {
        let s = state.get(b);
        if (!s) { s = { g: new Float32Array(m).fill(Infinity), pred: new Int32Array(m).fill(-1), done: new Uint8Array(m) }; state.set(b, s); }
        return s;
      };
      const load = async (b) => graph.peek(b) || graph.load(b);
      const heap = this.heap; heap.n = 0;
      const push = (blkV, kk, nd, pred) => {
        const S = st(blkV.b, blkV.m);
        if (nd < S.g[kk] && !S.done[kk]) {
          S.g[kk] = nd; S.pred[kk] = pred;
          heap.push(blkV.e0 + kk, nd, packX(blkV.target[kk], blkV.bin ? blkV.bin[kk] : NOBIN));
        }
      };
      const found = []; const goalEdge = new Map(); let limit = Infinity; let explored = 0;
      for (const s of starts) {
        if (isGoal(s.v) && !goalEdge.has(s.v)) { goalEdge.set(s.v, -1); found.push({ v: s.v, g: s.g }); if (found.length === 1) limit = s.g + slack; }
        if (s.e != null && s.e >= 0) {
          const blkE = await load(edgeBlockOf(graph, s.e)); push(blkE, s.e - blkE.e0, s.g, -2);
        } else {
          const blkV = await load(s.v >>> shift); const iv = s.v - blkV.v0;
          for (let kk = blkV.off[iv]; kk < blkV.off[iv + 1]; kk++) push(blkV, kk, s.g + blkV.time[kk], -1);
        }
      }
      while (heap.n) {
        const e = heap.pop(); const key = heap.lastKey; const x = heap.lastX;
        if (key > limit) break;
        const b = edgeBlockOf(graph, e); const S = state.get(b); const ie = e - graph.blockEdge[b];
        if (S.done[ie]) continue;
        S.done[ie] = 1;
        if (++explored > maxExplored) break;
        const v = xV(x); const bin = xBin(x);
        if (!goalEdge.has(v) && isGoal(v)) {
          goalEdge.set(v, e); found.push({ v, g: key });
          if (found.length === 1) limit = key + slack;
          if (found.length >= maxGoals) break;
        }
        let blkV = graph.peek(v >>> shift); if (!blkV) blkV = await graph.load(v >>> shift);
        this.nextEdges(e, bin, blkV, v - blkV.v0, (f, extra) => push(blkV, f - blkV.e0, key + extra + blkV.time[f - blkV.e0], e));
      }
      // The path from the starts to a goal vertex it reached.
      const path = async (v) => {
        const edges = []; let y = goalEdge.get(v);
        while (y != null && y >= 0) {
          const b = edgeBlockOf(graph, y); const p = state.get(b).pred[y - graph.blockEdge[b]];
          if (p === -2) break;
          edges.push(y); y = p;
        }
        edges.reverse();
        const verts = [];
        for (let j = 0; j < edges.length; j++) {
          const ed = await graph.edge(edges[j]);
          if (j === 0) verts.push(ed.from);
          verts.push(ed.target);
        }
        if (!verts.length) verts.push(v);
        return { edges, verts };
      };
      return { found, path, explored, ms: Date.now() - t0 };
    }

    /** Fill in each edge's road details (length, class, name, speed limit); returns the total length. */
    static async details(d, edgeInfo) {
      let distance = 0;
      // In batches: a cross-country route has thousands of edges, more than the record cache holds.
      for (let i = 0; i < edgeInfo.length; i += 2000) {
        const part = edgeInfo.slice(i, i + 2000);
        const recs = await d.segMany(part.map((ed) => ed.seg));
        for (const ed of part) {
          const r = recs.get(ed.seg & 0x7fffffff);
          ed.len = r.len; ed.cls = r.cls; ed.name = r.name; ed.speed = r.speed;
          distance += r.len;
        }
      }
      return distance;
    }

    /** Vertex-based Dijkstra without turn rules: the destination side of long routes, searched backwards. */
    async exploreNodes(starts, isGoal, { slack = 6000, maxGoals = 400, maxExplored = 80000, reverse = false } = {}) {
      const graph = this.d.graph; const shift = graph.shift; const mask = graph.mask; const size = mask + 1;
      const t0 = Date.now();
      const state = new Map();
      const st = (b) => {
        let s = state.get(b);
        if (!s) {
          s = { g: new Float32Array(size).fill(Infinity), via: new Int32Array(size).fill(-1), pred: new Int32Array(size).fill(-1), done: new Uint8Array(size) };
          state.set(b, s);
        }
        return s;
      };
      const heap = this.heap; heap.n = 0;
      for (const s of starts) {
        const S = st(s.v >>> shift); const i = s.v & mask;
        if (s.g < S.g[i]) { S.g[i] = s.g; heap.push(s.v, s.g); }
      }
      const found = []; let limit = Infinity; let explored = 0;
      while (heap.n) {
        const u = heap.pop(); const key = heap.lastKey;
        if (key > limit) break;
        const bu = u >>> shift; const iu = u & mask; const S = st(bu);
        if (S.done[iu] || key > S.g[iu]) continue;
        S.done[iu] = 1;
        if (++explored > maxExplored) break;
        if (isGoal(u)) {
          found.push({ v: u, g: S.g[iu] });
          if (found.length === 1) limit = S.g[iu] + slack;
          if (found.length >= maxGoals) break;
        }
        let blk = graph.peek(bu);
        if (!blk) blk = await graph.load(bu);
        const OFF = blk.off; const TGT = blk.target; const TIME = blk.time;
        for (let e = OFF[iu], stop = OFF[iu + 1]; e < stop; e++) {
          const v = TGT[e]; const nd = S.g[iu] + TIME[e];
          const T = st(v >>> shift); const iv = v & mask;
          if (nd < T.g[iv]) { T.g[iv] = nd; T.via[iv] = reverse ? -2 : blk.e0 + e; T.pred[iv] = u; heap.push(v, nd); }
        }
      }
      // The path from the starts to a vertex it reached (forward searches only).
      const path = async (v) => {
        const edges = []; const verts = [v];
        for (;;) {
          const S = state.get(v >>> shift); const i = v & mask;
          if (S.via[i] < 0) break;
          edges.push(S.via[i]); v = S.pred[i]; verts.push(v);
        }
        edges.reverse(); verts.reverse();
        return { edges, verts };
      };
      return { found, path, explored, ms: Date.now() - t0 };
    }

    /** The route's road shape as [lat, lon, lat, lon, ...] in degrees (reads shapes from the card). */
    async shape(result) {
      const shapes = await this.d.segmentShapes(result.edgeInfo.map((ed) => ed.seg));
      const out = [];
      for (const pts of shapes) {
        for (let i = out.length ? 1 : 0; i < pts.length; i++) out.push(pts[i][0], pts[i][1]);
      }
      return out;
    }
  }

  exports.Router = Router;
})(typeof module !== 'undefined' ? module.exports : window);
