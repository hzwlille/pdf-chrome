# Smart Alanni PDF Tools

A Chrome extension (Manifest V3) for quick PDF work in the browser — compress, merge, split, and edit PDFs locally. No server, no upload: everything runs on your device.

Made with love for Alanni.

## Features

| Tool | What it does |
|------|----------------|
| **Compress** | Hybrid smart compression — text pages stay vector; scan/image pages are JPEG-compressed |
| **Merge** | Combine multiple PDFs into one file; drag to reorder |
| **Split** | Export each page as a separate PDF (`.zip`), or extract a page range into one PDF |
| **Edit** | Reorder and rotate pages, edit existing text in its own font and color, place or resize images, and undo |

**Also included:**

- **3 color themes** — Pink, Sky, Peach (saved in `chrome.storage.local`)
- **3 compression sizes** — Light / Balanced / Smaller (for image pages)
- **Estimated output size** after upload
- **Before → after size** shown when done
- **Password-protected PDFs** — unlock prompt for encrypted files

## Quick start (use the extension)

1. Clone this repo:
   ```bash
   git clone git@github.com:hzwlille/pdf-chrome.git
   cd pdf-chrome
   ```
2. Open Chrome → `chrome://extensions`
3. Enable **Developer mode**
4. Click **Load unpacked** and select the project folder
5. Pin **Smart Alanni PDF Tools** to the toolbar

After code changes, click **Reload** on the extension card.

## Development setup

### Requirements

- [Google Chrome](https://www.google.com/chrome/) (or Chromium)
- [Node.js](https://nodejs.org/) 18+ (for vendoring PDF libraries)

### Install dependencies

Libraries are copied into `lib/` so the extension works offline and complies with MV3 CSP (no remote scripts).

```bash
npm install
```

`postinstall` runs `npm run copy-libs` automatically.

### Copy libraries manually

```bash
npm run copy-libs
```

This refreshes:

| Source | Destination |
|--------|-------------|
| `pdfjs-dist` legacy build | `lib/pdf.min.js`, `lib/pdf.worker.min.js` |
| `pdf-lib` | `lib/pdf-lib.min.js` |
| `jszip` | `lib/jszip.min.js` |

### Cursor workspace

Open `pdf-chrome.code-workspace` in Cursor for the recommended editor settings.

## Project structure

```
pdf-chrome/
├── manifest.json          # MV3 config (name, version, icons, worker access)
├── icons/                 # 16 / 48 / 128 toolbar icons
├── popup/
│   ├── popup.html         # Popup UI
│   ├── popup.css          # Themes via CSS variables (data-theme)
│   └── popup.js           # Compress, merge, split, and editor launch
├── editor/
│   ├── editor.html        # Full-page editor
│   ├── editor.css
│   └── editor.js          # Page edits and markup
├── lib/                   # Vendored UMD builds (committed, not node_modules)
├── package.json           # Dependency versions + copy-libs script
└── pdf-chrome.code-workspace
```

There is **no build step** for app code — edit `popup/*` or `editor/*` and reload the extension.

## Architecture

```mermaid
flowchart TB
  subgraph chrome [Chrome Extension MV3]
    Popup[popup.html + popup.js]
    Storage[(chrome.storage.local)]
    Worker[pdf.worker.min.js]
  end

  subgraph libs [lib/ UMD scripts]
    PDFjs[pdf.min.js]
    PDFLib[pdf-lib.min.js]
    JSZip[jszip.min.js]
  end

  User([User]) --> Popup
  Popup --> Storage
  Popup --> PDFjs
  PDFjs --> Worker

  Popup -->|Compress| Hybrid[Hybrid pipeline]
  Popup -->|Merge| Merge[PDFDocument.copyPages]
  Popup -->|Split| Split[Per-page PDF + JSZip]
  Popup -->|Edit| Editor[editor page]

  Hybrid --> PDFjs
  Hybrid --> PDFLib
  Merge --> PDFLib
  Split --> PDFLib
  Split --> JSZip

  Hybrid --> Download[Browser download]
  Merge --> Download
  Split --> Download
  Editor --> PDFjs
  Editor --> PDFLib
  Editor --> Download
```

## How compression works

1. **Load** — pdf.js reads the PDF (worker in `lib/pdf.worker.min.js`)
2. **Classify each page** — if a page has enough extractable text → **text page**; otherwise → **image/scan page**
3. **Build output** with pdf-lib:
   - Text page → copy vector page (sharp, selectable text)
   - Image page → render to canvas → JPEG (quality from size level) → embed in PDF
4. **Download** as `{filename}-compressed.pdf`

Quality floors: JPEG ≥ 55%, render scale ≥ 0.85× so output never looks too bad.

**Important:** pdf.js can detach the PDF `ArrayBuffer` when sending data to its worker. The code keeps a separate byte copy for pdf-lib (`cloneBytes()` / `.slice()`).

## Output filenames

| Action | Filename |
|--------|----------|
| Compress | `{original}-compressed.pdf` |
| Merge | `merged.pdf` |
| Split | `{original}-split.zip` (contains `…-page-01.pdf`, etc.), or `{original}-pages-….pdf` for extract |
| Edit | `{original}-edited.pdf` |

## Updating dependencies

1. Bump versions in `package.json`
2. Run:
   ```bash
   npm install
   npm run copy-libs
   ```
3. Reload the extension in Chrome
4. Test compress, merge, split, and edit with a text PDF, a scanned PDF, and a password-protected PDF
5. Bump `version` in `manifest.json`

### Current stack

| Package | Purpose |
|---------|---------|
| `pdfjs-dist@3.x` | Read/render PDFs (legacy UMD build) |
| `pdf-lib` | Merge, split, edit export, hybrid rebuild, text optimization |
| `jszip` | Split download archive |

## Release checklist

- [ ] Test compress, merge, split, and edit after changes
- [ ] Confirm icons show in toolbar (`icons/icon16.png`, etc.)
- [ ] Bump `version` in `manifest.json` **and** `package.json` (must match)
- [ ] Add a `CHANGELOG.md` entry for that version
- [ ] Run `npm run release:store` (validates policy + builds ZIP + prints review notes)
- [ ] Commit and push to `main` (CI runs the same validation)
- [ ] Upload the ZIP from `dist/` to the Chrome Web Store

## Chrome Web Store

Ready-to-publish assets and docs:

| Path | Purpose |
|------|---------|
| [`store/UPDATES.md`](store/UPDATES.md) | **Fast updates** — frozen permissions, review notes, what not to change |
| [`store/PUBLISHING.md`](store/PUBLISHING.md) | Step-by-step submit checklist |
| [`store/LISTING.md`](store/LISTING.md) | Copy-paste store description & privacy answers |
| [`docs/privacy-policy.html`](docs/privacy-policy.html) | Privacy policy (required URL for listing) |
| [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) | Bundled library licenses |
| [`CHANGELOG.md`](CHANGELOG.md) | Version history + paste into store review notes |

### Validate and build the upload ZIP

```bash
npm run validate:store   # policy check only
npm run release:store    # validate + ZIP + review notes (recommended)
```

Creates `dist/smart-alanni-pdf-tools-v<version>.zip` and `dist/REVIEW-NOTES-v<version>.txt` — upload the ZIP to the [Developer Dashboard](https://chrome.google.com/webstore/devconsole) and paste the review notes.

**Routine updates stay fast** when permissions stay `storage` only and `web_accessible_resources` unchanged — enforced by `store/manifest.policy.json` and CI.

### Store promo assets

```bash
npm run store:assets   # store/promo-440.png
```

Add screenshots to `store/screenshots/` before submitting (see `store/LISTING.md`).

## Troubleshooting

| Problem | Fix |
|---------|-----|
| Popup blank / script error | `chrome://extensions` → Reload; check popup DevTools (right-click icon → Inspect) |
| `detached ArrayBuffer` | Should be fixed — ensure `popup.js` uses `cloneBytes()`; reload extension |
| Worker error | Confirm `lib/pdf.worker.min.js` exists and `web_accessible_resources` in `manifest.json` |
| Password PDF fails | Enter password in unlock field; wrong password shows retry message |
| Libraries missing after clone | Run `npm install` |

## Privacy

All processing happens **locally** in your browser. PDFs are never sent to a server.

## License

Private project — see repository owner for usage terms.
