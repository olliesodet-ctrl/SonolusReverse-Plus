#!/usr/bin/env bash
# Builds a report comparing the original Sonolus APK with the patched ones.
# Usage: diagnose.sh ORIGINAL.apk PLAIN_PATCHED.apk RENAMED_PATCHED.apk OUT_DIR
set -u
OUT="$4"
mkdir -p "$OUT"
OUT="$(realpath "$OUT")"
ORIG="$(realpath "$1")"; PLAIN="$(realpath -m "$2")"; RENAMED="$(realpath -m "$3")"
AAPT2="$ANDROID_HOME/build-tools/34.0.0/aapt2"

for pair in "original:$ORIG" "plain:$PLAIN" "renamed:$RENAMED"; do
  name="${pair%%:*}"; apk="${pair#*:}"
  [ -f "$apk" ] || { echo "missing $apk" > "$OUT/$name.MISSING.txt"; continue; }
  ls -l "$apk" > "$OUT/$name.size.txt"
  unzip -v "$apk" > "$OUT/$name.zip-listing.txt" 2>&1
  "$AAPT2" dump badging "$apk" > "$OUT/$name.badging.txt" 2>&1
  "$AAPT2" dump xmltree --file AndroidManifest.xml "$apk" > "$OUT/$name.manifest.txt" 2>&1
  unzip -Z1 "$apk" | grep '^lib/' > "$OUT/$name.libs.txt" 2>&1
  zipalign -c -v 4 "$apk" > "$OUT/$name.zipalign.txt" 2>&1; echo "zipalign exit: $?" >> "$OUT/$name.zipalign.txt"
  apksigner verify --print-certs "$apk" > "$OUT/$name.signature.txt" 2>&1
done

python3 scripts/diagnose_compare.py "$ORIG" "$PLAIN"   > "$OUT/compare-original-vs-plain.txt"   2>&1
python3 scripts/diagnose_compare.py "$ORIG" "$RENAMED" > "$OUT/compare-original-vs-renamed.txt" 2>&1
diff "$OUT/original.manifest.txt" "$OUT/plain.manifest.txt"   > "$OUT/manifest-diff-plain.txt"   2>&1
diff "$OUT/original.manifest.txt" "$OUT/renamed.manifest.txt" > "$OUT/manifest-diff-renamed.txt" 2>&1

# What does the game itself contain about video?
{
  echo "== video-related strings in the original APK =="
  mkdir -p /tmp/orig && cd /tmp/orig && unzip -qo "$ORIG" 'classes*.dex' 'assets/bin/Data/Managed/Metadata/global-metadata.dat' 2>/dev/null
  for f in classes*.dex; do
    echo "-- $f (player classes)"; strings -n 6 "$f" | grep -iE "exoplayer|MediaPlayer|VideoView|androidx/media" | sort -u | head -20
  done
  echo "-- global-metadata.dat"
  strings -n 6 assets/bin/Data/Managed/Metadata/global-metadata.dat 2>/dev/null | grep -iE "video|background" | sort -u | head -150
} > "$OUT/video-strings.txt" 2>&1

echo "report files:"; ls -la "$OUT"
