'use strict';
// Map updates over Wi-Fi from the monthly GitHub build (github.com/grace-house-kids/navigator-maps).
//
// One Updater per map pack (nav/<region>/): Kentucky (release 'latest', with the national backbone)
// or a state (release pack-<state>).
//   check()     newest release's manifest.json vs nav/<region>/manifest.json on the card
//   download()  changed files only, in 4 MB Range pieces, into nav/kentucky-next/ (sizes checked);
//               writes nav/kentucky-next/READY when complete
//   install()   copies the downloaded files over nav/kentucky/ and removes the folder; if the app dies
//               part-way, the READY marker makes the next start finish the job
// Never runs on cellular: every network step checks the connection first.

(function (exports) {
  const REPO = 'grace-house-kids/navigator-maps';
  const RELEASES = `https://github.com/${REPO}/releases/`;
  /** The list of map packs (states) the phone can download (release 'packs'). */
  const PACKS_URL = `${RELEASES}download/packs/packs.json`;
  const CHUNK = 4 << 20;

  function storage() { return navigator.b2g.getDeviceStorage('sdcard'); }
  function req(r) {
    return new Promise((resolve, reject) => {
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error || new Error('storage error'));
    });
  }
  async function readText(path) { return (await req(storage().get(path))).text(); }
  async function exists(path) { try { await req(storage().get(path)); return true; } catch (_) { return false; } }
  async function remove(path) { try { await req(storage().delete(path)); } catch (_) {} }
  async function write(path, blob) { await remove(path); await req(storage().addNamed(blob, path)); }
  /** Copy a file in 4 MB pieces (copying a 56 MB file in one go got Navigator killed for memory). */
  async function copy(from, to) {
    const src = await req(storage().get(from));
    await remove(to);
    for (let at = 0; at < src.size || at === 0; at += CHUNK) {
      const piece = src.slice(at, Math.min(src.size, at + CHUNK));
      await req(at === 0 ? storage().addNamed(piece, to) : storage().appendNamed(piece, to));
      if (src.size === 0) break;
    }
    // The card can report the size before the last piece is written: look again before giving up.
    let got = 0;
    for (let i = 0; i < 6; i++) {
      got = (await req(storage().get(to))).size;
      if (got === src.size) return;
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error(`copy of ${from}: ${got} of ${src.size} bytes`);
  }

  /** Is the phone on Wi-Fi? (No downloads on cellular.) */
  function onWifi() {
    const c = navigator.connection;
    if (c && c.type) return c.type === 'wifi' || c.type === 'ethernet';
    const w = navigator.b2g && navigator.b2g.wifiManager;
    return !!(w && w.connection && w.connection.status === 'connected');
  }

  function xhr(url, { range, type = 'blob', timeout = 60000 } = {}) {
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest({ mozSystem: true });
      x.open('GET', url, true);
      x.responseType = type;
      x.timeout = timeout;
      if (range) x.setRequestHeader('Range', `bytes=${range[0]}-${range[1]}`);
      x.onload = () => (x.status >= 200 && x.status < 300 ? resolve(x) : reject(new Error(`HTTP ${x.status} for ${url.split('/').pop()}`)));
      x.onerror = () => reject(new Error('network error'));
      x.ontimeout = () => reject(new Error('timed out'));
      x.send();
    });
  }

  class Updater {
    /**
     * @param {string} [region]  the pack's folder: nav/<region>/ ('kentucky' = Kentucky + neighbours,
     *   with the national backbone; others are state packs)
     * @param {string} [tag]     its release: 'latest' for Kentucky, pack-<state> for a state
     */
    constructor(region = 'kentucky', tag = 'latest') {
      this.region = region;
      this.base = tag === 'latest' ? `${RELEASES}latest/download/` : `${RELEASES}download/${tag}/`;
      this.live = `nav/${region}/`; this.next = `nav/${region}-next/`;
      this.busy = false; this.progress = null; this.onProgress = null;
    }

    async localManifest() {
      try { return JSON.parse(await readText(this.live + 'manifest.json')); } catch (_) { return null; }
    }

    /** @returns {Promise<{remote, local, newer: boolean, files: Array, bytes: number}>} */
    async check() {
      if (!onWifi()) throw new Error('Not on Wi-Fi');
      const remote = JSON.parse((await xhr(this.base + 'manifest.json?t=' + Date.now(), { type: 'text', timeout: 30000 })).response);
      const local = await this.localManifest();
      const have = new Map(((local && local.files) || []).map((f) => [f.name, f]));
      const files = remote.files.filter((f) => { const h = have.get(f.name); return !h || h.sha256 !== f.sha256 || h.size !== f.size; });
      // Compare build times (two builds can share a date), falling back to the version date.
      const stamp = (m) => m.built || m.version || '';
      const newer = !local || (stamp(remote) > stamp(local) && files.length > 0);
      return { remote, local, newer, files, bytes: files.reduce((s, f) => s + f.size, 0) };
    }

    report(text, done, total) {
      this.progress = { text, done, total };
      if (this.onProgress) this.onProgress(this.progress);
    }

    /** Download the changed files of a check() result into nav/kentucky-next/. */
    async download(plan) {
      if (this.busy) throw new Error('Already updating');
      this.busy = true;
      try {
        // A pack that isn't installed yet downloads straight into place (no copy afterwards); it counts
        // as installed once its manifest.json is written, last.
        const fresh = !plan.local;
        const dir = fresh ? this.live : this.next;
        if (!fresh) await remove(this.next + 'READY');
        let done = 0;
        for (const f of plan.files) {
          const path = dir + f.name;
          // Resume a file that's already partly there.
          let have = 0;
          try { have = (await req(storage().get(path))).size; } catch (_) {}
          if (have > f.size) { await remove(path); have = 0; }
          done += have;
          while (have < f.size) {
            if (!onWifi()) throw new Error('Wi-Fi lost; will continue next time');
            const end = Math.min(f.size, have + CHUNK) - 1;
            const r = await xhr(this.base + f.name, { range: [have, end], timeout: 120000 });
            const blob = r.response;
            if (r.status === 200 && have > 0) throw new Error('server ignored the byte range');
            if (blob.size !== end - have + 1 && !(r.status === 200 && blob.size === f.size)) throw new Error(`short read on ${f.name}`);
            await req(have === 0 ? storage().addNamed(blob, path) : storage().appendNamed(blob, path));
            have += blob.size; done += blob.size;
            this.report(`Downloading ${f.name}`, done, plan.bytes);
          }
          // The SD card can report the size before the last piece is written (as in copy()): look again for
          // up to 3 s before calling the file short and starting it over (seen on the 2780, 2026-12-10).
          let size = 0;
          for (let i = 0; i < 6; i++) { size = (await req(storage().get(path))).size; if (size === f.size) break; await new Promise((r) => setTimeout(r, 500)); }
          if (size !== f.size) { await remove(path); throw new Error(`${f.name}: got ${size} bytes, expected ${f.size}`); }
        }
        await write(dir + 'manifest.json', new Blob([JSON.stringify(plan.remote)], { type: 'application/json' }));
        if (!fresh) await write(this.next + 'READY', new Blob([plan.remote.version]));
        plan.installed = fresh;
        this.report('Downloaded', plan.bytes, plan.bytes);
      } finally {
        this.busy = false;
      }
    }

    /** Is a downloaded update waiting to be installed? */
    async pending() { return exists(this.next + 'READY'); }

    /** Copy the downloaded files over the live map. Safe to repeat. */
    async install() {
      const next = JSON.parse(await readText(this.next + 'manifest.json'));
      let prev = null;
      try { prev = JSON.parse(await readText(this.live + 'manifest.json')); } catch (_) {}
      const names = [];
      for (const f of next.files) if (await exists(this.next + f.name)) names.push(f.name);
      let i = 0;
      for (const name of names) {
        this.report(`Installing ${name}`, ++i, names.length);
        try { await copy(this.next + name, this.live + name); } catch (_) { await copy(this.next + name, this.live + name); }   // one retry
      }
      await write(this.live + 'manifest.json', new Blob([JSON.stringify(next)], { type: 'application/json' }));
      // Files the new map no longer uses, so a pack never grows from update to update (the old
      // manifest's list, plus the names used before the graph was paged).
      const keep = new Set(next.files.map((f) => f.name));
      const gone = new Set(['graph.bin', 'segments.bin', 'speeds.bin', ...(prev && prev.files ? prev.files.map((f) => f.name) : [])]);
      for (const old of gone) if (!keep.has(old)) await remove(this.live + old);
      for (const name of names) await remove(this.next + name);
      await remove(this.next + 'manifest.json');
      await remove(this.next + 'READY');
      return next.version;
    }

    /** Remove an installed pack: its manifest first (so a half-removed pack never counts as installed), then its files. */
    async uninstall() {
      const local = await this.localManifest();
      if (!local) return;
      await remove(this.live + 'manifest.json');
      for (const f of local.files) await remove(this.live + f.name);
    }

    /** The packs the phone can download: packs.json from the 'packs' release (Wi-Fi only). */
    static async packList() {
      if (!onWifi()) throw new Error('Not on Wi-Fi');
      return JSON.parse((await xhr(PACKS_URL + '?t=' + Date.now(), { type: 'text', timeout: 30000 })).response).packs;
    }
  }

  exports.Updater = Updater;
  exports.onWifi = onWifi;
})(typeof module !== 'undefined' ? module.exports : window);
