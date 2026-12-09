import { describe, expect, it } from 'vitest';
import { DELETED_FILE, discardStashed, insertRestored, loadStashed, stashChat, type StashIo } from '../deletedChats';

const chat = (id: string, title = `chat ${id}`) => ({ id, title, messages: [{ role: 'user', content: 'hi' }] });

function memoryIo(initial: Record<string, string> = {}, opts: { failWrite?: boolean; throwOnRemove?: boolean } = {}) {
  const files: Record<string, string> = { ...initial };
  const io: StashIo = {
    read: async (rel) => (rel in files ? files[rel] : null),
    write: async (rel, body) => {
      if (opts.failWrite) return false;
      files[rel] = body;
      return true;
    },
    remove: async (rel) => {
      if (opts.throwOnRemove) throw new Error('file is locked');
      delete files[rel];
      return true;
    },
  };
  return { files, io };
}

describe('chat delete stash', () => {
  it('stores the chat where Undo can read it back', async () => {
    const { files, io } = memoryIo();
    const conv = chat('7');

    expect(await stashChat(io, conv)).toBe(true);
    expect(Object.keys(files)).toEqual([DELETED_FILE]);
    expect(JSON.parse(files[DELETED_FILE])).toEqual(conv);
    expect(await loadStashed(io)).toEqual(conv);
  });

  it('reports a failed stash instead of losing the chat', async () => {
    const refused = memoryIo({}, { failWrite: true });
    expect(await stashChat(refused.io, chat('7'))).toBe(false);
    expect(refused.files).toEqual({});

    const throwing: StashIo = {
      read: async () => null,
      write: async () => { throw new Error('disk is full'); },
      remove: async () => true,
    };
    expect(await stashChat(throwing, chat('7'))).toBe(false);
  });

  it('offers nothing when the stash is missing, empty or malformed', async () => {
    expect(await loadStashed(memoryIo().io)).toBeNull();
    expect(await loadStashed(memoryIo({ [DELETED_FILE]: '' }).io)).toBeNull();
    expect(await loadStashed(memoryIo({ [DELETED_FILE]: '{"version":1,"conver' }).io)).toBeNull();
    expect(await loadStashed(memoryIo({ [DELETED_FILE]: '{}' }).io)).toBeNull();
    expect(await loadStashed(memoryIo({ [DELETED_FILE]: '{"id":"1"}' }).io)).toBeNull();
    expect(await loadStashed(memoryIo({ [DELETED_FILE]: '{"messages":[]}' }).io)).toBeNull();
  });

  it('clears the stash after a restore, even if the file cannot be removed', async () => {
    const { files, io } = memoryIo({ [DELETED_FILE]: '{"id":"1","messages":[]}' });
    await discardStashed(io);
    expect(files).toEqual({});

    const locked = memoryIo({ [DELETED_FILE]: '{}' }, { throwOnRemove: true });
    await expect(discardStashed(locked.io)).resolves.toBeUndefined();
  });
});

describe('restoring a deleted chat', () => {
  it('puts it back at the position it was deleted from', () => {
    const list = [chat('3'), chat('1')];
    expect(insertRestored(list, chat('2'), 1).map((c) => c.id)).toEqual(['3', '2', '1']);
    expect(insertRestored(list, chat('4'), 0).map((c) => c.id)).toEqual(['4', '3', '1']);
  });

  it('places a chat from a previous launch in the list order', () => {
    const list = [chat('3'), chat('1')];
    expect(insertRestored(list, chat('5')).map((c) => c.id)).toEqual(['5', '3', '1']);
    expect(insertRestored(list, chat('2')).map((c) => c.id)).toEqual(['3', '2', '1']);
  });

  it('never duplicates a chat that is already in the list', () => {
    const list = [chat('3'), chat('1')];
    expect(insertRestored(list, chat('3'))).toBe(list);
    expect(insertRestored(list, chat('3'), 0)).toBe(list);
  });

  it('does not reorder or mutate the existing list', () => {
    const list = [chat('3'), chat('1')];
    const before = list.map((c) => c.id);
    insertRestored(list, chat('5'));
    insertRestored(list, chat('2'), 1);
    expect(list.map((c) => c.id)).toEqual(before);
  });
});
