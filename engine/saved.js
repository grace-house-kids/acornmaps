'use strict';
// Saved places (Home, Work, ...): kept in the app's localStorage, with a copy on the SD card at
// nav/saved-places.json so they survive reinstalling the app. If localStorage is empty at start
// (fresh install), the card copy is loaded.

(function (exports) {
  const KEY = 'navigator.saved';
  const RECENT_KEY = 'navigator.recent';
  const MAX_RECENT = 8;
  const CARD_FILE = 'nav/saved-places.json';

  class SavedPlaces {
    constructor() {
      this.list = [];        // [{id, n, lat, lon, at}]
      this.recent = [];      // last destinations, newest first: [{n, t, lat, lon, at}]
      this.writing = Promise.resolve();
    }

    storage() {
      try {
        return navigator.b2g && navigator.b2g.getDeviceStorage ? navigator.b2g.getDeviceStorage('sdcard') : null;
      } catch (_) { return null; }
    }

    request(req) {
      return new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('storage error'));
      });
    }

    async load() {
      try { this.list = JSON.parse(localStorage.getItem(KEY) || '[]'); } catch (_) { this.list = []; }
      try { this.recent = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch (_) { this.recent = []; }
      if (!this.list.length && !this.recent.length) {
        const s = this.storage();
        if (s) {
          try {
            const file = await this.request(s.get(CARD_FILE));
            const saved = JSON.parse(await file.text());
            if (Array.isArray(saved.places)) {
              this.list = saved.places;
              localStorage.setItem(KEY, JSON.stringify(this.list));
            }
            if (Array.isArray(saved.recent)) {
              this.recent = saved.recent;
              localStorage.setItem(RECENT_KEY, JSON.stringify(this.recent));
            }
          } catch (_) { /* no card copy yet */ }
        }
      }
      return this;
    }

    has(name) {
      const n = name.trim().toLowerCase();
      return this.list.some((p) => p.n.toLowerCase() === n);
    }

    get(id) { return this.list.find((p) => p.id === id) || null; }

    add(name, lat, lon) {
      const p = { id: Date.now().toString(36), n: name.trim(), lat: +lat.toFixed(7), lon: +lon.toFixed(7), at: new Date().toISOString() };
      // Same name replaces the old spot (saving "Home" again moves Home).
      this.list = this.list.filter((q) => q.n.toLowerCase() !== p.n.toLowerCase());
      this.list.push(p);
      this.sort();
      this.save();
      return p;
    }

    rename(id, name) {
      const p = this.get(id);
      if (!p) return;
      this.list = this.list.filter((q) => q === p || q.n.toLowerCase() !== name.trim().toLowerCase());
      p.n = name.trim();
      this.sort();
      this.save();
    }

    move(id, lat, lon) {
      const p = this.get(id);
      if (!p) return;
      p.lat = +lat.toFixed(7); p.lon = +lon.toFixed(7); p.at = new Date().toISOString();
      this.save();
    }

    remove(id) {
      this.list = this.list.filter((p) => p.id !== id);
      this.save();
    }

    home() { return this.list.find((p) => p.n.toLowerCase() === 'home') || null; }

    /** Remember a destination (not saved places: they have their own list). Newest first, no repeats. */
    addRecent(place) {
      if (!place || place.savedId || place.lat == null) return;
      const near = (a) => a.n === place.n && Math.abs(a.lat - place.lat) < 0.001 && Math.abs(a.lon - place.lon) < 0.001;
      this.recent = [{ n: place.n, s: place.s || place.st || undefined, t: place.t || '', lat: +place.lat.toFixed(6), lon: +place.lon.toFixed(6), at: new Date().toISOString() }]
        .concat(this.recent.filter((r) => !near(r))).slice(0, MAX_RECENT);
      this.save();
    }

    /** Home first, then alphabetical. */
    sort() {
      const rank = (p) => (p.n.toLowerCase() === 'home' ? 0 : p.n.toLowerCase() === 'work' ? 1 : 2);
      this.list.sort((a, b) => rank(a) - rank(b) || a.n.localeCompare(b.n));
    }

    search(query) {
      const q = query.trim().toLowerCase();
      if (!q) return this.list.slice();
      return this.list.filter((p) => p.n.toLowerCase().split(/\s+/).some((w) => w.startsWith(q)) || p.n.toLowerCase().startsWith(q));
    }

    save() {
      localStorage.setItem(KEY, JSON.stringify(this.list));
      localStorage.setItem(RECENT_KEY, JSON.stringify(this.recent));
      const s = this.storage();
      if (!s) return this.writing;
      const body = JSON.stringify({ version: 2, places: this.list, recent: this.recent }, null, 1);
      // Card copy: replace the file (addNamed fails if it exists). Best effort, one write at a time.
      this.writing = this.writing
        .then(() => this.request(s.delete(CARD_FILE)).catch(() => {}))
        .then(() => this.request(s.addNamed(new Blob([body], { type: 'application/json' }), CARD_FILE)))
        .catch(() => {});
      return this.writing;
    }
  }

  exports.SavedPlaces = SavedPlaces;
})(typeof module !== 'undefined' ? module.exports : window);
