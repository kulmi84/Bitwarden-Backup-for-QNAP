
#!/bin/sh
set -eu

ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
OUT="$ROOT/build/BitwardenBackup"
: "${NODE_BIN:?Set NODE_BIN to the Linux x86_64 Node.js 22 binary}"
: "${BITWARDEN_LICENSE:?Set BITWARDEN_LICENSE to the upstream GPLv3 license file}"
NODE_LICENSE="$(dirname "$NODE_BIN")/../LICENSE"

test -x "$NODE_BIN"
test -s "$NODE_LICENSE"
test -s "$BITWARDEN_LICENSE"
test -f "$ROOT/node_modules/@bitwarden/cli/build/bw.js"

mkdir -p "$OUT/shared/app" "$OUT/x86_64/bin" "$OUT/icons"
cp "$ROOT/qpkg/qpkg.cfg" "$ROOT/qpkg/package_routines" "$OUT/"
cp "$ROOT/qpkg/shared/BitwardenBackup.sh" "$OUT/shared/"
cp -R "$ROOT/src" "$ROOT/public" "$ROOT/node_modules" "$OUT/shared/app/"
cp "$ROOT/package.json" "$ROOT/package-lock.json" "$ROOT/LICENSE" "$ROOT/THIRD_PARTY_NOTICES.md" "$OUT/shared/app/"
cp "$NODE_LICENSE" "$OUT/shared/app/NODEJS-LICENSE"
cp "$BITWARDEN_LICENSE" "$OUT/shared/app/BITWARDEN-GPL-LICENSE"
cp "$NODE_BIN" "$OUT/x86_64/bin/node"
chmod 755 "$OUT/shared/BitwardenBackup.sh" "$OUT/x86_64/bin/node"

# Match the 256 px package icons used by Google Calendar Backup. Render the
# vector at higher density before downsampling, so QTS can scale it at HiDPI.
convert -background none -density 384 "$ROOT/qpkg/logo.svg" -resize 256x256 -strip \
    "PNG32:$OUT/icons/BitwardenBackup.png"
cp "$OUT/icons/BitwardenBackup.png" "$OUT/icons/BitwardenBackup_80.png"
convert "$OUT/icons/BitwardenBackup.png" -colorspace Gray -strip "PNG32:$OUT/icons/BitwardenBackup_gray.png"
