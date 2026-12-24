/**
 * Smoke test for <RefPicker>.
 *
 * NOTE: relies on @testing-library/react. If that (or its peer dep
 * @testing-library/dom) isn't installed, this test will not run until
 * `npm i -D @testing-library/react @testing-library/dom` is added.
 * Task #6 spec says: leave-as-is in that case.
 */

import React from 'react';
import { __clearRefPickerCache, RefPicker } from '../ref-picker';

 
let RTL: any;
try {
   
  RTL = require('@testing-library/react');
} catch {
  RTL = null;
}

const maybe = RTL ? describe : describe.skip;

maybe('RefPicker', () => {
  const ROBERTS = { id: 'person-roberts', displayName: 'Hon. Roberts', barNumber: '12345' };
  const SMITH = { id: 'person-smith', displayName: 'Jane Smith', barNumber: '99999' };
  const DOE = { id: 'person-doe', displayName: 'John Doe', barNumber: '11111' };

  beforeEach(() => {
    __clearRefPickerCache();
     
    (global as any).fetch = jest.fn(async () =>
      ({
        ok: true,
        status: 200,
        json: async () => ({ rows: [ROBERTS, SMITH, DOE] }),
      }) as unknown as Response,
    );
  });

  afterEach(() => {
     
    delete (global as any).fetch;
  });

  it('filters results by typed query and emits @id on Enter', async () => {
    const { render, screen, fireEvent, waitFor } = RTL;
    const onChange = jest.fn();
    const onClose = jest.fn();

    render(
      <RefPicker
        refTarget="person"
        value={null}
        onChange={onChange}
        onClose={onClose}
      />,
    );

    const input = screen.getByPlaceholderText(/search person/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'rob' } });

    // Wait for the NARROWED render — both conditions in one waitFor, because
    // each alone matches a transient state: the picker first paints the
    // unfiltered set (Roberts present, but so is Smith), and while the
    // debounced query is in flight the list is empty (Smith absent, but so is
    // Roberts). Only the settled post-filter render satisfies both.
    await waitFor(() => {
      expect(screen.queryByText(/Hon\. Roberts/)).toBeTruthy();
      expect(screen.queryByText(/Jane Smith/)).toBeNull();
    });

    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('@person-roberts', 'Hon. Roberts');
  });

  it('renders auth-warning fallback on 401', async () => {
     
    (global as any).fetch = jest.fn(async () =>
      ({ ok: false, status: 401, json: async () => ({}) }) as unknown as Response,
    );
    const { render, screen, fireEvent, waitFor } = RTL;
    const onChange = jest.fn();
    const onClose = jest.fn();

    render(
      <RefPicker
        refTarget="person"
        value={null}
        onChange={onChange}
        onClose={onClose}
      />,
    );

    // The banner's job is to tell the user auth isn't wired and that they can
    // still type a ref by hand. This asserted "Haystack API unavailable",
    // wording the component has never rendered — the behaviour is right, the
    // expected string was stale.
    await waitFor(() => {
      expect(screen.queryByText(/Bearer auth not configured/i)).toBeTruthy();
    });

    const input = screen.getByPlaceholderText(/@person-/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'manually-typed' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('@manually-typed');
  });

  describe('people list', () => {
    const { render, screen, fireEvent, waitFor } = RTL;
    // Names out of order, so the test sees the sort.
    const MANY = Array.from({ length: 30 }, (_, i) => {
      const n = String((i * 7) % 30).padStart(2, '0');
      return { id: `person-${n}`, displayName: `Sample ${n}` };
    });
    const names = () => screen.getAllByText(/^Sample \d\d$/).map((e: HTMLElement) => e.textContent);
    const pickerWith = (rows: unknown[], props = {}) => {
      (global as any).fetch = jest.fn(async (url: string) => ({
        ok: true,
        status: 200,
        json: async () =>
          url.includes('courtId=') ? { personIds: ['@person-29'] }
          : url.includes('/people/courts') ? { courts: [{ id: '@court-1', name: 'Sample Court' }] }
          : { rows },
      }));
      const onChange = jest.fn();
      const view = render(
        <RefPicker refTarget="person" value={null} onChange={onChange} onClose={jest.fn()} {...props} />,
      );
      return { onChange, view };
    };

    it('shows all 30 people, sorted by name', async () => {
      pickerWith(MANY);
      await screen.findByText('Sample 00');
      expect(names()).toEqual(MANY.map((p) => p.displayName).sort());
    });

    it('still cuts other lists to 8', async () => {
      pickerWith(MANY.map((p) => ({ id: p.id, title: p.displayName })), { refTarget: 'motion' });
      await waitFor(() => expect(names()).toHaveLength(8));
    });

    it('applies the exclude list and the court filter to a stored result', async () => {
      const first = pickerWith(MANY);
      await screen.findByText('Sample 00');
      first.view.unmount();
      pickerWith(MANY, { excludeIds: ['@person-00'] });
      await screen.findByText('Sample 01');
      expect(screen.queryByText('Sample 00')).toBeNull();
      const court = await screen.findByText('Sample Court');
      fireEvent.click(court);
      await waitFor(() => expect(names()).toEqual(['Sample 29']));
      fireEvent.click(court);
      await waitFor(() => expect(names()).toHaveLength(29));
      fireEvent.click(court);
      await waitFor(() => expect(names()).toEqual(['Sample 29']));
    });

    it('gives the name with the id', async () => {
      const { onChange } = pickerWith(MANY);
      fireEvent.click(await screen.findByText('Sample 03'));
      expect(onChange).toHaveBeenCalledWith('@person-03', 'Sample 03');
    });

    it('saves nothing for an unknown name, even when Enter comes before the search', async () => {
      const { onChange } = pickerWith(MANY);
      await screen.findByText('Sample 00');
      const input = screen.getByPlaceholderText(/search person/i);
      fireEvent.change(input, { target: { value: 'nobody' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await screen.findByText('No matches.');
      fireEvent.keyDown(input, { key: 'Enter' });
      expect(onChange).not.toHaveBeenCalled();
    });

    it('accepts a typed @id only when that record exists', async () => {
      const { onChange } = pickerWith([]);
      const input = screen.getByPlaceholderText(/search person/i);
      fireEvent.change(input, { target: { value: '@person-gone' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await waitFor(() => expect((global as any).fetch.mock.calls.join(' ')).toContain('person-gone'));
      await RTL.act(async () => undefined);
      expect(onChange).not.toHaveBeenCalled();

      (global as any).fetch = jest.fn(async () => ({
        ok: true, status: 200, json: async () => ({ rows: [{ id: 'person-far', displayName: 'Far Sample' }] }),
      }));
      fireEvent.change(input, { target: { value: '@person-far' } });
      fireEvent.keyDown(input, { key: 'Enter' });
      await waitFor(() => expect(onChange).toHaveBeenCalledWith('@person-far', 'Far Sample'));
    });
  });
});
