/**
 * Whisper writes a marker, such as "[BLANK_AUDIO]" or "[MUSIC]", when it hears
 * no speech. Drop those markers, so a dictation never types them.
 */
export const NON_SPEECH = /\[\s*(blank_audio|silence|music|noise|applause|laughter|inaudible|no\s+speech|sound\s+effect)\s*\]/gi;

export function cleanTranscript(text: string): string {
  return String(text ?? '').replace(NON_SPEECH, ' ').replace(/\s+/g, ' ').trim();
}
