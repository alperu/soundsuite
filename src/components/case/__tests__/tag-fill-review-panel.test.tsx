/**
 * Header controls of <TagFillReviewPanel>. All data is synthetic.
 */

import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { TagFillReviewPanel } from '../tag-fill-review-panel';

type Props = React.ComponentProps<typeof TagFillReviewPanel>;

const SUGGESTIONS: Props['suggestions'] = [
  { filingId: 'f1', filingTitle: 'Motion A', field: 'filedOn', currentValue: null, proposedValue: '2020-01-02', confidence: 'high' },
  { filingId: 'f1', filingTitle: 'Motion A', field: 'signedOn', currentValue: null, proposedValue: '2020-01-03', confidence: 'medium' },
  { filingId: 'f2', filingTitle: 'Order B', field: 'filedOn', currentValue: null, proposedValue: '2020-02-04', confidence: 'high' },
];

function renderPanel(props: Partial<Props> = {}) {
  const onDeleteSuggestions = jest.fn();
  render(
    <TagFillReviewPanel
      caseId="case-1"
      suggestions={SUGGESTIONS}
      scanned={2}
      onClose={() => {}}
      onDeleteSuggestions={onDeleteSuggestions}
      {...props}
    />,
  );
  return { onDeleteSuggestions };
}

const master = () => screen.getByRole('checkbox', { name: /of 3 selected/ }) as HTMLInputElement;
const expectCount = (n: number) =>
  expect(master().closest('label')?.textContent).toBe(`${n} of 3 selected`);
const row = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement;
const deleteButton = () =>
  screen.getByRole('button', { name: 'Delete selected suggestions' }) as HTMLButtonElement;
const highButton = () => screen.getByRole('button', { name: 'High confidence only' });

describe('TagFillReviewPanel header', () => {
  const realFetch = global.fetch;

  beforeEach(() => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ logs: [] }),
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    cleanup();
    global.fetch = realFetch;
  });

  it('moves the checkbox through none, some and all', () => {
    renderPanel();
    expect(master().getAttribute('aria-label')).toBe('Select all suggestions, 0 of 3 selected');
    expect(master().checked).toBe(false);
    expect(master().indeterminate).toBe(false);
    expectCount(0);

    fireEvent.click(row('Accept filedOn for Motion A'));
    expect(master().checked).toBe(false);
    expect(master().indeterminate).toBe(true);
    expectCount(1);

    // Some selected: a click selects all.
    fireEvent.click(master());
    expect(master().checked).toBe(true);
    expect(master().indeterminate).toBe(false);
    expectCount(3);

    // All selected: a click clears.
    fireEvent.click(master());
    expect(master().checked).toBe(false);
    expectCount(0);

    // None selected: a click selects all.
    fireEvent.click(master());
    expectCount(3);
  });

  it('selects only the high-confidence rows', () => {
    renderPanel();
    fireEvent.click(master());
    fireEvent.click(highButton());
    expect(row('Accept filedOn for Motion A').checked).toBe(true);
    expect(row('Accept signedOn for Motion A').checked).toBe(false);
    expect(row('Accept filedOn for Order B').checked).toBe(true);
    expect(master().indeterminate).toBe(true);
  });

  it('disables delete at zero and deletes only the selected rows', () => {
    const { onDeleteSuggestions } = renderPanel();
    expect(deleteButton().disabled).toBe(true);

    fireEvent.click(highButton());
    expect(deleteButton().disabled).toBe(false);
    fireEvent.click(deleteButton());
    expect(onDeleteSuggestions).toHaveBeenCalledWith(['f1::filedOn', 'f2::filedOn']);
    expect(deleteButton().disabled).toBe(true);
  });

  it('hides the selection controls in the recent view and restores their state', async () => {
    renderPanel();
    fireEvent.click(row('Accept filedOn for Motion A'));

    const recentTab = screen.getByRole('button', { name: 'Recent changes' });
    expect(recentTab.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(recentTab);
    await screen.findByText('No recent tag-fill changes for this case.');

    expect(recentTab.getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'High confidence only' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete selected suggestions' })).toBeNull();
    expect(screen.queryByText(/Scanned/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Suggestions' }));
    expect(master().indeterminate).toBe(true);
  });
});
