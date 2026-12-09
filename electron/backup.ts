// Backups: snapshot the data folder, check the copy against the source it came
// from, then replace today's snapshot and prune the oldest day folders.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const BACKUP_KEEP = 7;
const BACKUP_DAY = /^\d{4}-\d{2}-\d{2}$/;

export type VerifyResult = {
  ok: boolean;
  checked: number;
  cleared: number;
  missing: string[];
  changed: string[];
  message?: string;
};

/** Hashes every readable file under `root`, keyed by its path relative to `root`. */
export function hashTree(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  function walk(dir: string, rel: string) {
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) { walk(full, r); continue; }
      try {
        if (e.name === 'backup-manifest.json') continue;
        const stat = fs.statSync(full);
        if (stat.size > 10 * 1024 * 1024) continue;
        files[r] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex');
      } catch { /* skip unreadable files */ }
    }
  }
  walk(root, '');
  return files;
}

export function writeManifest(dest: string, files: Record<string, string> = hashTree(dest)): void {
  const manifest = { createdAt: new Date().toISOString(), files };
  fs.writeFileSync(path.join(dest, 'backup-manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
}

/** Compares a backup folder against the hashes its manifest recorded. */
export function verifyBackup(dir: string): VerifyResult {
  let manifest: any;
  try { manifest = JSON.parse(fs.readFileSync(path.join(dir, 'backup-manifest.json'), 'utf8')); }
  catch {
    return {
      ok: false, checked: 0, cleared: 0, missing: [], changed: [],
      message: 'This backup has no integrity manifest (made by an older version).',
    };
  }
  const actual = hashTree(dir);
  const expected: Record<string, string> = manifest.files ?? {};
  // "Clear all chats" deliberately removes chat files from backups, so a chat
  // file the manifest still lists (older backups) is not corruption.
  const clearedOnPurpose = (f: string) => /^chat\/(conversations\.json(\.[0-9]+)?|deleted\.json)$/.test(f);
  const gone = Object.keys(expected).filter((f) => !(f in actual));
  const missing = gone.filter((f) => !clearedOnPurpose(f));
  const cleared = gone.filter(clearedOnPurpose);
  const changed = Object.keys(expected).filter((f) => f in actual && actual[f] !== expected[f]);
  return {
    ok: missing.length === 0 && changed.length === 0,
    checked: Object.keys(expected).length - cleared.length,
    cleared: cleared.length,
    missing,
    changed,
  };
}

/** Day folders this app created, oldest first. Other folders are left alone. */
export function backupFolders(backupRoot: string): string[] {
  try {
    return fs.readdirSync(backupRoot, { withFileTypes: true })
      .filter((e) => e.isDirectory() && BACKUP_DAY.test(e.name))
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

/** Snapshots `dataRoot` into `<backupRoot>/<day>`, verified, keeping BACKUP_KEEP
 *  days. A copy that fails its check is discarded, so the previous snapshot of
 *  that day survives instead of being replaced by something unreadable. */
export function runBackup(opts: {
  dataRoot: string;
  backupRoot: string;
  reason: string;
  log?: (event: string, detail: string) => void;
  now?: Date;
}): { verified: number; dest: string } | null {
  const { dataRoot, backupRoot, reason, log } = opts;
  const dest = path.join(backupRoot, (opts.now ?? new Date()).toISOString().slice(0, 10));
  const tmp = `${dest}.tmp`;
  try {
    fs.mkdirSync(backupRoot, { recursive: true });
    fs.rmSync(tmp, { recursive: true, force: true });
    // Hash the source before copying, so the check compares the copy with the
    // data it came from rather than only with itself.
    const expected = hashTree(dataRoot);
    fs.cpSync(dataRoot, tmp, { recursive: true });
    writeManifest(tmp, expected);
    let check = verifyBackup(tmp);
    if (!check.ok) {
      // Chats and logs can move while the copy runs; refresh just those files.
      for (const rel of [...check.missing, ...check.changed]) {
        const from = path.join(dataRoot, rel);
        const to = path.join(tmp, rel);
        if (!fs.existsSync(from)) continue;
        try {
          fs.mkdirSync(path.dirname(to), { recursive: true });
          fs.copyFileSync(from, to);
        } catch { /* the second check reports whatever is still wrong */ }
      }
      writeManifest(tmp);
      check = verifyBackup(tmp);
    }
    if (!check.ok) {
      log?.('backup-failed', `${reason}: ${check.missing.length} missing, ${check.changed.length} changed`);
      fs.rmSync(tmp, { recursive: true, force: true });
      return null;
    }
    fs.rmSync(dest, { recursive: true, force: true });
    fs.renameSync(tmp, dest);
    log?.('backup', `${reason}: ${check.checked} files verified`);
    for (const name of backupFolders(backupRoot).slice(0, -BACKUP_KEEP)) {
      fs.rmSync(path.join(backupRoot, name), { recursive: true, force: true });
    }
    return { verified: check.checked, dest };
  } catch (e: any) {
    log?.('backup-failed', `${reason}: ${e?.message ?? String(e)}`);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* nothing to clean */ }
    return null;
  }
}
