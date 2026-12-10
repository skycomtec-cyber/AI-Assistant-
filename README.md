# Skycomtec Assistant

A local-first AI assistant for Windows. Chat, skills, notes, calendar, tasks,
a code workspace and automations. Your data stays in `%USERPROFILE%\Skycomtec`.

## Run it

```bash
bun install
bun run dev
```

`bun run dev` starts Vite on port 5173 and opens the Electron window.
The commands work in Git Bash, cmd and PowerShell.

## Build the installer

```bash
bun run build
```

The NSIS installer and `latest.yml` land in `dist/win-unpacked-build`. The
build fails if `scripts/verify-build.mjs` finds a missing asset or an oversized
bundle.

## Send an update to installed copies

The app reads its update feed from the newest GitHub release:

`https://github.com/skycomtec-cyber/AI-Assistant-/releases/latest/download`

1. Raise `version` in `package.json`.
2. Run `bun run build`.
3. Create a GitHub release with the same tag, for example `v0.2.0`.
4. Upload the installer and `latest.yml` from `dist/win-unpacked-build` to
   that release.

An installed copy checks about 15 seconds after start and then when you press
Settings → Updates → Check for updates. You can point the app at another folder
with Settings → Updates → Save feed. That folder must be public and hold
`latest.yml` and the installer.

## Voice dictation

The app sends audio to an OpenAI-compatible Whisper server on this PC. The
server is [whisper.cpp](https://github.com/ggerganov/whisper.cpp) with the
`small.en` model. That model hears English only.

The files live in `%USERPROFILE%\Skycomtec\whisper-server`:

```
bin\      whisper-server.exe and its DLLs
models\   ggml-small.en.bin
```

The app sends 16 kHz WAV audio, which whisper.cpp reads directly, so the server
needs no FFmpeg and no `--convert`. This matters because the whisper.cpp builds
on this PC fail on `--convert`: FFmpeg cannot find the file the server writes.
Start the server without that flag and a dictation works. A folder from an older
setup may still hold `ffmpeg\`; it can be deleted.

1. Start the server with `start-whisper.cmd` in that folder, or press
   **Start server** in Settings. The Settings button starts the server with no
   window and waits until it answers. `start-whisper.cmd` runs:

   ```bash
   whisper-server.exe -m models\ggml-small.en.bin --host 127.0.0.1 \
     --port 8080 --inference-path /v1/audio/transcriptions
   ```

2. In Settings → Voice dictation, set the URL to `http://127.0.0.1:8080/v1`
   and the model to `whisper-1`.
3. Press **Test server**, then **Test microphone**. Test microphone records
   3 seconds and shows the text the server made.

Chat dictation, Test server and Test microphone all send audio through the
main process, so they give the same answer.

Tick **Start the server at every login** in Settings to keep the server ready.
The app writes one entry in `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`
that runs `start-whisper-at-login.vbs`, which calls `start-whisper-hidden.cmd`.
Windows needs administrator rights for a logon task, so a registry entry is
used. It shows no window. The server output goes to `whisper-server.log` in the
same folder. To stop the server, end `whisper-server.exe` in Task Manager.

**Set up server…** downloads whisper.cpp and the model into the folder
and writes the three start scripts. It uses about 500 MB and needs a few
minutes. The log is `%USERPROFILE%\Skycomtec\logs\whisper-setup.log`.

### Dictation in the app

- The mic button in chat records until you press **Stop**.
- The shortcut `Ctrl+Alt+D` starts and stops a recording from any app. The
  shortcut name can change if another app uses it; Settings shows the real one.
- A recording stops by itself after 2 minutes.
- The app checks the server before a recording starts, not after. If it does
  not answer, the message offers **Start server**.
- If the text does not arrive, the audio is kept. Press **Send again** to send
  the same recording once more.
- Settings → **Spoken language** fixes the language, or leaves it to the server.

## Checks

```bash
bun run typecheck
bun run test
```

GitHub Actions runs both, plus a renderer build, on every push to `main`.
