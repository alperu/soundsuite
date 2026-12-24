/**
 * A real LanceDB table in a temporary folder, for the suites a double cannot
 * serve: what the keyword index finds, and which table version a reader sees.
 *
 * NOT a test file — `jest.config.js` testMatch only collects `*.test.ts`.
 *
 * A suite that needs the corpus denominator must also point `lancedbPath` at
 * `dbPath`, or the count would read the store of the active profile.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { VectorStore } from '../../../vector/vector-store';
import { ScanForPatternTool, type ScanForPatternParams } from '../scan-for-pattern';
import type { ToolConfigEntry, ToolExecutionContext } from '../../tool-types';

const CONFIG: ToolConfigEntry = { enabled: true, settings: {}, rateLimitPerMinute: 0 };

export interface RealStore {
  dbPath: string;
  store: VectorStore;
  /** Another handle on the same table, as another process would hold. */
  open(): Promise<VectorStore>;
  add(texts: string[], opts?: {
    store?: VectorStore; documentId?: string; caseId?: string;
    /** The same page for each row. Default: a new page for each row. */
    page?: number;
    metadata?: Record<string, unknown>;
  }): Promise<void>;
  scan(params: ScanForPatternParams, overlay?: Partial<ToolExecutionContext>): Promise<any>;
  context(overlay?: Partial<ToolExecutionContext>): ToolExecutionContext;
  cleanup(): Promise<void>;
}

export async function makeRealStore(texts: string[] = []): Promise<RealStore> {
  const dbPath = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-real-store-'));
  const opened: VectorStore[] = [];
  const open = async () => {
    const vs = new VectorStore({ dbPath, tableName: 'chunks' });
    await vs.initialize();
    opened.push(vs);
    return vs;
  };
  const store = await open();
  let page = 0;

  const add: RealStore['add'] = async (rows, opts = {}) => {
    await (opts.store ?? store).insertChunks(rows.map((text) => ({
      text,
      embedding: [0.1, 0.2],
      metadata: {
        documentId: opts.documentId ?? 'doc-1',
        caseId: opts.caseId ?? 'case-1',
        chunkIndex: ++page,
        pageNumber: opts.page ?? page,
        isExhibit: false,
        ...opts.metadata,
      },
    })));
  };
  if (texts.length > 0) await add(texts);

  const context: RealStore['context'] = (overlay = {}) => ({
    vectorStore: store,
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
    database: {
      case: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn(async (args: any) => (args?.where?.id?.in ?? []).map((id: string) => ({ id }))),
      },
      filing: { findMany: jest.fn().mockResolvedValue([]) },
      motion: { findMany: jest.fn().mockResolvedValue([]) },
      document: {
        findUnique: jest.fn().mockResolvedValue({ fileName: 'motion.pdf', filing: null, case: null }),
        findMany: jest.fn().mockResolvedValue([]),
        groupBy: jest.fn().mockResolvedValue([{ status: 'INDEXED', _count: { _all: 1 } }]),
      },
    },
    ...overlay,
  }) as unknown as ToolExecutionContext;

  return {
    dbPath,
    store,
    open,
    add,
    context,
    scan: (params, overlay) =>
      (new ScanForPatternTool() as any).executeImpl(params, context(overlay), CONFIG),
    cleanup: async () => {
      await Promise.all(opened.map((vs) => vs.close()));
      fs.rmSync(dbPath, { recursive: true, force: true });
    },
  };
}
