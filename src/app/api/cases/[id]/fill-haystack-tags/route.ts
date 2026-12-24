import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db/prisma';
import { getConfig } from '@/lib/db/config';
import { VectorStore } from '@/lib/vector/vector-store';
import { commitEntity } from '@/app/api/haystack/[op]/route';
import { lancedbPath } from '@/lib/profiles';
import { dayOf } from '@/lib/filings/day';
import {
  loadFilingTargets,
  loadChunks,
  loadEdgePages,
  buildPrompt,
  extractFields,
  pickPrimary,
  pickFallback,
  matchPerson,
  createPerson,
  isPersonName,
  withSignatureBlock,
  readCurrentValue,
  valuesEqual,
  unchangedSince,
  pickExcerpt,
  normalizeIsoDate,
  isLikelyValidName,
  detectSignedOnDeterministic,
  detectClerkRefDeterministic,
  type ChunkExcerpt,
  type ExtractedFields,
  type PersonMarker,
  type PersonMatch,
  type ResolvedFilingTarget,
} from '@/lib/tag-fill/extractor';
import { HAYSTACK_TAG_FIELDS, type HaystackTagField } from '@/lib/tag-fill/fields';
import { REF_TARGET_TABLE } from '@/lib/haystack/ref-keys';
import { recoverTagObject, refValueToId } from '@/lib/haystack/refs';
import { findFiledDates, lastPages, type FiledDate, type PageText } from '@/lib/tag-fill/filed-on';
import {
  checkCaseTags,
  checkTags,
  listedTags,
  type TagCheck,
  type TagOutcome,
  type TagReason,
} from '@/lib/tag-fill/tag-checks';

export type { HaystackTagField };

/**
 * Request body for POST /api/cases/[id]/fill-haystack-tags.
 *
 * All fields are optional. By default the route scans every filing in the
 * case and proposes values for every supported field, without writing.
 */
export interface FillTagsRequest {
  /** Optional: limit to specific filing IDs. Default = all filings in case. */
  filingIds?: string[];
  /** Optional: limit to specific fields. Default = HAYSTACK_TAG_FIELDS. */
  fields?: HaystackTagField[];
  /** Default true — return suggestions without writing them. */
  dryRun?: boolean;
  /**
   * Required when `dryRun=false`. Each entry carries everything the server
   * needs to commit a single (filing, field) — the apply path does NOT re-run
   * the LLM extractor. The client passes back the exact `proposedValue` /
   * `personSeed` from the dryRun response, so the commit is deterministic and
   * cheap (no embedding, no extraction).
   *
   * For person-ref fields the client sends the ref of the person the user chose,
   * or `proposedValue: null` + a `personSeed { name, marker }`. With `create`
   * the server makes a new Person. Without it, the server links the one person
   * with that name, or makes one when nobody is alike. `authoredBy` always
   * needs a ref or `create`.
   */
  accept?: Array<{
    filingId: string;
    field: HaystackTagField;
    proposedValue?: unknown;
    personSeed?: { name: string; marker: PersonMarker; create?: boolean };
    /** The stored value the user saw, null when empty. The server writes only
     * when it is still the stored value. Required when a value is stored. */
    currentValue?: unknown;
  }>;
  /**
   * Read the stored rows and run the rules only. Calls no model and writes
   * nothing, not even a log row. Wins over `dryRun: false`.
   */
  rulesOnly?: boolean;
  /** When true, response includes per-filing diagnostics (durationMs, primaryDocumentId, error). */
  debug?: boolean;
}

/**
 * One proposed change for a single (filing, field) pair.
 *
 * `proposedValue` is what the extractor wants to assign. For dates this is an
 * ISO-8601 string; for *Ref fields this is a Hayson `@ref` payload (whatever
 * the Phase-2 extractor decides) — kept as `unknown` here so consumers must
 * narrow before use.
 */
export interface FillTagSuggestion {
  filingId: string;
  filingTitle: string;
  /** Field name on the Filing row. See `HaystackTagField`. */
  field: HaystackTagField | string;
  /** Present value on the row (likely null/undefined for un-tagged filings). */
  currentValue: unknown;
  /** Value the extractor wants to write (ref payload or ISO date string). When
   * a person ref is proposed but the underlying Person doesn't exist yet, this
   * stays null and `personSeed` carries the name to upsert at apply time. */
  proposedValue: unknown;
  /** Optional human-readable form (e.g. "Hon. Roberts" for a judge ref). */
  proposedDisplay?: string;
  /** Optional excerpt from the indexed text that supports the proposal. */
  sourceExcerpt?: string;
  confidence: 'high' | 'medium' | 'low';
  /** The name that was found. The dry run makes no Person.
   *
   * `existingMatch` is the one person with the same name. An accept links it.
   * `matches` holds up to 3 people with an equal or like name, best first. */
  personSeed?: {
    name: string;
    marker: PersonMarker;
    existingMatch?: PersonMatch | null;
    matches?: PersonMatch[];
    /** The user asked for a new person. */
    create?: boolean;
  };
  /** The user must choose the person first. The server refuses it otherwise. */
  needsChoice?: boolean;
}

export interface ScannedFiling {
  filingId: string;
  filingTitle: string;
  kind: string;
  text: 'read' | 'no-text' | 'error';
}

/** Why an accepted entry was not saved. */
export type ApplyReason =
  | 'changed-since-scan'
  | 'no-current-value'
  | 'no-value'
  | 'unknown-field'
  | 'filing-not-found'
  | 'needs-choice'
  | 'person-not-found'
  | 'person-not-saved'
  | 'save-failed';

export interface ApplyResult {
  filingId: string;
  field: string;
  /** `skipped`: the stored value is not the one the user saw. */
  status: 'applied' | 'skipped' | 'failed';
  reason?: ApplyReason;
}

/**
 * Response shape for POST /api/cases/[id]/fill-haystack-tags.
 */
export interface FillTagsResponse {
  ok: true;
  /** Number of filings inspected. */
  scanned: number;
  suggestions: FillTagSuggestion[];
  /** Dry run: one status for each listed tag of each filing. Without
   * `filingIds`, also the tags of the case record, under the case id. */
  checks?: TagCheck[];
  /** Dry run: the filings behind `checks`, and whether their text was read. */
  filings?: ScannedFiling[];
  /** When dryRun=false, the (filingId, field) pairs that were persisted. */
  applied?: Array<{ filingId: string; field: HaystackTagField; actionLogId: string }>;
  /** When dryRun=false, one result for each accept[] entry, in order. */
  results?: ApplyResult[];
  /** Optional info / error message. */
  note?: string;
}

export interface FillTagsErrorResponse {
  ok: false;
  error: string;
}

/**
 * POST /api/cases/[id]/fill-haystack-tags
 *
 * Phase 2: pull indexed text per filing, call the configured AI model for
 * structured extraction (date / judge / parties / reporter), resolve names
 * to Person rows (upserting when missing), and return suggestions. When
 * dryRun=false, the `accept` list selects which (filing, field) tuples to
 * persist via commitEntity. Each commit is recorded as an ActionLog row
 * with logType='tag-fill' so /revert can roll it back.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse<FillTagsResponse | FillTagsErrorResponse>> {
  try {
    const { id } = await params;

    const caseRow = await (prisma as any).case.findUnique({
      where: { id },
    });
    if (!caseRow) {
      return NextResponse.json({ ok: false, error: 'case_not_found' }, { status: 404 });
    }

    let body: FillTagsRequest = {};
    try {
      const raw = await request.json();
      if (raw && typeof raw === 'object') body = raw as FillTagsRequest;
    } catch {
      // empty body is fine — all fields are optional
    }

    const rulesOnly = body.rulesOnly === true;
    const dryRun = rulesOnly || body.dryRun !== false;
    const debug = body.debug === true;
    // fileRef is managed by the ingestion pipeline (Document.filePath +
    // FK on the entity's documentId column). The "Fix paths" toolbar action
    // handles rebases on rename. AI proposals for fileRef were noisy and
    // duplicative — exclude from the default field set. Callers can still
    // request it explicitly via `fields:['fileRef']`.
    const defaultFields: HaystackTagField[] = HAYSTACK_TAG_FIELDS.filter((f) => f !== 'fileRef');
    const requestedFields: HaystackTagField[] = Array.isArray(body.fields) && body.fields.length > 0
      ? body.fields.filter((f) => HAYSTACK_TAG_FIELDS.includes(f))
      : defaultFields;

    // ─── Pick AI model (only needed for dryRun; apply path uses no LLM) ────
    const config = await getConfig();
    const primary = pickPrimary(config);
    const fallback = pickFallback(config);
    if (dryRun && !rulesOnly && !primary) {
      return NextResponse.json(
        {
          ok: false,
          error: 'ai_not_configured: set primary provider/model at /admin/aiservices',
        },
        { status: 400 },
      );
    }

    // ════════════════════════════════════════════════════════════════════════
    // APPLY PATH — skip the LLM entirely. The client already has the
    // suggestions from a prior dryRun and passes back proposedValue/personSeed
    // in each accept[] entry. We only need to resolve refs + commit.
    // ════════════════════════════════════════════════════════════════════════
    if (!dryRun) {
      const acceptList = Array.isArray(body.accept) ? body.accept : [];
      if (acceptList.length === 0) {
        return NextResponse.json({
          ok: true,
          scanned: 0,
          suggestions: [],
          applied: [],
          results: [],
          note: 'dryRun=false but accept[] is empty — no writes performed',
        });
      }

      // Limit targets to the filings actually mentioned in accept[].
      const acceptFilingIds = Array.from(new Set(acceptList.map((a) => a.filingId)));
      const targets = await loadFilingTargets(id, acceptFilingIds);
      const targetByFilingId = new Map<string, ResolvedFilingTarget>();
      for (const t of targets) targetByFilingId.set(t.filingId, t);

      const applied: Array<{ filingId: string; field: HaystackTagField; actionLogId: string }> = [];
      const results: ApplyResult[] = [];
      const modelTag = primary ? `${primary.provider}:${primary.model}` : 'apply-only';

      const writeAttemptLog = async (args: {
        target: ResolvedFilingTarget;
        field: string;
        status: string;
        beforeValue: unknown;
        afterValue: unknown;
        errorMessage?: string;
        beforeFilingDate?: string | null;
      }) => {
        return (prisma as any).actionLog.create({
          data: {
            caseId: id,
            action: 'Tag fill',
            target: `${args.target.filingTitle} · ${args.field}`,
            status: args.status,
            logType: 'tag-fill',
            detail: JSON.stringify({
              filingId: args.target.filingId,
              filingTitle: args.target.filingTitle,
              kind: args.target.kind,
              field: args.field,
              beforeValue: args.beforeValue,
              afterValue: args.afterValue,
              suggestionSource: 'ai',
              model: modelTag,
              ...(args.errorMessage ? { errorMessage: args.errorMessage } : {}),
              ...(args.beforeFilingDate ? { beforeFilingDate: args.beforeFilingDate } : {}),
            }),
          },
        });
      };

      console.log(`[tag-fill] APPLY case=${id} accepted=${acceptList.length} (no LLM re-run)`);

      /** The people that "Create new" made in this request. One name makes one person. */
      const made = new Map<string, { id: string }>();

      for (const entry of acceptList) {
        const field = entry.field as HaystackTagField;
        const refuse = (status: 'skipped' | 'failed', reason: ApplyReason) =>
          results.push({ filingId: entry.filingId, field, status, reason });
        if (!HAYSTACK_TAG_FIELDS.includes(field)) {
          console.warn(`[tag-fill] APPLY rejected ${entry.filingId}::${field}: unknown field`);
          refuse('failed', 'unknown-field');
          continue;
        }
        const target = targetByFilingId.get(entry.filingId);
        if (!target) {
          console.warn(`[tag-fill] APPLY filing=${entry.filingId} field=${field} → target not found`);
          refuse('failed', 'filing-not-found');
          continue;
        }

        // Read the row again: the scan can be days old, and an entry before this
        // one can have changed it. Write only over the value the user saw.
        let beforeValue: unknown;
        try {
          const row = await (prisma as any)[target.model].findUnique({ where: { id: target.filingId } });
          beforeValue = readCurrentValue(row, field) ?? null;
        } catch (err) {
          console.warn(`[tag-fill] APPLY read failed filing=${target.filingId}: ${err instanceof Error ? err.message : String(err)}`);
          refuse('failed', 'save-failed');
          continue;
        }
        if (!unchangedSince(beforeValue, entry.currentValue)) {
          const reason = entry.currentValue === undefined ? 'no-current-value' : 'changed-since-scan';
          console.warn(`[tag-fill] APPLY filing=${target.filingId} field=${field} → ${reason}`);
          await writeAttemptLog({
            target, field, status: 'skipped', beforeValue, afterValue: null, errorMessage: reason,
          }).catch(() => undefined);
          refuse('skipped', reason);
          continue;
        }

        // Motion-kind filings carry `fileRef` as a tag-only ref (no
        // `documentId` column on the Motion table). The haystack `commitEntity`
        // helper handles the tag-only write because `enforceFileRefSync` is a
        // no-op for models not in `FILEREF_MODELS`, so the tag passes through
        // unchanged. No special skip needed here anymore (was a workaround
        // before the read path was taught to hoist `tags.fileRef`).

        if (entry.proposedValue == null && !entry.personSeed) {
          console.warn(`[tag-fill] APPLY filing=${target.filingId} field=${field} → no proposedValue or personSeed`);
          await writeAttemptLog({
            target, field, status: 'failed', beforeValue, afterValue: null,
            errorMessage: 'No proposedValue or personSeed in accept[] entry',
          }).catch(() => undefined);
          refuse('failed', 'no-value');
          continue;
        }

        let afterValue: unknown = entry.proposedValue;
        const refusePerson = async (reason: ApplyReason) => {
          console.warn(`[tag-fill] APPLY filing=${target.filingId} field=${field} → ${reason}`);
          await writeAttemptLog({
            target, field, status: 'failed', beforeValue, afterValue: null, errorMessage: reason,
          }).catch(() => undefined);
          refuse('failed', reason);
        };
        if (afterValue == null && entry.personSeed) {
          const { name, marker, create } = entry.personSeed;
          let person: { id: string } | null = null;
          if (!create) {
            const { existingMatch, matches } = await matchPerson(name, marker);
            if (asksForChoice(field, existingMatch, matches)) {
              await refusePerson('needs-choice');
              continue;
            }
            person = existingMatch;
          }
          const madeKey = `${marker}|${name.trim().toLowerCase()}`;
          person ??= made.get(madeKey) ?? (await createPerson(name, marker));
          if (!person) {
            await refusePerson('person-not-saved');
            continue;
          }
          if (create) made.set(madeKey, person);
          afterValue = { _kind: 'ref', val: person.id };
        } else if (REF_TARGET_TABLE[field] === 'Person') {
          // The proposal can be days old, and a merge deletes people.
          const chosen = refValueToId(afterValue);
          if (!chosen || !(await (prisma as any).person.findUnique({ where: { id: chosen }, select: { id: true } }))) {
            await refusePerson('person-not-found');
            continue;
          }
        }

        const displayAfter = JSON.stringify(afterValue).slice(0, 80);
        console.log(`[tag-fill] APPLY trying filing="${target.filingTitle}" field=${field} → ${displayAfter}`);

        try {
          // This save also sets Filing.filingDate. Keep the old date for undo
          // when no tag holds it.
          const beforeFilingDate = field === 'filedOn' && beforeValue == null
            ? dayOf((await (prisma as any).filing.findUnique({
                where: { id: target.filingId }, select: { filingDate: true },
              }))?.filingDate)
            : null;
          const commitResult = await commitEntity({
            id: target.filingId,
            kind: target.kind,
            patch: { [field]: afterValue },
          });
          if (!commitResult.ok) {
            console.warn(`[tag-fill] APPLY commit failed filing=${target.filingId} field=${field}: ${commitResult.errGridJson}`);
            await writeAttemptLog({
              target, field, status: 'failed', beforeValue, afterValue,
              errorMessage: `commitEntity rejected: ${commitResult.errGridJson ?? 'unknown'}`,
            }).catch(() => undefined);
            refuse('failed', 'save-failed');
            continue;
          }
          const log = await writeAttemptLog({
            target, field, status: 'committed', beforeValue, afterValue, beforeFilingDate,
          });
          console.log(`[tag-fill] APPLY committed filing=${target.filingId} field=${field} actionLogId=${log.id}`);
          applied.push({ filingId: target.filingId, field, actionLogId: log.id });
          results.push({ filingId: target.filingId, field, status: 'applied' });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(`[tag-fill] APPLY write path failed filing=${target.filingId} field=${field}: ${msg}`);
          await writeAttemptLog({
            target, field, status: 'failed', beforeValue, afterValue,
            errorMessage: msg,
          }).catch(() => undefined);
          refuse('failed', 'save-failed');
        }
      }

      console.log(`[tag-fill] APPLY done case=${id} committed=${applied.length}/${acceptList.length}`);

      return NextResponse.json({
        ok: true,
        scanned: targets.length,
        suggestions: [],
        applied,
        results,
      });
    }

    // ════════════════════════════════════════════════════════════════════════
    // DRY-RUN PATH — full extractor pass.
    // ════════════════════════════════════════════════════════════════════════

    // ─── Resolve targets ───────────────────────────────────────────────────
    const targets = await loadFilingTargets(id, body.filingIds);

    // Diagnostic log helper — writes to the same ActionLog table the
    // client polls. Always best-effort; never throws back to caller.
    const writeDiagLog = (target: ResolvedFilingTarget | null, status: string, step: string, detail: Record<string, unknown>) => {
      if (rulesOnly) return;
      void (prisma as any).actionLog.create({
        data: {
          caseId: id,
          action: 'Tag fill',
          target: target ? `${target.filingTitle} · ${step}` : `(case) · ${step}`,
          status,
          logType: 'tag-fill',
          detail: JSON.stringify({
            step,
            ...(target ? { filingId: target.filingId, filingTitle: target.filingTitle, kind: target.kind } : {}),
            ...detail,
          }),
        },
      }).catch(() => undefined);
    };

    writeDiagLog(null, 'pending', 'dryRun-start', {
      filings: targets.length,
      filingIds: targets.map((t) => t.filingId),
    });

    // ─── VectorStore (lazy) ────────────────────────────────────────────────
    let vectorStore: VectorStore | null = null;
    try {
      vectorStore = new VectorStore({
        dbPath: lancedbPath(),
        tableName: 'chunks',
      });
      await vectorStore.initialize();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[tag-fill] LanceDB init failed: ${msg}`);
      writeDiagLog(null, 'partial', 'vectorstore-unavailable', { errorMessage: msg });
      vectorStore = null;
    }

    // ─── Per-filing extraction ─────────────────────────────────────────────
    const suggestions: FillTagSuggestion[] = [];
    const checks: TagCheck[] = body.filingIds?.length ? [] : checkCaseTags(caseRow);
    const filings: ScannedFiling[] = [];
    const diagnostics: Array<Record<string, unknown>> = [];
    for (const target of targets) {
      const t0 = Date.now();
      let lastError: string | null = null;
      let suggestionCount = 0;
      // Ask only for tags that this filing type has.
      const listed = new Set(listedTags(target.kind).map((s) => s.name));
      const fields = requestedFields.filter((f) => listed.has(f));
      let found: FilingFindings;
      try {
        found = await suggestForFiling({
          target,
          vectorStore,
          fields,
          primary: rulesOnly ? null : primary,
          fallback,
        });
        suggestionCount = found.suggestions.length;
        suggestions.push(...found.suggestions);
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        console.warn(`[tag-fill] filing ${target.filingId} failed: ${lastError}`);
        found = {
          suggestions: [],
          text: 'error',
          outcomes: new Map(fields.map((f) => [f, { reason: 'scan-failed' }])),
        };
      }
      const { filingId, filingTitle, kind } = target;
      filings.push({ filingId, filingTitle, kind, text: found.text });
      checks.push(...checkTags({ filingId, kind, row: target.row ?? { id: filingId, caseId: id } }, found.outcomes));
      writeDiagLog(
        target,
        lastError ? 'error' : suggestionCount > 0 ? 'success' : 'partial',
        'detect',
        {
          candidates: suggestionCount,
          fields: suggestions.filter((s) => s.filingId === target.filingId).map((s) => s.field),
          durationMs: Date.now() - t0,
          ...(lastError ? { errorMessage: lastError } : {}),
        },
      );
      if (debug) {
        diagnostics.push({
          filingId: target.filingId,
          filingTitle: target.filingTitle,
          kind: target.kind,
          model: target.model,
          primaryDocumentId: target.primaryDocumentId,
          durationMs: Date.now() - t0,
          suggestionCount,
          error: lastError,
        });
      }
    }

    {
      const payload: FillTagsResponse & {
        diagnostics?: unknown;
        vectorStoreInitialized?: boolean;
        primary?: unknown;
        fallback?: unknown;
      } = { ok: true, scanned: targets.length, suggestions, checks, filings };
      if (debug) {
        payload.diagnostics = diagnostics;
        payload.vectorStoreInitialized = vectorStore !== null;
        payload.primary = primary ? { provider: primary.provider, model: primary.model } : null;
        payload.fallback = fallback ? { provider: fallback.provider, model: fallback.model } : null;
      }
      return NextResponse.json(payload);
    }

  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || 'fill_haystack_tags_failed' },
      { status: 500 },
    );
  }
}

interface FilingFindings {
  suggestions: FillTagSuggestion[];
  text: ScannedFiling['text'];
  /** What the look at each requested field gave. */
  outcomes: Map<string, TagOutcome>;
}

const SOURCE_LABEL: Record<FiledDate['source'], string> = {
  stamp: 'court stamp',
  header: 'e-filing header',
  receipt: 'e-filing receipt',
};
const SOURCE_CONFIDENCE = { stamp: 'high', header: 'medium', receipt: 'low' } as const;
const sourceOf = (f: FiledDate) => `${SOURCE_LABEL[f.source]}, page ${f.pageNumber}`;

/** The date column of the filing, only when the tag is empty. A set tag is newer
 * than an old column, and the column can be a copy of an old tag. */
async function filingDateDay(target: ResolvedFilingTarget): Promise<string | null> {
  if (readCurrentValue(target.row, 'filedOn') != null) return null;
  try {
    const filing = await (prisma as any).filing.findUnique({
      where: { id: target.filingId },
      select: { filingDate: true },
    });
    return dayOf(filing?.filingDate);
  } catch {
    return null; // best effort: the page text can still have a date
  }
}

/** What a person proposal says about the people it can mean. Writes nothing. */
async function personProposal(
  field: HaystackTagField,
  name: string,
  marker: PersonMarker,
  more?: { barNumber?: string; email?: string },
): Promise<Pick<FillTagSuggestion, 'proposedValue' | 'personSeed' | 'needsChoice'>> {
  const { existingMatch, matches } = await matchPerson(name, marker, more);
  return {
    proposedValue: null,
    personSeed: { name, marker, existingMatch, matches },
    ...(asksForChoice(field, existingMatch, matches) && { needsChoice: true }),
  };
}

/** "Filed by" is always the user's choice. So is any name that is only alike. */
const asksForChoice = (field: string, existingMatch: PersonMatch | null, matches: PersonMatch[]) =>
  field === 'authoredBy' || (!existingMatch && matches.length > 0);

/** The name that auto-ingest read and stored as text. Its `filedBy` is a side, not a name. */
function storedAuthor(row: Record<string, unknown> | null): string | null {
  const etl = recoverTagObject(row?.tags).ssEtl as { author?: unknown } | undefined;
  const name = typeof etl?.author === 'string' ? etl.author.split(',')[0].trim() : '';
  return isPersonName(name) ? name : null;
}

/**
 * Run the rules, then the model, for ONE filing. Returns the suggestions (one
 * for each value found that is not the stored one), and why each other field
 * has none. With no `primary`, it runs the rules only.
 */
async function suggestForFiling(args: {
  target: ResolvedFilingTarget;
  vectorStore: VectorStore | null;
  fields: HaystackTagField[];
  primary: { provider: any; model: string } | null;
  fallback: { provider: any; model: string } | null;
}): Promise<FilingFindings> {
  const { target, vectorStore, fields, primary, fallback } = args;
  const out: FillTagSuggestion[] = [];
  const outcomes = new Map<string, TagOutcome>();
  const propose = (s: FillTagSuggestion) => {
    out.push(s);
    const { currentValue } = s;
    outcomes.set(s.field, { reason: 'found', status: currentValue == null ? 'proposed' : 'conflict', currentValue });
  };
  const same = (field: string, currentValue: unknown) =>
    outcomes.set(field, { reason: 'same-value', status: 'confirmed', currentValue });

  // ─── fileRef — deterministic, NOT AI-extracted (audit §3) ─────────────────
  // For non-Motion kinds where the entity row exposes a documentId column,
  // propose the primary Document as fileRef whenever it differs from current.
  if (fields.includes('fileRef') && target.kind !== 'motion' && target.primaryDocumentId) {
    const current = readCurrentValue(target.row, 'fileRef');
    const proposed = { _kind: 'ref', val: target.primaryDocumentId };
    if (valuesEqual(current, proposed)) same('fileRef', current);
    else {
      propose({
        filingId: target.filingId,
        filingTitle: target.filingTitle,
        field: 'fileRef',
        currentValue: current ?? null,
        proposedValue: proposed,
        proposedDisplay: 'Primary document',
        confidence: 'high',
      });
    }
  }

  // If no AI-extractable fields requested, return now.
  let aiFields = fields.filter((f) => f !== 'fileRef');

  // ─── "Filed by", from the name that auto-ingest stored ────────────────────
  const author = storedAuthor(target.row);
  if (author && aiFields.includes('authoredBy') && readCurrentValue(target.row, 'authoredBy') == null) {
    propose({
      filingId: target.filingId,
      filingTitle: target.filingTitle,
      field: 'authoredBy',
      currentValue: null,
      ...(await personProposal('authoredBy', author, null)),
      proposedDisplay: author,
      sourceExcerpt: `Auto-ingest read this name in the document: ${author}`,
      confidence: 'medium',
    });
    aiFields = aiFields.filter((f) => f !== 'authoredBy');
  }
  if (aiFields.length === 0) return { suggestions: out, outcomes, text: target.primaryDocumentId ? 'read' : 'no-text' };

  // ─── Load chunks ──────────────────────────────────────────────────────────
  let chunks: ChunkExcerpt[] = [];
  let noText: TagReason | null = null;
  if (!target.primaryDocumentId) noText = 'no-document';
  else if (!vectorStore) noText = 'index-closed';
  else {
    try {
      chunks = await loadChunks(vectorStore, target.primaryDocumentId);
      if (chunks.length === 0) noText = 'no-text';
    } catch (err) {
      console.warn(`[tag-fill] filing=${target.filingId} text read failed: ${err instanceof Error ? err.message : String(err)}`);
      noText = 'read-failed';
    }
  }
  const text = noText === null ? 'read' : noText === 'index-closed' || noText === 'read-failed' ? 'error' : 'no-text';

  // ─── First and last pages, for the date rules ────────────────────────────
  // Not the chunks above: those are a short selection made for the model, and
  // they leave out most stamps.
  let pages: PageText[] = [];
  if (target.primaryDocumentId && (aiFields.includes('filedOn') || aiFields.includes('signedOn'))) {
    pages = await loadEdgePages(vectorStore, target.primaryDocumentId, target.pageCount);
  }

  // ─── Deterministic `filedOn` ─────────────────────────────────────────────
  // The LLM is unreliable for date stamps — they're tiny, often in headers,
  // and the model loses them under longer chunks. When a rule finds a date,
  // drop filedOn from the AI list, and propose the date when it differs.
  if (aiFields.includes('filedOn')) {
    const current = readCurrentValue(target.row, 'filedOn');
    const column = await filingDateDay(target);
    const dates = column ? [] : findFiledDates(pages, {
      pageCount: target.pageCount,
      isRecord: target.kind === 'clerksRecord' || target.kind === 'reportersRecord',
    });
    if (dates.some((d) => valuesEqual(current, d.iso))) same('filedOn', current);
    else if (dates.length > 1) {
      // Two sources, two dates. The user decides, so there is no proposal.
      outcomes.set('filedOn', {
        reason: 'sources-differ',
        status: 'conflict',
        currentValue: current ?? null,
        found: dates.map((d) => ({ value: d.iso, source: sourceOf(d) })),
      });
    } else if (column || dates.length === 1) {
      const iso = column ?? dates[0].iso;
      propose({
        filingId: target.filingId,
        filingTitle: target.filingTitle,
        field: 'filedOn',
        currentValue: current ?? null,
        proposedValue: iso,
        proposedDisplay: iso,
        sourceExcerpt: column ? `Filing.filingDate=${iso}` : `${sourceOf(dates[0])}: …${dates[0].excerpt}…`,
        confidence: column ? 'medium' : SOURCE_CONFIDENCE[dates[0].source],
      });
    }
    // Found, so the model has nothing to add, even when nothing changes.
    if (outcomes.has('filedOn')) aiFields = aiFields.filter((f) => f !== 'filedOn');
  }

  // ─── Deterministic `signedOn` ─────────────────────────────────────────────
  if (aiFields.includes('signedOn')) {
    const detected = detectSignedOnDeterministic(chunks, lastPages(pages, target.pageCount));
    if (detected) {
      const current = readCurrentValue(target.row, 'signedOn');
      const iso = normalizeIsoDate(detected.iso) ?? detected.iso;
      if (valuesEqual(current, iso)) same('signedOn', current);
      else {
        propose({
          filingId: target.filingId,
          filingTitle: target.filingTitle,
          field: 'signedOn',
          currentValue: current ?? null,
          proposedValue: iso,
          proposedDisplay: iso,
          sourceExcerpt: detected.source,
          confidence: detected.confidence,
        });
      }
      aiFields = aiFields.filter((f) => f !== 'signedOn');
    }
  }

  // ─── Deterministic `clerkRef` ─────────────────────────────────────────────
  if (aiFields.includes('clerkRef')) {
    const detected = detectClerkRefDeterministic(chunks);
    if (detected) {
      const current = readCurrentValue(target.row, 'clerkRef');
      const proposal = await personProposal('clerkRef', detected.name, 'courtClerk');
      const existingMatch = proposal.personSeed?.existingMatch;
      const confidence = existingMatch ? 'high' : detected.confidence;
      if (valuesEqual(current, existingMatch?.id)) same('clerkRef', current);
      else {
        propose({
          filingId: target.filingId,
          filingTitle: target.filingTitle,
          field: 'clerkRef',
          currentValue: current ?? null,
          ...proposal,
          proposedDisplay: detected.name,
          sourceExcerpt: detected.source,
          confidence,
        });
      }
      aiFields = aiFields.filter((f) => f !== 'clerkRef');
    }
  }

  // The rest needs the model. Say why when it does not get that far.
  const stop = (reason: TagReason): FilingFindings => {
    for (const f of aiFields) outcomes.set(f, { reason });
    return { suggestions: out, outcomes, text };
  };
  if (aiFields.length === 0) return { suggestions: out, outcomes, text };
  if (noText) return stop(noText);
  if (!primary) return stop('not-asked');

  if (aiFields.includes('authoredBy')) {
    chunks = await withSignatureBlock(vectorStore!, target.primaryDocumentId!, chunks);
  }

  // ─── Build prompt + call LLM ──────────────────────────────────────────────
  const prompt = buildPrompt({
    filingTitle: target.filingTitle,
    filingType: target.filingType,
    chunks,
  });

  const llmResult = await extractFields(primary, fallback, prompt);
  if (!llmResult) return stop('model-failed');

  const data: ExtractedFields = llmResult.data;

  // ─── Map extracted fields → suggestions ───────────────────────────────────
  for (const field of aiFields) {
    const proposal = await mapFieldFromExtraction({
      field,
      data,
      target,
      chunks,
    });
    if (!proposal) {
      console.log(`[tag-fill] filing=${target.filingId} field=${field} → map returned null (no data or invalid)`);
      const key = MODEL_KEY[field];
      const answer = key && data[key];
      const given = typeof answer === 'object' ? answer?.name : answer;
      outcomes.set(field, { reason: given ? 'bad-value' : 'not-found' });
      continue;
    }

    // For ref fields with a deferred personSeed, proposedValue is intentionally
    // null at suggest-time (Person upsert happens at apply-time). Compare the
    // people it can mean; a name with no match is a new person, so it differs.
    const { personSeed } = proposal;
    const found = personSeed ? [personSeed.existingMatch, ...(personSeed.matches ?? [])].map((m) => m?.id) : [proposal.proposedValue];
    if (found.some((v) => v != null && valuesEqual(v, proposal.currentValue))) {
      console.log(`[tag-fill] filing=${target.filingId} field=${field} → skipped (current==proposed: ${JSON.stringify(proposal.currentValue)})`);
      outcomes.set(field, { reason: 'model-same-value' });
      continue;
    }
    console.log(`[tag-fill] filing=${target.filingId} field=${field} → suggesting ${JSON.stringify(proposal.proposedValue).slice(0,80)}`);
    propose(proposal);
  }

  return { suggestions: out, outcomes, text };
}

/** The key that holds each field in the model's answer. */
const MODEL_KEY: Partial<Record<HaystackTagField, keyof ExtractedFields>> = {
  filedOn: 'filedOn',
  receivedOn: 'receivedOn',
  signedOn: 'signedOn',
  authoredBy: 'author',
  judgeRef: 'judge',
  movantRef: 'movant',
  respondentRef: 'respondent',
  reporterRef: 'reporter',
  clerkRef: 'clerk',
};

/**
 * Translate one (field, extracted-data) pair into a FillTagSuggestion, including
 * person resolution for ref fields and ISO normalisation for dates. Returns
 * null when the model didn't supply a usable value for this field.
 */
async function mapFieldFromExtraction(args: {
  field: HaystackTagField;
  data: ExtractedFields;
  target: ResolvedFilingTarget;
  chunks: ChunkExcerpt[];
}): Promise<FillTagSuggestion | null> {
  const { field, data, target, chunks } = args;
  const current = readCurrentValue(target.row, field);

  switch (field) {
    case 'filedOn': {
      const iso = normalizeIsoDate(data.filedOn);
      if (!iso) return null;
      return {
        filingId: target.filingId,
        filingTitle: target.filingTitle,
        field,
        currentValue: current,
        proposedValue: iso,
        proposedDisplay: iso,
        sourceExcerpt: pickExcerpt(chunks, iso) || pickExcerpt(chunks, 'FILED'),
        confidence: 'medium',
      };
    }
    case 'receivedOn': {
      const iso = normalizeIsoDate(data.receivedOn);
      if (!iso) return null;
      return {
        filingId: target.filingId,
        filingTitle: target.filingTitle,
        field,
        currentValue: current,
        proposedValue: iso,
        proposedDisplay: iso,
        sourceExcerpt: pickExcerpt(chunks, iso),
        confidence: 'low',
      };
    }
    case 'authoredBy': {
      const { name, barNumber, email, evidenceQuote } = data.author ?? {};
      if (!isPersonName(name)) return null;
      return {
        filingId: target.filingId,
        filingTitle: target.filingTitle,
        field,
        currentValue: current,
        ...(await personProposal(field, name!, null, { barNumber, email })),
        proposedDisplay: name!,
        sourceExcerpt: evidenceQuote ?? pickExcerpt(chunks, name),
        confidence: 'medium',
      };
    }
    case 'judgeRef': {
      const name = data.judge?.name;
      if (!isLikelyValidName(name)) return null;
      // Defer Person upsert to apply-time so dryRun stays write-free.
      return {
        filingId: target.filingId,
        filingTitle: target.filingTitle,
        field,
        currentValue: current,
        ...(await personProposal(field, name!, 'judge')),
        proposedDisplay: name!,
        sourceExcerpt:
          data.judge?.evidenceQuote ?? pickExcerpt(chunks, name),
        confidence: (data.judge?.confidence as 'high' | 'medium' | 'low') ?? 'medium',
      };
    }
    case 'movantRef': {
      const name = data.movant?.name;
      if (!isLikelyValidName(name)) return null;
      // Movant role is contextual (not intrinsic) — no intrinsic marker.
      return {
        filingId: target.filingId,
        filingTitle: target.filingTitle,
        field,
        currentValue: current,
        ...(await personProposal(field, name!, null)),
        proposedDisplay: name!,
        sourceExcerpt: data.movant?.evidenceQuote ?? pickExcerpt(chunks, name),
        confidence: 'medium',
      };
    }
    case 'respondentRef': {
      const name = data.respondent?.name;
      if (!isLikelyValidName(name)) return null;
      return {
        filingId: target.filingId,
        filingTitle: target.filingTitle,
        field,
        currentValue: current,
        ...(await personProposal(field, name!, null)),
        proposedDisplay: name!,
        sourceExcerpt: data.respondent?.evidenceQuote ?? pickExcerpt(chunks, name),
        confidence: 'medium',
      };
    }
    case 'reporterRef': {
      const name = data.reporter?.name;
      if (!isLikelyValidName(name)) return null;
      const display = data.reporter?.csrNumber
        ? `${name} (CSR ${data.reporter.csrNumber})`
        : name!;
      return {
        filingId: target.filingId,
        filingTitle: target.filingTitle,
        field,
        currentValue: current,
        ...(await personProposal(field, name!, 'courtReporter')),
        proposedDisplay: display,
        sourceExcerpt: data.reporter?.evidenceQuote ?? pickExcerpt(chunks, name),
        confidence: 'high',
      };
    }
    case 'signedOn': {
      const iso = normalizeIsoDate(data.signedOn);
      if (!iso) return null;
      return {
        filingId: target.filingId,
        filingTitle: target.filingTitle,
        field,
        currentValue: current,
        proposedValue: iso,
        proposedDisplay: iso,
        sourceExcerpt: pickExcerpt(chunks, iso) || pickExcerpt(chunks, 'SIGNED'),
        confidence: 'medium',
      };
    }
    case 'clerkRef': {
      const name = data.clerk?.name;
      if (!isLikelyValidName(name)) return null;
      return {
        filingId: target.filingId,
        filingTitle: target.filingTitle,
        field,
        currentValue: current,
        ...(await personProposal(field, name!, 'courtClerk')),
        proposedDisplay: name!,
        sourceExcerpt: data.clerk?.evidenceQuote ?? pickExcerpt(chunks, name),
        confidence: 'medium',
      };
    }
    default:
      return null;
  }
}
