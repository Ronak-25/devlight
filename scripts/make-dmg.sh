#!/bin/sh
# Makes the installer with its designed window: scripts/make-dmg.sh DevLite.app out.dmg
# The design is in src-tauri/dmg. dmgbuild (Python) goes into a folder of its own, beside the build.
set -eu
app=$1
out=$2
here=$(cd "$(dirname "$0")/.." && pwd)
tool="$here/src-tauri/target/dmgbuild"
[ -d "$app" ] || { echo "No app at $app" >&2; exit 1; }
if [ ! -x "$tool/bin/dmgbuild" ]; then
  python3 -m venv "$tool"
  "$tool/bin/pip" --quiet --disable-pip-version-check install dmgbuild==1.6.5 ds_store==1.3.4 mac_alias==2.2.4
fi
mkdir -p "$(dirname "$out")"
rm -f "$out"
"$tool/bin/dmgbuild" -s "$here/src-tauri/dmg/settings.py" -D app="$app" -D here="$here/src-tauri/dmg" DevLite "$out"
