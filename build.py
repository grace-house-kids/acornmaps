#!/usr/bin/env python3
"""Build AcornMaps (the store edition of Navigator) into dist/ and acornmaps.zip.

    python3 -I build.py            → dist/ + acornmaps.zip

AcornMaps = Navigator's engine (routing, map drawing, search, map downloads: ../navigator/app/js,
copied fresh on every build so Navigator's fixes carry over) + its own shell (src/: main screen,
first-run setup, launch ad, credits, Piper voice). Engine files are copied unchanged except for the
small, exact-once patches below (the build stops if one no longer matches, so a Navigator change
that breaks them is noticed instead of shipped).

Not taken from Navigator: app.js (forked as src/js/acorn.js), voice.js's street-name player (only
its Announcer is used; src/js/acorn_voice.js plays the Piper phrases), battery saver (power.js,
saver.js), drive log (drivelog.js: AcornMaps records nothing).
"""
import json
import os
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
# Navigator's engine: engine/ in the public repository (a copy, see publish.sh), else the Navigator folder next door.
NAV = os.path.join(HERE, 'engine') if os.path.isdir(os.path.join(HERE, 'engine')) else os.path.join(HERE, '..', 'navigator', 'app', 'js')
SRC = os.path.join(HERE, 'src')
DIST = os.path.join(HERE, 'dist')

ENGINE = ['data.js', 'route.js', 'ch.js', 'longroute.js', 'map.js', 'trip.js', 'origin.js', 'guidance.js',
          'voice.js', 'updater.js', 'saved.js', 'addresses.js', 'pois.js']

STORAGE = "navigator.b2g.getDeviceStorage('sdcard')"
PATCHES = {
    'updater.js': [
        # maps live in AcornMaps/<region>/ on the storage the user picked (SD card or phone)
        ("function storage() { return " + STORAGE + "; }", "function storage() { return AcornStore.storage(); }"),
        ("this.live = `nav/${region}/`; this.next = `nav/${region}-next/`;",
         "this.live = `${AcornStore.ROOT}${region}/`; this.next = `${AcornStore.ROOT}${region}-next/`;"),
        # an Updater may take only some of a release's files (no street-name voice; the US highways
        # without Kentucky, or Kentucky without the highways, from the shared 'latest' release)
        ("const remote = JSON.parse((await xhr(this.base + 'manifest.json?t=' + Date.now(), { type: 'text', timeout: 30000 })).response);",
         "const remote = JSON.parse((await xhr(this.base + 'manifest.json?t=' + Date.now(), { type: 'text', timeout: 30000 })).response);\n"
         "      if (this.only) { remote.files = remote.files.filter((f) => this.only(f.name)); remote.total_bytes = remote.files.reduce((s, f) => s + f.size, 0); }"),
        # mobile data: allowed for a big download the user said yes to (AcornNet.allowData) and for small
        # fetches (lists, manifests: AcornNet.small); AcornNet.testNoWifi pretends there is no Wi-Fi (testing)
        ("  function onWifi() {\n",
         "  function onWifi() {\n"
         "    const n = window.AcornNet;\n"
         "    if (n && (n.allowData || n.small > 0)) return navigator.onLine !== false;\n"
         "    if (n && n.testNoWifi) return false;\n"),
    ],
    'saved.js': [
        ("return navigator.b2g && navigator.b2g.getDeviceStorage ? " + STORAGE + " : null;",
         "return AcornStore.storage();"),
        ("const CARD_FILE = 'nav/saved-places.json';", "const CARD_FILE = AcornStore.ROOT + 'saved-places.json';"),
        ("const KEY = 'navigator.saved';", "const KEY = 'acornmaps.saved';"),
        # recent destinations (name, place, time) stay on the phone, not in the readable file on the card (privacy)
        ("const body = JSON.stringify({ version: 2, places: this.list, recent: this.recent }, null, 1);",
         "const body = JSON.stringify({ version: 2, places: this.list, recent: [] }, null, 1);"),
        ("const RECENT_KEY = 'navigator.recent';", "const RECENT_KEY = 'acornmaps.recent';"),
    ],
}


def patch(name, text):
    for old, new in PATCHES.get(name, []):
        n = text.count(old)
        if n != 1:
            raise SystemExit(f'{name}: expected 1 match, found {n}:\n  {old[:100]}')
        text = text.replace(old, new)
    if STORAGE in text:
        raise SystemExit(f'{name}: still opens the default storage directly; add a patch')
    return text


def main():
    if os.path.exists(DIST):
        shutil.rmtree(DIST)
    shutil.copytree(SRC, DIST, ignore=shutil.ignore_patterns('.DS_Store'))
    os.makedirs(os.path.join(DIST, 'js', 'engine'), exist_ok=True)
    for name in ENGINE:
        text = open(os.path.join(NAV, name), encoding='utf-8').read()
        with open(os.path.join(DIST, 'js', 'engine', name), 'w', encoding='utf-8') as f:
            f.write(patch(name, text))
    # KaiAds SDK: only if it has been put in vendor/ (from the KaiAds publisher portal; not redistributed here)
    sdk = os.path.join(HERE, 'vendor', 'kaiads.v5.min.js')
    if os.path.exists(sdk):
        shutil.copy(sdk, os.path.join(DIST, 'js', 'kaiads.v5.min.js'))
    else:
        print('note: vendor/kaiads.v5.min.js missing: built without ads (the app skips the launch ad)')
    for root, _, files in os.walk(os.path.join(DIST, 'js')):
        for fn in files:
            if fn.endswith('.js') and fn != 'kaiads.v5.min.js':
                subprocess.run(['node', '--check', os.path.join(root, fn)], check=True)
    for need in ('voice/phrases.json', 'voice/phrases.bin', 'icons/acornmaps_56.png', 'icons/acornmaps_112.png'):
        if not os.path.exists(os.path.join(DIST, need)):
            raise SystemExit(f'missing {need} (run voice/make_phrases.py / tools/make_icon.py)')
    # terms of use + privacy for the website, from the same text the app shows (src/js/acorn_terms.js)
    for which, name in (('terms', 'TERMS.md'), ('privacy', 'PRIVACY.md')):
        md = subprocess.run(['node', '-e', "process.stdout.write(require(process.argv[1]).AcornTerms.markdown(process.argv[2]))",
                             os.path.join(SRC, 'js', 'acorn_terms.js'), which], check=True, capture_output=True, text=True).stdout
        open(os.path.join(HERE, 'store', name), 'w').write(md)
    blanks = json.loads(subprocess.run(['node', '-e', "process.stdout.write(JSON.stringify(require(process.argv[1]).AcornTerms.placeholders()))",
                                         os.path.join(SRC, 'js', 'acorn_terms.js')], check=True, capture_output=True, text=True).stdout)
    if blanks:
        print(f'NOT READY FOR RELEASE: the terms still have {len(blanks)} blanks: ' + ', '.join(b[:40] for b in blanks))
    version = json.load(open(os.path.join(DIST, 'manifest.webmanifest')))['b2g_features']['version']
    out = os.path.join(HERE, 'acornmaps.zip')
    if os.path.exists(out):
        os.remove(out)
    subprocess.run(['zip', '-qrX', out, '.', '-x', '.*'], cwd=DIST, check=True)
    print(f'AcornMaps {version}: {out} ({os.path.getsize(out):,} bytes)')


if __name__ == '__main__':
    sys.exit(main())
