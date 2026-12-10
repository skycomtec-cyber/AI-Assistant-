import { describe, expect, it } from 'vitest';
import { hasConvertFlag, stripConvertFlag } from './whisperScript';

const OLD = '@echo off\r\nset HERE=%~dp0\r\n"%HERE%bin\\whisper-server.exe" -m "%HERE%models\\ggml-small.en.bin" --host 127.0.0.1 --port 8080 --convert --inference-path /v1/audio/transcriptions\r\n';
const NEW = '@echo off\r\nset HERE=%~dp0\r\n"%HERE%bin\\whisper-server.exe" -m "%HERE%models\\ggml-small.en.bin" --host 127.0.0.1 --port 8080 --inference-path /v1/audio/transcriptions\r\n';

describe('hasConvertFlag', () => {
  it('finds the flag in an old start script', () => {
    expect(hasConvertFlag(OLD)).toBe(true);
  });

  it('finds a flag that ends the line', () => {
    expect(hasConvertFlag('whisper-server.exe -m model.bin --convert\n')).toBe(true);
  });

  it('leaves the new start script alone', () => {
    expect(hasConvertFlag(NEW)).toBe(false);
    expect(hasConvertFlag('')).toBe(false);
  });

  it('does not match a longer flag or a path that contains the word', () => {
    expect(hasConvertFlag('whisper-server.exe --converted\n')).toBe(false);
    expect(hasConvertFlag('C:\\tools\\--convert\\x.exe\n')).toBe(false);
  });
});

describe('stripConvertFlag', () => {
  it('removes the flag and keeps the other arguments', () => {
    expect(stripConvertFlag(OLD)).toBe(NEW);
  });

  it('removes every copy of the flag', () => {
    expect(stripConvertFlag('a --convert b --convert c')).toBe('a b c');
  });

  it('changes nothing when the flag is absent', () => {
    expect(stripConvertFlag(NEW)).toBe(NEW);
  });
});
