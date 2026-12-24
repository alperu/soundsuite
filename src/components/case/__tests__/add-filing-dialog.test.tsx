import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AddFilingDialog } from '../add-filing-dialog';
import { __clearRefPickerCache } from '../ref-picker';

const PEOPLE = [
  { id: 'p-jane', displayName: 'Jane Sample', person: true },
  { id: 'p-omar', displayName: 'Omar Sample', person: true },
];

type Call = { url: string; method: string; body: any };
let calls: Call[];
let fail: Partial<Record<'parse' | 'commit', number>>;
let detection: Promise<unknown>;
let onAdded: jest.Mock;
let onClose: jest.Mock;

const sent = (url: RegExp, method = 'POST') => calls.filter((c) => url.test(c.url) && c.method === method);
const reply = (json: unknown, status = 200) => ({ ok: status < 400, status, json: async () => json });

beforeEach(() => {
  __clearRefPickerCache();
  calls = [];
  fail = {};
  detection = Promise.resolve({ filingType: 'Response', title: 'Found title', confidence: 0.9, source: 'regex' });
  onAdded = jest.fn();
  onClose = jest.fn();
  (global as any).fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method: init?.method ?? 'GET', body });
    if (url.endsWith('/detect-filing')) return reply({ detection: await detection });
    if (url.endsWith('/filings')) return reply({ filing: { id: `f${sent(/\/filings$/).length}` } });
    if (/\/filings\/f\d$/.test(url)) return reply({ filing: { id: 'f1' } });
    if (url.endsWith('/parse')) {
      if (fail.parse) { fail.parse--; return reply({ results: [{ status: 'error', error: 'disk' }] }); }
      return reply({ results: [{ status: 'QUEUED', documentId: 'd1' }] });
    }
    if (url.includes('/commit')) {
      if (fail.commit) { fail.commit--; return reply({}, 500); }
      return reply({ meta: { ver: '3.0' }, cols: [], rows: [{ id: '@f1' }] });
    }
    if (url.includes('/people/courts')) return reply({ courts: [] });
    if (url === '/api/cases/c1/people') return reply({ personIds: ['p-omar'] });
    if (url === '/api/personas') return reply({ persona: { id: 'p-new', displayName: body.displayName, markers: [] } }, 201);
    return reply({ meta: { ver: '3.0' }, cols: [], rows: PEOPLE });
  });
});
afterEach(() => { delete (global as any).fetch; });

function open(props: Partial<React.ComponentProps<typeof AddFilingDialog>> = {}) {
  return render(
    <AddFilingDialog
      caseId="c1"
      filePath="/x/motion.pdf"
      filingTypes={['Motion', 'Response', 'Order', "Clerk's Record", "Reporter's Record"]}
      filings={[{ id: 'old', filingType: 'Motion', title: 'Old one' }]}
      startWithNew
      onClose={onClose}
      onAdded={onAdded}
      onFilingsChanged={jest.fn()}
      addLog={() => 'log'}
      updateLog={jest.fn()}
      {...props}
    />,
  );
}

const typeSelect = () => screen.getByLabelText('Filing Type') as HTMLSelectElement;
const detected = () => waitFor(() => expect(typeSelect().value).toBe('Response'));
const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Add to Filing' }));

async function pick(label: string, name: string) {
  fireEvent.click(screen.getByLabelText(label));
  fireEvent.click(await screen.findByText(name));
}

describe('AddFilingDialog', () => {
  it.each([['Response', 'response'], ['Motion', 'motion']])('saves Filed by and Filed on for a %s', async (type, kind) => {
    open();
    await detected();
    fireEvent.change(typeSelect(), { target: { value: type } });
    await pick('Filed by', 'Jane Sample');
    expect(screen.getByLabelText('Filed by').textContent).toContain('Jane Sample');
    expect(document.body.textContent).not.toContain('p-jane');
    fireEvent.change(screen.getByLabelText('Filed on'), { target: { value: '2020-01-02' } });
    submit();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(sent(/\/filings$/)).toHaveLength(1);
    // The tag save sets the date, so the filing request does not carry it.
    expect(sent(/\/filings$/)[0].body).not.toHaveProperty('filingDate');
    expect(sent(/\/parse$/)[0].body).toEqual({ filePaths: ['/x/motion.pdf'], filingId: 'f1' });
    const commits = sent(/\/commit/, 'PUT');
    expect(commits).toHaveLength(1);
    expect(JSON.stringify(commits[0].body)).toContain(kind);
    expect(JSON.stringify(commits[0].body)).toContain('"authoredBy":"@p-jane"');
    expect(JSON.stringify(commits[0].body)).toContain('"filedOn":"2020-01-02"');
    expect(onAdded).toHaveBeenCalledWith('d1');
  });

  it('makes a person from the form, picks it, and keeps the other fields', async () => {
    open();
    await detected();
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'My title' } });
    fireEvent.change(screen.getByLabelText('Filed on'), { target: { value: '2020-01-02' } });
    fireEvent.click(screen.getByLabelText('Filed by'));
    await screen.findByText('In this case');
    fireEvent.change(screen.getByPlaceholderText(/search person/i), { target: { value: 'New Person' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Create "New Person"' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create Persona' }));
    await waitFor(() => expect(screen.getByLabelText('Filed by').textContent).toBe('New Person'));
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('My title');
    expect((screen.getByLabelText('Filed on') as HTMLInputElement).value).toBe('2020-01-02');
    expect(typeSelect().value).toBe('Response');
    expect(onClose).not.toHaveBeenCalled();
    submit();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(JSON.stringify(sent(/\/commit/, 'PUT')[0].body)).toContain('"authoredBy":"@p-new"');
  });

  it('makes one filing when the parse fails and the user tries again', async () => {
    fail.parse = 1;
    open();
    await detected();
    submit();
    await screen.findByText(/could not parse the file/i);
    expect(onClose).not.toHaveBeenCalled();
    submit();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(sent(/\/filings$/)).toHaveLength(1);
    expect(sent(/\/parse$/)).toHaveLength(2);
  });

  it('saves only the tags again when that step failed', async () => {
    fail.commit = 1;
    open();
    await detected();
    fireEvent.change(screen.getByLabelText('Filed on'), { target: { value: '2020-01-02' } });
    submit();
    await screen.findByText(/could not save the tags/i);
    submit();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(sent(/\/filings$/)).toHaveLength(1);
    expect(sent(/\/parse$/)).toHaveLength(1);
    expect(sent(/\/commit/, 'PUT')).toHaveLength(2);
  });

  it('keeps a title the user typed during detection, and fills the type', async () => {
    let answer: (v: unknown) => void = () => undefined;
    detection = new Promise((r) => { answer = r; });
    open();
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'My title' } });
    await act(async () => answer({ filingType: 'Response', title: 'Found title' }));
    await detected();
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('My title');
  });

  it('ignores a late answer about another file', async () => {
    let answer: (v: unknown) => void = () => undefined;
    detection = new Promise((r) => { answer = r; });
    const first = open();
    first.unmount();
    detection = Promise.resolve(null);
    open({ filePath: '/x/order.pdf' });
    await waitFor(() => expect(typeSelect().value).toBe('Motion'));
    await act(async () => answer({ filingType: 'Order', title: 'Found title' }));
    expect(typeSelect().value).toBe('Motion');
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('');
  });

  it('drops Signed by, Signed on and the volume when the type has no such field', async () => {
    open();
    await detected();
    expect(screen.queryByLabelText('Signed on')).toBeNull();
    fireEvent.change(typeSelect(), { target: { value: "Reporter's Record" } });
    fireEvent.change(screen.getByLabelText('Volume Number'), { target: { value: '2' } });
    fireEvent.change(typeSelect(), { target: { value: 'Order' } });
    fireEvent.change(screen.getByLabelText('Signed on'), { target: { value: '2020-01-02' } });
    fireEvent.change(typeSelect(), { target: { value: 'Motion' } });
    submit();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(sent(/\/filings$/)[0].body).toMatchObject({ filingType: 'Motion', volumeNumber: null });
    expect(sent(/\/commit/, 'PUT')).toHaveLength(0);
  });

  // A citation takes its volume and "Supp." from these fields.
  it.each([["Clerk's Record", 'clerksRecord'], ["Reporter's Record", 'reportersRecord']])(
    'saves the volume and the supplement of a %s once, also after a failed parse', async (type, kind) => {
      fail.parse = 1;
      open();
      await detected();
      fireEvent.change(typeSelect(), { target: { value: type } });
      fireEvent.change(screen.getByLabelText('Volume Number'), { target: { value: '3' } });
      fireEvent.click(screen.getByLabelText('Supplemental Record'));
      fireEvent.change(screen.getByLabelText('Order:'), { target: { value: '2' } });
      fireEvent.change(screen.getByLabelText('Filed on'), { target: { value: '2020-01-02' } });
      submit();
      await screen.findByText(/could not parse the file/i);
      submit();
      await waitFor(() => expect(onClose).toHaveBeenCalled());
      expect(sent(/\/filings$/).map((c) => c.body)).toEqual([
        { filingType: type, title: 'Found title', volumeNumber: 3, isSupplemental: true, supplementalOrder: 2 },
      ]);
      expect(sent(/\/filings\/f1$/, 'PATCH')).toHaveLength(0);
      const [commit, ...more] = sent(/\/commit/, 'PUT');
      expect(more).toEqual([]);
      expect(JSON.stringify(commit.body)).toContain(kind);
      expect(JSON.stringify(commit.body)).not.toMatch(/volume|supplemental/);
    },
  );

  it('adds to an existing filing with no new filing and no tag save', async () => {
    open({ startWithNew: false });
    fireEvent.click(screen.getByText('Old one'));
    submit();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(sent(/\/detect-filing$/)).toHaveLength(0);
    expect(sent(/\/filings$/)).toHaveLength(0);
    expect(sent(/\/parse$/)[0].body.filingId).toBe('old');
  });
});
