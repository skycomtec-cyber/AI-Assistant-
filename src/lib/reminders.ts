// Local calendar reminders: checks events every 30s and raises a desktop
// notification 10 minutes before and at the event time.

const FILE = 'calendar/events.json';
const SENT_KEY = 'sky-reminders-sent';

type Evt = { id: string; title: string; date: string; time?: string; notes?: string };

function loadSent(): Set<string> {
  try {
    const list = JSON.parse(localStorage.getItem(SENT_KEY) || '[]');
    return new Set(Array.isArray(list) ? list : []);
  } catch {
    return new Set();
  }
}

function saveSent(sent: Set<string>) {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const keep = [...sent].filter((k) => {
    const d = new Date(`${k.split('|')[1]}T00:00:00`);
    return !Number.isNaN(d.getTime()) && d >= start;
  });
  localStorage.setItem(SENT_KEY, JSON.stringify(keep));
}

export function startReminders() {
  let stopped = false;

  const tick = async () => {
    if (stopped) return;
    const raw = await window.sky.read(FILE);
    let events: Evt[] = [];
    try { events = raw ? JSON.parse(raw) : []; } catch { return; }

    const now = Date.now();
    const sent = loadSent();
    for (const e of events) {
      if (!e.time || !e.date) continue;
      const at = new Date(`${e.date}T${e.time}:00`).getTime();
      if (Number.isNaN(at)) continue;
      for (const [kind, offset] of [['10m', 10 * 60000], ['now', 0]] as const) {
        const key = `${e.id}|${e.date}|${e.time}|${kind}`;
        if (sent.has(key)) continue;
        const fireAt = at - offset;
        if (now >= fireAt && now < fireAt + 60000) {
          sent.add(key);
          await window.sky.notify(
            kind === 'now' ? `Now: ${e.title}` : `In 10 minutes: ${e.title}`,
            e.notes || `${e.date} ${e.time}`,
          );
        }
      }
    }
    saveSent(sent);
  };

  tick();
  const id = setInterval(tick, 30000);
  return () => {
    stopped = true;
    clearInterval(id);
  };
}