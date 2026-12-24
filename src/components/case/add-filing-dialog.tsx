'use client';

/**
 * "Add New Filing" / "Add to Existing Filing". The page mounts one per file, so
 * a late detection answer for another file has nowhere to land.
 */
import { useEffect, useRef, useState } from 'react';
import { classifyFilingEntityKind } from '@/lib/filings/classify-entity-kind';
import { addFiling, type AddFilingProgress, type AddFilingStep, type NewFiling } from '@/lib/filings/add-filing';
import { commit as hsCommit, gridHasError } from '@/lib/haystack-client';
import { RefPicker } from './ref-picker';

export interface AddFilingDialogProps {
  caseId: string;
  filePath: string;
  filingTypes: string[];
  filings: { id: string; filingType: string; title: string }[];
  /** True: a new filing, with detection. False: pick an existing filing. */
  startWithNew: boolean;
  onClose(): void;
  onAdded(documentId: string): void;
  /** The filing list changed. Also called when a later step failed. */
  onFilingsChanged(): void;
  addLog(action: string, file: string): string;
  updateLog(id: string, status: 'success' | 'error', detail?: string): void;
}

interface Person {
  id: string;
  name: string;
}

const isRecord = (type: string) => type === "Clerk's Record" || type === "Reporter's Record";
const isSigned = (type: string) => type === 'Order' || type === 'Judgment' || type === 'Decree';

const FAILED: Record<AddFilingStep, string> = {
  filing: 'Could not save the filing',
  parse: 'The filing is saved, but we could not parse the file',
  tags: 'The filing is saved, but we could not save the tags',
};

const LABEL = 'block text-sm font-medium text-gray-700 mb-1';
const INPUT =
  'w-full px-3 py-2 border border-gray-300 rounded-lg text-sm mb-3 focus:outline-none focus:ring-2 focus:ring-blue-500';

async function send(url: string, method: string, body: unknown) {
  const res = await fetch(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function PersonField({ caseId, label, marker, value, onChange }: {
  caseId: string;
  label: string;
  marker?: 'judge';
  value: Person | null;
  onChange(next: Person | null): void;
}) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const id = `add-filing-${label.replace(/\W+/g, '-')}`;
  return (
    <div>
      <label htmlFor={id} className={LABEL}>{label}</label>
      <div className="flex items-center gap-1 mb-3">
        <button
          id={id}
          type="button"
          onClick={(e) => setAnchor(e.currentTarget.getBoundingClientRect())}
          className={`flex-1 min-w-0 truncate text-left px-3 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 ${value ? 'text-gray-900' : 'text-gray-400'}`}
        >
          {value ? value.name : 'Pick a person'}
        </button>
        {value && (
          <button type="button" onClick={() => onChange(null)} aria-label={`Clear ${label}`}
            className="px-2 py-2 text-sm text-gray-400 hover:text-gray-700">×</button>
        )}
      </div>
      {anchor && (
        <RefPicker
          refTarget="person"
          personMarker={marker}
          caseId={caseId}
          value={value?.id ?? null}
          onChange={(next, name) =>
            onChange(typeof next === 'string' ? { id: next, name: name ?? next } : null)}
          onClose={() => setAnchor(null)}
          anchorRect={anchor}
        />
      )}
    </div>
  );
}

function DateField({ label, value, onChange }: { label: string; value: string; onChange(next: string): void }) {
  const id = `add-filing-${label.replace(/\W+/g, '-')}`;
  return (
    <div>
      <label htmlFor={id} className={LABEL}>{label}</label>
      <input id={id} type="date" value={value} onChange={(e) => onChange(e.target.value)} className={INPUT} />
    </div>
  );
}

export function AddFilingDialog({
  caseId, filePath, filingTypes, filings, startWithNew, onClose, onAdded, onFilingsChanged, addLog, updateLog,
}: AddFilingDialogProps) {
  const fileName = filePath.split('/').pop() || filePath;
  const [createNew, setCreateNew] = useState(startWithNew);
  const [existingId, setExistingId] = useState('');

  const [type, setType] = useState(startWithNew ? '' : 'Motion'); // Empty until detection ends
  const [title, setTitle] = useState('');
  const [volume, setVolume] = useState('');
  const [supplemental, setSupplemental] = useState(false);
  const [supplementalOrder, setSupplementalOrder] = useState('');
  const [filedBy, setFiledBy] = useState<Person | null>(null);
  const [filedOn, setFiledOn] = useState('');
  const [signedBy, setSignedBy] = useState<Person | null>(null);
  const [signedOn, setSignedOn] = useState('');

  const [detecting, setDetecting] = useState(startWithNew);
  const [detection, setDetection] = useState<{ source: string; confidence: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  /** What the new filing has so far, for a retry. */
  const progress = useRef<AddFilingProgress>({});
  const titleTouched = useRef(false);

  /** Set the type, and drop the value of each field the new type does not have. */
  const changeType = (next: string) => {
    setType(next);
    if (!isRecord(next)) {
      setVolume('');
      setSupplemental(false);
      setSupplementalOrder('');
    }
    if (!isSigned(next)) {
      setSignedBy(null);
      setSignedOn('');
    }
  };

  // Find the type and title from the first pages. Once per dialog: React runs
  // an effect twice in development, and the detection can call a model.
  const mounted = useRef(true);
  const asked = useRef(false);
  useEffect(() => {
    mounted.current = true;
    if (startWithNew && !asked.current) {
      asked.current = true;
      send(`/api/cases/${caseId}/detect-filing`, 'POST', { filePath })
        .then((data) => data.detection ?? null)
        .catch((err) => {
          console.warn('Filing detection failed:', err);
          return null;
        })
        .then((found) => {
          if (!mounted.current) return;
          // The type field is locked until now, so the user has not set it.
          changeType(found?.filingType || 'Motion');
          if (found?.title && !titleTouched.current) setTitle(found.title);
          if (found) setDetection({ source: found.source || '', confidence: found.confidence || 0 });
          setDetecting(false);
        });
    }
    return () => {
      mounted.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const parseFile = async (filingId: string): Promise<string> => {
    // The filing id stops the parse route from making a filing of its own.
    const data = await send(`/api/cases/${caseId}/parse`, 'POST', { filePaths: [filePath], filingId });
    const doc = data.results?.[0];
    if (!doc?.documentId) throw new Error(doc?.error || 'No document created');
    return doc.documentId;
  };

  const handleAdd = async () => {
    setError('');
    const logId = addLog('Add to Filing', fileName);
    if (createNew && !title.trim()) {
      setError('Title is required');
      updateLog(logId, 'error', 'Title required');
      return;
    }
    setSaving(true);
    try {
      if (!createNew) {
        onAdded(await parseFile(existingId));
      } else {
        const filing: NewFiling = {
          filingType: type,
          title: title.trim(),
          volumeNumber: volume.trim() ? parseInt(volume, 10) : null,
          isSupplemental: supplemental,
          supplementalOrder: supplemental && supplementalOrder.trim() ? parseInt(supplementalOrder, 10) : null,
        };
        const tags: Record<string, string> = {
          ...(filedBy && { authoredBy: filedBy.id }),
          ...(filedOn && { filedOn }),
          ...(signedBy && { signedBy: signedBy.id }),
          ...(signedOn && { signedOn }),
        };
        const hadDocument = progress.current.documentId;
        const out = await addFiling({ filing, tags }, progress.current, {
          createFiling: async (f) => (await send(`/api/cases/${caseId}/filings`, 'POST', f)).filing.id,
          updateFiling: async (id, f) => { await send(`/api/cases/${caseId}/filings/${id}`, 'PATCH', f); },
          parseFile,
          saveTags: async (id, filingType, patch) => {
            const grid = await hsCommit({ id, kind: classifyFilingEntityKind(filingType).entityKind, patch });
            const err = gridHasError(grid);
            if (err) throw new Error(err);
          },
        });
        progress.current = out.progress;
        if (out.progress.documentId && !hadDocument) onAdded(out.progress.documentId);
        if (!out.ok) {
          if (out.progress.filingId) onFilingsChanged();
          throw new Error(`${FAILED[out.step]}: ${out.error}`);
        }
      }
      updateLog(logId, 'success');
      onFilingsChanged();
      onClose();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      updateLog(logId, 'error', message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-xl w-full max-w-md mx-4 p-6 max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-lg font-semibold text-gray-900 mb-1">
          {createNew ? 'Add New Filing' : 'Add to Existing Filing'}
        </h3>
        <p className="text-xs text-gray-500 mb-4 truncate">{fileName}</p>

        {createNew ? (
          <>
            {detecting && (
              <div className="flex items-center gap-2 text-xs text-blue-600 mb-3">
                <div className="animate-spin rounded-full h-3 w-3 border-b-2 border-blue-500" />
                Analyzing first 5 pages...
              </div>
            )}
            {detection?.source && (
              <div className="flex items-center gap-2 text-xs mb-2">
                <span className="text-gray-400">
                  Detected via {detection.source === 'cache' ? 'cache' : detection.source === 'semantic' ? 'AI' : 'pattern matching'}
                </span>
                {detection.confidence > 0 && (
                  <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-medium ${
                    detection.confidence >= 0.85 ? 'bg-green-100 text-green-700' :
                    detection.confidence >= 0.6 ? 'bg-yellow-100 text-yellow-700' :
                    'bg-red-100 text-red-700'
                  }`}>
                    {Math.round(detection.confidence * 100)}% confidence
                  </span>
                )}
              </div>
            )}
            <label htmlFor="add-filing-type" className={LABEL}>Filing Type</label>
            <select id="add-filing-type" value={type} onChange={(e) => changeType(e.target.value)}
              disabled={detecting} className={`${INPUT} ${detecting ? 'opacity-50' : ''}`}>
              {!type && <option value="">Detecting...</option>}
              {filingTypes.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
            <label htmlFor="add-filing-title" className={LABEL}>Title</label>
            <input id="add-filing-title" type="text" value={title}
              onChange={(e) => { titleTouched.current = true; setTitle(e.target.value); }}
              placeholder="e.g. Motion to Compel Discovery" className={INPUT} />
            {isRecord(type) && (
              <>
                <label htmlFor="add-filing-volume" className={LABEL}>Volume Number</label>
                <input id="add-filing-volume" type="number" min="1" value={volume} onChange={(e) => setVolume(e.target.value)}
                  placeholder="e.g. 2" className={INPUT} />
                <div className="flex items-center gap-3 mb-3">
                  <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
                    <input type="checkbox" checked={supplemental} onChange={(e) => setSupplemental(e.target.checked)}
                      className="rounded border-gray-300 text-blue-600 focus:ring-blue-500" />
                    Supplemental Record
                  </label>
                  {supplemental && (
                    <div className="flex items-center gap-1.5">
                      <label htmlFor="add-filing-order" className="text-xs text-gray-500">Order:</label>
                      <input id="add-filing-order" type="number" min="1" value={supplementalOrder}
                        onChange={(e) => setSupplementalOrder(e.target.value)} placeholder="1"
                        className="w-16 px-2 py-1 border border-gray-300 rounded text-sm focus:outline-none focus:ring-1 focus:ring-blue-500" />
                    </div>
                  )}
                </div>
              </>
            )}
            <div className="grid grid-cols-2 gap-x-3">
              <PersonField caseId={caseId} label="Filed by" value={filedBy} onChange={setFiledBy} />
              <DateField label="Filed on" value={filedOn} onChange={setFiledOn} />
              {isSigned(type) && (
                <>
                  <PersonField caseId={caseId} label="Signed by" marker="judge" value={signedBy} onChange={setSignedBy} />
                  <DateField label="Signed on" value={signedOn} onChange={setSignedOn} />
                </>
              )}
            </div>
            <button onClick={() => setCreateNew(false)} className="text-sm text-gray-500 hover:underline mb-3">← Add to existing filing instead</button>
          </>
        ) : (
          <>
            <label className="block text-sm font-medium text-gray-700 mb-2">Select existing filing</label>
            {filings.length === 0 ? (
              <p className="text-sm text-gray-400 mb-3">No filings yet for this case</p>
            ) : (
              <div className="max-h-48 overflow-y-auto border border-gray-200 rounded-lg mb-3">
                {filings.map((f) => (
                  <div key={f.id} onClick={() => setExistingId(f.id)}
                    className={`p-2 cursor-pointer text-sm ${existingId === f.id ? 'bg-blue-50 text-blue-800' : 'hover:bg-gray-50 text-gray-700'}`}>
                    <span className="text-xs text-gray-400 mr-2">{f.filingType}</span>{f.title}
                  </div>
                ))}
              </div>
            )}
            <button onClick={() => setCreateNew(true)} className="text-sm text-blue-600 hover:underline mb-3">+ Create new filing instead</button>
          </>
        )}

        {error && <p className="text-sm text-red-600 mb-3">{error}</p>}
        <div className="flex justify-end gap-2">
          <button onClick={onClose} className="px-4 py-2 text-sm text-gray-700 hover:bg-gray-100 rounded-lg">Cancel</button>
          <button onClick={handleAdd} disabled={saving || (!createNew && !existingId)}
            className="px-4 py-2 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50">
            {saving ? 'Adding...' : 'Add to Filing'}
          </button>
        </div>
      </div>
    </div>
  );
}
