#!/bin/sh
# Refresh the public repository copy (../acornmaps-public, github.com/grace-house-kids/acornmaps) from this folder
# plus the parts of Navigator it needs, then show what changed. Commit and push from there.
#   ./publish.sh
# Left out: the KaiAds SDK (not ours to share), build output, Piper's work folder, store planning notes.
set -e
cd "$(dirname "$0")"
OUT=../acornmaps-public
mkdir -p "$OUT"
rsync -a --delete --exclude .git --exclude dist --exclude acornmaps.zip --exclude 'voice/_work' \
  --exclude 'vendor/kaiads*' --exclude 'store/STORE-PLAN.md' --exclude 'store/KAIOS-EMAIL.md' \
  --exclude .DS_Store --exclude __pycache__ ./ "$OUT/"
mkdir -p "$OUT/engine"
for f in $(python3 -I -c "import ast,sys; t=ast.parse(open('build.py').read()); print(' '.join(next(ast.literal_eval(n.value) for n in t.body if isinstance(n, ast.Assign) and n.targets[0].id == 'ENGINE')))"); do
  cp "../navigator/app/js/$f" "$OUT/engine/$f"
done
cp ../navigator/build/voice/build_voice.py "$OUT/voice/build_voice.py"
(cd "$OUT" && python3 -I build.py >/dev/null && node test/voice_test.js && rm -rf dist acornmaps.zip)
git -C "$OUT" status --short 2>/dev/null | head -20 || true
echo "public copy ready in $OUT"
