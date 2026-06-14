#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$ROOT/icons/icon128.png"
OUT="$ROOT/store/promo-440.png"

mkdir -p "$ROOT/store"

if [[ ! -f "$SRC" ]]; then
  echo "Missing $SRC"
  exit 1
fi

cp "$SRC" "$ROOT/store/icon-128.png"
sips -z 440 440 "$SRC" --out "$OUT" >/dev/null

echo "Created store/promo-440.png (440x440)"
echo "Created store/icon-128.png (copy for listing reference)"
