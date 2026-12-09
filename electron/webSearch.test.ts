import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  articleUrl,
  CACHE_MAX,
  CACHE_MS,
  clearSearchCache,
  ddgUrl,
  dedupeHits,
  keywords,
  normalizeInstance,
  parseDdgHtml,
  parseNewsRss,
  parseSearchHtml,
  SEARCH_DEADLINE_MS,
  searchWeb,
} from './webSearch';

const ONE_ITEM = `<rss><channel><item><title>Only one</title><link>https://example.org/one</link></item></channel></rss>`;

const FEED = `<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel>
<title>assistive technology - BingNews</title>
<item><title>Assistive Technology for Students &amp; Adults</title><link>http://www.bing.com/news/apiclick.aspx?ref=FexRss&amp;aid=&amp;tid=abc&amp;url=https%3a%2f%2fwww.thehindu.com%2fnews%2farticle1.ece&amp;c=1&amp;mkt=en-us</link><description>Dublin, Dec. 04, 2026 (GLOBE NEWSWIRE) -- &quot;Assistive Technology&quot; report.</description><pubDate>Fri, 04 Dec 2026 06:36:00 GMT</pubDate><News:Source>Yahoo Finance</News:Source></item>
<item><title>Summit spotlights assistive tech</title><link>https://example.org/direct</link><description>Expanding possibilities.</description><pubDate>Tue, 01 Dec 2026 07:04:00 GMT</pubDate><News:Source>The Hindu</News:Source></item>
<item><title>Bad link</title><link>javascript:void(0)</link></item>
</channel></rss>`;

const PAGE = `
<article class="result result-default category-general"><div class="result_inner">
  <a href="https://www.mnstarte.org/who" class="url_header" rel="noreferrer"><div class="url_wrapper">mnstarte.org</div></a>
  <h3><a href="https://www.mnstarte.org/who" rel="noreferrer">Who Performs an <span class="highlight">Assistive</span> Evaluation?</a></h3>
  <p class="content">
    <span class="highlight">Assistive</span> <span class="highlight">technology</span> evaluations are conducted by school staff &amp; specialists.
  </p>
</div></article>
<article class="result result-default category-general"><div class="result_inner">
  <h3><a href="https://example.org/at-tools">AT tools &amp; services</a></h3>
  <p class="content">A catalogue of assistive technology &#39;borrowed&#39; from schools.</p>
</div></article>
<article class="result result-images category-images"><div class="result_inner">
  <h3><a href="javascript:void(0)">Image result</a></h3>
</div></article>
`;

const DDG_PAGE = `
<div class="serp__results">
<div class="result results_links results_links_deep web-result">
  <div class="links_main links_deep result__body">
    <h2 class="result__title">
      <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fnodejs.org%2Fen%2Fblog%2Frelease%2Fv24.1.0&amp;rut=abc">Node.js v24.1.0 Release</a>
    </h2>
    <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fnodejs.org&amp;rut=abc">The <b>current</b> release line is 24.1.0 &amp; it is on LTS.</a>
  </div>
</div>
<div class="result results_links results_links_deep web-result">
  <h2 class="result__title"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fendoflife.date%2Fnodejs&amp;rut=def">Node.js versions and support</a></h2>
  <a class="result__snippet">Every Node.js release with its support window.</a>
</div>
<div class="result result--ad">
  <h2 class="result__title"><a class="result__a" href="https://ads.example/node">Sponsored: Node hosting</a></h2>
  <a class="result__snippet">Buy node hosting.</a>
</div>
</div>`;

describe('parseDdgHtml', () => {
  it('reads title, publisher address and snippet, unpacking the redirect', () => {
    expect(parseDdgHtml(DDG_PAGE)).toEqual([
      {
        title: 'Node.js v24.1.0 Release',
        url: 'https://nodejs.org/en/blog/release/v24.1.0',
        snippet: 'The current release line is 24.1.0 & it is on LTS.',
      },
      {
        title: 'Node.js versions and support',
        url: 'https://endoflife.date/nodejs',
        snippet: 'Every Node.js release with its support window.',
      },
    ]);
  });

  it('leaves sponsored cards and unreadable pages out', () => {
    expect(parseDdgHtml(DDG_PAGE).some((h) => h.url.includes('ads.example'))).toBe(false);
    expect(parseDdgHtml('<html><body>no results</body></html>')).toEqual([]);
  });

  it('honours the result limit', () => {
    expect(parseDdgHtml(DDG_PAGE, 1)).toHaveLength(1);
  });
});

describe('ddgUrl', () => {
  it('unpacks the redirect and keeps plain http(s) links', () => {
    expect(ddgUrl('//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fa%3Fb%3D1&rut=x')).toBe(
      'https://example.org/a?b=1',
    );
    expect(ddgUrl('https://example.org/plain')).toBe('https://example.org/plain');
  });

  it('rejects anything that is not a web page', () => {
    expect(ddgUrl('javascript:void(0)')).toBe('');
    expect(ddgUrl('')).toBe('');
  });
});

describe('parseNewsRss', () => {
  it('reads title, publisher URL, source, date and summary from each item', () => {
    expect(parseNewsRss(FEED)).toEqual([
      {
        title: 'Assistive Technology for Students & Adults',
        url: 'https://www.thehindu.com/news/article1.ece',
        date: '4 Dec 2026',
        snippet:
          'Yahoo Finance · 04 Dec 2026 06:36:00 GMT — Dublin, Dec. 04, 2026 (GLOBE NEWSWIRE) -- "Assistive Technology" report.',
      },
      {
        title: 'Summit spotlights assistive tech',
        url: 'https://example.org/direct',
        date: '1 Dec 2026',
        snippet: 'The Hindu · 01 Dec 2026 07:04:00 GMT — Expanding possibilities.',
      },
    ]);
  });

  it('gives the publication day, and leaves it out when the feed has none', () => {
    expect(parseNewsRss(FEED)[0].date).toBe('4 Dec 2026');
    expect(parseNewsRss(ONE_ITEM)[0].date).toBe('');
  });

  it('drops an item without a usable web address', () => {
    expect(parseNewsRss(FEED)).toHaveLength(2);
  });

  it('honours the result limit and an empty feed', () => {
    expect(parseNewsRss(FEED, 1)).toHaveLength(1);
    expect(parseNewsRss('')).toEqual([]);
  });

  it('clears markup that a feed escaped twice', () => {
    const google = `<rss><channel><item><title>Ukraine report - AP News</title><link>https://news.google.com/rss/articles/abc?oc=5</link><description>&lt;a href="https://news.google.com/rss/articles/abc?oc=5"&gt;Ukraine report&lt;/a&gt;&amp;nbsp;&amp;nbsp;&lt;font color="#6f6f6f"&gt;AP News&lt;/font&gt;</description><pubDate>Sat, 05 Dec 2026 12:03:00 GMT</pubDate></item></channel></rss>`;
    expect(parseNewsRss(google)[0].snippet).toBe('05 Dec 2026 12:03:00 GMT — Ukraine report AP News');
  });
});

describe('articleUrl', () => {
  it('unpacks the publisher address Bing wraps and decodes entities', () => {
    expect(articleUrl('http://www.bing.com/news/apiclick.aspx?a=1&amp;url=https%3a%2f%2fexample.org%2fx%3fa%3d1')).toBe(
      'https://example.org/x?a=1',
    );
  });

  it('keeps a plain http(s) link and rejects anything else', () => {
    expect(articleUrl('https://example.org/plain')).toBe('https://example.org/plain');
    expect(articleUrl('javascript:void(0)')).toBe('');
    expect(articleUrl('')).toBe('');
  });
});

describe('keywords', () => {
  it('drops date and news wording so a narrow query can be retried', () => {
    expect(keywords('assistive technology news 5 December 2026')).toBe('assistive technology');
    expect(keywords('world news today')).toBe('world');
    expect(keywords('December 2026 accessibility lawsuit')).toBe('accessibility lawsuit');
    expect(keywords('05/12/2026 switch access')).toBe('switch access');
  });
});

describe('parseSearchHtml (SearXNG)', () => {
  it('reads title, URL and snippet from each result and decodes entities', () => {
    expect(parseSearchHtml(PAGE)).toEqual([
      {
        title: 'Who Performs an Assistive Evaluation?',
        url: 'https://www.mnstarte.org/who',
        snippet: 'Assistive technology evaluations are conducted by school staff & specialists.',
      },
      {
        title: 'AT tools & services',
        url: 'https://example.org/at-tools',
        snippet: "A catalogue of assistive technology 'borrowed' from schools.",
      },
    ]);
  });

  it('skips non-http links such as image placeholders', () => {
    expect(parseSearchHtml(PAGE)).toHaveLength(2);
  });

  it('honours the result limit and an empty page', () => {
    expect(parseSearchHtml(PAGE, 1)).toHaveLength(1);
    expect(parseSearchHtml('')).toEqual([]);
  });
});

describe('dedupeHits', () => {
  const hit = (title: string, url: string) => ({ title, url, snippet: '' });

  it('keeps one copy of a story two routes reported under different links', () => {
    const google = hit(
      'Assistive Technology for Students & Adults - The Hindu',
      'https://news.google.com/rss/articles/abc?oc=5',
    );
    const publisher = hit('Assistive Technology for Students & Adults', 'https://www.thehindu.com/news/article1.ece');
    expect(dedupeHits([google, publisher])).toEqual([google]);
  });

  it('ignores tracking parameters, www. and trailing slashes on the address', () => {
    const plain = hit('Storm closes schools', 'https://www.example.org/storm/');
    const tracked = hit('Storm shuts every school in the county', 'https://example.org/storm?utm_source=bing&utm_medium=rss');
    expect(dedupeHits([plain, tracked])).toEqual([plain]);
  });

  it('keeps different stories and their order', () => {
    const one = hit('Storm closes schools', 'https://example.org/one');
    const two = hit('Council approves the budget', 'https://example.org/two');
    expect(dedupeHits([one, two])).toEqual([one, two]);
  });

  it('keeps short generic headlines from different outlets apart', () => {
    const one = hit('Live updates', 'https://example.org/live');
    const two = hit('Live updates', 'https://another.example/live');
    expect(dedupeHits([one, two])).toEqual([one, two]);
  });

  it('treats a meaningful query parameter as part of the address', () => {
    const one = hit('Storm closes every school in the county', 'https://example.org/list?page=2');
    const two = hit('Flood closures hit the coast road again', 'https://example.org/list?page=3');
    expect(dedupeHits([one, two])).toEqual([one, two]);
  });
});

describe('searchWeb cache', () => {
  afterEach(() => {
    clearSearchCache();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('answers a repeated or reworded question without fetching again', async () => {
    let fetches = 0;
    vi.stubGlobal('fetch', async () => {
      fetches++;
      return new Response(FEED);
    });
    const first = await searchWeb('Assistive technology');
    const afterFirst = fetches;
    expect(afterFirst).toBeGreaterThan(0);
    const again = await searchWeb('assistive   technology?');
    expect(again.results).toEqual(first.results);
    expect(again.newsOnly).toBe(first.newsOnly);
    expect(fetches).toBe(afterFirst);
  });

  it('reports the age of a cached answer and zero for a fresh fetch', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-05T10:00:00Z'));
    let fetches = 0;
    vi.stubGlobal('fetch', async () => {
      fetches++;
      return new Response(FEED);
    });
    expect((await searchWeb('harbour strike')).ageMs).toBe(0);
    const afterFirst = fetches;
    vi.setSystemTime(new Date('2026-12-05T10:04:00Z'));
    const cached = await searchWeb('harbour strike');
    expect(cached.ageMs).toBe(4 * 60_000);
    expect(fetches).toBe(afterFirst);
  });

  it('asks the feeds again when a fresh search is forced', async () => {
    let fetches = 0;
    vi.stubGlobal('fetch', async () => {
      fetches++;
      return new Response(FEED);
    });
    await searchWeb('harbour strike');
    const afterFirst = fetches;
    const forced = await searchWeb('harbour strike', 8, '', true);
    expect(fetches).toBe(afterFirst * 2);
    expect(forced.ageMs).toBe(0);
    expect(forced.results.length).toBeGreaterThan(0);
  });

  it('asks the feeds again once the answer is stale', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-05T10:00:00Z'));
    let fetches = 0;
    vi.stubGlobal('fetch', async () => {
      fetches++;
      return new Response(FEED);
    });
    await searchWeb('harbour strike');
    const afterFirst = fetches;
    vi.setSystemTime(new Date(Date.now() + CACHE_MS + 1000));
    await searchWeb('harbour strike');
    expect(fetches).toBe(afterFirst * 2);
  });

  it('keys answers by result limit and by search instance', async () => {
    let fetches = 0;
    vi.stubGlobal('fetch', async () => {
      fetches++;
      return new Response(FEED);
    });
    await searchWeb('library cuts', 4);
    const afterPlain = fetches;
    await searchWeb('library cuts', 8);
    const afterLimit = fetches;
    await searchWeb('library cuts', 4, 'https://mine.test');
    const afterInstance = fetches;
    expect(afterLimit).toBeGreaterThan(afterPlain);
    expect(afterInstance).toBeGreaterThan(afterLimit);
    // The plain 4-result answer is still cached and still matches.
    await searchWeb('library cuts', 4);
    expect(fetches).toBe(afterInstance);
  });

  it('drops the oldest answer once the cache is full', async () => {
    let fetches = 0;
    vi.stubGlobal('fetch', async () => {
      fetches++;
      return new Response(FEED);
    });
    for (let i = 0; i <= CACHE_MAX; i++) await searchWeb(`district notice ${i}`);
    const before = fetches;
    await searchWeb('district notice 0');
    expect(fetches).toBeGreaterThan(before);
  });

  it('does not cache a failed search, so a retry retries', async () => {
    vi.stubGlobal('fetch', async () => new Response('nope', { status: 503 }));
    const first = await searchWeb('ferry timetable');
    const retry = await searchWeb('ferry timetable');
    expect(first.ok).toBe(false);
    expect(retry.message).toBe(first.message);
  });
});

describe('searchWeb', () => {
  afterEach(() => {
    clearSearchCache();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('searches the news feed with no key when nothing is configured', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url);
      return new Response(FEED);
    });
    const r = await searchWeb('assistive technology');
    expect(urls[0]).toContain('https://www.bing.com/news/search?');
    expect(urls[0]).toContain('q=assistive%20technology');
    expect(urls[1]).toContain('html.duckduckgo.com/html/');
    expect(urls[2]).toContain('news.google.com');
    expect(r.ok).toBe(true);
    expect(r.results).toHaveLength(2);
    expect(r.newsOnly).toBe(true);
  });

  it('adds general web results, so a non-news question is not answered from headlines', async () => {
    vi.stubGlobal('fetch', async (url: string) => new Response(url.includes('duckduckgo') ? DDG_PAGE : FEED));
    const r = await searchWeb('latest version of node');
    expect(r.ok).toBe(true);
    expect(r.results.map((h) => h.url)).toEqual([
      'https://www.thehindu.com/news/article1.ece',
      'https://example.org/direct',
      'https://nodejs.org/en/blog/release/v24.1.0',
      'https://endoflife.date/nodejs',
    ]);
    expect(r.newsOnly).toBe(false);
  });

  it('answers from the web alone when the news feeds have nothing', async () => {
    vi.stubGlobal('fetch', async (url: string) =>
      url.includes('duckduckgo') ? new Response(DDG_PAGE) : new Response('nope', { status: 503 }),
    );
    const r = await searchWeb('latest version of node');
    expect(r.ok).toBe(true);
    expect(r.results.map((h) => h.url)).toEqual([
      'https://nodejs.org/en/blog/release/v24.1.0',
      'https://endoflife.date/nodejs',
    ]);
    expect(r.newsOnly).toBe(false);
  });

  it('takes at most four hits from a general route, so news still leads', async () => {
    const cards = Array.from(
      { length: 6 },
      (_, i) =>
        `<div class="result results_links"><h2 class="result__title"><a class="result__a" href="https://example.org/page-${i}">Page ${i} about assistive technology</a></h2><a class="result__snippet">Summary ${i}.</a></div>`,
    ).join('');
    vi.stubGlobal('fetch', async (url: string) => new Response(url.includes('duckduckgo') ? cards : FEED));
    const r = await searchWeb('assistive technology');
    expect(r.results.filter((h) => h.url.includes('example.org/page-'))).toHaveLength(4);
  });

  it('says the results are news only when news hits fill the limit and push the web hits out', async () => {
    vi.stubGlobal('fetch', async (url: string) => new Response(url.includes('duckduckgo') ? DDG_PAGE : FEED));
    const r = await searchWeb('assistive technology', 2);
    expect(r.results.map((h) => h.url)).toEqual([
      'https://www.thehindu.com/news/article1.ece',
      'https://example.org/direct',
    ]);
    expect(r.newsOnly).toBe(true);
  });

  it('counts a web hit the dedupe folded into the news report of the same story', async () => {
    const SAME_STORY = `
<div class="result results_links">
  <h2 class="result__title"><a rel="nofollow" class="result__a" href="https://example.org/direct">Summit spotlights assistive tech</a></h2>
  <a class="result__snippet">Expanding possibilities.</a>
</div>`;
    vi.stubGlobal('fetch', async (url: string) => new Response(url.includes('duckduckgo') ? SAME_STORY : FEED));
    const r = await searchWeb('assistive technology');
    expect(r.results.map((h) => h.url)).toEqual([
      'https://www.thehindu.com/news/article1.ece',
      'https://example.org/direct',
    ]);
    expect(r.newsOnly).toBe(false);
  });

  it('remembers that answer for a repeated question', async () => {
    vi.stubGlobal('fetch', async (url: string) => new Response(url.includes('duckduckgo') ? DDG_PAGE : FEED));
    expect((await searchWeb('assistive technology', 2)).newsOnly).toBe(true);
    const again = await searchWeb('assistive technology', 2);
    expect(again.newsOnly).toBe(true);
    expect(again.results).toHaveLength(2);
  });

  it('adds the configured SearXNG instance for wider results', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url);
      return new Response(url.includes('bing.com') ? FEED : PAGE);
    });
    const r = await searchWeb('assistive technology', 4, 'mine.test/');
    expect(urls).toEqual([
      expect.stringContaining('bing.com/news/search'),
      expect.stringContaining('html.duckduckgo.com/html/'),
      'https://mine.test/search?q=assistive%20technology',
    ]);
    expect(r.ok).toBe(true);
    expect(r.newsOnly).toBe(false);
    expect(r.results.map((h) => h.url)).toEqual([
      'https://www.thehindu.com/news/article1.ece',
      'https://example.org/direct',
      'https://www.mnstarte.org/who',
      'https://example.org/at-tools',
    ]);
  });

  it('asks the independent routes at once and still ranks by route', async () => {
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    let started = 0;
    let release: () => void = () => {};
    // Resolves only once all three routes are in flight, so a search that asks
    // them one at a time never gets an answer.
    const allStarted = new Promise<void>((resolve) => (release = resolve));
    vi.stubGlobal('fetch', async (url: string) => {
      if (++started === 3) release();
      await allStarted;
      const news = url.includes('bing.com');
      const ddg = url.includes('duckduckgo');
      if (news) await wait(15); // the news feed answers last …
      return new Response(news ? FEED : ddg ? DDG_PAGE : PAGE);
    });
    const r = await searchWeb('latest version of node', 8, 'mine.test');
    expect(started).toBeGreaterThanOrEqual(3);
    // … yet its hits still lead, and the general pages follow in route order.
    expect(r.results.map((h) => h.url)).toEqual([
      'https://www.thehindu.com/news/article1.ece',
      'https://example.org/direct',
      'https://nodejs.org/en/blog/release/v24.1.0',
      'https://endoflife.date/nodejs',
      'https://www.mnstarte.org/who',
      'https://example.org/at-tools',
    ]);
  });

  it('retries a thin result without the date words', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url);
      return new Response(url.includes('December') ? ONE_ITEM : FEED);
    });
    const r = await searchWeb('assistive technology news 5 December 2026');
    expect(urls).toEqual([
      expect.stringContaining('bing.com/news/search?format=rss&mkt=en-US&q=assistive%20technology%20news%205%20December%202026'),
      expect.stringContaining('html.duckduckgo.com/html/'),
      expect.stringContaining('bing.com/news/search?format=rss&mkt=en-US&q=assistive%20technology'),
      expect.stringContaining('news.google.com/rss/search'),
    ]);
    expect(r.ok).toBe(true);
    expect(r.results).toHaveLength(3);
  });

  it('falls back to Google News when the news feed has nothing', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url);
      return new Response(url.includes('bing.com') ? '<rss><channel></channel></rss>' : FEED);
    });
    const r = await searchWeb('world news');
    expect(urls).toEqual([
      expect.stringContaining('bing.com/news/search?format=rss&mkt=en-US&q=world%20news'),
      expect.stringContaining('html.duckduckgo.com/html/'),
      expect.stringContaining('bing.com/news/search?format=rss&mkt=en-US&q=world'),
      expect.stringContaining('news.google.com/rss/search'),
    ]);
    expect(r.ok).toBe(true);
    expect(r.results).toHaveLength(2);
  });

  it('names every route that failed', async () => {
    vi.stubGlobal('fetch', async (url: string) =>
      new Response('nope', { status: url.includes('bing.com') ? 503 : 502 }),
    );
    const r = await searchWeb('assistive technology', 8, 'https://mine.test');
    expect(r).toEqual({
      ok: false,
      results: [],
      message:
        'Web search failed. Bing News returned HTTP 503; DuckDuckGo returned HTTP 502; https://mine.test: SearXNG returned HTTP 502; Google News returned HTTP 502',
    });
  });

  it('reports the news routes alone when no instance is saved', async () => {
    vi.stubGlobal('fetch', async () => new Response('nope', { status: 503 }));
    const r = await searchWeb('assistive technology');
    expect(r.message).toBe(
      'Web search failed. Bing News returned HTTP 503; DuckDuckGo returned HTTP 503; Google News returned HTTP 503',
    );
  });

  it('rejects an empty query without a request', async () => {
    const spy = vi.fn();
    vi.stubGlobal('fetch', spy);
    expect(await searchWeb('   ')).toEqual({ ok: false, results: [], message: 'Empty search query' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('returns what arrived at the deadline and names the routes it cut off', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', (url: string, init: any) =>
      url.includes('duckduckgo')
        ? Promise.resolve(new Response(DDG_PAGE))
        : new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))),
    );
    const pending = searchWeb('assistive technology');
    await vi.advanceTimersByTimeAsync(SEARCH_DEADLINE_MS);
    const r = await pending;
    expect(r.ok).toBe(true);
    expect(r.results.length).toBeGreaterThan(0);
    expect(r.skipped).toEqual(['Bing News']);
  });

  it('fails with the deadline named when no route answers in time', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      (_url: string, init: any) =>
        new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))),
    );
    const pending = searchWeb('harbour strike');
    await vi.advanceTimersByTimeAsync(SEARCH_DEADLINE_MS);
    const r = await pending;
    expect(r.ok).toBe(false);
    expect(r.message).toBe(
      'Web search failed. Bing News, DuckDuckGo did not answer within 8 seconds',
    );
  });
});

describe('normalizeInstance', () => {
  it('accepts bare hosts, extra slashes and a copied /search URL', () => {
    expect(normalizeInstance('searx.example.org')).toBe('https://searx.example.org');
    expect(normalizeInstance(' https://searx.example.org/ ')).toBe('https://searx.example.org');
    expect(normalizeInstance('https://searx.example.org/search')).toBe('https://searx.example.org');
    expect(normalizeInstance('http://192.168.1.9:8080/searxng/')).toBe('http://192.168.1.9:8080/searxng');
  });

  it('rejects blank and non-http values', () => {
    expect(normalizeInstance('')).toBe('');
    expect(normalizeInstance('   ')).toBe('');
    expect(normalizeInstance('ftp://searx.example.org')).toBe('');
  });
});
