import React, { useEffect, useRef, useState } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { DEFAULT_CONTEXT_TOKENS, useSettings } from '../store';
import { ChatMessage, Source, streamChatWithTools, readTextToolCall, looksLikeTextToolCall } from '../lib/ai';
import { classifyThrownError } from '../lib/aiError';
import { hasImagePart, msgText, trimHistory, withoutImages, IMAGE_OMITTED_NOTE, estimateTokens, todayLine } from '../lib/chatHistory';
import { modelCanViewImages, rememberModelVision } from '../lib/modelVision';
import { loadUsage, recordUsage, Usage } from '../lib/usage';
import { forgetIndexedPrefixes, formatContext, retrieve } from '../lib/knowledge';
import { discardStashed, insertRestored, loadStashed, stashChat } from '../lib/deletedChats';
import { SKILLS_DIR, takePendingSkill } from '../lib/skills';
import { needsLiveSearch, searchQuery, wantsFreshSearch } from '../lib/liveQuestion';
import { searchContext } from '../lib/searchBlock';
import { canSpeak, findVoice, speechText, stopSpeech } from '../lib/speech';

async function askPermission(kind: string, title: string, detail: string): Promise<boolean> {
  const verdict = await window.sky.confirmTool({ kind, title, detail });
  return verdict === 'once' || verdict === 'always';
}

function friendlyError(e: any): string {
  return e?.message ? String(e.message) : 'The request failed.';
}

function renderMd(text: string): string {
  try { return DOMPurify.sanitize(marked.parse(text) as string); }
  catch { return DOMPurify.sanitize(text); }
}

/** The site a source came from, without the www. prefix. */
function domainOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./i, ''); } catch { return ''; }
}

function msgImage(content: any): string | null {
  if (!Array.isArray(content)) return null;
  const img = content.find((p) => p?.type === 'image_url');
  return img?.image_url?.url ?? null;
}

type Notice = { tone: 'info' | 'error'; text: string; action?: { label: string; run: () => void } };
type Conv = { id: string; title: string; messages: ChatMessage[]; instructions?: string; skill?: { name: string; title: string } };
type Prompt = { id: string; title: string; text: string };

const CONV_KEY = 'sky-conversations';
const CHAT_SCHEMA = 1;

/** Accepts both the current {version, conversations} envelope and legacy arrays. */
function parseConversations(raw: string | null): Conv[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
    if (Array.isArray(parsed?.conversations)) return parsed.conversations;
    return [];
  } catch {
    return [];
  }
}
const CHAT_FILE = 'chat/conversations.json';
const PROMPT_FILE = 'settings/prompts.json';
const TASK_FILE = 'tasks/tasks.json';
/** How the deleted-chat stash reaches the filesystem. */
const chatIo = {
  read: (rel: string) => window.sky.read(rel),
  write: (rel: string, body: string) => window.sky.write(rel, body),
  remove: (rel: string) => window.sky.delete(rel),
};

const DEFAULT_PROMPTS: Prompt[] = [
  { id: 'summarize', title: 'Summarize', text: 'Summarize the following clearly, keeping the key facts and decisions:\n\n' },
  { id: 'rewrite', title: 'Rewrite', text: 'Rewrite the following to be concise and professional, keeping the meaning:\n\n' },
  { id: 'plan', title: 'Plan it', text: 'Turn this into a step-by-step plan with owners, risks and a first action:\n\n' },
  { id: 'explain', title: 'Explain error', text: 'Explain this error and give the most likely fix, with the exact code or command:\n\n' },
];

// Keep these schemas short. llama3.2 on Ollama — the default preset — is a 3B
// model, and with the old long descriptions (a ~3.5 KB tool block) it drifted
// into writing its tool call out as text instead of calling it. Terse schemas
// make that less likely, but not impossible, so questions answered by live
// results are searched up front instead of through a tool call (liveResults).
const fn = (name: string, description: string, properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, ...(required.length ? { required } : {}) } },
});

const TOOLS = [
  fn('create_note', 'Create a note.', { filename: { type: 'string' }, content: { type: 'string' } }, ['filename', 'content']),
  fn('read_note', 'Read a note.', { path: { type: 'string' } }, ['path']),
  fn('list_notes', 'List files in a folder.', { path: { type: 'string' } }),
  fn('search_local', 'Search local files.', { query: { type: 'string' } }, ['query']),
  fn('read_file', 'Read a local file.', { path: { type: 'string' } }, ['path']),
  fn('write_file', 'Write a local file.', { path: { type: 'string' }, content: { type: 'string' } }, ['path', 'content']),
  fn('create_calendar_event', 'Add a calendar event.', { title: { type: 'string' }, date: { type: 'string' }, time: { type: 'string' }, notes: { type: 'string' } }, ['title', 'date']),
  fn('update_calendar_event', 'Update a calendar event.', { id: { type: 'string' }, title: { type: 'string' }, date: { type: 'string' }, time: { type: 'string' }, notes: { type: 'string' } }, ['id']),
  fn('delete_calendar_event', 'Delete a calendar event.', { id: { type: 'string' } }, ['id']),
  fn('create_task', 'Add a task.', { title: { type: 'string' }, due: { type: 'string' }, notes: { type: 'string' } }, ['title']),
  fn('web_search', 'Search the web for current articles.', { query: { type: 'string' } }, ['query']),
  fn('fetch_url', 'Fetch a web page as text.', { url: { type: 'string' } }, ['url']),
  fn('get_clipboard', 'Read the clipboard.', {}),
  fn('run_script', 'Run a command in scripts/.', { command: { type: 'string' }, cwd: { type: 'string' } }, ['command']),
];

const TOOL_NAMES = TOOLS.map((t) => t.function.name);

/**
 * Results fetched before the first request for a question that cannot be
 * answered from training data. A small local model (llama3.2 on Ollama is the
 * default preset) often writes its tool call out as plain text instead of
 * calling it, then answers that it has no real-time access — so for these
 * questions the search is done here and the results are handed to the model.
 * An empty prompt means the question needs no search, or the user said no. The
 * sources are kept so the reply can show which articles it was built from.
 */
async function liveResults(
  question: string,
  // Runs once the search is really going, so the UI can say so while it waits.
  onSearch?: () => void,
): Promise<{ prompt: string; sources: Source[] }> {
  const none = { prompt: '', sources: [] };
  if (!question || question.length > 300 || !needsLiveSearch(question)) return none;
  if (!(await askPermission('search', 'Search the web', question))) return none;
  const asked = searchQuery(question);
  onSearch?.();
  // "check again" should reach the web, not the ten-minute cache.
  try {
    const r = await window.sky.searchWeb(asked || question, wantsFreshSearch(question));
    if (!r.ok || !r.results.length) {
      return {
        prompt:
          `Live web search failed: ${r.message || 'no results'}. Tell the user the search failed and give ` +
          `that message. Do not answer this question from memory.`,
        sources: [],
      };
    }
    return {
      prompt: searchContext(r.results, { newsOnly: r.newsOnly, ageMs: r.ageMs, skipped: r.skipped }),
      sources: r.results.map((h) => ({ title: h.title, url: h.url, date: h.date })),
    };
  } catch (e: any) {
    return {
      prompt: `Live web search failed: ${e?.message ?? e}. Tell the user the search failed and give that message.`,
      sources: [],
    };
  }
}

async function runTool(name: string, args: any): Promise<any> {
  try {
    switch (name) {
      case 'create_note': {
        const p = 'notes/' + String(args.filename).replace(/^\/+/, '');
        await window.sky.write(p, String(args.content ?? ''));
        return { ok: true, path: p };
      }
      case 'read_note': {
        const c = await window.sky.read(String(args.path));
        return { content: c };
      }
      case 'list_notes': {
        const e = await window.sky.list(String(args.path || 'notes'));
        return { entries: e };
      }
      case 'search_local': {
        const roots = args.path ? [String(args.path)] : ['notes', 'scripts', 'chat', 'calendar', 'tasks'];
        const all: any[] = [];
        for (const root of roots) {
          const hits = await window.sky.search(root, String(args.query));
          all.push(...hits.map((h) => ({ ...h, root })));
        }
        return { results: all.slice(0, 30) };
      }
      case 'read_file': {
        const p = String(args.path);
        if (!/^(notes|scripts|chat|calendar|tasks|settings)\//.test(p)) return { error: 'Path must be inside the local data folder.' };
        return { content: await window.sky.read(p) };
      }
      case 'write_file': {
        const p = String(args.path);
        if (!/^(notes|scripts)\//.test(p)) return { error: 'Only notes/ and scripts/ can be written.' };
        if (!(await askPermission('write', 'Write a file', p))) return { error: 'User denied the write' };
        await window.sky.write(p, String(args.content ?? ''));
        return { ok: true, path: p };
      }
      case 'create_calendar_event': {
        const raw = await window.sky.read('calendar/events.json');
        let events: any[] = [];
        try { events = raw ? JSON.parse(raw) : []; } catch { events = []; }
        const ev = { id: Date.now().toString(), title: args.title, date: args.date, time: args.time, notes: args.notes };
        events.push(ev);
        await window.sky.write('calendar/events.json', JSON.stringify(events, null, 2));
        return { ok: true, event: ev };
      }
      case 'update_calendar_event': {
        const raw = await window.sky.read('calendar/events.json');
        let events: any[] = [];
        try { events = raw ? JSON.parse(raw) : []; } catch { events = []; }
        const idx = events.findIndex((e) => e.id === String(args.id));
        if (idx < 0) return { error: 'Event not found' };
        events[idx] = { ...events[idx], ...Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined && v !== '')) };
        await window.sky.write('calendar/events.json', JSON.stringify(events, null, 2));
        return { ok: true, event: events[idx] };
      }
      case 'delete_calendar_event': {
        const raw = await window.sky.read('calendar/events.json');
        let events: any[] = [];
        try { events = raw ? JSON.parse(raw) : []; } catch { events = []; }
        const ev = events.find((e) => e.id === String(args.id));
        if (!ev) return { error: 'Event not found' };
        if (!(await askPermission('delete', 'Delete a calendar event', `“${ev.title}” on ${ev.date}`))) return { error: 'User denied deletion' };
        await window.sky.write('calendar/events.json', JSON.stringify(events.filter((e) => e.id !== ev.id), null, 2));
        return { ok: true };
      }
      case 'create_task': {
        const raw = await window.sky.read(TASK_FILE);
        let tasks: any[] = [];
        try { tasks = raw ? JSON.parse(raw) : []; } catch { tasks = []; }
        const task = { id: Date.now().toString(), title: String(args.title), due: args.due ?? '', notes: args.notes ?? '', done: false, createdAt: new Date().toISOString() };
        tasks.push(task);
        await window.sky.write(TASK_FILE, JSON.stringify(tasks, null, 2));
        return { ok: true, task };
      }
      case 'web_search': {
        const query = String(args.query ?? '');
        if (!query.trim()) return { error: 'Empty search query' };
        if (!(await askPermission('search', 'Search the web', query))) return { error: 'User denied the search' };
        const r = await window.sky.searchWeb(query, wantsFreshSearch(query));
        if (!r.ok) return { error: r.message || 'Search failed' };
        // The same framing as an up-front search, so a tool-driven search is
        // answered on the same terms: quoted data, and news-only when it is.
        return {
          results: r.results,
          context: searchContext(r.results, { newsOnly: r.newsOnly, ageMs: r.ageMs, skipped: r.skipped }),
        };
      }
      case 'fetch_url': {
        const url = String(args.url);
        if (!(await askPermission('fetch', 'Fetch a web page', url))) return { error: 'User denied the fetch' };
        return await window.sky.fetchUrl(url);
      }
      case 'get_clipboard': {
        if (!(await askPermission('clipboard', 'Read the clipboard', 'The current clipboard text'))) return { error: 'User denied clipboard access' };
        return { text: await window.sky.clipboardRead() };
      }
      case 'run_script': {
        const command = String(args.command);
        const cwd = args.cwd ? String(args.cwd) : undefined;
        if (!(await askPermission('run', 'Run a command', cwd ? `${command}\n\nin ${cwd}` : command))) {
          return { error: 'User denied execution' };
        }
        return await window.sky.runScript({ command, cwd });
      }
      default:
        return { error: 'unknown tool ' + name };
    }
  } catch (e: any) {
    return { error: e?.message ?? String(e) };
  }
}

export default function ChatModule() {
  const settings = useSettings();
  const [convs, setConvs] = useState<Conv[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [chatSearch, setChatSearch] = useState('');
  const [editing, setEditing] = useState<{ index: number; text: string } | null>(null);
  const [attachment, setAttachment] = useState<string | null>(null);
  const [attachName, setAttachName] = useState('');
  const [prompts, setPrompts] = useState<Prompt[]>([]);
  const [voiceStatus, setVoiceStatus] = useState('');
  const [recording, setRecording] = useState(false);
  // Which reply is being read out loud, by its index in the open chat.
  const [speaking, setSpeaking] = useState<number | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [usage, setUsage] = useState<Usage>({ promptTokens: 0, completionTokens: 0, requests: 0 });
  const abortRef = useRef<AbortController | null>(null);
  const msgsEnd = useRef<HTMLDivElement>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const active = convs.find((c) => c.id === activeId) || null;

  // An open editor belongs to one chat's message; switching chats closes it.
  useEffect(() => { setEditing(null); }, [activeId]);

  // A voice belongs to the reply on screen. Leaving the chat, or the window,
  // must not leave it talking about a message that can no longer be seen.
  useEffect(() => {
    stopSpeech();
    setSpeaking(null);
  }, [activeId]);
  useEffect(() => {
    // Asking for the voices starts Chromium loading them, so the first press
    // does not report that the PC has none.
    if (canSpeak()) window.speechSynthesis.getVoices();
    return () => stopSpeech();
  }, []);

  // Find a chat by its title or anything said in it, without scrolling the list.
  const needle = chatSearch.trim().toLowerCase();
  const convText = (c: Conv) => c.messages.map((m) => msgText(m.content)).join('\n').toLowerCase();
  const shownConvs = needle
    ? convs.filter((c) => c.title.toLowerCase().includes(needle) || convText(c).includes(needle))
    : convs;
  const snippet = (c: Conv): string => {
    if (!needle) return '';
    const hit = c.messages.find((m) => msgText(m.content).toLowerCase().includes(needle));
    if (!hit) return '';
    const text = msgText(hit.content).replace(/\s+/g, ' ');
    const at = text.toLowerCase().indexOf(needle);
    const start = Math.max(0, at - 30);
    const end = Math.min(text.length, start + 90);
    return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
  };

  useEffect(() => {
    (async () => {
      const raw = await window.sky.read(CHAT_FILE);
      let list: Conv[] = parseConversations(raw);
      if (!list.length) {
        try {
          const legacy = JSON.parse(localStorage.getItem(CONV_KEY) || '[]');
          if (Array.isArray(legacy) && legacy.length) {
            list = legacy;
            await window.sky.write(CHAT_FILE, JSON.stringify({ version: CHAT_SCHEMA, conversations: list }, null, 2));
          }
          localStorage.removeItem(CONV_KEY);
        } catch { /* no legacy chats */ }
      }
      list.sort((a, b) => Number(b.id) - Number(a.id));
      setConvs(list);
      setActiveId(list[0]?.id ?? null);
      setLoaded(true);
      // A skill chosen in the Skills module arrives as a new chat of its own.
      const pendingSkill = takePendingSkill();
      if (pendingSkill) {
        const fresh: Conv = { id: Date.now().toString(), title: pendingSkill.title, messages: [], skill: pendingSkill };
        setConvs((prev) => [fresh, ...prev]);
        setActiveId(fresh.id);
      }
      await offerStashed(list);
    })();
    (async () => {
      const raw = await window.sky.read(PROMPT_FILE);
      let list: Prompt[] = [];
      if (raw) { try { list = JSON.parse(raw); } catch { list = []; } }
      if (!Array.isArray(list) || !list.length) {
        list = DEFAULT_PROMPTS;
        await window.sky.write(PROMPT_FILE, JSON.stringify(list, null, 2));
      }
      setPrompts(list);
    })();
  }, []);

  useEffect(() => {
    if (!loaded) return;
    const t = setTimeout(() => {
      window.sky.write(CHAT_FILE, JSON.stringify({ version: CHAT_SCHEMA, conversations: convs }, null, 2));
    }, 400);
    return () => clearTimeout(t);
  }, [convs, loaded]);

  // Quitting or closing the window inside the 400 ms debounce must not drop the
  // last change, so the pending state is written on the way out.
  const convsRef = useRef<Conv[]>(convs);
  useEffect(() => { convsRef.current = convs; }, [convs]);
  useEffect(() => {
    const flush = () => {
      window.sky.write(CHAT_FILE, JSON.stringify({ version: CHAT_SCHEMA, conversations: convsRef.current }, null, 2));
    };
    window.addEventListener('beforeunload', flush);
    return () => window.removeEventListener('beforeunload', flush);
  }, []);

  useEffect(() => { msgsEnd.current?.scrollIntoView({ behavior: 'smooth' }); }, [active?.messages.length, streaming]);
  useEffect(() => { loadUsage().then(setUsage); }, []);

  const updateConv = (id: string, patch: Partial<Conv>) => {
    setConvs((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  };

  const newConv = () => {
    const c: Conv = { id: Date.now().toString(), title: 'New chat', messages: [] };
    setConvs([c, ...convs]);
    setActiveId(c.id);
  };

  const savePrompts = async (next: Prompt[]) => {
    setPrompts(next);
    await window.sky.write(PROMPT_FILE, JSON.stringify(next, null, 2));
  };
  const savePrompt = async () => {
    const text = input.trim();
    if (!text) { alert('Type the prompt text first.'); return; }
    const title = text.split('\n')[0].slice(0, 40);
    await savePrompts([...prompts, { id: Date.now().toString(), title, text }]);
  };

  const attachImage = async () => {
    const p = await window.sky.openFile();
    if (!p) return;
    const data = await window.sky.readImage(p);
    if (!data) { alert('Could not attach that file. Use PNG, JPG, WebP or GIF under 8 MB.'); return; }
    setAttachment(data);
    setAttachName(p.split(/[\\/]/).pop() || 'image');
    if (!modelCanViewImages(settings.model, settings.visionMode)) {
      setNotice({ tone: 'info', text: `${settings.model} is treated as text-only, so this image will be left out when sent. You can change that in Settings → Model vision.` });
    }
  };

  const transcribe = async (blob: Blob) => {
    setVoiceStatus('Transcribing…');
    try {
      // The main process sends the audio, the same way the two Tests in
      // Settings do, so a browser security rule cannot block chat alone.
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const r = await window.sky.whisperTranscribe(
        settings.whisperUrl,
        settings.apiKey,
        settings.whisperModel || 'whisper-1',
        bytes,
        'dictation.webm',
        blob.type || 'audio/webm',
      );
      if (!r.ok) throw new Error(r.message);
      setInput((prev) => (prev ? prev + ' ' : '') + r.text.trim());
      setVoiceStatus('');
    } catch (e: any) {
      setVoiceStatus(`Transcription failed: ${e?.message ?? e}. Check the local Whisper URL in Settings.`);
    }
  };

  const toggleRecording = async () => {
    if (recording) {
      recorderRef.current?.stop();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (e) => { if (e.data.size) chunksRef.current.push(e.data); };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        setRecording(false);
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        if (!blob.size) { setVoiceStatus('No audio was captured.'); return; }
        await transcribe(blob);
      };
      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
      setVoiceStatus('Recording… click the mic again to stop.');
    } catch (e: any) {
      setVoiceStatus(`Microphone unavailable: ${e?.message ?? e}`);
    }
  };

  /** Reads one reply out loud, or stops the reply already being read. */
  const toggleSpeak = (index: number, text: string) => {
    if (speaking === index) { stopSpeech(); setSpeaking(null); return; }
    stopSpeech();
    if (!canSpeak()) {
      setNotice({ tone: 'error', text: 'This window has no speech engine, so replies cannot be read out loud.' });
      setSpeaking(null);
      return;
    }
    const said = speechText(text);
    // A reply that is only a code block leaves nothing to say.
    if (!said) {
      setNotice({ tone: 'info', text: 'There is no text in this reply to read out loud.' });
      setSpeaking(null);
      return;
    }
    if (!window.speechSynthesis.getVoices().length) {
      setNotice({ tone: 'error', text: 'No voice is installed on this PC. Add one in Windows Settings > Time & language > Speech.' });
      setSpeaking(null);
      return;
    }
    const utterance = new SpeechSynthesisUtterance(said);
    // The voice and speed chosen in Settings; the PC's default when none is.
    const voice = findVoice(settings.speechVoice);
    if (voice) { utterance.voice = voice; utterance.lang = voice.lang; }
    else utterance.lang = navigator.language || 'en-US';
    utterance.rate = settings.speechRate || 1;
    // Both endings clear the button, so a stopped or failed read never leaves
    // the reply looking as if it were still being spoken.
    utterance.onend = () => setSpeaking((s) => (s === index ? null : s));
    utterance.onerror = () => setSpeaking((s) => (s === index ? null : s));
    setSpeaking(index);
    window.speechSynthesis.speak(utterance);
  };

  const generate = async (convId: string, history: ChatMessage[], instructions?: string, startNotice?: Notice) => {
    const placeholder: ChatMessage = { role: 'assistant', content: '' };
    const historyWithPlaceholder = [...history, placeholder];
    const lastIndex = historyWithPlaceholder.length - 1;
    updateConv(convId, { messages: historyWithPlaceholder });

    setStreaming(true);
    // A notice about this turn (e.g. the attachment being dropped) must survive
    // the reset that clears last turn's notice.
    setNotice((prev) => startNotice ?? (prev?.action ? prev : null));
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    const system: ChatMessage[] = [
      // Without the date the assistant answers news questions from its training
      // cut-off and reports that it found nothing for today.
      { role: 'system', content: todayLine(new Date()) },
    ];
    // A skill is read on every turn, so editing its file changes what the
    // assistant is told without rewriting the conversation.
    const skill = convsRef.current.find((c) => c.id === convId)?.skill;
    if (skill) {
      try {
        const body = await window.sky.read(`${SKILLS_DIR}/${skill.name}.md`);
        if (body?.trim()) system.push({ role: 'system', content: body.trim() });
      } catch { /* a removed skill file just means no skill prompt */ }
    }
    if (instructions?.trim()) system.push({ role: 'system', content: instructions.trim() });
    const lastUser = [...history].reverse().find((m) => m.role === 'user');
    const query = msgText(lastUser?.content);
    let live = '';
    // Articles this turn searched up front; the reply shows them so its claims
    // can be checked against the pages it came from.
    let sources: Source[] = [];
    if (query) {
      // A search can take several seconds before the first token; without a
      // notice the app looks like it ignored the question.
      const found = await liveResults(query, () =>
        setNotice({ tone: 'info', text: 'Searching the web…' }),
      );
      setNotice((n) => (n && n.text === 'Searching the web…' ? null : n));
      live = found.prompt;
      sources = found.sources;
      if (live) system.push({ role: 'system', content: live });
      try {
        const hits = await retrieve(query, settings);
        const context = formatContext(hits);
        if (context) system.push({ role: 'system', content: context });
      } catch { /* retrieval is optional */ }
    }

    let acc = '';
    const hasImages = history.some((m) => hasImagePart(m.content));
    const budget = settings.contextTokens || DEFAULT_CONTEXT_TOKENS;
    const fitted = trimHistory([...system, ...history], budget);
    // Only report a trim when something was actually dropped: a request can be
    // over budget yet keep every message it needs, and "Trimmed 0 older
    // messages" is noise that says the opposite of what happened.
    if (fitted.dropped > 0 && !startNotice) {
      setNotice({ tone: 'info', text: `Trimmed ${fitted.dropped} older message${fitted.dropped === 1 ? '' : 's'} so the request fits this model's context window.` });
    }
    const setLast = (content: string) => {
      setConvs((prev) => prev.map((c) => {
        if (c.id !== convId) return c;
        const m = [...c.messages];
        m[lastIndex] = { role: 'assistant', content, ...(sources.length && content ? { sources } : {}) };
        return { ...c, messages: m };
      }));
    };

    // The results are already in the request, so no tool is offered this turn:
    // measured on llama3.2, offering it made the model write a tool call out as
    // plain text half the time, which the user then saw as the reply.
    const tools = live ? undefined : TOOLS;

    const runTurns = async (base: ChatMessage[]) => {
      const working: any[] = [...base];
      let answered = false;
      for (let step = 0; step < 8; step++) {
        if (ctrl.signal.aborted) break;
        let finalMsg: any = null;
        acc = '';
        for await (const ev of streamChatWithTools(settings.baseUrl, settings.apiKey, settings.model, working, tools, ctrl.signal, (u) => {
          recordUsage(u.prompt_tokens ?? 0, u.completion_tokens ?? 0);
        })) {
          if (ev.type === 'delta') {
            acc += ev.text;
            // A call the model writes out as text usually starts with JSON, so
            // keep it out of the bubble until the turn ends and it is resolved.
            setLast(/^\s*(?:\{|```)/.test(acc) ? '' : acc);
          } else {
            finalMsg = ev.message;
          }
        }
        if (!finalMsg) break;
        // llama3.2 sometimes writes the call out as text instead of calling it.
        // Run that call rather than showing the user the raw JSON.
        const said = finalMsg.content || acc;
        const written = finalMsg.tool_calls?.length ? null : readTextToolCall(said, TOOL_NAMES);
        const calls = finalMsg.tool_calls?.length
          ? finalMsg.tool_calls
          : written
            ? [{ id: `text-call-${step}`, type: 'function', function: { name: written.name, arguments: JSON.stringify(written.args) } }]
            : [];
        if (calls.length) {
          working.push({ role: 'assistant', content: written ? '' : (finalMsg.content ?? ''), tool_calls: calls });
          setNotice({ tone: 'info', text: `Running ${calls.map((t: any) => t.function.name).join(', ')}…` });
          for (const tc of calls) {
            let args: any = {};
            try { args = JSON.parse(tc.function.arguments || '{}'); } catch { args = {}; }
            const result = await runTool(tc.function.name, args);
            // A tool-driven search feeds this reply too, so its articles are
            // shown under the answer just like an up-front search's.
            if (tc.function.name === 'web_search' && Array.isArray(result?.results) && result.results.length) {
              sources = result.results.map((h: any) => ({ title: h.title, url: h.url, date: h.date }));
            }
            // A search's framed text goes to the model as it is; every other
            // tool answers with its own JSON.
            const content = tc.function.name === 'web_search' && typeof result?.context === 'string'
              ? result.context
              : JSON.stringify(result);
            working.push({ role: 'tool', tool_call_id: tc.id, content });
          }
          continue;
        }
        if (looksLikeTextToolCall(said, TOOL_NAMES)) {
          // Shown as text means it never ran, so saying it ran would be a lie.
          setLast('The model tried to call a tool but wrote the call out as text instead of running it, so nothing was done. Try again, or pick a larger model in Settings.');
          answered = true;
          break;
        }
        const text = said || '(no response)';
        setLast(text);
        working.push(finalMsg);
        answered = true;
        break;
      }
      if (!answered && ctrl.signal.aborted) {
        setLast(acc || '(stopped)');
      }
    };

    try {
      try {
        await runTurns(fitted.messages);
      } catch (e: any) {
        const info = classifyThrownError(e);
        if (!hasImages || ctrl.signal.aborted || info.kind !== 'multimodal') throw e;
        // The provider rejected images. Remember that for this model, replace the
        // attachments in the stored conversation, and retry so no later turn resends them.
        rememberModelVision(settings.model, false);
        const cleanHistory = withoutImages(history);
        setConvs((prev) => prev.map((c) => (c.id === convId ? { ...c, messages: withoutImages(c.messages) } : c)));
        setNotice({ tone: 'info', text: 'This model cannot view images — retrying without the attachment…' });
        await runTurns(trimHistory([...system, ...cleanHistory], budget).messages);
      }
    } catch (e: any) {
      if (ctrl.signal.aborted) {
        setLast(acc || '(stopped)');
      } else {
        console.error('[chat] request failed', e);
        setLast(`Error: ${friendlyError(e)}`);
      }
    } finally {
      setStreaming(false);
      abortRef.current = null;
      // "Running …" and "Searching …" describe work in progress; once the turn
      // ends they would read as if it were still going.
      setNotice((n) =>
        n && (n.text.startsWith('Running ') || n.text.startsWith('Searching the web')) ? null : n,
      );
      loadUsage().then(setUsage);
    }
  };

  const send = async () => {
    if ((!input.trim() && !attachment) || streaming) return;
    // The next question replaces what is on screen, so the voice stops too.
    stopSpeech();
    setSpeaking(null);
    const text = input.trim();
    const image = attachment;
    const canSendImage = Boolean(image) && modelCanViewImages(settings.model, settings.visionMode);
    setInput('');
    setAttachment(null);
    setAttachName('');
    const title = text.slice(0, 40) || 'Image';
    const omissionNotice: Notice | undefined = image && !canSendImage
      ? { tone: 'info', text: `${settings.model} cannot view images, so the attachment was left out of this message. Override this in Settings → Model vision.` }
      : undefined;
    let conv = active;
    if (!conv) {
      conv = { id: Date.now().toString(), title, messages: [] };
      setConvs((prev) => [conv!, ...prev]);
      setActiveId(conv.id);
    }
    const userContent = image && canSendImage
      ? [
          ...(text ? [{ type: 'text', text }] : []),
          { type: 'image_url', image_url: { url: image } },
        ]
      : image
        ? `${text ? `${text}\n\n` : ''}${IMAGE_OMITTED_NOTE}`
        : text;
    const userMsg: ChatMessage = { role: 'user', content: userContent };
    const history = [...conv.messages, userMsg];
    setConvs((prev) => prev.map((c) => (c.id === conv!.id ? { ...c, messages: history, title: c.messages.length === 0 ? title : c.title } : c)));
    await generate(conv.id, history, conv.instructions, omissionNotice);
  };

  const regenerate = async () => {
    if (!active || streaming) return;
    stopSpeech();
    setSpeaking(null);
    let lastAssistant = -1;
    for (let i = active.messages.length - 1; i >= 0; i--) {
      if (active.messages[i].role === 'assistant') { lastAssistant = i; break; }
    }
    if (lastAssistant < 0) return;
    await generate(active.id, active.messages.slice(0, lastAssistant), active.instructions);
  };

  const saveEdit = async () => {
    if (!active || !editing || streaming) return;
    const next = editing.text.trim();
    if (!next) return;
    const history = active.messages.slice(0, editing.index);
    history.push({ role: 'user', content: next });
    setEditing(null);
    updateConv(active.id, { messages: history });
    await generate(active.id, history, active.instructions);
  };

  /** Puts a stashed chat back where it was, and forgets the stash. */
  const restoreStashed = (conv: Conv, index?: number) => {
    setConvs((prev) => insertRestored(prev, conv, index));
    setActiveId(conv.id);
    setNotice(null);
    void discardStashed(chatIo);
  };

  /** A chat deleted before this launch is still on disk; offer to put it back. */
  const offerStashed = async (list: Conv[]) => {
    const conv = await loadStashed<Conv>(chatIo);
    if (!conv || list.some((c) => c.id === conv.id)) return;
    setNotice({
      tone: 'info',
      text: `Deleted chat “${conv.title?.trim() || 'Untitled'}” is still recoverable.`,
      action: { label: 'Restore', run: () => restoreStashed(conv) },
    });
  };

  const delConv = async (id: string) => {
    const index = convs.findIndex((c) => c.id === id);
    const conv = convs[index];
    if (!conv) return;
    if (!(await stashChat(chatIo, conv))) {
      setNotice({ tone: 'error', text: 'Could not delete that chat: it was not moved somewhere recoverable.' });
      return;
    }
    setConvs((prev) => prev.filter((c) => c.id !== id));
    if (activeId === id) setActiveId(null);
    setNotice({
      tone: 'info',
      text: `Deleted “${conv.title?.trim() || 'Untitled chat'}”.`,
      action: { label: 'Undo', run: () => restoreStashed(conv, index) },
    });
  };

  const clearAllChats = async () => {
    if (streaming) return;
    if (!window.confirm('Delete every chat and every message? This also removes the saved chat snapshots and clears chat text from the local search index. This cannot be undone.')) return;
    const r = await window.sky.clearChats();
    if (!r.ok) {
      setNotice({ tone: 'error', text: `Could not clear chats: ${r.message ?? 'unknown error'}` });
      return;
    }
    setConvs([]);
    setActiveId(null);
    try {
      await forgetIndexedPrefixes(['chat/']);
      window.dispatchEvent(new CustomEvent('sky-knowledge-updated'));
    } catch {
      // The chats are gone even if the index could not be refreshed.
    }
    setNotice({
      tone: 'info',
      text: r.removed ? `All chats cleared, including ${r.removed} saved snapshot${r.removed === 1 ? '' : 's'}.` : 'All chats cleared.',
    });
  };

  /** Removes one message. A tool call and its replies only make sense together,
   *  so deleting either half drops its partner too. */
  const deleteMessage = (index: number) => {
    if (!active || streaming) return;
    const msgs = active.messages;
    const target = msgs[index];
    if (!target) return;
    if (!window.confirm('Delete this message? The rest of the chat is kept.')) return;
    // The reply may be the one being read, and its words are about to go.
    stopSpeech();
    setSpeaking(null);

    const drop = new Set<number>([index]);
    if (target.role === 'assistant' && target.tool_calls?.length) {
      for (let i = index + 1; i < msgs.length && msgs[i].role === 'tool'; i++) drop.add(i);
    } else if (target.role === 'tool') {
      let start = index;
      while (start > 0 && msgs[start - 1].role === 'tool') start--;
      const caller = start - 1;
      if (caller >= 0 && msgs[caller].role === 'assistant' && msgs[caller].tool_calls?.length) drop.add(caller);
    }
    updateConv(active.id, { messages: msgs.filter((_, i) => !drop.has(i)) });
  };

  const exportChats = async () => {
    const p = await window.sky.saveFile('skycomtec-chats.json');
    if (!p) return;
    await window.sky.writeAbs(p, JSON.stringify(convs, null, 2));
  };

  const importChats = async () => {
    const p = await window.sky.openFile();
    if (!p) return;
    const raw = await window.sky.readAbs(p);
    if (!raw) return;
    try {
      const incoming = parseConversations(raw);
      if (!incoming.length) return;
      const map = new Map(convs.map((c) => [c.id, c]));
      for (const c of incoming) if (c && c.id) map.set(c.id, c);
      setConvs([...map.values()].sort((a, b) => Number(b.id) - Number(a.id)));
    } catch { /* ignore invalid import */ }
  };

  return (
    <div className="split" style={{ height: 'calc(100vh - 120px)' }}>
      <div className="pane card">
        <div className="row" style={{ marginBottom: 10 }}>
          <button className="btn primary" onClick={newConv} style={{ flex: 1 }}>+ New chat</button>
        </div>
        <div className="row" style={{ marginBottom: 10 }}>
          <button className="btn" onClick={exportChats} style={{ flex: 1 }}>Export</button>
          <button className="btn" onClick={importChats} style={{ flex: 1 }}>Import</button>
        </div>
        <div className="row" style={{ marginBottom: 10 }}>
          <button className="btn danger" onClick={clearAllChats} style={{ flex: 1 }} disabled={streaming}>Clear all chats</button>
        </div>
        <details style={{ marginBottom: 10 }}>
          <summary className="muted" style={{ cursor: 'pointer' }}>Saved prompts</summary>
          <div className="row" style={{ marginTop: 6, marginBottom: 6 }}>
            <button className="btn" onClick={savePrompt}>+ Save current input</button>
          </div>
          <div className="list" style={{ maxHeight: 150, overflow: 'auto' }}>
            {prompts.map((p) => (
              <div key={p.id} className="listitem" onClick={() => setInput(p.text)}>
                <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.title}</span>
                <button className="btn" style={{ padding: '2px 6px' }} onClick={(e) => { e.stopPropagation(); savePrompts(prompts.filter((x) => x.id !== p.id)); }}>×</button>
              </div>
            ))}
          </div>
        </details>
        <input
          className="input"
          style={{ marginBottom: 8 }}
          value={chatSearch}
          onChange={(e) => setChatSearch(e.target.value)}
          placeholder="Search chats and messages…"
          aria-label="Search chats"
        />
        <div className="list">
          {shownConvs.map((c) => (
            <div key={c.id} className={`listitem ${activeId === c.id ? 'active' : ''}`} onClick={() => setActiveId(c.id)}>
              <span style={{ display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0 }}>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.title}</span>
                {needle && snippet(c) && <span className="muted" style={{ fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{snippet(c)}</span>}
              </span>
              <button className="btn" onClick={(e) => { e.stopPropagation(); delConv(c.id); }} style={{ padding: '2px 6px' }}>×</button>
            </div>
          ))}
          {convs.length === 0 && <div className="empty">No conversations yet</div>}
          {convs.length > 0 && shownConvs.length === 0 && <div className="empty">No chats match “{chatSearch.trim()}”</div>}
        </div>
        <div className="muted" style={{ fontSize: 12, marginTop: 10, lineHeight: 1.6 }}>
          <div>This chat ≈ {estimateTokens(active?.messages ?? '').toLocaleString()} tokens · context budget {(settings.contextTokens || DEFAULT_CONTEXT_TOKENS).toLocaleString()}</div>
          <div>This PC: {usage.requests.toLocaleString()} requests · {(usage.promptTokens + usage.completionTokens).toLocaleString()} tokens</div>
        </div>
      </div>
      <div className="pane card chatwrap">
        {active?.skill && (
          <div className="row" style={{ marginBottom: 8, gap: 8 }}>
            <span className="badge">Skill: {active.skill.title}</span>
            <button className="btn" style={{ padding: '2px 8px' }} onClick={() => updateConv(active.id, { skill: undefined })}>Remove</button>
          </div>
        )}
        {active && (
          <input
            className="input"
            style={{ marginBottom: 8 }}
            placeholder="Chat instructions (optional, e.g. “Answer briefly in British English”)"
            value={active.instructions ?? ''}
            onChange={(e) => updateConv(active.id, { instructions: e.target.value })}
          />
        )}
        <div className="chatmsgs">
          {active?.messages.map((m, i) => {
            const t = msgText(m.content);
            const img = msgImage(m.content);
            const isLast = i === active.messages.length - 1;
            return (
              <div key={i} className={`chatmsg ${m.role}`}>
                {img && <img src={img} alt="attachment" style={{ maxWidth: '100%', maxHeight: 240, borderRadius: 6, display: 'block', marginBottom: t ? 6 : 0 }} />}
                {editing?.index === i ? (
                  <div className="col" style={{ gap: 6 }}>
                    <textarea
                      className="input"
                      rows={3}
                      value={editing.text}
                      onChange={(e) => setEditing({ index: i, text: e.target.value })}
                      onKeyDown={(e) => { if (e.key === 'Escape') setEditing(null); }}
                      aria-label="Edit message"
                    />
                    <div className="row" style={{ gap: 6 }}>
                      <button className="btn primary" onClick={saveEdit}>Save &amp; resend</button>
                      <button className="btn" onClick={() => setEditing(null)}>Cancel</button>
                    </div>
                    <div className="muted" style={{ fontSize: 11 }}>Later messages in this chat are replaced by the new reply.</div>
                  </div>
                ) : (
                  <>
                {t ? <span dangerouslySetInnerHTML={{ __html: renderMd(t) }} /> : (streaming && isLast ? '…' : null)}
                {m.sources && m.sources.length > 0 && (
                  <div className="chatsources">
                    <span className="muted">Sources</span>
                    {m.sources.map((s, k) => (
                      <a
                        key={k}
                        href={s.url}
                        title={s.title}
                        onClick={(e) => { e.preventDefault(); void window.sky.openExternal(s.url); }}
                      >
                        {s.title}
                        <span className="muted">{` — ${domainOf(s.url)}${s.date ? ` · ${s.date}` : ''}`}</span>
                      </a>
                    ))}
                  </div>
                )}
                <div className="row" style={{ gap: 4, marginTop: 4 }}>
                  {m.role === 'user' && !streaming && (
                    <button className="btn" style={{ padding: '1px 6px', fontSize: 11 }} onClick={() => setEditing({ index: i, text: t })}>Edit</button>
                  )}
                  {m.role === 'assistant' && t && canSpeak() && !(streaming && isLast) && (
                    <button
                      className="btn"
                      style={{ padding: '1px 6px', fontSize: 11 }}
                      onClick={() => toggleSpeak(i, t)}
                      aria-label={speaking === i ? 'Stop reading out loud' : 'Read this reply out loud'}
                      title={speaking === i ? 'Stop reading out loud' : 'Read out loud'}
                    >
                      {speaking === i ? '⏹ Stop' : '🔊 Read out loud'}
                    </button>
                  )}
                  {m.role === 'assistant' && isLast && !streaming && (
                    <button className="btn" style={{ padding: '1px 6px', fontSize: 11 }} onClick={regenerate}>Regenerate</button>
                  )}
                  {!streaming && (
                    <button className="btn" style={{ padding: '1px 6px', fontSize: 11 }} onClick={() => deleteMessage(i)}>Delete</button>
                  )}
                </div>
                  </>
                )}
              </div>
            );
          })}
          {!active && <div className="empty">Start a new chat</div>}
          <div ref={msgsEnd} />
        </div>
        {attachment && (
          <div className="row" style={{ padding: '8px 10px', borderTop: '1px solid var(--border)' }}>
            <img src={attachment} alt={attachName} style={{ height: 48, borderRadius: 6 }} />
            <span className="muted">{attachName}</span>
            <button className="btn" onClick={() => { setAttachment(null); setAttachName(''); }}>Remove</button>
          </div>
        )}
        {voiceStatus && <div className="muted" style={{ padding: '0 10px 6px', fontSize: 12 }}>{voiceStatus}</div>}
        {notice && (
          <div className={`notice ${notice.tone}`} role="status">
            <span style={{ flex: 1 }}>{notice.text}</span>
            {notice.action && (
              <button className="btn primary" style={{ padding: '1px 8px', fontSize: 11 }} onClick={() => notice.action!.run()}>{notice.action.label}</button>
            )}
            <button className="btn" style={{ padding: '1px 6px', fontSize: 11 }} onClick={() => setNotice(null)} aria-label="Dismiss notice">×</button>
          </div>
        )}
        <div className="chatinput">
          <button className="btn" onClick={attachImage} title="Attach image" aria-label="Attach image" style={{ alignSelf: 'flex-end' }}>📎</button>
          <button className={`btn ${recording ? 'danger' : ''}`} onClick={toggleRecording} title={recording ? 'Stop and transcribe' : 'Dictate'} aria-label={recording ? 'Stop dictation' : 'Dictate'} style={{ alignSelf: 'flex-end' }}>{recording ? '⏹' : '🎤'}</button>
          <textarea className="input" value={input} onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
            placeholder="Message… (Enter to send, Shift+Enter newline)" />
          {streaming ? (
            <button className="btn danger" onClick={() => abortRef.current?.abort()}>Stop</button>
          ) : (
            <button className="btn primary" onClick={send}>Send</button>
          )}
        </div>
      </div>
    </div>
  );
}
