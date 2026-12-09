// Turns provider failures into a small, stable vocabulary the UI can act on.
// Kept free of network/Electron access so it can be unit tested.

export type AiErrorKind =
  | 'aborted'
  | 'auth'
  | 'quota'
  | 'rate'
  | 'context'
  | 'multimodal'
  | 'model'
  | 'network'
  | 'timeout'
  | 'server'
  | 'bad-request'
  | 'unknown';

export type AiErrorInfo = {
  kind: AiErrorKind;
  /** HTTP status when the provider answered; 0 for transport failures. */
  status: number;
  /** Whether retrying the same request later can plausibly succeed. */
  retryable: boolean;
};

const CONTEXT_HINTS = [
  'context length',
  'context_length_exceeded',
  'maximum context',
  'too many tokens',
  'reduce the length',
  'prompt is too long',
];

const MULTIMODAL_HINTS = [
  'multimodal',
  'does not support image',
  'image input',
  'image_url is not supported',
  'vision',
];

const AUTH_HINTS = ['invalid api key', 'incorrect api key', 'unauthorized', 'authentication'];

const QUOTA_HINTS = ['insufficient_quota', 'exceeded your current quota', 'billing', 'credit balance'];

export function classifyHttpError(status: number, body: string): AiErrorInfo {
  const b = (body || '').toLowerCase();
  const has = (hints: string[]) => hints.some((h) => b.includes(h));

  if (status === 401 || status === 403 || has(AUTH_HINTS)) {
    return { kind: 'auth', status, retryable: false };
  }
  if (has(QUOTA_HINTS)) return { kind: 'quota', status, retryable: false };
  if (status === 429) return { kind: 'rate', status, retryable: true };
  if (has(CONTEXT_HINTS)) return { kind: 'context', status, retryable: false };
  if (has(MULTIMODAL_HINTS)) return { kind: 'multimodal', status, retryable: false };
  if (status === 404 || b.includes('model_not_found') || b.includes('unknown model')) {
    return { kind: 'model', status, retryable: false };
  }
  if (status >= 500) return { kind: 'server', status, retryable: true };
  if (status >= 400) return { kind: 'bad-request', status, retryable: false };
  return { kind: 'unknown', status, retryable: false };
}

/** Classify anything thrown by the request layer (HTTP error, abort, fetch failure). */
export function classifyThrownError(err: unknown): AiErrorInfo {
  const anyErr = err as any;
  if (anyErr?.kind && typeof anyErr.kind === 'string') {
    return {
      kind: anyErr.kind as AiErrorKind,
      status: Number(anyErr.status) || 0,
      retryable: Boolean(anyErr.retryable),
    };
  }
  const name = String(anyErr?.name ?? '');
  if (name === 'AbortError' || name === 'TimeoutError') {
    return { kind: 'timeout', status: 0, retryable: true };
  }
  const message = String(anyErr?.message ?? anyErr ?? '');
  const lower = message.toLowerCase();
  if (lower.includes('aborted')) return { kind: 'aborted', status: 0, retryable: false };
  if (
    lower.includes('failed to fetch') ||
    lower.includes('network') ||
    lower.includes('fetch failed') ||
    lower.includes('econnrefused') ||
    lower.includes('enotfound')
  ) {
    return { kind: 'network', status: 0, retryable: true };
  }
  return { kind: 'unknown', status: 0, retryable: false };
}

/** One sentence the user can act on. Raw provider JSON never reaches the chat. */
export function describeAiError(info: AiErrorInfo): string {
  switch (info.kind) {
    case 'auth':
      return 'The provider rejected the API key. Check Settings → API key, then try again.';
    case 'quota':
      return 'This account is out of credit or quota at the provider. Top it up, then try again.';
    case 'rate':
      return 'Rate limited by the provider, even after retrying. Wait a few seconds and regenerate.';
    case 'context':
      return 'This conversation no longer fits the model’s context window. Start a new chat or trim older messages.';
    case 'multimodal':
      return 'This model cannot view images. The attachment was left out of the message.';
    case 'model':
      return 'That model name was not found at this provider. Pick one with Detect models in Settings.';
    case 'network':
      return 'Could not reach the provider. Check the base URL, your connection, or that the local server is running.';
    case 'timeout':
      return 'The provider did not answer in time. Try again, or switch to a faster model.';
    case 'server':
      return 'The provider returned a server error (5xx). Try again in a moment.';
    case 'aborted':
      return 'Stopped.';
    case 'bad-request':
      return `The provider rejected the request${info.status ? ` (HTTP ${info.status})` : ''}. Check the model and message content.`;
    default:
      return 'The request failed. Check the provider settings and try again.';
  }
}
