// The assistant's tools: schemas, the code that runs each one, and the up-front
// web search. Chat.tsx keeps only the conversation UI and the turn loop.
import type { Source } from './ai';
import { needsLiveSearch, searchQuery, wantsFreshSearch } from './liveQuestion';
import { searchContext } from './searchBlock';

async function askPermission(kind: string, title: string, detail: string): Promise<boolean> {
  const verdict = await window.sky.confirmTool({ kind, title, detail });
  return verdict === 'once' || verdict === 'always';
}

const TASK_FILE = 'tasks/tasks.json';

// Keep these schemas short. llama3.2 on Ollama — the default preset — is a 3B
// model, and with the old long descriptions (a ~3.5 KB tool block) it drifted
// into writing its tool call out as text instead of calling it. Terse schemas
// make that less likely, but not impossible, so questions answered by live
// results are searched up front instead of through a tool call (liveResults).
const fn = (name: string, description: string, properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, ...(required.length ? { required } : {}) } },
});

export const TOOLS = [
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

export const TOOL_NAMES = TOOLS.map((t) => t.function.name);

/**
 * Results fetched before the first request for a question that cannot be
 * answered from training data. A small local model (llama3.2 on Ollama is the
 * default preset) often writes its tool call out as plain text instead of
 * calling it, then answers that it has no real-time access — so for these
 * questions the search is done here and the results are handed to the model.
 * An empty prompt means the question needs no search, or the user said no. The
 * sources are kept so the reply can show which articles it was built from.
 */
export async function liveResults(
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

export async function runTool(name: string, args: any): Promise<any> {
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
