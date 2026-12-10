// Fails the build when the packaged app does not match what was just built:
// a stale chunk, a missing asset, or a bundle bloated with bundled libraries.
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const problems = [];
const notes = [];

const viteDir = path.join(root, 'dist', 'build-vite');
const asarPath = path.join(root, 'dist', 'win-unpacked', 'resources', 'app.asar');
const MAX_ASAR_BYTES = 220 * 1024 * 1024;

const indexPath = path.join(viteDir, 'index.html');
if (!fs.existsSync(indexPath)) {
  problems.push('dist/build-vite/index.html is missing — the renderer was not built.');
} else {
  const html = fs.readFileSync(indexPath, 'utf8');
  const refs = [...html.matchAll(/(?:src|href)="\.?\/?([^"]+)"/g)].map((m) => m[1]).filter((r) => !/^https?:/.test(r));
  for (const ref of refs) {
    const file = path.join(viteDir, ref);
    if (!fs.existsSync(file)) problems.push(`index.html references a missing asset: ${ref}`);
  }
  notes.push(`index.html references ${refs.length} asset(s), all present`);
}

// CI checks the renderer only: it does not build the Windows installer.
const rendererOnly = process.argv.includes('--renderer-only');

if (rendererOnly) {
  notes.push('installer check skipped (--renderer-only)');
} else if (!fs.existsSync(asarPath)) {
  problems.push('dist/win-unpacked/resources/app.asar is missing — nothing was packaged.');
} else {
  const size = fs.statSync(asarPath).size;
  notes.push(`app.asar ${(size / 1024 / 1024).toFixed(1)} MB`);
  if (size > MAX_ASAR_BYTES) {
    problems.push(`app.asar is ${(size / 1024 / 1024).toFixed(1)} MB (limit ${MAX_ASAR_BYTES / 1024 / 1024} MB): renderer libraries are being packed instead of bundled.`);
  }
}

if (problems.length) {
  console.error('\nBuild verification failed:');
  for (const p of problems) console.error('  ✗ ' + p);
  process.exit(1);
}
console.log('Build verification passed:');
for (const n of notes) console.log('  ✓ ' + n);
