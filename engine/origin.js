'use strict';
// Where a route starts: the nearest point on the nearest road, not the nearest intersection.
// Returns start vertices (both ends of that road piece, or only the one ahead when you're moving)
// with the time it takes to reach each, plus the lead-in shape from your spot to each end.

(function (exports) {
  const isNode = typeof module !== 'undefined';
  const { projectOnShape } = isNode ? require('./trip.js') : window;
  const FAR = 15000;      // metres: second try when no road is near

  /**
   * @param {NavData} data
   * @param {{lat, lon, heading?, speed?}} pos
   * @param {number} [maxDist=300]  metres; beyond this, fall back to the nearest intersection
   * @returns {Promise<{starts: Array<{v, g}>, leads: Map<number, {pts, time}>, snapped: boolean, dist: number}>}
   */
  async function planStart(data, pos, maxDist = 300) {
    const { lat, lon } = pos;
    // 1. Nearest road piece, from the drawing tiles (fast), then exact projection on its full shape.
    const runs = await data.roadsNear(lat, lon, maxDist);
    let bestRun = null; let bestD = Infinity;
    for (const run of runs) {
      const p = run.pts;
      for (let i = 0; i + 3 < p.length; i += 2) {
        const d = segDist(lat, lon, p[i], p[i + 1], p[i + 2], p[i + 3]);
        if (d < bestD) { bestD = d; bestRun = run; }
      }
    }
    if (!bestRun || bestD > maxDist) {
      // Nothing close: off the pack, the backbone only has main roads, often kilometres away.
      if (maxDist < FAR) return planStart(data, pos, FAR);
      const v = await data.nearestVertex(lat, lon);
      return { starts: [{ v, g: 0 }], leads: new Map(), snapped: false, dist: bestD };
    }
    const seg = bestRun.seg;
    const [shape] = await data.segmentShapes([seg]);      // from → to order
    const proj = projectOnShape(lat, lon, shape);
    const { fwd, back, a, b, fwdTime, backTime } = await data.segmentEdges(seg);
    const frac = proj.total > 0 ? proj.along / proj.total : 0;

    // 2. Which ends can you drive to? Moving: only the one ahead of you.
    // Only trust the heading when you're on the road (not in a driveway or car park) and moving along
    // it: otherwise a crawl out of the driveway can send the route the wrong way down the road.
    const headingOk = pos.speed != null && pos.speed > 3 && pos.heading != null && !isNaN(pos.heading) && proj.dist < 20;
    const headingDiff = headingOk ? Math.abs(((pos.heading - proj.bearing + 540) % 360) - 180) : 0;
    const moving = headingOk && (headingDiff < 45 || headingDiff > 135);
    const goingForward = headingDiff < 90;               // travelling in shape order (a → b)
    const starts = []; const leads = new Map();
    const toB = () => {
      const g = Math.round((1 - frac) * fwdTime);
      starts.push({ v: b, g, e: fwd });          // arriving at b along the road you're on
      leads.set(b, { pts: [proj.point].concat(shape.slice(proj.index + 1)), time: g / 10 });
    };
    const toA = () => {
      const g = Math.round(frac * backTime);
      starts.push({ v: a, g, e: back });
      leads.set(a, { pts: [proj.point].concat(shape.slice(0, proj.index + 1).reverse()), time: g / 10 });
    };
    if (moving) {
      if (goingForward && fwd >= 0) toB();
      else if (!goingForward && back >= 0) toA();
    }
    if (!starts.length) {            // stationary, or the heading didn't match an allowed direction
      if (fwd >= 0) toB();
      if (back >= 0) toA();
    }
    if (!starts.length) {
      const v = await data.nearestVertex(lat, lon);
      return { starts: [{ v, g: 0 }], leads: new Map(), snapped: false, dist: proj.dist };
    }
    return { starts, leads, snapped: true, dist: proj.dist, seg, frac, index: proj.index, shape, point: proj.point, fwd, back, fwdTime, backTime, moving, goingForward, name: await data.segmentName(seg) };
  }

  /**
   * Where a route ends: the point on the nearest road to the destination. Returns the end vertices
   * you can arrive from, each with the time from that vertex to the point (tenths of a second) and
   * the tail shape from the vertex to the point.
   * @returns {Promise<{ends: Array<{v, g}>, tails: Map<number, {pts, time}>, point, seg, frac, snapped, dist}>}
   */
  async function planEnd(data, pos, maxDist = 500) {
    const { lat, lon } = pos;
    const runs = await data.roadsNear(lat, lon, maxDist);
    let bestRun = null; let bestD = Infinity;
    for (const run of runs) {
      const p = run.pts;
      for (let i = 0; i + 3 < p.length; i += 2) {
        const d = segDist(lat, lon, p[i], p[i + 1], p[i + 2], p[i + 3]);
        if (d < bestD) { bestD = d; bestRun = run; }
      }
    }
    if (!bestRun || bestD > maxDist) {
      if (maxDist < FAR) return planEnd(data, pos, FAR);
      const v = await data.nearestVertex(lat, lon);
      return { ends: [{ v, g: 0 }], tails: new Map(), snapped: false, dist: bestD };
    }
    const seg = bestRun.seg;
    const [shape] = await data.segmentShapes([seg]);
    const proj = projectOnShape(lat, lon, shape);
    const { fwd, back, a, b, fwdTime, backTime } = await data.segmentEdges(seg);
    const frac = proj.total > 0 ? proj.along / proj.total : 0;
    const ends = []; const tails = new Map();
    if (fwd >= 0) {          // drive a → b and stop part way
      const g = Math.round(frac * fwdTime);
      ends.push({ v: a, g, e: fwd });            // the last turn is onto this road, at a
      tails.set(a, { pts: shape.slice(0, proj.index + 1).concat([proj.point]), time: g / 10 });
    }
    if (back >= 0) {         // drive b → a and stop part way
      const g = Math.round((1 - frac) * backTime);
      ends.push({ v: b, g, e: back });
      tails.set(b, { pts: shape.slice(proj.index + 1).reverse().concat([proj.point]), time: g / 10 });
    }
    if (!ends.length) {
      const v = await data.nearestVertex(lat, lon);
      return { ends: [{ v, g: 0 }], tails: new Map(), snapped: false, dist: proj.dist };
    }
    return { ends, tails, point: proj.point, seg, frac, index: proj.index, shape, fwd, back, snapped: true, dist: proj.dist, name: await data.segmentName(seg) };
  }

  /** Start and destination on the same road piece, in a direction you can drive: the direct path {pts, time}. */
  function directPiece(s, e, data) {
    if (!s.snapped || !e.snapped || s.seg !== e.seg) return null;
    const forward = e.frac >= s.frac;
    if (forward ? s.fwd < 0 : s.back < 0) return null;
    if (s.moving && s.goingForward !== forward) return null;
    const time = forward ? (e.frac - s.frac) * s.fwdTime / 10 : (s.frac - e.frac) * s.backTime / 10;
    const mid = forward ? s.shape.slice(s.index + 1, e.index + 1) : s.shape.slice(e.index + 1, s.index + 1).reverse();
    return { pts: [s.point].concat(mid, [e.point]), time };
  }

  function segDist(lat, lon, la1, lo1, la2, lo2) {
    const k = Math.cos(lat * Math.PI / 180);
    const px = (lon - lo1) * 111320 * k; const py = (lat - la1) * 110540;
    const vx = (lo2 - lo1) * 111320 * k; const vy = (la2 - la1) * 110540;
    const len2 = vx * vx + vy * vy;
    const t = len2 ? Math.max(0, Math.min(1, (px * vx + py * vy) / len2)) : 0;
    return Math.hypot(px - t * vx, py - t * vy);
  }

  exports.planStart = planStart;
  exports.planEnd = planEnd;
  exports.directPiece = directPiece;
})(typeof module !== 'undefined' ? module.exports : window);
