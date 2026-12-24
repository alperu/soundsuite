/** One full save of <TagPanel>: the request must hold only what the user changed. */
import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

const read = jest.fn();
const commit = jest.fn();
jest.mock('@/lib/haystack-client', () => ({
  read: (...a: unknown[]) => read(...a),
  commit: (...a: unknown[]) => commit(...a),
  defs: async () => ({ rows: [] }),
  defsToDocMap: () => ({}),
  firstRow: (g: { rows?: unknown[] }) => g?.rows?.[0] ?? null,
  gridHasError: () => null,
}));
jest.mock('@/lib/indexed-db', () => ({
  getPreference: async () => null,
  setPreference: async () => undefined,
}));

import { TagPanel } from '../tag-panel';

// `selfFiled` and `origin` are what the server worked out from the filer.
const RECORD = {
  id: 'f1',
  order: true,
  authoredBy: '@p-self',
  authoredByLabel: 'Sam Sample',
  selfFiled: true,
  origin: 'selfFiled',
  orderType: 'scheduling',
};

async function openEditor() {
  render(<TagPanel embedded entityKind="order" entityId="f1" />);
  await screen.findByText('scheduling');
  fireEvent.click(screen.getByTitle('Edit tags'));
}

beforeEach(() => {
  read.mockReset().mockResolvedValue({ rows: [RECORD] });
  commit.mockReset().mockImplementation(async ({ patch }) => ({ rows: [{ ...RECORD, ...patch }] }));
});

it('shows "Filed by" in place of the stored name, with the name of the person', async () => {
  read.mockResolvedValue({ rows: [{ id: 'm1', authoredBy: '@p1', authoredByLabel: 'Jane Sample' }] });
  render(<TagPanel embedded entityKind="motion" entityId="m1" />);
  expect(await screen.findByText('Filed by')).toBeTruthy();
  expect(screen.getByText('Jane Sample')).toBeTruthy();
  expect(screen.queryByText('authoredBy')).toBeNull();
});

describe('TagPanel save', () => {
  it('sends only the tag the user changed, and no side marker', async () => {
    await openEditor();
    fireEvent.change(screen.getByDisplayValue('scheduling'), { target: { value: 'protective' } });
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(commit).toHaveBeenCalledTimes(1));
    expect(commit).toHaveBeenCalledWith({ id: 'f1', kind: 'order', patch: { orderType: 'protective' } });
  });

  it('sends null for a cleared tag', async () => {
    await openEditor();
    fireEvent.change(screen.getByDisplayValue('scheduling'), { target: { value: '' } });
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(commit).toHaveBeenCalledTimes(1));
    expect(commit.mock.calls[0][0].patch).toEqual({ orderType: null });
  });

  it('still sends a side marker the user turned off by hand', async () => {
    await openEditor();
    fireEvent.click(screen.getByTitle('Remove selfFiled'));
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(commit).toHaveBeenCalledTimes(1));
    expect(commit.mock.calls[0][0].patch).toEqual({ selfFiled: false });
  });

  it('closes edit mode and sends nothing when nothing changed', async () => {
    await openEditor();
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(screen.queryByText('Save')).toBeNull());
    expect(commit).not.toHaveBeenCalled();
  });
});
