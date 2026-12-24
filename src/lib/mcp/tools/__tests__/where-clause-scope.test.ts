/** @jest-environment node */
/**
 * A filter clause must not leave the case or the draft status it is scoped to
 * (docs/tasks/88). A real LanceDB table. Every passage is SYNTHETIC.
 */

let mockDbPath = '';
jest.mock('@/lib/profiles', () => ({ lancedbPath: () => mockDbPath }));
jest.mock('../../../db/config', () => ({ getConfig: jest.fn().mockResolvedValue({}) }));
jest.mock('../../../search/reranker', () => ({
  rerank: jest.fn(async (_q: string, results: unknown[], topN: number) => results.slice(0, topN)),
}));
jest.mock('../../../chat/chat-vector-store', () => ({ getChatVectorStore: jest.fn() }));
jest.mock('@/lib/db/prisma', () => ({ prisma: {} }));

import { POST as chunkPreview } from '@/app/api/search/chunk-preview/route';
import { NextRequest } from 'next/server';
import { scopeToWhereClauses } from '../../../search/scope-filter';
import { clearCorpusDenominatorCache } from '../../corpus-denominator';
import { QueryCaseKnowledgeTool } from '../query-case-knowledge';
import { ScanForPatternTool } from '../scan-for-pattern';
import { CONFIG } from './discovery-harness';
import { makeRealStore, type RealStore } from './real-store-harness';

/** One pattern for each path: a keyword search, and a read of every row. */
const PATHS = [['keyword search', '\\blantern\\b'], ['full scan', '[l]antern']] as const;
const LEAK = "page_number = 3 OR case_id = 'case-b'";

let real: RealStore;
beforeEach(async () => {
  clearCorpusDenominatorCache();
  real = await makeRealStore();
  mockDbPath = real.dbPath;
  const rows = async (caseId: string, documentId: string, recordStatus?: string) => {
    for (const page of [2, 3, 4]) {
      await real.add([`The lantern of ${documentId} on page ${page}.`], {
        caseId, documentId, page,
        metadata: { recordStatus, volumeNumber: page, caseNumber: '3', documentType: 'motion' },
      });
    }
  };
  await rows('case-a', 'doc-a', 'filed');
  await rows('case-a', 'doc-draft', 'draft');
  await rows('case-b', 'doc-b', 'filed');
});
afterEach(() => real.cleanup());

const scan = (params: any, overlay = {}) =>
  new ScanForPatternTool().execute({ limit: 50, ...params }, real.context(overlay), CONFIG);
const ask = (params: any, overlay = {}) =>
  new QueryCaseKnowledgeTool().execute(
    { query: 'lantern', searchMode: 'keyword', limit: 50, ...params }, real.context(overlay), CONFIG,
  );
const rowsOf = (res: any): string[] => {
  expect(res.error).toBeUndefined();
  return res.data.results.map((r: any) => `${r.documentId}:${r.page ?? r.pageNumber}`).sort();
};
const BAD = [
  ['a bracket that closes the group', ['1=1)', 'page_number = 3']],
  ['brackets that match but close the group', ["1=1) OR (case_id = 'case-b'"]],
  ['an open bracket', ['(page_number = 3']],
  ['an open quote', ["case_id = 'case-b"]],
  ['a comment', ['page_number = 3 -- x']],
  ['a block comment', ['page_number = 3 /* x */']],
  ['a second statement', ['page_number = 3; x']],
] as const;

describe.each(PATHS)('scan_for_pattern, %s', (_name, pattern) => {
  it('stays in the case when a clause holds OR', async () => {
    const rows = rowsOf(await scan({ pattern, caseId: 'case-a', whereClauses: [LEAK] }));
    expect(rows).toEqual(['doc-a:3', 'doc-draft:3']);
  });

  // Two callers add the scope after the other clauses. The order must not matter.
  it('stays in a scope clause that comes last', async () => {
    const scope = scopeToWhereClauses({ caseIds: ['case-a'], filingIds: [] });
    const rows = rowsOf(await scan({ pattern, whereClauses: [LEAK, ...scope] }));
    expect(rows).toEqual(['doc-a:3', 'doc-draft:3']);
  });

  it.each(BAD)('refuses %s', async (_what, whereClauses) => {
    const res = await scan({ pattern, caseId: 'case-a', whereClauses });
    expect(res.errorCode).toBe('INVALID_PARAMS');
    expect(res.error).toContain('page_number');
  });

  it.each([
    ['an unknown column', 'page = 3'],
    ['a number in quotes', "page_number = '3'"],
    ['no SQL at all', 'page three please'],
  ])('names the columns for %s', async (_what, clause) => {
    const res = await scan({ pattern, whereClauses: [clause] });
    expect(res.errorCode).toBe('INVALID_PARAMS');
    expect(res.error).toMatch(/Columns: document_id, page_number/);
  });

  it.each([
    ["document_id = 'doc-a'", 3],
    ['page_number IN (2, 3)', 6],
    ['page_number BETWEEN 3 AND 4', 6],
    ["document_id LIKE 'doc-%a%'", 6],
    ["(document_id = 'doc-a' OR document_id = 'doc-b')", 6],
    ["document_id != 'a;b--c(/*'", 9],
    ["document_id != 'it''s (fine'", 9],
  ])('keeps an ordinary clause: %s', async (clause, count) => {
    expect(rowsOf(await scan({ pattern, whereClauses: [clause] }))).toHaveLength(count);
  });

  it('drops a row from another case, and says so', async () => {
    // A store that ignores the case, as a parser difference would.
    const leaky = {
      search: (q: any) => real.store.search({ ...q, filter: undefined }),
      scanTextColumn: (o: any) => real.store.scanTextColumn({ ...o, filter: undefined }),
    };
    const res: any = await scan({ pattern, caseId: 'case-b' }, { vectorStore: leaky });
    expect(rowsOf(res)).toEqual(['doc-b:2', 'doc-b:3', 'doc-b:4']);
    expect(res.data.warnings.join(' ')).toMatch(/6 rows were outside the scope/);
  });
});

describe('query_case_knowledge', () => {
  it('returns no draft when a clause holds OR', async () => {
    const rows = rowsOf(await ask({ recordStatus: 'filed', whereClauses: ['page_number = 3 OR 1 = 1'] }));
    expect(rows).toHaveLength(6);
    expect(rows.join()).not.toContain('doc-draft');
  });

  it('stays in the case when a clause holds OR', async () => {
    expect(rowsOf(await ask({ caseId: 'case-a', whereClauses: [LEAK] })).join()).not.toContain('doc-b');
  });

  it.each(BAD)('refuses %s', async (_what, whereClauses) => {
    expect((await ask({ whereClauses })).errorCode).toBe('INVALID_PARAMS');
  });

  it('keeps the filters in the second search that a page reference starts', async () => {
    const res = await ask({
      query: 'lantern on page 3', caseId: 'case-a', recordStatus: 'filed', whereClauses: ['page_number = 2'],
    });
    expect(rowsOf(res)).toEqual(['doc-a:2']);
  });

  it('drops a draft that the filter let through, and says so', async () => {
    const leaky = { search: (q: any) => real.store.search({ ...q, filter: undefined }) };
    const res: any = await ask({ recordStatus: 'filed', caseId: 'case-a' }, { vectorStore: leaky });
    expect(rowsOf(res)).toEqual(['doc-a:2', 'doc-a:3', 'doc-a:4']);
    expect(res.data.warnings.join(' ')).toMatch(/6 rows were outside the scope/);
  });

  // The dashboard's filter syntax, through the parser and the store.
  it.each([
    ['pageNumber==3', ['doc-a:3', 'doc-b:3', 'doc-draft:3']],
    ['volumeNumber!=2 and pageNumber==3', ['doc-a:3', 'doc-b:3', 'doc-draft:3']],
    ['(pageNumber==2 or pageNumber==3) and documentId==doc-a', ['doc-a:2', 'doc-a:3']],
    ['case==3 and documentId==doc-b', ['doc-b:2', 'doc-b:3', 'doc-b:4']],
  ])('reads the filter %s', async (filter, expected) => {
    expect(rowsOf(await ask({ query: `${filter} and lantern`, mode: 'boolean' }))).toEqual(expected);
  });
});

describe('the chunk preview route', () => {
  const preview = async (filter: string) => {
    const res = await chunkPreview(new NextRequest('http://localhost/api/search/chunk-preview', {
      method: 'POST', body: JSON.stringify({ filter }),
    }));
    return { status: res.status, body: await res.json() };
  };

  it('reads a filter on a number', async () => {
    const { status, body } = await preview('pageNumber==3 and documentId==doc-a');
    expect(status).toBe(200);
    expect(body.total).toBe(1);
  });

  it('puts each clause in brackets', async () => {
    const { body } = await preview('(documentId==doc-a or documentId==doc-b) and pageNumber==3');
    expect(body.where).toBe("(document_id IN ('doc-a', 'doc-b')) AND (page_number = 3)");
    expect(body.total).toBe(2);
  });
});

describe('a quote in an id', () => {
  it.each([
    ['a double quote', 'x" OR document_id = "doc-b'],
    ['a single quote', "x' OR document_id = 'doc-b"],
  ])('%s never reads, or deletes, another document', async (_name, documentId) => {
    expect(await real.store.findByDocument(documentId)).toHaveLength(0);
    expect(await real.store.scanTextColumn({ filter: { documentId }, limit: 50 })).toHaveLength(0);
    expect(await real.store.scanTextColumn({ filter: { filingType: documentId }, limit: 50 })).toHaveLength(0);
    await real.store.deleteByDocument(documentId);
    await real.store.deleteByPages(documentId, [2, 3, 4]);
    expect(await real.store.findByDocument('doc-b')).toHaveLength(3);
  });
});
