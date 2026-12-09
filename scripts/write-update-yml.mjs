// Writes the update metadata that a generic update feed needs.
//
// The app ships no update URL on purpose: a feed is whatever HTTPS folder the
// user points Settings -> Updates at. This script keeps the other half of that
// contract: the build output always includes latest.yml describing the
// installer beside it, so publishing is just "upload these two files".
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
const outDir = path.join('dist', 'win-unpacked-build');
const installerName = `${pkg.build?.productName ?? pkg.name} Setup ${pkg.version}.exe`;
const installerPath = path.join(outDir, installerName);

if (!fs.existsSync(installerPath)) {
  console.error(`Update metadata not written: installer missing at ${installerPath}`);
  process.exit(1);
}

const file = fs.readFileSync(installerPath);
const sha512 = createHash('sha512').update(file).digest('base64');
const size = file.length;

const yml = [
  `version: ${pkg.version}`,
  'files:',
  `  - url: ${installerName}`,
  `    sha512: ${sha512}`,
  `    size: ${size}`,
  `path: ${installerName}`,
  `sha512: ${sha512}`,
  `releaseDate: '${new Date().toISOString()}'`,
  '',
].join('\n');

const target = path.join(outDir, 'latest.yml');
fs.writeFileSync(target, yml, 'utf8');
console.log(`Update metadata written: ${target} (${installerName}, ${size} bytes)`);
