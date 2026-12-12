#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
FRAMES="$ROOT/store/screenshots/frames"
OUT="$ROOT/store/screenshots"
CHROME="${CHROME_PATH:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"

if [[ ! -x "$CHROME" ]]; then
  echo "Google Chrome not found at: $CHROME"
  echo "Set CHROME_PATH to your Chrome binary and retry."
  exit 1
fi

mkdir -p "$OUT"

capture() {
  local name="$1"
  local html="$FRAMES/${name}.html"
  local png="$OUT/${name}.png"
  local tmp
  tmp="$(mktemp -t alanni-shot).png"

  "$CHROME" \
    --headless=new \
    --disable-gpu \
    --hide-scrollbars \
    --force-device-scale-factor=1 \
    --window-size=1280,800 \
    --screenshot="$tmp" \
    "file://${html}" >/dev/null 2>&1

  # Ensure exact 1280×800 store size (Chrome may include chrome UI chrome otherwise).
  sips -z 800 1280 "$tmp" --out "$png" >/dev/null
  rm -f "$tmp"
  echo "Created $png ($(sips -g pixelWidth -g pixelHeight "$png" | awk '/pixel/{print $2}' | paste -sd 'x' -))"
}

capture 01-compress
capture 02-merge
capture 03-edit
capture 04-privacy

cat > "$OUT/README.md" <<'EOF'
Store screenshots (1280×800 PNG). Regenerate with:

```bash
npm run store:screenshots
```

Upload order matches filenames / LISTING.md.
EOF

echo ""
echo "Upload these in the Chrome Web Store listing:"
ls -lh "$OUT"/0*.png
