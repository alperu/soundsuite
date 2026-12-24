import { act, renderHook, waitFor } from '@testing-library/react';
import { tagFillStorageKey, useTagFill } from '../use-tag-fill';

const proposal = (filingId: string, field: string) => ({
  filingId,
  field,
  filingTitle: `${filingId}.pdf`,
  currentValue: null,
  proposedValue: '2020-01-02',
  proposedDisplay: '2020-01-02',
  sourceExcerpt: null,
  confidence: 'medium',
});

let posts: { url: string; body: any }[];
let suggestions: unknown[];
const logs = { addLog: jest.fn(() => 'log'), updateLog: jest.fn(), patchLog: jest.fn() };
const toFill = () => posts.filter((p) => p.url.endsWith('/fill-haystack-tags'));
const saved = () => JSON.parse(localStorage.getItem(tagFillStorageKey('c1')) ?? 'null')?.suggestions;

beforeEach(() => {
  localStorage.clear();
  jest.clearAllMocks();
  posts = [];
  suggestions = [proposal('f1', 'filedOn'), proposal('f1', 'judgeRef')];
  (global as any).fetch = jest.fn(async (url: string, init: RequestInit) => {
    posts.push({ url, body: JSON.parse(String(init.body)) });
    return { ok: true, status: 200, json: async () => ({ ok: true, scanned: 1, suggestions }) };
  });
});
afterEach(() => { delete (global as any).fetch; });

const open = () =>
  renderHook(() => useTagFill({ caseId: 'c1', filings: [{ id: 'f1', title: 'f1.pdf' }, { id: 'f2', title: 'f2.pdf' }], ...logs }));

describe('fill tags for one filing', () => {
  it('shows the proposals and applies nothing', async () => {
    const { result } = open();
    await act(() => result.current.fillFiling('f1', 'f1.pdf'));
    expect(result.current.suggestions).toHaveLength(2);
    expect(toFill()).toEqual([expect.objectContaining({ body: { filingIds: ['f1'], dryRun: true } })]);
    expect(logs.patchLog).toHaveBeenCalledWith('log', { status: 'success', file: '2 to review' });
  });

  it('keeps the rows of other filings, and replaces its own old rows', async () => {
    localStorage.setItem(
      tagFillStorageKey('c1'),
      JSON.stringify({ suggestions: [proposal('f2', 'filedOn'), proposal('f1', 'clerkRef')], savedAt: '2020-01-02' }),
    );
    const { result } = open();
    await act(() => result.current.fillFiling('f1', 'f1.pdf'));
    const keys = result.current.suggestions?.map((s) => `${s.filingId} ${s.field}`);
    expect(keys).toEqual(['f2 filedOn', 'f1 filedOn', 'f1 judgeRef']);
    await waitFor(() => expect(saved()).toHaveLength(3));
  });

  it('says so in the log line when there is nothing to propose', async () => {
    suggestions = [];
    const { result } = open();
    await act(() => result.current.fillFiling('f1', 'f1.pdf'));
    expect(result.current.suggestions).toBeNull();
    expect(logs.patchLog).toHaveBeenCalledWith('log', { status: 'success', file: 'no suggestions' });
  });
});

describe('saved proposals', () => {
  it('clears the saved batch when the last row goes', async () => {
    const { result } = open();
    await act(() => result.current.fillFiling('f1', 'f1.pdf'));
    act(() => result.current.deleteSuggestions(['f1::filedOn']));
    expect(saved()).toHaveLength(1);
    act(() => result.current.deleteSuggestions(['f1::judgeRef']));
    expect(saved()).toBeUndefined();
    expect(result.current.hasSaved).toBe(false);
  });

  it('shows the saved batch again after a close', async () => {
    const { result } = open();
    await act(() => result.current.fillFiling('f1', 'f1.pdf'));
    act(() => result.current.close());
    expect(result.current.suggestions).toBeNull();
    act(() => result.current.showSaved());
    expect(result.current.suggestions).toHaveLength(2);
  });
});
