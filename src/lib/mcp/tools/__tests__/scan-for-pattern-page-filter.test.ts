/** @jest-environment node */
/**
 * Ask about one page, and get an honest zero (docs/tasks/89). A real LanceDB
 * table. Every passage is SYNTHETIC.
 */

let mockDbPath = '';
jest.mock('@/lib/profiles', () => ({ lancedbPath: () => mockDbPath }));

import { clearCorpusDenominatorCache } from '../../corpus-denominator';
import { ScanForPatternTool } from '../scan-for-pattern';
import { CONFIG } from './discovery-harness';
import { makeRealStore, type RealStore } from './real-store-harness';

const CLAIM = /proven|exhaustive over/i;
/** One pattern for each path. Both words are absent from page 4. */
const PATHS = [['keyword search', '\\blantern\\b'], ['full scan', '[l]antern']] as const;

let real: RealStore;
beforeEach(async () => {
  clearCorpusDenominatorCache();
  real = await makeRealStore();
  mockDbPath = real.dbPath;
  const add = (documentId: string, caseId: string, page: number, texts: string[]) =>
    real.add(texts, { documentId, caseId, page });
  await add('doc-a', 'case-a', 2, ['The lantern fell.']);
  await add('doc-a', 'case-a', 3, ['The lantern rose.', 'A tin roof.']);
  await add('doc-a', 'case-a', 4, ['A copper mine.', 'A quartz vein.', 'A brass bell.']);
  await add('doc-b', 'case-b', 3, ['The lantern broke.']);
  await real.store.optimizeIndex();
});
afterEach(() => real.cleanup());

const CASE_OF: Record<string, string> = { 'doc-a': 'case-a', 'doc-b': 'case-b' };
const scan = async (params: any): Promise<any> => {
  const context: any = real.context();
  context.database.document.findUnique = jest.fn(async ({ where }: any) =>
    (CASE_OF[where.id] ? { caseId: CASE_OF[where.id], fileName: 'motion.pdf', filing: null, case: null } : null));
  return new ScanForPatternTool().execute({ limit: 50, ...params }, context, CONFIG);
};
const pagesOf = (res: any) => {
  expect(res.error).toBeUndefined();
  return res.data.results.map((r: any) => `${r.documentId}:${r.page}`).sort();
};
const said = (res: any): string => res.data.warnings.join(' ');

describe.each(PATHS)('%s', (_name, pattern) => {
  it('reads only the pages of that document', async () => {
    expect(pagesOf(await scan({ pattern, documentId: 'doc-a', pages: [3] }))).toEqual(['doc-a:3']);
    expect(pagesOf(await scan({ pattern, documentId: 'doc-a', pages: [4, 3, 2] }))).toEqual(['doc-a:2', 'doc-a:3']);
    expect(pagesOf(await scan({ pattern, documentId: 'doc-b' }))).toEqual(['doc-b:3']);
  });

  it('gives the same rows for a page filter in whereClauses', async () => {
    for (const page of ['page_number = 3', 'page_number IN (3)', 'page_number BETWEEN 3 AND 3']) {
      const res = await scan({ pattern, whereClauses: ["document_id = 'doc-a'", page] });
      expect(pagesOf(res)).toEqual(['doc-a:3']);
    }
  });

  it('claims an absence for the chunks of that page only', async () => {
    const res = await scan({ pattern, caseId: 'case-a', documentId: 'doc-a', pages: [4] });
    expect(res.data.results).toHaveLength(0);
    expect(said(res)).toMatch(/proven absent from those 3 chunks only/);
    expect(said(res)).toContain('page 4 of this document');
    expect(said(res)).not.toMatch(/chunks of this case|all 6|spanning/);
  });

  it('does the same for whereClauses', async () => {
    const res = await scan({ pattern, caseId: 'case-a', whereClauses: ['page_number = 4'] });
    expect(said(res)).toMatch(/proven absent from those 3 chunks only/);
    expect(said(res)).toContain('whereClauses');
    expect(said(res)).not.toMatch(/chunks of this case|spanning/);
  });

  it('says that nothing was searched when the page has no chunks', async () => {
    const res = await scan({ pattern, documentId: 'doc-a', pages: [900] });
    expect(said(res)).toContain('No indexed text for this document and page. Nothing was searched.');
    expect(said(res)).not.toMatch(CLAIM);
    expect(res.data).toMatchObject({ results: [], scanned: 0 });
    expect(res.data.nextCursor).toBeUndefined();
  });

  it('says that nothing was searched when whereClauses allow no chunk', async () => {
    const res = await scan({ pattern, whereClauses: ['page_number = 900'] });
    expect(said(res)).toMatch(/No indexed text .*Nothing was searched/);
    expect(said(res)).not.toMatch(CLAIM);
  });

  it('names a page with no text when other pages have some', async () => {
    const res = await scan({ pattern, documentId: 'doc-a', pages: [4, 900, 901] });
    expect(said(res)).toMatch(/Pages 900, 901 have no indexed text/);
    expect(said(res)).toMatch(/proven absent from those 3 chunks only/);
  });

  it('refuses a cursor from another page or document', async () => {
    const base = { pattern, limit: 1, documentId: 'doc-a', pages: [2, 3] };
    const first = await scan(base);
    const cursor = first.data.nextCursor;
    expect(cursor).toBeDefined();
    expect((await scan({ ...base, pages: [2, 4], cursor })).errorCode).toBe('INVALID_PARAMS');
    expect((await scan({ ...base, documentId: 'doc-b', cursor })).errorCode).toBe('INVALID_PARAMS');
    expect(pagesOf(await scan({ ...base, pages: [3, 2], cursor }))).toHaveLength(1);
  });
});

describe('parameters', () => {
  it.each([
    ['pages with no documentId', { pages: [3] }, /documentId/],
    ['an empty list', { documentId: 'doc-a', pages: [] }, /pages/],
    ['page 0', { documentId: 'doc-a', pages: [0] }, /pages/],
    ['half a page', { documentId: 'doc-a', pages: [2.5] }, /pages/],
    ['a long list', { documentId: 'doc-a', pages: Array.from({ length: 101 }, (_, i) => i + 1) }, /100/],
    ['a document that does not exist', { documentId: 'doc-x' }, /document not found/],
    ['a document of another case', { documentId: 'doc-b', caseId: 'case-a' }, /not in/],
  ])('refuses %s', async (_name, params, message) => {
    const res = await scan({ pattern: 'lantern', ...params });
    expect(res.errorCode).toBe('INVALID_PARAMS');
    expect(res.error).toMatch(message);
  });
});
