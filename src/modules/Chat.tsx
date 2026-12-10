import React, { useEffect, useRef, useState } from 'react';
import { Mic, Paperclip, Square } from 'lucide-react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { DEFAULT_CONTEXT_TOKENS, useSettings } from '../store';
import { ChatMessage, Source, streamChatWithTools, readTextToolCall, looksLikeTextToolCall, OLLAMA_PRESET, ollamaRoot } from '../lib/ai';
import { classifyThrownError } from '../lib/aiError';
import { hasImagePart, msgText, trimHistory, withoutImages, IMAGE_OMITTED_NOTE, estimateTokens, todayLine } from '../lib/chatHistory';
import { modelCanViewImages, rememberModelVision } from '../lib/modelVision';
import { blobToWav } from '../lib/wav';
import { loadUsage, recordUsage, Usage } from '../lib/usage';
import { forgetIndexedPrefixes, formatContext, retrieve } from '../lib/knowledge';
import { discardStashed, insertRestored, loadStashed, stashChat } from '../lib/deletedChats';
import { SKILLS_DIR, takePendingSkill } from '../lib/skills';
import { clearPendingAgent, loadAgents, peekPendingAgent } from '../lib/agents';
import { TOOLS, TOOL_NAMES, liveResults, runTool } from '../lib/chatTools';
import { canSpeak, findVoice, speechText, stopSpeech } from '../lib/speech';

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
type Conv = { id: string; title: string; messages: ChatMessage[]; instructions?: string; skill?: { name: string; title: string }; agent?: { id: string; name: string } };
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
  const autoStopRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The last recording that did not become text, so it can be sent again
  // without asking the user to speak again.
  const [failedBlob, setFailedBlob] = useState<Blob | null>(null);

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
      // An agent chosen in the Agents module also arrives as its own chat.
      const pendingAgent = peekPendingAgent();
      if (pendingAgent) {
        const fresh: Conv = { id: Date.now().toString(), title: pendingAgent.name, messages: [], agent: pendingAgent };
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
      const chosen = peekPendingAgent();
      if (chosen && convs.some((c) => c.agent?.id === chosen.id)) clearPendingAgent();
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
      const chosen = peekPendingAgent();
      if (chosen && convsRef.current.some((c) => c.agent?.id === chosen.id)) clearPendingAgent();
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

  /** Removes the old --convert flag, then restarts the server so it takes effect. */
  const fixDictationScript = async () => {
    setNotice({ tone: 'info', text: 'Fixing the dictation start script…' });
    try {
      const fixed = await window.sky.whisperFixStartScript();
      if (!fixed.ok) { setNotice({ tone: 'error', text: fixed.message }); return; }
      const started = await window.sky.whisperStartServer(settings.whisperUrl);
      if (started.ok) {
        setVoiceStatus('');
        setNotice({ tone: 'info', text: `${fixed.message} The server is running again. Press “Send again” for the last recording, or press the mic.` });
      } else {
        setNotice({ tone: 'error', text: `${fixed.message} ${started.message}` });
      }
    } catch (e: any) {
      setNotice({ tone: 'error', text: `Could not fix the start script: ${e?.message ?? e}` });
    }
  };

  const transcribe = async (blob: Blob) => {
    setVoiceStatus('Transcribing…');
    setFailedBlob(null);
    try {
      // The main process sends the audio, the same way the two Tests in
      // Settings do, so a browser security rule cannot block chat alone.
      // The server reads WAV directly, so the app converts the recording here.
      let send = blob;
      try { send = await blobToWav(blob); } catch { /* send the recording as it is */ }
      const isWav = send.type === 'audio/wav';
      const bytes = new Uint8Array(await send.arrayBuffer());
      const r = await window.sky.whisperTranscribe(
        settings.whisperUrl,
        settings.apiKey,
        settings.whisperModel || 'whisper-1',
        settings.whisperLanguage || 'auto',
        bytes,
        isWav ? 'dictation.wav' : 'dictation.webm',
        send.type || 'audio/webm',
      );
      if (!r.ok) throw new Error(r.message);
      const said = r.text.trim();
      if (!said) {
        setFailedBlob(blob);
        setVoiceStatus('No speech was heard. Try again and speak a little louder.');
        return;
      }
      setInput((prev) => (prev ? prev + ' ' : '') + said);
      setVoiceStatus('');
    } catch (e: any) {
      // Keep the audio: a server that was busy must not cost the words.
      setFailedBlob(blob);
      setVoiceStatus(`Transcription failed: ${e?.message ?? e}`);
      // An older start script asks for FFmpeg, which this PC cannot do. Say how
      // to repair it instead of leaving the error alone. The server answers
      // "FFmpeg conversion failed", which has no "convert" in it.
      if (/convert|ffmpeg/i.test(String(e?.message ?? ''))) {
        setNotice({
          tone: 'error',
          text: 'The dictation server still has the old --convert flag in its start script. Press “Fix now” to remove it and start the server again.',
          action: { label: 'Fix now', run: fixDictationScript },
        });
      }
    }
  };

  /** Check the server before the user speaks, not after. */
  const serverIsReady = async (): Promise<boolean> => {
    setVoiceStatus('Checking the dictation server…');
    const check = await window.sky.whisperTest(settings.whisperUrl, settings.apiKey, settings.whisperModel || 'whisper-1');
    if (check.ok) return true;
    setVoiceStatus('');
    // An old start script keeps the server down or makes it fail, so this
    // check must offer the same one-step repair as a failed transcription.
    let usesConvert = false;
    try { usesConvert = (await window.sky.whisperServerStatus(settings.whisperUrl)).usesConvert; } catch { /* status is best effort */ }
    if (usesConvert || /convert|ffmpeg/i.test(check.message)) {
      setNotice({
        tone: 'error',
        text: 'The dictation start script still uses --convert. Press “Fix now” to remove it and start the server again.',
        action: { label: 'Fix now', run: fixDictationScript },
      });
      return false;
    }
    setNotice({
      tone: 'error',
      text: `The dictation server did not answer. ${check.message}`,
      action: {
        label: 'Start server',
        run: async () => {
          setNotice({ tone: 'info', text: 'Starting the dictation server…' });
          const r = await window.sky.whisperStartServer(settings.whisperUrl);
          setNotice({ tone: r.ok ? 'info' : 'error', text: r.message });
        },
      },
    });
    return false;
  };

  const startRecording = async () => {
    if (recording) return;
    if (!(await serverIsReady())) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: settings.micDeviceId ? { deviceId: { exact: settings.micDeviceId } } : true,
      });
      const recorder = new MediaRecorder(stream);
      chunksRef.current = [];
      recorder.ondataavailable = (e) => { if (e.data.size) chunksRef.current.push(e.data); };
      recorder.onstop = async () => {
        clearTimeout(autoStopRef.current);
        stream.getTracks().forEach((t) => t.stop());
        setRecording(false);
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        console.log(`[dictation] recorded ${blob.size} bytes, type ${blob.type}`);
        if (!blob.size) { setVoiceStatus('No audio was captured. Check the mic in Settings.'); return; }
        await transcribe(blob);
      };
      recorderRef.current = recorder;
      recorder.start();
      setRecording(true);
      setVoiceStatus('Recording… press the mic or the dictation shortcut to stop. It stops by itself after 2 minutes.');
      // A lost stop press must not record all day.
      autoStopRef.current = setTimeout(() => recorderRef.current?.stop(), 120000);
    } catch (e: any) {
      console.error('[dictation] microphone unavailable:', e?.name, e?.message);
      setVoiceStatus(`Microphone unavailable: ${e?.message ?? e}`);
    }
  };

  const toggleRecording = async () => {
    if (recording) recorderRef.current?.stop();
    else await startRecording();
  };

  // The global shortcut (Ctrl+Alt+D by default) works from any app: it brings
  // the chat forward and starts or stops one recording.
  const toggleRef = useRef<() => void>(() => {});
  toggleRef.current = () => { void toggleRecording(); };
  useEffect(() => {
    window.sky.onDictationToggle(() => toggleRef.current());
  }, []);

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
    // An agent reads its saved file on every turn, like a skill, and can limit
    // the tools offered and override the model.
    const agentRef = convsRef.current.find((c) => c.id === convId)?.agent;
    let agentTools: string[] | null = null;
    let agentModel = '';
    if (agentRef) {
      const saved = (await loadAgents()).find((a) => a.id === agentRef.id);
      if (saved) {
        if (saved.instructions.trim()) system.push({ role: 'system', content: saved.instructions.trim() });
        if (saved.tools.length) agentTools = saved.tools;
        if (saved.model.trim()) agentModel = saved.model.trim();
      }
    }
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
    const tools = live ? undefined : agentTools ? TOOLS.filter((t) => agentTools!.includes(t.function.name)) : TOOLS;

    const runTurns = async (base: ChatMessage[]) => {
      const working: any[] = [...base];
      let answered = false;
      for (let step = 0; step < 8; step++) {
        if (ctrl.signal.aborted) break;
        let finalMsg: any = null;
        acc = '';
        for await (const ev of streamChatWithTools(settings.baseUrl, settings.apiKey, agentModel || settings.model, working, tools, ctrl.signal, (u) => {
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
        const info = classifyThrownError(e);
        const missingModel =
          info.kind === 'model' && /not found|try pulling/i.test(String(e?.detail ?? e?.message ?? ''));
        // A missing local model or a stopped Ollama server has a known fix, so
        // say what to do and offer the local preset in one click. A stopped
        // server counts only for a local address: a cloud provider's outage
        // must not look like the user's own Ollama is down.
        if (ollamaRoot(settings.baseUrl) && (info.kind === 'network' || missingModel)) {
          const text = missingModel
            ? `The local model “${settings.model}” is not downloaded. In a terminal, run: ollama pull ${settings.model}. Then press Regenerate.`
            : 'Ollama is not running on this PC, so the local model cannot answer. Start Ollama, then press Regenerate.';
          setLast(text);
          setNotice({
            tone: 'error',
            text,
            action: {
              label: 'Use Ollama (local)',
              run: () => {
                settings.set({ ...OLLAMA_PRESET });
                setNotice({
                  tone: 'info',
                  text: `Ollama (local) is selected with ${OLLAMA_PRESET.model}. Start Ollama, then press Regenerate.`,
                });
              },
            },
          });
        } else {
          setLast(`Error: ${friendlyError(e)}`);
        }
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
        {active?.agent && (
          <div className="row" style={{ marginBottom: 8, gap: 8 }}>
            <span className="badge">Agent: {active.agent.name}</span>
            <button className="btn" style={{ padding: '2px 8px' }} onClick={() => updateConv(active.id, { agent: undefined })}>Remove</button>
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
        {voiceStatus && (
          <div className="row" style={{ padding: '0 10px 6px', gap: 8 }}>
            <span className="muted" style={{ fontSize: 12, flex: 1 }}>{voiceStatus}</span>
            {failedBlob && !recording && (
              <button className="btn" style={{ padding: '1px 8px', fontSize: 11 }} onClick={() => transcribe(failedBlob)}>Send again</button>
            )}
          </div>
        )}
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
          <button className="btn" onClick={attachImage} title="Attach image" aria-label="Attach image" style={{ alignSelf: 'flex-end', display: 'flex', alignItems: 'center', gap: 6 }}><Paperclip size={14} /> Attach</button>
          <button className={`btn ${recording ? 'danger' : ''}`} onClick={toggleRecording} title={recording ? 'Stop and transcribe' : 'Dictate'} aria-label={recording ? 'Stop dictation' : 'Dictate'} style={{ alignSelf: 'flex-end', display: 'flex', alignItems: 'center', gap: 6 }}>{recording ? <><Square size={14} /> Stop</> : <><Mic size={14} /> Dictate</>}</button>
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
