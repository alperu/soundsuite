/**
 * What a scan answer covers, for code to read (docs/tasks/24). `warnings` says the
 * same to a person. The tool sets both from the same facts, so they cannot disagree.
 */

import { getCorpusDenominator, getPageFigures, type CorpusDenominator, type PageFiguresResult } from './corpus-denominator';
import type { ToolExecutionContext } from './tool-types';

/** What no field of the object says. The codes are stable. */
export type ScanCaveat =
  /** Always: a chunk is the unit of the search. */
  | 'phrase-over-chunk-or-page-break-not-found'
  /** The call sent a `cursor`: earlier pages hold the rest of the answer. */
  | 'later-page-of-a-longer-answer'
  /** No chunk was read. This is not an absence. */
  | 'nothing-searched';

interface ScanFacts {
  /** Every indexed chunk in scope was read, or no unread chunk can match. */
  exhaustiveOverIndex: boolean;
  /** Exhaustive, and nothing matched. With `patterns`: none of the phrases. */
  provenAbsence: boolean;
  method: 'fts+regex' | 'full-scan';
  /** Each row was checked against the pattern. */
  verified: boolean;
  /** The scan stopped at its time or row limit. */
  truncated: boolean;
  /** The keyword search returned as many candidates as it may, so there can be more. */
  poolCapped: boolean;
  scanned?: number;
  candidatePool?: number;
  /** Keyword search only: every branch has a whole word that the index can find. */
  coveredKeywordSet?: boolean;
  /** Keyword search only. More than 0: it may miss matches in them. */
  chunksOutsideKeywordIndex?: number;
}

export interface ScanCompleteness extends ScanFacts, PageFiguresResult,
  Partial<Pick<CorpusDenominator, 'documentsIndexed' | 'documentsTotal' | 'coverage'>> {
  completenessVersion: 1;
  /** `filter`: the figures are for the chunks that `filter` allows, and for no others. */
  scope: CorpusDenominator['scope'] | 'filter' | null;
  filter: string | null;
  /** Indexed chunks in scope. `null` when not known. */
  indexedChunks: number | null;
  caveats: ScanCaveat[];
}

export const COMPLETENESS_VERSION = 1;

export async function scanCompleteness(
  context: ToolExecutionContext,
  target: {
    caseIds: string[];
    documentId?: string;
    pages?: number[];
    hasClauses: boolean;
    filterName: string;
    /** Chunks that the filter allows, when known. */
    covered?: number;
  },
  facts: ScanFacts & { laterPage: boolean },
): Promise<ScanCompleteness> {
  const { laterPage, ...rest } = facts;
  const caveats: ScanCaveat[] = ['phrase-over-chunk-or-page-break-not-found'];
  if (laterPage) caveats.push('later-page-of-a-longer-answer');
  else if (rest.method === 'full-scan' && !rest.scanned) caveats.push('nothing-searched');

  const base = { completenessVersion: COMPLETENESS_VERSION as 1, ...rest };
  if (target.filterName) {
    const pages: PageFiguresResult = target.hasClauses
      ? { pages: null, pagesUnavailableReason: 'page figures do not take `whereClauses` into account' }
      : await getPageFigures(context, { documentId: target.documentId, pages: target.pages });
    return {
      ...base, scope: 'filter', filter: target.filterName, indexedChunks: target.covered ?? null, ...pages, caveats,
    };
  }

  const den = await getCorpusDenominator(context, target.caseIds);
  return {
    ...base,
    scope: den?.scope ?? null,
    filter: null,
    indexedChunks: den?.indexedChunks ?? null,
    ...(den ? { documentsIndexed: den.documentsIndexed, documentsTotal: den.documentsTotal, coverage: den.coverage } : {}),
    pages: den?.pages ?? null,
    ...(den?.pages ? {} : { pagesUnavailableReason: den?.pagesUnavailableReason ?? 'the database could not be read' }),
    caveats,
  };
}
