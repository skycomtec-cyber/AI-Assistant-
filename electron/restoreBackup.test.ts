import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeManifest } from './backup';
import { restoreBackup } from './restoreBackup';

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function workspace() {
  const dataRoot = tempDir('sky-restore-data-');
  const backupRoot = tempDir('sky-restore-backups-');
  const day = path.join(backupRoot, '2026-12-04');
  fs.mkdirSync(path.join(day, 'chat'), { recursive: true });
  fs.mkdirSync(path.join(day, 'notes'), { recursive: true });
  fs.writeFileSync(path.join(day, 'chat', 'conversations.json'), '{"version":1,"conversations":[]}');
  fs.writeFileSync(path.join(day, 'notes', 'todo.md'), '# from backup\n');
  writeManifest(day);

  fs.mkdirSync(path.join(dataRoot, 'notes'), { recursive: true });
  fs.writeFileSync(path.join(dataRoot, 'notes', 'todo.md'), '# newer, unsaved\n');
  fs.writeFileSync(path.join(dataRoot, 'notes', 'keep.md'), '# only here\n');
  return { dataRoot, backupRoot, day };
}

describe('restoreBackup', () => {
  it('copies the backup over the data folder and leaves newer local files alone', () => {
    const { dataRoot, backupRoot, day } = workspace();
    expect(restoreBackup({ backupDir: day, dataRoot, backupRoot })).toBe(true);
    expect(fs.readFileSync(path.join(dataRoot, 'notes', 'todo.md'), 'utf8')).toBe('# from backup\n');
    expect(fs.readFileSync(path.join(dataRoot, 'notes', 'keep.md'), 'utf8')).toBe('# only here\n');
    expect(fs.readFileSync(path.join(dataRoot, 'chat', 'conversations.json'), 'utf8')).toContain('conversations');
  });

  it('does not copy the backup manifest into the data folder', () => {
    const { dataRoot, backupRoot, day } = workspace();
    restoreBackup({ backupDir: day, dataRoot, backupRoot });
    expect(fs.existsSync(path.join(dataRoot, 'backup-manifest.json'))).toBe(false);
  });

  it('refuses a folder outside the backup root', () => {
    const { dataRoot, backupRoot } = workspace();
    const outside = tempDir('sky-restore-outside-');
    fs.mkdirSync(path.join(outside, 'notes'), { recursive: true });
    fs.writeFileSync(path.join(outside, 'notes', 'todo.md'), '# hostile\n');

    expect(restoreBackup({ backupDir: outside, dataRoot, backupRoot })).toBe(false);
    expect(restoreBackup({ backupDir: path.join(backupRoot, '..', 'elsewhere'), dataRoot, backupRoot })).toBe(false);
    expect(fs.readFileSync(path.join(dataRoot, 'notes', 'todo.md'), 'utf8')).toBe('# newer, unsaved\n');
  });

  it('refuses the backup root itself and a folder that does not exist', () => {
    const { dataRoot, backupRoot } = workspace();
    expect(restoreBackup({ backupDir: backupRoot, dataRoot, backupRoot })).toBe(false);
    expect(restoreBackup({ backupDir: path.join(backupRoot, '2026-01-01'), dataRoot, backupRoot })).toBe(false);
  });
});
