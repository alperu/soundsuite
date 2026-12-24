/**
 * Tag-fill extractor — Phase 2 implementation.
 *
 * Pulls indexed text chunks for a Filing's primary Document, asks the
 * configured AI model to extract structured haystack tag values, resolves
 * Person names to Person ids (upserting when no match is found), and
 * returns one suggestion per (filing, field) pair where the model's
 * proposal differs from the current value.
 *
 * Pure read on LanceDB; writes (commit + ActionLog) live in the route.
 */

import { prisma } from '@/lib/db/prisma';
import { VectorStore } from '@/lib/vector/vector-store';
import { completeAI, AIMessage } from '@/lib/ai/ai-provider';
import { AIProviderKey } from '@/lib/ai/models';
import { AppConfig } from '@/lib/db/config';
import { classifyFilingEntityKind } from '@/lib/filings/classify-entity-kind';
import { dayOf } from '@/lib/filings/day';
import { recoverTagObject } from '@/lib/haystack/refs';
import { fetchSignatureAndCaptionChunks } from '@/lib/personas/extract';
import { findDedupMatches } from '@/lib/personas/dedup';
import { normalizeName } from '@/lib/personas/regex-patterns';
import { edgePages, type PageText } from './filed-on';
import type { HaystackTagField } from './fields';

// ─── kind → Prisma model name ────────────────────────────────────────────────
//
// Mirrors KIND_MODEL_MAP from src/app/api/haystack/[op]/route.ts. We can't
// import that directly without dragging the whole opCommit graph into a
// utility module, so we inline the subset we need (the per-filing-type
// kinds all resolve to `motionAttachment`).
const KIND_MODEL_MAP: Record<string, string> = {
  motion: 'motion',
  motionAttachment: 'motionAttachment',
  clerksRecord: 'clerksRecord',
  reportersRecord: 'reportersRecord',
  // Every PER_FILING_TYPE_KINDS entry maps to motionAttachment for the row,
  // but the commit kind we pass to commitEntity stays the per-filing-type kind
  // so commitEntity routes attachmentKind correctly.
  notice: 'motionAttachment',
  letter: 'motionAttachment',
  order: 'motionAttachment',
  proposedOrder: 'motionAttachment',
  petition: 'motionAttachment',
  affidavit: 'motionAttachment',
  subpoena: 'motionAttachment',
  brief: 'motionAttachment',
  response: 'motionAttachment',
  reply: 'motionAttachment',
  judgment: 'motionAttachment',
  decree: 'motionAttachment',
  transcript: 'motionAttachment',
  settlement: 'motionAttachment',
  billOfReview: 'motionAttachment',
  returnOfService: 'motionAttachment',
  demandLetter: 'motionAttachment',
  objection: 'motionAttachment',
  request: 'motionAttachment',
  supplement: 'motionAttachment',
  designation: 'motionAttachment',
  other: 'motionAttachment',
};

export interface ResolvedFilingTarget {
  filingId: string;
  filingTitle: string;
  /** EntityKind used as commitEntity kind (e.g. 'motion', 'brief', 'reportersRecord') */
  kind: string;
  /** Prisma model name (e.g. 'motion', 'motionAttachment'). */
  model: string;
  /** Existing entity row, or null if one hasn't been materialised yet. */
  row: Record<string, unknown> | null;
  /** Primary Document id (largest text + filingId match), or null. */
  primaryDocumentId: string | null;
  /** Pages of that Document, null when not known. */
  pageCount: number | null;
  /** Filing.filingType — passed to the LLM prompt for context. */
  filingType: string;
}

export interface ExtractedFields {
  filedOn?: string | null;
  receivedOn?: string | null;
  author?: { name: string; barNumber?: string; email?: string; evidenceQuote?: string } | null;
  judge?: { name: string; confidence?: 'high' | 'medium' | 'low'; evidenceQuote?: string } | null;
  movant?: { name: string; evidenceQuote?: string } | null;
  respondent?: { name: string; evidenceQuote?: string } | null;
  reporter?: { name: string; csrNumber?: string; evidenceQuote?: string } | null;
  signedOn?: string | null;
  clerk?: { name: string; evidenceQuote?: string } | null;
}

export interface ChunkExcerpt {
  text: string;
  pageNumber: number;
  chunkIndex: number;
}

// ─── Public: load filing target rows ─────────────────────────────────────────

export function kindToModel(kind: string): string | null {
  return KIND_MODEL_MAP[kind] ?? null;
}

export async function loadFilingTargets(
  caseId: string,
  filingIds?: string[],
): Promise<ResolvedFilingTarget[]> {
  const where: { caseId: string; id?: { in: string[] } } = { caseId };
  if (filingIds && filingIds.length > 0) where.id = { in: filingIds };

  const filings = await (prisma as any).filing.findMany({
    where,
    select: { id: true, title: true, filingType: true },
  });

  const targets: ResolvedFilingTarget[] = [];
  for (const f of filings) {
    const cls = classifyFilingEntityKind(f.filingType);
    const kind = cls.entityKind;
    const model = KIND_MODEL_MAP[kind];
    if (!model) continue; // unsupported kind — skip silently

    // Entity rows mirror filing.id by convention (see ensureMotion*ForFiling).
    let row: Record<string, unknown> | null = null;
    try {
      row = await (prisma as any)[model].findUnique({ where: { id: f.id } });
    } catch {
      row = null;
    }

    // Primary Document = highest-pageCount Document on this Filing (rough
    // proxy for "main filing PDF" vs. small attachments). Tie-break by most
    // recently updated.
    let primaryDocumentId: string | null = null;
    let pageCount: number | null = null;
    try {
      const docs = await (prisma as any).document.findMany({
        where: { filingId: f.id },
        select: { id: true, pageCount: true, updatedAt: true, createdAt: true },
      });
      if (docs.length === 1) {
        primaryDocumentId = docs[0].id;
      } else if (docs.length > 1) {
        docs.sort((a: any, b: any) => {
          const pa = Number(a.pageCount ?? 0);
          const pb = Number(b.pageCount ?? 0);
          if (pb !== pa) return pb - pa;
          return new Date(b.updatedAt ?? 0).getTime() - new Date(a.updatedAt ?? 0).getTime();
        });
        primaryDocumentId = docs[0].id;
      }
      pageCount = docs[0]?.pageCount || null;
    } catch (err) {
      console.warn(`[tag-fill] loadFilingTargets: document.findMany failed for filing=${f.id}: ${err instanceof Error ? err.message : String(err)}`);
      primaryDocumentId = null;
    }

    targets.push({
      filingId: f.id,
      filingTitle: f.title,
      kind,
      model,
      row,
      primaryDocumentId,
      pageCount,
      filingType: f.filingType,
    });
  }

  return targets;
}

// ─── Public: read chunks for a document (cap at ~6000 chars / 12 chunks) ────
// Throws when the read fails, so a caller can tell that from "no text".

export async function loadChunks(
  vectorStore: VectorStore,
  documentId: string,
  maxChars = 6000,
  maxChunks = 12,
): Promise<ChunkExcerpt[]> {
  // Direct fetch by documentId — vectorStore.search({filter:{documentId}})
  // without a vector/text query returns [] (it requires a query to drive
  // ranking). findByDocument bypasses that and just filters the table.
  const results = await vectorStore.findByDocument(documentId, 60, { strict: true });

  // Prefer chunks containing the highest-signal patterns first; fall back
  // to natural page order. This keeps the prompt small but biased toward
  // the lines the audit (§2) flagged as load-bearing.
  const KEYWORDS = [
    /\bFILED\b/i,
    /\bSIGNED\b/i,
    /\bHonorable\b/i,
    /\bJudge\s+Presiding\b/i,
    /Movant'?s/i,
    /\/s\//,
    /\bCSR\b/i,
    /\bOn\s+the\s+\d+(?:st|nd|rd|th)?\s+day\s+of\b/i,
  ];
  const scored = results
    .map((r) => ({
      text: r.text || '',
      pageNumber: r.metadata.pageNumber ?? 0,
      chunkIndex: r.metadata.chunkIndex ?? 0,
      keywordHits: KEYWORDS.reduce((n, re) => n + (re.test(r.text || '') ? 1 : 0), 0),
      // The first two pages of a filing carry the caption + cover signature
      // (high-signal). Bias toward them.
      coverBias: (r.metadata.pageNumber ?? 99) <= 2 ? 1 : 0,
    }))
    .filter((r) => r.text.trim().length > 0);

  scored.sort((a, b) => {
    const sa = a.keywordHits + a.coverBias;
    const sb = b.keywordHits + b.coverBias;
    if (sb !== sa) return sb - sa;
    if (a.pageNumber !== b.pageNumber) return a.pageNumber - b.pageNumber;
    return a.chunkIndex - b.chunkIndex;
  });

  const picked: ChunkExcerpt[] = [];
  let total = 0;
  for (const r of scored) {
    if (picked.length >= maxChunks) break;
    if (total + r.text.length > maxChars && picked.length > 0) break;
    picked.push({ text: r.text, pageNumber: r.pageNumber, chunkIndex: r.chunkIndex });
    total += r.text.length;
  }
  // Re-sort the chosen ones by page order so the prompt reads naturally.
  picked.sort((a, b) => a.pageNumber - b.pageNumber || a.chunkIndex - b.chunkIndex);
  return picked;
}

/** Add the caption and the signature block, which the selection above can leave out. */
export async function withSignatureBlock(
  vectorStore: VectorStore,
  documentId: string,
  chunks: ChunkExcerpt[],
): Promise<ChunkExcerpt[]> {
  const key = (c: { pageNumber: number; chunkIndex: number }) => `${c.pageNumber}:${c.chunkIndex}`;
  const have = new Set(chunks.map(key));
  const extra = (await fetchSignatureAndCaptionChunks(documentId, vectorStore)).filter((c) => !have.has(key(c)));
  return [...chunks, ...extra].sort((a, b) => a.pageNumber - b.pageNumber || a.chunkIndex - b.chunkIndex);
}

// ─── Public: read the first and last pages of a document ────────────────────

/**
 * The text of the first and last pages, from the page store. Ingest keeps only
 * some pages there, so the indexed chunks fill in for a page with no text.
 */
export async function loadEdgePages(
  vectorStore: VectorStore | null,
  documentId: string,
  pageCount: number | null,
): Promise<PageText[]> {
  const wanted = edgePages(pageCount);
  const text = new Map<number, string>();
  try {
    const rows = await (prisma as any).pageCache.findMany({
      where: { documentId, pageNumber: { in: wanted } },
      select: { pageNumber: true, text: true },
    });
    for (const r of rows) if (r.text?.trim()) text.set(r.pageNumber, r.text);
  } catch (err) {
    console.warn(`[tag-fill] page text of document=${documentId} not read: ${err instanceof Error ? err.message : String(err)}`);
  }
  const missing = wanted.filter((n) => !text.has(n));
  if (missing.length > 0 && vectorStore) {
    // `loadChunks` reads the same table and reports a failure.
    const chunks = await vectorStore.findByDocument(documentId, 200, { pages: missing }).catch(() => []);
    chunks.sort((a, b) => (a.metadata.chunkIndex ?? 0) - (b.metadata.chunkIndex ?? 0));
    for (const c of chunks) {
      const n = c.metadata.pageNumber ?? 0;
      if (missing.includes(n)) text.set(n, [text.get(n), c.text].filter(Boolean).join('\n'));
    }
  }
  return [...text].map(([pageNumber, t]) => ({ pageNumber, text: t })).sort((a, b) => a.pageNumber - b.pageNumber);
}

// ─── Public: build the LLM prompt ────────────────────────────────────────────

/**
 * The actual prompt sent to the model. Returned as `{system, user}` so the
 * caller can plug it into completeAI without rebuilding the structure.
 */
export function buildPrompt(args: {
  filingTitle: string;
  filingType: string;
  chunks: ChunkExcerpt[];
}): { system: string; user: string } {
  const system =
    `You are extracting structured metadata from a single legal filing's ` +
    `indexed text excerpts. Output STRICT JSON only — no markdown, no prose. ` +
    `For each field, include a value ONLY if you can back it with a quote from ` +
    `the excerpts. When in doubt, return null. Names must be the full natural ` +
    `name as written ("JOHN Q. JURIST", "James A. Vaught"), never roles ` +
    `like "THE COURT" or "PRESIDING JUDGE".\n\n` +
    `JSON schema:\n` +
    `{\n` +
    `  "filedOn":   "YYYY-MM-DD" | null,    // clerk file-stamp date if visible\n` +
    `  "receivedOn":"YYYY-MM-DD" | null,    // separate "received" date if any\n` +
    `  "author":    { "name": "...", "barNumber": "...", "email": "...", "evidenceQuote": "..." } | null,  // the ONE person who signed or submitted this filing (signature block near the end: "/s/ ...", "Respectfully submitted", "Attorney for ..."). A person, never a side or a firm. If several signed, the first.\n` +
    `  "judge":     { "name": "...", "confidence": "high"|"medium"|"low", "evidenceQuote": "..." } | null,\n` +
    `  "movant":    { "name": "...", "evidenceQuote": "..." } | null,\n` +
    `  "respondent":{ "name": "...", "evidenceQuote": "..." } | null,\n` +
    `  "reporter":  { "name": "...", "csrNumber": "...", "evidenceQuote": "..." } | null,\n` +
    `  "signedOn":  "YYYY-MM-DD" | null,    // ISO date the judge signed this order/decree/judgment (look for "SIGNED this Nth day of …" or "/s/ Judge … SIGNED <date>"). Null if not an order/decree/judgment or no signature date present.\n` +
    `  "clerk":     { "name": "...", "evidenceQuote": "..." } | null   // name of the court clerk on the file-stamp (e.g. "Velva L. Price, District Clerk", "Anne Lorentzen", "/s/ Jane Doe, Deputy Clerk"). Null if no clerk signature/stamp.\n` +
    `}\n` +
    `\nRefuse to guess. If two pieces of evidence conflict, prefer the cover/caption.`;

  const numbered = args.chunks
    .map((c, i) => `[${i + 1}] (p.${c.pageNumber})\n${c.text}`)
    .join('\n\n---\n\n');

  const user =
    `Filing type: ${args.filingType}\n` +
    `Filing title: ${args.filingTitle}\n\n` +
    `Excerpts:\n${numbered || '(no excerpts available)'}\n\n` +
    `Return the JSON object now.`;

  return { system, user };
}

// ─── Public: model selection + invocation with optional fallback ─────────────

export interface ModelSelection {
  provider: AIProviderKey;
  model: string;
}

export function pickPrimary(config: AppConfig): ModelSelection | null {
  if (!config.aiPrimaryProvider || !config.aiPrimaryModel) return null;
  return {
    provider: config.aiPrimaryProvider as AIProviderKey,
    model: config.aiPrimaryModel,
  };
}

export function pickFallback(config: AppConfig): ModelSelection | null {
  if (!config.aiFallbackEnabled) return null;
  if (!config.aiFallbackProvider || !config.aiFallbackModel) return null;
  return {
    provider: config.aiFallbackProvider as AIProviderKey,
    model: config.aiFallbackModel,
  };
}

/**
 * Call the configured AI model for one filing, parse JSON, retry once with
 * the configured fallback if the primary is Ollama and fails. Returns
 * `null` on any failure (caller skips the filing).
 */
export async function extractFields(
  primary: ModelSelection,
  fallback: ModelSelection | null,
  prompt: { system: string; user: string },
): Promise<{ data: ExtractedFields; modelUsed: string } | null> {
  const attempts: ModelSelection[] = [primary];
  // Spec: "If primary is Ollama (local) and fails, fall back to cloud only
  // when fallbackEnabled is true." — single retry, only when primary is ollama.
  if (primary.provider === 'ollama' && fallback) attempts.push(fallback);

  let lastError: unknown = null;
  for (const sel of attempts) {
    try {
      const messages: AIMessage[] = [
        { role: 'system', content: prompt.system },
        { role: 'user', content: prompt.user },
      ];
      const response = await completeAI({
        provider: sel.provider,
        model: sel.model,
        messages,
        // The schema below has 9 top-level fields, each up to ~150 tokens of
        // payload (name + evidenceQuote). Qwen-class local models can emit
        // 800-1500 tokens of structured JSON. 1024 was clipping responses
        // mid-object → JSON parse failure → zero suggestions returned.
        maxTokens: 3072,
        temperature: 0.1,
        jsonMode: true,
        // Disable Qwen3's <think> mode — for structured extraction we want the
        // model to go straight to the JSON. With thinking enabled Qwen burns
        // the entire token budget inside <think>...</think>, then the strip
        // regex leaves us with an empty string (the closing tag never arrived).
        thinking: false,
        jsonSchema: {
          type: 'object',
          properties: {
            filedOn: { type: ['string', 'null'] },
            receivedOn: { type: ['string', 'null'] },
            author: {
              type: ['object', 'null'],
              properties: {
                name: { type: 'string' },
                barNumber: { type: 'string' },
                email: { type: 'string' },
                evidenceQuote: { type: 'string' },
              },
            },
            judge: {
              type: ['object', 'null'],
              properties: {
                name: { type: 'string' },
                confidence: { type: 'string' },
                evidenceQuote: { type: 'string' },
              },
            },
            movant: {
              type: ['object', 'null'],
              properties: { name: { type: 'string' }, evidenceQuote: { type: 'string' } },
            },
            respondent: {
              type: ['object', 'null'],
              properties: { name: { type: 'string' }, evidenceQuote: { type: 'string' } },
            },
            reporter: {
              type: ['object', 'null'],
              properties: {
                name: { type: 'string' },
                csrNumber: { type: 'string' },
                evidenceQuote: { type: 'string' },
              },
            },
            signedOn: { type: ['string', 'null'] },
            clerk: {
              type: ['object', 'null'],
              properties: {
                name: { type: 'string' },
                evidenceQuote: { type: 'string' },
              },
            },
          },
        },
      });
      const parsed = parseJsonLoose(response.content);
      if (parsed) {
        const present = Object.entries(parsed)
          .filter(([, v]) => v != null)
          .map(([k]) => k);
        console.log(`[tag-fill] extractFields ok — model=${sel.provider}:${sel.model} extracted=[${present.join(',')}]`);
        return { data: parsed, modelUsed: `${sel.provider}:${sel.model}` };
      }
      lastError = new Error('non-json response');
      console.warn(
        `[tag-fill] non-json response (provider=${sel.provider} model=${sel.model}) — first 240 chars: ${(response.content || '').slice(0, 240)}`,
      );
    } catch (err) {
      lastError = err;
      console.warn(
        `[tag-fill] extractFields throw (provider=${sel.provider} model=${sel.model}): ${err instanceof Error ? err.message : String(err)}`,
      );
      // continue to fallback if applicable
    }
  }
  console.warn(
    `[tag-fill] extractFields gave up — lastError=${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`,
  );
  return null;
}

function parseJsonLoose(raw: string): ExtractedFields | null {
  if (!raw) return null;
  let s = raw.trim();
  if (s.startsWith('```')) s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try {
    return JSON.parse(s);
  } catch { /* fall through */ }
  // Greedy brace match
  const start = s.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    if (s[i] === '{') depth++;
    else if (s[i] === '}') depth--;
    if (depth === 0) {
      try { return JSON.parse(s.slice(start, i + 1)); } catch { return null; }
    }
  }
  return null;
}

// ─── Public: Person lookup and creation ─────────────────────────

const NAME_BLACKLIST = new Set([
  'the court', 'presiding judge', 'judge presiding', 'judge', 'movant',
  'respondent', 'petitioner', 'plaintiff', 'defendant', 'court', 'clerk',
  'court reporter', 'pro se', 'the honorable',
]);

export function isLikelyValidName(raw: string | undefined | null): boolean {
  if (!raw || typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (trimmed.length < 3 || trimmed.length > 120) return false;
  const lower = trimmed.toLowerCase().replace(/[.,]/g, '').trim();
  if (NAME_BLACKLIST.has(lower)) return false;
  // Require at least two whitespace-separated tokens with letters.
  const tokens = trimmed.split(/\s+/).filter((t) => /[A-Za-z]/.test(t));
  if (tokens.length < 2) return false;
  // /s/ initials-only ("/s/ A.B.") get filtered out — token must include
  // at least two letters somewhere.
  const lettersTotal = trimmed.replace(/[^A-Za-z]/g, '').length;
  if (lettersTotal < 4) return false;
  return true;
}

export type PersonMarker = 'judge' | 'courtReporter' | 'courtClerk' | null;

export interface PersonMatch {
  id: string;
  displayName: string;
  score: number;
}

/** The name without case, dots or a judge's title. */
const bareName = (name: string) =>
  normalizeName(name.replace(/\b(?:the\s+)?hon(?:orable|\b\.?)/gi, ' ')).replace(/\./g, '').replace(/\s+/g, ' ').trim();

/**
 * The people a name can mean. `existingMatch` has the same name, so a save may
 * link it. `matches` holds up to 3 that are equal or alike, for the user to see.
 */
export async function matchPerson(
  name: string,
  marker: PersonMarker,
  more: { barNumber?: string; email?: string } = {},
): Promise<{ existingMatch: PersonMatch | null; matches: PersonMatch[] }> {
  const people: Array<{ id: string; displayName: string; email: string | null; barNumber: string | null; tags: unknown }> =
    await (prisma as any).person.findMany({
      select: { id: true, displayName: true, email: true, barNumber: true, tags: true },
    });
  const equal = people.filter((p) => bareName(p.displayName) === bareName(name));
  const marked = marker ? equal.filter((p) => recoverTagObject(p.tags)[marker] === true) : [];
  // Two people with one name: only the user can say which.
  const one = marked.length === 1 ? marked[0] : equal.length === 1 ? equal[0] : null;
  const alike = await findDedupMatches({ displayName: name, ...more }, people);
  return {
    existingMatch: one && { id: one.id, displayName: one.displayName, score: 1 },
    matches: alike.map((m) => ({ id: m.personId, displayName: m.displayName, score: m.score })),
  };
}

/** A name of a person, not of a side or a firm. */
export function isPersonName(raw: string | undefined | null): boolean {
  return isLikelyValidName(raw) &&
    !/\b(?:attorneys?|counsel|for|court|clerk|petitioners?|respondents?|movants?|plaintiffs?|defendants?|appell(?:ant|ee)s?|firm|llp|pllc)\b/i.test(raw!);
}

export async function createPerson(
  name: string,
  marker: PersonMarker,
): Promise<{ id: string; displayName: string } | null> {
  if (!isLikelyValidName(name)) return null;
  const cleanName = name.trim();

  // Markers per audit §2.7 / brief §3e:
  //   judge   → { person: true, judge: true }
  //   reporter→ { person: true, courtReporter: true }
  //   else    → { person: true }   (movant / respondent are contextual)
  const tags: Record<string, boolean> = { person: true };
  if (marker === 'judge') tags.judge = true;
  if (marker === 'courtReporter') tags.courtReporter = true;
  if (marker === 'courtClerk') tags.courtClerk = true;

  try {
    const created = await (prisma as any).person.create({
      data: { displayName: cleanName, tags },
    });
    return { id: created.id, displayName: created.displayName };
  } catch (err) {
    console.warn(
      `[tag-fill] Person create failed name=${JSON.stringify(cleanName)}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return null;
  }
}

// ─── Public: read current value for a target field (column + tags merge) ────

/**
 * Returns the row's effective value for `field`, checking both the tags JSON
 * (e.g. tags.judgeRef) and the explicit column (e.g. Motion.judgeId). Used
 * to suppress no-op suggestions per advisor guidance.
 */
export function readCurrentValue(
  row: Record<string, unknown> | null,
  field: HaystackTagField,
): unknown {
  if (!row) return null;
  // The tag first, then the column: the panel reads them in this order.
  const tagVal = recoverTagObject(row.tags)[field];
  if (tagVal != null && tagVal !== '') return tagVal;

  // Column-side aliases for the *Ref fields.
  const COLUMN_ALIASES: Partial<Record<HaystackTagField, string[]>> = {
    authoredBy: ['authoredById'],
    judgeRef: ['judgeId'],
    movantRef: ['movantId'],
    respondentRef: ['respondentId'],
    reporterRef: ['reporterId'],
    fileRef: ['documentId'],
    filedOn: ['filedOn'],
    receivedOn: [],
    signedOn: [],   // tags-only — MotionAttachment has no signedOn column
    clerkRef: [],   // tags-only — MotionAttachment has no clerkId column
  };

  const aliases = COLUMN_ALIASES[field] ?? [];
  for (const col of aliases) {
    const v = row[col];
    if (v != null && v !== '') return v;
  }
  return null;
}

/** The bare id in a ref of any shape: `'@x'`, `'x'`, `{val}`, `{id}`. */
function refId(v: unknown): string | null {
  const raw = v && typeof v === 'object' ? ((v as any).val ?? (v as any).id) : v;
  return typeof raw === 'string' && raw ? raw.replace(/^@/, '') : null;
}

/** Do two values name the same day, or the same record? Any stored shape. */
export function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a == null || b == null) return false;
  const dayA = dayOf(a);
  const dayB = dayOf(b);
  if (dayA && dayB) return dayA === dayB;
  const idA = refId(a);
  return idA !== null && idA === refId(b);
}

/**
 * Is the stored value still the one that was seen before? Two empty values are
 * the same. Use it before a write, so a later edit by hand is never replaced.
 */
export function unchangedSince(stored: unknown, seen: unknown): boolean {
  const empty = (v: unknown) => v == null || v === '';
  return empty(stored) || empty(seen) ? empty(stored) && empty(seen) : valuesEqual(stored, seen);
}

// ─── Public: pick the best supporting excerpt for a value ────────────────────

export function pickExcerpt(
  chunks: ChunkExcerpt[],
  needle: string | null | undefined,
): string | undefined {
  if (!needle || chunks.length === 0) return chunks[0]?.text.slice(0, 280);
  const n = needle.trim().toLowerCase();
  for (const c of chunks) {
    if ((c.text ?? '').toLowerCase().includes(n)) {
      return c.text.slice(0, 280);
    }
  }
  return chunks[0]?.text.slice(0, 280);
}

// ─── Public: date string sanity ──────────────────────────────────────────────

export function normalizeIsoDate(raw: unknown): string | null {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  // Already ISO YYYY-MM-DD
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (iso) {
    const [, y, m, d] = iso;
    const dt = new Date(`${y}-${m}-${d}T00:00:00Z`);
    if (!isNaN(dt.getTime())) return `${y}-${m}-${d}`;
  }
  // M/D/YYYY tolerance
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (us) {
    const m = us[1].padStart(2, '0');
    const d = us[2].padStart(2, '0');
    return `${us[3]}-${m}-${d}`;
  }
  return null;
}

// ─── Month-name lookup for "Nth day of Month YYYY" pattern ───────────────────

const MONTH_NAMES: Record<string, string> = {
  january: '01', february: '02', march: '03', april: '04',
  may: '05', june: '06', july: '07', august: '08',
  september: '09', october: '10', november: '11', december: '12',
  jan: '01', feb: '02', mar: '03', apr: '04',
  jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12',
};

function monthNameToNumber(name: string): string | null {
  return MONTH_NAMES[name.toLowerCase()] ?? null;
}

// ─── Public: deterministic signedOn detector ─────────────────────────────────

/**
 * Scan up to the first 4 chunks, then each of the last pages, for
 * signature-date patterns common in Texas state-court orders, decrees, and
 * judgments.
 *
 * Patterns matched (in priority order):
 *   "SIGNED this 12th day of March, 2026"
 *   "SIGNED: 3/12/2026"
 *   "SIGNED 2026-03-12"
 *   "IT IS SO ORDERED … SIGNED … 3/12/2026"
 *   "/s/ Judge Name … 3/12/2026"
 *
 * Returns { iso, source, confidence } on success, null if no match.
 */
export function detectSignedOnDeterministic(
  chunks: ChunkExcerpt[],
  lastPages: PageText[] = [],
): { iso: string; source: string; confidence: 'high' | 'medium' } | null {
  // One page at a time, or an open signature line takes the date of the receipt after it.
  for (const text of [chunks.slice(0, 4).map((c) => c.text).join('\n'), ...lastPages.map((p) => p.text)]) {
    const found = findSignedOn(text);
    if (found) return found;
  }
  return null;
}

function findSignedOn(scanText: string): { iso: string; source: string; confidence: 'high' | 'medium' } | null {
  if (!scanText.trim()) return null;

  // Pattern 1: "SIGNED this Nth day of Month, YYYY"
  const nthDay = /SIGNED\s+this\s+(\d{1,2})(?:st|nd|rd|th)?\s+day\s+of\s+(\w+)[,]?\s+(\d{4})/i.exec(scanText);
  if (nthDay) {
    const day = nthDay[1].padStart(2, '0');
    const monthNum = monthNameToNumber(nthDay[2]);
    const year = nthDay[3];
    if (monthNum) {
      const iso = `${year}-${monthNum}-${day}`;
      const start = Math.max(0, (nthDay.index ?? 0) - 40);
      const end = Math.min(scanText.length, (nthDay.index ?? 0) + nthDay[0].length + 40);
      return {
        iso,
        source: `SIGNED day-of-month: …${scanText.slice(start, end).trim().replace(/\s+/g, ' ')}…`,
        confidence: 'medium',
      };
    }
  }

  // Pattern 2: "SIGNED: M/D/YYYY" or "SIGNED M/D/YYYY"
  const signedSlash = /SIGNED:?\s+(\d{1,2}\/\d{1,2}\/\d{4})/i.exec(scanText);
  if (signedSlash) {
    const iso = normalizeIsoDate(signedSlash[1]);
    if (iso) {
      const start = Math.max(0, (signedSlash.index ?? 0) - 40);
      const end = Math.min(scanText.length, (signedSlash.index ?? 0) + signedSlash[0].length + 40);
      return {
        iso,
        source: `SIGNED date: …${scanText.slice(start, end).trim().replace(/\s+/g, ' ')}…`,
        confidence: 'medium',
      };
    }
  }

  // Pattern 3: "SIGNED YYYY-MM-DD"
  const signedIso = /SIGNED\s+(\d{4}-\d{2}-\d{2})/i.exec(scanText);
  if (signedIso) {
    const iso = normalizeIsoDate(signedIso[1]);
    if (iso) {
      const start = Math.max(0, (signedIso.index ?? 0) - 40);
      const end = Math.min(scanText.length, (signedIso.index ?? 0) + signedIso[0].length + 40);
      return {
        iso,
        source: `SIGNED ISO: …${scanText.slice(start, end).trim().replace(/\s+/g, ' ')}…`,
        confidence: 'medium',
      };
    }
  }

  // Pattern 4: "IT IS SO ORDERED … SIGNED … M/D/YYYY" (multiline)
  const soOrdered = /IT\s+IS\s+SO\s+ORDERED[\s\S]*?SIGNED[\s\S]*?(\d{1,2}\/\d{1,2}\/\d{4})/i.exec(scanText);
  if (soOrdered) {
    const iso = normalizeIsoDate(soOrdered[1]);
    if (iso) {
      const start = Math.max(0, (soOrdered.index ?? 0) - 20);
      const end = Math.min(scanText.length, (soOrdered.index ?? 0) + soOrdered[0].length + 20);
      return {
        iso,
        source: `SO ORDERED: …${scanText.slice(start, end).trim().replace(/\s+/g, ' ')}…`,
        confidence: 'medium',
      };
    }
  }

  // Pattern 5: "/s/ Judge Name … M/D/YYYY"
  const slashSJudge = /\/s\/\s+\w[\w\s.]+,?\s+(?:JUDGE|PRESIDING JUDGE)[\s\S]*?(\d{1,2}\/\d{1,2}\/\d{4})/i.exec(scanText);
  if (slashSJudge) {
    const iso = normalizeIsoDate(slashSJudge[1]);
    if (iso) {
      const start = Math.max(0, (slashSJudge.index ?? 0) - 20);
      const end = Math.min(scanText.length, (slashSJudge.index ?? 0) + slashSJudge[0].length + 20);
      return {
        iso,
        source: `Judge signature: …${scanText.slice(start, end).trim().replace(/\s+/g, ' ')}…`,
        confidence: 'medium',
      };
    }
  }

  return null;
}

// ─── Public: deterministic clerkRef detector ─────────────────────────────────

/**
 * Scan up to the first 4 chunks for court-clerk stamp patterns. Detects:
 *   - Known TX district clerks by name (Velva L. Price, Anne Lorentzen, etc.)
 *   - "Firstname Lastname, District Clerk / County Clerk / Deputy Clerk"
 *   - "/s/ Firstname Lastname, Deputy/District/County Clerk"
 *
 * Returns { name, source, confidence } on success, null if no match.
 * Caller should still call matchPerson for the preview.
 */
export function detectClerkRefDeterministic(
  chunks: ChunkExcerpt[],
): { name: string; source: string; confidence: 'high' | 'medium' } | null {
  // Scan all chunks — clerk file-stamps and eService certificates often live
  // on the last page, not the first.
  const scanText = chunks.map((c) => c.text).join('\n');
  if (!scanText.trim()) return null;

  // Priority order (highest first):
  //   1. /s/ <Name>, Deputy Clerk — explicit signature line (high)
  //   2. <Name>, Deputy Clerk — same without /s/ (high)
  //   3. Known named TX district clerks (Velva, Anne, Stephanie) — medium,
  //      placed BEFORE the generic titled pattern so they win when both
  //      appear (the named clerk is the office head; generic titled regex
  //      can grab nearby capitalized fragments).
  //   4. Generic "Firstname Lastname, District/County Clerk" — medium
  //   5. /s/ <Name>, District/County Clerk — medium
  //
  // User feedback: the deputy clerk (actual file-stamper) wins over the
  // named District Clerk (office head). Example stamp:
  //   "Velva L. Price, District Clerk
  //    Cassandra Mendieta, Deputy Clerk"
  // → returns Cassandra, not Velva.
  //
  // Name-capture regex uses a negative lookahead to refuse role-noun first
  // tokens (Clerk, District, County, Deputy, Travis, etc.) so e.g.
  // "Travis County District Clerk" doesn't capture "Travis County" as a
  // person name.

  // Reject any first-token that's a role/place noun (these often precede
  // the actual person name in court stamps).
  const FIRST_TOKEN_REJECT =
    /^(?:Clerk|District|County|Deputy|The|Hon|Honorable|Court|Texas|Travis|Harris|Dallas|Filed|Order|By|Judge|Chief)$/;

  // Helper: validate that the captured name isn't a swept-up role/place phrase.
  const nameLooksReal = (name: string): boolean => {
    if (!isLikelyValidName(name)) return false;
    const first = name.split(/\s+/)[0];
    if (FIRST_TOKEN_REJECT.test(first)) return false;
    return true;
  };

  // Pattern 1: "/s/ Firstname Lastname, Deputy Clerk" — actual signer
  const deputySigned = /\/s\/\s+([A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){1,3}),?\s+Deputy\s+Clerk/
    .exec(scanText);
  if (deputySigned) {
    const name = deputySigned[1].replace(/\s+/g, ' ').trim();
    if (nameLooksReal(name)) {
      const start = Math.max(0, (deputySigned.index ?? 0) - 40);
      const end = Math.min(scanText.length, (deputySigned.index ?? 0) + deputySigned[0].length + 40);
      return {
        name,
        source: `Deputy clerk signature: …${scanText.slice(start, end).trim().replace(/\s+/g, ' ')}…`,
        confidence: 'high',
      };
    }
  }

  // Pattern 2: "Firstname Lastname, Deputy Clerk" — scan all occurrences and
  // keep the FIRST one whose name isn't a role/place phrase.
  const deputyAllRe = /([A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){0,3}),?\s+Deputy\s+Clerk/g;
  let dm: RegExpExecArray | null;
  while ((dm = deputyAllRe.exec(scanText)) !== null) {
    const rawName = dm[1].replace(/\s+/g, ' ').trim();
    // Strip any leading role-noun tokens that the regex may have included
    // because they sit immediately before the real name.
    const tokens = rawName.split(/\s+/);
    while (tokens.length > 1 && FIRST_TOKEN_REJECT.test(tokens[0])) tokens.shift();
    const name = tokens.join(' ');
    if (nameLooksReal(name)) {
      const start = Math.max(0, (dm.index ?? 0) - 40);
      const end = Math.min(scanText.length, (dm.index ?? 0) + dm[0].length + 40);
      return {
        name,
        source: `Deputy clerk: …${scanText.slice(start, end).trim().replace(/\s+/g, ' ')}…`,
        confidence: 'high',
      };
    }
  }

  // Pattern 3: known named TX district clerks (office heads).
  const knownClerks = /\b(Velva\s+L\.?\s+Price|Anne\s+Lorentzen|Stephanie\s+Vetter)\b/i.exec(scanText);
  if (knownClerks) {
    const name = knownClerks[1].replace(/\s+/g, ' ').trim();
    const start = Math.max(0, (knownClerks.index ?? 0) - 40);
    const end = Math.min(scanText.length, (knownClerks.index ?? 0) + knownClerks[0].length + 60);
    return {
      name,
      source: `Named office-head clerk: …${scanText.slice(start, end).trim().replace(/\s+/g, ' ')}…`,
      confidence: 'high',
    };
  }

  // Pattern 4: generic "Firstname Lastname, District/County Clerk"
  const titledAllRe = /([A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){0,3}),?\s+(?:District\s+Clerk|County\s+Clerk)/g;
  let tm: RegExpExecArray | null;
  while ((tm = titledAllRe.exec(scanText)) !== null) {
    const rawName = tm[1].replace(/\s+/g, ' ').trim();
    const tokens = rawName.split(/\s+/);
    while (tokens.length > 1 && FIRST_TOKEN_REJECT.test(tokens[0])) tokens.shift();
    const name = tokens.join(' ');
    if (nameLooksReal(name)) {
      const start = Math.max(0, (tm.index ?? 0) - 40);
      const end = Math.min(scanText.length, (tm.index ?? 0) + tm[0].length + 40);
      return {
        name,
        source: `District/County clerk: …${scanText.slice(start, end).trim().replace(/\s+/g, ' ')}…`,
        confidence: 'medium',
      };
    }
  }

  // Pattern 5: "/s/ <Name>, District/County Clerk"
  const slashSClerk = /\/s\/\s+([A-Z][A-Za-z.'-]+(?:\s+[A-Z][A-Za-z.'-]+){1,3}),?\s+(?:District\s+Clerk|County\s+Clerk)/
    .exec(scanText);
  if (slashSClerk) {
    const name = slashSClerk[1].replace(/\s+/g, ' ').trim();
    if (nameLooksReal(name)) {
      const start = Math.max(0, (slashSClerk.index ?? 0) - 40);
      const end = Math.min(scanText.length, (slashSClerk.index ?? 0) + slashSClerk[0].length + 40);
      return {
        name,
        source: `Clerk /s/: …${scanText.slice(start, end).trim().replace(/\s+/g, ' ')}…`,
        confidence: 'medium',
      };
    }
  }

  return null;
}
