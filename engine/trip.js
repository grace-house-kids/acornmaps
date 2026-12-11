'use strict';
// A computed route turned into something you can follow: shape points with cumulative
// distance and time, progress along it, off-route detection, and a simulated drive.

(function (exports) {
  const M_LAT = 110540;
  const M_LON = 111320;

  function metres(lat1, lon1, lat2, lon2) {
    const k = Math.cos((lat1 + lat2) / 2 * Math.PI / 180);
    const dy = (lat2 - lat1) * M_LAT; const dx = (lon2 - lon1) * M_LON * k;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function bearing(lat1, lon1, lat2, lon2) {
    const k = Math.cos((lat1 + lat2) / 2 * Math.PI / 180);
    const dy = lat2 - lat1; const dx = (lon2 - lon1) * k;
    return (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
  }

  class Trip {
    /**
     * @param {object} result  Router.route() result
     * @param {Array} shapes   per-edge shapes [[lat, lon], ...] from data.segmentShapes
     * @param {object} data    NavData (for edge times)
     * @param {object} dest    place {n, lat, lon}
     * @param {object} [lead]  from your spot to the route's first intersection: {pts: [[lat, lon]...], time (s)}
     * @param {object} [tail]  from the route's last intersection to the destination point, same form
     */
    constructor(result, shapes, data, dest, lead = null, tail = null) {
      this.dest = dest;
      this.totalTime = result.time;
      const pts = []; const cumD = []; const cumT = []; const edgeAt = [];
      let d = 0; let t = 0;
      // Per-edge details come with the route (the graph itself isn't all in memory).
      this.edgeSeg = new Map();           // edge id → segment ref (segment | reversed << 31)
      this.edgeInfo = new Map();          // edge id → {e, from, to, seg, time}
      const pieces = result.edgeInfo.map((ed, k) => {
        this.edgeSeg.set(ed.e, ed.seg); this.edgeInfo.set(ed.e, ed);
        return { e: ed.e, sh: shapes[k], len: ed.len || 1, time: ed.time / 10 };
      });
      if (lead && lead.pts.length >= 2) {
        let len = 0;
        for (let i = 1; i < lead.pts.length; i++) len += metres(lead.pts[i - 1][0], lead.pts[i - 1][1], lead.pts[i][0], lead.pts[i][1]);
        pieces.unshift({ e: -1, sh: lead.pts, len: len || 1, time: lead.time });
      }
      if (tail && tail.pts.length >= 2) {
        let len = 0;
        for (let i = 1; i < tail.pts.length; i++) len += metres(tail.pts[i - 1][0], tail.pts[i - 1][1], tail.pts[i][0], tail.pts[i][1]);
        pieces.push({ e: -2, sh: tail.pts, len: len || 1, time: tail.time });
      }
      const totalTime = pieces.reduce((s, p) => s + p.time, 0);
      pieces.forEach(({ e, sh, len: edgeLen, time: edgeTime }) => {
        for (let i = pts.length ? 1 : 0; i < sh.length; i++) {
          if (pts.length) {
            const n = pts.length - 2;
            const step = metres(pts[n], pts[n + 1], sh[i][0], sh[i][1]);
            d += step; t += edgeTime * (step / edgeLen);
          }
          pts.push(sh[i][0], sh[i][1]); cumD.push(d); cumT.push(t); edgeAt.push(e);
        }
      });
      this.pts = pts; this.cumD = cumD; this.cumT = cumT; this.edgeAt = edgeAt;
      this.total = d;
      this.timeScale = t > 0 ? totalTime / t : 1;       // shape-based times → router's total
      this.index = 0;                                     // progress: nearest shape point so far
      this.offCount = 0;
    }

    /** Update progress from a position; returns {offRoute, remainingM, remainingS, distM}. */
    progress(lat, lon) {
      const n = this.pts.length / 2;
      let best = this.index; let bestD = Infinity;
      const from = Math.max(0, this.index - 5); const to = Math.min(n - 1, this.index + 400);
      for (let i = from; i < to; i++) {
        const dd = distToSeg(lat, lon, this.pts[2 * i], this.pts[2 * i + 1], this.pts[2 * i + 2], this.pts[2 * i + 3]);
        if (dd < bestD) { bestD = dd; best = i; }
      }
      this.index = best;
      this.offCount = bestD > 60 ? this.offCount + 1 : 0;
      const remainingM = Math.max(0, this.total - this.cumD[best]);
      const remainingS = Math.max(0, (this.cumT[this.cumT.length - 1] - this.cumT[best]) * this.timeScale);
      // Arrived: near the end of the route, or within 100 m of the place itself (a town's
      // destination intersection may be one you never drive through).
      const nearPlace = this.dest && this.dest.lat != null && metres(lat, lon, this.dest.lat, this.dest.lon) < 100;
      // The end of the route only counts when you're actually on it (far away, the nearest route
      // point can be the end, which would make remaining distance ~0).
      const atRouteEnd = remainingM < 40 && bestD < 60;
      // Exact distance along the route (between shape points, which can be far apart on straight roads).
      let along = this.cumD[best];
      if (best + 1 < n) {
        const k = Math.cos(lat * Math.PI / 180);
        const la1 = this.pts[2 * best]; const lo1 = this.pts[2 * best + 1];
        const vx = (this.pts[2 * best + 3] - lo1) * M_LON * k; const vy = (this.pts[2 * best + 2] - la1) * M_LAT;
        const len2 = vx * vx + vy * vy;
        if (len2 > 0) {
          const t = Math.max(0, Math.min(1, (((lon - lo1) * M_LON * k) * vx + ((lat - la1) * M_LAT) * vy) / len2));
          along += t * (this.cumD[best + 1] - this.cumD[best]);
        }
      }
      return { offRoute: this.offCount >= 3, remainingM: Math.max(0, this.total - along), remainingS, distM: bestD, along,
        arrived: atRouteEnd || nearPlace };
    }

    /** Simulated drive: position after `seconds` of driving at the route's road speeds. */
    simulate(seconds) {
      const T = this.cumT; const want = seconds / this.timeScale;
      let i = 0; let lo = 0; let hi = T.length - 1;
      if (want >= T[hi]) i = hi - 1;
      else {
        while (lo < hi) { const m = (lo + hi) >> 1; if (T[m] <= want) lo = m + 1; else hi = m; }
        i = Math.max(0, lo - 1);
      }
      const f = T[i + 1] > T[i] ? Math.min(1, (want - T[i]) / (T[i + 1] - T[i])) : 0;
      const p = this.pts;
      const lat = p[2 * i] + (p[2 * i + 2] - p[2 * i]) * f;
      const lon = p[2 * i + 1] + (p[2 * i + 3] - p[2 * i + 1]) * f;
      const segLen = metres(p[2 * i], p[2 * i + 1], p[2 * i + 2], p[2 * i + 3]);
      const segTime = (T[i + 1] - T[i]) * this.timeScale;
      return {
        lat, lon,
        heading: bearing(p[2 * i], p[2 * i + 1], p[2 * i + 2], p[2 * i + 3]),
        speed: segTime > 0 ? segLen / segTime : 0,
        done: want >= T[T.length - 1]
      };
    }
  }

  /**
   * Project a point onto a polyline [[lat, lon], ...].
   * @returns {{dist, index, t, along, total, point: [lat, lon], bearing}}  bearing = direction of the
   *   polyline (first → last) at that spot; along/total in metres from the first point.
   */
  function projectOnShape(lat, lon, pts) {
    let best = null;
    let cum = 0;
    for (let i = 0; i + 1 < pts.length; i++) {
      const [la1, lo1] = pts[i]; const [la2, lo2] = pts[i + 1];
      const k = Math.cos(lat * Math.PI / 180);
      const px = (lon - lo1) * M_LON * k; const py = (lat - la1) * M_LAT;
      const vx = (lo2 - lo1) * M_LON * k; const vy = (la2 - la1) * M_LAT;
      const len2 = vx * vx + vy * vy; const len = Math.sqrt(len2);
      let t = len2 ? (px * vx + py * vy) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const dist = Math.hypot(px - t * vx, py - t * vy);
      if (!best || dist < best.dist) {
        best = { dist, index: i, t, along: cum + t * len, point: [la1 + (la2 - la1) * t, lo1 + (lo2 - lo1) * t], bearing: bearing(la1, lo1, la2, lo2) };
      }
      cum += len;
    }
    if (best) best.total = cum;
    return best;
  }

  function distToSeg(lat, lon, la1, lo1, la2, lo2) {
    const k = Math.cos(lat * Math.PI / 180);
    const px = (lon - lo1) * M_LON * k; const py = (lat - la1) * M_LAT;
    const vx = (lo2 - lo1) * M_LON * k; const vy = (la2 - la1) * M_LAT;
    const len2 = vx * vx + vy * vy;
    let t = len2 ? (px * vx + py * vy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const dx = px - t * vx; const dy = py - t * vy;
    return Math.sqrt(dx * dx + dy * dy);
  }

  exports.Trip = Trip;
  exports.metres = metres;
  exports.distToSeg = distToSeg;
  exports.projectOnShape = projectOnShape;
  exports.bearing = bearing;
})(typeof module !== 'undefined' ? module.exports : window);
