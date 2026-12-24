/** @jest-environment node */
/**
 * The transcript lines of a match (docs/tasks/98, items 2 and 3). A wrong line is
 * worse than no line. Every passage is SYNTHETIC.
 */

import { linesOfMatch } from '../../../citations/line-number-detector';
import { makeRealStore, type RealStore } from './real-store-harness';

const page = (words: Record<number, string>, from = 1, to = 25) =>
  Array.from({ length: to - from + 1 }, (_, i) => `${from + i}  ${words[from + i] ?? 'some words'}`).join('\n');
const RR = { filingType: "Reporter's Record", volumeNumber: 2 };

describe('linesOfMatch', () => {
  const lines = (text: string, words: string) => {
    const start = text.indexOf(words);
    expect(start).toBeGreaterThanOrEqual(0);
    return linesOfMatch(text, start, start + words.length);
  };

  it('reads the printed numbers around the match', () => {
    const text = page({ 10: 'the lantern fell', 11: 'from the tin roof' });
    expect(lines(text, 'the lantern fell\n11  from the tin roof')).toEqual({ first: 10, last: 11 });
    expect(lines(text, 'tin roof')).toEqual({ first: 11, last: 11 });
  });

  it('counts a match that starts with the number, or ends with a line end', () => {
    const text = page({ 10: 'the lantern fell' });
    expect(lines(text, '10  the lantern')).toEqual({ first: 10, last: 10 });
    expect(lines(text, 'the lantern fell\n')).toEqual({ first: 10, last: 10 });
  });

  it.each([
    ['there are no numbers', 'the lantern fell. Then the lantern fell.', 'the lantern'],
    ['there are too few numbers', page({ 10: 'the lantern fell' }, 9, 12), 'the lantern'],
    ['the page number stands above', `7\nthe lantern fell\n${page({}, 1, 8)}`, 'the lantern'],
    ['the line has no number of its own', `${page({}, 1, 8)}\nthe lantern fell`, 'the lantern'],
    ['the numbers stand in a column before the text', `${[1, 2, 3, 4, 5, 6].join('\n')}\nthe lantern fell`, 'the lantern'],
    ['each number stands on a line of its own', [1, 2, 3, 4, 5, 6].map((n) => `${n}\nthe lantern ${n}`).join('\n'), 'lantern 4'],
    ['the number is a word of the text', `${page({}, 1, 11)}\n12 lanterns fell\n${page({}, 12, 20)}`, 'lanterns fell'],
  ])('gives no line when %s', (_name, text, words) => {
    expect(lines(text, words)).toBeNull();
  });
});

describe('scan_for_pattern', () => {
  let real: RealStore;
  beforeAll(async () => {
    real = await makeRealStore();
    const context = '[Case: Roe | Summary: a lamp]\n\n';
    await real.add([context + page({ 10: 'the lantern fell', 11: 'from the tin roof', 20: 'a copper kettle' })], { page: 7, metadata: RR });
    await real.add(['The violet door. Then the violet door again.'], { page: 8, metadata: RR });
    await real.add([page({ 3: 'the green gate' })], { page: 9, metadata: { filingType: 'Motion' } });
  }, 60_000);
  afterAll(() => real.cleanup());

  it('gives the lines of the match, not of the chunk', async () => {
    const { results: [row] } = await real.scan({ pattern: 'lantern fell from the tin' });
    expect(row).toMatchObject({ matchLineStart: 10, matchLineEnd: 11, lineBasis: 'printed-numbers' });
  });

  it('gives each phrase its own lines', async () => {
    const { results: [row] } = await real.scan({ patterns: ['copper kettle', 'tin roof'] });
    expect(row).toMatchObject({ matchLineStart: 20, matchLineEnd: 20 });
    expect(row.matches.map((m: any) => [m.phrase, m.matchLineStart])).toEqual([['copper kettle', 20], ['tin roof', 11]]);
  });

  it.each([
    ['a page with no printed numbers', 'the violet door'],
    ['a numbered page of a filing that is not a transcript', 'the green gate'],
    ['a match in the line that the indexer added', 'a lamp'],
  ])('leaves the fields out for %s', async (_name, phrase) => {
    // An MCP call: it reads every chunk while the keyword index is behind.
    const { results } = await real.scan({ pattern: phrase }, { sessionId: 's-1' });
    expect(results).toHaveLength(1);
    for (const key of ['matchLineStart', 'matchLineEnd', 'lineBasis']) expect(results[0]).not.toHaveProperty(key);
  });

  it('does not change the citation, and `fields` can name the lines', async () => {
    const { results: [all] } = await real.scan({ pattern: 'copper kettle' });
    const { results: [some] } = await real.scan({ pattern: 'copper kettle', fields: ['page', 'matchLineStart', 'citation'] });
    expect(some).toEqual({ page: 7, matchLineStart: 20, matchIn: 'page', citation: all.citation });
    expect(all.citation).not.toContain('20:20');
  });
});
