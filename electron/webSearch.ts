// Web search for the chat agent.
//
// No account or API key is needed:
//  1. Bing News RSS is always tried. It needs no setup and returns current
//     articles with the publisher URL, source and date. Google's feed is the
//     last resort when the routes below come back thin.
//  2. DuckDuckGo's no-JS results page answers questions that are not news, so
//     "what is the latest X" is not answered from unrelated headlines.
//  3. The SearXNG instance the user configured in Settings, when saved, adds
//     more general results.
// A failing route is reported with its reason instead of being guessed around.
// The same story reached through different routes is kept once, and a repeat of
// a recent question is answered from a short-lived cache instead of refetching.
// Markup parsing is kept apart from the requests so it can be tested on saved
// pages.

export type SearchHit = { title: string; url: string; snippet: string; date?: string };
export type SearchResult = {
  ok: boolean;
  results: SearchHit[];
  message?: string;
  newsOnly?: boolean;
  ageMs?: number;
  /** Routes the overall deadline cut off, named for the caller. */
  skipped?: string[];
};

/** The whole search, not just each route, has to answer within this long. */
export const SEARCH_DEADLINE_MS = 8_000;

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

const NEWS = 'https://www.bing.com/news/search?format=rss&mkt=en-US&q=';
const GOOGLE_NEWS = 'https://news.google.com/rss/search?hl=en-US&gl=US&ceid=US:en&q=';
// The only keyless route that is not a news feed: without it every answer to a
// "what is the latest X" question is built from unrelated headlines.
const DDG = 'https://html.duckduckgo.com/html/?q=';

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Common entities decoded, numeric ones included; unknown ones left alone. */
export function decodeEntities(text: string): string {
  return String(text ?? '').replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (whole, raw: string) => {
    const key = raw.toLowerCase();
    if (key[0] === '#') {
      const code = key[1] === 'x' ? parseInt(key.slice(2), 16) : parseInt(key.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[key] ?? whole;
  });
}

/**
 * Plain text from result markup: entities and tags dropped, spaces squeezed.
 * Some feeds escape their markup twice, so the second pass clears what the
 * first decode uncovered.
 */
export function tidy(html: string): string {
  const once = decodeEntities(String(html ?? ''));
  return decodeEntities(once.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/**
 * Accepts what people actually paste (bare host, trailing slash, …/search) and
 * returns the instance origin to append /search to, or '' if it is unusable.
 */
export function normalizeInstance(url: string): string {
  const raw = String(url ?? '').trim();
  if (!raw) return '';
  try {
    // A real scheme is kept (so ftp:// is rejected below), but host:port is not
    // mistaken for one.
    const u = new URL(/^[a-z][a-z0-9+-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    const path = u.pathname.replace(/\/+$/, '').replace(/\/search$/i, '');
    return u.origin + path;
  } catch {
    return '';
  }
}

/**
 * The publisher's own address. Bing wraps it as …/apiclick.aspx?…&url=<encoded>,
 * so the wrapped URL is unpacked; anything not http(s) is dropped.
 */
export function articleUrl(link: string): string {
  const raw = decodeEntities(String(link ?? '')).trim();
  const wrapped = /[?&]url=([^&]+)/i.exec(raw);
  let target = wrapped ? wrapped[1] : raw;
  try {
    target = decodeURIComponent(target);
  } catch {
    /* keep it as it came */
  }
  try {
    const u = new URL(target.startsWith('//') ? `https:${target}` : target);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : '';
  } catch {
    return '';
  }
}

// Only parameters that are certainly tracking. A short generic name like "c" or
// "ref" can be part of how a site selects a page, and dropping it would merge
// two different pages into one story.
const TRACKING_PARAM = /^(?:utm_.*|oc|fbclid|gclid|CMP|ito)$/i;

/**
 * The story behind an address: no tracking parameters, www., fragment or
 * trailing slash, query parameters in a settled order. Two routes that report
 * the same article agree on this even when their links do not match.
 */
function storyUrl(raw: string): string {
  try {
    const u = new URL(String(raw ?? ''));
    const query = [...u.searchParams]
      .filter(([key]) => !TRACKING_PARAM.test(key))
      .sort(([a], [b]) => (a === b ? 0 : a < b ? -1 : 1))
      .map(([key, value]) => `${key}=${value}`)
      .join('&');
    return (
      u.hostname.replace(/^www\./i, '').toLowerCase() +
      u.pathname.replace(/\/+$/, '') +
      (query ? `?${query}` : '')
    );
  } catch {
    return String(raw ?? '').trim();
  }
}

/** A feed's trailing " - Publisher"; only short tails are publisher names. */
const PUBLISHER_TAIL = /\s[-–—|]\s[^-–—|]{2,30}$/;
const DISTINCTIVE_WORDS = 5;

/**
 * A headline reduced to its words, without the publisher the feeds append. ''
 * when it is too short to identify a story on its own: "Live updates" from two
 * outlets are two live blogs, not one story reported twice.
 */
function storyTitle(title: string): string {
  const base = String(title ?? '').replace(/\s+/g, ' ').trim();
  const stripped = base.replace(PUBLISHER_TAIL, '');
  const words = (stripped.length >= 20 ? stripped : base)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return words.split(' ').filter(Boolean).length >= DISTINCTIVE_WORDS ? words : '';
}

/**
 * The keys that make two hits one story: the address and, when the headline is
 * distinctive enough to identify a story, the headline. The dedupe and the
 * news-only check both compare stories, so they share this.
 */
function storyKeys(hit: SearchHit): string[] {
  const url = storyUrl(hit.url);
  const title = storyTitle(hit.title);
  return [...(url ? [`u:${url}`] : []), ...(title ? [`t:${title}`] : [])];
}

/** Keeps the first report of each story, in the order the routes returned them. */
export function dedupeHits(hits: SearchHit[]): SearchHit[] {
  const seen = new Set<string>();
  return hits.filter((hit) => {
    const keys = storyKeys(hit);
    if (keys.some((key) => seen.has(key))) return false;
    for (const key of keys) seen.add(key);
    return true;
  });
}

/**
 * Whether a general-web hit is among the results that reached the model, so a
 * page a news route reported first still counts as general coverage.
 */
function reachesGeneral(results: SearchHit[], general: SearchHit[]): boolean {
  const keys = new Set(general.flatMap(storyKeys));
  return results.some((hit) => storyKeys(hit).some((key) => keys.has(key)));
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * A feed's pubDate as the day it was published ("4 Dec 2026"), in UTC so the
 * date does not shift with the reader's timezone. '' when it cannot be read.
 */
export function shortDate(raw: string): string {
  const d = new Date(tidy(raw));
  return Number.isNaN(d.getTime()) ? '' : `${d.getUTCDate()} ${MONTH_SHORT[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/**
 * Reads an RSS feed of search results: one <item> per hit, with the title,
 * publisher link, summary, source and date. Bing's source element is prefixed.
 */
export function parseNewsRss(xml: string, limit = 8): SearchHit[] {
  const hits: SearchHit[] = [];
  for (const block of String(xml ?? '').split(/<item>/i).slice(1)) {
    if (hits.length >= limit) break;
    const title = /<title>([\s\S]*?)<\/title>/i.exec(block);
    const link = /<link>([\s\S]*?)<\/link>/i.exec(block);
    if (!title || !link) continue;
    const url = articleUrl(link[1]);
    if (!url) continue;
    const source = /<News:Source>([\s\S]*?)<\/News:Source>/i.exec(block);
    const date = /<pubDate>([\s\S]*?)<\/pubDate>/i.exec(block);
    const summary = /<description>([\s\S]*?)<\/description>/i.exec(block);
    const stamp = [
      source ? tidy(source[1]) : '',
      date ? tidy(date[1]).replace(/^\w{3}, /, '') : '',
    ]
      .filter(Boolean)
      .join(' · ');
    hits.push({
      title: tidy(title[1]),
      url,
      date: date ? shortDate(date[1]) : '',
      snippet: [stamp, summary ? tidy(summary[1]) : ''].filter(Boolean).join(' — '),
    });
  }
  return hits;
}

/**
 * Reads SearXNG's result markup: one <article class="result …"> per hit, with
 * the link in <h3><a href>, and the description in <p class="content">.
 */
export function parseSearchHtml(html: string, limit = 8): SearchHit[] {
  const hits: SearchHit[] = [];
  for (const block of String(html ?? '').split(/<article class="result/).slice(1)) {
    if (hits.length >= limit) break;
    const link = /<h3[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i.exec(block);
    if (!link) continue;
    const url = tidy(link[1]);
    if (!/^https?:\/\//i.test(url)) continue;
    const snippet = /<p class="content"[^>]*>([\s\S]*?)<\/p>/i.exec(block);
    hits.push({ title: tidy(link[2]), url, snippet: snippet ? tidy(snippet[1]) : '' });
  }
  return hits;
}

/** The publisher address behind DuckDuckGo's //duckduckgo.com/l/?uddg=… wrapper. */
export function ddgUrl(href: string): string {
  let target = decodeEntities(String(href ?? '')).trim();
  if (target.startsWith('//')) target = `https:${target}`;
  let wrapped = '';
  try {
    wrapped = new URL(target).searchParams.get('uddg') ?? '';
  } catch {
    return '';
  }
  try {
    const u = new URL(wrapped || target);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : '';
  } catch {
    return '';
  }
}

/** Result cards split at each container, so the ad cards can be left out. */
const DDG_CARD = /(?=<div\b[^>]*class="[^"]*\bresult\b[^"]*")/i;

/**
 * Reads DuckDuckGo's no-JS results page: one .result card per hit, title in
 * a.result__a, description in a.result__snippet. Sponsored cards are dropped.
 */
export function parseDdgHtml(html: string, limit = 8): SearchHit[] {
  const hits: SearchHit[] = [];
  for (const card of String(html ?? '').split(DDG_CARD).slice(1)) {
    if (hits.length >= limit) break;
    // The lookahead split keeps the card's own opening tag, which is where an
    // ad card says so.
    if (/result--ad/i.test(card.slice(0, card.indexOf('>') + 1))) continue;
    const link = /<a\b(?=[^>]*class="[^"]*result__a)(?=[^>]*href="([^"]+)")[^>]*>([\s\S]*?)<\/a>/i.exec(card);
    if (!link) continue;
    const url = ddgUrl(link[1]);
    if (!url || !tidy(link[2])) continue;
    const snippet = /<a\b[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(card);
    hits.push({ title: tidy(link[2]), url, snippet: snippet ? tidy(snippet[1]) : '' });
  }
  return hits;
}

const reason = (e: any): string => String(e?.message ?? e);

const MONTH =
  '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DATE_WORDS = new RegExp(
  `\\b(?:today|yesterday|tonight|latest|current|news)\\b` +
    `|\\b(?:\\d{1,2}\\s+)?${MONTH}\\.?(?:\\s+\\d{1,2})?(?:,?\\s+\\d{4})?\\b` +
    `|\\b\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4}\\b`,
  'gi',
);

/**
 * The same query without date and "news" wording. The feed is already current,
 * and the extra words narrow it too far, so a thin result gets a second try.
 */
export function keywords(query: string): string {
  return String(query ?? '')
    .replace(DATE_WORDS, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const RSS_ACCEPT = 'application/rss+xml, application/xml;q=0.9, */*;q=0.8';

/**
 * One request to a route. A failure names the route, so the message can too.
 * `signal` is the search-wide deadline: when it fires every route still in
 * flight is dropped rather than allowed to hold the answer.
 */
async function fetchText(url: string, accept: string, label: string, signal: AbortSignal): Promise<string> {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: accept, 'Accept-Language': 'en-US,en;q=0.9' },
    signal,
  });
  if (!res.ok) throw new Error(`${label} returned HTTP ${res.status}`);
  return res.text();
}

/** A results feed read into hits; an empty one is a failure named in the message. */
async function feedHits(
  feed: string,
  label: string,
  query: string,
  limit: number,
  signal: AbortSignal,
): Promise<SearchHit[]> {
  const hits = parseNewsRss(await fetchText(feed + encodeURIComponent(query), RSS_ACCEPT, label, signal), limit);
  if (!hits.length) throw new Error(`${label} returned no results`);
  return hits;
}

/** A results page read by its own parser, on the same terms as a feed. */
async function pageHits(
  url: string,
  label: string,
  parse: (html: string, limit: number) => SearchHit[],
  limit: number,
  signal: AbortSignal,
): Promise<SearchHit[]> {
  const hits = parse(await fetchText(url, 'text/html', label, signal), limit);
  if (!hits.length) throw new Error(`${label} returned no results`);
  return hits;
}

type Outcome = { hits: SearchHit[]; failure?: string; skipped?: string };

/**
 * Runs one route, keeping its hits or why it gave nothing. A route cut off by
 * the deadline is reported as skipped, not as though the site had failed.
 */
async function attempt(label: string, signal: AbortSignal, route: () => Promise<SearchHit[]>): Promise<Outcome> {
  try {
    return { hits: await route() };
  } catch (e) {
    return signal.aborted ? { hits: [], skipped: label } : { hits: [], failure: reason(e) };
  }
}

/** A route that was not worth asking on this search. */
const SKIPPED: Promise<Outcome> = Promise.resolve({ hits: [] });

/** How long an answer is reused before the feeds are asked again. */
export const CACHE_MS = 10 * 60_000;
export const CACHE_MAX = 25;
const cache = new Map<string, { at: number; hits: SearchHit[]; newsOnly: boolean }>();

/** Forgets every cached answer, so the next search refetches. */
export function clearSearchCache(): void {
  cache.clear();
}

/** Case, punctuation and spacing do not make a question a new one. */
function cacheKey(query: string, limit: number, base: string): string {
  return `${base}|${limit}|${query.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()}`;
}

/** Stores an answer as the newest entry, dropping the oldest past the cap. */
function remember(key: string, hits: SearchHit[], newsOnly: boolean): void {
  cache.delete(key);
  cache.set(key, { at: Date.now(), hits, newsOnly });
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
}

/**
 * Searches the web: current news always, then DuckDuckGo's general results,
 * then the configured SearXNG instance when one is saved, with Google's feed
 * as the last resort. Routes that do not depend on each other are asked at the
 * same time, and their hits are kept in that route order, so the answer waits
 * for the slowest route rather than for all of them. Every route that was
 * tried is named in a failure message. A repeated question is answered from
 * the cache while that answer is fresh; failures are never cached, so a retry
 * really retries. A cached answer carries its age, so nothing claims to be
 * fresher than it is, and `fresh` skips the stored copy for a repeat question
 * the user wants rechecked. The whole search also has one deadline: whatever
 * has arrived by then is returned, and the routes still hanging are named as
 * skipped instead of holding the answer.
 */
export async function searchWeb(query: string, limit = 8, searxUrl = '', fresh = false): Promise<SearchResult> {
  const q = String(query ?? '').trim().slice(0, 400);
  if (!q) return { ok: false, results: [], message: 'Empty search query' };

  const base = normalizeInstance(searxUrl);
  const key = cacheKey(q, limit, base);
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < CACHE_MS) {
    if (!fresh) {
      return { ok: true, results: cached.hits.slice(), newsOnly: cached.newsOnly, ageMs: Date.now() - cached.at };
    }
  } else if (cached) {
    // An expired entry is dropped, so it cannot evict a fresh one later.
    cache.delete(key);
  }
  // At most this many hits from each general route, so news still leads on a
  // news question however many routes answer.
  const webShare = Math.min(limit, 4);

  // One deadline for the whole search, shared by every route: a fetch still
  // hanging when it fires is dropped, so the answer is what has arrived by then.
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), SEARCH_DEADLINE_MS);
  const { signal } = deadline;
  try {
    // Nothing in this group needs anything from the others, so all of it is asked
    // at once.
    const [bing, ddg, searx] = await Promise.all([
      attempt('Bing News', signal, () => feedHits(NEWS, 'Bing News', q, limit, signal)),
      attempt('DuckDuckGo', signal, () =>
        pageHits(DDG + encodeURIComponent(q), 'DuckDuckGo', parseDdgHtml, webShare, signal),
      ),
      base
        ? attempt(`${base}: SearXNG`, signal, () =>
            pageHits(`${base}/search?q=${encodeURIComponent(q)}`, `${base}: SearXNG`, parseSearchHtml, webShare, signal),
          )
        : SKIPPED,
    ]);
    // The feed is already current, so date wording narrows the query too far: a
    // thin news result gets one more try without it. Google's feed is the last
    // resort. Both are only worth asking when the group above came back thin, so
    // neither delays a search that was answered — and neither is begun once the
    // deadline has already passed.
    const loose = !signal.aborted && bing.hits.length < 3 ? keywords(q) : '';
    const thin = !signal.aborted && bing.hits.length + ddg.hits.length + searx.hits.length < 3;
    const [retry, google] = await Promise.all([
      loose && loose !== q
        ? attempt('Bing News', signal, () => feedHits(NEWS, 'Bing News', loose, limit, signal))
        : SKIPPED,
      thin ? attempt('Google News', signal, () => feedHits(GOOGLE_NEWS, 'Google News', q, limit, signal)) : SKIPPED,
    ]);

    // Route order, not arrival order: news, the news retry, then the general
    // pages, then Google. The dedupe and the limit work on this ranking, so the
    // model sees the same order however the routes happened to finish.
    const hits = [...bing.hits, ...retry.hits, ...ddg.hits, ...searx.hits, ...google.hits];
    const general = [...ddg.hits, ...searx.hits];
    const results = dedupeHits(hits).slice(0, limit);
    // Once each, so the news retry being cut off does not name Bing News twice.
    const skipped = [
      ...new Set(
        ([bing.skipped, retry.skipped, ddg.skipped, searx.skipped, google.skipped].filter(Boolean) as string[]),
      ),
    ];
    if (results.length) {
      // Decided from the results that actually reach the model: news hits can
      // fill the limit and push every general-web hit out, leaving nothing but
      // news coverage even though the general route answered.
      const newsOnly = !reachesGeneral(results, general);
      // A partial answer is not stored: the next ask should reach the routes the
      // deadline cut off rather than reuse what is missing them.
      if (!skipped.length) remember(key, results, newsOnly);
      return { ok: true, results, newsOnly, ageMs: 0, ...(skipped.length ? { skipped } : {}) };
    }
    const failures = [bing.failure, ddg.failure, searx.failure, google.failure].filter(Boolean).join('; ');
    const cut = skipped.length
      ? `${skipped.join(', ')} did not answer within ${SEARCH_DEADLINE_MS / 1000} seconds`
      : '';
    return { ok: false, results: [], message: `Web search failed. ${[failures, cut].filter(Boolean).join('; ')}` };
  } finally {
    clearTimeout(timer);
  }
}
