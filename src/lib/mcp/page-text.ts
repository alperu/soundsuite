/**
 * The text of a whole document, built from its chunks (docs/tasks/90).
 *
 * A quotation can run over the end of a chunk or of a page, and then no chunk
 * holds it. But a wrong join makes a phrase that is on no page. So two pieces are
 * joined only when the index shows that one follows the other. In all other
 * places the text gets a mark that no exact match can cross.
 *
 * A chunk also holds text that is not at that place on the page: the line the
 * indexer adds, the heading it repeats at the top of each chunk, the header row
 * it repeats in each part of a long table, the word `Figure:`, and the ` … ` where
 * it cut a long text. All of these come out here.
 */

import type { SearchResult } from '../vector/vector-store';
import { printedLineNumbers } from '../citations/line-number-detector';
import { splitContextLine } from '../ingestion/context-line';
import { isSectionHeading } from '../ingestion/legal-text-splitter';
import { BREAK, GAP, LINE_MARK, escapeLiteral, foldQuoteText, tolerantSource } from './text-match';

export interface DocumentText {
  /** Folded page text in small letters. `GAP`: text may be missing here. `BREAK`: another text starts. */
  text: string;
  /** The same text, same length, with `LINE_MARK` for each digit of a printed line number. */
  marked: string;
  /** The page of the character at this offset. */
  pageAt(offset: number): number;
  /** Characters of indexed text on each page. A page with no chunk is not here. */
  pageLengths: Map<number, number>;
  /** The letters of `text` only, and the offset in `text` of each one. */
  letters(): { text: string; at: number[] };
}

/** An overlap shorter than this can be the same words used twice. */
const MIN_OVERLAP = 20;
const MAX_OVERLAP = 400;

interface Piece {
  page: number;
  heading: string;
  body: string;
  blockType?: string;
  orders?: number[];
  /** The index lost a chunk between this one and the one before it. */
  afterGap?: boolean;
}

function toPiece(row: SearchResult): Piece {
  const { blockType, headingPath, blockOrders, pageNumber } = row.metadata;
  const page = Number(pageNumber);
  // `truncateMiddle` puts ` … ` where it cut a heading, a figure or a fallback page.
  // A long run of spaces says nothing, and `findQuote` looks only near a word.
  const clean = (s: string, cut: boolean) =>
    foldQuoteText(s).toLowerCase().split(cut ? ' ... ' : '\0').join(GAP).replace(/[^\S\n]{3,}/g, '  ').replace(/\n\s*\n/g, '\n\n');
  const split = splitContextLine(row.text, row.metadata.annotations);
  // A comment that cannot be told from the page must not verify a quotation.
  if (split.unsure) return { page, heading: '', body: GAP, blockType, orders: blockOrders };
  let raw = split.page;

  if (blockType) {
    let heading = '';
    if (headingPath && raw.startsWith(`${headingPath}\n`)) {
      // A fallback chunk holds all the text of its page, with the heading in it.
      heading = blockType === 'page_fallback' ? '' : clean(headingPath, true);
      raw = raw.slice(headingPath.length + 1);
    }
    if (blockType === 'figure') raw = raw.replace(/^Figure: /, '');
    const body = clean(raw, blockType === 'figure' || blockType === 'page_fallback');
    return { page, heading, body: body.trim(), blockType, orders: blockOrders };
  }

  const end = raw.indexOf('\n');
  const first = end === -1 ? '' : raw.slice(0, end).trim();
  return first && isSectionHeading(first)
    ? { page, heading: clean(first, false), body: clean(raw.slice(end + 1), false).trim() }
    : { page, heading: '', body: clean(raw, false).trim() };
}

/** How many characters at the end of `a` are also the start of `b`. */
function overlapLength(a: string, b: string): number {
  for (let i = Math.max(0, a.length - MAX_OVERLAP); i < a.length; i++) {
    if (a[i] !== b[0]) continue;
    if (/\w/.test(a[i]) && /\w/.test(a[i - 1] ?? ' ')) continue; // inside a word
    if (b.startsWith(a.slice(i))) return a.length - i;
  }
  return 0;
}

/** What `next` adds to the text of a page that ends with `prev`. */
function continuation(prev: Piece, next: Piece): string {
  const { heading, body } = next;
  const apart = GAP + (heading ? heading + GAP : '') + body;
  if (!prev.blockType !== !next.blockType || next.afterGap) return apart;

  if (next.blockType) {
    if (!prev.orders || !next.orders) return apart;
    // The order of a table and the text beside it is wrong in 1 of 7 joins (measured).
    if ((prev.blockType === 'table') !== (next.blockType === 'table')) return apart;
    const step = Math.min(...next.orders) - Math.max(...prev.orders);
    if (heading !== prev.heading) return step === 2 ? `\n${heading}\n${body}` : apart;
    if (step === 1) return `\n${body}`;
    if (step !== 0) return apart;
    // Two parts of one block. Each part of a table starts with its header row.
    const row = body.split('\n', 1)[0];
    const repeated = next.blockType === 'table' && row === prev.body.split('\n', 1)[0];
    return `\n${repeated ? body.slice(row.length).trim() : body}`;
  }

  if (heading && heading !== prev.heading) return `\n${heading}\n${body}`;
  const overlap = overlapLength(prev.body, body);
  if (overlap >= MIN_OVERLAP) return body.slice(overlap);
  // The same heading with no overlap: the next part of one section, or a second
  // section with that heading. A short overlap: a repeat, or the same words twice.
  return heading || prev.heading || overlap > 0 ? apart : `\n${body}`;
}

/** The text of one page of one stream, from its chunks in order. */
function pageOf(pieces: Piece[]): string {
  let text = '';
  pieces.forEach((piece, i) => {
    if (i > 0) {
      text += continuation(pieces[i - 1], piece);
    } else if (piece.heading) {
      // Block 0 is the heading, and block 1 the text. If not, a block is missing.
      const follows = !piece.blockType || (piece.orders && Math.min(...piece.orders) <= 1);
      text = piece.heading + (follows ? '\n' : GAP) + piece.body;
    } else {
      text = piece.body;
    }
  });
  return text;
}

/** The letters of a text, with the offset of each one. */
function lettersOf(text: string): { text: string; at: number[] } {
  let letters = '';
  const at: number[] = [];
  for (const run of text.matchAll(/\p{L}+/gu)) {
    letters += run[0];
    for (let i = 0; i < run[0].length; i++) at.push(run.index! + i);
  }
  return { text: letters, at };
}

/** Build the text of ONE document from all its chunks. */
export function buildDocumentText(rows: SearchResult[]): DocumentText {
  const main: SearchResult[] = [];
  /** Figures and footnotes: the text of the page goes on around them. */
  const aside: SearchResult[] = [];
  /** A second reading of a page by OCR. It is a text of its own, from page to page. */
  const ocr: SearchResult[] = [];
  const footnotePages = new Set<number>();
  const exhibits = new Map<string, SearchResult[]>();
  for (const row of rows) {
    const { isExhibit, exhibitPath, blockType, pageNumber } = row.metadata;
    if (isExhibit) {
      const key = `${pageNumber}|${exhibitPath ?? row.chunkId}`;
      exhibits.set(key, [...(exhibits.get(key) ?? []), row]);
    } else {
      if (blockType === 'footnote') footnotePages.add(Number(pageNumber));
      (blockType === 'page_ocr' ? ocr : blockType === 'figure' || blockType === 'footnote' ? aside : main).push(row);
    }
  }

  let text = '';
  let marked = '';
  const starts: Array<{ at: number; page: number }> = [];
  const pageLengths = new Map<number, number>();
  const append = (page: number, seam: string, body: string) => {
    text += seam;
    marked += seam;
    starts.push({ at: text.length, page });
    pageLengths.set(page, (pageLengths.get(page) ?? 0) + body.replace(/[\uE000-\uE002]/g, '').length);
    text += body;
    let last = 0;
    for (const n of printedLineNumbers(body)) {
      marked += body.slice(last, n.start) + LINE_MARK.repeat(n.end - n.start);
      last = n.end;
    }
    marked += body.slice(last);
  };

  const order = (r: SearchResult) => Number(r.metadata.chunkIndex);
  /** Each page of one stream. When its order is not sure, no two chunks join. */
  const addStream = (stream: SearchResult[], others: SearchResult[] = []) => {
    const sorted = [...stream]
      .sort((a, b) => Number(a.metadata.pageNumber) - Number(b.metadata.pageNumber) || order(a) - order(b));
    const numbers = new Set([...stream, ...others].map(order));
    const pieces = sorted.map((row, i): Piece => {
      let n = i > 0 ? order(sorted[i - 1]) + 1 : order(row);
      while (n < order(row) && numbers.has(n)) n++;
      return { ...toPiece(row), afterGap: n !== order(row) };
    });
    let last: Piece | undefined;
    if (new Set(stream.map(order)).size < stream.length) {
      for (const p of pieces) {
        append(p.page, last && p.page <= last.page + 1 ? GAP : BREAK, p.heading ? p.heading + GAP + p.body : p.body);
        last = p;
      }
      return;
    }
    for (let i = 0; i < pieces.length;) {
      const { page } = pieces[i];
      const from = i;
      while (i < pieces.length && pieces[i].page === page) i++;
      // A table or a fallback chunk need not be the last text of its page. At the top of
      // a page the index leaves out the page header and the page number, two blocks. More
      // than two: other text is missing.
      const first = pieces[from];
      const skipped = first.orders && first.blockType !== 'page_ocr' ? Math.min(...first.orders) - (first.heading ? 1 : 0) : 0;
      const seam = !last || page !== last.page + 1 ? BREAK
        : /^(?:table|page_fallback)$/.test(last.blockType ?? '') || footnotePages.has(last.page) || skipped > 2
          || first.afterGap ? GAP : '\n';
      append(page, seam, pageOf(pieces.slice(from, i)));
      last = pieces[i - 1];
    }
  };

  addStream(main, aside);
  addStream(ocr);
  for (const row of aside) {
    const piece = toPiece(row);
    append(piece.page, BREAK, piece.body);
  }
  for (const stream of exhibits.values()) addStream(stream);

  let letters: { text: string; at: number[] } | undefined;
  return {
    text,
    marked,
    pageLengths,
    letters: () => (letters ??= lettersOf(text)),
    pageAt(offset) {
      let low = 0;
      let high = starts.length - 1;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (starts[mid].at <= offset) low = mid;
        else high = mid - 1;
      }
      return starts[low].page;
    },
  };
}

/** Why a hit is not the exact words. The first one needs the least care. */
export const NEAR_KINDS = [
  'punctuation', 'spacing', 'skipped-number', 'missing-text', 'speaker-label', 'different-number',
] as const;

export interface QuoteHit {
  /** The first and the last page of the hit. */
  from: number;
  to: number;
  /** `exact` and `across-line-number`: all words, in order. The others: a person must look. */
  kind: 'exact' | 'across-line-number' | (typeof NEAR_KINDS)[number];
}

export interface CompiledQuote {
  /** Letters and digits only. */
  words: string;
  numbers: string[];
  /** Each run of letters once, the longest first. */
  runs: string[];
  exact: RegExp;
  near: RegExp;
}

/** `5` is not the number in `1.5`, `.5`, `-5` or `1⁄5` (a fraction sign). */
const NUMBER_START = String.raw`(?<!\d[.,:/])(?<!⁄)(?<!(?:^|[^\p{L}\p{N}-])[-.])`;

/** The hit must not start or end inside a word (`non-compliant`) or a number (`1,500`). */
function edges(phrase: string): { before: string; after: string } {
  const wordChar = /[\p{L}\p{N}]/u;
  const joiner = /[-'.,:/]/;
  const first = phrase[0];
  const last = phrase[phrase.length - 1];
  return {
    before: wordChar.test(first)
      ? String.raw`(?<![\p{L}\p{N}]['-]?)${/\d/.test(first) ? NUMBER_START : ''}`
      : joiner.test(first) ? String.raw`(?<![\p{L}\p{N}])` : '',
    after: wordChar.test(last)
      ? String.raw`(?!['-]?[\p{L}\p{N}])${/\d/.test(last) ? String.raw`(?![.,:/⁄]\d)` : ''}`
      : joiner.test(last) ? String.raw`(?![\p{L}\p{N}])` : '',
  };
}

/** With fewer letters than this, letters that only stand side by side can be chance. */
const MIN_LETTERS = 12;

/**
 * Places with the same letters in the same order, when spaces and numbers do not
 * count: OCR joins and splits words. The place must be whole words.
 */
function sameLetters(doc: DocumentText, quote: CompiledQuote) {
  const found: Array<{ start: number; end: number }> = [];
  const wanted = quote.words.replace(/[^\p{L}]/gu, '');
  if (wanted.length < MIN_LETTERS) return found;
  const { text, at } = doc.letters();
  for (let i = text.indexOf(wanted); i !== -1; i = text.indexOf(wanted, i + 1)) {
    const start = at[i];
    const end = at[i + wanted.length - 1] + 1;
    const wholeWords = (i === 0 || at[i - 1] !== start - 1) && at[i + wanted.length] !== end;
    if (wholeWords && !doc.text.slice(start, end).includes(BREAK)) found.push({ start, end });
  }
  return found;
}

/** Prepare a quotation for `findQuote`, or `null` when it holds no word. */
export function compileQuote(raw: string): CompiledQuote | null {
  const phrase = foldQuoteText(raw).toLowerCase().replace(/\s+/g, ' ').trim().replace(/^(["'])(.*)\1$/, '$2').trim();
  if (!/[\p{L}\p{N}]/u.test(phrase)) return null;
  const { before, after } = edges(phrase);
  const gap = String.raw`\s+(?:${LINE_MARK}+\s+)?`;
  return {
    words: phrase.replace(/[^\p{L}\p{N}]/gu, ''),
    numbers: phrase.match(/\d+/g) ?? [],
    runs: [...new Set(phrase.match(/\p{L}+/gu) ?? [])].sort((a, b) => b.length - a.length),
    exact: new RegExp(before + phrase.split(' ').map(escapeLiteral).join(gap) + after, 'gu'),
    near: new RegExp(String.raw`(?<![\p{L}\p{N}])${tolerantSource(phrase, true)}(?![\p{L}\p{N}])`, 'gu'),
  };
}

/** More letters than the speaker labels inside one quotation can add. */
const LABEL_LETTERS = 300;

/**
 * The places where the quotation can be. A regex over a whole record is slow, so
 * look for the longest word first and keep it only when all the other words are
 * near it. Spaces, numbers and punctuation do not count, so no place gets lost.
 */
function candidateSpans(doc: DocumentText, quote: CompiledQuote): Array<[number, number]> {
  if (quote.runs.length === 0) return [[0, doc.text.length]]; // digits only
  const { text, at } = doc.letters();
  const [longest, ...others] = quote.runs;
  const reach = quote.words.length + LABEL_LETTERS;
  const spans: Array<[number, number]> = [];
  for (let i = text.indexOf(longest); i !== -1; i = text.indexOf(longest, i + 1)) {
    const near = text.slice(Math.max(0, i - reach), i + reach);
    if (!others.every((run) => near.includes(run))) continue;
    // Up to the letter before and after, so digits and punctuation there are in it.
    const start = i - reach > 0 ? at[i - reach] : 0;
    const end = i + reach < at.length ? at[i + reach] : doc.text.length;
    const last = spans[spans.length - 1];
    if (last && start <= last[1]) last[1] = end;
    else spans.push([start, end]);
  }
  return spans;
}

/** The matches of `regex` that start in one of the candidate places. */
function matchesIn(doc: DocumentText, text: string, regex: RegExp, quote: CompiledQuote) {
  const found: Array<{ start: number; end: number }> = [];
  for (const [from, to] of candidateSpans(doc, quote)) {
    for (const m of text.slice(from, to).matchAll(regex)) {
      found.push({ start: from + m.index!, end: from + m.index! + m[0].length });
    }
  }
  return found;
}

/**
 * Every place in the document where the quotation is, or nearly is. A printed
 * line number is not a word of the page, so an exact hit can go over it but
 * never use it: `paid 12 dollars` is not on a page that says `paid`, then line 12,
 * then `dollars`.
 */
export function findQuote(doc: DocumentText, quote: CompiledQuote): QuoteHit[] {
  type Span = { start: number; end: number };
  const apartFrom = (others: Span[]) => (at: Span) => !others.some((o) => o.start < at.end && at.start < o.end);
  const near = matchesIn(doc, doc.text, quote.near, quote);
  // Every exact hit is a near hit too, so with no near hit there is no exact hit.
  const exact = near.length > 0 ? matchesIn(doc, doc.marked, quote.exact, quote) : [];
  const spaced = sameLetters(doc, quote).filter(apartFrom(near));

  const hit = ({ start, end }: Span, kind: QuoteHit['kind']): QuoteHit =>
    ({ from: doc.pageAt(start), to: doc.pageAt(end - 1), kind });
  const letters = (s: string) => s.replace(/[^\p{L}]/gu, '');
  const nearKind = (found: string, other: QuoteHit['kind']): QuoteHit['kind'] => {
    if (letters(found).length > letters(quote.words).length) return 'speaker-label';
    const numbers = found.match(/\d+/g) ?? [];
    const wanted = quote.numbers;
    let next = 0;
    for (const n of numbers) if (n === wanted[next]) next++;
    if (next < wanted.length && numbers.join('') !== wanted.join('')) return 'different-number';
    if (found.includes(GAP)) return 'missing-text';
    return numbers.join('') === wanted.join('') ? other : 'skipped-number';
  };

  return [
    ...exact.map((at) =>
      hit(at, doc.marked.slice(at.start, at.end).includes(LINE_MARK) ? 'across-line-number' : 'exact')),
    ...near.filter(apartFrom(exact)).map((at) => hit(at, nearKind(doc.marked.slice(at.start, at.end), 'punctuation'))),
    ...spaced.map((at) => hit(at, nearKind(doc.text.slice(at.start, at.end), 'spacing'))),
  ];
}
