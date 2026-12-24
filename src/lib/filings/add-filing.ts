/**
 * Add a file to a case as a filing, in three steps: create the filing, parse
 * the file, save the tags. The progress goes back to the caller, so a retry
 * starts at the step that failed and never makes a second filing.
 */
export interface NewFiling {
  filingType: string;
  title: string;
  volumeNumber: number | null;
  isSupplemental: boolean;
  supplementalOrder: number | null;
}

export interface AddFilingInput {
  filing: NewFiling;
  /** Only the fields the user filled in. */
  tags: Record<string, string>;
}

export interface AddFilingProgress {
  filingId?: string;
  /** What the filing holds now, to see whether the user changed it since. */
  saved?: NewFiling;
  documentId?: string;
}

export interface AddFilingCalls {
  createFiling(filing: NewFiling): Promise<string>;
  updateFiling(id: string, filing: NewFiling): Promise<void>;
  /** Returns the document id. */
  parseFile(filingId: string): Promise<string>;
  saveTags(filingId: string, filingType: string, tags: Record<string, string>): Promise<void>;
}

export type AddFilingStep = 'filing' | 'parse' | 'tags';

export type AddFilingResult =
  | { ok: true; progress: AddFilingProgress }
  | { ok: false; step: AddFilingStep; error: string; progress: AddFilingProgress };

export async function addFiling(
  input: AddFilingInput,
  from: AddFilingProgress,
  calls: AddFilingCalls,
): Promise<AddFilingResult> {
  const { filing, tags } = input;
  const progress = { ...from };
  let step: AddFilingStep = 'filing';
  try {
    if (!progress.filingId) {
      progress.filingId = await calls.createFiling(filing);
    } else if (JSON.stringify(progress.saved) !== JSON.stringify(filing)) {
      await calls.updateFiling(progress.filingId, filing);
    }
    progress.saved = filing;

    step = 'parse';
    progress.documentId ??= await calls.parseFile(progress.filingId);

    step = 'tags';
    if (Object.keys(tags).length > 0) {
      await calls.saveTags(progress.filingId, filing.filingType, tags);
    }
    return { ok: true, progress };
  } catch (err) {
    return { ok: false, step, error: err instanceof Error ? err.message : String(err), progress };
  }
}
