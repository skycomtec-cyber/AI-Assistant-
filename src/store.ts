import { create } from 'zustand';
import type { VisionMode } from './lib/modelVision';

export const DEFAULT_CONTEXT_TOKENS = 24000;

export type Settings = {
  apiKey: string;
  baseUrl: string;
  model: string;
  dataRoot: string;
  backgroundPath: string;
  embedModel: string;
  whisperUrl: string;
  whisperModel: string;
  /** Microphone to record from; '' means the Windows default. */
  micDeviceId: string;
  /** auto = infer from the model name / learned rejections, on/off = manual. */
  visionMode: VisionMode;
  /** Token budget for one request; older messages are trimmed above this. */
  contextTokens: number;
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
  micDeviceId: '',
  visionMode: 'auto',
  contextTokens: DEFAULT_CONTEXT_TOKENS,
  speechVoice: '',
  speechRate: 1,
};

export const useSettings = create<Settings & { set: (p: Partial<Settings>) => void; loadSecrets: () => Promise<void> }>((set) => ({
  ...DEFAULTS,
  ...JSON.parse(localStorage.getItem('sky-settings') || '{}'),
  apiKey: '',
  set: (p) => set((s) => {
    const next = { ...s, ...p };
    // apiKey is stored in the OS keychain via secrets, never in localStorage.
    localStorage.setItem('sky-settings', JSON.stringify({
      baseUrl: next.baseUrl,
      model: next.model,
      dataRoot: next.dataRoot,
      backgroundPath: next.backgroundPath,
      embedModel: next.embedModel,
      whisperUrl: next.whisperUrl,
      whisperModel: next.whisperModel,
      micDeviceId: next.micDeviceId,
      visionMode: next.visionMode,
      contextTokens: next.contextTokens,
      speechVoice: next.speechVoice,
      speechRate: next.speechRate,
    }));
    return next;
  }),
  loadSecrets: async () => {
    try {
      const v = await window.sky.secretGet('ai:apiKey');
      set({ apiKey: v ?? '' });
    } catch {
      /* ignore */
    }
  },
}));
