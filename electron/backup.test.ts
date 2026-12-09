import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BACKUP_KEEP, backupFolders, runBackup, verifyBackup } from './backup';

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
  const dataRoot = tempDir('sky-data-');
  const backupRoot = tempDir('sky-backups-');
  fs.mkdirSync(path.join(dataRoot, 'chat'), { recursive: true });
  fs.mkdirSync(path.join(dataRoot, 'notes'), { recursive: true });
  fs.writeFileSync(path.join(dataRoot, 'notes', 'todo.md'), '# one\n');
  return { dataRoot, backupRoot };
}

const day = (n: number) => new Date(Date.UTC(2026, 11, n)).toISOString().slice(0, 10);

describe('runBackup', () => {
  it('writes a verified snapshot of the data folder', () => {
    const { dataRoot, backupRoot } = workspace();
    const run = runBackup({ dataRoot, backupRoot, reason: 'launch', now: new Date(Date.UTC(2026, 11, 5, 9)) });
    expect(run).not.toBeNull();
    expect(path.basename(run!.dest)).toBe('2026-12-05');
    expect(fs.readFileSync(path.join(run!.dest, 'notes', 'todo.md'), 'utf8')).toBe('# one\n');
    expect(verifyBackup(run!.dest)).toMatchObject({ ok: true, missing: [], changed: [] });
    expect(run!.verified).toBeGreaterThan(0);
  });

  it('replaces an earlier snapshot from the same day with the current data', () => {
    const { dataRoot, backupRoot } = workspace();
    const at = new Date(Date.UTC(2026, 11, 5, 9));
    runBackup({ dataRoot, backupRoot, reason: 'launch', now: at });
    fs.writeFileSync(path.join(dataRoot, 'notes', 'todo.md'), '# two\n');
    const later = runBackup({ dataRoot, backupRoot, reason: 'scheduled', now: new Date(Date.UTC(2026, 11, 5, 15)) });
    expect(fs.readFileSync(path.join(later!.dest, 'notes', 'todo.md'), 'utf8')).toBe('# two\n');
    expect(fs.readdirSync(backupRoot)).toEqual(['2026-12-05']);
  });

  it(`keeps only the newest ${'BACKUP_KEEP'} day folders and leaves other folders alone`, () => {
    const { dataRoot, backupRoot } = workspace();
    for (let d = 1; d <= BACKUP_KEEP + 2; d++) {
      fs.mkdirSync(path.join(backupRoot, day(d)));
      fs.writeFileSync(path.join(backupRoot, day(d), 'old.txt'), 'old');
    }
    fs.mkdirSync(path.join(backupRoot, 'my own copy'));
    runBackup({ dataRoot, backupRoot, reason: 'launch', now: new Date(Date.UTC(2026, 11, 20, 9)) });
    const kept = backupFolders(backupRoot);
    expect(kept).toHaveLength(BACKUP_KEEP);
    expect(kept).toContain('2026-12-20');
    expect(kept).not.toContain(day(1));
    expect(kept).not.toContain(day(3));
    expect(fs.existsSync(path.join(backupRoot, 'my own copy'))).toBe(true);
  });

  it('logs a failure and keeps the previous snapshot when the copy cannot be made', () => {
    const { dataRoot, backupRoot } = workspace();
    const at = new Date(Date.UTC(2026, 11, 5, 9));
    runBackup({ dataRoot, backupRoot, reason: 'launch', now: at });
    const dest = path.join(backupRoot, '2026-12-05');
    fs.writeFileSync(path.join(dest, 'notes', 'todo.md'), '# one\n');

    fs.rmSync(dataRoot, { recursive: true, force: true }); // the copy must now fail
    const events: string[] = [];
    const result = runBackup({ dataRoot, backupRoot, reason: 'scheduled', now: at, log: (e, d) => events.push(`${e}: ${d}`) });
    expect(result).toBeNull();
    expect(events.some((e) => e.startsWith('backup-failed'))).toBe(true);
    expect(fs.readFileSync(path.join(dest, 'notes', 'todo.md'), 'utf8')).toBe('# one\n');
    expect(fs.existsSync(`${dest}.tmp`)).toBe(false);
  });
});

describe('verifyBackup', () => {
  it('reports a changed file', () => {
    const { dataRoot, backupRoot } = workspace();
    const run = runBackup({ dataRoot, backupRoot, reason: 'launch', now: new Date(Date.UTC(2026, 11, 5, 9)) })!;
    fs.writeFileSync(path.join(run.dest, 'notes', 'todo.md'), '# tampered\n');
    expect(verifyBackup(run.dest)).toMatchObject({ ok: false, changed: ['notes/todo.md'] });
  });

  it('treats chat files removed by "clear all chats" as cleared, not missing', () => {
    const { dataRoot, backupRoot } = workspace();
    fs.writeFileSync(path.join(dataRoot, 'chat', 'conversations.json'), '{"version":1,"conversations":[]}');
    const run = runBackup({ dataRoot, backupRoot, reason: 'launch', now: new Date(Date.UTC(2026, 11, 5, 9)) })!;
    fs.rmSync(path.join(run.dest, 'chat', 'conversations.json'));
    expect(verifyBackup(run.dest)).toMatchObject({ ok: true, cleared: 1, missing: [] });
  });

  it('says so when there is no manifest', () => {
    const empty = tempDir('sky-nomanifest-');
    const result = verifyBackup(empty);
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/no integrity manifest/);
  });
});
