import { describe, expect, it } from 'vitest';
import { needsLiveSearch, searchQuery, wantsFreshSearch } from '../liveQuestion';

describe('needsLiveSearch', () => {
  it('searches questions whose answer changes day to day', () => {
    for (const q of [
      "what's the news today?",
      'world news',
      'breaking news',
      'what is the weather in London',
      'how much is bitcoin',
      'latest headlines',
      'latest news',
      "what's the latest on the election",
      'latest scores',
      'what were the election results',
    ]) {
      expect(needsLiveSearch(q), q).toBe(true);
    }
  });

  it("searches 'what is happening now' phrasings", () => {
    for (const q of [
      "give me today's top stories",
      "what's going on in the world",
      'any big events lately',
      'what happened in the world today',
      'what have I missed recently',
      'anything new today',
      'top stories',
    ]) {
      expect(needsLiveSearch(q), q).toBe(true);
    }
  });

  it('leaves questions training data covers alone', () => {
    for (const q of [
      'what is the capital of France',
      'explain quicksort',
      'how do I reverse a list in Python',
      'write me a story about a dragon',
      'why is the sky blue',
      'who invented the telephone',
      'summarise this document',
      "what's the latest version of Node",
      'latest Node LTS version',
      'what is the latest release of Python',
      'what are the breaking changes in React 19',
      'what changed in the latest React release',
      'write a sales forecast for next quarter',
    ]) {
      expect(needsLiveSearch(q), q).toBe(false);
    }
  });

  it('does not search the user own data or a greeting', () => {
    for (const q of ['what events do I have this week', 'what is on my calendar today', 'how are things today', 'add an event for today']) {
      expect(needsLiveSearch(q), q).toBe(false);
    }
  });

  it('treats an empty question as nothing to search', () => {
    expect(needsLiveSearch('')).toBe(false);
    expect(needsLiveSearch('   ')).toBe(false);
  });
});

describe('searchQuery', () => {
  it('drops the lead-in that makes a poor query', () => {
    expect(searchQuery("what's the news today?")).toBe('news today');
    expect(searchQuery("give me today's top stories")).toBe("today's top stories");
    expect(searchQuery('show me the weather in Paris')).toBe('weather in Paris');
    expect(searchQuery('any big events lately')).toBe('big events lately');
  });

  it('keeps a question that has no lead-in', () => {
    expect(searchQuery('bitcoin price')).toBe('bitcoin price');
  });

  it('leaves the re-ask wording out of the query', () => {
    expect(searchQuery("what's the news again?")).toBe('news');
    expect(searchQuery("give me today's top stories once more")).toBe("today's top stories");
  });
});

describe('wantsFreshSearch', () => {
  it('sees a request to do the search again', () => {
    for (const q of [
      "what's the news again?",
      'check the headlines again',
      'refresh the scores',
      'recheck the weather in London',
      'show me the prices once more',
    ]) {
      expect(wantsFreshSearch(q), q).toBe(true);
    }
  });

  it('takes an ordinary question as fine with the saved answer', () => {
    for (const q of ["what's the news today?", 'bitcoin price', 'latest headlines']) {
      expect(wantsFreshSearch(q), q).toBe(false);
    }
  });

  it('does not treat the word research as a re-ask', () => {
    expect(wantsFreshSearch('research on vaccines')).toBe(false);
  });
});
