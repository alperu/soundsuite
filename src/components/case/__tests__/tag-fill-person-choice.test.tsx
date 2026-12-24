/**
 * The user chooses the person of a proposal. All data is synthetic.
 */

import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { TagFillReviewPanel } from '../tag-fill-review-panel';

jest.mock('../ref-picker', () => ({
  RefPicker: ({ onChange }: any) => (
    <button onClick={() => onChange('@p9', 'Omar Sample')}>picker row</button>
  ),
}));

type Props = React.ComponentProps<typeof TagFillReviewPanel>;

const seed = (name: string, matches: { id: string; displayName: string; score: number }[] = []) => ({
  name, marker: null, existingMatch: null, matches,
});
const SUGGESTIONS = [
  {
    filingId: 'f1', filingTitle: 'Notice A', field: 'authoredBy', currentValue: null, proposedValue: null, confidence: 'high',
    proposedDisplay: 'Jane Sample', needsChoice: true, sourceExcerpt: '/s/ Jane Sample',
    personSeed: seed('Jane Sample', [{ id: 'p1', displayName: 'Jane Q. Sample', score: 80 }]),
  },
  { filingId: 'f1', filingTitle: 'Notice A', field: 'filedOn', currentValue: null, proposedValue: '2020-01-02', confidence: 'high' },
] as Props['suggestions'];

const realFetch = global.fetch;
afterEach(() => { global.fetch = realFetch; });

function open(props: Partial<Props> = {}) {
  global.fetch = jest.fn(async (_url: string, init: any) => {
    const accept = JSON.parse(init.body).accept ?? [];
    return { ok: true, json: async () => ({ results: accept.map((a: any) => ({ ...a, status: 'applied' })) }) };
  }) as unknown as typeof fetch;
  render(<TagFillReviewPanel caseId="c1" suggestions={SUGGESTIONS} onClose={() => {}} {...props} />);
}
const box = () => screen.getByRole('checkbox', { name: 'Accept authoredBy for Notice A' }) as HTMLInputElement;
const button = (name: string) => screen.getByRole('button', { name });
const sent = async () => {
  fireEvent.click(button('Apply 1 accepted'));
  await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(2));
  return JSON.parse((global.fetch as jest.Mock).mock.calls[1][1].body).accept[0];
};

describe('a proposal that needs a choice', () => {
  it('cannot be accepted before the choice, alone or with the rest', () => {
    open();
    expect(box().disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: /of 2 selected/ }));
    expect(box().checked).toBe(false);
    expect(button('Apply 1 accepted')).toBeTruthy();
    fireEvent.click(button('High confidence only'));
    expect(box().checked).toBe(false);
  });

  it('saves the match the user clicks', async () => {
    open();
    fireEvent.click(button('Use Jane Q. Sample'));
    expect(box().checked).toBe(true);
    expect(await sent()).toMatchObject({ field: 'authoredBy', proposedValue: { _kind: 'ref', val: 'p1' }, currentValue: null });
  });

  it('saves another person from the picker, and says which one', async () => {
    const onSavedRows = jest.fn();
    open({ onSavedRows });
    fireEvent.click(button('Pick another'));
    fireEvent.click(button('picker row'));
    expect(within(screen.getByRole('group', { name: 'Notice A' })).getByText('Omar Sample')).toBeTruthy();
    expect((await sent()).proposedValue).toEqual({ _kind: 'ref', val: 'p9' });
    await waitFor(() => expect(onSavedRows).toHaveBeenCalledWith(['f1::authoredBy'], new Map([['f1::authoredBy', 'Omar Sample']])));
  });

  it('asks for a new person only after the click', async () => {
    open();
    fireEvent.click(button('Create new'));
    expect(await sent()).toMatchObject({ proposedValue: null, personSeed: { name: 'Jane Sample', create: true } });
  });
});

it('gives no person controls on a date', () => {
  open({ suggestions: [SUGGESTIONS[1]] });
  expect(screen.queryByRole('button', { name: 'Pick another' })).toBeNull();
});
