/** @jest-environment node */
/** When the keyword index update runs (docs/tasks/84). The update itself: current-table.test.ts. */

const count = jest.fn();
const optimizeIndex = jest.fn();
let mockPath = '/tmp/profile-a';
jest.mock('@/lib/db/prisma', () => ({ prisma: { document: { count: (a: unknown) => count(a) } } }));
jest.mock('@/lib/profiles', () => ({ lancedbPath: () => mockPath }));
const opened: string[] = [];
jest.mock('../vector-store', () => ({
  VectorStore: class {
    constructor(c: { dbPath: string }) { opened.push(c.dbPath); }
    async initialize() {}
    async close() {}
    optimizeIndex() { return optimizeIndex(); }
  },
}));

import { MAX_WAIT_MS, QUIET_MS, scheduleIndexUpdate } from '../index-update';

beforeEach(() => {
  jest.useFakeTimers();
  count.mockReset().mockResolvedValue(0);
  optimizeIndex.mockReset().mockResolvedValue('updated');
  opened.length = 0;
  mockPath = '/tmp/profile-a';
});
afterEach(async () => {
  await jest.advanceTimersByTimeAsync(3 * MAX_WAIT_MS);
  jest.useRealTimers();
});

it('runs once for many requests, after they stop', async () => {
  for (let i = 0; i < 5; i++) {
    scheduleIndexUpdate();
    await jest.advanceTimersByTimeAsync(QUIET_MS - 1);
  }
  expect(optimizeIndex).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(5 * QUIET_MS);
  expect(optimizeIndex).toHaveBeenCalledTimes(1);
});

it('waits while a document is queued, in progress or in repair', async () => {
  count.mockResolvedValue(2);
  scheduleIndexUpdate();
  await jest.advanceTimersByTimeAsync(10 * QUIET_MS);
  expect(optimizeIndex).not.toHaveBeenCalled();
  expect(count).toHaveBeenCalledWith({
    where: { status: { in: ['QUEUED', 'PROCESSING', 'FIXING_PARTIAL'] } },
  });
  count.mockResolvedValue(0);
  await jest.advanceTimersByTimeAsync(QUIET_MS);
  expect(optimizeIndex).toHaveBeenCalledTimes(1);
});

it('does not wait for ever', async () => {
  count.mockResolvedValue(1);
  scheduleIndexUpdate();
  await jest.advanceTimersByTimeAsync(MAX_WAIT_MS + QUIET_MS);
  expect(optimizeIndex).toHaveBeenCalledTimes(1);
});

it('tries again after a write conflict, and only once an hour while writes go on', async () => {
  count.mockResolvedValue(1);
  optimizeIndex.mockResolvedValue('busy');
  scheduleIndexUpdate();
  await jest.advanceTimersByTimeAsync(2 * MAX_WAIT_MS + 3 * QUIET_MS);
  expect(optimizeIndex).toHaveBeenCalledTimes(2);
  count.mockResolvedValue(0);
  optimizeIndex.mockResolvedValue('updated');
  await jest.advanceTimersByTimeAsync(10 * QUIET_MS);
  expect(optimizeIndex).toHaveBeenCalledTimes(3);
});

it('updates the store that the writer used, after a profile switch too', async () => {
  scheduleIndexUpdate();
  mockPath = '/tmp/profile-b';
  await jest.advanceTimersByTimeAsync(2 * QUIET_MS);
  expect(opened).toEqual(['/tmp/profile-a']);
});

it('does not throw, and a later request works', async () => {
  optimizeIndex.mockRejectedValueOnce(new Error('disk full'));
  scheduleIndexUpdate();
  await jest.advanceTimersByTimeAsync(2 * QUIET_MS);
  scheduleIndexUpdate();
  await jest.advanceTimersByTimeAsync(2 * QUIET_MS);
  expect(optimizeIndex).toHaveBeenCalledTimes(2);
});
