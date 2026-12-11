'use strict';
// Turn-by-turn steps from a Trip: at each intersection on the route, compare the direction you
// arrive in with the direction you leave in, look at the other roads there, and decide whether
// (and how) to tell the driver: "Turn left onto Main Street", "Keep right", "Take the ramp
// onto I 75", "Arrive at Home, on the right".

(function (exports) {
  const isNode = typeof module !== 'undefined';
  const { metres, bearing } = isNode ? require('./trip.js') : window;
  const { BB } = isNode ? require('./data.js') : window;

  const LOOK_M = 30;            // direction = from 30 m before the junction to 30 m after
  const MERGE_M = 40;           // two decisions closer than this are one (divided-road crossings)
  const isLink = (cls) => cls === 1 || cls === 3 || cls === 5 || cls === 7 || cls === 9;
  const isHighway = (cls) => cls === 0 || cls === 2;

  /** Signed turn from bearing a to bearing b, -180..180 (negative = left). */
  function turnAngle(a, b) { return ((b - a + 540) % 360) - 180; }

  function kind(angle) {
    const a = Math.abs(angle); const side = angle < 0 ? 'left' : 'right';
    if (a < 25) return 'straight';
    if (a < 55) return `slight-${side}`;
    if (a < 135) return side;
    if (a < 165) return `sharp-${side}`;
    return 'uturn';
  }

  const VERB = {
    'straight': 'Continue', 'slight-left': 'Bear left', 'slight-right': 'Bear right',
    'left': 'Turn left', 'right': 'Turn right', 'sharp-left': 'Turn sharp left',
    'sharp-right': 'Turn sharp right', 'uturn': 'Make a U-turn',
    'keep-left': 'Keep left', 'keep-right': 'Keep right'
  };

  // Spoken verb per manoeuvre (phrases recorded by build/voice/build_voice.py).
  const SAY_VERB = {
    'straight': 'continue', 'slight-left': 'bear left', 'slight-right': 'bear right',
    'left': 'turn left', 'right': 'turn right', 'sharp-left': 'turn sharp left',
    'sharp-right': 'turn sharp right', 'uturn': 'make a U-turn', 'keep-left': 'keep left', 'keep-right': 'keep right'
  };

  // Lane arrows (OSM turn:lanes tokens) that fit each manoeuvre: first choice, then fallback.
  const LANE_WANT = {
    'left': [['left', 'sharp_left'], ['slight_left']],
    'sharp-left': [['sharp_left', 'left'], []],
    'slight-left': [['slight_left'], ['left']],
    'right': [['right', 'sharp_right'], ['slight_right']],
    'sharp-right': [['sharp_right', 'right'], []],
    'slight-right': [['slight_right'], ['right']],
    'uturn': [['reverse'], ['left']],
    'straight': [['through'], []],
    'keep-left': [['slight_left', 'left'], ['through']],
    'keep-right': [['slight_right', 'right'], ['through']]
  };

  /**
   * Which lanes to use for a step, from the lane layout of the road just before the junction.
   * @returns {null | {lanes: string[][], valid: boolean[], say: string}}  null if no data or no help
   */
  function laneHint(layout, type) {
    if (!layout || !LANE_WANT[type]) return null;
    const lanes = layout.split('|').map((l) => {
      const t = l.split(';').map((x) => x.trim()).filter((x) => x && x !== 'none');
      return t.length ? t : ['through'];               // unmarked lane: straight on
    });
    if (lanes.length < 2) return null;
    let valid = null;
    for (const want of LANE_WANT[type]) {
      if (!want.length) continue;
      const v = lanes.map((t) => t.some((x) => want.includes(x)));
      if (v.some(Boolean)) { valid = v; break; }
    }
    if (!valid || valid.every(Boolean)) return null;     // nothing to choose
    // Spoken form when the lanes to use are one block: "use the right 2 lanes".
    const first = valid.indexOf(true); const last = valid.lastIndexOf(true); const k = last - first + 1;
    let say = '';
    if (valid.slice(first, last + 1).every(Boolean)) {
      if (first === 0 && k <= 3) say = k === 1 ? 'use the left lane' : `use the left ${k} lanes`;
      else if (last === lanes.length - 1 && k <= 3) say = k === 1 ? 'use the right lane' : `use the right ${k} lanes`;
      else if (k === 1) say = 'use the middle lane';
      else if (k === 2) say = 'use the 2 middle lanes';
    }
    return { lanes, valid, say };
  }

  // A name that only spells out a route number: "Interstate Highway 75", "US Highway 27", "Kentucky Route 4".
  const GENERIC = /^(interstate( highway| route)?|i|us( highway| route)?|u\.s\.( highway| route)?|united states (highway|route)|state (highway|route)|ky( highway| route)?|kentucky (state )?(highway|route))[ -]?\d+[a-z]?( (north|south|east|west|business|bypass|spur|truck))?$/i;

  /**
   * Road name for the screen: first of several names (";"), and a name that only spells out the route
   * number becomes the number: "Interstate Highway 75 (I 75)" → "I 75", "US Highway 27" → "US 27".
   * Real names keep their number: "Nicholasville Road (US 27)".
   */
  function roadName(label) {
    const s = (label || '').split(';')[0].trim();
    const m = s.match(/^(.*?)\s*\(([^)]*)\)$/);
    const base = m ? m[1] : s; const ref = m ? m[2].trim() : '';
    if (!GENERIC.test(base)) return s;
    if (ref) return ref;
    return base.replace(/^interstate( highway| route)?[ -]?/i, 'I ').replace(/^(u\.s\.|us|united states)( highway| route)?[ -]?/i, 'US ')
      .replace(/^(kentucky( state)?|ky)( highway| route)?[ -]?/i, 'KY ').replace(/^state (highway|route)[ -]?/i, 'SR ');
  }
  /** The name without its route number, for "is this the same road?": "Main Street (US 25)" → "Main Street". */
  function baseName(s) { return s.replace(/\s*\([^)]*\)$/, ''); }

  /** What a green sign says, shortened for the screen: "I 64 West / Louisville". */
  function signText(ex) {
    const parts = [];
    if (ex.signRefs[0]) parts.push(ex.signRefs[0]);
    for (const p of ex.signPlaces) { if (parts.length >= 2) break; parts.push(p); }
    if (parts.length < 2 && ex.signRefs[1]) parts.push(ex.signRefs[1]);
    return parts.join(' / ');
  }

  /** Point at distance d along the trip's polyline. */
  function pointAt(trip, d) {
    const D = trip.cumD; const P = trip.pts;
    if (d <= 0) return [P[0], P[1]];
    const n = D.length - 1;
    if (d >= D[n]) return [P[2 * n], P[2 * n + 1]];
    let lo = 0; let hi = n;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (D[m] <= d) lo = m; else hi = m - 1; }
    const f = D[lo + 1] > D[lo] ? (d - D[lo]) / (D[lo + 1] - D[lo]) : 0;
    return [P[2 * lo] + (P[2 * lo + 2] - P[2 * lo]) * f, P[2 * lo + 1] + (P[2 * lo + 3] - P[2 * lo + 1]) * f];
  }

  /** Bearing of a shape [[lat, lon]...] from its start to LOOK_M along it. */
  function startBearing(shape) {
    let d = 0;
    for (let i = 1; i < shape.length; i++) {
      d += metres(shape[i - 1][0], shape[i - 1][1], shape[i][0], shape[i][1]);
      if (d >= LOOK_M || i === shape.length - 1) return bearing(shape[0][0], shape[0][1], shape[i][0], shape[i][1]);
    }
    return null;
  }

  /**
   * @param {Trip} trip
   * @param {NavData} data
   * @returns {Promise<Array<{d, i, type, angle, name, text, short}>>}  in route order; last = arrive
   */
  async function buildSteps(trip, data) {
    if (data.ensureExits) await data.ensureExits();
    const E = trip.edgeAt; const D = trip.cumD; const P = trip.pts;
    const n = D.length;
    // Route edges' details come with the trip (the graph isn't all in memory).
    const info = (e) => trip.edgeInfo.get(e);
    const refOf = (e) => (e >= 0 && info(e) ? info(e).seg : -1);
    const segOf = (e) => (e >= 0 && info(e) ? info(e).seg & 0x7fffffff : -1);
    // The destination's own road (the tail piece) has no edge of its own; its name comes from planEnd.
    const tailName = trip.dest && trip.dest.end && trip.dest.end.name ? roadName(trip.dest.end.name) : '';
    const nameOf = (e) => (e >= 0 && info(e) ? roadName(data.name(info(e).name)) : e === -2 ? tailName : '');
    // names.bin id of the road (for its recorded name clip); -1 = none.
    const tailRec = trip.dest && trip.dest.end && trip.dest.end.seg != null ? await data.seg(trip.dest.end.seg) : null;
    const tailId = tailRec ? tailRec.name : -1;
    const idOf = (e) => (e >= 0 && info(e) ? info(e).name || -1 : e === -2 ? tailId || -1 : -1);
    const tailCls = tailRec ? tailRec.cls : 11;
    const clsOf = (e) => (e >= 0 && info(e) ? info(e).cls : e === -2 ? tailCls : -1);
    const exitAt = (e) => (e >= 0 && info(e) && data.exitOf ? data.exitOf(info(e).seg & 0x7fffffff, info(e).seg >>> 31) : null);
    /** Sign text of the ramp the route takes after index i: the first ramp piece that has some. */
    const rampSign = (i) => {
      let last = null;
      for (let k = i + 1; k < n; k++) {
        const e = E[k];
        if (e === last || e < 0) continue;
        if (!isLink(clsOf(e))) break;
        last = e;
        const ex = exitAt(e);
        if (ex && (ex.signRefs.length || ex.signPlaces.length)) return ex;
      }
      return null;
    };

    // 1. Junctions: where the route passes from one edge (or the lead / tail piece) to the next.
    const joints = [];
    for (let i = 0; i + 1 < n; i++) {
      const a = E[i]; const b = E[i + 1];
      if (a === b) continue;
      let v = a >= 0 && info(a) ? info(a).to : b >= 0 && info(b) ? info(b).from : -1;
      // Where a long route passes between the pack and the backbone, look at the junction in the pack
      // (it has every road there; the backbone only the main ones).
      if (a >= 0 && b >= 0 && info(a) && info(b) && (a & BB) && !(b & BB)) v = info(b).from;
      if (v < 0) continue;
      // The edges before/after, skipping the lead/tail pieces (which lie along a real edge).
      let ein = a; for (let k = i; ein < 0 && k > 0; k--) ein = E[k - 1] >= 0 ? E[k - 1] : ein;
      let eout = b; for (let k = i + 1; eout === -1 && k + 1 < n; k++) eout = E[k + 1] >= 0 ? E[k + 1] : eout;
      joints.push({ i, v, ein, eout, outIsTail: b === -2 });
    }

    // 2. The other roads at each junction (their first 30 m, read from the card in one batch).
    const altRefs = [];
    for (const j of joints) {
      j.alts = [];
      for (const ed of await junctionEdges(data, j.v)) {     // its block is usually still cached
        if (ed.e === j.eout) continue;
        // From the other dataset, your own road out shows up as a different edge: drop it below by direction.
        if (j.eout >= 0 && (ed.e & BB) !== (j.eout & BB)) ed.twin = true;
        j.alts.push(ed);
        altRefs.push(ed.seg);
      }
    }
    const shapes = altRefs.length ? await data.segmentShapes(altRefs) : [];
    const altRecs = altRefs.length ? await data.segMany(altRefs) : new Map();
    const altBearing = new Map();
    altRefs.forEach((ref, k) => { if (!altBearing.has(ref)) altBearing.set(ref, startBearing(shapes[k])); });

    // 3. Decide what to say at each junction.
    const raw = [];
    for (const j of joints) {
      const here = [P[2 * j.i], P[2 * j.i + 1]];
      const before = pointAt(trip, D[j.i] - LOOK_M); const after = pointAt(trip, D[j.i] + LOOK_M);
      if (metres(before[0], before[1], here[0], here[1]) < 3 || metres(here[0], here[1], after[0], after[1]) < 3) continue;
      const inB = bearing(before[0], before[1], here[0], here[1]);
      const outB = bearing(here[0], here[1], after[0], after[1]);
      const angle = turnAngle(inB, outB);
      // Other roads you could take here (not the way you came, not the one you're taking).
      const others = [];
      for (const ed of j.alts) {
        const b = altBearing.get(ed.seg);
        if (b == null) continue;
        const ta = turnAngle(inB, b);
        if (Math.abs(ta) > 155) continue;                          // back the way you came
        if (ed.twin && Math.abs(turnAngle(outB, b)) < 4) continue;  // the road you're taking, seen from the pack
        if (j.outIsTail && Math.abs(turnAngle(outB, b)) < 10) continue; // the destination's own road
        others.push({ angle: ta, cls: altRecs.get(ed.seg & 0x7fffffff).cls });
      }
      raw.push({ i: j.i, d: D[j.i], inB, outB, angle, others, ein: j.ein, eout: j.eout });
    }

    // Merge decisions that are only a few metres apart (crossing a divided road = one turn).
    const merged = [];
    for (const s of raw) {
      const prev = merged[merged.length - 1];
      if (prev && s.d - prev.d < MERGE_M && (prev.others.length || s.others.length)) {
        prev.outB = s.outB; prev.angle = turnAngle(prev.inB, s.outB); prev.eout = s.eout;
        prev.others = prev.others.concat(s.others);
        continue;
      }
      merged.push({ ...s });
    }

    const steps = [];
    let lastName = nameOf(merged.length ? merged[0].ein : -1);
    for (const s of merged) {
      const inName = nameOf(s.ein);
      const inCls = clsOf(s.ein); const outCls = clsOf(s.eout);
      let outName = nameOf(s.eout);
      // A ramp is usually unnamed: say the road it leads to.
      let ahead = outName; const outId = idOf(s.eout); let aheadId = outId;
      if (isLink(outCls) && !outName) {
        for (let k = s.i + 1; k < n; k++) {
          const e = E[k];
          if (e >= 0 && !isLink(clsOf(e)) && nameOf(e)) { ahead = nameOf(e); aheadId = idOf(e); break; }
        }
      }
      let type = kind(s.angle);
      const nameChanges = outName && baseName(outName) !== baseName(inName);
      const choices = s.others.length;
      let text = null; let say = null;        // say = {verb, conn, nameId, exit?, side?, sign?} for the voice
      let aheadName = '';

      // Green-sign details for a ramp: exit number where it leaves, sign text along it.
      const sign = isLink(outCls) ? rampSign(s.i) : null;
      const signTo = sign ? signText(sign) : '';
      if (sign || ahead) aheadName = signTo || ahead;
      if (isHighway(inCls) && isLink(outCls)) {
        type = s.angle < 0 ? 'keep-left' : 'keep-right';
        const side = s.angle < 0 ? 'left' : 'right';
        const ex = exitAt(s.eout); const num = ex && ex.ref ? ex.ref : '';
        const toward = signTo || ahead;
        text = (num ? `Take exit ${num}` : 'Take the exit') + ` on the ${side}` + (toward ? ` toward ${toward}` : '');
        say = { verb: `take the exit on the ${side}`, conn: toward ? 'toward' : '', nameId: aheadId,
          exit: num ? ex.sayExit : '', side, sign: sign ? sign.saySign : '' };
      } else if (!isHighway(inCls) && !isLink(inCls) && isLink(outCls) && isHighway(clsOf(nextNonLink(E, s.i, n, clsOf)))) {
        text = `${VERB[type === 'straight' ? 'slight-right' : type] || 'Take'} onto the ramp` +
          (signTo ? ` toward ${signTo}` : ahead ? ` to ${ahead}` : '');
        if (type === 'straight') { type = 'slight-right'; text = `Take the ramp${signTo ? ` toward ${signTo}` : ahead ? ` to ${ahead}` : ''}`; }
        say = { verb: 'take the ramp', conn: signTo ? 'toward' : ahead ? 'to' : '', nameId: aheadId, sign: sign ? sign.saySign : '' };
      } else if (isLink(inCls) && isHighway(outCls)) {
        type = 'merge';
        text = `Merge onto ${outName || 'the highway'}`;
        say = { verb: 'merge', conn: outName ? 'onto' : '', nameId: outId };
      } else if (type === 'straight') {
        // Straight on: only worth saying at a fork, or when the road changes name at a junction.
        // A fork = another road leaving at a shallow angle that's as important as yours. Exit ramps
        // peeling off the road you stay on, or minor roads off a bigger one, aren't forks.
        const fork = s.others.find((o) => Math.abs(o.angle) < 40 &&
          !(isLink(o.cls) && !isLink(outCls)) && o.cls <= outCls + 2);
        if (fork) {
          type = fork.angle > s.angle ? 'keep-left' : 'keep-right';
          if (signTo && isLink(outCls)) {
            // A ramp splitting in two: the signs say where each side goes.
            text = `${VERB[type]} toward ${signTo}`;
            say = { verb: SAY_VERB[type], conn: 'toward', nameId: aheadId, sign: sign.saySign };
          } else {
            text = VERB[type] + (outName && (nameChanges || isLink(outCls)) ? ` onto ${ahead}` : outName ? ` to stay on ${outName}` : '');
            say = outName && (nameChanges || isLink(outCls)) ? { verb: SAY_VERB[type], conn: 'onto', nameId: aheadId }
              : { verb: SAY_VERB[type], conn: outName ? 'to stay on' : '', nameId: outId };
          }
        } else if (nameChanges && choices && baseName(outName) !== baseName(lastName)) {
          text = `Continue onto ${outName}`;
          say = { verb: 'continue', conn: 'onto', nameId: outId };
        }
      } else if (choices) {
        // A real turn where there's a choice. (A bend with no side roads needs no instruction.)
        text = VERB[type] + (!ahead ? '' : baseName(ahead) === baseName(inName) ? ` to stay on ${ahead}` : ` onto ${ahead}`);
        say = { verb: SAY_VERB[type], conn: !ahead ? '' : baseName(ahead) === baseName(inName) ? 'to stay on' : 'onto', nameId: aheadId };
      } else if (nameChanges && Math.abs(s.angle) >= 55) {
        text = VERB[type] + ` onto ${outName}`;
        say = { verb: SAY_VERB[type], conn: 'onto', nameId: outId };
      }
      if (outName) lastName = outName;
      if (!text) continue;
      // Lane layout of the road arriving at this junction (or the piece before, if that one is a short stub).
      let layout = '';
      for (let k = s.i, seen = 0; k > 0 && seen < 2 && !layout; k--) {
        const e = E[k];
        if (e < 0 || (k < s.i && e === E[k + 1])) continue;
        if (D[s.i] - D[k] > (seen ? 100 : 2000)) break;
        layout = data.lanesOf && refOf(e) >= 0 ? data.lanesOf(segOf(e), refOf(e) >>> 31) : '';
        seen++;
      }
      steps.push({ d: s.d, i: s.i, type, angle: Math.round(s.angle), name: aheadName || ahead || outName, text, short: VERB[type] || text, say,
        lanes: laneHint(layout, type) });
    }

    // Arrival, with the side of the road when the place is off to one side.
    const dest = trip.dest;
    let arrive = `Arrive at ${dest ? dest.n : 'your destination'}`;
    let side = '';
    if (dest && dest.lat != null && n >= 2) {
      const end = [P[2 * n - 2], P[2 * n - 1]]; const pre = pointAt(trip, D[n - 1] - LOOK_M);
      const off = metres(end[0], end[1], dest.lat, dest.lon);
      if (off > 12) {
        const t = turnAngle(bearing(pre[0], pre[1], end[0], end[1]), bearing(end[0], end[1], dest.lat, dest.lon));
        if (Math.abs(t) > 30 && Math.abs(t) < 150) side = t < 0 ? 'left' : 'right';
      }
    }
    if (side) arrive += `, on the ${side}`;
    steps.push({ d: D[n - 1], i: n - 1, type: 'arrive', angle: 0, name: dest ? dest.n : '', text: arrive, short: 'Arrive', side,
      say: { arrive: true, side } });
    return steps;
  }

  /**
   * Roads leaving junction v. A backbone junction inside the pack is looked up in the pack (by its
   * portal), which has the side roads the backbone leaves out.
   */
  async function junctionEdges(data, v) {
    if (v & BB && data.portals) {
      const p = data.portals.packOfBB(v ^ BB);
      if (p >= 0) return data.edgesOf(p);
    }
    return data.edgesOf(v);
  }

  function nextNonLink(E, i, n, clsOf) {
    const isL = (c) => c === 1 || c === 3 || c === 5 || c === 7 || c === 9;
    for (let k = i + 1; k < n; k++) if (E[k] >= 0 && !isL(clsOf(E[k]))) return E[k];
    return -1;
  }

  /** The step ahead of `along` metres into the trip, and the distance to it. */
  function nextStep(steps, along) {
    for (let k = 0; k < steps.length; k++) {
      if (steps[k].d > along + 8) return { step: steps[k], index: k, dist: steps[k].d - along };
    }
    const last = steps[steps.length - 1];
    return last ? { step: last, index: steps.length - 1, dist: Math.max(0, last.d - along) } : null;
  }

  exports.buildSteps = buildSteps;
  exports.nextStep = nextStep;
  exports.turnAngle = turnAngle;
  exports.laneHint = laneHint;
  exports.roadName = roadName;
})(typeof module !== 'undefined' ? module.exports : window);
