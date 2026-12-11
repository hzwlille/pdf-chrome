#!/usr/bin/env node
/**
 * Pre-publish validator for Chrome Web Store packages.
 * Run: npm run validate:store
 * Fails fast on policy violations that commonly trigger manual review.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const policy = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'store/manifest.policy.json'), 'utf8')
);

const errors = [];
const warnings = [];

function fail(msg) {
  errors.push(msg);
}

function warn(msg) {
  warnings.push(msg);
}

function readJson(rel) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
}

function exists(rel) {
  return fs.existsSync(path.join(ROOT, rel));
}

function readText(rel) {
  return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function pngDimensions(rel) {
  const buf = fs.readFileSync(path.join(ROOT, rel));
  if (buf.toString('ascii', 1, 4) !== 'PNG') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function semverOk(v) {
  return /^\d+\.\d+\.\d+$/.test(v);
}

function collectReferencedPaths(manifest) {
  const paths = new Set(['manifest.json']);
  for (const size of Object.values(manifest.icons || {})) paths.add(size);
  if (manifest.action?.default_popup) paths.add(manifest.action.default_popup);
  for (const entry of manifest.web_accessible_resources || []) {
    for (const r of entry.resources || []) {
      if (!r.includes('*')) paths.add(r);
    }
  }
  return paths;
}

function scanForRemoteCode(dir) {
  const files = fs.readdirSync(path.join(ROOT, dir));
  for (const file of files) {
    const rel = `${dir}/${file}`;
    const full = path.join(ROOT, rel);
    if (fs.statSync(full).isDirectory()) continue;
    if (!/\.(js|html|css|mjs)$/.test(file)) continue;
    const text = fs.readFileSync(full, 'utf8');
    if (/<script[^>]+src=["']https?:/i.test(text)) {
      fail(`Remote script in ${rel} — MV3 store will reject remote code`);
    }
    if (dir === 'popup' || dir === 'lib') {
      for (const pattern of policy.forbidden_lib_patterns) {
        if (text.includes(pattern) && dir === 'lib' && pattern === 'import(') {
          // bundled minified libs may contain the word import( rarely; skip lib min files
          continue;
        }
        if (
          (dir === 'popup' || dir === 'editor') &&
          (pattern === 'eval(' || pattern === 'import(') &&
          text.includes(pattern)
        ) {
          fail(`Forbidden pattern "${pattern}" in ${rel}`);
        }
      }
    }
  }
}

function validateManifest(manifest) {
  if (manifest.manifest_version !== policy.manifest_version) {
    fail(`manifest_version must be ${policy.manifest_version}`);
  }

  if (!semverOk(manifest.version)) {
    fail(`version must be semver x.y.z (got "${manifest.version}")`);
  }

  if (!manifest.name?.trim()) fail('manifest.name is required');
  if (!manifest.description?.trim()) fail('manifest.description is required');
  if (manifest.description.length > policy.max_description_length) {
    fail(`description too long (${manifest.description.length} > ${policy.max_description_length})`);
  }

  const pkgVersion = readJson('package.json').version;
  if (manifest.version !== pkgVersion) {
    fail(`manifest version (${manifest.version}) must match package.json (${pkgVersion})`);
  }

  for (const key of policy.forbidden_keys) {
    if (manifest[key]) fail(`Forbidden manifest key "${key}" — triggers extra review; update policy first`);
  }

  const perms = [...(manifest.permissions || [])].sort();
  const allowed = [...policy.allowed_permissions].sort();
  if (JSON.stringify(perms) !== JSON.stringify(allowed)) {
    fail(
      `permissions must be exactly [${allowed.join(', ')}]. Got [${perms.join(', ')}]. ` +
        'Changing permissions requires updating store privacy form manually.'
    );
  }

  const war = manifest.web_accessible_resources || [];
  const warResources = war.flatMap((e) => e.resources || []).sort();
  const allowedWar = [...policy.allowed_war_resources].sort();
  if (JSON.stringify(warResources) !== JSON.stringify(allowedWar)) {
    fail(
      `web_accessible_resources must stay [${allowedWar.join(', ')}]. ` +
        'Do not add resources without updating store privacy justification.'
    );
  }

  for (const entry of war) {
    if (!entry.matches?.length) fail('web_accessible_resources entry needs matches');
  }
}

function validateFiles(manifest) {
  for (const rel of policy.required_files) {
    if (!exists(rel)) fail(`Missing required file: ${rel}`);
  }

  for (const [rel, size] of Object.entries(policy.icon_sizes)) {
    const dim = pngDimensions(rel);
    if (!dim) {
      fail(`${rel} is not a valid PNG`);
      continue;
    }
    if (dim.width !== size || dim.height !== size) {
      fail(`${rel} must be ${size}x${size} (got ${dim.width}x${dim.height})`);
    }
  }

  const popupHtml = readText('popup/popup.html');
  for (const src of ['../lib/pdf.min.js', '../lib/pdf-lib.min.js', '../lib/jszip.min.js', 'popup.js']) {
    if (!popupHtml.includes(src)) fail(`popup.html must load ${src}`);
  }

  const editorHtml = readText('editor/editor.html');
  for (const src of [
    '../lib/pdf.min.js',
    '../lib/pdf-lib.min.js',
    '../lib/fontkit.umd.min.js',
    'editor.js',
  ]) {
    if (!editorHtml.includes(src)) fail(`editor.html must load ${src}`);
  }

  for (const ref of collectReferencedPaths(manifest)) {
    if (!exists(ref)) fail(`manifest references missing file: ${ref}`);
  }

  scanForRemoteCode('popup');
  scanForRemoteCode('editor');

  const libFiles = fs.readdirSync(path.join(ROOT, 'lib')).filter((f) => f.endsWith('.js'));
  const allowedLib = policy.allowed_war_resources
    .concat(['pdf.min.js', 'pdf-lib.min.js', 'jszip.min.js', 'fontkit.umd.min.js'])
    .map((p) => p.replace('lib/', ''));
  for (const f of libFiles) {
    if (!allowedLib.includes(f)) fail(`Unexpected file in lib/: ${f} — remove before publish`);
  }
}

function validateChangelog(version) {
  if (!exists('CHANGELOG.md')) {
    warn('CHANGELOG.md missing — add an entry for store review notes');
    return;
  }
  const cl = readText('CHANGELOG.md');
  if (!cl.includes(`## [${version}]`) && !cl.includes(`## ${version}`)) {
    warn(`CHANGELOG.md has no section for v${version} — add before submitting update`);
  }
}

function main() {
  console.log('Validating Chrome Web Store package policy...\n');

  const manifest = readJson('manifest.json');
  validateManifest(manifest);
  validateFiles(manifest);
  validateChangelog(manifest.version);

  if (warnings.length) {
    console.log('Warnings:');
    warnings.forEach((w) => console.log(`  ⚠ ${w}`));
    console.log('');
  }

  if (errors.length) {
    console.error('Validation FAILED:\n');
    errors.forEach((e) => console.error(`  ✗ ${e}`));
    console.error(`\n${errors.length} error(s). Fix before packaging for Chrome Web Store.`);
    process.exit(1);
  }

  console.log('✓ Manifest policy OK');
  console.log('✓ Required files OK');
  console.log('✓ Icons OK');
  console.log('✓ No remote code in popup or editor');
  console.log('✓ Permissions frozen (fast update path)');
  console.log('\nReady to run: npm run package:store');
}

main();
