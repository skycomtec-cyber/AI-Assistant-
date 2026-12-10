import { contextBridge, ipcRenderer } from 'electron';
import type { SkyApi } from './apiTypes';

// The type makes the compiler check every method against the contract.
const api: SkyApi = {
  dataRoot: () => ipcRenderer.invoke('fs:dataRoot'),
  appInfo: () => ipcRenderer.invoke('app:info'),
  confirmTool: (req: { kind: string; title: string; detail: string }) => ipcRenderer.invoke('perm:request', req),
  search: (rootRel: string, query: string) => ipcRenderer.invoke('fs:search', rootRel, query),
  openDirectory: () => ipcRenderer.invoke('dialog:openDirectory'),
  backupCopy: (destPath: string) => ipcRenderer.invoke('backup:copy', destPath),
  secretsAvailable: () => ipcRenderer.invoke('secrets:available'),
  secretSet: (name: string, value: string) => ipcRenderer.invoke('secrets:set', name, value),
  secretGet: (name: string) => ipcRenderer.invoke('secrets:get', name),
  secretDelete: (name: string) => ipcRenderer.invoke('secrets:delete', name),
  list: (relPath: string) => ipcRenderer.invoke('fs:list', relPath),
  read: (relPath: string) => ipcRenderer.invoke('fs:read', relPath),
  write: (relPath: string, content: string) => ipcRenderer.invoke('fs:write', relPath, content),
  delete: (relPath: string) => ipcRenderer.invoke('fs:delete', relPath),
  rename: (from: string, to: string) => ipcRenderer.invoke('fs:rename', from, to),
  exists: (relPath: string) => ipcRenderer.invoke('fs:exists', relPath),
  readAbs: (absPath: string) => ipcRenderer.invoke('fs:readAbs', absPath),
  readImage: (absPath: string) => ipcRenderer.invoke('fs:readImage', absPath),
  writeAbs: (absPath: string, content: string) => ipcRenderer.invoke('fs:writeAbs', absPath, content),
  openFile: () => ipcRenderer.invoke('dialog:openFile'),
  saveFile: (defaultName: string) => ipcRenderer.invoke('dialog:saveFile', defaultName),
  openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url),
  openPath: (relPath: string) => ipcRenderer.invoke('shell:openPath', relPath),
  runScript: (opts: { command: string; cwd?: string; timeoutMs?: number }) => ipcRenderer.invoke('run:script', opts),
  checkUpdates: () => ipcRenderer.invoke('updater:check'),
  downloadUpdate: () => ipcRenderer.invoke('updater:download'),
  installUpdate: () => ipcRenderer.invoke('updater:install'),
  onUpdateStatus: (cb: (s: any) => void) => { ipcRenderer.on('updater:status', (_e, s) => cb(s)); },
  onQuickCapture: (cb: () => void) => { ipcRenderer.on('quick-capture', () => cb()); },
  notify: (title: string, body: string) => ipcRenderer.invoke('notify:show', title, body),
  quickCaptureShortcut: () => ipcRenderer.invoke('shortcut:get'),
  openProject: () => ipcRenderer.invoke('project:open'),
  projectList: (dir: string) => ipcRenderer.invoke('project:list', dir),
  projectRead: (file: string) => ipcRenderer.invoke('project:read', file),
  projectWrite: (file: string, content: string) => ipcRenderer.invoke('project:write', file, content),
  projectGit: (dir: string, args: string[]) => ipcRenderer.invoke('project:git', dir, args),
  projectRun: (command: string, cwd: string) => ipcRenderer.invoke('project:run', command, cwd),
  freebuffProjects: () => ipcRenderer.invoke('project:freebuff'),
  linkFreebuffRoot: () => ipcRenderer.invoke('project:freebuffLink'),
  knowledgeCollect: () => ipcRenderer.invoke('knowledge:collect'),
  backupList: () => ipcRenderer.invoke('backup:list'),
  clearChats: () => ipcRenderer.invoke('chats:clearAll'),
  backupVerify: (dir: string) => ipcRenderer.invoke('backup:verify', dir),
  backupRestore: (dir: string) => ipcRenderer.invoke('backup:restore', dir),
  aiModels: (baseUrl: string, apiKey: string) => ipcRenderer.invoke('ai:models', baseUrl, apiKey),
  aiTest: (baseUrl: string, apiKey: string, model: string) => ipcRenderer.invoke('ai:test', baseUrl, apiKey, model),
  whisperTest: (baseUrl: string, apiKey: string, model: string, language?: string) => ipcRenderer.invoke('whisper:test', baseUrl, apiKey, model, language),
  whisperTranscribe: (baseUrl: string, apiKey: string, model: string, language: string, audio: Uint8Array, filename: string, mime: string) =>
    ipcRenderer.invoke('whisper:transcribe', baseUrl, apiKey, model, language, audio, filename, mime),
  whisperServerStatus: (baseUrl: string) => ipcRenderer.invoke('whisper:serverStatus', baseUrl),
  whisperStartServer: (baseUrl: string) => ipcRenderer.invoke('whisper:startServer', baseUrl),
  whisperFixStartScript: () => ipcRenderer.invoke('whisper:fixStartScript'),
  whisperSetLoginStart: (on: boolean) => ipcRenderer.invoke('whisper:setLoginStart', on),
  whisperSetup: () => ipcRenderer.invoke('whisper:setup'),
  dictationShortcut: () => ipcRenderer.invoke('shortcut:dictation'),
  onDictationToggle: (cb: () => void) => { ipcRenderer.on('dictation:toggle', () => cb()); },
  fetchUrl: (url: string) => ipcRenderer.invoke('web:fetch', url),
  searchWeb: (query: string, fresh?: boolean) => ipcRenderer.invoke('web:search', query, fresh),
  clipboardRead: () => ipcRenderer.invoke('clipboard:read'),
  setFeed: (url: string) => ipcRenderer.invoke('updater:setFeed', url),
  onFreebuffChanged: (cb: () => void) => {
    const handler = () => cb();
    ipcRenderer.on('freebuff:changed', handler);
    return () => ipcRenderer.removeListener('freebuff:changed', handler);
  },
  onKnowledgeChanged: (cb: (paths: string[]) => void) => {
    const handler = (_e: unknown, paths: string[]) => cb(paths);
    ipcRenderer.on('knowledge:changed', handler);
    return () => ipcRenderer.removeListener('knowledge:changed', handler);
  },
};

contextBridge.exposeInMainWorld('sky', api);