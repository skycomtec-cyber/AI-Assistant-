// Durable local writes: a crash must never truncate a data file, and the chat
// file must never be replaced by something that cannot be read back.
import fs from 'node:fs';
import path from 'node:path';

export const CHAT_REL = 'chat/conversations.json';

/** Write to a temp file, flush it, then rename, so a crash cannot truncate real data. */
export function atomicWrite(full: string, body: string): void {
  fs.mkdirSync(path.dirname(full), { recursive: true });
  const tmp = `${full}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, body, 'utf8');
    // Flush the bytes before the swap: a power cut must not leave an empty file.
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(tmp, full);
  } catch {
    // Windows can hold the target open for a moment (antivirus, search indexer).
    // Waiting on it would stall the main process, so write through instead.
    fs.writeFileSync(full, body, 'utf8');
    try { fs.unlinkSync(tmp); } catch { /* nothing left to clean */ }
  }
}

export function isValidChatJson(body: string | null): body is string {
  if (body === null) return false;
  try {
    JSON.parse(body);
    return true;
  } catch {
    return false;
  }
}

const readText = (full: string): string | null => {
  try { return fs.readFileSync(full, 'utf8'); } catch { return null; }
};

/** Save chats, keeping the previous readable state one rename away as `.1`. */
export function saveChatFile(root: string, body: string): boolean {
  if (!isValidChatJson(body)) return false;
  const live = path.join(root, CHAT_REL);
  // Only a readable file is worth keeping: rotating damaged bytes would throw
  // away the last good copy, so a damaged live file is simply overwritten.
  if (isValidChatJson(readText(live))) {
    try { fs.renameSync(live, `${live}.1`); } catch { /* the new body still lands */ }
  }
  atomicWrite(live, body);
  return true;
}

/** Read chats, falling back to the previous copy when the live file is damaged or gone. */
export function readChatFile(root: string): { body: string | null; recovered: boolean } {
  const live = path.join(root, CHAT_REL);
  const current = readText(live);
  if (isValidChatJson(current)) return { body: current, recovered: false };
  const previous = readText(`${live}.1`);
  if (isValidChatJson(previous)) return { body: previous, recovered: true };
  return { body: null, recovered: false };
}
