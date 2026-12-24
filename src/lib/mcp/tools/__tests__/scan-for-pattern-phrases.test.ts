/** @jest-environment node */
/**
 * Many phrases in one call, with an answer for each (docs/tasks/92). A real
 * LanceDB table. Every passage is SYNTHETIC.
 */

let mockDbPath = '';
jest.mock('@/lib/profiles', () => ({ lancedbPath: () => mockDbPath }));

import { clearCorpusDenominatorCache } from '../../corpus-denominator';
import { ScanForPatternTool } from '../scan-for-pattern';
import { CONFIG } from './discovery-harness';
import { makeRealStore, type RealStore } from './real-store-harness';

const CLAIM = /proven|exhaustive over/i;

let real: RealStore;
const setUp = async (texts: string[]) => {
  clearCorpusDenominatorCache();
  real = await makeRealStore(texts);
  mockDbPath = real.dbPath;
};
afterEach(async () => {
  jest.restoreAllMocks();
  await real?.cleanup();
});

const scan = async (params: any, overlay = {}): Promise<any> =>
  new ScanForPatternTool().execute(params, real.context(overlay), CONFIG);
const ask = async (params: any, overlay = {}) => {
  const res = await scan(params, overlay);
  expect(res.error).toBeUndefined();
  const byPhrase = Object.fromEntries(res.data.phrases.map((p: any) => [p.phrase, p]));
  return { ...res.data, byPhrase, said: res.data.warnings.join(' ') };
};

describe('an answer for each phrase', () => {
  it('names every phrase that a row holds', async () => {
    await setUp(['The copper lantern fell by the tin roof.', 'A quartz vein.']);
    const res = await ask({ patterns: ['tin roof', 'copper lantern', 'fell by'] });
    expect(res.results).toHaveLength(1);
    expect(res.results[0].matches).toEqual([
      { phrase: 'tin roof', match: 'tin roof', matchIn: 'page' },
      { phrase: 'copper lantern', match: 'copper lantern', matchIn: 'page' },
      { phrase: 'fell by', match: 'fell by', matchIn: 'page' },
    ]);
    expect(res.results[0]).toMatchObject({ match: 'tin roof', matchIn: 'page', citationShort: expect.any(String) });
  });

  it('leaves out a row of another case that got past the filter', async () => {
    await setUp(['The copper lantern fell.']);
    await real.add(['The copper lantern was sold.'], { documentId: 'doc-2', caseId: 'case-2' });
    const snapshot = (await real.store.snapshot?.()) ?? real.store;
    const everyCase = new Proxy(snapshot, {
      get: (store: any, name) => name === 'scanTextColumn'
        ? (o: any) => store.scanTextColumn({ ...o, filter: undefined })
        : name === 'snapshot' ? undefined : typeof store[name] === 'function' ? store[name].bind(store) : store[name],
    });
    const res = await ask({ patterns: ['copper lantern'], caseId: 'case-1' }, { vectorStore: everyCase });
    expect(res.phrases[0]).toMatchObject({ count: 1 });
    expect(res.results).toHaveLength(1);
    expect(res.said).toMatch(/1 rows were outside the scope/);
  });

  it('names a short phrase inside a longer one', async () => {
    await setUp(['So the copper lantern fell.']);
    const res = await ask({ patterns: ['copper lantern', 'the copper lantern fell'] });
    expect(res.phrases.map((p: any) => p.status)).toEqual(['found', 'found']);
    expect(res.results[0].matches).toHaveLength(2);
  });

  it('does not let a common phrase hide a rare one', async () => {
    await setUp([...Array.from({ length: 30 }, () => 'The common bell.'), 'The rare lantern.']);
    const res = await ask({ patterns: ['common bell', 'rare lantern', 'silver spoon'], perPatternLimit: 5 });
    expect(res.byPhrase['common bell']).toMatchObject({ status: 'found', count: 30, more: true });
    expect(res.byPhrase['common bell'].chunkIds).toHaveLength(5);
    expect(res.byPhrase['rare lantern']).toMatchObject({ status: 'found', count: 1 });
    expect(res.byPhrase['rare lantern'].more).toBeUndefined();
    expect(res.byPhrase['silver spoon']).toMatchObject({ status: 'absent-over-index', count: 0, chunkIds: [] });
    expect(res.results).toHaveLength(6);
    expect(res.scanned).toBe(31);
    expect(res.said).toMatch(/absent-over-index.*proven absent from all 31 indexed chunks/);
  });

  it('reads each phrase as plain text', async () => {
    await setUp(['He paid $500 (net). Did he go? A+ [sic]', 'He paid 1500 net.', 'Wait abc for it.']);
    const phrases = ['$500 (net)', 'Did he go?', 'A+ [sic]', 'he.paid', 'Wait … for'];
    const res = await ask({ patterns: phrases });
    expect(phrases.map((p) => res.byPhrase[p].count)).toEqual([1, 1, 1, 0, 0]);
  });

  it('matches over a line number, a line end in the phrase, and curly quotes', async () => {
    await setUp(['It was the witness\n14  who said it\'s done.']);
    const res = await ask({ patterns: ['the witness who said', 'who said\n  it’s done'] });
    expect(res.phrases.map((p: any) => p.status)).toEqual(['found', 'found']);
    expect(res.said).toMatch(/spans a printed transcript line number/);
  });

  it('does not count a phrase that is only in the added line', async () => {
    await setUp(['[Case: Synthetic | Summary: a silver spoon]\n\nThe lantern fell.']);
    const res = await ask({ patterns: ['silver spoon', 'lantern'] });
    expect(res.byPhrase['silver spoon']).toMatchObject({ status: 'absent-over-index', count: 0, contextOnly: 1 });
    expect(res.byPhrase.lantern).toMatchObject({ status: 'found', count: 1 });
    expect(res.said).toMatch(/not on the page/);
  });
});

describe('no absence without a complete scan', () => {
  it('says not-reached when the clock runs out', async () => {
    await setUp(['The lantern fell.']);
    const row = (await real.store.scanTextColumn({ limit: 1 }))[0];
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const slow = {
      scanTextColumn: async ({ limit }: any) => {
        now += 6_000;
        return Array.from({ length: limit }, (_, i) => ({ ...row, chunkId: `c${now}-${i}` }));
      },
    };
    const res = await ask({ patterns: ['lantern', 'silver spoon'] }, { vectorStore: slow });
    expect(res.byPhrase['silver spoon'].status).toBe('not-reached');
    expect(res.byPhrase.lantern).toMatchObject({ status: 'found', count: 2000, countIsMinimum: true, more: true });
    expect(res.truncated).toBe(true);
    expect(res.said).not.toMatch(CLAIM);
  });

  it('says not-reached when the scan read fewer chunks than the index holds', async () => {
    await setUp(['The lantern fell.', 'A tin roof.']);
    const short = { scanTextColumn: async () => (await real.store.scanTextColumn({ limit: 1 })) };
    const res = await ask({ patterns: ['silver spoon'] }, { vectorStore: short });
    expect(res.byPhrase['silver spoon'].status).toBe('not-reached');
    expect(res.said).toContain('1 chunks were not read');
    expect(res.said).not.toMatch(/proven absent/);
  });

  it('says not-reached for a page with no text', async () => {
    await setUp(['The lantern fell.']);
    const res = await ask({ patterns: ['lantern'], whereClauses: ['page_number = 900'] });
    expect(res.byPhrase.lantern.status).toBe('not-reached');
    expect(res.said).toMatch(/Nothing was searched/);
    expect(res.said).not.toMatch(CLAIM);
  });

  it.each([
    ['patterns', { patterns: ['lantern'] }],
    ['pattern', { pattern: '[l]antern' }],
  ])('claims nothing with %s when the index holds no chunk in scope', async (_name, params) => {
    await setUp(['The lantern fell.']);
    const empty = { scanTextColumn: async () => [] };
    const res = await scan(params, { vectorStore: empty });
    const said = res.data.warnings.join(' ');
    expect(res.data.phrases?.[0].status ?? 'not-reached').toBe('not-reached');
    expect(said).toMatch(/not (an absence|proof of absence)/);
    expect(said).not.toMatch(CLAIM);
  });

  it('claims nothing when nothing was read and the size of the index is not known', async () => {
    await setUp(['The lantern fell.']);
    const empty = { scanTextColumn: async () => [] };
    const database = { ...real.context().database, document: { groupBy: async () => { throw new Error('no'); } } };
    const res = await ask({ patterns: ['lantern'] }, { vectorStore: empty, database });
    expect(res.byPhrase.lantern.status).toBe('not-reached');
    expect(res.said).toMatch(/Nothing was searched/);
    expect(res.said).not.toMatch(CLAIM);
  });

  it('claims an absence for the filter only', async () => {
    await setUp(['The lantern fell.', 'A tin roof.', 'A quartz vein.']);
    const res = await ask({ patterns: ['lantern'], whereClauses: ['page_number > 1'] });
    expect(res.byPhrase.lantern.status).toBe('absent-over-index');
    expect(res.said).toMatch(/proven absent from those 2 chunks only/);
  });
});

describe('parameters', () => {
  beforeEach(() => setUp(['The lantern fell.']));

  it.each([
    ['neither', {}, /pattern/],
    ['both', { pattern: 'a', patterns: ['b'] }, /not both/],
    ['an empty list', { patterns: [] }, /patterns/],
    ['a blank phrase', { patterns: ['lantern', ' '] }, /patterns\[1\]/],
    ['a phrase with no letters left', { patterns: ['\u0301'] }, /patterns\[0\]/],
    ['too many phrases', { patterns: Array.from({ length: 51 }, (_, i) => `p${i}`) }, /50/],
    ['limit', { patterns: ['a'], limit: 5 }, /perPatternLimit/],
    ['a cursor', { patterns: ['a'], cursor: 'x' }, /cursor/],
    ['mode', { patterns: ['a'], mode: 'keyword' }, /mode/],
    ['perPatternLimit with pattern', { pattern: 'a', perPatternLimit: 2 }, /patterns/],
    ['perPatternLimit 0', { patterns: ['a'], perPatternLimit: 0 }, /perPatternLimit/],
    ['a part of a row', { patterns: ['a'], perPatternLimit: 1.5 }, /perPatternLimit/],
  ])('refuses %s', async (_name, params, message) => {
    const res = await scan(params);
    expect(res.errorCode).toBe('INVALID_PARAMS');
    expect(res.error).toMatch(message);
  });

  it('leaves a call with pattern as it was', async () => {
    const res = await scan({ pattern: '\\blantern\\b' });
    expect(res.data.results[0].match).toBe('lantern');
    expect(res.data.results[0]).not.toHaveProperty('matches');
    expect(res.data).not.toHaveProperty('phrases');
  });
});

describe('plain text sent as a regex', () => {
  beforeEach(() => setUp(['The lantern fell.']));

  it.each(['$500 (net)', 'paid (net) today', 'did he go?', 'an A+ rating', 'one + two'])(
    'warns for %s', async (pattern) => {
      expect((await scan({ pattern })).data.warnings.join(' ')).toMatch(/plain text.*`patterns`/);
    });

  it.each([
    '\\$500 \\(net\\)', '[$]500', 'agreements? of', '\\b(lantern|bell)\\b', '(MR\\.|MS\\.) \\w+', 'fell$',
    '\\d+ (?:tin|copper) roofs?', '[l]antern', 'the lantern', '(fell$|rose)',
  ])('does not warn for %s', async (pattern) => {
    expect((await scan({ pattern })).data.warnings.join(' ')).not.toMatch(/plain text/);
  });
});
