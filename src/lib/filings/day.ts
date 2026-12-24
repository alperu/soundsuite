/**
 * A calendar day, without a time or a zone.
 *
 * Filed, signed and received dates come in four shapes: text, a Hayson value
 * (`{_kind:'date', val}`), a `Date` from a DateTime column, and the US form a
 * stamp prints. Compare and store the day only, or a zone moves it by one.
 */

/** `YYYY-MM-DD` for any of the shapes above, or null when it is not a day. */
export function dayOf(value: unknown): string | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  }
  if (value && typeof value === 'object') return dayOf((value as { val?: unknown }).val);
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?!\d)/.exec(text);
  const us = iso ? null : /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (!iso && !us) return null;
  const day = iso
    ? `${iso[1]}-${iso[2]}-${iso[3]}`
    : `${us![3]}-${us![1].padStart(2, '0')}-${us![2].padStart(2, '0')}`;
  // Refuse a day that does not exist, such as February 30.
  const parsed = new Date(`${day}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day ? day : null;
}

/** The `Date` a DateTime column stores for a day: midnight UTC. */
export function dateOfDay(day: string | null): Date | null {
  return day ? new Date(`${day}T00:00:00.000Z`) : null;
}
