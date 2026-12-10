// Whisper dictation: one path for Test server, Test microphone and chat, so all
// three give the same answer. The main process sends the audio, so a browser
// security rule (CORS) cannot block one of them alone.
import { ipcMain } from 'electron';
import { str } from '../text';

/** Half a second of silence as a WAV file, to test a speech server with. */
function silentWav(seconds = 0.5, rate = 16000): Buffer {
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

/**
 * Whisper writes a marker when it hears no speech, for example "[BLANK_AUDIO]"
 * or "(silence)". Drop those markers, so a dictation never types them.
 */
const NON_SPEECH = /^[\s*_\-.]*(blank[_ ]audio|silence|quiet|music|applause|laughter|laughs|inaudible|no speech|background noise|noise|static|wind|instrumental|sound effect)[\s*_\-.]*$/i;
function cleanTranscript(text: string): string {
  const kept = text.replace(/\[[^\]\n]*\]|\([^)\n]*\)/g, (whole) => {
    const inner = whole.slice(1, -1);
    return NON_SPEECH.test(inner) || !/[a-z0-9]/i.test(inner) ? ' ' : whole;
  });
  return kept.replace(/\s+/g, ' ').trim();
}

/** Posts one audio clip to the OpenAI-compatible Whisper endpoint. */
async function whisperRequest(opts: {
  baseUrl: string;
  apiKey: string;
  model: string;
  audio: Uint8Array;
  filename: string;
  mime: string;
}): Promise<{ ok: boolean; text: string; message: string }> {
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
  try {
    const form = new FormData();
    form.append('file', new Blob([opts.audio], { type: opts.mime || 'audio/webm' }), opts.filename || 'audio.webm');
    form.append('model', str(opts.model, 200)?.trim() || 'whisper-1');
    const res = await fetch(url, {
      method: 'POST',
      headers: key ? { Authorization: `Bearer ${key}` } : {},
      body: form,
      signal: AbortSignal.timeout(60000),
    });
    const body = await res.text();
    if (!res.ok) {
      // The common 400 is a server that cannot read WebM. Say the fix, not just the code.
      const hint = (res.status === 400 || res.status === 415)
        ? ' If the server is whisper.cpp, start it with --convert and install FFmpeg: the app sends WebM audio.'
        : '';
      return { ok: false, text: '', message: `HTTP ${res.status}: ${body.slice(0, 300)}${hint}` };
    }
    let text = '';
    try { text = String(JSON.parse(body).text ?? '').trim(); } catch { text = body.trim(); }
    return { ok: true, text: cleanTranscript(text), message: 'The server answered.' };
  } catch (e: any) {
    if (e?.name === 'TimeoutError') return { ok: false, text: '', message: 'No answer within 60 seconds. Is the server running?' };
    return { ok: false, text: '', message: e?.message ?? String(e) };
  }
}

export function registerWhisperIpc(): void {
  // A tiny silent clip on the same path, to check the server alone.
  ipcMain.handle('whisper:test', async (_e, baseUrl: string, apiKey: string, model: string) => {
    const r = await whisperRequest({ baseUrl, apiKey, model, audio: silentWav(), filename: 'test.wav', mime: 'audio/wav' });
    return { ok: r.ok, message: r.ok ? 'The server answered. Dictation should work.' : r.message };
  });

  // A recording from the mic, turned into text by the same path as chat.
  ipcMain.handle('whisper:transcribe', async (
    _e,
    baseUrl: string,
    apiKey: string,
    model: string,
    audio: Uint8Array,
    filename: string,
    mime: string,
  ) => {
    const bytes = audio instanceof Uint8Array ? audio : new Uint8Array();
    return whisperRequest({ baseUrl, apiKey, model, audio: bytes, filename, mime });
  });
}
