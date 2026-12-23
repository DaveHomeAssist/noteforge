import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';

// System by Dave copies the build to systembydave.com/noteforge/ and refuses a
// build that lacks any of these files (REQUIRED_SOURCE_FILES in its
// scripts/sync_noteforge_release.js; index.html comes from the build itself).
// Without this test a missing file passes here, deploys to GitHub Pages, and
// leaves the main site on the old version.
const REQUIRED_PUBLIC_FILES = [
  'icon.svg',
  'manifest.webmanifest',
  'og-image.svg',
  'robots.txt',
  'sitemap.xml',
  'sw.js',
];

test('public/ keeps every file the systembydave.com sync requires', () => {
  const missing = REQUIRED_PUBLIC_FILES.filter((name) => !existsSync(new URL(`../public/${name}`, import.meta.url)));
  assert.deepEqual(missing, []);
});
