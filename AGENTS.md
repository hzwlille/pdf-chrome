# AGENTS.md — Smart Alanni PDF Tools

Agent harness for this repo. Prefer this file over inventing process.

## Product

- **Smart Alanni PDF Tools** — Manifest V3 Chrome extension
- Compress, merge, split, and edit PDFs **locally on the device**
- No server, no upload of user PDFs
- Popup for tools; full-tab editor for page/markup edits

## Hard invariants

- **Local-only** — all PDF work runs in the browser; never add remote PDF APIs, hosted editors, or network uploads of document bytes
- **Manifest V3** — no remote scripts; libraries are vendored under `lib/`
- **Permissions frozen** — `storage` only; no `host_permissions`, no background service worker, no content scripts
- **WAR frozen** — `web_accessible_resources` stays `lib/pdf.worker.min.js` only
- Do **not** loosen permissions or CSP “for convenience”
- Store packaging policy is enforced by `scripts/validate-store.mjs` + `store/manifest.policy.json`

## Repo map

| Path | Role |
|------|------|
| `popup/` | Compress / merge / split UI; Edit tab hands off PDF via IndexedDB then `chrome.tabs.create` |
| `editor/` | Full-page editor (`editor.html` / `.css` / `.js`) |
| `lib/` | Vendored pdf.js, pdf-lib, jszip; `lib/standard_fonts/` for Helvetica substitutes |
| `store/` | Listing copy, publishing notes, permission policy |
| `scripts/` | Store validate / package / release |
| `manifest.json` | MV3 config — keep in sync with policy |
| `docs/privacy-policy.html` | Privacy policy linked from the store |

No build step for app code: edit files, reload the extension.

## Editor rules

- Stack: **pdf.js** (render + text metrics) + **pdf-lib** (export). Do not casually add MuPDF/AGPL or commercial SDKs without an **explicit product decision**.
- Editing existing text must **cover/obscure original glyphs** so old words are not visible under the new text (UI: `placeRunCover` / `.run-cover`; export: white rect then redraw).
- Prefer matching original font/color when editing runs. Many PDFs use subset fonts that pdf-lib cannot re-embed; export may **rasterize** the FontFace instead. Added text is Latin/Helvetica-limited.
- Empty or newline-only edits must not crash Download — cover the old line and skip empty draw.
- Scanned pages have no editable text runs; last page cannot be deleted; original content stream is covered, not rewritten.

## Store / release pointers

- Checklist & dashboard: [`store/PUBLISHING.md`](store/PUBLISHING.md)
- Listing copy: [`store/LISTING.md`](store/LISTING.md)
- Update rules / frozen surface: [`store/UPDATES.md`](store/UPDATES.md)
- Validate: `npm run validate:store` → `scripts/validate-store.mjs`
- Zip: `npm run package:store` → `scripts/package-store.sh` → `dist/smart-alanni-pdf-tools-v<version>.zip`
- Notes + zip: `npm run release:store` → `scripts/release-store.sh` (paste notes from CHANGELOG)

Bump `version` in both `manifest.json` and `package.json` together. Keep permissions unchanged for the fast update path.

## Local testing

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. **Load unpacked** → select this repo root (`/Users/zhu/Documents/pdf-chrome` or your clone)
4. After edits, **Reload** the extension card
5. Optional: `npm install` once so `lib/` matches `package.json` (`npm run copy-libs`)

Do not invent extension IDs or reopen blocked `chrome-extension://` URLs from old sessions.

## Agent habits

- Prefer small, focused diffs; match existing popup/editor style
- Do not expand permissions or package paths without updating policy + docs
- Do not commit or push unless asked
