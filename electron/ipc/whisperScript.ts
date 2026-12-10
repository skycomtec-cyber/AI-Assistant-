/**
 * Older dictation setups started whisper.cpp with --convert, which turns the
 * audio into WAV with FFmpeg. The whisper.cpp builds on this PC fail on that
 * step, and the app now sends WAV itself, so the flag must go.
 */
const CONVERT_FLAG = /[ \t]*--convert(?=[ \t\r\n]|$)/g;

/** True when a start script still asks the server to convert the audio. */
export function hasConvertFlag(script: string): boolean {
  return /(^|[ \t\r\n])--convert(?=[ \t\r\n]|$)/.test(String(script ?? ''));
}

/** The same script without --convert, keeping every other argument. */
export function stripConvertFlag(script: string): string {
  return String(script ?? '').replace(CONVERT_FLAG, '');
}
