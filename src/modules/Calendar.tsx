import React, { useEffect, useState } from 'react';

type Evt = { id: string; title: string; date: string; time?: string; notes?: string };

const FILE = 'calendar/events.json';

export default function CalendarModule() {
  const [events, setEvents] = useState<Evt[]>([]);
  const [cursor, setCursor] = useState(new Date());
  const [form, setForm] = useState({ title: '', date: '', time: '', notes: '' });

  const load = async () => {
    const raw = await window.sky.read(FILE);
    try { setEvents(raw ? JSON.parse(raw) : []); } catch { setEvents([]); }
  };
  const persist = async (next: Evt[]) => { setEvents(next); await window.sky.write(FILE, JSON.stringify(next, null, 2)); };

  useEffect(() => { load(); }, []);

  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const first = new Date(year, month, 1);
  const startDay = first.getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const cells: (number | null)[] = [];
  for (let i = 0; i < startDay; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);

  const iso = (d: number) => `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const eventsOn = (d: number) => events.filter((e) => e.date === iso(d));

  const add = async () => {
    if (!form.title || !form.date) return;
    const e: Evt = { id: Date.now().toString(), title: form.title, date: form.date, time: form.time, notes: form.notes };
    await persist([...events, e]);
    setForm({ title: '', date: '', time: '', notes: '' });
  };
  const del = async (id: string) => { await persist(events.filter((e) => e.id !== id)); };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
          <button className="btn" onClick={() => setCursor(new Date(year, month - 1, 1))}>← Prev</button>
          <h2 style={{ margin: 0, fontSize: 16 }}>{cursor.toLocaleString('default', { month: 'long', year: 'numeric' })}</h2>
          <button className="btn" onClick={() => setCursor(new Date(year, month + 1, 1))}>Next →</button>
        </div>
        <div className="calendar-grid">
          {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
            <div key={d} className="muted" style={{ textAlign: 'center', fontWeight: 600 }}>{d}</div>
          ))}
          {cells.map((d, i) => (
            <div key={i} className="calday">
              {d !== null && (
                <>
                  <div className="num">{d}</div>
                  {eventsOn(d).map((e) => (
                    <div key={e.id} className="calevent" title={e.notes} onClick={() => { if (confirm(`Delete "${e.title}"?`)) del(e.id); }}>
                      {e.time ? e.time + ' ' : ''}{e.title}
                    </div>
                  ))}
                </>
              )}
            </div>
          ))}
        </div>
      </div>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Add event</h3>
        <div className="grid2">
          <input className="input" placeholder="Title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          <input className="input" type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
          <input className="input" type="time" value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} />
          <input className="input" placeholder="Notes" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
        </div>
        <div style={{ marginTop: 10 }}>
          <button className="btn primary" onClick={add}>Add event</button>
        </div>
      </div>
    </div>
  );
}