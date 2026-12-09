import { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, Tray, Menu, globalShortcut, nativeImage, Notification, clipboard, utilityProcess } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { autoUpdater } from 'electron-updater';
import { parseCommand } from './command';
import { CHAT_REL, atomicWrite, readChatFile, saveChatFile } from './durable';
import { verifyBackup, writeManifest } from './backup';
import { clearAllChats } from './clearChats';
import { restoreBackup } from './restoreBackup';
import { searchWeb } from './webSearch';

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let quickCaptureShortcut: string | null = null;
const SHORTCUT_CANDIDATES = [
  'CommandOrControl+Alt+Space',
  'CommandOrControl+Shift+Space',
  'CommandOrControl+Alt+N',
  'Alt+Shift+N',
];

function safeResolve(relPath: string): string | null {
  const root = getDataRoot();
  if (typeof relPath !== 'string' || relPath.includes('\0')) return null;
  const full = path.resolve(root, relPath);
  const rel = path.relative(root, full);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return full;
}

// IPC argument validation: reject unexpected types and oversized payloads.
const str = (v: unknown, max = 4096): string | null =>
  typeof v === 'string' && v.length <= max ? v : null;
const SECRET_NAME = /^[A-Za-z0-9:_-]{1,128}$/;
const EXPORT_EXT = /\.(json|md|txt)$/i;

const isDev = !app.isPackaged;

// ---------- Durable writes, tool audit ----------
// ---------- Chat persistence ----------
// Chats are the one file rewritten constantly while the app runs, so they go
// through ./durable: a valid-JSON guard, the previous state kept as `.1`, and a
// fallback to it when the live file is ever damaged.
function auditLog(event: string, detail: string): void {
  try {
    const dir = path.join(getDataRoot(), 'logs');
    fs.mkdirSync(dir, { recursive: true });
    const line = JSON.stringify({ at: new Date().toISOString(), event, detail: detail.slice(0, 500) });
    fs.appendFileSync(path.join(dir, 'tool-audit.log'), line + '\n', 'utf8');
  } catch {
    // Auditing is best effort and must never break a tool call.
  }
}

function permissionsPath() {
  return path.join(getDataRoot(), 'settings', 'permissions.json');
}
function readPermissions(): Record<string, boolean> {
  try {
    const parsed = JSON.parse(fs.readFileSync(permissionsPath(), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function getDataRoot(): string {
  // Local-first: everything private lives under the user's home.
  const home = app.getPath('home');
  const root = path.join(home, 'Skycomtec');
  if (!fs.existsSync(root)) fs.mkdirSync(root, { recursive: true });
  for (const sub of ['notes', 'calendar', 'scripts', 'automations', 'chat', 'tasks', 'settings', 'logs']) {
    const p = path.join(root, sub);
    if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
  }
  return root;
}

function secretsPath() {
  return path.join(getDataRoot(), 'settings', 'secrets.json');
}
function readSecrets(): Record<string, string> {
  const p = secretsPath();
  if (!fs.existsSync(p)) return {};
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return {}; }
}
function writeSecrets(obj: Record<string, string>) {
  fs.mkdirSync(path.dirname(secretsPath()), { recursive: true });
  fs.writeFileSync(secretsPath(), JSON.stringify(obj), 'utf8');
}

/** Reads one secret, decrypting it when the OS keychain is available. */
function readSecret(name: string): string | null {
  const v = readSecrets()[name];
  if (!v) return null;
  if (v.startsWith('enc:')) {
    try { return safeStorage.decryptString(Buffer.from(v.slice(4), 'base64')); } catch { return null; }
  }
  if (v.startsWith('plain:')) return v.slice(6);
  return null;
}

/** Opens a web address in the default browser; anything else is refused. */
async function openInBrowser(raw: string): Promise<boolean> {
  let parsed: URL;
  try { parsed = new URL(String(raw ?? '')); } catch { return false; }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
  await shell.openExternal(parsed.toString());
  return true;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: 'Skycomtec Assistant',
    backgroundColor: '#0f1115',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  // Allow microphone capture for local dictation; deny everything else.
  mainWindow.webContents.session.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'media'));

  // A link in a reply opens in the user's browser: the window itself never
  // leaves the assistant, so there is always a way back to the chat.
  const contents = mainWindow.webContents;
  contents.setWindowOpenHandler(({ url }) => {
    void openInBrowser(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    // The dev server's own pages (and reloads) still load in the window.
    try {
      const to = new URL(url);
      if (to.protocol === 'http:' && to.origin === new URL(contents.getURL()).origin) return;
    } catch { /* unparsable: refuse below */ }
    event.preventDefault();
    void openInBrowser(url);
  });

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173');
    mainWindow.webContents.openDevTools({ mode: 'detach' });
    mainWindow.webContents.on('console-message', (_e, level, message, line, source) => {
      console.log(`[renderer:${level}] ${message} (${source}:${line})`);
    });
    mainWindow.webContents.on('render-process-gone', (_e, details) => {
      console.error('[renderer] process gone:', details.reason);
    });
  } else {
    mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'build-vite', 'index.html'));
  }

  // Closing the window keeps the assistant available in the tray.
  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      mainWindow?.hide();
    }
  });
}

function trayIcon() {
  const p = app.isPackaged ? path.join(process.resourcesPath, 'icon.png') : path.join(__dirname, '..', 'build', 'icon.png');
  const img = nativeImage.createFromPath(p);
  return img.isEmpty() ? img : img.resize({ width: 16, height: 16 });
}

function showWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function quickCapture() {
  showWindow();
  mainWindow?.webContents.send('quick-capture');
}

ipcMain.handle('shortcut:get', () => quickCaptureShortcut);

ipcMain.handle('notify:show', (_e, title: string, body: string) => {
  if (!Notification.isSupported()) return false;
  const t = str(title, 200);
  const b = str(body, 2000);
  if (t === null || b === null) return false;
  const n = new Notification({ title: t, body: b });
  n.on('click', showWindow);
  n.show();
  return true;
});

function setupTray() {
  const icon = trayIcon();
  if (icon.isEmpty()) console.error('[startup] tray icon could not be loaded');
  tray = new Tray(icon);
  tray.setToolTip('Skycomtec Assistant');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Skycomtec', click: showWindow },
    { label: 'Quick note', click: quickCapture },
    { type: 'separator' },
    { label: 'Quit', click: () => { isQuitting = true; app.quit(); } },
  ]));
  tray.on('click', showWindow);
}

// A second copy would keep its own in-memory chat state and save it over the
// first copy's files, so only one may run. Opening the app again focuses it.
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  console.log('[startup] another Skycomtec Assistant is already running — exiting');
  app.quit();
} else {
  app.on('second-instance', () => showWindow());
}

app.whenReady().then(() => {
  if (!hasSingleInstanceLock) return;
  app.setAppUserModelId('com.skycomtec.assistant');
  getDataRoot();
  loadAllowedProjects();
  createWindow();
  startKnowledgeWatcher();
  startFreebuffWatcher();
  setupTray();
  for (const combo of SHORTCUT_CANDIDATES) {
    if (globalShortcut.register(combo, quickCapture)) { quickCaptureShortcut = combo; break; }
  }
  console.log(`[startup] quick-capture shortcut: ${quickCaptureShortcut ?? 'none available'}`);
  // One snapshot per session start, refreshed every six hours while it runs.
  // Both run in a utility process, so neither can hold up the window.
  startBackup('launch');
  setInterval(() => startBackup('scheduled'), 6 * 60 * 60 * 1000);
  autoUpdater.autoDownload = false;
  const feed = readFeedUrl();
  if (feed) { try { autoUpdater.setFeedURL({ provider: 'generic', url: feed }); } catch { /* reported on check */ } }
  console.log(`[startup] updates: ${feed ?? 'no feed configured — update checks off'}`);
  const send = (s: any) => mainWindow?.webContents.send('updater:status', s);
  autoUpdater.on('checking-for-update', () => send({ status: 'checking' }));
  autoUpdater.on('update-available', (info) => send({ status: 'available', version: info.version }));
  autoUpdater.on('update-not-available', () => send({ status: 'none' }));
  autoUpdater.on('download-progress', (p) => send({ status: 'downloading', percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', (info) => send({ status: 'downloaded', version: info.version }));
  autoUpdater.on('error', (err) => send({ status: 'error', message: describeUpdateError(err, readFeedUrl() ?? 'the update server') }));
  // A silent background check keeps long-running installs from drifting behind
  // the shipped build (the reason a fix can be "done" yet still not running).
  setTimeout(() => {
    if (!app.isPackaged) return;
    if (!feed) { send({ status: 'unconfigured', message: NO_FEED_MESSAGE }); return; }
    autoUpdater.checkForUpdates().catch((e: any) => send({ status: 'error', message: describeUpdateError(e, feed) }));
  }, 15000);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  isQuitting = true;
  globalShortcut.unregisterAll();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ---------- IPC: filesystem (local-first, private) ----------
ipcMain.handle('fs:dataRoot', () => getDataRoot());

// Build identity: answers "which build am I actually running?".
ipcMain.handle('app:info', () => {
  let builtAt: string | null = null;
  try { builtAt = fs.statSync(app.getAppPath()).mtime.toISOString(); } catch { /* ignore */ }
  return {
    version: app.getVersion(),
    packaged: app.isPackaged,
    installPath: process.execPath,
    appPath: app.getAppPath(),
    builtAt,
    updateFeed: readFeedUrl(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
  };
});

// One gate for every tool that can change or read something outside the app.
ipcMain.handle('perm:request', async (_e, req: any) => {
  const kind = String(req?.kind ?? 'action').slice(0, 40);
  const title = String(req?.title ?? 'The assistant needs permission').slice(0, 120);
  const detail = String(req?.detail ?? '').slice(0, 2000);
  const perms = readPermissions();
  if (perms[kind] === true) {
    auditLog('allow-always', `${kind}: ${detail}`);
    return 'always';
  }
  const win = BrowserWindow.getFocusedWindow() ?? mainWindow;
  const options = {
    type: 'question' as const,
    buttons: ['Allow once', 'Always allow', 'Deny'],
    defaultId: 2,
    cancelId: 2,
    noLink: true,
    title: 'Skycomtec Assistant',
    message: title,
    detail: detail || undefined,
  };
  const result = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
  const verdict = result.response === 0 ? 'once' : result.response === 1 ? 'always' : 'deny';
  if (verdict === 'always') {
    perms[kind] = true;
    atomicWrite(permissionsPath(), JSON.stringify(perms, null, 2));
  }
  auditLog(verdict === 'deny' ? 'deny' : 'allow', `${kind}: ${detail}`);
  return verdict;
});

ipcMain.handle('fs:list', async (_e, relPath: string) => {
  const full = safeResolve(relPath || '.');
  if (!full || !fs.existsSync(full)) return [];
  const root = getDataRoot();
  const rel = path.relative(root, full).replace(/\\/g, '/') || '.';
  const entries = fs.readdirSync(full, { withFileTypes: true });
  return entries.map((e) => ({
    name: e.name,
    isDir: e.isDirectory(),
    path: (rel === '.' ? e.name : rel + '/' + e.name),
  }));
});

ipcMain.handle('fs:read', async (_e, relPath: string) => {
  const full = safeResolve(relPath);
  if (!full) return null;
  if (relPath === CHAT_REL) {
    const chat = readChatFile(getDataRoot());
    if (chat.recovered) auditLog('chat-recovered', 'restored the last readable chats from copy 1');
    return chat.body;
  }
  if (!fs.existsSync(full)) return null;
  const stat = fs.statSync(full);
  if (stat.isDirectory()) return null;
  return fs.readFileSync(full, 'utf8');
});

ipcMain.handle('fs:write', async (_e, relPath: string, content: string) => {
  const rel = str(relPath);
  const body = str(content, 16 * 1024 * 1024);
  const full = rel !== null ? safeResolve(rel) : null;
  if (!full || rel === null || body === null) return false;
  if (rel === CHAT_REL) {
    // Never replace readable chats with a payload that could not be read back.
    if (!saveChatFile(getDataRoot(), body)) {
      auditLog('chat-write-rejected', 'refused to save chat data that is not valid JSON');
      return false;
    }
  } else {
    atomicWrite(full, body);
  }
  notifyKnowledge(rel);
  return true;
});

ipcMain.handle('fs:delete', async (_e, relPath: string) => {
  const full = safeResolve(relPath);
  if (!full || !fs.existsSync(full)) return false;
  if (fs.statSync(full).isDirectory()) return false;
  fs.unlinkSync(full);
  notifyKnowledge(relPath);
  return true;
});

ipcMain.handle('fs:rename', async (_e, from: string, to: string) => {
  const f = safeResolve(from);
  const t = safeResolve(to);
  if (!f || !t) return false;
  fs.renameSync(f, t);
  notifyKnowledge(from);
  notifyKnowledge(to);
  return true;
});

ipcMain.handle('fs:exists', async (_e, relPath: string) => {
  const full = safeResolve(relPath);
  return !!full && fs.existsSync(full);
});

ipcMain.handle('secrets:available', () => safeStorage.isEncryptionAvailable());

ipcMain.handle('secrets:set', async (_e, name: string, value: string) => {
  if (typeof name !== 'string' || !SECRET_NAME.test(name)) return false;
  if (typeof value !== 'string' || value.length > 64 * 1024) return false;
  const obj = readSecrets();
  if (value === '') { delete obj[name]; writeSecrets(obj); return true; }
  if (!safeStorage.isEncryptionAvailable()) { obj[name] = 'plain:' + value; writeSecrets(obj); return true; }
  const enc = safeStorage.encryptString(value).toString('base64');
  obj[name] = 'enc:' + enc;
  writeSecrets(obj);
  return true;
});

ipcMain.handle('secrets:get', async (_e, name: string) => {
  if (typeof name !== 'string' || !SECRET_NAME.test(name)) return null;
  return readSecret(name);
});

ipcMain.handle('secrets:delete', async (_e, name: string) => {
  if (typeof name !== 'string' || !SECRET_NAME.test(name)) return false;
  const obj = readSecrets();
  delete obj[name];
  writeSecrets(obj);
  return true;
});

ipcMain.handle('dialog:openDirectory', async () => {
  const r = await dialog.showOpenDialog(mainWindow!, { properties: ['openDirectory', 'createDirectory'] });
  if (r.canceled || !r.filePaths.length) return null;
  return r.filePaths[0];
});

ipcMain.handle('fs:search', async (_e, rootRel: string, query: string) => {
  const rel = str(rootRel, 1024);
  const term = str(query, 200);
  if (rel === null || term === null) return [];
  const base = safeResolve(rel || '.');
  if (!base) return [];
  const results: { path: string; snippet: string }[] = [];
  const q = term.toLowerCase().trim();
  if (!q) return results;
  function walk(dir: string, rel: string) {
    if (!fs.existsSync(dir)) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      const r = (rel ? rel + '/' + e.name : e.name).replace(/\\/g, '/');
      if (e.isDirectory()) walk(full, r);
      else {
        try {
          const content = fs.readFileSync(full, 'utf8');
          const idx = content.toLowerCase().indexOf(q);
          if (idx >= 0) {
            const start = Math.max(0, idx - 60);
            const snippet = content.slice(start, idx + q.length + 60).replace(/\s+/g, ' ');
            results.push({ path: r, snippet });
          }
        } catch { /* skip binary */ }
      }
    }
  }
  walk(base, rootRel);
  return results.slice(0, 100);
});

ipcMain.handle('backup:copy', async (_e, destPath: string) => {
  if (typeof destPath !== 'string' || !destPath) return false;
  const root = getDataRoot();
  fs.cpSync(root, destPath, { recursive: true });
  writeManifest(destPath);
  return true;
});

ipcMain.handle('dialog:openFile', async () => {
  const r = await dialog.showOpenDialog(mainWindow!, { properties: ['openFile'] });
  if (r.canceled || !r.filePaths.length) return null;
  return r.filePaths[0];
});

ipcMain.handle('dialog:saveFile', async (_e, defaultName: string) => {
  const name = str(defaultName, 255) ?? 'export.json';
  const r = await dialog.showSaveDialog(mainWindow!, { defaultPath: name });
  if (r.canceled || !r.filePath) return null;
  return r.filePath;
});

ipcMain.handle('shell:openExternal', async (_e, url: string) => {
  const raw = str(url, 2048);
  return raw ? openInBrowser(raw) : false;
});

ipcMain.handle('shell:openPath', async (_e, relPath: string) => {
  const full = safeResolve(relPath || '.');
  if (!full) return false;
  await shell.openPath(full);
  return true;
});

// Run a local script (node/python/bun) and capture output.
ipcMain.handle('run:script', async (_e, opts: { command: string; cwd?: string; timeoutMs?: number }) => {
  if (!opts || typeof opts !== 'object') return { ok: false, stdout: '', stderr: 'Invalid options' };
  if (typeof opts.command !== 'string' || opts.command.length > 4096) return { ok: false, stdout: '', stderr: 'Invalid command' };
  if (opts.cwd !== undefined && typeof opts.cwd !== 'string') return { ok: false, stdout: '', stderr: 'Invalid working directory' };
  if (opts.timeoutMs !== undefined && (typeof opts.timeoutMs !== 'number' || !Number.isFinite(opts.timeoutMs))) return { ok: false, stdout: '', stderr: 'Invalid timeout' };
  const parts = parseCommand(opts.command);
  if (!parts) return { ok: false, stdout: '', stderr: 'Command rejected: shell operators (; | & > < $ `) and line breaks are not allowed.' };
  const cwd = opts.cwd ? safeResolve(opts.cwd) : getDataRoot();
  if (!cwd) return { ok: false, stdout: '', stderr: 'Invalid working directory' };
  const timeoutMs = Math.min(Math.max(opts.timeoutMs ?? 30000, 1000), 10 * 60 * 1000);
  const cap = 1024 * 1024 * 4;

  const { spawn } = await import('node:child_process');
  return await new Promise<{ ok: boolean; stdout: string; stderr: string }>((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let child: import('node:child_process').ChildProcess | null = null;
    const finish = (ok: boolean, extra?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok, stdout, stderr: extra ? stderr + extra : stderr });
    };
    const timer = setTimeout(() => {
      child?.kill();
      finish(false, `\nTimed out after ${timeoutMs / 1000}s`);
    }, timeoutMs);
    try {
      child = spawn(parts[0], parts.slice(1), { cwd, windowsHide: true, shell: false });
    } catch (e: any) {
      finish(false, String(e?.message ?? e));
      return;
    }
    child.stdout?.on('data', (d) => {
      stdout += d.toString();
      if (stdout.length > cap) stdout = stdout.slice(0, cap) + '\n[output truncated]';
    });
    child.stderr?.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > cap) stderr = stderr.slice(0, cap) + '\n[output truncated]';
    });
    child.on('error', (e: any) => finish(false, String(e?.message ?? e)));
    child.on('close', (code) => finish(code === 0));
  });
});

ipcMain.handle('updater:check', async () => {
  if (!app.isPackaged) {
    return { status: 'dev', message: 'Update checks only run in the installed app, not in a development run.' };
  }
  const feed = readFeedUrl();
  if (!feed) return { status: 'unconfigured', message: NO_FEED_MESSAGE };
  try {
    autoUpdater.setFeedURL({ provider: 'generic', url: feed });
    await autoUpdater.checkForUpdates();
    return { status: 'checking', feed };
  } catch (e: any) {
    return { status: 'error', message: describeUpdateError(e, feed), feed };
  }
});
ipcMain.handle('updater:download', async () => {
  try { await autoUpdater.downloadUpdate(); return { ok: true }; }
  catch (e: any) { return { ok: false, message: e?.message ?? String(e) }; }
});
ipcMain.handle('updater:install', async () => {
  autoUpdater.quitAndInstall();
  return { ok: true };
});

// Write a file chosen via a save dialog (for exporting).
ipcMain.handle('fs:writeAbs', async (_e, absPath: string, content: string) => {
  const target = str(absPath, 4096);
  const body = str(content, 16 * 1024 * 1024);
  // Exports only: never write executables or scripts to arbitrary locations.
  if (!target || body === null || !EXPORT_EXT.test(target)) return false;
  try {
    fs.writeFileSync(target, body, 'utf8');
    return true;
  } catch {
    return false;
  }
});

// Read an image as a data URL for chat attachments (bounded size, image types only).
ipcMain.handle('fs:readImage', async (_e, absPath: string) => {
  const p = str(absPath, 4096);
  if (!p) return null;
  const mime: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
  const type = mime[path.extname(p).toLowerCase()];
  if (!type) return null;
  try {
    const stat = fs.statSync(p);
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) return null;
    return `data:${type};base64,${fs.readFileSync(p).toString('base64')}`;
  } catch {
    return null;
  }
});

// Read a file from disk by absolute path (for importing).
ipcMain.handle('fs:readAbs', async (_e, absPath: string) => {
  try {
    return fs.readFileSync(absPath, 'utf8');
  } catch {
    return null;
  }
});

// ---------- Project workspaces (only folders the user explicitly picked) ----------
let allowedProjects = new Set<string>();
function projectsFile() {
  return path.join(getDataRoot(), 'settings', 'projects.json');
}
function loadAllowedProjects() {
  try {
    const list = JSON.parse(fs.readFileSync(projectsFile(), 'utf8'));
    if (Array.isArray(list)) allowedProjects = new Set(list.filter((p) => typeof p === 'string'));
  } catch { /* no projects yet */ }
}
function allowProject(dir: string) {
  const resolved = path.resolve(dir);
  allowedProjects.add(resolved);
  fs.writeFileSync(projectsFile(), JSON.stringify([...allowedProjects], null, 2), 'utf8');
  return resolved;
}
type FreebuffProject = { id: string; name: string; path: string; updatedAt: string };

function freebuffSettingFile() {
  return path.join(getDataRoot(), 'settings', 'freebuff-root.json');
}

function defaultFreebuffRoot(): string {
  return path.join(app.getPath('home'), '.config', 'freebuff-desktop', 'local-projects');
}

function getFreebuffRoot(): { root: string | null; isDefault: boolean } {
  let custom: string | null = null;
  try {
    const saved = JSON.parse(fs.readFileSync(freebuffSettingFile(), 'utf8'));
    if (typeof saved?.root === 'string' && saved.root) custom = path.resolve(saved.root);
  } catch { /* use default */ }
  const candidate = custom ?? defaultFreebuffRoot();
  try {
    if (fs.statSync(candidate).isDirectory()) return { root: candidate, isDefault: !custom };
  } catch { /* missing */ }
  return { root: custom, isDefault: false };
}

function validFreebuffRoot(dir: string): string | null {
  const resolved = path.resolve(dir);
  if (resolved === app.getPath('home') || resolved === path.parse(resolved).root) return null;
  try {
    return fs.statSync(resolved).isDirectory() ? resolved : null;
  } catch { return null; }
}

function readSmallText(file: string, max = 64 * 1024): string | null {
  try {
    if (fs.statSync(file).size > max) return null;
    return fs.readFileSync(file, 'utf8');
  } catch { return null; }
}

function freebuffProjectName(dir: string, id: string): string {
  const pkg = readSmallText(path.join(dir, 'package.json'));
  if (pkg) {
    try {
      const name = JSON.parse(pkg)?.name;
      if (typeof name === 'string' && name.trim()) return name.trim().slice(0, 60);
    } catch { /* fall through */ }
  }
  for (const file of ['README.md', 'readme.md', 'README.txt']) {
    const text = readSmallText(path.join(dir, file), 16 * 1024);
    const heading = text?.match(/^#\s+(.+)$/m)?.[1]?.trim();
    if (heading) return heading.slice(0, 60);
  }
  return id.length > 12 ? `Project ${id.slice(0, 8)}` : id;
}

function listFreebuffProjects(): FreebuffProject[] {
  const { root } = getFreebuffRoot();
  if (!root) return [];
  try {
    return fs.readdirSync(root, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .slice(0, 300)
      .map((e) => {
        const full = path.join(root, e.name);
        let updatedAt = '';
        try { updatedAt = fs.statSync(full).mtime.toISOString(); } catch { /* ignore */ }
        return { id: e.name, name: freebuffProjectName(full, e.name), path: full, updatedAt };
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  } catch { return []; }
}

function freebuffInfo() {
  const { root, isDefault } = getFreebuffRoot();
  return { root, isDefault, projects: root ? listFreebuffProjects() : [] };
}

// An immediate child directory of the trusted Freebuff root counts as a project.
function freebuffProjectRoot(dir: string): string | null {
  const { root } = getFreebuffRoot();
  if (!root) return null;
  const resolved = path.resolve(dir);
  if (path.dirname(resolved) !== root) return null;
  try {
    return fs.statSync(resolved).isDirectory() ? resolved : null;
  } catch { return null; }
}

function freebuffContainingProject(dir: string): string | null {
  const { root } = getFreebuffRoot();
  if (!root) return null;
  const resolved = path.resolve(dir);
  const rel = path.relative(root, resolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const first = rel.split(path.sep)[0];
  const candidate = path.join(root, first);
  try {
    return fs.statSync(candidate).isDirectory() ? candidate : null;
  } catch { return null; }
}

function canAccessProjectPath(resolved: string): boolean {
  const explicit = [...allowedProjects].some((p) => resolved === p || resolved.startsWith(p + path.sep));
  return explicit || !!freebuffContainingProject(resolved);
}

// Exact project folder, for git and run-command working directories.
function projectRoot(dir: string): string | null {
  const raw = str(dir, 4096);
  if (!raw) return null;
  const resolved = path.resolve(raw);
  if (!allowedProjects.has(resolved) && !freebuffProjectRoot(resolved)) return null;
  try {
    return fs.statSync(resolved).isDirectory() ? resolved : null;
  } catch { return null; }
}

// Any folder inside an allowed project, for browsing and file access.
function projectContainer(dir: string): string | null {
  const raw = str(dir, 4096);
  if (!raw) return null;
  const resolved = path.resolve(raw);
  if (!canAccessProjectPath(resolved)) return null;
  try {
    return fs.statSync(resolved).isDirectory() ? resolved : null;
  } catch { return null; }
}

ipcMain.handle('project:open', async () => {
  const r = await dialog.showOpenDialog(mainWindow!, { properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths.length) return null;
  return allowProject(r.filePaths[0]);
});

ipcMain.handle('project:freebuff', async () => freebuffInfo());

ipcMain.handle('project:freebuffLink', async () => {
  const r = await dialog.showOpenDialog(mainWindow!, {
    title: 'Choose the folder that contains your Freebuff projects',
    properties: ['openDirectory'],
  });
  if (r.canceled || !r.filePaths.length) return freebuffInfo();
  const root = validFreebuffRoot(r.filePaths[0]);
  if (!root) return { ...freebuffInfo(), error: 'Choose the projects folder itself, not your home folder or a drive root.' };
  fs.writeFileSync(freebuffSettingFile(), JSON.stringify({ root }, null, 2), 'utf8');
  startFreebuffWatcher();
  return freebuffInfo();
});

ipcMain.handle('project:list', async (_e, dir: string) => {
  const root = projectContainer(dir);
  if (!root) return [];
  try {
    const skip = new Set(['node_modules', '.git', '.next', 'dist', 'build', 'out', 'target', '__pycache__', '.venv', 'venv']);
    return fs.readdirSync(root, { withFileTypes: true })
      .filter((e) => !skip.has(e.name))
      .map((e) => ({ name: e.name, isDir: e.isDirectory(), path: path.join(root, e.name) }));
  } catch { return []; }
});

ipcMain.handle('project:read', async (_e, file: string) => {
  const target = str(file, 4096);
  if (!target) return null;
  const resolved = path.resolve(target);
  if (!canAccessProjectPath(resolved)) return null;
  try {
    const stat = fs.statSync(resolved);
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) return null;
    return fs.readFileSync(resolved, 'utf8');
  } catch { return null; }
});

ipcMain.handle('project:write', async (_e, file: string, content: string) => {
  const target = str(file, 4096);
  const body = str(content, 4 * 1024 * 1024);
  if (!target || body === null) return false;
  const resolved = path.resolve(target);
  if (!canAccessProjectPath(resolved)) return false;
  try {
    fs.writeFileSync(resolved, body, 'utf8');
    return true;
  } catch { return false; }
});

ipcMain.handle('project:git', async (_e, dir: string, args: string[]) => {
  const root = projectRoot(dir);
  if (!root || !Array.isArray(args) || args.length > 8) return 'Invalid git request';
  const safeArgs = args.filter((a) => typeof a === 'string' && a.length <= 300);
  return await new Promise<string>((resolve) => {
    execFile('git', safeArgs, { cwd: root, windowsHide: true, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve((stdout || '') + (stderr ? (stdout ? '\n' : '') + stderr : '') || (err ? String(err.message) : ''));
    });
  });
});

ipcMain.handle('project:run', async (_e, command: string, cwd: string) => {
  const root = projectRoot(cwd);
  if (!root) return { ok: false, stdout: '', stderr: 'Project is not allowed' };
  const parts = parseCommand(str(command, 4096) ?? '');
  if (!parts) return { ok: false, stdout: '', stderr: 'Command rejected: shell operators are not allowed.' };
  return await new Promise<{ ok: boolean; stdout: string; stderr: string }>((resolve) => {
    let stdout = '';
    let stderr = '';
    const child = execFile(parts[0], parts.slice(1), { cwd: root, windowsHide: true, timeout: 10 * 60 * 1000, maxBuffer: 4 * 1024 * 1024 }, (err, out, errOut) => {
      stdout = out || stdout;
      stderr = errOut || stderr;
      resolve({ ok: !err, stdout, stderr });
    });
    child.stdout?.on('data', (d) => { if (stdout.length < 4 * 1024 * 1024) stdout += d.toString(); });
    child.stderr?.on('data', (d) => { if (stderr.length < 4 * 1024 * 1024) stderr += d.toString(); });
  });
});

// ---------- Freebuff project discovery notifications ----------
let freebuffWatcher: fs.FSWatcher | null = null;
let freebuffTimer: ReturnType<typeof setTimeout> | null = null;

function startFreebuffWatcher() {
  freebuffWatcher?.close();
  freebuffWatcher = null;
  if (freebuffTimer) {
    clearTimeout(freebuffTimer);
    freebuffTimer = null;
  }
  const { root } = getFreebuffRoot();
  if (!root) return;
  try {
    freebuffWatcher = fs.watch(root, { recursive: false }, () => {
      if (freebuffTimer) clearTimeout(freebuffTimer);
      freebuffTimer = setTimeout(() => {
        freebuffTimer = null;
        mainWindow?.webContents.send('freebuff:changed');
      }, 500);
    });
    freebuffWatcher.on('error', () => { /* the rescan button still works */ });
  } catch {
    // Watching is best-effort; discovery remains available on demand.
  }
}

// ---------- Knowledge index change notifications ----------
const KNOWLEDGE_ROOTS = ['notes/', 'scripts/', 'chat/', 'calendar/', 'tasks/'];
let knowledgeWatcher: fs.FSWatcher | null = null;
let pendingKnowledge = new Set<string>();
let knowledgeTimer: ReturnType<typeof setTimeout> | null = null;

function notifyKnowledge(relPath: string) {
  if (typeof relPath !== 'string') return;
  const rel = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!KNOWLEDGE_ROOTS.some((root) => rel.startsWith(root))) return;
  if (rel.split('/').some((part) => part.startsWith('.'))) return;
  pendingKnowledge.add(rel);
  if (knowledgeTimer) clearTimeout(knowledgeTimer);
  knowledgeTimer = setTimeout(() => {
    knowledgeTimer = null;
    const paths = [...pendingKnowledge];
    pendingKnowledge = new Set();
    if (paths.length) mainWindow?.webContents.send('knowledge:changed', paths);
  }, 500);
}

function startKnowledgeWatcher() {
  try {
    knowledgeWatcher = fs.watch(getDataRoot(), { recursive: true }, (_event, filename) => {
      if (filename) notifyKnowledge(String(filename));
    });
    knowledgeWatcher.on('error', () => { /* explicit writes still notify */ });
  } catch {
    // Recursive watching is unavailable; in-app writes are still reported.
  }
}

// ---------- Knowledge base collection (local files only) ----------
const KNOWLEDGE_EXT = new Set(['.md', '.txt', '.json', '.js', '.ts', '.tsx', '.jsx', '.py', '.sh', '.css', '.html', '.yml', '.yaml', '.csv']);

ipcMain.handle('knowledge:collect', async () => {
  const root = getDataRoot();
  const out: { path: string; content: string }[] = [];
  let count = 0;
  function walk(dir: string, rel: string) {
    if (count >= 600 || out.length >= 400) return;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (count >= 600 || out.length >= 400) return;
      if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'Skycomtec-backups') continue;
      const full = path.join(dir, e.name);
      const r = (rel ? rel + '/' + e.name : e.name).replace(/\\/g, '/');
      if (e.isDirectory()) { walk(full, r); continue; }
      if (!KNOWLEDGE_EXT.has(path.extname(e.name).toLowerCase())) continue;
      try {
        const stat = fs.statSync(full);
        if (stat.size > 1024 * 1024) continue;
        out.push({ path: r, content: fs.readFileSync(full, 'utf8') });
        count++;
      } catch { /* skip unreadable */ }
    }
  }
  for (const sub of ['notes', 'scripts', 'chat', 'calendar', 'tasks']) walk(path.join(root, sub), sub);
  return out;
});

// ---------- Backups: list, verify, restore ----------
function backupsDir() {
  return path.join(app.getPath('home'), 'Skycomtec-backups');
}

/** Runs one verified snapshot in a utility process, so the copy and both hash
 *  passes cannot freeze the window. The child reports its log events and
 *  result; the audit log and failure handling stay here. */
function startBackup(reason: string): void {
  let child: Electron.UtilityProcess;
  try {
    child = utilityProcess.fork(path.join(__dirname, 'backupWorker.js'), [], { serviceName: 'Skycomtec backup' });
  } catch (e: any) {
    auditLog('backup-failed', `${reason}: could not start the backup process (${e?.message ?? e})`);
    return;
  }
  let answered = false;
  child.on('message', (message: any) => {
    answered = true;
    const payload = message?.data ?? message;
    for (const [event, detail] of payload?.events ?? []) auditLog(event, String(detail));
    child.kill();
  });
  child.on('exit', (code) => {
    if (!answered) auditLog('backup-failed', `${reason}: the backup process stopped (exit ${code})`);
  });
  child.postMessage({ dataRoot: getDataRoot(), backupRoot: backupsDir(), reason });
}

// Clear every chat, plus the copies that would otherwise keep the text alive:
// the scheduled backup folders and the rolling snapshots older builds wrote.
// Callers refresh the knowledge index afterwards.
ipcMain.handle('chats:clearAll', () => clearAllChats({ dataRoot: getDataRoot(), backupRoot: backupsDir() }));
ipcMain.handle('backup:list', async () => {
  const base = backupsDir();
  try {
    return fs.readdirSync(base, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => {
        const dir = path.join(base, e.name);
        let manifest: any = null;
        try { manifest = JSON.parse(fs.readFileSync(path.join(dir, 'backup-manifest.json'), 'utf8')); } catch { /* older backup */ }
        return { name: e.name, path: dir, files: manifest?.files ? Object.keys(manifest.files).length : null, createdAt: manifest?.createdAt ?? null };
      })
      .sort((a, b) => b.name.localeCompare(a.name));
  } catch { return []; }
});

ipcMain.handle('backup:verify', async (_e, dir: string) => {
  const target = str(dir, 4096);
  if (!target) return { ok: false, message: 'Invalid backup' };
  const base = path.resolve(backupsDir());
  const resolved = path.resolve(target);
  if (!resolved.startsWith(base + path.sep)) return { ok: false, message: 'Not a backup folder' };
  const result = verifyBackup(resolved);
  return { ...result, missing: result.missing.slice(0, 20), changed: result.changed.slice(0, 20) };
});

ipcMain.handle('backup:restore', async (_e, dir: string) => {
  const target = str(dir, 4096);
  if (!target) return false;
  return restoreBackup({ backupDir: target, dataRoot: getDataRoot(), backupRoot: backupsDir() });
});

// ---------- AI provider discovery / test ----------
ipcMain.handle('ai:models', async (_e, baseUrl: string, apiKey: string) => {
  const base = str(baseUrl, 2048);
  const key = typeof apiKey === 'string' ? apiKey.slice(0, 4096) : '';
  if (!base) return { ok: false, models: [], message: 'No base URL' };
  try {
    const res = await fetch(base.replace(/\/$/, '') + '/models', {
      headers: key ? { Authorization: `Bearer ${key}` } : {},
    });
    const text = await res.text();
    if (!res.ok) return { ok: false, models: [], message: `HTTP ${res.status}: ${text.slice(0, 200)}` };
    const json = JSON.parse(text);
    const models = Array.isArray(json.data) ? json.data.map((m: any) => m.id).filter(Boolean) : [];
    return { ok: true, models };
  } catch (e: any) {
    return { ok: false, models: [], message: e?.message ?? String(e) };
  }
});

ipcMain.handle('ai:test', async (_e, baseUrl: string, apiKey: string, model: string) => {
  const base = str(baseUrl, 2048);
  const m = str(model, 200);
  const key = typeof apiKey === 'string' ? apiKey.slice(0, 4096) : '';
  if (!base || !m) return { ok: false, message: 'Missing base URL or model' };
  try {
    const res = await fetch(base.replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
      body: JSON.stringify({ model: m, messages: [{ role: 'user', content: 'reply with ok' }], max_tokens: 5 }),
    });
    const text = await res.text();
    if (!res.ok) return { ok: false, message: `HTTP ${res.status}: ${text.slice(0, 300)}` };
    return { ok: true, message: 'Connection works.' };
  } catch (e: any) {
    return { ok: false, message: e?.message ?? String(e) };
  }
});

/** Half a second of silence as a WAV file, to test a speech server with. */
function silentWav(seconds = 0.5, rate = 16000): Buffer {
  const samples = Math.round(seconds * rate);
  const dataSize = samples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

/**
 * Posts one audio clip to the OpenAI-compatible Whisper endpoint. Every
 * dictation check and every chat recording goes through here, so the main
 * process sends the request and no browser security rule can block it.
 */
async function whisperRequest(opts: {
  baseUrl: string;
  apiKey: string;
  model: string;
  audio: Uint8Array;
  filename: string;
  mime: string;
}): Promise<{ ok: boolean; text: string; message: string }> {
  const base = str(opts.baseUrl, 2048)?.trim();
  if (!base) return { ok: false, text: '', message: 'Set the transcription base URL first.' };
  let url: URL;
  try { url = new URL(base.replace(/\/$/, '') + '/audio/transcriptions'); } catch {
    return { ok: false, text: '', message: 'That is not a valid URL.' };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, text: '', message: 'Only http and https URLs are allowed.' };
  }
  if (!opts.audio || !opts.audio.length) return { ok: false, text: '', message: 'No audio was captured.' };
  const key = typeof opts.apiKey === 'string' ? opts.apiKey.slice(0, 4096) : '';
  try {
    const form = new FormData();
    form.append('file', new Blob([opts.audio], { type: opts.mime || 'audio/webm' }), opts.filename || 'audio.webm');
    form.append('model', str(opts.model, 200)?.trim() || 'whisper-1');
    const res = await fetch(url, {
      method: 'POST',
      headers: key ? { Authorization: `Bearer ${key}` } : {},
      body: form,
      signal: AbortSignal.timeout(60000),
    });
    const body = await res.text();
    if (!res.ok) return { ok: false, text: '', message: `HTTP ${res.status}: ${body.slice(0, 300)}` };
    let text = '';
    try { text = String(JSON.parse(body).text ?? '').trim(); } catch { text = body.trim(); }
    return { ok: true, text, message: 'The server answered.' };
  } catch (e: any) {
    if (e?.name === 'TimeoutError') return { ok: false, text: '', message: 'No answer within 60 seconds. Is the server running?' };
    return { ok: false, text: '', message: e?.message ?? String(e) };
  }
}

// A tiny silent clip on the same path, to check the server alone.
ipcMain.handle('whisper:test', async (_e, baseUrl: string, apiKey: string, model: string) => {
  const r = await whisperRequest({ baseUrl, apiKey, model, audio: silentWav(), filename: 'test.wav', mime: 'audio/wav' });
  return { ok: r.ok, message: r.ok ? 'The server answered. Dictation should work.' : r.message };
});

// A recording from the mic, turned into text by the same path as chat.
ipcMain.handle('whisper:transcribe', async (
  _e,
  baseUrl: string,
  apiKey: string,
  model: string,
  audio: Uint8Array,
  filename: string,
  mime: string,
) => {
  const bytes = audio instanceof Uint8Array ? audio : new Uint8Array();
  return whisperRequest({ baseUrl, apiKey, model, audio: bytes, filename, mime });
});

// ---------- Web fetch for the agent (explicit, size-bounded) ----------
ipcMain.handle('web:fetch', async (_e, url: string) => {
  const raw = str(url, 2048);
  if (!raw) return { ok: false, text: 'Invalid URL' };
  let parsed: URL;
  try { parsed = new URL(raw); } catch { return { ok: false, text: 'Invalid URL' }; }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return { ok: false, text: 'Only http(s) URLs are allowed' };
  try {
    const res = await fetch(parsed.toString(), { redirect: 'follow' });
    const body = await res.text();
    const text = body.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    return { ok: res.ok, text: text.slice(0, 20000), status: res.status };
  } catch (e: any) {
    return { ok: false, text: e?.message ?? String(e) };
  }
});

// ---------- Web search for the agent (keyless news + optional SearXNG) ----------
ipcMain.handle('web:search', async (_e, query: string, fresh?: boolean) => {
  const q = str(query, 400);
  if (!q) return { ok: false, results: [], message: 'Invalid search query' };
  return searchWeb(q, 8, readSecret('web:searxUrl') ?? '', Boolean(fresh));
});

ipcMain.handle('clipboard:read', () => clipboard.readText().slice(0, 20000));

// ---------- Update feed ----------
// No update server ships with this app. A feed is either saved by the user in
// settings/update.json or baked into app-update.yml by a deliberate build;
// anything else counts as "not configured" instead of a server that fails.
const PLACEHOLDER_FEED_HOST = 'updates.skycomtec.example';
const NO_FEED_MESSAGE =
  'No update feed is set, so update checks are off. In Settings → Updates, enter the HTTPS address of the folder that holds latest.yml and the installer.';

function updateFeedFile() {
  return path.join(getDataRoot(), 'settings', 'update.json');
}

function cleanFeed(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:') return null;
    if (u.hostname.toLowerCase() === PLACEHOLDER_FEED_HOST) return null;
    return u.toString();
  } catch { return null; }
}

function readFeedUrl(): string | null {
  try {
    const j = JSON.parse(fs.readFileSync(updateFeedFile(), 'utf8'));
    return cleanFeed(j.url);
  } catch { return null; }
}

// electron-updater throws transport errors raw; people need to know what to fix.
function describeUpdateError(e: any, url: string): string {
  const msg = String(e?.message ?? e ?? '').replace(/^Error:\s*/, '');
  let host = url;
  try { host = new URL(url).host; } catch { /* keep raw */ }
  if (/ENOTFOUND|EAI_AGAIN|ERR_NAME_NOT_RESOLVED|getaddrinfo/i.test(msg)) {
    return `Can't reach ${host}: that address does not resolve. Check the feed URL in Settings → Updates.`;
  }
  if (/ECONNREFUSED|ERR_CONNECTION_REFUSED/i.test(msg)) return `Can't reach ${host}: the server refused the connection.`;
  if (/ETIMEDOUT|ERR_CONNECTION_TIMED_OUT|timed? ?out/i.test(msg)) return `${host} did not answer in time. Try again, or check the feed URL.`;
  if (/\b404\b|not found/i.test(msg)) {
    return `${host} is reachable but has no latest.yml. Upload latest.yml and the installer to the feed folder.`;
  }
  if (/\b403\b|unauthori[sz]ed/i.test(msg)) return `${host} refused access (403). The feed folder must be publicly readable.`;
  if (/CERT|certificate|self.signed|SSL|TLS/i.test(msg)) return `The certificate for ${host} could not be verified.`;
  return `Update check failed: ${msg.slice(0, 300)}`;
}

ipcMain.handle('updater:setFeed', async (_e, url: string) => {
  const raw = str(url, 2048)?.trim() ?? '';
  if (!raw) {
    return { ok: false, message: 'Enter the HTTPS address of the folder that holds latest.yml, or leave the feed empty to keep update checks off.' };
  }
  const feed = cleanFeed(raw);
  if (!feed) {
    return { ok: false, message: 'Use an https:// address (the placeholder domain updates.skycomtec.example is not a real server).' };
  }
  try {
    fs.mkdirSync(path.dirname(updateFeedFile()), { recursive: true });
    fs.writeFileSync(updateFeedFile(), JSON.stringify({ url: feed }, null, 2), 'utf8');
    autoUpdater.setFeedURL({ provider: 'generic', url: feed });
    return { ok: true, message: 'Feed saved. Click Check for updates to test it.' };
  } catch (e: any) {
    return { ok: false, message: `Could not save the feed: ${e?.message ?? String(e)}` };
  }
});