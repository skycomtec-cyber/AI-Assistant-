import { AiErrorInfo, classifyHttpError, classifyThrownError, describeAiError } from './aiError';

/** One article a live-searched reply was built from, shown under that reply. */
export type Source = { title: string; url: string; date?: string };

export type ChatMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: any;
  tool_call_id?: string;
  tool_calls?: any[];
  sources?: Source[];
};

/** Error type carrying the classification so the UI can react (e.g. images). */
export class AiRequestError extends Error {
  kind: AiErrorInfo['kind'];
  status: number;
  retryable: boolean;
  detail: string;

  constructor(info: AiErrorInfo, detail = '') {
    super(describeAiError(info));
    this.name = 'AiRequestError';
    this.kind = info.kind;
    this.status = info.status;
    this.retryable = info.retryable;
    this.detail = detail.slice(0, 2000);
  }
}

export const DEFAULT_TIMEOUT_MS = 120_000;
export const MAX_ATTEMPTS = 3;

/** How long a local Ollama model stays in memory after a request. Ollama's own
 *  default is five minutes, so a pause makes the next reply wait while the model
 *  loads again. The Settings page changes this value. */
export const DEFAULT_OLLAMA_KEEP_ALIVE = '45m';

/** Ollama's own default stays for a short time, so a pause ends with a slow
 *  reply. Ollama reads values such as 45m, 2h or -1 (stay loaded). */
let keepAlive = DEFAULT_OLLAMA_KEEP_ALIVE;

/** Sets the stay used by the warm-up and by every chat request. */
export function setOllamaKeepAlive(value: string): void {
  keepAlive = value.trim() || DEFAULT_OLLAMA_KEEP_ALIVE;
}

/** The local Ollama setup this app offers. Settings and the chat error notice
 *  use the same values, so the one-click fix always lands on a working preset. */
export const OLLAMA_PRESET = { baseUrl: 'http://localhost:11434/v1', model: 'qwen3.5:4b' } as const;

/** The root address of a local Ollama server, or null for any other provider.
 *  The settings hold the OpenAI-compatible address, which ends in /v1. */
export function ollamaRoot(baseUrl: string): string | null {
  try {
    const u = new URL(baseUrl);
    const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
    if (!local || u.port !== '11434') return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** Loads a local model into memory at start, so the first reply does not wait
 *  for the load. Only Ollama counts: its native endpoint takes the keep-alive
 *  time. Other providers, and a server that is not running, are ignored. */
export async function warmUpModel(baseUrl: string, model: string): Promise<void> {
  const root = ollamaRoot(baseUrl);
  if (!root || !model.trim()) return;
  try {
    await fetch(`${root}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: model.trim(), prompt: '', stream: false, keep_alive: keepAlive }),
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    /* stopped server or a slow load: the first reply then waits for the load */
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
    const timer = setTimeout(() => { cleanup(); resolve(); }, ms);
    const onAbort = () => { cleanup(); reject(new DOMException('Aborted', 'AbortError')); };
    const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); };
    signal?.addEventListener('abort', onAbort);
  });
}

function backoffMs(attempt: number): number {
  // 600ms, 1.8s, plus jitter so parallel clients do not retry in lockstep.
  return 600 * Math.pow(3, attempt - 1) + Math.floor(Math.random() * 250);
}

/**
 * POST /chat/completions with a timeout and bounded retries for 429/5xx and
 * transport failures. The timeout covers the response headers; streaming bodies
 * are read after it is cleared.
 */
async function postChat(
  baseUrl: string,
  apiKey: string,
  body: any,
  signal?: AbortSignal,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  onRetry?: (info: AiErrorInfo, attempt: number) => void,
): Promise<Response> {
  const url = baseUrl.replace(/\/$/, '') + '/chat/completions';
  // A chat turn would otherwise reset the model's stay to Ollama's five minutes.
  const sent = ollamaRoot(baseUrl) ? { ...body, keep_alive: keepAlive } : body;
  let lastInfo: AiErrorInfo = { kind: 'unknown', status: 0, retryable: false };
  let lastDetail = '';

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const ac = new AbortController();
    const onOuterAbort = () => ac.abort();
    signal?.addEventListener('abort', onOuterAbort);
    const timer = setTimeout(() => ac.abort(), Math.max(1000, timeoutMs));
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify(sent),
        signal: ac.signal,
      });
      if (res.ok) return res;

      const detail = (await res.text()).slice(0, 2000);
      lastInfo = classifyHttpError(res.status, detail);
      lastDetail = detail;
      if (lastInfo.retryable && attempt < MAX_ATTEMPTS) {
        onRetry?.(lastInfo, attempt);
        await sleep(backoffMs(attempt), signal);
        continue;
      }
      throw new AiRequestError(lastInfo, detail);
    } catch (e: any) {
      if (e instanceof AiRequestError) throw e;
      if (signal?.aborted) throw e;
      lastInfo = classifyThrownError(e);
      lastDetail = String(e?.message ?? e);
      // Our own timeout aborts with AbortError; treat it as retryable timeout.
      if (lastInfo.kind === 'timeout' || lastInfo.kind === 'network') {
        lastInfo = { ...lastInfo, retryable: true };
      }
      if (lastInfo.retryable && attempt < MAX_ATTEMPTS) {
        onRetry?.(lastInfo, attempt);
        await sleep(backoffMs(attempt), signal);
        continue;
      }
      throw new AiRequestError(lastInfo, lastDetail);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onOuterAbort);
    }
  }
  throw new AiRequestError(lastInfo, lastDetail);
}

// ---------- SSE parsing (pure, unit tested) ----------

export type SseFrame = { kind: 'data'; json: any } | { kind: 'done' } | { kind: 'error'; message: string } | { kind: 'skip' };

/** Splits a streaming buffer into complete lines, returning the remainder. */
export function takeSseFrames(buffer: string, chunk: string): { frames: string[]; rest: string } {
  const lines = (buffer + chunk).split('\n');
  const rest = lines.pop() ?? '';
  return { frames: lines, rest };
}

export function decodeSseFrame(frame: string): SseFrame {
  const line = frame.trim();
  if (!line.startsWith('data:')) return { kind: 'skip' };
  const payload = line.slice(5).trim();
  if (!payload) return { kind: 'skip' };
  if (payload === '[DONE]') return { kind: 'done' };
  let json: any;
  try {
    json = JSON.parse(payload);
  } catch {
    return { kind: 'skip' };
  }
  if (json?.error) {
    const message = typeof json.error === 'string' ? json.error : (json.error?.message ?? 'Provider stream error');
    return { kind: 'error', message: String(message) };
  }
  return { kind: 'data', json };
}

function streamErrorFrame(message: string): AiRequestError {
  return new AiRequestError(classifyHttpError(0, message), message);
}

export type StreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'done'; message: any };

/** Stream a chat completion while accumulating tool calls. */
export async function* streamChatWithTools(
  baseUrl: string,
  apiKey: string,
  model: string,
  messages: any[],
  tools?: any[],
  signal?: AbortSignal,
  onUsage?: (u: { prompt_tokens?: number; completion_tokens?: number }) => void,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): AsyncGenerator<StreamEvent> {
  const body: any = { model, messages, stream: true };
  if (tools && tools.length) body.tools = tools;
  const res = await postChat(baseUrl, apiKey, body, signal, timeoutMs);
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let content = '';
  const calls: any[] = [];

  const handle = (json: any) => {
    if (json?.usage) onUsage?.(json.usage);
    const choice = json?.choices?.[0];
    if (!choice) return;
    const delta = choice.delta ?? {};
    if (typeof delta.content === 'string' && delta.content) content += delta.content;
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = typeof tc.index === 'number' ? tc.index : calls.length;
        if (!calls[idx]) calls[idx] = { id: '', type: 'function', function: { name: '', arguments: '' } };
        if (tc.id) calls[idx].id = tc.id;
        if (tc.function?.name) calls[idx].function.name += tc.function.name;
        if (tc.function?.arguments) calls[idx].function.arguments += tc.function.arguments;
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const parsed = takeSseFrames(buf, dec.decode(value, { stream: true }));
    buf = parsed.rest;
    for (const raw of parsed.frames) {
      const frame = decodeSseFrame(raw);
      if (frame.kind === 'done') continue;
      if (frame.kind === 'error') throw streamErrorFrame(frame.message);
      if (frame.kind !== 'data') continue;
      const before = content.length;
      handle(frame.json);
      if (content.length > before) yield { type: 'delta', text: content.slice(before) };
    }
  }

  const toolCalls = calls.filter((c) => c && (c.function?.name || c.function?.arguments));
  yield {
    type: 'done',
    message: { role: 'assistant', content, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) },
  };
}

export async function chatCompletion(
  baseUrl: string,
  apiKey: string,
  model: string,
  messages: any[],
  tools?: any[],
  signal?: AbortSignal,
  onUsage?: (u: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number }) => void,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<any> {
  const body: any = { model, messages, stream: false };
  if (tools && tools.length) body.tools = tools;
  const res = await postChat(baseUrl, apiKey, body, signal, timeoutMs);
  const j = await res.json();
  if (j?.usage) onUsage?.(j.usage);
  const message = j?.choices?.[0]?.message;
  if (!message) throw new AiRequestError({ kind: 'server', status: 0, retryable: false }, 'Empty completion');
  return message;
}

/**
 * A properly wired model returns tool calls in `tool_calls`. Small local models
 * (llama3.2 3B on Ollama) sometimes write the call out as the reply instead:
 * `{"name":"web_search","parameters":{"query":"news"}}`. These read that
 * shape back so the call can still run and the JSON never reaches the user.
 */

/** The first balanced {...} in `text`, ignoring braces inside strings. */
function firstJsonObject(text: string): string | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; continue; }
    if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

/** The call's arguments, from whichever key the model used, as an object. */
function argsOf(obj: any): any {
  const raw =
    obj?.parameters ?? obj?.function?.parameters ?? obj?.arguments ?? obj?.function?.arguments ?? obj?.args ?? obj?.input ?? {};
  let args = raw;
  if (typeof raw === 'string') {
    try { args = JSON.parse(raw); } catch { args = {}; }
  }
  return args && typeof args === 'object' && !Array.isArray(args) ? args : {};
}

/**
 * The tool call the reply was meant to be, or null when the reply is a normal
 * answer. Only a known tool counts, and the call has to be essentially the whole
 * reply, so an answer that merely quotes some JSON is left alone.
 */
export function readTextToolCall(content: string, names: string[]): { name: string; args: any } | null {
  if (!content || !names.length) return null;
  const clean = (s: string) => s.replace(/```(?:json)?/gi, '').trim();
  const start = content.indexOf('{');
  if (start < 0) return null;
  const leading = clean(content.slice(0, start));

  const raw = firstJsonObject(content);
  let obj: any = null;
  if (raw) { try { obj = JSON.parse(raw); } catch { obj = null; } }
  if (obj) {
    // Anything more than a stray lead-in means this is prose that quotes JSON.
    if (leading.length + clean(content.slice(start + raw!.length)).length > 80) return null;
    const name = obj.name ?? obj.function?.name ?? obj.tool;
    return typeof name === 'string' && names.includes(name) ? { name, args: argsOf(obj) } : null;
  }

  // No balanced object at all, or invalid JSON: a 3B model mistypes keys (seen:
  // `""parameters`, which unbalances the whole object). The name and the
  // argument object are still readable, and that is what should run.
  if (leading.length > 80) return null;
  const body = content.slice(start);
  const name = body.match(/"name"\s*:\s*"([^"]+)"/)?.[1];
  if (!name || !names.includes(name)) return null;
  const at = body.search(/"(?:parameters|arguments|args|input)"\s*:\s*\{/);
  const argsRaw = at < 0 ? null : firstJsonObject(body.slice(body.indexOf('{', at)));
  return { name, args: argsOf({ arguments: argsRaw ?? {} }) };
}

/** True when the reply is a tool call the model failed to write correctly. */
export function looksLikeTextToolCall(content: string, names: string[]): boolean {
  const text = content.trim();
  return /^(?:\{|```)/.test(text) && names.some((n) => text.includes(`"${n}"`));
}
