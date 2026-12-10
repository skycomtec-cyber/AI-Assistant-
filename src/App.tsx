import React, { useEffect, useRef, useState } from 'react';
import { useSettings } from './store';
import { MessageSquare, Notebook, Calendar, Code2, Zap, Settings, ListTodo, Search, Sparkles, Bot } from 'lucide-react';
import { startReminders } from './lib/reminders';
import { startScheduler } from './lib/scheduler';
import { startKnowledgeAutoSync } from './lib/knowledge';
import { setOllamaKeepAlive, warmUpModel } from './lib/ai';
import logo from './assets/skycomtec-logo.webp';

// Lazy modules keep the initial bundle small (Monaco is only fetched for Code).
const ChatModule = React.lazy(() => import('./modules/Chat'));
const SkillsModule = React.lazy(() => import('./modules/Skills'));
const AgentsModule = React.lazy(() => import('./modules/Agents'));
const NotesModule = React.lazy(() => import('./modules/Notes'));
const CalendarModule = React.lazy(() => import('./modules/Calendar'));
const CodeModule = React.lazy(() => import('./modules/Code'));
const AutomationsModule = React.lazy(() => import('./modules/Automations'));
const TasksModule = React.lazy(() => import('./modules/Tasks'));
const SettingsModule = React.lazy(() => import('./modules/Settings'));

const NAV = [
  { id: 'chat', label: 'Chat', icon: MessageSquare },
  { id: 'skills', label: 'Skills', icon: Sparkles },
  { id: 'agents', label: 'Agents', icon: Bot },
  { id: 'notes', label: 'Notes', icon: Notebook },
  { id: 'calendar', label: 'Calendar', icon: Calendar },
  { id: 'code', label: 'Code', icon: Code2 },
  { id: 'tasks', label: 'Tasks', icon: ListTodo },
  { id: 'automations', label: 'Automations', icon: Zap },
  { id: 'settings', label: 'Settings', icon: Settings },
];

const SEARCH_MODULES = [
  { id: 'notes', label: 'Notes', path: 'notes' },
  { id: 'code', label: 'Scripts', path: 'scripts' },
  { id: 'chat', label: 'Chats', path: 'chat' },
  { id: 'calendar', label: 'Calendar', path: 'calendar' },
  { id: 'tasks', label: 'Tasks', path: 'tasks' },
];

type Hit = { module: string; label: string; path: string; snippet: string };

export default function App() {
  const [view, setView] = useState('chat');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Hit[]>([]);
  const [searching, setSearching] = useState(false);
  const [hitIndex, setHitIndex] = useState(0);
  const searchBtnRef = useRef<HTMLButtonElement>(null);
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickText, setQuickText] = useState('');
  const backgroundPath = useSettings((s) => s.backgroundPath);
  const [bgUrl, setBgUrl] = useState('');
  const loadSecrets = useSettings((s) => s.loadSecrets);
  const loadSettings = useSettings((s) => s.loadSettings);
  const keepAlive = useSettings((s) => s.ollamaKeepAlive);
  // Read the stay from Settings, so the warm-up and the chat requests use the
  // same value.
  useEffect(() => { setOllamaKeepAlive(keepAlive); }, [keepAlive]);
  // Load the local model once the settings are known, so a quiet pause does not
  // end with a slow first reply. Any other provider is ignored, and the switch
  // in Settings stops this on a PC with little memory.
  useEffect(() => {
    void (async () => {
      await loadSettings();
      void loadSecrets();
      const st = useSettings.getState();
      if (st.ollamaWarmUp) void warmUpModel(st.baseUrl, st.model);
    })();
  }, [loadSettings, loadSecrets]);

  useEffect(() => {
    let live = true;
    if (!backgroundPath) { setBgUrl(''); return; }
    window.sky.readImage(backgroundPath).then((data) => { if (live) setBgUrl(data ?? ''); });
    return () => { live = false; };
  }, [backgroundPath]);

  useEffect(() => {
    window.sky.onQuickCapture(() => setQuickOpen(true));
  }, []);

  useEffect(() => startReminders(), []);
  useEffect(() => {
    const stop = startScheduler();
    return () => { stop(); };
  }, []);
  useEffect(() => {
    const stop = startKnowledgeAutoSync();
    return () => { stop(); };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      } else if (e.key === 'Escape') {
        setPaletteOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!query.trim()) { setResults([]); return; }
    const t = setTimeout(async () => {
      setSearching(true);
      const lists = await Promise.all(SEARCH_MODULES.map(async (m) => {
        try {
          const r = await window.sky.search(m.path, query);
          return r.map((x) => ({ module: m.id, label: m.label, path: x.path, snippet: x.snippet }));
        } catch { return []; }
      }));
      setResults(lists.flat().slice(0, 30));
      setHitIndex(0);
      setSearching(false);
    }, 250);
    return () => clearTimeout(t);
  }, [query]);

  const openHit = (h: Hit) => {
    setView(h.module);
    setPaletteOpen(false);
    setQuery('');
    searchBtnRef.current?.focus();
  };

  const closePalette = () => {
    setPaletteOpen(false);
    searchBtnRef.current?.focus();
  };

  /** Arrow keys move through the hits; Enter opens the chosen one. */
  const onPaletteKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown' && results.length) {
      e.preventDefault();
      setHitIndex((i) => (i + 1) % results.length);
    } else if (e.key === 'ArrowUp' && results.length) {
      e.preventDefault();
      setHitIndex((i) => (i - 1 + results.length) % results.length);
    } else if (e.key === 'Enter' && results[hitIndex]) {
      e.preventDefault();
      openHit(results[hitIndex]);
    }
  };

  const saveQuickNote = async () => {
    const text = quickText.trim();
    if (!text) return;
    const existing = (await window.sky.read('notes/quick-notes.md')) ?? '# Quick notes\n';
    await window.sky.write('notes/quick-notes.md', `${existing}\n## ${new Date().toLocaleString()}\n${text}\n`);
    setQuickText('');
    setQuickOpen(false);
  };

  return (
    <div
      className={`app ${bgUrl ? 'has-bg' : ''}`}
      style={bgUrl ? { backgroundImage: `linear-gradient(rgba(15,17,21,0.8), rgba(15,17,21,0.8)), url("${bgUrl}")` } : undefined}
    >
      <aside className="sidebar">
        <div className="brand"><img className="brand-logo" src={logo} alt="Skycomtec Assistant" /></div>
        {NAV.map((n) => {
          const Icon = n.icon;
          return (
            <button key={n.id} className={`navbtn ${view === n.id ? 'active' : ''}`} onClick={() => setView(n.id)}>
              <Icon size={16} /> {n.label}
            </button>
          );
        })}
        <div style={{ marginTop: 'auto' }} className="muted">Local-first · private on this PC</div>
      </aside>
      <main className="main">
        <header className="header">
          <h1>{NAV.find((n) => n.id === view)?.label}</h1>
          <div className="row" style={{ gap: 8 }}>
            <button ref={searchBtnRef} className="btn" onClick={() => setPaletteOpen(true)}><Search size={13} /> Search <span className="kbd">Ctrl+K</span></button>
            <span className="badge">Skycomtec</span>
          </div>
        </header>
        <div className="content">
          <React.Suspense fallback={<div className="empty">Loading…</div>}>
            {view === 'chat' && <ChatModule />}
            {view === 'skills' && <SkillsModule onOpenChat={() => setView('chat')} />}
            {view === 'agents' && <AgentsModule onOpenChat={() => setView('chat')} />}
            {view === 'notes' && <NotesModule />}
            {view === 'calendar' && <CalendarModule />}
            {view === 'code' && <CodeModule />}
            {view === 'tasks' && <TasksModule />}
            {view === 'automations' && <AutomationsModule />}
            {view === 'settings' && <SettingsModule />}
          </React.Suspense>
        </div>
      </main>
      {paletteOpen && (
        <div className="palette-backdrop" onClick={closePalette}>
          <div className="palette" role="dialog" aria-modal="true" aria-label="Search" onClick={(e) => e.stopPropagation()}>
            <input
              autoFocus
              className="input"
              aria-label="Search notes, scripts, chats and calendar"
              aria-controls="palette-results"
              aria-activedescendant={results[hitIndex] ? `palette-hit-${hitIndex}` : undefined}
              placeholder="Search notes, scripts, chats, calendar…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={onPaletteKey}
            />
            <div className="palette-results" id="palette-results" role="listbox">
              {searching && <div className="muted" style={{ padding: 10 }}>Searching…</div>}
              {!searching && query.trim() && results.length === 0 && <div className="muted" style={{ padding: 10 }}>No matches</div>}
              {results.map((h, i) => (
                <div key={i} id={`palette-hit-${i}`} className="palette-hit" role="option" aria-selected={i === hitIndex}
                  tabIndex={-1} onClick={() => openHit(h)} onMouseEnter={() => setHitIndex(i)}
                  style={i === hitIndex ? { background: 'rgba(255,255,255,0.07)' } : undefined}>
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <strong>{h.path}</strong>
                    <span className="badge">{h.label}</span>
                  </div>
                  <div className="muted" style={{ marginTop: 2 }}>{h.snippet}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
      {quickOpen && (
        <div className="palette-backdrop" onClick={() => setQuickOpen(false)}>
          <div className="palette" role="dialog" aria-modal="true" aria-label="Quick note" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>Quick note</h3>
            <textarea
              autoFocus
              className="textarea"
              aria-label="Quick note text"
              placeholder="Capture a thought…"
              value={quickText}
              onChange={(e) => setQuickText(e.target.value)}
              onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') saveQuickNote(); }}
            />
            <div className="row" style={{ marginTop: 10, justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setQuickOpen(false)}>Cancel</button>
              <button className="btn primary" onClick={saveQuickNote}>Save to notes</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}