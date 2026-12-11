'use strict';
// Business / place search (pois.bin from build/build_pois.py): "walmart", "gas", "mcdonalds",
// "pharmacy" — nearest first. Like the street index, the search keys are one big string searched
// with a regex (cheap on the phone's memory), not thousands of JS objects.

(function (exports) {
  const E6 = 1e6;

  /** Must match norm() in build/build_pois.py. */
  function normPoi(s) {
    return s.toLowerCase().replace(/&/g, ' and ').replace(/[.'’`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  }

  function metres(lat1, lon1, lat2, lon2) {
    const k = Math.cos((lat1 + lat2) / 2 * Math.PI / 180);
    return Math.hypot((lat2 - lat1) * 110540, (lon2 - lon1) * 111320 * k);
  }

  class PoiIndex {
    constructor(open) { this.open = open; this.ready = null; }

    load() {
      if (!this.ready) this.ready = this.doLoad();
      return this.ready;
    }

    async doLoad() {
      // In memory: the keys text and each POI's position/type/town; names come from the card.
      this.cats = JSON.parse(await (await this.open('pois.json')).text()).cats;
      const file = await this.open('pois.bin');
      const slice = async (T, from, to) => new T(await file.slice(from, to).arrayBuffer());
      const [version, n, nameBytes, keyBytes] = await slice(Uint32Array, 4, 20);
      let o = 24;
      this.lat = await slice(Int32Array, o, o + 4 * n); o += 4 * n;
      this.lon = await slice(Int32Array, o, o + 4 * n); o += 4 * n;
      if (version >= 2) {                        // u16 types (neighbouring states: >255 types)
        this.place = await slice(Uint16Array, o, o + 2 * n); o += 2 * n;
        this.cat = await slice(Uint16Array, o, o + 2 * n); o += 2 * n;
      } else {
        this.place = await slice(Uint16Array, o, o + 2 * n); o += 2 * n + (n % 2 ? 2 : 0);
        this.cat = await slice(Uint8Array, o, o + n); o += n + ((4 - (n % 4)) % 4);
      }
      this.oNameOff = o; o += 4 * (n + 1);
      this.oText = o; o += nameBytes;
      const kb = await slice(Uint8Array, o, o + keyBytes);
      const lineStart = new Uint32Array(n + 1);
      for (let i = 0, k = 0; i < kb.length; i++) if (kb[i] === 10) lineStart[++k] = i + 1;
      this.lineStart = lineStart;
      this.keys = new TextDecoder('latin1').decode(kb);
      this.decoder = new TextDecoder('utf-8');
      this.file = file; this.n = n;
      return this;
    }

    async name(i) {
      const [a, b] = new Uint32Array(await this.file.slice(this.oNameOff + 4 * i, this.oNameOff + 4 * i + 8).arrayBuffer());
      return this.decoder.decode(await this.file.slice(this.oText + a, this.oText + b).arrayBuffer());
    }

    lineOf(pos) {
      const L = this.lineStart; let lo = 0; let hi = this.n - 1;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (L[m] <= pos) lo = m; else hi = m - 1; }
      return lo;
    }

    /**
     * @returns {Array<{n, t, lat, lon, poi: true, d}>} nearest first; names that start with the query
     *   count as nearer than ones that only contain it or match by type.
     */
    async search(query, here, places, limit = 12) {
      await this.load();
      // "walmart boston": a trailing town name (1–3 words) means "near that town" (as for streets);
      // only used if the rest still finds something.
      const words = query.replace(/,/g, ' ').trim().split(/\s+/);
      for (let k = Math.min(3, words.length - 1); k >= 1 && places; k--) {
        const tail = words.slice(-k).join(' ').toLowerCase();
        const town = places.find((p) => p.n.toLowerCase() === tail);
        if (!town) continue;
        const found = await this.searchText(words.slice(0, -k).join(' '), [town.lat, town.lon], places, limit);
        if (found.length) return found;
      }
      return this.searchText(query, here, places, limit);
    }

    async searchText(query, here, places, limit) {
      const q = normPoi(query).split(' ').filter(Boolean);
      if (!q.length || q.join('').length < 2) return [];
      const re = new RegExp(`(^| )${q.map((t) => `${t}[a-z0-9]*`).join(' ')}`, 'gm');
      const hits = [];
      let m;
      while ((m = re.exec(this.keys)) && hits.length < 5000) {
        const pos = m.index + m[1].length;
        const i = this.lineOf(pos);
        const lat = this.lat[i] / E6; const lon = this.lon[i] / E6;
        const d = here ? metres(here[0], here[1], lat, lon) : 0;
        hits.push({ i, lat, lon, d, score: d + (pos === this.lineStart[i] ? 0 : 3000) });
        re.lastIndex = this.lineStart[i + 1];
      }
      hits.sort((a, b) => a.score - b.score);
      const out = [];
      for (const h of hits.slice(0, limit)) {
        const p = this.place[h.i];
        const tp = p !== 0xFFFF && places && places[p] ? places[p] : null;
        const town = tp ? (tp.s ? `${tp.n}, ${tp.s}` : tp.n) : '';        // "Seattle, WA"
        out.push({ n: await this.name(h.i), t: this.cats[this.cat[h.i]] + (town ? ` · ${town}` : ''), lat: h.lat, lon: h.lon, poi: true, d: h.d, st: tp ? tp.s : undefined });
      }
      return out;
    }
  }

  exports.PoiIndex = PoiIndex;
})(typeof module !== 'undefined' ? module.exports : window);
