/**
 * The tags of one filing that have no proposal, with a status and a reason.
 * Errors and conflicts show at once. The rest is folded, because the list is long.
 */
import type { TagCheck, TagReason, TagStatus } from '@/lib/tag-fill/tag-checks';

export const STATUS_LABEL: Record<TagStatus, string> = {
  conflict: 'Conflict',
  proposed: 'Proposed',
  error: 'Error',
  confirmed: 'Confirmed',
  set: 'Set, not compared',
  missing: 'Missing',
  'no-text': 'No text',
  'not-checked': 'Not checked',
};
export const STATUS_ORDER = Object.keys(STATUS_LABEL) as TagStatus[];

const REASON: Record<TagReason, string> = {
  'same-value': 'the document has the same value',
  found: '',
  'sources-differ': 'the document has two dates',
  'model-same-value': 'the AI model found the same value',
  'not-found': 'the AI model found nothing',
  'bad-value': 'the AI model gave a value that we cannot use',
  'not-asked': 'the AI model has not looked yet',
  'no-document': 'the filing has no document',
  'no-text': 'the document has no indexed text',
  'model-failed': 'the AI model failed',
  'index-closed': 'the search index did not open',
  'read-failed': 'the text could not be read',
  'scan-failed': 'the scan of this filing failed',
  'no-method': 'nothing can look for this tag',
  'request-failed': 'the request failed',
  saved: 'you saved it now',
  dismissed: 'you removed the proposal',
};

/** "2 proposed, 1 missing". Leaves out a status with no tags. */
export function countStatuses(checks: TagCheck[]): string {
  return STATUS_ORDER.map((s) => [checks.filter((c) => c.status === s).length, s] as const)
    .filter(([n]) => n > 0)
    .map(([n, s]) => `${n} ${s === 'conflict' ? 'in conflict' : s === 'error' ? 'with an error' : s === 'set' ? 'set' : STATUS_LABEL[s].toLowerCase()}`)
    .join(', ');
}

interface TagCheckListProps {
  checks: TagCheck[];
  unfold: boolean;
  formatValue(v: unknown): string;
}

export function TagCheckList({ checks, unfold, formatValue }: TagCheckListProps) {
  const line = (c: TagCheck) => {
    const compared = c.reason === 'model-same-value' || c.reason === 'saved' || c.reason === 'dismissed';
    const label = c.status === 'set' && compared ? 'Set' : STATUS_LABEL[c.status];
    // On a stored value, "has not looked yet" adds nothing to "not compared".
    const reason = c.reason && !(c.status === 'set' && c.reason === 'not-asked') ? REASON[c.reason] : '';
    const value = c.currentValue == null ? '' : formatValue(c.currentValue);
    return (
      <li key={c.tag} data-testid="tag-check" data-check={`${c.tag} ${c.status}`} className="flex flex-wrap items-baseline gap-x-2 py-0.5 text-[11px]">
        <span className="shrink-0 font-mono text-gray-800">{c.tag}</span>
        {value && <span className="min-w-0 truncate text-gray-600" title={value}>{value}</span>}
        <span className={`ml-auto shrink-0 text-right ${c.status === 'error' || c.found ? 'text-red-700' : 'text-gray-500'}`}>
          <span>{label}</span>
          {reason && <span>: {reason}</span>}
        </span>
        {c.found && (
          <span className="w-full text-gray-700">
            {c.found.map((f) => `${formatValue(f.value)} (${f.source})`).join(' or ')}
          </span>
        )}
      </li>
    );
  };
  const atOnce = (c: TagCheck) => unfold || c.status === 'error' || !!c.found;
  const errors = checks.filter(atOnce);
  const rest = checks.filter((c) => !atOnce(c));
  return (
    <>
      {errors.length > 0 && <ul className="mt-1">{errors.map(line)}</ul>}
      {rest.length > 0 && (
        <details className="mt-1">
          <summary className="cursor-pointer text-[11px] text-gray-500 hover:text-gray-800">
            {rest.length} other tag{rest.length === 1 ? '' : 's'}: {countStatuses(rest)}
          </summary>
          <ul>{rest.map(line)}</ul>
        </details>
      )}
    </>
  );
}
