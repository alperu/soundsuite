jest.mock('@/lib/db/prisma', () => ({ prisma: {} }));
jest.mock('@/lib/ai/ai-provider', () => ({ completeAI: jest.fn() }));
jest.mock('@/lib/vector/vector-store', () => ({ VectorStore: jest.fn() }));

import { valuesEqual } from '../extractor';

describe('valuesEqual', () => {
  const day = new Date('2020-01-02T00:00:00.000Z');

  it.each([
    [day, '2020-01-02'],
    [{ _kind: 'date', val: '2020-01-02' }, '2020-01-02T10:00:00Z'],
    [{ _kind: 'date', val: '2020-01-02' }, day],
    ['@p1', { _kind: 'ref', val: 'p1' }],
    [{ _kind: 'ref', val: '@p1' }, { _kind: 'ref', val: 'p1' }],
    ['p1', { _kind: 'ref', val: 'p1' }],
  ])('%p equals %p', (a, b) => {
    expect(valuesEqual(a, b)).toBe(true);
    expect(valuesEqual(b, a)).toBe(true);
  });

  it.each([
    [day, '2020-01-03'],
    ['@p1', { _kind: 'ref', val: 'p2' }],
    ['2020-01-02', null],
    // Two ids that share their first ten characters are two people.
    ['cmperson01a', 'cmperson01b'],
  ])('%p differs from %p', (a, b) => {
    expect(valuesEqual(a, b)).toBe(false);
  });
});
