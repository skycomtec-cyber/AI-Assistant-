export type Usage = { promptTokens: number; completionTokens: number; requests: number };

const FILE = 'settings/usage.json';
const EMPTY: Usage = { promptTokens: 0, completionTokens: 0, requests: 0 };

export async function loadUsage(): Promise<Usage> {
  const raw = await window.sky.read(FILE);
  if (!raw) return { ...EMPTY };
  try {
    const u = JSON.parse(raw);
    return {
      promptTokens: Number(u.promptTokens) || 0,
      completionTokens: Number(u.completionTokens) || 0,
      requests: Number(u.requests) || 0,
    };
  } catch {
    return { ...EMPTY };
  }
}

export async function recordUsage(promptTokens: number, completionTokens: number) {
  const u = await loadUsage();
  u.promptTokens += Math.max(0, promptTokens || 0);
  u.completionTokens += Math.max(0, completionTokens || 0);
  u.requests += 1;
  await window.sky.write(FILE, JSON.stringify(u, null, 2));
}

export async function resetUsage() {
  await window.sky.write(FILE, JSON.stringify(EMPTY, null, 2));
}