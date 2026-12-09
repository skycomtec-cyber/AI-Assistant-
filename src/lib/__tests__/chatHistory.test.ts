import { describe, expect, it } from 'vitest';
import {
  estimateTokens,
  hasImagePart,
  IMAGE_OMITTED_NOTE,
  msgText,
  todayLine,
  trimHistory,
  withoutImages,
} from '../chatHistory';
import type { ChatMessage } from '../ai';

const image = { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } };

describe('msgText', () => {
  it('returns string content unchanged', () => {
    expect(msgText('hello')).toBe('hello');
  });
  it('joins text parts and ignores image parts', () => {
    expect(msgText([{ type: 'text', text: 'look' }, image])).toBe('look');
  });
  it('handles empty and odd content', () => {
    expect(msgText(undefined)).toBe('');
    expect(msgText([image])).toBe('');
  });
});

describe('hasImagePart', () => {
  it('detects image parts in arrays only', () => {
    expect(hasImagePart([image])).toBe(true);
    expect(hasImagePart('text')).toBe(false);
    expect(hasImagePart([{ type: 'text', text: 'x' }])).toBe(false);
  });
});

describe('withoutImages', () => {
  it('replaces an image with the omission note and keeps the text', () => {
    const out = withoutImages([{ role: 'user', content: [{ type: 'text', text: 'describe' }, image] }]);
    expect(out[0].content).toBe(`describe\n\n${IMAGE_OMITTED_NOTE}`);
  });

  it('keeps image-only messages as just the note', () => {
    const out = withoutImages([{ role: 'user', content: [image] }]);
    expect(out[0].content).toBe(IMAGE_OMITTED_NOTE);
  });

  it('leaves text-only messages untouched (same object)', () => {
    const msgs: ChatMessage[] = [{ role: 'user', content: 'hi' }];
    expect(withoutImages(msgs)[0]).toBe(msgs[0]);
  });

  it('is idempotent', () => {
    const once = withoutImages([{ role: 'user', content: [image] }]);
    expect(withoutImages(once).map((m) => m.content)).toEqual([IMAGE_OMITTED_NOTE]);
  });
});

describe('todayLine', () => {
  it('names the weekday, date and local time', () => {
    const line = todayLine(new Date(2026, 11, 5, 14, 32));
    expect(line).toContain('Saturday 5 December 2026');
    expect(line).toContain('14:32');
    expect(line).toContain('web_search');
    expect(line).toContain('no real-time access');
  });
});

describe('estimateTokens', () => {
  it('returns 0 for empty input and grows with length', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('abcd')).toBe(1);
    expect(estimateTokens('a'.repeat(400))).toBe(100);
    expect(estimateTokens({ role: 'user', content: 'abcd' })).toBeGreaterThan(0);
  });
});

describe('trimHistory', () => {
  it('leaves short histories alone', () => {
    const msgs: ChatMessage[] = [
      { role: 'system', content: 'rules' },
      { role: 'user', content: 'hi' },
    ];
    const r = trimHistory(msgs, 10000);
    expect(r.trimmed).toBe(false);
    expect(r.messages).toBe(msgs);
  });

  it('keeps the system prompt and the newest messages when over budget', () => {
    const big = 'x'.repeat(4000); // ~1000 tokens each
    const msgs: ChatMessage[] = [
      { role: 'system', content: 'rules' },
      ...Array.from({ length: 10 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `${i}:${big}` } as ChatMessage)),
    ];
    const r = trimHistory(msgs, 2500);
    expect(r.trimmed).toBe(true);
    expect(r.messages[0].content).toBe('rules');
    expect(r.messages.at(-1)?.content).toContain('9:');
    expect(r.dropped).toBeGreaterThan(0);
  });

  it('never starts the kept window with an orphan tool message', () => {
    const msgs: ChatMessage[] = [
      { role: 'user', content: 'x'.repeat(4000) },
      { role: 'tool', tool_call_id: 'a', content: 'result' },
      { role: 'assistant', content: 'ok' },
    ];
    const r = trimHistory(msgs, 1200, { keepLast: 1 });
    expect(r.messages.some((m) => m.role === 'tool' && r.messages[0] === m)).toBe(false);
  });
});
