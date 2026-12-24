/**
 * The rules for matching a phrase against document text. `scan_for_pattern` and
 * `verify_citation` share them, so the two cannot disagree about what a page
 * says (docs/tasks/90).
 */

// ── Text folding (docs/tasks/18) ────────────────────────────────────────────
//
// The FTS index already folds at index time (`asciiFolding: true`,
// src/lib/vector/vector-store.ts), so keyword *recall* is not the gap. The gap
// is the regex comparison, which tests a raw pattern against raw text: a
// quotation pasted out of Word carries a curly apostrophe the corpus does not
// use, and a name transliterated with diacritics in one filing and without in
// another matches only one of the two. Fold both sides; return the raw text.

/** Punctuation that folds to its ASCII form. Case is NOT folded here — the
 *  regex already runs case-insensitive, and case-folding would widen it. */
const FOLD_CHARS: Record<string, string> = {
  '‘': "'", '’': "'", '‚': "'", '‛': "'", '′': "'", '‵': "'",
  '“': '"', '”': '"', '„': '"', '‟': '"', '″': '"', '‶': '"',
  '‐': '-', '‑': '-', '‒': '-', '–': '-', '—': '-',
  '―': '-', '−': '-',
  ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ',
  ' ': ' ', ' ': ' ', '　': ' ',
};

/** Letters that NFKD does not split. The index stores them as these letters too. */
const FOLD_LETTERS: Record<string, string> = {
  'ı': 'i', 'ø': 'o', 'Ø': 'O', 'ł': 'l', 'Ł': 'L', 'đ': 'd', 'Đ': 'D', 'ð': 'd', 'Ð': 'D',
  'þ': 'th', 'Þ': 'TH', 'æ': 'ae', 'Æ': 'AE', 'œ': 'oe', 'Œ': 'OE', 'ß': 'ss',
};

const COMBINING_MARKS = /[̀-ͯ᪰-᫿᷀-᷿⃐-⃰︠-︯]/g;
/** Nothing outside ASCII means nothing to fold — the fast path a 250k-row scan needs. */
const NEEDS_FOLD = /[^\x00-\x7f]/;

function foldChar(ch: string): string {
  const mapped = FOLD_CHARS[ch] ?? FOLD_LETTERS[ch];
  if (mapped !== undefined) return mapped;
  return ch.normalize('NFKD').replace(COMBINING_MARKS, '');
}

/** Folded form only. Identity for pure-ASCII input. */
export function foldText(raw: string): string {
  if (!NEEDS_FOLD.test(raw)) return raw;
  let out = '';
  for (let i = 0; i < raw.length; i++) out += foldChar(raw[i]);
  return out;
}

/**
 * Folded form plus an index map back to the raw string, so a match found in
 * folded space can be sliced out of the raw text. `map[i]` is the raw offset of
 * folded character `i`; `map[folded.length]` is `raw.length`. `map === null`
 * means the fold was the identity and offsets need no translation.
 *
 * Without this, folding would silently cite the wrong span: NFKD decomposition
 * and a wide-dash-to-hyphen map both change string length.
 */
export function foldWithMap(raw: string): { text: string; map: number[] | null } {
  if (!NEEDS_FOLD.test(raw)) return { text: raw, map: null };
  let out = '';
  const map: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const folded = foldChar(raw[i]);
    for (let k = 0; k < folded.length; k++) {
      out += folded[k];
      map.push(i);
    }
  }
  map.push(raw.length);
  return { text: out, map };
}

// ── Line-number tolerance (docs/tasks/17) ───────────────────────────────────

/**
 * What a literal space becomes: at least one whitespace character, optionally a
 * printed line number and more whitespace.
 *
 * The `\s+` is load-bearing. The v10 report proposed `\s*(?:\d{1,3}\s+)?\s*`,
 * in which every quantifier is zero-or-more — that makes whitespace optional,
 * so `the court` would match `thecourt`, manufacturing exactly the
 * false-positive class task #16 exists to remove.
 */
const LINE_BREAK_GAP = '\\s+(?:\\d{1,3}\\s+)?';

/** Index of the `]` closing the class opened at `start`, or -1 if unterminated. */
function characterClassEnd(source: string, start: number): number {
  let j = start + 1;
  while (j < source.length) {
    if (source[j] === '\\') { j += 2; continue; }
    if (source[j] === ']') return j;
    j += 1;
  }
  return -1;
}

/**
 * Rewrite every *literal* space run in a regex source as `LINE_BREAK_GAP`.
 *
 * Deliberately narrow: a space inside a character class is left alone (it is
 * one alternative of a set, not a gap between words), whitespace the caller
 * wrote as `\s` is left alone (it is already their choice), and a space a
 * quantifier applies to is left alone (`ledger ?closed` means "optional
 * space"; rewriting it would make the space mandatory and change the answer).
 */
function insertLineTolerance(source: string): { source: string; changed: boolean } {
  let out = '';
  let changed = false;
  let i = 0;

  while (i < source.length) {
    const c = source[i];

    if (c === '\\') {
      out += source.slice(i, i + 2);
      i += 2;
      continue;
    }

    if (c === '[') {
      const close = characterClassEnd(source, i);
      if (close === -1) { out += source.slice(i); break; }
      out += source.slice(i, close + 1);
      i = close + 1;
      continue;
    }

    if (c === ' ') {
      let j = i;
      while (j < source.length && source[j] === ' ') j += 1;
      const next = source[j];
      if (next === '*' || next === '+' || next === '?' || next === '{') {
        out += source.slice(i, j); // quantified — the caller's spacing stands
      } else {
        out += LINE_BREAK_GAP;
        changed = true;
      }
      i = j;
      continue;
    }

    out += c;
    i += 1;
  }

  return { source: out, changed };
}

export function escapeLiteral(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The single pattern-preparation step. Tasks 17 and 18 both rewrite the source
 * before compiling, so they compose here rather than as two passes that could
 * fight (folding must run first: a non-breaking space becomes a plain space,
 * which line tolerance then treats as a gap).
 */
export interface PreparedPattern {
  /** What every match — post-filter, full scan, snippet — is tested against. */
  regex: RegExp | null;
  /** The same pattern without line tolerance, for the crossed-a-line warning. */
  strictRegex: RegExp | null;
  /** True when a literal space was actually rewritten. */
  lineTolerant: boolean;
  /** True when a rewritten source failed to compile and we fell back. */
  degraded: boolean;
}

export function preparePattern(
  pattern: string,
  opts: { literal: boolean; linePermissive: boolean; fold: boolean },
): PreparedPattern {
  const compile = (s: string): RegExp | null => {
    try { return new RegExp(s, 'i'); } catch { return null; }
  };

  // Fold first: `…` folds to three dots, and an unescaped dot matches anything.
  // Then make each tab or line end a space, so line tolerance treats it as a gap.
  const folded = opts.fold ? foldText(pattern) : pattern;
  const base = opts.literal
    ? escapeLiteral(opts.linePermissive ? folded.replace(/\s+/g, ' ') : folded)
    : pattern;
  const strictSource = opts.fold ? foldText(base) : base;
  const tolerant = opts.linePermissive
    ? insertLineTolerance(strictSource)
    : { source: strictSource, changed: false };

  let lineTolerant = tolerant.changed;
  let degraded = false;
  let regex = compile(tolerant.source);

  // A rewrite that will not compile must not silently disable matching.
  if (!regex && tolerant.source !== strictSource) {
    regex = compile(strictSource);
    lineTolerant = false;
    degraded = regex !== null;
  }
  if (!regex && strictSource !== base) {
    regex = compile(base);
    lineTolerant = false;
    degraded = regex !== null;
  }

  return {
    regex,
    strictRegex: lineTolerant ? compile(strictSource) : regex,
    lineTolerant: lineTolerant && regex !== null,
    degraded,
  };
}

// ── Quotations against joined page text (docs/tasks/90, 91, 99) ─────────────

/** Marks in joined page text. A document never holds these private-use characters. */
export const LINE_MARK = '\uE000';
export const GAP = '\uE001';
export const BREAK = '\uE002';

/**
 * Folded text for a quotation check. A long dash becomes `--`, not `-`: with one
 * `-`, `order—the` would look like the one word `order-the`.
 */
export function foldQuoteText(raw: string): string {
  return foldText(raw.replace(/[\uE000-\uE002]/g, ' ').replace(/[—―]|-{2,}/g, '--'));
}

/**
 * Letters and digits, for a character class in `tolerantSource`. `\p{L}` stands in it
 * many times, and then one regex takes 15 ms to build. Folded text needs only this.
 */
const WORD = String.raw`A-Za-z0-9\u00C0-\u1FFF\u2C00-\u2DFF\u3040-\uD7FF\uF900-\uFDFF\uFE70-\uFEFC`;
/**
 * A speaker label at the start of a transcript turn, such as `Q.`, `Q` or `MR. ROE:`, in
 * small letters. It can also skip the word `a` that starts a numbered line, so a match
 * that needs it is never exact.
 */
const SPEAKER_LABEL = String.raw`(?:(?:q|a|the (?:court|witness|reporter|clerk|bailiff)|(?:by )?(?:mr|ms|mrs|dr)\.? [${WORD}'-]+)\s*[.:]|[qa](?=\s))`;
/** Between two letters of a word: nothing, a hidden character, or a hyphen at a line end. */
const WORD_SPLIT = String.raw`(?:[\u00AD\u200B-\u200D\u2060\uFEFF]|-[ \t]*\r?\n\s*(?:\d{1,3}\s+)?)?`;

/**
 * A plain phrase as a regex source (flag `u`, and `i` or small letters) that forgives what OCR and a
 * transcript layout do to spacing: a word split at a line end, a space beside
 * punctuation, and a line number with a full stop or a speaker label after it.
 *
 * With `ignorePunctuation`, the punctuation may differ too, and one number may
 * stand between two words. Two words always keep a separator: `the court` never
 * matches `thecourt`. A hit is never proof of the exact words.
 */
export function tolerantSource(phrase: string, ignorePunctuation = false): string {
  const words = (phrase.match(/[\p{L}\p{N}]+/gu) ?? []).map((w) => [...w].join(WORD_SPLIT));
  const between = phrase.split(/[\p{L}\p{N}]+/u); // one more than `words`

  if (ignorePunctuation) {
    const s = String.raw`[^${WORD}${BREAK}]`;
    const number = String.raw`(?:(?<![${WORD}])\d{1,3}${s}+)?`;
    // After a line end or a number only, so that a word `a` is not skipped.
    const label = String.raw`(?:(?<=\n[ \t]*|\d\.?\s+)${SPEAKER_LABEL}\s*)?`;
    return words.reduce((source, word, i) =>
      `${source}${s}${/\s/.test(between[i]) ? '+' : '*'}${number}${label}${word}`);
  }

  const gap = String.raw`\s+(?:\d{1,3}\.?\s+(?:${SPEAKER_LABEL}\s*)?)?`;
  return between.map((text, i) => {
    const marks = text.match(/\S/gu)?.map(escapeLiteral) ?? [];
    // The two ends of the phrase need no space around their punctuation.
    const left = i === 0 ? '' : marks.length > 0 ? `(?:${gap}|\\s*)` : text && gap;
    const right = i === between.length - 1 || marks.length === 0 ? '' : `(?:${gap}|\\s*)`;
    return left + marks.join('\\s*') + right + (words[i] ?? '');
  }).join('');
}
