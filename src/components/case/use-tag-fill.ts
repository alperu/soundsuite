'use client';

/**
 * Tag-fill for the case page. `fillCase` checks every tag with the rules only.
 * `lookForOpen` then asks the model for the tags that are still open. The
 * proposals are stored, so the user can finish the review later.
 * Nothing here saves a tag. The panel does that, one accepted row at a time.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FillTagSuggestion, FillTagsResponse, ScannedFiling } from '@/app/api/cases/[id]/fill-haystack-tags/route';
import { persistActionLog } from '@/lib/action-log';
import type { TagCheck, TagReason } from '@/lib/tag-fill/tag-checks';

/** The filing page reads and writes the same key. */
export const tagFillStorageKey = (caseId: string) => `case-management.tagFillSuggestions.${caseId}`;

interface SavedBatch {
  suggestions: FillTagSuggestion[];
  savedAt: string;
}

export interface TagScan {
  checks: TagCheck[];
  filings: ScannedFiling[];
}

const rowKey = (s: { filingId: string; field: string }) => `${s.filingId}::${s.field}`;
const checkKey = (c: TagCheck) => `${c.filingId}::${c.tag}`;

const isEmpty = (v: unknown) => v == null || v === '';

/** Empty, and the model has not answered yet. */
const isOpen = (c: TagCheck) =>
  isEmpty(c.currentValue) &&
  (c.reason === 'not-asked' || c.reason === 'model-failed' || c.reason === 'request-failed');

function readSaved(caseId: string): SavedBatch | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(tagFillStorageKey(caseId)) ?? 'null') as SavedBatch | null;
    return Array.isArray(parsed?.suggestions) && parsed.suggestions.length > 0 ? parsed : null;
  } catch {
    return null; // corrupt or disabled storage
  }
}

export interface UseTagFillOptions {
  caseId: string | undefined;
  filings: { id: string; title: string }[];
  addLog(action: string, file: string): string;
  updateLog(id: string, status: 'success' | 'error', detail?: string): void;
  /** Change a log line on screen only. */
  patchLog(id: string, patch: { status?: 'success' | 'error'; file?: string }): void;
}

export function useTagFill({ caseId, filings, addLog, updateLog, patchLog }: UseTagFillOptions) {
  /** null = nothing loaded. The rows stay here while the panel is closed. */
  const [suggestions, setSuggestions] = useState<FillTagSuggestion[] | null>(null);
  const [scan, setScan] = useState<TagScan | null>(null);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<string | undefined>(undefined);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [looking, setLooking] = useState<{ done: number; total: number } | null>(null);
  const lookRun = useRef<AbortController | null>(null);
  const running = checking || looking !== null;
  /** Filings whose own button is at work. */
  const [busyFilings, setBusyFilings] = useState<Set<string>>(new Set());

  useEffect(() => {
    setSavedAt(caseId ? readSaved(caseId)?.savedAt ?? null : null);
  }, [caseId]);

  // Store the current rows whenever they change. With none left, clear the
  // store, or "Show suggestions" would bring old rows back.
  useEffect(() => {
    if (!caseId || !suggestions) return;
    const now = new Date().toISOString();
    try {
      if (suggestions.length === 0) {
        localStorage.removeItem(tagFillStorageKey(caseId));
        setSavedAt(null);
      } else {
        localStorage.setItem(tagFillStorageKey(caseId), JSON.stringify({ suggestions, savedAt: now }));
        setSavedAt(now);
      }
    } catch { /* localStorage quota or disabled */ }
  }, [caseId, suggestions]);

  // A run that nobody can see any more must not go on calling the model.
  useEffect(() => () => lookRun.current?.abort(), []);

  const dryRun = useCallback(async (body: object, signal?: AbortSignal): Promise<FillTagsResponse> => {
    const res = await fetch(`/api/cases/${caseId}/fill-haystack-tags`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) {
      const { error } = await res.json().catch(() => ({})) as { error?: string };
      throw new Error(error ?? `suggest HTTP ${res.status}`);
    }
    const data = await res.json() as FillTagsResponse;
    return { ...data, suggestions: data.suggestions ?? [], checks: data.checks ?? [], filings: data.filings ?? [] };
  }, [caseId]);

  /** Put new checks in the place of the old ones for the same tag. */
  const mergeChecks = (next: TagCheck[]) => {
    const byKey = new Map(next.map((c) => [checkKey(c), c]));
    setScan((prev) => prev && { ...prev, checks: prev.checks.map((c) => byKey.get(checkKey(c)) ?? c) });
  };

  /** Check every tag of the case with the rules. One request, no model, no log row. */
  const fillCase = async () => {
    if (!caseId || running) return;
    setChecking(true);
    setNote(undefined);
    const logId = addLog('Tag check', `${filings.length} filings`);
    try {
      const data = await dryRun({ rulesOnly: true });
      const byRule = new Set(data.suggestions.map(rowKey));
      const checks = new Map((data.checks ?? []).map((c) => [checkKey(c), c]));
      // Keep a stored proposal of the model if the rules did not settle the tag
      // and nobody has filled or cleared the tag since.
      const kept = (suggestions ?? readSaved(caseId)?.suggestions ?? []).filter((s) => {
        const check = checks.get(rowKey(s));
        return !byRule.has(rowKey(s)) && check?.reason === 'not-asked' && isEmpty(check.currentValue) === isEmpty(s.currentValue);
      });
      for (const s of kept) {
        const check = checks.get(rowKey(s))!;
        checks.set(rowKey(s), { ...check, status: isEmpty(s.currentValue) ? 'proposed' : 'conflict', reason: 'found' });
      }
      const rows = [...data.suggestions, ...kept];
      setSuggestions(rows);
      setScan({ checks: [...checks.values()], filings: data.filings ?? [] });
      setOpen(true);
      patchLog(logId, { status: 'success', file: `${data.filings?.length ?? 0} filings, ${rows.length} to review` });
    } catch (err) {
      patchLog(logId, { status: 'error', file: (err instanceof Error ? err.message : String(err)).slice(0, 60) });
    } finally { setChecking(false); }
  };

  const openChecks = scan?.checks.filter(isOpen) ?? [];

  /** Ask the model for the open tags, one filing at a time. */
  const lookForOpen = async () => {
    if (!caseId || running || openChecks.length === 0) return;
    const byFiling = new Map<string, TagCheck[]>();
    for (const c of openChecks) byFiling.set(c.filingId, [...(byFiling.get(c.filingId) ?? []), c]);
    const total = byFiling.size;
    const run = new AbortController();
    lookRun.current = run;
    setNote(undefined);
    const logId = addLog('Tag-fill', `0/${total} filings`);
    let done = 0;
    let found = 0;
    let errors = 0;
    for (const [filingId, open] of byFiling) {
      setLooking({ done: done + 1, total });
      patchLog(logId, { file: `${done + 1}/${total} filings` });
      try {
        const data = await dryRun({ filingIds: [filingId], fields: open.map((c) => c.tag), dryRun: true }, run.signal);
        if (run.signal.aborted) break;
        // Change only the rows of this answer, so a row that the user deleted stays deleted.
        const asked = new Set(open.map((c) => c.tag));
        const fresh = new Set(data.suggestions.map(rowKey));
        setSuggestions((prev) => [...(prev ?? []).filter((s) => !fresh.has(rowKey(s))), ...data.suggestions]);
        const answers = (data.checks ?? []).filter((c) => asked.has(c.tag));
        mergeChecks(answers);
        found += data.suggestions.length;
        if (answers.some((c) => c.status === 'error')) errors++;
      } catch (err) {
        if (run.signal.aborted) break;
        errors++;
        if (err instanceof Error && err.message.startsWith('ai_not_configured')) {
          setNote('No AI model is set up. Choose one in the AI services settings, then look again.');
          break;
        }
        mergeChecks(open.map((c) => ({ ...c, status: 'error', reason: 'request-failed' })));
      }
      done++;
    }
    setLooking(null);
    updateLog(
      logId,
      errors ? 'error' : 'success',
      `${run.signal.aborted ? 'cancelled: ' : ''}${done} of ${total} filings, ${found} to review${errors ? `, ${errors} errors` : ''}`,
    );
  };

  const cancelLook = () => lookRun.current?.abort();

  /**
   * One filing, from its own button. Shows the proposals in the review panel,
   * beside those of other filings, as the filing page does. Saves no tag.
   */
  const fillFiling = async (filingId: string, filingTitle: string) => {
    if (!caseId || busyFilings.has(filingId)) return;
    setBusyFilings((prev) => new Set(prev).add(filingId));
    const logId = addLog('Tag-fill (filing)', filingTitle.slice(0, 40));
    const record = (status: string, detail: string) =>
      persistActionLog({ caseId, action: 'fill-haystack-tags', target: filingTitle, status, detail, logType: 'tag-fill' });
    try {
      const { suggestions: list, checks = [] } = await dryRun({ filingIds: [filingId], dryRun: true });
      // With no new rows, the old rows of this filing stay, and so do their checks.
      const old = new Set(list.length ? [] : suggestions?.map(rowKey));
      mergeChecks(checks.filter((c) => !old.has(checkKey(c))));
      if (list.length === 0) {
        record('success', 'No suggestions returned for this filing');
        patchLog(logId, { status: 'success', file: 'no suggestions' });
        return;
      }
      setSuggestions((prev) => {
        const before = prev ?? readSaved(caseId)?.suggestions ?? [];
        return [...before.filter((s) => s.filingId !== filingId), ...list];
      });
      setOpen(true);
      record('success', `Found ${list.length} suggestion(s) to review`);
      patchLog(logId, { status: 'success', file: `${list.length} to review` });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      record('error', msg);
      patchLog(logId, { status: 'error', file: msg.slice(0, 60) });
    } finally {
      setBusyFilings((prev) => {
        const next = new Set(prev);
        next.delete(filingId);
        return next;
      });
    }
  };

  /** Open the last rows again, with no model call. */
  const showSaved = () => {
    const rows = suggestions ?? (caseId ? readSaved(caseId)?.suggestions : null);
    if (!rows) return;
    setSuggestions(rows);
    setOpen(true);
  };

  const close = () => setOpen(false);

  /** Drop proposals, and say in the check list what became of each tag. */
  const drop = (keys: string[], reason: TagReason & ('saved' | 'dismissed'), people?: Map<string, string>) => {
    const dropped = new Set(keys);
    const gone = (suggestions ?? []).filter((s) => dropped.has(rowKey(s)));
    setSuggestions((prev) => prev?.filter((s) => !dropped.has(rowKey(s))) ?? prev);
    setScan((prev) => prev && {
      ...prev,
      checks: prev.checks.map((c) => {
        const s = gone.find((g) => g.filingId === c.filingId && g.field === c.tag);
        if (!s) return c;
        const currentValue = reason === 'saved'
          ? people?.get(rowKey(s)) ?? s.proposedValue ?? s.personSeed?.name
          : c.currentValue;
        return { ...c, currentValue, reason, status: isEmpty(currentValue) ? 'missing' : 'set' };
      }),
    });
  };

  /** `keys` are `filingId::field`. */
  const deleteSuggestions = (keys: string[]) => drop(keys, 'dismissed');
  const markSaved = (keys: string[], people?: Map<string, string>) => drop(keys, 'saved', people);

  return {
    /** null = the panel is closed. */
    suggestions: open && (scan || suggestions?.length) ? suggestions : null,
    scan: scan ?? undefined,
    note, openTags: openChecks.length, looking, checking, running, busyFilings,
    hasSaved: savedAt !== null || scan !== null, savedAt,
    lookForOpen, cancelLook, markSaved,
    fillCase, fillFiling, showSaved, close, deleteSuggestions,
  };
}
