/** @jest-environment node */
/**
 * Ask for less of each row: `fields` and `snippetChars` (docs/tasks/31). A real
 * LanceDB table. Every passage is SYNTHETIC.
 */

let mockDbPath = '';
jest.mock('@/lib/profiles', () => ({ lancedbPath: () => mockDbPath }));

import { clearCorpusDenominatorCache } from '../../corpus-denominator';
import { ScanForPatternTool } from '../scan-for-pattern';
import { CONFIG } from './discovery-harness';
import { makeRealStore, type RealStore } from './real-store-harness';

const ADDED = '[Case: Roe v. Doe | Filing: Motion | Summary: The amber ledger was lost]\n\n';
const FILL = 'filler words go here '.repeat(60);

let real: RealStore;
const setUp = async (texts: string[]) => {
  clearCorpusDenominatorCache();
  real = await makeRealStore(texts);
  mockDbPath = real.dbPath;
};
afterEach(async () => { await real?.cleanup(); });

const scan = async (params: any): Promise<any> =>
  new ScanForPatternTool().execute(params, real.context(), CONFIG);
const ask = async (params: any) => {
  const res = await scan(params);
  expect(res.error).toBeUndefined();
  return res.data;
};

describe('fields', () => {
  it('returns 99 rows with no full text, and keeps what a caller must see', async () => {
    await setUp(Array.from({ length: 120 }, (_, i) =>
      i % 2 ? `${FILL} the copper lantern ${i}` : `${ADDED}${FILL} the copper lantern ${i}`));
    const params = { pattern: '[c]opper lantern', limit: 99 };
    const full = await ask(params);
    const less = await ask({ ...params, fields: ['document', 'page', 'match'] });

    expect(less.results).toHaveLength(99);
    for (const row of less.results) {
      expect(Object.keys(row).sort()).toEqual(['document', 'match', 'matchIn', 'page']);
    }
    expect(less.nextCursor).toBe(full.nextCursor);
    expect(less.nextCursor).toEqual(expect.any(String));
    const { results: _a, ...restFull } = full;
    const { results: _b, ...restLess } = less;
    expect(restLess).toEqual(restFull);
    expect(JSON.stringify(less).length).toBeLessThan(JSON.stringify(full).length / 5);
  });

  it('keeps matchIn on a row that matches only in the added line, and the warning', async () => {
    await setUp([`${ADDED}Nothing here.`]);
    const res = await ask({ pattern: '[a]mber ledger', fields: ['page'] });
    expect(res.results).toEqual([{ page: expect.any(Number), matchIn: 'context' }]);
    expect(res.warnings.join(' ')).toMatch(/not on the page/);
  });

  it('keeps the words that prove an absence', async () => {
    await setUp(['The lantern fell.']);
    const params = { pattern: '[s]ilver spoon' };
    expect(await ask({ ...params, fields: ['page'] })).toEqual(await ask(params));
  });

  it('gives the same citation as a full row', async () => {
    await setUp([`${FILL} the copper lantern`]);
    const [full] = (await ask({ pattern: 'copper lantern' })).results;
    const [less] = (await ask({ pattern: 'copper lantern', fields: ['citation', 'citationShort'] })).results;
    expect(less).toEqual({ citation: full.citation, citationShort: full.citationShort, matchIn: 'page' });
  });

  it('knows every field that a full row has', async () => {
    await setUp([`${ADDED}The copper lantern.`]);
    for (const params of [{ pattern: '[c]opper' }, { patterns: ['copper'] }]) {
      const full = await ask(params);
      expect(await ask({ ...params, fields: Object.keys(full.results[0]) })).toEqual(full);
    }
  });

  it('works with patterns', async () => {
    await setUp([`${FILL} the copper lantern`]);
    const res = await ask({ patterns: ['copper lantern', 'spoon'], fields: ['chunkId', 'matches'] });
    expect(Object.keys(res.results[0]).sort()).toEqual(['chunkId', 'matchIn', 'matches']);
    expect(res.phrases.map((p: any) => p.status)).toEqual(['found', 'absent-over-index']);
  });

  it('may change from one page to the next', async () => {
    await setUp(Array.from({ length: 4 }, () => 'The copper lantern.'));
    const first = await ask({ pattern: '[c]opper', limit: 2 });
    const next = await ask({ pattern: '[c]opper', limit: 2, cursor: first.nextCursor, fields: ['page'] });
    expect(next.results).toHaveLength(2);
    expect(next.results[0]).not.toHaveProperty('text');
  });
});

describe('snippetChars', () => {
  it('cuts the text around the match, from the page', async () => {
    await setUp([`${ADDED}${FILL}the copper lantern fell ${FILL}`]);
    const params = { pattern: '[c]opper lantern' };
    const [full] = (await ask(params)).results;
    const [cut] = (await ask({ ...params, snippetChars: 100 })).results;
    expect(cut.text.length).toBeLessThanOrEqual(100);
    expect(cut.text).toContain('the copper lantern fell');
    expect(full.text).toContain(cut.text);
    expect(cut.text).toMatch(/^(filler|words|go|here|the) .* (filler|words|go|here|fell)$/);
    const { text: _a, textCut, ...restCut } = cut;
    const { text: _b, ...restFull } = full;
    expect(textCut).toBe(true);
    expect(restCut).toEqual(restFull);
  });

  it('shows the hit, not an earlier look-alike', async () => {
    await setUp([`concatenate ${FILL}a cat sat ${FILL}`]);
    const [row] = (await ask({ pattern: '\\bcat\\b', snippetChars: 60 })).results;
    expect(row.text).toContain('a cat sat');
  });

  it('keeps a match that is longer than the limit, and marks no short text as cut', async () => {
    await setUp([`${FILL}`, 'A short lantern page.']);
    const [long] = (await ask({ pattern: '[f]iller words .{200}', snippetChars: 50 })).results;
    expect(long.text).toContain(long.match);
    const [short] = (await ask({ pattern: '[l]antern', snippetChars: 50 })).results;
    expect(short.text).toBe('A short lantern page.');
    expect(short).not.toHaveProperty('textCut');
  });

  it('shows page text when only the added line matches', async () => {
    await setUp([`${ADDED}The page begins here. ${FILL}`]);
    const [row] = (await ask({ pattern: '[a]mber ledger', snippetChars: 50 })).results;
    expect(row).toMatchObject({ matchIn: 'context', match: 'amber ledger', textCut: true });
    expect(row.text).toMatch(/^The page begins here\./);
  });

  it('works with patterns and fields, and keeps the cut mark', async () => {
    await setUp([`${FILL}the copper lantern fell ${FILL}`]);
    const [row] = (await ask({ patterns: ['copper lantern'], fields: ['text'], snippetChars: 80 })).results;
    expect(row).toEqual({ text: expect.stringContaining('copper lantern'), textCut: true, matchIn: 'page' });
  });
});

describe('parameters', () => {
  beforeEach(() => setUp(['The lantern fell.']));

  it.each([
    ['an unknown field', { fields: ['page', 'txet'] }, /"txet".*citationShort/],
    ['an empty list', { fields: [] }, /fields/],
    ['0 characters', { snippetChars: 0 }, /snippetChars/],
    ['a part of a character', { snippetChars: 60.5 }, /snippetChars/],
    ['snippetChars when text is left out', { fields: ['page'], snippetChars: 80 }, /text/],
  ])('refuses %s', async (_name, params, message) => {
    const res = await scan({ pattern: 'lantern', ...params });
    expect(res.errorCode).toBe('INVALID_PARAMS');
    expect(res.error).toMatch(message);
  });
});
