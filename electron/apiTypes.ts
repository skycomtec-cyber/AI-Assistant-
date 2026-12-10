// The one contract for the window bridge. The preload implements this type and
// the renderer reads it, so a change to a method breaks the build in one place.

export type AppInfo = {
  version: string;
  packaged: boolean;
  installPath: string;
  appPath: string;
  builtAt: string | null;
  updateFeed: string | null;
  electron: string;
  chrome: string;
};

export type WhisperServerStatus = {
  running: boolean;
  dir: string;
  hasScript: boolean;
  hasServer: boolean;
  atLogin: boolean;
  setupRunning: boolean;
  usesConvert: boolean;
  scriptPath: string;
};

export type SkyApi = {
  dataRoot: () => Promise<string>;
  appInfo: () => Promise<AppInfo>;
  confirmTool: (req: { kind: string; title: string; detail: string }) => Promise<'once' | 'always' | 'deny'>;
  list: (relPath: string) => Promise<{ name: string; isDir: boolean; path: string }[]>;
  read: (relPath: string) => Promise<string | null>;
  write: (relPath: string, content: string) => Promise<boolean>;
  delete: (relPath: string) => Promise<boolean>;
  rename: (from: string, to: string) => Promise<boolean>;
  exists: (relPath: string) => Promise<boolean>;
  readAbs: (absPath: string) => Promise<string | null>;
  readImage: (absPath: string) => Promise<string | null>;
  writeAbs: (absPath: string, content: string) => Promise<boolean>;
  search: (rootRel: string, query: string) => Promise<{ path: string; snippet: string }[]>;
  openDirectory: () => Promise<string | null>;
  backupCopy: (destPath: string) => Promise<boolean>;
  secretsAvailable: () => Promise<boolean>;
  secretSet: (name: string, value: string) => Promise<boolean>;
  secretGet: (name: string) => Promise<string | null>;
  secretDelete: (name: string) => Promise<boolean>;
  openFile: () => Promise<string | null>;
  saveFile: (defaultName: string) => Promise<string | null>;
  openExternal: (url: string) => Promise<boolean>;
  openPath: (relPath: string) => Promise<boolean>;
  runScript: (opts: { command: string; cwd?: string; timeoutMs?: number }) => Promise<{ ok: boolean; stdout: string; stderr: string }>;
  checkUpdates: () => Promise<{ status: string; version?: string; message?: string; feed?: string }>;
  downloadUpdate: () => Promise<{ ok: boolean; message?: string }>;
  installUpdate: () => Promise<{ ok: boolean }>;
  onUpdateStatus: (cb: (s: any) => void) => void;
  onQuickCapture: (cb: () => void) => void;
  notify: (title: string, body: string) => Promise<boolean>;
  quickCaptureShortcut: () => Promise<string | null>;
  openProject: () => Promise<string | null>;
  projectList: (dir: string) => Promise<{ name: string; isDir: boolean; path: string }[]>;
  projectRead: (file: string) => Promise<string | null>;
  projectWrite: (file: string, content: string) => Promise<boolean>;
  projectGit: (dir: string, args: string[]) => Promise<string>;
  projectRun: (command: string, cwd: string) => Promise<{ ok: boolean; stdout: string; stderr: string }>;
  freebuffProjects: () => Promise<{ root: string | null; isDefault: boolean; projects: { id: string; name: string; path: string; updatedAt: string }[]; error?: string }>;
  linkFreebuffRoot: () => Promise<{ root: string | null; isDefault: boolean; projects: { id: string; name: string; path: string; updatedAt: string }[]; error?: string }>;
  knowledgeCollect: () => Promise<{ path: string; content: string }[]>;
  backupList: () => Promise<{ name: string; path: string; files: number | null; createdAt: string | null }[]>;
  clearChats: () => Promise<{ ok: boolean; removed?: number; message?: string }>;
  backupVerify: (dir: string) => Promise<{ ok: boolean; message?: string; checked?: number; cleared?: number; missing?: string[]; changed?: string[] }>;
  backupRestore: (dir: string) => Promise<boolean>;
  aiModels: (baseUrl: string, apiKey: string) => Promise<{ ok: boolean; models: string[]; message?: string }>;
  aiTest: (baseUrl: string, apiKey: string, model: string) => Promise<{ ok: boolean; message: string }>;
  whisperTest: (baseUrl: string, apiKey: string, model: string, language?: string) => Promise<{ ok: boolean; message: string }>;
  whisperTranscribe: (baseUrl: string, apiKey: string, model: string, language: string, audio: Uint8Array, filename: string, mime: string) => Promise<{ ok: boolean; text: string; message: string }>;
  whisperServerStatus: (baseUrl: string) => Promise<WhisperServerStatus>;
  whisperStartServer: (baseUrl: string) => Promise<{ ok: boolean; running: boolean; message: string }>;
  whisperFixStartScript: () => Promise<{ ok: boolean; changed: boolean; message: string }>;
  whisperSetLoginStart: (on: boolean) => Promise<{ ok: boolean; message: string }>;
  whisperSetup: () => Promise<{ ok: boolean; message: string }>;
  dictationShortcut: () => Promise<string | null>;
  onDictationToggle: (cb: () => void) => void;
  fetchUrl: (url: string) => Promise<{ ok: boolean; text: string; status?: number }>;
  searchWeb: (query: string, fresh?: boolean) => Promise<{
    ok: boolean;
    results: { title: string; url: string; snippet: string; date?: string }[];
    message?: string;
    newsOnly?: boolean;
    ageMs?: number;
    skipped?: string[];
  }>;
  clipboardRead: () => Promise<string>;
  setFeed: (url: string) => Promise<{ ok: boolean; message: string }>;
  onKnowledgeChanged: (cb: (paths: string[]) => void) => () => void;
  onFreebuffChanged: (cb: () => void) => () => void;
};
