import React, { useEffect, useRef, useState } from 'react';
import CodeEditor from '../components/CodeEditor';

type Entry = { name: string; isDir: boolean; path: string };
type FreebuffProject = { id: string; name: string; path: string; updatedAt: string };
type FreebuffInfo = { root: string | null; isDefault: boolean; projects: FreebuffProject[]; error?: string };

const LANGS = ['javascript', 'typescript', 'python', 'bash', 'json', 'markdown', 'text'] as const;
const ROOT_KEY = 'sky-project-root';

function languageFor(file: string): string {
  const ext = file.split('.').pop()?.toLowerCase();
  if (ext === 'py') return 'python';
  if (ext === 'ts' || ext === 'tsx') return 'typescript';
  if (ext === 'js' || ext === 'mjs' || ext === 'jsx') return 'javascript';
  if (ext === 'json') return 'json';
  if (ext === 'md') return 'markdown';
  if (ext === 'sh') return 'bash';
  return 'text';
}

export default function CodeModule() {
  const [project, setProject] = useState<string | null>(() => localStorage.getItem(ROOT_KEY));
  const [path, setPath] = useState('scripts');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [content, setContent] = useState('');
  const [dirty, setDirty] = useState(false);
  const [lang, setLang] = useState('javascript');
  const [runCmd, setRunCmd] = useState('node script.js');
  const [output, setOutput] = useState('');
  const [running, setRunning] = useState(false);
  const [gitOut, setGitOut] = useState('');
  const [gitBusy, setGitBusy] = useState(false);
  const [freebuff, setFreebuff] = useState<FreebuffInfo>({ root: null, isDefault: false, projects: [] });
  const [freebuffError, setFreebuffError] = useState('');
  const [freebuffBusy, setFreebuffBusy] = useState(false);
  const contentRef = useRef('');
  contentRef.current = content;

  const inProject = !!project;

  const loadDir = async (p: string, proj: string | null = project) => {
    setEntries(proj ? await window.sky.projectList(p) : await window.sky.list(p));
    setPath(p);
  };

  const refreshFreebuff = async (link = false) => {
    setFreebuffBusy(true);
    try {
      const info = link ? await window.sky.linkFreebuffRoot() : await window.sky.freebuffProjects();
      setFreebuff(info);
      setFreebuffError(info.error ?? '');
    } catch {
      setFreebuffError('Could not read the Freebuff projects folder.');
    } finally {
      setFreebuffBusy(false);
    }
  };

  useEffect(() => {
    if (project) loadDir(project, project);
    else loadDir('scripts', null);
    refreshFreebuff();
  }, []);

  useEffect(() => {
    const off = window.sky.onFreebuffChanged(() => { void refreshFreebuff(); });
    return off;
  }, []);

  const openFile = async (p: string) => {
    if (dirty && selected) await saveFile(selected, contentRef.current);
    const c = inProject ? await window.sky.projectRead(p) : await window.sky.read(p);
    setSelected(p);
    setContent(c ?? '');
    setDirty(false);
    setLang(languageFor(p));
  };

  const saveFile = async (file: string, body: string) => {
    if (inProject) return await window.sky.projectWrite(file, body);
    return await window.sky.write(file, body);
  };

  const save = async () => {
    if (!selected) return;
    const toSave = contentRef.current;
    await saveFile(selected, toSave);
    setDirty(contentRef.current !== toSave);
  };

  // Autosave: write shortly after typing stops, without clobbering newer edits.
  useEffect(() => {
    if (!selected || !dirty) return;
    const t = setTimeout(save, 800);
    return () => clearTimeout(t);
  }, [selected, content, dirty]);

  const activateProject = async (dir: string) => {
    localStorage.setItem(ROOT_KEY, dir);
    setProject(dir);
    setSelected(null);
    setContent('');
    setGitOut('');
    await loadDir(dir, dir);
  };

  const openProject = async () => {
    const dir = await window.sky.openProject();
    if (dir) await activateProject(dir);
  };

  const useLocalScripts = async () => {
    localStorage.removeItem(ROOT_KEY);
    setProject(null);
    setSelected(null);
    setContent('');
    setGitOut('');
    await loadDir('scripts', null);
  };

  const switchProject = async (dir: string) => {
    if (!dir) return useLocalScripts();
    if (dir === project) return;
    await activateProject(dir);
  };

  const currentName = freebuff.projects.find((p) => p.path === project)?.name
    ?? (project ? project.split(/[\\/]/).filter(Boolean).pop() ?? project : 'Local scripts');
  const rootLabel = freebuff.root?.replace(/\\/g, '/').replace(/^.*?(\/\.config\/.*)$/, '…$1') ?? '';

  const newFile = async () => {
    const name = prompt('New file name (relative path):');
    if (!name) return;
    const file = inProject ? path + '/' + name : (path === 'scripts' ? 'scripts' : path) + '/' + name;
    await saveFile(file, '');
    await loadDir(path);
    await openFile(file);
  };

  const run = async () => {
    if (!inProject && !project) {
      setRunning(true);
      setOutput('Running…');
      const r = await window.sky.runScript({ command: runCmd, cwd: '.', timeoutMs: 60000 });
      setOutput((r.ok ? r.stdout : r.stderr) + (r.stderr && r.ok ? '\n--- stderr ---\n' + r.stderr : ''));
      setRunning(false);
      return;
    }
    if (!project) return;
    setRunning(true);
    setOutput('Running…');
    const r = await window.sky.projectRun(runCmd, project);
    setOutput((r.ok ? r.stdout : r.stderr) + (r.stderr && r.ok ? '\n--- stderr ---\n' + r.stderr : ''));
    setRunning(false);
  };

  const gitStatus = async () => {
    if (!project) return;
    setGitBusy(true);
    setGitOut(await window.sky.projectGit(project, ['status', '--porcelain']));
    setGitBusy(false);
  };

  const gitDiff = async () => {
    if (!project) return;
    setGitBusy(true);
    const rel = selected ? selected.replace(project, '').replace(/^[\\/]/, '') : '';
    setGitOut(await window.sky.projectGit(project, rel ? ['diff', '--', rel] : ['diff']));
    setGitBusy(false);
  };

  const goUp = () => {
    if (!inProject && path === 'scripts') return;
    if (inProject && path === project) return;
    const parts = path.split(/[\\/]/);
    parts.pop();
    loadDir(parts.join('/') || (inProject ? project! : 'scripts'));
  };

  const label = (p: string) => (project ? p.replace(project, '').replace(/^[\\/]/, '') || '.' : p);

  return (
    <div className="split" style={{ height: 'calc(100vh - 120px)' }}>
      <div className="pane card">
        <div className="row" style={{ marginBottom: 6, flexWrap: 'nowrap' }}>
          <select
            className="input"
            aria-label="Switch project"
            value={project ?? ''}
            disabled={freebuffBusy}
            onChange={(e) => void switchProject(e.target.value)}
          >
            <option value="">Local scripts</option>
            {freebuff.projects.map((p) => <option key={p.path} value={p.path}>{p.name}</option>)}
            {project && !freebuff.projects.some((p) => p.path === project) && (
              <option value={project}>{currentName} · linked folder</option>
            )}
          </select>
          <button className="btn" onClick={() => void refreshFreebuff()} disabled={freebuffBusy} title="Rescan Freebuff projects" aria-label="Rescan Freebuff projects">↻</button>
        </div>
        <div className="row" style={{ marginBottom: 6, justifyContent: 'space-between', gap: 6 }}>
          <span className="muted" style={{ fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={freebuff.root ?? ''}>
            {freebuff.root ? `Freebuff · ${freebuff.projects.length} project${freebuff.projects.length === 1 ? '' : 's'} · ${rootLabel}` : 'Freebuff projects folder not found'}
          </span>
          <button className="btn" style={{ padding: '2px 6px', fontSize: 11 }} onClick={() => void refreshFreebuff(true)} disabled={freebuffBusy}>
            {freebuff.isDefault ? 'Change…' : 'Locate…'}
          </button>
        </div>
        {freebuffError && <div className="muted" style={{ fontSize: 11, color: 'var(--danger, #d66)', marginBottom: 6 }}>{freebuffError}</div>}
        <div className="row" style={{ marginBottom: 8, flexWrap: 'wrap' }}>
          <button className="btn" onClick={goUp} aria-label="Up one folder">↑</button>
          <button className="btn primary" onClick={newFile}>+ File</button>
          <button className="btn" onClick={openProject}>Open folder…</button>
        </div>
        <div className="row" style={{ marginBottom: 8, justifyContent: 'space-between' }}>
          <span className="muted" title={path}>{inProject ? label(path) : path}</span>
          {inProject && <button className="btn" style={{ padding: '2px 6px', fontSize: 11 }} onClick={useLocalScripts}>Local scripts</button>}
        </div>
        <div className="list">
          {entries.map((e) => (
            <div key={e.path} className={`listitem ${selected === e.path ? 'active' : ''}`}
              onClick={() => e.isDir ? loadDir(e.path) : openFile(e.path)}>
              <span>{e.isDir ? '📁' : '📄'} {e.name}</span>
            </div>
          ))}
          {entries.length === 0 && <div className="empty">{inProject ? 'Empty project folder' : 'Empty'}</div>}
        </div>
      </div>
      <div className="pane card" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {selected ? (
          <>
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="muted">{label(selected)}{!dirty && selected ? ' · saved' : ''}</span>
              <div className="row">
                <select className="input" style={{ width: 140 }} value={lang} onChange={(e) => setLang(e.target.value)}>
                  {LANGS.map((l) => <option key={l}>{l}</option>)}
                </select>
                {dirty && <span className="badge">unsaved</span>}
                <button className="btn primary" onClick={save} disabled={!dirty}>Save</button>
              </div>
            </div>
            <CodeEditor value={content} language={lang} onChange={(v) => { setContent(v); setDirty(true); }} />
            <div className="row">
              <input className="input" style={{ flex: 1 }} value={runCmd} onChange={(e) => setRunCmd(e.target.value)} placeholder="Run command" />
              <button className="btn primary" onClick={run} disabled={running}>{running ? 'Running…' : 'Run'}</button>
            </div>
            <div className="muted">Runs without a shell: command chaining and redirection (&amp; ; | &gt; &lt;) are disabled.</div>
            <pre className="output">{output}</pre>
          </>
        ) : (
          <div className="empty">{inProject ? 'Select a file in the project' : 'Select or create a script'}</div>
        )}
        {inProject && (
          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 8 }}>
            <div className="row" style={{ gap: 8 }}>
              <strong style={{ fontSize: 13 }}>Git</strong>
              <button className="btn" onClick={gitStatus} disabled={gitBusy}>Status</button>
              <button className="btn" onClick={gitDiff} disabled={gitBusy}>Diff{selected ? ' file' : ''}</button>
            </div>
            <pre className="output" style={{ maxHeight: 180 }}>{gitOut || 'Git output appears here.'}</pre>
          </div>
        )}
      </div>
    </div>
  );
}
