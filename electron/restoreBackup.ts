// Restoring a backup copies its top-level entries over the data folder. Only a
// real folder inside the backup root is accepted, so a bad path cannot be used
// to copy something else over the user's data.
import fs from 'node:fs';
import path from 'node:path';

export function restoreBackup(opts: { backupDir: string; dataRoot: string; backupRoot: string }): boolean {
  const base = path.resolve(opts.backupRoot);
  const resolved = path.resolve(opts.backupDir);
  if (!resolved.startsWith(base + path.sep)) return false;
  try {
    for (const entry of fs.readdirSync(resolved)) {
      if (entry === 'backup-manifest.json') continue;
      fs.cpSync(path.join(resolved, entry), path.join(opts.dataRoot, entry), { recursive: true, force: true });
    }
    return true;
  } catch {
    return false;
  }
}
