// Whisper dictation: one path for Test server, Test microphone and chat, so all
// three give the same answer. The main process sends the audio, so a browser
// security rule (CORS) cannot block one of them alone.
import { ipcMain } from 'electron';
import { silentWav, whisperRequest } from './whisperRequest';
import { registerWhisperServerIpc } from './whisperServer';

export function registerWhisperIpc(): void {
  // A tiny silent clip on the same path, to check the server alone.
  ipcMain.handle('whisper:test', async (_e, baseUrl: string, apiKey: string, model: string, language?: string) => {
    const r = await whisperRequest({ baseUrl, apiKey, model, language, audio: silentWav(), filename: 'test.wav', mime: 'audio/wav' });
    return { ok: r.ok, message: r.ok ? 'The server answered. Dictation should work.' : r.message };
  });

  // A recording from the mic, turned into text by the same path as chat.
  ipcMain.handle('whisper:transcribe', async (
    _e,
    baseUrl: string,
    apiKey: string,
    model: string,
    language: string,
    audio: Uint8Array,
    filename: string,
    mime: string,
  ) => {
    const bytes = audio instanceof Uint8Array ? audio : new Uint8Array();
    return whisperRequest({ baseUrl, apiKey, model, language, audio: bytes, filename, mime });
  });

  registerWhisperServerIpc();
}
