import React, { useEffect, useState } from 'react';
import {
  Job, Run, Integration,
  appendRun, describeSchedule, executeRequest, loadIntegrations, loadJobs, loadRuns,
  nextRunTime, runJob, saveIntegrations, saveJobs,
} from '../lib/automations';

export default function AutomationsModule() {
  const [ints, setInts] = useState<Integration[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [form, setForm] = useState({ name: '', baseUrl: '', authHeader: 'Authorization', token: '' });
  const [req, setReq] = useState({ integrationId: '', method: 'GET', path: '/', body: '' });
  const [schedule, setSchedule] = useState({ mode: 'interval', intervalMin: 60, dailyAt: '09:00' });
  const [result, setResult] = useState('');
  const [busy, setBusy] = useState('');

  const load = async () => {
    const [integrations, history, savedJobs] = await Promise.all([loadIntegrations(), loadRuns(), loadJobs()]);
    setInts(integrations);
    setRuns(history);
    setJobs(savedJobs);
  };
  useEffect(() => { load(); }, []);

  const addInt = async () => {
    if (!form.name || !form.baseUrl) return;
    const id = Date.now().toString();
    const { token, ...meta } = form;
    const integration: Integration = { id, ...meta, token: '' };
    await saveIntegrations([...ints, integration]);
    if (token) await window.sky.secretSet('automation:' + id + ':token', token);
    setInts((prev) => [...prev, { ...integration, token }]);
    setForm({ name: '', baseUrl: '', authHeader: 'Authorization', token: '' });
  };

  const delInt = async (id: string) => {
    const next = ints.filter((i) => i.id !== id);
    await saveIntegrations(next);
    await window.sky.secretDelete('automation:' + id + ':token');
    setInts(next);
  };

  const runManual = async () => {
    const it = ints.find((i) => i.id === req.integrationId);
    if (!it) { setResult('Select an integration'); return; }
    setBusy('manual');
    const r = await executeRequest(it, req.method, req.path, req.body);
    setResult(
      r.error
        ? `Error after ${r.attempts} attempt${r.attempts === 1 ? '' : 's'} (${r.durationMs} ms): ${r.error}`
        : `HTTP ${r.status} (attempt ${r.attempts}, ${r.durationMs} ms)\n${r.body}`,
    );
    await appendRun({
      id: Date.now().toString(), integrationId: it.id, method: req.method, path: req.path,
      status: r.status, body: r.body.slice(0, 2000), at: new Date().toISOString(),
      attempts: r.attempts, durationMs: r.durationMs, error: r.error,
    });
    setRuns(await loadRuns());
    setBusy('');
  };

  const addJob = async () => {
    const it = ints.find((i) => i.id === req.integrationId);
    if (!it) { setResult('Select an integration before scheduling'); return; }
    if (!req.path.trim()) { setResult('Add a request path before scheduling'); return; }
    const job: Job = {
      id: Date.now().toString(),
      name: `${it.name} ${req.method} ${req.path}`.slice(0, 80),
      integrationId: it.id,
      method: req.method,
      path: req.path,
      body: req.body,
      enabled: true,
      intervalMin: schedule.mode === 'interval' ? Math.max(1, Number(schedule.intervalMin) || 60) : undefined,
      dailyAt: schedule.mode === 'daily' ? schedule.dailyAt : undefined,
      nextRun: nextRunTime({
        intervalMin: schedule.mode === 'interval' ? Number(schedule.intervalMin) || 60 : undefined,
        dailyAt: schedule.mode === 'daily' ? schedule.dailyAt : undefined,
      }),
    };
    const next = [...jobs, job];
    await saveJobs(next);
    setJobs(next);
  };

  const updateJob = async (id: string, patch: Partial<Job>) => {
    const next = jobs.map((j) => (j.id === id ? { ...j, ...patch } : j));
    await saveJobs(next);
    setJobs(next);
  };

  const delJob = async (id: string) => {
    const next = jobs.filter((j) => j.id !== id);
    await saveJobs(next);
    setJobs(next);
  };

  const runScheduledNow = async (job: Job) => {
    setBusy(job.id);
    const run = await runJob(job, ints);
    setRuns(await loadRuns());
    setResult(run ? `HTTP ${run.status || 'error'} — ${job.method} ${job.path}` : 'Job could not run');
    setBusy('');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Integrations (API-level automation)</h3>
        <div className="muted" style={{ marginBottom: 10 }}>Stored locally on this PC. Tokens never leave except in the request you make.</div>
        <div className="grid2">
          <input className="input" placeholder="Name (e.g. GitHub)" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
          <input className="input" placeholder="Base URL (https://api.github.com)" value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} />
          <input className="input" placeholder="Auth header (Authorization)" value={form.authHeader} onChange={(e) => setForm({ ...form, authHeader: e.target.value })} />
          <input className="input" type="password" placeholder="Token / API key" value={form.token} onChange={(e) => setForm({ ...form, token: e.target.value })} />
        </div>
        <div style={{ marginTop: 10 }}>
          <button className="btn primary" onClick={addInt}>Add integration</button>
        </div>
        <div className="list" style={{ marginTop: 10 }}>
          {ints.map((i) => (
            <div key={i.id} className="listitem">
              <span><strong>{i.name}</strong> <span className="muted">{i.baseUrl}</span></span>
              <button className="btn danger" onClick={() => delInt(i.id)}>Delete</button>
            </div>
          ))}
          {ints.length === 0 && <div className="empty">No integrations yet</div>}
        </div>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Run or schedule a request</h3>
        <div className="grid2">
          <select className="input" value={req.integrationId} onChange={(e) => setReq({ ...req, integrationId: e.target.value })}>
            <option value="">Select integration…</option>
            {ints.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
          </select>
          <select className="input" value={req.method} onChange={(e) => setReq({ ...req, method: e.target.value })}>
            {['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => <option key={m}>{m}</option>)}
          </select>
          <input className="input" placeholder="/path" value={req.path} onChange={(e) => setReq({ ...req, path: e.target.value })} />
          <input className="input" placeholder="JSON body (optional)" value={req.body} onChange={(e) => setReq({ ...req, body: e.target.value })} />
        </div>
        <div className="row" style={{ marginTop: 10, gap: 8, flexWrap: 'wrap' }}>
          <button className="btn primary" onClick={runManual} disabled={busy === 'manual'}>{busy === 'manual' ? 'Running…' : 'Run now'}</button>
        </div>
        <div className="row" style={{ marginTop: 10, gap: 8, flexWrap: 'wrap' }}>
          <select className="input" style={{ width: 130 }} value={schedule.mode} onChange={(e) => setSchedule({ ...schedule, mode: e.target.value })}>
            <option value="interval">Every…</option>
            <option value="daily">Daily at…</option>
          </select>
          {schedule.mode === 'interval' ? (
            <label className="row" style={{ gap: 6 }}>
              <input className="input" style={{ width: 90 }} type="number" min={1} value={schedule.intervalMin}
                onChange={(e) => setSchedule({ ...schedule, intervalMin: Number(e.target.value) })} />
              <span className="muted">minutes</span>
            </label>
          ) : (
            <input className="input" style={{ width: 120 }} type="time" value={schedule.dailyAt}
              onChange={(e) => setSchedule({ ...schedule, dailyAt: e.target.value })} />
          )}
          <button className="btn" onClick={addJob}>Schedule this request</button>
        </div>
        <div className="muted" style={{ marginTop: 6 }}>Scheduled jobs run while the assistant is open in the tray, even when the window is hidden.</div>
        {result && <pre className="output" style={{ marginTop: 10 }}>{result}</pre>}
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Scheduled jobs</h3>
        {jobs.length === 0 && <div className="empty">Nothing scheduled yet</div>}
        <div className="list">
          {jobs.map((j) => (
            <div key={j.id} className="listitem" style={{ alignItems: 'flex-start', gap: 10 }}>
              <div style={{ flex: 1 }}>
                <div><strong>{j.name}</strong> {!j.enabled && <span className="badge">paused</span>}</div>
                <div className="muted" style={{ fontSize: 12 }}>
                  {describeSchedule(j)} · next {new Date(j.nextRun).toLocaleString()}
                  {j.lastRun ? ` · last ${new Date(j.lastRun).toLocaleTimeString()} (${j.lastStatus ?? 'error'})` : ''}
                </div>
              </div>
              <div className="row" style={{ gap: 4 }}>
                <button className="btn" onClick={() => runScheduledNow(j)} disabled={busy === j.id}>{busy === j.id ? '…' : 'Run'}</button>
                <button className="btn" onClick={() => updateJob(j.id, { enabled: !j.enabled, nextRun: j.enabled ? j.nextRun : nextRunTime(j) })}>
                  {j.enabled ? 'Pause' : 'Resume'}
                </button>
                <button className="btn danger" onClick={() => delJob(j.id)}>Delete</button>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Recent runs</h3>
        <table>
          <thead><tr><th>When</th><th>Job</th><th>Method</th><th>Path</th><th>Status</th><th>Attempts</th><th>Duration</th></tr></thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.id}>
                <td className="muted">{new Date(r.at).toLocaleString()}</td>
                <td>{r.jobName ?? 'manual'}</td>
                <td>{r.method}</td>
                <td>{r.path}</td>
                <td title={r.error} style={r.error ? { color: 'var(--bad)' } : undefined}>{r.error ? 'error' : r.status}</td>
                <td>{r.attempts ?? 1}</td>
                <td>{r.durationMs != null ? `${r.durationMs} ms` : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {runs.length === 0 && <div className="empty">No runs yet</div>}
      </div>
    </div>
  );
}
