# Third-party notices

Smart Alanni PDF Tools bundles the following open-source libraries in `lib/`:

| Library | License | Source |
|---------|---------|--------|
| [PDF.js](https://github.com/mozilla/pdf.js) (pdfjs-dist) | Apache-2.0 | https://github.com/mozilla/pdf.js |
| [pdf-lib](https://github.com/Hopding/pdf-lib) | MIT | https://github.com/Hopding/pdf-lib |
| [@pdf-lib/fontkit](https://github.com/Hopding/fontkit) | MIT | https://github.com/Hopding/fontkit |
| [JSZip](https://github.com/Stuk/jszip) | MIT OR GPL-3.0 | https://github.com/Stuk/jszip |

Copies are vendored via `npm run copy-libs` from `node_modules` into `lib/` for Chrome Manifest V3 compliance (no remote code execution).

Full license texts are available in each project's repository.
