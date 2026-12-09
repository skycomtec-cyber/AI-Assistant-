import { Job, loadJobs, loadIntegrations, nextRunTime, runJob, saveJobs } from './automations';

let timer: ReturnType<typeof setInterval> | null = null;
let ticking = false;

async function tick() {
  if (ticking) return;
  ticking = true;
  try {
    const jobs = await loadJobs();
    if (!jobs.length) return;
    const integrations = await loadIntegrations();
    const now = Date.now();
    let changed = false;
    for (const job of jobs) {
      if (!job.enabled) continue;
      if (!job.nextRun || new Date(job.nextRun).getTime() > now) continue;
      // Advance first so a slow/failing request cannot fire twice.
      const due = job.nextRun;
      job.nextRun = nextRunTime(job, new Date(Math.max(now, new Date(due).getTime())));
      job.lastRun = new Date().toISOString();
      changed = true;
      const run = await runJob(job, integrations);
      job.lastStatus = run?.status ?? 0;
      await saveJobs(jobs);
      if (!run || run.status === 0 || run.status >= 400) {
        await window.sky.notify(
          `Automation failed: ${job.name}`,
          run ? `HTTP ${run.status || 'error'} — ${job.method} ${job.path}` : 'The job could not run.',
        );
      }
    }
    if (changed) await saveJobs(jobs);
  } catch {
    // Scheduling is best-effort; never break the UI.
  } finally {
    ticking = false;
  }
}

export function startScheduler(): () => void {
  if (timer) return () => stopScheduler();
  tick();
  timer = setInterval(tick, 30000);
  return () => stopScheduler();
}

export function stopScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}

export function jobIsDue(job: Job): boolean {
  return job.enabled && !!job.nextRun && new Date(job.nextRun).getTime() <= Date.now();
}
