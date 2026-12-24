/**
 * The denominator that makes "proven" honest (task 23 items 5–6, REPORT-v12 §2a).
 *
 * `scan_for_pattern` can report an absence as proven. That claim is true *of the
 * index* and says nothing about the corpus. Measured 2026-09-08: 96 of 864
 * documents are indexed (11.1%), and per-case coverage ranges from 44.4% down to
 * 2.3% — so an operator scoped to the sparsest case who reads a corpus-wide
 * figure is off by roughly 5x. The denominator therefore has to be *scoped*:
 * this module resolves it for exactly the cases a scan actually covered.
 *
 * One source, deliberately. Task 24 will surface the same numbers in a
 * structured `completeness` object, and the report's requirement is that the
 * prose and the field agree. Two independent derivations would drift, and a
 * caller comparing them would trust the wrong one.
 *
 * ## The wording rule this module exists to enforce
 *
 * The word "proven" NEVER appears without its subject. `"the absence is proven"`
 * is banned outright; the sentence always names what the absence was proven
 * *from*. A coverage threshold was considered and rejected in principle: an
 * absence is proven of the corpus only at complete coverage, so any threshold
 * below 1.0 creates a cliff where the wording turns confident while the claim is
 * still false. The clause below has the same shape at 11% and at 100% — only the
 * numbers move, and at full coverage it reads as a corpus-wide proof on its own.
 */

import type { ToolExecutionContext } from './tool-types';
import { lancedbPath } from '@/lib/profiles';
import { sqlTextList } from '../vector/where-clause';
import { hasLiveChunks } from '../document-status';
import { pagesKnownWithoutText, type PartialDetectionPrisma } from '../ingestion/partial-detection';

const CHUNKS_TABLE = 'chunks';

/** Denominators are stable over a scan's paging window; re-reading per page is waste. */
const CACHE_TTL_MS = 60_000;

/**
 * Pages of the indexed documents (docs/tasks/96). INDEXED means that a document has
 * at least one chunk, so a page of it can still be outside every search.
 */
export interface PageFigures {
  pagesTotal: number;
  pagesWithChunk: number;
  /** No chunk: the page is known to be blank, or an image with no text. It was not searched. */
  pagesNoText: number;
  /** No chunk, and nothing says why. */
  pagesUnexplained: number;
  /** Indexed documents whose page count is not known. The figures leave them out. */
  documentsWithoutPageCount?: number;
}

/** `pages: null` never means 0: the reason says why the figures are not known. */
export interface PageFiguresResult {
  pages: PageFigures | null;
  pagesUnavailableReason?: string;
}

/** One indexed document, with its pages that have no chunk. */
export interface DocumentPages {
  documentId: string;
  caseId: string;
  fileName: string;
  pageCount: number | null;
  noTextPages: number[];
  unexplainedPages: number[];
}

export interface CorpusDenominator extends Partial<PageFiguresResult> {
  /** Documents with live chunks. A document under page repair is one of them. */
  documentsIndexed: number;
  documentsTotal: number;
  /** Indexed chunks in scope. `null` when the vector table could not be read. */
  indexedChunks: number | null;
  /** documentsIndexed / documentsTotal, 3 dp. `null` when the scope has no documents. */
  coverage: number | null;
  scope: 'corpus' | 'case' | 'cases';
  /**
   * Corpus-wide figures, present only when `scope !== 'corpus'`.
   *
   * A scoped answer needs BOTH denominators: the case's, because that is what
   * was searched, and the corpus's, because that is what a reader assumes when
   * they see a percentage. Without this, a caller wanting both recomputes one
   * by hand — and one did, carrying a remembered `11.1%` onto a denominator
   * that had moved to 873 documents (96/873 = 11.0%). Emitting both is what
   * stops that, and it is the same reason the scan quotes `scanned` next to
   * `indexedChunks` rather than trusting them to agree.
   */
  corpus?: {
    documentsIndexed: number;
    documentsTotal: number;
    coverage: number | null;
  };
  /** When these numbers were read. They are cached briefly, so this is not "now". */
  asOf: string;
}

interface CacheEntry {
  value: CorpusDenominator;
  expires: number;
}

const cache = new Map<string, CacheEntry>();

/** Exposed for tests — the cache is process-wide and would otherwise leak between cases. */
export function clearCorpusDenominatorCache(): void {
  cache.clear();
  pageCache = null;
  pageRead = null;
}

type DocumentPagesResult = { documents: DocumentPages[] } | { documents: null; reason: string };

let pageCache: { path: string; documents: DocumentPages[]; expires: number } | null = null;
/** The read under way, so that scans at the same time share it. */
let pageRead: { path: string; result: Promise<DocumentPagesResult> } | null = null;

/**
 * Each indexed document, with its pages that no search can read. What has a chunk
 * comes from LanceDB. PageCache and PageScore only explain a gap.
 */
export async function getDocumentPages(context: ToolExecutionContext): Promise<DocumentPagesResult> {
  const path = lancedbPath();
  if (pageCache && pageCache.path === path && pageCache.expires > Date.now()) return pageCache;
  if (pageRead?.path === path) return pageRead.result;

  const read = { path, result: readDocumentPages(context, path) };
  pageRead = read;
  try {
    return await read.result;
  } finally {
    if (pageRead === read) pageRead = null;
  }
}

async function readDocumentPages(context: ToolExecutionContext, path: string): Promise<DocumentPagesResult> {
  try {
    const all = await context.database.document.findMany({
      select: { id: true, caseId: true, fileName: true, pageCount: true, status: true },
    });
    const live = all.filter((d) => hasLiveChunks(d.status));

    const lancedb = await import('@lancedb/lancedb');
    const table = await (await lancedb.connect(path)).openTable(CHUNKS_TABLE);
    const rows = await table.query().select(['document_id', 'page_number']).toArray();
    if (rows.length === 0 && live.length > 0) {
      return { documents: null, reason: `the vector table has no chunks, but ${live.length} documents are indexed` };
    }
    const withChunk = new Map<string, Set<number>>();
    for (const row of rows) {
      const id = String(row.document_id);
      if (!withChunk.has(id)) withChunk.set(id, new Set());
      withChunk.get(id)!.add(Number(row.page_number));
    }

    const documents: DocumentPages[] = live.map((d) => {
      const found = withChunk.get(d.id);
      const gaps: number[] = [];
      for (let page = 1; page <= (d.pageCount ?? 0); page++) if (!found?.has(page)) gaps.push(page);
      return {
        documentId: d.id, caseId: d.caseId, fileName: d.fileName, pageCount: d.pageCount || null,
        noTextPages: [], unexplainedPages: gaps,
      };
    });
    const withGaps = documents.filter((d) => d.unexplainedPages.length > 0);
    if (withGaps.length > 0) {
      const noText = await pagesKnownWithoutText(
        context.database as unknown as PartialDetectionPrisma, withGaps.map((d) => d.documentId));
      for (const d of withGaps) {
        const known = noText.get(d.documentId);
        d.noTextPages = d.unexplainedPages.filter((page) => known?.has(page));
        d.unexplainedPages = d.unexplainedPages.filter((page) => !known?.has(page));
      }
    }

    pageCache = { path, documents, expires: Date.now() + CACHE_TTL_MS };
    return pageCache;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    context.logger?.warn?.('page figures unavailable', { reason });
    return { documents: null, reason: `the pages could not be read: ${reason}` };
  }
}

/** Add up documents. With `only`, count those pages and no others. */
export function sumPages(documents: DocumentPages[], only?: number[]): PageFigures {
  const wanted = only && new Set(only);
  const count = (pages: number[]) => (wanted ? pages.filter((p) => wanted.has(p)).length : pages.length);
  const sum = { pagesTotal: 0, pagesWithChunk: 0, pagesNoText: 0, pagesUnexplained: 0 };
  let unknown = 0;
  for (const d of documents) {
    if (d.pageCount === null) { unknown++; continue; }
    const pageCount = d.pageCount;
    const total = wanted ? [...wanted].filter((p) => p >= 1 && p <= pageCount).length : pageCount;
    const noText = count(d.noTextPages);
    const unexplained = count(d.unexplainedPages);
    sum.pagesTotal += total;
    sum.pagesNoText += noText;
    sum.pagesUnexplained += unexplained;
    sum.pagesWithChunk += total - noText - unexplained;
  }
  return { ...sum, ...(unknown > 0 ? { documentsWithoutPageCount: unknown } : {}) };
}

/** The page figures for some cases, one document, or some of its pages. */
export async function getPageFigures(
  context: ToolExecutionContext,
  scope: { caseIds?: string[]; documentId?: string; pages?: number[] },
): Promise<PageFiguresResult> {
  const read = await getDocumentPages(context);
  if (!read.documents) return { pages: null, pagesUnavailableReason: read.reason };
  const documents = read.documents.filter((d) =>
    (!scope.documentId || d.documentId === scope.documentId) &&
    (!scope.caseIds?.length || scope.caseIds.includes(d.caseId)));
  if (scope.documentId && documents.length === 0) {
    return { pages: null, pagesUnavailableReason: 'the document is not indexed' };
  }
  return { pages: sumPages(documents, scope.pages) };
}

function scopeKey(caseIds: string[] | undefined): string {
  if (!caseIds || caseIds.length === 0) return 'corpus';
  return [...caseIds].sort().join(',');
}

/**
 * Documents indexed vs present, and indexed chunks, for the scope a scan covered.
 *
 * Never throws: a caller that cannot get a denominator must still be able to
 * answer, and the clause builder below degrades to wording that makes the
 * missing denominator explicit rather than omitting it silently.
 */
export async function getCorpusDenominator(
  context: ToolExecutionContext,
  caseIds?: string[],
): Promise<CorpusDenominator | null> {
  // Each profile has its own store.
  const key = `${lancedbPath()}|${scopeKey(caseIds)}`;
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;

  try {
    const where = caseIds && caseIds.length > 0 ? { caseId: { in: caseIds } } : {};

    // Grouped by observed status, never an assumed list. `Document.status` is a
    // bare String with no enum, and the live corpus uses `DISCOVERED` — which is
    // absent from the four conventional values. Counting only the four would
    // drop 768 of 864 documents from the denominator.
    const groups: any[] = await context.database.document.groupBy({
      by: ['status'],
      _count: { _all: true },
      ...(caseIds && caseIds.length > 0 ? { where } : {}),
    } as any);

    let documentsTotal = 0;
    let documentsIndexed = 0;
    for (const g of groups) {
      const n = g._count?._all ?? 0;
      documentsTotal += n;
      if (hasLiveChunks(String(g.status))) documentsIndexed += n;
    }

    const scope: CorpusDenominator['scope'] =
      !caseIds || caseIds.length === 0 ? 'corpus' : caseIds.length === 1 ? 'case' : 'cases';

    // A scoped answer also carries the corpus-wide figures, so a caller never
    // has to recompute or remember them. Recursion is safe and cheap: the
    // corpus call takes the `caseIds === undefined` branch and is cached under
    // its own key, so a page of scoped scans pays for it once.
    let corpus: CorpusDenominator['corpus'];
    if (scope !== 'corpus') {
      const whole = await getCorpusDenominator(context);
      if (whole) {
        corpus = {
          documentsIndexed: whole.documentsIndexed,
          documentsTotal: whole.documentsTotal,
          coverage: whole.coverage,
        };
      }
    }

    const value: CorpusDenominator = {
      documentsIndexed,
      documentsTotal,
      indexedChunks: await countChunks(context, caseIds),
      coverage: documentsTotal ? Math.round((documentsIndexed / documentsTotal) * 1000) / 1000 : null,
      scope,
      ...(corpus ? { corpus } : {}),
      ...(await getPageFigures(context, { caseIds })),
      asOf: new Date().toISOString(),
    };

    cache.set(key, { value, expires: Date.now() + CACHE_TTL_MS });
    return value;
  } catch (err) {
    context.logger?.warn?.('corpus denominator unavailable', {
      reason: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

async function countChunks(
  context: ToolExecutionContext,
  caseIds?: string[],
): Promise<number | null> {
  try {
    const lancedb = await import('@lancedb/lancedb');
    const conn = await lancedb.connect(lancedbPath());
    const table = await conn.openTable(CHUNKS_TABLE);

    const total =
      caseIds && caseIds.length > 0
        ? await table.countRows(`case_id IN (${sqlTextList(caseIds)})`)
        : await table.countRows();

    // A zero chunk count where documents are indexed is a contradiction between
    // two stores, not a measurement. Reporting it would put a zero denominator
    // into a sentence a reader is meant to rely on. See corpus-status.ts.
    return total === 0 ? null : total;
  } catch (err) {
    context.logger?.warn?.('corpus denominator could not count chunks', {
      reason: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * The clause that replaces `"the absence is proven, not merely unreached"`.
 *
 * Always names the subject. Shapes, in order of how much is known:
 *
 *  - full coverage  → "proven absent from all 35,890 indexed chunks, spanning all 54 documents in this case"
 *  - partial        → "proven absent from the 380 indexed chunks of this case, spanning 6 of 258 documents (2.3% indexed)"
 *  - chunks unknown → "proven absent from the indexed chunks of 6 of 258 documents (2.3% indexed)"
 *  - nothing known  → "proven absent from the index that was searched, whose coverage of the corpus could not be determined"
 *
 * The last shape is deliberately awkward: a denominator that could not be read
 * should read as a gap, not as an unqualified proof.
 *
 * The pages with no searchable text come last (docs/tasks/96): "all documents" is
 * not "all pages".
 */
export function provenAbsenceClause(den: CorpusDenominator | null): string {
  if (!den || den.documentsTotal === 0) {
    return (
      'proven absent from the index that was searched, whose coverage of the corpus ' +
      'could not be determined'
    );
  }

  const noun =
    den.scope === 'corpus' ? 'the corpus' : den.scope === 'case' ? 'this case' : 'these cases';
  const docs = den.documentsTotal.toLocaleString('en-US');
  const idx = den.documentsIndexed.toLocaleString('en-US');
  const chunks = den.indexedChunks?.toLocaleString('en-US');
  const complete = den.documentsIndexed === den.documentsTotal;
  const pages = pagesClause(den, noun);

  if (complete) {
    // Reads as a corpus-wide proof on its own, with no rule firing.
    return chunks
      ? `proven absent from all ${chunks} indexed chunks, spanning all ${docs} documents in ${noun}${pages}`
      : `proven absent from the index, which covers all ${docs} documents in ${noun}${pages}`;
  }

  const pct = den.coverage === null ? null : `${(den.coverage * 100).toFixed(1)}% indexed`;
  let tail = `spanning ${idx} of ${docs} documents${pct ? ` (${pct})` : ''}`;

  // A scoped clause names the corpus-wide figure too. A caller who needs both
  // must otherwise recompute one, and the percentage is the half that gets
  // remembered rather than recomputed — which is exactly how a `11.1%` written
  // against 864 documents survived onto a corpus of 873.
  if (den.corpus && den.corpus.documentsTotal > 0) {
    const cIdx = den.corpus.documentsIndexed.toLocaleString('en-US');
    const cDocs = den.corpus.documentsTotal.toLocaleString('en-US');
    const cPct =
      den.corpus.coverage === null ? '' : `, ${(den.corpus.coverage * 100).toFixed(1)}%`;
    tail += `; ${cIdx} of ${cDocs} corpus-wide${cPct}`;
  }
  tail += pages;

  return chunks
    ? `proven absent from the ${chunks} indexed chunks of ${noun}, ${tail}`
    : `proven absent from the indexed chunks of ${noun}, ${tail}`;
}

function pagesClause(den: CorpusDenominator, noun: string): string {
  if (den.pages === undefined) return '';
  if (den.pages === null) return '; the pages without searchable text could not be counted';
  const { pagesTotal, pagesWithChunk, documentsWithoutPageCount: unknown } = den.pages;
  if (pagesTotal === 0) return '';
  // After the corpus-wide figure, "those documents" would name the wrong ones.
  const which = den.corpus && den.documentsIndexed !== den.documentsTotal
    ? `the ${den.documentsIndexed.toLocaleString('en-US')} documents of ${noun}`
    : 'those documents';
  return (
    `; ${(pagesTotal - pagesWithChunk).toLocaleString('en-US')} of ${pagesTotal.toLocaleString('en-US')} ` +
    `pages in ${which} have no searchable text` +
    (unknown ? `, and ${unknown} ${unknown === 1 ? 'has' : 'have'} no page count` : '')
  );
}
