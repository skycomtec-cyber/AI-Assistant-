// "Clear all chats" has to leave no copy of a chat anywhere: not in the live
// file, not in the rotated copies, not in the deleted-chat stash, and not in
// the backup folders. The knowledge index is refreshed by the caller.
import fs from 'node:fs';
import path from 'node:path';
import { atomicWrite } from './durable';

export type ClearResult = { ok: boolean; removed?: number; message?: string };

/** Rewrites the live chat file empty, deletes its rotated copies and the Undo
 *  stash, and drops chat data from each backup folder. `removed` counts the
 *  backup folders that held any. */
export function clearAllChats(opts: { dataRoot: string; backupRoot: string }): ClearResult {
  const { dataRoot, backupRoot } = opts;
  const chatDir = path.join(dataRoot, 'chat');
  try {
    atomicWrite(path.join(chatDir, 'conversations.json'), JSON.stringify({ version: 1, conversations: [] }, null, 2));
    // Rotated copies (older builds kept several) and the chat Undo waits on in
    // deleted.json are chat text too. rm with force ignores names that are not
    // there, so these need no existence checks.
    const rotated = fs.readdirSync(chatDir).filter((name) => /^conversations\.json\.\d+$/.test(name));
    for (const name of [...rotated, 'deleted.json']) fs.rmSync(path.join(chatDir, name), { force: true });

    let days: string[] = [];
    try {
      days = fs.readdirSync(backupRoot, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    } catch { /* no backups yet */ }
    let removed = 0;
    for (const day of days) {
      const dir = path.join(backupRoot, day);
      if (!fs.existsSync(path.join(dir, 'chat'))) continue;
      fs.rmSync(path.join(dir, 'chat'), { recursive: true, force: true });
      removed++;
    }
    // A backup whose chat data is gone still verifies: verifyBackup reports
    // those files as cleared rather than missing.
    return { ok: true, removed };
  } catch (e: any) {
    return { ok: false, message: e?.message ?? String(e) };
  }
}
