'use strict';
// Every prompt Navigator's Announcer can produce must have a Piper phrase in AcornMaps, since there are no
// street names to fall back on: each prompt has to say at least its first phrase.
//   node test/voice_test.js
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.join(__dirname, '..');
global.window = {};
const engine = require(path.join(root, 'dist', 'js', 'engine', 'voice.js'));
window.Voice = engine.Voice;
const { Voice } = require(path.join(root, 'src', 'js', 'acorn_voice.js'));
const { distWords } = engine;
const j = JSON.parse(fs.readFileSync(path.join(root, 'src', 'voice', 'phrases.json'), 'utf8'));

const v = new Voice();
v.phrases = j.phrases; v.clipAt = j.clips; v.blob = { size: 1 }; v.files = [v.blob];
v.nameClip = []; v.placeClip = [];
const textOf = Object.fromEntries(Object.entries(j.phrases).map(([t, c]) => [c, t]));

const VERBS = ['turn left', 'turn right', 'bear left', 'bear right', 'turn sharp left', 'turn sharp right', 'make a U-turn',
  'keep left', 'keep right', 'continue', 'take the exit on the right', 'take the exit on the left', 'take the ramp', 'merge'];
const CONNS = ['', 'onto', 'to stay on', 'toward', 'to'];
const DISTS = [61, 91, 122, 152, 183, 244, 305, 402, 805, 1207, 1609, 2414, 3219, 4828, 6437, 8047, 9656, 11265, 12875, 14484, 16093];
const LANES = ['', 'use the left lane', 'use the right 2 lanes', 'use the 2 middle lanes'];

let n = 0;
function check(p, label) {
  const clips = v.clipsFor(p, { n: 'Somewhere' }, []);
  assert(clips.length > 0, `silent: ${label}`);
  n++;
  return clips.map((c) => textOf[c]).join(' + ');
}

for (const verb of VERBS) {
  for (const conn of CONNS) {
    const say = { verb, conn, nameId: 5, sign: conn === 'toward' ? 'Louisville' : '', exit: verb.startsWith('take the exit') ? 'exit 115' : '', side: 'right' };
    check({ kind: 'turn', say }, `now ${verb} ${conn}`);
    for (const d of DISTS) {
      const words = distWords(d);
      for (const lane of LANES) {
        const out = check({ kind: 'turn', words, say, lane, then: { verb: 'turn left' } }, `in ${words}, ${verb} ${conn} ${lane}`);
        assert(out.startsWith(`in ${words}, `), `${verb}: ${out}`);
      }
    }
  }
  check({ kind: 'turn', say: { verb: 'turn right', conn: '' }, then: { verb } }, `then ${verb}`);
  assert(j.phrases[`then ${verb}`] !== undefined, `then ${verb}`);
}
for (const m of [1, 2, 5, 10, 25, 100]) check({ kind: 'continue', words: m === 1 ? '1 mile' : `${m} miles` }, `continue ${m}`);
for (const d of DISTS.slice(0, 12)) {
  check({ kind: 'arrive-ahead', words: distWords(d), side: 'left' }, 'arrive side');
  assert.strictEqual(check({ kind: 'arrive-ahead', words: distWords(d) }, 'arrive'), `in ${distWords(d)}, you will arrive at + your destination`);
}
for (const k of ['arrived', 'start', 'reroute']) check({ kind: k }, k);
assert.strictEqual(check({ kind: 'start' }, 'start'), 'starting route to + your destination');
assert.strictEqual(check({ kind: 'turn', words: 'half a mile', say: { verb: 'turn left', conn: 'onto', nameId: 3 } }, 'x'), 'in half a mile, turn left');
console.log(`voice ok: ${n} prompts, ${Object.keys(j.phrases).length} phrases`);
