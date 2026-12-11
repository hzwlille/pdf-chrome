# Chrome Web Store — listing copy

Paste these fields into the [Chrome Developer Dashboard](https://chrome.google.com/webstore/devconsole).

## Item name

Smart Alanni PDF Tools

## Summary (max ~132 characters)

Compress, merge, split, and edit PDFs in your browser. Files stay on your device — private, fast, no upload.

## Description

Smart Alanni PDF Tools helps you work with PDF files quickly and privately. Everything runs locally in your browser — your documents are never uploaded to a server.

**Compress**
- Smart hybrid compression: text pages stay sharp and selectable; scanned/image pages are optimized as JPEG
- Three quality levels: Light, Balanced, Smaller
- Estimated output size before you download
- Before/after file size shown when done

**Merge**
- Combine multiple PDFs into one file
- Drag to reorder pages before merging

**Split**
- Split a PDF into separate files (one per page)
- Download all pages as a ZIP archive

**Edit**
- Open a full editor tab from the popup
- Rotate, duplicate, delete, and reorder pages
- Add Latin text, highlights, a drawn signature, or a PNG/JPEG image
- Edit existing text (font, bold, italic, color) and move or resize images already in the PDF
- Download the edited PDF to your device

**Other**
- Password-protected PDF support
- Three color themes (Pink, Sky, Peach)
- No account required

**Privacy**
All PDF processing happens on your device. We do not collect personal data or file contents.

Privacy policy: https://github.com/hzwlille/pdf-chrome/blob/main/docs/privacy-policy.html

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

## Screenshots (capture before upload)

1. Compress tab with PDF loaded
2. Merge tab with 2+ files
3. Split tab
4. Editor page with a page open

Recommended: **1280×800** PNG. Save under `store/screenshots/`.

## Promotional tile

Run `npm run store:assets` → `store/promo-440.png`
