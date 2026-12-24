/**
 * The tag check of a case: the hook and the panel together, wired as the case
 * page wires them. All data is synthetic.
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { TagCheck } from '@/lib/tag-fill/tag-checks';
import { TagFillReviewPanel } from '../tag-fill-review-panel';
import { tagFillStorageKey, useTagFill } from '../use-tag-fill';

const check = (filingId: string, tag: string, status: TagCheck['status'], reason?: TagCheck['reason'], currentValue: unknown = null): TagCheck =>
  ({ filingId, kind: 'motion', tag, status, reason, currentValue });
const proposal = (filingId: string, field: string, currentValue: unknown = null) => ({
  filingId, field, currentValue, filingTitle: `${filingId}.pdf`, proposedValue: '2020-01-02', confidence: 'high',
});
const filing = (id: string) => ({ filingId: id, filingTitle: `${id}.pdf`, kind: 'motion', text: 'read' });
const answer = (body: object) => ({ ok: true, status: 200, json: async () => ({ ok: true, suggestions: [], ...body }) });
const refuse = (status: number, error: string) => ({ ok: false, status, json: async () => ({ error }) });

let rulesAnswer: object;
/** The model request of each filing waits here until the test answers it. */
let waiting: Map<string, (res: object) => void>;
let modelBodies: any[];

const logs = { addLog: jest.fn(() => 'log'), updateLog: jest.fn(), patchLog: jest.fn() };
const FILINGS = ['a', 'b', 'c'].map((id) => ({ id, title: `${id}.pdf` }));

function Page() {
  const fill = useTagFill({ caseId: 'c1', filings: FILINGS, ...logs });
  return (
    <>
      <button onClick={fill.fillCase} disabled={fill.running}>Check tags</button>
      {FILINGS.map((f) => <button key={f.id} onClick={() => fill.fillFiling(f.id, f.title)}>Fill {f.id}</button>)}
      <button onClick={fill.showSaved} disabled={!fill.hasSaved}>Show suggestions</button>
      {fill.suggestions && (
        <TagFillReviewPanel
          caseId="c1"
          suggestions={fill.suggestions}
          scan={fill.scan}
          note={fill.note}
          openTags={fill.openTags}
          looking={fill.looking}
          onLookForOpen={fill.lookForOpen}
          onCancelLook={fill.cancelLook}
          onClose={fill.close}
          onSavedRows={fill.markSaved}
          onDeleteSuggestions={fill.deleteSuggestions}
        />
      )}
    </>
  );
}

beforeEach(() => {
  localStorage.clear();
  jest.clearAllMocks();
  waiting = new Map();
  modelBodies = [];
  rulesAnswer = {
    filings: ['a', 'b', 'c'].map(filing),
    suggestions: [proposal('a', 'filedOn')],
    checks: [
      check('c1', 'courtRef', 'missing', 'no-method'),
      check('a', 'filedOn', 'proposed', 'found'),
      check('b', 'filedOn', 'confirmed', 'same-value', '2020-03-04'),
      check('c', 'filedOn', 'missing', 'not-asked'),
      check('c', 'sentOn', 'not-checked', 'no-method'),
    ],
  };
  (global as any).fetch = jest.fn((url: string, init?: RequestInit) => {
    if (!url.endsWith('/fill-haystack-tags')) return Promise.resolve(answer({ logs: [] }));
    const body = JSON.parse(String(init?.body));
    if (body.rulesOnly) return Promise.resolve(answer(rulesAnswer));
    if (body.accept) {
      const results = body.accept.map((a: any) => ({ filingId: a.filingId, field: a.field, status: 'applied' }));
      return Promise.resolve(answer({ results }));
    }
    modelBodies.push(body);
    return new Promise((resolve, reject) => {
      waiting.set(body.filingIds[0], resolve);
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    });
  });
});
afterEach(() => {
  cleanup();
  delete (global as any).fetch;
});

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
async function openPanel() {
  render(<Page />);
  press('Check tags');
  await screen.findByRole('dialog');
}
const reply = async (id: string, res: object) => {
  await waitFor(() => expect(waiting.has(id)).toBe(true));
  await act(async () => waiting.get(id)!(res));
};
/** `tag status` for each listed tag of one filing. */
const rows = (title: string) =>
  within(screen.getByRole('group', { name: title })).queryAllByTestId('tag-check').map((r) => r.getAttribute('data-check'));
const proposalBox = (name: string) => screen.queryByRole('checkbox', { name });

describe('the check without a model', () => {
  it('sends one request for the whole case, and writes no action log', async () => {
    await openPanel();
    const sent = (global.fetch as jest.Mock).mock.calls.map((c) => JSON.parse(c[1].body));
    expect(sent).toEqual([{ rulesOnly: true }]);
    expect(logs.updateLog).not.toHaveBeenCalled();
    expect(logs.patchLog).toHaveBeenLastCalledWith('log', { status: 'success', file: '3 filings, 1 to review' });
  });

  it('opens and says so when there is nothing to propose', async () => {
    rulesAnswer = { filings: [filing('b')], checks: [check('b', 'filedOn', 'set', undefined, '2020-03-04')] };
    await openPanel();
    expect(screen.getByText(/Nothing to propose/)).toBeTruthy();
    expect(within(screen.getByTestId('tag-check')).getByText('Set, not compared')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Look for/ })).toBeNull();
  });

  it('shows a summary that adds up to the rows', async () => {
    await openPanel();
    expect(screen.getByText('3 filings read, 0 with no text, 0 with errors')).toBeTruthy();
    expect(screen.getByText('5 tags: 1 proposed, 1 confirmed, 2 missing, 1 not checked')).toBeTruthy();
    expect(screen.queryByText(/scanned/i)).toBeNull();
    expect(rows('Case record')).toEqual(['courtRef missing']);
  });

  it('puts filings that need a look first, and folds the rest', async () => {
    (rulesAnswer as any).suggestions = [proposal('c', 'signedOn')];
    await openPanel();
    // A <details> is a group too, with no label.
    const titles = screen.getAllByRole('group').map((g) => g.getAttribute('aria-label')).filter((t) => t && t !== 'Panel view');
    expect(titles).toEqual(['c.pdf', 'Case record', 'a.pdf', 'b.pdf']);
    expect(screen.getAllByText(/other tag/).every((el) => !el.closest('details')!.open)).toBe(true);
  });

  it('shows both dates at once when the document has two, and offers no checkbox', async () => {
    const found = [
      { value: '2020-01-05', source: 'court stamp, page 1' },
      { value: '2020-01-02', source: 'e-filing receipt, page 80' },
    ];
    (rulesAnswer as any).checks[3] = { ...check('c', 'filedOn', 'conflict', 'sources-differ'), found };
    await openPanel();
    const titles = screen.getAllByRole('group').map((g) => g.getAttribute('aria-label')).filter((t) => t && t !== 'Panel view');
    expect(titles[0]).toBe('c.pdf');
    const line = screen.getByText('2020-01-05 (court stamp, page 1) or 2020-01-02 (e-filing receipt, page 80)');
    expect(line.closest('details')).toBeNull();
    expect(proposalBox('Accept filedOn for c.pdf')).toBeNull();
  });

  it('filters by status and by tag, and acts only on the rows in view', async () => {
    (rulesAnswer as any).suggestions.push(proposal('b', 'signedOn'));
    (rulesAnswer as any).checks.push(check('b', 'signedOn', 'proposed', 'found'));
    await openPanel();
    press('High confidence only');
    expect(screen.getByRole('button', { name: 'Apply 2 accepted' })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Tag'), { target: { value: 'filedOn' } });
    expect(screen.queryByRole('group', { name: 'Case record' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Apply 1 accepted' })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'missing' } });
    expect(rows('c.pdf')).toEqual(['filedOn missing']);
    expect(screen.queryByRole('group', { name: 'a.pdf' })).toBeNull();

    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'conflict' } });
    expect(screen.getByText('No tags match these filters.')).toBeTruthy();
  });

  it('keeps a stored proposal of the model for a tag that is still open', async () => {
    const old = [proposal('c', 'filedOn'), proposal('b', 'filedOn'), proposal('gone', 'filedOn')];
    localStorage.setItem(tagFillStorageKey('c1'), JSON.stringify({ suggestions: old, savedAt: '2020-01-02' }));
    await openPanel();
    expect(proposalBox('Accept filedOn for c.pdf')).toBeTruthy();
    expect(proposalBox('Accept filedOn for b.pdf')).toBeNull();
    expect(proposalBox('Accept filedOn for gone.pdf')).toBeNull();
    expect(screen.queryByRole('button', { name: /Look for/ })).toBeNull();
  });

  it('shows a saved row as set, and stays open', async () => {
    await openPanel();
    fireEvent.click(proposalBox('Accept filedOn for a.pdf')!);
    press('Apply 1 accepted');
    await waitFor(() => expect(proposalBox('Accept filedOn for a.pdf')).toBeNull());
    expect(rows('a.pdf')).toEqual(['filedOn set']);
  });
});

describe('conflicts', () => {
  it('are left out of select-all and of "High confidence only"', async () => {
    (rulesAnswer as any).suggestions.push(proposal('b', 'signedOn', '2020-03-04'));
    (rulesAnswer as any).checks.push(check('b', 'signedOn', 'conflict', 'found', '2020-03-04'));
    await openPanel();
    const conflict = () => proposalBox('Accept signedOn for b.pdf') as HTMLInputElement;
    const master = () => screen.getByRole('checkbox', { name: /^Select all/ }) as HTMLInputElement;
    for (const choose of [() => fireEvent.click(master()), () => press('High confidence only')]) {
      choose();
      expect((proposalBox('Accept filedOn for a.pdf') as HTMLInputElement).checked).toBe(true);
      expect(conflict().checked).toBe(false);
      expect(master().checked).toBe(true);
      fireEvent.click(master());
      expect(master().checked).toBe(false);
    }
    fireEvent.click(conflict());
    expect(screen.getByRole('button', { name: 'Apply 1 accepted' })).toBeTruthy();
  });
});

describe('the look with the model', () => {
  beforeEach(() => {
    (rulesAnswer as any).suggestions = [];
    (rulesAnswer as any).checks = ['a', 'b', 'c'].flatMap((id) => [
      check(id, 'filedOn', 'missing', 'not-asked'),
      check(id, 'signedOn', 'set', 'not-asked', '2020-03-04'),
    ]);
  });

  const found = answer({ suggestions: [proposal('a', 'filedOn')], checks: [check('a', 'filedOn', 'proposed', 'found')] });

  it('gives three filings three states', async () => {
    await openPanel();
    press('Look for 3 open tags');
    await reply('a', found);
    await reply('b', answer({ checks: [check('b', 'filedOn', 'missing', 'not-found')] }));
    await reply('c', refuse(500, 'boom'));
    await screen.findByRole('button', { name: 'Look for 1 open tag' });
    expect(modelBodies[0]).toEqual({ filingIds: ['a'], fields: ['filedOn'], dryRun: true });
    expect(proposalBox('Accept filedOn for a.pdf')).toBeTruthy();
    expect(rows('b.pdf')).toEqual(['filedOn missing', 'signedOn set']);
    expect(rows('c.pdf')).toEqual(['filedOn error', 'signedOn set']);
    expect(screen.getByText('3 filings read, 0 with no text, 1 with errors')).toBeTruthy();
    expect(screen.queryByText(/scanned/i)).toBeNull();
    expect(logs.updateLog).toHaveBeenCalledWith('log', 'error', '3 of 3 filings, 1 to review, 1 errors');
  });

  it('does not bring back a row that the user deleted', async () => {
    await openPanel();
    press('Look for 3 open tags');
    await reply('a', found);
    press('Delete filedOn suggestion for a.pdf');
    await reply('b', answer({ suggestions: [proposal('b', 'filedOn')], checks: [check('b', 'filedOn', 'proposed', 'found')] }));
    expect(proposalBox('Accept filedOn for b.pdf')).toBeTruthy();
    expect(proposalBox('Accept filedOn for a.pdf')).toBeNull();
    expect(rows('a.pdf')).toEqual(['filedOn missing', 'signedOn set']);
  });

  it('does not open a panel that the user closed, and keeps what it finds', async () => {
    await openPanel();
    press('Look for 3 open tags');
    press('Close');
    await reply('a', found);
    await waitFor(() => expect(waiting.has('b')).toBe(true));
    expect(screen.queryByRole('dialog')).toBeNull();
    press('Show suggestions');
    expect(proposalBox('Accept filedOn for a.pdf')).toBeTruthy();
    expect(screen.getByText('Looking: 2 of 3 filings')).toBeTruthy();
  });

  it('stops when the user cancels, and leaves the rest open', async () => {
    await openPanel();
    press('Look for 3 open tags');
    await reply('a', found);
    await waitFor(() => expect(waiting.has('b')).toBe(true));
    press('Cancel the search');
    await screen.findByRole('button', { name: 'Look for 2 open tags' });
    expect(waiting.has('c')).toBe(false);
    expect(rows('b.pdf')).toEqual(['filedOn missing', 'signedOn set']);
    expect(logs.updateLog).toHaveBeenCalledWith('log', 'success', 'cancelled: 1 of 3 filings, 1 to review');
  });

  it('shows a row once when the button of its own file row found it too', async () => {
    await openPanel();
    press('Look for 3 open tags');
    press('Fill b');
    await reply('b', answer({ suggestions: [proposal('b', 'filedOn')], checks: [check('b', 'filedOn', 'proposed', 'found')] }));
    waiting.delete('b');
    await reply('a', found);
    await reply('b', answer({ suggestions: [proposal('b', 'filedOn')], checks: [check('b', 'filedOn', 'proposed', 'found')] }));
    await waitFor(() => expect(waiting.has('c')).toBe(true));
    expect(screen.getAllByRole('checkbox', { name: 'Accept filedOn for b.pdf' })).toHaveLength(1);
  });

  it('keeps the totals right when the button of a file row finds nothing', async () => {
    (rulesAnswer as any).suggestions = [proposal('a', 'filedOn')];
    (rulesAnswer as any).checks[0] = check('a', 'filedOn', 'proposed', 'found');
    await openPanel();
    press('Fill a');
    await reply('a', answer({ checks: [check('a', 'filedOn', 'error', 'model-failed')] }));
    expect(proposalBox('Accept filedOn for a.pdf')).toBeTruthy();
    expect(screen.getByText(/^6 tags: 1 proposed/)).toBeTruthy();
  });

  it('stops at the first filing when no model is set up', async () => {
    await openPanel();
    press('Look for 3 open tags');
    await reply('a', refuse(400, 'ai_not_configured: set primary provider/model'));
    await screen.findByText(/No AI model is set up/);
    expect(waiting.has('b')).toBe(false);
    expect(rows('a.pdf')).toEqual(['filedOn missing', 'signedOn set']);
  });
});
