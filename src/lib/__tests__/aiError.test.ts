import { describe, expect, it } from 'vitest';
import { classifyHttpError, classifyThrownError, describeAiError } from '../aiError';
import { AiRequestError } from '../ai';

describe('classifyHttpError', () => {
  it('recognises auth failures', () => {
    expect(classifyHttpError(401, '{"error":{"message":"Invalid API key"}}').kind).toBe('auth');
    expect(classifyHttpError(403, '').kind).toBe('auth');
    expect(classifyHttpError(401, '').retryable).toBe(false);
  });

  it('retries rate limits and server errors only', () => {
    expect(classifyHttpError(429, '').retryable).toBe(true);
    expect(classifyHttpError(503, '').retryable).toBe(true);
    expect(classifyHttpError(400, 'bad').retryable).toBe(false);
  });

  it('recognises multimodal rejection', () => {
    const info = classifyHttpError(400, 'Multimodal data provided, but model does not support multimodal requests.');
    expect(info.kind).toBe('multimodal');
  });

  it('recognises context overflow and quota', () => {
    expect(classifyHttpError(400, 'This model maximum context length is 8192 tokens').kind).toBe('context');
    expect(classifyHttpError(429, 'insufficient_quota').kind).toBe('quota');
  });

  it('falls back to bad-request / unknown', () => {
    expect(classifyHttpError(400, 'weird').kind).toBe('bad-request');
    expect(classifyHttpError(0, '').kind).toBe('unknown');
  });
});

describe('classifyThrownError', () => {
  it('passes through AiRequestError classifications', () => {
    const err = new AiRequestError({ kind: 'auth', status: 401, retryable: false }, 'raw body');
    expect(classifyThrownError(err)).toEqual({ kind: 'auth', status: 401, retryable: false });
  });

  it('treats fetch failures and aborts correctly', () => {
    expect(classifyThrownError(new Error('TypeError: Failed to fetch')).kind).toBe('network');
    expect(classifyThrownError(Object.assign(new Error('x'), { name: 'AbortError' })).kind).toBe('timeout');
  });
});

describe('describeAiError', () => {
  it('never echoes provider JSON', () => {
    const msg = describeAiError(classifyHttpError(401, '{"error":{"message":"Invalid API key","key":"sk-secret"}}'));
    expect(msg).not.toContain('sk-secret');
    expect(msg).toContain('API key');
  });

  it('gives a distinct sentence per kind', () => {
    const kinds = ['auth', 'rate', 'context', 'multimodal', 'model', 'network', 'timeout', 'server'] as const;
    const seen = new Set(kinds.map((kind) => describeAiError({ kind, status: 0, retryable: false })));
    expect(seen.size).toBe(kinds.length);
  });
});
