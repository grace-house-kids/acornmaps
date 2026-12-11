'use strict';
// Long routes: from the start through the detailed map pack out to the nearest backbone intersections
// ("portals"), across the national backbone's shortcut layer (ch.js), and in to the destination,
// joined into one ordinary route result (backbone ids tagged with BB; see NavData.attach) so Trip,
// turn steps and the voice work on it unchanged.

(function (exports) {
  const isNode = typeof module !== 'undefined';
  const { BB } = isNode ? require('./data.js') : window;
  const { Router } = isNode ? require('./route.js') : window;

  /** portals.bin (build/ch/build_portals.py): pack vertex ↔ backbone vertex / shortcut-layer id. */
  class Portals {
    constructor(buf) {
      const h = new Uint32Array(buf, 0, 4);
      if (h[1] !== 1) throw new Error('portals.bin: unknown version');
      const n = h[2]; this.n = n; this.bbCount = h[3];
      this.packV = new Uint32Array(buf, 16, n);
      this.chId = new Uint32Array(buf, 16 + 4 * n, n);
      this.bbV = new Uint32Array(buf, 16 + 8 * n, n);
      // Index sorted by backbone vertex, for "is this backbone junction one of the pack's?".
      const order = new Uint32Array(n); for (let i = 0; i < n; i++) order[i] = i;
      this.byBB = order.sort((a, b) => this.bbV[a] - this.bbV[b]);
    }

    static find(arr, x, idx = null) {
      let lo = 0; let hi = arr.length - 1;
      while (lo <= hi) {
        const m = (lo + hi) >> 1; const y = idx ? arr[idx[m]] : arr[m];
        if (y === x) return idx ? idx[m] : m;
        if (y < x) lo = m + 1; else hi = m - 1;
      }
      return -1;
    }

    /** Shortcut-layer id of pack vertex v, or -1 if it isn't a portal. */
    chOfPack(v) { const i = Portals.find(this.packV, v); return i < 0 ? -1 : this.chId[i]; }

    /** Pack vertex at backbone vertex b (untagged), or -1. */
    packOfBB(b) { const i = Portals.find(this.bbV, b, this.byBB); return i < 0 ? -1 : this.packV[i]; }
  }

  class LongRouter {
    /**
     * @param {NavData} data   the pack, with the backbone attached (data.bb)
     * @param {Router} router  the pack's router
     * @param {CH} ch          the backbone's shortcut layer
     * @param {Portals} portals
     * @param {Blob} chidFile  chid.bin: shortcut-layer id of each backbone vertex
     */
    constructor(data, router, ch, portals, chidFile) {
      this.d = data; this.router = router; this.ch = ch; this.portals = portals; this.chidFile = chidFile;
    }

    async chidOf(b) {
      return new Uint32Array(await this.chidFile.slice(4 * b, 4 * b + 4).arrayBuffer())[0];
    }

    /**
     * Fastest route where the start or the end (or both) is off the pack (backbone vertices, tagged).
     * Same arguments and result as Router.route.
     */
    async route(starts, ends, toPoint = null) {
      const t0 = Date.now(); const d = this.d; const P = this.portals;
      const isPortal = (v) => P.chOfPack(v) >= 0;
      const fromPack = !(starts[0].v & BB); const toPack = !(ends[0].v & BB);
      // 1. Ways onto the backbone: CH id → (cost so far, where it is).
      let sources; let head = null; const srcAt = new Map();
      if (fromPack) {
        head = await this.router.explore(starts, isPortal);
        sources = head.found.map((f) => { const c = P.chOfPack(f.v); srcAt.set(c, f.v); return { v: c, g: f.g }; });
      } else {
        sources = [];
        for (const s of starts) { const c = await this.chidOf(s.v ^ BB); srcAt.set(c, s.v); sources.push({ v: c, g: s.g }); }
      }
      let targets; const tgtAt = new Map();
      if (toPack) {
        const back = await this.router.explore(ends, isPortal, { reverse: true });
        targets = back.found.map((f) => { const c = P.chOfPack(f.v); tgtAt.set(c, f.v); return { v: c, g: f.g }; });
      } else {
        targets = [];
        for (const t of ends) { const c = await this.chidOf(t.v ^ BB); tgtAt.set(c, t.v); targets.push({ v: c, g: t.g }); }
      }
      if (!sources.length || !targets.length) return null;
      // 2. Across the backbone.
      const r = await this.ch.route(sources, targets);
      if (!r) return null;
      const bbEdges = await this.ch.unpack(r.chEdges);
      const bbg = d.bb.graph;
      const edgeInfo = [];
      // 3. Out of the pack: the search's own path to the portal it left by.
      let start; let headStart = 0;
      if (fromPack) {
        const pv = srcAt.get(r.source);
        const { edges, verts } = await head.path(pv);
        for (let j = 0; j < edges.length; j++) {
          const ed = await d.graph.edge(edges[j]);
          edgeInfo.push({ e: edges[j], from: verts[j], to: verts[j + 1], seg: ed.seg, time: ed.time });
        }
        start = verts[0];
      } else {
        start = srcAt.get(r.source);
      }
      headStart = starts.find((s) => s.v === start).g;
      for (const e of bbEdges) {
        const ed = await bbg.edge(e);
        edgeInfo.push({ e: e | BB, from: ed.from | BB, to: ed.target | BB, seg: (ed.seg | BB) >>> 0, time: ed.time });
      }
      // 4. Into the pack at the destination: an exact route from the portal the backbone arrived at.
      let end; let tailG;
      if (toPack) {
        const pv = tgtAt.get(r.target);
        const last = await this.router.route([{ v: pv, g: 0 }], ends, toPoint);
        if (!last) return null;
        for (const ed of last.edgeInfo) edgeInfo.push({ e: ed.e, from: ed.from, to: ed.to, seg: ed.seg, time: ed.time });
        end = last.end; tailG = ends.find((t) => t.v === end).g;
      } else {
        end = tgtAt.get(r.target); tailG = ends.find((t) => t.v === end).g;
      }
      const distance = await Router.details(d, edgeInfo);
      const time = (edgeInfo.reduce((s, ed) => s + ed.time, 0) + tailG) / 10;
      return { start, end, vertices: [], edges: edgeInfo.map((ed) => ed.e), edgeInfo, time, distance,
        explored: (head ? head.explored : 0) + r.settled, ms: Date.now() - t0, reads: r.reads, long: true, headStart };
    }
  }

  exports.Portals = Portals;
  exports.LongRouter = LongRouter;
})(typeof module !== 'undefined' ? module.exports : window);
