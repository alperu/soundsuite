/**
 * What the user changed in the tag panel.
 *
 * The read answer also holds values the server works out on each read (the side
 * markers, the origin, labels). Sending the whole draft back would store those
 * as if the user had typed them, and a stored side marker always wins.
 */

type Tags = Record<string, unknown>;

/** One text form per value, so two shapes of the same value compare equal. */
function comparable(v: unknown): string {
  if (v == null) return 'null';
  if (Array.isArray(v)) return JSON.stringify(v.map(comparable).sort());
  if (typeof v === 'object') {
    const o = v as { _kind?: unknown; val?: unknown };
    if (o._kind === 'marker') return 'true';
    if (typeof o.val === 'string') {
      if (o._kind === 'ref') return JSON.stringify(`@${o.val.replace(/^@/, '')}`);
      if (o._kind === 'date' || o._kind === 'dateTime') return JSON.stringify(o.val);
    }
  }
  return JSON.stringify(v) ?? 'null';
}

/**
 * The keys of `draft` that differ from `record`, with their new value.
 * A cleared key comes back as `null`, which the commit path reads as "remove
 * this tag". Server `…Label` keys and the row id never come back.
 */
export function changedKeys(record: Tags | null, draft: Tags): Tags {
  const before = record ?? {};
  const out: Tags = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(draft)])) {
    if (key === 'id' || key.endsWith('Label')) continue;
    if (comparable(before[key]) !== comparable(draft[key])) out[key] = draft[key] ?? null;
  }
  return out;
}
