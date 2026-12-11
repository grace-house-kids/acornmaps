'use strict';
// AcornMaps: offline maps and turn-by-turn directions for the Nokia 2780 (the store edition of Navigator).
// Forked from navigator/app/js/app.js; the engine (routing, drawing, search, downloads) is Navigator's,
// copied in by build.py. Differences: you pick your home state on first run and it downloads over Wi-Fi
// (to the SD card or the phone), the US highways for long trips are an optional download, stock Piper
// phrases instead of street names, one ad at launch, Credits, no battery saver, no hamburger key.

(function () {
  // Your home state (a map pack: AcornMaps/<region>/), chosen on first run.
  const HOME_KEY = 'acornmaps.home';
  let HOME = localStorage.getItem(HOME_KEY) || '';
  const BACKBONE = 'backbone';                // AcornMaps/backbone/: the US highways (bb-* files), optional
  const PACKS_KEY = 'acornmaps.packs';        // installed state packs (besides the home pack)
  const LONG_TRIP_M = 60000;          // straight-line; longer trips use the backbone (see routeTo)
  const $ = (id) => document.getElementById(id);
  const { NavData, BB, CH, Portals, LongRouter, Router, MapView, Trip, metres, distToSeg, planStart, planEnd, directPiece, SavedPlaces, AddressIndex, PoiIndex, buildSteps, nextStep, roadName: roadLabel, Voice, Announcer, Updater, onWifi, splitState, stateRegion, AcornStore, AcornAds, AcornNet, AcornTerms } = window;
  const PLACE_RANK = { city: 0, town: 1, village: 2, suburb: 3, hamlet: 4 };   // search: bigger places first
  const REROUTE_MIN_SPEED = 3;      // m/s (~7 mph): don't reroute while parked or crawling
  const REROUTE_MIN_GAP = 10000;    // ms between reroutes
  // AcornMaps keeps no drive log; this stands in for Navigator's (the console only, for debugging).
  const log = { add(kind, fix, info) { if (window.__acornDebug) console.log('[acornmaps]', kind, info || ''); }, flush() { return Promise.resolve(); } };

  /** Map pack files: no street-name voice; Kentucky's release also carries the US highways (bb-*), which
   *  AcornMaps keeps in their own folder. */
  const packOnly = (n) => !n.startsWith('bb-') && !n.startsWith('voice.') && !n.startsWith('voice-');
  const backboneOnly = (n) => n.startsWith('bb-') && !n.startsWith('bb-voice.');
  function packUpdater(region, tag) { const u = new Updater(region, tag); u.only = packOnly; return u; }
  function backboneUpdater() { const u = new Updater(BACKBONE, 'latest'); u.only = backboneOnly; return u; }

  // ---- Connection: Wi-Fi, or mobile data when the user says so -----------------------------------------
  // Not everyone has Wi-Fi. Small fetches (the list of maps, sizes) use any connection; a big download over
  // mobile data happens only after the user chose "Use data" for it. Update checks stay Wi-Fi only.
  function online() { return navigator.onLine !== false; }
  /** Really on Wi-Fi (not counting a "Use data" the user gave for a download). */
  function onWifiOnly() {
    const a = AcornNet.allowData; const n = AcornNet.small;
    AcornNet.allowData = false; AcornNet.small = 0;
    try { return onWifi(); } finally { AcornNet.allowData = a; AcornNet.small = n; }
  }
  async function small(fn) { AcornNet.small++; try { return await fn(); } finally { AcornNet.small--; } }
  const DATA_WARNING = 'may cost money or use up your data plan';

  const state = {
    data: null, router: null, map: null,
    me: null,               // last fix {lat, lon, heading, speed, accuracy, live, at}
    follow: true,
    headingUp: true,
    trip: null,
    mode: 'loading',        // loading | setup | map | search | menu | ask | credits
    saved: new SavedPlaces(),
    voice: null,            // the Piper phrases, once loaded
    announcer: new Announcer(),
    saver: null,            // (no battery saver in AcornMaps; kept null so shared code paths stay simple)
    updater: null,          // the home state's Updater, once a home state is chosen
    backbone: backboneUpdater(),
    pack: HOME,             // the map pack in use (AcornMaps/<pack>/): home, or a state you're in
    packs: new Map(),       // installed packs: region → manifest (title, bounds, version)
    packList: null,         // packs.json, once fetched
    sim: null,              // {timer, t}
    lastRoad: '',
    redrawPending: false
  };

  // ---- Files (SD card or phone storage, see acorn_storage.js) ------------------------------------------

  /** A file of map pack `region` (AcornMaps/<region>/<name>). */
  function openIn(region, name) { return AcornStore.open(`${region}/${name}`); }

  function packTitle(region) {
    const m = state.packs.get(region);
    if (m && m.title) return m.title;
    const p = state.packList && state.packList.find((x) => x.region === region);
    return p ? p.title : region.split('-').map((w) => (w === 'of' ? w : w[0].toUpperCase() + w.slice(1))).join(' ');
  }

  /** A file of the map pack in use. */
  function openFile(name) { return openIn(state.pack, name); }

  // ---- Formatting -----------------------------------------------------------------

  function miles(m) {
    const mi = m / 1609.34;
    if (mi < 0.19) return `${Math.max(50, Math.round(m * 3.28084 / 50) * 50)} ft`;
    return mi < 10 ? `${mi.toFixed(1)} mi` : `${Math.round(mi)} mi`;
  }
  function duration(s) {
    const h = Math.floor(s / 3600); const m = Math.round((s % 3600) / 60);
    return h ? `${h} h ${m} min` : `${Math.max(1, m)} min`;
  }
  function clockTime(d) {
    let h = d.getHours(); const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12;
    return `${h}:${String(d.getMinutes()).padStart(2, '0')} ${ap}`;
  }

  // ---- Banner and softkeys -------------------------------------------------------------

  function banner(title, sub) {
    $('title').textContent = title;
    $('sub').textContent = sub || '';
  }

  function softkeys(l, c, r) {
    $('sk-left').textContent = l; $('sk-center').textContent = c; $('sk-right').textContent = r;
  }

  function mapSoftkeys() {
    softkeys('Go to', state.follow ? '' : 'Center', 'Options');
  }

  function toast(text, ms = 2500) {
    const el = $('toast'); el.textContent = text; el.hidden = false;
    clearTimeout(toast.t); toast.t = setTimeout(() => { el.hidden = true; }, ms);
  }

  // ---- Map drawing -----------------------------------------------------------------------

  async function redraw() {
    const map = state.map;
    if (!map) return;
    if (window.innerWidth && $('map').width !== window.innerWidth) sizeCanvas();   // started before it was laid out
    if (state.saver && state.saver.screenOff) return;      // nothing to see; save the CPU
    if (map.drawing) { state.redrawPending = true; return; }
    await map.draw();
    if (state.redrawPending) { state.redrawPending = false; redraw(); }
  }

  window.addEventListener('resize', () => { sizeCanvas(); redraw(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && $('map').width !== window.innerWidth) { sizeCanvas(); redraw(); } });

  function sizeCanvas() {
    const c = $('map');
    if (!window.innerWidth) return;              // not laid out yet (app not on screen): keep the old size
    c.width = window.innerWidth;
    c.height = Math.max(100, window.innerHeight - $('banner').offsetHeight - $('softkeys').offsetHeight);
  }

  // ---- Position --------------------------------------------------------------------------

  async function onFix(fix) {
    state.me = fix;
    noteMovement(fix);
    if (fix.live && !state.switching) maybeSwitchPack(fix);
    if (fix.live && !fix.replay) log.add('fix', fix);
    const map = state.map;
    const moving = fix.speed != null && fix.speed > 2 && fix.heading != null && !isNaN(fix.heading);
    map.me = { lat: fix.lat, lon: fix.lon, heading: moving ? fix.heading : null, accuracy: fix.accuracy, live: fix.live };
    if (state.follow) {
      map.center = [fix.lat, fix.lon];
      if (state.headingUp && moving) { map.heading = fix.heading; map.anchorY = 0.63; }
      if (!state.headingUp) { map.heading = 0; map.anchorY = 0.5; }
    }
    if (state.pendingDest && !state.trip && !state.routing) {
      const dest = state.pendingDest;
      state.pendingDest = null;
      routeTo(dest);
    }
    const heading = moving ? fix.heading : null;
    let seg = -1;
    if (state.trip) {
      const p = state.trip.progress(fix.lat, fix.lon);
      // On the route, the road is known exactly (the lead/tail pieces fall back to the nearest road).
      const e = p.distM < 25 ? state.trip.edgeAt[Math.min(state.trip.index + 1, state.trip.edgeAt.length - 1)] : -1;
      seg = e >= 0 && state.trip.edgeSeg.has(e) ? state.trip.edgeSeg.get(e) & 0x7fffffff : await roadAt(fix.lat, fix.lon, heading);
      showSpeed(fix, seg); showRoad(seg);
      if (p.arrived) {
        log.add('arrive', fix, destLabel(state.trip.dest));
        speak({ kind: 'arrived' }, true);
        banner(`Arrived: ${destLabel(state.trip.dest)}`, '');
        toast(`You have arrived at ${destLabel(state.trip.dest)}`, 4000);
        endTrip(false);
      } else {
        const eta = new Date(Date.now() + p.remainingS * 1000);
        banner(`To ${destLabel(state.trip.dest)}`, `${miles(p.remainingM)} · ${duration(p.remainingS)} · arrive ${clockTime(eta)}`);
        const ns = state.trip.steps ? nextStep(state.trip.steps, p.along) : null;
        showGuide(ns, fix);
        if (state.saver) state.saver.update(state.trip, ns, fix.speed);
        if (ns && !state.rerouting) for (const pr of state.announcer.update(ns, fix.speed, state.trip.steps)) speak(pr, pr.kind === 'turn' && !pr.words);
        const canReroute = fix.live && !state.sim && !state.rerouting && (fix.speed || 0) > REROUTE_MIN_SPEED &&
          Date.now() - (state.lastReroute || 0) > REROUTE_MIN_GAP;
        if (p.offRoute && canReroute) reroute();
      }
    } else {
      seg = await roadAt(fix.lat, fix.lon, heading);
      showSpeed(fix, seg); showRoad(seg);
      if (state.mode === 'map') banner((seg >= 0 && await state.data.segmentName(seg)) || packTitle(state.pack), fixText(fix));
    }
    if (state.mode === 'map') mapSoftkeys();
    redraw();
  }

  function fixText(fix) {
    if (!fix.live) return 'Simulated position';
    return `GPS ±${Math.round(fix.accuracy * 3.28084)} ft` + (fix.speed > 0.5 ? ` · ${Math.round(fix.speed * 2.23694)} mph` : '');
  }

  /** Name of the nearest road within 40 m. */
  async function roadName(lat, lon) {
    const seg = await roadAt(lat, lon, null);
    return seg >= 0 ? state.data.segmentName(seg) : '';     // a Promise (callers await it)
  }

  /**
   * The road piece you're on: nearest within 40 m, preferring roads running the way you're heading
   * (so crossing an intersection doesn't flick to the cross street). -1 if none.
   */
  async function roadAt(lat, lon, heading) {
    const runs = await state.data.roadsNear(lat, lon, 60);
    const k = Math.cos(lat * Math.PI / 180);
    let best = -1; let bestScore = 40;
    for (const run of runs) {
      const p = run.pts;
      for (let i = 0; i + 3 < p.length; i += 2) {
        const d = distToSeg(lat, lon, p[i], p[i + 1], p[i + 2], p[i + 3]);
        if (d > 40) continue;
        let score = d;
        if (heading != null) {
          const b = (Math.atan2((p[i + 3] - p[i + 1]) * k, p[i + 2] - p[i]) * 180 / Math.PI + 360) % 180;
          const diff = Math.abs(b - (heading % 180)); const off = Math.min(diff, 180 - diff);
          if (off > 35) score += 30;
        }
        if (score < bestScore) { bestScore = score; best = run.seg; }
      }
    }
    return best;
  }

  /** Name of the road you're on, bottom of the map (hidden on unnamed roads and off-road). */
  async function showRoad(seg) {
    const rec = seg >= 0 ? await state.data.seg(seg) : null;
    let name = rec ? roadLabel(state.data.name(rec.name)) : '';
    // Too long to fit: on highways keep the number ("Dwight D. Eisenhower Highway (I 70)" → "I 70"),
    // elsewhere the name ("Nicholasville Road (US 27)" stays; longer ones drop the number).
    const m = name.match(/^(.*?)\s*\(([^)]*)\)$/);
    if (m && name.length > 22) name = rec.cls <= 3 ? m[2] : m[1];
    if (name !== showRoad.last) { $('road-name').textContent = name; showRoad.last = name; }
    $('road').hidden = !name;
  }

  /** Speed-limit sign, bottom-left of the map; red outline when you're more than 5 mph over. */
  async function showSpeed(fix, seg) {
    const box = $('speedbox');
    const lim = seg >= 0 ? (await state.data.seg(seg)).speed : 0;    // from the segment record (paged)
    if (!fix || !lim) { box.hidden = true; return; }
    const mph = fix.speed == null || isNaN(fix.speed) ? 0 : Math.max(0, fix.speed) * 2.23694;
    $('limit-n').textContent = lim;
    box.classList.toggle('over', mph > lim + 5);
    box.hidden = false;
  }

  function startGps() {
    if (!navigator.geolocation) return;
    navigator.geolocation.watchPosition((pos) => {
      if (state.sim) return;
      const c = pos.coords;
      onFix({ lat: c.latitude, lon: c.longitude, heading: c.heading, speed: c.speed, accuracy: c.accuracy, live: true, at: Date.now() });
    }, (err) => {
      if (!state.me && state.mode === 'map') banner(packTitle(state.pack), err.code === 1 ? 'Location permission denied' : 'Waiting for GPS…');
    }, { enableHighAccuracy: true, maximumAge: 0, timeout: 60000 });
  }

  // ---- Routing ----------------------------------------------------------------------------

  async function routeTo(place) {
    if (!state.me) {
      // No position yet: route as soon as the first GPS fix arrives (never from the map centre).
      state.pendingDest = place;
      banner(`To ${destLabel(place)}`, 'Waiting for GPS to plan the route…');
      log.add('note', null, `waiting for GPS to route to ${place.n}`);
      return;
    }
    state.routing = true;
    try {
      banner(`To ${destLabel(place)}`, 'Finding route…');
      await new Promise((r) => setTimeout(r, 30));          // let the banner paint
      const plan = await planStart(state.data, state.me);
      // Towns route to their centre intersection (v). Saved spots and addresses route to the
      // nearest point on their road (cached on the place, so reroutes don't redo it).
      let end = null;
      if (place.v == null) {
        if (!place.end) place.end = await planEnd(state.data, place);
        end = place.end;
      }
      // Off the pack at either end (you're travelling, or going somewhere far): the long-route search
      // over the national backbone.
      const ends = end ? end.ends : [{ v: place.v, g: 0 }];
      const offPack = (plan.starts[0].v & BB) || (ends[0].v & BB);
      // Long trips (and any off the pack) go over the backbone's shortcut layer: a street-by-street
      // search across a whole state reads most of the map from the card (minutes on the phone).
      const far = metres(state.me.lat, state.me.lon, place.lat, place.lon) > LONG_TRIP_M;
      let result = (offPack || far) && state.long
        ? await state.long.route(plan.starts, ends, end && end.snapped ? end.point : null)
        : null;
      // No backbone route (a state off the road network, like Alaska or Hawaii, has no portals): both
      // ends in the pack → the street-by-street search.
      if (!result && !offPack) result = end
          ? await state.router.route(plan.starts, end.ends, end.snapped ? end.point : null)
          : await state.router.route(plan.starts, place.v);
      let lead = result ? plan.leads.get(result.start) || null : null;
      let tail = result && end ? end.tails.get(result.end) || null : null;
      // Destination on the same stretch of road you're on, ahead of you: just drive there.
      const direct = end && directPiece(plan, end, state.data);
      if (direct && (!result || direct.time <= result.time + (lead ? lead.time : 0))) {
        result = { start: -1, end: -1, vertices: [], edges: [], edgeInfo: [], time: direct.time, distance: 0, explored: 0, ms: 0 };
        lead = direct; tail = null;
      }
      if (!result) { banner(`To ${destLabel(place)}`, 'No route found'); return; }
      const shapes = await state.data.segmentShapes(result.edgeInfo.map((ed) => ed.seg));
      state.trip = new Trip(result, shapes, state.data, place, lead, tail);
      try { state.trip.steps = await buildSteps(state.trip, state.data); } catch (err) {
        state.trip.steps = null; log.add('note', state.me, `turn steps failed: ${err.message}`);
      }
      state.announcer.reset();
      if (!state.rerouting) state.saved.addRecent(place);
      if (!state.rerouting && !state.safetyShown) {
        state.safetyShown = true;
        setTimeout(() => toast('Guide only. Road signs and the law come first. Don\'t handle the phone while driving.', 6000), 1600);
      }
      if (state.saver) state.saver.touch();                // new route or reroute: show it
      speak({ kind: state.rerouting ? 'reroute' : 'start' }, true);
      log.add(state.rerouting ? 'reroute' : 'route', state.me,
        `${place.n}: ${(state.trip.total / 1609.34).toFixed(1)} mi ${(state.trip.cumT[state.trip.cumT.length - 1] * state.trip.timeScale / 60).toFixed(1)} min search ${result.ms} ms start ${plan.snapped ? `on ${plan.name || 'road'} ${Math.round(plan.dist)} m` : 'at nearest intersection'}` +
        (end ? ` end ${end.snapped ? `on ${end.name || 'road'} ${Math.round(end.dist)} m` : 'at nearest intersection'}` : ''));
      finishRoute(place, result);
    } finally {
      state.routing = false;
    }
  }

  function finishRoute(place, result) {
    state.map.route = state.trip.pts;
    updatePins();
    state.follow = true;
    window.__nav.lastRoute = { ms: result.ms, explored: result.explored, miles: result.distance / 1609.34, minutes: result.time / 60 };
    const secs = state.trip.cumT[state.trip.cumT.length - 1] * state.trip.timeScale;
    const eta = new Date(Date.now() + secs * 1000);
    banner(`To ${destLabel(place)}`, `${miles(state.trip.total)} · ${duration(secs)} · arrive ${clockTime(eta)}`);
    if (!state.rerouting) toast(`Route found in ${(result.ms / 1000).toFixed(1)} s`, 1500);
    onFix({ ...state.me, replay: true });       // redraw with the route; not a new fix, so not logged
  }

  async function reroute() {
    state.rerouting = true;
    state.lastReroute = Date.now();
    toast('Off route — recalculating', 2000);
    try { await routeTo(state.trip.dest); } finally { state.rerouting = false; }
  }

  function endTrip(announce = true) {
    try { localStorage.setItem(MOVE_KEY, JSON.stringify({ at: Date.now(), speed: state.me ? state.me.speed || 0 : 0, trip: false })); } catch (_) {}
    if (announce && state.trip) log.add('end', state.me, state.trip.dest.n);
    if (state.updateReady) setTimeout(() => installUpdate(), 3000);
    state.pendingDest = null;
    stopSim();
    state.trip = null;
    if (state.saver) state.saver.restore();
    state.map.route = null;
    state.map.turn = null;
    showGuide(null);
    updatePins();
    if (announce) toast('Route ended');
    if (state.me) onFix(state.me); else redraw();
  }

  // ---- Voice ---------------------------------------------------------------------------------------

  function speak(prompt, urgent = false) {
    const v = state.voice;
    if (!v || !state.trip) return;
    v.speak(v.clipsFor(prompt, state.trip.dest, state.data.places), urgent);
  }

  function setMuted(m) {
    if (state.voice) state.voice.muted = m;
    localStorage.setItem('acornmaps.muted', m ? '1' : '');
  }

  // ---- Turn-by-turn panel --------------------------------------------------------------------------

  /** ns = nextStep() result {step, index, dist} or null to hide the panel. */
  function showGuide(ns, fix) {
    const panel = $('guide');
    if (!ns) { panel.hidden = true; $('banner').classList.remove('guiding'); showLanes(null); return; }
    panel.hidden = false;
    $('banner').classList.add('guiding');
    const { step, dist } = ns;
    $('guide-dist').textContent = dist < 25 ? 'Now' : miles(dist);
    $('guide-instr').textContent = step.text;
    if (state.guideStep !== step) {
      state.guideStep = step;
      drawTurnIcon($('turn-icon'), step);
      if (fix && fix.live && !fix.replay) log.add('note', fix, `next: ${step.text} in ${Math.round(dist)} m`);
    }
    // Mark the junction on the map.
    const P = state.trip.pts;
    state.map.turn = step.type === 'arrive' ? null : [P[2 * step.i], P[2 * step.i + 1]];
    showLanes(step.lanes && dist < 3219 ? step.lanes : null);
  }

  /** Lane arrows for the next instruction (only when some lanes are wrong for it). */
  function showLanes(hint) {
    const box = $('lanes');
    if (!hint) { box.hidden = true; box.dataset.key = ''; return; }
    const key = hint.lanes.map((l, i) => (hint.valid[i] ? '+' : '-') + l.join(';')).join('|');
    box.hidden = false;
    if (box.dataset.key === key) return;
    box.dataset.key = key;
    box.innerHTML = '';
    hint.lanes.forEach((tokens, i) => {
      const c = document.createElement('canvas');
      c.width = 22; c.height = 24;
      drawLane(c.getContext('2d'), tokens, hint.valid[i]);
      box.appendChild(c);
    });
  }

  const LANE_ANGLE = {
    through: 0, left: -90, right: 90, slight_left: -40, slight_right: 40, sharp_left: -135, sharp_right: 135,
    merge_to_left: -30, merge_to_right: 30
  };

  function drawLane(ctx, tokens, valid) {
    ctx.strokeStyle = ctx.fillStyle = valid ? '#fff' : '#636366';
    ctx.lineWidth = 2.5; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const t of tokens) {
      if (t === 'reverse') {
        ctx.beginPath(); ctx.moveTo(14, 21); ctx.lineTo(14, 10); ctx.arc(10, 10, 4, 0, Math.PI, true); ctx.lineTo(6, 14); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(6, 18); ctx.lineTo(3, 13); ctx.lineTo(9, 13); ctx.closePath(); ctx.fill();
        continue;
      }
      const deg = LANE_ANGLE[t] != null ? LANE_ANGLE[t] : 0;
      const a = deg * Math.PI / 180;
      const jx = 11; const jy = deg === 0 ? 5 : 11;
      const ex = jx + Math.sin(a) * (deg === 0 ? 0 : 6); const ey = jy - Math.cos(a) * (deg === 0 ? 0 : 6);
      ctx.beginPath(); ctx.moveTo(11, 21); ctx.lineTo(jx, jy); ctx.lineTo(ex, ey); ctx.stroke();
      const dx = Math.sin(a); const dy = -Math.cos(a);
      ctx.beginPath();
      ctx.moveTo(ex + dx * 4, ey + dy * 4); ctx.lineTo(ex - dy * 3.5, ey + dx * 3.5); ctx.lineTo(ex + dy * 3.5, ey - dx * 3.5);
      ctx.closePath(); ctx.fill();
    }
  }

  const ICON_ANGLE = {
    'straight': 0, 'slight-left': -45, 'slight-right': 45, 'left': -90, 'right': 90,
    'sharp-left': -135, 'sharp-right': 135, 'keep-left': -30, 'keep-right': 30, 'merge': 20
  };

  /** White arrow for the manoeuvre (Apple Maps style), or a pin for arrival. */
  function drawTurnIcon(canvas, step) {
    const ctx = canvas.getContext('2d');
    const W = canvas.width; const cx = W / 2;
    ctx.clearRect(0, 0, W, W);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = '#fff'; ctx.fillStyle = '#fff';
    if (step.type === 'arrive') {
      ctx.fillStyle = '#ff453a';
      ctx.beginPath(); ctx.arc(cx, 16, 10, Math.PI, 0); ctx.lineTo(cx, 38); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(cx, 16, 4, 0, Math.PI * 2); ctx.fill();
      return;
    }
    const head = (x, y, a) => {     // arrowhead at (x, y) pointing along angle a (radians from up)
      const dx = Math.sin(a); const dy = -Math.cos(a);
      ctx.beginPath();
      ctx.moveTo(x + dx * 8, y + dy * 8);
      ctx.lineTo(x - dy * 7, y + dx * 7);
      ctx.lineTo(x + dy * 7, y - dx * 7);
      ctx.closePath(); ctx.fill();
    };
    ctx.lineWidth = 5;
    if (step.type === 'uturn') {
      ctx.beginPath(); ctx.moveTo(cx + 8, 40); ctx.lineTo(cx + 8, 18);
      ctx.arc(cx, 18, 8, 0, Math.PI, true); ctx.lineTo(cx - 8, 26); ctx.stroke();
      head(cx - 8, 28, Math.PI);
      return;
    }
    const deg = ICON_ANGLE[step.type] != null ? ICON_ANGLE[step.type] : step.angle;
    const a = deg * Math.PI / 180;
    const jx = cx; const jy = deg === 0 ? 14 : 22;     // junction point on the stem
    if (step.type === 'keep-left' || step.type === 'keep-right') {     // the road you don't take, dimmed
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.beginPath(); ctx.moveTo(jx, jy); ctx.lineTo(jx - Math.sin(a) * 16, jy - Math.cos(a) * 16); ctx.stroke();
      ctx.strokeStyle = '#fff';
    }
    const len = deg === 0 ? 0 : 13;
    const ex = jx + Math.sin(a) * len; const ey = jy - Math.cos(a) * len;
    ctx.beginPath(); ctx.moveTo(cx, 41); ctx.lineTo(jx, jy); ctx.lineTo(ex, ey); ctx.stroke();
    head(ex, ey, a);
  }

  // ---- Simulated drive (testing at home) ---------------------------------------------------

  function startSim(speedup = 4) {
    if (!state.trip) return;
    stopSim();
    state.sim = { t: 0, timer: setInterval(() => {
      state.sim.t += speedup;
      const p = state.trip.simulate(state.sim.t);
      onFix({ lat: p.lat, lon: p.lon, heading: p.heading, speed: p.speed, accuracy: 5, live: false, at: Date.now() });
      if (p.done) stopSim();
    }, 1000) };
    toast(`Simulating the drive at ${speedup}× speed`);
  }

  function stopSim() {
    if (state.sim) { clearInterval(state.sim.timer); state.sim = null; }
  }

  // ---- Saved places on the map ---------------------------------------------------------------

  function updatePins() {
    if (!state.map) return;
    const pins = state.saved.list.map((p) => ({ lat: p.lat, lon: p.lon, label: p.n, color: '#ff9f0a' }));
    const dest = state.trip && state.trip.dest;
    if (dest && dest.lat != null && !dest.savedId) pins.push({ lat: dest.lat, lon: dest.lon, label: '', color: '#ff453a' });
    state.map.pins = pins;
  }

  // ---- Map updates (Wi-Fi only) ---------------------------------------------------------------------

  /** Quiet check after start-up (Wi-Fi only): say which installed maps have a newer version. Nothing
   *  downloads on its own; the user updates from Options → Maps. */
  async function autoUpdate() {
    if (!onWifiOnly()) return;
    let n = 0;
    try {
      for (const p of await fetchPackList(true)) {
        const have = state.packs.get(p.region);
        if (have && have.files && have.built < p.built) n++;
      }
      const bb = state.packs.get(BACKBONE);
      if (bb && bb.files && (await state.backbone.check()).newer) n++;
    } catch (err) { log.add('note', null, `map update check failed: ${err.message}`); }
    if (n && state.mode === 'map') toast(n === 1 ? 'A newer map is ready: Options → Maps' : `${n} newer maps are ready: Options → Maps`, 5000);
  }

  /** packs.json: every state AcornMaps can download (Wi-Fi only). */
  async function fetchPackList(fresh = false) {
    if (!state.packList || fresh) state.packList = await Updater.packList();
    return state.packList;
  }

  function tagOf(region) {
    const p = state.packList && state.packList.find((x) => x.region === region);
    return p ? p.tag : region === 'kentucky' ? 'latest' : `pack-${region}`;
  }

  /** Restart the app: start-up installs the downloaded maps before loading any map data (installing
   *  with the old map in memory got Navigator killed for memory). No ad after this restart. */
  async function installUpdate() {
    if (state.trip) return;
    banner('Installing map update', 'Restarting…');
    try { sessionStorage.setItem('acornmaps.restart', '1'); } catch (_) {}
    location.reload();
  }

  // ---- Search screen ----------------------------------------------------------------------

  let results = []; let sel = 0;

  // Street/house-number and business indexes are big (~25 MB with the neighbouring states): load them
  // when Go to opens, let them go a minute after it closes, so driving keeps only routing data.
  function loadSearchIndexes() {
    clearTimeout(loadSearchIndexes.drop);
    // The map being searched (the one in use, or another state's): a load that finishes after the
    // search has moved to a different state is dropped.
    const region = state.searchIn ? state.searchIn.region : state.pack;
    const open = state.searchIn ? (n) => openIn(region, n) : openFile;
    const still = () => (state.searchIn ? state.searchIn.region : state.pack) === region;
    if (!state.addr && loadSearchIndexes.addr !== region) {
      loadSearchIndexes.addr = region;
      const addr = new AddressIndex(open);
      addr.load().then(() => { if (still()) { state.addr = addr; if (state.mode === 'search') renderResults(sel); } }, () => {})
        .then(() => { if (loadSearchIndexes.addr === region) loadSearchIndexes.addr = null; });
    }
    if (!state.pois && loadSearchIndexes.pois !== region) {
      loadSearchIndexes.pois = region;
      const pois = new PoiIndex(open);
      pois.load().then(() => { if (still()) { state.pois = pois; if (state.mode === 'search') renderResults(sel); } }, () => {})
        .then(() => { if (loadSearchIndexes.pois === region) loadSearchIndexes.pois = null; });
    }
  }
  function dropSearchIndexesSoon() {
    clearTimeout(loadSearchIndexes.drop);
    loadSearchIndexes.drop = setTimeout(() => {
      if (state.mode !== 'search') { state.addr = null; state.pois = null; }
    }, 60000);
  }

  function openSearch(keepQuery = false) {
    loadSearchIndexes();
    state.mode = 'search';
    $('search').hidden = false;
    if (!keepQuery) $('q').value = '';
    renderResults(keepQuery ? sel : 0);
    setTimeout(() => { if (state.mode === 'search') $('q').focus(); }, 50);
  }

  function closeSearch() {
    clearTimeout(autoSearchIn.timer);
    if (state.searchIn) {             // back to searching the pack in use
      state.searchIn = null; state.addr = null; state.pois = null;
      $('q').placeholder = 'Place, business or address';
    }
    dropSearchIndexesSoon();
    $('search').hidden = true;
    $('q').blur();
    state.mode = 'map';
    mapSoftkeys();
    if (state.me) onFix(state.me); else redraw();
  }

  function searchSoftkeys() {
    softkeys('Cancel', results.length ? 'Go' : '', results[sel] && results[sel].savedId ? 'Options' : '');
  }

  let searchSeq = 0;

  /** Saved places and towns right away; streets and house numbers (read from the card) follow. */
  function renderResults(keepSel = 0) {
    const q = $('q').value;
    const seq = ++searchSeq;
    const here = state.me ? [state.me.lat, state.me.lon] : state.map.center;
    const saved = state.saved.search(q).map((p) => ({ n: p.n, lat: p.lat, lon: p.lon, t: 'Saved place', savedId: p.id }));
    const startsWithNumber = /^\s*\d+\s+\S/.test(q);
    const places = state.searchIn ? state.searchIn.places : state.data.places;
    // Towns of another state are routed to by position (their intersection ids are that pack's).
    let towns = startsWithNumber ? [] : state.searchIn
      ? NavData.prototype.searchPlaces.call({ places }, q, q.trim() ? 8 : 30).map((p) => ({ n: p.n, s: p.s, lat: p.lat, lon: p.lon, t: p.t }))
      : state.data.searchPlaces(q, q.trim() ? 8 : 30);
    // Cities and towns across the US (the backbone's list), after the ones in the pack.
    if (!startsWithNumber && q.trim().length >= 2 && state.data.bb) towns = towns.concat(usPlaces(q, towns));
    // Pack towns and US cities together: cities before towns before villages/hamlets, so "Boston"
    // lists Boston, MA ahead of the hamlets called Boston nearby (within a tier, the usual order).
    const split = splitState(q.trim().toLowerCase());
    const name = split ? split.name : q.trim().toLowerCase();
    const tier = (p) => (p.n.toLowerCase().startsWith(name) ? 0 : 10) + (PLACE_RANK[p.t] !== undefined ? PLACE_RANK[p.t] : 9);
    towns = towns.map((p, i) => [tier(p), i, p]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
    // A state was typed ("Boston, MA") and something there matches: list only that state's places.
    if (split && split.sts && towns.some((p) => split.sts.includes(p.s))) towns = towns.filter((p) => !p.s || split.sts.includes(p.s));
    const recent = q.trim() ? [] : state.saved.recent.map((r) => ({ n: r.n, s: r.s, lat: r.lat, lon: r.lon, t: 'Recent', recent: true }));
    showResults(saved.concat(recent, towns), keepSel, here);
    clearTimeout(renderResults.timer);
    // "123 Main St, Columbus, OH": streets and businesses come from that state's map, opened on its own.
    const want = autoSearchIn(split);
    const searching = state.searchIn ? state.searchIn.region : state.pack;
    const text = split ? split.name : q;
    if ((state.addr || state.pois) && q.trim().length >= 2 && (!want || want === searching)) {
      // Businesses ("walmart", "gas") and streets/house numbers, read from the card after a short pause.
      renderResults.timer = setTimeout(() => Promise.all([
        state.pois && !startsWithNumber ? state.pois.search(text, here, places, 10) : [],
        state.addr ? state.addr.search(text, here, places) : []
      ]).then(([pois, streets]) => {
        if (seq !== searchSeq || state.mode !== 'search') return;
        withState(pois, places); withState(streets, places);
        // A state typed (or half typed: "Paris, T"): only results in the states it could be.
        if (split && split.sts) {
          const fits = (r) => !r.st || split.sts.includes(r.st);
          pois = pois.filter(fits); streets = streets.filter(fits);
        }
        const keep = sel;
        showResults(startsWithNumber ? saved.concat(streets) : saved.concat(towns, pois, streets), keep, here);
      }).catch((err) => toast('Search: ' + err.message)), 250);
    }
  }

  /**
   * The state typed at the end of the query decides whose streets and businesses are searched: that
   * state's map is opened on its own (once typing pauses, so "Boston, Mass…" passing through "MA"
   * doesn't load and drop indexes on every key), and the search goes back to the map in use when the
   * state is deleted again. Only one other state's indexes are ever open (≈8 MB). Returns the region
   * the query wants searched (null: whatever is open).
   */
  function autoSearchIn(split) {
    let want = split ? stateRegion(split.st) : null;
    if (want && !(state.packs.get(want) && (state.packs.get(want).files || want === HOME))) {
      if (autoSearchIn.missing !== want) {
        autoSearchIn.missing = want;
        toast(`No ${STATE_TITLE(split.st)} map on the phone: Options → Map packs`, 3000);
      }
      want = null;
    }
    const current = state.searchIn ? state.searchIn.region : state.pack;
    const target = want || (state.searchIn && state.searchIn.auto ? state.pack : current);
    clearTimeout(autoSearchIn.timer);
    if (target !== current) {
      autoSearchIn.timer = setTimeout(() => switchSearchTo(target, !!want), 600);
    }
    return want;
  }

  async function switchSearchTo(region, auto) {
    if (state.mode !== 'search') return;
    if (region === state.pack) {
      state.searchIn = null;
    } else {
      const m = state.packs.get(region);
      try {
        const places = JSON.parse(await (await openIn(region, 'places.json')).text());
        if (state.mode !== 'search') return;
        state.searchIn = { region, title: m.title, places, auto };
      } catch (err) { toast(`${m.title}: ${err.message}`); return; }
      toast(`Searching ${m.title}`, 1500);
    }
    state.addr = null; state.pois = null;
    loadSearchIndexes();
    renderResults(sel);
  }

  const STATE_TITLE = (code) => stateRegion(code).split('-').map((w) => (w === 'of' ? w : w[0].toUpperCase() + w.slice(1))).join(' ');

  /** Backbone places matching q that aren't already listed: {n, s (state), lat, lon} (no v: routed by point). */
  function usPlaces(q, have) {
    const near = (a, b) => Math.abs(a.lat - b.lat) < 0.05 && Math.abs(a.lon - b.lon) < 0.05;
    return state.data.bb.searchPlaces(q, 8)
      .filter((p) => !have.some((h) => h.n === p.n && near(h, p)))
      .map((p) => ({ n: p.n, s: p.s, lat: p.lat, lon: p.lon, t: p.t }));
  }

  /** "Boston, MA" when the place knows its state, else just the name. */
  function placeLabel(p) { return p.s ? `${p.n}, ${p.s}` : p.n; }

  /** Destination as shown on screen: "Space Needle, WA", "Boston, MA" (your saved places: just the name). */
  function destLabel(p) { const st = p.s || p.st; return st && !p.savedId ? `${p.n}, ${st}` : p.n; }

  /** Street and business results with no town nearby: the state of the nearest place (within ~30 km). */
  function withState(list, places) {
    for (const r of list) {
      if (r.st || !places) continue;
      let best = null; let bd = 0.3 * 0.3;
      for (const p of places) {
        if (!p.s) continue;
        const d = (p.lat - r.lat) ** 2 + ((p.lon - r.lon) * 0.8) ** 2;
        if (d < bd) { bd = d; best = p; }
      }
      if (best) { r.st = best.s; r.t += ` · ${best.s}`; }
    }
    return list;
  }

  function showResults(list, keepSel, here) {
    results = list;
    sel = Math.min(keepSel | 0, Math.max(0, results.length - 1));
    const ul = $('results');
    ul.innerHTML = '';
    results.forEach((p, i) => {
      const li = document.createElement('li');
      li.className = (i === sel ? 'sel' : '') + (p.savedId ? ' saved' : '') + (p.recent ? ' recent' : '');
      const away = here ? ` · ${miles(metres(here[0], here[1], p.lat, p.lon))}` : '';
      li.innerHTML = '<div class="n"></div><div class="d"></div>';
      li.firstChild.textContent = placeLabel(p);
      li.lastChild.textContent = p.t + away;
      ul.appendChild(li);
    });
    if (!results.length) ul.innerHTML = `<li class="empty">${$('q').value.trim() ? 'No matching places' : 'No places yet'}</li>`;
    else ul.children[sel].scrollIntoView({ block: 'nearest' });
    searchSoftkeys();
  }

  function moveSel(d) {
    if (!results.length) return;
    sel = (sel + d + results.length) % results.length;
    [...$('results').children].forEach((li, i) => li.classList.toggle('sel', i === sel));
    $('results').children[sel].scrollIntoView({ block: 'nearest' });
    searchSoftkeys();
  }

  /** Go to a search result. Saved places get a fresh copy (with savedId) so routing data isn't stored. */
  function goTo(p) {
    closeSearch();
    routeTo(p.savedId ? { n: p.n, lat: p.lat, lon: p.lon, savedId: p.savedId } : p);
  }

  // ---- Menus (Options sheet) -------------------------------------------------------------------
  // Items are [label, fn]. Choosing one first returns to the screen behind the menu (back), then runs fn.

  let menuItems = []; let menuSel = 0; let menuBack = null;

  function openMenu(items, back) {
    state.mode = 'menu';
    menuItems = items; menuSel = 0; menuBack = back;
    $('q').blur();
    $('menu-head').textContent = '';
    const ul = $('menu-list'); ul.innerHTML = '';
    menuItems.forEach(([label], i) => {
      const li = document.createElement('li'); li.textContent = label; li.className = i === 0 ? 'sel' : ''; ul.appendChild(li);
    });
    $('menu').hidden = false;
    ul.scrollTop = 0;                      // a new menu starts at the top, not where the last one was scrolled
    softkeys('', 'Select', 'Close');
  }

  function closeMenu() {
    $('menu').hidden = true;
    (menuBack || backToMap)();
  }

  function backToMap() { state.mode = 'map'; mapSoftkeys(); }

  function openMapMenu() {
    const items = [];
    if (state.trip) items.push(['End route', () => endTrip()]);
    if (state.me) items.push(['Save this spot', () => saveSpot(state.me.lat, state.me.lon)]);
    if (!state.follow && state.map.center) items.push(['Save map center', () => saveSpot(state.map.center[0], state.map.center[1])]);
    if (state.voice) {
      items.push([state.voice.muted ? 'Unmute voice' : 'Mute voice', () => {
        setMuted(!state.voice.muted);
        toast(state.voice.muted ? 'Voice off' : 'Voice on');
      }]);
    }
    items.push([state.headingUp ? 'North up' : 'Heading up', () => {
      state.headingUp = !state.headingUp;
      if (!state.headingUp) { state.map.heading = 0; state.map.anchorY = 0.5; }
      redraw();
    }]);
    items.push(['Maps', () => openPacks()]);
    const others = [...state.packs].filter(([r, m]) => r !== state.pack && r !== BACKBONE && m.files);
    if (others.length) items.push(['Search in another state', () => openMenu(others.map(([r, m]) => [m.title, () => openSearchIn(r)]), null)]);
    items.push(['Terms of use', () => openCredits('terms')]);
    items.push(['Privacy', () => openCredits('privacy')]);
    if (state.saved.list.length || state.saved.recent.length) items.push(['Delete saved places and history', () => openMenu([
      ['Yes, delete them', () => deleteHistory()], ['No, keep them', () => {}]], null)]);
    items.push(['Credits', () => openCredits()]);
    openMenu(items, backToMap);
  }

  // ---- Credits ------------------------------------------------------------------------------------

  /** Credits, or one of the documents: which = 'terms' | 'privacy' (read-only copies; accepting happens only in setup). */
  function openCredits(which = '') {
    state.mode = 'credits';
    const v = document.querySelector('#credits .version');
    if (v && !v.textContent) {
      fetch('manifest.webmanifest').then((r) => r.json()).then((m) => { v.textContent = `Version ${m.b2g_features.version}`; }, () => {});
    }
    $('credits-main').hidden = !!which;
    $('credits-doc').hidden = !which;
    if (which) {
      $('doc-title').textContent = which === 'terms' ? 'Terms of use' : 'Privacy note';
      const rec = AcornTerms.record();
      const when = rec ? new Date(rec.at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '';
      $('doc-agreed').textContent = which === 'terms' && rec ? `You accepted version ${rec.version} on ${when}.` : '';
      $('doc-text').textContent = which === 'terms' ? AcornTerms.termsText() : AcornTerms.privacyText();
    } else {
      const d = state.data && state.data.meta;
      const maps = [...state.packs].filter(([, m]) => m.files).map(([r, m]) => `${r === BACKBONE ? 'US highways' : m.title} ${m.version || ''}`);
      $('credits-maps').textContent = maps.length ? `Maps on this phone (${AcornStore.label()}): ${maps.join(', ')}.` : '';
      $('credits-attr').textContent = d && d.attribution && !/openstreetmap/i.test(d.attribution) ? d.attribution : '';
    }
    $('credits').hidden = false;
    $('credits-body').scrollTop = 0;
    softkeys('', '', 'Close');
  }

  /** Options › Delete saved places and history: both lists, here and in the AcornMaps folder. */
  async function deleteHistory() {
    state.saved.list = []; state.saved.recent = [];
    await state.saved.save();
    try {
      const st = AcornStore.storage();
      await new Promise((res) => { const q = st.delete(AcornStore.ROOT + 'saved-places.json'); q.onsuccess = res; q.onerror = res; });
    } catch (_) {}
    updatePins(); redraw();
    toast('Saved places and history deleted', 3000);
  }

  function closeCredits() {
    $('credits').hidden = true;
    backToMap();
  }

  function openSavedMenu(p) {
    const back = () => openSearch(true);
    const items = [
      ['Go', () => goTo(p)],
      ['Rename', () => ask('Rename', p.n, (name) => {
        state.saved.rename(p.savedId, name); updatePins(); toast(`Renamed to ${name}`);
      }, back)]
    ];
    if (state.me) {
      items.push(['Move to where I am', () => {
        state.saved.move(p.savedId, state.me.lat, state.me.lon); updatePins(); renderResults(sel); toast(`${p.n} moved here`);
      }]);
    }
    items.push(['Delete', () => openMenu([
      [`Delete ${p.n}`, () => { state.saved.remove(p.savedId); updatePins(); renderResults(0); toast(`Deleted ${p.n}`); }],
      ['Keep it', () => {}]
    ], back)]);
    openMenu(items, back);
  }

  // ---- Name prompt ------------------------------------------------------------------------------

  let askOk = null; let askBack = null;

  /** Ask for a name. onOk(name) runs after returning to the screen behind (back). */
  function ask(label, value, onOk, back) {
    state.mode = 'ask';
    askOk = onOk; askBack = back || backToMap;
    $('ask-label').textContent = label;
    $('ask-input').value = value;
    $('ask').hidden = false;
    softkeys('Cancel', 'Save', '');
    setTimeout(() => {
      if (state.mode !== 'ask') return;
      const el = $('ask-input'); el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }, 50);
  }

  function closeAsk(ok) {
    const name = $('ask-input').value.trim();
    if (ok && !name) { toast('Type a name first'); return; }
    $('ask-input').blur();
    $('ask').hidden = true;
    askBack();
    if (ok) askOk(name);
  }

  function saveSpot(lat, lon) {
    const suggestion = state.saved.has('Home') ? (state.saved.has('Work') ? '' : 'Work') : 'Home';
    ask('Name this place', suggestion, (name) => {
      const replacing = state.saved.has(name);
      state.saved.add(name, lat, lon);
      updatePins();
      redraw();
      toast(replacing ? `${name} moved to this spot` : `Saved ${name}`);
      log.add('note', { lat, lon }, `saved place ${name}`);
    }, backToMap);
  }

  // ---- Keys --------------------------------------------------------------------------------------

  document.addEventListener('keydown', (e) => {
    const k = e.key;
    if (state.mode === 'loading' || state.mode === 'ad') return;
    if (state.mode === 'setup') {
      if (k === 'ArrowDown' || k === 'ArrowUp') {
        const t = $('setup-text'); const page = Math.max(40, t.clientHeight - 16);     // a screen per press (one line kept)
        t.scrollTop += k === 'ArrowDown' ? page : -page;
        termsAtEnd();
        e.preventDefault(); return;
      }
      if (k === 'Enter' && state.setupNext && $('sk-center').textContent) { const f = state.setupNext; f(); }
      else if (k === 'SoftLeft' && state.setupBack && $('sk-left').textContent) { const f = state.setupBack; f(); }
      else if (k === 'SoftRight' && state.setupChange && $('sk-right').textContent) { const f = state.setupChange; f(); }
      else return;
      e.preventDefault();
      return;
    }
    if (state.mode === 'credits') {
      const body = $('credits-body');
      if (k === 'ArrowDown') body.scrollTop += 60;
      else if (k === 'ArrowUp') body.scrollTop -= 60;
      else if (k === 'SoftRight' || k === 'Backspace' || k === 'Enter') closeCredits();
      else return;
      e.preventDefault();
      return;
    }
    if (state.mode === 'search') {
      if (k === 'ArrowDown') moveSel(1);
      else if (k === 'ArrowUp') moveSel(-1);
      else if (k === 'Enter' && results[sel]) goTo(results[sel]);
      else if (k === 'SoftRight' && results[sel] && results[sel].savedId) openSavedMenu(results[sel]);
      else if (k === 'SoftLeft' || (k === 'Backspace' && !$('q').value)) closeSearch();
      else return;
      e.preventDefault();
      return;
    }
    if (state.mode === 'menu') {
      if (k === 'ArrowDown' || k === 'ArrowUp') {
        menuSel = (menuSel + (k === 'ArrowDown' ? 1 : -1) + menuItems.length) % menuItems.length;
        [...$('menu-list').children].forEach((li, i) => li.classList.toggle('sel', i === menuSel));
        $('menu-list').children[menuSel].scrollIntoView({ block: 'nearest' });
      } else if (k === 'Enter') { const fn = menuItems[menuSel][1]; closeMenu(); fn(); }
      else if (k === 'SoftRight' || k === 'Backspace' || k === 'ContextMenu') closeMenu();
      else return;
      e.preventDefault();
      return;
    }
    if (state.mode === 'ask') {
      if (k === 'Enter') closeAsk(true);
      else if (k === 'SoftLeft') closeAsk(false);
      else if (k === 'Backspace' && !$('ask-input').value) { /* stay: holding Backspace to clear shouldn't leave */ }
      else return;
      e.preventDefault();
      return;
    }
    // Map mode
    const step = 70;
    switch (k) {
      case 'SoftLeft': openSearch(); break;
      case 'SoftRight': openMapMenu(); break;
      case 'Enter':
        state.follow = true;
        if (state.me) onFix(state.me);
        mapSoftkeys();
        break;
      case 'ArrowUp': case 'ArrowDown': case 'ArrowLeft': case 'ArrowRight':
        state.follow = false;
        state.map.pan(k === 'ArrowLeft' ? -step : k === 'ArrowRight' ? step : 0, k === 'ArrowUp' ? -step : k === 'ArrowDown' ? step : 0);
        mapSoftkeys();
        redraw();
        break;
      default: return;
    }
    e.preventDefault();
  });

  // Streets are searched 250 ms after typing pauses (each search takes ~0.3 s on the phone).
  $('q').addEventListener('input', () => renderResults(0));

  // ---- Start -------------------------------------------------------------------------------------

  /** The launch ad: on the first launch, then every 6th (KaiAds asks for 5 sessions between full-screen
   *  ads). Never after the app restarts itself to install maps, never during setup downloads. */
  const MOVE_KEY = 'acornmaps.moving';
  /** Remember (every 15 s) whether a trip is going and how fast the phone moves, for launchAd(). */
  function noteMovement(fix) {
    if (!fix || !fix.live || Date.now() - (noteMovement.at || 0) < 15000) return;
    noteMovement.at = Date.now();
    try { localStorage.setItem(MOVE_KEY, JSON.stringify({ at: Date.now(), speed: fix.speed || 0, trip: !!state.trip })); } catch (_) {}
  }

  async function launchAd() {
    let restart = false;
    try { restart = sessionStorage.getItem('acornmaps.restart') === '1'; sessionStorage.removeItem('acornmaps.restart'); } catch (_) {}
    if (restart || !AcornTerms.accepted()) return;
    // The phone can close AcornMaps to free memory and the driver reopens it mid-trip: no ad if a trip was going,
    // or the phone was moving, in the last 30 minutes.
    try {
      const m = JSON.parse(localStorage.getItem(MOVE_KEY) || 'null');
      if (m && Date.now() - m.at < 30 * 60000 && (m.trip || m.speed > 2)) { log.add('note', null, 'launch ad skipped: recent trip'); return; }
    } catch (_) {}
    const n = Number(localStorage.getItem('acornmaps.launches') || 0);
    localStorage.setItem('acornmaps.launches', String(n + 1));
    if (n % 6 !== 0) return;
    state.mode = 'ad';
    const why = await AcornAds.showLaunchAd((m) => log.add('note', null, m));
    log.add('note', null, `launch ad: ${why}`);
    state.mode = 'loading';
  }

  function keepScreenOn() {
    if (state.wake) return;
    try {
      if (navigator.b2g && navigator.b2g.requestWakeLock) state.wake = navigator.b2g.requestWakeLock('screen');
      else if (navigator.requestWakeLock) state.wake = navigator.requestWakeLock('screen');
    } catch (_) {}
  }

  async function boot() {
    sizeCanvas();
    softkeys('', '', '');
    banner('AcornMaps', 'Starting…');
    keepScreenOn();
    // Nothing (no ad, no ads SDK, no location, no network) before the terms are accepted: first run is setup,
    // which shows them; after a terms update they come first. No ad on the launch where they're accepted.
    if (!HOME || !AcornStore.chosen()) { openSetup(); return; }
    if (!AcornTerms.accepted()) { await new Promise((resolve) => showTerms(resolve, true)); hideSetup(); state.mode = 'loading'; }
    else await launchAd();
    await readPacks();
    if (!(state.packs.get(HOME) || {}).files) { openSetup(); return; }      // home map not (fully) downloaded yet
    state.updater = packUpdater(HOME, tagOf(HOME));
    // Map updates that finished downloading last time: install them before loading any map.
    for (const r of [...state.packs.keys()]) {
      const u = r === BACKBONE ? backboneUpdater() : packUpdater(r, tagOf(r));
      try {
        if (await u.pending()) {
          u.onProgress = (p) => banner('Installing map update', `${p.text} (${p.done}/${p.total})`);
          let v; try { v = await u.install(); } catch (_) { v = await u.install(); }
          log.add('note', null, `installed map update ${v} (${u.region})`);
        }
      } catch (err) { log.add('note', null, `map update install failed (${u.region}): ${err.message}`); }
    }
    await readPacks();
    await startMap();
  }

  async function startMap() {
    try {
      const t0 = Date.now();
      const last = localStorage.getItem('acornmaps.pack');
      await loadPack(last && state.packs.has(last) && last !== BACKBONE ? last : HOME);
      // Size the map now that it's on screen: sized at start-up, while setup was showing or the app wasn't in
      // front yet, the canvas can be 0 px wide and never draw (found 2026-12-11).
      sizeCanvas();
      state.map = new MapView($('map'), state.data);
      const b = state.data.meta.bounds;
      state.map.center = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
      window.__nav.loadMs = Date.now() - t0;
      await state.saved.load();
      updatePins();
    } catch (err) {
      banner('Map missing', `${packTitle(HOME)}: ${err.message}`);
      openMenu([[`Download ${packTitle(HOME)} again`, () => openSetup(true)]], () => openSetup(true));
      return;
    }
    state.mode = 'map';
    banner(packTitle(state.pack), 'Waiting for GPS…');
    mapSoftkeys();
    redraw();
    startGps();
    setTimeout(() => autoUpdate(), 15000);   // after start-up settles; Wi-Fi only
  }

  // ---- First run: notice, where to keep maps, your state, download --------------------------------------

  function setupScreen(title, text, keys = ['', 'Next', ''], progress = null) {
    state.mode = 'setup';
    $('setup').hidden = false;
    $('setup-pin').hidden = true;          // the I agree line: only on the terms screens
    $('setup').classList.remove('doc');
    state.setupChange = null;
    $('setup').classList.toggle('welcome', /^Welcome|^Download your map/.test(title));   // the acorn only there
    $('setup-title').textContent = title;
    $('setup-text').textContent = text;
    const bar = $('setup-bar');
    bar.hidden = progress === null;
    if (progress !== null) $('setup-fill').style.width = `${Math.round(100 * Math.min(1, progress))}%`;
    softkeys(...keys);
  }
  function hideSetup() { $('setup').hidden = true; }

  /** First run (or the home map went missing): notice → your state (and its size) → where to keep it → download. */
  function openSetup(again = false) {
    setupScreen(again ? 'Download your map' : 'Welcome to AcornMaps',
      'Spoken directions using just GPS. No internet or cell service needed.\n\n' +
      'Use at your own risk: directions, speed limits and your location can be wrong, especially in school and work zones. Road signs come first.\n\n' +
      'AcornMaps doesn\'t send your location to us.');
    state.setupNext = () => (AcornTerms.accepted() ? chooseState() : showTerms(() => chooseState()));
  }

  /** Show "I agree" (right key) once the terms have been scrolled to the end. */
  function termsAtEnd() {
    const t = $('setup-text');
    if (!state.termsScroll) return;
    if (t.scrollTop + t.clientHeight >= t.scrollHeight - 4) {
      state.termsScroll = false;
      // The sentence saying what I agree means appears with the key, and both stay on screen.
      $('setup-pin').textContent = AcornTerms.ADVISAL;
      $('setup-pin').hidden = false;
      $('sk-right').textContent = 'I agree';
      state.setupChange = state.termsAgree;
      t.scrollTop = t.scrollHeight;
    }
  }

  /**
   * Terms of use + privacy note (acorn_terms.js). Scroll to the end, then "I agree" (right key) and a confirm
   * step; the line saying what "I agree" means stays pinned above the keys. OK does nothing here; No thanks
   * explains and offers Read again / Close app. updated = shown again because the terms changed.
   */
  function showTerms(next, updated = false) {
    setupScreen(updated ? 'Terms updated' : 'Terms of use',
      'Please read, then hold Down to reach the end and agree.\n\n' + AcornTerms.agreeText() + '\n\nEnd of the terms.', ['No thanks', '', '']);
    $('setup').classList.add('doc');
    $('setup-text').scrollTop = 0;
    state.setupNext = null;
    state.termsAgree = () => confirmTerms(next, updated);
    state.termsScroll = true;
    termsAtEnd();
    state.setupBack = () => {
      state.termsScroll = false;
      setupScreen('Terms of use', 'AcornMaps can only be used if you accept its terms.', ['Close app', 'Read again', '']);
      state.setupNext = () => showTerms(next, updated);
      state.setupBack = () => window.close();
    };
  }

  function confirmTerms(next, updated) {
    setupScreen('Agree to the terms?', `Agree to the AcornMaps Terms of Use, version ${AcornTerms.VERSION}?`, ['Cancel', '', 'Agree']);
    $('setup-pin').textContent = AcornTerms.ADVISAL;
    $('setup-pin').hidden = false;
    state.setupNext = null;
    state.setupBack = () => { showTerms(next, updated); const t = $('setup-text'); t.scrollTop = t.scrollHeight; termsAtEnd(); };
    state.setupChange = async () => {
      let app = '';
      try { app = (await (await fetch('manifest.webmanifest')).json()).b2g_features.version; } catch (_) {}
      const rec = AcornTerms.accept(app);
      log.add('note', null, `terms ${rec.version} accepted (${rec.textHash})`);
      next();
    };
  }

  /** A release's manifest straight from GitHub: sizes before anything touches storage. */
  function releaseManifest(tag) {
    const base = 'https://github.com/grace-house-kids/navigator-maps/releases/';
    const url = (tag === 'latest' ? `${base}latest/download/` : `${base}download/${tag}/`) + 'manifest.json?t=' + Date.now();
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest({ mozSystem: true });
      x.open('GET', url, true); x.responseType = 'json'; x.timeout = 30000;
      x.onload = () => (x.status === 200 && x.response ? resolve(x.response) : reject(new Error(`HTTP ${x.status}`)));
      x.onerror = () => reject(new Error('network error'));
      x.ontimeout = () => reject(new Error('timed out'));
      x.send();
    });
  }
  const bytesOf = (m, only) => m.files.filter((f) => only(f.name)).reduce((s, f) => s + f.size, 0);
  const hasRoom = (free, bytes) => free >= bytes * 1.05 + 20e6;

  async function chooseState() {
    state.setupBack = null;
    if (!online()) {
      setupScreen('No internet', 'The map downloads once, then works without internet. Connect to Wi-Fi (best) or turn on mobile data, then press Retry.', ['', 'Retry', '']);
      state.setupNext = () => chooseState();
      return;
    }
    setupScreen('Your state', 'Getting the list of maps…', ['', '', '']);
    let list;
    try { list = await small(() => fetchPackList()); } catch (err) {
      setupScreen('Your state', `Couldn't get the list of maps (${err.message}).`, ['', 'Retry', '']);
      state.setupNext = () => chooseState();
      return;
    }
    hideSetup();
    const sorted = [...list].sort((a, b) => a.title.localeCompare(b.title));
    openMenu(sorted.map((p) => [p.title, () => sizeState(p)]), () => openSetup());
    $('menu-head').textContent = 'Which state do you live in?';
  }

  /** How big this state's map is, and the US highways for long trips. */
  async function sizeState(p) {
    setupScreen(p.title, 'Checking the size of the map…', ['', '', '']);
    try {
      const m = await releaseManifest(p.tag);
      const bbm = p.tag === 'latest' ? m : await releaseManifest('latest');
      state.setupPick = { p, need: bytesOf(m, packOnly), bb: bytesOf(bbm, backboneOnly) };
    } catch (err) {
      setupScreen(p.title, `Couldn't reach the map (${err.message}).`, ['Back', 'Retry', '']);
      state.setupNext = () => sizeState(p); state.setupBack = () => chooseState();
      return;
    }
    if (AcornStore.chosen() && AcornStore.storage()) confirmDownload(); else askStorage();
  }

  /** KaiOS's own storage prompt shows a raw label ("perm-device-storage-sdcard:read-appRequest") instead of a
   *  sentence, so say what it is before it appears. */
  function askStorage() {
    const { p, need } = state.setupPick;
    setupScreen('Allow storage', `${p.title}'s map is ${sizeText(need)}. Next, your phone asks up to 3 times whether AcornMaps may use storage (to read, create and change map files).\n\n` +
      'The questions look garbled (a KaiOS mistake). Press the right key, Allow, each time.', ['Back', 'OK', '']);
    state.setupNext = () => chooseStorage();
    state.setupBack = () => chooseState();
  }

  function storageDenied() {
    setupScreen('Storage is off', 'AcornMaps needs storage to keep maps. Turn it on in Settings › Privacy & Security › ' +
      'App permissions › AcornMaps › Storage, then press Retry.', ['', 'Retry', '']);
    state.setupNext = () => chooseStorage();
    state.setupBack = null;
  }

  /** Where the maps go. Nobody should have to work that out: use the SD card when it has room for the
   *  state and the US highways (the phone's own storage is small and also holds photos and apps), else
   *  whichever place has room for the state. The confirm screen says where, with Change to pick another. */
  async function chooseStorage(pick = false) {
    const { p, need, bb } = state.setupPick;
    setupScreen('Where to keep maps', 'Looking for storage…', ['', '', '']);
    const all = await AcornStore.volumes();
    if (all.length && all.every((v) => v.denied)) { storageDenied(); return; }
    const vols = all.filter((v) => v.ok);
    if (!vols.length) {
      setupScreen('No storage', 'This phone has no storage AcornMaps can use. Check Settings › Storage.', ['', 'Retry', '']);
      state.setupNext = () => chooseStorage();
      return;
    }
    const best = vols.find((v) => v.removable && hasRoom(v.free, need + bb)) || vols.find((v) => hasRoom(v.free, need));
    state.setupVolumes = vols;
    state.noCard = !vols.some((v) => v.removable);
    if (!pick && best) { checkStorage(best); return; }
    if (!best) {
      setupScreen(p.title, `${p.title}'s map needs ${sizeText(need)}, and there isn't that much free space` +
        (state.noCard ? ' on the phone. A microSD card (8 GB or more) solves that: put one in, then press Retry.'
          : ' on the SD card or the phone. Free up some room, then press Retry.'), ['Back', 'Retry', '']);
      state.setupBack = () => chooseState(); state.setupNext = () => chooseStorage();
      return;
    }
    // Change: every place, what the map would take there.
    hideSetup();
    openMenu(vols.map((v) => {
      let note;
      if (!hasRoom(v.free, need)) note = 'Not enough room';
      else if (v.removable) note = v === best ? 'Recommended' : 'Room for it';
      else note = `Uses ${Math.max(1, Math.round(100 * need / v.free))}% of the phone's free space`;
      return [`${v.label} · ${sizeText(v.free)} free\n${note}`, hasRoom(v.free, need)
        ? () => checkStorage(v)
        : () => { toast(`Not enough room: ${p.title} needs ${sizeText(need)}`, 3000); chooseStorage(true); }];
    }), () => confirmDownload());
    $('menu-head').textContent = `Where to keep ${p.title} (${sizeText(need)})?`;
  }

  /** The phone's other two storage questions, asked now (see AcornStore.probe). */
  async function checkStorage(v) {
    AcornStore.choose(v.name);
    setupScreen('Allow storage', 'If your phone asks again, press the right key, Allow.', ['', '', '']);
    try { await AcornStore.probe(); } catch (err) {
      log.add('note', null, `storage check: ${err && (err.name || err.message)}`);
      storageDenied();
      return;
    }
    confirmDownload();
  }

  async function confirmDownload() {
    const { p, need } = state.setupPick;
    const where = AcornStore.label() === 'SD card' ? 'the SD card' : 'the phone';
    const free = await AcornStore.free();
    if (free && !hasRoom(free, need)) {
      setupScreen(p.title, `${p.title}'s map needs ${sizeText(need)}, but ${where} has ${sizeText(free)} free. Free up some room, or pick a smaller state.`, ['Back', '', '']);
      state.setupBack = () => chooseState(); state.setupNext = null;
      return;
    }
    const change = state.setupVolumes && state.setupVolumes.length > 1 && !(state.packs.get(HOME) || {}).files;
    const wifi = onWifiOnly();
    const how = wifi ? 'Keep Wi-Fi on and the phone plugged in until it finishes. If it stops, it picks up where it left off.'
      : `Not on Wi-Fi: this uses ${sizeText(need)} of mobile data, which ${DATA_WARNING}. Press Back to wait for Wi-Fi.`;
    const tip = state.noCard ? ' No SD card found: a microSD card (8 GB or more) makes room for more states.' : '';
    setupScreen(p.title, `Download ${p.title} (${sizeText(need)}) to ${where} (${sizeText(free)} free)?${tip}\n\n${how}`,
      ['Back', wifi ? 'Download' : 'Use data', change ? 'Change' : '']);
    state.setupBack = () => chooseState();
    state.setupChange = change ? () => chooseStorage(true) : null;
    state.setupNext = async () => {
      state.setupNext = null; state.setupBack = null;
      if (!wifi) AcornNet.allowData = true;            // the user chose "Use data" for this download
      setupScreen(`Downloading ${p.title}`, 'Starting…', ['', '', ''], 0);
      const u = packUpdater(p.region, p.tag);
      let plan;
      try { plan = await u.check(); } catch (err) {
        setupScreen(p.title, `Couldn't start the download (${err.message}).`, ['Back', 'Retry', '']);
        state.setupNext = () => confirmDownload(); state.setupBack = () => chooseState();
        return;
      }
      downloadHome(p, u, plan);
    };
  }

  async function downloadHome(p, u, plan) {
    state.setupNext = null; state.setupBack = null;
    // Remember the choice now: if the app is closed part-way, the next start offers to finish it.
    HOME = p.region; localStorage.setItem(HOME_KEY, HOME);
    state.pack = HOME;
    state.afterDownload = async () => { await readPacks(); offerBackbone(); };
    if (await downloadWithProgress(p.title, u, plan, () => confirmDownload())) state.afterDownload();
  }

  /** Download a plan on the setup screen; true when done. */
  async function downloadWithProgress(title, u, plan, retry) {
    keepScreenOn();
    setupScreen(`Downloading ${title}`, `0 of ${sizeText(plan.bytes)}`, ['', '', ''], 0);
    u.onProgress = (pr) => {
      if (state.mode !== 'setup') return;
      $('setup-text').textContent = `${sizeText(pr.done)} of ${sizeText(pr.total)}`;
      $('setup-fill').style.width = `${Math.round(100 * pr.done / Math.max(1, pr.total))}%`;
    };
    try {
      if (plan.newer) await u.download(plan);
      if (!plan.installed && await u.pending()) await u.install();
      return true;
    } catch (err) {
      setupScreen(`Downloading ${title}`, `Stopped: ${err.message}. Press Retry to continue where it left off.`, ['', 'Retry', '']);
      // Retry goes back to the screen that asked (it checks Wi-Fi / mobile data again); the download
      // carries on from the parts already on the phone.
      state.setupNext = retry;
      return false;
    }
  }

  async function offerBackbone() {
    state.afterDownload = null;
    const bb = state.packs.get(BACKBONE);
    if (bb && bb.files) { finishSetup(); return; }
    let plan = null;
    try { plan = await small(() => state.backbone.check()); } catch (_) {}
    if (!plan) { finishSetup(); return; }
    const free = await AcornStore.free();
    const where = AcornStore.label() === 'SD card' ? 'the SD card' : 'the phone';
    if (free && !hasRoom(free, plan.bytes)) {
      setupScreen('Long trips', `Directions to other states need the US highways (${sizeText(plan.bytes)}), but ${where} has ` +
        `${sizeText(free)} free.` + (state.noCard ? ' A microSD card would make room.' : '') + ' Your state\'s map works without them.', ['', 'OK', '']);
      state.setupNext = () => finishSetup();
      return;
    }
    const wifi = onWifiOnly();
    setupScreen('Long trips', `For directions to other states, add the US highways: ${sizeText(plan.bytes)} more ` +
      `(${sizeText(free)} free on ${where}).` + (wifi ? '' : ` Not on Wi-Fi: that's ${sizeText(plan.bytes)} of mobile data, which ${DATA_WARNING}.`) +
      ' You can also add them later from Options › Maps.', ['Not now', wifi ? 'Add' : 'Use data', '']);
    state.setupBack = () => finishSetup();
    state.setupNext = async () => {
      if (!wifi) AcornNet.allowData = true;
      state.afterDownload = () => { readPacks().then(finishSetup); };
      if (await downloadWithProgress('US highways', state.backbone, plan, () => offerBackbone())) state.afterDownload();
    };
  }

  async function finishSetup() {
    state.setupNext = null; state.setupBack = null; state.afterDownload = null;
    AcornNet.allowData = false;
    hideSetup();
    state.updater = packUpdater(HOME, tagOf(HOME));
    await readPacks();
    await startMap();
  }

  // ---- Maps: your state, other states, US highways ----------------------------------------------------

  /** Which packs are here: home, the US highways, and other states installed from Maps. */
  async function readPacks() {
    let names = [];
    try { names = JSON.parse(localStorage.getItem(PACKS_KEY) || '[]'); } catch (_) {}
    state.packs = new Map();
    for (const r of [HOME, BACKBONE, ...names]) {
      if (!r || state.packs.has(r)) continue;
      try { state.packs.set(r, JSON.parse(await (await openIn(r, 'manifest.json')).text())); } catch (_) {}
    }
    const bb = state.packs.get(BACKBONE);
    if (bb) bb.title = 'US highways';
  }

  function savePacks() {
    localStorage.setItem(PACKS_KEY, JSON.stringify([...state.packs.keys()].filter((r) => r !== HOME && r !== BACKBONE)));
  }

  /** Load map pack `region` and make it the one in use (routing, map, search). */
  async function loadPack(region) {
    state.pack = region;
    state.data = await new NavData(openFile).load((msg) => banner('AcornMaps', msg));
    state.router = new Router(state.data);
    state.long = null;
    await loadBackbone();
    if (state.map) state.map.data = state.data;
    // Search indexes belong to the old pack: they reload when Go to opens.
    state.addr = null; state.pois = null;
    if (!state.voice) {
      const voice = new Voice();
      const muted = localStorage.getItem('acornmaps.muted') === '1';
      voice.load().then(() => { voice.muted = muted; state.voice = voice; }, (err) => { log.add('note', null, `voice: ${err.message}`); });
    }
    localStorage.setItem('acornmaps.pack', region);
  }

  /**
   * Driving out of the pack in use and into another installed one: switch to it (and reroute, so the
   * rest of the trip has its streets). Checked every 20 s; only when the pack in use has no road near you.
   */
  async function maybeSwitchPack(fix) {
    if (state.switching || state.packs.size < 2 || Date.now() - (state.lastPackCheck || 0) < 20000) return;
    state.lastPackCheck = Date.now();
    if ((await state.data.roadsNear(fix.lat, fix.lon, 300, true)).length) return;
    const inside = (b) => b && fix.lat >= b[0] && fix.lat <= b[2] && fix.lon >= b[1] && fix.lon <= b[3];
    const prev = state.pack;
    for (const [region, m] of state.packs) {
      if (region === state.pack || region === BACKBONE || !m.files || !inside(m.bounds)) continue;
      state.switching = true;
      try {
        toast(`Entering ${m.title}: loading its map…`, 3000);
        const dest = state.trip ? state.trip.dest : null;
        if (state.trip) { state.trip = null; state.map.route = null; showGuide(null); }
        await loadPack(region);
        if ((await state.data.roadsNear(fix.lat, fix.lon, 300, true)).length === 0) {
          await loadPack(prev);                          // inside its box but not on its roads: go back
          if (dest) { dest.end = null; await routeTo(dest); }
          continue;
        }
        log.add('note', fix, `switched to map pack ${region}`);
        if (dest) { dest.end = null; await routeTo(dest); }
        return;
      } catch (err) {
        log.add('note', fix, `map pack ${region} failed to load: ${err.message}`);
        try { if (state.pack !== prev) await loadPack(prev); } catch (_) {}
      } finally { state.switching = false; }
    }
  }

  /** Go to, searching another installed state's places, addresses and businesses. */
  async function openSearchIn(region) {
    const m = state.packs.get(region);
    try {
      const places = JSON.parse(await (await openIn(region, 'places.json')).text());
      state.searchIn = { region, title: m.title, places };
      state.addr = null; state.pois = null;
      $('q').placeholder = `Search ${m.title}`;
      openSearch();
    } catch (err) { toast(`${m.title}: ${err.message}`); }
  }

  function sizeText(bytes) { return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`; }

  /** Options → Maps: the US highways, then every state, with what's installed. */
  async function openPacks() {
    if (!online()) {
      const have = [...state.packs].filter(([, m]) => m.files);
      openMenu(have.map(([r, m]) => [`${m.title} · on this phone`, () => packActions({ region: r, title: m.title, tag: r === BACKBONE ? 'latest' : tagOf(r), bytes: m.total_bytes || 0, built: m.built }, true)]), null);
      $('menu-head').textContent = 'No internet: connect to download maps';
      return;
    }
    toast('Getting the list of maps…', 2000);
    let list;
    try { list = await small(() => fetchPackList(true)); } catch (err) { toast(`Maps: ${err.message}`, 4000); return; }
    const rows = list.map((p) => {
      const have = state.packs.get(p.region);
      const update = !!(have && have.files && have.built < p.built);
      const status = !have || !have.files ? '' : update ? ' · update' : p.region === HOME ? ' · home' : ' · on phone';
      return { update, item: [`${p.title}${status}`, () => packActions(p)] };
    });
    const bb = state.packs.get(BACKBONE);
    // The US highways come from the same release as Kentucky's map ('latest'): newer if that was built later.
    const latest = list.find((p) => p.tag === 'latest');
    const bbStatus = !bb || !bb.files ? '' : latest && bb.built < latest.built ? ' · update' : ' · on phone';
    const bbItem = [`US highways (long trips)${bbStatus}`, () => backboneActions()];
    const items = [bbItem].concat(rows.filter((r) => r.update).map((r) => r.item), rows.filter((r) => !r.update).map((r) => r.item));
    openMenu(items, null);
    $('menu-head').textContent = `Maps · ${AcornStore.label()} · ${sizeText(await AcornStore.free())} free` + (onWifiOnly() ? '' : ' · not on Wi-Fi');
  }

  async function backboneActions() {
    const have = state.packs.get(BACKBONE);
    const items = [];
    if (!have || !have.files) items.push(['Download', () => installPack({ region: BACKBONE, title: 'US highways', tag: 'latest' })]);
    else {
      items.push(['Check for update', () => installPack({ region: BACKBONE, title: 'US highways', tag: 'latest' })]);
      items.push([`Remove (frees ${sizeText(have.total_bytes || 0)})`, () => openMenu([
        ['Yes, remove the US highways', () => removePack({ region: BACKBONE, title: 'US highways', tag: 'latest' })], ['No, keep them', () => {}]], null)]);
    }
    openMenu(items, null);
    $('menu-head').textContent = 'Directions to other states';
  }

  function packActions(p, offline = false) {
    const have = state.packs.get(p.region);
    const installed = have && have.files;
    const items = [];
    if (!installed) items.push([p.bytes ? `Download (about ${sizeText(p.bytes)})` : 'Download', () => installPack(p)]);
    else {
      if (!offline && have.built < p.built) items.push(['Update now', () => installPack(p)]);
      if (p.region !== HOME) items.push([`Remove (frees ${sizeText(have.total_bytes || p.bytes)})`, () => openMenu([
        [`Yes, remove ${p.title}`, () => removePack(p)], ['No, keep it', () => {}]], null)]);
      else items.push(['Your home state (stays on the phone)', () => {}]);
    }
    openMenu(items, null);
    $('menu-head').textContent = p.title;
  }

  /** Download (or update) a pack: on Wi-Fi straight away, on mobile data only after "Use data". The pack in
   *  use updates at the next start. */
  async function installPack(p) {
    const u = p.region === BACKBONE ? state.backbone : p.region === HOME ? state.updater : packUpdater(p.region, p.tag);
    if (state.packBusy || u.busy) { toast('A map download is already running'); return; }
    if (!online()) { toast('No internet connection'); return; }
    let plan;
    try { plan = await small(() => u.check()); } catch (err) { toast(`${p.title}: ${err.message}`, 5000); return; }
    if (!plan.newer) { toast(`${p.title} is up to date`); return; }
    const free = await AcornStore.free();
    if (free && !hasRoom(free, plan.bytes)) {
      toast(`${p.title} needs ${sizeText(plan.bytes)}; ${sizeText(free)} free` + (AcornStore.label() === 'Phone' ? '. A microSD card would make room.' : ''), 5000);
      return;
    }
    if (onWifiOnly()) { runInstall(p, u, plan, false); return; }
    openMenu([[`Use mobile data (${sizeText(plan.bytes)})`, () => runInstall(p, u, plan, true)], ['Wait for Wi-Fi', () => {}]], null);
    $('menu-head').textContent = `Not on Wi-Fi. Downloading ${p.title} ${DATA_WARNING}.`;
  }

  async function runInstall(p, u, plan, useData) {
    if (state.packBusy || u.busy) { toast('A map download is already running'); return; }
    state.packBusy = true;
    if (useData) AcornNet.allowData = true;
    try {
      toast(`Downloading ${p.title}: ${sizeText(plan.bytes)}`, 4000);
      let last = -10;
      u.onProgress = (pr) => {
        const pct = Math.floor(100 * pr.done / pr.total);
        if (pct >= last + 10 && state.mode === 'map') { last = pct; toast(`${p.title}: ${pct}%`, 1500); }
      };
      await u.download(plan);
      const inUse = p.region === state.pack || p.region === BACKBONE;
      if (!plan.installed && !inUse) await u.install();      // not in use: install now
      log.add('note', null, `map pack ${p.region} ${plan.remote.version} downloaded`);
      await readPacksAdd(p.region);
      if (inUse && !plan.installed) { state.updateReady = true; if (!state.trip) installUpdate(); else toast('New maps downloaded; they install after this route', 4000); }
      else if (p.region === BACKBONE && !state.trip) { await loadPack(state.pack); toast('US highways ready: directions to any state', 3000); }
      else toast(`${p.title} map ready`, 3000);
    } catch (err) {
      toast(`${p.title}: ${err.message}`, 5000);
      log.add('note', null, `map pack ${p.region} failed: ${err.message}`);
    } finally { state.packBusy = false; if (useData) AcornNet.allowData = false; }
  }

  async function readPacksAdd(region) {
    const names = new Set([...state.packs.keys()]); names.add(region);
    localStorage.setItem(PACKS_KEY, JSON.stringify([...names].filter((r) => r !== HOME && r !== BACKBONE)));
    await readPacks();
  }

  async function removePack(p) {
    if (p.region === state.pack) { toast(`Switching to ${packTitle(HOME)} first…`); await loadPack(HOME); state.map.data = state.data; redraw(); }
    const u = p.region === BACKBONE ? state.backbone : packUpdater(p.region, p.tag);
    if (p.region === BACKBONE) { state.long = null; if (state.data) state.data.portals = null; }
    await u.uninstall();
    state.packs.delete(p.region); savePacks();
    if (p.region === BACKBONE && !state.trip) await loadPack(state.pack);
    toast(`${p.title} removed`, 3000);
  }

  /**
   * The national backbone (bb-*.bin next to the pack, from the same map build) and the portal table
   * joining it to the pack. Optional: without it, routes stay inside the pack.
   */
  async function loadBackbone() {
    try {
      const open = (n) => openIn(BACKBONE, 'bb-' + n);   // the US highways: their own folder, optional
      const bb = await new NavData(open, { lazyExits: true }).load(() => banner('Navigator', 'Loading US highways…'));
      const portals = new Portals(await (await openFile('portals.bin')).arrayBuffer());
      if (portals.bbCount !== bb.nv) throw new Error('portals.bin is for a different backbone');
      const ch = await new CH(await open('chp.bin'), await open('chedges.bin')).init();
      state.data.attach(bb);
      state.data.portals = portals;
      state.long = new LongRouter(state.data, state.router, ch, portals, await open('chid.bin'));
    } catch (err) {
      log.add('note', null, `no US backbone: ${err.message}`);
    }
  }

  // Debug hooks (used from the Mac through the debugger).
  window.__nav = { state, onFix, routeTo, loadPack, openPacks, installPack, startSim, stopSim, log, saveSpot, openSearch, showGuide, speak, openSetup, openCredits, launchAd, deleteHistory };
  // Save anything still buffered when the app closes.
  window.addEventListener('beforeunload', () => { log.flush(); if (state.saver) state.saver.restore(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) { log.flush(); if (state.saver) state.saver.restore(); } });
  window.addEventListener('error', (e) => toast('Error: ' + e.message, 6000));
  window.addEventListener('unhandledrejection', (e) => toast('Error: ' + (e.reason && (e.reason.message || e.reason)), 6000));
  boot();
})();
