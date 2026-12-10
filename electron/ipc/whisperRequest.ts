// One request to an OpenAI-compatible Whisper endpoint. Nothing here touches
// Electron, so the error paths can be tested with a plain HTTP server.
import { str } from '../text';
import { cleanTranscript } from './transcript';

export type WhisperResult = { ok: boolean; text: string; message: string };

/** Half a second of silence as a WAV file, to test a speech server with. */
export function silentWav(seconds = 0.5, rate = 16000): Buffer {
  const samples = Math.round(seconds * rate);
  const dataSize = samples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

/** Posts one audio clip to the OpenAI-compatible Whisper endpoint. */
export async function whisperRequest(opts: {
  baseUrl: string;
  apiKey: string;
  model: string;
  /** 'auto' or empty leaves the choice to the server. */
  language?: string;
  audio: Uint8Array;
  filename: string;
  mime: string;
}): Promise<WhisperResult> {
  const base = str(opts.baseUrl, 2048)?.trim();
  if (!base) return { ok: false, text: '', message: 'Set the transcription base URL first.' };
  let url: URL;
  try { url = new URL(base.replace(/\/$/, '') + '/audio/transcriptions'); } catch {
    return { ok: false, text: '', message: 'That is not a valid URL.' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, text: '', message: 'Only http and https URLs are allowed.' };
  }
  if (!opts.audio || !opts.audio.length) return { ok: false, text: '', message: 'No audio was captured.' };
  const key = typeof opts.apiKey === 'string' ? opts.apiKey.slice(0, 4096) : '';
  const language = str(opts.language, 20)?.trim() ?? '';
  try {
    const form = new FormData();
    form.append('file', new Blob([opts.audio], { type: opts.mime || 'audio/webm' }), opts.filename || 'audio.webm');
    form.append('model', str(opts.model, 200)?.trim() || 'whisper-1');
    if (language && language !== 'auto') form.append('language', language);
    const res = await fetch(url, {
      method: 'POST',
      headers: key ? { Authorization: `Bearer ${key}` } : {},
      body: form,
      signal: AbortSignal.timeout(60000),
    });
    const body = await res.text();
    if (!res.ok) {
      // A script from an older setup still uses --convert, and that step fails
      // on this PC. Say which button repairs it, not just the code.
      const hint = (res.status === 400 || res.status === 415)
        ? ' If the start script still uses --convert, press “Fix now” in Chat or “Fix start script” in Settings. The app sends WAV audio, so FFmpeg is not needed.'
        : '';
      return { ok: false, text: '', message: `HTTP ${res.status}: ${body.slice(0, 300)}${hint}` };
    }
    let text = '';
    try { text = String(JSON.parse(body).text ?? '').trim(); } catch { text = body.trim(); }
    return { ok: true, text: cleanTranscript(text), message: 'The server answered.' };
  } catch (e: any) {
    if (e?.name === 'TimeoutError') return { ok: false, text: '', message: 'No answer within 60 seconds. Is the server running?' };
    const msg = String(e?.message ?? e);
    if (/fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|network/i.test(msg)) {
      return { ok: false, text: '', message: 'The dictation server is not answering. Start it, then try again.' };
    }
    return { ok: false, text: '', message: msg };
  }
}
