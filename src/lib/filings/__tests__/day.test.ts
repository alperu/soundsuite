import { dateOfDay, dayOf } from '../day';

describe('dayOf', () => {
  it.each([
    ['2020-01-02'],
    ['2020-01-02T23:30:00-06:00'],
    ['1/2/2020'],
    [{ _kind: 'date', val: '2020-01-02' }],
    [{ _kind: 'dateTime', val: '2020-01-02T00:00:00.000Z' }],
    [new Date('2020-01-02T00:00:00.000Z')],
  ])('reads %p as 2020-01-02', (value) => {
    expect(dayOf(value)).toBe('2020-01-02');
  });

  it.each([[null], [undefined], [''], ['last spring'], [42], ['2020-02-30'], ['2020-13-01'], [{ val: 7 }], [new Date('x')]])(
    'answers null for %p',
    (value) => expect(dayOf(value)).toBeNull(),
  );

  it('gives a column midnight UTC, and null for no day', () => {
    expect(dateOfDay('2020-01-02')?.toISOString()).toBe('2020-01-02T00:00:00.000Z');
    expect(dateOfDay(null)).toBeNull();
  });
});
