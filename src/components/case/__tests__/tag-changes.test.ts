import { changedKeys } from '../tag-changes';

describe('changedKeys', () => {
  it('returns only the keys that differ', () => {
    const record = { id: 'f1', ruling: 'granted', selfFiled: true, authoredBy: '@p1' };
    expect(changedKeys(record, { ...record, ruling: 'denied' })).toEqual({ ruling: 'denied' });
  });

  it('returns nothing when the draft is the record', () => {
    const record = { id: 'f1', parties: ['@p1', '@p2'], filedOn: { _kind: 'date', val: '2026-01-15' } };
    expect(changedKeys(record, { ...record, parties: ['@p1', '@p2'] })).toEqual({});
  });

  it('counts a list with the same items as equal, whatever the ref shape or order', () => {
    const record = { parties: [{ _kind: 'ref', val: '@p1' }, { _kind: 'ref', val: 'p2' }] };
    expect(changedKeys(record, { parties: ['@p2', '@p1'] })).toEqual({});
    expect(changedKeys(record, { parties: ['@p1'] })).toEqual({ parties: ['@p1'] });
    expect(changedKeys({ parties: ['@p1', '@p1'] }, { parties: ['@p1', '@p2'] })).toEqual({
      parties: ['@p1', '@p2'],
    });
  });

  it('unwraps a marker and a date before it compares', () => {
    const record = { motion: { _kind: 'marker' }, filedOn: { _kind: 'date', val: '2026-01-15' } };
    expect(changedKeys(record, { motion: true, filedOn: '2026-01-15' })).toEqual({});
  });

  it('sends null for a cleared key, and for a key the draft lost', () => {
    const record = { ruling: 'granted', authoredBy: '@p1' };
    expect(changedKeys(record, { ruling: null })).toEqual({ ruling: null, authoredBy: null });
  });

  it('treats null and absent as the same', () => {
    expect(changedKeys({ a: null }, { b: undefined, c: null })).toEqual({});
  });

  it('keeps a marker the user turned on or off', () => {
    expect(changedKeys({}, { opposingFiled: true })).toEqual({ opposingFiled: true });
    expect(changedKeys({ selfFiled: true }, { selfFiled: false })).toEqual({ selfFiled: false });
  });

  it('never returns a server label or the id', () => {
    expect(
      changedKeys({ id: 'f1', authoredByLabel: 'Old' }, { id: 'f2', authoredByLabel: 'New' }),
    ).toEqual({});
  });
});
