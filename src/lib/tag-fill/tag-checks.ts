/**
 * One status for each tag of a filing: is it set, was it compared with the
 * document, and if it is empty, why. The tag list is the one the tag panel
 * shows, so it follows the filing type.
 */
import { TAG_SPEC_BY_KIND, type EntityKind, type TagSpec } from '@/components/case/tag-spec';
import { recoverTagObject, stripSelfRefs, synthesizeRefsFromColumns, tableForKind } from '@/lib/haystack/refs';

export type TagStatus =
  | 'confirmed' // a rule found the stored value in the document
  | 'set' // stored, not compared
  | 'conflict' // stored, and the document says something else
  | 'proposed' // empty, and a value was found
  | 'missing' // empty, and nothing was found
  | 'not-checked' // empty, and nothing can look for it
  | 'no-text' // empty, and there is no text to read
  | 'error'; // empty, and the look failed

export type TagReason =
  // Found by a rule or by the model.
  | 'same-value'
  | 'found'
  | 'sources-differ'
  // Looked, and has no value to offer.
  | 'model-same-value'
  | 'not-found'
  | 'bad-value'
  // Could not look.
  | 'not-asked'
  | 'no-document'
  | 'no-text'
  | 'model-failed'
  | 'index-closed'
  | 'read-failed'
  | 'scan-failed'
  | 'no-method'
  // Set by the page, after the answer.
  | 'request-failed'
  | 'saved'
  | 'dismissed';

export interface TagCheck {
  filingId: string;
  kind: string;
  tag: string;
  status: TagStatus;
  reason?: TagReason;
  currentValue: unknown;
  /** With `sources-differ`: each value in the document, best source first. */
  found?: FoundValue[];
}

export interface FoundValue {
  value: string;
  source: string;
}

/**
 * What a look at one tag gave. `status` is only for a value that was found.
 * `currentValue` is then the stored value that it was compared with.
 */
export type TagOutcome =
  | { reason: TagReason; status?: undefined }
  | { reason: TagReason; status: 'confirmed' | 'conflict' | 'proposed'; currentValue: unknown; found?: FoundValue[] };

/** The status of an EMPTY tag, by reason. A stored value stays `set`. */
const EMPTY_STATUS: Partial<Record<TagReason, TagStatus>> = {
  'no-document': 'no-text',
  'no-text': 'no-text',
  'model-failed': 'error',
  'index-closed': 'error',
  'read-failed': 'error',
  'scan-failed': 'error',
};

const isSet = (v: unknown) =>
  v != null && v !== '' && v !== false && !(Array.isArray(v) && v.length === 0);

/** The tags a person can edit on this kind. */
export function listedTags(kind: string): TagSpec[] {
  return (TAG_SPEC_BY_KIND[kind as EntityKind] ?? []).filter((s) => !s.readOnly && !s.internal);
}

/** The values of a row as the panel reads them: columns, then refs from columns, then tags. */
function storedValues(kind: string, row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...row };
  for (const [k, v] of Object.entries(synthesizeRefsFromColumns(tableForKind(kind), row))) {
    out[k] ??= v;
  }
  Object.assign(out, recoverTagObject(row.tags));
  stripSelfRefs(out);
  return out;
}

export function checkTags(
  filing: { filingId: string; kind: string; row: Record<string, unknown> },
  outcomes: Map<string, TagOutcome>,
): TagCheck[] {
  const { filingId, kind, row } = filing;
  const stored = storedValues(kind, row);
  const checks: TagCheck[] = [];
  for (const spec of listedTags(kind)) {
    const outcome = outcomes.get(spec.name);
    const value = outcome?.status ? outcome.currentValue : stored[spec.name];
    // An unset yes/no marker is an answer, not a gap.
    if (spec.tier === 'marker' && !isSet(value)) continue;
    const reason = outcome?.reason ?? (isSet(value) ? undefined : 'no-method');
    const status: TagStatus =
      outcome?.status ??
      (isSet(value)
        ? 'set'
        : outcome
          ? EMPTY_STATUS[outcome.reason] ?? 'missing'
          : 'not-checked');
    const found = outcome?.status ? outcome.found : undefined;
    checks.push({ filingId, kind, tag: spec.name, status, reason, currentValue: value ?? null, ...(found && { found }) });
  }
  return checks;
}

/** The case record has no document of its own, so a tag is set or missing. */
export function checkCaseTags(caseRow: Record<string, unknown> & { id: string }): TagCheck[] {
  return checkTags({ filingId: caseRow.id, kind: 'case', row: caseRow }, new Map()).map((c) =>
    c.status === 'not-checked' ? { ...c, status: 'missing' } : c,
  );
}
