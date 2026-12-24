/** @jest-environment node */
/**
 * "Proven absent" is never said for text that is in the index
 * (docs/tasks/86-false-proven-absence.md).
 *
 * These tests use a real, fully indexed LanceDB table. A double cannot show
 * what the tokenizer does to a word.
 *
 * Every passage is SYNTHETIC (CLAUDE.md § Privacy).
 */

let mockDbPath = '';
jest.mock('@/lib/profiles', () => ({ lancedbPath: () => mockDbPath }));

import { MatchQuery } from '../../../vector/vector-store';
import { clearCorpusDenominatorCache } from '../../corpus-denominator';
import { isReachableKeyword } from '../scan-for-pattern';
import { makeRealStore, type RealStore } from './real-store-harness';

const PROVEN = /proven|exhaustive over/i;
const FILLER = ['The clerk entered the order.', 'Counsel appeared by phone.'];

let real: RealStore;
const setUp = async (texts: string[]) => {
  real = await makeRealStore([...FILLER, ...texts]);
  mockDbPath = real.dbPath;
  clearCorpusDenominatorCache();
};
afterEach(() => real.cleanup());

const matches = (res: any) => res.results.map((r: any) => r.match).sort();

describe('a word inside a longer token', () => {
  it.each([
    ['lantern|quartz', 'The lanternlight went out.'],
    ['\\blantern|\\bquartz\\b', 'The lanternlight went out.'],
    ['lantern\\b|\\bquartz\\b', 'It was thelantern that fell.'],
  ])('%s: no proof of absence, and the branch is named', async (pattern, text) => {
    await setUp([text]);
    const res = await real.scan({ pattern });
    const said = res.warnings.join(' ');
    expect(said).not.toMatch(PROVEN);
    expect(said).toContain(`"${pattern.split('|')[0]}"`);
  });

  it('names the branch when the answer has rows too', async () => {
    await setUp(['The lanternlight went out.', 'A quartz vein.']);
    const res = await real.scan({ pattern: 'lantern|\\bquartz\\b' });
    expect(matches(res)).toEqual(['quartz']);
    expect(res.warnings.join(' ')).toContain('"lantern"');
    expect(res.warnings.join(' ')).not.toContain('"\\bquartz\\b"');
  });

  it('says so for a plain word', async () => {
    await setUp(['The lanternlight went out.', 'A lantern fell.']);
    const res = await real.scan({ pattern: 'lantern' });
    expect(res.results).toHaveLength(1);
    expect(res.warnings.join(' ')).toContain('"lantern"');
  });
});

describe('a branch that looks bounded and is not', () => {
  it.each([
    ['an optional group', '(\\blantern\\b)?quartzite', 'The quartzite wall.'],
    ['an optional space', '\\blant\\s*ern\\b', 'The lantern fell.'],
    ['a negative look-ahead', 'quartz(?! lantern )ite', 'The quartzite wall.'],
  ])('%s', async (_name, pattern, text) => {
    await setUp([text]);
    const res = await real.scan({ pattern });
    if (res.results.length === 0) expect(res.warnings.join(' ')).not.toMatch(PROVEN);
    else expect(res.results).toHaveLength(1);
  });

  it('a name with a diacritic is searched as the index stores it', async () => {
    await setUp(['José García signed.', 'Ana López signed.']);
    const res = await real.scan({ pattern: '\\bGarcía\\b|\\bLópez\\b' });
    expect(matches(res)).toEqual(['García', 'López']);
  });
});

describe('a word the index drops', () => {
  it('finds a word whose stem is a stopword', async () => {
    await setUp(['She was willing to sign.']);
    const res = await real.scan({ pattern: '\\bwilling\\b|\\bzircon\\b' });
    expect(matches(res)).toEqual(['willing']);
  });

  it('finds both rows of an alternation', async () => {
    await setUp(['Two wills were filed.', 'A quartz vein.']);
    const res = await real.scan({ pattern: '\\bwills\\b|\\bquartz\\b' });
    expect(matches(res)).toEqual(['quartz', 'wills']);
  });

  it('finds a word that is too long for the index', async () => {
    const long = 'x'.repeat(45);
    await setUp([`The code ${long} was printed.`]);
    const res = await real.scan({ pattern: `\\b${long}\\b|\\bzircon\\b` });
    expect(matches(res)).toEqual([long]);
  });

  /** Asks the index itself, so the rule cannot drift from the tokenizer. */
  it('flags every form of a stopword that the index cannot find', async () => {
    const stopwords = 'an and are as at be but by for if in into is it no not of on or such that the their then there these they this to was will with'.split(' ');
    const endings = ['', 's', 'es', 'ed', 'ing', 'ings', 'ful', 'fully', 'fulness', 'ly', 'ness', 'edly', 'ingly', 'ingness'];
    const words = new Set(['x'.repeat(39), 'x'.repeat(40), 'only', 'inning', 'noted', 'note', 'thing', 'fore', 'toes', 'bees']);
    for (const s of stopwords) {
      for (const e of endings) words.add(s + e).add(s + s[s.length - 1] + e);
    }
    await setUp([...words]);

    const missed: string[] = [];
    for (const word of words) {
      const hits = await real.store.search({ ftsQuery: new MatchQuery(word, 'text'), limit: 1000 });
      const found = hits.some((h) => h.text === word);
      if (!found && word.length >= 3 && isReachableKeyword(word)) missed.push(word);
    }
    expect(missed).toEqual([]);
  });

  it('keeps ordinary words on the keyword path', () => {
    for (const w of ['only', 'inning', 'noted', 'note', 'notes', 'thing', 'things', 'fore', 'one', 'seed', 'single', 'bees', 'forest', 'without', 'x'.repeat(39)]) {
      expect([w, isReachableKeyword(w)]).toEqual([w, true]);
    }
  });
});

describe('what must stay', () => {
  it('proves an absence for ordinary words with \\b on both sides, with no full scan', async () => {
    await setUp(['A quartz vein.']);
    for (const pattern of ['\\blantern\\b|\\bzircon\\b', '(\\blantern\\b|\\bzircon\\b)', '\\bred lantern\\b|\\bzircon mine\\b']) {
      const res = await real.scan({ pattern });
      expect(res.strategy).toBe('fts+regex');
      expect(res.results).toHaveLength(0);
      expect(res.warnings.join(' ')).toMatch(PROVEN);
    }
  });

  it('gives no warning for a complete answer', async () => {
    await setUp(['A quartz vein.']);
    const res = await real.scan({ pattern: '\\bquartz\\b|\\bzircon\\b' });
    expect(res.results).toHaveLength(1);
    expect(res.warnings).toEqual([]);
  });
});
