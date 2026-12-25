/**
 * StructuredChunker — block-aware chunking (PLAN-ss-docparse §6 + §6.2).
 *
 * ITextChunker drop-in that chunks structurally when a page carries
 * DocparseBlocks (set by the structure stage) and DELEGATES to the wrapped
 * chunker for pages without blocks. When no page has blocks the entire call
 * is delegated — byte-identical to today (§6.1 non-regression posture).
 *
 * §6.2 decisions implemented:
 *  - assembly: sacPrefix + headingContext + '\n' + body — the same shape
 *    the legacy chunker produces, with REAL headings instead of regex ones
 *  - budgets: prefix is SUBTRACTED from the body budget (fixes the legacy
 *    stacking bug); documentSummary bounded; headingContext capped with
 *    word-boundary middle truncation; the body is never shrunk to make room
 *  - furniture/seal/signature blocks are excluded from chunk text
 *  - tables are atomic up to TABLE_MAX_CHARS (their own ceiling — the prose
 *    cap would fragment real tables); beyond it they split on row boundaries
 *    with the header row repeated per fragment
 *  - dedup is structural: heading blocks set context and are not re-emitted
 *    as body, so a chunk never contains its own heading twice
 *  - a heading that no chunk used is kept (task 93): it goes in front of the
 *    next chunk, or into its own 'heading' chunk at the end of the page
 */

import type { Chunk, ChunkMetadata, Exhibit, ITextChunker, PageText, SacContext } from './text-chunker';
import type { DocparseBlock } from './docparse-types';
import { createLogger } from '../logger';

const logger = createLogger('StructuredChunker');

// Char budgets (≈ tokens × 4, matching the corpus convention)
const PROSE_MAX_CHARS = 1000;      // same hard cap as the legacy chunker
const TABLE_MAX_CHARS = 2048;      // §6.2 decision 5 — atomic-table ceiling
const HEADING_MAX_CHARS = 192;     // ≈ 48 tokens
const SUMMARY_MAX_CHARS = 160;     // ≈ 40 tokens
const MIN_BODY_BUDGET = 300;       // floor so a huge prefix can't starve the body
const UNUSED_HEADINGS_MAX_CHARS = 400; // more than this in front of one chunk → own chunks

// Figure-chunk gate (task #13 phase 3a): figure OCR is the noisiest text in
// the corpus — a garbled caption must not become a searchable chunk. Both
// thresholds must pass; gated chunks stay Meta-View-only.
const FIGURE_MIN_CHARS = 40;
const FIGURE_MIN_ALPHA_RATIO = 0.55;

/** True when figure OCR text is clean enough to embed as its own chunk. */
export function figureTextEmbeddable(text: string): boolean {
  const t = text.trim();
  if (t.length < FIGURE_MIN_CHARS) return false;
  const alpha = t.replace(/[^a-zA-ZÀ-ɏ]/g, '').length;
  return alpha / t.length >= FIGURE_MIN_ALPHA_RATIO;
}

/** Word-boundary middle truncation: keeps both ends of a long heading. */
export function truncateMiddle(s: string, max: number): string {
  if (s.length <= max) return s;
  const keep = Math.floor((max - 1) / 2);
  const head = s.slice(0, keep).replace(/\s+\S*$/, '');
  const tail = s.slice(-keep).replace(/^\S*\s+/, '');
  return `${head} … ${tail}`;
}

/**
 * Splits text into pieces of at most `max` characters. Cuts at a line break in
 * the second half of a piece, else at a space there, else at `max`. Only the
 * white space at a cut is dropped.
 */
export function splitLongText(text: string, max: number): string[] {
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    const window = rest.slice(0, max + 1);
    let cut = window.lastIndexOf('\n');
    if (cut < max / 2) cut = window.search(/\s\S*$/);
    if (cut < max / 2) cut = max;
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}

function sentenceSplit(text: string, budget: number): string[] {
  const sentences = text.split(/(?<=[.?!;:])\s+/);
  const out: string[] = [];
  let cur = '';
  for (const s of sentences) {
    if (cur && cur.length + s.length + 1 > budget) {
      out.push(cur);
      cur = s;
    } else {
      cur = cur ? `${cur} ${s}` : s;
    }
    // pathological sentence longer than the budget: hard-wrap
    while (cur.length > budget) {
      out.push(cur.slice(0, budget));
      cur = cur.slice(budget);
    }
  }
  if (cur) out.push(cur);
  return out;
}

export class StructuredChunker implements ITextChunker {
  constructor(private inner: ITextChunker) {}

  async chunkPages(
    pages: PageText[],
    documentId: string,
    caseId: string,
    sacContext?: SacContext,
  ): Promise<Chunk[]> {
    // structureOnly pages (RR transcripts) carry blocks for Meta View but
    // MUST be chunked by the legacy path — byte-identity of RR chunk text
    // (PLAN-rr-structure item 8).
    const structured = pages.filter(p => !p.structureOnly && (p.blocks?.length ?? 0) > 0);
    if (structured.length === 0) {
      return this.inner.chunkPages(pages, documentId, caseId, sacContext);
    }
    const unstructured = pages.filter(p => p.structureOnly || (p.blocks?.length ?? 0) === 0);
    const innerChunks = unstructured.length > 0
      ? await this.inner.chunkPages(unstructured, documentId, caseId, sacContext)
      : [];

    const sacPrefix = this.buildSacPrefix(sacContext);
    const structuralChunks: Chunk[] = [];
    for (const page of structured) {
      structuralChunks.push(...this.chunkStructuredPage(page, documentId, caseId, sacPrefix));
    }

    // Merge in page order (stable within each source), renumber chunkIndex
    const tagged = [
      ...innerChunks.map((c, i) => ({ c, order: i })),
      ...structuralChunks.map((c, i) => ({ c, order: i })),
    ];
    // OCR copies come after all other chunks, so those keep the numbers that they
    // have without the copies. The quote check joins chunks by these numbers.
    const isCopy = (t: { c: Chunk }) => Number(t.c.metadata.blockType === 'page_ocr');
    tagged.sort((a, b) => isCopy(a) - isCopy(b)
      || a.c.metadata.pageNumber - b.c.metadata.pageNumber || a.order - b.order);
    tagged.forEach((t, i) => { t.c.metadata.chunkIndex = i; });

    logger.info('Structured chunking complete', {
      documentId,
      structuredPages: structured.length,
      delegatedPages: unstructured.length,
      chunks: tagged.length,
    });
    return tagged.map(t => t.c);
  }

  /** Same format as the legacy chunker's SAC prefix, with the summary
   * bounded (§6.2 decision 3 — the legacy version is unbounded). */
  private buildSacPrefix(context?: SacContext): string {
    if (!context) return '';
    const parts: string[] = [];
    if (context.caseName) parts.push(`Case: ${context.caseName}`);
    if (context.filingType) parts.push(`Filing: ${context.filingType}`);
    if (context.documentSummary) {
      parts.push(`Summary: ${truncateMiddle(context.documentSummary, SUMMARY_MAX_CHARS)}`);
    }
    if (parts.length === 0) return '';
    return `[${parts.join(' | ')}]\n\n`;
  }

  private chunkStructuredPage(
    page: PageText,
    documentId: string,
    caseId: string,
    sacPrefix: string,
  ): Chunk[] {
    const chunks: Chunk[] = [];
    const blocks = (page.blocks ?? []).filter(b => !b.ocrCopy);
    let heading = '';
    // The current heading block until a chunk uses it, and the older ones that
    // no chunk used.
    let openHeading: DocparseBlock | null = null;
    let unusedHeadings: DocparseBlock[] = [];
    let paraBuf: { text: string; order: number; bbox: DocparseBlock['bbox']; type: string }[] = [];

    const unionBbox = (boxes: DocparseBlock['bbox'][]): [number, number, number, number] | undefined => {
      const real = boxes.filter((b): b is [number, number, number, number] => b !== null && b !== undefined);
      if (real.length === 0) return undefined;
      return [
        Math.min(...real.map(b => b[0])),
        Math.min(...real.map(b => b[1])),
        Math.max(...real.map(b => b[2])),
        Math.max(...real.map(b => b[3])),
      ];
    };

    // Structure metadata rides on every chunk (task #13 phase 1): the
    // dominant block type, the heading context (also inside the text —
    // stored separately for filters/breadcrumbs), and the contributing
    // block orders + union bbox for deep-links.
    const meta = (m?: { blockType?: string; orders?: number[]; bboxes?: DocparseBlock['bbox'][]; noHeadingPath?: boolean }): ChunkMetadata => ({
      documentId,
      caseId,
      pageNumber: page.pageNumber,
      chunkIndex: 0, // renumbered by caller
      isExhibit: false,
      ...(m?.blockType ? { blockType: m.blockType } : {}),
      ...(heading && !m?.noHeadingPath ? { headingPath: heading } : {}),
      ...(m?.orders?.length ? { blockOrders: m.orders } : {}),
      ...(m?.bboxes ? (() => { const u = unionBbox(m.bboxes); return u ? { blockBbox: u } : {}; })() : {}),
    });

    const prefixFor = (h: string) => sacPrefix + (h ? `${h}\n` : '');
    const bodyBudget = (h: string) =>
      Math.max(MIN_BODY_BUDGET, PROSE_MAX_CHARS - prefixFor(h).length);

    const headingText = (b: DocparseBlock) => b.text.replace(/\n+/g, ' ').trim();

    /** Writes the unused headings as their own chunks. */
    const emitUnusedHeadings = () => {
      const budget = Math.max(MIN_BODY_BUDGET, PROSE_MAX_CHARS - sacPrefix.length);
      let group: DocparseBlock[] = [];
      const flush = () => {
        for (const piece of splitLongText(group.map(headingText).join('\n'), budget)) {
          chunks.push({
            text: sacPrefix + piece,
            metadata: meta({
              blockType: 'heading',
              orders: group.map(b => b.order),
              bboxes: group.map(b => b.bbox),
              noHeadingPath: true,
            }),
          });
        }
        group = [];
      };
      let size = 0;
      for (const b of unusedHeadings) {
        const len = headingText(b).length + 1;
        if (group.length > 0 && size + len > budget) {
          flush();
          size = 0;
        }
        group.push(b);
        size += len;
      }
      flush();
      unusedHeadings = [];
    };

    /**
     * Adds a chunk under the current heading. Unused headings go in front of
     * it. They are not counted in the body budget, so no split point moves.
     */
    const pushChunk = (body: string, metadata: ChunkMetadata) => {
      let unused = unusedHeadings.map(b => `${headingText(b)}\n`).join('');
      if (unused.length > UNUSED_HEADINGS_MAX_CHARS) {
        emitUnusedHeadings();
        unused = '';
      }
      chunks.push({ text: sacPrefix + unused + (heading ? `${heading}\n` : '') + body, metadata });
      unusedHeadings = [];
      openHeading = null;
    };

    const flushParas = () => {
      if (paraBuf.length === 0) return;
      const budget = bodyBudget(heading);
      let cur = '';
      // Provenance of the blocks contributing to `cur` — reset per emit.
      let contrib: typeof paraBuf = [];
      const emit = (body: string) => {
        if (!body.trim()) return;
        const types = new Set(contrib.map(c => c.type));
        pushChunk(body, meta({
          blockType: types.has('footnote') && types.size === 1 ? 'footnote' : 'paragraph',
          orders: contrib.map(c => c.order),
          bboxes: contrib.map(c => c.bbox),
        }));
      };
      for (const para of paraBuf) {
        const pieces = para.text.length > budget ? sentenceSplit(para.text, budget) : [para.text];
        for (const piece of pieces) {
          if (cur && cur.length + piece.length + 1 > budget) {
            emit(cur);
            cur = piece;
            contrib = [para];
          } else {
            cur = cur ? `${cur}\n${piece}` : piece;
            if (!contrib.includes(para)) contrib.push(para);
          }
        }
      }
      emit(cur);
      paraBuf = [];
    };

    const emitTable = (block: DocparseBlock) => {
      const text = block.text.trim();
      if (!text) return;
      const tableMeta = () => ({
        ...meta({ blockType: 'table', orders: [block.order], bboxes: [block.bbox] }),
        // Markdown rides as metadata (synthesis/rendering form, §6.3 item 7
        // amended) — the embedded text stays the normalized cellText.
        ...(block.markdown ? { tableMarkdown: block.markdown } : {}),
      });
      if (text.length <= TABLE_MAX_CHARS) {
        pushChunk(text, tableMeta());
        return;
      }
      // Split on row boundaries, repeating the header row per fragment so
      // every fragment is self-explanatory (§6 item 2).
      const lines = text.split('\n');
      const header = lines[0];
      let rows: string[] = [];
      const flushRows = () => {
        if (rows.length === 0) return;
        pushChunk([header, ...rows].join('\n'), tableMeta());
        rows = [];
      };
      let size = header.length;
      for (const line of lines.slice(1)) {
        if (size + line.length + 1 > TABLE_MAX_CHARS && rows.length > 0) {
          flushRows();
          size = header.length;
        }
        rows.push(line);
        size += line.length + 1;
      }
      flushRows();
    };

    for (const block of blocks) {
      switch (block.type) {
        case 'heading':
          flushParas();
          if (openHeading) unusedHeadings.push(openHeading);
          heading = truncateMiddle(headingText(block), HEADING_MAX_CHARS);
          openHeading = heading ? block : null;
          break;
        case 'table':
          flushParas();
          emitTable(block);
          break;
        case 'paragraph':
        case 'footnote': // footnotes carry citations — included (§6.2 decision 6)
        case 'unknown':
          if (block.text.trim()) {
            paraBuf.push({ text: block.text.trim(), order: block.order, bbox: block.bbox, type: block.type });
          }
          break;
        case 'figure':
          // Figures with CLEAN OCR text become their own searchable chunks
          // (phase 3a) — separate rows, never merged into prose (merging
          // would rewrite neighbouring chunk text and invalidate its
          // embedding). block_type='figure' is demoted post-rerank.
          if (figureTextEmbeddable(block.text)) {
            flushParas();
            for (const piece of splitLongText(block.text.trim(), TABLE_MAX_CHARS)) {
              pushChunk('Figure: ' + piece, meta({ blockType: 'figure', orders: [block.order], bboxes: [block.bbox] }));
            }
          }
          break;
        // furniture and marks are excluded from chunk text (§6.2 decision 6)
        case 'page_header':
        case 'page_footer':
        case 'page_number':
        case 'seal':
        case 'signature':
          break;
      }
    }
    flushParas();

    // A page with no chunk at all goes to the fallback below, headings included.
    if (openHeading) unusedHeadings.push(openHeading);
    if (chunks.length > 0) emitUnusedHeadings();

    // LAST RESORT: a page that produced no chunks is unindexable, and no
    // amount of re-embedding changes that — which is exactly what the Fix
    // Partial repair loop reports, three times, before giving up:
    //
    //   "Re-embedded successfully but the page still did not appear in the index"
    //
    // The dedup above is structural on purpose (a heading sets context and is
    // not re-emitted as body, so a chunk never contains its own heading
    // twice), and `signature` blocks are excluded as furniture. Both are right
    // for a page that also has prose. On a page that has ONLY those, they
    // combine to emit nothing.
    //
    // Three shapes hit this in the real corpus, all of them legitimate,
    // citable content — verified 2026-09-16 against two documents:
    //   · exhibit tab separators — a `heading` ("TAB C") plus one descriptive
    //     line, 159-244 chars. The description names what the exhibit proves,
    //     so losing it loses the only searchable statement of that fact.
    //   · signature pages — only `signature` blocks, ~58 chars.
    //   · dotted tables of contents.
    //
    // So emit the whole text of the page, split only when it is over the
    // budget. `blockType: 'page_fallback'` marks it as low-signal for ranking
    // without making it invisible, and keeps it distinguishable from real
    // prose in provenance.
    if (chunks.length === 0) {
      const salvage = blocks
        .map(b => b.text?.trim())
        .filter((t): t is string => !!t)
        .join('\n');
      for (const piece of splitLongText(salvage, bodyBudget(heading))) {
        chunks.push({
          text: prefixFor(heading) + piece,
          metadata: meta({
            blockType: 'page_fallback',
            orders: blocks.map(b => b.order),
            bboxes: blocks.map(b => b.bbox),
          }),
        });
      }
    }

    // A second reading of the page. It has no heading, and the other chunks of the page
    // stay the same as without it.
    for (const copy of page.blocks ?? []) {
      if (!copy.ocrCopy) continue;
      for (const piece of splitLongText(copy.text.trim(), Math.max(MIN_BODY_BUDGET, PROSE_MAX_CHARS - sacPrefix.length))) {
        chunks.push({
          text: sacPrefix + piece,
          metadata: meta({ blockType: 'page_ocr', orders: [copy.order], noHeadingPath: true }),
        });
      }
    }

    return chunks;
  }

  async chunkExhibitText(text: string, exhibit: Exhibit, sacContext?: SacContext): Promise<Chunk[]> {
    return this.inner.chunkExhibitText(text, exhibit, sacContext);
  }

  dispose(): void {
    this.inner.dispose();
  }
}
