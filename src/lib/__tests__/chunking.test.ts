import { describe, expect, it } from 'vitest';
import { CHARS_PER_TOKEN, CHUNK_TOKENS, chunkText, textHash } from '../chunking';

describe('chunkText', () => {
  it('returns nothing for empty input', () => {
    expect(chunkText('   \n ')).toEqual([]);
  });

  it('keeps short text as one chunk', () => {
    expect(chunkText('short note')).toEqual(['short note']);
  });

  it('splits long text near the token target instead of mid-word', () => {
    const paragraph = 'This is a sentence about local notes. '.repeat(60);
    const chunks = chunkText(paragraph);
    expect(chunks.length).toBeGreaterThan(1);
    const maxChars = CHUNK_TOKENS * CHARS_PER_TOKEN;
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(maxChars);
    // Boundary aware: pieces end on a sentence, not inside a word.
    for (const chunk of chunks.slice(0, -1)) expect(chunk.endsWith('.')).toBe(true);
  });

  it('overlaps consecutive chunks so context is not cut', () => {
    const text = Array.from({ length: 120 }, (_, i) => `line ${i} of the file with some words`).join('\n');
    const chunks = chunkText(text);
    expect(chunks.length).toBeGreaterThan(1);
    // The next chunk re-includes the tail of the previous one (~60 tokens).
    expect(chunks[1].slice(0, 300)).toContain(chunks[0].slice(-30));
  });
});

describe('textHash', () => {
  it('is stable and content sensitive', () => {
    expect(textHash('abc')).toBe(textHash('abc'));
    expect(textHash('abc')).not.toBe(textHash('abd'));
    expect(textHash('')).toContain(':0');
  });
});
