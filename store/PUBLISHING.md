# Publish to Chrome Web Store

## Quick checklist

- [ ] Test Compress / Merge / Split + password PDF
- [ ] `npm run package:store`
- [ ] Upload ZIP from `dist/`
- [ ] Fill listing from [LISTING.md](./LISTING.md) (plain-text Description block)
- [ ] `npm run store:screenshots` → upload `store/screenshots/0*.png`
- [ ] Add privacy policy URL
- [ ] Submit for review

## Build upload ZIP

```bash
npm run package:store
```

Output: `dist/smart-alanni-pdf-tools-v<version>.zip`

Includes only `manifest.json`, `icons/`, `popup/`, `editor/`, `lib/` — no `node_modules`, no `.git`.

## Developer Dashboard

1. [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole)
2. **New item** → upload ZIP
3. **Store listing** — copy from LISTING.md
4. **Privacy** — no data collected; justify `storage` + worker resource
5. **Distribution** — Public

## Review tips

- Minimal permissions (only `storage`)
- No host permissions
- Privacy policy URL required
- Screenshots must match the popup UI
- Description must match features

## Updates

1. Bump `version` in `manifest.json`
2. `npm run package:store`
3. Upload new ZIP in dashboard

## Optional: GitHub Pages privacy URL

Enable Pages from `/docs` for `https://hzwlille.github.io/pdf-chrome/privacy-policy.html`
