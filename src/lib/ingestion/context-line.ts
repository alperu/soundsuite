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
 */
const CONTEXT_LINE = /^\[(?:Case|Filing|Summary): [\s\S]*?\]\n\n/;

/** Split a chunk into the added line and the page text. `context + page` is the input. */
export function splitContextLine(text: string): { context: string; page: string } {
  const context = CONTEXT_LINE.exec(text)?.[0] ?? '';
  return { context, page: text.slice(context.length) };
}
