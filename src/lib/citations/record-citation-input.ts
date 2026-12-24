/**
 * Builds the formatter input for one chunk row. `scan_for_pattern`,
 * `query_case_knowledge` and `get_chunk_context` all use it, so the same row
 * gets the same citation from each tool
 * (docs/tasks/101-lock-rr-and-cr-citations.md).
 *
 * A correct RR or CR citation must never change. The golden tests in
 * `__tests__/` and `mcp/tools/__tests__/record-citation-parity.test.ts` check it.
 */

import type { CitationInput } from './citation-formatter';
import { detectTranscriptLines } from './line-number-detector';

/** The chunk fields a citation needs. */
export interface CitationRow {
  text: string;
  metadata: {
    pageNumber: number;
    filingType?: string;
    volumeNumber?: number;
    caseNumber?: string;
    startLine?: number;
    endLine?: number;
  };
}

/** The Document row fields a citation needs, with its Filing and Case. */
export interface CitationDocument {
  fileName?: string | null;
  documentType?: string | null;
  filing?: {
    filingType?: string | null;
    volumeNumber?: number | null;
    isSupplemental?: boolean | null;
    supplementalOrder?: number | null;
  } | null;
  case?: { caseNumber?: string | null } | null;
}

/** True for a Reporter's Record filing type, which is cited by page and line. */
export function isReportersRecordType(filingType?: string): boolean {
  const ft = filingType?.toLowerCase();
  return !!ft && (ft.includes('reporter') || ft === 'rr');
}

/**
 * The chunk's own fields come first, then the Filing, then the Document. Rows
 * indexed before a column existed have no value of their own.
 */
export function buildRecordCitationInput(
  row: CitationRow,
  document: CitationDocument | null | undefined,
  caseContext: { volumeCountMap: Map<string, number>; caseNumber?: string },
): CitationInput {
  const m = row.metadata;
  const filing = document?.filing;
  const filingType = m.filingType || filing?.filingType || document?.documentType || undefined;

  // An empty Filing column is `null`, and the tools return it as `null`.
  let volumeNumber = (m.volumeNumber || filing?.volumeNumber) as number | undefined;
  if (!volumeNumber && document?.fileName) {
    // File names such as "-VOL002" or "-VOL2".
    const volMatch = document.fileName.match(/-VOL(\d+)/i);
    if (volMatch) volumeNumber = parseInt(volMatch[1], 10);
  }

  const input: CitationInput = {
    filingType,
    volumeNumber,
    totalVolumes: filingType ? (caseContext.volumeCountMap.get(filingType) ?? 1) : 1,
    caseNumber: m.caseNumber || document?.case?.caseNumber || caseContext.caseNumber || undefined,
    pageNumber: Number(m.pageNumber ?? 0),
    fileName: document?.fileName || undefined,
    isSupplemental: filing?.isSupplemental || false,
    supplementalOrder: filing?.supplementalOrder || undefined,
  };

  if (isReportersRecordType(filingType)) {
    if (m.startLine && m.endLine) {
      // Ingest stored this range after the page-number check.
      input.lineStart = Number(m.startLine);
      input.lineEnd = Number(m.endLine);
    } else {
      const lines = detectTranscriptLines(row.text, input.pageNumber);
      input.lineStart = lines.startLine;
      input.lineEnd = lines.endLine;
    }
  }

  return input;
}
