// The local dictation server: is it up, start it, and start it at every login.
// The server itself is a separate program in %USERPROFILE%\Skycomtec\whisper-server,
// so this file only starts it and reports its state.
import { app, ipcMain } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { execFile, spawn } from 'node:child_process';
import { hasConvertFlag, stripConvertFlag } from './whisperScript';

// A logon entry in the current user's registry. Windows needs administrator
// rights for a logon task, so this is used instead: it needs no rights, starts
// the hidden start script through wscript, and shows no window.
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const RUN_VALUE = 'Skycomtec Whisper Server';
const START_VBS = 'start-whisper-at-login.vbs';
const isWindows = process.platform === 'win32';

function dataRoot(): string {
  return path.join(app.getPath('home'), 'Skycomtec');
}

/** The server folder: the saved one, or the default beside the app data. */
export function serverDir(): string {
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(dataRoot(), 'settings', 'whisper-server.json'), 'utf8'));
    if (typeof saved?.dir === 'string' && saved.dir.trim()) return path.resolve(saved.dir);
  } catch { /* default below */ }
  return path.join(dataRoot(), 'whisper-server');
}

/** True when the server answers its health route. */
export async function isServerUp(baseUrl: string, timeoutMs = 1500): Promise<boolean> {
  let origin: string;
  try { origin = new URL(String(baseUrl ?? '').trim()).origin; } catch { return false; }
  try {
    const res = await fetch(origin + '/health', { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch { return false; }
}

function run(file: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: 20000 }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: `${stdout ?? ''}${stderr ?? ''}`.trim() });
    });
  });
}

/** The start script that an older setup wrote, which may still convert. */
export function startScriptPath(): string {
  return path.join(serverDir(), 'start-whisper.cmd');
}

/** The script text, or null when there is no script. */
function readStartScript(): string | null {
  try { return fs.readFileSync(startScriptPath(), 'utf8'); } catch { return null; }
}

/**
 * Rewrites the start script without --convert. An update keeps the old file,
 * so a PC that dictated before the app sent WAV still asks for FFmpeg here.
 */
export function fixStartScript(): { ok: boolean; changed: boolean; message: string } {
  const file = startScriptPath();
  const script = readStartScript();
  if (script === null) return { ok: false, changed: false, message: `There is no ${path.basename(file)} in ${serverDir()}. Use “Set up server” first.` };
  if (!hasConvertFlag(script)) return { ok: true, changed: false, message: 'The start script is already correct.' };
  try {
    fs.writeFileSync(file, stripConvertFlag(script), 'utf8');
    return { ok: true, changed: true, message: `Removed --convert from ${file}.` };
  } catch (e: any) {
    return { ok: false, changed: false, message: `Could not change ${file}: ${e?.message ?? e}` };
  }
}

/** Stops the server that an old script started. Only this server is stopped. */
async function stopWhisperServerProcess(baseUrl: string): Promise<void> {
  await run('taskkill.exe', ['/IM', 'whisper-server.exe', '/F']);
  // Wait for the port to close, so the new server can use it.
  for (let i = 0; i < 20; i++) {
    if (!(await isServerUp(baseUrl, 500))) return;
    await new Promise((r) => setTimeout(r, 250));
  }
}

async function loginStartOn(): Promise<boolean> {
  if (!isWindows) return false;
  return (await run('reg.exe', ['query', RUN_KEY, '/v', RUN_VALUE])).ok;
}

function loginCommand(dir: string): string {
  const wscript = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'wscript.exe');
  return `"${wscript}" "${path.join(dir, START_VBS)}"`;
}

/** Starts the hidden start script and waits until the server answers. */
async function startServer(baseUrl: string): Promise<{ ok: boolean; running: boolean; message: string }> {
  if (!isWindows) return { ok: false, running: false, message: 'The server start is only for Windows.' };
  // A server that an old script started fails on WAV audio, so the script is
  // fixed first and that server is started again.
  const fixed = fixStartScript();
  let note = fixed.changed ? ' Removed the old --convert flag from the start script.' : '';
  if (await isServerUp(baseUrl)) {
    if (!fixed.changed) return { ok: true, running: true, message: 'The server is already running.' };
    await stopWhisperServerProcess(baseUrl);
    note = ' Restarted the server so the fix takes effect.';
  }
  if (!fixed.ok && fixed.message) return { ok: false, running: false, message: fixed.message };
  const vbs = path.join(serverDir(), START_VBS);
  if (!fs.existsSync(vbs)) {
    return { ok: false, running: false, message: `There is no ${START_VBS} in ${serverDir()}. Use “Set up server” first.` };
  }
  try {
    spawn('wscript.exe', [vbs], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  } catch (e: any) {
    return { ok: false, running: false, message: `Could not start the server: ${e?.message ?? e}` };
  }
  // A small model loads in a few seconds; give a slow PC 30 seconds.
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 500));
    if (await isServerUp(baseUrl)) return { ok: true, running: true, message: 'The server is running.' + note };
  }
  return { ok: false, running: false, message: `The server did not answer within 30 seconds. Read whisper-server.log in ${serverDir()}.` + note };
}

let setupRunning = false;

export function registerWhisperServerIpc(): void {
  ipcMain.handle('whisper:serverStatus', async (_e, baseUrl: string) => {
    const dir = serverDir();
    return {
      running: await isServerUp(baseUrl),
      dir,
      hasScript: fs.existsSync(path.join(dir, START_VBS)),
      hasServer: fs.existsSync(path.join(dir, 'bin', 'whisper-server.exe')),
      atLogin: await loginStartOn(),
      setupRunning,
      // An older script asks for FFmpeg, so dictation fails until it is fixed.
      usesConvert: hasConvertFlag(readStartScript() ?? ''),
      scriptPath: startScriptPath(),
    };
  });

  ipcMain.handle('whisper:startServer', async (_e, baseUrl: string) => startServer(baseUrl));

  ipcMain.handle('whisper:fixStartScript', async () => fixStartScript());

  ipcMain.handle('whisper:setLoginStart', async (_e, on: boolean) => {
    if (!isWindows) return { ok: false, message: 'Login start is only for Windows.' };
    if (!on) {
      const r = await run('reg.exe', ['delete', RUN_KEY, '/v', RUN_VALUE, '/f']);
      return { ok: r.ok, message: r.ok ? 'The server will no longer start at login.' : r.out.slice(0, 300) };
    }
    const dir = serverDir();
    if (!fs.existsSync(path.join(dir, START_VBS))) {
      return { ok: false, message: `There is no ${START_VBS} in ${dir}. Use “Set up server” first.` };
    }
    const r = await run('reg.exe', ['add', RUN_KEY, '/v', RUN_VALUE, '/t', 'REG_SZ', '/d', loginCommand(dir), '/f']);
    return {
      ok: r.ok,
      message: r.ok ? 'The server will start at every login.' : `Could not save the logon entry: ${r.out.slice(0, 300)}`,
    };
  });

  // One step: run the setup script, which downloads the server and a model
  // into the server folder and writes the start scripts.
  ipcMain.handle('whisper:setup', async () => {
    if (!isWindows) return { ok: false, message: 'Setup is only for Windows.' };
    if (setupRunning) return { ok: false, message: 'Setup is already running.' };
    const script = [path.join(process.resourcesPath, 'setup-whisper.ps1'), path.join(app.getAppPath(), 'scripts', 'setup-whisper.ps1')]
      .find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } });
    if (!script) return { ok: false, message: 'The setup script is missing from this build.' };
    const target = path.join(dataRoot(), 'scripts', 'setup-whisper.ps1');
    const log = path.join(dataRoot(), 'logs', 'whisper-setup.log');
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(script, target);
      spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', target, '-TargetDir', serverDir(), '-Log', log], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      }).unref();
      setupRunning = true;
      // The script writes its last line to the log when it is done.
      const timer = setInterval(() => {
        try {
          const text = fs.readFileSync(log, 'utf8');
          if (/Setup finished|Setup failed/i.test(text)) { setupRunning = false; clearInterval(timer); }
        } catch { /* not written yet */ }
      }, 2000);
      return { ok: true, message: 'Setup started. It downloads about 500 MB, so it takes a few minutes. The log is at ' + log };
    } catch (e: any) {
      return { ok: false, message: `Could not start setup: ${e?.message ?? e}` };
    }
  });
}
