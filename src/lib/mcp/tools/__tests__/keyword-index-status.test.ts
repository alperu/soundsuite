/** @jest-environment node */
/**
 * `query_case_knowledge` and `corpus_status` say how many chunks the keyword
 * index does not cover (docs/tasks/84, items 5 and 6). A real LanceDB table.
 * Every passage is SYNTHETIC.
 */

let mockDbPath = '';
jest.mock('@/lib/profiles', () => ({ lancedbPath: () => mockDbPath }));
jest.mock('../../../db/config', () => ({ getConfig: jest.fn().mockResolvedValue({}) }));
jest.mock('../../../search/reranker', () => ({
  rerank: jest.fn(async (_q: string, results: unknown[], topN: number) => results.slice(0, topN)),
}));
jest.mock('../../../chat/chat-vector-store', () => ({ getChatVectorStore: jest.fn() }));

import { QueryCaseKnowledgeTool } from '../query-case-knowledge';
import { CorpusStatusTool } from '../corpus-status';
import { CONFIG } from './discovery-harness';
import { makeRealStore, type RealStore } from './real-store-harness';

let real: RealStore;
beforeEach(async () => {
  real = await makeRealStore(['A copper mine.', 'A tin roof.']);
  mockDbPath = real.dbPath;
  await real.add(['The lantern by the lantern.', 'The lantern fell.', 'A quartz vein.']);
});
afterEach(() => real.cleanup());

const ask = async (searchMode: 'keyword' | 'hybrid' | 'vector') => {
  const embeddingProvider = { embed: jest.fn().mockResolvedValue([[0.1, 0.2]]) } as any;
  const res = await new QueryCaseKnowledgeTool().execute(
    { query: 'lantern', searchMode }, real.context({ embeddingProvider }), CONFIG,
  );
  expect(res.error).toBeUndefined();
  return (res.data as any).warnings.join(' ');
};

const status = async () => {
  const context = real.context() as any;
  context.database.document.count = jest.fn().mockResolvedValue(0);
  context.database.document.aggregate = jest.fn().mockResolvedValue({ _max: { updatedAt: null } });
  context.database.jobLog = { findFirst: jest.fn().mockResolvedValue(null) };
  const res = await new CorpusStatusTool().execute({}, context, CONFIG);
  expect(res.error).toBeUndefined();
  return (res.data as any).chunks;
};

it.each(['keyword', 'hybrid'] as const)('query_case_knowledge warns in %s mode', async (mode) => {
  expect(await ask(mode)).toMatch(/3 of 5 chunks are not in the keyword index/);
  await real.store.optimizeIndex();
  expect(await ask(mode)).not.toMatch(/keyword index/);
});

it('query_case_knowledge does not warn when it did not use the index', async () => {
  expect(await ask('vector')).not.toMatch(/keyword index/);
});

it('corpus_status shows the rows in and outside the index', async () => {
  expect(await status()).toEqual({ total: 5, inKeywordIndex: 2, notInKeywordIndex: 3 });
  await real.store.optimizeIndex();
  expect(await status()).toEqual({ total: 5, inKeywordIndex: 5, notInKeywordIndex: 0 });
});
