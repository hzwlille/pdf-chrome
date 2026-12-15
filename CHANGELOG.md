# Changelog

Store review notes: copy the latest section into **Chrome Web Store → Package → Review notes** on each update.

Keep entries short and factual — reviewers compare this to the actual diff.

## [1.2.2] — 2026-12-15

Fix editor markup placement on dense PDFs and add Split page extract. No permission changes. No data collection changes.

- Text/Highlight tools ignore PDF text-run overlays so clicks place annotations instead of only panning/editing runs
- Sign modal sits above the editor chrome
- Split tab: extract pages like `1,3,5-8` into one PDF; full per-page zip split unchanged

## [1.2.1] — 2026-12-12

Update store summary text in the extension package. No permission changes. No data collection changes.

- Manifest description matches the Chrome Web Store listing summary (local / private / no upload)

## [1.2.0] — 2026-12-11

Editor polish for text and images. No permission changes. No data collection changes.

- Text style toolbar: font family, bold, italic, strikethrough, and color
- Move, resize, rotate, and remove images already in the PDF
- Drag-rotate around the image center; free angles with soft snaps near 45°/90°/180° (Shift locks)
- Copy/paste images; right-click → Save image
- Pasted/restored images no longer break Download
- Open PDF and edits persist across editor refresh
- Toolbar and Ctrl/⌘+wheel zoom fixes

## [1.1.2] — 2026-12-11

Fix empty-text download crash and keep edited CV lines closer to the original face. No permission changes. No data collection changes.

- Clearing a line (or leaving only a newline) no longer breaks Download
- Empty overlays are skipped; the original letters are still covered when a line is cleared
- Edited runs use the PDF’s FontFace for on-screen editing without synthetic bold
- Export stamps edited runs via a FontFace raster when the embedded subset cannot be re-embedded with pdf-lib
- Text color is matched more reliably (trim/gray/CMYK); light text covers with the plate color instead of white

## [1.1.1] — 2026-12-11

Keep edited text as the only copy of those words. No permission changes. No data collection changes.

- Editing a line covers the original letters, so the old words do not stay behind the new text
- Dragging edited text leaves a blank spot where the line used to be

## [1.1.0] — 2026-12-11

Add a local PDF editor. No permission changes. No data collection changes.

- Edit tab opens a full editor page
- Rotate, duplicate, delete, and reorder pages
- Add Latin text, highlights, a signature, or a PNG/JPEG
- Click existing text to edit it, or drag it to a new position
- Clicking the page does not add a text box; Text places one box
- Edited text is drawn with the same font and color as the page
- Lines of text stay editable, including words that were split apart
- Change the size of selected text
- Undo and redo edits from the toolbar or Ctrl/⌘Z
- Resize images from the corners, or scroll over an image to zoom
- Download as `{name}-edited.pdf`
- Files stay on the device

## [1.0.0] — 2026-06-14

Initial public release.

- Compress PDFs with hybrid text/image optimization
- Merge multiple PDFs with drag reorder
- Split PDF into per-page ZIP download
- Password-protected PDF support
- Three UI color themes
- All processing local; no data collection
