#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

node "$ROOT/scripts/validate-store.mjs"

VERSION="$(node -pe "require('./manifest.json').version")"
OUT_DIR="$ROOT/dist"
ZIP_NAME="smart-alanni-pdf-tools-v${VERSION}.zip"
ZIP_PATH="$OUT_DIR/$ZIP_NAME"

mkdir -p "$OUT_DIR"
rm -f "$ZIP_PATH"

zip -r "$ZIP_PATH" \
  manifest.json \
  icons \
  popup \
  editor \
  lib \
  -x "*.DS_Store" \
  -x "*/.*"

echo "Created $ZIP_PATH"
echo "Size: $(du -h "$ZIP_PATH" | cut -f1)"
echo ""
echo "Upload this file to the Chrome Web Store Developer Dashboard."
