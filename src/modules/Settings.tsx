import React, { useEffect, useState } from 'react';
import { useSettings } from '../store';
import { loadUsage, resetUsage, Usage } from '../lib/usage';
import { KnowledgeIndex, buildIndex, indexSummary, loadIndex } from '../lib/knowledge';
import { canSpeak, findVoice, listVoices, stopSpeech } from '../lib/speech';
import { OLLAMA_PRESET } from '../lib/ai';
import { blobToWav } from '../lib/wav';

type Backup = { name: string; path: string; files: number | null; createdAt: string | null };

export default function SettingsModule() {
  const s = useSettings();
  const [root, setRoot] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [searxUrl, setSearxUrl] = useState('');
  const [encAvailable, setEncAvailable] = useState(true);
  const [backupStatus, setBackupStatus] = useState('');
  const [shortcut, setShortcut] = useState<string | null>(null);
  const [bgError, setBgError] = useState('');
  const [updateStatus, setUpdateStatus] = useState('');
  const [updateVersion, setUpdateVersion] = useState('');
  const [usage, setUsage] = useState<Usage>({ promptTokens: 0, completionTokens: 0, requests: 0 });
  const [index, setIndex] = useState<KnowledgeIndex | null>(null);
  const [indexStatus, setIndexStatus] = useState('');
  const [indexBusy, setIndexBusy] = useState(false);
  const [backups, setBackups] = useState<Backup[]>([]);
  const [backupMsg, setBackupMsg] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [aiStatus, setAiStatus] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [feedUrl, setFeedUrl] = useState('');
  const [feedStatus, setFeedStatus] = useState('');
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [voices, setVoices] = useState<{ name: string; lang: string }[]>([]);
  const [whisperStatus, setWhisperStatus] = useState('');
  const [whisperBusy, setWhisperBusy] = useState(false);
  const [micStatus, setMicStatus] = useState('');
  const [micBusy, setMicBusy] = useState(false);
  const [mics, setMics] = useState<{ id: string; label: string }[]>([]);
  const [server, setServer] = useState<WhisperServerStatus | null>(null);
  const [serverBusy, setServerBusy] = useState(false);
  const [loginBusy, setLoginBusy] = useState(false);
  const [serverMsg, setServerMsg] = useState('');
  const [setupMsg, setSetupMsg] = useState('');
  const [dictShortcut, setDictShortcut] = useState<string | null>(null);

  const refreshInfo = () => { window.sky.appInfo().then(setInfo).catch(() => setInfo(null)); };

  useEffect(() => {
    refreshInfo();
    window.sky.dataRoot().then(setRoot);
    window.sky.secretsAvailable().then(setEncAvailable);
    loadUsage().then(setUsage);
    loadIndex().then(setIndex);
    window.sky.backupList().then(setBackups);
    window.sky.quickCaptureShortcut().then((v) => setShortcut(v ? v.replace('CommandOrControl', 'Ctrl') : null));
    window.sky.dictationShortcut().then((v) => setDictShortcut(v ? v.replace('CommandOrControl', 'Ctrl') : null));
    window.sky.read('settings/update.json').then((raw) => {
      if (!raw) return;
      try { setFeedUrl(JSON.parse(raw).url ?? ''); } catch { /* ignore */ }
    });
    window.sky.onUpdateStatus((st: any) => {
      if (st.status === 'available') { setUpdateStatus('Update available: ' + st.version); setUpdateVersion(st.version); }
      else if (st.status === 'downloaded') { setUpdateStatus('Downloaded ' + st.version + ' — ready to install'); setUpdateVersion(st.version); }
      else if (st.status === 'none') setUpdateStatus('You are up to date.');
      else if (st.status === 'checking') setUpdateStatus('Checking…');
      else if (st.status === 'downloading') setUpdateStatus('Downloading… ' + (st.percent ?? 0) + '%');
      else if (st.status === 'error') setUpdateStatus(st.message ?? 'Update check failed.');
      else if (st.status === 'unconfigured') setUpdateStatus(st.message ?? 'No update feed is set, so update checks are off.');
      else if (st.status === 'dev') setUpdateStatus('Update checks only run in the installed app.');
    });
    // The store moves an API key from an older version into the keychain.
    (async () => {
      const v = await window.sky.secretGet('ai:apiKey');
      setApiKey(v ?? '');
      s.set({ apiKey: v ?? '' });
      setSearxUrl((await window.sky.secretGet('web:searxUrl')) ?? '');
    })();
  }, []);

  useEffect(() => {
    const refresh = () => { loadIndex().then(setIndex); setIndexStatus('Index updated automatically from local changes.'); };
    window.addEventListener('sky-knowledge-updated', refresh);
    return () => window.removeEventListener('sky-knowledge-updated', refresh);
  }, []);

  // Microphone names only appear after permission is granted once, so the list
  // is read again on every device change.
  useEffect(() => {
    const load = async () => {
      try {
        const all = await navigator.mediaDevices.enumerateDevices();
        setMics(all.filter((d) => d.kind === 'audioinput')
          .map((d, i) => ({ id: d.deviceId, label: d.label || `Microphone ${i + 1}` })));
      } catch { setMics([]); }
    };
    load();
    navigator.mediaDevices?.addEventListener('devicechange', load);
    return () => navigator.mediaDevices?.removeEventListener('devicechange', load);
  }, []);

  // The voices come from the PC and arrive asynchronously, so the list is read
  // again whenever Windows reports a change.
  useEffect(() => {
    const load = () => setVoices(listVoices());
    load();
    if (!canSpeak()) return;
    window.speechSynthesis.addEventListener('voiceschanged', load);
    return () => window.speechSynthesis.removeEventListener('voiceschanged', load);
  }, []);

  /** Reads one sentence in the chosen voice, so the choice can be heard. */
  // The server state is shown here and refreshed, so a dead server is found
  // before the first word, not after it.
  useEffect(() => {
    let stop = false;
    const load = async () => {
      const st = await window.sky.whisperServerStatus(s.whisperUrl).catch(() => null);
      if (!stop) setServer(st);
    };
    load();
    const timer = setInterval(load, 15000);
    return () => { stop = true; clearInterval(timer); };
  }, [s.whisperUrl]);

  const startWhisperServer = async () => {
    setServerBusy(true);
    setServerMsg('Starting the server…');
    const r = await window.sky.whisperStartServer(s.whisperUrl);
    setServerMsg((r.ok ? '✓ ' : '✗ ') + r.message);
    setServer(await window.sky.whisperServerStatus(s.whisperUrl));
    setServerBusy(false);
  };

  /** Removes --convert from an older start script, then reads the state again. */
  const fixStartScript = async () => {
    setServerBusy(true);
    const r = await window.sky.whisperFixStartScript();
    setServerMsg((r.ok ? '✓ ' : '✗ ') + r.message
      + (r.changed && server?.running ? ' The server is still running the old way: press “Start server” to restart it.' : ''));
    setServer(await window.sky.whisperServerStatus(s.whisperUrl));
    setServerBusy(false);
  };

  const setLoginStart = async (on: boolean) => {
    setLoginBusy(true);
    const r = await window.sky.whisperSetLoginStart(on);
    setServerMsg((r.ok ? '✓ ' : '✗ ') + r.message);
    setServer(await window.sky.whisperServerStatus(s.whisperUrl));
    setLoginBusy(false);
  };

  const setupWhisper = async () => {
    if (!confirm('Download the dictation server and a model into your Skycomtec folder? This uses about 500 MB and takes a few minutes.')) return;
    setSetupMsg('Starting setup…');
    const r = await window.sky.whisperSetup();
    setSetupMsg(r.message);
  };

  /** Sends a short silent clip, so the answer says whether the server works. */
  const testWhisper = async () => {
    setWhisperBusy(true);
    setWhisperStatus('Sending a short test clip…');
    const r = await window.sky.whisperTest(s.whisperUrl, apiKey, s.whisperModel);
    setWhisperBusy(false);
    setWhisperStatus((r.ok ? '✓ ' : '✗ ') + r.message);
  };

  /** Records 3 seconds and transcribes it, the same way chat dictates. */
  const testMic = async () => {
    if (micBusy) return;
    setMicBusy(true);
    setMicStatus('Recording 3 seconds… speak now.');
    let stream: MediaStream | null = null;
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('This window cannot record audio.');
      stream = await navigator.mediaDevices.getUserMedia({
        audio: s.micDeviceId ? { deviceId: { exact: s.micDeviceId } } : true,
      });
      const recorder = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      const stopped = new Promise<void>((resolve) => { recorder.onstop = () => resolve(); });
      recorder.start();
      await new Promise((r) => setTimeout(r, 3000));
      recorder.stop();
      await stopped;
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
      const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
      if (!blob.size) throw new Error('The microphone captured no sound.');
      setMicStatus('Sending the recording to the server…');
      // The server reads WAV directly, so the app converts the recording here.
      let send = blob;
      try { send = await blobToWav(blob); } catch { /* send the recording as it is */ }
      const isWav = send.type === 'audio/wav';
      const bytes = new Uint8Array(await send.arrayBuffer());
      const r = await window.sky.whisperTranscribe(
        s.whisperUrl, apiKey, s.whisperModel || 'whisper-1', s.whisperLanguage || 'auto',
        bytes, isWav ? 'mic-test.wav' : 'mic-test.webm', send.type || 'audio/webm',
      );
      if (!r.ok) throw new Error(r.message);
      const transcript = r.text.trim();
      setMicStatus(transcript
        ? `✓ Heard: “${transcript}”`
        : '✓ Recorded and sent, but the server returned no text. Speak louder or check the input level in Windows Sound settings.');
    } catch (e: any) {
      setMicStatus(`✗ ${e?.message ?? e}`);
    } finally {
      stream?.getTracks().forEach((t) => t.stop());
      setMicBusy(false);
    }
  };

  const testVoice = () => {
    stopSpeech();
    if (!canSpeak()) { setAiStatus('This window has no speech engine.'); return; }
    const utterance = new SpeechSynthesisUtterance('This is how a reply will sound when you press read out loud.');
    const voice = findVoice(s.speechVoice);
    if (voice) { utterance.voice = voice; utterance.lang = voice.lang; }
    else utterance.lang = navigator.language || 'en-US';
    utterance.rate = s.speechRate || 1;
    window.speechSynthesis.speak(utterance);
  };

  const saveKey = async (v: string) => {
    setApiKey(v);
    await window.sky.secretSet('ai:apiKey', v);
    s.set({ apiKey: v });
  };

  const saveSearxUrl = async (v: string) => {
    setSearxUrl(v);
    await window.sky.secretSet('web:searxUrl', v.trim());
  };

  const pickBackground = async () => {
    const p = await window.sky.openFile();
    if (!p) return;
    const data = await window.sky.readImage(p);
    if (!data) { setBgError('Use a PNG, JPG, WebP or GIF image under 8 MB.'); return; }
    setBgError('');
    s.set({ backgroundPath: p });
  };

  const rebuildIndex = async () => {
    setIndexBusy(true);
    setIndexStatus('Starting…');
    try {
      const result = await buildIndex(s, setIndexStatus);
      setIndexStatus(result.message);
      if (result.index) setIndex(result.index);
    } catch (e: any) {
      setIndexStatus(`Indexing failed: ${e?.message ?? e}`);
    } finally {
      setIndexBusy(false);
    }
  };

  const refreshBackups = async () => setBackups(await window.sky.backupList());

  const backup = async () => {
    setBackupStatus('Choosing destination…');
    const dest = await window.sky.openDirectory();
    if (!dest) { setBackupStatus(''); return; }
    setBackupStatus('Copying…');
    try {
      await window.sky.backupCopy(dest + '/Skycomtec-backup');
      setBackupStatus('Backup complete: ' + dest + '/Skycomtec-backup');
      await refreshBackups();
    } catch (e: any) {
      setBackupStatus('Backup failed: ' + (e?.message ?? e));
    }
  };

  const verifyBackup = async (b: Backup) => {
    setBackupMsg(`Verifying ${b.name}…`);
    const r = await window.sky.backupVerify(b.path);
    const cleared = r.cleared ? ` ${r.cleared} chat file${r.cleared === 1 ? '' : 's'} absent (removed by “Clear all chats”).` : '';
    if (r.message) setBackupMsg(r.message);
    else if (r.ok) setBackupMsg(`Verified ${b.name}: ${r.checked} files match.${cleared}`);
    else setBackupMsg(`Problems in ${b.name}: ${r.missing?.length ?? 0} missing, ${r.changed?.length ?? 0} changed.${cleared}`);
  };

  const restoreBackup = async (b: Backup) => {
    if (!confirm(`Restore ${b.name} over the current Skycomtec data? Current files with the same names will be replaced.`)) return;
    setBackupMsg('Restoring…');
    const ok = await window.sky.backupRestore(b.path);
    setBackupMsg(ok ? 'Restore complete. Restart the app to reload all data.' : 'Restore failed.');
  };

  const detectModels = async () => {
    setAiBusy(true);
    setAiStatus('Checking provider…');
    const r = await window.sky.aiModels(s.baseUrl, apiKey);
    setAiBusy(false);
    if (!r.ok) { setAiStatus(`Could not list models: ${r.message ?? 'unknown error'}`); setModels([]); return; }
    setModels(r.models);
    setAiStatus(r.models.length ? `${r.models.length} models available.` : 'The provider returned no models.');
  };

  const testConnection = async () => {
    setAiBusy(true);
    setAiStatus('Sending a tiny test request…');
    const r = await window.sky.aiTest(s.baseUrl, apiKey, s.model);
    setAiBusy(false);
    setAiStatus((r.ok ? '✓ ' : '✗ ') + r.message);
  };

  const saveFeed = async () => {
    const r = await window.sky.setFeed(feedUrl.trim());
    setFeedStatus(r.message);
    if (r.ok) {
      setFeedUrl(feedUrl.trim());
      setUpdateStatus('');
      refreshInfo();
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 760 }}>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>AI provider (OpenAI-compatible)</h3>
        <div className="row" style={{ gap: 8, marginBottom: 10 }}>
          <button className="btn" onClick={() => s.set({ ...OLLAMA_PRESET })}>Use Ollama (local)</button>
          <button className="btn" onClick={() => s.set({ baseUrl: 'https://freebuff.com/api/v1/paid', model: 'gpt-4o-mini' })}>Use Freebuff</button>
        </div>
        <p className="muted">Ollama runs fully offline on this PC. Install it, run <span className="kbd">ollama serve</span>, then pull the model with <span className="kbd">ollama pull qwen3.5:4b</span> and use the preset above (no API key needed). This model makes tool calls cleanly. llama3.2 writes the tool call as plain text in the reply, so do not use it.</p>
        <div className="col">
          <label className="muted">Base URL</label>
          <input className="input" value={s.baseUrl} onChange={(e) => s.set({ baseUrl: e.target.value })} />
          <label className="muted">Model</label>
          <input className="input" value={s.model} onChange={(e) => s.set({ model: e.target.value })} list="sky-model-list" />
          <datalist id="sky-model-list">
            {models.map((m) => <option key={m} value={m} />)}
          </datalist>
          <label className="muted">Ollama keep-alive (how long the local model stays in memory, for example 45m, 2h or -1 for always)</label>
          <input className="input" value={s.ollamaKeepAlive} onChange={(e) => s.set({ ollamaKeepAlive: e.target.value })} placeholder="45m" />
          <label className="row" style={{ gap: 8, alignItems: 'center', marginTop: 4 }}>
            <input type="checkbox" checked={s.ollamaWarmUp} onChange={(e) => s.set({ ollamaWarmUp: e.target.checked })} />
            <span className="muted">Load the local model when the app starts. Turn this off on a PC with little memory.</span>
          </label>
          <label className="muted">API key (stored in OS keychain{encAvailable ? '' : ' — encryption unavailable, stored plaintext'})</label>
          <input className="input" type="password" value={apiKey} onChange={(e) => saveKey(e.target.value)} placeholder="sk-..." />
          <label className="muted">Model vision (image attachments)</label>
          <select className="input" value={s.visionMode} onChange={(e) => s.set({ visionMode: e.target.value as any })}>
            <option value="auto">Auto — from the model name and past rejections</option>
            <option value="on">Always allow images</option>
            <option value="off">Never send images</option>
          </select>
          <label className="muted">Context budget per request (tokens; older messages are trimmed above this)</label>
          <input
            className="input"
            type="number"
            min={2000}
            max={400000}
            step={1000}
            value={s.contextTokens}
            onChange={(e) => s.set({ contextTokens: Math.max(2000, Number(e.target.value) || 24000) })}
          />
        </div>
        <div className="row" style={{ gap: 8, marginTop: 10 }}>
          <button className="btn" onClick={detectModels} disabled={aiBusy}>Detect models</button>
          <button className="btn" onClick={testConnection} disabled={aiBusy}>Test connection</button>
        </div>
        {aiStatus && <div className="muted" style={{ marginTop: 8 }}>{aiStatus}</div>}
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Web search</h3>
        <p className="muted">Chat can search the web and read pages you approve. News search needs no account or key. Add your own SearXNG instance for wider web results.</p>
        <div className="col">
          <label className="muted">Your SearXNG instance (optional — adds general web results)</label>
          <input className="input" value={searxUrl} onChange={(e) => saveSearxUrl(e.target.value)} placeholder="https://searx.example.org" />
          <span className="muted" style={{ fontSize: 12 }}>Use the address you open in a browser; “/search” and trailing slashes are filled in for you.</span>
        </div>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Knowledge index (local)</h3>
        <p className="muted">Indexes notes, scripts, chats and calendar on this PC so chat can answer questions about your own work. Nothing leaves the computer. Uses your provider's embeddings endpoint; falls back to keyword search.</p>
        <p className="muted">The index updates automatically after you edit notes, chats, calendar events, tasks or scripts. Only changed passages are re-embedded; unchanged text is reused. A full rebuild is only needed if you change the embedding model or want to reset the index.</p>
        <div className="muted" style={{ marginBottom: 8 }}>{indexSummary(index)}</div>
        <div className="col">
          <label className="muted">Embedding model</label>
          <input className="input" value={s.embedModel} onChange={(e) => s.set({ embedModel: e.target.value })} placeholder="nomic-embed-text" />
        </div>
        <div className="row" style={{ gap: 8, marginTop: 10 }}>
          <button className="btn primary" onClick={rebuildIndex} disabled={indexBusy}>{indexBusy ? 'Indexing…' : 'Rebuild knowledge index'}</button>
          <button className="btn" onClick={async () => { setIndex(await loadIndex()); }}>Refresh status</button>
        </div>
        {indexStatus && <div className="muted" style={{ marginTop: 8 }}>{indexStatus}</div>}
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Voice dictation (local Whisper)</h3>
        <p className="muted">The mic in chat records audio and sends it here. Use a local OpenAI-compatible Whisper server (for example faster-whisper-server or whisper.cpp) on 127.0.0.1; no cloud service is required.</p>
        <div className="grid2">
          <label className="col">
            <span className="muted">Transcription base URL</span>
            <input className="input" value={s.whisperUrl} onChange={(e) => s.set({ whisperUrl: e.target.value })} placeholder="http://127.0.0.1:8080/v1" />
          </label>
          <label className="col">
            <span className="muted">Whisper model</span>
            <input className="input" value={s.whisperModel} onChange={(e) => s.set({ whisperModel: e.target.value })} />
          </label>
          <label className="col">
            <span className="muted">Spoken language</span>
            <select className="input" value={s.whisperLanguage || 'auto'} onChange={(e) => s.set({ whisperLanguage: e.target.value })}>
              <option value="auto">Detect the language</option>
              <option value="en">English</option>
              <option value="de">German</option>
              <option value="fr">French</option>
              <option value="es">Spanish</option>
              <option value="it">Italian</option>
              <option value="pt">Portuguese</option>
              <option value="nl">Dutch</option>
            </select>
          </label>
          <label className="col" style={{ gridColumn: '1 / -1' }}>
            <span className="muted">Microphone</span>
            <select className="input" value={s.micDeviceId} onChange={(e) => s.set({ micDeviceId: e.target.value })}>
              <option value="">Default microphone</option>
              {mics.map((m) => (
                <option key={m.id} value={m.id}>{m.label}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="muted" style={{ marginTop: 10 }}>
          {server === null
            ? 'Checking the server…'
            : server.running
              ? `✓ The server is running at ${s.whisperUrl}.`
              : `✗ No server answers at ${s.whisperUrl}.`}
          {server && !server.hasServer ? ` The server is not installed in ${server.dir} yet.` : ''}
        </div>
        {server?.usesConvert && (
          <div style={{ marginTop: 10, padding: 10, border: '1px solid var(--bad)', borderRadius: 6 }}>
            <strong>The start script still uses --convert.</strong>
            <p className="muted" style={{ margin: '6px 0' }}>
              The app now sends WAV audio, and the whisper.cpp build on this PC fails on the convert step.
              Dictation returns “FFmpeg conversion failed” until the flag is gone.
              Press “Fix start script” to remove it from {server.scriptPath}.
              {server.running ? ' Then press “Start server” to restart the server with the new script.' : ''}
            </p>
            <button className="btn primary" onClick={fixStartScript} disabled={serverBusy}>
              {serverBusy ? 'Fixing…' : 'Fix start script'}
            </button>
          </div>
        )}
        <div className="row" style={{ gap: 8, marginTop: 10 }}>
          <button className="btn" onClick={testWhisper} disabled={whisperBusy}>{whisperBusy ? 'Testing…' : 'Test server'}</button>
          <button className="btn" onClick={testMic} disabled={micBusy}>{micBusy ? 'Recording…' : 'Test microphone'}</button>
          <button className="btn" onClick={startWhisperServer} disabled={serverBusy}>{serverBusy ? 'Starting…' : 'Start server'}</button>
          <button className="btn" onClick={setupWhisper}>Set up server…</button>
        </div>
        <label className="row" style={{ gap: 8, marginTop: 10, alignItems: 'center' }}>
          <input
            type="checkbox"
            checked={server?.atLogin ?? false}
            disabled={loginBusy || !server?.hasScript}
            onChange={(e) => setLoginStart(e.target.checked)}
          />
          <span>Start the server at every login (a Windows logon entry, so no console window is shown)</span>
        </label>
        <p className="muted" style={{ margin: '8px 0 0' }}>
          Dictation shortcut: {dictShortcut ?? 'none — another app is using the defaults'}. It starts and stops a recording from any app.
        </p>
        <p className="muted" style={{ margin: '8px 0 0' }}>Test microphone records 3 seconds from this PC and sends it to the server, the same way chat does.</p>
        {whisperStatus && <div className="muted" style={{ marginTop: 8 }}>{whisperStatus}</div>}
        {micStatus && <div className="muted" style={{ marginTop: 8 }}>{micStatus}</div>}
        {serverMsg && <div className="muted" style={{ marginTop: 8 }}>{serverMsg}</div>}
        {setupMsg && <div className="muted" style={{ marginTop: 8 }}>{setupMsg}</div>}
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Reading replies out loud</h3>
        <p className="muted">The speaker button on a reply reads it with a voice that is already on this PC. Nothing is sent anywhere. The list below is what this PC offers; to get more voices, open Windows Settings → Time & language → Speech → Add voices, then come back here.</p>
        <div className="grid2">
          <label className="col">
            <span className="muted">Voice</span>
            <select className="input" value={s.speechVoice} onChange={(e) => s.set({ speechVoice: e.target.value })}>
              <option value="">Default voice</option>
              {voices.map((v) => (
                <option key={v.name} value={v.name}>{v.name} ({v.lang})</option>
              ))}
            </select>
          </label>
          <label className="col">
            <span className="muted">Speed: {Number(s.speechRate || 1).toFixed(1)}×</span>
            <input
              className="input"
              type="range"
              min={0.5}
              max={2}
              step={0.1}
              value={s.speechRate || 1}
              onChange={(e) => s.set({ speechRate: Number(e.target.value) })}
            />
          </label>
        </div>
        <div className="row" style={{ gap: 8, marginTop: 10 }}>
          <button className="btn" onClick={testVoice} disabled={!voices.length}>Test voice</button>
          <button className="btn" onClick={() => stopSpeech()}>Stop</button>
        </div>
        {voices.length === 0 && (
          <div className="muted" style={{ marginTop: 8 }}>No voice is installed on this PC. Add one in Windows Settings → Time & language → Speech.</div>
        )}
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Appearance</h3>
        <p className="muted">Use an image of your choice as the app background. PNG, JPG, WebP or GIF under 8 MB; the file stays on this PC.</p>
        <div className="row">
          <button className="btn" onClick={pickBackground}>Choose background…</button>
          {s.backgroundPath && <button className="btn" onClick={() => s.set({ backgroundPath: '' })}>Remove background</button>}
        </div>
        {s.backgroundPath && <div className="muted" style={{ marginTop: 8 }}>{s.backgroundPath}</div>}
        {bgError && <div className="muted" style={{ marginTop: 8, color: 'var(--bad)' }}>{bgError}</div>}
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Local data and backups (private)</h3>
        <p className="muted">All notes, calendar, scripts and automations are stored here and never uploaded. A backup is made daily (last 7 kept).</p>
        <p className="muted">Quick capture shortcut: {shortcut ?? 'none — another app is using the defaults'}</p>
        <code style={{ display: 'block', padding: 8, background: '#0a0c10', borderRadius: 6 }}>{root}</code>
        <div style={{ marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn" onClick={() => window.sky.openPath('')}>Open folder</button>
          <button className="btn" onClick={backup}>Export backup…</button>
          <button className="btn" onClick={refreshBackups}>Refresh backups</button>
        </div>
        {backupStatus && <div className="muted" style={{ marginTop: 8 }}>{backupStatus}</div>}
        <div className="list" style={{ marginTop: 10 }}>
          {backups.map((b) => (
            <div key={b.path} className="listitem">
              <div style={{ flex: 1 }}>
                <strong>{b.name}</strong>
                <div className="muted" style={{ fontSize: 12 }}>
                  {b.files != null ? `${b.files} files` : 'older backup, no manifest'}
                  {b.createdAt ? ` · ${new Date(b.createdAt).toLocaleString()}` : ''}
                </div>
              </div>
              <div className="row" style={{ gap: 4 }}>
                <button className="btn" onClick={() => verifyBackup(b)}>Verify</button>
                <button className="btn" onClick={() => restoreBackup(b)}>Restore</button>
              </div>
            </div>
          ))}
          {backups.length === 0 && <div className="empty">No backups found</div>}
        </div>
        {backupMsg && <div className="muted" style={{ marginTop: 8 }}>{backupMsg}</div>}
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Updates</h3>
        <p className="muted">
          The app updates from the newest GitHub release of this project. Upload the installer and <span className="kbd">latest.yml</span> to a
          release, and every installed copy can find it. To use another folder, set its public HTTPS address here; it must hold the same two files.
        </p>
        <div className="row" style={{ gap: 8 }}>
          <input className="input" style={{ flex: 1 }} value={feedUrl} onChange={(e) => setFeedUrl(e.target.value)} placeholder="https://github.com/skycomtec-cyber/AI-Assistant-/releases/latest/download" />
          <button className="btn" onClick={saveFeed}>Save feed</button>
        </div>
        <div className="muted" style={{ marginTop: 8 }}>
          {feedStatus || (info?.updateFeed ? `Feed: ${info.updateFeed}` : 'No feed configured: update checks are off.')}
        </div>
        <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
          <button className="btn primary" onClick={async () => {
            setUpdateStatus('Checking…');
            const r = await window.sky.checkUpdates();
            if (r.status === 'dev') setUpdateStatus(r.message ?? 'Update checks only run in the installed app.');
            else if (r.status === 'unconfigured') setUpdateStatus(r.message ?? 'No update feed is set, so update checks are off.');
            else if (r.status === 'error') setUpdateStatus(r.message ?? 'Update check failed.');
            else if (r.status === 'checking') setUpdateStatus(`Checking ${info?.updateFeed ?? 'the update feed'}…`);
          }}>Check for updates</button>
          {updateStatus.startsWith('Update available') && <button className="btn primary" onClick={() => window.sky.downloadUpdate()}>Download</button>}
          {updateStatus.startsWith('Downloaded') && <button className="btn primary" onClick={() => window.sky.installUpdate()}>Install and restart</button>}
        </div>
        {updateStatus && <div className="muted" style={{ marginTop: 8 }}>{updateStatus}</div>}
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>AI usage</h3>
        <p className="muted">Tokens reported by the API for this PC. Stored locally in settings/usage.json.</p>
        <div className="row" style={{ gap: 24 }}>
          <div><div className="muted">Requests</div><strong>{usage.requests}</strong></div>
          <div><div className="muted">Prompt tokens</div><strong>{usage.promptTokens.toLocaleString()}</strong></div>
          <div><div className="muted">Completion tokens</div><strong>{usage.completionTokens.toLocaleString()}</strong></div>
          <div><div className="muted">Total</div><strong>{(usage.promptTokens + usage.completionTokens).toLocaleString()}</strong></div>
        </div>
        <div style={{ marginTop: 10 }}>
          <button className="btn" onClick={async () => { await resetUsage(); setUsage(await loadUsage()); }}>Reset counters</button>
        </div>
      </div>
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Build and diagnostics</h3>
        <p className="muted">Which build is running and where it lives. Update checks run automatically at startup once an update feed is configured.</p>
        {info ? (
          <div className="col" style={{ gap: 4, fontSize: 13 }}>
            <div><span className="muted">Version </span>{info.version} · {info.packaged ? 'installed build' : 'development run'}</div>
            <div><span className="muted">Bundle written </span>{info.builtAt ? new Date(info.builtAt).toLocaleString() : 'unknown'}</div>
            <div><span className="muted">Installed at </span><code>{info.installPath}</code></div>
            <div><span className="muted">App bundle </span><code>{info.appPath}</code></div>
            <div><span className="muted">Update feed </span>{info.updateFeed ?? 'not configured — update checks off'}</div>
            <div><span className="muted">Runtime </span>Electron {info.electron} · Chrome {info.chrome}</div>
          </div>
        ) : <div className="muted">Loading…</div>}
        <div className="row" style={{ gap: 8, marginTop: 10 }}>
          <button className="btn" onClick={refreshInfo}>Refresh</button>
          <button className="btn" onClick={() => window.sky.openPath('logs')}>Open tool audit log</button>
        </div>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>About</h3>
        <p className="muted">Skycomtec Assistant v{info?.version ?? '0.1.0'} — developer-grade AI personal assistant. Local-first on Windows.</p>
      </div>
    </div>
  );
}
