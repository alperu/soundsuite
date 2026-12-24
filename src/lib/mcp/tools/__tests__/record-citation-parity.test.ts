/** @jest-environment node */
/**
 * One row, three tools, one citation
 * (docs/tasks/101-lock-rr-and-cr-citations.md, items 3 to 5).
 *
 * `scan_for_pattern`, `query_case_knowledge` and `get_chunk_context` must cite
 * the same row the same way. A correct RR or CR citation must never change, so
 * do not edit an expected value to make a test pass.
 *
 * Every name, number and passage is SYNTHETIC (CLAUDE.md § Privacy).
 */

jest.mock('../../../db/config', () => ({ getConfig: jest.fn().mockResolvedValue({}) }));
jest.mock('../../../search/reranker', () => ({
  rerank: jest.fn(async (_q: string, results: unknown[], topN: number) => (results as unknown[]).slice(0, topN)),
}));
jest.mock('../../../chat/chat-vector-store', () => ({ getChatVectorStore: jest.fn() }));

import { ScanForPatternTool } from '../scan-for-pattern';
import { QueryCaseKnowledgeTool } from '../query-case-knowledge';
import { GetChunkContextTool } from '../get-chunk-context';
import type { ToolExecutionContext, ToolConfigEntry } from '../../tool-types';

const CONFIG: ToolConfigEntry = { enabled: true, settings: {}, rateLimitPerMinute: 0 };
const CASE_ID = '00000000-0000-4000-8000-0000000000aa';
const CASE_NUMBER = '00-0000-XX';
const CR = "Clerk's Record";
const RR = "Reporter's Record";
const TEXT = 'the scheduling order for the trust fund';

interface Fixture {
  filingType: string;
  page: number;
  text?: string;
  /** Volumes of this filing type in the case. */
  volumes?: number;
  /** Fields of the Filing row. */
  filing?: Record<string, unknown>;
  /** Extra fields of the chunk row. */
  metadata?: Record<string, unknown>;
  fileName?: string;
}

function makeContext(f: Fixture): ToolExecutionContext {
  const row = {
    chunkId: 'chunk-1',
    text: f.text ?? TEXT,
    score: 0.9,
    metadata: {
      documentId: 'doc-1',
      caseId: CASE_ID,
      pageNumber: f.page,
      chunkIndex: 0,
      isExhibit: false,
      filingType: f.filingType,
      ...f.metadata,
    },
  };
  const filings = Array.from({ length: f.volumes ?? 1 }, (_, i) => ({
    caseId: CASE_ID,
    filingType: f.filingType,
    volumeNumber: i + 1,
  }));
  return {
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    sessionId: 'sess-parity',
    vectorStore: {
      search: jest.fn().mockResolvedValue([row]),
      // The document holds one chunk, so a neighbour lookup finds nothing.
      scanTextColumn: jest.fn(async ({ filter }: any) =>
        (filter?._rawWhere ?? []).some((w: string) => w.startsWith('chunk_index')) ? [] : [row],
      ),
    },
    database: {
      case: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([{ id: CASE_ID, state: 'Texas', caseNumber: CASE_NUMBER }]),
      },
      filing: { findMany: jest.fn().mockResolvedValue(filings) },
      motion: { findMany: jest.fn().mockResolvedValue([]) },
      document: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue({
          fileName: f.fileName ?? 'record.pdf',
          filing: { id: 'filing-1', filingType: f.filingType, volumeNumber: 1, ...f.filing },
          case: { id: CASE_ID, caseNumber: CASE_NUMBER },
          documentType: f.filingType,
        }),
      },
    },
    embeddingProvider: { embed: jest.fn().mockResolvedValue([[0.1, 0.2]]) },
  } as unknown as ToolExecutionContext;
}

const TOOLS: Record<string, (ctx: ToolExecutionContext) => Promise<any>> = {
  scan_for_pattern: async (ctx) => {
    const res = await new ScanForPatternTool().execute({ pattern: 'trust fund', caseId: CASE_ID }, ctx, CONFIG);
    return (res.data as any).results[0];
  },
  query_case_knowledge: async (ctx) => {
    const res = await new QueryCaseKnowledgeTool().execute(
      { query: 'trust fund', searchMode: 'keyword', caseId: CASE_ID }, ctx, CONFIG,
    );
    return (res.data as any).results[0];
  },
  get_chunk_context: async (ctx) => {
    const res = await new GetChunkContextTool().execute({ chunkId: 'chunk-1', before: 0, after: 0 }, ctx, CONFIG);
    return (res.data as any).chunks[0];
  },
};

const ROWS: Array<[name: string, fixture: Fixture, short: string]> = [
  ['clerk\'s record', { filingType: CR, page: 20 }, 'CR 20'],
  ['clerk\'s record, volume 2 of 3', { filingType: CR, page: 20, volumes: 3, filing: { volumeNumber: 2 } }, '2 CR 20'],
  ['volume number from the file name', { filingType: CR, page: 20, volumes: 3, filing: { volumeNumber: null }, fileName: 'record-VOL003.pdf' }, '3 CR 20'],
  ['volume number on the chunk wins', { filingType: CR, page: 20, volumes: 3, filing: { volumeNumber: 2 }, metadata: { volumeNumber: 3 } }, '3 CR 20'],
  ['first supplemental clerk\'s record', { filingType: CR, page: 20, filing: { isSupplemental: true } }, 'Supp. CR 20'],
  ['second supplemental clerk\'s record', { filingType: CR, page: 20, filing: { isSupplemental: true, supplementalOrder: 2 } }, '2nd Supp. CR 20'],
  ['reporter\'s record, no lines', { filingType: RR, page: 23 }, 'RR 23'],
  ['volume 2 of 3, stored lines', { filingType: RR, page: 23, volumes: 3, filing: { volumeNumber: 2 }, metadata: { startLine: 10, endLine: 14 } }, '2 RR 23:10-14'],
  ['volume 2 of 3, lines from the text', { filingType: RR, page: 23, volumes: 3, filing: { volumeNumber: 2 }, text: `10  ${TEXT}\n14  was signed.` }, '2 RR 23:10-14'],
  ['second supplemental reporter\'s record', { filingType: RR, page: 23, filing: { isSupplemental: true, supplementalOrder: 2 }, metadata: { startLine: 10, endLine: 14 } }, '2nd Supp. RR 23:10-14'],
  ['one line that is not the page number', { filingType: RR, page: 7, text: `12  ${TEXT}` }, 'RR 7:12'],
  ['a line range that starts at the page number', { filingType: RR, page: 7, text: `7  ${TEXT}\n8  was signed.` }, 'RR 7:7-8'],
  // Ingest checked a stored range already, so the tools show it as it is.
  ['a stored line equal to the page number', { filingType: RR, page: 7, metadata: { startLine: 7, endLine: 7 } }, 'RR 7:7'],
  // A page number is printed once. The second `1` here is transcript line 1.
  ['line 1 of page 1, below the page number', { filingType: RR, page: 1, text: `CAUSE NO. 00-0000-XX\n1\n1  ${TEXT}` }, 'RR 1:1'],
  ['a lone page number is not a line', { filingType: RR, page: 7, text: `7  ${TEXT}` }, 'RR 7'],
];

describe.each(Object.keys(TOOLS))('%s — record citation', (name) => {
  it.each(ROWS)('%s', async (_row, fixture, short) => {
    const hit = await TOOLS[name](makeContext(fixture));
    expect(hit.citationShort).toBe(short);
    expect(hit.citation).toBe(`${CASE_NUMBER} ${short}`);
    expect(hit.page).toBe(fixture.page);
  });
});
