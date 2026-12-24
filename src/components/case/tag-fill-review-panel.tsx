/**
 * TagFillReviewPanel — slide-over panel for reviewing AI-suggested haystack
 * tag fills before committing them, and for reverting recent applied fills.
 *
 * The panel does NOT run the extractor; it only consumes the response shape of
 * `/api/cases/[id]/fill-haystack-tags/route.ts`. With `scan` it also shows one
 * status for every tag, not only the proposals.
 *
 * Two views:
 *  1. "Suggestions"  — checkbox list per filing/field with diff + confidence.
 *                      "Apply N accepted" POSTs `{dryRun:false, accept:[...]}`.
 *  2. "Recent changes" — secondary view listing ActionLog entries with
 *                      logType='tag-fill', most recent 50, scoped by caseId.
 *                      Each entry has a "Revert" button → POST .../revert.
 *
 * No new schema. Recent-fills view reads `ActionLog.detail` as JSON (shape
 * matches the contract in /revert/route.ts). Idempotency on revert: a
 * 400 `already_reverted` from the server is treated as a no-op success in
 * the UI (the row's status flips to 'reverted' and the button disables).
 */

'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  ApplyReason,
  FillTagSuggestion,
  FillTagsResponse,
  HaystackTagField,
} from '@/app/api/cases/[id]/fill-haystack-tags/route';
import type { TagStatus } from '@/lib/tag-fill/tag-checks';
import { RefPicker } from './ref-picker';
import { countStatuses, STATUS_LABEL, STATUS_ORDER, TagCheckList } from './tag-check-list';
import type { TagScan } from './use-tag-fill';

// ────────────────────────────────────────────────────────────────────────────
// Props
// ────────────────────────────────────────────────────────────────────────────

export interface TagFillReviewPanelProps {
  caseId: string;
  suggestions: FillTagSuggestion[];
  /** Optional note from the extractor (e.g. "Phase-1 stub"). */
  note?: string;
  /** Number of filings the extractor scanned. */
  scanned?: number;
  /** One status for every tag of the case. */
  scan?: TagScan;
  /** Empty tags that the model has not answered yet. */
  openTags?: number;
  /** The model run in progress. */
  looking?: { done: number; total: number } | null;
  onLookForOpen?(): void;
  onCancelLook?(): void;
  /** Called with the keys of the saved rows, in place of `onDeleteSuggestions`.
   *  `people` holds the name of each person the user chose, by key. */
  onSavedRows?(keys: string[], people: Map<string, string>): void;
  /** Called when the user closes the panel or clicks "Cancel". */
  onClose(): void;
  /** Called after a successful apply so the parent can refresh state. */
  onApplied?(result: { accepted: number }): void;
  /**
   * Called when the user deletes one or more suggestions from the panel.
   * Each key is `${filingId}::${field}`. Parent owns the suggestions array
   * and is expected to filter the deleted keys out (which also re-saves the
   * batch to localStorage via its persistence effect). When omitted, the
   * delete buttons are hidden — keeps the panel safe to mount without a
   * parent that supports deletion.
   */
  onDeleteSuggestions?(keys: string[]): void;
}

// ────────────────────────────────────────────────────────────────────────────
// Helpers
// ────────────────────────────────────────────────────────────────────────────

/** Lightweight Hayson `@ref` shape. The real ref type is wider; we narrow defensively. */
interface MaybeRef {
  _kind?: string;
  val?: string;
  dis?: string;
}

function isRef(v: unknown): v is MaybeRef {
  return (
    v != null &&
    typeof v === 'object' &&
    (v as MaybeRef)._kind === 'ref' &&
    typeof (v as MaybeRef).val === 'string'
  );
}

function shortRefId(val: string): string {
  if (!val) return '';
  if (val.length <= 10) return val;
  return `${val.slice(0, 8)}…`;
}

function formatValue(
  v: unknown,
  fallbackDisplay?: string,
  personSeed?: {
    name?: string;
    marker?: string | null;
    create?: boolean;
    existingMatch?: { id?: string; displayName?: string; score?: number } | null;
  } | null,
  needsChoice?: boolean,
): string {
  // Person-ref suggestions arrive as `personSeed` (a name + optional role
  // marker) while `proposedValue` stays null until the user chooses or the
  // apply runs. Show the name, and say what the apply will do with it.
  if ((v == null || v === '') && personSeed?.name?.trim()) {
    const marker = personSeed.marker ? ` (${personSeed.marker})` : '';
    if (needsChoice) return `${personSeed.name.trim()}${marker} · choose a person`;
    const match = personSeed.create ? null : personSeed.existingMatch;
    if (match?.displayName) {
      return `${personSeed.name.trim()}${marker} → match existing: ${match.displayName}`;
    }
    return `${personSeed.name.trim()}${marker} · pending Person create`;
  }
  if (v == null || v === '') return '—';
  if (isRef(v)) {
    const dis = fallbackDisplay ?? v.dis;
    if (dis && dis.trim()) return dis;
    return `${shortRefId(v.val ?? '')}...`;
  }
  if (typeof v === 'string') {
    // ISO date detection — trim time portion if present.
    const m = v.match(/^(\d{4}-\d{2}-\d{2})/);
    if (m) return m[1];
    return v;
  }
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function confidencePill(c: FillTagSuggestion['confidence']) {
  if (c === 'high') return 'bg-green-100 text-green-800 border-green-200';
  if (c === 'medium') return 'bg-yellow-100 text-yellow-800 border-yellow-200';
  return 'bg-gray-100 text-gray-600 border-gray-200';
}

const NOT_SAVED: Record<ApplyReason, string> = {
  'changed-since-scan': 'Not saved: the tag changed after the scan. Run the scan again to compare.',
  'no-current-value': 'Not saved: the tag has a value that this proposal did not compare. Run the scan again.',
  'no-value': 'Not saved: the proposal has no value.',
  'unknown-field': 'Not saved: this tag cannot be filled here.',
  'filing-not-found': 'Not saved: the filing no longer exists.',
  'needs-choice': 'Not saved: choose the person first.',
  'person-not-found': 'Not saved: the chosen person no longer exists. Pick another.',
  'person-not-saved': 'Not saved: we could not find or create the person.',
  'save-failed': 'Not saved: the save failed. Try again.',
};

const NOT_UNDONE: Record<string, string> = {
  changed_since_apply: 'the tag changed after this fill, so nothing was undone',
  person_not_found: 'the person who was there before no longer exists, so nothing was undone',
};

/** A value is stored, and the proposal would replace it. */
const isConflict = (s: FillTagSuggestion) => s.currentValue != null && s.currentValue !== '';

/** Who the user chose for a person proposal. `seedName` is the name it answers. */
type PersonChoice = { seedName: string } & ({ id: string; name: string } | { create: true });

/** The proposal with the choice of the user in it. */
function withChoice(s: FillTagSuggestion, choice: PersonChoice | undefined): FillTagSuggestion {
  // A later scan can propose another name. The old choice does not answer it.
  if (!choice || !s.personSeed || choice.seedName !== s.personSeed.name) return s;
  return 'create' in choice
    ? { ...s, needsChoice: false, proposedValue: null, personSeed: { ...s.personSeed, create: true } }
    : { ...s, needsChoice: false, proposedValue: { _kind: 'ref', val: choice.id }, proposedDisplay: choice.name };
}

function rowKey(s: { filingId: string; field: string }): string {
  return `${s.filingId}::${s.field}`;
}

interface RecentFillEntry {
  id: string;
  createdAt: string;
  status: string;
  filingTitle: string;
  field: string;
  beforeValue: unknown;
  afterValue: unknown;
  reverted: boolean;
}

/**
 * Parse an ActionLog row's `detail` column. Returns null when the row
 * isn't a well-formed tag-fill entry — caller filters these out.
 */
function parseRecentFill(row: {
  id: string;
  createdAt: string;
  status: string;
  detail: string | null;
  target?: string | null;
}): RecentFillEntry | null {
  if (!row.detail) return null;
  let d: any = null;
  try {
    d = JSON.parse(row.detail);
  } catch {
    return null;
  }
  if (!d || typeof d !== 'object') return null;
  if (typeof d.field !== 'string') return null;
  return {
    id: row.id,
    createdAt: row.createdAt,
    status: row.status,
    filingTitle: typeof d.filingTitle === 'string' ? d.filingTitle : (row.target ?? ''),
    field: d.field,
    beforeValue: d.beforeValue,
    afterValue: d.afterValue,
    reverted: d.reverted === true || row.status === 'reverted',
  };
}

// ────────────────────────────────────────────────────────────────────────────
// Component
// ────────────────────────────────────────────────────────────────────────────

export function TagFillReviewPanel({
  caseId,
  suggestions: proposals,
  note,
  scanned,
  scan,
  openTags = 0,
  looking,
  onLookForOpen,
  onCancelLook,
  onSavedRows,
  onClose,
  onApplied,
  onDeleteSuggestions,
}: TagFillReviewPanelProps) {
  /** rowKey → the person the user chose. */
  const [choices, setChoices] = useState<Map<string, PersonChoice>>(() => new Map());
  const allSuggestions = useMemo(
    () => proposals.map((s) => withChoice(s, choices.get(rowKey(s)))),
    [proposals, choices],
  );
  const [statusFilter, setStatusFilter] = useState<TagStatus | ''>('');
  const [tagFilter, setTagFilter] = useState('');
  const filtered = statusFilter !== '' || tagFilter !== '';
  /** The proposals in view. Every control below works on these only. */
  const suggestions = useMemo(
    () =>
      allSuggestions.filter(
        (s) =>
          (!tagFilter || s.field === tagFilter) &&
          (!statusFilter || statusFilter === (isConflict(s) ? 'conflict' : 'proposed')),
      ),
    [allSuggestions, statusFilter, tagFilter],
  );
  /** rowKey of every checked row. */
  const [checked, setAccepted] = useState<Set<string>>(() => new Set());
  const accepted = useMemo(
    () => new Set(suggestions.map(rowKey).filter((k) => checked.has(k))),
    [suggestions, checked],
  );
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  /** rowKey → why the last apply did not save the row. */
  const [notSaved, setNotSaved] = useState<Map<string, string>>(() => new Map());
  const [view, setView] = useState<'suggestions' | 'recent'>('suggestions');

  // ── recent fills view state ─────────────────────────────────────────────
  const [recentLoading, setRecentLoading] = useState(false);
  const [recentError, setRecentError] = useState<string | null>(null);
  const [recent, setRecent] = useState<RecentFillEntry[]>([]);
  const [revertingId, setRevertingId] = useState<string | null>(null);
  // Filing-id-prefixed expand toggles for "Why" excerpts.
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

  // Group suggestions by filing for sectioned rendering.
  const grouped = useMemo(() => {
    const groups = new Map<string, { title: string; rows: FillTagSuggestion[]; checks: TagScan['checks'] }>();
    for (const s of suggestions) {
      const g = groups.get(s.filingId);
      if (g) {
        g.rows.push(s);
      } else {
        groups.set(s.filingId, { title: s.filingTitle, rows: [s], checks: [] });
      }
    }
    const proposed = new Set(allSuggestions.map(rowKey));
    const titles = new Map(scan?.filings.map((f) => [f.filingId, f.filingTitle]));
    for (const c of scan?.checks ?? []) {
      if (proposed.has(`${c.filingId}::${c.tag}`)) continue; // shown as a proposal
      if ((tagFilter && c.tag !== tagFilter) || (statusFilter && c.status !== statusFilter)) continue;
      const g = groups.get(c.filingId);
      if (g) g.checks.push(c);
      else groups.set(c.filingId, { title: titles.get(c.filingId) ?? 'Case record', rows: [], checks: [c] });
    }
    const list = Array.from(groups.entries()).map(([filingId, v]) => ({ filingId, ...v }));
    if (!scan) return list;
    // Conflicts first, then proposals, then errors, then the rest.
    const rank = (g: (typeof list)[number]) =>
      g.rows.some(isConflict) || g.checks.some((c) => c.found) ? 0 : g.rows.length ? 1 : g.checks.some((c) => c.status === 'error') ? 2 : 3;
    for (const g of list) g.rows.sort((a, b) => Number(isConflict(b)) - Number(isConflict(a)));
    return list.sort((a, b) => rank(a) - rank(b));
  }, [suggestions, allSuggestions, scan, statusFilter, tagFilter]);

  const totalRows = suggestions.length;
  const filingCount = scan ? scan.filings.length : grouped.length;
  const selectedCount = accepted.size;
  // A conflict replaces a stored value, so the user must pick each one.
  const selectable = useMemo(() => suggestions.filter((s) => !isConflict(s) && !s.needsChoice), [suggestions]);
  const allSelected = selectable.length > 0 && selectable.every((s) => accepted.has(rowKey(s)));
  const someSelected = selectedCount > 0 && !allSelected;

  const toggleRow = useCallback((key: string) => {
    setAccepted((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const choosePerson = useCallback((key: string, choice: PersonChoice) => {
    setChoices((prev) => new Map(prev).set(key, choice));
    setAccepted((prev) => new Set(prev).add(key));
  }, []);

  const acceptAll = useCallback(() => {
    setAccepted(new Set(selectable.map(rowKey)));
  }, [selectable]);

  const acceptHighConfidence = useCallback(() => {
    setAccepted(
      new Set(selectable.filter((s) => s.confidence === 'high').map(rowKey)),
    );
  }, [selectable]);

  const clearAcceptance = useCallback(() => {
    setAccepted(new Set());
  }, []);

  // Bulk-delete every checked row. Parent strips them from `suggestions` (and
  // re-saves the persisted batch). We also clear the accepted set since those
  // keys no longer exist.
  const deleteSelected = useCallback(() => {
    if (!onDeleteSuggestions || accepted.size === 0) return;
    onDeleteSuggestions(Array.from(accepted));
    setAccepted(new Set());
  }, [accepted, onDeleteSuggestions]);

  // Per-row delete from a SuggestionGroup row.
  const deleteOne = useCallback(
    (key: string) => {
      if (!onDeleteSuggestions) return;
      onDeleteSuggestions([key]);
      setAccepted((prev) => {
        if (!prev.has(key)) return prev;
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    },
    [onDeleteSuggestions],
  );

  const toggleExpanded = useCallback((key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  // ── Apply selected suggestions ──────────────────────────────────────────
  const handleApply = useCallback(async () => {
    if (accepted.size === 0 || applying) return;
    setApplying(true);
    setApplyError(null);
    // Visibility: write a pending entry to the action log before the network
    // call so the user can see the click was registered even if the request
    // takes a while or the per-field server logs fail their filter check.
    void fetch('/api/admin/action-logs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        caseId,
        action: 'fill-haystack-tags',
        target: `Apply (${accepted.size} selected)`,
        status: 'pending',
        detail: JSON.stringify({
          step: 'apply-start',
          accepted: accepted.size,
          // Embed each accepted row's filingId so the filing-detail page's
          // log-filter ('"filingId":"<id>"' substring) picks it up.
          filingIds: Array.from(
            new Set(
              suggestions.filter((s) => accepted.has(rowKey(s))).map((s) => s.filingId),
            ),
          ),
        }),
        logType: 'tag-fill',
      }),
    }).catch(() => undefined);

    // Send the full suggestion payload so the server can commit without
    // re-running the LLM extractor. The dryRun already produced these values;
    // re-deriving them on apply would be slow, expensive, and non-deterministic
    // (silent drops when the LLM drifted on the second pass).
    const acceptList = suggestions
      .filter((s) => accepted.has(rowKey(s)))
      .map((s) => ({
        filingId: s.filingId,
        field: s.field,
        proposedValue: s.proposedValue,
        personSeed: s.personSeed,
        currentValue: s.currentValue,
      }));

    try {
      const res = await fetch(`/api/cases/${caseId}/fill-haystack-tags`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dryRun: false, accept: acceptList }),
      });
      if (!res.ok) {
        let msg = `Apply failed (HTTP ${res.status})`;
        try {
          const d = (await res.json()) as { error?: string };
          if (d?.error) msg = d.error;
        } catch {
          /* keep default */
        }
        setApplyError(msg);
        return;
      }
      const results = ((await res.json()) as FillTagsResponse).results ?? [];
      const saved = results.filter((r) => r.status === 'applied').map(rowKey);
      const failed = results.filter((r) => r.status !== 'applied');
      setNotSaved(new Map(failed.map((r) => [rowKey(r), NOT_SAVED[r.reason ?? 'save-failed']])));
      setAccepted(new Set());
      // A saved row must not come back from the stored batch.
      if (saved.length > 0 && onSavedRows) {
        const people = saved.flatMap((k): [string, string][] => {
          const choice = choices.get(k);
          return choice && 'id' in choice ? [[k, choice.name]] : [];
        });
        onSavedRows(saved, new Map(people));
      } else if (saved.length > 0) onDeleteSuggestions?.(saved);
      onApplied?.({ accepted: saved.length });
      // With a scan there is more to see than the rows just saved.
      if (failed.length === 0 && !scan) onClose();
    } catch (e) {
      setApplyError(e instanceof Error ? e.message : 'Network error');
    } finally {
      setApplying(false);
    }
  }, [accepted, applying, suggestions, choices, caseId, scan, onApplied, onClose, onDeleteSuggestions, onSavedRows]);

  // ── Load recent fills when the user switches to that view ──────────────
  const loadRecent = useCallback(async () => {
    setRecentLoading(true);
    setRecentError(null);
    try {
      const res = await fetch(
        `/api/admin/action-logs?caseId=${encodeURIComponent(caseId)}&logType=tag-fill&status=committed,reverted&limit=50`,
      );
      if (!res.ok) {
        setRecentError(`Failed to load (HTTP ${res.status})`);
        setRecent([]);
        return;
      }
      const data = (await res.json()) as {
        logs?: Array<{
          id: string;
          createdAt: string;
          status: string;
          detail: string | null;
          target?: string | null;
        }>;
      };
      const entries = (data.logs ?? [])
        .map(parseRecentFill)
        .filter((x): x is RecentFillEntry => x != null);
      setRecent(entries);
    } catch (e) {
      setRecentError(e instanceof Error ? e.message : 'Network error');
    } finally {
      setRecentLoading(false);
    }
  }, [caseId]);

  useEffect(() => {
    if (view === 'recent') void loadRecent();
  }, [view, loadRecent]);

  // ── Revert a single ActionLog entry ─────────────────────────────────────
  const handleRevert = useCallback(
    async (entry: RecentFillEntry) => {
      if (revertingId) return;
      if (entry.reverted) return;
      setRevertingId(entry.id);
      try {
        const res = await fetch(
          `/api/cases/${caseId}/fill-haystack-tags/revert`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ actionLogId: entry.id }),
          },
        );
        if (res.ok) {
          // Mark locally; the server has flipped reverted=true.
          setRecent((prev) =>
            prev.map((r) =>
              r.id === entry.id ? { ...r, reverted: true, status: 'reverted' } : r,
            ),
          );
          return;
        }
        // Treat "already_reverted" as a successful no-op so the UI converges.
        let errCode = '';
        try {
          const d = (await res.json()) as { error?: string };
          errCode = d?.error ?? '';
        } catch {
          /* ignore */
        }
        if (errCode === 'already_reverted') {
          setRecent((prev) =>
            prev.map((r) =>
              r.id === entry.id ? { ...r, reverted: true, status: 'reverted' } : r,
            ),
          );
          return;
        }
        // Other errors surface as inline status text on the row.
        setRecent((prev) =>
          prev.map((r) =>
            r.id === entry.id
              ? { ...r, status: `error: ${NOT_UNDONE[errCode] ?? (errCode || res.status)}` }
              : r,
          ),
        );
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'network error';
        setRecent((prev) =>
          prev.map((r) =>
            r.id === entry.id ? { ...r, status: `error: ${msg}` } : r,
          ),
        );
      } finally {
        setRevertingId(null);
      }
    },
    [caseId, revertingId],
  );

  // ── Render ──────────────────────────────────────────────────────────────
  return (
    <div
      className="fixed inset-y-0 right-0 z-50 w-full sm:w-[480px] bg-white border-l border-gray-200 shadow-xl flex flex-col"
      role="dialog"
      aria-label="Tag-fill review panel"
    >
      {/* Header */}
      <div className="border-b border-gray-200 px-4 py-3">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-semibold text-gray-900 flex-1 min-w-0 truncate">
            {view === 'suggestions'
              ? `${scan ? 'Tag check' : 'Tag-fill suggestions'} — ${filingCount} filing${filingCount === 1 ? '' : 's'}, ${totalRows} proposal${totalRows === 1 ? '' : 's'}`
              : 'Recent tag-fill changes'}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1 text-gray-400 hover:text-gray-700 transition-colors"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* View toggle */}
        <div className="mt-2 flex items-center gap-2">
          <div
            role="group"
            aria-label="Panel view"
            className="inline-flex shrink-0 rounded bg-gray-100 p-0.5"
          >
            <button
              type="button"
              onClick={() => setView('suggestions')}
              aria-pressed={view === 'suggestions'}
              className={`h-6 px-2.5 text-xs rounded whitespace-nowrap transition-colors ${
                view === 'suggestions'
                  ? 'bg-gray-800 text-white'
                  : 'text-gray-600 hover:bg-gray-200'
              }`}
            >
              Suggestions
            </button>
            <button
              type="button"
              onClick={() => setView('recent')}
              aria-pressed={view === 'recent'}
              className={`h-6 px-2.5 text-xs rounded whitespace-nowrap transition-colors ${
                view === 'recent'
                  ? 'bg-gray-800 text-white'
                  : 'text-gray-600 hover:bg-gray-200'
              }`}
              title="Open the recent applied tag-fills view to revert changes."
            >
              Recent changes
            </button>
          </div>
          {typeof scanned === 'number' && view === 'suggestions' && (
            <span className="ml-auto min-w-0 truncate text-[11px] text-gray-500">
              Scanned {scanned} filing{scanned === 1 ? '' : 's'}
            </span>
          )}
          {view === 'suggestions' && looking && (
            <span className="ml-auto flex min-w-0 items-center gap-2 text-[11px] text-gray-500">
              <span className="truncate">Looking: {looking.done} of {looking.total} filings</span>
              <button
                type="button"
                onClick={onCancelLook}
                aria-label="Cancel the search"
                title="Stop after this filing. Rows already found stay."
                className="h-6 shrink-0 px-2 text-xs text-gray-700 rounded border border-gray-200 hover:bg-gray-50 transition-colors"
              >
                Stop
              </button>
            </span>
          )}
          {view === 'suggestions' && !looking && openTags > 0 && (
            <button
              type="button"
              onClick={onLookForOpen}
              title="Ask the AI model for the empty tags, one filing at a time. Nothing is saved until you apply it."
              className="ml-auto h-6 min-w-0 truncate px-2 text-xs text-indigo-700 rounded border border-indigo-300 hover:bg-indigo-50 transition-colors"
            >
              Look for {openTags} open tag{openTags === 1 ? '' : 's'}
            </button>
          )}
        </div>

        {/* Selection controls (left) + delete (right) */}
        {view === 'suggestions' && totalRows > 0 && (
          <div className="mt-2 flex items-center gap-2">
            <label
              className="flex min-w-0 items-center gap-1.5 text-xs text-gray-700 cursor-pointer"
              title={
                allSelected
                  ? 'Deselect every checked row (does not dismiss the panel)'
                  : 'Select every row, except those that would replace a stored value'
              }
            >
              <input
                type="checkbox"
                // `indeterminate` is a DOM property with no React prop. The inline
                // ref runs on every render, so it survives a switch of views.
                ref={(el) => {
                  if (el) el.indeterminate = someSelected;
                }}
                checked={allSelected}
                onChange={allSelected || selectable.length === 0 ? clearAcceptance : acceptAll}
                aria-label={`Select all suggestions, ${selectedCount} of ${totalRows} selected`}
                className="h-3.5 w-3.5 shrink-0 rounded text-indigo-600"
              />
              {/* The word goes on a narrow panel so the count is never cut. */}
              <span className="whitespace-nowrap">
                {selectedCount} of {totalRows}
                <span className="max-[400px]:hidden"> selected</span>
              </span>
            </label>
            <button
              type="button"
              onClick={acceptHighConfidence}
              title="Select only high-confidence rows"
              className="h-7 shrink-0 px-2 text-xs text-gray-700 whitespace-nowrap rounded border border-gray-200 hover:bg-gray-50 transition-colors"
            >
              High confidence only
            </button>
            {onDeleteSuggestions && (
              <button
                type="button"
                onClick={deleteSelected}
                disabled={selectedCount === 0}
                aria-label="Delete selected suggestions"
                title="Remove every checked suggestion from this batch (the panel stays open). The batch is also re-saved so re-opening won't bring them back."
                className="ml-auto h-7 shrink-0 px-2 text-xs text-red-700 rounded border border-red-200 hover:bg-red-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                Delete
              </button>
            )}
          </div>
        )}

        {scan && view === 'suggestions' && (
          <div className="mt-2 flex items-center gap-2 text-xs text-gray-700">
            <select
              aria-label="Status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as TagStatus | '')}
              className="h-7 min-w-0 flex-1 rounded border border-gray-200 bg-white px-1.5"
            >
              <option value="">All statuses</option>
              {STATUS_ORDER.map((s) => (
                <option key={s} value={s}>{STATUS_LABEL[s]}</option>
              ))}
            </select>
            <select
              aria-label="Tag"
              value={tagFilter}
              onChange={(e) => setTagFilter(e.target.value)}
              className="h-7 min-w-0 flex-1 rounded border border-gray-200 bg-white px-1.5"
            >
              <option value="">All tags</option>
              {[...new Set(scan.checks.map((c) => c.tag))].sort().map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
          </div>
        )}

        {note && view === 'suggestions' && (
          <p className="mt-2 text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1">
            {note}
          </p>
        )}
      </div>

      {/* Body */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        {view === 'suggestions' ? (
          totalRows === 0 && !scan ? (
            <div className="p-4 text-sm text-gray-500">
              No suggestions to review.
            </div>
          ) : (
            <div className="divide-y divide-gray-100">
              {scan && <ScanSummary scan={scan} />}
              {scan && allSuggestions.length === 0 && (
                <p className="px-3 py-2 text-xs text-gray-700">
                  Nothing to propose.{openTags > 0 && ' The AI model has not looked for the open tags yet.'}
                </p>
              )}
              {filtered && grouped.length === 0 && (
                <p className="px-3 py-2 text-xs text-gray-500">No tags match these filters.</p>
              )}
              {grouped.map((g) => (
                <SuggestionGroup
                  key={g.filingId}
                  caseId={caseId}
                  title={g.title}
                  rows={g.rows}
                  checks={g.checks}
                  unfold={filtered}
                  accepted={accepted}
                  expanded={expanded}
                  notSaved={notSaved}
                  onToggleRow={toggleRow}
                  onChoosePerson={choosePerson}
                  onToggleExpanded={toggleExpanded}
                  onDeleteRow={onDeleteSuggestions ? deleteOne : undefined}
                />
              ))}
            </div>
          )
        ) : (
          <RecentView
            entries={recent}
            loading={recentLoading}
            error={recentError}
            revertingId={revertingId}
            onRevert={handleRevert}
          />
        )}
      </div>

      {/* Footer */}
      {view === 'suggestions' && (
        <div className="border-t border-gray-200 px-4 py-3 flex items-center gap-2">
          {applyError && (
            <span
              className="min-w-0 text-[11px] text-red-700 truncate"
              title={applyError}
            >
              {applyError}
            </span>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-7 px-2.5 text-xs text-gray-700 rounded border border-gray-200 hover:bg-gray-50 transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleApply}
              disabled={accepted.size === 0 || applying}
              className="h-7 px-2.5 text-xs font-medium text-white bg-indigo-600 rounded hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {applying ? 'Applying…' : `Apply ${accepted.size} accepted`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// SuggestionGroup — one filing's worth of rows.
// ────────────────────────────────────────────────────────────────────────────

interface SuggestionGroupProps {
  caseId: string;
  title: string;
  rows: FillTagSuggestion[];
  /** The tags of this filing with no proposal. */
  checks: TagScan['checks'];
  /** Show them all, with nothing folded. */
  unfold: boolean;
  accepted: Set<string>;
  expanded: Set<string>;
  notSaved: Map<string, string>;
  onToggleRow(key: string): void;
  onChoosePerson(key: string, choice: PersonChoice): void;
  onToggleExpanded(key: string): void;
  onDeleteRow?(key: string): void;
}

function SuggestionGroup({
  caseId,
  title,
  rows,
  checks,
  unfold,
  accepted,
  expanded,
  notSaved,
  onToggleRow,
  onChoosePerson,
  onToggleExpanded,
  onDeleteRow,
}: SuggestionGroupProps) {
  return (
    <div className="px-3 py-2" role="group" aria-label={title}>
      <div className="text-[11px] font-semibold uppercase tracking-wider text-gray-500 mb-1.5 truncate" title={title}>
        {title}
      </div>
      <div className="space-y-1.5">
        {rows.map((row) => {
          const key = rowKey(row);
          const checked = accepted.has(key);
          const isExpanded = expanded.has(key);
          const excerpt = row.sourceExcerpt ?? '';
          const truncated = excerpt.length > 240 ? excerpt.slice(0, 240) + '…' : excerpt;
          return (
            <div
              key={key}
              className={`border rounded-md px-2 py-1.5 text-xs ${
                checked ? 'border-indigo-200 bg-indigo-50/40' : 'border-gray-200 bg-white'
              }`}
            >
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={row.needsChoice}
                  title={row.needsChoice ? 'Choose the person first' : undefined}
                  onChange={() => onToggleRow(key)}
                  className="h-3.5 w-3.5 rounded text-indigo-600"
                  aria-label={`Accept ${row.field} for ${title}`}
                />
                <span className="font-mono text-[12px] text-gray-800 truncate" title={row.field}>
                  {row.field}
                </span>
                <FieldInfoBubble field={row.field} />
                {isConflict(row) && (
                  <span
                    title="The filing has another value. Check this box only if the new value is right."
                    className="px-1.5 py-0.5 rounded border border-red-200 bg-red-50 text-[10px] font-medium uppercase tracking-wider text-red-700"
                  >
                    conflict
                  </span>
                )}
                <span
                  className={`ml-auto px-1.5 py-0.5 rounded border text-[10px] font-medium uppercase tracking-wider ${confidencePill(row.confidence)}`}
                >
                  {row.confidence}
                </span>
                {onDeleteRow && (
                  <button
                    type="button"
                    onClick={() => onDeleteRow(key)}
                    title="Remove this suggestion from the batch"
                    aria-label={`Delete ${row.field} suggestion for ${title}`}
                    className="p-0.5 text-gray-300 hover:text-red-600 transition-colors"
                  >
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                )}
              </div>
              <div className="mt-1 flex items-center gap-1 text-[12px]">
                <span className="text-gray-500 line-clamp-1" title={String(formatValue(row.currentValue))}>
                  {formatValue(row.currentValue)}
                </span>
                <svg className="w-3 h-3 text-gray-400 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 8l4 4m0 0l-4 4m4-4H3" />
                </svg>
                <span className="text-gray-900 font-medium truncate" title={String(formatValue(row.proposedValue, row.proposedDisplay, row.personSeed, row.needsChoice))}>
                  {formatValue(row.proposedValue, row.proposedDisplay, row.personSeed, row.needsChoice)}
                </span>
                {isRef(row.proposedValue) && (
                  <span className="font-mono text-[10px] text-gray-400 truncate" title={row.proposedValue.val}>
                    @{shortRefId(row.proposedValue.val ?? '')}
                  </span>
                )}
              </div>
              {row.personSeed && (
                <PersonChoices caseId={caseId} seed={row.personSeed} onChoose={(choice) => onChoosePerson(key, choice)} />
              )}
              {notSaved.has(key) && (
                <p role="alert" className="mt-1 text-[11px] text-red-700">{notSaved.get(key)}</p>
              )}
              {excerpt && (
                <div className="mt-1">
                  <button
                    type="button"
                    onClick={() => onToggleExpanded(key)}
                    className="text-[11px] text-gray-500 hover:text-gray-800 underline-offset-2 hover:underline"
                  >
                    {isExpanded ? 'Hide why' : 'Why'}
                  </button>
                  {isExpanded && (
                    <div className="mt-1 text-[11px] text-gray-700 bg-gray-50 border border-gray-200 rounded px-2 py-1 whitespace-pre-wrap">
                      {excerpt}
                    </div>
                  )}
                  {!isExpanded && (
                    <div className="text-[11px] text-gray-500 line-clamp-1" title={excerpt}>
                      {truncated}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <TagCheckList checks={checks} unfold={unfold} formatValue={formatValue} />
    </div>
  );
}

/** Use a match, pick another person, or create a new one. */
function PersonChoices({ caseId, seed, onChoose }: {
  caseId: string;
  seed: NonNullable<FillTagSuggestion['personSeed']>;
  onChoose(choice: PersonChoice): void;
}) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const button = 'px-1.5 py-0.5 rounded border border-gray-200 text-[11px] text-gray-700 hover:bg-gray-50';
  const choose = (choice: { id: string; name: string } | { create: true }) =>
    onChoose({ seedName: seed.name, ...choice });
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      {(seed.matches ?? []).map((m) => (
        <button key={m.id} type="button" className={button} onClick={() => choose({ id: m.id, name: m.displayName })}>
          Use {m.displayName}
        </button>
      ))}
      <button type="button" className={button} onClick={(e) => setAnchor(e.currentTarget.getBoundingClientRect())}>
        Pick another
      </button>
      <button type="button" className={button} onClick={() => choose({ create: true })}>
        Create new
      </button>
      {anchor && (
        <RefPicker
          refTarget="person"
          caseId={caseId}
          value={null}
          onChange={(next, name) => {
            if (typeof next === 'string') choose({ id: next.replace(/^@/, ''), name: name ?? next });
            setAnchor(null);
          }}
          onClose={() => setAnchor(null)}
          anchorRect={anchor}
        />
      )}
    </div>
  );
}

function ScanSummary({ scan }: { scan: TagScan }) {
  const withErrors = new Set(scan.checks.filter((c) => c.status === 'error').map((c) => c.filingId));
  for (const f of scan.filings) if (f.text === 'error') withErrors.add(f.filingId);
  const count = (text: string) => scan.filings.filter((f) => f.text === text).length;
  const read = count('read');
  return (
    <div className="px-3 py-2 text-[11px] text-gray-500">
      <p>{read} filing{read === 1 ? '' : 's'} read, {count('no-text')} with no text, {withErrors.size} with errors</p>
      <p>{scan.checks.length} tags: {countStatuses(scan.checks)}</p>
    </div>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// Inline info bubble — lightweight fallback since TagInfoPopover binds to
// TagSpec rather than field metadata. Uses the native `title` attribute so
// hover surfaces the description without extra portal/positioning code.
// ────────────────────────────────────────────────────────────────────────────

const FIELD_DESCRIPTIONS: Record<string, string> = {
  filedOn: 'Date the filing was stamped received by the court clerk.',
  authoredBy: 'Filed by: the person who signed or submitted this filing.',
  receivedOn: 'Date the case-management system ingested or received the filing.',
  judgeRef: 'Reference to the judge associated with this filing.',
  movantRef: 'Reference to the party making the motion or request.',
  respondentRef: 'Reference to the responding party.',
  reporterRef: 'Reference to the court reporter (for hearing transcripts).',
  fileRef: 'Reference to the underlying File/Document row for this filing.',
};

function FieldInfoBubble({ field }: { field: HaystackTagField | string }) {
  const desc = FIELD_DESCRIPTIONS[field] ?? `Field "${field}"`;
  return (
    <span
      role="img"
      aria-label={`Info about ${field}`}
      title={desc}
      className="inline-flex items-center justify-center w-3.5 h-3.5 rounded-full border border-gray-300 text-[9px] text-gray-500 hover:text-gray-800 hover:border-gray-500 cursor-help select-none"
    >
      ?
    </span>
  );
}

// ────────────────────────────────────────────────────────────────────────────
// RecentView — recent applied tag-fills with revert buttons.
// ────────────────────────────────────────────────────────────────────────────

interface RecentViewProps {
  entries: RecentFillEntry[];
  loading: boolean;
  error: string | null;
  revertingId: string | null;
  onRevert(entry: RecentFillEntry): void;
}

function RecentView({ entries, loading, error, revertingId, onRevert }: RecentViewProps) {
  if (loading) {
    return <div className="p-4 text-sm text-gray-500">Loading recent fills…</div>;
  }
  if (error) {
    return <div className="p-4 text-sm text-red-600">{error}</div>;
  }
  if (entries.length === 0) {
    return (
      <div className="p-4 text-sm text-gray-500">
        No recent tag-fill changes for this case.
      </div>
    );
  }
  return (
    <ul className="divide-y divide-gray-100">
      {entries.map((entry) => {
        const isReverting = revertingId === entry.id;
        return (
          <li key={entry.id} className="px-3 py-2 text-xs">
            <div className="flex items-center gap-2">
              <span className="text-[10px] text-gray-400 font-mono">
                {new Date(entry.createdAt).toLocaleString()}
              </span>
              <span
                className={`ml-auto px-1.5 py-0.5 rounded border text-[10px] uppercase tracking-wider ${
                  entry.reverted
                    ? 'bg-gray-100 text-gray-500 border-gray-200'
                    : entry.status === 'failed'
                      ? 'bg-red-50 text-red-700 border-red-200'
                      : entry.status === 'skipped'
                        ? 'bg-amber-50 text-amber-700 border-amber-200'
                        : 'bg-green-50 text-green-700 border-green-200'
                }`}
                title={entry.status}
              >
                {entry.reverted
                  ? 'reverted'
                  : entry.status === 'failed'
                    ? 'failed'
                    : entry.status === 'skipped'
                      ? 'skipped'
                      : 'applied'}
              </span>
            </div>
            <div className="mt-1 text-gray-800 truncate" title={entry.filingTitle}>
              {entry.filingTitle || '(unknown filing)'}
              <span className="ml-1 text-gray-400">·</span>
              <span className="ml-1 font-mono text-[11px] text-gray-700">{entry.field}</span>
            </div>
            <div className="mt-1 flex items-center gap-1 text-[12px]">
              <span className="text-gray-500 truncate" title={String(formatValue(entry.beforeValue))}>
                {formatValue(entry.beforeValue)}
              </span>
              <svg className="w-3 h-3 text-gray-400 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 8l4 4m0 0l-4 4m4-4H3" />
              </svg>
              <span className="text-gray-900 truncate" title={String(formatValue(entry.afterValue))}>
                {formatValue(entry.afterValue)}
              </span>
              {(() => {
                const notCommitted =
                  entry.status === 'failed' || entry.status === 'skipped';
                const disabled = entry.reverted || isReverting || notCommitted;
                const title = notCommitted
                  ? 'No change was committed — nothing to revert'
                  : entry.reverted
                    ? 'Already reverted'
                    : 'Restore the previous value';
                return (
                  <button
                    type="button"
                    onClick={() => onRevert(entry)}
                    disabled={disabled}
                    className="ml-auto h-6 px-2 text-[11px] text-gray-700 rounded border border-gray-200 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                    title={title}
                  >
                    {isReverting ? 'Reverting…' : entry.reverted ? 'Reverted' : 'Revert'}
                  </button>
                );
              })()}
            </div>
            {entry.status?.startsWith('error:') && (
              <div className="mt-1 text-[11px] text-red-600">{entry.status}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
