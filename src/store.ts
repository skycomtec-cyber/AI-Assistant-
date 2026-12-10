import { create } from 'zustand';
import type { VisionMode } from './lib/modelVision';
import { DEFAULT_OLLAMA_KEEP_ALIVE } from './lib/ai';

export const DEFAULT_CONTEXT_TOKENS = 24000;

/** The settings live with the other app data, so the installed app and a dev
 *  window read the same file. The window's local storage depends on the page
 *  address and starts empty in a packaged build. */
export const SETTINGS_FILE = 'settings/settings.json';

/** Where a version before this one kept the settings. */
const LEGACY_KEY = 'sky-settings';

export type Settings = {
  apiKey: string;
  baseUrl: string;
  model: string;
  dataRoot: string;
  backgroundPath: string;
  embedModel: string;
  whisperUrl: string;
  whisperModel: string;
  /** Spoken language, or 'auto' to let the server detect it. */
  whisperLanguage: string;
  /** Microphone to record from; '' means the Windows default. */
  micDeviceId: string;
  /** auto = infer from the model name / learned rejections, on/off = manual. */
  visionMode: VisionMode;
  /** Token budget for one request; older messages are trimmed above this. */
  contextTokens: number;
  /** How long a local Ollama model stays in memory; '' uses the app default. */
  ollamaKeepAlive: string;
  /** Load the local model at start, so the first reply does not wait for it. */
  ollamaWarmUp: boolean;
  /** Name of the voice that reads replies; '' means the PC's default. */
  speechVoice: string;
  /** How fast replies are read: 1 is the voice's own speed. */
  speechRate: number;
};

const DEFAULTS: Settings = {
  apiKey: '',
  baseUrl: 'https://freebuff.com/api/v1/paid',
  model: 'gpt-4o-mini',
  dataRoot: '',
  backgroundPath: '',
  embedModel: 'nomic-embed-text',
  whisperUrl: 'http://127.0.0.1:8080/v1',
  whisperModel: 'whisper-1',
  whisperLanguage: 'auto',
  micDeviceId: '',
  visionMode: 'auto',
  contextTokens: DEFAULT_CONTEXT_TOKENS,
  ollamaKeepAlive: DEFAULT_OLLAMA_KEEP_ALIVE,
  ollamaWarmUp: true,
  speechVoice: '',
  speechRate: 1,
};

/** The values written to the file. The API key is not one of them: it stays in
 *  the OS keychain. */
function savedValues(s: Settings): Omit<Settings, 'apiKey'> {
  const { apiKey: _key, ...rest } = s;
  return rest;
}

/** Keeps only known values of the right type, so a hand-edited or damaged file
 *  cannot put a bad number or object into the settings. */
function keepKnown(raw: unknown): Partial<Settings> {
  const out: Record<string, unknown> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, fallback] of Object.entries(DEFAULTS)) {
    if (key === 'apiKey') continue;
    const value = (raw as Record<string, unknown>)[key];
    if (typeof value !== typeof fallback) continue;
    if (typeof value === 'number' && !Number.isFinite(value)) continue;
    if (typeof value === 'string' && !value.trim()) continue;
    out[key] = value;
  }
  return out as Partial<Settings>;
}

/** The settings an older version kept in the window, or {}. */
function legacyValues(): unknown {
  try {
    return JSON.parse(localStorage.getItem(LEGACY_KEY) || '{}');
  } catch {
    return {};
  }
}

/** Moves an API key that an older version left in the window into the keychain,
 *  then drops the old copy. */
async function adoptLegacyKey(legacy: unknown): Promise<void> {
  const old = legacy && typeof legacy === 'object' ? (legacy as { apiKey?: unknown }).apiKey : undefined;
  try {
    if (typeof old === 'string' && old && !(await window.sky.secretGet('ai:apiKey'))) {
      await window.sky.secretSet('ai:apiKey', old);
    }
  } catch {
    return; // the keychain cannot be read or written, so keep the old copy
  }
  try { localStorage.removeItem(LEGACY_KEY); } catch { /* ignore */ }
}

// Edits come one per key press, so the file is written after a short pause and
// once more when the window goes away.
let pending: Settings | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
// A page can change a setting before the file is read (the Settings page sets
// the API key on mount). A write then would save the defaults over the file, so
// no write starts until the read is done.
let ready = false;

function writeNow(): void {
  clearTimeout(timer);
  timer = undefined;
  const s = pending;
  pending = null;
  if (ready && s) void window.sky.write(SETTINGS_FILE, JSON.stringify(savedValues(s), null, 2));
}

if (typeof window !== 'undefined') window.addEventListener('pagehide', writeNow);

function saveSoon(s: Settings): void {
  if (!ready) return;
  pending = s;
  clearTimeout(timer);
  timer = setTimeout(writeNow, 400);
}

export const useSettings = create<Settings & {
  set: (p: Partial<Settings>) => void;
  loadSettings: () => Promise<void>;
  loadSecrets: () => Promise<void>;
}>((set, get) => ({
  ...DEFAULTS,
  apiKey: '',
  set: (p) => set((s) => {
    const next = { ...s, ...p };
    saveSoon(next);
    return next;
  }),
  /** Reads the settings file. A missing file is filled from the values an older
   *  version kept in the window, so nothing is lost. */
  loadSettings: async () => {
    let raw: string | null = null;
    try {
      raw = await window.sky.read(SETTINGS_FILE);
    } catch {
      ready = true; // no bridge or no data folder: edits stay in memory
      return;
    }
    const legacy = legacyValues();
    if (raw === null) {
      const merged = { ...DEFAULTS, ...keepKnown(legacy), apiKey: get().apiKey };
      set(merged);
      pending = merged;
      ready = true;
      writeNow();
    } else {
      try {
        set({ ...DEFAULTS, ...keepKnown(JSON.parse(raw)), apiKey: get().apiKey });
      } catch {
        /* a damaged file must not stop the app; the next edit writes it again */
      }
      ready = true;
    }
    await adoptLegacyKey(legacy);
  },
  loadSecrets: async () => {
    try {
      const v = await window.sky.secretGet('ai:apiKey');
      set({ apiKey: v ?? '' });
    } catch {
      /* ignore */
    }
  },
}));
