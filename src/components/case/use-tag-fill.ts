'use client';

/**
 * Tag-fill for the case page: run the extractor, keep the proposals for the
 * review panel, and store them so the user can finish the review later.
 * Nothing here saves a tag. The panel does that, one accepted row at a time.
 */
import { useCallback, useEffect, useState } from 'react';
import type { FillTagSuggestion, FillTagsResponse } from '@/app/api/cases/[id]/fill-haystack-tags/route';
import { persistActionLog } from '@/lib/action-log';

/** The filing page reads and writes the same key. */
export const tagFillStorageKey = (caseId: string) => `case-management.tagFillSuggestions.${caseId}`;

interface SavedBatch {
  suggestions: FillTagSuggestion[];
  scanned?: number;
  savedAt: string;
}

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
  /** null = the panel is closed. */
  const [suggestions, setSuggestions] = useState<FillTagSuggestion[] | null>(null);
  const [scanned, setScanned] = useState<number | undefined>(undefined);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  /** Filings whose own button is at work. */
  const [busyFilings, setBusyFilings] = useState<Set<string>>(new Set());

  useEffect(() => {
    setSavedAt(caseId ? readSaved(caseId)?.savedAt ?? null : null);
  }, [caseId]);

  // Store the current rows whenever they change.
  useEffect(() => {
    if (!caseId || !suggestions || suggestions.length === 0) return;
    const now = new Date().toISOString();
    try {
      localStorage.setItem(tagFillStorageKey(caseId), JSON.stringify({ suggestions, scanned, savedAt: now }));
      setSavedAt(now);
    } catch { /* localStorage quota or disabled */ }
  }, [caseId, suggestions, scanned]);

  const dryRun = useCallback(async (filingId: string): Promise<FillTagSuggestion[]> => {
    const res = await fetch(`/api/cases/${caseId}/fill-haystack-tags`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filingIds: [filingId], dryRun: true }),
    });
    if (!res.ok) throw new Error(`suggest HTTP ${res.status}`);
    const data = await res.json() as FillTagsResponse;
    return Array.isArray(data?.suggestions) ? data.suggestions : [];
  }, [caseId]);

  const fillCase = async () => {
    if (!caseId || running) return;
    setRunning(true);
    // One filing at a time, so the user sees proposals as they arrive instead
    // of waiting 3+ minutes for the full batch.
    const total = filings.length;
    const logId = addLog('Tag-fill', `0/${total} processed`);
    setSuggestions([]);
    setScanned(total);
    let acc: FillTagSuggestion[] = [];
    let errorCount = 0;
    try {
      for (const [i, filing] of filings.entries()) {
        patchLog(logId, { file: `${i + 1}/${total} — ${(filing.title || filing.id.slice(0, 8)).slice(0, 40)}` });
        try {
          const list = await dryRun(filing.id);
          if (list.length) {
            acc = [...acc, ...list];
            setSuggestions(acc);
          }
        } catch {
          errorCount++;
        }
      }
      updateLog(
        logId,
        errorCount === 0 || acc.length > 0 ? 'success' : 'error',
        `${total} processed, ${acc.length} suggestions${errorCount ? `, ${errorCount} errors` : ''}`,
      );
    } finally { setRunning(false); }
  };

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
      const list = await dryRun(filingId);
      if (list.length === 0) {
        record('success', 'No suggestions returned for this filing');
        patchLog(logId, { status: 'success', file: 'no suggestions' });
        return;
      }
      setSuggestions((prev) => {
        const before = prev ?? readSaved(caseId)?.suggestions ?? [];
        return [...before.filter((s) => s.filingId !== filingId), ...list];
      });
      setScanned(undefined); // the rows can come from more than one run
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

  /** Open the last stored batch again, with no model call. */
  const showSaved = () => {
    const batch = caseId ? readSaved(caseId) : null;
    if (!batch) return;
    setSuggestions(batch.suggestions);
    setScanned(batch.scanned);
  };

  const close = () => {
    setSuggestions(null);
    setScanned(undefined);
  };

  /** `keys` are `filingId::field`. */
  const deleteSuggestions = (keys: string[]) => {
    if (!caseId || !suggestions) return;
    const dropped = new Set(keys);
    const keep = (s: FillTagSuggestion) => !dropped.has(`${s.filingId}::${s.field}`);
    setSuggestions((prev) => prev?.filter(keep) ?? prev);
    if (!suggestions.some(keep)) {
      // Or "Show suggestions" would bring the deleted rows back.
      try { localStorage.removeItem(tagFillStorageKey(caseId)); } catch { /* disabled */ }
      setSavedAt(null);
    }
  };

  return {
    suggestions, scanned, running, busyFilings,
    hasSaved: savedAt !== null, savedAt,
    fillCase, fillFiling, showSaved, close, deleteSuggestions,
  };
}
