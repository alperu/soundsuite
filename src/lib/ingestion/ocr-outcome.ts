/**
 * What OCR did with one page or one image (docs/tasks/97-ocr-outcome-per-page.md).
 * Holds a reason and lengths only, never text, so it is safe to log.
 */

import type { OCRResult } from './ocr-engine';

export type OcrOutcomeKind =
  | 'ok'
  | 'short'     // text came back, but under the caller's minimum, so it was dropped
  | 'empty'     // OCR ran and found no text
  | 'rejected'  // the quality gate dropped the output: the page does have text
  | 'salvaged'  // the good first part of a rejected output was kept
  | 'skipped'   // OCR did not run
  | 'failed';   // OCR threw

export interface OcrOutcome {
  outcome: OcrOutcomeKind;
  /** Gate reasons, or why OCR was skipped or failed. */
  reasons?: string[];
  /** Characters OCR returned, trimmed. */
  textLength: number;
  /** Characters before the quality gate cut them, when it did. */
  fullLength?: number;
}

/** `minLength` is the shortest text the caller keeps. */
export function outcomeOf(result: OCRResult, minLength = 1): OcrOutcome {
  const textLength = result.text?.trim().length ?? 0;
  if (result.rejected) {
    return {
      outcome: 'rejected',
      reasons: result.rejectionReasons ?? [],
      textLength,
      fullLength: result.rejectedTextLength ?? 0,
    };
  }
  if (textLength === 0) return { outcome: 'empty', textLength };
  if (textLength < minLength) return { outcome: 'short', textLength };
  if (result.salvaged) {
    return { outcome: 'salvaged', reasons: result.rejectionReasons ?? [], textLength, fullLength: result.salvagedFromLength };
  }
  return { outcome: 'ok', textLength };
}

export type OcrOutcomeCounts = Partial<Record<OcrOutcomeKind, number>>;

export function countOutcomes(outcomes: Iterable<OcrOutcome>): OcrOutcomeCounts {
  const counts: OcrOutcomeCounts = {};
  for (const { outcome } of outcomes) counts[outcome] = (counts[outcome] ?? 0) + 1;
  return counts;
}

/**
 * Pages where the exhibit extractor returned text, and pages where it ran OCR
 * and got none.
 */
export function exhibitImagePages(
  exhibits: { pageNumber: number; extractedText?: string; ocrOutcome?: OcrOutcome }[],
): { withText: Set<number>; triedWithoutText: Set<number> } {
  const withText = new Set(exhibits.filter((e) => e.extractedText?.trim()).map((e) => e.pageNumber));
  const triedWithoutText = new Set(exhibits
    .filter((e) => !withText.has(e.pageNumber) && (e.ocrOutcome?.outcome === 'empty' || e.ocrOutcome?.outcome === 'rejected'))
    .map((e) => e.pageNumber));
  return { withText, triedWithoutText };
}
