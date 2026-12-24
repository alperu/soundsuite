/**
 * The printed lines and the speakers of a Reporter's Record chunk. A full ingest
 * and a page repair both use this, so a repaired page is cited as before.
 */

import { detectTranscriptLines, type LineRange } from '../citations/line-number-detector';
import type { DocparseBlock } from './docparse-types';
import type { Chunk } from './text-chunker';

export interface SpeakerTurn { speaker: string; lineStart: number; lineEnd: number }

/** Speaker turns with their printed lines, from the blocks of transcript pages. */
export function speakerTurnsByPage(
  pages: { pageNumber: number; structureOnly?: boolean; blocks?: DocparseBlock[] }[],
): Map<number, SpeakerTurn[]> {
  const byPage = new Map<number, SpeakerTurn[]>();
  for (const page of pages) {
    if (!page.structureOnly || !page.blocks) continue;
    const turns = page.blocks
      .filter((b) => b.speaker && b.lineStart !== undefined && b.lineEnd !== undefined)
      .map((b) => ({ speaker: b.speaker!, lineStart: b.lineStart!, lineEnd: b.lineEnd! }));
    if (turns.length > 0) byPage.set(page.pageNumber, turns);
  }
  return byPage;
}

/**
 * Sets startLine, endLine and speakers on a transcript chunk, and returns the
 * lines. Call it before annotation markers go in front of the text. The text does
 * not change. Speakers are stored as '|A|B|', so LIKE '%|A|%' finds an exact label.
 */
export function stampTranscriptLines(chunk: Chunk, turnsByPage: Map<number, SpeakerTurn[]>): LineRange {
  const { metadata } = chunk;
  // Drops a page number that looks like a line number, so no false citation is stored.
  const range = detectTranscriptLines(chunk.text, metadata.pageNumber);
  metadata.startLine = range.startLine;
  metadata.endLine = range.endLine;

  const { startLine, endLine } = range;
  if (startLine !== undefined && endLine !== undefined) {
    const speakers = new Set((turnsByPage.get(metadata.pageNumber) ?? [])
      .filter((t) => t.lineStart <= endLine && t.lineEnd >= startLine)
      .map((t) => t.speaker));
    if (speakers.size > 0) metadata.speakers = `|${[...speakers].join('|')}|`;
  }
  return range;
}
