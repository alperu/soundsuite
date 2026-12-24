/** @jest-environment node */
/**
 * `ocrTolerant` (docs/tasks/99): a plain phrase that forgives what OCR and a
 * transcript layout do to spacing. Every passage is SYNTHETIC.
 */

import { ScanForPatternTool } from '../scan-for-pattern';
import { makeRealStore, type RealStore } from './real-store-harness';

const CONTEXT = '[Case: Roe | Summary: a silver , bell]\n\n';
const TEXTS = [
  CONTEXT + 'We read the order , dated in May.',
  '11  he saw alpha\n12  Q. beta was next',
  'the bank fore-\nclosed on the barn',
  'a well- known painter',
  'he entered thecourt at noon',
  'We read the order, dated in June.',
  'a hid\u00ADden door',
  '4  was it gamma\n5  A delta it was',
];

let real: RealStore;
beforeAll(async () => { real = await makeRealStore(TEXTS); }, 60_000);
afterAll(() => real.cleanup());

const FORMS: Array<[string, string, number]> = [
  ['a speaker label after a line number', 'alpha beta', 2],
  ['a speaker label with no full stop', 'gamma delta', 8],
  ['a word split at a line end', 'foreclosed on the barn', 3],
  ['a hyphen, then a space', 'well-known painter', 4],
  ['a hidden character', 'hidden door', 7],
];

describe('ocrTolerant', () => {
  it.each(FORMS)('finds %s, and marks it', async (_name, phrase, page) => {
    const one = await real.scan({ pattern: phrase, ocrTolerant: true });
    expect(one.strategy).toBe('full-scan');
    expect(one.results).toEqual([expect.objectContaining({ page, matchKind: 'tolerant', matchIn: 'page' })]);
    expect(TEXTS[page - 1]).toContain(one.results[0].match); // raw text
    expect(one.warnings.join(' ')).toMatch(/does not prove the exact words.*two speakers/);

    const many = await real.scan({ patterns: [phrase], ocrTolerant: true });
    expect(many.phrases[0]).toMatchObject({ status: 'found', count: 1, tolerantCount: 1 });
    expect(many.results[0].matches[0]).toMatchObject({ phrase, matchKind: 'tolerant' });
    expect(many.warnings.join(' ')).toMatch(/does not prove the exact words/);
    expect(many.warnings.join(' ')).not.toMatch(/spans a printed transcript line number/);
  });

  it.each(FORMS)('without it, does not find %s', async (_name, phrase) => {
    const { results, phrases } = await real.scan({ patterns: [phrase] });
    expect(results).toEqual([]);
    expect(phrases[0]).toMatchObject({ status: 'absent-over-index', count: 0 });
    expect(phrases[0]).not.toHaveProperty('tolerantCount');
  });

  it('gives the exact rows first, and tells them apart', async () => {
    const phrase = 'the order, dated';
    const { results, phrases } = await real.scan({ patterns: [phrase], perPatternLimit: 1, ocrTolerant: true });
    expect(results.map((r: any) => [r.page, r.matchKind])).toEqual([[6, 'exact']]);
    expect(phrases[0]).toMatchObject({ count: 2, tolerantCount: 1, more: true, chunkIds: [results[0].chunkId] });

    const all = await real.scan({ pattern: phrase, ocrTolerant: true, fields: ['page'] });
    expect(all.results).toEqual([
      { page: 1, matchIn: 'page', matchKind: 'tolerant' },
      { page: 6, matchIn: 'page', matchKind: 'exact' },
    ]);
    const off = await real.scan({ patterns: [phrase] });
    expect(off.results).toHaveLength(1);
    expect(off.results[0]).not.toHaveProperty('matchKind');
    expect(off.results[0].matches[0]).not.toHaveProperty('matchKind');
  });

  it.each([true, false])('keeps a separator between two words (ocrTolerant: %s)', async (ocrTolerant) => {
    expect((await real.scan({ patterns: ['entered the court'], ocrTolerant })).phrases[0].count).toBe(0);
    expect((await real.scan({ pattern: 'entered the court', ocrTolerant })).results).toEqual([]);
  });

  it('does not count the added line as the page', async () => {
    const { phrases, results } = await real.scan({ patterns: ['a silver, bell'], ocrTolerant: true });
    expect(results).toEqual([]);
    expect(phrases[0]).toMatchObject({ count: 0, tolerantCount: 0, contextOnly: 1 });
  });

  it('lists the rules on a zero, for both forms', async () => {
    for (const params of [{ pattern: 'purple anvil' }, { patterns: ['purple anvil', 'alpha beta'] }]) {
      const { warnings } = await real.scan({ ...params, ocrTolerant: true });
      const said = warnings.join(' ');
      expect(said).toMatch(/rules tried: .*punctuation.*label.*hyphen.*hidden/);
      expect(said).toMatch(/proven absent/);
    }
    expect((await real.scan({ patterns: ['purple anvil'] })).warnings.join(' ')).not.toMatch(/rules tried/);
  });

  it('pages through the rows, and refuses a cursor from the other mode', async () => {
    const query = { pattern: 'the order, dated', limit: 1 };
    const first = await real.scan({ ...query, ocrTolerant: true });
    expect(first.results).toHaveLength(1);
    const second = await real.scan({ ...query, ocrTolerant: true, cursor: first.nextCursor });
    expect([first, second].map((r) => r.results[0].page)).toEqual([1, 6]);
    await expect(real.scan({ ...query, cursor: first.nextCursor })).rejects.toThrow(/cursor/);
  });

  it.each([
    [{ pattern: 'the order\\s+dated' }, /plain text.*patterns/],
    [{ pattern: 'the order', mode: 'keyword' as const }, /mode/],
    [{ patterns: ['the order'], linePermissive: false }, /linePermissive/],
  ])('refuses %j', (params, message) => {
    expect(() => new ScanForPatternTool().validateParams({ ...params, ocrTolerant: true })).toThrow(message);
    expect(() => new ScanForPatternTool().validateParams(params)).not.toThrow();
  });
});
