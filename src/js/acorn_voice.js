'use strict';
// Spoken directions from a small set of stock phrases recorded with Piper (voice/make_phrases.py), shipped
// inside the app: "In half a mile, turn left", "Rerouting", "You have arrived". No street or town names
// (Navigator's per-road recordings are not part of AcornMaps). Navigator's Voice does the choosing; this
// only says where each clip is: phrases.bin in the app package, indexed by phrases.json.

(function (exports) {
  const Base = (typeof window !== 'undefined' ? window : exports).Voice;   // Navigator's player (engine/voice.js)

  class AcornVoice extends Base {
    constructor() { super(null, null); }

    async doLoad() {
      const j = await (await fetch('voice/phrases.json')).json();
      this.blob = await (await fetch('voice/phrases.bin')).blob();
      this.clipAt = j.clips;                    // [[offset, length], …]
      this.phrases = j.phrases;                 // text → clip number
      this.nameClip = []; this.placeClip = []; this.bbNameClip = null; this.bbTab = null;
      this.files = [this.blob];
      return this;
    }

    where(c) {
      const x = c >= 0 && this.clipAt ? this.clipAt[c] : null;
      return x ? [this.blob, x[0], x[1]] : null;
    }

    name() { return -1; }
  }

  exports.Voice = AcornVoice;
})(typeof module !== 'undefined' ? module.exports : window);
