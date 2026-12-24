import { createHash } from 'crypto';
import { BaseMCPTool } from './base-tool';
import {
  ToolMetadata,
  ToolExecutionContext,
  ToolConfigEntry,
} from '../tool-types';
import { SearchQuery, SearchResult, MatchQuery, Operator, type VectorStore } from '../../vector/vector-store';
import { keywordIndexGap } from '../../vector/keyword-index';
import { guardClauses, keepInScope, outOfScopeWarning } from '../../vector/where-clause';
import { splitContextLine } from '../../ingestion/context-line';
import { buildRecordCitationInput, isReportersRecordType } from '../../citations/record-citation-input';
import { linesOfMatch } from '../../citations/line-number-detector';
import { attachMotionIds } from '../motion-resolution';
import { resolveCaseScope, caseScopeFilter, caseScopeIds } from '../case-scope';
import { escapeLiteral, foldText, foldWithMap, preparePattern, tolerantSource } from '../text-match';
import { getCorpusDenominator, provenAbsenceClause } from '../corpus-denominator';
import { scanCompleteness, type ScanCompleteness } from '../scan-completeness';
import { buildCaseCitationContexts, defaultCitationContext, type CaseCitationContext } from '../case-citation-context';

/** How a page of results was produced. Always present on the result. */
export type ScanStrategy = 'fts+regex' | 'full-scan';

export interface ScanForPatternParams {
  /** One regex. Send this or `patterns`, not both. */
  pattern?: string;
  /** Plain-text phrases, with an answer for each (docs/tasks/92). */
  patterns?: string[];
  /** Rows to return for each phrase. It does not bound what is read. */
  perPatternLimit?: number;
  /** Row fields to return. Default: all (docs/tasks/31). */
  fields?: string[];
  /** Cut each row's `text` to about this many characters around the match. */
  snippetChars?: number;
  caseId?: string;
  /** Subset scope — mutually exclusive with `caseId`. Becomes `case_id IN (…)`. */
  caseIds?: string[];
  /** One document. The filter goes with the case scope, and never widens it. */
  documentId?: string;
  /** PDF pages of `documentId`. */
  pages?: number[];
  limit?: number;
  /** Opaque page token returned as `nextCursor` by a previous call. */
  cursor?: string;
  /**
   * Pre-extracted Lance/SQL where-clauses to merge into the retrieval
   * filter as hard constraints. Each string is already SQL-escaped at the
   * call site (typically by `extractFieldFilters()` in
   * src/lib/search/boolean-to-fts.ts). Used by deep-search's per-chip
   * pattern dispatch so the regex backstop respects the same scope as
   * the main vector+FTS retrieval.
   */
  whereClauses?: string[];
  /**
   * `'phrase'` (default) verifies every returned row against the pattern.
   * `'keyword'` restores the legacy bag-of-words behaviour for a non-regex
   * pattern and always says, in `warnings[]`, that the rows are unverified.
   */
  mode?: 'phrase' | 'keyword';
  /**
   * Match across a printed transcript line number (default `true`). A literal
   * space in the pattern also matches "whitespace, a one-to-three digit line
   * number, whitespace". Set false to match the caller's spacing exactly.
   */
  linePermissive?: boolean;
  /**
   * Compare with curly quotes, dash variants and diacritics folded to ASCII on
   * both sides (default `true`). Returned text is always the raw document text.
   */
  fold?: boolean;
  /** Also match a plain phrase that differs in OCR spacing (docs/tasks/99). */
  ocrTolerant?: boolean;
}

/** The answer for one entry of `patterns`. */
export interface PhraseAnswer {
  phrase: string;
  /** `absent-over-index` comes only from a scan that read every chunk in scope. */
  status: 'found' | 'absent-over-index' | 'not-reached';
  /** Chunks that hold the phrase in their page text. */
  count: number;
  /** With `ocrTolerant`: how many of `count` hold it only by those rules. */
  tolerantCount?: number;
  /** The scan stopped early, so the real count can be higher. */
  countIsMinimum?: true;
  /** More chunks hold it than `chunkIds` lists. */
  more?: true;
  /** Chunks that hold it only in the line the indexer added. Not on the page. */
  contextOnly?: number;
  /** The first chunks that hold it. Each one is a row of `results`. */
  chunkIds: string[];
}

/** The transcript lines of a match. Left out when they are not clear (docs/tasks/98). */
interface MatchLines {
  matchLineStart?: number;
  matchLineEnd?: number;
  /** The lines come from the numbers printed beside the match, in the chunk text. */
  lineBasis?: 'printed-numbers';
}

/** With `ocrTolerant`: `tolerant` does not prove the exact words. */
interface MatchKind {
  matchKind?: 'exact' | 'tolerant';
}

interface PhraseMatch extends MatchLines, MatchKind {
  phrase: string;
  match: string;
  matchIn: 'page' | 'context';
}

export interface ScanForPatternResult {
  results: Array<MatchLines & MatchKind & {
    text: string;
    /** Id of the matched chunk. Feed it to `get_chunk_context` to read the
     *  passage that runs past this chunk's edge. */
    chunkId?: string;
    document: string;
    page: number;
    match: string;
    /** Where `match` is. `page` = the document's own text. `context` = only the
     *  line the indexer added before it (case, filing type, summary), which is
     *  not on the page. Absent when nothing in the row matched. */
    matchIn?: 'page' | 'context';
    /** With `patterns`: every phrase that this row holds. */
    matches?: PhraseMatch[];
    /** `text` is only a part of the chunk, because of `snippetChars`. */
    textCut?: true;
    citation?: string;
    citationShort?: string;
    filingType?: string;
    volumeNumber?: number;
    caseNumber?: string;
    /** Owning case id — ChunkProvenance parity with query_case_knowledge, and
     *  the argument every case-scoped tool requires (REPORT-discovery-tools §5). */
    caseId?: string;
    /** Motion whose page range contains this hit, when one resolves. */
    motionId?: string;
    filingSlug?: string;
  }>;
  /** With `patterns`: one answer for each phrase, in the order they were sent. */
  phrases?: PhraseAnswer[];
  /** How this page was produced. `full-scan` = regex run over the raw text column. */
  strategy: ScanStrategy;
  /** FTS candidates retrieved before the regex post-filter (`fts+regex` only). */
  candidatePool?: number;
  /** Rows read off the chunk table during this call (`full-scan` only). */
  scanned?: number;
  /** True when the scan stopped early (time box / row cap) — recall is bounded. */
  truncated?: boolean;
  /** Page token for the next call. Absent = this page is the end of the answer. */
  nextCursor?: string;
  /** What this answer covers, for code to read. `warnings` says it to a person. */
  completeness: ScanCompleteness;
  /** Non-fatal recall caveats. Empty array = the answer is believed complete. */
  warnings: string[];
}

/**
 * Extract literal keywords from a regex pattern for FTS recall.
 * Strips regex metacharacters and returns meaningful words.
 */
function extractKeywordsFromPattern(pattern: string): string[] {
  // Remove regex metacharacters and special constructs
  const cleaned = pattern
    .replace(/\\[bBdDwWsSn.]/g, ' ')   // character classes
    .replace(/[.*+?^${}()|[\]\\]/g, ' ') // metacharacters
    .replace(/\{[^}]*\}/g, ' ')          // quantifiers like {2,3}
    .replace(/[<>]/g, ' ');

  return cleaned
    .split(/\s+/)
    .map(w => w.trim())
    .filter(w => w.length >= 2); // Only meaningful words (2+ chars)
}

/** A literal word-character run inside a regex, with its flanking context. */
interface LiteralRun {
  text: string;
  /** True when nothing to the left can extend this run into a bigger index token. */
  leftClean: boolean;
  /** Same, to the right. */
  rightClean: boolean;
}

/** Escapes that can only match a token separator (so a run beside one is whole). */
const SEPARATOR_ESCAPES = new Set(['b', 's', 'n', 'r', 't', 'f', 'v', 'W', 'A', 'Z', 'z']);

/**
 * Walk a regex and pull out its literal `[A-Za-z0-9_]` runs, recording whether
 * each run is flanked by something that guarantees a token boundary.
 *
 * This is what tells `[Uu]nbeknownst` apart from `unbeknownst`: the run
 * `nbeknownst` sits immediately after a character class, so it is a *fragment*
 * of an index token, not a token — feeding it to BM25 FTS returns nothing.
 */
function literalRuns(pattern: string): LiteralRun[] {
  const runs: LiteralRun[] = [];
  let current = '';
  let leftClean = true; // start of pattern is a boundary
  let i = 0;

  const flush = (rightClean: boolean, nextLeftClean: boolean) => {
    if (current.length > 0) runs.push({ text: current, leftClean, rightClean });
    current = '';
    leftClean = nextLeftClean;
  };

  while (i < pattern.length) {
    const c = pattern[i];

    if (c === '\\') {
      const next = pattern[i + 1];
      // Escaped punctuation (\. \- \/) is a separator; \d \w \S are not.
      const clean = next === undefined
        ? true
        : /[A-Za-z0-9]/.test(next) ? SEPARATOR_ESCAPES.has(next) : true;
      flush(clean, clean);
      i += 2;
      continue;
    }

    if (c === '[') {
      const close = pattern.indexOf(']', i + 1);
      flush(false, false);
      i = close === -1 ? pattern.length : close + 1;
      continue;
    }

    if (c === '{') {
      // Quantifier: the atom it repeats is the previous char, so that char is
      // not reliably part of the literal run.
      if (current.length > 0) current = current.slice(0, -1);
      const close = pattern.indexOf('}', i + 1);
      flush(false, false);
      i = close === -1 ? pattern.length : close + 1;
      continue;
    }

    if (c === '*' || c === '+' || c === '?') {
      if (current.length > 0) current = current.slice(0, -1);
      flush(false, false);
      i += 1;
      continue;
    }

    if (c === '|' || c === '^' || c === '$') {
      flush(true, true);
      i += 1;
      continue;
    }

    if (c === '(' || c === ')') {
      // A group edge may abut word material on the other side, so treat it as
      // possibly token-extending. `(foo|bar)baz` really does mean `foobaz`.
      flush(false, false);
      i += 1;
      continue;
    }

    if (c === '.') {
      flush(false, false);
      i += 1;
      continue;
    }

    if (/[A-Za-z0-9_]/.test(c)) {
      current += c;
      i += 1;
      continue;
    }

    // Any other literal (space, comma, hyphen, apostrophe): a token separator
    // for the FTS tokenizer.
    flush(true, true);
    i += 1;
  }

  flush(true, true);
  return runs;
}

/**
 * Literal runs usable as FTS keywords: whole index tokens of ≥3 chars.
 *
 * A run flanked on both sides by boundaries is trivially whole. A run that is
 * not gets one rescue: if the compiled regex still matches the run standing
 * alone between separators, it is whole after all (this is what keeps
 * `\bfoo\b|\bbar\b` — the shape `/api/search/ai` builds — on the FTS path).
 */
/**
 * The FTS index is built with `removeStopWords: true`
 * (`src/lib/vector/vector-store.ts`), so a keyword that is a stopword is
 * dropped by the tokenizer and contributes nothing to recall. This is
 * tantivy's English set. A *superset* is the safe direction here: an extra
 * word costs a full scan, a missing one costs evidence.
 */
const FTS_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'but', 'by', 'for', 'if', 'in',
  'into', 'is', 'it', 'no', 'not', 'of', 'on', 'or', 's', 'such', 't', 'that',
  'the', 'their', 'then', 'there', 'these', 'they', 'this', 'to', 'was',
  'will', 'with',
]);

/** The index drops a token of this many characters or more (`maxTokenLength`). */
const FTS_MAX_TOKEN_LENGTH = 40;

/** One vowel, then one consonant: the stemmer puts an `e` back (`noted` → `note`). */
const SHORT_SYLLABLE = /(?:^|[^aeiouy])[aeiouy][^aeiouwxy]$/;

/**
 * True when the index would stem this word to a stopword and then drop it, as it
 * does with `willing`, `wills`, `willful`, `its` and `theirs` (task 86).
 *
 * The index stems with Snowball English before it removes stopwords. This follows
 * the steps that can end in a word as short as a stopword. It was checked
 * against the index with 236,930 words: it flags all 347 that the index drops,
 * and 20 dictionary words that the index keeps.
 */
function stemsToStopword(word: string): boolean {
  if (FTS_STOPWORDS.has(word)) return true;
  // The stemmer has its own rule for these two.
  if (word.length < 3 || word === 'only' || word === 'inning') return false;

  const base = word.replace(/(?:ly|li|ful|ness)$/, '').replace(/([aeiouy].*[^s])s$/, '$1');
  if (base !== word && stemsToStopword(base)) return true;

  const verb = /^(.*[aeiouy].*)(?:ed|ing)(?:ly)?$/.exec(word)?.[1];
  if (verb) {
    if (FTS_STOPWORDS.has(`${verb}e`)) return true;
    if (!SHORT_SYLLABLE.test(verb) && stemsToStopword(verb)) return true;
    if (/(.)\1$/.test(verb) && stemsToStopword(verb.slice(0, -1))) return true; // `butting`
  }

  const noE = /^(.{3,})e$/.exec(word)?.[1];
  return noE !== undefined && !SHORT_SYLLABLE.test(noE) && stemsToStopword(noE);
}

/** A keyword FTS can actually match: a whole token that survives the tokenizer. */
export function isReachableKeyword(word: string): boolean {
  return word.length < FTS_MAX_TOKEN_LENGTH && !stemsToStopword(word.toLowerCase());
}

/**
 * Drop the group delimiters a naive `|` split leaves stranded on a segment.
 *
 * `(unbeknownst|safeguarding)` splits into `(unbeknownst` and `safeguarding)`,
 * and both parens make `literalRuns` mark the run as possibly token-extending —
 * so a perfectly reachable alternation looked uncovered and scanned linearly.
 *
 * Only a *leading* `(` / `(?:` and a *trailing* `)` come off. An interior `)`
 * stays: `(foo|bar)baz` really does mean `barbaz`, so that segment must remain
 * uncovered. An escaped `\)` is a literal paren, not a delimiter, and stays too.
 */
function stripGroupDelimiters(segment: string): string {
  let s = segment;
  if (s.startsWith('(?:')) s = s.slice(3);
  else if (s.startsWith('(')) s = s.slice(1);
  if (s.endsWith(')') && !s.endsWith('\\)')) s = s.slice(0, -1);
  return s;
}

/**
 * Split a pattern into alternation segments at *every* `|`, whatever its depth.
 *
 * Deliberately naive. Proper top-level parsing would keep `(MR\.|MS\.)` as one
 * unit, but the conservative split is what we want: a segment like `MR\.` that
 * yields no usable keyword marks the whole pattern as unreachable by FTS, which
 * is the correct conclusion. Over-splitting can only send us to a full scan —
 * it can never make us miss evidence.
 *
 * A pattern with no `|` is a single segment: **one branch**, decided by exactly
 * the same rule.
 */
function alternationSegments(pattern: string): string[] {
  return pattern.split('|').map(stripGroupDelimiters);
}

/**
 * True when some branch contributes no keyword FTS can reach, so BM25 recall
 * for that branch is zero and nothing downstream would say so.
 *
 * This is the discriminator that replaces "does the pattern contain `|`" — and
 * it is not a fact about alternations. A pattern with no `|` is a single
 * branch: `[Cc]ould not do` reduces to `not`, a stopword the tokenizer removes,
 * so keyword recall for it is zero however many spaces it contains.
 *
 * Conversely, a pattern whose every branch contributes a real, non-stopword
 * whole token is *trustworthy* when FTS returns nothing — the terms genuinely
 * are not in the corpus, and a linear pass would only be slower. That is the
 * `/api/search/ai` shape, and it must stay on the FTS path.
 */
function hasUncoveredBranch(pattern: string): boolean {
  // `null` regex = no rescue test: a segment is not a valid regex on its own,
  // and the whole-pattern rescue is exactly the bug this replaces.
  return alternationSegments(pattern).some(
    (seg) => !safeKeywords(seg, null).some(isReachableKeyword),
  );
}

function safeKeywords(pattern: string, regex: RegExp | null): string[] {
  const out: string[] = [];
  for (const run of literalRuns(pattern)) {
    if (run.text.length < 3) continue;
    if (run.leftClean && run.rightClean) {
      out.push(run.text);
      continue;
    }
    if (regex && regex.test(`aa ${run.text} zz`)) out.push(run.text);
  }
  return out;
}

/** One regex atom: an escape, a class, a `{…}` quantifier, or one character. */
const PATTERN_ATOMS = /\\[\s\S]|\[(?:\\[\s\S]|[^\]\\])*\]|\{[^}]*\}|[\s\S]/g;
/**
 * An atom that always ends an index token: `\b`, `\s`, `\W`, a text edge, or
 * literal ASCII punctuation or white space. Regex syntax is not on the list.
 */
const TOKEN_EDGE = /^(?:\\[bsWnrtfv^$.*+?()[\]{}|\\/-]|[\s^$!"#%&',\-/:;<=>@`~])$/;

/**
 * The branches for which an empty keyword result does NOT prove an absence
 * (docs/tasks/86). The regex has no word edges of its own: `lantern` also
 * matches in `lanternlight` or in a joined OCR word, and the index holds those
 * as other tokens.
 *
 * A branch is proven only by a keyword that the query sent, that the index can
 * find, and that has a token edge on both sides. `literalRuns` counts the edge of
 * the pattern and `|` as clean. That is good enough to choose a strategy, not to
 * claim a proof, so this check stands apart and never changes the strategy.
 */
function unprovenBranches(pattern: string, sentKeywords: string[]): string[] {
  // Look-around text need not be in the match, and an optional group need not
  // match at all. No keyword in such a pattern proves anything.
  if (/\(\?(?!:)/.test(pattern) || /\)(?:[*?]|\{)/.test(pattern)) return [pattern];

  const sent = new Set(sentKeywords);
  return alternationSegments(pattern).filter((segment) => {
    const atoms = segment.match(PATTERN_ATOMS) ?? [];
    for (let i = 0; i < atoms.length; i++) {
      let word = '';
      const before = atoms[i - 1];
      while (i < atoms.length && /^\w$/.test(atoms[i])) word += atoms[i++];
      if (!word || before === undefined || !TOKEN_EDGE.test(before)) continue;
      const after = atoms[i];
      if (after === undefined || !TOKEN_EDGE.test(after)) continue;
      if (/^(?:[*?]|\{)/.test(atoms[i + 1] ?? '')) continue; // an optional edge
      if (sent.has(word) && isReachableKeyword(word)) return false;
    }
    return true;
  });
}

/**
 * Reject patterns that can blow up the regex engine before we point them at
 * tens of thousands of chunks: nested quantifiers (`(a+)+`) and quantified
 * lookbehind. Cheap textual check — it only has to catch the shapes that make
 * a linear scan hang.
 */
function catastrophicReason(pattern: string): string | null {
  if (/\(\?<[=!][^)]*[*+]/.test(pattern)) {
    return 'unbounded lookbehind';
  }
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] !== ')') continue;
    const after = pattern[i + 1];
    if (after !== '*' && after !== '+' && after !== '{') continue;
    // Walk back to the matching '(' and inspect the group body.
    let depth = 0;
    let start = -1;
    for (let j = i; j >= 0; j--) {
      if (pattern[j] === ')' && pattern[j - 1] !== '\\') depth++;
      else if (pattern[j] === '(' && pattern[j - 1] !== '\\') {
        depth--;
        if (depth === 0) { start = j; break; }
      }
    }
    if (start === -1) continue;
    if (bodyIsAmbiguouslyRepeatable(pattern.slice(start + 1, i))) {
      return 'nested quantifier';
    }
  }
  return null;
}

/**
 * True when a quantified group's body can match the same text many ways —
 * i.e. it holds an unbounded quantifier and *nothing mandatory* to anchor an
 * iteration. `(a+)+`, `(\d+)+`, `(\s*\w*)*` blow up; `(ab+c)+` and
 * `(No\.\s*\d+)+` do not, because each iteration must start on a fixed atom.
 */
function bodyIsAmbiguouslyRepeatable(body: string): boolean {
  let hasUnboundedQuantifier = false;
  let hasMandatoryAtom = false;
  let i = 0;

  while (i < body.length) {
    const c = body[i];

    // Structural chars carry no obligation of their own.
    if (c === '|' || c === '(' || c === ')' || c === '^' || c === '$') { i += 1; continue; }

    // Consume one atom.
    let atomIsBoundary = false;
    if (c === '\\') {
      atomIsBoundary = SEPARATOR_ESCAPES.has(body[i + 1] ?? '') && /[A-Za-z]/.test(body[i + 1] ?? '');
      i += 2;
    } else if (c === '[') {
      const close = body.indexOf(']', i + 1);
      i = close === -1 ? body.length : close + 1;
    } else {
      i += 1;
    }

    // …then the quantifier applied to it, if any.
    let quantified = false;
    const q = body[i];
    if (q === '*' || q === '+' || q === '?') {
      quantified = true;
      if (q !== '?') hasUnboundedQuantifier = true;
      i += 1;
    } else if (q === '{') {
      const close = body.indexOf('}', i + 1);
      const spec = body.slice(i + 1, close === -1 ? body.length : close);
      quantified = true;
      if (/^\d+,\s*$/.test(spec)) hasUnboundedQuantifier = true;
      i = close === -1 ? body.length : close + 1;
    }

    if (!quantified && !atomIsBoundary) hasMandatoryAtom = true;
  }

  return hasUnboundedQuantifier && !hasMandatoryAtom;
}

/** A plain phrase as the regex of `ocrTolerant`. It runs on text folded the same way. */
function tolerantPattern(phrase: string, fold: boolean): RegExp {
  return new RegExp(tolerantSource((fold ? foldText(phrase) : phrase).trim()), 'iu');
}

/** What a search adds to a row. `text` replaces the chunk text when it is cut. */
interface RowMatch extends MatchLines, MatchKind {
  match: string;
  matchIn?: 'page' | 'context';
  text?: string;
  textCut?: true;
}

/** The pattern can match a space, so its text can be in two chunks. */
const CAN_SPAN_WORDS = /\s|\\[sSWD]|\.|\[\^/;
const BREAK_WARNING =
  'A phrase that runs over the end of a chunk or a page is not found by this scan, so an absent phrase can ' +
  'still be in the document. To check a quotation, call `verify_citation`: it joins the chunks.';

/**
 * The first hit of `patterns`, cut from the RAW text. Folding can change the
 * length, so the match is found in the folded text and mapped back: a caller
 * must see and cite what the document says.
 *
 * The page text comes first: a hit in the added line is not on the page, and it
 * must not hide the real one (docs/tasks/85). The whole text comes last, for a
 * match that runs over the end of the added line.
 *
 * With `snippetChars`, `text` is the part of the page around the hit. The lines are
 * for a transcript only: other filings hold numbered lists that look the same.
 */
function locateMatch(
  { text, metadata }: SearchResult,
  patterns: RegExp[],
  { fold, isTranscript, snippetChars, tolerant }: {
    fold: boolean;
    isTranscript: boolean;
    snippetChars?: number;
    /** Tried after `patterns`. Each hit then says which of the two found it. */
    tolerant?: RegExp | null;
  },
): RowMatch {
  const { context: addedLine, page } = splitContextLine(text, metadata.annotations);
  // Always from the page: the added line is not something to quote.
  const cut = (start: number, end: number): Pick<RowMatch, 'text' | 'textCut'> => {
    const part = snippetChars ? snippetAround(page, start, end, snippetChars) : text;
    return part === text ? {} : { text: part, textCut: true };
  };
  for (const [raw, matchIn] of [[page, 'page'], [addedLine, 'context'], [text, 'context']] as const) {
    const { text: haystack, map } = fold ? foldWithMap(raw) : { text: raw, map: null };
    for (const re of tolerant ? [...patterns, tolerant] : patterns) {
      const m = re.exec(haystack);
      if (!m) continue;
      const at = (i: number) => (map ? map[i] : i);
      const start = at(m.index);
      const end = at(m.index + m[0].length);
      const lines = isTranscript && matchIn === 'page' ? linesOfMatch(raw, start, end) : null;
      return {
        match: raw.slice(start, end),
        matchIn,
        ...(tolerant ? { matchKind: re === tolerant ? 'tolerant' as const : 'exact' as const } : {}),
        ...(lines
          ? { matchLineStart: lines.first, matchLineEnd: lines.last, lineBasis: 'printed-numbers' as const }
          : {}),
        ...(matchIn === 'page' ? cut(start, end) : cut(0, 0)),
      };
    }
  }
  return { match: '', ...cut(0, 0) };
}

const CROSSED_LINE_WARNING =
  'At least one match on this page spans a printed transcript line number: it ' +
  'matched with line-number tolerance, not as contiguous text. Check the line ' +
  'break before quoting it. Pass `linePermissive: false` for strict spacing.';

/** The rules of `ocrTolerant`, for a caller that got no match. */
const OCR_RULES =
  'A zero here covers the exact words and the OCR rules tried: a space beside punctuation; a line ' +
  'number with a full stop or a speaker label after it; a word split by a hyphen at a line end; a ' +
  'hidden character in a word. A wrong letter was not tried.';

function tolerantWarning(rows: number): string {
  return (
    `${rows} of the rows match only by the OCR rules (\`matchKind: "tolerant"\`). That does not prove the ` +
    'exact words, and such a match can join the words of two speakers. Read the page before you quote.'
  );
}

/** Regex syntax. A pattern without it is plain text. */
const REGEX_META = /[.*+?^${}()|[\]\\<>]|\\[bBdDwWsSn]/;

/**
 * True when a regex reads like plain text: `$500 (net)` compiles, cannot match
 * its own text, and would end in a proven absence. Only a hint, so it may miss.
 */
function readsAsPlainText(pattern: string): boolean {
  const bare = pattern.replace(/\\[\s\S]|\[(?:\\[\s\S]|[^\]\\])*\]/g, '\0');
  return (
    /\$[^|)]/.test(bare) || //                              `$500`: nothing can follow the end
    /(?:^|\s)\([\w ,.'’-]+\)(?=$|[\s,.;:])/.test(bare) || // `paid (net) today`
    /\s\w*[A-Za-z](?<!s)\?$/.test(bare) || //               `did he go?`, not `these motions?`
    /(?:^|\s)(?:[A-Za-z]?\+)(?=$|[\s,.])/.test(bare) //     `A+ rating`, `one + two`
  );
}

/** Cursor payload. Opaque to callers; validated against the query on reuse. */
interface ScanCursor {
  s: ScanStrategy;
  /** `fts+regex`: index into the matched list. `full-scan`: row offset. */
  o: number;
  /** Query fingerprint — a cursor from another query must not silently page. */
  p: string;
  /** Table version the page read. Rows can move when it changes (docs/tasks/83). */
  v?: number;
}

/**
 * Everything that decides WHICH rows match. A new filter goes here, or a cursor
 * from another query would be accepted and skip rows. `limit` stays out: a
 * caller may change the page size between pages.
 */
interface ScanQueryIdentity {
  pattern: string;
  caseIds: string[];
  documentId: string | null;
  pages: number[];
  whereClauses: string[];
  mode: 'phrase' | 'keyword';
  linePermissive: boolean;
  fold: boolean;
  /** Left out when off, so that a cursor from before the option stays valid. */
  ocrTolerant?: true;
}

/** Pass resolved defaults: an omitted `fold` and `fold: true` are one query. */
function cursorKey(q: ScanQueryIdentity): string {
  const identity: ScanQueryIdentity = {
    ...q,
    caseIds: [...q.caseIds].sort(),
    pages: [...new Set(q.pages)].sort((a, b) => a - b),
    whereClauses: [...q.whereClauses].sort(),
  };
  return createHash('sha256').update(JSON.stringify(identity)).digest('base64url');
}

function encodeCursor(c: ScanCursor): string {
  return Buffer.from(JSON.stringify(c), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): ScanCursor | null {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (typeof parsed?.o !== 'number' || (parsed.s !== 'fts+regex' && parsed.s !== 'full-scan')) {
      return null;
    }
    return parsed as ScanCursor;
  } catch {
    return null;
  }
}

const STRATEGY_CHANGED =
  'Strategy changed mid-answer: rows already returned on earlier pages may ' +
  'repeat here. De-duplicate before counting.';

/** Row shape both retrieval paths produce. */
type SearchResultRow = SearchResult;

/** Rows read per LanceDB page during a full scan. */
const SCAN_BATCH = 1000;
/** Wall-clock budget for one full-scan call before it reports partial results. */
const SCAN_TIME_BUDGET_MS = 10_000;
/** Hard ceiling on rows read in one call, regardless of the time box. */
const SCAN_MAX_ROWS = 250_000;
/** Largest page a caller may request. Beyond this, page with `cursor`. */
const MAX_PAGE_LIMIT = 200;
/** Most document pages one call may name. */
const MAX_PAGES = 100;
/** Most phrases one call may send. Each is tested on every chunk in scope. */
const MAX_PHRASES = 50;
const DEFAULT_PER_PHRASE = 5;
const MAX_PER_PHRASE = 50;
const MIN_SNIPPET = 50;
const MAX_SNIPPET = 4000;

/** Row fields that `fields` can name. */
const ROW_FIELDS = [
  'text', 'chunkId', 'document', 'page', 'match', 'matchIn', 'matchKind', 'matches', 'matchLineStart',
  'matchLineEnd', 'lineBasis', 'citation', 'citationShort',
  'filingType', 'volumeNumber', 'caseNumber', 'caseId', 'motionId', 'filingSlug', 'documentId',
  'blockType', 'headingPath', 'speakers', 'tableMarkdown',
];

/**
 * Keep the fields that the caller asked for. `matchIn` and `matchKind` always stay:
 * without them, a hit in the added line or by the OCR rules looks like a quotation.
 */
function projectRows(rows: ScanForPatternResult['results'], fields?: string[]): ScanForPatternResult['results'] {
  if (!fields) return rows;
  const keep = new Set([...fields, 'matchIn', 'matchKind', ...(fields.includes('text') ? ['textCut'] : [])]);
  return rows.map((row) =>
    Object.fromEntries(Object.entries(row).filter(([key]) => keep.has(key))) as (typeof rows)[number]);
}

/** The part of `page` around one match, cut between words. Never cuts the match. */
function snippetAround(page: string, start: number, end: number, size: number): string {
  if (page.length <= size) return page;
  const room = Math.max(0, size - (end - start));
  let from = Math.max(0, Math.min(start - Math.floor(room / 2), page.length - size));
  let to = Math.min(page.length, Math.max(end, from + size));
  while (from > 0 && from < start && !/\s/.test(page[from - 1])) from++;
  while (to < page.length && to > end && !/\s/.test(page[to])) to--;
  return page.slice(from, to).trim();
}

function invalidParams(message: string): Error {
  const err: any = new Error(message);
  err.code = 'INVALID_PARAMS';
  return err;
}

function pageList(pages: number[]): string {
  return `page${pages.length === 1 ? '' : 's'} ${pages.join(', ')}`;
}

export class ScanForPatternTool extends BaseMCPTool<
  ScanForPatternParams,
  ScanForPatternResult
> {
  getMetadata(): ToolMetadata {
    return {
      name: 'scan_for_pattern',
      displayName: 'Scan for Pattern',
      description:
        'Search for exact patterns in legal documents using regex. Character classes, ' +
        'alternations and mid-word fragments fall back to a true regex scan of the ' +
        'chunk text, so a pattern FTS cannot tokenize still returns its hits. Every ' +
        'result reports `strategy`, recall counts and `warnings[]`; page with ' +
        '`cursor` / `nextCursor` rather than raising `limit`. Results carry the ' +
        'same structure metadata as query_case_knowledge when available (documentId, ' +
        'blockType, headingPath, speakers, tableMarkdown). Scope with `caseId` (one ' +
        'case) or `caseIds` (a subset); unscoped spans every case. Scoping selects ' +
        'WHICH cases are searched — it does not raise the candidate pool, so exhaust ' +
        'a scoped search with `nextCursor` exactly as you would an unscoped one. ' +
        'To ask whether a phrase is on a cited page, send `documentId` and `pages`. ' +
        'Then a zero speaks for the chunks of those pages only, and "Nothing was ' +
        'searched" means that they have no indexed text: it is not an absence. ' +
        'Absence of `nextCursor` means the answer is complete OVER THE INDEX — every ' +
        'indexed chunk in scope was considered, which is not the same as every document ' +
        'in the case (call corpus_status for that gap). It is complete for ' +
        'a reason: a pattern with any branch the index cannot match (a fragment, a ' +
        'word under three characters, or a stopword) escalates to a full regex scan ' +
        'BEFORE the keyword query runs, and a candidate pool that came back capped ' +
        'escalates after it. An MCP caller also gets a full scan while some chunks are ' +
        'not in the keyword index yet. A keyword finds whole words only: put \\b on both ' +
        'sides of each word, or `warnings[]` names the branch that may miss matches. ' +
        'A zero over a fully covered, uncapped keyword pass is an ' +
        'absence proven OVER THE INDEX, and `warnings[]` names the denominator it was ' +
        'proven from — the indexed chunks, and how many of the scope\'s documents are ' +
        'indexed at all. Read that denominator before relying on a negative: an absence ' +
        'is proven of the corpus only at complete coverage, and coverage is currently ' +
        'partial and varies sharply per case (call corpus_status). A bounded answer ' +
        'always says what bounded it instead. ' +
        'Every returned row is VERIFIED to contain the pattern (mode: "phrase", the ' +
        'default) — a bag-of-words hit is never presented as a match. A literal space ' +
        'matches across a printed transcript line number, and curly quotes, dashes and ' +
        'diacritics are folded on both sides of the comparison, so a phrase pasted out ' +
        'of a brief still finds the corpus form. ' +
        '`matchIn` says where the match is: "page" is document text; "context" is only the ' +
        'line the indexer added (case, filing type, summary) and is NOT on the page. Count ' +
        'only "page" rows as a quotation. With `pattern`, `match` names ONE hit: a row can hold ' +
        'the other branches of a `|` too. To check several phrases, send `patterns`: plain text, ' +
        'one answer for each in `phrases[]` (found, absent-over-index or not-reached), and every ' +
        'phrase that a row holds in `matches`. In a transcript, `matchLineStart` and `matchLineEnd` ' +
        'are the lines of `match`, read from the numbers printed beside it. They are left out when ' +
        'they are not clear. The lines in `citation` are those of the whole chunk. ' +
        '`completeness` says the same as `warnings` for code: `exhaustiveOverIndex`, `provenAbsence`, and ' +
        'the documents and pages that the index covers.',
      version: '1.15.0',
      category: 'search',
      inputSchema: {
        type: 'object',
        properties: {
          pattern: {
            type: 'string',
            description:
              'Regex pattern to search for. Send this or `patterns`. Here `$ ( ) ? + . |` are regex: ' +
              'for plain text, use `patterns`.',
          },
          patterns: {
            type: 'array',
            items: { type: 'string' },
            minItems: 1,
            maxItems: MAX_PHRASES,
            description:
              `Phrases to find (1 to ${MAX_PHRASES}), as plain text, not regex. One read of the scope tests ` +
              'each phrase on each chunk, and `phrases[]` gives each its own status and count. A phrase ' +
              'also matches inside a longer word. It does not match over a chunk break or a page break. ' +
              'Not with `pattern`, `limit`, `cursor` or `mode`.',
          },
          perPatternLimit: {
            type: 'integer',
            description:
              `Rows to return for each phrase of \`patterns\` (default ${DEFAULT_PER_PHRASE}, max ${MAX_PER_PHRASE}). It does ` +
              'not bound what is read, so `count` stays exact.',
          },
          caseId: {
            type: 'string',
            description:
              'Restrict the scan to one case (Case id, from list_cases). Omit to scan every case. Mutually exclusive with caseIds.',
          },
          caseIds: {
            type: 'array',
            items: { type: 'string' },
            minItems: 1,
            description:
              'Restrict the scan to a subset of cases (Case ids, from list_cases). Mutually exclusive with caseId. Selects which cases are searched; it does not raise the candidate pool.',
          },
          documentId: {
            type: 'string',
            description:
              'Search one document (the `documentId` of a result row). With a case scope, the ' +
              'document must be in it.',
          },
          pages: {
            type: 'array',
            items: { type: 'integer' },
            minItems: 1,
            maxItems: MAX_PAGES,
            description:
              `Search only these pages of \`documentId\` (1 to ${MAX_PAGES} pages). This is the PDF page, ` +
              'the `page` of a result row. The number printed on a transcript page can differ. A ' +
              'phrase that runs over a page break or a chunk break is not found.',
          },
          whereClauses: {
            type: 'array',
            items: { type: 'string' },
            description:
              'More SQL filter clauses, joined with AND (advanced; the dashboard uses them). ' +
              'Columns: document_id, page_number, case_id, filing_id, filing_type, document_type, ' +
              'volume_number, record_status. Single quotes around text, none around numbers: ' +
              'filing_type = \'motion\', page_number IN (2, 3). For a page, use `documentId` and `pages`.',
          },
          limit: {
            type: 'number',
            description:
              'Results per page (default: 10, max: 200). This bounds the page, not ' +
              'the answer — follow `nextCursor` for the rest.',
          },
          cursor: {
            type: 'string',
            description: 'Page token from a previous call\'s `nextCursor`.',
          },
          mode: {
            type: 'string',
            enum: ['phrase', 'keyword'],
            description:
              'phrase (default): every returned row is verified to contain the pattern. ' +
              'keyword: legacy bag-of-words recall for a non-regex pattern — rows are ' +
              'NOT verified and warnings[] says so. Use query_case_knowledge for ' +
              'semantic search instead of this.',
          },
          linePermissive: {
            type: 'boolean',
            description:
              'Default true. A literal space in the pattern also matches across a ' +
              'printed transcript line number, so a quoted phrase that straddles a line ' +
              'break is still found. Set false to match your spacing exactly.',
          },
          fold: {
            type: 'boolean',
            description:
              'Default true. Compares with curly quotes, dash variants and diacritics ' +
              'folded to ASCII on both sides, so a quotation pasted from a brief finds ' +
              'the corpus spelling. Returned text is always raw. Set false to hunt an ' +
              'exact glyph.',
          },
          ocrTolerant: {
            type: 'boolean',
            description:
              'Default false. For a plain phrase that you did not find: also match when only the spacing ' +
              'differs, as OCR and transcripts make it. It allows a space beside punctuation, a speaker ' +
              'label after a line number, a word split at a line end, and hidden characters. Each row then ' +
              'has `matchKind`. "tolerant" does NOT prove the exact words. It always reads every chunk in ' +
              'scope. Not for a regex, and not with `mode: "keyword"` or `linePermissive: false`.',
          },
          fields: {
            type: 'array',
            items: { type: 'string', enum: ROW_FIELDS },
            minItems: 1,
            description:
              'Row fields to return, for example ["document","page","match","citationShort"]. Default: ' +
              'all. `matchIn` and `matchKind` always come too, and `warnings` and `nextCursor` are never cut. Leave ' +
              'out `text` to get many rows in one call; you then rely on `match` alone.',
          },
          snippetChars: {
            type: 'integer',
            description:
              `Cut \`text\` to about this many characters around the match (${MIN_SNIPPET} to ${MAX_SNIPPET}), taken from the ` +
              'page and not from the added line. A cut row has `textCut: true`. Default: the full text. ' +
              'A longer match stays whole. With `patterns`, it shows the first phrase of `matches` that is ' +
              'on the page.',
          },
        },
        // `pattern` or `patterns`: see validateParams.
        required: [],
      },
    };
  }

  protected rejectsUnknownParams(): boolean {
    return true;
  }

  validateParams(params: ScanForPatternParams): void {
    guardClauses(params.whereClauses);
    const { documentId, pages } = params;
    if (typeof documentId === 'string' && !documentId.trim()) {
      throw invalidParams('documentId must not be empty');
    }
    if (pages) {
      if (!documentId) throw invalidParams('pages needs a documentId: a page belongs to one document');
      if (pages.length === 0 || pages.length > MAX_PAGES ||
          pages.some((p) => !Number.isInteger(p) || p < 1)) {
        throw invalidParams(`pages must be 1 to ${MAX_PAGES} whole numbers, each 1 or more`);
      }
    }
    const { fields, snippetChars } = params;
    if (fields) {
      if (fields.length === 0) throw invalidParams('fields must name at least one row field');
      const unknown = fields.find((f) => !ROW_FIELDS.includes(f));
      if (unknown !== undefined) {
        throw invalidParams(`unknown row field "${unknown}" in fields. Known: ${ROW_FIELDS.join(', ')}`);
      }
    }
    if (snippetChars != null) {
      if (!Number.isInteger(snippetChars) || snippetChars < MIN_SNIPPET || snippetChars > MAX_SNIPPET) {
        throw invalidParams(`snippetChars must be a whole number from ${MIN_SNIPPET} to ${MAX_SNIPPET}`);
      }
      if (fields && !fields.includes('text')) {
        throw invalidParams('snippetChars cuts text, but fields leaves text out: add "text" to fields');
      }
    }
    if (params.ocrTolerant) {
      if (params.mode === 'keyword') throw invalidParams('ocrTolerant does not go with mode "keyword"');
      if (params.linePermissive === false) {
        throw invalidParams('ocrTolerant forgives spacing, so it does not go with linePermissive: false');
      }
      if (params.pattern && REGEX_META.test(params.pattern)) {
        throw invalidParams('ocrTolerant is for plain text, not regex: send the phrase in patterns');
      }
    }
    if (params.patterns) {
      this.validatePhrases(params);
      return;
    }
    if (params.perPatternLimit != null) throw invalidParams('perPatternLimit goes with patterns, not pattern');
    if (!params.pattern || typeof params.pattern !== 'string' || !params.pattern.trim()) {
      throw invalidParams('Missing or invalid pattern parameter: send pattern (one regex) or patterns (phrases)');
    }
    try {
      new RegExp(params.pattern);
    } catch (error) {
      const err: any = new Error(
        `Invalid regex pattern: ${error instanceof Error ? error.message : 'Unknown error'}`,
      );
      err.code = 'INVALID_REGEX';
      throw err;
    }
    // A pattern that compiles can still take exponential time on a long chunk.
    // Reject it here rather than hanging a scan over the whole corpus.
    const reason = catastrophicReason(params.pattern);
    if (reason) {
      const err: any = new Error(
        `Invalid regex pattern: ${reason} can backtrack catastrophically over document text`,
      );
      err.code = 'INVALID_REGEX';
      throw err;
    }
  }

  private validatePhrases(params: ScanForPatternParams): void {
    const patterns = params.patterns!;
    if (params.pattern) throw invalidParams('Send pattern or patterns, not both');
    if (patterns.length === 0 || patterns.length > MAX_PHRASES) {
      throw invalidParams(`patterns must hold 1 to ${MAX_PHRASES} phrases`);
    }
    const blank = patterns.findIndex((p) => !foldText(p).trim());
    if (blank >= 0) throw invalidParams(`patterns[${blank}] has no text to find`);
    if (params.limit != null) throw invalidParams('With patterns, use perPatternLimit instead of limit');
    if (params.cursor) throw invalidParams('cursor does not go with patterns: one call reads the whole scope');
    if (params.mode) throw invalidParams('mode does not go with patterns: each phrase is always verified');
    const per = params.perPatternLimit;
    if (per != null && (per < 1 || per > MAX_PER_PHRASE)) {
      throw invalidParams(`perPatternLimit must be 1 to ${MAX_PER_PHRASE}`);
    }
  }

  /**
   * Run the compiled regex over the raw chunk text, paging the table directly.
   *
   * `matches_` is the same predicate the FTS post-filter uses — one prepared
   * pattern and one folding decision for both paths, so the two can never
   * disagree about what matched (docs/tasks/17 item 3).
   *
   * Stops at `limit + 1` matches (the extra one only fixes the cursor), at the
   * end of the table, or at the time box — reporting `truncated` in the last
   * case so the caller can tell "no more" from "not finished".
   */
  private async runFullScan(
    store: VectorStore,
    matches_: (text: string) => boolean,
    filter: Record<string, any> | undefined,
    startOffset: number,
    limit: number,
  ): Promise<{
    matches: SearchResultRow[];
    scanned: number;
    truncated: boolean;
    nextOffset: number | null;
  }> {
    const matches: SearchResultRow[] = [];
    const need = limit + 1;
    const deadline = Date.now() + SCAN_TIME_BUDGET_MS;
    let rowOffset = startOffset;
    let scanned = 0;
    let truncated = false;
    let nextOffset: number | null = null;

    while (matches.length < need) {
      if (Date.now() > deadline || scanned >= SCAN_MAX_ROWS) {
        truncated = true;
        nextOffset = rowOffset;
        break;
      }

      const rows = await store.scanTextColumn({
        filter,
        limit: SCAN_BATCH,
        offset: rowOffset,
      });
      if (rows.length === 0) break;

      let stopped = false;
      for (let i = 0; i < rows.length; i++) {
        scanned++;
        if (!matches_(rows[i].text)) continue;
        if (matches.length === limit) {
          // One past the page: resume *at* this row so it is not skipped.
          nextOffset = rowOffset + i;
          stopped = true;
          break;
        }
        matches.push(rows[i]);
      }
      if (stopped) break;

      rowOffset += rows.length;
      if (rows.length < SCAN_BATCH) break; // end of table
    }

    return { matches, scanned, truncated, nextOffset };
  }

  /** The case ids to search. Checks them, and that `documentId` is in them. */
  private async resolveTargetScope(
    params: ScanForPatternParams,
    context: ToolExecutionContext,
  ): Promise<string[]> {
    // Mutual exclusion + existence in one place; a bad id fails here with
    // INVALID_PARAMS rather than returning an empty page (docs/tasks/12 §4).
    const scopeIds = caseScopeIds(await resolveCaseScope(params, context.database));
    const { documentId } = params;
    if (documentId) {
      const owner = await context.database.document.findUnique({
        where: { id: documentId }, select: { caseId: true },
      });
      if (!owner) throw invalidParams(`document not found: "${documentId}"`);
      if (scopeIds.length > 0 && !scopeIds.includes(owner.caseId)) {
        throw invalidParams(`document "${documentId}" is not in the case you asked for`);
      }
    }
    return scopeIds;
  }

  /**
   * What one call reads: one version of the table, the filter, and the words for
   * a zero. Both ways to call the tool use it, so they cannot disagree about
   * when an absence is proven.
   */
  private async openTarget(
    params: ScanForPatternParams,
    context: ToolExecutionContext,
    scopeIds: string[],
    firstPage: boolean,
  ) {
    const warnings: string[] = [];
    // One view of the newest table version for the whole call, so rows cannot
    // move under it. A test double may have neither method.
    const store = (await context.vectorStore?.snapshot?.()) ?? context.vectorStore;
    const table = (await store?.tableState?.()) ?? null;

    const documentId = params.documentId || undefined;
    const pages = params.pages?.length ? [...new Set(params.pages)].sort((a, b) => a - b) : undefined;
    const hasClauses = !!params.whereClauses?.length;
    const parts = {
      ...caseScopeFilter({ caseIds: scopeIds.length > 1 ? scopeIds : undefined, caseId: scopeIds[0] }),
      ...(hasClauses ? { _rawWhere: [...params.whereClauses!] } : {}),
      ...(documentId ? { documentId } : {}),
      ...(pages ? { pages } : {}),
    };
    const filter: Record<string, any> | undefined = Object.keys(parts).length > 0 ? parts : undefined;

    // ── What a filter covers (docs/tasks/89) ──────────────────────────────
    // The corpus denominator counts whole cases. With a filter, a zero speaks
    // for the chunks that the filter allows, and for no others.
    const filterName = [
      ...(documentId ? [pages ? `${pageList(pages)} of this document` : 'this document'] : []),
      ...(hasClauses ? ['`whereClauses`'] : []),
    ].join(' and ');
    const chunkPages = filterName && firstPage ? await store?.chunkPages?.(filter!) : undefined;
    /** Chunks the filter allows. `undefined`: no filter, or the count is not known. */
    const covered = chunkPages?.length;

    if (covered === 0) {
      const where = hasClauses
        ? `that ${filterName} allow${documentId ? '' : 's'}`
        : `for this document${pages ? ' and page' : ''}`;
      warnings.push(
        `No indexed text ${where}. Nothing was searched. This is not an absence: the page may ` +
        'have no OCR text, or the document may not be indexed.',
      );
    } else if (chunkPages && pages) {
      const empty = pages.filter((p) => !chunkPages.includes(p));
      const list = pageList(empty);
      if (empty.length > 0) {
        warnings.push(
          `${list[0].toUpperCase()}${list.slice(1)} ${empty.length === 1 ? 'has' : 'have'} no indexed ` +
          'text, so nothing was searched there. This answer does not speak for it.',
        );
      }
    }

    const filteredAbsence =
      `proven absent from those ${covered?.toLocaleString('en-US')} chunks only (${filterName}). ` +
      'The other chunks were not searched';

    /**
     * What a scan that read `scanned` chunks to the end of the table, and matched
     * nothing, has shown. Both numbers are quoted: a gap between the chunks read
     * and the store's count is itself a finding (docs/tasks/33 and 83).
     */
    const absence = async (scanned: number): Promise<{ proven: boolean; says: string }> => {
      const denominator = await getCorpusDenominator(context, scopeIds);
      const read = scanned.toLocaleString('en-US');
      const total = denominator?.indexedChunks ?? 0;
      const inScope = total.toLocaleString('en-US');
      if (covered !== undefined && scanned >= covered) {
        return {
          proven: true,
          says:
            `The scan read ${read}${total ? ` of the ${inScope}` : ''} chunks in scope, all that the ` +
            `filter allows, and matched nothing: ${filteredAbsence}.`,
        };
      }
      const missing = (covered ?? total) - scanned;
      if (missing > 0) {
        return {
          proven: false,
          says: filterName && covered === undefined
            ? `The scan read ${read} of the ${inScope} chunks in scope with a filter ` +
              `(${filterName}), and matched nothing. The other chunks were not searched.`
            : `The scan read ${read} chunks and matched nothing, but the index holds ` +
              `${(covered ?? total).toLocaleString('en-US')} in scope: ` +
              `${missing.toLocaleString('en-US')} chunks were not read. This is not ` +
              'proof of absence. Run the scan again.',
        };
      }
      if (scanned === 0) {
        return {
          proven: false,
          says:
            'No indexed text in this scope. Nothing was searched. This is not an absence: the ' +
            'documents may not be indexed.',
        };
      }
      return {
        proven: true,
        says:
          `The scan read all ${read} chunks in scope to the ` +
          `end of the table and matched nothing: ${provenAbsenceClause(denominator)}.`,
      };
    };

    return {
      store,
      table,
      scanSupported: typeof (store as any)?.scanTextColumn === 'function',
      filter,
      filterName,
      covered,
      filteredAbsence,
      absence,
      completeness: (facts: Parameters<typeof scanCompleteness>[2]) =>
        scanCompleteness(context, { caseIds: scopeIds, documentId, pages, hasClauses, filterName, covered }, facts),
      rowScope: { caseIds: scopeIds, documentId, pages },
      warnings,
    };
  }

  /**
   * One answer for each phrase (docs/tasks/92). Reads the whole scope once and
   * tests each phrase on its own: one joined regex would hide a short phrase
   * inside a longer one, and a common phrase would fill the page.
   */
  private async scanPhrases(
    params: ScanForPatternParams,
    patterns: string[],
    context: ToolExecutionContext,
  ): Promise<ScanForPatternResult> {
    const perPhrase = params.perPatternLimit ?? DEFAULT_PER_PHRASE;
    const fold = params.fold !== false;
    const scopeIds = await this.resolveTargetScope(params, context);
    const target = await this.openTarget(params, context, scopeIds, true);
    const warnings = target.warnings;

    const phrases = [...new Set(patterns)].map((phrase) => ({
      // A pasted quote can hold a line end or two spaces where the page has one.
      ...preparePattern(phrase.trim().replace(/\s+/g, ' '), {
        literal: true, linePermissive: params.linePermissive !== false, fold,
      }),
      tolerant: params.ocrTolerant ? tolerantPattern(phrase, fold) : null,
      phrase,
      count: 0,
      tolerantCount: 0,
      contextOnly: 0,
      chunkIds: [] as string[],
      tolerantIds: [] as string[],
    }));
    const rows = new Map<string, SearchResultRow>();
    let scanned = 0;
    let dropped = 0;
    let truncated = false;
    let complete = false;

    if (!target.scanSupported) {
      warnings.push('The vector store does not support a full text scan, so nothing was searched.');
    } else if (target.covered !== 0) {
      const deadline = Date.now() + SCAN_TIME_BUDGET_MS;
      while (!complete) {
        if (Date.now() > deadline || scanned >= SCAN_MAX_ROWS) {
          truncated = true;
          break;
        }
        const batch = await target.store.scanTextColumn({
          filter: target.filter, limit: SCAN_BATCH, offset: scanned,
        });
        scanned += batch.length;
        complete = batch.length < SCAN_BATCH;

        const kept = keepInScope(batch, target.rowScope);
        dropped += kept.dropped;
        for (const row of kept.rows) {
          const { page } = splitContextLine(row.text, row.metadata.annotations);
          const pageText = fold ? foldText(page) : page;
          const wholeText = page === row.text ? null : fold ? foldText(row.text) : row.text;
          for (const p of phrases) {
            const exact = p.regex!.test(pageText);
            if (exact || p.tolerant?.test(pageText)) {
              p.count++;
              if (!exact) p.tolerantCount++;
              const ids = exact ? p.chunkIds : p.tolerantIds;
              if (ids.length < perPhrase) {
                ids.push(row.chunkId);
                rows.set(row.chunkId, row);
              }
            } else if (wholeText !== null && (p.regex!.test(wholeText) || p.tolerant?.test(wholeText))) {
              p.contextOnly++;
            }
          }
        }
      }
    }
    // The exact rows come first, and rows that only the OCR rules found fill the rest.
    for (const p of phrases) p.chunkIds.push(...p.tolerantIds.slice(0, perPhrase - p.chunkIds.length));
    const listed = new Set(phrases.flatMap((p) => p.chunkIds));
    if (dropped > 0) warnings.push(outOfScopeWarning(dropped));
    if (truncated) {
      warnings.push(
        `Scan stopped after ${scanned} rows (time box). A count is a minimum, and a phrase with the ` +
        'status `not-reached` was not found so far: it is not absent. Search fewer cases, or one document.',
      );
    }

    const absence = complete ? await target.absence(scanned) : null;
    const proven = absence?.proven ?? false;
    if (absence && phrases.some((p) => p.count === 0)) {
      warnings.push(proven ? `Phrases with the status \`absent-over-index\`: ${absence.says}` : absence.says);
    }

    if (proven && phrases.some((p) => p.count === 0 && CAN_SPAN_WORDS.test(p.phrase))) warnings.push(BREAK_WARNING);
    if (params.ocrTolerant && scanned > 0 && phrases.some((p) => p.count === 0)) warnings.push(OCR_RULES);

    const crossed = new Set<string>();
    const results = await this.enrichRows([...rows.values()].filter((r) => listed.has(r.chunkId)), context, scopeIds, (row, isTranscript) => {
      const matches: PhraseMatch[] = [];
      let first: RowMatch = { match: '' };
      for (const p of phrases) {
        const located = locateMatch(row, [p.regex!], {
          fold, isTranscript, snippetChars: params.snippetChars, tolerant: p.tolerant,
        });
        const { text: _text, textCut: _textCut, matchIn, ...hit } = located;
        if (!matchIn) continue;
        if (matchIn === 'page' && !first.matchIn) first = located;
        matches.push({ phrase: p.phrase, ...hit, matchIn });
        if (hit.matchKind !== 'tolerant' && p.lineTolerant &&
            !p.strictRegex!.test(fold ? foldText(hit.match) : hit.match)) crossed.add(p.phrase);
      }
      return { ...first, matches };
    });
    if (crossed.size > 0) warnings.push(CROSSED_LINE_WARNING);
    const tolerantRows = results.filter((r) => r.matches.some((m) => m.matchKind === 'tolerant')).length;
    if (tolerantRows > 0) warnings.push(tolerantWarning(tolerantRows));
    if (phrases.some((p) => p.contextOnly > 0)) {
      warnings.push(
        '`contextOnly` counts chunks where a phrase is only in the line that the indexer adds (case, ' +
        'filing type, summary, a comment in the PDF). That line is not on the page, so these are not in `count`.',
      );
    }

    context.logger.info('Phrase scan completed', { phrases: phrases.length, scanned, truncated });

    return {
      results: projectRows(results, params.fields),
      phrases: phrases.map((p) => ({
        phrase: p.phrase,
        status: p.count > 0 ? 'found' : proven ? 'absent-over-index' : 'not-reached',
        count: p.count,
        ...(params.ocrTolerant ? { tolerantCount: p.tolerantCount } : {}),
        ...(truncated && p.count > 0 ? { countIsMinimum: true as const } : {}),
        ...(p.count > 0 && (truncated || p.count > p.chunkIds.length) ? { more: true as const } : {}),
        ...(p.contextOnly > 0 ? { contextOnly: p.contextOnly } : {}),
        chunkIds: p.chunkIds,
      })),
      strategy: 'full-scan',
      scanned,
      ...(truncated ? { truncated } : {}),
      completeness: await target.completeness({
        exhaustiveOverIndex: proven,
        provenAbsence: proven && phrases.every((p) => p.count === 0),
        method: 'full-scan', verified: true, truncated, poolCapped: false, scanned, laterPage: false,
      }),
      warnings,
    };
  }

  /** Add the document name, the match, the citation and the motion to each row. */
  private async enrichRows<TMatch extends RowMatch>(
    rows: SearchResultRow[],
    context: ToolExecutionContext,
    scopeIds: string[],
    locate: (row: SearchResultRow, isTranscript: boolean) => TMatch,
  ) {
    // Per-case citation context (formatter + volume counts + docket number)
    // for every case in scope. `caseIds` gets the same quality `caseId` does;
    // a multi-case page formats each row with its own case's context.
    const citationContexts = await buildCaseCitationContexts(scopeIds, context.database);
    const fallbackContext = defaultCitationContext();
    const contextFor = (rowCaseId?: string): CaseCitationContext =>
      (rowCaseId ? citationContexts.get(rowCaseId) : undefined) ?? fallbackContext;

    // documentId -> filingId for the returned hits, consumed by the single
    // batched motion lookup after enrichment.
    const docFilingIds = new Map<string, string>();

    // Enrich results with document names, matches, and citations
    const enrichedResults = await Promise.all(
      rows.map(async (result) => {
        const document = await context.database.document.findUnique({
          where: { id: result.metadata.documentId },
          select: { fileName: true, filing: true, case: true, documentType: true },
        });

        // The chunk row already carries case_id; fall back to the Document's
        // case relation for rows indexed before the column was stamped.
        const rowCaseId: string | undefined =
          result.metadata.caseId || (document as any)?.case?.id || (scopeIds.length === 1 ? scopeIds[0] : undefined);
        const caseCtx = contextFor(rowCaseId);
        const filingId: string | undefined = (document as any)?.filing?.id;
        if (filingId && result.metadata.documentId) {
          docFilingIds.set(result.metadata.documentId, filingId);
        }

        const citationInput = buildRecordCitationInput(result, document, caseCtx);
        const { filingType, volumeNumber, caseNumber } = citationInput;
        const located = locate(result, isReportersRecordType(filingType));
        const formatted = caseCtx.formatter.format(citationInput);

        return {
          text: result.text,
          // `get_chunk_context` takes a chunkId and its description names this
          // tool as a source for one. Without this field that entry path does
          // not exist — found by calling the two tools in sequence, which no
          // unit test does.
          chunkId: result.chunkId,
          document: document?.fileName || 'Unknown',
          page: result.metadata.pageNumber,
          ...located,
          citation: formatted.full,
          citationShort: formatted.short,
          filingType,
          volumeNumber,
          caseNumber,
          caseId: rowCaseId,
          // Filled by the batched motion lookup below — one query for the
          // whole result set, never one per item.
          motionId: undefined as string | undefined,
          filingSlug: (document as any)?.filing?.slug || undefined,
          // ChunkProvenance parity with query_case_knowledge (task #13
          // phase 3c) — optional until backfilled
          documentId: result.metadata.documentId || undefined,
          blockType: result.metadata.blockType || undefined,
          headingPath: result.metadata.headingPath || undefined,
          speakers: result.metadata.speakers || undefined,
          tableMarkdown: result.metadata.tableMarkdown || undefined,
        };
      }),
    );

    await attachMotionIds(context, enrichedResults, docFilingIds);
    return enrichedResults;
  }


  async executeImpl(
    params: ScanForPatternParams,
    context: ToolExecutionContext,
    _config: ToolConfigEntry,
  ): Promise<ScanForPatternResult> {
    if (params.patterns) return this.scanPhrases(params, params.patterns, context);

    const pattern = params.pattern!; // validateParams
    const { whereClauses, documentId, pages } = params;
    const limit = Math.max(1, Math.min(params.limit ?? 10, MAX_PAGE_LIMIT));
    const warnings: string[] = [];
    const mode: 'phrase' | 'keyword' = params.mode === 'keyword' ? 'keyword' : 'phrase';
    const linePermissive = params.linePermissive !== false;
    const foldEnabled = params.fold !== false;

    const scopeIds = await this.resolveTargetScope(params, context);

    context.logger.info('Handling scan_for_pattern', { pattern, caseCount: scopeIds.length, limit });

    // Resume a previous page. A cursor minted for a different query would
    // silently page through the wrong answer, so reject it outright.
    const queryKey = cursorKey({
      pattern,
      caseIds: scopeIds,
      documentId: documentId ?? null,
      pages: pages ?? [],
      whereClauses: whereClauses ?? [],
      mode,
      linePermissive,
      fold: foldEnabled,
      ...(params.ocrTolerant ? { ocrTolerant: true } : {}),
    });
    let cursor: ScanCursor | null = null;
    if (params.cursor) {
      cursor = decodeCursor(params.cursor);
      if (!cursor || cursor.p !== queryKey) {
        const err: any = new Error('Invalid or mismatched cursor for this pattern');
        err.code = 'INVALID_PARAMS';
        throw err;
      }
    }

    // Detect whether the input is an actual regex (has metacharacters) or a
    // plain natural-language phrase. When users / callers pass natural text
    // (e.g. "May 13 2026 hearing trust fund"), the strict regex post-filter
    // below would require that contiguous string to appear in a chunk —
    // which it never does (real text has commas, line breaks, different
    // word order). All FTS candidates would be filtered to 0.
    //
    // For natural-language input we trust the FTS recall (BM25 already
    // ranks by tokenized relevance). For real regex input we still apply
    // the post-filter so callers asking for `\bMay\s+\d+\b` etc. get
    // precise matches.
    //
    // Heuristic: the input is "regex-like" if it contains any unescaped
    // regex metacharacter that has no plain-text meaning. We strip word
    // chars / spaces / hyphens / commas / common punctuation first so a
    // phrase like "Cross-Examination" doesn't trip the hyphen check.
    const looksLikeRegex = REGEX_META.test(pattern);

    let regex: RegExp | null = null;
    try {
      regex = new RegExp(pattern, 'i');
    } catch {
      // Invalid regex — treat as natural-language input.
      regex = null;
    }

    // ── One pattern-preparation step (docs/tasks/17 + /18) ────────────────
    // `regex` above stays the *raw* compiled pattern: every strategy decision
    // below (`safeKeywords`, `hasUncoveredBranch`, branch coverage) reasons
    // about literals in the pattern the caller wrote, and must never see the
    // `\s+(?:\d{1,3}\s+)?` this step injects.
    //
    // A pattern with no metacharacters is compiled as an escaped literal so it
    // can be verified at all — that is task #16's whole point.
    const prepared = preparePattern(pattern, {
      literal: !looksLikeRegex,
      linePermissive,
      fold: foldEnabled,
    });
    const matchRegex = prepared.regex;
    const foldFor = (text: string): string => (foldEnabled ? foldText(text) : text);
    /** Plain text only, see `validateParams`. Keywords do not cover its matches. */
    const tolerant = params.ocrTolerant ? tolerantPattern(pattern, foldEnabled) : null;
    const matchesExactly = (text: string): boolean =>
      matchRegex !== null && matchRegex.test(foldFor(text));
    const matchesPattern = (text: string): boolean =>
      matchesExactly(text) || (tolerant !== null && tolerant.test(foldFor(text)));

    if (looksLikeRegex && readsAsPlainText(pattern)) {
      warnings.push(
        'This pattern reads like plain text, but `$ ( ) ? +` are regex here, so it may not match its ' +
        'own words. To find the text as written, send it in `patterns`.',
      );
    }

    if (prepared.degraded) {
      warnings.push(
        'Line-number tolerance and/or text folding could not be applied to this pattern ' +
        '(the rewritten form did not compile) — matched the pattern exactly as written.',
      );
    }

    /**
     * Whether the rows returned were checked against the pattern.
     *
     * `looksLikeRegex` keeps deciding STRATEGY — the dashboard path must not
     * start linear-scanning — but it no longer decides VERIFICATION. Those are
     * different questions, and collapsing them is what let a six-word phrase
     * return twenty citations to passages that did not contain it, under
     * `warnings: []` (docs/tasks/16).
     */
    const verify =
      matchRegex !== null && (mode === 'phrase' || (looksLikeRegex && !!regex));

    if (mode === 'keyword' && !verify) {
      warnings.push(
        'mode: "keyword" — these rows are keyword (BM25) matches and were NOT verified ' +
        'against the pattern. A row may not contain it. Use the default mode: "phrase" ' +
        'to have every row checked.',
      );
    }

    // Extract literal keywords from the pattern for FTS recall
    const keywords = extractKeywordsFromPattern(pattern);

    // Of those, the ones that are whole index tokens. A pattern whose literals
    // are only *fragments* of tokens (`[Uu]nbeknownst` → `nbeknownst`) can
    // never be reached by BM25 — that is the recall hole this tool used to
    // report as an empty result set.
    // Read the literals from the folded pattern: a diacritic would cut a name in
    // two, and the index stores the folded form.
    const literals = foldEnabled ? foldText(pattern) : pattern;
    const safe = regex ? safeKeywords(literals, prepared.strictRegex ?? regex) : keywords;
    // Fold the keywords too, so recall and verification agree on spelling: the
    // index folds at write time (`asciiFolding: true`), so an unfolded keyword
    // with a diacritic or a curly apostrophe asks for a token it never wrote.
    const ftsKeywords = (safe.length > 0 ? safe : keywords).map((k) =>
      foldEnabled ? foldText(k) : k,
    );

    // ── Full-scan trigger rule ────────────────────────────────────────────
    // (a) the pattern is regex-like and no literal survives as a whole token;
    // (b) FTS returned zero candidates for a single-expression pattern
    //     (no whitespace, no alternation) — a lone mid-word fragment;
    // (c) the caller is paging a full scan.
    // Multi-word / alternation input never full-scans on (b): those are the
    // natural-language and `\bfoo\b|\bbar\b` shapes the dashboard sends, and a
    // linear pass would neither find more nor finish quickly.
    // A branch that contributes no FTS-reachable keyword makes BM25 recall for
    // that branch silently zero. Measured: `(MR\.|MS\.|THE COURT)` kept only
    // `THE` (a stopword) and returned nothing for a phrase on nearly every
    // transcript page; `[Cc]ould not do` kept only `not` and did the same with
    // no `|` in sight. A pattern with no alternation is one branch, judged by
    // the same rule. Scan instead.
    //
    // The `looksLikeRegex` gate is load-bearing: natural-language input runs no
    // post-filter, so scanning it linearly for a contiguous string would return
    // a confident zero for a phrase whose words are all present.
    const uncoveredBranch = looksLikeRegex && !!regex && hasUncoveredBranch(literals);
    // `safe.length === 0` stays as a second disjunct: `stripGroupDelimiters`
    // can make a segment look whole when the full-pattern walk found nothing,
    // and over-escalating costs time while under-escalating costs evidence.
    const noWholeTokenKeyword =
      looksLikeRegex && !!regex && (safe.length === 0 || uncoveredBranch);
    /** Branches a keyword query may miss inside a longer token (task 86). */
    const unproven = verify ? unprovenBranches(literals, ftsKeywords) : [];
    /**
     * Every branch contributes a keyword the index can actually match, so an OR
     * keyword query is a genuine superset of this pattern's matches. When such
     * a pool is also uncapped, a zero is a *proven* absence, not an unreached
     * one — the distinction the warnings must carry.
     */
    const coveredKeywordSet =
      looksLikeRegex && !!regex && !uncoveredBranch && safe.length > 0 && unproven.length === 0;
    const zeroCandidateEligible = !!regex && !/\s/.test(pattern) && !pattern.includes('|');
    const target = await this.openTarget(params, context, scopeIds, !cursor);
    const { store, table, scanSupported, filter, filterName, covered } = target;
    warnings.push(...target.warnings);
    if (covered === 0) {
      const completeness = await target.completeness({
        exhaustiveOverIndex: false, provenAbsence: false, method: 'full-scan', verified: true,
        truncated: false, poolCapped: false, scanned: 0, laterPage: false,
      });
      return { results: [], strategy: 'full-scan', scanned: 0, completeness, warnings };
    }
    /** Chunks a keyword search may miss matches in (docs/tasks/84). */
    const unindexed = table?.unindexedRows ?? 0;
    /**
     * An MCP caller reads "no cursor" as "complete", so it gets a scan that is.
     * The dashboard sends no session id. It keeps its fast path and a warning.
     */
    const indexBehind = unindexed > 0 && !!context.sessionId && verify && scanSupported;

    let strategy: ScanStrategy = 'fts+regex';
    let matchedResults: SearchResultRow[] = [];
    let candidatePool: number | undefined;
    let scanned: number | undefined;
    let truncated = false;
    let nextCursor: string | undefined;
    // Set beside the sentence that says the same, so the two cannot disagree (docs/tasks/24).
    let poolCapped = false;
    let exhaustiveOverIndex = false;
    let provenAbsence = false;

    /**
     * State the absence that a full scan proved. `!cursor` is load-bearing: on a
     * later page, earlier pages may have returned matches, so a zero here is not
     * an absence for the query.
     */
    const noteFullScan = async (scan: {
      matches: unknown[];
      scanned: number;
      truncated: boolean;
      nextOffset: number | null;
    }): Promise<void> => {
      if (cursor) return; //             a page, not the whole answer
      if (scan.truncated) return; //     time box / SCAN_MAX_ROWS cut it short
      if (scan.nextOffset !== null) return; // rows remain unscanned
      const absence = await target.absence(scan.scanned);
      exhaustiveOverIndex = absence.proven;
      if (scan.matches.length !== 0) return; // not an absence
      provenAbsence = absence.proven;
      warnings.push(absence.says);
    };

    if (cursor?.v !== undefined && table && cursor.v !== table.version) {
      warnings.push(
        'The table changed since the page before this one, so rows may repeat or be missing ' +
        'across pages. Start again without `cursor` for an exact answer.',
      );
    }

    const wantFullScanUpFront = cursor?.s === 'full-scan' || noWholeTokenKeyword || indexBehind || tolerant !== null;

    if (wantFullScanUpFront && !scanSupported) {
      warnings.push(
        'This pattern needs a full text scan, but the vector store does not support one. ' +
        'Results may be incomplete.',
      );
    }

    if (wantFullScanUpFront && scanSupported && matchRegex) {
      if (uncoveredBranch && pattern.includes('|')) {
        warnings.push(
          'At least one alternation branch contributes no keyword the index can match ' +
          '(too short, a fragment, or a stopword), so keyword recall would miss that ' +
          'branch entirely — ran a full regex scan instead.',
        );
      } else if (uncoveredBranch) {
        warnings.push(
          'Every literal in this pattern is unreachable by the index (too short, a ' +
          'fragment, or a stopword the tokenizer removes), so keyword recall would ' +
          'miss its matches entirely — ran a full regex scan instead.',
        );
      } else if (noWholeTokenKeyword) {
        warnings.push(
          'No literal in this pattern is a whole index token, so keyword recall cannot ' +
          'reach its matches — ran a full regex scan instead.',
        );
      } else if (indexBehind) {
        warnings.push(
          `${unindexed.toLocaleString('en-US')} chunks are not in the keyword index yet, and ` +
          'keyword recall may miss matches in them — ran a full regex scan instead.',
        );
      }
      // A keyword cursor counts matches, not rows, so it cannot place this scan.
      if (cursor?.s === 'fts+regex') warnings.push(STRATEGY_CHANGED);
      const startRow = cursor?.s === 'full-scan' ? cursor.o : 0;
      strategy = 'full-scan';
      const scan = await this.runFullScan(store, matchesPattern, filter, startRow, limit);
      matchedResults = scan.matches;
      scanned = scan.scanned;
      truncated = scan.truncated;
      if (scan.nextOffset !== null) {
        nextCursor = encodeCursor({ s: 'full-scan', o: scan.nextOffset, p: queryKey, v: table?.version });
      }
      await noteFullScan(scan);
    } else {
      // ── FTS recall + regex post-filter (unchanged path) ─────────────────
      const pageOffset = cursor?.o ?? 0;

      // Fetch more candidates than needed so we can post-filter with regex.
      // For natural-language input we fetch exactly what the page needs since
      // there's no post-filter that would shrink the set.
      const wanted = pageOffset + limit;
      // One row past the page on the natural-language path so a next page is
      // detectable; ×5 on the regex path because the post-filter shrinks the set.
      const fetchLimit = verify ? wanted * 5 : wanted + 1;

      // Build search query — use FTS keywords for initial recall
      const searchQuery: SearchQuery = {
        limit: fetchLimit,
      };

      if (ftsKeywords.length > 0) {
        // Use FTS with extracted keywords (OR logic for broad recall)
        searchQuery.ftsQuery = new MatchQuery(ftsKeywords.join(' '), 'text', {
          operator: Operator.Or,
        });
      } else {
        // No useful keywords extracted — fall back to legacy LIKE with the raw pattern
        searchQuery.hybridQuery = pattern;
      }

      // Apply case filter and caller-supplied hard where-clauses (e.g.
      // deep-search's per-chip pattern dispatch shipping the chip's extracted
      // filters so the regex backstop stays inside the user's named scope).
      if (filter) searchQuery.filter = { ...filter };

      // Perform initial recall search
      const searchResults = await store.search(searchQuery);
      // LanceDB orders equal scores differently for another limit, and each page
      // asks for a larger one. Without a fixed order, pages repeat and skip rows.
      searchResults.sort((a, b) =>
        b.score - a.score || (a.chunkId < b.chunkId ? -1 : a.chunkId > b.chunkId ? 1 : 0));
      candidatePool = searchResults.length;

      // Post-filter: only apply the regex if the input is actually regex-like
      // AND the regex compiled. For natural-language queries, trust FTS recall.
      const allMatches = verify
        ? searchResults.filter((result) => matchesPattern(result.text))
        : searchResults;

      // Whether the pool was truncated decides which kind of zero this is, so
      // it has to be known before any warning is written.
      poolCapped = searchResults.length >= fetchLimit;

      if (searchResults.length === 0 && matchRegex && zeroCandidateEligible && scanSupported) {
        // The measured mid-word-fragment case: FTS has no token for it, so the
        // regex never ran. Scan instead of reporting an empty record.
        warnings.push(
          'Keyword recall returned no candidates — ran a full regex scan instead.',
        );
        strategy = 'full-scan';
        const scan = await this.runFullScan(store, matchesPattern, filter, 0, limit);
        matchedResults = scan.matches;
        scanned = scan.scanned;
        truncated = scan.truncated;
        candidatePool = 0;
        if (scan.nextOffset !== null) {
          nextCursor = encodeCursor({ s: 'full-scan', o: scan.nextOffset, p: queryKey, v: table?.version });
        }
        await noteFullScan(scan);
      } else {
        matchedResults = allMatches.slice(pageOffset);

        const pageFills = matchedResults.length > limit;
        // The pool looks complete, but the index can miss a word with an accent. Read
        // those rows before this page ends the answer.
        const pool = new Set(searchResults.map((r) => r.chunkId));
        const missedSpelling = coveredKeywordSet && verify && !poolCapped && !pageFills && scanSupported &&
          !!(await store.rowsWithOtherLetters?.(filter))?.some((r) => !pool.has(r.chunkId) && matchesPattern(r.text));
        // When the page escalates below, the pool's limits are moot — saying
        // anything about unreached matches there would contradict the scan.
        const willEscalate = (poolCapped && !pageFills && verify && scanSupported) || missedSpelling;
        // A superset pool that was never truncated: whatever the regex rejected,
        // nothing outside the pool could have satisfied it either.
        const exhaustivePool =
          coveredKeywordSet && !poolCapped && !willEscalate && unindexed === 0 &&
          (!filterName || covered !== undefined);
        provenAbsence = exhaustivePool && allMatches.length === 0;
        exhaustiveOverIndex = provenAbsence || (exhaustivePool && !pageFills && !cursor);
        const absenceClause = async () => (filterName
          ? target.filteredAbsence
          : provenAbsenceClause(await getCorpusDenominator(context, scopeIds)));

        if (searchResults.length === 0) {
          // The denominator is read only when a proven claim is about to be
          // made, and only then — it costs a grouped count plus one vector
          // count, cached for the paging window.
          const clause = provenAbsence ? await absenceClause() : '';
          warnings.push(
            provenAbsence
              ? `Keyword recall returned no candidates for [${ftsKeywords.join(', ')}]. ` +
                'Every branch of this pattern contributes a keyword the index can match and ' +
                'the candidate pool was not capped, so this answer is exhaustive over the ' +
                `${filterName ? 'chunks that the filter allows' : 'index'}: ${clause}.`
              : `Keyword recall returned no candidates for [${ftsKeywords.join(', ')}]. ` +
                'This is keyword recall, not an exhaustive scan — absence here is not proof of absence.',
          );
        } else if (verify && allMatches.length === 0 && !willEscalate) {
          // Useful diagnostic: regex post-filter dropped everything despite FTS
          // returning candidates. Without full branch coverage this almost
          // always means the caller passed a natural-language string with one
          // stray metacharacter and our heuristic mis-classified it.
          context.logger.warn?.('scan_for_pattern: regex post-filter dropped all FTS candidates', {
            pattern: pattern.slice(0, 120),
            ftsCandidates: searchResults.length,
          });
          const clause = provenAbsence ? await absenceClause() : '';
          warnings.push(
            provenAbsence
              ? `Keyword recall returned ${searchResults.length} candidates over a keyword set ` +
                'the index fully covers, and none matched the regex. The pool was not capped, ' +
                `so this answer is exhaustive over the ${filterName ? 'chunks that the filter allows' : 'index'}: ${clause}.`
              : `Keyword recall returned ${searchResults.length} candidates but none matched the ` +
                'regex. Matches elsewhere in the corpus would not be reached by this strategy.',
          );
        }

        if (willEscalate && matchRegex) {
          // The unsound terminal state: the candidate pool was truncated, yet
          // this page would end the answer with no cursor to follow. A caller
          // obeying the "page to exhaustion" contract would read that as
          // complete. Finish the job with a strategy that can actually finish.
          warnings.push(missedSpelling
            ? 'The keyword index does not find each accented spelling of these words — ran a full regex scan instead.'
            // States the ACTION, not the outcome. This warning is pushed before
            // `runFullScan` below, so it cannot know what the scan covered. It
            // previously read "so the result is exhaustive over the index" —
            // a completeness claim asserted before the fact, and reachably
            // false: a truncated escalation put that sentence in the same
            // `warnings[]` as "Results are partial — follow `nextCursor`".
            // What the scan actually proved is stated afterwards, by
            // `noteFullScan` or by the truncation/cap warnings.
            : `Keyword recall was capped at ${fetchLimit} candidates and this page would ` +
            'have ended the answer — escalating to a full regex scan, which is not ' +
            'bounded by that cap. What it covered is reported below.',
          );
          if (cursor) {
            warnings.push(STRATEGY_CHANGED);
          }
          strategy = 'full-scan';
          const scan = await this.runFullScan(store, matchesPattern, filter, 0, limit);
          matchedResults = scan.matches;
          scanned = scan.scanned;
          truncated = scan.truncated;
          candidatePool = searchResults.length;
          await noteFullScan(scan);
          if (scan.nextOffset !== null) {
            nextCursor = encodeCursor({ s: 'full-scan', o: scan.nextOffset, p: queryKey, v: table?.version });
          }
        } else {
          const gap = keywordIndexGap(table);
          if (gap) warnings.push(gap);
          if (unproven.length > 0) {
            const named = unproven.slice(0, 5).map((b) => `"${b}"`).join(', ');
            const more = unproven.length > 5 ? ` and ${unproven.length - 5} more` : '';
            warnings.push(
              `Keyword search finds whole words only, so it may miss ${named}${more} inside a ` +
              'longer or joined word. Put \\b on both sides if you want the whole word only. To ' +
              'search inside words, write one letter as a class, such as [l]antern: that reads ' +
              'every chunk.',
            );
          }
          if (poolCapped) {
            warnings.push(
              `Keyword recall was capped at ${fetchLimit} candidates; more matches likely exist ` +
              'beyond this page.',
            );
          }
          if (pageFills) {
            nextCursor = encodeCursor({
              s: 'fts+regex',
              o: pageOffset + limit,
              p: queryKey,
              v: table?.version,
            });
          }
        }
      }
    }

    if (truncated && scanned !== undefined) {
      warnings.push(
        `Scan stopped after ${scanned} rows (time box). Results are partial — follow ` +
        '`nextCursor` to continue.',
      );
    }

    if (provenAbsence && CAN_SPAN_WORDS.test(params.pattern ?? '')) warnings.push(BREAK_WARNING);

    // Take only the requested page
    const { rows: limitedResults, dropped } = keepInScope(
      matchedResults.slice(0, limit), target.rowScope,
    );
    if (dropped > 0) warnings.push(outOfScopeWarning(dropped));

    // An operator asserting a quotation should know the match crossed a printed
    // line number rather than appearing as contiguous text. Checked on the rows
    // actually returned — those are the only ones anyone will cite.
    if (prepared.lineTolerant && prepared.strictRegex && limitedResults.length > 0) {
      const strict = prepared.strictRegex;
      const crossed = limitedResults.some((r) => {
        // The page text is what a caller quotes, so check the break there when it matches.
        const { page } = splitContextLine(r.text, r.metadata.annotations);
        if (tolerant && !matchesExactly(r.text)) return false; // it has its own warning
        return !strict.test(foldFor(matchesExactly(page) ? page : r.text));
      });
      if (crossed) {
        warnings.push(CROSSED_LINE_WARNING);
      }
    }

    const enrichedResults = await this.enrichRows(limitedResults, context, scopeIds, (row, isTranscript) => {
      const options = { fold: foldEnabled, isTranscript, snippetChars: params.snippetChars };
      const hit = locateMatch(row, matchRegex ? [matchRegex] : [], { ...options, tolerant });
      if (hit.match || keywords.length === 0) return hit;
      // Snippet for a row the regex did not match (`mode: 'keyword'`): the first
      // keyword, in the same folded text, so it agrees with recall about spelling.
      const byKeyword = locateMatch(row, keywords.map((kw) => {
        const folded = foldEnabled ? foldText(kw) : kw;
        return new RegExp(`\\b${escapeLiteral(folded)}\\b`, 'i');
      }), options);
      return byKeyword.match ? byKeyword : hit;
    });

    const tolerantRows = enrichedResults.filter((r) => r.matchKind === 'tolerant').length;
    if (tolerantRows > 0) warnings.push(tolerantWarning(tolerantRows));
    if (tolerant && enrichedResults.length === 0 && !cursor) warnings.push(OCR_RULES);

    const contextOnly = enrichedResults.filter((r) => r.matchIn === 'context').length;
    if (contextOnly > 0) {
      warnings.push(
        `${contextOnly} of the ${enrichedResults.length} rows on this page match only in the context ` +
        'line that the indexer adds to a chunk (case, filing type, summary, a comment in the PDF) — `matchIn: "context"`. ' +
        'That line is not on the page. Do not quote these rows or count them as uses of the phrase.',
      );
    }

    context.logger.info('Pattern scan completed', {
      resultCount: enrichedResults.length,
      strategy,
      ftsKeywords,
      candidatePool,
      scanned,
      truncated,
      warnings: warnings.length,
    });

    const completeness = await target.completeness({
      exhaustiveOverIndex,
      provenAbsence,
      method: strategy,
      verified: verify || strategy === 'full-scan',
      truncated,
      // A full scan that took over read past the pool.
      poolCapped: poolCapped && strategy === 'fts+regex',
      ...(scanned !== undefined ? { scanned } : {}),
      ...(candidatePool !== undefined ? { candidatePool } : {}),
      ...(strategy === 'fts+regex' ? { coveredKeywordSet, chunksOutsideKeywordIndex: unindexed } : {}),
      laterPage: !!cursor,
    });

    return {
      results: projectRows(enrichedResults, params.fields),
      strategy,
      ...(candidatePool !== undefined ? { candidatePool } : {}),
      ...(scanned !== undefined ? { scanned } : {}),
      ...(truncated ? { truncated } : {}),
      ...(nextCursor ? { nextCursor } : {}),
      completeness,
      warnings,
    };
  }
}
