import { buildAnnotationMarkers } from './annotation-extractor';

/**
 * Most chunks start with a line that the indexer wrote, not the document:
 *
 *   [Case: Roe v. Doe | Filing: Motion | Summary: The movant asks for more time]
 *
 * `buildSacPrefix` in `structured-chunker.ts` and `langchain-text-chunker.ts`
 * writes it. A model writes the summary, so its words may be in no document.
 *
 * The rule: the line opens with `[Case: `, `[Filing: ` or `[Summary: `, and ends
 * at the first `]` that an empty line follows. A summary may hold a `]`, so the
 * first `]` alone is not the end.
 *
 * When a PDF has highlights or comments, ingest puts one marker for each in front
 * of that line, such as `[HIGHLIGHTED by A. Reader: "Is this true?"] "the lease"`.
 * The comment is not text of the document either.
 */

const CONTEXT_LINE = /^\[(?:Case|Filing|Summary): [\s\S]*?\]\n\n/;

/** The markers at the start of `text`, built again from the row's `annotations`. `null`: they are not there. */
function markersOf(text: string, annotations?: string): string | null {
  if (!annotations) return '';
  try {
    // A passage can be cut inside a character, and the store keeps that half as U+FFFD.
    const markers = buildAnnotationMarkers(JSON.parse(annotations)).replace(/\p{Cs}/gu, '\uFFFD');
    return text.startsWith(markers) ? markers : null;
  } catch {
    return null;
  }
}

/**
 * Split a chunk into the added text and the page text. `context + page` is the input.
 * Send the `annotations` of the row, or its markers stay in the page text.
 * `unsure`: the text does not start with those markers, so `page` can hold a comment.
 */
export function splitContextLine(text: string, annotations?: string): { context: string; page: string; unsure?: true } {
  const found = markersOf(text, annotations);
  const markers = found ?? '';
  const line = CONTEXT_LINE.exec(text.slice(markers.length))?.[0] ?? '';
  const context = markers + line;
  return { context, page: text.slice(context.length), ...(found === null ? { unsure: true as const } : {}) };
}
