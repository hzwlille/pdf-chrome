# Fast updates (no manual review delays)

Follow this every time you ship a new version. **Do not change permissions or privacy scope** unless you accept a slower manual review.

## One-command release

```bash
# 1. Bump version in manifest.json AND package.json (same x.y.z)
# 2. Add CHANGELOG.md entry for that version
# 3. Run:
npm run release:store
```

This runs validation → builds ZIP → prints review notes to paste in the dashboard.

## What stays frozen (automatically checked)

`npm run validate:store` enforces [`manifest.policy.json`](./manifest.policy.json):

| Item | Allowed value | Why |
|------|---------------|-----|
| `permissions` | `storage` only | No new install warnings |
| `host_permissions` | none | No broad access review |
| `web_accessible_resources` | `lib/pdf.worker.min.js` only | Stable privacy justification |
| Package contents | `manifest.json`, `icons/`, `popup/`, `editor/`, `lib/` | No accidental junk |
| Remote code | none | MV3 requirement |

If you **must** change permissions or WAR, also update:

1. `store/manifest.policy.json`
2. `docs/privacy-policy.html`
3. Chrome Web Store **Privacy practices** tab
4. `store/LISTING.md` justifications

Expect **manual review** that time.

## Update workflow (5 minutes)

```bash
# Edit code
# Bump "version" in manifest.json and package.json (e.g. 1.0.0 → 1.0.1)
# Add ## [1.0.1] section to CHANGELOG.md

npm run release:store
```

Upload `dist/smart-alanni-pdf-tools-v1.0.1.zip` in Developer Dashboard → **Package**.

### Review notes (paste each update)

Copy your `CHANGELOG.md` section for that version into **Review notes**, e.g.:

```
v1.0.1 — Bug fix: compression ArrayBuffer handling. No permission changes. No data collection changes.
```

**Always include:** “No permission changes. No data collection changes.” when true — helps automated checks.

## Do NOT on routine updates

- Add `host_permissions`, `tabs`, `scripting`, `activeTab`
- Add new `web_accessible_resources`
- Load scripts from CDN / remote URLs
- Change privacy policy URL without updating dashboard
- Upload repo root or `node_modules` (use `npm run package:store` only)

## CI

GitHub Actions runs `validate:store` on every push/PR to `main`. Failed validation = fix before merge.

## Version rules

- **Patch** `1.0.x` — bug fixes, UI tweaks → fastest review
- **Minor** `1.x.0` — new features, same permissions → usually fast
- **Major** `x.0.0` — breaking changes or permission changes → may need manual review

## First publish vs updates

| | First publish | Updates |
|--|---------------|---------|
| Listing text | Fill once from LISTING.md | Only if features change |
| Screenshots | Required | Update if UI changed |
| Privacy form | Fill once | Only if permissions change |
| Review notes | Initial release | CHANGELOG entry each version |
