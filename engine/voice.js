'use strict';
// Spoken directions. KaiOS has no text-to-speech, so every phrase and road name was recorded on the
// Mac (build/voice/build_voice.py) into voice.bin; a prompt is one phrase clip ("in half a mile,
// turn left onto") plus at most one name clip ("Main Street"), played back to back.
//
// Announcer decides WHEN to speak (pure logic, tested in Node); Voice plays clips on the phone.

(function (exports) {
  const BB = 0x40000000;          // backbone ids (data.js)
  const FEET = [200, 300, 400, 500, 600, 800, 1000];
  const MILES = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 5, 6, 7, 8, 9, 10, 15, 20, 25, 30, 40, 50, 60, 70, 80, 90, 100];

  function milesWords(x) {
    return ({ 0.25: 'a quarter mile', 0.5: 'half a mile', 0.75: 'three quarters of a mile', 1: '1 mile', 1.5: '1 and a half miles' })[x] || `${x} miles`;
  }

  /** Spoken distance for a prompt ("500 feet", "half a mile"); maxMiles caps the recorded set. */
  function distWords(m, maxMiles = 10) {
    const ft = m * 3.28084;
    if (ft < 1100) {
      let best = FEET[0];
      for (const f of FEET) if (Math.abs(f - ft) < Math.abs(best - ft)) best = f;
      return `${best} feet`;
    }
    const mi = m / 1609.34;
    let best = MILES[0];
    for (const x of MILES) if (x <= maxMiles && Math.abs(x - mi) < Math.abs(best - mi)) best = x;
    return milesWords(best);
  }

  /**
   * When to speak, for one trip. Three prompts per step at most:
   *   early  ("In 2 miles, take the exit…")    — 2 mi on highways, 1 mi on fast roads, ½ mi otherwise
   *   near   ("In 500 feet, turn left")        — ~15 s before the turn
   *   now    ("Turn left")                      — ~4 s before
   * plus "continue for N miles" after a turn when the next one is far away.
   */
  class Announcer {
    constructor() { this.reset(); }

    reset() { this.done = new Set(); this.lastIndex = -1; }

    /** @returns {Array<object>} prompts to speak now (usually 0 or 1) */
    update(ns, speedMps, steps) {
      if (!ns) return [];
      const { step, index, dist } = ns;
      const v = Math.max(speedMps || 0, 8);            // assume at least ~18 mph when parked/slow
      const out = [];
      const farDist = v > 22 ? 3219 : v > 15 ? 1609 : 805;
      const nearDist = Math.min(800, Math.max(150, v * 15));
      const nowDist = Math.max(25, v * 4);
      const next = steps[index + 1];
      const thenStep = next && next.type !== 'arrive' && next.d - step.d < 250 ? next : null;

      if (index !== this.lastIndex) {
        this.lastIndex = index;
        // Far to the next instruction (after a turn, or at the start): how far to keep going.
        if (dist > farDist * 2 && dist > 3219) {
          out.push({ kind: 'continue', words: milesWords(nearestMiles(dist)) });
          this.done.add(`${index}:continue`);
        }
      }
      const tier = dist <= nowDist ? 'now' : dist <= nearDist ? 'near' : dist <= farDist && dist > nearDist + 300 ? 'early' : null;
      if (!tier) return out;
      const key = `${index}:${tier}`;
      if (this.done.has(key)) return out;
      // Mark this tier and any earlier ones as done (don't say "in 2 miles" after "in 500 feet").
      for (const t of ['early', 'near', 'now']) { this.done.add(`${index}:${t}`); if (t === tier) break; }
      if (step.type === 'arrive') {
        if (tier !== 'now') out.push({ kind: 'arrive-ahead', words: distWords(dist), side: step.side });
        return out;
      }
      // Street names only in the early warning, when there's time to hear them. Near the turn it's
      // just "In 800 feet, turn right", then "Turn right"; the screen shows the full instruction.
      const short = { ...step.say, conn: '', nameId: -1, sign: '' };
      if (tier === 'now') {
        out.push({ kind: 'turn', say: short, then: thenStep && thenStep.say });
      } else {
        out.push({ kind: 'turn', words: distWords(dist), say: tier === 'early' ? step.say : short,
          then: tier === 'near' && thenStep ? thenStep.say : null,
          lane: step.lanes && step.lanes.say ? step.lanes.say : '' });
      }
      return out;
    }
  }

  function nearestMiles(m) {
    const mi = m / 1609.34;
    let best = 1;
    for (const x of MILES) if (x >= 1 && Math.abs(x - mi) < Math.abs(best - mi)) best = x;
    return best;
  }

  /** Plays recorded clips. */
  class Voice {
    /** @param open  opens voice.idx / voice.json (per map pack)  @param [openBin]  opens voice.bin (shared by all packs) */
    constructor(open, openBin = open) {
      this.open = open; this.openBin = openBin; this.ready = null; this.queue = []; this.playing = null; this.muted = false;
      // 'notification' plays over music (Shuffle) instead of pausing it like a second 'content' stream would.
      this.channel = 'notification';
    }

    load() {
      if (!this.ready) this.ready = this.doLoad();
      return this.ready;
    }

    async doLoad() {
      // This pack's clips, then the national highway names' own table (bb-voice.*, next to the voice
      // files). Clip numbers from the second table carry the BB flag.
      this.tab = await this.loadTable(this.open, 'voice');
      this.phrases = this.tab.phrases; this.nameClip = this.tab.names; this.placeClip = this.tab.places;
      try {
        this.bbTab = await this.loadTable(this.openBin, 'bb-voice', BB);
        this.bbNameClip = this.bbTab.names;
        this.phrases = Object.assign({}, this.bbTab.phrases, this.phrases);
      } catch (_) { this.bbTab = null; this.bbNameClip = null; }
      // The voice files (voice.bin, voice-2.bin, …: one recording set shared by every pack). A file
      // that is missing or shorter than an index expects (the phone hasn't been given the newer
      // recordings yet) just leaves those clips silent.
      this.files = [];
      for (const t of [this.tab, this.bbTab]) {
        if (!t) continue;
        for (let k = 0; k < t.need.length; k++) {
          if (!t.need[k] || this.files[k] === null) continue;
          if (this.files[k] === undefined) {
            try { this.files[k] = await this.openBin(k ? `voice-${k + 1}.bin` : 'voice.bin'); } catch (_) { this.files[k] = null; continue; }
          }
          if (this.files[k] && this.files[k].size < t.need[k]) t.bad = (t.bad || 0) | (1 << k);
        }
      }
      if (!this.files.some(Boolean)) throw new Error('no voice files');
      return this;
    }

    /** voice.idx (v1: one table of every clip in voice.bin; v2: only this map's clips) + voice.json. */
    async loadTable(open, base, flag = 0) {
      const j = JSON.parse(await (await open(base + '.json')).text());
      const buf = await (await open(base + '.idx')).arrayBuffer();
      const [ver, nClips, nNames, nPlaces] = new Uint32Array(buf, 4, 4);
      const t = { flag, bad: 0 };
      let o;
      if (ver >= 2) {
        const nFiles = new Uint32Array(buf, 20, 1)[0];
        o = 24;
        t.need = new Uint32Array(buf, o, nFiles); o += nFiles * 4;
        t.off = new Uint32Array(buf, o, nClips); o += nClips * 4;
        t.fileLen = new Uint32Array(buf, o, nClips); o += nClips * 4;
      } else {
        o = 20;
        t.v1 = new Uint32Array(buf, o, nClips + 1); o += (nClips + 1) * 4;
        t.need = [t.v1[nClips]];
      }
      t.names = new Int32Array(buf, o, nNames); o += nNames * 4;
      t.places = new Int32Array(buf, o, nPlaces);
      t.phrases = {};
      for (const k of Object.keys(j.phrases)) t.phrases[k] = j.phrases[k] | flag;
      return t;
    }

    /** Where clip c is: [voice file, offset, length], or null if this phone can't play it. */
    where(c) {
      if (c === undefined || c < 0) return null;
      const t = c & BB ? this.bbTab : this.tab; const i = c & ~BB;
      if (!t) return null;
      let k, at, n;
      if (t.v1) { k = 0; at = t.v1[i]; n = t.v1[i + 1] - at; } else { k = t.fileLen[i] >>> 28; at = t.off[i]; n = t.fileLen[i] & 0xFFFFFFF; }
      if (t.bad & (1 << k) || !this.files[k]) return null;
      return [this.files[k], at, n];
    }

    ok(c) { return this.where(c) !== null; }
    phrase(text) { const c = this.phrases[text]; return c === undefined || !this.ok(c) ? -1 : c; }
    name(id) {
      let c;
      if (id >= 0 && id & BB) {                        // a national highway's name (see NavData.attach)
        const T = this.bbNameClip; const i = id ^ BB;
        c = T && i < T.length && T[i] >= 0 ? T[i] | BB : -1;
      } else c = id >= 0 && id < this.nameClip.length ? this.nameClip[id] : -1;
      return this.ok(c) ? c : -1;
    }

    /** Clip list for a prompt from Announcer (dest = the trip's destination place). */
    clipsFor(p, dest, places) {
      const out = [];
      const push = (c) => { if (c !== -1 && c !== undefined) out.push(c); };
      const destClip = () => {
        if (!dest) return this.phrase('your destination');
        const n = (dest.n || '').toLowerCase();
        if (dest.savedId && (n === 'home' || n === 'work')) return this.phrase(n);
        const pi = places ? places.indexOf(dest) : -1;
        const pc = pi >= 0 ? this.placeClip[pi] : -1;
        return pc !== undefined && this.ok(pc) ? pc : this.phrase('your destination');
      };
      const turn = (say, prefix) => {
        // Sign text ("toward Louisville") is a recorded phrase; road names have their own table.
        const signC = say.sign && say.conn ? this.phrase(say.sign) : -1;
        // Numbered exit: "in 1 mile, take" + "exit 115" + "on the right toward" + "Louisville".
        const exitC = say.exit ? this.phrase(say.exit) : -1;
        if (exitC !== -1 && this.phrase(prefix + 'take') !== -1) {
          const nC = signC !== -1 ? signC : say.conn ? this.name(say.nameId) : -1;
          const has = nC !== -1 && nC !== undefined;
          push(this.phrase(prefix + 'take')); push(exitC);
          push(this.phrase(`on the ${say.side}${has ? ' toward' : ''}`));
          if (has) push(nC);
          return;
        }
        if (signC !== -1) { push(this.phrase(`${prefix}${say.verb} toward`)); push(signC); return; }
        const nameC = say.conn ? this.name(say.nameId) : -1;
        const hasName = nameC !== -1 && nameC !== undefined;
        push(this.phrase(prefix + say.verb + (hasName ? ` ${say.conn}` : '')));
        if (hasName) push(nameC);
      };
      if (p.kind === 'turn') {
        turn(p.say, p.words ? `in ${p.words}, ` : '');
        if (p.lane) push(this.phrase(p.lane));               // "use the right 2 lanes"
        if (p.then) push(this.phrase(`then ${p.then.verb}`));
      } else if (p.kind === 'continue') {
        push(this.phrase(`continue for ${p.words}`));
      } else if (p.kind === 'arrive-ahead') {
        if (p.side) push(this.phrase(`in ${p.words}, your destination is on the ${p.side}`));
        else { push(this.phrase(`in ${p.words}, you will arrive at`)); push(destClip()); }
      } else if (p.kind === 'arrived') {
        push(this.phrase('you have arrived'));
      } else if (p.kind === 'start') {
        push(this.phrase('starting route to')); push(destClip());
      } else if (p.kind === 'reroute') {
        push(this.phrase('rerouting'));
      }
      return out;
    }

    /** Speak clips now: anything still queued is dropped (newer prompts replace older ones). */
    speak(clips, urgent = false) {
      if (this.muted || !clips.length || !this.files) return;
      if (urgent && this.playing) { try { this.playing.pause(); } catch (_) {} this.playing = null; }
      this.queue = this.queue.length && !urgent ? this.queue.concat(clips) : clips.slice();
      if (!this.playing) this.next();
    }

    audioFor(c) {
      const a = new Audio();
      a.mozAudioChannelType = this.channel;
      a.preload = 'auto';
      const [file, at, n] = this.where(c);
      a.src = URL.createObjectURL(new Blob([file.slice(at, at + n)], { type: 'audio/aac' }));
      return a;
    }

    next() {
      let c = this.queue.shift();
      while (c !== undefined && !this.ok(c)) c = this.queue.shift();
      if (c === undefined) { this.playing = null; return; }
      const a = this.audioFor(c);
      this.playing = a;
      const done = () => {
        URL.revokeObjectURL(a.src);
        if (this.playing === a) this.next();
      };
      a.onended = done;
      a.onerror = done;
      a.play().catch(done);
    }
  }

  exports.Announcer = Announcer;
  exports.Voice = Voice;
  exports.distWords = distWords;
})(typeof module !== 'undefined' ? module.exports : window);
