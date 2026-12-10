// Copies the packaged app to dist/win-unpacked without needing rm or cp.
import fs from 'node:fs';
import path from 'node:path';

const from = path.join('dist', 'win-unpacked-build', 'win-unpacked');
const to = path.join('dist', 'win-unpacked');

if (!fs.existsSync(from)) {
  console.error(`Packaged app not found: ${from}`);
  process.exit(1);
}
fs.rmSync(to, { recursive: true, force: true });
fs.cpSync(from, to, { recursive: true });
console.log(`Copied ${from} to ${to}`);
