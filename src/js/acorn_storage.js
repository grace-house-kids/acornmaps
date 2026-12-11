'use strict';
// Where AcornMaps keeps its maps: AcornMaps/ on the SD card or in the phone's own storage. Not everyone
// has an SD card; on a phone without one, the phone's storage is the only choice. The choice is made
// once, before the first download (moving gigabytes later isn't offered), and remembered.

(function (exports) {
  const KEY = 'acornmaps.volume';
  const ROOT = 'AcornMaps/';

  function all() {
    const b = navigator.b2g;
    if (!b) return [];
    try {
      if (b.getDeviceStorages) return Array.from(b.getDeviceStorages('sdcard') || []);
    } catch (_) {}
    try { const s = b.getDeviceStorage('sdcard'); return s ? [s] : []; } catch (_) { return []; }
  }

  /** Is this the SD card? Gecko on the 2780 calls the phone's storage "sdcard" and the card "sdcard1", and
   *  reports neither as removable; other phones may set isRemovable. */
  function isCard(s) { return !!s.isRemovable || /\d$|ext/i.test(s.storageName || ''); }

  function req(r) {
    return new Promise((resolve, reject) => {
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error || new Error('storage error'));
    });
  }

  const AcornStore = {
    ROOT,

    /** The storage the maps live on (the chosen one, else the phone's default). */
    storage() {
      const list = all();
      const want = localStorage.getItem(KEY);
      return list.find((s) => s.storageName === want) || list.find((s) => s.default) || list[0] || null;
    },

    chosen() { return !!localStorage.getItem(KEY); },
    choose(name) { localStorage.setItem(KEY, name); },

    /** [{name, label, removable, free (bytes), ok}] for every place maps could go. */
    async volumes() {
      const out = [];
      for (const s of all()) {
        let free = 0; let ok = true; let denied = false;
        try { free = await req(s.freeSpace()); } catch (err) { ok = false; denied = /Security|denied|permission/i.test(`${err && (err.name || err.message || err)}`); }
        const removable = isCard(s);
        out.push({ name: s.storageName, label: removable ? 'SD card' : 'Phone', removable, free, ok, denied });
      }
      // SD card first: more room, and it keeps the phone's own storage free.
      out.sort((a, b) => (b.removable - a.removable) || (b.free - a.free));
      return out;
    },

    /** Free bytes where the maps are (0 if unknown). */
    async free() {
      const s = this.storage();
      if (!s) return 0;
      try { return await req(s.freeSpace()); } catch (_) { return 0; }
    },

    /** Create and delete a tiny file, so KaiOS asks its "create" and "write" questions now (with the setup
     *  screen explaining them), not in the middle of the first download. Throws if refused. */
    async probe() {
      const s = this.storage();
      const name = ROOT + '.acornmaps-check';
      await req(s.addNamed(new Blob(['ok'], { type: 'text/plain' }), name)).catch((err) => {
        if (!/exist/i.test(`${err && (err.name || err.message)}`)) throw err;
      });
      await req(s.delete(name));
    },

    label() {
      const s = this.storage();
      return s && isCard(s) ? 'SD card' : 'Phone';
    },

    /** A file under AcornMaps/ (rel = 'texas/meta.json'). */
    open(rel) {
      return new Promise((resolve, reject) => {
        const s = this.storage();
        if (!s) { reject(new Error('no storage')); return; }
        const r = s.get(ROOT + rel);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(new Error(`${rel}: ${r.error && r.error.name}`));
      });
    }
  };

  /** Which connection downloads may use (see the onWifi patch in build.py). */
  exports.AcornNet = { allowData: false, small: 0, testNoWifi: false };
  exports.AcornStore = AcornStore;
})(typeof module !== 'undefined' ? module.exports : window);
