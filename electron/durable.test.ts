import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CHAT_REL, atomicWrite, isValidChatJson, readChatFile, saveChatFile } from './durable';

const dirs: string[] = [];
function tempRoot(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sky-chat-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const chats = (n: number) =>
  JSON.stringify({ version: 1, conversations: [{ id: String(n), title: `chat ${n}`, messages: [] }] }, null, 2);
const live = (root: string) => path.join(root, CHAT_REL);
const prev = (root: string) => `${live(root)}.1`;

describe('durable writes', () => {
  it('writes the file and leaves no temp file behind', () => {
    const root = tempRoot();
    atomicWrite(live(root), chats(1));
    expect(fs.readFileSync(live(root), 'utf8')).toBe(chats(1));
    expect(fs.readdirSync(path.join(root, 'chat'))).toEqual(['conversations.json']);
  });

  it('rejects chat payloads that would not load again', () => {
    expect(isValidChatJson(null)).toBe(false);
    expect(isValidChatJson('{"version":1,"conversations":')).toBe(false);
    expect(isValidChatJson(chats(1))).toBe(true);
  });
});

describe('chat persistence', () => {
  it('keeps the previous chats as a rotated copy', () => {
    const root = tempRoot();
    expect(saveChatFile(root, chats(1))).toBe(true);
    expect(saveChatFile(root, chats(2))).toBe(true);
    expect(fs.readFileSync(live(root), 'utf8')).toBe(chats(2));
    expect(fs.readFileSync(prev(root), 'utf8')).toBe(chats(1));
  });

  it('refuses a payload that could not be read back, leaving both files alone', () => {
    const root = tempRoot();
    saveChatFile(root, chats(1));
    saveChatFile(root, chats(2));
    expect(saveChatFile(root, '{"version":1,"conver')).toBe(false);
    expect(fs.readFileSync(live(root), 'utf8')).toBe(chats(2));
    expect(fs.readFileSync(prev(root), 'utf8')).toBe(chats(1));
  });

  it('reports the previous copy when the live file is damaged', () => {
    const root = tempRoot();
    saveChatFile(root, chats(1));
    saveChatFile(root, chats(2));
    fs.writeFileSync(live(root), '{"version":1,"conver'); // what a truncated write would leave
    expect(readChatFile(root)).toEqual({ body: chats(1), recovered: true });
  });

  it('never rotates damaged bytes over the last good copy', () => {
    const root = tempRoot();
    saveChatFile(root, chats(1));
    saveChatFile(root, chats(2));
    fs.writeFileSync(live(root), 'not json');
    saveChatFile(root, chats(3));
    expect(fs.readFileSync(prev(root), 'utf8')).toBe(chats(1));
    expect(JSON.parse(fs.readFileSync(live(root), 'utf8')).conversations[0].id).toBe('3');
  });

  it('reports nothing to read when no copy is usable', () => {
    const root = tempRoot();
    fs.mkdirSync(path.join(root, 'chat'), { recursive: true });
    fs.writeFileSync(live(root), 'not json');
    expect(readChatFile(root)).toEqual({ body: null, recovered: false });
  });
});
