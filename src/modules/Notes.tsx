import React, { useEffect, useRef, useState } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';

function renderMd(text: string): string {
  try { return DOMPurify.sanitize(marked.parse(text) as string); }
  catch { return DOMPurify.sanitize(text); }
}

type Entry = { name: string; isDir: boolean; path: string };

export default function NotesModule() {
  const [path, setPath] = useState('');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [content, setContent] = useState('');
  const [dirty, setDirty] = useState(false);
  const [preview, setPreview] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<{ path: string; snippet: string }[]>([]);
  const [backlinks, setBacklinks] = useState<{ path: string; snippet: string }[]>([]);
  const contentRef = useRef('');
  contentRef.current = content;

  const loadDir = async (p: string) => {
    const e = await window.sky.list(p);
    setEntries(e);
    setPath(p);
  };
  useEffect(() => { loadDir('notes'); }, []);
  useEffect(() => {
    if (!query.trim()) { setResults([]); return; }
    const t = setTimeout(async () => {
      const r = await window.sky.search('notes', query);
      setResults(r);
    }, 250);
    return () => clearTimeout(t);
  }, [query]);

  const openFile = async (p: string) => {
    if (dirty && selected) await window.sky.write(selected, contentRef.current);
    const c = await window.sky.read(p);
    setSelected(p);
    setContent(c ?? '');
    setDirty(false);
  };

  const save = async () => {
    if (!selected) return;
    const toSave = contentRef.current;
    await window.sky.write(selected, toSave);
    setDirty(contentRef.current !== toSave);
  };

  // Autosave: write shortly after typing stops, without clobbering newer edits.
  useEffect(() => {
    if (!selected || !dirty) return;
    const t = setTimeout(save, 800);
    return () => clearTimeout(t);
  }, [selected, content, dirty]);

  const newFile = async () => {
    const name = prompt('New note filename (e.g. today.md):');
    if (!name) return;
    const p = (path ? path + '/' : 'notes/') + name;
    await window.sky.write(p, '# ' + name.replace(/\.md$/, '') + '\n');
    await loadDir(path || 'notes');
    await openFile(p);
  };

  const openDaily = async () => {
    const d = new Date();
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const p = `notes/daily/${iso}.md`;
    if (!(await window.sky.exists(p))) await window.sky.write(p, `# ${iso}\n\n`);
    await loadDir('notes');
    await openFile(p);
  };

  useEffect(() => {
    if (!selected) { setBacklinks([]); return; }
    const name = selected.split('/').pop()?.replace(/\.md$/i, '') ?? '';
    if (!name) return;
    let stale = false;
    window.sky.search('notes', `[[${name}]]`).then((r) => {
      if (!stale) setBacklinks(r.filter((x) => x.path !== selected));
    });
    return () => { stale = true; };
  }, [selected]);

  const newFolder = async () => {
    const name = prompt('New folder name:');
    if (!name) return;
    const p = (path ? path + '/' : 'notes/') + name;
    await window.sky.write(p + '/.keep', '');
    await loadDir(path || 'notes');
  };

  const goUp = () => {
    if (path === 'notes' || path === '') return;
    const parts = path.split('/');
    parts.pop();
    loadDir(parts.join('/') || 'notes');
  };

  return (
    <div className="split" style={{ height: 'calc(100vh - 120px)' }}>
      <div className="pane card">
        <div className="row" style={{ marginBottom: 8 }}>
          <button className="btn" onClick={goUp}>↑ Up</button>
          <button className="btn primary" onClick={newFile}>+ Note</button>
          <button className="btn" onClick={newFolder}>+ Folder</button>
          <button className="btn" onClick={openDaily}>Today</button>
        </div>
        <div className="muted" style={{ marginBottom: 8 }}>{path || 'notes'}</div>
        <input className="input" style={{ marginBottom: 8 }} placeholder="Search notes…" value={query} onChange={(e) => setQuery(e.target.value)} />
        {query.trim() && results.length > 0 && (
          <div className="list" style={{ marginBottom: 8, maxHeight: 160, overflow: 'auto' }}>
            {results.map((r) => (
              <div key={r.path} className="listitem" onClick={() => openFile(r.path)}>
                <div style={{ overflow: 'hidden' }}>
                  <div style={{ fontSize: 12, fontWeight: 600 }}>{r.path}</div>
                  <div className="muted" style={{ fontSize: 11, whiteSpace: 'nowrap', textOverflow: 'ellipsis', overflow: 'hidden' }}>{r.snippet}</div>
                </div>
              </div>
            ))}
          </div>
        )}
        <div className="list">
          {entries.map((e) => (
            <div key={e.path} className={`listitem ${selected === e.path ? 'active' : ''}`}
              onClick={() => e.isDir ? loadDir(e.path) : openFile(e.path)}>
              <span>{e.isDir ? '📁' : '📄'} {e.name}</span>
            </div>
          ))}
          {entries.length === 0 && <div className="empty">Empty folder</div>}
        </div>
      </div>
      <div className="pane card" style={{ display: 'flex', flexDirection: 'column' }}>
        {selected ? (
          <>
            <div className="row" style={{ marginBottom: 8, justifyContent: 'space-between' }}>
              <span className="muted">{selected}</span>
              <div className="row">
                {dirty && <span className="badge">unsaved</span>}
                <button className="btn primary" onClick={save} disabled={!dirty}>Save</button>
                <button className="btn" onClick={() => window.sky.openPath(selected)}>Open in OS</button>
              </div>
            </div>
            <div className="row" style={{ marginBottom: 6 }}>
              <button className={`btn ${preview ? 'primary' : ''}`} onClick={() => setPreview((p) => !p)}>{preview ? 'Edit' : 'Preview'}</button>
            </div>
            {backlinks.length > 0 && (
              <div className="muted" style={{ marginBottom: 6 }}>
                Backlinks: {backlinks.map((b) => (
                  <button key={b.path} className="btn" style={{ padding: '2px 7px', marginRight: 5, fontSize: 11 }} onClick={() => openFile(b.path)}>
                    {b.path.replace(/^notes\//, '')}
                  </button>
                ))}
              </div>
            )}
            {preview ? (
              <div className="card" style={{ flex: 1, minHeight: 0, overflow: 'auto' }} dangerouslySetInnerHTML={{ __html: renderMd(content) }} />
            ) : (
              <textarea className="textarea" style={{ flex: 1, minHeight: 0 }} value={content}
                onChange={(e) => { setContent(e.target.value); setDirty(true); }} />
            )}
          </>
        ) : (
          <div className="empty">Select or create a note</div>
        )}
      </div>
    </div>
  );
}