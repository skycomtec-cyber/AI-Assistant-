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

The app sends audio to an OpenAI-compatible Whisper server on this PC.

1. Install [whisper.cpp](https://github.com/ggerganov/whisper.cpp) and FFmpeg.
2. Start the server:

   ```bash
   whisper-server -m models/ggml-base.en.bin --host 127.0.0.1 --port 8080 \
     --inference-path /v1/audio/transcriptions --convert
   ```

   `--convert` needs FFmpeg. The app sends WebM audio, so without it the
   server answers with an error.
3. In Settings → Voice dictation, set the URL to `http://127.0.0.1:8080/v1`
   and the model to `whisper-1`.
4. Press **Test server**, then **Test microphone**. Test microphone records
   3 seconds and shows the text the server made.

Chat dictation, Test server and Test microphone all send audio through the
main process, so they give the same answer.

## Checks

```bash
bun run typecheck
bun run test
```

GitHub Actions runs both, plus a renderer build, on every push to `main`.
