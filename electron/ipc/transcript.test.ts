import { describe, expect, it } from 'vitest';
import { cleanTranscript } from './transcript';

describe('cleanTranscript', () => {
  it('keeps normal speech', () => {
    expect(cleanTranscript('Send the report to Anna.')).toBe('Send the report to Anna.');
  });

  it('drops the silence markers Whisper writes', () => {
    expect(cleanTranscript('[BLANK_AUDIO]')).toBe('');
    expect(cleanTranscript('[MUSIC] [APPLAUSE]')).toBe('');
    expect(cleanTranscript('[Silence]')).toBe('');
    expect(cleanTranscript('[NO SPEECH]')).toBe('');
    expect(cleanTranscript('[sound effect]')).toBe('');
  });

  it('keeps the words around a marker', () => {
    expect(cleanTranscript('  [BLANK_AUDIO]  Call me   at six. [MUSIC] ')).toBe('Call me at six.');
    expect(cleanTranscript('[INAUDIBLE] hello')).toBe('hello');
  });

  it('leaves square brackets in real speech alone', () => {
    expect(cleanTranscript('Add [notes] to the file.')).toBe('Add [notes] to the file.');
  });

  it('collapses spaces and trims', () => {
    expect(cleanTranscript('\n  one   two \t three  ')).toBe('one two three');
    expect(cleanTranscript('')).toBe('');
  });
});
