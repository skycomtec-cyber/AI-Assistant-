import type { ChatMessage } from './ai';
import { CHARS_PER_TOKEN } from './chunking';

export const IMAGE_OMITTED_NOTE = '[image omitted: this model cannot view images]';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * The date a request is sent on. The model's training data ends in the past, so
 * without this line it cannot tell what "today" is and says it found no news of
 * the day instead of searching under the right date.
 */
export function todayLine(now: Date): string {
  const date = `${WEEKDAYS[now.getDay()]} ${now.getDate()} ${MONTHS[now.getMonth()]} ${now.getFullYear()}`;
  const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  return (
    `Today is ${date}, ${time} on the user's computer. Your training data ends before this date, ` +
    `so treat this as the current date. You do have web access through the web_search tool: for news, ` +
    `prices or anything that changes, call it with a few keywords and answer from the results, which ` +
    `carry their own source and date. Never answer that you have no real-time access or cannot browse; ` +
    `search instead, and if the search fails, give the exact error.`
  );
}

export function msgText(content: any): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.filter((p) => p?.type === 'text').map((p) => p.text).join('\n');
  }
  return '';
}

export function hasImagePart(content: any): boolean {
  return Array.isArray(content) && content.some((p: any) => p?.type === 'image_url');
}

/**
 * Replaces image parts with a text note so a text-only model never receives
 * them again. The note is persisted, which is what makes the fallback stick.
 */
export function withoutImages(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((m) => {
    if (!hasImagePart(m.content)) return m;
    const text = msgText(m.content);
    return { ...m, content: text ? `${text}\n\n${IMAGE_OMITTED_NOTE}` : IMAGE_OMITTED_NOTE };
  });
}

/** Rough token count: ~4 characters per token plus per-message overhead. */
export function estimateTokens(value: unknown): number {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  return text ? Math.ceil(text.length / CHARS_PER_TOKEN) : 0;
}

function messageTokens(message: ChatMessage): number {
  return estimateTokens(message.content) + estimateTokens(message.tool_calls ?? '') + 4;
}

export type TrimResult = {
  messages: ChatMessage[];
  trimmed: boolean;
  dropped: number;
  tokens: number;
};

/**
 * Keeps the newest messages that fit a token budget. System messages stay.
 * Leading orphan `tool` messages are dropped so the request stays valid.
 */
export function trimHistory(
  messages: ChatMessage[],
  maxTokens: number,
  opts: { keepLast?: number } = {},
): TrimResult {
  const budget = Math.max(1000, Math.floor(maxTokens));
  const keepLast = Math.max(1, opts.keepLast ?? 2);
  const tokens = messages.reduce((n, m) => n + messageTokens(m), 0);
  if (tokens <= budget) return { messages, trimmed: false, dropped: 0, tokens };

  const system = messages.filter((m) => m.role === 'system');
  const rest = messages.filter((m) => m.role !== 'system');
  const systemTokens = system.reduce((n, m) => n + messageTokens(m), 0);

  const kept: ChatMessage[] = [];
  let used = systemTokens;
  for (let i = rest.length - 1; i >= 0; i--) {
    const size = messageTokens(rest[i]);
    if (kept.length >= keepLast && used + size > budget) break;
    kept.unshift(rest[i]);
    used += size;
  }
  while (kept.length && kept[0].role === 'tool') kept.shift();

  return {
    messages: [...system, ...kept],
    trimmed: true,
    dropped: rest.length - kept.length,
    tokens: used,
  };
}
