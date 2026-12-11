#!/bin/sh
# Build AcornMaps and install it on the phone (beside Navigator; they share nothing on the phone).
set -e
cd "$(dirname "$0")"
python3 -I build.py
node test/voice_test.js
adb push acornmaps.zip /data/local/tmp/acornmaps.zip >/dev/null
adb shell appscmd install /data/local/tmp/acornmaps.zip
adb shell rm -f /data/local/tmp/acornmaps.zip
echo "installed. open AcornMaps from the app menu."
