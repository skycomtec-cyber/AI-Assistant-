import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { whisperRequest } from './whisperRequest';

let server: http.Server;
let origin = '';
let lastBody = '';

const audio = new Uint8Array([1, 2, 3, 4]);

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk.toString('latin1'); });
    req.on('end', () => {
      lastBody = body;
      if (req.url?.startsWith('/fail400')) { res.writeHead(400); res.end('cannot read this audio'); return; }
      if (req.url?.startsWith('/plain')) { res.writeHead(200); res.end('just words'); return; }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ text: '  Say hello.  [BLANK_AUDIO] ' }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const call = (baseUrl: string, language = 'auto') =>
  whisperRequest({ baseUrl, apiKey: '', model: 'whisper-1', language, audio, filename: 'a.webm', mime: 'audio/webm' });

describe('whisperRequest', () => {
  it('returns the cleaned text from a good answer', async () => {
    const r = await call(origin + '/v1');
    expect(r.ok).toBe(true);
    expect(r.text).toBe('Say hello.');
  });

  it('reads a plain-text answer', async () => {
    const r = await call(origin + '/plain');
    expect(r).toEqual({ ok: true, text: 'just words', message: 'The server answered.' });
  });

  it('sends the language only when one is chosen', async () => {
    await call(origin + '/v1', 'en');
    expect(lastBody).toContain('name="language"');
    await call(origin + '/v1', 'auto');
    expect(lastBody).not.toContain('name="language"');
  });

  it('points to the fix button on HTTP 400', async () => {
    const r = await call(origin + '/fail400');
    expect(r.ok).toBe(false);
    expect(r.message).toContain('HTTP 400');
    expect(r.message).toContain('Fix now');
    expect(r.message).not.toMatch(/install FFmpeg/i);
  });

  it('rejects an empty address and a bad URL', async () => {
    expect((await call('')).message).toBe('Set the transcription base URL first.');
    expect((await call('not a url')).message).toBe('That is not a valid URL.');
    expect((await call('ftp://127.0.0.1/v1')).message).toBe('Only http and https URLs are allowed.');
  });

  it('rejects an empty recording', async () => {
    const r = await whisperRequest({ baseUrl: origin, apiKey: '', model: '', audio: new Uint8Array(), filename: 'a.webm', mime: 'audio/webm' });
    expect(r).toEqual({ ok: false, text: '', message: 'No audio was captured.' });
  });

  it('says the server is down when nothing answers', async () => {
    const r = await call('http://127.0.0.1:1/v1');
    expect(r.ok).toBe(false);
    expect(r.message).toContain('not answering');
  });
});
