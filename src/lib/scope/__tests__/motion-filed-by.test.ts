import { TextDecoder, TextEncoder } from 'node:util';

// See filed-on.test.ts: the polyfill must run before the module loads.
Object.assign(globalThis, { TextEncoder, TextDecoder });
const { refsFromMotion, missingForMotion, motionIsUnconnected } =
  require('../connectivity') as typeof import('../connectivity');

describe('a motion with "Filed by" set', () => {
  const row = { id: 'm1', tags: { authoredBy: { _kind: 'ref', val: '@p1' } } };

  it('gives the filer to the scope graph', () => {
    expect(refsFromMotion(row)).toEqual({ authoredBy: 'p1' });
  });

  it('has a person, and counts as connected', () => {
    expect(missingForMotion(row)).toEqual(['parent motion']);
    expect(motionIsUnconnected(row)).toBe(false);
  });

  it('an untagged motion still lacks a person', () => {
    expect(missingForMotion({ id: 'm1', tags: {} })).toEqual(['parent motion', 'persons']);
  });
});
