// Knowingly decides whether an image can be sent to the configured model, so a
// text-only model never receives one in the first place. The rejection-based
// fallback stays as a safety net and teaches this table.

export type VisionMode = 'auto' | 'on' | 'off';

const VISION_HINTS = [
  /gpt-4o/i,
  /gpt-4\.1/i,
  /gpt-4-vision/i,
  /gpt-4-turbo/i,
  /gpt-4\.5/i,
  /(^|\/)o3/i,
  /(^|\/)o4/i,
  /claude-3/i,
  /claude-4/i,
  /claude-sonnet/i,
  /claude-opus/i,
  /claude-haiku/i,
  /gemini/i,
  /llava/i,
  /bakllava/i,
  /qwen2(\.5)?-vl/i,
  /qwen-vl/i,
  /minicpm-v/i,
  /llama3\.2-vision/i,
  /llama-?3\.?2.?vision/i,
  /pixtral/i,
  /molmo/i,
  /internvl/i,
  /grok-2-vision/i,
  /grok-vision/i,
  /phi-?3\.?5?-vision/i,
];

const LEARNED_KEY = 'sky-model-vision';

function heuristicVision(model: string): boolean {
  const m = String(model || '');
  if (!m) return false;
  return VISION_HINTS.some((re) => re.test(m));
}

function loadLearnedVision(): Record<string, boolean> {
  try {
    const parsed = JSON.parse(localStorage.getItem(LEARNED_KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function rememberModelVision(model: string, canViewImages: boolean): void {
  const m = String(model || '').trim();
  if (!m) return;
  try {
    const map = loadLearnedVision();
    map[m] = canViewImages;
    localStorage.setItem(LEARNED_KEY, JSON.stringify(map));
  } catch {
    /* learning is best effort */
  }
}

export function modelCanViewImages(model: string, mode: VisionMode = 'auto'): boolean {
  if (mode === 'on') return true;
  if (mode === 'off') return false;
  const learned = loadLearnedVision()[String(model || '').trim()];
  if (typeof learned === 'boolean') return learned;
  return heuristicVision(model);
}
