// A deleted chat is moved to chat/deleted.json before it leaves the list, so the
// delete is undoable. Kept apart from the React component so the ordering and
// recovery rules can be tested without a browser.
export const DELETED_FILE = 'chat/deleted.json';

export type StashIo = {
  read: (rel: string) => Promise<string | null>;
  write: (rel: string, body: string) => Promise<boolean>;
  remove: (rel: string) => Promise<boolean>;
};

export type Restorable = { id: string; messages: unknown[] };

/** Stores the chat for Undo. False means it is not saved anywhere, so the caller
 *  must leave it in the list instead of deleting it. */
export async function stashChat(io: StashIo, conversation: Restorable): Promise<boolean> {
  try {
    return await io.write(DELETED_FILE, JSON.stringify(conversation, null, 2));
  } catch {
    return false;
  }
}

/** The stashed chat, or null when there is nothing usable to restore. */
export async function loadStashed<T extends Restorable>(io: StashIo): Promise<T | null> {
  try {
    const raw = await io.read(DELETED_FILE);
    if (!raw) return null;
    const conv = JSON.parse(raw);
    if (!conv?.id || !Array.isArray(conv.messages)) return null;
    return conv as T;
  } catch {
    return null;
  }
}

export async function discardStashed(io: StashIo): Promise<void> {
  try {
    await io.remove(DELETED_FILE);
  } catch {
    // A leftover file is harmless: the next delete overwrites it.
  }
}

/** Puts a restored chat back, at `index` when its old position is known, else in
 *  the list's usual newest-first order. Never duplicates an existing chat. */
export function insertRestored<T extends { id: string }>(list: T[], conv: T, index?: number): T[] {
  if (list.some((c) => c.id === conv.id)) return list;
  const next = [...list];
  next.splice(index ?? next.length, 0, conv);
  return index === undefined ? next.sort((a, b) => Number(b.id) - Number(a.id)) : next;
}
