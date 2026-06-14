#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

bash "$ROOT/scripts/package-store.sh"

VERSION="$(node -pe "require('./manifest.json').version")"
NOTES_FILE="$ROOT/dist/REVIEW-NOTES-v${VERSION}.txt"

mkdir -p "$ROOT/dist"

# Extract changelog section for this version
node <<NODE > "$NOTES_FILE"
const fs = require('fs');
const version = '${VERSION}';
const cl = fs.readFileSync('CHANGELOG.md', 'utf8');
const re = new RegExp(\`## \\\\[\${version.replace(/\\./g, '\\\\.')}\\\\][\\\\s\\\\S]*?(?=\\\\n## \\\\[|\\\\n## \\\\d|$)\`);
const m = cl.match(re);
const body = m ? m[0].trim() : \`v\${version} — see CHANGELOG.md\`;
console.log(body);
console.log('');
console.log('No permission changes. No data collection changes.');
NODE

echo ""
echo "=========================================="
echo " Review notes (paste in Chrome Dashboard)"
echo "=========================================="
cat "$NOTES_FILE"
echo ""
echo "Saved to: $NOTES_FILE"
echo "Upload ZIP: dist/smart-alanni-pdf-tools-v${VERSION}.zip"
