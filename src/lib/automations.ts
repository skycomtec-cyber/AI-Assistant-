export type Integration = { id: string; name: string; baseUrl: string; authHeader: string; token: string };

export type Job = {
  id: string;
  name: string;
  integrationId: string;
  method: string;
  path: string;
  body: string;
  intervalMin?: number;
  dailyAt?: string;
  enabled: boolean;
  nextRun: string;
  lastRun?: string;
  lastStatus?: number;
};

export type Run = {
  id: string;
  integrationId: string;
  jobId?: string;
  jobName?: string;
  method: string;
  path: string;
  status: number;
  body: string;
  at: string;
  attempts?: number;
  durationMs?: number;
  error?: string;
};

export const INT_FILE = 'automations/integrations.json';
export const JOB_FILE = 'automations/jobs.json';
export const RUN_FILE = 'automations/runs.json';
export const MAX_ATTEMPTS = 3;
export const TIMEOUT_MS = 30000;
const RETRYABLE = new Set(['GET', 'HEAD', 'PUT', 'DELETE']);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function loadIntegrations(): Promise<Integration[]> {
  const raw = await window.sky.read(INT_FILE);
  let parsed: Integration[] = [];
  try { parsed = raw ? JSON.parse(raw) : []; } catch { parsed = []; }
  return await Promise.all(parsed.map(async (i) => {
    const token = await window.sky.secretGet('automation:' + i.id + ':token');
    return { ...i, token: token ?? '' };
  }));
}

export async function saveIntegrations(list: Integration[]): Promise<void> {
  const safe = list.map(({ token, ...rest }) => rest);
  await window.sky.write(INT_FILE, JSON.stringify(safe, null, 2));
}

export async function loadJobs(): Promise<Job[]> {
  const raw = await window.sky.read(JOB_FILE);
  try {
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

export async function saveJobs(jobs: Job[]): Promise<void> {
  await window.sky.write(JOB_FILE, JSON.stringify(jobs, null, 2));
}

export async function loadRuns(): Promise<Run[]> {
  const raw = await window.sky.read(RUN_FILE);
  try {
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

export async function appendRun(run: Run): Promise<void> {
  const runs = await loadRuns();
  await window.sky.write(RUN_FILE, JSON.stringify([run, ...runs].slice(0, 100), null, 2));
}

export type RequestResult = {
  status: number;
  body: string;
  attempts: number;
  durationMs: number;
  error?: string;
};

export async function executeRequest(
  it: Integration,
  method: string,
  path: string,
  body: string,
  timeoutMs = TIMEOUT_MS,
): Promise<RequestResult> {
  const url = it.baseUrl.replace(/\/$/, '') + path;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (it.token) {
    headers[it.authHeader || 'Authorization'] =
      it.authHeader.toLowerCase() === 'authorization' && !it.token.toLowerCase().startsWith('bearer ')
        ? `Bearer ${it.token}`
        : it.token;
  }
  const maxAttempts = RETRYABLE.has(method) ? MAX_ATTEMPTS : 1;
  const started = Date.now();
  let lastError = '';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method,
        headers,
        body: method !== 'GET' ? body : undefined,
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      const text = await res.text();
      let pretty = text;
      try { pretty = JSON.stringify(JSON.parse(text), null, 2); } catch { /* plain text */ }
      const retryableStatus = res.status === 429 || res.status >= 500;
      if (retryableStatus && attempt < maxAttempts) {
        await sleep(500 * attempt * attempt);
        continue;
      }
      return { status: res.status, body: pretty, attempts: attempt, durationMs: Date.now() - started };
    } catch (e: any) {
      clearTimeout(timer);
      lastError = e?.name === 'AbortError' ? `Timed out after ${timeoutMs / 1000}s` : (e?.message ?? String(e));
      if (attempt < maxAttempts) {
        await sleep(500 * attempt * attempt);
        continue;
      }
      return { status: 0, body: lastError, attempts: attempt, durationMs: Date.now() - started, error: lastError };
    }
  }
  return { status: 0, body: lastError, attempts: maxAttempts, durationMs: Date.now() - started, error: lastError };
}

export function nextRunTime(job: Pick<Job, 'intervalMin' | 'dailyAt'>, from = new Date()): string {
  if (job.dailyAt) {
    const [h, m] = job.dailyAt.split(':').map(Number);
    const next = new Date(from);
    next.setHours(h || 0, m || 0, 0, 0);
    if (next.getTime() <= from.getTime()) next.setDate(next.getDate() + 1);
    return next.toISOString();
  }
  const minutes = Math.max(1, job.intervalMin || 60);
  return new Date(from.getTime() + minutes * 60 * 1000).toISOString();
}

export function describeSchedule(job: Pick<Job, 'intervalMin' | 'dailyAt'>): string {
  if (job.dailyAt) return `Daily at ${job.dailyAt}`;
  const m = Math.max(1, job.intervalMin || 60);
  if (m % 60 === 0) return `Every ${m / 60} hour${m === 60 ? '' : 's'}`;
  return `Every ${m} min`;
}

export async function runJob(job: Job, integrations?: Integration[]): Promise<Run | null> {
  const list = integrations ?? await loadIntegrations();
  const it = list.find((i) => i.id === job.integrationId);
  if (!it) {
    const run: Run = {
      id: Date.now().toString(), integrationId: job.integrationId, jobId: job.id, jobName: job.name,
      method: job.method, path: job.path, status: 0, body: 'Integration was deleted',
      at: new Date().toISOString(), error: 'Integration was deleted',
    };
    await appendRun(run);
    return run;
  }
  const result = await executeRequest(it, job.method, job.path, job.body);
  const run: Run = {
    id: Date.now().toString(), integrationId: it.id, jobId: job.id, jobName: job.name,
    method: job.method, path: job.path, status: result.status,
    body: result.body.slice(0, 2000), at: new Date().toISOString(),
    attempts: result.attempts, durationMs: result.durationMs, error: result.error,
  };
  await appendRun(run);
  return run;
}
