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
// The same name electron-builder used: its artifactName when one is set, else
// its default "<product name> Setup <version>.exe". Spaces in a GitHub asset
// name become dots, so a name with spaces makes latest.yml point at a 404.
const template = pkg.build?.win?.artifactName;
const installerName = template
  ? template
      .replace(/\$\{version\}/g, pkg.version)
      .replace(/\$\{ext\}/g, 'exe')
      .replace(/\$\{productName\}/g, pkg.build?.productName ?? pkg.name)
  : `${pkg.build?.productName ?? pkg.name} Setup ${pkg.version}.exe`;
const installerPath = path.join(outDir, installerName);

if (!fs.existsSync(installerPath)) {
  console.error(`Update metadata not written: installer missing at ${installerPath}`);
  process.exit(1);
}
if (/\s/.test(installerName)) {
  console.error(
    `Update metadata not written: "${installerName}" has spaces. ` +
      'GitHub changes spaces in an asset name to dots, so the download would 404. ' +
      'Set build.win.artifactName to a name without spaces.',
  );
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
