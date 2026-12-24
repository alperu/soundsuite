/**
 * `verify_citation`: check many quotations against the pages they cite, in one
 * call (docs/tasks/91). Read-only. No LLM, both profiles.
 *
 * Two promises, and each one costs an easy answer:
 *
 *  - `verified` means that all the words are on the cited page, in order. Text that
 *    the indexer added, a join we are not sure of, or a skipped number never counts.
 *  - A quotation is `not-matched` only when the page has text and the search
 *    finished. In every other case the answer is `cannot-check`.
 */

import { BaseMCPTool } from './base-tool';
import type { ToolConfigEntry, ToolExecutionContext, ToolMetadata } from '../tool-types';
import { McpError } from '../llm-policy';
import { assertCasesExist } from '../case-scope';
import {
  buildDocumentText, compileQuote, findQuote, NEAR_KINDS,
  type CompiledQuote, type QuoteHit,
} from '../page-text';
import { sqlTextList } from '../../vector/where-clause';
import { recordStatusFromTags } from '../../ingestion/draft-detector';
import { DRAFT_CITE_MARKER } from '../../search/context-builder';
import type { SearchResult } from '../../vector/vector-store';

export const MAX_ITEMS = 150;
const MAX_QUOTE_CHARS = 2_000;
/** Other pages to list for one item. */
const MAX_FOUND_ON = 3;
const TIME_BUDGET_MS = 10_000;
/** Chunks to read at one time, so that a large case does not fill the memory. */
const READ_CHUNKS = 5_000;

const ITEM_KEYS = ['id', 'quote', 'documentId', 'page', 'caseId'];

export interface CitationItem {
  id?: string;
  quote: string;
  documentId: string;
  page: number;
  caseId?: string;
}

export interface VerifyCitationParams {
  caseId?: string;
  items: CitationItem[];
}

export type Verdict = 'verified' | 'near-match' | 'found-elsewhere' | 'not-matched' | 'cannot-check';

export interface CitationResult {
  id: string;
  verdict: Verdict;
  reason?: string;
  /** Key in `documents`. */
  doc: string;
  page: number;
  /** The document is a draft. `verified` does not mean "filed". */
  draft?: true;
  /** First and last page of a match that runs over a page break. */
  pages?: [number, number];
  /** Characters of indexed text on the cited page. */
  pageTextLength: number;
  /** Other pages that hold the quotation. `match`: only nearly the same words. */
  foundOn?: Array<{ doc: string; page: number; match?: string }>;
  /** All other pages found, when `foundOn` does not list them all. */
  foundOnTotal?: number;
}

export interface VerifyCitationResult {
  results: CitationResult[];
  counts: Record<Verdict, number>;
  documents: Record<string, { documentId: string; label: string; recordStatus: string }>;
  pageBasis: 'pdf';
  /** False when time ran out before all the text was read. */
  searchFinished: boolean;
  notes: string[];
}

interface DocumentRow {
  id: string;
  caseId: string;
  fileName: string;
  pageCount: number | null;
  tags: unknown;
}

interface Check {
  item: CitationItem;
  id: string;
  quote: CompiledQuote;
  document: DocumentRow;
  /** The cited document was read to the end. */
  read: boolean;
  pageTextLength: number;
  onPage?: QuoteHit;
  elsewhere: Array<{ documentId: string; page: number; kind: QuoteHit['kind'] }>;
}

const isExact = (kind: QuoteHit['kind']) => kind === 'exact' || kind === 'across-line-number';
/** The best kind first. */
const rank = (kind: QuoteHit['kind']) =>
  kind === 'exact' ? 0 : kind === 'across-line-number' ? 1 : 2 + NEAR_KINDS.indexOf(kind);

export class VerifyCitationTool extends BaseMCPTool<VerifyCitationParams, VerifyCitationResult> {
  getMetadata(): ToolMetadata {
    return {
      name: 'verify_citation',
      displayName: 'Verify Citations',
      description:
        'Check quotations against the pages they cite, a whole brief in one call. For each item, send ' +
        'the quotation, the documentId and the PDF page. Verdicts: `verified` (all the words are on ' +
        'the cited page, in order; capital letters may differ), `near-match` (equal only when ' +
        'punctuation, a number, a speaker label or a place with missing text is ignored: look at the ' +
        'page), `found-elsewhere` (not on the cited page, but on the pages in `foundOn`), ' +
        '`not-matched` (the cited page has text, and no indexed text matched) and `cannot-check` (no ' +
        'answer is possible: see `reason`). `not-matched` speaks for the indexed text only. It never ' +
        'means "not in the record": OCR can misread a page. `verified` does not mean "filed": a row ' +
        'with `draft: true` is an unfiled working copy. `page` is the PDF page, not the printed page ' +
        'number. The tool does not check line numbers, paraphrases or case law.',
      version: '1.0.0',
      category: 'search',
      profiles: ['local', 'routed'],
      inputSchema: {
        type: 'object',
        properties: {
          caseId: {
            type: 'string',
            description: 'Case of all items. Optional: without it, each item uses the case of its document.',
          },
          items: {
            type: 'array',
            minItems: 1,
            maxItems: MAX_ITEMS,
            description:
              `1 to ${MAX_ITEMS} quotations. Send the parts of a quotation with "..." or "[ ]" as separate items.`,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['quote', 'documentId', 'page'],
              properties: {
                id: { type: 'string', description: 'Your name for the item. Default: its position, from 1.' },
                quote: { type: 'string', description: `The quoted words, at most ${MAX_QUOTE_CHARS} characters.` },
                documentId: { type: 'string', description: 'The cited document.' },
                page: { type: 'integer', minimum: 1, description: 'The cited PDF page.' },
                caseId: { type: 'string', description: 'Case of this item, when it is not `caseId` above.' },
              },
            },
          },
        },
        required: ['items'],
      },
    };
  }

  protected rejectsUnknownParams(): boolean {
    return true;
  }

  /** The base class does not look inside a list, so check each item here. */
  validateParams(params: VerifyCitationParams): void {
    const refuse = (message: string): never => {
      throw new McpError('INVALID_PARAMS', message);
    };
    if (params.items.length < 1 || params.items.length > MAX_ITEMS) {
      refuse(`items must hold 1 to ${MAX_ITEMS} quotations, received ${params.items.length}`);
    }
    params.items.forEach((item: any, i) => {
      const at = `items[${i}]`;
      if (!item || typeof item !== 'object' || Array.isArray(item)) refuse(`${at} must be an object`);
      const unknown = Object.keys(item).filter((key) => !ITEM_KEYS.includes(key));
      if (unknown.length > 0) {
        refuse(
          `${at}: unknown key ${unknown.map((k) => `"${k}"`).join(', ')}. ` +
          (unknown.some((k) => /line/i.test(k)) ? 'Line checks are not supported yet. ' : '') +
          `Accepted keys: ${ITEM_KEYS.join(', ')}`,
        );
      }
      for (const key of ['quote', 'documentId']) {
        if (typeof item[key] !== 'string' || !item[key].trim()) refuse(`${at}.${key} must be a text that is not empty`);
      }
      for (const key of ['id', 'caseId']) {
        if (item[key] != null && typeof item[key] !== 'string') refuse(`${at}.${key} must be a string`);
      }
      if (!Number.isInteger(item.page) || item.page < 1) refuse(`${at}.page must be a whole number from 1`);
      if (item.quote.length > MAX_QUOTE_CHARS) refuse(`${at}.quote is longer than ${MAX_QUOTE_CHARS} characters`);
      if (!compileQuote(item.quote)) refuse(`${at}.quote holds no word`);
    });
  }

  async executeImpl(
    params: VerifyCitationParams,
    context: ToolExecutionContext,
    _config: ToolConfigEntry,
  ): Promise<VerifyCitationResult> {
    const start = Date.now();
    const outOfTime = () => Date.now() - start > TIME_BUDGET_MS;
    // One version of the table for the whole call.
    const store = ((await context.vectorStore?.snapshot?.()) ?? context.vectorStore) as any;
    if (typeof store?.scanTextColumn !== 'function' || typeof store.documentPages !== 'function') {
      throw new McpError('NOT_FOUND', 'The chunk store does not support this check on this deployment.');
    }

    const checks = await this.openChecks(params, context);
    const cited = [...new Set(checks.map((c) => c.document.id))];
    const caseIds = [...new Set(checks.map((c) => c.document.caseId))];
    const known = new Map<string, DocumentRow>(checks.map((c) => [c.document.id, c.document]));
    for (const row of await this.findDocuments(context, { caseId: { in: caseIds } })) known.set(row.id, row);

    const indexed: Map<string, number[]> = await store.documentPages({
      _rawWhere: [`document_id IN (${sqlTextList(cited)}) OR case_id IN (${sqlTextList(caseIds)})`],
    });
    const orphans = [...indexed.keys()].filter((id) => !known.has(id));

    // The cited documents first, then the rest of each case.
    const drafts = new Map<string, boolean>();
    const read = async (documentIds: string[], wanted: Check[]) => {
      const expected = documentIds.reduce((n, id) => n + indexed.get(id)!.length, 0);
      const rows: SearchResult[] = await store.scanTextColumn({
        filter: { _rawWhere: [`document_id IN (${sqlTextList(documentIds)})`] },
        limit: expected + 1,
      });
      if (rows.length !== expected) return false;
      const byDocument = new Map<string, SearchResult[]>(documentIds.map((id) => [id, []]));
      for (const row of rows) byDocument.get(row.metadata.documentId)?.push(row);
      for (const [documentId, chunks] of byDocument) {
        drafts.set(documentId, chunks.some((c) => c.metadata.recordStatus === 'draft'));
        const document = known.get(documentId)!;
        const text = buildDocumentText(chunks);
        for (const check of wanted) {
          if (check.document.caseId !== document.caseId) continue;
          const isCited = check.document.id === documentId;
          if (isCited) {
            check.read = true;
            check.pageTextLength = text.pageLengths.get(check.item.page) ?? 0;
          }
          for (const hit of findQuote(text, check.quote)) {
            if (isCited && hit.from <= check.item.page && check.item.page <= hit.to) {
              if (!check.onPage || rank(hit.kind) < rank(check.onPage.kind)) check.onPage = hit;
            } else {
              check.elsewhere.push({ documentId, page: hit.from, kind: hit.kind });
            }
          }
        }
      }
      return true;
    };

    // Each cited document on its own, and for all the items: no document is read twice.
    let searchFinished = true;
    for (const documentId of cited.filter((id) => indexed.has(id))) {
      if (outOfTime() || !(await read([documentId], checks))) {
        searchFinished = false;
        break;
      }
    }

    const open = checks.filter((c) => !(c.onPage && isExact(c.onPage.kind)));
    const openCases = new Set(open.map((c) => c.document.caseId));
    const rest = [...indexed.keys()].filter(
      (id) => known.has(id) && !cited.includes(id) && openCases.has(known.get(id)!.caseId));
    for (let i = 0; searchFinished && i < rest.length;) {
      const group = [rest[i++]];
      let chunks = indexed.get(group[0])!.length;
      while (i < rest.length && chunks + indexed.get(rest[i])!.length <= READ_CHUNKS) {
        chunks += indexed.get(rest[i])!.length;
        group.push(rest[i++]);
      }
      searchFinished = !outOfTime() && (await read(group, open));
    }

    const documents: VerifyCitationResult['documents'] = {};
    const keys = new Map<string, string>();
    const statusOf = (documentId: string) =>
      drafts.get(documentId) ? 'draft' : recordStatusFromTags(known.get(documentId)!.tags);
    const docKey = (documentId: string): string => {
      if (!keys.has(documentId)) {
        const key = `d${keys.size + 1}`;
        const recordStatus = statusOf(documentId);
        const { fileName } = known.get(documentId)!;
        keys.set(documentId, key);
        documents[key] = {
          documentId,
          label: recordStatus === 'draft' ? `${fileName} — ${DRAFT_CITE_MARKER}` : fileName,
          recordStatus,
        };
      }
      return keys.get(documentId)!;
    };

    const counts: Record<Verdict, number> = {
      verified: 0, 'near-match': 0, 'found-elsewhere': 0, 'not-matched': 0, 'cannot-check': 0,
    };
    const results = checks.map((check): CitationResult => {
      const { verdict, reason } = judge(check, indexed.has(check.document.id), searchFinished);
      counts[verdict]++;
      const other = verdict === 'verified' ? [] : otherPages(check);
      const { onPage } = check;
      return {
        id: check.id,
        verdict,
        ...(reason ? { reason } : {}),
        doc: docKey(check.document.id),
        page: check.item.page,
        ...(statusOf(check.document.id) === 'draft' ? { draft: true as const } : {}),
        ...(onPage && onPage.from !== onPage.to ? { pages: [onPage.from, onPage.to] as [number, number] } : {}),
        pageTextLength: check.pageTextLength,
        ...(other.length > 0
          ? {
              foundOn: other.slice(0, MAX_FOUND_ON).map((o) => ({
                doc: docKey(o.documentId), page: o.page, ...(isExact(o.kind) ? {} : { match: o.kind }),
              })),
            }
          : {}),
        ...(other.length > MAX_FOUND_ON ? { foundOnTotal: other.length } : {}),
      };
    });

    // Counts only. A quotation is case text.
    context.logger.info('Citations checked', {
      items: checks.length, ...counts, documentsIndexed: indexed.size, rowsOfNoDocument:
        orphans.reduce((n, id) => n + indexed.get(id)!.length, 0), searchFinished, ms: Date.now() - start,
    });

    return { results, counts, documents, pageBasis: 'pdf', searchFinished, notes: notesFor(counts, results, searchFinished) };
  }

  private async findDocuments(context: ToolExecutionContext, where: Record<string, unknown>): Promise<DocumentRow[]> {
    return (context.database as any).document.findMany({
      where, select: { id: true, caseId: true, fileName: true, pageCount: true, tags: true },
    });
  }

  /** Find the document of each item, and refuse an item that names a wrong one. */
  private async openChecks(params: VerifyCitationParams, context: ToolExecutionContext): Promise<Check[]> {
    const caseOf = (item: CitationItem) => item.caseId?.trim() || params.caseId?.trim() || undefined;
    await assertCasesExist([...new Set(params.items.flatMap((i) => caseOf(i) ?? []))], context.database);

    const ids = [...new Set(params.items.map((i) => i.documentId.trim()))];
    const rows = new Map((await this.findDocuments(context, { id: { in: ids } })).map((d) => [d.id, d]));
    const wrong: string[] = [];
    const checks = params.items.flatMap((item, i): Check[] => {
      const document = rows.get(item.documentId.trim());
      if (!document) {
        wrong.push(`items[${i}]: document not found`);
        return [];
      }
      if (caseOf(item) && caseOf(item) !== document.caseId) {
        wrong.push(`items[${i}]: the document is not in that case`);
        return [];
      }
      return [{
        item, document, id: item.id ?? String(i + 1), quote: compileQuote(item.quote)!,
        read: false, pageTextLength: 0, elsewhere: [],
      }];
    });
    if (wrong.length > 0) {
      const more = wrong.length > 10 ? `; and ${wrong.length - 10} more` : '';
      throw new McpError('INVALID_PARAMS', `Nothing was checked. ${wrong.slice(0, 10).join('; ')}${more}`);
    }
    return checks;
  }
}

/** The verdict of one item. Every doubt ends in `cannot-check`, never in `not-matched`. */
function judge(check: Check, isIndexed: boolean, searchFinished: boolean): { verdict: Verdict; reason?: string } {
  const { item, document, onPage, pageTextLength, elsewhere } = check;
  const cannot = (reason: string) => ({ verdict: 'cannot-check' as const, reason });
  if (onPage) {
    if (!isExact(onPage.kind)) return { verdict: 'near-match', reason: onPage.kind };
    return { verdict: 'verified', reason: onPage.from === onPage.to ? onPage.kind : 'across-pages' };
  }
  if (document.pageCount && item.page > document.pageCount) return cannot('page-out-of-range');
  if (!isIndexed) return cannot('document-not-indexed');
  if (!check.read) return cannot('time-ran-out');
  if (pageTextLength === 0) return cannot('no-indexed-text');
  // A stamp or a page number is not the text of a page.
  if (pageTextLength < check.quote.words.length) return cannot('little-text');
  if (elsewhere.length > 0) return { verdict: 'found-elsewhere' };
  if (!searchFinished) return cannot('time-ran-out');
  if (/\.\s?\.\s?\.|…|\[[^\]]*\]/.test(item.quote)) return cannot('altered-quote');
  return { verdict: 'not-matched' };
}

/** The other pages with the quotation: the same document first, and there the nearest page. */
function otherPages(check: Check): Check['elsewhere'] {
  const exact = check.elsewhere.filter((e) => isExact(e.kind));
  const pages = new Map<string, Check['elsewhere'][number]>();
  for (const e of exact.length > 0 ? exact : check.elsewhere) {
    const key = `${e.documentId}|${e.page}`;
    const seen = pages.get(key);
    if (!seen || rank(e.kind) < rank(seen.kind)) pages.set(key, e);
  }
  const distance = (e: Check['elsewhere'][number]) =>
    e.documentId === check.document.id ? Math.abs(e.page - check.item.page) : Infinity;
  return [...pages.values()].sort((a, b) =>
    distance(a) === distance(b) ? rank(a.kind) - rank(b.kind) || a.page - b.page : distance(a) - distance(b));
}

function notesFor(counts: Record<Verdict, number>, results: CitationResult[], searchFinished: boolean): string[] {
  const notes: string[] = [];
  if (counts['not-matched'] > 0) {
    notes.push(
      '`not-matched` means not matched in the indexed text. It does not prove that the words are not in the ' +
      'record: OCR can misread a page, and the index leaves out page headers, page footers and stamps. Look at the page.',
    );
  }
  if (!searchFinished) {
    notes.push('Time ran out before all the text was read. Send the items with `time-ran-out` again, in a smaller call.');
  }
  if (results.some((r) => r.reason === 'across-pages')) {
    notes.push(
      'An `across-pages` item runs from one page to the next. The index leaves out page footers and stamps, so ' +
      'text can stand between the two parts. Look at both pages.',
    );
  }
  if (results.some((r) => r.reason === 'altered-quote')) {
    notes.push('An `altered-quote` item holds "..." or "[ ]". Send each unchanged part as its own item.');
  }
  if (results.some((r) => r.draft)) {
    notes.push('Rows with `draft: true` cite an unfiled working copy. Do not cite it as the record.');
  }
  return notes;
}
