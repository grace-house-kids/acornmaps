# AcornMaps

Free, offline maps and spoken turn-by-turn directions for the Nokia 2780 Flip (KaiOS 3.1), by Acorn Apps.
Download your state's map once over Wi-Fi; after that, search places and addresses and drive with spoken
directions without internet or cell service. It is the store edition of Navigator, the author's own navigation app.

Use at your own risk: directions, speed limits and locations can be wrong. Road signs and the law come first.

## Licences

- **Code:** MIT (see [LICENSE](LICENSE)).
- **Map data** (downloaded by the app, not in this repository): © OpenStreetMap contributors, ODbL 1.0, built by
  [navigator-maps](https://github.com/grace-house-kids/navigator-maps), which also credits the U.S. Census and
  Kentucky Transportation Cabinet sources.
- **Voice** (`src/voice/phrases.*`): recorded with Piper text-to-speech using the "ljspeech" voice (MIT), trained on
  the LJ Speech dataset (public domain).
- **KaiAds SDK:** not included; KaiOS Technologies' own terms apply (see `vendor/README.md`).

## Building from this repository

    python3 -I build.py      # → dist/ and acornmaps.zip (node needed for checks)
    node test/voice_test.js

`engine/` is the routing, map drawing, search and download code shared with Navigator (copied in by `publish.sh` in
the author's workspace); `build.py` adds AcornMaps' own files from `src/`. Install the zip on a KaiOS 3 phone with
developer access (for example `appscmd install`), or through the KaiStore.

## What's different from Navigator

| | Navigator (your own phone) | AcornMaps (anyone's phone) |
|---|---|---|
| Maps | `nav/` on the SD card, copied from the Mac or self-updating | `AcornMaps/` on the SD card **or the phone's storage**; first run picks your state and downloads it over Wi-Fi |
| Long trips | US highways always in `nav/kentucky` | US highways are an optional download (Options › Maps), offered after setup |
| Voice | every street, town and exit (Apple Samantha, Mac only) | ~400 stock phrases recorded with **Piper** (ljspeech voice, public-domain data), inside the app: "In half a mile, turn left" |
| Ads | none | one KaiAds full-screen ad at launch: the first launch, then every 6th (KaiAds asks for 5 sessions between full-screen ads); never after a map-install restart, never while driving |
| Connection | Wi-Fi only | Wi-Fi preferred; small fetches (list of maps, sizes) on any connection; a big download over mobile data only after the user picks **Use data** (setup) or **Use mobile data (size)** (Options › Maps). Update checks stay Wi-Fi only. Test switch: `AcornNet.testNoWifi = true` |
| No SD card | — | maps go on the phone's storage; setup says so and recommends a microSD card (8 GB+); out of room → suggests a card |
| Battery saver | screen sleeps between turns | removed: plug the phone in while driving |
| Hamburger key | Home + recent places | removed (stock phones send that key to the Camera) |
| Drive log | `nav-logs/` on the card | none: AcornMaps records nothing |
| Terms | — | first run: Welcome → **Terms of use** (summary + full terms; hold Down to the end, then **I agree** on the right key with the "By pressing I agree…" line, then **Agree to version N?**; No thanks → Read again / Close app) → state. Text + version in src/js/acorn_terms.js (bump = everyone re-accepts); acceptance record kept on the phone; Options › Terms of use / Privacy; build.py writes store/TERMS.md + PRIVACY.md and lists unfilled [BLANKS]. No ad or ads SDK before acceptance, none within 30 min of a trip |
| Credits | About map data | Options › Credits: OSM/ODbL, Census TIGER, Piper voice, ads, privacy, the KaiOS route-guidance notice |
| Permissions | `core`, power, battery, flip, … | geolocation, device-storage:sdcard, audio-channel-notification, systemXHR only (all allowed for KaiStore apps) |

## Layout

- `build.py`: assembles `dist/` and `acornmaps.zip`. Navigator's engine (`../navigator/app/js`: data, route, ch,
  longroute, map, trip, origin, guidance, voice, updater, saved, addresses, pois) is **copied fresh on every build**,
  with a few exact-once patches (storage location, `AcornMaps/` paths, file filters). If Navigator changes one of the
  patched lines the build stops and says which.
- `src/`: AcornMaps' own files. `js/acorn.js` is a fork of Navigator's `app.js` (setup, Maps screen, Credits,
  launch ad, no saver/hamburger/drive log); `js/acorn_storage.js` (SD card or phone); `js/acorn_voice.js` (Piper
  phrases); `js/ads.js` + `js/acorn_config.js` (KaiAds publisher id, test mode); `voice/phrases.*`; `icons/`.
- `voice/make_phrases.py`: records the phrases with Piper (needs `voice/_work/venv`, Python 3.13 + piper-tts, and
  the ljspeech-high model; see the script's docstring).
- `vendor/`: put `kaiads.v5.min.js` here (see vendor/README.md). Without it the app has no ads.
- `test/voice_test.js`: every prompt the directions can produce has a recording.
- `store/STORE-PLAN.md`: KaiStore rules and the submission checklist.

## Publishing the code

The public repository is github.com/grace-house-kids/acornmaps (MIT). `./publish.sh` refreshes the copy in
`../acornmaps-public` (this folder + Navigator's engine files + build_voice.py, without the KaiAds SDK, build output,
Piper work files or store planning notes), builds and tests it there; then commit and push from that folder. Commits use
the GitHub noreply address (set in that repo's git config), not the Mac's name.

## Maps it downloads

From the same GitHub releases as Navigator (github.com/grace-house-kids/navigator-maps): `pack-<state>` per state
(Kentucky: the `latest` release without its `bb-*` and voice files), and the US highways = the `bb-*` files of
`latest` (minus `bb-voice.*`) into `AcornMaps/backbone/`. Street-name voice files (`voice.*`) are never downloaded.

## Build and install

    ./deploy.sh          # build, test, install on the phone (id acornmaps, http://acornmaps.localhost)

Debugging: `phone-mods/tools/rdp.py eval acornmaps 'js'`; `window.__nav` has the state; set
`window.__acornDebug = true` for console notes.
