# Chrome Web Store — listing copy

Paste these fields into the [Chrome Developer Dashboard](https://chrome.google.com/webstore/devconsole).

## Item name

Smart Alanni PDF Tools

## Summary (max ~132 characters)

```
Compress, merge, split & edit PDFs in Chrome. 100% local — private, fast, no upload.
```

(92 characters)

## Description

Chrome Web Store descriptions are plain text (no Markdown). Copy everything below the line.

---

Smart Alanni PDF Tools — compress, merge, split, and edit PDFs without leaving Chrome.

Your files never leave your device. No account. No upload. No tracking.

WHY PEOPLE USE IT
• Keep resumes, contracts, and scans private while you shrink or edit them
• Finish common PDF tasks in one extension instead of three websites
• Get a clean download when you are done — nothing stored in the cloud

COMPRESS
• Hybrid compression keeps text sharp and selectable
• Scanned or photo pages are optimized carefully
• Choose Light, Balanced, or Smaller
• See an estimated size before you download, then before/after sizes when finished

MERGE
• Combine several PDFs into one file
• Drag to reorder before you merge

SPLIT
• Split a PDF into one file per page
• Download everything as a ZIP

EDIT
• Open a full editor tab from the popup
• Rotate, duplicate, delete, and reorder pages
• Add text, highlights, a drawn signature, or a PNG/JPEG
• Edit existing text: font, size, bold, italic, strikethrough, color
• Move, resize, and rotate images already in the PDF
• Copy, paste, or right-click → Save image
• Undo / redo, zoom, and download as {name}-edited.pdf

PRIVACY & THEMES
• Password-protected PDFs supported
• Three color themes: Pink, Sky, Peach
• Only the storage permission (theme preference)
• Privacy policy: https://github.com/hzwlille/pdf-chrome/blob/main/docs/privacy-policy.html

Built for people who want PDF tools that stay on their laptop.

---

## Category

Productivity

## Language

English

## Single purpose description

This extension provides local PDF file tools (compress, merge, split, and edit) through a browser popup and an editor page. It does not browse the web or modify web pages.

## Permission justifications (Privacy practices tab)

| Permission / capability | Justification |
|-------------------------|---------------|
| **storage** | Saves the user's color theme preference (Pink / Sky / Peach) locally on their device. |
| **web_accessible_resources** (pdf.worker.min.js) | Required by PDF.js to render PDF pages inside the extension popup and editor. The worker script is bundled in the extension and is not used to access website content. |

## Data usage (Privacy practices)

Certify **no collection** for all categories. No data sold. No unrelated use.

## Privacy policy URL

```
https://github.com/hzwlille/pdf-chrome/blob/main/docs/privacy-policy.html
```

## Support URL (optional)

```
https://github.com/hzwlille/pdf-chrome/issues
```

## Homepage URL (optional)

```
https://github.com/hzwlille/pdf-chrome
```

## Screenshots (1280×800 PNG)

Generate with:

```bash
npm run store:screenshots
```

Upload in this order (captions optional in the dashboard):

1. `store/screenshots/01-compress.png` — Compress tab, local & private
2. `store/screenshots/02-merge.png` — Merge with reorderable files
3. `store/screenshots/03-edit.png` — Full PDF editor with text & image tools
4. `store/screenshots/04-privacy.png` — Privacy / on-device processing highlight

## Promotional tile

Run `npm run store:assets` → `store/promo-440.png`
