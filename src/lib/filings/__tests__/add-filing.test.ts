import { addFiling, type AddFilingCalls, type AddFilingInput } from '../add-filing';

const input: AddFilingInput = {
  filing: { filingType: 'Response', title: 'Sample response', volumeNumber: null, isSupplemental: false, supplementalOrder: null },
  tags: { authoredBy: '@p1', filedOn: '2020-01-02' },
};

function fakes() {
  let made = 0;
  return {
    createFiling: jest.fn(async () => `f${++made}`),
    updateFiling: jest.fn(async () => undefined),
    parseFile: jest.fn(async () => 'd1'),
    saveTags: jest.fn(async () => undefined),
  } satisfies AddFilingCalls;
}

describe('addFiling', () => {
  it('creates the filing, parses the file, then saves the tags', async () => {
    const calls = fakes();
    const out = await addFiling(input, {}, calls);
    expect(out).toEqual({ ok: true, progress: { filingId: 'f1', saved: input.filing, documentId: 'd1' } });
    expect(calls.parseFile).toHaveBeenCalledWith('f1');
    expect(calls.saveTags).toHaveBeenCalledWith('f1', 'Response', input.tags);
  });

  it('makes one filing when the parse fails once', async () => {
    const calls = fakes();
    calls.parseFile.mockRejectedValueOnce(new Error('disk'));
    const first = await addFiling(input, {}, calls);
    expect(first).toMatchObject({ ok: false, step: 'parse', error: 'disk', progress: { filingId: 'f1' } });
    const second = await addFiling(input, first.progress, calls);
    expect(second.ok).toBe(true);
    expect(calls.createFiling).toHaveBeenCalledTimes(1);
    expect(calls.updateFiling).not.toHaveBeenCalled();
    expect(calls.parseFile).toHaveBeenLastCalledWith('f1');
  });

  it('does not parse again when the tag save fails once', async () => {
    const calls = fakes();
    calls.saveTags.mockRejectedValueOnce(new Error('busy'));
    const first = await addFiling(input, {}, calls);
    expect(first).toMatchObject({ ok: false, step: 'tags', error: 'busy' });
    const second = await addFiling(input, first.progress, calls);
    expect(second.ok).toBe(true);
    expect(calls.createFiling).toHaveBeenCalledTimes(1);
    expect(calls.parseFile).toHaveBeenCalledTimes(1);
    expect(calls.saveTags).toHaveBeenCalledTimes(2);
  });

  it('updates the same filing when the type or title changed before the retry', async () => {
    const calls = fakes();
    calls.parseFile.mockRejectedValueOnce(new Error('disk'));
    const first = await addFiling(input, {}, calls);
    const changed = { ...input, filing: { ...input.filing, filingType: 'Motion', title: 'Sample motion' } };
    await addFiling(changed, first.progress, calls);
    expect(calls.createFiling).toHaveBeenCalledTimes(1);
    expect(calls.updateFiling).toHaveBeenCalledWith('f1', changed.filing);
    expect(calls.saveTags).toHaveBeenCalledWith('f1', 'Motion', input.tags);
  });

  it('saves no tags when no field is set', async () => {
    const calls = fakes();
    const out = await addFiling({ ...input, tags: {} }, {}, calls);
    expect(out.ok).toBe(true);
    expect(calls.saveTags).not.toHaveBeenCalled();
  });

  it('stops when the filing cannot be created', async () => {
    const calls = fakes();
    calls.createFiling.mockRejectedValueOnce(new Error('no'));
    expect(await addFiling(input, {}, calls)).toEqual({ ok: false, step: 'filing', error: 'no', progress: {} });
    expect(calls.parseFile).not.toHaveBeenCalled();
  });
});
