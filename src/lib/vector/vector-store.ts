/**
 * VectorStore class for managing LanceDB vector database operations.
 *
 * This class provides an interface for storing and searching document embeddings
 * using LanceDB, a high-performance embedded vector database. It supports:
 * - Vector similarity search for semantic queries
 * - Full-text search with BM25 scoring via LanceDB native FTS
 * - Hybrid search combining vector + FTS with native RRF reranking
 * - Metadata filtering by case, document, and exhibit type
 *
 * Requirements: 5.4, 6.1, 6.2, 6.3
 */

import * as lancedb from '@lancedb/lancedb';
import { readKeywordIndexRows, type TableState } from './keyword-index';
import { planChunkNumbers } from './chunk-numbers';
import { asFilterError, guardClauses, sqlText, sqlTextList } from './where-clause';
import {
  MatchQuery,
  BooleanQuery,
  Occur,
  Operator,
  rerankers,
  type FullTextQuery,
} from '@lancedb/lancedb';
import { EmbeddedChunk } from '../ingestion/embedding-provider';
import { logger } from '@/lib/logger';

// Re-export query types for consumers
export { MatchQuery, PhraseQuery, BooleanQuery, Occur, Operator } from '@lancedb/lancedb';
export type { FullTextQuery } from '@lancedb/lancedb';

/**
 * Configuration for VectorStore
 */
export interface VectorStoreConfig {
  /** Path to the LanceDB database directory */
  dbPath: string;
  /** Name of the table to use for storing chunks */
  tableName: string;
}

/**
 * Search query parameters
 */
export interface SearchQuery {
  /** Embedding vector for similarity search (optional) */
  vector?: number[];
  /** Metadata filters to apply */
  filter?: Record<string, any>;
  /** Maximum number of results to return */
  limit?: number;
  /** Regex pattern or full-text search query for hybrid search (backward compat) */
  hybridQuery?: string;
  /** Structured FTS query — string for MatchQuery, or a pre-built FullTextQuery */
  ftsQuery?: string | FullTextQuery;
  /** RRF fusion constant for hybrid search (Σ 1/(k+rank)). Defaults to 60 when
   *  omitted, preserving prior behavior. Threaded from Config by the caller so
   *  the constant is tunable without importing Config into this low-level lib. */
  rrfK?: number;
}

/**
 * Search result with metadata and score
 */
export interface SearchResult {
  /** Unique chunk identifier */
  chunkId: string;
  /** The text content of the chunk */
  text: string;
  /** Metadata about the chunk */
  metadata: {
    documentId: string;
    caseId: string;
    pageNumber: number;
    chunkIndex: number;
    isExhibit: boolean;
    exhibitPath?: string;
    filingId?: string;
    filingType?: string;
    volumeNumber?: number;
    caseNumber?: string;
    documentType?: string;
    /** First transcript line number in this chunk (RR documents) */
    startLine?: number;
    /** Last transcript line number in this chunk (RR documents) */
    endLine?: number;
    /** JSON-encoded PageAnnotation[] for annotations overlapping this chunk */
    annotations?: string;
    /** Structure metadata (task #13 phase 1) */
    blockType?: string;
    headingPath?: string;
    /** Delimited '|SPEAKER|…|' RR speakers overlapping this chunk */
    speakers?: string;
    /** Structured markdown for table chunks (synthesis/rendering form) */
    tableMarkdown?: string;
    /** 'draft' = unfiled working copy (never cite as record); absent = unknown */
    recordStatus?: 'filed' | 'draft' | 'unknown';
    /** Numbers of the page blocks in this chunk. A step over a number shows
     *  that the index left a block out (docs/tasks/90). */
    blockOrders?: number[];
  };
  /** Similarity score (lower is better for L2 distance, higher for RRF) */
  score: number;
}

/**
 * LanceDB row schema
 */
interface LanceDBRow {
  id: string;
  vector: number[];
  text: string;
  document_id: string;
  case_id: string;
  page_number: number;
  chunk_index: number;
  is_exhibit: boolean;
  exhibit_path: string; // Empty string instead of null for non-exhibits
  filing_id: string;
  filing_type: string;
  volume_number: number;
  case_number: string;
  document_type: string;
  start_line: number;
  end_line: number;
  annotations: string;
  created_at: number;
  /** -1 = not yet scored (stamped by stampReadinessScore). */
  readiness_score: number;
  // Structure metadata (task #13 phase 1) — empty string = absent
  block_type: string;
  heading_path: string;
  /** Delimited '|SPEAKER|SPEAKER|' so LIKE '%|X|%' cannot prefix-match. */
  speakers: string;
  /** Structured markdown for table chunks (synthesis/rendering form). */
  table_markdown: string;
  /** JSON number[] of contributing page-block orders. */
  block_orders: string;
  /** JSON [x0,y0,x1,y1] union bbox (page pts, top-left). */
  block_bbox: string;
  /** 'filed' | 'draft' | '' (unknown) — draft-detector record status. */
  record_status: string;
  [key: string]: any; // Index signature for LanceDB compatibility
}

/**
 * Every column `rowToSearchResult` dereferences, minus `vector`. Used by
 * `scanTextColumn` so a full-table regex pass does not drag embeddings
 * through memory.
 */
const TEXT_SCAN_COLUMNS = [
  'id', 'text', 'document_id', 'case_id', 'page_number', 'chunk_index',
  'is_exhibit', 'exhibit_path', 'filing_id', 'filing_type', 'volume_number',
  'case_number', 'document_type', 'start_line', 'end_line', 'annotations',
  'block_type', 'heading_path', 'speakers', 'table_markdown', 'record_status', 'block_orders',
];

/** The JSON number list of `block_orders`, or `undefined` when there is none. */
function parseBlockOrders(value: unknown): number[] | undefined {
  if (typeof value !== 'string' || value === '') return undefined;
  try {
    const orders = JSON.parse(value);
    return Array.isArray(orders) && orders.length > 0 ? orders.map(Number) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Operator-actionable error, so it must reach the caller intact:
 * `BaseMCPTool` only forwards a message when the throw carries a code on its
 * allowlist, and the dashboard's search routes key off that code to tell the
 * user to reindex. The text names dimensions and a settings path — no case
 * text — so it is safe to surface.
 */
export function dimensionMismatchError(queryDim: number, storedDim: number): Error {
  const err: any = new Error(
    `Embedding dimension mismatch: query=${queryDim}, stored=${storedDim}. ` +
    `The embedding model was changed after documents were indexed. ` +
    `Reindex documents from Admin > Embedding Config.`,
  );
  err.code = 'EMBEDDING_DIMENSION_MISMATCH';
  return err;
}

/** How long an old table version stays readable after a newer one replaces it. */
const VERSION_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
/**
 * LanceDB takes the age limit from the end of its work, not from the call, so
 * the limit moves forward by the time the work takes. This covers that.
 */
const PRUNE_MARGIN_MS = 10 * 60 * 1000;

/** The page repair that runs now, for each document. On globalThis: each route may load its own copy. */
const replacing: Map<string, Promise<void>> =
  ((globalThis as unknown as { __ssReplacingPages?: Map<string, Promise<void>> }).__ssReplacingPages ??= new Map());

/**
 * VectorStore manages document embeddings in LanceDB.
 *
 * This class provides high-level operations for storing and searching
 * vector embeddings with associated metadata. It handles:
 * - Database initialization and table creation
 * - Batch insertion of embedded chunks
 * - Vector similarity search
 * - Full-text search with BM25 via native LanceDB FTS index
 * - Hybrid search (vector + FTS) with native RRF reranking
 * - Document cleanup operations
 */
export class VectorStore {
  private config: VectorStoreConfig;
  private db: lancedb.Connection | null = null;
  private table: lancedb.Table | null = null;
  private storedVectorDim: number | null = null;
  private _hasFtsIndex = false;
  private isSnapshot = false;
  private rrfReranker: rerankers.RRFReranker | null = null;
  /** k the cached rrfReranker was built with — recreate if the caller's k differs. */
  private rrfRerankerK: number | null = null;

  constructor(config: VectorStoreConfig) {
    this.config = config;
  }

  /**
   * Move this handle to the newest table version. LanceDB does not do it: a
   * held table never sees rows that another connection added, a delete through
   * it skips them, and it fails when `optimizeIndex` has removed its version
   * (docs/tasks/83). Costs under 1 ms.
   */
  private async refresh(): Promise<void> {
    if (!this.isSnapshot) await this.table?.checkoutLatest();
  }

  /**
   * A read-only view of the newest table version. It does not move, so an
   * answer that needs more than one read stays correct while rows change.
   */
  async snapshot(): Promise<VectorStore> {
    if (!this.db || !this.table) return this;
    const view = new VectorStore(this.config);
    view.db = this.db;
    view.table = await this.db.openTable(this.config.tableName);
    view._hasFtsIndex = this._hasFtsIndex;
    view.isSnapshot = true;
    return view;
  }

  async tableState(): Promise<TableState | null> {
    if (!this.table) return null;
    await this.refresh();
    const rows = await readKeywordIndexRows(this.table);
    return {
      version: await this.table.version(),
      indexedRows: rows?.indexed ?? null,
      unindexedRows: rows?.unindexed ?? null,
    };
  }

  /**
   * Put every row in the keyword index. New rows, and rows that an update
   * changed, stay outside it until this runs, and a keyword search loses
   * matches in them (docs/tasks/84).
   *
   * LanceDB rewrites the table for this and removes old versions in the same
   * call. By age alone it would also remove a version that was the newest one a
   * moment ago, with its files, while a reader still uses it. So this keeps each
   * version that was the newest at any time in the last `graceMs`.
   *
   * `busy`: another write came first. Nothing changed; try again later.
   */
  async optimizeIndex(
    { graceMs = VERSION_GRACE_MS, marginMs = PRUNE_MARGIN_MS } = {},
  ): Promise<'updated' | 'current' | 'busy'> {
    const state = await this.tableState();
    if (!this.table || !state?.unindexedRows) return 'current';

    const graceStart = Date.now() - graceMs;
    const replaced = (await this.table.listVersions())
      .map((v) => v.timestamp.getTime())
      .filter((t) => t <= graceStart);
    const cleanupOlderThan = new Date(
      replaced.length > 0 ? Math.max(...replaced) - marginMs : 0,
    );
    try {
      await this.table.optimize({ cleanupOlderThan });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/commit conflict/i.test(message)) throw error;
      logger.info('Keyword index not updated: another write came first');
      return 'busy';
    }
    logger.info('Keyword index updated', { rowsAdded: state.unindexedRows });
    return 'updated';
  }

  /** Whether a FTS index exists on the text column */
  get hasFtsIndex(): boolean {
    return this._hasFtsIndex;
  }

  /**
   * Initialize the LanceDB connection and create/open the table.
   * Also ensures the FTS index exists on the text column.
   */
  async initialize(): Promise<void> {
    try {
      // Connect to LanceDB
      this.db = await lancedb.connect(this.config.dbPath);

      // Check if table exists
      const tableNames = await this.db.tableNames();

      if (tableNames.includes(this.config.tableName)) {
        // Open existing table
        this.table = await this.db.openTable(this.config.tableName);
        // Try to create FTS index (idempotent)
        await this.ensureFtsIndex();
      } else {
        // Create new table - LanceDB will be created on first insert
        // We'll store a reference that the table needs to be created
        this.table = null;
      }
    } catch (error) {
      throw new Error(`Failed to initialize VectorStore: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Ensure a full-text search index exists on the "text" column.
   * Checks existing indices first to avoid recreating. Idempotent.
   */
  async ensureFtsIndex(): Promise<void> {
    if (!this.table) return;

    try {
      // Check if FTS index already exists
      const indices = await this.table.listIndices();
      // NOTE: columns check only — the reported indexType on this LanceDB
      // version is 'FTS' (verified live), so an indexType === 'INVERTED'
      // disjunct is inert today and would FALSE-POSITIVE on any future
      // scalar inverted index, silently skipping text-FTS creation and
      // degrading every search to LIKE.
      const hasFts = indices.some((idx: any) => idx.columns?.includes('text'));

      if (hasFts) {
        this._hasFtsIndex = true;
        logger.info('FTS index already exists on text column');
        return;
      }

      // Create FTS index on the text column
      await this.table.createIndex('text', {
        config: lancedb.Index.fts({
          withPosition: true,
          baseTokenizer: 'simple',
          language: 'English',
          stem: true,
          // ⚠️ `scan_for_pattern` depends on this being true: `FTS_STOPWORDS` in
          // `src/lib/mcp/tools/scan-for-pattern.ts` mirrors this set to decide
          // whether an alternation branch is reachable by keyword recall. If you
          // flip this to false, that branch-coverage check starts forcing full
          // scans for no reason — update FTS_STOPWORDS in the same change.
          removeStopWords: true,
          asciiFolding: true,
        }),
      });

      this._hasFtsIndex = true;
      logger.info('Created FTS index on text column');
    } catch (error) {
      // Non-fatal — fall back to legacy LIKE search
      logger.warn('Failed to create FTS index, falling back to LIKE search', {
        error: error instanceof Error ? error.message : String(error),
      });
      this._hasFtsIndex = false;
    }
  }

  /**
   * Insert embedded chunks into the vector store.
   */
  async insertChunks(chunks: EmbeddedChunk[]): Promise<void> {
    if (!this.db) {
      throw new Error('VectorStore not initialized. Call initialize() first.');
    }

    if (chunks.length === 0) {
      return;
    }

    await this.refresh();
    await this.assertInsertDimensions(chunks);

    // Convert chunks to LanceDB rows (outside try so catch can reference them for table recreation)
    const rows: LanceDBRow[] = chunks.map((chunk) => ({
      id: this.generateId(),
      vector: chunk.embedding,
      text: chunk.text,
      document_id: chunk.metadata.documentId,
      case_id: chunk.metadata.caseId,
      page_number: chunk.metadata.pageNumber,
      chunk_index: chunk.metadata.chunkIndex,
      is_exhibit: chunk.metadata.isExhibit,
      exhibit_path: chunk.metadata.exhibitPath || '',
      filing_id: chunk.metadata.filingId || '',
      filing_type: chunk.metadata.filingType || '',
      volume_number: chunk.metadata.volumeNumber ?? 0,
      case_number: chunk.metadata.caseNumber || '',
      document_type: chunk.metadata.documentType || '',
      start_line: chunk.metadata.startLine ?? 0,
      end_line: chunk.metadata.endLine ?? 0,
      annotations: chunk.metadata.annotations || '',
      created_at: Date.now(),
      // Document readiness score stamped after verification via
      // stampReadinessScore(); -1 = not yet scored.
      readiness_score: -1,
      block_type: chunk.metadata.blockType || '',
      heading_path: chunk.metadata.headingPath || '',
      speakers: chunk.metadata.speakers || '',
      table_markdown: chunk.metadata.tableMarkdown || '',
      block_orders: chunk.metadata.blockOrders?.length ? JSON.stringify(chunk.metadata.blockOrders) : '',
      block_bbox: chunk.metadata.blockBbox ? JSON.stringify(chunk.metadata.blockBbox) : '',
      record_status: chunk.metadata.recordStatus && chunk.metadata.recordStatus !== 'unknown'
        ? chunk.metadata.recordStatus
        : '',
    }));

    try {
      // Create table if it doesn't exist yet
      if (!this.table) {
        this.table = await this.db.createTable(this.config.tableName, rows);
        // Create FTS index on new table
        await this.ensureFtsIndex();
      } else {
        // Insert rows into existing table
        await this.table.add(rows);
      }

      // Invalidate cached dimension so next search re-checks
      this.storedVectorDim = null;
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);

      // Schema evolved — try non-destructive addColumns first, then fall back to drop+recreate
      if (errMsg.includes('not in schema') && this.db && this.table) {
        // Extract missing column name from error (e.g. "annotations not in schema")
        const missingCol = errMsg.match(/(\w+)\s+not in schema/)?.[1];
        if (missingCol) {
          try {
            logger.info('Adding missing column to LanceDB table', { column: missingCol });
            // Numeric columns need a numeric default or the evolved column
            // types as string and later updates/filters fail.
            const NUMERIC_COL_DEFAULTS: Record<string, string> = { readiness_score: '-1' };
            await this.table.addColumns([{ name: missingCol, valueSql: NUMERIC_COL_DEFAULTS[missingCol] ?? "''" }]);
            // Retry the insert after adding the column
            await this.table.add(rows);
            this.storedVectorDim = null;
            return;
          } catch (addColErr) {
            logger.warn('addColumns failed, falling back to table recreate', {
              error: addColErr instanceof Error ? addColErr.message : String(addColErr),
            });
          }
        }

        // Fallback: drop and recreate
        logger.warn('LanceDB schema mismatch detected, recreating table', { error: errMsg });
        await this.db.dropTable(this.config.tableName);
        this.table = await this.db.createTable(this.config.tableName, rows);
        this.storedVectorDim = null;
        await this.ensureFtsIndex();
        return;
      }

      // Reverse mismatch: the TABLE has columns the rows lack ("Append with
      // different schema: ... missing=[readiness_score]"). Happens when the
      // table was evolved (e.g. by the readiness backfill) while a process
      // built rows from an older code version, or when a future column is
      // added. Fill the missing fields with per-column defaults and retry —
      // never drop the table for this.
      const missingMatch = errMsg.match(/missing=\[([^\]]+)\]/);
      if (missingMatch && this.table) {
        const missingCols = missingMatch[1].split(',').map((s) => s.trim()).filter(Boolean);
        const COLUMN_DEFAULTS: Record<string, unknown> = { readiness_score: -1 };
        logger.warn('Rows missing table columns — filling defaults and retrying insert', {
          columns: missingCols,
        });
        const patched = rows.map((r) => {
          const extra: Record<string, unknown> = {};
          for (const col of missingCols) extra[col] = COLUMN_DEFAULTS[col] ?? '';
          return { ...r, ...extra };
        });
        try {
          await this.table.add(patched);
          this.storedVectorDim = null;
          return;
        } catch (retryErr) {
          throw new Error(`Failed to insert chunks after filling missing columns [${missingCols.join(', ')}]: ${retryErr instanceof Error ? retryErr.message : String(retryErr)}`);
        }
      }

      throw new Error(`Failed to insert chunks: ${errMsg}`);
    }
  }

  /**
   * Perform search. Routes to the best available method based on query params
   * and whether FTS index is available.
   */
  async search(query: SearchQuery): Promise<SearchResult[]> {
    if (!this.db) {
      throw new Error('VectorStore not initialized. Call initialize() first.');
    }

    try {
      await this.refresh();
      const limit = query.limit || 10;

      // Resolve FTS query: prefer explicit ftsQuery, fall back to hybridQuery
      const ftsInput = query.ftsQuery || query.hybridQuery;

      // Handle hybrid search (vector + text matching)
      if (query.vector && ftsInput) {
        if (this._hasFtsIndex) {
          return await this.hybridSearch(query.vector, ftsInput, query.filter, limit, query.rrfK);
        }
        // Fallback to legacy hybrid if no FTS index
        const textQuery = typeof ftsInput === 'string' ? ftsInput : query.hybridQuery || '';
        return await this.legacyHybridSearch(query.vector, textQuery, query.filter, limit, query.rrfK);
      }

      // Handle pure vector search
      if (query.vector) {
        return await this.vectorSearch(query.vector, query.filter, limit);
      }

      // Handle pure text search (no vector)
      if (ftsInput) {
        if (this._hasFtsIndex) {
          return await this.ftsSearch(ftsInput, query.filter, limit);
        }
        const textQuery = typeof ftsInput === 'string' ? ftsInput : query.hybridQuery || '';
        return await this.legacyTextSearch(textQuery, query.filter, limit);
      }

      // No search criteria provided
      return [];
    } catch (caught) {
      const error: any = asFilterError(caught, query.filter);
      if (error?.code === 'INVALID_PARAMS') throw error;
      throw new Error(`Search failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Stream a page of rows straight off the chunk table — no vector, no FTS.
   *
   * Exists so `scan_for_pattern` can run a compiled regex over the raw `text`
   * column when keyword-based FTS recall cannot reach the rows (character
   * classes, alternations, mid-word fragments). Callers page with
   * `offset` / `limit` and stop when a short page comes back.
   *
   * The `vector` column is deliberately never selected — it dominates row size
   * and nothing downstream reads it.
   */
  async scanTextColumn(options: {
    filter?: Record<string, any>;
    limit: number;
    offset?: number;
  }): Promise<SearchResult[]> {
    if (!this.table) {
      throw new Error('VectorStore not initialized. Call initialize() first.');
    }

    await this.refresh();

    // Only select columns the table actually has — tables written before a
    // schema addition (e.g. record_status) would otherwise throw on select.
    let columns = TEXT_SCAN_COLUMNS;
    try {
      const schema = await this.table.schema();
      const present = new Set((schema.fields ?? []).map((f: any) => f.name));
      const filtered = TEXT_SCAN_COLUMNS.filter((c) => present.has(c));
      if (filtered.length > 0) columns = filtered;
    } catch {
      // Schema unavailable — fall back to the full list.
    }

    let queryBuilder = this.table.query().select(columns).limit(options.limit);

    if (options.offset && options.offset > 0) {
      queryBuilder = queryBuilder.offset(options.offset);
    }

    if (options.filter) {
      const whereClause = this.buildWhereClause(options.filter);
      if (whereClause) {
        queryBuilder = queryBuilder.where(whereClause);
      }
    }

    let rows: any[];
    try {
      rows = await queryBuilder.toArray();
    } catch (error) {
      throw asFilterError(error, options.filter);
    }

    return rows.map((row: any) => ({
      ...this.rowToSearchResult(row),
      score: 0, // Plain table scan — no similarity or relevance score.
    }));
  }

  /**
   * The chunks with a letter or an accent outside ASCII. A keyword search can miss a
   * word in them: the index stems `résumés` before it folds it, so `resumes` does not
   * find it (docs/tasks/86). LanceDB tests the text, so only these rows are read.
   */
  async rowsWithOtherLetters(filter?: Record<string, any>): Promise<SearchResult[]> {
    const clause = String.raw`regexp_like(text, '[[\p{L}\p{M}\p{N}]--[a-zA-Z0-9]]')`;
    return this.scanTextColumn({
      filter: { ...filter, _rawWhere: [...(filter?._rawWhere ?? []), clause] },
      limit: Number.MAX_SAFE_INTEGER,
    });
  }

  /** The page of each chunk that the filter allows. Its length is the chunk count. */
  async chunkPages(filter: Record<string, any>): Promise<number[]> {
    if (!this.table) return [];
    await this.refresh();
    try {
      const rows = await this.table
        .query().select(['page_number']).where(this.buildWhereClause(filter)).toArray();
      return rows.map((row: any) => row.page_number);
    } catch (error) {
      throw asFilterError(error, filter);
    }
  }

  /** The page of each chunk, for each document that the filter allows. Reads no text. */
  async documentPages(filter?: Record<string, any>): Promise<Map<string, number[]>> {
    const pages = new Map<string, number[]>();
    if (!this.table) return pages;
    await this.refresh();
    try {
      const query = this.table.query().select(['document_id', 'page_number']);
      const where = filter ? this.buildWhereClause(filter) : '';
      for (const row of await (where ? query.where(where) : query).toArray()) {
        const known = pages.get(row.document_id);
        if (known) known.push(Number(row.page_number));
        else pages.set(row.document_id, [Number(row.page_number)]);
      }
      return pages;
    } catch (error) {
      throw asFilterError(error, filter);
    }
  }

  /**
   * Refuse a write whose vectors do not match the table's vector column.
   *
   * LanceDB does NOT refuse a wider vector: converting the rows to the
   * table's FixedSizeList[N] schema silently keeps the first N values. That is
   * how a switch from a 2560-dim to a 4096-dim model once produced
   * documents stamped with the new model but holding cut-down vectors, while
   * every query (full width) failed with a dimension mismatch. The width is
   * read from the schema, not from a row, so an emptied table is still checked.
   */
  private async assertInsertDimensions(chunks: EmbeddedChunk[]): Promise<void> {
    const width = chunks[0].embedding?.length ?? 0;
    const odd = chunks.find((c) => (c.embedding?.length ?? 0) !== width);
    if (width === 0 || odd) {
      throw dimensionMismatchError(odd?.embedding?.length ?? 0, width);
    }
    if (!this.table) return;
    const columnWidth = await this.getVectorColumnWidth();
    if (columnWidth !== null && columnWidth !== width) {
      throw dimensionMismatchError(width, columnWidth);
    }
  }

  /** Width of the FixedSizeList `vector` column, or null if it cannot be read. */
  private async getVectorColumnWidth(): Promise<number | null> {
    if (!this.table) return null;
    try {
      const schema = await this.table.schema();
      const field = schema.fields.find((f: any) => f.name === 'vector');
      const size = (field?.type as any)?.listSize;
      return typeof size === 'number' && size > 0 ? size : null;
    } catch {
      return null;
    }
  }

  /**
   * Get the vector dimension of stored data (cached after first call).
   */
  private async getStoredVectorDimension(): Promise<number | null> {
    if (this.storedVectorDim !== null) return this.storedVectorDim;
    if (!this.table) return null;
    try {
      const rows = await this.table.query().limit(1).toArray();
      if (rows.length > 0 && rows[0].vector) {
        this.storedVectorDim = rows[0].vector.length;
        return this.storedVectorDim;
      }
    } catch {
      // Table may be empty
    }
    return null;
  }

  /**
   * Perform pure vector similarity search.
   */
  private async vectorSearch(
    vector: number[],
    filter?: Record<string, any>,
    limit: number = 10
  ): Promise<SearchResult[]> {
    if (!this.table) {
      throw new Error('Table not initialized');
    }

    // Check for dimension mismatch before searching
    const storedDim = await this.getStoredVectorDimension();
    if (storedDim !== null && storedDim !== vector.length) {
      throw dimensionMismatchError(vector.length, storedDim);
    }

    let queryBuilder = this.table.search(vector).limit(limit);

    // Apply filters if provided
    if (filter) {
      const whereClause = this.buildWhereClause(filter);
      if (whereClause) {
        queryBuilder = queryBuilder.where(whereClause);
      }
    }

    const results = await queryBuilder.toArray();

    return results.map((row: any) => this.rowToSearchResult(row));
  }

  /**
   * Perform FTS search using LanceDB native full-text search with BM25 scoring.
   * Accepts either a raw string (auto-wrapped in MatchQuery) or a pre-built FullTextQuery.
   */
  private async ftsSearch(
    ftsQuery: string | FullTextQuery,
    filter?: Record<string, any>,
    limit: number = 10
  ): Promise<SearchResult[]> {
    if (!this.table) {
      throw new Error('Table not initialized');
    }

    // Build the FTS query object if given a plain string
    const query: string | FullTextQuery = typeof ftsQuery === 'string'
      ? new MatchQuery(ftsQuery, 'text', { operator: Operator.Or })
      : ftsQuery;

    let queryBuilder = this.table.query().fullTextSearch(query).limit(limit);

    if (filter) {
      const whereClause = this.buildWhereClause(filter);
      if (whereClause) {
        queryBuilder = queryBuilder.where(whereClause);
      }
    }

    const results = await queryBuilder.toArray();

    return results.map((row: any) => ({
      ...this.rowToSearchResult(row),
      score: row._score !== undefined ? row._score : 0,
    }));
  }

  /**
   * Perform hybrid search using native LanceDB vector + FTS with RRF reranking.
   * Single I/O pass — faster than two parallel queries.
   */
  private async hybridSearch(
    vector: number[],
    ftsQuery: string | FullTextQuery,
    filter?: Record<string, any>,
    limit: number = 10,
    rrfK: number = 60
  ): Promise<SearchResult[]> {
    if (!this.table) {
      throw new Error('Table not initialized');
    }

    // Check for dimension mismatch
    const storedDim = await this.getStoredVectorDimension();
    if (storedDim !== null && storedDim !== vector.length) {
      throw dimensionMismatchError(vector.length, storedDim);
    }

    // Build the FTS query object if given a plain string
    const fts: string | FullTextQuery = typeof ftsQuery === 'string'
      ? new MatchQuery(ftsQuery, 'text', { operator: Operator.Or })
      : ftsQuery;

    // Get or create the RRF reranker (cached; rebuilt only if k changes).
    if (!this.rrfReranker || this.rrfRerankerK !== rrfK) {
      this.rrfReranker = await rerankers.RRFReranker.create(rrfK);
      this.rrfRerankerK = rrfK;
    }

    let queryBuilder = this.table
      .vectorSearch(vector)
      .fullTextSearch(fts)
      .rerank(this.rrfReranker)
      .limit(limit);

    if (filter) {
      const whereClause = this.buildWhereClause(filter);
      if (whereClause) {
        queryBuilder = queryBuilder.where(whereClause);
      }
    }

    const results = await queryBuilder.toArray();

    return results.map((row: any) => ({
      ...this.rowToSearchResult(row),
      score: row._relevance_score !== undefined ? row._relevance_score : (row._distance !== undefined ? row._distance : 0),
    }));
  }

  /**
   * Legacy text search using SQL LIKE. Used as fallback when FTS index is unavailable.
   */
  private async legacyTextSearch(
    textQuery: string,
    filter?: Record<string, any>,
    limit: number = 10
  ): Promise<SearchResult[]> {
    if (!this.table) {
      throw new Error('Table not initialized');
    }

    // Build where clause for text matching
    let whereClause = `text LIKE ${sqlText(`%${textQuery}%`)}`;

    // Add additional filters
    if (filter) {
      const additionalFilters = this.buildWhereClause(filter);
      if (additionalFilters) {
        whereClause = `${whereClause} AND ${additionalFilters}`;
      }
    }

    // Use query builder with where clause
    const results = await this.table
      .query()
      .where(whereClause)
      .limit(limit)
      .toArray();

    return results.map((row: any) => ({
      ...this.rowToSearchResult(row),
      score: 0, // No similarity score for text-only search
    }));
  }

  /**
   * Legacy hybrid search using manual RRF. Used as fallback when FTS index is unavailable.
   */
  private async legacyHybridSearch(
    vector: number[],
    textQuery: string,
    filter?: Record<string, any>,
    limit: number = 10,
    rrfK: number = 60
  ): Promise<SearchResult[]> {
    const expandedLimit = limit * 3;

    // Run both searches in parallel
    const [vectorResults, textResults] = await Promise.all([
      this.vectorSearch(vector, filter, expandedLimit),
      this.legacyTextSearch(textQuery, filter, expandedLimit),
    ]);

    // RRF constant (commonly 60) — caller-supplied, defaults to 60.
    const k = rrfK;

    // Build score map: chunkId -> { result, rrfScore }
    const scoreMap = new Map<string, { result: SearchResult; rrfScore: number }>();

    // Add vector results with RRF scores
    for (let i = 0; i < vectorResults.length; i++) {
      const result = vectorResults[i];
      const rrfScore = 1 / (k + i + 1);
      scoreMap.set(result.chunkId, { result, rrfScore });
    }

    // Add text results, merging RRF scores for duplicates
    for (let i = 0; i < textResults.length; i++) {
      const result = textResults[i];
      const rrfScore = 1 / (k + i + 1);
      const existing = scoreMap.get(result.chunkId);
      if (existing) {
        existing.rrfScore += rrfScore;
      } else {
        scoreMap.set(result.chunkId, { result, rrfScore });
      }
    }

    // Sort by combined RRF score (higher is better) and take top results
    const merged = Array.from(scoreMap.values())
      .sort((a, b) => b.rrfScore - a.rrfScore)
      .slice(0, limit)
      .map(({ result, rrfScore }) => ({
        ...result,
        score: rrfScore,
      }));

    return merged;
  }

  /**
   * Fetch chunks for a specific document without requiring a vector or text
   * query. Used by code paths that just want to read the indexed text (e.g.
   * tag-fill extractor) — `search()` requires either a vector or FTS input
   * and returns [] otherwise. This method bypasses that constraint.
   *
   * A failed read gives [], as if the document had no text. Pass `strict` to
   * get the error instead. `pages` limits the read to those pages.
   */
  async findByDocument(
    documentId: string,
    limit = 60,
    { strict = false, pages }: { strict?: boolean; pages?: number[] } = {},
  ): Promise<SearchResult[]> {
    if (!this.db || !this.table) {
      if (strict) throw new Error('the chunk table is not open');
      return [];
    }
    try {
      await this.refresh();
      const rows = await this.table
        .query()
        .where(`document_id = ${sqlText(documentId)}${pages ? ` AND page_number IN (${pages.join(', ')})` : ''}`)
        .limit(limit)
        .toArray();
      return rows.map((r) => this.rowToSearchResult(r));
    } catch (error) {
      console.warn(`[VectorStore] findByDocument(${documentId}) failed: ${error instanceof Error ? error.message : String(error)}`);
      if (strict) throw error;
      return [];
    }
  }

  /**
   * Delete all chunks associated with a specific document.
   */
  async deleteByDocument(documentId: string): Promise<void> {
    if (!this.db) {
      throw new Error('VectorStore not initialized. Call initialize() first.');
    }

    if (!this.table) {
      // Table doesn't exist yet, nothing to delete
      return;
    }

    try {
      await this.refresh();
      await this.table.delete(`document_id = ${sqlText(documentId)}`);
    } catch (error) {
      throw new Error(`Failed to delete chunks for document ${documentId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Stamp the document-level readiness score onto every chunk row of a
   * document. Runs after the verification stage (chunks are already
   * inserted with readiness_score = -1). Adds the column on older tables
   * that predate it.
   */
  async stampReadinessScore(documentId: string, score: number): Promise<void> {
    if (!this.db || !this.table) return;

    try {
      await this.refresh();
      const schema = await this.table.schema();
      const hasColumn = schema.fields.some((f: { name: string }) => f.name === 'readiness_score');
      if (!hasColumn) {
        logger.info('Adding readiness_score column to LanceDB table');
        await this.table.addColumns([{ name: 'readiness_score', valueSql: '-1' }]);
      }
      await this.table.update({
        where: `document_id = ${sqlText(documentId)}`,
        values: { readiness_score: score },
      });
    } catch (error) {
      // Non-fatal — the Document row still carries the score.
      logger.warn('Failed to stamp readiness score on chunks', {
        documentId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Stamp the draft-detector record status on every chunk of a document.
   * Adds the `record_status` column on tables that predate it. 'unknown' is
   * stored as '' (the column's absent value). Non-fatal like the readiness
   * stamp — the Document.tags row still carries the status.
   */
  async stampRecordStatus(documentId: string, status: 'filed' | 'draft' | 'unknown'): Promise<void> {
    if (!this.db || !this.table) return;

    try {
      await this.refresh();
      const schema = await this.table.schema();
      const hasColumn = schema.fields.some((f: { name: string }) => f.name === 'record_status');
      if (!hasColumn) {
        logger.info('Adding record_status column to LanceDB table');
        await this.table.addColumns([{ name: 'record_status', valueSql: "''" }]);
      }
      const value = status === 'unknown' ? '' : status;
      await this.table.update({
        where: `document_id = ${sqlText(documentId)}`,
        values: { record_status: value },
      });
    } catch (error) {
      logger.warn('Failed to stamp record status on chunks', {
        documentId,
        status,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Re-stamp `case_id` / `case_number` on every chunk of the given documents.
   *
   * Chunks denormalize their case at index time, so moving a filing to another
   * case in SQL leaves its already-indexed chunks pointing at the old one:
   * case-scoped search keeps returning them under the source case, and the
   * displayed case number is wrong. This is the vector-store half of that move.
   *
   * Returns the number of documents stamped so the caller can log it. Unlike
   * the readiness stamps this RETHROWS: a caller that has already committed a
   * SQL move needs to know the two stores have diverged — LanceDB can't join
   * the SQL transaction, so the failure has to surface rather than vanish into
   * a warning.
   */
  async stampCaseAssignment(
    documentIds: string[],
    caseId: string,
    caseNumber: string,
  ): Promise<number> {
    if (documentIds.length === 0) return 0;
    // Deliberately NOT folded into the check above: "nothing to stamp" and
    // "the store is unavailable" are opposite outcomes. Returning 0 for the
    // second would tell the caller the re-stamp succeeded while the chunks
    // still carry the old case — precisely the silent divergence this method
    // exists to prevent.
    if (!this.db || !this.table) {
      throw new Error('VectorStore not initialized — cannot re-stamp chunk case assignment');
    }

    await this.refresh();
    // Chunked IN-lists, same bound as stampPageScores.
    const IN_CHUNK = 500;
    for (let i = 0; i < documentIds.length; i += IN_CHUNK) {
      const slice = documentIds.slice(i, i + IN_CHUNK);
      await this.table.update({
        where: `document_id IN (${sqlTextList(slice)})`,
        values: { case_id: caseId, case_number: caseNumber },
      });
    }
    logger.info('Re-stamped chunk case assignment', {
      documents: documentIds.length,
      caseId,
    });
    return documentIds.length;
  }

  /**
   * Stamp PER-PAGE readiness scores onto a document's chunk rows (readiness
   * v2 Phase 3): every chunk inherits its page's score. Bucketed by score
   * value — most documents collapse to a handful of updates (e.g. 95 for
   * text pages, 80 for OCR pages, 0 for gaps) instead of one update per
   * page. IN-lists are chunked to keep the SQL bounded. Non-fatal.
   */
  async stampPageScores(
    documentId: string,
    pageScores: Array<{ pageNumber: number; score: number }>,
  ): Promise<void> {
    if (!this.db || !this.table || pageScores.length === 0) return;
    try {
      await this.refresh();
      const schema = await this.table.schema();
      const hasColumn = schema.fields.some((f: { name: string }) => f.name === 'readiness_score');
      if (!hasColumn) {
        logger.info('Adding readiness_score column to LanceDB table');
        await this.table.addColumns([{ name: 'readiness_score', valueSql: '-1' }]);
      }

      const byScore = new Map<number, number[]>();
      for (const p of pageScores) {
        const list = byScore.get(p.score) ?? [];
        list.push(p.pageNumber);
        byScore.set(p.score, list);
      }

      const IN_CHUNK = 500;
      for (const [score, pageNums] of byScore) {
        for (let i = 0; i < pageNums.length; i += IN_CHUNK) {
          const slice = pageNums.slice(i, i + IN_CHUNK);
          await this.table.update({
            where: `document_id = ${sqlText(documentId)} AND page_number IN (${slice.join(', ')})`,
            values: { readiness_score: score },
          });
        }
      }
      logger.info('Stamped per-page chunk scores', {
        documentId,
        pages: pageScores.length,
        buckets: byScore.size,
      });
    } catch (error) {
      logger.warn('Failed to stamp per-page chunk scores', {
        documentId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Delete chunks for specific pages of a document.
   * Used for selective page reindexing without clearing the entire document.
   * `keepExhibits` names exhibit rows that stay: all of a page, or one image
   * by the end of its path.
   */
  async deleteByPages(
    documentId: string,
    pageNumbers: number[],
    keepExhibits: { pages?: number[]; pathEndings?: string[] } = {},
  ): Promise<void> {
    if (!this.db) {
      throw new Error('VectorStore not initialized. Call initialize() first.');
    }

    if (!this.table || pageNumbers.length === 0) {
      return;
    }

    try {
      await this.refresh();
      const pageList = pageNumbers.join(', ');
      const kept: string[] = [];
      if (keepExhibits.pages?.length) kept.push(`page_number IN (${keepExhibits.pages.join(', ')})`);
      for (const ending of keepExhibits.pathEndings ?? []) kept.push(`ends_with(exhibit_path, ${sqlText(ending)})`);
      // IS NOT TRUE: a null in either column must not save a row.
      const keep = kept.length > 0 ? ` AND ((is_exhibit AND (${kept.join(' OR ')})) IS NOT TRUE)` : '';
      await this.table.delete(`document_id = ${sqlText(documentId)} AND page_number IN (${pageList})${keep}`);
    } catch (error) {
      throw new Error(`Failed to delete chunks for pages [${pageNumbers.join(', ')}] of document ${documentId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Put new chunks in the place of the old chunks of `pages`, and move the
   * numbers of the later rows. Order: delete, move, insert. A stop on the way
   * leaves a gap in the numbers, never a wrong neighbour. One document at a time.
   */
  async replacePages(
    documentId: string,
    pages: number[],
    chunks: EmbeddedChunk[],
    keepExhibits: { pages?: number[]; pathEndings?: string[] } = {},
  ): Promise<void> {
    const key = `${this.config.dbPath}|${documentId}`;
    const before = replacing.get(key) ?? Promise.resolve();
    const mine = before.then(async () => {
      const plan = await this.planPages(documentId, pages, chunks);
      await this.deleteByPages(documentId, pages, keepExhibits);
      await this.insertChunks(plan && await this.moveChunkNumbers(documentId, plan.moved) ? plan.chunks : chunks);
    });
    const settled = mine.catch(() => undefined);
    replacing.set(key, settled);
    try {
      await mine;
    } finally {
      if (replacing.get(key) === settled) replacing.delete(key);
    }
  }

  /** Null: no plan. The repair goes on, and the quote check then joins no chunks in this document. */
  private async planPages(documentId: string, pages: number[], chunks: EmbeddedChunk[]) {
    const own = chunks.filter(c => !c.metadata.isExhibit);
    if (!this.table || own.length === 0) return null;
    try {
      await this.refresh();
      const rows = await this.table.query()
        .select(['id', 'page_number', 'chunk_index', 'block_type'])
        .where(`document_id = ${sqlText(documentId)} AND is_exhibit IS NOT TRUE`)
        .toArray();
      const numbers = planChunkNumbers(
        rows.map((r: any) => ({ page: Number(r.page_number), index: Number(r.chunk_index), copy: r.block_type === 'page_ocr' })),
        new Set(pages),
        own.map(c => ({ page: c.metadata.pageNumber, index: c.metadata.chunkIndex, copy: c.metadata.blockType === 'page_ocr' })),
      );
      const numberOf = new Map(own.map((c, i) => [c, numbers.fresh[i]]));
      return {
        moved: rows.flatMap((r: any, i: number) => {
          const chunk_index = numbers.old[i];
          return chunk_index === undefined || chunk_index === Number(r.chunk_index) ? [] : [{ id: r.id as string, chunk_index }];
        }),
        chunks: chunks.map(c => (numberOf.has(c)
          ? { ...c, metadata: { ...c.metadata, chunkIndex: numberOf.get(c)! } }
          : c)),
      };
    } catch (error) {
      logger.warn('No chunk numbers planned for a page repair', {
        documentId, error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /** One table version: all rows move or none. Writes only this column, and adds no row. */
  private async moveChunkNumbers(documentId: string, moved: Array<{ id: string; chunk_index: number }>): Promise<boolean> {
    if (!this.table || moved.length === 0) return true;
    try {
      await this.refresh();
      await this.table.mergeInsert('id').whenMatchedUpdateAll().execute(moved);
      return true;
    } catch (error) {
      logger.warn('Chunk numbers of later pages did not move', {
        documentId, error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /**
   * Build a WHERE clause from filter object.
   */
  private buildWhereClause(filter: Record<string, any>): string {
    const conditions: string[] = [];

    // Subset scoping wins over the single-case form and is never ANDed with
    // it — the two together are unsatisfiable. Emitted as `IN (…)` even for a
    // one-element list so the clause shape is stable.
    if (Array.isArray(filter.caseIds) && filter.caseIds.length > 0) {
      const ids = filter.caseIds.filter((id: unknown) => typeof id === 'string' && id.length > 0);
      if (ids.length > 0) conditions.push(`case_id IN (${sqlTextList(ids)})`);
    } else if (filter.caseId) {
      conditions.push(`case_id = ${sqlText(filter.caseId)}`);
    }

    if (filter.documentId) {
      conditions.push(`document_id = ${sqlText(filter.documentId)}`);
    }

    if (Array.isArray(filter.pages) && filter.pages.length > 0) {
      conditions.push(`page_number IN (${filter.pages.map(Number).join(', ')})`);
    }

    if (filter.isExhibit !== undefined) {
      conditions.push(`is_exhibit = ${filter.isExhibit}`);
    }

    if (filter.pageNumber !== undefined) {
      conditions.push(`page_number = ${filter.pageNumber}`);
    }

    if (filter.filingType) {
      conditions.push(`filing_type = ${sqlText(filter.filingType)}`);
    }

    if (filter.caseNumber) {
      conditions.push(`case_number = ${sqlText(filter.caseNumber)}`);
    }

    if (filter.documentType) {
      conditions.push(`document_type = ${sqlText(filter.documentType)}`);
    }

    // Record status: 'filed' excludes drafts AND unknown rows (only stamped
    // filings pass); 'draft' returns drafts only; 'any' / absent = no filter.
    // Rows indexed before the column existed read as '' via the schema
    // default, so `record_status != 'draft'` would also be safe here.
    if (filter.recordStatus === 'filed' || filter.recordStatus === 'draft') {
      conditions.push(`record_status = ${sqlText(filter.recordStatus)}`);
    } else if (filter.recordStatus === 'not-draft') {
      conditions.push(`record_status != 'draft'`);
    }

    // Raw SQL from a caller. Checked and put in brackets, so an OR in it cannot
    // cancel a condition above (docs/tasks/88).
    conditions.push(...guardClauses(filter._rawWhere));

    return conditions.join(' AND ');
  }

  /**
   * Convert a LanceDB row to a SearchResult.
   */
  private rowToSearchResult(row: any): SearchResult {
    return {
      chunkId: row.id,
      text: row.text,
      metadata: {
        documentId: row.document_id,
        caseId: row.case_id,
        pageNumber: row.page_number,
        chunkIndex: row.chunk_index,
        isExhibit: row.is_exhibit,
        exhibitPath: row.exhibit_path && row.exhibit_path !== '' ? row.exhibit_path : undefined,
        filingId: row.filing_id && row.filing_id !== '' ? row.filing_id : undefined,
        filingType: row.filing_type && row.filing_type !== '' ? row.filing_type : undefined,
        volumeNumber: row.volume_number && row.volume_number !== 0 ? row.volume_number : undefined,
        caseNumber: row.case_number && row.case_number !== '' ? row.case_number : undefined,
        documentType: row.document_type && row.document_type !== '' ? row.document_type : undefined,
        startLine: row.start_line && row.start_line !== 0 ? row.start_line : undefined,
        endLine: row.end_line && row.end_line !== 0 ? row.end_line : undefined,
        annotations: row.annotations && row.annotations !== '' ? row.annotations : undefined,
        blockType: row.block_type && row.block_type !== '' ? row.block_type : undefined,
        headingPath: row.heading_path && row.heading_path !== '' ? row.heading_path : undefined,
        speakers: row.speakers && row.speakers !== '' ? row.speakers : undefined,
        tableMarkdown: row.table_markdown && row.table_markdown !== '' ? row.table_markdown : undefined,
        recordStatus: row.record_status === 'draft' || row.record_status === 'filed' ? row.record_status : undefined,
        ...(parseBlockOrders(row.block_orders) ? { blockOrders: parseBlockOrders(row.block_orders) } : {}),
      },
      score: row._distance !== undefined ? row._distance : 0,
    };
  }

  /**
   * Generate a unique ID for a chunk.
   */
  private generateId(): string {
    return `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * Check if a string is a valid regex pattern.
   */
  private isValidRegex(pattern: string): boolean {
    try {
      new RegExp(pattern);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Escape special regex characters in a string.
   */
  private escapeRegex(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /**
   * Close the database connection.
   */
  async close(): Promise<void> {
    // LanceDB connections are automatically managed
    this.db = null;
    this.table = null;
    this._hasFtsIndex = false;
    this.rrfReranker = null;
  }
}
