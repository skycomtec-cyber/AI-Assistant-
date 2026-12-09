import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verifyBackup, writeManifest } from './backup';
import { clearAllChats } from './clearChats';

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const chats = JSON.stringify({ version: 1, conversations: [{ id: '1', title: 'secret', messages: [] }] }, null, 2);

function workspace() {
  const dataRoot = tempDir('sky-clear-data-');
  const backupRoot = tempDir('sky-clear-backups-');
  const chat = path.join(dataRoot, 'chat');
  fs.mkdirSync(chat, { recursive: true });
  fs.writeFileSync(path.join(chat, 'conversations.json'), chats);
  fs.writeFileSync(path.join(chat, 'conversations.json.1'), chats);
  fs.writeFileSync(path.join(chat, 'conversations.json.2'), chats);
  fs.writeFileSync(path.join(chat, 'deleted.json'), chats);
  fs.mkdirSync(path.join(dataRoot, 'notes'));
  fs.writeFileSync(path.join(dataRoot, 'notes', 'todo.md'), '# keep me\n');

  const day = path.join(backupRoot, '2026-12-04');
  fs.mkdirSync(path.join(day, 'chat'), { recursive: true });
  fs.mkdirSync(path.join(day, 'notes'), { recursive: true });
  fs.writeFileSync(path.join(day, 'chat', 'conversations.json'), chats);
  fs.writeFileSync(path.join(day, 'notes', 'todo.md'), '# older\n');
  writeManifest(day);

  // A folder that carries no chat data is not a chat snapshot.
  const other = path.join(backupRoot, '2026-12-06');
  fs.mkdirSync(path.join(other, 'notes'), { recursive: true });
  fs.writeFileSync(path.join(other, 'notes', 'todo.md'), '# other\n');
  return { dataRoot, backupRoot };
}

describe('clearAllChats', () => {
  it('leaves no copy of a chat in the live folder, the stash or the backups', () => {
    const { dataRoot, backupRoot } = workspace();
    const result = clearAllChats({ dataRoot, backupRoot });
    expect(result).toEqual({ ok: true, removed: 1 });

    const live = JSON.parse(fs.readFileSync(path.join(dataRoot, 'chat', 'conversations.json'), 'utf8'));
    expect(live).toEqual({ version: 1, conversations: [] });
    expect(fs.readdirSync(path.join(dataRoot, 'chat'))).toEqual(['conversations.json']);

    expect(fs.existsSync(path.join(backupRoot, '2026-12-04', 'chat'))).toBe(false);
    expect(fs.readFileSync(path.join(backupRoot, '2026-12-04', 'notes', 'todo.md'), 'utf8')).toBe('# older\n');
    expect(fs.readFileSync(path.join(backupRoot, '2026-12-06', 'notes', 'todo.md'), 'utf8')).toBe('# other\n');
    // Nothing outside the chat folders is touched.
    expect(fs.readFileSync(path.join(dataRoot, 'notes', 'todo.md'), 'utf8')).toBe('# keep me\n');
  });

  it('leaves the backups verifying, with their chat files reported as cleared', () => {
    const { dataRoot, backupRoot } = workspace();
    const day = path.join(backupRoot, '2026-12-04');
    expect(verifyBackup(day).ok).toBe(true);

    clearAllChats({ dataRoot, backupRoot });
    expect(verifyBackup(day)).toMatchObject({ ok: true, missing: [], cleared: 1 });
  });

  it('still succeeds when no backups exist yet', () => {
    const dataRoot = tempDir('sky-clear-only-');
    fs.mkdirSync(path.join(dataRoot, 'chat'), { recursive: true });
    fs.writeFileSync(path.join(dataRoot, 'chat', 'conversations.json'), chats);
    const result = clearAllChats({ dataRoot, backupRoot: path.join(dataRoot, 'missing-backups') });
    expect(result).toEqual({ ok: true, removed: 0 });
    expect(JSON.parse(fs.readFileSync(path.join(dataRoot, 'chat', 'conversations.json'), 'utf8')).conversations).toEqual([]);
  });
});
