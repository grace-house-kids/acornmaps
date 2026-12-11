'use strict';
// Street and house-number search (streets.bin + housenums.bin from build/build_addresses.py).
// "cherry blossom" finds the street; "1200 cherry blossom way" finds the house: the mapped address if
// there is one, else a point between the nearest mapped numbers either side, else the street.

(function (exports) {
  const E6 = 1e6;
  // Must match ABBREV in build/build_addresses.py.
  const ABBREV = {
    rd: 'road', st: 'street', ave: 'avenue', av: 'avenue', dr: 'drive', ln: 'lane',
    ct: 'court', cir: 'circle', blvd: 'boulevard', pkwy: 'parkway', pky: 'parkway',
    pk: 'pike', pke: 'pike', hwy: 'highway', trl: 'trail', pl: 'place', ter: 'terrace',
    sq: 'square', cv: 'cove', xing: 'crossing', mtn: 'mountain', hts: 'heights',
    n: 'north', s: 'south', e: 'east', w: 'west',
    ne: 'northeast', nw: 'northwest', se: 'southeast', sw: 'southwest',
    mt: 'mount', ft: 'fort', br: 'branch', crk: 'creek', cr: 'creek', spg: 'spring',
    spgs: 'springs', hl: 'hill', hls: 'hills', vly: 'valley', rdg: 'ridge', ext: 'extension'
  };

  function tokens(s) {
    return s.toLowerCase().replace(/&/g, ' and ').replace(/[.'’,]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
      .split(' ').filter(Boolean);
  }
  function normalise(s) {
    return tokens(s).map((t) => ABBREV[t] || t).join(' ')
      // Route numbers, as in the build: "State Hwy 32" / "Kentucky 32" → "ky 32"; "US Hwy 62" → "us 62".
      .replace(/\b(?:state|ky|kentucky)(?: highway| route| road)? (\d+[a-z]?)\b/g, 'ky $1')
      .replace(/\b(?:us|united states)(?: highway| route)? (\d+[a-z]?)\b/g, 'us $1')
      .replace(/\b(?:interstate|i)(?: highway)? (\d+)\b/g, 'i $1');
  }

  function metres(lat1, lon1, lat2, lon2) {
    const k = Math.cos((lat1 + lat2) / 2 * Math.PI / 180);
    return Math.hypot((lat2 - lat1) * 110540, (lon2 - lon1) * 111320 * k);
  }

  class AddressIndex {
    /** @param {function(string): Promise<Blob>} open  file opener for the region folder */
    constructor(open) { this.open = open; this.ready = null; }

    load() {
      if (!this.ready) this.ready = this.doLoad();
      return this.ready;
    }

    async doLoad() {
      // Only what the search scans stays in memory (the keys text, where each street is, its town);
      // display names and house-number positions are read from the card for the few results shown.
      const file = await this.open('streets.bin');
      const slice = async (T, from, to) => new T(await file.slice(from, to).arrayBuffer());
      const [version, nNames, nStreets, nAddr, textBytes] = await slice(Uint32Array, 4, 24);
      if (version !== 2) throw new Error('street index is an old version; rebuild the map data');
      const oNameOff = 24; const oNameFirst = oNameOff + 4 * (nNames + 1);
      const oLat = oNameFirst + 4 * (nNames + 1); const oLon = oLat + 4 * nStreets; const oPlace = oLon + 4 * nStreets;
      const oAddrOff = oPlace + 2 * nStreets + (nStreets % 2 ? 2 : 0);
      const oText = oAddrOff + 4 * (nStreets + 1); const oKeys = oText + textBytes;
      this.nameFirst = await slice(Uint32Array, oNameFirst, oLat);
      this.lat = await slice(Int32Array, oLat, oLon);
      this.lon = await slice(Int32Array, oLon, oPlace);
      this.place = await slice(Uint16Array, oPlace, oPlace + 2 * nStreets);
      // Search keys: one line per name, kept as a single string + line starts.
      const keyBytes = await slice(Uint8Array, oKeys, file.size);
      const lineStart = new Uint32Array(nNames + 1);
      for (let i = 0, n = 0; i < keyBytes.length; i++) if (keyBytes[i] === 10) lineStart[++n] = i + 1;
      this.lineStart = lineStart;
      this.keys = new TextDecoder('latin1').decode(keyBytes);
      this.decoder = new TextDecoder('utf-8');
      this.file = file; this.oNameOff = oNameOff; this.oAddrOff = oAddrOff; this.oText = oText;
      this.nNames = nNames; this.nStreets = nStreets; this.nAddr = nAddr;
      this.numFile = await this.open('housenums.bin');
      return this;
    }

    /** Display name of name i (read from the card). */
    async name(i) {
      const [a, b] = new Uint32Array(await this.file.slice(this.oNameOff + 4 * i, this.oNameOff + 4 * i + 8).arrayBuffer());
      return this.decoder.decode(await this.file.slice(this.oText + a, this.oText + b).arrayBuffer());
    }

    /** Line (name index) containing character position pos of the keys string. */
    lineOf(pos) {
      const L = this.lineStart; let lo = 0; let hi = this.nNames - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (L[mid] <= pos) lo = mid; else hi = mid - 1; }
      return lo;
    }

    /** House numbers of street s: {num: Uint32Array-like, lat, lon} read from the card. */
    async numbers(s) {
      const [a, b] = new Uint32Array(await this.file.slice(this.oAddrOff + 4 * s, this.oAddrOff + 4 * s + 8).arrayBuffer());
      if (b <= a) return null;
      const arr = new Int32Array(await this.numFile.slice(16 + a * 12, 16 + b * 12).arrayBuffer());
      return arr;           // [num, lat, lon, num, lat, lon, ...] sorted by number
    }

    /**
     * @param {string} query  "cherry blossom", "1200 cherry blossom way"
     * @param {[lat, lon] | null} here  for sorting by distance
     * @param {Array} places  places.json (for "near <town>")
     * @returns {Promise<Array<{n, t, lat, lon, street}>>}
     */
    async search(query, here, places, limit = 25) {
      await this.load();
      // "100 main st georgetown": a trailing town name (1–3 words) means "near that town". Only used
      // if the rest still finds something, so a street ending in a town-like word still works.
      const words = query.replace(/,/g, ' ').trim().split(/\s+/);
      for (let k = Math.min(3, words.length - 2); k >= 1 && places; k--) {
        const tail = words.slice(-k).join(' ').toLowerCase();
        const town = places.find((p) => p.n.toLowerCase() === tail);
        if (!town) continue;
        const rest = words.slice(0, -k).join(' ');
        if (/^\d+$/.test(rest)) continue;
        const found = await this.searchText(rest, [town.lat, town.lon], places, limit);
        if (found.length) return found;
      }
      return this.searchText(query, here, places, limit);
    }

    async searchText(query, here, places, limit) {
      const m = /^\s*(\d+)\s+(.*)$/.exec(query);
      const num = m ? parseInt(m[1], 10) : null;
      const text = m ? m[2] : query;
      const q = normalise(text).split(' ').filter(Boolean);
      if (!q.length || q.join('').length < 2) return [];
      // The last word may be half-typed: "main s" should still find "main street", not only "main south".
      const lastRaw = tokens(text).pop() || '';
      const alt = q.map((t, k) => (k === q.length - 1 && lastRaw && lastRaw !== t ? `(?:${t}|${lastRaw})` : t));
      // Query words = consecutive word prefixes within one line (name) of the keys string.
      const re = new RegExp(`(^| )${alt.map((t) => `${t}[a-z0-9]*`).join(' ')}`, 'gm');
      const cands = [];
      let mm;
      while ((mm = re.exec(this.keys)) && cands.length <= 4000) {
        const pos = mm.index + mm[1].length;
        const i = this.lineOf(pos);
        const at = pos === this.lineStart[i] ? 0 : 1;
        for (let s = this.nameFirst[i]; s < this.nameFirst[i + 1]; s++) {
          const lat = this.lat[s] / E6; const lon = this.lon[s] / E6;
          cands.push({ i, s, at, lat, lon, d: here ? metres(here[0], here[1], lat, lon) : 0 });
        }
        re.lastIndex = this.lineStart[i + 1];       // one match per name
      }
      // Nearest first; a name that only contains the query ("South Main Street" for "main st")
      // counts as 8 km further away than one that starts with it.
      const score = (c) => c.d + (c.at ? 8000 : 0);
      cands.sort((a, b) => score(a) - score(b));
      const top = cands.slice(0, num != null ? 60 : limit);
      const nearPlace = (s) => {
        const p = this.place[s];
        return p !== 0xFFFF && places && places[p] ? places[p] : null;
      };
      const out = [];
      for (const c of top) {
        const street = await this.name(c.i);
        const tp = nearPlace(c.s);
        const town = tp ? (tp.s ? `${tp.n}, ${tp.s}` : tp.n) : '';     // "Georgetown, KY"
        const st = tp ? tp.s : undefined;
        if (num != null) {
          const arr = await this.numbers(c.s);
          const hit = arr && findNumber(arr, num);
          if (hit) {
            out.push({ n: `${num} ${street}`, t: (hit.exact ? 'Address' : 'Approximate address') + (town ? ` · ${town}` : ''),
              lat: hit.lat, lon: hit.lon, street, exact: hit.exact, d: here ? metres(here[0], here[1], hit.lat, hit.lon) : 0, st });
            continue;
          }
          out.push({ n: street, t: `Street · no ${num} mapped` + (town ? ` · ${town}` : ''), lat: c.lat, lon: c.lon, street, d: c.d, miss: true, st });
        } else {
          out.push({ n: street, t: 'Street' + (town ? ` · ${town}` : ''), lat: c.lat, lon: c.lon, street, d: c.d, st });
        }
      }
      if (num != null) {
        // Found addresses (exact or approximate) by distance, then streets without that number.
        const rank = (r) => (r.miss ? 1 : 0);
        out.sort((a, b) => rank(a) - rank(b) || a.d - b.d);
      }
      return out.slice(0, limit);
    }
  }

  const ESTIMATED = 0x40000000;     // number from a Census address range, not a mapped address

  /**
   * In a street's sorted [num, lat, lon, ...]: the mapped address, else a point between the nearest
   * same-side (odd/even) numbers either side, else the nearest same-side number if within 200.
   * Numbers flagged ESTIMATED (Census ranges) are never reported as exact.
   */
  function findNumber(arr, num) {
    const n = arr.length / 3;
    let below = -1; let above = -1; let estimatedHit = -1;
    for (let k = 0; k < n; k++) {
      const raw = arr[3 * k]; const v = raw & ~ESTIMATED;
      if (v === num) {
        if (!(raw & ESTIMATED)) return { exact: true, lat: arr[3 * k + 1] / E6, lon: arr[3 * k + 2] / E6 };
        if (estimatedHit < 0) estimatedHit = k;
        continue;
      }
      if ((v - num) % 2 !== 0) continue;               // other side of the road
      if (v < num) below = k;
      else if (above < 0) above = k;
    }
    if (estimatedHit >= 0) return { exact: false, lat: arr[3 * estimatedHit + 1] / E6, lon: arr[3 * estimatedHit + 2] / E6 };
    if (below >= 0 && above >= 0) {
      const a = arr[3 * below] & ~ESTIMATED; const b = arr[3 * above] & ~ESTIMATED;
      if (b - a > 2000) return null;
      const f = (num - a) / (b - a);
      return {
        exact: false,
        lat: (arr[3 * below + 1] + (arr[3 * above + 1] - arr[3 * below + 1]) * f) / E6,
        lon: (arr[3 * below + 2] + (arr[3 * above + 2] - arr[3 * below + 2]) * f) / E6
      };
    }
    const k = below >= 0 ? below : above;
    if (k >= 0 && Math.abs((arr[3 * k] & ~ESTIMATED) - num) <= 200) return { exact: false, lat: arr[3 * k + 1] / E6, lon: arr[3 * k + 2] / E6 };
    return null;
  }

  exports.AddressIndex = AddressIndex;
  exports.normaliseStreet = normalise;
})(typeof module !== 'undefined' ? module.exports : window);
