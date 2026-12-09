// Token-aware text chunking for the local knowledge index, kept dependency free
// so it can be unit tested without Electron or the settings store.

export const CHARS_PER_TOKEN = 4;
/** Target size of one passage (~350 tokens). */
export const CHUNK_TOKENS = 350;
/** Overlap between consecutive passages (~60 tokens). */
const CHUNK_OVERLAP_TOKENS = 60;

const CHUNK_SIZE = CHUNK_TOKENS * CHARS_PER_TOKEN;
const CHUNK_OVERLAP = CHUNK_OVERLAP_TOKENS * CHARS_PER_TOKEN;

/**
 * Fingerprint of what this chunker produces, stored in the index. A different
 * value means every stored passage is out of date, so the index re-chunks the
 * files it already knows about once instead of waiting for them to be edited.
 * Bump the suffix when the boundary rule changes, not just the sizes.
 */
export const CHUNKER_VERSION = `tokens-${CHUNK_TOKENS}-${CHUNK_OVERLAP_TOKENS}-v1`;

/** Finds a paragraph/line/sentence boundary near the end of the window. */
function boundaryCut(text: string, start: number, size: number): number {
  const target = Math.min(start + size, text.length);
  if (target >= text.length) return text.length;
  const from = start + Math.floor(size * 0.6);
  const window = text.slice(from, target);
  const newline = window.lastIndexOf('\n');
  if (newline >= 0) return from + newline + 1;
  const sentence = Math.max(window.lastIndexOf('. '), window.lastIndexOf('! '), window.lastIndexOf('? '));
  if (sentence >= 0) return from + sentence + 2;
  return target;
}

export function chunkText(text: string): string[] {
  const clean = text.replace(/\r\n/g, '\n').trim();
  if (!clean) return [];
  if (clean.length <= CHUNK_SIZE) return [clean];

  const chunks: string[] = [];
  let start = 0;
  while (start < clean.length) {
    const end = boundaryCut(clean, start, CHUNK_SIZE);
    const piece = clean.slice(start, end).trim();
    if (piece) chunks.push(piece);
    if (end >= clean.length) break;
    start = Math.max(start + 1, end - CHUNK_OVERLAP);
  }
  return chunks;
}

/** FNV-1a + length: cheap change detection for incremental re-indexing. */
export function textHash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16) + ':' + text.length;
}
