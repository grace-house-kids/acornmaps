'use strict';
// The one ad: a full-screen KaiAds ad when AcornMaps opens, before the map. Never while driving.
// Needs the KaiAds SDK (js/kaiads.v5.min.js, put in vendor/ before building) and the publisher id from
// the KaiAds portal (acorn_config.js). Without either, or offline, or if no ad comes within a few
// seconds, the app simply starts.

(function (exports) {
  const WAIT_MS = 8000;        // give up waiting for an ad after this long

  function loadSdk() {
    return new Promise((resolve) => {
      if (window.getKaiAd) { resolve(true); return; }
      const s = document.createElement('script');
      s.src = 'js/kaiads.v5.min.js';
      s.onload = () => resolve(!!window.getKaiAd);
      s.onerror = () => resolve(false);
      document.head.appendChild(s);
    });
  }

  /** Show the launch ad; resolves when it's closed, failed or never came. */
  async function showLaunchAd(log = () => {}) {
    const cfg = window.ACORN_CONFIG || {};
    if (!cfg.kaiadsPublisher) { log('ads: no publisher id'); return 'none'; }
    if (!navigator.onLine) return 'offline';
    if (!(await loadSdk())) { log('ads: no SDK'); return 'none'; }
    return new Promise((resolve) => {
      let done = false;
      const finish = (why) => { if (!done) { done = true; clearTimeout(timer); resolve(why); } };
      const timer = setTimeout(() => finish('timeout'), WAIT_MS);
      try {
        window.getKaiAd({
          publisher: cfg.kaiadsPublisher,
          app: cfg.appName || 'AcornMaps',
          slot: 'launch',
          test: cfg.kaiadsTest ? 1 : 0,
          timeout: WAIT_MS - 1000,
          onerror: (err) => { log(`ads: ${err}`); finish('error'); },
          onready: (ad) => {
            clearTimeout(timer);
            ad.call('display');
            ad.on('close', () => finish('closed'));
            ad.on('display', () => log('ads: shown'));
          }
        });
      } catch (err) { log(`ads: ${err.message}`); finish('error'); }
    });
  }

  exports.AcornAds = { showLaunchAd };
})(typeof module !== 'undefined' ? module.exports : window);
