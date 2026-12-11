'use strict';
// Long routes on the national backbone with a contraction hierarchy (build/ch/: ch.c builds it,
// build_ch_pages.py writes chp.bin + chedges.bin). A query searches upward (towards more important
// intersections) from both ends and meets in the middle: a few hundred vertices for a cross-country
// route, read from a handful of blocks. The result is unpacked into ordinary backbone edges.

(function (exports) {
  /** Binary min-heap of (key, value). */
  class Heap {
    constructor() { this.k = []; this.v = []; }
    get n() { return this.k.length; }
    push(key, val) {
      const K = this.k; const V = this.v; let i = K.length; K.push(key); V.push(val);
      while (i) { const p = (i - 1) >> 1; if (K[p] <= key) break; K[i] = K[p]; V[i] = V[p]; i = p; }
      K[i] = key; V[i] = val;
    }
    pop() {
      const K = this.k; const V = this.v; const top = V[0]; this.lastKey = K[0];
      const lk = K.pop(); const lv = V.pop();
      if (K.length) {
        let i = 0;
        for (;;) {
          let c = 2 * i + 1; if (c >= K.length) break;
          if (c + 1 < K.length && K[c + 1] < K[c]) c++;
          if (K[c] >= lk) break;
          K[i] = K[c]; V[i] = V[c]; i = c;
        }
        K[i] = lk; V[i] = lv;
      }
      return top;
    }
  }

  class CH {
    /** @param {Blob} chp  chp.bin   @param {Blob} chedges  chedges.bin */
    constructor(chp, chedges, maxBlocks = 32) {
      this.file = chp; this.edgesFile = chedges; this.maxBlocks = maxBlocks;
      this.blocks = new Map(); this.loading = new Map(); this.reads = 0;
    }

    async init() {
      const h = new Uint32Array(await this.file.slice(0, 28).arrayBuffer());
      [, , this.nv, this.nblocks, this.shift, this.ncore] = h;
      this.blockByte = new Uint32Array(await this.file.slice(28, 28 + 4 * (this.nblocks + 1)).arrayBuffer());
      this.nedges = new Uint32Array(await this.edgesFile.slice(8, 12).arrayBuffer())[0];
      return this;
    }

    load(b) {
      const have = this.blocks.get(b);
      if (have) { this.blocks.delete(b); this.blocks.set(b, have); return Promise.resolve(have); }
      let p = this.loading.get(b);
      if (!p) {
        p = this.file.slice(this.blockByte[b], this.blockByte[b + 1]).arrayBuffer().then((buf) => {
          this.reads++;
          const v0 = b << this.shift; const n = Math.min(this.nv, v0 + (1 << this.shift)) - v0;
          let o = 0; const take = (k) => { const a = new Uint32Array(buf, o, k); o += 4 * k; return a; };
          const orig = take(n); const outOff = take(n + 1); const inOff = take(n + 1);
          const out = take(3 * outOff[n]); const inn = take(3 * inOff[n]);
          const blk = { v0, n, orig, outOff, inOff, out, inn };
          this.loading.delete(b);
          this.blocks.set(b, blk);
          // Core blocks (most important vertices) are small and used by every route: keep them.
          while (this.blocks.size > this.maxBlocks) {
            const old = [...this.blocks.keys()].find((k) => (k << this.shift) >= this.ncore);
            if (old === undefined) break;
            this.blocks.delete(old);
          }
          return blk;
        });
        this.loading.set(b, p);
      }
      return p;
    }

    /**
     * Fastest backbone path between sets of CH vertices.
     * @param {Array<{v, g}>} sources  CH ids with the cost (0.1 s) to reach each from the trip's start
     * @param {Array<{v, g}>} targets  CH ids with the cost from each to the trip's end
     * @returns {Promise<null | {cost, source, target, chEdges: number[]}>}  chEdges in travel order
     */
    async route(sources, targets) {
      const t0 = Date.now(); const r0 = this.reads;
      const D = [new Map(), new Map()]; const P = [new Map(), new Map()];   // dist, (CH edge, prev)
      const H = [new Heap(), new Heap()];
      for (const s of sources) if (!D[0].has(s.v) || s.g < D[0].get(s.v)) { D[0].set(s.v, s.g); H[0].push(s.g, s.v); }
      for (const t of targets) if (!D[1].has(t.v) || t.g < D[1].get(t.v)) { D[1].set(t.v, t.g); H[1].push(t.g, t.v); }
      let best = Infinity; let meet = -1; let settled = 0;
      while (H[0].n || H[1].n) {
        const m0 = H[0].n ? H[0].k[0] : Infinity; const m1 = H[1].n ? H[1].k[0] : Infinity;
        if (Math.min(m0, m1) >= best) break;
        const dir = m0 <= m1 ? 0 : 1;
        const u = H[dir].pop(); const du = H[dir].lastKey;
        if (du > D[dir].get(u)) continue;
        settled++;
        const other = D[1 - dir].get(u);
        if (other !== undefined && du + other < best) { best = du + other; meet = u; }
        const blk = await this.load(u >>> this.shift); const i = u - blk.v0;
        const off = dir === 0 ? blk.outOff : blk.inOff; const ent = dir === 0 ? blk.out : blk.inn;
        for (let k = off[i]; k < off[i + 1]; k++) {
          const v = ent[3 * k]; const nd = du + ent[3 * k + 1];
          const dv = D[dir].get(v);
          if (dv === undefined || nd < dv) { D[dir].set(v, nd); P[dir].set(v, [ent[3 * k + 2], u]); H[dir].push(nd, v); }
        }
      }
      if (meet < 0) return null;
      // Path: sources … meet (forward CH edges, reversed walk), then meet … targets.
      const fwd = []; let v = meet;
      while (P[0].has(v)) { const [e, prev] = P[0].get(v); fwd.push(e); v = prev; }
      const source = v; fwd.reverse();
      const bwd = []; v = meet;
      while (P[1].has(v)) { const [e, next] = P[1].get(v); bwd.push(e); v = next; }
      const target = v;
      return { cost: best, source, target, chEdges: fwd.concat(bwd), settled, reads: this.reads - r0, ms: Date.now() - t0 };
    }

    /** CH edges → backbone graph edge ids, in order (reads the shortcut table in batches). */
    async unpack(chEdges) {
      let level = chEdges.map((e) => ({ e }));
      const cache = new Map();
      for (let depth = 0; depth < 64; depth++) {
        const need = [...new Set(level.filter((x) => x.orig === undefined).map((x) => x.e))].filter((e) => !cache.has(e));
        if (!need.length && level.every((x) => x.orig !== undefined)) break;
        // Read the records in runs: the table is laid out depth-first (build_ch_pages.py), so a
        // shortcut's pieces follow it and one read of the next WINDOW records covers most of them.
        // Everything read is kept for the deeper levels.
        need.sort((a, b) => a - b);
        const WINDOW = 1024;
        for (let i = 0; i < need.length;) {
          if (cache.has(need[i])) { i++; continue; }
          let j = i; while (j + 1 < need.length && need[j + 1] - need[i] < WINDOW) j++;
          const a = need[i]; const b = Math.min(this.nedges, a + WINDOW, Math.max(need[j] + 1, a + WINDOW));
          const buf = await this.edgesFile.slice(16 + 20 * a, 16 + 20 * b).arrayBuffer();
          this.edgeReads = (this.edgeReads || 0) + 1;
          const dv = new DataView(buf);
          for (let k = 0; k < b - a; k++) {
            const o = 20 * k;
            if (!cache.has(a + k)) cache.set(a + k, { a: dv.getInt32(o + 12, true), b: dv.getInt32(o + 16, true) });
          }
          i = j + 1;
        }
        const next = [];
        for (const x of level) {
          if (x.orig !== undefined) { next.push(x); continue; }
          const r = cache.get(x.e);
          if (r.b === -1) next.push({ e: x.e, orig: r.a });
          else next.push({ e: r.a }, { e: r.b });
        }
        level = next;
      }
      return level.map((x) => x.orig);
    }
  }

  exports.CH = CH;
})(typeof module !== 'undefined' ? module.exports : window);
