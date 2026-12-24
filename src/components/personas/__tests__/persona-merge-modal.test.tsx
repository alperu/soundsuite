/** The merge screen says how much will change. All data is invented. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PersonaMergeModal } from '../persona-merge-modal';

const mockCount = jest.fn();
const mockMerge = jest.fn(async () => ({}));
jest.mock('@/lib/personas/client', () => ({
  listPersonas: async () => ({ personas: [{ id: 'B', displayName: 'J. Example' }] }),
  countPersonaLinks: (...a: unknown[]) => mockCount(...a),
  mergePersonas: (...a: unknown[]) => (mockMerge as any)(...a),
  PersonasApiError: class extends Error {},
}));

const start = async () => {
  render(<PersonaMergeModal open keep={{ id: 'A', displayName: 'Jane Example' } as any} onClose={() => {}} />);
  fireEvent.click(await screen.findByText('J. Example'));
  fireEvent.click(screen.getByText('Continue'));
};
const confirm = () => screen.getByText('Confirm merge') as HTMLButtonElement;

it('shows the count before the user can confirm', async () => {
  let answer!: (v: unknown) => void;
  mockCount.mockReturnValue(new Promise((r) => { answer = r; }));
  await start();
  expect(confirm().disabled).toBe(true);
  answer({ records: 5, filings: 3 });
  expect(await screen.findByText(/3 filings and 2 other records will change/)).toBeTruthy();
  expect(screen.getByText(/Back up the database first/)).toBeTruthy();
  fireEvent.click(confirm());
  await waitFor(() => expect(mockMerge).toHaveBeenCalledWith('A', ['B']));
});

it('does not merge when the count fails', async () => {
  mockCount.mockRejectedValue(new Error('no answer'));
  await start();
  expect(await screen.findByText('no answer')).toBeTruthy();
  expect(confirm().disabled).toBe(true);
});
