/**
 * Deciding whether a question needs the web before the model answers.
 *
 * Two kinds of question do. Those naming something that changes day to day —
 * the news, the weather, a price, a score, an election — and those asking what
 * is happening now — "what's going on in the world", "any big events lately".
 * Everything else ("the capital of France", "explain quicksort") is answered
 * from training data and must not trigger a search, because a search costs a
 * permission prompt and puts dated articles in the context.
 */

/** Naming one of these is enough: nobody wants last year's forecast. */
const LIVE_SUBJECT =
  /\b(?:news|headlines?|weather|prices?|share price|stocks?|exchange rates?|scores?|elections?|current events?)\b/i;

/**
 * Phrasings that ask what is current without naming a subject. A bare "latest"
 * is not one of them: "the latest version of Node" is training-data knowledge,
 * so it has to be "the latest on <topic>" or name something that changes.
 */
const LIVE_REQUEST =
  /\b(?:what(?:'s| is) happening|the latest on|latest (?:updates?|stories|events?)|(?:top|big|main|breaking) stories)\b/i;

/** A price question: the answer is whatever it costs right now. */
const ASKS_A_PRICE = /\bhow much (?:is|are|does|do|cost)\b/i;

/** Things that ask what happened only when the question also points at now. */
const EVENT_NOUN = /\b(?:events|stories|things|stuff|happening|happened|missed|going on|new)\b/i;

/** Wording that points at now rather than at general knowledge. */
const NOW_WORDING =
  /\b(?:today|tonight|yesterday|this (?:week|morning|afternoon|month)|lately|recently|right now|at the moment|currently|these days|just now|so far|in the world|in the news|around the world)\b/i;

/**
 * A weak noun counts only when it is about the world: "what events do I have
 * this week" is the user's own calendar and "how are things today" is a
 * greeting, so neither is a search.
 */
const ASKS_ABOUT_ME =
  /\b(?:my|our|i have|calendar|schedule|tasks?)\b|^\s*how (?:are|'s|is) (?:\w+ )?(?:you|it|things)\b/i;

/** True when this question cannot be answered from the model's training data. */
export function needsLiveSearch(question: string): boolean {
  const q = String(question ?? '');
  if (!q.trim()) return false;
  if (LIVE_SUBJECT.test(q) || LIVE_REQUEST.test(q) || ASKS_A_PRICE.test(q)) return true;
  return EVENT_NOUN.test(q) && NOW_WORDING.test(q) && !ASKS_ABOUT_ME.test(q);
}

/**
 * Wording that asks for the same search to be done over again, rather than for
 * the saved copy of the last one. "re-search" is left out on purpose: it would
 * also match "research".
 */
const ASKS_AGAIN = /\b(?:again|afresh|re-?check|refresh|once more|one more time)\b/i;

/** True when the user wants the web asked afresh instead of shown the cache. */
export function wantsFreshSearch(question: string): boolean {
  return ASKS_AGAIN.test(String(question ?? ''));
}

/**
 * The question as a search query. "what's the news today" searches badly and
 * "news today" does not, so the lead-in asking for the information is dropped.
 * Asking again is the caller's cue to refetch, not part of the query.
 */
export function searchQuery(question: string): string {
  return String(question ?? '')
    .replace(/^(?:(?:what(?:'s| is| are)|tell me|show me|give me|find me|get me|any|the)\b[\s:,-]*)+/i, '')
    .replace(ASKS_AGAIN, ' ')
    .replace(/[?!.]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}
