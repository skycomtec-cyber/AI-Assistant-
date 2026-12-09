// Reading a reply out loud.
//
// The chat window is a Chromium page, so it speaks with the voices that are
// already on the PC (the Windows voices under Settings → Time & language →
// Speech). No key, no service, and nothing leaves the computer. The voice and
// the speed are chosen in Settings, and the list is read from the PC, so a
// voice installed later shows up without a code change.

/** A reply as words: markup, code and link addresses are not something to read. */
export function speechText(markdown: string): string {
  return (
    String(markdown ?? '')
      // A code block read as symbols is noise; say what it is and move on.
      .replace(/```[\s\S]*?```/g, ' (code block) ')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      // A source number belongs to the source list, not to the sentence.
      .replace(/\[\s*\d+\s*\]/g, '')
      .replace(/^\s{0,3}#{1,6}\s*/gm, '')
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '')
      // Emphasis, quotes and table pipes are marks, not words.
      .replace(/[*_~>|]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/** True when this window has a speech engine at all. */
export function canSpeak(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.speechSynthesis !== 'undefined' &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  );
}

/** Stops whatever is being read. Safe to call when nothing is. */
export function stopSpeech(): void {
  if (canSpeak()) window.speechSynthesis.cancel();
}

/**
 * The voices this window can use. Chromium fills the list asynchronously, so a
 * caller that shows it must listen for `voiceschanged` as well.
 */
export function listVoices(): { name: string; lang: string }[] {
  if (!canSpeak()) return [];
  return window.speechSynthesis.getVoices().map((v) => ({ name: v.name, lang: v.lang }));
}

/** The chosen voice, or null when it is not installed (any more). */
export function findVoice(name: string): SpeechSynthesisVoice | null {
  if (!canSpeak() || !name) return null;
  return window.speechSynthesis.getVoices().find((v) => v.name === name) ?? null;
}
