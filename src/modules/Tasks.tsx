import React, { useEffect, useState } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { useSettings } from '../store';
import { chatCompletion } from '../lib/ai';

type Task = { id: string; title: string; due: string; notes?: string; done: boolean; createdAt?: string };

const FILE = 'tasks/tasks.json';

function renderMd(text: string): string {
  try { return DOMPurify.sanitize(marked.parse(text) as string); }
  catch { return DOMPurify.sanitize(text); }
}

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export default function TasksModule() {
  const settings = useSettings();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [form, setForm] = useState({ title: '', due: '', notes: '' });
  const [filter, setFilter] = useState('open');
  const [briefing, setBriefing] = useState('');
  const [briefingBusy, setBriefingBusy] = useState(false);
  const [briefingError, setBriefingError] = useState('');

  const load = async () => {
    const raw = await window.sky.read(FILE);
    try {
      const parsed = raw ? JSON.parse(raw) : [];
      setTasks(Array.isArray(parsed) ? parsed : []);
    } catch { setTasks([]); }
  };
  useEffect(() => { load(); }, []);

  const persist = async (next: Task[]) => {
    setTasks(next);
    await window.sky.write(FILE, JSON.stringify(next, null, 2));
  };

  const add = async () => {
    if (!form.title.trim()) return;
    const task: Task = {
      id: Date.now().toString(),
      title: form.title.trim(),
      due: form.due,
      notes: form.notes,
      done: false,
      createdAt: new Date().toISOString(),
    };
    await persist([...tasks, task]);
    setForm({ title: '', due: '', notes: '' });
  };

  const toggle = (id: string) => persist(tasks.map((t) => (t.id === id ? { ...t, done: !t.done } : t)));
  const remove = (id: string) => persist(tasks.filter((t) => t.id !== id));

  const today = todayIso();
  const open = tasks.filter((t) => !t.done);
  const overdue = open.filter((t) => t.due && t.due < today);
  const dueToday = open.filter((t) => t.due === today);
  const visible = tasks
    .filter((t) => (filter === 'all' ? true : filter === 'done' ? t.done : !t.done))
    .sort((a, b) => (a.done === b.done ? (a.due || '9999').localeCompare(b.due || '9999') : a.done ? 1 : -1));

  const buildBriefing = async () => {
    setBriefingBusy(true);
    setBriefingError('');
    try {
      const rawEvents = await window.sky.read('calendar/events.json');
      let events: any[] = [];
      try { events = rawEvents ? JSON.parse(rawEvents) : []; } catch { events = []; }
      const todays = events.filter((e) => e.date === today);
      const daily = await window.sky.read(`notes/daily/${today}.md`);
      const prompt = [
        `Today is ${today}.`,
        `Calendar today: ${todays.length ? todays.map((e) => `${e.time ?? ''} ${e.title}${e.notes ? ` (${e.notes})` : ''}`).join('; ') : 'nothing scheduled'}.`,
        `Open tasks: ${open.length ? open.map((t) => `${t.title}${t.due ? ` (due ${t.due})` : ''}`).join('; ') : 'none'}.`,
        `Overdue: ${overdue.length ? overdue.map((t) => t.title).join('; ') : 'none'}.`,
        `Today's note:\n${(daily ?? '').slice(0, 3000) || '(empty)'}`,
        '',
        'Write a short morning briefing: the three most important things today, any risks, and one suggested first action. Use markdown bullets. Be specific and do not invent events.',
      ].join('\n');
      const msg = await chatCompletion(settings.baseUrl, settings.apiKey, settings.model, [
        { role: 'system', content: 'You are a concise, practical assistant for a small business owner.' },
        { role: 'user', content: prompt },
      ]);
      setBriefing(msg?.content || '(no response)');
    } catch (e: any) {
      setBriefingError(`Briefing failed: ${e?.message ?? e}`);
    } finally {
      setBriefingBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 900 }}>
      <div className="row" style={{ gap: 24, flexWrap: 'wrap' }}>
        <div className="card" style={{ flex: 1, minWidth: 150 }}>
          <div className="muted">Open</div><strong style={{ fontSize: 24 }}>{open.length}</strong>
        </div>
        <div className="card" style={{ flex: 1, minWidth: 150 }}>
          <div className="muted">Due today</div><strong style={{ fontSize: 24 }}>{dueToday.length}</strong>
        </div>
        <div className="card" style={{ flex: 1, minWidth: 150 }}>
          <div className="muted">Overdue</div><strong style={{ fontSize: 24, color: overdue.length ? 'var(--bad)' : undefined }}>{overdue.length}</strong>
        </div>
      </div>

      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
          <h3 style={{ margin: 0 }}>Add task</h3>
          <button className="btn primary" onClick={buildBriefing} disabled={briefingBusy}>{briefingBusy ? 'Thinking…' : 'Morning briefing'}</button>
        </div>
        <div className="grid2">
          <input className="input" placeholder="What needs doing?" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })}
            onKeyDown={(e) => { if (e.key === 'Enter') add(); }} />
          <input className="input" type="date" value={form.due} onChange={(e) => setForm({ ...form, due: e.target.value })} />
          <input className="input" placeholder="Notes (optional)" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
        </div>
        <div style={{ marginTop: 10 }}>
          <button className="btn primary" onClick={add}>Add task</button>
        </div>
        {briefingError && <div className="muted" style={{ marginTop: 10, color: 'var(--bad)' }}>{briefingError}</div>}
        {briefing && (
          <div style={{ marginTop: 10 }}>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <strong>Briefing</strong>
              <button className="btn" onClick={() => setBriefing('')}>Clear</button>
            </div>
            <div className="card" style={{ marginTop: 6 }} dangerouslySetInnerHTML={{ __html: renderMd(briefing) }} />
          </div>
        )}
      </div>

      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
          <h3 style={{ margin: 0 }}>Tasks</h3>
          <div className="row" style={{ gap: 6 }}>
            {['open', 'done', 'all'].map((f) => (
              <button key={f} className={`btn ${filter === f ? 'primary' : ''}`} onClick={() => setFilter(f)}>{f}</button>
            ))}
          </div>
        </div>
        <div className="list">
          {visible.map((t) => (
            <div key={t.id} className="listitem" style={{ alignItems: 'flex-start' }}>
              <input type="checkbox" checked={t.done} onChange={() => toggle(t.id)} style={{ marginTop: 3 }} aria-label={`Mark ${t.title} done`} />
              <div style={{ flex: 1 }}>
                <div style={{ textDecoration: t.done ? 'line-through' : undefined, opacity: t.done ? 0.6 : 1 }}>{t.title}</div>
                <div className="muted" style={{ fontSize: 12 }}>
                  {t.due ? `Due ${t.due}` : 'No due date'}
                  {t.notes ? ` · ${t.notes}` : ''}
                </div>
              </div>
              <button className="btn danger" onClick={() => remove(t.id)}>Delete</button>
            </div>
          ))}
          {visible.length === 0 && <div className="empty">No tasks here</div>}
        </div>
      </div>
    </div>
  );
}
