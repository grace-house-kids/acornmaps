'use strict';
// Navigator map data, read straight from the SD card (nav/<region>/ from build_data.py; see FORMAT.md).
// Works on the phone (KaiOS device storage) and in Node (tests) via a pluggable file opener.

(function (exports) {
  const E6 = 1e6;
  const BB = 0x40000000;          // marks backbone ids (see NavData.attach)

  /**
   * Per-segment details (segp.bin, build_seg_pages.py): 24-byte records read a block of 4096 at a time
   * and kept in a small LRU cache, instead of whole arrays in RAM.
   */
  class SegPager {
    constructor(file, maxBlocks = 64) {
      this.file = file; this.maxBlocks = maxBlocks; this.blocks = new Map(); this.loading = new Map(); this.reads = 0;
    }

    async init() {
      const h = new Uint32Array(await this.file.slice(0, 16).arrayBuffer());
      this.n = h[2];
      return this;
    }

    load(b) {
      const have = this.blocks.get(b);
      if (have) { this.blocks.delete(b); this.blocks.set(b, have); return Promise.resolve(have); }
      let p = this.loading.get(b);
      if (!p) {
        const s0 = b * 4096; const cnt = Math.min(this.n, s0 + 4096) - s0;
        // One extra record (or the trailing total) so the last segment's shape end is known.
        const from = 16 + s0 * 24; const to = Math.min(this.file.size, from + cnt * 24 + 24);
        p = this.file.slice(from, to).arrayBuffer().then((buf) => {
          this.reads++;
          const blk = { s0, cnt, dv: new DataView(buf) };
          this.loading.delete(b);
          this.blocks.set(b, blk);
          while (this.blocks.size > this.maxBlocks) this.blocks.delete(this.blocks.keys().next().value);
          return blk;
        });
        this.loading.set(b, p);
      }
      return p;
    }

    static rec(blk, s) {
      const o = (s - blk.s0) * 24; const dv = blk.dv;
      const next = s - blk.s0 + 1 < blk.cnt || dv.byteLength >= o + 48 ? o + 44 : o + 24;
      return {
        cls: dv.getUint8(o), speed: dv.getUint8(o + 1), name: dv.getUint32(o + 4, true), len: dv.getFloat32(o + 8, true),
        from: dv.getUint32(o + 12, true), to: dv.getUint32(o + 16, true), a: dv.getUint32(o + 20, true), b: dv.getUint32(next, true)
      };
    }

    async get(s) { return SegPager.rec(await this.load(s >>> 12), s); }

    async getMany(ids) {
      const out = new Map();
      const blocks = [...new Set(ids.map((s) => s >>> 12))];
      await Promise.all(blocks.map((b) => this.load(b)));
      for (const s of ids) if (!out.has(s)) out.set(s, SegPager.rec(await this.load(s >>> 12), s));
      return out;
    }
  }

  /**
   * The routing graph, read from graphp.bin (build_graph_pages.py) a block at a time. A block = 4096
   * consecutive vertices (a compact patch of map: vertices are in Hilbert order) with their edges and
   * each edge target's coordinates. Loaded blocks are kept in an LRU cache.
   */
  class GraphPager {
    constructor(file, maxBlocks = 48) {
      this.file = file; this.maxBlocks = maxBlocks;
      this.blocks = new Map();          // b → block (Map order = least recently used first)
      this.loading = new Map();         // b → Promise
      this.reads = 0;
    }

    async init() {
      const head = new Uint32Array(await this.file.slice(0, 28).arrayBuffer());
      const [, version, nv, ne, shift, nblocks] = head;
      this.version = version;          // 2: per-edge turn directions (bin / bout)
      this.nv = nv; this.ne = ne; this.shift = shift; this.nblocks = nblocks; this.mask = (1 << shift) - 1;
      const dir = new Uint32Array(await this.file.slice(28, 28 + 8 * (nblocks + 1)).arrayBuffer());
      this.blockByte = dir.subarray(0, nblocks + 1);
      this.blockEdge = dir.subarray(nblocks + 1, 2 * (nblocks + 1));
      return this;
    }

    blockOf(v) { return v >>> this.shift; }

    /** Block b if it's in memory (and mark it recently used), else null. */
    peek(b) {
      const blk = this.blocks.get(b);
      if (blk) { this.blocks.delete(b); this.blocks.set(b, blk); }
      return blk || null;
    }

    async load(b) {
      const have = this.peek(b);
      if (have) return have;
      let p = this.loading.get(b);
      if (!p) {
        p = this.file.slice(this.blockByte[b], this.blockByte[b + 1]).arrayBuffer().then((buf) => {
          this.reads++;
          const v0 = b << this.shift;
          const n = Math.min(this.nv, v0 + (1 << this.shift)) - v0;
          const e0 = this.blockEdge[b]; const m = this.blockEdge[b + 1] - e0;
          let o = 0;
          const take = (T, k) => { const a = new T(buf, o, k); o += k * 4; return a; };
          const blk = {
            b, v0, n, e0, m,
            lat: take(Int32Array, n), lon: take(Int32Array, n), off: take(Uint32Array, n + 1),
            target: take(Uint32Array, m), time: take(Uint32Array, m), eseg: take(Uint32Array, m),
            tlat: take(Int32Array, m), tlon: take(Int32Array, m)
          };
          if (this.version >= 2) { blk.bin = new Uint8Array(buf, o, m); blk.bout = new Uint8Array(buf, o + m, m); }
          this.loading.delete(b);
          this.blocks.set(b, blk);
          while (this.blocks.size > this.maxBlocks) this.blocks.delete(this.blocks.keys().next().value);
          return blk;
        });
        this.loading.set(b, p);
      }
      return p;
    }

    async vertex(v) {
      const blk = await this.load(this.blockOf(v));
      return [blk.lat[v - blk.v0] / 1e6, blk.lon[v - blk.v0] / 1e6];
    }

    /** Outgoing edges of v: [{e (global id), target, time, seg (eseg), tlat, tlon}] */
    async edgesOf(v) {
      const blk = await this.load(this.blockOf(v));
      const i = v - blk.v0; const out = [];
      for (let k = blk.off[i]; k < blk.off[i + 1]; k++) {
        out.push({ e: blk.e0 + k, target: blk.target[k], time: blk.time[k], seg: blk.eseg[k], tlat: blk.tlat[k], tlon: blk.tlon[k] });
      }
      return out;
    }

    /** Block holding global edge e. */
    edgeBlock(e) {
      const E = this.blockEdge; let lo = 0; let hi = this.nblocks - 1;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (E[m] <= e) lo = m; else hi = m - 1; }
      return lo;
    }

    /** One edge by global id: {e, from, target, time, seg}. */
    async edge(e) {
      const blk = await this.load(this.edgeBlock(e));
      const k = e - blk.e0;
      let lo = 0; let hi = blk.n - 1;                  // source vertex: off[i] <= k < off[i+1]
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (blk.off[m] <= k) lo = m; else hi = m - 1; }
      return { e, from: blk.v0 + lo, target: blk.target[k], time: blk.time[k], seg: blk.eseg[k] };
    }
  }

  class NavData {
    /** @param {function(string): Promise<Blob>} open  returns the file at a path relative to the region folder */
    /**
     * @param {function(string): Promise<Blob>} open
     * @param {{lazyExits?: boolean}} [opts]  lazyExits: read exits.json only when a route needs it
     *   (the national one is megabytes of text; see ensureExits)
     */
    constructor(open, opts = {}) {
      this.open = open; this.lazyExits = !!opts.lazyExits;
      this.tileCache = new Map();
      this.tileOrder = [];
      this.nameCache = new Map();
    }

    async load(progress = () => {}) {
      const read = async (name) => (await this.open(name)).arrayBuffer();
      progress('Reading map info…');
      this.meta = JSON.parse(new TextDecoder().decode(await read('meta.json')));

      progress('Loading roads…');
      // The routing graph stays on the card in blocks (graphp.bin); only blocks the route search
      // reaches are loaded (see GraphPager).
      this.graph = await new GraphPager(await this.open('graphp.bin')).init();
      this.nv = this.graph.nv;
      this.ne = this.graph.ne;

      progress('Loading road index…');
      // Per-segment details stay on the card as fixed-size records (segp.bin, see SegPager); road
      // shapes are read from shapes.bin on demand.
      this.segs = await new SegPager(await this.open('segp.bin')).init();
      this.nseg = this.segs.n;
      this.shapesFile = await this.open('shapes.bin');
      this.shapeBase = 16;

      progress('Loading names…');
      const n = await read('names.bin');
      const count = new Uint32Array(n, 4, 2)[1];
      this.nameOff = new Uint32Array(n, 12, count + 1);
      this.nameBytes = new Uint8Array(n, 12 + (count + 1) * 4);
      this.decoder = new TextDecoder('utf-8');

      progress('Loading map index…');
      this.tileIdx = new Uint32Array(await read('tiles.idx'));
      this.tilesFile = await this.open('tiles.bin');

      progress('Loading places…');
      this.places = JSON.parse(new TextDecoder().decode(await read('places.json')));
      this.maxSpeed = this.meta.max_speed_mps;     // m/s, for the route search's estimate
      // Lane layouts (build_lanes.py); optional. Sparse: sorted segment ids + forward/backward string ids.
      try {
        const lb = await read('lanes.bin');
        const n = new Uint32Array(lb, 8, 1)[0];
        this.laneSeg = new Uint32Array(lb, 12, n);
        this.laneFwd = new Uint16Array(lb, 12 + 4 * n, n);
        this.laneBack = new Uint16Array(lb, 12 + 6 * n, n);
        this.laneStrings = JSON.parse(new TextDecoder().decode(await read('lanes.json'))).strings;
      } catch (_) { this.laneSeg = null; }
      // Turn restrictions (build_data.py write_turns): banned (arriving edge → leaving edge) pairs.
      try {
        const tb = await read('turns.bin');
        const n = new Uint32Array(tb, 8, 1)[0];
        this.turnFrom = new Uint32Array(tb, 12, n); this.turnTo = new Uint32Array(tb, 12 + 4 * n, n);
      } catch (_) { this.turnFrom = null; }
      this.exitSeg = null;
      if (!this.lazyExits) await this.ensureExits();
      return this;
    }

    /** Exit numbers and sign text on ramps (build_exits.py); optional, same layout as lanes. */
    async ensureExits() {
      if (this.bb) await this.bb.ensureExits();
      if (this.exitsTried) return;
      this.exitsTried = true;
      try {
        const read = async (name) => (await this.open(name)).arrayBuffer();
        const eb = await read('exits.bin');
        const n = new Uint32Array(eb, 8, 1)[0];
        const j = JSON.parse(new TextDecoder().decode(await read('exits.json')));
        this.exitStrings = j.strings; this.exitSay = j.say;
        this.exitFwd = new Uint16Array(eb, 12 + 4 * n, n);
        this.exitBack = new Uint16Array(eb, 12 + 6 * n, n);
        this.exitSeg = new Uint32Array(eb, 12, n);
      } catch (_) { this.exitSeg = null; }
    }

    /** Is turning from edge e onto edge f banned (no left turn, only straight on, ...)? */
    turnBanned(e, f) {
      const F = this.turnFrom;
      if (!F) return false;
      let lo = 0; let hi = F.length - 1;
      while (lo < hi) { const m = (lo + hi) >> 1; if (F[m] < e) lo = m + 1; else hi = m; }
      for (let i = lo; i < F.length && F[i] === e; i++) if (this.turnTo[i] === f) return true;
      return false;
    }

    /** turn:lanes string for travelling along segment seg (rev = against its shape order), or ''. */
    lanesOf(seg, rev) {
      if (seg & BB) return this.bb.lanesOf(seg ^ BB, rev);
      const S = this.laneSeg;
      if (!S) return '';
      let lo = 0; let hi = S.length - 1;
      while (lo <= hi) {
        const m = (lo + hi) >> 1;
        if (S[m] === seg) return this.laneStrings[rev ? this.laneBack[m] : this.laneFwd[m]] || '';
        if (S[m] < seg) lo = m + 1; else hi = m - 1;
      }
      return '';
    }

    // ---- The national backbone, alongside this pack ------------------------------------------
    // Long routes leave the pack and run on the backbone (a second NavData). Backbone ids (vertices,
    // edges, segments, names) carry the BB bit so one route, trip and set of turn steps can hold
    // roads from both; the methods below send tagged ids to the backbone.

    /** @param {NavData} bb  the backbone's data */
    attach(bb) { this.bb = bb; return this; }

    static tagRec(r) { return { ...r, name: r.name ? r.name | BB : 0, from: r.from | BB, to: r.to | BB }; }

    /** Outgoing edges of vertex v (pack or tagged backbone vertex). */
    async edgesOf(v) {
      if (!(v & BB)) return this.graph.edgesOf(v);
      return (await this.bb.graph.edgesOf(v ^ BB)).map((ed) => ({ ...ed, e: ed.e | BB, target: ed.target | BB, seg: (ed.seg | BB) >>> 0 }));
    }

    /** [lat, lon] of vertex v (pack or tagged backbone vertex). */
    vertex(v) { return v & BB ? this.bb.graph.vertex(v ^ BB) : this.graph.vertex(v); }

    /**
     * Exit number and sign on a ramp piece, travelling along segment seg (rev = against its shape order):
     * {ref ("115"), signRefs ["I 64 West"], signPlaces ["Louisville", ...], sayExit ("exit 115"), saySign} or null.
     */
    exitOf(seg, rev) {
      if (seg & BB) return this.bb ? this.bb.exitOf(seg ^ BB, rev) : null;
      const S = this.exitSeg;
      if (!S) return null;
      let lo = 0; let hi = S.length - 1;
      while (lo <= hi) {
        const m = (lo + hi) >> 1;
        if (S[m] === seg) {
          const k = rev ? this.exitBack[m] : this.exitFwd[m];
          if (!k) return null;
          const [ref, dref, dest] = this.exitStrings[k].split('\t');
          const list = (x) => x.split(';').map((t) => t.trim()).filter(Boolean);
          return { ref, signRefs: list(dref), signPlaces: list(dest), sayExit: this.exitSay[k][0], saySign: this.exitSay[k][1] };
        }
        if (S[m] < seg) lo = m + 1; else hi = m - 1;
      }
      return null;
    }

    name(id) {
      if (!id) return '';
      if (id & BB) return this.bb.name(id ^ BB);
      let s = this.nameCache.get(id);
      if (s === undefined) {
        s = this.decoder.decode(this.nameBytes.subarray(this.nameOff[id], this.nameOff[id + 1]));
        this.nameCache.set(id, s);
      }
      return s;
    }

    /** One segment's details: {cls, speed (mph, 0 unknown), name (id), len (m), from, to, a, b (shape points)}. */
    seg(ref) {
      const s = ref & 0x7fffffff;
      if (s & BB) return this.bb.seg(s ^ BB).then(NavData.tagRec);
      return this.segs.get(s);
    }

    /** Details of many segments at once: Map segment id → record. */
    async segMany(refs) {
      const ids = refs.map((r) => r & 0x7fffffff);
      const mine = ids.filter((s) => !(s & BB));
      if (mine.length === ids.length) return this.segs.getMany(ids);
      const out = mine.length ? await this.segs.getMany(mine) : new Map();
      const theirs = await this.bb.segMany(ids.filter((s) => s & BB).map((s) => s ^ BB));
      for (const [s, r] of theirs) out.set(s | BB, NavData.tagRec(r));
      return out;
    }

    async segmentName(ref) { return this.name((await this.seg(ref)).name); }

    /**
     * Shapes of many segments, read from the card in as few reads as possible.
     * @param {number[]} segRefs  segment id | (reversed << 31)
     * @returns {Promise<Array<Array<[lat, lon]>>>}  in the same order, each in travel direction
     */
    async segmentShapes(segRefs) {
      if (segRefs.some((r) => r & BB)) {
        // Split between pack and backbone, keeping the order.
        const isBB = segRefs.map((r) => (r & BB) !== 0);
        const mine = await this.segmentShapes(segRefs.filter((r, k) => !isBB[k]));
        const theirs = await this.bb.segmentShapes(segRefs.filter((r, k) => isBB[k]).map((r) => (r & ~BB) >>> 0));
        let i = 0; let j = 0;
        return isBB.map((b) => (b ? theirs[j++] : mine[i++]));
      }
      const recs = await this.segMany(segRefs);
      const ids = [...recs.keys()].sort((x, y) => recs.get(x).a - recs.get(y).a);
      // Merge nearby point ranges into one read (gaps under 16 KB).
      const ranges = [];
      for (const id of ids) {
        const a = recs.get(id).a; const b = recs.get(id).b;
        const last = ranges[ranges.length - 1];
        if (last && a * 8 - last.b * 8 < 16384) last.b = Math.max(last.b, b); else ranges.push({ a, b });
      }
      const pts = new Map();
      for (const r of ranges) {
        const buf = await this.shapesFile.slice(this.shapeBase + r.a * 8, this.shapeBase + r.b * 8).arrayBuffer();
        const arr = new Int32Array(buf);
        pts.set(r, arr);
      }
      const shapeOf = (id) => {
        const a = recs.get(id).a; const b = recs.get(id).b;
        for (const [r, arr] of pts) {
          if (a >= r.a && b <= r.b) {
            const out = [];
            for (let i = a; i < b; i++) out.push([arr[2 * (i - r.a)] / E6, arr[2 * (i - r.a) + 1] / E6]);
            return out;
          }
        }
        return [];
      };
      return segRefs.map((ref) => {
        const sh = shapeOf(ref & 0x7fffffff);
        return ref >>> 31 ? sh.reverse() : sh;
      });
    }

    // ---- Drawing tiles ---------------------------------------------------------

    cellOf(lat, lon) {
      const t = this.meta.tiles;
      return [Math.floor((lat - t.lat0) / t.deg), Math.floor((lon - t.lon0) / t.deg)];
    }

    /** Road runs in one grid cell: [{seg, cls, pts: Float64Array [lat, lon, ...]}]. Cached (LRU of 64). */
    async tile(row, col) {
      const t = this.meta.tiles;
      if (row < 0 || col < 0 || row >= t.rows || col >= t.cols) return [];
      const key = row * t.cols + col;
      if (this.tileCache.has(key)) return this.tileCache.get(key);
      const off = this.tileIdx[2 * key];
      const len = this.tileIdx[2 * key + 1];
      let runs = [];
      if (len) {
        const buf = await this.tilesFile.slice(off, off + len).arrayBuffer();
        const dv = new DataView(buf);
        const baseLat = t.lat0 + row * t.deg;
        const baseLon = t.lon0 + col * t.deg;
        const q = t.q / E6;
        const count = dv.getUint32(0, true);
        let p = 4;
        runs = new Array(count);
        for (let r = 0; r < count; r++) {
          const seg = dv.getUint32(p, true);
          const cls = dv.getUint8(p + 4);
          const np = dv.getUint16(p + 6, true);
          p += 8;
          const pts = new Float64Array(np * 2);
          for (let i = 0; i < np; i++) {
            pts[2 * i] = baseLat + dv.getInt16(p, true) * q;
            pts[2 * i + 1] = baseLon + dv.getInt16(p + 2, true) * q;
            p += 4;
          }
          runs[r] = { seg, cls, pts };
        }
      }
      this.tileCache.set(key, runs);
      this.tileOrder.push(key);
      if (this.tileOrder.length > 64) this.tileCache.delete(this.tileOrder.shift());
      return runs;
    }

    /** All road runs within radius (m) of a point (packOnly: without the backbone's, off the pack's edge). */
    async roadsNear(lat, lon, radius, packOnly = false) {
      const t = this.meta.tiles;
      const dLat = radius / 110540;
      const dLon = radius / (111320 * Math.cos(lat * Math.PI / 180));
      const [r0, c0] = this.cellOf(lat - dLat, lon - dLon);
      const [r1, c1] = this.cellOf(lat + dLat, lon + dLon);
      const out = [];
      let empty = false;
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const runs = await this.tile(r, c);
          if (!runs.length) empty = true;
          for (const run of runs) out.push(run);
        }
      }
      // Off the edge of the pack: the backbone's roads (tagged segment ids). Pack roads come first,
      // so where both have a road, the pack's wins ties.
      if (empty && this.bb && !packOnly) {
        for (const run of await this.bb.roadsNear(lat, lon, radius)) out.push({ seg: (run.seg | BB) >>> 0, cls: run.cls, pts: run.pts });
      }
      return out;
    }

    // ---- Snapping -------------------------------------------------------------------

    /** Nearest intersection to a point (linear scan over all vertices; ~tens of ms). */
    /** Nearest intersection, from the drawing tiles (the graph isn't all in memory). */
    async nearestVertex(lat, lon) {
      for (const radius of [300, 1500, 6000, 25000]) {
        const runs = await this.roadsNear(lat, lon, radius);
        let best = null; let bestD = Infinity;
        const k = Math.cos(lat * Math.PI / 180);
        for (const run of runs) {
          const p = run.pts;
          for (let i = 0; i < p.length; i += 2) {
            const d = (p[i] - lat) ** 2 + ((p[i + 1] - lon) * k) ** 2;
            if (d < bestD) { bestD = d; best = run; }
          }
        }
        if (!best) continue;
        // The nearer end of that road piece.
        const [shape] = await this.segmentShapes([best.seg]);
        const a = shape[0]; const b = shape[shape.length - 1];
        const da = (a[0] - lat) ** 2 + ((a[1] - lon) * k) ** 2; const db = (b[0] - lat) ** 2 + ((b[1] - lon) * k) ** 2;
        const rec = await this.seg(best.seg);
        return da <= db ? rec.from : rec.to;
      }
      return 0;
    }

    /**
     * Edges along segment `seg`: fwd = from→to (shape order), back = to→from; -1 if one-way; with their
     * travel times (tenths of a second).
     */
    async segmentEdges(seg) {
      const rec = await this.seg(seg);
      const a = rec.from; const b = rec.to;
      let fwd = -1; let back = -1; let fwdTime = 0; let backTime = 0;
      for (const ed of await this.edgesOf(a)) {
        if (ed.seg === seg && ed.target === b) { fwd = ed.e; fwdTime = ed.time; break; }
      }
      for (const ed of await this.edgesOf(b)) {
        if (ed.seg === ((seg | 0x80000000) >>> 0) && ed.target === a) { back = ed.e; backTime = ed.time; break; }
      }
      return { fwd, back, a, b, fwdTime, backTime };
    }

    /** Places whose name starts with (then contains) the query, best first. */
    /** Places whose name starts with (then contains) the query. "Boston, MA", "Boston MA" and
     *  "Boston Massachusetts" keep only that state's places (p.s; places without one always pass);
     *  a half-typed state after a comma ("Cynthiana, K") keeps the states it could be (KS, KY). */
    searchPlaces(query, limit = 30) {
      const q = query.trim().toLowerCase();
      if (!q) return this.places.slice(0, limit);
      const split = splitState(q);
      if (!split) return matchPlaces(this.places, q, limit, null);
      // Nothing in that state: the query as typed ("lake ma"), else the name in any state ("Boston, TX").
      for (const [name, st] of [[split.name, split.sts], [q, null], [split.name, null]]) {
        const found = matchPlaces(this.places, name, limit, st);
        if (found.length) return found;
      }
      return [];
    }
  }

  function matchPlaces(places, q, limit, sts) {
    const starts = [];
    const contains = [];
    for (const p of places) {
      if (sts && p.s && !sts.includes(p.s)) continue;
      const n = p.n.toLowerCase();
      if (n.startsWith(q)) starts.push(p);
      else if (contains.length < limit && n.includes(q)) contains.push(p);
      if (starts.length >= limit) break;
    }
    return starts.concat(contains).slice(0, limit);
  }

  const STATES = {
    AL: 'alabama', AK: 'alaska', AZ: 'arizona', AR: 'arkansas', CA: 'california', CO: 'colorado',
    CT: 'connecticut', DE: 'delaware', DC: 'district of columbia', FL: 'florida', GA: 'georgia',
    HI: 'hawaii', ID: 'idaho', IL: 'illinois', IN: 'indiana', IA: 'iowa', KS: 'kansas', KY: 'kentucky',
    LA: 'louisiana', ME: 'maine', MD: 'maryland', MA: 'massachusetts', MI: 'michigan', MN: 'minnesota',
    MS: 'mississippi', MO: 'missouri', MT: 'montana', NE: 'nebraska', NV: 'nevada', NH: 'new hampshire',
    NJ: 'new jersey', NM: 'new mexico', NY: 'new york', NC: 'north carolina', ND: 'north dakota',
    OH: 'ohio', OK: 'oklahoma', OR: 'oregon', PA: 'pennsylvania', RI: 'rhode island',
    SC: 'south carolina', SD: 'south dakota', TN: 'tennessee', TX: 'texas', UT: 'utah', VT: 'vermont',
    VA: 'virginia', WA: 'washington', WV: 'west virginia', WI: 'wisconsin', WY: 'wyoming', PR: 'puerto rico'
  };
  const STATE_NAMES = Object.entries(STATES).sort((a, b) => b[1].length - a[1].length);   // "west virginia" before "virginia"

  /**
   * The state at the end of a query (q lower case):
   *   "boston, ma" / "boston ma" / "boston, massachusetts" → {name: 'boston', st: 'MA', sts: ['MA']}
   *   "cynthiana, k" / "cynthiana, ken" (half-typed, after a comma) → {name: 'cynthiana', st: null, sts: ['KS', 'KY'] / ['KY']}
   *   "cynthiana," → {name: 'cynthiana', st: null, sts: null}
   * null if the query doesn't end in a state (or is only a state: "new york", "west virginia").
   */
  function splitState(q) {
    const whole = (name, st) => ({ name, st, sts: [st] });
    const m = /^(.*?)[\s,]+([a-z]{2})\.?$/.exec(q);
    if (m && m[1] && STATES[m[2].toUpperCase()]) return whole(m[1].replace(/[\s,]+$/, ''), m[2].toUpperCase());
    for (const [code, name] of STATE_NAMES) {
      if (q === name) return null;
      if (q.endsWith(name)) {
        const rest = q.slice(0, q.length - name.length);
        if (/[\s,]$/.test(rest) && rest.replace(/[\s,]+$/, '')) return whole(rest.replace(/[\s,]+$/, ''), code);
      }
    }
    // Still typing the state after a comma: every state whose code or name starts with what's there.
    const c = /^(.*[^\s,])\s*,\s*([a-z][a-z .]*)?$/.exec(q);
    if (c) {
      const pre = (c[2] || '').replace(/\.$/, '').trim();
      if (!pre) return { name: c[1], st: null, sts: null };
      const sts = Object.keys(STATES).filter((k) => k.toLowerCase().startsWith(pre) || STATES[k].startsWith(pre));
      if (sts.length) return { name: c[1], st: null, sts };
    }
    return null;
  }

  /** Map pack (region) for a state code: 'MA' → 'massachusetts', 'DC' → 'district-of-columbia'. */
  function stateRegion(code) { return STATES[code] ? STATES[code].replace(/ /g, '-') : null; }

  exports.splitState = splitState;
  exports.stateRegion = stateRegion;
  exports.NavData = NavData;
  exports.BB = BB;
  exports.GraphPager = GraphPager;
  exports.SegPager = SegPager;
})(typeof module !== 'undefined' ? module.exports : window);
