/**
 * Which OCR reading of a page to keep. A page can be read from a picture on it
 * or from a drawing of the whole page (docs/tasks/52-partial-index-repair.md).
 */

import { printedLineNumbers } from '../citations/line-number-detector';
import type { OCRResult } from './ocr-engine';

/** A shorter text can be a stamp on a full page. The ingest does not index it. */
export const MIN_PAGE_TEXT_LENGTH = 100;
/** With this many different numbers, a reading can be a table of amounts. */
const MANY_NUMBERS = 10;
/** Two readings of the same words differ by a few percent. */
const CLEARLY_MORE = 1.1;

const isPartial = (r: OCRResult) => !!(r.rejected || r.truncated || r.salvaged);
const isShort = (r: OCRResult) => (r.text?.trim().length ?? 0) < MIN_PAGE_TEXT_LENGTH;

function measure(text: string) {
  const tokens = text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  // Numbers do not count as words. Printed line numbers would hide a lost line, and
  // OCR can loop and count ("Page 1 of 400, Page 2 of 400"): then each one is new.
  const count = new Map<string, number>();
  let total = 0;
  for (const w of tokens) {
    if (/\p{N}/u.test(w)) continue;
    count.set(w, (count.get(w) ?? 0) + 1);
    total++;
  }
  // The different numbers, without those that only count up.
  const seen = new Set(text.match(/\d+/g)?.map(Number));
  const numbers = [...seen].filter((n) => !seen.has(n - 1)).length;
  // Printed transcript lines that have words after the number.
  const lines = new Set(printedLineNumbers(text)
    .filter((n) => /^[ \t]+\S/.test(text.slice(n.end))).map((n) => n.line)).size;
  return { total, distinct: count.size, count, numbers, lines };
}

/** The part of the words of `a` that `b` holds too. */
function covered(a: ReturnType<typeof measure>, b: ReturnType<typeof measure>, partial: boolean): number {
  let hits = 0;
  let total = 0;
  for (const [word, n] of a.count) {
    const other = b.count.get(word) ?? 0;
    // A loop repeats a word much more often than the page does.
    if (partial && n > 10 && n > other * 3) continue;
    hits += Math.min(n, other);
    total += n;
  }
  return total > 0 ? hits / total : 1;
}

/**
 * Returns `other` only when it is clearly better:
 * - `current` is short, such as a stamp: the longer text wins.
 * - `current` is a part of the page: the longer or richer text wins.
 * - `current` looks complete: `other` must hold its words and clearly more, or
 *   the same words with printed line numbers, or be a much fuller page. A part
 *   of the page wins only when it is far fuller, as against a logo.
 * A reading with many numbers never loses to one without most of them: a page of
 * amounts can have no words. Printed transcript line numbers are kept, because the page and line citations
 * need them, unless much of the page would be missing.
 */
export function betterReading(current: OCRResult, other: OCRResult): OCRResult {
  const [textA, textB] = [current.text?.trim() ?? '', other.text?.trim() ?? ''];
  if (!textB) return current;
  if (isShort(current)) return textB.length > textA.length ? other : current;

  const [a, b] = [measure(textA), measure(textB)];
  const partial = isPartial(current);
  // A misread copy has more different words, but not more words.
  const muchFuller = b.distinct >= a.distinct * 2 && (partial || b.total >= a.total * 1.5);
  const losesLines = a.lines - b.lines > 2 && b.lines < a.lines / 2;
  const losesNumbers = a.numbers >= MANY_NUMBERS && b.numbers < a.numbers * 0.9;
  // Only a whole reading with clearly more words is better then: the numbers were a loop.
  if (losesNumbers && !(partial && !isPartial(other) && b.distinct >= 20 && b.distinct > a.distinct * CLEARLY_MORE)) return current;
  if (losesLines && !(partial && (muchFuller || b.total > a.total * 1.25))) return current;
  if (!partial && isPartial(other)) return a.distinct > 0 && b.distinct >= a.distinct * 3 ? other : current;
  if (muchFuller && a.distinct > 0) return other;

  const share = covered(a, b, partial);
  if (partial && isPartial(other)) {
    // Two parts: the other must hold this one, and more words or more numbers.
    const moreNumbers = b.numbers >= MANY_NUMBERS && b.numbers > a.numbers * CLEARLY_MORE;
    return share >= 0.8 && (b.distinct > a.distinct * CLEARLY_MORE || moreNumbers) ? other : current;
  }
  if (partial) {
    // A longer text with fewer different words is a loop.
    const longer = textB.length > textA.length && b.distinct * CLEARLY_MORE >= a.distinct;
    if (longer || b.distinct > a.distinct * CLEARLY_MORE) return other;
    return share >= 0.95 ? other : current;
  }
  if (b.lines - a.lines > 2 && share >= 0.98) return other;
  return share >= 0.8 && b.distinct > a.distinct * CLEARLY_MORE && b.total > a.total * CLEARLY_MORE ? other : current;
}

/**
 * Reads the drawing of a whole page. The drawing is clean, and the contrast and
 * sharpen steps made OCR loop or skip lines on some pages, so they are only the
 * second try, for a faint scan.
 */
export async function readDrawnPage(
  drawing: Buffer,
  prepare: (image: Buffer) => Promise<Buffer>,
  recognize: (image: Buffer) => Promise<OCRResult>,
): Promise<OCRResult> {
  const plain = await recognize(drawing);
  if (!isPartial(plain) && !isShort(plain)) return plain;
  let prepared: Buffer;
  try {
    prepared = await prepare(drawing);
  } catch {
    return plain;
  }
  if (prepared.equals(drawing)) return plain;
  let second: OCRResult;
  try {
    second = await recognize(prepared);
  } catch (error) {
    // No text, or a few words, and no second opinion: the page is not read.
    if (isShort(plain) && !plain.rejected) throw error;
    return plain;
  }
  // The same: OCR saw text and could not return it, so this is not an empty page.
  if (isShort(plain) && second.rejected) return second;
  return betterReading(plain, second);
}
