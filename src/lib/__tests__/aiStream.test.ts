import { describe, expect, it } from 'vitest';
import { decodeSseFrame, takeSseFrames, readTextToolCall, looksLikeTextToolCall } from '../ai';

const NAMES = ['web_search', 'read_note'];

describe('takeSseFrames', () => {
  it('returns complete lines and keeps the partial tail', () => {
    const { frames, rest } = takeSseFrames('', 'data: {"a":1}\ndata: {"b"');
    expect(frames).toEqual(['data: {"a":1}']);
    expect(rest).toBe('data: {"b"');
  });

  it('stitches a split frame together across chunks', () => {
    const first = takeSseFrames('', 'data: {"content":"he');
    const second = takeSseFrames(first.rest, 'llo"}\n');
    expect(second.frames).toEqual(['data: {"content":"hello"}']);
  });
});

describe('decodeSseFrame', () => {
  it('decodes data frames', () => {
    expect(decodeSseFrame('data: {"choices":[]}')).toEqual({ kind: 'data', json: { choices: [] } });
  });

  it('recognises the terminator', () => {
    expect(decodeSseFrame('data: [DONE]')).toEqual({ kind: 'done' });
  });

  it('skips keepalives and comments', () => {
    expect(decodeSseFrame(': ping')).toEqual({ kind: 'skip' });
    expect(decodeSseFrame('data: ')).toEqual({ kind: 'skip' });
    expect(decodeSseFrame('event: message')).toEqual({ kind: 'skip' });
  });

  it('surfaces provider error frames instead of ignoring them', () => {
    expect(decodeSseFrame('data: {"error":{"message":"model overloaded"}}')).toEqual({
      kind: 'error',
      message: 'model overloaded',
    });
  });

  it('ignores malformed JSON', () => {
    expect(decodeSseFrame('data: {not json')).toEqual({ kind: 'skip' });
  });
});

describe('readTextToolCall', () => {
  it('reads a call the model wrote out as text', () => {
    expect(readTextToolCall('{"name":"web_search","parameters":{"query":"news today"}}', NAMES)).toEqual({
      name: 'web_search',
      args: { query: 'news today' },
    });
  });

  it('recovers the call when the model mistypes a key', () => {
    // Seen from llama3.2: a doubled quote makes the JSON invalid.
    expect(readTextToolCall('{"name":"web_search",""parameters":{"query":"news today"}}', NAMES)).toEqual({
      name: 'web_search',
      args: { query: 'news today' },
    });
  });

  it('unwraps a fenced call and stringified arguments', () => {
    expect(readTextToolCall('```json\n{"name":"read_note","arguments":"{\\"path\\":\\"notes/a.md\\"}"}\n```', NAMES)).toEqual({
      name: 'read_note',
      args: { path: 'notes/a.md' },
    });
  });

  it('leaves a normal answer that quotes JSON alone', () => {
    const answer = 'Here is an example of the call shape you asked about:\n\n```json\n{"name":"web_search","parameters":{"query":"x"}}\n```\n\nSwap the query for your own search terms.';
    expect(readTextToolCall(answer, NAMES)).toBeNull();
  });

  it('ignores names that are not tools', () => {
    expect(readTextToolCall('{"name":"send_email","parameters":{}}', NAMES)).toBeNull();
  });
});

describe('looksLikeTextToolCall', () => {
  it('flags a call the model never finished or could not run', () => {
    expect(looksLikeTextToolCall('{"name":"web_search","param', NAMES)).toBe(true);
  });

  it('does not flag prose', () => {
    expect(looksLikeTextToolCall('I searched the web and found three articles.', NAMES)).toBe(false);
  });
});
