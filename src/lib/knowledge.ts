import { useSettings } from '../store';

export type Chunk = { path: string; text: string; vector: number[] | null };
export type KnowledgeIndex = {
  builtAt: string;
  model: string;
  files: number;
  chunks: Chunk[];
  embeddings: boolean;
  fileHashes?: Record<string, string>;
  /** Which chunker produced these passages; missing means a pre-version index. */
  chunker?: string;
};

import { CHUNKER_VERSION, chunkText, textHash } from './chunking';

export const INDEX_FILE = 'settings/knowledge-index.json';
const MAX_CHUNKS = 900;
const INDEXABLE = new Set(['.md', '.txt', '.json', '.js', '.ts', '.tsx', '.jsx', '.py', '.sh', '.css', '.html', '.yml', '.yaml', '.csv']);
const WATCHED_ROOTS = ['notes/', 'scripts/', 'chat/', 'calendar/', 'tasks/'];

type Settings = ReturnType<typeof useSettings.getState>;

export async function loadIndex(): Promise<KnowledgeIndex | null> {
  const raw = await window.sky.read(INDEX_FILE);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed?.chunks)) return parsed as KnowledgeIndex;
    return null;
  } catch { return null; }
}

async function embedBatch(
  texts: string[],
  baseUrl: string,
  apiKey: string,
  model: string,
  signal?: AbortSignal,
): Promise<number[][] | null> {
  try {
    const res = await fetch(baseUrl.replace(/\/$/, '') + '/embeddings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({ model, input: texts }),
      signal,
    });
    if (!res.ok) return null;
    const json = await res.json();
    const rows = Array.isArray(json?.data) ? json.data : [];
    const vectors = rows.map((r: any) => r?.embedding).filter((v: any) => Array.isArray(v) && v.length > 0);
    if (vectors.length !== texts.length) return null;
    return vectors;
  } catch {
    return null;
  }
}

export async function buildIndex(
  settings: Settings,
  onProgress?: (message: string) => void,
): Promise<{ ok: boolean; message: string; index?: KnowledgeIndex }> {
  onProgress?.('Collecting local files…');
  const files = await window.sky.knowledgeCollect();
  if (!files.length) return { ok: false, message: 'No local notes or scripts were found to index.' };

  const chunks: Chunk[] = [];
  const fileHashes: Record<string, string> = {};
  for (const file of files) {
    fileHashes[file.path] = textHash(file.content);
    for (const text of passagesFor(file.path, file.content)) {
      if (chunks.length >= MAX_CHUNKS) break;
      chunks.push({ path: file.path, text, vector: null });
    }
    if (chunks.length >= MAX_CHUNKS) break;
  }
  if (!chunks.length) return { ok: false, message: 'The local files were empty.' };

  let embeddings = false;
  if (settings.embedModel && settings.baseUrl) {
    const batchSize = 16;
    let failed = false;
    let done = 0;
    for (let i = 0; i < chunks.length; i += batchSize) {
      const batch = chunks.slice(i, i + batchSize);
      onProgress?.(`Embedding ${Math.min(i + batchSize, chunks.length)} of ${chunks.length}…`);
      const vectors = await embedBatch(batch.map((c) => c.text), settings.baseUrl, settings.apiKey, settings.embedModel);
      if (!vectors) { failed = true; break; }
      batch.forEach((chunk, j) => { chunk.vector = vectors[j]; });
      done += batch.length;
    }
    embeddings = !failed && done === chunks.length;
  }

  const index: KnowledgeIndex = {
    builtAt: new Date().toISOString(),
    model: embeddings ? settings.embedModel : 'keyword',
    files: files.length,
    chunks,
    embeddings,
    fileHashes,
    chunker: CHUNKER_VERSION,
  };
  await window.sky.write(INDEX_FILE, JSON.stringify(index));
  return {
    ok: true,
    message: embeddings
      ? `Indexed ${chunks.length} passages from ${files.length} files.`
      : `Indexed ${chunks.length} passages from ${files.length} files using keyword search (embeddings unavailable).`,
    index,
  };
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function keywordScore(query: string, text: string): number {
  const terms = query.toLowerCase().split(/[^a-z0-9]+/i).filter((t) => t.length > 2);
  if (!terms.length) return 0;
  const lower = text.toLowerCase();
  let score = 0;
  for (const term of terms) {
    let idx = lower.indexOf(term);
    while (idx !== -1) {
      score += 1;
      idx = lower.indexOf(term, idx + term.length);
    }
  }
  return score / Math.sqrt(text.length + 1);
}

export type Retrieved = { path: string; text: string; score: number };

export async function retrieve(query: string, settings: Settings, top = 5): Promise<Retrieved[]> {
  const index = await loadIndex();
  if (!index || !index.chunks.length || !query.trim()) return [];

  let queryVector: number[] | null = null;
  if (index.embeddings) {
    const vectors = await embedBatch([query], settings.baseUrl, settings.apiKey, index.model);
    queryVector = vectors?.[0] ?? null;
  }

  const scored = index.chunks.map((chunk) => {
    const score = queryVector && chunk.vector
      ? cosine(queryVector, chunk.vector)
      : keywordScore(query, chunk.text);
    return { path: chunk.path, text: chunk.text, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.filter((r) => r.score > 0).slice(0, top);
}

export function formatContext(results: Retrieved[], maxChars = 6000): string {
  if (!results.length) return '';
  let used = 0;
  const parts: string[] = [];
  for (const r of results) {
    const block = `[${r.path}]\n${r.text.trim()}`;
    if (used + block.length > maxChars) break;
    parts.push(block);
    used += block.length;
  }
  if (!parts.length) return '';
  return [
    'Relevant local context from the user\'s own files on this PC. Use it when helpful and cite the bracketed file path. Do not claim facts that are not supported by the context.',
    '',
    parts.join('\n\n---\n\n'),
  ].join('\n');
}

export function indexSummary(index: KnowledgeIndex | null): string {
  if (!index) return 'No index yet. Build one to let the assistant search your notes and scripts locally.';
  const when = new Date(index.builtAt).toLocaleString();
  return `${index.chunks.length} passages from ${index.files} files · ${index.embeddings ? 'semantic' : 'keyword'} · updated ${when}`;
}

/** Passages worth indexing for one file. An emptied chat file has none, so a
 *  cleared chat never leaves a passage (or the deleted text) in the index. */
function passagesFor(path: string, content: string): string[] {
  // A deleted chat stays recoverable, but must not resurface in search results.
  if (path.replace(/\\/g, '/').endsWith('chat/deleted.json')) return [];
  if (path.replace(/\\/g, '/').endsWith('chat/conversations.json')) {
    try {
      const parsed = JSON.parse(content);
      const list = Array.isArray(parsed) ? parsed : parsed?.conversations;
      if (Array.isArray(list) && !list.some((c: any) => c?.messages?.length)) return [];
    } catch { /* fall through and index it as text */ }
  }
  return chunkText(content);
}

function isIndexablePath(path: string): boolean {
  if (!WATCHED_ROOTS.some((root) => path.startsWith(root))) return false;
  if (path.split('/').some((part) => part.startsWith('.'))) return false;
  const dot = path.lastIndexOf('.');
  return dot >= 0 && INDEXABLE.has(path.slice(dot).toLowerCase());
}

async function bootstrapKeywordIndex(): Promise<KnowledgeIndex | null> {
  const files = await window.sky.knowledgeCollect();
  if (!files.length) return null;
  const chunks: Chunk[] = [];
  const fileHashes: Record<string, string> = {};
  for (const file of files) {
    fileHashes[file.path] = textHash(file.content);
    for (const text of passagesFor(file.path, file.content)) {
      if (chunks.length >= MAX_CHUNKS) break;
      chunks.push({ path: file.path, text, vector: null });
    }
    if (chunks.length >= MAX_CHUNKS) break;
  }
  if (!chunks.length) return null;
  const index: KnowledgeIndex = {
    builtAt: new Date().toISOString(),
    model: 'keyword',
    files: Object.keys(fileHashes).length,
    chunks,
    embeddings: false,
    fileHashes,
    chunker: CHUNKER_VERSION,
  };
  await window.sky.write(INDEX_FILE, JSON.stringify(index));
  return index;
}

/**
 * Incrementally refresh only changed files. Unchanged passages keep their
 * existing vectors, so a note edit re-embeds one passage rather than the vault.
 * If semantic embeddings fail, the changed passages stay keyword-searchable.
 */
export async function syncKnowledgePaths(paths: string[], settings: Settings): Promise<boolean> {
  const changedPaths = [...new Set(paths)].filter(isIndexablePath);
  const loaded = await loadIndex();
  if (!loaded) {
    // Nothing to upgrade on a first run: an index only exists after a build.
    if (!changedPaths.length) return false;
    return Boolean(await bootstrapKeywordIndex());
  }
  const index = loaded;

  // A different chunker invalidates every stored passage, so the whole index is
  // re-chunked once rather than waiting for each file to be edited.
  const staleChunker = index.chunker !== CHUNKER_VERSION;
  if (!changedPaths.length && !staleChunker) return false;
  // Both sources: an older index can hold passages whose file has no hash.
  const knownPaths = [...Object.keys(index.fileHashes ?? {}), ...index.chunks.map((c) => c.path)];
  const targets = staleChunker ? new Set([...knownPaths, ...changedPaths]) : new Set(changedPaths);

  const hashes: Record<string, string> = { ...(index.fileHashes ?? {}) };
  const reusable = new Map<string, number[]>();
  for (const chunk of index.chunks) {
    if (chunk.vector) reusable.set(textHash(chunk.text), chunk.vector);
  }

  let changed = staleChunker;
  let chunks = [...index.chunks];
  for (const path of targets) {
    const content = await window.sky.read(path);
    if (content === null) {
      if (hashes[path] !== undefined) {
        delete hashes[path];
        chunks = chunks.filter((c) => c.path !== path);
        changed = true;
      }
      continue;
    }
    const hash = textHash(content);
    if (hashes[path] === hash) continue;
    chunks = chunks.filter((c) => c.path !== path);
    for (const text of passagesFor(path, content)) {
      if (chunks.length >= MAX_CHUNKS) break;
      chunks.push({ path, text, vector: reusable.get(textHash(text)) ?? null });
    }
    hashes[path] = hash;
    changed = true;
  }

  if (!changed) return false;

  if (index.embeddings) {
    const pending = chunks.filter((c) => !c.vector && c.text);
    if (pending.length) {
      const batchSize = 16;
      for (let i = 0; i < pending.length; i += batchSize) {
        const batch = pending.slice(i, i + batchSize);
        const vectors = await embedBatch(batch.map((c) => c.text), settings.baseUrl, settings.apiKey, index.model);
        if (!vectors) break;
        batch.forEach((chunk, j) => { chunk.vector = vectors[j]; });
      }
    }
  }

  const next: KnowledgeIndex = {
    ...index,
    builtAt: new Date().toISOString(),
    files: new Set(chunks.map((c) => c.path)).size,
    chunks,
    fileHashes: hashes,
    chunker: CHUNKER_VERSION,
  };
  await window.sky.write(INDEX_FILE, JSON.stringify(next));
  return true;
}

/**
 * Drops indexed passages under the given path prefixes, e.g. chat/ once every
 * chat is deleted, so the deleted text cannot come back through retrieval.
 */
export async function forgetIndexedPrefixes(prefixes: string[]): Promise<boolean> {
  const index = await loadIndex();
  if (!index) return false;
  const under = (p: string) => prefixes.some((prefix) => p === prefix || p.startsWith(prefix));
  const chunks = index.chunks.filter((c) => !under(c.path));
  if (chunks.length === index.chunks.length) return false;
  const fileHashes = Object.fromEntries(Object.entries(index.fileHashes ?? {}).filter(([p]) => !under(p)));
  const next: KnowledgeIndex = {
    ...index,
    builtAt: new Date().toISOString(),
    files: new Set(chunks.map((c) => c.path)).size,
    chunks,
    fileHashes,
  };
  await window.sky.write(INDEX_FILE, JSON.stringify(next));
  return true;
}

let pendingPaths = new Set<string>();
let syncTimer: ReturnType<typeof setTimeout> | null = null;
let syncRunning = false;
/** Set when the stored index was built by a different chunker. */
let chunkerUpgradePending = false;

function scheduleSync(paths: string[]): void {
  for (const path of paths) {
    if (isIndexablePath(path)) pendingPaths.add(path);
  }
  if (!pendingPaths.size) return;
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(flushSync, 1200);
}

async function flushSync(): Promise<void> {
  syncTimer = null;
  if (syncRunning) {
    if (pendingPaths.size || chunkerUpgradePending) syncTimer = setTimeout(flushSync, 1000);
    return;
  }
  if (!pendingPaths.size && !chunkerUpgradePending) return;
  const paths = [...pendingPaths];
  pendingPaths = new Set();
  chunkerUpgradePending = false;
  syncRunning = true;
  try {
    const updated = await syncKnowledgePaths(paths, useSettings.getState());
    if (updated) window.dispatchEvent(new CustomEvent('sky-knowledge-updated'));
  } catch {
    // Indexing is best-effort and must never interrupt editing.
  } finally {
    syncRunning = false;
    if (pendingPaths.size || chunkerUpgradePending) syncTimer = setTimeout(flushSync, 800);
  }
}

export function startKnowledgeAutoSync(): () => void {
  const off = window.sky.onKnowledgeChanged((paths) => scheduleSync(paths));
  // Upgrade an index built by an older chunker without waiting for an edit.
  chunkerUpgradePending = true;
  void flushSync();
  return () => {
    off();
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = null;
    pendingPaths = new Set();
    chunkerUpgradePending = false;
  };
}
